const { createEntityService } = require('./entityServiceFactory');
const { TABLE_NAMES } = require('../config/tableNames');
const { decodeLastKey, encodeLastKey } = require('../utils/pagination');
const { ValidationError } = require('../utils/errors');

const PAGE_SIZE = 10;
const SCAN_PAGES_PER_CALL = 8;
const SITE = 'https://clusterjobs.com.br';
const OPEN_STATUSES = new Set(['aberto', 'aberta', 'open']);
const WORK_MODES = {
  remoto: ['remote', 'remoto', 'home office'],
  híbrido: ['hybrid', 'hibrido'],
  presencial: ['on site', 'onsite', 'presencial'],
};
const STATE_CODES = new Set('AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' '));

function pickText(...values) {
  return values.find(value => typeof value === 'string' && value.trim())?.trim();
}

function normalize(value = '') {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function normalizeMode(value) {
  const normalized = normalize(value).replace(/[-_]/g, ' ');
  return Object.keys(WORK_MODES).find(mode => WORK_MODES[mode].includes(normalized));
}

function normalizeState(value) {
  const state = normalize(value).toUpperCase();
  return STATE_CODES.has(state) ? state : undefined;
}

function jobLocation(job) {
  const legacy = pickText(job.localizacao, job.location)?.match(/^([\p{L}\p{M} .’']+?)\s*(?:\/|,|-)\s*([a-z]{2})$/iu);
  return {
    cidade: pickText(job.cidade, job.city, legacy?.[1]),
    uf: normalizeState(pickText(job.estado, job.uf, job.state, legacy?.[2])),
  };
}

function matchingJob(job, filters) {
  if (Object.hasOwn(job, 'status')
      && (typeof job.status !== 'string' || !OPEN_STATUSES.has(normalize(job.status)))) return;
  const title = pickText(job.titulo, job.title, job.nome);
  const guid = pickText(job.guid_id, job.uuid);
  const id = pickText(job.id, job.slug, job.codigo, job.pk);
  if (!title || !(guid || id)) return;

  const location = jobLocation(job);
  const mode = normalizeMode(pickText(job.modelo_trabalho, job.modalidade, job.workType, job.tipoTrabalho));
  const company = pickText(job.empresa, job.company, job.nome_empresa);
  if ((filters.cidade && filters.cidade !== normalize(location.cidade))
      || (filters.uf && filters.uf !== location.uf)
      || (filters.modalidade && filters.modalidade !== mode)) return;

  if (filters.palavra_chave) {
    const description = pickText(job.descricao, job.description, job.resumo, job.summary)?.replace(/<[^>]*>/g, ' ');
    const skills = [job.skills, job.habilidades, job.habilidades_tecnicas, job.technicalSkills, job.tecnologias, job.stack].flat();
    const searchable = [title, company, job.cargo, description, ...skills];
    if (!searchable.some(value => typeof value === 'string' && normalize(value).includes(filters.palavra_chave))) return;
  }

  const url = new URL('/candidaturas', SITE);
  url.searchParams.set(guid ? 'vagaGuid' : 'vaga', guid ?? id);
  return {
    titulo: title.slice(0, 240),
    ...(company && { empresa: company.slice(0, 240) }),
    ...(location.cidade && { cidade: location.cidade.slice(0, 160) }),
    ...(location.uf && { uf: location.uf }),
    ...(mode && { modalidade: mode }),
    url: url.href,
  };
}

function readCursor(cursor, filters) {
  if (!cursor) return undefined;
  const decoded = decodeLastKey(cursor);
  if (decoded?.v !== 1 || decoded.filtros !== JSON.stringify(filters)
      || typeof decoded.chave?.guid_id !== 'string' || !decoded.chave.guid_id) {
    throw new ValidationError('Cursor inválido para estes filtros. Inicie uma nova busca.');
  }
  return { guid_id: decoded.chave.guid_id };
}

const jobStore = createEntityService('job', TABLE_NAMES.job);

function createPublicJobSearch(listPage = options => jobStore.list({ ...options, jobStatus: 'open', maxScanPages: 1 })) {
  return async function searchPublicJobs(input) {
    const filters = {
      palavra_chave: normalize(input.palavra_chave),
      cidade: normalize(input.cidade),
      uf: normalizeState(input.uf),
      modalidade: normalizeMode(input.modalidade),
    };
    if (input.uf && !filters.uf) throw new ValidationError('Informe uma UF brasileira válida.');
    if (input.modalidade && !filters.modalidade) throw new ValidationError('Informe remoto, híbrido ou presencial.');

    const vagas = [];
    let lastKey = readCursor(input.cursor, filters);
    for (let page = 0; page < SCAN_PAGES_PER_CALL; page += 1) {
      const result = await listPage({ limit: PAGE_SIZE - vagas.length, lastKey });
      for (const job of result.items) {
        const match = matchingJob(job, filters);
        if (match) vagas.push(match);
      }
      lastKey = result.lastEvaluatedKey;
      if (!lastKey || vagas.length === PAGE_SIZE) break;
    }

    if (!lastKey) return { vagas };
    return {
      vagas,
      proximo_cursor: encodeLastKey({ v: 1, filtros: JSON.stringify(filters), chave: lastKey }),
    };
  };
}

module.exports = { createPublicJobSearch, jobLocation, normalizeMode };
