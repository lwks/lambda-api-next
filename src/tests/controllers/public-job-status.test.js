const mockJobs = { list: jest.fn(), findById: jest.fn(), listByFieldValue: jest.fn() };
jest.mock('../../services/entityServiceFactory', () => ({ createEntityService: () => mockJobs }));
const { listJobs, getJob, listCompanyJobs } = require('../../controllers/jobController');
const res = () => { const r = { status: jest.fn(), json: jest.fn() }; r.status.mockReturnValue(r); return r; };
beforeEach(() => { jest.clearAllMocks(); mockJobs.list.mockResolvedValue({ items: [], lastEvaluatedKey: undefined }); });
test.each([[undefined, 'open'], ['open', 'open'], ['closed', 'closed']])('filters public jobs: %s', async (status, expected) => {
  const next = jest.fn();
  await listJobs({ query: { status, limit: '2' } }, res(), next);
  expect(next).not.toHaveBeenCalled();
  expect(mockJobs.list).toHaveBeenCalledWith({ limit: 2, lastKey: undefined, jobStatus: expected });
});
test('rejects unsupported status without querying data', async () => {
  const next = jest.fn(); await listJobs({ query: { status: 'all' } }, res(), next);
  expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
  expect(mockJobs.list).not.toHaveBeenCalled();
});
test('propagates database failures', async () => {
  mockJobs.list.mockRejectedValue(new Error('unavailable'));
  const next = jest.fn(); await listJobs({ query: {} }, res(), next);
  expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'unavailable' }));
});


test.each(['open', 'closed'])('keeps responsible roles private in the %s catalog', async status => {
  mockJobs.list.mockResolvedValue({ items: [{ guid_id: 'job', papeis_responsaveis: ['gestor'], motivo_encerramento: 'private' }] });
  const response = res();
  await listJobs({ query: { status } }, response, jest.fn());
  expect(response.json.mock.calls[0][0].data.items).toEqual([{ guid_id: 'job' }]);
});

test('keeps roles private in public details and available to the owner, preserving legacy absence', async () => {
  const current = { guid_id: 'job', papeis_responsaveis: ['gestor', 'recrutador'] };
  const legacy = { guid_id: 'legacy' };
  mockJobs.findById.mockResolvedValue(current);
  const detail = res();
  await getJob({ params: { id: 'job' } }, detail, jest.fn());
  expect(detail.json.mock.calls[0][0].data).toEqual({ guid_id: 'job' });
  mockJobs.listByFieldValue.mockResolvedValue([current, legacy].map(job => ({ ...job, owner_sub: 'company' })));
  const privateResponse = res();
  await listCompanyJobs({ auth: { sub: 'company' } }, privateResponse, jest.fn());
  expect(mockJobs.listByFieldValue).toHaveBeenCalledWith({ field: 'owner_sub', value: 'company', consistentRead: true });
  expect(privateResponse.json.mock.calls[0][0].data.items).toEqual([current, legacy].map(job => expect.objectContaining(job)));
});
jest.mock('../../aws_services/dynamoClient', () => ({ documentClient: { send: jest.fn(async () => ({})) } }));
