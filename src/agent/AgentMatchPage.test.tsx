// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { setByokKey, BYOK_HEADER } from './byokStore';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AgentMatchPage, DOWNLOAD_RETRY, journeyStep, PARSE_STALL_RECOVERY, REPLAY_NOT_READY } from './AgentMatchPage';
import { stepLabel } from './ChatRail';
import { buildingLabel } from './EvidenceCard';

const ui = vi.hoisted(() => ({ lang: 'en' }));
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: ui.lang, setLang: () => {} }) }));

const heroes = [
  { hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' },
  { hero: 'beastmaster', team: 'dire', hero_id: 38, en: 'Beastmaster', zh: '兽王' },
];
const review = {
  schema: 'dota2.ai/deep-review@1', match_id: 9100904020, hero: 'beastmaster', lang: 'en',
  verdict: 'The roar was never kept for Phantom Assassin.',
  findings: [{
    title: 'Roar on the wrong target',
    claim: 'Three of ten went to Axe.',
    evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: 'Roared into her BKB; stunned 3.4 s.' }],
    actions: [{ when: 'Phantom Assassin pops Black King Bar', do: 'Keep it for her.', why: 'Primal Roar pierces debuff immunity.' }],
  }],
  game_plan: {
    main_reason: 'your_play',
    why: 'Roar was spent on non-carry targets during Phantom Assassin BKB windows.',
    tempo_check: [
      { phase: 'early', should: 'Hit early Aghanim\'s timing.', actual: 'Completed Aghanim\'s at 16:48.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: 'Roared into her BKB; stunned 3.4 s.' }] },
      { phase: 'mid', should: 'Hold Primal Roar for Phantom Assassin.', actual: 'Spent early Roars on frontline Axe instead of PA.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: 'Roared into her BKB; stunned 3.4 s.' }] },
    ],
  },
  blind_spots: ['Vision.'],
};
const board = { match: { patch: '7.42' }, players: [{ slot: 0, radiant: true, kda: [4, 12, 14], hero: { id: 2, en: 'Axe', zh: '斧王', slug: 'axe', img: null } }, { slot: 1, radiant: false, kda: [9, 11, 18], account_id: 77, hero: { id: 38, en: 'Beastmaster', zh: '兽王', slug: 'beastmaster', img: null } }] };
const cast = { status: 'ok', ref: 'cast:beastmaster:primal_roar:6', kind: 'cast', names: { phantom_assassin: 'Phantom Assassin', sven: 'Sven' }, record: { clock: '27:27', target: 'phantom_assassin', target_hp: { hp: 1980, max_hp: 1980 }, target_spell_immune: true, target_stunned_seconds: 3.4, allies_within_1300: ['sven'], enemies_within_1300: ['phantom_assassin'], deaths_within_12s: [{ hero: 'phantom_assassin', side: 'enemy', dt: 10.8 }] } };
const overview = { status: 'ok', ref: 'overview', kind: 'overview', names: {}, record: { duration: { t: 2551 }, fights: [{ ref: 'fight:11', from: 1826, to: 1848, clock: '30:26–30:48', my_team_deaths: 5, enemy_deaths: 3, my_team_gold_lead_before: -745, my_team_gold_lead_2min_after: -4298 }], turning_fight: { ref: 'fight:11', clock: '30:26–30:48' } } };

type Handler = (url: string, init?: RequestInit) => any;
// Events leave by beacon, as in a browser, so they are not among the page's own requests.
const beacons: Promise<any>[] = [];
const events = async () => Promise.all(beacons);
const readBlob = (b: Blob) => new Promise<string>((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(b); });
beforeEach(() => { (navigator as any).sendBeacon = (_url: string, body: Blob) => { beacons.push(readBlob(body).then((t) => JSON.parse(t))); return true; }; });
afterEach(() => { delete (navigator as any).sendBeacon; beacons.length = 0; });

function mockFetch(routes: Record<string, Handler | any>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const key = Object.keys(routes).find((k) => (/^\/api\/agent\/\d+$/.test(k) ? url === k : url.includes(k)));
    const body = key ? await (typeof routes[key] === 'function' ? routes[key](url, init) : routes[key]) : null;
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body ?? { code: 'not_found' }), { status: body ? (body.__status ?? 200) : 404, headers: { 'content-type': 'application/json' } });
  }));
  return calls;
}
const sse = (frames: object[]) => new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const page = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /><Route path="/" element={<p>home</p>} /></Routes>
  </MemoryRouter>,
);

afterEach(() => { ui.lang = 'en'; cleanup(); vi.unstubAllGlobals(); window.sessionStorage.clear(); window.localStorage.clear(); });

