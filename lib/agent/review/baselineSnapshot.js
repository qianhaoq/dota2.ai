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
 * - Compact: bounded summary of cited baseline refs (`pro_items:*`, `matchup:*`,
 *   `lineup_timing`, `benchmark:*`) so stored review bundles remain lean.
 */

export const BASELINE_SNAPSHOT_SCHEMA = 'dota2.ai/baseline-snapshot@1';

const BASELINE_REF_RE = /^(?:pro_items:[a-z0-9_]+|matchup:[a-z0-9_]+:[a-z0-9_]+|lineup_timing|benchmark:[a-z0-9_]+)$/;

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
  return refs;
}

function compactBaselineRecord(rec) {
  if (!rec || typeof rec !== 'object' || rec.error) return null;
  const out = {};
  const scalars = [
    'ref', 'hero', 'against', 'data_patch', 'cohort_key', 'cohort_scope', 'patch', 'source',
  ];
  for (const k of scalars) {
    if (rec[k] !== undefined && rec[k] !== null && typeof rec[k] !== 'object') out[k] = rec[k];
  }
  const structured = [
    'pro_source', 'public_source', 'source_meta', 'benchmark_source',
    'public_in_this_bracket', 'pro', 'in_public_games', 'in_pro_games',
    'mid_game_items', 'public_items_in_this_bracket', 'most_built_in_this_bracket',
    'my_team', 'enemy', 'metrics',
  ];
  for (const k of structured) {
    if (rec[k] !== undefined && rec[k] !== null) out[k] = rec[k];
  }
  return Object.keys(out).length ? out : null;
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
 * Extract a compact, deterministic baseline snapshot from the tool results seen during a review run.
 *
 * @param {Array<{ name?: string, args?: any, result?: any }>} transcript
 * @param {{ matchBrief?: any, patch?: any, review?: any, now?: () => number }} [opts]
 */
export function extractBaselineSnapshot(transcript = [], { matchBrief = null, patch = null, review = null, now = Date.now } = {}) {
  const citedRefs = collectCitedRefs(review);
  const sources = {};
  const citedRecords = {};

  const inspectObject = (obj) => {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.error) return;
    if (typeof obj.ref === 'string' && BASELINE_REF_RE.test(obj.ref) && citedRefs.has(obj.ref) && !citedRecords[obj.ref]) {
      const compact = compactBaselineRecord(obj);
      if (compact) citedRecords[obj.ref] = compact;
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
