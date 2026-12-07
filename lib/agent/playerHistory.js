/**
 * Local-first `player_history` structured memory (Phase C / PR-C3, ADR-003).
 *
 * Lives strictly on local-first DSH disk (`$DSH_HOME/dota2ai/player-history.json`) — NEVER
 * persisted on the web server or in GCS (ADR-003: zero server-side account PII persistence).
 *
 * Four hard invariants enforced by code:
 * 1. **Zero prior LLM prose**: stores and injects ONLY deterministic numeric/boolean replay
 *    metrics (`lh_10m`, `deaths_before_10`, `idle_10_to_20_s`, `fight_participation_rate`, etc.).
 *    Any prior model prose (`verdict`, `claim`, `fix`, `analysis`, `highlights`, `findings`, etc.)
 *    is unconditionally stripped and never persisted or fed back into prompts.
 * 2. **Isolation Wall #1 (`matchId`-namespaced refs)**: every historical metric reference uses
 *    `history:<matchId>:<metric>` (distinct from current-match refs).
 * 3. **Isolation Wall #2 (strictly excluded from current-match `verifyReview` `sources()`)**:
 *    `playerHistory` NEVER enters `verifyReview`'s trusted `sources` array, so a prior match's
 *    number can never accidentally back a claim about the current match.
 * 4. **Isolation Wall #3 (dedicated cross-game prompt slot)**: injected only into an explicitly
 *    demarcated `CROSS_MATCH_LOCAL_HISTORY` prompt block, never mixed into `kit.context` or
 *    current-match tool results.
 * 5. **Unknown is not false**: missing replay fields stay `null` and emit `gaps`, never `0`/`false`.
 */
import { linkHeroNames, realDeaths } from '../../packages/review-engine/src/trace/index.js';
import { classifyTrendMatchMode, extractGameSample } from './playerTrends.js';

export const PLAYER_HISTORY_SCHEMA = 'dota2.ai/player-history@1';
export const PLAYER_HISTORY_SUMMARY_SCHEMA = 'dota2.ai/player-history-summary@1';
export const HISTORY_REF_PREFIX = 'history:';
export const MAX_HISTORY_RECORDS_PER_ACCOUNT = 50;
export const DEFAULT_HISTORY_PROMPT_LIMIT = 10;
export const HISTORY_MIN_GAMES = 3;

const MAX_ACCOUNT_ID = 2 ** 32 - 1;
const ANONYMOUS_ACCOUNT_ID = 4294967295;
const HERO_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * Keys that represent LLM-generated prose or coaching commentary — STRICTLY FORBIDDEN
 * from entering local history storage or cross-match prompt injection (Iron Rule).
 */
export const FORBIDDEN_PROSE_KEYS = Object.freeze(new Set([
  'verdict',
  'claim',
  'fix',
  'analysis',
  'highlights',
  'findings',
  'chapters',
  'game_plan',
  'blind_spots',
  'draft_blueprint',
  'headline',
  'title',
  'why',
  'detail',
  'commentary',
  'prose',
  'summary',
  'review',
  'evidence',
  'cue',
  'action',
  'against_your_plan',
  'main_reason',
  'text',
  'answer',
]));

export const ALLOWED_METRIC_KEYS = Object.freeze([
  'deaths_total',
  'lh_10m',
  'deaths_before_10',
  'idle_10_to_20_s',
  'idle_after_10_s',
  'lane_share_after_10',
  'fight_participation_rate',
  'post_fight_conversion_rate',
  'obs_median_lifespan_s',
  'obs_placed_known',
  'bkb_min',
  'blink_min',
  'late_deaths_no_buyback',
  'diebacks',
]);

