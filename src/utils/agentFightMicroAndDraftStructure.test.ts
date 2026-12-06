import { describe, expect, it } from 'vitest';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import { fightReport } from '../../lib/agent/fightReport.js';
import { draftReport } from '../../lib/agent/draftReport.js';
import { buildTeamStructure } from '../../lib/agent/draftStructure.js';
import { patchForGame } from '../../lib/agent/patchData.js';
import { deepReviewSystem } from '../../lib/agent/deepReview.js';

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
  mana: 400,
  level: 14,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

function buildFightMicroTrace() {
  const b = createTraceBuilder();
  for (let t = 890; t <= 930; t += 1) {
    // Axe (Radiant, slot 0) initiates at (0, 0) at 900s while carrying BKB; activates BKB at 902s at 600/1000 HP (60%).
    b.addState(heroState(t, 'axe', 2, 0, {
      x: 0,
      y: 0,
      hp: t >= 901 ? 600 : 1000,
      max_hp: 1000,
      items: [{ name: 'item_black_king_bar', slot: 0, cooldown: t >= 902 ? 90 - (t - 902) : 0 }],
    }));
    // Lion (Radiant, slot 1) is 1500 units away at (1500, 0) at 900s, walks in by 902s.
    b.addState(heroState(t, 'lion', 2, 1, {
      x: t <= 900 ? 1500 : 400,
      y: 0,
    }));
    // Three Dire heroes at (100, 0) who die at 905, 907, 909s (3-death fight).
    b.addState(heroState(t, 'lina', 3, 5, { x: 100, y: 0, life_state: t >= 905 ? 2 : 0 }));
    b.addState(heroState(t, 'zuus', 3, 6, { x: 120, y: 0, life_state: t >= 907 ? 2 : 0 }));
    b.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 140, y: 0, life_state: t >= 909 ? 2 : 0 }));
  }

  // Axe initiates with Berserker's Call (stun 3.0s) at 900.0s on Lina; Lion stacks Impale (stun 2.5s) at 901.0s on Lina -> 2.0s stun overlap!
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 900, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_axe_berserkers_call', stun_duration: 3.0 }, 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 901, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_lion_impale', stun_duration: 2.5 }, 2);

  // Enemy Lina hits Axe at 900s; Axe activates BKB at 902.0s (+2.0s delay, 60% HP); Lion & Axe deal damage to all 3 Dire heroes.
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'npc_dota_hero_lina', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true, value: 400 }, 3);
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 400 }, 4);
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 400 }, 5);
  b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 902, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'item_black_king_bar' }, 6);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 7);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 8);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 9);

  return b.finish({ match_id: 999008 });
}

