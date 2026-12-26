/**
 * Typed Fact Envelope (Verification v2, ADR-004).
 *
 * Replaces scattered key-name regexes inside `verify.js` with a single declarative fact-extraction
 * layer that:
 *  1. Projects every tool source through `truncateToolResult(src, maxToolChars)` so verification
 *     consumes ONLY the exact model-visible view (facts past the truncation cutoff never enter
 *     the verified pool).
 *  2. Supports explicit typed fact envelopes attached by tools via `attachFactEnvelope(record, spec)`
 *     (non-enumerable symbol) or plain `__facts` objects (automatically stripped before LLM prompts).
 *  3. Separates match-wide summary pools (`globalSummary`, `globalTimes`, `globalShares`,
 *     `globalDurations`) from single-moment timed records so Verification v2 can enforce strict
 *     card-local and chapter-local prose scoping without false positives on match-wide counts.
 */
import { AGENT_DEFAULTS, truncateToolResult } from '../loop.js';

export const CONSOLIDATED_CHILD_KEYS = Object.freeze({
  draft_and_timing: ['draft', 'lineup_timing'],
  economy_and_tempo: ['farm', 'windows', 'tempo', 'checkup_benchmark', 'compare_hero'],
  item_analysis: ['build', 'pro_items', 'item_timeline'],
});

/**
 * Unwrap a consolidated multi-report wrapper into its underlying individual tool results
 * so summary-depth checks in `verify.js` (`collectFacts`) behave identically whether the
 * model called a consolidated tool or its standalone sub-tools.
 */
export function unwrapConsolidatedSource(src) {
  if (!src || typeof src !== 'object' || Array.isArray(src)) return [src];
  const keys = CONSOLIDATED_CHILD_KEYS[src.tool];
  if (!keys) return [src];
  const parts = keys.map((k) => src[k]).filter((v) => v && typeof v === 'object');
  return parts.length ? parts : [src];
}

export const FACT_ENVELOPE = Symbol.for('dota2ai.factEnvelope');

// Reject HH:MM:SS (`1:23:45`), ISO times, and compound-word hyphens (`pre-10:00`, `post-30:00`) while
// preserving true negative pre-horn clocks (`-0:45`, `(-0:30)`, `在-0:45`) and punctuation colons (`40:06: died`).
export const CLOCK_RE = /(?<!\d:?)(?:(?<![A-Za-z\u00C0-\u024F\u0400-\u04FF])-)?\d{1,3}:[0-5]\d(?![\d]|:\d)/g;
const CLOCK_RANGE_SEP = /\s*(?:–|(?<=\d)-)\s*/;

export const SECONDS_UNIT_RE = /^\s*(秒|seconds?\b|secs?\b|segundos?\b|seg\.?(?![a-záéíóúñ])|s\b|сек(?:унд[ауы]?)?(?![а-яё])|с(?![а-яё]))/i;