const ALLOWED_METRIC_SET = new Set(ALLOWED_METRIC_KEYS);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (n) => Math.round(n * 10) / 10;
const round2 = (n) => Math.round(n * 100) / 100;
const meanOf = (nums) => (nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null);
const medianOf = (nums) => {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function normalizeHistoryAccountId(raw) {
  const s = typeof raw === 'number' && Number.isInteger(raw)
    ? String(raw)
    : typeof raw === 'string'
      ? raw.trim()
      : '';
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  const n = Number(s);
  if (n <= 0 || n > MAX_ACCOUNT_ID || n === ANONYMOUS_ACCOUNT_ID) return null;
  return s;
}

/** Format a matchId-namespaced ref (`history:<matchId>:<metric>`) — Isolation Wall #1. */
export function historyRef(matchId, metric) {
  const id = Number(matchId);
  const key = typeof metric === 'string' && ALLOWED_METRIC_SET.has(metric) ? metric : null;
  if (!Number.isInteger(id) || id <= 0 || !key) return null;
  return `${HISTORY_REF_PREFIX}${id}:${key}`;
}

/**
 * Recursively check whether an object contains any forbidden LLM prose key.
 * Useful in tests and strict guardrails.
 */
export function findForbiddenProseKeys(obj, prefix = '') {
  const found = [];
  if (!obj || typeof obj !== 'object') return found;
  if (Array.isArray(obj)) {
    obj.forEach((item, i) => found.push(...findForbiddenProseKeys(item, `${prefix}[${i}]`)));
    return found;
  }
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (FORBIDDEN_PROSE_KEYS.has(k.toLowerCase())) found.push(path);
    if (v && typeof v === 'object') found.push(...findForbiddenProseKeys(v, path));
  }
  return found;
}

/**
 * Sanitize a single history record into strict structured-numeric form.
 * Drops all forbidden prose keys and unknown metric keys; preserves `null` for unknown values.
 */
export function sanitizeHistoryRecord(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const matchId = Number(raw.match_id);
  if (!Number.isInteger(matchId) || matchId <= 0) return null;
  const hero = typeof raw.hero === 'string' ? raw.hero.trim().toLowerCase() : '';
  if (!HERO_KEY_RE.test(hero)) return null;
  const accountId = normalizeHistoryAccountId(raw.account_id);
  const roleGroup = raw.role_group === 'core' || raw.role_group === 'support' ? raw.role_group : null;
  const rolePos = Number.isInteger(raw.role_pos) && raw.role_pos >= 1 && raw.role_pos <= 5 ? raw.role_pos : null;
  const patch = typeof raw.patch === 'string' && /^[0-9]+\.[0-9]+[a-z]?$/i.test(raw.patch.trim()) ? raw.patch.trim() : null;
  const patchExact = patch ? raw.patch_exact === true : false;
  const playedAt = isNum(raw.played_at) && raw.played_at > 0 ? Math.floor(raw.played_at) : null;
  const won = typeof raw.won === 'boolean' ? raw.won : null;
  const durationSec = isNum(raw.duration_sec) && raw.duration_sec > 0 ? Math.round(raw.duration_sec) : null;
  const modeExcluded = raw.mode_excluded === 'turbo' || raw.mode_excluded === 'non_standard_mode' ? raw.mode_excluded : null;
  const modeUnknown = raw.mode_unknown === true;

  const rawMetrics = raw.metrics && typeof raw.metrics === 'object' && !Array.isArray(raw.metrics) ? raw.metrics : {};
  /** @type {Record<string, number | null>} */
  const metrics = {};
  for (const key of ALLOWED_METRIC_KEYS) {
    const v = rawMetrics[key];
    metrics[key] = isNum(v) ? v : null;
  }

  return {
    schema: PLAYER_HISTORY_SCHEMA,
    account_id: accountId,
    match_id: matchId,
    hero,
    role_group: roleGroup,
    role_pos: rolePos,
    patch,
    patch_exact: patchExact,
    played_at: playedAt,
    won,
    duration_sec: durationSec,
    mode_excluded: modeExcluded,
    mode_unknown: modeUnknown,
    metrics,
  };
}

/**
 * Deterministically extract a structured numeric `player_history` record from a parsed replay trace
 * (plus optional match metadata). Zero LLM calls, zero prose fields, strictly honoring "Unknown is not false".
 *
 * @param {{ trace: any, match?: any, hero: string, matchId?: number | string | null, accountId?: string | number | null, playedAt?: number | null }} opts
 */
