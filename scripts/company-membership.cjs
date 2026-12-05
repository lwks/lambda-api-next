#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { ScanCommand, GetCommand, UpdateCommand, TransactWriteCommand } = require('@aws-sdk/lib-dynamodb');
const { documentClient } = require('../src/aws_services/dynamoClient');
const { TABLE_NAMES } = require('../src/config/tableNames');
const { indexedRecords, memberKey, companyKey } = require('../src/services/companyAccessService');

async function scan(table, filter, values) {
  const items = [];
  let lastKey;
  do {
    const result = await documentClient.send(new ScanCommand({ TableName: table, ConsistentRead: true,
      ...(filter ? { FilterExpression: filter, ExpressionAttributeValues: values } : {}),
      ...(lastKey ? { ExclusiveStartKey: lastKey } : {}) }));
    items.push(...(result.Items || []));
    lastKey = result.LastEvaluatedKey;
  } while (lastKey);
  return items;
}

async function get(pk) {
  return (await documentClient.send(new GetCommand({ TableName: TABLE_NAMES.operational, Key: { pk }, ConsistentRead: true }))).Item;
}

function validateManifest(manifest) {
  if (!manifest || !/^[a-zA-Z0-9_-]{1,100}$/.test(manifest.empresa_id || '') || !manifest.nome?.trim()
    || !manifest.operador?.trim() || !Array.isArray(manifest.membros) || !manifest.membros.length
    || manifest.membros.length > 90) throw new Error('Informe empresa_id, nome, operador e de 1 a 90 membros.');
  for (const member of manifest.membros) {
    if (typeof member.sub !== 'string' || !member.sub.trim() || !member.nome?.trim()
      || !['GESTOR', 'RECRUTADOR'].includes(member.papel)) throw new Error('Membro invalido.');
  }
  if (new Set(manifest.membros.map(member => member.sub)).size !== manifest.membros.length) throw new Error('Membros duplicados.');
  if (!manifest.membros.some(member => member.papel === 'GESTOR')) throw new Error('A empresa exige um gestor.');
}

function saveJournal(filename, journal) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(journal, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, filename);
}

function lockCheck(journal, phase = 'MIGRATING') {
  return { ConditionCheck: { TableName: TABLE_NAMES.operational, Key: { pk: companyKey(journal.manifest.empresa_id) },
    ConditionExpression: 'operacao = :op AND situacao = :state AND fase = :phase',
    ExpressionAttributeValues: { ':op': journal.id, ':state': 'MIGRANDO', ':phase': phase } } };
}

function phaseUpdate(journal, previous, next) {
  return { TableName: TABLE_NAMES.operational, Key: { pk: companyKey(journal.manifest.empresa_id) },
    ConditionExpression: 'operacao = :op AND situacao = :state AND fase = :previous',
    UpdateExpression: 'SET fase = :next',
    ExpressionAttributeValues: { ':op': journal.id, ':state': 'MIGRANDO', ':previous': previous, ':next': next } };
}

async function inventory(manifest) {
  validateManifest(manifest);
  const authors = new Map(manifest.membros.map(member => [member.sub, member]));
  const jobs = (await scan(TABLE_NAMES.job, 'entityType = :type', { ':type': 'job' }))
    .filter(job => authors.has(job.owner_sub));
  for (const job of jobs) {
    if (job.empresa_id) throw new Error('Inventario contem vaga ja vinculada. Use o journal para retomar uma operacao.');
    if (authors.get(job.owner_sub).papel !== 'GESTOR') throw new Error('Autor de vaga deve entrar como gestor nesta migracao.');
  }
  return jobs.map(job => ({ guid_id: job.guid_id, owner_sub: job.owner_sub, updatedAt: job.updatedAt || null }));
}

