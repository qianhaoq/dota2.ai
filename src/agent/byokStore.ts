/**
 * Browser-local storage for Web DeepSeek BYOK (ADR-008).
 *
 * Privacy guarantees:
 * - The API key lives strictly in browser storage (`sessionStorage` by default; `localStorage`
 *   only when the user explicitly opts in) and is never sent to any LLM prompt or persisted on
 *   the server.
 * - Reviews generated via BYOK are cached strictly in browser `localStorage` (bounded LRU,
 *   never written to the public server cache).
 */
import { useCallback, useEffect, useState } from 'react';
import { DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/review/schema.js';
import { getDota2AiRuntime } from '../runtime/dota2aiRuntime';
import type { ReviewState } from './api';

export const BYOK_HEADER = 'X-DeepSeek-Api-Key';
const BYOK_STORAGE_SLOT = 'dota2ai.byok.deepseek.key.v1';
const REVIEWS_STORAGE_KEY = 'dota2ai.byok.reviews.v1';
const MAX_LOCAL_BYOK_REVIEWS = 20;

const DEEPSEEK_KEY_RE = /^sk-[A-Za-z0-9_-]{12,256}$/;

type Listener = () => void;
const listeners = new Set<Listener>();

function emit(): void {
  for (const fn of listeners) {
    try { fn(); } catch { /* ignore subscriber errors */ }
  }
}

export function isValidDeepSeekKey(raw: string): boolean {
  return typeof raw === 'string' && DEEPSEEK_KEY_RE.test(raw.trim());
}

/** Mask an API key for UI display only (e.g. `sk-••••abcd`). Never display the full key. */
export function maskByokKey(key: string): string {
  const s = key.trim();
  if (s.length <= 8) return 'sk-••••';
  return `${s.slice(0, 3)}••••${s.slice(-4)}`;
}

function storageOf(kind: 'session' | 'local'): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return kind === 'session' ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

function safeGet(kind: 'session' | 'local', key: string): string | null {
  try {
    return storageOf(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSet(kind: 'session' | 'local', key: string, value: string): boolean {
  try {
    const store = storageOf(kind);
    if (!store) return false;
    store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeRemove(kind: 'session' | 'local', key: string): void {
  try {
    storageOf(kind)?.removeItem(key);
  } catch { /* ignore */ }
}

/** Read the user's locally saved DeepSeek API key (`sessionStorage` first, then `localStorage`). */
export function getByokKey(): string | null {
  const sessionVal = safeGet('session', BYOK_STORAGE_SLOT);
  if (sessionVal && isValidDeepSeekKey(sessionVal)) return sessionVal.trim();
  const localVal = safeGet('local', BYOK_STORAGE_SLOT);
  if (localVal && isValidDeepSeekKey(localVal)) return localVal.trim();
  return null;
}

/** Whether the user opted in to persist the key in `localStorage` across browser sessions. */
export function getByokPersist(): boolean {
  const localVal = safeGet('local', BYOK_STORAGE_SLOT);
  return Boolean(localVal && isValidDeepSeekKey(localVal));
}

/** Save a validated DeepSeek API key locally in the browser (`persist=false` → `sessionStorage`). */
export function setByokKey(raw: string, persist = false): boolean {
  if (typeof window === 'undefined') return false;
  const trimmed = raw.trim();
  if (!isValidDeepSeekKey(trimmed)) return false;
  if (persist) {
    safeSet('local', BYOK_STORAGE_SLOT, trimmed);
    safeRemove('session', BYOK_STORAGE_SLOT);
  } else {
    safeSet('session', BYOK_STORAGE_SLOT, trimmed);
    safeRemove('local', BYOK_STORAGE_SLOT);
  }
  emit();
  return true;
}

/** Immediately remove the DeepSeek API key from both `sessionStorage` and `localStorage`. */
export function clearByokKey(): void {
  if (typeof window === 'undefined') return;
  safeRemove('session', BYOK_STORAGE_SLOT);
  safeRemove('local', BYOK_STORAGE_SLOT);
  emit();
}

/** Return the BYOK request header when a valid local DeepSeek key is configured on web, else `{}`. */
export function byokHeaders(): Record<string, string> {
  if (getDota2AiRuntime().surface === 'dsh') return {};
  const key = getByokKey();
  return key ? { [BYOK_HEADER]: key } : {};
}

export function subscribeByokKey(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Reactive React hook for the browser-local DeepSeek BYOK key. */
export function useByokKey() {
  const [key, setKeyState] = useState<string | null>(() => getByokKey());
  const [persist, setPersistState] = useState<boolean>(() => getByokPersist());

  useEffect(() => {
    const sync = () => {
      setKeyState(getByokKey());
      setPersistState(getByokPersist());
    };
    const unsub = subscribeByokKey(sync);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === BYOK_STORAGE_SLOT) sync();
    };
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
    return () => {
      unsub();
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
    };
  }, []);

  const save = useCallback((raw: string, remember: boolean) => setByokKey(raw, remember), []);
  const clear = useCallback(() => { clearByokKey(); }, []);

  return {
    key,
    masked: key ? maskByokKey(key) : null,
    persist,
    save,
    clear,
  };
}

// ---------------------------------------------------------------------------
// Browser-local BYOK review cache (never uploaded to server public cache)
// ---------------------------------------------------------------------------

export interface ByokReviewKeyParts {
  matchId: string;
  hero: string;
  lang: string;
  plan?: string | null;
  focusFight?: string | null;
  sourceMode?: string | null;
  promptVersion?: number | null;
}

type ReadyReviewState = Extract<ReviewState, { status: 'ready' }>;

interface StoredByokReviewEntry {
  key: string;
  savedAt: number;
  payload: ReadyReviewState;
}

export function byokReviewCacheKey(p: ByokReviewKeyParts): string {
  return [
    String(p.matchId),
    String(p.hero).trim().toLowerCase(),
    String(p.lang),
    p.plan ?? '',
    p.focusFight ?? '',
    p.sourceMode ?? 'trace',
    `v${p.promptVersion ?? DEEP_REVIEW_PROMPT_VERSION}`,
  ].join('|');
}

function readLocalByokEntries(): StoredByokReviewEntry[] {
  const raw = safeGet('local', REVIEWS_STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is StoredByokReviewEntry =>
        Boolean(e) && typeof e === 'object' && typeof e.key === 'string' && typeof e.savedAt === 'number' && e.payload?.status === 'ready' && Boolean(e.payload?.review),
    );
  } catch {
    return [];
  }
}

function writeLocalByokEntries(entries: StoredByokReviewEntry[]): void {
  const bounded = entries.slice(-MAX_LOCAL_BYOK_REVIEWS);
  if (safeSet('local', REVIEWS_STORAGE_KEY, JSON.stringify(bounded))) return;
  // Quota fallback: keep only the newest few reviews if localStorage is tight.
  safeSet('local', REVIEWS_STORAGE_KEY, JSON.stringify(bounded.slice(-3)));
}

export function loadLocalByokReview(parts: ByokReviewKeyParts): ReadyReviewState | null {
  const k = byokReviewCacheKey(parts);
  const hit = readLocalByokEntries().find((e) => e.key === k);
  return hit ? { ...hit.payload, byok: true } : null;
}

export function saveLocalByokReview(parts: ByokReviewKeyParts, payload: ReadyReviewState): void {
  const k = byokReviewCacheKey(parts);
  const clean: ReadyReviewState = { ...payload, byok: true };
  const others = readLocalByokEntries().filter((e) => e.key !== k);
  others.push({ key: k, savedAt: Date.now(), payload: clean });
  writeLocalByokEntries(others);
}

export function deleteLocalByokReview(parts: ByokReviewKeyParts): void {
  const k = byokReviewCacheKey(parts);
  const next = readLocalByokEntries().filter((e) => e.key !== k);
  writeLocalByokEntries(next);
}

export function clearAllLocalByokReviews(): void {
  safeRemove('local', REVIEWS_STORAGE_KEY);
}
