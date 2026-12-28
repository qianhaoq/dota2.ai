/**
 * Single Ref Registry: canonical declarative specification of every `ref` format
 * produced by replay tools, degraded OpenDota tools, and reference tools.
 *
 * `evidence.js`, `consolidatedTools.js` (`REPLAY_RECORD_REF`), `economyOverview.js`
 * (`ECONOMY_REF`), and `matchJsonAdapter.js` all derive their ref matching from this
 * registry so patterns never drift across modules.
 */

/** Coarse shape guard shared by `evidence.js` and `matchJsonAdapter.js`. */
export const REF_SHAPE = /^[a-z_]+(?::[A-Za-z0-9_-]+){0,3}$/;

/**
 * Declarative registry of every supported ref pattern.
 * - `kind`: logical evidence kind (`kind` returned by `resolveRef` / `resolveDegradedRef`).
 * - `scope`: `'summary' | 'child' | 'single'`.
 * - `pattern`: exact unanchored regex fragment for this ref family.
 * - `tool`: primary tool or module backing this ref.
 * - `replayRecord`: true when `replay_query { mode: 'ref', ref }` may open this single record.
 * - `economy`: true when `economy_and_tempo { hero, ref }` may open this child record.
 * - `degraded`: true for `od:*` OpenDota-parsed-only refs.
 */
