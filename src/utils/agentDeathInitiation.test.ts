import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames, runTraceTool } from '../../packages/review-engine/src/trace/index.js';
import { deathOverview, deathRow } from '../../lib/agent/deathOverview.js';
import { heroTrack } from '../../lib/agent/replayQuery.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { verifyReview } from '../../lib/agent/deepReview.js';

const fixture = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));

/** Build a small synthetic trace centered around a single death at `t = 100`. */
function makeDeathTrace(opts: {
  hpSeries?: (sec: number) => number;
  maxHp?: number | null;
  mePos?: (sec: number) => [number, number];
  enemyPos?: (sec: number) => [number, number];
  supportPos?: (sec: number) => [number, number];
  allyPos?: (sec: number) => [number, number];
  controls?: Record<string, [number, number][]> | null;
  items?: Record<string, any> | null;
  itemUses?: any[] | null;
  casts?: any[];
  modifiers?: any[];
  damage?: any[] | null;
  smokes?: any[];
  extraNames?: string[];
  deaths?: any[];
} = {}) {
  const n = 120;
  const names = [
    'npc_dota_hero_beastmaster',
    'npc_dota_hero_axe',
    'npc_dota_hero_lion',
    'npc_dota_hero_sven',
    'beastmaster_primal_roar',
    'lion_voodoo',
    'item_blink',
    'item_black_king_bar',
    'item_aeon_disk',
    'item_magic_wand',
    'item_force_staff',
    ...(opts.extraNames ?? []),
  ];
  const hpFn = opts.hpSeries ?? ((sec) => (sec <= 95 ? 2000 : sec <= 97 ? 1400 : 600));
  const mePosFn = opts.mePos ?? (() => [0, 0]);
  const enPosFn = opts.enemyPos ?? (() => [400, 0]);
  const supPosFn = opts.supportPos ?? (() => [1500, 0]);
  const alPosFn = opts.allyPos ?? (() => [-800, 0]);
  const maxHpVal = opts.maxHp === undefined ? 2000 : opts.maxHp;

  const mkState = (posFn: (s: number) => [number, number], hpFor?: (s: number) => number, deadFrom = 999) => {
    const x: (number | null)[] = [];
    const y: (number | null)[] = [];
    const hp: (number | null)[] = [];
    const max_hp: (number | null)[] = [];
    const mana: number[] = [];
    const mana_peak: number[] = [];
    const level: number[] = [];
    const alive: (number | null)[] = [];
    for (let s = 0; s < n; s += 1) {
      const [px, py] = posFn(s);
      x.push(px);
      y.push(py);
      hp.push(hpFor ? hpFor(s) : 1500);
      max_hp.push(hpFor ? maxHpVal : 1500);
      mana.push(500);
      mana_peak.push(500);
      level.push(12);
      alive.push(s >= deadFrom ? 0 : 1);
    }
    return { x, y, hp, max_hp, mana, mana_peak, level, alive };
  };

  return {
    schema: 'dota2.ai/match-trace@1',
    match_id: 999201,
    t0: 0,
    n,
    names,
    heroes: [
      { key: 'beastmaster', npc: 'npc_dota_hero_beastmaster', team: 3, player_index: 5 },
      { key: 'axe', npc: 'npc_dota_hero_axe', team: 2, player_index: 0 },
      { key: 'lion', npc: 'npc_dota_hero_lion', team: 2, player_index: 1 },
      { key: 'sven', npc: 'npc_dota_hero_sven', team: 3, player_index: 6 },
    ],
    states: [
      mkState(mePosFn, hpFn, 100),
      mkState(enPosFn),
      mkState(supPosFn),
      mkState(alPosFn),
    ],
    abilities: [
      { beastmaster_primal_roar: { levels: [[1, 2]], cd: [], mana: 150 } },
      {},
      { lion_voodoo: { levels: [[1, 4]], cd: [], mana: 125 } },
      {},
    ],
    items: opts.items === null ? undefined : [opts.items ?? {}, {}, {}, {}],
    controls: opts.controls === null ? undefined : [opts.controls ?? {}, {}, {}, {}],
    casts: opts.casts ?? [],
    item_uses: opts.itemUses === null ? undefined : (opts.itemUses ?? []),
    purchases: [],
    buildings: [],
    modifiers: opts.modifiers ?? [],
    damage: opts.damage === null ? undefined : (opts.damage ?? [[96, 1, 0, -1, 600], [98, 1, 0, -1, 1400]]),
    deaths: opts.deaths ?? [[100, 0, 1, 50]],
    buybacks: [],
    ...(opts.smokes !== undefined ? { smokes: opts.smokes } : {}),
    gaps: [],
  };
}

