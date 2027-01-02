// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PatchAdvisor, advisorStepLabel, pct, points, times } from './PatchAdvisor';
import { runPatchTool } from '../../lib/patch/tools.js';

const overview = (lang: string): any => { const { tool, ...rest } = runPatchTool('patch_overview', {}, { lang }) as any; return { ...rest, advisor: true }; };
type Handler = (url: string, init?: RequestInit) => any;
function mockFetch(routes: Record<string, Handler | any>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const key = Object.keys(routes).find((k) => url.includes(k));
    const body = key ? await (typeof routes[key] === 'function' ? routes[key](url, init) : routes[key]) : null;
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body ?? { code: 'not_found' }), { status: body ? 200 : 404, headers: { 'content-type': 'application/json' } });
  }));
  return calls;
}
const sse = (frames: object[]) => new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
const refuse = (status: number, code: string) => new Response(JSON.stringify({ code, retryAfterSec: 30 }), { status, headers: { 'content-type': 'application/json' } });
const show = (lang: 'en' | 'zh' = 'en') => render(<PatchAdvisor lang={lang} version="7.42" notesUrl="https://www.dota2.com/patches/7.42" />);
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('PatchAdvisor', () => {
  it.each([
    ['timeout', 502, 'timed out'],
    ['byok_rate_limited', 429, 'your API key (429)'],
    ['model_rate_limited', 200, 'model provider is rate limiting'],
    ['model_unavailable', 200, 'model is unavailable'],
    ['byok_invalid_key', 401, 'your API key (401/403)'],
    ['byok_insufficient_balance', 200, 'Your model account is out of credit'],
    ['model_out_of_credit', 200, "The site's model has insufficient credit"],
  ] as const)('explains %s and retries the failed question once', async (code, status, reason) => {
    const ask = vi.fn().mockImplementationOnce(() => status === 200
      ? sse([{ error: code }, { done: true }]) : refuse(status, code))
      .mockImplementation(() => sse([{ text: 'Recovered' }, { done: true }]));
    mockFetch({ '/api/patch?': overview('en'), '/api/patch/chat': ask });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Ask your own question…' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Ask the advisor' }), { target: { value: 'What changed?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect((await screen.findByRole('alert')).textContent).toContain(reason);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry question' }));
    await screen.findByText('Recovered');
    expect(ask).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });
  it('retries a capped question in its own row without sending or losing the next draft',async()=>{
    const questions: string[]=[];
    mockFetch({
      '/api/patch?':overview('en'),
      '/api/patch/chat':(_url:string, init?:RequestInit)=>{
        questions.push(JSON.parse(String(init?.body)).question);
        if(questions.length===2) return new Promise<Response>((_resolve,reject)=>{
          init?.signal?.addEventListener('abort',()=>reject(new DOMException('Stopped','AbortError')));
        });
        return questions.length===1 ? refuse(429,'caller_daily_cap') : sse([{text:'Check the lane pair.'},{done:true}]);
      },
    });
    show();
    fireEvent.click(await screen.findByRole('button',{name:'Ask your own question…'}));
    const box=screen.getByRole('textbox',{name:'Ask the advisor'}) as HTMLTextAreaElement;
    fireEvent.change(box,{target:{value:'What changed?'}});
    fireEvent.click(screen.getByRole('button',{name:'Ask'}));
    const warning=await screen.findByRole('alert');
    expect(warning.textContent).toContain("You've used today's free questions.");
    expect(warning.querySelector('time')).toBeTruthy();
    expect(questions).toEqual(['What changed?']);
    fireEvent.change(box,{target:{value:'New question'}});
    fireEvent.click(screen.getByRole('button',{name:'Retry question'}));
    fireEvent.click(await screen.findByRole('button',{name:'Stop'}));
    const retry=await screen.findByRole('button',{name:'Retry question'});
    expect(box.value).toBe('New question');
    expect(document.querySelectorAll('.pa-turn')).toHaveLength(1);
    fireEvent.click(retry);
    expect(await screen.findByText('Check the lane pair.')).toBeTruthy();
    expect(box.value).toBe('New question');
    expect(document.querySelectorAll('.pa-turn')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(questions).toEqual(['What changed?','What changed?','What changed?']);
  });
  it('shows who moved since the patch, with the days compared and the credit', async () => {
    const o = overview('en');
    mockFetch({ '/api/patch?': o });
    show();
    expect(screen.getByRole('heading', { level: 2, name: 'Patch 7.42 advisor' })).toBeTruthy();
    const up = within(await screen.findByRole('table', { name: 'Win rate up' }));
    expect(screen.getByRole('heading', { level: 2, name: `Patch ${o.patch} advisor` })).toBeTruthy();
    const top = o.win_rate_rose_most[0];
    expect(up.getAllByRole('row')).toHaveLength(6);
    expect(up.getByRole('row', { name: `${top.name} ${pct(top.win_rate_before)} ${pct(top.win_rate_after)} ${points(top.win_rate_change_in_points)}` })).toBeTruthy();
    const picked = o.pick_rate_rose_most[0];
    expect(within(screen.getByRole('table', { name: 'Picked more' })).getByRole('row', { name: `${picked.name} ${pct(picked.pick_rate_before)} ${pct(picked.pick_rate_after)} ${times(picked.pick_rate_times)}` })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Win rate down' })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'Picked less' })).toBeTruthy();
    // The days either side, that it is public matches, and that it will move.
    const w = o.numbers;
    expect(screen.getByText(new RegExp(`Before: ${w.before_the_patch.from} – ${w.before_the_patch.to} \\(${w.before_the_patch.days} days\\)\\. Since: ${w.since_the_patch.from} – ${w.since_the_patch.to} \\(${w.since_the_patch.days} days\\)\\. All brackets, public matches\\. A few days of a new patch: these will move\\.`))).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Data: STRATZ' }).getAttribute('href')).toBe('https://stratz.com');
    expect(screen.getByRole('link', { name: new RegExp(`Valve's ${o.patch.replace('.', '\\.')} notes`) }).getAttribute('href')).toBe(o.notes);
  });

  it('can recover the local comparison and change metrics without requesting an answer', async () => {
    const data = overview('en');
    let first = true;
    const calls = mockFetch({ '/api/patch?': () => {
      if (!first) return data;
      first = false;
      return refuse(503, 'unavailable');
    } });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Reload data' }));
    const { before_the_patch, since_the_patch } = data.numbers.matches;
    expect(await screen.findByText(`${before_the_patch.toLocaleString('en')} matches before · ${since_the_patch.toLocaleString('en')} since`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Win rate' }));
    expect(screen.getAllByRole('table')).toHaveLength(2);
    expect(screen.queryByRole('table', { name: 'Picked more' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pick rate' }));
    expect(screen.getByRole('table', { name: 'Picked more' })).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Win rate up' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getAllByRole('table')).toHaveLength(4);
    expect(calls).toHaveLength(2);
  });

  it('a question shows the lookups, then the answer; what could not be checked is said; the next turn carries the history', async () => {
    let n = 0;
    const calls = mockFetch({
      '/api/patch/chat': () => { n += 1; return n === 1 ? sse([{ step: { tool: 'meta_movers', args: { by: 'win_rate' } } }, { step: { tool: 'hero_patch', args: { hero: 'chen' }, about: 'Chen' } }, { text: 'Chen rose most.\n\nIt will move.', unverified: [] }, { done: true }]) : sse([{ text: 'About 99% sure.', unverified: [{ kind: 'number', text: '99%' }] }, { done: true }]); },
      '/api/patch?': overview('en'),
    });
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Who got stronger and who got weaker since the patch?' }));
    expect(await screen.findByText('Chen rose most.')).toBeTruthy();
    expect(screen.getByText('It will move.')).toBeTruthy();
    expect(screen.getByText('Ranking who moved most')).toBeTruthy();
    expect(screen.getByText('Reading a hero\'s notes and numbers: Chen')).toBeTruthy();
    expect(JSON.parse(String(calls.find((c) => c.url.includes('/chat'))!.init!.body))).toEqual({ lang: 'en', question: 'Who got stronger and who got weaker since the patch?', history: [] });
    // The suggestions are for an empty conversation.
    expect(screen.queryByText('Try asking')).toBeNull();
    const box = screen.getByRole('textbox', { name: 'Ask the advisor' });
    fireEvent.change(box, { target: { value: 'How sure?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(await screen.findByText('About 99% sure.')).toBeTruthy();
    expect(screen.getByText('Not found in the notes or the numbers, treat with care: 99%')).toBeTruthy();
    expect(JSON.parse(String(calls.filter((c) => c.url.includes('/chat'))[1].init!.body))).toEqual({ lang: 'en', question: 'How sure?', history: [{ q: 'Who got stronger and who got weaker since the patch?', a: 'Chen rose most.\n\nIt will move.', clean: true }] });
  });

  it('a hero in a table is one click from a question about that hero, in the reader\'s language', async () => {
    const o = overview('zh');
    const calls = mockFetch({ '/api/patch/chat': () => sse([{ text: '答。' }, { done: true }]), '/api/patch?': o });
    show('zh');
    const name = o.win_rate_fell_most[0].name;
    fireEvent.click(within(await screen.findByRole('table', { name: '胜率下降' })).getByRole('button', { name }));
    expect(await screen.findByText('答。')).toBeTruthy();
    expect(JSON.parse(String(calls.find((c) => c.url.includes('/chat'))!.init!.body)).question).toBe(`${name}在 ${o.patch} 改了什么？胜率和出场率怎么变了？`);
    expect(calls[0].url).toBe('/api/patch?lang=zh');
    expect(screen.getByRole('heading', { level: 2, name: `${o.patch} 版本顾问` })).toBeTruthy();
  });

  it('says why when it cannot answer, and keeps working when the numbers do not load', async () => {
    let reply: () => Response = () => refuse(429, 'rate_limited');
    mockFetch({ '/api/patch/chat': () => reply(), '/api/patch?': () => new Response('{}', { status: 500 }) });
    show();
    expect(await screen.findByText('The numbers could not be loaded.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    // The page's one input is the match box: the advisor's own opens when asked for.
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Ask your own question…' }));
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Ask the advisor' }));
    const ask = async (text: string) => { const box = screen.getByRole('textbox', { name: 'Ask the advisor' }); fireEvent.change(box, { target: { value: text } }); fireEvent.click(screen.getByRole('button', { name: 'Ask' })); };
    await ask('one');
    expect((await screen.findByRole('alert')).textContent).toBe('Too many questions — wait a minute and try again.');
    reply = () => refuse(503, 'unavailable');
    await ask('two');
    await waitFor(() => expect(screen.getAllByRole('alert').at(-1)!.textContent).toBe('The advisor cannot answer right now. The numbers on the left are still current.'));
    reply = () => refuse(503, 'busy');
    await ask('three');
    await waitFor(() => expect(screen.getAllByRole('alert').at(-1)!.textContent).toBe('The advisor is at capacity right now. Try again in a few minutes.'));
    reply = () => sse([{ error: 'no_answer' }, { done: true }]);
    await ask('four');
    await waitFor(() => expect(screen.getAllByRole('alert').at(-1)!.textContent).toBe('No answer came back. Try again.'));
    // An oversized question is stopped here, not sent.
    const box = screen.getByRole('textbox', { name: 'Ask the advisor' });
    fireEvent.change(box, { target: { value: 'x'.repeat(501) } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(screen.getByText('Keep the question under 500 characters.')).toBeTruthy();
  });

  it('formats shares, changes and ratios; a number the data lacks is a dash, not zero', () => {
    expect([pct(0.478), pct(0.0066), pct(null), pct(undefined)]).toEqual(['47.8%', '0.7%', '–', '–']);
    expect([points(4.8), points(-2.9), points(0), points(null)]).toEqual(['+4.8', '−2.9', '0.0', '–']);
    expect([times(1.97), times(0.4), times(null)]).toEqual(['×1.97', '×0.40', '–']);
    expect(advisorStepLabel({ tool: 'search_notes', args: { query: 'Roshan' }, about: 'Roshan' }, 'zh')).toBe('搜索更新日志：Roshan');
    // An engine key is never shown: without a name from the server the step stands alone.
    expect(advisorStepLabel({ tool: 'hero_patch', args: { hero: 'skeleton_king' } }, 'zh')).toBe('查英雄的改动和数据');
    expect(advisorStepLabel({ tool: 'patch_overview', args: {} }, 'zh')).toBe('看版本总览');
    expect(advisorStepLabel({ tool: 'something_new', args: {} }, 'en')).toBe('something_new');
  });

  it('follows the server\'s release in the title and links every release; says when the numbers are an older patch\'s (review of #335)', async () => {
    const o = overview('zh');
    mockFetch({ '/api/patch?': {
      ...o, patch: '7.43a', major_patch: '7.43', notes: 'https://www.dota2.com/patches/7.43a',
      releases: [{ version: '7.43', released: '', url: 'https://www.dota2.com/patches/7.43' }, { version: '7.43a', released: '', url: 'https://www.dota2.com/patches/7.43a' }],
      numbers: { ...o.numbers, numbers_patch: '7.42' },
    } });
    show('zh');
    expect(await screen.findByRole('heading', { level: 2, name: '7.43a 版本顾问' })).toBeTruthy();
    expect(screen.getByRole('link', { name: '7.43 ↗' }).getAttribute('href')).toBe('https://www.dota2.com/patches/7.43');
    expect(screen.getByRole('link', { name: '7.43a ↗' }).getAttribute('href')).toBe('https://www.dota2.com/patches/7.43a');
    expect(screen.getByText('这些数字是 7.42 前后的，还不是 7.43 的。')).toBeTruthy();
  });

  it('numbers of the same patch as the notes: no such line, and release links appear only when multiple releases are merged', async () => {
    const o = overview('zh');
    mockFetch({ '/api/patch?': o });
    show('zh');
    await screen.findByRole('table', { name: '胜率上升' });
    expect(document.querySelector('.pa-old-numbers')).toBeNull();
    // Committed snapshot merges 7.42 + 7.42a, so .pa-releases links both releases.
    const releasesEl = document.querySelector('.pa-releases');
    expect(releasesEl).not.toBeNull();
    expect(within(releasesEl as HTMLElement).getByRole('link', { name: '7.42 ↗' }).getAttribute('href')).toBe('https://www.dota2.com/patches/7.42');
    expect(within(releasesEl as HTMLElement).getByRole('link', { name: '7.42a ↗' }).getAttribute('href')).toBe('https://www.dota2.com/patches/7.42a');

    // A single-release payload omits .pa-releases as well as .pa-old-numbers.
    cleanup();
    mockFetch({
      '/api/patch?': {
        ...o,
        patch: '7.42',
        major_patch: '7.42',
        releases: [{ version: '7.42', released: o.released, url: 'https://www.dota2.com/patches/7.42' }],
      },
    });
    show('zh');
    await screen.findByRole('table', { name: '胜率上升' });
    expect(document.querySelector('.pa-old-numbers')).toBeNull();
    expect(document.querySelector('.pa-releases')).toBeNull();
  });

  it('renders Markdown prose via CoachProse without clock jump buttons, scrolls .pa-chat into view on mobile mover click, and restores draft on Stop', async () => {
    const o = overview('en');
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    vi.stubGlobal('matchMedia', vi.fn((q: string) => ({
      matches: q.includes('960px'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    })));

    let mode: 'md' | 'abortable' = 'md';
    mockFetch({
      '/api/patch?': o,
      '/api/patch/chat': (_u: string, init?: RequestInit) => {
        if (mode === 'md') {
          return sse([{ text: '## Summary\n\n- **Chen** rose at 15:00 with `holy_locket`.', unverified: [] }, { done: true }]);
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
    });

    show('en');
    const firstHero = o.win_rate_rose_most[0].name;
    fireEvent.click(within(await screen.findByRole('table', { name: 'Win rate up' })).getByRole('button', { name: firstHero }));
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: 'smooth', block: 'nearest' });

    expect(await screen.findByText('Summary')).toBeTruthy();
    expect(document.querySelector('.pa-answer strong')?.textContent).toBe('Chen');
    expect(document.querySelector('.pa-answer code')?.textContent).toBe('holy_locket');
    expect(document.querySelectorAll('.pa-answer button.ag-clock-jump')).toHaveLength(0);

    // Stop restores draft into textarea and focuses it.
    mode = 'abortable';
    const box = screen.getByRole('textbox', { name: 'Ask the advisor' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'What about neutral items?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    const stopBtn = await screen.findByRole('button', { name: 'Stop' });
    expect(box.value).toBe('');
    fireEvent.click(stopBtn);
    await waitFor(() => expect(box.value).toBe('What about neutral items?'));
    expect(document.activeElement).toBe(box);
  });

  it('shows a clean advisor header without decorative AI Q&A badge and opens textbox from the composer prompt bar', () => {
    mockFetch({ '/api/patch?': overview('zh') });
    const { container } = show('zh');
    expect(screen.getByText('问顾问')).toBeTruthy();
    expect(container.querySelector('.pa-chat-badge')).toBeNull();
    expect(screen.queryByText('AI 问答')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    const promptBtn = screen.getByRole('button', { name: '自己提问…' });
    fireEvent.click(promptBtn);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: '问顾问' }));
  });
});

describe('PatchAdvisor draft preservation and send-source isolation (UI-02)', () => {
  it.each(['hero', 'suggestion'] as const)('keeps untrimmed multiline draft verbatim on %s quick send without leaking it', async (source) => {
    localStorage.clear();
    sessionStorage.clear();
    const o = overview('zh');
    const posts: string[] = [];
    mockFetch({
      '/api/patch?': o,
      '/api/patch/chat': (_u: string, init?: RequestInit) => {
        posts.push(String(init?.body ?? ''));
        return sse([{ text: '快捷回答。' }, { done: true }]);
      },
    });
    show('zh');
    await screen.findByRole('table', { name: '胜率上升' });
    fireEvent.click(screen.getByRole('button', { name: '自己提问…' }));
    const box = screen.getByRole('textbox', { name: '问顾问' }) as HTMLTextAreaElement;
    const draft = '  DRAFT_SENTINEL_7Q2\n第二行比较陈和全能骑士  ';
    fireEvent.change(box, { target: { value: draft } });

    const trigger = source === 'hero'
      ? within(screen.getByRole('table', { name: '胜率上升' })).getAllByRole('button')[0]
      : document.querySelector<HTMLButtonElement>('.pa-suggest button')!;
    fireEvent.click(trigger);

    expect(await screen.findByText('快捷回答。')).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(posts[0]).not.toContain('DRAFT_SENTINEL_7Q2');
    expect(document.querySelector('.pa-log')?.textContent).not.toContain('DRAFT_SENTINEL_7Q2');
    expect(box.value).toBe(draft);
    expect(JSON.stringify(localStorage)).not.toContain('DRAFT_SENTINEL_7Q2');
    expect(JSON.stringify(sessionStorage)).not.toContain('DRAFT_SENTINEL_7Q2');
  });

  it('preserves draft even when its text matches the clicked preset verbatim', async () => {
    const o = overview('en');
    const posts: string[] = [];
    mockFetch({
      '/api/patch?': o,
      '/api/patch/chat': (_u: string, init?: RequestInit) => {
        posts.push(String(init?.body ?? ''));
        return sse([{ text: 'Preset reply.' }, { done: true }]);
      },
    });
    show('en');
    await screen.findByRole('table', { name: 'Win rate up' });
    fireEvent.click(screen.getByRole('button', { name: 'Ask your own question…' }));
    const box = screen.getByRole('textbox', { name: 'Ask the advisor' }) as HTMLTextAreaElement;
    const suggestBtn = document.querySelector<HTMLButtonElement>('.pa-suggest button')!;
    const exactPreset = suggestBtn.textContent!;
    fireEvent.change(box, { target: { value: exactPreset } });
    fireEvent.click(suggestBtn);

    expect(await screen.findByText('Preset reply.')).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(box.value).toBe(exactPreset);

    // Same check when draft equals a hero preset question verbatim.
    const heroName = o.win_rate_rose_most[0].name;
    const heroQuestion = `What did ${o.patch} change for ${heroName}, and how did its win rate and pick rate move?`;
    fireEvent.change(box, { target: { value: heroQuestion } });
    fireEvent.click(within(screen.getByRole('table', { name: 'Win rate up' })).getByRole('button', { name: heroName }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(box.value).toBe(heroQuestion);
  });

  it('restores exact untrimmed raw draft on manual Stop only if unedited, and never overwrites newer edits or explicit clear', async () => {
    const o = overview('en');
    const abortable = (_u: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
    mockFetch({ '/api/patch?': o, '/api/patch/chat': abortable });
    show('en');
    fireEvent.click(await screen.findByRole('button', { name: 'Ask your own question…' }));
    const box = screen.getByRole('textbox', { name: 'Ask the advisor' }) as HTMLTextAreaElement;

    // 1. Unedited manual Stop restores exact untrimmed raw text (leading/trailing spaces + newline).
    const rawDraft = '  Line one\n  Line two  ';
    fireEvent.change(box, { target: { value: rawDraft } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(box.value).toBe('');
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(box.value).toBe(rawDraft));
    expect(document.activeElement).toBe(box);

    // 2. Typing new text after manual submit -> Stop keeps the new text.
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(box.value).toBe('');
    fireEvent.change(box, { target: { value: 'Newer thought' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
    expect(box.value).toBe('Newer thought');

    // 3. Typing then explicitly clearing to "" after manual submit -> Stop keeps "".
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(box.value).toBe('');
    fireEvent.change(box, { target: { value: 'temp' } });
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
    expect(box.value).toBe('');
  });

  it('never writes preset text to draft when stopping a hero or suggestion request, and ignores late stream events after Stop', async () => {
    const o = overview('en');
    let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
    const encoder = new TextEncoder();
    let mode: 'abort' | 'late' = 'abort';
    mockFetch({
      '/api/patch?': o,
      '/api/patch/chat': (_u: string, init?: RequestInit) => {
        if (mode === 'late') {
          const stream = new ReadableStream<Uint8Array>({
            start(ctrl) {
              controllerRef = ctrl;
              ctrl.enqueue(encoder.encode(`data: ${JSON.stringify({ delta: 'Partial ' })}\n\n`));
            },
          });
          return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      },
    });
    show('en');
    await screen.findByRole('table', { name: 'Win rate up' });
    fireEvent.click(screen.getByRole('button', { name: 'Ask your own question…' }));
    const box = screen.getByRole('textbox', { name: 'Ask the advisor' }) as HTMLTextAreaElement;

    // Stopping a hero quick question with empty box leaves box empty (does NOT write hero preset into box).
    fireEvent.click(within(screen.getByRole('table', { name: 'Win rate up' })).getAllByRole('button')[0]);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
    expect(box.value).toBe('');
    expect(document.querySelectorAll('.pa-turn')).toHaveLength(0);

    // Stopping a suggestion with an existing draft keeps the draft untouched.
    fireEvent.change(box, { target: { value: '  My own question  ' } });
    fireEvent.click(document.querySelector<HTMLButtonElement>('.pa-suggest button')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
    expect(box.value).toBe('  My own question  ');

    // Late stream events pushed after Stop must not modify turns or draft.
    mode = 'late';
    fireEvent.click(within(screen.getByRole('table', { name: 'Win rate up' })).getAllByRole('button')[0]);
    await screen.findByText('Partial');
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    controllerRef!.enqueue(encoder.encode(`data: ${JSON.stringify({ text: 'Late overwrite', done: true })}\n\n`));
    controllerRef!.close();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
    expect(document.querySelectorAll('.pa-turn')).toHaveLength(0);
    expect(document.querySelector('.pa-log')?.textContent).not.toContain('Late overwrite');
    expect(box.value).toBe('  My own question  ');
  });

  it('guards IME composition, whitespace, >500 chars, busy clicks, and rapid double-clicks without sending twice or wiping draft', async () => {
    const o = overview('en');
    const posts: string[] = [];
    let release!: () => void;
    mockFetch({
      '/api/patch?': o,
      '/api/patch/chat': (_u: string, init?: RequestInit) => {
        posts.push(String(init?.body ?? ''));
        return new Promise<Response>((resolve) => {
          release = () => resolve(sse([{ text: 'Single answer.' }, { done: true }]));
        });
      },
    });
    show('en');
    await screen.findByRole('table', { name: 'Win rate up' });
    fireEvent.click(screen.getByRole('button', { name: 'Ask your own question…' }));
    const box = screen.getByRole('textbox', { name: 'Ask the advisor' }) as HTMLTextAreaElement;

    // Whitespace-only draft does not send or clear.
    fireEvent.change(box, { target: { value: '   \n  ' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(posts).toHaveLength(0);
    expect(box.value).toBe('   \n  ');

    // Oversized draft (>500 chars) shows warning and preserves draft.
    const tooLong = 'a'.repeat(501);
    fireEvent.change(box, { target: { value: tooLong } });
    fireEvent.submit(box.closest('form')!);
    expect(screen.getByRole('alert').textContent).toContain('500');
    expect(posts).toHaveLength(0);
    expect(box.value).toBe(tooLong);

    // IME composition Enter (isComposing or keyCode 229) does not submit or clear draft.
    fireEvent.change(box, { target: { value: 'Chen laning' } });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 });
    expect(posts).toHaveLength(0);
    expect(box.value).toBe('Chen laning');

    // Rapid synchronous double-click on a hero button fires only ONE request and preserves draft.
    const heroBtn = within(screen.getByRole('table', { name: 'Win rate up' })).getAllByRole('button')[0];
    fireEvent.click(heroBtn);
    fireEvent.click(heroBtn);
    // Additional click while busy also does nothing and preserves draft.
    fireEvent.click(within(screen.getByRole('table', { name: 'Win rate down' })).getAllByRole('button')[0]);
    expect(posts).toHaveLength(1);
    expect(box.value).toBe('Chen laning');

    release();
    expect(await screen.findByText('Single answer.')).toBeTruthy();
    expect(box.value).toBe('Chen laning');
  });

  it('preserves unsent draft across 429, 503, stream drop before done, and Retry', async () => {
    const o = overview('en');
    const posts: string[] = [];
    const responses: Array<() => Response> = [
      () => refuse(429, 'rate_limited'),
      () => refuse(503, 'busy'),
      () => sse([{ delta: 'Cut off without done' }]),
      () => sse([{ text: 'Final recovered answer.' }, { done: true }]),
    ];
    let idx = 0;
    mockFetch({
      '/api/patch?': o,
      '/api/patch/chat': (_u: string, init?: RequestInit) => {
        posts.push(String(init?.body ?? ''));
        return responses[Math.min(idx++, responses.length - 1)]();
      },
    });
    show('en');
    await screen.findByRole('table', { name: 'Win rate up' });
    fireEvent.click(screen.getByRole('button', { name: 'Ask your own question…' }));
    const box = screen.getByRole('textbox', { name: 'Ask the advisor' }) as HTMLTextAreaElement;
    const myDraft = '  KEEP_ME_429_503_DROP  ';
    fireEvent.change(box, { target: { value: myDraft } });

    // 1. 429 on quick hero send -> draft preserved.
    fireEvent.click(within(screen.getByRole('table', { name: 'Win rate up' })).getAllByRole('button')[0]);
    expect((await screen.findByRole('alert')).textContent).toContain('Too many questions');
    expect(box.value).toBe(myDraft);

    // 2. Retry -> 503 -> draft still preserved.
    fireEvent.click(screen.getByRole('button', { name: 'Retry question' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('at capacity'));
    expect(box.value).toBe(myDraft);

    // 3. Retry -> stream drops before {done} -> draft still preserved.
    fireEvent.click(screen.getByRole('button', { name: 'Retry question' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('No answer came back'));
    expect(box.value).toBe(myDraft);

    // 4. Retry -> succeeds -> draft STILL preserved and never sent.
    fireEvent.click(screen.getByRole('button', { name: 'Retry question' }));
    expect(await screen.findByText('Final recovered answer.')).toBeTruthy();
    expect(box.value).toBe(myDraft);
    expect(posts).toHaveLength(4);
    expect(posts.every((body) => !body.includes('KEEP_ME_429_503_DROP'))).toBe(true);
  });
});
