// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FightPresenceStrip, FightStrip, ReviewDoc } from './ReviewDoc';
import { HeroTrackMap, type HeroTrackMapHandle } from './HeroTrackMap';
import type { DeepReview } from './api';

/**
 * The review as a clear, non-templated coaching document (v149 single canonical schema):
 * findings with structured playbook actions → compact highlights → turning point & tempo check
 * → 3-tab deep tactical workbench (5v5 Blueprint, 10 Players & Benchmarks, Tactical Map)
 * → share → blind spots → token usage.
 */

const finding = (n: number, extra: Partial<DeepReview['findings'][number]> = {}) => ({
  title: `Finding ${n}`,
  claim: `Claim ${n}.`,
  actions: [{ when: `Trigger ${n}`, do: `Fix ${n}.`, why: `Reason ${n}.` }],
  evidence: [{ refs: [`death:axe:${n}`], clock: `${n}0:00`, fact: `Fact ${n}.` }],
  ...extra,
});

const defaultBlueprint = (): NonNullable<DeepReview['draft_blueprint']> => ({
  our_strengths: 'Strong BKB-piercing lockdown.',
  our_weaknesses: 'Vulnerable if Roar is spent on frontline.',
  win_condition: 'Convert midgame wins into towers and hold Roar for PA BKB.',
  my_team_roles: [{ hero: 'axe', job: 'Hold disable for enemy carry BKB.' }],
  enemy_roles: [{ hero: 'phantom_assassin', job: 'Jump backline during BKB.' }],
  teamfight_steps: [
    'Keep off-angle vision before the fight starts.',
    'Hold ultimate until PA commits BKB, then counter-initiate.',
  ],
});

const review = (extra: Partial<DeepReview> = {}): DeepReview => ({
  schema: 'dota2.ai/deep-review@1',
  match_id: 7,
  hero: 'axe',
  lang: 'en',
  verdict: 'Strong teamfight presence across the match, with Primal Roar target selection deciding the late game.',
  highlights: [
    {
      title: 'Decisive BKB-piercing Roar at 27:27',
      detail: 'You immediately stopped Phantom Assassin through spell immunity for 3.4 s.',
      evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 stunned PA for 3.4 s.' }],
    },
  ],
  findings: [finding(1), finding(2), finding(3)],
  draft_blueprint: defaultBlueprint(),
  blind_spots: ['Creep positions.'],
  game_plan: {
    main_reason: 'team_play',
    why: 'Team did not convert won fights into towers.',
    tempo_check: [
      {
        phase: 'early',
        should: 'Secure lane farm and level 6.',
        actual: 'Absorbed early roams and kept lane pressure.',
        evidence: [{ refs: ['lane:beastmaster'], fact: '445 s in bot lane.' }],
      },
      {
        phase: 'mid',
        should: 'Push towers after won midgame fights.',
        actual: 'Only 1 of 6 won fights yielded a building.',
        evidence: [{ refs: ['tempo:beastmaster'], fact: 'Only 1 of 6 won fights yielded a building.' }],
      },
    ],
    evidence: [],
  },
  ...extra,
});

