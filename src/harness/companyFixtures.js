// Additional fictional identities keep the original company/candidate fixtures available.
const empresaId = 'company-team';
const members = [
  { sub: 'manager-a', nome: 'Gestora Ana Local', papel: 'GESTOR', empresa_id: empresaId },
  { sub: 'manager-b', nome: 'Gestor Bruno Local', papel: 'GESTOR', empresa_id: empresaId },
  { sub: 'recruiter', nome: 'Recrutador Local', papel: 'RECRUTADOR', empresa_id: empresaId },
  { sub: 'outside-manager', nome: 'Gestor Outra Empresa', papel: 'GESTOR', empresa_id: 'outside-team' },
];

function records() {
  return [
    { pk: `EMPRESA#${empresaId}`, empresa_id: empresaId, nome: 'Empresa Compartilhada Local', situacao: 'ATIVA' },
    { pk: 'EMPRESA#outside-team', empresa_id: 'outside-team', nome: 'Outra Empresa Local', situacao: 'ATIVA' },
    ...members.map(member => ({ ...member, pk: `MEMBRO#${member.sub}`, situacao: 'ATIVO' })),
  ];
}

module.exports = { records, members, empresaId };
