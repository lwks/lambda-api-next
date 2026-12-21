const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync } = require('node:crypto');
const request = require('supertest');
const { createIsolatedMcpProvider, MOUNT } = require('../../auth/mcpOidcProvider');

const origin = 'https://mcp.example.test';
const project = 'https://supabase.example.test';
const endpoint = `${origin}/mcp`;
const client = '25391c01-6929-4a43-9f55-acb63d1cb62f';
const redirectUri = 'https://client.example.test/callback';
const subject = 'e4bd1ec2-b72d-4d06-bfb7-692a4df4b07c';
const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const entries = new Map();
class Adapter {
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
}
const upstream = {
  async begin(callback) {
    assert.equal(callback, `${origin}${MOUNT}/supabase/callback`);
    return { state: 'this_is_a_test_upstream_state', nonce: 'simulated', verifier: 'simulated',
      url: `${project}/authorize` };
  },
  async finish(url, state, login) {
    assert.equal(url.searchParams.get('code'), 'test-upstream-code');
    assert.equal(state, 'this_is_a_test_upstream_state');
    assert.equal(login.nonce, 'simulated');
    return subject;
  },
};
const env = {
  MCP_PUBLIC_URL: endpoint, SUPABASE_URL: project, SUPABASE_SECRET_KEY: 'fictional',
  MCP_OIDC_CLIENTS_JSON: JSON.stringify({ [client]: [redirectUri] }),
  MCP_OIDC_JWKS: JSON.stringify({ keys: [{ ...keys.privateKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256' }] }),
  MCP_OIDC_COOKIE_KEYS: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  MCP_SUPABASE_CLIENT_ID: '190ad79a-0896-4df4-a3be-4d30b093bf54',
  MCP_SUPABASE_CLIENT_SECRET: 'fictional-dev-secret',
};
const service = createIsolatedMcpProvider(env, { Adapter, upstream });
const { createMcpOAuth, jobsMcpOAuth } = require('../../auth/mcpOAuth');
Object.assign(jobsMcpOAuth, createMcpOAuth({ service }));
const app = require('../../app');
const { lambdaHandler } = require('../../handler');
const cookies = new Map();

async function send(target, method = 'get', fields, requestOrigin = origin) {
  const url = new URL(target, origin);
  assert.equal(url.origin, origin);
  let call = request(app)[method](url.pathname + url.search);
  const header = [...cookies.values()].filter(cookie => url.pathname.startsWith(cookie.path))
    .map(cookie => cookie.pair).join('; ');
  if (header) call = call.set('Cookie', header);
  if (fields) {
    if (requestOrigin !== null) call = call.set('Origin', requestOrigin);
    call = call.type('form').send(fields);
  }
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

async function main() {
  const discovery = await send(`${MOUNT}/.well-known/openid-configuration`);
  assert.equal(discovery.status, 200, discovery.text);
  assert.equal(discovery.body.issuer, origin + MOUNT);
  assert.equal(discovery.body.authorization_endpoint, origin + MOUNT + '/authorize');
  assert.equal(discovery.body.registration_endpoint, undefined);
  const metadata = await send(`/.well-known/oauth-authorization-server${MOUNT}`);
  assert.equal(metadata.status, 200, metadata.text);
  assert.equal(metadata.body.token_endpoint, discovery.body.token_endpoint);
  const resource = await send('/.well-known/oauth-protected-resource/mcp');
  assert.deepEqual(resource.body.authorization_servers, [origin + MOUNT]);
  const verifier = 'a'.repeat(64);
  const params = { client_id: client, redirect_uri: redirectUri, response_type: 'code', state: 'client-state',
    scope: 'openid offline_access jobs:read', resource: endpoint,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' };
  const authorize = values => send(`${MOUNT}/authorize?${new URLSearchParams(values)}`);
  assert.equal((await authorize({ ...params, redirect_uri: 'https://other.example.test/callback' })).status, 400);
  assert.equal((await authorize({ ...params, redirect_uri: 'https://client.example.test/other-path' })).status, 400);
  const noPkce = await authorize({ ...params, code_challenge: '', code_challenge_method: '' });
  assert.equal(new URL(noPkce.headers.location).searchParams.get('error'), 'invalid_request');
  const rawQueryString = new URLSearchParams(params).toString();
  const path = `${MOUNT}/authorize`;
  const lambda = await lambdaHandler({
    version: '2.0', rawPath: path, rawQueryString,
    requestContext: { http: { method: 'GET', path, sourceIp: '192.0.2.1' } },
    headers: { host: new URL(origin).host },
  }, {});
  assert.equal(lambda.statusCode, 303, lambda.body);
  assert.ok(lambda.cookies?.some(cookie => /Secure; HttpOnly/i.test(cookie)));
  const lambdaInteractionPath = new URL(lambda.headers.location, origin).pathname;
  const lambdaInteraction = await lambdaHandler({
    version: '2.0', rawPath: lambdaInteractionPath, rawQueryString: '',
    requestContext: { http: { method: 'GET', path: lambdaInteractionPath, sourceIp: '192.0.2.1' } },
    headers: { host: new URL(origin).host },
    cookies: lambda.cookies.map(cookie => cookie.split(';', 1)[0]),
  }, {});
  assert.equal(lambdaInteraction.statusCode, 303, lambdaInteraction.body);
  const cookieName = '__Host-cj_mcp_upstream_this_is_a_test_upstream_state';
  const binding = lambdaInteraction.cookies?.find(cookie => cookie.startsWith(cookieName + '='));
  assert.ok(binding);
  for (const attribute of ['Max-Age=600', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) {
    assert.ok(binding.split('; ').includes(attribute));
  }
  let r = await authorize(params);
  assert.equal(r.status, 303, r.text);
  const start = r.headers.location;
  r = await send(start);
  assert.equal(r.headers.location, `${project}/authorize`, r.text);
  const callback = `${MOUNT}/supabase/callback?code=test-upstream-code&state=this_is_a_test_upstream_state`;
  await request(app).get(callback).expect(400);
  await request(app).get(callback).set('Cookie', `${cookieName}=${'a'.repeat(43)}`).expect(400);
  const saved = await new Adapter('SupabaseLogin').find('this_is_a_test_upstream_state');
  assert.equal(saved.consumed, undefined);
  assert.match(saved.binding, /^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(saved).includes(cookies.get(cookieName + '/').pair.split('=')[1]));
  r = await send(callback);
  assert.equal(r.status, 303, r.text);
  assert.ok(r.headers['set-cookie'].some(cookie => cookie.startsWith(cookieName + '=;')));
  assert.equal((await send(callback)).status, 400);
  r = await send(r.headers.location);
  assert.equal(r.status, 303, r.text);
  r = await send(r.headers.location);
  assert.equal(r.status, 303, r.text);
  const consent = r.headers.location;
  r = await send(consent);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.headers['referrer-policy'], 'same-origin');
  assert.equal(r.headers['content-security-policy'],
    `default-src 'none'; form-action 'self' ${redirectUri}; base-uri 'none'; frame-ancestors 'none'`);
  const csrf = r.text.match(/name="csrf" value="([^"]+)"/)?.[1];
  assert.ok(csrf);
  assert.equal((await send(consent, 'post', { csrf, decision: 'approve' }, 'null')).status, 400);
  assert.equal((await send(consent, 'post', { csrf, decision: 'approve' }, null)).status, 400);
  assert.equal((await send(consent, 'post', { csrf: 'x'.repeat(32), decision: 'approve' })).status, 400);
  r = await send(consent, 'post', { csrf, decision: 'approve' });
  assert.equal(r.status, 303, r.text);
  r = await send(r.headers.location);
  const redirect = new URL(r.headers.location);
  assert.equal(redirect.origin + redirect.pathname, redirectUri);
  assert.equal(redirect.searchParams.get('state'), 'client-state');
  const code = redirect.searchParams.get('code');
  assert.ok(code, r.text);
  const exchange = { grant_type: 'authorization_code', client_id: client, redirect_uri: redirectUri,
    code_verifier: verifier, code, resource: endpoint };
  const token = values => send(discovery.body.token_endpoint, 'post', values);
  assert.equal((await token({ ...exchange, code_verifier: 'b'.repeat(64) })).status, 400);
  r = await token(exchange);
  assert.equal(r.status, 200, r.text);
  assert.ok(r.body.refresh_token);
  assert.ok(r.body.id_token);
  assert.equal(await service.allows(r.body.access_token), true);
  assert.equal(await service.allows(r.body.id_token), false);
  assert.equal(await service.allows(r.body.refresh_token), false);
  assert.equal(await service.allows('supabase.access.token'), false);
  const refresh = { grant_type: 'refresh_token', client_id: client, refresh_token: r.body.refresh_token };
  r = await token(refresh);
  assert.equal(r.status, 200, r.text);
  assert.notEqual(r.body.refresh_token, refresh.refresh_token);
  assert.equal(await service.allows(r.body.access_token), true);
  assert.equal((await token(exchange)).status, 400);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
