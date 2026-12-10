import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import { macroReport, estimatedBuybackCost } from '../../lib/agent/macroReport.js';
import { buildMatchBrief } from '../../lib/agent/matchBrief.js';
import { wardReport } from '../../lib/agent/wardReport.js';
import { resolveRef } from '../../lib/agent/evidence.js';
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
  hp: 800,
  max_hp: 1000,
  mana: 300,
  level: 12,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

function buildSyntheticTrace() {
  const b = createTraceBuilder();
  for (let t = 0; t <= 2000; t += 1) {
    // Keep trace light by sampling key seconds around events + start/end.
    if (t > 2 && t < 580 && t % 60 !== 0) continue;
    if (t > 660 && t < 1180 && t % 60 !== 0) continue;
    if (t > 1260 && t < 1800 && t % 60 !== 0) continue;
    if (t > 1920 && t < 1998 && t % 60 !== 0) continue;
    b.addState(heroState(t, 'axe', 2, 0, {
      x: t >= 1200 && t <= 1220 ? -3100 : 100,
      y: t >= 1200 && t <= 1220 ? 2254 : 100,
      life_state: t >= 1840 && t < 1850 ? 2 : 0,
    }));
    b.addState(heroState(t, 'lion', 2, 1, { x: 150, y: 150 }));
    b.addState(heroState(t, 'lina', 3, 5, {
      x: 300,
      y: 300,
      life_state: t >= 625 && t < 645 ? 2 : 0,
    }));
  }

  // Net worth graph (per-minute, scaled by 10 in metadata: 60 -> 600g at 0:00, 1500 -> 15000g at 30:00).
  const nwArr = Array.from({ length: 34 }, (_, m) => 60 + m * 45);
  b.addMetadata({
    players: [
      { hero_key: 'npc_dota_hero_axe', graph_net_worth: nwArr },
      { hero_key: 'npc_dota_hero_lion', graph_net_worth: nwArr },
      { hero_key: 'npc_dota_hero_lina', graph_net_worth: nwArr },
    ],
  });

  // Team smoke by Lion + Axe at 600s, breaks at 620s, Lina dies at 625s (within 20s!).
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 600, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_lion', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 600.5, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 2);
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 620, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_lion', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 3);
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 621, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 4);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 625, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false }, 5);

  // Power rune (double damage) activated by Axe at 610s -> 655s.
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 610, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_rune_doubledamage' }, 6);
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 655, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_rune_doubledamage' }, 7);

  // Roshan kill at 1210s by Axe at Radiant pit (-3100, 2254).
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1210, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_roshan', target_hero: false }, 8);

  // Lion places 3 observers:
  // 1) short-lived (60s) at 590s -> 650s
  // 2) pre-Roshan observer near pit (-2900, 2200) at 1185s -> 1545s (360s)
  // 3) late observer at 1810s still standing at game end (to = null)
  b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 590, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, inflictor: 'item_ward_observer' }, 9);
  b.addWard({ entity_id: 'w1', event: 'created', kind: 'observer', team: 2, t: 590, x: 0, y: 0 });
  b.addWard({ entity_id: 'w1', event: 'deleted', kind: 'observer', team: 2, t: 650, x: 0, y: 0 });
  b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 1185, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, inflictor: 'item_ward_observer' }, 10);
  b.addWard({ entity_id: 'w2', event: 'created', kind: 'observer', team: 2, t: 1185, x: -2900, y: 2200 });
  b.addWard({ entity_id: 'w2', event: 'deleted', kind: 'observer', team: 2, t: 1545, x: -2900, y: 2200 });
  b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 1810, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, inflictor: 'item_ward_observer' }, 11);
  b.addWard({ entity_id: 'w3', event: 'created', kind: 'observer', team: 2, t: 1810, x: 500, y: 500 });

  // Late death (1840s) + buyback (1850s) + dieback within 60s (1895s) for Axe (slot 0).
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1840, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false }, 12);
  b.addEvent({ type: 'DOTA_COMBATLOG_BUYBACK', t: 1850, value: 0 }, 13);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1895, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false }, 14);

  return b.finish({ match_id: 999 });
}

