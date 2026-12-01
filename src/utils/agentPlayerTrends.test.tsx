// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import {
  PLAYER_TRENDS_SCHEMA,
  TRENDS_MIN_GAMES,
  summarizePlayerTrends,
  trendsPromptContext,
} from '../../lib/agent/playerTrends.js';
import { createAgentService } from '../../lib/agent/service.js';
import { runDeepReview } from '../../lib/agent/deepReview.js';
import { CoachPlayerPage } from '../coach/CoachApp';
import { MyCockpit } from '../coach/MyCockpit';
import { bindAccount } from '../user/userStore';

const ui = vi.hoisted(() => ({ lang: 'en' }));
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: ui.lang, setLang: () => {} }) }));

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

function buildTrendMatchTrace(matchId: number, opts: {
  hasBkb?: boolean;
  bkbAt?: number;
  tookTowerAfterFight?: boolean;
  wardLifespan?: number;
  lateDeathWithoutBb?: boolean;
  lhAt10?: number;
  earlyDeaths?: number;
  support?: boolean;
  fullTeam?: boolean;
} = {}) {
  const {
    hasBkb = true,
    bkbAt = 1200,
    tookTowerAfterFight = true,
    wardLifespan = 180,
    lateDeathWithoutBb = false,
    lhAt10 = 50,
    earlyDeaths = 0,
    support = false,
    fullTeam = false,
  } = opts;
  const b = createTraceBuilder();
  // Sample 0..1860 (31:00) in 1s steps around key windows + whole timeline.
  for (let t = 0; t <= 1860; t += 1) {
    // Axe (Radiant, slot 0) lanes top (-5000, 4000) before 600s, moves mid (0, 0) after 600s.
    // When fullTeam + support=true, Lion takes the top offlane core CS (55 LH) while Axe is Pos 4 support (8-10 LH) in the same contested top lane!
    const axePos = t < 600 ? { x: -5000, y: 4000 } : { x: 0, y: 0 };
    const items = [];
    if (t >= 720) items.push({ name: 'item_blink', slot: 0, cooldown: 0 });
    if (hasBkb && t >= bkbAt) items.push({ name: 'item_black_king_bar', slot: 1, cooldown: 0 });
    b.addState(heroState(t, 'axe', 2, 0, {
      ...axePos,
      life_state: lateDeathWithoutBb && t >= 1820 && t <= 1850 ? 2 : 0,
      items,
    }));
    b.addState(heroState(t, 'lion', 2, 1, { x: t < 600 ? -4800 : 200, y: t < 600 ? 3800 : 0 }));
    if (fullTeam) {
      b.addState(heroState(t, 'juggernaut', 2, 2, { x: t < 600 ? 4200 : 300, y: t < 600 ? -4800 : 0 }));
      b.addState(heroState(t, 'invoker', 2, 3, { x: t < 600 ? -300 : 350, y: t < 600 ? -300 : 0 }));
      b.addState(heroState(t, 'earthshaker', 2, 4, { x: t < 600 ? 4100 : 400, y: t < 600 ? -4900 : 0 }));
    }
    b.addState(heroState(t, 'lina', 3, 5, { x: t < 600 ? -4600 : 100, y: t < 600 ? 4100 : 0, life_state: t >= 905 && t <= 935 ? 2 : 0 }));
    b.addState(heroState(t, 'zuus', 3, 6, { x: 120, y: 0, life_state: t >= 907 && t <= 937 ? 2 : 0 }));
    b.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 140, y: 0, life_state: t >= 909 && t <= 939 ? 2 : 0 }));
  }

  // Lane creep kills before 10:00 (when fullTeam=true, populate all 5 Radiant teammates so roleFromReplay assigns Pos 1-5 deterministically!).
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 590, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_team: 3, last_hits: lhAt10 }, 1);
  if (fullTeam) {
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 591, attacker: 'npc_dota_hero_juggernaut', attacker_hero: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_team: 3, last_hits: 75 }, 11);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 592, attacker: 'npc_dota_hero_invoker', attacker_hero: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_team: 3, last_hits: 70 }, 12);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 593, attacker: 'npc_dota_hero_lion', attacker_hero: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_team: 3, last_hits: support ? 55 : 10 }, 13);
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 594, attacker: 'npc_dota_hero_earthshaker', attacker_hero: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_team: 3, last_hits: 12 }, 14);
  }
  for (let d = 0; d < earlyDeaths; d += 1) {
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 180 + d * 100, attacker: 'npc_dota_hero_lina', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true }, 20 + d);
  }
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 700, target: 'npc_dota_hero_axe', target_hero: true, gold_reason: 13, value: 600 }, 2);
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 1810, target: 'npc_dota_hero_axe', target_hero: true, gold_reason: 14, value: 400 }, 3);

  // Fight at 900..909 won 3-0 by Radiant with Axe participating.
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 400 }, 4);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 5);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 6);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 7);

  if (tookTowerAfterFight) {
    b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 950, attacker_team: 2, target: 'npc_dota_badguys_tower1_mid' }, 8);
  }

  // Player-placed observer ward at 700s lasting `wardLifespan` seconds.
  b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 700, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'item_ward_observer' }, 9);
  b.addWard({ entity_id: `obs-${matchId}`, event: 'created', t: 700, team: 2, kind: 'observer', x: 100, y: 100 });
  b.addWard({ entity_id: `obs-${matchId}`, event: 'deleted', t: 700 + wardLifespan });

  // Optional 30:00+ death without buyback.
  if (lateDeathWithoutBb) {
    b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 1820, attacker: 'npc_dota_hero_lina', attacker_hero: true, target: 'npc_dota_hero_axe', target_hero: true }, 10);
  }

  return b.finish({ match_id: matchId });
}

