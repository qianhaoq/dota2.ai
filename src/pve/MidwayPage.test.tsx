// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { bindAccount, clearLocalIdentity, exportUserData, getUserState, importUserData, toggleMidwayClear } from '../user/userStore';
import { guideFor, heroes, tactics } from './guide';
import { MIDWAY } from '../../lib/agent/midway/event.js';
import { T } from './ui';
import { MidwayPage } from './MidwayPage';

const id = '9139904700';
const record = {
  id, win: true, difficulty: null, parsed: true, duration: 2262, canSupplement: true,
  players: ['axe', 'sniper', 'lina', 'mars'].map(hero => ({
    hero, level: 27, deaths: hero === 'sniper' ? 8 : null, spent: null, items: null, skills: null,
    fights: hero === 'sniper' ? [{ boss: '科里奥克奇', dealt: 63873, taken: null, deaths: [2117] }] : null,
    purchases: null, souvenirs: null,
  })),
};
const advice = '天黑先跟灯走。';
const sendFrames = (frames: object[]) => new Response([...frames, { done: true }].map(f => 'data: ' + JSON.stringify(f) + '\n\n').join(''),
  { headers: { 'Content-Type': 'text/event-stream' } });
const reply = () => sendFrames([{ evidence: [{ kind: 'guide', label: '安可', detail: '先找灯。' }] }, { text: advice }]);
const transport = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ code: 'failed' }, { status: 502 }));
let reset: () => void;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  reset = configureDota2AiRuntime({ apiFetch: transport });
});
afterEach(() => {
  cleanup();
  reset();
  transport.mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

const mount = (query = 'lang=zh') => render(
  <MemoryRouter initialEntries={['/pve?' + query]}><I18nProvider><MidwayPage /></I18nProvider></MemoryRouter>,
);
const element = (s: string) => {
  const node = document.querySelector<HTMLElement>(s);
  if (!node) throw new Error('No element matching ' + s);
  return node;
};
const body = (n: number) => JSON.parse(transport.mock.calls[n][1]!.body as string);
const change = (s: string, value: string) => fireEvent.change(element(s), { target: { value } });
const tab = (name: string) => fireEvent.click(within(element('.mw-tabs')).getByText(name));
const roster = () => Array.from(document.querySelectorAll<HTMLElement>('.mw-pick .mw-tile'));
const team = () => Array.from(document.querySelectorAll<HTMLElement>('.mw-team .mw-tile'));

describe('Midway of Madness', () => {
  it('loads the banner from the public site inside a desktop panel', () => {
    reset = configureDota2AiRuntime({ surface: 'dsh', apiFetch: transport });
    mount();
    expect(element('.mw-banner img').getAttribute('src')).toBe('https://dota2.ai/midway-22899be7.png');
  });

  it.each(['en', 'zh', 'ru', 'es'] as const)('opens a shareable localized hero guide in %s without an API call', lang => {
    mount('hero=axe&lang=' + lang);
    const guide = guideFor('axe', lang)!;
    expect(screen.getByRole('heading', { name: MIDWAY.title[lang] })).toBeTruthy();
    expect(element('.mw-banner img').getAttribute('src')).toBe('/midway-22899be7.png');
    expect(element('.mw-hero h2').textContent).toBe(guide.hero);
    expect(element('.mw-choices').textContent).toContain(guide.alternate);
    expect(element('.mw-build').textContent).toContain(guide.parts.join(' + '));
    expect(element('.mw-boss').textContent).toContain(guide.boss);
    expect(roster()).toHaveLength(heroes.length);
    fireEvent.click(element('.mw-stage-switch button:last-child'));
    expect(element('.mw-stages').textContent).toContain(tactics.encore[lang]);
    expect(transport).not.toHaveBeenCalled();
  });

  it('filters by nickname or role, marks a clear and moves on to an uncleared hero', () => {
    mount('hero=axe&lang=zh');
    change('.mw-roster .mw-search input', '火枪');
    expect(roster()).toHaveLength(1);
    fireEvent.keyDown(element('.mw-roster .mw-search input'), { key: 'Enter' });
    expect(element('.mw-hero h2').textContent).toBe(guideFor('sniper', 'zh')!.hero);
    fireEvent.click(element('.mw-mark'));
    expect(getUserState().midwayN5).toEqual([35]);
    expect(element('.mw-progress progress').getAttribute('value')).toBe('1');
    fireEvent.click(element('.mw-check input'));
    expect(roster()).toHaveLength(0);
    fireEvent.click(screen.getByText(T.next.zh));
    expect(element('.mw-mark').getAttribute('aria-pressed')).toBe('false');
    change('.mw-roster .mw-search input', '');
    change('.mw-filters select', 'damage');
    expect(roster()).toHaveLength(heroes.filter(h => h.role === 'damage' && h.id !== 35).length);
    expect(transport).not.toHaveBeenCalled();
  });

  it('looks up antique recipes by a component in the current language or English', () => {
    mount('lang=zh&hero=sniper');
    fireEvent.click(element('.mw-recipes summary'));
    expect(document.querySelectorAll('.mw-recipes dt')).toHaveLength(12);
    for (const term of ['魔龙枪', 'Dragon Lance']) {
      change('.mw-recipes input', term);
      expect(element('.mw-recipes dl').textContent).toContain('弩炮');
      expect(element('.mw-recipes dl').textContent).toContain('魔力箭袋 + 魔龙枪');
    }
    change('.mw-recipes input', 'nonexistent');
    expect(element('.mw-recipes [role=status]').textContent).toContain('没有找到');
    expect(transport).not.toHaveBeenCalled();
  });

  it('compares legal rolls, shares only guide options and carries the selection into an explicit question', async () => {
    transport.mockResolvedValueOnce(reply());
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      mount('hero=sniper&lang=zh&roll=gatling_core,constructor,frosty_locket&tab=guide&match=' + id);
      const roll = within(element('.mw-roll'));
      expect(roll.getAllByRole('checkbox')).toHaveLength(16);
      expect(roll.getAllByRole('checkbox', { checked: true })).toHaveLength(1);
      fireEvent.click(roll.getByText('扎茹吉娜披风'));
      expect(element('.mw-roll').textContent).toContain('移动会清空攻速层数');
      expect(element('.mw-roll').textContent).toContain('普攻叠移速和闪避');
      fireEvent.click(roll.getByRole('button', { name: /扩展池/ }));
      expect(roll.getByRole('checkbox', { name: '独轮车' })).toBeTruthy();
      expect(roll.queryByRole('checkbox', { name: '弹鼓' })).toBeNull();
      fireEvent.click(screen.getByText(T.share.zh));
      expect([...new URL(writeText.mock.calls[0][0]).searchParams.entries()]).toEqual([
        ['hero', 'sniper'], ['lang', 'zh'], ['roll', 'gatling_core,tailwind'],
      ]);
      fireEvent.click(roll.getByText('带着选择去提问'));
      expect(transport).not.toHaveBeenCalled();
      fireEvent.submit(element('.mw-talk form'));
      await screen.findByText(advice);
      expect(body(0).roll).toEqual(['gatling_core', 'tailwind']);
      expect(body(0).run).toBeUndefined();
      fireEvent.click(roster()[0]);
      tab(T.guide.zh);
      expect(document.querySelectorAll('.mw-roll input:checked')).toHaveLength(0);
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('keeps progress locally for guests and merges it through export without losing other account state', () => {
    toggleMidwayClear(35);
    expect(getUserState().tier).toBe('guest');
    const snapshot = exportUserData();
    expect(snapshot.midwayN5).toEqual([35]);
    toggleMidwayClear(35);
    expect(getUserState().midwayN5).toBeUndefined();
    bindAccount('12345678');
    toggleMidwayClear(2);
    importUserData({ ...snapshot, midwayN5: [35, '35', 9999, -1, 2, 35, null] });
    expect(getUserState()).toMatchObject({ primaryAccountId: '12345678', midwayN5: [2, 35] });
    clearLocalIdentity();
    expect(getUserState().midwayN5).toBeUndefined();
  });

  it('does not infer a player or mark N5 from a win. Only an explicit click looks up souvenirs', async () => {
    transport.mockResolvedValueOnce(Response.json(record)).mockResolvedValueOnce(Response.json(record));
    mount('lang=zh&match=' + id + '&tab=guide');
    expect(transport).not.toHaveBeenCalled();
    tab(T.review.zh);
    await waitFor(() => expect(team()).toHaveLength(4));
    expect(document.querySelector('.mw-review .mw-talk')).toBeNull();
    expect(getUserState().midwayN5).toBeUndefined();
    expect(transport.mock.calls[0][0]).toBe('/api/pve/matches/' + id + '?lang=zh');
    fireEvent.click(team()[1]);
    expect(element('.mw-record').textContent).toMatch(/63,?873/);
    expect(element('.mw-record').textContent).toContain('35:17');
    expect((element('.mw-notepad select') as HTMLSelectElement).value).toBe('');
    fireEvent.click(element('.mw-supplement button'));
    await waitFor(() => expect(document.querySelector('.mw-supplement')).toBeNull());
    expect(transport.mock.calls[1][0]).toBe('/api/pve/matches/' + id + '?lang=zh&souvenirs=1');
    change('.mw-notepad textarea', '狙击手自述');
    fireEvent.click(team()[0]);
    expect((element('.mw-notepad textarea') as HTMLTextAreaElement).value).toBe('');
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('connects an attributed souvenir to the local guide and keeps notes and stage advice on return', async () => {
    transport.mockResolvedValueOnce(Response.json(record)).mockResolvedValueOnce(Response.json({
      ...record, players: record.players.map(p => p.hero === 'sniper'
        ? { ...p, souvenirs: [{ key: 'drum_magazine', name: '弹鼓', time: 19 }] } : p),
    }));
    mount('lang=zh&hero=sniper&match=' + id);
    await waitFor(() => expect(team()).toHaveLength(4));
    change('.mw-notepad textarea', '灯圈太快');
    change('.mw-notepad label:nth-child(2) select', 'encore');
    expect(element('.mw-stage-advice').textContent).toContain(tactics.encore.zh);
    expect(element('.mw-stage-advice').textContent).toContain(guideFor('sniper', 'zh')!.boss);
    fireEvent.click(element('.mw-supplement button'));
    await screen.findByText('带入攻略对比');
    expect(element('.mw-loadout').textContent).toContain('弹鼓');
    fireEvent.click(element('.mw-loadout button'));
    expect(within(element('.mw-roll')).getByRole('checkbox', { checked: true, name: '弹鼓' })).toBeTruthy();
    tab(T.review.zh);
    expect((element('.mw-notepad textarea') as HTMLTextAreaElement).value).toBe('灯圈太快');
    fireEvent.click(team()[0]);
    expect(element('.mw-player-log').textContent).toContain('缺少首领战日志');
    expect(document.querySelector('.mw-loadout')).toBeNull();
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('retries a rejected ID once and keeps unparsed imports free of automatic parse requests', async () => {
    transport.mockResolvedValueOnce(Response.json({ code: 'not_midway' }, { status: 422 }))
      .mockResolvedValueOnce(Response.json({ ...record, parsed: false }))
      .mockResolvedValueOnce(Response.json({ status: 'pending' }));
    mount('lang=zh&tab=review');
    change('.mw-import input', 'https://www.opendota.com/matches/' + id);
    fireEvent.submit(element('.mw-import'));
    await screen.findByRole('alert');
    expect(transport).toHaveBeenCalledTimes(1);
    fireEvent.submit(element('.mw-import'));
    await waitFor(() => expect(team()).toHaveLength(4));
    expect(transport).toHaveBeenCalledTimes(2);
    fireEvent.click(element('.mw-parse button'));
    await waitFor(() => expect(element('.mw-parse').textContent).toContain('已申请解析'));
    expect(transport.mock.calls[2][0]).toBe('/api/review/' + id + '/parse-request');
    expect(transport.mock.calls[2][1]?.method).toBe('POST');
  });

  it('runs a notes-only review and keeps the account of the attempt out of storage', async () => {
    transport.mockResolvedValueOnce(reply());
    mount('lang=zh&tab=review&hero=axe');
    expect(document.querySelector('.mw-review .mw-talk')).toBeNull();
    change('.mw-notepad textarea', '我在安可时被撞');
    change('.mw-notepad select', 'N5');
    expect(transport).not.toHaveBeenCalled();
    fireEvent.submit(element('.mw-review .mw-talk form'));
    await screen.findByText(advice);
    expect(body(0)).toMatchObject({
      hero: 'axe', lang: 'zh', mode: 'review', run: { id: null, notes: '我在安可时被撞', difficulty: 'N5' },
    });
    expect(JSON.stringify(localStorage)).not.toContain('我在安可时被撞');
  });

  it('answers quick questions offline, renders checked replies and resets history on hero switch', async () => {
    transport.mockResolvedValueOnce(reply()).mockResolvedValueOnce(sendFrames([{ text: 'UNVERIFIED' }]));
    mount('lang=zh&tab=ask');
    fireEvent.click(element('.mw-faq summary'));
    expect(element('.mw-faq details[open] p').textContent).toContain(guideFor('sniper', 'zh')!.opening);
    expect(transport).not.toHaveBeenCalled();
    change('.mw-talk textarea', '我该怎么站？');
    fireEvent.submit(element('.mw-talk form'));
    await screen.findByText(advice);
    expect(element('.mw-ref').textContent).toContain('先找灯。');
    change('.mw-talk textarea', '然后呢？');
    fireEvent.submit(element('.mw-talk form'));
    await screen.findByRole('alert');
    expect(body(1).history).toEqual([{ q: '我该怎么站？', a: advice }]);
    expect(screen.queryByText('UNVERIFIED')).toBeNull();
    fireEvent.click(roster()[0]);
    expect(screen.queryByText(advice)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('aborts an inflight question on hero switch', async () => {
    transport.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    mount('lang=zh&tab=ask');
    change('.mw-talk textarea', '怎么打？');
    fireEvent.submit(element('.mw-talk form'));
    await waitFor(() => expect(transport).toHaveBeenCalledOnce());
    fireEvent.click(roster()[0]);
    expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('requests a wider search only on click and sends nothing beyond the selected hero and language', async () => {
    const feed = { hero: 'sniper', stats: null, valve: null, videos: null, guides: null, canSearch: true };
    transport.mockResolvedValueOnce(Response.json(feed)).mockResolvedValueOnce(Response.json({
      ...feed, guides: { stale: false, checked: '2026-12-13T01:00:00Z', data: [
        { title: '木偶王打法', date: '2026-12-12', url: 'https://www.youtube.com/watch?v=IPYsch6cb00' },
      ] },
    }));
    mount('lang=zh&tab=updates');
    await waitFor(() => expect(document.querySelector('.mw-updates .mw-primary')).toBeTruthy());
    expect(transport.mock.calls[0][0]).toBe('/api/pve/updates/sniper?lang=zh');
    expect(transport.mock.calls[0][1]?.body).toBeUndefined();
    fireEvent.click(element('.mw-updates .mw-primary'));
    await screen.findByText('木偶王打法');
    expect(transport.mock.calls[1][1]?.method).toBe('POST');
    expect(body(1)).toEqual({});
  });

  it('checks the result and hero on opening a community clear, without treating a clear as N5', async () => {
    const clears = { checked: '2026-12-13T01:00:00Z', stale: false,
      data: [{ id, start: 1797148796, duration: 2262, items: ['dc_ballista'] }] };
    transport.mockResolvedValueOnce(Response.json({ hero: 'sniper', canSearch: false, clears }))
      .mockResolvedValueOnce(Response.json({ ...record, win: null }));
    mount('lang=zh&hero=sniper&tab=updates');
    await screen.findByText('#' + id);
    expect(element('.mw-clears').textContent).toContain('难度未知');
    expect(element('.mw-clears').textContent).toContain('弩炮');
    const search = new URL((element('.mw-source-links a[href*="bilibili"]') as HTMLAnchorElement).href);
    expect(search.searchParams.get('keyword')).toContain('N5 狙击手');
    fireEvent.click(element('.mw-clears a'));
    await screen.findByRole('alert');
    expect(element('.mw-error').textContent).toContain('未能证实');
    expect(document.querySelector('.mw-review .mw-record')).toBeNull();
    expect(getUserState().midwayN5).toBeUndefined();
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('flags a Valve notice newer than the editorial snapshot', async () => {
    transport.mockResolvedValueOnce(Response.json({
      hero: 'sniper', canSearch: false,
      valve: { stale: false, checked: '2026-12-14T14:00:00Z', data: [
        { title: '迷乱奇境更新', date: '2026-12-14', url: 'https://store.steampowered.com/news/app/570/view/689775938650508005' },
      ] },
    }));
    mount('lang=zh&tab=updates');
    await screen.findByText(/攻略核对后/);
    expect(element('.mw-updates .mw-ref a').textContent).toContain('2026-12-14');
  });
});
