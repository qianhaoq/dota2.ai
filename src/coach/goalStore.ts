/**
 * Persistence and pure aggregators for non-mechanical Focus Cards and the cross-match Practice Log.
 * Mechanical training goals have been retired.
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react';

export const FOCUS_STORAGE_KEY = 'dota2ai.coach.focus'; // gitleaks:allow (storage key name, not a secret)
export const FOCUS_BY_ACCOUNT_STORAGE_KEY = 'dota2ai.coach.focusByAccount'; // gitleaks:allow (storage key name, not a secret)
export const FOCUS_ARCHIVE_STORAGE_KEY = 'dota2ai.coach.focusArchive'; // gitleaks:allow (storage key name, not a secret)
export const FOCUS_CHECKS_STORAGE_KEY = 'dota2ai.coach.focusChecks'; // gitleaks:allow (storage key name, not a secret)
export const FOCUS_CHANGED_EVENT = 'dota2ai:focus';
export const FOCUS_ARCHIVE_CHANGED_EVENT = 'dota2ai:focus-archive';
export const FOCUS_CHECKS_CHANGED_EVENT = 'dota2ai:focus-checks';
const MAX_ARCHIVED_FOCUS_CARDS = 20;
const STEAM_ANON_ACCOUNT_ID = 4294967295; // 2^32 - 1 (anonymous / private Steam sentinel)
const FOCUS_VERDICTS = new Set<FocusVerdict>(['practiced', 'needs_work', 'not_triggered']);
const FOCUS_DOMAIN_SET = new Set<FocusDomain>([
  'laning_trading',
  'early_rotation',
  'midgame_farm_tempo',
  'fight_positioning_and_spells',
  'item_timing_and_answer',
  'warding_and_smokes',
  'post_fight_objectives',
  'buyback_discipline',
]);

export type FocusDomain =
  | 'laning_trading'
  | 'early_rotation'
  | 'midgame_farm_tempo'
  | 'fight_positioning_and_spells'
  | 'item_timing_and_answer'
  | 'warding_and_smokes'
  | 'post_fight_objectives'
  | 'buyback_discipline';

export type FocusVerdict = 'practiced' | 'needs_work' | 'not_triggered';

export interface FocusCard {
  id: string;
  title: string;
  cue: string;
  action: string;
  why: string;
  check_domain: FocusDomain;
  fromMatch: number;
  hero: string;
  /** Canonical seat role when pinned ('pos_1'..'pos_5' or 'core' | 'support'); absent/null on legacy cards. */
  role?: string | null;
  /** Role label forwarded as source_role to focus-check / active_focus ('pos_1'..'pos_5', 'position_1'..'position_5', 'core', 'support'). */
  source_role?: string | null;
  lang?: 'en' | 'zh' | 'ru' | 'es';
  accountId?: string | null;
  setAt: number;
}

/**
 * Normalize a seat role (string or scoreboard role object) to canonical `'pos_1'..'pos_5' | 'core' | 'support'`,
 * or `null` when unknown. Honors "Unknown is not false".
 */
export function normalizeFocusRole(
  raw: string | { pos?: number | null; kind?: string | null } | null | undefined,
): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const s = raw.trim().toLowerCase();
    if (/^pos_[1-5]$/.test(s)) return s;
    const posMatch = s.match(/^(?:position[_ -]?|pos[_ -]?)([1-5])$/);
    if (posMatch) return `pos_${posMatch[1]}`;
    if (s === 'core' || s === 'support') return s;
    return null;
  }
  if (typeof raw === 'object') {
    if (typeof raw.pos === 'number' && Number.isInteger(raw.pos) && raw.pos >= 1 && raw.pos <= 5) {
      return `pos_${raw.pos}`;
    }
    if (raw.kind === 'core' || raw.kind === 'support') return raw.kind;
  }
  return null;
}

export interface ExportedCoachingProfile {
  schema: 'dota2.ai/coaching-profile@1';
  exportedAt: number;
  focusCard: FocusCard | null;
  focusByAccount: Record<string, FocusCard>;
  focusArchive: FocusCard[];
  focusChecks: FocusCheckEntry[];
}

export interface FocusCheckEntry {
  focusId: string;
  matchId: number;
  hero: string;
  lang: 'en' | 'zh' | 'ru' | 'es';
  verdict: FocusVerdict;
  commentary: string;
  refs: string[];
  checkedAt: number;
}

export interface PracticeDomainSummary {
  domain: FocusDomain;
  cards: number;
  checks: number;
  practiced: number;
  needs_work: number;
  not_triggered: number;
}

