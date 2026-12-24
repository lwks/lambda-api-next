const express = require('express');
const { JwtVerifier } = require('aws-jwt-verify');
const { createMcpOidcAdapter, isOpaqueToken, DEFAULT_STORE_RPC } = require('./mcpOidcStore');
const { mountMcpInteractions } = require('./mcpOidcInteractions');

const MOUNT = '/oauth/mcp';
const READ_SCOPE = 'jobs:read';
const SCOPES = ['openid', 'offline_access', READ_SCOPE];
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// A profile describes one OAuth issuer and the MCP resource it protects. The
// ClusterJobs Vagas profile keeps the original names, paths and defaults.
const JOBS_PROFILE = Object.freeze({
  id: 'vagas',
  envPrefix: 'MCP',
  path: '/mcp',
  mount: MOUNT,
  scope: READ_SCOPE,
  scopes: Object.freeze([...SCOPES]),
  storeRpc: DEFAULT_STORE_RPC,
  cookieNames: undefined,
  bindingCookiePrefix: '__Host-cj_mcp_upstream_',
  resourceName: 'ClusterJobs Vagas',
  consentAccess: 'solicita acesso para consultar vagas públicas abertas.',
  consentRenewal: 'A conexão pode renovar o acesso à consulta enquanto estiver autorizada.',
  errorLabel: 'ClusterJobs OAuth callback failed',
  requireAllowedSubjects: false,
  accountType: undefined,
  distinctFrom: undefined,
});

const COMPANY_PROFILE = Object.freeze({
  id: 'empresas',
  envPrefix: 'MCP_EMPRESAS',
  path: '/mcp-empresas',
  mount: '/oauth/mcp-empresas',
  scope: 'empresa:read',
  scopes: Object.freeze(['openid', 'offline_access', 'empresa:read']),
  storeRpc: 'clusterjobs_mcp_empresas_oauth_store',
  cookieNames: Object.freeze({
    session: '_cje_session',
    interaction: '_cje_interaction',
    resume: '_cje_interaction_resume',
  }),
  bindingCookiePrefix: '__Host-cje_mcp_upstream_',
  resourceName: 'ClusterJobs Empresas',
  consentAccess: 'solicita acesso somente leitura às vagas e candidaturas da sua empresa no ClusterJobs.',
  consentRenewal: 'A conexão pode renovar o acesso de leitura enquanto estiver autorizada. Nenhum dado será alterado.',
  errorLabel: 'ClusterJobs Empresas OAuth callback failed',
  requireAllowedSubjects: true,
  accountType: 'COMPANY',
  distinctFrom: JOBS_PROFILE,
});

const envName = (profile, suffix) => `${profile.envPrefix}_${suffix}`;

function isRedirect(value) {
  const url = new URL(value);
  return url.href === value && !url.hash && !url.search && !url.username && !url.password &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port));
}

// Rejects a profile whose clients or secrets overlap with another issuer, so a
// credential or cookie from one connector never fits the other one.
function overlapsWith(env, other, { clients, upstreamId, jwks, cookieKeys }) {
  const otherClients = env[envName(other, 'OIDC_CLIENTS_JSON')];
  const otherIds = new Set(otherClients ? Object.keys(JSON.parse(otherClients)) : []);
  const otherUpstream = env[envName(other, 'SUPABASE_CLIENT_ID')];
  if (otherUpstream) otherIds.add(otherUpstream);
  const otherCookies = new Set((env[envName(other, 'OIDC_COOKIE_KEYS')] || '').split(',').filter(Boolean));
  const otherJwks = env[envName(other, 'OIDC_JWKS')] ? JSON.parse(env[envName(other, 'OIDC_JWKS')]) : {};
  const otherSecrets = new Set((Array.isArray(otherJwks.keys) ? otherJwks.keys : []).map(key => key?.d).filter(Boolean));
  return [...clients.keys(), upstreamId].some(id => otherIds.has(id))
    || cookieKeys.some(key => otherCookies.has(key))
    || jwks.keys.some(key => key?.d && otherSecrets.has(key.d));
}

