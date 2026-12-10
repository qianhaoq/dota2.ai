import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createTraceBuilder, linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import { briefItemImpact, itemImpact } from '../../lib/agent/itemImpact.js';
import { buildCheck } from '../../lib/agent/situationTools.js';
import { reviewToolkit, verifyReview, verifyText } from '../../lib/agent/deepReview.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { EvidenceRecordView } from '../agent/EvidenceCard';

const realTrace = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);
const realMatch = JSON.parse(
  readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'),
);

/**
 * Synthetic 5-tuple trace modelling NGA #92-B:
 * Storm Spirit finishes Orchid at 14:30 (870s) and BKB at 20:00 (1200s);
 * Enemy Puck finishes Eul's at 15:20 (920s, +50s), PA finishes BKB at 18:00 (1080s, +210s) and Nullifier at 25:00 (1500s),
 * Enemy Abaddon finishes Lotus Orb at 22:00 (1320s, +450s), Enemy Lion holds Force Staff at 17:00 (1020s).
 */
function buildStormOrchidTrace() {
  const names: string[] = [];
  const id = (s: string) => {
    const idx = names.indexOf(s);
    if (idx >= 0) return idx;
    names.push(s);
    return names.length - 1;
  };

  const heroes = [
    { key: 'storm_spirit', npc: 'npc_dota_hero_storm_spirit', team: 2, hero_id: 17 },
    { key: 'axe', npc: 'npc_dota_hero_axe', team: 2, hero_id: 2 },
    { key: 'puck', npc: 'npc_dota_hero_puck', team: 3, hero_id: 13 },
    { key: 'phantom_assassin', npc: 'npc_dota_hero_phantom_assassin', team: 3, hero_id: 44 },
    { key: 'lion', npc: 'npc_dota_hero_lion', team: 3, hero_id: 26 },
    { key: 'abaddon', npc: 'npc_dota_hero_abaddon', team: 3, hero_id: 102 },
  ];

  const stormNpc = id('npc_dota_hero_storm_spirit');
  const axeNpc = id('npc_dota_hero_axe');
  const puckNpc = id('npc_dota_hero_puck');
  const puckIllusion = id('illusion:npc_dota_hero_puck');
  const paNpc = id('npc_dota_hero_phantom_assassin');
  const lionNpc = id('npc_dota_hero_lion');
  const abaNpc = id('npc_dota_hero_abaddon');

  const itemOrchid = id('item_orchid');
  const itemBkb = id('item_black_king_bar');
  const itemCyclone = id('item_cyclone');
  const itemLotus = id('item_lotus_orb');
  const itemNullifier = id('item_nullifier');
  const itemAbyssal = id('item_abyssal_blade');
  const itemSphere = id('item_sphere');
  const modBkb = id('modifier_black_king_bar_immune');
  const modRage = id('modifier_life_stealer_rage');

  const items = [
    // Storm Spirit (seat 0): Orchid 14:30 (870s), BKB 20:00 (1200s)
    {
      item_orchid: { held: [[870, 2000]], cd: [] },
      item_black_king_bar: { held: [[1200, 2000]], cd: [] },
    },
    // Axe (seat 1): Abyssal 21:00 (1260s)
    {
      item_abyssal_blade: { held: [[1260, 2000]], cd: [] },
    },
    // Puck (seat 2): Eul's 15:20 (920s), Linken's 23:00 (1380s)
    {
      item_cyclone: { held: [[920, 2000]], cd: [] },
      item_sphere: { held: [[1380, 2000]], cd: [] },
    },
    // PA (seat 3): BKB 18:00 (1080s), Nullifier 25:00 (1500s)
    {
      item_black_king_bar: { held: [[1080, 2000]], cd: [] },
      item_nullifier: { held: [[1500, 2000]], cd: [] },
    },
    // Lion (seat 4)
    {
      item_force_staff: { held: [[1020, 2000]], cd: [] },
    },
    // Abaddon (seat 5): Lotus Orb 22:00 (1320s)
    {
      item_lotus_orb: { held: [[1320, 2000]], cd: [] },
    },
  ];

  // 5-tuple item_uses: [t, actorIdx, itemIdx, row, targetIdx]
  const item_uses: any[] = [
    // 1. 16:00 (960s) Storm Orchids Puck -> Puck self-Eul's at 961.2s (+1.2s)
    [960, stormNpc, itemOrchid, 10, puckNpc],
    [961.2, puckNpc, itemCyclone, 11, puckNpc],

    // 2. 17:30 (1050s) Storm Orchids Puck -> Puck self-Eul's at 1050.8s (+0.8s)
    [1050, stormNpc, itemOrchid, 20, puckNpc],
    [1050.8, puckNpc, itemCyclone, 21, puckNpc],

    // 3. 18:40 (1120s) Storm Orchids Puck -> Puck cyclones Storm (cast_on: 'me') at 1121.5s (+1.5s)
    [1120, stormNpc, itemOrchid, 30, puckNpc],
    [1121.5, puckNpc, itemCyclone, 31, stormNpc],

    // 4. 22:30 (1350s) Storm Orchids Lion -> enemy Abaddon casts Lotus on Lion (+0.6s), Lion dies at 1354s (+4s)
    [1350, stormNpc, itemOrchid, 40, lionNpc],
    [1350.6, abaNpc, itemLotus, 41, lionNpc],

    // 5. 23:10 (1390s) Storm accidentally Orchids Puck's illusion -> counted only in uses_on_illusions
    [1390, stormNpc, itemOrchid, 50, puckIllusion],

    // 6. 24:00 (1440s) Storm Orchids PA -> PA presses BKB (+0.5s); BKB modifier at +0.6s must be deduplicated
    [1440, stormNpc, itemOrchid, 60, paNpc],
    [1440.5, paNpc, itemBkb, 61, null],

    // 7. 26:00 (1560s) Storm Orchids PA -> PA gains non-BKB debuff immunity modifier at +1.0s
    [1560, stormNpc, itemOrchid, 70, paNpc],

    // Storm self-BKB use (untargeted)
    [1441, stormNpc, itemBkb, 80, null],

    // Axe Abyssal use on PA
    [1500, axeNpc, itemAbyssal, 90, paNpc],
  ];

  // deaths: [t, victimIdx, killerIdx, row]
  const deaths: any[] = [
    [1354, lionNpc, stormNpc, 45], // Lion dies 4s after Orchid at 1350s
    [1000, puckNpc, stormNpc, 18], // Puck dies 40s after Orchid at 960s (outside 10s window)
  ];

  // modifiers: [t, targetIdx, modIdx, attackerIdx, add(1/0), stun, kind('i'|'r'|'s'|'t'), row]
  const modifiers: any[] = [
    [1440.6, paNpc, modBkb, paNpc, 1, 0, 'i', 62], // Within 1s of PA BKB item_use -> deduplicated
    [1561.0, paNpc, modRage, paNpc, 1, 0, 'i', 72], // Non-BKB debuff immunity -> recorded
  ];

  return {
    schema: 'dota2.ai/match-trace@1',
    match_id: 9100999999,
    t0: 0,
    n: 2000,
    heroes,
    names,
    items,
    item_uses,
    deaths,
    modifiers,
    purchases: [],
    buildings: [],
    casts: [],
    damage: [],
    states: heroes.map(() => ({ alive: Array(2000).fill(1), x: Array(2000).fill(0), y: Array(2000).fill(0), hp: Array(2000).fill(1000), mhp: Array(2000).fill(1000), mana: Array(2000).fill(500), mm: Array(2000).fill(500), lv: Array(2000).fill(12), nw: Array(2000).fill(8000) })),
  };
}

