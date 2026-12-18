/**
 * fight_report without `fight`, as the review model gets it (#537): progressive, not cut.
 * Full fight records ran to 31 000+ characters on a 42-minute game (16 fights) and exceed 40 000
 * on longer games, cutting later fights unseen.
 *
 * Level 0 — the summary, whole (fights_total, fights_my_team_lost_fewer, fights_i_was_not_in,
 *   lost_fights_with_an_ally_alive_tp_ready_not_in_it, rule, gaps).
 * Level 1 — each fight (`fights:<hero>:<n>`) as a brief decision row: clock, `ended_at`, outcome, gold lead,
 *   `me_in_fight`, `observed_wave_fronts`, side `took_part`/counts/BKBs/ultimates ready count/observers,
 *   compact ally absentees + initiation/stun, and enemy absent hero keys. Same shape on every game.
 * Level 2 — one fight in full: `fight_report { hero, fight: n }` or `replay_query { mode: "ref", ref: "fights:<hero>:<n>" }`
 *   (full `ultimates_ready`/`ultimates_not_ready` ability entries, `levels_of_those_in_it`,
 *   full absentee places, and enemy `initiation_gap` / `stun_overlap_seconds`).
 *
 * Every value in a row is copied from its full record (or reduced by count/hero key); a field
 * the record lacks stays absent (unknown), never 0 or [].
 */

import { compactWaveFronts } from './economyOverview.js';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const has = (v) => v !== undefined;
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => has(o?.[k])).map((k) => [k, o[k]]));

/** Compact Level-1 BKB timing: keeps held/activated/clock/hp_pct (full damage-delay bounds stay in Level 2). */
function compactBkbTiming(b) {
  if (!isObj(b)) return b;
  return pick(b, ['held', 'activated', 'clock', 'hp_pct_at_bkb']);
}

/** Compact Level-1 player participation summary inside a fight row. */
function compactMeInFight(m) {
  if (!isObj(m)) return m;
  if (!has(m.bkb_timing)) return m;
  return { ...m, bkb_timing: compactBkbTiming(m.bkb_timing) };
}

/** Compact ally absentee row: preserves dead/respawn, non-trivial doing, distance, and tri-state tp_ready. */
function compactAbsent(x) {
  if (!isObj(x)) return x;
  if (x.known === false) return { hero: x.hero, known: false };
  if (x.doing === 'dead') return pick(x, ['hero', 'doing', 'respawn_in']);
  return {
    ...(has(x.hero) ? { hero: x.hero } : {}),
    ...(x.doing && x.doing !== 'none_of_these' ? { doing: x.doing } : {}),
    ...(has(x.distance) ? { distance: x.distance } : {}),
    ...(has(x.tp_ready) ? { tp_ready: x.tp_ready } : {}),
  };
}

/** Compact Level-1 cross-team opener: keeps side/hero/target/at (omits by/kind, kept in Level 2). */
function compactOpener(o) {
  if (!isObj(o)) return o;
  return pick(o, ['side', 'hero', 'target', 'at']);
}

/** Compact Level-1 initiation summary: keeps initiator, clock, opened_fight, contact_role, HP% and nearest/1200 spacing (full breakdown kept in Level 2). */
function compactInitiationGap(g) {
  if (!isObj(g)) return g;
  return pick(g, ['initiator', 'at', 'opened_fight', 'contact_role', 'initiator_hp_pct', 'nearest_ally_dist', 'allies_within_1200']);
}

/** One side of a fight as a brief row. */
function sideRow(s, includeDetails) {
  if (!isObj(s)) return s;
  const out = pick(
    s,
    includeDetails
      ? ['deaths', 'took_part_count', 'took_part', 'black_king_bars_ready', 'stun_overlap_seconds', 'observers_within_1600_of_the_fight']
      : ['deaths', 'took_part_count', 'took_part', 'black_king_bars_ready', 'observers_within_1600_of_the_fight'],
  );
  if (includeDetails && has(s.initiation_gap)) out.initiation_gap = compactInitiationGap(s.initiation_gap);
  if (Array.isArray(s.ultimates_ready)) out.ultimates_ready_count = s.ultimates_ready.length;
  else if (has(s.ultimates_ready)) out.ultimates_ready_count = s.ultimates_ready;
  if (Array.isArray(s.not_in_it)) {
    out.not_in_it = includeDetails
      ? s.not_in_it.map(compactAbsent)
      : s.not_in_it.map((x) => (isObj(x) ? x.hero : x));
  } else if (has(s.not_in_it)) {
    out.not_in_it = s.not_in_it;
  }
  return out;
}

/** One fight's brief decision row from its full record. */
export function fightRow(f) {
  if (!isObj(f)) return f;
  const row = pick(f, [
    'ref',
    'fight',
    'clock',
    'engaged_at',
    'ended_at',
    'lost_fewer_heroes',
    'more_heroes_took_part',
    'me',
    'my_team_gold_lead',
  ]);
  if (has(f.me_in_fight)) row.me_in_fight = compactMeInFight(f.me_in_fight);
  if (has(f.observed_wave_fronts)) row.observed_wave_fronts = compactWaveFronts(f.observed_wave_fronts);
  if (has(f.opener)) row.opener = compactOpener(f.opener);
  if (Array.isArray(f.scans_before_or_in_fight) && f.scans_before_or_in_fight.length > 0) row.scans_before_or_in_fight = f.scans_before_or_in_fight;
  if (Array.isArray(f.glyphs_in_fight) && f.glyphs_in_fight.length > 0) row.glyphs_in_fight = f.glyphs_in_fight;
  if (has(f.my_team)) row.my_team = sideRow(f.my_team, true);
  if (has(f.enemy)) row.enemy = sideRow(f.enemy, false);
  return row;
}

/**
 * The review model's fight_report without `fight`: the summary whole and each fight as a brief row,
 * with how to open one in full. Errors and non-list inputs pass through unchanged.
 */
export function fightOverview(full) {
  if (!isObj(full) || full.error || !Array.isArray(full.fights)) return full;
  return {
    ...full,
    fights: full.fights.map(fightRow),
    open_one_in_full: 'fight_report { hero, fight: n } or replay_query { mode: "ref", ref: "fights:<hero>:<n>" } — full ultimates, levels, absentee places, opener source, and enemy initiation',
  };
}
