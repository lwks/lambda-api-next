const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
jest.mock('../../auth/accessTokenVerifier', () => ({ verifyAccessToken: jest.fn(async sub => ({ sub, accountType: 'COMPANY' })) }));
jest.mock('../../aws_services/dynamoClient', () => ({ documentClient: { send: jest.fn(() => { throw new Error('Unexpected AWS call in isolated validation'); }) } }));
jest.mock('../../services/emailService', () => ({ sendEmail: jest.fn(async () => ({ status: 'accepted', messageId: 'fictional-validation-message' })) }));
const original = { ...process.env };
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ats-responsibility-validation-'));
process.env.HARNESS_MODE = 'local';
process.env.HARNESS_DATA_DIR = directory;
process.env.SUPABASE_URL = 'http://localhost:54329';
const app = require('../../app');
const store = require('../../harness/store');
const { initializeCv } = require('../../harness/cvStorage');
const { documentClient } = require('../../aws_services/dynamoClient');
const { sendEmail } = require('../../services/emailService');
const id = 'assignment-validation-vacancy';
const otherId = 'other-assignment-validation-vacancy';
const auth = sub => ({ Authorization: `Bearer ${sub}` });
const notification = candidateId => ({ candidateId, ciclo: 1, subject: 'Mensagem fictícia', text: 'Conteúdo de validação fictício.' });
const mutate = (sub, body) => request(app).put(`/api/candidates/${store.CANDIDATE_ID}`).set(auth(sub)).send(body);

beforeEach(() => {
  jest.clearAllMocks();
  const db = store.seed();
  db.operational.find(row => row.pk === 'EMPRESA#company-team').recruiter_subs.push('recruiter-b');
  db.operational.push({ pk: 'MEMBRO#recruiter-b', sub: 'recruiter-b', nome: 'Recrutadora B Fictícia', papel: 'RECRUTADOR', situacao: 'ATIVO', empresa_id: 'company-team' });
  db.job.push({ ...db.job[0], id, guid_id: id, empresa_id: 'company-team', owner_sub: 'manager-a', gestor_responsavel_sub: 'manager-b', recrutador_responsavel_sub: 'recruiter', versao_responsaveis: 0 });
  db.job.push({ ...db.job[0], id: otherId, guid_id: otherId, empresa_id: 'company-team', owner_sub: 'manager-a', gestor_responsavel_sub: 'manager-a', recrutador_responsavel_sub: 'recruiter-b' });
  db.candidate[0].guid_vaga = id;
  db.candidate.push({ ...db.candidate[0], id: 'private-validation-person', guid_id: 'private-validation-person', guid_vaga: otherId, nome: 'Pessoa Fictícia Outra Vaga' });
  store.save(db);
  initializeCv();
});
afterEach(() => { expect(documentClient.send).not.toHaveBeenCalled(); });
afterAll(() => { process.env = original; fs.rmSync(directory, { recursive: true, force: true }); });

async function denyOperations(sub) {
  expect((await mutate(sub, { anotacoes: 'Rascunho de aba antiga', versao_anotacao: 0 })).status).toBe(403);
  expect((await mutate(sub, { status: 'entrevista-rh', status_origem: 'novo' })).status).toBe(403);
  expect((await request(app).post(`/api/jobs/${id}/close`).set(auth(sub)).send({ ciclo: 1 })).status).toBe(403);
  expect((await request(app).post(`/api/jobs/${id}/reopen`).set(auth(sub)).send({ ciclo: 1 })).status).toBe(403);
  expect((await request(app).post(`/api/jobs/${id}/notifications`).set(auth(sub)).send(notification(store.CANDIDATE_ID))).status).toBe(403);
}

test('Recruiter transfer revokes the same old identity for notes, movement, lifecycle, email and CV', async () => {
  expect((await request(app).get(`/api/candidates/${store.CANDIDATE_ID}/cv-download`).set(auth('recruiter'))).status).toBe(200);
  const changed = await request(app).patch(`/api/jobs/${id}/responsavel`).set(auth('manager-b')).send({ gestor_responsavel_sub: 'manager-b', recrutador_responsavel_sub: 'recruiter-b', versao_responsaveis: 0 });
  expect(changed.status).toBe(200);
  await denyOperations('recruiter');
  expect((await request(app).get(`/api/candidates/${store.CANDIDATE_ID}/cv-download`).set(auth('recruiter'))).status).toBe(403);
  expect((await request(app).get(`/api/jobs/mine/${id}`).set(auth('recruiter'))).status).toBe(403);
  expect((await request(app).get('/api/jobs/mine').set(auth('recruiter'))).body.data.items).toEqual([]);
  expect(sendEmail).not.toHaveBeenCalled();
  expect((await mutate('recruiter-b', { anotacoes: 'Nota autorizada fictícia', versao_anotacao: 0 })).status).toBe(200);
  expect((await mutate('recruiter-b', { status: 'entrevista-rh', status_origem: 'novo' })).status).toBe(200);
  expect((await request(app).get(`/api/candidates/${store.CANDIDATE_ID}/cv-download`).set(auth('recruiter-b'))).status).toBe(200);
  expect((await request(app).post(`/api/jobs/${id}/notifications`).set(auth('recruiter-b')).send(notification(store.CANDIDATE_ID))).status).toBe(202);
  expect(sendEmail).toHaveBeenCalledTimes(1);
});

