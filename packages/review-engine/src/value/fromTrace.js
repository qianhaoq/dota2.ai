/**
 * The win-probability model read on a parsed replay: Radiant's chance at a game second, and how it moved
 * across a stretch (a fight, the minutes after a tower).
 *
 * The gold lead is taken where the review's tools take it (goldLead), and only when it is gold earned — the
 * match record's, or the replay's combat log summed. A trace that has only the net worth graph gets no number:
 * the model was fitted on another quantity (see winProb.js). Buildings are read off the trace's own rows, by
 * whose they were; a trace without that list gets no number either.
 */
import { goldLead } from '../trace/tools.js';
import { WIN_PROB_SCHEMA_V2, stateAt, winProbability } from './winProb.js';

/** Gold-lead sources the model may be read on. */
const EARNED = new Set(['match_record', 'replay_gold_log']);

/**
 * Radiant minus Dire living heroes at game second `t` (`-5..+5`).
 * Unknown stays null: requires all 10 heroes (5 per side) to have a sampled `alive` state (0 or 1) at `t`.
 */
export function aliveDiffAt(trace, t) {
  if (!Array.isArray(trace?.heroes) || trace.heroes.length !== 10 || !Array.isArray(trace.states) || !Number.isFinite(trace.t0) || !Number.isFinite(t)) {
    return null;
  }
  const idx = Math.round(t) - trace.t0;
  if (idx < 0) return null;
  let rad = 0; let dire = 0; let radCount = 0; let direCount = 0;
  for (let h = 0; h < 10; h += 1) {
    const team = trace.heroes[h]?.team;
    const alive = trace.states[h]?.alive?.[idx];
    if (alive !== 0 && alive !== 1) return null;
    if (team === 2) { radCount += 1; rad += alive; }
    else if (team === 3) { direCount += 1; dire += alive; }
    else return null;
  }
  if (radCount !== 5 || direCount !== 5) return null;
  return rad - dire;
}

/**
 * Per-minute `alive_diff` array `[aliveDiffAt(trace, 0), aliveDiffAt(trace, 60), ...]` from a parsed trace.
 * Unsampled minutes stay `null` (never zero-filled). Returns null when trace lacks 10-hero state samples.
 */
export function aliveDiffSeriesFromTrace(trace) {
  if (!Array.isArray(trace?.heroes) || trace.heroes.length !== 10 || !Array.isArray(trace.states) || !Number.isFinite(trace.t0) || !Number.isFinite(trace.n)) {
    return null;
  }
  const endMin = Math.floor((trace.t0 + trace.n - 1) / 60);
  if (endMin < 1) return null;
  const series = [];
  let finiteCount = 0;
  for (let m = 0; m <= endMin; m += 1) {
    const v = aliveDiffAt(trace, m * 60);
    if (v != null) finiteCount += 1;
    series.push(v);
  }
  return finiteCount > 0 ? series : null;
}

/**
 * Radiant XP advantage per minute (`radiant_xp_adv`), from parsed match record or Trace v5 hero `xp` arrays.
 * Returns `{ lead: number[], source: 'match_record' | 'replay_xp' } | null` (never inferred from level).
 */
export function xpLeadOf(trace, ctx = {}) {
  const rec = ctx?.match?.radiant_xp_adv;
  if (Array.isArray(rec) && rec.length >= 2 && rec.every(Number.isFinite)) {
    return { lead: rec, source: 'match_record' };
  }
  if (Array.isArray(trace?.heroes) && trace.heroes.length === 10 && Array.isArray(trace.states) && Number.isFinite(trace.t0) && Number.isFinite(trace.n)) {
    const hasAllXp = trace.states.length === 10 && trace.states.every((s) => Array.isArray(s?.xp) && s.xp.length > 0);
    if (hasAllXp) {
      const endMin = Math.floor((trace.t0 + trace.n - 1) / 60);
      if (endMin >= 1) {
        const lead = [];
        let finiteMinutes = 0;
        for (let m = 0; m <= endMin; m += 1) {
          const idx = m * 60 - trace.t0;
          let rad = 0; let dire = 0; let ok = true;
          for (let h = 0; h < 10; h += 1) {
            const v = idx >= 0 && idx < trace.states[h].xp.length ? trace.states[h].xp[idx] : null;
            if (!Number.isFinite(v)) { ok = false; break; }
            if (trace.heroes[h].team === 2) rad += v;
            else if (trace.heroes[h].team === 3) dire += v;
            else { ok = false; break; }
          }
          if (ok) {
            lead.push(Math.round(rad - dire));
            finiteMinutes += 1;
          } else {
            lead.push(null);
          }
        }
        if (finiteMinutes >= 2) return { lead, source: 'replay_xp' };
      }
    }
  }
  return null;
}

