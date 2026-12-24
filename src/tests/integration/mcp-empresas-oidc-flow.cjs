// HTTP flow of the ClusterJobs Empresas OAuth issuer running beside the
// ClusterJobs Vagas issuer in the same app. Each issuer has its own in-memory
// store, keys, cookies and simulated Supabase client.
const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync } = require('node:crypto');
const request = require('supertest');
const { createIsolatedMcpProvider, COMPANY_PROFILE, MOUNT } = require('../../auth/mcpOidcProvider');

const origin = 'https://mcp.example.test';
const project = 'https://supabase.example.test';
const EMPRESAS_MOUNT = COMPANY_PROFILE.mount;
const vagasEndpoint = `${origin}/mcp`;
const empresasEndpoint = `${origin}/mcp-empresas`;
const vagasClient = '25391c01-6929-4a43-9f55-acb63d1cb62f';
const empresasClient = '6f3a1d2e-4b5c-4d6e-8f70-81929aabbccd';
const redirectUri = 'https://client.example.test/callback';
const subject = 'e4bd1ec2-b72d-4d06-bfb7-692a4df4b07c';
const outsider = '0b0c0d0e-1f20-4a3b-8c4d-5e6f708192a3';
const jwks = () => JSON.stringify({ keys: [{
  ...generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256',
}] });

function createAdapter() {
  const entries = new Map();
  return class Adapter {
    constructor(model) {
      if (!entries.has(model)) entries.set(model, new Map());
      this.entries = entries.get(model);
    }
    async upsert(id, payload) { this.entries.set(id, structuredClone(payload)); }
    async find(id) { return structuredClone(this.entries.get(id)); }
    async findByUid(uid) { return structuredClone([...this.entries.values()].find(item => item.uid === uid)); }
    async findByUserCode(code) { return structuredClone([...this.entries.values()].find(item => item.userCode === code)); }
    async destroy(id) { this.entries.delete(id); }
    async revokeByGrantId(grantId) {
      for (const [id, data] of this.entries) if (data.grantId === grantId) this.entries.delete(id);
    }
    async consume(id) {
      const item = this.entries.get(id);
      if (!item || item.consumed) throw new Error('already consumed');
      item.consumed = Math.floor(Date.now() / 1000);
    }
  };
}

// Simulated Supabase code exchange. `next` decides the identity returned by
// the following login: a subject, or an Error when the account is refused
// upstream (for example an account_type other than COMPANY).
function createUpstream(mount) {
  let counter = 0;
  const upstream = {
    next: subject,
    async begin(callback) {
      assert.equal(callback, `${origin}${mount}/supabase/callback`);
      counter += 1;
      return { state: `${mount.replace(/\W/g, '_')}_state_${counter}`, nonce: 'simulated', verifier: 'simulated',
        url: `${project}/authorize` };
    },
    async finish(url) {
      assert.equal(url.searchParams.get('code'), 'test-upstream-code');
      if (upstream.next instanceof Error) throw upstream.next;
      return upstream.next;
    },
  };
  return upstream;
}

const env = {
  SUPABASE_URL: project, SUPABASE_SECRET_KEY: 'fictional',
  MCP_PUBLIC_URL: vagasEndpoint,
  MCP_OIDC_CLIENTS_JSON: JSON.stringify({ [vagasClient]: [redirectUri] }),
  MCP_OIDC_JWKS: jwks(),
  MCP_OIDC_COOKIE_KEYS: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  MCP_SUPABASE_CLIENT_ID: '190ad79a-0896-4df4-a3be-4d30b093bf54',
  MCP_SUPABASE_CLIENT_SECRET: 'fictional-vagas-secret',
  MCP_EMPRESAS_PUBLIC_URL: empresasEndpoint,
  MCP_EMPRESAS_OIDC_CLIENTS_JSON: JSON.stringify({ [empresasClient]: [redirectUri] }),
  MCP_EMPRESAS_OIDC_ALLOWED_SUBJECTS_JSON: JSON.stringify({ [empresasClient]: [subject] }),
  MCP_EMPRESAS_OIDC_JWKS: jwks(),
  MCP_EMPRESAS_OIDC_COOKIE_KEYS: 'ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkjihgfedcba9876543210',
  MCP_EMPRESAS_SUPABASE_CLIENT_ID: '2b9c3f4e-5a6b-4c7d-8e9f-a0b1c2d3e4f5',
  MCP_EMPRESAS_SUPABASE_CLIENT_SECRET: 'fictional-empresas-secret',
};
const vagasUpstream = createUpstream(MOUNT);
const empresasUpstream = createUpstream(EMPRESAS_MOUNT);
const vagas = createIsolatedMcpProvider(env, { Adapter: createAdapter(), upstream: vagasUpstream });
const empresas = createIsolatedMcpProvider(env, {
  profile: COMPANY_PROFILE, Adapter: createAdapter(), upstream: empresasUpstream,
});
assert.ok(vagas.config && empresas.config);
const { createMcpOAuth, jobsMcpOAuth, companyMcpOAuth } = require('../../auth/mcpOAuth');
Object.assign(jobsMcpOAuth, createMcpOAuth({ service: vagas }));
Object.assign(companyMcpOAuth, createMcpOAuth({ profile: COMPANY_PROFILE, service: empresas }));

