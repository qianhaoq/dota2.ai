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
    expect(sys).toContain('Bracket-aware coaching');
    expect(sys).toContain('match_brief.bracket');
  });
});
