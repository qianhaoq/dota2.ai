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
      nearest_ally_dist: 1500,
      furthest_ally_dist: 1500,
      allies_within_1200: 0,
      other_allies_in_fight: 1,
    });
    // [900, 903] and [901, 903.5] -> applied 5.5s, union 3.5s -> overlap 2.0s.
    expect(f.my_team.stun_overlap_seconds).toBe(2);
    expect(f.me_in_fight.bkb_timing).toEqual({
      held: true,
      activated: true,
      clock: '15:02',
      hp_pct_at_bkb: 60,
      delay_from_first_enemy_damage_s: 2,
    });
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