export function clockToSeconds(s) {
  const m = String(s).match(/^(-)?(\d{1,3}):([0-5]\d)$/);
  return m ? (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null;
}

export function splitClockRange(s) {
  return String(s ?? '').trim().split(CLOCK_RANGE_SEP);
}

/**
 * Declarative field-classification specs (single source of truth for untyped legacy tool outputs).
 * Tools may additionally attach an explicit typed envelope via `attachFactEnvelope(record, spec)`.
 */
export const FIELD_SPECS = Object.freeze({
  ignoredKeys: new Set([
    '__facts', 'truncated_list',
    'row', 'match_id', 'rule', 'gaps', 'open_one_in_full', 'child_ref_hint',
    'big_items_rule', 'most_left_unused_rule',
    'my_team_win_chance_before', 'my_team_win_chance_after', 'win_chance_change',
    'my_team_win_chance_from', 'my_team_win_chance_to',
    'hero_names', 'place_names', 'ability_names', 'zh_terms',
    'wiki_mechanics', 'wiki_meta', 'wiki_cast_constraints', 'ability_mechanics', 'counter_mechanics',
    'enemy_kit_mechanics', 'match_kb_interactions', 'kb_verified_facts',
    'en_glossary', 'ru_glossary', 'es_glossary',
    'patch_scope', 'patches', 'positions_played', 'role_counts', 'excluded_games',
    'flag_diff',
  ]),
  shareKey: /(?:^|_)(?:share|rate|pct|percent|ratio)(?:$|_)|^falls_by_my_part$|^magic_resistance$|^own_lanes_(?:won|lost)$|_in_points$/i,
  laneOutcomePctKeys: new Set(['won', 'even', 'lost', 'own_lanes_won', 'own_lanes_lost']),
  bonusPercentKey: /(?:^|_)(?:pct|percent|evasion|magic_resistance|magical_armor|spell_resist|spell_reduce|status_resistance|slow_resist|slow_resistance|spell_amp|lifesteal|chance|crit_multiplier|cooldown_reduction|manacost_reduction|restoration_reduction|damage_reduction|miss_rate|cleave|reflect|splash|slow|movement_speed_reduction|spell_vulnerability|mres_reduction)(?:$|_)/i,
  bonusPercentLabel: /%|percent|chance|evasion|resist|spell amp|lifesteal|slow|reduction|cleave/i,
  nonDurationKey: /(?:with_known_lifespan|^at_sec$|_per_s$|_per_sec$)/i,
  durationKey: /^(?:seconds|sec|duration|durations|lifespan|delay|dt|cd|cooldown|cooldowns|cooldown_by_level|elapsed|respawn_in|idle|lasted|before_death|cast_point|fade_time|channel_time|disarm_melee|disarm_range)$|(?:^|_)(?:seconds|sec|duration|durations|cooldown|cooldowns|delay|lifespan)(?:$|_)|(?:_s|_dt)$|^(?:max_(?:item_)?unblocked_gap_after_first_(?:spell|item)_block|unblocked_gaps_after_first_spell_block|(?:spell|item|control)_blocked_intervals|control_intervals)$/i,
  durationValLabel: /(?:duration|stun|silence|root|hex|slow|sleep|fear|taunt|disarm|channel|cast_point|cooldown|fade_time|linger|delay|interval|\bsec(?:onds?)?\b)/i,
  directionalKey: /^(?:my_team_gold_lead(?:_at)?|team_gold_lead|highest_lead|deepest_deficit|gold_diff|xp_diff|moved_toward_own_fountain|my_closing_toward_attackers|gold_swing)$/i,
  nonCountKey: /(?:^|_)(?:damage|dmg|gold|xp|hp|health|mana|mp|dist|distance|range|radius|heal|healing|regen|armor|cost|worth|level|speed|per|pct|percent|share|rate|ratio|seconds?|sec|ms|duration|cooldown|cd|delay|amount|diff|delta|swing|lead|deficit|gpm|xpm|kda|score|rank|weight|prob|chance|time|clock)(?:$|_)|kills_and_assists/i,
  nonCountBranchKey: /^(?:gold_by_source|xp_by_source(?:_over_the_game)?|damage_in_my_deaths|my_farm_gold_split(?:_after_10_00)?|gained_total|gained_over_the_game|xp_gained_over_the_game)$/i,
  countKey: /^(?:last_hits|denies|cs|kills|deaths|assists|casts|uses|wards|observers|sentries|smokes|buybacks|buildings|towers|stacks|camps|waves|runes|fights|count)$|(?:^|_)(?:last_hits|denies|cs|kills|deaths|assists|casts|uses|wards|observers|sentries|smokes|buybacks|buildings|towers|fights|count|alive)$|^(?:uses|casts|kills|deaths|assists|wards|smokes|buybacks|buildings|towers|fights)_total$|^(?:allies|enemies)_within_\d+$/i,
  keySecondsRe: /(\d+)s(?![a-z])/gi,
  // A clock a field name states: `at_10_00`, `my_team_deaths_before_10_00`, `gold_at_20_00`, `player_had_it_by_24_59`.
  keyClockRe: /(?:^|_)(?:at|before|after|by)_(\d{1,3})_([0-5]\d)(?=_|$)/g,
  // A field whose value is a minute of the game clock: `minute: 12`, `median_minute: 20`, `median_minute_range: [20, 21]`.
  // Not `minutes` (a length of time) and not `…_at_minute` (a value read at a minute).
  minuteKey: /^(?:minute|median_minute|median_minute_range)$/,
});

export function isIgnoredFactKey(k, extraIgnored = null) {
  return FIELD_SPECS.ignoredKeys.has(k) || /_rule$/.test(k) || Boolean(extraIgnored?.has?.(k));
}

function isShareKey(k, parentKey) {
  return FIELD_SPECS.shareKey.test(k) || (parentKey === 'lane_when_they_met' && FIELD_SPECS.laneOutcomePctKeys.has(k));
}

function isBonusPercentValue(obj, k) {
  return k === 'value' && typeof obj?.key === 'string'
    && (FIELD_SPECS.bonusPercentKey.test(obj.key) || (typeof obj.label === 'string' && FIELD_SPECS.bonusPercentLabel.test(obj.label)));
}

function isDurationKey(k) {
  return !FIELD_SPECS.nonDurationKey.test(k) && FIELD_SPECS.durationKey.test(k);
}

function isDurationVal(obj, k) {
  return k === 'value' && typeof obj?.key === 'string'
    && FIELD_SPECS.durationValLabel.test(`${obj.key} ${obj.label ?? ''}`);
}

function isCountKey(k) {
  return !FIELD_SPECS.nonCountKey.test(k) && !FIELD_SPECS.shareKey.test(k) && !isDurationKey(k) && FIELD_SPECS.countKey.test(k);
}

/**
 * Attach an explicit typed fact envelope onto a tool result object (non-enumerable, zero LLM token cost).
 * @template T
 * @param {T} record
 * @param {{ times?: (number | string)[], numbers?: number[], shares?: number[], durations?: number[], signed?: number[], counts?: number[], ignoredKeys?: string[] }} spec
 * @returns {T}
 */
export function attachFactEnvelope(record, spec) {
  if (!record || typeof record !== 'object' || Array.isArray(record) || !spec || typeof spec !== 'object') return record;
  Object.defineProperty(record, FACT_ENVELOPE, {
    value: Object.freeze({
      times: Array.isArray(spec.times) ? spec.times : [],
      numbers: Array.isArray(spec.numbers) ? spec.numbers : [],
      shares: Array.isArray(spec.shares) ? spec.shares : [],
      durations: Array.isArray(spec.durations) ? spec.durations : [],
      signed: Array.isArray(spec.signed) ? spec.signed : [],
      counts: Array.isArray(spec.counts) ? spec.counts : [],
      ignoredKeys: Array.isArray(spec.ignoredKeys) ? new Set(spec.ignoredKeys) : null,
    }),
    enumerable: false,
    configurable: true,
    writable: false,
  });
  return record;
}

/** Read an explicit typed fact envelope (`[FACT_ENVELOPE]` symbol or plain `__facts` object) from a record. */
export function readFactEnvelope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value[FACT_ENVELOPE] ?? (value.__facts && typeof value.__facts === 'object' && !Array.isArray(value.__facts) ? value.__facts : null);
  if (!raw || typeof raw !== 'object') return null;
  return {
    times: Array.isArray(raw.times) ? raw.times : [],
    numbers: Array.isArray(raw.numbers) ? raw.numbers : [],
    shares: Array.isArray(raw.shares) ? raw.shares : [],
    durations: Array.isArray(raw.durations) ? raw.durations : [],
    signed: Array.isArray(raw.signed) ? raw.signed : [],
    counts: Array.isArray(raw.counts) ? raw.counts : [],
    ignoredKeys: raw.ignoredKeys instanceof Set
      ? raw.ignoredKeys
      : Array.isArray(raw.ignoredKeys)
        ? new Set(raw.ignoredKeys)
        : Array.isArray(raw.ignored_keys)
          ? new Set(raw.ignored_keys)
          : null,
  };
}

