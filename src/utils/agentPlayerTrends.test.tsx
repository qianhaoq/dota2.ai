// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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
} = {}) {
  const {
    hasBkb = true,
    bkbAt = 1200,
    tookTowerAfterFight = true,
    wardLifespan = 180,
    lateDeathWithoutBb = false,
  } = opts;
  const b = createTraceBuilder();
  // Sample 0..1860 (31:00) in 1s steps around key windows + whole timeline.
  for (let t = 0; t <= 1860; t += 1) {
    // Axe (Radiant, slot 0) lanes top (-5000, 4000) before 600s, moves mid (0, 0) after 600s.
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
    b.addState(heroState(t, 'lina', 3, 5, { x: t < 600 ? -4600 : 100, y: t < 600 ? 4100 : 0, life_state: t >= 905 && t <= 935 ? 2 : 0 }));
    b.addState(heroState(t, 'zuus', 3, 6, { x: 120, y: 0, life_state: t >= 907 && t <= 937 ? 2 : 0 }));
    b.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 140, y: 0, life_state: t >= 909 && t <= 939 ? 2 : 0 }));
  }

  // Lane creep kills before 10:00 (50 LH running total at 590s) + gold rows after 10:00 through minute 30 (lane 60% / neutral 40%).
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 590, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_team: 3, last_hits: 50 }, 1);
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
