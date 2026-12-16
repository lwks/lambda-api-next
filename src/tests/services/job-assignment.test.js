jest.mock('../../services/companyAccessService', () => ({ assertJob: jest.fn(), context: jest.fn(), responsible: jest.fn(), getRecord: jest.fn(), memberKey: sub => `MEMBRO#${sub}`, write: jest.fn() }));
jest.mock('../../harness/config', () => ({ isLocalHarness: () => false }));
const accessService = require('../../services/companyAccessService');
const assignments = require('../../services/jobAssignmentService');
const { cycleCondition } = require('../../services/jobLifecycleService');
const access = { sub: 'hm', member: { nome: 'Hiring Manager', papel: 'GESTOR', empresa_id: 'company' } };
const job = { guid_id: 'vacancy', entityType: 'job', empresa_id: 'company', owner_sub: 'hm', gestor_responsavel_sub: 'hm', status: 'Aberto', updatedAt: 'previous', versao_responsaveis: 0 };
beforeEach(() => {
  jest.clearAllMocks();
  accessService.responsible.mockImplementation(async (_, sub, papel = 'GESTOR') => ({ sub, papel, nome: sub }));
  accessService.getRecord.mockResolvedValue({ nome: 'Anterior' });
  accessService.write.mockResolvedValue(undefined);
});
test('updates job and immutable audit event in one guarded transaction', async () => {
  const result = await assignments.save(access, job, { gestor_responsavel_sub: 'next-hm', recrutador_responsavel_sub: 'recruiter', versao_responsaveis: 0 }, { titulo: 'Edited' });
  expect(result.versao_responsaveis).toBe(1);
  expect(accessService.write).toHaveBeenCalledTimes(1);
  const actions = accessService.write.mock.calls[0][1];
  expect(actions).toHaveLength(2);
  expect(actions[0].Put.ConditionExpression).toContain('#assignment2 = :assignment2');
  expect(actions[0].Put.ConditionExpression).toContain('#previousUpdated = :previousUpdated');
  expect(actions[1].Put).toMatchObject({ ConditionExpression: 'attribute_not_exists(pk)', Item: { pk: 'ATRIBUICAO#vacancy#1', autor_sub: 'hm', anterior: { hiringManager: { sub: 'hm' } }, novo: { hiringManager: { sub: 'next-hm' } } } });
});
test('rejects stale assignment version before writing anything', async () => {
  await expect(assignments.save(access, job, { versao_responsaveis: 3 })).rejects.toMatchObject({ statusCode: 409 });
  expect(accessService.write).not.toHaveBeenCalled();
});
test('transaction rejection propagates without a separate history write', async () => {
  accessService.write.mockRejectedValue(Object.assign(new Error('Conflict'), { statusCode: 409 }));
  accessService.context.mockRejectedValue(Object.assign(new Error('Conflict'), { statusCode: 409 }));
  await expect(assignments.save(access, job, { recrutador_responsavel_sub: 'recruiter', versao_responsaveis: 0 })).rejects.toMatchObject({ statusCode: 409 });
  expect(accessService.write).toHaveBeenCalledTimes(1);
});
test('candidate/lifecycle guard preserves all observed responsible fields', () => {
  const guard = cycleCondition(job, { access, open: true });
  expect(guard.ExpressionAttributeValues[':assignment0']).toBe('hm');
  expect(guard.ConditionExpression).toContain('attribute_not_exists(#assignment1)');
  expect(guard.ExpressionAttributeValues[':assignment2']).toBe(0);
});
test('history pages are bounded, descending, and validate cursor', async () => {
  accessService.getRecord.mockImplementation(async pk => ({ guid_vaga: 'vacancy', empresa_id: 'company', pk }));
  const page = await assignments.history(access, { ...job, versao_responsaveis: 25 });
  expect(page.items).toHaveLength(20); expect(page.nextCursor).toBe(6);
  expect(page.items[0].pk).toBe('ATRIBUICAO#vacancy#25');
  await expect(assignments.history(access, job, 'bad')).rejects.toMatchObject({ statusCode: 400 });
});
