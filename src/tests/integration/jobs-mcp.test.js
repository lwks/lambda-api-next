jest.mock('../../aws_services/dynamoClient', () => ({ documentClient: { send: jest.fn() } }));
jest.mock('../../auth/mcpOAuth', () => {
  const { generateKeyPairSync, sign } = require('node:crypto');
  const actual = jest.requireActual('../../auth/mcpOAuth');
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const otherKeys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const project = 'https://project.example.test';
  const resource = 'https://api.example.test/mcp';
  const clientId = 'c1111111-1111-4111-8111-111111111111';
  const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'ES256' };
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  return {
    ...actual,
    jobsMcpOAuth: actual.createMcpOAuth({
      service: {
        config: { resource, origin: 'https://api.example.test', issuer: 'https://api.example.test/oauth/mcp' },
        allows: async token => token === 'valid_opaque_test_token',
        dispatch: (_req, res) => res.sendStatus(503),
      },
    }),
    signedTestToken(overrides = {}, differentKey = false) {
      const now = Math.floor(Date.now() / 1000);
      const claims = {
        iss: `${project}/auth/v1`, aud: resource, client_id: clientId,
        sub: '11111111-1111-4111-8111-111111111111', exp: now + 600, iat: now,
        role: 'authenticated', is_anonymous: false, clusterjobs_mcp_access: true,
        ...overrides,
      };
      const input = `${encode({ alg: 'ES256', kid: jwk.kid })}.${encode(claims)}`;
      const key = differentKey ? otherKeys.privateKey : keys.privateKey;
      const signature = sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' });
      return `${input}.${signature.toString('base64url')}`;
    },
  };
});

const request = require('supertest');
const app = require('../../app');
const { lambdaHandler } = require('../../handler');
const { documentClient } = require('../../aws_services/dynamoClient');
const { createMcpOAuth, signedTestToken } = require('../../auth/mcpOAuth');
const { verifySupabaseAccessToken } = require('../../auth/accessTokenVerifier');

const protocolHeaders = {
  accept: 'application/json, text/event-stream',
  'content-type': 'application/json',
  'mcp-protocol-version': '2025-11-25',
  authorization: 'Bearer valid_opaque_test_token',
};
const modernMeta = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'integration', version: '1.0.0' },
  'io.modelcontextprotocol/clientCapabilities': {},
};
const call = args => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'buscar_vagas', arguments: args } });
const list = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
const initialize = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'integration', version: '1' } },
};
const job = (guid, overrides = {}) => ({
  guid_id: guid,
  entityType: 'job',
  status: 'Aberto',
  title: 'Analista de Dados',
  company: 'Empresa fictícia',
  city: 'São Paulo',
  state: 'SP',
  workType: 'hybrid',
  owner_sub: 'private-owner',
  ...overrides,
});

function responseBody(text) {
  const event = text.split('\n').find(line => line.startsWith('data:'));
  return JSON.parse(event ? event.slice(5) : text);
}

function mcp(payload) {
  return request(app).post('/mcp').set(protocolHeaders).send(payload);
}

function modernMcp(method, params = {}, name) {
  const exchange = request(app).post('/mcp').set({
    ...protocolHeaders,
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
  });
  if (name) exchange.set('mcp-name', name);
  return exchange.send({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: modernMeta } });
}

beforeEach(() => documentClient.send.mockReset());

test('uses OAuth and discovers the read-only tool without an MCP session', async () => {
  const init = await mcp(initialize).expect(200);
  expect(init.headers['content-type']).toContain('application/json');
  expect(init.headers['mcp-session-id']).toBeUndefined();
  expect(responseBody(init.text).result.serverInfo).toMatchObject({
    name: 'clusterjobs',
    title: 'ClusterJobs Vagas',
  });
  expect(responseBody(init.text).result.capabilities.tools.listChanged).toBe(false);
  const response = await mcp(list).expect(200);
  expect(responseBody(response.text).result.tools).toEqual([
    expect.objectContaining({
      name: 'buscar_vagas',
      title: 'Buscar vagas do ClusterJobs',
      inputSchema: expect.objectContaining({ type: 'object' }),
      outputSchema: expect.objectContaining({ type: 'object' }),
      annotations: expect.objectContaining({
        title: 'Buscar vagas do ClusterJobs',
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: true,
      }),
    }),
  ]);
});

test('advertises public protected-resource metadata and challenges unauthenticated requests', async () => {
  const discovery = await request(app).get('/.well-known/oauth-protected-resource/mcp').expect(200);
  expect(discovery.body).toMatchObject({
    resource: 'https://api.example.test/mcp',
    authorization_servers: ['https://api.example.test/oauth/mcp'],
    scopes_supported: ['openid', 'offline_access', 'jobs:read'],
  });
  const missing = await request(app).post('/mcp').send(initialize).expect(401);
  expect(missing.headers['www-authenticate']).toContain('resource_metadata="https://api.example.test/.well-known/oauth-protected-resource/mcp"');
  await request(app).get('/mcp').expect(401);
  expect(documentClient.send).not.toHaveBeenCalled();
});