export function extractMatchHistoryRecord({
  trace,
  match = null,
  hero,
  matchId = null,
  accountId = null,
  playedAt = null,
}) {
  if (!trace || typeof trace !== 'object') return null;
  const linked = linkHeroNames(trace);
  const heroKey = typeof hero === 'string' ? hero.trim().toLowerCase() : '';
  if (!HERO_KEY_RE.test(heroKey)) return null;
  const heroIdx = Array.isArray(linked.heroes) ? linked.heroes.findIndex((h) => h?.key === heroKey) : -1;
  if (heroIdx < 0) return null;

  const resolvedMatchId = Number(matchId ?? linked.match_id ?? match?.match_id);
  if (!Number.isInteger(resolvedMatchId) || resolvedMatchId <= 0) return null;

  const mode = classifyTrendMatchMode(match);
  const sample = extractGameSample({
    match_id: resolvedMatchId,
    start_time: playedAt ?? match?.start_time ?? null,
    trace: linked,
    hero: heroKey,
    heroIdx,
    match,
    modeUnknown: mode.unknown,
  });

  let deathsTotal = null;
  if (Array.isArray(linked.deaths)) {
    const myNpc = linked.names?.indexOf(linked.heroes[heroIdx].npc) ?? -1;
    if (myNpc >= 0) {
      deathsTotal = realDeaths(linked).filter((d) => d[1] === myNpc).length;
    }
  }

  let won = null;
  const seat = linked.heroes[heroIdx];
  const radiantWin = typeof match?.radiant_win === 'boolean'
    ? match.radiant_win
    : (typeof linked.radiant_win === 'boolean' ? linked.radiant_win : null);
  const isRadiant = seat?.team === 2 || seat?.team === 'radiant';
  const isDire = seat?.team === 3 || seat?.team === 'dire';
  if (radiantWin !== null && (isRadiant || isDire)) {
    won = isRadiant ? radiantWin : !radiantWin;
  }

  const endSec = isNum(linked.t0) && isNum(linked.n) ? Math.max(0, Math.round(linked.t0 + linked.n - 1)) : null;
  const durationSec = endSec && endSec > 0 ? endSec : (isNum(match?.duration) && match.duration > 0 ? Math.round(match.duration) : null);

  const fightRate = sample.fightSample && sample.fightSample.totalFights > 0
    ? round2(sample.fightSample.myFights / sample.fightSample.totalFights)
    : null;
  const convRate = sample.conversionSample && sample.conversionSample.wonFights > 0
    ? round2(sample.conversionSample.converted / sample.conversionSample.wonFights)
    : null;
  const obsMed = Array.isArray(sample.observerLifespans) && sample.observerLifespans.length > 0
    ? Math.round(medianOf(sample.observerLifespans))
    : null;
  const obsCount = Array.isArray(sample.observerLifespans) ? sample.observerLifespans.length : null;

  return sanitizeHistoryRecord({
    schema: PLAYER_HISTORY_SCHEMA,
    account_id: accountId,
    match_id: resolvedMatchId,
    hero: heroKey,
    role_group: sample.roleKind,
    role_pos: sample.rolePos,
    patch: sample.patch,
    patch_exact: sample.patchExact,
    played_at: sample.start_time ?? playedAt ?? null,
    won,
    duration_sec: durationSec,
    mode_excluded: mode.excluded ? mode.reason : null,
    mode_unknown: mode.unknown,
    metrics: {
      deaths_total: deathsTotal,
      lh_10m: sample.lh10,
      deaths_before_10: sample.earlyDeaths,
      idle_10_to_20_s: sample.idle10To20,
      idle_after_10_s: sample.idleAfter10,
      lane_share_after_10: isNum(sample.laneShareAfter10) ? round2(sample.laneShareAfter10) : null,
      fight_participation_rate: fightRate,
      post_fight_conversion_rate: convRate,
      obs_median_lifespan_s: obsMed,
      obs_placed_known: obsCount,
      bkb_min: sample.keyItemSample?.black_king_bar?.firstHeldMin ?? null,
      blink_min: sample.keyItemSample?.blink?.firstHeldMin ?? null,
      late_deaths_no_buyback: sample.lateDeathNoBb,
      diebacks: sample.diebacks,
    },
  });
}

