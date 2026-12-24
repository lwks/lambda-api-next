jest.mock('../../aws_services/dynamoClient', () => ({ documentClient: { send: jest.fn() } }));

const { Buffer } = require('node:buffer');
const {
  createCompanyMcpService, projectCandidate, encodeCursor, decodeCursor, CompanyMcpError, STAGES, JOB_UNAVAILABLE,
} = require('../../services/companyMcpService');
const companyAccess = require('../../services/companyAccessService');
const { AccountTypeError } = require('../../auth/supabaseAccountType');
const { ValidationError, NotFoundError, ForbiddenError } = require('../../utils/errors');

const SUB = 'a1111111-1111-4111-8111-111111111111';
const JOB = '10000000-0000-4000-8000-00000000000a';
const gestor = { sub: SUB, modo: 'EMPRESA', empresa: { situacao: 'ATIVA' }, member: { empresa_id: 'a', papel: 'GESTOR' } };
const job = (guid, fields) => ({ guid_id: guid, entityType: 'job', empresa_id: 'a', titulo: `Vaga ${guid}`, status: 'Aberto', ...fields });
const app = (guid, fields) => ({ guid_id: guid, entityType: 'candidate', guid_vaga: JOB, status: 'Novo', ciclo: 1, ...fields });

function setup({ jobs = [], applications = [], context = async () => gestor, account = async () => true } = {}) {
  const store = {
    findById: jest.fn(async id => {
      const found = jobs.find(item => item.guid_id === id);
      if (!found) throw new NotFoundError('job not found');
      return found;
    }),
  };
  const candidates = { listByFieldValues: jest.fn(async ({ values }) => applications.filter(item => values.includes(item.guid_vaga))) };
  const access = { ...companyAccess, context: jest.fn(context), listJobs: jest.fn(async () => jobs) };
  const accountType = { requireCompany: jest.fn(account) };
  return { service: createCompanyMcpService({ access, jobs: store, candidates, accountType }), store, candidates, access, accountType };
}

describe('cursor', () => {
  const filters = { status: 'abertas' };
  const item = { guid_id: 'g1', createdAt: '2026-01-01T00:00:00.000Z' };

  test('codifica ferramenta, filtros, data e guid em base64url', () => {
    const cursor = encodeCursor('listar_minhas_vagas', filters, item);
    expect(JSON.parse(Buffer.from(cursor, 'base64url').toString())).toEqual({
      v: 1, t: 'listar_minhas_vagas', f: filters, a: item.createdAt, g: 'g1',
    });
    expect(decodeCursor(cursor, 'listar_minhas_vagas', filters)).toEqual({ createdAt: item.createdAt, guid: 'g1' });
  });

  test.each([
    ['outra ferramenta', c => c, 'candidatos_da_vaga', filters],
    ['filtros trocados', c => c, 'listar_minhas_vagas', { status: 'todas' }],
    ['adulterado', c => `${c.slice(0, -2)}!!`, 'listar_minhas_vagas', filters],
    ['JSON inválido', () => Buffer.from('{x').toString('base64url'), 'listar_minhas_vagas', filters],
    ['versão diferente', () => Buffer.from(JSON.stringify({ v: 2, t: 'listar_minhas_vagas', f: filters, a: '', g: 'g' }))
      .toString('base64url'), 'listar_minhas_vagas', filters],
    ['sem guid', () => Buffer.from(JSON.stringify({ v: 1, t: 'listar_minhas_vagas', f: filters, a: '' }))
      .toString('base64url'), 'listar_minhas_vagas', filters],
    ['grande demais', () => 'a'.repeat(513), 'listar_minhas_vagas', filters],
  ])('recusa cursor %s', (_label, change, tool, expected) => {
    const cursor = change(encodeCursor('listar_minhas_vagas', filters, item));
    expect(() => decodeCursor(cursor, tool, expected)).toThrow(ValidationError);
  });

  test('pagina por data decrescente com guid como desempate e valida o limite', async () => {
    const jobs = [
      job('b', { createdAt: '2026-01-02' }), job('a', { createdAt: '2026-01-02' }),
      job('c', { createdAt: '2026-01-03' }), job('d'),
    ];
    const { service } = setup({ jobs });
    const first = await service.listMyJobs(SUB, { limite: 2 });
    expect(first.vagas.map(item => item.id)).toEqual(['c', 'b']);
    const second = await service.listMyJobs(SUB, { limite: 2, cursor: first.proximo_cursor });
    expect(second.vagas.map(item => item.id)).toEqual(['a', 'd']);
    expect(second.proximo_cursor).toBeUndefined();
    await expect(service.listMyJobs(SUB, { status: 'todas', cursor: first.proximo_cursor })).rejects.toThrow(ValidationError);
    await expect(service.listMyJobs(SUB, { limite: 51 })).rejects.toThrow(ValidationError);
    await expect(service.listMyJobs(SUB, { limite: 0 })).rejects.toThrow(ValidationError);
    expect((await service.listMyJobs(SUB, {})).vagas).toHaveLength(4);
  });
});

