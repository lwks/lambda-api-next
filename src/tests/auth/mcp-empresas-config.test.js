const { generateKeyPairSync } = require('node:crypto');
const {
  getIsolatedMcpConfig, assertUpstreamIdentity, createIsolatedMcpProvider,
  JOBS_PROFILE, COMPANY_PROFILE, MOUNT, READ_SCOPE, SCOPES,
} = require('../../auth/mcpOidcProvider');
const { createMcpOidcAdapter } = require('../../auth/mcpOidcStore');
const { createMcpOAuth } = require('../../auth/mcpOAuth');

const jwk = () => JSON.stringify({ keys: [{
  ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256',
}] });
const VAGAS_CLIENT = '25391c01-6929-4a43-9f55-acb63d1cb62f';
const EMPRESAS_CLIENT = '6f3a1d2e-4b5c-4d6e-8f70-81929aabbccd';
const SUBJECT = 'e4bd1ec2-b72d-4d06-bfb7-692a4df4b07c';
const vagasEnv = {
  MCP_PUBLIC_URL: 'https://api.example.test/mcp',
  MCP_OIDC_CLIENTS_JSON: JSON.stringify({ [VAGAS_CLIENT]: ['https://claude.ai/api/mcp/auth_callback'] }),
  MCP_OIDC_JWKS: jwk(),
  MCP_OIDC_COOKIE_KEYS: 'a'.repeat(43),
  MCP_SUPABASE_CLIENT_ID: '190ad79a-0896-4df4-a3be-4d30b093bf54',
  MCP_SUPABASE_CLIENT_SECRET: 'fictional-vagas-secret',
};
const empresasEnv = {
  MCP_EMPRESAS_PUBLIC_URL: 'https://api.example.test/mcp-empresas',
  MCP_EMPRESAS_OIDC_CLIENTS_JSON: JSON.stringify({ [EMPRESAS_CLIENT]: ['https://claude.ai/api/mcp/auth_callback'] }),
  MCP_EMPRESAS_OIDC_ALLOWED_SUBJECTS_JSON: JSON.stringify({ [EMPRESAS_CLIENT]: [SUBJECT] }),
  MCP_EMPRESAS_OIDC_JWKS: jwk(),
  MCP_EMPRESAS_OIDC_COOKIE_KEYS: 'b'.repeat(43),
  MCP_EMPRESAS_SUPABASE_CLIENT_ID: '2b9c3f4e-5a6b-4c7d-8e9f-a0b1c2d3e4f5',
  MCP_EMPRESAS_SUPABASE_CLIENT_SECRET: 'fictional-empresas-secret',
};
const env = { SUPABASE_URL: 'https://project.example.test', SUPABASE_SECRET_KEY: 'fictional', ...vagasEnv, ...empresasEnv };
const company = overrides => getIsolatedMcpConfig({ ...env, ...overrides }, COMPANY_PROFILE);

test('mantém os nomes e padrões do ClusterJobs Vagas', () => {
  expect(MOUNT).toBe('/oauth/mcp');
  expect(READ_SCOPE).toBe('jobs:read');
  expect(SCOPES).toEqual(['openid', 'offline_access', 'jobs:read']);
  expect(JOBS_PROFILE).toMatchObject({ path: '/mcp', storeRpc: 'clusterjobs_mcp_oauth_store', cookieNames: undefined,
    bindingCookiePrefix: '__Host-cj_mcp_upstream_', resourceName: 'ClusterJobs Vagas', requireAllowedSubjects: false });
  const config = getIsolatedMcpConfig(env);
  expect(config).toMatchObject({ resource: 'https://api.example.test/mcp', issuer: 'https://api.example.test/oauth/mcp' });
  // The allowed-subject list stays optional for Vagas.
  expect(config.allowedSubjects.size).toBe(0);
});

test('aceita a configuração completa e própria do Empresas', () => {
  const config = company();
  expect(config).toMatchObject({
    resource: 'https://api.example.test/mcp-empresas',
    issuer: 'https://api.example.test/oauth/mcp-empresas',
    upstreamId: empresasEnv.MCP_EMPRESAS_SUPABASE_CLIENT_ID,
    profile: COMPANY_PROFILE,
  });
  expect(COMPANY_PROFILE).toMatchObject({
    scope: 'empresa:read', scopes: ['openid', 'offline_access', 'empresa:read'],
    storeRpc: 'clusterjobs_mcp_empresas_oauth_store', bindingCookiePrefix: '__Host-cje_mcp_upstream_',
    cookieNames: { session: '_cje_session', interaction: '_cje_interaction', resume: '_cje_interaction_resume' },
  });
  // The Vagas variables are optional for Empresas.
  expect(getIsolatedMcpConfig({ SUPABASE_URL: env.SUPABASE_URL, SUPABASE_SECRET_KEY: 'x', ...empresasEnv }, COMPANY_PROFILE))
    .not.toBeNull();
});

