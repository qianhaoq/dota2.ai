/**
 * Full-channel usage telemetry & public monitoring aggregator (`GET /api/stats`).
 *
 * Tracks visits (PV), usage counts by channel & action, and unique users / DAU / WAU
 * across every dota2.ai surface:
 *   - web        website standard / free quota
 *   - byok       website with caller's own DeepSeek API key (never reads/logs key text)
 *   - dsh        DeepSeek Harness desktop/web plugin (`@qianhaoq/dsh-dota2ai`)
 *   - grok       authenticated Grok Bot dedicated `/mcp` channel (`GROK_CHANNEL_SECRET`)
 *   - remote_mcp hosted Streamable HTTP MCP (`/mcp`)
 *   - local_mcp  local stdio MCP server (`@dota2ai/mcp`)
 *   - cli        terminal CLI (`dota2ai`)
 *   - http_api   direct HTTP API callers (`/api/agent/*`, `/api/patch/*`)
 *
 * Privacy (ADR-003):
 *   - Zero raw IP addresses, zero Steam IDs, zero API keys, and zero raw user hashes
 *     are ever persisted. Distinct user counts (DAU / WAU / window unique users) use
 *     irreversible HyperLogLog sketches (p=10, 1024 registers) stored in compact sparse
 *     or dense base64 form. Sketches are CRDT-mergeable (element-wise max) across both
 *     Cloud Run instances (via GCS CAS `putIfMatch`) and multi-day windows.
 *   - Internal runs (`?internal=1` or `X-Dota2ai-Internal: 1`) are excluded from public
 *     visitor metrics.
 */
import express from 'express';
import { createHmac } from 'node:crypto';
import { asyncHandler } from './asyncHandler.js';
import { createSlidingWindowLimiter } from './rateLimiter.js';
import { rateLimitKey } from './rateLimitKey.js';
import { normalizeAnalyticsAnonId } from './analyticsEvents.js';

export const USAGE_STATS_SCHEMA = 'dota2.ai/usage-stats@1';
export const USAGE_DAY_SCHEMA = 'dota2.ai/usage-day@1';

export const USAGE_CHANNELS = Object.freeze([
  'web',
  'byok',
  'dsh',
  'grok',
  'remote_mcp',
  'local_mcp',
  'cli',
  'http_api',
]);

export const USAGE_ACTIONS = Object.freeze([
  'reviews',
  'chats',
  'parses',
  'lookups',
]);

export const TRACKED_PAGES = Object.freeze([
  'home',
  'match',
  'player',
  'patch',
  'pve',
  'developers',
  'community',
  'stats',
  'other',
]);

/**
 * The web funnel's steps. Each is kept two ways per day: how often the event came (`funnel`), and a sketch of
 * which browsers sent it (`funnel_users`) — the same browser asking five times, or being refused and asking
 * again, is five events and one browser. Read as people, the event counts mislead: on the day no model had
 * credit, requests doubled in a day while two reviews were written (#753). `review_refused`: turned away by a
 * rate limit or the daily allowance.
 * `return_visit`: back on a later day than the browser's first (the event is also sent for a new session on the
 * first day, which is not coming back and is not counted as the step).
 */
export const FUNNEL_KEYS = Object.freeze([
  'match_opened',
  'review_requested',
  'review_refused',
  'review_ready',
  'chat_asked',
  'report_shared',
  'return_visit',
]);

const CHANNEL_SET = new Set(USAGE_CHANNELS);
const ACTION_SET = new Set(USAGE_ACTIONS);
const PAGE_SET = new Set(TRACKED_PAGES);
const FUNNEL_SET = new Set(FUNNEL_KEYS);

export const HLL_PRECISION = 10;
export const HLL_REGISTERS = 1 << HLL_PRECISION; // 1024
const HLL_MASK = HLL_REGISTERS - 1;
const HLL_ALPHA = 0.7213 / (1 + 1.079 / HLL_REGISTERS);
const HLL_SPARSE_MAX = 128;

export const ALLOWED_WINDOWS = Object.freeze([7, 14, 30, 90]);
export const MAX_WINDOW_DAYS = 90;

