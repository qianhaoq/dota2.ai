/**
 * Dedicated Grok Bot channel authentication for hosted Streamable HTTP `/mcp` (PR-10b).
 *
 * Authenticates server-to-server Grok Bot requests using a shared secret carried strictly
 * in HTTP request headers (`X-Dota2ai-Channel-Secret` or `Authorization: Bearer <secret>`)
 * so credentials never appear in URL query strings or Cloud Run request logs.
 *
 * When configured (`GROK_CHANNEL_SECRET` >= 16 chars), authenticated `/mcp` requests:
 *   - bypass the shared per-egress-IP daily cap (`AGENT_REVIEW_CALLER_DAILY_MAX`, default 2/IP/day)
 *     and use the dedicated Grok channel daily quota (`GROK_CHANNEL_REVIEW_DAILY_MAX`, default 50/day),
 *     while fleet-wide daily/hourly/model/concurrency caps continue to apply;
 *   - are attributed to the `grok` channel in `/api/stats` & `/stats` (ADR-003 zero-PII).
 */
import { createHash, timingSafeEqual } from 'node:crypto';

export const MIN_CHANNEL_SECRET_LENGTH = 16;
export const GROK_SECRET_HEADER = 'x-dota2ai-channel-secret';
export const GROK_USER_HEADER = 'x-dota2ai-channel-user';
export const GROK_DEFAULT_REVIEW_DAILY_MAX = 50;
export const GROK_DEFAULT_CHAT_DAILY_MAX = 200;

const USER_TOKEN_RE = /^[^\s\u0000-\u001f\u007f]{1,128}$/;

function firstHeaderValue(headers, name) {
  if (!headers || typeof headers !== 'object') return '';
  const raw = headers[name];
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw)) {
    for (const v of raw) {
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  }
  return '';
}

/**
 * Validate configured `GROK_CHANNEL_SECRET`. Empty or weak (< 16 chars) values are rejected
 * so misconfiguration always fails closed.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeGrokChannelSecret(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length < MIN_CHANNEL_SECRET_LENGTH) return null;
  return trimmed;
}

/**
 * Extract the presented channel secret strictly from request headers (never URL query strings):
 *   1. `X-Dota2ai-Channel-Secret: <secret>`
 *   2. `Authorization: Bearer <secret>`
 * @param {{ headers?: Record<string, string | string[] | undefined> }} req
 * @returns {string | null}
 */
export function extractGrokChannelSecret(req) {
  const headers = req?.headers;
  const custom = firstHeaderValue(headers, GROK_SECRET_HEADER);
  if (custom) return custom;
  const auth = firstHeaderValue(headers, 'authorization');
  if (auth) {
    const m = /^bearer\s+(\S+)$/i.exec(auth);
    if (m?.[1]) return m[1];
  }
  return null;
}

function digestOf(secret) {
  return createHash('sha256').update(secret, 'utf8').digest();
}

/**
 * Constant-time secret equality using SHA-256 digests so differing secret lengths
 * never throw or leak length information.
 */
export function timingSafeSecretEquals(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !provided || !expected) return false;
  return timingSafeEqual(digestOf(provided), digestOf(expected));
}

/**
 * Create the stateless Grok channel authenticator from environment config.
 * @param {{ secret?: string | null, log?: (msg: string) => void }} [opts]
 */
export function createGrokChannelAuth({ secret = null, log = () => {} } = {}) {
  const raw = typeof secret === 'string' ? secret.trim() : '';
  const normalized = normalizeGrokChannelSecret(raw);
  if (raw && !normalized) {
    log(`GROK_CHANNEL_SECRET ignored (must be at least ${MIN_CHANNEL_SECRET_LENGTH} characters)`);
  }
  const expectedDigest = normalized ? digestOf(normalized) : null;

  const isGrokRequest = (req) => {
    if (!expectedDigest || !req) return false;
    const presented = extractGrokChannelSecret(req);
    if (!presented) return false;
    return timingSafeEqual(digestOf(presented), expectedDigest);
  };

  /**
   * Optional opaque caller token forwarded by Grok (`X-Dota2ai-Channel-User`) for irreversible
   * HLL DAU estimation in `usageStats.js` (never persisted raw; ADR-003).
   */
  const userTokenOf = (req) => {
    if (!isGrokRequest(req)) return null;
    const rawUser = firstHeaderValue(req?.headers, GROK_USER_HEADER);
    if (!rawUser || !USER_TOKEN_RE.test(rawUser)) return null;
    return `grok:${rawUser}`;
  };

  return Object.freeze({
    enabled: Boolean(expectedDigest),
    isGrokRequest,
    userTokenOf,
  });
}
