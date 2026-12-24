const express = require('express');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');

const FLOW_TTL = 600;
const VALID_ID = /^[\w-]{16,160}$/;
const SECRET_VALUE = /^[\w-]{43}$/;
const BINDING_OPTIONS = { secure: true, httpOnly: true, sameSite: 'lax', path: '/' };
const csrfToken = () => randomBytes(32).toString('base64url');
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
// Defaults preserve the ClusterJobs Vagas texts and cookie names.
const DEFAULT_TEXTS = {
  bindingCookiePrefix: '__Host-cj_mcp_upstream_',
  resourceName: 'ClusterJobs Vagas',
  consentAccess: 'solicita acesso para consultar vagas públicas abertas.',
  consentRenewal: 'A conexão pode renovar o acesso à consulta enquanto estiver autorizada.',
};
const bindingDigest = value => createHash('sha256').update(value).digest();

function preserveLambdaCookies(res) {
  // API Gateway v2 represents cookies separately from ordinary headers.
  res.setHeader('Set-Cookie', [res.getHeader('Set-Cookie')].flat());
}

function matchesBinding(req, bindingCookie, state, digest) {
  const prefix = `${bindingCookie(state)}=`;
  const values = (req.get('Cookie') || '').split(';').map(part => part.trim())
    .filter(part => part.startsWith(prefix))
    .map(part => part.slice(prefix.length));
  if (values.length !== 1 || !SECRET_VALUE.test(values[0]) || !/^[a-f0-9]{64}$/.test(digest)) return false;
  return timingSafeEqual(bindingDigest(values[0]), Buffer.from(digest, 'hex'));
}

