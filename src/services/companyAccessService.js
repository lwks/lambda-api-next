const { GetCommand, QueryCommand, BatchGetCommand, TransactWriteCommand } = require('@aws-sdk/lib-dynamodb');
const { documentClient } = require('../aws_services/dynamoClient');
const { TABLE_NAMES } = require('../config/tableNames');
const { isLocalHarness } = require('../harness/config');
const { ForbiddenError, ValidationError } = require('../utils/errors');

const conflict = message => Object.assign(new Error(message), { statusCode: 409 });
const memberKey = sub => `MEMBRO#${sub}`;
const companyKey = id => `EMPRESA#${id}`;

async function getRecord(pk) {
  if (isLocalHarness()) return require('../harness/store').read().operational?.find(row => row.pk === pk);
  const response = await documentClient.send(new GetCommand({
    TableName: TABLE_NAMES.operational, Key: { pk }, ConsistentRead: true,
  }));
  return response.Item;
}

function contextFromRecords(sub, member, company) {
  if (!sub) throw new ForbiddenError('Identidade da empresa ausente.');
  if (!member) return { sub, modo: 'LEGADO', empresa: null, member: null };
  if (member.situacao !== 'ATIVO') throw new ForbiddenError('Vinculo empresarial inativo.');
  if (!company || company.situacao !== 'ATIVA') {
    throw Object.assign(new Error('Empresa temporariamente indisponivel.'), { statusCode: 503 });
  }
  return { sub, modo: 'EMPRESA', empresa: company, member };
}

async function context(auth) {
  const sub = typeof auth === 'string' ? auth : auth?.sub;
  if (!sub) throw new ForbiddenError('Identidade da empresa ausente.');
  const member = await getRecord(memberKey(sub));
  const company = member ? await getRecord(companyKey(member.empresa_id)) : null;
  return contextFromRecords(sub, member, company);
}

function requireManager(access) {
  if (access.member && access.member.papel !== 'GESTOR') throw new ForbiddenError('Acesso permitido somente a gestores.');
  return access;
}

function assertJob(access, job, operation = 'consultar') {
  if (!job) throw new ForbiddenError('Vaga indisponivel.');
  const permitted = access.member
    ? job.empresa_id === access.member.empresa_id && (access.member.papel === 'GESTOR' || (access.member.papel === 'RECRUTADOR' && job.recrutador_responsavel_sub === access.sub))
    : !job.empresa_id && job.owner_sub === access.sub;
  if (!permitted) throw new ForbiddenError('Vaga indisponivel para esta empresa.');
  const manager = (!access.member || access.member.papel === 'GESTOR') && (job.gestor_responsavel_sub || job.owner_sub) === access.sub;
  const operator = manager || (access.member?.papel === 'RECRUTADOR' && job.recrutador_responsavel_sub === access.sub);
  if ((operation === 'gerenciar' && !operator) || (['operar', 'enviar'].includes(operation) && !operator)) {
    throw new ForbiddenError('Seu perfil pode apenas consultar esta vaga.');
  }
  return access;
}

async function authorizeJob(auth, job, operation) {
  return assertJob(await context(auth), job, operation);
}

async function responsible(access, sub, role = 'GESTOR') {
  if (!access.member) throw new ValidationError('Atribuicao exige vinculo empresarial.');
  if (typeof sub !== 'string' || !sub.trim()) throw new ValidationError('Informe o gestor responsavel.');
  const allowed = access.empresa?.[role === 'GESTOR' ? 'hiring_manager_subs' : 'recruiter_subs'];
  if (!Array.isArray(allowed) || !allowed.length) throw Object.assign(new Error('Configure os responsáveis elegíveis da empresa antes de cadastrar ou editar vagas.'), { statusCode: 503 });
  if (!allowed.includes(sub)) throw new ValidationError('Responsável não elegível nesta empresa.');
  const member = await getRecord(memberKey(sub));
  if (!member || member.situacao !== 'ATIVO' || member.papel !== role
    || member.empresa_id !== access.member.empresa_id) throw new ValidationError('Gestor responsavel indisponivel nesta empresa.');
  return member;
}