async function beginMigration(journal) {
  const { manifest, id } = journal;
  const existing = await get(companyKey(manifest.empresa_id));
  if (existing?.operacao === id && existing.situacao === 'MIGRANDO') return;
  if (existing) throw new Error('Empresa ja existe. Use a operacao administrativa correspondente.');
  const now = new Date().toISOString();
  const rows = [
    { pk: companyKey(manifest.empresa_id), empresa_id: manifest.empresa_id, nome: manifest.nome,
      situacao: 'MIGRANDO', fase: 'MIGRATING', operacao: id, operador: manifest.operador, updatedAt: now },
    ...manifest.membros.map(member => ({ pk: memberKey(member.sub), sub: member.sub, nome: member.nome,
      papel: member.papel, empresa_id: manifest.empresa_id, situacao: 'ATIVO', operacao: id,
      operador: manifest.operador, updatedAt: now })),
  ];
  await documentClient.send(new TransactWriteCommand({ TransactItems: rows.map(Item => ({ Put: {
    TableName: TABLE_NAMES.operational, Item, ConditionExpression: 'attribute_not_exists(pk)',
  } })) }));
}

async function migrate(journal, journalPath) {
  await beginMigration(journal);
  const remote = await get(companyKey(journal.manifest.empresa_id));
  if (remote.fase === 'ROLLING_BACK') throw new Error('Conclua rollback com o mesmo journal antes de retomar migrate.');
  if (remote.fase === 'MIGRATED') {
    journal.phase = 'MIGRATED'; saveJournal(journalPath, journal); return;
  }
  if (remote.fase === 'ROLLED_BACK') {
    await documentClient.send(new TransactWriteCommand({ TransactItems: [{ Update: phaseUpdate(journal, 'ROLLED_BACK', 'MIGRATING') },
      ...journal.manifest.membros.map(member => ({ Update: {
        TableName: TABLE_NAMES.operational, Key: { pk: memberKey(member.sub) },
        ConditionExpression: 'operacao = :op AND empresa_id = :empresa AND papel = :role',
        UpdateExpression: 'SET situacao = :active',
        ExpressionAttributeValues: { ':op': journal.id, ':empresa': journal.manifest.empresa_id,
          ':role': member.papel, ':active': 'ATIVO' },
      } })),
    ] }));
    journal.phase = 'PREPARED';
    journal.inventoryLocked = false;
    saveJournal(journalPath, journal);
  }
  else if (remote.fase !== 'MIGRATING') throw new Error('Fase remota incompativel com migrate.');
  // The lock and legacy write conditions stop new owner-scoped writes before this final inventory.
  const authors = new Set(journal.manifest.membros.map(member => member.sub));
  const currentJobs = (await scan(TABLE_NAMES.job, 'entityType = :type', { ':type': 'job' }))
    .filter(job => authors.has(job.owner_sub));
  if (!journal.inventoryLocked) {
    const roles = new Map(journal.manifest.membros.map(member => [member.sub, member.papel]));
    if (currentJobs.some(job => job.empresa_id || roles.get(job.owner_sub) !== 'GESTOR')) {
      throw new Error('Inventario final exige vagas individuais de gestores do manifesto.');
    }
    journal.previewJobs ||= journal.jobs;
    journal.jobs = currentJobs.map(job => ({ guid_id: job.guid_id, owner_sub: job.owner_sub, updatedAt: job.updatedAt || null }));
    journal.inventoryLocked = true;
    saveJournal(journalPath, journal);
  }
  const expected = new Set(journal.jobs.map(job => job.guid_id));
  if (currentJobs.some(job => !expected.has(job.guid_id)) || currentJobs.length !== expected.size) {
    throw new Error('Inventario mudou depois do bloqueio. Conclua rollback e retome migrate com o mesmo journal.');
  }
  for (const entry of journal.jobs) {
    const current = currentJobs.find(job => job.guid_id === entry.guid_id);
    if (current.empresa_id === journal.manifest.empresa_id && current.gestor_responsavel_sub === entry.owner_sub) continue;
    if (current.empresa_id || current.owner_sub !== entry.owner_sub || (current.updatedAt || null) !== entry.updatedAt) {
      throw new Error('Vaga diverge do inventario. Operacao suspensa.');
    }
    await documentClient.send(new TransactWriteCommand({ TransactItems: [lockCheck(journal), { Update: {
      TableName: TABLE_NAMES.job, Key: { guid_id: entry.guid_id },
      ConditionExpression: 'attribute_exists(guid_id) AND attribute_not_exists(empresa_id) AND owner_sub = :owner'
        + (entry.updatedAt ? ' AND updatedAt = :updated' : ' AND attribute_not_exists(updatedAt)'),
      UpdateExpression: 'SET empresa_id = :empresa, gestor_responsavel_sub = :owner',
      ExpressionAttributeValues: { ':empresa': journal.manifest.empresa_id, ':owner': entry.owner_sub,
        ...(entry.updatedAt ? { ':updated': entry.updatedAt } : {}) },
    } }] }));
  }
  await documentClient.send(new UpdateCommand(phaseUpdate(journal, 'MIGRATING', 'MIGRATED')));
  journal.phase = 'MIGRATED';
  saveJournal(journalPath, journal);
}

