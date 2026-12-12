#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const canonical = value => JSON.stringify(value, (_, v) => v && !Array.isArray(v) && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
const hash = value => crypto.createHash('sha256').update(canonical(value)).digest('hex');
const equal = (a, b) => canonical(a) === canonical(b);
const fail = message => { throw new Error(message); };
const str = value => ({ S: value });
const number = value => ({ N: String(value) });
const av = value => value === null ? { NULL: true } : typeof value === 'string' ? str(value) : typeof value === 'number' ? number(value) : typeof value === 'boolean' ? { BOOL: value } : Array.isArray(value) ? { L: value.map(av) } : { M: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, av(v)])) };
const text = (item, field) => item?.[field]?.S;
const version = item => item.versao_responsaveis === undefined ? 0 : Number(item.versao_responsaveis.N);
const journalKey = operationId => ({ pk: str(`MIGRACAO_RESPONSAVEIS#${operationId}`) });
const itemId = record => canonical([record.table, record.key]);
const local = file => typeof file === 'string' && file.length && !/^[\\/]{2}|^[a-z][a-z\d+.-]*:\/\//i.test(file);

function stage(snapshot, manifest, operationId) {
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(operationId || '')) fail('Operation ID inválido.');
  if (snapshot?.schemaVersion !== 1 || !/^\d{12}$/.test(snapshot.identity?.accountId || '') || !snapshot.identity.region || !snapshot.identity.callerArn
    || !Number.isFinite(Date.parse(snapshot.capturedAtUtc))) fail('Envelope RAW/identidade/data inválidos.');
  if (snapshot.tables?.operational !== 'EmpresasOperacionais' || snapshot.tables?.jobs !== 'Vagas') fail('Tabelas divergentes do rollout revisado.');
  if (snapshot.inventory?.companyId !== manifest?.empresa || snapshot.inventory?.method !== 'TransactGetItems-known-records' || !Array.isArray(snapshot.inventory.jobIds) || !Array.isArray(snapshot.records) || snapshot.records.length !== 9) fail('Inventário conhecido precisa conter empresa, quatro membros e quatro vagas.');
  const proposals = manifest.propostasPapeis;
  const decisions = manifest.decisoesVagas;
  if (!Array.isArray(proposals) || proposals.length !== 4 || new Set(proposals.map(p => p.sub)).size !== 4
    || proposals.filter(p => p.papelProposto === 'GESTOR').length !== 1 || proposals.filter(p => p.papelProposto === 'RECRUTADOR').length !== 3) fail('Papéis devem ser um GESTOR e três RECRUTADOR.');
  if (!Array.isArray(decisions) || decisions.length !== 4 || new Set(decisions.map(d => d.vagaId)).size !== 4) fail('Exigir quatro decisões explícitas de vagas.');
  const hm = proposals.find(p => p.papelProposto === 'GESTOR').sub;
  const recruiter = decisions[0]?.recruiterProposto;
  if (!proposals.some(p => p.sub === recruiter && p.papelProposto === 'RECRUTADOR') || decisions.some(d => d.hiringManagerProposto !== hm || d.recruiterProposto !== recruiter || d.preservarStatus !== true)) fail('Quatro vagas devem ter o mesmo HM/Recruiter aprovado e preservar status.');
  const keys = new Set();
  for (const record of snapshot.records) {
    const keyField = record.table === 'jobs' ? 'guid_id' : record.table === 'operational' ? 'pk' : fail('Tabela lógica desconhecida.');
    if (!record.key || Object.keys(record.key).length !== 1 || typeof record.key[keyField]?.S !== 'string' || !equal(record.item?.[keyField], record.key[keyField]) || keys.has(itemId(record))) fail('Chave RAW duplicada ou inválida.');
    keys.add(itemId(record));
  }
  const company = snapshot.records.find(r => r.table === 'operational' && text(r.item, 'pk') === `EMPRESA#${manifest.empresa}`);
  const members = proposals.map(p => snapshot.records.find(r => r.table === 'operational' && text(r.item, 'pk') === `MEMBRO#${p.sub}`));
  const jobs = decisions.map(d => snapshot.records.find(r => r.table === 'jobs' && text(r.item, 'guid_id') === d.vagaId));
  if (!company || members.some(r => !r) || jobs.some(r => !r) || text(company.item, 'situacao') !== 'ATIVA') fail('Registros esperados ausentes ou empresa indisponível.');
  if (!equal([...snapshot.inventory.jobIds].sort(), decisions.map(d => d.vagaId).sort())) fail('IDs de vagas divergentes do inventário.');
  for (const member of members) if (text(member.item, 'empresa_id') !== manifest.empresa || text(member.item, 'situacao') !== 'ATIVO' || text(member.item, 'papel') !== 'GESTOR') fail('Vínculo/papel observado inesperado.');
  for (const job of jobs) if (text(job.item, 'empresa_id') !== manifest.empresa || text(job.item, 'entityType') !== 'job' || !text(job.item, 'owner_sub') || !text(job.item, 'updatedAt')
    || !['Aberto', 'Encerrada'].includes(text(job.item, 'status')) || !Number.isSafeInteger(version(job.item)) || version(job.item) < 0) fail('Fotografia de vaga incompleta ou inválida.');
  const allow = field => (company.item[field]?.L || []).map(v => v.S).sort();
  if (!equal(allow('hiring_manager_subs'), [hm]) || !equal(allow('recruiter_subs'), proposals.filter(p => p.papelProposto === 'RECRUTADOR').map(p => p.sub).sort())) fail('Allowlists divergem dos quatro membros aprovados.');
  const payload = { schemaVersion: 1, operationId, snapshot, manifest, company, members, jobs, hm, recruiter };
  return { ...payload, hash: hash(payload), executavel: false, requiresLockedInventory: true };
}