afterEach(() => {
  ui.lang = 'en';
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('PR-12: summarizePlayerTrends pure aggregation & Unknown-is-not-false invariants', () => {
  it('aggregates 3 parsed matches across all 6 domains with exact sample sizes', () => {
    const entries = [
      { match_id: 9001, hero: 'axe', trace: buildTrendMatchTrace(9001, { hasBkb: true, bkbAt: 1200, tookTowerAfterFight: true, wardLifespan: 240, lateDeathWithoutBb: true }) },
      { match_id: 9002, hero: 'axe', trace: buildTrendMatchTrace(9002, { hasBkb: true, bkbAt: 1500, tookTowerAfterFight: false, wardLifespan: 60, lateDeathWithoutBb: false }) },
      { match_id: 9003, hero: 'axe', trace: buildTrendMatchTrace(9003, { hasBkb: false, tookTowerAfterFight: true, wardLifespan: 180, lateDeathWithoutBb: true }) },
    ];
    const tr: any = summarizePlayerTrends(entries);
    expect(tr.schema).toBe(PLAYER_TRENDS_SCHEMA);
    expect(tr.games_parsed).toBe(3);
    expect(tr.enough_sample).toBe(true);
    expect(tr.laning.avg_last_hits_at_10).toEqual({ value: 50, sample_games: 3 });
    expect(tr.laning.avg_deaths_before_10).toEqual({ value: 0, sample_games: 3 });
    expect(tr.farm_tempo.avg_idle_10_to_20_s?.sample_games).toBe(3);
    expect(tr.farm_tempo.avg_idle_10_to_20_s?.value).toBeGreaterThan(0);
    expect(tr.farm_tempo.avg_lane_gold_share_after_10).toEqual({ value: 0.6, sample_games: 3 });
    expect(tr.fights_and_objectives.fight_participation_rate).toEqual({ value: 1, sample_fights: 3, sample_games: 3 });
    expect(tr.fights_and_objectives.post_won_fight_objective_rate).toEqual({ value: 0.67, sample_fights: 3, sample_games: 3 });
    expect(tr.wards).toEqual({ median_observer_lifespan_s: 180, short_lived_under_90s_share: 0.33, sample_observers: 3, sample_games: 3 });
    expect(tr.key_items.black_king_bar).toEqual({ held_games: 2, sample_games: 3, hold_rate: 0.67, median_first_held_min: 22.5 });
    expect(tr.key_items.blink).toEqual({ held_games: 3, sample_games: 3, hold_rate: 1, median_first_held_min: 12 });
    expect(tr.buyback_discipline.late_deaths_without_buyback_per_late_game).toEqual({ value: 0.67, total: 2, sample_games: 3 });

    const ctx = trendsPromptContext(tr);
    expect(ctx).not.toBeNull();
    expect((ctx as any).account_id).toBeUndefined();
    expect(ctx?.games_parsed).toBe(TRENDS_MIN_GAMES);
  });

  it('keeps metrics null and records gaps when source arrays are blanked (Unknown is not false)', () => {
    const raw: any = buildTrendMatchTrace(9010);
    const blanked = {
      ...raw,
      deaths: undefined,
      gold: undefined,
      creep_kills: undefined,
      buildings: undefined,
      wards: undefined,
      buybacks: undefined,
      items: undefined,
    };
    const tr: any = summarizePlayerTrends([{ match_id: 9010, hero: 'axe', trace: blanked }]);
    expect(tr.games_parsed).toBe(1);
    expect(tr.enough_sample).toBe(false);
    expect(tr.laning.avg_last_hits_at_10).toBeNull();
    expect(tr.laning.avg_deaths_before_10).toBeNull();
    expect(tr.farm_tempo.avg_lane_gold_share_after_10).toBeNull();
    expect(tr.fights_and_objectives.fight_participation_rate).toBeNull();
    expect(tr.fights_and_objectives.post_won_fight_objective_rate).toBeNull();
    expect(tr.wards).toBeNull();
    expect(tr.key_items.black_king_bar).toBeNull();
    expect(tr.buyback_discipline.late_deaths_without_buyback_per_late_game).toBeNull();
    expect(tr.gaps.map((g: any) => g.topic)).toEqual(expect.arrayContaining(['sample_size', 'lane_10m_cs', 'fights', 'wards', 'late_buybacks']));
    expect(trendsPromptContext(tr)).toBeNull();
  });
});

describe('PR-12: service.playerTrends (zero downloads), runDeepReview trends injection, and PlayerPage UI', () => {
  it('reads only already-cached traces without calling pipeline.run, and backs cross-match facts in runDeepReview', async () => {
    const t1 = buildTrendMatchTrace(9101);
    const t2 = buildTrendMatchTrace(9102);
    const t3 = buildTrendMatchTrace(9103);
    const cached = new Map<string, any>([['9101', t1], ['9102', t2], ['9103', t3]]);
    const pipelineRun = vi.fn(async () => ({ ok: true }));
    const svc = createAgentService({
      traces: { get: async (id) => cached.get(String(id)) ?? null },
      pipeline: { run: pipelineRun },
    });

    const trends: any = await svc.playerTrends([
      { match_id: 9101, hero: { id: 2 } },
      { match_id: 9999, hero: { id: 2 } }, // uncached -> skipped, never downloaded
      { match_id: 9102, hero: { id: 2 } },
      { match_id: 9103, hero: { id: 2 } },
    ]);
    expect(pipelineRun).not.toHaveBeenCalled();
    expect(trends.games_parsed).toBe(3);
    expect(trends.enough_sample).toBe(true);

    // Inject into runDeepReview -> verified opening payload & sources() accept cross-match numbers.
    let seenOpening = '';
    let step = 0;
    const complete = async ({ messages }: { messages: any[] }) => {
      if (!seenOpening) seenOpening = messages.find((m) => m.role === 'user')?.content ?? '';
      step += 1;
      if (step === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'match_overview', args: {} }], usage: { input: 50, output: 10 } };
      return {
        text: '',
        toolCalls: [{
          id: 'c2',
          name: 'submit_review',
          args: {
            verdict: 'Across 3 recent games you averaged 50 CS in lane and won the 15:05 fight.',
            highlights: [],
            findings: [],
            chapters: [
              { topic: 'draft', title: 'Draft', analysis: 'Axe played top lane.', evidence: [{ refs: ['overview'], fact: 'One fight happened.' }] },
              { topic: 'midgame', title: 'Midgame', analysis: 'Won fight at 15:05.', evidence: [{ refs: ['overview'], fact: 'Fight started at 15:05.' }] },
            ],
            blind_spots: ['Fog of war'],
          },
        }],
        usage: { input: 50, output: 30 },
      };
    };
    const res: any = await runDeepReview({ complete, trace: t1, hero: 'axe', lang: 'en', playerTrends: trends });
    expect(seenOpening).toContain('recent_player_trends');
    expect(res.status).toBe('ok');
    expect(res.review.verdict).toContain('50 CS');
  });

  it('renders the Recent habits snapshot card on PlayerPage when cached trends exist', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/recent')) {
        return new Response(JSON.stringify({
          account_id: 123456,
          source: 'opendota',
          empty_hint: null,
          matches: [
            { match_id: 9101, start_time: 1700000000, duration: 2000, hero: { id: 2, en: 'Axe', zh: '斧王', icon: '' }, slot: 0, radiant: true, won: true, kda: [8, 3, 12], mode: 'All Pick', ranked: true },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/trends')) {
        return new Response(JSON.stringify({
          schema: PLAYER_TRENDS_SCHEMA,
          account_id: 123456,
          games_parsed: 4,
          games_considered: 10,
          enough_sample: true,
          match_ids: [9101, 9102, 9103, 9104],
          heroes_played: [{ hero: 'axe', games: 4 }],
          laning: { avg_last_hits_at_10: { value: 51.5, sample_games: 4 }, avg_deaths_before_10: { value: 0.8, sample_games: 4 } },
          farm_tempo: { avg_idle_10_to_20_s: { value: 84, sample_games: 4 }, avg_idle_after_10_s: { value: 140, sample_games: 4 }, avg_lane_gold_share_after_10: { value: 0.62, sample_games: 4 } },
          fights_and_objectives: { fight_participation_rate: { value: 0.78, sample_fights: 24, sample_games: 4 }, post_won_fight_objective_rate: { value: 0.55, sample_fights: 11, sample_games: 4 } },
          wards: { median_observer_lifespan_s: 210, short_lived_under_90s_share: 0.15, sample_observers: 12, sample_games: 4 },
          key_items: { black_king_bar: { held_games: 3, sample_games: 4, hold_rate: 0.75, median_first_held_min: 23.4 } },
          buyback_discipline: { late_deaths_without_buyback_per_late_game: { value: 0.5, total: 1, sample_games: 2 }, diebacks_within_60s_total: { value: 0, sample_games: 4 } },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={['/p/123456?lang=en']}>
        <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Recent habits snapshot')).toBeTruthy();
    expect(await screen.findByText('Based on 4 parsed replays')).toBeTruthy();
    expect(screen.getByText('51.5')).toBeTruthy();
    expect(screen.getByText('84s')).toBeTruthy();
    expect(screen.getByText('78%')).toBeTruthy();
    expect(screen.getByText('210s')).toBeTruthy();
    expect(screen.getByText('75% · 23.4m')).toBeTruthy();
    expect(screen.getAllByText('↑ Higher is better').length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByText('↓ Lower is better').length).toBeGreaterThanOrEqual(2);
  });
});

describe('Phase 4.2: Parallel PlayerTrends reads, Core/Support segmentation, trajectory delta & MyCockpit 9-metric parity', () => {
  it('separates by_role_group.core vs support, omits unknown roles, computes neutral up/down/flat trajectory deltas (never improving/regressing), and highlights currentRoleGroup in prompt context', () => {
    // 4 Core games (chronological: older 2 have 42 CS & 3 early deaths & 90s obs; newer 2 have 68 CS & 0 early deaths & 240s obs)
    // + 2 Support games (8 CS, 300s obs) + 1 unknown-role game (states blanked -> role omitted, never guessed!).
    const core1 = buildTrendMatchTrace(9501, { fullTeam: true, lhAt10: 40, earlyDeaths: 3, wardLifespan: 90 });
    const core2 = buildTrendMatchTrace(9502, { fullTeam: true, lhAt10: 44, earlyDeaths: 3, wardLifespan: 100 });
    const core3 = buildTrendMatchTrace(9503, { fullTeam: true, lhAt10: 66, earlyDeaths: 0, wardLifespan: 240 });
    const core4 = buildTrendMatchTrace(9504, { fullTeam: true, lhAt10: 70, earlyDeaths: 0, wardLifespan: 260 });
    const sup1 = buildTrendMatchTrace(9505, { fullTeam: true, lhAt10: 8, earlyDeaths: 1, wardLifespan: 300, support: true });
    const sup2 = buildTrendMatchTrace(9506, { fullTeam: true, lhAt10: 10, earlyDeaths: 1, wardLifespan: 320, support: true });
    const unknownRole: any = { ...buildTrendMatchTrace(9507, { lhAt10: 30 }), states: undefined, creep_kills: undefined };

    // Pass newest-first (as OpenDota recent matches arrive) to verify chronological sorting for trajectory!
    const tr: any = summarizePlayerTrends([
      { match_id: 9507, start_time: 1790007000, hero: 'axe', trace: unknownRole },
      { match_id: 9506, start_time: 1790006000, hero: 'axe', trace: sup2 },
      { match_id: 9505, start_time: 1790005000, hero: 'axe', trace: sup1 },
      { match_id: 9504, start_time: 1790004000, hero: 'axe', trace: core4 },
      { match_id: 9503, start_time: 1790003000, hero: 'axe', trace: core3 },
      { match_id: 9502, start_time: 1790002000, hero: 'axe', trace: core2 },
      { match_id: 9501, start_time: 1790001000, hero: 'axe', trace: core1 },
    ]);

    expect(tr.games_parsed).toBe(7);
    expect(tr.by_role_group.core.games_parsed).toBe(4);
    expect(tr.by_role_group.support.games_parsed).toBe(2);
    // Core CS is 55 (not dragged down by Support's 9 CS!); Support CS is 9 (not inflated by Core!).
    expect(tr.by_role_group.core.laning.avg_last_hits_at_10).toEqual({ value: 55, sample_games: 4 });
    expect(tr.by_role_group.support.laning.avg_last_hits_at_10).toEqual({ value: 9, sample_games: 2 });
    // Unknown-role game omitted from both buckets and logged in gaps!
    expect(tr.gaps.some((g: any) => g.topic === 'role_segmentation')).toBe(true);

    // Core trajectory reports strictly neutral directions (up/down/flat) + earlier_avg/recent_avg/delta, NEVER coaching judgments!
    expect(tr.by_role_group.core.trajectory.lh_10m).toMatchObject({
      direction: 'up',
      earlier_avg: 42,
      recent_avg: 68,
      delta: 26,
      sample_games: 4,
    });
    expect(tr.by_role_group.core.trajectory.deaths_before_10).toMatchObject({
      direction: 'down',
      earlier_avg: 3,
      recent_avg: 0,
      delta: -3,
      sample_games: 4,
    });
    expect(tr.by_role_group.core.trajectory.obs_median_lifespan_s).toMatchObject({
      direction: 'up',
      earlier_avg: 95,
      recent_avg: 250,
      delta: 155,
      sample_games: 4,
    });
    // Constant fight participation across all 4 core games (1.0 -> 1.0) is reported as neutral `flat`.
    expect(tr.by_role_group.core.trajectory.fight_participation_rate).toMatchObject({
      direction: 'flat',
      earlier_avg: 1,
      recent_avg: 1,
      delta: 0,
      sample_games: 4,
    });
    // Support bucket has only 2 games (< 4) -> insufficient_sample.
    expect(tr.by_role_group.support.trajectory.lh_10m.direction).toBe('insufficient_sample');
    expect(JSON.stringify(tr)).not.toMatch(/\b(improving|regressing)\b/);

    // Reversed chronological timestamps: newer half has lower CS (`down`) and higher deaths (`up`).
    const revTr: any = summarizePlayerTrends([
      { match_id: 9501, start_time: 1790004000, hero: 'axe', trace: core1 },
      { match_id: 9502, start_time: 1790003000, hero: 'axe', trace: core2 },
      { match_id: 9503, start_time: 1790002000, hero: 'axe', trace: core3 },
      { match_id: 9504, start_time: 1790001000, hero: 'axe', trace: core4 },
    ]);
    expect(revTr.trajectory.lh_10m).toMatchObject({ direction: 'down', earlier_avg: 68, recent_avg: 42, delta: -26 });
    expect(revTr.trajectory.deaths_before_10).toMatchObject({ direction: 'up', earlier_avg: 0, recent_avg: 3, delta: 3 });
    expect(JSON.stringify(revTr)).not.toMatch(/\b(improving|regressing)\b/);

    // trendsPromptContext highlights matching_role_trends for currentRoleGroup with neutral direction facts only.
    const coreCtx: any = trendsPromptContext(tr, { currentRoleGroup: 'core' });
    expect(coreCtx.current_role_group).toBe('core');
    expect(coreCtx.matching_role_trends.role_group).toBe('core');
    expect(coreCtx.matching_role_trends.laning.avg_last_hits_at_10.value).toBe(55);
    expect(coreCtx.matching_role_trends.trajectory.lh_10m).toEqual({
      direction: 'up',
      earlier_avg: 42,
      recent_avg: 68,
      delta: 26,
      sample_games: 4,
    });
    expect(coreCtx.matching_role_trends.trajectory.deaths_before_10.direction).toBe('down');
    expect(JSON.stringify(coreCtx)).not.toMatch(/\b(improving|regressing)\b/);
    expect(coreCtx.match_ids).toBeUndefined();
    expect(coreCtx.account_id).toBeUndefined();
  });

  it('reads cached traces in bounded parallel concurrency (<= 6), preserves chronological order, and loads match detail best-effort', async () => {
    const baseTrace = buildTrendMatchTrace(9600, { lhAt10: 55 });
    let activeReads = 0;
    let maxActiveReads = 0;
    const readOrder: number[] = [];

    const matches = Array.from({ length: 12 }, (_, i) => ({
      match_id: 9601 + i,
      start_time: 1795000000 - i * 3600,
      hero: { id: 2 },
    }));

    const svc = createAgentService({
      traces: {
        get: async (id: string | number) => {
          activeReads += 1;
          maxActiveReads = Math.max(maxActiveReads, activeReads);
          const n = Number(id);
          readOrder.push(n);
          // Vary latency inversely so slower earlier reads prove order preservation!
          await new Promise((r) => setTimeout(r, (9615 - n) * 4));
          activeReads -= 1;
          return { ...baseTrace, match_id: n };
        },
      },
      // Simulate fast match detail for even IDs and hanging/aborted match detail for odd IDs.
      getMatchDetail: async (id: number, opts?: { signal?: AbortSignal }) => {
        const n = Number(id);
        if (n % 2 === 1) {
          return await new Promise((_resolve, reject) => {
            opts?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        }
        return { match_id: n, start_time: 1795000000 - (n - 9601) * 3600, players: [] };
      },
    });

    const res: any = await svc.playerTrends(matches, { maxGames: 8, matchTimeoutMs: 60 });
    expect(res.games_parsed).toBe(8);
    expect(maxActiveReads).toBeGreaterThan(1);
    expect(maxActiveReads).toBeLessThanOrEqual(6);
    // Strict chronological order preserved despite out-of-order async completion!
    expect(res.match_ids).toEqual([9601, 9602, 9603, 9604, 9605, 9606, 9607, 9608]);
  });

  it('renders all 9 PlayerTrends metrics, Core/Support role pills, and trajectory badges in MyCockpit', async () => {
    bindAccount('86745912', { label: 'Main' });
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/recent')) {
        return new Response(JSON.stringify({
          account_id: 86745912,
          source: 'opendota',
          empty_hint: null,
          matches: [
            { match_id: 9701, start_time: 1795000000, duration: 2400, hero: { id: 2, en: 'Axe', zh: '斧王', icon: null }, slot: 0, radiant: true, won: true, kda: [10, 2, 12], mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/trends')) {
        return new Response(JSON.stringify({
          schema: PLAYER_TRENDS_SCHEMA,
          account_id: 86745912,
          games_parsed: 6,
          games_considered: 10,
          enough_sample: true,
          match_ids: [9701, 9702, 9703, 9704, 9705, 9706],
          heroes_played: [{ hero: 'axe', games: 4 }, { hero: 'lion', games: 2 }],
          laning: { avg_last_hits_at_10: { value: 48.5, sample_games: 6 }, avg_deaths_before_10: { value: 1.1, sample_games: 6 } },
          farm_tempo: { avg_idle_10_to_20_s: { value: 65, sample_games: 6 }, avg_idle_after_10_s: { value: 120, sample_games: 6 }, avg_lane_gold_share_after_10: { value: 0.64, sample_games: 6 } },
          fights_and_objectives: { fight_participation_rate: { value: 0.74, sample_fights: 30, sample_games: 6 }, post_won_fight_objective_rate: { value: 0.58, sample_fights: 12, sample_games: 6 } },
          wards: { median_observer_lifespan_s: 215, short_lived_under_90s_share: 0.1, sample_observers: 14, sample_games: 6 },
          key_items: { black_king_bar: { held_games: 4, sample_games: 6, hold_rate: 0.67, median_first_held_min: 22.5 } },
          buyback_discipline: { late_deaths_without_buyback_per_late_game: { value: 0.5, total: 2, sample_games: 4 }, diebacks_within_60s_total: { value: 0, sample_games: 6 } },
          trajectory: {
            lh_10m: { direction: 'up', earlier_avg: 40, recent_avg: 57, delta: 17, sample_games: 6 },
            deaths_before_10: { direction: 'down', earlier_avg: 1.7, recent_avg: 0.5, delta: -1.2, sample_games: 6 },
            idle_10_to_20_s: { direction: 'flat', earlier_avg: 64, recent_avg: 66, delta: 2, sample_games: 6 },
          },
          by_role_group: {
            core: {
              role_group: 'core',
              games_parsed: 4,
              enough_sample: true,
              match_ids: [9701, 9702, 9703, 9704],
              heroes_played: [{ hero: 'axe', games: 4 }],
              laning: { avg_last_hits_at_10: { value: 66.5, sample_games: 4 }, avg_deaths_before_10: { value: 0.8, sample_games: 4 } },
              farm_tempo: { avg_idle_10_to_20_s: { value: 52, sample_games: 4 }, avg_idle_after_10_s: null, avg_lane_gold_share_after_10: { value: 0.71, sample_games: 4 } },
              fights_and_objectives: { fight_participation_rate: { value: 0.72, sample_games: 4 }, post_won_fight_objective_rate: { value: 0.6, sample_games: 4 } },
              wards: { median_observer_lifespan_s: 190, short_lived_under_90s_share: 0.2, sample_observers: 4, sample_games: 4 },
              key_items: { black_king_bar: { held_games: 4, sample_games: 4, hold_rate: 1, median_first_held_min: 21.5 } },
              buyback_discipline: { late_deaths_without_buyback_per_late_game: { value: 0.25, sample_games: 4 }, diebacks_within_60s_total: null },
              trajectory: { lh_10m: { direction: 'up', earlier_avg: 58, recent_avg: 75, delta: 17, sample_games: 4 } },
            },
            support: {
              role_group: 'support',
              games_parsed: 2,
              enough_sample: false,
              match_ids: [9705, 9706],
              heroes_played: [{ hero: 'lion', games: 2 }],
              laning: { avg_last_hits_at_10: { value: 12.5, sample_games: 2 }, avg_deaths_before_10: { value: 1.5, sample_games: 2 } },
              farm_tempo: { avg_idle_10_to_20_s: { value: 91, sample_games: 2 }, avg_idle_after_10_s: null, avg_lane_gold_share_after_10: { value: 0.42, sample_games: 2 } },
              fights_and_objectives: { fight_participation_rate: { value: 0.8, sample_games: 2 }, post_won_fight_objective_rate: { value: 0.5, sample_games: 2 } },
              wards: { median_observer_lifespan_s: 265, short_lived_under_90s_share: 0.05, sample_observers: 10, sample_games: 2 },
              key_items: {},
              buyback_discipline: { late_deaths_without_buyback_per_late_game: { value: 1, sample_games: 1 }, diebacks_within_60s_total: null },
              trajectory: {},
            },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));

    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <Routes><Route path="/" element={<MyCockpit accountId="86745912" />} /></Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Recent habits snapshot')).toBeTruthy();
    // All 9 metrics rendered (including the 3 newly added: lane gold share 64%, obs lifespan 215s, late deaths w/o BB 0.5/g)!
    expect(container.querySelectorAll('.ck-trends .pl-trend-item')).toHaveLength(9);
    expect(screen.getByText('64%')).toBeTruthy();
    expect(screen.getByText('215s')).toBeTruthy();
    expect(screen.getByText('0.5/g')).toBeTruthy();
    // Neutral directional delta badges rendered cleanly (never Improving/Regressing)!
    expect(screen.getByText('↗ +17')).toBeTruthy();
    expect(screen.getByText('↘ -1.2')).toBeTruthy();
    expect(screen.getByText('→ Flat')).toBeTruthy();
    expect(screen.queryByText(/Improving|Regressing/i)).toBeNull();

    // Switching role-group pill to Core updates values to Core-only averages (66.5 CS, 71% lane gold).
    fireEvent.click(screen.getByRole('button', { name: 'Core (4)' }));
    expect(screen.getByText('66.5')).toBeTruthy();
    expect(screen.getByText('71%')).toBeTruthy();

    // Switching to Support shows Support-only averages (12.5 CS, 265s obs lifespan).
    fireEvent.click(screen.getByRole('button', { name: 'Support (2)' }));
    expect(screen.getByText('12.5')).toBeTruthy();
    expect(screen.getByText('265s')).toBeTruthy();
  });

  it('keeps role filter pills mounted when switching to an empty role bucket and allows switching back to All in both MyCockpit and CoachPlayerPage', async () => {
    const emptySupportBucket = {
      role_group: 'support',
      games_parsed: 1,
      enough_sample: false,
      match_ids: [9805],
      heroes_played: [{ hero: 'lion', games: 1 }],
      laning: { avg_last_hits_at_10: null, avg_deaths_before_10: null },
      farm_tempo: { avg_idle_10_to_20_s: null, avg_idle_after_10_s: null, avg_lane_gold_share_after_10: null },
      fights_and_objectives: { fight_participation_rate: null, post_won_fight_objective_rate: null },
      wards: null,
      key_items: {},
      buyback_discipline: { late_deaths_without_buyback_per_late_game: null, diebacks_within_60s_total: null },
      trajectory: {},
    };
    const trendsPayload = {
      schema: PLAYER_TRENDS_SCHEMA,
      account_id: 86745912,
      games_parsed: 4,
      games_considered: 4,
      enough_sample: true,
      match_ids: [9801, 9802, 9803, 9805],
      heroes_played: [{ hero: 'axe', games: 3 }, { hero: 'lion', games: 1 }],
      laning: { avg_last_hits_at_10: { value: 54, sample_games: 3 }, avg_deaths_before_10: null },
      farm_tempo: { avg_idle_10_to_20_s: null, avg_idle_after_10_s: null, avg_lane_gold_share_after_10: null },
      fights_and_objectives: { fight_participation_rate: null, post_won_fight_objective_rate: null },
      wards: null,
      key_items: {},
      buyback_discipline: { late_deaths_without_buyback_per_late_game: null, diebacks_within_60s_total: null },
      by_role_group: {
        core: {
          role_group: 'core',
          games_parsed: 3,
          enough_sample: true,
          match_ids: [9801, 9802, 9803],
          heroes_played: [{ hero: 'axe', games: 3 }],
          laning: { avg_last_hits_at_10: { value: 54, sample_games: 3 }, avg_deaths_before_10: null },
          farm_tempo: { avg_idle_10_to_20_s: null, avg_idle_after_10_s: null, avg_lane_gold_share_after_10: null },
          fights_and_objectives: { fight_participation_rate: null, post_won_fight_objective_rate: null },
          wards: null,
          key_items: {},
          buyback_discipline: { late_deaths_without_buyback_per_late_game: null, diebacks_within_60s_total: null },
          trajectory: {},
        },
        support: emptySupportBucket,
      },
    };

    const mockFetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/recent')) {
        return new Response(JSON.stringify({
          account_id: 86745912,
          source: 'opendota',
          empty_hint: null,
          matches: [
            { match_id: 9801, start_time: 1795000000, duration: 2400, hero: { id: 2, en: 'Axe', zh: '斧王', icon: null }, slot: 0, radiant: true, won: true, kda: [8, 2, 10], mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/trends')) {
        return new Response(JSON.stringify(trendsPayload), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    });
    vi.stubGlobal('fetch', mockFetch);

    // 1. MyCockpit (English)
    bindAccount('86745912', { label: 'Main' });
    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes><Route path="/" element={<MyCockpit accountId="86745912" />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Recent habits snapshot')).toBeTruthy();
    expect(screen.getByText('54')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Support (1)' }));
    expect(screen.getByText('No complete metrics yet for this role group in cached replays.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'All (4)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Core (3)' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'All (4)' }));
    expect(screen.getByText('54')).toBeTruthy();
    cleanup();

    // 2. CoachPlayerPage (Chinese)
    ui.lang = 'zh';
    render(
      <MemoryRouter initialEntries={['/p/86745912?lang=zh']}>
        <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('近期习惯快照')).toBeTruthy();
    expect(screen.getByText('54')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '辅助 (4-5) (1)' }));
    expect(screen.getByText('已缓存录像中该分路分组暂无可展示的完整指标。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '全部 (4)' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '全部 (4)' }));
    expect(screen.getByText('54')).toBeTruthy();
  });
});