async function activate(journal, journalPath) {
  const company = await get(companyKey(journal.manifest.empresa_id));
  if (company?.situacao === 'ATIVA' && company.operacao === journal.id) {
    journal.phase = 'ACTIVE'; saveJournal(journalPath, journal); return;
  }
  if (company?.fase !== 'MIGRATED' || company?.situacao !== 'MIGRANDO' || company?.operacao !== journal.id) throw new Error('Execute migrate antes de activate.');
  const records = await indexedRecords(TABLE_NAMES.job, 'VagasPorEmpresa', journal.manifest.empresa_id, 'guid_id');
  const expected = new Map(journal.jobs.map(job => [job.guid_id, job]));
  const actual = records.filter(job => job.entityType === 'job' && job.empresa_id === journal.manifest.empresa_id);
  if (actual.length !== expected.size || actual.some(job => !expected.has(job.guid_id)
    || job.owner_sub !== expected.get(job.guid_id).owner_sub || job.gestor_responsavel_sub !== job.owner_sub)) {
    throw new Error('Indice ainda diverge do inventario. Aguarde e repita activate.');
  }
  const members = await scan(TABLE_NAMES.operational, 'empresa_id = :empresa', { ':empresa': journal.manifest.empresa_id });
  if (journal.manifest.membros.some(member => !members.some(row => row.pk === memberKey(member.sub)
    && row.papel === member.papel && row.situacao === 'ATIVO' && row.operacao === journal.id))) throw new Error('Vinculos divergentes.');
  const indexedMembers = await indexedRecords(TABLE_NAMES.operational, 'MembrosPorEmpresa', journal.manifest.empresa_id, 'pk');
  const activeMembers = indexedMembers.filter(row => row.pk === memberKey(row.sub) && row.empresa_id === journal.manifest.empresa_id && row.situacao === 'ATIVO');
  if (activeMembers.length !== journal.manifest.membros.length || journal.manifest.membros.some(member => !activeMembers.some(row => row.sub === member.sub && row.papel === member.papel))) {
    throw new Error('Indice de membros ainda diverge do manifesto. Aguarde e repita activate.');
  }
  await documentClient.send(new UpdateCommand({ TableName: TABLE_NAMES.operational, Key: { pk: company.pk },
    ConditionExpression: 'operacao = :op AND situacao = :migrating AND fase = :ready', UpdateExpression: 'SET situacao = :active, fase = :complete, updatedAt = :now',
    ExpressionAttributeValues: { ':op': journal.id, ':migrating': 'MIGRANDO', ':ready': 'MIGRATED', ':complete': 'ACTIVE', ':active': 'ATIVA', ':now': new Date().toISOString() } }));
  journal.phase = 'ACTIVE'; saveJournal(journalPath, journal);
}