function getIsolatedMcpConfig(env, profile = JOBS_PROFILE) {
  try {
    const publicUrl = env[envName(profile, 'PUBLIC_URL')];
    const resource = new URL(publicUrl);
    const upstreamProject = new URL(env.SUPABASE_URL);
    const suppliedClients = JSON.parse(env[envName(profile, 'OIDC_CLIENTS_JSON')]);
    const clients = new Map(Object.entries(suppliedClients));
    const subjectsJson = env[envName(profile, 'OIDC_ALLOWED_SUBJECTS_JSON')];
    if (profile.requireAllowedSubjects && !subjectsJson) return null;
    const allowedSubjects = new Map(Object.entries(JSON.parse(subjectsJson || '{}')));
    const jwks = JSON.parse(env[envName(profile, 'OIDC_JWKS')]);
    const cookieKeys = env[envName(profile, 'OIDC_COOKIE_KEYS')].split(',');
    const upstreamId = env[envName(profile, 'SUPABASE_CLIENT_ID')];
    const upstreamSecret = env[envName(profile, 'SUPABASE_CLIENT_SECRET')];
    const storeKey = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
    if (resource.protocol !== 'https:' || resource.pathname !== profile.path || !isRedirect(resource.href)
        || resource.href !== publicUrl || upstreamProject.protocol !== 'https:'
        || upstreamProject.pathname !== '/' || !isRedirect(upstreamProject.href)
        || !clients.size || clients.has(upstreamId) || !UUID.test(upstreamId) || !upstreamSecret || !storeKey
        || [...clients].some(([id, uris]) => !UUID.test(id) || !Array.isArray(uris) || !uris.length
          || uris.some(uri => !isRedirect(uri)))
        || [...allowedSubjects].some(([id, subjects]) => !clients.has(id) || !Array.isArray(subjects)
          || subjects.some(subject => !UUID.test(subject)))
        || (profile.requireAllowedSubjects && [...clients.keys()].some(id => !allowedSubjects.has(id)))
        || !Array.isArray(jwks.keys) || !jwks.keys.some(key => key.kty === 'EC' && key.crv === 'P-256' && key.d)
        || cookieKeys.some(key => !/^[\w-]{43,}$/.test(key))) return null;
    if (profile.distinctFrom && overlapsWith(env, profile.distinctFrom, { clients, upstreamId, jwks, cookieKeys })) {
      return null;
    }
    return {
      resource: resource.href, origin: resource.origin, issuer: `${resource.origin}${profile.mount}`,
      upstreamProject: upstreamProject.origin, upstreamIssuer: `${upstreamProject.origin}/auth/v1`,
      upstreamId, upstreamSecret, storeKey, clients, allowedSubjects, jwks, cookieKeys, profile,
    };
  } catch {
    return null;
  }
}

function subjectAllowed(config, clientId, accountId) {
  const subjects = config.allowedSubjects.get(clientId);
  return config.clients.has(clientId) && UUID.test(accountId) && (!subjects || subjects.includes(accountId));
}

// Checks the identity returned by the Supabase code exchange. Profiles with an
// account type also require that type in the verified Supabase access token.
function assertUpstreamIdentity(config, identity, access) {
  const accountType = config.profile?.accountType;
  if (!UUID.test(identity?.sub) || access.sub !== identity.sub || access.client_id !== config.upstreamId
      || access.is_anonymous !== false || access.role !== 'authenticated'
      || (accountType && access.app_metadata?.account_type !== accountType)) {
    throw new Error('Invalid Supabase identity');
  }
  return identity.sub;
}

function createUpstreamClient(config) {
  let pending;
  const verifier = JwtVerifier.create({
    issuer: config.upstreamIssuer, audience: 'authenticated',
    jwksUri: `${config.upstreamIssuer}/.well-known/jwks.json`,
  });

  async function getClient() {
    pending ||= import('openid-client').then(async lib => {
      const client = await lib.discovery(new URL(config.upstreamIssuer), config.upstreamId,
        config.upstreamSecret, lib.ClientSecretPost(config.upstreamSecret), {
          execute: [lib.enableNonRepudiationChecks],
        });
      const metadata = client.serverMetadata();
      for (const field of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
        if (new URL(metadata[field]).origin !== config.upstreamProject) {
          throw new Error('Unexpected Supabase endpoint');
        }
      }
      return { lib, client };
    }).catch(error => {
      pending = undefined;
      throw error;
    });
    return pending;
  }

  return {
    async begin(callback) {
      const { lib, client } = await getClient();
      const state = lib.randomState();
      const nonce = lib.randomNonce();
      const verifier = lib.randomPKCECodeVerifier();
      const url = lib.buildAuthorizationUrl(client, {
        redirect_uri: callback, scope: 'openid', state, nonce,
        code_challenge: await lib.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
      });
      return { state, nonce, verifier, url: url.href };
    },
    async finish(currentUrl, state, login) {
      const { lib, client } = await getClient();
      const result = await lib.authorizationCodeGrant(client, currentUrl, {
        expectedState: state, expectedNonce: login.nonce,
        pkceCodeVerifier: login.verifier, idTokenExpected: true,
      });
      const identity = result.claims();
      const access = await verifier.verify(result.access_token);
      return assertUpstreamIdentity(config, identity, access);
    },
  };
}

