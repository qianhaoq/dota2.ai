/**
 * siege_report: every push on a building, from the player's side — who hit it, who of its owners was near,
 * where everyone else was when it began, and whether it fell.
 *
 * Why: a building is what a game is won with, and whether a push takes one is decided by numbers at the
 * building. Over 757 pushes in 34 parsed games (data/calibration.v1.json, scripts/calibrate.mjs), a push with two or more heroes hitting
 * than its owners had near took the building in 93% of cases (259 of 280), one or fewer in 65% (309 of 477).
 *
 * Facts only:
 * - a push is enemy heroes damaging one building, hits at most 30 s apart, three hero-seconds or more; heroes
 *   who stood by and did not hit it are not "hitting" (they are listed with the rest of their team);
 * - "near" is the owners' heroes alive within 1800 of a hitter at a second that hitter hit: being near is not
 *   defending it; distances to the others are from the middle of where the hitters stood;
 * - creeps are not in the trace: a building that creeps took with fewer hero hits is not a push here;
 * - the heroes not hitting or not near are shown as they were when the push began: that is when a defender could
 *   still decide to come. A push can last a minute, so that is not where they were when the building fell. For the
 *   player's own buildings that fell, `me_when_it_fell` is the player at that second. (The layer-D probes found
 *   the chat giving a push's starting positions as "when the tower fell": game 9080127650, Radiant mid at 16:11,
 *   Dire mid at 16:44 when it fell.)
 */
import { replayToolDescriptions } from './toolDescriptions.js';
import { observedWaveFrontsAt, sieges, traceClock, traceHeroIndex, traceRegion } from '../../packages/review-engine/src/trace/index.js';
import { dist } from '../../packages/review-engine/src/trace/query.js';
import { gapsOf, locatedState } from './fightReport.js';
import { lostBeforeFall, positionsAt } from '../../packages/review-engine/src/trace/tools/decisionSample.js';

const fail = (error, extra = {}) => ({ error, ...extra });
const unitName = (name) => name.replace(/^npc_dota_/, '');
/** A hero not hitting (their team pushed) or not near (their building): what the replay shows at the push's start. */
function elsewhere(trace, i, t, spot) {
  const s = locatedState(trace, i, t, spot);
  if (!s.known) return { hero: s.hero, known: false };
  if (!s.alive) return { hero: s.hero, doing: 'dead', respawn_in: s.respawn_in };
  // Kept short (a long game has 30+ pushes): no `doing` when the replay shows only the place, no TP when none is held.
  return { hero: s.hero, ...(s.doing !== 'none_of_these' ? { doing: s.doing } : {}), place: s.place, distance: s.distance, ...(s.tp_ready != null ? { tp_ready: s.tp_ready } : {}) };
}

const withoutHero = ({ hero, ...rest }) => rest;

