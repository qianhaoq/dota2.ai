// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { bindAccount, getUserState, toggleMidwayClear } from '../user/userStore';
import { heroFor, heroes } from './guide';
import { MidwayPage } from './MidwayPage';
import { MyRuns } from './MyRuns';
import { parseMyRuns, resetMyRunsForTests, unbeaten, type HeroRuns, type MyRun, type MyRuns as Runs } from './runsStore';
import { resetN5HeroesForTests } from './n5HeroesStore';

const START = 1_797_000_000;
const run = (id: string, hero: string, day: number, extra: Partial<MyRun> = {}): MyRun => ({
  id, hero, start: START + day * 86_400, duration: 2262, won: false, deaths: 8, party: 1, left: false, ...extra,
});
const per = (row: Partial<HeroRuns>): HeroRuns => ({
  runs: 0, wins: 0, losses: 0, unknown: 0, last: null, last_win: null, last_loss: null, first_win: null, ...row,
});
/** Axe: three losses. Lina: one loss. Sniper: lost, then won. Mars: one run with no result. */
const history: Runs = {
  runs: [
    run('9007', 'axe', 7, { duration: 1503, deaths: 11 }),
    run('9006', 'mars', 6, { won: null, deaths: null, duration: null, left: null }),
    run('9005', 'sniper', 5, { won: true, deaths: 0 }),
    run('9004', 'axe', 4, { left: true }),
    run('9003', 'lina', 3),
    run('9002', 'axe', 2),
    run('9001', 'sniper', 1),
  ],
  heroes: {
    axe: per({ runs: 3, losses: 3, last: START + 7 * 86_400, last_loss: '9007' }),
    lina: per({ runs: 1, losses: 1, last: START + 3 * 86_400, last_loss: '9003' }),
    sniper: per({ runs: 2, wins: 1, losses: 1, last: START + 5 * 86_400, last_win: '9005', last_loss: '9001', first_win: 2 }),
    mars: per({ runs: 1, unknown: 1, last: START + 6 * 86_400 }),
  },
  totals: { runs: 7, wins: 1, losses: 5, unknown: 1 },
  empty_hint: null,
  checked: '2026-12-19T17:00:00.000Z',
};
const none: Runs = { runs: [], heroes: {}, totals: { runs: 0, wins: 0, losses: 0, unknown: 0 }, empty_hint: 'private_or_no_runs', checked: history.checked };

const transport = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ code: 'failed' }, { status: 502 }));
// The N5 table of all heroes (#800) is a read of its own: it has its own mock, so the counts and the order
// of the requests the tests below state for the runs and the review stay exactly what they were.
const N5_ROUTE = '/api/pve/n5/heroes';
const noTable = async (_url: string, _init?: RequestInit) => Response.json({ n5: null });
const heroTable = vi.fn(noTable);
let reset: () => void;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetMyRunsForTests();
  resetN5HeroesForTests();
  heroTable.mockReset();
  heroTable.mockImplementation(noTable);
  reset = configureDota2AiRuntime({ apiFetch: (url: string, init?: RequestInit) => (url === N5_ROUTE ? heroTable(url, init) : transport(url, init)) });
});
afterEach(() => {
  cleanup();
  reset();
  transport.mockReset();
  localStorage.clear();
  sessionStorage.clear();
});

const onReview = vi.fn();
const onSelect = vi.fn();
const mount = (hero = 'axe', lang = 'zh') => render(
  <MemoryRouter initialEntries={['/pve?lang=' + lang]}><I18nProvider>
    <div className="mw"><MyRuns hero={heroFor(hero)!} collapsed={false} onReview={onReview} onSelect={onSelect} /></div>
  </I18nProvider></MemoryRouter>,
);
const urls = () => transport.mock.calls.map(c => c[0]);
const block = () => document.querySelector<HTMLElement>('.mw-mine')!;