export interface PracticeLogCheckItem {
  focusId: string;
  /** Localized card title when matching the requested UI language; null when no matching-lang title exists. */
  focusTitle: string | null;
  domain: FocusDomain;
  matchId: number;
  hero: string;
  lang: 'en' | 'zh' | 'ru' | 'es';
  verdict: FocusVerdict;
  commentary: string;
  checkedAt: number;
}

export interface PracticeLogSummary {
  totalCards: number;
  totalChecks: number;
  verdicts: { practiced: number; needs_work: number; not_triggered: number };
  byDomain: PracticeDomainSummary[];
  recentChecks: PracticeLogCheckItem[];
}

const memStorage = new Map<string, string | null>();

function getStorageRaw(key: string): string | null {
  if (memStorage.has(key)) return memStorage.get(key) ?? null;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function setStorageRaw(key: string, serialized: string | null): void {
  try {
    if (serialized == null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, serialized);
    memStorage.delete(key);
  } catch {
    // Storage blocked or quota exceeded: keep an in-memory session mirror so UI stays functional.
    memStorage.set(key, serialized);
  }
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = getStorageRaw(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeRaw(key: string, value: unknown): void {
  setStorageRaw(key, value == null ? null : JSON.stringify(value));
}

function write(key: string, value: unknown, event: string): void {
  writeRaw(key, value);
  window.dispatchEvent(new Event(event));
}

function isFocusCard(v: unknown): v is FocusCard {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const f = v as Partial<FocusCard>;
  return (
    typeof f.id === 'string' && f.id.trim().length > 0
    && typeof f.title === 'string' && f.title.trim().length > 0
    && typeof f.cue === 'string' && f.cue.trim().length > 0
    && typeof f.action === 'string' && f.action.trim().length > 0
    && typeof f.check_domain === 'string' && FOCUS_DOMAIN_SET.has(f.check_domain as FocusDomain)
  );
}

function isFocusCheckEntry(v: unknown): v is FocusCheckEntry {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const c = v as Partial<FocusCheckEntry>;
  return (
    typeof c.focusId === 'string' && c.focusId.trim().length > 0
    && typeof c.matchId === 'number' && Number.isFinite(c.matchId) && c.matchId > 0
    && typeof c.hero === 'string' && c.hero.trim().length > 0
    && typeof c.verdict === 'string' && FOCUS_VERDICTS.has(c.verdict as FocusVerdict)
  );
}

function readLegacyFocus(): FocusCard | null {
  const f = read<unknown>(FOCUS_STORAGE_KEY, null);
  return isFocusCard(f) ? f : null;
}

function readRawFocusByAccount(): Record<string, FocusCard> {
  const raw = read<unknown>(FOCUS_BY_ACCOUNT_STORAGE_KEY, null);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, FocusCard> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const norm = normalizePublicAccountId(k);
    if (norm && isFocusCard(v)) {
      out[norm] = v.accountId === norm ? v : { ...v, accountId: norm };
    }
  }
  return out;
}

/**
 * Return all active per-account Focus Cards (`dota2ai.coach.focusByAccount`), seamlessly
 * including a legacy `dota2ai.coach.focus` card when its account is not yet in the map
 * (read-only migration: never mutates storage during render).
 */
export function loadFocusByAccount(): Record<string, FocusCard> {
  const map = readRawFocusByAccount();
  const legacy = readLegacyFocus();
  if (legacy) {
    const legacyAcc = normalizePublicAccountId(legacy.accountId);
    if (legacyAcc && !map[legacyAcc]) {
      map[legacyAcc] = legacy;
    }
  }
  return map;
}

/**
 * Load the active Focus Card.
 * - When `accountId` is supplied, reads strictly from that account's isolated slot
 *   (falling back to legacy `dota2ai.coach.focus` only when that card belongs to `accountId`).
 * - When omitted, returns the legacy single-slot active card for backward compatibility.
 */
export function loadFocusCard(accountId?: string | number | null): FocusCard | null {
  if (accountId !== undefined && accountId !== null && String(accountId).trim() !== '') {
    const norm = normalizePublicAccountId(accountId);
    if (!norm) return null;
    const map = readRawFocusByAccount();
    if (map[norm]) return map[norm];
    const legacy = readLegacyFocus();
    if (legacy && normalizePublicAccountId(legacy.accountId) === norm) return legacy;
    return null;
  }
  return readLegacyFocus();
}

export function activeFocus(accountId?: string | number | null): FocusCard | null {
  return loadFocusCard(accountId);
}

export function focusArchive(): FocusCard[] {
  const all = read<unknown>(FOCUS_ARCHIVE_STORAGE_KEY, []);
  return Array.isArray(all) ? all.filter(isFocusCard) : [];
}

/**
 * Save an active Focus Card, isolating per `accountId` in `dota2ai.coach.focusByAccount`
 * while preserving backward-compatible legacy migration and archive persistence.
 */
export function saveFocusCard(card: FocusCard, accountId?: string | number | null): void {
  if (!isFocusCard(card)) return;
  const legacy = readLegacyFocus();
  const map = readRawFocusByAccount();
  let mapChanged = false;

  // Migrate any pre-existing legacy card into the per-account map before replacing legacy slot
  // so Account A's card is preserved when pinning a new card for Account B.
  if (legacy) {
    const legacyAcc = normalizePublicAccountId(legacy.accountId);
    if (legacyAcc && !map[legacyAcc]) {
      map[legacyAcc] = legacy;
      mapChanged = true;
    }
  }

  const targetAcc = normalizePublicAccountId(accountId ?? card.accountId);
  const savedCard: FocusCard = targetAcc ? { ...card, accountId: targetAcc } : card;
  const prevTarget = targetAcc ? map[targetAcc] ?? null : legacy;

  // Preserve pre-existing active cards before replacing them, then write ALL storage keys
  // BEFORE dispatching events so listeners (including DSH profile sync) read one consistent snapshot.
  let existing = focusArchive();
  let archiveChanged = false;
  for (const prev of [legacy, prevTarget]) {
    if (prev && isFocusCard(prev) && !existing.some((item) => item.id === prev.id)) {
      existing = [...existing, prev];
      archiveChanged = true;
    }
  }
  existing = [...existing.filter((item) => item.id !== savedCard.id), savedCard];
  archiveChanged = true;

  if (targetAcc) {
    map[targetAcc] = savedCard;
    mapChanged = true;
  }

  if (archiveChanged) {
    writeRaw(FOCUS_ARCHIVE_STORAGE_KEY, existing.slice(-MAX_ARCHIVED_FOCUS_CARDS));
  }
  if (mapChanged) {
    writeRaw(FOCUS_BY_ACCOUNT_STORAGE_KEY, Object.keys(map).length > 0 ? map : null);
  }
  writeRaw(FOCUS_STORAGE_KEY, savedCard);
  if (archiveChanged) window.dispatchEvent(new Event(FOCUS_ARCHIVE_CHANGED_EVENT));
  window.dispatchEvent(new Event(FOCUS_CHANGED_EVENT));
}

/**
 * Clear an active Focus Card.
 * - When `accountId` is supplied, removes ONLY that account's slot so other accounts' cards stay intact.
 * - When omitted, clears only the unassigned / legacy slot while preserving every linked account's card
 *   in `dota2ai.coach.focusByAccount`.
 */
export function clearFocusCard(accountId?: string | number | null): void {
  const hasAccArg = accountId !== undefined && accountId !== null && String(accountId).trim() !== '';
  const targetAcc = hasAccArg ? normalizePublicAccountId(accountId) : null;
  if (hasAccArg && !targetAcc) return;

  const legacy = readLegacyFocus();
  const map = readRawFocusByAccount();
  let mapChanged = false;

  if (legacy) {
    const legacyAcc = normalizePublicAccountId(legacy.accountId);
    if (legacyAcc && !map[legacyAcc]) {
      map[legacyAcc] = legacy;
      mapChanged = true;
    }
  }

  let existing = focusArchive();
  let archiveChanged = false;
  const archiveIfMissing = (c: FocusCard | null) => {
    if (c && isFocusCard(c) && !existing.some((item) => item.id === c.id)) {
      existing = [...existing, c];
      archiveChanged = true;
    }
  };

  if (targetAcc) {
    const prev = map[targetAcc] ?? (legacy && normalizePublicAccountId(legacy.accountId) === targetAcc ? legacy : null);
    archiveIfMissing(prev);
    if (targetAcc in map) {
      delete map[targetAcc];
      mapChanged = true;
    }
    if (archiveChanged) {
      writeRaw(FOCUS_ARCHIVE_STORAGE_KEY, existing.slice(-MAX_ARCHIVED_FOCUS_CARDS));
    }
    if (mapChanged) {
      writeRaw(FOCUS_BY_ACCOUNT_STORAGE_KEY, Object.keys(map).length > 0 ? map : null);
    }
    // Only clear legacy slot when it belonged to `targetAcc` so another account's legacy card is untouched.
    if (legacy && normalizePublicAccountId(legacy.accountId) === targetAcc) {
      writeRaw(FOCUS_STORAGE_KEY, null);
    }
  } else {
    archiveIfMissing(legacy);
    if (archiveChanged) {
      writeRaw(FOCUS_ARCHIVE_STORAGE_KEY, existing.slice(-MAX_ARCHIVED_FOCUS_CARDS));
    }
    if (mapChanged) {
      writeRaw(FOCUS_BY_ACCOUNT_STORAGE_KEY, Object.keys(map).length > 0 ? map : null);
    }
    writeRaw(FOCUS_STORAGE_KEY, null);
  }

  if (archiveChanged) window.dispatchEvent(new Event(FOCUS_ARCHIVE_CHANGED_EVENT));
  window.dispatchEvent(new Event(FOCUS_CHANGED_EVENT));
}

export function setFocus(f: FocusCard | null, accountId?: string | number | null): void {
  if (f == null) clearFocusCard(accountId);
  else saveFocusCard(f, accountId);
}

export function normalizePublicAccountId(raw: string | number | null | undefined): string | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw > 0 && raw < STEAM_ANON_ACCOUNT_ID ? String(raw) : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^[1-9]\d{0,9}$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 && n < STEAM_ANON_ACCOUNT_ID ? trimmed : null;
  }
  return null;
}