describe('Active big item impact & enemy counter-item timing windows (#595)', () => {
  it('captures Storm Spirit Orchid vs Puck Eul\'s, ally Lotus save, illusion separation, BKB dedup, and excludes enemy Nullifier', () => {
    const trace = buildStormOrchidTrace();
    const res: any = itemImpact(trace, { hero: 'storm_spirit' }, { lang: 'zh', match: { patch: 61 } });
    expect(res.error).toBeUndefined();
    expect(res.ref).toBe('item_impact:storm_spirit');
    expect(res.has_item_uses).toBe(true);
    expect(res.has_target_data).toBe(true);
    expect(res.items.map((x: any) => x.item)).toEqual(['orchid', 'black_king_bar']);

    const orchid = res.items[0];
    expect(orchid.first_held).toBe('14:30');
    expect(orchid.uses_total).toBe(7);
    expect(orchid.uses_on_enemy_heroes).toBe(6);
    expect(orchid.uses_on_illusions).toBe(1);
    expect(orchid.uses_by_target).toEqual({ puck: 3, lion: 1, phantom_assassin: 2 });
    expect(orchid.target_died_within_10s).toBe(1);
    expect(orchid.target_died_within_10s_by_target).toEqual({ lion: 1 });

    // 5s counter responses: 2x Puck self-Eul's, 1x Puck Eul's cast on Storm ('me'), 1x Abaddon Lotus save on Lion,
    // 1x PA BKB (deduplicated with BKB modifier), 1x PA non-BKB immunity modifier.
    expect(orchid.target_counter_responses_within_5s).toHaveLength(6);
    expect(orchid.target_counter_responses_within_5s[0]).toMatchObject({
      clock: '16:00', target: 'puck', dt_seconds: 1.2, response_item: 'cyclone', by: 'target', cast_on: 'self',
    });
    expect(orchid.target_counter_responses_within_5s[2]).toMatchObject({
      clock: '18:40', target: 'puck', dt_seconds: 1.5, response_item: 'cyclone', by: 'target', cast_on: 'me',
    });
    expect(orchid.target_counter_responses_within_5s[3]).toMatchObject({
      clock: '22:30', target: 'lion', dt_seconds: 0.6, response_item: 'lotus_orb', by: 'abaddon', cast_on: 'target',
    });
    expect(orchid.target_counter_responses_within_5s[4]).toMatchObject({
      clock: '24:00', target: 'phantom_assassin', dt_seconds: 0.5, response_item: 'black_king_bar', by: 'target', cast_on: 'self',
    });
    expect(orchid.target_counter_responses_within_5s[5]).toMatchObject({
      clock: '26:00', target: 'phantom_assassin', dt_seconds: 1, response_modifier: 'modifier_life_stealer_rage', by: 'target', cast_on: 'self',
    });

    // Enemy counter items window: Puck Eul's (+50s), PA BKB (+210s), Abaddon Lotus (+450s), Puck Linken's (+510s).
    // Critical: PA's Nullifier (enemy-only offensive dispel) MUST NOT be listed as a defensive counter to Orchid!
    const counterItems = orchid.enemy_counter_items_window;
    expect(counterItems.some((c: any) => c.item === 'nullifier')).toBe(false);
    expect(counterItems.find((c: any) => c.enemy === 'puck' && c.item === 'cyclone')).toMatchObject({
      enemy_first_held: '15:20',
      seconds_after_my_item: 50,
      counter_kinds: ['basic_dispel', 'invulnerable'],
    });
    expect(counterItems.find((c: any) => c.enemy === 'phantom_assassin' && c.item === 'black_king_bar')).toMatchObject({
      enemy_first_held: '18:00',
      seconds_after_my_item: 210,
      counter_kinds: ['debuff_immunity'],
    });
    expect(counterItems.find((c: any) => c.enemy === 'abaddon' && c.item === 'lotus_orb')).toMatchObject({
      enemy_first_held: '22:00',
      seconds_after_my_item: 450,
      counter_kinds: ['basic_dispel', 'spell_reflect'],
    });
    expect(counterItems.find((c: any) => c.enemy === 'puck' && c.item === 'sphere')).toMatchObject({
      enemy_first_held: '23:00',
      seconds_after_my_item: 510,
      counter_kinds: ['spell_block'],
    });

    // Storm's own BKB is a self/ally defensive item -> no enemy_counter_items_window attached.
    const bkb = res.items[1];
    expect(bkb.active_role).toBe('self_or_ally');
    expect(bkb.uses_total).toBe(1);
    expect(bkb.uses_untargeted).toBe(1);
    expect(bkb).not.toHaveProperty('enemy_counter_items_window');

    // briefItemImpact trims enemy counters to <= 6m (+360s) horizon and keeps detail_hint digit-free.
    const brief = briefItemImpact(res)!;
    expect(brief.detail_hint).not.toMatch(/\d/);
    expect(brief.items[0].enemy_counters_within_6m.map((c: any) => c.item)).toEqual(['cyclone', 'black_king_bar']);
    expect(brief.items[0].counter_responses_within_5s_count).toBe(6);

    // Abyssal Blade pierces BKB -> enemy BKB is NOT listed, while Linken's & Lotus ARE listed.
    const axeRes: any = itemImpact(trace, { hero: 'axe' }, { lang: 'en', match: { patch: 61 } });
    const abyssal = axeRes.items.find((x: any) => x.item === 'abyssal_blade');
    expect(abyssal.enemy_counter_items_window.some((c: any) => c.item === 'black_king_bar')).toBe(false);
    expect(abyssal.enemy_counter_items_window.some((c: any) => c.item === 'sphere')).toBe(true);
    expect(abyssal.enemy_counter_items_window.some((c: any) => c.item === 'lotus_orb')).toBe(true);
  });

  it('degrades honestly on legacy 4-tuple traces (real fixture 9100904020) and blanked trace arrays (Unknown is not false)', () => {
    // 1. Real 4-tuple fixture: uses_total and enemy_counter_items_window stay readable; target fields stay null + gap.
    const legacy: any = itemImpact(realTrace, { hero: 'beastmaster' }, { lang: 'en', match: realMatch });
    expect(legacy.has_item_uses).toBe(true);
    expect(legacy.has_target_data).toBe(false);
    expect(legacy.gaps).toContainEqual({ topic: 'item_use_targets', reason: 'item_targets_not_in_trace' });
    expect(legacy.items.length).toBeGreaterThan(0);
    for (const it of legacy.items) {
      expect(typeof it.uses_total).toBe('number');
      expect(it.uses_on_enemy_heroes).toBeNull();
      expect(it.uses_on_illusions).toBeNull();
      expect(it.uses_by_target).toBeNull();
      expect(it.target_died_within_10s).toBeNull();
      expect(it.target_counter_responses_within_5s).toBeNull();
    }

    // 2. Blanked item_uses, deaths, items, and missing Wiki snapshot fallback.
    const base = buildStormOrchidTrace();
    const noUses: any = itemImpact({ ...base, item_uses: null }, { hero: 'storm_spirit' }, { match: { patch: 61 } });
    expect(noUses.has_item_uses).toBe(false);
    expect(noUses.gaps).toContainEqual({ topic: 'item_uses', reason: 'no_item_uses_in_trace' });
    expect(noUses.items[0].uses_total).toBeNull();
    expect(noUses.items[0].enemy_counter_items_window.length).toBeGreaterThan(0);

    const noDeaths: any = itemImpact({ ...base, deaths: null }, { hero: 'storm_spirit' }, { match: { patch: 61 } });
    expect(noDeaths.gaps).toContainEqual({ topic: 'deaths', reason: 'no_deaths_in_trace' });
    expect(noDeaths.items[0].target_died_within_10s).toBeNull();
    expect(noDeaths.items[0].uses_on_enemy_heroes).toBe(6);

    const noItems: any = itemImpact({ ...base, items: null }, { hero: 'storm_spirit' }, { match: { patch: 61 } });
    expect(noItems.items).toBeNull();
    expect(noItems.gaps).toContainEqual({ topic: 'player_items', reason: 'no_items_in_trace' });

    const missingOneEnemy = { ...base, items: base.items.map((x, idx) => (idx === 2 ? null : x)) };
    const partialEnemyRes: any = itemImpact(missingOneEnemy, { hero: 'storm_spirit' }, { match: { patch: 61 } });
    expect(partialEnemyRes.items[0].enemy_counter_items_window).toBeNull();
    expect(partialEnemyRes.gaps.some((g: any) => g.topic === 'enemy_counter_items_window' && g.reason.includes('puck'))).toBe(true);

    // Missing Wiki snapshot falls back cleanly to Valve item constants and still detects Puck Eul's while excluding Nullifier.
    const fallbackRes: any = itemImpact(base, { hero: 'storm_spirit' }, {
      match: { patch: 61 },
      wikiInteract: () => ({ error: 'wiki_snapshot_missing' }),
    });
    expect(fallbackRes.gaps.some((g: any) => g.topic === 'wiki_item_interactions')).toBe(true);
    expect(fallbackRes.items[0].enemy_counter_items_window.some((c: any) => c.item === 'cyclone')).toBe(true);
    expect(fallbackRes.items[0].enemy_counter_items_window.some((c: any) => c.item === 'nullifier')).toBe(false);
  });

  it('wires cleanly into buildCheck, item_analysis, replay_query, resolveRef, verifyReview, and trilingual EvidenceRecordView', async () => {
    const trace = buildStormOrchidTrace();
    const kit = reviewToolkit({ trace, hero: 'storm_spirit', lang: 'zh', match: { patch: 61 } as any })!;

    // 1. build_check embeds compact my_active_item_impact.
    const build: any = buildCheck(trace, { hero: 'storm_spirit', detail: 'brief' }, { lang: 'zh', match: { patch: 61 } });
    expect(build.my_active_item_impact?.ref).toBe('item_impact:storm_spirit');
    expect(build.my_active_item_impact?.items[0]).toMatchObject({ item: 'orchid', uses_total: 7, target_died_within_10s: 1 });

    // 2. item_analysis mode="item_impact" and replay_query mode="ref" both resolve cleanly.
    const toolRes: any = await kit.runTool('item_analysis', { hero: 'storm_spirit', mode: 'item_impact' });
    expect(toolRes.ref).toBe('item_impact:storm_spirit');
    expect(toolRes.zh_terms).toMatchObject({ basic_dispel: '弱驱散', invulnerable: '无敌/吹风', debuff_immunity: '减益免疫' });

    const byRef: any = await kit.runTool('replay_query', { mode: 'ref', ref: 'item_impact:storm_spirit' });
    expect(byRef.ref).toBe('item_impact:storm_spirit');
    expect(byRef.items[0].item).toBe('orchid');

    // 3. verifyReview accepts facts cited against item_impact:storm_spirit.
    const check = verifyReview({
      verdict: '14:30 做出紫苑后 50 秒帕克就补出吹风，对敌方施放 6 次仅 1 次 10 秒内击杀。',
      findings: [{
        title: '紫苑窗口被对手吹风反制',
        claim: '你 14:30 拿到紫苑，帕克 15:20（晚 50 秒）做出吹风；16:00 对帕克施放紫苑 1.2 秒后被自吹风化解。',
        fix: '针对帕克提前补出控制链或直接跳过紫苑转输出/保命装。',
        evidence: [{ refs: ['item_impact:storm_spirit'], fact: '14:30 紫苑共施放 7 次，帕克 15:20 做出吹风（+50 秒），16:00 1.2 秒内自吹风化解。' }],
      }],
    }, [toolRes]);
    expect(check.problems.filter((p: any) => !p.soft)).toEqual([]);

    // 4. resolveRef + EvidenceRecordView render cleanly in ZH, EN, and RU without raw enum leakage.
    for (const lang of ['zh', 'en', 'ru'] as const) {
      const ev = resolveRef(trace, 'item_impact:storm_spirit', { hero: 'storm_spirit', lang, match: { patch: 61 } });
      expect(ev).toBeTruthy();
      const html = renderToStaticMarkup(
        React.createElement(EvidenceRecordView, {
          data: { status: 'ok', ref: ev!.ref, kind: ev!.kind, record: ev!.record, names: ev!.names },
          lang,
        }),
      );
      expect(html).toContain('14:30');
      expect(html).toContain('15:20');
      expect(html).not.toContain('basic_dispel');
      expect(html).not.toContain('debuff_immunity');
      expect(html).not.toContain('spell_block');
      if (lang === 'zh') {
        expect(html).toContain('主动大件实战后效');
        expect(html).toContain('弱驱散');
      }
      if (lang === 'en') {
        expect(html).toContain('Active big item impact');
        expect(html).toContain('basic dispel');
      }
      if (lang === 'ru') {
        expect(html).toContain('Эффект активных предметов');
        expect(html).toContain('базовое развеивание');
      }
    }
  });

  it('links unlinked hero NPC names via linkHeroNames and excludes Spirit Vessel from Linken/Lotus reflect', () => {
    const trace = {
      match_id: 99990002,
      duration_s: 2100,
      heroes: [
        { slot: 0, team: 2, key: 'queen_of_pain', npc: 'npc_dota_hero_queen_of_pain' },
        { slot: 1, team: 3, key: 'anti_mage', npc: 'npc_dota_hero_anti_mage' },
      ],
      names: [
        'npc_dota_hero_queenofpain',
        'npc_dota_hero_antimage',
        'item_spirit_vessel',
      ],
      items: [
        { item_spirit_vessel: { held: [[720, 2100]], cd: [] } },
        {
          item_sphere: { held: [[1100, 2100]], cd: [] },
          item_lotus_orb: { held: [[1300, 2100]], cd: [] },
          item_black_king_bar: { held: [[1400, 2100]], cd: [] },
        },
      ],
      item_uses: [
        [780, 0, 2, 0, 1],
      ],
      deaths: [
        [786, 1, 0, 2, 1000, 1000, 0],
      ],
      modifiers: [],
      samples: [],
    };
    const res: any = itemImpact(trace, { hero: 'queen_of_pain' }, { match: { patch: 61 } as any, lang: 'en' });
    const vessel = res.items.find((i: any) => i.item === 'spirit_vessel');
    expect(vessel).toBeTruthy();
    expect(vessel.uses_total).toBe(1);
    expect(vessel.uses_on_enemy_heroes).toBe(1);
    expect(vessel.target_died_within_10s).toBe(1);
    const counters = vessel.enemy_counter_items_window;
    // Linken's Sphere does NOT block Spirit Vessel; Lotus Orb dispels it (basic_dispel) but does NOT reflect it.
    expect(counters.find((c: any) => c.item === 'sphere')).toBeUndefined();
    const lotus = counters.find((c: any) => c.item === 'lotus_orb');
    expect(lotus?.counter_kinds).toEqual(['basic_dispel']);
    const bkb = counters.find((c: any) => c.item === 'black_king_bar');
    expect(bkb?.counter_kinds).toEqual(['debuff_immunity']);
  });

  it('keeps combined counter responses null + carries gaps when trace.modifiers is missing, preserves Abyssal piercing on Wiki fallback, and lets default item_analysis pass verifyReview', async () => {
    // 1. Missing modifiers on a 5-tuple trace: never report counter_responses_within_5s_count: 0.
    const noModsTrace: any = { ...buildStormOrchidTrace(), modifiers: undefined };
    const noModsFull: any = itemImpact(noModsTrace, { hero: 'storm_spirit' }, { match: { patch: 61 } as any, lang: 'en' });
    const noModsOrchid = noModsFull.items.find((i: any) => i.item === 'orchid');
    expect(noModsOrchid.uses_total).toBe(7);
    expect(noModsOrchid.uses_on_enemy_heroes).toBe(6);
    expect(noModsOrchid.target_counter_responses_within_5s).toBeNull();
    expect(noModsFull.counter_responses_within_5s_by_item).toBeNull();
    expect(noModsFull.gaps).toEqual(expect.arrayContaining([
      { topic: 'modifiers', reason: 'no_modifiers_in_trace' },
    ]));
    const noModsBrief: any = briefItemImpact(noModsFull);
    expect(noModsBrief.counter_responses_within_5s_by_item).toBeNull();
    expect(noModsBrief.items[0].counter_responses_within_5s_count).toBeUndefined();
    expect(noModsBrief.gaps).toEqual(expect.arrayContaining([
      { topic: 'modifiers', reason: 'no_modifiers_in_trace' },
    ]));

    // 2. Wiki unavailable fallback still detects Abyssal Blade's "Pierces Debuff Immunity" from item data.
    const fullTrace = buildStormOrchidTrace();
    const wikiDown = () => ({ error: 'wiki_unavailable' });
    const axeFallback: any = itemImpact(fullTrace, { hero: 'axe' }, { match: { patch: 61 } as any, lang: 'en', wikiInteract: wikiDown });
    expect(axeFallback.gaps).toEqual(expect.arrayContaining([
      { topic: 'wiki_item_interactions', reason: 'wiki_unavailable; valve_item_constants_fallback_used' },
    ]));
    const axeAbyssal = axeFallback.items.find((i: any) => i.item === 'abyssal_blade');
    expect(axeAbyssal.enemy_counter_items_window.find((c: any) => c.item === 'black_king_bar')).toBeUndefined();
    // Same fallback still marks BKB as a debuff_immunity counter to Orchid.
    const stormFallback: any = itemImpact(fullTrace, { hero: 'storm_spirit' }, { match: { patch: 61 } as any, lang: 'en', wikiInteract: wikiDown });
    const stormOrchidFb = stormFallback.items.find((i: any) => i.item === 'orchid');
    expect(stormOrchidFb.enemy_counter_items_window.find((c: any) => c.item === 'black_king_bar')?.counter_kinds).toEqual(['debuff_immunity']);

    // 3. Default item_analysis (brief buildCheck) retains top-level count maps so verifyReview accepts counts
    // without requiring a separate mode="item_impact" tool call.
    const pipeTrace = buildStormOrchidTrace();
    const pipeIdx = pipeTrace.names.push('item_pipe') - 1;
    (pipeTrace.items[0] as any).item_pipe = { held: [[1000, 2000]], cd: [] };
    for (let i = 0; i < 47; i += 1) {
      pipeTrace.item_uses.push([1010 + i * 20, 0, pipeIdx, 0, -1]);
    }
    const kit = reviewToolkit({ trace: pipeTrace, hero: 'storm_spirit', lang: 'en', match: { patch: 61 } as any });
    expect(kit).toBeTruthy();
    const defaultItemAnalysis: any = await kit!.runTool('item_analysis', { hero: 'storm_spirit' });
    expect(defaultItemAnalysis.build.my_active_item_impact.uses_by_item).toMatchObject({ orchid: 7, pipe: 47 });
    const checkBrief = verifyReview({
      verdict: 'You used Pipe of Insight 47 times and Orchid 7 times (6 on enemies, 1 target died within 10 s).',
      findings: [{
        title: 'Active item usage from brief build summary',
        claim: 'Pipe of Insight was activated 47 times after 16:40, while Orchid had 7 activations and 4 enemy counter responses within 5 s.',
        fix: 'Keep tracking enemy dispel timings before committing Orchid.',
        evidence: [{ refs: ['item_impact:storm_spirit'], fact: 'Pipe of Insight had 47 uses and Orchid had 7 uses.' }],
      }],
    }, [defaultItemAnalysis]);
    expect(checkBrief.problems.filter((p: any) => !p.soft)).toEqual([]);
  });

  it('preserves missing-inventory uncertainty and neutral illusion labels in EvidenceRecordView, distinguishes unit-target null casts from self-casts, and enforces effect recipient scope for Hurricane Pike', () => {
    // 1. Missing player inventory: card renders unavailable-inventory note instead of "No active big items recorded".
    const noInvTrace: any = { ...buildStormOrchidTrace(), items: undefined };
    for (const lang of ['en', 'zh', 'ru'] as const) {
      const ev = resolveRef(noInvTrace, 'item_impact:storm_spirit', { hero: 'storm_spirit', lang, match: { patch: 61 } });
      expect(ev).toBeTruthy();
      expect(ev!.record.items).toBeNull();
      const html = renderToStaticMarkup(
        React.createElement(EvidenceRecordView, {
          data: { status: 'ok', ref: ev!.ref, kind: ev!.kind, record: ev!.record, names: ev!.names },
          lang,
        }),
      );
      if (lang === 'en') {
        expect(html).toContain('Inventory data is unavailable in this trace.');
        expect(html).not.toContain('No active big items recorded.');
      } else if (lang === 'zh') {
        expect(html).toContain('该录像未记录装备栏数据。');
        expect(html).not.toContain('未记录到主动大件。');
      } else {
        expect(html).toContain('В этой трассе нет данных об инвентаре.');
        expect(html).not.toContain('Активные крупные предметы не найдены.');
      }
    }

    // 2. Illusion count uses neutral ZH label ("对幻象", never "误放幻象").
    const stormEvZh = resolveRef(buildStormOrchidTrace(), 'item_impact:storm_spirit', { hero: 'storm_spirit', lang: 'zh', match: { patch: 61 } });
    const stormHtmlZh = renderToStaticMarkup(
      React.createElement(EvidenceRecordView, {
        data: { status: 'ok', ref: stormEvZh!.ref, kind: stormEvZh!.kind, record: stormEvZh!.record, names: stormEvZh!.names },
        lang: 'zh',
      }),
    );
    expect(stormHtmlZh).toContain('对幻象');
    expect(stormHtmlZh).not.toContain('误放幻象');

    // 3. Unit-target defensive item with null target (e.g. Puck cycloning a creep) reports cast_on: null, NOT 'self';
    //    No-target defensive item (BKB) with null target still reports cast_on: 'self'.
    const creepCycloneTrace = buildStormOrchidTrace();
    const puckNpc = creepCycloneTrace.names.indexOf('npc_dota_hero_puck');
    const stormNpc = creepCycloneTrace.names.indexOf('npc_dota_hero_storm_spirit');
    const itemOrchid = creepCycloneTrace.names.indexOf('item_orchid');
    const itemCyclone = creepCycloneTrace.names.indexOf('item_cyclone');
    creepCycloneTrace.item_uses.push([1700, stormNpc, itemOrchid, 95, puckNpc]);
    creepCycloneTrace.item_uses.push([1701.0, puckNpc, itemCyclone, 96, null]);
    const creepRes: any = itemImpact(creepCycloneTrace, { hero: 'storm_spirit' }, { match: { patch: 61 } as any, lang: 'en' });
    const orchidRec = creepRes.items.find((i: any) => i.item === 'orchid');
    const creepResp = orchidRec.target_counter_responses_within_5s.find((r: any) => r.clock === '28:20');
    expect(creepResp).toMatchObject({ target: 'puck', response_item: 'cyclone', by: 'target', cast_on: null });
    const bkbResp = orchidRec.target_counter_responses_within_5s.find((r: any) => r.response_item === 'black_king_bar');
    expect(bkbResp?.cast_on).toBe('self');

    const creepEv = resolveRef(creepCycloneTrace, 'item_impact:storm_spirit', { hero: 'storm_spirit', lang: 'en', match: { patch: 61 } });
    const creepHtml = renderToStaticMarkup(
      React.createElement(EvidenceRecordView, {
        data: { status: 'ok', ref: creepEv!.ref, kind: creepEv!.kind, record: creepEv!.record, names: creepEv!.names },
        lang: 'en',
      }),
    );
    expect(creepHtml).toContain('target unrecorded / non-hero');

    // 4. Hurricane Pike's basic-dispellable effect is the caster's own attack-range buff, not the push on enemies:
    //    enemy Manta must NOT be flagged as a basic_dispel counter, and Lotus Orb must only reflect (spell_reflect), not basic_dispel.
    const pikeTrace = {
      schema: 'dota2.ai/match-trace@1',
      match_id: 99990003,
      t0: 0,
      n: 2000,
      heroes: [
        { key: 'drow_ranger', npc: 'npc_dota_hero_drow_ranger', team: 2, hero_id: 6 },
        { key: 'anti_mage', npc: 'npc_dota_hero_anti_mage', team: 3, hero_id: 1 },
      ],
      names: ['npc_dota_hero_drow_ranger', 'npc_dota_hero_antimage', 'item_hurricane_pike'],
      items: [
        { item_hurricane_pike: { held: [[900, 2000]], cd: [] } },
        {
          item_manta: { held: [[1000, 2000]], cd: [] },
          item_cyclone: { held: [[1050, 2000]], cd: [] },
          item_lotus_orb: { held: [[1100, 2000]], cd: [] },
          item_sphere: { held: [[1150, 2000]], cd: [] },
        },
      ],
      item_uses: [[960, 0, 2, 1, 1]],
      deaths: [],
      modifiers: [],
      samples: [],
    };
    const pikeRes: any = itemImpact(pikeTrace, { hero: 'drow_ranger' }, { match: { patch: 61 } as any, lang: 'en' });
    const pike = pikeRes.items.find((i: any) => i.item === 'hurricane_pike');
    expect(pike).toBeTruthy();
    const pikeCounters = pike.enemy_counter_items_window;
    expect(pikeCounters.find((c: any) => c.item === 'manta')).toBeUndefined();
    expect(pikeCounters.find((c: any) => c.item === 'cyclone')).toBeUndefined();
    expect(pikeCounters.find((c: any) => c.item === 'lotus_orb')?.counter_kinds).toEqual(['spell_reflect']);
    expect(pikeCounters.find((c: any) => c.item === 'sphere')?.counter_kinds).toEqual(['spell_block']);
  });

  it('#712: tracks Linken\'s Sphere passive Spellblock triggers, Lotus reflections, backpack swaps, Refresher resets, and blank-source gaps', () => {
    const names = [
      'npc_dota_hero_razor',
      'npc_dota_hero_sven',
      'npc_dota_hero_legion_commander',
      'npc_dota_hero_necrolyte',
      'item_sphere',
      'item_refresher',
      'item_orchid',
      'legion_commander_duel',
      'razor_static_link',
      'modifier_item_lotus_orb_active',
    ];
    const mkSphereTrace = (overrides: Record<string, any> = {}) => ({
      schema: 'dota2.ai/match-trace@1',
      match_id: 9130456250,
      t0: 0,
      n: 3200,
      heroes: [
        { key: 'razor', npc: 'npc_dota_hero_razor', team: 3, hero_id: 15 },
        { key: 'sven', npc: 'npc_dota_hero_sven', team: 3, hero_id: 18 },
        { key: 'legion_commander', npc: 'npc_dota_hero_legion_commander', team: 2, hero_id: 104 },
        { key: 'necrolyte', npc: 'npc_dota_hero_necrolyte', team: 2, hero_id: 36 },
      ],
      names,
      items: [
        {
          item_sphere: {
            // Two held intervals: bought at 1620 (27:00), backpacked and swapped back at 1700 (28:20) with 6s swap CD!
            held: [[1620, 1690], [1700, 3200]],
            cd: [
              [1657, 1671, 14], // 1) Direct LC Duel at 1656.9 (-0.1s)
              [1700.5, 1706.5, 6], // Excluded: 6s backpack swap CD right at held start 1700!
              [1750, 1764, 14], // Excluded: paired with manual ally transfer on Sven at 1750.1
              [1800, 1808, 14], // 2) Direct enemy Orchid item use at 1799.8 (-0.2s)
              [1808, 1814, 4], // Excluded: mid-CD reduction split (isCut, from===prev[1], no refresher)
              [1900, 1905, 14], // 3) Unmatched passive trigger (e.g. secondary projectile)
              [1905, 1919, 14], // 4) Refresher reset at 1904.5 -> counted as separate passive trigger (matched to LC Duel at 1904.9)
              [2333, 2347, 14], // 5) Verified Lotus Orb reflection of Razor's static_link on Necro at 2333.1 (+0.1s)
            ],
          },
        },
        {},
        {},
        {},
      ],
      casts: [
        [900, 2, 7, 0, 1], // Before Linken's (15:00) -> counts in enemy_targeted_casts_on_me.before_item
        [1656.9, 2, 7, 0, 2], // Direct LC Duel -> trigger 1
        [1904.9, 2, 7, 0, 3], // Direct LC Duel after Refresher -> trigger 4
        [2333.1, 0, 8, 3, 4], // Razor static_link on Lotus-active Necro -> trigger 5
      ],
      item_uses: [
        [1750.1, 0, 4, 10, 1], // Manual Linken's transfer on ally Sven
        [1799.8, 3, 6, 11, 0], // Enemy Necro Orchid on Razor -> trigger 2 (also counts in after_item)
        [1904.5, 0, 5, 12, null], // Razor Refresher Orb
      ],
      modifiers: [
        [2332.1, 3, 9, 3, 1, 0], // Necro gains modifier_item_lotus_orb_active
        [2334.6, 3, 9, 3, 0, 0], // Necro loses modifier_item_lotus_orb_active
      ],
      deaths: [],
      ...overrides,
    });

    const res: any = itemImpact(mkSphereTrace(), { hero: 'razor' }, { match: { patch: 61 } as any, lang: 'en' });
    expect(res.passive_triggers_by_item).toEqual({ sphere: 5 });
    const sp = res.items.find((x: any) => x.item === 'sphere');
    expect(sp).toMatchObject({
      uses_total: 1,
      passive_triggers_total: 5,
      passive_triggers_matched_to_an_enemy_cast: 3,
      passive_triggers_matched_to_reflected_my_cast: 1,
      enemy_targeted_casts_on_me: { before_item: 1, after_item: 3 },
    });
    expect(sp.passive_triggers).toHaveLength(5);
    expect(sp.passive_triggers[0].enemy_cast_on_me).toEqual({ by: 'legion_commander', ability: 'legion_commander_duel', dt: -0.1 });
    expect(sp.passive_triggers[1].enemy_cast_on_me).toEqual({ by: 'necrolyte', item: 'orchid', dt: -0.2 });
    expect(sp.passive_triggers[2]).toMatchObject({ clock: '31:40', enemy_cast_on_me: null });
    expect(sp.passive_triggers[2].reflected_my_cast).toBeUndefined();
    expect(sp.passive_triggers[3].enemy_cast_on_me).toEqual({ by: 'legion_commander', ability: 'legion_commander_duel', dt: -0.1 });
    expect(sp.passive_triggers[4].reflected_my_cast).toEqual({
      ability: 'razor_static_link',
      target: 'necrolyte',
      reflected_by_modifier: 'item_lotus_orb_active',
      dt: 0.1,
    });

    // briefItemImpact + verifyText integration.
    const brief = briefItemImpact(res);
    expect(brief?.passive_triggers_by_item).toEqual({ sphere: 5 });
    expect(brief?.items[0]).toMatchObject({
      passive_triggers_total: 5,
      passive_triggers_matched_to_an_enemy_cast: 3,
      passive_triggers_matched_to_reflected_my_cast: 1,
      enemy_targeted_casts_on_me: { before_item: 1, after_item: 3 },
    });
    expect(verifyText("Your Linken's Sphere triggered 5 times.", [res]).ok).toBe(true);

    // Blank-source tests (Unknown != false): missing cd, missing casts, missing item_uses.
    const noCdTrace = mkSphereTrace();
    delete (noCdTrace.items[0].item_sphere as any).cd;
    const noCd: any = itemImpact(noCdTrace, { hero: 'razor' }, { match: { patch: 61 } as any, lang: 'en' });
    expect(noCd.passive_triggers_by_item).toBeNull();
    expect(noCd.items[0].passive_triggers_total).toBeNull();
    expect(noCd.items[0].passive_triggers).toBeNull();
    expect(noCd.gaps).toContainEqual({ topic: 'passive_item_triggers', item: 'sphere', reason: 'no_item_cooldown_samples_in_trace' });

    const noCasts: any = itemImpact(mkSphereTrace({ casts: undefined }), { hero: 'razor' }, { match: { patch: 61 } as any, lang: 'en' });
    expect(noCasts.items[0].passive_triggers_total).toBe(5);
    expect(noCasts.items[0].passive_triggers_matched_to_an_enemy_cast).toBeNull();
    expect(noCasts.items[0].enemy_targeted_casts_on_me).toBeNull();
    expect(noCasts.gaps).toContainEqual({ topic: 'passive_item_triggers_attribution', item: 'sphere', reason: 'no_casts_in_trace' });

    const noUses: any = itemImpact(mkSphereTrace({ item_uses: undefined }), { hero: 'razor' }, { match: { patch: 61 } as any, lang: 'en' });
    expect(noUses.items[0].passive_triggers_total).toBeNull();
    expect(noUses.items[0].enemy_targeted_casts_on_me).toBeNull();
    expect(noUses.gaps).toContainEqual({ topic: 'passive_item_triggers', item: 'sphere', reason: 'no_item_uses_in_trace_cannot_separate_manual_from_passive' });

    const legacy4Col: any = itemImpact(
      mkSphereTrace({ item_uses: [[1750.1, 0, 4, 10], [1799.8, 3, 6, 11], [1904.5, 0, 5, 12]] }),
      { hero: 'razor' },
      { match: { patch: 61 } as any, lang: 'en' },
    );
    expect(legacy4Col.items[0].passive_triggers_total).toBe(5);
    expect(legacy4Col.items[0].passive_triggers_matched_to_an_enemy_cast).toBeNull();
    expect(legacy4Col.items[0].enemy_targeted_casts_on_me).toBeNull();
    expect(legacy4Col.gaps).toContainEqual({ topic: 'item_use_targets', reason: 'item_targets_not_in_trace' });

    // 4-language EconomyCards rendering (passive triggers + null unknown).
    const langExpects: Array<{ lang: 'en' | 'zh' | 'ru' | 'es'; trig: string; unk: string }> = [
      { lang: 'en', trig: 'passive triggers', unk: 'passive triggers unknown' },
      { lang: 'zh', trig: '次被动触发', unk: '被动触发次数未知' },
      { lang: 'ru', trig: 'пассивных срабатываний', unk: 'пассивные срабатывания неизвестны' },
      { lang: 'es', trig: 'activaciones pasivas', unk: 'activaciones pasivas desconocidas' },
    ];
    for (const le of langExpects) {
      const html = renderToStaticMarkup(
        React.createElement(EvidenceRecordView, {
          data: { status: 'ok', ref: res.ref, kind: 'item_impact', record: res, names: { razor: 'Razor', legion_commander: 'LC', legion_commander_duel: 'Duel', necrolyte: 'Necro', razor_static_link: 'Static Link', item_lotus_orb_active: 'Lotus Orb' } },
          lang: le.lang,
        }),
      );
      expect(html).toContain(le.trig);
      const htmlUnk = renderToStaticMarkup(
        React.createElement(EvidenceRecordView, {
          data: { status: 'ok', ref: noCd.ref, kind: 'item_impact', record: noCd, names: { razor: 'Razor' } },
          lang: le.lang,
        }),
      );
      expect(htmlUnk).toContain(le.unk);
    }
  });

  it('#712 Codex P1 regressions: excludes resumed Sphere cooldowns after inventory gap and persists Counterspell through createTraceBuilder', () => {
    // 1. Resumed cooldown after item leaves active inventory while cooling down (both full-speed drop & half-speed backpack),
    //    while still counting a genuine post-expiry trigger or Refresher-reset trigger upon return.
    const names = [
      'npc_dota_hero_razor',
      'npc_dota_hero_legion_commander',
      'item_sphere',
      'item_refresher',
      'legion_commander_duel',
    ];
    const resumedTrace = {
      schema: 'dota2.ai/match-trace@1',
      match_id: 9130456250,
      t0: 0,
      n: 400,
      heroes: [
        { key: 'razor', npc: 'npc_dota_hero_razor', team: 3, hero_id: 15 },
        { key: 'legion_commander', npc: 'npc_dota_hero_legion_commander', team: 2, hero_id: 104 },
      ],
      names,
      items: [
        {
          item_sphere: {
            held: [[90, 101], [103, 120], [122, 160], [185, 250], [260, 350]],
            cd: [
              [100, 101, 14], // 1) Real trigger #1 before leaving active inventory
              [103, 114, 11], // Resumed countdown (full-speed drop, 11s left) -> NOT a 2nd trigger
              [120, 120.5, 14], // 2) Real trigger #2 right before backpacked at 120
              [122, 134, 12.5], // Resumed countdown (half-speed backpack, 12.5s left) -> NOT a 3rd trigger
              [185, 199, 14], // 3) Real trigger #3 right upon pickup after previous CD long expired
              [248, 250, 14], // 4) Real trigger #4 before leaving inventory
              [260, 274, 14], // 5) Real trigger #5 after Refresher reset at 259.5
            ],
          },
        },
        {},
      ],
      casts: [
        [99.9, 1, 4, 0, 1],
        [119.9, 1, 4, 0, 2],
        [184.9, 1, 4, 0, 3],
        [247.9, 1, 4, 0, 4],
        [259.9, 1, 4, 0, 5],
      ],
      item_uses: [
        [259.5, 0, 3, 10, null], // Refresher right before return at 260
      ],
      modifiers: [],
      deaths: [],
    };
    const resumedRes: any = itemImpact(resumedTrace, { hero: 'razor' }, { match: { patch: 61 } as any, lang: 'en' });
    expect(resumedRes.passive_triggers_by_item).toEqual({ sphere: 5 });
    expect(resumedRes.items[0].passive_triggers.map((x: any) => x.t)).toEqual([100, 120, 185, 248, 260]);

    // 2. End-to-end createTraceBuilder -> finish -> linkHeroNames -> itemImpact retains modifier_antimage_counterspell.
    const b = createTraceBuilder();
    for (let t = 0; t <= 125; t += 1) {
      b.addState({
        entity_kind: 'real_hero',
        t,
        hero: 'razor',
        team: 3,
        player_index: 5,
        x: 0,
        y: 0,
        hp: 1500,
        max_hp: 1500,
        mana: 600,
        level: 15,
        life_state: 0,
        abilities: [],
        items: t >= 50 ? [{ name: 'item_sphere', slot: 0, cooldown: t >= 100 && t < 114 ? 114 - t : 0 }] : [],
        controls: {},
      });
      b.addState({
        entity_kind: 'real_hero',
        t,
        hero: 'antimage',
        team: 2,
        player_index: 0,
        x: 300,
        y: 0,
        hp: 1500,
        max_hp: 1500,
        mana: 600,
        level: 15,
        life_state: 0,
        abilities: [],
        items: [],
        controls: {},
      });
    }
    b.addEvent({
      type: 'DOTA_COMBATLOG_MODIFIER_ADD',
      t: 99.5,
      attacker: 'npc_dota_hero_antimage',
      attacker_team: 2,
      target: 'npc_dota_hero_antimage',
      target_team: 2,
      target_hero: true,
      target_illusion: false,
      inflictor: 'modifier_antimage_counterspell',
    }, 1);
    b.addEvent({
      type: 'DOTA_COMBATLOG_ABILITY',
      t: 100.0,
      attacker: 'npc_dota_hero_razor',
      attacker_hero: true,
      attacker_illusion: false,
      target: 'npc_dota_hero_antimage',
      target_hero: true,
      target_illusion: false,
      inflictor: 'razor_static_link',
    }, 2);
    b.addEvent({
      type: 'DOTA_COMBATLOG_MODIFIER_REMOVE',
      t: 101.2,
      attacker: 'npc_dota_hero_antimage',
      attacker_team: 2,
      target: 'npc_dota_hero_antimage',
      target_team: 2,
      target_hero: true,
      target_illusion: false,
      inflictor: 'modifier_antimage_counterspell',
    }, 3);
    const builtTrace = linkHeroNames(b.finish({ match_id: 9130456250 }));
    expect(builtTrace.modifiers.some((m: any) => builtTrace.names[m[2]] === 'modifier_antimage_counterspell')).toBe(true);
    const builtRes: any = itemImpact(builtTrace, { hero: 'razor' }, { match: { patch: 61 } as any, lang: 'en' });
    const sp = builtRes.items.find((x: any) => x.item === 'sphere');
    expect(sp.passive_triggers_total).toBe(1);
    expect(sp.passive_triggers_matched_to_reflected_my_cast).toBe(1);
    expect(sp.passive_triggers[0].reflected_my_cast).toMatchObject({
      ability: 'razor_static_link',
      target: 'antimage',
      reflected_by_modifier: 'antimage_counterspell',
    });

    // 3. Codex P1 round-2: excludes non-blockable / non-reflectable items (Spirit Vessel, Urn) and abilities
    //    (KB not_blocked / not_reflected, Point Target) from both direct and reflection Sphere trigger attribution.
    const ineligNames = [
      'npc_dota_hero_rubick',
      'npc_dota_hero_omniknight',
      'npc_dota_hero_pudge',
      'item_sphere',
      'item_spirit_vessel',
      'item_urn_of_shadows',
      'omniknight_hammer_of_purity',
      'pudge_meat_hook',
      'rubick_spell_steal',
      'modifier_item_lotus_orb_active',
      'magnataur_shockwave',
    ];
    const ineligTrace = {
      schema: 'dota2.ai/match-trace@1',
      match_id: 9130456250,
      t0: 0,
      n: 450,
      heroes: [
        { key: 'rubick', npc: 'npc_dota_hero_rubick', team: 3, hero_id: 86 },
        { key: 'omniknight', npc: 'npc_dota_hero_omniknight', team: 2, hero_id: 57 },
        { key: 'pudge', npc: 'npc_dota_hero_pudge', team: 2, hero_id: 14 },
      ],
      names: ineligNames,
      items: [
        {
          item_sphere: {
            held: [[50, 450]],
            cd: [
              [100, 114, 14], // Enemy Spirit Vessel at 100 -> must stay unmatched
              [150, 164, 14], // Enemy Urn of Shadows at 150 -> must stay unmatched
              [200, 214, 14], // My Spirit Vessel on Lotus-active Omni at 200 -> must stay unmatched
              [250, 264, 14], // Enemy omniknight_hammer_of_purity (KB not_blocked) at 250 -> must stay unmatched
              [300, 314, 14], // Enemy pudge_meat_hook (Point Target) at 300 -> must stay unmatched
              [350, 364, 14], // My rubick_spell_steal (KB not_reflected) on Lotus-active Omni at 350 -> must stay unmatched
              [400, 414, 14], // My stolen magnataur_shockwave (KB not_blocked/not_reflected) on Lotus-active Omni at 400 -> must stay unmatched
            ],
          },
        },
        {},
        {},
      ],
      casts: [
        [250.0, 1, 6, 0, 1], // omniknight_hammer_of_purity on Rubick
        [300.0, 2, 7, 0, 2], // pudge_meat_hook on Rubick
        [350.0, 0, 8, 1, 3], // rubick_spell_steal on Lotus-active Omniknight
        [400.0, 0, 10, 1, 4], // Rubick stolen magnataur_shockwave on Lotus-active Omniknight
      ],
      item_uses: [
        [100.0, 1, 4, 10, 0], // Enemy Spirit Vessel on Rubick
        [150.0, 2, 5, 11, 0], // Enemy Urn of Shadows on Rubick
        [200.0, 0, 4, 12, 1], // My Spirit Vessel on Lotus-active Omniknight
      ],
      modifiers: [
        [199.0, 1, 9, 1, 1, 0],
        [203.0, 1, 9, 1, 0, 0],
        [349.0, 1, 9, 1, 1, 0],
        [353.0, 1, 9, 1, 0, 0],
        [399.0, 1, 9, 1, 1, 0],
        [403.0, 1, 9, 1, 0, 0],
      ],
      deaths: [],
    };
    const ineligRes: any = itemImpact(ineligTrace, { hero: 'rubick' }, { match: { patch: 61 } as any, lang: 'en' });
    const ineligSp = ineligRes.items.find((x: any) => x.item === 'sphere');
    expect(ineligSp.passive_triggers_total).toBe(7);
    expect(ineligSp.passive_triggers_matched_to_an_enemy_cast).toBe(0);
    expect(ineligSp.passive_triggers_matched_to_reflected_my_cast).toBeUndefined();
    expect(ineligSp.enemy_targeted_casts_on_me).toEqual({ before_item: 0, after_item: 0 });
    for (const tr of ineligSp.passive_triggers) {
      expect(tr.enemy_cast_on_me).toBeNull();
      expect(tr.reflected_my_cast).toBeUndefined();
    }
  });
});
