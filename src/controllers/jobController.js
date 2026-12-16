const { createEntityService } = require('../services/entityServiceFactory');
const { TABLE_NAMES } = require('../config/tableNames');
const { validateRequiredFields } = require('../utils/validators');
const { success, created, noContent } = require('../utils/response');
const { decodeLastKey, encodeLastKey } = require('../utils/pagination');
const { ValidationError } = require('../utils/errors');
const { ForbiddenError } = require('../utils/errors');
const { logger } = require('../utils/logger');
const lifecycle = require('../services/jobLifecycleService');
const companyAccess = require('../services/companyAccessService');

const protectedFields = ['owner_sub', 'status', 'ciclo_atual', 'encerrada_em', 'reaberta_em', 'motivo_encerramento', 'papeis_responsaveis',
  'empresa_id', 'gestor_responsavel_sub', 'gestor_responsavel_nome', 'recrutador_responsavel_sub', 'recrutador_responsavel_nome', 'versao_responsaveis', 'permissoes', 'entityType', 'id', 'createdAt', 'updatedAt'];
function editableJob(body) {
  return Object.fromEntries(Object.entries(body || {}).filter(([field]) => !protectedFields.includes(field)));
}

function responsibleRoles(value) {
  if (value === undefined) return ['gestor'];
  if (!Array.isArray(value) || value[0] !== 'gestor'
    || !((value.length === 1) || (value.length === 2 && value[1] === 'recrutador'))) {
    throw new ValidationError('papeis_responsaveis deve conter gestor e, opcionalmente, recrutador.');
  }
  return value;
}

function publicJob(job) {
  const { motivo_encerramento, papeis_responsaveis, empresa_id, owner_sub, gestor_responsavel_sub, gestor_responsavel_nome, recrutador_responsavel_sub, recrutador_responsavel_nome, versao_responsaveis, permissoes, ...visible } = job;
  return visible;
}

const jobService = createEntityService('job', TABLE_NAMES.job);

async function createJob(req, res, next) {
  try {
    logger.info('Received request to create job', { requestId: req.authRequestId });
    logger.info('Validating required fields for job creation', { requiredFields: ['guid_id'] });
    validateRequiredFields(req.body, ['guid_id']);
    if (!req.auth?.sub) throw new ValidationError('Authenticated company identity missing');
    const access = companyAccess.requireManager(await companyAccess.context(req.auth));
    const responsible = access.member
      ? await companyAccess.responsible(access, req.body.gestor_responsavel_sub) : null;
    const recruiter = access.member ? await companyAccess.responsible(access, req.body.recrutador_responsavel_sub, 'RECRUTADOR') : null;
    logger.info('Validation succeeded for job creation');
    const job = await jobService.create({
      ...editableJob(req.body),
      papeis_responsaveis: responsibleRoles(req.body.papeis_responsaveis),
      owner_sub: req.auth.sub,
      status: 'Aberto',
      ciclo_atual: 1,
      ...(responsible ? { empresa_id: access.member.empresa_id, gestor_responsavel_sub: responsible.sub, recrutador_responsavel_sub: recruiter.sub, versao_responsaveis: 0 } : {}),
    }, { access, responsible: responsible ? [responsible, recruiter] : undefined });
    logger.info('Job persisted in DynamoDB', { jobId: job.id });
    return created(res, await companyAccess.privateJob(access, job));
  } catch (error) {
    logger.error('Failed to create job', { error: error.message, stack: error.stack });
    return next(error);
  }
}

async function listJobs(req, res, next) {
  try {
    logger.info('Received request to list jobs', { query: req.query });
    const limitParam = Number.parseInt(req.query.limit, 10);
    const limit = Number.isNaN(limitParam) ? 20 : Math.min(Math.max(limitParam, 1), 100);
    const lastKey = decodeLastKey(req.query.lastKey);
    const status = req.query.status || 'open';
    if (!['open', 'closed'].includes(status)) throw new ValidationError('status must be open or closed');
    logger.info('Listing jobs with pagination parameters', { limit, hasLastKey: Boolean(lastKey) });
    const result = await jobService.list({ limit, lastKey, jobStatus: status });
    if (!result.items || result.items.length === 0) {
      logger.warn('Job list returned no items', { limit, hasLastKey: Boolean(lastKey) });
    }
    logger.info('Job list retrieved from DynamoDB', {
      itemCount: result.items ? result.items.length : 0,
      hasMore: Boolean(result.lastEvaluatedKey),
    });
    return success(res, {
      items: result.items.map(publicJob),
      lastKey: encodeLastKey(result.lastEvaluatedKey),
    });
  } catch (error) {
    logger.error('Failed to list jobs', { error: error.message, stack: error.stack });
    return next(error);
  }
}

async function listCompanyJobs(req, res, next) {
  try {
    if (!req.auth?.sub) throw new ForbiddenError('Authenticated company identity missing');
    const access = await companyAccess.context(req.auth);
    const items = await companyAccess.listJobs(access, jobService);
    return success(res, { items: await Promise.all(items.map(job => companyAccess.privateJob(access, job))) });
  } catch (error) {
    return next(error);
  }
}

async function closeJob(req, res, next) {
  try {
    if (!req.auth?.sub) throw new ForbiddenError('Authenticated company identity missing');
    const reason = req.body?.motivo_encerramento;
    if (reason !== undefined && (typeof reason !== 'string' || reason.trim().length > 1000)) {
      throw new ValidationError('motivo_encerramento must be a string of at most 1000 characters');
    }
    const access = await companyAccess.context(req.auth);
    const job = await lifecycle.transition(req.params.id, req.auth.sub, 'close', {
      reason: reason?.trim() || undefined, expectedCycle: req.body?.ciclo,
      access,
    });
    return success(res, await companyAccess.privateJob(access, job));
  } catch (error) {
    return next(error);
  }
}