test('projeta somente os campos permitidos e trunca textos', () => {
  const record = app('c1', {
    nome: ' Maria ', contato: 'maria@example.test', contatoCel: '11999990000', cidade: 'Campinas', estado: 'SP',
    senioridade: 'Pleno', pretensaoSalarial: 'R$ 8.000', mensagemEmpresa: 'm'.repeat(1200), createdAt: '2026-03-01',
    status: 'proposta', documento: '12345678909', dataNascimento: '1990-01-01', endereco: 'Rua X', salarioAtual: '9000',
    anotacoes: 'interna', cv: { key: 'cvs/x/profile/y.pdf' }, candidate_sub: SUB, localResidencia: '01001000',
  });
  const projected = projectCandidate(record);
  expect(Object.keys(projected).sort()).toEqual(['cidade', 'data_candidatura', 'email', 'etapa', 'id_candidatura',
    'mensagem_empresa', 'nome', 'pretensao_salarial', 'senioridade', 'telefone', 'uf']);
  expect(projected).toMatchObject({ nome: 'Maria', etapa: 'Proposta', email: 'maria@example.test' });
  expect(projected.mensagem_empresa).toHaveLength(1000);
  expect(Object.keys(projectCandidate(app('c2', { nome: '  ' }))).sort()).toEqual(['etapa', 'id_candidatura']);
});

test('resume as seis etapas na ordem do funil, com zeros e só o ciclo atual', async () => {
  const { service } = setup({
    jobs: [job(JOB, { ciclo_atual: 3 })],
    applications: [
      app('1', { ciclo: 3, status: 'entrevista-tecnica' }), app('2', { ciclo: 3, status: 'contratado' }),
      app('3', { ciclo: 2, status: 'proposta' }), app('4', { status: 'Novo' }),
    ],
  });
  const result = await service.pipelineSummary(SUB, { vaga: JOB });
  expect(STAGES).toEqual(['Novos', 'Entrevista RH', 'Entrevista Técnica', 'Proposta', 'Contratado', 'Rejeitado']);
  expect(result).toEqual({
    vaga: { id: JOB, titulo: `Vaga ${JOB}`, status: 'aberta', ciclo: 3 },
    etapas: STAGES.map(etapa => ({ etapa, total: ['Entrevista Técnica', 'Contratado'].includes(etapa) ? 1 : 0 })),
    total: 2,
  });
  const empty = setup({ jobs: [job(JOB)] });
  expect((await empty.service.pipelineSummary(SUB, { vaga: JOB })).etapas.every(item => item.total === 0)).toBe(true);
});

test('vaga encerrada usa o último ciclo e o status filtra as vagas', async () => {
  const jobs = [job('open'), job('closed', { status: 'Encerrada', ciclo_atual: 2 })];
  const applications = [app('x', { guid_vaga: 'closed', ciclo: 2 }), app('y', { guid_vaga: 'closed', ciclo: 1 })];
  const { service } = setup({ jobs, applications });
  expect((await service.listMyJobs(SUB, {})).vagas.map(item => item.id)).toEqual(['open']);
  const closed = (await service.listMyJobs(SUB, { status: 'encerradas' })).vagas;
  expect(closed).toEqual([expect.objectContaining({ id: 'closed', status: 'encerrada', ciclo: 2, candidaturas: 1 })]);
  expect((await service.listMyJobs(SUB, { status: 'todas' })).vagas).toHaveLength(2);
  await expect(service.listMyJobs(SUB, { status: 'rascunho' })).rejects.toThrow(ValidationError);
});