async function createProvider(config, { Adapter = createMcpOidcAdapter(config.upstreamProject, config.storeKey,
  undefined, config.profile.storeRpc), upstream = createUpstreamClient(config) } = {}) {
  const { Provider, errors } = await import('oidc-provider');
  const { profile } = config;
  const router = express.Router();
  const provider = new Provider(config.issuer, {
    adapter: Adapter,
    clients: [...config.clients].map(([id, uris]) => ({
      client_id: id, redirect_uris: uris, token_endpoint_auth_method: 'none',
      application_type: uris.some(uri => uri.startsWith('http:')) ? 'native' : 'web',
      response_types: ['code'], grant_types: ['authorization_code', 'refresh_token'],
      id_token_signed_response_alg: 'ES256',
    })),
    jwks: config.jwks,
    enabledJWA: { idTokenSigningAlgValues: ['ES256'] },
    cookies: { keys: config.cookieKeys,
      ...(profile.cookieNames ? { names: { ...profile.cookieNames } } : {}),
      short: { secure: true, httpOnly: true, sameSite: 'lax' },
      long: { secure: true, httpOnly: true, sameSite: 'lax' } },
    scopes: [...profile.scopes],
    subjectTypes: ['public'],
    clientBasedCORS: (_ctx, origin, client) => origin === config.origin
      || config.clients.get(client.clientId)?.some(uri => new URL(uri).origin === origin) === true,
    pkce: { required: () => true },
    routes: { authorization: '/authorize', token: '/token', jwks: '/jwks' },
    interactions: { url: (_ctx, interaction) => `${profile.mount}/interaction/${interaction.uid}` },
    findAccount: (ctx, accountId) => subjectAllowed(config, ctx.oidc.client?.clientId, accountId)
      ? { accountId, claims: () => ({ sub: accountId }) } : undefined,
    features: {
      devInteractions: { enabled: false },
      userinfo: { enabled: false },
      rpInitiatedLogout: { enabled: false },
      registration: { enabled: false },
      revocation: { enabled: true },
      resourceIndicators: {
        enabled: true,
        defaultResource: (_ctx, _client, candidates) =>
          !candidates || candidates.includes(config.resource) ? config.resource : undefined,
        useGrantedResource: () => true,
        getResourceServerInfo: (_ctx, resource) => {
          if (resource !== config.resource) throw new errors.InvalidTarget();
          return { scope: profile.scope, audience: config.resource, accessTokenFormat: 'opaque', accessTokenTTL: 900 };
        },
      },
    },
    ttl: { AccessToken: 900, AuthorizationCode: 120, Grant: 2592000, IdToken: 300,
      Interaction: 600, RefreshToken: 2592000, Session: 28800 },
    rotateRefreshToken: true,
    renderError: (ctx, out) => {
      ctx.set('Cache-Control', 'no-store');
      ctx.body = { error: out.error || 'server_error' };
    },
  });
  provider.proxy = true;
  provider.on('server_error', (_ctx, error) => {
    // Neither provider request objects nor upstream OAuth errors are safe to log.
    console.error(profile.errorLabel, error.name);
  });
  router.use((req, res, next) => {
    const origin = new URL(config.origin);
    req.headers['x-forwarded-proto'] = origin.protocol.slice(0, -1);
    req.headers['x-forwarded-host'] = origin.host;
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  // Native OAuth clients may use variable loopback ports under RFC 8252.
  // ClusterJobs only registers the specific pilot port and callback.
  router.get('/authorize', (req, res, next) => {
    const { client_id: id, redirect_uri: uri } = req.query;
    if (!config.clients.get(id)?.includes(uri)) return res.status(400).json({ error: 'invalid_request' });
    // Require interactive consent if a client asks for a refresh token without
    // supplying an OIDC prompt. Requests explicitly opting into prompt=none
    // keep the provider's normal silent-sign-in behavior.
    const target = new URL(req.url, config.origin);
    if (target.searchParams.get('scope')?.split(' ').includes('offline_access')
        && !target.searchParams.has('prompt')) {
      target.searchParams.set('prompt', 'consent');
      req.url = target.pathname + target.search;
      req.originalUrl = profile.mount + req.url;
    }
    return next();
  });
  mountMcpInteractions(router, config, provider, Adapter, upstream, subjectAllowed);
  router.use(provider.callback());
  router.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    return res.status(400).json({ error: 'authorization_failed' });
  });
  return { router, provider };
}

function createIsolatedMcpProvider(env = process.env, { profile = JOBS_PROFILE, ...dependencies } = {}) {
  const config = getIsolatedMcpConfig(env, profile);
  let pending;
  function instance() {
    pending ||= createProvider(config, dependencies).catch(error => {
      pending = undefined;
      throw error;
    });
    return pending;
  }
  // Returns the account and client of a valid access token for this resource.
  async function identify(token) {
    if (!config || !isOpaqueToken(token)) return null;
    const { provider } = await instance();
    const access = await provider.AccessToken.find(token);
    if (!access || access.isExpired || access.aud !== config.resource || !access.scopes.has(profile.scope)
        || !subjectAllowed(config, access.clientId, access.accountId)) return null;
    return { sub: access.accountId, clientId: access.clientId };
  }
  return {
    config,
    async dispatch(req, res, next) {
      if (!config) return res.status(503).json({ error: 'service_unavailable' });
      let mounted;
      try { mounted = await instance(); } catch {
        return res.status(503).json({ error: 'service_unavailable' });
      }
      return mounted.router(req, res, next);
    },
    async allows(token) {
      return Boolean(await identify(token));
    },
    identify,
  };
}

module.exports = {
  createIsolatedMcpProvider, getIsolatedMcpConfig, assertUpstreamIdentity,
  MOUNT, READ_SCOPE, SCOPES, JOBS_PROFILE, COMPANY_PROFILE,
};
