const { createSupabaseAccountType, AccountTypeError } = require('../../auth/supabaseAccountType');

const SUB = 'e4bd1ec2-b72d-4d06-bfb7-692a4df4b07c';
const env = { SUPABASE_URL: 'https://project.example.test', SUPABASE_SECRET_KEY: 'sb_secret_fictional' };
const user = overrides => ({ id: SUB, app_metadata: { account_type: 'COMPANY' }, banned_until: null, ...overrides });
const reply = (status, body) => jest.fn(async () => ({ ok: status >= 200 && status < 300, status, json: async () => body }));
const check = (fetchImpl, options = {}) => createSupabaseAccountType({ env, fetchImpl, now: () => Date.parse('2026-12-23T00:00:00Z'), ...options })
  .requireCompany(SUB);

test('aceita conta COMPANY sem banimento e consulta o Auth Admin com a chave de serviço', async () => {
  const fetchImpl = reply(200, user());
  await expect(check(fetchImpl)).resolves.toBe(true);
  const [url, init] = fetchImpl.mock.calls[0];
  expect(url).toBe(`https://project.example.test/auth/v1/admin/users/${SUB}`);
  expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { apikey: 'sb_secret_fictional' } });
  expect(init.headers.Authorization).toBeUndefined();
  expect(init.signal).toBeInstanceOf(AbortSignal);
  await expect(check(reply(200, user({ banned_until: '2026-01-01T00:00:00Z' })))).resolves.toBe(true);
});

test('usa Bearer com chave service_role legada', async () => {
  const fetchImpl = reply(200, user());
  await createSupabaseAccountType({ env: { SUPABASE_URL: env.SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY: 'legacy-jwt' }, fetchImpl })
    .requireCompany(SUB);
  expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer legacy-jwt');
});

test.each([
  ['CANDIDATE', reply(200, user({ app_metadata: { account_type: 'CANDIDATE' } }))],
  ['sem account_type', reply(200, user({ app_metadata: {} }))],
  ['banida', reply(200, user({ banned_until: '2099-01-01T00:00:00Z' }))],
  ['banimento ilegível', reply(200, user({ banned_until: 'sempre' }))],
  ['excluída', reply(200, user({ deleted_at: '2026-01-01T00:00:00Z' }))],
  ['outro usuário', reply(200, user({ id: '00000000-0000-4000-8000-000000000000' }))],
  ['404', reply(404, {})],
])('recusa conta %s', async (_label, fetchImpl) => {
  await expect(check(fetchImpl)).rejects.toMatchObject({ reason: 'denied' });
});

test.each([
  ['5xx', reply(503, {})],
  ['401 da chave', reply(401, {})],
  ['resposta inválida', jest.fn(async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } }))],
  ['erro de rede', jest.fn(async () => { throw new TypeError('fetch failed'); })],
])('falha fechada com %s', async (_label, fetchImpl) => {
  await expect(check(fetchImpl)).rejects.toMatchObject({ reason: 'unavailable', name: 'AccountTypeUnavailable' });
});

test('falha fechada por timeout', async () => {
  const fetchImpl = jest.fn((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }));
  await expect(check(fetchImpl, { timeoutMs: 20 })).rejects.toMatchObject({ reason: 'unavailable' });
});

test('recusa sem consultar quando a conta ou a configuração é inválida', async () => {
  const fetchImpl = reply(200, user());
  await expect(createSupabaseAccountType({ env, fetchImpl }).requireCompany('nao-uuid')).rejects.toBeInstanceOf(AccountTypeError);
  await expect(createSupabaseAccountType({ env: { SUPABASE_URL: env.SUPABASE_URL }, fetchImpl }).requireCompany(SUB))
    .rejects.toMatchObject({ reason: 'unavailable' });
  await expect(createSupabaseAccountType({ env: { ...env, SUPABASE_URL: 'http://project.example.test' }, fetchImpl })
    .requireCompany(SUB)).rejects.toMatchObject({ reason: 'unavailable' });
  expect(fetchImpl).not.toHaveBeenCalled();
});
