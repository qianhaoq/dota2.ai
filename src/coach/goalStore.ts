/**
 * Persistence and pure aggregators for non-mechanical Focus Cards and the cross-match Practice Log.
 * Mechanical training goals have been retired.
 */
import { useSyncExternalStore } from 'react';

export const FOCUS_STORAGE_KEY = 'dota2ai.coach.focus'; // gitleaks:allow (storage key name, not a secret)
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
  lang?: 'en' | 'zh' | 'ru';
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

export interface FocusCheckEntry {
  focusId: string;
  matchId: number;
  hero: string;
  lang: 'en' | 'zh' | 'ru';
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
  lang: 'en' | 'zh' | 'ru';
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

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeRaw(key: string, value: unknown): void {
  try {
    if (value == null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked: the change lasts for this page only.
  }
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
    && typeof f.cue === 'string'
    && typeof f.action === 'string'
    && typeof f.check_domain === 'string' && FOCUS_DOMAIN_SET.has(f.check_domain as FocusDomain)
  );
}

export function activeFocus(): FocusCard | null {
  const f = read<unknown>(FOCUS_STORAGE_KEY, null);
  return isFocusCard(f) ? f : null;
}

export function focusArchive(): FocusCard[] {
  const all = read<unknown>(FOCUS_ARCHIVE_STORAGE_KEY, []);
  return Array.isArray(all) ? all.filter(isFocusCard) : [];
}

export function setFocus(f: FocusCard | null): void {
  const prev = activeFocus();
  // Preserve any pre-existing active card (e.g. pinned before the archive existed) before
  // clearing or replacing it, then write BOTH storage keys BEFORE dispatching events so every
  // listener (including DSH profile sync) reads one consistent snapshot.
  let existing = focusArchive();
  let archiveChanged = false;
  if (prev && isFocusCard(prev) && !existing.some((item) => item.id === prev.id)) {
    existing = [...existing, prev];
    archiveChanged = true;
  }
  if (f && isFocusCard(f)) {
    existing = [...existing.filter((item) => item.id !== f.id), f];
    archiveChanged = true;
  }
  if (archiveChanged) {
    writeRaw(FOCUS_ARCHIVE_STORAGE_KEY, existing.slice(-MAX_ARCHIVED_FOCUS_CARDS));
  }
  writeRaw(FOCUS_STORAGE_KEY, f);
  if (archiveChanged) window.dispatchEvent(new Event(FOCUS_ARCHIVE_CHANGED_EVENT));
  window.dispatchEvent(new Event(FOCUS_CHANGED_EVENT));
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
  if (activeChanged) writeRaw(FOCUS_STORAGE_KEY, nextActive);
  window.dispatchEvent(new Event(FOCUS_ARCHIVE_CHANGED_EVENT));
  window.dispatchEvent(new Event(FOCUS_CHANGED_EVENT));
  return upgradedIds.size;
}

export function focusChecks(focusId: string): FocusCheckEntry[] {
  const all = read<FocusCheckEntry[]>(FOCUS_CHECKS_STORAGE_KEY, []);
  return Array.isArray(all) ? all.filter((c) => c?.focusId === focusId) : [];
}

export function saveFocusCheck(entry: FocusCheckEntry): void {
  const all = read<FocusCheckEntry[]>(FOCUS_CHECKS_STORAGE_KEY, []);
  const kept = (Array.isArray(all) ? all : []).filter(
    (c) => !(c?.focusId === entry.focusId && c?.matchId === entry.matchId && c?.hero === entry.hero && c?.lang === entry.lang),
  );
  kept.push(entry);
  write(FOCUS_CHECKS_STORAGE_KEY, kept.slice(-60), FOCUS_CHECKS_CHANGED_EVENT);
}

let cachedFocusRaw: string | null | undefined;
let cachedFocus: FocusCard | null = null;
function focusSnapshot(): FocusCard | null {
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(FOCUS_STORAGE_KEY); } catch { raw = null; }
  if (raw !== cachedFocusRaw) { cachedFocusRaw = raw; cachedFocus = activeFocus(); }
  return cachedFocus;
}
function subscribeFocus(onChange: () => void): () => void {
  window.addEventListener(FOCUS_CHANGED_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => { window.removeEventListener(FOCUS_CHANGED_EVENT, onChange); window.removeEventListener('storage', onChange); };
}

export function useActiveFocus(): FocusCard | null {
  return useSyncExternalStore(subscribeFocus, focusSnapshot, () => null);
}

const EMPTY_FOCUS_CARDS: FocusCard[] = [];
let cachedFocusArchiveRaw: string | null | undefined;
let cachedFocusArchive: FocusCard[] = EMPTY_FOCUS_CARDS;
function focusArchiveSnapshot(): FocusCard[] {
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(FOCUS_ARCHIVE_STORAGE_KEY); } catch { raw = null; }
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
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(FOCUS_CHECKS_STORAGE_KEY); } catch { raw = null; }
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
  return focusId ? all.filter((c) => c?.focusId === focusId) : EMPTY_FOCUS_CHECKS;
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
  opts: { accountId: string; lang?: 'en' | 'zh' | 'ru'; activeCard?: FocusCard | null },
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
      lang: entry.lang === 'zh' || entry.lang === 'ru' ? entry.lang : 'en',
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
