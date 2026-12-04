const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const mockSend = jest.fn();
jest.mock('../../aws_services/dynamoClient', () => ({ documentClient: { send: mockSend } }));
const admin = require('../../../scripts/company-membership.cjs');
const manifest = { empresa_id: 'test-company', nome: 'Empresa Teste', operador: 'operator-test',
  membros: [{ sub: 'a', nome: 'Ana', papel: 'GESTOR' }, { sub: 'b', nome: 'Bruno', papel: 'GESTOR' }] };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-admin-'));
const journalPath = path.join(dir, 'journal.json');
beforeEach(() => mockSend.mockReset());
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

test('rejects ambiguous manifests and dry-run inventory performs reads only', async () => {
  expect(() => admin.validateManifest({ ...manifest, membros: [manifest.membros[0], manifest.membros[0]] })).toThrow('duplicados');
  mockSend.mockResolvedValue({ Items: [{ guid_id: 'j', owner_sub: 'a', updatedAt: 'initial' }] });
  expect(await admin.inventory(manifest)).toEqual([{ guid_id: 'j', owner_sub: 'a', updatedAt: 'initial' }]);
  expect(mockSend.mock.calls.every(([command]) => command.constructor.name === 'ScanCommand')).toBe(true);
});

test('rollback keeps tombstones and resuming restores only original members before remigration', async () => {
  const journal = { id: 'operation', phase: 'MIGRATED', manifest, jobs: [{ guid_id: 'j', owner_sub: 'a', updatedAt: 'initial' }] };
  const company = { pk: 'EMPRESA#test-company', situacao: 'MIGRANDO', operacao: 'operation', fase: 'MIGRATED' };
  const job = { guid_id: 'j', owner_sub: 'a', updatedAt: 'initial', empresa_id: 'test-company', gestor_responsavel_sub: 'a' };
  mockSend.mockResolvedValueOnce({ Item: company }).mockResolvedValueOnce({}).mockResolvedValueOnce({ Item: job }).mockResolvedValue({});
  await admin.rollback(journal, journalPath);
  expect(journal.phase).toBe('ROLLED_BACK');
  const rollbackActions = mockSend.mock.calls.filter(([command]) => command.constructor.name === 'TransactWriteCommand');
  expect(rollbackActions.at(-1)[0].input.TransactItems[1].Update.ExpressionAttributeValues[':inactive']).toBe('INATIVO');
  const rolledBack = { ...company, fase: 'ROLLED_BACK' };
  mockSend.mockReset().mockResolvedValueOnce({ Item: rolledBack }).mockResolvedValueOnce({ Item: rolledBack }).mockResolvedValueOnce({})
    .mockResolvedValueOnce({ Items: [{ guid_id: 'j', owner_sub: 'a', updatedAt: 'initial' }] }).mockResolvedValue({});
  await admin.migrate(journal, journalPath);
  expect(journal.phase).toBe('MIGRATED');
  const restore = mockSend.mock.calls[2][0].input.TransactItems;
  expect(restore[0].Update.ExpressionAttributeValues).toMatchObject({ ':op': 'operation', ':previous': 'ROLLED_BACK', ':next': 'MIGRATING' });
  expect(restore[1].Update.ConditionExpression).toContain('operacao = :op');
  expect(restore[1].Update.ExpressionAttributeValues).toMatchObject({ ':role': 'GESTOR', ':active': 'ATIVO' });
  expect(mockSend.mock.calls[4][0].input.TransactItems[1].Update.UpdateExpression).toContain('SET empresa_id');
  const members = manifest.membros.map(member => ({ ...member, pk: `MEMBRO#${member.sub}`, empresa_id: manifest.empresa_id, situacao: 'ATIVO', operacao: journal.id }));
  mockSend.mockReset().mockResolvedValueOnce({ Item: company })
    .mockResolvedValueOnce({ Items: [{ guid_id: 'j' }] })
    .mockResolvedValueOnce({ Responses: { Vagas: [{ ...job, entityType: 'job' }] } })
    .mockResolvedValueOnce({ Items: members })
    .mockResolvedValueOnce({ Items: members.map(member => ({ pk: member.pk })) })
    .mockResolvedValueOnce({ Responses: { EmpresasOperacionais: members } })
    .mockResolvedValueOnce({});
  await admin.activate(journal, journalPath);
  expect(journal.phase).toBe('ACTIVE');
  expect(mockSend.mock.calls.at(-1)[0].input.ConditionExpression).toContain('fase = :ready');
});