function sortNewestFirst(records) {
  return [...records].sort((a, b) => {
    const ta = a.played_at ?? 0;
    const tb = b.played_at ?? 0;
    if (tb !== ta) return tb - ta;
    return b.match_id - a.match_id;
  });
}

function summarizeBucket(records) {
  const agg = {};
  const specs = [
    ['deaths_total', round1],
    ['lh_10m', round1],
    ['deaths_before_10', round1],
    ['idle_10_to_20_s', Math.round],
    ['idle_after_10_s', Math.round],
    ['lane_share_after_10', round2],
    ['fight_participation_rate', round2],
    ['post_fight_conversion_rate', round2],
    ['obs_median_lifespan_s', Math.round],
    ['bkb_min', round1],
    ['blink_min', round1],
    ['late_deaths_no_buyback', round2],
    ['diebacks', round2],
  ];
  for (const [k, round] of specs) {
    const vals = records.map((r) => r.metrics?.[k]).filter(isNum);
    agg[k] = {
      avg: vals.length ? round(meanOf(vals)) : null,
      sample_games: vals.length,
    };
  }
  const knownWins = records.filter((r) => typeof r.won === 'boolean');
  return {
    games: records.length,
    wins: knownWins.length ? knownWins.filter((r) => r.won).length : null,
    win_sample_games: knownWins.length,
    metrics: agg,
  };
}

/**
 * Summarize local `player_history` records into a role-segmented, matchId-namespaced summary.
 * Excludes `excludeMatchId` (never feeds the match currently under review back as history)
 * and excludes non-standard/Turbo matches from numeric averages.
 *
 * @param {any[]} records
 * @param {{ accountId?: string | number | null, excludeMatchId?: string | number | null, roleGroup?: 'core' | 'support' | null, hero?: string | null, matchIds?: Iterable<number | string> | null, limit?: number }} [opts]
 */
