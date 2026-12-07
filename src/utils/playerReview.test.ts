import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  PLAYER_COACH_SCHEMA,
  PLAYER_DOSSIER_SCHEMA,
  PLAYER_REPLAY_DIAGNOSTICS_SCHEMA,
  buildPlayerDossier,
  buildReplayDiagnostics,
  createPlayerCoachTools,
  inspectPlayerDiagnosis,
  parsePlayerCoachBody,
  runPlayerCoach,
  sanitizePlayerDiagnosis,
} from '../../lib/agent/playerReview/index.js';
import { createAgentService, createFileTraceStore } from '../../lib/agent/service.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { openAiCompatible } from '../../lib/agent/loop.js';
import { openAiResponses } from '../../lib/agent/openaiResponses.js';
import { PLAYER_COACH_EXTRA_BODY, PLAYER_COACH_REASONING_EFFORT } from '../../lib/agent/playerReview/run.js';
import { checkDiagnosisLanguage } from '../../lib/agent/playerReview/verify.js';

const express = createRequire(import.meta.url)('express');

const BASE_TIME = 1_796_000_000;
function makeRecentRow(idx: number, overrides: Record<string, any> = {}) {
  const id = 9_100_000_100 - idx;
  return {
    match_id: id,
    start_time: BASE_TIME - idx * 3_600,
    duration: 2_200,
    hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', slug: 'phantom_assassin', icon: null },
    slot: 0,
    radiant: true,
    won: false,
    kda: [5, 9, 8],
    game_mode: 22,
    lobby_type: 7,
    match_type: 'ranked',
    ranked: true,
    is_turbo: false,
    is_pve: false,
    is_standard_pvp: true,
    review_supported: true,
    gpm: 480,
    xpm: 540,
    last_hits: 180,
    hero_damage: 18000,
    tower_damage: 1200,
    lane_role: 1,
    party_size: 1,
    leaver_status: 0,
    ...overrides,
  };
}

/** Build a lightweight synthetic 1 Hz trace for testing `replayDiagnostics` & `inspect_match_replay`. */
function makeMinimalTrace(matchId: number, myHero: string, {
  durationSec = 2400,
  deaths = [] as Array<[number, number, number]>,
  bkbAt = null as number | null,
  blinkAt = null as number | null,
  withControls = true,
  withBuybacks = true,
}: {
  durationSec?: number;
  deaths?: Array<[number, number, number]>;
  bkbAt?: number | null;
  blinkAt?: number | null;
  withControls?: boolean;
  withBuybacks?: boolean;
} = {}) {
  const heroes = [
    { key: myHero, npc: `npc_dota_hero_${myHero}`, team: 2, player_index: 0, hero_id: myHero === 'primal_beast' ? 137 : 29 },
    { key: 'crystal_maiden', npc: 'npc_dota_hero_crystal_maiden', team: 2, player_index: 1, hero_id: 5 },
    { key: 'lina', npc: 'npc_dota_hero_lina', team: 3, player_index: 5, hero_id: 25 },
  ];
  const names = [
    ...heroes.map((h) => h.npc),
    'npc_dota_badguys_tower1_top',
  ];
  const n = durationSec + 1;
  const alive = new Array(n).fill(1);
  const x = new Array(n).fill(-1000);
  const y = new Array(n).fill(2000);
  const hp = new Array(n).fill(1200);
  const max_hp = new Array(n).fill(1200);
  const mana = new Array(n).fill(400);
  const level = new Array(n).fill(10);
  const last_hits = Array.from({ length: n }, (_, s) => Math.floor(s / 18));
  const states = heroes.map((h, i) => ({
    alive: [...alive],
    x: i === 0 ? [...x] : new Array(n).fill(i === 1 ? -4500 : -900),
    y: i === 0 ? [...y] : new Array(n).fill(i === 1 ? -4500 : 2100),
    hp: [...hp],
    max_hp: [...max_hp],
    mana: [...mana],
    mana_peak: [...mana],
    level: [...level],
    last_hits: i === 0 ? last_hits : new Array(n).fill(10),
  }));
  const abilities = heroes.map(() => ({}));
  const items: Record<string, any>[] = heroes.map(() => ({}));
  if (blinkAt != null) items[0].item_blink = { held: [[blinkAt, durationSec]], cd: [] };
  if (bkbAt != null) items[0].item_black_king_bar = { held: [[bkbAt, durationSec]], cd: [] };
  return {
    match_id: matchId,
    t0: 0,
    n,
    heroes,
    names,
    states,
    abilities,
    deaths,
    damage: deaths.map(([t]) => [Math.max(1, Math.floor(t - 3)), 2, 0, -1, 450]),
    casts: [] as any[],
    modifiers: [] as any[],
    buildings: [] as any[],
    items,
    item_uses: [] as any[],
    ...(withControls ? { controls: heroes.map(() => ({ stunned: [] as any[], silenced: [] as any[], rooted: [] as any[], muted: [] as any[] })) } : {}),
    ...(withBuybacks ? { buybacks: [] } : {}),
  };
}