test.each([
  ['caminho /mcp', { MCP_EMPRESAS_PUBLIC_URL: 'https://api.example.test/mcp' }],
  ['caminho /mcp/empresas', { MCP_EMPRESAS_PUBLIC_URL: 'https://api.example.test/mcp/empresas' }],
  ['barra final', { MCP_EMPRESAS_PUBLIC_URL: 'https://api.example.test/mcp-empresas/' }],
  ['http', { MCP_EMPRESAS_PUBLIC_URL: 'http://api.example.test/mcp-empresas' }],
  ['lista de contas ausente', { MCP_EMPRESAS_OIDC_ALLOWED_SUBJECTS_JSON: undefined }],
  ['cliente sem lista de contas', { MCP_EMPRESAS_OIDC_ALLOWED_SUBJECTS_JSON: '{}' }],
  ['lista com conta inválida', { MCP_EMPRESAS_OIDC_ALLOWED_SUBJECTS_JSON: JSON.stringify({ [EMPRESAS_CLIENT]: ['x'] }) }],
  ['lista de cliente desconhecido', { MCP_EMPRESAS_OIDC_ALLOWED_SUBJECTS_JSON: JSON.stringify({
    [EMPRESAS_CLIENT]: [SUBJECT], [VAGAS_CLIENT]: [SUBJECT] }) }],
  ['client ID igual ao do Vagas', { MCP_EMPRESAS_OIDC_CLIENTS_JSON: JSON.stringify({ [VAGAS_CLIENT]: ['https://claude.ai/cb'] }),
    MCP_EMPRESAS_OIDC_ALLOWED_SUBJECTS_JSON: JSON.stringify({ [VAGAS_CLIENT]: [SUBJECT] }) }],
  ['cliente Supabase do Vagas', { MCP_EMPRESAS_SUPABASE_CLIENT_ID: vagasEnv.MCP_SUPABASE_CLIENT_ID }],
  ['chave de cookie do Vagas', { MCP_EMPRESAS_OIDC_COOKIE_KEYS: `${'c'.repeat(43)},${vagasEnv.MCP_OIDC_COOKIE_KEYS}` }],
  ['JWKS do Vagas', { MCP_EMPRESAS_OIDC_JWKS: vagasEnv.MCP_OIDC_JWKS }],
  ['configuração do Vagas ilegível', { MCP_OIDC_CLIENTS_JSON: '{' }],
  ['segredo Supabase ausente', { MCP_EMPRESAS_SUPABASE_CLIENT_SECRET: '' }],
])('recusa a configuração do Empresas com %s', (_label, overrides) => {
  expect(company(overrides)).toBeNull();
});

test('o MCP Empresas responde 503 sem configuração válida', async () => {
  const oauth = createMcpOAuth({ env: { ...env, MCP_EMPRESAS_OIDC_ALLOWED_SUBJECTS_JSON: undefined }, profile: COMPANY_PROFILE });
  const response = await oauth.challenge(new Request('https://api.example.test/mcp-empresas'));
  expect(response.status).toBe(503);
  const service = createIsolatedMcpProvider({}, { profile: COMPANY_PROFILE });
  expect(await service.identify('opaque_token')).toBeNull();
});

test('o login do Empresas exige account_type COMPANY no JWT Supabase verificado', () => {
  const config = company();
  const identity = { sub: SUBJECT };
  const access = { sub: SUBJECT, client_id: config.upstreamId, is_anonymous: false, role: 'authenticated',
    app_metadata: { account_type: 'COMPANY' } };
  expect(assertUpstreamIdentity(config, identity, access)).toBe(SUBJECT);
  for (const appMetadata of [{ account_type: 'CANDIDATE' }, {}, undefined]) {
    expect(() => assertUpstreamIdentity(config, identity, { ...access, app_metadata: appMetadata })).toThrow();
  }
  expect(() => assertUpstreamIdentity(config, identity, { ...access, client_id: vagasEnv.MCP_SUPABASE_CLIENT_ID })).toThrow();
  // Vagas keeps accepting any authenticated account.
  const vagas = getIsolatedMcpConfig(env);
  expect(assertUpstreamIdentity(vagas, identity, { ...access, client_id: vagas.upstreamId, app_metadata: {} })).toBe(SUBJECT);
});

test('o armazenamento usa a RPC do perfil', async () => {
  const request = jest.fn(async () => ({ ok: true, text: async () => '' }));
  const Adapter = createMcpOidcAdapter('https://project.example.test', 'sb_secret_x', request, COMPANY_PROFILE.storeRpc);
  await new Adapter('Session').find('id');
  expect(String(request.mock.calls[0][0])).toBe('https://project.example.test/rest/v1/rpc/clusterjobs_mcp_empresas_oauth_store');
  const Default = createMcpOidcAdapter('https://project.example.test', 'sb_secret_x', request);
  await new Default('Session').find('id');
  expect(String(request.mock.calls[1][0])).toBe('https://project.example.test/rest/v1/rpc/clusterjobs_mcp_oauth_store');
  expect(() => createMcpOidcAdapter('https://project.example.test', 'k', request, 'x; drop')).toThrow();
});
