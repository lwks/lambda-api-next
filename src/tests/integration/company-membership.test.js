const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
jest.mock('../../auth/accessTokenVerifier', () => ({ verifyAccessToken: jest.fn(async sub => ({ sub, accountType: sub === 'candidate' ? 'CANDIDATE' : 'COMPANY' })) }));
const original = { ...process.env };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-membership-'));
process.env.HARNESS_MODE = 'local';
process.env.HARNESS_DATA_DIR = dir;
process.env.SUPABASE_URL = 'http://localhost:54329';
jest.mock('../../services/emailService', () => ({ sendEmail: jest.fn(async () => ({ status: 'accepted', messageId: 'synthetic-id' })) }));
const { sendEmail } = require('../../services/emailService');
const app = require('../../app');
const store = require('../../harness/store');
const { initializeCv } = require('../../harness/cvStorage');
const auth = sub => ({ Authorization: `Bearer ${sub}` });
const jobId = 'shared-job';

beforeEach(() => {
  const db = store.seed();
  db.job.push({ ...db.job[0], guid_id: jobId, id: jobId, empresa_id: 'company-team', owner_sub: 'manager-a', gestor_responsavel_sub: 'manager-b' });
  db.candidate[0].guid_vaga = jobId;
  store.save(db);
  initializeCv();
});
afterAll(() => { process.env = original; fs.rmSync(dir, { recursive: true, force: true }); });

