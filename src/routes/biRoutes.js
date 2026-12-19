const express = require('express');
const { createAuthGuard } = require('../middleware/auth');
const { getAuthProvider, verifyAccessToken } = require('../auth/accessTokenVerifier');
const { isLocalHarness } = require('../harness/config');
const { ForbiddenError, NotFoundError, ValidationError, ExternalServiceError } = require('../utils/errors');
const { success, error } = require('../utils/response');
const { createSources } = require('../services/bi/sources');
const { filterOptions, searchProfiles, FACETS } = require('../services/bi/candidates');
const { buildReport, reportCsv, normalizeStatus } = require('../services/bi/report');

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const LOCAL_ID = /^[\w-]{1,80}$/;

function normalizedId(value, local) {
  if (typeof value !== 'string') return null;
  if (UUID.test(value)) return value.toLowerCase();
  return local && LOCAL_ID.test(value) ? value : null;
}

function readScalar(query, field, maxLength) {
  const value = query[field];
  if (value === undefined) return '';
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new ValidationError('Parâmetro inválido: ' + field);
  }
  return value.trim();
}

function readSkills(query, field) {
  if (!Object.hasOwn(query, field)) return [];
  const selected = Array.isArray(query[field]) ? query[field] : [query[field]];
  if (selected.length > 20 || selected.some(value => typeof value !== 'string' || value.length > 100)) {
    throw new ValidationError('Parâmetro inválido: ' + field);
  }
  return selected.map(value => value.trim()).filter(Boolean);
}

function createBiRouter({ env = process.env, sources = createSources({ env }),
  verifyToken = token => {
    if (getAuthProvider(env) !== 'supabase') throw new ForbiddenError('Acesso ao BI indisponível.');
    return verifyAccessToken(token, {
      env,
      fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(5_000) }),
    });
  },
} = {}) {
  const router = express.Router();
  router.use(createAuthGuard({ verifyToken }));
  router.use((req, res, next) => {
    try {
      const local = isLocalHarness(env);
      const subject = normalizedId(req.auth?.sub, local);
      const permitted = (env.BI_ALLOWED_USER_SUBS || '').split(',').map(id => normalizedId(id.trim(), local));
      if (!subject || !permitted.includes(subject)) throw new ForbiddenError('Acesso ao BI não permitido.');
      return next();
    } catch (err) {
      return next(err);
    }
  });
  const route = handler => (req, res, next) => Promise.resolve().then(() => handler(req, res)).catch(next);
  const searchable = profiles => {
    const local = isLocalHarness(env);
    return profiles.filter(profile => normalizedId(profile.candidato_sub, local));
  };

  async function collectReport(req) {
    const vacancy = readScalar(req.query, 'vacancy', 160);
    const status = readScalar(req.query, 'status', 100);
    const filters = { vacancy, status: status ? normalizeStatus(status) : '' };
    const [jobs, applications, profiles, users, auth] = await Promise.all([
      sources.jobs(), sources.applications(), sources.profiles(), sources.users(), sources.auth(),
    ]);
    return buildReport({ jobs, applications, profiles, users }, auth, filters);
  }

  router.get('/access', (req, res) => success(res, { allowed: true }));
  router.get('/report', route(async (req, res) => success(res, await collectReport(req))));
  router.get('/export.csv', route(async (req, res) => {
    const csv = reportCsv(await collectReport(req));
    return res.attachment('clusterjobs-bi.csv').type('text/csv').send(csv);
  }));
  router.get('/filters', route(async (req, res) => {
    const { value, collectedAt } = await sources.profiles();
    return success(res, { ...filterOptions(searchable(value)), collected_at: collectedAt });
  }));
  router.get('/candidates', route(async (req, res) => {
    const rawPage = readScalar(req.query, 'page', 16);
    const page = rawPage ? Number(rawPage) : 1;
    if ((rawPage && !/^\d+$/.test(rawPage)) || !Number.isSafeInteger(page) || page < 1) {
      throw new ValidationError('Página inválida.');
    }
    const filters = Object.fromEntries(['text', ...Object.keys(FACETS)].map(field => [
      field, field === 'hardSkill' || field === 'softSkill'
        ? readSkills(req.query, field) : readScalar(req.query, field, 100),
    ]));
    const { value, collectedAt } = await sources.profiles();
    return success(res, { ...searchProfiles(searchable(value), filters, page), collected_at: collectedAt });
  }));
  router.get('/candidates/:id', route(async (req, res) => {
    const local = isLocalHarness(env);
    const id = normalizedId(req.params.id, local);
    if (!id) throw new ValidationError('Identificador inválido.');
    const { value, collectedAt } = await sources.profiles();
    const profile = value.find(record => normalizedId(record.candidato_sub, local) === id);
    if (!profile) throw new NotFoundError('Candidato não encontrado.');
    return success(res, { profile, collected_at: collectedAt });
  }));
  router.use((req, res, next) => next(new NotFoundError('Rota de BI não encontrada.')));
  router.use((err, req, res, next) => {
    if (err instanceof ExternalServiceError) return error(res, 'Autenticação indisponível.', 503);
    if (err instanceof URIError) return error(res, 'Identificador inválido.', 400);
    if (err.statusCode) return error(res, err.message, err.statusCode);
    return error(res, 'Internal server error', 500);
  });
  return router;
}

module.exports = { createBiRouter };
