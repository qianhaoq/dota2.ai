import { describe, expect, it } from 'vitest';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import { IDLE_MIN_SEC, farmReport } from '../../lib/agent/farmReport.js';
import { laneProcess } from '../../lib/agent/laneProcess.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { verifyReview } from '../../lib/agent/deepReview.js';
import { reviewToolkit } from '../../lib/agent/review/toolkit.js';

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
  level: 10,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

function buildPr07Trace() {
  const b = createTraceBuilder();
  // Dense 1 Hz sampling across 0..1260s (21:00) so lane stage (1:00..10:00) and post-10:00 idle stretches are fully sampled.
  for (let t = 0; t <= 1260; t += 1) {
    // Axe & Lion (Radiant, team 2) in bot lane (3000, -5500) during 0..599s;
    // After 600s: Axe stands outside Radiant base at (0, 0) from 600..1260s, except in own base at 900..960s and dead at 1050..1085s.
    const axeInBase = t >= 900 && t <= 960;
    const axeDead = t >= 1050 && t <= 1085;
    b.addState(heroState(t, 'axe', 2, 0, {
      x: t < 600 ? 3000 : axeInBase ? -6500 : 1200,
      y: t < 600 ? -5500 : axeInBase ? -6200 : -1500,
      life_state: axeDead ? 2 : 0,
    }));
    b.addState(heroState(t, 'lion', 2, 1, {
      x: t < 600 ? 2900 : 200,
      y: t < 600 ? -5400 : 200,
    }));
    // Lina & Crystal Maiden (Dire, team 3) in bot lane (3200, -5400) during 0..599s.
    b.addState(heroState(t, 'lina', 3, 5, {
      x: t < 600 ? 3200 : 4000,
      y: t < 600 ? -5400 : 4000,
    }));
    b.addState(heroState(t, 'crystal_maiden', 3, 6, {
      x: t < 600 ? 3300 : 4200,
      y: t < 600 ? -5300 : 4200,
    }));
  }

  // Per-minute net worth graph (22 points: 0:00..21:00).
  const nw = Array.from({ length: 22 }, (_, m) => 60 + m * 35);
  b.addMetadata({
    players: [
      { hero_key: 'npc_dota_hero_axe', graph_net_worth: nw },
      { hero_key: 'npc_dota_hero_lion', graph_net_worth: nw },
      { hero_key: 'npc_dota_hero_lina', graph_net_worth: nw },
      { hero_key: 'npc_dota_hero_crystal_maiden', graph_net_worth: nw },
    ],
  });

  // --- Lane stage (0:00..10:00) support & trading events for Lion ---
  // 0:00..6:00 harass damage: Lion deals 240 attack damage + 320 spell damage to Lina; takes 180 attack damage from Lina.
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 120, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, value: 240 }, 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 180, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'lion_impale', value: 320 }, 2);
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 200, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_lion', target_hero: true, target_illusion: false, value: 180 }, 3);
  // After 6:00 (420s): should NOT be counted in 0:00–6:00 harass!
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 420, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, value: 500 }, 4);

  // Lane consumables purchased before 10:00 by Lion: 2 tangos, 1 blood grenade, 2 sentries + 1 lotus pluck at 185s.
  b.addEvent({ type: 'DOTA_COMBATLOG_PURCHASE', t: -30, target: 'npc_dota_hero_lion', value_name: 'item_tango' }, 5);
  b.addEvent({ type: 'DOTA_COMBATLOG_PURCHASE', t: -25, target: 'npc_dota_hero_lion', value_name: 'item_blood_grenade' }, 6);
  b.addEvent({ type: 'DOTA_COMBATLOG_PURCHASE', t: 90, target: 'npc_dota_hero_lion', value_name: 'item_ward_sentry' }, 7);
  b.addEvent({ type: 'DOTA_COMBATLOG_PURCHASE', t: 210, target: 'npc_dota_hero_lion', value_name: 'item_tango' }, 8);
  b.addEvent({ type: 'DOTA_COMBATLOG_PURCHASE', t: 300, target: 'npc_dota_hero_lion', value_name: 'item_ward_sentry' }, 9);
  b.addEvent({ type: 'DOTA_COMBATLOG_ABILITY', t: 185, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, inflictor: 'ability_pluck_famango' }, 10);

  // Neutral kills before 10:00 by Lion (pulling/clearing neutral camp at 245s & 248s) + neutral gold.
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 245, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_neutral_kobold', target_hero: false, target_team: 4, last_hits: 1, networth: 900 }, 11);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 248, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_neutral_kobold', target_hero: false, target_team: 4, last_hits: 2, networth: 925 }, 12);
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 245, target: 'npc_dota_hero_lion', gold_reason: 14, value: 45 }, 13);

  // --- Post-10:00 farm & idle stretches for Axe ---
  // Gold rows for Axe in 10:00..20:00 (minutes 10..19): 1200 lane creeps (reason 13) + 800 neutrals (reason 14) -> 60% lane / 40% neutral.
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 650, target: 'npc_dota_hero_axe', gold_reason: 13, value: 1200 }, 14);
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 700, target: 'npc_dota_hero_axe', gold_reason: 14, value: 800 }, 15);
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 1210, target: 'npc_dota_hero_axe', gold_reason: 13, value: 200 }, 16);

  // Keep Axe busy every 15s EXCEPT:
  // - Idle stretch 1: 661..700 (40s alive outside base, zero activity) -> counted!
  // - Smoke walk 780..820 (41s under smoke) -> MUST NOT be counted as idle!
  // - Own base 900..960 -> MUST NOT be counted as idle!
  // - Dead 1050..1085 -> MUST NOT be counted as idle!
  for (let s = 600; s <= 1260; s += 15) {
    if (s > 660 && s <= 700) continue; // creates 661..704 (44s) idle stretch (last ping at 660, next at 705)
    if (s > 780 && s <= 820) continue; // covered by smoke 780..825
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: s, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 50, networth: 5000 }, 20 + s);
  }
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 780, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 2000);
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 825, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 2001);

  return b.finish({ match_id: 999007 });
}

