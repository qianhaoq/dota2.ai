/**
 * The check: what a review states about the game must be in what the tools returned during the run
 * (verifyReview), and how its text is worded (wordingProblems, sightClaims).
 */
import { TRACE_TOOLS } from '../../../packages/review-engine/src/trace/index.js';
import { KNOWLEDGE_TOOLS } from '../knowledgeTools.js';
import { AGENT_TOOLS, unwrapConsolidatedSource } from '../consolidatedTools.js';
import { KNOWN_ZH_NAMES } from '../evidence.js';
import { findZhHeroMisnames } from './zhHeroNames.js';
import {
  BIG,
  BLUEPRINT_TEXTS,
  CHAPTER_TOPICS,
  CLOCK_TOLERANCE,
  FOCUS_DOMAINS,
  FOCUS_TEXTS,
  MAX_BLUEPRINT_ROLES,
  MAX_CHAPTERS,
  MAX_CHAPTER_EVIDENCE,
  MAX_FINDINGS,
  MAX_HIGHLIGHTS,
  MAX_HEADLINE_VALUE, MAX_HIGHLIGHT_EVIDENCE,
  MAX_PLAN_EVIDENCE,
  MAX_REFS,
  MIN_CHAPTERS,
  PLAN_REASONS,
  PLAN_TEXTS,
  TRIVIAL,
} from './schema.js';

/** A non-empty string, trimmed; else null. */
export const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Catch mechanical numeric quotas ("<= 3 deaths", "60+ CS", "不超过 3 次死亡", "не более 3 смертей", "menos de 3 muertes") that Focus Cards and fixes forbid. */
const MECHANICAL_QUOTA = /(?:(?:<=|>=|≤|≥|<|>|\bat\s+(?:most|least)\b|\bno\s+more\s+than\b|\bfewer\s+than\b|\bless\s+than\b|\bkeep\b[^.\n]{0,20}\bunder\b|\b(?:al\s+menos|como\s+m[aá]ximo|no\s+m[aá]s\s+de|menos\s+de|m[aá]ximo|m[ií]nimo)\b|不超过|少于|控制在|至少|不少于|低于|高于|не\s+(?:более|больше|менее|меньше)|меньше|менее|минимум|максимум)\s*\d+(?:\.\d+)?\s*(?:deaths?|kills?|assists?|cs|last\s*hits?|denies|gpm|xpm|wards?|observers?|sentries|times?|muertes?|bajas?|asesinatos?|asistencias?|s[uú]bditos?|creeps?|denegaciones?|centinelas?|veces?|次|死|阵亡|补刀|正补|反补|眼|真眼|假眼|смерт(?:ей|и|ь)?(?![а-яё])|убийств(?:а|о)?(?![а-яё])|ассист(?:ов|а)?(?![а-яё])|крип(?:ов|а)?(?![а-яё])|добиван(?:ий|ия)?(?![а-яё])|денай(?:ев|а)?(?![а-яё])|вард(?:ов|а)?(?![а-яё])|раз(?:а)?(?![а-яё]))|\b\d+\+\s*(?:cs|last\s*hits?|gpm|xpm|wards?|observers?|sentries|denies)\b)/i;
export const isMechanicalQuota = (text) => typeof text === 'string' && MECHANICAL_QUOTA.test(text);

