import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import { macroReport, estimatedBuybackCost } from '../../lib/agent/macroReport.js';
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
