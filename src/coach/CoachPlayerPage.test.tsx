// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ACCOUNT_STORAGE_KEY, SEEN_STORAGE_KEY, markReviewed } from './accountInput';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'zh', setLang: () => {} }) }));
const recent = vi.fn();
const profile = vi.fn().mockResolvedValue(null);
const resolveVanity = vi.fn().mockResolvedValue(null);
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  fetchRecentMatches: (...a: unknown[]) => recent(...a),
  fetchPlayerProfile: (...a: unknown[]) => profile(...a),
  resolveVanityAccount: (...a: unknown[]) => resolveVanity(...a),
}));
const { CoachPlayerPage, CoachHome } = await import('./CoachApp');
const GAME = { match_id: 9096792210, start_time: 1795000000, duration: 2549, hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', icon: null }, slot: 7, radiant: false, won: false, kda: [7, 5, 23], mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true };

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  recent.mockReset();
  profile.mockReset();
  profile.mockResolvedValue(null);
  resolveVanity.mockReset();
  resolveVanity.mockResolvedValue(null);
});
const at = (url: string) => render(
  <MemoryRouter initialEntries={[url]}>
    <Routes>
      <Route path="/" element={<CoachHome />} />
      <Route path="/p/:accountId" element={<CoachPlayerPage />} />
      <Route path="/r/:matchId" element={<p>report</p>} />
    </Routes>
  </MemoryRouter>,
);