describe('PR-05: macro_report', () => {
  it('aggregates team smokes, power runes, buybacks, diebacks, and late-game buyback cost estimates', () => {
    const tr = buildSyntheticTrace();
    const r: any = macroReport(tr, { hero: 'axe' });
    expect(r.ref).toBe('macro:axe');
    expect(r.ref_scope).toBe('summary');
    expect(r.my_team_smokes_total).toBe(1);
    expect(r.enemy_smokes_total).toBe(0);
    expect(r.my_team_smokes_with_enemy_death_within_20s).toBe(1);
    expect(r.smokes).toHaveLength(1);
    expect(r.smokes[0]).toMatchObject({
      ref: 'macro:axe:smoke:1',
      clock: '10:00',
      side: 'my_team',
      used_by: 'lion',
      heroes_count: 2,
      i_was_smoked: true,
      duration_s: 20,
      outcome_within_20s_of_break: { my_team_deaths: 0, enemy_deaths: 1, first_death_side: 'enemy', smoke_side_got_kill: true },
    });

    expect(r.my_team_power_runes_total).toBe(1);
    expect(r.my_power_runes_total).toBe(1);
    expect(r.power_runes_by_kind).toEqual({ doubledamage: { my_team: 1, enemy: 0 } });
    expect(r.gaps.map((g: any) => g.topic)).toEqual(expect.arrayContaining(['runes_unlogged', 'liquid_gold']));

    expect(r.my_team_buybacks_total).toBe(1);
    expect(r.my_buybacks_total).toBe(1);
    expect(r.diebacks_within_60s_total).toBe(1);
    expect(r.buybacks[0]).toMatchObject({
      ref: 'macro:axe:bb:1',
      clock: '30:50',
      hero: 'axe',
      side: 'my_team',
      died_within_60s_after_buyback: true,
      died_during_480s_cooldown: true,
    });
    // Minute 30 net worth = (60 + 30*45) * 10 = 14100 -> 200 + floor(14100 / 13) = 1284
    expect(r.buybacks[0].net_worth_at_minute).toBe(14100);
    expect(r.buybacks[0].estimated_buyback_cost).toBe(estimatedBuybackCost(14100));
    expect(r.my_late_deaths_after_30_00).toHaveLength(2);
    expect(r.my_late_deaths_after_30_00[0]).toMatchObject({ ref: 'macro:axe:ld:1', clock: '30:40', bought_back: '30:50', on_buyback_cooldown: false });
    expect(r.my_late_deaths_after_30_00[1]).toMatchObject({ ref: 'macro:axe:ld:2', clock: '31:35', bought_back: false, on_buyback_cooldown: true });
    expect(r.runes[0]).toMatchObject({ ref: 'macro:axe:rune:1', clock: '10:10', kind: 'doubledamage' });

    // Resolves via evidence.js (summary + all 4 child ref types) and passes verifyReview cleanly.
    expect(resolveRef(tr, 'macro:axe', { hero: 'axe', lang: 'zh' })?.record).toMatchObject({ my_team_smokes_total: 1, my_team_buybacks_total: 1 });
    expect(resolveRef(tr, 'macro:axe:smoke:1', { hero: 'axe', lang: 'zh' })?.record).toMatchObject({ clock: '10:00', heroes_count: 2 });
    expect(resolveRef(tr, 'macro:axe:bb:1', { hero: 'axe', lang: 'zh' })?.record).toMatchObject({ clock: '30:50', died_within_60s_after_buyback: true });
    expect(resolveRef(tr, 'macro:axe:rune:1', { hero: 'axe', lang: 'zh' })?.record).toMatchObject({ clock: '10:10', kind: 'doubledamage' });
    expect(resolveRef(tr, 'macro:axe:ld:1', { hero: 'axe', lang: 'zh' })?.record).toMatchObject({ clock: '30:40', bought_back: '30:50' });
    const kit = reviewToolkit({ trace: tr, hero: 'axe', lang: 'zh' })!;
    const toolRes = kit.runTool('macro_report', { hero: 'axe' });
    const check = verifyReview({
      verdict: '10:00 我方开雾击杀敌方。',
      findings: [{
        title: '买活阵亡',
        claim: '30:50 买活后 60 秒内再次阵亡。',
        fix: '注意买活后站位。',
        evidence: [
          { refs: ['macro:axe:bb:1'], fact: '30:50 买活，买活后 60 秒内阵亡。' },
          { refs: ['macro:axe:rune:1'], fact: '10:10 激活双倍伤害神符。' },
          { refs: ['macro:axe:ld:1'], fact: '30:40 阵亡后于 30:50 买活。' },
        ],
      }],
    }, [toolRes]);
    expect(check.problems.filter((p: any) => !p.soft)).toEqual([]);
  });

  it('keeps aggregate outcome totals null when any smoke or buyback outcome window is incomplete/unknown', () => {
    const tr: any = buildSyntheticTrace();
    const end = tr.t0 + tr.n - 1;
    // Add an open-ended smoke (to = null) and a buyback 5 s before trace end.
    const axeNpc = tr.names.indexOf('npc_dota_hero_axe');
    tr.smokes = [...tr.smokes, [end - 10, axeNpc, axeNpc, null]];
    tr.buybacks = [...tr.buybacks, [end - 5, 0]];
    const r: any = macroReport(tr, { hero: 'axe' });
    expect(r.my_team_smokes_total).toBe(2);
    expect(r.my_team_smokes_outcome_unknown).toBe(1);
    expect(r.my_team_smokes_with_enemy_death_within_20s).toBeNull();
    expect(r.my_team_buybacks_total).toBe(2);
    expect(r.buybacks_60s_outcome_unknown).toBe(1);
    expect(r.diebacks_within_60s_total).toBeNull();
  });

  it('associates delayed ally smoke recipients (>3s later) with the same originating smoke cast', () => {
    const tr: any = buildSyntheticTrace();
    const lionNpc = tr.names.indexOf('npc_dota_hero_lion');
    // Add a third ally hero? Instead use Lion (600->625) + delayed Axe (610->625) from the same Lion cast.
    const axeNpc = tr.names.indexOf('npc_dota_hero_axe');
    tr.smokes = [
      [600, lionNpc, lionNpc, 625],
      [610, axeNpc, lionNpc, 625],
    ];
    const r: any = macroReport(tr, { hero: 'axe' });
    expect(r.my_team_smokes_total).toBe(1);
    expect(r.smokes).toHaveLength(1);
    expect(r.smokes[0].heroes).toEqual(['lion', 'axe']);
    expect(r.smokes[0].used_by).toBe('lion');
  });

  it('keeps unknown fields null with explicit gaps on older traces without smokes/runes/buybacks/net_worth', () => {
    const r: any = macroReport(oldTrace, { hero: 'beastmaster' });
    expect(r.smokes).toBeNull();
    expect(r.my_team_smokes_total).toBeNull();
    expect(r.runes).toBeNull();
    expect(r.my_team_power_runes_total).toBeNull();
    expect(r.buybacks).toBeNull();
    expect(r.my_team_buybacks_total).toBeNull();
    expect(r.my_late_deaths_after_30_00).toBeNull();
    expect(r.gaps.map((g: any) => g.topic)).toEqual(expect.arrayContaining(['smokes', 'runes', 'buybacks', 'liquid_gold']));
  });

  it('#711: reports late-death respawn, 5s alive counts, objective buildings (excluding fillers), and overlapping/post-respawn enemy Roshan', () => {
    const b = createTraceBuilder();
    // Scenario modeled on 9130456250:
    // - Hero razor (Dire, team 3, slot 9) dies at 2902.6 (48:22) where alive[2902] === 1 and drops to 0 at 2903,
    //   respawning at 3003 (50:03, 100s dead). Ally sven (team 3) also dead at 2908; only enemy silencer (team 2) alive at 2908.
    // - Dire loses mid range rax at 2918.8 (48:38, while_dead: true), a filler at 2929.5 (excluded!), and top T2 at 3006.9 (50:06, +3s after respawn).
    // - Radiant starts Roshan at 3034 (50:34, +31s after respawn) and kills Roshan at 3056 (50:56).
    // - Second death at 3175.0 (52:55), bought back at 3176.2 (52:56), alive at 3177 (52:57); later Dire T3 falls at 3194 (must NOT appear on bought-back death).
    // - Third death at 3320.0 (55:20), dead through trace end (3359, dead_at_game_end: true); Dire Ancient falls at 3350 (while_dead: true).
    // Add minute-0 anchor states so trace.t0 === 0 and per-minute netWorthGraph aligns with game time.
    for (const [hero, team, slot] of [['razor', 3, 9], ['sven', 3, 5], ['silencer', 2, 0], ['monkey_king', 2, 1]] as const) {
      b.addState(heroState(0, hero, team, slot, { reliable_gold: 417, unreliable_gold: 2633 }));
    }
    for (let t = 2890; t <= 3359; t += 1) {
      const razorDead = (t >= 2903 && t < 3003) || (t >= 3175 && t < 3177) || t >= 3320;
      const svenDead = t >= 2900 && t < 2960;
      const silencerDead = false;
      const mkDead = t >= 2902 && t < 2940;
      b.addState(heroState(t, 'razor', 3, 9, {
        life_state: razorDead ? 2 : 0,
        reliable_gold: 417,
        unreliable_gold: 2633,
      }));
      b.addState(heroState(t, 'sven', 3, 5, { life_state: svenDead ? 2 : 0 }));
      b.addState(heroState(t, 'silencer', 2, 0, { life_state: silencerDead ? 2 : 0 }));
      b.addState(heroState(t, 'monkey_king', 2, 1, { life_state: mkDead ? 2 : 0 }));
    }
    const nwArr = Array.from({ length: 56 }, (_, m) => 60 + m * 53);
    b.addMetadata({
      players: [
        { hero_key: 'npc_dota_hero_silencer', graph_net_worth: nwArr },
        { hero_key: 'npc_dota_hero_monkey_king', graph_net_worth: nwArr },
        { hero_key: 'npc_dota_hero_sven', graph_net_worth: nwArr },
        { hero_key: 'npc_dota_hero_razor', graph_net_worth: nwArr },
      ],
    });
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 2902.6, attacker: 'npc_dota_hero_silencer', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_razor', target_hero: true, target_illusion: false }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 2918.8, attacker_team: 2, target: 'npc_dota_badguys_range_rax_mid' }, 2);
    b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 2929.5, attacker_team: 2, target: 'npc_dota_badguys_fillers' }, 3);
    b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 3006.9, attacker_team: 2, target: 'npc_dota_badguys_tower2_top' }, 4);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 3034, attacker: 'npc_dota_hero_monkey_king', attacker_hero: true, target: 'npc_dota_roshan', value: 400 }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 3042, attacker: 'npc_dota_hero_monkey_king', attacker_hero: true, target: 'npc_dota_roshan', value: 400 }, 6);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 3050, attacker: 'npc_dota_hero_monkey_king', attacker_hero: true, target: 'npc_dota_roshan', value: 400 }, 7);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 3056, attacker: 'npc_dota_hero_monkey_king', attacker_hero: true, attacker_team: 2, target: 'npc_dota_roshan', target_hero: false }, 8);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 3175.0, attacker: 'npc_dota_hero_monkey_king', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_razor', target_hero: true, target_illusion: false }, 9);
    b.addEvent({ type: 'DOTA_COMBATLOG_BUYBACK', t: 3176.2, value: 9 }, 10);
    b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 3194.3, attacker_team: 2, target: 'npc_dota_badguys_tower3_bot' }, 11);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 3320.0, attacker: 'npc_dota_hero_monkey_king', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_razor', target_hero: true, target_illusion: false }, 12);
    b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 3350.0, attacker_team: 2, target: 'npc_dota_badguys_fort' }, 13);

    const tr: any = b.finish({ match_id: 9130456250 });
    const mr: any = macroReport(tr, { hero: 'razor' });
    expect(mr.my_late_deaths_after_30_00).toHaveLength(3);

    // 1) Unused affordable buyback death at 48:22 (off-by-one death-second alive===1 handled cleanly).
    const ld1 = mr.my_late_deaths_after_30_00[0];
    expect(ld1).toMatchObject({
      clock: '48:22',
      bought_back: false,
      had_liquid_gold_for_buyback: true,
      respawned: '50:03',
      seconds_dead: 100,
      alive_5s_after_death: { my_team: 0, enemy: 1 },
      my_team_buildings_lost: [
        { building: 'range_rax_mid', clock: '48:38', while_dead: true },
        { building: 'tower2_top', clock: '50:06', while_dead: false, seconds_after_respawn: 3 },
      ],
      enemy_roshan: {
        attempt_started: '50:34',
        killed_at: '50:56',
        while_dead: false,
        seconds_after_respawn: 31,
      },
    });
    expect(ld1.dead_at_game_end).toBeUndefined();

    // Synced to first_affordable_unused_buyback AND match_brief.late_deaths_affordable_no_buyback.
    expect(mr.first_affordable_unused_buyback).toMatchObject({
      ref: ld1.ref,
      respawned: '50:03',
      seconds_dead: 100,
      alive_5s_after_death: { my_team: 0, enemy: 1 },
      enemy_roshan: ld1.enemy_roshan,
    });
    const mb: any = buildMatchBrief(tr, 'razor');
    expect(mb.late_deaths_affordable_no_buyback?.[0]).toMatchObject({
      ref: ld1.ref,
      respawned: '50:03',
      seconds_dead: 100,
      alive_5s_after_death: { my_team: 0, enemy: 1 },
      my_team_buildings_lost: ld1.my_team_buildings_lost,
      enemy_roshan: ld1.enemy_roshan,
    });

    // 2) Bought-back death at 52:55 -> window capped at buyback/respawn (53:14 bot T3 excluded).
    const ld2 = mr.my_late_deaths_after_30_00[1];
    expect(ld2).toMatchObject({
      clock: '52:55',
      bought_back: '52:56',
      respawned: '52:57',
      seconds_dead: 2,
      my_team_buildings_lost: [],
      enemy_roshan: null,
    });

    // 3) Dead at game end -> respawned: null, seconds_dead: null, dead_at_game_end: true, fort while_dead: true.
    const ld3 = mr.my_late_deaths_after_30_00[2];
    expect(ld3).toMatchObject({
      clock: '55:20',
      respawned: null,
      seconds_dead: null,
      dead_at_game_end: true,
      my_team_buildings_lost: [{ building: 'fort', clock: '55:50', while_dead: true }],
    });

    // 4) Overlap Roshan: attempt started BEFORE death (48:15) and killed WHILE dead (48:45) must match with while_dead: true.
    const overlapTr: any = structuredClone(tr);
    overlapTr.roshan_damage = [
      [2895, overlapTr.names.indexOf('npc_dota_hero_monkey_king'), 500],
      [2904, overlapTr.names.indexOf('npc_dota_hero_monkey_king'), 500],
      [2913, overlapTr.names.indexOf('npc_dota_hero_monkey_king'), 500],
      [2922, overlapTr.names.indexOf('npc_dota_hero_monkey_king'), 500],
    ];
    overlapTr.roshan_kills = [[2925, overlapTr.names.indexOf('npc_dota_hero_monkey_king'), 2, 50, null, null]];
    const overlapMr: any = macroReport(overlapTr, { hero: 'razor' });
    expect(overlapMr.my_late_deaths_after_30_00[0].enemy_roshan).toEqual({
      attempt_started: '48:15',
      killed_at: '48:45',
      while_dead: true,
    });

    // 5) Blank-source invariants (Unknown != false): blank buildings, roshan_damage, roshan_kills/items, states.alive.
    const noBuildings: any = structuredClone(tr);
    delete noBuildings.buildings;
    const nbMr: any = macroReport(noBuildings, { hero: 'razor' });
    expect(nbMr.my_late_deaths_after_30_00[0].my_team_buildings_lost).toBeNull();
    expect(nbMr.gaps).toContainEqual({ topic: 'late_death_buildings', reason: 'no_buildings_in_trace' });

    const noRoshDmg: any = structuredClone(tr);
    delete noRoshDmg.roshan_damage;
    const nrdMr: any = macroReport(noRoshDmg, { hero: 'razor' });
    expect(nrdMr.my_late_deaths_after_30_00[0].enemy_roshan).toEqual({
      attempt_started: null,
      killed_at: '50:56',
      while_dead: false,
      seconds_after_respawn: 53,
    });
    expect(nrdMr.gaps).toContainEqual({ topic: 'late_death_roshan_attempt', reason: 'no_roshan_damage_in_trace' });

    const noRoshAll: any = structuredClone(tr);
    delete noRoshAll.roshan_kills;
    delete noRoshAll.roshan_damage;
    delete noRoshAll.items;
    const nraMr: any = macroReport(noRoshAll, { hero: 'razor' });
    expect(nraMr.my_late_deaths_after_30_00[0].enemy_roshan).toBeNull();
    expect(nraMr.gaps).toContainEqual({ topic: 'late_death_roshan', reason: 'no_roshan_kills_or_items_in_trace' });

    const noAlive: any = structuredClone(tr);
    for (const st of noAlive.states) delete st.alive;
    const naMr: any = macroReport(noAlive, { hero: 'razor' });
    expect(naMr.my_late_deaths_after_30_00[0]).toMatchObject({
      respawned: null,
      seconds_dead: null,
      alive_5s_after_death: null,
      my_team_buildings_lost: null,
      enemy_roshan: null,
    });
    expect(naMr.gaps.map((g: any) => g.topic)).toEqual(expect.arrayContaining(['late_death_respawn', 'late_death_alive_counts']));

    // 6) Post-game samples past Ancient fall (Codex P1 regression): a hero still dead when the Ancient falls at 55:50
    //    must report dead_at_game_end: true even if post-game samples later resurrect them (55:55) or become null.
    const postGameRes: any = structuredClone(tr);
    const razorIdx = postGameRes.heroes.findIndex((x: any) => x.key === 'razor');
    for (let s = 3355; s <= 3359; s += 1) postGameRes.states[razorIdx].alive[s - postGameRes.t0] = 1;
    const pgrMr: any = macroReport(postGameRes, { hero: 'razor' });
    expect(pgrMr.my_late_deaths_after_30_00[2]).toMatchObject({
      clock: '55:20',
      respawned: null,
      seconds_dead: null,
      dead_at_game_end: true,
      my_team_buildings_lost: [{ building: 'fort', clock: '55:50', while_dead: true }],
    });

    const postGameNull: any = structuredClone(tr);
    for (let s = 3351; s <= 3359; s += 1) postGameNull.states[razorIdx].alive[s - postGameNull.t0] = null;
    const pgnMr: any = macroReport(postGameNull, { hero: 'razor' });
    expect(pgnMr.my_late_deaths_after_30_00[2]).toMatchObject({
      clock: '55:20',
      respawned: null,
      seconds_dead: null,
      dead_at_game_end: true,
    });
  });
});