async function rollback(journal, journalPath) {
  const company = await get(companyKey(journal.manifest.empresa_id));
  if (company?.situacao === 'ATIVA') throw new Error('Empresa ativada exige plano de recuperacao preservando novas operacoes.');
  if (company?.operacao !== journal.id || company.situacao !== 'MIGRANDO') throw new Error('Bloqueio de migracao indisponivel.');
  if (company.fase === 'ROLLED_BACK') { journal.phase = 'ROLLED_BACK'; saveJournal(journalPath, journal); return; }
  if (!['MIGRATING', 'MIGRATED', 'ROLLING_BACK'].includes(company.fase)) throw new Error('Fase remota incompativel com rollback.');
  if (company.fase !== 'ROLLING_BACK') await documentClient.send(new UpdateCommand(phaseUpdate(journal, company.fase, 'ROLLING_BACK')));
  journal.phase = 'ROLLING_BACK';
  saveJournal(journalPath, journal);
  for (const entry of journal.jobs) {
    const response = await documentClient.send(new GetCommand({ TableName: TABLE_NAMES.job, Key: { guid_id: entry.guid_id }, ConsistentRead: true }));
    if (!response.Item?.empresa_id) continue;
    await documentClient.send(new TransactWriteCommand({ TransactItems: [lockCheck(journal, 'ROLLING_BACK'), { Update: {
      TableName: TABLE_NAMES.job, Key: { guid_id: entry.guid_id },
      ConditionExpression: 'empresa_id = :empresa AND gestor_responsavel_sub = :owner AND owner_sub = :owner',
      UpdateExpression: 'REMOVE empresa_id, gestor_responsavel_sub',
      ExpressionAttributeValues: { ':empresa': journal.manifest.empresa_id, ':owner': entry.owner_sub },
    } }] }));
  }
  // Keep inactive membership tombstones so rollback cannot accidentally reopen legacy access.
  await documentClient.send(new TransactWriteCommand({ TransactItems: [{ Update: phaseUpdate(journal, 'ROLLING_BACK', 'ROLLED_BACK') }, ...journal.manifest.membros.map(member => ({ Update: {
    TableName: TABLE_NAMES.operational, Key: { pk: memberKey(member.sub) }, ConditionExpression: 'operacao = :op',
    UpdateExpression: 'SET situacao = :inactive', ExpressionAttributeValues: { ':op': journal.id, ':inactive': 'INATIVO' },
  } }))] }));
  journal.phase = 'ROLLED_BACK'; saveJournal(journalPath, journal);
}

