const mockSend = jest.fn();
jest.mock('../../aws_services/dynamoClient', () => ({ documentClient: { send: mockSend } }));
const access = require('../../services/companyAccessService');
const { createEntityService } = require('../../services/entityServiceFactory');
const { TABLE_NAMES } = require('../../config/tableNames');
beforeEach(() => mockSend.mockReset());

test('loads current membership and refuses inactive or suspended company', async () => {
  mockSend.mockResolvedValueOnce({ Item: { empresa_id: 'one', situacao: 'INATIVO', papel: 'GESTOR' } }).mockResolvedValueOnce({ Item: { situacao: 'ATIVA' } });
  await expect(access.context('member')).rejects.toMatchObject({ statusCode: 403 });
  mockSend.mockResolvedValueOnce({ Item: { empresa_id: 'one', situacao: 'ATIVO', papel: 'GESTOR' } }).mockResolvedValueOnce({ Item: { situacao: 'MIGRANDO' } });
  await expect(access.context('member')).rejects.toMatchObject({ statusCode: 503 });
  expect(mockSend.mock.calls.every(([command]) => command.input.ConsistentRead)).toBe(true);
});

test('company writes check actor, target, company; legacy writes check absence of membership', () => {
  const checks = access.transactionChecks({ sub: 'a', member: { empresa_id: 'one' } }, { sub: 'b' });
  expect(checks.map(check => check.ConditionCheck.Key.pk)).toEqual(['EMPRESA#one', 'MEMBRO#a', 'MEMBRO#b']);
  expect(access.transactionChecks({ sub: 'a', member: { empresa_id: 'one' } }, { sub: 'a' })).toHaveLength(2);
  expect(access.transactionChecks({ sub: 'legacy' })[0].ConditionCheck.ConditionExpression).toBe('attribute_not_exists(pk)');
});

test('index lookup traverses pages and retries unprocessed base records consistently', async () => {
  mockSend.mockResolvedValueOnce({ Items: [{ guid_id: 'a' }], LastEvaluatedKey: { guid_id: 'a' } })
    .mockResolvedValueOnce({ UnprocessedKeys: { Vagas: { Keys: [{ guid_id: 'a' }], ConsistentRead: true } } })
    .mockResolvedValueOnce({ Responses: { Vagas: [{ guid_id: 'a', empresa_id: 'one', entityType: 'job' }] } })
    .mockResolvedValueOnce({ Items: [{ guid_id: 'b' }] })
    .mockResolvedValueOnce({ Responses: { Vagas: [{ guid_id: 'b', empresa_id: 'two', entityType: 'job' }] } });
  const jobs = await access.listJobs({ sub: 'a', member: { papel: 'GESTOR', empresa_id: 'one' } });
  expect(jobs.map(job => job.guid_id)).toEqual(['a']);
  expect(mockSend.mock.calls.filter(([command]) => command.constructor.name === 'BatchGetCommand').every(([command]) => command.input.RequestItems.Vagas.ConsistentRead)).toBe(true);
});

test('more than 100 vacancy IDs are split into DynamoDB IN batches', async () => {
  mockSend.mockResolvedValue({ Items: [{ guid_id: 'candidate' }] });
  const candidates = createEntityService('candidate', TABLE_NAMES.candidate);
  const result = await candidates.listByFieldValues({ field: 'guid_vaga', values: Array.from({ length: 205 }, (_, i) => `job-${i}`), consistentRead: true });
  expect(mockSend).toHaveBeenCalledTimes(3);
  expect(result).toEqual([{ guid_id: 'candidate' }]);
  for (const [command] of mockSend.mock.calls) expect(Object.keys(command.input.ExpressionAttributeValues).length).toBeLessThanOrEqual(101);
});