// The private API verifies bearer tokens in Supabase Auth, which only knows its
// own sessions: an opaque MCP token is answered with 401.
process.env.AUTH_PROVIDER = 'supabase';
process.env.SUPABASE_URL = project;
process.env.SUPABASE_PUBLISHABLE_KEY = 'fictional-publishable';
const supabaseCalls = [];
globalThis.fetch = async url => {
  supabaseCalls.push(String(url));
  assert.equal(String(url), `${project}/auth/v1/user`);
  return new Response(JSON.stringify({ msg: 'invalid JWT' }), { status: 401 });
};
const app = require('../../app');

function createJar() {
  const cookies = new Map();
  async function send(target, method = 'get', fields) {
    const url = new URL(target, origin);
    assert.equal(url.origin, origin);
    let call = request(app)[method](url.pathname + url.search);
    const header = [...cookies.values()].filter(cookie => url.pathname.startsWith(cookie.path))
      .map(cookie => cookie.pair).join('; ');
    if (header) call = call.set('Cookie', header);
    if (fields) call = call.set('Origin', origin).type('form').send(fields);
    const response = await call;
    for (const value of response.headers['set-cookie'] || []) {
      const [pair, ...attributes] = value.split('; ');
      const key = pair.split('=')[0];
      const path = attributes.find(a => /^path=/i.test(a))?.slice(5) || '/';
      if (pair.endsWith('=')) cookies.delete(key + path);
      else cookies.set(key + path, { pair, path });
    }
    return response;
  }
  return { send, names: () => [...cookies.values()].map(cookie => cookie.pair.split('=')[0]) };
}

const verifier = 'a'.repeat(64);
const challenge = createHash('sha256').update(verifier).digest('base64url');

// Runs authorize -> simulated Supabase login -> consent -> code. Returns the
// client redirect and the cookie names seen during the flow.
async function authorize({ mount, client, endpoint, scope, consentTitle }) {
  const jar = createJar();
  const params = { client_id: client, redirect_uri: redirectUri, response_type: 'code', state: 'client-state',
    scope, resource: endpoint, code_challenge: challenge, code_challenge_method: 'S256' };
  let r = await jar.send(`${mount}/authorize?${new URLSearchParams(params)}`);
  assert.equal(r.status, 303, r.text);
  r = await jar.send(r.headers.location);
  assert.equal(r.headers.location, `${project}/authorize`, r.text);
  const binding = jar.names().find(name => name.includes('_mcp_upstream_'));
  assert.ok(binding);
  const state = binding.slice(binding.indexOf('_mcp_upstream_') + '_mcp_upstream_'.length);
  r = await jar.send(`${mount}/supabase/callback?code=test-upstream-code&state=${state}`);
  assert.equal(r.status, 303, r.text);
  r = await jar.send(r.headers.location);
  assert.equal(r.status, 303, r.text);
  r = await jar.send(r.headers.location);
  assert.equal(r.status, 303, r.text);
  let location = new URL(r.headers.location, origin);
  if (location.pathname.startsWith(`${mount}/interaction/`)) {
    const consent = location.href;
    r = await jar.send(consent);
    assert.equal(r.status, 200, r.text);
    assert.ok(r.text.includes(`<h1>Conectar ${consentTitle}</h1>`), r.text);
    const csrf = r.text.match(/name="csrf" value="([^"]+)"/)?.[1];
    r = await jar.send(consent, 'post', { csrf, decision: 'approve' });
    assert.equal(r.status, 303, r.text);
    r = await jar.send(r.headers.location);
    location = new URL(r.headers.location);
  }
  return { redirect: location, binding, cookies: jar.names(), send: jar.send };
}