async function indexedRecords(tableName, indexName, empresaId, primaryKey) {
  const items = [];
  let lastKey;
  do {
    const page = await documentClient.send(new QueryCommand({
      TableName: tableName, IndexName: indexName,
      KeyConditionExpression: 'empresa_id = :empresa', ExpressionAttributeValues: { ':empresa': empresaId },
      ...(lastKey ? { ExclusiveStartKey: lastKey } : {}),
    }));
    const keys = [...new Map((page.Items || []).map(item => [item[primaryKey], { [primaryKey]: item[primaryKey] }])).values()];
    for (let offset = 0; offset < keys.length; offset += 100) {
      let pending = { [tableName]: { Keys: keys.slice(offset, offset + 100), ConsistentRead: true } };
      for (let attempt = 0; Object.keys(pending).length; attempt += 1) {
        if (attempt === 6) throw Object.assign(new Error('Leitura incompleta. Tente novamente.'), { statusCode: 503 });
        const response = await documentClient.send(new BatchGetCommand({ RequestItems: pending }));
        items.push(...(response.Responses?.[tableName] || []));
        pending = response.UnprocessedKeys || {};
        if (Object.keys(pending).length) await new Promise(resolve => setTimeout(resolve, 50 * 2 ** attempt));
      }
    }
    lastKey = page.LastEvaluatedKey;
  } while (lastKey);
  return [...new Map(items.map(item => [item[primaryKey], item])).values()];
}

async function managers(access, role = 'GESTOR') {
  if (!access.member) return [];
  const records = isLocalHarness()
    ? require('../harness/store').read().operational || []
    : await indexedRecords(TABLE_NAMES.operational, 'MembrosPorEmpresa', access.member.empresa_id, 'pk');
  return records.filter(row => row.pk === memberKey(row.sub) && row.empresa_id === access.member.empresa_id
    && row.situacao === 'ATIVO' && row.papel === role
    && (access.empresa?.[role === 'GESTOR' ? 'hiring_manager_subs' : 'recruiter_subs'] || []).includes(row.sub));
}

async function listJobs(access, legacyService) {
  if (!access.member) {
    return (await legacyService.listByFieldValue({ field: 'owner_sub', value: access.sub, consistentRead: true }))
      .filter(job => !job.empresa_id);
  }
  const records = isLocalHarness() ? require('../harness/store').read().job
    : await indexedRecords(TABLE_NAMES.job, 'VagasPorEmpresa', access.member.empresa_id, 'guid_id');
  return records.filter(job => job.entityType === 'job' && job.empresa_id === access.member.empresa_id
    && (access.member.papel === 'GESTOR' || (access.member.papel === 'RECRUTADOR' && job.recrutador_responsavel_sub === access.sub)));
}

function permissions(access, job) {
  const open = job.status !== 'Encerrada';
  const manager = (!access.member || access.member.papel === 'GESTOR') && (job.gestor_responsavel_sub || job.owner_sub) === access.sub;
  const operator = manager || (access.member?.papel === 'RECRUTADOR' && job.recrutador_responsavel_sub === access.sub);
  return { editar: operator && open, encerrar: operator && open, reabrir: operator && !open,
    excluir: manager && open && (job.ciclo_atual || 1) === 1 && job.owner_sub === access.sub,
    trocarResponsavel: operator && open && Boolean(access.member), baixarCv: true, operarPipeline: operator && open, enviarEmail: operator };
}

async function privateJob(access, job) {
  assertJob(access, job);
  const manager = job.gestor_responsavel_sub ? await getRecord(memberKey(job.gestor_responsavel_sub)) : null;
  const recruiter = job.recrutador_responsavel_sub ? await getRecord(memberKey(job.recrutador_responsavel_sub)) : null;
  return { ...job, versao_responsaveis: job.versao_responsaveis || 0, recrutador_responsavel_nome: recruiter && recruiter.empresa_id === job.empresa_id ? recruiter.nome?.trim() || null : null, gestor_responsavel_nome: manager && manager.empresa_id === job.empresa_id ? manager.nome || manager.sub : null,
    permissoes: permissions(access, job) };
}