test('a changed membership operation blocks rollback recovery before any vacancy write', async () => {
  const journal = { id: 'old-operation', phase: 'ROLLED_BACK', manifest, jobs: [] };
  mockSend.mockResolvedValueOnce({ Item: { situacao: 'MIGRANDO', operacao: journal.id, fase: 'ROLLED_BACK' } })
    .mockResolvedValueOnce({ Item: { situacao: 'MIGRANDO', operacao: journal.id, fase: 'ROLLED_BACK' } })
    .mockRejectedValueOnce(Object.assign(new Error('condition failed'), { name: 'TransactionCanceledException' }));
  await expect(admin.migrate(journal, journalPath)).rejects.toThrow('condition failed');
  expect(mockSend).toHaveBeenCalledTimes(3);
});

test('activation waits for a complete matching index inventory', async () => {
  const journal = { id: 'operation', phase: 'MIGRATED', manifest, jobs: [{ guid_id: 'j', owner_sub: 'a' }] };
  mockSend.mockResolvedValueOnce({ Item: { pk: 'EMPRESA#test-company', situacao: 'MIGRANDO', operacao: 'operation', fase: 'MIGRATED' } })
    .mockResolvedValueOnce({ Items: [] });
  await expect(admin.activate(journal, journalPath)).rejects.toThrow('Indice ainda diverge');
  expect(mockSend.mock.calls.some(([command]) => command.constructor.name === 'UpdateCommand')).toBe(false);
});

test('deactivating the last manager is rejected before acquiring a write lock', async () => {
  mockSend.mockResolvedValueOnce({ Item: { situacao: 'ATIVA' } })
    .mockResolvedValueOnce({ Item: { empresa_id: manifest.empresa_id, sub: 'a', papel: 'GESTOR', situacao: 'ATIVO' } })
    .mockResolvedValueOnce({ Items: [{ sub: 'a', papel: 'GESTOR', situacao: 'ATIVO' }] });
  await expect(admin.updateMember({ empresa_id: manifest.empresa_id, sub: 'a', nome: 'Ana', papel: 'GESTOR', situacao: 'INATIVO', operador: 'test' }, true, journalPath))
    .rejects.toThrow('pelo menos um gestor');
  expect(mockSend.mock.calls.every(([command]) => ['GetCommand', 'ScanCommand'].includes(command.constructor.name))).toBe(true);
});

test('final inventory includes a creation completed before the cutover', async () => {
  const journal = { id: 'operation', phase: 'PREPARED', manifest, jobs: [] };
  const company = { pk: 'EMPRESA#test-company', situacao: 'MIGRANDO', operacao: 'operation', fase: 'MIGRATING' };
  mockSend.mockResolvedValueOnce({ Item: company }).mockResolvedValueOnce({ Item: company })
    .mockResolvedValueOnce({ Items: [{ guid_id: 'new-before-lock', owner_sub: 'a', updatedAt: 'final' }] }).mockResolvedValue({});
  await admin.migrate(journal, journalPath);
  expect(journal.previewJobs).toEqual([]);
  expect(journal.jobs).toEqual([{ guid_id: 'new-before-lock', owner_sub: 'a', updatedAt: 'final' }]);
  expect(journal.inventoryLocked).toBe(true);
  expect(journal.phase).toBe('MIGRATED');
});

