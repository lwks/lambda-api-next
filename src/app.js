const express = require('express');
const routes = require('./routes');
const { error } = require('./utils/response');
const { NotFoundError, ValidationError } = require('./utils/errors');
const swaggerUi = require('swagger-ui-express');
const { swaggerSpec } = require('./swagger');
const { requestLogger } = require('./middleware/requestLogger');
const { createJobsMcpRouter } = require('./routes/jobsMcp');
const { jobsMcpOAuth } = require('./auth/mcpOAuth');
const { MOUNT: OAUTH_MOUNT } = require('./auth/mcpOidcProvider');

const app = express();

const corsMiddleware = (req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  return next();
};

app.use('/api/bi', (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
app.use('/mcp', createJobsMcpRouter());
app.get(/^\/\.well-known\/oauth-protected-resource(?:\/.*)?$/, jobsMcpOAuth.metadata);
app.get(`/.well-known/oauth-authorization-server${OAUTH_MOUNT}`, (req, res, next) => {
  req.url = '/.well-known/oauth-authorization-server';
  req.originalUrl = `${OAUTH_MOUNT}${req.url}`;
  return jobsMcpOAuth.authorizationServer(req, res, next);
});
app.use(OAUTH_MOUNT, jobsMcpOAuth.authorizationServer);
app.use(corsMiddleware);

if (require('./harness/config').isLocalHarness()) {
  app.use('/__local', require('./harness/cvStorage').fileRouter());
}

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
app.get('/docs.json', (req, res) => {
  res.json(swaggerSpec);
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api', requestLogger, routes);

app.use((req, res, next) => {
  next(new NotFoundError('Resource not found'));
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  // JSON parser errors can include fragments of the submitted email body.
  if ((/^\/api\/emails\/?$/i.test(req.path) || /^\/api\/bi(?:\/|$)/i.test(req.path))
      && err.type === 'entity.parse.failed') {
    return error(res, 'Invalid JSON body', 400);
  }
  if (err instanceof ValidationError) {
    return error(res, err.message, err.statusCode, err.details);
  }
  if (err instanceof NotFoundError) {
    return error(res, err.message, err.statusCode);
  }
  if (err.statusCode) {
    return error(res, err.message || 'Unexpected error', err.statusCode, err.details);
  }

  // eslint-disable-next-line no-console
  console.error('Unhandled error', err);
  return error(res, 'Internal server error', 500);
});

module.exports = app;
