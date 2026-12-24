const { createIsolatedMcpProvider, JOBS_PROFILE, COMPANY_PROFILE } = require('./mcpOidcProvider');
const { isOpaqueToken } = require('./mcpOidcStore');

const METADATA_ROOT = '/.well-known/oauth-protected-resource';

function createMcpOAuth({ env = process.env, profile = JOBS_PROFILE,
  service = createIsolatedMcpProvider(env, { profile }) } = {}) {
  const config = service.config;
  const metadataPath = `${METADATA_ROOT}${profile.path}`;
  // The Vagas resource also answers the bare metadata root, as before.
  const metadataPaths = profile === JOBS_PROFILE ? [METADATA_ROOT, metadataPath] : [metadataPath];
  function authorizeError(status, headers) {
    return Response.json(
      { error: status === 401 ? 'authentication_required' : 'service_unavailable' },
      { status, headers: { 'Cache-Control': 'no-store', ...headers } },
    );
  }

  // Resolves to { identity } for a valid token or { challenge } with the HTTP
  // response to return. Services without identify() only answer allows().
  async function authenticate(request) {
    if (!config) return { challenge: authorizeError(503) };
    const authorization = request.headers.get('authorization');
    const token = authorization?.match(/^Bearer (\S+)$/i)?.[1];
    try {
      if (isOpaqueToken(token)) {
        if (typeof service.identify === 'function') {
          const identity = await service.identify(token);
          if (identity) return { identity: { ...identity, token } };
        } else if (await service.allows(token)) {
          return { identity: { token } };
        }
      }
    } catch {
      return { challenge: authorizeError(503) };
    }
    return { challenge: authorizeError(401, {
      'WWW-Authenticate': `Bearer resource_metadata="${config.origin}${metadataPath}", scope="${profile.scope}"${authorization ? ', error="invalid_token"' : ''}`,
    }) };
  }

  async function challenge(request) {
    return (await authenticate(request)).challenge || null;
  }

  function metadata(req, res) {
    res.set('Cache-Control', 'no-store');
    if (!config) return res.status(503).json({ error: 'service_unavailable' });
    if (!metadataPaths.includes(req.path)) {
      return res.status(404).json({ error: 'not_found' });
    }
    return res.json({
      resource: config.resource,
      authorization_servers: [config.issuer],
      scopes_supported: [...profile.scopes],
      bearer_methods_supported: ['header'],
      resource_name: profile.resourceName,
    });
  }

  return { challenge, authenticate, metadata, authorizationServer: service.dispatch, profile };
}

const jobsMcpOAuth = createMcpOAuth();
const companyMcpOAuth = createMcpOAuth({ profile: COMPANY_PROFILE });

module.exports = { createMcpOAuth, jobsMcpOAuth, companyMcpOAuth };
