import { ACCOUNT_STORAGE_KEY, PROFILE_CHANGED_EVENT, REVIEWED_STORAGE_KEY, SEEN_STORAGE_KEY } from '../../../../src/coach/accountInput';
import {
  FOCUS_ARCHIVE_CHANGED_EVENT,
  FOCUS_ARCHIVE_STORAGE_KEY,
  FOCUS_BY_ACCOUNT_STORAGE_KEY,
  FOCUS_CHANGED_EVENT,
  FOCUS_CHECKS_CHANGED_EVENT,
  FOCUS_CHECKS_STORAGE_KEY,
  FOCUS_STORAGE_KEY,
} from '../../../../src/coach/goalStore';

export interface DshRemoteRequest {
  method?: string;
  url: string;
  body?: string | null;
}

export interface DshRemoteResponse {
  status: number;
  body: unknown;
  retryAfterSec?: number;
}

export interface DshUserProfile {
  accountId: string | null;
  reviewed: string[];
  seenUntil: number | null;
  goal: Record<string, unknown> | null;
  goalChecks: Record<string, unknown>[];
  focusCard?: Record<string, unknown> | null;
  focusByAccount?: Record<string, Record<string, unknown>>;
  focusArchive?: Record<string, unknown>[];
  focusChecks?: Record<string, unknown>[];
}

export interface DshImportLocalDemRequest {
  matchId: string;
  demPath?: string;
  fileName?: string;
}

export interface DshImportLocalDemResult {
  ok: boolean;
  reason?: string;
  bytes?: number;
  demo_bytes?: number;
  format?: string;
  ms?: number;
  source?: string;
}

export interface Dota2AiClientRemote {
  request(
    req: DshRemoteRequest,
    signal?: AbortSignal,
  ): Promise<{ ok: true; value: DshRemoteResponse } | { ok: false; error: Error }>;
  stream(
    req: DshRemoteRequest,
    signal?: AbortSignal,
  ): AsyncIterable<Record<string, unknown>>;
  getProfile(): Promise<{ ok: true; value: DshUserProfile } | { ok: false; error: Error }>;
  saveProfile(
    patch: Partial<DshUserProfile>,
  ): Promise<{ ok: true; value: DshUserProfile } | { ok: false; error: Error }>;
  importLocalDem?(
    req: DshImportLocalDemRequest,
    signal?: AbortSignal,
  ): Promise<{ ok: true; value: DshImportLocalDemResult } | { ok: false; error: Error }>;
}

const STREAM_ROUTE = /^\/api\/(?:agent\/[^/]+\/chat|patch\/chat)(?:\?|$)/;

/**
 * Convert `runtimeFetch(url, init)` calls from `src/agent/api.ts`, `src/coach/api.ts`,
 * and `src/patch/api.ts` into DSH Typert Remote invocations (`dsh web` WS & Electron IPC).
 */
