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

test('context exposes eligible managers, and recruiter has no operational permission', async () => {
  const context = await request(app).get('/api/empresa/contexto').set(auth('manager-a'));
  expect(context.status).toBe(200);
  expect(context.body.data).toMatchObject({ modo: 'EMPRESA', papel: 'GESTOR', empresa: { id: 'company-team' }, permissoes: { operarVagas: true } });
  expect(context.body.data.gestores.map(member => member.sub).sort()).toEqual(['manager-a', 'manager-b']);
  expect(context.headers['cache-control']).toBe('private, no-store');
  const recruiter = await request(app).get('/api/empresa/contexto').set(auth('recruiter'));
  expect(recruiter.body.data).toMatchObject({ papel: 'RECRUTADOR', gestores: [], permissoes: { operarVagas: false } });
});

test('two managers operate the same vacancy and only the author can delete', async () => {
  const create = await request(app).post('/api/jobs').set(auth('manager-a')).send({ guid_id: 'new-shared', gestor_responsavel_sub: 'manager-b', empresa_id: 'forged', owner_sub: 'forged' });
  expect(create.status).toBe(201);
  expect(create.body.data).toMatchObject({ empresa_id: 'company-team', owner_sub: 'manager-a', gestor_responsavel_sub: 'manager-b', gestor_responsavel_nome: 'Gestor Bruno Local' });
  const list = await request(app).get('/api/jobs/mine').set(auth('manager-b'));
  expect(list.body.data.items.map(job => job.guid_id).sort()).toEqual(['new-shared', jobId].sort());
  expect(list.body.data.items.find(job => job.guid_id === jobId).permissoes).toMatchObject({ editar: true, excluir: false, baixarCv: true });
  const edit = await request(app).put(`/api/jobs/${jobId}`).set(auth('manager-b')).send({ titulo: 'Editada por colega', guid_id: 'forged', owner_sub: 'forged', empresa_id: 'forged' });
  expect(edit.status).toBe(200);
  expect(edit.body.data).toMatchObject({ guid_id: jobId, owner_sub: 'manager-a', empresa_id: 'company-team', titulo: 'Editada por colega' });
  expect((await request(app).delete('/api/jobs/new-shared').set(auth('manager-b'))).status).toBe(403);
  expect((await request(app).delete('/api/jobs/new-shared').set(auth('manager-a'))).status).toBe(204);
});

test.each(['recruiter', 'outside-manager', 'company', 'candidate'])('blocks internal access for %s including direct routes and batch', async sub => {
  for (const endpoint of [`/api/jobs/mine/${jobId}`, `/api/candidates/${store.CANDIDATE_ID}`,
    `/api/candidates/${store.CANDIDATE_ID}/cv-download`, `/api/candidates/by-job-guids?guid_vaga=${jobId}`]) {
    expect((await request(app).get(endpoint).set(auth(sub))).status).toBe(403);
  }
  expect((await request(app).put(`/api/jobs/${jobId}`).set(auth(sub)).send({ titulo: 'forged' })).status).toBe(403);
});

test('blocks recruiter creation and anonymous private access', async () => {
  expect((await request(app).post('/api/jobs').set(auth('recruiter')).send({ guid_id: 'forbidden' })).status).toBe(403);
  expect((await request(app).get(`/api/jobs/mine/${jobId}`)).status).toBe(401);
  const detail = (await request(app).get(`/api/jobs/${jobId}`)).body.data;
  expect(detail).not.toHaveProperty('empresa_id');
  expect(detail).not.toHaveProperty('owner_sub');
});

test('CV absence is checked only after the requester is authorized', async () => {
  const db = store.read();
  delete db.candidate[0].cv;
  store.save(db);
  expect((await request(app).get(`/api/candidates/${store.CANDIDATE_ID}/cv-download`).set(auth('outside-manager'))).status).toBe(403);
  expect((await request(app).get(`/api/candidates/${store.CANDIDATE_ID}/cv-download`).set(auth('manager-b'))).status).toBe(404);
  expect((await request(app).get('/api/candidates/absent/cv-download').set(auth('recruiter'))).status).toBe(403);
});

test('downloads CV as peer, changes responsible after closing, and returns fresh permissions', async () => {
  expect((await request(app).get(`/api/candidates/${store.CANDIDATE_ID}/cv-download`).set(auth('manager-b'))).status).toBe(200);
  const close = await request(app).post(`/api/jobs/${jobId}/close`).set(auth('manager-b')).send({ ciclo: 1 });
  expect(close.status).toBe(200);
  expect(close.body.data.permissoes).toMatchObject({ editar: false, reabrir: true, trocarResponsavel: true });
  const change = await request(app).patch(`/api/jobs/${jobId}/responsavel`).set(auth('manager-b')).send({ gestor_responsavel_sub: 'manager-a' });
  expect(change.status).toBe(200);
  expect(change.body.data).toMatchObject({ gestor_responsavel_sub: 'manager-a', status: 'Encerrada' });
  const reopen = await request(app).post(`/api/jobs/${jobId}/reopen`).set(auth('manager-a')).send({ ciclo: 1 });
  expect(reopen.body.data.permissoes).toMatchObject({ editar: true, reabrir: false, excluir: false });
});

test('requires a matching annotation version and preserves the first edit on conflict', async () => {
  const endpoint = `/api/candidates/${store.CANDIDATE_ID}`;
  expect((await request(app).get(endpoint).set(auth('manager-a'))).body.data.versao_anotacao).toBe(0);
  expect((await request(app).put(endpoint).set(auth('manager-a')).send({ anotacoes: 'first' })).status).toBe(400);
  const first = await request(app).put(endpoint).set(auth('manager-a')).send({ anotacoes: 'first', versao_anotacao: 0 });
  expect(first.status).toBe(200);
  expect(first.body.data.versao_anotacao).toBe(1);
  expect((await request(app).put(endpoint).set(auth('manager-b')).send({ anotacoes: 'stale', versao_anotacao: 0 })).status).toBe(409);
  expect(store.read().candidate[0].anotacoes).toBe('first');
});

test('revocation keeps an author from falling back to personal ownership', async () => {
  const db = store.read();
  db.operational.find(row => row.sub === 'manager-a').situacao = 'INATIVO';
  store.save(db);
  expect((await request(app).get('/api/jobs/mine').set(auth('manager-a'))).status).toBe(403);
  expect((await request(app).delete(`/api/jobs/${jobId}`).set(auth('manager-a'))).status).toBe(403);
});

test('rejects invalid responsible and preserves legacy create/list/edit', async () => {
  for (const target of ['recruiter', 'outside-manager', 'absent']) {
    expect((await request(app).patch(`/api/jobs/${jobId}/responsavel`).set(auth('manager-a')).send({ gestor_responsavel_sub: target })).status).toBe(400);
  }
  expect((await request(app).post('/api/jobs').set(auth('company')).send({ guid_id: 'legacy-new' })).status).toBe(201);
  expect((await request(app).get('/api/jobs/mine').set(auth('company'))).body.data.items.map(job => job.guid_id)).toContain('legacy-new');
  expect((await request(app).put('/api/jobs/legacy-new').set(auth('company')).send({ titulo: 'Legado editado' })).status).toBe(200);
});
