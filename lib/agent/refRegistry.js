/**
 * Single Ref Registry: canonical declarative specification of every `ref` format
 * produced by replay tools, degraded OpenDota tools, and reference tools.
 *
 * `evidence.js`, `consolidatedTools.js` (`REPLAY_RECORD_REF`), `economyOverview.js`
 * (`ECONOMY_REF`), and `matchJsonAdapter.js` all derive their ref matching from this
 * registry so patterns never drift across modules.
 */
import { loadDataJson } from '../data/jsonLoader.js';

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
// Keep the registry next to the replay tool descriptions in the web and DSH packages.
export const REF_SPECS = Object.freeze(loadDataJson('reference/data/replay-refs.json'));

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
