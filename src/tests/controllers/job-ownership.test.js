const mockJobs = { create: jest.fn(), update: jest.fn(), findById: jest.fn() };
jest.mock('../../aws_services/dynamoClient', () => ({ documentClient: { send: jest.fn(async () => ({})) } }));

jest.mock('../../services/entityServiceFactory', () => ({
  createEntityService: () => mockJobs,
}));

const { createJob, updateJob } = require('../../controllers/jobController');

function response() {
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
}

beforeEach(() => jest.clearAllMocks());

test('records the verified company identity and ignores a forged owner', async () => {
  mockJobs.create.mockImplementation(async (payload) => payload);
  const res = response();
  await createJob({ body: { guid_id: 'job-1', owner_sub: 'attacker' }, auth: { sub: 'company-1' } }, res, jest.fn());
  expect(mockJobs.create).toHaveBeenCalledWith({ guid_id: 'job-1', owner_sub: 'company-1', status: 'Aberto', ciclo_atual: 1, papeis_responsaveis: ['gestor'] }, expect.objectContaining({ access: expect.objectContaining({ modo: 'LEGADO' }) }));
  expect(res.status).toHaveBeenCalledWith(201);
});

test('rejects a company context without an identity', async () => {
  const next = jest.fn();
  await createJob({ body: { guid_id: 'job-1' }, auth: {} }, response(), next);
  expect(mockJobs.create).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
});

test('does not permit updating the owner', async () => {
  mockJobs.findById.mockResolvedValue({ guid_id: 'job-1', owner_sub: 'company-1', status: 'Aberto' });
  mockJobs.update.mockResolvedValue({ guid_id: 'job-1' });
  await updateJob({ params: { id: 'job-1' }, auth: { sub: 'company-1' }, body: { titulo: 'New title', owner_sub: 'attacker', papeis_responsaveis: ['gestor', 'recrutador'] } }, response(), jest.fn());
  expect(mockJobs.update).toHaveBeenCalledWith('job-1', { titulo: 'New title' }, expect.objectContaining({ expectedCycle: 1, ownerSub: 'company-1', access: expect.objectContaining({ modo: 'LEGADO' }) }));
});


test.each([[['gestor']], [['gestor', 'recrutador']]])('persists responsible roles %j', async roles => {
  const next = jest.fn();
  await createJob({ body: { guid_id: 'job-roles', papeis_responsaveis: roles }, auth: { sub: 'company-1' } }, response(), next);
  expect(next).not.toHaveBeenCalled();
  expect(mockJobs.create).toHaveBeenCalledWith(expect.objectContaining({ papeis_responsaveis: roles }), expect.any(Object));
});

test.each([null, [], ['recrutador'], ['gestor', 'gestor'], ['gestor', 'unknown'], 'gestor'])('rejects invalid roles %j', async roles => {
  const next = jest.fn();
  await createJob({ body: { guid_id: 'job-roles', papeis_responsaveis: roles }, auth: { sub: 'company-1' } }, response(), next);
  expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
  expect(mockJobs.create).not.toHaveBeenCalled();
});
