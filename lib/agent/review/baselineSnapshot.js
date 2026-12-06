/**
 * Cited baseline snapshot persistence (ADR-005: 3-layer version decoupling).
 *
 * Daily/weekly STRATZ & OpenDota baseline refreshes update public win rates, pro item
 * frequencies, and rank lane benchmarks over time. Persisting the exact baseline
 * metadata and cited baseline records used during a review inside its stored bundle
 * lets rolling baseline snapshots refresh WITHOUT invalidating stored reviews or
 * falsely presenting today's baseline numbers as what an older review originally saw.
 *
 * Invariants upheld:
 * - Unknown is never false: older stored bundles lacking `baseline_snapshot` report
 *   `baselineSnapshotStatus(record) === 'not_recorded'` (`baseline_snapshot_recorded: false`).
 * - Zero PII: only public hero/item/patch/aggregate baseline numbers & source stamps.
 * - Compact & lossless: persists exact cited baseline records (`pro_items:*`, `matchup:*`,
 *   `lineup_timing`, `benchmark:*`, `draft:*`, `lane:*`, `build:*`, `spikes:*`, `od:lane:*`,
 *   `od:spikes:*`) including counter-item tables, prior-patch fallbacks, provenance, and `gaps`,
 *   so `service.evidence()` can serve the exact historical numbers a review originally cited.
 */

import { BRACKET_LABEL } from '../../data/reference/matchupsRank.js';
import { ROLE_GROUP_LABEL } from '../../data/reference/bracketItems.js';
import { normalizeUiLang } from '../../aiLanguage.js';

export const BASELINE_SNAPSHOT_SCHEMA = 'dota2.ai/baseline-snapshot@1';

const ALL_BRACKETS_LABEL = Object.freeze({
  en: 'all brackets',
  zh: '全部分段',
  ru: 'все рейтинги',
  es: 'todos los rangos',
});

const BRACKET_LABEL_TO_KEY = new Map();
for (const [k, labels] of Object.entries(BRACKET_LABEL)) {
  for (const label of Object.values(labels)) {
    if (typeof label === 'string' && label) BRACKET_LABEL_TO_KEY.set(label, k);
  }
}
for (const label of Object.values(ALL_BRACKETS_LABEL)) {
  BRACKET_LABEL_TO_KEY.set(label, 'all');
}

function localizedBracket(key, lang) {
  if (key === 'all') return ALL_BRACKETS_LABEL[lang] ?? ALL_BRACKETS_LABEL.en;
  return BRACKET_LABEL[key]?.[lang] ?? BRACKET_LABEL[key]?.en ?? key;
}

/**
 * Re-localize display-only bracket/role labels inside a persisted baseline record
 * for the requested UI language while keeping all historical numeric data untouched.
 */
export function localizeBaselineRecord(value, lang) {
  const L = normalizeUiLang(lang);
  if (Array.isArray(value)) return value.map((v) => localizeBaselineRecord(v, L));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = localizeBaselineRecord(v, L);
  }
  if (typeof out.bracket === 'string') {
    const mappedKey = BRACKET_LABEL_TO_KEY.get(out.bracket);
    if (mappedKey) out.bracket = localizedBracket(mappedKey, L);
  }
  if (typeof out.bracket_name === 'string') {
    const key = (typeof out.bracket === 'string' && (out.bracket === 'all' || BRACKET_LABEL[out.bracket]))
      ? out.bracket
      : BRACKET_LABEL_TO_KEY.get(out.bracket_name);
    if (key) out.bracket_name = localizedBracket(key, L);
  }
  if (typeof out.role_name === 'string' && typeof out.role_group === 'string' && ROLE_GROUP_LABEL[out.role_group]) {
    out.role_name = ROLE_GROUP_LABEL[out.role_group][L] ?? ROLE_GROUP_LABEL[out.role_group].en;
  }
  if (typeof out.key === 'string' && BRACKET_LABEL[out.key] && typeof out.name === 'string') {
    out.name = localizedBracket(out.key, L);
  }
  return out;
}

