// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  ACCOUNT_STORAGE_KEY,
  REVIEWED_STORAGE_KEY,
  SEEN_STORAGE_KEY,
  extractVanityName,
  reviewedMatches,
} from '../coach/accountInput';
import { FOCUS_STORAGE_KEY, setFocus, type FocusCard } from '../coach/goalStore';
import { MAX_LINKED_ACCOUNTS } from './types';
import {
  USER_STATE_STORAGE_KEY,
  bindAccount,
  clearLocalIdentity,
  exportUserData,
  getUserState,
  importUserData,
  isMyAccount,
  markAccountSeen,
  markMatchReviewed,
  removeAccount,
  seenUntilForAccount,
  switchPrimaryAccount,
  updateAccountLabel,
  updateAccountProfile,
} from './userStore';

afterEach(() => {
  window.localStorage.clear();
});

describe('extractVanityName', () => {
  it('extracts valid Steam custom vanity names and ignores profile ID URLs or other hosts', () => {
    expect(extractVanityName('https://steamcommunity.com/id/gabelogannewell')).toBe('gabelogannewell');
    expect(extractVanityName('steamcommunity.com/id/my_name-123/home')).toBe('my_name-123');
    expect(extractVanityName('https://steamcommunity.com/profiles/76561198047011640')).toBeNull();
    expect(extractVanityName('https://opendota.com/id/someone')).toBeNull();
    expect(extractVanityName('https://steamcommunity.com/id/a')).toBeNull();
  });
});

