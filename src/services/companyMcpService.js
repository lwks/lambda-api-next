const { Buffer } = require('node:buffer');
const { TABLE_NAMES } = require('../config/tableNames');
const { ValidationError } = require('../utils/errors');
const { createEntityService } = require('./entityServiceFactory');
const companyAccessService = require('./companyAccessService');
const { cycleOf, applicationCycle, stage } = require('./jobLifecycleService');
const { jobLocation, normalizeMode } = require('./publicJobSearch');
const { createSupabaseAccountType, AccountTypeError } = require('../auth/supabaseAccountType');

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const STAGES = Object.freeze(['Novos', 'Entrevista RH', 'Entrevista Técnica', 'Proposta', 'Contratado', 'Rejeitado']);
const JOB_STATUS = Object.freeze(['abertas', 'encerradas', 'todas']);
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;
const MAX_CURSOR = 512;
const JOB_UNAVAILABLE = 'Vaga não encontrada ou indisponível.';
const INVALID_CURSOR = 'Cursor inválido para estes filtros. Inicie uma nova consulta.';

// Errors whose message is safe to show to the MCP client.
class CompanyMcpError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CompanyMcpError';
  }
}

function text(value, max) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
}

function pickText(...values) {
  return values.find(value => typeof value === 'string' && value.trim())?.trim();
}

// Sort key for keyset pagination. Missing or oversized dates sort last.
function createdKey(item) {
  return typeof item?.createdAt === 'string' && item.createdAt.length <= 64 ? item.createdAt : '';
}

function validGuid(item) {
  return typeof item?.guid_id === 'string' && item.guid_id.length > 0 && item.guid_id.length <= 100;
}

function newestFirst(a, b) {
  const byDate = createdKey(b).localeCompare(createdKey(a));
  return byDate || (b.guid_id < a.guid_id ? -1 : b.guid_id > a.guid_id ? 1 : 0);
}

function encodeCursor(tool, filters, item) {
  return Buffer.from(JSON.stringify({ v: 1, t: tool, f: filters, a: createdKey(item), g: item.guid_id }))
    .toString('base64url');
}

function decodeCursor(cursor, tool, filters) {
  if (cursor === undefined) return undefined;
  let decoded;
  try {
    if (typeof cursor !== 'string' || !cursor || cursor.length > MAX_CURSOR || !/^[\w-]+$/.test(cursor)) throw new Error();
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw new ValidationError(INVALID_CURSOR);
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded) || decoded.v !== 1 || decoded.t !== tool
      || JSON.stringify(decoded.f) !== JSON.stringify(filters) || typeof decoded.a !== 'string' || decoded.a.length > 64
      || typeof decoded.g !== 'string' || !decoded.g || decoded.g.length > 100) {
    throw new ValidationError(INVALID_CURSOR);
  }
  return { createdAt: decoded.a, guid: decoded.g };
}

function paginate(items, tool, filters, input) {
  const limit = input.limite ?? DEFAULT_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new ValidationError(`Informe um limite entre 1 e ${MAX_LIMIT}.`);
  }
  const position = decodeCursor(input.cursor, tool, filters);
  const sorted = items.filter(validGuid).sort(newestFirst);
  const remaining = position ? sorted.filter(item => {
    const date = createdKey(item);
    return date < position.createdAt || (date === position.createdAt && item.guid_id < position.guid);
  }) : sorted;
  const page = remaining.slice(0, limit);
  return { page, next: remaining.length > limit ? encodeCursor(tool, filters, page.at(-1)) : undefined };
}

function jobSummary(job) {
  return {
    id: job.guid_id,
    titulo: (pickText(job.titulo, job.title, job.nome) || 'Vaga sem título').slice(0, 240),
    status: job.status === 'Encerrada' ? 'encerrada' : 'aberta',
    ciclo: cycleOf(job),
  };
}