describe('My runs on the event page (#794)', () => {
  it('asks for a friend code first and reads nothing until one is given', async () => {
    mount();
    expect(transport).not.toHaveBeenCalled();
    const input = screen.getByLabelText('好友码或个人资料链接');
    fireEvent.change(input, { target: { value: 'not an id' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('alert').textContent).toBe('这不是好友码或个人资料链接。');
    fireEvent.change(input, { target: { value: 'https://steamcommunity.com/id/somebody' } });
    expect(screen.queryByRole('alert')).toBeNull(); // typing again clears the complaint
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('alert').textContent).toContain('自定义的 Steam 链接读不出来');
    expect(getUserState().primaryAccountId).toBeNull();
    expect(transport).not.toHaveBeenCalled();

    transport.mockResolvedValueOnce(Response.json(history));
    fireEvent.change(input, { target: { value: 'https://www.opendota.com/players/12345678' } });
    fireEvent.submit(input.closest('form')!);
    expect(getUserState().primaryAccountId).toBe('12345678');
    await waitFor(() => expect(block().textContent).toContain('共 7 把 · 胜 1 · 负 5'));
    expect(urls()).toEqual(['/api/pve/players/12345678/runs']);
  });

  it('puts the heroes tried and not won with first, most losses first, and says the list has no difficulty', async () => {
    bindAccount('12345678');
    transport.mockResolvedValueOnce(Response.json(history));
    mount('axe');
    await waitFor(() => expect(document.querySelectorAll('.mw-mine-stuck li')).toHaveLength(2));
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.mw-mine-stuck li'));
    // Sniper has a win and Mars has no result at all: neither is "not won yet".
    expect(rows.map(li => li.querySelector('strong')!.textContent)).toEqual(['斧王', '莉娜']);
    expect(rows.map(li => li.querySelector('small')!.textContent)).toEqual(['0 胜 / 3 把', '0 胜 / 1 把']);
    expect(block().textContent).toContain('公开记录里没有难度，这里的胜局不一定是 N5。');
    expect(block().textContent).toContain('还有 ' + (heroes.length - 4) + ' 个英雄没打过');
    expect(getUserState().midwayN5).toBeUndefined(); // a listed win never ticks the N5 checklist

    fireEvent.click(within(rows[1]).getByRole('button', { name: '复盘最近输的一把 · 莉娜' }));
    expect(onReview).toHaveBeenLastCalledWith('9003', heroFor('lina'));
    fireEvent.click(rows[1].querySelector('.mw-mine-hero')!);
    expect(onSelect).toHaveBeenLastCalledWith(heroFor('lina'));
  });

  it('lists the selected hero’s runs with what the record has, and prints nothing for what it lacks', async () => {
    bindAccount('12345678');
    transport.mockResolvedValueOnce(Response.json(history));
    const view = mount('axe');
    await waitFor(() => expect(document.querySelectorAll('.mw-mine-run')).toHaveLength(3));
    const lines = Array.from(document.querySelectorAll<HTMLElement>('.mw-mine-run'));
    expect(lines.map(li => li.dataset.won)).toEqual(['false', 'false', 'false']);
    expect(lines[0].querySelector('.mw-mine-facts')!.textContent).toBe('25:03 · 阵亡 11');
    expect(lines[1].querySelector('.mw-mine-facts')!.textContent).toBe('37:42 · 阵亡 8 · 中途离开');
    fireEvent.click(within(lines[0]).getByRole('button', { name: '复盘这把 #9007' }));
    expect(onReview).toHaveBeenLastCalledWith('9007', heroFor('axe'));

    view.rerender(<MemoryRouter initialEntries={['/pve?lang=zh']}><I18nProvider>
      <div className="mw"><MyRuns hero={heroFor('mars')!} collapsed={false} onReview={onReview} onSelect={onSelect} /></div>
    </I18nProvider></MemoryRouter>);
    const mars = document.querySelector<HTMLElement>('.mw-mine-run')!;
    // No result, no length, no deaths: "unknown" and an empty line, never a loss, 0:00 or 0 deaths.
    expect(mars.dataset.won).toBe('unknown');
    expect(mars.querySelector('strong')!.textContent).toBe('未知');
    expect(mars.querySelector('.mw-mine-facts')!.textContent).toBe('');
    // A zero the record does give is printed.
    view.rerender(<MemoryRouter initialEntries={['/pve?lang=zh']}><I18nProvider>
      <div className="mw"><MyRuns hero={heroFor('sniper')!} collapsed={false} onReview={onReview} onSelect={onSelect} /></div>
    </I18nProvider></MemoryRouter>);
    expect(document.querySelector('.mw-mine-run[data-won=true] .mw-mine-facts')!.textContent).toBe('37:42 · 阵亡 0');
    expect(transport).toHaveBeenCalledTimes(1); // one read serves every hero
  });

  it('claims a win with every hero only when each one has a win on record', async () => {
    bindAccount('12345678');
    // Sniper has a win; Mars has one run with no result. No hero is "lost, not won yet", and Mars has no win either.
    const noLossOnly: Runs = {
      ...history, runs: history.runs.filter(r => r.hero === 'sniper' || r.hero === 'mars'),
      heroes: { sniper: history.heroes.sniper, mars: history.heroes.mars }, totals: { runs: 3, wins: 1, losses: 1, unknown: 1 },
    };
    transport.mockResolvedValueOnce(Response.json(noLossOnly));
    mount('sniper');
    await waitFor(() => expect(block().textContent).toContain('没有「输过但还没赢过」的英雄。另有 1 个英雄的对局没有胜负记录。'));
    expect(block().textContent).not.toContain('你打过的英雄都赢过');
    expect(document.querySelector('.mw-mine-stuck')).toBeNull();

    // Nothing but runs without a result: still no claim of a win.
    const allUnknown: Runs = {
      ...history, runs: history.runs.filter(r => r.hero === 'mars'), heroes: { mars: history.heroes.mars }, totals: { runs: 1, wins: 0, losses: 0, unknown: 1 },
    };
    transport.mockResolvedValueOnce(Response.json(allUnknown));
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(block().textContent).toContain('共 1 把 · 胜 0 · 负 0'));
    expect(block().textContent).not.toContain('你打过的英雄都赢过');
    expect(block().textContent).toContain('另有 1 个英雄的对局没有胜负记录');

    const allWon: Runs = {
      ...history, runs: history.runs.filter(r => r.hero === 'sniper'), heroes: { sniper: history.heroes.sniper }, totals: { runs: 2, wins: 1, losses: 1, unknown: 0 },
    };
    transport.mockResolvedValueOnce(Response.json(allWon));
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(block().textContent).toContain('你打过的英雄都赢过。'));
  });

  it('says so when the list holds only the newest runs of a hero', async () => {
    bindAccount('12345678');
    const capped: Runs = { ...history, heroes: { ...history.heroes, axe: { ...history.heroes.axe, runs: 9, losses: 9 } }, totals: { runs: 13, wins: 1, losses: 11, unknown: 1 } };
    transport.mockResolvedValueOnce(Response.json(capped));
    mount('axe');
    await waitFor(() => expect(document.querySelectorAll('.mw-mine-run')).toHaveLength(3));
    expect(block().textContent).toContain('斧王的 9 把');
    expect(block().textContent).toContain('只列出最近的 3 把。');
  });

  it('sets every player’s N5 rate with a hero beside the player’s own tally for it (#800)', async () => {
    const n5 = { checked: '2026-12-19T16:30:00.000Z', stale: false, data: {
      since: '2026-12-14', updated: '2026-12-19T16:21:20.765Z', runs: 20769,
      heroes: { axe: { runs: 3600, wins: 1834 }, sniper: { runs: 4534, wins: 2198 } }, // no row for Lina
    } };
    heroTable.mockImplementation(async () => Response.json({ n5 }));
    bindAccount('12345678');
    transport.mockResolvedValueOnce(Response.json(history));
    mount('axe');
    await waitFor(() => expect(document.querySelector('.mw-mine-n5')).toBeTruthy());
    expect(heroTable).toHaveBeenCalledTimes(1);
    const rows = [...document.querySelectorAll<HTMLElement>('.mw-mine-stuck li')];
    expect(rows.map(li => li.querySelector('strong')!.textContent)).toEqual(['斧王', '莉娜']);
    // Axe: the player's 0 of 3 beside every player's 51% at N5. Lina has no row: nothing is printed, not 0%.
    expect(rows[0].querySelector('.mw-mine-n5')!.textContent).toBe('N5 整体 51%');
    expect(rows[0].querySelector<HTMLElement>('.mw-mine-n5')!.title).toBe('这个英雄的 3,600 把 N5 里胜 1,834 把');
    expect(rows[1].querySelector('.mw-mine-n5')).toBeNull();
    const note = document.querySelector('.mw-mine-n5-note')!.textContent!;
    expect(note).toContain('所在队伍赢下的比例');
    expect(note).toContain('Midway Stats，2026-12-14 – 2026-12-19');
    expect(note).toContain('你自己上面的胜局不一定是 N5');
  });

  it('prints no N5 rate when the table is unreadable or old, and does not ask for it without a hero to set it against', async () => {
    bindAccount('12345678');
    transport.mockResolvedValueOnce(Response.json(history));
    mount('axe'); // the table answers { n5: null }
    await waitFor(() => expect(document.querySelectorAll('.mw-mine-stuck li')).toHaveLength(2));
    await waitFor(() => expect(heroTable).toHaveBeenCalledTimes(1));
    expect(document.querySelector('.mw-mine-n5')).toBeNull();
    expect(document.querySelector('.mw-mine-n5-note')).toBeNull();
    cleanup();

    // A table older than a day is not shown as today's rate.
    resetMyRunsForTests(); resetN5HeroesForTests();
    heroTable.mockImplementation(async () => Response.json({ n5: { checked: '2026-12-19T16:30:00.000Z', stale: true, data: {
      since: '2026-12-10', updated: '2026-12-15T16:21:20.765Z', runs: 9000, heroes: { axe: { runs: 3600, wins: 1834 } } } } }));
    transport.mockResolvedValueOnce(Response.json(history));
    mount('axe');
    await waitFor(() => expect(heroTable).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(document.querySelectorAll('.mw-mine-stuck li')).toHaveLength(2));
    expect(document.querySelector('.mw-mine-n5')).toBeNull();
    cleanup();

    // The read failing is the same as no table: the list is as it was.
    resetMyRunsForTests(); resetN5HeroesForTests();
    heroTable.mockImplementation(async () => Response.json({ code: 'failed' }, { status: 502 }));
    transport.mockResolvedValueOnce(Response.json(history));
    mount('axe');
    await waitFor(() => expect(heroTable).toHaveBeenCalledTimes(3));
    expect(document.querySelectorAll('.mw-mine-stuck li')).toHaveLength(2);
    expect(document.querySelector('.mw-mine-n5')).toBeNull();
    cleanup();

    // No hero lost-and-not-won, and no account at all: the table is not asked for.
    resetMyRunsForTests(); resetN5HeroesForTests(); heroTable.mockClear();
    const allWon: Runs = { ...history, runs: history.runs.filter(r => r.hero === 'sniper'), heroes: { sniper: history.heroes.sniper }, totals: { runs: 2, wins: 1, losses: 1, unknown: 0 } };
    transport.mockResolvedValueOnce(Response.json(allWon));
    mount('sniper');
    await waitFor(() => expect(block().textContent).toContain('你打过的英雄都赢过。'));
    expect(heroTable).not.toHaveBeenCalled();
  });

  it('asks for the N5 table again when a read ran out while the list is still on screen', async () => {
    const n5 = { checked: '2026-12-19T16:30:00.000Z', stale: false, data: {
      since: '2026-12-14', updated: '2026-12-19T16:21:20.765Z', runs: 20769, heroes: { axe: { runs: 3600, wins: 1834 } } } };
    // A failed read is kept for 40 ms here (a minute on the page): the first answer fails, the second is the table.
    resetN5HeroesForTests({ retry: 40, ttl: 60_000 });
    heroTable.mockImplementationOnce(async () => Response.json({ code: 'failed' }, { status: 502 }));
    heroTable.mockImplementation(async () => Response.json({ n5 }));
    bindAccount('12345678');
    transport.mockResolvedValueOnce(Response.json(history));
    mount('axe');
    await waitFor(() => expect(heroTable).toHaveBeenCalledTimes(1));
    expect(document.querySelector('.mw-mine-n5')).toBeNull();
    // Nothing else changes on the page: the retry comes from the store's own timer.
    await waitFor(() => expect(document.querySelector('.mw-mine-n5')?.textContent).toBe('N5 整体 51%'));
    expect(heroTable).toHaveBeenCalledTimes(2);
    // A good read is kept: no third request while it is fresh.
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(heroTable).toHaveBeenCalledTimes(2);
    cleanup();

    // A good read is refreshed when it runs out, and the timer stops with the list.
    resetMyRunsForTests(); resetN5HeroesForTests({ ttl: 40, retry: 40 }); heroTable.mockClear();
    transport.mockResolvedValueOnce(Response.json(history));
    mount('axe');
    await waitFor(() => expect(heroTable.mock.calls.length).toBeGreaterThanOrEqual(3));
    cleanup();
    const after = heroTable.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(heroTable.mock.calls.length).toBeLessThanOrEqual(after + 1); // at most a read already under way
    const settled = heroTable.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(heroTable.mock.calls.length).toBe(settled);
  });

  it('reads the N5 rate in English, Russian and Spanish', async () => {
    const n5 = { checked: '2026-12-19T16:30:00.000Z', stale: false, data: {
      since: '2026-12-14', updated: '2026-12-19T16:21:20.765Z', runs: 20769, heroes: { axe: { runs: 3600, wins: 1834 } } } };
    heroTable.mockImplementation(async () => Response.json({ n5 }));
    for (const [lang, text] of [['en', 'N5 overall 51%'], ['ru', 'N5 в целом 51%'], ['es', 'N5 en general 51 %']]) {
      resetMyRunsForTests();
      bindAccount('12345678');
      transport.mockResolvedValueOnce(Response.json(history));
      mount('axe', lang);
      await waitFor(() => expect(document.querySelector('.mw-mine-n5')?.textContent, lang).toBe(text));
      expect(document.querySelector('.mw-mine-n5-note')!.textContent, lang).toContain('Midway Stats');
      cleanup();
    }
  });

  it('takes a hero never won with to the coach, with the question about the reader\'s own record (#809)', async () => {
    bindAccount('12345678');
    const onAsk = vi.fn();
    transport.mockResolvedValueOnce(Response.json(history));
    render(<MemoryRouter initialEntries={['/pve?lang=zh']}><I18nProvider>
      <div className="mw"><MyRuns hero={heroFor('axe')!} collapsed={false} onReview={onReview} onSelect={onSelect} onAsk={onAsk} /></div>
    </I18nProvider></MemoryRouter>);
    await waitFor(() => expect(block().textContent).toContain('打过还没赢过'));
    fireEvent.click(screen.getByRole('button', { name: '问教练为什么 · ' + heroFor('lina')!.zh }));
    expect(onAsk).toHaveBeenLastCalledWith(heroFor('lina'));
    cleanup();

    // Without the callback (a host with no coach beside the list) there is no such button.
    resetMyRunsForTests();
    transport.mockResolvedValueOnce(Response.json(history));
    mount();
    await waitFor(() => expect(block().textContent).toContain('打过还没赢过'));
    expect(screen.queryByRole('button', { name: /问教练为什么/ })).toBeNull();
  });

  it('asks the coach from the page: the hero, the question and the bound account go with the request (#809)', async () => {
    bindAccount('12345678');
    const sent: { url: string; body: any }[] = [];
    transport.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === '/api/pve/players/12345678/runs') return Response.json(history);
      if (url === '/api/pve/chat') {
        sent.push({ url, body: JSON.parse(String(init?.body)) });
        return new Response([{ evidence: [{ kind: 'guide', label: '我的对局', detail: '莉娜 0/1' }] }, { text: '莉娜你打了 1 把，还没赢过。' }, { done: true }].map(f => 'data: ' + JSON.stringify(f) + '\n\n').join(''),
          { headers: { 'Content-Type': 'text/event-stream' } });
      }
      return Response.json({ code: 'failed' }, { status: 502 });
    });
    render(<MemoryRouter initialEntries={['/pve?lang=zh&hero=axe&tab=review']}><I18nProvider><MidwayPage /></I18nProvider></MemoryRouter>);
    await waitFor(() => expect(block().textContent).toContain('打过还没赢过'));
    fireEvent.click(screen.getByRole('button', { name: '问教练为什么 · ' + heroFor('lina')!.zh }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ hero: 'lina', mode: 'ask', lang: 'zh', account: '12345678' });
    expect(sent[0].body.question).toContain('我自己用这个英雄的对局记录');
    expect(sent[0].body.run).toBeUndefined();
    // Asked once: the answer arriving does not ask again.
    await waitFor(() => expect(document.querySelector('.mw-history article')).not.toBeNull());
    expect(sent).toHaveLength(1);
  });

  it('offers the question about the reader\'s record only with an account bound (#809)', async () => {
    const page = () => render(<MemoryRouter initialEntries={['/pve?lang=zh&hero=axe&tab=ask']}><I18nProvider><MidwayPage /></I18nProvider></MemoryRouter>);
    page();
    expect(screen.queryByRole('button', { name: '我这个英雄的战绩' })).toBeNull();
    cleanup();
    bindAccount('12345678');
    transport.mockResolvedValue(Response.json(history));
    page();
    expect(screen.getByRole('button', { name: '我这个英雄的战绩' })).toBeTruthy();
  });

  it('sends the N5 checklist with a question once something is ticked, and offers "which hero next" (#812)', async () => {
    const sent: any[] = [];
    transport.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url !== '/api/pve/chat') return Response.json({ code: 'failed' }, { status: 502 });
      sent.push(JSON.parse(String(init?.body)));
      return new Response([{ evidence: [{ kind: 'reported', label: '全英雄挑战 · 2/31', detail: '未标记 · 莉娜' }] }, { text: '还有 29 个没标记。' }, { done: true }].map(f => 'data: ' + JSON.stringify(f) + '\n\n').join(''),
        { headers: { 'Content-Type': 'text/event-stream' } });
    });
    const page = () => render(<MemoryRouter initialEntries={['/pve?lang=zh&hero=lina&tab=ask']}><I18nProvider><MidwayPage /></I18nProvider></MemoryRouter>);
    const askBox = () => document.querySelector<HTMLTextAreaElement>('.mw-talk form textarea')!;

    // Nothing ticked: no chip, and the question says nothing of a checklist (not "none cleared").
    page();
    expect(screen.queryByRole('button', { name: '还没通关的先打哪个' })).toBeNull();
    fireEvent.change(askBox(), { target: { value: '莉娜开局选什么？' } });
    fireEvent.submit(askBox().closest('form')!);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect('cleared' in sent[0]).toBe(false);
    cleanup();

    // Two ticked: the keys go with the question, and the chip asks about the rest.
    toggleMidwayClear(heroFor('sniper')!.id);
    toggleMidwayClear(heroFor('axe')!.id);
    page();
    fireEvent.click(screen.getByRole('button', { name: '还没通关的先打哪个' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect([...sent[1].cleared].sort()).toEqual(['axe', 'sniper']);
    expect(sent[1].question).toContain('我的 N5 清单');
    expect(sent[1].account).toBeUndefined(); // no account is needed for the checklist
    cleanup();

    // Everything ticked: nothing left to choose between.
    for (const h of heroes) if (h.key !== 'sniper' && h.key !== 'axe') toggleMidwayClear(h.id);
    page();
    expect(screen.queryByRole('button', { name: '还没通关的先打哪个' })).toBeNull();
  });

  it('tells an empty list from a list that could not be read', async () => {
    bindAccount('12345678');
    transport.mockResolvedValueOnce(Response.json(none));
    mount();
    await waitFor(() => expect(block().textContent).toContain('没有读到迷乱奇境的对局'));
    expect(block().textContent).toContain('公开比赛数据');
    expect(block().textContent).not.toMatch(/共 0 把|打过还没赢过/);

    // A host that answers something else (an older site, a panel without the route) is "unavailable", not "no runs".
    for (const [answer, text] of [
      [Response.json({ code: 'runs_unavailable' }, { status: 502 }), '暂时读不到你的对局。'],
      [Response.json({ code: 'rate_limited', retryAfterSec: 30 }, { status: 429 }), '请求频繁，请稍后重试。'],
      [Response.json({ runs: 'x' }), '暂时读不到你的对局。'],
      [new Response('<html>', { status: 200 }), '暂时读不到你的对局。'],
    ] as const) {
      transport.mockResolvedValueOnce(answer);
      fireEvent.click(screen.getByRole('button', { name: '刷新' }));
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(text));
      expect(block().textContent).not.toContain('没有读到迷乱奇境的对局');
    }
    transport.mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(6));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('暂时读不到你的对局。'));
  });

  it.each([
    ['en', '7 runs · 1 won · 5 lost', 'Played, not won yet', '0 won of 3'],
    ['ru', 'Забегов: 7 · побед: 1 · поражений: 5', 'Играл, но ещё не побеждал', 'побед: 0 из 3'],
    ['es', '7 partidas · 1 ganadas · 5 perdidas', 'Jugados sin victoria', '0 de 3 ganadas'],
  ])('reads the same in %s', async (lang, summary, title, tally) => {
    bindAccount('12345678');
    transport.mockResolvedValueOnce(Response.json(history));
    mount('axe', lang);
    await waitFor(() => expect(block().textContent).toContain(summary));
    expect(block().textContent).toContain(title);
    expect(block().querySelector('.mw-mine-stuck small')!.textContent).toBe(tally);
  });

  it('refuses a list that is not the shape it shows', () => {
    expect(parseMyRuns(history)).toBe(history);
    expect(parseMyRuns(none)).toBe(none);
    for (const bad of [
      null, [], { runs: [] }, { ...history, totals: null }, { ...history, runs: [{ ...history.runs[0], hero: 'antimage' }] },
      { ...history, runs: [{ ...history.runs[0], id: 9007 }] }, { ...history, runs: [{ ...history.runs[0], won: 0 }] },
      { ...history, runs: [{ ...history.runs[0], deaths: -1 }] }, { ...history, heroes: { axe: { runs: 3 } } },
      { ...history, heroes: { nobody: history.heroes.axe } }, { ...history, totals: { runs: '7', wins: 1, losses: 5, unknown: 1 } },
    ]) expect(parseMyRuns(bad)).toBeNull();
    expect(unbeaten(history).map(x => x.key)).toEqual(['axe', 'lina']);
    expect(unbeaten(none)).toEqual([]);
  });
});