/** Format UTC day `YYYY-MM-DD`. */
export function utcDay(ms = Date.now()) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Generate an ascending list of `days` UTC day strings ending at `endMs`. */
export function utcDayRange(days, endMs = Date.now()) {
  const count = Math.max(1, Math.min(MAX_WINDOW_DAYS, Math.trunc(days)));
  const endDate = new Date(endMs);
  const baseUtc = Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate());
  const out = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    out.push(new Date(baseUtc - i * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
}

/**
 * Create an empty 1024-register HyperLogLog sketch.
 * @returns {Uint8Array}
 */
export function createHll() {
  return new Uint8Array(HLL_REGISTERS);
}

/**
 * Feed a value into an HLL sketch using keyed HMAC-SHA256.
 * Never persists the input or digest — only updates one register's max rank.
 * @param {Uint8Array} regs
 * @param {string} value
 * @param {string} salt
 */
export function hllAdd(regs, value, salt) {
  if (!value || typeof value !== 'string') return;
  const digest = createHmac('sha256', salt).update(value).digest();
  // Use 64 bits: top 10 bits = bucket index, remaining 54 bits = leading zero count + 1.
  const hi = digest.readUInt32BE(0);
  const lo = digest.readUInt32BE(4);
  const bucket = (hi >>> (32 - HLL_PRECISION)) & HLL_MASK;
  const remHi = (hi << HLL_PRECISION) >>> 0;
  let lz;
  if (remHi !== 0) {
    lz = Math.clz32(remHi);
  } else {
    const hiBits = 32 - HLL_PRECISION; // 22
    lz = lo !== 0 ? hiBits + Math.clz32(lo) : hiBits + 32;
  }
  const rank = Math.min(63, lz + 1);
  if (rank > regs[bucket]) regs[bucket] = rank;
}

/**
 * Merge `src` into `dst` in-place (monotone element-wise max).
 * @param {Uint8Array} dst
 * @param {Uint8Array | null | undefined} src
 * @returns {Uint8Array}
 */
export function hllMerge(dst, src) {
  if (!src) return dst;
  const len = Math.min(dst.length, src.length);
  for (let i = 0; i < len; i += 1) {
    if (src[i] > dst[i]) dst[i] = src[i];
  }
  return dst;
}

/**
 * Estimate cardinality from an HLL sketch (Linear Counting for low N, standard HLL above).
 * @param {Uint8Array | null | undefined} regs
 * @returns {number}
 */
export function hllCount(regs) {
  if (!regs || regs.length !== HLL_REGISTERS) return 0;
  let zeros = 0;
  let invSum = 0;
  for (let i = 0; i < HLL_REGISTERS; i += 1) {
    const r = regs[i];
    if (r === 0) {
      zeros += 1;
      invSum += 1;
    } else {
      invSum += 2 ** -r;
    }
  }
  if (zeros === HLL_REGISTERS) return 0;
  const raw = (HLL_ALPHA * HLL_REGISTERS * HLL_REGISTERS) / invSum;
  if (raw <= 2.5 * HLL_REGISTERS && zeros > 0) {
    return Math.round(HLL_REGISTERS * Math.log(HLL_REGISTERS / zeros));
  }
  return Math.round(raw);
}

/**
 * Serialize an HLL sketch compactly:
 *   - empty: null
 *   - <= 128 non-zero buckets: { s: [[bucket, rank], ...] }
 *   - > 128 non-zero buckets: { d: "<base64>" }
 */
export function serializeHll(regs) {
  if (!regs || regs.length !== HLL_REGISTERS) return null;
  const pairs = [];
  for (let i = 0; i < HLL_REGISTERS; i += 1) {
    if (regs[i] > 0) pairs.push([i, regs[i]]);
  }
  if (pairs.length === 0) return null;
  if (pairs.length <= HLL_SPARSE_MAX) return { s: pairs };
  return { d: Buffer.from(regs).toString('base64') };
}

/**
 * Deserialize an HLL sketch from its compact JSON form.
 * @returns {Uint8Array}
 */
export function deserializeHll(encoded) {
  const regs = createHll();
  if (!encoded || typeof encoded !== 'object') return regs;
  if (Array.isArray(encoded.s)) {
    for (const pair of encoded.s) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      const idx = Number(pair[0]);
      const rank = Number(pair[1]);
      if (Number.isInteger(idx) && idx >= 0 && idx < HLL_REGISTERS && Number.isInteger(rank) && rank > 0 && rank <= 63) {
        if (rank > regs[idx]) regs[idx] = rank;
      }
    }
    return regs;
  }
  if (typeof encoded.d === 'string' && encoded.d.length > 0) {
    try {
      const buf = Buffer.from(encoded.d, 'base64');
      const len = Math.min(HLL_REGISTERS, buf.length);
      for (let i = 0; i < len; i += 1) {
        regs[i] = Math.min(63, buf[i]);
      }
    } catch {
      // Ignore corrupt sketch bytes; start clean.
    }
  }
  return regs;
}

function emptyActions() {
  return { reviews: 0, chats: 0, parses: 0, lookups: 0 };
}

/**
 * The steps and the page that began to be counted together with the per-step sketches (#753). A day's record
 * without the sketches was written, at least in part, by a revision that did not count them: what it holds for
 * them is nothing, or a part of a day. That is not known, which is not zero — such a day is left out of their sums.
 */
const COUNTED_WITH_SKETCHES = Object.freeze({ funnel: Object.freeze(['review_refused', 'return_visit']), pages: Object.freeze(['pve']) });

/** One empty sketch per funnel step: which browsers reached it. */
function emptyFunnelUsers() {
  const by = {};
  for (const f of FUNNEL_KEYS) by[f] = createHll();
  return by;
}

function createEmptyDayState(day) {
  const channels = {};
  for (const ch of USAGE_CHANNELS) {
    channels[ch] = {
      uses: 0,
      visits: 0,
      actions: emptyActions(),
      users: createHll(),
    };
  }
  const pages = {};
  for (const p of TRACKED_PAGES) pages[p] = 0;
  const funnel = {};
  for (const f of FUNNEL_KEYS) funnel[f] = 0;
  return {
    day,
    visits: 0,
    uses: 0,
    users: createHll(),
    channels,
    pages,
    sources: {},
    funnel,
    funnelUsers: emptyFunnelUsers(),
    dirty: false,
    pendingOps: 0,
  };
}

function validSketch(value) {
  if (value === null) return true;
  if (Array.isArray(value?.s)) {
    return value.s.every((pair) => Array.isArray(pair) && pair.length === 2 &&
      Number.isInteger(pair[0]) && pair[0] >= 0 && pair[0] < HLL_REGISTERS &&
      Number.isInteger(pair[1]) && pair[1] > 0 && pair[1] <= 63);
  }
  if (typeof value?.d !== 'string') return false;
  const bytes = Buffer.from(value.d, 'base64');
  return bytes.length === HLL_REGISTERS && bytes.every((rank) => rank <= 63);
}

/** A day's per-step sketches as stored: absent (a record written before they were kept), or one valid sketch a step. */
function validFunnelUsers(value) {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.entries(value).every(([step, sketch]) => !FUNNEL_SET.has(step) || validSketch(sketch));
}

