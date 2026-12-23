import { ACCOUNT_STORAGE_KEY, PROFILE_CHANGED_EVENT, REVIEWED_STORAGE_KEY, SEEN_STORAGE_KEY } from '../../../../src/coach/accountInput';
import { USER_STATE_CHANGED_EVENT, USER_STATE_STORAGE_KEY } from '../../../../src/user/userStore';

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
  /** Unified `dota2ai.user.v1` snapshot shared between Web browser storage and DSH disk. */
  userState?: Record<string, unknown> | null;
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

const STREAM_ROUTE = /^\/api\/(?:agent\/[^/]+\/(?:chat|team-audit\/stream)|agent\/players\/[^/]+\/coach|(?:patch|pve)\/chat|pve\/guide)(?:\?|$)/;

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
 * Hydrate browser `localStorage` (`dota2ai.user.v1` + legacy account/reviewed keys) from
 * `$DSH_HOME/dota2ai/profile.json` and mirror subsequent changes back so Steam accounts,
 * reviewed matches, and seen timestamps survive `dsh web` random port changes.
 */
export async function mountProfileSync(remote: Dota2AiClientRemote): Promise<() => void> {
  let hydratedProfile = false;
  let hydratedUserState = false;
  let migrateUserStateToHost = false;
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

      const existingBrowserUserStateRaw = s.getItem(USER_STATE_STORAGE_KEY);
      let existingBrowserUserState: Record<string, unknown> | null = null;
      if (existingBrowserUserStateRaw) {
        try {
          const parsed = JSON.parse(existingBrowserUserStateRaw);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            existingBrowserUserState = parsed as Record<string, unknown>;
          }
        } catch {
          existingBrowserUserState = null;
        }
      }

      const statePrimary = p.userState && typeof p.userState === 'object' && !Array.isArray(p.userState) && typeof (p.userState as any).primaryAccountId === 'string' && (p.userState as any).primaryAccountId.trim()
        ? String((p.userState as any).primaryAccountId).trim()
        : null;
      const nextAccount = p.accountId && String(p.accountId).trim() ? String(p.accountId).trim() : statePrimary;
      const nextReviewed = Array.isArray(p.reviewed) && p.reviewed.length > 0 ? JSON.stringify(p.reviewed) : null;
      const nextSeen = typeof p.seenUntil === 'number' && p.seenUntil > 0 ? String(p.seenUntil) : null;
      const hasDiskLegacyFields = Boolean(nextAccount || nextReviewed || nextSeen);
      const isDiskUnmigrated = p.userState === undefined || (p.userState === null && hasDiskLegacyFields);

      if (p.userState && typeof p.userState === 'object' && !Array.isArray(p.userState)) {
        if (syncKey(ACCOUNT_STORAGE_KEY, nextAccount)) hydratedProfile = true;
        if (syncKey(REVIEWED_STORAGE_KEY, nextReviewed)) hydratedProfile = true;
        if (syncKey(SEEN_STORAGE_KEY, nextSeen)) hydratedProfile = true;
        if (syncKey(USER_STATE_STORAGE_KEY, JSON.stringify(p.userState))) hydratedUserState = true;
      } else if (isDiskUnmigrated && existingBrowserUserState) {
        // Legacy disk `profile.json` without `userState` (or unmigrated empty disk): preserve
        // browser `dota2ai.user.v1` (linked alt accounts, labels, per-account seen timestamps,
        // reviewed metadata) and upload it to disk instead of treating missing `userState` as reset.
        if (hasDiskLegacyFields) {
          if (nextAccount && syncKey(ACCOUNT_STORAGE_KEY, nextAccount)) hydratedProfile = true;
          if (nextReviewed && syncKey(REVIEWED_STORAGE_KEY, nextReviewed)) hydratedProfile = true;
          if (nextSeen && syncKey(SEEN_STORAGE_KEY, nextSeen)) hydratedProfile = true;
        }
        migrateUserStateToHost = true;
      } else {
        if (syncKey(ACCOUNT_STORAGE_KEY, nextAccount)) hydratedProfile = true;
        if (syncKey(REVIEWED_STORAGE_KEY, nextReviewed)) hydratedProfile = true;
        if (syncKey(SEEN_STORAGE_KEY, nextSeen)) hydratedProfile = true;
        if (p.userState === null && !hasDiskLegacyFields) {
          if (syncKey(USER_STATE_STORAGE_KEY, null)) hydratedUserState = true;
        }
      }
    }
  } catch {
    // Non-fatal: page still works with in-browser storage.
  }

  if (typeof window === 'undefined') return () => {};

  // Notify already-mounted UI components BEFORE attaching outbound listeners so hydration updates live state
  // without echoing `saveProfile`.
  if (typeof window.dispatchEvent === 'function') {
    if (hydratedProfile) window.dispatchEvent(new Event(PROFILE_CHANGED_EVENT));
    if (hydratedUserState || hydratedProfile) window.dispatchEvent(new Event(USER_STATE_CHANGED_EVENT));
  }

  const buildSnapshot = (): Partial<DshUserProfile> | null => {
    try {
      const s = window.localStorage;
      const accountId = s.getItem(ACCOUNT_STORAGE_KEY) || null;
      const reviewed = JSON.parse(s.getItem(REVIEWED_STORAGE_KEY) || '[]');
      const seenRaw = Number(s.getItem(SEEN_STORAGE_KEY));
      const seenUntil = Number.isFinite(seenRaw) && seenRaw > 0 ? seenRaw : null;
      const userStateRaw = s.getItem(USER_STATE_STORAGE_KEY);
      const parsedUserState = userStateRaw ? JSON.parse(userStateRaw) : null;
      const userState = parsedUserState && typeof parsedUserState === 'object' && !Array.isArray(parsedUserState)
        ? parsedUserState
        : null;
      return {
        accountId,
        reviewed: Array.isArray(reviewed) ? reviewed : [],
        seenUntil,
        userState,
      };
    } catch {
      // Ignore storage serialization errors.
      return null;
    }
  };

  // Serialize outbound `saveProfile()` calls and deduplicate identical consecutive snapshots so
  // an older in-flight snapshot can never overwrite a newer one.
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

  const pushSnapshot = () => {
    flushSnapshot();
  };

  const events = [
    PROFILE_CHANGED_EVENT,
    USER_STATE_CHANGED_EVENT,
  ];
  for (const ev of events) window.addEventListener(ev, pushSnapshot);
  if (migrateUserStateToHost) {
    flushSnapshot();
  }
  return () => {
    for (const ev of events) window.removeEventListener(ev, pushSnapshot);
  };
}