export function summarizePlayerHistory(records, {
  accountId = null,
  excludeMatchId = null,
  roleGroup = null,
  hero = null,
  matchIds = null,
  limit = DEFAULT_HISTORY_PROMPT_LIMIT,
} = {}) {
  const excl = Number(excludeMatchId);
  const exclId = Number.isInteger(excl) && excl > 0 ? excl : null;
  const heroFilter = typeof hero === 'string' && HERO_KEY_RE.test(hero.trim().toLowerCase())
    ? hero.trim().toLowerCase()
    : null;
  const matchIdSet = matchIds != null
    ? new Set([...matchIds].map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))
    : null;
  const roleFilter = roleGroup === 'core' || roleGroup === 'support' ? roleGroup : null;
  const cap = Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_HISTORY_RECORDS_PER_ACCOUNT) : DEFAULT_HISTORY_PROMPT_LIMIT;

  const clean = [];
  const seenKey = new Set();
  for (const raw of Array.isArray(records) ? records : []) {
    const rec = sanitizeHistoryRecord(raw);
    if (!rec) continue;
    if (exclId != null && rec.match_id === exclId) continue;
    if (matchIdSet && !matchIdSet.has(rec.match_id)) continue;
    if (heroFilter && rec.hero !== heroFilter) continue;
    const dedup = `${rec.match_id}:${rec.hero}`;
    if (seenKey.has(dedup)) continue;
    seenKey.add(dedup);
    clean.push(rec);
  }

  const ordered = sortNewestFirst(clean);
  const excludedNonStandard = ordered.filter((r) => r.mode_excluded != null).length;
  const standard = ordered.filter((r) => r.mode_excluded == null);
  const scoped = roleFilter ? standard.filter((r) => r.role_group === roleFilter) : standard;
  const recent = scoped.slice(0, cap);

  const coreRecs = standard.filter((r) => r.role_group === 'core').slice(0, cap);
  const supportRecs = standard.filter((r) => r.role_group === 'support').slice(0, cap);

  const gaps = [];
  if (recent.length < HISTORY_MIN_GAMES) {
    gaps.push(`small_sample:${recent.length}_prior_standard_matches`);
  }
  if (standard.some((r) => r.role_group == null)) {
    gaps.push('role_unknown_for_some_matches');
  }
  if (standard.some((r) => r.mode_unknown)) {
    gaps.push('mode_unknown_for_some_matches');
  }

  // Isolation Wall #1: every recent match entry carries explicit `history:<matchId>:<metric>` refs.
  const matches = recent.map((r) => {
    /** @type {Record<string, { ref: string | null, value: number }>} */
    const entries = {};
    for (const key of ALLOWED_METRIC_KEYS) {
      const val = r.metrics[key];
      if (val !== null) {
        entries[key] = { ref: historyRef(r.match_id, key), value: val };
      }
    }
    return {
      match_id: r.match_id,
      hero: r.hero,
      role_group: r.role_group,
      role_pos: r.role_pos,
      patch: r.patch,
      patch_exact: r.patch_exact === true,
      won: r.won,
      duration_sec: r.duration_sec,
      played_at: r.played_at,
      mode_unknown: r.mode_unknown === true,
      metrics: entries,
    };
  });

  return {
    schema: PLAYER_HISTORY_SUMMARY_SCHEMA,
    storage: 'local_only',
    account_id: normalizeHistoryAccountId(accountId),
    role_filter: roleFilter,
    hero_filter: heroFilter,
    total_recorded: ordered.length,
    excluded_non_standard: excludedNonStandard,
    sample_games: recent.length,
    overall: summarizeBucket(recent),
    by_role_group: {
      core: coreRecs.length ? summarizeBucket(coreRecs) : null,
      support: supportRecs.length ? summarizeBucket(supportRecs) : null,
    },
    matches,
    gaps,
  };
}

/**
 * Sanitize and isolate a `playerHistory` context payload before prompt formatting.
 * Accepts either a pre-summarized `PLAYER_HISTORY_SUMMARY_SCHEMA` object or raw records.
 * Unconditionally strips any forbidden LLM prose keys and excludes `currentMatchId`.
 *
 * @param {any} raw
 * @param {{ currentMatchId?: string | number | null, currentRoleGroup?: 'core' | 'support' | null, limit?: number }} [opts]
 */