describe('PR-08: fight micro-execution (initiation_gap, stun_overlap_seconds, bkb_timing)', () => {
  it('measures initiation_gap distance, stun overlap seconds, and player BKB timing (HP% & delay)', () => {
    const tr = buildFightMicroTrace();
    const r: any = fightReport(tr, { hero: 'axe' });
    expect(r.fights).toHaveLength(1);
    const f = r.fights[0];

    expect(f.my_team.initiation_gap).toEqual({
      initiator: 'axe',
      at: '15:00',
      opened_fight: null,
      contact_role: 'ambiguous',
      initiator_hit_by_enemy_before: null,
      initiator_controlled_before: false,
      first_action_by: 'modifier_axe_berserkers_call',
      initiator_hp_pct: 100,
      nearest_ally_dist: 1500,
      furthest_ally_dist: 1500,
      allies_within_1200: 0,
      other_allies_in_fight: 1,
      allies_at_initiation: [
        { hero: 'lion', dist: 1500, hp_pct: 80, ult_ready: null },
      ],
    });
    // [900, 903] and [901, 903.5] -> applied 5.5s, union 3.5s -> overlap 2.0s.
    expect(f.my_team.stun_overlap_seconds).toBe(2);
    expect(f.me_in_fight.bkb_timing).toEqual({
      held: true,
      activated: true,
      clock: '15:02',
      hp_pct_at_bkb: 60,
      delay_from_first_enemy_damage_s: { min: 1, max: 2 },
      activated_after_first_damage: true,
    });
  });

  it('preserves unknown proximity when all fight positions are missing and clips stun overlap at fight.to', () => {
    const tr: any = buildFightMicroTrace();
    // Blank all position samples -> death spots are empty -> both stun_overlap_seconds and initiation_gap stay null.
    const noPos: any = structuredClone(tr);
    for (const st of noPos.states) {
      st.x.fill(null);
      st.y.fill(null);
    }
    const rNoPos: any = fightReport(noPos, { hero: 'axe' });
    expect(rNoPos.fights[0].my_team.stun_overlap_seconds).toBeNull();
    expect(rNoPos.fights[0].my_team.initiation_gap).toBeNull();

    // Surviving enemy (Dire slot 8: Pudge) takes two 5s stuns at 908 and 909 in a fight ending at 909.
    // Clipping at fight.to (909) leaves [908, 909] and [909, 909] -> 0s overlap (never 4s post-fight overlap).
    const b = createTraceBuilder();
    for (let t = 890; t <= 930; t += 1) {
      b.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0 }));
      b.addState(heroState(t, 'lion', 2, 1, { x: 200, y: 0 }));
      b.addState(heroState(t, 'lina', 3, 5, { x: 100, y: 0, life_state: t >= 905 ? 2 : 0 }));
      b.addState(heroState(t, 'zuus', 3, 6, { x: 120, y: 0, life_state: t >= 907 ? 2 : 0 }));
      b.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 140, y: 0, life_state: t >= 909 ? 2 : 0 }));
      b.addState(heroState(t, 'pudge', 3, 8, { x: 150, y: 0, life_state: 0 }));
    }
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_pudge', target_hero: true, value: 200 }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 908, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_pudge', target_hero: true, target_illusion: false, inflictor: 'modifier_axe_berserkers_call', stun_duration: 5.0 }, 2);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 909, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_pudge', target_hero: true, target_illusion: false, inflictor: 'modifier_lion_impale', stun_duration: 5.0 }, 3);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 4);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 6);
    const rClip: any = fightReport(b.finish({ match_id: 999009 }), { hero: 'axe' });
    expect(rClip.fights[0].my_team.stun_overlap_seconds).toBe(0);

    // Enemy buys back and rejoins the same fight (Lina dies at 905, buys back, dies again at 912):
    // two 2s stuns at 908 and 909 must cap at her next death (912), yielding 1.0s overlap rather than 0.
    const bBb = createTraceBuilder();
    for (let t = 890; t <= 930; t += 1) {
      bBb.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0 }));
      bBb.addState(heroState(t, 'lion', 2, 1, { x: 200, y: 0 }));
      bBb.addState(heroState(t, 'lina', 3, 5, { x: 100, y: 0, life_state: t === 905 || t >= 912 ? 2 : 0 }));
      bBb.addState(heroState(t, 'zuus', 3, 6, { x: 120, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bBb.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 140, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bBb.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 200 }, 1);
    bBb.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 2);
    bBb.addEvent({ type: 'DOTA_COMBATLOG_BUYBACK', t: 905.5, player_index: 5 }, 3);
    bBb.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 4);
    bBb.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 908, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_axe_berserkers_call', stun_duration: 2.0 }, 5);
    bBb.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 909, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_lion_impale', stun_duration: 2.0 }, 6);
    bBb.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 7);
    bBb.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 912, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 8);
    const rBb: any = fightReport(bBb.finish({ match_id: 999011 }), { hero: 'axe' });
    expect(rBb.fights[0].my_team.stun_overlap_seconds).toBe(1);
  });

  it('keeps initiation_gap null when two allies could have initiated first in the same damage bucket', () => {
    // Axe applies control at 900.1 while Lion deals damage at 900.9 (floored to bucket 900 in trace.damage):
    // ordering between them is ambiguous, so initiation_gap stays null rather than misattributing Lion.
    const bAmb = createTraceBuilder();
    for (let t = 890; t <= 930; t += 1) {
      bAmb.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0 }));
      bAmb.addState(heroState(t, 'lion', 2, 1, { x: 1500, y: 0 }));
      bAmb.addState(heroState(t, 'lina', 3, 5, { x: 100, y: 0, life_state: t >= 905 ? 2 : 0 }));
      bAmb.addState(heroState(t, 'zuus', 3, 6, { x: 120, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bAmb.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 140, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bAmb.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 900.1, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_axe_berserkers_call', stun_duration: 2.5 }, 1);
    bAmb.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900.9, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 250 }, 2);
    bAmb.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 3);
    bAmb.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 4);
    bAmb.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 5);
    const rAmb: any = fightReport(bAmb.finish({ match_id: 999012 }), { hero: 'axe' });
    expect(rAmb.fights[0].my_team.initiation_gap).toBeNull();
  });

  it('preserves 1-second damage-bucket uncertainty in bkb_timing delay and ordering', () => {
    // BKB activated at 900.2 while enemy hit occurs at 900.9 (floored to 900 in trace.damage):
    // bounds span [-0.8, 0.2] and ordering stays null (unknown) rather than falsely claiming delayed activation.
    const bSame = createTraceBuilder();
    for (let t = 890; t <= 930; t += 1) {
      bSame.addState(heroState(t, 'axe', 2, 0, {
        x: 0, y: 0, hp: 900, max_hp: 1000,
        items: [{ name: 'item_black_king_bar', slot: 0, cooldown: t >= 901 ? 90 : 0 }],
      }));
      bSame.addState(heroState(t, 'lion', 2, 1, { x: 200, y: 0 }));
      bSame.addState(heroState(t, 'lina', 3, 5, { x: 100, y: 0, life_state: t >= 905 ? 2 : 0 }));
      bSame.addState(heroState(t, 'zuus', 3, 6, { x: 120, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bSame.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 140, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bSame.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 900.2, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'item_black_king_bar' }, 1);
    bSame.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900.9, attacker: 'npc_dota_hero_lina', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true, value: 150 }, 2);
    bSame.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 3);
    bSame.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 4);
    bSame.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 5);
    const rSame: any = fightReport(bSame.finish({ match_id: 999010 }), { hero: 'axe' });
    expect(rSame.fights[0].me_in_fight.bkb_timing.delay_from_first_enemy_damage_s).toEqual({ min: -0.8, max: 0.2 });
    expect(rSame.fights[0].me_in_fight.bkb_timing.activated_after_first_damage).toBeNull();

    // BKB activated strictly before first enemy damage bucket (899.5 vs 900.x): confirmed pre-damage (false).
    const trPre: any = buildFightMicroTrace();
    const preUses = trPre.item_uses.map((u: any) => (trPre.names[u[2]] === 'item_black_king_bar' ? [899.5, u[1], u[2]] : u));
    const rPre: any = fightReport({ ...trPre, item_uses: preUses }, { hero: 'axe' });
    expect(rPre.fights[0].me_in_fight.bkb_timing.delay_from_first_enemy_damage_s).toEqual({ min: -1.5, max: -0.5 });
    expect(rPre.fights[0].me_in_fight.bkb_timing.activated_after_first_damage).toBe(false);
  });

  it('reports held-but-unused BKB and keeps fields null when source arrays or ally positions are blanked', () => {
    const tr: any = buildFightMicroTrace();
    // Remove BKB activation -> held: true, activated: false, ready_at_start: true, died_without_using: false.
    const noBkbUse = { ...tr, item_uses: [] };
    const rUnused: any = fightReport(noBkbUse, { hero: 'axe' });
    expect(rUnused.fights[0].me_in_fight.bkb_timing).toEqual({
      held: true,
      activated: false,
      ready_at_start: true,
      died_without_using: false,
    });

    // Blank modifiers -> initiation_gap and stun_overlap_seconds stay null.
    const noMod = { ...tr, modifiers: undefined };
    const rNoMod: any = fightReport(noMod, { hero: 'axe' });
    expect(rNoMod.fights[0].my_team.initiation_gap).toBeNull();
    expect(rNoMod.fights[0].my_team.stun_overlap_seconds).toBeNull();

    // Blank Lion's position around 900s -> initiation_gap stays null (never drops an unsampled ally).
    const blindLion: any = structuredClone(tr);
    for (let s = 898; s <= 902; s += 1) {
      blindLion.states[1].x[s - blindLion.t0] = null;
      blindLion.states[1].y[s - blindLion.t0] = null;
    }
    const rBlind: any = fightReport(blindLion, { hero: 'axe' });
    expect(rBlind.fights[0].my_team.initiation_gap).toBeNull();

    // Blank item_uses completely -> bkb_timing stays null.
    const noItemUses = { ...tr, item_uses: undefined };
    const rNoUses: any = fightReport(noItemUses, { hero: 'axe' });
    expect(rNoUses.fights[0].me_in_fight.bkb_timing).toBeNull();
  });

  it('distinguishes fight opener from passive/taunted retaliation and preserves unknown on overlapping buckets or blank sources', () => {
    // 1. Enemy Sniper opens on Razor at 900s (Shrapnel), Razor passive Storm Surge hits at 902s (excluded),
    //    ally Weaver actively hits at 903s -> opener is enemy Sniper, Razor is NOT named initiator, Weaver is initiator with opened_fight: false.
    const b1 = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      b1.addState(heroState(t, 'razor', 3, 5, { x: 0, y: 0 }));
      b1.addState(heroState(t, 'weaver', 3, 6, { x: 1400, y: 0 }));
      b1.addState(heroState(t, 'sniper', 2, 0, { x: 500, y: 0, life_state: t >= 906 ? 2 : 0 }));
      b1.addState(heroState(t, 'rubick', 2, 1, { x: 600, y: 0, life_state: t >= 908 ? 2 : 0 }));
      b1.addState(heroState(t, 'undying', 2, 2, { x: 650, y: 0, life_state: t >= 910 ? 2 : 0 }));
    }
    b1.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'npc_dota_hero_sniper', attacker_hero: true, target: 'npc_dota_hero_razor', target_hero: true, inflictor: 'sniper_shrapnel', value: 120 }, 1);
    b1.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true, inflictor: 'razor_storm_surge', value: 150 }, 2);
    b1.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_weaver', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true, inflictor: 'weaver_shukuchi', value: 180 }, 3);
    b1.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 906, attacker: 'npc_dota_hero_weaver', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true }, 4);
    b1.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_weaver', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true }, 5);
    b1.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 910, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_undying', target_hero: true }, 6);
    const tr1: any = b1.finish({ match_id: 999021 });
    const r1: any = fightReport(tr1, { hero: 'razor' });
    expect(r1.fights[0].opener).toEqual({
      side: 'enemy',
      hero: 'sniper',
      target: 'razor',
      at: '15:00',
      kind: 'damage',
      by: 'sniper_shrapnel',
    });
    expect(r1.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'weaver',
      at: '15:03',
      opened_fight: false,
      initiator_hit_by_enemy_before: false,
      initiator_controlled_before: false,
      first_action_by: 'weaver_shukuchi',
      nearest_ally_dist: 1400,
    });

    // 2. Enemy Legion Commander Duels Razor at 900.0s (taunted 900–904s); Razor's forced basic attack at 901s is excluded,
    //    and Razor only actively casts Plasma Field at 905s -> opener is enemy LC, Razor's initiation_gap has opened_fight: false and initiator_controlled_before: true.
    const b2 = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      b2.addState(heroState(t, 'razor', 3, 5, { x: 0, y: 0, controls: { taunted: t >= 900 && t <= 903, silenced: t >= 900 && t <= 903 } }));
      b2.addState(heroState(t, 'pudge', 3, 6, { x: 1100, y: 0 }));
      b2.addState(heroState(t, 'legion_commander', 2, 0, { x: 100, y: 0, life_state: t >= 907 ? 2 : 0 }));
      b2.addState(heroState(t, 'rubick', 2, 1, { x: 200, y: 0, life_state: t >= 908 ? 2 : 0 }));
      b2.addState(heroState(t, 'undying', 2, 2, { x: 250, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    b2.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 900.0, attacker: 'npc_dota_hero_legion_commander', target: 'npc_dota_hero_razor', target_hero: true, target_illusion: false, inflictor: 'modifier_legion_commander_duel', stun_duration: 4.0 }, 1);
    b2.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true, value: 90 }, 2);
    b2.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 905, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true, inflictor: 'razor_plasma_field', value: 220 }, 3);
    b2.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 906, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true, inflictor: 'pudge_meat_hook', value: 260 }, 4);
    b2.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true }, 5);
    b2.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true }, 6);
    b2.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_undying', target_hero: true }, 7);
    const tr2: any = b2.finish({ match_id: 999022 });
    const r2: any = fightReport(tr2, { hero: 'razor' });
    expect(r2.fights[0].opener).toMatchObject({ side: 'enemy', hero: 'legion_commander', target: 'razor', at: '15:00' });
    expect(r2.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'razor',
      at: '15:05',
      opened_fight: false,
      initiator_controlled_before: true,
      first_action_by: 'razor_plasma_field',
    });

    // 3. Same 1s damage bucket between teams -> opener.side is null and opened_fight is null (unknown is not false).
    const b3 = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      b3.addState(heroState(t, 'razor', 3, 5, { x: 0, y: 0 }));
      b3.addState(heroState(t, 'pudge', 3, 6, { x: 600, y: 0 }));
      b3.addState(heroState(t, 'sniper', 2, 0, { x: 300, y: 0, life_state: t >= 905 ? 2 : 0 }));
      b3.addState(heroState(t, 'rubick', 2, 1, { x: 350, y: 0, life_state: t >= 907 ? 2 : 0 }));
      b3.addState(heroState(t, 'undying', 2, 2, { x: 400, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    b3.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900.2, attacker: 'npc_dota_hero_sniper', attacker_hero: true, target: 'npc_dota_hero_razor', target_hero: true, value: 120 }, 1);
    b3.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900.8, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true, inflictor: 'razor_plasma_field', value: 180 }, 2);
    b3.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true, value: 200 }, 3);
    b3.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true }, 4);
    b3.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true }, 5);
    b3.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_undying', target_hero: true }, 6);
    const r3: any = fightReport(b3.finish({ match_id: 999023 }), { hero: 'razor' });
    expect(r3.fights[0].opener).toEqual({ side: null, hero: null, target: null, at: '15:00', kind: 'damage', by: null });
    expect(r3.fights[0].my_team.initiation_gap.opened_fight).toBeNull();
    expect(r3.fights[0].my_team.initiation_gap.initiator_hit_by_enemy_before).toBeNull();

    // 4. Blanked damage or modifiers keeps opener null; blanked controls or missing lookback state samples keep initiator_controlled_before null (never false).
    expect((fightReport({ ...tr1, damage: undefined }, { hero: 'razor' }) as any).fights[0].opener).toBeNull();
    expect((fightReport({ ...tr1, modifiers: undefined }, { hero: 'razor' }) as any).fights[0].opener).toBeNull();
    const noCtrl: any = fightReport({ ...tr1, controls: undefined }, { hero: 'razor' });
    expect(noCtrl.fights[0].my_team.initiation_gap.initiator_controlled_before).toBeNull();

    // Blank initiator (weaver) alive/x sample at 901s (inside the 3s lookback before Weaver's first action at 903s) -> initiator_controlled_before must stay null, never false.
    const gapLookback: any = structuredClone(tr1);
    const wIdx = gapLookback.heroes.findIndex((h: any) => h.key === 'weaver');
    const gapK = 901 - gapLookback.t0;
    gapLookback.states[wIdx].alive[gapK] = null;
    gapLookback.states[wIdx].x[gapK] = null;
    const rGapLookback: any = fightReport(gapLookback, { hero: 'razor' });
    expect(rGapLookback.fights[0].my_team.initiation_gap.initiator).toBe('weaver');
    expect(rGapLookback.fights[0].my_team.initiation_gap.initiator_controlled_before).toBeNull();

    // 5. Nyx Assassin Spiked Carapace: above-ground activation negates enemy damage and stuns attacker, while burrowed casts actively stun ->
    //    when Spiked Carapace stun/reflected damage is earliest at 900s followed by attacks at 902s, preserve opener ambiguity (never blame Nyx as opener with opened_fight: true).
    const bNyx = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bNyx.addState(heroState(t, 'nyx_assassin', 2, 0, { x: 0, y: 0 }));
      bNyx.addState(heroState(t, 'lion', 2, 1, { x: 900, y: 0 }));
      bNyx.addState(heroState(t, 'lina', 3, 5, { x: 200, y: 0, life_state: t >= 906 ? 2 : 0 }));
      bNyx.addState(heroState(t, 'zuus', 3, 6, { x: 250, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bNyx.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 300, y: 0, life_state: t >= 910 ? 2 : 0 }));
    }
    bNyx.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 900.0, attacker: 'npc_dota_hero_nyx_assassin', target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_nyx_assassin_spiked_carapace_stun', stun_duration: 2.0 }, 1);
    bNyx.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'npc_dota_hero_nyx_assassin', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, inflictor: 'nyx_assassin_spiked_carapace', value: 240 }, 2);
    bNyx.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 300 }, 3);
    bNyx.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_zuus', attacker_hero: true, target: 'npc_dota_hero_nyx_assassin', target_hero: true, value: 300 }, 4);
    bNyx.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 906, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 5);
    bNyx.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_nyx_assassin', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 6);
    bNyx.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 910, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 7);
    const rNyx: any = fightReport(bNyx.finish({ match_id: 999024 }), { hero: 'nyx_assassin' });
    expect(rNyx.fights[0].opener).toEqual({
      side: null,
      hero: null,
      target: null,
      at: '15:00',
      kind: 'control',
      by: null,
    });
    expect(rNyx.fights[0].my_team.initiation_gap).toBeNull();
    expect(rNyx.fights[0].enemy.initiation_gap).toBeNull();

    // When an enemy confirmed hit occurs strictly BEFORE Nyx's Spiked Carapace at 900s (e.g. Zeus at 898s), enemy is cleanly the opener.
    const bNyxAfter = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bNyxAfter.addState(heroState(t, 'nyx_assassin', 2, 0, { x: 0, y: 0 }));
      bNyxAfter.addState(heroState(t, 'lion', 2, 1, { x: 900, y: 0 }));
      bNyxAfter.addState(heroState(t, 'lina', 3, 5, { x: 200, y: 0, life_state: t >= 906 ? 2 : 0 }));
      bNyxAfter.addState(heroState(t, 'zuus', 3, 6, { x: 250, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bNyxAfter.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 300, y: 0, life_state: t >= 910 ? 2 : 0 }));
    }
    bNyxAfter.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 898, attacker: 'npc_dota_hero_zuus', attacker_hero: true, target: 'npc_dota_hero_nyx_assassin', target_hero: true, inflictor: 'zuus_arc_lightning', value: 180 }, 1);
    bNyxAfter.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 900.0, attacker: 'npc_dota_hero_nyx_assassin', target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_nyx_assassin_spiked_carapace_stun', stun_duration: 2.0 }, 2);
    bNyxAfter.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 300 }, 3);
    bNyxAfter.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 906, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 4);
    bNyxAfter.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_nyx_assassin', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 5);
    bNyxAfter.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 910, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 6);
    const rNyxAfter: any = fightReport(bNyxAfter.finish({ match_id: 999025 }), { hero: 'nyx_assassin' });
    expect(rNyxAfter.fights[0].opener).toMatchObject({ side: 'enemy', hero: 'zuus', target: 'nyx_assassin', at: '14:58' });
    expect(rNyxAfter.fights[0].enemy.initiation_gap).toMatchObject({ initiator: 'zuus', opened_fight: true });

    // 6. Partially taunted basic-attack bucket: Duel starts mid-bucket at 900.5 ([900.5, 904]), Razor's forced
    //    attack hits at 900.8 (floored to [900, 901)), and Pudge actively hits at 902 -> Razor must NOT be named
    //    active initiator at 15:00; initiation_gap stays null and opener.side stays null.
    const bPartTaunt = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bPartTaunt.addState(heroState(t, 'razor', 3, 5, { x: 0, y: 0 }));
      bPartTaunt.addState(heroState(t, 'pudge', 3, 6, { x: 1100, y: 0 }));
      bPartTaunt.addState(heroState(t, 'legion_commander', 2, 0, { x: 100, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bPartTaunt.addState(heroState(t, 'rubick', 2, 1, { x: 200, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bPartTaunt.addState(heroState(t, 'undying', 2, 2, { x: 250, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bPartTaunt.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 900.5, attacker: 'npc_dota_hero_legion_commander', target: 'npc_dota_hero_razor', target_hero: true, target_illusion: false, inflictor: 'modifier_legion_commander_duel', stun_duration: 3.5 }, 1);
    bPartTaunt.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900.8, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true, value: 90 }, 2);
    bPartTaunt.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true, inflictor: 'pudge_meat_hook', value: 260 }, 3);
    bPartTaunt.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true }, 4);
    bPartTaunt.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true }, 5);
    bPartTaunt.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_undying', target_hero: true }, 6);
    const trPartTaunt: any = bPartTaunt.finish({ match_id: 999026 });
    const rIdxPart = trPartTaunt.heroes.findIndex((h: any) => h.key === 'razor');
    trPartTaunt.controls[rIdxPart] = { taunted: [[900.5, 904]], silenced: [[900.5, 904]] };
    const rPartTaunt: any = fightReport(trPartTaunt, { hero: 'razor' });
    expect(rPartTaunt.fights[0].my_team.initiation_gap).toBeNull();
    expect(rPartTaunt.fights[0].opener).toMatchObject({ side: null, hero: null, target: null, at: '15:00' });

    // Taunt ending mid-bucket ([897.4, 900.4]): LC clearly opened at 14:57, while Razor's [900, 901) basic attack
    // remains ambiguous vs Pudge's 902 hook -> my_team.initiation_gap stays null.
    const bEndTaunt = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bEndTaunt.addState(heroState(t, 'razor', 3, 5, { x: 0, y: 0 }));
      bEndTaunt.addState(heroState(t, 'pudge', 3, 6, { x: 1100, y: 0 }));
      bEndTaunt.addState(heroState(t, 'legion_commander', 2, 0, { x: 100, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bEndTaunt.addState(heroState(t, 'rubick', 2, 1, { x: 200, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bEndTaunt.addState(heroState(t, 'undying', 2, 2, { x: 250, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bEndTaunt.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 897.4, attacker: 'npc_dota_hero_legion_commander', target: 'npc_dota_hero_razor', target_hero: true, target_illusion: false, inflictor: 'modifier_legion_commander_duel', stun_duration: 3.0 }, 1);
    bEndTaunt.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900.8, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true, value: 90 }, 2);
    bEndTaunt.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true, inflictor: 'pudge_meat_hook', value: 260 }, 3);
    bEndTaunt.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true }, 4);
    bEndTaunt.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true }, 5);
    bEndTaunt.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_undying', target_hero: true }, 6);
    const trEndTaunt: any = bEndTaunt.finish({ match_id: 999027 });
    const rIdxEnd = trEndTaunt.heroes.findIndex((h: any) => h.key === 'razor');
    trEndTaunt.controls[rIdxEnd] = { taunted: [[897.4, 900.4]], silenced: [[897.4, 900.4]] };
    const rEndTaunt: any = fightReport(trEndTaunt, { hero: 'razor' });
    expect(rEndTaunt.fights[0].opener).toMatchObject({ side: 'enemy', hero: 'legion_commander', at: '14:57' });
    expect(rEndTaunt.fights[0].my_team.initiation_gap).toBeNull();

    // 7. Missing controls on the Duel fixture (tr2): deleting trace.controls must NOT declare Razor's 15:01
    //    basic attack voluntary; initiation_gap stays null while LC's logged 15:00 Duel remains the opener.
    const rDuelNoCtrl: any = fightReport({ ...tr2, controls: undefined }, { hero: 'razor' });
    expect(rDuelNoCtrl.fights[0].opener).toMatchObject({ side: 'enemy', hero: 'legion_commander', at: '15:00' });
    expect(rDuelNoCtrl.fights[0].my_team.initiation_gap).toBeNull();

    // 8. Non-damaging opening disable >3s before first damage: Bane Nightmares Axe at 14:56 (896s, no Bane damage),
    //    Axe first deals damage at 15:01 (901s) -> Bane is the opener (not Axe!), and Axe's initiation_gap has
    //    opened_fight: false and initiator_hit_by_enemy_before: true (no contradiction).
    const bNightmare = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bNightmare.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0, controls: { nightmared: t >= 896 && t <= 900 } }));
      bNightmare.addState(heroState(t, 'lion', 2, 1, { x: 1000, y: 0 }));
      bNightmare.addState(heroState(t, 'bane', 3, 5, { x: 200, y: 0 }));
      bNightmare.addState(heroState(t, 'lina', 3, 6, { x: 250, y: 0, life_state: t >= 906 ? 2 : 0 }));
      bNightmare.addState(heroState(t, 'zuus', 3, 7, { x: 300, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bNightmare.addState(heroState(t, 'crystal_maiden', 3, 8, { x: 350, y: 0, life_state: t >= 910 ? 2 : 0 }));
    }
    bNightmare.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 896.0, attacker: 'npc_dota_hero_bane', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_bane_nightmare', stun_duration: 5.0 }, 1);
    bNightmare.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, inflictor: 'axe_battle_hunger', value: 200 }, 2);
    bNightmare.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, inflictor: 'lion_impale', value: 250 }, 3);
    bNightmare.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 906, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 4);
    bNightmare.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 5);
    bNightmare.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 910, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 6);
    const rNightmare: any = fightReport(bNightmare.finish({ match_id: 999028 }), { hero: 'axe' });
    expect(rNightmare.fights[0].opener).toEqual({
      side: 'enemy',
      hero: 'bane',
      target: 'axe',
      at: '14:56',
      kind: 'control',
      by: 'modifier_bane_nightmare',
    });
    expect(rNightmare.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'axe',
      at: '15:01',
      opened_fight: false,
      initiator_hit_by_enemy_before: true,
      initiator_controlled_before: true,
    });

    // 9. Taunt span with 'unobserved_end' (builder emits [897, 904, 'unobserved_end'] when controls vanish mid-taunt):
    //    must NOT classify Razor's 900.8 attack as definitely forced or attribute opener/initiation to Pudge at 15:02.
    const bUnobs = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      const razorControls = t === 897 ? { taunted: true } : t >= 904 ? { taunted: false } : {};
      bUnobs.addState(heroState(t, 'razor', 3, 5, { x: 0, y: 0, controls: razorControls }));
      bUnobs.addState(heroState(t, 'pudge', 3, 6, { x: 1100, y: 0 }));
      bUnobs.addState(heroState(t, 'legion_commander', 2, 0, { x: 100, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bUnobs.addState(heroState(t, 'rubick', 2, 1, { x: 200, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bUnobs.addState(heroState(t, 'undying', 2, 2, { x: 250, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bUnobs.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900.8, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true, value: 90 }, 1);
    bUnobs.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true, inflictor: 'pudge_meat_hook', value: 260 }, 2);
    bUnobs.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true }, 3);
    bUnobs.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true }, 4);
    bUnobs.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_undying', target_hero: true }, 5);
    const trUnobs: any = bUnobs.finish({ match_id: 999029 });
    const rIdxUnobs = trUnobs.heroes.findIndex((h: any) => h.key === 'razor');
    expect(trUnobs.controls[rIdxUnobs].taunted).toEqual([[897, 904, 'unobserved_end']]);
    const rUnobs: any = fightReport(trUnobs, { hero: 'razor' });
    expect(rUnobs.fights[0].opener).toMatchObject({ side: null, hero: null, target: null, at: '15:00' });
    expect(rUnobs.fights[0].my_team.initiation_gap).toBeNull();

    // 10. Control span with 'unobserved_end' starting >3 s before a confirmed voluntary spell cast (895 -> 902):
    //     cannot establish whether the disable lasted into [898, 901], so initiator_controlled_before stays null.
    const bUnobsCtrl = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      const razorControls = t === 895 ? { stunned: true } : t >= 902 ? { stunned: false } : {};
      bUnobsCtrl.addState(heroState(t, 'razor', 3, 5, { x: 0, y: 0, controls: razorControls }));
      bUnobsCtrl.addState(heroState(t, 'pudge', 3, 6, { x: 1100, y: 0 }));
      bUnobsCtrl.addState(heroState(t, 'legion_commander', 2, 0, { x: 100, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bUnobsCtrl.addState(heroState(t, 'rubick', 2, 1, { x: 200, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bUnobsCtrl.addState(heroState(t, 'undying', 2, 2, { x: 250, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bUnobsCtrl.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true, inflictor: 'razor_plasma_field', value: 180 }, 1);
    bUnobsCtrl.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true, inflictor: 'pudge_meat_hook', value: 260 }, 2);
    bUnobsCtrl.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_legion_commander', target_hero: true }, 3);
    bUnobsCtrl.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true }, 4);
    bUnobsCtrl.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_undying', target_hero: true }, 5);
    const trUnobsCtrl: any = bUnobsCtrl.finish({ match_id: 999030 });
    const rIdxUnobsCtrl = trUnobsCtrl.heroes.findIndex((h: any) => h.key === 'razor');
    expect(trUnobsCtrl.controls[rIdxUnobsCtrl].stunned).toEqual([[895, 902, 'unobserved_end']]);
    const rUnobsCtrl: any = fightReport(trUnobsCtrl, { hero: 'razor' });
    expect(rUnobsCtrl.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'razor',
      at: '15:01',
      initiator_controlled_before: null,
    });

    // 11. Opposing team's earliest event has ambiguousTaunt (Razor attacking at 900.8 with taunt [900.5, 904])
    //     while Pudge's side (Radiant) acts confirmed at 902: Pudge's opened_fight must stay null (not false),
    //     whereas adding a confirmed enemy Sniper hit at 901 establishes opened_fight: false.
    const bOppAmb = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bOppAmb.addState(heroState(t, 'pudge', 2, 0, { x: 0, y: 0 }));
      bOppAmb.addState(heroState(t, 'rubick', 2, 1, { x: 800, y: 0 }));
      bOppAmb.addState(heroState(t, 'razor', 3, 5, { x: 100, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bOppAmb.addState(heroState(t, 'sniper', 3, 6, { x: 250, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bOppAmb.addState(heroState(t, 'undying', 3, 7, { x: 300, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bOppAmb.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900.8, attacker: 'npc_dota_hero_razor', attacker_hero: true, target: 'npc_dota_hero_pudge', target_hero: true, value: 90 }, 1);
    bOppAmb.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_razor', target_hero: true, inflictor: 'pudge_meat_hook', value: 260 }, 2);
    bOppAmb.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_rubick', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true, inflictor: 'rubick_fade_bolt', value: 180 }, 3);
    bOppAmb.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_razor', target_hero: true }, 4);
    bOppAmb.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_rubick', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true }, 5);
    bOppAmb.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_undying', target_hero: true }, 6);
    const trOppAmb: any = bOppAmb.finish({ match_id: 999031 });
    const rIdxOppAmb = trOppAmb.heroes.findIndex((h: any) => h.key === 'razor');
    trOppAmb.controls[rIdxOppAmb] = { taunted: [[900.5, 904]], silenced: [[900.5, 904]] };
    const rOppAmb: any = fightReport(trOppAmb, { hero: 'pudge' });
    expect(rOppAmb.fights[0].opener).toMatchObject({ side: null, hero: null, target: null, at: '15:00' });
    expect(rOppAmb.fights[0].enemy.initiation_gap).toBeNull();
    expect(rOppAmb.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'pudge',
      at: '15:02',
      opened_fight: null,
    });

    // Adding a confirmed enemy Sniper hit at 901 (before Pudge's 902) establishes opened_fight: false for Pudge.
    bOppAmb.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_sniper', attacker_hero: true, target: 'npc_dota_hero_rubick', target_hero: true, inflictor: 'sniper_shrapnel', value: 100 }, 7);
    const trOppAmbConfirmed: any = bOppAmb.finish({ match_id: 999032 });
    const rIdxOppAmb2 = trOppAmbConfirmed.heroes.findIndex((h: any) => h.key === 'razor');
    trOppAmbConfirmed.controls[rIdxOppAmb2] = { taunted: [[900.5, 904]], silenced: [[900.5, 904]] };
    const rOppAmbConfirmed: any = fightReport(trOppAmbConfirmed, { hero: 'pudge' });
    expect(rOppAmbConfirmed.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'pudge',
      at: '15:02',
      opened_fight: false,
    });

    // 12. Initiating side applies a non-damaging disable >3 s before first damage (Axe Call at 14:56,
    //     Lina hits Axe at 15:01, Axe attacks at 15:02): opener is my_team Axe at 14:56 AND both sides
    //     compare over the same pre-contact opener window so Axe's side has opened_fight: true and Lina's has false.
    const bEarlyOpen = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bEarlyOpen.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0 }));
      bEarlyOpen.addState(heroState(t, 'lion', 2, 1, { x: 900, y: 0 }));
      bEarlyOpen.addState(heroState(t, 'lina', 3, 5, { x: 100, y: 0, life_state: t >= 907 ? 2 : 0, controls: { taunted: t >= 896 && t <= 899 } }));
      bEarlyOpen.addState(heroState(t, 'zuus', 3, 6, { x: 300, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bEarlyOpen.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 350, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bEarlyOpen.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 896, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_axe_berserkers_call', stun_duration: 3.2 }, 1);
    bEarlyOpen.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_lina', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true, inflictor: 'lina_dragon_slave', value: 220 }, 2);
    bEarlyOpen.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 110 }, 3);
    bEarlyOpen.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true, inflictor: 'lion_impale', value: 240 }, 4);
    bEarlyOpen.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_zuus', attacker_hero: true, target: 'npc_dota_hero_lion', target_hero: true, inflictor: 'zuus_arc_lightning', value: 180 }, 5);
    bEarlyOpen.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 6);
    bEarlyOpen.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 7);
    bEarlyOpen.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 8);
    const rEarlyOpen: any = fightReport(bEarlyOpen.finish({ match_id: 999033 }), { hero: 'axe' });
    expect(rEarlyOpen.fights[0].opener).toEqual({
      side: 'my_team',
      hero: 'axe',
      target: 'lina',
      at: '14:56',
      kind: 'control',
      by: 'modifier_axe_berserkers_call',
    });
    expect(rEarlyOpen.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'axe',
      at: '15:02',
      opened_fight: true,
    });
    expect(rEarlyOpen.fights[0].enemy.initiation_gap).toMatchObject({
      initiator: 'lina',
      at: '15:01',
      opened_fight: false,
    });

    // 13. Deterministic owned summon opens the engagement (Lone Druid's Spirit Bear hits Axe at 15:00 even
    //     while Lone Druid himself stands >2000 units back and is taunted; Axe responds with Battle Hunger at 15:02):
    //     opener is enemy lone_druid at 15:00, Axe has opened_fight: false and initiator_hit_by_enemy_before: true.
    const bBear = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bBear.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0 }));
      bBear.addState(heroState(t, 'lion', 2, 1, { x: 850, y: 0 }));
      bBear.addState(heroState(t, 'lone_druid', 3, 5, { x: 2600, y: 0, controls: { taunted: t >= 899 && t <= 903 } }));
      bBear.addState(heroState(t, 'lina', 3, 6, { x: 200, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bBear.addState(heroState(t, 'zuus', 3, 7, { x: 250, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bBear.addState(heroState(t, 'crystal_maiden', 3, 8, { x: 300, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bBear.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'npc_dota_lone_druid_bear4', attacker_hero: false, target: 'npc_dota_hero_axe', target_hero: true, value: 140 }, 1);
    bBear.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, inflictor: 'axe_battle_hunger', value: 180 }, 2);
    bBear.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true, inflictor: 'lion_impale', value: 240 }, 3);
    bBear.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 4);
    bBear.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 5);
    bBear.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 6);
    const rBear: any = fightReport(bBear.finish({ match_id: 999034 }), { hero: 'axe' });
    expect(rBear.fights[0].opener).toEqual({
      side: 'enemy',
      hero: 'lone_druid',
      target: 'axe',
      at: '15:00',
      kind: 'damage',
      by: 'attack',
    });
    expect(rBear.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'axe',
      at: '15:02',
      opened_fight: false,
      initiator_hit_by_enemy_before: true,
    });

    // 14. Opening disable on a nearby zero-damage target who retreats without joining took_part
    //     (Lion Hexes Sniper at 14:59, Sniper retreats without exchanging damage, Lina hits Lion at 15:01,
    //     Lion responds at 15:02): opener is my_team Lion at 14:59, Lion opened_fight: true, Lina opened_fight: false.
    const bHexTarget = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bHexTarget.addState(heroState(t, 'lion', 2, 0, { x: 0, y: 0 }));
      bHexTarget.addState(heroState(t, 'axe', 2, 1, { x: 800, y: 0 }));
      bHexTarget.addState(heroState(t, 'sniper', 3, 5, { x: 150, y: 0 }));
      bHexTarget.addState(heroState(t, 'lina', 3, 6, { x: 200, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bHexTarget.addState(heroState(t, 'zuus', 3, 7, { x: 250, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bHexTarget.addState(heroState(t, 'crystal_maiden', 3, 8, { x: 300, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bHexTarget.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 899, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_sniper', target_hero: true, target_illusion: false, inflictor: 'modifier_lion_voodoo', stun_duration: 2.5 }, 1);
    bHexTarget.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_lina', attacker_hero: true, target: 'npc_dota_hero_lion', target_hero: true, inflictor: 'lina_dragon_slave', value: 210 }, 2);
    bHexTarget.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, inflictor: 'lion_impale', value: 240 }, 3);
    bHexTarget.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true, inflictor: 'axe_battle_hunger', value: 180 }, 4);
    bHexTarget.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_zuus', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true, inflictor: 'zuus_arc_lightning', value: 160 }, 5);
    bHexTarget.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 6);
    bHexTarget.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 7);
    bHexTarget.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 8);
    const rHexTarget: any = fightReport(bHexTarget.finish({ match_id: 999035 }), { hero: 'lion' });
    expect(rHexTarget.fights[0].enemy.took_part).not.toContain('sniper');
    expect(rHexTarget.fights[0].opener).toEqual({
      side: 'my_team',
      hero: 'lion',
      target: 'sniper',
      at: '14:59',
      kind: 'control',
      by: 'modifier_lion_voodoo',
    });
    expect(rHexTarget.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'lion',
      at: '15:02',
      opened_fight: true,
    });
    expect(rHexTarget.fights[0].enemy.initiation_gap).toMatchObject({
      initiator: 'lina',
      at: '15:01',
      opened_fight: false,
    });

    // 15. Unresolved player-controlled unit (Sniper illusion, or summon in a Rubick match) hits Axe at 15:00
    //     before Axe responds with Battle Hunger at 15:02: preserve uncertainty (opener.side/hero null,
    //     opened_fight null, initiator_hit_by_enemy_before null) rather than naming Axe as confirmed opener.
    const bIllu = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bIllu.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0 }));
      bIllu.addState(heroState(t, 'lion', 2, 1, { x: 850, y: 0 }));
      bIllu.addState(heroState(t, 'sniper', 3, 5, { x: 200, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bIllu.addState(heroState(t, 'lina', 3, 6, { x: 250, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bIllu.addState(heroState(t, 'zuus', 3, 7, { x: 300, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bIllu.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'npc_dota_hero_sniper', attacker_hero: true, attacker_illusion: true, target: 'npc_dota_hero_axe', target_hero: true, value: 65 }, 1);
    bIllu.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true, inflictor: 'axe_battle_hunger', value: 180 }, 2);
    bIllu.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, inflictor: 'lion_impale', value: 240 }, 3);
    bIllu.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true }, 4);
    bIllu.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 5);
    bIllu.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 6);
    const rIllu: any = fightReport(bIllu.finish({ match_id: 999036 }), { hero: 'axe' });
    expect(rIllu.fights[0].opener).toEqual({
      side: null,
      hero: null,
      target: null,
      at: '15:00',
      kind: 'damage',
      by: null,
    });
    expect(rIllu.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'axe',
      at: '15:02',
      opened_fight: null,
      initiator_hit_by_enemy_before: null,
    });

    // Same uncertainty preservation for an ownership-ambiguous summon in a Rubick match (Beastmaster Boar at 15:00).
    const bRubickBoar = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bRubickBoar.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0 }));
      bRubickBoar.addState(heroState(t, 'rubick', 2, 1, { x: 850, y: 0 }));
      bRubickBoar.addState(heroState(t, 'beastmaster', 3, 5, { x: 200, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bRubickBoar.addState(heroState(t, 'lina', 3, 6, { x: 250, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bRubickBoar.addState(heroState(t, 'zuus', 3, 7, { x: 300, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bRubickBoar.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'npc_dota_beastmaster_boar_4', attacker_hero: false, target: 'npc_dota_hero_axe', target_hero: true, value: 80 }, 1);
    bRubickBoar.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_beastmaster', target_hero: true, inflictor: 'axe_battle_hunger', value: 180 }, 2);
    bRubickBoar.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_rubick', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, inflictor: 'rubick_fade_bolt', value: 240 }, 3);
    bRubickBoar.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_beastmaster', target_hero: true }, 4);
    bRubickBoar.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_rubick', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 5);
    bRubickBoar.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 6);
    const rRubickBoar: any = fightReport(bRubickBoar.finish({ match_id: 999037 }), { hero: 'axe' });
    expect(rRubickBoar.fights[0].opener).toMatchObject({ side: null, hero: null, target: null, at: '15:00' });
    expect(rRubickBoar.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'axe',
      at: '15:02',
      opened_fight: null,
      initiator_hit_by_enemy_before: null,
    });

    // 16. Missing/unknown damage attacker (`dota_unknown` -> -1) hits Axe at 15:00 before Axe responds at 15:02:
    //     preserve uncertainty (opener.side/hero null, opened_fight null, initiator_hit_by_enemy_before null).
    const bUnkAtt = createTraceBuilder();
    for (let t = 890; t <= 920; t += 1) {
      bUnkAtt.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0 }));
      bUnkAtt.addState(heroState(t, 'lion', 2, 1, { x: 850, y: 0 }));
      bUnkAtt.addState(heroState(t, 'sniper', 3, 5, { x: 200, y: 0, life_state: t >= 907 ? 2 : 0 }));
      bUnkAtt.addState(heroState(t, 'lina', 3, 6, { x: 250, y: 0, life_state: t >= 908 ? 2 : 0 }));
      bUnkAtt.addState(heroState(t, 'zuus', 3, 7, { x: 300, y: 0, life_state: t >= 909 ? 2 : 0 }));
    }
    bUnkAtt.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'dota_unknown', attacker_hero: false, target: 'npc_dota_hero_axe', target_hero: true, value: 90 }, 1);
    bUnkAtt.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true, inflictor: 'axe_battle_hunger', value: 180 }, 2);
    bUnkAtt.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, inflictor: 'lion_impale', value: 240 }, 3);
    bUnkAtt.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_sniper', target_hero: true }, 4);
    bUnkAtt.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 5);
    bUnkAtt.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 6);
    const rUnkAtt: any = fightReport(bUnkAtt.finish({ match_id: 999038 }), { hero: 'axe' });
    expect(rUnkAtt.fights[0].opener).toMatchObject({ side: null, hero: null, target: null, at: '15:00' });
    expect(rUnkAtt.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'axe',
      at: '15:02',
      opened_fight: null,
      initiator_hit_by_enemy_before: null,
    });

    // 17. Potentially dominated neutral creep (enemy Chen present, Centaur Khan hits Axe at 15:00 before Axe's 15:02)
    //     preserves uncertainty; whereas in a match with no enemy creep control, wild Centaur Khan is environmental.
    const makeNeutralTrace = (enemyHero: string, matchId: number) => {
      const b = createTraceBuilder();
      for (let t = 890; t <= 920; t += 1) {
        b.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0 }));
        b.addState(heroState(t, 'lion', 2, 1, { x: 850, y: 0 }));
        b.addState(heroState(t, enemyHero, 3, 5, { x: 200, y: 0, life_state: t >= 907 ? 2 : 0 }));
        b.addState(heroState(t, 'lina', 3, 6, { x: 250, y: 0, life_state: t >= 908 ? 2 : 0 }));
        b.addState(heroState(t, 'zuus', 3, 7, { x: 300, y: 0, life_state: t >= 909 ? 2 : 0 }));
      }
      b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 900, attacker: 'npc_dota_neutral_centaur_khan', attacker_hero: false, target: 'npc_dota_hero_axe', target_hero: true, value: 75 }, 1);
      b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 902, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: `npc_dota_hero_${enemyHero}`, target_hero: true, inflictor: 'axe_battle_hunger', value: 180 }, 2);
      b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 903, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, inflictor: 'lion_impale', value: 240 }, 3);
      b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: `npc_dota_hero_${enemyHero}`, target_hero: true }, 4);
      b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 908, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 5);
      b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 6);
      return fightReport(b.finish({ match_id: matchId }), { hero: 'axe' });
    };
    const rChenNeutral: any = makeNeutralTrace('chen', 999039);
    expect(rChenNeutral.fights[0].opener).toMatchObject({ side: null, hero: null, target: null, at: '15:00' });
    expect(rChenNeutral.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'axe',
      at: '15:02',
      opened_fight: null,
      initiator_hit_by_enemy_before: null,
    });
    const rWildNeutral: any = makeNeutralTrace('sniper', 999040);
    expect(rWildNeutral.fights[0].opener).toMatchObject({ side: 'my_team', hero: 'axe', target: 'sniper', at: '15:02' });
    expect(rWildNeutral.fights[0].my_team.initiation_gap).toMatchObject({
      initiator: 'axe',
      at: '15:02',
      opened_fight: true,
      initiator_hit_by_enemy_before: false,
    });
  });
});

