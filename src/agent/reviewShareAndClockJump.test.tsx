// @vitest-environment jsdom
import React, { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { formatReviewShareCard, splitClockSegments } from './reviewShareCard';
import { ShareBar } from './ShareBar';
import { ReviewDoc } from './ReviewDoc';
import { HeroTrackMap, type HeroTrackMapHandle } from './HeroTrackMap';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import type { DeepReview } from './api';

const trackEventMock = vi.fn();
vi.mock('../services/analytics', () => ({
  trackEvent: (...args: unknown[]) => trackEventMock(...args),
}));

const sampleReview = (lang: 'en' | 'zh' | 'ru' = 'zh'): DeepReview => ({
  schema: 'dota2.ai/deep-review@1',
  match_id: 9100904020,
  hero: 'beastmaster',
  lang,
  verdict: lang === 'zh' ? '30:40 关键团战前被抓直接丢盾。' : 'Picked off at 30:40 right before Roshan.',
  highlights: [
    {
      title: lang === 'zh' ? '对线期压制到位' : 'Strong lane pressure',
      detail: lang === 'zh' ? '0-10:00 控线稳定并在 8:15 拿到击杀。' : 'Held lane 0-10:00 and scored a kill at 8:15.',
      evidence: [],
    },
  ],
  findings: [
    {
      title: lang === 'zh' ? '大招与黑皇杖脱节' : 'Roar & BKB mismatch',
      claim: lang === 'zh' ? '在 30:40 与 48:20 两次阵亡前未开黑皇杖。' : 'Died at 30:40 and 48:20 without using BKB.',
      fix: lang === 'zh' ? '看到敌方核心切入先交黑皇杖再吼。' : 'Pop BKB before committing Roar.',
      evidence: [],
    },
  ],
  next_game_focus: {
    title: lang === 'zh' ? '先开黑皇杖再吼人' : 'BKB before Roar',
    cue: lang === 'zh' ? '敌方核心进场瞬间' : 'When enemy core jumps in',
    action: lang === 'zh' ? '立刻先按黑皇杖' : 'Activate BKB first',
    why: lang === 'zh' ? '避免被反手秒杀' : 'Prevents getting burst before stun',
    check_domain: 'fight_positioning_and_spells',
  },
  chapters: [
    {
      topic: 'midgame',
      title: lang === 'zh' ? '中期团战' : 'Midgame fights',
      analysis: lang === 'zh' ? '27:27 吼进黑皇杖后，30:40 再次落单。' : 'After 27:27 Roar, caught solo at 30:40.',
      evidence: [],
    },
  ],
  blind_spots: [],
});

describe('PR-22: splitClockSegments', () => {
  it('extracts valid Dota 2 clocks including pre-horn and CJK surroundings while rejecting false positives', () => {
    expect(splitClockSegments('在30:40阵亡，于-0:35抢符。')).toEqual([
      { kind: 'text', text: '在' },
      { kind: 'clock', text: '30:40', sec: 1840 },
      { kind: 'text', text: '阵亡，于' },
      { kind: 'clock', text: '-0:35', sec: -35 },
      { kind: 'text', text: '抢符。' },
    ]);

    // Range dash `0-10:00` keeps `0-` as plain text and matches positive `10:00`
    expect(splitClockSegments('0-10:00 补刀稳定')).toEqual([
      { kind: 'text', text: '0-' },
      { kind: 'clock', text: '10:00', sec: 600 },
      { kind: 'text', text: ' 补刀稳定' },
    ]);

    // Out-of-bounds negative clocks (-1:45, -0:00) stay plain text and NEVER flip to positive clocks
    expect(splitClockSegments('Invalid -1:45 and -0:00 stay text')).toEqual([
      { kind: 'text', text: 'Invalid -1:45 and -0:00 stay text' },
    ]);

    // URLs, hh:mm:ss timestamps, version prefixes, decimals, and >180:00 stay plain text; sentence period is allowed
    const mixed = 'See https://dota2.ai/r/10:20, 12:34:56, v1:05, 2:15.5, 181:00, and real 2:15. End.';
    expect(splitClockSegments(mixed)).toEqual([
      { kind: 'text', text: 'See https://dota2.ai/r/10:20, 12:34:56, v1:05, 2:15.5, 181:00, and real ' },
      { kind: 'clock', text: '2:15', sec: 135 },
      { kind: 'text', text: '. End.' },
    ]);
  });
});

describe('PR-22: formatReviewShareCard & ShareBar summary copy', () => {
  beforeEach(() => {
    trackEventMock.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('formats zh/en/ru summary cards strictly from verified review fields and respects omitted URL', () => {
    const zhCard = formatReviewShareCard(sampleReview('zh'), {
      matchId: '9100904020',
      lang: 'zh',
      heroName: '兽王',
      url: 'https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh',
    });
    expect(zhCard).toContain('Dota 2 复盘战报 · 兽王（#9100904020）');
    expect(zhCard).toContain('核心结论：30:40 关键团战前被抓直接丢盾。');
    expect(zhCard).toContain('做得好的：');
    expect(zhCard).toContain('核心改进：');
    expect(zhCard).toContain('改法：看到敌方核心切入先交黑皇杖再吼。');
    expect(zhCard).toContain('下局练习课题：先开黑皇杖再吼人');
    expect(zhCard).toContain('完整复盘：https://dota2.ai/r/9100904020?hero=beastmaster&lang=zh');

    const dshCard = formatReviewShareCard(sampleReview('en'), {
      matchId: '9100904020',
      lang: 'en',
      heroName: 'Beastmaster',
      won: false,
      kda: [3, 11, 14],
      durationSec: 2551,
      url: null,
    });
    expect(dshCard).toContain('Dota 2 Review · Beastmaster (#9100904020) · Loss · 3/11/14 · 42:31');
    expect(dshCard).not.toContain('http');

    const zhMetaCard = formatReviewShareCard(sampleReview('zh'), {
      matchId: '9100904020',
      lang: 'zh',
      heroName: '兽王',
      won: true,
      kda: [9, 2, 18],
      durationSec: 2105,
      url: null,
    });
    expect(zhMetaCard).toContain('Dota 2 复盘战报 · 兽王（#9100904020） · 胜利 · 9/2/18 · 35:05');
  });

  it('copies battle summary card on web and tracks report_shared target=summary, and uses textarea fallback when clipboard refuses', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

    render(
      <ShareBar
        matchId="9100904020"
        hero="beastmaster"
        heroName="兽王"
        lang="zh"
        review={sampleReview('zh')}
      />,
    );

    const btn = screen.getByRole('button', { name: '复制复盘战报' });
    fireEvent.click(btn);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain('Dota 2 复盘战报 · 兽王（#9100904020）');
    expect(writeText.mock.calls[0][0]).toContain('/r/9100904020?');
    expect(trackEventMock).toHaveBeenCalledWith('report_shared', {
      target: 'summary',
      method: 'copy',
      matchId: '9100904020',
    });

    // Clipboard failure shows multi-line <textarea readOnly> fallback
    writeText.mockRejectedValueOnce(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: '战报已复制' }));
    const textarea = await screen.findByRole('textbox');
    expect(textarea.tagName).toBe('TEXTAREA');
    expect((textarea as HTMLTextAreaElement).value).toContain('Dota 2 复盘战报 · 兽王');
  });

  it('omits public dota2.ai URL when copying summary inside DSH host runtime and uses localized heroName for DSH discuss prompt', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const discussed: Array<{ text: string }> = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const resetRuntime = configureDota2AiRuntime({
      surface: 'dsh',
      onDiscussInHost: (p) => { discussed.push(p); },
    });
    try {
      render(
        <ShareBar
          matchId="9100904020"
          hero="beastmaster"
          heroName="兽王"
          lang="zh"
          review={sampleReview('zh')}
          won={false}
          kda={[3, 11, 14]}
          durationSec={2551}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: '复制复盘战报' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0][0]).toContain('Dota 2 复盘战报 · 兽王（#9100904020） · 失利 · 3/11/14 · 42:31');
      expect(writeText.mock.calls[0][0]).not.toContain('dota2.ai/r/');

      fireEvent.click(screen.getByRole('button', { name: '发送到 DSH 会话' }));
      expect(discussed[0]?.text).toContain('（兽王）');
      expect(discussed[0]?.text).not.toContain('beastmaster');
    } finally {
      resetRuntime();
    }
  });
});