export function sanitizePlayerHistoryContext(raw, { currentMatchId = null, currentRoleGroup = null, limit = DEFAULT_HISTORY_PROMPT_LIMIT } = {}) {
  if (!raw) return null;
  const excl = Number(currentMatchId);
  const exclId = Number.isInteger(excl) && excl > 0 ? excl : null;
  const roleFilter = currentRoleGroup === 'core' || currentRoleGroup === 'support' ? currentRoleGroup : null;

  if (Array.isArray(raw)) {
    const summary = summarizePlayerHistory(raw, { excludeMatchId: exclId, roleGroup: roleFilter, limit });
    return summary.sample_games > 0 ? summary : null;
  }
  if (typeof raw !== 'object') return null;

  // Rebuild strictly from whitelisted match entries so no prose key or un-namespaced ref can slip through.
  const rawMatches = Array.isArray(raw.matches) ? raw.matches : [];
  if (!rawMatches.length) return null;

  const rebuiltRecords = [];
  for (const m of rawMatches) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    const rawMetrics = m.metrics && typeof m.metrics === 'object' && !Array.isArray(m.metrics) ? m.metrics : {};
    const flatMetrics = {};
    for (const k of ALLOWED_METRIC_KEYS) {
      const cell = rawMetrics[k];
      if (isNum(cell)) flatMetrics[k] = cell;
      else if (cell && typeof cell === 'object' && isNum(cell.value)) flatMetrics[k] = cell.value;
      else flatMetrics[k] = null;
    }
    const rec = sanitizeHistoryRecord({
      schema: PLAYER_HISTORY_SCHEMA,
      account_id: raw.account_id ?? m.account_id ?? null,
      match_id: m.match_id,
      hero: m.hero,
      role_group: m.role_group,
      role_pos: m.role_pos,
      patch: m.patch,
      patch_exact: m.patch_exact === true,
      played_at: m.played_at,
      won: m.won,
      duration_sec: m.duration_sec,
      mode_excluded: m.mode_excluded ?? null,
      mode_unknown: m.mode_unknown === true,
      metrics: flatMetrics,
    });
    if (rec) rebuiltRecords.push(rec);
  }
  if (!rebuiltRecords.length) return null;
  const summary = summarizePlayerHistory(rebuiltRecords, {
    accountId: raw.account_id ?? null,
    excludeMatchId: exclId,
    roleGroup: roleFilter,
    limit,
  });
  if (summary.sample_games <= 0) return null;
  // Belt-and-suspenders Unknown != false: if caller-supplied summary flagged mode_unknown gap
  // while older/external match entries omitted `mode_unknown`, retain the uncertainty warning.
  const hadUnknownModeGap = Array.isArray(raw.gaps) && raw.gaps.includes('mode_unknown_for_some_matches');
  const omittedModeMeta = rawMatches.some((m) => m && typeof m === 'object' && !Object.hasOwn(m, 'mode_unknown'));
  if (hadUnknownModeGap && omittedModeMeta && !summary.gaps.includes('mode_unknown_for_some_matches')) {
    summary.gaps.push('mode_unknown_for_some_matches');
  }
  return summary;
}

/**
 * Pinned static prompt contract for the dedicated cross-game local history slot (Isolation Wall #3).
 * Hashed inside `src/utils/agentPromptPin.test.ts`.
 */
export function playerHistoryPromptNote() {
  return 'CROSS_MATCH_LOCAL_HISTORY (prior local matches only — NEVER facts about THIS match): refs use `history:<matchId>:<metric>` and are strictly excluded from current-match evidence verification. Never cite `history:*` refs in `evidence[].refs` and never state a prior-match number as an event in THIS replay; use it only as background context when spotting recurring habits across games.';
}

/**
 * Format the isolated cross-game prompt block (Isolation Wall #3), or `''` when empty.
 *
 * @param {any} rawHistory
 * @param {{ currentMatchId?: string | number | null, currentRoleGroup?: 'core' | 'support' | null, limit?: number }} [opts]
 */
export function playerHistoryPromptBlock(rawHistory, { currentMatchId = null, currentRoleGroup = null, limit = DEFAULT_HISTORY_PROMPT_LIMIT } = {}) {
  const clean = sanitizePlayerHistoryContext(rawHistory, { currentMatchId, currentRoleGroup, limit });
  if (!clean) return '';
  const compact = {
    schema: clean.schema,
    role_filter: clean.role_filter,
    sample_games: clean.sample_games,
    overall: clean.overall,
    matches: clean.matches.map((m) => ({
      match_id: m.match_id,
      hero: m.hero,
      role_group: m.role_group,
      patch: m.patch,
      won: m.won,
      metrics: m.metrics,
    })),
    gaps: clean.gaps,
  };
  return `\n\n${playerHistoryPromptNote()}\n${JSON.stringify(compact)}`;
}

/** Per-(store, storeKey) write lock chains so concurrent recordMatch() calls serialize RMW safely. */
const STORE_WRITE_CHAINS = new WeakMap();

/**
 * Local-first JSON store wrapper (`$DSH_HOME/dota2ai/player-history.json`, strictly local disk).
 * Never stores LLM prose; deduplicates by `(match_id, hero)` per account; caps at 50 matches/account.
 * Serializes read-modify-write operations per `(store, storeKey)` so concurrent review completions
 * never overwrite each other's recorded matches.
 *
 * @param {{ get: (key: string) => Promise<any>, put?: (key: string, val: any) => Promise<void>, set?: (key: string, val: any) => Promise<void> }} store
 * @param {string} [storeKey='player-history.json']
 */