test.each([
  ['sessão normal', { aud: 'authenticated', client_id: undefined, clusterjobs_mcp_access: undefined }],
  ['token OIDC de identidade', { role: undefined, clusterjobs_mcp_access: undefined }],
  ['outro projeto', { iss: 'https://other.example.test/auth/v1' }],
  ['outro recurso', { aud: 'https://api.example.test/different' }],
  ['audiência múltipla', { aud: ['https://api.example.test/mcp', 'other'] }],
  ['cliente ausente', { client_id: undefined }],
  ['outro cliente', { client_id: 'a2222222-2222-4222-8222-222222222222' }],
  ['expiração ausente', { exp: undefined }],
  ['token expirado', { exp: 1 }],
  ['usuário inválido', { sub: 'invalid' }],
  ['usuário anônimo', { is_anonymous: true }],
])('rejeita %s no MCP', async (_label, claims) => {
  const response = await mcp(call({})).set('Authorization', `Bearer ${signedTestToken(claims)}`).expect(401);
  expect(response.headers['www-authenticate']).toContain('error="invalid_token"');
  expect(documentClient.send).not.toHaveBeenCalled();
});

test('rejeita os tokens Supabase do MCP legado e fecha o endpoint sem configuração', async () => {
  await mcp(call({})).set('Authorization', `Bearer ${signedTestToken()}`).expect(401);
  await mcp(call({})).set('Authorization', `Bearer ${signedTestToken({}, true)}`).expect(401);
  const unconfigured = createMcpOAuth({ env: {} });
  const response = await unconfigured.challenge(new Request('https://api.example.test/mcp', { headers: protocolHeaders }));
  expect(response.status).toBe(503);
});

test('não usa token delegado como sessão no verificador REST do Supabase', async () => {
  const fetch = jest.fn();
  await expect(verifySupabaseAccessToken(signedTestToken(), {
    config: { url: 'https://project.example.test', apiKey: 'test' }, fetch,
  })).rejects.toMatchObject({ statusCode: 401 });
  expect(fetch).not.toHaveBeenCalled();
});

test('discovers and calls the static tool using the 2026 per-request protocol', async () => {
  const response = await modernMcp('server/discover').expect(200);
  expect(response.headers['content-type']).toContain('application/json');
  const result = responseBody(response.text).result;
  expect(result.supportedVersions).toContain('2026-07-28');
  expect(result.capabilities.tools.listChanged).toBe(false);
  expect(result._meta['io.modelcontextprotocol/serverInfo'].title).toBe('ClusterJobs Vagas');
  const tools = await modernMcp('tools/list').expect(200);
  expect(tools.body.result.tools[0].name).toBe('buscar_vagas');

  documentClient.send.mockResolvedValueOnce({ Items: [job('match')] });
  const query = await modernMcp('tools/call', call({ uf: 'SP' }).params, 'buscar_vagas').expect(200);
  expect(query.headers['content-type']).toContain('application/json');
  expect(query.body.result.structuredContent.vagas[0].url).toContain('vagaGuid=match');
});

test('answers a subscription request with a finite protocol error', async () => {
  const response = await modernMcp('subscriptions/listen', { notifications: { toolsListChanged: true } })
    .timeout({ deadline: 3000 }).expect(200);
  expect(response.headers['content-type']).toContain('application/json');
  expect(response.body).toMatchObject({ jsonrpc: '2.0', id: 1, error: { code: -32603 } });
});

test('combines filters, includes eligible jobs beyond an empty scan and projects public fields', async () => {
  documentClient.send.mockResolvedValueOnce({ LastEvaluatedKey: { guid_id: 'empty-page' } })
    .mockResolvedValueOnce({
      Items: [job('closed', { status: 'Encerrada' }), job('other-city', { city: 'Campinas' }), job('match')],
    });
  const response = await mcp(call({ palavra_chave: 'analista de dados', cidade: 'Sao Paulo', uf: 'sp', modalidade: 'híbrido' })).expect(200);
  expect(responseBody(response.text).result.structuredContent).toEqual({ vagas: [{
    titulo: 'Analista de Dados',
    empresa: 'Empresa fictícia',
    cidade: 'São Paulo',
    uf: 'SP',
    modalidade: 'híbrido',
    url: 'https://clusterjobs.com.br/candidaturas?vagaGuid=match',
  }] });
  expect(documentClient.send.mock.calls[1][0].input.ExclusiveStartKey).toEqual({ guid_id: 'empty-page' });
});

