// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  FOCUS_ARCHIVE_STORAGE_KEY,
  FOCUS_CHECKS_STORAGE_KEY,
  activeFocus,
  focusArchive,
  saveFocusCheck,
  setFocus,
  summarizePracticeLog,
  type FocusCard,
} from '../coach/goalStore';
import { CoachPlayerPage } from '../coach/CoachApp';

const card = (over: Partial<FocusCard> = {}): FocusCard => ({
  id: '9101:axe:post_fight_objectives',
  title: 'Push tower after won fights',
  cue: 'When 2+ enemies die near mid',
  action: 'Hit tier 1 instead of jungling',
  why: 'Three won fights ended with zero tower damage.',
  check_domain: 'post_fight_objectives',
  fromMatch: 9101,
  hero: 'axe',
  accountId: '123456',
  setAt: 1000,
  ...over,
});

describe('PR-23: Focus Archive persistence & summarizePracticeLog', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('preserves historical focus cards across card switches and active clears, and caps archive at 20', () => {
    const c1 = card({ id: '1:axe:laning_trading', title: 'Trade with creep aggro', check_domain: 'laning_trading', setAt: 100 });
    const c2 = card({ id: '2:axe:post_fight_objectives', title: 'Push after fights', check_domain: 'post_fight_objectives', setAt: 200 });

    setFocus(c1);
    setFocus(c2);
    expect(activeFocus()?.id).toBe(c2.id);
    expect(focusArchive().map((x) => x.id)).toEqual([c1.id, c2.id]);

    // Clearing active focus preserves the archive!
    setFocus(null);
    expect(activeFocus()).toBeNull();
    expect(focusArchive().map((x) => x.id)).toEqual([c1.id, c2.id]);

    // Updating an existing card moves it to the end without duplicating
    setFocus({ ...c1, title: 'Updated trade cue' });
    expect(focusArchive().map((x) => x.id)).toEqual([c2.id, c1.id]);
    expect(focusArchive()[1].title).toBe('Updated trade cue');

    // Archive cap at 20 distinct cards
    for (let i = 0; i < 25; i += 1) {
      setFocus(card({ id: `cap:${i}`, title: `Card ${i}`, setAt: 1000 + i }));
    }
    expect(focusArchive()).toHaveLength(20);
    expect(focusArchive()[0].id).toBe('cap:5');
    expect(focusArchive()[19].id).toBe('cap:24');
  });

  it('enforces strict cross-account isolation, backfills pre-archive active cards, deduplicates multi-lang checks, and tolerates corrupt storage', () => {
    const ownCard = card({ id: 'own:1', accountId: '111', check_domain: 'post_fight_objectives' });
    const otherCard = card({ id: 'other:1', accountId: '222', title: 'Secret other card', check_domain: 'buyback_discipline' });
    const legacyCard = card({ id: 'legacy:1', accountId: null, title: 'Legacy no-account card', check_domain: 'warding_and_smokes' });

    const checks = [
      // Same (focusId, matchId, hero) checked in both en and zh -> deduped by newest checkedAt (zh wins: practiced)
      { focusId: 'own:1', matchId: 9201, hero: 'axe', lang: 'en' as const, verdict: 'needs_work' as const, commentary: 'Old check', refs: [], checkedAt: 100 },
      { focusId: 'own:1', matchId: 9201, hero: 'axe', lang: 'zh' as const, verdict: 'practiced' as const, commentary: 'Latest check', refs: [], checkedAt: 200 },
      // Second follow-up match on ownCard
      { focusId: 'own:1', matchId: 9202, hero: 'sven', lang: 'en' as const, verdict: 'not_triggered' as const, commentary: 'Short stomp', refs: [], checkedAt: 300 },
      // Check belonging to account 222's card -> MUST NEVER leak into account 111
      { focusId: 'other:1', matchId: 9203, hero: 'lion', lang: 'en' as const, verdict: 'practiced' as const, commentary: 'Other account', refs: [], checkedAt: 400 },
      // Check belonging to legacy card (no accountId) -> included ONLY when rememberedAccountId === accountId
      { focusId: 'legacy:1', matchId: 9204, hero: 'cm', lang: 'en' as const, verdict: 'needs_work' as const, commentary: 'Ward timing', refs: [], checkedAt: 500 },
      // Corrupted check entry -> ignored safely
      { focusId: 'own:1', matchId: -1, hero: 'axe', lang: 'en' as const, verdict: 'practiced' as const, commentary: 'Bad match', refs: [], checkedAt: 600 },
    ];

    // Viewing account 111 when browser remembers 111: sees ownCard + legacyCard (backfilled via activeCard), NEVER otherCard
    const for111 = summarizePracticeLog([ownCard, otherCard], checks, {
      accountId: '111',
      rememberedAccountId: '111',
      activeCard: legacyCard,
    });
    expect(for111.totalCards).toBe(2);
    expect(for111.totalChecks).toBe(3);
    expect(for111.verdicts).toEqual({ practiced: 1, needs_work: 1, not_triggered: 1 });
    expect(for111.recentChecks.map((c) => c.matchId)).toEqual([9204, 9202, 9201]);
    expect(for111.recentChecks[2].commentary).toBe('Latest check');
    expect(for111.byDomain.map((d) => d.domain)).toEqual(['post_fight_objectives', 'warding_and_smokes']);

    // Viewing account 222 when browser remembers 111: sees ONLY otherCard, NEVER ownCard or legacyCard!
    const for222 = summarizePracticeLog([ownCard, otherCard, legacyCard], checks, {
      accountId: '222',
      rememberedAccountId: '111',
      activeCard: legacyCard,
    });
    expect(for222.totalCards).toBe(1);
    expect(for222.totalChecks).toBe(1);
    expect(for222.recentChecks.map((c) => c.focusId)).toEqual(['other:1']);

    // Corrupt localStorage JSON & bogus domain do not throw
    window.localStorage.setItem(FOCUS_ARCHIVE_STORAGE_KEY, '{not valid json');
    window.localStorage.setItem(FOCUS_CHECKS_STORAGE_KEY, 'not-an-array');
    expect(focusArchive()).toEqual([]);
    window.localStorage.setItem(FOCUS_ARCHIVE_STORAGE_KEY, JSON.stringify([
      null,
      { id: 'bad', title: 'Bogus', cue: 'c', action: 'a', check_domain: 'not_a_real_domain' },
      ownCard,
    ]));
    expect(focusArchive().map((x) => x.id)).toEqual(['own:1']);
  });

  it('renders Practice Log on CoachPlayerPage even after clearing active focus, and hides for empty or unrelated accounts', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/recent')) {
        return new Response(JSON.stringify({
          account_id: 123456,
          source: 'opendota',
          empty_hint: null,
          matches: [],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Empty archive -> Practice log hidden cleanly
    const rEmpty = render(
      <MemoryRouter initialEntries={['/p/123456?lang=en']}>
        <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText(/No public games/);
    expect(screen.queryByText('Practice log')).toBeNull();
    rEmpty.unmount();

    // 2. Archive with 2 cards + check, then clear active focus -> Practice log STILL renders with domain badges & match link
    setFocus(card({ id: 'c1', accountId: '123456', title: 'Push tower after won fights', check_domain: 'post_fight_objectives' }));
    saveFocusCheck({
      focusId: 'c1',
      matchId: 9305,
      hero: 'beastmaster',
      lang: 'en',
      verdict: 'practiced',
      commentary: 'Took mid T1 immediately after 24:10 fight.',
      refs: [],
      checkedAt: 2000,
    });
    setFocus(card({ id: 'c2', accountId: '123456', title: 'Hold buyback past 30m', check_domain: 'buyback_discipline' }));
    setFocus(null);

    const rOwn = render(
      <MemoryRouter initialEntries={['/p/123456?lang=en']}>
        <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Practice log');
    expect(screen.getByText('2 focus card(s) · 1 check(s) · 1 practiced')).toBeTruthy();
    expect(screen.getByText('Post-fight objectives')).toBeTruthy();
    expect(screen.getByText('Buyback discipline')).toBeTruthy();
    const link = screen.getByRole('link', { name: '#9305 · Push tower after won fights' });
    expect(link.getAttribute('href')).toBe('/r/9305?hero=beastmaster&lang=en');
    rOwn.unmount();

    // 3. Another account (/p/999999) MUST NOT see 123456's Practice log
    render(
      <MemoryRouter initialEntries={['/p/999999?lang=en']}>
        <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText(/No public games/);
    expect(screen.queryByText('Practice log')).toBeNull();
    expect(screen.queryByText(/Push tower after won fights/)).toBeNull();
  });
});