export const BASELINE_REF_RE = /^(?:pro_items:[a-z0-9_]+|matchup:[a-z0-9_]+:[a-z0-9_]+|lineup_timing|benchmark:[a-z0-9_]+|draft:[a-z0-9_]+|lane:[a-z0-9_]+|build:[a-z0-9_]+(?::[a-z0-9_]+)?|spikes:[a-z0-9_]+|od:lane:[a-z0-9_]+|od:spikes:[a-z0-9_]+)$/;

export function isBaselineRef(ref) {
  return typeof ref === 'string' && BASELINE_REF_RE.test(ref);
}

const TRANSIENT_DISPLAY_KEYS = new Set([
  'tool',
  'hero_names',
  'place_names',
  'ability_names',
  'zh_terms',
  'child_ref_hint',
  'gaps',
]);

function inferKindFromRef(ref) {
  if (typeof ref !== 'string' || !ref) return 'unknown';
  const parts = ref.split(':');
  return parts[0] === 'od' && parts[1] ? `od_${parts[1]}` : parts[0];
}

function collectCitedRefs(review) {
  const refs = new Set();
  const add = (list) => {
    if (!Array.isArray(list)) return;
    for (const e of list) {
      if (Array.isArray(e?.refs)) {
        for (const r of e.refs) if (typeof r === 'string' && r) refs.add(r);
      }
    }
  };
  for (const h of Array.isArray(review?.highlights) ? review.highlights : []) add(h?.evidence);
  for (const f of Array.isArray(review?.findings) ? review.findings : []) add(f?.evidence);
  for (const c of Array.isArray(review?.chapters) ? review.chapters : []) add(c?.evidence);
  add(review?.game_plan?.evidence);
  for (const tc of Array.isArray(review?.game_plan?.tempo_check) ? review.game_plan.tempo_check : []) add(tc?.evidence);
  return refs;
}

function preserveBaselineEntry(rec) {
  if (!rec || typeof rec !== 'object' || Array.isArray(rec) || rec.error) return null;
  if (typeof rec.ref !== 'string' || !isBaselineRef(rec.ref)) return null;
  const record = {};
  for (const [k, v] of Object.entries(rec)) {
    if (TRANSIENT_DISPLAY_KEYS.has(k) || v === undefined) continue;
    record[k] = v;
  }
  if (!Object.keys(record).length) return null;
  const gaps = Array.isArray(rec.gaps) && rec.gaps.length ? rec.gaps : null;
  return {
    kind: inferKindFromRef(rec.ref),
    record,
    ...(gaps ? { gaps } : {}),
  };
}

function recordSource(sources, key, val) {
  if (!val || typeof val !== 'object' || sources[key]) return;
  const clean = {};
  for (const field of ['patch', 'weeks', 'since', 'games', 'public_games', 'source', 'bracket', 'role', 'window', 'target_patch']) {
    if (val[field] !== undefined && val[field] !== null) clean[field] = val[field];
  }
  if (Object.keys(clean).length) sources[key] = clean;
}

/**
 * Extract a deterministic, lossless baseline snapshot from the tool results and evidence records
 * cited during a review run.
 *
 * When `resolveEvidence` is supplied (wired to `resolveRef`/`resolveDegradedRef` in `runDeepReview`),
 * each cited baseline ref is resolved directly with `includeGaps: true` so every baseline table
 * (counter-item lifts, prior-patch fallbacks, rank lane baselines, gaps) matches `evidence.js`
 * losslessly. Otherwise falls back to preserving all non-display fields from transcript records.
 *
 * @param {Array<{ name?: string, args?: any, result?: any }>} transcript
 * @param {{ matchBrief?: any, patch?: any, review?: any, resolveEvidence?: (ref: string) => any, now?: () => number }} [opts]
 */
