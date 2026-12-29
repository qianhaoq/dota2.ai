import { describe, expect, it } from 'vitest';
import {
  createTraceBuilder,
  KEY_COMBAT_ITEMS,
  runTraceTool,
} from '../../packages/review-engine/src/trace/index.js';
import { immunityIntervals } from '../../packages/review-engine/src/trace/query.js';
import { fightReport } from '../../lib/agent/fightReport.js';
import { namesIn, resolveRef } from '../../lib/agent/evidence.js';

const heroState = (hero: string, team: number, playerIndex: number, t: number, extra: Record<string, unknown> = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: playerIndex,
  x: team === 2 ? 0 : 300,
  y: 0,
  hp: 1000,
  max_hp: 1200,
  mana: 400,
  level: 12,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

const ev = (type: string, t: number, extra: Record<string, unknown> = {}) => ({
  type,
  t,
  attacker: 'npc_dota_hero_axe',
  attacker_hero: true,
  attacker_illusion: false,
  target: 'npc_dota_hero_lina',
  target_hero: true,
  target_illusion: false,
  ...extra,
});

describe('Minotaur Horn debuff immunity tracking and legacy trace recovery', () => {
  it('captures modifier_minotaur_horn_immune in trace builder and surfaces it across immunity_windows, ability_audit, and fight_timeline without double counting', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 20; t += 0.25) {
      b.addState(heroState('axe', 2, 0, t, {
        abilities: [{ name: 'axe_culling_blade', level: 1, cooldown: 0, mana_cost: 60 }],
      }));
      b.addState(heroState('lina', 3, 5, t, {
        items: [{ name: 'item_minotaur_horn', slot: 16, cooldown: t >= 5 && t < 20 ? 40 - (t - 5) : 0 }],
        controls: { debuff_immune: t >= 5 && t < 8 },
      }));
    }
    b.addEvent(ev('DOTA_COMBATLOG_ITEM', 5, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'item_minotaur_horn' }), 1);
    b.addEvent(ev('DOTA_COMBATLOG_MODIFIER_ADD', 5, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'modifier_minotaur_horn_immune' }), 2);
    b.addEvent(ev('DOTA_COMBATLOG_ABILITY', 6.5, { inflictor: 'axe_culling_blade' }), 3);
    b.addEvent(ev('DOTA_COMBATLOG_MODIFIER_REMOVE', 8, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'modifier_minotaur_horn_immune' }), 4);

    const trace = b.finish();
    expect(trace.modifiers.filter((m: any) => m[6] === 'i').map((m: any) => [trace.names[m[2]], m[4], m[0]])).toEqual([
      ['modifier_minotaur_horn_immune', 1, 5],
      ['modifier_minotaur_horn_immune', 0, 8],
    ]);

    // Must not duplicate the logged modifier with legacy item_uses recovery.
    const intervals = immunityIntervals(trace);
    expect(intervals).toEqual([{ hero: 1, modifier: 'modifier_minotaur_horn_immune', from: 5, to: 8 }]);

    const iw: any = runTraceTool(trace, 'immunity_windows', { hero: 'lina', watch_hero: 'axe', watch_ability: 'culling_blade' });
    expect(iw.windows_total).toBe(1);
    expect(iw.windows[0]).toMatchObject({
      ref: 'immune:lina:1:axe-culling_blade',
      modifier: 'minotaur_horn_immune',
      from: 5,
      to: 8,
      seconds: 3,
    });
    expect(iw.windows[0].watched.cast_on_this_hero_during).toEqual([{ t: 6.5, clock: '0:06', row: 3 }]);

    const audit: any = runTraceTool(trace, 'ability_audit', { hero: 'axe', ability: 'culling_blade' });
    expect(audit.casts_on_spell_immune_target).toBe(1);
    expect(audit.casts[0].target_spell_immune).toBe(true);

    const tl: any = runTraceTool(trace, 'fight_timeline', { from: 4, to: 10 }, { perspective: 'lina' });
    const immEvents = tl.events.filter((e: any) => e.kind === 'spell_immune');
    expect(immEvents).toEqual([
      { clock: '0:05', t: 5, kind: 'spell_immune', hero: 'lina', side: 'me', modifier: 'minotaur_horn_immune', row: 2 },
    ]);
  });

  it('recovers standalone Minotaur Horn immunity on legacy traces when backed by both item_uses and controls.debuff_immune', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 20; t += 0.25) {
      b.addState(heroState('axe', 2, 0, t, {
        abilities: [{ name: 'axe_culling_blade', level: 1, cooldown: 0, mana_cost: 60 }],
      }));
      b.addState(heroState('lina', 3, 5, t, {
        controls: { debuff_immune: t >= 5.25 && t < 8.25 },
      }));
    }
    // Simulate legacy trace: item_minotaur_horn is in item_uses, but modifier_minotaur_horn_immune was NOT saved in trace.modifiers.
    b.addEvent(ev('DOTA_COMBATLOG_ITEM', 5.1, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'item_minotaur_horn' }), 10);
    b.addEvent(ev('DOTA_COMBATLOG_ABILITY', 6.5, { inflictor: 'axe_culling_blade' }), 11);

    const legacyTrace = b.finish();
    expect(legacyTrace.modifiers).toEqual([]);

    const intervals = immunityIntervals(legacyTrace);
    expect(intervals).toEqual([{ hero: 1, modifier: 'modifier_minotaur_horn_immune', from: 5.1, to: 8.3 }]);

    const iw: any = runTraceTool(legacyTrace, 'immunity_windows', { hero: 'lina', watch_hero: 'axe', watch_ability: 'culling_blade' });
    expect(iw.windows_total).toBe(1);
    expect(iw.windows[0]).toMatchObject({
      ref: 'immune:lina:1:axe-culling_blade',
      modifier: 'minotaur_horn_immune',
      from: 5.1,
      to: 8.3,
      seconds: 3.2,
    });
    expect(iw.windows[0].watched.cast_on_this_hero_during).toEqual([{ t: 6.5, clock: '0:06', row: 11 }]);

    const audit: any = runTraceTool(legacyTrace, 'ability_audit', { hero: 'axe', ability: 'culling_blade' });
    expect(audit.casts_on_spell_immune_target).toBe(1);
    expect(audit.casts[0].target_spell_immune).toBe(true);

    // Recovered spell_immune row enters fight_timeline at priority p=0 (survives MAX_TIMELINE_ROWS=150 truncation, no bogus modifier row).
    for (let i = 0; i < 160; i += 1) {
      b.addEvent(ev('DOTA_COMBATLOG_ABILITY', 5.2 + i * 0.02, { inflictor: 'axe_berserkers_call', target: 'dota_unknown', target_hero: false }), 100 + i);
    }
    const crowdedLegacy = b.finish();
    const tl: any = runTraceTool(crowdedLegacy, 'fight_timeline', { from: 4, to: 10 }, { perspective: 'lina' });
    expect(tl.truncated).toBe('casts_without_a_hero_target_dropped_first');
    expect(tl.events.filter((e: any) => e.kind === 'spell_immune')).toEqual([
      { clock: '0:05', t: 5.1, kind: 'spell_immune', hero: 'lina', side: 'me', modifier: 'minotaur_horn_immune' },
    ]);
  });

  it('obeys Unknown is not false: does not fabricate Minotaur Horn duration when controls.debuff_immune is blank or missing', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 15; t += 0.25) {
      b.addState(heroState('axe', 2, 0, t));
      b.addState(heroState('lina', 3, 5, t));
    }
    b.addEvent(ev('DOTA_COMBATLOG_ITEM', 5, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'item_minotaur_horn' }), 1);

    const noCtrl = b.finish();
    expect(immunityIntervals(noCtrl)).toEqual([]);

    const blankedCtrl = { ...noCtrl, controls: null };
    expect(immunityIntervals(blankedCtrl)).toEqual([]);
  });

  it('rejects recovery spans closed without an observed immunity end (controls blanked after activation, mid-trace gap, legacy auto-close at traceEnd, or state dropout)', () => {
    // 1. Controls blanked after activation to trace end (finish() auto-closes at lastT=20).
    const b1 = createTraceBuilder();
    for (let t = 0; t <= 20; t += 0.25) {
      b1.addState(heroState('axe', 2, 0, t, {
        abilities: [{ name: 'axe_culling_blade', level: 1, cooldown: 0, mana_cost: 60 }],
      }));
      b1.addState(heroState('lina', 3, 5, t, {
        controls: t === 5 ? { debuff_immune: true } : {},
      }));
    }
    b1.addEvent(ev('DOTA_COMBATLOG_ITEM', 5, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'item_minotaur_horn' }), 1);
    b1.addEvent(ev('DOTA_COMBATLOG_ABILITY', 12, { inflictor: 'axe_culling_blade' }), 2);
    const autoClosed = b1.finish();
    expect(autoClosed.controls[1].debuff_immune).toEqual([[5, 20, 'unobserved_end']]);
    expect(immunityIntervals(autoClosed)).toEqual([]);
    const auditAuto: any = runTraceTool(autoClosed, 'ability_audit', { hero: 'axe', ability: 'culling_blade' });
    // The only observed positive state was at 5. There is no negative
    // sample before the cast at 12. Rejection of a recovered duration
    // establishes neither immunity at 12 nor its absence.
    expect(auditAuto.casts_on_spell_immune_target).toBeNull();
    expect(auditAuto.of_those_target_was_stunned).toBeNull();
    expect(auditAuto.casts_where.target_spell_immune_and_not_stunned).toBeNull();
    expect(auditAuto.casts[0].target_spell_immune).toBeNull();
    expect(auditAuto.casts[0]).not.toHaveProperty('target_immunity_remaining_s');

    // 2. Serialized legacy 2-tuple auto-closed at traceEnd (built before unobserved_end tag existed).
    const legacyAutoClosed = {
      ...autoClosed,
      controls: [autoClosed.controls[0], { debuff_immune: [[5, 20]] }],
    };
    expect(immunityIntervals(legacyAutoClosed)).toEqual([]);
    const legacy: any = runTraceTool(legacyAutoClosed, 'ability_audit', { hero: 'axe', ability: 'culling_blade' });
    expect(legacy.casts[0].target_spell_immune).toBeNull();

    // A measured end before the cast really does support the negative.
    const observed = { ...autoClosed, controls:[autoClosed.controls[0], { debuff_immune:[[5,8]] }] };
    const negative: any = runTraceTool(observed, 'ability_audit', { hero:'axe', ability:'culling_blade' });
    expect(immunityIntervals(observed)).toContainEqual(expect.objectContaining({ from:5, to:8 }));
    expect(negative.casts_on_spell_immune_target).toBe(0);
    expect(negative.casts[0].target_spell_immune).toBe(false);

    // 3. Controls blanked mid-trace after activation, then debuff_immune:false reappears at t=15.
    const b2 = createTraceBuilder();
    for (let t = 0; t <= 20; t += 0.25) {
      b2.addState(heroState('axe', 2, 0, t));
      b2.addState(heroState('lina', 3, 5, t, {
        controls: t === 5 ? { debuff_immune: true } : t >= 15 ? { debuff_immune: false } : {},
      }));
    }
    b2.addEvent(ev('DOTA_COMBATLOG_ITEM', 5, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'item_minotaur_horn' }), 1);
    const midGap = b2.finish();
    expect(midGap.controls[1].debuff_immune).toEqual([[5, 15, 'unobserved_end']]);
    expect(immunityIntervals(midGap)).toEqual([]);

    // 4. Legacy 2-tuple span with state-sample dropout inside [a, b].
    const b3 = createTraceBuilder();
    for (let t = 0; t <= 20; t += 0.25) {
      b3.addState(heroState('axe', 2, 0, t));
      b3.addState(heroState('lina', 3, 5, t, {
        controls: { debuff_immune: t >= 5 && t < 8 },
      }));
    }
    b3.addEvent(ev('DOTA_COMBATLOG_ITEM', 5, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'item_minotaur_horn' }), 1);
    const withDropout = b3.finish();
    withDropout.states[1].alive[7] = null;
    expect(immunityIntervals(withDropout)).toEqual([]);
  });

  it('does not stretch or duplicate immunity on legacy traces when Minotaur Horn overlaps a logged BKB window', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 25; t += 0.25) {
      b.addState(heroState('axe', 2, 0, t));
      // Merged debuff_immune from BKB [10, 16] + overlapping Minotaur Horn at 10.1.
      b.addState(heroState('lina', 3, 5, t, {
        controls: { debuff_immune: t >= 10 && t < 16 },
      }));
    }
    b.addEvent(ev('DOTA_COMBATLOG_MODIFIER_ADD', 10, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'modifier_black_king_bar_immune' }), 1);
    b.addEvent(ev('DOTA_COMBATLOG_ITEM', 10.1, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'item_minotaur_horn' }), 2);
    b.addEvent(ev('DOTA_COMBATLOG_MODIFIER_REMOVE', 16, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'modifier_black_king_bar_immune' }), 3);

    const trace = b.finish();
    // Only the logged BKB window is emitted; recovery must not fabricate a 6s Minotaur Horn window.
    expect(immunityIntervals(trace)).toEqual([
      { hero: 1, modifier: 'modifier_black_king_bar_immune', from: 10, to: 16 },
    ]);
  });

  it('includes minotaur_horn in KEY_COMBAT_ITEMS, death_context, fight_report, and localizes evidence names', () => {
    expect(KEY_COMBAT_ITEMS.has('minotaur_horn')).toBe(true);

    const b = createTraceBuilder();
    for (let t = 0; t <= 25; t += 0.25) {
      b.addState(heroState('axe', 2, 0, t, { x: 0, y: 0 }));
      b.addState(heroState('lion', 2, 1, t, { x: 100, y: 0, life_state: t >= 12 ? 2 : 0 }));
      b.addState(heroState('crystal_maiden', 2, 2, t, { x: 150, y: 0, life_state: t >= 13 ? 2 : 0 }));
      b.addState(heroState('lina', 3, 5, t, {
        x: 200,
        y: 0,
        life_state: t >= 15 ? 2 : 0,
        items: [{ name: 'item_minotaur_horn', slot: 16, cooldown: t >= 10 ? 40 - (t - 10) : 0 }],
        controls: { debuff_immune: t >= 10 && t < 13 },
      }));
    }
    b.addEvent(ev('DOTA_COMBATLOG_DAMAGE', 9.5, { attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_lina', value: 200 }), 1);
    b.addEvent(ev('DOTA_COMBATLOG_ITEM', 10, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'item_minotaur_horn' }), 2);
    b.addEvent(ev('DOTA_COMBATLOG_MODIFIER_ADD', 10, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'modifier_minotaur_horn_immune' }), 3);
    b.addEvent(ev('DOTA_COMBATLOG_DAMAGE', 11.5, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lion', value: 1000 }), 4);
    b.addEvent(ev('DOTA_COMBATLOG_DEATH', 12, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lion' }), 5);
    b.addEvent(ev('DOTA_COMBATLOG_DAMAGE', 12.5, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_crystal_maiden', value: 1000 }), 6);
    b.addEvent(ev('DOTA_COMBATLOG_DEATH', 13, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_crystal_maiden' }), 7);
    b.addEvent(ev('DOTA_COMBATLOG_MODIFIER_REMOVE', 13, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', inflictor: 'modifier_minotaur_horn_immune' }), 8);
    b.addEvent(ev('DOTA_COMBATLOG_DAMAGE', 14.5, { attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_lina', value: 800 }), 9);
    b.addEvent(ev('DOTA_COMBATLOG_DEATH', 15, { attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_lina' }), 10);

    const trace = b.finish();
    // When axe dies near lina, death_context bilateral enemy snapshot tracks lina's held minotaur_horn via KEY_COMBAT_ITEMS.
    const b2 = createTraceBuilder();
    for (let t = 0; t <= 20; t += 0.25) {
      b2.addState(heroState('axe', 2, 0, t, { x: 0, y: 0, life_state: t >= 15 ? 2 : 0 }));
      b2.addState(heroState('lina', 3, 5, t, {
        x: 200,
        y: 0,
        items: [{ name: 'item_minotaur_horn', slot: 16, cooldown: 0 }],
      }));
    }
    b2.addEvent(ev('DOTA_COMBATLOG_DEATH', 15, { attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_axe' }), 1);
    const dc: any = runTraceTool(b2.finish(), 'death_context', { hero: 'axe', window: 12 }, { perspective: 'axe' });
    expect(dc.deaths[0].enemy_context_at_window_start[0].key_items).toEqual([{ item: 'minotaur_horn', ready: true }]);
    const dcLina: any = runTraceTool(trace, 'death_context', { hero: 'lina', window: 12 }, { perspective: 'lina' });
    expect(dcLina.deaths[0].my_item_uses.map((u: any) => u.item)).toContain('minotaur_horn');

    const fr: any = fightReport(trace, { hero: 'lina', detail: 'full' }, { perspective: 'lina' });
    expect(fr.fights[0].me_in_fight.key_items_used).toContain('minotaur_horn');
    expect(fr.fights[0].me_in_fight.bkb_timing).toBeUndefined();

    // Evidence names localize both raw and stripped modifier keys in Chinese and English.
    expect(namesIn({ modifier: 'minotaur_horn_immune', raw: 'modifier_minotaur_horn_immune', bkb: 'black_king_bar_immune' }, 'zh')).toEqual({
      minotaur_horn_immune: '恶牛角',
      modifier_minotaur_horn_immune: '恶牛角',
      black_king_bar_immune: '黑皇杖',
    });
    expect(namesIn({ modifier: 'minotaur_horn_immune', raw: 'modifier_minotaur_horn_immune', bkb: 'black_king_bar_immune' }, 'en')).toEqual({
      minotaur_horn_immune: 'Minotaur Horn',
      modifier_minotaur_horn_immune: 'Minotaur Horn',
      black_king_bar_immune: 'Black King Bar',
    });

    const resolved = resolveRef(trace, 'immune:lina:1', { hero: 'lina', lang: 'zh' });
    expect(resolved?.names).toMatchObject({ lina: '莉娜', minotaur_horn_immune: '恶牛角' });
  });
});