const CLOCK = /(?<![\d:])-?\d{1,3}:[0-5]\d(?![\d:])/g;
const CLOCK_RANGE_SEP = /\s*(?:–|(?<=\d)-)\s*/;
const clockToSeconds = (s) => { const m = String(s).match(/^(-)?(\d{1,3}):([0-5]\d)$/); return m ? (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null; };
const splitClockRange = (s) => String(s ?? '').trim().split(CLOCK_RANGE_SEP);

/** Map-schedule / spawn / objective-rule keywords required in a clause before `kb.map_clocks` may back a clock absent from replay tools. */
const KB_MAP_CLOCK_CONTEXT = /(?:tormentor|roshan|shard|aghanim|rune|bounty|water\s+rune|power\s+rune|lotus|wisdom|shrine|siege|catapult|flagbearer|ranged\s+creep|creep\s+wave|wave|spawn|respawn|unlock|activate|tormentador|fragmento|runa|recompensa|loto|sabidur[ií]a|santuario|asedio|catapulta|abanderado|oleada|aparece|reaparece|desbloquea|activa|痛苦魔方|魔方|肉山|魔晶|神符|赏金|圣水|强化符|莲花|智慧|神龛|攻城车|投石车|旗手|远程兵|兵线|刷新|重生|解锁|激活|терзател|рошан|осколок|рун|лотос|святын|катапульт|осадн|знаменос|волн|появл|респавн)/i;

/** Internal/boilerplate keys that must never pollute fact/number pools or allow quoting forbidden win-chance percentages. */
const IGNORED_FACT_KEYS = new Set([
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
]);
const isIgnoredFactKey = (k) => IGNORED_FACT_KEYS.has(k) || /_rule$/.test(k);
const SHARE_KEY = /(?:^|_)(?:share|rate|pct|percent|ratio)(?:$|_)|^falls_by_my_part$|^magic_resistance$|^own_lanes_(?:won|lost)$|_in_points$/i;
const LANE_OUTCOME_PCT_KEYS = new Set(['won', 'even', 'lost', 'own_lanes_won', 'own_lanes_lost']);
const BONUS_PERCENT_KEY = /(?:^|_)(?:pct|percent|evasion|magic_resistance|magical_armor|spell_resist|spell_reduce|status_resistance|slow_resist|slow_resistance|spell_amp|lifesteal|chance|crit_multiplier|cooldown_reduction|manacost_reduction|restoration_reduction|damage_reduction|miss_rate|cleave|reflect|splash|slow|movement_speed_reduction|spell_vulnerability|mres_reduction)(?:$|_)/i;
const BONUS_PERCENT_LABEL = /%|percent|chance|evasion|resist|spell amp|lifesteal|slow|reduction|cleave/i;
const isShareKey = (k, parentKey) => SHARE_KEY.test(k) || (parentKey === 'lane_when_they_met' && LANE_OUTCOME_PCT_KEYS.has(k));
const isBonusPercentValue = (obj, k) => k === 'value' && typeof obj?.key === 'string'
  && (BONUS_PERCENT_KEY.test(obj.key) || (typeof obj.label === 'string' && BONUS_PERCENT_LABEL.test(obj.label)));
/** Keys whose numeric values represent durations/intervals in seconds (excludes counts like `my_observers_with_known_lifespan` or timestamps like `at_sec`). */
const NON_DURATION_KEY = /(?:with_known_lifespan|^at_sec$|_per_s$|_per_sec$)/i;
const DURATION_KEY = /^(?:seconds|sec|duration|durations|lifespan|delay|dt|cd|cooldown|cooldowns|cooldown_by_level|elapsed|respawn_in|idle|lasted|before_death|cast_point|fade_time|channel_time|disarm_melee|disarm_range)$|(?:^|_)(?:seconds|sec|duration|durations|cooldown|cooldowns|delay|lifespan)(?:$|_)|(?:_s|_dt)$|^(?:max_(?:item_)?unblocked_gap_after_first_(?:spell|item)_block|unblocked_gaps_after_first_spell_block|(?:spell|item|control)_blocked_intervals|control_intervals)$/i;
const DURATION_VAL_LABEL = /(?:duration|stun|silence|root|hex|slow|sleep|fear|taunt|disarm|channel|cast_point|cooldown|fade_time|linger|delay|interval|\bsec(?:onds?)?\b)/i;
const isDurationKey = (k) => !NON_DURATION_KEY.test(k) && DURATION_KEY.test(k);
const isDurationVal = (obj, k) => k === 'value' && typeof obj?.key === 'string'
  && DURATION_VAL_LABEL.test(`${obj.key} ${obj.label ?? ''}`);
/** Only fields guaranteed to be player-team-relative signed values (NOT `peak_lead`/`lead_at_start` magnitudes, `attackers_closing_toward_me` enemy-subject values, or `radiant_*` series). */
const DIRECTIONAL_KEY = /^(?:my_team_gold_lead(?:_at)?|team_gold_lead|highest_lead|deepest_deficit|gold_diff|xp_diff|moved_toward_own_fountain|my_closing_toward_attackers|gold_swing)$/i;
const KEY_SECONDS_RE = /(\d+)s(?![a-z])/gi;
const MOMENT_TOLERANCE = 15;

function addText(text, times, numbers, shares = null, unsigned = null, inShare = false, durations = null, inDuration = false) {
  for (const m of text.matchAll(CLOCK)) { const t = clockToSeconds(m[0]); if (t != null) times.add(t); }
  const stripped = text.replace(CLOCK, ' ');
  const textIsDuration = inDuration || DURATION_VAL_LABEL.test(stripped);
  for (const m of stripped.matchAll(/(\d+(?:\.\d+)?)(\s*[%％])?/g)) {
    const n = Number(m[1]);
    if (!Number.isFinite(n)) continue;
    numbers.add(n);
    unsigned?.add(n);
    if (shares && (inShare || m[2] || (n > 0 && n < 1))) shares.add(n);
    if (durations && !m[2]) {
      const after = stripped.slice(m.index + m[0].length);
      if (textIsDuration || SECONDS_UNIT.test(after)) durations.add(n);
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

function spanOf(value) {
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
  return null;
}

/**
 * Extract structured, patch-verified KB facts returned by KB/Wiki tools during this run.
 * Strictly rejects `stale_unverified` records and `patch_matched === false` records so stale
 * 2024 numbers or cross-patch constants can NEVER enter the verified pool.
 */
export function collectKnowledgeFacts(kbSources) {
  const out = {
    constants: new Set(),
    percentages: new Set(),
    durations: new Set(),
    map_clocks: new Set(),
  };
  for (const src of [].concat(kbSources ?? [])) {
    if (!src || typeof src !== 'object' || src.error) continue;
    if (src.freshness === 'stale_unverified' || src.patch_matched === false) continue;
    const vf = src.kb_verified_facts && typeof src.kb_verified_facts === 'object'
      ? src.kb_verified_facts
      : (Array.isArray(src.constants) || Array.isArray(src.percentages) || Array.isArray(src.durations) || Array.isArray(src.map_clocks) ? src : null);
    if (!vf || vf.freshness === 'stale_unverified' || vf.patch_matched === false) continue;
    for (const c of vf.constants ?? []) if (typeof c === 'number' && Number.isFinite(c)) out.constants.add(Math.abs(c));
    for (const p of vf.percentages ?? []) if (typeof p === 'number' && Number.isFinite(p)) out.percentages.add(Math.abs(p));
    for (const d of vf.durations ?? []) if (typeof d === 'number' && Number.isFinite(d)) out.durations.add(Math.abs(d));
    for (const clk of vf.map_clocks ?? []) {
      const sec = clockToSeconds(clk);
      if (sec != null) out.map_clocks.add(sec);
    }
  }
  return out;
}

/**
 * Everything checkable in the tool results of a run:
 * - `times`: every game time (seconds), `numbers`: every number, anywhere;
 * - `shares`: numbers that come from ratios/shares/percentages (preventing raw integers like `n: 1` from backing "100%");
 * - `durations`: numbers that come from duration/seconds/cooldown/delay fields (preventing CS/level integers from backing "N seconds");
 * - `signed` / `unsigned`: signed directional values (`*_lead`, `moved_toward_*`, `diff`, `ahead`-qualified leads) vs unsigned values to catch sign inversions;
 * - `untimed`: numbers occurring outside any timed moment record (e.g. static item costs, untimed totals);
 * - `summary`: the counts and totals a tool states at its top level (and one
 *   level down: by_target, killed_by, the scoreboard), plus list lengths;
 * - `moments`: for every record that has a time or a time span, the numbers
 *   inside that record — what the tools said about that moment;
 * - `refs`: for every record with a `ref`, its own time and every time and
 *   number inside it — what a sentence citing that ref may state.
 */
export function collectFacts(sources) {
  /** @type {{ times: Set<number>, numbers: Set<number>, shares: Set<number>, durations: Set<number>, signed: Set<number>, unsigned: Set<number>, untimed: Set<number>, summary: Set<number>, moments: { from: number, to: number, numbers: Set<number> }[], refs: Map<string, { at: number | null, times: Set<number>, numbers: Set<number>, shares: Set<number>, durations: Set<number>, signed: Set<number>, unsigned: Set<number>, scope: 'summary' | 'record', children: Set<string> }> }} */
  const out = { times: new Set(), numbers: new Set(), shares: new Set(), durations: new Set(), signed: new Set(), unsigned: new Set(), untimed: new Set(), summary: new Set(), moments: [], refs: new Map() };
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
      addText(value, out.times, out.numbers, out.shares, out.unsigned, inShare, out.durations, inDuration);
      if (bucket) addText(value, new Set(), bucket);
      else addText(value, new Set(), out.untimed);
      return;
    }
    if (Array.isArray(value)) { for (const v of value) walk(v, bucket, inShare, inDirectional, null, inDuration); return; }
    if (!value || typeof value !== 'object') return;
    recordAheadSigned(value, out.signed);
    const span = spanOf(value);
    const own = span ? new Set() : null;
    const add = (n) => { out.numbers.add(n); out.unsigned.add(n); if (bucket) bucket.add(n); if (own) own.add(n); if (!bucket && !own) out.untimed.add(n); };
    for (const [k, v] of Object.entries(value)) {
      if (isIgnoredFactKey(k)) continue;
      // A field name can carry a number the reader will repeat ("deaths_within_12s").
      for (const m of k.matchAll(/\d+/g)) add(Number(m[0]));
      for (const m of k.matchAll(KEY_SECONDS_RE)) out.durations.add(Number(m[1]));
      if ((k === 't' || k === 'from' || k === 'to') && typeof v === 'number') out.times.add(Math.round(v));
      const nextShare = inShare || isShareKey(k, parentKey) || isBonusPercentValue(value, k);
      const nextDir = inDirectional || DIRECTIONAL_KEY.test(k);
      const nextDur = inDuration || isDurationKey(k) || isDurationVal(value, k);
      if (own) { const both = { add: (n) => { own.add(n); bucket?.add(n); } }; walk(v, both, nextShare, nextDir, k, nextDur); }
      else walk(v, bucket, nextShare, nextDir, k, nextDur);
    }
    if (span && own) out.moments.push({ from: span[0], to: span[1], numbers: own });
  };
  // Records by ref: a second, self-contained pass so a record's set holds its whole subtree.
  // When walking a summary tool result (`ref_scope: 'summary'`), track the child refs nested inside
  // that same tool result object so repair hints can point directly to the exact child ref without
  // ever loosening summary-ref verification.
  const cite = (value, summaryParent = null) => {
    if (Array.isArray(value)) { for (const v of value) cite(v, summaryParent); return; }
    if (!value || typeof value !== 'object') return;
    let nextParent = summaryParent;
    if (typeof value.ref === 'string') {
      const isSummary = value.ref_scope === 'summary';
      // A summary ref covers the tool's own counts and totals, not the records nested below it.
      const inner = isSummary ? summaryFactsOf(value) : collectFactsOf(value);
      const at = typeof value.t === 'number' ? value.t
        : typeof value.from === 'number' ? value.from
          : typeof value.first_held?.t === 'number' ? value.first_held.t
            : typeof value.clock === 'string' ? clockToSeconds(splitClockRange(value.clock)[0])
              : null;
      const r = out.refs.get(value.ref) ?? { at, times: new Set(), numbers: new Set(), shares: new Set(), durations: new Set(), signed: new Set(), unsigned: new Set(), scope: isSummary ? 'summary' : 'record', children: new Set() };
      for (const t of inner.times) r.times.add(t);
      for (const n of inner.numbers) r.numbers.add(n);
      for (const sh of inner.shares) r.shares.add(sh);
      for (const du of inner.durations) r.durations.add(du);
      for (const sg of inner.signed) r.signed.add(sg);
      for (const un of inner.unsigned) r.unsigned.add(un);
      if (r.at == null) r.at = at;
      if (!isSummary && r.scope === 'summary') r.scope = 'record';
      out.refs.set(value.ref, r);
      if (summaryParent && summaryParent !== value.ref) out.refs.get(summaryParent)?.children.add(value.ref);
      // Only direct child records belong to a summary ref; stop propagating into grandchildren (e.g. death.nearby_fight).
      nextParent = isSummary ? value.ref : null;
    }
    for (const [k, v] of Object.entries(value)) if (!isIgnoredFactKey(k)) cite(v, nextParent);
  };
  for (const rawSrc of [].concat(sources ?? [])) {
    for (const src of unwrapConsolidatedSource(rawSrc)) {
      walk(src, null);
      cite(src);
      if (src && typeof src === 'object' && !Array.isArray(src)) {
        const top = (v, depth) => {
          if (typeof v === 'number') { if (Number.isFinite(v)) out.summary.add(Math.abs(v)); }
          else if (Array.isArray(v)) out.summary.add(v.length);
          // Arrays stop recursion above, so descending into direct object fields admits nested summary maps
          // (e.g. recent_player_trends.laning.avg_last_hits_at_10.value) and explicitly fetched single detail
          // records (e.g. siege_report { push: 12 } -> push.hitting_count) into prose counts without leaking
          // unopened array rows; summaryFactsOf still isolates summary refs via `!(depth > 0 && typeof v.ref === 'string')`.
          else if (v && typeof v === 'object' && depth < 4) {
            for (const [k, x] of Object.entries(v)) {
              if (isIgnoredFactKey(k)) continue;
              top(x, depth + 1);
            }
          }
        };
        top(src, 0);
      }
    }
  }
  return out;
}

/** Times and numbers anywhere inside one value (no summary, no moments). */
function collectFactsOf(value) {
  const times = new Set(); const numbers = new Set(); const shares = new Set(); const durations = new Set(); const signed = new Set(); const unsigned = new Set();
  const walk = (v, inShare = false, inDirectional = false, parentKey = null, inDuration = false) => {
    if (typeof v === 'number') {
      if (Number.isFinite(v)) {
        const abs = Math.abs(v);
        numbers.add(abs);
        if (inShare || (abs > 0 && abs < 1)) shares.add(abs);
        if (inDuration) durations.add(abs);
        if (inDirectional) signed.add(v);
        else unsigned.add(abs);
      }
      return;
    }
    if (typeof v === 'string') { addText(v, times, numbers, shares, unsigned, inShare, durations, inDuration); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, inShare, inDirectional, null, inDuration); return; }
    if (!v || typeof v !== 'object') return;
    recordAheadSigned(v, signed);
    for (const [k, x] of Object.entries(v)) {
      if (isIgnoredFactKey(k)) continue;
      for (const m of k.matchAll(/\d+/g)) { const n = Number(m[0]); numbers.add(n); unsigned.add(n); }
      for (const m of k.matchAll(KEY_SECONDS_RE)) durations.add(Number(m[1]));
      if ((k === 't' || k === 'from' || k === 'to') && typeof x === 'number') times.add(Math.round(x));
      walk(x, inShare || isShareKey(k, parentKey) || isBonusPercentValue(v, k), inDirectional || DIRECTIONAL_KEY.test(k), k, inDuration || isDurationKey(k) || isDurationVal(v, k));
    }
  };
  walk(value);
  return { times, numbers, shares, durations, signed, unsigned };
}

/** The counts a tool states about its whole answer: top-level numbers, one level of maps, list lengths. */
function summaryFactsOf(value) {
  const times = new Set(); const numbers = new Set(); const shares = new Set(); const durations = new Set(); const signed = new Set(); const unsigned = new Set();
  const top = (v, depth, inShare = false, inDirectional = false, parentKey = null, inDuration = false) => {
    if (typeof v === 'number') {
      if (Number.isFinite(v)) {
        const abs = Math.abs(v);
        numbers.add(abs);
        if (inShare || (abs > 0 && abs < 1)) shares.add(abs);
        if (inDuration) durations.add(abs);
        if (inDirectional) signed.add(v);
        else unsigned.add(abs);
      }
    } else if (typeof v === 'string') addText(v, times, numbers, shares, unsigned, inShare, durations, inDuration);
    // A list is its length, and the game times it names (deaths_where lists deaths by their clock): not the records it may hold.
    else if (Array.isArray(v)) { numbers.add(v.length); unsigned.add(v.length); for (const x of v) if (typeof x === 'string') addText(x, times, numbers, shares, unsigned, false, durations, inDuration); }
    // A field's name can state a measure (observers_within_1600): its number is the record's,
    // as collectFactsOf reads it for a whole record. Descend through nested summary maps (e.g.
    // recent_player_trends.laning.avg_last_hits_at_10.value) while stopping at arrays and child refs.
    else if (v && typeof v === 'object' && depth < 4 && !(depth > 0 && typeof v.ref === 'string')) {
      recordAheadSigned(v, signed);
      for (const [k, x] of Object.entries(v)) {
        if (isIgnoredFactKey(k)) continue;
        for (const m of k.matchAll(/\d+/g)) { const n = Number(m[0]); numbers.add(n); unsigned.add(n); }
        for (const m of k.matchAll(KEY_SECONDS_RE)) durations.add(Number(m[1]));
        if ((k === 't' || k === 'from' || k === 'to') && typeof x === 'number') times.add(Math.round(x));
        top(x, depth + 1, inShare || isShareKey(k, parentKey) || isBonusPercentValue(v, k), inDirectional || DIRECTIONAL_KEY.test(k), k, inDuration || isDurationKey(k) || isDurationVal(v, k));
      }
    }
  };
  top(value, 0);
  return { times, numbers, shares, durations, signed, unsigned };
}

/** A number of seconds is a length of time, not a count of things: tools give it with a decimal and prose rounds it. */
const SECONDS_UNIT = /^\s*(秒|seconds?\b|secs?\b|segundos?\b|seg\.?(?![a-záéíóúñ])|s\b|сек(?:унд[ауы]?)?(?![а-яё])|с(?![а-яё]))/i;
const COUNT_UNIT = /^\s*(次|个|人|波|场|秒|座|补刀|正补|反补|假眼|真眼|开雾|买活|助攻|times?\b|deaths?\b|kills?\b|assists?\b|casts?\b|fights?\b|seconds?\b|secs?\b|segundos?\b|seg\.?(?![a-záéíóúñ])|veces?\b|muertes?\b|bajas?\b|asesinatos?\b|asistencias?\b|peleas?\b|lanzamientos?\b|casteos?\b|s[uú]bditos?\b|creeps?\b|denegaciones?\b|centinelas?\b|humos?\b|recompras?\b|s\b|cs\b|last\s*hits?\b|denies\b|wards?\b|observers?\b|sentries\b|smokes?\b|buybacks?\b|раз(?:а)?(?![а-яё])|смерт(?:ей|и|ь)?(?![а-яё])|убийств(?:а|о)?(?![а-яё])|каст(?:ов|а)?(?![а-яё])|драк(?:и|а)?(?![а-яё])|файт(?:ов|а)?(?![а-яё])|сек(?:унд[ауы]?)?(?![а-яё]))/i;

/** Words that mark a number as an approximation ("约 5200", "about 5,200", "5200 左右"): only such a number may be off the tool's. */
// A bare 约 is "about" — not the end of a word that has it (节约 "save", 预约, 合约 …: "节约 11000 金币" is exact).
const APPROX_BEFORE = /((?<![节预制合签条公简隐邀违履特婚赴誓契规爽失毁解续租])约|大约|大概|将近|about|around|roughly|nearly|approximately|unos|unas|cerca\s+de|alrededor\s+de|aproximadamente|aprox\.?|casi|около|примерно|приблизительно|почти|~|～|≈)\s*$/i;
// 左右/上下 may follow a unit: "11100 码左右", "5000 金左右".
const APPROX_AFTER = /^\s*(?:码|米|金币|金|经济|经验|点|秒|分钟|次|个|人|units?|gold)?\s*(左右|上下)/i;

/** Directional prefixes right before a big number to detect sign inversions ("我方领先 4500" when lead was -4500). */
const NEG_OP_BEFORE = /(?:^|[\s（(，,、：:;；])[-−]\s*$/;
const POS_OP_BEFORE = /(?:^|[\s（(，,、：:;；])\+\s*$/;
const NEG_FOUNTAIN_BEFORE = /(?<!不)(?:远离(?:自家)?泉水|背离(?:自家)?泉水|\bmoved\s+away\s+from\s+(?:own\s+)?fountain(?:\s+by)?|\bse\s+alej[oó]\s+de\s+(?:la\s+|su\s+)?fuente(?:\s+en)?|\balej[aá]ndose\s+de\s+(?:la\s+|su\s+)?fuente(?:\s+en)?|отдалил(?:ся|ась|ись)?\s+от\s+(?:сво[её]го\s+)?фонтана(?:\s+на)?|уш[её]л\s+от\s+(?:сво[её]го\s+)?фонтана(?:\s+на)?)\s*(?:约|大约|大概|将近|about|around|roughly|nearly|approximately|unos|unas|cerca\s+de|alrededor\s+de|aproximadamente|aprox\.?|casi|около|примерно|приблизительно|почти|~|～|≈)?\s*$/i;
const POS_FOUNTAIN_BEFORE = /(?<!不)(?:往家走了?|朝(?:自家)?泉水走了?|\bmoved\s+toward\s+(?:own\s+)?fountain(?:\s+by)?|\bse\s+acerc[oó]\s+a\s+(?:la\s+|su\s+)?fuente(?:\s+en)?|\bavanz[oó]\s+hacia\s+(?:la\s+|su\s+)?fuente(?:\s+en)?|приблизил(?:ся|ась|ись)?\s+к\s+(?:сво[её]му\s+)?фонтану(?:\s+на)?|двинул(?:ся|ась|ись)?\s+к\s+(?:сво[её]му\s+)?фонтану(?:\s+на)?)\s*(?:约|大约|大概|将近|about|around|roughly|nearly|approximately|unos|unas|cerca\s+de|alrededor\s+de|aproximadamente|aprox\.?|casi|около|примерно|приблизительно|почти|~|～|≈)?\s*$/i;
const NEG_LEAD_BEFORE = /(?<!不)(?:落后|亏|\bbehind(?:\s+by)?|\bdown(?:\s+by)?|\btrailing(?:\s+by)?|\bdeficit(?:\s+of)?|\bpor\s+detr[aá]s(?:\s+en|\s+por)?|\batr[aá]s(?:\s+en|\s+por)?|\babajo(?:\s+por)?|\bd[eé]ficit(?:\s+de)?|\bdesventaja(?:\s+de)?|отставан(?:ие|ием)(?:\s+(?:в|на))?|отста[её]т\s+на|отставали?\s+на|в\s+минусе\s+на|проигрыва(?:ет|ют|ли)\s+на)\s*(?:约|大约|大概|将近|about|around|roughly|nearly|approximately|unos|unas|cerca\s+de|alrededor\s+de|aproximadamente|aprox\.?|casi|около|примерно|приблизительно|почти|~|～|≈)?\s*$/i;
const POS_LEAD_BEFORE = /(?<!不)(?:领先|\bahead(?:\s+by)?|\bup(?:\s+by)?|\bleading(?:\s+by)?|\blead(?:\s+of)?|\bpor\s+delante(?:\s+en|\s+por)?|\badelante(?:\s+en|\s+por)?|\barriba(?:\s+por)?|\bventaja(?:\s+de)?|\blideraba(?:n)?(?:\s+por)?|преимуществ(?:о|ом)(?:\s+(?:в|на))?|впереди\s+на|ве(?:д[её]т|дут|ли)\s+на|в\s+плюсе\s+на)\s*(?:约|大约|大概|将近|about|around|roughly|nearly|approximately|unos|unas|cerca\s+de|alrededor\s+de|aproximadamente|aprox\.?|casi|около|примерно|приблизительно|почти|~|～|≈)?\s*$/i;
const ENEMY_PREP_PHRASE = /(?:向|朝|往|远离|背离|离开)\s*(?:敌方|对面|对手|对方|敌人)|\b(?:toward|towards|away\s+from)\s+(?:the\s+)?(?:enem(?:y|ies)|opponents?)\b|\b(?:hacia|lejos\s+de)\s+(?:el\s+|los\s+)?(?:enemigos?|rivales?|oponentes?)\b|(?:к|от)\s+(?:враг(?:у|ам|а)|противник(?:у|ам|а)|соперник(?:у|ам|а))/gi;
const ENEMY_SUBJECT = /(?:敌方|对面|对手|对方|敌人|\b(?:the\s+)?enem(?:y|ies)(?:'s)?\b|\btheir(?:\s+team)?\b|\b(?:opposing|opponent(?:'s)?)\s+team\b|\bopponents?\b|\bthey\b|\b(?:el\s+equipo\s+enemigo|los\s+enemigos|el\s+enemigo|los\s+rivales|sus\s+rivales|ellos)\b|враг(?:и|ов)?|вражеск(?:ая|ой)\s+команд(?:а|ы)|противник(?:и|ов)?|соперник(?:и|ов)?|их\s+команд(?:а|ы))/i;
const MY_SUBJECT = /(?:我方|己方|你方|你们|我们|自家|自己|你(?![方们])|\b(?:my|your|our)\s+team\b|\byou\b|\bwe\b|\b(?:mi|tu|nuestro)\s+equipo\b|\b(?:t[uú]|nosotros)\b|(?:наш(?:а|ей)|ваш(?:а|ей)|тво(?:я|ей))\s+команд(?:а|ы)|(?<![а-яё])(?:мы|вы|ты)(?![а-яё]))/i;
const FACTION_SUBJECT = /(?:天辉|夜魇|\bradiant\b|\bdire\b|сил(?:ы)?\s+света|сил(?:ы)?\s+тьмы)/i;
const RANGE_DASH_BEFORE = /\d\s*[-−–]\s*$/;
const STAT_BONUS_AFTER = /^\s*(?:(?:hp|health|mana|mp|dmg|damage|armor|attack\s*speed|as|move(?:ment)?\s*speed|ms|range|cast\s*range|radius|all\s*stats|str|agi|int|strength|agility|intelligence|magic\s*resist)\b|生命值?|血量|蓝量|魔法值?|攻击力?|护甲|攻速|移速|施法距离|攻击距离|伤害|属性|力量|敏捷|智力)/i;

/** Non-factual static Dota 2 role & building-tier labels (e.g. `4号位`/`pos 4`, `4塔`/`tier 4`/`T4`) exempt only in `evidence.fact`. Factual match values like levels (`level 6`) and fight headcounts (`5v5`) remain strictly verified against cited replay records. */
const SHORTHAND_POS_BEFORE = /\bpos(?:ition)?\s*$/i;
const SHORTHAND_POS_AFTER = /^\s*号位/;
const SHORTHAND_TIER_BEFORE = /(?:\btier\s*|(?<![A-Za-z])T)$/i;
const SHORTHAND_TIER_AFTER = /^\s*(?:塔|号塔|级塔)/;

function isDotaShorthand(value, raw, before, after, percent, decimal) {
  if (percent || decimal || value >= BIG || !Number.isInteger(value)) return false;
  if (value >= 1 && value <= 5) {
    if (SHORTHAND_POS_BEFORE.test(before) || SHORTHAND_POS_AFTER.test(after)) return true;
  }
  if (value >= 1 && value <= 4) {
    if (SHORTHAND_TIER_BEFORE.test(before) || SHORTHAND_TIER_AFTER.test(after)) return true;
  }
  return false;
}

/** Clock times and numbers a piece of review text states. `counted` = followed by a counting word ("7 次", "11 deaths", "9.3 seconds"). */
export function statedFacts(text) {
  const times = []; const numbers = [];
  const s = String(text ?? '');
  const rest = s.replace(CLOCK, (m) => { times.push(m); return ' '; });
  for (const m of rest.matchAll(/\d[\d,]*(?:\.\d+)?(\s*k\b|万)?/gi)) {
    const unit = m[1];
    const mult = !unit ? 1 : unit === '万' ? 10000 : 1000;
    const raw = m[0].replace(/(?:\s*k|万)$/i, '').replace(/,/g, '');
    const value = Number(raw) * mult;
    if (!Number.isFinite(value)) continue;
    const before = rest.slice(Math.max(0, m.index - 16), m.index);
    const after = rest.slice(m.index + m[0].length);
    const percent = /^\s*[%％]/.test(after);
    const decimal = raw.includes('.') && !unit;
    const approx = Boolean(unit) || APPROX_BEFORE.test(before) || APPROX_AFTER.test(after);
    const shorthand = isDotaShorthand(value, raw, before, after, percent, decimal);
    numbers.push({
      text: percent ? `${m[0].trim()}%` : m[0].trim(),
      value,
      approx,
      decimal,
      counted: COUNT_UNIT.test(after),
      ...(SECONDS_UNIT.test(after) ? { seconds: true } : {}),
      ...(percent ? { percent } : {}),
      ...(shorthand ? { shorthand: true } : {}),
    });
  }
  return { times, numbers };
}

/** Find big numbers (>= BIG) whose explicit direction/sign contradicts every directional value in `signed`. Never bypassed by unrelated unsigned numbers. */
function signMismatches(text, signed) {
  if (!signed || signed.size === 0 || typeof text !== 'string' || !text) return [];
  const rest = text.replace(CLOCK, ' ');
  const out = [];
  for (const m of rest.matchAll(/\d[\d,]*(?:\.\d+)?(\s*k\b|万)?/gi)) {
    const unit = m[1];
    const mult = !unit ? 1 : unit === '万' ? 10000 : 1000;
    const raw = m[0].replace(/(?:\s*k|万)$/i, '').replace(/,/g, '');
    const value = Number(raw) * mult;
    if (!Number.isFinite(value) || value < BIG) continue;
    const after = rest.slice(m.index + m[0].length);
    if (/^\s*[%％]/.test(after)) continue;
    const before = rest.slice(Math.max(0, m.index - 28), m.index);
    if (RANGE_DASH_BEFORE.test(before)) continue;
    const clauseBefore = rest.slice(Math.max(0, m.index - 48), m.index).split(/[。；;！？!?\n，,]/).at(-1) ?? '';
    let rawSign = 0;
    let kind = null;
    let dirMatch = null;
    if (NEG_OP_BEFORE.test(before)) { rawSign = -1; kind = 'op'; dirMatch = clauseBefore.match(NEG_OP_BEFORE); }
    else if (POS_OP_BEFORE.test(before)) { rawSign = 1; kind = 'op'; dirMatch = clauseBefore.match(POS_OP_BEFORE); }
    else if (NEG_FOUNTAIN_BEFORE.test(before)) { rawSign = -1; kind = 'fountain'; }
    else if (POS_FOUNTAIN_BEFORE.test(before)) { rawSign = 1; kind = 'fountain'; }
    else if (NEG_LEAD_BEFORE.test(before)) { rawSign = -1; kind = 'lead'; dirMatch = clauseBefore.match(NEG_LEAD_BEFORE); }
    else if (POS_LEAD_BEFORE.test(before)) { rawSign = 1; kind = 'lead'; dirMatch = clauseBefore.match(POS_LEAD_BEFORE); }
    if (!rawSign) continue;
    // Skip "+250 HP" / "+300 damage" item/ability stat bonuses so they aren't misread as directional leads.
    if (kind === 'op' && rawSign > 0 && STAT_BONUS_AFTER.test(after)) continue;

    // Normalize the clause's grammatical subject to the tool's player-relative perspective (`my_team_*`).
    let perspective = 1;
    if (kind !== 'fountain') {
      const prefix = (dirMatch ? clauseBefore.slice(0, dirMatch.index) : clauseBefore).replace(ENEMY_PREP_PHRASE, ' ');
      if (FACTION_SUBJECT.test(prefix)) continue;
      const myM = prefix.match(MY_SUBJECT);
      const enM = prefix.match(ENEMY_SUBJECT);
      if (myM && enM) perspective = myM.index < enM.index ? 1 : -1;
      else if (enM) perspective = -1;
      else if (myM) perspective = 1;
      else if (kind === 'lead') continue; // Do not reject verbal lead/behind claims when the subject cannot be established.
    }
    const statedSign = rawSign * perspective;
    const approx = Boolean(unit) || APPROX_BEFORE.test(before) || APPROX_AFTER.test(after);
    const tol = approx ? value * 0.06 : 1;
    if (has(signed, statedSign * value, tol)) continue;
    if (has(signed, -statedSign * value, tol)) out.push(`${statedSign > 0 ? '+' : '-'}${m[0].trim()}`);
  }
  return out;
}

/**
 * Statements about who could see whom. A replay trace holds positions and
 * distances, never vision (fog of war, wards): such a statement cannot be
 * backed by any tool, however it is worded. A sentence that says the data
 * does not show it is not a claim.
 * @returns {string[]} the offending phrases
 */
const SIGHT = [
  /(?:在|进入|出现在|站在|走进|暴露在|离开|脱离)[^，。；！？\n]{0,12}视野|视野[里内中]|(?:没有?|有|丢了|失去|缺乏|拿到|获得|取得)视野|视野盲区|摸黑|(?:走|钻|探|踏)进黑(?!皇)|(?:在|进入|走进|躲在|从|探)[^，。；！？\n]{0,6}(?:战争)?迷雾|被(?:敌方|对面)?(?:假眼|眼位?)照到|看得[见到]|看不[见到]|没看[见到]|(?:看见|看到|发现)了?你/g,
  /\b(?:in|within|into|out of|outside|had|has|have|no|without|lost|gave|gives|lack(?:ed|ing)?\s+of?)\s+(?:(?:your|their|his|her|its|the|enemy|enemy's|full|any)\s+){0,3}(?:vision|sight|line of sight)\b|\b(?:could(?:n't| not)?|can(?:'t|not)?|did(?:n't| not)|never)\s+see\b|\bsaw\s+you\b|\bspotted\s+(?:you|by)\b|\b(?:in|into|from)\s+(?:the\s+)?fog(?:\s+of\s+war)?\b|\bwalk(?:ing|ed)\s+blind\b|\bunder\s+(?:their|enemy)\s+(?:observer|ward)\b|\bvisible\s+to\b/gi,
  /(?:в поле зрения|в\s+(?:тво[её]м|вашем|их)\s+обзоре|под (?:вижном|обзором|вардом)|без (?:вижна|обзора)|(?:не было|нет) (?:вижна|обзора)|в тумане войны|из тумана|вслепую|(?:не\s+)?(?:у?видели?|заметили?)\s+(?:тебя|вас)|мог(?:ла|ли)?\s+(?:у?видеть|заметить))/gi,
  /\b(?:en\s+(?:su|tu|la)\s+visi[oó]n|bajo\s+(?:su\s+|el\s+)?(?:ward|centinela|visi[oó]n)|sin\s+visi[oó]n|no\s+(?:ten[ií]a|tiene)(?:s|n)?\s+visi[oó]n|en\s+la\s+niebla(?:\s+de\s+guerra)?|desde\s+la\s+niebla|a\s+ciegas|(?:no\s+)?te\s+(?:vieron|vio|detectaron)|pod[ií]an?\s+verte|visible\s+para\s+(?:el\s+enemigo|los\s+enemigos))\b/gi,
];
/**
 * Past-tense / historical fog-of-war claims for forward-looking advice fields (`finding.fix`,
 * `next_game_focus.title/cue/action`, `draft_blueprint.teamfight_plan`): still blocks claims about
 * who saw whom or lacked vision in THIS replay, while allowing actionable future vision-control
 * coaching (e.g. "先在肉山坑外布假眼建立视野", "avoid walking blind into unwarded jungle").
 */
const PAST_SIGHT = [
  /(?:当时|这波|那波|这局|那次|那时|刚才|此前)[^，。；！？\n]{0,10}(?:没有?|有|缺乏|丢了|失去)视野|(?:敌方|对面|对手)(?:没有?|有|缺乏|拿到)视野|(?:当时|这波|那波|这局|那次|那时)[^，。；！？\n]{0,10}(?:摸黑|(?:走|钻|探|踏)进黑(?!皇)|(?:战争)?迷雾)|(?:站在|暴露在|走进|进入)(?:敌方|对面|对手)?[^，。；！？\n]{0,6}视野|在(?:敌方|对面|对手)视野[里内中]|被(?:敌方|对面)?(?:假眼|眼位?)照到|看得[见到]|你?没看[见到]|(?:敌方|对面|对手)?(?:早就?)?(?:看见|看到|发现)了?你|(?:敌方|对面|对手)在(?:战争)?迷雾[里内中]/g,
  /\b(?:had|was|were)\s+(?:no|without|in|within|under|full)\s+(?:(?:your|their|his|her|its|the|enemy|enemy's|full|any)\s+){0,3}(?:vision|sight|line of sight|observer|ward)\b|\b(?:enemy|enemies|they|opponent|opponents)\s+(?:have|has|had|lack|lacked)\s+(?:no\s+)?(?:vision|sight)\b|\b(?:could(?:n't| not)?|did(?:n't| not)|never)\s+see\b|\bsaw\s+you\b|\bspotted\s+(?:you|by)\b|\bunder\s+(?:their|enemy)\s+(?:observer|ward)\b|\bvisible\s+to\s+(?:the\s+)?enemy\b|\bwalked\s+(?:into\s+(?:the\s+)?fog|blind)\b|\b(?:was|were)\s+(?:hiding\s+|waiting\s+)?in\s+(?:the\s+)?fog(?:\s+of\s+war)?\b/gi,
  /(?:не было\s+(?:вижна|обзора)|(?:не\s+)?(?:у?видели?|заметили?)\s+(?:тебя|вас)|мог(?:ла|ли)?\s+(?:у?видеть|заметить)|под\s+(?:вражеским\s+)?(?:вардом|обзором|вижном)|в\s+их\s+обзоре|заш[её]л\s+вслепую|стоял\s+в\s+тумане)/gi,
  /\b(?:no\s+ten[ií]a(?:s|n)?\s+visi[oó]n|(?:no\s+)?te\s+(?:vieron|vio|detectaron)|pod[ií]an?\s+verte|bajo\s+(?:su\s+|el\s+)?(?:ward|centinela|visi[oó]n)|en\s+su\s+visi[oó]n|entraste\s+a\s+ciegas|estaba(?:n)?\s+en\s+la\s+niebla)\b/gi,
];
const NOT_A_CLAIM = /(?:录像|数据|记录|工具)(?:(?!(?:显示|表明|说明|可见|你|你们|敌方|对面|对手))[^，。；！？\n]){0,18}(?:没有|不含|不包含|不记录|不显示|无法判断|看不出|查不到|看不到)[^，。；！？\n]{0,18}(?:视野|战争迷雾|迷雾|谁看到|看得见)|(?:无法|不能)(?:判断|确定|知道)[^，。；！？\n]{0,12}(?:视野|谁看到|看得见)|(?:replay|data|record(?:ed|s)?|trace)(?:(?!\b(?:shows?\s+(?:that\s+)?|proves?\s+(?:that\s+)?|indicates?\s+(?:that\s+)?|you|your|they|their|he|she|we|enemy|enemies|ally|allies|opponent|opponents|hero|heroes)\b)[^.,;!?\n]){0,24}(?:has no|does not (?:show|have|record|contain|include)|cannot (?:tell|know|show|say)|can't (?:tell|know|show|say))[^.,;!?\n]{0,24}(?:vision|sight|fog|who (?:saw|could see))|(?:cannot|can't)\s+(?:tell|know|say)\s+(?:whether|who)[^.,;!?\n]{0,24}(?:see|saw|vision|sight)|репле[ейя](?:(?!(?:показыва(?:ет|ют)|доказыва(?:ет|ют)|ты|вы|враг|враги|противник|союзник|герой))[^.,;!?\n]){0,20}(?:нет|не содержит)[^.,;!?\n]{0,20}(?:обзор|вижн|туман)|нельзя определить[^.,;!?\n]{0,20}(?:обзор|вижн|видел)|(?:repetici[oó]n|datos|registro)(?:(?!\b(?:muestra[n]?\s+que|demuestra[n]?\s+que|t[uú]|usted(?:es)?|enemig[oa]s?|aliad[oa]s?|rival(?:es)?|h[eé]roes?)\b)[^.,;!?\n]){0,24}(?:no\s+(?:tiene|contiene|registra|muestra|indica)|no\s+permite\s+saber)[^.,;!?\n]{0,24}(?:visi[oó]n|niebla|qui[eé]n\s+ve[ií]a)|no\s+(?:se\s+puede|es\s+posible)\s+(?:saber|determinar)[^.,;!?\n]{0,24}(?:visi[oó]n|niebla|qui[eé]n\s+ve[ií]a|si\s+te\s+vieron)/i;
/**
 * Strictly scoped replay/ward-log data-limitation disclaimers recognized ONLY inside
 * `blind_spots` (never in verdict, findings, chapters, evidence, chat, or teamAudit).
 * Subjects must be explicit data sources (never bare "observer", "wards", "开雾", "вардов",
 * or "centinelas"), and gameplay claims ("with no vision coverage", "couldn't see who",
 * "没有视野信息就走进野区") remain strictly rejected even inside `blind_spots`.
 */
const BLIND_SPOT_DISCLAIMER_PATTERNS = [
  // ZH: explicit data/ward-log source lacks vision/fog (forbidding gameplay subjects in between)
  /(?:录像|数据|记录|工具|回放|(?:假眼|真眼|眼位|开雾)(?:数据|信息|记录|位置|落点))(?:(?!(?:显示|表明|说明|可见|你|你们|敌方|对面|对手))[^，。；！？\n]){0,18}(?:没有|不含|不包含|不记录|不提供|不显示|不反映|无法判断|无法确认|无法核实|无法还原|看不出|查不到|看不到)[^，。；！？\n]{0,18}(?:视野|战争迷雾|迷雾|谁看到|谁能看到|谁看到了|看得见)/,
  /(?:无法|不能)(?:判断|确定|确认|核实|知道|还原|证明)[^，。；！？\n]{0,18}(?:视野|战争迷雾|迷雾|谁看到|谁能看到|谁看到了|看得见|是否被看到)/,
  /(?:^|[；;]\s*)(?:没有|缺少|缺失|不含|无)[^，。；！？\n]{0,12}(?:视野|战争迷雾|迷雾)[^，。；！？\n]{0,6}(?:数据|记录|回放)(?=$|[，。；！？\n])/,
  /(?:真实视野|双方视野|实际视野|战争迷雾|视野信息|视野数据|视野状态)[^，。；！？\n]{0,12}(?:未记录|无数据|没有数据|没有回放数据|缺失|不可查|未知|无法核实|无法确认|无法还原|不提供)/,
  // EN: explicit data/ward-placement source lacks vision/fog (forbidding gameplay subjects/predicates in between)
  /\b(?:replay|data|record(?:ed|s)?|trace|log|(?:ward|observer|smoke)\s+(?:data|placements?|locations?|positions?))\b(?:(?!\b(?:shows?\s+(?:that\s+)?|proves?\s+(?:that\s+)?|indicates?\s+(?:that\s+)?|you|your|they|their|he|she|we|enemy|enemies|ally|allies|opponent|opponents|hero|heroes)\b)[^.,;!?\n]){0,36}\b(?:has\s+no|have\s+no|lacks?|do(?:es)?\s+not\s+(?:show|have|record|contain|include|capture|provide|establish|prove|tell)|don't\s+(?:show|have|record|contain|include|capture|provide|establish|prove|tell)|doesn't\s+(?:show|have|record|contain|include|capture|provide|establish|prove|tell)|cannot\s+(?:tell|know|show|say|confirm|establish|prove|determine)|can't\s+(?:tell|know|show|say|confirm|establish|prove|determine)|only\s+(?:records?|gives?|shows?|tracks?|lists?|provides?)[^.,;!?\n]{0,32},?\s*(?:not|without)\b)[^.,;!?\n]{0,36}\b(?:vision|sight|line\s+of\s+sight|fog(?:\s+of\s+war|-of-war)?|who\s+(?:saw|could\s+see|had\s+vision))\b/i,
  /\b(?:cannot|can't|unable\s+to|impossible\s+to)\s+(?:tell|know|say|confirm|determine|establish|verify|prove)\s+(?:whether|if|who)[^.,;!?\n]{0,36}\b(?:see|saw|vision|sight|fog|spotted|visible)\b/i,
  /(?:^|[;]\s*)(?:there\s+(?:is|are)\s+)?(?:no|missing)\s+(?:(?:actual|true|real|exact|replay)\s+)?(?:(?:fog(?:\s+of\s+war|-of-war)?|vision|line[- ]of[- ]sight)\s*(?:or|\/|and)\s*){0,2}(?:vision|fog(?:\s+of\s+war|-of-war)?|line[- ]of[- ]sight)\s+(?:data|records?)\b/i,
  /\b(?:(?:actual|true|real|exact)\s+)?(?:vision|line[- ]of[- ]sight|fog(?:\s+of\s+war|-of-war)?(?:\s+coverage)?|who\s+(?:saw|could\s+see|had\s+vision))\b[^.,;!?\n]{0,24}\b(?:(?:is|are)\s+(?:not\s+(?:recorded|available|included|tracked|captured|shown|known|in\s+the\s+(?:replay|trace|data))|unavailable|unrecorded|missing|unknown|omitted)|(?:isn't|aren't)\s+(?:recorded|available|included|tracked|captured|shown|known))\b/i,
  /\b(?:ward|observer)\s+(?:locations?|placements?|positions?|data)\b[^.,;!?\n]{0,36}\bbut\s+(?:(?:actual|true|real)\s+)?(?:vision|fog(?:\s+of\s+war|-of-war)?(?:\s+coverage)?|line[- ]of[- ]sight)\s+(?:is\s+not|isn't|are\s+not|aren't)\b/i,
  /\b(?:gives?|records?|provides?|shows?|contains?)\s+(?:only\s+)?(?:ward|observer|smoke)\s+(?:locations?|placements?|positions?|data)[^.,;!?\n]{0,24},\s*not\s+[^.,;!?\n]{0,24}\b(?:vision|sight|fog(?:\s+of\s+war|-of-war)?|who\s+(?:saw|could\s+see))\b/i,
  // RU: explicit replay/ward-data source lacks vision/fog (forbidding gameplay subjects/predicates in between)
  /(?:репле[ейя]|данны[хе]|запис[иь]|данные\s+о\s+вардах)(?:(?!(?:показыва(?:ет|ют)|доказыва(?:ет|ют)|ты|вы|враг|враги|противник|союзник|герой))[^.,;!?\n]){0,28}(?:нет|не\s+(?:содерж(?:ит|ат)|показыва(?:ет|ют)|записыва(?:ет|ют)|дают|отража(?:ет|ют)|позволя(?:ет|ют)\s+определить)|только[^.,;!?\n]{0,28}(?:,\s*(?:а\s+)?не|без\s+данных))[^.,;!?\n]{0,28}(?:обзор|вижн|туман|кто\s+кого\s+видел)/i,
  /(?:нельзя|невозможно)\s+(?:определить|установить|узнать|проверить|подтвердить)[^.,;!?\n]{0,28}(?:обзор|вижн|туман|видел|заметил)/i,
  /(?:^|[;]\s*)(?:нет|отсутству(?:ют|ет))\s+данных\s+(?:об?\s+)?(?:обзор[ае]?|вижн[ае]?|туман[ае]?)/i,
  /(?:обзор|вижн|туман\s+войны)[^.,;!?\n]{0,20}(?:не\s+записан|недоступн|отсутству|неизвестн)/i,
  // ES: explicit replay/ward-data source lacks vision/fog (forbidding gameplay subjects/predicates in between)
  /(?:repetici[oó]n|datos|registro|datos\s+de\s+(?:wards?|centinelas?))(?:(?!\b(?:muestra[n]?\s+que|demuestra[n]?\s+que|t[uú]|usted(?:es)?|enemig[oa]s?|aliad[oa]s?|rival(?:es)?|h[eé]roes?)\b)[^.,;!?\n]){0,30}(?:no\s+(?:tiene[n]?|contiene[n]?|registra[n]?|muestra[n]?|indica[n]?|permite[n]?\s+(?:saber|determinar))|s[oó]lo\s+(?:muestra[n]?|registra[n]?|indica[n]?)[^.,;!?\n]{0,28},?\s*no\b)[^.,;!?\n]{0,30}(?:visi[oó]n|niebla|qui[eé]n\s+ve[ií]a)/i,
  /no\s+(?:se\s+puede|es\s+posible)\s+(?:saber|determinar|confirmar|verificar)[^.,;!?\n]{0,30}(?:visi[oó]n|niebla|qui[eé]n\s+ve[ií]a|si\s+te\s+vieron)/i,
  /(?:^|[;]\s*)(?:sin|no\s+hay|faltan?)\s+datos\s+de\s+(?:visi[oó]n|niebla(?:\s+de\s+guerra)?)/i,
  /(?:la\s+)?(?:visi[oó]n|niebla(?:\s+de\s+guerra)?)[^.,;!?\n]{0,24}(?:no\s+est[aá]n?\s+(?:registrad[oa]s?|disponibles?)|son\s+desconocid[oa]s?|es\s+desconocid[oa])/i,
];
const BLIND_SPOT_DISCLAIMER_GLOBAL = BLIND_SPOT_DISCLAIMER_PATTERNS.map(
  (re) => new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`),
);
function blindSpotExemptSpans(sentence) {
  const spans = [];
  for (const re of BLIND_SPOT_DISCLAIMER_GLOBAL) {
    for (const m of sentence.matchAll(re)) {
      if (m.index != null && m[0].length > 0) spans.push([m.index, m.index + m[0].length]);
    }
  }
  return spans;
}
const coveredBySpans = (spans, start, end) => spans.some(([a, b]) => start >= a && end <= b);
export function sightClaims(text, { allowBlindSpotDisclaimer = false } = {}) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  for (const sentence of text.split(/(?<=[。！？!?；;\n])|(?<=\.)\s/)) {
    if (NOT_A_CLAIM.test(sentence)) continue;
    const exemptSpans = allowBlindSpotDisclaimer ? blindSpotExemptSpans(sentence) : [];
    for (const re of SIGHT) {
      for (const m of sentence.matchAll(re)) {
        const start = m.index ?? 0;
        const end = start + m[0].length;
        if (exemptSpans.length && coveredBySpans(exemptSpans, start, end)) continue;
        out.push(m[0].trim());
      }
    }
  }
  return [...new Set(out)];
}
export function pastSightClaims(text) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  for (const sentence of text.split(/(?<=[。！？!?；;\n])|(?<=\.)\s/)) {
    if (NOT_A_CLAIM.test(sentence)) continue;
    for (const re of PAST_SIGHT) for (const m of sentence.matchAll(re)) out.push(m[0].trim());
  }
  return [...new Set(out)];
}

const URL_RE = /https?:\/\/[^\s，。；：！？（）【】《》「」『』、]+/gi;
/**
 * External URLs embedded in review or chat text. Reviews and chat replies must never
 * echo web_search URLs or emit external links; flagged as hard `kind: 'url'` errors.
 * @returns {string[]} the offending URLs
 */
export function urlClaims(text) {
  if (typeof text !== 'string' || !text) return [];
  const out = [];
  for (const m of text.matchAll(URL_RE)) {
    const u = m[0].replace(/[),.;:!?，。；：！？）》」】\]]+$/, '');
    if (u) out.push(u);
  }
  return [...new Set(out)];
}

/**
 * Record handles the model put into a sentence — "（lane:beastmaster）", "(audit:x:roar, cast:x:roar:6/9)",
 * "（overview、fight:3、fight:4）", "（4 换 3，timeline:2194-2233）". They belong in `refs`. A bracket holding
 * nothing else goes whole; a handle listed after or before other words in a bracket goes with its separator.
 * One standing inside a sentence ("fight:3 at 20:20") cannot be cut out without breaking it: wordingProblems names it.
 */
const HANDLE = '[a-z][a-z_]*:[A-Za-z0-9_/+-]+(?::[A-Za-z0-9_/+-]+)*';
const SOURCE = `(?:${HANDLE}|overview|${[...new Set([...TRACE_TOOLS, ...KNOWLEDGE_TOOLS, ...AGENT_TOOLS].map((t) => t.name))].join('|')})`;
const SEP = '[,，、;；]';
const HANDLES = new RegExp(`\\s*[（(]\\s*${SOURCE}(?:\\s*${SEP}\\s*${SOURCE})*\\s*[)）]`, 'g');
const HANDLE_LISTED = new RegExp(`\\s*${SEP}\\s*${SOURCE}(?=\\s*(?:${SEP}|[)）]))|(?<=[（(])\\s*${SOURCE}\\s*${SEP}\\s*`, 'g');
export const stripHandles = (text) => text.replace(HANDLES, '').replace(HANDLE_LISTED, '');
/** A review as stored, with the handles taken out of its text: `refs` are untouched. */
export function withoutHandles(value) {
  if (typeof value === 'string') return stripHandles(value);
  if (Array.isArray(value)) return value.map(withoutHandles);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, k === 'refs' ? v : withoutHandles(v)]));
}
const BARE_HANDLE = new RegExp(`(?<![A-Za-z0-9_:/.])${HANDLE}`, 'g');
const KEY = /(?<![A-Za-z0-9_:/.-])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?![A-Za-z0-9_:])/g;
const CJK_ONLY = /^[\u3400-\u9fff]+$/;
/** A bracket of clock times and nothing else, and a time picked out "of these" straight after it. */
const LISTED = /[（(]((?:\s*-?\d{1,3}:[0-5]\d\s*[,，、;；和]?(?:\s*(?:and|y)\b)?)+)[)）]\s*[,，;；]?\s*(?:其中|当中|of which|of these|of those|among them|de los cuales|de las cuales|entre ellos|entre ellas)[^，,。；;：:（(\d]{0,12}(-?\d{1,3}:[0-5]\d)(?![\d:])/gi;

/** A sentence with more times and numbers than this is dense: a reader keeps two, the rest belong in the evidence. */
export const NUMBERS_PER_SENTENCE = 2;
const SENTENCE = /(?<=[。！？!?；;\n])|(?<=\.)\s/;
/** English words, three letters or more. Abbreviations players use in any language (BKB, TP, GPM) are not counted. */
const ENGLISH_WORD = /[A-Za-z][A-Za-z'-]{2,}/g;
const ABBREVIATION = /^[A-Z]{2,5}$/;
/** Names that are written the same in Chinese. */
const SAME_IN_CHINESE = new Set(['Valve', 'Dota', 'OpenDota', 'STRATZ']);
/** Standard Dota 2 English loanwords widely used in natural Chinese Dota coaching (case-insensitive; Roshan/Aegis intentionally excluded so ZH uses 肉山/不朽盾). */
const DOTA_LOANWORDS_IN_ZH = new Set([
  'gank', 'farm', 'push', 'carry', 'smoke', 'blink', 'stack', 'pull',
  'solo', 'lotus', 'tp', 'bkb', 'dps', 'aoe',
  'cd', 'hp', 'mp', 'xp', 'gpm', 'xpm', 'kda', 'lh', 'dn', 'op',
  'buff', 'debuff', 'combo', 'wave', 'split', 'mid', 'pos',
]);

/**
 * Latin words that are part of a name as the site itself has it in Chinese — "Eul的神圣法杖", and the few items
 * whose Chinese name is still the English one. Written that way they are the name, not a leak.
 */
const NAME_WORDS = new Set([...KNOWN_ZH_NAMES].flatMap((n) => (typeof n === 'string' ? n.match(ENGLISH_WORD) ?? [] : [])));

/** The English words a text carries, for a text meant to be Chinese: what the eval counts and the repair round names. */
export function englishWords(text) {
  return typeof text === 'string'
    ? (text.match(ENGLISH_WORD) ?? []).filter((w) => !ABBREVIATION.test(w) && !SAME_IN_CHINESE.has(w) && !NAME_WORDS.has(w) && !DOTA_LOANWORDS_IN_ZH.has(w.toLowerCase()))
    : [];
}

/** A text's sentences, and how many times and numbers each states. */
export function sentenceFacts(text) {
  return typeof text === 'string' ? text.split(SENTENCE).map((s) => s.trim()).filter(Boolean).map((sentence) => { const f = statedFacts(sentence); return { sentence, facts: f.times.length + f.numbers.length }; }) : [];
}

/**
 * How a piece of review text is worded, apart from whether its facts are backed:
 * - `key`: a tool's key or field name left in a sentence ("no_ally_within_1200", "audit:tidehunter:ravage").
 * - `name`: four or more Chinese characters one character away from a hero name of this match ("天赋法师" for 天怒法师).
 * - `list`: "…（18:31、19:29、25:33），其中 37:14 那次…" — a time picked out of a list it is not in.
 * Marked `soft`: asked about once in the repair round, never a reason to drop.
 * @param {{ hero_names?: Record<string, string>, place_names?: Record<string, string> }} [names]
 * @returns {{ kind: 'key' | 'name' | 'list', text: string }[]}
 */
export function wordingProblems(text, names = {}) {
  if (typeof text !== 'string' || !text) return [];
  const out = new Map();
  const add = (kind, t) => out.set(`${kind}|${t}`, { kind, text: t });
  const body = stripHandles(text);
  const replaced = { ...names.place_names, ...names.hero_names };
  for (const m of body.matchAll(BARE_HANDLE)) if (!m[0].includes('://')) add('key', m[0]);
  for (const m of body.replace(BARE_HANDLE, ' ').matchAll(KEY)) if (!Object.hasOwn(replaced, m[0])) add('key', m[0]);
  for (const name of new Set(Object.values(names.hero_names ?? {}))) {
    if (typeof name !== 'string' || name.length < 4 || !CJK_ONLY.test(name)) continue;
    for (let i = 0; i + name.length <= body.length; i += 1) {
      const w = body.slice(i, i + name.length);
      if (w === name || !CJK_ONLY.test(w) || KNOWN_ZH_NAMES.has(w)) continue;
      let off = 0;
      for (let k = 0; k < name.length && off < 2; k += 1) if (w[k] !== name[k]) off += 1;
      if (off === 1) add('name', `${w} (${name}?)`);
    }
  }
  for (const { bad, canonical } of findZhHeroMisnames(body, names.hero_names)) {
    add('name', `${bad} (${canonical}?)`);
  }
  for (const m of body.matchAll(LISTED)) {
    const listed = (m[1].match(CLOCK) ?? []).map(clockToSeconds);
    if (listed.length >= 2 && !listed.includes(clockToSeconds(m[2]))) add('list', `${m[2]} (not among ${m[1].trim()})`);
  }
  return [...out.values()];
}

const has = (set, n, slack) => { for (const x of set) if (Math.abs(x - n) <= slack) return true; return false; };
/**
 * A percentage is checked as what it says: "71%" is backed by a tool's share
 * of 0.71 (or by a tool's own 71% / pct field), and "0.71%" is not backed by 0.71.
 * Checked strictly against the `shares` bucket so unrelated integers (like `n: 1` or `last_hits: 42`)
 * cannot back "100%" or "42%".
 */
const percentOk = (shares, n) => has(shares, n.value / 100, 0.006) || (n.value >= 1 && has(shares, n.value, 0.5));
/** Tight KB percentage match: 0.005 slack on decimals (so 0.125% passes while stale 0.1% fails) and 0.05 on integers. */
const kbPercentOk = (kbPercentages, n) => kbPercentages.size > 0 && has(kbPercentages, n.value, n.decimal ? 0.005 : 0.05);
const bigOk = (n, set) => has(set, n.value, n.approx ? n.value * 0.06 : 1);
const timeInSet = (times, clock) => { const t = clockToSeconds(clock); if (t == null) return false; for (let d = -CLOCK_TOLERANCE; d <= CLOCK_TOLERANCE; d += 1) if (times.has(t + d)) return true; return false; };
const numberInEvidence = (local, n, localShares = local, localDurations = local) => (
  n.percent ? percentOk(localShares, n)
    : n.seconds
      ? (n.value >= BIG ? bigOk(n, localDurations) : (n.value > TRIVIAL || n.decimal) ? has(localDurations, n.value, n.decimal ? 0.05 : 0.95) : false)
      : n.value >= BIG ? bigOk(n, local)
        : (n.value > TRIVIAL || n.decimal) ? has(local, n.value, n.decimal ? 0.05 : 0.5)
          : false
);

/**
 * A card's big figure against the records its own evidence cites: as `numberInEvidence`, and a small whole number
 * — which a sentence may say unchecked ("two fights") — has to stand in them too, because here it is the figure.
 * Like the larger ones it is matched as what it says: "3 seconds" against the records' durations only, so a count
 * of 3 in a record whose duration is unknown does not back it.
 */
const numberInRecords = (local, n, shares, durations) => (
  n.percent || n.decimal || n.value > TRIVIAL ? numberInEvidence(local, n, shares, durations)
    : n.seconds ? has(durations, n.value, 0) : has(local, n.value, 0)
);

/** A card's big figure as it is shown: both of its parts, trimmed — or null when either is missing. */
export function figureOf(headline) {
  if (!headline || typeof headline !== 'object' || Array.isArray(headline)) return null;
  const value = str(headline.value); const label = str(headline.label);
  return value && label ? { value, label } : null;
}

const MOMENT_PROBLEM = /^(.+?)\s+\(not in ([^)]+)\)$/;

/**
 * Pure repair helper: when a `moment` problem fails because the model cited a `ref_scope: 'summary'`
 * record (e.g. `audit:beastmaster:primal_roar`) for an individual event's clock or number (e.g. `27:27` or `3.4`),
 * find up to 3 exact child `ref`s nested inside THAT summary's own tool result object that hold the value.
 * Never relaxes `verifyReview` and never suggests unrelated records from other tools.
 *
 * @param {{ kind?: string, text?: string }} problem
 * @param {any[]} [sources]
 * @param {Map<string, { at: number | null, times?: Set<number>, numbers?: Set<number>, shares?: Set<number>, scope?: 'summary' | 'record', children?: Set<string> }>} [knownRefs]
 * @returns {string[]}
 */
export function suggestChildRefs(problem, sources = [], knownRefs = null) {
  if (!problem || problem.kind !== 'moment' || typeof problem.text !== 'string') return [];
  const m = MOMENT_PROBLEM.exec(problem.text);
  if (!m) return [];
  const rawVal = m[1].trim();
  const citedRefs = m[2].split(',').map((s) => s.trim()).filter(Boolean);
  if (!rawVal || !citedRefs.length) return [];

  const isClock = clockToSeconds(rawVal) != null;
  const num = isClock ? null : statedFacts(rawVal).numbers[0] ?? null;
  if (!isClock && !num) return [];

  const hasMeta = knownRefs instanceof Map && citedRefs.some((r) => knownRefs.get(r)?.children instanceof Set);
  const refsMap = hasMeta ? knownRefs : collectFacts(sources).refs;
  const citedSet = new Set(citedRefs);
  const out = [];
  const seen = new Set();
  for (const ref of citedRefs) {
    const entry = refsMap.get(ref);
    if (!entry || entry.scope !== 'summary' || !(entry.children instanceof Set) || !entry.children.size) continue;
    for (const childRef of entry.children) {
      if (seen.has(childRef) || citedSet.has(childRef)) continue;
      const child = refsMap.get(childRef);
      if (!child || child.scope === 'summary') continue;
      const matches = isClock ? timeInSet(child.times, rawVal) : numberInEvidence(child.numbers, num, child.shares ?? child.numbers, child.durations ?? child.numbers);
      if (matches) {
        seen.add(childRef);
        out.push(childRef);
        if (out.length >= 3) return out;
      }
    }
  }
  return out;
}

/** Extract my_team / enemy hero key sets from draft_report / draft_and_timing tool results, if present. */
function blueprintTeamSets(sources) {
  let myTeam = null;
  let enemy = null;
  for (const raw of [].concat(sources ?? [])) {
    for (const s of unwrapConsolidatedSource(raw)) {
      const lu = s?.lineups;
      if (lu && Array.isArray(lu.my_team) && Array.isArray(lu.enemy)) {
        const mine = lu.my_team.map((x) => (typeof x === 'string' ? x : x?.hero)).filter((x) => typeof x === 'string');
        const theirs = lu.enemy.map((x) => (typeof x === 'string' ? x : x?.hero)).filter((x) => typeof x === 'string');
        if (mine.length && theirs.length) {
          myTeam = new Set(mine);
          enemy = new Set(theirs);
          return { myTeam, enemy };
        }
      }
    }
  }
  return { myTeam, enemy };
}

/** Resolve a draft_blueprint hero reference (canonical key or localized name) against match hero_names and optional team set. */
function resolveBlueprintHero(raw, heroNamesMap, teamSet = null) {
  const s = str(raw);
  if (!s) return null;
  const norm = s.toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
  const mapEntries = heroNamesMap && typeof heroNamesMap === 'object' ? Object.entries(heroNamesMap) : [];
  let key = null;
  if (mapEntries.length) {
    if (Object.hasOwn(heroNamesMap, norm)) {
      key = norm;
    } else {
      const lower = s.toLowerCase();
      const found = mapEntries.find(([, label]) => typeof label === 'string' && label.toLowerCase() === lower);
      if (found) key = found[0];
    }
  } else {
    key = norm;
  }
  if (!key) return null;
  if (teamSet && !teamSet.has(key)) return null;
  return key;
}

/**
 * Check a submitted review against what the tools returned.
 *
 * Checked: every clock time; every number of 100 or more (with sign-inversion check on directional fields);
 * every decimal; every percentage against ratio/share/pct fields; every small count ("7 times", "45 CS")
 * against the tools' own counts; a whole number of seconds may instead be a tool's number rounded ("8 s" for 7.6).
 * An evidence item cites tool records by `ref`: the refs must exist, and every time and every number above 3
 * in its fact must be inside those records. A statement about who could see whom is never backed (sightClaims),
 * including inside `finding.fix`. Mechanical numeric quotas in `finding.fix`, `next_game_focus`, and `draft_blueprint` are rejected.
 * When `options.lang` is supplied ('en' | 'zh' | 'ru' | 'es'), target-language checks are enforced explicitly instead of
 * inferring language from stray characters. Wording (wordingProblems) is checked everywhere and marked `soft`.
 * A card's big figure (`headline`) is held to the records the card's own evidence cites; `headlines` lists the cards
 * whose figure holds, and only those ship one — whatever is found against a figure is `soft`.
 *
 * @param {any} review  the submit_review arguments
 * @param {any[]} sources  tool results (and the context the model was given) of this run
 * @param {string[]} [accepted]  text already checked (a verified review): the counts it states may be repeated
 * @param {{ requireStructure?: boolean, lang?: 'en' | 'zh' | 'ru' | 'es' | null, kbSources?: any[] | null }} [options]
 * @returns {{ ok: boolean, hardOk: boolean, problems: { where: 'verdict' | 'whole_review' | 'blind_spots' | 'highlight' | 'highlight_evidence' | 'highlight_headline' | 'chapter' | 'chapter_evidence' | 'chapters' | 'findings' | 'finding' | 'finding_headline' | 'fix' | 'title' | 'plan' | 'plan_evidence' | 'game_plan' | 'focus' | 'blueprint' | 'blueprint_my_role' | 'blueprint_enemy_role', index: number, item?: number, kind: 'time' | 'number' | 'count' | 'moment' | 'ref' | 'sight' | 'url' | 'quota' | 'missing' | 'missing_fix' | 'language' | 'key' | 'name' | 'list' | 'unnamed' | 'english' | 'plan' | 'structure' | 'headline', text: string, soft?: true, got?: string }[], unsupported: { findings: Set<number>, evidence: Map<number, Set<number>> }, headlines: { findings: Set<number>, highlights: Set<number> }, refs: Map<string, { at: number | null }> }}
 */
export function verifyReview(review, sources, accepted = [], options = {}) {
  const requireStructure = options?.requireStructure === true;
  const explicitLang = options?.lang === 'en' || options?.lang === 'zh' || options?.lang === 'ru' || options?.lang === 'es' ? options.lang : null;
  const listOf = (v) => (Array.isArray(v) ? v : []);
  const known = collectFacts(sources);
  const kb = collectKnowledgeFacts(options?.kbSources);
  for (const text of listOf(accepted)) {
    for (const n of statedFacts(text).numbers) {
      if (n.counted && !n.decimal) known.summary.add(n.value);
      if (n.seconds) known.durations.add(n.value);
    }
  }
  const timeOk = (clock, clause = '') => {
    if (timeInSet(known.times, clock)) return true;
    const sec = clockToSeconds(clock);
    return sec != null && kb.map_clocks.has(sec) && KB_MAP_CLOCK_CONTEXT.test(clause);
  };
  const momentHasNumberNear = (clauseSecs, n) => {
    const minSec = Math.min(...clauseSecs);
    const maxSec = Math.max(...clauseSecs);
    for (const m of known.moments) {
      const overlaps = clauseSecs.some((t) => t >= m.from - MOMENT_TOLERANCE && t <= m.to + MOMENT_TOLERANCE)
        || (clauseSecs.length >= 2 && m.from <= maxSec + MOMENT_TOLERANCE && m.to >= minSec - MOMENT_TOLERANCE);
      if (overlaps && bigOk(n, m.numbers)) return true;
    }
    return false;
  };
  const problems = [];
  const notes = [];
  const named = [].concat(sources ?? []).filter((s) => s && typeof s === 'object' && !Array.isArray(s) && s.hero_names);
  const names = named.find((s) => s.player_hero) ?? named[0] ?? {};
  const wording = (where, index, ...texts) => { for (const t of texts) for (const w of wordingProblems(t, names)) if (!notes.some((n) => n.where === where && n.index === index && n.kind === w.kind && n.text === w.text)) notes.push({ where, index, ...w, soft: true }); };
  const CLAUSE_SPLIT = /[。！？!?\n；;]+|(?<!\d),(?!\d)|，|(?<=\.)\s+/;
  /**
   * Cross-moment splice guard: when a clause names replay clock(s) AND a big replay-only number
   * (absent from untimed totals, summary totals, and exact type-matched KB facts), a timed
   * moment record near that clock must actually hold that number.
   * @param {string[]} clauses
   * @returns {string[]} what was found, one line per number: "<number> (not near <clocks>)"
   */
  const splicesIn = (clauses) => {
    const found = [];
    if (!known.moments.length) return found;
    for (const clause of clauses) {
      if (!clause || !clause.trim()) continue;
      const cf = statedFacts(clause);
      if (!cf.times.length || !cf.numbers.length) continue;
      const replayClocks = cf.times.filter((c) => timeInSet(known.times, c));
      if (!replayClocks.length) continue;
      const clauseSecs = replayClocks.map(clockToSeconds).filter((sec) => sec != null);
      if (!clauseSecs.length) continue;
      for (const n of cf.numbers) {
        if (n.percent || n.value < BIG) continue;
        if (!bigOk(n, known.numbers)) continue; // Already flagged as unbacked globally
        const kbExempt = n.seconds ? has(kb.durations, n.value, 0.5) : has(kb.constants, n.value, 0.5);
        if (bigOk(n, known.summary) || bigOk(n, known.untimed) || kbExempt) continue;
        if (!momentHasNumberNear(clauseSecs, n)) found.push(`${n.text} (not near ${[...new Set(replayClocks)].join(', ')})`);
      }
    }
    return found;
  };
  const prose = (where, index, text, { allowForwardVision = false, allowBlindSpotDisclaimer = false, checkNumbers = true } = {}) => {
    if (typeof text !== 'string') return;
    wording(where, index, text);
    const { times, numbers } = statedFacts(text);
    const sightCheck = allowForwardVision ? pastSightClaims(text) : sightClaims(text, { allowBlindSpotDisclaimer });
    for (const s of sightCheck) problems.push({ where, index, kind: 'sight', text: s });
    for (const u of urlClaims(text)) problems.push({ where, index, kind: 'url', text: u });
    const badTimes = new Set();
    for (const clause of text.split(CLAUSE_SPLIT)) {
      if (!clause.trim()) continue;
      for (const c of statedFacts(clause).times) {
        if (!timeOk(c, clause) && !badTimes.has(c)) {
          badTimes.add(c);
          problems.push({ where, index, kind: 'time', text: c });
        }
      }
    }
    if (checkNumbers) {
      for (const n of numbers) {
        if (n.percent) {
          if (!percentOk(known.shares, n) && !kbPercentOk(kb.percentages, n)) problems.push({ where, index, kind: 'number', text: n.text });
        } else if (n.seconds) {
          const okSec = n.value >= BIG
            ? (bigOk(n, known.durations) || has(kb.durations, n.value, 0.5))
            : n.decimal
              ? (has(known.durations, n.value, 0.05) || has(kb.durations, n.value, 0.05))
              : n.value > TRIVIAL
                ? (has(known.durations, n.value, 0.95) || has(kb.durations, n.value, 0.5))
                : true;
          if (!okSec) problems.push({ where, index, kind: n.value >= BIG || n.decimal ? 'number' : 'count', text: n.text });
        } else if (n.value >= BIG) {
          if (!bigOk(n, known.numbers) && !has(kb.constants, n.value, 0.5)) problems.push({ where, index, kind: 'number', text: n.text });
        } else if (n.decimal) {
          if (!has(known.numbers, n.value, 0.05) && !has(kb.constants, n.value, 0.005)) problems.push({ where, index, kind: 'number', text: n.text });
        } else if (n.counted && n.value > TRIVIAL && !known.summary.has(n.value)) {
          problems.push({ where, index, kind: 'count', text: n.text });
        }
      }
    }
    for (const badSign of signMismatches(text, known.signed)) {
      problems.push({ where, index, kind: 'number', text: badSign });
    }
    if (checkNumbers && times.length > 0) {
      for (const spliced of splicesIn(text.split(CLAUSE_SPLIT))) problems.push({ where, index, kind: 'moment', text: spliced });
    }
  };
  const rawFindings = listOf(review?.findings);
  const rawBlindSpots = listOf(review?.blind_spots);
  const highlights = listOf(review?.highlights).slice(0, MAX_HIGHLIGHTS);
  const chapters = listOf(review?.chapters).slice(0, MAX_CHAPTERS);
  const plan = review?.game_plan && typeof review.game_plan === 'object' && !Array.isArray(review.game_plan) ? review.game_plan : null;
  const focus = review?.next_game_focus && typeof review.next_game_focus === 'object' && !Array.isArray(review.next_game_focus) ? review.next_game_focus : null;
  const blueprint = review?.draft_blueprint && typeof review.draft_blueprint === 'object' && !Array.isArray(review.draft_blueprint) ? review.draft_blueprint : null;

  const CJK = /[\u3400-\u9fff]/;
  const CJK_PUNCT = /[，。、；：（）【】《》「」『』]/;
  const CYRILLIC = /[\u0400-\u04FF]/;
  const inferredChinese = CJK.test([
    review?.verdict,
    ...rawFindings.map((f) => f?.claim),
    ...highlights.map((h) => h?.detail),
    ...chapters.map((c) => c?.analysis),
    blueprint?.win_condition,
    blueprint?.teamfight_plan,
  ].filter((v) => typeof v === 'string').join(''));
  const chinese = explicitLang ? explicitLang === 'zh' : inferredChinese;
  const russian = explicitLang === 'ru';
  const replacedKeys = Object.keys({ ...names.place_names, ...names.hero_names }).filter((k) => /^[a-z][a-z_]*$/.test(k)).sort((a, b) => b.length - a.length);
  const keyWords = replacedKeys.length ? new RegExp(`(?<![A-Za-z_])(?:${replacedKeys.join('|')})(?![A-Za-z_])`, 'g') : null;
  const proseOf = (t) => { const body = stripHandles(typeof t === 'string' ? t : '').replace(BARE_HANDLE, ' ').replace(KEY, ' '); return keyWords ? body.replace(keyWords, ' ') : body; };
  const tongue = (where, index, text) => {
    if (typeof text !== 'string' || !text.trim()) return;
    if (russian) {
      if (CJK.test(text) || CJK_PUNCT.test(text)) {
        problems.push({ where, index, kind: 'language', text: text.slice(0, 80) });
        return;
      }
      if (!CYRILLIC.test(text) && englishWords(proseOf(text)).length > 0) {
        problems.push({ where, index, kind: 'language', text: text.slice(0, 80) });
      }
      return;
    }
    if (!chinese && explicitLang) {
      if (CJK.test(text) || CJK_PUNCT.test(text)) problems.push({ where, index, kind: 'language', text: text.slice(0, 80) });
      return;
    }
    if (chinese && !CJK.test(text) && englishWords(proseOf(text)).length > 0) problems.push({ where, index, kind: 'language', text: text.slice(0, 80) });
  };

  const badItems = new Map();
  const claimBad = new Set();
  const evidence = (index, e, where = 'finding') => {
    const refs = Array.isArray(e?.refs) ? e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS) : [];
    const cited = refs.map((r) => known.refs.get(r));
    if (!refs.length) { problems.push({ where, index, kind: 'ref', text: '(no ref)' }); return; }
    refs.forEach((r, i) => { if (!cited[i]) problems.push({ where, index, kind: 'ref', text: r }); });
    if (cited.some((c) => !c)) return;
    const times = new Set(); const local = new Set(); const localShares = new Set(); const localDurations = new Set(); const localSigned = new Set();
    for (const c of cited) {
      for (const t of c.times) times.add(t);
      for (const n of c.numbers) local.add(n);
      for (const sh of c.shares ?? []) localShares.add(sh);
      for (const du of c.durations ?? []) localDurations.add(du);
      for (const sg of c.signed ?? []) localSigned.add(sg);
    }
    const inRecord = (clock) => timeInSet(times, clock);
    const fact = typeof e?.fact === 'string' ? e.fact : '';
    const stated = statedFacts(fact);
    wording(where, index, fact);
    for (const s of sightClaims(fact)) problems.push({ where, index, kind: 'sight', text: s });
    for (const u of urlClaims(fact)) problems.push({ where, index, kind: 'url', text: u });
    for (const c of new Set(stated.times)) if (!inRecord(c)) problems.push({ where, index, kind: 'moment', text: `${c} (not in ${refs.join(', ')})` });
    for (const n of stated.numbers) {
      if (n.shorthand && !n.percent && !n.decimal && n.value < BIG) continue;
      if ((n.percent || n.value >= BIG || n.value > TRIVIAL || n.decimal) && !numberInEvidence(local, n, localShares, localDurations)) {
        problems.push({ where, index, kind: 'moment', text: `${n.text} (not in ${refs.join(', ')})` });
      }
    }
    for (const badSign of signMismatches(fact, localSigned)) {
      problems.push({ where, index, kind: 'moment', text: `${badSign} (not in ${refs.join(', ')})` });
    }
  };

  /**
   * A card's big figure (`headline`): held to the records the card's own evidence cites — the items that held —
   * and to nothing else. Every clock and every number in it, small ones too, must stand in them, and a number
   * said beside a clock must stand in a record that holds that clock (a card may cite several moments). A figure with
   * no record behind it (a card without evidence, or one whose evidence fell) cannot be shown to be true, so it
   * does not hold. What is found here is soft: it costs the card its figure, and does not send the review back.
   * Wording and language notes are kept apart until the end (`notes`), so which figures hold is settled there:
   * a card stays in `headlines` only when nothing at all stands against its figure.
   * @returns {boolean} whether no check here found anything against it
   */
  const headline = (where, index, h, heldRefs) => {
    if (h == null) return false;
    const from = problems.length;
    const figure = figureOf(h);
    if (!figure) {
      problems.push({ where, index, kind: 'headline', text: 'a headline is a value and a label' });
    } else {
      const refs = [...new Set(heldRefs)];
      const cited = refs.map((r) => known.refs.get(r)).filter(Boolean);
      const inValue = statedFacts(figure.value);
      if (!inValue.times.length && !inValue.numbers.length) {
        problems.push({ where, index, kind: 'headline', text: `${figure.value.slice(0, 40)} (not a number or a clock)` });
      } else if (figure.value.length > MAX_HEADLINE_VALUE) {
        problems.push({ where, index, kind: 'headline', text: `${figure.value.slice(0, 40)} (too long to show big)` });
      } else if (!cited.length) {
        problems.push({ where, index, kind: 'headline', text: `${figure.value} (this card has no evidence that holds)` });
      } else {
        const times = new Set(); const local = new Set(); const shares = new Set(); const durations = new Set(); const signed = new Set();
        for (const c of cited) {
          for (const t of c.times) times.add(t);
          for (const n of c.numbers) local.add(n);
          for (const sh of c.shares ?? []) shares.add(sh);
          for (const du of c.durations ?? []) durations.add(du);
          for (const sg of c.signed ?? []) signed.add(sg);
        }
        const text = `${figure.value}\n${figure.label}`;
        const stated = statedFacts(text);
        const notIn = (what) => problems.push({ where, index, kind: 'headline', text: `${what} (not in ${refs.join(', ')})` });
        const clocks = [...new Set(stated.times)];
        for (const c of clocks) if (!timeInSet(times, c)) notIn(c);
        // A number beside a clock is that moment's: one cited record must hold both. The card's records pooled
        // would let one moment's number stand at another moment's clock.
        const held = clocks.filter((c) => timeInSet(times, c));
        const atItsClock = (n) => cited.some((c) => held.some((t) => timeInSet(c.times, t))
          && numberInRecords(c.numbers, n, c.shares ?? new Set(), c.durations ?? new Set()));
        const beforeNumbers = problems.length;
        for (const n of stated.numbers) {
          if (!numberInRecords(local, n, shares, durations)) notIn(n.text);
          else if (held.length && !atItsClock(n)) problems.push({ where, index, kind: 'headline', text: `${n.text} (not in one record with ${held.join(', ')})` });
        }
        // And inside one record that holds several moments, as in a sentence — the figure is one statement,
        // whatever its punctuation.
        if (problems.length === beforeNumbers) {
          for (const spliced of splicesIn([`${figure.value} ${figure.label}`])) problems.push({ where, index, kind: 'headline', text: spliced });
        }
        for (const badSign of signMismatches(text, signed)) notIn(badSign);
      }
      // Both parts are words a reader sees: the value may carry some too ("3 saw you").
      for (const part of [figure.value, figure.label]) {
        wording(where, index, part);
        for (const s of sightClaims(part)) problems.push({ where, index, kind: 'sight', text: s });
        for (const u of urlClaims(part)) problems.push({ where, index, kind: 'url', text: u });
        if (explicitLang) tongue(where, index, part);
      }
    }
    const holds = problems.length === from;
    for (let k = from; k < problems.length; k += 1) problems[k].soft = true;
    return holds;
  };
  const refsOf = (e) => (Array.isArray(e?.refs) ? e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS) : []);
  const headlines = { findings: new Set(), highlights: new Set() };

  prose('verdict', 0, review?.verdict);
  if (explicitLang) tongue('verdict', 0, review?.verdict);
  rawFindings.forEach((f, i) => {
    const before = problems.length;
    prose('finding', i, [f?.title, f?.claim].filter((v) => typeof v === 'string' && v).join('\n'));
    if (explicitLang) { tongue('finding', i, f?.title); tongue('finding', i, f?.claim); }
    if (problems.length > before) claimBad.add(i);
    if (!(typeof f?.title === 'string' && f.title.trim())) problems.push({ where: 'title', index: i, kind: 'missing', text: 'title' });
    // `got`: what stood there instead (kept with the review's record, not told to the model): absent, an empty string, or another type.
    if (requireStructure && !(typeof f?.fix === 'string' && f.fix.trim())) problems.push({ where: 'fix', index: i, kind: 'missing_fix', text: 'fix', got: f == null || typeof f !== 'object' || !('fix' in f) ? 'absent' : Array.isArray(f.fix) ? 'array' : f.fix === null ? 'null' : typeof f.fix === 'string' ? 'empty' : typeof f.fix });
    if (typeof f?.fix === 'string') {
      prose('fix', i, f.fix, { allowForwardVision: true, checkNumbers: false });
      if (isMechanicalQuota(f.fix)) problems.push({ where: 'fix', index: i, kind: 'quota', text: f.fix.slice(0, 80) });
      if (explicitLang) tongue('fix', i, f.fix);
    }
    const items = Array.isArray(f?.evidence) ? f.evidence : [];
    if (!items.length) { problems.push({ where: 'finding', index: i, kind: 'ref', text: '(no evidence)' }); claimBad.add(i); }
    items.forEach((e, j) => {
      const n = problems.length;
      evidence(i, e);
      if (explicitLang) tongue('finding', i, e?.fact);
      if (problems.length > n) badItems.set(i, (badItems.get(i) ?? new Set()).add(j));
    });
    if (items.length && (badItems.get(i)?.size ?? 0) === items.length) claimBad.add(i);
    if (headline('finding_headline', i, f?.headline, items.flatMap((e, j) => (badItems.get(i)?.has(j) ? [] : refsOf(e))))) headlines.findings.add(i);
  });
  rawBlindSpots.forEach((line, i) => {
    prose('blind_spots', i, line, { allowBlindSpotDisclaimer: true });
    if (explicitLang) tongue('blind_spots', i, line);
  });

  const style = (where, index, kind, text) => { if (!notes.some((n) => n.where === where && n.index === index && n.kind === kind && n.text === text)) notes.push({ where, index, kind, text, soft: true }); };
  const LINE_CHECKED = new Set(['highlight', 'highlight_evidence', 'highlight_headline', 'finding_headline', 'chapter', 'chapter_evidence', 'plan', 'plan_evidence', 'focus', 'blueprint', 'blueprint_my_role', 'blueprint_enemy_role']);
  const english = (where, index, ...texts) => {
    if (!chinese) return;
    const words = [...new Set(texts.filter((t) => typeof t === 'string' && (!LINE_CHECKED.has(where) || CJK.test(t))).flatMap((t) => englishWords(proseOf(t))))];
    if (words.length) style(where, index, 'english', words.slice(0, 8).join(', '));
  };

  english('verdict', 0, review?.verdict);
  highlights.forEach((h, i) => {
    for (const k of ['title', 'detail']) {
      if (typeof h?.[k] === 'string') { prose('highlight', i, h[k]); tongue('highlight', i, h[k]); english('highlight', i, h[k]); }
    }
    const heldRefs = [];
    (Array.isArray(h?.evidence) ? h.evidence.slice(0, MAX_HIGHLIGHT_EVIDENCE) : []).forEach((e, j) => {
      const n = problems.length;
      evidence(i, e, 'highlight_evidence'); tongue('highlight_evidence', i, e?.fact);
      for (let k = n; k < problems.length; k += 1) problems[k].item = j;
      if (problems.length === n && str(e?.fact)) heldRefs.push(...refsOf(e));
      english('highlight_evidence', i, e?.fact);
    });
    if (headline('highlight_headline', i, h?.headline, heldRefs)) headlines.highlights.add(i);
    english('highlight_headline', i, h?.headline?.value, h?.headline?.label);
  });
  chapters.forEach((c, i) => {
    for (const k of ['title', 'analysis']) {
      if (typeof c?.[k] === 'string') { prose('chapter', i, c[k]); tongue('chapter', i, c[k]); english('chapter', i, c[k]); }
    }
    const items = Array.isArray(c?.evidence) ? c.evidence.slice(0, MAX_CHAPTER_EVIDENCE) : [];
    if (c && typeof c === 'object' && !Array.isArray(c) && !items.length) {
      problems.push({ where: 'chapter_evidence', index: i, item: 0, kind: 'ref', text: '(no evidence)' });
    }
    items.forEach((e, j) => {
      const n = problems.length;
      evidence(i, e, 'chapter_evidence'); tongue('chapter_evidence', i, e?.fact);
      for (let k = n; k < problems.length; k += 1) problems[k].item = j;
      english('chapter_evidence', i, e?.fact);
    });
  });
  rawBlindSpots.forEach((line, i) => english('blind_spots', i, line));
  rawFindings.forEach((f, i) => {
    english('finding', i, f?.title, f?.claim, f?.fix, ...(Array.isArray(f?.evidence) ? f.evidence.map((e) => e?.fact) : []));
    english('finding_headline', i, f?.headline?.value, f?.headline?.label);
  });
  if (plan) {
    PLAN_TEXTS.forEach((k, i) => {
      if (typeof plan[k] === 'string') { prose('plan', i, plan[k]); tongue('plan', i, plan[k]); english('plan', i, plan[k]); }
    });
    const planEv = Array.isArray(plan.evidence) ? plan.evidence.slice(0, MAX_PLAN_EVIDENCE) : [];
    planEv.forEach((e, j) => {
      evidence(j, e, 'plan_evidence'); tongue('plan_evidence', j, e?.fact);
    });
    english('plan_evidence', 0, ...planEv.map((e) => e?.fact));
  }
  if (focus) {
    if (!FOCUS_DOMAINS.includes(focus.check_domain)) {
      problems.push({ where: 'focus', index: 0, kind: 'structure', text: `invalid_check_domain:${String(focus.check_domain ?? '')}` });
    }
    FOCUS_TEXTS.forEach((k, i) => {
      const val = str(focus[k]);
      if (!val) {
        problems.push({ where: 'focus', index: i, kind: 'missing', text: `next_game_focus.${k}` });
        return;
      }
      prose('focus', i, val, { allowForwardVision: k !== 'why', checkNumbers: k === 'why' });
      if (isMechanicalQuota(val)) problems.push({ where: 'focus', index: i, kind: 'quota', text: val.slice(0, 80) });
      tongue('focus', i, val);
      english('focus', i, val);
    });
  }
  if (blueprint) {
    const bpTeams = blueprintTeamSets(sources);
    BLUEPRINT_TEXTS.forEach((k, i) => {
      const val = str(blueprint[k]);
      if (!val) {
        problems.push({ where: 'blueprint', index: i, kind: 'missing', text: `draft_blueprint.${k}` });
        return;
      }
      prose('blueprint', i, val, { allowForwardVision: k === 'teamfight_plan' });
      if (isMechanicalQuota(val)) problems.push({ where: 'blueprint', index: i, kind: 'quota', text: val.slice(0, 80) });
      tongue('blueprint', i, val);
      english('blueprint', i, val);
    });
    const checkSideRoles = (field, where, teamSet, sideIdx) => {
      const raw = Array.isArray(blueprint[field]) ? blueprint[field].slice(0, MAX_BLUEPRINT_ROLES) : [];
      if (!raw.length) {
        problems.push({ where: 'blueprint', index: BLUEPRINT_TEXTS.length + sideIdx, kind: 'missing', text: `draft_blueprint.${field}` });
        return;
      }
      const seen = new Set();
      raw.forEach((item, i) => {
        const heroKey = resolveBlueprintHero(item?.hero, names?.hero_names, teamSet);
        if (!heroKey || seen.has(heroKey)) {
          problems.push({ where, index: i, kind: 'structure', text: `invalid_or_duplicate_hero:${String(item?.hero ?? '')}` });
        } else {
          seen.add(heroKey);
        }
        const job = str(item?.job);
        if (!job) {
          problems.push({ where, index: i, kind: 'missing', text: `draft_blueprint.${field}[${i}].job` });
          return;
        }
        prose(where, i, job);
        if (isMechanicalQuota(job)) problems.push({ where, index: i, kind: 'quota', text: job.slice(0, 80) });
        tongue(where, i, job);
        english(where, i, job);
      });
    };
    checkSideRoles('my_team_roles', 'blueprint_my_role', bpTeams.myTeam, 0);
    checkSideRoles('enemy_roles', 'blueprint_enemy_role', bpTeams.enemy, 1);
  }
  for (const u of unnamedHeroes(review, sources, names)) style('whole_review', 0, 'unnamed', u);
  const planGap = plan ? planGapOf(plan, [...problems, ...notes], known.refs) : null;
  if (planGap) notes.push({ where: 'game_plan', index: 0, kind: 'plan', text: planGap, soft: true });
  if (requireStructure) {
    if (rawFindings.length > MAX_FINDINGS) {
      problems.push({ where: 'findings', index: MAX_FINDINGS, kind: 'structure', text: `too_many_findings (${rawFindings.length} > ${MAX_FINDINGS})` });
    }
    const survivingChapters = chaptersOf(chapters, problems, known.refs);
    if (chapters.length < MIN_CHAPTERS) {
      problems.push({ where: 'chapters', index: 0, kind: 'structure', text: `too_few_chapters (${chapters.length} < ${MIN_CHAPTERS})` });
    } else if (survivingChapters.length < MIN_CHAPTERS) {
      problems.push({ where: 'chapters', index: 0, kind: 'structure', text: `chapters_dropped_below_min (${survivingChapters.length} < ${MIN_CHAPTERS})` });
    }
  }
  problems.push(...notes);
  // A figure holds only when nothing stands against it — the notes on its wording and language included.
  for (const p of problems) {
    if (p.where === 'finding_headline') headlines.findings.delete(p.index);
    else if (p.where === 'highlight_headline') headlines.highlights.delete(p.index);
  }
  return {
    ok: problems.length === 0,
    hardOk: !problems.some((p) => !p.soft),
    problems,
    refs: known.refs,
    unsupported: { findings: claimBad, evidence: badItems },
    headlines,
  };
}

/** A hero who killed the player this many times or more is one a review of the game speaks of. */
const UNNAMED_MIN_KILLS = 3;
/** Every string the review shows a reader, refs/enums aside. */
function reviewText(review) {
  const out = [];
  const walk = (v, key) => {
    if (typeof v === 'string') { if (key !== 'refs' && key !== 'topic' && key !== 'main_reason' && key !== 'check_domain' && key !== 'hero') out.push(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, key); return; }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(review, null);
  return out.join('\n');
}
/**
 * The heroes who killed the player most (`killed_by` in a tool's answer about the player, 3 kills or more) whose name (hero_names) is nowhere
 * in the review: "熊战士 (ursa)".
 */
export function unnamedHeroes(review, sources, names = {}) {
  const heroNames = names?.hero_names ?? {};
  const kills = new Map();
  const walk = (v, about) => {
    if (Array.isArray(v)) { for (const x of v) walk(x, about); return; }
    if (!v || typeof v !== 'object') return;
    const self = typeof v.hero === 'string' ? v.hero : about;
    for (const [k, x] of Object.entries(v)) {
      if (k === 'killed_by' && x && typeof x === 'object' && !Array.isArray(x)) {
        if (self === names?.player_hero) for (const [h, n] of Object.entries(x)) if (Number.isFinite(n)) kills.set(h, Math.max(kills.get(h) ?? 0, n));
      } else walk(x, self);
    }
  };
  for (const s of [].concat(sources ?? [])) walk(s, null);
  const text = reviewText(review);
  const named = (k) => text.includes(heroNames[k]) || new RegExp(`(?<![A-Za-z0-9_])${k}(?![A-Za-z0-9_])`).test(text);
  return [...kills].filter(([k, n]) => n >= UNNAMED_MIN_KILLS && k !== names?.player_hero && typeof heroNames[k] === 'string' && CJK_ONLY.test(heroNames[k]) && !named(k))
    .sort((a, b) => b[1] - a[1]).map(([k]) => `${heroNames[k]} (${k})`);
}

/**
 * Why a review would ship without a game plan, or null when it would ship one:
 * 'not_submitted', 'no_reason', or 'no_evidence_that_holds'.
 */
export function planGapOf(plan, problems, refs, o = {}) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return 'not_submitted';
  if (planOf(plan, problems, refs, o)) return null;
  const bad = new Set((Array.isArray(problems) ? problems : []).filter((p) => p?.where === 'plan' && !p.soft).map((p) => p.index));
  const holds = (k) => !bad.has(PLAN_TEXTS.indexOf(k)) && str(plan[k]);
  const hasReason = Boolean(holds('why') && PLAN_REASONS.includes(plan.main_reason));
  const hasAnyText = Boolean(hasReason || (o.stated && holds('against_your_plan')));
  return hasAnyText ? 'no_evidence_that_holds' : 'no_reason';
}

/**
 * Concise whole-game attribution as it ships: `main_reason` + `why` (and `against_your_plan` when the player stated
 * a plan), plus any optional `evidence` items that hold. If `plan.evidence` is supplied non-empty (or malformed),
 * at least one item must hold.
 */
export function planOf(plan, problems, refs, { stated = false } = {}) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return null;
  const plist = Array.isArray(problems) ? problems : [];
  const bad = (where) => new Set(plist.filter((p) => p?.where === where && !p.soft).map((p) => p.index));
  const badText = bad('plan'); const badItems = bad('plan_evidence');
  const text = (k) => (badText.has(PLAN_TEXTS.indexOf(k)) ? null : str(plan[k]));
  const why = text('why');
  const against = stated ? text('against_your_plan') : null;
  const fmt = (t) => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(Math.trunc(t)) / 60)}:${String(Math.abs(Math.trunc(t)) % 60).padStart(2, '0')}`;
  const hasSubmittedEvidence = plan.evidence != null && (!Array.isArray(plan.evidence) || plan.evidence.length > 0);
  const rawEvidence = Array.isArray(plan.evidence) ? plan.evidence : [];
  const evidence = rawEvidence.slice(0, MAX_PLAN_EVIDENCE)
    .map((e, j) => (badItems.has(j) || !str(e?.fact) || !Array.isArray(e?.refs) ? null : { fact: e.fact, refs: e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS) })).filter((e) => e?.refs.length)
    .map((e) => { const at = refs?.get?.(e.refs[0])?.at; return { refs: e.refs, ...(at == null ? {} : { clock: fmt(at) }), fact: e.fact }; });
  const hasReason = Boolean(why && PLAN_REASONS.includes(plan.main_reason));
  if (!hasReason && !against) return null;
  if (hasSubmittedEvidence && !evidence.length) return null;
  return {
    ...(against ? { against_your_plan: against } : {}),
    ...(hasReason ? { main_reason: plan.main_reason, why } : {}),
    evidence,
  };
}

/**
 * Verified highlights as they ship: any highlight whose title or detail failed hard verification is dropped;
 * optional evidence items that fail are dropped cleanly while keeping the highlight when its prose holds.
 * A highlight ships its big figure only when `heldHeadlines` — the check's `headlines.highlights` — names it and
 * evidence of its own ships with it; a caller with no check to show ships none.
 * @param {any} highlights
 * @param {any} problems
 * @param {any} refs
 * @param {Set<number> | null} [heldHeadlines]
 */
export function highlightsOf(highlights, problems, refs, heldHeadlines = null) {
  const list = Array.isArray(highlights) ? highlights.slice(0, MAX_HIGHLIGHTS) : [];
  const hard = (Array.isArray(problems) ? problems : []).filter((p) => p && !p.soft);
  const badHighlight = new Set(hard.filter((p) => p.where === 'highlight').map((p) => p.index));
  const badItem = (i, j) => hard.some((p) => p.where === 'highlight_evidence' && p.index === i && p.item === j);
  const fmt = (t) => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(Math.trunc(t)) / 60)}:${String(Math.abs(Math.trunc(t)) % 60).padStart(2, '0')}`;
  const out = [];
  list.forEach((h, i) => {
    if (!h || typeof h !== 'object' || Array.isArray(h) || badHighlight.has(i)) return;
    const title = str(h.title); const detail = str(h.detail);
    if (!title || !detail) return;
    const evidence = (Array.isArray(h.evidence) ? h.evidence.slice(0, MAX_HIGHLIGHT_EVIDENCE) : [])
      .map((e, j) => (badItem(i, j) || !str(e?.fact) || !Array.isArray(e?.refs) ? null : { fact: e.fact.trim(), refs: e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS) }))
      .filter((e) => e?.refs.length)
      .map((e) => { const at = refs?.get?.(e.refs[0])?.at; return { refs: e.refs, ...(at == null ? {} : { clock: fmt(at) }), fact: e.fact }; });
    const figure = heldHeadlines?.has?.(i) && evidence.length ? figureOf(h.headline) : null;
    out.push({ title, detail, ...(figure ? { headline: figure } : {}), ...(evidence.length ? { evidence } : {}) });
  });
  return out;
}

/**
 * Verified walkthrough chapters as they ship: a chapter ships only when its prose holds AND at least one
 * cited evidence item holds. Unknown topic values normalize to 'other'.
 */
export function chaptersOf(chapters, problems, refs) {
  const list = Array.isArray(chapters) ? chapters.slice(0, MAX_CHAPTERS) : [];
  const hard = (Array.isArray(problems) ? problems : []).filter((p) => p && !p.soft);
  const badChapter = new Set(hard.filter((p) => p.where === 'chapter').map((p) => p.index));
  const badItem = (i, j) => hard.some((p) => p.where === 'chapter_evidence' && p.index === i && p.item === j);
  const fmt = (t) => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(Math.trunc(t)) / 60)}:${String(Math.abs(Math.trunc(t)) % 60).padStart(2, '0')}`;
  const out = [];
  list.forEach((c, i) => {
    if (!c || typeof c !== 'object' || Array.isArray(c) || badChapter.has(i)) return;
    const title = str(c.title); const analysis = str(c.analysis);
    if (!title || !analysis) return;
    const evidence = (Array.isArray(c.evidence) ? c.evidence.slice(0, MAX_CHAPTER_EVIDENCE) : [])
      .map((e, j) => (badItem(i, j) || !str(e?.fact) || !Array.isArray(e?.refs) ? null : { fact: e.fact.trim(), refs: e.refs.filter((r) => typeof r === 'string').slice(0, MAX_REFS) }))
      .filter((e) => e?.refs.length)
      .map((e) => { const at = refs?.get?.(e.refs[0])?.at; return { refs: e.refs, ...(at == null ? {} : { clock: fmt(at) }), fact: e.fact }; });
    if (!evidence.length) return;
    out.push({
      topic: CHAPTER_TOPICS.includes(c.topic) ? c.topic : 'other',
      title,
      analysis,
      evidence,
    });
  });
  return out;
}

/**
 * Verified non-mechanical Focus Card as it ships, or null if omitted or failed any hard verification
 * (missing field, invalid domain, vision claim, unbacked fact in `why`, or mechanical numeric quota).
 */
export function focusOf(focus, problems) {
  if (!focus || typeof focus !== 'object' || Array.isArray(focus)) return null;
  if (!FOCUS_DOMAINS.includes(focus.check_domain)) return null;
  const hard = (Array.isArray(problems) ? problems : []).some((p) => p && !p.soft && p.where === 'focus');
  if (hard) return null;
  const title = str(focus.title);
  const cue = str(focus.cue);
  const action = str(focus.action);
  const why = str(focus.why);
  if (!title || !cue || !action || !why) return null;
  if ([title, cue, action, why].some((s) => isMechanicalQuota(s) || urlClaims(s).length > 0)) return null;
  return { title, cue, action, why, check_domain: focus.check_domain };
}

/**
 * Verified post-draft 5v5 matchup blueprint as it ships, or null if omitted or failed any hard verification.
 * Individual invalid role rows are dropped cleanly while preserving verified entries; returns null if any
 * core prose field failed or either team's role list becomes empty.
 * @param {any} blueprint
 * @param {any} problems
 * @param {{ heroNames?: Record<string, string> | null, teams?: { myTeam?: Set<string> | null, enemy?: Set<string> | null } | null }} [options]
 */
export function blueprintOf(blueprint, problems, { heroNames: heroNamesMap = null, teams = null } = {}) {
  if (!blueprint || typeof blueprint !== 'object' || Array.isArray(blueprint)) return null;
  const hard = (Array.isArray(problems) ? problems : []).filter((p) => p && !p.soft);
  if (hard.some((p) => p.where === 'blueprint')) return null;
  const texts = {};
  for (const k of BLUEPRINT_TEXTS) {
    const val = str(blueprint[k]);
    if (!val || isMechanicalQuota(val)) return null;
    texts[k] = val;
  }
  const cleanSide = (field, where, teamSet) => {
    const badIdx = new Set(hard.filter((p) => p.where === where).map((p) => p.index));
    const list = Array.isArray(blueprint[field]) ? blueprint[field].slice(0, MAX_BLUEPRINT_ROLES) : [];
    const seen = new Set();
    const out = [];
    list.forEach((item, i) => {
      if (badIdx.has(i) || !item || typeof item !== 'object') return;
      const hero = resolveBlueprintHero(item.hero, heroNamesMap, teamSet);
      const job = str(item.job);
      if (!hero || seen.has(hero) || !job || isMechanicalQuota(job)) return;
      seen.add(hero);
      out.push({ hero, job });
    });
    return out;
  };
  const my_team_roles = cleanSide('my_team_roles', 'blueprint_my_role', teams?.myTeam ?? null);
  const enemy_roles = cleanSide('enemy_roles', 'blueprint_enemy_role', teams?.enemy ?? null);
  if (!my_team_roles.length || !enemy_roles.length) return null;
  return {
    our_strengths: texts.our_strengths,
    our_weaknesses: texts.our_weaknesses,
    win_condition: texts.win_condition,
    my_team_roles,
    enemy_roles,
    teamfight_plan: texts.teamfight_plan,
  };
}

/**
 * Check free text (a chat answer) the same way a review's prose is checked:
 * clock times, numbers of 100 or more, decimals, and small counts. `accepted`
 * is text that was already checked; a count it states ("7 times") may be repeated.
 * @returns {{ ok: boolean, problems: { kind: string, text: string }[] }}
 */
export function verifyText(text, sources, accepted = [], options = {}) {
  const r = verifyReview({ verdict: text, findings: [] }, sources, accepted, options);
  const problems = r.problems.filter((p) => !p.soft);
  return { ok: problems.length === 0, problems: problems.map(({ kind, text: t }) => ({ kind, text: t })) };
}
