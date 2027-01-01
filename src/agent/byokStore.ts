/**
 * Browser-local storage for stateless Web BYOK (ADR-003 & ADR-008).
 *
 * Privacy & security guarantees:
 * - Supports DeepSeek plus the server-allowlisted OpenAI-compatible providers in
 *   `lib/agent/byokProviders.js` (never caller-supplied arbitrary base URLs).
 * - API keys live strictly in browser storage (`sessionStorage` by default; `localStorage`
 *   only when the user explicitly opts in) and are never sent to any LLM prompt or persisted on
 *   the server.
 * - Reviews generated via BYOK are cached strictly in browser `localStorage` (bounded LRU,
 *   never written to the public server cache).
 */
import { useCallback, useEffect, useState } from 'react';
import {
  BYOK_API_KEY_HEADER,
  BYOK_MODEL_HEADER,
  BYOK_PROVIDER_HEADER,
  BYOK_PROVIDERS,
  DEFAULT_BYOK_PROVIDER,
  getByokProvider,
  isValidByokKey,
  isValidByokModel,
} from '../../lib/agent/byokProviders.js';
import { DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/review/schema.js';
import { getDota2AiRuntime } from '../runtime/dota2aiRuntime';
import type { ReviewState } from './api';

export const BYOK_HEADER = 'X-DeepSeek-Api-Key';
export const BYOK_KEY_HEADER = 'X-Byok-Api-Key';
export const BYOK_PROVIDER_REQ_HEADER = 'X-Byok-Provider';
export const BYOK_MODEL_REQ_HEADER = 'X-Byok-Model';

export type ByokProviderId = (typeof BYOK_PROVIDERS)[number]['id'];

export interface ByokConfig {
  provider: ByokProviderId;
  model: string | null;
  key: string;
}

const BYOK_STORAGE_SLOT = 'dota2ai.byok.deepseek.key.v1';
const BYOK_CONFIG_SLOT = 'dota2ai.byok.config.v1';
const REVIEWS_STORAGE_KEY = 'dota2ai.byok.reviews.v1';
const MAX_LOCAL_BYOK_REVIEWS = 20;

type Listener = () => void;
const listeners = new Set<Listener>();

function emit(): void {
  for (const fn of listeners) {
    try { fn(); } catch { /* ignore subscriber errors */ }
  }
}

export { BYOK_PROVIDERS, DEFAULT_BYOK_PROVIDER, getByokProvider, isValidByokKey, isValidByokModel };

export function isValidDeepSeekKey(raw: string): boolean {
  return isValidByokKey('deepseek', raw);
}

/** Mask an API key for UI display only (e.g. `sk-••••abcd`). Never display the full key. */
export function maskByokKey(key: string): string {
  const s = key.trim();
  if (s.length <= 8) return '••••';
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

function parseStoredConfig(raw: string | null): ByokConfig | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const spec = getByokProvider(parsed.provider);
    if (!spec) return null;
    const key = typeof parsed.key === 'string' ? parsed.key.trim() : '';
    if (!isValidByokKey(spec.id, key)) return null;
    const rawModel = typeof parsed.model === 'string' ? parsed.model.trim() : '';
    const model = rawModel && isValidByokModel(rawModel) ? rawModel : null;
    return { provider: spec.id as ByokProviderId, model, key };
  } catch {
    return null;
  }
}

/** Read the full locally saved BYOK config (`sessionStorage` first, then `localStorage`, with legacy DeepSeek fallback). */
export function getByokConfig(): ByokConfig | null {
  const sessionCfg = parseStoredConfig(safeGet('session', BYOK_CONFIG_SLOT));
  if (sessionCfg) return sessionCfg;
  const sessionLegacy = safeGet('session', BYOK_STORAGE_SLOT);
  if (sessionLegacy && isValidDeepSeekKey(sessionLegacy)) {
    return { provider: 'deepseek', model: null, key: sessionLegacy.trim() };
  }
  const localCfg = parseStoredConfig(safeGet('local', BYOK_CONFIG_SLOT));
  if (localCfg) return localCfg;
  const localLegacy = safeGet('local', BYOK_STORAGE_SLOT);
  if (localLegacy && isValidDeepSeekKey(localLegacy)) {
    return { provider: 'deepseek', model: null, key: localLegacy.trim() };
  }
  return null;
}

/** Read the user's locally saved API key (`sessionStorage` first, then `localStorage`). */
export function getByokKey(): string | null {
  return getByokConfig()?.key ?? null;
}

/** A pending action may use the same provider, model and account that the
 * player selected when they clicked. Only the predicate travels with it.
 * Re-read storage at dispatch, including edits made from another tab. */
export function captureModelChoice() {
  const saved = () => getDota2AiRuntime().surface==='dsh' ? null : getByokConfig();
  const choice = saved();
  return {
    own: Boolean(choice),
    current() {
      const now = saved();
      return choice?.provider===now?.provider && choice?.model===now?.model && choice?.key===now?.key;
    },
  };
}
export type ModelChoice = ReturnType<typeof captureModelChoice>;

/** Whether the user opted in to persist the key in `localStorage` across browser sessions. */
export function getByokPersist(): boolean {
  if (parseStoredConfig(safeGet('local', BYOK_CONFIG_SLOT))) return true;
  const localVal = safeGet('local', BYOK_STORAGE_SLOT);
  return Boolean(localVal && isValidDeepSeekKey(localVal));
}

