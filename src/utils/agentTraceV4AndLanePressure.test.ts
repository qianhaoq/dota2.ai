import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import {
  WAVE_LOOKBACK_SEC,
  laneCorridorOf,
  laneProgressForTeam,
  observedWaveFrontAt,
  observedWaveFrontsAt,
} from '../../packages/review-engine/src/trace/lanePressure.js';
import { skillBuild } from '../../lib/agent/skillBuild.js';
import { fightReport } from '../../lib/agent/fightReport.js';
import { decisionPoints } from '../../lib/agent/decisionPoints.js';
import { siegeReport } from '../../lib/agent/siegeReport.js';
import { verifyReview } from '../../lib/agent/deepReview.js';
import { reviewToolkit } from '../../lib/agent/review/toolkit.js';

const oldTrace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());

const heroState = (t: number, hero: string, team: number, slot: number, extra: any = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: slot,
  x: 0,
  y: 0,
  hp: 900,
  max_hp: 1000,
  mana: 400,
  level: 10,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

function buildV4Trace() {
  const b = createTraceBuilder();
  for (let t = 0; t <= 1200; t += 1) {
    if (t > 5 && t < 590 && t % 30 !== 0) continue;
    if (t > 640 && t < 880 && t % 30 !== 0) continue;
    if (t > 970 && t < 1195 && t % 30 !== 0) continue;
    // Axe (Radiant, team 2): levels Berserker's Call + learns level-10 talent at 600s, level-15 talent at 900s.
    // At 890s Axe kills a Dire lane creep in top lane enemy half (-2000, 6000 -> x+y = +4000 -> ~68%).
    const axeAbilities: any[] = [
      { name: 'axe_berserkers_call', level: t >= 0 ? 4 : 0, cooldown: 0, mana_cost: 90 },
      { name: 'special_bonus_unique_axe_7', level: t >= 600 ? 1 : 0, cooldown: 0, mana_cost: 0 },
      { name: 'special_bonus_unique_axe_8', level: t >= 900 ? 1 : 0, cooldown: 0, mana_cost: 0 },
    ];
    b.addState(heroState(t, 'axe', 2, 0, {
      x: t >= 885 && t <= 895 ? -2000 : t >= 905 && t <= 960 ? 2000 : -6000,
      y: t >= 885 && t <= 895 ? 6000 : t >= 905 && t <= 960 ? 2000 : -5500,
      level: t >= 900 ? 15 : t >= 600 ? 10 : 5,
      abilities: axeAbilities,
    }));
    // Lion (Radiant, team 2): kills a bot lane creep in Radiant half (2000, -6000 -> x+y = -4000 -> ~32%) at 892s.
    b.addState(heroState(t, 'lion', 2, 1, {
      x: t >= 885 && t <= 898 ? 2000 : 2100,
      y: t >= 885 && t <= 898 ? -6000 : 2100,
      level: 8,
      abilities: [{ name: 'lion_impale', level: 4, cooldown: 0, mana_cost: 100 }],
    }));
    // Lina & Zeus (Dire, team 3): both die in a 2-death fight at 910-912s near (2000, 2000).
    b.addState(heroState(t, 'lina', 3, 5, {
      x: 2050,
      y: 2050,
      level: 10,
      life_state: t >= 910 && t < 950 ? 2 : 0,
      abilities: [{ name: 'lina_dragon_slave', level: 4, cooldown: 0, mana_cost: 100 }],
    }));
    b.addState(heroState(t, 'zuus', 3, 6, {
      x: 2100,
      y: 2050,
      level: 10,
      life_state: t >= 912 && t < 952 ? 2 : 0,
      abilities: [{ name: 'zuus_arc_lightning', level: 4, cooldown: 0, mana_cost: 80 }],
    }));
    b.addState(heroState(t, 'crystal_maiden', 3, 7, {
      x: 2150,
      y: 2050,
      level: 9,
      life_state: t >= 914 && t < 954 ? 2 : 0,
      abilities: [{ name: 'crystal_maiden_crystal_nova', level: 4, cooldown: 0, mana_cost: 120 }],
    }));
  }

  // Top lane creep kill by real non-illusion Axe basic attack at 890s (enemy half for Radiant).
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 890, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 90, networth: 6500 }, 1);
  // Bot lane creep kill by real non-illusion Lion basic attack at 892s (Radiant half).
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 892, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_creep_badguys_ranged', target_hero: false, target_team: 3, last_hits: 15, networth: 2400 }, 2);
  // Fight at 908-914s (Axe kills Lina, Zeus, Crystal Maiden -> 3-death fight) + tower push at 920-922s.
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 908, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 450 }, 3);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 910, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 4);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 912, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 5);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 914, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 6);
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 920, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_badguys_tower2_mid', target_hero: false, value: 120 }, 7);
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 921, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_badguys_tower2_mid', target_hero: false, value: 120 }, 8);
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 922, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_badguys_tower2_mid', target_hero: false, value: 120 }, 9);

  return b.finish({ match_id: 999006 });
}

