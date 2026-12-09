/**
 * Zero-PII stateless HMAC-signed Chat Turn Manifest (Phase C / PR-C2, ADR-003).
 *
 * Enables multi-turn follow-up verification across Web, MCP, CLI, and DSH WITHOUT
 * storing any server-side user sessions or account PII:
 * - After each verified chat turn, the server signs the deterministic read-only tool
 *   calls (`[{ name, args }]`, strictly excluding `web_search`) bound to `(matchId, hero, sourceMode)`
 *   plus an expiry timestamp (`exp`), and returns the opaque token `turn_manifest`.
 * - On follow-up turns, the client echoes prior `history[].turn_manifest` tokens back.
 * - The server verifies the HMAC in constant time, verifies match/hero/sourceMode/expiry
 *   bindings, deduplicates allowlisted read-only tool calls under a hard cap
 *   (`MAX_REPLAY_CALLS_TOTAL`), and deterministically replays them against the same
 *   replay trace / OpenDota match to reconstruct trusted prior-turn facts for `verifyText`.
 * - Tampered, forged, expired, cross-match, or cross-hero tokens are safely ignored
 *   (never throwing and never admitting untrusted facts).
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const CHAT_MANIFEST_VERSION = 1;
export const MAX_MANIFEST_CALLS_PER_TURN = 8;
export const MAX_REPLAY_CALLS_TOTAL = 16;
export const MAX_MANIFEST_TOKEN_CHARS = 4096;
export const DEFAULT_MANIFEST_TTL_SEC = 6 * 3600;

/** Tools that are never deterministic / never replayed across turns. */
export const NON_REPLAYABLE_CHAT_TOOLS = Object.freeze(new Set(['web_search', 'submit_review', 'submit_player_review']));

const VALID_MANIFEST_SOURCE_MODES = new Set(['replay', 'opendota_parsed_only', 'patch_advisor', 'player_coach']);
const normalizeSourceMode = (v) => (typeof v === 'string' && VALID_MANIFEST_SOURCE_MODES.has(v) ? v : 'replay');

let processDefaultSecret = null;

/**
 * Resolve a stable HMAC signing secret across server processes/restarts.
 * Priority:
 *   1. Explicit `CHAT_MANIFEST_SECRET` or `AGENT_HMAC_SECRET` (>= 16 chars)
 *   2. Domain-separated HMAC derivation from an existing shared server-deployed secret
 *      (`STEAM_RETRIEVER_SECRET`, `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `STEAM_WEB_API_KEY`)
 *      so multi-instance Cloud Run deploys verify manifests across restarts/instances without
 *      ever exposing or directly reusing raw provider keys.
 *   3. `null` (caller falls back to a process-ephemeral random 32-byte key in bare local/test mode).
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string | null}
 */
export function resolveChatManifestSecret(env = process.env) {
  const explicit = String(env?.CHAT_MANIFEST_SECRET || env?.AGENT_HMAC_SECRET || '').trim();
  if (explicit.length >= 16) return explicit;
  const fallbackNames = ['STEAM_RETRIEVER_SECRET', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'STEAM_WEB_API_KEY'];
  for (const keyName of fallbackNames) {
    const raw = String(env?.[keyName] ?? '').trim();
    if (raw.length >= 16) {
      return createHmac('sha256', 'dota2ai:chat-manifest-key:v1').update(`${keyName}:${raw}`).digest('hex');
    }
  }
  return null;
}

function resolveSecret(secret) {
  if (typeof secret === 'string' && secret.length >= 16) return secret;
  const stable = resolveChatManifestSecret(process.env);
  if (stable) return stable;
  if (!processDefaultSecret) processDefaultSecret = randomBytes(32).toString('hex');
  return processDefaultSecret;
}

function stableJson(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(stableJson).join(',')}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(val[k])}`).join(',')}}`;
}

function sanitizeArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {};
  try {
    const cloned = JSON.parse(JSON.stringify(args));
    return cloned && typeof cloned === 'object' && !Array.isArray(cloned) ? cloned : {};
  } catch {
    return {};
  }
}

function signB64(payloadB64, secret) {
  return createHmac('sha256', resolveSecret(secret))
    .update(`v${CHAT_MANIFEST_VERSION}.${payloadB64}`)
    .digest('base64url');
}

/**
 * Filter a turn's transcript/tool calls down to unique, bounded, deterministic allowlisted calls.
 * @param {Array<{ name?: string, args?: any }>} calls
 * @param {Set<string> | null} [allowedTools]
 */
