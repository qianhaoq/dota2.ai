import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createTraceBuilder,
  linkHeroNames,
} from '../../packages/review-engine/src/trace/index.js';
import {
  BENCHMARKS_SCHEMA,
  checkupForHero,
  extractHeroBenchmarkSample,
  loadDefaultBenchmarks,
} from '../../lib/agent/benchmarks.js';
import { compileBenchmarks } from '../../scripts/compile-benchmarks.mjs';
import { laneReport } from '../../lib/agent/knowledgeTools.js';
import { farmReport } from '../../lib/agent/farmReport.js';
import { macroReport } from '../../lib/agent/macroReport.js';
import { windowReport } from '../../lib/agent/windowReport.js';
import { economyOverview } from '../../lib/agent/economyOverview.js';
import { reviewToolkit } from '../../lib/agent/deepReview.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { CheckupCardView, type BenchmarkRecord } from '../agent/CheckupCard';
import { EvidenceRecordView } from '../agent/EvidenceCard';

const heroState = (t: number, hero: string, team: number, slot: number, extra: Record<string, unknown> = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: slot,
  x: 0,
  y: 0,
  hp: 1000,
  max_hp: 1000,
  mana: 500,
  level: 12,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

/**
 * Synthetic 30-minute match trace with:
 * - Radiant: sven (pos1, bot), lina (pos2, mid), axe (pos3, top), dazzle (pos4, top), lion (pos5, bot)
 * - Dire: ursa, zuus, pudge, earthshaker, crystal_maiden
 * - Post-10m creep kills in Radiant triangle, own jungle, river/lane, and Dire half
 * - Sven & Lina farming within 1,400 units for 15s (620..634) -> core_farm_overlap_seconds > 0
 * - Radiant gold lead window peaking at 18:00 with live v5 wave fronts
 * - Sven post-25:00 off-CD death at 1620s after buying Demon Edge (2200g) & TP scroll (100g) within 90s -> pre_death_buyback_drains
 */
function buildEconomyTrace({ omitLiquidGold = false, blankOverlapPos = false } = {}) {
  const b = createTraceBuilder();
  const rad = ['sven', 'lina', 'axe', 'dazzle', 'lion'];
  const dire = ['ursa', 'zuus', 'pudge', 'earthshaker', 'crystal_maiden'];

  const lanePos: Record<string, [number, number]> = {
    sven: [4600, -5600], // Radiant bot (safe)
    lion: [4400, -5800], // Radiant bot (safe sup)
    lina: [-200, -200],  // Mid
    axe: [-5800, 4400],  // Radiant top (off)
    dazzle: [-5600, 4200], // Radiant top (off sup)
    ursa: [-5200, 4800],
    crystal_maiden: [-5000, 5000],
    zuus: [300, 300],
    pudge: [5000, -5000],
    earthshaker: [5200, -4800],
  };

  // Sample every second 0..1800 so coreFarmOverlapOf (10:00..25:00) has dense 1 Hz positions.
  for (let t = 0; t <= 1800; t += 1) {
    rad.forEach((hero, i) => {
      let [x, y] = lanePos[hero];
      if (t >= 600) {
        if (hero === 'sven') {
          if (t >= 620 && t <= 634) { x = -3400; y = -1200; } // Radiant top jungle (triangle) overlapping with Lina
          else if (t >= 700 && t <= 720) { x = 1800; y = -3600; } // Radiant bot jungle (own jungle)
          else if (t >= 800 && t <= 820) { x = 0; y = 0; } // River / mid
          else if (t >= 900 && t <= 920) { x = 3500; y = 2600; } // Dire jungle (enemy half)
          else { x = -3400; y = -1200; }
        } else if (hero === 'lina') {
          if (t >= 620 && t <= 634) { x = -3100; y = -1100; } // Within ~316 units of Sven!
          else { x = 2200; y = -1800; } // Far away outside overlap window
        } else if (hero === 'axe') {
          x = -5400; y = 3200; // Far away from Sven
        } else {
          x = -4800; y = -4800;
        }
      }

      const dead = hero === 'sven' && t >= 1620 && t <= 1630;
      const omitPosNow = blankOverlapPos && hero === 'sven' && t === 650;
      const items: Array<Record<string, unknown>> = [];
      if (hero === 'sven' && t >= 960) items.push({ name: 'item_black_king_bar', slot: 0, cooldown: 0 });
      if (hero === 'sven' && t >= 840) items.push({ name: 'item_echo_sabre', slot: 1, cooldown: 0 });

      b.addState(heroState(t, hero, 2, i, {
        x: omitPosNow ? undefined : x,
        y: omitPosNow ? undefined : y,
        hp: dead ? 0 : 1200,
        max_hp: 1400,
        life_state: dead ? 2 : 0,
        xp: Math.round((t / 60) * (hero === 'sven' ? 680 : 500)),
        ...(!omitLiquidGold
          ? {
            reliable_gold: hero === 'sven' ? (t >= 1620 ? 400 : 1500) : 500,
            unreliable_gold: hero === 'sven' ? (t >= 1620 ? 300 : 1200) : 400,
          }
          : {}),
        buyback_cd: 0,
        items,
      }));
    });

    dire.forEach((hero, i) => {
      const [x, y] = lanePos[hero];
      b.addState(heroState(t, hero, 3, 5 + i, {
        x: t < 600 ? x : 4600,
        y: t < 600 ? y : 4600,
        xp: Math.round((t / 60) * 440),
        ...(!omitLiquidGold ? { reliable_gold: 400, unreliable_gold: 300 } : {}),
        buyback_cd: 0,
      }));
    });
  }

  let row = 1;
  // Early 0..10m last hits so roleFromReplay reliably identifies Sven (1), Lina (2), Axe (3), Dazzle (4), Lion (5).
  const earlyLh: Record<string, number> = { sven: 55, lina: 50, axe: 42, dazzle: 6, lion: 4 };
  for (const [hk, cnt] of Object.entries(earlyLh)) {
    for (let k = 1; k <= cnt; k += 1) {
      b.addEvent({
        type: 'DOTA_COMBATLOG_DEATH',
        t: 60 + k * 8,
        attacker: `npc_dota_hero_${hk}`,
        attacker_hero: true,
        attacker_illusion: false,
        target: 'npc_dota_creep_badguys_melee',
        target_hero: false,
        target_team: 3,
        attacker_team: 2,
        last_hits: k,
        networth: 600 + k * 55,
      }, row += 1);
    }
  }

  // Post-10m kills for Sven across all 4 map zones:
  // - 622..630 (3 kills in Radiant triangle, overlapping with Lina farming at 624, 628!)
  // - 705, 710 (2 kills in Radiant own jungle)
  // - 805 (1 kill at river/mid)
  // - 905, 910 (2 kills in enemy Dire half)
  // Plus 2 denies & 1 observer ward kill (must NOT inflate CS/min!)
  const svenPost10: Array<[number, string, number]> = [
    [622, 'npc_dota_neutral_alpha_wolf', 56],
    [626, 'npc_dota_neutral_alpha_wolf', 57],
    [630, 'npc_dota_neutral_alpha_wolf', 58],
    [705, 'npc_dota_neutral_centaur_khan', 59],
    [710, 'npc_dota_neutral_centaur_khan', 60],
    [805, 'npc_dota_creep_badguys_melee', 61],
    [905, 'npc_dota_neutral_dark_troll', 62],
    [910, 'npc_dota_neutral_dark_troll', 63],
  ];
  for (const [ts, tgt, lh] of svenPost10) {
    b.addEvent({
      type: 'DOTA_COMBATLOG_DEATH',
      t: ts,
      attacker: 'npc_dota_hero_sven',
      attacker_hero: true,
      attacker_illusion: false,
      target: tgt,
      target_hero: false,
      target_team: 3,
      attacker_team: 2,
      last_hits: lh,
      networth: 6000 + lh * 60,
    }, row += 1);
  }
  // Denies & ward kills after 10:00 (must be excluded from post_10m_cs_per_min & cs_per_min_by_5m!)
  b.addEvent({
    type: 'DOTA_COMBATLOG_DEATH', t: 750,
    attacker: 'npc_dota_hero_sven', attacker_hero: true, attacker_illusion: false,
    target: 'npc_dota_creep_goodguys_melee', target_hero: false, target_team: 2, attacker_team: 2,
  }, row += 1);
  b.addEvent({
    type: 'DOTA_COMBATLOG_DEATH', t: 755,
    attacker: 'npc_dota_hero_sven', attacker_hero: true, attacker_illusion: false,
    target: 'npc_dota_observer_wards', target_hero: false, target_team: 3, attacker_team: 2,
  }, row += 1);

  // Lina farming right beside Sven at 624s and 628s -> both `doing === 'farming'` within 1,400 units!
  for (const ts of [624, 628]) {
    b.addEvent({
      type: 'DOTA_COMBATLOG_DEATH',
      t: ts,
      attacker: 'npc_dota_hero_lina',
      attacker_hero: true,
      attacker_illusion: false,
      target: 'npc_dota_neutral_alpha_wolf',
      target_hero: false,
      target_team: 3,
      attacker_team: 2,
      last_hits: 51,
      networth: 5800,
    }, row += 1);
  }

  // Gold rows including lane creeps (13), neutrals (14), kills (12), and dying loss (1)
  for (let m = 0; m <= 30; m += 1) {
    b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: m * 60 + 10, target: 'npc_dota_hero_sven', gold_reason: 13, value: 300 }, row += 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: m * 60 + 25, target: 'npc_dota_hero_sven', gold_reason: 14, value: 220 }, row += 1);
    b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: m * 60 + 30, target: 'npc_dota_hero_ursa', gold_reason: 13, value: 240 }, row += 1);
  }
  // Dying gold loss on Sven (-420g) written as unsigned 32-bit negative int just like Clarity
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 1620, target: 'npc_dota_hero_sven', gold_reason: 1, value: 0x100000000 - 420 }, row += 1);

  // Purchases within 90s prior to Sven's 27:00 (1620s) death:
  // - 1560s: Demon Edge (2200g, non-essential)
  // - 1590s: TP Scroll (100g, essential consumable -> ignored!)
  b.addEvent({ type: 'DOTA_COMBATLOG_PURCHASE', t: 1560, target: 'npc_dota_hero_sven', value_name: 'item_demon_edge' }, row += 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_PURCHASE', t: 1590, target: 'npc_dota_hero_sven', value_name: 'item_tpscroll' }, row += 1);
  b.addEvent({
    type: 'DOTA_COMBATLOG_DEATH', t: 1620,
    target: 'npc_dota_hero_sven', target_hero: true, target_illusion: false,
    attacker: 'npc_dota_hero_ursa', attacker_hero: true, attacker_illusion: false,
  }, row += 1);

  // Live v5 creep-wave fronts around minute 18 (peak of gold lead window) and 11..30m
  for (let m = 11; m <= 30; m += 1) {
    const t = m * 60;
    b.addWave({ t, lane: 'top', radiant: { x: 1800, y: 5800, count: 4 }, dire: { x: 2200, y: 5900, count: 3 } }); // enemy half for Radiant
    b.addWave({ t, lane: 'mid', radiant: { x: -100, y: -100, count: 4 }, dire: { x: 100, y: 100, count: 4 } }); // river
    b.addWave({ t, lane: 'bot', radiant: { x: -1200, y: -5800, count: 3 }, dire: { x: -800, y: -5800, count: 4 } }); // radiant half
  }

  // Net worth graph (metadata unit is 10g -> 60 = 600g; Sven NW at 27:00 = 16,900 -> BB cost = 200 + floor(16900/13) = 1500)
  b.addMetadata({
    players: [
      ...rad.map((hk) => ({
        hero_key: `npc_dota_hero_${hk}`,
        camps_stacked: hk === 'lion' ? 5 : 1,
        graph_net_worth: Array.from({ length: 31 }, (_, m) => {
          if (hk === 'sven') return Math.round((600 + (m / 27) * 16300) / 10);
          return Math.round((600 + m * (m >= 10 && m <= 23 ? 450 : 320)) / 10);
        }),
      })),
      ...dire.map((hk) => ({
        hero_key: `npc_dota_hero_${hk}`,
        camps_stacked: 0,
        graph_net_worth: Array.from({ length: 31 }, (_, m) => Math.round((600 + m * (m >= 24 ? 520 : 300)) / 10)),
      })),
    ],
  });

  return linkHeroNames(b.finish({ match_id: 9900005002 }));
}