describe('PR-07: farm_report dead time (idle_stretches) and lane-vs-neutral gold split', () => {
  it('detects >=25s post-10:00 idle stretches while excluding smoke walks, own base, and dead seconds; resolves farm:<hero>:i<n> and splits lane vs neutral gold', () => {
    expect(IDLE_MIN_SEC).toBe(25);
    const tr = buildPr07Trace();
    const r: any = farmReport(tr, { hero: 'axe' });

    expect(r.my_idle_stretches_after_10_00).toMatchObject({
      total_seconds: 44, // 661..704 inclusive
      stretches_count: 1,
    });
    expect(r.my_idle_stretches_after_10_00.longest_stretches).toHaveLength(1);
    expect(r.my_idle_stretches_after_10_00.longest_stretches[0]).toMatchObject({
      ref: 'farm:axe:i1',
      from: '11:01',
      to: '11:44',
      duration_s: 44,
    });
    // Per-stretch 10:00–20:00 carries both my_idle_seconds_25s_plus and my_farm_gold_split (60% lane / 40% neutral).
    expect(r.stretches[1].my_idle_seconds_25s_plus).toBe(44);
    expect(r.stretches[1].my_farm_gold_split).toEqual({
      lane_creeps: 1200,
      neutrals: 800,
      lane_share_pct: 60,
      neutral_share_pct: 40,
    });

    // Resolves child ref farm:axe:i1 via evidence.js and passes verifyReview cleanly.
    const ev = resolveRef(tr, 'farm:axe:i1', { hero: 'axe', lang: 'zh' });
    expect(ev?.record).toMatchObject({ from: '11:01', to: '11:44', duration_s: 44 });
    const kit = reviewToolkit({ trace: tr, hero: 'axe', lang: 'zh' })!;
    const toolRes = kit.runTool('economy_and_tempo', { hero: 'axe', sections: ['farm'] });
    const check = verifyReview({
      verdict: '11:01 到 11:44 有一段 44 秒的无产出空窗。',
      findings: [{
        title: '中期空窗偏多',
        claim: '11:01 至 11:44 在野区外空转 44 秒。',
        fix: '清完线后尽早衔接下一波兵线或野点。',
        evidence: [{ refs: ['farm:axe:i1'], fact: '11:01 到 11:44 连续 44 秒无补刀或交战。' }],
      }],
    }, [toolRes]);
    expect(check.problems.filter((p: any) => !p.soft)).toEqual([]);
  });

  it('keeps idle_stretches totals null with explicit gap when activity logs or position samples are missing', () => {
    const tr: any = buildPr07Trace();
    // 1. Blank required activity log (creep_kills) -> entire summary is null + gap.
    const noCreeps = { ...tr, creep_kills: undefined };
    const rNoC: any = farmReport(noCreeps, { hero: 'axe' });
    expect(rNoC.my_idle_stretches_after_10_00).toBeNull();
    expect(rNoC.gaps).toContainEqual({ topic: 'idle_stretches', reason: 'missing_activity_logs_in_trace', missing: ['creep_kills'] });

    // 2. Blank a few position samples at 750..752 -> total_seconds, stretches_count, and stretch my_idle_seconds_25s_plus stay null!
    const blindPos: any = structuredClone(tr);
    for (let s = 750; s <= 752; s += 1) {
      blindPos.states[0].x[s - blindPos.t0] = null;
      blindPos.states[0].y[s - blindPos.t0] = null;
    }
    const rBlind: any = farmReport(blindPos, { hero: 'axe' });
    expect(rBlind.my_idle_stretches_after_10_00.total_seconds).toBeNull();
    expect(rBlind.my_idle_stretches_after_10_00.stretches_count).toBeNull();
    expect(rBlind.my_idle_stretches_after_10_00.missing_position_seconds).toBe(3);
    expect(rBlind.stretches[1].my_idle_seconds_25s_plus).toBeNull();
    expect(rBlind.gaps).toContainEqual({ topic: 'idle_stretches', reason: 'position_samples_missing_after_10_00', missing_seconds: 3 });

    // 3. State stream ending early (16:40) before Ancient kill (21:00) keeps idle totals null with missing tail count!
    const earlyEnd: any = structuredClone(tr);
    earlyEnd.n = 1001; // states cover 0..1000 (16:40)
    const fortId = earlyEnd.names.push('npc_dota_badguys_fort') - 1;
    earlyEnd.buildings = [[1260, fortId, 2, 9999]];
    const rEarly: any = farmReport(earlyEnd, { hero: 'axe' });
    expect(rEarly.my_idle_stretches_after_10_00.total_seconds).toBeNull();
    expect(rEarly.my_idle_stretches_after_10_00.stretches_count).toBeNull();
    expect(rEarly.my_idle_stretches_after_10_00.missing_position_seconds).toBe(260);
    expect(rEarly.gaps).toContainEqual({ topic: 'idle_stretches', reason: 'position_samples_missing_after_10_00', missing_seconds: 260 });

    // 4. Final partial minute (21:30 match with neutral gold at 21:20) is included in my_farm_gold_split_after_10_00!
    const partialMin: any = structuredClone(tr);
    const fortId2 = partialMin.names.push('npc_dota_badguys_fort') - 1;
    partialMin.buildings = [[1290, fortId2, 2, 9998]];
    const axeNpc = partialMin.names.indexOf('npc_dota_hero_axe');
    partialMin.gold = [
      [11, axeNpc, 13, 200],
      [21, axeNpc, 14, 800],
    ];
    const rPartial: any = farmReport(partialMin, { hero: 'axe' });
    expect(rPartial.my_farm_gold_split_after_10_00).toEqual({
      lane_creeps: 200,
      neutrals: 800,
      lane_share_pct: 20,
      neutral_share_pct: 80,
    });
  });
});