describe('PR-08: 5v5 draft team_structure & bracket-aware prompt', () => {
  it('derives BKB-piercing spells, melee/ranged counts, attributes, and damage profile from Valve patch data', () => {
    const pd = patchForGame(9100904020, null);
    const s: any = buildTeamStructure(['axe', 'beastmaster', 'lion', 'lina', 'sven'], pd, 'en');
    expect(s.melee_count).toBe(3); // axe, beastmaster, sven
    expect(s.ranged_count).toBe(2); // lion, lina
    expect(s.bkb_piercing_abilities.map((a: any) => a.ability)).toEqual(expect.arrayContaining([
      'axe_berserkers_call',
      'axe_culling_blade',
      'beastmaster_primal_roar',
    ]));
    // Passive cleave is excluded from bkb_piercing_abilities.
    expect(s.bkb_piercing_abilities.map((a: any) => a.ability)).not.toContain('sven_great_cleave');
    expect(s.damage_profile_abilities.magical).toBeGreaterThan(0);

    // Hidden-flagged active/Scepter piercing spells (Sun Strike, Walrus Kick, Tree Volley) are retained.
    const hiddenCheck: any = buildTeamStructure(['invoker', 'tusk', 'tiny'], pd, 'en');
    expect(hiddenCheck.bkb_piercing_abilities).toEqual(expect.arrayContaining([
      expect.objectContaining({ hero: 'invoker', ability: 'invoker_sun_strike' }),
      expect.objectContaining({ hero: 'tusk', ability: 'tusk_walrus_kick', granted_by: 'scepter' }),
      expect.objectContaining({ hero: 'tiny', ability: 'tiny_tree_channel', granted_by: 'scepter' }),
    ]));

    // Unknown hero keeps aggregate counts null (unknown is not false).
    const unk: any = buildTeamStructure(['axe', 'not_a_real_hero'], pd, 'en');
    expect(unk.melee_count).toBeNull();
    expect(unk.ranged_count).toBeNull();
    expect(unk.primary_attributes).toBeNull();
    expect(unk.bkb_piercing_abilities).toBeNull();
    expect(unk.missing_hero_metadata).toEqual(['not_a_real_hero']);

    // Wired cleanly into draft_report.
    const tr = buildFightMicroTrace();
    const dr: any = draftReport(tr, { hero: 'axe' }, { lang: 'zh' });
    expect(dr.team_structure.my_team.melee_count).toBe(1);
    expect(dr.team_structure.my_team.ranged_count).toBe(1);
    expect(dr.team_structure.my_team.bkb_piercing_abilities.some((a: any) => a.ability === 'axe_berserkers_call')).toBe(true);
    expect(dr.team_structure.enemy.ranged_count).toBe(3);
  });

  it('includes concise bracket-aware coaching guidance in deepReviewSystem', () => {
    const sys = deepReviewSystem('zh');
    expect(sys).toContain('Bracket & game-state calibration');
    expect(sys).toContain('match_brief.bracket');
  });
});