function projectCandidate(record) {
  const fields = {
    id_candidatura: record.guid_id,
    nome: text(record.nome, 200),
    etapa: stage(record.status),
    data_candidatura: text(record.createdAt, 64),
    email: text(record.contato, 320),
    telefone: text(record.contatoCel, 40),
    cidade: text(record.cidade, 160),
    uf: text(record.estado, 60),
    senioridade: text(record.senioridade, 120),
    pretensao_salarial: text(record.pretensaoSalarial, 120),
    mensagem_empresa: text(record.mensagemEmpresa, 1000),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function createCompanyMcpService({
  access = companyAccessService,
  jobs = createEntityService('job', TABLE_NAMES.job),
  candidates = createEntityService('candidate', TABLE_NAMES.candidate),
  accountType = createSupabaseAccountType(),
} = {}) {
  // Runs on every tool call: the account must still be COMPANY in Supabase and
  // keep an active company link (or be a legacy company without a link).
  async function authorize(sub) {
    if (typeof sub !== 'string' || !UUID.test(sub)) throw new CompanyMcpError('Acesso não autorizado.');
    try {
      await accountType.requireCompany(sub);
    } catch (error) {
      if (error instanceof AccountTypeError && error.reason === 'denied') {
        throw new CompanyMcpError('Acesso permitido somente a contas de empresa autorizadas.');
      }
      throw error;
    }
    try {
      return await access.context(sub);
    } catch (error) {
      if (error?.statusCode === 403) throw new CompanyMcpError('Vínculo empresarial inativo ou indisponível.');
      if (error?.statusCode === 503) throw new CompanyMcpError('Empresa temporariamente indisponível.');
      throw error;
    }
  }

  async function loadJob(context, vaga) {
    if (typeof vaga !== 'string' || !UUID.test(vaga)) throw new CompanyMcpError(JOB_UNAVAILABLE);
    let job;
    try {
      job = await jobs.findById(vaga, { consistentRead: true });
    } catch (error) {
      if (error?.statusCode === 404) throw new CompanyMcpError(JOB_UNAVAILABLE);
      throw error;
    }
    if (job?.entityType !== 'job' || !validGuid(job)) throw new CompanyMcpError(JOB_UNAVAILABLE);
    try {
      access.assertJob(context, job);
    } catch (error) {
      if (error?.statusCode === 403) throw new CompanyMcpError(JOB_UNAVAILABLE);
      throw error;
    }
    return job;
  }

  // Applications of the job's current cycle; a closed job keeps its last cycle.
  async function currentApplications(jobList) {
    if (!jobList.length) return [];
    const byGuid = new Map(jobList.map(job => [job.guid_id, job]));
    const records = await candidates.listByFieldValues({
      field: 'guid_vaga', values: [...byGuid.keys()], consistentRead: true,
    });
    return records.filter(record => {
      const job = byGuid.get(record?.guid_vaga);
      return record?.entityType === 'candidate' && job && applicationCycle(record) === cycleOf(job);
    });
  }

  async function listMyJobs(sub, input = {}) {
    const status = input.status ?? 'abertas';
    if (!JOB_STATUS.includes(status)) throw new ValidationError('Informe abertas, encerradas ou todas.');
    const context = await authorize(sub);
    const all = (await access.listJobs(context, jobs)).filter(job => job?.entityType === 'job'
      && (status === 'todas' || (status === 'encerradas') === (job.status === 'Encerrada')));
    const { page, next } = paginate(all, 'listar_minhas_vagas', { status }, input);
    const counts = new Map();
    for (const record of await currentApplications(page)) {
      counts.set(record.guid_vaga, (counts.get(record.guid_vaga) || 0) + 1);
    }
    const vagas = page.map(job => {
      const location = jobLocation(job);
      const mode = normalizeMode(pickText(job.modelo_trabalho, job.modalidade, job.workType, job.tipoTrabalho));
      const createdAt = text(job.createdAt, 64);
      return {
        ...jobSummary(job),
        ...(location.cidade && { cidade: location.cidade.slice(0, 160) }),
        ...(location.uf && { uf: location.uf }),
        ...(mode && { modalidade: mode }),
        ...(createdAt && { criada_em: createdAt }),
        candidaturas: counts.get(job.guid_id) || 0,
      };
    });
    return next ? { vagas, proximo_cursor: next } : { vagas };
  }

  async function pipelineSummary(sub, input = {}) {
    const context = await authorize(sub);
    const job = await loadJob(context, input.vaga);
    const totals = new Map(STAGES.map(name => [name, 0]));
    const records = await currentApplications([job]);
    for (const record of records) {
      const name = stage(record.status);
      totals.set(name, totals.get(name) + 1);
    }
    return {
      vaga: jobSummary(job),
      etapas: STAGES.map(name => ({ etapa: name, total: totals.get(name) })),
      total: records.length,
    };
  }

  async function jobCandidates(sub, input = {}) {
    if (input.etapa !== undefined && !STAGES.includes(input.etapa)) {
      throw new ValidationError('Etapa inválida.');
    }
    const context = await authorize(sub);
    const job = await loadJob(context, input.vaga);
    const records = (await currentApplications([job]))
      .filter(record => input.etapa === undefined || stage(record.status) === input.etapa);
    const filters = { vaga: job.guid_id, etapa: input.etapa ?? null };
    const { page, next } = paginate(records, 'candidatos_da_vaga', filters, input);
    const candidatos = page.map(projectCandidate);
    return next ? { candidatos, proximo_cursor: next } : { candidatos };
  }

  return { listMyJobs, pipelineSummary, jobCandidates };
}

module.exports = {
  createCompanyMcpService, projectCandidate, encodeCursor, decodeCursor,
  CompanyMcpError, STAGES, JOB_STATUS, DEFAULT_LIMIT, MAX_LIMIT, MAX_CURSOR, JOB_UNAVAILABLE,
};