function mergeExplicitEnvelope(env, target, { bucket = null, summary = null, untimed = null } = {}) {
  if (!env) return;
  for (const t of env.times) {
    const sec = typeof t === 'number' && Number.isFinite(t) ? Math.round(t) : typeof t === 'string' ? clockToSeconds(t) : null;
    if (sec != null) target.times.add(sec);
  }
  for (const n of env.numbers) {
    if (typeof n !== 'number' || !Number.isFinite(n)) continue;
    const abs = Math.abs(n);
    target.numbers.add(abs);
    target.unsigned?.add(abs);
    if (bucket) bucket.add(abs);
    else untimed?.add(abs);
  }
  for (const sh of env.shares) {
    if (typeof sh !== 'number' || !Number.isFinite(sh)) continue;
    const abs = Math.abs(sh);
    target.numbers.add(abs);
    target.shares.add(abs);
    target.unsigned?.add(abs);
    if (bucket) bucket.add(abs);
    else untimed?.add(abs);
  }
  for (const du of env.durations) {
    if (typeof du !== 'number' || !Number.isFinite(du)) continue;
    const abs = Math.abs(du);
    target.numbers.add(abs);
    target.durations.add(abs);
    target.unsigned?.add(abs);
    if (bucket) bucket.add(abs);
    else untimed?.add(abs);
  }
  for (const sg of env.signed) {
    if (typeof sg !== 'number' || !Number.isFinite(sg)) continue;
    const abs = Math.abs(sg);
    target.numbers.add(abs);
    target.signed.add(sg);
    if (bucket) bucket.add(abs);
    else untimed?.add(abs);
  }
  for (const ct of env.counts) {
    if (typeof ct !== 'number' || !Number.isFinite(ct)) continue;
    const abs = Math.abs(ct);
    target.numbers.add(abs);
    target.unsigned?.add(abs);
    target.counts?.add(abs);
    summary?.add(abs);
    if (bucket) bucket.add(abs);
    else untimed?.add(abs);
  }
}

export function addTextFacts(text, times, numbers, shares = null, unsigned = null, inShare = false, durations = null, inDuration = false) {
  for (const m of text.matchAll(CLOCK_RE)) {
    const t = clockToSeconds(m[0]);
    if (t != null) times.add(t);
  }
  const stripped = text.replace(CLOCK_RE, ' ');
  const textIsDuration = inDuration || FIELD_SPECS.durationValLabel.test(stripped);
  for (const m of stripped.matchAll(/(\d+(?:\.\d+)?)(\s*[%％])?/g)) {
    const n = Number(m[1]);
    if (!Number.isFinite(n)) continue;
    numbers.add(n);
    unsigned?.add(n);
    if (shares && (inShare || m[2] || (n > 0 && n < 1))) shares.add(n);
    if (durations && !m[2]) {
      const after = stripped.slice(m.index + m[0].length);
      if (textIsDuration || SECONDS_UNIT_RE.test(after)) durations.add(n);
    }
  }
}

function recordAheadSigned(obj, signed) {
  if (!obj || typeof obj !== 'object') return;
  if (obj.ahead !== 'my_team' && obj.ahead !== 'enemy') return;
  const dir = obj.ahead === 'enemy' ? -1 : 1;
  const vals = [obj.peak_lead?.value, obj.peak_lead, obj.lead_at_start, obj.lead_at_end];
  for (const v of vals) {
    if (typeof v === 'number' && Number.isFinite(v) && v !== 0) signed.add(dir * Math.abs(v));
  }
}

