import type { CoachReport, RecentMatches } from './types';
import { runtimeFetch } from '../runtime/dota2aiRuntime';

export class CoachApiError extends Error {
  constructor(public code: string, message: string, public status: number, public retryAfterSec?: number) {
    super(message);
  }
}

/** Factual 10-player scoreboard for a match (`GET /api/agent/:matchId/scoreboard`). */
export async function fetchScoreboard(
  matchId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<CoachReport> {
  const res = await runtimeFetch(`/api/agent/${encodeURIComponent(matchId)}/scoreboard`, { signal: opts.signal });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new CoachApiError(body.code ?? 'upstream', body.error ?? `HTTP ${res.status}`, res.status, body.retryAfterSec);
  }
  return body as CoachReport;
}

/** A player's recent games (Steam friend code -> match picker). */
export async function fetchRecentMatches(accountId: string, signal?: AbortSignal): Promise<RecentMatches> {
  const res = await runtimeFetch(`/api/agent/players/${encodeURIComponent(accountId)}/recent`, { signal });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new CoachApiError(body.code ?? 'upstream', body.error ?? `HTTP ${res.status}`, res.status, body.retryAfterSec);
  return body as RecentMatches;
}

/**
 * The home page's patch news (live from Valve); the raw body, read by readPatchNews. Null when unavailable.
 * `fresh` skips the browser cache: a retry while highlights are being chosen must reach the server.
 */
export async function fetchPatchNews(signal?: AbortSignal, fresh = false): Promise<{ body: unknown; picking: boolean } | null> {
  try {
    const res = await runtimeFetch('/api/patch/news', fresh ? { signal, cache: 'no-store' } : { signal });
    if (!res.ok) return null;
    const body = await res.json();
    return { body, picking: Boolean(body?.picking) };
  } catch {
    return null;
  }
}
