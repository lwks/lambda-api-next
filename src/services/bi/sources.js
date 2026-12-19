const { ScanCommand } = require('@aws-sdk/lib-dynamodb');
const { documentClient } = require('../../aws_services/dynamoClient');
const { TABLE_NAMES } = require('../../config/tableNames');
const { isLocalHarness } = require('../../harness/config');
const { profileDetail, DETAILS, METADATA_FIELDS } = require('./candidates');

const DEFINITIONS = {
  jobs: { table: 'job', fields: ['guid_id', 'guid_vaga', 'titulo', 'entityType', 'status'] },
  applications: { table: 'candidate', fields: ['guid_vaga', 'candidate_sub', 'status', 'createdAt'] },
  profiles: { table: 'candidateProfile', fields: DETAILS, nested: { cv: METADATA_FIELDS }, map: profileDetail },
  users: { table: 'user', count: true },
};

function ttlMs(env) {
  const parsed = Number(env.BI_CACHE_TTL_SECONDS);
  return (Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 180) * 1000;
}

function unavailable() {
  return Object.assign(new Error('Não foi possível consultar os dados do BI.'), { statusCode: 503 });
}

function createCache(read, ttl, timeoutMs, now) {
  let latest;
  let pending;
  return () => {
    if (latest && now() - latest.timestamp < ttl()) return Promise.resolve(latest);
    if (pending) return pending;
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error('Tempo de coleta esgotado.'));
      }, timeoutMs);
    });
    pending = Promise.race([deadline, Promise.resolve().then(() => read(controller.signal))])
      .then(value => {
        const timestamp = now();
        latest = { value, timestamp, collectedAt: new Date(timestamp).toISOString() };
        return latest;
      })
      .finally(() => { clearTimeout(timer); pending = undefined; });
    return pending;
  };
}

function selectFields(row, fields) {
  return Object.fromEntries(fields.filter(field => Object.hasOwn(row, field)).map(field => [field, row[field]]));
}

function scanOptions({ fields, nested, count }) {
  if (count) return { Select: 'COUNT' };
  if (!fields) return {};
  const aliases = Object.fromEntries(fields.map((field, index) => ['#f' + index, field]));
  const paths = Object.keys(aliases);
  for (const [attribute, keys] of Object.entries(nested || {})) {
    const path = '#nested' + paths.length;
    aliases[path] = attribute;
    for (const key of keys) {
      const child = '#sub' + paths.length;
      aliases[child] = key;
      paths.push(path + '.' + child);
    }
  }
  return { ProjectionExpression: paths.join(', '), ExpressionAttributeNames: aliases };
}

async function loadDynamo(definition, client, signal) {
  const rows = [];
  const params = scanOptions(definition);
  let nextKey;
  let count = 0;
  do {
    signal.throwIfAborted();
    const result = await client.send(new ScanCommand({
      TableName: TABLE_NAMES[definition.table], ...params,
      ...(nextKey ? { ExclusiveStartKey: nextKey } : {}),
    }), { abortSignal: signal });
    if (definition.count) count += result.Count || 0;
    else for (const item of result.Items || []) rows.push(definition.map ? definition.map(item) : item);
    nextKey = result.LastEvaluatedKey;
  } while (nextKey && Object.keys(nextKey).length > 0);
  return definition.count ? count : rows;
}

function loadLocal(definition, readLocal) {
  const store = readLocal();
  const key = definition.table === 'candidateProfile' ? 'profile' : definition.table;
  const rows = store[key] || [];
  if (definition.count) return rows.length;
  if (definition.map) return rows.map(definition.map);
  return rows.map(row => selectFields(row, definition.fields));
}

async function loadAuth({ env, fetchImpl, signal, now }) {
  const key = env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const base = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  if (!key || !base || isLocalHarness(env)) throw new Error('Auth Admin indisponível.');
  const url = new URL('auth/v1/admin/users', base.replace(/\/+$/, '') + '/');
  const headers = { apikey: key };
  if (!key.startsWith('sb_secret_')) headers.Authorization = 'Bearer ' + key;
  const counts = { total: 0, authenticated: 0, pending: 0, never_signed_in: 0, inactive_7d: 0 };
  const cutoff = now() - 7 * 24 * 60 * 60 * 1000;
  for (let page = 1; ; page += 1) {
    signal.throwIfAborted();
    url.search = new URLSearchParams({ page: String(page), per_page: '100' });
    const response = await fetchImpl(url.toString(), { headers, signal });
    if (!response.ok) throw new Error('Auth Admin indisponível.');
    const { users } = await response.json();
    if (!Array.isArray(users)) throw new Error('Resposta Auth Admin inválida.');
    for (const user of users) {
      counts.total += 1;
      if (user.email_confirmed_at || user.phone_confirmed_at || user.confirmed_at) counts.authenticated += 1;
      else counts.pending += 1;
      if (!user.last_sign_in_at) counts.never_signed_in += 1;
      else if (Date.parse(user.last_sign_in_at) <= cutoff) counts.inactive_7d += 1;
    }
    // GoTrue may cap per_page. Follow its pagination headers when present.
    const link = response.headers.get('link');
    const totalHeader = response.headers.get('x-total-count');
    if (!users.length
        || (link && !/rel="?next"?\b/i.test(link))
        || (totalHeader !== null && /^\d+$/.test(totalHeader) && counts.total >= Number(totalHeader))) break;
  }
  return counts;
}

function createSources({ env = process.env, client = documentClient, fetchImpl = globalThis.fetch,
  now = Date.now, timeoutMs = 10_000, readLocal = () => require('../../harness/store').read() } = {}) {
  const cache = read => createCache(read, () => ttlMs(env), timeoutMs, now);
  const sources = Object.fromEntries(Object.entries(DEFINITIONS).map(([name, definition]) => {
    const read = cache(signal => isLocalHarness(env) ? loadLocal(definition, readLocal) : loadDynamo(definition, client, signal));
    return [name, async () => {
      try { return await read(); }
      catch { throw unavailable(); }
    }];
  }));
  const getAuth = cache(signal => loadAuth({ env, fetchImpl, signal, now }));
  sources.auth = async () => {
    try {
      const { value, collectedAt } = await getAuth();
      return { available: true, collected_at: collectedAt, ...value };
    } catch {
      return { available: false, collected_at: null };
    }
  };
  return sources;
}

module.exports = { createSources };
