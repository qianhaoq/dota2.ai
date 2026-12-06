/**
 * ward_report: the wards a hero placed, and the other side's wards they killed (#358 item 1).
 *
 * The trace keeps each ward's placement (when, which side, where) but not who placed it. The hero is read off the
 * item uses: a ward item (observer, sentry, or the dispenser) used by a hero of the ward's side within PLACED_WITHIN
 * seconds of the ward appearing. On the 32-game corpus all 3,242 placed wards had such a use within 0.1 s; for 24
 * (0.7%) two heroes of the side used a ward item within that time, and then who placed it is not known (counted as
 * such, never guessed).
 *
 * A reference, not a target: on the corpus the two heroes of each team who placed the most observers placed 4 / 7 / 11
 * (quartiles) a game; per hero the median was 1 and dewards 2.
 *
 * What it does not say: where the other side could see — no tool says who saw whom. Observers near a fight did not
 * decide it on the corpus (of 97 decided fights where one side had more observers within 1600 as it began, that side
 * lost fewer heroes in 49), so it gives no such count.
 */
import { sieges, traceClock, traceRegion } from '../../packages/review-engine/src/trace/index.js';
import { dist, heroOfName, stateAt } from '../../packages/review-engine/src/trace/query.js';
import { aegisTakes, pitAt } from './roshanReport.js';

export const PLACED_WITHIN = 0.2;
export const SHORT_LIVED_OBSERVER_SEC = 90;
/** Natural ward lifetimes are 360 s (observer) and 420 s (sentry); deletions at/above these bounds with hp===0 are checked against combat-log ward kills so natural expirations are never miscounted as dewards. */
export const OBSERVER_EXPIRY_MIN_SEC = 350;
export const SENTRY_EXPIRY_MIN_SEC = 410;
export const DEWARD_KILL_MATCH_WINDOW_SEC = 2.5;
export const WARD_OBJECTIVE_RADIUS = 2200;
export const WARD_PRE_ROSHAN_SEC = 120;
export const WARD_PRE_PUSH_SEC = 90;
const PLACEMENTS_LISTED = 60;
const WARD_ITEM = /^item_ward_(observer|sentry|dispenser)$/;
const T2_PLUS_BUILDING = /_(tower[23]|melee_rax|range_rax)/;
const STRETCH = 600;
/** What the corpus showed, quoted beside the counts. */
export const WARD_REFERENCE = { two_most_warding_heroes_of_a_team_observers_per_game: { quarter_below: 4, median: 7, quarter_above: 12 }, games: 32 };