function checkPackage(pkg, options) {
  const rebuilt = stage(pkg.snapshot, pkg.manifest, pkg.operationId);
  if (!equal(rebuilt, pkg) || rebuilt.hash !== pkg.hash || options.hash !== pkg.hash || options.operation !== pkg.operationId
    || options.account !== pkg.snapshot.identity.accountId || options.region !== pkg.snapshot.identity.region) fail('Conta, região, operação ou hash do pacote divergem.');
  return rebuilt;
}
function condition(item, absent = []) {
  const names = {}, values = {}, clauses = [];
  for (const [index, field] of [...new Set([...Object.keys(item), ...absent])].sort().entries()) {
    names[`#c${index}`] = field;
    if (item[field] === undefined) clauses.push(`attribute_not_exists(#c${index})`);
    else { clauses.push(`#c${index} = :c${index}`); values[`:c${index}`] = item[field]; }
  }
  return { ConditionExpression: clauses.join(' AND '), ExpressionAttributeNames: names, ExpressionAttributeValues: values };
}
function expectedGuard(record, expected) {
  return condition(expected, record.table === 'jobs'
    ? ['gestor_responsavel_sub', 'recrutador_responsavel_sub', 'versao_responsaveis', 'owner_sub', 'updatedAt', 'ciclo_atual', 'ciclo', 'encerrada_em', 'reaberta_em', 'motivo_encerramento']
    : ['migration_op', 'migration_hash', 'migration_phase', 'papel', 'situacao', 'empresa_id', 'updatedAt', 'hiring_manager_subs', 'recruiter_subs']);
}
function update(pkg, record, expected, changes) {
  const guard = expectedGuard(record, expected);
  const set = [], remove = [];
  Object.entries(changes).forEach(([field, value], index) => {
    guard.ExpressionAttributeNames[`#u${index}`] = field;
    if (value === undefined) remove.push(`#u${index}`);
    else { guard.ExpressionAttributeValues[`:u${index}`] = value; set.push(`#u${index} = :u${index}`); }
  });
  return { Update: { TableName: pkg.snapshot.tables[record.table], Key: record.key, ...guard,
    UpdateExpression: [set.length ? `SET ${set.join(', ')}` : '', remove.length ? `REMOVE ${remove.join(', ')}` : ''].filter(Boolean).join(' ') } };
}
const changedItem = (before, changes) => Object.fromEntries(Object.entries({ ...before, ...changes }).filter(([, value]) => value !== undefined));
const timeout = error => ['TimeoutError', 'RequestTimeout', 'NetworkingError', 'AbortError'].includes(error.name) || ['ETIMEDOUT', 'ECONNRESET'].includes(error.code);

