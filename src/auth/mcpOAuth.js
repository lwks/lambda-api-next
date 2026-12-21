const { JwtVerifier } = require('aws-jwt-verify');

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const METADATA_ROOT = '/.well-known/oauth-protected-resource';
const SCOPES = ['openid', 'offline_access'];

function canonicalHttps(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash) return url;
  } catch {
    return null;
  }
  return null;
}

function getMcpOAuthConfig(env) {
  const resource = canonicalHttps(env.MCP_PUBLIC_URL);
  const project = canonicalHttps(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL);
  const clients = new Set((env.MCP_OAUTH_CLIENT_IDS || '').split(/[\s,]+/).filter(Boolean));
  if (!resource?.pathname.endsWith('/mcp') || resource.href !== env.MCP_PUBLIC_URL
      || project?.pathname !== '/' || !clients.size || [...clients].some(id => !UUID.test(id))) return null;
  const issuer = `${project.origin}/auth/v1`;
  const metadataPath = `${METADATA_ROOT}${resource.pathname}`;
  return {
    resource: resource.href,
    issuer,
    jwksUri: `${issuer}/.well-known/jwks.json`,
    metadataPath,
    metadataUrl: `${resource.origin}${metadataPath}`,
    clients,
  };
}

function createMcpOAuth({ env = process.env, createVerifier = options => JwtVerifier.create(options) } = {}) {
  const config = getMcpOAuthConfig(env);
  let verifier;

  function authorizeError(status, headers) {
    return Response.json(
      { error: status === 401 ? 'authentication_required' : 'service_unavailable' },
      { status, headers: { 'Cache-Control': 'no-store', ...headers } },
    );
  }

  async function challenge(request) {
    if (!config) return authorizeError(503);
    const authorization = request.headers.get('authorization');
    const token = authorization?.match(/^Bearer ([\w.-]+)$/i)?.[1];
    if (token) {
      try {
        verifier ??= createVerifier({ issuer: config.issuer, audience: config.resource, jwksUri: config.jwksUri });
        const claims = await verifier.verify(token);
        if (claims.iss === config.issuer && claims.aud === config.resource
            && typeof claims.sub === 'string' && UUID.test(claims.sub)
            && Number.isInteger(claims.exp) && claims.exp > Date.now() / 1000
            && claims.role === 'authenticated' && claims.is_anonymous === false
            && claims.clusterjobs_mcp_access === true && config.clients.has(claims.client_id)) return null;
      } catch {
        // Authentication failures do not expose tokens or verifier details.
      }
    }
    return authorizeError(401, {
      'WWW-Authenticate': `Bearer resource_metadata="${config.metadataUrl}", scope="openid"${authorization ? ', error="invalid_token"' : ''}`,
    });
  }

  function metadata(req, res) {
    res.set('Cache-Control', 'no-store');
    if (!config) return res.status(503).json({ error: 'service_unavailable' });
    if (![METADATA_ROOT, `${METADATA_ROOT}/mcp`, config.metadataPath].includes(req.path)) {
      return res.status(404).json({ error: 'not_found' });
    }
    return res.json({
      resource: config.resource,
      authorization_servers: [config.issuer],
      scopes_supported: SCOPES,
      bearer_methods_supported: ['header'],
      resource_name: 'ClusterJobs Vagas',
    });
  }

  return { challenge, metadata };
}

const jobsMcpOAuth = createMcpOAuth();

module.exports = { createMcpOAuth, jobsMcpOAuth };
