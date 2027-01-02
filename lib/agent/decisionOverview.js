/**
 * decision_points without `index`, as the review model gets it (#537): progressive, not cut.
 * Full decision records ran to 25 000+ characters on a 42-minute game (38 points) and exceed 40 000
 * on longer games, cutting later decisions unseen.
 *
 * Level 0 — the summary, whole (after_won_fights, after_towers_fell, fights_after_big_items,
 *   references, rule, gaps).
 * Level 1 — each point (`decision:<hero>:<n>`) as a brief decision row keeping its causal outcome,
 *   building conversions, richest-loser respawn window, wave fronts, and compact item triggers,
 *   while deferring per-hero respawn arrays, push-hitter lists, player distance strings and per-item
 *   clock/ref metadata to Level 2. Same shape on every game.
 * Level 2 — one point in full: `decision_points { hero, index: n }` or `replay_query { mode: "ref", ref: "decision:<hero>:<n>" }`.
 *
 * Every value in a row is copied from its full record (or reduced by count/sub-fields); a field
 * the record lacks stays absent (unknown), never 0 or [].
 */

import { compactWaveFronts } from './economyOverview.js';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const has = (v) => v !== undefined;
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => has(o?.[k])).map((k) => [k, o[k]]));

/** One macro decision point's brief row from its full record. */
export function decisionRow(p) {
  if (!isObj(p)) return p;
  if (p.kind === 'after_a_won_fight') {
    const row = pick(p, [
      'ref',
      'index',
      'kind',
      'fight',
      'clock',
      'won_by',
      'deaths',
      'losers_still_dead_10s_after',
      'losers_not_sampled',
      'winners_did',
      'buildings_winners_took',
      'roshan_at',
      'losers_took_back',
      'losers_richest',
      'me',
    ]);
    if (p.roshan_down) row.roshan_down = p.roshan_down;
    if (has(p.observed_wave_fronts_at_fight_end)) {
      row.observed_wave_fronts_at_fight_end = compactWaveFronts(p.observed_wave_fronts_at_fight_end);
    }
    if (Array.isArray(p.pushes)) row.pushes_count = p.pushes.length;
    else if (has(p.pushes)) row.pushes_count = p.pushes;
    return row;
  }
  if (p.kind === 'after_a_tower_fell') {
    const row = pick(p, [
      'ref',
      'index',
      'kind',
      'building',
      'tier',
      'clock',
      'taken_by',
      'after_won_fight',
      'takers_did',
      'buildings_takers_took_next',
      'roshan_at',
      'owners_took_back',
      'me',
    ]);
    if (p.roshan_down) row.roshan_down = p.roshan_down;
    if (Array.isArray(p.hitting)) row.hitting_count = p.hitting.length;
    else if (has(p.hitting)) row.hitting_count = p.hitting;
    if (Array.isArray(p.pushes)) row.pushes_count = p.pushes.length;
    else if (has(p.pushes)) row.pushes_count = p.pushes;
    return row;
  }
  if (p.kind === 'fight_after_a_big_item') {
    const row = pick(p, [
      'ref',
      'index',
      'kind',
      'fight',
      'clock',
      'items_from',
      'deaths',
      'lost_fewer',
      'my_team_gold_lead',
      'gold_sample',
    ]);
    if (Array.isArray(p.items)) row.items = p.items.map((it) => (isObj(it) ? pick(it, ['hero', 'side', 'item']) : it));
    else if (has(p.items)) row.items = p.items;
    return row;
  }
  return p;
}

/**
 * The review model's decision_points without `index`: the summary whole and each point as a brief row,
 * with how to open one in full. Errors and non-list inputs pass through unchanged.
 */
export function decisionOverview(full) {
  if (!isObj(full) || full.error || !Array.isArray(full.points)) return full;
  return {
    ...full,
    points: full.points.map((p, i) => {
      const row = decisionRow(p);
      return isObj(row) && !has(row.index) ? { index: i + 1, ...row } : row;
    }),
    open_one_in_full: 'decision_points { hero, index: n } or replay_query { mode: "ref", ref: "decision:<hero>:<n>" } — full respawns, push hitters, player distance and item timings',
  };
}