describe('PR-07: laneProcess support & early-laning signals', () => {
  it('measures 0:00–6:00 harass trading, 0:00–10:00 lane consumables + lotus, and neutral activity before 10:00', () => {
    const tr = buildPr07Trace();
    const lionIdx = tr.heroes.findIndex((h: any) => h.key === 'lion');
    const r: any = laneProcess(tr, lionIdx);

    expect(r.early_harass_damage_0_6).toEqual({
      from: '0:00',
      to: '6:00',
      lane_enemies: ['lina', 'crystal_maiden'],
      dealt: 560,
      dealt_attacks: 240,
      dealt_spells_and_items: 320,
      taken: 180,
      taken_attacks: 180,
      taken_spells_and_items: 0,
    });
    expect(r.lane_consumables_0_10).toEqual({
      by_item: { tango: 2, blood_grenade: 1, sentry_ward: 2 },
      total_purchases: 5,
      lotus_pool_actions_observed: 1,
    });
    expect(r.neutral_activity_before_10).toEqual({
      my_neutral_kills: 2,
      first_neutral_kill_at: '4:05',
      my_neutral_gold: 45,
    });
  });

  it('keeps early-laning support signals null with gaps when source logs are absent', () => {
    const tr: any = buildPr07Trace();
    const lionIdx = tr.heroes.findIndex((h: any) => h.key === 'lion');
    const stripped = { ...tr, damage: undefined, purchases: undefined, creep_kills: undefined, gold: undefined };
    const r: any = laneProcess(stripped, lionIdx);
    expect(r.early_harass_damage_0_6).toBeNull();
    expect(r.lane_consumables_0_10).toBeNull();
    expect(r.neutral_activity_before_10).toBeNull();
    expect(r.gaps).toEqual(expect.arrayContaining([
      { topic: 'early_harass_damage_0_6', reason: 'no_damage_rows_in_trace' },
      { topic: 'lane_consumables_0_10', reason: 'no_purchases_in_trace' },
      { topic: 'neutral_activity_before_10', reason: 'no_creep_kills_or_gold_in_trace' },
    ]));
  });

  it('includes established part-time lane enemies in early_harass_damage_0_6 only while they are in the lane', () => {
    const tr: any = buildPr07Trace();
    const cmIdx = tr.heroes.findIndex((h: any) => h.key === 'crystal_maiden');
    const existingCmNpc = tr.names.indexOf('npc_dota_hero_crystal_maiden');
    const cmNpc = existingCmNpc >= 0 ? existingCmNpc : tr.names.push('npc_dota_hero_crystal_maiden') - 1;
    const lionNpc = tr.names.indexOf('npc_dota_hero_lion');
    const lionIdx = tr.heroes.findIndex((h: any) => h.key === 'lion');
    // Move Crystal Maiden so she splits 44% bot (60..297s) and 56% top (298..599s): established part-time bot enemy!
    for (let s = 298; s < 600; s += 1) {
      tr.states[cmIdx].x[s - tr.t0] = -5500;
      tr.states[cmIdx].y[s - tr.t0] = 3000;
    }
    // CM deals 240 attack damage to Lion while in bot (at 150s) and 150 attack damage while in top (at 330s, excluded).
    tr.damage = [
      ...tr.damage,
      [150, cmNpc, lionNpc, -1, 240],
      [330, cmNpc, lionNpc, -1, 150],
    ];
    const r: any = laneProcess(tr, lionIdx);
    expect(r.part_time_in_this_lane.some((x: any) => x.hero === 'crystal_maiden')).toBe(true);
    expect(r.early_harass_damage_0_6.part_time_lane_enemies).toEqual(['crystal_maiden']);
    expect(r.early_harass_damage_0_6.taken).toBe(180 + 240);
    expect(r.early_harass_damage_0_6.taken_attacks).toBe(180 + 240);
  });
});