describe('recent games page', () => {
  it('lists games in public read-only view without silently overwriting account, and binds only on explicit click', async () => {
    recent.mockResolvedValue({ account_id: 86745912, empty_hint: null, matches: [
      { match_id: 9096792210, start_time: 1795000000, duration: 2549, hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', icon: null }, slot: 7, radiant: false, won: false, kda: [7, 5, 23], mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true },
    ] });
    profile.mockResolvedValue({ account_id: 86745912, name: 'Ame', avatar: 'https://avatars.steamstatic.com/ame.jpg', rank_tier: 80, source: 'opendota' });
    const { container } = at('/p/86745912');
    await waitFor(() => expect(screen.getByText('幻影刺客')).toBeTruthy());
    expect(recent.mock.calls[0][0]).toBe('86745912');
    expect(container.querySelector('a.cx-recent-row')?.getAttribute('href')).toBe('/r/9096792210?p=7&lang=zh');
    expect(screen.getByText('负')).toBeTruthy();
    // Viewing a player page does NOT silently claim ownership.
    expect(window.localStorage.getItem(ACCOUNT_STORAGE_KEY)).toBeNull();
    expect(screen.getByText('公开查看')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Ame')).toBeTruthy());
    expect(screen.getByText('冠绝一世')).toBeTruthy();

    // Explicit click binds the account and marks seen.
    fireEvent.click(screen.getByRole('button', { name: '这是我，设为我的账号' }));
    expect(window.localStorage.getItem(ACCOUNT_STORAGE_KEY)).toBe('86745912');
    expect(window.localStorage.getItem(SEEN_STORAGE_KEY)).toBe(String(GAME.start_time));
    expect(screen.getByText('我的主账号')).toBeTruthy();
  });

  it('visiting another player never overwrites an already-bound primary account or seenUntil', async () => {
    window.localStorage.setItem(ACCOUNT_STORAGE_KEY, '86745912');
    window.localStorage.setItem(SEEN_STORAGE_KEY, '1794500000');
    recent.mockResolvedValue({ account_id: 99999999, empty_hint: null, matches: [GAME] });
    profile.mockResolvedValue(null);

    at('/p/99999999');
    await waitFor(() => expect(screen.getByText('幻影刺客')).toBeTruthy());
    expect(window.localStorage.getItem(ACCOUNT_STORAGE_KEY)).toBe('86745912');
    expect(window.localStorage.getItem(SEEN_STORAGE_KEY)).toBe('1794500000');
    expect(screen.getByText('公开查看')).toBeTruthy();
    expect(screen.getByRole('button', { name: '添加为我的账号' })).toBeTruthy();
  });

  it('the Steam fallback list: says what is missing, shows no made-up result or K/D/A, and still opens the review on the seat', async () => {
    recent.mockResolvedValue({ account_id: 86745912, empty_hint: null, source: 'steam_web_api', matches: [
      { match_id: 9096792210, start_time: 1795000000, duration: null, hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', icon: null }, slot: 7, radiant: false, won: null, kda: null, mode: null, ranked: true },
    ] });
    const { container } = at('/p/86745912');
    await waitFor(() => expect(screen.getByText('幻影刺客')).toBeTruthy());
    expect(screen.getByRole('status').textContent).toMatch(/OpenDota 暂时不可用，这份列表来自 Steam/);
    expect(container.querySelector('a.cx-recent-row')?.getAttribute('href')).toBe('/r/9096792210?p=7&lang=zh');
    expect(container.querySelector('.cx-recent-result')?.textContent).toBe('—');
    expect(container.querySelector('.cx-recent-kda')?.textContent).toBe('—');
    expect(screen.queryByText('胜')).toBeNull();
    expect(screen.queryByText('负')).toBeNull();
    // Only what is known, with no separator left dangling in front.
    expect(container.querySelector('.cx-recent-meta')?.textContent).toMatch(/^天梯 · \d{4}\/\d{1,2}\/\d{1,2}$/);
  });

  it('an OpenDota list carries no fallback notice', async () => {
    recent.mockResolvedValue({ account_id: 86745912, empty_hint: null, source: 'opendota', matches: [GAME] });
    const { container } = at('/p/86745912');
    await waitFor(() => expect(screen.getByText('幻影刺客')).toBeTruthy());
    expect(screen.queryByText(/这份列表来自 Steam/)).toBeNull();
    expect(container.querySelector('.cx-recent-meta')?.textContent).toMatch(/^全英雄选择 · 天梯 · 42:29 · /);
  });

  it('explains a private profile and does not remember it', async () => {
    recent.mockResolvedValue({ account_id: 1, empty_hint: 'private_or_no_matches', matches: [] });
    at('/p/1');
    await waitFor(() => expect(screen.getByText(/公开比赛数据/)).toBeTruthy());
    expect(window.localStorage.getItem(ACCOUNT_STORAGE_KEY)).toBeNull();
  });
});

describe('home: start from a friend code', () => {
  it('the one input turns a Steam profile link into the recent-games page, resolves vanity URLs when available, and explains fallback otherwise', async () => {
    recent.mockResolvedValue({ account_id: 86745912, empty_hint: null, matches: [] });
    profile.mockResolvedValue(null);
    resolveVanity.mockResolvedValueOnce(null).mockResolvedValueOnce('86745912');
    at('/');
    // One box takes a match ID or a friend code: no second form.
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    const input = screen.getByPlaceholderText('比赛 ID，或 OpenDota / Dotabuff / STRATZ 链接');
    fireEvent.change(input, { target: { value: 'https://steamcommunity.com/id/someone' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/自定义的 Steam 链接/));

    // When server vanity lookup resolves, it opens the player page directly.
    fireEvent.change(input, { target: { value: 'https://steamcommunity.com/id/knownvanity' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(resolveVanity).toHaveBeenCalledWith('knownvanity', expect.any(AbortSignal)));
    await waitFor(() => expect(recent).toHaveBeenCalledWith('86745912', expect.anything()));
  });

  it('the one input turns a SteamID64 profile link directly into the recent-games page', async () => {
    recent.mockResolvedValue({ account_id: 86745912, empty_hint: null, matches: [] });
    profile.mockResolvedValue(null);
    at('/');
    const input = screen.getByPlaceholderText('比赛 ID，或 OpenDota / Dotabuff / STRATZ 链接');
    fireEvent.change(input, { target: { value: 'https://steamcommunity.com/profiles/76561198047011640' } });
    expect(screen.getByRole('button', { name: '列出我的比赛' })).toBeTruthy(); // the button follows what was recognised
    fireEvent.click(screen.getByRole('button', { name: '列出我的比赛' }));
    await waitFor(() => expect(recent).toHaveBeenCalledWith('86745912', expect.anything()));
  });

  it('a bare friend code needs the friend-code mode: in match mode the same number is a match ID (review #211)', async () => {
    recent.mockResolvedValue({ account_id: 86745912, empty_hint: null, matches: [] });
    at('/');
    fireEvent.click(screen.getByRole('radio', { name: '好友码' }));
    const input = screen.getByPlaceholderText('好友码、SteamID64 或个人资料链接');
    fireEvent.change(input, { target: { value: '86745912' } });
    expect(screen.getByRole('button', { name: '列出我的比赛' })).toBeTruthy();
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(recent).toHaveBeenCalledWith('86745912', expect.anything()));
  });

  it('friend-code mode rejects what is not an account instead of opening a match', () => {
    at('/');
    fireEvent.click(screen.getByRole('radio', { name: '好友码' }));
    const input = screen.getByPlaceholderText('好友码、SteamID64 或个人资料链接');
    fireEvent.change(input, { target: { value: 'not an id' } });
    fireEvent.submit(input.closest('form')!);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(recent).not.toHaveBeenCalled();
  });

  it('offers "my recent games" once an account is remembered (no games loaded yet / none)', async () => {
    window.localStorage.setItem(ACCOUNT_STORAGE_KEY, '86745912');
    recent.mockResolvedValue({ account_id: 86745912, empty_hint: 'private_or_no_matches', matches: [] });
    at('/');
    const myGamesLink = await screen.findByText(/我的最近比赛/);
    expect(myGamesLink.closest('a')?.getAttribute('href')).toBe('/p/86745912?lang=zh');
    await waitFor(() => expect(recent).toHaveBeenCalled());
    expect(screen.getByText(/我的最近比赛/)).toBeTruthy();
  });

  it('puts the latest game one tap from its review, and marks it once reviewed', async () => {
    window.localStorage.setItem(ACCOUNT_STORAGE_KEY, '86745912');
    recent.mockResolvedValue({ account_id: 86745912, empty_hint: null, matches: [GAME] });
    const first = at('/');
    await waitFor(() => expect(screen.getByText('复盘这局')).toBeTruthy());
    expect(screen.getByText('复盘这局').closest('a')?.getAttribute('href')).toBe('/r/9096792210?p=7&lang=zh');
    expect(screen.getByText(/全部最近比赛/).closest('a')?.getAttribute('href')).toBe('/p/86745912?lang=zh');
    expect(screen.queryByText('已复盘')).toBeNull();
    first.unmount();
    markReviewed(9096792210);
    at('/');
    await waitFor(() => expect(screen.getByText('已复盘')).toBeTruthy());
  });
});

describe('recent games: new and reviewed', () => {
  it('tags games newer than the last visit, and games already reviewed', async () => {
    const older = { ...GAME, match_id: 1, start_time: 1794000000 };
    recent.mockResolvedValue({ account_id: 86745912, empty_hint: null, matches: [GAME, older] });
    window.localStorage.setItem(ACCOUNT_STORAGE_KEY, '86745912');
    window.localStorage.setItem(SEEN_STORAGE_KEY, '1794500000');
    markReviewed(1);
    const { container } = at('/p/86745912');
    await waitFor(() => expect(container.querySelectorAll('.cx-recent-row')).toHaveLength(2));
    const rows = [...container.querySelectorAll('.cx-recent-row')];
    expect(rows[0].textContent).toContain('新');
    expect(rows[0].textContent).not.toContain('已复盘');
    expect(rows[1].textContent).toContain('已复盘');
    expect(rows[1].textContent).not.toContain('新');
    // This visit has now seen everything up to the newest game.
    expect(window.localStorage.getItem(SEEN_STORAGE_KEY)).toBe(String(GAME.start_time));
  });

  it('shows no "new" tags on a first visit or for a different account', async () => {
    recent.mockResolvedValue({ account_id: 2, empty_hint: null, matches: [GAME] });
    window.localStorage.setItem(ACCOUNT_STORAGE_KEY, '86745912');
    window.localStorage.setItem(SEEN_STORAGE_KEY, '1');
    const { container } = at('/p/2');
    await waitFor(() => expect(container.querySelectorAll('.cx-recent-row')).toHaveLength(1));
    expect(container.querySelector('.cx-tag--new')).toBeNull();
    // Localized W–L tally in Chinese and clean metadata line below h1 (no pre-heading eyebrow pill stack).
    expect(container.textContent).toContain('0胜 – 1负');
    expect(container.querySelector('.pl-owner-pill')).toBeNull();
    expect(container.querySelector('.pl-meta-line')).toBeTruthy();
  });

  it('filters by match type (Ranked / Unranked / Turbo / PVE), recalculates mode stats, and computes pure-Ranked losing streak ignoring Turbo & PVE wins', async () => {
    const mk = (id: number, overrides: Record<string, any>) => ({
      ...GAME,
      match_id: id,
      start_time: 1796000000 - id * 1000,
      ...overrides,
    });
    recent.mockResolvedValue({
      account_id: 86745912,
      empty_hint: null,
      source: 'opendota',
      matches: [
        // Most recent is a Turbo win, followed by a PVE win, then 3 consecutive Ranked losses!
        mk(1, { won: true, ranked: false, game_mode: 23, lobby_type: 0, match_type: 'turbo', is_turbo: true, is_pve: false, mode: { en: 'Turbo', zh: '加速模式' }, hero: { id: 1, en: 'Anti-Mage', zh: '敌法师', icon: null } }),
        mk(2, { won: true, ranked: false, game_mode: 22, lobby_type: 4, match_type: 'pve', is_pve: true, match_type_label: { en: 'Co-op vs Bots', zh: '合作人机' }, hero: { id: 2, en: 'Axe', zh: '斧王', icon: null } }),
        mk(3, { won: false, ranked: true, game_mode: 22, lobby_type: 7, match_type: 'ranked', is_pve: false }),
        mk(4, { won: false, ranked: true, game_mode: 22, lobby_type: 7, match_type: 'ranked', is_pve: false }),
        mk(5, { won: false, ranked: true, game_mode: 22, lobby_type: 7, match_type: 'ranked', is_pve: false }),
        mk(6, { won: true, ranked: false, game_mode: 22, lobby_type: 0, match_type: 'unranked', is_pve: false, hero: { id: 3, en: 'Bane', zh: '祸乱之源', icon: null } }),
      ],
    });
    const { container } = at('/p/86745912');
    await waitFor(() => expect(container.querySelectorAll('.cx-recent-row')).toHaveLength(6));

    // Pure Ranked losing streak card shows 3 losses despite the Turbo & PVE wins on top!
    expect(container.textContent).toContain('天梯 3 连败');
    // Overall All stats: 3W - 3L (50%)
    expect(container.textContent).toContain('3胜 – 3负');

    // Mode filter pills appear for each present bucket
    const rankedBtn = screen.getByRole('button', { name: '天梯' });
    const turboBtn = screen.getByRole('button', { name: '加速' });
    const pveBtn = screen.getByRole('button', { name: '人机·PVE' });
    const unrankedBtn = screen.getByRole('button', { name: '普通' });
    expect(rankedBtn).toBeTruthy();
    expect(turboBtn).toBeTruthy();
    expect(pveBtn).toBeTruthy();
    expect(unrankedBtn).toBeTruthy();

    // Clicking 天梯 narrows list to 3 rows and recalculates stats to 0W - 3L (0%)
    fireEvent.click(rankedBtn);
    expect(container.querySelectorAll('.cx-recent-row')).toHaveLength(3);
    expect(container.textContent).toContain('0胜 – 3负');

    // Clicking 加速 narrows list to 1 row and shows 1W - 0L (100%)
    fireEvent.click(turboBtn);
    expect(container.querySelectorAll('.cx-recent-row')).toHaveLength(1);
    expect(container.textContent).toContain('敌法师');
    expect(container.textContent).toContain('1胜 – 0负');

    // Clicking 人机·PVE shows the Co-op vs Bots row with its mode badge
    fireEvent.click(pveBtn);
    expect(container.querySelectorAll('.cx-recent-row')).toHaveLength(1);
    expect(container.textContent).toContain('合作人机');
  });
});

describe('recent game list recovery and progressive disclosure', () => {
  it('retries a failed list, expands beyond eight games, and scopes the record to the selected hero', async () => {
    const matches = Array.from({ length: 9 }, (_, i) => ({
      ...GAME, match_id: GAME.match_id - i, start_time: GAME.start_time - i * 3600,
      ...(i === 8 ? { hero: { id: 2, en: 'Axe', zh: '斧王', icon: null }, won: true } : {}),
    }));
    recent.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ account_id: 86745912, matches });
    const { container } = at('/p/86745912');
    fireEvent.click(await screen.findByRole('button', { name: '重试' }));
    const expand = await screen.findByRole('button', { name: '查看全部 9 场' });
    const rows = () => container.querySelectorAll('a.cx-recent-row');
    expect(rows()).toHaveLength(8);
    expect(screen.getByText('1胜 – 8负')).toBeTruthy();
    fireEvent.click(expand);
    expect(rows()).toHaveLength(9);
    fireEvent.click(screen.getByRole('button', { name: '斧王' }));
    expect(rows()).toHaveLength(1);
    expect(rows()[0].getAttribute('href')).toBe('/r/9096792202?p=7&lang=zh');
    expect(screen.getByText('1胜 – 0负')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }));
    expect(rows()).toHaveLength(8);
    expect(screen.getByText('1胜 – 8负')).toBeTruthy();
    expect(recent).toHaveBeenCalledTimes(2);
  });
});