async function readRecords(pkg, io) {
  const result = await io.call('TransactGetItems', { TransactItems: pkg.snapshot.records.map(record => ({ Get: { TableName: pkg.snapshot.tables[record.table], Key: record.key } })) });
  if (!result.Responses || result.Responses.some(row => !row.Item)) fail('Inventário incompleto na releitura.');
  return pkg.snapshot.records.map((record, index) => ({ ...record, item: result.Responses[index].Item }));
}
async function readJournal(pkg, io) {
  return (await io.call('GetItem', { TableName: pkg.snapshot.tables.operational, Key: journalKey(pkg.operationId), ConsistentRead: true })).Item;
}
async function inventory(pkg, io) {
  const ids = [], memberIds = new Set(pkg.manifest.propostasPapeis.map(p => p.sub));
  let cursor;
  do {
    const page = await io.call('Scan', { TableName: pkg.snapshot.tables.jobs, ConsistentRead: true, ...(cursor ? { ExclusiveStartKey: cursor } : {}) });
    for (const item of page.Items || []) if (text(item, 'entityType') === 'job' && (text(item, 'empresa_id') === pkg.manifest.empresa || memberIds.has(text(item, 'gestor_responsavel_sub')) || memberIds.has(text(item, 'owner_sub')))) ids.push(text(item, 'guid_id'));
    cursor = page.LastEvaluatedKey;
  } while (cursor && Object.keys(cursor).length);
  if (!equal([...new Set(ids)].sort(), pkg.jobs.map(r => text(r.item, 'guid_id')).sort())) fail('Inventário total divergiu: nova/ausente vaga; manter lock e revisar.');
}
function assertProtocolMarkers(pkg, item, phases) {
  if (text(item, 'migration_op') !== pkg.operationId || text(item, 'migration_hash') !== pkg.hash || !phases.includes(text(item, 'migration_phase'))) fail('Lock/fase/operação não corresponde ao pacote.');
  if (!Number.isFinite(Date.parse(text(item, 'migration_started_at'))) || !text(item, 'migration_operator')?.startsWith(`arn:aws:`)
    || !text(item, 'migration_operator').includes(`:${pkg.snapshot.identity.accountId}:`)) fail('Marcadores de data/operador do lock inválidos.');
}
function assertLock(pkg, item, phases) {
  if (text(item, 'situacao') !== 'MIGRANDO') fail('Empresa não está bloqueada para esta operação.');
  assertProtocolMarkers(pkg, item, phases);
}
function assertCompanyBaseline(pkg, item) {
  // Only these fields belong to the lock protocol; all other company fields,
  // including absent fields and both allowlists, must match the reviewed RAW photo.
  const lockFields = new Set(['situacao', 'migration_op', 'migration_hash', 'migration_phase', 'migration_started_at', 'migration_operator']);
  const baseline = value => Object.fromEntries(Object.entries(value).filter(([field]) => !lockFields.has(field)));
  if (!equal(baseline(item), baseline(pkg.company.item))) fail('Configuração da empresa mudou após a fotografia; manter lock e revisar.');
}
function originalStateArtifactEvidence(evidence) {
  const fields = ['originalStateApiCompatible', 'originalStateFrontCompatible', 'originalStateApiArtifactSha256', 'originalStateFrontArtifactSha256'];
  if (evidence.originalStateApiCompatible !== true || evidence.originalStateFrontCompatible !== true
    || !['originalStateApiArtifactSha256', 'originalStateFrontArtifactSha256'].every(field => /^[a-f0-9]{64}$/.test(evidence[field] || ''))) fail('Recuperação exige atestado e hashes dos artefatos compatíveis com os papéis originais.');
  return Object.fromEntries(fields.map(field => [field, evidence[field]]));
}
function event(pkg, job, before, after, actor, at, kind) {
  const person = (item, role) => {
    const sub = text(item, role === 'hm' ? 'gestor_responsavel_sub' : 'recrutador_responsavel_sub') || (role === 'hm' ? text(item, 'owner_sub') : null);
    const member = pkg.members.find(r => text(r.item, 'sub') === sub || text(r.item, 'pk') === `MEMBRO#${sub}`);
    return { sub, nome: text(member?.item, 'nome') || sub };
  };
  const id = text(job.item, 'guid_id');
  return av({ pk: `ATRIBUICAO#${id}#${version(after)}`, entityType: 'job-assignment', guid_vaga: id, empresa_id: pkg.manifest.empresa,
    versao: version(after), autor_sub: actor, autor_nome: actor, data: at, operationId: pkg.operationId, packageHash: pkg.hash, tipo: kind,
    anterior: { hiringManager: person(before, 'hm'), recruiter: person(before, 'recruiter') }, novo: { hiringManager: person(after, 'hm'), recruiter: person(after, 'recruiter') } }).M;
}
function buildApply(pkg, company, actor, at = text(company, 'migration_started_at')) {
  if (!at || !Number.isFinite(Date.parse(at))) fail('Timestamp do lock ausente.');
  const actions = [], changes = [];
  for (const record of pkg.members) {
    const proposal = pkg.manifest.propostasPapeis.find(p => text(record.item, 'pk') === `MEMBRO#${p.sub}`);
    const delta = { papel: str(proposal.papelProposto), updatedAt: str(at) };
    actions.push(update(pkg, record, record.item, delta)); changes.push({ record, delta, after: changedItem(record.item, delta) });
  }
  for (const record of pkg.jobs) {
    const delta = { gestor_responsavel_sub: str(pkg.hm), recrutador_responsavel_sub: str(pkg.recruiter), versao_responsaveis: number(version(record.item) + 1), updatedAt: str(at) };
    const after = changedItem(record.item, delta), audit = event(pkg, record, record.item, after, actor, at, 'MIGRACAO_ADMINISTRATIVA');
    actions.push(update(pkg, record, record.item, delta));
    changes.push({ record, delta, after, event: audit });
  }
  actions.push(...changes.filter(change => change.event).map(change => ({ Put: { TableName: pkg.snapshot.tables.operational, Item: change.event, ConditionExpression: 'attribute_not_exists(pk)' } })));
  const journal = { ...journalKey(pkg.operationId), entityType: str('responsible-migration'), phase: str('APPLIED'), packageHash: str(pkg.hash), operator: str(actor), startedAt: company.migration_started_at, appliedAt: str(at), changes: av(changes) };
  actions.push({ Put: { TableName: pkg.snapshot.tables.operational, Item: journal, ConditionExpression: 'attribute_not_exists(pk)' } });
  actions.push(update(pkg, pkg.company, company, { migration_phase: str('APPLIED') }));
  return { actions, changes, journal };
}
const decode = value => value.S !== undefined ? value.S : value.N !== undefined ? Number(value.N) : value.BOOL !== undefined ? value.BOOL : value.NULL ? null : value.L ? value.L.map(decode) : Object.fromEntries(Object.entries(value.M).map(([k, v]) => [k, decode(v)]));
async function transact(pkg, io, actions, label) {
  try {
    await io.call('TransactWriteItems', { ClientRequestToken: hash(`${pkg.hash}:${label}`).slice(0, 32), TransactItems: actions });
    return { outcome: label };
  } catch (error) {
    if (!timeout(error)) throw error; // IAM/cancellation never causes retries or policy changes.
    let journal;
    try { journal = await readJournal(pkg, io); }
    catch { return { outcome: 'UNKNOWN', requiresReview: true, journalUnavailable: true }; }
    if (journal && text(journal, 'packageHash') !== pkg.hash) fail('Journal remoto pertence a outro pacote.');
    const phases = { apply: ['APPLIED', 'VERIFIED', 'RELEASED'], rollback: ['ROLLED_BACK', 'VERIFIED_ROLLBACK', 'RELEASED_ROLLBACK'], abort: ['ABORTED'] };
    return { outcome: (phases[label] || []).includes(text(journal, 'phase')) ? label : 'UNKNOWN', requiresReview: !(phases[label] || []).includes(text(journal, 'phase')) };
  }
}