export function spanOf(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (typeof value.from === 'number') return [value.from, typeof value.to === 'number' ? value.to : value.from];
  if (typeof value.t === 'number') return [value.t, value.t];
  if (typeof value.clock === 'string') {
    const parts = splitClockRange(value.clock);
    const c0 = clockToSeconds(parts[0]?.trim());
    const c1 = parts.length > 1 ? clockToSeconds(parts[1]?.trim()) : null;
    if (c0 != null) return [c0, c1 != null && c1 >= c0 ? c1 : c0];
  }
  if (typeof value.started_at === 'string' && typeof value.fell_at === 'string') {
    const c0 = clockToSeconds(value.started_at.trim());
    const c1 = clockToSeconds(value.fell_at.trim());
    if (c0 != null && c1 != null) return [Math.min(c0, c1), Math.max(c0, c1)];
  }
  if (typeof value.at === 'string') {
    const c0 = clockToSeconds(value.at.trim());
    if (c0 != null) return [c0, c0];
  }
  if (typeof value.first_held?.t === 'number') return [value.first_held.t, value.first_held.t];
  if (typeof value.first_held === 'string') {
    const c0 = clockToSeconds(value.first_held.trim());
    if (c0 != null) return [c0, c0];
  }
  if (typeof value.first_purchased?.t === 'number') return [value.first_purchased.t, value.first_purchased.t];
  if (typeof value.first_purchased === 'string') {
    const c0 = clockToSeconds(value.first_purchased.trim());
    if (c0 != null) return [c0, c0];
  }
  if (typeof value.granted_by_tormentor?.t === 'number') return [value.granted_by_tormentor.t, value.granted_by_tormentor.t];
  if (typeof value.granted_by_tormentor === 'string') {
    const c0 = clockToSeconds(value.granted_by_tormentor.trim());
    if (c0 != null) return [c0, c0];
  }
  return null;
}

/**
 * The clocks a field name states, in seconds: a tool that writes `gold_at_20_00: 1658` says "at 20:00" as surely as
 * one that writes `{ clock: '20:00', gold: 1658 }`, and a sentence that repeats it states what the record holds.
 * @param {string} key
 * @returns {number[]}
 */
export function keyClockTimes(key) {
  const out = [];
  for (const m of String(key).matchAll(FIELD_SPECS.keyClockRe)) out.push(Number(m[1]) * 60 + Number(m[2]));
  return out;
}

/**
 * The clocks a minute field states, in seconds: `median_minute: 21` is the 21:00 a sentence says. Whole minutes
 * only: a fraction (`player_minute: 24.7`) is not a clock anyone writes, and its record carries the clock beside it.
 * @param {string} key
 * @param {unknown} value
 * @returns {number[]}
 */
export function minuteFieldTimes(key, value) {
  if (!FIELD_SPECS.minuteKey.test(String(key))) return [];
  return [].concat(value).filter((n) => Number.isInteger(n) && n >= 0 && n < 600).map((n) => n * 60);
}

/** Times and numbers anywhere inside one value (no summary, no moments). */
export function collectFactsOf(value) {
  const bucket = { times: new Set(), numbers: new Set(), shares: new Set(), durations: new Set(), signed: new Set(), unsigned: new Set(), counts: new Set() };
  const walk = (v, inShare = false, inDirectional = false, parentKey = null, inDuration = false, inCount = false, inNonCountBranch = false) => {
    if (typeof v === 'number') {
      if (Number.isFinite(v)) {
        const abs = Math.abs(v);
        bucket.numbers.add(abs);
        if (inShare || (abs > 0 && abs < 1)) bucket.shares.add(abs);
        if (inDuration) bucket.durations.add(abs);
        if (inCount && !inNonCountBranch && Number.isInteger(abs)) bucket.counts.add(abs);
        if (inDirectional) bucket.signed.add(v);
        else bucket.unsigned.add(abs);
      }
      return;
    }
    if (typeof v === 'string') {
      addTextFacts(v, bucket.times, bucket.numbers, bucket.shares, bucket.unsigned, inShare, bucket.durations, inDuration);
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) walk(x, inShare, inDirectional, null, inDuration, false, inNonCountBranch);
      return;
    }
    if (!v || typeof v !== 'object') return;
    const env = readFactEnvelope(v);
    if (env) mergeExplicitEnvelope(env, bucket);
    recordAheadSigned(v, bucket.signed);
    for (const [k, x] of Object.entries(v)) {
      if (isIgnoredFactKey(k, env?.ignoredKeys)) continue;
      for (const m of k.matchAll(/\d+/g)) { const n = Number(m[0]); bucket.numbers.add(n); bucket.unsigned.add(n); }
      for (const m of k.matchAll(FIELD_SPECS.keySecondsRe)) bucket.durations.add(Number(m[1]));
      for (const t of keyClockTimes(k)) bucket.times.add(t);
      for (const t of minuteFieldTimes(k, x)) bucket.times.add(t);
      if ((k === 't' || k === 'from' || k === 'to') && typeof x === 'number') bucket.times.add(Math.round(x));
      const nextNonCount = inNonCountBranch || FIELD_SPECS.nonCountBranchKey.test(k);
      walk(
        x,
        inShare || isShareKey(k, parentKey) || isBonusPercentValue(v, k),
        inDirectional || FIELD_SPECS.directionalKey.test(k),
        k,
        inDuration || isDurationKey(k) || isDurationVal(v, k),
        !nextNonCount && isCountKey(k),
        nextNonCount,
      );
    }
  };
  walk(value);
  return bucket;
}

/** Extract a `fieldPath -> originalTotal` map from a `truncated_list` notice attached by `truncateToolResult`. */
function truncatedFieldTotals(root) {
  const map = new Map();
  const raw = root?.truncated_list;
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  for (const entry of list) {
    if (typeof entry?.field === 'string' && entry.field && typeof entry.total === 'number' && Number.isFinite(entry.total)) {
      map.set(entry.field, entry.total);
    }
  }
  return map;
}

