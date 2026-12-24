const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// reason: 'denied' when the account exists but is not allowed (wrong type,
// banned, deleted or missing); 'unavailable' when it could not be checked.
class AccountTypeError extends Error {
  constructor(reason) {
    super(reason === 'denied' ? 'Account not allowed' : 'Account check unavailable');
    this.name = reason === 'denied' ? 'AccountTypeDenied' : 'AccountTypeUnavailable';
    this.reason = reason;
  }
}

function adminConfig(env) {
  const key = env.SUPABASE_SECRET_KEY?.trim() || env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  try {
    const project = new URL(env.SUPABASE_URL);
    if (!key || project.protocol !== 'https:' || project.pathname !== '/' || project.search || project.hash) return null;
    return { origin: project.origin, key };
  } catch {
    return null;
  }
}

function isBanned(user, now) {
  if (!user.banned_until) return false;
  const until = Date.parse(user.banned_until);
  // An unreadable ban date is treated as an active ban.
  return !Number.isFinite(until) || until > now;
}

/**
 * Confirms in Supabase Auth Admin that an account currently has the expected
 * app_metadata.account_type and is not banned. Any failure denies access.
 */
function createSupabaseAccountType({ env = process.env, fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = 5000, now = Date.now } = {}) {
  async function requireAccountType(sub, accountType) {
    if (typeof sub !== 'string' || !UUID.test(sub)) throw new AccountTypeError('denied');
    const config = adminConfig(env);
    if (!config) throw new AccountTypeError('unavailable');
    const headers = { apikey: config.key, Accept: 'application/json' };
    if (!config.key.startsWith('sb_secret_')) headers.Authorization = `Bearer ${config.key}`;
    let response;
    let user;
    try {
      response = await fetchImpl(`${config.origin}/auth/v1/admin/users/${encodeURIComponent(sub)}`, {
        method: 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status === 404) throw new AccountTypeError('denied');
      if (!response.ok) throw new AccountTypeError('unavailable');
      user = await response.json();
    } catch (error) {
      if (error instanceof AccountTypeError) throw error;
      throw new AccountTypeError('unavailable');
    }
    if (!user || typeof user !== 'object' || user.id !== sub || user.deleted_at || isBanned(user, now())
        || user.app_metadata?.account_type !== accountType) {
      throw new AccountTypeError('denied');
    }
    return true;
  }

  return {
    requireAccountType,
    requireCompany: sub => requireAccountType(sub, 'COMPANY'),
  };
}

module.exports = { createSupabaseAccountType, AccountTypeError };
