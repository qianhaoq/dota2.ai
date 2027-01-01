/**
 * siege_report without `push`, as the review model gets it (#537): progressive, not cut.
 * Full siege records ran to 24 000+ characters on a 42-minute game (24 pushes) and exceed 40 000
 * on longer games, cutting later pushes unseen.
 *
 * Level 0 — the summary, whole (my_team_pushes, enemy_pushes, outnumbered vs even counts,
 *   my_team_pushes_i_hit, my_buildings_taken_with_me_not_near, rule, gaps).
 * Level 1 — each push (`sieges:<hero>:<n>`) as a brief decision row: building, clock/until/fell_at,
 *   hitters/owners_near counts & lists, `me`, `me_when_it_fell`, `observed_wave_fronts_at_start`,
 *   and absent hero keys (`pushing_side_not_hitting`, `owners_not_near`). Same shape on every game.
 * Level 2 — one push in full: `siege_report { hero, push: n }` or `replay_query { mode: "ref", ref: "sieges:<hero>:<n>" }`
 *   (each absent hero's doing, place, distance, TP readiness and respawn_in at push start).
 *
 * Every value in a row is copied from its full record (or reduced to hero keys); a field the
 * record lacks stays absent (unknown), never 0 or [].
 */

import { compactWaveFronts } from './economyOverview.js';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const has = (v) => v !== undefined;
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => has(o?.[k])).map((k) => [k, o[k]]));

const heroKeys = (list) => list.map((x) => (isObj(x) ? x.hero : x));

/** One building push's brief decision row from its full record. */
export function siegeRow(p) {
  if (!isObj(p)) return p;
  const row = pick(p, [
    'ref',
    'push',
    'building',
    'same_name_as_the_other_tower_by_the_ancient',
    'clock',
    'until',
    'pushed_by',
    'took_it',
    'fell_at',
    'hitting',
    'hitting_count',
    'owners_near',
    'owners_observed_near',
    'owners_position_unknown',
    'owners_near_count',
    'hitting_minus_owners_near',
    'owners_dead_when_it_began',
    'me',
    'me_when_it_fell',
  ]);
  if (has(p.observed_wave_fronts_at_start)) {
    row.observed_wave_fronts_at_start = compactWaveFronts(p.observed_wave_fronts_at_start);
  }
  if (Array.isArray(p.pushing_side_not_hitting)) row.pushing_side_not_hitting = heroKeys(p.pushing_side_not_hitting);
  else if (has(p.pushing_side_not_hitting)) row.pushing_side_not_hitting = p.pushing_side_not_hitting;
  if (Array.isArray(p.owners_not_near)) row.owners_not_near = heroKeys(p.owners_not_near);
  else if (has(p.owners_not_near)) row.owners_not_near = p.owners_not_near;
  if (p.defender_glyph_used === true) row.defender_glyph_used = true;
  if (Array.isArray(p.scans_near_push) && p.scans_near_push.length > 0) row.scans_near_push = p.scans_near_push;
  return row;
}

/**
 * The review model's siege_report without `push`: the summary whole and each push as a brief row,
 * with how to open one in full. Errors and non-list inputs pass through unchanged.
 */
export function siegeOverview(full) {
  if (!isObj(full) || full.error || !Array.isArray(full.pushes)) return full;
  return {
    ...full,
    pushes: full.pushes.map((p, i) => {
      const row = siegeRow(p);
      return isObj(row) && !has(row.push) ? { push: i + 1, ...row } : row;
    }),
    open_one_in_full: 'siege_report { hero, push: n } or replay_query { mode: "ref", ref: "sieges:<hero>:<n>" } — absentee positions, TP and respawn at push start, distances from you when it fell',
  };
}
