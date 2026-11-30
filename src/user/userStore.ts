/**
 * Module-level user identity store backed by `localStorage` + `useSyncExternalStore`.
 *
 * Works identically inside `<App />`, DSH panels (`Dota2AiPanel`), and standalone
 * `<MemoryRouter>` component tests without requiring a mandatory React Provider.
 *
 * Backward compatibility:
 * - Hydrates automatically from legacy `dota2ai.coach.account` & `seenUntil` keys.
 * - Dual-writes primary account, `seenUntil`, and `reviewed` to legacy keys so
 *   DSH's `mountProfileSync` (`packages/dsh/src/client/transport.ts`) keeps syncing
 *   `$DSH_HOME/dota2ai/profile.json` seamlessly.
 */
import { useSyncExternalStore } from 'react';
import {
  ACCOUNT_STORAGE_KEY,
  PROFILE_CHANGED_EVENT,
  SEEN_STORAGE_KEY,
  markReviewed as markLegacyReviewed,
  reviewedMatches,
} from '../coach/accountInput';
import {
  FOCUS_ARCHIVE_CHANGED_EVENT,
  FOCUS_ARCHIVE_STORAGE_KEY,
  FOCUS_CHECKS_STORAGE_KEY,
  activeFocus,
  focusArchive,
  saveFocusCheck,
  setFocus,
  type FocusCard,
  type FocusCheckEntry,
} from '../coach/goalStore';
import {
  MAX_LINKED_ACCOUNTS,
  type BindAccountResult,
  type ExportedUserData,
  type LinkedAccount,
  type PlayerProfile,
  type ReviewedMatchMeta,
  type UserState,
} from './types';

export const USER_STATE_STORAGE_KEY = 'dota2ai.user.v1'; // gitleaks:allow (storage key name, not a secret)
export const USER_STATE_CHANGED_EVENT = 'dota2ai:user';

const MAX_ACCOUNT_ID = 2 ** 32 - 1;
const MAX_REVIEWED_META = 200;
const ALLOWED_AVATAR_HOSTS = new Set([
  'avatars.steamstatic.com',
  'avatars.akamai.steamstatic.com',
  'avatars.cloudflare.steamstatic.com',
  'cdn.cloudflare.steamstatic.com',
]);

export const EMPTY_USER_STATE: UserState = Object.freeze({
  schema: 1,
  tier: 'guest',
  authEnabled: false,
  uid: null,
  primaryAccountId: null,
  accounts: [],
  seenUntilByAccount: {},
  reviewedMeta: {},
}) as UserState;

export function normalizeAccountId(raw: unknown): string | null {
  const s = typeof raw === 'number' && Number.isInteger(raw)
    ? String(raw)
    : typeof raw === 'string'
      ? raw.trim()
      : '';
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  return Number(s) <= MAX_ACCOUNT_ID ? s : null;
}

function cleanShortString(v: unknown, maxLen: number): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
}

function cleanAvatarUrl(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  try {
    const u = new URL(v.trim());
    if (u.protocol !== 'https:' || !ALLOWED_AVATAR_HOSTS.has(u.hostname.toLowerCase())) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function cleanRankTier(v: unknown): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= 11 && n <= 80 ? n : null;
}

function normalizeLinkedAccount(raw: unknown): LinkedAccount | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Partial<LinkedAccount>;
  const accountId = normalizeAccountId(o.accountId);
  if (!accountId) return null;
  return {
    accountId,
    verified: o.verified === true,
    label: cleanShortString(o.label, 32),
    personaName: cleanShortString(o.personaName, 80),
    avatarUrl: cleanAvatarUrl(o.avatarUrl),
    rankTier: cleanRankTier(o.rankTier),
    addedAt: typeof o.addedAt === 'number' && Number.isFinite(o.addedAt) && o.addedAt > 0 ? Math.floor(o.addedAt) : 0,
  };
}

function normalizeSeenMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = normalizeAccountId(k);
    const ts = Number(v);
    if (id && Number.isFinite(ts) && ts > 0) out[id] = Math.floor(ts);
  }
  return out;
}

