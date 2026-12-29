// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/review/schema.js';
import { GROK_BOT_URL } from '../coach/accessSnippets';
import { AgentMatchPage } from './AgentMatchPage';
import { askAgent } from './api';

const ui = vi.hoisted(() => ({ lang: 'en' as 'en' | 'zh' | 'ru' }));
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: ui.lang, setLang: () => {} }) }));
import {
  BYOK_HEADER,
  byokHeaders,
  clearAllLocalByokReviews,
  clearByokKey,
  deleteLocalByokReview,
  getByokKey,
  getByokPersist,
  isValidDeepSeekKey,
  loadLocalByokReview,
  maskByokKey,
  saveLocalByokReview,
  setByokKey,
} from './byokStore';
import type { ReviewState } from './api';

// Construct synthetic key programmatically so gitleaks secret scanning never flags test fixtures.
const VALID_KEY = ['sk', 'local', '0'.repeat(16), '7890'].join('-');
const MATCH = '9100904020';
const heroes = [
  { hero: 'beastmaster', team: 'radiant', hero_id: 38, en: 'Beastmaster', zh: '兽王' },
  { hero: 'phantom_assassin', team: 'dire', hero_id: 44, en: 'Phantom Assassin', zh: '幻影刺客' },
];
const sampleReview = {
  schema: 'dota2.ai/deep-review@1',
  match_id: 9100904020,
  hero: 'beastmaster',
  lang: 'en' as const,
  verdict: 'Save Primal Roar for Phantom Assassin BKB.',
  highlights: [],
  findings: [
    {
      title: 'Hold Roar for BKB',
      claim: 'You used Roar before PA jumped.',
      actions: [{ when: 'Before PA commits BKB', do: 'Wait until she commits BKB.', why: 'Primal Roar is your only BKB-piercing disable.' }],
      evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 roared through BKB' }],
    },
  ],
  game_plan: {
    main_reason: 'your_play' as const,
    why: 'Roar timing decided the midgame fights.',
    tempo_check: [
      { phase: 'mid' as const, should: 'Hold Roar for PA BKB.', actual: '27:27 roared through BKB.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 roared through BKB' }] },
      { phase: 'late' as const, should: 'Convert won fights.', actual: 'Fights stalled.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 roared through BKB' }] },
    ],
    evidence: [],
  },
  blind_spots: ['Replay has no vision data.'],
};
const sampleReady: Extract<ReviewState, { status: 'ready' }> = {
  status: 'ready',
  byok: true,
  model: 'deepseek-chat',
  prompt_version: DEEP_REVIEW_PROMPT_VERSION,
  review: sampleReview,
  verification: { repaired: false, dropped: 0 },
  tool_calls: 4,
  steps: 2,
};