export const REF_SPECS = Object.freeze([
  // Replay & overview summary/single refs
  { id: 'overview', kind: 'overview', scope: 'summary', pattern: 'overview', tool: 'match_overview', replayRecord: false, economy: false, degraded: false },
  { id: 'fight', kind: 'fight', scope: 'child', pattern: 'fight:\\d{1,3}', tool: 'match_overview', replayRecord: true, economy: false, degraded: false },
  { id: 'building', kind: 'building', scope: 'child', pattern: 'building:[A-Za-z0-9_-]+', tool: 'match_overview', replayRecord: true, economy: false, degraded: false },
  { id: 'deaths', kind: 'deaths', scope: 'summary', pattern: 'deaths:[a-z0-9_]+(?::w\\d{1,2})?', tool: 'death_context', replayRecord: false, economy: false, degraded: false },
  { id: 'death', kind: 'death', scope: 'child', pattern: 'death:[a-z0-9_]+:\\d{1,3}(?::w\\d{1,2})?', tool: 'death_context', replayRecord: true, economy: false, degraded: false },
  { id: 'resurrection', kind: 'resurrection', scope: 'child', pattern: 'resurrection:[a-z0-9_]+:\\d{1,3}', tool: 'death_context', replayRecord: true, economy: false, degraded: false },
  { id: 'audit', kind: 'audit', scope: 'summary', pattern: 'audit:[a-z0-9_]+:[a-z0-9_]+', tool: 'ability_audit', replayRecord: false, economy: false, degraded: false },
  { id: 'cast', kind: 'cast', scope: 'child', pattern: 'cast:[a-z0-9_]+:[a-z0-9_]+:\\d{1,4}', tool: 'ability_audit', replayRecord: true, economy: false, degraded: false },
  { id: 'immunity', kind: 'immunity', scope: 'summary', pattern: 'immunity:[a-z0-9_]+(?::[a-z_]+:[a-z0-9_]+)?', tool: 'immunity_windows', replayRecord: false, economy: false, degraded: false },
  { id: 'immune', kind: 'immune', scope: 'child', pattern: 'immune:[a-z0-9_]+:\\d{1,3}(?::[a-z_]+-[a-z0-9_]+)?', tool: 'immunity_windows', replayRecord: true, economy: false, degraded: false },
  { id: 'timeline', kind: 'timeline', scope: 'single', pattern: 'timeline:-?\\d{1,5}-\\d{1,5}', tool: 'fight_timeline', replayRecord: false, economy: false, degraded: false },
  { id: 'item', kind: 'item', scope: 'child', pattern: 'item:[a-z0-9_]+:[a-z0-9_]+', tool: 'item_analysis', replayRecord: true, economy: false, degraded: false },
  { id: 'abilities', kind: 'abilities', scope: 'single', pattern: 'abilities:[a-z0-9_]+', tool: 'match_patch_data', replayRecord: false, economy: false, degraded: false },
  { id: 'skill_build', kind: 'skill_build', scope: 'single', pattern: 'skill_build:[a-z0-9_]+', tool: 'skill_build', replayRecord: false, economy: false, degraded: false },
  { id: 'pro_items', kind: 'pro_items', scope: 'single', pattern: 'pro_items:[a-z0-9_]+', tool: 'match_baselines', replayRecord: false, economy: false, degraded: false },
  { id: 'lane', kind: 'lane', scope: 'single', pattern: 'lane:[a-z0-9_]+', tool: 'lane_report', replayRecord: false, economy: false, degraded: false },
  { id: 'draft', kind: 'draft', scope: 'single', pattern: 'draft:[a-z0-9_]+', tool: 'draft_and_timing', replayRecord: false, economy: false, degraded: false },
  { id: 'lineup_timing', kind: 'lineup_timing', scope: 'single', pattern: 'lineup_timing', tool: 'draft_and_timing', replayRecord: false, economy: false, degraded: false },
  { id: 'build', kind: 'build', scope: 'single', pattern: 'build:[a-z0-9_]+(?::[a-z0-9_]+)?', tool: 'item_analysis', replayRecord: false, economy: false, degraded: false },
  { id: 'item_impact', kind: 'item_impact', scope: 'single', pattern: 'item_impact:[a-z0-9_]+', tool: 'item_analysis', replayRecord: true, economy: false, degraded: false },
  { id: 'spikes', kind: 'spikes', scope: 'single', pattern: 'spikes:[a-z0-9_]+', tool: 'power_spikes', replayRecord: false, economy: false, degraded: false },
  { id: 'farm', kind: 'farm', scope: 'summary', pattern: 'farm:[a-z0-9_]+', tool: 'economy_and_tempo', replayRecord: false, economy: false, degraded: false },
  { id: 'farm_child', kind: 'farm', scope: 'child', pattern: 'farm:[a-z0-9_]+:[wbi]?\\d{1,2}', tool: 'economy_and_tempo', replayRecord: true, economy: true, degraded: false },
  { id: 'window', kind: 'window', scope: 'summary', pattern: 'window:[a-z0-9_]+', tool: 'economy_and_tempo', replayRecord: false, economy: false, degraded: false },
  { id: 'window_child', kind: 'window', scope: 'child', pattern: 'window:[a-z0-9_]+:\\d{1,2}', tool: 'economy_and_tempo', replayRecord: true, economy: true, degraded: false },
  { id: 'tempo', kind: 'tempo', scope: 'summary', pattern: 'tempo:[a-z0-9_]+', tool: 'economy_and_tempo', replayRecord: false, economy: false, degraded: false },
  { id: 'phase', kind: 'phase', scope: 'child', pattern: 'phase:[a-z0-9_]+:\\d{1,2}', tool: 'economy_and_tempo', replayRecord: true, economy: true, degraded: false },
  { id: 'fights', kind: 'fights', scope: 'summary', pattern: 'fights:[a-z0-9_]+', tool: 'fight_report', replayRecord: false, economy: false, degraded: false },
  { id: 'fights_child', kind: 'fights', scope: 'child', pattern: 'fights:[a-z0-9_]+:\\d{1,2}', tool: 'fight_report', replayRecord: true, economy: false, degraded: false },
  { id: 'sieges', kind: 'sieges', scope: 'summary', pattern: 'sieges:[a-z0-9_]+', tool: 'siege_report', replayRecord: false, economy: false, degraded: false },
  { id: 'sieges_child', kind: 'sieges', scope: 'child', pattern: 'sieges:[a-z0-9_]+:\\d{1,3}', tool: 'siege_report', replayRecord: true, economy: false, degraded: false },
  { id: 'decision', kind: 'decision', scope: 'summary', pattern: 'decision:[a-z0-9_]+', tool: 'decision_points', replayRecord: false, economy: false, degraded: false },
  { id: 'decision_child', kind: 'decision', scope: 'child', pattern: 'decision:[a-z0-9_]+:\\d{1,3}', tool: 'decision_points', replayRecord: true, economy: false, degraded: false },
  { id: 'saves', kind: 'saves', scope: 'summary', pattern: 'saves:[a-z0-9_]+', tool: 'save_report', replayRecord: false, economy: false, degraded: false },
  { id: 'saves_child', kind: 'saves', scope: 'child', pattern: 'saves:[a-z0-9_]+:\\d{1,3}', tool: 'save_report', replayRecord: true, economy: false, degraded: false },
  { id: 'wards', kind: 'wards', scope: 'summary', pattern: 'wards:[a-z0-9_]+', tool: 'ward_report', replayRecord: false, economy: false, degraded: false },
  { id: 'wards_child', kind: 'wards', scope: 'child', pattern: 'wards:[a-z0-9_]+:\\d{1,3}', tool: 'ward_report', replayRecord: true, economy: false, degraded: false },
  { id: 'macro', kind: 'macro', scope: 'summary', pattern: 'macro:[a-z0-9_]+', tool: 'macro_report', replayRecord: false, economy: false, degraded: false },
  { id: 'macro_child', kind: 'macro', scope: 'child', pattern: 'macro:[a-z0-9_]+:(?:smoke|bb|rune|ld|bbdrain|glyph|scan|wisdom|tp):\\d{1,3}', tool: 'macro_report', replayRecord: true, economy: false, degraded: false },
  { id: 'roshan', kind: 'roshan', scope: 'summary', pattern: 'roshan:[a-z0-9_]+', tool: 'roshan_report', replayRecord: false, economy: false, degraded: false },
  { id: 'roshan_child', kind: 'roshan', scope: 'child', pattern: 'roshan:[a-z0-9_]+:t?\\d{1,2}', tool: 'roshan_report', replayRecord: true, economy: false, degraded: false },
  { id: 'log', kind: 'log', scope: 'child', pattern: 'log:[a-z_]+:\\d{1,6}', tool: 'replay_query', replayRecord: true, economy: false, degraded: false },
  { id: 'compare', kind: 'compare', scope: 'single', pattern: 'compare:[a-z0-9_]+:[a-z0-9_]+:\\d{1,5}-\\d{1,5}', tool: 'replay_query', replayRecord: true, economy: false, degraded: false },
  { id: 'distance', kind: 'distance', scope: 'single', pattern: 'distance:[a-z0-9_]+:[a-z0-9_]+:\\d{1,5}-\\d{1,5}', tool: 'replay_query', replayRecord: true, economy: false, degraded: false },
  { id: 'track', kind: 'track', scope: 'single', pattern: 'track:[a-z0-9_]+:-?\\d{1,5}:-?\\d{1,5}', tool: 'replay_query', replayRecord: false, economy: false, degraded: false },
  { id: 'state', kind: 'state', scope: 'single', pattern: 'state:[a-z0-9_]+:-?\\d{1,5}', tool: 'game_state', replayRecord: false, economy: false, degraded: false },
  { id: 'moments', kind: 'moments', scope: 'summary', pattern: 'moments:[a-z0-9_]+', tool: 'key_moments', replayRecord: false, economy: false, degraded: false },
  { id: 'item_info', kind: 'item_info', scope: 'single', pattern: 'item_info:[a-z0-9_]+', tool: 'match_patch_data', replayRecord: false, economy: false, degraded: false },
  { id: 'hero_info', kind: 'hero_info', scope: 'single', pattern: 'hero_info:[a-z0-9_]+', tool: 'match_patch_data', replayRecord: false, economy: false, degraded: false },
  { id: 'matchup', kind: 'matchup', scope: 'single', pattern: 'matchup:[a-z0-9_]+:[a-z0-9_]+', tool: 'match_baselines', replayRecord: false, economy: false, degraded: false },
  { id: 'patch_notes', kind: 'patch_notes', scope: 'single', pattern: 'patch_notes:[a-z0-9_]+', tool: 'match_patch_data', replayRecord: false, economy: false, degraded: false },
  { id: 'benchmark', kind: 'benchmark', scope: 'single', pattern: 'benchmark:[a-z0-9_]+', tool: 'economy_and_tempo', replayRecord: false, economy: false, degraded: false },

  // OpenDota parsed-only degraded refs (`od:*`)
  { id: 'od_overview', kind: 'od_overview', scope: 'summary', pattern: 'od:overview', tool: 'match_brief', replayRecord: false, economy: false, degraded: true },
  { id: 'od_fight', kind: 'od_fight', scope: 'child', pattern: 'od:fight:\\d{1,3}', tool: 'match_brief', replayRecord: false, economy: false, degraded: true },
  { id: 'od_building', kind: 'od_building', scope: 'child', pattern: 'od:building:\\d{1,3}', tool: 'match_brief', replayRecord: false, economy: false, degraded: true },
  { id: 'od_moments', kind: 'od_moments', scope: 'summary', pattern: 'od:moments:[a-z0-9_]+', tool: 'match_brief', replayRecord: false, economy: false, degraded: true },
  { id: 'od_draft', kind: 'od_draft', scope: 'single', pattern: 'od:draft:[a-z0-9_]+', tool: 'draft_and_timing', replayRecord: false, economy: false, degraded: true },
  { id: 'od_lane', kind: 'od_lane', scope: 'single', pattern: 'od:lane:[a-z0-9_]+', tool: 'lane_report', replayRecord: false, economy: false, degraded: true },
  { id: 'od_economy', kind: 'od_economy', scope: 'summary', pattern: 'od:economy:[a-z0-9_]+', tool: 'economy_and_tempo', replayRecord: false, economy: false, degraded: true },
  { id: 'od_phase', kind: 'od_phase', scope: 'child', pattern: 'od:phase:[a-z0-9_]+:\\d{1,2}', tool: 'economy_and_tempo', replayRecord: false, economy: false, degraded: true },
  { id: 'od_items', kind: 'od_items', scope: 'summary', pattern: 'od:items:[a-z0-9_]+', tool: 'item_analysis', replayRecord: false, economy: false, degraded: true },
  { id: 'od_item', kind: 'od_item', scope: 'child', pattern: 'od:item:[a-z0-9_]+:[a-z0-9_]+', tool: 'item_analysis', replayRecord: false, economy: false, degraded: true },
  { id: 'od_spikes', kind: 'od_spikes', scope: 'single', pattern: 'od:spikes:[a-z0-9_]+', tool: 'power_spikes', replayRecord: false, economy: false, degraded: true },
  { id: 'od_wards', kind: 'od_wards', scope: 'summary', pattern: 'od:wards:[a-z0-9_]+', tool: 'ward_report', replayRecord: false, economy: false, degraded: true },
  { id: 'od_ward', kind: 'od_ward', scope: 'child', pattern: 'od:ward:[a-z0-9_]+:\\d{1,3}', tool: 'ward_report', replayRecord: false, economy: false, degraded: true },
  { id: 'od_roshan', kind: 'od_roshan', scope: 'summary', pattern: 'od:roshan:[a-z0-9_]+', tool: 'roshan_report', replayRecord: false, economy: false, degraded: true },
  { id: 'od_rosh', kind: 'od_rosh', scope: 'child', pattern: 'od:rosh:[a-z0-9_]+:t?\\d{1,2}', tool: 'roshan_report', replayRecord: false, economy: false, degraded: true },
  { id: 'od_macro', kind: 'od_macro', scope: 'summary', pattern: 'od:macro:[a-z0-9_]+', tool: 'macro_report', replayRecord: false, economy: false, degraded: true },
  { id: 'od_bb', kind: 'od_bb', scope: 'child', pattern: 'od:bb:[a-z0-9_]+:\\d{1,3}', tool: 'macro_report', replayRecord: false, economy: false, degraded: true },
  { id: 'od_rune', kind: 'od_rune', scope: 'child', pattern: 'od:rune:[a-z0-9_]+:\\d{1,3}', tool: 'macro_report', replayRecord: false, economy: false, degraded: true },
  { id: 'od_skill_build', kind: 'od_skill_build', scope: 'single', pattern: 'od:skill_build:[a-z0-9_]+', tool: 'skill_build', replayRecord: false, economy: false, degraded: true },
]);

