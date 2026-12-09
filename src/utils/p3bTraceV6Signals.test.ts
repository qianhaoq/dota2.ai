import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  ANTI_HEAL_MODIFIER,
  BREAK_MODIFIER,
  DEFENSIVE_MODIFIER,
  createTraceBuilder,
  deathContext,
  itemTimeline,
  linkHeroNames,
} from '../../packages/review-engine/src/trace/index.js';
import { roshanReport } from '../../lib/agent/roshanReport.js';
import { macroReport } from '../../lib/agent/macroReport.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { isReplayRecordRef } from '../../lib/agent/refRegistry.js';
import { renderMacroCard } from '../agent/evidence/MacroCards';
import { pickLang } from '../agent/evidence/shared';

const legacyTrace = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);

const heroRow = (t: number, hero: string, team: number, slot: number, extra: Record<string, unknown> = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: slot,
  x: team === 2 ? -4000 : 4000,
  y: team === 2 ? -4000 : 4000,
  hp: 1000,
  max_hp: 1000,
  mana: 500,
  level: 14,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

function renderEvidence(data: any, lang: 'en' | 'zh' | 'ru' | 'es' = 'zh') {
  return renderToStaticMarkup(
    React.createElement(
      React.Fragment,
      null,
      renderMacroCard({
        data,
        r: data.record,
        lang,
        t: (tri: any) => pickLang(tri, lang),
        N: (k: string | null | undefined) => (k ? (data.names?.[k] ?? k) : ''),
        doingOf: () => '',
      }),
    ),
  );
}

describe('P3-B Trace v6 signals: neutral slots, expanded modifiers, smokes, Tormentor & TP telemetry', () => {
  it('separates neutral artifact (slot 16) and enchantment (slot 17) while keeping items backward-compatible', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 900; t += 10) {
      const items: Array<Record<string, unknown>> = [
        { name: 'item_blink', slot: 0, cooldown: 0 },
      ];
      if (t >= 420 && t <= 840) {
        items.push({ name: 'item_spark_of_courage', slot: 16, cooldown: 0 });
        items.push({ name: 'item_enhancement_brawny', slot: 17, cooldown: 0 });
      }
      if (t >= 850) {
        items.push({ name: 'item_paladin_sword', slot: 16, cooldown: 0 });
        items.push({ name: 'item_enhancement_quickened', slot: 17, cooldown: 0 });
      }
      b.addState(heroRow(t, 'axe', 2, 0, { items }));
      b.addState(heroRow(t, 'lina', 3, 5));
    }
    const tr = b.finish({ match_id: 9001, extractor: { trace_version: 6 } });
    expect(tr.source.trace_v6_signals).toBe(true);
    expect(Array.isArray(tr.neutral_items)).toBe(true);
    expect(Object.keys(tr.neutral_items[0].artifacts)).toEqual(['item_spark_of_courage', 'item_paladin_sword']);
    expect(Object.keys(tr.neutral_items[0].enchantments)).toEqual(['item_enhancement_brawny', 'item_enhancement_quickened']);
    // Backward compatibility: both slots remain inside `trace.items`.
    expect(tr.items[0].item_spark_of_courage).toBeDefined();
    expect(tr.items[0].item_enhancement_brawny).toBeDefined();

    const tl: any = itemTimeline(tr, { hero: 'axe' });
    expect(tl.neutral_items).toEqual({
      artifacts: [
        expect.objectContaining({ item: 'spark_of_courage', first_held: { t: 420, clock: '7:00' }, held_at_end: false }),
        expect.objectContaining({ item: 'paladin_sword', first_held: { t: 850, clock: '14:10' }, held_at_end: true }),
      ],
      enchantments: [
        expect.objectContaining({ item: 'enhancement_brawny', first_held: { t: 420, clock: '7:00' }, held_at_end: false }),
        expect.objectContaining({ item: 'enhancement_quickened', first_held: { t: 850, clock: '14:10' }, held_at_end: true }),
      ],
    });

    // Blanked source: without slot 16/17 and without v6 extractor, `neutral_items` is absent (never fabricated).
    const bBlank = createTraceBuilder();
    for (let t = 0; t <= 120; t += 10) {
      bBlank.addState(heroRow(t, 'axe', 2, 0, { items: [{ name: 'item_blink', slot: 0, cooldown: 0 }] }));
      bBlank.addState(heroRow(t, 'lina', 3, 5));
    }
    const trBlank = bBlank.finish({ match_id: 9002 });
    expect(trBlank.neutral_items).toBeUndefined();
    const tlBlank: any = itemTimeline(trBlank, { hero: 'axe' });
    expect('neutral_items' in tlBlank).toBe(false);

    // Null hero entry stays null (Unknown is not false).
    const trPartial = { ...tr, neutral_items: [null, tr.neutral_items[1]] };
    expect((itemTimeline(trPartial, { hero: 'axe' }) as any).neutral_items).toBeNull();
  });

  it('tracks expanded defensive (d), break (b), and anti-heal (h) modifiers accurately in death_context', () => {
    expect(DEFENSIVE_MODIFIER.has('modifier_dazzle_shallow_grave')).toBe(true);
    expect(DEFENSIVE_MODIFIER.has('modifier_item_pavise_shield')).toBe(true);
    expect(BREAK_MODIFIER.has('modifier_hoodwink_sharpshooter_debuff')).toBe(true);
    expect(BREAK_MODIFIER.has('modifier_viper_nethertoxin')).toBe(false);
    expect(BREAK_MODIFIER.has('modifier_shadow_demon_purge_slow')).toBe(false);
    expect(ANTI_HEAL_MODIFIER.has('modifier_ice_blast')).toBe(true);
    expect(ANTI_HEAL_MODIFIER.has('modifier_item_spirit_vessel_damage')).toBe(true);
    expect(ANTI_HEAL_MODIFIER.has('modifier_item_shivas_guard_aura')).toBe(false);

    const b = createTraceBuilder();
    for (let t = 580; t <= 615; t += 1) {
      b.addState(heroRow(t, 'axe', 2, 0, { life_state: t >= 600 && t <= 610 ? 2 : 0, hp: t >= 600 ? 0 : 800 }));
      b.addState(heroRow(t, 'dazzle', 2, 1));
      b.addState(heroRow(t, 'hoodwink', 3, 5));
      b.addState(heroRow(t, 'ancient_apparition', 3, 6));
      b.addState(heroRow(t, 'shadow_demon', 3, 7));
    }
    // Ally Shallow Grave -> 'd'
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 593, attacker: 'npc_dota_hero_dazzle', attacker_team: 2, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, inflictor: 'modifier_dazzle_shallow_grave' }, 1);
    // Enemy Hoodwink Sharpshooter Break -> 'b'
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 594, attacker: 'npc_dota_hero_hoodwink', attacker_team: 3, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, inflictor: 'modifier_hoodwink_sharpshooter_debuff' }, 2);
    // Enemy Ice Blast Anti-Heal -> 'h'
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 595, attacker: 'npc_dota_hero_ancient_apparition', attacker_team: 3, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, inflictor: 'modifier_ice_blast' }, 3);
    // Enemy Doom with silence: true -> stays control 's', AND still surfaces in anti_heal_modifiers_in_window!
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 596, attacker: 'npc_dota_hero_ancient_apparition', attacker_team: 3, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, silence: true, inflictor: 'modifier_doom_bringer_doom' }, 4);
    // Enemy offensive Disruption with stun_duration -> MUST stay enemy control 't' (NOT friendly save 'd')!
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 597, attacker: 'npc_dota_hero_shadow_demon', attacker_team: 3, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, stun_duration: 2.5, inflictor: 'modifier_shadow_demon_disruption' }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 598, attacker: 'npc_dota_hero_hoodwink', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, value: 800 }, 6);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 600, attacker: 'npc_dota_hero_hoodwink', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false }, 7);

    const tr = b.finish({ match_id: 9003 });
    const disruptionRow = tr.modifiers.find((m: any) => tr.names[m[2]] === 'modifier_shadow_demon_disruption');
    expect(disruptionRow?.[6]).toBe('t');
    const iceBlastRow = tr.modifiers.find((m: any) => tr.names[m[2]] === 'modifier_ice_blast');
    expect(iceBlastRow?.[6]).toBe('h');

    const dc: any = deathContext(tr, { hero: 'axe', index: 1 });
    const d0 = dc.deaths[0];
    expect(d0.defensive_modifiers_in_window.map((x: any) => x.modifier)).toContain('modifier_dazzle_shallow_grave');
    expect(d0.defensive_modifiers_in_window.map((x: any) => x.modifier)).not.toContain('modifier_shadow_demon_disruption');
    expect(d0.break_modifiers_in_window.map((x: any) => x.modifier)).toContain('modifier_hoodwink_sharpshooter_debuff');
    expect(d0.anti_heal_modifiers_in_window.map((x: any) => x.modifier)).toEqual(
      expect.arrayContaining(['modifier_ice_blast', 'modifier_doom_bringer_doom']),
    );
    expect(d0.controls_on_me.map((x: any) => x.modifier)).toEqual(
      expect.arrayContaining(['modifier_doom_bringer_doom', 'modifier_shadow_demon_disruption']),
    );

    // Blanked modifiers -> none of these optional fields appear.
    const trNoMods = { ...tr, modifiers: [] };
    const dcBlank: any = (deathContext(trNoMods, { hero: 'axe', index: 1 }) as any).deaths[0];
    expect(dcBlank.defensive_modifiers_in_window).toBeUndefined();
    expect(dcBlank.break_modifiers_in_window).toBeUndefined();
    expect(dcBlank.anti_heal_modifiers_in_window).toBeUndefined();
  });

  it('derives smoke trajectory and factual end_cause (and keeps end_cause null when enemy positions are unsampled)', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 1200; t += 1) {
      // Sample around 4 distinct smokes (100, 300, 500, 700, 900)
      const active = (t >= 95 && t <= 145)
        || (t >= 295 && t <= 360)
        || (t >= 495 && t <= 530)
        || (t >= 695 && t <= 730)
        || (t >= 895 && t <= 930);
      if (!active && t % 60 !== 0) continue;
      // Smoke 1 (100->112): Axe moves from Radiant base (-5500,-5500) to mid river (0,0), Lina stands at (500,0) -> proximity_to_enemy_hero (500 <= 1050)
      // Smoke 2 (300->350): Caster Lion stays far from Lina (5000 units away) for 50s -> natural_expiry
      // Smoke 3 (500->510): Axe casts a spell at 509 (does NOT break smoke) then attacks Lina at 510 -> attack
      // Smoke 4 (700->710): Axe casts only a spell at 710, Lina is far -> unknown (null, NEVER misclassified as attack!)
      // Smoke 5 (900->912): Lina position is blanked (null) at 912 -> unknown (null, NEVER guesses proximity!)
      const axeX = t >= 108 && t <= 120 ? 0 : -5500;
      const axeY = t >= 108 && t <= 120 ? 0 : -5500;
      const linaX = t >= 108 && t <= 120 ? 500 : t >= 895 && t <= 930 ? null : 5000;
      const linaY = t >= 108 && t <= 120 ? 0 : t >= 895 && t <= 930 ? null : 5000;
      b.addState(heroRow(t, 'axe', 2, 0, { x: axeX, y: axeY }));
      b.addState(heroRow(t, 'lion', 2, 1, { x: -5000, y: -5000 }));
      b.addState(heroRow(t, 'lina', 3, 5, { x: linaX, y: linaY }));
    }
    // Smoke 1: proximity_to_enemy_hero
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 100, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 112, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 2);
    // Smoke 2: natural_expiry (50s caster)
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 300, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_lion', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 3);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 350, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_lion', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 4);
    // Smoke 3: basic attack breaks smoke
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 500, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 510, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'dota_unknown', value: 120 }, 6);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 510, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 7);
    // Smoke 4: spell cast only -> end_cause must remain null
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 700, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 8);
    b.addEvent({ type: 'DOTA_COMBATLOG_ABILITY', t: 710, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_lina', inflictor: 'axe_battle_hunger' }, 9);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 710, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 10);
    // Smoke 5: enemy position unsampled -> end_cause must remain null
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 900, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 11);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 912, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 12);

    const tr = b.finish({ match_id: 9004 });
    expect(tr.smoke_events.map((s: any) => s.end_cause)).toEqual([
      'proximity_to_enemy_hero',
      'natural_expiry',
      'attack',
      null,
      null,
    ]);
    expect(tr.smoke_events[0].start_xy).toEqual([-5500, -5500]);
    expect(tr.smoke_events[0].end_xy).toEqual([0, 0]);

    const mr: any = macroReport(tr, { hero: 'axe' });
    expect(mr.smokes[0]).toMatchObject({ end_cause: 'proximity_to_enemy_hero' });
    expect(mr.smokes[0].start_place).toEqual(expect.any(String));
    expect(mr.smokes[0].end_place).toEqual(expect.any(String));
    expect(mr.smokes[1].end_cause).toBe('natural_expiry');
    expect(mr.smokes[2].end_cause).toBe('attack');
    expect(mr.smokes[3].end_cause).toBeNull();
    expect(mr.smokes[4].end_cause).toBeNull();

    const smokeCard = renderEvidence(resolveRef(tr, 'macro:axe:smoke:1', { hero: 'axe', lang: 'zh' }), 'zh');
    expect(smokeCard).toContain('接近敌方英雄');
  });

  it('tracks Tormentor attempt damage and factual Shard attribution (strictly null when bought or ambiguous)', () => {
    const b = createTraceBuilder();
    for (let t = 1190; t <= 1830; t += 1) {
      if (t > 1220 && t < 1805 && t % 60 !== 0) continue;
      b.addState(heroRow(t, 'axe', 2, 0));
      b.addState(heroRow(t, 'lion', 2, 1));
      b.addState(heroRow(t, 'lina', 3, 5));
      b.addState(heroRow(t, 'pudge', 3, 6));
    }
    // Tormentor #1 at 1205s: Axe + Lion hit it, Lion receives modifier_item_aghanims_shard at 1205.5s (no purchase) -> shard_recipient = 'lion'.
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1198, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_miniboss', value: 1800 }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1202, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_miniboss', value: 600 }, 2);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1205, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_miniboss', target_hero: false }, 3);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 1205.5, target: 'npc_dota_hero_lion', target_hero: true, target_illusion: false, inflictor: 'modifier_item_aghanims_shard' }, 4);

    // Tormentor #2 at 1818s: Dire kills it, Lina buys Shard from shop at 1817s (must NOT be attributed as Tormentor Shard!)
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 1815, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_miniboss', value: 2500 }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_PURCHASE', t: 1817, target: 'npc_dota_hero_lina', value_name: 'item_aghanims_shard' }, 6);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1818, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, attacker_team: 3, target: 'npc_dota_miniboss', target_hero: false }, 7);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 1818.2, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_item_aghanims_shard' }, 8);

    const tr = b.finish({ match_id: 9005 });
    expect(tr.tormentor_damage.length).toBe(3);
    expect(tr.tormentor_shards).toEqual([
      { t: 1205, team: 2, shard_recipient: 'lion', shard_source: 'modifier_item_aghanims_shard' },
      { t: 1818, team: 3, shard_recipient: null, shard_source: null },
    ]);

    const rr: any = roshanReport(tr, { hero: 'axe' });
    expect(rr.tormentors[0]).toMatchObject({
      ref: 'roshan:axe:t1',
      taken_by: 'my_team',
      killed_by: 'axe',
      shard_recipient: 'lion',
      shard_source: 'modifier_item_aghanims_shard',
      attempt: {
        heroes_hitting: [
          { hero: 'axe', damage: 1800 },
          { hero: 'lion', damage: 600 },
        ],
        other_side_hitting: [],
        i_hit_it: true,
      },
    });
    expect(rr.tormentors[1].shard_recipient).toBeNull();

    const tCard = renderEvidence(resolveRef(tr, 'roshan:axe:t1', { hero: 'axe', lang: 'zh' }), 'zh');
    expect(tCard).toContain('魔晶归属');

    // Blanked source: removing tormentor_damage / tormentor_shards preserves legacy Tormentor shape cleanly.
    const trBlank = { ...tr, tormentor_damage: undefined, tormentor_shards: undefined };
    const rrBlank: any = roshanReport(trBlank, { hero: 'axe' });
    expect(rrBlank.tormentors[0].attempt).toBeUndefined();
    expect(rrBlank.tormentors[0].shard_recipient).toBeUndefined();
  });

  it('tracks TP completion and interrupts (stun/root/death, NEVER silence) and resolves macro:<hero>:tp:<n>', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 500; t += 1) {
      const relevant = (t >= 95 && t <= 120)
        || (t >= 195 && t <= 220)
        || (t >= 295 && t <= 320)
        || (t >= 395 && t <= 420);
      if (!relevant && t % 60 !== 0) continue;
      // TP 1 (t=100): Axe teleports from (-5000,-5000) to (3000,3000) at t=103 -> completed
      // TP 2 (t=200): Axe starts TP, gets stunned by Lina at t=201.5, stays at (-5000,-5000) -> interrupted (stun)
      // TP 3 (t=300): Axe starts TP, gets rooted by Crystal Maiden at t=301.2, stays at (-5000,-5000) -> interrupted (root)
      // TP 4 (t=400): Lina starts TP, gets ONLY silenced at t=401 (silence does NOT cancel TP!), stays put -> outcome null
      const axeX = t >= 103 && t <= 120 ? 3000 : -5000;
      const axeY = t >= 103 && t <= 120 ? 3000 : -5000;
      b.addState(heroRow(t, 'axe', 2, 0, { x: axeX, y: axeY }));
      b.addState(heroRow(t, 'lina', 3, 5, { x: 4000, y: 4000 }));
      b.addState(heroRow(t, 'crystal_maiden', 3, 6, { x: 4100, y: 4100 }));
    }
    // TP 1: completed
    b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 100, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'item_tpscroll' }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 100, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 2);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 103, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 3);
    // TP 2: stun interrupted
    b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 200, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'item_tpscroll' }, 4);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 200, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 201.5, attacker: 'npc_dota_hero_lina', attacker_team: 3, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, stun_duration: 1.6, inflictor: 'modifier_lina_light_strike_array' }, 6);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 201.6, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 7);
    // TP 3: root interrupted
    b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 300, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'item_travel_boots' }, 8);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 300, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 9);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 301.2, attacker: 'npc_dota_hero_crystal_maiden', attacker_team: 3, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, root: true, inflictor: 'modifier_crystal_maiden_frostbite' }, 10);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 301.3, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 11);
    // TP 4: enemy silence only (must stay outcome: null, NEVER interrupted!)
    b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 400, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, inflictor: 'item_tpscroll' }, 12);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 400, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 13);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 401, attacker: 'npc_dota_hero_axe', attacker_team: 2, target: 'npc_dota_hero_lina', target_team: 3, target_hero: true, target_illusion: false, silence: true, inflictor: 'modifier_orchid_malevolence_debuff' }, 14);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 401.5, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 15);

    const tr = b.finish({ match_id: 9006 });
    expect(tr.tp_events).toHaveLength(4);
    expect(tr.tp_events[0]).toMatchObject({ hero: 'axe', outcome: 'completed', to_xy: [3000, 3000] });
    expect(tr.tp_events[1]).toMatchObject({ hero: 'axe', outcome: 'interrupted', interrupted_by: 'lina', interrupt_cause: 'stun' });
    expect(tr.tp_events[2]).toMatchObject({ hero: 'axe', outcome: 'interrupted', interrupted_by: 'crystal_maiden', interrupt_cause: 'root' });
    expect(tr.tp_events[3]).toMatchObject({ hero: 'lina', outcome: null, interrupted_by: null });

    const mr: any = macroReport(tr, { hero: 'axe' });
    expect(mr.my_team_tps_total).toBe(3);
    expect(mr.my_team_tps_interrupted).toBe(2);
    expect(mr.enemy_tps_total).toBe(1);
    // Because enemy has 1 unknown-outcome TP, total enemy interrupted count MUST stay null (Unknown is not false).
    expect(mr.enemy_tps_interrupted).toBeNull();
    expect(mr.enemy_tps_outcome_unknown).toBe(1);
    expect(mr.interrupted_tps).toHaveLength(2);
    expect(mr.interrupted_tps[0]).toMatchObject({ ref: 'macro:axe:tp:1', hero: 'axe', interrupted_by: 'lina', interrupt_cause: 'stun' });

    expect(isReplayRecordRef('macro:axe:tp:1')).toBe(true);
    const ev = resolveRef(tr, 'macro:axe:tp:1', { hero: 'axe', lang: 'zh' });
    expect(ev?.record).toMatchObject({ ref: 'macro:axe:tp:1', interrupted_by: 'lina' });
    const tpCardZh = renderEvidence(ev, 'zh');
    expect(tpCardZh).toContain('TP 被打断');
    const tpCardEn = renderEvidence(resolveRef(tr, 'macro:axe:tp:1', { hero: 'axe', lang: 'en' }), 'en');
    expect(tpCardEn).toContain('TP interrupted');
  });

  it('Codex P1 regressions: strict causality and unconditional mechanics across TP, Tormentor, Smoke, and Break', () => {
    const b = createTraceBuilder();
    for (let t = 95; t <= 1215; t += 1) {
      const relevant = (t >= 95 && t <= 125)
        || (t >= 200 && t <= 225)
        || (t >= 295 && t <= 335)
        || (t >= 1195 && t <= 1215);
      if (!relevant && t % 60 !== 0) continue;

      // 1) Cancelled TP at 100.2s followed by walking at 550 u/s (100->103s reaches +1650 units): must stay outcome: null.
      // 2) Short-distance TP 200->203s (relocates 1000 units at 203s) + death at 203.4s: must stay outcome: null (NOT interrupted!).
      let axeX = -5000;
      let axeY = -5000;
      if (t >= 100 && t <= 105) axeX = -5000 + (t - 100) * 550;
      else if (t >= 203 && t <= 210) axeX = -4000; // 1000-unit short TP from -5000 to -4000 at 203s
      else if (t >= 300 && t <= 315) { axeX = 0; axeY = 0; }

      // Smoke at 300->312s with enemy Lina 500 units away and Axe dying at 312.8s -> proximity_to_enemy_hero (NOT hero_died).
      const linaX = t >= 300 && t <= 320 ? 500 : 4000;
      const linaY = t >= 300 && t <= 320 ? 0 : 4000;
      const axeDead = (t >= 204 && t <= 220) || (t >= 313 && t <= 328);
      b.addState(heroRow(t, 'axe', 2, 0, { x: axeX, y: axeY, life_state: axeDead ? 2 : 0, hp: axeDead ? 0 : 900 }));
      b.addState(heroRow(t, 'lion', 2, 1, { x: -4800, y: -4800 }));
      b.addState(heroRow(t, 'lina', 3, 5, { x: linaX, y: linaY }));
      b.addState(heroRow(t, 'shadow_demon', 3, 6, { x: 4200, y: 4200 }));
    }

    // P1 #1: Cancelled TP at 100.2s + walking at 550 u/s.
    b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 100, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'item_tpscroll' }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 100, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 2);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 100.2, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 3);

    // P1 #2: Short-distance TP 200->203s + post-channel death at 203.4s.
    b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 200, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'item_tpscroll' }, 4);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 200, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 203, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 6);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 203.4, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false }, 7);

    // P1 #4 & #5: Smoke removed at 312s (Lina 500 units away), itemless Shadow Demon Purge at 312.2s (NOT Break!), Axe dies at 312.8s.
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 300, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 8);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 312, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 9);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 312.2, attacker: 'npc_dota_hero_shadow_demon', attacker_team: 3, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, inflictor: 'modifier_shadow_demon_purge_slow' }, 10);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 312.3, attacker: 'npc_dota_hero_shadow_demon', attacker_team: 3, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, inflictor: 'modifier_viper_nethertoxin' }, 11);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 312.8, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false }, 12);

    // P1 #3: Earlier Shard purchase by Lion at 1100s arriving at 1201s right after Tormentor kill at 1200s -> shard_recipient must stay null.
    b.addEvent({ type: 'DOTA_COMBATLOG_PURCHASE', t: 1100, target: 'npc_dota_hero_lion', value_name: 'item_aghanims_shard' }, 13);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1200, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_miniboss', target_hero: false }, 14);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 1201, target: 'npc_dota_hero_lion', target_hero: true, target_illusion: false, inflictor: 'modifier_item_aghanims_shard' }, 15);

    const tr = b.finish({ match_id: 9007 });
    // P1 #1 & #2 assertions
    expect(tr.tp_events).toHaveLength(2);
    expect(tr.tp_events[0].outcome).toBeNull();
    expect(tr.tp_events[1].outcome).toBeNull();
    const mr: any = macroReport(tr, { hero: 'axe' });
    expect(mr.interrupted_tps).toHaveLength(0);
    expect(mr.my_team_tps_interrupted).toBeNull();
    expect(mr.my_team_tps_outcome_unknown).toBe(2);

    // P1 #3 assertion
    expect(tr.tormentor_shards[0].shard_recipient).toBeNull();
    const rr: any = roshanReport(tr, { hero: 'axe' });
    expect(rr.tormentors[0].shard_recipient).toBeNull();

    // P1 #4 assertion
    expect(tr.smoke_events[0].end_cause).toBe('proximity_to_enemy_hero');
    expect(mr.smokes[0].end_cause).toBe('proximity_to_enemy_hero');

    // P1 #5 assertion
    expect(tr.modifiers.filter((m: any) => m[6] === 'b')).toHaveLength(0);
    const dc: any = (deathContext(tr, { hero: 'axe', index: 2 }) as any).deaths[0];
    expect(dc).toBeDefined();
    expect(dc.break_modifiers_in_window).toBeUndefined();
  });

  it('Codex P1 round-2 regressions: exact smoke attack timing, concurrent Tormentors, and hostile banish without stun_duration', () => {
    const b = createTraceBuilder();
    for (let t = 95; t <= 220; t += 1) {
      const dead = t >= 201 && t <= 216;
      b.addState(heroRow(t, 'axe', 2, 0, { x: -5000, y: -5000, life_state: dead ? 2 : 0, hp: dead ? 0 : 900 }));
      b.addState(heroRow(t, 'lina', 3, 5, { x: 4000, y: 4000 }));
      b.addState(heroRow(t, 'shadow_demon', 3, 6, { x: 4200, y: 4200 }));
    }
    // 1) Smoke removed at 112.1s, basic-attack damage occurs LATER in the same second (112.8s): end_cause MUST stay null!
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 100, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 112.1, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 2);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 112.8, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'dota_unknown', value: 120 }, 3);

    // 2) Two separate Tormentors killed within 5s (Axe at 101s, Lina at 106s): must NOT merge Axe's damage into Lina's kill!
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 100, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_miniboss', value: 2000 }, 4);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 101, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_miniboss', target_hero: false }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 105, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_miniboss', value: 2000 }, 6);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 106, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, attacker_team: 3, target: 'npc_dota_miniboss', target_hero: false }, 7);

    // 3) Hostile Shadow Demon Disruption WITHOUT stun_duration must NOT fall back to defensive tag 'd'!
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 196, attacker: 'npc_dota_hero_shadow_demon', attacker_team: 3, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, inflictor: 'modifier_shadow_demon_disruption' }, 8);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 200, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false }, 9);

    const tr = b.finish({ match_id: 9008 });
    expect(tr.smoke_events[0].end_cause).toBeNull();
    expect((macroReport(tr, { hero: 'axe' }) as any).smokes[0].end_cause).toBeNull();

    const rr: any = roshanReport(tr, { hero: 'axe' });
    expect(rr.tormentors).toHaveLength(2);
    expect(rr.tormentors[0].attempt).toBeUndefined();
    expect(rr.tormentors[0].attempt_not_known).toBe('concurrent_tormentor_kills_ambiguous');
    expect(rr.tormentors[1].attempt).toBeUndefined();
    expect(rr.tormentors[1].attempt_not_known).toBe('concurrent_tormentor_kills_ambiguous');

    expect(tr.modifiers.filter((m: any) => m[6] === 'd')).toHaveLength(0);
    const dc: any = (deathContext(tr, { hero: 'axe', index: 1 }) as any).deaths[0];
    expect(dc.defensive_modifiers_in_window).toBeUndefined();
  });

  it('Codex P1 round-3 regression: macro_report keeps later teammate smoke removals out of the first break cause', () => {
    const b = createTraceBuilder();
    for (let t = 95; t <= 140; t += 1) {
      const lionDead = t >= 113 && t <= 130;
      b.addState(heroRow(t, 'axe', 2, 0, { x: -4000, y: -4000 }));
      b.addState(heroRow(t, 'lion', 2, 1, { x: -4200, y: -4200, life_state: lionDead ? 2 : 0, hp: lionDead ? 0 : 900 }));
      b.addState(heroRow(t, 'lina', 3, 5, { x: 4000, y: 4000 }));
    }
    // Team smoke at 100s: Axe breaks first by attacking at 112.0s; Lion loses smoke on death later at 112.8s.
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 100, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 100, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_lion', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 2);
    b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 112.0, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'dota_unknown', value: 100 }, 3);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 112.0, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 4);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 112.8, attacker: 'npc_dota_hero_lina', attacker_hero: true, attacker_illusion: false, target: 'npc_dota_hero_lion', target_hero: true, target_illusion: false }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 112.8, attacker: 'npc_dota_hero_lion', target: 'npc_dota_hero_lion', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 6);

    const tr = b.finish({ match_id: 9009 });
    expect(tr.smoke_events.map((s: any) => [s.hero, s.end_cause])).toEqual([
      ['axe', 'attack'],
      ['lion', 'hero_died'],
    ]);
    const mr: any = macroReport(tr, { hero: 'axe' });
    expect(mr.smokes).toHaveLength(1);
    expect(mr.smokes[0].ended_at).toBe('1:52');
    expect(mr.smokes[0].end_cause).toBe('attack');

    // Simultaneous disagreeing causes at the exact same tick (112.0s) must stay null.
    const trConflict = {
      ...tr,
      smokes: tr.smokes.map((row: any) => [row[0], row[1], row[2], 112.0]),
      smoke_events: tr.smoke_events.map((ev: any) => ({ ...ev, to: 112.0 })),
    };
    expect((macroReport(trConflict, { hero: 'axe' }) as any).smokes[0].end_cause).toBeNull();
  });

  it('Codex P1 round-4 regressions: missing removal-time samples stay null and macro place names localize in all 4 languages', () => {
    const b = createTraceBuilder();
    for (let t = 98; t <= 116; t += 1) {
      // Blank 111–112s completely; enemy Lina stands 500 units away only at 113s (AFTER smoke removal at 112s).
      if (t === 111 || t === 112) continue;
      b.addState(heroRow(t, 'axe', 2, 0, { x: 0, y: 0 }));
      b.addState(heroRow(t, 'lina', 3, 5, { x: t >= 113 ? 500 : 4000, y: 0 }));
    }
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 100, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 112, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit' }, 2);
    // Interrupted TP at 105s at (0, 0) -> river_mid
    b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 105, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'item_tpscroll' }, 3);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 105, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 4);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 106, attacker: 'npc_dota_hero_lina', attacker_team: 3, target: 'npc_dota_hero_axe', target_team: 2, target_hero: true, target_illusion: false, stun_duration: 1.5, inflictor: 'modifier_lina_light_strike_array' }, 5);
    b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 106.1, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_teleporting' }, 6);

    const tr = b.finish({ match_id: 9010 });
    expect(tr.smoke_events[0].end_xy).toBeNull();
    expect(tr.smoke_events[0].end_cause).toBeNull();
    expect((macroReport(tr, { hero: 'axe' }) as any).smokes[0].end_cause).toBeNull();

    // Localized place names in resolveRef for smoke `start_place`/`end_place` and TP `from_place` (never raw region keys).
    for (const lang of ['en', 'zh', 'ru', 'es'] as const) {
      const smokeEv = resolveRef(tr, 'macro:axe:smoke:1', { hero: 'axe', lang });
      const sp = smokeEv?.record?.start_place;
      expect(sp).toEqual(expect.any(String));
      expect(smokeEv?.names?.[sp]).toEqual(expect.any(String));
      expect(smokeEv?.names?.[sp]).not.toBe(sp);

      const tpEv = resolveRef(tr, 'macro:axe:tp:1', { hero: 'axe', lang });
      const fp = tpEv?.record?.from_place;
      expect(fp).toEqual(expect.any(String));
      expect(tpEv?.names?.[fp]).toEqual(expect.any(String));
      expect(tpEv?.names?.[fp]).not.toBe(fp);
    }
    const smokeZhHtml = renderEvidence(resolveRef(tr, 'macro:axe:smoke:1', { hero: 'axe', lang: 'zh' }), 'zh');
    expect(smokeZhHtml).not.toContain('river_mid');
  });

  it('stays 100% backward compatible on legacy v1-v5 trace fixture (trace-9100904020.json.gz)', () => {
    expect(legacyTrace.neutral_items).toBeUndefined();
    expect(legacyTrace.smoke_events).toBeUndefined();
    expect(legacyTrace.tormentor_damage).toBeUndefined();
    expect(legacyTrace.tormentor_shards).toBeUndefined();
    expect(legacyTrace.tp_events).toBeUndefined();

    const tl: any = itemTimeline(legacyTrace, { hero: 'beastmaster' });
    expect('neutral_items' in tl).toBe(false);
    const rr: any = roshanReport(legacyTrace, { hero: 'beastmaster' });
    expect(rr.takes.length).toBeGreaterThanOrEqual(1);
    const mr: any = macroReport(legacyTrace, { hero: 'beastmaster' });
    expect('interrupted_tps' in mr).toBe(false);
    const dc: any = deathContext(legacyTrace, { hero: 'beastmaster' });
    expect(Array.isArray(dc.deaths)).toBe(true);
  });
});