function medianOf(nums) {
  if (!nums.length) return null;
  const s = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

/** Collect Roshan pits and T2/T3/barracks push spots for objective-proximity ward correlation (location+time only). */
function objectiveAnchorsOf(trace) {
  const anchors = [];
  let unresolvedObjectives = 0;
  if (Array.isArray(trace.roshan_kills) || Array.isArray(trace.items)) {
    const pickups = Array.isArray(trace.items) ? aegisTakes(trace) : [];
    const resolvedRoshanTimes = [];
    const unresolvedRoshanTimes = [];
    for (const row of Array.isArray(trace.roshan_kills) ? trace.roshan_kills : []) {
      const killer = heroOfName(trace, row[1]);
      const pit = killer >= 0 ? pitAt(stateAt(trace, killer, row[0])) : null;
      if (pit) {
        anchors.push({ kind: 'roshan', t: row[0], windowSec: WARD_PRE_ROSHAN_SEC, x: pit.x, y: pit.y, clock: traceClock(row[0]) });
        resolvedRoshanTimes.push(row[0]);
      } else {
        unresolvedRoshanTimes.push(row[0]);
      }
    }
    for (const a of pickups) {
      if (resolvedRoshanTimes.some((rt) => Math.abs(rt - a.from) <= 35)) continue;
      const pit = pitAt(stateAt(trace, a.holder, a.from));
      const ui = unresolvedRoshanTimes.findIndex((rt) => Math.abs(rt - a.from) <= 35);
      if (pit) {
        anchors.push({ kind: 'roshan', t: a.from, windowSec: WARD_PRE_ROSHAN_SEC, x: pit.x, y: pit.y, clock: traceClock(a.from) });
        resolvedRoshanTimes.push(a.from);
        if (ui >= 0) unresolvedRoshanTimes.splice(ui, 1);
      } else if (ui < 0) {
        unresolvedObjectives += 1;
      }
    }
    unresolvedObjectives += unresolvedRoshanTimes.length;
  }
  if (Array.isArray(trace.damage)) {
    for (const p of sieges(trace, { includeUnplaced: true })) {
      if (!T2_PLUS_BUILDING.test(p.name)) continue;
      if (!p.spot) {
        unresolvedObjectives += 1;
        continue;
      }
      anchors.push({
        kind: 'push',
        building: p.name.replace(/^npc_dota_/, ''),
        t: p.from,
        windowSec: WARD_PRE_PUSH_SEC,
        x: p.spot.x,
        y: p.spot.y,
        clock: traceClock(p.from),
      });
    }
  }
  return { anchors, unresolvedObjectives };
}

function matchingObjective(w, anchors) {
  if (w[0] == null || w[3] !== 'o' || !anchors.length) return null;
  const spot = { x: w[4], y: w[5] };
  let best = null;
  for (const a of anchors) {
    const dt = a.t - w[0];
    if (dt < 0 || dt > a.windowSec) continue;
    const d = dist(spot, a);
    if (d > WARD_OBJECTIVE_RADIUS) continue;
    if (!best || dt < best.dt) best = { kind: a.kind, clock: a.clock, ...(a.building ? { building: a.building } : {}), distance: Math.round(d), dt };
  }
  if (!best) return null;
  const { dt: _dt, ...out } = best;
  return out;
}

/** Each placed ward's placer (seat), or null when not known; undefined when the trace cannot say at all. */
export function wardPlacers(trace) {
  if (!Array.isArray(trace.wards) || !Array.isArray(trace.item_uses)) return undefined;
  // Heroes the combat log names (an unnamed one has index -1, which means "nobody" elsewhere in the trace).
  const seat = new Map(trace.heroes.map((h, i) => [trace.names.indexOf(h.npc), i]).filter(([n]) => n >= 0));
  const uses = trace.item_uses.filter((r) => WARD_ITEM.test(trace.names[r[2]] ?? '')).map((r) => ({ t: r[0], h: seat.get(r[1]) })).filter((u) => u.h != null);
  return trace.wards.map((w) => {
    if (w[0] == null) return null;
    const who = new Set(uses.filter((u) => trace.heroes[u.h].team === w[2] && Math.abs(u.t - w[0]) <= PLACED_WITHIN).map((u) => u.h));
    return who.size === 1 ? [...who][0] : null;
  });
}

export function wardReport(trace, args = {}) {
  const h = trace.heroes.findIndex((x) => x.key === args.hero);
  if (h < 0) return { error: 'unknown_hero', heroes: trace.heroes.map((x) => x.key) };
  const key = trace.heroes[h].key; const team = trace.heroes[h].team;
  const base = { ref: `wards:${key}`, ref_scope: 'summary', hero: key };
  const placers = wardPlacers(trace);
  if (placers === undefined) return { ...base, read: false, gaps: [{ topic: 'wards', reason: Array.isArray(trace.wards) ? 'no_item_uses_in_trace' : 'no_ward_placements_in_trace' }] };
  const mine = trace.wards.map((w, i) => ({ w, i })).filter(({ i }) => placers[i] === h);
  const placed = (kind) => mine.filter(({ w }) => w[3] === kind);
  const end = trace.t0 + trace.n - 1;
  const stretches = [];
  for (let a = 0; a < end; a += STRETCH) {
    const inBucket = (w) => (a === 0 ? w[0] < STRETCH : (w[0] >= a && w[0] < a + STRETCH));
    stretches.push({ from: traceClock(a), to: traceClock(Math.min(a + STRETCH, end)), observers: placed('o').filter(({ w }) => inBucket(w)).length, sentries: placed('s').filter(({ w }) => inBucket(w)).length });
  }
  // Each hero of the player's team, by observers placed: where the player stands among them.
  const allies = trace.heroes.map((x, i) => i).filter((i) => trace.heroes[i].team === team).map((i) => ({ hero: trace.heroes[i].key, observers: trace.wards.filter((w, j) => placers[j] === i && w[3] === 'o').length }));
  allies.sort((a, b) => b.observers - a.observers);
  const sameSideUnknown = trace.wards.filter((w, j) => w[2] === team && w[0] != null && placers[j] === null).length;
  // The other side's wards the hero killed (the trace's creep_kills 'o' / 's').
  const nx = trace.names.indexOf(trace.heroes[h].npc);
  const kills = Array.isArray(trace.creep_kills) ? trace.creep_kills.filter((r) => nx >= 0 && r[1] === nx && (r[2] === 'o' || r[2] === 's')) : null;

  // Observer lifespan metrics (w[1] == null means still standing at game end -> unknown lifespan, never 0).
  const lifespanOf = (w) => (w[0] != null && w[1] != null ? Math.max(0, Math.round(w[1] - w[0])) : null);
  const myObs = placed('o');
  const myObsLifespans = myObs.map(({ w }) => lifespanOf(w)).filter((v) => v != null);
  const teamObsLifespans = (tm) => trace.wards
    .filter((w) => w[2] === tm && w[3] === 'o')
    .map(lifespanOf)
    .filter((v) => v != null);
  const { anchors, unresolvedObjectives } = objectiveAnchorsOf(trace);
  const orderedMine = mine.slice().sort((a, b) => a.w[0] - b.w[0]);
  const nearObjMatches = orderedMine.filter(({ w }) => matchingObjective(w, anchors) != null).length;
  const hasDewardSlot = trace.wards.some((w) => Array.isArray(w) && w.length >= 7);
  const hasDewardInfo = trace.wards.some((w) => Array.isArray(w) && w.length >= 7 && (w[6] === 0 || w[6] === 1));
  // Provenance: traces built with `source.ward_deward_verified === true` already cross-checked full-lifespan
  // hp===0 deletions against ALL real combat-log attackers (heroes + summons/towers) and wrote 1 only for
  // confirmed kills (leaving unmatched full-lifespan hp===0 deletions as null). Older traces lack that check
  // and must still cross-check full-lifespan w[6]===1 against enemy hero ward kills in `creep_kills`.
  const builderVerifiedDewards = trace.source?.ward_deward_verified === true;
  // Enemy hero ward kills from combat log (`creep_kills` 'o'/'s'), used on older traces to separate natural
  // full-lifespan expiry (where Valve's engine also sets entity hp === 0) from an actual last-second hero deward.
  const hasCreepKills = Array.isArray(trace.creep_kills);
  const enemyWardKillTimes = hasCreepKills
    ? {
      o: [],
      s: [],
    }
    : null;
  if (enemyWardKillTimes) {
    for (const r of trace.creep_kills) {
      if (!Array.isArray(r) || !Number.isFinite(r[0]) || (r[2] !== 'o' && r[2] !== 's')) continue;
      const killerIdx = heroOfName(trace, r[1]);
      if (killerIdx >= 0 && trace.heroes[killerIdx].team !== team) {
        enemyWardKillTimes[r[2]].push(r[0]);
      }
    }
  }
  const hasEnemyWardKillNear = (kind, deletedAt) => Boolean(
    enemyWardKillTimes
    && Number.isFinite(deletedAt)
    && enemyWardKillTimes[kind]?.some((kt) => Math.abs(kt - deletedAt) <= DEWARD_KILL_MATCH_WINDOW_SEC),
  );
  /**
   * Resolve whether a completed ward `w` was dewarded (`true`), expired naturally (`false`), or unknown (`null`).
   * - `w[6] === 0` (deleted with hp > 0): expired (`false`).
   * - `w[6] === 1` (deleted with hp === 0):
   *   - When `source.ward_deward_verified === true`, the builder already verified all-attacker kills (including summons),
   *     so `1` is a confirmed deward (`true`).
   *   - Otherwise (legacy traces), if lifespan reached natural duration (>=350 s obs / >=410 s sentry), require a
   *     matching enemy hero ward kill in `creep_kills` within ±2.5 s to call it dewarded (`true`), else stay `null`.
   */
  const resolveDewarded = (w) => {
    if (w[1] == null) return { state: undefined, reason: null };
    if (w.length < 7 || (w[6] !== 0 && w[6] !== 1)) return { state: null, reason: 'missing_hp' };
    if (w[6] === 0) return { state: false, reason: null };
    if (builderVerifiedDewards) return { state: true, reason: null };
    const life = lifespanOf(w);
    const expiryMin = w[3] === 'o' ? OBSERVER_EXPIRY_MIN_SEC : SENTRY_EXPIRY_MIN_SEC;
    if (life != null && life >= expiryMin) {
      if (hasCreepKills && hasEnemyWardKillNear(w[3], w[1])) return { state: true, reason: null };
      return { state: null, reason: 'ambiguous_full_lifespan' };
    }
    return { state: true, reason: null };
  };
  const completedMineObs = myObs.filter(({ w }) => w[1] != null);
  const completedMineObsResolved = completedMineObs.map(({ w }) => resolveDewarded(w));
  const dewardMissingHpCount = hasDewardSlot
    ? completedMineObsResolved.filter((r) => r.state === null && r.reason === 'missing_hp').length
    : 0;
  const dewardAmbiguousCount = hasDewardSlot
    ? completedMineObsResolved.filter((r) => r.state === null && r.reason === 'ambiguous_full_lifespan').length
    : 0;
  const dewardUnknownCount = dewardMissingHpCount + dewardAmbiguousCount;
  const dewardedCount = hasDewardInfo && dewardUnknownCount === 0
    ? completedMineObsResolved.filter((r) => r.state === true).length
    : null;
  const expiredCount = hasDewardInfo && dewardUnknownCount === 0
    ? completedMineObsResolved.filter((r) => r.state === false).length
    : null;

  return {
    ...base, read: true,
    observers_placed: myObs.length,
    sentries_placed: placed('s').length,
    my_observers_with_known_lifespan: myObsLifespans.length,
    my_observers_short_lived_under_90s: myObs.length === 0 ? 0 : myObsLifespans.length > 0 ? myObsLifespans.filter((s) => s < SHORT_LIVED_OBSERVER_SEC).length : null,
    my_observer_median_lifespan_s: medianOf(myObsLifespans),
    my_team_observer_median_lifespan_s: medianOf(teamObsLifespans(team)),
    enemy_observer_median_lifespan_s: medianOf(teamObsLifespans(team === 2 ? 3 : 2)),
    dewarded_count: dewardedCount,
    expired_count: expiredCount,
    my_observers_placed_near_objective: unresolvedObjectives > 0 ? null : anchors.length > 0 ? nearObjMatches : null,
    ...(unresolvedObjectives > 0 ? { objectives_with_unknown_location: unresolvedObjectives } : {}),
    placed_by_ten_minutes: stretches,
    // When and where, in order (place: a map region key).
    // Each placement is a record of its own (wards:<hero>:<n>), so a sentence about one can cite it.
    placements: orderedMine.slice(0, PLACEMENTS_LISTED).map(({ w }, n) => {
      const life = lifespanOf(w);
      const nearObj = matchingObjective(w, anchors);
      const dewardState = resolveDewarded(w).state;
      return {
        ref: `wards:${key}:${n + 1}`,
        clock: traceClock(w[0]),
        kind: w[3] === 'o' ? 'observer' : 'sentry',
        place: traceRegion(w[4], w[5]),
        lifespan_s: life,
        ...(w[1] == null ? { still_standing_at_end: true } : {}),
        ...(typeof dewardState === 'boolean' || (hasDewardSlot && dewardState === null) ? { dewarded: dewardState } : {}),
        ...(nearObj ? { near_objective: nearObj } : {}),
      };
    }),
    ...(mine.length > PLACEMENTS_LISTED ? { placements_not_listed: mine.length - PLACEMENTS_LISTED } : {}),
    my_team_by_observers_placed: allies,
    // Wards of the player's side whose placer is not known (two of them used a ward item at once): not counted above.
    my_team_wards_placer_not_known: sameSideUnknown,
    observers_killed: kills ? kills.filter((r) => r[2] === 'o').length : null,
    sentries_killed: kills ? kills.filter((r) => r[2] === 's').length : null,
    ...(kills ? { killed_at: kills.slice(0, 30).map((r) => ({ clock: traceClock(r[0]), kind: r[2] === 'o' ? 'observer' : 'sentry' })) } : {}),
    reference: WARD_REFERENCE,
    rule: `a ward is the hero's when a ward item of theirs was used within ${PLACED_WITHIN} s of it appearing and no other hero of the side used one then; lifespan_s is deletion minus placement time (null if still standing at game end); dewarded_count vs expired_count combine Trace v5 deletion HP with combat-log ward kills and natural duration (${OBSERVER_EXPIRY_MIN_SEC}s+ obs / ${SENTRY_EXPIRY_MIN_SEC}s+ sentry with hp===0 requires a matching combat-log ward kill to be called dewarded and otherwise stays null because Valve also sets hp===0 on natural expiry while creep_kills omits non-hero kills; null on pre-v5 traces or missing data); near_objective records observers placed within ${WARD_PRE_ROSHAN_SEC} s before a Roshan or ${WARD_PRE_PUSH_SEC} s before a tier 2/3/barracks push within ${WARD_OBJECTIVE_RADIUS} units (location and timing only — never who saw whom); the reference is what the corpus showed, not a target`,
    gaps: [
      { topic: 'vision', reason: 'ward_placements_only_not_what_each_side_saw' },
      ...(kills ? [] : [{ topic: 'wards_killed', reason: 'no_creep_kills_in_trace' }]),
      ...(!hasDewardSlot
        ? [{ topic: 'ward_dewarded', reason: 'no_ward_deletion_hp_in_trace' }]
        : [
          ...(dewardMissingHpCount > 0
            ? [{ topic: 'ward_dewarded', reason: 'ward_deletion_hp_missing_for_some_wards', count: dewardMissingHpCount }]
            : []),
          ...(dewardAmbiguousCount > 0
            ? [{ topic: 'ward_dewarded', reason: 'full_lifespan_ward_expiry_or_non_hero_kill_ambiguous', count: dewardAmbiguousCount }]
            : []),
        ]),
      ...(unresolvedObjectives > 0 ? [{ topic: 'ward_objective_proximity', reason: 'objective_location_missing_for_some_objectives', count: unresolvedObjectives }] : []),
    ],
  };
}

export const WARD_TOOL = {
  name: 'ward_report',
  description: "The wards a hero placed (use the player; most useful for a support): observers and sentries by count, by ten-minute stretch and when and where each went; where the hero stands on their team by observers placed; the other side's wards they killed; and what the corpus showed for the two most-warding heroes of a team (a reference, not a target). Never what anyone could see.",
  input_schema: { type: 'object', properties: { hero: { type: 'string', description: 'Hero key as in match_overview, e.g. "disruptor". Use the player.' } }, required: ['hero'], additionalProperties: false },
  run: wardReport,
};
