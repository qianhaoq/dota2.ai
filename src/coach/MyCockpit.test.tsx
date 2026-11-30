// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { bindAccount, markAccountSeen, markMatchReviewed } from '../user/userStore';
import { saveFocusCheck, setFocus } from './goalStore';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'zh', setLang: () => {} }) }));

const recent = vi.fn();
const profile = vi.fn().mockResolvedValue(null);
const trends = vi.fn().mockResolvedValue(null);
const resolveVanity = vi.fn().mockResolvedValue(null);

vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  fetchRecentMatches: (...a: unknown[]) => recent(...a),
  fetchPlayerProfile: (...a: unknown[]) => profile(...a),
  fetchPlayerTrends: (...a: unknown[]) => trends(...a),
  resolveVanityAccount: (...a: unknown[]) => resolveVanity(...a),
}));

const { CoachHome } = await import('./CoachApp');

const MATCH_A = {
  match_id: 9101000001,
  start_time: 1796000000,
  duration: 2400,
  hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', icon: null },
  slot: 0,
  radiant: true,
  won: true,
  kda: [14, 2, 10],
  mode: { en: 'All Pick', zh: '全英雄选择' },
  ranked: true,
};
const MATCH_B = {
  match_id: 9100900000,
  start_time: 1795000000,
  duration: 2100,
  hero: { id: 2, en: 'Axe', zh: '斧王', icon: null },
  slot: 5,
  radiant: false,
  won: false,
  kda: [4, 7, 11],
  mode: { en: 'All Pick', zh: '全英雄选择' },
  ranked: false,
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  recent.mockReset();
  profile.mockReset();
  profile.mockResolvedValue(null);
  trends.mockReset();
  trends.mockResolvedValue(null);
  resolveVanity.mockReset();
  resolveVanity.mockResolvedValue(null);
});

const renderHome = () => render(
  <MemoryRouter initialEntries={['/']}>
    <Routes>
      <Route path="/" element={<CoachHome />} />
      <Route path="/p/:accountId" element={<p data-testid="player-route">player</p>} />
      <Route path="/r/:matchId" element={<p data-testid="match-route">match</p>} />
    </Routes>
  </MemoryRouter>,
);

