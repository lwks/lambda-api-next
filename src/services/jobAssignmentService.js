const { TABLE_NAMES } = require('../config/tableNames');
const accessService = require('./companyAccessService');
const { cycleCondition } = require('./jobLifecycleService');
const { isLocalHarness } = require('../harness/config');
const { ValidationError } = require('../utils/errors');

const versionOf = job => job.versao_responsaveis || 0;
const eventKey = (id, version) => `ATRIBUICAO#${id}#${version}`;
const conflict = () => Object.assign(new Error('A vaga ou os responsáveis mudaram. Recarregue a página.'), { statusCode: 409 });

async function save(access, job, body, updates = {}) {
  accessService.assertJob(access, job, 'gerenciar');
  if (job.status === 'Encerrada') throw conflict();
  if (!Number.isSafeInteger(body.versao_responsaveis) || body.versao_responsaveis < 0) {
    throw new ValidationError('Informe a versão dos responsáveis.');
  }
  if (body.versao_responsaveis !== versionOf(job)) throw conflict();
  const manager = await accessService.responsible(access, body.gestor_responsavel_sub || job.gestor_responsavel_sub || job.owner_sub);
  const recruiter = await accessService.responsible(access, body.recrutador_responsavel_sub || job.recrutador_responsavel_sub, 'RECRUTADOR');
  const changed = manager.sub !== job.gestor_responsavel_sub || recruiter.sub !== job.recrutador_responsavel_sub;
  const now = new Date().toISOString();
  const version = versionOf(job) + (changed ? 1 : 0);
  const next = { ...job, ...updates, gestor_responsavel_sub: manager.sub, recrutador_responsavel_sub: recruiter.sub,
    versao_responsaveis: version, updatedAt: now };
  const previousManager = await accessService.getRecord(accessService.memberKey(job.gestor_responsavel_sub || job.owner_sub));
  const previousRecruiter = job.recrutador_responsavel_sub ? await accessService.getRecord(accessService.memberKey(job.recrutador_responsavel_sub)) : null;
  const event = { pk: eventKey(job.guid_id, version), entityType: 'job-assignment', guid_vaga: job.guid_id,
    empresa_id: job.empresa_id, versao: version, autor_sub: access.sub, autor_nome: access.member.nome || access.sub, data: now,
    anterior: { hiringManager: { sub: job.gestor_responsavel_sub || job.owner_sub, nome: previousManager?.nome || null },
      recruiter: { sub: job.recrutador_responsavel_sub || null, nome: previousRecruiter?.nome || null } },
    novo: { hiringManager: { sub: manager.sub, nome: manager.nome || manager.sub }, recruiter: { sub: recruiter.sub, nome: recruiter.nome || recruiter.sub } } };
  if (isLocalHarness()) {
    const store = require('../harness/store');
    const db = store.read();
    accessService.assertLocal(access, db, [manager, recruiter]);
    const current = db.job.find(row => row.guid_id === job.guid_id);
    accessService.assertJob(access, current, 'gerenciar');
    if (current.status === 'Encerrada' || versionOf(current) !== versionOf(job)
      || current.updatedAt !== job.updatedAt || current.gestor_responsavel_sub !== job.gestor_responsavel_sub
      || current.recrutador_responsavel_sub !== job.recrutador_responsavel_sub) throw conflict();
    if (changed && db.operational.some(row => row.pk === event.pk)) throw conflict();
    Object.assign(current, next);
    if (changed) db.operational.push(event);
    store.save(db);
  } else {
    const guard = cycleCondition(job, { open: true, access });
    const { ConditionExpression, ExpressionAttributeNames, ExpressionAttributeValues } = guard;
    if (job.updatedAt !== undefined) {
      ExpressionAttributeNames['#previousUpdated'] = 'updatedAt';
      ExpressionAttributeValues[':previousUpdated'] = job.updatedAt;
    }
    const actions = [{ Put: { TableName: TABLE_NAMES.job, Item: next,
      ConditionExpression: ConditionExpression + (job.updatedAt === undefined ? ' AND attribute_not_exists(updatedAt)' : ' AND #previousUpdated = :previousUpdated'),
      ExpressionAttributeNames, ExpressionAttributeValues } }];
    if (changed) actions.push({ Put: { TableName: TABLE_NAMES.operational, Item: event, ConditionExpression: 'attribute_not_exists(pk)' } });
    try {
      await accessService.write(access, actions, [manager, recruiter]);
    } catch (error) {
      if (error.statusCode === 409) {
        const currentAccess = await accessService.context(access.sub);
        const { createEntityService } = require('./entityServiceFactory');
        const current = await createEntityService('job', TABLE_NAMES.job).findById(job.guid_id, { consistentRead: true });
        accessService.assertJob(currentAccess, current, 'gerenciar');
      }
      throw error;
    }
  }
  return next;
}

async function history(access, job, before) {
  accessService.assertJob(access, job);
  const version = versionOf(job);
  const cursor = before === undefined ? version + 1 : Number(before);
  if (!Number.isSafeInteger(cursor) || cursor < 1 || cursor > version + 1) throw new ValidationError('Cursor de histórico inválido.');
  const end = Math.max(1, cursor - 20);
  const items = [];
  for (let current = cursor - 1; current >= end; current--) {
    const item = await accessService.getRecord(eventKey(job.guid_id, current));
    if (item && item.guid_vaga === job.guid_id && item.empresa_id === job.empresa_id) items.push(item);
  }
  return { items, nextCursor: end > 1 ? end : null };
}

module.exports = { save, history };
