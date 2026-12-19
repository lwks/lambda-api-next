const request = require('supertest');
const app = require('../../app');
const { createSources } = require('../../services/bi/sources');
const { buildReport, reportCsv } = require('../../services/bi/report');
const { filterOptions, searchProfiles } = require('../../services/bi/candidates');
const { documentClient } = require('../../aws_services/dynamoClient');
const { TABLE_NAMES } = require('../../config/tableNames');

const userId = '11111111-1111-4111-8111-111111111111';
const profileId = '22222222-2222-4222-8222-222222222222';
const collectedAt = '2026-01-01T00:00:00.000Z';
const wrap = value => ({ value, collectedAt });

test('counts applications in every cycle but excludes cycle events from vacancies', () => {
  const job = { guid_id: 'real', entityType: 'job', titulo: ' =1+1' };
  const report = buildReport({
    jobs: wrap([job, { guid_id: 'one', entityType: 'job-cycle' }, { guid_id: 'two', entityType: 'job-cycle' }]),
    applications: wrap([
      ...[1, 2, 3].map(cycle => ({ guid_vaga: 'real', candidate_sub: profileId, cycle, status: 'Novo',
        createdAt: '2026-01-01T23:00:00-03:00' })),
      { guid_vaga: 'one', status: 'Novo' },
    ]),
    profiles: wrap([{ candidato_sub: profileId }]), users: wrap(1),
  }, { available: false }, { vacancy: '', status: 'novo' });
  expect(report.recruitment).toMatchObject({ applications: 3, unique_candidates: 1,
    daily_applications: [{ date: '2026-01-02', count: 3 }] });
  expect(report.platform).toMatchObject({ vacancies: 1, applications_per_vacancy: 3 });
  expect(report.quality.orphan_applications).toBe(1);
  expect(reportCsv(report)).toContain('"\' =1+1"');
});

test('combines legacy and current facets and resolves ties by id', () => {
  const profiles = ['b', 'a', 'c'].map(candidato_sub => ({
    candidato_sub, nome: 'João', areaPreferencia: candidato_sub === 'b' ? [3, 9] : 3,
    hardSkills: ['Node'], softSkills: candidato_sub === 'c' ? [] : ['Comunicação'],
  }));
  expect(filterOptions(profiles).options.area).toEqual(['3', '9']);
  const matches = searchProfiles(profiles, { text: 'joao', area: '3', hardSkill: ['node', 'go'],
    softSkill: ['comunicacao'] }, 1);
  expect(matches.items.map(item => item.id)).toEqual(['a', 'b']);
  expect(matches.items[0].adherence.percentage).toBe(80);
});

test('coalesces full scans, expires per source, and never caches partial data after a fault', async () => {
  let time = 0;
  const send = jest.fn()
    .mockResolvedValueOnce({ Items: [{ guid_id: 'one' }], LastEvaluatedKey: { guid_id: 'one' } })
    .mockRejectedValueOnce(new Error('Dynamo fault'))
    .mockResolvedValueOnce({ Items: [{ guid_id: 'retry' }] })
    .mockResolvedValueOnce({ Items: [{ guid_id: 'fresh' }] });
  const sources = createSources({ env: { BI_CACHE_TTL_SECONDS: '1' }, client: { send }, now: () => time });
  const failed = await Promise.allSettled([sources.jobs(), sources.jobs()]);
  expect(failed.map(item => item.reason.statusCode)).toEqual([503, 503]);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].input.ExclusiveStartKey).toEqual({ guid_id: 'one' });
  expect((await sources.jobs()).value).toEqual([{ guid_id: 'retry' }]);
  expect((await sources.jobs()).value).toEqual([{ guid_id: 'retry' }]);
  time = 1_001;
  expect((await sources.jobs()).value).toEqual([{ guid_id: 'fresh' }]);
});

test('aborts a paginated source that exceeds its total deadline', async () => {
  let receivedSignal;
  const sources = createSources({ timeoutMs: 5, env: {}, client: {
    send: (_, { abortSignal }) => {
      receivedSignal = abortSignal;
      return new Promise(() => {});
    },
  } });
  await expect(sources.jobs()).rejects.toMatchObject({ statusCode: 503 });
  expect(receivedSignal.aborted).toBe(true);
});

test('simulates BI sources locally and retains complete approved profiles without CV keys', async () => {
  const send = jest.fn();
  const fetchImpl = jest.fn();
  const sources = createSources({
    env: { HARNESS_MODE: 'local', NODE_ENV: 'test', SUPABASE_SECRET_KEY: 'sb_secret_fake' },
    client: { send }, fetchImpl, readLocal: () => ({
      profile: [{ candidato_sub: profileId, documento: 'fictício', futureSecret: 'excluded',
        cv: { key: 's3-private-key', url: 'signed-url', filename: 'cv.pdf' } }],
    }),
  });
  expect((await sources.profiles()).value[0]).toEqual({
    candidato_sub: profileId, documento: 'fictício', cv: { filename: 'cv.pdf' },
  });
  expect(await sources.auth()).toMatchObject({ available: false });
  expect(send).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
});

