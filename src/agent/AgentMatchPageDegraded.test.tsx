// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { leaveIntent } from '../coach/reviewIntent';
import { AgentMatchPage } from './AgentMatchPage';
import { DemUploadCard } from './DemUploadCard';
import { EvidenceRecordView } from './EvidenceCard';
import { useMatchReviewMachine } from './useMatchReviewMachine';
import { createDegradedToolkit, degradedHeroes, resolveDegradedRef } from '../../lib/agent/matchJsonAdapter.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ui = vi.hoisted(() => ({ lang: 'en' }));
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: ui.lang, setLang: () => {} }) }));

const heroes = [
  { hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王', ru: 'Axe' },
  { hero: 'beastmaster', team: 'dire', hero_id: 38, en: 'Beastmaster', zh: '兽王', ru: 'Beastmaster' },
];

const board = {
  match: { patch: '7.42', duration: 2400 },
  players: [
    { slot: 0, radiant: true, kda: [4, 12, 14], hero: { id: 2, en: 'Axe', zh: '斧王', slug: 'axe', img: null } },
    { slot: 128, radiant: false, kda: [9, 11, 18], hero: { id: 38, en: 'Beastmaster', zh: '兽王', slug: 'beastmaster', img: null } },
  ],
};

function mockFetch(routes: Record<string, any>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const key = Object.keys(routes).find((k) => (/^\/api\/agent\/\d+$/.test(k) ? url === k : url.includes(k)));
    const body = key ? (typeof routes[key] === 'function' ? await routes[key](url, init) : routes[key]) : null;
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body ?? { code: 'not_found' }), {
      status: body ? (body.__status ?? 200) : 404,
      headers: { 'content-type': 'application/json' },
    });
  }));
  return calls;
}

const openPage = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/r/:matchId" element={<AgentMatchPage />} />
      <Route path="/" element={<p>home</p>} />
    </Routes>
  </MemoryRouter>,
);

afterEach(() => {
  ui.lang = 'en';
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage?.clear?.();
  window.localStorage?.clear?.();
});

