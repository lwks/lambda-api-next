const normalizeStatus = value => String(value || '').trim().toLowerCase() || 'sem status';
const countBy = (rows, keyOf) => {
  const counts = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
};
const participants = records => new Set(records.map(record => record.candidate_sub).filter(Boolean));
const realJob = job => typeof job.guid_id === 'string' && Boolean(job.guid_id.trim())
  && (job.entityType === 'job' || (job.entityType == null && !job.guid_vaga && Boolean(job.titulo)));

function buildReport(sources, auth, filters, now = Date.now()) {
  const vacancies = sources.jobs.value.filter(realJob);
  const applications = sources.applications.value;
  const profiles = sources.profiles.value;
  const vacancyIds = new Set(vacancies.map(job => job.guid_id));
  const linked = applications.filter(application => vacancyIds.has(application.guid_vaga));
  const currentStages = [...new Set(['novo', 'entrevista-rh', 'contratado', 'rejeitado',
    ...linked.map(application => normalizeStatus(application.status)).sort()])];
  const filtered = linked.filter(application => (!filters.vacancy || application.guid_vaga === filters.vacancy)
    && (!filters.status || normalizeStatus(application.status) === filters.status));
  const byStage = countBy(filtered, application => normalizeStatus(application.status));
  const byVacancy = countBy(filtered, application => application.guid_vaga);
  const daily = countBy(filtered, application => {
    const date = Date.parse(application.createdAt);
    return Number.isFinite(date) ? new Date(date).toISOString().slice(0, 10) : '';
  });
  const linkedCandidates = participants(linked);
  const collected = Object.fromEntries(Object.entries(sources).map(([key, source]) => [key, source.collectedAt]));
  return {
    generated_at: new Date(now).toISOString(),
    collected_at: Object.values(collected).sort()[0],
    sources_collected_at: collected,
    filters,
    recruitment: {
      applications: filtered.length,
      unique_candidates: participants(filtered).size,
      stages: currentStages.map(name => ({ name, count: byStage.get(name) || 0 })),
      vacancies: vacancies.map(job => ({ id: job.guid_id, title: job.titulo || 'Sem título',
        status: job.status || '', applications: byVacancy.get(job.guid_id) || 0 }))
        .sort((a, b) => b.applications - a.applications || a.id.localeCompare(b.id)),
      daily_applications: [...daily].sort(([a], [b]) => a.localeCompare(b)).map(([date, count]) => ({ date, count })),
      stage_average_time: null, stage_total_time: null, stage_progression: null,
    },
    platform: {
      dynamodb_candidate_profiles: profiles.length, dynamodb_usuarios: sources.users.value,
      vacancies: vacancies.length,
      applications_per_vacancy: vacancies.length ? Math.round(linked.length / vacancies.length * 100) / 100 : null,
      profiles_without_application: new Set(profiles.map(profile => profile.candidato_sub)
        .filter(id => id && !linkedCandidates.has(id))).size,
      auth,
    },
    quality: {
      all_applications: applications.length, linked_applications: linked.length,
      orphan_applications: applications.length - linked.length,
      applications_without_candidate_sub: applications.filter(application => !application.candidate_sub).length,
    },
    limitations: [
      'As etapas representam a situação atual. Tempo e progressão por etapa exigem histórico de transições.',
      'O agrupamento diário usa o dia UTC de criação da candidatura.',
      'Perfis e registros de Usuarios são apresentados separadamente.',
      'Candidaturas sem vaga real aparecem na qualidade dos dados.',
      'Os indicadores Auth usam a confirmação da conta e a data do último login.',
    ],
  };
}

function csvCell(value) {
  const raw = String(value ?? '');
  const text = typeof value === 'string' && /^(?:\s|\uFEFF)*[=+\-@]|^[\t\r\n]/u.test(raw) ? "'" + raw : raw;
  return '"' + text.replaceAll('"', '""') + '"';
}

function reportCsv(report) {
  const rows = [['seção', 'indicador', 'valor']];
  const add = (section, values) => {
    for (const [key, value] of Object.entries(values)) {
      if (!Array.isArray(value) && (value === null || typeof value !== 'object')) {
        rows.push([section, key, value ?? 'indisponível']);
      }
    }
  };
  add('coleta', { fonte_mais_antiga: report.collected_at, ...report.sources_collected_at });
  add('filtros', report.filters);
  add('plataforma', report.platform);
  add('autenticação', report.platform.auth);
  add('recrutamento', report.recruitment);
  add('qualidade', report.quality);
  for (const { name, count } of report.recruitment.stages) rows.push(['etapa_atual', name, count]);
  for (const { title, applications } of report.recruitment.vacancies) rows.push(['vaga', title, applications]);
  for (const { date, count } of report.recruitment.daily_applications) rows.push(['dia_utc', date, count]);
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

module.exports = { buildReport, reportCsv, normalizeStatus };
