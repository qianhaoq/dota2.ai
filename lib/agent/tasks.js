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
const METADATA_TOKEN = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';
import { createSlots } from './slots.js';

const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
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

/**
 * Local structural + claim pre-check on an OIDC JWT before invoking Google's
 * rate-limited `tokeninfo` endpoint, preventing unauthenticated garbage tokens
 * from amplifying outbound traffic against Google.
 */
function precheckGoogleIdToken(token, { aud, serviceAccount, now }) {
  if (typeof token !== 'string' || token.length > 8192 || !JWT_RE.test(token)) return false;
  const [rawHeader, rawPayload] = token.split('.');
  const header = decodeBase64UrlJson(rawHeader);
  const payload = decodeBase64UrlJson(rawPayload);
  if (!header || !payload) return false;
  if (typeof header.alg !== 'string' || !header.alg || header.alg.toLowerCase() === 'none') return false;
  return payload.aud === aud
    && payload.email === serviceAccount
    && (payload.email_verified === true || String(payload.email_verified) === 'true')
    && ISSUERS.has(payload.iss)
    && Number(payload.exp) * 1000 > now();
}

/**
 * @param {{ audience: string, serviceAccount: string, fetchImpl?: typeof fetch, now?: () => number, tokeninfoFailLimit?: number }} o
 * @returns {(req: { headers?: Record<string, any> }) => Promise<boolean>} true only for Google's ID token, issued
 *   to `serviceAccount` for `audience` and not expired. Anything unreadable is a no.
 */
export function createTaskAuth({ audience, serviceAccount, fetchImpl = fetch, now = () => Date.now(), tokeninfoFailLimit = 100 }) {
  const aud = String(audience).replace(/\/+$/, '');
  const tokeninfoFails = createSlots({ limit: tokeninfoFailLimit, windowMs: 60_000, now });
  return async function allowed(req) {
    const m = /^Bearer ([\w.-]+)$/.exec(String(req?.headers?.authorization ?? ''));
    if (!m) return false;
    if (!precheckGoogleIdToken(m[1], { aud, serviceAccount, now })) return false;
    if (tokeninfoFails.full('all')) return false;
    try {
      // Google checks the signature; we re-verify every claim on the signed response.
      const res = await fetchImpl(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(m[1])}`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) {
        tokeninfoFails.tryConsume('all');
        return false;
      }
      const c = await res.json();
      const ok = c?.aud === aud && c.email === serviceAccount && String(c.email_verified) === 'true'
        && ISSUERS.has(c.iss) && Number(c.exp) * 1000 > now();
      if (!ok) tokeninfoFails.tryConsume('all');
      return ok;
    } catch {
      tokeninfoFails.tryConsume('all');
      return false;
    }
  };
}