const HERO_ICON_SLUG_RE = /\/heroes\/icons\/([a-z0-9_]+)\.png(?:$|\?)/i;

function normalizeHeroSlug(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase().replace(/^npc_dota_hero_/, '');
  return /^[a-z0-9_]+$/.test(normalized) ? normalized : null;
}

/**
 * Extract a verified `match_id -> canonical hero slug` map from a player's public recent matches.
 * Entries whose hero slug cannot be established stay omitted (unknown is never guessed).
 */
export function verifiedMatchHeroes(
  matches: ReadonlyArray<{ match_id: number; hero?: { slug?: string | null; icon?: string | null } | null }>,
): Map<number, string> {
  const map = new Map<number, string>();
  for (const m of matches) {
    if (!Number.isFinite(m?.match_id)) continue;
    const fromSlug = normalizeHeroSlug(m.hero?.slug);
    const iconMatch = typeof m.hero?.icon === 'string' ? m.hero.icon.match(HERO_ICON_SLUG_RE) : null;
    const slug = fromSlug ?? normalizeHeroSlug(iconMatch?.[1]);
    if (slug) map.set(m.match_id, slug);
  }
  return map;
}

/**
 * Safely backfill `accountId` on previously accountless Focus Cards (`accountId == null`) whose
 * `(fromMatch, hero)` pair matches the hero this account actually played in `verifiedMatches`.
 * Never overwrites an already-assigned card and never assigns a teammate's or opponent's card
 * from the same match (or a match with unknown hero).
 */