function hydrateDayDoc(day, doc) {
  const state = createEmptyDayState(day);
  if (doc == null) return state;
  if (doc.schema !== USAGE_DAY_SCHEMA || doc.day !== day || !doc.channels ||
      typeof doc.channels !== 'object' || Array.isArray(doc.channels) ||
      !Number.isSafeInteger(doc.uses) || !Number.isSafeInteger(doc.visits) ||
      !validSketch(doc.users) || !Object.values(doc.channels).every((channel) => validSketch(channel?.users)) ||
      !validFunnelUsers(doc.funnel_users)) {
    throw new Error('invalid_usage_day');
  }
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Math.trunc(Number(v)) : 0);
  state.visits = num(doc.visits);
  state.uses = num(doc.uses);
  state.users = deserializeHll(doc.users);
  if (doc.channels && typeof doc.channels === 'object') {
    for (const ch of USAGE_CHANNELS) {
      const c = doc.channels[ch];
      if (!c || typeof c !== 'object') continue;
      state.channels[ch].uses = num(c.uses);
      state.channels[ch].visits = num(c.visits);
      for (const act of USAGE_ACTIONS) {
        state.channels[ch].actions[act] = num(c.actions?.[act]);
      }
      state.channels[ch].users = deserializeHll(c.users);
    }
  }
  if (doc.pages && typeof doc.pages === 'object') {
    for (const p of TRACKED_PAGES) state.pages[p] = num(doc.pages[p]);
  }
  if (doc.sources && typeof doc.sources === 'object') {
    for (const [k, v] of Object.entries(doc.sources)) {
      if (/^[a-z0-9_-]{1,24}$/.test(k)) {
        const n = num(v);
        if (n > 0) state.sources[k] = n;
      }
    }
  }
  if (doc.funnel && typeof doc.funnel === 'object') {
    for (const f of FUNNEL_KEYS) state.funnel[f] = num(doc.funnel[f]);
  }
  // A record without the sketches was written before they were kept (or by a revision that does not know them):
  // which browsers reached each step that day is not known, which is not "none did".
  if (doc.funnel_users === undefined) state.funnelUsers = null;
  else for (const f of FUNNEL_KEYS) if (f in doc.funnel_users) state.funnelUsers[f] = deserializeHll(doc.funnel_users[f]);
  return state;
}

function serializeDayState(state) {
  const channels = {};
  for (const ch of USAGE_CHANNELS) {
    const c = state.channels[ch];
    channels[ch] = {
      uses: c.uses,
      visits: c.visits,
      actions: { ...c.actions },
      users: serializeHll(c.users),
    };
  }
  return {
    schema: USAGE_DAY_SCHEMA,
    day: state.day,
    visits: state.visits,
    uses: state.uses,
    users: serializeHll(state.users),
    channels,
    pages: { ...state.pages },
    sources: { ...state.sources },
    funnel: { ...state.funnel },
    ...(state.funnelUsers ? { funnel_users: Object.fromEntries(FUNNEL_KEYS.map((f) => [f, serializeHll(state.funnelUsers[f])])) } : {}),
  };
}

function mergeDayStates(target, delta) {
  target.visits += delta.visits;
  target.uses += delta.uses;
  hllMerge(target.users, delta.users);
  for (const ch of USAGE_CHANNELS) {
    const tc = target.channels[ch];
    const dc = delta.channels[ch];
    tc.uses += dc.uses;
    tc.visits += dc.visits;
    for (const act of USAGE_ACTIONS) {
      tc.actions[act] += dc.actions[act];
    }
    hllMerge(tc.users, dc.users);
  }
  for (const p of TRACKED_PAGES) {
    target.pages[p] = (target.pages[p] ?? 0) + (delta.pages[p] ?? 0);
  }
  for (const [src, count] of Object.entries(delta.sources)) {
    target.sources[src] = (target.sources[src] ?? 0) + count;
  }
  for (const f of FUNNEL_KEYS) {
    target.funnel[f] = (target.funnel[f] ?? 0) + (delta.funnel[f] ?? 0);
  }
  // Sketches kept for only part of a day undercount it: the day stays unknown rather than read low.
  if (target.funnelUsers && delta.funnelUsers) for (const f of FUNNEL_KEYS) hllMerge(target.funnelUsers[f], delta.funnelUsers[f]);
  else target.funnelUsers = null;
  return target;
}

function dayHasAnyActivity(state) {
  if (!state) return false;
  if (state.visits > 0 || state.uses > 0) return true;
  if (hllCount(state.users) > 0) return true;
  for (const f of FUNNEL_KEYS) {
    if ((state.funnel[f] ?? 0) > 0) return true;
  }
  return false;
}

/**
 * Determine if an HTTP request is marked as internal testing/owner traffic.
 * @param {{ headers?: Record<string, string | string[] | undefined> }} req
 */
