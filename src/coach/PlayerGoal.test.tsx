// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ACCOUNT_STORAGE_KEY } from './accountInput';
import { setFocus } from './goalStore';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', setLang: () => {} }) }));
const recent = vi.fn();
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  fetchRecentMatches: (...a: unknown[]) => recent(...a),
  fetchPlayerProfile: vi.fn(async () => null),
}));
const { CoachPlayerPage } = await import('./CoachApp');

afterEach(() => { cleanup(); window.localStorage.clear(); recent.mockReset(); });
const OWNER = 86745912;
const OTHER = 12345678;

const at = async (id: number) => {
  recent.mockResolvedValue({ account_id: id, empty_hint: null, matches: [] });
  const r = render(
    <MemoryRouter initialEntries={[`/p/${id}`]}>
      <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(recent).toHaveBeenCalled());
  await waitFor(() => expect(r.container.querySelector('.cx-recent')).toBeTruthy());
  return r.container;
};

describe('player page: private focus state isolation & legacy mechanical goal retirement', () => {
  it('another player’s page never shows your legacy goal, focus card, or practice log when you have a bound account', async () => {
    window.localStorage.setItem(ACCOUNT_STORAGE_KEY, String(OWNER));
    window.localStorage.setItem('dota2ai.coach.goal', JSON.stringify({
      id: 'g1',
      goal: { kind: 'deaths_per10_max', max: 2, label: { en: 'At most 2 deaths per 10 minutes', zh: '每 10 分钟死亡不超过 2 次' } },
      action: { en: 'a', zh: 'a' },
      findingId: 'deaths.high',
      fromMatch: 9091400302,
      fromStart: 1,
      accountId: OWNER,
      heroId: 29,
      setAt: 1,
    }));
    setFocus({
      id: '9091400302:tidehunter:fight_positioning_and_spells',
      title: 'Hold Ravage for BKB timings',
      cue: 'When enemy carry shows',
      action: 'Wait out first BKB',
      why: 'Wasted Ravage twice',
      check_domain: 'fight_positioning_and_spells',
      fromMatch: 9091400302,
      hero: 'tidehunter',
      lang: 'en',
      accountId: String(OWNER),
      setAt: 100,
    });
    const c = await at(OTHER);
    expect(c.querySelector('.cx-recent-goal')).toBeNull();
    expect(c.querySelector('.pl-focus')).toBeNull();
    expect(c.querySelector('.pl-practice-log')).toBeNull();
    expect(window.localStorage.getItem(ACCOUNT_STORAGE_KEY)).toBe(String(OWNER));
  });

  it('renders no GoalNavBadge, legacy goal card, or progress bar even if stale goal keys exist in localStorage', async () => {
    window.localStorage.setItem('dota2ai.coach.goal', JSON.stringify({
      id: 'g1',
      goal: { kind: 'deaths_per10_max', max: 2, label: { en: 'At most 2 deaths per 10 minutes', zh: '每 10 分钟死亡不超过 2 次' } },
      action: { en: 'a', zh: 'a' },
      findingId: 'deaths.high',
      fromMatch: 9091400302,
      fromStart: 1,
      accountId: OWNER,
      heroId: 29,
      setAt: 1,
    }));
    window.localStorage.setItem('dota2ai.coach.goalChecks', JSON.stringify([
      { goalId: 'g1', matchId: 1, result: 'met', evidence: { en: '', zh: '' } },
    ]));
    const c = await at(OWNER);
    expect(c.querySelector('.cx-recent-goal')).toBeNull();
    expect(c.querySelector('.cx-goal-nav')).toBeNull();
    expect(c.querySelector('[role="progressbar"]')).toBeNull();
    expect(screen.queryByRole('button', { name: /Make this my next-game goal|设为下局目标/ })).toBeNull();
  });
});

describe('player page: rows from Steam GC history (no K/D/A, no seat)', () => {
  it('shows unknown K/D/A as "—" (never 0/0/0) and links to the match without a seat', async () => {
    recent.mockResolvedValue({ account_id: OWNER, empty_hint: null, matches: [
      { match_id: 9100000002, start_time: 1795000000, duration: 2400, hero: { id: 67, en: 'Spectre', zh: '幽鬼', icon: null }, slot: null, radiant: null, won: true, kda: null, mode: null, ranked: true },
    ] });
    const r = render(<MemoryRouter initialEntries={[`/p/${OWNER}`]}><Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes></MemoryRouter>);
    await waitFor(() => expect(r.container.querySelector('.cx-recent-row')).toBeTruthy());
    expect(r.container.querySelector('.cx-recent-kda')!.textContent).toBe('—');
    const href = r.container.querySelector('.cx-recent-row')!.getAttribute('href')!;
    expect(href).toBe('/r/9100000002?lang=en');
    expect(r.container.textContent).not.toContain('0/0/0');
  });
});