export function createPlayerHistoryStore(store, storeKey = 'player-history.json') {
  const DEFAULT_BUCKET = '__local__';
  const bucketKey = (accountId) => normalizeHistoryAccountId(accountId) ?? DEFAULT_BUCKET;
  let localChain = Promise.resolve();

  const withWriteLock = (fn) => {
    if (store && typeof store === 'object') {
      let byKey = STORE_WRITE_CHAINS.get(store);
      if (!byKey) {
        byKey = new Map();
        STORE_WRITE_CHAINS.set(store, byKey);
      }
      const prev = byKey.get(storeKey) ?? Promise.resolve();
      const next = prev.then(fn, fn);
      const tail = next.catch(() => {});
      byKey.set(storeKey, tail);
      return next;
    }
    const next = localChain.then(fn, fn);
    localChain = next.catch(() => {});
    return next;
  };

  async function readAll() {
    try {
      const raw = await store?.get?.(storeKey);
      if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.accounts && typeof raw.accounts === 'object') {
        return raw;
      }
    } catch {
      // Corrupt or missing local file degrades cleanly to empty store.
    }
    return { schema: PLAYER_HISTORY_SCHEMA, accounts: {} };
  }

  return {
    async recordMatch(accountId, rawRecord) {
      const key = bucketKey(accountId ?? rawRecord?.account_id);
      const rec = sanitizeHistoryRecord({
        ...rawRecord,
        account_id: normalizeHistoryAccountId(accountId ?? rawRecord?.account_id),
      });
      if (!rec) return null;
      return withWriteLock(async () => {
        const doc = await readAll();
        const prev = Array.isArray(doc.accounts[key]) ? doc.accounts[key] : [];
        const sanitizedPrev = prev.map(sanitizeHistoryRecord).filter(Boolean);
        const filtered = sanitizedPrev.filter((r) => !(r.match_id === rec.match_id && r.hero === rec.hero));
        const nextList = sortNewestFirst([rec, ...filtered]).slice(0, MAX_HISTORY_RECORDS_PER_ACCOUNT);
        const nextDoc = {
          schema: PLAYER_HISTORY_SCHEMA,
          accounts: { ...doc.accounts, [key]: nextList },
        };
        if (typeof store?.put === 'function') await store.put(storeKey, nextDoc);
        else await store.set(storeKey, nextDoc);
        return rec;
      });
    },

    /**
     * @param {string | number | null} [accountId]
     * @param {{ excludeMatchId?: string | number | null, roleGroup?: 'core' | 'support' | null, hero?: string | null, limit?: number }} [opts]
     */
    async list(accountId = null, opts = {}) {
      const { excludeMatchId = null, roleGroup = null, hero = null, limit = MAX_HISTORY_RECORDS_PER_ACCOUNT } = opts;
      const doc = await readAll();
      const key = bucketKey(accountId);
      const rawList = Array.isArray(doc.accounts[key]) ? doc.accounts[key] : [];
      const summary = summarizePlayerHistory(rawList, {
        accountId: normalizeHistoryAccountId(accountId),
        excludeMatchId,
        roleGroup,
        hero,
        limit,
      });
      return summary.matches;
    },

    /**
     * @param {string | number | null} [accountId]
     * @param {{ excludeMatchId?: string | number | null, roleGroup?: 'core' | 'support' | null, hero?: string | null, limit?: number }} [opts]
     */
    async summarize(accountId = null, opts = {}) {
      const doc = await readAll();
      const key = bucketKey(accountId);
      const rawList = Array.isArray(doc.accounts[key]) ? doc.accounts[key] : [];
      return summarizePlayerHistory(rawList, {
        accountId: normalizeHistoryAccountId(accountId),
        ...opts,
      });
    },
  };
}
