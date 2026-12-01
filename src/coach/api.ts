import type { CoachReport, RecentMatches } from './types';
import type { PlayerProfile } from '../user/types';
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

export interface TrendMetric { value: number; sample_games: number; sample_fights?: number; total?: number }
export interface KeyItemTrend { held_games: number; sample_games: number; hold_rate: number; median_first_held_min: number | null }
export interface TrendPatchSummary { patch: string; games: number; exact: boolean }
export interface TrendPositionSummary { pos: number; games: number }
export interface TrendRoleCounts { core: number; support: number; unknown: number }
export interface TrendExcludedGames { total: number; turbo: number; non_standard_mode: number }
export type TrendTrajectoryDirection = 'up' | 'down' | 'flat' | 'insufficient_sample';
export type TrendTrajectoryKey =
  | 'lh_10m'
  | 'deaths_before_10'
  | 'idle_10_to_20_s'
  | 'fight_participation_rate'
  | 'obs_median_lifespan_s'
  | 'late_deaths_no_buyback_rate';
export interface TrendTrajectoryEntry {
  direction: TrendTrajectoryDirection;
  earlier_avg: number | null;
  recent_avg: number | null;
  delta: number | null;
  sample_games: number;
}
export interface PlayerTrendsMetrics {
  games_parsed: number;
  enough_sample: boolean;
  match_ids?: number[];
  heroes_played: { hero: string; games: number }[];
  positions_played?: TrendPositionSummary[];
  patches?: TrendPatchSummary[];
  laning: {
    avg_last_hits_at_10: TrendMetric | null;
    avg_deaths_before_10: TrendMetric | null;
  };
  farm_tempo: {
    avg_idle_10_to_20_s: TrendMetric | null;
    avg_idle_after_10_s: TrendMetric | null;
    avg_lane_gold_share_after_10: TrendMetric | null;
  };
  fights_and_objectives: {
    fight_participation_rate: TrendMetric | null;
    post_won_fight_objective_rate: TrendMetric | null;
  };
  wards: {
    median_observer_lifespan_s: number;
    short_lived_under_90s_share: number;
    sample_observers: number;
    sample_games: number;
  } | null;
  key_items: Record<string, KeyItemTrend | null>;
  buyback_discipline: {
    late_deaths_without_buyback_per_late_game: TrendMetric | null;
    diebacks_within_60s_total: TrendMetric | null;
  };
  trajectory?: Partial<Record<TrendTrajectoryKey, TrendTrajectoryEntry>>;
  gaps?: { topic: string; reason: string }[];
}
export type PlayerTrendsBucket = PlayerTrendsMetrics;
export interface PlayerTrendsRoleBucket extends PlayerTrendsMetrics {
  role_group: 'core' | 'support';
}
export interface PlayerTrends extends PlayerTrendsMetrics {
  schema: string;
  account_id?: number;
  games_considered: number;
  match_ids: number[];
  role_counts?: TrendRoleCounts;
  by_role?: {
    core: PlayerTrendsBucket | null;
    support: PlayerTrendsBucket | null;
  };
  by_role_group?: {
    core: PlayerTrendsRoleBucket | null;
    support: PlayerTrendsRoleBucket | null;
  };
  excluded_games?: TrendExcludedGames;
  note?: string;
}

/** A player's recent games (Steam friend code -> match picker). */
export async function fetchRecentMatches(accountId: string, signal?: AbortSignal): Promise<RecentMatches> {
  const res = await runtimeFetch(`/api/agent/players/${encodeURIComponent(accountId)}/recent`, { signal });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new CoachApiError(body.code ?? 'upstream', body.error ?? `HTTP ${res.status}`, res.status, body.retryAfterSec);
  return body as RecentMatches;
}

/** Public player identity card (Steam persona name, avatar, rank tier). Null when unavailable. */
export async function fetchPlayerProfile(accountId: string, signal?: AbortSignal): Promise<PlayerProfile | null> {
  try {
    const res = await runtimeFetch(`/api/agent/players/${encodeURIComponent(accountId)}/profile`, { signal });
    if (!res.ok) return null;
    const body = await res.json();
    return body && typeof body.account_id === 'number' ? (body as PlayerProfile) : null;
  } catch {
    return null;
  }
}

/** Resolve a Steam custom URL name (/id/<vanity>) to a 32-bit account ID, or null if unavailable/unmatched. */
export async function resolveVanityAccount(vanity: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const res = await runtimeFetch(`/api/agent/players/resolve?vanity=${encodeURIComponent(vanity)}`, { signal });
    if (!res.ok) return null;
    const body = await res.json().catch(() => null);
    const id = body?.account_id;
    return Number.isInteger(id) && id > 0 ? String(id) : null;
  } catch {
    return null;
  }
}

/** Deterministic cross-match habits snapshot from already-cached replays (zero new downloads). Null when unavailable. */
export async function fetchPlayerTrends(accountId: string, signal?: AbortSignal): Promise<PlayerTrends | null> {
  try {
    const res = await runtimeFetch(`/api/agent/players/${encodeURIComponent(accountId)}/trends`, { signal });
    if (!res.ok) return null;
    const body = await res.json();
    return body && typeof body.games_parsed === 'number' ? (body as PlayerTrends) : null;
  } catch {
    return null;
  }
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