describe('PR-22: ReviewDoc inline clock jump → HeroTrackMap.focusSecond', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps plain text when onJumpTime is omitted, and opens HeroTrackMap around ±60s (even >40m before duration loads) when wired', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/track')) {
        return new Response(JSON.stringify({
          match_id: 9100904020,
          hero: 'beastmaster',
          hero_name: 'Beastmaster',
          duration: 3200,
          from: 2840,
          to: 2960,
          heroes: [{ hero: 'beastmaster', hero_name: 'Beastmaster', side: 'me' }],
          names: { beastmaster: 'Beastmaster' },
          segments: [],
          breaks: [],
          deaths: [],
          heat: { grid: 24, bounds: { min_x: -8600, min_y: -8600, size: 17200 }, max_seconds: 0, cells: [] },
          stats: { window_seconds: 120, alive_seconds: 0, dead_seconds: 0, missing_seconds: 120 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    // Without onJumpTime: zero .ag-clock-jump buttons
    const rPlain = render(
      <ReviewDoc matchId="9100904020" review={sampleReview('en')} lang="en" onAsk={() => {}} />,
    );
    expect(rPlain.container.querySelectorAll('.ag-clock-jump')).toHaveLength(0);
    rPlain.unmount();

    // Wired to HeroTrackMap ref
    const Harness: React.FC = () => {
      const ref = useRef<HeroTrackMapHandle>(null);
      return (
        <ReviewDoc
          matchId="9100904020"
          review={sampleReview('en')}
          lang="en"
          onAsk={() => {}}
          onJumpTime={(sec) => ref.current?.focusSecond(sec)}
          trackMap={<HeroTrackMap ref={ref} matchId="9100904020" hero="beastmaster" lang="en" collapsible />}
        />
      );
    };

    render(<Harness />);
    // Click 48:20 (2900s > default 2400s fallback) while map is still collapsed -> must request from=2840&to=2960!
    const jumpBtn = screen.getByRole('button', { name: 'Jump to 48:20 on tactical map' });
    fireEvent.click(jumpBtn);

    await waitFor(() => {
      const trackCall = fetchMock.mock.calls.find(([u]) => String(u).includes('/track'));
      expect(trackCall).toBeDefined();
      expect(String(trackCall![0])).toContain('from=2840');
      expect(String(trackCall![0])).toContain('to=2960');
    });
  });
});
