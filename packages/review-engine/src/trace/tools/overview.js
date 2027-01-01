/**
 * Whole-match overview tool (`match_overview`): line-ups, fights, turning fight,
 * lanes-lost indicator, and objective buildings from the replay trace.
 */
import { realDeaths, resurrections } from '../state.js';
import { goldSample } from '../fightGold.js';
import { clock, heroOfName, nameOf, stateAt, unit } from '../query.js';
import { TURN_RULE, turnOf } from '../turningFight.js';
import { LANES_END, LANES_RULE, lostFromTheLanes } from '../lanesLost.js';
import {
  TEAM, FIGHT_GAP, gapsFor, viewer, sideOf, buildingTeam, fights, goldLead, GOLD_LEAD_SOURCE,
} from './shared.js';

export function matchOverview(trace, _args = {}, ctx = {}) {
  // Real deaths only (in-place Reincarnation / Aegis revivals are not hero deaths on the scoreboard or in fights).
  // The log names the unit that landed the last hit (a summon, a creep), which is not the scoreboard's kill credit.
  const died = trace.heroes.map(() => 0); const diedEarly = trace.heroes.map(() => 0);
  for (const d of realDeaths(trace)) { const v = heroOfName(trace, d[1]); if (v >= 0) { died[v] += 1; if (d[0] < LANES_END) diedEarly[v] += 1; } }
  const seat = viewer(trace, ctx);
  const view = seat && (seat.team === 2 || seat.team === 3) ? seat : null;
  const gold = goldLead(trace, ctx);
  const adv = gold?.lead ?? null;
  const advAt = (t) => { const m = Math.max(0, Math.floor(t / 60)); return adv && Number.isFinite(adv[m]) ? adv[m] : null; };
  const mine = (radiantAdv) => (radiantAdv == null || !view ? null : view.team === 2 ? radiantAdv : -radiantAdv);
  const end = trace.buildings.find((b) => /_fort$/.test(trace.names[b[1]]));
  // Who lost is whose Ancient fell — never who landed the last hit on it: that row often names no side (7 of
  // 32 parsed games), and read that way both teams were told they lost. 0: no Ancient fell in this trace.
  const loser = end ? buildingTeam(trace.names[end[1]]) : 0;
  const tally = { my_team_lost_fewer: 0, enemy_lost_fewer: 0, even: 0 };
  const allFights = fights(trace);
  const allRes = resurrections(trace);
  const fightRows = allFights.map((f, fi) => {
    const lost = { 2: 0, 3: 0 };
    for (const d of f.deaths) { const v = heroOfName(trace, d[1]); if (v >= 0) lost[trace.heroes[v].team] += 1; }
    const revivals = allRes.filter((r) => {
      if (r.t < f.from - FIGHT_GAP || r.t > f.to + FIGHT_GAP) return false;
      const distTo = (x) => (r.t < x.from ? x.from - r.t : r.t > x.to ? r.t - x.to : 0);
      const here = distTo(f);
      return allFights.every((o, oi) => oi === fi || distTo(o) > here || (distTo(o) === here && oi > fi));
    }).map((r) => ({ clock: clock(r.t), hero: nameOf(trace, r.victim), ...(view ? sideOf(view, trace, r.heroIndex) : { team: r.heroIndex >= 0 ? TEAM[trace.heroes[r.heroIndex].team] : null }), by: r.by }));
    const base = { ref: `fight:${fi + 1}`, from: f.from, to: f.to, clock: `${clock(f.from)}–${clock(f.to)}` };
    if (!view) {
      return {
        ...base, deaths: { radiant: lost[2], dire: lost[3] },
        fewer_deaths: lost[2] === lost[3] ? 'even' : lost[2] < lost[3] ? 'radiant' : 'dire',
        victims: f.deaths.map((d) => nameOf(trace, d[1])),
        ...(revivals.length ? { resurrections: revivals } : {}),
        ...(adv ? { radiant_gold_adv_before: advAt(f.from), radiant_gold_adv_2min_after: advAt(f.to + 120) } : {}),
      };
    }
    const my = lost[view.team]; const their = lost[view.team === 2 ? 3 : 2];
    // This overview groups deaths. Its "before" point is at the first
    // death, which may be in a different minute from the first contact.
    const before = mine(advAt(f.from)), after = mine(advAt(f.to + 120));
    const fewer = my === their ? 'even' : my < their ? 'my_team' : 'enemy';
    tally[fewer === 'even' ? 'even' : fewer === 'my_team' ? 'my_team_lost_fewer' : 'enemy_lost_fewer'] += 1;
    return {
      ...base, my_team_deaths: my, enemy_deaths: their, lost_fewer_heroes: fewer,
      victims: f.deaths.map((d) => ({ hero: nameOf(trace, d[1]), ...sideOf(view, trace, heroOfName(trace, d[1])) })),
      ...(revivals.length ? { resurrections: revivals } : {}),
      ...(adv ? {
        my_team_gold_lead_before: before, gold_sample: goldSample(before, gold?.source, f.from),
        my_team_gold_lead_2min_after: after, gold_sample_after: goldSample(after, gold?.source, f.to + 120),
      } : {}),
    };
  });
  // The fight the game turned on, against the viewer's team: said only with a gold lead to read it from.
  const viewedFights = view ? /** @type {any[]} */ (fightRows) : [];
  const turn = view && adv ? turnOf(viewedFights, { end: end ? end[0] : null }) : null;
  // A lost fight that could be the turn has no gold lead around it, and the game did not end on a fight: not known.
  const turnNotKnown = Boolean(view && loser === view.team && turn && !turn.fight && turn.undecided.length);
  // Was a lost game lost from the lanes? From the viewer's side, and only off a lead that is gold earned.
  const lanes = view && loser === view.team ? lostFromTheLanes(adv ? adv.map((v) => mine(v)) : null, { source: gold?.source, end: end ? end[0] : null }) : null;
  return {
    ref: 'overview', ref_scope: 'summary',
    match_id: trace.match_id,
    duration: end ? { t: end[0], clock: clock(end[0]) } : null,
    ...(view ? { told_from: { hero: view.key, note: 'my_team is this hero\'s team; a negative gold lead means my_team was behind' }, result: loser ? (loser === view.team ? 'my_team_lost' : 'my_team_won') : null } : { winner: loser ? TEAM[loser === 2 ? 3 : 2] : null }),
    heroes: trace.heroes.map((h, i) => ({ hero: h.key, ...(view ? sideOf(view, trace, i) : { team: TEAM[h.team] }), deaths: died[i], deaths_before_10: diedEarly[i], final_level: stateAt(trace, i, trace.t0 + trace.n - 1)?.level ?? null })),
    ...(view ? { fights_total: fightRows.length, fights_tally: tally } : {}),
    // What the gold leads below were read from: gold earned (the match record's, or summed from the replay's combat
    // log), or the replay's net worth graph — items and gold held, which a death or a buyback moves.
    ...(gold ? { gold_lead_source: GOLD_LEAD_SOURCE[gold.source] } : {}),
    // The fight the game turned on, for a game my_team lost. null: not known — no gold lead at all, or none around a
    // lost fight that could be it (see gaps). { none: true }: every such fight has its gold, and none cost my_team
    // that much of its lead. Absent for a game my_team
    // won or one with no Ancient down: the fight a winner's lead fell most in is not where the game turned.
    ...(view && loser === view.team ? { turning_fight: !turn || turnNotKnown ? null : turn.fight ? { ref: turn.fight.ref, from: turn.fight.from, to: turn.fight.to, clock: turn.fight.clock, my_team_deaths: turn.fight.my_team_deaths, enemy_deaths: turn.fight.enemy_deaths, my_team_gold_lead_before: turn.fight.my_team_gold_lead_before, my_team_gold_lead_2min_after: turn.fight.my_team_gold_lead_2min_after, ...(turn.by === 'game_ended_after_it' ? { game_ended_within_two_minutes: true } : {}), rule: TURN_RULE } : { none: true } } : {}),
    // For a game my_team lost: was it lost from the lanes (lanesLost.js)? null: not known (see gaps) — never "no".
    ...(lanes ? { lanes: 'unknown' in lanes ? null : { ...lanes, rule: LANES_RULE } } : {}),
    fights: fightRows,
    buildings: trace.buildings.map((b) => {
      const owner = buildingTeam(trace.names[b[1]]);
      return {
        ref: `building:${unit(trace.names[b[1]])}`, t: b[0], clock: clock(b[0]), building: unit(trace.names[b[1]]),
        ...(view ? { lost_by: owner ? (owner === view.team ? 'my_team' : 'enemy') : null } : { taken_by: TEAM[b[2]] ?? null }),
        row: b[3],
      };
    }),
    gaps: [...gapsFor(trace, ['roshan', 'vision']), ...(adv ? [] : [{ topic: 'gold_advantage', reason: 'not_in_trace' }]), ...(turnNotKnown ? [{ topic: 'turning_fight', reason: 'no_gold_lead_around_a_lost_fight_that_could_be_it' }] : []), ...(lanes && 'unknown' in lanes && lanes.unknown !== 'no_gold_lead' ? [{ topic: 'lanes', reason: lanes.unknown }] : [])],
  };
}