function normalizeReviewedMeta(raw: unknown): Record<string, ReviewedMatchMeta> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: [string, ReviewedMatchMeta][] = [];
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{1,20}$/.test(k) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    const o = v as Partial<ReviewedMatchMeta>;
    const at = typeof o.at === 'number' && Number.isFinite(o.at) && o.at > 0 ? Math.floor(o.at) : 0;
    const hero = typeof o.hero === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(o.hero) ? o.hero : null;
    const accountId = normalizeAccountId(o.accountId);
    entries.push([k, { ...(hero ? { hero } : {}), ...(accountId ? { accountId } : {}), at }]);
  }
  entries.sort((a, b) => a[1].at - b[1].at);
  return Object.fromEntries(entries.slice(-MAX_REVIEWED_META));
}

function readRawStorage(): { v1: string | null; legacyAccount: string | null; legacySeen: string | null } {
  if (typeof window === 'undefined') return { v1: null, legacyAccount: null, legacySeen: null };
  try {
    return {
      v1: window.localStorage.getItem(USER_STATE_STORAGE_KEY),
      legacyAccount: window.localStorage.getItem(ACCOUNT_STORAGE_KEY),
      legacySeen: window.localStorage.getItem(SEEN_STORAGE_KEY),
    };
  } catch {
    return { v1: null, legacyAccount: null, legacySeen: null };
  }
}

function buildStateFromRaw(raw: { v1: string | null; legacyAccount: string | null; legacySeen: string | null }): UserState {
  const legacyAcc = normalizeAccountId(raw.legacyAccount);
  const legacySeenNum = Number(raw.legacySeen);
  const legacySeen = Number.isFinite(legacySeenNum) && legacySeenNum > 0 ? Math.floor(legacySeenNum) : null;

  let parsed: Partial<UserState> | null = null;
  if (raw.v1) {
    try {
      const obj = JSON.parse(raw.v1);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) parsed = obj as Partial<UserState>;
    } catch {
      parsed = null;
    }
  }

  // Fresh or legacy-only browser: hydrate from `dota2ai.coach.account` without writing during render.
  if (!parsed) {
    if (!legacyAcc) return EMPTY_USER_STATE;
    return {
      schema: 1,
      tier: 'local',
      authEnabled: false,
      uid: null,
      primaryAccountId: legacyAcc,
      accounts: [{
        accountId: legacyAcc,
        verified: false,
        label: null,
        personaName: null,
        avatarUrl: null,
        rankTier: null,
        addedAt: 0,
      }],
      seenUntilByAccount: legacySeen ? { [legacyAcc]: legacySeen } : {},
      reviewedMeta: {},
    };
  }

  const seenIds = new Set<string>();
  const accounts: LinkedAccount[] = [];
  for (const item of Array.isArray(parsed.accounts) ? parsed.accounts : []) {
    const acc = normalizeLinkedAccount(item);
    if (!acc || seenIds.has(acc.accountId)) continue;
    seenIds.add(acc.accountId);
    accounts.push(acc);
    if (accounts.length >= MAX_LINKED_ACCOUNTS) break;
  }

  let primaryAccountId = normalizeAccountId(parsed.primaryAccountId);
  if (primaryAccountId && !seenIds.has(primaryAccountId)) {
    primaryAccountId = accounts[0]?.accountId ?? null;
  }

  const seenUntilByAccount = normalizeSeenMap(parsed.seenUntilByAccount);
  const reviewedMeta = normalizeReviewedMeta(parsed.reviewedMeta);

  // Reconcile external writes to legacy `ACCOUNT_STORAGE_KEY` (e.g. DSH `mountProfileSync` or legacy tests).
  if (legacyAcc && legacyAcc !== primaryAccountId) {
    if (!seenIds.has(legacyAcc) && accounts.length < MAX_LINKED_ACCOUNTS) {
      accounts.push({
        accountId: legacyAcc,
        verified: false,
        label: null,
        personaName: null,
        avatarUrl: null,
        rankTier: null,
        addedAt: 0,
      });
      seenIds.add(legacyAcc);
    }
    if (seenIds.has(legacyAcc)) primaryAccountId = legacyAcc;
  } else if (!legacyAcc && primaryAccountId && parsed.tier !== 'authenticated') {
    // External caller explicitly cleared legacy `ACCOUNT_STORAGE_KEY` (e.g. `rememberAccount(null)`).
    return {
      schema: 1,
      tier: 'guest',
      authEnabled: parsed.authEnabled === true,
      uid: null,
      primaryAccountId: null,
      accounts: [],
      seenUntilByAccount: {},
      reviewedMeta,
    };
  }

  if (primaryAccountId && legacySeen) {
    seenUntilByAccount[primaryAccountId] = Math.max(seenUntilByAccount[primaryAccountId] ?? 0, legacySeen);
  }

  const uid = cleanShortString(parsed.uid, 64);
  const tier = parsed.tier === 'authenticated' && uid
    ? 'authenticated'
    : accounts.length > 0
      ? 'local'
      : 'guest';

  return {
    schema: 1,
    tier,
    authEnabled: parsed.authEnabled === true,
    uid: tier === 'authenticated' ? uid : null,
    primaryAccountId: primaryAccountId ?? accounts[0]?.accountId ?? null,
    accounts,
    seenUntilByAccount,
    reviewedMeta,
  };
}