async function operate(command, pkg, options, io, evidence = {}) {
  pkg = checkPackage(pkg, options);
  if (!['lock', 'apply', 'verify', 'release', 'rollback', 'abort'].includes(command)) fail('Comando remoto inválido.');
  if (options.acknowledge !== pkg.operationId) fail('Falta confirmação explícita da operação remota.');
  const identity = await io.identity();
  if (identity.Account !== options.account || !identity.Arn || !identity.Arn.includes(`:${options.account}:`)) fail('Identidade AWS divergiu da conta revisada.');
  const actor = identity.Arn;
  let records = await readRecords(pkg, io);
  const live = record => records.find(row => itemId(row) === itemId(record)).item;
  const company = live(pkg.company);
  let journal = await readJournal(pkg, io);
  if (journal && text(journal, 'packageHash') !== pkg.hash) fail('Operação existente com outro pacote.');
  if (command === 'lock') {
    if (evidence.lockGuardVerified !== true || !/^[a-f0-9]{64}$/.test(evidence.backendGuardArtifactSha256 || '') || evidence.windowConfirmed !== true) fail('Lock exige guard publicado e janela confirmados.');
    if (text(company, 'migration_op') === pkg.operationId) { assertCompanyBaseline(pkg, company); assertLock(pkg, company, ['LOCKED', 'APPLIED', 'VERIFIED']); return { outcome: 'already-locked' }; }
    for (const record of pkg.snapshot.records) if (!equal(live(record), record.item)) fail('Estado mudou desde o snapshot; novo stage/review necessário.');
    if (journal) fail('Journal já existe.');
    const at = io.now();
    await io.call('TransactWriteItems', { ClientRequestToken: hash(`${pkg.hash}:lock`).slice(0, 32), TransactItems: [update(pkg, pkg.company, company, {
      situacao: str('MIGRANDO'), migration_op: str(pkg.operationId), migration_hash: str(pkg.hash), migration_phase: str('LOCKED'), migration_started_at: str(at), migration_operator: str(actor),
    })] });
    return { outcome: 'LOCKED', inventoryStillRequired: true };
  }
  assertCompanyBaseline(pkg, company);
  if (command === 'abort') {
    // Deliberately no Scan: this is also the recovery path for denied/failed inventory.
    for (const record of [...pkg.members, ...pkg.jobs]) if (!equal(live(record), record.item)) fail('Abort bloqueado: membros/vagas mudaram desde a fotografia.');
    if (journal) {
      if (text(journal, 'phase') !== 'ABORTED' || text(company, 'situacao') !== 'ATIVA') fail('Abort exige LOCKED sem journal de aplicação.');
      assertProtocolMarkers(pkg, company, ['ABORTED']);
      if (!equal(journal.startedAt, company.migration_started_at) || !equal(journal.lockOperator, company.migration_operator)) fail('Marcadores divergem do journal de abort.');
      return { outcome: 'ABORTED', repeated: true };
    }
    assertLock(pkg, company, ['LOCKED']);
    const originalEvidence = originalStateArtifactEvidence(evidence);
    const abortJournal = { ...journalKey(pkg.operationId), entityType: str('responsible-migration'), phase: str('ABORTED'),
      operationId: str(pkg.operationId), packageHash: str(pkg.hash), operator: str(actor), abortedAt: str(io.now()),
      startedAt: company.migration_started_at, lockOperator: company.migration_operator,
      snapshotSha256: str(hash(pkg.snapshot)), backupSha256: str(crypto.createHash('sha256').update(canonical(pkg.snapshot) + '\n').digest('hex')),
      evidenceState: str('ORIGINAL'), originalArtifactEvidence: av(originalEvidence) };
    const checks = [...pkg.members, ...pkg.jobs].map(record => ({ ConditionCheck: { TableName: pkg.snapshot.tables[record.table], Key: record.key, ...expectedGuard(record, record.item) } }));
    return transact(pkg, io, [...checks,
      { Put: { TableName: pkg.snapshot.tables.operational, Item: abortJournal, ConditionExpression: 'attribute_not_exists(pk)' } },
      update(pkg, pkg.company, company, { situacao: str('ATIVA'), migration_phase: str('ABORTED') }),
    ], 'abort');
  }
  if (text(journal, 'phase') === 'ABORTED') fail('Operação abortada; exige novo stage/review, sem aplicar ou liberar novamente.');
  if (command === 'apply') {
    if (journal) return { outcome: text(journal, 'phase'), repeated: true };
    assertLock(pkg, company, ['LOCKED']);
    for (const record of [...pkg.members, ...pkg.jobs]) if (!equal(live(record), record.item)) fail('Concorrência detectada após lock.');
    await inventory(pkg, io);
    return transact(pkg, io, buildApply(pkg, company, actor, io.now()).actions, 'apply');
  }
  if (!journal) fail('Journal de aplicação ausente; manter lock.');
  const changes = decode(journal.changes);
  if (command === 'verify') {
    const rolledBack = ['ROLLED_BACK', 'VERIFIED_ROLLBACK'].includes(text(journal, 'phase'));
    const verifiedPhase = rolledBack ? 'VERIFIED_ROLLBACK' : 'VERIFIED';
    if (!(rolledBack ? ['ROLLED_BACK', 'VERIFIED_ROLLBACK'] : ['APPLIED', 'VERIFIED']).includes(text(journal, 'phase')) || text(journal, 'phase') !== text(company, 'migration_phase')) fail('Fases de journal/empresa divergentes.');
    assertLock(pkg, company, rolledBack ? ['ROLLED_BACK', 'VERIFIED_ROLLBACK'] : ['APPLIED', 'VERIFIED']);
    await inventory(pkg, io);
    const expected = rolledBack ? decode(journal.rollbackChanges) : changes;
    for (const change of expected) {
      if (!equal(live(change.record), change.after)) fail('Verificação divergiu do resultado exato esperado.');
      if (change.event) {
        const stored = (await io.call('GetItem', { TableName: pkg.snapshot.tables.operational, Key: { pk: change.event.pk }, ConsistentRead: true })).Item;
        if (!equal(stored, change.event)) fail('Evento de auditoria ausente ou divergente.');
      }
    }
    const journalRecord = { table: 'operational', key: journalKey(pkg.operationId) };
    const checks = expected.map(change => ({ ConditionCheck: { TableName: pkg.snapshot.tables[change.record.table], Key: change.record.key, ...expectedGuard(change.record, change.after) } }));
    await io.call('TransactWriteItems', { TransactItems: [...checks, update(pkg, pkg.company, company, { migration_phase: str(verifiedPhase) }), update(pkg, journalRecord, journal, { phase: str(verifiedPhase) })] });
    return { outcome: verifiedPhase };
  }
  if (command === 'release') {
    const phase = text(journal, 'phase');
    if (['RELEASED', 'RELEASED_ROLLBACK'].includes(phase)) {
      if (text(company, 'situacao') !== 'ATIVA' || text(company, 'migration_phase') !== phase) fail('Fases de journal/empresa divergentes para release repetido.');
      assertProtocolMarkers(pkg, company, [phase]);
      return { outcome: phase, repeated: true };
    }
    assertLock(pkg, company, ['VERIFIED', 'VERIFIED_ROLLBACK']);
    if (!['VERIFIED', 'VERIFIED_ROLLBACK'].includes(phase) || text(company, 'migration_phase') !== phase) fail('Fases de journal/empresa divergentes antes de release.');
    let artifactEvidence, evidenceState;
    if (phase === 'VERIFIED_ROLLBACK') { artifactEvidence = originalStateArtifactEvidence(evidence); evidenceState = 'ORIGINAL'; }
    else {
      if (evidence.apiCompatible !== true || evidence.frontCompatible !== true || !['apiArtifactSha256', 'frontArtifactSha256'].every(field => /^[a-f0-9]{64}$/.test(evidence[field] || ''))) fail('Release exige verify e evidências dos dois artefatos compatíveis.');
      artifactEvidence = Object.fromEntries(['apiCompatible', 'frontCompatible', 'apiArtifactSha256', 'frontArtifactSha256'].map(field => [field, evidence[field]])); evidenceState = 'MIGRATED';
    }
    // Recheck expected records immediately before lifting the lock.
    const expected = phase === 'VERIFIED_ROLLBACK' ? decode(journal.rollbackChanges) : changes;
    for (const change of expected) if (!equal(live(change.record), change.after)) fail('Estado mudou depois de verify.');
    await inventory(pkg, io);
    const nextPhase = phase === 'VERIFIED_ROLLBACK' ? 'RELEASED_ROLLBACK' : 'RELEASED';
    const checks = expected.map(change => ({ ConditionCheck: { TableName: pkg.snapshot.tables[change.record.table], Key: change.record.key, ...expectedGuard(change.record, change.after) } }));
    await io.call('TransactWriteItems', { TransactItems: [...checks, update(pkg, pkg.company, company, { situacao: str('ATIVA'), migration_phase: str(nextPhase) }), update(pkg, { table: 'operational', key: journalKey(pkg.operationId) }, journal, { phase: str(nextPhase), evidenceState: str(evidenceState), rolloutEvidence: av(artifactEvidence) })] });
    return { outcome: nextPhase };
  }
  assertLock(pkg, company, ['APPLIED', 'VERIFIED', 'ROLLED_BACK']);
  if (text(journal, 'phase') === 'ROLLED_BACK') return { outcome: 'ROLLED_BACK', repeated: true };
  if (!['APPLIED', 'VERIFIED'].includes(text(journal, 'phase'))) fail('Rollback incompatível com fase atual.');
  await inventory(pkg, io);
  const actions = [], rollbackChanges = [], at = io.now();
  for (const change of changes) {
    if (!equal(live(change.record), change.after)) fail('Rollback bloqueado: registro alterado após operação.');
    const delta = Object.fromEntries(Object.keys(change.delta).map(field => [field, change.record.item[field]]));
    if (change.record.table === 'jobs') { delta.versao_responsaveis = number(version(change.after) + 1); delta.updatedAt = str(at); }
    const after = changedItem(change.after, delta);
    const audit = change.record.table === 'jobs' ? event(pkg, change.record, change.after, after, actor, at, 'COMPENSACAO_ADMINISTRATIVA') : null;
    actions.push(update(pkg, change.record, change.after, delta)); rollbackChanges.push({ record: change.record, delta: Object.fromEntries(Object.entries(delta).filter(([, value]) => value !== undefined)), after, ...(audit ? { event: audit } : {}) });
  }
  actions.push(...rollbackChanges.filter(change => change.event).map(change => ({ Put: { TableName: pkg.snapshot.tables.operational, Item: change.event, ConditionExpression: 'attribute_not_exists(pk)' } })));
  actions.push(update(pkg, { table: 'operational', key: journalKey(pkg.operationId) }, journal, { phase: str('ROLLED_BACK'), rollbackOperator: str(actor), rolledBackAt: str(at), rollbackChanges: av(rollbackChanges) }));
  actions.push(update(pkg, pkg.company, company, { migration_phase: str('ROLLED_BACK') }));
  return transact(pkg, io, actions, 'rollback');
}