async function reopenJob(req, res, next) {
  try {
    const access = await companyAccess.context(req.auth);
    const job = await lifecycle.transition(req.params.id, req.auth?.sub, 'reopen', { expectedCycle: req.body?.ciclo, access });
    return success(res, await companyAccess.privateJob(access, job));
  } catch (error) { return next(error); }
}

async function getJob(req, res, next) {
  try {
    logger.info('Received request to fetch job', { params: req.params });
    const job = await jobService.findById(req.params.id);
    logger.info('Job fetched from DynamoDB', { jobId: job.id });
    return success(res, publicJob(job));
  } catch (error) {
    logger.error('Failed to fetch job', { params: req.params, error: error.message, stack: error.stack });
    return next(error);
  }
}

async function updateJob(req, res, next) {
  try {
    logger.info('Received request to update job', { params: req.params, requestId: req.authRequestId });
    const { guid_id, ...updates } = editableJob(req.body);
    const existing = await jobService.findById(req.params.id, { consistentRead: true });
    const access = await companyAccess.authorizeJob(req.auth, existing, 'gerenciar');
    if (existing.status === 'Encerrada') {
      const conflict = new Error('Closed vacancies cannot be changed');
      conflict.statusCode = 409;
      throw conflict;
    }
    const job = access.member
      ? await require('../services/jobAssignmentService').save(access, existing, req.body, updates)
      : await jobService.update(req.params.id, updates, { expectedCycle: lifecycle.cycleOf(existing), ownerSub: req.auth?.sub, access });
    logger.info('Job updated in DynamoDB', { jobId: job.id });
    return success(res, await savedProjection(access, job));
  } catch (error) {
    logger.error('Failed to update job', {
      params: req.params,
      error: error.message,
      stack: error.stack,
    });
    return next(error);
  }
}

async function deleteJob(req, res, next) {
  try {
    logger.info('Received request to delete job', { params: req.params });
    const existing = await jobService.findById(req.params.id, { consistentRead: true });
    const access = companyAccess.requireManager(await companyAccess.authorizeJob(req.auth, existing, 'gerenciar'));
    if (!companyAccess.permissions(access, existing).excluir) {
      if (existing.status === 'Encerrada' && existing.owner_sub === access.sub) {
        throw Object.assign(new Error('Closed vacancies cannot be deleted'), { statusCode: 409 });
      }
      throw new ForbiddenError('Exclusão não permitida.');
    }
    if (existing.owner_sub !== access.sub) throw new ForbiddenError('Somente o autor pode excluir a vaga.');
    if (existing.status === 'Encerrada') {
      const conflict = new Error('Closed vacancies cannot be deleted');
      conflict.statusCode = 409;
      throw conflict;
    }
    if (lifecycle.cycleOf(existing) > 1) throw new ForbiddenError('Vagas com histórico de reabertura não podem ser excluídas.');
    await jobService.remove(req.params.id, { access });
    logger.info('Job removed from DynamoDB', { jobId: req.params.id });
    return noContent(res);
  } catch (error) {
    logger.error('Failed to delete job', { params: req.params, error: error.message, stack: error.stack });
    return next(error);
  }
}

async function getPrivateJob(req, res, next) {
  try {
    const job = await jobService.findById(req.params.id, { consistentRead: true });
    const access = await companyAccess.authorizeJob(req.auth, job);
    return success(res, await companyAccess.privateJob(access, job));
  } catch (error) { return next(error); }
}

async function changeResponsible(req, res, next) {
  try {
    if (Object.keys(req.body || {}).some(key => !['gestor_responsavel_sub', 'recrutador_responsavel_sub', 'versao_responsaveis'].includes(key))) throw new ValidationError('Informe somente os responsáveis e sua versão.');
    const job = await jobService.findById(req.params.id, { consistentRead: true });
    const access = await companyAccess.authorizeJob(req.auth, job, 'gerenciar');
    const updated = await require('../services/jobAssignmentService').save(access, job, req.body);
    return success(res, await savedProjection(access, updated));
  } catch (error) { return next(error); }
}

async function savedProjection(previousAccess, job) {
  try {
    const access = await companyAccess.context(previousAccess.sub);
    const current = await jobService.findById(job.guid_id, { consistentRead: true });
    return await companyAccess.privateJob(access, current);
  } catch (error) {
    return { saved: true, accessLost: true };
  }
}

async function responsibleOptions(req, res, next) {
  try {
    const job = await jobService.findById(req.params.id, { consistentRead: true });
    const access = await companyAccess.authorizeJob(req.auth, job, 'gerenciar');
    if (job.status === 'Encerrada') throw Object.assign(new Error('Reabra a vaga antes de trocar responsáveis.'), { statusCode: 409 });
    const people = rows => rows.map(member => ({ sub: member.sub, nome: member.nome || 'Nome indisponível' }));
    return success(res, { gestores: people(await companyAccess.managers(access)), recrutadores: people(await companyAccess.managers(access, 'RECRUTADOR')) });
  } catch (error) { return next(error); }
}

async function assignmentHistory(req, res, next) {
  try {
    const job = await jobService.findById(req.params.id, { consistentRead: true });
    const access = await companyAccess.authorizeJob(req.auth, job);
    return success(res, await require('../services/jobAssignmentService').history(access, job, req.query.before));
  } catch (error) { return next(error); }
}

module.exports = {
  responsibleOptions,
  assignmentHistory,
  getPrivateJob,
  changeResponsible,
  createJob,
  listJobs,
  listCompanyJobs,
  closeJob,
  reopenJob,
  getJob,
  updateJob,
  deleteJob,
};
