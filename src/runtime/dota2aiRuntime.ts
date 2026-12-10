import { useSyncExternalStore } from 'react';
import { INTERNAL_HEADER, resolveInternal } from '../utils/analyticsClient';

export type Dota2AiSurface = 'web' | 'dsh';

export interface DiscussInHostPayload {
  matchId: string;
  hero: string;
  lang: 'en' | 'zh' | 'ru' | 'es';
  text: string;
}

export interface LocalDemImportRequest {
  matchId: string;
  demPath?: string;
  fileName?: string;
}

export interface LocalDemImportResult {
  ok: boolean;
  reason?: string;
  bytes?: number;
  demo_bytes?: number;
  format?: string;
  ms?: number;
  source?: string;
}

export interface Dota2AiRuntimeConfig {
  surface: Dota2AiSurface;
  /** Public site origin used for external share links when hosted inside DSH (`127.0.0.1` / `file://`). */
  publicOrigin?: string;
  /** Host transport replacing browser `fetch` for `/api/*` requests (e.g. DSH Typert RPC). */
  apiFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /** Open or append a prompt in a DSH conversation session from a match review. */
  onDiscussInHost?: (payload: DiscussInHostPayload) => void | Promise<void>;
  /** Import & locally parse a `.dem`/`.dem.bz2`/`.dem.zst` file via DSH Typert RPC (no cloud upload). */
  importLocalDem?: (req: LocalDemImportRequest, signal?: AbortSignal) => Promise<LocalDemImportResult>;
}

const DEFAULT_RUNTIME: Dota2AiRuntimeConfig = Object.freeze({ surface: 'web' });

let current: Dota2AiRuntimeConfig = DEFAULT_RUNTIME;
const listeners = new Set<() => void>();
let webExtraHeadersProvider: (() => Record<string, string>) | null = null;

/** Register a synchronous header provider (e.g. `internalHeaders`) applied to web `/api/*` calls. */
export function registerWebRequestHeaders(provider: (() => Record<string, string>) | null): void {
  webExtraHeadersProvider = provider;
}

function resolveWebInternalHeaders(): Record<string, string> {
  if (webExtraHeadersProvider) return webExtraHeadersProvider();
  if (typeof window === 'undefined') return {};
  let storage: Storage | null = null;
  try { storage = window.localStorage; } catch { storage = null; }
  return resolveInternal(storage, window.location?.search ?? '') ? { [INTERNAL_HEADER]: '1' } : {};
}

function mergeRequestHeaders(init: RequestInit | undefined, extra: Record<string, string>): RequestInit | undefined {
  const entries = Object.entries(extra);
  if (entries.length === 0) return init;
  const raw = init?.headers;
  if (!raw) {
    return { ...(init ?? {}), headers: { ...extra } };
  }
  if (raw instanceof Headers) {
    const merged = new Headers(raw);
    for (const [k, v] of entries) {
      if (!merged.has(k)) merged.set(k, v);
    }
    return { ...init, headers: merged };
  }
  if (Array.isArray(raw)) {
    const lowerKeys = new Set(raw.map(([k]) => k.toLowerCase()));
    const next = [...raw];
    for (const [k, v] of entries) {
      if (!lowerKeys.has(k.toLowerCase())) next.push([k, v]);
    }
    return { ...init, headers: next };
  }
  const obj = raw as Record<string, string>;
  const lowerKeys = new Set(Object.keys(obj).map((k) => k.toLowerCase()));
  let changed = false;
  const merged: Record<string, string> = { ...obj };
  for (const [k, v] of entries) {
    if (!lowerKeys.has(k.toLowerCase())) {
      merged[k] = v;
      changed = true;
    }
  }
  return changed ? { ...init, headers: merged } : init;
}

export function configureDota2AiRuntime(next: Partial<Dota2AiRuntimeConfig> | null): () => void {
  current = next ? Object.freeze({ ...DEFAULT_RUNTIME, ...next }) : DEFAULT_RUNTIME;
  for (const listener of listeners) listener();
  return () => {
    current = DEFAULT_RUNTIME;
    for (const listener of listeners) listener();
  };
}

export function getDota2AiRuntime(): Dota2AiRuntimeConfig {
  return current;
}

export function useDota2AiRuntime(): Dota2AiRuntimeConfig {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => DEFAULT_RUNTIME,
  );
}

/** Perform an `/api/*` request through the configured host transport, or browser `fetch` on the web. */
export function runtimeFetch(input: string, init?: RequestInit): Promise<Response> {
  if (current.apiFetch) {
    return init === undefined ? current.apiFetch(input) : current.apiFetch(input, init);
  }
  const nextInit = current.surface === 'web' && input.startsWith('/api/')
    ? mergeRequestHeaders(init, resolveWebInternalHeaders())
    : init;
  return nextInit === undefined ? globalThis.fetch(input) : globalThis.fetch(input, nextInit);
}

/** Clean origin for external share links — never `127.0.0.1` or `file://` with a DSH token. */
export function shareOrigin(): string {
  if (current.publicOrigin) return current.publicOrigin.replace(/\/+$/, '');
  if (current.surface === 'dsh') return 'https://dota2.ai';
  return typeof window !== 'undefined' && window.location?.origin ? window.location.origin : 'https://dota2.ai';
}
