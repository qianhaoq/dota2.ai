// @vitest-environment jsdom
/**
 * The home page in the poster look (#633): the sentence and the box, posters of real reviews under them, the
 * other places the coach runs as one line. With the look off the page is the one it was.
 */
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { posterVars } from '../agent/heroHue';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { SHOWCASE_REVIEWS } from '../../lib/agent/showcase.js';

let uiLang: 'en' | 'zh' | 'ru' | 'es' = 'en';
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: uiLang, setLang: () => {} }) }));
const scoreboard = vi.fn();
const recent = vi.fn(async (_id: string) => ({ account_id: 0, empty_hint: null, matches: [] as unknown[] }));
vi.mock('./api', async (orig) => ({ ...(await orig<typeof import('./api')>()), fetchScoreboard: (...a: unknown[]) => scoreboard(...a), fetchRecentMatches: (id: string) => recent(id) }));
const review = vi.fn();
vi.mock('../agent/api', async (orig) => ({ ...(await orig<typeof import('../agent/api')>()), fetchReview: (...a: unknown[]) => review(...a) }));
const { CoachHome, DevelopersPage } = await import('./CoachApp');
const { HOME_SAMPLES } = await import('./PosterHome');

const HEROES: Record<string, { id: number; en: string; zh: string; radiant: boolean }> = {
  beastmaster: { id: 38, en: 'Beastmaster', zh: '兽王', radiant: false },
  tidehunter: { id: 29, en: 'Tidehunter', zh: '潮汐猎人', radiant: true },
};
/** A scoreboard that holds one seat: the sample's hero. Radiant won 51 to 43. */
const board = (matchId: string, slug: string) => ({
  schema: 'test',
  match: { id: Number(matchId), duration: 2551, radiant_win: true, score: [51, 43], patch: '7.42', mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true, start_time: 1, parsed: true, replay_available: true, turbo: false },
  players: [{ slot: 0, radiant: HEROES[slug].radiant, hero: { id: HEROES[slug].id, en: HEROES[slug].en, zh: HEROES[slug].zh, slug, img: null, icon: null, roles: [] }, kda: [9, 11, 18] }],
  timeline: null,
  data_gaps: [],
});
const VERDICTS: Record<string, string> = {
  beastmaster: 'You led by 3565 gold at 25:00. Seven deaths to Phantom Assassin gave it back.',
  tidehunter: 'Your Ravage was on time. The lanes were lost before it mattered.',
};
const ready = (slug: string) => ({ status: 'ready', review: { verdict: VERDICTS[slug] }, verification: { repaired: false, dropped: 0 }, model: 'm', tool_calls: 1 });

const heroOf = (matchId: string) => HOME_SAMPLES.find((s) => s.matchId === matchId)!.hero;
/** Every sample has its scoreboard and its written review. */
function samplesReady() {
  scoreboard.mockImplementation(async (matchId: string) => board(matchId, heroOf(matchId)));
  review.mockImplementation(async (_matchId: string, hero: string) => ready(hero));
}

const Where: React.FC = () => { const l = useLocation(); return <div data-testid="where">{l.pathname}{l.search}</div>; };
const home = (path = '/') => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/" element={<CoachHome />} />
      <Route path="*" element={<Where />} />
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => {
  uiLang = 'en';
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })));
  (navigator as any).sendBeacon = () => true;
});
afterEach(() => {
  cleanup();
  scoreboard.mockReset();
  review.mockReset();
  recent.mockClear();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', window.location.pathname);
  configureDota2AiRuntime({ surface: 'web' } as any);
  vi.unstubAllGlobals();
});