describe('MyCockpit (bound-user home)', () => {
  it('replaces guest landing with personal cockpit showing latest game, focus check CTA, habits trends, practice log, and filtered matches', async () => {
    bindAccount('86745912', { label: '大号' });
    markAccountSeen('86745912', 1795500000);
    markMatchReviewed(MATCH_B.match_id, { hero: 'axe', accountId: '86745912' });
    setFocus({
      id: '9100900000:axe:buyback_discipline',
      title: '35 分钟后留买活再接团',
      cue: '二代盾或高地团前',
      action: '保留买活钱不强行补小件',
      why: '无买活阵亡丢高地',
      check_domain: 'buyback_discipline',
      fromMatch: MATCH_B.match_id,
      hero: 'axe',
      lang: 'zh',
      accountId: '86745912',
      setAt: 1795000500,
    });
    saveFocusCheck({
      focusId: '9100900000:axe:buyback_discipline',
      matchId: 9100950000,
      hero: 'axe',
      lang: 'zh',
      verdict: 'practiced',
      commentary: '38 分钟团战保留了买活经济。',
      refs: [],
      checkedAt: 1795200000,
    });

    recent.mockResolvedValue({ account_id: 86745912, empty_hint: null, matches: [MATCH_A, MATCH_B] });
    profile.mockResolvedValue({ account_id: 86745912, name: 'Somnus', avatar: 'https://avatars.steamstatic.com/s.jpg', rank_tier: 80, source: 'opendota' });
    trends.mockResolvedValue({
      schema: 'dota2.ai/player-trends@1',
      games_parsed: 4,
      games_considered: 4,
      enough_sample: true,
      match_ids: [1, 2, 3, 4],
      heroes_played: [],
      laning: { avg_last_hits_at_10: { value: 62.5, sample_games: 4 }, avg_deaths_before_10: { value: 1.2, sample_games: 4 } },
      farm_tempo: { avg_idle_10_to_20_s: { value: 45, sample_games: 4 }, avg_idle_after_10_s: null, avg_lane_gold_share_after_10: null },
      fights_and_objectives: { fight_participation_rate: { value: 0.72, sample_games: 4 }, post_won_fight_objective_rate: null },
      wards: null,
      key_items: {},
      buyback_discipline: { late_deaths_without_buyback_per_late_game: null, diebacks_within_60s_total: null },
    });

    const { container } = renderHome();

    // Still strictly 1 textbox on the home page (the compact lookup input).
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    await waitFor(() => expect(screen.getByText('Somnus')).toBeTruthy());
    expect(screen.getByText('冠绝一世')).toBeTruthy();
    expect(screen.getByText('我的复盘工作台')).toBeTruthy();
    // Latest game + focus card with direct CTA to check latest game.
    expect(screen.getByText('复盘这局').closest('a')?.getAttribute('href')).toBe('/r/9101000001?p=0&lang=zh');
    expect(screen.getByText('35 分钟后留买活再接团')).toBeTruthy();
    expect(screen.getByText(/用最新一局检验课题/).closest('a')?.getAttribute('href')).toBe('/r/9101000001?p=0&lang=zh');
    // Habits snapshot + Practice Log rendered on cockpit.
    expect(screen.getByText('近期习惯快照')).toBeTruthy();
    expect(screen.getByText('62.5')).toBeTruthy();
    expect(screen.getByText('跨场练习成长日志')).toBeTruthy();
    expect(screen.getByText('38 分钟团战保留了买活经济。')).toBeTruthy();

    // Filtering recent preview works (Unreviewed hides MATCH_B).
    expect(container.querySelectorAll('.ck-recent .cx-recent-row')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '未复盘' }));
    expect(container.querySelectorAll('.ck-recent .cx-recent-row')).toHaveLength(1);
    expect(container.querySelector('.ck-recent .cx-recent-row')?.textContent).toContain('幻影刺客');
  });

  it('switches between linked accounts cleanly and keeps Focus Cards isolated per account', async () => {
    bindAccount('11111111', { label: '大号' });
    bindAccount('22222222', { setPrimary: false, label: '开黑小号' });
    setFocus({
      id: '9100900000:axe:buyback_discipline',
      title: '大号专属练习课题',
      cue: '高地前',
      action: '留买活',
      why: '掉高地',
      check_domain: 'buyback_discipline',
      fromMatch: 9100900000,
      hero: 'axe',
      lang: 'zh',
      accountId: '11111111',
      setAt: 1795000500,
    });
    recent.mockImplementation(async (id: string) => ({
      account_id: Number(id),
      empty_hint: null,
      matches: id === '11111111' ? [MATCH_A] : [MATCH_B],
    }));

    renderHome();
    await waitFor(() => expect(screen.getByText('幻影刺客')).toBeTruthy());
    expect(screen.getByText('大号专属练习课题')).toBeTruthy();

    // Switch to alt account right from the cockpit switcher.
    fireEvent.click(screen.getByRole('button', { name: '开黑小号' }));
    await waitFor(() => expect(screen.getByText('斧王')).toBeTruthy());
    expect(screen.queryByText('大号专属练习课题')).toBeNull();
    expect(screen.getByText('还没有置顶练习课题')).toBeTruthy();
  });

  it('keeps accountless Focus Cards unassigned even when switching primary accounts', async () => {
    bindAccount('11111111', { label: '大号' });
    bindAccount('22222222', { setPrimary: false, label: '小号' });
    setFocus({
      id: '9100900000:axe:buyback_discipline',
      title: '他人对局的未归属课题',
      cue: '高地前',
      action: '留买活',
      why: '掉高地',
      check_domain: 'buyback_discipline',
      fromMatch: 9100900000,
      hero: 'axe',
      lang: 'zh',
      accountId: null,
      setAt: 1795000500,
    });
    recent.mockImplementation(async (id: string) => ({
      account_id: Number(id),
      empty_hint: null,
      matches: id === '11111111' ? [MATCH_A] : [MATCH_B],
    }));

    renderHome();
    await waitFor(() => expect(screen.getByText('幻影刺客')).toBeTruthy());
    expect(screen.queryByText('他人对局的未归属课题')).toBeNull();
    expect(screen.getByText('还没有置顶练习课题')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '小号' }));
    await waitFor(() => expect(screen.getByText('斧王')).toBeTruthy());
    expect(screen.queryByText('他人对局的未归属课题')).toBeNull();
    expect(screen.getByText('还没有置顶练习课题')).toBeTruthy();
  });

  it('does not offer the focus-check CTA when the latest recent match is older than or equal to fromMatch', async () => {
    bindAccount('86745912', { label: '大号' });
    setFocus({
      id: '9101000001:phantom_assassin:buyback_discipline',
      title: '新对局置顶课题',
      cue: '二代盾前',
      action: '保留买活钱',
      why: '避免无买活掉高地',
      check_domain: 'buyback_discipline',
      fromMatch: MATCH_A.match_id, // 9101000001 — newer than MATCH_B (9100900000)
      hero: 'phantom_assassin',
      lang: 'zh',
      accountId: '86745912',
      setAt: 1796000500,
    });
    // Recent match feed is behind fromMatch (only has older MATCH_B).
    recent.mockResolvedValue({ account_id: 86745912, empty_hint: null, matches: [MATCH_B] });

    renderHome();
    await waitFor(() => expect(screen.getByText('斧王')).toBeTruthy());
    expect(screen.getByText('新对局置顶课题')).toBeTruthy();
    expect(screen.queryByText(/用最新一局检验课题/)).toBeNull();
  });

  it('keeps zero-friction guest landing when no account is bound and offers top-bar Bind account entry', () => {
    const { container } = renderHome();
    expect(container.querySelector('.ck')).toBeNull();
    expect(container.querySelector('.hm-first')).not.toBeNull();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '绑定账号' })).toBeTruthy();
  });
});