describe('lib/agent/playerReview v2 — causal dossier, replay diagnostics, Wiki/KB tools & dual-pool verification', () => {
  it('filters up to 30 games to Standard PvP, removes out-of-game session/hero-spread trivia, and computes duration profile & streaks', () => {
    const rows = [
      makeRecentRow(0, { match_id: 9100000901, won: true, game_mode: 23, lobby_type: 0, match_type: 'turbo', ranked: false, is_turbo: true, is_standard_pvp: false }),
      makeRecentRow(1, { match_id: 9100000902, won: true, game_mode: 22, lobby_type: 4, match_type: 'pve', ranked: false, is_pve: true, is_standard_pvp: false }),
      makeRecentRow(2, { match_id: 9100000903, won: true, game_mode: 18, lobby_type: 0, match_type: 'custom', ranked: false, is_standard_pvp: false }),
      makeRecentRow(3, { match_id: 9100000904, won: true, game_mode: null, lobby_type: 0, match_type: 'unknown', ranked: false, is_standard_pvp: null }),
      // 7 Ranked losses (45m+ late-game collapses)
      ...Array.from({ length: 7 }, (_, i) => makeRecentRow(10 + i, {
        match_id: 9100000800 - i,
        start_time: BASE_TIME - (6 - i) * 3_000,
        duration: 2_900,
        won: false,
        kda: [4, 10, 6],
        gpm: 450,
        tower_damage: 900,
        hero: { id: 10 + i, en: `Hero${i}`, zh: `英雄${i}`, slug: `hero_${i}`, icon: null },
      })),
      // 2 Unranked wins (30-45m)
      makeRecentRow(20, { match_id: 9100000701, start_time: BASE_TIME - 40_000, duration: 2_200, won: true, lobby_type: 0, game_mode: 22, match_type: 'unranked', ranked: false, kda: [12, 3, 14], gpm: 650, tower_damage: 4500 }),
      makeRecentRow(21, { match_id: 9100000702, start_time: BASE_TIME - 45_000, duration: 2_300, won: true, lobby_type: 0, game_mode: 22, match_type: 'unranked', ranked: false, kda: [10, 4, 12], gpm: 620, tower_damage: 4200 }),
      // 3 Ranked wins (30-45m)
      makeRecentRow(22, { match_id: 9100000601, start_time: BASE_TIME - 90_000, duration: 2_100, won: true, kda: [14, 2, 11], gpm: 700, tower_damage: 5100 }),
      makeRecentRow(23, { match_id: 9100000602, start_time: BASE_TIME - 95_000, duration: 2_200, won: true, kda: [11, 3, 9], gpm: 680, tower_damage: 4800 }),
      makeRecentRow(24, { match_id: 9100000603, start_time: BASE_TIME - 100_000, duration: 2_400, won: true, kda: [9, 3, 15], gpm: 660, tower_damage: 3900 }),
    ];

    const std: any = buildPlayerDossier(rows, { accountId: 86745912, scope: 'standard' });
    expect(std.schema).toBe(PLAYER_DOSSIER_SCHEMA);
    expect(std.overview.analyzed_games).toBe(12);
    expect(std.overview.wins).toBe(5);
    expect(std.overview.losses).toBe(7);
    expect(std.overview.excluded_non_standard).toEqual({
      total: 4,
      turbo: 1,
      pve: 1,
      custom: 1,
      unranked: 0,
      unknown_mode: 1,
    });
    expect(std.streak.current_streak).toMatchObject({ kind: 'loss', count: 7 });
    // Out-of-game trivia & mixed-role death/KDA contrast MUST be gone in v2!
    expect(std.sessions).toBeUndefined();
    expect(std.contrasts).toBeUndefined();
    expect(std.heroes.hero_diversity_ratio).toBeUndefined();
    expect(std.heroes.one_off_heroes).toBeUndefined();
    expect(std.heroes.current_streak_unique_heroes).toBeUndefined();
    // Duration profile cleanly exposes 30-45m wins vs 45m+ losses
    expect(std.duration_profile.from_30m_to_45m).toMatchObject({ wins: 5, losses: 0, win_rate_pct: 100 });
    expect(std.duration_profile.over_45m).toMatchObject({ wins: 0, losses: 7, win_rate_pct: 0 });

    const rnk: any = buildPlayerDossier(rows, { accountId: 86745912, scope: 'ranked' });
    expect(rnk.overview.analyzed_games).toBe(10);
    expect(rnk.overview.excluded_non_standard.unranked).toBe(2);
    expect(rnk.streak.current_streak).toMatchObject({ kind: 'loss', count: 7 });
  });

  it('honors Unknown != false: stops streaks at won: null, keeps chronology unknown on missing start_time, and isolates roles in replayDiagnostics', () => {
    const rows = [
      makeRecentRow(0, { match_id: 9100000100, won: false, kda: null, gpm: null, xpm: null, hero_damage: null }),
      makeRecentRow(1, { match_id: 9100000099, won: null, kda: null, gpm: null, xpm: null, hero_damage: null }),
      makeRecentRow(2, { match_id: 9100000098, won: false, kda: null, gpm: null, xpm: null, hero_damage: null }),
    ];
    const d = buildPlayerDossier(rows, { scope: 'ranked', source: 'steam_web_api' });
    expect(d.streak.current_streak).toBeNull();
    expect(d.overview.kda).toBeNull();
    expect(d.overview.avg_gpm).toBeNull();
    expect(d.gaps.some((g: any) => g.topic === 'match_outcomes')).toBe(true);

    const missingStartRows = [
      makeRecentRow(0, { match_id: 9100000911, start_time: null, duration: 2000, won: true }),
      makeRecentRow(1, { match_id: 9100000912, start_time: BASE_TIME, duration: 2000, won: false }),
    ];
    const missingStartDossier = buildPlayerDossier(missingStartRows, { scope: 'ranked' });
    expect(missingStartDossier.streak.current_streak).toBeNull();
    expect(missingStartDossier.streak.chronology_unknown).toBe(true);
    expect(missingStartDossier.gaps.some((g: any) => g.topic === 'chronology')).toBe(true);
    expect(buildPlayerDossier(missingStartRows, { scope: 'ranked', hero: 'axe_typo' }).overview.analyzed_games).toBe(0);

    // replayDiagnostics: synthetic trace with missing controls/buybacks must keep those metrics null (never 0)
    const traceNoControls = makeMinimalTrace(9100000801, 'primal_beast', {
      durationSec: 2100,
      deaths: [[420, 0, 2], [1950, 0, 2]],
      blinkAt: 1380,
      bkbAt: null,
      withControls: false,
      withBuybacks: false,
    });
    const matchPos3 = {
      match_id: 9100000801,
      game_mode: 22,
      lobby_type: 7,
      radiant_win: false,
      players: [
        { hero_id: 137, player_slot: 0, lane_role: 3, is_roaming: false, gold_per_min: 420 },
        { hero_id: 5, player_slot: 1, lane_role: 1, is_roaming: false, gold_per_min: 250 },
        { hero_id: 25, player_slot: 128, lane_role: 2, is_roaming: false, gold_per_min: 600 },
      ],
    };
    const diag: any = buildReplayDiagnostics(
      [{ match_id: 9100000801, hero: 'primal_beast', trace: traceNoControls, match: matchPos3, won: false }],
      { benchmarkTable: null },
    );
    expect(diag.schema).toBe(PLAYER_REPLAY_DIAGNOSTICS_SCHEMA);
    expect(diag.replays_parsed).toBe(1);
    expect(diag.games[0].items.blink_min).toBe(23);
    expect(diag.games[0].items.bkb_min).toBeNull();
    expect(diag.games[0].death_anatomy.phase_0_10).toBe(1);
    expect(diag.games[0].death_anatomy.phase_25_plus).toBe(1);
    // Missing controls & buybacks stay null, never 0!
    expect(diag.games[0].death_anatomy.unused_ready_defensive_item_deaths).toBeNull();
    expect(diag.games[0].death_anatomy.unused_ready_ability_deaths).toBeNull();
    expect(diag.games[0].buyback).toBeNull();
  });

  it('reproduces & fixes all 4 precision edge cases: separates offensive abilities from defensive items, preserves null initiation_gap, reads farmReport clock buckets, and scopes detail-only mechanics_lookup', () => {
    // 1. Offensive ability ready (Lina Dragon Slave) without defensive items MUST NOT inflate `unused_ready_defensive_item_deaths`,
    //    AND 10:00–20:00 `cs_per_min_by_5m` buckets (clock format "10:00–15:00" / "15:00–20:00") must be computed,
    //    AND a participating fight with unmeasurable `initiation_gap: null` (solo allied participant) must keep initiation counts `null` (Unknown != false)!
    const trace = makeMinimalTrace(9100000811, 'lina', {
      durationSec: 1500,
      // 3 deaths within 10s so matchFights groups them as a fight, while only lina (hero 0) took part on Radiant (<2 allies -> initiation_gap: null)
      deaths: [[900, 0, 2], [903, 2, 0], [906, 2, 0]],
      withControls: true,
      withBuybacks: true,
    });
    // Set hero 0 as lina (hero_id 25) with Dragon Slave ready and 6 CS/min from 10:00 to 20:00
    trace.heroes[0] = { key: 'lina', npc: 'npc_dota_hero_lina', team: 2, player_index: 0, hero_id: 25 };
    trace.heroes[2] = { key: 'axe', npc: 'npc_dota_hero_axe', team: 3, player_index: 5, hero_id: 2 };
    trace.names[0] = 'npc_dota_hero_lina';
    trace.names[2] = 'npc_dota_hero_axe';
    trace.names.push('lina_dragon_slave');
    trace.abilities[0] = { lina_dragon_slave: { levels: [[0, 4]], cd: [[100, 108]] } };
    trace.casts = [[100, 0, trace.names.indexOf('lina_dragon_slave'), -1, 1]];
    trace.states[0].last_hits = Array.from({ length: trace.n }, (_, s) => Math.floor((s / 60) * 6));
    // Ensure lina takes enemy damage 5s before death (unblocked >= 1.5s) and has no defensive items
    trace.damage = [[895, 2, 0, -1, 400], [898, 0, 2, -1, 500]];
    const diag: any = buildReplayDiagnostics(
      [{ match_id: 9100000811, hero: 'lina', trace, match: { match_id: 9100000811, game_mode: 22, lobby_type: 7 }, won: false }],
      { benchmarkTable: null },
    );
    const g = diag.games[0];
    // (a) Midgame CS/min (10:00–15:00 & 15:00–20:00) is measured accurately (~6 CS/min), not null!
    expect(g.farm_tempo.cs_per_min_10_to_20).toBe(6);
    // (b) Offensive Dragon Slave counts only under `unused_ready_ability_deaths`, NOT `unused_ready_defensive_item_deaths`!
    expect(g.death_anatomy.unused_ready_defensive_item_deaths).toBe(0);
    expect(g.death_anatomy.unused_ready_ability_deaths).toBe(1);
    // (c) Participating fight with null initiation_gap keeps initiation counters null + emits initiation_gap gap!
    expect(g.fights.my_fights).toBe(1);
    expect(g.fights.initiation_unmeasured_fights).toBe(1);
    expect(g.fights.my_initiations).toBeNull();
    expect(g.fights.solo_initiations).toBeNull();
    expect(g.fights.solo_initiation_deaths).toBeNull();
    expect(g.death_anatomy.solo_initiation_deaths).toBeNull();
    expect(diag.gaps.some((x: any) => x.topic === 'initiation_gap')).toBe(true);

    // 2. Detail-only match (no 1 Hz trace) scopes `mechanics_lookup({ mode: 'interact', match_id })` cleanly!
    const detailRows = [
      makeRecentRow(0, { match_id: 9100000822, won: false, hero: { id: 137, en: 'Primal Beast', zh: '獸', slug: 'primal_beast', icon: null } }),
    ];
    const detailDossier = buildPlayerDossier(detailRows, { scope: 'ranked' });
    const detailMatch = {
      match_id: 9100000822,
      game_mode: 22,
      lobby_type: 7,
      radiant_win: false,
      players: [
        { hero_id: 137, player_slot: 0 },
        { hero_id: 29, player_slot: 1 },
        { hero_id: 25, player_slot: 128 },
        { hero_id: 2, player_slot: 129 },
      ],
    };
    const detailTools = createPlayerCoachTools({
      dossier: detailDossier,
      replayEntries: [],
      detailEntries: [{ match: detailMatch, hero: 'primal_beast', slot: 0, won: false }],
      lang: 'zh',
      mode: 'diagnosis',
    });
    const mechTool = detailTools.find((t) => t.name === 'mechanics_lookup')!;
    const interactRes: any = mechTool.run({ source: 'kb', mode: 'interact', match_id: 9100000822 });
    expect(interactRes.error).toBeUndefined();
    expect(interactRes.kind).toBe('kb_interact');
    expect(interactRes.heroes).toHaveLength(4);
  });

  it('uses item-blocking windows (mute vs silence), requires complete death-audit coverage, and projects real KB/Wiki Break & Linken schemas', () => {
    const matchPos3 = {
      match_id: 9100000831,
      game_mode: 22,
      lobby_type: 7,
      radiant_win: false,
      players: [
        { hero_id: 29, player_slot: 0, lane_role: 3, is_roaming: false, gold_per_min: 480, last_hits: 180 },
        { hero_id: 44, player_slot: 1, lane_role: 1, is_roaming: false, gold_per_min: 620, last_hits: 260 },
        { hero_id: 11, player_slot: 2, lane_role: 2, is_roaming: false, gold_per_min: 590, last_hits: 240 },
        { hero_id: 5, player_slot: 3, lane_role: 1, is_roaming: false, gold_per_min: 250, last_hits: 35 },
        { hero_id: 26, player_slot: 4, lane_role: 3, is_roaming: false, gold_per_min: 270, last_hits: 42 },
        { hero_id: 25, player_slot: 128, lane_role: 2, is_roaming: false, gold_per_min: 600, last_hits: 250 },
        { hero_id: 1, player_slot: 129, lane_role: 1, is_roaming: false, gold_per_min: 680, last_hits: 300 },
        { hero_id: 2, player_slot: 130, lane_role: 3, is_roaming: false, gold_per_min: 520, last_hits: 200 },
        { hero_id: 86, player_slot: 131, lane_role: 3, is_roaming: false, gold_per_min: 310, last_hits: 60 },
        { hero_id: 30, player_slot: 132, lane_role: 1, is_roaming: false, gold_per_min: 280, last_hits: 40 },
      ],
    };

    // 1. Control case (unmuted) vs muted continuously for the entire 12s death window with ready BKB:
    //    unmuted -> 1 unused defensive item; muted -> spell-unblocked time is > 1.5s (mute does NOT block spells),
    //    yet item-unblocked time is 0 -> `unused_ready_defensive_item_deaths` MUST be 0 (not 1)!
    const unmutedTrace = makeMinimalTrace(9100000830, 'tidehunter', {
      durationSec: 1800,
      deaths: [[1200, 0, 2]],
      bkbAt: 1000,
      withControls: true,
    });
    unmutedTrace.damage = [[1194, 2, 0, -1, 600]];
    const unmutedDiag: any = buildReplayDiagnostics(
      [{ match_id: 9100000830, hero: 'tidehunter', trace: unmutedTrace, match: { ...matchPos3, match_id: 9100000830 }, won: false }],
      { benchmarkTable: null },
    );
    expect(unmutedDiag.games[0].death_anatomy.unused_ready_defensive_item_deaths).toBe(1);

    const mutedTrace = makeMinimalTrace(9100000831, 'tidehunter', {
      durationSec: 1800,
      deaths: [[1200, 0, 2]],
      bkbAt: 1000,
      withControls: true,
    });
    mutedTrace.damage = [[1194, 2, 0, -1, 600]];
    mutedTrace.controls![0].muted = [[1188, 1200]];
    const mutedDiag: any = buildReplayDiagnostics(
      [{ match_id: 9100000831, hero: 'tidehunter', trace: mutedTrace, match: matchPos3, won: false }],
      { benchmarkTable: null },
    );
    expect(mutedDiag.games[0].death_anatomy.unused_ready_defensive_item_deaths).toBe(0);
    expect(mutedDiag.games[0].death_anatomy.defensive_item_audited_deaths).toBe(1);
    expect(mutedDiag.games[0].death_anatomy.defensive_item_unaudited_deaths).toBe(0);

    // 2. Silenced continuously (NOT muted) with ready BKB + ready offensive spell:
    //    silence blocks spells (ability unused = 0) but does NOT block BKB (defensive item unused = 1)!
    const silencedTrace = makeMinimalTrace(9100000832, 'tidehunter', {
      durationSec: 1800,
      deaths: [[1200, 0, 2]],
      bkbAt: 1000,
      withControls: true,
    });
    silencedTrace.names.push('tidehunter_gush');
    silencedTrace.abilities[0] = { tidehunter_gush: { levels: [[0, 4]], cd: [[100, 112]] } };
    silencedTrace.casts = [[100, 0, silencedTrace.names.indexOf('tidehunter_gush'), 2, 1]];
    silencedTrace.damage = [[1194, 2, 0, -1, 600]];
    silencedTrace.controls![0].silenced = [[1188, 1200]];
    const silencedDiag: any = buildReplayDiagnostics(
      [{ match_id: 9100000832, hero: 'tidehunter', trace: silencedTrace, match: { ...matchPos3, match_id: 9100000832 }, won: false }],
      { benchmarkTable: null },
    );
    expect(silencedDiag.games[0].death_anatomy.unused_ready_defensive_item_deaths).toBe(1);
    expect(silencedDiag.games[0].death_anatomy.unused_ready_ability_deaths).toBe(0);

    // 3. Partial death-audit coverage (2 deaths: death 1 measurable, death 2 has `unobserved_end` control):
    //    whole-game unused-ready totals MUST stay `null` (never `0`), excluded from role aggregates,
    //    with explicit audited/unaudited coverage counts + `death_audit_coverage` gap!
    const partialTrace = makeMinimalTrace(9100000833, 'tidehunter', {
      durationSec: 1800,
      deaths: [[600, 0, 2], [1200, 0, 2]],
      bkbAt: 500,
      withControls: true,
    });
    partialTrace.damage = [[594, 2, 0, -1, 500], [1194, 2, 0, -1, 500]];
    // First death cleanly stunned; second death has an unobserved control ending -> controlChain returns nulls
    partialTrace.controls![0].stunned = [[594, 600], [1192, 1196, 'unobserved_end'] as any];
    const partialDiag: any = buildReplayDiagnostics(
      [{ match_id: 9100000833, hero: 'tidehunter', trace: partialTrace, match: { ...matchPos3, match_id: 9100000833 }, won: false }],
      { benchmarkTable: null },
    );
    const da = partialDiag.games[0].death_anatomy;
    expect(da.total).toBe(2);
    expect(da.unused_ready_defensive_item_deaths).toBeNull();
    expect(da.unused_ready_ability_deaths).toBeNull();
    expect(da.defensive_item_audited_deaths).toBe(1);
    expect(da.defensive_item_unaudited_deaths).toBe(1);
    expect(da.ability_audited_deaths).toBe(1);
    expect(da.ability_unaudited_deaths).toBe(1);
    expect(partialDiag.by_role_group.core.death_anatomy.unused_ready_defensive_item_deaths).toBeNull();
    expect(partialDiag.by_role_group.core.death_anatomy.unused_ready_ability_deaths).toBeNull();
    expect(partialDiag.gaps.some((g: any) => g.topic === 'death_audit_coverage')).toBe(true);

    // 4. `hero_playbook_reference` projects actual KB (`hero.abilities`) & Wiki schemas:
    //    Tidehunter Kraken Shell keeps `break: 'disabled'` and Gush keeps `linkens: 'blocked'`;
    //    Bristleback keeps `break: 'disabled'` and Nasal Goo keeps `linkens: 'blocked'`, with zero CJK in `lang: 'en'`.
    const dossier = buildPlayerDossier([makeRecentRow(0, { match_id: 9100000831 })], { scope: 'ranked' });
    const enTools = createPlayerCoachTools({ dossier, replayEntries: [], lang: 'en', mode: 'diagnosis' });
    const heroRefTool = enTools.find((t) => t.name === 'hero_playbook_reference')!;

    const tideRef: any = heroRefTool.run({ hero: 'tidehunter', pos: 3 });
    const kraken = tideRef.mechanics.abilities.find((a: any) => a.ability === 'tidehunter_kraken_shell');
    const gush = tideRef.mechanics.abilities.find((a: any) => a.ability === 'tidehunter_gush');
    expect(kraken?.break).toBe('disabled');
    expect(gush?.linkens).toBe('blocked');
    expect(/[\u4e00-\u9fff]/.test(JSON.stringify(tideRef.mechanics))).toBe(false);

    const bbRef: any = heroRefTool.run({ hero: 'bristleback', pos: 3 });
    const bbPassive = bbRef.mechanics.abilities.find((a: any) => a.ability === 'bristleback_bristleback');
    const goo = bbRef.mechanics.abilities.find((a: any) => a.ability === 'bristleback_viscous_nasal_goo');
    expect(bbPassive?.break).toBe('disabled');
    expect(goo?.linkens).toBe('blocked');
    // Counter-item cost (e.g. Silver Edge 5700) is included in verified reference constants so prose quoting it passes verification!
    const silverEdgeCost = bbRef.mechanics.counters_and_weaknesses.counter_items_by_tag.applies_break.find((x: any) => x.key === 'silver_edge')?.cost;
    expect(silverEdgeCost).toBeGreaterThan(0);
    expect(bbRef.kb_verified_facts.constants).toContain(silverEdgeCost);
    const verCheck = inspectPlayerDiagnosis(
      {
        verdict: 'Recent losses stem from late items.',
        root_causes: [],
        win_playbook: [{
          stage: 'midgame_items',
          title: 'Break passive',
          when: 'Facing Bristleback',
          do: `Buy Silver Edge (${silverEdgeCost} gold)`,
          why: `Silver Edge costs ${silverEdgeCost} gold and applies Break to disable Bristleback passive.`,
        }],
        working_strengths: [],
        priority_matches: [],
        blind_spots: [],
      },
      dossier,
      'en',
      [bbRef],
    );
    expect(verCheck.filter((i: any) => i.kind === 'unsupported_number')).toHaveLength(0);
  });

  it('checks actual root coverage for root-blocked escapes, enforces item mana affordability, and avoids 15-row buyback truncation', () => {
    const matchPos1 = {
      match_id: 9100000841,
      game_mode: 22,
      lobby_type: 7,
      radiant_win: false,
      players: [
        { hero_id: 1, player_slot: 0, lane_role: 1, is_roaming: false, gold_per_min: 620, last_hits: 280 },
        { hero_id: 11, player_slot: 1, lane_role: 2, is_roaming: false, gold_per_min: 590, last_hits: 240 },
        { hero_id: 29, player_slot: 2, lane_role: 3, is_roaming: false, gold_per_min: 480, last_hits: 180 },
        { hero_id: 5, player_slot: 3, lane_role: 1, is_roaming: false, gold_per_min: 250, last_hits: 35 },
        { hero_id: 26, player_slot: 4, lane_role: 3, is_roaming: false, gold_per_min: 270, last_hits: 42 },
        { hero_id: 25, player_slot: 128, lane_role: 2, is_roaming: false, gold_per_min: 600, last_hits: 250 },
        { hero_id: 44, player_slot: 129, lane_role: 1, is_roaming: false, gold_per_min: 680, last_hits: 300 },
        { hero_id: 2, player_slot: 130, lane_role: 3, is_roaming: false, gold_per_min: 520, last_hits: 200 },
        { hero_id: 86, player_slot: 131, lane_role: 3, is_roaming: false, gold_per_min: 310, last_hits: 60 },
        { hero_id: 30, player_slot: 132, lane_role: 1, is_roaming: false, gold_per_min: 280, last_hits: 40 },
      ],
    };

    // 1. Anti-Mage Blink (`blocked_by_root: true`): NOT rooted -> counts unused ability (1); continuously rooted -> excluded (0)!
    const makeAmTrace = (id: number, rooted: Array<[number, number]>) => {
      const tr = makeMinimalTrace(id, 'antimage', {
        durationSec: 1800,
        deaths: [[1200, 0, 2]],
        withControls: true,
      });
      tr.heroes[0] = { key: 'antimage', npc: 'npc_dota_hero_antimage', team: 2, player_index: 0, hero_id: 1 };
      tr.names[0] = 'npc_dota_hero_antimage';
      tr.names.push('antimage_blink');
      tr.abilities[0] = { antimage_blink: { levels: [[0, 4]], cd: [[100, 106]] } };
      tr.casts = [[100, 0, tr.names.indexOf('antimage_blink'), -1, 1]];
      tr.damage = [[1189, 2, 0, -1, 600]];
      tr.controls![0].rooted = rooted;
      return tr;
    };
    const amFreeDiag: any = buildReplayDiagnostics(
      [{ match_id: 9100000841, hero: 'antimage', trace: makeAmTrace(9100000841, []), match: matchPos1, won: false }],
      { benchmarkTable: null },
    );
    expect(amFreeDiag.games[0].death_anatomy.unused_ready_ability_deaths).toBe(1);

    const amRootedDiag: any = buildReplayDiagnostics(
      [{ match_id: 9100000842, hero: 'antimage', trace: makeAmTrace(9100000842, [[1188, 1200]]), match: { ...matchPos1, match_id: 9100000842 }, won: false }],
      { benchmarkTable: null },
    );
    expect(amRootedDiag.games[0].death_anatomy.unused_ready_ability_deaths).toBe(0);

    // 2. BKB (mc = 50) with 0 mana throughout window -> confirmed unaffordable (`0`, NOT `1`);
    //    with unsampled (`null`) mana -> unaudited (`null` + `death_audit_coverage` gap)!
    const zeroManaTrace = makeMinimalTrace(9100000843, 'antimage', {
      durationSec: 1800,
      deaths: [[1200, 0, 2]],
      bkbAt: 1000,
      withControls: true,
    });
    zeroManaTrace.heroes[0].hero_id = 1;
    zeroManaTrace.states[0].mana = new Array(zeroManaTrace.n).fill(0);
    zeroManaTrace.states[0].mana_peak = new Array(zeroManaTrace.n).fill(0);
    zeroManaTrace.damage = [[1189, 2, 0, -1, 600]];
    const zeroManaDiag: any = buildReplayDiagnostics(
      [{ match_id: 9100000843, hero: 'antimage', trace: zeroManaTrace, match: { ...matchPos1, match_id: 9100000843 }, won: false }],
      { benchmarkTable: null },
    );
    expect(zeroManaDiag.games[0].death_anatomy.unused_ready_defensive_item_deaths).toBe(0);
    expect(zeroManaDiag.games[0].death_anatomy.defensive_item_audited_deaths).toBe(1);

    const unknownManaTrace = makeMinimalTrace(9100000844, 'antimage', {
      durationSec: 1800,
      deaths: [[1200, 0, 2]],
      bkbAt: 1000,
      withControls: true,
    });
    unknownManaTrace.heroes[0].hero_id = 1;
    unknownManaTrace.states[0].mana = new Array(unknownManaTrace.n).fill(null);
    unknownManaTrace.states[0].mana_peak = new Array(unknownManaTrace.n).fill(null);
    unknownManaTrace.damage = [[1189, 2, 0, -1, 600]];
    const unknownManaDiag: any = buildReplayDiagnostics(
      [{ match_id: 9100000844, hero: 'antimage', trace: unknownManaTrace, match: { ...matchPos1, match_id: 9100000844 }, won: false }],
      { benchmarkTable: null },
    );
    expect(unknownManaDiag.games[0].death_anatomy.unused_ready_defensive_item_deaths).toBeNull();
    expect(unknownManaDiag.games[0].death_anatomy.defensive_item_unaudited_deaths).toBe(1);
    expect(unknownManaDiag.gaps.some((g: any) => g.topic === 'death_audit_coverage')).toBe(true);

    // 3. 16 late deaths after 30:00 with no buybacks (> MAX_LATE_DEATHS_LISTED = 15):
    //    `late_deaths_no_buyback` MUST be uncapped `16` (not `15`), while `affordable_unused_buybacks`
    //    stays `null` with explicit coverage + `buyback_audit_coverage` gap!
    const lateDeaths: Array<[number, number, number]> = Array.from({ length: 16 }, (_, i) => [1820 + i * 60, 0, 2]);
    const lateTrace = makeMinimalTrace(9100000845, 'antimage', {
      durationSec: 2900,
      deaths: lateDeaths,
      withControls: true,
      withBuybacks: true,
    });
    lateTrace.heroes[0].hero_id = 1;
    const lateDiag: any = buildReplayDiagnostics(
      [{ match_id: 9100000845, hero: 'antimage', trace: lateTrace, match: { ...matchPos1, match_id: 9100000845 }, won: false }],
      { benchmarkTable: null },
    );
    expect(lateDiag.games[0].buyback.late_deaths_no_buyback).toBe(16);
    expect(lateDiag.games[0].buyback.late_deaths_after_30_total).toBe(16);
    expect(lateDiag.games[0].buyback.affordable_unused_buybacks).toBeNull();
    expect(lateDiag.games[0].buyback.buyback_affordability_audited_deaths).toBe(15);
    expect(lateDiag.gaps.some((g: any) => g.topic === 'buyback_audit_coverage')).toBe(true);

    // 4. Partial pre-death buyback drain coverage (1 confirmed drain + 1 post-25:00 death with unsampled liquid gold):
    //    `pre_death_buyback_drains` MUST stay `null` (never publish partial `1` as whole-game total or aggregate it!),
    //    with explicit observed/unsampled counts + `pre_death_buyback_drains` gap!
    const drainTrace: any = makeMinimalTrace(9100000846, 'antimage', {
      durationSec: 2100,
      deaths: [[1600, 0, 2], [1900, 0, 2]],
      withControls: true,
      withBuybacks: true,
    });
    drainTrace.heroes[0].hero_id = 1;
    drainTrace.names.push('item_ogre_axe');
    drainTrace.purchases = [[1550, 0, drainTrace.names.indexOf('item_ogre_axe')]];
    drainTrace.net_worth = drainTrace.heroes.map(() => new Array(36).fill(13000));
    const rel = new Array(drainTrace.n).fill(500);
    const unrel = new Array(drainTrace.n).fill(200);
    // Death 1 at 1600: dead for 25s (real death, not Aegis revive), liquid gold = 700 (< buyback cost 1200)
    // while 1000g ogre_axe was bought 50s prior -> confirmed drain!
    for (let s = 1600; s <= 1625; s += 1) drainTrace.states[0].alive[s] = 0;
    // Death 2 at 1900: real death with unsampled liquid gold (`null`) -> incomplete coverage!
    for (let s = 1900; s <= 1925; s += 1) drainTrace.states[0].alive[s] = 0;
    for (let s = 1898; s <= 1905; s += 1) {
      rel[s] = null;
      unrel[s] = null;
    }
    drainTrace.states[0].reliable_gold = rel;
    drainTrace.states[0].unreliable_gold = unrel;
    const drainDiag: any = buildReplayDiagnostics(
      [{ match_id: 9100000846, hero: 'antimage', trace: drainTrace, match: { ...matchPos1, match_id: 9100000846 }, won: false }],
      { benchmarkTable: null },
    );
    expect(drainDiag.games[0].buyback.pre_death_buyback_drains).toBeNull();
    expect(drainDiag.games[0].buyback.pre_death_buyback_drains_observed).toBe(1);
    expect(drainDiag.games[0].buyback.pre_death_buyback_drains_unsampled_deaths).toBe(1);
    expect(drainDiag.by_role_group.core.buyback_discipline.pre_death_buyback_drains).toBeNull();
    expect(drainDiag.gaps.some((g: any) => g.topic === 'pre_death_buyback_drains')).toBe(true);

    // 5. No gameplay-constant whitelist (`200`, `1000`, `5000`) in factual verification / `evidence[].fact`:
    //    On a summary-only dossier lacking `5000` or `200`, invented "You lost 5000 gold" MUST be flagged & dropped!
    const summaryOnlyDossier = buildPlayerDossier(
      [makeRecentRow(0, { match_id: 9100000847, gpm: 480, xpm: 540, last_hits: 180, hero_damage: 18000, tower_damage: 1200 })],
      { scope: 'ranked' },
    );
    const fakeGoldReview = {
      verdict: 'Recent game had slow farm.',
      root_causes: [{
        title: 'Gold loss',
        claim: 'You lost 5000 gold before buying BKB.',
        evidence: [{
          refs: ['match:9100000847'],
          match_ids: [9100000847],
          fact: 'You lost 5000 gold before buying BKB and wasted 200 gold.',
        }],
        fix: { when: 'Midgame', do: 'Farm safer lanes', why: 'Keep steady item timings' },
      }],
      win_playbook: [{ stage: 'midgame_items', title: 'Hit timings', when: 'After 10:00', do: 'Farm lanes safely', why: 'Avoid losing gold' }],
      working_strengths: [],
      priority_matches: [],
      blind_spots: [],
    };
    const goldProblems = inspectPlayerDiagnosis(fakeGoldReview, summaryOnlyDossier, 'en', []);
    expect(goldProblems.some((p: any) => p.kind === 'unsupported_number' && p.text === '5000')).toBe(true);
    expect(goldProblems.some((p: any) => p.kind === 'unsupported_number' && p.text === '200')).toBe(true);
    const sanitized = sanitizePlayerDiagnosis(fakeGoldReview, summaryOnlyDossier, 'en', []);
    expect(JSON.stringify(sanitized.root_causes)).not.toContain('5000');
    expect(JSON.stringify(sanitized.root_causes)).not.toContain('200');
  });

  it('exposes inspect_match_replay, hero_playbook_reference (STRATZ + Wiki/KB), and mechanics_lookup (KB + Wiki) cleanly', () => {
    const trace = makeMinimalTrace(9100000801, 'primal_beast', {
      durationSec: 2100,
      deaths: [[420, 0, 2], [1920, 0, 2]],
      blinkAt: 1380,
      bkbAt: 1860,
    });
    const rows = [
      makeRecentRow(0, {
        match_id: 9100000801,
        won: false,
        hero: { id: 137, en: 'Primal Beast', zh: '獸', slug: 'primal_beast', icon: null },
      }),
    ];
    const dossier = buildPlayerDossier(rows, { scope: 'ranked', cachedTraceIds: new Set([9100000801]) });
    const tools = createPlayerCoachTools({
      dossier,
      replayEntries: [{ match_id: 9100000801, hero: 'primal_beast', trace, match: { match_id: 9100000801, game_mode: 22, lobby_type: 7 } }],
      lang: 'zh',
      mode: 'diagnosis',
    });
    const byName = new Map(tools.map((t) => [t.name, t]));

    // 1. inspect_match_replay rejects out-of-dossier match_id and drills into valid cached replay
    const badInspect: any = byName.get('inspect_match_replay')!.run({ match_id: 9999999999 });
    expect(badInspect.error).toBe('match_not_in_dossier');
    const okInspect: any = byName.get('inspect_match_replay')!.run({ match_id: 9100000801, sections: ['deaths', 'items'] });
    expect(okInspect.data_depth).toBe('replay');
    expect(okInspect.sections.deaths.deaths_total).toBe(2);
    expect(okInspect.sections.items.items_held_order.some((it: any) => it.item === 'black_king_bar')).toBe(true);

    // 2. hero_playbook_reference returns STRATZ items/timing + Wiki/KB mechanics with background_only: true
    const heroRef: any = byName.get('hero_playbook_reference')!.run({ hero: 'primal_beast', pos: 3 });
    expect(heroRef.background_only).toBe(true);
    expect(heroRef.hero).toBe('primal_beast');
    expect(heroRef.mechanics).toBeTruthy();
    expect(heroRef.kb_verified_facts).toBeTruthy();

    // 3. mechanics_lookup returns compiled KB rules & supports Wiki queries
    const kbRuleRes: any = byName.get('mechanics_lookup')!.run({ source: 'kb', mode: 'rule', query: 'buyback' });
    expect(kbRuleRes.background_only).toBe(true);
    expect(kbRuleRes.mechanics_source).toBe('kb');
    expect(kbRuleRes.error).toBeUndefined();

    const wikiRes: any = byName.get('mechanics_lookup')!.run({ source: 'wiki', mode: 'search', query: '黑皇杖' });
    expect(wikiRes.background_only).toBe(true);
    expect(wikiRes.mechanics_source).toBe('wiki');
  });

  it('runs AI-native tool-calling diagnosis loop with protocol-compliant repair, dual-pool verification, clock check & ADR-003 PII stripping', async () => {
    const trace = makeMinimalTrace(9100000501, 'primal_beast', {
      durationSec: 2400,
      deaths: [[420, 0, 2], [1920, 0, 2]],
      blinkAt: 1380,
      bkbAt: 1860,
    });
    const rows = [
      makeRecentRow(0, { match_id: 9100000501, won: false, kda: [4, 10, 12], gpm: 420, hero: { id: 137, en: 'Primal Beast', zh: '獸', slug: 'primal_beast', icon: null } }),
      makeRecentRow(1, { match_id: 9100000502, won: false, kda: [3, 9, 10], gpm: 430, hero: { id: 137, en: 'Primal Beast', zh: '獸', slug: 'primal_beast', icon: null } }),
      makeRecentRow(2, { match_id: 9100000503, won: true, kda: [12, 2, 18], gpm: 620, hero: { id: 29, en: 'Tidehunter', zh: '潮汐猎人', slug: 'tidehunter', icon: null } }),
    ];
    const dossier = buildPlayerDossier(rows, { accountId: 86745912, scope: 'ranked', cachedTraceIds: new Set([9100000501]) });

    const seenMessages: any[] = [];
    const seenSteps: any[] = [];
    let callCount = 0;
    const complete = vi.fn(async ({ messages }: any) => {
      callCount += 1;
      seenMessages.push(messages);
      if (callCount === 1) {
        // Turn 1: model calls inspect_match_replay + hero_playbook_reference in parallel
        return {
          toolCalls: [
            { id: 'c1', name: 'inspect_match_replay', args: { match_id: 9100000501, sections: ['deaths', 'items'] } },
            { id: 'c2', name: 'hero_playbook_reference', args: { hero: 'primal_beast', pos: 3 } },
          ],
        };
      }
      if (callCount === 2) {
        // Turn 2: calls submit_player_review with a hallucinated match_id, fake clock 17:42 & vision claim -> triggers repair!
        return {
          toolCalls: [{
            id: 'c3',
            name: 'submit_player_review',
            args: {
              verdict: '你 17:42 在没视野野区被抓，88% 败局如此。',
              root_causes: [{
                title: '假根因',
                claim: '9999999999 场 17:42 阵亡 88%。',
                evidence: [{ refs: ['player:streak'], match_ids: [9999999999], fact: '9999999999 场 17:42' }],
                fix: { when: '中期', do: '补 BKB', why: '避免被控' },
              }],
              win_playbook: [{ stage: 'midgame_items', title: '提前出 BKB', when: '中期', do: '先做黑皇杖', why: '保团战输出' }],
              working_strengths: [],
              priority_matches: [{ match_id: 9999999999, hero: '獸', why: '假场次' }],
              blind_spots: ['无视野数据'],
            },
          }],
        };
      }
      // Turn 3 (repair): verify protocol sequence — previous assistant tool_calls MUST be followed by tool replies before user message!
      const prevAssistantIdx = messages.findIndex((m: any) => m.role === 'assistant' && m.tool_calls?.some((tc: any) => tc.id === 'c3'));
      expect(prevAssistantIdx).toBeGreaterThan(-1);
      expect(messages[prevAssistantIdx + 1]?.role).toBe('tool');
      expect(messages[prevAssistantIdx + 1]?.tool_call_id).toBe('c3');

      return {
        toolCalls: [{
          id: 'c4',
          name: 'submit_player_review',
          args: {
            verdict: '近 3 场天梯 1 胜 2 负，当前 2 连败核心瓶颈在獸中期跳刀与黑皇杖节点偏晚。',
            root_causes: [{
              title: '三号位關鍵装备成型偏晚拖慢中期节奏',
              claim: '比赛 9100000501 中獸直到 23:00 才拿到闪烁匕首、31:00 才拿到黑皇杖，导致中期缺乏先手与减益免疫窗口。',
              evidence: [{
                refs: ['match:9100000501:items'],
                match_ids: [9100000501],
                fact: '闪烁匕首 23:00 持有，黑皇杖 31:00 持有，7:00 与 32:00 阵亡',
              }],
              fix: {
                when: '10:00 后首件核心装还差 1000 金以内时',
                do: '优先清边路兵线与附近野区先刷出闪烁匕首和黑皇杖，再带队先手开团',
                why: '提前拿到关键装才能在中期强势期吃住第一轮控制打赢团战',
                items: ['blink', 'black_king_bar'],
              },
            }],
            win_playbook: [
              {
                stage: 'midgame_items',
                title: '把跳刀与黑皇杖作为第一优先级节奏节点',
                when: '10:00–25:00 之间关键装尚未成型时',
                do: '压缩无收益游走，优先收线补出闪烁匕首与黑皇杖后再主动开团',
                why: '黑皇杖提供减益免疫，能防止獸冲锋与踏期间被控制打断',
                items: ['blink', 'black_king_bar'],
              },
              {
                stage: 'closing_buyback',
                title: '30:00 后留足买活钱再接关键团',
                when: '比赛进入 30:00 且敌方核心装备成型后',
                do: '先预留买活金钱再出高地或打肉山团，避免 32:00 类似阵亡直接丢塔',
                why: '后期有买活容错才能稳住优势不翻盘',
              },
            ],
            working_strengths: [{
              title: '潮汐猎人胜局发育与参团效率稳健',
              detail: '潮汐猎人胜局取得 12/2/18 与 620 GPM，具备稳定的中期推进节奏。',
              evidence: [{ refs: ['player:heroes'], match_ids: [9100000503], fact: '潮汐猎人 1 胜 0 负，均 GPM 620' }],
            }],
            priority_matches: [{ match_id: 9100000501, hero: '獸', why: '跳刀 23:00、黑皇杖 31:00 偏晚，适合复盘中期发育与阵亡节点' }],
            blind_spots: ['录像不包含战争迷雾、视野或队内语音沟通。'],
          },
        }],
      };
    });

    const out: any = await runPlayerCoach({
      complete,
      dossier,
      replayEntries: [{ match_id: 9100000501, hero: 'primal_beast', trace, match: { match_id: 9100000501, game_mode: 22, lobby_type: 7 } }],
      mode: 'diagnosis',
      lang: 'zh',
      onStep: (s) => seenSteps.push(s),
    });

    expect(out.status).toBe('ok');
    expect(out.verification.repaired).toBe(true);
    expect(out.verification.dropped).toBe(0);
    expect(out.tool_calls).toBe(2);
    expect(out.review.schema).toBe(PLAYER_COACH_SCHEMA);
    expect(out.review.root_causes).toHaveLength(1);
    expect(out.review.win_playbook).toHaveLength(2);
    expect(out.review.win_playbook[0].items).toEqual(['blink', 'black_king_bar']);
    expect(seenSteps.some((s) => s.tool === 'inspect_match_replay')).toBe(true);
    expect(seenSteps.some((s) => s.tool === 'hero_playbook_reference')).toBe(true);
    // ADR-003: account_id must NEVER appear in LLM prompts!
    expect(JSON.stringify(seenMessages)).not.toContain('86745912');

    // Direct sanitize test: fabricated clock 17:42 and fake match_id/ref are dropped cleanly
    const bad = {
      verdict: '近 3 场 2 连败。',
      root_causes: [
        {
          title: '捏造时间点',
          claim: '你在 17:42 阵亡了 88%。',
          evidence: [{ refs: ['player:streak'], match_ids: [9100000501], fact: '17:42 阵亡' }],
          fix: { when: '中期', do: '补装备', why: '防被抓' },
        },
        {
          title: '真实连败',
          claim: '近 3 场 2 连败。',
          evidence: [{ refs: ['player:streak'], match_ids: [9100000501], fact: '当前 2 连败' }],
          fix: { when: '10:00 后', do: '优先收线刷出关键装', why: '避免装备落后硬打团', items: ['black_king_bar'] },
        },
      ],
      win_playbook: [
        { stage: 'midgame_items', title: '捏造金额', when: '中期', do: '刷 99999 金', why: '假数字' },
        { stage: 'midgame_items', title: '先做关键装', when: '10:00 后', do: '补出黑皇杖再开团', why: '保证先手不被秒', items: ['black_king_bar'] },
      ],
      working_strengths: [],
      priority_matches: [
        { match_id: 9999999999, hero: 'X', why: 'fake' },
        { match_id: 9100000501, hero: '獸', why: '真实败局' },
      ],
      blind_spots: ['存在 88% 假盲区', '无视野与语音数据'],
    };
    const badProbs = inspectPlayerDiagnosis(bad, dossier, 'zh');
    expect(badProbs.some((p) => p.kind === 'unsupported_clock')).toBe(true);
    const clean = sanitizePlayerDiagnosis(bad, dossier, 'zh');
    expect(clean.root_causes).toHaveLength(1);
    expect(clean.win_playbook).toHaveLength(1);
    expect(clean.priority_matches).toHaveLength(1);
    expect(clean.blind_spots).toEqual(['无视野与语音数据']);
  });

  it('enforces language check, strict ask verification, PRIOR_DIAGNOSIS_CONTEXT isolation, and rejects fabricated counts', async () => {
    const oneWinDossier = buildPlayerDossier(
      [makeRecentRow(0, { match_id: 9100000950, won: true, kda: [8, 2, 10], gpm: 620, xpm: 680 })],
      { scope: 'ranked' },
    );

    // 1. Follow-up ask strips vision/URL claims while keeping grounded text
    const askOut: any = await runPlayerCoach({
      complete: vi.fn(async () => ({
        text: '你近 1 场是 1 胜 0 负。对手在没视野的地方抓了你。查看 https://evil.example.com 详情。',
      })),
      dossier: oneWinDossier,
      mode: 'ask',
      lang: 'zh',
      question: '最近如何？',
    });
    expect(askOut.status).toBe('ok');
    expect(askOut.text).not.toContain('evil.example.com');
    expect(askOut.text).not.toContain('没视野');

    // 2. Fabricated counts & client-poisoned diagnosis numbers MUST fail verification
    const lieAsk: any = await runPlayerCoach({
      complete: vi.fn(async () => ({ text: 'You lost 29 of your last 30 games.' })),
      dossier: oneWinDossier,
      mode: 'ask',
      lang: 'en',
      question: 'How am I doing?',
    });
    expect(lieAsk.status).toBe('failed');
    expect(lieAsk.reason).toBe('unverified');

    const poisonedAsk: any = await runPlayerCoach({
      complete: vi.fn(async () => ({ text: '根据报告你的胜率是 88%。' })),
      dossier: oneWinDossier,
      mode: 'ask',
      lang: 'zh',
      question: '胜率多少？',
      diagnosis: { verdict: '假胜率 88%' },
    });
    expect(poisonedAsk.status).toBe('failed');
    expect(poisonedAsk.reason).toBe('unverified');

    // 3. Wrong language diagnosis MUST fail after repair
    const wrongLangOut: any = await runPlayerCoach({
      complete: vi.fn(async () => ({
        toolCalls: [{
          id: 'wl1',
          name: 'submit_player_review',
          args: {
            verdict: 'Your recent 1 ranked match is 1 win and 0 losses with strong farming efficiency.',
            root_causes: [{
              title: 'Small sample size only one game',
              claim: 'You won 1 ranked game with 620 GPM and 2 deaths so far.',
              evidence: [{ refs: ['player:overview'], match_ids: [9100000950], fact: '1 win 0 losses, 620 GPM' }],
              fix: { when: 'In lane', do: 'Keep securing creeps', why: 'Maintains item timings' },
            }],
            win_playbook: [{ stage: 'laning', title: 'Secure early CS', when: '0-10m', do: 'Focus on lane creeps', why: 'Hits timings' }],
            working_strengths: [],
            priority_matches: [{ match_id: 9100000950, hero: 'Phantom Assassin', why: 'Clean winning game' }],
            blind_spots: ['No fog of war or voice comms recorded.'],
          },
        }],
      })),
      dossier: oneWinDossier,
      mode: 'diagnosis',
      lang: 'zh',
    });
    expect(wrongLangOut.status).toBe('failed');
    expect(wrongLangOut.reason).toBe('wrong_language');
  });

  it('validates parsePlayerCoachBody inputs strictly', () => {
    expect(parsePlayerCoachBody({ scope: 'turbo' }).error).toBe('invalid_scope');
    expect(parsePlayerCoachBody({ scope: 'pve' }).error).toBe('invalid_scope');
    expect(parsePlayerCoachBody({ hero: 'axe_typo' }).error).toBe('invalid_hero');
    expect(parsePlayerCoachBody({ hero: '9999' }).error).toBe('invalid_hero');
    expect(parsePlayerCoachBody({ hero: 'axe' })).toMatchObject({ hero: 'axe' });
    expect(parsePlayerCoachBody({ hero: '44' })).toMatchObject({ hero: 44 });
    expect(parsePlayerCoachBody({ mode: 'ask', question: '' }).error).toBe('question_required');
    expect(parsePlayerCoachBody({ mode: 'diagnosis', scope: 'ranked', lang: 'zh' })).toMatchObject({
      scope: 'ranked',
      mode: 'diagnosis',
      lang: 'zh',
    });
  });

  it('streams trace diagnostic cards with LRU caching, loads full traces strictly on demand, and keeps multi-section replay output compact', async () => {
    const trace = makeMinimalTrace(9100000881, 'primal_beast', {
      durationSec: 2100,
      deaths: [[420, 0, 2], [1920, 0, 2]],
      blinkAt: 1380,
      bkbAt: 1860,
      withControls: true,
      withBuybacks: true,
    });
    const getTraceSpy = vi.fn(async (id: string | number) => (Number(id) === 9100000881 ? trace : null));
    const fullDetail = {
      match_id: 9100000881,
      duration: 2100,
      game_mode: 22,
      lobby_type: 7,
      radiant_win: false,
      players: [
        {
          hero_id: 137,
          player_slot: 0,
          rank_tier: 54,
          lane_role: 3,
          is_roaming: false,
          gold_per_min: 480,
          xp_per_min: 540,
          last_hits: 180,
          ancient_kills: 7,
          lane_efficiency_pct: 64,
          gold_t: Array.from({ length: 36 }, (_, m) => m * 480),
          lh_t: Array.from({ length: 36 }, (_, m) => m * 5),
          xp_t: Array.from({ length: 36 }, (_, m) => m * 540),
          account_id: 86745912,
          personaname: 'should_not_be_cached',
        },
      ],
    };
    const service = createAgentService({
      traces: {
        get: getTraceSpy,
      },
      getMatchDetail: vi.fn(async () => fullDetail),
      complete: vi.fn(),
    });
    const recent = {
      account_id: 86745912,
      source: 'opendota',
      matches: [
        makeRecentRow(0, {
          match_id: 9100000881,
          won: false,
          hero: { id: 137, en: 'Primal Beast', zh: '獸', slug: 'primal_beast', icon: null },
        }),
      ],
    };

    // 1st bundle call extracts ~3 KB diagnostic card and drops raw trace (`replayEntries` stays empty!)
    const b1: any = await service.playerDossierBundle(recent, { accountId: 86745912, scope: 'ranked' });
    expect(b1.replayEntries).toEqual([]);
    expect(b1.dossier.overview.replays_parsed).toBe(1);
    expect(b1.replayMetaById.has(9100000881)).toBe(true);
    expect(getTraceSpy).toHaveBeenCalledTimes(1);

    // 2nd bundle call reuses non-PII diagnostic card cache (0 additional `traces.get` reads!)
    const b2: any = await service.playerDossierBundle(recent, { accountId: 86745912, scope: 'ranked' });
    expect(b2.dossier.overview.replays_parsed).toBe(1);
    expect(getTraceSpy).toHaveBeenCalledTimes(1);

    // On-demand `inspect_match_replay` loads ONLY the requested trace and projects all 7 sections compactly (<16 KB)
    const tools = createPlayerCoachTools({
      dossier: b1.dossier,
      replayMetaById: b1.replayMetaById,
      loadTrace: b1.loadTrace,
      lang: 'zh',
      mode: 'diagnosis',
    });
    const inspectTool = tools.find((t: any) => t.name === 'inspect_match_replay')!;
    const out: any = await inspectTool.run({
      match_id: 9100000881,
      sections: ['summary', 'lane', 'items', 'deaths', 'fights', 'decisions', 'macro'],
    });
    expect(getTraceSpy).toHaveBeenCalledTimes(2);
    expect(out.data_depth).toBe('replay');
    expect(out.sections.deaths.deaths_total).toBe(2);
    // Preserves laneReport/benchmark OpenDota inputs (`lane_efficiency_pct`, `ancient_kills`, `gold_t`, `lh_t`)
    // while keeping PII (`account_id`, `personaname`) stripped from cached `replayMetaById`!
    expect(out.sections.lane.ancient_kills).toBe(7);
    expect(out.sections.lane.lane_efficiency_pct).toBe(64);
    expect(JSON.stringify(b1.replayMetaById.get(9100000881))).not.toContain('should_not_be_cached');
    expect(JSON.stringify(b1.replayMetaById.get(9100000881))).not.toContain('86745912');
    expect(JSON.stringify(out).length).toBeLessThan(16_000);
  });

  it('overrides DeepSeek thinking per call in openAiCompatible, passes thinking:disabled + repairableTools in runPlayerCoach, and finalizes after step budget', async () => {
    const seenBodies: any[] = [];
    const mockClient = {
      chat: {
        completions: {
          create: vi.fn(async (body: any) => {
            seenBodies.push(body);
            return { choices: [{ message: { content: 'ok', tool_calls: [] } }] };
          }),
        },
      },
    };
    const completeFn = openAiCompatible({
      client: mockClient,
      model: 'deepseek-flash',
      extraBody: { thinking: { type: 'enabled' } },
    });
    // Offline Deep Review call without per-call extraBody keeps thinking enabled
    await completeFn({ system: 's', messages: [{ role: 'user', content: 'u' }], tools: [] });
    expect(seenBodies[0].thinking).toEqual({ type: 'enabled' });
    // Interactive playerCoach call overrides thinking to disabled
    await completeFn({
      system: 's',
      messages: [{ role: 'user', content: 'u' }],
      tools: [],
      extraBody: PLAYER_COACH_EXTRA_BODY,
    });
    expect(seenBodies[1].thinking).toEqual({ type: 'disabled' });

    // OpenAI Responses API per-call reasoningEffort override (used when firstAsked is active)
    const seenResponsesBodies: any[] = [];
    const mockOpenAiClient = {
      responses: {
        create: vi.fn(async (body: any) => {
          seenResponsesBodies.push(body);
          return { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] };
        }),
      },
    };
    const respFn = openAiResponses({ client: mockOpenAiClient, model: 'gpt-6.2-sol', effort: 'high' });
    await respFn({ system: 's', messages: [{ role: 'user', content: 'u' }], tools: [] });
    expect(seenResponsesBodies[0].reasoning).toEqual({ effort: 'high' });
    await respFn({
      system: 's',
      messages: [{ role: 'user', content: 'u' }],
      tools: [],
      reasoningEffort: PLAYER_COACH_REASONING_EFFORT,
    });
    expect(seenResponsesBodies[1].reasoning).toEqual({ effort: 'low' });

    const dossier = buildPlayerDossier(
      [makeRecentRow(0, { match_id: 9100000882, won: false, kda: [4, 9, 8], gpm: 450 })],
      { scope: 'ranked' },
    );
    const seenCallOpts: any[] = [];
    let turn = 0;
    const complete = vi.fn(async (opts: any) => {
      turn += 1;
      seenCallOpts.push(opts);
      // Turns 1..8: model keeps calling hero_playbook_reference (exhausts DIAGNOSIS_MAX_STEPS=8 without submitting)
      if (turn <= 8) {
        return {
          toolCalls: [{ id: `hp_${turn}`, name: 'hero_playbook_reference', args: { hero: 'phantom_assassin', pos: (turn % 5) + 1 } }],
        };
      }
      // Turn 9 (finalize turn): submits a diagnosis with one bad evidence fact -> triggers repair with `where` path!
      if (turn === 9) {
        return {
          toolCalls: [{
            id: 'fin_1',
            name: 'submit_player_review',
            args: {
              verdict: '近 1 场天梯败局 GPM 450，需优先补齐关键装。',
              root_causes: [{
                title: '中期节奏偏慢',
                claim: '近 1 场 GPM 450。',
                evidence: [{ refs: ['player:overview'], match_ids: [9100000882], fact: '本局白丢 7777 金' }],
                fix: { when: '10:00 后', do: '先刷黑皇杖再打团', why: '保证团战存活' },
              }],
              win_playbook: [{ stage: 'midgame_items', title: '优先做黑皇杖', when: '10:00 后', do: '先出黑皇杖再接团', why: '防控制链' }],
              working_strengths: [],
              priority_matches: [{ match_id: 9100000882, hero: '幻影刺客', why: '补齐 1 Hz 录像' }],
              blind_spots: ['尚无已解析录像，无视野与语音数据。'],
            },
          }],
        };
      }
      // Turn 10 (repair turn): check that `where` path was provided in the repair prompt!
      const lastUser = opts.messages[opts.messages.length - 1]?.content ?? '';
      expect(lastUser).toContain('[root_causes[0].evidence[0].fact]');
      return {
        toolCalls: [{
          id: 'rep_1',
          name: 'submit_player_review',
          args: {
            verdict: '近 1 场天梯败局 GPM 450，需优先补齐关键装。',
            root_causes: [{
              title: '中期节奏偏慢',
              claim: '近 1 场 GPM 450。',
              evidence: [{ refs: ['player:overview'], match_ids: [9100000882], fact: '近 1 场均 GPM 450' }],
              fix: { when: '10:00 后', do: '先刷黑皇杖再打团', why: '保证团战存活' },
            }],
            win_playbook: [{ stage: 'midgame_items', title: '优先做黑皇杖', when: '10:00 后', do: '先出黑皇杖再接团', why: '防控制链' }],
            working_strengths: [],
            priority_matches: [{ match_id: 9100000882, hero: '幻影刺客', why: '补齐 1 Hz 录像' }],
            blind_spots: ['尚无已解析录像，无视野与语音数据。'],
          },
        }],
      };
    });

    const out: any = await runPlayerCoach({ complete, dossier, mode: 'diagnosis', lang: 'zh' });
    expect(out.status).toBe('ok');
    expect(out.verification.repaired).toBe(true);
    expect(seenCallOpts.every((o) => o.extraBody?.thinking?.type === 'disabled')).toBe(true);
    expect(seenCallOpts.every((o) => o.reasoningEffort === 'low')).toBe(true);
    expect(seenCallOpts[8].repairableTools).toEqual(['submit_player_review']);
    expect(seenCallOpts[9].repairableTools).toEqual(['submit_player_review']);
  });

  it('prevents false cascade drops on prospective when/do cues & multi-sentence why while keeping past sight claims and evidence[].fact 100% strict', () => {
    const dossier = buildPlayerDossier(
      [makeRecentRow(0, { match_id: 9100000890, won: false, kda: [4, 9, 8], gpm: 450 })],
      { scope: 'ranked' },
    );

    // 1. Prospective when/do cues (`血量低于 45%`, `差 1500 金`, forward ward/vision coaching) pass cleanly
    //    AND hero_playbook_reference populates `kb_verified_facts.map_clocks` so STRATZ clocks pass.
    const tools = createPlayerCoachTools({ dossier, lang: 'zh', mode: 'diagnosis' });
    const heroRef: any = tools.find((t: any) => t.name === 'hero_playbook_reference')!.run({ hero: 'primal_beast', pos: 3 });
    expect(Array.isArray(heroRef.kb_verified_facts?.map_clocks)).toBe(true);

    const prospectiveReview = {
      verdict: '近 1 场 GPM 450，中期需要补齐防御装再接团。',
      root_causes: [{
        title: '中期无防御装强开团',
        claim: '近 1 场均 GPM 450，缺乏关键装支撑正面。',
        evidence: [{ refs: ['player:overview'], match_ids: [9100000890], fact: '近 1 场均 GPM 450' }],
        fix: {
          when: '血量低于 45% 或距离黑皇杖还差 1500 金时',
          do: '先在肉山坑外高台布假眼建立视野，补齐装备再接团',
          why: '留住经济补出黑皇杖能显著提高团战容错。另外某局莫名亏了 8765 金。',
          items: ['black_king_bar'],
        },
      }],
      win_playbook: [{
        stage: 'teamfight',
        title: '控视野与装备齐备后再接肉山团',
        when: '血量低于 50% 或买活差 2000 金时',
        do: '先在河道高台布假眼占住视野，等黑皇杖成型后再先手',
        why: '避免装备未成型前连续阵亡。',
        items: ['black_king_bar'],
      }],
      working_strengths: [],
      priority_matches: [{ match_id: 9100000890, hero: '幻影刺客', why: '补齐 1 Hz 录像' }],
      blind_spots: ['录像不包含战争迷雾与视野信息。'],
    };

    const probs = inspectPlayerDiagnosis(prospectiveReview, dossier, 'zh', [heroRef]);
    // Only the stray unverified number `8765` in `fix.why` should be flagged — with exact `where` path!
    expect(probs).toHaveLength(1);
    expect(probs[0]).toMatchObject({ kind: 'unsupported_number', where: 'root_causes[0].fix.why', text: '8765' });

    // Sanitizer strips ONLY the unverified second sentence in `fix.why`, keeping the verified root_cause intact!
    const clean = sanitizePlayerDiagnosis(prospectiveReview, dossier, 'zh', [heroRef]);
    expect(clean.root_causes).toHaveLength(1);
    expect(clean.root_causes[0].fix.why).toContain('黑皇杖');
    expect(clean.root_causes[0].fix.why).not.toContain('8765');
    expect(clean.win_playbook).toHaveLength(1);
    expect(clean.blind_spots).toEqual(['录像不包含战争迷雾与视野信息。']);

    // 2. Strict guards MUST remain enforced:
    //    - Past fog-of-war claim inside `when`/`do` is STILL flagged
    //    - Fabricated large number `1350` (engine ruler) or `99999` inside `do` is STILL flagged
    //    - Past factual claim (`你近 7 场 88% 败局`) inside `when` is STILL flagged
    //    - `evidence[].fact` NEVER admits `1500` or `45%`
    const strictBad = {
      verdict: '近 1 场 GPM 450。',
      root_causes: [{
        title: '违规用例',
        claim: '近 1 场 GPM 450。',
        evidence: [{ refs: ['player:overview'], match_ids: [9100000890], fact: '本局差 1500 金且胜率 45%' }],
        fix: {
          when: '你这局当时没视野被对面抓，你近 7 场 88% 败局如此',
          do: '站位保持 1350 距离并刷 99999 金',
          why: '测试严格兜底',
        },
      }],
      win_playbook: [{ stage: 'teamfight', title: '测试', when: '10:00 后', do: '先做黑皇杖', why: '提高生存' }],
      working_strengths: [],
      priority_matches: [],
      blind_spots: [],
    };
    const strictProbs = inspectPlayerDiagnosis(strictBad, dossier, 'zh', []);
    expect(strictProbs.some((p: any) => p.where === 'root_causes[0].evidence[0].fact' && p.kind === 'unsupported_number' && p.text === '1500')).toBe(true);
    expect(strictProbs.some((p: any) => p.where === 'root_causes[0].evidence[0].fact' && p.kind === 'unsupported_pct' && p.text === '45%')).toBe(true);
    expect(strictProbs.some((p: any) => p.where === 'root_causes[0].fix.when' && p.kind === 'sight')).toBe(true);
    expect(strictProbs.some((p: any) => p.where === 'root_causes[0].fix.when' && p.kind === 'unsupported_pct' && p.text === '88%')).toBe(true);
    expect(strictProbs.some((p: any) => p.where === 'root_causes[0].fix.do' && p.kind === 'unsupported_number' && p.text === '1350')).toBe(true);
    expect(strictProbs.some((p: any) => p.where === 'root_causes[0].fix.do' && p.kind === 'unsupported_number' && p.text === '99999')).toBe(true);
    const strictClean = sanitizePlayerDiagnosis(strictBad, dossier, 'zh', []);
    expect(strictClean.root_causes).toHaveLength(0);

    // 3. Affirmative-cue requirement (Codex P1 regression): historical or non-resource stats inside `when`/`do`
    //    MUST still be rejected even when they don't contain "you lost" (e.g. "The fight participation rate was 93%.",
    //    "Fight participation rate: 93%.", "Dealt 2000 hero damage.", "17 deaths in lane.").
    const ungroundedStatInWhenDo = {
      verdict: 'Recent match had 450 GPM.',
      root_causes: [{
        title: 'Low farm tempo',
        claim: 'Recent match averaged 450 GPM.',
        evidence: [{ refs: ['player:overview'], match_ids: [9100000890], fact: '450 GPM' }],
        fix: {
          when: 'The fight participation rate was 93%.',
          do: 'Dealt 2000 hero damage with 17 deaths in lane.',
          why: 'Stay focused on core timings.',
        },
      }],
      win_playbook: [{
        stage: 'teamfight',
        title: 'Check stats',
        when: 'Fight participation rate: 93%.',
        do: 'Keep farming.',
        why: 'Avoid bad fights.',
      }],
      working_strengths: [],
      priority_matches: [],
      blind_spots: [],
    };
    const statProbs = inspectPlayerDiagnosis(ungroundedStatInWhenDo, dossier, 'en', []);
    expect(statProbs.some((p: any) => p.where === 'root_causes[0].fix.when' && p.kind === 'unsupported_pct' && p.text === '93%')).toBe(true);
    expect(statProbs.some((p: any) => p.where === 'win_playbook[0].when' && p.kind === 'unsupported_pct' && p.text === '93%')).toBe(true);
    expect(statProbs.some((p: any) => p.where === 'root_causes[0].fix.do' && p.kind === 'unsupported_number' && p.text === '2000')).toBe(true);
    expect(statProbs.some((p: any) => p.where === 'root_causes[0].fix.do' && p.kind === 'unsupported_count')).toBe(true);
    const statClean = sanitizePlayerDiagnosis(ungroundedStatInWhenDo, dossier, 'en', []);
    expect(statClean.root_causes).toHaveLength(0);
    expect(statClean.win_playbook).toHaveLength(0);

    // 4. Language check regression: Chinese review whose short `evidence[].fact` mentions English Dota 2
    //    hero/item names (e.g. `Primal Beast`, `Black King Bar`, `Blink Dagger`) MUST NOT be killed as
    //    `wrong_language`, while an English prose paragraph in `claim` or an all-English review IS still caught.
    const zhWithEnglishItemFact = {
      verdict: '近 1 场 GPM 450，核心装备成型偏晚拖慢了中期节奏。',
      root_causes: [{
        title: '核心装备节点偏晚',
        claim: '三号位关键防装出得太晚，中期进场容错不足。',
        evidence: [{
          refs: ['player:overview'],
          match_ids: [9100000890],
          fact: 'Primal Beast Blink Dagger / Black King Bar GPM 450',
        }],
        fix: { when: '10:00 后', do: '优先收线补齐黑皇杖再接正面团', why: '保证先手稳定开出大招' },
      }],
      win_playbook: [{ stage: 'midgame_items', title: '先出黑皇杖', when: '10:00 后', do: '先做黑皇杖再打团', why: '吃住第一波控制链' }],
      working_strengths: [],
      priority_matches: [{ match_id: 9100000890, hero: '幻影刺客', why: 'Blink Dagger / BKB timing check' }],
      blind_spots: ['录像不包含战争迷雾。'],
    };
    expect(checkDiagnosisLanguage(zhWithEnglishItemFact, 'zh')).toBeNull();
    const zhWithEnglishParagraph = {
      ...zhWithEnglishItemFact,
      root_causes: [{
        ...zhWithEnglishItemFact.root_causes[0],
        claim: 'You repeatedly died without buyback after minute thirty and lost every decisive Roshan fight across the entire series.',
      }],
    };
    expect(checkDiagnosisLanguage(zhWithEnglishParagraph, 'zh')).toBe('expected_zh_language');
  });
});