describe('My runs inside the event page', () => {
  const page = (query: string) => render(
    <MemoryRouter initialEntries={['/pve?' + query]}><I18nProvider><MidwayPage /></I18nProvider></MemoryRouter>,
  );
  const tile = (name: string) => Array.from(document.querySelectorAll<HTMLElement>('.mw-pick .mw-tile'))
    .find(t => t.querySelector('.mw-tile-name')!.textContent === name)!;

  it('makes no account or player-runs request for a visitor with no account', () => {
    page('lang=zh&hero=axe&tab=review');
    expect(urls().filter(u => u.includes('/players/'))).toEqual([]);
    expect(document.querySelector('.mw-tally')).toBeNull();
  });

  it('stays out of the desktop panel, whose host does not serve the list', () => {
    reset();
    reset = configureDota2AiRuntime({ surface: 'dsh', apiFetch: transport });
    bindAccount('12345678');
    page('lang=zh&hero=axe&tab=review');
    expect(document.querySelector('.mw-mine')).toBeNull();
    expect(document.querySelector('.mw-tally')).toBeNull();
    expect(urls().filter(u => u.includes('/players/'))).toEqual([]);
  });

  it('badges the heroes not won with yet on the roster, except one already marked as an N5 clear', async () => {
    bindAccount('12345678');
    toggleMidwayClear(heroFor('lina')!.id);
    transport.mockImplementation(async (url: string) => url === '/api/pve/players/12345678/runs'
      ? Response.json(history) : Response.json({ code: 'failed' }, { status: 502 }));
    page('lang=zh&hero=sniper');
    await waitFor(() => expect(tile('斧王').querySelector('.mw-tally')).not.toBeNull());
    expect(tile('斧王').querySelector('.mw-tally')!.textContent).toBe('0/30 胜 / 3 把'); // the figure, then the same for a screen reader
    expect(tile('斧王').querySelector('.mw-tally [aria-hidden]')!.textContent).toBe('0/3');
    expect(tile('莉娜').querySelector('.mw-tally')).toBeNull(); // the player's own tick outranks the public list
    expect(tile('狙击手').querySelector('.mw-tally')).toBeNull(); // has a win
    expect(tile('玛尔斯').querySelector('.mw-tally')).toBeNull(); // one run, no result
    expect(document.querySelectorAll('.mw-tally')).toHaveLength(1);
  });

  it('goes from a lost run to its review with the match and the hero filled in', async () => {
    bindAccount('12345678');
    transport.mockImplementation(async (url: string) => url === '/api/pve/players/12345678/runs'
      ? Response.json(history) : Response.json({ code: 'failed' }, { status: 502 }));
    page('lang=zh&hero=sniper&tab=review');
    await waitFor(() => expect(document.querySelectorAll('.mw-mine-stuck li')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: '复盘最近输的一把 · 斧王' }));
    await waitFor(() => expect(urls()).toContain('/api/pve/matches/9007?lang=zh'));
    expect(tile('斧王').getAttribute('aria-pressed')).toBe('true');
    // With a run open the list folds away so the review is not pushed down the page.
    await waitFor(() => expect((document.querySelector('.mw-mine') as HTMLDetailsElement).open).toBe(false));
  });
});
