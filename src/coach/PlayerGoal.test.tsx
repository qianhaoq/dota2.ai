// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ACCOUNT_STORAGE_KEY } from './accountInput';
import { GOAL_CHECKS_STORAGE_KEY, setFocus, setGoal, type ActiveGoal } from './goalStore';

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
const goal = (accountId: number | null): ActiveGoal => ({
  id: 'g1', goal: { kind: 'deaths_per10_max', max: 2, label: { en: 'At most 2 deaths per 10 minutes', zh: '每 10 分钟死亡不超过 2 次' } } as never,
  action: { en: 'a', zh: 'a' }, findingId: 'deaths.high', fromMatch: 9091400302, fromStart: 1, accountId, heroId: 29, setAt: 1,
});
const at = async (id: number) => {
  recent.mockResolvedValue({ account_id: id, empty_hint: null, matches: [] });
  const r = render(<MemoryRouter initialEntries={[`/p/${id}`]}><Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes></MemoryRouter>);
  await waitFor(() => expect(recent).toHaveBeenCalled());
  await waitFor(() => expect(r.container.querySelector('.cx-recent')).toBeTruthy());
  return r.container;
};

describe('player page: the training goal belongs to its owner (review v2.1 item 5.1)', () => {
  it('another player’s page never shows your goal, focus card, or practice log when you have a bound account', async () => {
    window.localStorage.setItem(ACCOUNT_STORAGE_KEY, String(OWNER));
    setGoal(goal(OWNER));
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

  it('the owner’s page shows it, with a progress bar from the checked games', async () => {
    setGoal(goal(OWNER));
    window.localStorage.setItem(GOAL_CHECKS_STORAGE_KEY, JSON.stringify([
      { goalId: 'g1', matchId: 1, result: 'met', evidence: { en: '', zh: '' } },
      { goalId: 'g1', matchId: 2, result: 'missed', evidence: { en: '', zh: '' } },
      { goalId: 'g1', matchId: 3, result: 'unknown', evidence: { en: '', zh: '' } },
    ]));
    const c = await at(OWNER);
    expect(c.querySelector('.cx-recent-goal')).toBeTruthy();
    const bar = c.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute('aria-valuenow')).toBe('1');
    expect(bar.getAttribute('aria-valuemax')).toBe('2'); // "unknown" is not counted either way
    expect(c.querySelector('.cx-goal-tally')!.textContent).toBe('1 of 2 games met');
  });

  it('nothing checked yet: says so, never a 0/0 bar', async () => {
    setGoal(goal(OWNER));
    const c = await at(OWNER);
    expect(c.querySelector('[role="progressbar"]')).toBeNull();
    expect(c.querySelector('.cx-goal-tally')!.textContent).toMatch(/No game checked against it yet/);
  });

  it('an older goal without an account shows only on the account this browser remembers', async () => {
    setGoal(goal(null));
    expect((await at(OTHER)).querySelector('.cx-recent-goal')).toBeNull();
    cleanup();
    window.localStorage.setItem(ACCOUNT_STORAGE_KEY, String(OWNER));
    expect((await at(OWNER)).querySelector('.cx-recent-goal')).toBeTruthy();
  });

  it('offers zero goal creation buttons and lets returning users clear a legacy saved goal cleanly', async () => {
    setGoal(goal(OWNER));
    const c = await at(OWNER);
    expect(screen.queryByRole('button', { name: /Make this my next-game goal|设为下局目标/ })).toBeNull();
    expect(c.querySelector('.cx-goal-nav')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(window.localStorage.getItem('dota2ai.coach.goal')).toBeNull();
    expect(c.querySelector('.cx-recent-goal')).toBeNull();
    expect(c.querySelector('.cx-goal-nav')).toBeNull();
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