function renderPage(url: string, lang: 'en' | 'zh' | 'ru' = 'en') {
  ui.lang = lang;
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/r/:matchId" element={<AgentMatchPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const sseResponse = (frames: object[]) =>
  new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  clearByokKey();
  clearAllLocalByokReviews();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('byokStore browser-local storage & privacy boundaries', () => {
  it('stores key in sessionStorage by default, supports opt-in localStorage persistence, masks display, and hides header in DSH', () => {
    expect(isValidDeepSeekKey(VALID_KEY)).toBe(true);
    expect(isValidDeepSeekKey('bad-key')).toBe(false);
    expect(maskByokKey(VALID_KEY)).toBe('sk-••••7890');
    expect(maskByokKey(VALID_KEY)).not.toContain('browserlocal');

    expect(setByokKey(VALID_KEY, false)).toBe(true);
    expect(getByokKey()).toBe(VALID_KEY);
    expect(getByokPersist()).toBe(false);
    expect(window.sessionStorage.getItem('dota2ai.byok.deepseek.key.v1')).toBe(VALID_KEY);
    expect(window.localStorage.getItem('dota2ai.byok.deepseek.key.v1')).toBeNull();
    expect(byokHeaders()).toEqual({ [BYOK_HEADER]: VALID_KEY });

    // Inside DSH surface, byokHeaders() never attaches the browser key.
    const restore = configureDota2AiRuntime({ surface: 'dsh' });
    try {
      expect(byokHeaders()).toEqual({});
    } finally {
      restore();
    }

    // Opt-in persistence moves key to localStorage and clears sessionStorage.
    expect(setByokKey(VALID_KEY, true)).toBe(true);
    expect(getByokPersist()).toBe(true);
    expect(window.localStorage.getItem('dota2ai.byok.deepseek.key.v1')).toBe(VALID_KEY);
    expect(window.sessionStorage.getItem('dota2ai.byok.deepseek.key.v1')).toBeNull();

    clearByokKey();
    expect(getByokKey()).toBeNull();
    expect(window.localStorage.getItem('dota2ai.byok.deepseek.key.v1')).toBeNull();
    expect(window.sessionStorage.getItem('dota2ai.byok.deepseek.key.v1')).toBeNull();
  });

  it('caches BYOK reviews strictly in browser localStorage with bounded LRU and delete support', () => {
    for (let i = 1; i <= 25; i++) {
      saveLocalByokReview({ matchId: String(1000 + i), hero: 'beastmaster', lang: 'en' }, sampleReady);
    }
    // Oldest 5 evicted (LRU cap 20).
    expect(loadLocalByokReview({ matchId: '1001', hero: 'beastmaster', lang: 'en' })).toBeNull();
    expect(loadLocalByokReview({ matchId: '1005', hero: 'beastmaster', lang: 'en' })).toBeNull();
    const kept = loadLocalByokReview({ matchId: '1025', hero: 'beastmaster', lang: 'en' });
    expect(kept).toMatchObject({ status: 'ready', byok: true });

    deleteLocalByokReview({ matchId: '1025', hero: 'beastmaster', lang: 'en' });
    expect(loadLocalByokReview({ matchId: '1025', hero: 'beastmaster', lang: 'en' })).toBeNull();
  });

  it('supports allowlisted multi-provider BYOK headers (OpenRouter / Zhipu) including startReviewByok while rejecting unsupported providers', async () => {
    const { BYOK_KEY_HEADER, BYOK_MODEL_REQ_HEADER, BYOK_PROVIDER_REQ_HEADER, setByokConfig } = await import('./byokStore');
    const { startReviewByok } = await import('./api');
    const ZHIPU_KEY = ['1234567890abcdef', 'ZzYyXxWw1234'].join('.');
    expect(setByokConfig({ provider: 'openai', key: VALID_KEY }, false)).toBe(false);
    expect(setByokConfig({ provider: 'gemini', key: VALID_KEY }, false)).toBe(false);
    expect(setByokConfig({ provider: 'zhipu', model: 'glm-4.5', key: ZHIPU_KEY }, false)).toBe(true);
    expect(byokHeaders()).toEqual({
      [BYOK_KEY_HEADER]: ZHIPU_KEY,
      [BYOK_PROVIDER_REQ_HEADER]: 'zhipu',
      [BYOK_MODEL_REQ_HEADER]: 'glm-4.5',
    });

    const seenHeaders: Array<Record<string, string>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_input: any, init?: RequestInit) => {
      seenHeaders.push((init?.headers ?? {}) as Record<string, string>);
      return sseResponse([sampleReady, { done: true }]);
    }));
    await startReviewByok(MATCH, { hero: 'beastmaster', lang: 'en' }, ZHIPU_KEY, {
      onStep: () => {},
      onReady: () => {},
      onError: () => {},
    });
    expect(seenHeaders[0][BYOK_KEY_HEADER]).toBe(ZHIPU_KEY);
    expect(seenHeaders[0][BYOK_PROVIDER_REQ_HEADER]).toBe('zhipu');
    expect(seenHeaders[0][BYOK_MODEL_REQ_HEADER]).toBe('glm-4.5');

    clearByokKey();
    expect(byokHeaders()).toEqual({});
  });
});