export function siegeReport(trace, args = {}) {
  const h = traceHeroIndex(trace, args.hero);
  if (h < 0) return fail('unknown_hero', { heroes: trace.heroes.map((x) => x.key) });
  const key = trace.heroes[h].key; const team = trace.heroes[h].team;
  const hasGlyphs = Array.isArray(trace.glyphs);
  const hasScans = Array.isArray(trace.scans);
  const pushes = sieges(trace).map((p, i) => {
    const mine = p.owner !== team;
    const hitters = p.hitters.map((x) => trace.heroes[x].key); const near = p.near.map((x) => trace.heroes[x].key);
    const missing = p.unknown_near.map((x) => trace.heroes[x].key);
    const attackers = trace.heroes.map((x, j) => j).filter((j) => trace.heroes[j].team !== p.owner);
    const owners = trace.heroes.map((x, j) => j).filter((j) => trace.heroes[j].team === p.owner);
    const endT = p.fell_at ?? p.to;
    const unavailable = Number.isFinite(p.fell_at) ? lostBeforeFall(trace, p.fell_at) : null;
    const glyphsInPush = hasGlyphs
      ? trace.glyphs
        .filter((g) => Array.isArray(g) && Number.isFinite(g[0]) && (g[1] === 2 || g[1] === 3) && g[0] >= p.from - 5 && g[0] <= endT + 2)
        .slice()
        .sort((a, b) => a[0] - b[0])
        .map((g) => ({ clock: traceClock(g[0]), side: g[1] === team ? 'my_team' : 'enemy', defender: g[1] === p.owner }))
      : null;
    const scansNearPush = hasScans && p.spot
      ? trace.scans
        .filter((s) => Array.isArray(s) && Number.isFinite(s[0]) && (s[1] === 2 || s[1] === 3) && s[0] >= p.from - 20 && s[0] <= endT)
        .slice()
        .sort((a, b) => a[0] - b[0])
        .map((s) => {
          const hasXY = Number.isFinite(s[2]) && Number.isFinite(s[3]);
          const d = hasXY && p.spot ? dist({ x: s[2], y: s[3] }, p.spot) : null;
          if (d != null && d > 2800) return null;
          return { clock: traceClock(s[0]), side: s[1] === team ? 'my_team' : 'enemy', region: hasXY ? traceRegion(s[2], s[3]) : null, distance: d };
        })
        .filter(Boolean)
      : null;
    return {
      ref: `sieges:${key}:${i + 1}`,
      building: unitName(p.name),
      ...(p.same_name ? { same_name_as_the_other_tower_by_the_ancient: true } : {}),
      clock: traceClock(p.from),
      until: traceClock(p.to),
      pushed_by: mine ? 'my_team' : 'enemy',
      took_it: p.fell_at != null,
      ...(p.fell_at != null ? { fell_at: traceClock(p.fell_at) } : {}),
      // Right when a team can back off or turn. A teammate who hit the
      // building earlier need no longer be nearby, and vice versa.
      positions_from_me_at_fall: unavailable ? positionsAt(trace, h, p.fell_at, unavailable) : null,
      hitting: hitters,
      hitting_count: hitters.length,
      owners_near: missing.length ? null : near,
      ...(missing.length ? { owners_observed_near: near, owners_position_unknown: missing } : {}),
      owners_near_count: missing.length ? null : near.length,
      hitting_minus_owners_near: missing.length ? null : hitters.length - near.length,
      // Dead when it began, also those who respawned and came near before it ended.
      owners_dead_when_it_began: p.dead_owners_at_start,
      // The player's side decides the word: on the pushing side, not hitting (they may have stood right by it — their
      // row says where); on the owners' side, not near. Never "elsewhere": that is what the row shows, or not.
      me: p.hitters.includes(h) ? 'hitting' : mine ? 'not_hitting' : p.near.includes(h) ? 'near' : p.unknown_near.includes(h) ? null : 'not_near',
      // The rows below are from the push's start. For a building of the player's team that fell: the player at the
      // second it fell, as game_state gives it at fell_at (the whole second the clock names).
      ...(!mine && unavailable ? { me_when_it_fell: unavailable.has(h)
        ? { known: false } : withoutHero(elsewhere(trace, h, Math.trunc(p.fell_at), p.spot)) } : {}),
      pushing_side_not_hitting: attackers.filter((j) => !p.hitters.includes(j)).map((j) => elsewhere(trace, j, p.from, p.spot)),
      owners_not_near: owners.filter((j) => !p.near.includes(j) && !p.unknown_near.includes(j)).map((j) => elsewhere(trace, j, p.from, p.spot)),
      observed_wave_fronts_at_start: observedWaveFrontsAt(trace, p.from, { team }),
      defender_glyph_used: glyphsInPush ? glyphsInPush.some((g) => g.defender) : null,
      glyphs_in_push: glyphsInPush,
      scans_near_push: scansNearPush,
    };
  });
  const side = (who) => pushes.filter((p) => p.pushed_by === who);
  const incomplete = pushes.some((p) => p.owners_near == null);
  const counts = (test) => {
    if (incomplete) return null;
    const matching = pushes.filter((p) => test(p.hitting_minus_owners_near));
    return { pushes: matching.length, took_it: matching.filter((p) => p.took_it).length };
  };
  const lost = side('enemy').filter(p => p.took_it);
  return {
    ref: `sieges:${key}`, ref_scope: 'summary',
    hero: key,
    my_team_pushes: side('my_team').length,
    my_team_pushes_that_took_it: side('my_team').filter((p) => p.took_it).length,
    enemy_pushes: side('enemy').length,
    enemy_pushes_that_took_it: side('enemy').filter((p) => p.took_it).length,
    // Both sides' pushes in this game, by how many more heroes hit than the owners had near.
    pushes_with_two_or_more_hitting_than_near: counts(n => n >= 2),
    pushes_with_at_most_one_more_hitting_than_near: counts(n => n <= 1),
    my_team_pushes_i_hit: side('my_team').filter((p) => p.me === 'hitting').length,
    my_buildings_taken_with_me_not_near: lost.some(p => p.me == null) ? null : lost.filter(p => p.me === 'not_near').length,
    pushes_with_defender_glyph: hasGlyphs ? pushes.filter((p) => p.defender_glyph_used === true).length : null,
    pushes,
    rule: 'a push = enemy heroes damaging one building, hits at most 30 s apart, three hero-seconds or more; owners_near = its owners alive within 1800 of a hitter at a second that hitter hit; took_it = the building fell during it or within 15 s after; distance = from the middle of where the hitters stood; pushing_side_not_hitting and owners_not_near show each hero as they were when the push began (clock), not when the building fell; me_when_it_fell is the player at the second their team\'s building fell (fell_at); observed_wave_fronts_at_start reports the most recent lane-creep kill per lane within 45 s (null = unobserved); glyphs_in_push and scans_near_push correlate Trace v5 Fortification & Scan events around the push window (null when absent in trace)',
    gaps: [
      ...gapsOf(trace),
      ...(incomplete ? [{ topic: 'owners_position_unknown', reason: 'missing positions on hit seconds cannot establish absence or the total number nearby' }] : []),
      { topic: 'building_positions', reason: 'where a building stands is not in the trace: "near" is measured from where the heroes hitting it stood' },
      ...(!hasGlyphs ? [{ topic: 'glyphs', reason: 'no_glyphs_in_trace' }] : []),
      ...(!hasScans ? [{ topic: 'scans', reason: 'no_scans_in_trace' }] : []),
    ],
  };
}

export const SIEGE_TOOL = {
  name: 'siege_report',
  get description() { return replayToolDescriptions.siege_report; },
  input_schema: { type: 'object', properties: { hero: { type: 'string', description: 'Hero key as in match_overview, e.g. "beastmaster". The report is told from this hero\'s side: use the player.' } }, required: ['hero'], additionalProperties: false },
  run: siegeReport,
};
