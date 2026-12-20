// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { bindAccount, clearLocalIdentity, exportUserData, getUserState, importUserData, toggleMidwayClear } from '../user/userStore';
import { CHECKED_ON, catalog, choicesFor, clearsFor, drillFor, exchange, guideFor, heroes, labels, souvenirFor, tactics } from './guide';
import { MIDWAY } from '../../lib/agent/midway/event.js';
import { battlesFor, equipmentRecord } from './combat';
import { T } from './ui';
import { resetN5HeroesForTests } from './n5HeroesStore';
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
  resetN5HeroesForTests();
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
    for (const sel of ['.mw-choices', '.mw-build', '.mw-skill']) {
      expect(element(sel + ' .mw-art').style.backgroundImage).toContain('https://dota2.ai/midway-icons-');
    }
  });

  it.each(['en', 'zh', 'ru', 'es'] as const)('opens a shareable localized hero guide in %s without an API call', lang => {
    mount('hero=axe&lang=' + lang);
    const guide = guideFor('axe', lang)!;
    expect(screen.getByRole('heading', { name: MIDWAY.title[lang] })).toBeTruthy();
    expect(element('.mw-banner img').getAttribute('src')).toBe('/midway-22899be7.png');
    expect(element('.mw-hero h2').textContent).toBe(guide.hero);
    expect(element('.mw-hero .mw-opener').textContent).toBe(guide.challenge);
    expect(element('.mw-skill-plan').textContent).toBe(guide.skillPlan);
    expect(element('.mw-choices p:not([hidden])').textContent).toBe(guide.opening);
    expect(element('.mw-choices').textContent).toContain(guide.alternate);
    fireEvent.click(element('.mw-pair button[aria-pressed=false]'));
    expect(element('.mw-choices p:not([hidden])').textContent).toBe(guide.alternate);
    expect(element('.mw-choices p[hidden]').textContent).toBe(guide.opening);
    expect(element('.mw-pair button[aria-pressed=true] strong').textContent).toBe(guide.pivot);
    expect(document.querySelectorAll('.mw-roll input:checked')).toHaveLength(0);
    expect(element('.mw-examples').hasAttribute('open')).toBe(false);
    expect(element('.mw-practice').hasAttribute('open')).toBe(false);
    expect(element('.mw-build').textContent).toContain(guide.parts.join(' + '));
    expect(element('.mw-boss').textContent).toContain(guide.boss);
    expect(roster()).toHaveLength(heroes.length);
    fireEvent.click(element('.mw-stage-switch button:last-child'));
    expect(element('.mw-stages').textContent).toContain(tactics.encore[lang]);
    expect(transport).not.toHaveBeenCalled();
  });

  it('starts on a rolled alternate, without changing the souvenir in the documented win', () => {
    mount('lang=zh&hero=sniper&roll=drum_magazine');
    expect(element('.mw-choices p:not([hidden])').textContent).toBe(guideFor('sniper', 'zh')!.alternate);
    expect(element('.mw-pair button[aria-pressed=true] .mw-art').dataset.icon).toBe('s-drum_magazine');
    expect(element('.mw-examples').hasAttribute('open')).toBe(true);
    expect(element('.mw-case-route').textContent).toContain('与你勾选的不同');
    expect(element('.mw-case-pick button[aria-pressed=true]').textContent).toBe('训练瞄准镜');
    fireEvent.click(roster().find(tile => tile.textContent?.includes('斧王'))!);
    expect(element('.mw-choices p:not([hidden])').textContent).toBe(guideFor('axe', 'zh')!.opening);
    expect(element('.mw-examples').hasAttribute('open')).toBe(false);
    expect(transport).not.toHaveBeenCalled();
  });

  it('opens the exact cumulative budget from the route and preserves the original guide and all rules', () => {
    mount('lang=zh&hero=sniper&goal=fortune&points=7');
    fireEvent.click(element('.mw-early-plan li:nth-child(4) button'));
    expect(element('.mw-plan-result').textContent).toContain('26 / 26');
    expect(element('.mw-allocation li:last-child summary').textContent).toContain('商店');
    expect(element('.mw-goals button[aria-pressed=true]').textContent).toBe(exchange.goals.balanced.zh);
    for (const lesson of Object.values(exchange.lessons)) {
      const trigger = within(element('.mw-playbook')).getByText(lesson.title.zh);
      expect(trigger.closest('details')?.textContent).toContain(lesson.body.zh);
    }
    expect(element('.mw-playbook .mw-case-route').textContent).toContain('2:41 攻击之爪');
    expect(element('.mw-playbook .mw-skill-plan').textContent).toBe(guideFor('sniper', 'zh')!.skillPlan);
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
    expect(element('.mw-faq details[open] p').textContent).toContain(guideFor('legion_commander', 'zh')!.opening);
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
    const feed = { hero: 'legion_commander', stats: null, valve: null, videos: null, guides: null, canSearch: true };
    transport.mockResolvedValueOnce(Response.json(feed)).mockResolvedValueOnce(Response.json({
      ...feed, guides: { stale: false, checked: '2026-12-13T01:00:00Z', data: [
        { title: '木偶王打法', date: '2026-12-12', url: 'https://www.youtube.com/watch?v=IPYsch6cb00' },
      ] },
    }));
    mount('lang=zh&tab=updates');
    await waitFor(() => expect(document.querySelector('.mw-updates .mw-primary')).toBeTruthy());
    expect(transport.mock.calls[0][0]).toBe('/api/pve/updates/legion_commander?lang=zh');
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
    const dayAfter = new Date(Date.parse(CHECKED_ON) + 86_400_000).toISOString().slice(0, 10);
    transport.mockResolvedValueOnce(Response.json({
      hero: 'legion_commander', canSearch: false,
      valve: { stale: false, checked: dayAfter + 'T14:00:00Z', data: [
        { title: '迷乱奇境更新', date: dayAfter, url: 'https://store.steampowered.com/news/app/570/view/689775938650508005' },
      ] },
    }));
    mount('lang=zh&tab=updates');
    await screen.findByText(/攻略核对后/);
    expect(element('.mw-updates .mw-ref a').textContent).toContain(dayAfter);
  });

  it('keeps an already covered notice in the feed without a stale-guide warning', async () => {
    transport.mockResolvedValueOnce(Response.json({
      hero: 'legion_commander', canSearch: false,
      valve: { stale: false, checked: '2026-12-14T14:00:00Z', data: [
        { title: '迷乱奇境更新', date: '2026-12-14', url: 'https://store.steampowered.com/news/app/570/view/689775938650508005' },
      ] },
    }));
    mount('lang=zh&tab=updates');
    await screen.findByText('迷乱奇境更新');
    expect(element('.mw-updates .mw-article time').textContent).toBe('2026-12-14');
    expect(screen.queryByText(/攻略核对后/)).toBeNull();
  });
});