describe('PR-06: Trace v4 talents', () => {
  it('captures special_bonus* first-learned timestamps in trace.talents and surfaces them in skill_build', () => {
    const tr = buildV4Trace();
    expect(Array.isArray(tr.talents)).toBe(true);
    expect(tr.talents[0]).toEqual([
      [600, 'special_bonus_unique_axe_7'],
      [900, 'special_bonus_unique_axe_8'],
    ]);
    expect(tr.talents[1]).toEqual([]); // Lion learned 0 talents (v4 trace -> known empty, not unknown)

    const axeSb: any = skillBuild(tr, { hero: 'axe' }, { lang: 'en' });
    expect(axeSb.talents).toHaveLength(2);
    expect(axeSb.talents[0]).toMatchObject({ ability: 'special_bonus_unique_axe_7', clock: '10:00', hero_level: 10 });
    expect(axeSb.talents[1]).toMatchObject({ ability: 'special_bonus_unique_axe_8', clock: '15:00', hero_level: 15 });
    expect(axeSb.gaps.some((g: any) => g.topic === 'talents')).toBe(false);

    const lionSb: any = skillBuild(tr, { hero: 'lion' }, { lang: 'en' });
    expect(lionSb.talents).toEqual([]);
    expect(lionSb.gaps.some((g: any) => g.topic === 'talents')).toBe(false);
  });

  it('keeps talents null with explicit gap on pre-v4 traces (unknown is not false) and when hero ability states are blanked', () => {
    const oldSb: any = skillBuild(oldTrace, { hero: 'beastmaster' });
    expect(oldSb.talents).toBeNull();
    expect(oldSb.gaps).toContainEqual({ topic: 'talents', reason: 'not_in_trace_or_match_data' });

    const tr = buildV4Trace();
    const blankLion = { ...tr, abilities: tr.abilities.map((a: any, i: number) => (i === 1 ? {} : a)) };
    const blankSb: any = skillBuild(blankLion, { hero: 'lion' });
    expect(blankSb.talents).toBeNull();
    expect(blankSb.gaps).toContainEqual({ topic: 'talents', reason: 'not_in_trace_or_match_data' });
  });
});