const assignments = { gestor_responsavel_sub: 'manager-b', recrutador_responsavel_sub: 'recruiter', versao_responsaveis: 0 };
test('exposes role-specific access and eligible responsible identities', async () => {
  const context = (await request(app).get('/api/empresa/contexto').set(auth('manager-a'))).body.data;
  expect(context.gestores.map(row => row.sub).sort()).toEqual(['manager-a', 'manager-b']);
  expect(context.recrutadores).toEqual([{ sub: 'recruiter', nome: 'Recrutador Local' }, { sub: 'recruiter-b', nome: 'Recrutadora Beatriz Local' }]);
  const recruiter = (await request(app).get('/api/empresa/contexto').set(auth('recruiter'))).body.data;
  expect(recruiter.permissoes).toMatchObject({ acessarVagas: true, criarVagas: false });
});
test('creation requires both eligible identities, strips forged ownership, and protects public data', async () => {
  expect((await request(app).post('/api/jobs').set(auth('manager-a')).send({ guid_id: 'missing' })).status).toBe(400);
  const created = await request(app).post('/api/jobs').set(auth('manager-a')).send({ guid_id: 'new-shared', ...assignments, owner_sub: 'forged', empresa_id: 'forged' });
  expect(created.status).toBe(201);
  expect(created.body.data).toMatchObject({ owner_sub: 'manager-a', empresa_id: 'company-team', ...assignments });
  const visible = (await request(app).get('/api/jobs/new-shared')).body.data;
  for (const field of ['gestor_responsavel_sub','recrutador_responsavel_sub','versao_responsaveis','empresa_id','owner_sub','permissoes']) expect(visible).not.toHaveProperty(field);
  expect((await request(app).post('/api/jobs').set(auth('recruiter')).send({ guid_id: 'forbidden', ...assignments })).status).toBe(403);
});
test('peer managers consult candidates and CVs but cannot mutate or send', async () => {
  const detail = await request(app).get(`/api/jobs/mine/${jobId}`).set(auth('manager-a'));
  expect(detail.body.data.permissoes).toMatchObject({ editar: false, operarPipeline: false, enviarEmail: false });
  expect((await request(app).get(`/api/candidates/${store.CANDIDATE_ID}/cv-download`).set(auth('manager-a'))).status).toBe(200);
  expect((await request(app).put(`/api/jobs/${jobId}`).set(auth('manager-a')).send({ titulo: 'forged', ...assignments })).status).toBe(403);
  expect((await request(app).post(`/api/jobs/${jobId}/close`).set(auth('manager-a')).send({ ciclo: 1 })).status).toBe(403);
  expect((await request(app).put(`/api/candidates/${store.CANDIDATE_ID}`).set(auth('manager-a')).send({ anotacoes: 'forged', versao_anotacao: 0 })).status).toBe(403);
  expect((await request(app).post(`/api/jobs/${jobId}/notifications`).set(auth('manager-a')).send({ candidateId: store.CANDIDATE_ID, ciclo: 1, subject: 'Teste', text: 'Mensagem' })).status).toBe(403);
});
test.each(['outside-manager', 'company', 'candidate', 'recruiter'])('unassigned identity %s cannot access private vacancy or candidates', async sub => {
  for (const endpoint of [`/api/jobs/mine/${jobId}`, `/api/candidates/${store.CANDIDATE_ID}`, `/api/candidates/${store.CANDIDATE_ID}/cv-download`, `/api/candidates/by-job-guids?guid_vaga=${jobId}`]) expect((await request(app).get(endpoint).set(auth(sub))).status).toBe(403);
});
test('assigned recruiter reads and operates only assigned vacancies', async () => {
  const db = store.read(); db.job.find(job => job.guid_id === jobId).recrutador_responsavel_sub = 'recruiter'; store.save(db);
  expect((await request(app).get('/api/jobs/mine').set(auth('recruiter'))).body.data.items.map(job => job.guid_id)).toEqual([jobId]);
  expect((await request(app).put(`/api/candidates/${store.CANDIDATE_ID}`).set(auth('recruiter')).send({ anotacoes: 'Nota', versao_anotacao: 0 })).status).toBe(200);
  expect((await request(app).put(`/api/jobs/${jobId}`).set(auth('recruiter')).send({ ...assignments, titulo: 'Editada pelo Recruiter' })).status).toBe(200);
  expect((await request(app).get(`/api/candidates/${store.CANDIDATE_ID}/cv-download`).set(auth('recruiter'))).status).toBe(200);
});
test('legacy vacancy requires recruiter on next edit and transfer creates immutable history', async () => {
  expect((await request(app).put(`/api/jobs/${jobId}`).set(auth('manager-b')).send({ titulo: 'incomplete', versao_responsaveis: 0 })).status).toBe(400);
  const changed = await request(app).put(`/api/jobs/${jobId}`).set(auth('manager-b')).send({ ...assignments, gestor_responsavel_sub: 'manager-a', titulo: 'Reatribuída' });
  expect(changed.status).toBe(200);
  expect(changed.body.data).toMatchObject({ titulo: 'Reatribuída', versao_responsaveis: 1, permissoes: { editar: false } });
  expect((await request(app).post(`/api/jobs/${jobId}/close`).set(auth('manager-b')).send({ ciclo: 1 })).status).toBe(403);
  const history = await request(app).get(`/api/jobs/${jobId}/responsaveis/historico`).set(auth('manager-a'));
  expect(history.body.data.items).toHaveLength(1);
  expect(history.body.data.items[0]).toMatchObject({ autor_sub: 'manager-b', anterior: { hiringManager: { sub: 'manager-b' } }, novo: { hiringManager: { sub: 'manager-a' }, recruiter: { sub: 'recruiter' } } });
  expect((await request(app).patch(`/api/jobs/${jobId}/responsavel`).set(auth('manager-a')).send(assignments)).status).toBe(409);
  expect(store.read().operational.filter(row => row.entityType === 'job-assignment')).toHaveLength(1);
});
test('closed vacancies must be reopened before changing assignments', async () => {
  expect((await request(app).post(`/api/jobs/${jobId}/close`).set(auth('manager-b')).send({ ciclo: 1 })).status).toBe(200);
  expect((await request(app).patch(`/api/jobs/${jobId}/responsavel`).set(auth('manager-b')).send(assignments)).status).toBe(409);
  expect((await request(app).post(`/api/jobs/${jobId}/reopen`).set(auth('manager-b')).send({ ciclo: 1 })).status).toBe(200);
  expect((await request(app).patch(`/api/jobs/${jobId}/responsavel`).set(auth('manager-b')).send(assignments)).status).toBe(200);
});
test.each(['absent','outside-manager','manager-a'])('rejects ineligible recruiter %s without changing job/history', async target => {
  expect((await request(app).patch(`/api/jobs/${jobId}/responsavel`).set(auth('manager-b')).send({ ...assignments, recrutador_responsavel_sub: target })).status).toBe(400);
  expect(store.read().job.find(row => row.guid_id === jobId).versao_responsaveis).toBeUndefined();
});
test('notifications remain individual after closure, including final stages and only current cycle', async () => {
  sendEmail.mockClear();
  const db = store.read(); db.job.find(job => job.guid_id === jobId).recrutador_responsavel_sub = 'recruiter';
  const base = db.candidate[0]; db.candidate = ['novo','contratado','rejeitado'].map((status, index) => ({ ...base, guid_id: `c${index}`, id: `c${index}`, contato: `synthetic${index}@example.com`, status }));
  store.save(db);
  await request(app).post(`/api/jobs/${jobId}/close`).set(auth('manager-b')).send({ ciclo: 1 });
  for (let index = 0; index < 3; index++) expect((await request(app).post(`/api/jobs/${jobId}/notifications`).set(auth('recruiter')).send({ candidateId: `c${index}`, ciclo: 1, subject: 'Encerramento', text: 'Obrigado' })).status).toBe(202);
  expect(sendEmail).toHaveBeenCalledTimes(3);
  sendEmail.mock.calls.forEach(([message], index) => expect(message).toEqual({ to: `synthetic${index}@example.com`, subject: 'Encerramento', text: 'Obrigado', html: undefined }));
  expect((await request(app).post(`/api/jobs/${jobId}/notifications`).set(auth('recruiter')).send({ candidateId: 'c0', ciclo: 2, subject: 'Teste', text: 'Mensagem' })).status).toBe(409);
});
test('personal legacy accounts retain existing creation and edit behavior', async () => {
  expect((await request(app).post('/api/jobs').set(auth('company')).send({ guid_id: 'legacy-new' })).status).toBe(201);
  expect((await request(app).put('/api/jobs/legacy-new').set(auth('company')).send({ titulo: 'Legado editado' })).status).toBe(200);
});

