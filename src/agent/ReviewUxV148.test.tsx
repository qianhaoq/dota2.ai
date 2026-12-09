/**
 * @vitest-environment jsdom
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ReviewDoc } from './ReviewDoc';
import { stripLeadingClock } from './EvidenceCard';
import { CheckupCardView, type BenchmarkRecord } from './CheckupCard';
import { MatchQuickCheckStrip } from './MatchQuickCheckStrip';
import type { DeepReview } from './api';
import { createTraceBuilder, linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import { resolveRef } from '../../lib/agent/evidence.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const STRATZ_BENCHMARK: BenchmarkRecord = {
  ref: 'benchmark:primal_beast',
  hero: 'primal_beast',
  position: 3,
  role_kind: 'core',
  cohort_scope: null,
  cohort_found: false,
  compared_metrics: 0,
  benchmark_source: {
    patch: '7.42a',
    bracket: 'all',
    min_sample: 30,
    games_scanned: 0,
    generated: '2026-12-01',
  },
  player_item_timings_vs_stratz: {
    scope: 'all_brackets',
    bracket: 'all',
    role: 'position_3',
    position: 3,
    public_games: 71165,
    patch: '7.42a',
    source: 'STRATZ',
    matched_built: [
      {
        item: 'black_king_bar',
        player_clock: '31:39',
        player_minute: 31.7,
        median_minute: 21,
        delta_minutes: 10.7,
        share_of_public_games: 0.48,
        win_rate: 0.55,
      },
      {
        item: 'blink',
        player_clock: '14:20',
        player_minute: 14.3,
        median_minute_range: [14, 16],
        share_of_public_games: 0.62,
        win_rate: 0.54,
      },
    ],
    notable_unbuilt: [
      {
        item: 'ultimate_scepter',
        median_minute_range: [20, 21],
        share_of_public_games: 0.28,
        win_rate: 0.60,
      },
    ],
  },
  metrics: [
    { key: 'lh_10m', value: 44, direction: 'higher', benchmark: null, band: null },
    { key: 'gold_10m', value: 3650, direction: 'higher', benchmark: null, band: null },
    { key: 'gpm', value: 372, direction: 'higher', benchmark: null, band: null },
    { key: 'post_10m_cs_per_min', value: 3.7, direction: 'higher', benchmark: null, band: null },
    { key: 'fight_participation_rate', value: 0.68, direction: 'higher', benchmark: null, band: null },
  ],
};

function v148Review(overrides: Partial<DeepReview> = {}): DeepReview {
  return {
    schema: 'dota2.ai/deep-review@1',
    match_id: 9121044324,
    hero: 'primal_beast',
    lang: 'zh',
    verdict: '这局 31:39 才拿到黑皇杖，且 48:00 可买活未买活直接交出了高地。',
    highlights: [
      {
        title: '17:20 顺风反打赢团',
        detail: '中路被先手后反手踏冲配合队友赢下团战。',
        evidence: [{ refs: ['fights:primal_beast:3'], clock: '17:20', fact: '17:20 赢下团战。' }],
      },
    ],
    findings: [
      {
        title: '中期打钱断档拖慢黑皇杖与神杖节奏',
        claim: '本局 372 GPM 明显偏低，导致黑皇杖直到 31:39 才到手。',
        headline: { value: '31:39', label: '黑皇杖到手' },
        actions: [
          {
            when: '对方多人小地图消失、己方大招冷却时',
            do: '优先清完危险线旁野区刷出黑皇杖与阿哈利姆神杖，不再无意义抱团空转',
            why: '7.42a 獸 3 号位大数据中位 21 分钟黑皇杖（胜率 55%），神杖破被动克制对面多名被动核心',
            items: ['black_king_bar', 'ultimate_scepter'],
          },
        ],
        evidence: [{ refs: ['item:primal_beast:black_king_bar'], clock: '31:39', fact: '31:39 首次持有黑皇杖。' }],
      },
    ],
    draft_blueprint: {
      our_strengths: '前中期强冲阵爆发。',
      our_weaknesses: '后期缺乏稳定破被动手段。',
      win_condition: '围绕黑皇杖与神杖破被动在中期接管团战。',
      my_team_roles: [{ hero: 'primal_beast', job: '先手吃伤害并用神杖破敌方被动。' }],
      enemy_roles: [{ hero: 'monkey_king', job: '借被动叠加统治阵地战。' }],
      teamfight_steps: [
        '侧翼等对面先手交完控制。',
        '开启黑皇杖踏冲切入后排并触发神杖破被动。',
      ],
    },
    game_plan: {
      main_reason: 'your_play',
      why: '中期经济节奏偏慢导致关键装晚到 10 分钟。',
      tempo_check: [
        {
          phase: 'early',
          should: '对线稳住补刀并抢 6 级节奏。',
          actual: '前 10 分钟正常过渡但中期刷钱偏少。',
          evidence: [{ refs: ['lane:primal_beast'], clock: '10:00', fact: '10:00 补刀 44。' }],
        },
        {
          phase: 'mid',
          should: '21 分钟前后拿到黑皇杖接管肉山团。',
          actual: '黑皇杖推迟到 31:39 才到手。',
          evidence: [{ refs: ['item:primal_beast:black_king_bar'], clock: '31:39', fact: '31:39 持有黑皇杖。' }],
        },
      ],
      evidence: [],
    },
    blind_spots: ['录像不含战争迷雾视野。'],
    ...overrides,
  };
}

describe('PR 2 (v148) — Low-density frontend UX & STRATZ checkup', () => {
  it('CheckupCardView renders STRATZ player_item_timings_vs_stratz when local cohorts are empty, and returns null when both are absent', () => {
    const names = { black_king_bar: '黑皇杖', blink: '闪烁匕首', ultimate_scepter: '阿哈利姆神杖' };
    const { container, rerender } = render(<CheckupCardView record={STRATZ_BENCHMARK} lang="zh" names={names} />);
    expect(screen.getByText('同英雄同位置出装节奏（STRATZ 大数据）')).toBeTruthy();
    expect(screen.getByText('黑皇杖')).toBeTruthy();
    expect(screen.getByText('31:39')).toBeTruthy();
    expect(screen.getByText('+10.7分')).toBeTruthy();
    expect(screen.getByText('闪烁匕首')).toBeTruthy();
    expect(screen.getByText(/14–16分/)).toBeTruthy();
    expect(screen.getByText('阿哈利姆神杖')).toBeTruthy();
    expect(container.querySelectorAll('img.d2-icon--item').length).toBe(3);

    // Unknown != false: when both local cohorts and STRATZ timings are absent, renders nothing.
    rerender(
      <CheckupCardView
        record={{ ...STRATZ_BENCHMARK, player_item_timings_vs_stratz: null }}
        lang="zh"
      />,
    );
    expect(container.innerHTML).toBe('');
  });

  it('MatchQuickCheckStrip renders zero-LLM vitals & clickable late-buyback alert from real resolveRef(macro:<hero>) payload', async () => {
    // Build a real synthetic trace with a 32:00 late death where Primal Beast has liquid_gold >= buyback_cost,
    // off buyback CD, and did not buy back -> feed the actual resolveRef(trace, 'macro:primal_beast') output into the UI!
    const b = createTraceBuilder();
    for (const t of [0, 600, 1918, 1919, 1920, 1921, 1922, 1923, 1980, 2040]) {
      const dead = t >= 1920 && t <= 1980;
      b.addState({
        entity_kind: 'real_hero',
        t,
        hero: 'primal_beast',
        team: 2,
        player_index: 0,
        x: 0,
        y: 0,
        hp: dead ? 0 : 1800,
        max_hp: 1800,
        mana: 500,
        level: 18,
        life_state: dead ? 2 : 0,
        reliable_gold: 1300,
        unreliable_gold: 500,
        buyback_cd: 0,
        abilities: [],
        items: [],
        controls: {},
      });
      b.addState({
        entity_kind: 'real_hero',
        t,
        hero: 'monkey_king',
        team: 3,
        player_index: 5,
        x: 200,
        y: 0,
        hp: 1800,
        max_hp: 1800,
        mana: 500,
        level: 18,
        life_state: 0,
        abilities: [],
        items: [],
        controls: {},
      });
    }
    b.addMetadata({
      players: [
        { hero_key: 'npc_dota_hero_primal_beast', graph_net_worth: Array.from({ length: 34 }, (_, m) => 60 + m * 40) },
        { hero_key: 'npc_dota_hero_monkey_king', graph_net_worth: Array.from({ length: 34 }, (_, m) => 60 + m * 45) },
      ],
    });
    b.addEvent({
      type: 'DOTA_COMBATLOG_DEATH',
      t: 1920,
      target: 'npc_dota_hero_primal_beast',
      target_hero: true,
      target_illusion: false,
      attacker: 'npc_dota_hero_monkey_king',
      attacker_hero: true,
      attacker_illusion: false,
    }, 1);
    const liveTrace = linkHeroNames(b.finish({ match_id: 9121044324 }));
    const liveMacroEv: any = resolveRef(liveTrace, 'macro:primal_beast', { hero: 'primal_beast', lang: 'zh' });
    expect(liveMacroEv?.record?.first_affordable_unused_buyback).toMatchObject({
      ref: 'macro:primal_beast:ld:1',
      clock: '32:00',
      liquid_gold: 1800,
    });
    // Unknown != false: if on buyback CD, first_affordable_unused_buyback must NOT be emitted.
    const onCdTrace: any = structuredClone(liveTrace);
    onCdTrace.states[0].buyback_cd = onCdTrace.states[0].buyback_cd.map(() => 180);
    const onCdEv: any = resolveRef(onCdTrace, 'macro:primal_beast', { hero: 'primal_beast', lang: 'zh' });
    expect(onCdEv?.record?.first_affordable_unused_buyback).toBeUndefined();

    const onAsk = vi.fn();
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('ref=benchmark%3Aprimal_beast')) {
        return new Response(
          JSON.stringify({
            status: 'ok',
            ref: 'benchmark:primal_beast',
            kind: 'benchmark',
            names: { black_king_bar: '黑皇杖', blink: '闪烁匕首' },
            record: STRATZ_BENCHMARK,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('ref=macro%3Aprimal_beast')) {
        return new Response(
          JSON.stringify({ status: 'ok', ...liveMacroEv }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ status: 'not_found' }), { status: 404 });
    });

    render(<MatchQuickCheckStrip matchId="9121044324" hero="primal_beast" lang="zh" onAsk={onAsk} />);
    await waitFor(() => expect(screen.getByText('372 GPM')).toBeTruthy());
    expect(screen.getByText(/44 刀/)).toBeTruthy();
    expect(screen.getByText('68%')).toBeTruthy();
    expect(screen.getByText('31:39')).toBeTruthy();
    expect(screen.getByText('+10.7分')).toBeTruthy();
    const bbBtn = screen.getByRole('button', { name: /可买活未买活/ });
    expect(bbBtn.textContent).toContain('32:00');
    expect(bbBtn.textContent).toContain('1800g');
    fireEvent.click(bbBtn);
    expect(onAsk).toHaveBeenCalledWith('32:00 可买活未买活', ['macro:primal_beast:ld:1']);
  });

  it('ReviewDoc v148 renders structured actions playbook with item icons, War Room tempo_check, 01->02 blueprint steps, and 3 workbench tabs without chapters or plan quiz', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ status: 'not_found' }), { status: 404 }));
    const { container } = render(
      <ReviewDoc
        matchId="9121044324"
        review={v148Review()}
        lang="zh"
        onAsk={() => {}}
        board={<div data-testid="board">scoreboard</div>}
        trackMap={<div data-testid="map">map</div>}
      />,
    );

    // 1. Structured Playbook actions with cue + do + localized item icons (even without evidence record names!) + why
    expect(container.querySelector('.pz-playbook')).toBeTruthy();
    expect(screen.getByText('触发时机')).toBeTruthy();
    expect(screen.getByText(/对方多人小地图消失/)).toBeTruthy();
    expect(container.querySelectorAll('.pz-action-item img.d2-icon--item').length).toBe(2);
    const actionItemTexts = Array.from(container.querySelectorAll('.pz-action-item')).map((el) => el.textContent?.trim());
    expect(actionItemTexts).toEqual(['黑皇杖', '阿哈利姆神杖']);

    // 2. Compact horizontal Highlights strip
    expect(container.querySelector('#review-summary .pz-duo.is-compact')).toBeTruthy();

    // 3. War Room renders Early & Mid tempo_check cards without ag-intent plan quiz
    const turnSec = container.querySelector('#review-turn')!;
    expect(turnSec.querySelector('.pz-tempo')).toBeTruthy();
    expect(screen.getByText('前期 · 0–10m')).toBeTruthy();
    expect(screen.getByText('中期 · 10–25m')).toBeTruthy();
    expect(container.querySelector('.ag-intent')).toBeNull();

    // 4. Deep Tactical Workbench has 3 tabs (no empty Phase Timeline tab) and ordered 01->02 blueprint steps
    const tabs = Array.from(container.querySelectorAll('.pz-deep-tab')).map((b) => b.textContent);
    expect(tabs).toEqual(['5v5 阵容与团战蓝图', '10 人装备与数据', '全局轨迹图']);
    const stepNums = Array.from(container.querySelectorAll('.ag-bp-step-num')).map((el) => el.textContent);
    expect(stepNums).toEqual(['01', '02']);
  });

  it('de-densifies match review with full-width playbook, collapsed action rationale & secondary evidence, and collapsible story drawer', () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ status: 'not_found' }), { status: 404 }));
    const denseReview = v148Review({
      highlights: [
        {
          title: '17:20 顺风反打赢团',
          detail: '中路被先手后反手踏冲配合队友赢下团战。',
          evidence: [
            { refs: ['fights:primal_beast:3'], clock: '17:20', fact: '17:20 赢下团战。' },
            { refs: ['cast:primal_beast:onslaught:5'], clock: '17:22', fact: '17:22 踏冲命中三人。' },
            { refs: ['tower:1'], clock: '18:05', fact: '18:05 拆掉敌方中一塔。' },
          ],
        },
      ],
      story: [
        { clock: '0:00–10:00', title: '对线期持平', detail: '双方互相消耗。', evidence: [{ refs: ['lane:primal_beast'], clock: '10:00', fact: '10:00 44刀。' }] },
        { clock: '30:00–35:00', title: '中盘脱节', detail: '黑皇杖姗姗来迟。', evidence: [{ refs: ['item:primal_beast:black_king_bar'], clock: '31:39', fact: '31:39 黑皇杖。' }] },
      ],
    });
    const { container, rerender } = render(
      <ReviewDoc matchId="9121044324" review={denseReview} lang="zh" onAsk={() => {}} />,
    );

    // 1. Playbook sits as a full-width direct child of .pz-fix-deck (outside narrow .pz-fix-lead) with collapsed "Why" fold.
    const fixCard = container.querySelector('#review-fixes .pz-fix-deck') as HTMLElement;
    const playbook = fixCard.querySelector('.pz-playbook') as HTMLElement;
    expect(playbook.parentElement).toBe(fixCard);
    expect(fixCard.querySelector('.pz-fix-lead .pz-playbook')).toBeNull();
    const whyFold = playbook.querySelector('details.pz-action-why-fold') as HTMLDetailsElement;
    expect(whyFold).toBeTruthy();
    expect(whyFold.open).toBe(false);
    expect(whyFold.querySelector('summary')?.textContent).toBe('为什么这么打');

    // 2. Highlight keeps 1st evidence directly open and folds extra 2nd+ items inside .pz-mini-ev-fold.
    const goodCard = container.querySelector('#review-summary .pz-card.is-good') as HTMLElement;
    expect(goodCard.querySelector(':scope > .pz-card-ev > ul.pz-ev-list > li')).toBeTruthy();
    const goodFold = goodCard.querySelector('details.pz-mini-ev-fold') as HTMLDetailsElement;
    expect(goodFold).toBeTruthy();
    expect(goodFold.open).toBe(false);
    expect(goodFold.querySelector('summary')?.textContent).toContain('2');

    // 3. Tempo phase evidence folds inside .pz-mini-ev-fold; story drawer defaults collapsed when tempo_check exists.
    const tempoFold = container.querySelector('#review-turn .pz-tempo-card details.pz-mini-ev-fold') as HTMLDetailsElement;
    expect(tempoFold).toBeTruthy();
    expect(tempoFold.open).toBe(false);
    const storyFold = container.querySelector('#review-turn details.pz-story-fold') as HTMLDetailsElement;
    expect(storyFold).toBeTruthy();
    expect(storyFold.open).toBe(false);
    expect(storyFold.querySelector('.pz-story-previews')?.textContent).toContain('0:00–10:00');

    // 4. When tempo_check is absent, story drawer opens by default so narrative is never hidden.
    rerender(
      <ReviewDoc
        matchId="9121044324"
        review={{ ...denseReview, game_plan: { ...denseReview.game_plan!, tempo_check: [] } }}
        lang="zh"
        onAsk={() => {}}
      />,
    );
    const openStoryFold = container.querySelector('#review-turn details.pz-story-fold') as HTMLDetailsElement;
    expect(openStoryFold).toBeTruthy();
    expect(openStoryFold.open).toBe(true);

    // 5. stripLeadingClock strips redundant leading CJK-adjacent clocks ("30:25中路…") while preserving clock ranges ("30:26到30:48…").
    expect(stripLeadingClock('30:25中路关键团', '30:25')).toBe('中路关键团');
    expect(stripLeadingClock('30:26到30:48团战', '30:26')).toBe('30:26到30:48团战');
  });
});