/** Re-root a `truncatedFieldTotals` map beneath a child path prefix (e.g. `build.` -> stripped). */
function sliceTruncatedTotals(totals, prefix) {
  if (!totals || totals.size === 0 || !prefix) return totals;
  const out = new Map();
  const head = `${prefix}.`;
  for (const [k, v] of totals.entries()) {
    if (k.startsWith(head)) out.set(k.slice(head.length), v);
  }
  return out;
}

/**
 * The counts and summary fields a tool states about its whole answer (stops at arrays and child refs).
 *
 * `ownRows`: read as one cited summary record. A summary's lists are of two kinds: its child records, each with a
 * `ref` of its own (casts, deaths, fights, placements), which speak for themselves and are never read here; and rows
 * with no `ref` (`placed_by_ten_minutes`, `lanes_at_10`, `cs_per_min_by_5m`), which only the summary states and no
 * other citation can reach. With `ownRows` the second kind is read; without it (what a whole answer backs for text
 * that cites nothing) lists stay closed, as before.
 */
export function summaryFactsOf(value, truncatedTotals = null, { ownRows = false } = {}) {
  const totals = truncatedTotals ?? truncatedFieldTotals(value);
  const bucket = { times: new Set(), numbers: new Set(), shares: new Set(), durations: new Set(), signed: new Set(), unsigned: new Set() };
  const top = (v, depth, inShare = false, inDirectional = false, parentKey = null, inDuration = false, path = '') => {
    if (typeof v === 'number') {
      if (Number.isFinite(v)) {
        const abs = Math.abs(v);
        bucket.numbers.add(abs);
        if (inShare || (abs > 0 && abs < 1)) bucket.shares.add(abs);
        if (inDuration) bucket.durations.add(abs);
        if (inDirectional) bucket.signed.add(v);
        else bucket.unsigned.add(abs);
      }
    } else if (typeof v === 'string') {
      addTextFacts(v, bucket.times, bucket.numbers, bucket.shares, bucket.unsigned, inShare, bucket.durations, inDuration);
    } else if (Array.isArray(v)) {
      // Never admit an artificially truncated array's retained length as a gameplay count; use original total if trimmed.
      const len = totals?.has(path) ? totals.get(path) : v.length;
      if (typeof len === 'number' && Number.isFinite(len)) {
        bucket.numbers.add(len);
        bucket.unsigned.add(len);
      }
      for (const x of v) {
        if (typeof x === 'string') addTextFacts(x, bucket.times, bucket.numbers, bucket.shares, bucket.unsigned, false, bucket.durations, inDuration);
        else if (ownRows && x && typeof x === 'object' && !Array.isArray(x) && typeof x.ref !== 'string') top(x, depth + 1, inShare, inDirectional, parentKey, inDuration, path);
      }
    } else if (v && typeof v === 'object' && depth < 4 && !(depth > 0 && typeof v.ref === 'string')) {
      const env = readFactEnvelope(v);
      if (env) mergeExplicitEnvelope(env, bucket);
      recordAheadSigned(v, bucket.signed);
      for (const [k, x] of Object.entries(v)) {
        if (isIgnoredFactKey(k, env?.ignoredKeys)) continue;
        for (const m of k.matchAll(/\d+/g)) { const n = Number(m[0]); bucket.numbers.add(n); bucket.unsigned.add(n); }
        for (const m of k.matchAll(FIELD_SPECS.keySecondsRe)) bucket.durations.add(Number(m[1]));
        for (const t of keyClockTimes(k)) bucket.times.add(t);
        for (const t of minuteFieldTimes(k, x)) bucket.times.add(t);
        if ((k === 't' || k === 'from' || k === 'to') && typeof x === 'number') bucket.times.add(Math.round(x));
        top(
          x,
          depth + 1,
          inShare || isShareKey(k, parentKey) || isBonusPercentValue(v, k),
          inDirectional || FIELD_SPECS.directionalKey.test(k),
          k,
          inDuration || isDurationKey(k) || isDurationVal(v, k),
          path ? `${path}.${k}` : k,
        );
      }
    }
  };
  top(value, 0);
  return bucket;
}

/**
 * The rows a summary printed for other records, in its own order: [the row's ref, the row]. A summary's lists hold
 * rows of two kinds: rows with no `ref`, which only the summary states (`summaryFactsOf` reads them with
 * `ownRows`); and rows that point at another record by its `ref` — the audit's deaths with the ability ready, the
 * overview's fights, a summary's own casts and placements. These are the second kind, wherever in the summary they
 * stand (a list or a single field). A record nested inside a row is not a row of the summary.
 */