/** Save a validated multi-provider BYOK configuration locally in the browser (`persist=false` → `sessionStorage`). */
export function setByokConfig(
  cfg: { provider: string; model?: string | null; key: string },
  persist = false,
): boolean {
  if (typeof window === 'undefined') return false;
  const spec = getByokProvider(cfg.provider);
  if (!spec) return false;
  const trimmedKey = typeof cfg.key === 'string' ? cfg.key.trim() : '';
  if (!isValidByokKey(spec.id, trimmedKey)) return false;
  const rawModel = typeof cfg.model === 'string' ? cfg.model.trim() : '';
  if (rawModel && !isValidByokModel(rawModel)) return false;
  const normalizedModel = rawModel && rawModel !== spec.defaultModel ? rawModel : null;
  const target: 'local' | 'session' = persist ? 'local' : 'session';
  const other: 'local' | 'session' = persist ? 'session' : 'local';

  // Keep legacy DeepSeek slot in sync when using default DeepSeek so existing callers stay compatible.
  if (spec.id === 'deepseek' && !normalizedModel) {
    safeSet(target, BYOK_STORAGE_SLOT, trimmedKey);
    safeRemove(other, BYOK_STORAGE_SLOT);
    safeRemove('session', BYOK_CONFIG_SLOT);
    safeRemove('local', BYOK_CONFIG_SLOT);
  } else {
    safeSet(target, BYOK_CONFIG_SLOT, JSON.stringify({ provider: spec.id, model: normalizedModel, key: trimmedKey }));
    safeRemove(other, BYOK_CONFIG_SLOT);
    safeRemove('session', BYOK_STORAGE_SLOT);
    safeRemove('local', BYOK_STORAGE_SLOT);
  }
  emit();
  return true;
}

/** Save a validated DeepSeek API key locally in the browser (`persist=false` → `sessionStorage`). */
export function setByokKey(raw: string, persist = false): boolean {
  return setByokConfig({ provider: 'deepseek', model: null, key: raw }, persist);
}

/** Immediately remove all BYOK credentials from both `sessionStorage` and `localStorage`. */
export function clearByokKey(): void {
  if (typeof window === 'undefined') return;
  safeRemove('session', BYOK_STORAGE_SLOT);
  safeRemove('local', BYOK_STORAGE_SLOT);
  safeRemove('session', BYOK_CONFIG_SLOT);
  safeRemove('local', BYOK_CONFIG_SLOT);
  emit();
}

/** Return the BYOK request headers when a valid local key is configured on web, else `{}`. */
export function byokHeaders(): Record<string, string> {
  if (getDota2AiRuntime().surface === 'dsh') return {};
  const cfg = getByokConfig();
  if (!cfg) return {};
  if (cfg.provider === 'deepseek' && !cfg.model) {
    return { [BYOK_HEADER]: cfg.key };
  }
  return {
    [BYOK_KEY_HEADER]: cfg.key,
    [BYOK_PROVIDER_REQ_HEADER]: cfg.provider,
    ...(cfg.model ? { [BYOK_MODEL_REQ_HEADER]: cfg.model } : {}),
  };
}

export function subscribeByokKey(fn: Listener): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** Reactive React hook for browser-local BYOK configuration (supports DeepSeek + allowlisted OpenAI-compatible providers). */
export function useByokKey() {
  const [config, setConfigState] = useState<ByokConfig | null>(() => getByokConfig());
  const [persist, setPersistState] = useState<boolean>(() => getByokPersist());

  useEffect(() => {
    const sync = () => {
      setConfigState(getByokConfig());
      setPersistState(getByokPersist());
    };
    const unsub = subscribeByokKey(sync);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === BYOK_STORAGE_SLOT || e.key === BYOK_CONFIG_SLOT) sync();
    };
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
    return () => {
      unsub();
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
    };
  }, []);

  const save = useCallback((raw: string, remember: boolean) => setByokKey(raw, remember), []);
  const saveConfig = useCallback(
    (next: { provider: string; model?: string | null; key: string }, remember: boolean) => setByokConfig(next, remember),
    [],
  );
  const clear = useCallback(() => { clearByokKey(); }, []);

  const key = config?.key ?? null;
  const provider: ByokProviderId = config?.provider ?? DEFAULT_BYOK_PROVIDER;
  const providerSpec = getByokProvider(provider) ?? BYOK_PROVIDERS[0];
  const model = config?.model ?? providerSpec.defaultModel;

  return {
    key,
    config,
    provider,
    providerSpec,
    model,
    masked: key ? maskByokKey(key) : null,
    persist,
    save,
    saveConfig,
    clear,
  };
}

// Re-export lowercase header constants for test parity
export { BYOK_API_KEY_HEADER, BYOK_PROVIDER_HEADER, BYOK_MODEL_HEADER };

// ---------------------------------------------------------------------------
// Browser-local BYOK review cache (never uploaded to server public cache)
// ---------------------------------------------------------------------------

export interface ByokReviewKeyParts {
  matchId: string;
  hero: string;
  lang: string;
  sourceMode?: string | null;
  promptVersion?: number | null;
  provider?: string | null;
  model?: string | null;
}

type ReadyReviewState = Extract<ReviewState, { status: 'ready' }>;

interface StoredByokReviewEntry {
  key: string;
  savedAt: number;
  payload: ReadyReviewState;
}

export function byokReviewCacheKey(p: ByokReviewKeyParts): string {
  const cfg = getByokConfig();
  const provider = p.provider ?? cfg?.provider ?? DEFAULT_BYOK_PROVIDER;
  const model = p.model ?? cfg?.model ?? null;
  const parts = [
    String(p.matchId),
    String(p.hero).trim().toLowerCase(),
    String(p.lang),
    p.sourceMode ?? 'trace',
    `v${p.promptVersion ?? DEEP_REVIEW_PROMPT_VERSION}`,
  ];
  if (provider && provider !== DEFAULT_BYOK_PROVIDER) {
    parts.push(`p:${provider}`);
  }
  if (model) {
    parts.push(`m:${model}`);
  }
  return parts.join('|');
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