async function updateMember(input, apply, journalPath) {
  const { empresa_id: companyId, sub, nome, papel, situacao, transferir_para: targetSub, operador } = input;
  if (!companyId || !sub || !nome || !operador || !['GESTOR', 'RECRUTADOR'].includes(papel)
    || !['ATIVO', 'INATIVO'].includes(situacao)) throw new Error('Dados de administracao invalidos.');
  const company = await get(companyKey(companyId));
  const previous = await get(memberKey(sub));
  if (previous && previous.empresa_id !== companyId) throw new Error('Login ja vinculado a outra empresa.');
  const members = await scan(TABLE_NAMES.operational, 'empresa_id = :empresa', { ':empresa': companyId });
  const removingManager = previous?.papel === 'GESTOR' && (papel !== 'GESTOR' || situacao !== 'ATIVO');
  const others = members.filter(row => row.sub !== sub && row.papel === 'GESTOR' && row.situacao === 'ATIVO');
  if (removingManager && !others.length) throw new Error('Preserve pelo menos um gestor ativo.');
  const jobs = (await scan(TABLE_NAMES.job, 'entityType = :type AND empresa_id = :empresa', { ':type': 'job', ':empresa': companyId }))
    .filter(job => job.gestor_responsavel_sub === sub);
  if (removingManager && !others.some(row => row.sub === targetSub)) throw new Error('Informe outro gestor ativo para receber as vagas.');
  if (!apply) return { operation: 'member', vagasParaTransferir: removingManager ? jobs.length : 0 };
  let journal = fs.existsSync(journalPath) ? JSON.parse(fs.readFileSync(journalPath, 'utf8')) : null;
  if (!journal) {
    if (company?.situacao !== 'ATIVA') throw new Error('Empresa deve estar ativa para iniciar administracao.');
    journal = { id: randomUUID(), phase: 'PREPARED', manifest: { empresa_id: companyId }, input, previous, company, jobs: jobs.map(job => job.guid_id) };
    saveJournal(journalPath, journal);
  }
  if (JSON.stringify(journal.input) !== JSON.stringify(input)) throw new Error('Journal pertence a outro pedido.');
  if (!journal.previous && company?.operacao === journal.id && company?.fase === 'MEMBER_REJECTED' && !previous) {
    journal.phase = 'REJECTED'; saveJournal(journalPath, journal);
  }
  if (journal.phase === 'REJECTED') throw new Error('Inclusao rejeitada por vagas legadas. Revise a migracao antes de uma nova operacao.');
  const now = new Date().toISOString();
  if (company?.situacao === 'ATIVA') {
    if (journal.phase === 'ACTIVE' || (company.operacao === journal.id && previous?.operacao === journal.id
      && previous.papel === papel && previous.situacao === situacao)) {
      journal.phase = 'ACTIVE'; saveJournal(journalPath, journal);
      return { operation: 'member', phase: 'ACTIVE' };
    }
    const lock = { Update: { TableName: TABLE_NAMES.operational, Key: { pk: companyKey(companyId) },
      ConditionExpression: 'situacao = :active AND updatedAt = :previous',
      UpdateExpression: 'SET situacao = :migrating, fase = :phase, operacao = :op, updatedAt = :now',
      ExpressionAttributeValues: { ':active': 'ATIVA', ':previous': journal.company.updatedAt, ':migrating': 'MIGRANDO', ':phase': 'MEMBER_UPDATING', ':op': journal.id, ':now': now } } };
    const actions = [lock];
    if (!journal.previous) actions.push({ Put: { TableName: TABLE_NAMES.operational,
      Item: { pk: memberKey(sub), sub, empresa_id: companyId, papel, nome, situacao: 'INATIVO', operacao: journal.id },
      ConditionExpression: 'attribute_not_exists(pk)' } });
    await documentClient.send(new TransactWriteCommand({ TransactItems: actions }));
  } else if (company?.operacao !== journal.id || company?.situacao !== 'MIGRANDO') throw new Error('Empresa bloqueada por outra operacao.');
  if (!journal.previous) {
    const legacy = await scan(TABLE_NAMES.job, 'entityType = :type AND owner_sub = :sub AND attribute_not_exists(empresa_id)', { ':type': 'job', ':sub': sub });
    if (legacy.length) {
      const restore = phaseUpdate(journal, 'MEMBER_UPDATING', 'MEMBER_REJECTED');
      restore.UpdateExpression += ', situacao = :active';
      restore.ExpressionAttributeValues[':active'] = 'ATIVA';
      await documentClient.send(new TransactWriteCommand({ TransactItems: [{ Update: restore }, { Delete: {
        TableName: TABLE_NAMES.operational, Key: { pk: memberKey(sub) },
        ConditionExpression: 'operacao = :op AND situacao = :inactive',
        ExpressionAttributeValues: { ':op': journal.id, ':inactive': 'INATIVO' },
      } }] }));
      journal.phase = 'REJECTED'; saveJournal(journalPath, journal);
      throw new Error('Novo membro possui vagas legadas. Inclusao revertida; planeje a migracao dessas vagas.');
    }
  }
  // Recheck after acquiring the lock, because a manager may have assigned another vacancy before suspension.
  const lockedMembers = await scan(TABLE_NAMES.operational, 'empresa_id = :empresa', { ':empresa': companyId });
  const target = lockedMembers.find(row => row.sub === targetSub && row.sub !== sub && row.papel === 'GESTOR' && row.situacao === 'ATIVO');
  if (removingManager && !lockedMembers.some(row => row.sub !== sub && row.papel === 'GESTOR' && row.situacao === 'ATIVO')) throw new Error('Ultimo gestor ativo.');
  const lockedJobs = (await scan(TABLE_NAMES.job, 'entityType = :type AND empresa_id = :empresa', { ':type': 'job', ':empresa': companyId }))
    .filter(job => job.gestor_responsavel_sub === sub);
  if (removingManager && lockedJobs.length && !target) throw new Error('Gestor destino indisponivel.');
  if (removingManager) {
    for (const job of lockedJobs) {
      await documentClient.send(new TransactWriteCommand({ TransactItems: [lockCheck(journal, 'MEMBER_UPDATING'), { Update: {
        TableName: TABLE_NAMES.job, Key: { guid_id: job.guid_id },
        ConditionExpression: 'empresa_id = :empresa AND gestor_responsavel_sub = :previous',
        UpdateExpression: 'SET gestor_responsavel_sub = :next',
        ExpressionAttributeValues: { ':empresa': companyId, ':previous': sub, ':next': targetSub },
      } }] }));
    }
  }
  const member = { pk: memberKey(sub), sub, nome, papel, situacao, empresa_id: companyId, operador, updatedAt: now, operacao: journal.id };
  await documentClient.send(new TransactWriteCommand({ TransactItems: [lockCheck(journal, 'MEMBER_UPDATING'), { Put: { TableName: TABLE_NAMES.operational, Item: member,
    ConditionExpression: 'attribute_not_exists(pk) OR empresa_id = :empresa', ExpressionAttributeValues: { ':empresa': companyId } } }] }));
  await documentClient.send(new UpdateCommand({ TableName: TABLE_NAMES.operational, Key: { pk: companyKey(companyId) },
    ConditionExpression: 'operacao = :op AND situacao = :migrating AND fase = :phase', UpdateExpression: 'SET situacao = :active, fase = :complete, updatedAt = :now',
    ExpressionAttributeValues: { ':op': journal.id, ':migrating': 'MIGRANDO', ':phase': 'MEMBER_UPDATING', ':complete': 'ACTIVE', ':active': 'ATIVA', ':now': now } }));
  journal.phase = 'ACTIVE'; saveJournal(journalPath, journal);
  return { operation: 'member', phase: journal.phase };
}