describe('PR-06: observed wave front proxy (lanePressure)', () => {
  it('classifies lane corridors vs jungle and projects progress symmetrically for Radiant and Dire', () => {
    expect(laneCorridorOf(-6000, 2000)).toBe('top');
    expect(laneCorridorOf(0, 0)).toBe('mid');
    expect(laneCorridorOf(2000, -6000)).toBe('bot');
    expect(laneCorridorOf(-2000, 2000)).toBeNull(); // top jungle -> never treated as a lane wave
    expect(laneProgressForTeam(0, 0, 2)).toBe(50);
    expect(laneProgressForTeam(0, 0, 3)).toBe(50);
    expect(laneProgressForTeam(-2000, 6000, 2)).toBeGreaterThan(60); // Dire half for Radiant
    expect(laneProgressForTeam(-2000, 6000, 3)).toBeLessThan(40);    // own half for Dire
  });

  it('reports observed top/bot waves, leaves unobserved mid null, and wires into fight_report, decision_points, and siege_report', () => {
    const tr = buildV4Trace();
    const fronts: any = observedWaveFrontsAt(tr, 910, { team: 2 });
    expect(fronts.top).toMatchObject({ observed: true, half: 'enemy_half', clock: '14:50', seconds_ago: 20, by_side: 'my_team' });
    expect(fronts.bot).toMatchObject({ observed: true, half: 'my_team_half', clock: '14:52', seconds_ago: 18, by_side: 'my_team' });
    expect(fronts.mid).toBeNull(); // no mid lane creep kill within 45s -> unknown (null)

    // From Dire's perspective (team 3), top is my_team_half and bot is enemy_half.
    const direTop: any = observedWaveFrontAt(tr, 'top', 910, { team: 3 });
    expect(direTop).toMatchObject({ observed: true, half: 'my_team_half', by_side: 'enemy' });

    // Wired into fight_report, decision_points, and siege_report.
    const fr: any = fightReport(tr, { hero: 'axe' });
    expect(fr.fights[0].observed_wave_fronts.top).toMatchObject({ observed: true, half: 'enemy_half' });
    expect(fr.fights[0].observed_wave_fronts.mid).toBeNull();

    const dp: any = decisionPoints(tr, { hero: 'axe' });
    const fightDecision = dp.points.find((p: any) => p.kind === 'after_a_won_fight');
    expect(fightDecision.observed_wave_fronts_at_fight_end.top).toMatchObject({ observed: true, half: 'enemy_half' });

    const sr: any = siegeReport(tr, { hero: 'axe' });
    expect(sr.pushes[0].observed_wave_fronts_at_start.top).toMatchObject({ observed: true, half: 'enemy_half' });

    // Passes verifyReview when citing child fight ref.
    const kit = reviewToolkit({ trace: tr, hero: 'axe', lang: 'zh' })!;
    const toolRes = kit.runTool('fight_report', { hero: 'axe' });
    const check = verifyReview({
      verdict: '15:08 团战前上路兵线已推进到敌方半场。',
      findings: [{
        title: '团战兵线节奏',
        claim: '14:50 上路清线后 15:08 开团。',
        fix: '继续保持先推边线再开团的节奏。',
        evidence: [{ refs: ['fights:axe:1'], fact: '14:50 上路观测到己方清线。' }],
      }],
    }, [toolRes]);
    expect(check.problems.filter((p: any) => !p.soft)).toEqual([]);
  });

  it('returns null when lane_kills is absent (pre-v4), outside lookback window, or invalidated by a newer unplaced local kill', () => {
    expect(observedWaveFrontsAt(oldTrace, 900, { team: 2 })).toBeNull();

    const tr = buildV4Trace();
    // Pre-v4 trace with creep_kills but no lane_kills -> returns null (never assumes locality).
    const preV4: any = structuredClone(tr);
    delete preV4.lane_kills;
    expect(observedWaveFrontsAt(preV4, 910, { team: 2 })).toBeNull();

    // Past WAVE_LOOKBACK_SEC (45s): 892 + 50 = 942 -> all lanes null (never guesses).
    const stale: any = observedWaveFrontsAt(tr, 892 + WAVE_LOOKBACK_SEC + 5, { team: 2 });
    expect(stale).toEqual({ top: null, mid: null, bot: null });

    // Blank Axe's position at 895s and add a local lane-creep kill by Axe at 895s:
    // because 895s > 890s (top) and 895s > 892s (bot), both earlier lane fronts are invalidated to null!
    const trMissing: any = structuredClone(tr);
    const axeNpc = trMissing.names.indexOf('npc_dota_hero_axe');
    trMissing.lane_kills.push([895, axeNpc]);
    for (let s = 893; s <= 897; s += 1) {
      trMissing.states[0].x[s - trMissing.t0] = null;
      trMissing.states[0].y[s - trMissing.t0] = null;
    }
    expect(observedWaveFrontsAt(trMissing, 910, { team: 2 })).toEqual({ top: null, mid: null, bot: null });
  });

  it('excludes illusion kills, unknown attacker_illusion, and spell kills without explicit coordinates (never fabricates owner lane)', () => {
    const b = createTraceBuilder();
    for (let t = 880; t <= 920; t += 1) {
      // Real Axe stands in top lane enemy half (-2000, 6000) the whole time.
      b.addState(heroState(t, 'axe', 2, 0, { x: -2000, y: 6000, level: 12 }));
      b.addState(heroState(t, 'lina', 3, 5, { x: 2000, y: 2000, level: 12 }));
    }
    // 1) Illusion lane-creep kill (attacker_illusion: true) without coordinates -> MUST NOT fabricate top wave!
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 890, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 50, networth: 4000 }, 1);
    // 2) Unknown attacker_illusion (omitted) -> MUST NOT fabricate top wave!
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 892, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 51, networth: 4040 }, 2);
    // 3) Spell/global kill without coordinates (e.g. inflictor set) -> MUST NOT fabricate top wave!
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 894, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'invoker_sun_strike', attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 52, networth: 4080 }, 3);
    const trNoLoc = b.finish({ match_id: 999007 });
    // All three still count in creep_kills for farm/LH, but none are admitted to lane_kills.
    expect(trNoLoc.creep_kills).toHaveLength(3);
    expect(trNoLoc.lane_kills).toEqual([]);
    expect(observedWaveFrontsAt(trNoLoc, 900, { team: 2 })).toEqual({ top: null, mid: null, bot: null });

    // 4) Explicit non-zero combat-log coordinates locate the wave at the actual creep position (bot lane), NOT the owner's top lane!
    const b2 = createTraceBuilder();
    for (let t = 880; t <= 920; t += 1) {
      b2.addState(heroState(t, 'axe', 2, 0, { x: -2000, y: 6000, level: 12 }));
      b2.addState(heroState(t, 'lina', 3, 5, { x: 2000, y: 2000, level: 12 }));
    }
    b2.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 895, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, location_x: 2000, location_y: -6000 }, 1);
    const trWithLoc = b2.finish({ match_id: 999008 });
    const fronts: any = observedWaveFrontsAt(trWithLoc, 900, { team: 2 });
    expect(fronts.top).toBeNull();
    expect(fronts.bot).toMatchObject({ observed: true, half: 'my_team_half', clock: '14:55', seconds_ago: 5 });
  });
});