async function publicContext(auth) {
  const access = await context(auth);
  const canOperate = !access.member || access.member.papel === 'GESTOR';
  return { modo: access.modo,
    empresa: access.empresa ? { id: access.member.empresa_id, nome: access.empresa.nome } : null,
    papel: access.member?.papel || null, permissoes: { operarVagas: canOperate, criarVagas: canOperate, acessarVagas: true },
    recrutadores: canOperate ? (await managers(access, 'RECRUTADOR')).map(member => ({ sub: member.sub, nome: member.nome || member.sub })) : [],
    gestores: canOperate ? (await managers(access)).map(member => ({ sub: member.sub, nome: member.nome || member.sub })) : [] };
}

function transactionChecks(access, target) {
  if (!access.member) return [{ ConditionCheck: { TableName: TABLE_NAMES.operational,
    Key: { pk: memberKey(access.sub) }, ConditionExpression: 'attribute_not_exists(pk)' } }];
  const checks = [{ ConditionCheck: { TableName: TABLE_NAMES.operational,
    Key: { pk: companyKey(access.member.empresa_id) }, ConditionExpression: '#state = :active',
    ExpressionAttributeNames: { '#state': 'situacao' }, ExpressionAttributeValues: { ':active': 'ATIVA' } } }];
  const targets = Array.isArray(target) ? target : target ? [target] : [];
  for (const [index, person] of targets.entries()) {
    const check = checks[0].ConditionCheck;
    const field = person.papel === 'GESTOR' ? 'hiring_manager_subs' : 'recruiter_subs';
    check.ConditionExpression += ` AND contains(#eligible${index}, :eligible${index})`;
    check.ExpressionAttributeNames[`#eligible${index}`] = field;
    check.ExpressionAttributeValues[`:eligible${index}`] = person.sub;
  }
  const people = new Map([[access.sub, access.member], ...targets.map(person => [person.sub, person])]);
  for (const [sub, person] of people) {
    checks.push({ ConditionCheck: { TableName: TABLE_NAMES.operational, Key: { pk: memberKey(sub) },
      ConditionExpression: 'empresa_id = :empresa AND #role = :role AND #state = :state',
      ExpressionAttributeNames: { '#role': 'papel', '#state': 'situacao' },
      ExpressionAttributeValues: { ':empresa': access.member.empresa_id, ':role': person.papel, ':state': 'ATIVO' } } });
  }
  return checks;
}

function assertLocal(access, db, target) {
  const member = db.operational?.find(row => row.pk === memberKey(access.sub));
  const company = member && db.operational?.find(row => row.pk === companyKey(member.empresa_id));
  const current = contextFromRecords(access.sub, member, company);
  if (current.member?.empresa_id !== access.member?.empresa_id || current.modo !== access.modo || current.member?.papel !== access.member?.papel) throw new ForbiddenError('O vinculo mudou.');
  for (const person of (Array.isArray(target) ? target : target ? [target] : [])) {
    const row = db.operational?.find(item => item.pk === memberKey(person.sub));
    const allowed = company?.[person.papel === 'GESTOR' ? 'hiring_manager_subs' : 'recruiter_subs'];
    if (!Array.isArray(allowed) || !allowed.includes(person.sub)) throw conflict('A elegibilidade dos responsáveis mudou.');
    if (!row || row.situacao !== 'ATIVO' || row.papel !== person.papel || row.empresa_id !== current.member?.empresa_id) {
      throw conflict('O responsavel mudou.');
    }
  }
}

async function write(access, actions, target) {
  try {
    await documentClient.send(new TransactWriteCommand({ TransactItems: [...actions, ...transactionChecks(access, target)] }));
  } catch (error) {
    if (error.name === 'TransactionCanceledException') throw conflict('Dados ou permissoes alterados. Recarregue a pagina.');
    throw error;
  }
}

module.exports = { memberKey, companyKey, getRecord, context, requireManager, assertJob, authorizeJob, responsible,
  indexedRecords, managers, listJobs, permissions, privateJob, publicContext, transactionChecks, assertLocal, write };