export function filterReplayableCalls(calls, allowedTools = null) {
  if (!Array.isArray(calls)) return [];
  const seen = new Set();
  const out = [];
  for (const c of calls) {
    const name = typeof c?.name === 'string' ? c.name.trim() : '';
    if (!name || NON_REPLAYABLE_CHAT_TOOLS.has(name)) continue;
    if (allowedTools && !allowedTools.has(name)) continue;
    const args = sanitizeArgs(c?.args);
    const sig = `${name}:${stableJson(args)}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ n: name, a: args });
    if (out.length >= MAX_MANIFEST_CALLS_PER_TURN) break;
  }
  return out;
}

/**
 * Sign a stateless turn manifest token bound to `(matchId, hero, sourceMode)`.
 * Returns `null` when there are no deterministic calls to record or the token exceeds size limits.
 *
 * @param {{ matchId: string | number, hero: string, sourceMode?: 'replay' | 'opendota_parsed_only', calls: Array<{ name?: string, args?: any }>, allowedTools?: Set<string> | null, secret?: string, now?: () => number, ttlSec?: number }} opts
 * @returns {string | null}
 */
export function signTurnManifest({
  matchId,
  hero,
  sourceMode = 'replay',
  calls = [],
  allowedTools = null,
  secret,
  now = Date.now,
  ttlSec = DEFAULT_MANIFEST_TTL_SEC,
}) {
  const m = matchId != null ? String(matchId).trim() : '';
  const h = typeof hero === 'string' ? hero.trim() : '';
  if (!m || !h) return null;
  const filtered = filterReplayableCalls(calls, allowedTools);
  if (!filtered.length) return null;
  const exp = Math.floor(now() / 1000) + Math.max(60, Math.floor(ttlSec));
  const payload = {
    v: CHAT_MANIFEST_VERSION,
    m,
    h,
    s: normalizeSourceMode(sourceMode),
    c: filtered,
    exp,
  };
  let compactCalls = filtered;
  let token = '';
  while (compactCalls.length > 0) {
    const body = Buffer.from(JSON.stringify({ ...payload, c: compactCalls }), 'utf8').toString('base64url');
    const mac = signB64(body, secret);
    token = `v${CHAT_MANIFEST_VERSION}.${body}.${mac}`;
    if (token.length <= MAX_MANIFEST_TOKEN_CHARS) return token;
    compactCalls = compactCalls.slice(0, -1);
  }
  return null;
}

/**
 * Verify a client-echoed `turn_manifest` token in constant time against `(matchId, hero, sourceMode)`.
 *
 * @param {string} token
 * @param {{ matchId: string | number, hero: string, sourceMode?: 'replay' | 'opendota_parsed_only', allowedTools?: Set<string> | null, secret?: string, now?: () => number }} expected
 * @returns {{ ok: true, calls: Array<{ name: string, args: Record<string, any> }> } | { ok: false, reason: string }}
 */
export function verifyTurnManifest(token, {
  matchId,
  hero,
  sourceMode = 'replay',
  allowedTools = null,
  secret,
  now = Date.now,
}) {
  if (typeof token !== 'string' || !token || token.length > MAX_MANIFEST_TOKEN_CHARS) {
    return { ok: false, reason: 'invalid_token' };
  }
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== `v${CHAT_MANIFEST_VERSION}`) {
    return { ok: false, reason: 'invalid_format' };
  }
  const [, payloadB64, sigB64] = parts;
  if (!payloadB64 || !sigB64) return { ok: false, reason: 'invalid_format' };
  const expectedSig = signB64(payloadB64, secret);
  const a = Buffer.from(sigB64, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: 'invalid_signature' };
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
  if (!parsed || typeof parsed !== 'object' || parsed.v !== CHAT_MANIFEST_VERSION) {
    return { ok: false, reason: 'invalid_payload' };
  }
  const expectedMatch = matchId != null ? String(matchId).trim() : '';
  const expectedHero = typeof hero === 'string' ? hero.trim() : '';
  const expectedSource = normalizeSourceMode(sourceMode);
  if (String(parsed.m ?? '') !== expectedMatch) return { ok: false, reason: 'match_mismatch' };
  if (String(parsed.h ?? '') !== expectedHero) return { ok: false, reason: 'hero_mismatch' };
  if (String(parsed.s ?? '') !== expectedSource) return { ok: false, reason: 'source_mode_mismatch' };
  const nowSec = Math.floor(now() / 1000);
  if (!Number.isFinite(parsed.exp) || parsed.exp <= nowSec) return { ok: false, reason: 'expired' };
  if (!Array.isArray(parsed.c) || parsed.c.length > MAX_MANIFEST_CALLS_PER_TURN) {
    return { ok: false, reason: 'invalid_calls' };
  }
  const calls = [];
  for (const item of parsed.c) {
    const name = typeof item?.n === 'string' ? item.n.trim() : '';
    if (!name || NON_REPLAYABLE_CHAT_TOOLS.has(name)) return { ok: false, reason: 'disallowed_tool' };
    if (allowedTools && !allowedTools.has(name)) return { ok: false, reason: 'disallowed_tool' };
    if (item.a != null && (typeof item.a !== 'object' || Array.isArray(item.a))) {
      return { ok: false, reason: 'invalid_args' };
    }
    calls.push({ name, args: sanitizeArgs(item.a) });
  }
  return { ok: true, calls };
}

/**
 * Extract deduplicated, capped allowlisted replay calls from prior chat turns' signed manifests.
 *
 * @param {Array<{ turn_manifest?: string | null }>} history
 * @param {{ matchId: string | number, hero: string, sourceMode?: 'replay' | 'opendota_parsed_only', allowedTools?: Set<string> | null, secret?: string, now?: () => number, maxTotal?: number }} opts
 */
export function collectReplayCallsFromHistory(history, {
  matchId,
  hero,
  sourceMode = 'replay',
  allowedTools = null,
  secret,
  now = Date.now,
  maxTotal = MAX_REPLAY_CALLS_TOTAL,
}) {
  if (!Array.isArray(history) || !history.length) return [];
  const cap = Math.max(0, Math.min(MAX_REPLAY_CALLS_TOTAL, Math.floor(maxTotal)));
  const seen = new Set();
  const out = [];
  for (const h of history) {
    const token = typeof h?.turn_manifest === 'string' ? h.turn_manifest.trim() : '';
    if (!token) continue;
    const verified = verifyTurnManifest(token, { matchId, hero, sourceMode, allowedTools, secret, now });
    if (!verified.ok) continue;
    for (const c of verified.calls) {
      const key = `${c.name}:${stableJson(c.args)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(c);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

/**
 * Sign a compact HMAC proof over a server-verified BYOK review (`checkedPart(review)`)
 * bound to `(matchId, hero, sourceMode)` + expiry, so Web BYOK Match Chat can carry the
 * verified review context without storing anything server-side (ADR-003) and without ever
 * trusting unsigned client review JSON.
 */
export function signReviewContext({
  matchId,
  hero,
  sourceMode = 'replay',
  checkedReview,
  secret,
  now = Date.now,
  ttlSec = DEFAULT_MANIFEST_TTL_SEC,
}) {
  const m = matchId != null ? String(matchId).trim() : '';
  const h = typeof hero === 'string' ? hero.trim() : '';
  if (!m || !h || !checkedReview || typeof checkedReview !== 'object' || Array.isArray(checkedReview)) return null;
  const exp = Math.floor(now() / 1000) + Math.max(60, Math.floor(ttlSec));
  const digest = createHmac('sha256', resolveSecret(secret))
    .update(JSON.stringify(['rev.v1', m, h, normalizeSourceMode(sourceMode), exp, stableJson(checkedReview)]))
    .digest('base64url');
  return `r1.${exp}.${digest}`;
}

/**
 * Verify a client-supplied BYOK review signature in constant time against `(matchId, hero, sourceMode)`
 * and the exact `checkedPart(review)` content.
 */
export function verifyReviewContext(token, {
  matchId,
  hero,
  sourceMode = 'replay',
  checkedReview,
  secret,
  now = Date.now,
}) {
  if (typeof token !== 'string' || !token || token.length > 256) return false;
  if (!checkedReview || typeof checkedReview !== 'object' || Array.isArray(checkedReview)) return false;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'r1') return false;
  const exp = Number(parts[1]);
  const sig = parts[2];
  if (!Number.isSafeInteger(exp) || exp <= Math.floor(now() / 1000) || !sig) return false;
  const m = matchId != null ? String(matchId).trim() : '';
  const h = typeof hero === 'string' ? hero.trim() : '';
  if (!m || !h) return false;
  const expected = createHmac('sha256', resolveSecret(secret))
    .update(JSON.stringify(['rev.v1', m, h, normalizeSourceMode(sourceMode), exp, stableJson(checkedReview)]))
    .digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
