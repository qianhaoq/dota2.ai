/**
 * economy_and_tempo as the review model gets it (#537): progressive, not cut. All three sections ran to 53 000
 * characters on a 36-minute game and the model reads 40 000, so the tempo phases were cut away unseen.
 *
 * Level 0 — each section's summary, whole (totals, leads, idle stretches, buildings, rules, references, gaps).
 * Level 1 — each child record (farm stretch `farm:<hero>:<n>`, farm in a window `farm:<hero>:w<n>`, lead window
 * `window:<hero>:<n>`, tempo phase `phase:<hero>:<n>`) as a brief row: its own scalars and what it says of the player,
 * without the per-hero tables and per-event lists. Same shape on every game.
 * Level 2 — one record in full: economy_and_tempo { hero, ref } (the record its evidence card opens).
 *
 * Every value in a row is copied from its full record; a field the record lacks stays absent (unknown).
 */

import { ECONOMY_REF } from './refRegistry.js';

export { ECONOMY_REF };

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const has = (v) => v !== undefined;

/** A record's own scalar fields (numbers, strings, booleans, null), as they are. */
function scalars(rec) {
  return Object.fromEntries(Object.entries(rec).filter(([, v]) => v === null || typeof v !== 'object'));
}
/** The player's own entry in a per-hero table, under `me`, when the table has one. */
function mine(rec, hero, keys) {
  const me = {};
  for (const k of keys) if (isObj(rec[k]) && has(rec[k][hero])) me[k] = rec[k][hero];
  return me;
}
const names = (list) => (Array.isArray(list) ? list.map((x) => (isObj(x) ? x.name ?? x.item ?? x.ref : x)) : list);

/** A farm stretch or the farm inside a lead window: totals and the player's own share, not every hero's. */
function farmRow(rec, hero, { withSources }) {
  const row = scalars(rec);
  for (const k of ['my_farm_gold_split', 'gained_total', 'gained_most']) if (has(rec[k])) row[k] = rec[k];
  if (withSources && has(rec.gold_by_source)) row.gold_by_source = rec.gold_by_source;
  const me = mine(rec, hero, ['gained', 'last_hits']);
  if (Object.keys(me).length) row.me = me;
  if (Array.isArray(rec.buildings_your_team_took)) row.buildings_your_team_took_count = rec.buildings_your_team_took.length;
  else if (has(rec.buildings_your_team_took)) row.buildings_your_team_took_count = rec.buildings_your_team_took;
  return row;
}

export function compactWaveFronts(wf) {
  if (!isObj(wf)) return wf;
  const out = {};
  for (const lane of ['top', 'mid', 'bot']) {
    const f = wf[lane];
    out[lane] = isObj(f)
      ? {
        half: f.half,
        progress: f.progress_toward_enemy_base,
        ...(typeof f.seconds_ago === 'number' && f.seconds_ago > 0 && typeof f.clock === 'string' ? { clock: f.clock } : {}),
      }
      : null;
  }
  return out;
}

/** A lead window: when, who, how far, how it ended; fights and buildings as counts, big items by name. */
function windowRow(rec) {
  const row = scalars(rec);
  for (const k of ['peak_lead', 'ended', 'buildings_taken', 'fights_lost_fewer_heroes']) if (has(rec[k])) row[k] = rec[k];
  if (Array.isArray(rec.fights)) row.fights = rec.fights.map((f) => f?.fight ?? f);
  if (isObj(rec.big_items_finished)) row.big_items_finished = Object.fromEntries(Object.entries(rec.big_items_finished).map(([side, l]) => [side, names(l)]));
  if (has(rec.my_team_big_items_in_the_last_180s)) row.my_team_big_items_in_the_last_180s = names(rec.my_team_big_items_in_the_last_180s);
  if (has(rec.enemy_big_items_in_the_last_180s)) row.enemy_big_items_in_the_last_180s = names(rec.enemy_big_items_in_the_last_180s);
  if (isObj(rec.observed_wave_fronts_at_peak)) row.observed_wave_fronts_at_peak = compactWaveFronts(rec.observed_wave_fronts_at_peak);
  if (isObj(rec.observed_wave_fronts_at_end)) row.observed_wave_fronts_at_end = compactWaveFronts(rec.observed_wave_fronts_at_end);
  return row;
}

/** A tempo phase: its counts, the lead across it, where the player spent it; fights by ref and who lost fewer. */
function phaseRow(rec) {
  const row = scalars(rec);
  for (const k of ['team_gold_lead', 'hero_share_of_alive_time', 'team_took', 'opponents_took']) if (has(rec[k])) row[k] = rec[k];
  if (Array.isArray(rec.hero_most_time_in)) row.hero_most_time_in = rec.hero_most_time_in.slice(0, 2);
  if (Array.isArray(rec.fights)) row.fights = rec.fights.map((f) => (isObj(f) ? { fight: f.overview_fight ?? f.fight, clock: f.clock, lost_fewer_heroes: f.lost_fewer_heroes } : f));
  return row;
}

const mapList = (list, fn) => (Array.isArray(list) ? list.map((r) => (isObj(r) ? fn(r) : r)) : list);

/** The review model's economy_and_tempo: every section's summary whole and its child records as rows. */
export function economyOverview(full, hero) {
  if (!isObj(full) || full.error) return full;
  const out = { ...full };
  // Only lists the section holds are turned into rows; a list it lacks stays absent.
  const rows = (sec, key, fn) => (has(sec[key]) ? { [key]: mapList(sec[key], fn) } : {});
  if (isObj(full.farm)) out.farm = { ...full.farm, ...rows(full.farm, 'stretches', (r) => farmRow(r, hero, { withSources: true })), ...rows(full.farm, 'windows', (r) => farmRow(r, hero, { withSources: false })) };
  if (isObj(full.windows)) out.windows = { ...full.windows, ...rows(full.windows, 'windows', windowRow) };
  if (isObj(full.tempo)) out.tempo = { ...full.tempo, ...rows(full.tempo, 'phases', phaseRow) };
  out.open_one_in_full = 'economy_and_tempo { hero, ref } — a stretch, window, building, idle stretch or phase with every hero and event';
  return out;
}
