// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_MATCH, MOCK_REVIEW } from '../../scripts/mock-agent.mjs';
import { Dota2AiPanel, type PanelResume } from '../../packages/dsh/src/client/Dota2AiPanel';
import { en } from '../../packages/dsh/src/client/locales';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { bindAccount } from '../user/userStore';
import { leaveIntent } from '../coach/reviewIntent';

const match = '/api/agent/' + AGENT_MATCH;
const route = '/r/' + AGENT_MATCH + '?hero=beastmaster&lang=en';
const heroes = [
  { hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' },
  { hero: 'beastmaster', team: 'dire', hero_id: 38, en: 'Beastmaster', zh: '兽王' },
];
const running = { status: 'running', steps: [{ tool: 'match_overview', args: {} }] };
const ready = {
  status: 'ready', verification: { repaired: false, dropped: 0 }, model: 'deepseek-flash', tool_calls: 1,
  review: { schema: 'dota2.ai/deep-review@1', match_id: AGENT_MATCH, hero: 'beastmaster', lang: 'en', ...MOCK_REVIEW.en },
};
const json = (data: unknown) => Response.json(data);

function host(path = '') {
  const resume: PanelResume = {};
  const nav: { path: string; revision: number; reviewTicket?: number } = { path, revision: 0 };
  const job = {
    status: 'running',
    trace: true,
    start: async () => json(running),
    chat: async (_init?: RequestInit) => new Response('data: {"text":"Completed answer."}\n\ndata: {"done":true}\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    }),
    models: ['deepseek-flash', 'deepseek-pro'],
    reads: [] as URL[],
    recording: [] as string[],
    posts: [] as string[],
  };
  const apiFetch = async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'https://local.test');
    // Automatic Steam recording discovery uses a local, read-only POST.
    if (url.pathname === match + '/recording') {
      job.recording.push(JSON.parse(String(init?.body)).op);
      return json({ state: 'unavailable' });
    }
    if (init?.method === 'POST') job.posts.push(url.pathname);
    if (url.pathname === match + '/chat') return job.chat(init);
    if (url.pathname === match + '/prepare') return json({ status: 'running', stage: 'extracting' });
    if (url.pathname === match) return json({
      trace: job.trace, can_parse: true, model_configured: true,
      parse: job.trace ? undefined : job.posts.includes(match + '/prepare') ? { status: 'running', stage: 'extracting' } : { status: 'none' },
      heroes: job.trace ? heroes : [], models: job.models, default_model: job.models[0],
    });
    if (url.pathname === match + '/scoreboard') return json({
      match: { patch: '7.42' },
      players: heroes.map((h, slot) => ({ slot, radiant: !slot, kda: [4, 12, 14], hero: { ...h, id: h.hero_id, slug: h.hero } })),
    });
    if (url.pathname === match + '/review') {
      if (init?.method === 'POST') return job.start();
      job.reads.push(url);
      return json(job.status === 'ready' ? ready : job.status === 'running' ? running : { status: 'none' });
    }
    return new Response('{"code":"not_found"}', { status: 404 });
  };
  const dispose = configureDota2AiRuntime({ surface: 'dsh', apiFetch });
  const panel = () => render(<Dota2AiPanel resume={resume} t={k => en[k]} useNav={select => select(nav)} />);
  return { panel, job, nav, dispose };
}