describe('death initiation, control-chain gaps, spell vs item block, and movement trajectory', () => {
  it('fixture #9100904020 Beastmaster separates genuine cast window (#5), Blink chain-lock after walking forward (#9), and PA Phantom Strike burst (#11)', () => {
    const dc: any = runTraceTool(fixture, 'death_context', { hero: 'beastmaster' }, { perspective: 'beastmaster' });

    // Death #5 (11:03 vs Necrophos): no gap-closers, Necro walked right up, 2.4–3.4s unblocked during lethal drop, Scythe hit at 38% HP.
    const d5 = dc.deaths[4];
    expect(d5.clock).toBe('11:03');
    expect(d5.initiation_gap_closers).toEqual([]);
    expect(d5.hp_pct_at_final_spell_block_start).toBeLessThanOrEqual(45);
    expect(d5.lethal_drop).toMatchObject({
      from_dt: -5,
      hp_pct_at_start: 65,
      unblocked_spell_seconds: { min: 2.4, max: 3.4 },
    });
    expect(d5.movement_context.closest_attacker_dist.min_while_unblocked).toBeLessThanOrEqual(200);

    // Death #9 (36:05 vs Axe/PA/Necro): Poison Sting inflated unblocked_seconds_from_first_damage to 8.1–8.6s,
    // but lethal_drop drops to 0–0.1s, Axe blinked 1051→137, PA Phantom Struck 1032→56, seamless 0s gap lock from 98% HP,
    // AND pre-contact movement shows BM walking +1381 toward attackers while separating from nearest ally (417 → 1334).
    const d9 = dc.deaths[8];
    expect(d9.clock).toBe('36:05');
    expect(d9.unblocked_seconds_from_first_damage).toEqual({ min: 8.1, max: 8.6 });
    expect(d9.hp_pct_at_final_spell_block_start).toBeGreaterThanOrEqual(95);
    expect(d9.max_unblocked_gap_after_first_spell_block).toBe(0);
    expect(d9.unblocked_gaps_after_first_spell_block).toEqual([]);
    expect(d9.lethal_drop).toMatchObject({
      hp_pct_at_start: 98,
      unblocked_spell_seconds: { min: 0, max: 0.1 },
    });
    expect(d9.initiation_gap_closers).toEqual(expect.arrayContaining([
      expect.objectContaining({ by: 'axe', via: 'blink', kind: 'item', from_dist: 1051, to_dist: 137 }),
      expect.objectContaining({ by: 'phantom_assassin', via: 'phantom_assassin_phantom_strike', kind: 'ability', from_dist: 1032, to_dist: 56 }),
    ]));
    expect(d9.movement_context.my_closing_toward_attackers).toBeGreaterThan(1000);
    expect(d9.movement_context.nearest_ally_dist.at_window_start).toBeLessThan(600);
    expect(d9.movement_context.nearest_ally_dist.at_contact).toBeGreaterThan(1200);
    expect(d9.movement_context.waypoints.length).toBeGreaterThanOrEqual(5);
    // Owner 2026-11-27 rule: no ally hero names in movement_context.
    expect(JSON.stringify(d9.movement_context)).not.toMatch(/sven|undying|dark_willow|skywrath_mage/);

    // Death #11 (41:57 vs PA): PA Phantom Strike 1047→257 + BKB, 100% HP lethal drop start, Pipe ready unused.
    const d11 = dc.deaths[10];
    expect(d11.clock).toBe('41:57');
    expect(d11.initiation_gap_closers).toEqual(expect.arrayContaining([
      expect.objectContaining({ by: 'phantom_assassin', via: 'phantom_assassin_phantom_strike', from_dist: 1047, to_dist: 257 }),
    ]));
    expect(d11.attackers_item_uses).toEqual(expect.arrayContaining([
      expect.objectContaining({ by: 'phantom_assassin', item: 'black_king_bar' }),
    ]));
    expect(d11.lethal_drop.hp_pct_at_start).toBe(100);
    expect(d11.ready_items_not_used).toEqual([{ item: 'pipe' }]);

    // Level 1 deathOverview surfaces the high-signal initiation/movement/lethal_drop fields verbatim.
    const ov: any = deathOverview(dc);
    const r9 = ov.deaths[8];
    expect(r9.enemies.gap_closers).toHaveLength(2);
    expect(r9.controls.hp_pct_at_final_spell_block_start).toBe(d9.hp_pct_at_final_spell_block_start);
    expect(r9.controls.max_unblocked_gap_after_first_spell_block).toBe(0);
    expect(r9.controls.lethal_drop).toEqual(d9.lethal_drop);
    expect(r9.movement).toEqual({
      my_closing_toward_attackers: d9.movement_context.my_closing_toward_attackers,
      closest_attacker_dist: d9.movement_context.closest_attacker_dist.at_contact,
      nearest_ally_dist: d9.movement_context.nearest_ally_dist.at_contact,
    });
    const r11 = ov.deaths[10];
    expect(r11.me.ready_items_not_used).toEqual([{ item: 'pipe' }]);
    expect(r11.controls.continuous_item_block_to_death_seconds).toBe(d11.continuous_item_block_to_death_seconds);

    // resolveRef populates localized place names for movement_context waypoints.
    const resolved: any = resolveRef(fixture, 'death:beastmaster:9', { hero: 'beastmaster', lang: 'zh' });
    expect(resolved.names.dire_top_lane).toBe('夜魇上路');
    expect(resolved.names.blink).toBe('闪烁匕首');
    expect(resolved.names.phantom_assassin_phantom_strike).toBe('幻影突袭');
  });

  it('distinguishes silence (blocks spells, NOT items) from mute (blocks items, NOT spells) and tracks ready active defensive items', () => {
    const items = {
      item_black_king_bar: { held: [[0, 200]], cd: [] },
      item_blink: { held: [[0, 200]], cd: [] },
      item_aeon_disk: { held: [[0, 200]], cd: [] }, // passive: must NOT appear in ready_items_not_used
      item_magic_wand: { held: [[0, 200]], cd: [] }, // charge-unknown: must NOT appear in ready_items_not_used
    };

    // Silenced 96..100: spells continuously blocked 4s, items completely unblocked (0s)!
    const trSilenced = makeDeathTrace({
      controls: { silenced: [[96, 100]] },
      items,
    });
    const dSil: any = runTraceTool(trSilenced, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dSil.continuous_spell_block_to_death_seconds).toBe(4);
    expect(dSil.continuous_item_block_to_death_seconds).toBe(0);
    expect(dSil.item_blocked_intervals).toEqual([]);
    expect(dSil.item_blocked_seconds_in_window).toBe(0);
    expect(dSil.lethal_drop.unblocked_spell_seconds).toEqual({ min: 0, max: 1 });
    expect(dSil.lethal_drop.unblocked_item_seconds).toEqual({ min: 4, max: 5 });
    expect(dSil.ready_items_not_used).toEqual([
      { item: 'black_king_bar' },
      { item: 'blink', damage_disabled_possible: true },
    ]);
    // deathRow surfaces continuous_item_block_to_death_seconds & lethal_drop when spell vs item block diverge!
    const rowSil: any = deathRow(dSil);
    expect(rowSil.controls.continuous_item_block_to_death_seconds).toBe(0);
    expect(rowSil.controls.lethal_drop).toEqual(dSil.lethal_drop);
    expect(rowSil.me.ready_items_not_used).toEqual(dSil.ready_items_not_used);

    // Muted 96..100: spells unblocked (0s), items continuously blocked 4s!
    const trMuted = makeDeathTrace({
      controls: { muted: [[96, 100]] },
      items,
    });
    const dMut: any = runTraceTool(trMuted, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dMut.spell_blocked_intervals).toEqual([]);
    expect(dMut.continuous_spell_block_to_death_seconds).toBe(0);
    expect(dMut.item_blocked_intervals).toEqual([{ from_dt: -4, to_dt: 0, seconds: 4, kinds: ['muted'] }]);
    expect(dMut.continuous_item_block_to_death_seconds).toBe(4);
    expect(dMut.max_item_unblocked_gap_after_first_item_block).toBe(0);
    expect(dMut.lethal_drop.unblocked_spell_seconds).toEqual({ min: 4, max: 5 });
    expect(dMut.lethal_drop.unblocked_item_seconds).toEqual({ min: 0, max: 1 });
  });

  it('computes exact control-chain gaps for seamless overlap, mid-chain opening, and early-ending stun', () => {
    const trSeamless = makeDeathTrace({
      controls: { taunted: [[96, 98.5]], stunned: [[98, 100]] },
    });
    const d0: any = runTraceTool(trSeamless, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(d0.first_spell_block_dt).toBe(-4);
    expect(d0.unblocked_gaps_after_first_spell_block).toEqual([]);
    expect(d0.max_unblocked_gap_after_first_spell_block).toBe(0);

    const trGapped = makeDeathTrace({
      controls: { stunned: [[95, 96.8], [98, 100]] },
    });
    const d1: any = runTraceTool(trGapped, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(d1.first_spell_block_dt).toBe(-5);
    expect(d1.unblocked_gaps_after_first_spell_block).toEqual([{ from_dt: -3.2, to_dt: -2, seconds: 1.2 }]);
    expect(d1.max_unblocked_gap_after_first_spell_block).toBe(1.2);

    const trTailGap = makeDeathTrace({
      controls: { stunned: [[95, 98]] },
    });
    const d2: any = runTraceTool(trTailGap, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(d2.unblocked_gaps_after_first_spell_block).toEqual([{ from_dt: -2, to_dt: 0, seconds: 2 }]);
    expect(d2.max_unblocked_gap_after_first_spell_block).toBe(2);
    expect(d2.hp_pct_at_final_spell_block_start).toBeNull();
  });

  it('captures zero-damage Blink-Hex support initiators & smokes without misclassifying player own blink into enemies', () => {
    // Support Lion deals ZERO damage, but uses Blink + Hex (`casts` on me) and Smoke while Axe deals all damage.
    const trBlinkHex = makeDeathTrace({
      supportPos: (sec) => (sec < 96 ? [1400, 0] : [300, 0]),
      itemUses: [[95.8, 2, 6, 10]], // Lion uses item_blink
      casts: [[96.0, 2, 5, 0, 11]], // Lion casts lion_voodoo on beastmaster
      controls: { hexed: [[96.0, 100]] },
      smokes: [[90, 2, 2, 95.5]],
    });
    const dBH: any = runTraceTool(trBlinkHex, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dBH.initiation_gap_closers).toEqual(expect.arrayContaining([
      expect.objectContaining({ by: 'lion', via: 'smoke_of_deceit', kind: 'smoke' }),
      expect.objectContaining({ by: 'lion', via: 'blink', kind: 'item', from_dist: 1400, to_dist: 300 }),
    ]));

    // Player blinks 1100 units into stationary Axe -> MUST NOT flag Axe as an enemy gap-closer!
    const trSelfBlink = makeDeathTrace({
      mePos: (sec) => (sec < 96 ? [0, 0] : [1100, 0]),
      enemyPos: () => [1200, 0],
      itemUses: [[95.8, 0, 6, 12]], // Beastmaster uses blink
    });
    const dSB: any = runTraceTool(trSelfBlink, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dSB.initiation_gap_closers).toEqual([]);

    // Non-mobility spell cast (Lion Impale) coinciding with a 2000->400 positional jump MUST NOT be
    // attributed as the gap-closer (retains `distance_jump`), and MUST NOT block TP Scroll attribution!
    const trNonMobility = makeDeathTrace({
      supportPos: (sec) => (sec < 96 ? [2000, 0] : [400, 0]),
      extraNames: ['lion_impale', 'item_tpscroll'],
      casts: [[96.0, 2, 11, 0, 15]], // Lion casts lion_impale (index 11)
      damage: [[96, 1, 0, -1, 600], [96, 2, 0, 11, 250], [98, 1, 0, -1, 1150]],
    });
    const dNM: any = runTraceTool(trNonMobility, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dNM.initiation_gap_closers).toEqual([
      expect.objectContaining({ by: 'lion', via: 'distance_jump', kind: 'jump', from_dist: 2000, to_dist: 400 }),
    ]);

    // When Lion arrived via TP Scroll (`item_tpscroll`, index 12) and immediately cast `lion_impale`, attribute `tpscroll`.
    const trTpImpale = makeDeathTrace({
      supportPos: (sec) => (sec < 96 ? [2000, 0] : [400, 0]),
      extraNames: ['lion_impale', 'item_tpscroll'],
      itemUses: [[93.2, 2, 12, 14]],
      casts: [[96.0, 2, 11, 0, 15]],
      damage: [[96, 1, 0, -1, 600], [96, 2, 0, 11, 250], [98, 1, 0, -1, 1150]],
    });
    const dTp: any = runTraceTool(trTpImpale, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dTp.initiation_gap_closers).toEqual([
      expect.objectContaining({ by: 'lion', via: 'tpscroll', kind: 'item', from_dist: 2000, to_dist: 400 }),
    ]);

    // Enemy Blinking AWAY (retreating 400 -> 1600 at 97.8 s) MUST NOT be reported in `initiation_gap_closers`,
    // while still remaining in `attackers_item_uses`.
    const trRetreatBlink = makeDeathTrace({
      enemyPos: (sec) => (sec < 98 ? [400, 0] : [1600, 0]),
      itemUses: [[97.8, 1, 6, 16]], // Axe uses item_blink to escape
    });
    const dRB: any = runTraceTool(trRetreatBlink, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dRB.initiation_gap_closers).toEqual([]);
    expect(dRB.attackers_item_uses).toEqual([expect.objectContaining({ by: 'axe', item: 'blink' })]);

    // Stealth initiation (Silver Edge): approaching (1200 -> 250) IS included; escaping (400 -> 1400) IS excluded.
    const trStealthIn = makeDeathTrace({
      enemyPos: (sec) => (sec < 94 ? [1200, 0] : sec < 96 ? [700, 0] : [250, 0]),
      extraNames: ['item_silver_edge'],
      itemUses: [[93.5, 1, 11, 17]],
    });
    const dSI: any = runTraceTool(trStealthIn, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dSI.initiation_gap_closers).toEqual([
      expect.objectContaining({ by: 'axe', via: 'silver_edge', kind: 'item', from_dist: 1200, to_dist: 250 }),
    ]);
    const trStealthOut = makeDeathTrace({
      enemyPos: (sec) => (sec < 94 ? [400, 0] : [1400, 0]),
      extraNames: ['item_silver_edge'],
      itemUses: [[93.5, 1, 11, 18]],
    });
    const dSO: any = runTraceTool(trStealthOut, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dSO.initiation_gap_closers).toEqual([]);

    // Targeted displacement items (`force_staff`, `hurricane_pike`, `harpoon`): must check BOTH recorded target
    // and target-appropriate displacement before attributing an initiation event (never blame caster walking).
    // (a) Codex exact scenario: Axe walks 1200 -> 1000 while Force Staffing teammate Lion (Lion does NOT close onto me):
    // MUST NOT emit an Axe `force_staff` gap-closer; retain only `attackers_item_uses` with `to_hero: 'lion'`.
    const trForceAllyNoClose = makeDeathTrace({
      enemyPos: (sec) => (sec < 96 ? [1200, 0] : [1000, 0]),
      supportPos: (sec) => (sec < 96 ? [1500, 0] : [2100, 0]), // Lion pushed away from me
      itemUses: [[95.4, 1, 10, 19, 2]], // Axe (1) uses item_force_staff (10) on Lion (2)
    });
    const dFANC: any = runTraceTool(trForceAllyNoClose, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dFANC.initiation_gap_closers).toEqual([]);
    expect(dFANC.attackers_item_uses).toEqual([
      expect.objectContaining({ by: 'axe', item: 'force_staff', to_hero: 'lion' }),
    ]);

    // (b) Axe Force Staffs teammate Lion INTO me (Lion pushed 1000 -> 400): attributes to Lion's displacement with `target: 'lion'`.
    const trForceAllyIn = makeDeathTrace({
      enemyPos: () => [1200, 0],
      supportPos: (sec) => (sec < 96 ? [1000, 0] : [400, 0]),
      itemUses: [[95.4, 1, 10, 20, 2]],
    });
    const dFAI: any = runTraceTool(trForceAllyIn, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dFAI.initiation_gap_closers).toEqual([
      expect.objectContaining({ by: 'axe', target: 'lion', via: 'force_staff', kind: 'item', from_dist: 1000, to_dist: 400 }),
    ]);
    expect(deathRow(dFAI).enemies.gap_closers).toEqual([
      expect.objectContaining({ by: 'axe', target: 'lion', via: 'force_staff', from_dist: 1000, to_dist: 400 }),
    ]);

    // (c) Self-cast Force Staff closing 1000 -> 400 IS included; Force Staff pushing `me` 1000 -> 400 toward Axe IS included;
    // Hurricane Pike cast on `me` (pushes apart) and legacy 4-col Force Staff without recorded target are EXCLUDED.
    const trSelfForce = makeDeathTrace({
      enemyPos: (sec) => (sec < 96 ? [1000, 0] : [400, 0]),
      itemUses: [[95.4, 1, 10, 21, 1]], // Axe self-Force Staff
    });
    expect(runTraceTool(trSelfForce, 'death_context', { hero: 'beastmaster' }).deaths[0].initiation_gap_closers).toEqual([
      expect.objectContaining({ by: 'axe', via: 'force_staff', kind: 'item', from_dist: 1000, to_dist: 400 }),
    ]);

    const trForceMe = makeDeathTrace({
      mePos: (sec) => (sec < 96 ? [0, 0] : [600, 0]),
      enemyPos: () => [1000, 0],
      itemUses: [[95.4, 1, 10, 22, 0]], // Axe Force Staffs Beastmaster (0) toward Axe
    });
    expect(runTraceTool(trForceMe, 'death_context', { hero: 'beastmaster' }).deaths[0].initiation_gap_closers).toEqual([
      expect.objectContaining({ by: 'axe', target: 'beastmaster', via: 'force_staff', kind: 'item', from_dist: 1000, to_dist: 400 }),
    ]);

    const trPikeEnemy = makeDeathTrace({
      mePos: (sec) => (sec < 96 ? [0, 0] : [600, 0]),
      enemyPos: () => [1000, 0],
      extraNames: ['item_hurricane_pike'],
      itemUses: [[95.4, 1, 11, 23, 0]], // Hurricane Pike on enemy never closes gap
    });
    expect(runTraceTool(trPikeEnemy, 'death_context', { hero: 'beastmaster' }).deaths[0].initiation_gap_closers).toEqual([]);

    const trLegacy4ColForce = makeDeathTrace({
      enemyPos: (sec) => (sec < 96 ? [1200, 0] : [1000, 0]),
      itemUses: [[95.4, 1, 10, 24]], // Legacy 4-col item_use: target unknown -> never assume caster Force Staff
    });
    const dcLegacyForce: any = runTraceTool(trLegacy4ColForce, 'death_context', { hero: 'beastmaster' });
    expect(dcLegacyForce.deaths[0].initiation_gap_closers).toEqual([]);
    expect(dcLegacyForce.gaps).toContainEqual({ topic: 'initiation_gap_closers', reason: 'item_use_targets_missing_in_trace' });

    // (e) Support Lion deals 0 damage and casts 0 spells on me, ONLY Force Staffs damage-dealing Axe (1000 -> 400):
    // Lion enters involvedEnemies via the recorded target so both `attackers_item_uses` and `initiation_gap_closers` capture it.
    const trSupportForceAxe = makeDeathTrace({
      enemyPos: (sec) => (sec < 96 ? [1000, 0] : [400, 0]),
      supportPos: () => [1400, 0],
      casts: [],
      itemUses: [[95.4, 2, 10, 27, 1]], // Lion (2) Force Staffs Axe (1) onto me
    });
    const dSFA: any = runTraceTool(trSupportForceAxe, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dSFA.attackers_item_uses).toEqual([
      expect.objectContaining({ by: 'lion', item: 'force_staff', to_hero: 'axe' }),
    ]);
    expect(dSFA.initiation_gap_closers).toEqual([
      expect.objectContaining({ by: 'lion', target: 'axe', via: 'force_staff', kind: 'item', from_dist: 1000, to_dist: 400 }),
    ]);

    // (d) Harpoon targeting `me` (pulls together 650 -> 200) IS included; Harpoon targeting an ally (`sven`) is EXCLUDED.
    const trHarpoonMe = makeDeathTrace({
      mePos: (sec) => (sec < 96 ? [0, 0] : [200, 0]),
      enemyPos: (sec) => (sec < 96 ? [650, 0] : [400, 0]),
      extraNames: ['item_harpoon'],
      itemUses: [[95.4, 1, 11, 25, 0]],
    });
    expect(runTraceTool(trHarpoonMe, 'death_context', { hero: 'beastmaster' }).deaths[0].initiation_gap_closers).toEqual([
      expect.objectContaining({ by: 'axe', target: 'beastmaster', via: 'harpoon', kind: 'item', from_dist: 650, to_dist: 200 }),
    ]);
    const trHarpoonAlly = makeDeathTrace({
      enemyPos: (sec) => (sec < 96 ? [650, 0] : [400, 0]),
      extraNames: ['item_harpoon'],
      itemUses: [[95.4, 1, 11, 26, 3]], // Harpoon on ally Sven (3), not Beastmaster (0)
    });
    expect(runTraceTool(trHarpoonAlly, 'death_context', { hero: 'beastmaster' }).deaths[0].initiation_gap_closers).toEqual([]);
  });

  it('honors unknown-is-not-false across blanked item_uses, controls, items, damage, states, and max_hp', () => {
    // 1. Missing item_uses
    const rNoItemUses: any = runTraceTool(makeDeathTrace({ itemUses: null }), 'death_context', { hero: 'beastmaster' });
    expect(rNoItemUses.deaths[0].ready_items_not_used).toBeNull();
    expect(rNoItemUses.deaths[0].attackers_item_uses).toBeNull();
    expect(rNoItemUses.deaths[0].initiation_gap_closers).toBeNull();
    expect(rNoItemUses.deaths[0].my_item_uses).toBeNull();
    expect(rNoItemUses.gaps).toContainEqual({ topic: 'item_uses', reason: 'item_uses_missing_in_trace' });

    // 2. Missing controls -> contact onset & contact-dependent movement stay null while endpoints & waypoints stay known.
    const dNoCtrl: any = runTraceTool(makeDeathTrace({ controls: null }), 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dNoCtrl.first_spell_block_dt).toBeNull();
    expect(dNoCtrl.unblocked_gaps_after_first_spell_block).toBeNull();
    expect(dNoCtrl.max_unblocked_gap_after_first_spell_block).toBeNull();
    expect(dNoCtrl.hp_pct_at_first_spell_block).toBeNull();
    expect(dNoCtrl.hp_pct_at_final_spell_block_start).toBeNull();
    expect(dNoCtrl.item_blocked_intervals).toBeNull();
    expect(dNoCtrl.item_blocked_seconds_in_window).toBeNull();
    expect(dNoCtrl.continuous_item_block_to_death_seconds).toBeNull();
    expect(dNoCtrl.max_item_unblocked_gap_after_first_item_block).toBeNull();
    expect(dNoCtrl.lethal_drop).toBeNull();
    expect(dNoCtrl.movement_context.contact_dt).toBeNull();
    expect(dNoCtrl.movement_context.my_path_distance).toBeNull();
    expect(dNoCtrl.movement_context.my_closing_toward_attackers).toBeNull();
    expect(dNoCtrl.movement_context.attackers_closing_toward_me).toBeNull();
    expect(dNoCtrl.movement_context.closest_attacker_dist.at_contact).toBeNull();
    expect(dNoCtrl.movement_context.closest_attacker_dist.min_while_unblocked).toBeNull();
    expect(dNoCtrl.movement_context.closest_attacker_dist.at_window_start).toBe(400);
    expect(dNoCtrl.movement_context.nearest_ally_dist.at_contact).toBeNull();
    expect(dNoCtrl.movement_context.nearest_ally_dist.at_window_start).toBe(800);
    expect(dNoCtrl.movement_context.nearest_ally_dist.at_death).toBe(800);
    expect(dNoCtrl.movement_context.waypoints.length).toBeGreaterThan(0);

    // 3. Missing items / missing damage / missing max_hp (with or without controls) / missing ally sample
    const dNoItems: any = runTraceTool(makeDeathTrace({ items: null }), 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dNoItems.ready_items_not_used).toBeNull();

    const dNoDmg: any = runTraceTool(makeDeathTrace({ damage: null }), 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dNoDmg.attackers_item_uses).toBeNull();
    expect(dNoDmg.initiation_gap_closers).toBeNull();
    expect(dNoDmg.movement_context.my_closing_toward_attackers).toBeNull();

    // Blanking only max_hp (even when me moves after sec 95 and no spell block exists) must NOT fall back
    // to lastAliveSec as contact: contact-dependent movement stays null while waypoints stay known.
    const movePostContact = (sec: number): [number, number] => (sec <= 95 ? [0, 0] : [400, 0]);
    const dFullHp: any = runTraceTool(makeDeathTrace({ mePos: movePostContact, enemyPos: () => [800, 0] }), 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dFullHp.movement_context.contact_dt).toBe(-5);
    expect(dFullHp.movement_context.my_closing_toward_attackers).toBe(0);

    const dNoMaxHpNoStun: any = runTraceTool(makeDeathTrace({ maxHp: null, mePos: movePostContact, enemyPos: () => [800, 0] }), 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dNoMaxHpNoStun.lethal_drop).toBeNull();
    expect(dNoMaxHpNoStun.movement_context.contact_dt).toBeNull();
    expect(dNoMaxHpNoStun.movement_context.my_path_distance).toBeNull();
    expect(dNoMaxHpNoStun.movement_context.my_closing_toward_attackers).toBeNull();
    expect(dNoMaxHpNoStun.movement_context.attackers_closing_toward_me).toBeNull();
    expect(dNoMaxHpNoStun.movement_context.closest_attacker_dist.at_contact).toBeNull();
    expect(dNoMaxHpNoStun.movement_context.nearest_ally_dist.at_contact).toBeNull();
    expect(dNoMaxHpNoStun.movement_context.waypoints.length).toBeGreaterThan(0);

    const dNoMaxHp: any = runTraceTool(makeDeathTrace({ maxHp: null, controls: { stunned: [[97, 100]] } }), 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dNoMaxHp.hp_pct_at_first_spell_block).toBeNull();
    expect(dNoMaxHp.hp_pct_at_final_spell_block_start).toBeNull();
    expect(dNoMaxHp.lethal_drop).toBeNull();
    expect(dNoMaxHp.movement_context.contact_dt).toBeNull();

    const trBlankAlly: any = makeDeathTrace();
    trBlankAlly.states[3].x[95] = null; // ally Sven unsampled at contact second
    const dBlankAlly: any = runTraceTool(trBlankAlly, 'death_context', { hero: 'beastmaster' }).deaths[0];
    expect(dBlankAlly.movement_context.nearest_ally_dist.at_contact).toBeNull();
  });

  it('enriches replay_query hero_track with 1 Hz step_units, nearest enemy/ally distances, and active controls (half-open end & null on missing samples)', () => {
    const r: any = heroTrack(fixture, { hero: 'beastmaster', from: '36:00', to: '36:05' });
    expect(r.seconds).toHaveLength(6);
    expect(r.seconds[0].step_units).toBeNull();
    expect(typeof r.seconds[1].step_units).toBe('number');
    expect(typeof r.seconds[1].nearest_enemy_dist).toBe('number');
    expect(typeof r.seconds[1].nearest_ally_dist).toBe('number');
    // At 36:03 (sec 2163) and 36:04 (sec 2164) BM is taunted/stunned during Death #9.
    const s3603 = r.seconds.find((x: any) => x.clock === '36:03');
    const s3604 = r.seconds.find((x: any) => x.clock === '36:04');
    expect(s3603.controls).toContain('taunted');
    expect(s3604.controls).toContain('stunned');
    expect(r.seconds[0]).not.toHaveProperty('controls');

    // Exclusive end timestamp (`[start, end)`): `stunned: [[95, 96]]` marks sec 95 stunned and sec 96 unblocked!
    const trBoundary = makeDeathTrace({ controls: { stunned: [[95, 96]] } });
    const rBound: any = heroTrack(trBoundary, { hero: 'beastmaster', from: 94, to: 97 });
    expect(rBound.seconds.find((x: any) => x.clock === '1:34')).not.toHaveProperty('controls');
    expect(rBound.seconds.find((x: any) => x.clock === '1:35').controls).toEqual(['stunned']);
    expect(rBound.seconds.find((x: any) => x.clock === '1:36')).not.toHaveProperty('controls');

    // Unobserved control end (`[95, 99, 'unobserved_end']`) MUST NOT publish verified stun across 95–98;
    // instead marks `controls: null` and emits an explicit controls gap (matching `fightReport.js`).
    const trUnobs = makeDeathTrace({ controls: { stunned: [[95, 99, 'unobserved_end'] as any] } });
    const rUnobs: any = heroTrack(trUnobs, { hero: 'beastmaster', from: 94, to: 99 });
    expect(rUnobs.seconds.find((x: any) => x.clock === '1:34')).not.toHaveProperty('controls');
    for (const clk of ['1:35', '1:36', '1:37', '1:38']) {
      expect(rUnobs.seconds.find((x: any) => x.clock === clk).controls).toBeNull();
    }
    expect(rUnobs.seconds.find((x: any) => x.clock === '1:39')).not.toHaveProperty('controls');
    expect(rUnobs.gaps).toContainEqual({ topic: 'controls', reason: 'unobserved_control_end_in_window' });

    // Blank an enemy position -> nearest_enemy_dist stays null while nearest_ally_dist stays known.
    const axeIdx = fixture.heroes.findIndex((h: any) => h.key === 'axe');
    const k = 2162 - fixture.t0;
    const blankEnemy = {
      ...fixture,
      states: fixture.states.map((st: any, i: number) => (i === axeIdx ? { ...st, x: st.x.map((v: any, j: number) => (j === k ? null : v)) } : st)),
    };
    const rBlank: any = heroTrack(blankEnemy, { hero: 'beastmaster', from: '36:02', to: '36:02' });
    expect(rBlank.seconds[0].nearest_enemy_dist).toBeNull();
    expect(typeof rBlank.seconds[0].nearest_ally_dist).toBe('number');
  });

  it('verifyReview rejects sign inversions on my_closing_toward_attackers while allowing prepositional enemy phrases and enemy-subject attackers_closing_toward_me', () => {
    const src = {
      ref: 'death:beastmaster:9',
      t: 2165.5,
      clock: '36:05',
      movement_context: {
        my_closing_toward_attackers: 1381,
        attackers_closing_toward_me: 397,
      },
    };
    const ok = verifyReview({
      verdict: '36:05 接战前你向敌方推进 +1381 码。',
      findings: [{ title: '走位', claim: '你推进了 +1381 码。', fix: '保持距离。', evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 向敌方推进 +1381 码，对手拉近 +397 码。' }] }],
    }, [src]);
    expect(ok.problems.filter((p: any) => !p.soft)).toEqual([]);

    const inverted = verifyReview({
      verdict: '36:05 接战前你向敌方推进 -1381 码。',
      findings: [{ title: '走位', claim: '向敌方推进 -1381 码。', fix: '保持距离。', evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 移动 -1381 码。' }] }],
    }, [src]);
    expect(inverted.problems.some((p: any) => p.where === 'verdict' && p.text === '-1381')).toBe(true);
    expect(inverted.problems.some((p: any) => p.where === 'finding' && p.text === '-1381')).toBe(true);
    expect(inverted.problems.some((p: any) => p.where === 'finding' && p.kind === 'moment' && p.text.includes('-1381'))).toBe(true);
  });

  it('keeps control-chain, cast-opportunity, and contact movement metrics null with explicit gap on unobserved_end control spans (while ignoring spans outside the death window)', () => {
    // 1. Overlapping unobserved_end span `[95, 99, 'unobserved_end']` on death at t = 100:
    // must NOT treat [95, 99] as confirmed blocking (nor publish lethal_drop { min: 1, max: 1 } or contact movement).
    const trUnobs = makeDeathTrace({
      controls: { stunned: [[95, 99, 'unobserved_end'] as any] },
      items: {
        item_black_king_bar: { held: [[0, 120]], cd: [] },
      },
      hpSeries: (s) => (s <= 95 ? 2000 : Math.max(200, 2000 - (s - 95) * 450)),
      damage: [[95, 1, 0, -1, 1500]],
    });
    const dcUnobs: any = runTraceTool(trUnobs, 'death_context', { hero: 'beastmaster' });
    const d = dcUnobs.deaths[0];
    expect(d.disable_seconds_in_window).toBeNull();
    expect(d.spell_blocked_seconds_in_window).toBeNull();
    expect(d.item_blocked_seconds_in_window).toBeNull();
    expect(d.root_seconds_in_window).toBeNull();
    expect(d.seconds_before_first_disable).toBeNull();
    expect(d.control_intervals).toBeNull();
    expect(d.spell_blocked_intervals).toBeNull();
    expect(d.item_blocked_intervals).toBeNull();
    expect(d.continuous_spell_block_to_death_seconds).toBeNull();
    expect(d.continuous_item_block_to_death_seconds).toBeNull();
    expect(d.unblocked_seconds_from_first_damage).toBeNull();
    expect(d.spell_blocked_at_first_damage).toBeNull();
    expect(d.first_spell_block_dt).toBeNull();
    expect(d.unblocked_gaps_after_first_spell_block).toBeNull();
    expect(d.max_unblocked_gap_after_first_spell_block).toBeNull();
    expect(d.max_item_unblocked_gap_after_first_item_block).toBeNull();
    expect(d.hp_pct_at_first_spell_block).toBeNull();
    expect(d.hp_pct_at_final_spell_block_start).toBeNull();
    expect(d.lethal_drop).toBeNull();
    // Contact-dependent movement fields stay null; independent endpoints & waypoints remain populated.
    expect(d.movement_context.contact_dt).toBeNull();
    expect(d.movement_context.my_closing_toward_attackers).toBeNull();
    expect(d.movement_context.attackers_closing_toward_me).toBeNull();
    expect(d.movement_context.closest_attacker_dist.min_while_unblocked).toBeNull();
    expect(d.movement_context.closest_attacker_dist.at_window_start).toBeTypeOf('number');
    expect(d.movement_context.waypoints.length).toBeGreaterThan(0);
    // Explicit gap emitted (and NOT the misleading incomplete-hero-state gap).
    expect(dcUnobs.gaps).toContainEqual({ topic: 'control_intervals', reason: 'unobserved_control_end_in_death_window' });
    expect(dcUnobs.gaps).not.toContainEqual({ topic: 'control_intervals', reason: 'hero_state_samples_incomplete_in_death_window' });

    // `ability_audit` shares `deathControlSummary`: unused-death row also stays null with gap.
    const aaUnobs: any = runTraceTool(trUnobs, 'ability_audit', { hero: 'beastmaster', ability: 'beastmaster_primal_roar' });
    expect(aaUnobs.deaths_with_it_ready_and_not_cast[0]).toMatchObject({
      spell_blocked_seconds_in_window: null,
      continuous_spell_block_to_death_seconds: null,
      unblocked_seconds_from_first_damage: null,
    });
    expect(aaUnobs.gaps).toContainEqual({ topic: 'control_intervals', reason: 'unobserved_control_end_in_death_window' });

    // 2. Legacy 2-tuple control auto-closed at traceEnd (`[95, 119]` on n = 120) is also rejected as unobserved end.
    const trLegacyEnd = makeDeathTrace({
      controls: { stunned: [[95, 119]] },
      hpSeries: (s) => (s <= 95 ? 2000 : Math.max(200, 2000 - (s - 95) * 450)),
      damage: [[95, 1, 0, -1, 1500]],
    });
    const dcLegacy: any = runTraceTool(trLegacyEnd, 'death_context', { hero: 'beastmaster' });
    expect(dcLegacy.deaths[0].lethal_drop).toBeNull();
    expect(dcLegacy.deaths[0].spell_blocked_intervals).toBeNull();
    expect(dcLegacy.gaps).toContainEqual({ topic: 'control_intervals', reason: 'unobserved_control_end_in_death_window' });

    // 3. An unobserved_end span strictly OUTSIDE the death window `[88, 100]` does NOT null out death at t = 100.
    const trOutside = makeDeathTrace({
      controls: { stunned: [[20, 25, 'unobserved_end'] as any, [95, 100]] },
      hpSeries: (s) => (s <= 95 ? 2000 : Math.max(200, 2000 - (s - 95) * 450)),
      damage: [[95, 1, 0, -1, 1500]],
    });
    const dcOutside: any = runTraceTool(trOutside, 'death_context', { hero: 'beastmaster' });
    expect(dcOutside.deaths[0].spell_blocked_seconds_in_window).toBe(5);
    expect(dcOutside.deaths[0].continuous_spell_block_to_death_seconds).toBe(5);
    expect(dcOutside.deaths[0].lethal_drop.unblocked_spell_seconds).toEqual({ min: 0, max: 0 });
    expect(dcOutside.gaps).not.toContainEqual({ topic: 'control_intervals', reason: 'unobserved_control_end_in_death_window' });
  });

  it('emits smokes_missing_in_trace gap when smokes stream is absent while preserving verified mobility events', () => {
    // Fixture 9100904020 has no `smokes` array: death #5 has `initiation_gap_closers: []` AND explicit smoke gap,
    // while death #9 retains its verified Blink/Phantom Strike gap-closers alongside the smoke gap.
    const dc5: any = runTraceTool(fixture, 'death_context', { hero: 'beastmaster', index: 5 });
    expect(dc5.deaths[0].initiation_gap_closers).toEqual([]);
    expect(dc5.deaths[0].enemy_active_buffs_in_window).toBeNull();
    expect(dc5.gaps).toContainEqual({ topic: 'smokes', reason: 'smokes_missing_in_trace' });

    const dc9: any = runTraceTool(fixture, 'death_context', { hero: 'beastmaster', index: 9 });
    expect(dc9.deaths[0].initiation_gap_closers.length).toBeGreaterThanOrEqual(2);
    expect(dc9.gaps).toContainEqual({ topic: 'smokes', reason: 'smokes_missing_in_trace' });

    // When `smokes: []` IS present in the trace, the missing-smokes gap is absent.
    const dcWithSmokes: any = runTraceTool(makeDeathTrace({ smokes: [] }), 'death_context', { hero: 'beastmaster' });
    expect(dcWithSmokes.gaps).not.toContainEqual({ topic: 'smokes', reason: 'smokes_missing_in_trace' });
  });

  it('measures pre-contact closing distances against nearest attacker rather than attacker centroid (flanking and symmetric convergence)', () => {
    // 1. Flanking: attackers fixed at x = -1000 and +1000; player walks 0 -> +350 before contact at t = 95.
    // Nearest attacker distance shrinks 1000 -> 650 (+350 closing, NOT -350 away from centroid at 0).
    const trFlank = makeDeathTrace({
      mePos: (sec) => (sec <= 88 ? [0, 0] : [350, 0]),
      enemyPos: () => [1000, 0],
      supportPos: () => [-1000, 0],
      damage: [[96, 1, 0, -1, 1000], [96, 2, 0, -1, 1000]],
      hpSeries: (s) => (s <= 95 ? 2000 : 800),
    });
    const mcFlank: any = runTraceTool(trFlank, 'death_context', { hero: 'beastmaster' }).deaths[0].movement_context;
    expect(mcFlank.my_closing_toward_attackers).toBe(350);
    expect(mcFlank.attackers_closing_toward_me).toBe(0);

    // 2. Symmetric convergence: two attackers close symmetrically from ±1000 to ±300 while player stands still at 0.
    // Nearest attacker distance shrinks 1000 -> 300 (+700 attacker closing, NOT 0 from stationary centroid).
    const trConverge = makeDeathTrace({
      mePos: () => [0, 0],
      enemyPos: (sec) => (sec <= 88 ? [1000, 0] : [300, 0]),
      supportPos: (sec) => (sec <= 88 ? [-1000, 0] : [-300, 0]),
      damage: [[96, 1, 0, -1, 1000], [96, 2, 0, -1, 1000]],
      hpSeries: (s) => (s <= 95 ? 2000 : 800),
    });
    const mcConv: any = runTraceTool(trConverge, 'death_context', { hero: 'beastmaster' }).deaths[0].movement_context;
    expect(mcConv.my_closing_toward_attackers).toBe(0);
    expect(mcConv.attackers_closing_toward_me).toBe(700);

    // 3. Pure retreat perpendicular from flankers: (0,0) -> (0,-500) moves farther from BOTH flankers (1000 -> 1118, -118).
    const trRetreat = makeDeathTrace({
      mePos: (sec) => (sec <= 88 ? [0, 0] : [0, -500]),
      enemyPos: () => [1000, 0],
      supportPos: () => [-1000, 0],
      damage: [[96, 1, 0, -1, 1000], [96, 2, 0, -1, 1000]],
      hpSeries: (s) => (s <= 95 ? 2000 : 800),
    });
    const mcRetreat: any = runTraceTool(trRetreat, 'death_context', { hero: 'beastmaster' }).deaths[0].movement_context;
    expect(mcRetreat.my_closing_toward_attackers).toBe(-118);
  });
});