test.each(['put', 'patch'])('recruiter self replacement via %s commits with minimal confirmation', async method => {
  const db = store.read();
  db.job.find(job => job.guid_id === jobId).recrutador_responsavel_sub = 'recruiter';
  const person = db.operational.find(row => row.pk === 'MEMBRO#recruiter');
  db.operational.push({ ...person, pk: 'MEMBRO#recruiter-next', sub: 'recruiter-next', nome: 'Próximo Recruiter' });
  db.operational.find(row => row.pk === 'EMPRESA#company-team').recruiter_subs.push('recruiter-next');
  store.save(db);
  expect((await request(app).get(`/api/jobs/${jobId}/responsaveis/opcoes`).set(auth('recruiter'))).body.data.recrutadores).toHaveLength(3);
  expect((await request(app).delete(`/api/jobs/${jobId}`).set(auth('recruiter'))).status).toBe(403);
  const endpoint = `/api/jobs/${jobId}` + (method === 'patch' ? '/responsavel' : '');
  const result = await request(app)[method](endpoint).set(auth('recruiter')).send({ ...assignments, recrutador_responsavel_sub: 'recruiter-next' });
  expect(result.status).toBe(200);
  expect(result.body.data).toEqual({ saved: true, accessLost: true });
  expect((await request(app).get(`/api/jobs/mine/${jobId}`).set(auth('recruiter'))).status).toBe(403);
  expect((await request(app).get(`/api/jobs/${jobId}/responsaveis/opcoes`).set(auth('recruiter'))).status).toBe(403);
  const current = (await request(app).get(`/api/jobs/mine/${jobId}`).set(auth('manager-a'))).body.data;
  expect(current.recrutador_responsavel_nome).toBe('Próximo Recruiter');
  expect(current.owner_sub).toBe('manager-a');
  expect(store.read().operational.filter(row => row.entityType === 'job-assignment')).toHaveLength(1);
});

test('assigned recruiter closes and reopens; missing display name stays null', async () => {
  const db = store.read();
  db.job.find(job => job.guid_id === jobId).recrutador_responsavel_sub = 'recruiter';
  db.operational.find(row => row.pk === 'MEMBRO#recruiter').nome = ' ';
  store.save(db);
  const detail = await request(app).get(`/api/jobs/mine/${jobId}`).set(auth('manager-a'));
  expect(detail.body.data.recrutador_responsavel_nome).toBeNull();
  expect((await request(app).post(`/api/jobs/${jobId}/close`).set(auth('recruiter')).send({ ciclo: 1 })).status).toBe(200);
  expect((await request(app).post(`/api/jobs/${jobId}/reopen`).set(auth('recruiter')).send({ ciclo: 1 })).status).toBe(200);
});

test('concurrent HM and Recruiter changes share one version and one atomic audit event', async () => {
  const db = store.read();
  db.job.find(row => row.guid_id === jobId).recrutador_responsavel_sub = 'recruiter';
  store.save(db);
  const responses = await Promise.all([
    request(app).patch(`/api/jobs/${jobId}/responsavel`).set(auth('manager-b')).send({ ...assignments, recrutador_responsavel_sub: 'recruiter-b' }),
    request(app).patch(`/api/jobs/${jobId}/responsavel`).set(auth('recruiter')).send({ ...assignments, gestor_responsavel_sub: 'manager-a' }),
  ]);
  expect(responses.filter(response => response.status === 200)).toHaveLength(1);
  expect([403, 409]).toContain(responses.find(response => response.status !== 200).status);
  const final = store.read();
  const current = final.job.find(row => row.guid_id === jobId);
  const events = final.operational.filter(row => row.entityType === 'job-assignment');
  expect(current.versao_responsaveis).toBe(1);
  expect(events).toHaveLength(1);
  expect(events[0].novo.recruiter.sub).toBe(current.recrutador_responsavel_sub);
  expect(events[0].novo.hiringManager.sub).toBe(current.gestor_responsavel_sub);
});

test('membership revoked before local commit rejects with 403 and writes no audit', async () => {
  const accessService = require('../../services/companyAccessService');
  const assignmentsService = require('../../services/jobAssignmentService');
  const db = store.read();
  const job = db.job.find(row => row.guid_id === jobId);
  job.recrutador_responsavel_sub = 'recruiter';
  store.save(db);
  const access = await accessService.context('recruiter');
  db.operational.find(row => row.pk === 'MEMBRO#recruiter').situacao = 'INATIVO';
  store.save(db);
  await expect(assignmentsService.save(access, job, { ...assignments, recrutador_responsavel_sub: 'recruiter-b' })).rejects.toMatchObject({ statusCode: 403 });
  const final = store.read();
  expect(final.job.find(row => row.guid_id === jobId).recrutador_responsavel_sub).toBe('recruiter');
  expect(final.operational.filter(row => row.entityType === 'job-assignment')).toHaveLength(0);
});