export function extractBaselineSnapshot(
  transcript = [],
  { matchBrief = null, patch = null, review = null, resolveEvidence = null, now = Date.now } = {},
) {
  const citedRefs = collectCitedRefs(review);
  const sources = {};
  const citedRecords = {};

  if (typeof resolveEvidence === 'function') {
    for (const ref of citedRefs) {
      if (!isBaselineRef(ref) || citedRecords[ref]) continue;
      try {
        const resolved = resolveEvidence(ref);
        if (resolved && resolved.record && typeof resolved.record === 'object' && resolved.record.ref === ref) {
          citedRecords[ref] = {
            kind: typeof resolved.kind === 'string' && resolved.kind ? resolved.kind : inferKindFromRef(ref),
            record: resolved.record,
            ...(Array.isArray(resolved.gaps) && resolved.gaps.length ? { gaps: resolved.gaps } : {}),
          };
        }
      } catch {
        // Fall through to transcript preservation if live resolution throws.
      }
    }
  }

  const inspectObject = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.error) return;
    if (typeof obj.ref === 'string' && isBaselineRef(obj.ref) && citedRefs.has(obj.ref) && !citedRecords[obj.ref]) {
      const preserved = preserveBaselineEntry(obj);
      if (preserved) citedRecords[obj.ref] = preserved;
    }
    if (obj.public_source) recordSource(sources, 'matchups_rank', obj.public_source);
    if (obj.pro_source) recordSource(sources, 'matchups_pro', obj.pro_source);
    if (obj.against_source) recordSource(sources, 'item_vs', obj.against_source);
    if (obj.most_built_in_this_bracket) recordSource(sources, 'bracket_items', obj.most_built_in_this_bracket);
    if (obj.public_items_in_this_bracket) recordSource(sources, 'bracket_items', obj.public_items_in_this_bracket);
    if (obj.mid_game_items) recordSource(sources, 'pro_items', obj.mid_game_items);
    if (obj.most_built_by_pros_on_this_hero) recordSource(sources, 'pro_items', obj.most_built_by_pros_on_this_hero);
    if (obj.rank_lane) recordSource(sources, 'rank_lane', obj.rank_lane);
    if (obj.checkup_benchmark) recordSource(sources, 'benchmarks', obj.checkup_benchmark);
    if (obj.benchmark_source) recordSource(sources, 'benchmarks', obj.benchmark_source);
    if (obj.ref === 'lineup_timing' && obj.source) recordSource(sources, 'lineup_timing', obj.source);
    if (obj.kb_meta?.target_patch) recordSource(sources, 'kb', { target_patch: obj.kb_meta.target_patch });
  };

  for (const entry of Array.isArray(transcript) ? transcript : []) {
    const res = entry?.result;
    if (!res || typeof res !== 'object' || res.error) continue;
    inspectObject(res);
    // Unwrap consolidated multi-report wrappers (`draft_and_timing`, `item_analysis`, `economy_and_tempo`).
    for (const childKey of ['draft', 'lineup_timing', 'build', 'pro_items', 'checkup_benchmark', 'farm', 'windows', 'tempo']) {
      if (res[childKey] && typeof res[childKey] === 'object') inspectObject(res[childKey]);
    }
  }

  const dp = matchBrief?.data_patch ?? patch ?? null;
  const dataPatch = dp && typeof dp === 'object'
    ? {
        name: dp.name ?? null,
        ...(dp.hotfix ? { hotfix: dp.hotfix } : {}),
        exact: Boolean(dp.exact),
      }
    : null;

  return {
    schema: BASELINE_SNAPSHOT_SCHEMA,
    recorded_at: new Date(now()).toISOString().slice(0, 10),
    data_patch: dataPatch,
    sources,
    cited_records: citedRecords,
  };
}

/**
 * Whether a stored review bundle carries an explicit persisted baseline snapshot (`'recorded'`)
 * or predates snapshot persistence (`'not_recorded'`, honoring Unknown != false).
 * @param {any} record
 * @returns {'recorded' | 'not_recorded'}
 */
export function baselineSnapshotStatus(record) {
  return record?.baseline_snapshot?.schema === BASELINE_SNAPSHOT_SCHEMA ? 'recorded' : 'not_recorded';
}
