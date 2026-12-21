const { createIsolatedMcpProvider, READ_SCOPE, SCOPES } = require('./mcpOidcProvider');
const { isOpaqueToken } = require('./mcpOidcStore');

const METADATA_ROOT = '/.well-known/oauth-protected-resource';

function createMcpOAuth({ env = process.env, service = createIsolatedMcpProvider(env) } = {}) {
  const config = service.config;
  function authorizeError(status, headers) {
    return Response.json(
      { error: status === 401 ? 'authentication_required' : 'service_unavailable' },
      { status, headers: { 'Cache-Control': 'no-store', ...headers } },
    );
  }

  async function challenge(request) {
    if (!config) return authorizeError(503);
    const authorization = request.headers.get('authorization');
    const token = authorization?.match(/^Bearer (\S+)$/i)?.[1];
    try {
      if (isOpaqueToken(token) && await service.allows(token)) return null;
    } catch {
      return authorizeError(503);
    }
    return authorizeError(401, {
      'WWW-Authenticate': `Bearer resource_metadata="${config.origin}${METADATA_ROOT}/mcp", scope="${READ_SCOPE}"${authorization ? ', error="invalid_token"' : ''}`,
    });
  }

  function metadata(req, res) {
    res.set('Cache-Control', 'no-store');
    if (!config) return res.status(503).json({ error: 'service_unavailable' });
    if (![METADATA_ROOT, `${METADATA_ROOT}/mcp`].includes(req.path)) {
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

  return { challenge, metadata, authorizationServer: service.dispatch };
}

const jobsMcpOAuth = createMcpOAuth();

module.exports = { createMcpOAuth, jobsMcpOAuth };