const show = (r: DeepReview, props: Partial<React.ComponentProps<typeof ReviewDoc>> = {}) =>
  render(<ReviewDoc matchId="7" review={r} lang="en" onAsk={() => {}} {...props} />);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 'not_found' }), { status: 404 })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ReviewDoc: clean, non-templated logical review layout', () => {
  it('renders up-front findings playbook & compact highlights above tempo check and 3-tab deep workbench with zero legacy boxes', () => {
    show(review(), {
      board: <div role="region" aria-label="Scoreboard">board</div>,
      share: <div data-testid="share">share</div>,
      trackMap: <div data-testid="map">map</div>,
    });

    // Unified poster document: poster header owns verdict h1; ReviewDoc carries cards & workbench.
    expect(document.querySelector('.ag-lead')).toBeNull();
    expect(document.querySelector('.ag-opening')).toBeNull();
    expect(document.querySelector('.ag-encouragement')).toBeNull();
    expect(document.querySelector('.ag-story')).toBeNull();
    expect(document.querySelector('.ag-rule')).toBeNull();
    expect(document.getElementById('review-chapters')).toBeNull();
    expect(document.querySelector('.ag-intent')).toBeNull();

    // Findings sit FIRST above highlights, and both sit above the 3-tab deep workbench.
    const improvements = screen.getByRole('heading', { level: 2, name: 'What to fix' }).closest('section')!;
    const highlights = screen.getByRole('heading', { level: 2, name: 'What you did well' }).closest('section')!;
    const deep = document.getElementById('review-deep')!;
    expect(improvements.compareDocumentPosition(highlights) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(highlights.compareDocumentPosition(deep) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(highlights.querySelector('.pz-duo.is-compact')).toBeTruthy();
    expect(highlights.textContent).toContain('Decisive BKB-piercing Roar at 27:27');
    expect(highlights.querySelector('.pz-ev-clock')!.textContent).toBe('27:27');

    // Findings: all 3 finding cards render structured Playbook actions inside #review-fixes.
    const fixCards = Array.from(improvements.querySelectorAll('.pz-card.is-fix')) as HTMLElement[];
    expect(fixCards).toHaveLength(3);
    expect(fixCards.map((c) => c.querySelector('h3')!.textContent)).toEqual(['Finding 1', 'Finding 2', 'Finding 3']);
    expect(fixCards[0].querySelector('.pz-playbook')!.textContent).toContain('Fix 1.');

    // 3 canonical deep workbench tabs (no legacy Phase Timeline tab).
    const tabs = within(deep).getAllByRole('tab');
    expect(tabs.map((tb) => tb.textContent)).toEqual(['5v5 Blueprint', '10 Players & Benchmarks', 'Tactical Map']);

    // Scoreboard sits in Tab "10 Players & Benchmarks" (#review-team) inside #review-deep; share sits after #review-deep.
    fireEvent.click(within(deep).getByRole('tab', { name: '10 Players & Benchmarks' }));
    const share = screen.getByTestId('share');
    const team = document.getElementById('review-team')!;
    expect(within(team).getByRole('region', { name: 'Scoreboard' })).toBeTruthy();
    expect(deep.compareDocumentPosition(share) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(Array.from(document.querySelectorAll('article.pz-doc > section > h2')).map((h) => h.textContent)).toEqual([
      'What to fix',
      'What you did well',
      'Turning point & fights',
      'Deep tactical workbench',
    ]);
    expect(document.querySelector('.ag-spec-footer .ag-blind h2')!.textContent).toBe('What the replay could not show');
  });

  it('handles 0 findings or 0 highlights cleanly and renders localized labels in zh & ru', () => {
    const topH2s = () => Array.from(document.querySelectorAll('article.pz-doc > section > h2')).map((h) => h.textContent);

    // 0 findings: omits #review-fixes cleanly.
    render(<ReviewDoc matchId="7" review={review({ lang: 'zh', findings: [] })} lang="zh" onAsk={() => {}} />);
    expect(document.getElementById('review-fixes')).toBeNull();
    expect(topH2s()).toEqual([
      '这局打得好的', '转折点与团战走势', '深度战术工作台',
    ]);
    expect(Array.from(document.querySelectorAll('.pz-tempo-phase')).map((el) => el.textContent)).toEqual([
      '前期 · 0–10m', '中期 · 10–25m',
    ]);
    cleanup();

    // Both pros and cons in Chinese: fixes FIRST, then highlights, then turning point, then deep workbench.
    render(<ReviewDoc matchId="7" review={review({ lang: 'zh' })} lang="zh" onAsk={() => {}} />);
    expect(topH2s()).toEqual([
      '问题与改法', '这局打得好的', '转折点与团战走势', '深度战术工作台',
    ]);
    cleanup();

    // 0 highlights: omits #review-summary cleanly.
    render(<ReviewDoc matchId="7" review={review({ lang: 'zh', highlights: [] })} lang="zh" onAsk={() => {}} />);
    expect(document.getElementById('review-summary')).toBeNull();
    expect(topH2s()).toEqual([
      '问题与改法', '转折点与团战走势', '深度战术工作台',
    ]);
    cleanup();

    // Russian labels.
    render(<ReviewDoc matchId="7" review={review({ lang: 'ru', findings: [] })} lang="ru" onAsk={() => {}} />);
    expect(Array.from(document.querySelectorAll('.pz-tempo-phase')).map((el) => el.textContent)).toEqual([
      'Ранняя · 0–10м', 'Мидгейм · 10–25м',
    ]);
  });

  it('keeps the patch note in the document for exact and unknown patch attributions', () => {
    show(review({ data_patch: { name: '7.42', exact: true, known_from: 'start_time' } }));
    expect(document.querySelector('.pz-doc .ag-patch')!.textContent).toContain('7.42');
    cleanup();

    show(review({
      data_patch: { name: '7.42', exact: false, reason: 'not_known' },
    }));
    expect(screen.getByRole('note').textContent).toContain('could not be told');
  });

  it('never renders mechanical KPI cards or goal controls', () => {
    show(review());
    expect(document.querySelector('.ag-goal')).toBeNull();
    expect(document.querySelector('.ag-next')).toBeNull();
    expect(document.querySelector('.ag-rule-check')).toBeNull();
    expect(screen.queryByText(/Make this my next-game goal/)).toBeNull();
  });

  it('tolerates malformed non-array or null-element collections without throwing', () => {
    const malformed = review({
      highlights: {} as any,
      findings: [null as any, { title: 'Valid', claim: 'Valid claim', evidence: 'bad' as any, actions: 'bad' as any }],
      blind_spots: 42 as any,
    });
    expect(() => show(malformed)).not.toThrow();
    expect(screen.getByText('Valid')).toBeTruthy();
  });
});

describe('ReviewDoc: fight presence strip (#363)', () => {
  it('renders falls_by_my_part segments (including not_known when present) and omits zero/null shares', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('ref=moments%3Aaxe')) {
        return new Response(JSON.stringify({
          status: 'ok',
          ref: 'moments:axe',
          kind: 'moments',
          names: {},
          record: {
            read: true,
            falls_by_my_part: { in_it: 0.62, elsewhere: 0.28, dead: 0, not_known: 0.1 },
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));

    render(<ReviewDoc matchId="701" review={review({ lang: 'zh' })} lang="zh" onAsk={() => {}} />);
    const fig = await screen.findByRole('figure', { name: '己方掉势团战里，你当时在哪' });
    expect(fig.textContent).toContain('在团里62%');
    expect(fig.textContent).toContain('在别处28%');
    expect(fig.textContent).toContain('缺少采样10%');
    expect(fig.textContent).not.toContain('已阵亡');
    expect(fig.textContent).not.toContain('仅覆盖可算出胜率变化');
    // Inside ReviewDoc the presence strip is compact; standalone (e.g. WaitFacts) carries the full footnote.
    cleanup();
    render(
      <FightPresenceStrip
        falls={{ in_it: 0.62, elsewhere: 0.28, dead: 0, not_known: 0.1 }}
        fightsRead={4}
        fightsNotRead={0}
        lang="zh"
      />,
    );
    expect(screen.getByRole('figure', { name: '己方掉势团战里，你当时在哪' }).textContent).toContain('不等同于谁的责任');
  });

  it('states coverage when some fights lacked gold-lead minutes, and renders unknown instead of hiding when all fights were unread', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('/703/') && u.includes('ref=moments%3Aaxe')) {
        return new Response(JSON.stringify({
          status: 'ok',
          ref: 'moments:axe',
          kind: 'moments',
          names: {},
          record: {
            read: true,
            falls_by_my_part: { in_it: 0.7, elsewhere: 0.3, dead: 0, not_known: null },
            fights_read: 10,
            fights_not_read: 4,
          },
        }), { status: 200 });
      }
      if (u.includes('/704/') && u.includes('ref=moments%3Aaxe')) {
        return new Response(JSON.stringify({
          status: 'ok',
          ref: 'moments:axe',
          kind: 'moments',
          names: {},
          record: {
            read: true,
            falls_by_my_part: { in_it: null, elsewhere: null, dead: null, not_known: null },
            fights_read: 0,
            fights_not_read: 14,
          },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));

    render(<ReviewDoc matchId="703" review={review({ lang: 'zh' })} lang="zh" onAsk={() => {}} />);
    const partial = await screen.findByRole('figure', { name: '己方掉势团战里，你当时在哪' });
    expect(partial.textContent).toContain('在团里70%');
    expect(partial.textContent).toContain('仅覆盖可算出胜率变化的 10/14 波团战（另有 4 波团缺少对应分钟经济差，未计入占比）');
    cleanup();

    render(<ReviewDoc matchId="704" review={review({ lang: 'zh' })} lang="zh" onAsk={() => {}} />);
    const allUnread = await screen.findByRole('figure', { name: '己方掉势团战里，你当时在哪' });
    expect(allUnread.querySelector('.ag-presence-bar')).toBeNull();
    expect(allUnread.textContent).toContain('不确定——有 14 波团战缺少对应分钟经济差，读不出胜率变化。');
  });

  it('shows nothing when moments could not be read (net_worth_only)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('ref=moments%3Aaxe')) {
        return new Response(JSON.stringify({
          status: 'ok',
          ref: 'moments:axe',
          kind: 'moments',
          names: {},
          record: { read: false },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));

    render(<ReviewDoc matchId="702" review={review()} lang="en" onAsk={() => {}} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelector('.ag-presence')).toBeNull();
  });
});

describe('ReviewDoc: transparent token usage footer (#488)', () => {
  const PRICE_RE = /[$¥￥]|CNY|USD|元|角/;

  it('shows exact input/cache breakdown, output, steps, tools, repair rounds, stages, model, and source in en & zh with zero fabricated prices', () => {
    const runMeta = {
      model: 'deepseek/deepseek-chat',
      steps: 8,
      tool_calls: 18,
      repair_rounds: 1,
      truncation_retries: 0,
      usage_source: 'provider_usage' as const,
      usage: {
        input: 12_400,
        output: 2100,
        input_uncached: 3300,
        cache_read: 9100,
        cache_write: null,
        source: 'provider_usage' as const,
        stages: {
          first: { input: 9000, output: 1500, input_uncached: 2800, cache_read: 6200, cache_write: null, source: 'provider_usage' as const, steps: 6, tool_calls: 16 },
          repair: { input: 3400, output: 600, input_uncached: 500, cache_read: 2900, cache_write: null, source: 'provider_usage' as const, steps: 2, tool_calls: 2 },
        },
      },
    };

    show(review(), { runMeta });
    const footer = document.querySelector('footer.ag-usage')!;
    expect(footer).not.toBeNull();
    expect(footer.textContent).toContain('12.4k in (9.1k cached, 3.3k uncached) · 2.1k out · 8 steps · 18 tools · 1 repair · deepseek/deepseek-chat');
    expect(footer.textContent).toContain('Source: provider usage (tokens only, no price estimate)');
    expect(footer.textContent).toContain('First pass');
    expect(footer.textContent).toContain('Fact repair');
    expect(footer.textContent).not.toMatch(PRICE_RE);
    cleanup();

    render(<ReviewDoc matchId="7" review={review({ lang: 'zh' })} lang="zh" onAsk={() => {}} runMeta={runMeta} />);
    const zhFooter = document.querySelector('footer.ag-usage')!;
    expect(zhFooter.textContent).toContain('输入 12.4k（缓存命中 9.1k，未命中 3.3k） · 输出 2.1k · 8 轮 · 18 次工具 · 1 次修订 · deepseek/deepseek-chat');
    expect(zhFooter.textContent).toContain('来源：模型接口统计（仅展示真实 token，不估算费用）');
    expect(zhFooter.textContent).toContain('首次生成');
    expect(zhFooter.textContent).toContain('事实修订');
    expect(zhFooter.textContent).not.toMatch(PRICE_RE);
  });

  it('never fabricates 0 cached when cache fields are null, and states unavailable when provider omitted usage', () => {
    show(review(), {
      runMeta: {
        model: 'openai/gpt-5',
        steps: 5,
        tool_calls: 10,
        repair_rounds: 0,
        usage_source: 'provider_usage',
        usage: { input: 8500, output: 1100, input_uncached: null, cache_read: null, cache_write: null, source: 'provider_usage' },
      },
    });
    const noCache = document.querySelector('footer.ag-usage')!;
    expect(noCache.textContent).toContain('8.5k in · 1.1k out · 5 steps · 10 tools · openai/gpt-5');
    expect(noCache.textContent).not.toContain('cached');
    expect(noCache.textContent).not.toContain('uncached');
    expect(noCache.textContent).not.toMatch(PRICE_RE);
    cleanup();

    render(
      <ReviewDoc
        matchId="7"
        review={review({ lang: 'zh' })}
        lang="zh"
        onAsk={() => {}}
        runMeta={{
          model: 'custom/model',
          steps: 4,
          tool_calls: 6,
          usage_source: null,
          usage: { input: 0, output: 0, input_uncached: null, cache_read: null, cache_write: null, source: null },
        }}
      />,
    );
    const unavailable = document.querySelector('footer.ag-usage')!;
    expect(unavailable.textContent).toContain('未返回 token 用量 · 4 轮 · 6 次工具 · custom/model');
    expect(unavailable.textContent).toContain('来源：模型接口未返回用量');
    expect(unavailable.textContent).not.toContain('输入 0');
    expect(unavailable.textContent).not.toMatch(PRICE_RE);
  });

  it('omits the usage footer cleanly without runMeta', () => {
    show(review());
    expect(document.querySelector('footer.ag-usage')).toBeNull();
  });

  it('auto-switches to the Tactical Map tab (#review-map) on clock jump, keeps game_plan unified in #review-turn, and linkifies clocks throughout the review', () => {
    const onJumpTime = vi.fn();
    show(review({
      highlights: [{
        title: 'Clutch Roar at 27:27',
        detail: 'Held for PA BKB.',
        evidence: [{ refs: ['cast:axe:call:1'], clock: '27:27', fact: '27:27 caught PA at 27:28.' }],
      }],
      findings: [
        finding(1, {
          title: 'Missed window at 19:00',
          actions: [{ when: 'At 19:30 power spike', do: 'Group at 19:30 instead.', why: 'Window opened at 19:00.' }],
        }),
        finding(2, {
          title: 'Caught at 30:40',
          actions: [{ when: 'Before 30:10', do: 'Back off at 30:10.', why: 'Avoided pickoff.' }],
        }),
      ],
      game_plan: {
        main_reason: 'team_play',
        why: 'Team stalled after 22:00 win.',
        tempo_check: [
          { phase: 'mid', should: 'Convert 20:00 spike.', actual: 'Lost fight at 25:00.', evidence: [{ refs: ['fights:x:1'], clock: '25:00', fact: 'Lost fight.' }] },
          { phase: 'late', should: 'Keep buyback.', actual: 'Fought at 30:40.', evidence: [{ refs: ['fights:x:2'], clock: '30:40', fact: 'Lost high ground.' }] },
        ],
        evidence: [],
      },
      blind_spots: ['Vision at 29:15 was not sampled.'],
    }), {
      onJumpTime,
      trackMap: <section id="tactical-map" className="ag-track">Map</section>,
    });

    // Unified game_plan root cause lives in #review-turn (no duplicated prose fold).
    expect(document.querySelector('#review-turn .pz-turn-why')!.textContent).toContain('Mostly the team, not you');
    expect(document.querySelector('#review-turn .pz-turn-why')!.textContent).toContain('Team stalled after 22:00 win.');

    // Legacy next_game_focus is not rendered in web UI; clocks in findings, actions, highlights, tempo_check, game_plan.why, and blind_spots linkify.
    expect(document.querySelector('.pz-slip')).toBeNull();
    expect(document.getElementById('review-focus')).toBeNull();
    for (const ck of ['27:27', '27:28', '19:00', '19:30', '30:40', '30:10', '22:00', '20:00', '29:15']) {
      expect(screen.getAllByRole('button', { name: `Jump to ${ck} on tactical map` }).length).toBeGreaterThanOrEqual(1);
    }

    // Clicking a clock automatically switches #review-deep to the Tactical Map tab (#review-map) and calls onJumpTime!
    fireEvent.click(screen.getByRole('button', { name: 'Jump to 20:00 on tactical map' }));
    expect(screen.getByRole('tab', { name: 'Tactical Map' }).getAttribute('aria-selected')).toBe('true');
    const mapSec = document.getElementById('review-map')!;
    expect(mapSec.contains(document.getElementById('tactical-map')!)).toBe(true);
    expect(onJumpTime).toHaveBeenCalledWith(1200);
  });

  it('FightStrip renders full-height transparent hit targets alongside bars, and ReviewDoc offers Replay / Map / Ask dual actions', async () => {
    const onAsk = vi.fn();
    const onJumpTime = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('ref=overview')) {
        return new Response(JSON.stringify({
          status: 'ok',
          ref: 'overview',
          kind: 'overview',
          names: {},
          record: {
            duration: { t: 2400 },
            turning_fight: { ref: 'fight:2' },
            fights: [
              { ref: 'fight:1', from: 900, to: 925, clock: '15:00', my_team_deaths: 1, enemy_deaths: 3, my_team_gold_lead_before: 1200 },
              { ref: 'fight:2', from: 1826, to: 1850, clock: '30:26', my_team_deaths: 4, enemy_deaths: 1, my_team_gold_lead_before: 2500 },
            ],
          },
        }), { status: 200 });
      }
      if (u.includes('/moment?')) {
        return new Response(JSON.stringify({
          status: 'ok', t: 1826, clock: '30:26', from: 1826, to: 1828, me: 'axe',
          heroes: [{ hero: 'axe', side: 'me' }],
          frames: [{ t: 1826, at: [[0, 0, 1]] }, { t: 1827, at: [[100, 0, 1]] }],
          deaths: [], box: { x: -1000, y: -1000, size: 2000 }, away: [], not_known: [],
          place: 'river_mid', place_name: 'river mid', names: { axe: 'Axe' }, icons: { axe: 'axe' },
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));

    show(review(), { onAsk, onJumpTime });
    const tray = await screen.findByText('Replay this fight');
    expect(tray).toBeTruthy();

    // Every FightStrip group has a full-height transparent hit rect and a visual bar rect.
    const hitRects = document.querySelectorAll('.ag-strip-fight .ag-strip-hit');
    const barRects = document.querySelectorAll('.ag-strip-fight .ag-strip-bar');
    expect(hitRects).toHaveLength(2);
    expect(barRects).toHaveLength(2);
    expect(hitRects[0].getAttribute('height')).toBe('132');

    // Turning fight (30:26) is active by default in the action tray.
    expect(document.querySelector('.ag-strip-tray-meta')!.textContent).toContain('30:26');

    // Clicking a different fight bar selects & highlights it in-place WITHOUT opening/hijacking Coach chat.
    fireEvent.click(document.querySelectorAll('.ag-strip-fight')[0]);
    expect(onAsk).not.toHaveBeenCalled();
    expect(document.querySelector('.ag-strip-tray-meta')!.textContent).toContain('15:00');
    expect(document.querySelectorAll('.ag-strip-fight')[0].classList.contains('is-selected')).toBe(true);

    // Select the turning fight back via bar click (still no chat hijack).
    fireEvent.click(document.querySelectorAll('.ag-strip-fight')[1]);
    expect(onAsk).not.toHaveBeenCalled();
    expect(document.querySelector('.ag-strip-tray-meta')!.textContent).toContain('30:26');

    // View on map jumps to the active fight timestamp.
    fireEvent.click(screen.getByRole('button', { name: 'View on map' }));
    expect(onJumpTime).toHaveBeenCalledWith(1826);

    // Explicit "Ask coach how to play it" sends the fight ref directly.
    fireEvent.click(screen.getByRole('button', { name: 'Ask coach how to play it' }));
    expect(onAsk).toHaveBeenCalledWith('the fight at 30:26', ['fight:2']);

    // Clicking Replay this fight opens inline MomentReplay.
    fireEvent.click(screen.getByRole('button', { name: 'Replay this fight' }));
    expect(await screen.findByRole('img', { name: 'The map from 30:26 to 30:28' })).toBeTruthy();

    // Standalone FightStrip bounds hit rects by neighboring midpoints so close fights never cover each other's bars.
    const onSelect = vi.fn();
    cleanup();
    render(
      <FightStrip
        fights={[
          { ref: 'fight:1', from: 600, to: 620, clock: '10:00', my_team_deaths: 1, enemy_deaths: 2 },
          { ref: 'fight:2', from: 660, to: 680, clock: '11:00', my_team_deaths: 2, enemy_deaths: 1 },
        ]}
        duration={3000}
        turn="fight:1"
        lang="en"
        onAsk={() => {}}
        onSelectFight={onSelect}
      />,
    );
    const closeHits = document.querySelectorAll('.ag-strip-fight .ag-strip-hit');
    const hit1Right = Number(closeHits[0].getAttribute('x')) + Number(closeHits[0].getAttribute('width'));
    const hit2Left = Number(closeHits[1].getAttribute('x'));
    expect(hit1Right).toBeLessThanOrEqual(hit2Left + 0.01);
    const bar1Center = Number(document.querySelectorAll('.ag-strip-fight .ag-strip-bar')[0].getAttribute('x')) + 6;
    expect(hit2Left).toBeGreaterThan(bar1Center);
    fireEvent.click(document.querySelectorAll('.ag-strip-fight')[0]);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('renders DraftBlueprintCard as the default first tab in #review-deep, highlighting the player first with all 5v5 roles', () => {
    const onAsk = vi.fn();
    const bpReview = review({
      hero: 'razor',
      lang: 'zh',
      draft_blueprint: {
        our_strengths: '沙王与杰奇洛团控足，剃刀抽攻克制物理核。',
        our_weaknesses: '对面双穿魔免硬控配合狙击手远程输出。',
        win_condition: '前中期推塔压节奏，团战双切入处理狙击手。',
        my_team_roles: [
          { hero: 'jakiro', job: '封路清墓碑。' },
          { hero: 'razor', job: '前排撑肉抽攻吸收第一波。' },
          { hero: 'weaver', job: '侧翼绕后切狙击手。' },
          { hero: 'sand_king', job: '反手跳大砸后排。' },
          { hero: 'pudge', job: '留肢解打断决斗救队友。' },
        ],
        enemy_roles: [
          { hero: 'sniper', job: '远距离架炮输出，需沙王和编织者切入。' },
          { hero: 'faceless_void', job: '时间结界先手，分散站位防全罩。' },
          { hero: 'legion_commander', job: '跳刀决斗抓单，警惕失踪抱团反打。' },
          { hero: 'rubick', job: '反手偷大，交大后立刻接小技能。' },
          { hero: 'undying', job: '墓碑消耗，优先拆墓碑。' },
        ],
        teamfight_steps: [
          '剃刀在队友跟进范围内顶前排吸收第一波控制。',
          '沙王与编织者后手切入处理狙击手。',
        ],
      },
    });
    render(
      <ReviewDoc
        matchId="9110803465"
        review={bpReview}
        lang="zh"
        onAsk={onAsk}
        heroImgs={{ razor: 'https://example.com/razor.png' }}
      />,
    );

    const summary = document.getElementById('review-summary')!;
    const bp = document.getElementById('review-blueprint')!;
    expect(summary).toBeTruthy();
    expect(bp).toBeTruthy();
    // Placed inside #review-deep (Tab 1: 5v5 Blueprint) after #review-summary.
    expect(Boolean(summary.compareDocumentPosition(bp) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(screen.getByRole('tab', { name: '5v5 阵容与团战蓝图' }).getAttribute('aria-selected')).toBe('true');

    // Player's hero (razor) is sorted first in my_team_roles and marked with .is-me + "你的职责".
    const allyItems = bp.querySelectorAll('.ag-bp-side.is-ally .ag-bp-role');
    const enemyItems = bp.querySelectorAll('.ag-bp-side.is-enemy .ag-bp-role');
    expect(allyItems).toHaveLength(5);
    expect(enemyItems).toHaveLength(5);
    expect(allyItems[0].classList.contains('is-me')).toBe(true);
    expect(allyItems[0].textContent).toContain('雷泽');
    expect(allyItems[0].textContent).toContain('你的职责');
    expect(bp.textContent).toContain('5v5 团战打法顺序');
    expect(Array.from(bp.querySelectorAll('.ag-bp-step-num')).map((e) => e.textContent)).toEqual(['01', '02']);

    fireEvent.click(within(bp).getByRole('button', { name: '围绕阵容与团战追问' }));
    expect(onAsk).toHaveBeenCalledWith('围绕阵容与团战追问', ['draft:razor']);

    // Reviews without draft_blueprint omit the blueprint tab cleanly.
    cleanup();
    show(review({ draft_blueprint: undefined }));
    expect(document.getElementById('review-blueprint')).toBeNull();
    expect(screen.queryByRole('tab', { name: '5v5 Blueprint' })).toBeNull();
  });
});

describe('ReviewDoc: Codex P2 regressions (checkup without board & real cross-tab map jump)', () => {
  it('keeps replay-backed CheckupCard accessible in a Benchmarks tab when scoreboard board is null', async () => {
    const requestedRefs: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      const ref = url.searchParams.get('ref') ?? '';
      requestedRefs.push(ref);
      if (ref === 'benchmark:axe') {
        return new Response(JSON.stringify({
          status: 'ok',
          ref: 'benchmark:axe',
          kind: 'benchmark',
          names: { axe: 'Axe' },
          record: {
            ref: 'benchmark:axe',
            hero: 'axe',
            position: 3,
            role_kind: 'offlane',
            cohort_scope: 'hero_position',
            cohort_found: true,
            compared_metrics: 1,
            benchmark_source: {
              patch: '7.42',
              bracket: 'from_40_to_59',
              min_sample: 30,
              games_scanned: 420,
              generated: '2026-12-01',
            },
            metrics: [
              {
                key: 'lh_10m',
                value: 52,
                direction: 'higher',
                benchmark: { n: 85, p25: 40, p50: 48, p75: 56 },
                band: 'p50_to_p75',
              },
            ],
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    render(<ReviewDoc matchId="999021" review={review()} lang="en" onAsk={() => {}} board={null} />);

    const deep = document.getElementById('review-deep') as HTMLElement;
    expect(deep).toBeTruthy();
    const tabs = within(deep).getAllByRole('tab');
    // 5v5 Blueprint stays first when board is null; Benchmarks fallback tab stays accessible after it.
    expect(tabs.map((tb) => tb.textContent)).toEqual(['5v5 Blueprint', 'Benchmarks']);

    fireEvent.click(within(deep).getByRole('tab', { name: 'Benchmarks' }));
    await waitFor(() => expect(requestedRefs).toContain('benchmark:axe'));
    expect(await within(deep).findByText('Hero & role checkup')).toBeTruthy();
    expect(within(deep).getByText('10:00 last hits')).toBeTruthy();

    // When degraded (no replay trace), board=null must not show an empty Benchmarks tab.
    cleanup();
    render(<ReviewDoc matchId="999021" review={review()} lang="en" onAsk={() => {}} board={null} degraded />);
    const degradedDeep = document.getElementById('review-deep') as HTMLElement;
    expect(within(degradedDeep).queryByRole('tab', { name: 'Benchmarks' })).toBeNull();
  });

  it('preserves focused clock window across cross-tab mount and subsequent jumps with real HeroTrackMap', async () => {
    const trackRequests: { from: string | null; to: string | null }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      if (url.pathname.endsWith('/track')) {
        const fromParam = url.searchParams.get('from');
        const toParam = url.searchParams.get('to');
        trackRequests.push({ from: fromParam, to: toParam });
        const fromNum = fromParam != null ? Number(fromParam) : 0;
        const toNum = toParam != null ? Number(toParam) : 2400;
        return new Response(JSON.stringify({
          status: 'ok',
          hero: 'axe',
          hero_name: 'Axe',
          side: 'me',
          from: fromNum,
          to: toNum,
          trace_start: 0,
          duration: 2400,
          heroes: [{ hero: 'axe', hero_name: 'Axe', side: 'me' }],
          segments: [{ from: fromNum, to: toNum, points: [[fromNum, 0, 0], [toNum, 1000, 1000]] }],
          breaks: [],
          heat: {
            grid_size: 20,
            bounds: { min_x: -8600, max_x: 8600, min_y: -8600, max_y: 8600, size: 17200 },
            max_seconds: 10,
            cells: [],
          },
          deaths: [],
          stats: {
            total_seconds: Math.max(1, toNum - fromNum),
            alive_sampled_seconds: Math.max(1, toNum - fromNum),
            dead_seconds: 0,
            missing_seconds: 0,
          },
          names: { axe: 'Axe' },
          icons: { axe: 'axe' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    const Harness: React.FC = () => {
      const mapRef = React.useRef<HeroTrackMapHandle>(null);
      return (
        <ReviewDoc
          matchId="999022"
          review={review({
            highlights: [{
              title: 'Key play at 20:00 and follow-up at 25:00',
              detail: 'Turned the fight at 20:00, then pushed at 25:00.',
              evidence: [{ refs: ['fights:axe:1'], clock: '20:00', fact: '20:00 fight.' }],
            }],
          })}
          lang="en"
          onAsk={() => {}}
          onJumpTime={(sec) => mapRef.current?.focusSecond(sec)}
          trackMap={<HeroTrackMap ref={mapRef} matchId="999022" hero="axe" lang="en" />}
        />
      );
    };

    render(<Harness />);
    // Map tab is initially inactive (5v5 Blueprint is Tab 1); zero track fetches yet.
    expect(screen.getByRole('tab', { name: '5v5 Blueprint' }).getAttribute('aria-selected')).toBe('true');
    expect(trackRequests).toHaveLength(0);

    // Click inline 20:00 clock link -> switches to Tactical Map and focuses 19:00–21:00 (1140..1260), NOT full game 0:00–40:00.
    const clockBtn = screen.getAllByRole('button', { name: /Jump to 20:00 on tactical map/ })[0];
    fireEvent.click(clockBtn);

    await waitFor(() => expect(trackRequests.at(-1)).toEqual({ from: '1140', to: '1260' }));
    expect(screen.getByRole('tab', { name: 'Tactical Map' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('19:00–21:00')).toBeTruthy();
    expect(screen.queryByText('0:00–40:00')).toBeNull();

    // Switch back to 5v5 Blueprint (unmounting HeroTrackMap) and trigger a second cross-tab jump (25:00 -> 24:00–26:00).
    fireEvent.click(screen.getByRole('tab', { name: '5v5 Blueprint' }));
    expect(screen.getByRole('tab', { name: '5v5 Blueprint' }).getAttribute('aria-selected')).toBe('true');

    const beforeSecondJump = trackRequests.length;
    fireEvent.click(screen.getAllByRole('button', { name: /Jump to 25:00 on tactical map/ })[0]);
    await waitFor(() => {
      expect(trackRequests.length).toBeGreaterThan(beforeSecondJump);
      expect(trackRequests.at(-1)).toEqual({ from: '1440', to: '1560' });
    });
    expect(screen.getByRole('tab', { name: 'Tactical Map' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByText('24:00–26:00')).toBeTruthy();
    expect(screen.queryByText('0:00–40:00')).toBeNull();
  });
});
