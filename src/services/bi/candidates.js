const FACETS = {
  city: ['cidade'], seniority: ['senioridade'], model: ['modeloTrabalho'],
  contract: ['tipoContratacao'], sector: ['setor'], area: ['areaPreferencia'],
  team: ['time', 'timeAtual'], hardSkill: ['hardSkills', 'hardSkillsProfissionais'],
  softSkill: ['softSkills', 'softSkillsProfissionais'],
};
const SKILLS = ['hardSkill', 'softSkill'];
const TEXT_FIELDS = ['nome', 'cidade', 'estado', 'senioridade', 'experiencia', 'empresaAtual',
  'setorAtual', 'time', 'timeAtual', 'hardSkills', 'hardSkillsProfissionais', 'softSkills',
  'softSkillsProfissionais', 'sobreVoce'];
const METADATA_FIELDS = ['filename', 'contentType', 'size', 'uploadedAt'];
const DETAILS = [
  'nome', 'documento', 'dataNascimento', 'localResidencia', 'endereco', 'cidade', 'estado',
  'contatoCel', 'contato', 'empresaAtual', 'indicacao', 'indicacoes', 'senioridade',
  'beneficiosAtuais', 'experiencia', 'salarioAtual', 'setorAtual', 'timeAtual',
  'industriaInteresse', 'hardSkillsProfissionais', 'softSkillsProfissionais',
  'tipoContratacao', 'modeloTrabalho', 'setor', 'time', 'senioridadePreferencia',
  'areaPreferencia', 'idiomas', 'hardSkills', 'softSkills', 'viagemTrabalho', 'sobreVoce',
  'candidato_sub', 'version', 'lgpdAccepted', 'lgpdAcceptedAt', 'createdAt', 'updatedAt',
];
const collator = new Intl.Collator('pt-BR');
const normalize = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
const asList = value => Array.isArray(value) || value instanceof Set ? [...value] : value == null ? [] : [value];
const flatten = value => Array.isArray(value) || value instanceof Set ? [...value].map(flatten).join(' ')
  : value && typeof value === 'object' ? Object.values(value).map(flatten).join(' ') : String(value ?? '');
const values = (profile, fields) => fields.flatMap(field => asList(profile[field]));
const primitive = value => ['string', 'number', 'boolean'].includes(typeof value);

function jsonSafe(value) {
  if (typeof value === 'bigint') return String(value);
  if (value instanceof Set || Array.isArray(value)) return [...value].map(jsonSafe);
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, jsonSafe(item)]),
  );
  return value;
}

function profileDetail(profile) {
  const detail = Object.fromEntries(DETAILS.filter(key => Object.hasOwn(profile, key))
    .map(key => [key, jsonSafe(profile[key])]));
  if (profile.cv && typeof profile.cv === 'object') {
    detail.cv = Object.fromEntries(METADATA_FIELDS.filter(key => primitive(profile.cv[key]))
      .map(key => [key, profile.cv[key]]));
  } else if (profile.cv === null) detail.cv = null;
  return detail;
}

function filterOptions(profiles) {
  const options = Object.fromEntries(Object.entries(FACETS).map(([facet, fields]) => {
    const distinct = new Map();
    for (const profile of profiles) {
      for (const value of values(profile, fields).filter(primitive)) {
        const label = String(value).trim();
        if (label && !distinct.has(normalize(label))) distinct.set(normalize(label), label);
      }
    }
    return [facet, [...distinct.values()].sort(collator.compare)];
  }));
  return { total: profiles.length, options };
}

function candidateCard(profile, adherence) {
  return {
    id: profile.candidato_sub, name: String(profile.nome || 'Nome não informado'),
    city: String(profile.cidade || ''), state: String(profile.estado || ''),
    seniority: String(profile.senioridade || ''), experience: String(profile.experiencia || ''),
    currentCompany: String(profile.empresaAtual || ''), currentSector: String(profile.setorAtual || ''),
    teams: asList(profile.time).filter(primitive).map(String).slice(0, 2),
    workModels: asList(profile.modeloTrabalho).filter(primitive).map(String),
    contracts: asList(profile.tipoContratacao).filter(primitive).map(String),
    skills: asList(profile.hardSkillsProfissionais).filter(primitive).map(String).filter(Boolean).slice(0, 3),
    adherence,
  };
}

function searchProfiles(profiles, filters, page) {
  const terms = normalize(filters.text).split(/\s+/).filter(Boolean);
  const exact = Object.entries(FACETS).filter(([key]) => !SKILLS.includes(key) && normalize(filters[key]));
  const [hard, soft] = SKILLS.map(key => [...new Set(asList(filters[key]).map(normalize).filter(Boolean))]);
  const exactCount = exact.length + Number(terms.length > 0);
  const totalCriteria = exactCount + hard.length + soft.length;
  const matchingSkills = (profile, key, selected) => {
    const available = new Set(values(profile, FACETS[key]).map(normalize));
    return selected.filter(value => available.has(value)).length;
  };
  const matches = [];
  for (const profile of profiles) {
    if (!exact.every(([key, fields]) => values(profile, fields).some(value => normalize(value) === normalize(filters[key])))) continue;
    if (terms.length) {
      const searchable = normalize(TEXT_FIELDS.map(field => flatten(profile[field])).join(' '));
      if (!terms.every(term => searchable.includes(term))) continue;
    }
    const hardMatched = matchingSkills(profile, 'hardSkill', hard);
    const softMatched = matchingSkills(profile, 'softSkill', soft);
    if ((hard.length && !hardMatched) || (soft.length && !softMatched)) continue;
    const matched = exactCount + hardMatched + softMatched;
    matches.push(candidateCard(profile, totalCriteria ? {
      percentage: Math.round(matched / totalCriteria * 100), matched, total: totalCriteria,
      hardMatched, hardTotal: hard.length, softMatched, softTotal: soft.length,
    } : null));
  }
  matches.sort((a, b) => (b.adherence?.matched ?? 0) - (a.adherence?.matched ?? 0)
    || collator.compare(a.name, b.name) || String(a.id).localeCompare(String(b.id)));
  const pageSize = 6;
  return { total: matches.length, page, pageSize, pages: Math.max(1, Math.ceil(matches.length / pageSize)),
    items: matches.slice((page - 1) * pageSize, page * pageSize) };
}

module.exports = { FACETS, DETAILS, METADATA_FIELDS, filterOptions, searchProfiles, profileDetail };
