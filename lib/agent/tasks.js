/**
 * Queued work for the review agent, on Cloud Tasks.
 *
 * A parse or a deep review takes minutes. Started as a background job of the
 * instance that answered the click, it dies when that instance does (every
 * deploy replaces it), and outside a request Cloud Run gives it almost no CPU.
 * Handed to a queue instead, the work arrives back as a request of its own
 * (POST /internal/agent/run) and runs inside it: Cloud Run lets a request that
 * is being processed finish when traffic moves to a new revision, the CPU
 * stays allocated for as long as it runs, the reader may close the page, and
 * a request that fails is delivered again.
 *
 * - `createTaskDispatcher` puts a task on the queue (the instance's own
 *   service account, through the metadata server; no client library).
 * - `createTaskAuth` checks that a request to the run route is such a task:
 *   the service is public, so the route trusts only Google's ID token for the
 *   expected service account and audience.
 */
import { createPublicKey, verify } from 'node:crypto';

const METADATA_TOKEN = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
export const GOOGLE_OIDC_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const SUPPORTED_ALGS = Object.freeze({
  RS256: 'RSA-SHA256',
  RS384: 'RSA-SHA384',
  RS512: 'RSA-SHA512',
});
const DEFAULT_JWKS_TTL_MS = 3_600_000;
const MIN_JWKS_TTL_MS = 60_000;
const MAX_JWKS_TTL_MS = 24 * 3_600_000;
const UNKNOWN_KID_REFRESH_COOLDOWN_MS = 60_000;
const CLOCK_SKEW_MS = 30_000;
export const RUN_PATH = '/internal/agent/run';

/**
 * @param {{ queue: string, url: string, serviceAccount: string, fetchImpl?: typeof fetch, deadlineSec?: number }} o
 *   queue: `projects/<p>/locations/<l>/queues/<q>`; url: this service's own https origin (also the token's audience);
 *   deadlineSec: how long Cloud Tasks waits for the run to answer (its maximum is 30 minutes).
 * @returns {(job: object) => Promise<void>} rejects when the task could not be queued
 */
export function createTaskDispatcher({ queue, url, serviceAccount, fetchImpl = fetch, deadlineSec = 1800 }) {
  const base = String(url).replace(/\/+$/, '');
  return async function dispatch(job) {
    const tok = await fetchImpl(METADATA_TOKEN, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(5000) });
    if (!tok.ok) throw new Error('tasks_identity_failed');
    const access = (await tok.json())?.access_token;
    if (!access) throw new Error('tasks_identity_failed');
    const res = await fetchImpl(`https://cloudtasks.googleapis.com/v2/${queue}/tasks`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: {
        dispatchDeadline: `${deadlineSec}s`,
        httpRequest: {
          url: `${base}${RUN_PATH}`, httpMethod: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: Buffer.from(JSON.stringify(job)).toString('base64'),
          oidcToken: { serviceAccountEmail: serviceAccount, audience: base },
        },
      } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw Object.assign(new Error('tasks_enqueue_failed'), { code: res.status });
  };
}

