#!/usr/bin/env node
'use strict';

// Offline preparation only. This module has no writer, network client or apply mode.
const fs = require('node:fs');

function invalid(message) { throw new Error(message); }
function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value.replace(/(?<!\.\d{3})Z$/, '.000Z')) invalid('Data da fotografia ausente ou inválida; use ISO UTC.');
  return new Date(value).toISOString();
}
function unique(rows, key, label) {
  if (!Array.isArray(rows)) invalid(`${label}: lista obrigatória.`);
  const index = new Map();
  for (const row of rows) {
    if (!row || typeof row[key] !== 'string' || !row[key].trim() || index.has(row[key])) invalid(`${label}: identificador ausente ou duplicado.`);
    index.set(row[key], row);
  }
  return index;
}
function plan(snapshot, manifest) {
  if (!snapshot || !manifest || typeof snapshot.company !== 'string' || !snapshot.company.trim()) invalid('Empresa ausente.');
  const observedAt = timestamp(snapshot.observedAtUtc);
  if (manifest.empresa !== snapshot.company) invalid('Empresa do manifesto difere da fotografia.');
  if (timestamp(manifest.dataFotografia) !== observedAt) invalid('Data do manifesto difere da fotografia.');
  const members = unique(snapshot.members, 'sub', 'Membros');
  const vacancies = unique(snapshot.existingVacancies, 'id', 'Vagas');
  const proposals = unique(manifest.propostasPapeis, 'sub', 'Propostas de papéis');
  const decisions = unique(manifest.decisoesVagas, 'vagaId', 'Decisões por vaga');
  const pending = [];
  const add = (codigo, detalhe, vagaId) => pending.push({ codigo, detalhe, ...(vagaId ? { vagaId } : {}) });
  const eligibility = {};
  for (const field of ['hiring_manager_subs', 'recruiter_subs']) {
    const list = snapshot.mutationApplied?.[field];
    if (!Array.isArray(list)) {
      eligibility[field] = null;
      add('ELEGIBILIDADE_SEM_FOTO', `Obter fotografia da lista empresarial ${field}.`);
    } else {
      if (new Set(list).size !== list.length || list.some(sub => !members.has(sub))) invalid('Lista de elegibilidade contém ID duplicado ou desconhecido.');
      eligibility[field] = [...list].sort();
    }
  }
  for (const [sub, proposal] of proposals) {
    if (!members.has(sub)) invalid('Proposta contém membro desconhecido.');
    if (!['GESTOR', 'RECRUTADOR'].includes(proposal.papelProposto)) invalid('Papel proposto inválido.');
  }
  for (const member of members.values()) {
    if (!['GESTOR', 'RECRUTADOR'].includes(member.currentRole)) invalid('Papel observado inválido.');
    if (!proposals.has(member.sub)) add('PAPEL_SEM_PROPOSTA', 'Falta proposta explícita de papel para um membro.');
  }
  for (const [id, decision] of decisions) {
    const job = vacancies.get(id);
    if (!job) invalid('Decisão contém vaga desconhecida.');
    for (const [field, role] of [['hiringManagerProposto', 'GESTOR'], ['recruiterProposto', 'RECRUTADOR']]) {
      const sub = decision[field];
      if (sub === null || sub === undefined) continue;
      const member = members.get(sub);
      if (!member) invalid('Destino contém membro desconhecido.');
      if (member.active !== true || member.authConfirmed !== true || member.authBanned === true || member.authAppAccountType !== 'COMPANY'
        || proposals.get(sub)?.papelProposto !== role) invalid('Destino inelegível para o papel proposto.');
      const allowed = eligibility[role === 'GESTOR' ? 'hiring_manager_subs' : 'recruiter_subs'];
      if (allowed && !allowed.includes(sub)) invalid('Destino inelegível na lista empresarial observada.');
    }
    if (job.status === 'Encerrada' && decision.hiringManagerProposto && decision.hiringManagerProposto !== job.hiringManager
      && decision.tratamentoEncerrada !== 'avaliar_transferencia') invalid('Troca em vaga encerrada exige decisão futura explícita de tratamento.');
    if (decision.tratamentoEncerrada != null && !['manter', 'avaliar_transferencia'].includes(decision.tratamentoEncerrada)) invalid('Tratamento de vaga encerrada inválido.');
  }
  const fields = ['owner_sub', 'updatedAt', 'ciclo', 'versao_responsaveis'];
  for (const job of [...vacancies.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!members.has(job.hiringManager)) invalid('Vaga referencia responsável desconhecido.');
    if (!['Aberto', 'Encerrada'].includes(job.status)) invalid('Estado de vaga inválido.');
    const missing = fields.filter(field => job[field] === undefined || job[field] === null);
    if (missing.length) add('INVENTARIO_INCOMPLETO', `Obter novo inventário com: ${missing.join(', ')}. Não preencher por inferência.`, job.id);
    const decision = decisions.get(job.id);
    if (proposals.get(job.hiringManager)?.papelProposto === 'RECRUTADOR' && !decision?.hiringManagerProposto) {
      add('GESTAO_A_DECIDIR', 'Responsável atual tem proposta de outro papel; decidir o destino desta vaga antes de qualquer mudança de papel.', job.id);
    }
    if (job.status === 'Encerrada') add('VAGA_ENCERRADA', 'Preservar encerrada; tratamento futuro exige revisão própria, sem reabertura automática.', job.id);
    if (!decision?.recruiterProposto) add('RECRUITER_LEGADO', 'Sem atribuição retroativa presumida; manter ausência até decisão futura ou próxima edição autorizada.', job.id);
  }
  add('FOTOGRAFIA_HISTORICA', 'Reconsultar registros e timestamps em etapa futura autorizada; esta fotografia não comprova o estado atual.');
  add('CONFIRMACAO_PAPEIS', 'Obter confirmação humana específica da mudança de papéis e seu momento de aplicação.');
  add('JANELA_PUBLICACAO', 'Definir janela e compatibilidade de versões antes de alterar papéis ou responsáveis.');
  add('IAM_NAO_COMPROVADO', 'Simulação IAM não comprova execução real, condições nem transações na AWS.');
  add('BACKUP_AUDITORIA_ROLLBACK', 'Planejar backup, guardas de concorrência, auditoria atômica e rollback condicionado antes de execução futura.');
  return {
    offline: true, executavel: false, publicationReady: false,
    observado: { empresa: snapshot.company, dataFotografia: observedAt,
      listasElegibilidade: eligibility,
      membros: [...members.values()].sort((a, b) => a.sub.localeCompare(b.sub)),
      vagas: [...vacancies.values()].sort((a, b) => a.id.localeCompare(b.id)),
      iam: { metodo: snapshot.iamValidation?.method || 'não informado', execucaoRealComprovada: false } },
    proposto: { propostasPapeis: [...proposals.values()].sort((a, b) => a.sub.localeCompare(b.sub)), decisoesVagas: [...decisions.values()].sort((a, b) => a.vagaId.localeCompare(b.vagaId)) },
    pendencias: pending,
  };
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index], value = argv[index + 1];
    if (!['--snapshot', '--manifest'].includes(flag) || result[flag] || !value || value.startsWith('--')) invalid('Use somente --snapshot <jsonlocal> --manifest <jsonlocal>; modo apply inexistente.');
    result[flag] = value;
  }
  if (!result['--snapshot'] || !result['--manifest']) invalid('Snapshot e manifesto locais são obrigatórios.');
  for (const file of Object.values(result)) if (/^[a-z][a-z\d+.-]*:\/\//i.test(file) || /^[\\/]{2}/.test(file)) invalid('Somente caminhos de arquivos locais são aceitos.');
  return result;
}
function run(argv, read = fs.readFileSync) {
  const args = parseArgs(argv); // Reject all unsafe/unknown flags before any file read.
  const load = file => JSON.parse(read(file, 'utf8').replace(/^\uFEFF/, ''));
  return plan(load(args['--snapshot']), load(args['--manifest']));
}
if (require.main === module) {
  try { process.stdout.write(`${JSON.stringify(run(process.argv.slice(2)), null, 2)}\n`); }
  catch (error) { process.stderr.write(`${JSON.stringify({ offline: true, executavel: false, publicationReady: false, erro: error.message })}\n`); process.exitCode = 1; }
}
module.exports = { plan, parseArgs, run };