let dsh: ReturnType<typeof host>;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
});
afterEach(() => {
  cleanup();
  dsh.dispose();
  expect(dsh.job.recording.every(operation => operation === 'find')).toBe(true);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const waiting = () => screen.findByRole('heading', { name: 'Working on your review' }, { timeout: 5000 });
const result = () => waitFor(() => expect(document.body.textContent).toContain(MOCK_REVIEW.en.findings[0].title), { timeout: 5000 });
const editor = async () => within(await screen.findByRole('complementary', { name: 'Ask the coach' })).getByRole('textbox') as HTMLTextAreaElement;

describe('DSH detaches its main slot on session switches', () => {
  it('reopens the internally selected match, polls the job, reads the completed review and still goes Back', async () => {
    dsh = host();
    const first = dsh.panel();
    fireEvent.click(await screen.findByRole('button', { name: String(AGENT_MATCH) }));
    await waiting();
    first.unmount();
    const second = dsh.panel();
    await waiting();
    second.unmount();
    dsh.job.status = 'ready';
    dsh.panel();
    await result();
    expect(dsh.job.reads.map(url => url.searchParams.get('hero'))).toEqual(['beastmaster', 'beastmaster', 'beastmaster']);
    expect(dsh.job.posts).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('button', { name: String(AGENT_MATCH) })).toBeTruthy();
  });

  it('restores an existing review and private draft only in the same visit, respecting a new tool card', async () => {
    dsh = host(route);
    dsh.job.status = 'ready';
    const first = dsh.panel();
    await result();
    fireEvent.change(await editor(), { target: { value: 'private unfinished question' } });
    first.unmount();
    const second = dsh.panel();
    await result();
    expect((await editor()).value).toBe('private unfinished question');
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('private unfinished question');
    second.unmount();
    dsh.nav.revision++;
    dsh.nav.path = '/?lang=en';
    dsh.panel();
    expect(await screen.findByRole('button', { name: String(AGENT_MATCH) })).toBeTruthy();
    expect(dsh.job.posts).toEqual([]);
  });

  it('waits for an outstanding start before reading status and never replays it on a later empty read', async () => {
    dsh = host(route);
    dsh.job.status = 'none';
    let finish!: (response: Response) => void;
    dsh.job.start = () => new Promise(resolve => { finish = resolve; });
    const first = dsh.panel();
    const start = await screen.findByRole('button', { name: 'Review my game' });
    await waitFor(() => expect(dsh.job.recording).toEqual(['find']));
    fireEvent.click(start);
    await waitFor(() => expect(dsh.job.posts).toEqual([match + '/review']));
    first.unmount();
    const second = dsh.panel();
    await waitFor(() => expect(dsh.job.recording).toHaveLength(2));
    expect(dsh.job.reads).toHaveLength(1);
    expect(dsh.job.posts).toEqual([match + '/review']);
    dsh.job.status = 'running';
    finish(json(running));
    await waiting();
    second.unmount();
    dsh.job.status = 'none';
    dsh.panel();
    expect(await screen.findByRole('button', { name: 'Review my game' })).toBeTruthy();
    expect(dsh.job.posts).toEqual([match + '/review']);
  });

  it('restores finished turns, leaving an interrupted question as a draft without sending it twice', async () => {
    dsh = host(route);
    dsh.job.status = 'ready';
    const first = dsh.panel();
    await result();
    const box = await editor();
    fireEvent.change(box, { target: { value: 'First question' } });
    fireEvent.submit(box.closest('form')!);
    await screen.findByText('Completed answer.');
    let aborted = false;
    dsh.job.chat = init => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
    fireEvent.change(box, { target: { value: 'Unfinished follow-up' } });
    fireEvent.submit(box.closest('form')!);
    await screen.findByRole('button', { name: 'Stop' });
    first.unmount();
    expect(aborted).toBe(true);
    dsh.panel();
    await result();
    await screen.findByText('Completed answer.');
    expect((await editor()).value).toBe('Unfinished follow-up');
    expect(dsh.job.posts).toEqual([match + '/chat', match + '/chat']);
    expect(JSON.stringify([sessionStorage, localStorage])).not.toContain('Unfinished follow-up');
  });

  it('continues an approved parse through to exactly one review when the trace becomes available', async () => {
    dsh = host(route);
    dsh.job.trace = false;
    dsh.job.status = 'none';
    const first = dsh.panel();
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waiting();
    expect(dsh.job.posts).toEqual([match + '/prepare']);
    first.unmount();
    dsh.job.trace = true;
    const second = dsh.panel();
    await waiting();
    expect(dsh.job.posts).toEqual([match + '/prepare', match + '/review']);
    second.unmount();
    dsh.job.status = 'ready';
    dsh.panel();
    await result();
    expect(dsh.job.posts).toEqual([match + '/prepare', match + '/review']);
  });

  it('never spends a tool card ticket twice, including after a quick switch', async () => {
    dsh = host(route);
    dsh.job.status = 'none';
    dsh.nav.reviewTicket = leaveIntent({ kind: 'match', id: String(AGENT_MATCH), hero: 'beastmaster', question: '' }).reviewTicket;
    const first = dsh.panel();
    await waiting();
    first.unmount();
    dsh.panel();
    expect(await screen.findByRole('button', { name: 'Review my game' })).toBeTruthy();
    expect(dsh.job.posts).toEqual([match + '/review']);
  });

  it('keeps the selected model when the DSH default changes and discards drafts on account changes', async () => {
    dsh = host(route);
    dsh.job.status = 'ready';
    const first = dsh.panel();
    await result();
    fireEvent.change(await editor(), { target: { value: 'account A' } });
    first.unmount();
    dsh.job.models.reverse();
    const second = dsh.panel();
    await result();
    expect(dsh.job.reads.at(-1)?.searchParams.get('model')).toBe('deepseek-flash');
    second.unmount();
    bindAccount('86745912');
    const other = dsh.panel();
    expect(await screen.findByRole('button', { name: String(AGENT_MATCH) })).toBeTruthy();
    expect(dsh.job.reads).toHaveLength(2);
    other.unmount();
    dsh.nav.revision++;
    dsh.panel();
    await result();
    expect((await editor()).value).toBe('');
    expect(dsh.job.posts).toEqual([]);
  });
});