const COMPILED_SPECS = REF_SPECS.map((spec) => ({ ...spec, re: new RegExp(`^(?:${spec.pattern})$`) }));

const unionPattern = (pred) => new RegExp(`^(?:${REF_SPECS.filter(pred).map((s) => s.pattern).join('|')})$`);

/** Bounded single child-record refs that `replay_query { mode: "ref", ref }` may open in full. */
export const REPLAY_RECORD_REF = unionPattern((s) => s.replayRecord);

/** Refs `economy_and_tempo { hero, ref }` may open in full. */
export const ECONOMY_REF = unionPattern((s) => s.economy);

/** OpenDota degraded-mode `od:*` refs. */
export const DEGRADED_REF = unionPattern((s) => s.degraded);

/** Bounded OpenDota degraded-mode child records opened via degraded `economy_and_tempo { hero, ref }`. */
export const DEGRADED_RECORD_REF = unionPattern((s) => s.id === 'od_fight' || s.id === 'od_building' || s.id === 'od_phase');

/** Any registered ref (full replay, reference, or degraded). */
export const KNOWN_REF = unionPattern(() => true);

export const isValidRefShape = (ref) => typeof ref === 'string' && REF_SHAPE.test(ref);
export const isReplayRecordRef = (ref) => typeof ref === 'string' && REPLAY_RECORD_REF.test(ref);
export const isEconomyRef = (ref) => typeof ref === 'string' && ECONOMY_REF.test(ref);
export const isDegradedRef = (ref) => typeof ref === 'string' && DEGRADED_REF.test(ref);

/**
 * Parse a ref against the single registry, returning its canonical spec and split segments or `null`.
 * @param {string} ref
 */
export function parseRef(ref) {
  if (!isValidRefShape(ref)) return null;
  for (const spec of COMPILED_SPECS) {
    if (spec.re.test(ref)) {
      return {
        ref,
        id: spec.id,
        kind: spec.kind,
        scope: spec.scope,
        tool: spec.tool,
        replayRecord: spec.replayRecord,
        economy: spec.economy,
        degraded: spec.degraded,
        parts: ref.split(':'),
      };
    }
  }
  return null;
}