let cachedSignature: string | undefined;
let cachedState: UserState = EMPTY_USER_STATE;

/** Pure, referentially-stable snapshot reader for `useSyncExternalStore`. */
export function getUserState(): UserState {
  const raw = readRawStorage();
  const sig = `${raw.v1 ?? ''}\u0000${raw.legacyAccount ?? ''}\u0000${raw.legacySeen ?? ''}`;
  if (sig !== cachedSignature) {
    cachedSignature = sig;
    cachedState = buildStateFromRaw(raw);
  }
  return cachedState;
}

function persistUserState(next: UserState, opts: { notifyLegacy?: boolean } = {}): UserState {
  const notifyLegacy = opts.notifyLegacy !== false;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const s = window.localStorage;
      const isEmptyGuest = next.tier === 'guest' && next.accounts.length === 0 && Object.keys(next.reviewedMeta).length === 0;
      if (isEmptyGuest) s.removeItem(USER_STATE_STORAGE_KEY);
      else s.setItem(USER_STATE_STORAGE_KEY, JSON.stringify(next));

      // Dual-write legacy keys so `rememberedAccount()` and DSH `mountProfileSync` stay in lockstep.
      if (notifyLegacy) {
        if (next.primaryAccountId) {
          s.setItem(ACCOUNT_STORAGE_KEY, next.primaryAccountId);
          const seen = next.seenUntilByAccount[next.primaryAccountId];
          if (seen && seen > 0) s.setItem(SEEN_STORAGE_KEY, String(seen));
          else s.removeItem(SEEN_STORAGE_KEY);
        } else {
          s.removeItem(ACCOUNT_STORAGE_KEY);
          s.removeItem(SEEN_STORAGE_KEY);
        }
      }
    }
  } catch {
    // Storage blocked: degrade gracefully without crashing UI.
  }
  cachedSignature = undefined;
  const fresh = getUserState();
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(USER_STATE_CHANGED_EVENT));
    if (notifyLegacy) window.dispatchEvent(new Event(PROFILE_CHANGED_EVENT));
  }
  return fresh;
}