function buildMatchObj() {
  return {
    match_id: 9900005002,
    duration: 1800,
    patch: 59,
    avg_rank_tier: 65, // Ancient -> STRATZ `la` / benchmark `from_60`
    radiant_gold_adv: Array.from({ length: 31 }, (_, m) => (m >= 10 && m <= 23 ? Math.min(6000, (m - 9) * 750) : m > 23 ? -1200 : 0)),
    players: [
      {
        hero_id: 18, // sven
        player_slot: 0,
        rank_tier: 65,
        gold_per_min: 612,
        xp_per_min: 685,
        deaths: 1,
        camps_stacked: 3,
        ancient_kills: 9,
        lane_efficiency: 0.784,
        lh_t: Array.from({ length: 31 }, (_, m) => m * 7),
        gold_t: Array.from({ length: 31 }, (_, m) => 600 + m * 612),
        xp_t: Array.from({ length: 31 }, (_, m) => m * 685),
      },
    ],
  };
}

describe('Phase 4.1: benchmarks.json revival, CheckupCard & economy diagnostics', () => {
  it('loads committed lib/data/reference/data/benchmarks.json without fabricating match-level first_big_item_min quartiles from STRATZ aggregates', () => {
    const table: any = loadDefaultBenchmarks();
    expect(table).not.toBeNull();
    expect(table.schema).toBe(BENCHMARKS_SCHEMA);
    expect(table.stratz_games_scanned).toBeGreaterThan(100_000);
    // Without a parsed replay corpus, match-level cohorts MUST stay empty (no fabricated P25/P50/P75 quartiles!).
    expect(table.cohorts_emitted).toBe(0);
    expect(Object.keys(table.cohorts)).toHaveLength(0);
    expect(table.role_bracket_cohorts_emitted).toBe(0);
    expect(Object.keys(table.role_bracket_cohorts)).toHaveLength(0);
    // STRATZ aggregate per-item timing medians live separately under item_median_refs.
    expect(table.item_median_refs_emitted).toBeGreaterThan(500);
    expect(table.item_median_refs['sven:pos1']).toMatchObject({
      hero: 'sven',
      position: 1,
      source: 'stratz_bracket_items',
    });
    expect(Array.isArray(table.item_median_refs['sven:pos1'].key_item_medians)).toBe(true);
    expect(table.item_median_refs['sven:pos1']).not.toHaveProperty('metrics');

    // Reproducing P1 #1: a single aggregate cell (100 purchases, median 20m) MUST NOT produce fake P25=P50=P75=20 quartiles.
    const names = JSON.parse(readFileSync(new URL('../../lib/data/reference/data/names.json', import.meta.url), 'utf8'));
    const singleCellCompiled = compileBenchmarks({
      bracketItems: {
        patch: '7.42',
        window: 'finished between 10:00 and 24:59',
        games: { la: 100 },
        heroes: {
          la: {
            '18': {
              '1': { games: 100, wins: 52, items: [['black_king_bar', 100, 52, 20]] },
            },
          },
        },
      },
      names,
      generated: '2026-12-01',
    });
    expect(singleCellCompiled.cohorts_emitted).toBe(0);
    expect(singleCellCompiled.cohorts['sven:pos1']).toBeUndefined();
    expect(singleCellCompiled.role_bracket_cohorts['pos1:from_60']).toBeUndefined();
    expect(singleCellCompiled.item_median_refs['sven:pos1']).toMatchObject({
      hero: 'sven',
      position: 1,
      games: 100,
      source: 'stratz_bracket_items',
      key_item_medians: [
        { item: 'black_king_bar', buys: 100, median_minute: 20, by_bracket: { la: { buys: 100, median_minute: 20 } } },
      ],
    });

    // checkupForHero & CheckupCardView MUST NOT present aggregate item medians as match-level quartiles.
    const trace = buildEconomyTrace();
    const match: any = buildMatchObj();
    const aggCheckup: any = checkupForHero(trace, { hero: 'sven' }, { match, benchmarkTable: singleCellCompiled });
    expect(aggCheckup.cohort_found).toBe(false);
    expect(aggCheckup.compared_metrics).toBe(0);
    expect(aggCheckup.metrics.find((m: any) => m.key === 'first_big_item_min').benchmark).toBeNull();
    expect(aggCheckup.item_median_ref).toMatchObject({ hero: 'sven', position: 1, games: 100 });
    // v148: CheckupCardView activates the explicitly attributed STRATZ timing panel when player_item_timings_vs_stratz exists,
    // without fabricating match-level P25/P50/P75 quartiles, and still renders empty when both corpus cohorts and STRATZ timings are absent.
    const aggHtml = renderToStaticMarkup(React.createElement(CheckupCardView, { record: aggCheckup, lang: 'en' }));
    expect(aggHtml).toContain('ag-stratz-checkup');
    expect(aggHtml).toContain('STRATZ');
    expect(aggHtml).not.toContain('ag-checkup-row');
    expect(aggHtml).not.toContain('P25');
    expect(renderToStaticMarkup(React.createElement(CheckupCardView, {
      record: { ...aggCheckup, player_item_timings_vs_stratz: undefined },
      lang: 'en',
    }))).toBe('');

    // Defense-in-depth: even if an older/malformed table injects stratz_bracket_items directly under cohorts.metrics, checkupForHero rejects it.
    const legacyFakeTable = {
      schema: BENCHMARKS_SCHEMA,
      patch: '7.42',
      bracket: 'all',
      min_sample: 30,
      games_scanned: 100,
      generated: '2026-12-01',
      cohorts: {
        'sven:pos1': {
          hero: 'sven',
          position: 1,
          games: 100,
          source: 'stratz_bracket_items',
          metrics: {
            first_big_item_min: { n: 100, p25: 20, p50: 20, p75: 20, source: 'stratz_bracket_items' },
          },
        },
      },
    };
    const rejectedFake: any = checkupForHero(trace, { hero: 'sven' }, { match, benchmarkTable: legacyFakeTable });
    expect(rejectedFake.cohort_found).toBe(false);
    expect(rejectedFake.metrics.find((m: any) => m.key === 'first_big_item_min').benchmark).toBeNull();

    // compileBenchmarks emits match-level cohorts ONLY from genuine replay_corpus snapshots while enforcing n >= minSample.
    const bracketItems = JSON.parse(readFileSync(new URL('../../lib/data/reference/data/bracket-items.json', import.meta.url), 'utf8'));
    const compiled = compileBenchmarks({
      bracketItems,
      names,
      generated: '2026-12-01',
      corpusSnapshot: {
        schema: BENCHMARKS_SCHEMA,
        patch: '7.41',
        bracket: 'from_60',
        games_scanned: 42,
        cohorts: {
          'sven:pos1': {
            hero: 'sven',
            position: 1,
            games: 42,
            metrics: {
              first_big_item_min: { n: 42, p25: 14.0, p50: 16.0, p75: 18.5 },
              gpm: { n: 42, p25: 560, p50: 630, p75: 710 },
              xpm: { n: 12, p25: 500, p50: 600, p75: 700 }, // < 30 -> MUST be dropped!
            },
          },
        },
      },
    });
    expect(compiled.cohorts_emitted).toBe(1);
    expect(compiled.games_scanned).toBe(42);
    // Replay corpus cohorts preserve corpus patch/bracket provenance rather than being overwritten by STRATZ metadata.
    expect(compiled.patch).toBe('7.41');
    expect(compiled.bracket).toBe('from_60');
    expect(compiled.stratz_item_refs_meta?.patch).toBe(bracketItems.patch);
    expect(compiled.cohorts['sven:pos1'].metrics.first_big_item_min).toEqual({
      n: 42, p25: 14.0, p50: 16.0, p75: 18.5, source: 'replay_corpus', observation_unit: 'match',
    });
    expect(compiled.cohorts['sven:pos1'].metrics.gpm).toEqual({
      n: 42, p25: 560, p50: 630, p75: 710, source: 'replay_corpus', observation_unit: 'match',
    });
    expect(compiled.cohorts['sven:pos1'].metrics.xpm).toBeUndefined();
  });

  it('extracts new benchmark metrics (filtering denies/wards from post-10m CS), falls back cleanly to role_bracket, and renders CheckupCard in EN/ZH/RU', () => {
    const trace = buildEconomyTrace();
    const match: any = buildMatchObj();

    // Match data present: gpm, xpm, post_10m_cs_per_min, deaths_total, key_item_timing_vs_bracket_median
    const sample: any = extractHeroBenchmarkSample(trace, 'sven', { match });
    expect(sample.metrics.gpm).toBe(612);
    expect(sample.metrics.xpm).toBe(685);
    expect(sample.metrics.post_10m_cs_per_min).toBe(7);
    expect(sample.metrics.deaths_total).toBe(1);
    expect(typeof sample.metrics.key_item_timing_vs_bracket_median).toBe('number');

    // Replay-only fallback for post_10m_cs_per_min MUST exclude denies & observer ward kills (8 farm kills over 20m = 0.4/m, NOT 10/20 = 0.5/m).
    const replayOnly: any = extractHeroBenchmarkSample(trace, 'sven', {});
    expect(replayOnly.metrics.post_10m_cs_per_min).toBe(0.4);
    expect(replayOnly.metrics.xpm).toBeGreaterThan(0);

    // Hero×position hit against a genuine match-level benchmark corpus table
    const corpusTable = {
      schema: BENCHMARKS_SCHEMA,
      patch: '7.42',
      bracket: 'all',
      min_sample: 30,
      games_scanned: 50,
      generated: '2026-12-01',
      cohorts: {
        'sven:pos1': {
          hero: 'sven',
          position: 1,
          scope: 'hero_position',
          source: 'replay_corpus',
          observation_unit: 'match',
          games: 50,
          metrics: {
            first_big_item_min: { n: 50, p25: 13.5, p50: 15.0, p75: 17.5, source: 'replay_corpus', observation_unit: 'match' },
            gpm: { n: 50, p25: 550, p50: 620, p75: 700, source: 'replay_corpus', observation_unit: 'match' },
          },
        },
      },
    };
    const cb: any = checkupForHero(trace, { hero: 'sven' }, { match, benchmarkTable: corpusTable });
    expect(cb.cohort_found).toBe(true);
    expect(cb.cohort_scope).toBe('hero_position');
    expect(cb.compared_metrics).toBeGreaterThanOrEqual(2);

    // Role×bracket fallback when hero×position cohort is missing
    const fallbackTable = {
      schema: BENCHMARKS_SCHEMA,
      patch: '7.42',
      bracket: 'all',
      min_sample: 30,
      games_scanned: 5000,
      generated: '2026-12-01',
      cohorts: {},
      role_bracket_cohorts: {
        'pos1:from_60': {
          position: 1,
          bracket: 'from_60',
          scope: 'role_bracket',
          metrics: {
            gpm: { n: 200, p25: 550, p50: 620, p75: 700 },
            key_item_timing_vs_bracket_median: { n: 200, p25: -2.0, p50: 0.0, p75: 2.5 },
          },
        },
      },
    };
    const fb: any = checkupForHero(trace, { hero: 'sven' }, { match, benchmarkTable: fallbackTable });
    expect(fb.cohort_found).toBe(true);
    expect(fb.cohort_scope).toBe('role_bracket');
    expect(fb.cohort_key).toBe('pos1:from_60');
    expect(fb.gaps.some((g: any) => g.topic === 'benchmarks_scope')).toBe(true);

    const record: BenchmarkRecord = fb;
    const enHtml = renderToStaticMarkup(React.createElement(CheckupCardView, { record, lang: 'en' }));
    const zhHtml = renderToStaticMarkup(React.createElement(CheckupCardView, { record, lang: 'zh' }));
    const ruHtml = renderToStaticMarkup(React.createElement(CheckupCardView, { record, lang: 'ru' }));
    expect(enHtml).toContain('Role × bracket fallback');
    expect(enHtml).toContain('GPM');
    expect(enHtml).toContain('Key item vs bracket median');
    expect(zhHtml).toContain('同位置同分段参考');
    expect(zhHtml).toContain('每分钟金钱 (GPM)');
    expect(ruHtml).toContain('Ориентир по роли и рейтингу');
    expect(ruHtml).toContain('ЗВМ (GPM)');
  });

  it('computes lane efficiency/stacks/ancients, 5m CS curve, safe vs enemy-half farm zones, core farm overlap, death gold loss, wave fronts & pre-death buyback drains', async () => {
    const trace = buildEconomyTrace();
    const match: any = buildMatchObj();

    // 1. laneReport: camps_stacked (match overrides trace), ancient_kills, lane_efficiency_pct (0.784 -> 78)
    const lr: any = laneReport(trace, { hero: 'sven' }, { match });
    expect(lr.camps_stacked).toBe(3);
    expect(lr.ancient_kills).toBe(9);
    expect(lr.lane_efficiency_pct).toBe(78);

    // 2. farmReport diagnostics (replay running LH gives 29 in 0:00–5:00 when match has <10 players; match lh_t fallback gives 35 when trace lacks creep_kills)
    const fr: any = farmReport(trace, { hero: 'sven' }, { match });
    expect(fr.cs_per_min_by_5m).toHaveLength(6);
    expect(fr.cs_per_min_by_5m[0]).toEqual({ clock: '0:00–5:00', cs: 29, cs_per_min: 5.8 });
    const traceNoCreepKills: any = { ...trace, creep_kills: undefined };
    const frMatchLh: any = farmReport(traceNoCreepKills, { hero: 'sven' }, { match });
    expect(frMatchLh.cs_per_min_by_5m[0]).toEqual({ clock: '0:00–5:00', cs: 35, cs_per_min: 7 });
    expect(fr.farm_zones_after_10_00).toMatchObject({
      own_triangle: 3,
      own_jungle: 2,
      river_and_lanes: 1,
      enemy_half: 2,
      total_placed_kills: 8,
      safe_farm_pct: 63,
      enemy_half_pct: 25,
    });
    expect(fr.core_farm_overlap_seconds).toBeGreaterThanOrEqual(5);
    expect(fr.core_farm_overlap_by_ally.lina).toBeGreaterThanOrEqual(5);

    // Remote explicit kill coordinates (Sven kills at [5000, 5000] while standing near Lina at [-3100, -1100])
    // must NOT count as local core farm overlap!
    const svenNpc = trace.names.indexOf('npc_dota_hero_sven');
    const remoteTrace: any = {
      ...trace,
      creep_kill_loc: trace.creep_kills.map((r: any[], idx: number) =>
        r[1] === svenNpc && r[0] >= 600 ? [5000, 5000] : trace.creep_kill_loc[idx],
      ),
    };
    const frRemote: any = farmReport(remoteTrace, { hero: 'sven' }, { match });
    expect(frRemote.core_farm_overlap_seconds).toBe(0);

    // Unverified kill locality (e.g. illusion kill with loc=0) leaves core_farm_overlap_seconds null + gap.
    const unverifiedLocTrace: any = {
      ...trace,
      creep_kill_loc: trace.creep_kills.map((r: any[], idx: number) =>
        r[1] === svenNpc && r[0] >= 600 ? 0 : trace.creep_kill_loc[idx],
      ),
    };
    const frUnverified: any = farmReport(unverifiedLocTrace, { hero: 'sven' }, { match });
    expect(frUnverified.core_farm_overlap_seconds).toBeNull();
    expect(frUnverified.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'core_farm_overlap_seconds', reason: 'unverified_creep_kill_locality' }),
    ]));

    // Older trace without creep_kill_loc leaves core_farm_overlap_seconds null + gap.
    const noLocTrace: any = { ...trace, creep_kill_loc: undefined };
    const frNoLoc: any = farmReport(noLocTrace, { hero: 'sven' }, { match });
    expect(frNoLoc.core_farm_overlap_seconds).toBeNull();
    expect(frNoLoc.gaps).toContainEqual({ topic: 'core_farm_overlap_seconds', reason: 'creep_kill_locality_not_in_trace' });
    expect(fr.total_gold_lost_on_dying).toBe(420);
    expect(fr.wave_push_presence_after_10_00).toMatchObject({
      source: 'creep_waves',
      minutes_sampled: 20,
      lanes: {
        top: { observed_minutes: 20, enemy_half_minutes: 20 },
        mid: { observed_minutes: 20, river_minutes: 20 },
        bot: { observed_minutes: 20, my_team_half_minutes: 20 },
      },
    });

    // Missing 1 Hz position sample during 10..25m keeps core_farm_overlap_seconds null + gap
    const blankedOverlap = buildEconomyTrace({ blankOverlapPos: true });
    const frBlank: any = farmReport(blankedOverlap, { hero: 'sven' }, { match });
    expect(frBlank.core_farm_overlap_seconds).toBeNull();
    expect(frBlank.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'core_farm_overlap_seconds', reason: 'position_samples_missing_in_10_25_window' }),
    ]));

    // 3. macroReport: pre_death_buyback_drains
    const mr: any = macroReport(trace, { hero: 'sven' }, { match });
    expect(mr.pre_death_buyback_drains).toHaveLength(1);
    expect(mr.pre_death_buyback_drains[0]).toMatchObject({
      ref: 'macro:sven:bbdrain:1',
      death_clock: '27:00',
      estimated_buyback_cost: 1500,
      liquid_gold_after_death: 700,
      deficit: 800,
      total_spent_in_90s: 2200,
      purchases_in_90s_before: [{ clock: '26:00', item: 'demon_edge', cost: 2200 }],
    });
    const bbDrainEv: any = resolveRef(trace, 'macro:sven:bbdrain:1', { hero: 'sven', lang: 'en', match });
    expect(bbDrainEv?.record?.ref).toBe('macro:sven:bbdrain:1');
    const bbCardHtml = renderToStaticMarkup(React.createElement(EvidenceRecordView, { data: { status: 'ok', ...bbDrainEv }, lang: 'en' }));
    expect(bbCardHtml).toContain('Pre-death buyback drain');
    expect(bbCardHtml).toContain('27:00');
    expect(bbCardHtml).toContain('2200');

    // Without liquid gold -> pre_death_buyback_drains is null + gap
    const noGoldTrace = buildEconomyTrace({ omitLiquidGold: true });
    const mrNoGold: any = macroReport(noGoldTrace, { hero: 'sven' }, { match });
    expect(mrNoGold.pre_death_buyback_drains).toBeNull();
    expect(mrNoGold.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'pre_death_buyback_drains', reason: 'no_liquid_gold_in_trace' }),
    ]));

    // 4. windowReport + economyOverview + consolidated economy_and_tempo tool
    const wr: any = windowReport(trace, { hero: 'sven' }, { match });
    expect(wr.windows.length).toBeGreaterThanOrEqual(1);
    expect(wr.windows[0].observed_wave_fronts_at_peak?.top?.half).toBe('enemy_half');
    expect(wr.windows[0].observed_wave_fronts_at_end?.mid?.half).toBe('river');
    const ov: any = economyOverview({ farm: fr, windows: wr }, 'sven');
    expect(ov.windows.windows[0].observed_wave_fronts_at_peak.top).toEqual({
      half: 'enemy_half',
      progress: wr.windows[0].observed_wave_fronts_at_peak.top.progress_toward_enemy_base,
    });

    const matchLevelTable = {
      schema: BENCHMARKS_SCHEMA,
      patch: '7.42',
      bracket: 'all',
      min_sample: 30,
      games_scanned: 60,
      generated: '2026-12-01',
      cohorts: {
        'sven:pos1': {
          hero: 'sven',
          position: 1,
          scope: 'hero_position',
          source: 'replay_corpus',
          observation_unit: 'match',
          games: 60,
          metrics: {
            gpm: { n: 60, p25: 550, p50: 620, p75: 700, source: 'replay_corpus', observation_unit: 'match' },
          },
        },
      },
    };
    const kit: any = reviewToolkit({ trace, hero: 'sven', lang: 'en', match, benchmarkTable: matchLevelTable });
    const eco = await kit.runTool('economy_and_tempo', { hero: 'sven' });
    expect(eco.checkup_benchmark).toMatchObject({
      ref: 'benchmark:sven',
      cohort_key: 'sven:pos1',
      cohort_scope: 'hero_position',
    });
  });

  it('derives replay CS rates from cumulative last hits so summon farmers are not undercounted (P1 #4)', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 1800; t += 30) {
      b.addState(heroState(t, 'furion', 2, 0, { x: 1800, y: -3600 }));
      b.addState(heroState(t, 'ursa', 3, 5, { x: 4600, y: 4600 }));
    }
    // Cumulative LH reaches 100 before 10:00 (at 580s), then treants get 99 kills after 10:00 and
    // Nature's Prophet lands only 1 direct hero kill near game end (at 1790s) carrying cumulative LH 200.
    b.addEvent({
      type: 'DOTA_COMBATLOG_DEATH', t: 580,
      attacker: 'npc_dota_hero_furion', attacker_hero: true, attacker_illusion: false, attacker_team: 2,
      target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 100, networth: 5200,
    }, 1);
    b.addEvent({
      type: 'DOTA_COMBATLOG_DEATH', t: 1790,
      attacker: 'npc_dota_hero_furion', attacker_hero: true, attacker_illusion: false, attacker_team: 2,
      target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 200, networth: 14500,
    }, 2);
    const summonTrace = linkHeroNames(b.finish({ match_id: 9900005014 }));

    // Without OpenDota lh_t, post_10m_cs_per_min MUST reflect the +100 cumulative delta over 20m (= 5.0/min), NOT 0 or 0.1!
    const sample: any = extractHeroBenchmarkSample(summonTrace, 'furion', {});
    expect(sample.metrics.post_10m_cs_per_min).toBe(5);

    // farmReport cs_per_min_by_5m MUST also derive from cumulative LH (total post-10m CS = 100, NOT 1)!
    const fr: any = farmReport(summonTrace, { hero: 'furion' }, {});
    expect(fr.cs_per_min_by_5m).toHaveLength(6);
    const post10Cs = fr.cs_per_min_by_5m.slice(2).reduce((sum: number, bucket: any) => sum + (bucket.cs ?? 0), 0);
    expect(post10Cs).toBe(100);

    // When cumulative last-hit column (r[3]) is absent on all rows, NEVER fall back to counting direct-hero rows -> null + gap!
    const noCumTrace: any = {
      ...summonTrace,
      creep_kills: summonTrace.creep_kills.map((r: any[]) => [r[0], r[1], r[2], null, r[4]]),
    };
    const noCumSample: any = extractHeroBenchmarkSample(noCumTrace, 'furion', {});
    expect(noCumSample.metrics.post_10m_cs_per_min).toBeNull();
    expect(noCumSample.gaps).toContainEqual({ topic: 'post_10m_cs_per_min', reason: 'cumulative_last_hits_not_in_trace' });
    const noCumFr: any = farmReport(noCumTrace, { hero: 'furion' }, {});
    expect(noCumFr.cs_per_min_by_5m).toBeNull();
    expect(noCumFr.gaps).toContainEqual({ topic: 'cs_per_min_by_5m', reason: 'cumulative_last_hits_not_in_trace' });

    // Unobserved pre-10:00 summon farm: only cumulative samples at 11:00 (lh=101) and 14:59 (lh=102) in a 15m trace.
    // Must leave unestablished 5:00/10:00 boundaries null and report a gap rather than fabricating 0 CS before 10:00 and 102 CS in 10:00–15:00.
    const bUnobs = createTraceBuilder();
    for (let t = 0; t <= 900; t += 30) {
      bUnobs.addState(heroState(t, 'furion', 2, 1000 + t * 8, { x: 1200, y: -2000 }));
      bUnobs.addState(heroState(t, 'axe', 3, 1000 + t * 8, { x: 4000, y: 4000 }));
    }
    bUnobs.addEvent({
      type: 'DOTA_COMBATLOG_DEATH', t: 660,
      attacker: 'npc_dota_hero_furion', attacker_hero: true, attacker_illusion: false, attacker_team: 2,
      target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 101, networth: 6000,
    }, 1);
    bUnobs.addEvent({
      type: 'DOTA_COMBATLOG_DEATH', t: 899,
      attacker: 'npc_dota_hero_furion', attacker_hero: true, attacker_illusion: false, attacker_team: 2,
      target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 102, networth: 6050,
    }, 2);
    const unobsTrace = linkHeroNames(bUnobs.finish({ match_id: 9900005019 }));
    const unobsFr: any = farmReport(unobsTrace, { hero: 'furion' }, {});
    expect(unobsFr.cs_per_min_by_5m).toEqual([
      { clock: '0:00–5:00', cs: null, cs_per_min: null },
      { clock: '5:00–10:00', cs: null, cs_per_min: null },
      { clock: '10:00–15:00', cs: null, cs_per_min: null },
    ]);
    expect(unobsFr.gaps).toContainEqual({ topic: 'cs_per_min_by_5m', reason: 'cumulative_last_hit_boundaries_incomplete' });
  });

  it('requires verified kill locality for farm_zones_after_10_00 so enemy-lane illusion farm is never misclassified as own-jungle safe farm (P1 #5)', () => {
    // Scenario 1: Radiant Naga Siren stands in own jungle (1800, -3600) while her illusions clear 10 enemy-lane waves (no explicit coords).
    const b1 = createTraceBuilder();
    for (let t = 0; t <= 1200; t += 10) {
      b1.addState(heroState(t, 'naga_siren', 2, 0, { x: 1800, y: -3600 })); // Radiant bot jungle (own jungle)
      b1.addState(heroState(t, 'ursa', 3, 5, { x: 4600, y: 4600 }));
    }
    for (let i = 0; i < 10; i += 1) {
      b1.addEvent({
        type: 'DOTA_COMBATLOG_DEATH', t: 650 + i * 10,
        attacker: 'npc_dota_hero_naga_siren', attacker_hero: true, attacker_illusion: true, attacker_team: 2,
        target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 80 + i, networth: 7000 + i * 50,
      }, i + 1);
    }
    const illusionOnlyTrace = linkHeroNames(b1.finish({ match_id: 9900005015 }));
    const frIllusionOnly: any = farmReport(illusionOnlyTrace, { hero: 'naga_siren' }, {});
    expect(frIllusionOnly.farm_zones_after_10_00).toEqual({
      own_triangle: 0,
      own_jungle: 0,
      river_and_lanes: 0,
      enemy_half: 0,
      unknown_zone: 10,
      total_placed_kills: 0,
      safe_farm_pct: null,
      enemy_half_pct: null,
    });
    expect(frIllusionOnly.gaps).toContainEqual({
      topic: 'farm_zones_after_10_00',
      reason: 'post_10m_creep_kills_lack_verified_locality',
      unknown_zone_kills: 10,
      unverified_locality_kills: 10,
    });

    // Scenario 2: 2 local own-jungle basic-attack kills + 10 illusion kills without coords (unknown_zone)
    // + 2 illusion kills WITH explicit Dire enemy-half coordinates (3500, 2600) -> 50% safe / 50% enemy half, NOT 86% safe!
    const b2 = createTraceBuilder();
    for (let t = 0; t <= 1200; t += 10) {
      b2.addState(heroState(t, 'naga_siren', 2, 0, { x: 1800, y: -3600 })); // Radiant own jungle
      b2.addState(heroState(t, 'ursa', 3, 5, { x: 4600, y: 4600 }));
    }
    let row = 1;
    for (const ts of [620, 630]) {
      b2.addEvent({
        type: 'DOTA_COMBATLOG_DEATH', t: ts,
        attacker: 'npc_dota_hero_naga_siren', attacker_hero: true, attacker_illusion: false, attacker_team: 2,
        target: 'npc_dota_neutral_centaur_khan', target_hero: false, target_team: 4, last_hits: 80 + row, networth: 7000,
      }, row += 1);
    }
    for (let i = 0; i < 10; i += 1) {
      b2.addEvent({
        type: 'DOTA_COMBATLOG_DEATH', t: 700 + i * 10,
        attacker: 'npc_dota_hero_naga_siren', attacker_hero: true, attacker_illusion: true, attacker_team: 2,
        target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3, last_hits: 82 + i, networth: 7200,
      }, row += 1);
    }
    for (const ts of [900, 910]) {
      b2.addEvent({
        type: 'DOTA_COMBATLOG_DEATH', t: ts,
        attacker: 'npc_dota_hero_naga_siren', attacker_hero: true, attacker_illusion: true, attacker_team: 2,
        target: 'npc_dota_creep_badguys_melee', target_hero: false, target_team: 3,
        location_x: 3500, location_y: 2600, last_hits: 95, networth: 7800,
      }, row += 1);
    }
    const mixedTrace = linkHeroNames(b2.finish({ match_id: 9900005016 }));
    const frMixed: any = farmReport(mixedTrace, { hero: 'naga_siren' }, {});
    expect(frMixed.farm_zones_after_10_00).toEqual({
      own_triangle: 0,
      own_jungle: 2,
      river_and_lanes: 0,
      enemy_half: 2,
      unknown_zone: 10,
      total_placed_kills: 4,
      safe_farm_pct: 50,
      enemy_half_pct: 50,
    });
    expect(frMixed.gaps).toContainEqual({
      topic: 'farm_zones_after_10_00',
      reason: 'some_post_10m_creep_kills_lack_verified_locality',
      unknown_zone_kills: 10,
      unverified_locality_kills: 10,
    });

    // Scenario 3: Older trace lacking creep_kill_loc -> farm_zones_after_10_00 stays null + explicit gap.
    const oldTrace: any = { ...mixedTrace, creep_kill_loc: undefined };
    const frOld: any = farmReport(oldTrace, { hero: 'naga_siren' }, {});
    expect(frOld.farm_zones_after_10_00).toBeNull();
    expect(frOld.gaps).toContainEqual({ topic: 'farm_zones_after_10_00', reason: 'creep_kill_locality_not_in_trace' });
  });

  it('renders STRATZ median_minute in EN/ZH/RU and Gold Source & Farm Efficiency Breakdown Bars inside EconomyCards', () => {
    // 1. `build` card with STRATZ median_minute (and one item lacking median_minute)
    const buildData: any = {
      status: 'ok',
      ref: 'build:sven',
      kind: 'build',
      names: { sven: 'Sven', black_king_bar: 'Black King Bar', blink: 'Blink Dagger' },
      record: {
        ref: 'build:sven',
        hero: 'sven',
        data_patch: '7.42',
        damage_in_my_deaths: null,
        my_big_items_in_order: [],
        answers_to_top_killers: [],
        most_built_in_this_bracket: {
          bracket_name: 'Ancient',
          role_name: 'Pos 1 (carry)',
          public_games: 1200,
          items: [
            { item: 'black_king_bar', name: 'Black King Bar', share_of_public_games_with_it_by_24_59: 0.72, win_rate: 0.56, median_minute: 19, player_first_held: '16:00' },
            { item: 'blink', name: 'Blink Dagger', share_of_public_games_with_it_by_24_59: 0.45, win_rate: 0.54, player_first_held: null },
          ],
        },
        most_built_by_pros_on_this_hero: null,
        gap_closers: { mine: null, enemies: [] },
      },
    };
    const buildEn = renderToStaticMarkup(React.createElement(EvidenceRecordView, { data: buildData, lang: 'en' }));
    const buildZh = renderToStaticMarkup(React.createElement(EvidenceRecordView, { data: buildData, lang: 'zh' }));
    const buildRu = renderToStaticMarkup(React.createElement(EvidenceRecordView, { data: buildData, lang: 'ru' }));
    expect(buildEn).toContain('Black King Bar · win 56% · 16:00 · median 19m');
    expect(buildEn).toContain('Blink Dagger · win 54% · never held</span>');
    expect(buildZh).toContain('Black King Bar · 胜率 56% · 16:00 · 中位 19分');
    expect(buildRu).toContain('Black King Bar · побед 56% · 16:00 · медиана 19м');

    // 2. `pro_items` card also renders STRATZ median_minute
    const proItemsData: any = {
      status: 'ok',
      ref: 'pro_items:sven',
      kind: 'pro_items',
      names: { sven: 'Sven' },
      record: {
        ref: 'pro_items:sven',
        hero: 'sven',
        public_items_in_this_bracket: {
          bracket_name: 'Ancient',
          role_name: 'Pos 1',
          public_games: 1200,
          window: 'finished between 10:00 and 24:59',
          items: [
            { item: 'echo_sabre', name: 'Echo Sabre', share_of_public_games: 0.64, win_rate: 0.55, median_minute: 14, player_first_held: '14:00' },
          ],
        },
        mid_game_items: null,
        built_more_against_these_enemies: [],
      },
    };
    const proEn = renderToStaticMarkup(React.createElement(EvidenceRecordView, { data: proItemsData, lang: 'en' }));
    expect(proEn).toContain('Echo Sabre · win 55% · 14:00 · median 14m');

    // 3. `farm` stretch card renders Gold Source Breakdown Bar + lost on dying + farm split bar
    const farmStretchData: any = {
      status: 'ok',
      ref: 'farm:sven:2',
      kind: 'farm',
      names: { sven: 'Sven', ursa: 'Ursa' },
      record: {
        ref: 'farm:sven:2',
        clock: '10:00–20:00',
        money: 'match_data_gold_earned',
        gained: { sven: 6200, ursa: 4900 },
        gained_most: { my_team: 'sven', enemy: 'ursa' },
        gold_by_source: {
          my_team: {
            lane_creeps: 3200,
            neutrals: 2100,
            hero_kills_and_assists: 1400,
            buildings: 800,
            roshan_and_tormentor: 0,
            bounty_runes: 500,
            other: 0,
            lost_on_dying: -420,
            earned: 8000,
          },
        },
        my_farm_gold_split: { lane_creeps: 3000, neutrals: 2000, lane_share_pct: 60, neutral_share_pct: 40 },
      },
    };
    const stretchHtml = renderToStaticMarkup(React.createElement(EvidenceRecordView, { data: farmStretchData, lang: 'en' }));
    expect(stretchHtml).toContain('data-testid="gold-source-breakdown"');
    expect(stretchHtml).toContain('data-testid="farm-split-breakdown"');
    expect(stretchHtml).toContain('Team gold by source');
    expect(stretchHtml).toContain('Lane creeps');
    expect(stretchHtml).toContain('40%');
    expect(stretchHtml).toContain('Lost on dying');
    expect(stretchHtml).toContain('420');

    // 4. `farm` summary card renders Post-10:00 Farm Split Bar + safe farm / core overlap chips
    const farmSummaryData: any = {
      status: 'ok',
      ref: 'farm:sven',
      kind: 'farm',
      names: { sven: 'Sven' },
      record: {
        ref: 'farm:sven',
        hero: 'sven',
        my_farm_gold_split_after_10_00: { lane_creeps: 4500, neutrals: 5500, lane_share_pct: 45, neutral_share_pct: 55 },
        farm_zones_after_10_00: { own_triangle: 10, own_jungle: 8, river_and_lanes: 4, enemy_half: 8, total_placed_kills: 30, safe_farm_pct: 60, enemy_half_pct: 27 },
        core_farm_overlap_seconds: 112,
        total_gold_lost_on_dying: 650,
      },
    };
    const summaryZh = renderToStaticMarkup(React.createElement(EvidenceRecordView, { data: farmSummaryData, lang: 'zh' }));
    expect(summaryZh).toContain('data-testid="farm-split-breakdown"');
    expect(summaryZh).toContain('10:00 后刷钱构成');
    expect(summaryZh).toContain('安全区补刀');
    expect(summaryZh).toContain('60%');
    expect(summaryZh).toContain('10–25 分核心刷钱重叠');
    expect(summaryZh).toContain('112秒');

    // 5. Minimal farm card with neither gold_by_source nor my_farm_gold_split* renders cleanly without breakdown bars
    const bareFarmData: any = {
      status: 'ok',
      ref: 'farm:sven',
      kind: 'farm',
      names: { sven: 'Sven' },
      record: { ref: 'farm:sven', hero: 'sven', buildings_your_team_took_total: 2 },
    };
    const bareHtml = renderToStaticMarkup(React.createElement(EvidenceRecordView, { data: bareFarmData, lang: 'en' }));
    expect(bareHtml).not.toContain('data-testid="gold-source-breakdown"');
    expect(bareHtml).not.toContain('data-testid="farm-split-breakdown"');
  });

  it('excludes composite item-combination events from pre_death_buyback_drains spending totals', () => {
    const makeWithPurchases = (itemsInWindow: string[]) => {
      const base: any = structuredClone(buildEconomyTrace());
      const svenNpc = base.names.indexOf('npc_dota_hero_sven');
      const purchases: any[] = [];
      itemsInWindow.forEach((it, idx) => {
        let nameIdx = base.names.indexOf(it);
        if (nameIdx < 0) {
          nameIdx = base.names.length;
          base.names.push(it);
        }
        purchases.push([1560 + idx * 5, svenNpc, nameIdx, idx + 1]);
      });
      base.purchases = purchases;
      return base;
    };

    const match = buildMatchObj();

    // 1. Only a composite combination event (`item_ultimate_scepter`) within 90s -> 0 actual gold spent -> NO drain!
    const combineOnly = makeWithPurchases(['item_ultimate_scepter']);
    const mrCombine: any = macroReport(combineOnly, { hero: 'sven' }, { match });
    expect(mrCombine.pre_death_buyback_drains).toEqual([]);

    // 2. Buying 2 leaf components (ogre_axe 1000g + blade_of_alacrity 1000g) AND combining `item_ultimate_scepter` -> counts 2000g only (not 6200g)
    const partsAndCombine = makeWithPurchases(['item_ogre_axe', 'item_blade_of_alacrity', 'item_ultimate_scepter']);
    const mrParts: any = macroReport(partsAndCombine, { hero: 'sven' }, { match });
    expect(mrParts.pre_death_buyback_drains).toHaveLength(1);
    expect(mrParts.pre_death_buyback_drains[0].total_spent_in_90s).toBe(2000);
    expect(mrParts.pre_death_buyback_drains[0].purchases_in_90s_before.map((p: any) => p.item)).toEqual(['ogre_axe', 'blade_of_alacrity']);
  });
});