test('includes legacy jobs without a status and excludes invalid explicit statuses', async () => {
  const legacy = job('legacy');
  delete legacy.status;
  const invalid = ['', '   ', null, undefined, 42, false, 'Rascunho', 'Encerrada'];
  documentClient.send.mockResolvedValueOnce({
    Items: [legacy, ...invalid.map((status, index) => job(`invalid-${index}`, { status })), job('current')],
  });
  const response = await mcp(call({})).expect(200);
  expect(responseBody(response.text).result.structuredContent.vagas.map(item => item.url)).toEqual([
    'https://clusterjobs.com.br/candidaturas?vagaGuid=legacy',
    'https://clusterjobs.com.br/candidaturas?vagaGuid=current',
  ]);
});

test('returns an empty page with a cursor at the search budget and resumes using the same filters', async () => {
  for (let i = 1; i <= 8; i += 1) {
    documentClient.send.mockResolvedValueOnce({ LastEvaluatedKey: { guid_id: `page-${i}` } });
  }
  documentClient.send.mockResolvedValueOnce({ Items: [
    job('wrong-region', { city: 'Curitiba', state: 'PR', workType: 'remote' }),
    job('legacy', { city: undefined, state: undefined, location: 'São Paulo/SP', workType: 'remote' }),
    job('no-city', { city: undefined, location: '01001000', workType: 'remote' }),
  ] });

  const args = { cidade: 'São Paulo', uf: 'SP', modalidade: 'remoto' };
  const first = responseBody((await mcp(call(args)).expect(200)).text).result.structuredContent;
  expect(first).toEqual({ vagas: [], proximo_cursor: expect.any(String) });
  expect(documentClient.send).toHaveBeenCalledTimes(8);
  const invalid = responseBody((await mcp(call({ ...args, uf: 'PR', cursor: first.proximo_cursor })).expect(200)).text).result;
  expect(invalid.isError).toBe(true);
  expect(documentClient.send).toHaveBeenCalledTimes(8);
  const next = responseBody((await mcp(call({ ...args, cursor: first.proximo_cursor })).expect(200)).text).result.structuredContent;
  expect(next.vagas.map(item => item.url)).toEqual(['https://clusterjobs.com.br/candidaturas?vagaGuid=legacy']);
  expect(next.proximo_cursor).toBeUndefined();
  expect(documentClient.send.mock.calls[8][0].input.ExclusiveStartKey).toEqual({ guid_id: 'page-8' });
});

test('preserves the DynamoDB position when the result page fills', async () => {
  documentClient.send
    .mockResolvedValueOnce({ Items: Array.from({ length: 4 }, (_, index) => job(`first-${index}`)), LastEvaluatedKey: { guid_id: 'first-3' } })
    .mockResolvedValueOnce({ Items: Array.from({ length: 6 }, (_, index) => job(`second-${index}`)), LastEvaluatedKey: { guid_id: 'second-5' } })
    .mockResolvedValueOnce({ Items: [job('last')] });
  const first = responseBody((await mcp(call({}))).text).result.structuredContent;
  const next = responseBody((await mcp(call({ cursor: first.proximo_cursor }))).text).result.structuredContent;
  expect(first.vagas).toHaveLength(10);
  expect(next.vagas.map(item => item.url)).toEqual(['https://clusterjobs.com.br/candidaturas?vagaGuid=last']);
  expect(documentClient.send.mock.calls[1][0].input.Limit).toBe(6);
  expect(documentClient.send.mock.calls[2][0].input.ExclusiveStartKey).toEqual({ guid_id: 'second-5' });
});

test('returns tool errors for invalid filters and hides backing service failures', async () => {
  const invalid = responseBody((await mcp(call({ modalidade: 'inválido' })).expect(200)).text).result;
  expect(invalid.isError).toBe(true);
  expect(documentClient.send).not.toHaveBeenCalled();
  documentClient.send.mockRejectedValueOnce(new Error('private storage detail'));
  const response = await mcp(call({})).expect(200);
  expect(responseBody(response.text).result.isError).toBe(true);
  expect(response.text).not.toContain('private storage detail');
});

test('declines unsupported GET and an untrusted browser Origin', async () => {
  await request(app).get('/mcp').set(protocolHeaders).expect(405);
  await request(app).post('/mcp').set(protocolHeaders).set('Origin', 'https://example.invalid').send(list).expect(403);
});

test('the buffered Lambda handler accepts an API Gateway v2 request and delivers a complete response', async () => {
  const response = await lambdaHandler({
    version: '2.0',
    routeKey: 'POST /mcp',
    rawPath: '/mcp',
    rawQueryString: '',
    requestContext: { http: { method: 'POST', path: '/mcp', sourceIp: '127.0.0.1', protocol: 'HTTP/1.1' } },
    headers: protocolHeaders,
    isBase64Encoded: false,
    body: JSON.stringify(list),
  }, {});
  expect(response.statusCode).toBe(200);
  expect(response.headers['content-type']).toContain('application/json');
  const body = response.isBase64Encoded ? Buffer.from(response.body, 'base64').toString() : response.body;
  expect(responseBody(body).result.tools[0].name).toBe('buscar_vagas');
});
