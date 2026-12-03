// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { bindAccount } from '../user/userStore';
import { activeFocus } from '../coach/goalStore';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'zh', setLang: () => {} }) }));

const availability = vi.fn();
const scoreboard = vi.fn();
const reviewStatus = vi.fn();
const prepare = vi.fn();
const reviewStart = vi.fn();

vi.mock('../coach/api', async (orig) => ({
  ...(await orig<typeof import('../coach/api')>()),
  fetchScoreboard: (...a: unknown[]) => scoreboard(...a),
}));
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  fetchAvailability: (...a: unknown[]) => availability(...a),
  fetchReview: (...a: unknown[]) => reviewStatus(...a),
  prepareMatch: (...a: unknown[]) => prepare(...a),
  startReview: (...a: unknown[]) => reviewStart(...a),
  fetchEvidence: vi.fn(async () => ({ record: null })),
}));

const { AgentMatchPage } = await import('./AgentMatchPage');

const ROSTER = [
  { hero: 'phantom_assassin', team: 'radiant' as const, hero_id: 44, en: 'Phantom Assassin', zh: '幻影刺客' },
  { hero: 'axe', team: 'dire' as const, hero_id: 2, en: 'Axe', zh: '斧王' },
];

const BOARD = {
  schema: 'dota2.ai/scoreboard@1',
  match: {
    id: 9096792210, duration: 2400, radiant_win: true, score: [32, 20], patch: '7.42',
    mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true, start_time: 1795000000,
    parsed: true, replay_available: true, turbo: false, source: 'opendota',
  },
  players: [
    {
      slot: 0, radiant: true,
      hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', slug: 'phantom_assassin', img: null, icon: null },
      role: null, account_id: 86745912, rank_tier: 60,
      kda: [12, 3, 9], last_hits: 280, denies: 12, gpm: 680, xpm: 720, net_worth: 26000,
      hero_damage: 34000, tower_damage: 6000, level: 24, obs_placed: 0, items: [], benchmarks: null,
    },
    {
      slot: 5, radiant: false,
      hero: { id: 2, en: 'Axe', zh: '斧王', slug: 'axe', img: null, icon: null },
      role: null, account_id: 55555555, rank_tier: 60,
      kda: [5, 8, 10], last_hits: 190, denies: 4, gpm: 430, xpm: 510, net_worth: 16000,
      hero_damage: 19000, tower_damage: 800, level: 19, obs_placed: 0, items: [], benchmarks: null,
    },
  ],
  timeline: null,
  spikes: null,
  data_gaps: [],
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  availability.mockReset();
  scoreboard.mockReset();
  reviewStatus.mockReset();
  prepare.mockReset();
  reviewStart.mockReset();
});

const renderMatch = (url: string) => render(
  <MemoryRouter initialEntries={[url]}>
    <Routes>
      <Route path="/r/:matchId" element={<AgentMatchPage />} />
    </Routes>
  </MemoryRouter>,
);

describe('AgentMatchPage user identity integration', () => {
  it('auto-selects the bound player hero without starting paid review, and allows switching hero without re-locking', async () => {
    bindAccount('86745912');
    availability.mockResolvedValue({ trace: true, model_configured: true, can_parse: true, heroes: ROSTER, models: ['deepseek'], default_model: 'deepseek' });
    scoreboard.mockResolvedValue(BOARD);
    reviewStatus.mockResolvedValue({ status: 'none' });

    renderMatch('/r/9096792210');

    // Automatically resolves to Phantom Assassin (account_id 86745912) with auto-detected pill.
    await waitFor(() => expect(screen.getByText('你的英雄')).toBeTruthy());
    expect(screen.getAllByText('幻影刺客').length).toBeGreaterThan(0);
    // Must NEVER auto-start a paid parse or LLM review.
    expect(prepare).not.toHaveBeenCalled();
    expect(reviewStart).not.toHaveBeenCalled();

    // Clicking "换英雄" returns cleanly to HeroPickerView without immediately bouncing back.
    fireEvent.click(screen.getByRole('button', { name: '换英雄' }));
    await waitFor(() => expect(screen.getByText('你玩的是哪个英雄？')).toBeTruthy());
    expect(screen.queryByText('你的英雄')).toBeNull();
  });

  it('does not auto-select on teammate share links (?ref=team)', async () => {
    bindAccount('86745912');
    availability.mockResolvedValue({ trace: true, model_configured: true, can_parse: true, heroes: ROSTER, models: ['deepseek'], default_model: 'deepseek' });
    scoreboard.mockResolvedValue(BOARD);
    reviewStatus.mockResolvedValue({ status: 'none' });

    renderMatch('/r/9096792210?ref=team');
    await waitFor(() => expect(screen.getByText('你玩的是哪个英雄？')).toBeTruthy());
    expect(screen.queryByText('你的英雄')).toBeNull();
  });

  it('attributes pinned Focus Card to the matching scoreboard account and avoids attributing a stranger hero to my account', async () => {
    bindAccount('11111111'); // primary
    bindAccount('86745912', { setPrimary: false }); // alt account playing PA in BOARD

    availability.mockResolvedValue({ trace: true, model_configured: true, can_parse: true, heroes: ROSTER, models: ['deepseek'], default_model: 'deepseek' });
    scoreboard.mockResolvedValue(BOARD);
    const readyReview = (hero: string) => ({
      status: 'ready',
      prompt_version: 107,
      latest_prompt_version: 107,
      verification: { dropped: 0 },
      review: {
        schema: 'dota2.ai/deep-review@1',
        match_id: 9096792210,
        hero,
        lang: 'zh',
        verdict: '测试结论',
        findings: [],
        next_game_focus: {
          title: '控盾前留买活',
          cue: '35 分钟后二代盾刷新前',
          action: '身上保留买活钱再接团',
          why: '无买活阵亡导致高地直接告破',
          check_domain: 'buyback_discipline',
        },
      },
    });

    // 1. Pinning on my linked alt hero (PA, 86745912) attributes Focus Card to 86745912 (not primary 11111111).
    reviewStatus.mockResolvedValue(readyReview('phantom_assassin'));
    const view1 = renderMatch('/r/9096792210?hero=phantom_assassin');
    await waitFor(() => expect(screen.getAllByText('控盾前留买活').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: /置顶为下局练习课题|设为下局练习课题|设为下局目标/ })[0]);
    expect(activeFocus()?.accountId).toBe('86745912');
    view1.unmount();

    // 2. Pinning on a stranger's hero (Axe, 55555555) does NOT mis-attribute to my accounts.
    reviewStatus.mockResolvedValue(readyReview('axe'));
    renderMatch('/r/9096792210?hero=axe');
    await waitFor(() => expect(screen.getAllByText('控盾前留买活').length).toBeGreaterThan(0));
    fireEvent.click(screen.getAllByRole('button', { name: /置顶为下局练习课题|设为下局练习课题|设为下局目标/ })[0]);
    expect(activeFocus()?.accountId).toBeNull();
  });
});