export function backfillFocusAccount(accountId: string, verifiedMatches: ReadonlyMap<number, string>): number {
  const normalized = normalizePublicAccountId(accountId);
  if (!normalized || !verifiedMatches || verifiedMatches.size === 0) return 0;

  const shouldBackfill = (card: FocusCard): boolean => {
    if (!(card.accountId == null || String(card.accountId).trim() === '')) return false;
    if (!Number.isFinite(card.fromMatch)) return false;
    const playedHero = normalizeHeroSlug(verifiedMatches.get(card.fromMatch));
    const cardHero = normalizeHeroSlug(card.hero);
    return Boolean(playedHero && cardHero && playedHero === cardHero);
  };

  const curActive = activeFocus();
  const curArchive = focusArchive();
  const upgradedIds = new Set<string>();

  let activeChanged = false;
  let nextActive = curActive;
  if (curActive && shouldBackfill(curActive)) {
    nextActive = { ...curActive, accountId: normalized };
    activeChanged = true;
    upgradedIds.add(curActive.id);
  }

  let archiveChanged = false;
  const nextArchive = curArchive.map((item) => {
    if (!shouldBackfill(item)) return item;
    archiveChanged = true;
    upgradedIds.add(item.id);
    return { ...item, accountId: normalized };
  });

  if (!activeChanged && !archiveChanged) return 0;
  if (archiveChanged) writeRaw(FOCUS_ARCHIVE_STORAGE_KEY, nextArchive);
  if (activeChanged && nextActive) {
    writeRaw(FOCUS_STORAGE_KEY, nextActive);
    const map = readRawFocusByAccount();
    const existingForAcc = map[normalized];
    if (!existingForAcc || (nextActive.setAt ?? 0) >= (existingForAcc.setAt ?? 0)) {
      map[normalized] = nextActive;
      writeRaw(FOCUS_BY_ACCOUNT_STORAGE_KEY, map);
    }
  }
  window.dispatchEvent(new Event(FOCUS_ARCHIVE_CHANGED_EVENT));
  window.dispatchEvent(new Event(FOCUS_CHANGED_EVENT));
  return upgradedIds.size;
}