/**
 * @param {any} trace  a match trace, hero names linked
 * @param {{ match?: any }} [ctx]  the match record, when the caller has it (as the tools' ctx)
 * @returns {{ lead: (number|null)[], source: string, xpLead: number[] | null, xpSource: string | null, falls: [number, string][] } | { unknown: 'no_buildings' | 'no_gold_lead' | 'net_worth_only' }}
 */
export function modelInputs(trace, ctx = {}) {
  // A trace with no building rows at all does not know which barracks stand: that is not "none fell". An empty
  // list is: the builder writes one for a game in which nothing fell.
  if (!Array.isArray(trace?.buildings)) return { unknown: 'no_buildings' };
  const g = goldLead(trace, ctx);
  if (!g) return { unknown: 'no_gold_lead' };
  if (!EARNED.has(g.source)) return { unknown: 'net_worth_only' };
  const xp = xpLeadOf(trace, ctx);
  return {
    lead: g.lead,
    source: g.source,
    xpLead: xp?.lead ?? null,
    xpSource: xp?.source ?? null,
    falls: trace.buildings.map((b) => [b[0], trace.names[b[1]]]),
  };
}

/**
 * Radiant's chance at game second `t`.
 * When `model` is v2 and optional `xp` or `alive_diff` is unavailable, falls back to `fallbackModel` (if given)
 * rather than substituting zero; without a fallback, returns `{ unknown: 'missing_v2_features' }`.
 * @param {any} model
 * @param {any} trace
 * @param {number} t
 * @param {{ match?: any }} [ctx]
 * @param {any} [inputs]
 * @param {any} [fallbackModel]
 * @returns {{ radiant: number, minute: number, gold: number, towers: number, barracks: number, gold_source: string, xp?: number, alive_diff?: number, model_used?: string } | { unknown: string }}
 */
export function winProbabilityAt(model, trace, t, ctx = {}, inputs = modelInputs(trace, ctx), fallbackModel = null) {
  if (inputs.unknown) return { unknown: inputs.unknown };
  const isV2 = model?.schema === WIN_PROB_SCHEMA_V2;
  const aliveDiff = isV2 ? aliveDiffAt(trace, t) : null;
  const state = stateAt({
    lead: inputs.lead,
    xpLead: isV2 ? inputs.xpLead : null,
    aliveDiff,
    falls: inputs.falls,
    t,
  });
  if (!state) return { unknown: 'outside_the_gold_lead' };
  const p = winProbability(model, state);
  if (p != null) {
    return { radiant: p, ...state, gold_source: inputs.source, ...(isV2 ? { model_used: 'v2' } : {}) };
  }
  if (isV2 && fallbackModel) {
    const p1 = winProbability(fallbackModel, state);
    if (p1 != null) {
      return { radiant: p1, minute: state.minute, gold: state.gold, towers: state.towers, barracks: state.barracks, gold_source: inputs.source, model_used: 'v1_fallback' };
    }
  }
  return { unknown: isV2 ? 'missing_v2_features' : 'no_model' };
}

/**
 * How Radiant's chance moved from second `from` to second `to` (e.g. a fight's start to two minutes after its
 * end): both ends and the difference. Positive: toward Radiant. Unknown when either end is.
 */
export function winProbabilitySwing(model, trace, from, to, ctx = {}) {
  const inputs = modelInputs(trace, ctx);
  const a = winProbabilityAt(model, trace, from, ctx, inputs); const b = winProbabilityAt(model, trace, to, ctx, inputs);
  if ('unknown' in a && a.unknown) return { unknown: a.unknown };
  if ('unknown' in b && b.unknown) return { unknown: b.unknown };
  if ('unknown' in a || 'unknown' in b) return { unknown: 'no_model' };
  return { from: a, to: b, radiant_change: b.radiant - a.radiant };
}