describe('AgentMatchPage Phase 1 expired replay & OpenDota degraded UI', () => {
  it('checks replay_gone BEFORE rendering HeroPickerView when neither trace nor degraded_available exists', async () => {
    mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/api/agent/9035042364': {
        trace: false,
        degraded_available: false,
        model_configured: true,
        can_parse: true,
        heroes: [],
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      },
    });
    openPage('/r/9035042364?lang=en');

    expect(await screen.findByRole('heading', { name: /replay of this game is no longer available/i })).toBeTruthy();
    // Must NOT ask the visitor to pick a hero for a permanently gone unparsed match
    expect(screen.queryByRole('heading', { name: /who did you play/i })).toBeNull();
  });

  it('shows OpenDota degraded banner on HeroPickerView and exposes degraded Party Match Recap CTA when degraded_available=true', async () => {
    mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/api/agent/9035042364': {
        trace: false,
        degraded_available: true,
        model_configured: true,
        can_parse: true,
        heroes,
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      },
    });
    openPage('/r/9035042364?lang=en');

    expect(await screen.findByText(/OpenDota parsed match analysis only/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Beastmaster/i })).toBeTruthy();
    // P3-A: Party Match Recap is available in OpenDota degraded mode (using od:* tools only)
    expect(screen.getByRole('button', { name: /Party Match Recap/i })).toBeTruthy();
  });

  it('keeps a submitted question editable if only the match log survived, without sending it', async () => {
    const question = 'Could I have reached the carry before the stun?';
    const id = '9035042364';
    const calls = mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/review?': { status: 'none' },
      '/api/agent/9035042364': {
        trace: false, degraded_available: true, model_configured: true, heroes, can_parse: true,
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      },
    });
    const state = leaveIntent({ kind: 'match', id, question, hero: 'beastmaster' });
    render(<MemoryRouter initialEntries={[{ pathname: '/r/' + id, search: '?lang=en&hero=beastmaster', state }]}>
      <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
    </MemoryRouter>);
    const box = await screen.findByDisplayValue(question) as HTMLTextAreaElement;
    expect(box.closest('aside')?.textContent).toMatch(/where you stood/i);
    expect(calls.filter(c=>c.init?.method==='POST')).toHaveLength(0);
    fireEvent.change(box,{ target:{ value:'When did we lose the gold lead?' } });
    expect(box.value).toBe('When did we lose the gold lead?');
    expect(calls.filter(c=>c.init?.method==='POST')).toHaveLength(0);
  });

  it('shows only matching scoreboard data when the roster has missing hero IDs or a failed portrait', async () => {
    const [axe, beast] = board.players;
    mockFetch({
      '/api/agent/9035042364/scoreboard': {
        match: board.match,
        players: [
          { ...axe, hero: { id: null, slug: 'unknown' } },
          { ...beast, hero: { ...beast.hero, id: null, img: '/broken.webp' } },
        ],
      },
      '/api/agent/9035042364': {
        trace: true, model_configured: true, can_parse: false,
        heroes: heroes.map(h => ({ ...h, hero_id: null })), parse: { status: 'ready' },
      },
    });
    openPage('/r/9035042364?lang=en');
    const selected = await screen.findByRole('button', { name: /Beastmaster.*9 \/ 11 \/ 18/ });
    expect(screen.getByRole('button', { name: 'Axe' }).textContent).not.toContain('4 / 12');
    expect(screen.queryByText('Victory')).toBeNull();
    const image = selected.querySelector('img')!;
    fireEvent.error(image);
    expect(selected.querySelector('img')?.getAttribute('src')).toBe('/renders/beastmaster.webp');
  });

  it('renders ReviewDoc degraded banner and hides Tactical Map / Checkup / MomentReplay on degraded reviews', async () => {
    ui.lang = 'zh';
    mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/api/agent/9035042364': {
        trace: false,
        degraded_available: true,
        model_configured: true,
        can_parse: true,
        heroes,
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      },
      '/review?': {
        status: 'ready',
        source_mode: 'opendota_parsed_only',
        prompt_version: 120,
        verification: { dropped: 0 },
        review: {
          schema: 'dota2.ai/deep-review@1',
          match_id: 9035042364,
          hero: 'beastmaster',
          lang: 'zh',
          source_mode: 'opendota_parsed_only',
          verdict: '这是一场基于 OpenDota 解析数据的宏观复盘。',
          highlights: [],
          findings: [
            {
              title: '中期节奏偏慢',
              claim: '中期推塔转化不足。',
              evidence: [{ refs: ['od:overview'], fact: 'OpenDota 建筑记录。' }],
              fix: '建立优势后优先控盾推塔。',
            },
          ],
          chapters: [
            {
              topic: 'laning',
              title: '对线期',
              analysis: '10 分钟经济和补刀平稳。',
              evidence: [{ refs: ['od:lane:beastmaster'], fact: 'OpenDota 10 分钟面板。' }],
            },
            {
              topic: 'midgame',
              title: '中期节奏',
              analysis: '团战后缺少推塔衔接。',
              evidence: [{ refs: ['od:economy:beastmaster'], fact: 'OpenDota 经济曲线。' }],
            },
          ],
          blind_spots: ['本局 Valve .dem 录像已过期（>14 天），仅基于 OpenDota 解析数据生成降级复盘。'],
        },
      },
    });
    openPage('/r/9035042364?hero=beastmaster&lang=zh');

    expect(await screen.findByText(/Valve 官方 \.dem 录像已过期——本复盘仅基于 OpenDota 解析数据/)).toBeTruthy();
    expect(screen.getByText(/这是一场基于 OpenDota 解析数据的宏观复盘/)).toBeTruthy();
    // Tactical map nav button & track map must NOT appear on degraded review
    expect(screen.queryByRole('button', { name: /战术地图/ })).toBeNull();
    // Party Match Recap tab must NOT appear on degraded review
    expect(screen.queryByRole('tab', { name: /开黑复盘局/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /开黑复盘局/ })).toBeNull();
  });

  it('renders resolved degraded evidence records (od:fight, od:item, od:lane, od:overview) in EvidenceRecordView without throwing', () => {
    const parsedMatch = JSON.parse(readFileSync(join(process.cwd(), 'src/fixtures/match9035042364.parsed.json'), 'utf8'));
    const hero = degradedHeroes(parsedMatch)[0].hero;
    const kit = createDegradedToolkit(parsedMatch, hero, { lang: 'en' })!;
    const itemRef = kit.runTool('item_analysis', { hero }).item_timeline.items[0].ref;
    const refs = ['od:overview', 'od:fight:1', `od:lane:${hero}`, itemRef];
    for (const ref of refs) {
      const resolved = resolveDegradedRef(parsedMatch, ref, { hero, lang: 'en' });
      expect(resolved).toBeTruthy();
      expect(resolved!.kind.startsWith('od_')).toBe(true);
      const { container, unmount } = render(<EvidenceRecordView data={resolved as any} lang="en" />);
      expect(container.querySelector('.ag-rec')).toBeTruthy();
      unmount();
    }
  });

  it('clears pending review intent when availability polling transitions from running to replay_gone + degraded_available without auto-POSTing a degraded review', async () => {
    vi.useFakeTimers();
    let availPolls = 0;
    let reviewPosts = 0;
    const calls = mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/prepare': () => ({ status: 'running', stage: 'locating' }),
      '/review?': () => (reviewPosts > 0 ? { status: 'running', source_mode: 'opendota_parsed_only', steps: [] } : { status: 'none' }),
      '/review': (_u: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          reviewPosts += 1;
          return { status: 'running', source_mode: 'opendota_parsed_only', steps: [] };
        }
        return null;
      },
      '/api/agent/9035042364': () => {
        availPolls += 1;
        if (availPolls === 1) {
          return { trace: false, degraded_available: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } };
        }
        if (availPolls === 2) {
          return { trace: false, degraded_available: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'running', stage: 'locating' } };
        }
        return {
          trace: false,
          degraded_available: true,
          model_configured: true,
          can_parse: true,
          heroes,
          parse: { status: 'failed', reason: 'replay_gone', final: true },
        };
      },
    });

    const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
      <MemoryRouter initialEntries={['/r/9035042364?hero=beastmaster&lang=en']}>
        {children}
      </MemoryRouter>
    );
    const { result } = renderHook(() => useMatchReviewMachine('9035042364', 'en'), { wrapper });

    // Initial availability & scoreboard load
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.avail?.parse?.status).toBe('none');
    expect(result.current.heroKey).toBe('beastmaster');

    // User clicks "Review my game" -> POST /prepare returns running -> first loadAvail confirms running
    await act(async () => {
      await result.current.go();
    });
    expect(result.current.intent).toBe(true);
    expect(result.current.parsing).toBe(true);
    expect(reviewPosts).toBe(0);

    // Next scheduled availability poll (2500ms) reports replay_gone + degraded_available: true
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2600);
    });
    // Flush subsequent GET /review? status check and any effects
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });

    expect(availPolls).toBeGreaterThanOrEqual(3);
    expect(result.current.degradedAvailable).toBe(true);
    expect(result.current.state).toEqual({ status: 'none' });
    // Intent must be cleared so no automatic POST /review is sent and the user leaves the waiting screen
    expect(result.current.intent).toBe(false);
    expect(result.current.waitShown).toBe(false);
    expect(reviewPosts).toBe(0);
    expect(calls.filter((c) => c.url.includes('/review') && c.init?.method === 'POST')).toHaveLength(0);

    // Only after the user explicitly clicks the degraded review action does POST /review fire
    await act(async () => {
      await result.current.go();
    });
    expect(reviewPosts).toBe(1);
    expect(calls.filter((c) => c.url.includes('/review') && c.init?.method === 'POST')).toHaveLength(1);
  });

  it('mounts DemUploadCard on expired dead-end and degraded banner ONLY when can_upload_dem is true', async () => {
    mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/api/agent/9035042364': {
        trace: false,
        degraded_available: false,
        model_configured: true,
        can_parse: true,
        can_upload_dem: true,
        heroes: [],
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      },
    });
    openPage('/r/9035042364?lang=en');
    expect(await screen.findByRole('button', { name: /Choose \.dem file/i })).toBeTruthy();

    cleanup();
    mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/api/agent/9035042364': {
        trace: false,
        degraded_available: true,
        model_configured: true,
        can_parse: true,
        can_upload_dem: true,
        heroes,
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      },
    });
    openPage('/r/9035042364?lang=en');
    expect(await screen.findByText(/OpenDota parsed match analysis only/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Choose \.dem file/i })).toBeTruthy();
  });

  it('invalidates a loaded degraded review and fetches full-replay review state when availability upgrades to trace: true', async () => {
    let hasFullTrace = false;
    let reviewGets = 0;
    mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/api/agent/9035042364/review?': () => {
        reviewGets += 1;
        if (!hasFullTrace) {
          return {
            status: 'ready',
            source_mode: 'opendota_parsed_only',
            review: {
              schema: 'dota2.ai/deep-review@1',
              lang: 'en',
              source_mode: 'opendota_parsed_only',
              verdict: 'Cached degraded verdict.',
              findings: [],
              chapters: [],
              blind_spots: [],
            },
          };
        }
        return {
          status: 'none',
        };
      },
      '/api/agent/9035042364': () => (
        hasFullTrace
          ? { trace: true, degraded_available: false, model_configured: true, can_parse: true, heroes, parse: { status: 'none' } }
          : { trace: false, degraded_available: true, model_configured: true, can_parse: true, can_upload_dem: true, heroes, parse: { status: 'failed', reason: 'replay_gone', final: true } }
      ),
    });

    const wrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
      <MemoryRouter initialEntries={['/r/9035042364?hero=beastmaster&lang=en']}>
        {children}
      </MemoryRouter>
    );
    const { result } = renderHook(() => useMatchReviewMachine('9035042364', 'en'), { wrapper });

    await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
    expect(result.current.hasTrace).toBe(false);
    expect(result.current.state?.status).toBe('ready');
    expect((result.current.state as any)?.source_mode).toBe('opendota_parsed_only');
    expect(reviewGets).toBe(1);

    // Simulate .dem upload finishing and triggering availability refresh
    hasFullTrace = true;
    await act(async () => {
      await result.current.refreshAvailability();
    });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });

    expect(result.current.hasTrace).toBe(true);
    expect(reviewGets).toBe(2);
    expect(result.current.state).toEqual({ status: 'none' });
  });

  it('DemUploadCard handles HTTP 409 already_parsed / parse_running from /upload-url without sending a PUT to undefined', async () => {
    const xhrOpen = vi.fn();
    class FakeXhr {
      upload: Record<string, any> = {};
      open = xhrOpen;
      setRequestHeader = vi.fn();
      send = vi.fn();
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr as any);

    // 1) 409 already_parsed (`status: 'ready'`)
    mockFetch({
      '/api/agent/9035042364/upload-url': { __status: 409, code: 'already_parsed', status: 'ready', error: 'Match already has a parsed replay trace' },
    });
    const onUploaded1 = vi.fn();
    const { container } = render(<DemUploadCard matchId="9035042364" lang="en" onUploaded={onUploaded1} />);
    const input1 = container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array(2048)], '9035042364.dem', { type: 'application/octet-stream' });
    await act(async () => {
      fireEvent.change(input1, { target: { files: [file] } });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(xhrOpen).not.toHaveBeenCalled();
    expect(onUploaded1).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Replay verified! Switching to full \.dem review/i)).toBeTruthy();

    // 2) 409 parse_running (`status: 'running'`) shows running message (not "Replay verified!") and skips PUT
    cleanup();
    mockFetch({
      '/api/agent/9035042364/upload-url': { __status: 409, code: 'parse_running', status: 'running', error: 'A replay parse is already running for this match' },
    });
    const onUploaded2 = vi.fn();
    const { container: c2 } = render(<DemUploadCard matchId="9035042364" lang="en" onUploaded={onUploaded2} />);
    const input2 = c2.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(input2, { target: { files: [file] } });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(xhrOpen).not.toHaveBeenCalled();
    expect(onUploaded2).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Replay parsing is already in progress/i)).toBeTruthy();
  });
});
