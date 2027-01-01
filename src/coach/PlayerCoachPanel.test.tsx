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
    duration: 2_800,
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

describe('PlayerCoachPanel v2', () => {
  it('renders clean in-game Layer A strip (zero queue/hero-spread/death-delta chips), switches scopes, streams Layer B win_playbook & root_causes, and answers follow-up Q&A', async () => {
    const matches: RecentMatch[] = [
      mkMatch(0, { match_id: 9100000999, won: true, game_mode: 23, lobby_type: 0, ranked: false, match_type: 'turbo', is_turbo: true, is_standard_pvp: false }),
      mkMatch(1, { match_id: 9100000998, won: true, game_mode: 22, lobby_type: 4, ranked: false, match_type: 'pve', is_pve: true, is_standard_pvp: false }),
      ...Array.from({ length: 7 }, (_, i) => mkMatch(i, { match_id: 9100000800 - i })),
      mkMatch(20, { match_id: 9100000701, start_time: BASE_TIME - 50_000, duration: 2_100, won: true, lobby_type: 0, ranked: false, match_type: 'unranked', kda: [12, 2, 10], gpm: 650 }),
    ];

    const sseDiagnosis = [
      { step: { tool: 'player_dossier', args: { scope: 'ranked', analyzed_games: 7, cached_replays: 4 } } },
      { step: { tool: 'inspect_match_replay', args: { match_id: 9100000800 } } },
      {
        status: 'ready',
        mode: 'diagnosis',
        model: 'gpt-5',
        review: {
          schema: 'dota2.ai/player-review@2',
          prompt_version: 3,
          scope: 'ranked',
          lang: 'zh',
          analyzed_games: 7,
          data_depth: 'replay',
          verdict: '三号位 10 分钟补刀与中期黑皇杖节点偏晚，加上 30 分钟后无买活阵亡是这波 7 连败的核心局内根因。',
          root_causes: [{
            title: '前 20 分钟发育断层拖慢跳刀与黑皇杖',
            claim: '三号位前 10 分钟补刀落后导致首件核心装晚点，中期无黑皇杖进场被控制链打断。',
            evidence: [{ refs: ['player:replay_diagnostics'], match_ids: [9100000800], fact: '跳刀 23 分钟成型，后期无买活阵亡偏高' }],
            fix: { when: '10:00 后首件核心装差 1000 金内', do: '优先收危险线与野区刷出黑皇杖再带队先手', why: '补齐减益免疫窗口才能吃住第一轮控制', items: ['blink', 'black_king_bar'] },
          }],
          win_playbook: [
            { stage: 'midgame_items', title: '黑皇杖成型前不强开正面先手', when: '10:00–25:00', do: '先刷出闪烁匕首与黑皇杖再找优势团', why: '关键装齐备后进场容错翻倍', items: ['blink', 'black_king_bar'] },
            { stage: 'closing_buyback', title: '30 分钟后留足买活再接肉山团', when: '30:00 后关键团前', do: '预留买活钱并赢团立刻推塔', why: '防止把局拖到 45 分钟后无买活被一波' },
          ],
          working_strengths: [{
            title: '30–45 分钟推进节奏扎实',
            detail: '胜局能在中期直接把团战优势转成拆塔。',
            evidence: [{ refs: ['player:duration'], fact: '30–45 分钟胜率更高' }],
          }],
          priority_matches: [{ match_id: 9100000800, hero: '英雄0', slot: 2, kda: [3, 10, 5], why: '跳刀与黑皇杖节点晚点代表局' }],
          blind_spots: ['录像不包含战争迷雾与队内语音。'],
        },
      },
      { done: true },
    ];
    const sseAsk = [
      { step: { tool: 'hero_playbook_reference', args: { hero: 'primal_beast', pos: 3 } } },
      { status: 'ok', mode: 'ask', text: '玩三号位先保证前 10 分钟补刀并把黑皇杖提前到第二件核心装。', unverified: [] },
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

    // Layer A instant strip shows 7-game losing streak, duration split & exclusions, and ZERO meta-trivia chips
    expect(screen.getByText('当前 7 连败')).toBeTruthy();
    expect(screen.getByText(/30–45m 胜率 100% · 45m\+ 0%/)).toBeTruthy();
    expect(screen.queryByText(/秒排/)).toBeNull();
    expect(screen.queryByText(/用了.*个英雄/)).toBeNull();
    expect(screen.queryByText(/场均阵亡/)).toBeNull();
    expect(screen.getByText(/已自动排除 2 场非常规\/范围外对局/)).toBeTruthy();

    // Switch to Ranked-only scope -> excludes the 1 Unranked win too (3 excluded total)
    fireEvent.click(screen.getByRole('button', { name: '仅看天梯' }));
    expect(screen.getByText(/已自动排除 3 场非常规\/范围外对局/)).toBeTruthy();

    // Click diagnosis CTA -> streams win_playbook & root_causes with clickable /r/:matchId link
    fireEvent.click(screen.getByRole('button', { name: '看看这 7 局怎么输的' }));
    expect(await screen.findByText(/三号位 10 分钟补刀与中期黑皇杖节点偏晚/)).toBeTruthy();
    expect(screen.getByText('怎么打才能赢：局内执行打法')).toBeTruthy();
    expect(screen.getByText('黑皇杖成型前不强开正面先手')).toBeTruthy();
    expect(screen.getByText('前 20 分钟发育断层拖慢跳刀与黑皇杖')).toBeTruthy();
    const replayLink = screen.getByRole('link', { name: '打开单局深度复盘 →' });
    expect(replayLink.getAttribute('href')).toBe('/r/9100000800?p=2&lang=zh');

    // Follow-up Q&A works and forwards the displayed v2 diagnosis as conversational context
    const askInput = screen.getByLabelText('继续追问具体英雄、阶段或打法怎么赢');
    fireEvent.change(askInput, { target: { value: '三号位怎么打才能赢？' } });
    fireEvent.submit(askInput.closest('form')!);
    await waitFor(() => expect(screen.getByText(/把黑皇杖提前到第二件核心装/)).toBeTruthy());
    const askPost = fetchSpy.mock.calls.find(([u, init]) => {
      if (!String(u).includes('/coach') || init?.method !== 'POST') return false;
      return JSON.parse(String(init.body ?? '{}')).mode === 'ask';
    });
    expect(askPost).toBeTruthy();
    const askBody = JSON.parse(String(askPost![1]!.body));
    expect(askBody.diagnosis?.verdict).toContain('7 连败');
    expect(askBody.diagnosis?.win_playbook?.[0]?.stage).toBe('midgame_items');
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
      expect(screen.queryByText(/三号位 10 分钟补刀与中期黑皇杖节点偏晚/)).toBeNull();
      expect(screen.queryByText(/把黑皇杖提前到第二件核心装/)).toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Review these 7 losses' })).toBeTruthy();
  });

  it('keeps local match data and reports a personal limit from a streamed error exactly once',async()=>{
    const fetchSpy=vi.fn(async(input:string,_init?:RequestInit)=>{
      if(input.includes('/dossier')) return Response.json({},{status:404});
      return new Response('data: {"error":"caller_daily_cap","retryAfterSec":300}\n\ndata: {"done":true}\n\n',{
        headers:{'content-type':'text/event-stream'},
      });
    });
    vi.stubGlobal('fetch',fetchSpy);
    const matches=Array.from({length:3},(_,i)=>mkMatch(i,{match_id:9100000900-i}));
    render(<MemoryRouter><PlayerCoachPanel accountId="86745912" recentMatches={matches}/></MemoryRouter>);
    fireEvent.click(screen.getByRole('button',{name:'看看这 3 局怎么输的'}));
    const warning=await screen.findByRole('alert');
    expect(warning.textContent).toContain('今天的免费玩家分析次数已用完');
    expect(warning.querySelector('time')).toBeTruthy();
    expect(screen.getByRole('button',{name:'重新诊断'})).toBeTruthy();
    expect(fetchSpy.mock.calls.map(([url,init])=>[url.split('?')[0],init?.method??'GET'])).toEqual([
      ['/api/agent/players/86745912/dossier','GET'],
      ['/api/agent/players/86745912/coach','POST'],
    ]);
  });

  it('shows live progress with elapsed timer and inline retry button on failure, then succeeds on retry', async () => {
    const matches: RecentMatch[] = Array.from({ length: 3 }, (_, i) => mkMatch(i, { match_id: 9100000900 - i }));
    let attempt = 0;
    const fetchSpy = vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/dossier')) {
        return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
      }
      if (url.includes('/coach') && init?.method === 'POST') {
        attempt += 1;
        if (attempt === 1) {
          const errFrames = [
            { step: { tool: 'player_dossier', args: { scope: 'standard', analyzed_games: 3, cached_replays: 0 } } },
            { error: 'unverified' },
            { done: true },
          ];
          return new Response(errFrames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''), {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        const okFrames = [
          { step: { tool: 'player_dossier', args: { scope: 'standard', analyzed_games: 3, cached_replays: 0 } } },
          {
            status: 'ready',
            mode: 'diagnosis',
            model: 'deepseek-flash',
            review: {
              schema: 'dota2.ai/player-review@2',
              prompt_version: 4,
              scope: 'standard',
              lang: 'zh',
              analyzed_games: 3,
              data_depth: 'summary_only',
              verdict: '重试后成功生成诊断方案。',
              root_causes: [{
                title: '中期防御装偏晚',
                claim: '近 3 场均 GPM 430。',
                evidence: [{ refs: ['player:overview'], match_ids: [9100000900], fact: '均 GPM 430' }],
                fix: { when: '10:00 后', do: '优先做黑皇杖', why: '避免被先手秒杀' },
              }],
              win_playbook: [{ stage: 'midgame_items', title: '先出黑皇杖', when: '10:00 后', do: '补黑皇杖再接团', why: '保证团战输出' }],
              working_strengths: [],
              priority_matches: [],
              blind_spots: ['录像不包含战争迷雾。'],
            },
          },
          { done: true },
        ];
        return new Response(okFrames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);

    render(
      <MemoryRouter initialEntries={['/p/86745912']}>
        <Routes>
          <Route path="/p/:accountId" element={<PlayerCoachPanel accountId="86745912" recentMatches={matches} />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: '看看这 3 局怎么输的' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('本次跨场诊断未能完成，请重试。')).toBeTruthy();

    // Click inline retry button right inside the error alert
    fireEvent.click(screen.getByRole('button', { name: '重新诊断' }));
    expect(await screen.findByText('重试后成功生成诊断方案。')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