async function main(args) {
  const [command, inputPath, ...flags] = args;
  if (!['migrate', 'activate', 'rollback', 'member'].includes(command) || !inputPath) {
    throw new Error('Uso: node scripts/company-membership.cjs migrate|member manifesto.json [--apply] [--journal=arquivo]; activate|rollback journal.json --apply');
  }
  const apply = flags.includes('--apply');
  const input = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  const journalPath = path.resolve(flags.find(flag => flag.startsWith('--journal='))?.slice(10) || `${inputPath}.journal.json`);
  if (command === 'member') return updateMember(input, apply, journalPath);
  if (command === 'activate' || command === 'rollback') {
    if (!apply) return { operation: command, phase: input.phase, jobs: input.jobs.length, dryRun: true };
    await (command === 'activate' ? activate : rollback)(input, path.resolve(inputPath));
    return { operation: command, phase: input.phase };
  }
  validateManifest(input);
  if (!apply) return { operation: command, dryRun: true, jobs: await inventory(input) };
  let journal;
  if (fs.existsSync(journalPath)) {
    journal = JSON.parse(fs.readFileSync(journalPath, 'utf8'));
    if (JSON.stringify(journal.manifest) !== JSON.stringify(input)) throw new Error('Journal pertence a outro manifesto.');
  } else {
    journal = { id: randomUUID(), phase: 'PREPARED', manifest: input, jobs: await inventory(input), createdAt: new Date().toISOString() };
    saveJournal(journalPath, journal);
  }
  if (journal.phase === 'ACTIVE') return { operation: command, phase: 'ACTIVE' };
  await migrate(journal, journalPath);
  return { operation: command, phase: journal.phase, jobs: journal.jobs.length, journal: journalPath };
}

if (require.main === module) main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result, null, 2)))
  .catch(error => { console.error(error.message); process.exitCode = 1; });

module.exports = { validateManifest, inventory, migrate, activate, rollback, updateMember, main };