function parse(argv) {
  const [command, ...flags] = argv;
  const allowed = command === 'stage' ? ['snapshot', 'manifest', 'operation', 'account', 'region', 'out'] : ['package', 'hash', 'operation', 'account', 'region', 'evidence', 'acknowledge'];
  if (!['stage', 'review', 'lock', 'apply', 'verify', 'release', 'rollback', 'abort'].includes(command) || flags.length % 2) fail('Escolha um subcomando explícito e flags completas.');
  const options = {};
  for (let i = 0; i < flags.length; i += 2) {
    const key = flags[i].replace(/^--/, ''), value = flags[i + 1];
    if (!flags[i].startsWith('--') || !allowed.includes(key) || options[key] || !value || value.startsWith('--')) fail('Flag desconhecida/duplicada, apply implícito não existe.');
    options[key] = value;
  }
  const required = command === 'stage' ? ['snapshot', 'manifest', 'operation', 'account', 'region', 'out'] : ['package', 'hash', 'operation', 'account', 'region'];
  if (required.some(key => !options[key])) fail('Flags obrigatórias ausentes.');
  for (const key of ['snapshot', 'manifest', 'out', 'package', 'evidence']) if (options[key] && !local(options[key])) fail('Arquivo deve ser local.');
  if (!['stage', 'review'].includes(command) && options.acknowledge !== options.operation) fail('Operação remota exige acknowledge explícito.');
  return { command, options };
}
async function main(argv) {
  const { command, options } = parse(argv);
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (command === 'stage') {
    const pkg = stage(read(options.snapshot), read(options.manifest), options.operation);
    checkPackage(pkg, { ...options, hash: pkg.hash });
    for (const suffix of ['', '.backup.json', '.journal.json']) if (fs.existsSync(options.out + suffix)) fail('Saída/backup/journal local já existe; não sobrescrever.');
    fs.writeFileSync(options.out + '.backup.json', canonical(pkg.snapshot) + '\n', { flag: 'wx' });
    fs.writeFileSync(options.out + '.journal.json', canonical({ operationId: pkg.operationId, packageHash: pkg.hash, phase: 'STAGED_OFFLINE' }) + '\n', { flag: 'wx' });
    fs.writeFileSync(options.out, canonical(pkg) + '\n', { flag: 'wx' });
    return { offline: true, executavel: false, operationId: pkg.operationId, hash: pkg.hash, knownRecords: 9, inventoryComplete: false };
  }
  const pkg = read(options.package);
  checkPackage(pkg, options);
  if (command === 'review') return { offline: true, executavel: false, hash: pkg.hash, operationId: pkg.operationId, knownRecords: 9, applyTransactionItems: 14, inventoryComplete: false, manifest: pkg.manifest };
  const evidence = options.evidence ? read(options.evidence) : {};
  // SDK and identity provider are loaded only after explicit remote command validation.
  const sdk = require('@aws-sdk/client-dynamodb');
  const { STSClient, GetCallerIdentityCommand } = require('@aws-sdk/client-sts');
  const client = new sdk.DynamoDBClient({ region: options.region, maxAttempts: 1 });
  const sts = new STSClient({ region: options.region, maxAttempts: 1 });
  try {
    return await operate(command, pkg, options, {
      call: (name, input) => client.send(new sdk[`${name}Command`](input)),
      identity: () => sts.send(new GetCallerIdentityCommand({})),
      now: () => new Date().toISOString(),
    }, evidence);
  } finally { client.destroy(); sts.destroy(); }
}
if (require.main === module) main(process.argv.slice(2)).then(result => process.stdout.write(JSON.stringify(result, null, 2) + '\n')).catch(error => { process.stderr.write(JSON.stringify({ erro: error.message, successful: false }) + '\n'); process.exitCode = 1; });
module.exports = { stage, checkPackage, buildApply, operate, parse, canonical, hash, av, decode, main };