export function printedRowsOf(value) {
  const rows = [];
  const walk = (v, depth) => {
    if (Array.isArray(v)) { for (const x of v) walk(x, depth); return; }
    if (!v || typeof v !== 'object' || depth >= 4) return;
    if (depth > 0 && typeof v.ref === 'string') { rows.push([v.ref, v]); return; }
    for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(value, 0);
  return rows;
}

/**
 * Project every source through the exact `truncateToolResult` boundary the model saw.
 * Sources <= `maxToolChars` pass through by reference (preserving `[FACT_ENVELOPE]`);
 * oversized sources are replaced with their exact truncated view.
 */
export function projectModelVisibleSources(sources, maxToolChars = AGENT_DEFAULTS.maxToolChars) {
  const list = [].concat(sources ?? []);
  if (!Number.isFinite(maxToolChars) || maxToolChars <= 0) return list;
  return list.map((src) => {
    if (src == null) return src;
    return truncateToolResult(src, maxToolChars).value;
  });
}

const REF_SUBJECT_RE = /^(?:death|deaths|state|track):([a-z0-9_]+)(?::|$)/;
const REF_WINDOW_RE = /:w(\d{1,2})$/;
const REF_STATE_SEC_RE = /^state:[a-z0-9_]+:(-?\d{1,5})$/;

/**
 * Push death-window verified exposure observations (`window_start` point observation separated from
 * `window_aggregate` totals) so mixed windows never fabricate an unexposed observation at the start
 * or an exposed observation at an unexposed boundary.
 */
function pushDeathExposure(exp, value, subjectHero, windowSec, out) {
  if (!exp || typeof exp !== 'object' || exp.source !== 'replay_verified_visibility_flag') return;
  const to = Number.isFinite(value.t)
    ? Math.round(value.t)
    : typeof value.clock === 'string'
      ? clockToSeconds(value.clock)
      : null;
  const from = to != null ? to - windowSec : null;
  const heroKey = typeof value.hero === 'string' ? value.hero : subjectHero;
  if (typeof exp.at_window_start === 'boolean') {
    out.push({ hero: heroKey, isSubject: true, from, to: from, kind: 'window_start', exposed: exp.at_window_start });
  }
  const aggPos = (typeof exp.seconds_exposed_in_window === 'number' && exp.seconds_exposed_in_window > 0)
    || (typeof exp.seconds_exposed_before_first_damage === 'number' && exp.seconds_exposed_before_first_damage > 0);
  const aggNeg = exp.seconds_exposed_in_window === 0 || exp.seconds_exposed_before_first_damage === 0;
  if (aggPos) out.push({ hero: heroKey, isSubject: true, from, to, kind: 'window_aggregate', exposed: true });
  if (aggNeg) out.push({ hero: heroKey, isSubject: true, from, to, kind: 'window_aggregate', exposed: false });
}

/**
 * Extract structured verified enemy-exposure observations from a model-visible tool record.
 * Every observation carries `{ hero, isSubject, from, to, kind, exposed }`, strictly requiring
 * `source: 'replay_verified_visibility_flag'` or `visibility_source: 'replay_verified_visibility_flag'`.
 * Unverified or all-null records ALWAYS return `[]`.
 */
function collectVerifiedExposures(value, parentVerifiedSource = false, ctx = { subjectHero: null, windowSec: 12, stateSec: null }, depth = 0, out = []) {
  if (!value || typeof value !== 'object' || depth > 5) return out;
  if (Array.isArray(value)) {
    for (const item of value) collectVerifiedExposures(item, parentVerifiedSource, ctx, depth + 1, out);
    return out;
  }
  const hasSource = parentVerifiedSource || value.visibility_source === 'replay_verified_visibility_flag';
  const refStr = typeof value.ref === 'string' ? value.ref : '';
  const refSubject = REF_SUBJECT_RE.exec(refStr)?.[1] ?? null;
  const refWin = REF_WINDOW_RE.exec(refStr)?.[1];
  const refStateSec = REF_STATE_SEC_RE.exec(refStr)?.[1];
  const subjectHero = refSubject ?? ctx.subjectHero ?? (typeof value.hero === 'string' ? value.hero : null);
  const windowSec = refWin != null ? Number(refWin) : Number.isFinite(value.window) ? value.window : ctx.windowSec;
  const stateSec = refStateSec != null ? Number(refStateSec) : (refStr.startsWith('state:') && typeof value.clock === 'string' ? clockToSeconds(value.clock) : ctx.stateSec);
  const nextCtx = { subjectHero, windowSec, stateSec };

  // Shape A: death record with explicit `{ source: 'replay_verified_visibility_flag', ... }`
  const exp = value.exposed_to_enemy;
  if (exp && typeof exp === 'object' && exp.source === 'replay_verified_visibility_flag') {
    pushDeathExposure(exp, value, subjectHero, windowSec, out);
  } else if (typeof exp === 'boolean' && hasSource) {
    // Shape B (`gameState` hero row) or Shape C (`heroTrack` second row)
    const sec = typeof value.clock === 'string'
      ? clockToSeconds(value.clock)
      : Number.isFinite(value.t)
        ? Math.round(value.t)
        : stateSec;
    const rowHero = typeof value.hero === 'string' ? value.hero : subjectHero;
    const isSubject = !subjectHero || !rowHero ? true : rowHero === subjectHero;
    out.push({ hero: rowHero, isSubject, from: sec, to: sec, kind: 'point', exposed: exp });
  }

  // Handle `deathRow` nesting (`around.exposed_to_enemy` has `t`/`clock` on parent `value`)
  if (value.around?.exposed_to_enemy) {
    pushDeathExposure(value.around.exposed_to_enemy, value, subjectHero, windowSec, out);
  }

  for (const [k, v] of Object.entries(value)) {
    if (k === 'gaps' || k === 'rule' || k === 'note' || k === 'around') continue;
    if (v && typeof v === 'object') collectVerifiedExposures(v, hasSource, nextCtx, depth + 1, out);
  }
  return out;
}

/**
 * Build the complete Typed Fact Envelope over model-visible tool sources.
 * @param {any[]} sources
 * @param {{ maxToolChars?: number }} [options]
 */
export function buildFactEnvelope(sources, options = {}) {
  const maxToolChars = options?.maxToolChars === undefined ? AGENT_DEFAULTS.maxToolChars : options.maxToolChars;
  const visibleSources = projectModelVisibleSources(sources, maxToolChars);
  /** @type {{ times: Set<number>, numbers: Set<number>, shares: Set<number>, durations: Set<number>, signed: Set<number>, unsigned: Set<number>, untimed: Set<number>, summary: Set<number>, globalTimes: Set<number>, globalSummary: Set<number>, globalShares: Set<number>, globalDurations: Set<number>, verifiedExposures: { hero: string | null, isSubject: boolean, from: number | null, to: number | null, exposed: boolean }[], moments: { from: number, to: number, numbers: Set<number> }[], refs: Map<string, { at: number | null, times: Set<number>, numbers: Set<number>, shares: Set<number>, durations: Set<number>, signed: Set<number>, unsigned: Set<number>, counts: Set<number>, verifiedExposures: { hero: string | null, isSubject: boolean, from: number | null, to: number | null, exposed: boolean }[], scope: 'summary' | 'record', children: Set<string> }> }} */
  const out = {
    times: new Set(),
    numbers: new Set(),
    shares: new Set(),
    durations: new Set(),
    signed: new Set(),
    unsigned: new Set(),
    untimed: new Set(),
    summary: new Set(),
    globalTimes: new Set(),
    globalSummary: new Set(),
    globalShares: new Set(),
    globalDurations: new Set(),
    verifiedExposures: [],
    moments: [],
    refs: new Map(),
  };

  const walk = (value, bucket, inShare = false, inDirectional = false, parentKey = null, inDuration = false) => {
    if (typeof value === 'number') {
      if (Number.isFinite(value)) {
        const abs = Math.abs(value);
        out.numbers.add(abs);
        if (bucket) bucket.add(abs);
        else out.untimed.add(abs);
        if (inShare || (abs > 0 && abs < 1)) out.shares.add(abs);
        if (inDuration) out.durations.add(abs);
        if (inDirectional) out.signed.add(value);
        else out.unsigned.add(abs);
      }
      return;
    }
    if (typeof value === 'string') {
      addTextFacts(value, out.times, out.numbers, out.shares, out.unsigned, inShare, out.durations, inDuration);
      if (bucket) addTextFacts(value, new Set(), bucket);
      else addTextFacts(value, new Set(), out.untimed);
      return;
    }
    if (Array.isArray(value)) {
      for (const v of value) walk(v, bucket, inShare, inDirectional, null, inDuration);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const env = readFactEnvelope(value);
    recordAheadSigned(value, out.signed);
    const span = spanOf(value);
    const own = span ? new Set() : null;
    const targetBucket = own
      ? { add: (n) => { own.add(n); bucket?.add(n); } }
      : bucket;
    if (env) {
      mergeExplicitEnvelope(env, out, { bucket: targetBucket, summary: out.summary, untimed: out.untimed });
    }
    const add = (n) => {
      out.numbers.add(n);
      out.unsigned.add(n);
      if (bucket) bucket.add(n);
      if (own) own.add(n);
      if (!bucket && !own) out.untimed.add(n);
    };
    for (const [k, v] of Object.entries(value)) {
      if (isIgnoredFactKey(k, env?.ignoredKeys)) continue;
      for (const m of k.matchAll(/\d+/g)) add(Number(m[0]));
      for (const m of k.matchAll(FIELD_SPECS.keySecondsRe)) out.durations.add(Number(m[1]));
      for (const t of keyClockTimes(k)) out.times.add(t);
      for (const t of minuteFieldTimes(k, v)) out.times.add(t);
      if ((k === 't' || k === 'from' || k === 'to') && typeof v === 'number') out.times.add(Math.round(v));
      const nextShare = inShare || isShareKey(k, parentKey) || isBonusPercentValue(value, k);
      const nextDir = inDirectional || FIELD_SPECS.directionalKey.test(k);
      const nextDur = inDuration || isDurationKey(k) || isDurationVal(value, k);
      walk(v, targetBucket, nextShare, nextDir, k, nextDur);
    }
    if (span && own) out.moments.push({ from: span[0], to: span[1], numbers: own });
  };

  const cite = (value, summaryParent = null, path = '', truncatedTotals = null, parentVerifiedSource = false) => {
    if (Array.isArray(value)) {
      for (const v of value) cite(v, summaryParent, path, truncatedTotals, parentVerifiedSource);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const env = readFactEnvelope(value);
    const hasVerifiedSource = parentVerifiedSource || value.visibility_source === 'replay_verified_visibility_flag';
    let nextParent = summaryParent;
    if (typeof value.ref === 'string') {
      const isSummary = value.ref_scope === 'summary';
      const inner = isSummary
        ? summaryFactsOf(value, path ? sliceTruncatedTotals(truncatedTotals, path) : truncatedTotals, { ownRows: true })
        : collectFactsOf(value);
      const at = typeof value.t === 'number' ? value.t
        : typeof value.from === 'number' ? value.from
          : typeof value.first_held?.t === 'number' ? value.first_held.t
            : typeof value.first_held === 'string' ? clockToSeconds(value.first_held.trim())
              : typeof value.first_purchased?.t === 'number' ? value.first_purchased.t
                : typeof value.first_purchased === 'string' ? clockToSeconds(value.first_purchased.trim())
                  : typeof value.granted_by_tormentor?.t === 'number' ? value.granted_by_tormentor.t
                    : typeof value.granted_by_tormentor === 'string' ? clockToSeconds(value.granted_by_tormentor.trim())
                      : typeof value.clock === 'string' ? clockToSeconds(splitClockRange(value.clock)[0])
                        : null;
      const r = out.refs.get(value.ref) ?? {
        at,
        times: new Set(),
        numbers: new Set(),
        shares: new Set(),
        durations: new Set(),
        signed: new Set(),
        unsigned: new Set(),
        counts: new Set(),
        verifiedExposures: [],
        scope: isSummary ? 'summary' : 'record',
        children: new Set(),
        // A summary only: the rows it printed for other records, the row's ref → the game times that row states
        // as printed. Not facts of the summary — a row's record backs what the row says. This is the summary's
        // index of its records: the check reads it to find the record a line names by its clock
        // (`rowRefsNamedBy` in verify.js).
        rows: new Map(),
      };
      for (const t of inner.times) r.times.add(t);
      for (const n of inner.numbers) r.numbers.add(n);
      for (const sh of inner.shares) r.shares.add(sh);
      for (const du of inner.durations) r.durations.add(du);
      for (const sg of inner.signed) r.signed.add(sg);
      for (const un of inner.unsigned) r.unsigned.add(un);
      for (const ct of inner.counts ?? []) r.counts.add(ct);
      if (isSummary) {
        for (const [rowRef, row] of printedRowsOf(value)) {
          if (rowRef === value.ref) continue;
          const at = r.rows.get(rowRef) ?? new Set();
          for (const t of summaryFactsOf(row, null, { ownRows: true }).times) at.add(t);
          r.rows.set(rowRef, at);
        }
      }
      const exps = collectVerifiedExposures(value, hasVerifiedSource);
      if (exps.length) {
        r.verifiedExposures.push(...exps);
      }
      if (r.at == null) r.at = at;
      if (!isSummary && r.scope === 'summary') r.scope = 'record';
      out.refs.set(value.ref, r);
      if (summaryParent && summaryParent !== value.ref) out.refs.get(summaryParent)?.children.add(value.ref);
      nextParent = isSummary ? value.ref : null;
    }
    for (const [k, v] of Object.entries(value)) {
      if (!isIgnoredFactKey(k, env?.ignoredKeys)) cite(v, nextParent, path ? `${path}.${k}` : k, truncatedTotals, hasVerifiedSource);
    }
  };

  for (const rawSrc of visibleSources) {
    const rawTotals = truncatedFieldTotals(rawSrc);
    const childKeys = rawSrc && typeof rawSrc === 'object' && !Array.isArray(rawSrc) ? CONSOLIDATED_CHILD_KEYS[rawSrc.tool] : null;
    const unwrappedPairs = childKeys
      ? childKeys
          .map((k) => ({ src: rawSrc[k], totals: sliceTruncatedTotals(rawTotals, k) }))
          .filter((p) => p.src && typeof p.src === 'object')
      : [];
    const items = unwrappedPairs.length ? unwrappedPairs : [{ src: rawSrc, totals: rawTotals }];
    for (const { src, totals } of items) {
      const srcTotals = totals && totals.size > 0 ? totals : truncatedFieldTotals(src);
      walk(src, null);
      cite(src, null, '', srcTotals);
      const srcExps = collectVerifiedExposures(src);
      if (srcExps.length) out.verifiedExposures.push(...srcExps);
      if (src && typeof src === 'object' && !Array.isArray(src)) {
        const isSingleTimedRecord = spanOf(src) != null && src.ref_scope !== 'summary';
        const top = (v, depth, path = '', inNonCount = false) => {
          if (typeof v === 'number') {
            if (Number.isFinite(v)) {
              const abs = Math.abs(v);
              // Values < 100 in `out.summary` back counted-integer claims (`kind: 'count'`), so never admit
              // non-count quantities (damage, gold, XP, HP, distance, rates) into that `< 100` count pool.
              if (!inNonCount || abs >= 100) out.summary.add(abs);
            }
          } else if (Array.isArray(v)) {
            // Never manufacture a gameplay count from a serialization-truncated array length.
            const len = srcTotals?.has(path) ? srcTotals.get(path) : v.length;
            if (typeof len === 'number' && Number.isFinite(len)) out.summary.add(len);
          } else if (v && typeof v === 'object' && depth < 4) {
            const env = readFactEnvelope(v);
            if (env) {
              for (const ct of env.counts) {
                if (typeof ct === 'number' && Number.isFinite(ct)) out.summary.add(Math.abs(ct));
              }
            }
            for (const [k, x] of Object.entries(v)) {
              if (isIgnoredFactKey(k, env?.ignoredKeys)) continue;
              const nextNonCount = inNonCount || FIELD_SPECS.nonCountBranchKey.test(k) || FIELD_SPECS.nonCountKey.test(k) || FIELD_SPECS.shareKey.test(k) || isDurationKey(k);
              top(x, depth + 1, path ? `${path}.${k}` : k, nextNonCount);
            }
          }
        };
        top(src, 0, '');
        if (!isSingleTimedRecord) {
          const sf = summaryFactsOf(src, srcTotals);
          for (const t of sf.times) out.globalTimes.add(t);
          for (const n of sf.numbers) out.globalSummary.add(n);
          for (const sh of sf.shares) out.globalShares.add(sh);
          for (const du of sf.durations) out.globalDurations.add(du);
        }
      }
    }
  }

  return out;
}