test('candidatos filtram etapa e ciclo atual', async () => {
  const { service } = setup({
    jobs: [job(JOB, { ciclo_atual: 2 })],
    applications: [app('1', { ciclo: 2, status: 'Novo', nome: 'A' }), app('2', { ciclo: 2, status: 'rejeitado', nome: 'B' }),
      app('3', { ciclo: 1, status: 'Novo', nome: 'C' })],
  });
  expect((await service.jobCandidates(SUB, { vaga: JOB })).candidatos.map(item => item.nome).sort()).toEqual(['A', 'B']);
  expect((await service.jobCandidates(SUB, { vaga: JOB, etapa: 'Novos' })).candidatos.map(item => item.nome)).toEqual(['A']);
  await expect(service.jobCandidates(SUB, { vaga: JOB, etapa: 'Outra' })).rejects.toThrow(ValidationError);
});

test('vaga inexistente, alheia, de outro tipo ou ID inválido têm a mesma mensagem', async () => {
  const { service, store } = setup({ jobs: [job('other', {}), job(JOB, { empresa_id: 'b' }),
    { guid_id: '20000000-0000-4000-8000-00000000000a', entityType: 'job-cycle' }] });
  for (const vaga of [JOB, '30000000-0000-4000-8000-00000000000a', '20000000-0000-4000-8000-00000000000a', 'x', undefined]) {
    await expect(service.pipelineSummary(SUB, { vaga })).rejects.toEqual(new CompanyMcpError(JOB_UNAVAILABLE));
  }
  expect(store.findById).toHaveBeenCalledTimes(3);
});

test('confere conta e vínculo antes de cada consulta e falha fechado', async () => {
  const denied = setup({ account: async () => { throw new AccountTypeError('denied'); } });
  await expect(denied.service.listMyJobs(SUB, {})).rejects.toThrow(CompanyMcpError);
  expect(denied.access.context).not.toHaveBeenCalled();
  const unavailable = setup({ account: async () => { throw new AccountTypeError('unavailable'); } });
  await expect(unavailable.service.listMyJobs(SUB, {})).rejects.toMatchObject({ name: 'AccountTypeUnavailable' });
  const inactive = setup({ context: async () => { throw new ForbiddenError('Vinculo empresarial inativo.'); } });
  await expect(inactive.service.listMyJobs(SUB, {})).rejects.toThrow('Vínculo empresarial inativo ou indisponível.');
  const company = setup({ context: async () => { throw Object.assign(new Error('x'), { statusCode: 503 }); } });
  await expect(company.service.listMyJobs(SUB, {})).rejects.toThrow('Empresa temporariamente indisponível.');
  const missing = setup();
  await expect(missing.service.listMyJobs(undefined, {})).rejects.toThrow(CompanyMcpError);
  expect(missing.accountType.requireCompany).not.toHaveBeenCalled();
});

test('sem limite, devolve 25 itens e o cursor leva ao restante sem repetir', async () => {
  const date = index => `2026-01-${String(1 + (index % 28)).padStart(2, '0')}T00:00:00.000Z`;
  const jobs = Array.from({ length: 30 }, (_, index) => job(`job-${String(index).padStart(2, '0')}`, { createdAt: date(index) }));
  const applications = Array.from({ length: 31 }, (_, index) => app(`app-${String(index).padStart(2, '0')}`,
    { nome: `Pessoa ${index}`, createdAt: date(index) }));
  const { service } = setup({ jobs: [...jobs, job(JOB)], applications });

  const firstJobs = await service.listMyJobs(SUB, {});
  expect(firstJobs.vagas).toHaveLength(25);
  expect(firstJobs.proximo_cursor).toEqual(expect.any(String));
  const restJobs = await service.listMyJobs(SUB, { cursor: firstJobs.proximo_cursor });
  expect(restJobs.vagas).toHaveLength(6);
  expect(restJobs.proximo_cursor).toBeUndefined();
  const jobIds = [...firstJobs.vagas, ...restJobs.vagas].map(item => item.id);
  expect(new Set(jobIds).size).toBe(31);
  expect(jobIds.sort()).toEqual([...jobs.map(item => item.guid_id), JOB].sort());

  const firstCandidates = await service.jobCandidates(SUB, { vaga: JOB });
  expect(firstCandidates.candidatos).toHaveLength(25);
  expect(firstCandidates.proximo_cursor).toEqual(expect.any(String));
  const restCandidates = await service.jobCandidates(SUB, { vaga: JOB, cursor: firstCandidates.proximo_cursor });
  expect(restCandidates.candidatos).toHaveLength(6);
  expect(restCandidates.proximo_cursor).toBeUndefined();
  const candidateIds = [...firstCandidates.candidatos, ...restCandidates.candidatos].map(item => item.id_candidatura);
  expect(new Set(candidateIds).size).toBe(31);
  expect(candidateIds.sort()).toEqual(applications.map(item => item.guid_id).sort());
});