const JWT_RE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function decodeBase64UrlJson(seg) {
  try {
    const raw = Buffer.from(seg, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseCacheMaxAgeMs(cacheControl) {
  if (typeof cacheControl !== 'string') return DEFAULT_JWKS_TTL_MS;
  const m = /\bmax-age=(\d+)\b/i.exec(cacheControl);
  if (!m) return DEFAULT_JWKS_TTL_MS;
  const sec = Number(m[1]);
  if (!Number.isFinite(sec) || sec <= 0) return MIN_JWKS_TTL_MS;
  return Math.max(MIN_JWKS_TTL_MS, Math.min(MAX_JWKS_TTL_MS, sec * 1000));
}

/**
 * Local structural + claim verification on an OIDC JWT before looking up Google's
 * public JWKS keys. Never allows `none` or non-RSA algorithms.
 */
function parseAndValidateJwtClaims(token, { aud, serviceAccount, now }) {
  if (typeof token !== 'string' || token.length > 8192 || !JWT_RE.test(token)) return null;
  const [rawHeader, rawPayload, rawSig] = token.split('.');
  const header = decodeBase64UrlJson(rawHeader);
  const payload = decodeBase64UrlJson(rawPayload);
  if (!header || !payload) return null;
  if (typeof header.alg !== 'string' || !Object.hasOwn(SUPPORTED_ALGS, header.alg)) return null;
  if (typeof header.kid !== 'string' || !header.kid || header.kid.length > 128) return null;
  const exp = Number(payload.exp);
  if (!Number.isFinite(exp) || exp * 1000 <= now()) return null;
  if (payload.nbf != null) {
    const nbf = Number(payload.nbf);
    if (!Number.isFinite(nbf) || nbf * 1000 > now() + CLOCK_SKEW_MS) return null;
  }
  const ok = payload.aud === aud
    && payload.email === serviceAccount
    && (payload.email_verified === true || String(payload.email_verified) === 'true')
    && ISSUERS.has(payload.iss);
  return ok ? { rawHeader, rawPayload, rawSig, alg: header.alg, kid: header.kid } : null;
}

/**
 * @param {{
 *   audience: string,
 *   serviceAccount: string,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 *   certsUrl?: string,
 *   unknownKidCooldownMs?: number,
 * }} o
 * @returns {(req: { headers?: Record<string, any> }) => Promise<boolean>} true only for Google's ID token, signed by
 *   Google's OIDC JWKS, issued to `serviceAccount` for `audience` and not expired. Anything unreadable is a no.
 */
export function createTaskAuth({
  audience,
  serviceAccount,
  fetchImpl = fetch,
  now = () => Date.now(),
  certsUrl = GOOGLE_OIDC_CERTS_URL,
  unknownKidCooldownMs = UNKNOWN_KID_REFRESH_COOLDOWN_MS,
}) {
  const aud = String(audience).replace(/\/+$/, '');
  /** @type {Map<string, { key: import('node:crypto').KeyObject, alg: string | null }>} */
  let keysByKid = new Map();
  let cacheExpiresAt = 0;
  let lastFetchAt = -Infinity;
  /** @type {Promise<boolean> | null} */
  let inFlight = null;

  const refreshJwks = () => {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const started = now();
      lastFetchAt = started;
      try {
        const res = await fetchImpl(certsUrl, { signal: AbortSignal.timeout(5000) });
        if (!res?.ok) return false;
        const body = await res.json();
        const rawKeys = Array.isArray(body?.keys) ? body.keys : [];
        const next = new Map();
        for (const jwk of rawKeys) {
          if (!jwk || typeof jwk !== 'object' || jwk.kty !== 'RSA' || typeof jwk.kid !== 'string' || !jwk.kid) continue;
          if (jwk.use && jwk.use !== 'sig') continue;
          try {
            const key = createPublicKey({ key: jwk, format: 'jwk' });
            next.set(jwk.kid, { key, alg: typeof jwk.alg === 'string' ? jwk.alg : null });
          } catch { /* skip malformed key entry */ }
        }
        if (next.size === 0) return false;
        const cc = typeof res.headers?.get === 'function' ? res.headers.get('cache-control') : null;
        keysByKid = next;
        cacheExpiresAt = started + parseCacheMaxAgeMs(cc);
        return true;
      } catch {
        return false;
      }
    })().finally(() => { inFlight = null; });
    return inFlight;
  };

  return async function allowed(req) {
    const m = /^Bearer ([\w.-]+)$/.exec(String(req?.headers?.authorization ?? ''));
    if (!m) return false;
    const parsed = parseAndValidateJwtClaims(m[1], { aud, serviceAccount, now });
    if (!parsed) return false;

    if (keysByKid.size === 0 || now() >= cacheExpiresAt) {
      await refreshJwks();
      if (keysByKid.size === 0 || now() >= cacheExpiresAt) return false;
    }

    let entry = keysByKid.get(parsed.kid);
    if (!entry && now() - lastFetchAt >= unknownKidCooldownMs) {
      await refreshJwks();
      if (now() >= cacheExpiresAt) return false;
      entry = keysByKid.get(parsed.kid);
    }
    if (!entry) return false;
    if (entry.alg && entry.alg !== parsed.alg) return false;

    try {
      const signingInput = Buffer.from(`${parsed.rawHeader}.${parsed.rawPayload}`, 'utf8');
      const signature = Buffer.from(parsed.rawSig, 'base64url');
      return verify(SUPPORTED_ALGS[parsed.alg], signingInput, entry.key, signature);
    } catch {
      return false;
    }
  };
}