describe('Midway N5 practice', () => {
  it('combines the learning tier with nickname, role and local progress', () => {
    mount('lang=zh&hero=sniper');
    const tiers = () => Array.from(document.querySelectorAll('.mw-tier-pick small'), n => Number(n.textContent));
    expect(tiers()).toEqual([31, 7, 18, 6]);
    fireEvent.click(element('.mw-tier-pick button:nth-child(2)'));
    expect(roster()).toHaveLength(7);
    expect(roster().every(tile => tile.title.includes('易上手'))).toBe(true);
    change('.mw-roster .mw-search input', '火枪');
    expect(tiers()).toEqual([1, 0, 1, 0]);
    expect(roster()).toHaveLength(0);
    fireEvent.click(element('.mw-tier-pick button:nth-child(3)'));
    expect(roster()).toHaveLength(1);
    const other = heroes.find(h => h.role !== 'damage')!;
    change('.mw-filters select', other.role);
    expect(tiers()).toEqual([0, 0, 0, 0]);
    change('.mw-filters select', 'damage');
    fireEvent.click(element('.mw-mark'));
    fireEvent.click(element('.mw-check input'));
    expect(roster()).toHaveLength(0);
    expect(tiers()).toEqual([0, 0, 0, 0]);
    expect(transport).not.toHaveBeenCalled();
  });

  it('keeps purchases, first six upgrades and early ultimate unlocks tied to one run', () => {
    mount('lang=zh&hero=sniper&roll=lightning_hands');
    expect(Array.from(document.querySelectorAll('.mw-early-plan li'), li => li.textContent))
      .toEqual(['6 相关资源', '12 强化', '18 进攻', '26 商店', '32 运气']);
    const run = () => element('.mw-clear-path');
    const skills = () => Array.from(run().querySelectorAll('.mw-case-route > ol li'), n => n.textContent?.slice(1));
    expect(run().textContent).toContain('#9142007800');
    expect(skills()).toEqual(['榴霰弹', '爆头', '榴霰弹', '爆头', '榴霰弹', '暗杀']);
    const icons = () => Array.from(run().querySelectorAll('.mw-skill .mw-art'), n => n.getAttribute('data-icon'));
    expect(icons()).toEqual(['a-5154', 'a-13073', 'a-5154', 'a-13073', 'a-5154', 'a-12020']);
    expect(run().querySelector('.mw-unlock')).toBeNull();
    expect(element('.mw-case-buys').textContent).toContain('16:54金箍棒');
    fireEvent.click(element('.mw-case-pick button'));
    expect(skills()).toEqual(['暗杀', '榴霰弹', '榴霰弹', '瞄准', '榴霰弹', '暗杀']);
    expect(icons()).toEqual(['a-12020', 'a-5154', 'a-5154', 'a-12019', 'a-5154', 'a-12020']);
    expect(element('.mw-unlock').textContent).toContain('暗杀');
    expect(element('.mw-first-buys').textContent).toContain('2:41 攻击之爪 → 4:47 吸血面具 → 7:19 治疗指环');
    expect(element('.mw-case-route dl').textContent).toContain('36:32');
    expect(element('.mw-case-route a').getAttribute('href')).toContain('match=9142103400');
    expect(within(element('.mw-roll')).getByRole('checkbox', { checked: true, name: '奥林匹斯护手' })).toBeTruthy();
    expect(transport).not.toHaveBeenCalled();
  });

  it('switches the diagram, action and recovery together and shares no review context', async () => {
    const writeText = vi.fn(async (_str: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      mount('lang=zh&hero=sniper&move=rescue&roll=gatling_core&tab=guide&match=' + id + '&points=12');
      const guide = guideFor('sniper', 'zh')!;
      const drill = drillFor('rescue', 'sniper', 'zh')!;
      expect(element('.mw-practice .mw-fix').textContent).toContain(guide.aid);
      expect(element('.mw-film').textContent).toContain('24,369');
      const picture = () => element('.mw-map').innerHTML;
      const opening = picture();
      fireEvent.click(element('.mw-steps li:nth-child(2) button'));
      expect(picture()).not.toBe(opening);
      expect(element('.mw-steps [aria-pressed=true]').textContent).toContain(drill.steps[1]);
      fireEvent.click(element('.mw-practice .mw-moves button:nth-child(4)'));
      expect(element('.mw-practice .mw-fix').textContent).toContain(guide.thief);
      expect(element('.mw-practice .mw-fix').textContent).not.toContain(guide.aid);
      expect(element('.mw-steps li:first-child button').getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(screen.getByText(T.share.zh));
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(Object.fromEntries(new URL(writeText.mock.calls[0][0]).searchParams))
        .toEqual({ hero: 'sniper', lang: 'zh', roll: 'gatling_core', move: 'thief' });
      fireEvent.click(element('.mw-practice > .mw-text'));
      expect((element('.mw-talk textarea') as HTMLTextAreaElement).value).toContain('装备被偷');
      change('.mw-talk textarea', '我的问题还没有写完');
      tab(T.guide.zh);
      fireEvent.click(element('.mw-practice > .mw-text'));
      expect((element('.mw-talk textarea') as HTMLTextAreaElement).value).toBe('我的问题还没有写完');
      expect(transport).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it.each(['en', 'zh', 'ru', 'es'] as const)('separates gameplay, before-run spending and hero skills in %s', lang => {
    mount('lang=' + lang + '&hero=sniper&tab=points&points=999&goal=constructor');
    expect(element('.mw-basics').textContent).toContain(exchange.lessons.loop.body[lang]);
    expect(element('.mw-playbook').textContent).toContain(guideFor('sniper', lang)!.skillPlan);
    expect(element('.mw-plan-result').textContent).toContain('40 / 40');
    expect(element('.mw-allocation li:last-child summary').textContent).toContain(exchange.tracks.attack[lang]);
    expect(element('.mw-encyclopedia').querySelectorAll('.mw-nodes > li')).toHaveLength(8);
    change('.mw-plan-budget input', '147');
    expect(document.querySelector('.mw-plan-result')).toBeNull();
    expect(element('.mw-plan-budget input').getAttribute('aria-invalid')).toBe('true');
    change('.mw-plan-budget input', '0');
    expect(element('.mw-next').textContent).toContain('20');
    change('.mw-plan-budget input', '146');
    expect(element('.mw-plan-result').textContent).toContain('146 / 146');
    expect(transport).not.toHaveBeenCalled();
  });

  it('prices unspent points, limits another reroll to the reserve and sends just the requested settings on submit', async () => {
    transport.mockResolvedValueOnce(reply());
    mount('lang=zh&hero=sniper&tab=points&points=6&goal=fortune');
    expect(element('.mw-plan-result').textContent).toContain('6 / 6');
    expect(element('.mw-allocation').textContent).toMatch(/运气.*传说/);
    expect(element('.mw-plan').textContent).toContain('不能当成 12% 掉率');
    fireEvent.click(element('.mw-goals button:nth-child(5)'));
    change('.mw-plan-budget input', '7');
    expect(element('.mw-next').textContent).toMatch(/商店.*免费.*留点 1.*还差 1 点.*34/);
    change('.mw-plan-budget input', '8');
    expect(element('.mw-allocation').textContent).toContain('免费');
    expect(element('.mw-shop-budget output').textContent).toContain('差 125 金');
    change('.mw-shop-budget input', '1925');
    expect(element('.mw-shop-budget output').textContent).toContain('还剩 0 金');
    change('.mw-shop-budget input', '-1');
    expect(element('.mw-shop-budget output').textContent).toContain('正整数');
    fireEvent.click(element('.mw-plan-result > button'));
    expect(transport).not.toHaveBeenCalled();
    expect((element('.mw-talk textarea') as HTMLTextAreaElement).value).toContain(exchange.goals.shop.zh);
    fireEvent.submit(element('.mw-talk form'));
    await screen.findByText(advice);
    expect(body(0)).toMatchObject({ mode: 'ask', hero: 'sniper', choice: { points: 8, goal: 'shop' } });
    expect(transport.mock.calls[0][1]?.body).not.toContain('1925');
  });

  it('never infers an attack from damage, keeps missing data unknown and clears recall on a stage change', async () => {
    transport.mockResolvedValueOnce(Response.json({
      ...record, difficulty: 'N5',
      players: record.players.map(p => p.hero === 'sniper' ? { ...p, boxDamage: 1054, clownDamage: null } : p),
    })).mockResolvedValueOnce(reply());
    mount('lang=zh&hero=sniper&match=' + id);
    await waitFor(() => expect(team()).toHaveLength(4));
    expect(element('.mw-verified').textContent).toContain('N5');
    expect(document.querySelectorAll('.mw-notepad select')).toHaveLength(1);
    expect(element('.mw-targets').textContent).toMatch(/1,?054/);
    expect(element('.mw-targets').textContent).toContain(labels.unknown.zh);
    change('.mw-notepad select', 'encore');
    expect(document.querySelector('.mw-recall .mw-ref')).toBeNull();
    fireEvent.click(element('.mw-recall .mw-moves button:nth-child(3)'));
    expect(element('.mw-recall .mw-ref').textContent).toContain(drillFor('rescue', 'sniper', 'zh')!.check);
    fireEvent.click(element('.mw-recall .mw-moves button:nth-child(3)'));
    expect(document.querySelector('.mw-recall .mw-ref')).toBeNull();
    fireEvent.click(element('.mw-recall .mw-moves button:nth-child(4)'));
    change('.mw-notepad select', 'shop');
    expect(document.querySelector('.mw-recall')).toBeNull();
    change('.mw-notepad select', 'finale');
    expect(document.querySelector('.mw-recall .mw-ref')).toBeNull();
    fireEvent.click(element('.mw-recall .mw-moves button:nth-child(3)'));
    fireEvent.submit(element('.mw-review .mw-talk form'));
    await screen.findByText(advice);
    expect(body(1).run).toMatchObject({ difficulty: null, move: 'rescue', stage: 'finale' });
    expect(getUserState().midwayN5).toBeUndefined();
  });
});

describe('Midway builds and encounter counters', () => {
  const click = (s: string) => fireEvent.click(element(s));
  const press = (s: string, text: string) => fireEvent.click(within(element(s)).getByText(text));
  const input = () => (element('.mw-talk textarea') as HTMLTextAreaElement).value;
  const gear = () => Array.from(document.querySelectorAll('.mw-build > ol strong'), n => n.textContent);

  it('changes the gear, recommended sockets and point path together, without inventing a drop', async () => {
    transport.mockResolvedValueOnce(reply());
    mount('lang=zh&hero=troll_warlord&build=constructor');
    expect(gear()).toEqual(['阿哈利姆神杖', '风之杖', '法术棱镜']);
    expect(element('.mw-early-plan li:nth-child(3)').textContent).toContain(exchange.tracks.spells.zh);
    expect(element('.mw-aug-grid button').textContent).toContain('冷却与蓝耗');
    click('.mw-aug-grid button:nth-child(2)');
    expect(element('.mw-ranks').textContent).toContain('稀有+200');
    expect(element('.mw-axes-example a').getAttribute('href')).toBe('https://midwaymadness.org/zh/publications/3f2fd18b2294d342d10ec7a747030226/');
    expect(document.querySelectorAll('.mw-report-items .mw-art')).toHaveLength(6);
    expect(Array.from(document.querySelectorAll('.mw-report-dist b'), n => n.textContent)).toEqual(['7', '7', '1']);
    expect(element('.mw-report-items .mw-socket-list').textContent).toContain('移速↓ −12');
    press('.mw-report-items', '阿哈利姆神杖');
    expect(element('.mw-report-items .mw-socket-list').textContent).toContain('物品价格↑ +1%');
    press('.mw-tool-kit', '吹风');
    expect(element('.mw-tool-info').textContent).toContain('这套出装已经包含它');
    press('.mw-pair', '狂暴乐队');
    expect(gear()).toEqual(['雷神之锤', '撒旦之邪力', '骑士剑']);
    expect(element('.mw-tool-info').textContent).toContain('撒旦之邪力之前');
    expect(element('.mw-early-plan li:nth-child(3)').textContent).toContain(exchange.tracks.attack.zh);
    expect(element('.mw-aug-grid button').textContent).toContain('每层攻速');
    expect(document.querySelector('.mw-axes-example, .mw-augment .mw-ranks, .mw-roll input:checked')).toBeNull();
    tab(T.ask.zh);
    change('.mw-talk textarea', '升级什么？');
    expect(transport).not.toHaveBeenCalled();
    fireEvent.submit(element('.mw-talk form'));
    await screen.findByText(advice);
    expect(body(0)).toMatchObject({ mode: 'ask', hero: 'troll_warlord', build: 'rage_band', roll: [] });
  });

  it('uses the attack’s damage type, clears incompatible resistance and withholds uncertain estimates', () => {
    mount('lang=zh&hero=sniper&boss=sven&attack=constructor');
    expect(element('.mw-stage-switch [aria-pressed=true]').textContent).toBe('第二幕首领');
    expect(element('.mw-escape').textContent).toContain('跳刀');
    click('.mw-hit-check summary');
    change('.mw-hit-check input', '1800');
    change('.mw-hit-check label:last-child input', '40');
    expect(element('.mw-hit-check output').textContent).toContain('预计掉血 1638 · 剩余生命 162');
    change('.mw-hit-check input', '1638');
    expect(element('.mw-hit-check output').getAttribute('data-lethal')).toBe('true');
    press('.mw-attack-list', '风暴之拳');
    expect(element('.mw-escape').textContent).toContain('BKB');
    expect(element('.mw-hit-check summary').textContent).toContain('1090');
    expect((element('.mw-hit-check label:last-child input') as HTMLInputElement).value).toBe('');
    press('.mw-attack-list', '直线剑气');
    expect(element('.mw-attack-panel').textContent).toContain('44 次');
    expect(document.querySelector('.mw-hit-check')).toBeNull();
    click('.mw-encounter .mw-text');
    expect(input()).toContain('斯温 · 直线剑气');
    expect(transport).not.toHaveBeenCalled();
  });

  it('shares just validated build and boss options, keeping HP, notes and match out', async () => {
    const writeText = vi.fn(async (_str: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      mount('lang=zh&hero=troll_warlord&tab=guide&boss=sven&attack=hammer&build=rage_band&match=' + id + '&phase=encore&room=bad');
      change('.mw-hit-check input', '1901');
      click('.mw-guide-foot button:last-of-type');
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(Object.fromEntries(new URL(writeText.mock.calls[0][0]).searchParams))
        .toEqual({ hero: 'troll_warlord', lang: 'zh', build: 'rage_band', boss: 'sven', attack: 'hammer' });
      press('.mw-stage-switch', '小怪关');
      press('.mw-rooms', '第三幕');
      press('.mw-room-table', '原始兽');
      expect(element('.mw-room-advice').textContent).toContain('冲锋有两段');
      click('.mw-guide-foot button:last-of-type');
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
      expect(Object.fromEntries(new URL(writeText.mock.calls[1][0]).searchParams))
        .toEqual({ hero: 'troll_warlord', lang: 'zh', build: 'rage_band', room: 'combat_11_primal_beast' });
      click('.mw-rooms .mw-text');
      expect(input()).toContain('原始兽');
      expect(transport).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('uses Encore values for the second bar and never offers resistance for piercing pure damage', () => {
    mount('lang=zh&hero=sniper&move=wheels&phase=encore&boss=lich');
    expect(element('.mw-stage-switch [aria-pressed=true]').textContent).toBe('安可');
    expect(element('.mw-hit-check summary').textContent).toContain('纯粹 · 单次基础伤害 2000');
    expect(document.querySelectorAll('.mw-hit-check input')).toHaveLength(1);
    expect(element('.mw-escape').textContent).toContain('吹风');
    press('.mw-stage-switch', '盛大终场');
    expect(element('.mw-hit-check summary').textContent).toContain('1900');
    press('.mw-stage-switch', '第一幕首领');
    expect(document.querySelector('.mw-practice')).toBeNull();
    press('.mw-boss-list', '潮汐猎人');
    expect(element('.mw-attack-panel').textContent).toContain('合计 3 次普攻');
    expect(document.querySelector('.mw-hit-check')).toBeNull();
  });

  it('shows the correct item sockets and preserves an unknown damage source in each victory', () => {
    mount('lang=zh&hero=sniper&roll=training_scope');
    const find = (s: string) => element('.mw-clear-path ' + s);
    expect(find('.mw-contact [aria-pressed=true]').textContent).toContain('36:30');
    expect(find('.mw-dmg-line').textContent).toMatch(/暗杀47,?864/);
    click('.mw-clear-path .mw-contact button:first-child');
    expect(find('.mw-dmg-line').textContent).toContain('来源未标明');
    expect(document.querySelectorAll('.mw-clear-path .mw-snapshot-items button')).toHaveLength(4);
    click('.mw-clear-path .mw-snapshot-items button:nth-child(3)');
    expect(find('.mw-socket-list').textContent).toContain('吸血面具');
    expect(find('.mw-socket-list').textContent).toContain('暗杀 · 冷却与蓝耗');
    click('.mw-clear-path .mw-contact button:nth-child(2)');
    click('.mw-clear-path .mw-snapshot-items button:last-child');
    expect(find('.mw-socket-list').textContent).toContain('镶嵌未记录');
    click('.mw-clear-path .mw-contact button:last-child');
    click('.mw-clear-path .mw-snapshot-items button:last-child');
    expect(find('.mw-socket-list').textContent).toContain('空孔');
    expect(find('.mw-socket-list').textContent).not.toContain('镶嵌未记录');
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([null, 'N5'])('requires the server cross-check for reviewed match inventories (%s)', async difficulty => {
    const verified = '9142103400';
    transport.mockResolvedValueOnce(Response.json({ ...record, id: verified, difficulty }));
    mount('lang=zh&hero=sniper&match=' + verified);
    await waitFor(() => expect(team()).toHaveLength(4));
    if (difficulty) {
      expect(element('.mw-review .mw-contact').textContent).toContain('36:30');
    } else {
      change('.mw-notepad select', 'N5');
      expect(document.querySelector('.mw-review .mw-snapshot')).toBeNull();
    }
  });

  it('opens the right recorded fight without setting or overwriting a reported boss', async () => {
    transport.mockResolvedValueOnce(Response.json({ ...record, id: '9142103400', difficulty: 'N5' })).mockResolvedValueOnce(reply());
    mount('lang=zh&tab=review&hero=sniper&match=9142103400');
    await screen.findByText('21:22');
    const stage = (value: string) => change('.mw-notepad select', value);
    const active = () => document.querySelector('.mw-notepad .mw-contact [aria-pressed=true] time')?.textContent;
    expect(active()).toBeUndefined();
    stage('first');
    expect(active()).toBe('7:47');
    stage('second');
    expect(active()).toBe('21:22');
    expect(document.querySelector('.mw-early-recall [aria-pressed=true]')).toBeNull();
    press('.mw-early-recall', '斯温');
    press('.mw-early-recall', '开大抬剑');
    expect(element('.mw-recalled-boss').textContent).toContain('21:22 · 变体精灵');
    expect(element('.mw-stage-advice > p').textContent).toContain('劈砍靠绕后');
    expect(element('.mw-stage-advice details p').textContent).toBe(tactics.second.zh);
    click('.mw-notepad .mw-contact button:first-child');
    expect(active()).toBe('7:47');
    expect(element('.mw-early-recall .mw-attack-list [aria-pressed=true]').textContent).toBe('开大抬剑');
    fireEvent.submit(element('.mw-review .mw-talk form'));
    await screen.findByText(advice);
    expect(body(1).run).toMatchObject({ stage: 'second', boss: 'sven', attack: 'cleave' });
    stage('finale');
    expect(active()).toBe('36:30');
    expect(document.querySelector('.mw-recalled-boss')).toBeNull();
    click('.mw-notepad .mw-contact button:last-child');
    expect(active()).toBeUndefined();
    for (const phase of ['encore', 'rooms', 'shop', '']) {
      stage(phase);
      expect(active()).toBeUndefined();
      expect(document.querySelector('.mw-review .mw-socket-list')).toBeNull();
    }
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('renders an interactive citation only for the verified match, hero, label and exact equipment record', async () => {
    const id = '9142103400';
    const ref = equipmentRecord({ id, name: '训练瞄准镜' }, '狙击手', '变体精灵', battlesFor(id, 'sniper')![1], 'zh');
    const exact = { kind: 'match', label: ref.label, detail: ref.detail };
    const frames = () => sendFrames([{ evidence: [
      exact, { ...exact, kind: 'reported' }, { ...exact, label: ref.label.replace('21:22', '21:23') },
      { ...exact, detail: ref.detail.replace('镶嵌未记录', '空孔') },
    ] }, { text: advice }]);
    expect(ref.detail).toContain('镶嵌未记录');
    transport.mockResolvedValueOnce(Response.json({ ...record, id, difficulty: 'N5' }))
      .mockResolvedValueOnce(frames()).mockResolvedValueOnce(frames());
    mount('lang=zh&hero=sniper&match=' + id);
    await waitFor(() => expect(team()).toHaveLength(4));
    const submit = () => fireEvent.submit(element('.mw-review .mw-talk form'));
    submit();
    await screen.findByText(advice);
    expect(document.querySelectorAll('.mw-history .mw-ref')).toHaveLength(4);
    expect(document.querySelectorAll('.mw-cited-kit')).toHaveLength(1);
    expect(element('.mw-cited-kit details p').textContent).toBe(exact.detail);
    expect(element('.mw-cited-kit .mw-socket-list').textContent).toContain('阿哈利姆神杖');
    expect(element('.mw-long-source p').textContent).toBe(exact.detail);
    fireEvent.click(team()[0]);
    submit();
    await screen.findByText(advice);
    expect(document.querySelector('.mw-cited-kit')).toBeNull();
    expect(element('.mw-long-source p').textContent).toBe(exact.detail);
  });

  it('keeps the full answer for follow-ups when longer guides are folded', async () => {
    const a = '斯温 · 抬剑\n横走。\n跳刀 · 预跳。\n\n强化\n攻速 → 吸血\n专属强化\n\nBKB · 何时用\n锤子快碰到时开。\n离开落点。';
    const evidence = [{ kind: 'guide', label: '抬剑', detail: '预跳。' }];
    transport.mockResolvedValueOnce(sendFrames([{ evidence }, { text: a }])).mockResolvedValueOnce(reply());
    mount('lang=zh&hero=sniper&tab=ask');
    change('.mw-talk textarea', '怎么打？');
    fireEvent.submit(element('.mw-talk form'));
    await screen.findByText('斯温 · 抬剑');
    expect(element('.mw-tip-item [data-icon]').dataset.icon).toBe('i-blink');
    expect(element('.mw-answer > div:nth-child(2)').textContent).toContain('攻速 → 吸血');
    expect(element('details.mw-tip').hasAttribute('open')).toBe(false);
    expect(element('details.mw-tip .mw-tip-body').textContent).toContain('离开落点。');
    change('.mw-talk textarea', '然后呢？');
    fireEvent.submit(element('.mw-talk form'));
    await screen.findByText(advice);
    expect(body(1).history).toEqual([{ q: '怎么打？', a }]);
  });

  it('resets room, boss and attack on stage changes, sending only an explicitly reported move', async () => {
    transport.mockResolvedValueOnce(reply());
    mount('lang=zh&tab=review&hero=axe');
    const stage = (value: string) => change('.mw-notepad .mw-columns label:last-child select', value);
    stage('rooms');
    expect((element('.mw-room-recall select') as HTMLSelectElement).value).toBe('');
    change('.mw-room-recall select', 'combat_11_undying');
    expect(element('.mw-room-recall p').textContent).toContain('12 下');
    stage('second');
    expect(document.querySelector('.mw-early-recall [aria-pressed=true]')).toBeNull();
    press('.mw-early-recall', '斯温');
    press('.mw-early-recall', '风暴之拳');
    expect(element('.mw-early-recall .mw-escape').textContent).toContain('BKB');
    stage('first');
    expect(document.querySelector('.mw-early-recall [aria-pressed=true]')).toBeNull();
    press('.mw-early-recall', '帕格纳');
    press('.mw-early-recall', '绿线开始吸血');
    expect(transport).not.toHaveBeenCalled();
    fireEvent.submit(element('.mw-review .mw-talk form'));
    await screen.findByText(advice);
    expect(body(0).run).toMatchObject({ stage: 'first', boss: 'pugna', attack: 'drain', move: null });
    expect(body(0).run.room).toBeUndefined();
  });
});

describe('Midway souvenir descriptions', () => {
  const note = (within_: string) => element(within_ + ' .mw-sv');
  const quote = (within_: string) => element(within_ + ' .mw-sv-text').textContent;

  it.each(['en', 'zh', 'ru', 'es'] as const)('quotes the game’s tooltip over the advice for the chosen opening in %s', (lang) => {
    mount('hero=sniper&lang=' + lang);
    const guide = guideFor('sniper', lang)!;
    expect(note('.mw-choices').dataset.souvenir).toBe('training_scope');
    expect(quote('.mw-choices')).toBe(souvenirFor('training_scope', lang)!.text);
    expect(element('.mw-choices p:not([hidden])').textContent).toBe(guide.opening);
    expect(element('.mw-choices .mw-sv-more').hasAttribute('open')).toBe(false);
    fireEvent.click(element('.mw-pair button[aria-pressed=false]'));
    expect(note('.mw-choices').dataset.souvenir).toBe('drum_magazine');
    expect(quote('.mw-choices')).toBe(souvenirFor('drum_magazine', lang)!.text);
    expect(element('.mw-choices .mw-sv-more summary').textContent).toContain(souvenirFor('drum_magazine', lang)!.name);
    expect(transport).not.toHaveBeenCalled();
  });

  it('lists a souvenir’s numbers, what each augment adds per rarity, its unlock and who is offered it', () => {
    mount('hero=sniper&lang=zh');
    const facts = element('.mw-choices .mw-sv-facts');
    const rows = Array.from(facts.querySelectorAll('.mw-log-row'), row => [row.querySelector('dt')!.textContent, row.querySelector('dd')!.textContent]);
    expect(rows).toEqual([
      ['解锁', '持有这件纪念品，一级可学 · 暗杀'],
      ['每个队长阵亡获得敏捷', '3'], ['每个队长阵亡额外暗杀伤害', '30'], ['每个关卡队长击杀', '5'], ['每次击杀队长减少施法前摇', '5%'],
      ['最高施法前摇减少', '50%'], ['锥形伤害', '60%'], ['锥形距离', '400'],
      ['主池 · 1', '狙击手'],
    ]);
    expect(Array.from(facts.querySelectorAll('li span'), line => line.textContent)).toEqual([
      '每个队长阵亡获得敏捷 稀有 +2 · 传说 +3', '锥形伤害 稀有 +25% · 传说 +33%',
      '每个队长阵亡额外暗杀伤害 稀有 +20 · 传说 +30', '每次击杀队长减少施法前摇 稀有 +2.5% · 传说 +5%',
    ]);
    expect(facts.textContent).toContain(CHECKED_ON);
    expect(facts.querySelector('a')!.getAttribute('href')).toBe('https://github.com/SteamTracking/GameTracking-Dota2/blob/'
      + catalog.revision + '/game/dota_addons/dark_carnival/scripts/npc/npc_items_relics.txt');
  });

  it('says how a souvenir is used only where the game files do: a cooldown, an activation, never “passive”', () => {
    mount('hero=sniper&lang=en&roll=sawed_off_barrel,gatling_core');
    const card = (key: string) => element('.mw-roll [data-souvenir=' + key + '] .mw-sv-facts');
    // Headshot becomes castable; the souvenir itself has no cooldown in the files. Nothing is claimed about it.
    expect(card('sawed_off_barrel').querySelector('dl')!.textContent).not.toMatch(/Cooldown|Activated|Passive/);
    expect(card('gatling_core').textContent).not.toMatch(/Cooldown|Activated|Passive|Unlocks/);
    const timed = Object.keys(catalog.souvenirs).find(key => souvenirFor(key, 'en')!.cooldown && !souvenirFor(key, 'en')!.active)!;
    const hero = heroes.find(h => choicesFor(h.key, 'en').some(choice => choice.key === timed))!;
    cleanup();
    mount('hero=' + hero.key + '&lang=en&roll=' + timed);
    expect(card(timed).querySelector('.mw-log-row')!.textContent).toBe('Cooldown' + souvenirFor(timed, 'en')!.cooldown + ' s');
    expect(card(timed).textContent).not.toContain('Activated');
    const active = Object.keys(catalog.souvenirs).find(key => souvenirFor(key, 'en')!.active)!;
    const owner = heroes.find(h => choicesFor(h.key, 'en').some(choice => choice.key === active))!;
    cleanup();
    mount('hero=' + owner.key + '&lang=en&roll=' + active);
    expect(card(active).querySelector('.mw-log-row')!.textContent).toBe('UseActivated by the player');
  });

  it('describes each ticked souvenir with its advice, and the whole pool on request', () => {
    mount('hero=sniper&lang=zh&roll=gatling_core');
    const cards = () => Array.from(document.querySelectorAll<HTMLElement>('.mw-roll .mw-ref'));
    expect(cards()).toHaveLength(1);
    expect(cards()[0].querySelector('.mw-sv-text')!.textContent).toBe('每次攻击时获得一层20攻击速度（最高为10层）。移动会移除所有层数。');
    expect(cards()[0].textContent).toContain('移动会清空攻速层数');
    expect(cards()[0].querySelector('.mw-art')!.getAttribute('data-icon')).toBe('s-gatling_core');
    const all = within(element('.mw-roll')).getByRole('button', { name: /展开这一池 16 件的说明/ });
    expect(all.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(all);
    expect(all.getAttribute('aria-expanded')).toBe('true');
    const main = choicesFor('sniper', 'zh').filter(choice => choice.opening);
    expect(cards().map(card => card.querySelector('.mw-sv')!.getAttribute('data-souvenir'))).toEqual(main.map(choice => choice.key));
    for (const [i, card] of cards().entries()) {
      expect(card.querySelector('.mw-sv-text')!.textContent).toBe(souvenirFor(main[i].key, 'zh')!.text);
      expect(card.textContent).toContain(main[i].detail);
    }
    // The other pool: its own souvenirs, plus the one still ticked in the first.
    fireEvent.click(within(element('.mw-roll')).getByRole('button', { name: /扩展池/ }));
    const flex = choicesFor('sniper', 'zh').filter(choice => !choice.opening);
    expect(cards().map(card => card.querySelector('.mw-sv')!.getAttribute('data-souvenir')).sort())
      .toEqual(['gatling_core', ...flex.map(choice => choice.key)].sort());
    expect(document.querySelectorAll('.mw-roll input:checked')).toHaveLength(0);
    expect(new URLSearchParams(location.search).get('roll')).toBeNull();
    expect(transport).not.toHaveBeenCalled();
  });

  it('quotes the souvenir of a recorded clear without repeating the numbers, and of a souvenir found in a run', async () => {
    transport.mockResolvedValueOnce(Response.json(record)).mockResolvedValueOnce(Response.json({
      ...record, players: record.players.map(p => p.hero === 'sniper'
        ? { ...p, souvenirs: [{ key: 'drum_magazine', name: '弹鼓', time: 19 }] } : p),
    }));
    mount('lang=zh&hero=sniper&match=' + id);
    await waitFor(() => expect(team()).toHaveLength(4));
    fireEvent.click(element('.mw-supplement button'));
    await screen.findByText('带入攻略对比');
    expect(note('.mw-loadout').dataset.souvenir).toBe('drum_magazine');
    expect(quote('.mw-loadout')).toBe(souvenirFor('drum_magazine', 'zh')!.text);
    expect(element('.mw-loadout .mw-sv-more')).toBeTruthy();
    tab(T.guide.zh);
    const run = clearsFor('sniper', 'zh')[0];
    expect(note('.mw-clear-path').dataset.souvenir).toBe(run.souvenir);
    expect(quote('.mw-clear-path')).toBe(souvenirFor(run.souvenir, 'zh')!.text);
    expect(element('.mw-clear-path .mw-sv').textContent).toContain(run.use);
    expect(document.querySelector('.mw-clear-path .mw-sv-more')).toBeNull();
  });

  it('has a description for every souvenir of every hero, in the reader’s language', () => {
    for (const lang of ['zh', 'ru', 'es'] as const) {
      for (const hero of heroes) {
        for (const choice of choicesFor(hero.key, lang)) {
          const record = souvenirFor(choice.key, lang)!;
          expect(record.text, hero.key + ' ' + choice.key).toBeTruthy();
          expect(record.text, hero.key + ' ' + choice.key + ' ' + lang).not.toBe(souvenirFor(choice.key, 'en')!.text);
        }
      }
    }
  });
});

// The router gives the page a new address as a transition. Two changes inside one `act` land the way two quick
// taps do on a slow phone: the second handler still belongs to the render from before the first (#774).
describe('Midway changes that arrive before the page has rendered the last one', () => {
  const pressed = (s: string) => element(s + ' button[aria-pressed=true]').textContent;
  const budget = () => (element('.mw-plan-budget input') as HTMLInputElement).value;

  it('keeps a goal picked an instant before the budget is typed, and a budget picked before the goal', () => {
    mount('lang=zh&hero=sniper&tab=points&points=6&goal=fortune');
    act(() => {
      fireEvent.click(within(element('.mw-goals')).getByRole('button', { name: exchange.goals.shop.zh }));
      change('.mw-plan-budget input', '7');
    });
    expect(pressed('.mw-goals')).toBe(exchange.goals.shop.zh);
    expect(budget()).toBe('7');
    expect(element('.mw-next').textContent).toMatch(/商店.*免费.*留点 1.*还差 1 点.*34/);
    act(() => {
      fireEvent.click(within(element('.mw-point-sizes')).getByRole('button', { name: '80' }));
      fireEvent.click(within(element('.mw-goals')).getByRole('button', { name: exchange.goals.lives.zh }));
    });
    expect(pressed('.mw-goals')).toBe(exchange.goals.lives.zh);
    expect(pressed('.mw-point-sizes')).toBe('80');
    expect(element('.mw-plan-result').textContent).toContain('/ 80');
    // Three in a row, the last one undoing the first.
    act(() => {
      fireEvent.click(within(element('.mw-goals')).getByRole('button', { name: exchange.goals.attack.zh }));
      change('.mw-plan-budget input', '24');
      fireEvent.click(within(element('.mw-goals')).getByRole('button', { name: exchange.goals.lives.zh }));
    });
    expect(pressed('.mw-goals')).toBe(exchange.goals.lives.zh);
    expect(budget()).toBe('24');
  });

  it('counts both drops ticked in a row, and one unticked right after another is ticked', () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    try {
      mount('lang=zh&hero=sniper');
      const roll = within(element('.mw-roll'));
      const [first, second, third] = roll.getAllByRole('checkbox') as HTMLInputElement[];
      act(() => { fireEvent.click(first); fireEvent.click(second); });
      expect(roll.getAllByRole('checkbox', { checked: true })).toHaveLength(2);
      act(() => { fireEvent.click(third); fireEvent.click(first); });
      expect((roll.getAllByRole('checkbox', { checked: true }) as HTMLInputElement[])).toEqual([second, third]);
      fireEvent.click(screen.getByText(T.share.zh));
      const keys = choicesFor('sniper', 'zh').filter(c => c.opening).map(c => c.key);
      expect(new URL(writeText.mock.calls[0][0]).searchParams.get('roll')).toBe([keys[1], keys[2]].join(','));
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('builds on the address the router went to by itself, not on a change it has already taken in', () => {
    mount('lang=zh&hero=sniper&tab=points&points=6&goal=fortune');
    fireEvent.click(within(element('.mw-goals')).getByRole('button', { name: exchange.goals.shop.zh }));
    expect(pressed('.mw-goals')).toBe(exchange.goals.shop.zh);
    // The page has rendered the goal. A later change starts from what is on screen.
    change('.mw-plan-budget input', '9');
    expect(pressed('.mw-goals')).toBe(exchange.goals.shop.zh);
    expect(budget()).toBe('9');
    fireEvent.click(within(element('.mw-goals')).getByRole('button', { name: exchange.goals.fortune.zh }));
    expect(pressed('.mw-goals')).toBe(exchange.goals.fortune.zh);
    expect(budget()).toBe('9');
  });

  it('preserves review conversation history when typing notes or adjusting stage context', async () => {
    transport.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply());
    mount('lang=zh&tab=review&hero=axe');
    change('.mw-notepad textarea', '第一波打斯温');
    fireEvent.submit(element('.mw-review .mw-talk form'));
    await screen.findByText(advice);
    expect(document.querySelectorAll('.mw-history article')).toHaveLength(1);
    change('.mw-notepad textarea', '第一波打斯温，没开吹风');
    expect(document.querySelectorAll('.mw-history article')).toHaveLength(1);
    change('.mw-review .mw-talk textarea', '那保命装先买什么？');
    fireEvent.submit(element('.mw-review .mw-talk form'));
    await waitFor(() => expect(document.querySelectorAll('.mw-review .mw-history article')).toHaveLength(2));
    expect(body(1).run.notes).toBe('第一波打斯温，没开吹风');
    expect(body(1).history).toHaveLength(1);
  });

  it('displays live .dem replay verified difficulty, interactive sockets, and ready-save death audit on review tab', async () => {
    const liveTraceData = {
      schema: 'dota2.ai/midway-trace@1',
      difficulty: 5,
      difficulty_label: 'N5',
      win: false,
      duration_sec: 1410,
      affix_manager_seen: true,
      warnings: [],
      hero: 'sniper',
      relics: [{ key: 'training_scope', name: '训练瞄准镜', time: 18 }],
      unattributable_relics_count: 0,
      battles: [
        {
          boss: 'sven',
          boss_name: '斯温',
          time: 1280,
          contact_t: 1280,
          end_t: 1410,
          death_t: null,
          killed: false,
          duration_sec: 130,
          hp_at_contact: 2150,
          max_hp_at_contact: 2400,
          items: [
            { key: 'ultimate_scepter', sockets: [{ id: 12993, rank: 3, penalty: 13008 }, null] },
          ],
          damage: [{ source: null, amount: 31200 }],
          damage_dealt_total: 31200,
          damage_taken_total: 4850,
          used: [{ time: 1310, item: 'force_staff' }],
          deaths_in_fight: 1,
        },
      ],
      deaths: {
        total_deaths: 1,
        deaths_with_pre_death_state: 1,
        deaths_with_ready_unused_save: 1,
        items: [
          {
            t: 1365.4,
            clock: '22:45',
            boss: 'sven',
            boss_name: '斯温',
            killer: 'npc_dota_sven_automaton',
            fatal_ability: 'sven_automaton_cleave_wave',
            lethal_damage: 2450,
            damage_type: 'physical',
            pre_death_hp: 2150,
            pre_death_max_hp: 2400,
            ready_defensive_items: [{ key: 'black_king_bar', name: '黑皇杖' }],
            state_sample_gap_sec: 0.4,
          },
        ],
      },
      gaps: [],
    };
    transport.mockResolvedValueOnce(Response.json({
      id: '9149999001',
      win: false,
      duration: 1410,
      parsed: true,
      difficulty: 'N5',
      canSupplement: false,
      players: [
        { hero: 'sniper', level: 20, deaths: 1, spent: 18000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'gyrocopter', level: 20, deaths: 0, spent: 18000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'snapfire', level: 20, deaths: 0, spent: 18000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'legion_commander', level: 20, deaths: 0, spent: 18000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
      ],
      replay_trace: {
        id: '9149999001',
        status: 'ready',
        stage: null,
        reason: null,
        retry_in_sec: null,
        can_parse: true,
        can_upload_dem: true,
        trace: liveTraceData,
        by_hero: { sniper: liveTraceData },
      },
    }));
    mount('lang=zh&tab=review&hero=sniper&match=9149999001');
    await screen.findByText(/已完成本场 \.dem 录像解析/);
    expect(element('.mw-verified').textContent).toContain('N5');
    expect(element('.mw-dem-audit').textContent).toContain('22:45');
    expect(element('.mw-dem-audit').textContent).toContain('黑皇杖');
    expect(element('.mw-snapshot')).toBeTruthy();
  });

  it('renders rankless live sockets as unknown rarity and guards uncatalogued penalty IDs without crashing', async () => {
    const liveTraceData = {
      schema: 'dota2.ai/midway-trace@1',
      difficulty: 5,
      difficulty_label: 'N5',
      win: false,
      duration_sec: 1410,
      affix_manager_seen: true,
      warnings: [],
      hero: 'sniper',
      relics: [],
      unattributable_relics_count: 0,
      battles: [
        {
          boss: 'sven',
          boss_name: '斯温',
          time: 1290,
          contact_t: 1290,
          end_t: 1410,
          death_t: null,
          killed: false,
          duration_sec: 120,
          hp_at_contact: 2400,
          max_hp_at_contact: 2400,
          items: [
            { key: 'black_king_bar', sockets: [{ id: 12718, rank: null, penalty: 999999 }] },
          ],
          damage: [{ source: 'a-12020', label: '暗杀', amount: 12000 }],
          damage_dealt_total: 12000,
          damage_taken_total: 2500,
          used: null,
          deaths_in_fight: 0,
        },
      ],
      deaths: null,
      gaps: [],
    };
    transport.mockResolvedValueOnce(Response.json({
      id: '9149999018',
      win: false,
      duration: 1410,
      parsed: true,
      difficulty: 'N5',
      canSupplement: false,
      players: [
        { hero: 'sniper', level: 20, deaths: 0, spent: 18000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'gyrocopter', level: 20, deaths: 0, spent: 18000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'snapfire', level: 20, deaths: 0, spent: 18000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'legion_commander', level: 20, deaths: 0, spent: 18000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
      ],
      replay_trace: {
        id: '9149999018',
        status: 'ready',
        stage: null,
        reason: null,
        retry_in_sec: null,
        can_parse: true,
        can_upload_dem: true,
        trace: liveTraceData,
        by_hero: { sniper: liveTraceData },
      },
    }));
    mount('lang=zh&tab=review&hero=sniper&match=9149999018');
    await screen.findByText(/已完成本场 \.dem 录像解析/);
    fireEvent.click(screen.getByRole('button', { name: /斯温/ }));
    const socketsText = element('.mw-socket-list').textContent ?? '';
    expect(socketsText).toContain('未知');
    expect(socketsText).not.toContain('普通');
    expect(socketsText).toContain('#999999');
  });

  it('renders Markdown AI replies cleanly, triggers 0-to-1 diagnostic chips on click, and surfaces 4-hero team audit + humanized deaths', async () => {
    const mdReply = () => new Response(
      [
        `data: ${JSON.stringify({ evidence: [{ kind: 'guide', label: '狙击手 · 攻略', detail: '训练瞄准镜' }] })}\n\n`,
        `data: ${JSON.stringify({ text: '### 0→1 突破路线\n\n- 开局优先 **训练瞄准镜**\n- 必带保命装：`风之杖`' })}\n\n`,
        'data: {"done":true}\n\n',
      ].join(''),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );
    transport.mockResolvedValueOnce(mdReply());
    mount('lang=zh&hero=sniper&tab=ask');
    expect(transport).not.toHaveBeenCalled();
    const chip = screen.getByRole('button', { name: '0→1 卡关突破路线' });
    fireEvent.click(chip);
    await waitFor(() => expect(element('.mw-answer').textContent).toContain('0→1 突破路线'));
    expect(element('.mw-answer h4').textContent).toBe('0→1 突破路线');
    expect(element('.mw-answer strong').textContent).toBe('训练瞄准镜');
    expect(element('.mw-answer code').textContent).toBe('风之杖');
    expect(element('.mw-answer').textContent).not.toContain('**');
    expect(document.querySelectorAll('.mw-answer li')).toHaveLength(2);
    expect(transport).toHaveBeenCalledTimes(1);

    // Live .dem review with team_audit + humanized killer/ability + 1-click deep review CTA
    const liveTraceData = {
      schema: 'dota2.ai/midway-trace@1',
      difficulty: 5,
      difficulty_label: 'N5',
      win: false,
      duration_sec: 1510,
      affix_manager_seen: true,
      warnings: [],
      hero: 'sniper',
      relics: [],
      unattributable_relics_count: 0,
      battles: [],
      deaths: {
        total_deaths: 1,
        deaths_with_pre_death_state: 1,
        deaths_with_ready_unused_save: 1,
        items: [{
          t: 1490,
          clock: '24:50',
          boss: null,
          boss_name: null,
          killer: 'npc_dota_cosmic_roshan',
          killer_label: '寰宇肉山',
          fatal_ability: 'dark_carnival_roshan_grab_and_throw',
          fatal_ability_label: '肉山抓投',
          lethal_damage: 1850,
          damage_type: 'physical',
          pre_death_hp: 1600,
          pre_death_max_hp: 2400,
          ready_defensive_items: [{ key: 'black_king_bar', name: '黑皇杖' }],
          state_sample_gap_sec: 0.4,
        }],
      },
      team_audit: {
        team_boss_damage_dealt: 40000,
        boss_progression: [{ boss: 'sven', boss_name: '斯温', contact_clock: '21:22', killed: true, duration_sec: 95, team_deaths: 1 }],
        heroes: [
          {
            slot: 0, hero: 'sniper', hero_name: '狙击手', role: '打首领',
            total_boss_damage_dealt: 24000, boss_damage_share_pct: 60, total_boss_damage_taken: 2000,
            total_deaths: 1, deaths_with_ready_unused_save: 1, defensive_activations: 2,
            box_damage: null, clown_damage: null, has_defensive_save_at_latest_boss: true,
            held_defensive_saves: ['黑皇杖'],
            latest_boss_sockets: { boss: 'sven', boss_name: '斯温', total_items: 4, total_sockets: 6, empty_sockets: 1, penalty_count: 2, penalties: ['攻速↓'], items_missing_sockets: 0 },
          },
        ],
        gaps: [],
      },
      gaps: [],
    };
    transport.mockResolvedValueOnce(Response.json({
      id: '9149999031',
      win: false,
      duration: 1510,
      parsed: true,
      difficulty: 'N5',
      canSupplement: false,
      players: [
        { hero: 'sniper', level: 22, deaths: 1, spent: 21000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'gyrocopter', level: 22, deaths: 0, spent: 21000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'snapfire', level: 22, deaths: 0, spent: 21000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
        { hero: 'legion_commander', level: 22, deaths: 0, spent: 21000, items: null, skills: null, fights: null, purchases: null, souvenirs: null },
      ],
      replay_trace: {
        id: '9149999031',
        status: 'ready',
        stage: null,
        reason: null,
        retry_in_sec: null,
        can_parse: true,
        can_upload_dem: true,
        trace: liveTraceData,
        by_hero: { sniper: liveTraceData },
      },
    })).mockResolvedValueOnce(mdReply());
    mount('lang=zh&tab=review&hero=sniper&match=9149999031');
    await screen.findByText(/已完成本场 \.dem 录像解析/);
    expect(element('.mw-dem-audit').textContent).toContain('寰宇肉山');
    expect(element('.mw-dem-audit').textContent).toContain('肉山抓投');
    expect(element('.mw-dem-audit').textContent).not.toContain('npc_dota_cosmic_roshan');
    expect(element('.mw-team-audit').textContent).toContain('60%');
    expect(element('.mw-team-audit').textContent).toContain('2 项惩罚');
    // No auto-POST on mount — only the GET match call happened so far
    expect(transport).toHaveBeenCalledTimes(2);
    transport.mockResolvedValueOnce(mdReply());
    fireEvent.click(screen.getByRole('button', { name: /AI 深度复盘本场录像/ }));
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(3));
    expect(String(transport.mock.calls[2][0])).toBe('/api/pve/chat');
    // Re-clicking deep review after clearing chat must use a fresh monotonic ID and send a new request
    await waitFor(() => expect(element('.mw-review .mw-answer').textContent).toContain('0→1 突破路线'));
    fireEvent.click(within(element('.mw-review .mw-talk')).getByRole('button', { name: '清空对话' }));
    fireEvent.click(screen.getByRole('button', { name: /AI 深度复盘本场录像/ }));
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(4));
    expect(String(transport.mock.calls[3][0])).toBe('/api/pve/chat');
    // Switching hero after clicking deep review must NOT replay externalPrompt on Conversation remount
    fireEvent.click(within(element('.mw-team')).getByRole('button', { name: /矮人直升机/ }));
    await waitFor(() => expect(element('.mw-review .mw-talk h3').textContent).toContain('矮人直升机'));
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it('renders Markdown pipe tables safely inside CoachReply alongside headings and inline code', async () => {
    const mdTable = [
      '### 推荐四人阵容',
      '| 英雄 | N5 定位 | 核心装 |',
      '| --- | --- | --- |',
      '| **军团指挥官** | 单核主C | `代达罗斯之殇` |',
      '| **玛尔斯** | 团队光环位 | 秘术师铠甲 |',
    ].join('\n');
    transport.mockResolvedValueOnce(sendFrames([
      { evidence: [{ kind: 'guide', label: 'N5 总纲', detail: '木偶王 248,997 血量' }] },
      { text: mdTable },
    ]));
    mount('lang=zh&tab=ask&hero=sniper');
    change('.mw-talk textarea', '给我一套阵容表');
    fireEvent.submit(element('.mw-talk form'));
    await waitFor(() => expect(document.querySelector('.mw-md-table')).toBeTruthy());
    const headers = Array.from(document.querySelectorAll('.mw-md-table thead th'), th => th.textContent);
    expect(headers).toEqual(['英雄', 'N5 定位', '核心装']);
    const rows = Array.from(document.querySelectorAll('.mw-md-table tbody tr'));
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('strong')?.textContent).toBe('军团指挥官');
    expect(rows[0].querySelector('code')?.textContent).toBe('代达罗斯之殇');
    expect(rows[1].textContent).toContain('秘术师铠甲');
  });

  it('shows per-hero N5 meta lifecycle, lifesteal alerts, roster archetype filter and universal N5 playbook', () => {
    mount('lang=zh&hero=hoodwink');
    expect(element('.mw-meta-plan').textContent).toContain('摇摆核心');
    expect(element('.mw-meta-plan .mw-alert-pill').textContent).toContain('无任何吸血装');
    fireEvent.click(element('.mw-lifecycle summary'));
    expect(element('.mw-lifecycle').textContent).toContain('行家阵列');
    expect(element('.mw-lifecycle').textContent).toContain('代达罗斯之殇');

    // Roster N5 archetype filter (12 solo carry, 9 flexible, 10 team enabler)
    fireEvent.click(within(element('.mw-arch-pick')).getByRole('button', { name: '单核主C' }));
    expect(roster()).toHaveLength(12);
    fireEvent.click(within(element('.mw-arch-pick')).getByRole('button', { name: '团队光环位' }));
    expect(roster()).toHaveLength(10);
    fireEvent.click(within(element('.mw-arch-pick')).getByRole('button', { name: '全部' }));
    expect(roster()).toHaveLength(31);

    // Switch to Muerta -> no Satanic alert
    fireEvent.click(roster().find(tile => tile.textContent?.includes('琼英碧灵'))!);
    expect(element('.mw-meta-plan .mw-alert-pill').textContent).toContain('无撒旦');

    // Switch to Techies -> has Bloodstone (spell lifesteal), so must NOT show zero-lifesteal alert
    fireEvent.click(roster().find(tile => tile.textContent?.includes('工程师'))!);
    expect(document.querySelector('.mw-meta-plan .mw-alert-pill')).toBeNull();

    // Switch to Arc Warden -> incomplete 3/4 clear record must NOT fabricate a team share percentage
    fireEvent.click(roster().find(tile => tile.textContent?.includes('天穹守望者'))!);
    expect(element('.mw-meta-plan .mw-sample-badge').textContent).not.toContain('%');

    // Open Playbook tab -> Universal N5 Playbook + 3-tab formula switch + 31-hero jump
    fireEvent.click(within(element('.mw-meta-plan')).getByRole('button', { name: /N5 通用公式/ }));
    expect(element('.mw-meta-playbook').textContent).toContain('248,997');
    fireEvent.click(within(element('.mw-meta-playbook')).getByRole('button', { name: '团队光环保核公式' }));
    expect(element('.mw-formula-panel').textContent).toContain('瑞斯图尔的奉献');
    fireEvent.click(within(element('.mw-meta-playbook')).getByRole('button', { name: '强化镶嵌与局外加点' }));
    expect(element('.mw-formula-panel').textContent).toContain('强化增幅');
    fireEvent.click(element('.mw-arch-directory summary'));
    fireEvent.click(within(element('.mw-arch-directory')).getByRole('button', { name: /军团指挥官/ }));
    expect(element('.mw-hero h2').textContent).toBe('军团指挥官');
    expect(element('.mw-meta-plan').textContent).toContain('单核主C');
    expect(transport).not.toHaveBeenCalled();
  });

  it('lets players pick 40/80 integer points, solo/party and Cogliacci/Encore focus in the AI Coach setup bar without fabricating freeform context', async () => {
    transport.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply());
    mount('lang=zh&tab=ask&hero=legion_commander');
    const setup = within(element('.mw-coach-setup'));
    // Default integer budget is 40, with clean round presets (20/40/60/80/100/146)
    expect((element('.mw-setup-input') as HTMLInputElement).value).toBe('40');
    expect(setup.getByRole('button', { name: '40' }).getAttribute('aria-pressed')).toBe('true');
    expect(setup.getByRole('button', { name: '80' }).getAttribute('aria-pressed')).toBe('false');
    expect(setup.getByRole('button', { name: '单排为主' }).getAttribute('aria-pressed')).toBe('true');
    expect(setup.getByRole('button', { name: '木偶王与安可' }).getAttribute('aria-pressed')).toBe('true');

    // Freeform question without touching setup bar must NOT fabricate profile or choice
    change('.mw-talk textarea', '随便问一句');
    fireEvent.submit(element('.mw-talk form'));
    await screen.findByText(advice);
    expect(body(0).profile).toBeUndefined();
    expect(body(0).choice).toBeUndefined();

    // Selecting 80 points + clicking one-click N5 clear plan sends exact structured choice & profile
    fireEvent.click(setup.getByRole('button', { name: '80' }));
    expect((element('.mw-setup-input') as HTMLInputElement).value).toBe('80');
    fireEvent.click(setup.getByRole('button', { name: /按此配置生成 N5 通关方案/ }));
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
    expect(body(1)).toMatchObject({
      mode: 'ask',
      hero: 'legion_commander',
      choice: { points: 80, goal: 'balanced' },
      profile: { queue: 'solo', stuck: 'finale_encore' },
    });
    expect(body(1).question).toContain('80');
    expect(body(1).question).toContain('木偶王与安可');
  });

  it('defaults to Legion Commander in the AI-Native Command Deck, syncs global 40/80 runbar with inline guide & docked Co-Pilot, and loads live N5 win-rate sorting only on click', async () => {
    transport.mockResolvedValueOnce(reply()).mockResolvedValueOnce(Response.json({
      n5: {
        checked: '2026-12-20T06:40:00Z',
        stale: false,
        data: {
          since: '2026-12-15',
          updated: '2026-12-20T06:40:00Z',
          runs: 22343,
          heroes: {
            oracle: { runs: 1480, wins: 1021 },
            legion_commander: { runs: 5027, wins: 3283 },
            sniper: { runs: 4800, wins: 2400 },
          },
        },
      },
    }));
    mount('lang=zh');
    // Defaults to Tier-1 Solo Carry Legion Commander with 0 network calls on mount
    expect(element('.mw-hero h2').textContent).toBe('军团指挥官');
    expect(element('.mw-early-plan h3').textContent).toContain('40');
    expect(element('.mw-dock-brief').textContent).toContain('40');
    expect(transport).not.toHaveBeenCalled();

    // Quick-switch to Marci via Top-5 N5 quick picks bar
    fireEvent.click(within(element('.mw-quick-heroes')).getByRole('button', { name: '玛西' }));
    expect(element('.mw-hero h2').textContent).toBe('玛西');

    // Switching global runbar to 80 points live-updates BOTH inline HeroGuide plan AND docked Co-Pilot
    fireEvent.click(within(element('.mw-runbar')).getByRole('button', { name: '80' }));
    expect(element('.mw-early-plan h3').textContent).toContain('80');
    expect(element('.mw-dock-brief').textContent).toContain('80');

    // 1-click docked Co-Pilot CTA streams plan with exact 80pt + solo + finale_encore context
    fireEvent.click(element('.mw-dock-cta'));
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
    expect(body(0)).toMatchObject({
      mode: 'ask',
      hero: 'marci',
      choice: { points: 80, goal: 'balanced' },
      profile: { queue: 'solo', stuck: 'finale_encore' },
    });

    // Live N5 win-rate sorting inside Hero Command Drawer fetches /api/pve/n5/heroes only on explicit click
    fireEvent.click(element('.mw-sort-n5'));
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(2));
    expect(transport.mock.calls[1][0]).toBe('/api/pve/n5/heroes');
    await waitFor(() => expect(roster()[0].textContent).toContain('神谕者'));
    expect(roster()[0].textContent).toContain('69%');
    expect(roster()[1].textContent).toContain('军团指挥官');
    expect(roster()[1].textContent).toContain('65%');
  });

  it('uses the .mw panel width (not viewport width) in openCoach so narrow DSH panels switch to the Ask tab while wide panels keep the side-by-side dock', () => {
    // Narrow DSH panel (440px) inside a wide window: clicking "Ask about this plan" switches to tab=ask
    mount('lang=zh&hero=sniper&tab=points&points=40');
    const mwNarrow = element('.mw');
    vi.spyOn(mwNarrow, 'getBoundingClientRect').mockReturnValue({
      width: 440, height: 800, top: 0, left: 0, right: 440, bottom: 800, x: 0, y: 0, toJSON: () => ({}),
    });
    fireEvent.click(element('.mw-plan-result > button'));
    expect(element('.mw-deck').getAttribute('data-view')).toBe('ask');
    expect(element('.mw-copilot').classList.contains('is-full')).toBe(true);

    cleanup();
    // Wide panel (1200px): clicking "Ask about this plan" keeps Playbook visible alongside the docked Co-Pilot
    mount('lang=zh&hero=sniper&tab=points&points=40');
    const mwWide = element('.mw');
    vi.spyOn(mwWide, 'getBoundingClientRect').mockReturnValue({
      width: 1200, height: 800, top: 0, left: 0, right: 1200, bottom: 800, x: 0, y: 0, toJSON: () => ({}),
    });
    fireEvent.click(element('.mw-plan-result > button'));
    expect(element('.mw-deck').getAttribute('data-view')).toBe('points');
    expect(element('.mw-copilot').classList.contains('is-docked')).toBe(true);
    expect((element('.mw-talk textarea') as HTMLTextAreaElement).value).toContain('40');
  });

  it('renders InRunAgentCard (socket tools, 15 NPCs, fatal anti-synergies, miluantujian.com link) and dispatches 1-click AI Co-Pilot prompt', async () => {
    transport.mockResolvedValueOnce(reply());
    mount('lang=zh&hero=legion_commander&tab=points&points=40');
    const card = element('.mw-inrun-card');
    expect(transport).not.toHaveBeenCalled();
    expect(card.textContent).toContain('1,500g');
    expect(card.textContent).toContain('3,125g');
    expect(card.textContent).toContain('0%');
    expect(card.querySelector('a[href="https://miluantujian.com/#home"]')).toBeTruthy();

    // Switch to 15 Event NPCs tab (Backstage + Quest)
    fireEvent.click(within(card).getByRole('button', { name: '15 位局内 NPC' }));
    expect(card.textContent).toContain('破烂王');
    expect(card.textContent).toContain('复印哥');
    fireEvent.click(within(card).getByRole('button', { name: /7 位任务 NPC/ }));
    expect(card.textContent).toContain('波戈');

    // Switch to Anti-Synergy traps tab and click 1-click AI Co-Pilot button
    fireEvent.click(within(card).getByRole('button', { name: '致命负协同避坑' }));
    expect(card.textContent).toContain('蛇发女妖宝石 + 虚无之矛');
    fireEvent.click(card.querySelector('.mw-inrun-ask')!);
    await waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
    expect(body(0).question).toContain('蛇发女妖宝石');
  });
});