export function isInternalRequest(req) {
  const raw = req?.headers?.['x-dota2ai-internal'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  return String(val ?? '').trim() === '1';
}

/**
 * Normalize the optional `X-Dota2ai-Client` header to a whitelisted channel, or null.
 * @param {unknown} raw
 */
export function normalizeClientHeader(raw) {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const s = typeof val === 'string' ? val.trim().toLowerCase() : '';
  if (s === 'grok') return null; // `grok` requires authenticated GROK_CHANNEL_SECRET on /mcp
  if (s === 'stdio_mcp') return 'local_mcp';
  if (s === 'native_dsh') return 'dsh';
  return CHANNEL_SET.has(s) ? s : null;
}

/**
 * Infer the usage channel of an API request (`web`, `byok`, `dsh`, `grok`, `remote_mcp`, `local_mcp`, `cli`, `http_api`).
 * Never reads or logs API key text — only checks whether `X-Byok-Api-Key` or `X-DeepSeek-Api-Key` is non-empty.
 * @param {{ method?: string, path?: string, originalUrl?: string, headers?: Record<string, string | string[] | undefined> }} req
 * @param {{ isGrokRequest?: (req: object) => boolean }} [opts]
 */
export function detectRequestChannel(req, { isGrokRequest } = {}) {
  const headers = req?.headers ?? {};
  const pathname = String(req?.path || req?.originalUrl || '').split('?')[0];
  if (pathname === '/mcp' || pathname.startsWith('/mcp/')) {
    if (typeof isGrokRequest === 'function' && isGrokRequest(req)) return 'grok';
    return 'remote_mcp';
  }

  const nonEmptyHeader = (val) => (typeof val === 'string'
    ? val.trim().length > 0
    : Array.isArray(val) && val.some((v) => String(v).trim().length > 0));
  const hasByokHeader = nonEmptyHeader(headers['x-byok-api-key']) || nonEmptyHeader(headers['x-deepseek-api-key']);
  if (hasByokHeader || /\/review\/byok\/?$/.test(pathname)) return 'byok';

  const explicit = normalizeClientHeader(headers['x-dota2ai-client']);
  if (explicit) return explicit;

  // Browser same-origin indicators distinguish website visitors from raw HTTP API scripts.
  const secFetchSite = String(headers['sec-fetch-site'] ?? '').trim().toLowerCase();
  if (secFetchSite === 'same-origin' || secFetchSite === 'same-site') return 'web';

  const host = String(headers.host ?? '').trim().toLowerCase();
  const originOrRef = String(headers.origin || headers.referer || '').trim();
  if (host && originOrRef) {
    try {
      if (new URL(originOrRef).host.toLowerCase() === host) return 'web';
    } catch { /* ignore malformed origin */ }
  }
  if (normalizeAnalyticsAnonId(Array.isArray(headers['x-dota2ai-anon']) ? headers['x-dota2ai-anon'][0] : headers['x-dota2ai-anon'])) {
    return 'web';
  }
  return 'http_api';
}

/**
 * Classify a server API request into a usage action (`reviews` | `chats` | `parses` | `lookups`),
 * or `null` if it is a polling/health/internal endpoint that should not inflate usage counts.
 * @param {string} method
 * @param {string} pathname
 * @param {unknown} [body]
 * @returns {'reviews' | 'chats' | 'parses' | 'lookups' | null}
 */
export function classifyApiRequest(method, pathname, body = null) {
  const m = String(method || '').toUpperCase();
  const p = String(pathname || '').split('?')[0];

  // Remote MCP JSON-RPC calls: count only actual `tools/call` invocations, not discovery/init probes.
  // `replay_review` is instrumented at actual parse/review start (via `instrumentMcpReplayApi`) so
  // progress polls (`parsing` / `reviewing`) do not inflate review counts.
  if (p === '/mcp' && m === 'POST') {
    const rpcMethod = body && typeof body === 'object' ? body.method : null;
    if (rpcMethod !== 'tools/call') return null;
    const tool = String(body?.params?.name ?? '');
    if (tool === 'replay_review') return null;
    if (tool === 'replay_ask') return 'chats';
    return 'lookups';
  }

  // Review agent API routes.
  if (p.startsWith('/api/agent/')) {
    if (m === 'POST') {
      if (/^\/api\/agent\/\d+\/review(?:\/byok)?$/.test(p)) return 'reviews';
      if (/^\/api\/agent\/\d+\/chat$/.test(p)) return 'chats';
      if (/^\/api\/agent\/players\/[^/]+\/coach$/.test(p)) return 'chats';
      if (/^\/api\/agent\/\d+\/(?:prepare|prepare-uploaded)$/.test(p)) return 'parses';
      if (/^\/api\/agent\/\d+\/team-audit(?:\/stream)?$/.test(p)) return 'lookups';
      return null;
    }
    if (m === 'GET') {
      // Do NOT count high-frequency polling endpoints (/api/agent/:id, /api/agent/:id/review, /evidence, /moment, /track).
      if (/^\/api\/agent\/\d+\/scoreboard$/.test(p)) return 'lookups';
      if (/^\/api\/agent\/\d+\/trace$/.test(p)) return 'lookups';
      if (/^\/api\/agent\/matchup$/.test(p)) return 'lookups';
      if (/^\/api\/agent\/wiki$/.test(p)) return 'lookups';
      if (/^\/api\/agent\/mechanics$/.test(p)) return 'lookups';
      if (/^\/api\/agent\/players\/[^/]+\/(?:recent|trends|dossier)$/.test(p)) return 'lookups';
      return null;
    }
  }

  if (m === 'POST' && (p === '/api/pve/chat' || p === '/api/pve/guide')) return 'chats';
  if (m === 'GET' && /^\/api\/pve\/matches\/\d+$/.test(p)) return 'lookups';

  // Patch advisor routes.
  if (p.startsWith('/api/patch')) {
    if (m === 'POST' && p === '/api/patch/chat') return 'chats';
    if (m === 'GET' && /^\/api\/patch\/hero\/[^/]+$/.test(p)) return 'lookups';
    return null;
  }

  // Legacy parse request endpoint.
  if (m === 'POST' && /^\/api\/review\/\d+\/parse-request$/.test(p)) return 'parses';

  return null;
}

/**
 * Resolve a non-PII user token for HLL ingestion from an HTTP request.
 * Prefers `X-Dota2ai-Anon` (same random anonymous UUID as `/api/events`) so web visits and
 * web/BYOK API calls deduplicate cleanly; falls back to `caller:<rateLimitKey(ip)>`.
 */
export function resolveUserToken(req, resolveClientIp, explicitAnonId = null) {
  const fromArg = normalizeAnalyticsAnonId(explicitAnonId);
  if (fromArg) return `anon:${fromArg}`;
  const rawHeader = req?.headers?.['x-dota2ai-anon'];
  const fromHeader = normalizeAnalyticsAnonId(Array.isArray(rawHeader) ? rawHeader[0] : rawHeader);
  if (fromHeader) return `anon:${fromHeader}`;
  if (typeof resolveClientIp === 'function' && req) {
    const ip = resolveClientIp(req);
    if (ip) return `caller:${rateLimitKey(ip)}`;
  }
  return null;
}

/**
 * Create the usage telemetry & public dashboard service.
 *
 * @param {{
 *   store?: { get: Function, put: Function, readStrict?: Function, getWithMeta?: Function, putIfMatch?: Function } | null,
 *   storageKind?: 'gcs' | 'file' | 'memory',
 *   salt?: string,
 *   now?: () => number,
 *   flushIntervalMs?: number,
 *   flushThreshold?: number,
 *   cacheTtlMs?: number,
 *   log?: (msg: string) => void,
 * }} [options]
 */
export function createUsageStatsService(options = {}) {
  const store = options.store ?? null;
  const storageKind = options.storageKind ?? (store ? 'file' : 'memory');
  const salt = String(options.salt || 'dota2ai-usage-v1');
  const now = options.now ?? (() => Date.now());
  const flushIntervalMs = options.flushIntervalMs ?? 30_000;
  const flushThreshold = options.flushThreshold ?? 50;
  const cacheTtlMs = options.cacheTtlMs ?? 30_000;
  const log = options.log ?? (() => {});

  const hasCas = Boolean(store && typeof store.getWithMeta === 'function' && typeof store.putIfMatch === 'function');
  const dayKey = (day) => `day-${day}.json`;
  const read = (key) => store.readStrict ? store.readStrict(key) : store.get(key);
  const reads = new Map();
  let revision = 0;

  /** Unflushed deltas keyed by UTC day (`YYYY-MM-DD`). */
  const pending = new Map();
  /** In-memory store fallback when `store` is null. */
  const memoryDays = new Map();
  /** Short-lived read cache for `GET /api/stats`. */
  const summaryCache = new Map();
  // Reuse immutable stored snapshots across overlapping windows. Never cache pending
  // deltas here: today's flush should not force another 89 historical reads.
  const history = new Map();

  let flushInFlight = null;
  let lastFlushAt = 0;

  function getPending(day) {
    let state = pending.get(day);
    if (!state) {
      state = createEmptyDayState(day);
      pending.set(day, state);
      // Retain full reporting window in memory-only mode; bound pending buffer when backed by store.
      const maxPending = store ? 14 : MAX_WINDOW_DAYS + 5;
      if (pending.size > maxPending) {
        const oldest = [...pending.keys()].sort()[0];
        if (oldest && oldest !== day) pending.delete(oldest);
      }
    }
    return state;
  }

  function maybeScheduleFlush(state) {
    if (!store) return;
    if (state.pendingOps >= flushThreshold && !flushInFlight) {
      void flush();
    }
  }

  /**
   * Record one usage action (e.g., review, chat, parse, lookup) or visit on a channel.
   * Synchronous, zero I/O on the hot path.
   *
   * @param {{
   *   channel?: string,
   *   action?: string | null,
   *   visit?: boolean,
   *   page?: string | null,
   *   source?: string | null,
   *   funnelStep?: string | null,
   *   userToken?: string | null,
   *   internal?: boolean,
   *   ts?: number,
   * }} [entry]
   */
  function recordUsage({
    channel = 'web',
    action = null,
    visit = false,
    page = null,
    source = null,
    funnelStep = null,
    userToken = null,
    internal = false,
    ts = now(),
  } = {}) {
    if (internal) return;
    const ch = CHANNEL_SET.has(channel) ? channel : 'http_api';
    const day = utcDay(ts);
    const state = getPending(day);
    const chState = state.channels[ch];
    let touched = false;

    if (visit) {
      state.visits += 1;
      chState.visits += 1;
      touched = true;
    }
    if (action && ACTION_SET.has(action)) {
      state.uses += 1;
      chState.uses += 1;
      chState.actions[action] += 1;
      touched = true;
    }
    if (page && PAGE_SET.has(page)) {
      state.pages[page] = (state.pages[page] ?? 0) + 1;
      touched = true;
    }
    if (source && typeof source === 'string' && /^[a-z0-9_-]{1,24}$/.test(source)) {
      state.sources[source] = (state.sources[source] ?? 0) + 1;
      touched = true;
    }
    if (funnelStep && FUNNEL_SET.has(funnelStep)) {
      state.funnel[funnelStep] = (state.funnel[funnelStep] ?? 0) + 1;
      if (userToken && state.funnelUsers) hllAdd(state.funnelUsers[funnelStep], userToken, salt);
      touched = true;
    }
    if (userToken) {
      hllAdd(state.users, userToken, salt);
      hllAdd(chState.users, userToken, salt);
      touched = true;
    }

    if (touched) {
      revision++;
      state.dirty = true;
      state.pendingOps += 1;
      maybeScheduleFlush(state);
    }
  }

  /**
   * Record an already-validated `/api/events` analytics event.
   */
  function recordAnalyticsEvent(validated, { userToken = null, internal = false, ts = now() } = {}) {
    if (!validated || internal === true || validated.internal === true) return;
    const token = validated.anonId ? `anon:${validated.anonId}` : userToken;
    const props = validated.props ?? {};

    if (validated.event === 'page_view') {
      const page = PAGE_SET.has(props.page) ? props.page : 'other';
      recordUsage({ channel: 'web', visit: true, page, userToken: token, ts });
      return;
    }

    if (validated.event === 'dsh_activity') {
      const act = props.action;
      if (act === 'panel') {
        recordUsage({ channel: 'dsh', visit: true, userToken: token, ts });
      } else if (act === 'review') {
        recordUsage({ channel: 'dsh', action: 'reviews', userToken: token, ts });
      } else if (act === 'chat' || act === 'patch') {
        recordUsage({ channel: 'dsh', action: 'chats', userToken: token, ts });
      } else {
        recordUsage({ channel: 'dsh', action: 'lookups', userToken: token, ts });
      }
      return;
    }

    if (validated.event === 'arrived') {
      recordUsage({
        channel: 'web',
        source: typeof props.src === 'string' ? props.src : null,
        userToken: token,
        ts,
      });
      return;
    }

    // A new session on the browser's first day sends return_visit too (days_since_first 0): not a return.
    const cameBack = validated.event !== 'return_visit' || (Number.isSafeInteger(props.days_since_first) && props.days_since_first >= 1);
    if (FUNNEL_SET.has(validated.event) && cameBack) {
      recordUsage({
        channel: 'web',
        funnelStep: validated.event,
        userToken: token,
        ts,
      });
      return;
    }

    // Other browser events still contribute to web DAU without inflating PV/uses.
    if (token) {
      recordUsage({ channel: 'web', userToken: token, ts });
    }
  }

  async function flushSingleDay(day, delta) {
    if (!store) {
      const existing = memoryDays.get(day) ?? createEmptyDayState(day);
      mergeDayStates(existing, delta);
      memoryDays.set(day, existing);
      if (memoryDays.size > MAX_WINDOW_DAYS + 5) {
        const oldest = [...memoryDays.keys()].sort()[0];
        if (oldest) memoryDays.delete(oldest);
      }
      return true;
    }

    const key = dayKey(day);
    if (hasCas) {
      for (let attempt = 0; attempt < 6; attempt += 1) {
        try {
          const current = await store.getWithMeta(key);
          if (current.exists && current.value == null) throw new Error('corrupt_usage_day');
          const merged = hydrateDayDoc(day, current.exists ? current.value : null);
          mergeDayStates(merged, delta);
          const put = await store.putIfMatch(key, serializeDayState(merged), current.generation);
          if (put.ok) return true;
        } catch (err) {
          if (err?.code === 412 && attempt < 5) continue;
          log(`usage-stats flush ${day} failed (${err?.code ?? err?.message ?? 'error'})`);
          return false;
        }
      }
      log(`usage-stats flush ${day} exceeded CAS retries`);
      return false;
    }

    try {
      const raw = await read(key);
      const merged = hydrateDayDoc(day, raw);
      mergeDayStates(merged, delta);
      await store.put(key, serializeDayState(merged));
      return true;
    } catch (err) {
      log(`usage-stats flush ${day} failed (${err?.code ?? err?.message ?? 'error'})`);
      return false;
    }
  }

  /** Flush all dirty pending day deltas to the backing store (or memory snapshot), draining deltas added mid-flush. */
  async function flush() {
    while (flushInFlight) await flushInFlight;
    if (![...pending.values()].some((s) => s.dirty)) return;

    flushInFlight = (async () => {
      try {
        for (let pass = 0; pass < 4; pass += 1) {
          const toFlush = [];
          for (const [day, state] of pending.entries()) {
            if (state.dirty) toFlush.push([day, state]);
          }
          if (toFlush.length === 0) break;

          // Detach snapshots immediately so concurrent writes land in fresh pending states.
          for (const [day] of toFlush) pending.delete(day);

          let anyFailed = false;
          for (const [day, delta] of toFlush) {
            const ok = await flushSingleDay(day, delta);
            history.delete(day);
            if (!ok) {
              anyFailed = true;
              // Merge failed delta back so events survive transient store errors.
              const back = getPending(day);
              mergeDayStates(back, delta);
              back.dirty = true;
              back.pendingOps += delta.pendingOps;
            }
          }
          lastFlushAt = now();
          revision++;
          summaryCache.clear();
          if (anyFailed) break;
        }
      } finally {
        flushInFlight = null;
      }
    })();
    return flushInFlight;
  }

  async function loadDayState(day, today, at) {
    let base;
    if (store) {
      const cached = history.get(day);
      const hit = cached && at - cached.at < cacheTtlMs;
      const before = revision;
      const raw = hit ? cached.raw : await read(dayKey(day));
      base = hydrateDayDoc(day, raw);
      if (!hit && day !== today && cacheTtlMs > 0 && before === revision && !flushInFlight) {
        history.set(day, { at, raw });
        if (history.size > MAX_WINDOW_DAYS) history.delete(history.keys().next().value);
      }
    } else {
      const mem = memoryDays.get(day);
      base = mem ? hydrateDayDoc(day, serializeDayState(mem)) : createEmptyDayState(day);
    }
    const pend = pending.get(day);
    if (pend && pend.dirty) mergeDayStates(base, pend);
    return base;
  }

  /** Build the public dashboard JSON payload for a rolling window (`7 | 14 | 30 | 90` days). */
  async function getStats(requestedDays = 30) {
    const windowDays = ALLOWED_WINDOWS.includes(Number(requestedDays)) ? Number(requestedDays) : 30;
    const key = utcDay(now()) + ':' + windowDays;
    if (reads.has(key)) return reads.get(key);
    const result = buildStats(windowDays);
    reads.set(key, result);
    try { return await result; }
    finally { reads.delete(key); }
  }

  async function buildStats(windowDays) {
    if (flushInFlight) await flushInFlight;
    const tNow = now();

    // Flush recent dirty data opportunistically before reading if stale.
    const hasDirty = [...pending.values()].some((s) => s.dirty);
    if (hasDirty && (!store || tNow - lastFlushAt >= 5000)) {
      await flush();
    }

    const cached = summaryCache.get(windowDays);
    if (cached && utcDay(cached.at) === utcDay(tNow) && tNow - cached.at < cacheTtlMs) {
      return cached.value;
    }

    const daysList = utcDayRange(windowDays, tNow);
    const today = utcDay(tNow);
    const startRevision = revision;
    const states = [];
    for (let i = 0; i < daysList.length; i += 8) {
      states.push(...await Promise.all(daysList.slice(i, i + 8).map((day) => loadDayState(day, today, tNow))));
    }
    const todayState = states[states.length - 1];
    const last7States = states.slice(-Math.min(7, states.length));

    const windowUsersHll = createHll();
    const wau7Hll = createHll();
    const channelTotals = Object.fromEntries(USAGE_CHANNELS.map((ch) => [ch, {
      channel: ch,
      today_dau: hllCount(todayState.channels[ch].users),
      today_uses: todayState.channels[ch].uses,
      today_visits: todayState.channels[ch].visits,
      window_uses: 0,
      window_visits: 0,
      usersHll: createHll(),
      actions: emptyActions(),
    }]));

    const pages = Object.fromEntries(TRACKED_PAGES.map((p) => [p, 0]));
    const sources = {};
    const funnel = Object.fromEntries(FUNNEL_KEYS.map((f) => [f, 0]));
    const funnelUsersHll = emptyFunnelUsers();
    const funnelUsersDays = { since: null, known: 0, unknown: 0 };

    let windowVisits = 0;
    let windowUses = 0;
    let windowReviews = 0;
    let windowChats = 0;
    let windowParses = 0;
    let trackingSince = null;

    const daily = states.map((s) => {
      if (!trackingSince && dayHasAnyActivity(s)) trackingSince = s.day;
      hllMerge(windowUsersHll, s.users);
      windowVisits += s.visits;
      windowUses += s.uses;

      let dayReviews = 0;
      let dayChats = 0;
      const byChannel = {};

      for (const ch of USAGE_CHANNELS) {
        const c = s.channels[ch];
        const ct = channelTotals[ch];
        ct.window_uses += c.uses;
        ct.window_visits += c.visits;
        hllMerge(ct.usersHll, c.users);
        for (const act of USAGE_ACTIONS) {
          ct.actions[act] += c.actions[act];
        }
        dayReviews += c.actions.reviews;
        dayChats += c.actions.chats;
        windowReviews += c.actions.reviews;
        windowChats += c.actions.chats;
        windowParses += c.actions.parses;

        byChannel[ch] = {
          dau: hllCount(c.users),
          uses: c.uses,
          visits: c.visits,
        };
      }

      for (const p of TRACKED_PAGES) if (s.funnelUsers || !COUNTED_WITH_SKETCHES.pages.includes(p)) pages[p] += s.pages[p] ?? 0;
      for (const [src, n] of Object.entries(s.sources)) sources[src] = (sources[src] ?? 0) + n;
      for (const f of FUNNEL_KEYS) if (s.funnelUsers || !COUNTED_WITH_SKETCHES.funnel.includes(f)) funnel[f] += s.funnel[f] ?? 0;
      // Only days something was recorded on say anything: a day whose record has no sketches is unknown.
      if (dayHasAnyActivity(s)) {
        if (s.funnelUsers) {
          for (const f of FUNNEL_KEYS) hllMerge(funnelUsersHll[f], s.funnelUsers[f]);
          funnelUsersDays.known += 1;
          funnelUsersDays.since ??= s.day;
        } else funnelUsersDays.unknown += 1;
      }

      return {
        day: s.day,
        dau: hllCount(s.users),
        visits: s.visits,
        uses: s.uses,
        reviews: dayReviews,
        chats: dayChats,
        by_channel: byChannel,
      };
    });

    for (const s of last7States) hllMerge(wau7Hll, s.users);

    const channels = USAGE_CHANNELS.map((ch) => {
      const ct = channelTotals[ch];
      return {
        channel: ch,
        today_dau: ct.today_dau,
        today_uses: ct.today_uses,
        today_visits: ct.today_visits,
        window_users: hllCount(ct.usersHll),
        window_uses: ct.window_uses,
        window_visits: ct.window_visits,
        share_pct: windowUses > 0 ? Math.round((ct.window_uses / windowUses) * 1000) / 10 : 0,
        actions: { ...ct.actions },
      };
    });

    const result = {
      schema: USAGE_STATS_SCHEMA,
      generated_at: new Date(tNow).toISOString(),
      storage: storageKind,
      window_days: windowDays,
      tracking_since: trackingSince,
      summary: {
        today_dau: hllCount(todayState.users),
        today_visits: todayState.visits,
        today_uses: todayState.uses,
        wau_7d: hllCount(wau7Hll),
        window_unique_users: hllCount(windowUsersHll),
        window_visits: windowVisits,
        window_uses: windowUses,
        window_reviews: windowReviews,
        window_chats: windowChats,
        window_parses: windowParses,
      },
      channels,
      daily,
      pages,
      sources,
      funnel,
      // Distinct browsers per step, over the days of the window whose records hold the sketches (`days_known`,
      // from `since`). Null when no day does: not known, which is not zero. `days_unknown`: days with activity
      // and no sketches, left out of the counts.
      funnel_users: funnelUsersDays.known > 0
        ? {
          since: funnelUsersDays.since,
          days_known: funnelUsersDays.known,
          days_unknown: funnelUsersDays.unknown,
          counts: Object.fromEntries(FUNNEL_KEYS.map((f) => [f, hllCount(funnelUsersHll[f])])),
        }
        : null,
    };

    // No day of the window counted them: unknown (null), not "nobody was turned away" or "nobody opened that page".
    if (funnelUsersDays.known === 0) {
      for (const f of COUNTED_WITH_SKETCHES.funnel) result.funnel[f] = null;
      for (const p of COUNTED_WITH_SKETCHES.pages) result.pages[p] = null;
    }

    if (startRevision === revision && !flushInFlight) summaryCache.set(windowDays, { at: tNow, value: result });
    return result;
  }

  let timer = null;
  function start() {
    if (timer || !store || flushIntervalMs <= 0) return;
    timer = setInterval(() => {
      void flush();
    }, flushIntervalMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return {
    recordUsage,
    recordAnalyticsEvent,
    flush,
    getStats,
    start,
    stop,
  };
}

/**
 * Wrap the per-request MCP replay adapter so remote MCP `replay_review` records usage
 * only when a parse or review actually starts (never on `parsing` / `reviewing` progress polls).
 *
 * @template {Record<string, any>} T
 * @param {T} api
 * @param {{
 *   service: ReturnType<typeof createUsageStatsService>,
 *   req: object,
 *   resolveClientIp: (req: object) => string,
 *   isGrokRequest?: (req: object) => boolean,
 *   grokUserToken?: (req: object) => string | null,
 * }} deps
 * @returns {T}
 */
export function instrumentMcpReplayApi(api, { service, req, resolveClientIp, isGrokRequest, grokUserToken }) {
  if (!api || !service || isInternalRequest(req)) return api;
  const channel = typeof isGrokRequest === 'function' && isGrokRequest(req) ? 'grok' : 'remote_mcp';
  const grokToken = channel === 'grok' && typeof grokUserToken === 'function' ? grokUserToken(req) : null;
  const userToken = grokToken || resolveUserToken(req, resolveClientIp);
  return {
    ...api,
    ...(typeof api.prepare === 'function' ? {
      async prepare(...args) {
        const res = await api.prepare(...args);
        if (res?.status === 202) {
          service.recordUsage({ channel, action: 'parses', userToken });
        }
        return res;
      },
    } : {}),
    ...(typeof api.start === 'function' ? {
      async start(...args) {
        const res = await api.start(...args);
        if (res?.status === 202 || (res?.status === 200 && (res?.body?.status === 'running' || res?.body?.status === 'ready'))) {
          service.recordUsage({ channel, action: 'reviews', userToken });
        }
        return res;
      },
    } : {}),
  };
}

/**
 * Express middleware that observes API & MCP traffic (excluding internal runs and 4xx/5xx invalid calls)
 * and records channel + action usage into `service`. Zero blocking, zero PII.
 *
 * @param {{
 *   service: ReturnType<typeof createUsageStatsService>,
 *   resolveClientIp: (req: object) => string,
 *   isGrokRequest?: (req: object) => boolean,
 *   grokUserToken?: (req: object) => string | null,
 * }} deps
 */
export function createUsageTrackingMiddleware({ service, resolveClientIp, isGrokRequest, grokUserToken }) {
  return (req, res, next) => {
    if (!service || isInternalRequest(req)) return next();
    const action = classifyApiRequest(req.method, req.path || req.originalUrl, req.body);
    if (!action) return next();

    const channel = detectRequestChannel(req, { isGrokRequest });
    const rawHeader = req?.headers?.['x-dota2ai-anon'];
    const explicitAnon = normalizeAnalyticsAnonId(Array.isArray(rawHeader) ? rawHeader[0] : rawHeader);
    const explicitGrokUser = channel === 'grok' && typeof grokUserToken === 'function' ? grokUserToken(req) : null;
    // Web browsers report their stable random `anonId` via `/api/events` (`page_view` etc.);
    // avoid feeding an IP-derived `caller:` token for web API calls without `X-Dota2ai-Anon`
    // so a single visitor is never double-counted as two distinct users in HLL sketches.
    const userToken = explicitAnon
      ? `anon:${explicitAnon}`
      : explicitGrokUser
        ? explicitGrokUser
        : (channel === 'web' ? null : resolveUserToken(req, resolveClientIp));
    let recorded = false;
    res.once('finish', () => {
      if (recorded) return;
      recorded = true;
      // Only count requests that succeeded or were accepted (2xx/3xx), never invalid/rate-limited spam.
      if (res.statusCode >= 200 && res.statusCode < 400) {
        service.recordUsage({ channel, action, userToken });
      }
    });
    return next();
  };
}

/**
 * Express router serving the public monitoring dashboard API (`GET /api/stats`).
 *
 * @param {{
 *   service: ReturnType<typeof createUsageStatsService>,
 *   resolveClientIp: (req: object) => string,
 *   readLimiter?: { tryConsume: Function },
 * }} deps
 */
export function createUsageStatsRouter(deps) {
  const { service, resolveClientIp } = deps;
  const readLimiter = deps.readLimiter ?? createSlidingWindowLimiter({
    limit: 60,
    globalLimit: 2000,
    windowMs: 60_000,
  });
  const router = express.Router();

  router.get('/api/stats', asyncHandler(async (req, res) => {
    const allowed = readLimiter.tryConsume(rateLimitKey(resolveClientIp(req)));
    if (!allowed.ok) {
      res.set('Retry-After', String(allowed.retryAfterSec ?? 60));
      return res.status(429).json({ code: 'rate_limited', error: 'Too many requests' });
    }
    const rawDays = req.query?.days;
    const days = rawDays == null || rawDays === '' ? 30 : Number(rawDays);
    if (!Number.isInteger(days) || !ALLOWED_WINDOWS.includes(days)) {
      return res.status(400).json({ code: 'invalid_days', error: 'days must be one of 7, 14, 30, 90' });
    }
    let payload;
    try {
      payload = await service.getStats(days);
    } catch {
      res.set('Cache-Control', 'no-store');
      return res.status(503).json({ code: 'unavailable', error: 'Usage statistics temporarily unavailable' });
    }
    res.set('Cache-Control', 'public, max-age=30');
    return res.status(200).json(payload);
  }));

  router.all('/api/stats', (_req, res) => res.status(405).json({ code: 'method_not_allowed', error: 'Use GET' }));

  return router;
}