test('rollback claims a remote phase before vacancy mutations and activation refuses that phase', async () => {
  const journal = { id: 'operation', phase: 'MIGRATED', manifest, jobs: [] };
  const company = { pk: 'EMPRESA#test-company', situacao: 'MIGRANDO', operacao: 'operation', fase: 'MIGRATED' };
  mockSend.mockResolvedValueOnce({ Item: company })
    .mockRejectedValueOnce(Object.assign(new Error('activation won race'), { name: 'ConditionalCheckFailedException' }));
  await expect(admin.rollback(journal, journalPath)).rejects.toThrow('activation won race');
  expect(mockSend).toHaveBeenCalledTimes(2);
  expect(mockSend.mock.calls[1][0].input.ExpressionAttributeValues).toMatchObject({ ':previous': 'MIGRATED', ':next': 'ROLLING_BACK' });
  mockSend.mockReset().mockResolvedValueOnce({ Item: { ...company, fase: 'ROLLING_BACK' } });
  await expect(admin.activate(journal, journalPath)).rejects.toThrow('migrate antes');
  expect(mockSend).toHaveBeenCalledTimes(1);
});

test('manager removal requires a replacement before acquiring a lock even with zero vacancies', async () => {
  mockSend.mockResolvedValueOnce({ Item: { situacao: 'ATIVA' } })
    .mockResolvedValueOnce({ Item: { empresa_id: manifest.empresa_id, sub: 'a', papel: 'GESTOR', situacao: 'ATIVO' } })
    .mockResolvedValueOnce({ Items: [{ sub: 'b', papel: 'GESTOR', situacao: 'ATIVO' }] })
    .mockResolvedValueOnce({ Items: [] });
  await expect(admin.updateMember({ empresa_id: manifest.empresa_id, sub: 'a', nome: 'Ana', papel: 'RECRUTADOR', situacao: 'ATIVO', operador: 'test' }, true, path.join(dir, 'no-target.json')))
    .rejects.toThrow('outro gestor ativo');
  expect(mockSend.mock.calls.every(([command]) => ['GetCommand', 'ScanCommand'].includes(command.constructor.name))).toBe(true);
});

test('new members with personal vacancies are rejected after reservation and original access is restored', async () => {
  const memberInput = { empresa_id: manifest.empresa_id, sub: 'new', nome: 'New', papel: 'GESTOR', situacao: 'ATIVO', operador: 'test' };
  mockSend.mockResolvedValueOnce({ Item: { situacao: 'ATIVA', updatedAt: 'before' } }).mockResolvedValueOnce({})
    .mockResolvedValueOnce({ Items: [] }).mockResolvedValueOnce({ Items: [] })
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ Items: [{ guid_id: 'personal', owner_sub: 'new' }] }).mockResolvedValueOnce({});
  await expect(admin.updateMember(memberInput, true, path.join(dir, 'new-member.json'))).rejects.toThrow('possui vagas legadas');
  const reserve = mockSend.mock.calls[4][0].input.TransactItems;
  expect(reserve[1].Put.Item).toMatchObject({ pk: 'MEMBRO#new', situacao: 'INATIVO' });
  const cleanup = mockSend.mock.calls[6][0].input.TransactItems;
  expect(cleanup[0].Update.ExpressionAttributeValues[':active']).toBe('ATIVA');
  expect(cleanup[1].Delete.ConditionExpression).toContain('operacao = :op');
});

test('member rejection resumes after remote cleanup and before the journal was saved', async () => {
  const input = { empresa_id: manifest.empresa_id, sub: 'new', nome: 'New', papel: 'GESTOR', situacao: 'ATIVO', operador: 'test' };
  const filename = path.join(dir, 'rejection-recovery.json');
  fs.writeFileSync(filename, JSON.stringify({ id: 'rejected-operation', phase: 'PREPARED', input, company: { updatedAt: 'old' } }));
  mockSend.mockResolvedValueOnce({ Item: { situacao: 'ATIVA', operacao: 'rejected-operation', fase: 'MEMBER_REJECTED' } })
    .mockResolvedValueOnce({}).mockResolvedValueOnce({ Items: [] }).mockResolvedValueOnce({ Items: [] });
  await expect(admin.updateMember(input, true, filename)).rejects.toThrow('Inclusao rejeitada');
  expect(JSON.parse(fs.readFileSync(filename, 'utf8')).phase).toBe('REJECTED');
  expect(mockSend.mock.calls.every(([command]) => ['GetCommand', 'ScanCommand'].includes(command.constructor.name))).toBe(true);
});