describe('AgentMatchPage caller_daily_cap + Web DeepSeek BYOK flow', () => {
  const intent='dota2ai.review-intent.'+MATCH+'.beastmaster';
  const blocked=()=>Response.json({status:'unavailable',reason:'model_out_of_credit',retry_in_sec:240},{status:503});
  const bindTransport=(respond:()=>Promise<Response>|Response)=>{
    const posts:string[]=[];
    vi.stubGlobal('fetch',vi.fn(async(input:string,init?:RequestInit)=>{
      const url=String(input);
      if(url.includes('/api/events')) return new Response(null,{status:204});
      if(url.includes('/review') && init?.method==='POST'){
        posts.push(url.includes('/review/byok')?'own':'site');
        return respond();
      }
      if(url.includes('/review?')) return Response.json({status:'none'});
      if(url.includes('/api/agent/'+MATCH)) return Response.json({trace:true,model_configured:true,can_parse:false,byok_supported:true,heroes});
      return Response.json({code:'not_found'},{status:404});
    }));
    return posts;
  };

  it('retires a blocked request before a language change or a key change can resubmit it',async()=>{
    const posts=bindTransport(blocked);
    renderPage('/r/'+MATCH+'?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button',{name:'Review my game'}));
    expect((await screen.findByRole('alert')).textContent).toContain("The site's model has insufficient credit.");
    expect(sessionStorage.getItem(intent)).toBeNull();
    act(()=>{setByokKey(VALID_KEY,false);});
    cleanup();
    renderPage('/r/'+MATCH+'?hero=beastmaster&lang=zh','zh');
    expect(await screen.findByRole('button',{name:'开始复盘'})).toBeTruthy();
    expect(posts).toEqual(['site']);
  });

  it('a late refusal clears only its original hero even after leaving the seat',async()=>{
    let refuse!:(r:Response)=>void;
    const posts=bindTransport(()=>new Promise(resolve=>{refuse=resolve;}));
    renderPage('/r/'+MATCH+'?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button',{name:'Review my game'}));
    await waitFor(()=>expect(posts).toEqual(['site']));
    fireEvent.click(screen.getByRole('button',{name:'Change hero'}));
    await screen.findByRole('button',{name:/Phantom Assassin/});
    const other='dota2ai.review-intent.'+MATCH+'.phantom_assassin';
    sessionStorage.setItem(other,'1');
    await act(async()=>{refuse(Response.json({code:'caller_daily_cap',retryAfterSec:3600},{status:429}));});
    expect(sessionStorage.getItem(intent)).toBeNull();
    expect(sessionStorage.getItem(other)).toBe('1');
    act(()=>{setByokKey(VALID_KEY,false);});
    fireEvent.click(screen.getByRole('button',{name:/Beastmaster/}));
    await screen.findByRole('button',{name:'Review my game'});
    expect(posts).toEqual(['site']);
  });

  it('never spends a newly configured key on a resumable site request',async()=>{
    sessionStorage.setItem(intent,'1');
    setByokKey(VALID_KEY,false);
    const posts=bindTransport(()=>sseResponse([{error:'byok_insufficient_balance'},{done:true}]));
    renderPage('/r/'+MATCH+'?hero=beastmaster&lang=en');
    await screen.findByRole('button',{name:'Review my game'});
    await waitFor(()=>expect(sessionStorage.getItem(intent)).toBeNull());
    const submit=screen.getByRole('button',{name:'Review my game'});
    expect(posts).toEqual([]);
    expect(sessionStorage.getItem(intent)).toBeNull();
    expect(submit.isConnected).toBe(true);
    fireEvent.click(submit);
    await waitFor(()=>expect(posts).toEqual(['own']));
    expect((await screen.findByRole('alert')).textContent).toContain('Your model account is out of credit.');
    expect(posts).toEqual(['own']);
  });

  it('shows a new rate limit after credit refusal and cannot switch the wait to a paid request',async()=>{
    let tries=0;
    const posts=bindTransport(()=>++tries===1 ? blocked() :
      Response.json({code:'rate_limited',retryAfterSec:1},{status:429}));
    renderPage('/r/'+MATCH+'?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button',{name:'Review my game'}));
    await screen.findByText("The site's model has insufficient credit.");
    fireEvent.click(screen.getByRole('button',{name:'Try again'}));
    await screen.findByText(/0:01/);
    expect(screen.queryByText("The site's model has insufficient credit.")).toBeNull();
    act(()=>{setByokKey(VALID_KEY,false);});
    await waitFor(()=>expect(sessionStorage.getItem(intent)).toBeNull(),{timeout:3000});
    expect(posts).toEqual(['site','site']);
  });

  it('shows inline BYOK panel on caller_daily_cap, streams /review/byok with X-DeepSeek-Api-Key, saves locally, and reloads from browser storage', async () => {
    const byokRequests: { url: string; headers: HeadersInit | undefined }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/events')) return new Response(null, { status: 204 });
      if (url.includes('/api/match/')) return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
      if (url.includes('/evidence')) return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
      if (url.includes('/review/byok')) {
        byokRequests.push({ url, headers: init?.headers });
        return sseResponse([
          { step: { tool: 'ability_audit', args: { hero: 'beastmaster' } } },
          sampleReady,
          { done: true },
        ]);
      }
      if (url.includes('/review?')) {
        return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/review') && init?.method === 'POST') {
        return new Response(JSON.stringify({ code: 'caller_daily_cap', retryAfterSec: 40000 }), {
          status: 429,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes(`/api/agent/${MATCH}`)) {
        return new Response(
          JSON.stringify({ trace: true, model_configured: true, can_parse: false, byok_supported: true, heroes }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));

    renderPage(`/r/${MATCH}?hero=beastmaster&lang=en`);
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));

    // 1. Caller daily cap message and OwnModelCallout with inline BYOK form + DSH + Grok Bot + CLI/MCP appear.
    const alert = await screen.findByRole('alert');
    expect(alert.querySelector('strong')?.textContent).toBe("You've used today's free reviews.");
    expect(alert.textContent).not.toContain('2 free');
    expect(Math.abs(Date.parse(alert.querySelector('time')!.dateTime)-Date.now()-40_000_000)).toBeLessThan(5_000);
    const callout = document.querySelector('.om-callout') as HTMLElement;
    expect(callout).not.toBeNull();
    expect(callout.querySelector('details')?.open).toBe(false);
    fireEvent.click(within(callout).getByText('Other ways to continue'));
    expect(callout.querySelector('details')?.open).toBe(true);
    expect(within(callout).getByText('Your provider may charge for use.')).toBeTruthy();
    expect(within(callout).getByRole('link', { name: /Use Grok Bot/ }).getAttribute('href')).toBe(GROK_BOT_URL);
    expect(within(callout).getByRole('link', { name: /Set up DSH/ }).getAttribute('href')).toBe('/developers#ways-dsh');
    expect(within(callout).getByRole('link', { name: /CLI \/ MCP/ }).getAttribute('href')).toBe('/developers#ways');
    const input = within(callout).getByLabelText('Use your own DeepSeek API key');
    fireEvent.change(input, { target: { value: VALID_KEY } });
    fireEvent.click(within(callout).getByRole('button', { name: 'Save & run' }));

    // 2. Streams /review/byok with X-DeepSeek-Api-Key header, renders local BYOK badge, and does NOT persist auto-resume intent.
    expect(await screen.findByText('Save Primal Roar for Phantom Assassin BKB.')).toBeTruthy();
    expect(screen.getByText('Local BYOK · Your DeepSeek Key')).toBeTruthy();
    expect(byokRequests).toHaveLength(1);
    const hdrs = byokRequests[0].headers as Record<string, string>;
    expect(hdrs[BYOK_HEADER]).toBe(VALID_KEY);
    // Stored in sessionStorage by default (not localStorage), and no review-intent key persisted for BYOK.
    expect(window.sessionStorage.getItem('dota2ai.byok.deepseek.key.v1')).toBe(VALID_KEY);
    expect(window.localStorage.getItem('dota2ai.byok.deepseek.key.v1')).toBeNull();
    expect(window.sessionStorage.getItem(`dota2ai.review-intent.${MATCH}.beastmaster`)).toBeNull();

    // 3. Remounting loads the saved local BYOK review even though server GET /review returns status: 'none'.
    cleanup();
    renderPage(`/r/${MATCH}?hero=beastmaster&lang=en`);
    expect(await screen.findByText('Save Primal Roar for Phantom Assassin BKB.')).toBeTruthy();
    expect(screen.getByText('Local BYOK · Your DeepSeek Key')).toBeTruthy();

    // 4. Clicking "Delete local review" removes browser cache and returns to start view.
    fireEvent.click(screen.getByRole('button', { name: 'Delete local review' }));
    expect(await screen.findByRole('button', { name: 'Review my game' })).toBeTruthy();
    expect(loadLocalByokReview({ matchId: MATCH, hero: 'beastmaster', lang: 'en', sourceMode: 'trace' })).toBeNull();
  });

  it('hides BYOK controls and ignores local BYOK review cache inside DSH surface', async () => {
    saveLocalByokReview({ matchId: MATCH, hero: 'beastmaster', lang: 'en', sourceMode: 'trace' }, sampleReady);
    const restore = configureDota2AiRuntime({ surface: 'dsh' });
    try {
      vi.stubGlobal('fetch', vi.fn(async (input: any) => {
        const url = String(input);
        if (url.includes('/api/events')) return new Response(null, { status: 204 });
        if (url.includes('/review?')) return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (url.includes(`/api/agent/${MATCH}`)) {
          return new Response(
            JSON.stringify({ trace: true, model_configured: true, can_parse: false, byok_supported: true, heroes }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
      }));
      renderPage(`/r/${MATCH}?hero=beastmaster&lang=en`);
      expect(await screen.findByRole('button', { name: 'Review my game' })).toBeTruthy();
      expect(screen.queryByText('Use my DeepSeek API key')).toBeNull();
      expect(screen.queryByText('Local BYOK · Your DeepSeek Key')).toBeNull();
    } finally {
      restore();
    }
  });

  it('falls back cleanly to site review and chat when server disables BYOK even if a key is saved in the browser', async () => {
    setByokKey(VALID_KEY, false);
    const postUrls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/events')) return new Response(null, { status: 204 });
      if (init?.method === 'POST') postUrls.push(url);
      if (url.includes('/review?')) return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.includes('/review') && init?.method === 'POST') {
        return new Response(JSON.stringify({ status: 'running', steps: [] }), { status: 202, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes(`/api/agent/${MATCH}`)) {
        // Server has AGENT_BYOK_ENABLED=0 (byok_supported omitted).
        return new Response(
          JSON.stringify({ trace: true, model_configured: true, can_parse: false, heroes }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));

    renderPage(`/r/${MATCH}?hero=beastmaster&lang=en`);
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(postUrls.some((u) => u.endsWith('/review'))).toBe(true));
    expect(postUrls.some((u) => u.includes('/review/byok'))).toBe(false);

    // Also verify askAgent strips X-DeepSeek-Api-Key and retries once on 501 byok_not_enabled.
    const chatHeaders: Array<Record<string, string>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_input: any, init?: RequestInit) => {
      const h = (init?.headers ?? {}) as Record<string, string>;
      chatHeaders.push({ ...h });
      if (h[BYOK_HEADER]) {
        return new Response(JSON.stringify({ code: 'byok_not_enabled' }), { status: 501, headers: { 'content-type': 'application/json' } });
      }
      return sseResponse([{ text: 'Site fallback answer', unverified: [] }, { done: true }]);
    }));
    const texts: string[] = [];
    await askAgent(MATCH, { hero: 'beastmaster', lang: 'en', question: 'hi', history: [] }, {
      onStep: () => {},
      onText: (t) => texts.push(t),
      onError: () => {},
    });
    expect(chatHeaders).toHaveLength(2);
    expect(chatHeaders[0][BYOK_HEADER]).toBe(VALID_KEY);
    expect(chatHeaders[1][BYOK_HEADER]).toBeUndefined();
    expect(texts).toEqual(['Site fallback answer']);
  });

  it('prefers newer local BYOK review over server stale_version or failed status', async () => {
    saveLocalByokReview({ matchId: MATCH, hero: 'beastmaster', lang: 'en', sourceMode: 'trace' }, sampleReady);
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/api/events')) return new Response(null, { status: 204 });
      if (url.includes('/review?')) {
        return new Response(
          JSON.stringify({
            status: 'ready',
            stale_version: true,
            prompt_version: DEEP_REVIEW_PROMPT_VERSION - 5,
            latest_prompt_version: DEEP_REVIEW_PROMPT_VERSION,
            review: { ...sampleReview, verdict: 'Old stale server verdict' },
            verification: { repaired: false, dropped: 0 },
            model: 'deepseek-chat',
            tool_calls: 2,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes(`/api/agent/${MATCH}`)) {
        return new Response(
          JSON.stringify({ trace: true, model_configured: true, can_parse: false, byok_supported: true, heroes }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));

    renderPage(`/r/${MATCH}?hero=beastmaster&lang=en`);
    expect(await screen.findByText('Save Primal Roar for Phantom Assassin BKB.')).toBeTruthy();
    expect(screen.getByText('Local BYOK · Your DeepSeek Key')).toBeTruthy();
  });

  it('survives SecurityError thrown by window.sessionStorage / localStorage getters', () => {
    const origSession = Object.getOwnPropertyDescriptor(window, 'sessionStorage');
    const origLocal = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'sessionStorage', { configurable: true, get() { throw new DOMException('Blocked', 'SecurityError'); } });
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('Blocked', 'SecurityError'); } });
    try {
      expect(getByokKey()).toBeNull();
      expect(getByokPersist()).toBe(false);
      expect(byokHeaders()).toEqual({});
      expect(loadLocalByokReview({ matchId: MATCH, hero: 'beastmaster', lang: 'en', sourceMode: 'trace' })).toBeNull();
      expect(() => setByokKey(VALID_KEY, false)).not.toThrow();
      expect(() => saveLocalByokReview({ matchId: MATCH, hero: 'beastmaster', lang: 'en', sourceMode: 'trace' }, sampleReady)).not.toThrow();
      expect(() => clearByokKey()).not.toThrow();
    } finally {
      if (origSession) Object.defineProperty(window, 'sessionStorage', origSession);
      if (origLocal) Object.defineProperty(window, 'localStorage', origLocal);
    }
  });

  it('lets saving a BYOK key immediately bypass a site-model temporary 429/503 cooldown', async () => {
    let byokCalled = 0;
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/events')) return new Response(null, { status: 204 });
      if (url.includes('/review/byok') && init?.method === 'POST') {
        byokCalled += 1;
        return sseResponse([
          { status: 'ready', byok: true, review: sampleReview, verification: { repaired: false, dropped: 0 }, model: 'deepseek-chat', tool_calls: 2 },
          { done: true },
        ]);
      }
      if (url.includes('/review') && init?.method === 'POST') {
        // Temporary site-model 503 with short 120s cooldown (installs a site wait).
        return new Response(
          JSON.stringify({ code: 'busy', error: 'Site model busy', retryAfterSec: 120 }),
          { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '120' } },
        );
      }
      if (url.includes('/review?')) return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.includes(`/api/agent/${MATCH}`)) {
        return new Response(
          JSON.stringify({ trace: true, model_configured: true, can_parse: false, byok_supported: true, heroes }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404 });
    }));

    renderPage(`/r/${MATCH}?hero=beastmaster&lang=en`);
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));

    // Site-model 503 installs a site cooldown AND renders the BYOK callout.
    const input = await screen.findByPlaceholderText('sk-...');
    fireEvent.change(input, { target: { value: VALID_KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'Save & run' }));

    // BYOK launches immediately without waiting out the 120s site cooldown!
    expect(await screen.findByText('Save Primal Roar for Phantom Assassin BKB.')).toBeTruthy();
    expect(byokCalled).toBe(1);
  });
});