export function createDshApiFetch(remote: Dota2AiClientRemote): (input: string, init?: RequestInit) => Promise<Response> {
  return async (input: string, init?: RequestInit): Promise<Response> => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = typeof init?.body === 'string' ? init.body : init?.body != null ? String(init.body) : null;
    const signal = init?.signal ?? undefined;

    if (method === 'POST' && STREAM_ROUTE.test(input)) {
      const encoder = new TextEncoder();
      const abort = new AbortController();
      if (signal) {
        if (signal.aborted) abort.abort(signal.reason);
        else signal.addEventListener('abort', () => abort.abort(signal.reason), { once: true });
      }
      const iterator = (signal ? remote.stream({ method, url: input, body }, abort.signal) : remote.stream({ method, url: input, body }))[Symbol.asyncIterator]();
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await iterator.next();
            if (next.done) {
              controller.close();
              return;
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(next.value)}\n\n`));
          } catch (err) {
            if (abort.signal.aborted) {
              controller.error(err);
              return;
            }
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: 'failed' })}\n\ndata: ${JSON.stringify({ done: true })}\n\n`));
            controller.close();
          }
        },
        async cancel() {
          abort.abort();
          await iterator.return?.().catch(() => {});
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
      });
    }

    const reqPayload: DshRemoteRequest = { method, url: input, ...(body !== null ? { body } : {}) };
    const result = signal ? await remote.request(reqPayload, signal) : await remote.request(reqPayload);
    if (!result.ok) {
      return new Response(JSON.stringify({ code: 'upstream', error: result.error.message }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (result.value.retryAfterSec != null) {
      headers.set('Retry-After', String(result.value.retryAfterSec));
    }
    return new Response(JSON.stringify(result.value.body ?? {}), {
      status: result.value.status,
      headers,
    });
  };
}

/**
 * Hydrate browser `localStorage` from `$DSH_HOME/dota2ai/profile.json` and mirror
 * subsequent changes back so Steam account, reviewed matches, and focus cards
 * survive `dsh web` random port changes.
 */
export async function mountProfileSync(remote: Dota2AiClientRemote): Promise<() => void> {
  let hydratedProfile = false;
  let hydratedFocus = false;
  let hydratedFocusArchive = false;
  let hydratedFocusChecks = false;
  let trackFocus = false;
  try {
    const res = await remote.getProfile();
    if (res.ok && typeof window !== 'undefined' && window.localStorage) {
      const s = window.localStorage;
      const p = res.value;
      const syncKey = (key: string, nextVal: string | null): boolean => {
        const prevVal = s.getItem(key);
        if (prevVal === nextVal) return false;
        if (nextVal === null) s.removeItem(key);
        else s.setItem(key, nextVal);
        return true;
      };

      const nextAccount = p.accountId && String(p.accountId).trim() ? String(p.accountId).trim() : null;
      const nextReviewed = Array.isArray(p.reviewed) && p.reviewed.length > 0 ? JSON.stringify(p.reviewed) : null;
      const nextSeen = typeof p.seenUntil === 'number' && p.seenUntil > 0 ? String(p.seenUntil) : null;

      if (syncKey(ACCOUNT_STORAGE_KEY, nextAccount)) hydratedProfile = true;
      if (syncKey(REVIEWED_STORAGE_KEY, nextReviewed)) hydratedProfile = true;
      if (syncKey(SEEN_STORAGE_KEY, nextSeen)) hydratedProfile = true;
      if (p.focusCard !== undefined) {
        trackFocus = true;
        const nextFocus = p.focusCard ? JSON.stringify(p.focusCard) : null;
        if (syncKey(FOCUS_STORAGE_KEY, nextFocus)) hydratedFocus = true;
      }
      if (p.focusByAccount !== undefined) {
        trackFocus = true;
        const nextByAcc = p.focusByAccount && typeof p.focusByAccount === 'object' && Object.keys(p.focusByAccount).length > 0
          ? JSON.stringify(p.focusByAccount)
          : null;
        if (syncKey(FOCUS_BY_ACCOUNT_STORAGE_KEY, nextByAcc)) hydratedFocus = true;
      }
      if (p.focusArchive !== undefined) {
        trackFocus = true;
        const nextFocusArchive = Array.isArray(p.focusArchive) && p.focusArchive.length > 0 ? JSON.stringify(p.focusArchive) : null;
        if (syncKey(FOCUS_ARCHIVE_STORAGE_KEY, nextFocusArchive)) hydratedFocusArchive = true;
      }
      if (p.focusChecks !== undefined) {
        trackFocus = true;
        const nextFocusChecks = Array.isArray(p.focusChecks) && p.focusChecks.length > 0 ? JSON.stringify(p.focusChecks) : null;
        if (syncKey(FOCUS_CHECKS_STORAGE_KEY, nextFocusChecks)) hydratedFocusChecks = true;
      }
    }
  } catch {
    // Non-fatal: page still works with in-browser storage.
  }

  if (typeof window === 'undefined') return () => {};

  // Notify any already-mounted UI components (`CoachHome`, `Shell`, `useActiveFocus`, `useFocusArchive`) BEFORE
  // attaching outbound listeners so hydration updates live state without echoing `saveProfile`.
  if (typeof window.dispatchEvent === 'function') {
    if (hydratedProfile) window.dispatchEvent(new Event(PROFILE_CHANGED_EVENT));
    if (hydratedFocus) window.dispatchEvent(new Event(FOCUS_CHANGED_EVENT));
    if (hydratedFocusArchive) window.dispatchEvent(new Event(FOCUS_ARCHIVE_CHANGED_EVENT));
    if (hydratedFocusChecks) window.dispatchEvent(new Event(FOCUS_CHECKS_CHANGED_EVENT));
  }

  const buildSnapshot = (): Partial<DshUserProfile> | null => {
    try {
      const s = window.localStorage;
      const accountId = s.getItem(ACCOUNT_STORAGE_KEY) || null;
      const reviewed = JSON.parse(s.getItem(REVIEWED_STORAGE_KEY) || '[]');
      const seenRaw = Number(s.getItem(SEEN_STORAGE_KEY));
      const seenUntil = Number.isFinite(seenRaw) && seenRaw > 0 ? seenRaw : null;
      const focusRaw = s.getItem(FOCUS_STORAGE_KEY);
      const focusCard = focusRaw ? JSON.parse(focusRaw) : null;
      const focusByAccRaw = s.getItem(FOCUS_BY_ACCOUNT_STORAGE_KEY);
      const focusByAccountParsed = focusByAccRaw ? JSON.parse(focusByAccRaw) : {};
      const focusByAccount = focusByAccountParsed && typeof focusByAccountParsed === 'object' && !Array.isArray(focusByAccountParsed)
        ? focusByAccountParsed
        : {};
      const focusArchiveRaw = s.getItem(FOCUS_ARCHIVE_STORAGE_KEY);
      const focusArchive = focusArchiveRaw ? JSON.parse(focusArchiveRaw) : [];
      const focusChecksRaw = s.getItem(FOCUS_CHECKS_STORAGE_KEY);
      const focusChecks = focusChecksRaw ? JSON.parse(focusChecksRaw) : [];
      const includeFocus = trackFocus
        || focusCard != null
        || Object.keys(focusByAccount).length > 0
        || (Array.isArray(focusArchive) && focusArchive.length > 0)
        || (Array.isArray(focusChecks) && focusChecks.length > 0);
      return {
        accountId,
        reviewed: Array.isArray(reviewed) ? reviewed : [],
        seenUntil,
        ...(includeFocus
          ? {
            focusCard,
            focusByAccount,
            focusArchive: Array.isArray(focusArchive) ? focusArchive : [],
            focusChecks: Array.isArray(focusChecks) ? focusChecks : [],
          }
          : {}),
      };
    } catch {
      // Ignore storage serialization errors.
      return null;
    }
  };

  // Serialize outbound `saveProfile()` calls and deduplicate identical consecutive snapshots so
  // multi-event mutations (e.g. `setFocus` updating both archive & active slot) send one ordered
  // RPC and an older in-flight snapshot can never overwrite a newer one.
  let saving: Promise<void> | null = null;
  let pendingSave = false;
  let lastSentJson: string | null = null;

  const flushSnapshot = () => {
    if (saving) {
      pendingSave = true;
      return;
    }
    const snapshot = buildSnapshot();
    if (!snapshot) return;
    const json = JSON.stringify(snapshot);
    if (json === lastSentJson) return;
    lastSentJson = json;
    saving = Promise.resolve(remote.saveProfile(snapshot))
      .then((res) => {
        if (res && typeof res === 'object' && 'ok' in res && !res.ok && lastSentJson === json) {
          lastSentJson = null;
        }
      })
      .catch(() => {
        if (lastSentJson === json) lastSentJson = null;
      })
      .finally(() => {
        saving = null;
        if (pendingSave) {
          pendingSave = false;
          flushSnapshot();
        }
      });
  };

  const pushSnapshot = (ev?: Event) => {
    if (ev && (ev.type === FOCUS_CHANGED_EVENT || ev.type === FOCUS_ARCHIVE_CHANGED_EVENT || ev.type === FOCUS_CHECKS_CHANGED_EVENT)) {
      trackFocus = true;
    }
    flushSnapshot();
  };

  const events = [
    PROFILE_CHANGED_EVENT,
    FOCUS_CHANGED_EVENT,
    FOCUS_ARCHIVE_CHANGED_EVENT,
    FOCUS_CHECKS_CHANGED_EVENT,
  ];
  for (const ev of events) window.addEventListener(ev, pushSnapshot);
  return () => {
    for (const ev of events) window.removeEventListener(ev, pushSnapshot);
  };
}