/** Export portable local-first coaching state (per-account Focus Cards, archive, and practice checks). */
export function exportCoachingProfile(now = Date.now()): ExportedCoachingProfile {
  const rawChecks = read<unknown>(FOCUS_CHECKS_STORAGE_KEY, []);
  return {
    schema: 'dota2.ai/coaching-profile@1',
    exportedAt: Math.floor(now),
    focusCard: loadFocusCard(),
    focusByAccount: loadFocusByAccount(),
    focusArchive: focusArchive(),
    focusChecks: Array.isArray(rawChecks) ? rawChecks.filter(isFocusCheckEntry) : [],
  };
}

/**
 * Import a previously exported coaching profile (`dota2.ai/coaching-profile@1`) or full user
 * export (`dota2.ai/user-export@1`), merging per-account Focus Cards, archive, and checks without
 * overwriting newer local cards.
 */
export function importCoachingProfile(
  raw: unknown,
): { ok: true; importedCards: number; importedChecks: number } | { ok: false; reason: 'invalid_payload' } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'invalid_payload' };
  const payload = raw as {
    schema?: unknown;
    focusCard?: unknown;
    focusByAccount?: unknown;
    focusArchive?: unknown;
    focusChecks?: unknown;
  };
  if (payload.schema !== 'dota2.ai/coaching-profile@1' && payload.schema !== 'dota2.ai/user-export@1') {
    return { ok: false, reason: 'invalid_payload' };
  }

  let importedCards = 0;
  let importedChecks = 0;
  let archiveChanged = false;
  let focusChanged = false;

  // 1. Merge archive (newer setAt wins per card id, capped at MAX_ARCHIVED_FOCUS_CARDS)
  const archiveMap = new Map<string, FocusCard>(focusArchive().map((c) => [c.id, c]));
  const considerArchive = (c: FocusCard) => {
    const prev = archiveMap.get(c.id);
    if (!prev || (c.setAt ?? 0) > (prev.setAt ?? 0)) {
      archiveMap.set(c.id, c);
      archiveChanged = true;
    }
  };
  if (Array.isArray(payload.focusArchive)) {
    for (const item of payload.focusArchive) {
      if (!isFocusCard(item)) continue;
      const prev = archiveMap.get(item.id);
      if (!prev || (item.setAt ?? 0) > (prev.setAt ?? 0)) {
        importedCards += 1;
        considerArchive(item);
      }
    }
  }

  // 2. Merge per-account active map (plus legacy focusCard)
  const byAcc = loadFocusByAccount();
  let mapChanged = false;
  const mergeAccountCard = (accRaw: string | null | undefined, card: FocusCard) => {
    const norm = normalizePublicAccountId(accRaw ?? card.accountId);
    if (!norm) return;
    const normalizedCard = card.accountId === norm ? card : { ...card, accountId: norm };
    const prev = byAcc[norm];
    if (!prev || (normalizedCard.setAt ?? 0) > (prev.setAt ?? 0)) {
      byAcc[norm] = normalizedCard;
      mapChanged = true;
      focusChanged = true;
      importedCards += 1;
    }
    considerArchive(normalizedCard);
  };

  if (payload.focusByAccount && typeof payload.focusByAccount === 'object' && !Array.isArray(payload.focusByAccount)) {
    for (const [accKey, item] of Object.entries(payload.focusByAccount as Record<string, unknown>)) {
      if (isFocusCard(item)) mergeAccountCard(accKey, item);
    }
  }

  const incomingLegacy = isFocusCard(payload.focusCard) ? payload.focusCard : null;
  let nextLegacy = readLegacyFocus();
  if (incomingLegacy) {
    mergeAccountCard(incomingLegacy.accountId, incomingLegacy);
    considerArchive(incomingLegacy);
    if (!nextLegacy || (incomingLegacy.setAt ?? 0) > (nextLegacy.setAt ?? 0)) {
      nextLegacy = incomingLegacy;
      focusChanged = true;
    }
  } else if (!nextLegacy && Object.keys(byAcc).length > 0) {
    // Keep legacy key populated with the most recent per-account card for backward compatibility.
    const newest = Object.values(byAcc).sort((a, b) => (b.setAt ?? 0) - (a.setAt ?? 0))[0] ?? null;
    if (newest) {
      nextLegacy = newest;
      focusChanged = true;
    }
  }

  if (archiveChanged) {
    const mergedArchive = [...archiveMap.values()]
      .sort((a, b) => (a.setAt ?? 0) - (b.setAt ?? 0))
      .slice(-MAX_ARCHIVED_FOCUS_CARDS);
    writeRaw(FOCUS_ARCHIVE_STORAGE_KEY, mergedArchive);
  }
  if (mapChanged) {
    writeRaw(FOCUS_BY_ACCOUNT_STORAGE_KEY, Object.keys(byAcc).length > 0 ? byAcc : null);
  }
  if (focusChanged && nextLegacy) {
    writeRaw(FOCUS_STORAGE_KEY, nextLegacy);
  }

  if (archiveChanged) window.dispatchEvent(new Event(FOCUS_ARCHIVE_CHANGED_EVENT));
  if (focusChanged || mapChanged) window.dispatchEvent(new Event(FOCUS_CHANGED_EVENT));

  // 3. Merge focus checks
  if (Array.isArray(payload.focusChecks)) {
    for (const chk of payload.focusChecks) {
      if (!isFocusCheckEntry(chk)) continue;
      saveFocusCheck({
        focusId: chk.focusId,
        matchId: chk.matchId,
        hero: chk.hero,
        lang: chk.lang === 'zh' || chk.lang === 'ru' || chk.lang === 'es' ? chk.lang : 'en',
        verdict: chk.verdict,
        commentary: typeof chk.commentary === 'string' ? chk.commentary : '',
        refs: Array.isArray(chk.refs) ? chk.refs.filter((r): r is string => typeof r === 'string') : [],
        checkedAt: Number.isFinite(chk.checkedAt) ? chk.checkedAt : 0,
      });
      importedChecks += 1;
    }
  }

  return { ok: true, importedCards, importedChecks };
}