function subscribeUserState(onChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(USER_STATE_CHANGED_EVENT, onChange);
  window.addEventListener(PROFILE_CHANGED_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(USER_STATE_CHANGED_EVENT, onChange);
    window.removeEventListener(PROFILE_CHANGED_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

export function useUserState(): UserState {
  return useSyncExternalStore(subscribeUserState, getUserState, () => EMPTY_USER_STATE);
}

export function isMyAccount(accountId: string | number | null | undefined, state: UserState = getUserState()): boolean {
  const id = normalizeAccountId(accountId);
  if (!id) return false;
  return state.accounts.some((a) => a.accountId === id);
}

export function myAccountIdSet(state: UserState = getUserState()): Set<string> {
  return new Set(state.accounts.map((a) => a.accountId));
}

export function seenUntilForAccount(accountId: string | number | null | undefined, state: UserState = getUserState()): number | null {
  const id = normalizeAccountId(accountId);
  if (!id) return null;
  const ts = state.seenUntilByAccount[id];
  return typeof ts === 'number' && ts > 0 ? ts : null;
}

/** Explicitly bind a Dota 2 account (main or alt, up to MAX_LINKED_ACCOUNTS = 5). */
export function bindAccount(
  rawAccountId: string | number,
  opts: { setPrimary?: boolean; label?: string | null; profile?: Partial<PlayerProfile> | null; now?: number } = {},
): BindAccountResult {
  const accountId = normalizeAccountId(rawAccountId);
  if (!accountId) return { ok: false, reason: 'invalid_account' };

  const cur = getUserState();
  const now = opts.now ?? Date.now();
  const label = opts.label !== undefined ? cleanShortString(opts.label, 32) : undefined;
  const profileName = opts.profile?.name !== undefined ? cleanShortString(opts.profile.name, 80) : undefined;
  const profileAvatar = opts.profile?.avatar !== undefined ? cleanAvatarUrl(opts.profile.avatar) : undefined;
  const profileRank = opts.profile?.rank_tier !== undefined ? cleanRankTier(opts.profile.rank_tier) : undefined;

  const idx = cur.accounts.findIndex((a) => a.accountId === accountId);
  if (idx >= 0) {
    const existing = cur.accounts[idx];
    const updated: LinkedAccount = {
      ...existing,
      ...(label !== undefined ? { label } : {}),
      ...(profileName !== undefined ? { personaName: profileName } : {}),
      ...(profileAvatar !== undefined ? { avatarUrl: profileAvatar } : {}),
      ...(profileRank !== undefined ? { rankTier: profileRank } : {}),
    };
    const accounts = cur.accounts.map((a, i) => (i === idx ? updated : a));
    const primaryAccountId = opts.setPrimary === false ? (cur.primaryAccountId ?? accountId) : accountId;
    const next = persistUserState({
      ...cur,
      tier: cur.tier === 'authenticated' ? 'authenticated' : 'local',
      primaryAccountId,
      accounts,
    });
    return { ok: true, state: next, added: false };
  }

  if (cur.accounts.length >= MAX_LINKED_ACCOUNTS) {
    return { ok: false, reason: 'limit_reached' };
  }

  const created: LinkedAccount = {
    accountId,
    verified: false,
    label: label ?? null,
    personaName: profileName ?? null,
    avatarUrl: profileAvatar ?? null,
    rankTier: profileRank ?? null,
    addedAt: now,
  };
  const accounts = [...cur.accounts, created];
  const primaryAccountId = cur.primaryAccountId == null || opts.setPrimary !== false
    ? accountId
    : cur.primaryAccountId;

  const next = persistUserState({
    ...cur,
    tier: cur.tier === 'authenticated' ? 'authenticated' : 'local',
    primaryAccountId,
    accounts,
  });
  return { ok: true, state: next, added: true };
}

export function switchPrimaryAccount(rawAccountId: string | number): UserState {
  const accountId = normalizeAccountId(rawAccountId);
  const cur = getUserState();
  if (!accountId || !cur.accounts.some((a) => a.accountId === accountId)) return cur;
  if (cur.primaryAccountId === accountId) return cur;
  return persistUserState({ ...cur, primaryAccountId: accountId });
}

export function updateAccountLabel(rawAccountId: string | number, label: string | null): UserState {
  const accountId = normalizeAccountId(rawAccountId);
  const cur = getUserState();
  if (!accountId) return cur;
  const idx = cur.accounts.findIndex((a) => a.accountId === accountId);
  if (idx < 0) return cur;
  const nextLabel = cleanShortString(label, 32);
  if (cur.accounts[idx].label === nextLabel) return cur;
  const accounts = cur.accounts.map((a, i) => (i === idx ? { ...a, label: nextLabel } : a));
  return persistUserState({ ...cur, accounts }, { notifyLegacy: false });
}

export function updateAccountProfile(rawAccountId: string | number, profile: Partial<PlayerProfile> | null): UserState {
  const accountId = normalizeAccountId(rawAccountId);
  const cur = getUserState();
  if (!accountId || !profile) return cur;
  const idx = cur.accounts.findIndex((a) => a.accountId === accountId);
  if (idx < 0) return cur;

  const prev = cur.accounts[idx];
  const nextName = profile.name != null ? cleanShortString(profile.name, 80) : prev.personaName;
  const nextAvatar = profile.avatar != null ? cleanAvatarUrl(profile.avatar) : prev.avatarUrl;
  const nextRank = profile.rank_tier != null ? cleanRankTier(profile.rank_tier) : prev.rankTier;
  if (prev.personaName === nextName && prev.avatarUrl === nextAvatar && prev.rankTier === nextRank) return cur;

  const accounts = cur.accounts.map((a, i) => (
    i === idx ? { ...a, personaName: nextName, avatarUrl: nextAvatar, rankTier: nextRank } : a
  ));
  return persistUserState({ ...cur, accounts }, { notifyLegacy: false });
}

export function removeAccount(rawAccountId: string | number): UserState {
  const accountId = normalizeAccountId(rawAccountId);
  const cur = getUserState();
  if (!accountId || !cur.accounts.some((a) => a.accountId === accountId)) return cur;
  const accounts = cur.accounts.filter((a) => a.accountId !== accountId);
  const seenUntilByAccount = { ...cur.seenUntilByAccount };
  delete seenUntilByAccount[accountId];
  const primaryAccountId = cur.primaryAccountId === accountId
    ? (accounts[0]?.accountId ?? null)
    : cur.primaryAccountId;
  const tier = cur.tier === 'authenticated'
    ? 'authenticated'
    : accounts.length > 0
      ? 'local'
      : 'guest';
  return persistUserState({
    ...cur,
    tier,
    primaryAccountId,
    accounts,
    seenUntilByAccount,
  });
}

/** Update the high-water `seenUntil` timestamp strictly for an owned account. */
export function markAccountSeen(rawAccountId: string | number, startTime: number | null | undefined): UserState {
  const accountId = normalizeAccountId(rawAccountId);
  const cur = getUserState();
  if (!accountId || !startTime || !Number.isFinite(startTime) || startTime <= 0) return cur;
  if (!isMyAccount(accountId, cur)) return cur;
  const ts = Math.floor(startTime);
  if ((cur.seenUntilByAccount[accountId] ?? 0) >= ts) return cur;
  return persistUserState({
    ...cur,
    seenUntilByAccount: {
      ...cur.seenUntilByAccount,
      [accountId]: ts,
    },
  });
}

/** Record a match as reviewed (dual-writes legacy `dota2ai.coach.reviewed` + optional metadata). */
export function markMatchReviewed(
  matchId: string | number,
  meta: { hero?: string | null; accountId?: string | number | null; now?: number } = {},
): void {
  const id = String(matchId);
  if (!/^\d{1,20}$/.test(id)) return;
  markLegacyReviewed(id);

  const cur = getUserState();
  const hero = typeof meta.hero === 'string' && /^[a-z][a-z0-9_]{0,39}$/.test(meta.hero) ? meta.hero : null;
  const accountId = normalizeAccountId(meta.accountId);
  const at = Math.floor(meta.now ?? Date.now());
  const nextMeta = normalizeReviewedMeta({
    ...cur.reviewedMeta,
    [id]: { ...(hero ? { hero } : {}), ...(accountId ? { accountId } : {}), at },
  });
  persistUserState({ ...cur, reviewedMeta: nextMeta });
}

export function clearLocalIdentity(): UserState {
  const cur = getUserState();
  return persistUserState({
    ...EMPTY_USER_STATE,
    authEnabled: cur.authEnabled,
  });
}

/** Snapshot all local user & coaching state into a portable JSON structure. */
export function exportUserData(now = Date.now()): ExportedUserData {
  const state = getUserState();
  let checks: FocusCheckEntry[] = [];
  try {
    const raw = window.localStorage.getItem(FOCUS_CHECKS_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) checks = parsed;
  } catch {
    checks = [];
  }
  return {
    schema: 'dota2.ai/user-export@1',
    exportedAt: Math.floor(now),
    primaryAccountId: state.primaryAccountId,
    accounts: state.accounts,
    seenUntilByAccount: state.seenUntilByAccount,
    reviewed: [...reviewedMatches()],
    reviewedMeta: state.reviewedMeta,
    focusCard: activeFocus(),
    focusArchive: focusArchive(),
    focusChecks: checks,
  };
}

/** Merge a previously exported JSON snapshot into local user & coaching state. */
export function importUserData(raw: unknown): { ok: true; state: UserState } | { ok: false; reason: 'invalid_payload' } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'invalid_payload' };
  const payload = raw as Partial<ExportedUserData>;
  if (payload.schema !== 'dota2.ai/user-export@1') return { ok: false, reason: 'invalid_payload' };

  const cur = getUserState();
  const byId = new Map<string, LinkedAccount>(cur.accounts.map((a) => [a.accountId, a]));
  for (const item of Array.isArray(payload.accounts) ? payload.accounts : []) {
    const acc = normalizeLinkedAccount(item);
    if (!acc) continue;
    if (byId.has(acc.accountId)) {
      const prev = byId.get(acc.accountId)!;
      byId.set(acc.accountId, {
        ...prev,
        label: prev.label ?? acc.label,
        personaName: prev.personaName ?? acc.personaName,
        avatarUrl: prev.avatarUrl ?? acc.avatarUrl,
        rankTier: prev.rankTier ?? acc.rankTier,
      });
    } else if (byId.size < MAX_LINKED_ACCOUNTS) {
      byId.set(acc.accountId, { ...acc, verified: false });
    }
  }

  const accounts = [...byId.values()].slice(0, MAX_LINKED_ACCOUNTS);
  const incomingPrimary = normalizeAccountId(payload.primaryAccountId);
  const primaryAccountId = cur.primaryAccountId && byId.has(cur.primaryAccountId)
    ? cur.primaryAccountId
    : incomingPrimary && byId.has(incomingPrimary)
      ? incomingPrimary
      : accounts[0]?.accountId ?? null;

  const incomingSeen = normalizeSeenMap(payload.seenUntilByAccount);
  const seenUntilByAccount: Record<string, number> = { ...cur.seenUntilByAccount };
  for (const [id, ts] of Object.entries(incomingSeen)) {
    if (byId.has(id)) seenUntilByAccount[id] = Math.max(seenUntilByAccount[id] ?? 0, ts);
  }

  const reviewedMeta = normalizeReviewedMeta({
    ...normalizeReviewedMeta(payload.reviewedMeta),
    ...cur.reviewedMeta,
  });

  if (Array.isArray(payload.reviewed)) {
    for (const id of payload.reviewed) {
      if (typeof id === 'string' && /^\d{1,20}$/.test(id)) markLegacyReviewed(id);
    }
  }

  // Merge Focus Archive + Active Focus Card + Focus Checks without overwriting newer local cards.
  try {
    if (Array.isArray(payload.focusArchive) && typeof window !== 'undefined' && window.localStorage) {
      const existing = focusArchive();
      const map = new Map<string, FocusCard>(existing.map((c) => [c.id, c]));
      for (const c of payload.focusArchive) {
        if (!c || typeof c !== 'object' || typeof c.id !== 'string' || typeof c.title !== 'string') continue;
        const prev = map.get(c.id);
        if (!prev || (c.setAt ?? 0) > (prev.setAt ?? 0)) map.set(c.id, c);
      }
      window.localStorage.setItem(FOCUS_ARCHIVE_STORAGE_KEY, JSON.stringify([...map.values()].slice(-20)));
      window.dispatchEvent(new Event(FOCUS_ARCHIVE_CHANGED_EVENT));
    }
    if (payload.focusCard && typeof payload.focusCard === 'object') {
      const curFocus = activeFocus();
      if (!curFocus || (payload.focusCard.setAt ?? 0) > (curFocus.setAt ?? 0)) {
        setFocus(payload.focusCard);
      }
    }
    if (Array.isArray(payload.focusChecks)) {
      for (const chk of payload.focusChecks) {
        if (chk && typeof chk === 'object' && typeof chk.focusId === 'string' && Number.isFinite(chk.matchId)) {
          saveFocusCheck(chk);
        }
      }
    }
  } catch {
    // Ignore storage issues on focus merge.
  }

  const next = persistUserState({
    ...cur,
    tier: cur.tier === 'authenticated' ? 'authenticated' : accounts.length > 0 ? 'local' : 'guest',
    primaryAccountId,
    accounts,
    seenUntilByAccount,
    reviewedMeta,
  });
  return { ok: true, state: next };
}