test('Hiring Manager transfer makes the old manager read-only while preserving permitted CV consultation', async () => {
  const changed = await request(app).patch(`/api/jobs/${id}/responsavel`).set(auth('manager-b')).send({ gestor_responsavel_sub: 'manager-a', recrutador_responsavel_sub: 'recruiter', versao_responsaveis: 0 });
  expect(changed.status).toBe(200);
  await denyOperations('manager-b');
  const detail = await request(app).get(`/api/jobs/mine/${id}`).set(auth('manager-b'));
  expect(detail.body.data.permissoes).toMatchObject({ editar: false, encerrar: false, reabrir: false, operarPipeline: false, enviarEmail: false, baixarCv: true });
  expect((await request(app).get(`/api/candidates/${store.CANDIDATE_ID}/cv-download`).set(auth('manager-b'))).status).toBe(200);
  expect((await request(app).put(`/api/jobs/${id}`).set(auth('manager-b')).send({ titulo: 'Aba antiga', versao_responsaveis: 0 })).status).toBe(403);
  expect(sendEmail).not.toHaveBeenCalled();
  expect((await request(app).post(`/api/jobs/${id}/close`).set(auth('manager-a')).send({ ciclo: 1 })).status).toBe(200);
  expect((await request(app).post(`/api/jobs/${id}/reopen`).set(auth('manager-b')).send({ ciclo: 1 })).status).toBe(403);
  expect((await request(app).post(`/api/jobs/${id}/reopen`).set(auth('manager-a')).send({ ciclo: 1 })).status).toBe(200);
});

test('an unrelated manager remains consultation-only and unassigned Recruiter report/batch access fails closed', async () => {
  await denyOperations('manager-a');
  expect((await request(app).get(`/api/candidates/${store.CANDIDATE_ID}/cv-download`).set(auth('manager-a'))).status).toBe(200);
  const visibleJobs = (await request(app).get('/api/jobs/mine').set(auth('recruiter'))).body.data.items;
  expect(visibleJobs.map(job => job.guid_id)).toEqual([id]);
  const visiblePeople = (await request(app).get('/api/candidates').set(auth('recruiter'))).body.data.items;
  expect(visiblePeople.map(person => person.guid_vaga)).toEqual([id]);
  expect((await request(app).get(`/api/candidates/by-job-guids?guid_vaga=${otherId}`).set(auth('recruiter'))).status).toBe(403);
  expect((await request(app).get(`/api/candidates/by-job-guids?guid_vaga=${id},${otherId}`).set(auth('recruiter'))).status).toBe(403);
  expect((await request(app).get(`/api/jobs/mine/${otherId}`).set(auth('recruiter'))).status).toBe(403);
  expect((await request(app).get('/api/candidates/private-validation-person/cv-download').set(auth('recruiter'))).status).toBe(403);
  expect(sendEmail).not.toHaveBeenCalled();
});

test('closure recipient contract includes six current-cycle stages, excludes old cycle and still authorizes individual sends after closing', async () => {
  const db = store.read(), current = db.job.find(job => job.guid_id === id), base = db.candidate[0];
  current.ciclo_atual = 3;
  const stages = ['novo', 'entrevista-rh', 'entrevista-tecnica', 'proposta', 'contratado', 'rejeitado'];
  db.candidate = stages.map((status, index) => ({ ...base, id: `stage-${index}`, guid_id: `stage-${index}`, ciclo: 3, status, contato: index === 3 ? '' : `validation-${index}@example.com` }));
  db.candidate.push({ ...base, id: 'historical-person', guid_id: 'historical-person', ciclo: 2 });
  store.save(db);
  expect((await request(app).post(`/api/jobs/${id}/close`).set(auth('manager-b')).send({ ciclo: 3 })).status).toBe(200);
  const response = await request(app).get(`/api/candidates/by-job-guids?guid_vaga=${id}&scope=cycle&ciclo=3`).set(auth('manager-b'));
  expect(response.status).toBe(200);
  expect(response.body.data.items.map(person => person.guid_id).sort()).toEqual(stages.map((_, index) => `stage-${index}`));
  expect(response.body.data.items.map(person => person.status).sort()).toEqual([...stages].sort());
  for (let index = 0; index < 6; index++) {
    const result = await request(app).post(`/api/jobs/${id}/notifications`).set(auth('recruiter')).send({ ...notification(`stage-${index}`), ciclo: 3 });
    expect(result.status).toBe(index === 3 ? 200 : 202);
    expect(result.body.data.status).toBe(index === 3 ? 'skipped' : 'accepted');
  }
  expect(sendEmail).toHaveBeenCalledTimes(5);
  expect((await request(app).post(`/api/jobs/${id}/notifications`).set(auth('recruiter')).send({ ...notification('historical-person'), ciclo: 3 })).status).toBe(409);
  expect(sendEmail).toHaveBeenCalledTimes(5);
});
