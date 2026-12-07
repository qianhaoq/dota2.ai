// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { PlayerCoachPanel } from './PlayerCoachPanel';
import type { RecentMatch } from './types';

let mockLang: 'en' | 'zh' | 'ru' | 'es' = 'zh';
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: mockLang, setLang: (next: any) => { mockLang = next; } }) }));

const BASE_TIME = 1_796_000_000;
function mkMatch(idx: number, overrides: Partial<RecentMatch> = {}): RecentMatch {
  return {
    match_id: 9100000800 - idx,
    start_time: BASE_TIME - (6 - idx) * 2_500,
    duration: 2_200,
    hero: { id: 44 + idx, en: `Hero${idx}`, zh: `英雄${idx}`, slug: `hero_${idx}`, icon: null },
    slot: 2,
    radiant: true,
    won: false,
    kda: [3, 10, 5],
    game_mode: 22,
    lobby_type: 7,
    mode: { en: 'All Pick', zh: '全英雄选择' },
    ranked: true,
    match_type: 'ranked',
    is_turbo: false,
    is_pve: false,
    is_standard_pvp: true,
    review_supported: true,
    gpm: 430,
    ...overrides,
  };
}

afterEach(() => {
  mockLang = 'zh';
  cleanup();
  vi.unstubAllGlobals();
});

describe('PlayerCoachPanel', () => {
  it('renders instant Layer A streak & exclusion strip, switches scopes, streams Layer B diagnosis with clickable replay links, and answers follow-up Q&A', async () => {
    const matches: RecentMatch[] = [
      mkMatch(0, { match_id: 9100000999, won: true, game_mode: 23, lobby_type: 0, ranked: false, match_type: 'turbo', is_turbo: true, is_standard_pvp: false }),
      mkMatch(1, { match_id: 9100000998, won: true, game_mode: 22, lobby_type: 4, ranked: false, match_type: 'pve', is_pve: true, is_standard_pvp: false }),
      ...Array.from({ length: 7 }, (_, i) => mkMatch(i, { match_id: 9100000800 - i })),
      mkMatch(20, { match_id: 9100000701, start_time: BASE_TIME - 50_000, won: true, lobby_type: 0, ranked: false, match_type: 'unranked', kda: [12, 2, 10], gpm: 650 }),
    ];

    const sseDiagnosis = [
      { step: { tool: 'player_dossier', args: { scope: 'ranked', analyzed_games: 7 } } },
      {
        status: 'ready',
        mode: 'diagnosis',
        model: 'gpt-5',
        review: {
          schema: 'dota2.ai/player-review@1',
          prompt_version: 1,
          scope: 'ranked',
          lang: 'zh',
          analyzed_games: 7,
          verdict: '天梯 7 连败主要由输后 10 分钟内连续秒排与阵亡激增驱动。',
          patterns: [{
            title: '输后秒排导致状态下滑',
            claim: '6 场输后 10 分钟内秒排全部落败。',
            evidence: [{ refs: ['player:sessions'], match_ids: [9100000800], fact: '输后 10 分钟内秒排 0 胜 6 负' }],
            actions: [{ when: '天梯连输 2 场时', do: '先休息 15 分钟再排', why: '避免情绪化连续开局' }],
          }],
          positives: [],
          next_session_plan: [{ when: '下一轮排位前', do: '固定 2 个拿手英雄', why: '减少英雄池发散' }],
          priority_matches: [{ match_id: 9100000800, hero: '英雄0', slot: 2, kda: [3, 10, 5], why: '连败最新局阵亡 10 次' }],
          blind_spots: ['无战争迷雾与语音数据。'],
        },
      },
      { done: true },
    ];
    const sseAsk = [
      { status: 'ok', mode: 'ask', text: '建议固定 2 个熟练度最高的英雄，不要每把换新英雄。', unverified: [] },
      { done: true },
    ];

    const fetchSpy = vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/dossier')) {
        return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
      }
      if (url.includes('/coach') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}'));
        const frames = body.mode === 'ask' ? sseAsk : sseDiagnosis;
        return new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const { rerender } = render(
      <MemoryRouter initialEntries={['/p/86745912']}>
        <Routes>
          <Route path="/p/:accountId" element={<PlayerCoachPanel accountId="86745912" recentMatches={matches} />} />
        </Routes>
      </MemoryRouter>,
    );

    // Layer A instant strip shows 7-game losing streak & excluded Turbo + PVE counts
    expect(screen.getByText('当前 7 连败')).toBeTruthy();
    expect(screen.getByText(/已自动排除 2 场非常规\/范围外对局/)).toBeTruthy();
    expect(screen.getByText(/1 场加速/)).toBeTruthy();
    expect(screen.getByText(/1 场人机\/PVE/)).toBeTruthy();

    // Switch to Ranked-only scope -> excludes the 1 Unranked win too (3 excluded total)
    fireEvent.click(screen.getByRole('button', { name: '仅看天梯' }));
    expect(screen.getByText(/已自动排除 3 场非常规\/范围外对局/)).toBeTruthy();

    // Click diagnosis CTA -> streams structured report with clickable /r/:matchId link
    fireEvent.click(screen.getByRole('button', { name: 'AI 诊断这波 7 连败问题在哪' }));
    expect(await screen.findByText(/天梯 7 连败主要由输后 10 分钟内连续秒排与阵亡激增驱动/)).toBeTruthy();
    const replayLink = screen.getByRole('link', { name: '打开单局深度复盘 →' });
    expect(replayLink.getAttribute('href')).toBe('/r/9100000800?p=2&lang=zh');

    // Follow-up Q&A works and forwards the displayed diagnosis as conversational context
    const askInput = screen.getByLabelText('继续追问你的近期对局');
    fireEvent.change(askInput, { target: { value: '我该缩减英雄池吗？' } });
    fireEvent.submit(askInput.closest('form')!);
    await waitFor(() => expect(screen.getByText(/建议固定 2 个熟练度最高的英雄/)).toBeTruthy());
    const askPost = fetchSpy.mock.calls.find(([u, init]) => {
      if (!String(u).includes('/coach') || init?.method !== 'POST') return false;
      return JSON.parse(String(init.body ?? '{}')).mode === 'ask';
    });
    expect(askPost).toBeTruthy();
    const askBody = JSON.parse(String(askPost![1]!.body));
    expect(askBody.diagnosis?.verdict).toContain('天梯 7 连败');
    expect(askBody.diagnosis?.priority_matches?.[0]?.match_id).toBe(9100000800);

    // Switching UI language from zh -> en immediately invalidates stale Chinese diagnosis & Q&A
    mockLang = 'en';
    rerender(
      <MemoryRouter initialEntries={['/p/86745912']}>
        <Routes>
          <Route path="/p/:accountId" element={<PlayerCoachPanel accountId="86745912" recentMatches={matches} />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => {
      expect(screen.queryByText(/天梯 7 连败主要由输后 10 分钟内连续秒排与阵亡激增驱动/)).toBeNull();
      expect(screen.queryByText(/建议固定 2 个熟练度最高的英雄/)).toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Diagnose this 7-game losing streak' })).toBeTruthy();
  });
});