describe('AgentMatchPage', () => {
  it('no parsed replay yet: the roster comes from the scoreboard, and one click runs replay → parse → review', async () => {
    let polls = 0; let started = 0;
    const calls = mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      'ref=deaths': { status: 'ok', ref: 'deaths:beastmaster', kind: 'deaths', names: { phantom_assassin: 'Phantom Assassin' }, record: { deaths_total: 2, killed_by: { phantom_assassin: 2 }, deaths_where: { in_a_fight: ['8:27'], outside_fights: ['0:47'] } } },
      '/prepare': () => ({ status: 'running', stage: 'locating' }),
      '/review?': () => (started ? { status: 'running', steps: [{ tool: 'match_overview', args: {} }] } : { status: 'none' }),
      '/review': (_u: string, init?: RequestInit) => { if (init?.method === 'POST') { started += 1; return { status: 'running', steps: [] }; } return null; },
      // First the parse is running; two polls later the trace is there.
      '/api/agent/9100904020': () => { polls += 1; return polls <= 1 ? { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } } : polls === 2 ? { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'running', stage: 'extracting' } } : { trace: true, model_configured: true, can_parse: true, heroes }; },
    });
    page('/r/9100904020?lang=en');
    fireEvent.click(await screen.findByRole('button', { name: /Beastmaster/ }));
    expect(await screen.findByRole('heading', { name: 'Review this game' })).toBeTruthy();
    // Nothing that costs a download or a model call has started on its own.
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Review my game' }));
    expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
    await waitFor(() => expect(document.querySelector('.ag-journey li.is-live strong')?.textContent).toBe('Read the replay'));
    // No replay parsed yet: none of the replay's facts to show, and none asked for — but the match record is
    // there already, so the scoreboard is on the waiting screen from the start, outside the progress region.
    expect(document.querySelector('.ag-wait')).toBeNull();
    const boardWhileParsing = screen.getByRole('region', { name: 'Scoreboard' });
    expect(boardWhileParsing.closest('[role="status"]')).toBeNull();
    expect(document.querySelector('.ag-state')!.compareDocumentPosition(boardWhileParsing) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(calls.some((c) => c.url.includes('ref=deaths'))).toBe(false);
    // The trace arrives: the review starts without a second click.
    await waitFor(() => expect(started).toBe(1), { timeout: 8000 });
    expect(await screen.findByText('Reading the whole game', {}, { timeout: 8000 })).toBeTruthy();
    // While the review is written: the reader's own deaths from the parsed replay, outside the progress region.
    const wait = (await screen.findByRole('heading', { level: 2, name: 'While the coach reads the replay: your 2 deaths' })).closest('section')!;
    expect(Array.from(wait.querySelectorAll('.ag-wait-clock')).map((e) => e.textContent)).toEqual(['0:47', '8:27']);
    expect(wait.closest('[role="status"]')).toBeNull();
    // Still there while the review is written, after the deaths.
    expect(wait.compareDocumentPosition(screen.getByRole('region', { name: 'Scoreboard' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(calls.filter((c) => c.url.includes('/prepare'))).toHaveLength(1);
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/review') && c.init?.method === 'POST')!.init!.body))).toEqual({ hero: 'beastmaster', lang: 'en' });
  }, 20000);

  it('the reader\'s "go" outlives a parse that died: on return it is started again, once', async () => {
    window.sessionStorage.setItem('dota2ai.review-intent.9100904020.beastmaster.en', '1');
    let prepared = 0;
    const calls = mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      '/prepare': () => { prepared += 1; return { status: 'running', stage: 'locating' }; },
      '/api/agent/9100904020': () => ({ trace: false, model_configured: true, can_parse: true, heroes: [], parse: prepared ? { status: 'running', stage: 'downloading' } : { status: 'none' } }),
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
    await waitFor(() => expect(prepared).toBe(1));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/api/agent/9100904020')).length).toBeGreaterThanOrEqual(2));
    expect(prepared).toBe(1);
  });

  it('a reader who asked and is shown that the review cannot be had is counted once, with the server\'s reason; one who did not ask is not', async () => {
    window.sessionStorage.setItem('dota2ai.review-intent.8000000061.beastmaster.en', '1');
    mockFetch({ '/api/agent/8000000061/scoreboard': board, '/api/agent/8000000061': { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'failed', reason: 'replay_gone', final: true } } });
    page('/r/8000000061?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { name: 'The replay of this game is no longer available' })).toBeTruthy();
    await waitFor(async () => expect((await events()).map((e: any) => e.event)).toContain('review_failed'));
    const failed = (await events()).filter((e: any) => e.event === 'review_failed');
    expect(failed.map((e: any) => e.props)).toEqual([{ matchId: '8000000061', hero: 'beastmaster', lang: 'en', stage: 'parse', reason: 'replay_gone', final: true }]);
    cleanup(); beacons.length = 0; window.sessionStorage.clear();
    // Another such game opened without asking (another game: the event is sent once a session per game): the page
    // says so, nobody was refused a review.
    mockFetch({ '/api/agent/8000000062/scoreboard': board, '/api/agent/8000000062': { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'failed', reason: 'replay_gone', final: true } } });
    page('/r/8000000062?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { name: 'The replay of this game is no longer available' })).toBeTruthy();
    await new Promise((r) => setTimeout(r, 100));
    expect((await events()).some((e: any) => e.event === 'review_failed')).toBe(false);
  });

  it('a review not available for a while (the model account refused one a moment ago) is counted as shown, with the reason (Codex on #383)', async () => {
    mockFetch({
      '/review?': { status: 'none' },
      '/review': (_u: string, init?: RequestInit) => (init?.method === 'POST' ? { __status: 503, status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 240 } : null),
      '/api/agent/8000000063': { trace: true, model_configured: true, heroes },
    });
    page('/r/8000000063?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    const credit = await screen.findByRole('alert');
    expect(credit.querySelector('strong')?.textContent).toBe("The site's model has insufficient credit.");
    expect(Math.abs(Date.parse(credit.querySelector('time')!.dateTime)-Date.now()-240_000)).toBeLessThan(5_000);
    expect(screen.queryByText('The coach is not available right now.')).toBeNull();
    // This site's model cannot write it now: the reader's own can.
    expect(document.querySelector('.om-callout')?.textContent).toContain('DeepSeek Harness');
    await waitFor(async () => expect((await events()).map((e: any) => e.event)).toContain('review_failed'));
    expect((await events()).filter((e: any) => e.event === 'review_failed').map((e: any) => e.props)).toEqual([{ matchId: '8000000063', hero: 'beastmaster', lang: 'en', stage: 'review', reason: 'model_out_of_credit', final: false }]);
  });

  it('a review that failed is counted with its reason, and once however often the page shows it', async () => {
    window.sessionStorage.setItem('dota2ai.review-intent.9100904020.beastmaster.en', '1');
    mockFetch({ '/review?': { status: 'failed', reason: 'model_out_of_credit' }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { name: 'The review did not come out' })).toBeTruthy();
    expect(screen.getByRole('alert').querySelector('strong')?.textContent).toBe("The site's model has insufficient credit.");
    expect(screen.getByRole('alert').querySelector('time')).toBeNull();
    await waitFor(async () => expect((await events()).map((e: any) => e.event)).toContain('review_failed'));
    await new Promise((r) => setTimeout(r, 50));
    expect((await events()).filter((e: any) => e.event === 'review_failed').map((e: any) => e.props)).toEqual([{ matchId: '9100904020', hero: 'beastmaster', lang: 'en', stage: 'review', reason: 'model_out_of_credit', final: false }]);
  });

  describe('a download that failed (a CDN edge or a worker not answering, 2026-11-27)', () => {
    const was = { ...DOWNLOAD_RETRY };
    beforeEach(() => { DOWNLOAD_RETRY.minWaitMs = 40; });
    afterEach(() => { Object.assign(DOWNLOAD_RETRY, was); });
    const failed = { status: 'failed', reason: 'download_failed', final: false, retry_in_sec: 0 };
    const availWith = (parse: object) => ({ trace: false, model_configured: true, can_parse: true, heroes: [], parse });

    it('the reader said go: it says the download is slow and tries again by itself — no error, no second click', async () => {
      let prepared = 0;
      const calls = mockFetch({
        '/api/agent/9100904020/scoreboard': board,
        '/prepare': () => { prepared += 1; return prepared === 1 ? failed : { status: 'running', stage: 'downloading' }; },
        '/api/agent/9100904020': () => availWith(prepared === 0 ? { status: 'none' } : prepared === 1 ? failed : { status: 'running', stage: 'downloading' }),
      });
      page('/r/9100904020?hero=beastmaster&lang=en');
      fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
      expect(await screen.findByRole('heading', { name: 'The replay is slow to download' })).toBeTruthy();
      expect(screen.getByText(/Trying another route by itself/)).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'The replay could not be read' })).toBeNull();
      await waitFor(() => expect(prepared).toBe(2));
      expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
      expect(calls.filter((c) => c.url.includes('/prepare'))).toHaveLength(2);
    });

    it('a few tries by itself, then the plain message and a button; a final failure, or a reader who never said go, is not retried', async () => {
      DOWNLOAD_RETRY.triesByItself = 2;
      let prepared = 0;
      mockFetch({ '/api/agent/9100904020/scoreboard': board, '/prepare': () => { prepared += 1; return failed; }, '/api/agent/9100904020': () => availWith(prepared === 0 ? { status: 'none' } : failed) });
      page('/r/9100904020?hero=beastmaster&lang=en');
      fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
      await waitFor(() => expect(prepared).toBe(3), { timeout: 6000 });
      expect(await screen.findByRole('heading', { name: 'The replay could not be read' })).toBeTruthy();
      await new Promise((r) => setTimeout(r, 300));
      expect(prepared).toBe(3);
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    }, 12000);

    it('nobody said go: the plain message, nothing tried', async () => {
      let prepared = 0;
      mockFetch({ '/api/agent/9100904020/scoreboard': board, '/prepare': () => { prepared += 1; return failed; }, '/api/agent/9100904020': () => availWith(failed) });
      page('/r/9100904020?hero=beastmaster&lang=en');
      expect(await screen.findByRole('heading', { name: 'The replay could not be read' })).toBeTruthy();
      await new Promise((r) => setTimeout(r, 300));
      expect(prepared).toBe(0);
    });
  });

  describe('a replay that is not ready yet (the game just ended)', () => {
    const was = { ...REPLAY_NOT_READY };
    beforeEach(() => { REPLAY_NOT_READY.askEveryMs = 40; });
    afterEach(() => { Object.assign(REPLAY_NOT_READY, was); });
    const notReady = { status: 'failed', reason: 'no_replay_url', final: false };
    const availWith = (parse: object) => ({ trace: false, model_configured: true, can_parse: true, heroes: [], parse });

    it('the reader said go: the page keeps asking and goes again by itself when the server allows it — no second click', async () => {
      let prepared = 0; let allowed = false; let asks = 0;
      const calls = mockFetch({
        '/api/agent/9100904020/scoreboard': board,
        // The first try fails for want of a replay address; the second one, once allowed, runs.
        '/prepare': () => { prepared += 1; return prepared === 1 ? notReady : { status: 'running', stage: 'locating' }; },
        '/api/agent/9100904020': () => { asks += 1; return availWith(prepared === 0 ? { status: 'none' } : prepared === 1 ? (allowed ? { status: 'none' } : notReady) : { status: 'running', stage: 'downloading' }); },
      });
      page('/r/9100904020?hero=beastmaster&lang=en');
      fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
      expect(await screen.findByRole('heading', { name: 'The replay is not ready yet' })).toBeTruthy();
      // It says what will happen, and it is happening: the state is asked for again and again.
      expect(screen.getByText(/Leave this page open: it will try again by itself in a few minutes/)).toBeTruthy();
      const before = asks;
      await waitFor(() => expect(asks).toBeGreaterThanOrEqual(before + 3));
      expect(prepared).toBe(1);
      // The server's retry time has passed: the next ask says so, and the parse is started again without a click.
      allowed = true;
      await waitFor(() => expect(prepared).toBe(2));
      expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
      expect(calls.filter((c) => c.url.includes('/prepare'))).toHaveLength(2);
    });

    it('a reader who never said go is not waited for: the plain message, and nothing asked again', async () => {
      let asks = 0;
      mockFetch({ '/api/agent/9100904020/scoreboard': board, '/api/agent/9100904020': () => { asks += 1; return availWith(notReady); } });
      page('/r/9100904020?hero=beastmaster&lang=en');
      expect(await screen.findByRole('heading', { name: 'The replay is not ready yet' })).toBeTruthy();
      expect(screen.getByText(/Try again shortly\./)).toBeTruthy();
      expect(screen.queryByText(/Leave this page open/)).toBeNull();
      const seen = asks;
      await new Promise((r) => setTimeout(r, 300));
      expect(asks).toBe(seen);
    });

    it('it goes again by itself a few times, then leaves it to the reader', async () => {
      REPLAY_NOT_READY.triesByItself = 2;
      let prepared = 0; let asks = 0; let lastAsk = 0;
      mockFetch({
        '/api/agent/9100904020/scoreboard': board,
        '/prepare': () => { prepared += 1; lastAsk = asks; return notReady; },
        // Every third ask after a try the server allows another one; every try fails the same way.
        '/api/agent/9100904020': () => { asks += 1; return availWith(prepared === 0 || asks - lastAsk >= 3 ? { status: 'none' } : notReady); },
      });
      page('/r/9100904020?hero=beastmaster&lang=en');
      fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
      // The click, then two more by itself.
      await waitFor(() => expect(prepared).toBe(3), { timeout: 6000 });
      await waitFor(() => expect(screen.getByText(/Try again shortly\./)).toBeTruthy());
      expect(screen.queryByText(/Leave this page open/)).toBeNull();
      const seen = asks;
      await new Promise((r) => setTimeout(r, 400));
      expect(asks).toBe(seen);
      expect(prepared).toBe(3);
      // The reader can still ask for it.
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    }, 12000);
  });

  it('one click is one start, and a refresh that fails right after prepare does not strand the wait', async () => {
    // With a trace: the start answers slowly; the carry-on effect must not send a second one meanwhile.
    let starts = 0;
    mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      '/review?': { status: 'none' },
      '/review': async (_u: string, init?: RequestInit) => { if (init?.method !== 'POST') return null; starts += 1; await new Promise((r) => setTimeout(r, 300)); return { status: 'running', steps: [] }; },
      '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(document.querySelector('.ag-journey')).toBeTruthy());
    await new Promise((r) => setTimeout(r, 600));
    expect(starts).toBe(1);
    cleanup(); window.sessionStorage.clear();
    // Without a trace: prepare says running, the refresh right after it fails; the page still shows and polls the parse.
    let n = 0;
    mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      '/prepare': { status: 'running', stage: 'downloading' },
      '/api/agent/9100904020': () => { n += 1; return n === 1 ? { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } } : n === 2 ? new Response('bad gateway', { status: 502 }) : { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'running', stage: 'extracting' } }; },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(n).toBeGreaterThanOrEqual(3), { timeout: 9000 });
    await waitFor(() => expect(document.querySelector('.ag-journey li.is-live strong')?.textContent).toBe('Read the replay'));
  }, 20000);

  it('an answer for the previous hero does not replace the one on screen; a failed poll is not a failed review', async () => {
    let slow: any; let polls = 0;
    mockFetch({
      'ref=overview': overview,
      // Beastmaster's status answers late; Axe's review is ready at once.
      '/review?hero=beastmaster': () => new Promise((r) => { slow = () => r({ status: 'running', steps: [] }); }),
      '/review?hero=axe': { status: 'ready', review: { ...review, hero: 'axe', verdict: 'Axe verdict.' }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 1 },
      '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    await waitFor(() => expect(slow).toBeTypeOf('function'));
    fireEvent.click(await screen.findByRole('button', { name: 'Change hero' }));
    fireEvent.click(await screen.findByRole('button', { name: /Axe/ }));
    expect(await screen.findByText('Axe verdict.')).toBeTruthy();
    slow();
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getByText('Axe verdict.')).toBeTruthy();
    cleanup();
    // Running, then a poll fails (502), then ready: the page never shows "the review did not come out".
    mockFetch({
      'ref=overview': overview,
      '/review?': () => { polls += 1; return polls === 1 ? { status: 'running', steps: [] } : polls === 2 ? new Response('bad gateway', { status: 502 }) : { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 1 }; },
      '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
    await waitFor(() => expect(polls).toBeGreaterThanOrEqual(2), { timeout: 5000 });
    expect(screen.queryByRole('heading', { name: 'The review did not come out' })).toBeNull();
    expect(await screen.findByRole('heading', { level: 1, name: review.verdict }, { timeout: 6000 })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: review.findings[0].title })).toBeTruthy();
  }, 20000);

  it('an availability answer for the match the reader left does not replace the new match\'s', async () => {
    let late: any;
    mockFetch({
      '/api/agent/9100904020/scoreboard': board, '/api/agent/8000000009/scoreboard': board,
      '/review?': { status: 'none' },
      // The first match answers late, with a parsed trace; the second has none.
      '/api/agent/9100904020': () => new Promise((r) => { late = () => r({ trace: true, model_configured: true, can_parse: true, heroes }); }),
      '/api/agent/8000000009': { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } },
    });
    const Jump = () => { const go = useNavigate(); return <button type="button" onClick={() => go('/r/8000000009?hero=beastmaster&lang=en')}>jump</button>; };
    render(<MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=en']}><Jump /><Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(late).toBeTypeOf('function'));
    fireEvent.click(screen.getByRole('button', { name: 'jump' }));
    expect(await screen.findByRole('heading', { name: 'Review this game' })).toBeTruthy();
    late();
    await new Promise((r) => setTimeout(r, 100));
    // Still the new match, still without a trace: the old answer was dropped.
    expect(screen.getByText(/Match 8000000009/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Review this game' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Scoreboard' })).toBeTruthy();
  });

  it('a failed first availability request is asked again, not read as "switched off"', async () => {
    let n = 0;
    mockFetch({ '/api/agent/9100904020/scoreboard': board, '/review?': { status: 'none' }, '/api/agent/9100904020': () => { n += 1; return n === 1 ? new Response('bad gateway', { status: 502 }) : { trace: true, model_configured: true, can_parse: true, heroes }; } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    await waitFor(() => expect(n).toBe(1));
    expect(screen.queryByRole('heading', { name: 'Replay reviews are not switched on here' })).toBeNull();
    expect(await screen.findByRole('heading', { name: 'Review this game' }, { timeout: 6000 })).toBeTruthy();
    expect(n).toBe(2);
  }, 15000);

  it('a start still out for one hero does not block another\'s; leaving a chat cancels its answer', async () => {
    const posted: string[] = []; let chatSignal: AbortSignal | undefined;
    mockFetch({
      '/chat': (_u: string, init?: RequestInit) => { chatSignal = init?.signal ?? undefined; return new Promise(() => {}); },
      'ref=overview': overview,
      '/review?hero=axe': { status: 'ready', review: { ...review, hero: 'axe' }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 1 },
      '/review?': { status: 'none' },
      '/review': (_u: string, init?: RequestInit) => { if (init?.method !== 'POST') return null; const hero = JSON.parse(String(init.body)).hero; posted.push(hero); return hero === 'beastmaster' ? new Promise(() => {}) : { status: 'running', steps: [] }; },
      '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes: [...heroes, { hero: 'sven', team: 'dire', hero_id: 18, en: 'Sven', zh: '斯温' }] },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(posted).toEqual(['beastmaster']));
    fireEvent.click(screen.getByRole('button', { name: 'Change hero' }));
    fireEvent.click(await screen.findByRole('button', { name: /Sven/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(posted).toEqual(['beastmaster', 'sven']));
    // A chat in progress is cancelled when the reader leaves that conversation.
    fireEvent.click(screen.getByRole('button', { name: 'Change hero' }));
    fireEvent.click(await screen.findByRole('button', { name: /Axe/ }));
    const chat = await screen.findByRole('complementary', { name: 'Ask the coach' });
    fireEvent.change(within(chat).getByRole('textbox'), { target: { value: 'q' } });
    fireEvent.click(within(chat).getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(chatSignal).toBeTruthy());
    expect(chatSignal!.aborted).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Change hero' }));
    await waitFor(() => expect(chatSignal!.aborted).toBe(true));
  });

  it('prepare answers "ready" and the next refresh fails: the page keeps asking until it has the trace', async () => {
    let n = 0; let started = 0;
    mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      '/prepare': { status: 'ready' },
      '/review?': () => (started ? { status: 'running', steps: [] } : { status: 'none' }),
      '/review': (_u: string, init?: RequestInit) => { if (init?.method === 'POST') { started += 1; return { status: 'running', steps: [] }; } return null; },
      // No trace at first; the refresh right after prepare fails; then the trace is there.
      '/api/agent/9100904020': () => { n += 1; return n === 1 ? { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } } : n === 2 ? new Response('bad gateway', { status: 502 }) : { trace: true, model_configured: true, can_parse: true, heroes }; },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(started).toBe(1), { timeout: 9000 });
    expect(n).toBeGreaterThanOrEqual(3);
  }, 20000);

  it('a failed status request does not stop the wait: the page asks again', async () => {
    let n = 0;
    mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      '/review?': { status: 'running', steps: [] },
      // Running, then one request fails, then the trace is there.
      '/api/agent/9100904020': () => { n += 1; if (n === 2) return new Response('bad gateway', { status: 502 }); return n < 2 ? { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'running', stage: 'extracting' } } : { trace: true, model_configured: true, can_parse: true, heroes }; },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
    await waitFor(() => expect(n).toBeGreaterThanOrEqual(3), { timeout: 9000 });
    await waitFor(() => expect(document.querySelector('.ag-journey li.is-live strong')?.textContent).toBe('The coach goes through it'), { timeout: 4000 });
  }, 20000);

  it('a replay that is gone is said plainly, with the scoreboard and no review in its place', async () => {
    mockFetch({ '/api/agent/8000000001/scoreboard': board, '/api/agent/8000000001': { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'failed', reason: 'replay_gone', final: true } } });
    page('/r/8000000001?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { name: 'The replay of this game is no longer available' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Scoreboard' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review my game' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByText('Ask the coach')).toBeNull();
  });

  it('a review that cannot be started for a while (the model account refused one a moment ago) keeps a way to try again; one that cannot be started here at all does not', async () => {
    let posts = 0;
    mockFetch({
      '/review?': { status: 'none' },
      '/review': (_u: string, init?: RequestInit) => { if (init?.method !== 'POST') return null; posts += 1; return { __status: 503, status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 240 }; },
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    expect(await screen.findByRole('heading', { name: 'Cannot generate a review right now' })).toBeTruthy();
    const credit = await screen.findByRole('alert');
    expect(credit.querySelector('strong')?.textContent).toBe("The site's model has insufficient credit.");
    expect(Math.abs(Date.parse(credit.querySelector('time')!.dateTime)-Date.now()-240_000)).toBeLessThan(5_000);
    expect(screen.queryByText('The coach is not available right now.')).toBeNull();
    expect(posts).toBe(1);
    // Not a dead end: the reader can ask again, and the page does.
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(posts).toBe(2));
    cleanup();
    // Chinese says "暂时无法生成", not that a review ran and failed (#365).
    cleanup(); window.sessionStorage.clear(); ui.lang = 'zh';
    try {
      mockFetch({
        '/review?': { status: 'none' },
        '/review': (_u: string, init?: RequestInit) => (init?.method === 'POST' ? { __status: 503, status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 240 } : null),
        '/api/agent/8000000099': { trace: true, model_configured: true, heroes },
      });
      page('/r/8000000099?hero=beastmaster&lang=zh');
      fireEvent.click(await screen.findByRole('button', { name: '开始复盘' }));
      expect(await screen.findByRole('heading', { name: '暂时无法生成' })).toBeTruthy();
      expect(screen.getByRole('button', { name: '再试一次' })).toBeTruthy();
    } finally {
      ui.lang = 'en';
      window.sessionStorage.clear();
    }
    cleanup();
    // No model is set up on this server: nothing to wait for, so nothing to retry.
    mockFetch({ '/review?': { status: 'none' }, '/api/agent/9100904020': { trace: true, model_configured: false, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    expect(await screen.findByText('The coach is not available right now.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('other dead ends: parsing switched off, a parse that failed (retry offered), a match nobody knows', async () => {
    mockFetch({ '/api/agent/8000000002/scoreboard': board, '/api/agent/8000000002': { trace: false, model_configured: true, can_parse: false, heroes: [], parse: { status: 'none' } } });
    page('/r/8000000002?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { name: 'Replay reviews are not switched on here' })).toBeTruthy();
    cleanup();
    mockFetch({ '/api/agent/8000000003/scoreboard': board, '/api/agent/8000000003': { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'failed', reason: 'download_failed', final: false } } });
    page('/r/8000000003?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { name: 'The replay could not be read' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    cleanup();
    mockFetch({ '/api/agent/8000000004': { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } } });
    page('/r/8000000004?lang=en');
    expect(await screen.findByRole('heading', { name: 'This match could not be opened' })).toBeTruthy();
  });

  it('with a trace: pick a hero, then the start is the reader\'s click, never automatic', async () => {
    const calls = mockFetch({ '/review?': { status: 'none' }, '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes } });
    page('/r/9100904020?lang=en');
    fireEvent.click(await screen.findByRole('button', { name: /Beastmaster/ }));
    expect(await screen.findByRole('heading', { name: 'Review this game' })).toBeTruthy();
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
    expect(calls.some((c) => c.url.includes('/review?hero=beastmaster&lang=en'))).toBe(true);
  });

  it('start → the agent\'s steps while it works', async () => {
    const calls = mockFetch({
      '/review?': { status: 'none' },
      '/review': (_u: string, init?: RequestInit) => (init?.method === 'POST' ? { status: 'running', steps: [{ tool: 'match_overview', args: {} }, { tool: 'fight_timeline', args: { from: 1805, to: 1860 } }] } : null),
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    expect(await screen.findByText('Reading the whole game')).toBeTruthy();
    expect(screen.getByText('Replaying a fight 30:05–31:00')).toBeTruthy();
    expect(JSON.parse(String(calls.find((c) => c.init?.method === 'POST')!.init!.body))).toEqual({ hero: 'beastmaster', lang: 'en' });
  });

  it('a fight is shown from both sides: who was in it, what was ready, and where the others were (review of #296)', async () => {
    const names = { beastmaster: '兽王', undying: '不朽尸王', dark_willow: '邪影芳灵', sven: '斯温', skywrath_mage: '天怒法师', axe: '斧王', phantom_assassin: '幻影刺客', mirana: '米拉娜', undying_flesh_golem: '腐肉傀儡', beastmaster_primal_roar: '原始咆哮', dire_bot_lane: '夜魇下路', radiant_top_lane: '天辉上路' };
    const fight = { status: 'ok', ref: 'fights:beastmaster:9', kind: 'fights', names, record: {
      ref: 'fights:beastmaster:9', fight: 'fight:9', clock: '25:25', engaged_at: '25:10', lost_fewer_heroes: 'enemy', more_heroes_took_part: 'enemy', me: 'took_part', my_team_gold_lead: -5200,
      my_team: { deaths: 2, took_part_count: 3, took_part: ['beastmaster', 'undying', 'dark_willow'], levels_of_those_in_it: 42,
        ultimates_ready: [{ hero: 'beastmaster', ability: 'beastmaster_primal_roar' }], ultimates_not_ready: [{ hero: 'undying', ability: 'undying_flesh_golem', why: 'cooldown', seconds_left: 124 }], black_king_bars_ready: [],
        not_in_it: [{ hero: 'sven', doing: 'none_of_these', place: 'dire_bot_lane', distance: 14151, tp_ready: null }, { hero: 'skywrath_mage', doing: 'none_of_these', place: 'radiant_top_lane', distance: 1631, tp_ready: true }] },
      enemy: { deaths: 1, took_part_count: 2, took_part: ['axe', 'phantom_assassin'], levels_of_those_in_it: 30, ultimates_ready: [], ultimates_not_ready: [], black_king_bars_ready: ['phantom_assassin'], not_in_it: [{ hero: 'mirana', doing: 'dead', respawn_in: 32 }] },
    } };
    const cites = (ref: string) => ({ ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: [ref], fact: '3 打 4。' }] }] });
    const chip = (text: string) => screen.getByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === text);
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': fight, '/review?': { status: 'ready', review: cites('fights:beastmaster:9'), verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText(/开打 25:10/)).toBeTruthy();
    expect(chip('斯温 · 夜魇下路14151 码外')).toBeTruthy();
    expect(chip('天怒法师 · 天辉上路1631 码外TP 可用')).toBeTruthy();
    expect(chip('米拉娜 · 阵亡复活还要 32秒')).toBeTruthy();
    expect(chip('不朽尸王 · 冷却124秒')).toBeTruthy();
    // In the fight, and with Black King Bar ready.
    expect(screen.getAllByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === '幻影刺客')).toHaveLength(2);
    expect(screen.getByText('-5200')).toBeTruthy();
    expect(screen.queryByText(/dire_bot_lane|none_of_these|tp_ready/)).toBeNull();
  });

  it('the totals of pushes and of fights are labelled in the reader\'s language, never as field names (review of #302)', async () => {
    const chip = (text: string) => screen.getByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === text);
    const cites = (ref: string) => ({ status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: [ref], fact: '对方推了 19 次。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 });
    const sieges = { status: 'ok', ref: 'sieges:beastmaster', kind: 'sieges', names: { beastmaster: '兽王' }, record: {
      ref: 'sieges:beastmaster', ref_scope: 'summary', hero: 'beastmaster', my_team_pushes: 5, my_team_pushes_that_took_it: 4, enemy_pushes: 19, enemy_pushes_that_took_it: 17,
      pushes_with_two_or_more_hitting_than_near: { pushes: 12, took_it: 9 }, pushes_with_at_most_one_more_hitting_than_near: { pushes: 12, took_it: 12 }, my_team_pushes_i_hit: 3, my_buildings_taken_with_me_not_near: 14,
    } };
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': sieges, '/review?': cites('sieges:beastmaster'), '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === '对方推塔 19')).toBeTruthy();
    expect(chip('打塔人数比守方多 2 人及以上 · 被拆 9')).toBeTruthy();
    expect(chip('己方丢塔时你不在附近 14')).toBeTruthy();
    expect(screen.queryByText(/my team|pushes that|took it|with me/)).toBeNull();
    cleanup();

    const fights = { status: 'ok', ref: 'fights:beastmaster', kind: 'fights', names: { beastmaster: '兽王' }, record: {
      ref: 'fights:beastmaster', ref_scope: 'summary', hero: 'beastmaster', fights_total: 16, fights_my_team_lost_fewer: 6, fights_enemy_lost_fewer: 9, fights_with_more_of_my_team: 5, fights_with_more_of_the_enemy: 2,
      fights_the_side_with_more_heroes_lost_fewer: { fights_with_unequal_numbers: 7, the_side_with_more_lost_fewer: 3 }, fights_i_took_part_in: 16,
    } };
    mockFetch({ 'ref=overview': overview, '/evidence?': fights, '/review?': cites('fights:beastmaster'), '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === '团战 16')).toBeTruthy();
    expect(chip('人数不等的团战 · 人多一方少死人 3')).toBeTruthy();
    expect(screen.queryByText(/fights total|lost fewer|took part/)).toBeNull();
  });

  it('a death says whether it was traded; who was near is not shown, even from an older record', async () => {
    const death = { status: 'ok', ref: 'death:beastmaster:9', kind: 'death', names: { beastmaster: '兽王', phantom_assassin: '幻影刺客', sven: '斯温', skywrath_mage: '天怒法师', radiant_top_lane: '天辉上路' }, record: {
      ref: 'death:beastmaster:9', n: 9, t: 2165, clock: '36:05', killer: 'phantom_assassin',
      snapshots: [{ dt: -1, me: { hp: 300, max_hp: 2915 }, allies: [], enemies: [{ hero: 'phantom_assassin', dist: 150 }] }],
      ready_not_cast: [], controls_on_me: [], damage_taken: [{ from: 'phantom_assassin', by: 'attack', value: 2600 }],
      traded_within_15s: false, observers_within_1600: { my_team: 0, enemy: 2 }, bought_back: '36:20',
      allies_elsewhere: [{ hero: 'sven', place: 'radiant_top_lane', distance: 9100, tp_ready: true }, { hero: 'skywrath_mage', doing: 'dead', respawn_in: 25 }],
    } };
    const chip = (text: string) => screen.getByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === text);
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': death, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 阵亡。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText('没换到：15 秒内对面没死英雄')).toBeTruthy();
    expect(chip('我方 0')).toBeTruthy();
    expect(chip('敌方 2')).toBeTruthy();
    expect(chip('买活 36:20')).toBeTruthy();
    cleanup();
    // A buyback is shown without wards too (a trace with buybacks and no ward file; review of #305).
    mockFetch({ 'ref=overview': overview, '/evidence?': { ...death, ref: 'death:beastmaster:10', record: { ...death.record, ref: 'death:beastmaster:10', observers_within_1600: null, bought_back: '36:20' } }, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['death:beastmaster:10'], fact: '36:05 阵亡。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === '买活 36:20')).toBeTruthy();
    expect(screen.queryByText('1600 码内的假眼')).toBeNull();
    // An older record still carries allies_elsewhere: the card no longer shows it (owner, 2026-11-27).
    expect(screen.queryByText(/9100 码外/)).toBeNull();
    expect(screen.queryByText('不在附近的队友')).toBeNull();
    cleanup();

    // The totals: the trade lists are counted and labelled in the reader's language.
    const totals = { status: 'ok', ref: 'deaths:beastmaster', kind: 'deaths', names: { beastmaster: '兽王' }, record: {
      ref: 'deaths:beastmaster', ref_scope: 'summary', hero: 'beastmaster', deaths_total: 11,
      // Twenty other counters ahead of them: the trade counts still show, on a line of their own (review of #303).
      killed_by: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`hero_${i}`, 1])),
      deaths_where: { traded_within_15s: ['2:51', '6:13', '8:27'], not_traded_within_15s: ['0:47', '11:03'] },
    } };
    mockFetch({ 'ref=overview': overview, '/evidence?': totals, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['deaths:beastmaster'], fact: '11 次阵亡。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === '没换到 2')).toBeTruthy();
    expect(chip('换到了（15 秒内对面也死了英雄） 3')).toBeTruthy();
    expect(screen.queryByText(/traded/)).toBeNull();
    cleanup();

    // Wraith King resurrection record and insufficient-mana real death render in Chinese (#423).
    const resRec = { status: 'ok', ref: 'resurrection:skeleton_king:1', kind: 'resurrection', names: { skeleton_king: '冥魂大帝', juggernaut: '主宰', crystal_maiden: '水晶室女', lion: '莱恩', river_mid: '河道中路' }, record: {
      ref: 'resurrection:skeleton_king:1', hero: 'skeleton_king', n: 1, t: 1015.3, clock: '16:55', by: 'reincarnation', killer: 'juggernaut', revived_at: '16:59',
      at: { x: 200, y: -100, region: 'river_mid' }, allies_within_2200: ['crystal_maiden'], enemies_within_2200: ['lion', 'juggernaut'],
      died_for_real_within_20s: { ref: 'death:skeleton_king:3', clock: '17:12', killer: 'lion', seconds_after_revive: 13.8 },
    } };
    const wkDeath = { status: 'ok', ref: 'death:skeleton_king:2', kind: 'death', names: { skeleton_king: '冥魂大帝', lion: '莱恩' }, record: {
      ref: 'death:skeleton_king:2', n: 2, t: 615, clock: '10:15', killer: 'lion',
      snapshots: [{ dt: -1, me: { hp: 57, max_hp: 1600 }, allies: [], enemies: [{ hero: 'lion', dist: 300 }] }],
      ready_not_cast: [], controls_on_me: [], damage_taken: [{ from: 'lion', by: 'attack', value: 400 }],
      reincarnation_at_death: { state: 'insufficient_mana', mana: 179, mana_cost: 220 },
    } };
    mockFetch({ 'ref=overview': overview, 'ref=resurrection': resRec, 'ref=death': wkDeath, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['resurrection:skeleton_king:1', 'death:skeleton_king:2'], fact: '16:55 绝冥再生，10:15 缺蓝阵亡。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === '起身于 16:59')).toBeTruthy();
    expect(chip('随后真死于 17:12+13.8秒')).toBeTruthy();
    expect(chip('缺蓝 (179/220)')).toBeTruthy();
  });

  it('a won fight is shown with who was still dead and for how long, and what the winners did with it', async () => {
    const point = { status: 'ok', ref: 'decision:spectre:4', kind: 'decision', names: { juggernaut: '主宰', lion: '莱恩', zuus: '宙斯', silencer: '沉默术士', invoker: '祈求者' }, record: {
      ref: 'decision:spectre:4', kind: 'after_a_won_fight', fight: 'fight:4', clock: '20:58', won_by: 'my_team', deaths: { my_team: 2, enemy: 4 },
      losers_still_dead_10s_after: 4, losers_respawn_in: [{ hero: 'juggernaut', seconds: 17 }, { hero: 'lion', seconds: 15 }, { hero: 'zuus', seconds: 31 }, { hero: 'silencer', seconds: 22 }],
      winners_did: 'took_a_building', buildings_winners_took: [{ building: 'badguys_tower1_mid', clock: '20:54', during_the_fight: true }], pushes: [], losers_took_back: [], me: 'did_not_hit', losers_richest: { hero: 'invoker', still_dead_10s_after: false },
    } };
    const chip = (text: string) => screen.getByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === text);
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': point, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['decision:spectre:4'], fact: '20:58 赢团。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText(/我方赢团 · 2 : 4/)).toBeTruthy();
    expect(chip('宙斯31秒')).toBeTruthy();
    expect(chip('随后拆到建筑')).toBeTruthy();
    expect(chip('20:54 · 中路 1 塔')).toBeTruthy();
    expect(screen.getByText('对方经济最高')).toBeTruthy();
    expect(chip('祈求者已复活')).toBeTruthy();
    expect(screen.queryByText(/took_a_building|badguys|juggernaut/)).toBeNull();
    cleanup();
    // A fight the enemy won: what the player's team took back is the player's team's (review of #306).
    mockFetch({ 'ref=overview': overview, '/evidence?': { ...point, ref: 'decision:spectre:5', record: { ...point.record, ref: 'decision:spectre:5', won_by: 'enemy', winners_did: 'neither', buildings_winners_took: [], losers_took_back: [{ building: 'badguys_tower2_top', clock: '22:10' }] } }, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['decision:spectre:5'], fact: '20:58 输团。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText('我方反拆')).toBeTruthy();
    expect(screen.queryByText('对方反拆')).toBeNull();
  });

  it('a tower that fell is shown with what its takers did next, what they lost meanwhile, and where the player was', async () => {
    const point = { status: 'ok', ref: 'decision:spectre:20', kind: 'decision', names: { sven: '斯温', radiant_jungle: '天辉野区' }, record: {
      ref: 'decision:spectre:20', kind: 'after_a_tower_fell', building: 'goodguys_tower1_top', tier: 1, clock: '18:07', taken_by: 'enemy', after_won_fight: null,
      hitting: ['sven'], takers_did: 'neither', buildings_takers_took_next: [], pushes: [], owners_took_back: [{ building: 'badguys_tower1_mid', clock: '18:50' }],
      me: 'elsewhere', my_place: 'radiant_jungle', distance_from_its_hitters: 5200,
    } };
    const chip = (text: string) => screen.getByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === text);
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': point, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['decision:spectre:20'], fact: '18:07 掉上路 1 塔。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText(/对方拆掉 上路 1 塔/)).toBeTruthy();
    expect(chip('随后什么都没拿')).toBeTruthy();
    expect(screen.getByText('同时我方拆掉')).toBeTruthy();
    expect(chip('18:50 · 中路 1 塔')).toBeTruthy();
    expect(chip('你在别处 · 天辉野区5200 码外')).toBeTruthy();
    expect(screen.queryByText(/after_a_tower_fell|goodguys|radiant_jungle|elsewhere/)).toBeNull();
  });

  it('a fight after big items is shown with whose items, which, when, and who lost fewer', async () => {
    const point = { status: 'ok', ref: 'decision:spectre:30', kind: 'decision', names: { phantom_assassin: '幻影刺客', black_king_bar: '黑皇杖', sven: '斯温', armlet: '莫尔迪基安的臂章' }, record: {
      ref: 'decision:spectre:30', kind: 'fight_after_a_big_item', fight: 'fight:7', clock: '21:59',
      items: [{ hero: 'phantom_assassin', side: 'enemy', item: 'black_king_bar', clock: '21:29', ref: 'item:phantom_assassin:black_king_bar' }, { hero: 'sven', side: 'my_team', item: 'armlet', clock: '21:37', ref: 'item:sven:armlet' }],
      items_from: 'both', deaths: { my_team: 3, enemy: 1 }, lost_fewer: 'enemy',
    } };
    const chip = (text: string) => screen.getByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === text);
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': point, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['decision:spectre:30'], fact: '21:59 团战。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText(/大件后的团战 · 3 : 1/)).toBeTruthy();
    expect(chip('幻影刺客 · 黑皇杖21:29')).toBeTruthy();
    expect(chip('对方少死')).toBeTruthy();
    expect(screen.queryByText(/black_king_bar|phantom_assassin|lost_fewer/)).toBeNull();
  });

  it('a Roshan is shown as who held the Aegis, who was there, what became of it, and what each side took after', async () => {
    const take = { status: 'ok', ref: 'roshan:beastmaster:1', kind: 'roshan', names: { phantom_assassin: '幻影刺客', axe: '斧王', mirana: '米拉娜', river_top_jungle: '河道上路野区' }, record: {
      ref: 'roshan:beastmaster:1', clock: '32:18', taken_by: 'enemy', aegis_holder: 'phantom_assassin', place: 'river_top_jungle', taking_side_near: ['axe', 'mirana'], other_side_near: [], me: 'not_there',
      aegis: 'used', aegis_used_at: '36:43', buildings_taking_side_took_in_the_next_300s: [{ clock: '36:22', building: 'badguys_tower2_top' }], buildings_other_side_took_in_the_next_300s: [], buildings_taking_side_took_count: 1,
      fights_in_the_next_300s: [{ fight: 'fight:12', clock: '33:31', aegis_side_deaths: 3, other_side_deaths: 1 }], taking_side_pushes_in_the_next_300s: { pushes: 2, took_it: 1 },
    } };
    const chip = (text: string) => screen.getByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === text);
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': take, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['roshan:beastmaster:1'], fact: '32:18 对面打掉肉山。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText(/对方打掉肉山 · 河道上路野区/)).toBeTruthy();
    expect(chip('不朽盾 幻影刺客 · 用掉36:43')).toBeTruthy();
    expect(chip('你不在场')).toBeTruthy();
    expect(chip('36:22 · 上路 2 塔')).toBeTruthy();
    expect(chip('33:31 · 3 : 1')).toBeTruthy();
    expect(screen.queryByText(/river_top|badguys|aegis/)).toBeNull();
  });

  it('a push is shown as who hit the building, which owners were near, whether it fell, and where the rest were', async () => {
    const push = { status: 'ok', ref: 'sieges:beastmaster:5', kind: 'sieges', names: { phantom_assassin: '幻影刺客', sven: '斯温', beastmaster: '兽王', axe: '斧王', dire_top_lane: '夜魇上路', radiant_bot_jungle: '天辉下路野区', river_bot_lane: '河道下路' }, record: {
      ref: 'sieges:beastmaster:5', building: 'badguys_tower1_mid', clock: '19:59', until: '20:01', pushed_by: 'enemy', took_it: true, fell_at: '20:02',
      hitting: ['phantom_assassin'], owners_near: [], hitting_minus_owners_near: 1, me: 'not_near',
      me_when_it_fell: { place: 'river_bot_lane', distance: 6695, tp_ready: true },
      pushing_side_not_hitting: [{ hero: 'axe', place: 'radiant_bot_jungle', distance: 5356, tp_ready: false }],
      owners_not_near: [{ hero: 'sven', place: 'dire_top_lane', distance: 8297, tp_ready: true }, { hero: 'beastmaster', doing: 'dead', respawn_in: 20 }],
    } };
    const chip = (text: string) => screen.getByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === text);
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': push, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['sieges:beastmaster:5'], fact: '20:02 中路一塔被拆。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText(/中路 1 塔 · 对方推/)).toBeTruthy();
    expect(chip('被拆 20:02')).toBeTruthy();
    expect(chip('你不在附近')).toBeTruthy();
    // Where the player was at the second it fell, apart from the rows taken when the push began.
    expect(chip('被拆时你 · 河道下路6695 码外')).toBeTruthy();
    expect(screen.getByText('守方不在附近（推进开始时）')).toBeTruthy();
    expect(screen.getByText('推塔方其余（推进开始时）')).toBeTruthy();
    expect(chip('斯温 · 夜魇上路8297 码外TP 可用')).toBeTruthy();
    expect(chip('兽王 · 阵亡复活还要 20秒')).toBeTruthy();
    expect(chip('斧王 · 天辉下路野区5356 码外TP 冷却中')).toBeTruthy();
    expect(screen.queryByText(/badguys_tower|dire_top_lane|owners_near/)).toBeNull();
  });

  it('a moment is shown as all ten heroes: where, doing what, and what was ready (review of #296)', async () => {
    const h = (hero: string, extra: any) => ({ hero, alive: true, place: 'dire_bot_lane', doing: 'none_of_these', level: 16, hp_pct: 100, mana: 800, tp_ready: null, black_king_bar_ready: null, ...extra });
    const state = { status: 'ok', ref: 'state:beastmaster:1510', kind: 'state', names: { beastmaster: '兽王', sven: '斯温', axe: '斧王', dire_bot_lane: '夜魇下路', radiant_top_lane: '天辉上路' }, record: {
      ref: 'state:beastmaster:1510', clock: '25:10', my_team_gold_lead: -2500,
      my_team: { alive: 2, trading_damage_with_enemy_heroes: 1, ultimates_ready: 1, heroes: [h('beastmaster', { doing: 'trading_damage_with_enemy_heroes', ultimate: { ability: 'beastmaster_primal_roar', ready: true }, tp_ready: false }), h('sven', { alive: false, doing: 'dead', respawn_in: 12, place: undefined })] },
      enemy: { alive: 1, trading_damage_with_enemy_heroes: 1, ultimates_ready: 0, heroes: [h('axe', { place: 'radiant_top_lane', ultimate: { ability: 'axe_culling_blade', ready: false, why: 'cooldown', seconds_left: 40 }, black_king_bar_ready: true })] },
    } };
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': state, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['state:beastmaster:1510'], fact: '25:10 斯温阵亡。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByRole('row', { name: '兽王 夜魇下路 · 在和敌方英雄交手 16 100% 是 – 否' })).toBeTruthy();
    expect(screen.getByRole('row', { name: '斯温 阵亡 · 复活还要 12秒 16 100% – – –' })).toBeTruthy();
    expect(screen.getByRole('row', { name: '斧王 天辉上路 16 100% 否 · 40秒 是 –' })).toBeTruthy();
  });

  it('a stretch of the game and the game\'s tempo are shown as what was taken, lost and where the hero was', async () => {
    const phase = { status: 'ok', ref: 'phase:beastmaster:3', kind: 'phase', names: { radiant_top_lane: '天辉上路', beastmaster: '兽王' }, record: {
      ref: 'phase:beastmaster:3', from: 1200, to: 1800, clock: '20:00–30:00', buildings_team_took: 1, buildings_opponents_took: 1,
      buildings: [{ building: 'badguys_tower1_mid', t: 1202, clock: '20:02', taken_by: 'opponents' }, { building: 'goodguys_tower2_top', t: 1505.9, clock: '25:05', taken_by: 'team', hero_damaged_it: true, heroes_who_damaged_it: ['beastmaster'] }],
      team_hero_deaths: 10, opponents_hero_deaths: 9, hero_deaths: 2,
      fights: [{ overview_fight: 'fight:7', clock: '21:59', team_deaths: 3, opponents_deaths: 1, lost_fewer_heroes: 'opponents', hero_was_there: true }, { overview_fight: 'fight:8', clock: '22:57', team_deaths: 0, opponents_deaths: 3, lost_fewer_heroes: 'team', hero_was_there: false }],
      hero_alive_seconds: 504, hero_dead_seconds: 96,
      hero_share_of_alive_time: { on_own_side_of_the_map: 0.44, around_the_river: 0.22, on_the_opponents_side: 0.34, with_no_ally_within_2200: 0.32, with_one_ally_within_2200: 0.17, with_two_or_more_allies_within_2200: 0.52, with_three_or_more_opponents_within_2200: null },
      hero_most_time_in: [{ place: 'radiant_top_lane', share_of_alive_time: 0.32 }], hero_damage_to_buildings: 248, team_heroes_damage_to_buildings: 455,
    } };
    const tempo = { status: 'ok', ref: 'tempo:beastmaster', kind: 'tempo', names: { beastmaster: '兽王' }, record: {
      ref: 'tempo:beastmaster', ref_scope: 'summary', hero: 'beastmaster', duration: { t: 2551, clock: '42:31' }, phases_total: 2, buildings_total: { team_took: 4, opponents_took: 18 },
      first_building_taken: { by_team: '18:07', by_opponents: null },
      buildings_team_took_by_phase: { '0:00–10:00': 0, '10:00–20:00': 3 }, buildings_opponents_took_by_phase: { '0:00–10:00': 0, '10:00–20:00': 0 }, team_hero_deaths_by_phase: { '0:00–10:00': 12, '10:00–20:00': 7 }, opponents_hero_deaths_by_phase: { '0:00–10:00': 12, '10:00–20:00': 10 },
      fights_total: 16, fights_where: { team_lost_fewer_heroes: ['4:43', '6:08'], team_lost_fewer_heroes_and_took_a_building_within_120s: ['6:08'], opponents_lost_fewer_heroes: ['2:35', '10:39', '21:59'], opponents_lost_fewer_heroes_and_took_a_building_within_120s: ['10:39', '21:59'], hero_was_there: ['2:35'], hero_was_not_there: [], hero_presence_not_known: [] },
      buildings_team_took_where: { hero_damaged_it: ['18:45', '19:46', '25:05'], hero_did_not_damage_it: ['18:07'], not_known: [] }, team_heroes_damage_to_buildings: { beastmaster: 540 },
    } };
    const cites = (ref: string) => ({ ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: [ref], fact: '赢了团没有换成塔。' }] }] });
    const chip = (text: string) => screen.getByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === text);
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': phase, '/review?': { status: 'ready', review: cites('phase:beastmaster:3'), verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText('20:00–30:00')).toBeTruthy();
    // A building is named by its lane and kind, and by whose it was: the one the team took was the other side's.
    expect(chip('20:02 · 己方 中路 1 塔')).toBeTruthy();
    expect(chip('25:05 · 对方 上路 2 塔')).toBeTruthy();
    expect(chip('21:59 · 3 : 1')).toBeTruthy();
    expect(chip('22:57 · 0 : 3不在场')).toBeTruthy();
    expect(chip('在己方半场 44%')).toBeTruthy();
    // A share that could not be measured is a dash, not zero.
    expect(chip('身边三名以上敌人 –')).toBeTruthy();
    expect(chip('天辉上路 32%')).toBeTruthy();
    expect(chip('队伍英雄合计 455')).toBeTruthy();
    expect(screen.queryByText(/radiant_top_lane|tower1|on own side/)).toBeNull();
    cleanup();

    mockFetch({ 'ref=overview': overview, '/evidence?': tempo, '/review?': { status: 'ready', review: cites('tempo:beastmaster'), verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText('兽王 · 42:31')).toBeTruthy();
    expect(screen.getByRole('row', { name: '10:00–20:00 3 0 7 10' })).toBeTruthy();
    expect(chip('己方 18:07')).toBeTruthy();
    expect(chip('对方 –')).toBeTruthy();
    expect(chip('之后两分钟内拆到建筑 1')).toBeTruthy();
    expect(chip('之后两分钟内拆到建筑 2')).toBeTruthy();
    expect(chip('1 / 16')).toBeTruthy();
    expect(chip('3 / 4')).toBeTruthy();
  });

  it('the build record: where the damage came from, each big item with what it is for, the answers held or not, the gap closers', async () => {
    const build = { status: 'ok', ref: 'build:beastmaster', kind: 'build', names: { beastmaster: '兽王', phantom_assassin: '幻影刺客', axe: '斧王' }, record: {
      ref: 'build:beastmaster', hero: 'beastmaster', my_role: 'core', deaths_total: 11, killed_by: { phantom_assassin: 7 },
      damage_in_my_deaths: { share_from_enemy_attacks: 0.44, share_from_enemy_abilities_and_items: 0.48, by_enemy: [{ enemy: 'phantom_assassin', kills_of_me: 7, share_from_their_attacks: 0.44, share_from_their_abilities_and_items: 0.16 }] },
      my_big_items_in_order: [{ ref: 'item:beastmaster:ultimate_scepter', item: 'ultimate_scepter', name: '阿哈利姆神杖', first_held: '16:48', cost: 4200, built_for: [] }, { ref: 'item:beastmaster:pipe', item: 'pipe', name: '洞察烟斗', first_held: '29:08', cost: 3725, built_for: ['answer_to_spell_damage', 'magic_resistance'] }],
      gold_in_big_items_by_purpose: {},
      answers_to_top_killers: [{ killer: 'phantom_assassin', kills_of_me: 7, their_abilities: [], pro_items_against_this_killer: [{ item: 'ghost', name: '幽魂权杖', share_of_pro_games_against_this_hero: 0.31, share_usually: 0.12, pro_games: 60, player_first_held: null }, { item: 'assault', name: '强袭胸甲', share_of_pro_games_against_this_hero: 0.2, share_usually: 0.1, pro_games: 60, player_first_held: '38:58' }] }, { killer: 'axe', kills_of_me: 1, their_abilities: [], pro_items_against_this_killer: null }],
      most_built_by_pros_on_this_hero: { pro_games: 1116, window: 'finished between 10:00 and 24:59', items: [{ item: 'blink', name: '闪烁匕首', share_of_pro_games_with_it_by_24_59: 0.71, player_first_held: null, built_for: ['initiation_or_gap_closer'] }] },
      gap_closers: { mine: null, enemies: [{ enemy: 'axe', item: 'blink', name: '闪烁匕首', first_held: '20:18' }] },
    } };
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': build, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['build:beastmaster'], fact: '洞察烟斗 29:08 才出。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByRole('row', { name: '29:08 洞察烟斗 3725 应对技能伤害 · 魔法抗性' })).toBeTruthy();
    // An item the data does not classify says so; it is not given a purpose.
    expect(screen.getByRole('row', { name: '16:48 阿哈利姆神杖 4200 未分类' })).toBeTruthy();
    expect(screen.getByText('阵亡前受到的伤害').parentElement!.textContent).toBe('阵亡前受到的伤害普攻 44%技能与物品 48%');
    // What pros on this hero build more against each top killer, with the usual share; a killer with no such item shows nothing.
    expect(screen.getByText('职业选手用这个英雄对上时多出 幻影刺客').parentElement!.textContent).toBe('职业选手用这个英雄对上时多出 幻影刺客幽魂权杖 31% (平时 12%) 从未持有强袭胸甲 20% (平时 10%) 38:58');
    expect(screen.queryByText('职业选手用这个英雄对上时多出 斧王')).toBeNull();
    expect(screen.getByText('第一件位移装').parentElement!.textContent).toBe('第一件位移装斧王 · 闪烁匕首 20:18');
    expect(stepLabel({ tool: 'build_check', args: { hero: 'beastmaster' } }, 'zh')).toBe('核对出装和致死伤害');
  });

  it('the build and pro_items records show public bracket × role items with win rates and STRATZ credit alongside pro items', async () => {
    const proItems = {
      status: 'ok', ref: 'pro_items:beastmaster', kind: 'pro_items', names: { beastmaster: '兽王', necrolyte: '瘟疫法师' },
      record: {
        ref: 'pro_items:beastmaster', hero: 'beastmaster', data_patch: '7.42',
        public_items_in_this_bracket: {
          bracket: 'la', bracket_name: '传奇–万古', role: 'support', role_name: '辅助（4–5 号位）',
          public_games: 200, hero_win_rate: 0.55, patch: '7.42', window: 'finished between 10:00 and 24:59', source: 'STRATZ',
          items: [{ item: 'aghanims_shard', name: '阿哈利姆魔晶', player_first_held: null, purchases: 116, share_of_public_games: 0.58, win_rate: 0.58, median_minute: 18 }],
        },
        mid_game_items: { pro_games: 42, window: 'finished between 10:00 and 24:59', items: [{ item: 'blink', name: '闪烁匕首', player_first_held: null, share_of_pro_games: 0.71 }] },
        built_more_against_these_enemies: [],
        note: 'mid_game_items and built_more_against_these_enemies are professional games, not this player\'s rank.',
      },
    };
    const buildWithBracket = {
      status: 'ok', ref: 'build:beastmaster', kind: 'build', names: { beastmaster: '兽王' },
      record: {
        ref: 'build:beastmaster', hero: 'beastmaster', data_patch: '7.42', deaths_total: 11, killed_by: {},
        damage_in_my_deaths: { share_from_enemy_attacks: 0.48, share_from_enemy_abilities_and_items: 0.49, by_enemy: [] },
        my_big_items_in_order: [], gold_in_big_items_by_purpose: {},
        answers_to_top_killers: [],
        most_built_in_this_bracket: {
          bracket: 'la', bracket_name: '传奇–万古', role: 'support', role_name: '辅助（4–5 号位）',
          public_games: 200, patch: '7.42', window: 'finished between 10:00 and 24:59', source: 'STRATZ',
          items: [{ item: 'aghanims_shard', name: '阿哈利姆魔晶', share_of_public_games_with_it_by_24_59: 0.58, win_rate: 0.58, player_first_held: null, built_for: [] }],
        },
        most_built_by_pros_on_this_hero: null,
        gap_closers: { mine: null, enemies: [] },
      },
    };
    ui.lang = 'zh';
    mockFetch({
      'ref=overview': overview,
      'ref=pro_items%3Abeastmaster': proItems,
      'ref=build%3Abeastmaster': buildWithBracket,
      '/review?': { status: 'ready', review: { ...review, match_id: 9100904021, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['pro_items:beastmaster', 'build:beastmaster'], fact: '辅助位路人局常出魔晶。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904021': { trace: true, model_configured: true, heroes },
    });
    page('/r/9100904021?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    await waitFor(() => {
      expect(screen.getAllByText(/传奇–万古 · 辅助（4–5 号位） · 200 场路人局/).length).toBe(2);
    });
    expect(screen.getAllByText(/\(STRATZ\)/).length).toBe(2);
    expect(screen.getAllByText(/阿哈利姆魔晶 · 胜率 58% · 从未持有/).length).toBe(2);
  });

  it('the strengths record: levels of both sides, the matchup with its numbers, an enemy\'s kills before and after each item', async () => {
    const spikes = { status: 'ok', ref: 'spikes:beastmaster', kind: 'spikes', names: { beastmaster: '兽王', phantom_assassin: '幻影刺客', axe: '斧王' }, record: {
      ref: 'spikes:beastmaster', hero: 'beastmaster', kills_of_me: { phantom_assassin: 7 }, kills_of_me_before_their_item: {}, kills_of_me_from_their_item_on: {},
      me: { reached: { level_6: '7:28', level_12: '18:39' }, ultimate: { ability: 'beastmaster_primal_roar', name: '原始咆哮', cooldown_by_level: [90, 75, 60] }, big_items: [{ item: 'pipe', name: '洞察烟斗', first_held: '29:08' }] },
      enemies: [
        { enemy: 'phantom_assassin', kills_of_me_total: 7, reached: { level_6: '6:14', level_12: '17:18', level_18: '25:31' }, big_items: [{ item: 'bfury', name: '狂战斧', first_held: '15:47', kills_of_me_before: 2, kills_of_me_from_then_on: 5 }], my_hero_against_them_in_public_games: { bracket: 'la', games: 800, win_rate: 0.44, my_hero_usually: 0.48, matchup: 'unfavoured' } },
        { enemy: 'axe', kills_of_me_total: 0, reached: { level_6: '8:01' }, big_items: [{ item: 'blink', name: '闪烁匕首', first_held: '20:18', gap_closer: true }] },
      ],
      level_at: [],
    } };
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': spikes, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['spikes:beastmaster'], fact: '幻影刺客 15:47 做出狂战斧。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    // A level not reached, and a matchup the data does not have, are dashes.
    expect(await screen.findByRole('row', { name: '兽王 7:28 18:39 –' })).toBeTruthy();
    expect(screen.getByRole('row', { name: '幻影刺客 6:14 17:18 25:31 7 44% (48%) · 吃亏' })).toBeTruthy();
    expect(screen.getByRole('row', { name: '斧王 8:01 – – 0 –' })).toBeTruthy();
    expect(screen.getByText('大招各级冷却').parentElement!.textContent).toBe('大招各级冷却原始咆哮 90 / 75 / 60');
    // Only for an enemy who killed the player: their items with the kills before → from then on.
    expect(screen.getByText('狂战斧').textContent).toBe('狂战斧 15:47 · 2 → 5');
    expect(screen.queryByText(/闪烁匕首 20:18/)).toBeNull();
    expect(stepLabel({ tool: 'power_spikes', args: { hero: 'beastmaster' } }, 'zh')).toBe('看双方的强势期');
  });

  it('line-up timing is a table of each hero\'s win rate by game length, with this game\'s column marked', async () => {
    const hero = (h: string, a: number | null, b: number | null, c: number | null, lean: string | null) => ({ hero: h, games: 1000, win_rate: 0.5, win_rate_under_35_min: a, win_rate_from_35_to_45_min: b, win_rate_over_45_min: c, change_from_short_to_long_games_in_points: -8.8, wins_more_in: lean });
    const timing = { status: 'ok', ref: 'lineup_timing', kind: 'lineup_timing', names: { sven: '斯温', beastmaster: '兽王', phantom_assassin: '幻影刺客' }, record: {
      ref: 'lineup_timing', source: 'STRATZ (https://stratz.com)', patch: '7.41', weeks: { from: '2026-10-15', to: '2026-11-11', count: 4 }, bracket: 'la', bracket_name: '传奇–万古', bracket_from: 'the_players_medal',
      this_game: { length: '42:31', group: 'from_35_to_45_min' },
      my_team: { heroes: [hero('sven', 0.564, 0.524, 0.475, 'shorter_games'), hero('beastmaster', null, 0.43, 0.449, null)], mean_win_rate_of_its_heroes: { under_35_min: null, from_35_to_45_min: 0.477, over_45_min: 0.462 } },
      enemy: { heroes: [hero('phantom_assassin', 0.444, 0.536, 0.533, 'longer_games')], mean_win_rate_of_its_heroes: { under_35_min: 0.444, from_35_to_45_min: 0.536, over_45_min: 0.533 } },
      mean_change_from_short_to_long_games_in_points: { my_team: null, enemy: 8.9 }, longer_games_favour: null,
    } };
    ui.lang = 'zh';
    mockFetch({ 'ref=overview': overview, '/evidence?': timing, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['lineup_timing'], fact: '你方的英雄在短局里赢得更多。' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    expect(await screen.findByText('STRATZ · 版本 7.41 · 2026-10-15 – 2026-11-11')).toBeTruthy();
    expect(screen.getByRole('row', { name: '斯温 56.4% 52.4% 47.5% 短局' })).toBeTruthy();
    // A win rate the data does not have is a dash, and so is a lean it cannot call.
    expect(screen.getByRole('row', { name: '兽王 – 43.0% 44.9% –' })).toBeTruthy();
    expect(screen.getByRole('row', { name: '幻影刺客 44.4% 53.6% 53.3% 长局' })).toBeTruthy();
    expect(screen.getByRole('row', { name: '我方 · 五人平均 – 47.7% 46.2%' })).toBeTruthy();
    expect(screen.getByRole('row', { name: '敌方 · 五人平均 44.4% 53.6% 53.3%' })).toBeTruthy();
    // The group this game fell in is the marked column.
    expect(screen.getByText('52.4%').className).toBe('is-now');
    expect(screen.getByText('56.4%').className).toBe('');
    expect(screen.getByText('每个英雄单独统计，不代表整套阵容的胜率。')).toBeTruthy();
    expect(stepLabel({ tool: 'lineup_timing', args: {} }, 'zh')).toBe('查双方英雄在长局、短局的胜率');
  });

  it('names a tempo step and a building in the reader\'s language', () => {
    expect(stepLabel({ tool: 'tempo_report', args: { hero: 'beastmaster' } }, 'zh')).toBe('看各阶段的推进和节奏');
    expect(stepLabel({ tool: 'tempo_report', args: { hero: 'beastmaster' } }, 'en')).toBe('Reading who took the map, and when');
    expect([buildingLabel('badguys_tower1_mid', 'en'), buildingLabel('goodguys_melee_rax_top', 'en'), buildingLabel('badguys_tower4', 'en'), buildingLabel('goodguys_fort', 'en')]).toEqual(['mid tier-1 tower', 'top melee barracks', 'tier-4 tower', 'Ancient']);
    expect([buildingLabel('badguys_range_rax_bot', 'zh'), buildingLabel('badguys_tower4', 'zh'), buildingLabel('goodguys_fort', 'zh'), buildingLabel('npc_something_else', 'zh')]).toEqual(['下路远程兵营', '4 塔', '遗迹', 'npc something else']);
  });

  it('legacy ?plan= query parameters are silently ignored across status polls, start, and follow-up chat', async () => {
    let started: any = null;
    const calls = mockFetch({
      '/chat': () => sse([{ text: '答。' }, { done: true }]),
      'ref=overview': overview,
      '/review?': () => (started ? { status: 'ready', review: { ...review, lang: 'zh' }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 } : { status: 'none' }),
      '/review': (_u: string, init?: RequestInit) => { if (init?.method !== 'POST') return null; started = JSON.parse(String(init.body)); return { status: 'running', steps: [] }; },
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    ui.lang = 'zh';
    render(<MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=zh&plan=push']}><Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByRole('button', { name: '开始复盘' })).toBeTruthy();
    expect(screen.queryByRole('radiogroup', { name: '这局你想怎么打？（可选）' })).toBeNull();
    await waitFor(() => expect(calls.some((c) => c.url.includes('/review?'))).toBe(true));
    expect(calls.some((c) => c.url.includes('plan='))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '开始复盘' }));
    await waitFor(() => expect(started).toEqual({ hero: 'beastmaster', lang: 'zh' }));
    const box = await screen.findByRole('textbox', { name: '问教练' }, { timeout: 5000 });
    fireEvent.change(box, { target: { value: '怎么推？' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/chat'))).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/chat'))!.init!.body))).toEqual({ hero: 'beastmaster', lang: 'zh', question: '怎么推？', history: [], coach: 'axe' });
  });

  it('omits both pre-review and post-review plan/focus-fight questionnaires (zero nagging)', async () => {
    mockFetch({
      'ref=overview': overview,
      '/review?': { status: 'ready', review: { ...review, lang: 'zh' }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    ui.lang = 'zh';
    render(<MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=zh']}><Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes></MemoryRouter>);
    await screen.findByRole('heading', { level: 2, name: '问题与改法' });
    // Post-review plan picker & rewrite prompt are removed.
    expect(document.querySelector('.ag-intent')).toBeNull();
    expect(screen.queryByRole('button', { name: '抓人带节奏' })).toBeNull();
    expect(screen.queryByRole('button', { name: '重写' })).toBeNull();
    cleanup();
    // Pre-review start screen also goes straight to the primary CTA without plan or turning-point fight quizzes.
    mockFetch({
      '/review?': { status: 'none' },
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    render(<MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=zh']}><Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByRole('button', { name: '开始复盘' })).toBeTruthy();
    expect(document.querySelector('.ag-recall')).toBeNull();
    expect(screen.queryByText(/这局你原本想怎么打/)).toBeNull();
    expect(screen.queryByText(/你感觉哪波团最关键/)).toBeNull();
  });

  it('a word on a finding names the review on screen: its prompt version and its writer\'s own id, never "the default"', async () => {
    const offer = { trace: true, model_configured: true, heroes, models: ['deepseek-flash', 'kimi-k3.1-pro'], default_model: 'deepseek-flash', model_meta: { 'kimi-k3.1-pro': { label: 'Kimi K3.1 Pro', minutes: [13, 13] } } };
    const ready = (extra: object) => ({ status: 'ready', review: { ...review, lang: 'zh' }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 1, ...extra });
    const calls = mockFetch({ '/feedback': { status: 'ok' }, 'ref=overview': overview, '/review?': ready({ prompt_version: 37 }), '/api/agent/9100904020': offer });
    ui.lang = 'zh';
    page('/r/9100904020?hero=beastmaster&lang=zh');
    const group = await screen.findByRole('group', { name: '这条说得对吗？' });
    fireEvent.click(within(group).getByRole('button', { name: '说得对' }));
    await waitFor(() => expect(calls.some((c) => c.url.includes('/feedback'))).toBe(true));
    const sent = JSON.parse(String(calls.find((c) => c.url.includes('/feedback'))!.init!.body));
    // The default here is asked for by no name (`model` is null on this page), and still named by its id in the word.
    expect(sent).toMatchObject({ hero: 'beastmaster', lang: 'zh', version: 37, model: 'deepseek-flash', finding: 0, title: review.findings[0].title, rating: 'right' });
    cleanup();
    // The same review once another model is the default here: another memory slot would be a second record, and
    // the default's alias would be Kimi. The id says DeepSeek either way — and what was said is still shown.
    mockFetch({ 'ref=overview': overview, '/review?': ready({ prompt_version: 37 }), '/api/agent/9100904020': { ...offer, default_model: 'kimi-k3.1-pro' } });
    page('/r/9100904020?hero=beastmaster&lang=zh&model=deepseek-flash');
    expect(within(await screen.findByRole('group', { name: '这条说得对吗？' })).getByRole('button', { name: '说得对' }).getAttribute('aria-pressed')).toBe('true');
    cleanup();
    // Written again under a newer prompt: unanswered, even with the same title.
    mockFetch({ 'ref=overview': overview, '/review?': ready({ prompt_version: 38 }), '/api/agent/9100904020': offer });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    expect(within(await screen.findByRole('group', { name: '这条说得对吗？' })).getByRole('button', { name: '说得对' }).getAttribute('aria-pressed')).toBe('false');
    cleanup();
    // A server that does not say which version the review is: the question is not asked, since the word could not be placed.
    mockFetch({ 'ref=overview': overview, '/review?': ready({}), '/api/agent/9100904020': offer });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
    expect(screen.queryByRole('group', { name: '这条说得对吗？' })).toBeNull();
  });

  it('the reader picks who writes the review: the model goes in the link, the start, every poll, the chat and the shared link', async () => {
    let started: any = null;
    const offer = {
      trace: true, model_configured: true, heroes,
      models: ['deepseek-flash', 'kimi-k3.1-pro', 'glm-5.3'],
      default_model: 'deepseek-flash',
      model_meta: {
        'deepseek-flash': { label: 'DeepSeek 4.1 Flash', minutes: [2, 3] },
        'kimi-k3.1-pro': { label: 'Kimi K3.1 Pro', minutes: [13, 13] },
        'glm-5.3': { label: 'GLM-5.3', minutes: [24, 24] },
      },
    };
    const calls = mockFetch({
      '/chat': () => sse([{ text: '答。' }, { done: true }]),
      'ref=overview': overview,
      // The default's review exists; the other model's does not until it is started.
      '/review?': (url: string) => (!url.includes('model=') || started ? { status: 'ready', review: { ...review, lang: 'zh', verdict: url.includes('model=') ? 'Kimi 的结论。' : 'DeepSeek 的结论。' }, verification: { repaired: false, dropped: 0 }, model: url.includes('model=') ? 'k3.1-pro' : 'deepseek-flash', tool_calls: 9 } : { status: 'none' }),
      '/review': (_u: string, init?: RequestInit) => { if (init?.method !== 'POST') return null; started = JSON.parse(String(init.body)); return { status: 'running', steps: [] }; },
      '/api/agent/9100904020': offer,
    });
    ui.lang = 'zh';
    const Where = () => { const l = useLocation(); return <p data-testid="where">{l.search}</p>; };
    render(<MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=zh']}><Where /><Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes></MemoryRouter>);
    // On the default's finished review: who wrote it, and the others to compare with.
    expect(await screen.findByText('DeepSeek 的结论。')).toBeTruthy();
    const bar = screen.getByRole('radiogroup', { name: '撰写模型' });
    expect(within(bar).getAllByRole('radio').map((r) => [r.textContent, r.getAttribute('aria-checked')])).toEqual([['DeepSeek 4.1 Flash · 约 2–3 分钟', 'true'], ['Kimi K3.1 Pro · 约 13 分钟', 'false'], ['GLM-5.3 · 约 24 分钟', 'false']]);
    // It stands after the review, under the poster: nothing sits between the reader and the headline.
    const headline = screen.getByRole('heading', { level: 1 });
    expect(headline.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector('.pz-poster')!.compareDocumentPosition(document.querySelector('.ag-layout')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(within(bar).getByRole('radio', { name: 'Kimi K3.1 Pro · 约 13 分钟' }));
    expect(screen.getByTestId('where').textContent).toContain('model=kimi-k3.1-pro');
    // That model has no review of this game yet: the start is offered with it picked, and nothing has been started.
    const group = await screen.findByRole('radiogroup', { name: '由哪个模型来写？' });
    // Each button says how long that model takes, before the reader picks.
    expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['DeepSeek 4.1 Flash · 约 2–3 分钟', 'Kimi K3.1 Pro · 约 13 分钟', 'GLM-5.3 · 约 24 分钟']);
    expect(within(group).getByRole('radio', { name: 'Kimi K3.1 Pro · 约 13 分钟' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText('DeepSeek 的结论。')).toBeNull();
    // The wait it is told is that model's, as timed — not the default's two to three minutes.
    expect(screen.getByText(/用 Kimi K3\.1 Pro 写，预计约 13 分钟（按实测）；DeepSeek 4\.1 Flash 约 2–3 分钟。/)).toBeTruthy();
    expect(screen.queryByText(/然后写出该改什么。大约两到三分钟。/)).toBeNull();
    expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
    await waitFor(() => expect(calls.some((c) => c.url.includes('/review?') && c.url.includes('model=kimi-k3.1-pro'))).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: '开始复盘' }));
    await waitFor(() => expect(started).toEqual({ hero: 'beastmaster', lang: 'zh', model: 'kimi-k3.1-pro' }));
    expect(await screen.findByText('Kimi 的结论。', {}, { timeout: 5000 })).toBeTruthy();
    // A question goes to the model that wrote the review on screen.
    const box = screen.getByRole('textbox', { name: '问教练' });
    fireEvent.change(box, { target: { value: '怎么打？' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/chat'))).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/chat'))!.init!.body))).toMatchObject({ question: '怎么打？', model: 'kimi-k3.1-pro' });
    // Back to the default: the model leaves the link and the requests, and the default's review is shown again.
    fireEvent.click(within(screen.getByRole('radiogroup', { name: '撰写模型' })).getByRole('radio', { name: 'DeepSeek 4.1 Flash · 约 2–3 分钟' }));
    expect(screen.getByTestId('where').textContent).not.toContain('model=');
    expect(await screen.findByText('DeepSeek 的结论。')).toBeTruthy();
  });

  it('with one model, or none listed, there is nothing to pick; a model the server does not offer is not asked for', async () => {
    const calls = mockFetch({ 'ref=overview': overview, '/review?': { status: 'none' }, '/review': (_u: string, init?: RequestInit) => (init?.method === 'POST' ? { status: 'running', steps: [] } : null), '/api/agent/9100904020': { trace: true, model_configured: true, heroes, models: ['deepseek-flash'], default_model: 'deepseek-flash' } });
    // The link names a model this server does not offer (and one that is no model): the default is asked for.
    page('/r/9100904020?hero=beastmaster&lang=en&model=glm-5.3');
    expect(await screen.findByRole('heading', { name: 'Review this game' })).toBeTruthy();
    expect(screen.queryByRole('radiogroup', { name: 'Which model writes it?' })).toBeNull();
    expect(screen.getByText(/^The coach finds where the game turned and takes you to that play\. About two to three minutes\.$/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(calls.some((c) => c.init?.method === 'POST')).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/review') && c.init?.method === 'POST')!.init!.body))).toEqual({ hero: 'beastmaster', lang: 'en' });
    expect(calls.some((c) => c.url.includes('model='))).toBe(false);
  });

  it('the wait told is the writing model\'s, also when a slow model is the server\'s default (review of #327)', async () => {
    // A server set up with Kimi alone: nothing to pick, no model in the requests, and Kimi's wait — not two to three minutes.
    const calls = mockFetch({ 'ref=overview': overview, '/review?': { status: 'none' }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes, models: ['kimi-k3.1-pro'], default_model: 'kimi-k3.1-pro', model_meta: { 'kimi-k3.1-pro': { label: 'Kimi K3.1 Pro', minutes: [13, 13] } } } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { name: 'Review this game' })).toBeTruthy();
    expect(screen.getByText(/^The coach finds where the game turned and takes you to that play\. With Kimi K3\.1 Pro, expect about 13 minutes \(as timed on a real game\)\.$/)).toBeTruthy();
    expect(screen.queryByText(/two to three/)).toBeNull();
    expect(calls.some((c) => c.url.includes('model='))).toBe(false);
  });

  it('while a review is being written the page says who writes it and how long to expect; a model that was not timed gets no time', async () => {
    const offer = {
      trace: true, model_configured: true, heroes,
      models: ['deepseek-flash', 'glm-5.3-flash', 'glm-5.4'],
      default_model: 'deepseek-flash',
      model_meta: {
        'deepseek-flash': { label: 'DeepSeek 4.1 Flash', minutes: [2, 3] },
        'glm-5.3-flash': { label: 'GLM-5.3 Flash', minutes: [11, 13] },
        'glm-5.4': { label: 'GLM-5.4', minutes: null },
      },
    };
    mockFetch({ 'ref=overview': overview, '/review?': { status: 'running', steps: [{ tool: 'match_overview', args: {} }] }, '/api/agent/9100904020': offer });
    const first = page('/r/9100904020?hero=beastmaster&lang=en&model=glm-5.3-flash');
    expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
    expect(screen.getByText('GLM-5.3 Flash is writing it: expect about 11–13 minutes.')).toBeTruthy();
    first.unmount();
    // The default's wait is said too, where the server names its models.
    const second = page('/r/9100904020?hero=beastmaster&lang=en');
    expect(await screen.findByText('DeepSeek 4.1 Flash is writing it: expect about 2–3 minutes.')).toBeTruthy();
    second.unmount();
    // GLM-5.4 was never timed: its button and its wait say nothing about how long, rather than a guess.
    const third = page('/r/9100904020?hero=beastmaster&lang=en&model=glm-5.4');
    expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
    expect(screen.queryByText(/is writing it/)).toBeNull();
    third.unmount();
    mockFetch({ 'ref=overview': overview, '/review?': { status: 'none' }, '/api/agent/9100904020': offer });
    page('/r/9100904020?hero=beastmaster&lang=en&model=glm-5.4');
    const group = await screen.findByRole('radiogroup', { name: 'Which model writes it?' });
    expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual(['DeepSeek 4.1 Flash · about 2–3 minutes', 'GLM-5.3 Flash · about 11–13 minutes', 'GLM-5.4']);
    expect(screen.queryByText(/expect about|two to three/)).toBeNull();
  });

  it('a personal link names the model that wrote the review, also when that model is the server\'s default (review of #327)', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { copied.push(text); } } });
    const ready = { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'k3.1-pro', tool_calls: 9 };
    // Kimi is this server's default: nothing in the page's requests names it…
    const calls = mockFetch({ 'ref=overview': overview, '/review?': ready, '/api/agent/9100904020': { trace: true, model_configured: true, heroes, models: ['kimi-k3.1-pro'], default_model: 'kimi-k3.1-pro' } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Copy my link' }));
    // …but the link does, so it opens Kimi's review on a server whose default has since become another model.
    await waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toContain('hero=beastmaster&model=kimi-k3.1-pro&ref=share');
    expect(calls.some((c) => c.url.includes('model='))).toBe(false);
    cleanup();
    // So does a link to DeepSeek's review: without its name it would open whatever the default is.
    copied.length = 0;
    mockFetch({ 'ref=overview': overview, '/review?': { ...ready, model: 'deepseek-flash' }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes, models: ['kimi-k3.1-pro', 'deepseek-flash'], default_model: 'kimi-k3.1-pro' } });
    page('/r/9100904020?hero=beastmaster&lang=en&model=deepseek-flash');
    fireEvent.click(await screen.findByRole('button', { name: 'Copy my link' }));
    await waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).toContain('hero=beastmaster&model=deepseek-flash&ref=share');
    cleanup();
    // A server that lists no models has one writer: its links name none, as before.
    copied.length = 0;
    mockFetch({ 'ref=overview': overview, '/review?': ready, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Copy my link' }));
    await waitFor(() => expect(copied).toHaveLength(1));
    expect(copied[0]).not.toContain('model=');
  });

  it('the start screen goes straight to the button without asking for a plan, and an unknown plan in a link is ignored', async () => {
    const calls = mockFetch({ 'ref=overview': overview, '/review?': { status: 'none' }, '/review': (_u: string, init?: RequestInit) => (init?.method === 'POST' ? { status: 'running', steps: [] } : null), '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    const startBtn = await screen.findByRole('button', { name: 'Review my game' });
    expect(screen.queryByRole('radiogroup', { name: 'What were you going for this game? (optional)' })).toBeNull();
    fireEvent.click(startBtn);
    await waitFor(() => expect(calls.some((c) => c.init?.method === 'POST')).toBe(true));
    expect(JSON.parse(String(calls.find((c) => c.init?.method === 'POST')!.init!.body))).toEqual({ hero: 'beastmaster', lang: 'en' });
    // A plan in a link that is none of the four is no plan.
    cleanup();
    const calls2 = mockFetch({ 'ref=overview': overview, '/review?': { status: 'none' }, '/review': (_u: string, init?: RequestInit) => (init?.method === 'POST' ? { status: 'running', steps: [] } : null), '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=en&plan=cheese');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(calls2.some((c) => c.init?.method === 'POST')).toBe(true));
    expect(JSON.parse(String(calls2.find((c) => c.init?.method === 'POST')!.init!.body))).toEqual({ hero: 'beastmaster', lang: 'en' });
  });

  it('a building the team took shows who on the other side was alive and near; a window shows who got richer', async () => {
    const building = { status: 'ok', ref: 'farm:beastmaster:b2', kind: 'farm', names: { axe: '斧王' }, record: { ref: 'farm:beastmaster:b2', clock: '18:45', building: 'goodguys_tower1_mid', enemy_heroes_alive: 3, enemy_heroes_near_your_team: [] } };
    const win = { status: 'ok', ref: 'farm:beastmaster:w2', kind: 'farm', names: { phantom_assassin: '幻影刺客', sven: '斯温' }, record: { ref: 'farm:beastmaster:w2', window: 'window:beastmaster:2', clock: '19:00–29:00', ahead: 'my_team', gained: { phantom_assassin: 7000, sven: 5000 }, gained_most: { my_team: 'sven', enemy: 'phantom_assassin' } } };
    ui.lang = 'zh';
    mockFetch({ 'ref=farm%3Abeastmaster%3Ab2': building, 'ref=farm%3Abeastmaster%3Aw2': win, 'ref=overview': overview, '/review?': { status: 'ready', review: { ...review, lang: 'zh', findings: [{ ...review.findings[0], evidence: [{ refs: ['farm:beastmaster:b2'], fact: 'a' }, { refs: ['farm:beastmaster:w2'], fact: 'b' }] }] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    const opens = await screen.findAllByRole('button', { name: '数据明细' });
    const chip = (text: string) => screen.getByText((_, el) => /^ag-chip/.test(el?.className ?? '') && el!.textContent === text);
    fireEvent.click(opens[0]);
    expect(await screen.findByText('· 中路 1 塔', { exact: false })).toBeTruthy();
    expect(chip('对方存活 3')).toBeTruthy();
    expect(chip('没有人')).toBeTruthy();
    fireEvent.click(opens[1]);
    expect(await screen.findByText('19:00–29:00')).toBeTruthy();
    expect(screen.getByRole('row', { name: '幻影刺客 7000' }).className).toBe('is-me');
  });

  it('a tool\'s totals are shown in the reader\'s language, a moment as its clock', async () => {
    const totals = { ref: 'audit:beastmaster:primal_roar', kind: 'audit', names: { beastmaster: '兽王', beastmaster_primal_roar: '原始咆哮', phantom_assassin: '幻影刺客' }, record: { ref: 'audit:beastmaster:primal_roar', ref_scope: 'summary', hero: 'beastmaster', ability: 'beastmaster_primal_roar', learned_at: { t: 450.1, clock: '7:30' }, casts_total: 10, by_target: { phantom_assassin: 4 }, deaths_with_it_ready_and_not_cast_total: 3 } };
    mockFetch({
      'ref=overview': overview,
      '/evidence?': totals,
      '/review?': { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    ui.lang = 'zh';
    page('/r/9100904020?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    const chip = (text: string) => screen.getByText((_, el) => el?.className === 'ag-chip' && el.textContent === text);
    expect(await screen.findByText('兽王 · 原始咆哮')).toBeTruthy();
    expect(chip('学会于 7:30')).toBeTruthy();
    expect(chip('施放次数 10')).toBeTruthy();
    expect(chip('目标 · 幻影刺客 4')).toBeTruthy();
    expect(chip('阵亡前冷却已好，未记录施放 3')).toBeTruthy();
    expect(screen.getByText(/当时能否出手，还要看蓝量和控制/)).toBeTruthy();
    expect(screen.queryByText('技能就绪未放就阵亡')).toBeNull();
    expect(screen.queryByText(/casts total|by target|learned at/)).toBeNull();
  });

  it('the deaths\' totals say what they have in common and where the damage came from', async () => {
    const totals = { ref: 'deaths:beastmaster', kind: 'deaths', names: { beastmaster: '兽王', phantom_assassin: '幻影刺客' }, record: { ref: 'deaths:beastmaster', ref_scope: 'summary', hero: 'beastmaster', deaths_total: 11, killed_by: { phantom_assassin: 7 }, deaths_where: { health_below_half_at_window_start: [], outside_fights: ['0:47', '2:51'] }, damage_in_death_windows_total: 23757, damage_in_death_windows: { 'phantom_assassin: attacks': 10453 }, damage_share_in_death_windows: { 'phantom_assassin: attacks': 0.44 } } };
    mockFetch({
      'ref=overview': overview,
      '/evidence?': totals,
      '/review?': { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/8000000021': { trace: true, model_configured: true, heroes },
    });
    ui.lang = 'zh';
    // Another match id: evidence is remembered per match.
    page('/r/8000000021?hero=beastmaster&lang=zh');
    fireEvent.click((await screen.findAllByRole('button', { name: '数据明细' }))[0]);
    const chip = (text: string) => screen.getByText((_, el) => el?.className === 'ag-chip' && el.textContent === text);
    expect(await screen.findByText((_, el) => el?.className === 'ag-chip' && el.textContent === '团战之外的阵亡 2')).toBeTruthy();
    expect(chip('其中 · 幻影刺客 普通攻击 44%')).toBeTruthy();
    expect(chip('各次阵亡前承受的伤害 23757')).toBeTruthy();
    // A list no death is in is not a chip; the amounts behind the shares are not repeated.
    expect(screen.queryByText(/起步不到半血/)).toBeNull();
    expect(screen.queryByText(/10453/)).toBeNull();
  });

  it('a finding renders plain prose and fix without dogmatic When/Do rule template boxes', async () => {
    const legacyRuled = { ...review, findings: [{ ...review.findings[0], rule: { when: 'Her Black King Bar is still unused', do: 'hold the roar until it ends', this_game: '6 of 7 windows' } }] };
    mockFetch({ 'ref=overview': overview, '/review?': { status: 'ready', review: legacyRuled, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/8000000022': { trace: true, model_configured: true, heroes } });
    ui.lang = 'en';
    page('/r/8000000022?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { level: 3, name: review.findings[0].title })).toBeTruthy();
    expect(screen.getByText('Keep it for her.')).toBeTruthy();
    expect(screen.queryByLabelText('Rule for next game')).toBeNull();
    expect(screen.queryByText('Her Black King Bar is still unused')).toBeNull();
  });

  it('the funnel: the page says it was opened, a review was asked for, refused, and seen', async () => {
    let posts = 0;
    mockFetch({
      '/review?': () => (posts < 2 ? { status: 'none' } : { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }),
      'ref=overview': overview,
      '/review': () => (++posts === 1 ? { __status: 429, code: 'rate_limited', retryAfterSec: 3600 } : { __status: 202, status: 'running', steps: [] }),
      '/api/agent/8000000031': { trace: true, model_configured: true, heroes },
    });
    page('/r/8000000031?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Review my game' }));
    await waitFor(async () => expect((await events()).map((e) => e.event)).toContain('review_viewed'), { timeout: 6000 });
    const sent = await events();
    await waitFor(async () => expect((await events()).map((e) => e.event)).toContain('review_ready'));
    expect((await events()).map((e) => e.event)).toEqual(['match_opened', 'review_requested', 'review_refused', 'review_requested', 'review_viewed', 'review_ready']);
    expect(sent[0].props).toEqual({ matchId: '8000000031', lang: 'en' });
    expect(sent[1].props).toEqual({ matchId: '8000000031', lang: 'en', hero: 'beastmaster', step: 'review' });
    // Too long to wait out on the page: said once, not counted down.
    expect(sent[2].props).toEqual({ matchId: '8000000031', reason: 'rate', waits: false });
    expect(sent[4].props).toEqual({ ui: 'agent', hero: 'beastmaster', lang: 'en', matchId: '8000000031' });
    expect((await events())[5].props).toEqual({ matchId: '8000000031', hero: 'beastmaster', lang: 'en' });
    // Opening the same game again in this session is not a second visitor.
    cleanup();
    page('/r/8000000031?hero=beastmaster&lang=en');
    await screen.findByRole('heading', { level: 1 });
    expect((await events()).filter((e) => e.event === 'match_opened')).toHaveLength(1);
  }, 10000);

  describe('sharing the finished review', () => {
    const readyRoutes = (id: string) => ({
      'ref=overview': overview,
      '/review?': { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      [`/api/agent/${id}`]: { trace: true, model_configured: true, heroes },
    });
    const clipboard = (impl: (t: string) => Promise<void>) => {
      const writeText = vi.fn(impl);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      return writeText;
    };
    afterEach(() => { delete (navigator as any).clipboard; delete (navigator as any).share; });

    it('"send to my team" copies a link with no hero in it; "copy my link" keeps the hero and drops legacy plan params', async () => {
      ui.lang = 'zh';
      const writeText = clipboard(async () => {});
      mockFetch(readyRoutes('8000000041'));
      page('/r/8000000041?hero=beastmaster&plan=push&lang=zh');
      fireEvent.click(await screen.findByRole('button', { name: '发给队友' }));
      await screen.findByRole('button', { name: '链接已复制，发到队伍群里吧' });
      const origin = window.location.origin;
      expect(writeText).toHaveBeenLastCalledWith(`我把咱们这局 #8000000041 复盘了，选你玩的英雄，看看你这局能改什么： ${origin}/r/8000000041?ref=team&lang=zh`);
      fireEvent.click(screen.getByRole('button', { name: '复制我的链接' }));
      await screen.findByRole('button', { name: '已复制' });
      expect(writeText).toHaveBeenLastCalledWith(`${origin}/r/8000000041?hero=beastmaster&ref=share&lang=zh`);
      const shared = (await events()).filter((e) => e.event === 'report_shared').map((e) => e.props);
      expect(shared).toEqual([{ target: 'team', method: 'copy', matchId: '8000000041' }, { target: 'self', method: 'copy', matchId: '8000000041' }]);
    });

    it('a browser that refuses the clipboard is shown the link to copy by hand, and nothing is counted as shared', async () => {
      clipboard(async () => { throw new Error('denied'); });
      mockFetch(readyRoutes('8000000042'));
      page('/r/8000000042?hero=beastmaster&lang=en');
      fireEvent.click(await screen.findByRole('button', { name: 'Copy my link' }));
      const box = await screen.findByLabelText('Copy this link:');
      // English is said in the link too: the review is the English one, whatever language the recipient last chose.
      expect((box as HTMLInputElement).value).toBe(`${window.location.origin}/r/8000000042?hero=beastmaster&ref=share&lang=en`);
      expect((await events()).filter((e) => e.event === 'report_shared')).toEqual([]);
    });

    it('on a phone the share sheet opens; closing it neither copies nor counts', async () => {
      const writeText = clipboard(async () => {});
      const matchMedia = window.matchMedia;
      window.matchMedia = ((q: string) => ({ matches: q === '(pointer: coarse)', media: q, addEventListener() {}, removeEventListener() {} })) as any;
      let answer: () => Promise<void> = async () => {};
      const share = vi.fn(() => answer());
      (navigator as any).share = share;
      try {
        mockFetch(readyRoutes('8000000043'));
        page('/r/8000000043?hero=beastmaster&lang=en');
        fireEvent.click(await screen.findByRole('button', { name: 'Send to my team' }));
        await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
        expect(share).toHaveBeenCalledWith({ text: 'I had our game #8000000043 reviewed — pick the hero you played and see what you could change:', url: `${window.location.origin}/r/8000000043?ref=team` });
        await waitFor(async () => expect((await events()).filter((e) => e.event === 'report_shared').map((e) => e.props)).toEqual([{ target: 'team', method: 'native', matchId: '8000000043' }]));
        answer = async () => { throw Object.assign(new Error('closed'), { name: 'AbortError' }); };
        fireEvent.click(screen.getByRole('button', { name: 'Send to my team' }));
        await waitFor(() => expect(share).toHaveBeenCalledTimes(2));
        await new Promise((r) => setTimeout(r, 50));
        expect(writeText).not.toHaveBeenCalled();
        expect((await events()).filter((e) => e.event === 'report_shared')).toHaveLength(1);
      } finally { window.matchMedia = matchMedia; }
    });

    it('a teammate who comes in by the team link is told so, picks their hero, and the visit is counted as arrived by it', async () => {
      mockFetch(readyRoutes('8000000044'));
      page('/r/8000000044?ref=team');
      expect(await screen.findByText('A teammate sent you this game.')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: /Beastmaster/ }));
      await screen.findByRole('button', { name: 'Send to my team' });
      await waitFor(async () => expect((await events()).map((e) => e.event)).toContain('review_viewed'));
      const sent = await events();
      expect(sent.find((e) => e.event === 'match_opened').props).toEqual({ matchId: '8000000044', lang: 'en', ref: 'team' });
      expect(sent.find((e) => e.event === 'review_viewed').props).toEqual({ ui: 'agent', hero: 'beastmaster', lang: 'en', ref: 'team', matchId: '8000000044' });
    });
  });

  it('a visit that came by a community link counts the match page and the review it got for that source', async () => {
    window.sessionStorage.setItem('dota2ai.src', 'xhh');
    let posts = 0;
    mockFetch({
      '/review?': () => (posts < 1 ? { status: 'none' } : { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }),
      'ref=overview': overview,
      '/review': () => { posts += 1; return { __status: 202, status: 'running', steps: [] }; },
      '/api/agent/8000000051': { trace: true, model_configured: true, heroes },
    });
    page('/r/8000000051?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(async () => expect((await events()).map((e) => e.event)).toContain('review_ready'), { timeout: 6000 });
    const sent = await events();
    expect(sent.find((e) => e.event === 'match_opened').props).toEqual({ matchId: '8000000051', lang: 'en', src: 'xhh' });
    expect(sent.find((e) => e.event === 'review_ready').props).toEqual({ matchId: '8000000051', hero: 'beastmaster', lang: 'en', src: 'xhh' });
  }, 10000);

  it('the wait offers to notify the reader when the review is ready, and says the step in the tab title', async () => {
    class N { static permission = 'default'; static requestPermission = async () => 'granted'; }
    (window as any).Notification = N;
    try {
      mockFetch({
        '/review?': { status: 'running', steps: [] },
        '/api/agent/8000000061': { trace: true, model_configured: true, heroes },
      });
      window.sessionStorage.setItem('dota2ai.review-intent.8000000061.beastmaster.en', '1');
      page('/r/8000000061?hero=beastmaster&lang=en');
      expect(await screen.findByRole('button', { name: 'Notify me when it is ready' })).toBeTruthy();
      expect(document.title).toMatch(/^\(\d\/4\) Reviewing · Beastmaster — dota2\.ai$/);
    } finally { delete (window as any).Notification; }
  });

  it('the page counts as opened before anything has loaded, so a reader who leaves while it loads is counted', async () => {
    mockFetch({ '/api/agent/8000000033/scoreboard': () => new Promise(() => {}), '/api/agent/8000000033': () => new Promise(() => {}) });
    page('/r/8000000033?lang=en');
    await waitFor(async () => expect((await events()).map((e) => e.event)).toEqual(['match_opened']));
    expect((await events())[0].props).toEqual({ matchId: '8000000033', lang: 'en' });
  });

  it('a review asked for after another one on the same game was seen is still counted as got', async () => {
    let started: any = null;
    mockFetch({
      'ref=overview': overview,
      '/review?': (url: string) => (url.includes('hero=beastmaster') || started ? { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 } : { status: 'none' }),
      '/review': (_u: string, init?: RequestInit) => { started = JSON.parse(String(init?.body)); return { __status: 202, status: 'running', steps: [] }; },
      '/api/agent/8000000034': { trace: true, model_configured: true, heroes },
    });
    render(<MemoryRouter initialEntries={['/r/8000000034?hero=beastmaster&lang=en']}><Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes></MemoryRouter>);
    // The review already there is seen first.
    await waitFor(async () => expect((await events()).map((e) => e.event)).toContain('review_viewed'));
    cleanup();
    render(<MemoryRouter initialEntries={['/r/8000000034?hero=axe&lang=en']}><Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(started).toEqual({ hero: 'axe', lang: 'en' }));
    await waitFor(async () => expect((await events()).map((e) => e.event)).toContain('review_ready'), { timeout: 5000 });
    expect((await events()).filter((e) => e.event === 'review_viewed')).toHaveLength(1);
  }, 10000);

  it('a refusal the page counts down is counted as one it waits out', async () => {
    mockFetch({ '/review?': { status: 'none' }, '/review': { __status: 429, code: 'rate_limited', retryAfterSec: 60 }, '/api/agent/8000000035': { trace: true, model_configured: true, heroes } });
    page('/r/8000000035?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await screen.findByRole('alert');
    await waitFor(async () => expect((await events()).find((e) => e.event === 'review_refused')?.props).toEqual({ matchId: '8000000035', reason: 'rate', waits: true }));
  });

  it('a question to the coach is counted, and what was asked never leaves in the event', async () => {
    const calls = mockFetch({
      '/chat': () => sse([{ text: '答。' }, { done: true }]),
      'ref=overview': overview,
      '/review?': { status: 'ready', review: { ...review, lang: 'zh' }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/8000000032': { trace: true, model_configured: true, heroes },
    });
    ui.lang = 'zh';
    page('/r/8000000032?hero=beastmaster&lang=zh');
    const box = await screen.findByRole('textbox', { name: '问教练' });
    fireEvent.change(box, { target: { value: '我第二次为什么死？' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/chat'))).toBe(true));
    const sent = await events();
    expect(sent.find((e) => e.event === 'chat_asked')?.props).toEqual({ matchId: '8000000032', lang: 'zh', hero: 'beastmaster' });
    // A review that was already there when the page opened is viewed, not one this reader asked for.
    expect(sent.find((e) => e.event === 'review_viewed')?.props).toMatchObject({ ui: 'agent' });
    expect(sent.some((e) => e.event === 'review_ready')).toBe(false);
    expect(JSON.stringify(sent)).not.toContain('为什么');
  });

  it('a refused start explains itself', async () => {
    mockFetch({ '/review?': { status: 'none' }, '/review': { __status: 429, code: 'rate_limited', retryAfterSec: 60 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Too many reviews');
  });

  it('a refused start says how long, keeps the button off until then, and starts by itself when the wait is over', async () => {
    let posts = 0;
    const calls = mockFetch({
      '/review?': { status: 'none' },
      '/review': () => (++posts === 1 ? { __status: 429, code: 'rate_limited', retryAfterSec: 2 } : { __status: 202, status: 'running', steps: [] }),
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    ui.lang = 'zh';
    page('/r/9100904020?hero=beastmaster&lang=zh');
    const button = await screen.findByRole('button', { name: '开始复盘' });
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toMatch(/^从这里发起的复盘太多了，0:0[12] 后自动开始。$/);
    const again = screen.getByRole('button', { name: '开始复盘' }) as HTMLButtonElement;
    expect(again.disabled).toBe(true);
    // Clicking while it counts down sends nothing.
    fireEvent.click(again);
    expect(calls.filter((c) => c.init?.method === 'POST')).toHaveLength(1);
    await waitFor(() => expect(posts).toBe(2), { timeout: 4000 });
    await screen.findByText('正在准备你的复盘');
  }, 8000);

  it('a wait belongs to the review that was refused: picking another model meanwhile frees the button, and only that review starts', async () => {
    const bodies: any[] = [];
    const offer = { trace: true, model_configured: true, heroes, models: ['deepseek-flash', 'kimi-k3.1-pro'], default_model: 'deepseek-flash', model_meta: { 'kimi-k3.1-pro': { label: 'Kimi K3.1 Pro', minutes: [13, 13] } } };
    mockFetch({
      '/review?': { status: 'none' },
      '/review': (_u: string, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return bodies.length === 1 ? { __status: 429, code: 'rate_limited', retryAfterSec: 2 } : { __status: 202, status: 'running', steps: [] }; },
      '/api/agent/9100904020': offer,
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/starts on its own/);
    fireEvent.click(screen.getByRole('radio', { name: /Kimi K3\.1 Pro/ }));
    // The other model's review was never refused: nothing counts down for it.
    const free = await screen.findByRole('button', { name: 'Review my game' }) as HTMLButtonElement;
    expect(free.disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    // The refused review's wait runs out while the reader is on another model: nothing is sent for either.
    await new Promise((r) => { setTimeout(r, 3200); });
    expect(bodies).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({ hero: 'beastmaster', lang: 'en', model: 'kimi-k3.1-pro' });
  }, 10000);

  it('a refused parse is picked up again when the reader comes back to it after its wait ran out elsewhere', async () => {
    let prepares = 0;
    mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      '/prepare': () => { if (++prepares > 20) throw new Error('prepare loop'); return prepares === 1 ? { __status: 429, code: 'rate_limited', retryAfterSec: 1 } : { __status: 202, status: 'running', stage: 'locating' }; },
      '/api/agent/9100904020': () => ({ trace: false, model_configured: true, can_parse: true, heroes: [], models: ['deepseek-flash', 'kimi-k3.1-pro'], default_model: 'deepseek-flash', model_meta: { 'kimi-k3.1-pro': { label: 'Kimi K3.1 Pro', minutes: [13, 13] } }, parse: prepares > 1 ? { status: 'running', stage: 'locating' } : { status: 'none' } }),
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/starts on its own/);
    // Away on another selection while the wait runs out: nothing is sent for the one left behind.
    fireEvent.click(screen.getByRole('radio', { name: /Kimi K3\.1 Pro/ }));
    await new Promise((r) => { setTimeout(r, 2200); });
    expect(prepares).toBe(1);
    // Back to it: the reader's go still stands, and the parse is asked for again.
    fireEvent.click(await screen.findByRole('radio', { name: /DeepSeek 4\.1 Flash/ }));
    await waitFor(() => expect(prepares).toBe(2), { timeout: 3000 });
  }, 10000);

  it('a refusal that arrives after the reader moved to another hero is that first hero\'s, not the new one\'s', async () => {
    let prepares = 0;
    let release: (v: unknown) => void = () => {};
    mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      '/prepare': () => { prepares += 1; return prepares === 1 ? new Promise((r) => { release = r; }) : { __status: 202, status: 'running', stage: 'locating' }; },
      '/api/agent/9100904020': () => ({ trace: false, model_configured: true, can_parse: true, heroes: [], parse: prepares > 1 ? { status: 'running', stage: 'locating' } : { status: 'none' } }),
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(prepares).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Change hero' }));
    fireEvent.click(await screen.findByRole('button', { name: /Axe/ }));
    await screen.findByRole('button', { name: 'Review my game' });
    release({ __status: 429, code: 'rate_limited', retryAfterSec: 2 });
    await new Promise((r) => { setTimeout(r, 300); });
    // Axe was never refused: no countdown, and the button works while the first hero's wait runs.
    expect(screen.queryByRole('alert')).toBeNull();
    expect((screen.getByRole('button', { name: 'Review my game' }) as HTMLButtonElement).disabled).toBe(false);
    // That wait running out sends nothing for Axe, who has no go.
    await new Promise((r) => { setTimeout(r, 2500); });
    expect(prepares).toBe(1);
  }, 10000);

  it('a go for a second hero while the first one\'s parse request is out shares its refusal, and its wait', async () => {
    let prepares = 0;
    let release: (v: unknown) => void = () => {};
    mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      '/prepare': () => { prepares += 1; return prepares === 1 ? new Promise((r) => { release = r; }) : { __status: 202, status: 'running', stage: 'locating' }; },
      '/api/agent/9100904020': () => ({ trace: false, model_configured: true, can_parse: true, heroes: [], parse: prepares > 1 ? { status: 'running', stage: 'locating' } : { status: 'none' } }),
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(prepares).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Change hero' }));
    fireEvent.click(await screen.findByRole('button', { name: /Axe/ }));
    // Axe's go joins the parse request already out: nothing new is sent.
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    expect(prepares).toBe(1);
    release({ __status: 429, code: 'rate_limited', retryAfterSec: 1 });
    // The refusal is Axe's too: it counts down, then asks again.
    expect((await screen.findByRole('alert')).textContent).toMatch(/starts on its own/);
    await waitFor(() => expect(prepares).toBe(2), { timeout: 4000 });
  }, 10000);

  it('each review keeps its own wait: a second refusal for another model does not cut the first one short', async () => {
    const bodies: any[] = [];
    const offer = { trace: true, model_configured: true, heroes, models: ['deepseek-flash', 'kimi-k3.1-pro'], default_model: 'deepseek-flash', model_meta: { 'kimi-k3.1-pro': { label: 'Kimi K3.1 Pro', minutes: [13, 13] } } };
    mockFetch({
      '/review?': { status: 'none' },
      '/review': (_u: string, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return { __status: 429, code: 'rate_limited', retryAfterSec: bodies.length === 1 ? 30 : 20 }; },
      '/api/agent/9100904020': offer,
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/in 0:(29|30)\.$/);
    fireEvent.click(screen.getByRole('radio', { name: /Kimi K3\.1 Pro/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/in 0:(19|20)\.$/);
    // Back to the first: still its own countdown, and nothing is sent before it ends.
    fireEvent.click(screen.getByRole('radio', { name: /DeepSeek 4\.1 Flash/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/in 0:(2[89]|30)\.$/);
    await new Promise((r) => { setTimeout(r, 1200); });
    expect(bodies).toHaveLength(2);
    expect((screen.getByRole('button', { name: 'Review my game' }) as HTMLButtonElement).disabled).toBe(true);
  }, 10000);

  it('a review start refused after the reader moved to another hero keeps its wait for when they come back', async () => {
    let posts = 0;
    let release: (v: unknown) => void = () => {};
    mockFetch({
      '/review?': { status: 'none' },
      '/review': () => { posts += 1; return posts === 1 ? new Promise((r) => { release = r; }) : { __status: 202, status: 'running', steps: [] }; },
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(posts).toBe(1));
    fireEvent.click(screen.getByRole('button', { name: 'Change hero' }));
    fireEvent.click(await screen.findByRole('button', { name: /Axe/ }));
    await screen.findByRole('button', { name: 'Review my game' });
    release({ __status: 429, code: 'rate_limited', retryAfterSec: 30 });
    await new Promise((r) => { setTimeout(r, 100); });
    expect(screen.queryByRole('alert')).toBeNull();
    // Back to Beastmaster: the refusal's wait is there, and nothing is sent before it ends.
    fireEvent.click(screen.getByRole('button', { name: 'Change hero' }));
    fireEvent.click(await screen.findByRole('button', { name: /Beastmaster/ }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/starts on its own in 0:(29|30)\.$/);
    await new Promise((r) => { setTimeout(r, 1200); });
    expect(posts).toBe(1);
  }, 10000);

  it('two quick clicks before the replay is parsed send one parse request', async () => {
    let release: (v: unknown) => void = () => {};
    const calls = mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      '/prepare': () => new Promise((r) => { release = r; }),
      '/api/agent/9100904020': { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    const button = await screen.findByRole('button', { name: 'Review my game' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(calls.filter((c) => c.url.includes('/prepare'))).toHaveLength(1);
    release({ __status: 429, code: 'rate_limited', retryAfterSec: 30 });
    expect((await screen.findByRole('alert')).textContent).toMatch(/It starts on its own in 0:(29|30)\.$/);
  });

  it('a refusal too long to wait out on the page is said once, and the button stays usable', async () => {
    mockFetch({ '/review?': { status: 'none' }, '/review': { __status: 503, code: 'busy', retryAfterSec: 3600 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    const button = await screen.findByRole('button', { name: 'Review my game' });
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toBe('The coach is at capacity. Try again later.');
    expect((screen.getByRole('button', { name: 'Review my game' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('the day\'s reviews used up: said so, never counted down, and the same review on the reader\'s own model is offered', async () => {
    mockFetch({ '/review?': { status: 'none' }, '/review': { __status: 503, code: 'daily_cap', retryAfterSec: 40, alternatives: [] }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    const alert = await screen.findByRole('alert');
    expect(alert.querySelector('strong')?.textContent).toBe("Today's free reviews are used up sitewide.");
    expect(alert.textContent).not.toContain('tomorrow');
    expect(Math.abs(Date.parse(alert.querySelector('time')!.dateTime)-Date.now()-40_000)).toBeLessThan(5_000);
    const note = document.querySelector('.om-callout') as HTMLElement;
    expect(within(note).getByRole('alert')).toBe(alert);
    expect(note.querySelector('details')?.open).toBe(false);
    fireEvent.click(within(note).getByText('Other ways to continue'));
    expect(note.querySelector('details')?.open).toBe(true);
    expect(note.textContent).toContain('Review my Dota 2 match 9100904020');
    expect(within(note).getByRole('link', { name: /Set up DSH/ }).getAttribute('href')).toBe('/developers#ways-dsh');
    // A short retryAfter is not counted down for a full day: the button stays usable.
    expect((screen.getByRole('button', { name: 'Review my game' }) as HTMLButtonElement).disabled).toBe(false);
    await waitFor(async () => expect((await events()).find((e) => e.event === 'review_refused')?.props).toEqual({ matchId: '9100904020', reason: 'daily_cap', waits: false }));
  });

  it('in DSH with no model set up: says what to do there, not that the coach is down, and points nowhere else', async () => {
    const restore = configureDota2AiRuntime({ surface: 'dsh' });
    try {
      mockFetch({ '/review?': { status: 'none' }, '/api/agent/9100904020': { trace: true, model_configured: false, heroes } });
      page('/r/9100904020?hero=beastmaster&lang=en');
      expect(await screen.findByRole('heading', { name: 'No model in DSH yet' })).toBeTruthy();
      expect(document.body.textContent).toContain('DEEPSEEK_API_KEY');
      expect(document.querySelector('.om-callout')).toBeNull();
    } finally { restore(); }
  });

  it('while this site writes a review: the page says the same review runs in DSH without the wait', async () => {
    mockFetch({ '/review?': { status: 'running', steps: [] }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    await waitFor(() => expect(document.querySelector('.om-callout.is-waiting')).not.toBeNull());
    const note = document.querySelector('.om-callout.is-waiting') as HTMLElement;
    expect(note.textContent).toContain('skip the wait');
    expect(within(note).getByRole('link', { name: /Set up DSH/ }).getAttribute('href')).toBe('/developers#ways-dsh');
    // The top un-dismissible banner was removed in favour of contextual callouts + open Home ecosystem.
    expect(document.querySelector('.om-banner')).toBeNull();
  });

  it('a busy refusal also offers the reader\'s own model', async () => {
    mockFetch({ '/review?': { status: 'none' }, '/review': { __status: 503, code: 'busy', retryAfterSec: 3600 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
    page('/r/9100904020?hero=beastmaster&lang=en');
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await screen.findByRole('alert');
    expect(document.querySelector('.om-callout')?.textContent).toContain("Don't want to wait?");
  });

  it('under the verdict: which patch the numbers are from and how that is known, or a warning when it is not known', async () => {
    const show = async (data_patch: any, lang: 'en' | 'zh') => {
      cleanup();
      ui.lang = lang;
      mockFetch({ 'ref=overview': overview, '/review?': { status: 'ready', review: { ...review, lang, ...(data_patch ? { data_patch } : {}) }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 }, '/api/agent/9100904020': { trace: true, model_configured: true, heroes } });
      page(`/r/9100904020?hero=beastmaster&lang=${lang}`);
      await screen.findByRole('heading', { level: 1 });
      return document.querySelector('.ag-patch');
    };
    expect((await show({ name: '7.41c', exact: true, known_from: 'match_id' }, 'zh'))!.textContent).toBe('本复盘中的价格、装备效果和技能冷却按 7.41c 版本（依据比赛 ID）');
    expect((await show({ name: '7.42', exact: true, known_from: 'match_data' }, 'en'))!.textContent).toBe('Prices, item effects and cooldowns in this review are those of patch 7.42 (from the match record)');
    const warn = (await show({ name: '7.42', exact: false, reason: 'older_than_7.40' }, 'zh'))!;
    expect(warn.textContent).toBe('这局的版本无法确定：价格、装备效果和技能冷却按当前 7.42 版本，可能与当时不同。');
    expect(warn.getAttribute('role')).toBe('note');
    // A game played after a hotfix of its release: the hotfix is named.
    expect((await show({ name: '7.41f', hotfix: '2026-10-07T00:40:47.000Z', exact: true, known_from: 'start_time' }, 'zh'))!.textContent).toBe('本复盘中的价格、装备效果和技能冷却按 7.41f 版本 2026-10-07 热修复后的数值（依据比赛开始时间）');
    expect((await show({ name: '7.41f', hotfix: '2026-10-07T00:40:47.000Z', exact: true, known_from: 'start_time' }, 'en'))!.textContent).toBe('Prices, item effects and cooldowns in this review are those of patch 7.41f after its hotfix of 2026-10-07 (from when the game was played)');
    // The release known, the hotfix not (it was rolling out): not "the patch could not be told".
    const hot = (await show({ name: '7.41f', exact: false, reason: 'started_while_the_2026-10-07T00:40_hotfix_was_rolling_out' }, 'zh'))!;
    expect(hot.textContent).toBe('本复盘中的价格、装备效果和技能冷却按 7.41f 版本；这局前后该版本正好有一次热修复，个别数值可能是热修复前或后的。');
    // A review stored before the patch was kept says nothing rather than guess.
    expect(await show(null, 'en')).toBeNull();
  });

  it('the whole-game attribution fold shows main_reason and why; a plan the reader picks is one question to the coach, without the moment pinned for another', async () => {
    const game_plan = { main_reason: 'team_play', why: 'The team did not turn fights into towers.', evidence: [{ refs: ['phase:beastmaster:3'], clock: '20:00', fact: 'The enemy took 3 towers.' }] };
    const calls = mockFetch({
      '/chat': () => sse([{ step: { tool: 'tempo_report', args: { hero: 'beastmaster' } } }, { text: 'Your play fit the plan.', unverified: [] }, { done: true }]),
      'ref=overview': overview,
      '/evidence?': cast,
      '/review?': { status: 'ready', review: { ...review, game_plan }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    const turnSec = (await screen.findByRole('heading', { level: 2, name: 'Where the game turned' })).closest('section')!;
    const section = turnSec.querySelector('details.ag-plan') as HTMLDetailsElement;
    const plan = within(section as HTMLElement);
    // Unified root-cause readout sits directly in #review-turn (not duplicated in the fold).
    expect(turnSec.querySelector('.pz-turn-why')!.textContent).toBe('Mostly the team, not youThe team did not turn fights into towers.');
    expect(section.querySelector('.ag-plan-why')).toBeNull();
    // Its evidence opens like a finding's inside the secondary disclosure.
    expect(plan.getByText('The enemy took 3 towers.')).toBeTruthy();
    expect(plan.getByText('20:00')).toBeTruthy();
    // Player-first order: improvements come first, followed by turning point and the 4-tab deep workbench.
    const improvements = screen.getByRole('heading', { level: 2, name: 'What to fix' });
    const deep = screen.getByRole('heading', { level: 2, name: 'Deep tactical workbench' });
    expect(improvements.compareDocumentPosition(turnSec) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(turnSec.compareDocumentPosition(deep) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.open).toBe(false);
    // Plan-intent quiz buttons are no longer rendered inside the attribution fold.
    expect(plan.queryByRole('button', { name: 'Lanes into towers' })).toBeNull();
    // Clicking Ask coach on an evidence row still pins the moment cleanly in ChatRail.
    fireEvent.click(screen.getAllByRole('button', { name: 'Ask coach' })[0]);
    expect(await screen.findByText('About')).toBeTruthy();
  });

  it('a review without game_plan evidence omits the empty attribution disclosure cleanly (no plan quiz)', async () => {
    mockFetch({
      'ref=overview': overview,
      '/review?': { status: 'ready', review: { ...review, lang: 'zh' }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    ui.lang = 'zh';
    page('/r/9100904020?hero=beastmaster&lang=zh');
    await screen.findByRole('heading', { level: 2, name: '问题与改法' });
    expect(document.querySelector('details.ag-plan')).toBeNull();
    expect(document.querySelector('.ag-intent')).toBeNull();
    expect(screen.queryByText(/这局你本来想怎么打/)).toBeNull();
  });

  it('a legacy map link opens the correct evidence tab even if the scoreboard tab comes first', async () => {
    const calls = mockFetch({
      '/review?': { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904020/scoreboard': board,
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en#review-map');
    await waitFor(() => expect(document.querySelector('.rd-notebook #review-map')).toBeTruthy());
    expect(document.querySelector('#review-team')).toBeNull();
    expect(calls.some(c => c.init?.method === 'POST')).toBe(false);
  });

  it('opens progress next to the title and returns to the same replay clock and speed without a write', async () => {
    vi.stubGlobal('scrollTo', vi.fn());
    const calls = mockFetch({
      '/review?': { status: 'none' },
      '/api/agent/9100904020/scoreboard': board,
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
      '/playback?': {
        status: 'ok', match_id: '9100904020', me: 'beastmaster', from: 0, to: 20, half: 8192, interval: 1,
        end: 'last_sample', events: [], gaps: [], names: { beastmaster: 'Beastmaster', axe: 'Axe' },
        heroes: heroes.map(h => ({ hero: h.hero, side: h.hero === 'beastmaster' ? 'me' : 'enemy',
          samples: Array(21).fill(null), abilities: null, items: null, controls: null })),
      },
    });
    page('/r/9100904020?hero=beastmaster&lang=en&t=8&frame=clock');
    const progress = await screen.findByRole('button', { name: 'Match stats and progress' });
    expect(progress.closest('.rd-chapter')).toBeTruthy();
    const speed = () => screen.getByLabelText('Playback speed') as HTMLSelectElement;
    fireEvent.change(speed(), { target: { value: '0.5' } });
    fireEvent.change(screen.getByRole('slider'), { target: { value: '10.4' } });
    fireEvent.click(progress);
    fireEvent.click(await screen.findByRole('button', { name: /Back to the review.*00:10.4/ }));
    expect((await screen.findByRole('slider') as HTMLInputElement).value).toBe('10.4');
    expect(speed().value).toBe('0.5');
    expect(calls.some(c => c.init?.method === 'POST')).toBe(false);
  });

  it('ready: the scoreboard (both line-ups, the reader marked) sits in #review-team after the findings, with tiles up front and the full table folded', async () => {
    mockFetch({
      'ref=overview': overview,
      '/review?': { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904020/scoreboard': board,
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    const lead = await screen.findByRole('heading', { level: 1, name: review.verdict });
    const findingHead = screen.getByRole('heading', { level: 3, name: review.findings[0].title });
    const scoreboard = await screen.findByRole('region', { name: 'Scoreboard' });
    expect(scoreboard.querySelectorAll('ul.pz-five > li.pz-pl')).toHaveLength(board.players.length);
    expect(scoreboard.querySelector('ul.pz-five > li.pz-pl.is-me')?.textContent).toContain('Beastmaster');
    expect(lead.compareDocumentPosition(scoreboard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(findingHead.compareDocumentPosition(scoreboard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scoreboard.closest('#review-team')).toBeTruthy();
    expect(scoreboard.closest('#review-deep')).toBeTruthy();
    const fold = scoreboard.querySelector('details.pz-board-full') as HTMLDetailsElement;
    expect(fold).toBeTruthy();
    expect(fold.open).toBe(false);
    expect(fold.querySelectorAll('li')).toHaveLength(board.players.length);
  });

  it('the strip marks the fight the record names as the turn — it does not work one out — and none when the record names none', async () => {
    const ready = { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 };
    const fights = [
      { ref: 'fight:11', from: 1826, to: 1848, clock: '30:26–30:48', my_team_deaths: 5, enemy_deaths: 3, my_team_gold_lead_before: -745, my_team_gold_lead_2min_after: -4298 },
      // A bigger fall, entered ahead: by the rule the page used to apply itself, this one would be marked.
      { ref: 'fight:12', from: 2000, to: 2010, clock: '33:20–33:30', my_team_deaths: 4, enemy_deaths: 0, my_team_gold_lead_before: 9000, my_team_gold_lead_2min_after: 1000 },
    ];
    // Each case is its own game: the page keeps a game's overview for the session.
    const show = async (id: string, turning_fight: unknown) => {
      cleanup();
      mockFetch({ 'ref=overview': { ...overview, record: { duration: { t: 2551 }, fights, ...(turning_fight === undefined ? {} : { turning_fight }) } }, '/review?': ready, [`/api/agent/${id}`]: { trace: true, model_configured: true, heroes } });
      page(`/r/${id}?hero=beastmaster&lang=en`);
      await waitFor(() => expect(document.querySelectorAll('.ag-strip-fight')).toHaveLength(2));
      return Array.from(document.querySelectorAll('.ag-strip-fight.is-turn text')).map((t) => t.textContent);
    };
    expect(await show('8000000101', { ref: 'fight:11', clock: '30:26–30:48' })).toEqual(['▲ 30:26 the turn']);
    // A game with gold and no fight that cost that much; a game with no gold to tell from; a game the player won (no field).
    expect(await show('8000000102', { none: true })).toEqual([]);
    expect(await show('8000000103', null)).toEqual([]);
    expect(await show('8000000104', undefined)).toEqual([]);
  });

  it('ready: the review, its evidence record on demand, and a question about that moment', async () => {
    const calls = mockFetch({
      '/chat': () => sse([{ step: { tool: 'ability_audit', args: {} } }, { text: 'She was stunned 3.4 s.\n\nKeep it for her.', unverified: [{ kind: 'time', text: '19:19' }] }, { done: true }]),
      'ref=overview': overview,
      '/evidence?': cast,
      '/review?': { status: 'ready', review, verification: { repaired: true, dropped: 1 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904020': { trace: true, model_configured: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    // The verdict leads the page; the first finding stands right up front under "What to fix".
    expect(await screen.findByRole('heading', { level: 1, name: review.verdict })).toBeTruthy();
    expect(screen.getByRole('heading', { level: 3, name: 'Roar on the wrong target' })).toBeTruthy();
    expect(screen.getByText('Three of ten went to Axe.').className).toBe('pz-claim');
    expect(screen.getByRole('heading', { level: 2, name: 'What to fix' }).closest('section')!.textContent).toContain('Keep it for her.');
    expect(screen.getByText(/1 removed for lack of evidence/)).toBeTruthy();
    // The turning fight is marked on the strip once the overview arrives: the one the record names, and no other —
    // the page does not work it out again (the next fight cost more gold, and is not the one the review was sent to).
    expect(await screen.findByText(/▲ 30:26 the turn/)).toBeTruthy();
    expect(document.querySelectorAll('.ag-strip-fight.is-turn')).toHaveLength(1);
    // The record behind the sentence is fetched only when asked for.
    expect(calls.some((c) => c.url.includes('ref=cast'))).toBe(false);
    fireEvent.click(screen.getAllByRole('button', { name: 'Data' })[0]);
    expect(await screen.findByText('spell immune')).toBeTruthy();
    expect(screen.getByText('stunned 3.4s')).toBeTruthy();
    expect(screen.getAllByText('Phantom Assassin').length).toBeGreaterThan(0);
    // Ask about that moment: the ref travels with the question, the reader sees their own words.
    fireEvent.click(within(document.querySelector('.pz-ev') as HTMLElement).getByRole('button', { name: 'Ask coach' }));
    const chat = screen.getByRole('complementary', { name: 'Ask the coach' });
    expect(within(chat).getByText('27:27')).toBeTruthy();
    fireEvent.change(within(chat).getByRole('textbox'), { target: { value: 'Was that right?' } });
    fireEvent.click(within(chat).getByRole('button', { name: 'Ask' }));
    expect(await within(chat).findByText('She was stunned 3.4 s.')).toBeTruthy();
    expect(within(chat).getByText('Checking every cast')).toBeTruthy();
    expect(within(chat).getByText(/Not found in the replay data.*19:19/)).toBeTruthy();
    expect(within(chat).getByText('Was that right?')).toBeTruthy();
    const sent = JSON.parse(String(calls.find((c) => c.url.includes('/chat'))!.init!.body));
    expect(sent).toEqual({ hero: 'beastmaster', lang: 'en', question: 'Was that right?\n(about cast:beastmaster:primal_roar:6)', history: [], coach: 'axe' });
  });

  it('never renders a GoalCard or mechanical KPI quota on a review, even for legacy stored reviews carrying goal or rule.check', async () => {
    const goal = { kind: 'hold_item', items: ['blink', 'black_king_bar'], hero_id: 38, label: { en: 'On Beastmaster: finish with Blink Dagger or Black King Bar', zh: '用兽王时：出一件闪烁匕首或黑皇杖' }, finding: 1 };
    const check = { kind: 'replay_habit', habit: 'low_health', max: 1, baseline: 3, label: { en: 'At most 1 deaths that began below half health', zh: 'x' } };
    mockFetch({
      '/api/agent/9100904020/scoreboard': { ...board, match: { id: 9100904020, patch: '7.42', start_time: 1795344198, duration: 2551 } },
      'ref=overview': overview,
      '/review?': { status: 'ready', review: { ...review, findings: [{ ...review.findings[0], rule: { when: 'Enemy carry holds BKB', do: 'hold Primal Roar', check } }], goal }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    expect(await screen.findByRole('heading', { level: 1, name: review.verdict })).toBeTruthy();
    expect(document.querySelector('.ag-goal')).toBeNull();
    expect(document.querySelector('.ag-rule')).toBeNull();
    expect(document.querySelector('.ag-rule-check')).toBeNull();
    expect(screen.queryByText('Enemy carry holds BKB')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Make this my next-game goal' })).toBeNull();
    expect(screen.queryByText(/At most 1 deaths/)).toBeNull();
  });

  it('renders clean canonical v149 review fields (verdict, highlights, findings, tempo_check) end-to-end on the match page', async () => {
    const coachRev = {
      ...review,
      highlights: [{ title: 'Clutch 27:27 Roar', detail: 'Stunned Phantom Assassin through BKB.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 stunned PA.' }] }],
    };
    mockFetch({
      '/api/agent/9100904020/scoreboard': { ...board, match: { id: 9100904020, patch: '7.42', start_time: 1795344198, duration: 2551 } },
      'ref=overview': overview,
      '/review?': { status: 'ready', review: coachRev, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=en');
    await waitFor(() => expect(document.querySelector('#review-summary .pz-card h3')?.textContent).toBe('Clutch 27:27 Roar'));
    expect(document.querySelector('#review-summary .pz-card h3 button.ag-clock-jump')?.textContent).toBe('27:27');
    expect(screen.getByText('Hold Primal Roar for Phantom Assassin.')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Phase Timeline' })).toBeNull();
    expect(document.querySelector('.ag-opening')).toBeNull();
    expect(document.querySelector('.ag-encouragement')).toBeNull();
    expect(document.querySelector('.ag-goal')).toBeNull();
    expect(document.querySelector('.ag-rule-check')).toBeNull();
  });

  it('an invalid match id never calls the server', async () => {
    const calls = mockFetch({});
    page('/r/not-a-match?lang=en');
    expect(await screen.findByRole('heading', { name: 'That is not a match ID.' })).toBeTruthy();
    await waitFor(() => expect(calls).toHaveLength(0));
  });

  it('switching en → zh → ru → es on a ready multilingual review switches instantly without re-fetching or regenerating', async () => {
    const zhReview = { ...review, lang: 'zh', verdict: '原始咆哮没有留给幻影刺客。' };
    const ruReview = { ...review, lang: 'ru', verdict: 'Primal Roar не приберегли для Phantom Assassin.' };
    const esReview = { ...review, lang: 'es', verdict: 'No guardaste Primal Roar para Phantom Assassin.' };
    const calls = mockFetch({
      'ref=overview': overview,
      '/api/agent/9100904020/scoreboard': board,
      '/review?': { status: 'ready', review, reviews: { en: review, zh: zhReview, ru: ruReview, es: esReview }, verification: { repaired: false, dropped: 0 }, model: 'test-model', tool_calls: 2 },
      '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
    });
    let switchLang!: (l: 'en' | 'zh' | 'ru' | 'es') => void;
    const Harness: React.FC = () => {
      const [l, setL] = React.useState<'en' | 'zh' | 'ru' | 'es'>('en');
      ui.lang = l;
      switchLang = setL;
      return (
        <div>
          <button type="button" onClick={() => setL('zh')}>to-zh</button>
          <button type="button" onClick={() => setL('ru')}>to-ru</button>
          <button type="button" onClick={() => setL('es')}>to-es</button>
          <MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=en']}>
            <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /><Route path="/" element={<p>home</p>} /></Routes>
          </MemoryRouter>
        </div>
      );
    };
    render(<Harness />);
    expect(switchLang).toBeTypeOf('function');
    expect(await screen.findByText(review.verdict)).toBeTruthy();
    expect(calls.filter((c) => c.url.includes('/review?'))).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'to-zh' }));
    expect(await screen.findByText(zhReview.verdict)).toBeTruthy();
    expect(calls.filter((c) => c.url.includes('/review?'))).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'to-ru' }));
    expect(await screen.findByText(ruReview.verdict)).toBeTruthy();
    expect(calls.filter((c) => c.url.includes('/review?'))).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'to-es' }));
    expect(await screen.findByText(esReview.verdict)).toBeTruthy();
    expect(calls.filter((c) => c.url.includes('/review?'))).toHaveLength(1);
    expect(calls.some((c) => c.url.includes('/review') && c.init?.method === 'POST')).toBe(false);
  });

  it('stale-version cached review shows version notice, hides finding feedback, regenerates on click, and keeps cached view if refused (#486)', async () => {
    let refreshed = false;
    let refuseOnce = true;
    const calls = mockFetch({
      'ref=overview': overview,
      '/api/agent/9100904020/scoreboard': board,
      '/review?': () => (refreshed
        ? { status: 'ready', review: { ...review, verdict: 'Fresh v77 verdict.' }, verification: { repaired: false, dropped: 0 }, model: 'deepseek-flash', tool_calls: 2, prompt_version: 77 }
        : { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'deepseek-flash', tool_calls: 2, prompt_version: 75, latest_prompt_version: 77, stale_version: true, cached: true }),
      '/review': (_u: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return null;
        if (refuseOnce) {
          refuseOnce = false;
          return { __status: 503, code: 'daily_cap', retryAfterSec: 3600 };
        }
        refreshed = true;
        return { status: 'running', steps: [] };
      },
      '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
    });

    page('/r/9100904020?hero=beastmaster&lang=en');
    // Shows cached older version badge, notice, and regenerate button; does not render finding feedback (which would 404 stale).
    expect(await screen.findByText('Cached · v75')).toBeTruthy();
    expect(screen.getByText(/coach v75 \(latest is v77\)/)).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Was this right?' })).toBeNull();
    // Web cloud cache boundary note is shown.
    expect(document.querySelector('.ag-cache-boundary')?.textContent).toContain('Web cloud cache');
    expect(document.querySelector('.ag-cache-boundary')?.textContent).toContain('DSH desktop reviews stay local and private');

    // First click hits daily cap: stays on cached review and shows refusal notice inside banner.
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate (v77)' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(review.verdict)).toBeTruthy();
    const firstPost = calls.find((c) => c.url.endsWith('/review') && c.init?.method === 'POST')!;
    expect(JSON.parse(String(firstPost.init!.body))).toEqual({ hero: 'beastmaster', lang: 'en', refresh: true });

    // Second click succeeds: transitions to working, then renders fresh v77 without stale banner.
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate (v77)' }));
    expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
    expect(await screen.findByText('Fresh v77 verdict.', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByText('Cached · v75')).toBeNull();
    expect(screen.getByRole('group', { name: 'Was this right?' })).toBeTruthy();
  });

  it('keeps the cached review visible and shows an inline error when Regenerate returns unavailable or failed (#486)', async () => {
    let posts = 0;
    mockFetch({
      'ref=overview': overview,
      '/api/agent/8000000486/scoreboard': board,
      '/review?': { status: 'ready', review: { ...review, match_id: 8000000486 }, verification: { repaired: false, dropped: 0 }, model: 'deepseek-flash', tool_calls: 2, prompt_version: 75, latest_prompt_version: 78, stale_version: true, cached: true },
      '/review': (_u: string, init?: RequestInit) => {
        if (init?.method !== 'POST') return null;
        posts += 1;
        if (posts === 1) return { __status: 503, status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 240 };
        return { status: 'failed', reason: 'timeout' };
      },
      '/api/agent/8000000486': { trace: true, model_configured: true, can_parse: true, heroes },
    });

    page('/r/8000000486?hero=beastmaster&lang=en');
    expect(await screen.findByText('Cached · v75')).toBeTruthy();
    expect(screen.getByText(review.verdict)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Regenerate (v78)' }));
    const alert = await screen.findByRole('alert');
    expect(alert.querySelector('strong')?.textContent).toBe("The site's model has insufficient credit.");
    expect(Math.abs(Date.parse(alert.querySelector('time')!.dateTime)-Date.now()-240_000)).toBeLessThan(5_000);
    fireEvent.click(screen.getByText('Other ways to continue'));
    expect(document.querySelector<HTMLDetailsElement>('.om-switch')?.open).toBe(true);
    // Saved review remains readable instead of being replaced by the unavailable screen.
    expect(screen.getByText(review.verdict)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Cannot generate a review right now' })).toBeNull();
    expect(document.querySelector('.om-callout')?.textContent).toContain('DeepSeek Harness');
    expect(posts).toBe(1);
    expect(window.sessionStorage.getItem('dota2ai.review-intent.8000000486.beastmaster')).toBeNull();
    // Reader can retry again once the request settles; an immediate failed response also preserves the cached view.
    const regen = screen.getByRole('button', { name: 'Regenerate (v78)' }) as HTMLButtonElement;
    expect(regen.disabled).toBe(false);
    fireEvent.click(regen);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Updating to the latest coach version did not finish'));
    expect(screen.getByText(review.verdict)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'The review did not come out' })).toBeNull();
    expect(posts).toBe(2);
    await waitFor(async () => expect((await events()).filter((e: any) => e.event === 'review_failed')).toHaveLength(2));
    expect((await events()).filter((e: any) => e.event === 'review_failed').map((e: any) => e.props)).toEqual([
      { matchId: '8000000486', hero: 'beastmaster', lang: 'en', stage: 'review', reason: 'model_out_of_credit', final: false },
      { matchId: '8000000486', hero: 'beastmaster', lang: 'en', stage: 'review', reason: 'timeout', final: false },
    ]);
  });

  it('shows bilingual DSH local private cache vs Web cloud cache boundary notes on start and ready views (#486)', async () => {
    const dispose = configureDota2AiRuntime({ surface: 'dsh' });
    try {
      ui.lang = 'zh';
      mockFetch({
        'ref=overview': overview,
        '/api/agent/9100904020/scoreboard': board,
        '/review?': { status: 'none' },
        '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
      });
      page('/r/9100904020?hero=beastmaster&lang=zh');
      expect(await screen.findByRole('button', { name: '开始复盘' })).toBeTruthy();
      expect(document.querySelector('.ag-cache-boundary')?.textContent).toContain('$DSH_HOME/dota2ai');
      expect(document.querySelector('.ag-cache-boundary')?.textContent).toContain('网页端云端缓存互相独立');
      cleanup();

      mockFetch({
        'ref=overview': overview,
        '/api/agent/9100904020/scoreboard': board,
        '/review?': { status: 'ready', review: { ...review, lang: 'zh' }, verification: { repaired: false, dropped: 0 }, model: 'dsh', tool_calls: 2, prompt_version: 75, latest_prompt_version: 78, stale_version: true, cached: true, refresh_failed: { reason: 'timeout' } },
        '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
      });
      page('/r/9100904020?hero=beastmaster&lang=zh');
      expect(await screen.findByText('已命中旧版缓存 · v75')).toBeTruthy();
      expect(screen.getByRole('button', { name: '用最新版重跑（v78）' })).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toContain('按最新版重新生成未完成');
      expect(document.querySelector('.ag-cache-boundary')?.textContent).toContain('DSH 本地私有缓存');
      expect(document.querySelector('.ag-cache-boundary')?.textContent).toContain('不会自动发布到公共网页');
    } finally {
      dispose();
    }
  });

  it('never hangs on "Fetch the replay" when prepare answers unavailable or when the server stays on parse: none (#487)', async () => {
    const was = { ...PARSE_STALL_RECOVERY };
    PARSE_STALL_RECOVERY.pollMs = 30;
    PARSE_STALL_RECOVERY.maxPolls = 2;
    try {
      // Case 1: POST /prepare returns 503 { status: 'unavailable' } — leaves the wait screen cleanly.
      mockFetch({
        '/api/agent/9100904020/scoreboard': board,
        '/prepare': { __status: 503, status: 'unavailable' },
        '/api/agent/9100904020': { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } },
      });
      page('/r/9100904020?hero=beastmaster&lang=en');
      fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
      expect(await screen.findByRole('heading', { name: 'Replay reviews are not switched on here' })).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'Working on your review' })).toBeNull();
      cleanup(); window.sessionStorage.clear();

      // Case 2: POST /prepare finishes running, but subsequent polls report parse: none (e.g. lost marker):
      // after bounded recovery polls, hands control back to the reader with a clear message and button.
      let availCalls = 0;
      mockFetch({
        '/api/agent/9100904020/scoreboard': board,
        '/prepare': { status: 'running', stage: 'locating' },
        '/api/agent/9100904020': () => { availCalls += 1; return { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } }; },
      });
      page('/r/9100904020?hero=beastmaster&lang=en');
      fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
      expect(await screen.findByRole('heading', { name: 'Review this game' }, { timeout: 5000 })).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toContain('Fetching or reading the replay failed');
      expect(screen.getByRole('button', { name: 'Review my game' })).toBeTruthy();
      expect(availCalls).toBeGreaterThanOrEqual(3);
      cleanup(); window.sessionStorage.clear();

      // Case 3: A stale GET /api/agent/:id that started before POST /prepare answered cannot overwrite running back to failed/none.
      const wasNotReady = { ...REPLAY_NOT_READY };
      REPLAY_NOT_READY.askEveryMs = 15;
      try {
        window.sessionStorage.setItem('dota2ai.review-intent.9100904020.beastmaster', '1');
        let releaseStale!: () => void;
        let getCount = 0;
        mockFetch({
          '/api/agent/9100904020/scoreboard': board,
          '/prepare': { status: 'running', stage: 'downloading' },
          '/api/agent/9100904020': () => {
            getCount += 1;
            if (getCount === 1) return { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'failed', reason: 'no_replay_url', final: false } };
            if (getCount === 2) return new Promise((r) => { releaseStale = () => r({ trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'failed', reason: 'no_replay_url', final: false } }); });
            return { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'running', stage: 'extracting' } };
          },
        });
        page('/r/9100904020?hero=beastmaster&lang=en');
        expect(await screen.findByRole('heading', { name: 'The replay is not ready yet' })).toBeTruthy();
        await waitFor(() => expect(getCount).toBe(2));
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
        await waitFor(() => expect(getCount).toBeGreaterThanOrEqual(3));
        // Now the stale GET #2 resolves late with the old failed state: it must be dropped.
        releaseStale();
        await new Promise((r) => setTimeout(r, 80));
        expect(screen.getByRole('heading', { name: 'Working on your review' })).toBeTruthy();
      } finally {
        Object.assign(REPLAY_NOT_READY, wasNotReady);
      }
    } finally {
      Object.assign(PARSE_STALL_RECOVERY, was);
    }
  });

  describe('Party Match Recap (#558) state resilience', () => {
    it('resets busy state when switching audit side/tone while a POST is in flight', async () => {
      let releaseFirstPost!: (v: any) => void;
      let postCalls = 0;
      const avail = {
        trace: true,
        model_configured: true,
        can_parse: true,
        heroes: [
          { hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' },
          { hero: 'beastmaster', team: 'dire', hero_id: 38, en: 'Beastmaster', zh: '兽王' },
        ],
      };
      mockFetch({
        '/api/agent/9100904020/scoreboard': board,
        '/api/agent/9100904020/team-audit': (_url: string, init?: RequestInit) => {
          if (init?.method === 'POST') {
            postCalls += 1;
            if (postCalls === 1) {
              return new Promise((r) => { releaseFirstPost = r; });
            }
            return {
              status: 'ready',
              cached: false,
              audit: {
                schema: 'dota2.ai/team-audit@1',
                prompt_version: 2,
                match_id: 9100904020,
                side: 'radiant',
                won: true,
                duration_sec: 2500,
                duration_clock: '41:40',
                lang: 'en',
                tone: 'spicy',
                headline: 'Radiant recap finished after switch.',
                phases: [],
                reversal_arcs: [],
                blind_spots: [],
                heroes: [],
                display_names: {},
                ref_heroes: {},
              },
            };
          }
          return { status: 'none', side: 'dire', won: false, tone: 'spicy', lang: 'en' };
        },
        '/api/agent/9100904020': avail,
      });

      page('/r/9100904020?mode=team&side=dire&lang=en');
      const runBtn = await screen.findByRole('button', { name: 'Run 3-Phase Party Recap' });
      fireEvent.click(runBtn);
      expect(await screen.findByText(/Reviewing all 5 heroes/)).toBeTruthy();

      // Switch side while first POST is still pending -> busy MUST reset so new selection shows CTA and can run!
      fireEvent.click(screen.getByRole('radio', { name: /Radiant/ }));
      const secondRunBtn = await screen.findByRole('button', { name: 'Run 3-Phase Party Recap' });
      fireEvent.click(secondRunBtn);
      expect(await screen.findByText('Radiant recap finished after switch.')).toBeTruthy();
      expect(postCalls).toBe(2);
      releaseFirstPost({ status: 'failed' });
    });

    it.each([true,false])('keeps the party request on the model chosen before parsing (changed %s)',async(changed)=>{
      let ready=false;
      let release!:()=>void;
      const pending=new Promise<void>(resolve=>{release=resolve;});
      const seen:boolean[]=[];
      const calls=mockFetch({
        '/team-audit':(_u:string,init?:RequestInit)=>{
          if(init?.method==='POST'){
            seen.push(Boolean(new Headers(init.headers).get(BYOK_HEADER)));
            return {__status:503,status:'unavailable',reason:'model_out_of_credit',retry_in_sec:240};
          }
          return {status:'none',side:'dire',won:false,tone:'spicy',lang:'en'};
        },
        '/scoreboard':board,
        '/prepare':async()=>{await pending; ready=true; return {status:'ready'};},
        '/api/agent/9100904020':()=>({trace:ready,model_configured:true,byok_supported:true,can_parse:true,
          heroes:ready?heroes:[],parse:{status:ready?'ready':'none'}}),
      });
      page('/r/9100904020?mode=team&side=dire&lang=en');
      fireEvent.click(await screen.findByRole('button',{name:'Parse Replay & Start Party Recap'}));
      await waitFor(()=>expect(calls.some(c=>c.url.includes('/prepare'))).toBe(true));
      if(changed) act(()=>{setByokKey(['sk','local','0'.repeat(16),'7890'].join('-'),true);});
      await act(async()=>{release();});
      if(changed){
        const run=await screen.findByRole('button',{name:'Run 3-Phase Party Recap'});
        expect(seen).toEqual([]);
        fireEvent.click(run);
      }
      const warning=await screen.findByRole('alert');
      expect(warning.querySelector('time')).toBeTruthy();
      expect(seen).toEqual([changed]);
    });

    it('clears teamPendingParse and exposes refusal notice when replay preparation is refused', async () => {
      const noTraceAvail = { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } };
      mockFetch({
        '/api/agent/9100904020/scoreboard': board,
        '/prepare': () => new Response(JSON.stringify({ code: 'rate_limited', retryAfterSec: 45 }), { status: 429, headers: { 'Content-Type': 'application/json' } }),
        '/api/agent/9100904020': noTraceAvail,
      });

      page('/r/9100904020?mode=team&side=dire&lang=en');
      const parseBtn = await screen.findByRole('button', { name: 'Parse Replay & Start Party Recap' });
      fireEvent.click(parseBtn);

      // Must NOT stay trapped on ReviewWaitingView; must show the refusal alert and keep the parse button disabled while waiting.
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'Working on your review' })).toBeNull();
      expect((screen.getByRole('button', { name: 'Parse Replay & Start Party Recap' }) as HTMLButtonElement).disabled).toBe(true);
    });
  });

  it('shows a prominent floating Ask Coach FAB whenever the coach panel is collapsed and focuses chat when clicked', async () => {
    ui.lang = 'zh';
    mockFetch({
      '/api/agent/9100904020/scoreboard': board,
      'ref=overview': overview,
      '/review?': { status: 'ready', review, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 9 },
      '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
    });
    page('/r/9100904020?hero=beastmaster&lang=zh');
    expect(await screen.findByRole('heading', { level: 1, name: review.verdict })).toBeTruthy();

    // Open by default on desktop -> no floating FAB needed yet.
    expect(screen.queryByRole('button', { name: '问教练 · 追问本局' })).toBeNull();

    // Collapsing the coach rail reveals the floating FAB.
    fireEvent.click(screen.getByTitle('收起教练栏'));
    const fab = screen.getByRole('button', { name: '问教练 · 追问本局' });
    expect(fab.getAttribute('aria-controls')).toBe('coach-rail');

    // Clicking the FAB re-opens the coach rail and focuses the composer.
    fireEvent.click(fab);
    expect(screen.queryByRole('button', { name: '问教练 · 追问本局' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '问教练' }));
  });

  describe('scoreboard error differentiation and retry (#593)', () => {
    afterEach(() => {
      configureDota2AiRuntime(null);
    });

    const emptyAvail = { trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } };

    it('distinguishes 502/network, 429, 422, and 404 errors and recovers on Retry click', async () => {
      let attempt = 0;
      mockFetch({
        '/api/agent/8000000101/scoreboard': () => {
          attempt += 1;
          if (attempt === 1) return new Response(JSON.stringify({ code: 'UPSTREAM', error: 'Could not reach dota2.ai' }), { status: 502, headers: { 'content-type': 'application/json' } });
          return board;
        },
        '/api/agent/8000000101': emptyAvail,
      });
      page('/r/8000000101?lang=en');
      expect(await screen.findByRole('heading', { name: 'Could not reach the match service' })).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'This match could not be opened' })).toBeNull();
      // Clicking Retry re-fetches and recovers to the hero picker.
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(await screen.findByRole('button', { name: /Beastmaster/ })).toBeTruthy();
      expect(attempt).toBe(2);
      cleanup();

      // 429 rate limit shows rate-limit guidance, not 404.
      mockFetch({
        '/api/agent/8000000102/scoreboard': () => new Response(JSON.stringify({ code: 'RATE_LIMITED', retryAfterSec: 30 }), { status: 429, headers: { 'content-type': 'application/json' } }),
        '/api/agent/8000000102': emptyAvail,
      });
      page('/r/8000000102?lang=en');
      expect(await screen.findByRole('heading', { name: 'Too many requests right now' })).toBeTruthy();
      cleanup();

      // 422 insufficient data shows player breakdown warning, not 404.
      mockFetch({
        '/api/agent/8000000103/scoreboard': () => new Response(JSON.stringify({ code: 'insufficient', error: 'No player data' }), { status: 422, headers: { 'content-type': 'application/json' } }),
        '/api/agent/8000000103': emptyAvail,
      });
      page('/r/8000000103?lang=en');
      expect(await screen.findByRole('heading', { name: 'Match data is not ready yet' })).toBeTruthy();
      cleanup();

      // Genuine 404 still shows not-found message.
      mockFetch({
        '/api/agent/8000000104/scoreboard': () => new Response(JSON.stringify({ code: 'NOT_FOUND', error: 'Match not found' }), { status: 404, headers: { 'content-type': 'application/json' } }),
        '/api/agent/8000000104': emptyAvail,
      });
      page('/r/8000000104?lang=en');
      expect(await screen.findByRole('heading', { name: 'This match could not be opened' })).toBeTruthy();
    });

    it('shows DSH-specific proxy and apiBase guidance in Chinese when running inside DSH', async () => {
      ui.lang = 'zh';
      configureDota2AiRuntime({
        surface: 'dsh',
        apiFetch: async (url) => {
          if (url.includes('/scoreboard')) {
            return new Response(
              JSON.stringify({ code: 'UPSTREAM', reason: 'network_unreachable', error: 'Could not reach https://dota2.ai' }),
              { status: 502, headers: { 'content-type': 'application/json' } },
            );
          }
          return new Response(JSON.stringify(emptyAvail), { status: 200, headers: { 'content-type': 'application/json' } });
        },
      });
      page('/r/8000000105?lang=zh');
      expect(await screen.findByRole('heading', { name: '暂时连不上比赛数据服务' })).toBeTruthy();
      expect(screen.getByText(/HTTPS_PROXY/)).toBeTruthy();
      expect(screen.getByText(/apiBase/)).toBeTruthy();
      expect(screen.getByRole('button', { name: '再试一次' })).toBeTruthy();
    });

    it('never sends client active_focus or focus_key on review, reload, or feedback', async () => {
      ui.lang = 'en';
      const reviewUrls: string[] = [];
      const feedbackBodies: any[] = [];
      const canonicalReview = {
        status: 'ready',
        prompt_version: 132,
        review: {
          schema: 'dota2.ai/deep-review@2',
          match_id: 9100904020,
          hero: 'beastmaster',
          lang: 'en',
          verdict: 'Canonical verdict without client focus key.',
          highlights: [],
          findings: [{ title: 'Canonical finding', claim: 'Claim body.', evidence: [], fix: 'Hold roar.' }],
          chapters: [],
          blind_spots: ['No fog of war.'],
        },
      };
      let started = false;
      mockFetch({
        '/api/agent/9100904020/scoreboard': { match_id: 9100904020, players: [] },
        '/api/agent/9100904020/evidence': { status: 'ok', ref: 'overview', kind: 'overview', record: { fights: [], duration: { t: 2500 } }, names: {} },
        '/api/agent/9100904020/review': (url: string, init?: RequestInit) => {
          if (init?.method === 'POST') {
            started = true;
            return canonicalReview;
          }
          reviewUrls.push(url);
          if (started) return canonicalReview;
          return { status: 'none' };
        },
        '/api/agent/9100904020/feedback': (_url: string, init?: RequestInit) => {
          feedbackBodies.push(JSON.parse(String(init?.body ?? '{}')));
          return { status: 'ok' };
        },
        '/api/agent/9100904020': {
          trace: true,
          model_configured: true,
          can_parse: true,
          heroes: [{ hero: 'beastmaster', team: 'dire', hero_id: 38, en: 'Beastmaster', zh: '兽王' }],
        },
      });

      page('/r/9100904020?hero=beastmaster&lang=en');
      fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
      expect(await screen.findByRole('heading', { name: 'Canonical verdict without client focus key.' })).toBeTruthy();

      // Reload recovers canonical review without any focus_key query param.
      cleanup();
      reviewUrls.length = 0;
      page('/r/9100904020?hero=beastmaster&lang=en');
      expect(await screen.findByRole('heading', { name: 'Canonical verdict without client focus key.' })).toBeTruthy();
      expect(reviewUrls.every((u) => !u.includes('focus_key='))).toBe(true);

      // Rating a finding omits focus_key.
      fireEvent.click(screen.getByRole('button', { name: 'Right' }));
      await waitFor(() => expect(feedbackBodies.length).toBeGreaterThan(0));
      expect(feedbackBodies[0].focus_key).toBeUndefined();
    });

    it('blocks PVE / Bot / Event matches with a scoreboard-only view and zero prepare/review/team-audit calls', async () => {
      ui.lang = 'zh';
      const pveBoard = {
        match: {
          id: 9200004444,
          duration: 1500,
          radiant_win: true,
          score: [40, 12],
          patch: '7.42',
          game_mode: 22,
          lobby_type: 4,
          mode: { en: 'All Pick', zh: '全英雄选择' },
          ranked: false,
          turbo: false,
          match_type: 'pve',
          match_type_subtype: 'coop_bots',
          match_type_label: { en: 'Co-op vs Bots', zh: '合作人机', ru: 'Кооп с ботами', es: 'Cooperativo contra bots' },
          is_pve: true,
          review_supported: false,
          standard_benchmarks_apply: false,
        },
        players: [
          { slot: 0, radiant: true, kda: [12, 1, 10], hero: { id: 2, en: 'Axe', zh: '斧王', slug: 'axe', img: null } },
          { slot: 1, radiant: false, kda: [2, 11, 3], hero: { id: 38, en: 'Beastmaster', zh: '兽王', slug: 'beastmaster', img: null } },
        ],
      };
      const calls = mockFetch({
        '/api/agent/9200004444/scoreboard': pveBoard,
        '/api/agent/9200004444': {
          trace: false,
          model_configured: true,
          can_parse: false,
          heroes: [],
          review_supported: false,
          unsupported_reason: 'pve_not_supported',
          match_type: 'pve',
          match_type_subtype: 'coop_bots',
          match_type_label: pveBoard.match.match_type_label,
        },
      });

      // Even with ?hero=axe or ?mode=team in the URL, PVE never opens the hero picker or team audit.
      page('/r/9200004444?hero=axe&lang=zh');
      expect(await screen.findByRole('heading', { level: 1, name: /合作人机 · 对局记录/ })).toBeTruthy();
      expect(screen.getByText('这个模式只有战报，看不到当时的站位和技能时机。')).toBeTruthy();
      expect(screen.queryByRole('combobox', { name: '按英雄查看' })).toBeNull();
      expect(screen.getAllByText(/合作人机/).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByRole('region', { name: '记分板' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: /开始复盘/ })).toBeNull();
      expect(screen.queryByRole('tab', { name: /开黑复盘局/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /开黑复盘局/ })).toBeNull();
      expect(calls.some((c) => c.init?.method === 'POST')).toBe(false);
      expect(calls.some((c) => c.url.includes('/review') || c.url.includes('/prepare') || c.url.includes('/team-audit'))).toBe(false);
    });

    it('renders non-retryable internal_error failure copy without a Try again button', async () => {
      ui.lang = 'zh';
      mockFetch({
        '/api/agent/9100904020/scoreboard': board,
        '/review?': { status: 'failed', reason: 'internal_error' },
        '/api/agent/9100904020': { trace: true, model_configured: true, can_parse: true, heroes },
      });
      page('/r/9100904020?hero=beastmaster&lang=zh');
      expect(await screen.findByRole('heading', { name: '复盘因内部错误中断' })).toBeTruthy();
      expect(screen.getByText(/重试通常无效/)).toBeTruthy();
      expect(screen.queryByRole('button', { name: '再试一次' })).toBeNull();
    });
  });
});

describe('helpers', () => {
  it('the wait is four steps, and the live one follows the work', () => {
    const noTrace = (stage: string | null) => ({ trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'running' as const, stage } });
    const withTrace = { trace: true, model_configured: true, can_parse: true, heroes: [] };
    const steps = (n: number) => ({ status: 'running' as const, steps: Array.from({ length: n }, () => ({ tool: 'x', args: {} })) });
    expect([journeyStep(noTrace('locating'), null), journeyStep(noTrace('downloading'), null), journeyStep(noTrace('extracting'), null), journeyStep(noTrace('storing'), null)]).toEqual([0, 0, 1, 1]);
    expect([journeyStep(withTrace, { status: 'none' }), journeyStep(withTrace, steps(2)), journeyStep(withTrace, steps(6))]).toEqual([2, 2, 3]);
  });
  it('names the agent\'s steps for the reader', () => {
    expect(stepLabel({ tool: 'fight_timeline', args: { from: 1805, to: 1860 } }, 'zh')).toBe('回放团战 30:05–31:00');
    expect(stepLabel({ tool: 'death_context', args: { hero: 'x', index: 9 } }, 'en')).toBe('Looking at a death #9');
    expect(stepLabel({ tool: 'new_tool', args: {} }, 'en')).toBe('new_tool');
  });
});