describe('PR-05: ward_report quality (lifespan & objective proximity)', () => {
  it('computes observer lifespans, short-lived <90s, median lifespan, and Roshan objective proximity', () => {
    const tr = buildSyntheticTrace();
    const r: any = wardReport(tr, { hero: 'lion' });
    expect(r.read).toBe(true);
    expect(r.observers_placed).toBe(3);
    expect(r.my_observers_with_known_lifespan).toBe(2);
    expect(r.my_observers_short_lived_under_90s).toBe(1);
    expect(r.my_observer_median_lifespan_s).toBe(210); // median of [60, 360] = 210
    expect(r.my_team_observer_median_lifespan_s).toBe(210);
    expect(r.enemy_observer_median_lifespan_s).toBeNull();
    expect(r.my_observers_placed_near_objective).toBe(1);

    expect(r.placements[0]).toMatchObject({ ref: 'wards:lion:1', lifespan_s: 60 });
    expect(r.placements[1]).toMatchObject({ ref: 'wards:lion:2', lifespan_s: 360, near_objective: { kind: 'roshan', clock: '20:10' } });
    expect(r.placements[2]).toMatchObject({ ref: 'wards:lion:3', lifespan_s: null, still_standing_at_end: true });
    expect(resolveRef(tr, 'wards:lion:2', { hero: 'lion', lang: 'zh' })?.record).toMatchObject({ lifespan_s: 360 });
  });

  it('keeps lifespan metrics null when wards have no end times (unknown is not 0)', () => {
    const tr: any = buildSyntheticTrace();
    tr.wards = tr.wards.map((w: any[]) => [w[0], null, w[2], w[3], w[4], w[5]]);
    const r: any = wardReport(tr, { hero: 'lion' });
    expect(r.my_observers_with_known_lifespan).toBe(0);
    expect(r.my_observers_short_lived_under_90s).toBeNull();
    expect(r.my_observer_median_lifespan_s).toBeNull();
    expect(r.placements.every((p: any) => p.lifespan_s === null && p.still_standing_at_end === true)).toBe(true);
  });

  it('keeps my_observers_placed_near_objective null with a gap when any recorded objective lacks a known location', () => {
    const tr: any = buildSyntheticTrace();
    const axeNpc = tr.names.indexOf('npc_dota_hero_axe');
    // Add a second Roshan kill at 1880s (with a valid pit position) and blank Axe's position around the first kill (1210s).
    const idx1880 = 1880 - tr.t0;
    tr.states[0].x[idx1880] = -3100;
    tr.states[0].y[idx1880] = 2254;
    tr.roshan_kills = [...tr.roshan_kills, [1880, axeNpc, 2, 99, null, null]];
    for (let s = 1207; s <= 1213; s += 1) {
      tr.states[0].x[s - tr.t0] = null;
      tr.states[0].y[s - tr.t0] = null;
    }
    const r: any = wardReport(tr, { hero: 'lion' });
    expect(r.my_observers_placed_near_objective).toBeNull();
    expect(r.objectives_with_unknown_location).toBe(1);
    expect(r.gaps).toContainEqual({ topic: 'ward_objective_proximity', reason: 'objective_location_missing_for_some_objectives', count: 1 });
  });

  it('keeps my_observers_placed_near_objective null when a qualifying T2+ push has no hitter position samples', () => {
    const tr: any = buildSyntheticTrace();
    const axeNpc = tr.names.indexOf('npc_dota_hero_axe');
    const t2Name = 'npc_dota_badguys_tower2_mid';
    const t3Name = 'npc_dota_badguys_tower3_mid';
    const t2Id = tr.names.push(t2Name) - 1;
    const t3Id = tr.names.push(t3Name) - 1;
    // Push 1 at 1210..1212 (ward-adjacent) with blanked hitter positions; Push 2 at 1880..1882 with valid hitter positions.
    tr.roshan_kills = [];
    tr.damage = [
      [1210, axeNpc, t2Id, -1, 100],
      [1211, axeNpc, t2Id, -1, 100],
      [1212, axeNpc, t2Id, -1, 100],
      [1880, axeNpc, t3Id, -1, 100],
      [1881, axeNpc, t3Id, -1, 100],
      [1882, axeNpc, t3Id, -1, 100],
    ];
    for (let s = 1208; s <= 1215; s += 1) {
      tr.states[0].x[s - tr.t0] = null;
      tr.states[0].y[s - tr.t0] = null;
    }
    const r: any = wardReport(tr, { hero: 'lion' });
    expect(r.my_observers_placed_near_objective).toBeNull();
    expect(r.objectives_with_unknown_location).toBe(1);
    expect(r.gaps).toContainEqual({ topic: 'ward_objective_proximity', reason: 'objective_location_missing_for_some_objectives', count: 1 });
  });

  it('reports observer_lifespans and macro sections in scripts/calibrate.mjs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cal-macro-'));
    try {
      writeFileSync(join(dir, '999.trace.json.gz'), gzipSync(JSON.stringify(buildSyntheticTrace())));
      const cal = JSON.parse(execFileSync('node', ['scripts/calibrate.mjs', dir, '--json'], { encoding: 'utf8' }));
      expect(cal.observer_lifespans).toMatchObject({ observers_with_end: 2, short_lived_under_90s: 1, short_lived_rate: 50 });
      expect(cal.macro).toMatchObject({
        games_with_smokes: 1,
        smokes_with_20s_window: 1,
        smokes_with_kill_within_20s: 1,
        games_with_buybacks: 1,
        buybacks_with_60s_window: 1,
        diebacks_within_60s: 1,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
