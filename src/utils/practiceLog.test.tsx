// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  FOCUS_ARCHIVE_CHANGED_EVENT,
  FOCUS_ARCHIVE_STORAGE_KEY,
  FOCUS_BY_ACCOUNT_STORAGE_KEY,
  FOCUS_CHANGED_EVENT,
  FOCUS_CHECKS_STORAGE_KEY,
  FOCUS_STORAGE_KEY,
  activeFocus,
  backfillFocusAccount,
  clearFocusCard,
  exportCoachingProfile,
  focusArchive,
  importCoachingProfile,
  loadFocusByAccount,
  loadFocusCard,
  saveFocusCard,
  saveFocusCheck,
  setFocus,
  summarizePracticeLog,
  verifiedMatchHeroes,
  type FocusCard,
} from '../coach/goalStore';
import { CoachPlayerPage } from '../coach/CoachApp';
import { ReviewDoc } from '../agent/ReviewDoc';
import { bindAccount } from '../user/userStore';
import { mountProfileSync, type DshUserProfile } from '../../packages/dsh/src/client/transport';
import { TYPERT_REMOTE } from '../../packages/dsh/src/typert.js';

const card = (over: Partial<FocusCard> = {}): FocusCard => ({
  id: '9101:axe:post_fight_objectives',
  title: 'Push tower after won fights',
  cue: 'When 2+ enemies die near mid',
  action: 'Hit tier 1 instead of jungling',
  why: 'Three won fights ended with zero tower damage.',
  check_domain: 'post_fight_objectives',
  fromMatch: 9101,
  hero: 'axe',
  lang: 'en',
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

  it('archives pre-existing active cards before clearing or replacing, preserves history across switches, and caps at 20', () => {
    // Returning browser with an active card saved BEFORE FOCUS_ARCHIVE_STORAGE_KEY existed
    const legacyActive = card({ id: 'pre-archive:1', title: 'Legacy pre-archive focus', setAt: 50 });
    window.localStorage.setItem(FOCUS_STORAGE_KEY, JSON.stringify(legacyActive));
    expect(focusArchive()).toEqual([]);

    // Clearing active focus MUST archive the pre-existing active card first!
    setFocus(null);
    expect(activeFocus()).toBeNull();
    expect(focusArchive().map((x) => x.id)).toEqual(['pre-archive:1']);

    // Same when replacing a pre-existing active card directly with a new card
    window.localStorage.clear();
    window.localStorage.setItem(FOCUS_STORAGE_KEY, JSON.stringify(legacyActive));
    const c1 = card({ id: '1:axe:laning_trading', title: 'Trade with creep aggro', check_domain: 'laning_trading', setAt: 100 });
    setFocus(c1);
    expect(focusArchive().map((x) => x.id)).toEqual(['pre-archive:1', c1.id]);

    const c2 = card({ id: '2:axe:post_fight_objectives', title: 'Push after fights', check_domain: 'post_fight_objectives', setAt: 200 });
    setFocus(c2);
    expect(activeFocus()?.id).toBe(c2.id);
    expect(focusArchive().map((x) => x.id)).toEqual(['pre-archive:1', c1.id, c2.id]);

    // Updating an existing card moves it to the end without duplicating
    setFocus({ ...c1, title: 'Updated trade cue' });
    expect(focusArchive().map((x) => x.id)).toEqual(['pre-archive:1', c2.id, c1.id]);
    expect(focusArchive()[2].title).toBe('Updated trade cue');

    // Archive cap at 20 distinct cards
    for (let i = 0; i < 25; i += 1) {
      setFocus(card({ id: `cap:${i}`, title: `Card ${i}`, setAt: 1000 + i }));
    }
    expect(focusArchive()).toHaveLength(20);
    expect(focusArchive()[0].id).toBe('cap:5');
    expect(focusArchive()[19].id).toBe('cap:24');
  });

  it('requires persisted accountId (leaving accountless cards unassigned), selects UI-lang commentary cleanly, and tolerates corrupt storage', () => {
    const ownCard = card({ id: 'own:1', accountId: '111', check_domain: 'post_fight_objectives' });
    const otherCard = card({ id: 'other:1', accountId: '222', title: 'Secret other card', check_domain: 'buyback_discipline' });
    const accountlessCard = card({ id: 'anon:1', accountId: null, title: 'Accountless card', check_domain: 'warding_and_smokes' });

    const checks = [
      // Same (focusId, matchId, hero) checked in both en (older) and zh (newer)
      { focusId: 'own:1', matchId: 9201, hero: 'axe', lang: 'en' as const, verdict: 'practiced' as const, commentary: 'English commentary', refs: [], checkedAt: 100 },
      { focusId: 'own:1', matchId: 9201, hero: 'axe', lang: 'zh' as const, verdict: 'practiced' as const, commentary: '中文点评内容', refs: [], checkedAt: 200 },
      // Second follow-up match checked ONLY in zh
      { focusId: 'own:1', matchId: 9202, hero: 'sven', lang: 'zh' as const, verdict: 'not_triggered' as const, commentary: '仅中文评价', refs: [], checkedAt: 300 },
      // Check belonging to account 222's card -> MUST NEVER leak into account 111
      { focusId: 'other:1', matchId: 9203, hero: 'lion', lang: 'en' as const, verdict: 'practiced' as const, commentary: 'Other account', refs: [], checkedAt: 400 },
      // Check belonging to accountless card -> stays unassigned on every player account!
      { focusId: 'anon:1', matchId: 9204, hero: 'cm', lang: 'en' as const, verdict: 'needs_work' as const, commentary: 'Unassigned', refs: [], checkedAt: 500 },
      // Corrupted check entry -> ignored safely
      { focusId: 'own:1', matchId: -1, hero: 'axe', lang: 'en' as const, verdict: 'practiced' as const, commentary: 'Bad match', refs: [], checkedAt: 600 },
    ];

    // English view for account 111: deduplicated to 2 checks, picks English commentary for 9201, omits Chinese-only commentary for 9202, excludes accountless & other account!
    const en111 = summarizePracticeLog([ownCard, otherCard, accountlessCard], checks, {
      accountId: '111',
      lang: 'en',
      activeCard: accountlessCard,
    });
    expect(en111.totalCards).toBe(1);
    expect(en111.totalChecks).toBe(2);
    expect(en111.verdicts).toEqual({ practiced: 1, needs_work: 0, not_triggered: 1 });
    expect(en111.recentChecks.find((c) => c.matchId === 9201)?.commentary).toBe('English commentary');
    expect(en111.recentChecks.find((c) => c.matchId === 9202)?.commentary).toBe('');

    // Chinese view for account 111: deduplicated to 2 checks, shows Chinese commentary for both 9201 & 9202
    const zh111 = summarizePracticeLog([ownCard, otherCard, accountlessCard], checks, {
      accountId: '111',
      lang: 'zh',
    });
    expect(zh111.totalChecks).toBe(2);
    expect(zh111.recentChecks.find((c) => c.matchId === 9201)?.commentary).toBe('中文点评内容');
    expect(zh111.recentChecks.find((c) => c.matchId === 9202)?.commentary).toBe('仅中文评价');

    // Account 222 sees ONLY otherCard, NEVER ownCard or accountlessCard
    const en222 = summarizePracticeLog([ownCard, otherCard, accountlessCard], checks, {
      accountId: '222',
      lang: 'en',
    });
    expect(en222.totalCards).toBe(1);
    expect(en222.totalChecks).toBe(1);
    expect(en222.recentChecks.map((c) => c.focusId)).toEqual(['other:1']);

    // Older en `practiced` followed by newer zh `needs_work`: BOTH en and zh MUST agree on verdict (`needs_work`),
    // while zh shows zh commentary and en omits stale contradictory en commentary!
    const conflictingChecks = [
      { focusId: 'own:1', matchId: 9501, hero: 'axe', lang: 'en' as const, verdict: 'practiced' as const, commentary: 'Old English practiced note', refs: [], checkedAt: 100 },
      { focusId: 'own:1', matchId: 9501, hero: 'axe', lang: 'zh' as const, verdict: 'needs_work' as const, commentary: '最新中文仍需强化点评', refs: [], checkedAt: 300 },
    ];
    const enConflict = summarizePracticeLog([ownCard], conflictingChecks, { accountId: '111', lang: 'en' });
    const zhConflict = summarizePracticeLog([ownCard], conflictingChecks, { accountId: '111', lang: 'zh' });
    expect(enConflict.verdicts).toEqual({ practiced: 0, needs_work: 1, not_triggered: 0 });
    expect(zhConflict.verdicts).toEqual({ practiced: 0, needs_work: 1, not_triggered: 0 });
    expect(zhConflict.recentChecks[0].commentary).toBe('最新中文仍需强化点评');
    expect(enConflict.recentChecks[0].commentary).toBe('');
    // Card title matches UI lang (`en` -> title, `zh` -> null so UI falls back to localized domain label)
    expect(enConflict.recentChecks[0].focusTitle).toBe('Push tower after won fights');
    expect(zhConflict.recentChecks[0].focusTitle).toBeNull();
    // Legacy card without `lang` metadata also falls back to null when UI lang is requested
    const noLangCard = card({ id: 'nolang:1', accountId: '111', lang: undefined, title: '旧版无语言标题' });
    const noLangRes = summarizePracticeLog([noLangCard], [{ focusId: 'nolang:1', matchId: 9502, hero: 'axe', lang: 'en', verdict: 'practiced', commentary: 'Good', refs: [], checkedAt: 400 }], { accountId: '111', lang: 'en' });
    expect(noLangRes.recentChecks[0].focusTitle).toBeNull();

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

  it('renders Practice Log on CoachPlayerPage in UI lang, preserves history after clear, and never transfers accountless cards onto another player page', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/recent')) {
        // Return a match for /p/999999 so PlayerPage.load() calls rememberAccount('999999')!
        const isOther = url.includes('999999');
        return new Response(JSON.stringify({
          account_id: isOther ? 999999 : 123456,
          source: 'opendota',
          empty_hint: null,
          matches: isOther ? [{
            match_id: 9401,
            hero: { id: 2, key: 'axe', en: 'Axe', zh: '斧王', icon: '' },
            won: true,
            kda: [5, 2, 10],
            duration: 2100,
            start_time: 1700000000,
            ranked: true,
            slot: 0,
          }] : [],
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

    // 2. Account 123456 with bilingual checks + cleared active focus + Chinese-pinned card + accountless archived card
    setFocus(card({ id: 'c1', accountId: '123456', lang: 'en', title: 'Push tower after won fights', check_domain: 'post_fight_objectives' }));
    saveFocusCheck({
      focusId: 'c1',
      matchId: 9305,
      hero: 'beastmaster',
      lang: 'en',
      verdict: 'practiced',
      commentary: 'Took mid T1 immediately after 24:10 fight.',
      refs: [],
      checkedAt: 1000,
    });
    saveFocusCheck({
      focusId: 'c1',
      matchId: 9305,
      hero: 'beastmaster',
      lang: 'zh',
      verdict: 'practiced',
      commentary: '24:10 赢团后第一时间推掉中一塔。',
      refs: [],
      checkedAt: 2000,
    });
    setFocus(card({ id: 'c2', accountId: '123456', lang: 'zh', title: '三十分钟后留买活', check_domain: 'buyback_discipline' }));
    saveFocusCheck({
      focusId: 'c2',
      matchId: 9306,
      hero: 'axe',
      lang: 'zh',
      verdict: 'practiced',
      commentary: '留好买活反打。',
      refs: [],
      checkedAt: 2500,
    });
    setFocus(card({ id: 'anon', accountId: null, title: 'Direct match visit card', check_domain: 'warding_and_smokes' }));
    setFocus(null);
    clearFocusCard('123456');

    const rOwn = render(
      <MemoryRouter initialEntries={['/p/123456?lang=en']}>
        <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Practice log');
    expect(screen.getByText('2 focus card(s) · 2 check(s) · 2 practiced')).toBeTruthy();
    expect(screen.getByText('Post-fight objectives')).toBeTruthy();
    expect(screen.getByText('Buyback discipline')).toBeTruthy();
    // English page MUST show English commentary & English title, NEVER Chinese title or commentary!
    expect(screen.getByText('Took mid T1 immediately after 24:10 fight.')).toBeTruthy();
    expect(screen.queryByText(/24:10 赢团后/)).toBeNull();
    expect(screen.queryByText(/三十分钟后留买活/)).toBeNull();
    expect(screen.queryByText(/留好买活反打/)).toBeNull();
    // Chinese-pinned card falls back to localized English domain label on English UI
    expect(screen.getByRole('link', { name: '#9306 · Buyback discipline' })).toBeTruthy();
    // Accountless card stays unassigned
    expect(screen.queryByText(/Direct match visit card/)).toBeNull();
    const link = screen.getByRole('link', { name: '#9305 · Push tower after won fights' });
    expect(link.getAttribute('href')).toBe('/r/9305?hero=beastmaster&lang=en');
    rOwn.unmount();

    // 3. Another account (/p/999999) WITH public matches (triggering rememberAccount('999999')) MUST NOT inherit 123456's OR accountless cards!
    render(
      <MemoryRouter initialEntries={['/p/999999?lang=en']}>
        <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Axe');
    expect(screen.queryByText('Practice log')).toBeNull();
    expect(screen.queryByText(/Direct match visit card/)).toBeNull();
    expect(screen.queryByText(/Push tower after won fights/)).toBeNull();
  });

  it('persists and hydrates focusArchive as one serialized ordered profile update through DSH bridge', async () => {
    let persisted: DshUserProfile = {
      accountId: null,
      reviewed: [],
      seenUntil: null,
      goal: null,
      goalChecks: [],
      focusCard: null,
      focusArchive: [],
      focusChecks: [],
    };
    const saveStrictSchema = TYPERT_REMOTE.methods['dota2ai/saveProfile'].parameters[0].strictCodec.create();
    const getResultSchema = TYPERT_REMOTE.methods['dota2ai/getProfile'].result.create();
    const savePayloads: Partial<DshUserProfile>[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const gate = { release: () => {} };

    const remote = {
      request: async () => ({ ok: true as const, value: { status: 404, body: {} } }),
      stream: async function* () {},
      getProfile: async () => ({ ok: true as const, value: getResultSchema.parse(persisted) as DshUserProfile }),
      saveProfile: async (patch: Partial<DshUserProfile>) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        saveStrictSchema.parse(patch);
        savePayloads.push(patch);
        if (savePayloads.length === 1) {
          await new Promise<void>((resolve) => { gate.release = resolve; });
        }
        persisted = { ...persisted, ...patch };
        inFlight -= 1;
        return { ok: true as const, value: persisted };
      },
    };

    const dispose1 = await mountProfileSync(remote);
    try {
      const c1 = card({ id: 'dsh:1', accountId: '123456', title: 'DSH archived focus' });
      const c2 = card({ id: 'dsh:2', accountId: '123456', title: 'DSH second focus' });
      // Single pin sends ONE snapshot with BOTH focusCard=c1 and focusArchive=[c1]
      setFocus(c1);
      expect(savePayloads).toHaveLength(1);
      expect((savePayloads[0].focusCard as any)?.id).toBe('dsh:1');
      expect((savePayloads[0].focusArchive ?? []).map((x) => x.id)).toEqual(['dsh:1']);

      // While first RPC is still in flight, switch to c2 and then clear -> MUST NOT overlap; final state flushes after first completes!
      setFocus(c2);
      setFocus(null);
      expect(savePayloads).toHaveLength(1);
      gate.release();
      await new Promise((r) => setTimeout(r, 15));

      expect(maxInFlight).toBe(1);
      expect(savePayloads).toHaveLength(2);
      expect(persisted.focusCard).toBeNull();
      expect((persisted.focusArchive ?? []).map((x) => x.id)).toEqual(['dsh:1', 'dsh:2']);
    } finally {
      dispose1();
    }

    // Simulate a `dsh web` port change / clean browser localStorage, then remount sync
    window.localStorage.clear();
    expect(focusArchive()).toEqual([]);
    const dispose2 = await mountProfileSync(remote);
    try {
      expect(activeFocus()).toBeNull();
      expect(focusArchive().map((x) => x.id)).toEqual(['dsh:1', 'dsh:2']);
    } finally {
      dispose2();
    }
  });

  it('backfillFocusAccount upgrades only accountless cards verified by (fromMatch, hero), preserves teammate cards from the same match, fires both events, and ignores other accounts/anonymous sentinel', async () => {
    const owned = card({ id: 'owned:1', accountId: '111111', fromMatch: 9101, hero: 'axe' });
    const anonTeammate = card({ id: 'anon:teammate', accountId: null, fromMatch: 9501, hero: 'dazzle', title: 'Teammate focus from same match' });
    const anonMatch = card({ id: 'anon:match', accountId: null, fromMatch: 9501, hero: 'axe', title: 'Verified match+hero focus' });
    const anonOther = card({ id: 'anon:other', accountId: null, fromMatch: 9502, hero: 'axe', title: 'Unverified match focus' });

    setFocus(owned);
    setFocus(anonOther);
    setFocus(anonTeammate);
    setFocus(anonMatch); // active = anonMatch; archive = [owned, anonOther, anonTeammate, anonMatch]

    const events: string[] = [];
    const onFocus = () => events.push(FOCUS_CHANGED_EVENT);
    const onArchive = () => events.push(FOCUS_ARCHIVE_CHANGED_EVENT);
    window.addEventListener(FOCUS_CHANGED_EVENT, onFocus);
    window.addEventListener(FOCUS_ARCHIVE_CHANGED_EVENT, onArchive);
    try {
      // Anonymous Steam sentinel (4294967295) is always rejected.
      expect(backfillFocusAccount('4294967295', new Map([[9501, 'axe']]))).toBe(0);
      expect(events).toEqual([]);

      // Unrelated match set changes nothing and fires no events.
      expect(backfillFocusAccount('777777', new Map([[9999, 'axe']]))).toBe(0);
      expect(events).toEqual([]);

      // Unknown / empty hero slug never assigns ownership.
      expect(backfillFocusAccount('777777', new Map([[9501, '']]))).toBe(0);
      expect(events).toEqual([]);

      // Verified (match, hero) upgrades ONLY anon:match — never owned:1, anon:other, or teammate's dazzle card from match 9501!
      expect(backfillFocusAccount('777777', new Map([[9101, 'axe'], [9501, 'axe']]))).toBe(1);
      expect(events).toEqual([FOCUS_ARCHIVE_CHANGED_EVENT, FOCUS_CHANGED_EVENT]);
      expect(activeFocus()?.accountId).toBe('777777');
      const arc = focusArchive();
      expect(arc.find((c) => c.id === 'anon:match')?.accountId).toBe('777777');
      expect(arc.find((c) => c.id === 'anon:teammate')?.accountId).toBeNull();
      expect(arc.find((c) => c.id === 'owned:1')?.accountId).toBe('111111');
      expect(arc.find((c) => c.id === 'anon:other')?.accountId).toBeNull();

      // verifiedMatchHeroes prefers hero.slug, falls back only to exact CDN icon URL, and omits unknown heroes.
      const extracted = verifiedMatchHeroes([
        { match_id: 1, hero: { slug: 'phantom_assassin', icon: null } },
        { match_id: 2, hero: { icon: 'https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/heroes/icons/beastmaster.png' } },
        { match_id: 3, hero: { slug: '', icon: '' } },
      ]);
      expect([...extracted.entries()]).toEqual([[1, 'phantom_assassin'], [2, 'beastmaster']]);
    } finally {
      window.removeEventListener(FOCUS_CHANGED_EVENT, onFocus);
      window.removeEventListener(FOCUS_ARCHIVE_CHANGED_EVENT, onArchive);
    }

    // PlayerPage automatically backfills verified (match, hero) cards after fetchRecentMatches succeeds,
    // while leaving a teammate's/opponent's card from the SAME match unassigned (accountId: null).
    window.localStorage.clear();
    setFocus(card({ id: 'direct:verified', accountId: null, fromMatch: 9601, hero: 'axe', title: 'Verified direct card' }));
    setFocus(card({ id: 'direct:teammate', accountId: null, fromMatch: 9601, hero: 'dazzle', title: 'Teammate card from same match' }));
    setFocus(card({ id: 'direct:stranger', accountId: null, fromMatch: 9602, hero: 'axe', title: 'Unrelated direct card' }));
    setFocus(null);

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/recent')) {
        return new Response(JSON.stringify({
          account_id: 555555,
          source: 'opendota',
          empty_hint: null,
          matches: [{
            match_id: 9601,
            hero: { id: 2, slug: 'axe', en: 'Axe', zh: '斧王', icon: '' },
            won: true,
            kda: [6, 2, 11],
            duration: 2100,
            start_time: 1700000000,
            ranked: true,
            slot: 0,
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={['/p/555555?lang=en']}>
        <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText('Practice log');
    expect(screen.getByText(/1 focus card\(s\) saved/)).toBeTruthy();
    expect(focusArchive().find((c) => c.id === 'direct:verified')?.accountId).toBe('555555');
    expect(focusArchive().find((c) => c.id === 'direct:teammate')?.accountId).toBeNull();
    expect(focusArchive().find((c) => c.id === 'direct:stranger')?.accountId).toBeNull();
  });

  it('ReviewDoc pins with verified seat playerAccountId when rememberedAccount is null, excluding anonymous sentinel', () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ok', record: {} }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const review: any = {
      schema: 'dota2.ai/deep-review@1',
      match_id: 9701,
      hero: 'axe',
      lang: 'en',
      verdict: 'Won midgame.',
      highlights: [],
      findings: [],
      chapters: [],
      blind_spots: [],
      next_game_focus: {
        title: 'Push after fights',
        cue: 'After a won fight',
        action: 'Hit the tower',
        why: 'Map control.',
        check_domain: 'post_fight_objectives',
      },
    };

    // Public seat account ID is stored when browser has no rememberedAccount yet.
    const r1 = render(<ReviewDoc matchId="9701" review={review} lang="en" playerAccountId="86745912" onAsk={() => {}} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Pin as next-game focus' })[0]);
    expect(activeFocus()?.accountId).toBe('86745912');
    r1.unmount();

    // Anonymous sentinel 4294967295 is excluded and stored as null — even when the user has a bound primary account.
    window.localStorage.clear();
    bindAccount('86745912', { setPrimary: true });
    const r2 = render(<ReviewDoc matchId="9701" review={review} lang="en" playerAccountId="4294967295" onAsk={() => {}} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Pin as next-game focus' })[0]);
    expect(activeFocus()?.accountId).toBeNull();
    r2.unmount();
  });

  it('isolates active Focus Cards per accountId, migrates legacy dota2ai.coach.focus safely, and roundtrips exportCoachingProfile/importCoachingProfile', () => {
    // 1. Legacy single-slot card for Account A exists before focusByAccount map exists.
    const legacyA = card({
      id: '9001:axe:laning_trading',
      title: 'Account A legacy focus',
      accountId: '111111',
      source_role: 'position_3',
      setAt: 1000,
    });
    window.localStorage.setItem(FOCUS_STORAGE_KEY, JSON.stringify(legacyA));

    // Read-only migration: loadFocusCard('111111') finds legacyA; loadFocusCard('222222') stays null!
    expect(loadFocusCard('111111')?.id).toBe(legacyA.id);
    expect(loadFocusCard('222222')).toBeNull();
    expect(loadFocusByAccount()['111111']?.source_role).toBe('position_3');

    // 2. Saving a card for Account B migrates Account A into focusByAccount without overwriting A!
    const cardB = card({
      id: '9002:lion:warding_and_smokes',
      title: 'Account B support focus',
      hero: 'lion',
      check_domain: 'warding_and_smokes',
      accountId: '222222',
      source_role: 'position_5',
      setAt: 2000,
    });
    saveFocusCard(cardB, '222222');

    expect(loadFocusCard('111111')?.title).toBe('Account A legacy focus');
    expect(loadFocusCard('222222')?.title).toBe('Account B support focus');
    expect(JSON.parse(window.localStorage.getItem(FOCUS_BY_ACCOUNT_STORAGE_KEY) || '{}')).toMatchObject({
      '111111': { id: legacyA.id, source_role: 'position_3' },
      '222222': { id: cardB.id, source_role: 'position_5' },
    });

    // 3. Clearing Account B removes ONLY Account B; Account A remains intact!
    clearFocusCard('222222');
    expect(loadFocusCard('222222')).toBeNull();
    expect(loadFocusCard('111111')?.id).toBe(legacyA.id);

    // 4. Re-save B, add check, export coaching profile, wipe storage, and import back cleanly.
    saveFocusCard(cardB, '222222');
    saveFocusCheck({
      focusId: cardB.id,
      matchId: 9010,
      hero: 'lion',
      lang: 'en',
      verdict: 'practiced',
      commentary: 'Smoked with offlaner at 14:20.',
      refs: ['wards:lion'],
      checkedAt: 3000,
    });
    const exported = exportCoachingProfile(4000);
    expect(exported.schema).toBe('dota2.ai/coaching-profile@1');
    expect(Object.keys(exported.focusByAccount).sort()).toEqual(['111111', '222222']);
    expect(exported.focusChecks).toHaveLength(1);

    window.localStorage.clear();
    expect(importCoachingProfile({ schema: 'bad' })).toEqual({ ok: false, reason: 'invalid_payload' });
    const imported = importCoachingProfile(exported);
    expect(imported.ok).toBe(true);
    expect(loadFocusCard('111111')?.id).toBe(legacyA.id);
    expect(loadFocusCard('222222')?.id).toBe(cardB.id);
    expect(loadFocusCard('222222')?.source_role).toBe('position_5');
    expect(focusArchive().map((x) => x.id)).toEqual(expect.arrayContaining([legacyA.id, cardB.id]));
  });

  it('preserves linked accounts in focusByAccount when clearFocusCard(undefined) clears an unassigned focus card', () => {
    const card123 = card({
      id: '9801:axe:laning_trading',
      title: 'Account 123 focus',
      accountId: '123',
      setAt: 1000,
    });
    const card456 = card({
      id: '9802:lion:warding_and_smokes',
      title: 'Account 456 focus',
      hero: 'lion',
      check_domain: 'warding_and_smokes',
      accountId: '456',
      setAt: 2000,
    });
    const unassigned = card({
      id: '9803:lina:post_fight_objectives',
      title: 'Unassigned stranger focus',
      hero: 'lina',
      check_domain: 'post_fight_objectives',
      accountId: null,
      setAt: 3000,
    });

    saveFocusCard(card123, '123');
    saveFocusCard(card456, '456');
    saveFocusCard(unassigned);

    expect(loadFocusCard('123')?.id).toBe(card123.id);
    expect(loadFocusCard('456')?.id).toBe(card456.id);
    expect(loadFocusCard(undefined)?.id).toBe(unassigned.id);

    // Unpinning the unassigned card MUST NOT wipe accounts 123 or 456!
    clearFocusCard(undefined);

    expect(loadFocusCard(undefined)).toBeNull();
    expect(loadFocusCard('123')?.id).toBe(card123.id);
    expect(loadFocusCard('456')?.id).toBe(card456.id);
    expect(loadFocusByAccount()).toMatchObject({
      '123': { id: card123.id, title: 'Account 123 focus' },
      '456': { id: card456.id, title: 'Account 456 focus' },
    });
    expect(focusArchive().map((x) => x.id)).toEqual(expect.arrayContaining([card123.id, card456.id, unassigned.id]));
  });
});