test('collects only Auth aggregates across pages and downgrades a failed collection', async () => {
  const fetchImpl = jest.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ users: [{ email_confirmed_at: collectedAt }] }),
      { headers: { link: '<url>; rel="next"', 'x-total-count': '2' } }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ users: [{ last_sign_in_at: collectedAt }] }),
      { headers: { 'x-total-count': '2' } }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  const sources = createSources({ env: { SUPABASE_URL: 'https://auth.example.test',
    SUPABASE_SECRET_KEY: 'sb_secret_fake' }, fetchImpl, now: () => Date.parse('2026-01-15') });
  expect(await sources.auth()).toMatchObject({
    available: true, total: 2, authenticated: 1, pending: 1, inactive_7d: 1, never_signed_in: 1,
  });
  expect(fetchImpl.mock.calls.map(([url]) => new URL(url).searchParams.get('page'))).toEqual(['1', '2']);
  expect(fetchImpl.mock.calls[0][1].headers).toEqual({ apikey: 'sb_secret_fake' });
  const failure = createSources({ env: { SUPABASE_URL: 'https://auth.example.test',
    SUPABASE_SERVICE_ROLE_KEY: 'legacy-fake' }, fetchImpl });
  expect(await failure.auth()).toEqual({ available: false, collected_at: null });
});

describe('GET /api/bi through the application', () => {
  const envKeys = ['AUTH_PROVIDER', 'SUPABASE_URL', 'SUPABASE_PUBLISHABLE_KEY', 'BI_ALLOWED_USER_SUBS',
    'SUPABASE_SECRET_KEY', 'SUPABASE_SERVICE_ROLE_KEY'];
  let saved;
  beforeEach(() => {
    saved = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
    Object.assign(process.env, { AUTH_PROVIDER: 'supabase', SUPABASE_URL: 'https://auth.example.test',
      SUPABASE_PUBLISHABLE_KEY: 'publishable-fake', BI_ALLOWED_USER_SUBS: userId,
      SUPABASE_SECRET_KEY: '', SUPABASE_SERVICE_ROLE_KEY: '' });
    jest.spyOn(global, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ id: userId,
      app_metadata: { account_type: 'CANDIDATE' } })));
  });
  afterEach(() => {
    for (const key of envKeys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    jest.restoreAllMocks();
  });

  test('allows an explicitly authorized candidate and immediately enforces revocation on every endpoint', async () => {
    const grant = await request(app).get('/api/bi/access').set('Authorization', 'Bearer fake');
    expect(grant.status).toBe(200);
    expect(grant.body.data).toEqual({ allowed: true });
    expect(grant.headers['cache-control']).toBe('private, no-store');
    process.env.BI_ALLOWED_USER_SUBS = '';
    for (const endpoint of ['access', 'report', 'export.csv', 'filters', 'candidates', 'candidates/' + profileId]) {
      const denied = await request(app).get('/api/bi/' + endpoint).set('Authorization', 'Bearer fake');
      expect(denied.status).toBe(403);
      expect(denied.headers['cache-control']).toBe('private, no-store');
    }
  });

  test('separates missing sessions, Auth outage, Cognito, and malformed filters', async () => {
    const missing = await request(app).get('/api/bi/access');
    expect(missing.status).toBe(401);
    expect(missing.headers['cache-control']).toBe('private, no-store');
    await request(app).get('/api/bi/candidates?page=abc').set('Authorization', 'Bearer fake').expect(400);
    await request(app).get('/api/bi/candidates/invalid-id').set('Authorization', 'Bearer fake').expect(400);
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await request(app).get('/api/bi/access').set('Authorization', 'Bearer fake').expect(503);
    process.env.AUTH_PROVIDER = 'cognito';
    await request(app).get('/api/bi/access').set('Authorization', 'Bearer fake').expect(403);
  });

  test('serves aggregate reports and searchable profiles while Auth Admin is unavailable', async () => {
    const data = new Map([
      [TABLE_NAMES.job, { Items: [{ guid_id: 'vacancy', titulo: 'Vaga', entityType: 'job' }] }],
      [TABLE_NAMES.candidate, { Items: [{ guid_vaga: 'vacancy', candidate_sub: profileId, status: 'Novo' }] }],
      [TABLE_NAMES.user, { Count: 1 }],
      [TABLE_NAMES.candidateProfile, { Items: [{ candidato_sub: profileId, nome: 'João',
        documento: 'fictício', cv: { key: 'discard', filename: 'cv.pdf' } }, { nome: 'Sem id' }] }],
    ]);
    const scan = jest.spyOn(documentClient, 'send').mockImplementation(async command => data.get(command.input.TableName));
    const get = path => request(app).get('/api/bi/' + path).set('Authorization', 'Bearer fake');
    const dashboard = await get('report?vacancy=vacancy').expect(200);
    expect(dashboard.body.data).toMatchObject({
      recruitment: { applications: 1 }, platform: { auth: { available: false } },
    });
    const exportResponse = await get('export.csv?vacancy=vacancy').expect(200);
    expect(exportResponse.headers['content-disposition']).toContain('attachment');
    expect(exportResponse.text).toContain('"filtros","vacancy","vacancy"');
    expect((await get('filters').expect(200)).body.data.total).toBe(1);
    const cards = await get('candidates?text=joao').expect(200);
    expect(cards.body.data.items).toMatchObject([{ id: profileId, name: 'João' }]);
    expect(cards.body.data.items[0]).not.toHaveProperty('documento');
    const detail = await get('candidates/' + profileId).expect(200);
    expect(detail.body.data.profile).toMatchObject({ documento: 'fictício', cv: { filename: 'cv.pdf' } });
    expect(detail.body.data.profile.cv).not.toHaveProperty('key');
    await get('candidates/' + userId).expect(404);
    const profileScan = scan.mock.calls.map(([command]) => command.input)
      .find(input => input.TableName === TABLE_NAMES.candidateProfile);
    expect(Object.values(profileScan.ExpressionAttributeNames)).not.toContain('key');
    expect(scan).toHaveBeenCalledTimes(4);
  });
});