describe('HTTP routes: GET /api/agent/players/:id/dossier & POST /api/agent/players/:id/coach (ADR-003 stateless)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'player-coach-http-'));
  let server: any;
  let baseUrl = '';
  const completeSpy = vi.fn(async () => ({
    toolCalls: [{
      id: 'sub1',
      name: 'submit_player_review',
      args: {
        verdict: '近 2 场天梯 2 连败，需要通过补齐录像排查前中期发育与出装节点。',
        root_causes: [{
          title: '中期节奏受阻且缺少已解析录像',
          claim: '近 2 场天梯均告落败，场均 GPM 480。',
          evidence: [{ refs: ['player:streak', 'player:overview'], match_ids: [9100000501], fact: '当前 2 连败，均 GPM 480' }],
          fix: { when: '10:00 后', do: '优先收线刷出第一件核心防御装再接正面团', why: '避免无关键装硬拼被击杀', items: ['black_king_bar'] },
        }],
        win_playbook: [
          { stage: 'midgame_items', title: '先出关键防御装再打正面团', when: '10:00–25:00', do: '补出黑皇杖后再主动接团', why: '保障团战持续输出', items: ['black_king_bar'] },
          { stage: 'closing_buyback', title: '赢团第一时间转推建筑', when: '击杀敌方核心后', do: '立即推塔或控肉山', why: '避免把局拖入后期翻车' },
        ],
        working_strengths: [],
        priority_matches: [{ match_id: 9100000501, hero: '幻影刺客', why: '连败代表局，建议点开解析 1 Hz 录像' }],
        blind_spots: ['尚无已解析 1 Hz 录像，无视野与语音数据。'],
      },
    }],
  }));

  const recentByAccount: Record<number, any> = {
    86745912: {
      account_id: 86745912,
      source: 'opendota',
      matches: [
        makeRecentRow(0, { match_id: 9100000501, won: false }),
        makeRecentRow(1, { match_id: 9100000502, won: false }),
        makeRecentRow(2, { match_id: 9100000503, won: true, game_mode: 23, lobby_type: 0, match_type: 'turbo', ranked: false, is_turbo: true, is_standard_pvp: false }),
      ],
    },
    77777777: {
      account_id: 77777777,
      source: 'opendota',
      matches: [
        makeRecentRow(0, { match_id: 9100000601, won: true, game_mode: 23, lobby_type: 0, match_type: 'turbo', ranked: false, is_turbo: true, is_standard_pvp: false }),
        makeRecentRow(1, { match_id: 9100000602, won: true, game_mode: 22, lobby_type: 4, match_type: 'pve', ranked: false, is_pve: true, is_standard_pvp: false }),
      ],
    },
  };

  beforeAll(async () => {
    const service = createAgentService({
      traces: createFileTraceStore(dir),
      reviewDir: dir,
      complete: completeSpy,
    });
    const app = express();
    app.use(express.json());
    app.use(createAgentRouter({
      service,
      resolveClientIp: () => '127.0.0.1',
      guard: () => ({ ok: true }),
      recent: { get: async (id: number) => recentByAccount[id] ?? { account_id: id, matches: [], source: 'opendota' } },
      byok: () => ({ complete: completeSpy }),
    }));
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves deterministic GET /dossier v2, rejects invalid scopes with 400, rejects all-Turbo/PVE with 422 without calling LLM, streams SSE diagnosis, and writes ZERO files to disk (ADR-003)', async () => {
    const badScope = await fetch(`${baseUrl}/api/agent/players/86745912/dossier?scope=turbo`);
    expect(badScope.status).toBe(400);
    expect((await badScope.json()).code).toBe('invalid_scope');

    const dosRes = await fetch(`${baseUrl}/api/agent/players/86745912/dossier?scope=ranked`);
    expect(dosRes.status).toBe(200);
    expect(dosRes.headers.get('cache-control')).toBe('no-store');
    const dos = await dosRes.json();
    expect(dos.schema).toBe(PLAYER_DOSSIER_SCHEMA);
    expect(dos.overview.analyzed_games).toBe(2);
    expect(dos.overview.excluded_non_standard.turbo).toBe(1);
    expect(dos.sessions).toBeUndefined();
    expect(completeSpy).not.toHaveBeenCalled();

    const noStdRes = await fetch(`${baseUrl}/api/agent/players/77777777/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'standard', lang: 'zh', mode: 'diagnosis' }),
    });
    expect(noStdRes.status).toBe(422);
    expect((await noStdRes.json()).code).toBe('no_standard_matches');
    expect(completeSpy).not.toHaveBeenCalled();

    const coachRes = await fetch(`${baseUrl}/api/agent/players/86745912/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'ranked', lang: 'zh', mode: 'diagnosis' }),
    });
    expect(coachRes.status).toBe(200);
    const sseText = await coachRes.text();
    const frames = sseText
      .split('\n\n')
      .filter((f) => f.startsWith('data: '))
      .map((f) => JSON.parse(f.slice(6)));
    expect(frames.some((f) => f.step?.tool === 'player_dossier')).toBe(true);
    const ready = frames.find((f) => f.status === 'ready');
    expect(ready?.review?.schema).toBe(PLAYER_COACH_SCHEMA);
    expect(ready?.review?.win_playbook?.length).toBeGreaterThanOrEqual(2);
    expect(frames[frames.length - 1]).toEqual({ done: true });

    const badByok = await fetch(`${baseUrl}/api/agent/players/86745912/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeepSeek-Api-Key': 'not-a-valid-key' },
      body: JSON.stringify({ scope: 'ranked', lang: 'zh', mode: 'diagnosis' }),
    });
    expect(badByok.status).toBe(400);
    expect((await badByok.json()).code).toBe('byok_invalid_key');

    const fakeByokKey = `sk-${'0'.repeat(24)}`;
    const okByok = await fetch(`${baseUrl}/api/agent/players/86745912/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeepSeek-Api-Key': fakeByokKey },
      body: JSON.stringify({ scope: 'ranked', lang: 'zh', mode: 'diagnosis' }),
    });
    expect(okByok.status).toBe(200);
    const byokSse = await okByok.text();
    expect(byokSse).toContain('"byok":true');
    expect(byokSse).toContain('"status":"ready"');

    // ADR-003 zero server-side account PII persistence
    expect(readdirSync(dir)).toEqual([]);
  });
});