describe('the home page in the poster look: the first screen', () => {
  it('says one sentence, a line to each part, as the page\'s heading — over the same box', async () => {
    samplesReady();
    const { container } = home();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect([...h1.querySelectorAll('span')].map((s) => s.textContent)).toEqual(['How do we', 'win this game?']);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(h1.textContent).toBe('How do we win this game?');
    expect(container.querySelector('.hp-sub')!.textContent).toBe('Paste a match ID to see what worked and where you had a better play.');
    expect(container.querySelector('.hp-sub')!.textContent).not.toMatch(/question|next game/i);
    // The box and what goes with it are the ones the page has always had.
    expect(screen.getByRole('radiogroup', { name: 'What are you pasting?' })).toBeTruthy();
    expect(container.querySelector('form.cx-search.hm-ford input')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy();
    // The old first screen's map, its steps and its own pointer to DSH are not on this one.
    expect(container.querySelector('.hm-map')).toBeNull();
    expect(container.querySelector('.hm-how')).toBeNull();
    expect(container.querySelector('.om-callout')).toBeNull();
    await screen.findAllByRole('article');
  });

  it('the sentence is said in the reader\'s language', () => {
    samplesReady();
    uiLang = 'zh';
    const zhView = home();
    const h1 = screen.getByRole('heading', { level: 1 });
    expect([...h1.querySelectorAll('span')].map((s) => s.textContent)).toEqual(['这盘，', '怎么赢？']);
    expect(h1.getAttribute('data-lang')).toBe('zh');
    zhView.unmount();

    uiLang = 'ru';
    const ruView = home();
    const h1Ru = screen.getByRole('heading', { level: 1, name: 'Как выиграть этот матч?' });
    expect([...h1Ru.querySelectorAll('span')].map((s) => s.textContent)).toEqual(['Как выиграть', 'этот матч?']);
    ruView.unmount();

    uiLang = 'es';
    home();
    const h1Es = screen.getByRole('heading', { level: 1 });
    expect([...h1Es.querySelectorAll('span')].map((s) => s.textContent)).toEqual(['¿Cómo ganar', 'esta partida?']);
    expect(h1Es.getAttribute('data-lang')).toBe('es');
  });

  it('a pasted match opens its page; a friend code opens the player\'s', async () => {
    samplesReady();
    const { container, unmount } = home();
    const input = container.querySelector('form.hm-ford input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'https://www.opendota.com/matches/9100904020' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect((await screen.findByTestId('where')).textContent).toBe('/r/9100904020?lang=en');
    unmount();

    const again = home();
    fireEvent.click(screen.getByRole('radio', { name: 'Friend code' }));
    fireEvent.change(again.container.querySelector('form.hm-ford input') as HTMLInputElement, { target: { value: '86745912' } });
    fireEvent.submit(again.container.querySelector('form.hm-ford')!);
    expect((await screen.findByTestId('where')).textContent).toBe('/p/86745912?lang=en');
    again.unmount();

    const spectra = home();
    const spectraInput = spectra.container.querySelector('form.hm-ford input') as HTMLInputElement;
    fireEvent.change(spectraInput, { target: { value: 'https://watchspectra.com/#/match/9108581318' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect((await screen.findByTestId('where')).textContent).toBe('/r/9108581318?lang=en');
  });

  it('what cannot be opened is said under the box', () => {
    samplesReady();
    const { container } = home();
    fireEvent.change(container.querySelector('form.hm-ford input') as HTMLInputElement, { target: { value: 'not a match' } });
    fireEvent.submit(container.querySelector('form.hm-ford')!);
    expect(screen.getByRole('alert').closest('.hp-top')).toBeTruthy();
  });
});

describe('the home page in the poster look: posters of real reviews', () => {
  it('shows the reviews the server keeps written for a first visitor', () => {
    const kept = new Set(SHOWCASE_REVIEWS.map((s: { matchId: string; hero: string }) => `${s.matchId}:${s.hero}`));
    expect(HOME_SAMPLES.map((s) => `${s.matchId}:${s.hero}`).sort()).toEqual([...kept].sort());
  });

  it('links to the available local replays when a study server supplies its own list', async () => {
    const meta = document.createElement('meta');
    meta.name = 'dota2ai:showcase';
    meta.content = '9100904020:beastmaster 9080127650:night_stalker';
    document.head.append(meta);
    try {
      scoreboard.mockImplementation(async (matchId: string) => matchId === '9080127650'
        ? { ...board(matchId, 'beastmaster'), players: [{ ...board(matchId, 'beastmaster').players[0], hero: { id: 60, slug: 'night_stalker', en: 'Night Stalker' } }] }
        : board(matchId, 'beastmaster'));
      review.mockImplementation(async () => ready('beastmaster'));
      home();
      const links = await screen.findAllByRole('link', { name: 'Open this review' });
      expect(links.map((link) => link.getAttribute('href'))).toEqual([
        '/r/9100904020?hero=beastmaster&lang=en', '/r/9080127650?hero=night_stalker&lang=en',
      ]);
      expect(scoreboard.mock.calls.map(([id]) => id)).toEqual(['9100904020', '9080127650']);
    } finally {
      meta.remove();
    }
  });

  it('each is the match\'s own poster: result, score, the verdict a sentence to a line, in the hero\'s colours, with one way in', async () => {
    samplesReady();
    home();
    const cards = await screen.findAllByRole('article');
    expect(cards).toHaveLength(HOME_SAMPLES.length);
    expect(screen.getByRole('heading', { level: 2, name: 'Match reviews' })).toBeTruthy();

    const bm = cards.find((c) => c.getAttribute('data-hero') === 'beastmaster')!;
    expect(bm.className).toContain('pz-poster');
    expect(bm.className).toContain('is-card');
    expect(bm.className).toContain('pz-own-hero');
    // The colours are the hero's own, set on the card under the names a page sets on the document.
    for (const [name, value] of Object.entries(posterVars('beastmaster'))) expect(bm.style.getPropertyValue(name), name).toBe(value);
    const tide = cards.find((c) => c.getAttribute('data-hero') === 'tidehunter')!;
    expect(tide.style.getPropertyValue('--dota2ai-hero')).toBe(posterVars('tidehunter')['--dota2ai-hero']);
    expect(tide.style.getPropertyValue('--dota2ai-hero')).not.toBe(bm.style.getPropertyValue('--dota2ai-hero'));

    // Beastmaster was on the Dire and the Radiant won 51 to 43.
    expect(bm.querySelector('.pz-result')!.textContent).toBe('Defeat');
    expect(bm.querySelector('.pz-score')!.textContent).toBe('43 : 51');
    expect(tide.querySelector('.pz-result')!.textContent).toBe('Victory');
    const verdict = within(bm).getByRole('heading', { level: 3 });
    expect([...verdict.querySelectorAll('span')].map((s) => s.textContent)).toEqual(['You led by 3565 gold at 25:00.', 'Seven deaths to Phantom Assassin gave it back.']);

    // One way in, and none of the match page's own controls: no copy, no change of hero, no clock buttons.
    expect(within(bm).getByRole('link', { name: 'Open this review' }).getAttribute('href')).toBe('/r/9100904020?hero=beastmaster&lang=en');
    expect(within(bm).queryAllByRole('button')).toHaveLength(0);
    // The page keeps its one heading, and the match page's anchor is not repeated here.
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(document.querySelectorAll('#review-lead')).toHaveLength(0);
    // With posters to show, the plain link to a sample is not said a second time.
    expect(document.querySelector('.hm-sample-link')).toBeNull();
  });

  it('asks for the review in the reader\'s language', async () => {
    samplesReady();
    uiLang = 'zh';
    home();
    const cards = await screen.findAllByRole('article');
    expect(review.mock.calls.map((c) => c[2])).toEqual(HOME_SAMPLES.map(() => 'zh'));
    expect(within(cards[0]).getByRole('link', { name: '打开这份复盘' }).getAttribute('href')).toMatch(/&lang=zh$/);
  });

  it.each([
    ['is not written yet', async () => ({ status: 'none' })],
    ['is being written', async () => ({ status: 'running', steps: [] })],
    ['cannot be read', async () => { throw new Error('offline'); }],
    ['holds no verdict', async () => ({ status: 'ready', review: { verdict: '  ' }, verification: { repaired: false, dropped: 0 }, model: null, tool_calls: 0 })],
  ])('a review that %s leaves the poster without a verdict: it names the hero, and is not given words', async (_name, answer) => {
    scoreboard.mockImplementation(async (matchId: string) => board(matchId, heroOf(matchId)));
    review.mockImplementation(answer as any);
    home();
    const cards = await screen.findAllByRole('article');
    const bm = cards.find((c) => c.getAttribute('data-hero') === 'beastmaster')!;
    expect(bm.className).not.toContain('has-verdict');
    const heading = within(bm).getByRole('heading', { level: 3 });
    expect(heading.className).toContain('is-name');
    expect(heading.textContent).toBe('Beastmaster');
    expect(within(bm).getByRole('link', { name: 'Open this review' })).toBeTruthy();
  });

  it('a match whose scoreboard cannot be had, or holds no seat for the hero, has no poster; the others stand', async () => {
    scoreboard.mockImplementation(async (matchId: string) => {
      if (matchId === '9100904020') throw new Error('upstream');
      return board(matchId, 'tidehunter');
    });
    review.mockImplementation(async (_m: string, hero: string) => ready(hero));
    const first = home();
    const cards = await screen.findAllByRole('article');
    expect(cards.map((c) => c.getAttribute('data-hero'))).toEqual(['tidehunter']);
    first.unmount();

    // The scoreboard answers, but the hero is not among its players.
    scoreboard.mockImplementation(async (matchId: string) => (matchId === '9100904020' ? { ...board(matchId, 'beastmaster'), players: [] } : board(matchId, 'tidehunter')));
    home();
    await waitFor(() => expect(screen.getAllByRole('article').map((c) => c.getAttribute('data-hero'))).toEqual(['tidehunter']));
  });

  it('while they load their room is kept; with none to show, the plain link to a sample stands there', async () => {
    const waiting: Array<(e: Error) => void> = [];
    scoreboard.mockImplementation(() => new Promise((_resolve, reject) => { waiting.push(reject); }));
    const { container } = home();
    const section = container.querySelector('.hp-samples')!;
    expect(section.getAttribute('aria-busy')).toBe('true');
    expect(section.querySelectorAll('.hp-sample-wait')).toHaveLength(HOME_SAMPLES.length);
    expect(container.querySelector('.hm-sample-link')).toBeNull();

    expect(waiting).toHaveLength(HOME_SAMPLES.length);
    for (const reject of waiting) reject(new Error('upstream'));
    await waitFor(() => expect(container.querySelector('.hp-samples')).toBeNull());
    expect(screen.queryAllByRole('article')).toHaveLength(0);
    expect((container.querySelector('.hp-samples-none .hm-sample-link') as HTMLAnchorElement).getAttribute('href')).toBe('/r/9100904020?hero=beastmaster&lang=en');
  });

  it('inside DSH the reviews are the reader\'s own: no posters are asked for, and the link stays by the box', async () => {
    samplesReady();
    configureDota2AiRuntime({ surface: 'dsh' } as any);
    const { container } = home();
    await new Promise((r) => setTimeout(r, 20));
    expect(scoreboard).not.toHaveBeenCalled();
    expect(container.querySelector('.hp-samples')).toBeNull();
    expect(container.querySelector('.hm-status-row .hm-sample-link')).toBeTruthy();
    expect(container.querySelector('.hp-ways')).toBeNull();
  });
});

describe('the /developers route: ecosystem section and #ways-dsh redirect', () => {
  it('renders DeepSeek Harness, MCP, CLI, and HTTP directly on /developers without a collapsed fold', () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/developers']}>
        <DevelopersPage />
      </MemoryRouter>,
    );
    expect(container.querySelector('details.hp-ways')).toBeNull();
    const ways = container.querySelector('section.hm-ways#ways') as HTMLElement;
    expect(ways).toBeTruthy();
    expect(ways.querySelector('#ways-dsh')).toBeTruthy();
    expect(within(ways).getByRole('heading', { level: 2, name: 'Use it anywhere' })).toBeTruthy();
    expect(within(ways).getByRole('tab', { name: 'DeepSeek Harness' }).getAttribute('aria-selected')).toBe('true');
  });

  it('a pointer to #ways-dsh selects the DSH tab on /developers and redirects legacy /#ways-dsh links', async () => {
    samplesReady();
    home('/#ways-dsh');
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/developers?lang=en'));
    cleanup();

    window.history.replaceState(null, '', window.location.pathname);
    const { container } = render(
      <MemoryRouter initialEntries={['/developers']}>
        <DevelopersPage />
      </MemoryRouter>,
    );
    const ways = container.querySelector('section.hm-ways#ways') as HTMLElement;
    fireEvent.click(within(ways).getByRole('tab', { name: 'CLI' }));
    expect(within(ways).getByRole('tab', { name: 'CLI' }).getAttribute('aria-selected')).toBe('true');
    window.history.replaceState(null, '', '#ways-dsh');
    window.dispatchEvent(new Event('hashchange'));
    await waitFor(() => expect(within(ways).getByRole('tab', { name: 'DeepSeek Harness' }).getAttribute('aria-selected')).toBe('true'));
  });
});

describe('the home page for a player it remembers', () => {
  it('opens directly on their lazy personal cockpit with clean links to /patch and /developers', async () => {
    samplesReady();
    window.localStorage.setItem('dota2ai.coach.account', '86745912');
    const { container } = home();
    await waitFor(() => expect(recent).toHaveBeenCalledWith('86745912'));
    expect(container.querySelector('.hp-first')).toBeNull();
    expect(container.querySelector('.ck')).toBeTruthy();
    expect(container.querySelector('section.hm-ways#ways')).toBeNull();
    expect(container.querySelector('.st-agent-access a[href="/developers?lang=en"]')).toBeTruthy();
    expect(scoreboard).not.toHaveBeenCalled();
  });
});