function mountMcpInteractions(router, config, provider, Adapter, upstream, isAllowed) {
  const texts = { ...DEFAULT_TEXTS, ...config.profile };
  const bindingCookie = state => `${texts.bindingCookiePrefix}${state}`;
  const loginAttempts = new Adapter('SupabaseLogin');
  const consentForms = new Adapter('ConsentForm');
  const callback = `${config.issuer}/supabase/callback`;
  const interactionUrl = uid => `${config.issuer}/interaction/${uid}`;
  const denied = (req, res) => provider.interactionFinished(req, res, { error: 'access_denied' });

  async function getInteraction(req, res) {
    const result = await provider.interactionDetails(req, res);
    if (!VALID_ID.test(req.params.uid) || result.uid !== req.params.uid) {
      throw new Error('OAuth interaction does not match the browser session');
    }
    return result;
  }

  router.get('/interaction/:uid', wrap(async (req, res) => {
    const interaction = await getInteraction(req, res);
    const { prompt, uid, session, params } = interaction;
    if (prompt.name === 'login') {
      const result = await loginAttempts.find(uid);
      if (result && !result.consumed) {
        await loginAttempts.consume(uid);
        if (!isAllowed(config, params.client_id, result.accountId)) return denied(req, res);
        return provider.interactionFinished(req, res, {
          login: { accountId: result.accountId, remember: false },
        }, { mergeWithLastSubmission: false });
      }
      const { state, nonce, verifier, url } = await upstream.begin(callback);
      if (!VALID_ID.test(state)) throw new Error('Invalid upstream state');
      const binding = csrfToken();
      await loginAttempts.upsert(state, { nonce, verifier, uid, binding: bindingDigest(binding).toString('hex') }, FLOW_TTL);
      res.cookie(bindingCookie(state), binding, { ...BINDING_OPTIONS, maxAge: FLOW_TTL * 1000 });
      preserveLambdaCookies(res);
      return res.redirect(303, url);
    }

    if (prompt.name !== 'consent' || !isAllowed(config, params.client_id, session?.accountId)) {
      return denied(req, res);
    }
    if (!config.clients.get(params.client_id)?.includes(params.redirect_uri)) return denied(req, res);
    const returnUrl = new URL(params.redirect_uri);
    // Reject header delimiters and wildcard sources. OAuth checks the full
    // redirect URI because browsers can ignore CSP paths after a redirect.
    if (!/^https?:\/\/[a-z0-9.-]+(?::[0-9]+)?\/(?:[a-z0-9._~/-]|%[0-9a-f]{2})*$/i.test(returnUrl.href)) {
      return denied(req, res);
    }
    const csrf = csrfToken();
    await consentForms.upsert(csrf, { uid }, FLOW_TTL);
    const { hostname } = returnUrl;
    res.set('Content-Security-Policy', `default-src 'none'; form-action 'self' ${returnUrl.href}; base-uri 'none'; frame-ancestors 'none'`);
    // The form POST needs its same-origin Origin header to pass the CSRF check.
    res.set('Referrer-Policy', 'same-origin');
    return res.type('html').send(`<!doctype html><html lang="pt-BR"><meta charset="utf-8"><title>Conectar ${texts.resourceName}</title>
<main><h1>Conectar ${texts.resourceName}</h1><p>${hostname} ${texts.consentAccess}</p>
<p>${texts.consentRenewal}</p>
<form method="post"><input type="hidden" name="csrf" value="${csrf}"><button name="decision" value="approve">Permitir</button>
<button name="decision" value="deny">Negar</button></form></main></html>`);
  }));

  router.get('/supabase/callback', wrap(async (req, res) => {
    const currentUrl = new URL(req.originalUrl, config.origin);
    const states = currentUrl.searchParams.getAll('state');
    if (currentUrl.origin !== config.origin || states.length !== 1 || !VALID_ID.test(states[0])) {
      return res.status(400).json({ error: 'invalid_request' });
    }
    const state = states[0];
    const pending = await loginAttempts.find(state);
    if (!pending || pending.consumed || !VALID_ID.test(pending.uid) || !matchesBinding(req, bindingCookie, state, pending.binding)) {
      return res.status(400).json({ error: 'invalid_request' });
    }
    await loginAttempts.consume(state);
    res.clearCookie(bindingCookie(state), BINDING_OPTIONS);
    preserveLambdaCookies(res);
    let accountId;
    try { accountId = await upstream.finish(currentUrl, state, pending); } catch {
      accountId = null;
    }
    await loginAttempts.upsert(pending.uid, { accountId }, FLOW_TTL);
    return res.redirect(303, interactionUrl(pending.uid));
  }));

  router.post('/interaction/:uid', express.urlencoded({ extended: false, limit: '2kb', parameterLimit: 4 }),
    wrap(async (req, res) => {
      const { uid, prompt, session, params, grantId } = await getInteraction(req, res);
      const { csrf, decision } = req.body || {};
      if (req.get('Origin') !== config.origin || !VALID_ID.test(csrf)
          || !['approve', 'deny'].includes(decision) || prompt.name !== 'consent') {
        return res.status(400).json({ error: 'invalid_request' });
      }
      const form = await consentForms.find(csrf);
      if (!form || form.consumed || form.uid !== uid) {
        return res.status(400).json({ error: 'invalid_request' });
      }
      await consentForms.consume(csrf);
      if (decision === 'deny' || !isAllowed(config, params.client_id, session?.accountId)) {
        return denied(req, res);
      }
      const grant = grantId ? await provider.Grant.find(grantId)
        : new provider.Grant({ accountId: session.accountId, clientId: params.client_id });
      if (!grant || grant.accountId !== session.accountId || grant.clientId !== params.client_id) {
        return denied(req, res);
      }
      const details = prompt.details;
      if (details.missingOIDCScope) grant.addOIDCScope(details.missingOIDCScope.join(' '));
      if (details.missingOIDCClaims) grant.addOIDCClaims(details.missingOIDCClaims);
      for (const [resource, scopes] of Object.entries(details.missingResourceScopes || {})) {
        if (resource !== config.resource) return denied(req, res);
        grant.addResourceScope(resource, scopes.join(' '));
      }
      return provider.interactionFinished(req, res, {
        consent: { grantId: await grant.save() },
      });
    }));
}

module.exports = { mountMcpInteractions };