export function loadAllFocusChecks(): FocusCheckEntry[] {
  const all = read<FocusCheckEntry[]>(FOCUS_CHECKS_STORAGE_KEY, []);
  return Array.isArray(all) ? all : [];
}

export function focusChecks(focusId: string): FocusCheckEntry[] {
  return loadAllFocusChecks().filter((c) => c?.focusId === focusId);
}

export function saveFocusCheck(entry: FocusCheckEntry): void {
  const all = read<FocusCheckEntry[]>(FOCUS_CHECKS_STORAGE_KEY, []);
  const kept = (Array.isArray(all) ? all : []).filter(
    (c) => !(c?.focusId === entry.focusId && c?.matchId === entry.matchId && c?.hero === entry.hero && c?.lang === entry.lang),
  );
  kept.push(entry);
  write(FOCUS_CHECKS_STORAGE_KEY, kept.slice(-60), FOCUS_CHECKS_CHANGED_EVENT);
}

const focusSnapCache = new Map<string, { sig: string; card: FocusCard | null }>();
function focusSnapshotFor(accountId?: string | number | null): FocusCard | null {
  const hasAcc = accountId !== undefined && accountId !== null && String(accountId).trim() !== '';
  const norm = hasAcc ? normalizePublicAccountId(accountId) : null;
  const cacheKey = hasAcc ? `acc:${norm ?? '__invalid__'}` : '__legacy__';
  const legacyRaw = getStorageRaw(FOCUS_STORAGE_KEY);
  const mapRaw = getStorageRaw(FOCUS_BY_ACCOUNT_STORAGE_KEY);
  const sig = `${legacyRaw ?? ''}\u0000${mapRaw ?? ''}`;
  const cached = focusSnapCache.get(cacheKey);
  if (cached && cached.sig === sig) return cached.card;
  const card = loadFocusCard(accountId);
  focusSnapCache.set(cacheKey, { sig, card });
  if (focusSnapCache.size > 32) {
    const oldest = focusSnapCache.keys().next().value;
    if (oldest !== undefined) focusSnapCache.delete(oldest);
  }
  return card;
}
function subscribeFocus(onChange: () => void): () => void {
  window.addEventListener(FOCUS_CHANGED_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => { window.removeEventListener(FOCUS_CHANGED_EVENT, onChange); window.removeEventListener('storage', onChange); };
}

export function useActiveFocus(accountId?: string | number | null): FocusCard | null {
  const getSnapshot = useCallback(() => focusSnapshotFor(accountId), [accountId]);
  return useSyncExternalStore(subscribeFocus, getSnapshot, () => null);
}

const EMPTY_FOCUS_CARDS: FocusCard[] = [];
let cachedFocusArchiveRaw: string | null | undefined;
let cachedFocusArchive: FocusCard[] = EMPTY_FOCUS_CARDS;
function focusArchiveSnapshot(): FocusCard[] {
  const raw = getStorageRaw(FOCUS_ARCHIVE_STORAGE_KEY);
  if (raw !== cachedFocusArchiveRaw) {
    cachedFocusArchiveRaw = raw;
    const next = focusArchive();
    cachedFocusArchive = next.length ? next : EMPTY_FOCUS_CARDS;
  }
  return cachedFocusArchive;
}
function subscribeFocusArchive(onChange: () => void): () => void {
  window.addEventListener(FOCUS_ARCHIVE_CHANGED_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => { window.removeEventListener(FOCUS_ARCHIVE_CHANGED_EVENT, onChange); window.removeEventListener('storage', onChange); };
}

export function useFocusArchive(): FocusCard[] {
  return useSyncExternalStore(subscribeFocusArchive, focusArchiveSnapshot, () => EMPTY_FOCUS_CARDS);
}

const EMPTY_FOCUS_CHECKS: FocusCheckEntry[] = [];
let cachedFocusChecksRaw: string | null | undefined;
let cachedFocusChecks: FocusCheckEntry[] = EMPTY_FOCUS_CHECKS;
function allFocusChecksSnapshot(): FocusCheckEntry[] {
  const raw = getStorageRaw(FOCUS_CHECKS_STORAGE_KEY);
  if (raw !== cachedFocusChecksRaw) {
    cachedFocusChecksRaw = raw;
    const parsed = read<FocusCheckEntry[]>(FOCUS_CHECKS_STORAGE_KEY, []);
    cachedFocusChecks = Array.isArray(parsed) && parsed.length ? parsed : EMPTY_FOCUS_CHECKS;
  }
  return cachedFocusChecks;
}
function subscribeFocusChecks(onChange: () => void): () => void {
  window.addEventListener(FOCUS_CHECKS_CHANGED_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => { window.removeEventListener(FOCUS_CHECKS_CHANGED_EVENT, onChange); window.removeEventListener('storage', onChange); };
}

export function useAllFocusChecks(): FocusCheckEntry[] {
  return useSyncExternalStore(subscribeFocusChecks, allFocusChecksSnapshot, () => EMPTY_FOCUS_CHECKS);
}

export function useFocusChecks(focusId: string | null): FocusCheckEntry[] {
  const all = useAllFocusChecks();
  return useMemo(
    () => (focusId ? all.filter((c) => c?.focusId === focusId) : EMPTY_FOCUS_CHECKS),
    [all, focusId],
  );
}

/**
 * Ownership boundary for cross-match Practice Log cards:
 * - Requires a persisted `accountId` matching `accountId`.
 * - Accountless cards (genuinely unknown ownership, e.g. pinned from a direct match visit before
 *   any account was known) stay unassigned rather than drifting with the mutable last-viewed account.
 */
export function focusCardBelongsToAccount(
  card: FocusCard,
  accountId: string,
): boolean {
  if (!accountId) return false;
  return card.accountId != null && String(card.accountId).trim() !== '' && String(card.accountId) === accountId;
}

/**
 * Pure cross-match Practice Log aggregator scoped strictly to one player account.
 * Merges `activeCard` (if pre-archive) with `archive`, filters strictly by persisted `accountId`,
 * joins only checks belonging to owned cards, deduplicates multiple language checks on the
 * same `(focusId, matchId, hero)`, and selects commentary strictly in `opts.lang` (omitting
 * unmatched-language commentary so UI language invariants hold).
 */
export function summarizePracticeLog(
  archive: readonly FocusCard[],
  checks: readonly FocusCheckEntry[],
  opts: { accountId: string; lang?: 'en' | 'zh' | 'ru' | 'es'; activeCard?: FocusCard | null },
): PracticeLogSummary {
  const cardsById = new Map<string, FocusCard>();
  for (const item of Array.isArray(archive) ? archive : []) {
    if (isFocusCard(item) && focusCardBelongsToAccount(item, opts.accountId)) {
      cardsById.set(item.id, item);
    }
  }
  if (opts.activeCard && isFocusCard(opts.activeCard) && !cardsById.has(opts.activeCard.id)) {
    if (focusCardBelongsToAccount(opts.activeCard, opts.accountId)) {
      cardsById.set(opts.activeCard.id, opts.activeCard);
    }
  }

  const ownedCards = [...cardsById.values()];
  const grouped = new Map<string, FocusCheckEntry[]>();
  for (const raw of Array.isArray(checks) ? checks : []) {
    if (!raw || typeof raw !== 'object') continue;
    if (typeof raw.focusId !== 'string' || !cardsById.has(raw.focusId)) continue;
    if (!FOCUS_VERDICTS.has(raw.verdict)) continue;
    if (!Number.isFinite(raw.matchId) || raw.matchId <= 0 || typeof raw.hero !== 'string' || !raw.hero) continue;
    const key = `${raw.focusId}:${raw.matchId}:${raw.hero}`;
    const list = grouped.get(key);
    if (list) list.push(raw);
    else grouped.set(key, [raw]);
  }

  const pickNewest = (list: FocusCheckEntry[]): FocusCheckEntry => list.reduce((best, cur) => {
    const curTs = Number.isFinite(cur.checkedAt) ? cur.checkedAt : 0;
    const bestTs = Number.isFinite(best.checkedAt) ? best.checkedAt : 0;
    return curTs >= bestTs ? cur : best;
  });

  const targetLang = opts.lang;
  const uniqueChecks: { entry: FocusCheckEntry; commentary: string }[] = [];
  for (const list of grouped.values()) {
    // Always pick the newest check across languages for verdict & timestamp so totals never flip
    // when switching UI language and always agree with PlayerPage's active-card tally.
    const latest = pickNewest(list);
    let commentary = '';
    if (!targetLang) {
      commentary = typeof latest.commentary === 'string' ? latest.commentary.trim() : '';
    } else if (latest.lang === targetLang) {
      commentary = typeof latest.commentary === 'string' ? latest.commentary.trim() : '';
    } else {
      // Only attach localized commentary from another check in `targetLang` when it agrees with
      // the latest verdict (never render foreign-language prose or contradictory commentary).
      const localized = list.filter((c) => c.lang === targetLang && c.verdict === latest.verdict);
      if (localized.length > 0) {
        const bestLocalized = pickNewest(localized);
        commentary = typeof bestLocalized.commentary === 'string' ? bestLocalized.commentary.trim() : '';
      }
    }
    uniqueChecks.push({ entry: latest, commentary });
  }

  const verdicts = { practiced: 0, needs_work: 0, not_triggered: 0 };
  const domainMap = new Map<FocusDomain, PracticeDomainSummary>();

  const ensureDomain = (domain: FocusDomain): PracticeDomainSummary => {
    let row = domainMap.get(domain);
    if (!row) {
      row = { domain, cards: 0, checks: 0, practiced: 0, needs_work: 0, not_triggered: 0 };
      domainMap.set(domain, row);
    }
    return row;
  };

  for (const card of ownedCards) {
    ensureDomain(card.check_domain).cards += 1;
  }

  const recentChecks: PracticeLogCheckItem[] = [];
  for (const { entry, commentary } of uniqueChecks) {
    const card = cardsById.get(entry.focusId);
    if (!card) continue;
    verdicts[entry.verdict] += 1;
    const dRow = ensureDomain(card.check_domain);
    dRow.checks += 1;
    dRow[entry.verdict] += 1;
    recentChecks.push({
      focusId: entry.focusId,
      focusTitle: !targetLang || card.lang === targetLang ? card.title : null,
      domain: card.check_domain,
      matchId: entry.matchId,
      hero: entry.hero,
      lang: entry.lang === 'zh' || entry.lang === 'ru' || entry.lang === 'es' ? entry.lang : 'en',
      verdict: entry.verdict,
      commentary,
      checkedAt: Number.isFinite(entry.checkedAt) ? entry.checkedAt : 0,
    });
  }

  recentChecks.sort((a, b) => b.checkedAt - a.checkedAt || b.matchId - a.matchId);
  const byDomain = [...domainMap.values()].sort(
    (a, b) => b.checks - a.checks || b.cards - a.cards || a.domain.localeCompare(b.domain),
  );

  return {
    totalCards: ownedCards.length,
    totalChecks: uniqueChecks.length,
    verdicts,
    byDomain,
    recentChecks: recentChecks.slice(0, 10),
  };
}