describe('userStore', () => {
  it('hydrates transparently from legacy localStorage keys without overwriting during reads', () => {
    window.localStorage.setItem(ACCOUNT_STORAGE_KEY, '86745912');
    window.localStorage.setItem(SEEN_STORAGE_KEY, '1795000000');

    const state = getUserState();
    expect(state.tier).toBe('local');
    expect(state.primaryAccountId).toBe('86745912');
    expect(state.accounts).toHaveLength(1);
    expect(state.accounts[0].accountId).toBe('86745912');
    expect(seenUntilForAccount('86745912')).toBe(1795000000);
    expect(isMyAccount('86745912')).toBe(true);
    expect(isMyAccount('99999999')).toBe(false);
    // Pure read must not mutate storage.
    expect(window.localStorage.getItem(USER_STATE_STORAGE_KEY)).toBeNull();
  });

  it('enforces the MAX_LINKED_ACCOUNTS (5) cap, supports switching without losing per-account seenUntil, and dual-writes legacy keys', () => {
    const ids = ['1001', '1002', '1003', '1004', '1005'];
    for (let i = 0; i < ids.length; i += 1) {
      const res = bindAccount(ids[i], { setPrimary: i === 0, label: `Acc ${i + 1}`, now: 1000 + i });
      expect(res.ok).toBe(true);
      if (res.ok) expect(res.added).toBe(true);
    }
    expect(getUserState().accounts).toHaveLength(MAX_LINKED_ACCOUNTS);
    expect(getUserState().primaryAccountId).toBe('1001');
    expect(window.localStorage.getItem(ACCOUNT_STORAGE_KEY)).toBe('1001');

    // 6th distinct account is rejected without mutating existing list.
    const over = bindAccount('1006');
    expect(over).toEqual({ ok: false, reason: 'limit_reached' });
    expect(getUserState().accounts).toHaveLength(5);

    // Re-binding an existing account updates metadata instead of hitting the cap.
    const rebind = bindAccount('1002', { setPrimary: false, label: 'Party Smurf' });
    expect(rebind.ok).toBe(true);
    if (rebind.ok) expect(rebind.added).toBe(false);
    expect(getUserState().accounts.find((a) => a.accountId === '1002')?.label).toBe('Party Smurf');

    // Seen timestamps are tracked strictly per owned account and survive switching.
    markAccountSeen('1001', 1700000100);
    markAccountSeen('1002', 1700000200);
    markAccountSeen('999999', 1700009999); // unowned: ignored!
    expect(seenUntilForAccount('999999')).toBeNull();

    switchPrimaryAccount('1002');
    expect(getUserState().primaryAccountId).toBe('1002');
    expect(window.localStorage.getItem(ACCOUNT_STORAGE_KEY)).toBe('1002');
    expect(window.localStorage.getItem(SEEN_STORAGE_KEY)).toBe('1700000200');
    // Account 1001's seen timestamp is preserved!
    expect(seenUntilForAccount('1001')).toBe(1700000100);

    switchPrimaryAccount('1001');
    expect(window.localStorage.getItem(SEEN_STORAGE_KEY)).toBe('1700000100');
  });

  it('updates cached Steam profile metadata safely and handles removal + clear', () => {
    bindAccount('86745912');
    bindAccount('12345678', { setPrimary: false });
    updateAccountLabel('86745912', 'Main');
    updateAccountProfile('86745912', {
      name: 'JerAx',
      avatar: 'https://avatars.steamstatic.com/jerax.jpg',
      rank_tier: 80,
    });
    const acc = getUserState().accounts.find((a) => a.accountId === '86745912')!;
    expect(acc.personaName).toBe('JerAx');
    expect(acc.avatarUrl).toBe('https://avatars.steamstatic.com/jerax.jpg');
    expect(acc.rankTier).toBe(80);
    expect(acc.label).toBe('Main');

    // Removing primary promotes the next linked account.
    removeAccount('86745912');
    expect(getUserState().primaryAccountId).toBe('12345678');
    expect(window.localStorage.getItem(ACCOUNT_STORAGE_KEY)).toBe('12345678');

    // Removing the last account returns cleanly to guest tier.
    removeAccount('12345678');
    expect(getUserState().tier).toBe('guest');
    expect(getUserState().primaryAccountId).toBeNull();
    expect(window.localStorage.getItem(ACCOUNT_STORAGE_KEY)).toBeNull();

    bindAccount('86745912');
    clearLocalIdentity();
    expect(getUserState().tier).toBe('guest');
    expect(window.localStorage.getItem(USER_STATE_STORAGE_KEY)).toBeNull();
  });

  it('records reviewed match metadata alongside legacy reviewed list and roundtrips export/import', () => {
    bindAccount('86745912', { label: 'Main' });
    markAccountSeen('86745912', 1795000000);
    markMatchReviewed(9096792210, { hero: 'phantom_assassin', accountId: '86745912', now: 1795000500 });
    expect(reviewedMatches().has('9096792210')).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(REVIEWED_STORAGE_KEY) || '[]')).toContain('9096792210');

    const card: FocusCard = {
      id: '9096792210:phantom_assassin:buyback_discipline',
      title: 'Hold buyback gold past 35:00',
      cue: 'When T3 is threatened',
      action: 'Keep 2k liquid gold',
      why: 'Died without buyback',
      check_domain: 'buyback_discipline',
      fromMatch: 9096792210,
      hero: 'phantom_assassin',
      lang: 'en',
      accountId: '86745912',
      setAt: 1795000600,
    };
    setFocus(card);

    const exported = exportUserData(1795001000);
    expect(exported.schema).toBe('dota2.ai/user-export@1');
    expect(exported.accounts).toHaveLength(1);
    expect(exported.focusCard?.id).toBe(card.id);

    // Wipe storage and restore via importUserData.
    window.localStorage.clear();
    expect(getUserState().tier).toBe('guest');
    expect(importUserData({ schema: 'wrong' })).toEqual({ ok: false, reason: 'invalid_payload' });

    const imported = importUserData(exported);
    expect(imported.ok).toBe(true);
    expect(getUserState().primaryAccountId).toBe('86745912');
    expect(seenUntilForAccount('86745912')).toBe(1795000000);
    expect(reviewedMatches().has('9096792210')).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(FOCUS_STORAGE_KEY) || 'null')?.id).toBe(card.id);
  });
});