async function exchange(mount, client, endpoint, code) {
  const r = await request(app).post(`${mount}/token`).type('form').send({
    grant_type: 'authorization_code', client_id: client, redirect_uri: redirectUri,
    code_verifier: verifier, code, resource: endpoint,
  });
  assert.equal(r.status, 200, r.text);
  return r.body;
}

const headers = {
  accept: 'application/json, text/event-stream',
  'content-type': 'application/json',
  'mcp-protocol-version': '2025-11-25',
};
const list = { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} };
const mcp = (path, token) => request(app).post(path).set(headers).set('Authorization', `Bearer ${token}`).send(list);

async function main() {
  // Discovery documents of the Empresas issuer.
  const discovery = await request(app).get(`${EMPRESAS_MOUNT}/.well-known/openid-configuration`);
  assert.equal(discovery.status, 200, discovery.text);
  assert.equal(discovery.body.issuer, origin + EMPRESAS_MOUNT);
  assert.equal(discovery.body.registration_endpoint, undefined);
  assert.ok(discovery.body.scopes_supported.includes('empresa:read'));
  assert.ok(!discovery.body.scopes_supported.includes('jobs:read'));
  const as = await request(app).get(`/.well-known/oauth-authorization-server${EMPRESAS_MOUNT}`);
  assert.equal(as.status, 200, as.text);
  assert.equal(as.body.token_endpoint, discovery.body.token_endpoint);
  const resource = await request(app).get('/.well-known/oauth-protected-resource/mcp-empresas');
  assert.deepEqual(resource.body.authorization_servers, [origin + EMPRESAS_MOUNT]);
  assert.equal(resource.body.resource, empresasEndpoint);
  const vagasResource = await request(app).get('/.well-known/oauth-protected-resource/mcp');
  assert.deepEqual(vagasResource.body.authorization_servers, [origin + MOUNT]);
  const unauthenticated = await request(app).post('/mcp-empresas').set(headers).send(list);
  assert.equal(unauthenticated.status, 401);
  assert.match(unauthenticated.headers['www-authenticate'], /oauth-protected-resource\/mcp-empresas", scope="empresa:read"/);

  // Clients and resources of one issuer are unknown to the other.
  const jar = createJar();
  const wrongClient = await jar.send(`${EMPRESAS_MOUNT}/authorize?${new URLSearchParams({
    client_id: vagasClient, redirect_uri: redirectUri, response_type: 'code', scope: 'empresa:read',
    resource: empresasEndpoint, code_challenge: challenge, code_challenge_method: 'S256' })}`);
  assert.equal(wrongClient.status, 400);
  const wrongResource = await jar.send(`${EMPRESAS_MOUNT}/authorize?${new URLSearchParams({
    client_id: empresasClient, redirect_uri: redirectUri, response_type: 'code', state: 's', scope: 'empresa:read',
    resource: vagasEndpoint, code_challenge: challenge, code_challenge_method: 'S256' })}`);
  assert.equal(new URL(wrongResource.headers.location).searchParams.get('error'), 'invalid_target');

  // Successful Empresas authorization with its own cookies and consent text.
  const company = await authorize({ mount: EMPRESAS_MOUNT, client: empresasClient, endpoint: empresasEndpoint,
    scope: 'openid offline_access empresa:read', consentTitle: 'ClusterJobs Empresas' });
  assert.equal(company.redirect.origin + company.redirect.pathname, redirectUri);
  assert.ok(company.binding.startsWith('__Host-cje_mcp_upstream_'));
  assert.ok(company.cookies.some(name => name.startsWith('_cje_session')), company.cookies.join());
  assert.ok(!company.cookies.some(name => /^_(session|interaction)/.test(name)), company.cookies.join());
  const companyTokens = await exchange(EMPRESAS_MOUNT, empresasClient, empresasEndpoint,
    company.redirect.searchParams.get('code'));
  assert.ok(companyTokens.refresh_token);
  assert.equal(companyTokens.scope.split(' ').includes('empresa:read'), true);
  assert.deepEqual(await empresas.identify(companyTokens.access_token), { sub: subject, clientId: empresasClient });

  // Vagas authorization still works unchanged beside it.
  const jobs = await authorize({ mount: MOUNT, client: vagasClient, endpoint: vagasEndpoint,
    scope: 'openid offline_access jobs:read', consentTitle: 'ClusterJobs Vagas' });
  assert.ok(jobs.binding.startsWith('__Host-cj_mcp_upstream_'));
  const jobsTokens = await exchange(MOUNT, vagasClient, vagasEndpoint, jobs.redirect.searchParams.get('code'));

  // Each token only works on its own resource.
  assert.equal((await mcp('/mcp-empresas', companyTokens.access_token)).status, 200);
  assert.equal((await mcp('/mcp', jobsTokens.access_token)).status, 200);
  const crossCompany = await mcp('/mcp', companyTokens.access_token);
  assert.equal(crossCompany.status, 401);
  assert.match(crossCompany.headers['www-authenticate'], /error="invalid_token"/);
  const crossJobs = await mcp('/mcp-empresas', jobsTokens.access_token);
  assert.equal(crossJobs.status, 401);
  assert.match(crossJobs.headers['www-authenticate'], /error="invalid_token"/);
  assert.equal(await vagas.allows(companyTokens.access_token), false);
  assert.equal(await empresas.identify(jobsTokens.access_token), null);
  assert.equal(await empresas.identify(companyTokens.refresh_token), null);
  assert.equal(await empresas.identify(companyTokens.id_token), null);

  // An MCP token is not a session of the private ATS API.
  const api = await request(app).get('/api/empresa/contexto').set('Authorization', `Bearer ${companyTokens.access_token}`);
  assert.equal(api.status, 401, api.text);
  const apiJobs = await request(app).get('/api/empresa/contexto').set('Authorization', `Bearer ${jobsTokens.access_token}`);
  assert.equal(apiJobs.status, 401, apiJobs.text);
  assert.equal(supabaseCalls.length, 2);

  // Refresh rotation on the Empresas issuer keeps the token bound to Empresas.
  const refreshed = await request(app).post(`${EMPRESAS_MOUNT}/token`).type('form').send({
    grant_type: 'refresh_token', client_id: empresasClient, refresh_token: companyTokens.refresh_token,
  });
  assert.equal(refreshed.status, 200, refreshed.text);
  assert.notEqual(refreshed.body.refresh_token, companyTokens.refresh_token);
  assert.equal((await mcp('/mcp-empresas', refreshed.body.access_token)).status, 200);
  assert.equal((await mcp('/mcp', refreshed.body.access_token)).status, 401);
  const crossRefresh = await request(app).post(`${MOUNT}/token`).type('form').send({
    grant_type: 'refresh_token', client_id: vagasClient, refresh_token: refreshed.body.refresh_token,
  });
  assert.equal(crossRefresh.status, 400, crossRefresh.text);

  // Accounts outside the client's list, or refused upstream (account_type
  // other than COMPANY), never reach consent.
  empresasUpstream.next = outsider;
  const outside = await authorize({ mount: EMPRESAS_MOUNT, client: empresasClient, endpoint: empresasEndpoint,
    scope: 'offline_access empresa:read', consentTitle: 'ClusterJobs Empresas' });
  assert.equal(outside.redirect.searchParams.get('error'), 'access_denied');
  assert.equal(outside.redirect.searchParams.get('code'), null);
  empresasUpstream.next = new Error('Invalid Supabase identity');
  const candidate = await authorize({ mount: EMPRESAS_MOUNT, client: empresasClient, endpoint: empresasEndpoint,
    scope: 'offline_access empresa:read', consentTitle: 'ClusterJobs Empresas' });
  assert.equal(candidate.redirect.searchParams.get('error'), 'access_denied');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
