import type { CoachReport, RecentMatches } from './types';
import type { PlayerProfile } from '../user/types';
import { runtimeFetch } from '../runtime/dota2aiRuntime';
import { anonHeaders, internalHeaders } from '../services/analytics';
import { byokHeaders } from '../agent/byokStore';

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
  if (!res.ok) throw new CoachApiError(body?.code ?? 'upstream', body?.error ?? `HTTP ${res.status}`, res.status, body?.retryAfterSec);
  // A proxy can return the HTML app shell with HTTP 200. Never treat a
  // malformed response or another account's history as an empty profile.
  if (body?.account_id !== Number(accountId) || !Array.isArray(body.matches)
    || !body.matches.every((m: RecentMatches['matches'][number]) => Number.isSafeInteger(m?.match_id)
      && m.match_id > 0 && Number.isInteger(m.hero?.id) && typeof m.hero?.en === 'string')) {
    throw new CoachApiError('invalid_history', 'Invalid recent matches response', res.status);
  }
  return {
    ...body,
    matches: body.matches.map((m: RecentMatches['matches'][number]) => ({
      ...m,
      won: typeof m.won === 'boolean' ? m.won : null,
      slot: m.slot != null && Number.isInteger(m.slot) && m.slot >= 0 && m.slot < 10 ? m.slot : null,
      kda: Array.isArray(m.kda) && m.kda.length === 3 && m.kda.every(n => Number.isInteger(n) && n >= 0) ? m.kda : null,
    })),
  };
}

/** Public player identity card (Steam persona name, avatar, rank tier). Null when unavailable. */
export async function fetchPlayerProfile(accountId: string, signal?: AbortSignal): Promise<PlayerProfile | null> {
  try {
    const res = await runtimeFetch(`/api/agent/players/${encodeURIComponent(accountId)}/profile`, { signal });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.account_id === Number(accountId) ? (body as PlayerProfile) : null;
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
    return Number.isInteger(id) && id > 0 && id <= 0xffffffff ? String(id) : null;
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
    return body && Number.isInteger(body.games_parsed) && body.games_parsed >= 0 && (body.account_id == null || body.account_id === Number(accountId))
      ? (body as PlayerTrends) : null;
  } catch {
    return null;
  }
}

export type PlayerCoachScope = 'standard' | 'ranked';

export interface PlayerRecordSummary {
  games: number;
  decided: number;
  wins: number;
  losses: number;
  win_rate_pct: number | null;
}

export interface PlayerReplayRoleDiagnostics {
  role_group: 'core' | 'support';
  games_analyzed: number;
  wins: number;
  losses: number;
  positions_played: Array<{ pos: number; games: number }>;
  laning: {
    lane_results: { won: number; even: number; lost: number; sample_games: number } | null;
    avg_lh_10m: { value: number; sample_games: number } | null;
    benchmark_lh_10m_p50: { value: number; sample_games: number } | null;
    avg_deaths_before_10: { value: number; sample_games: number } | null;
  };
  farm_tempo: {
    avg_cs_per_min_10_to_20: { value: number; sample_games: number } | null;
    avg_idle_10_to_20_s: { value: number; sample_games: number } | null;
    avg_lane_gold_share_after_10: { value: number; sample_games: number } | null;
  };
  item_timings: {
    median_first_big_item_min: { value: number; sample_games: number } | null;
    black_king_bar: { held_games: number; sample_games: number; hold_rate: number; median_min: number | null };
    blink: { held_games: number; sample_games: number; hold_rate: number; median_min: number | null };
    stratz_timing_deltas: Array<{
      item: string;
      sample_games: number;
      median_player_min: number;
      stratz_median_min: number;
      avg_delta_min: number;
    }>;
    frequent_notable_unbuilt: Array<{
      item: string;
      skipped_games: number;
      sample_games: number;
      stratz_median_min?: number;
      stratz_win_rate_pct?: number;
    }>;
  } | null;
  death_anatomy: {
    sample_games: number;
    deaths_total: number;
    by_phase: { phase_0_10: number; phase_10_25: number; phase_25_plus: number };
    outside_fight_pickoffs: { total: number; sample_games: number } | null;
    outnumbered_fight_deaths: { total: number; sample_games: number } | null;
    solo_initiation_deaths: { total: number; sample_games: number } | null;
    unused_ready_defensive_item_deaths: { total: number; sample_games: number } | null;
    unused_ready_ability_deaths: { total: number; sample_games: number } | null;
  } | null;
  fights_and_objectives: {
    fight_participation_rate: { value: number; sample_fights: number; sample_games: number } | null;
    outnumbered_fights_taken_rate: { value: number; outnumbered_fights: number; my_fights: number; sample_games: number } | null;
    deficit_5k_fights_taken_rate: { value: number; deficit_fights: number; sample_fights: number; sample_games: number } | null;
    solo_initiations: { solo: number; my_initiations: number; sample_games: number } | null;
    post_won_fight_conversion_rate: { value: number; converted: number; won_fights: number; sample_games: number } | null;
    my_building_hit_rate_after_won_fights: { value: number; hits: number; won_fights: number; sample_games: number } | null;
  };
  buyback_discipline: {
    late_deaths_no_buyback_per_game: { value: number; total: number; sample_games: number } | null;
    affordable_unused_buybacks: { total: number; sample_games: number } | null;
    pre_death_buyback_drains: { total: number; sample_games: number } | null;
    diebacks: { total: number; sample_games: number } | null;
  };
}

export interface PlayerDossier {
  schema: string;
  scope: PlayerCoachScope;
  account_id?: number | string;
  overview: {
    ref: string;
    scope: PlayerCoachScope;
    source: 'opendota' | 'steam_web_api';
    data_depth: 'replay' | 'match_detail' | 'summary_only';
    replays_parsed: number;
    primary_role: 'core' | 'support' | null;
    avg_rank_tier: number | null;
    fetched_total: number;
    analyzed_games: number;
    decided_games: number;
    wins: number;
    losses: number;
    win_rate_pct: number | null;
    kda: { avg_kills: number; avg_deaths: number; avg_assists: number; ratio: number; sample_games: number } | null;
    avg_duration_min: { value: number; sample_games: number } | null;
    avg_gpm: { value: number; sample_games: number } | null;
    avg_xpm: { value: number; sample_games: number } | null;
    party_vs_solo: { solo: PlayerRecordSummary | null; party: PlayerRecordSummary | null } | null;
    excluded_non_standard: {
      total: number;
      turbo: number;
      pve: number;
      custom: number;
      unranked: number;
      unknown_mode: number;
    };
  };
  streak: {
    ref: string;
    current_streak: { kind: 'win' | 'loss'; count: number; match_ids: number[]; heroes: string[] } | null;
    longest_loss_streak_in_window: number | null;
    longest_win_streak_in_window: number | null;
    recent_form_newest_first: string | null;
    last_10: { games: number; decided: number; wins: number; losses: number; win_rate_pct: number | null } | null;
    chronology_unknown?: boolean;
  };
  heroes: {
    ref: string;
    top_heroes: Array<{
      hero: string;
      hero_id: number | null;
      en: string;
      zh: string;
      games: number;
      wins: number;
      losses: number;
      win_rate_pct: number | null;
      role_groups?: Array<'core' | 'support'>;
      positions?: number[];
      avg_gpm: number | null;
      avg_tower_damage: number | null;
      match_ids: number[];
    }>;
  };
  duration_profile: {
    ref: string;
    under_30m: PlayerRecordSummary | null;
    from_30m_to_45m: PlayerRecordSummary | null;
    over_45m: PlayerRecordSummary | null;
  };
  replay_diagnostics: {
    ref: string;
    schema: string;
    data_depth: 'replay' | 'match_detail';
    replays_parsed: number;
    detail_only_games: number;
    match_ids: number[];
    primary_role: 'core' | 'support' | null;
    role_counts: { core: number; support: number; unknown: number };
    by_role_group: {
      core: PlayerReplayRoleDiagnostics | null;
      support: PlayerReplayRoleDiagnostics | null;
    };
  } | null;
  priority_replays: Array<{
    match_id: number;
    ref: string;
    hero: string;
    en: string;
    zh: string;
    slot: number | null;
    won: boolean | null;
    kda: [number, number, number] | null;
    duration_min: number | null;
    has_cached_trace: boolean;
  }>;
  matches: Array<{
    ref: string;
    match_id: number;
    hero: string;
    en: string;
    zh: string;
    slot: number | null;
    won: boolean | null;
    kda: [number, number, number] | null;
    match_type: string;
  }>;
  gaps: Array<{ topic: string; reason: string }>;
}

export interface PlayerCoachEvidence {
  refs: string[];
  match_ids?: number[];
  fact: string;
}

export interface PlayerCoachFix {
  when: string;
  do: string;
  why: string;
  items?: string[];
}

export type PlayerCoachPlaybookStage =
  | 'laning'
  | 'midgame_items'
  | 'teamfight'
  | 'closing_buyback'
  | 'draft_role';

export interface PlayerCoachPlaybookStep {
  stage: PlayerCoachPlaybookStage;
  title: string;
  when: string;
  do: string;
  why: string;
  items?: string[];
}

export interface PlayerCoachReview {
  schema: string;
  prompt_version: number;
  scope: PlayerCoachScope;
  lang: 'en' | 'zh' | 'ru' | 'es';
  analyzed_games: number;
  data_depth?: 'replay' | 'match_detail' | 'summary_only';
  verdict: string;
  root_causes: Array<{
    title: string;
    claim: string;
    evidence: PlayerCoachEvidence[];
    fix: PlayerCoachFix;
  }>;
  win_playbook: PlayerCoachPlaybookStep[];
  working_strengths: Array<{
    title: string;
    detail: string;
    evidence: PlayerCoachEvidence[];
  }>;
  priority_matches: Array<{
    match_id: number;
    hero: string;
    hero_slug?: string | null;
    slot?: number | null;
    won?: boolean | null;
    kda?: [number, number, number] | null;
    why: string;
  }>;
  blind_spots: string[];
}

export interface PlayerCoachReadyPayload {
  status: 'ready';
  mode: 'diagnosis';
  review: PlayerCoachReview;
  dossier_meta?: {
    scope: PlayerCoachScope;
    analyzed_games: number;
    excluded?: PlayerDossier['overview']['excluded_non_standard'];
    cached_replays?: number;
    data_depth?: 'replay' | 'match_detail' | 'summary_only';
    primary_role?: 'core' | 'support' | null;
  };
  verification?: { repaired: boolean; dropped: number; remaining_problems?: number };
  model?: string | null;
  byok?: boolean;
}

export interface PlayerCoachStreamEvents {
  onStep?: (step: { tool: string; args?: Record<string, unknown> }) => void;
  onReady?: (payload: PlayerCoachReadyPayload) => void;
  onAskText?: (
    text: string,
    unverified: Array<{ kind: string; text: string }>,
    meta?: { model?: string | null; byok?: boolean; turn_manifest?: string | null },
  ) => void;
  onError: (code: string, retryAfterSec?: number) => void;
  onDone?: () => void;
}

/** Layer A: Deterministic 30-match Standard PvP Player Dossier (0 LLM calls). Null when unavailable. */
export async function fetchPlayerDossier(
  accountId: string,
  opts: { scope?: PlayerCoachScope; hero?: string | number | null; signal?: AbortSignal } = {},
): Promise<PlayerDossier | null> {
  try {
    const qs = new URLSearchParams();
    if (opts.scope) qs.set('scope', opts.scope);
    if (opts.hero != null && opts.hero !== '') qs.set('hero', String(opts.hero));
    const q = qs.toString();
    const res = await runtimeFetch(`/api/agent/players/${encodeURIComponent(accountId)}/dossier${q ? `?${q}` : ''}`, { signal: opts.signal });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.schema === 'dota2.ai/player-dossier@2' ? (body as PlayerDossier) : null;
  } catch {
    return null;
  }
}

/** Layer B: Stateless SSE Player-Level Cross-Match Coach (site DeepSeek or Web BYOK). */
export async function runPlayerCoachStream(
  accountId: string,
  body: {
    scope: PlayerCoachScope;
    lang: string;
    coach?: string;
    mode: 'diagnosis' | 'ask';
    question?: string;
    history?: Array<{ q: string; a: string; turn_manifest?: string }>;
    diagnosis?: PlayerCoachReview;
    hero?: string | number | null;
  },
  ev: PlayerCoachStreamEvents,
  signal?: AbortSignal,
): Promise<void> {
  const extra = byokHeaders();
  const payload = JSON.stringify({
    scope: body.scope,
    lang: body.lang,
    ...(body.coach ? { coach: body.coach } : {}),
    mode: body.mode,
    ...(body.question ? { question: body.question } : {}),
    ...(body.history?.length ? { history: body.history } : {}),
    ...(body.diagnosis ? { diagnosis: body.diagnosis } : {}),
    ...(body.hero != null && body.hero !== '' ? { hero: body.hero } : {}),
  });
  let res = await runtimeFetch(`/api/agent/players/${encodeURIComponent(accountId)}/coach`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders(), ...(Object.keys(extra).length > 0 ? anonHeaders() : {}), ...extra },
    body: payload,
    signal,
  });
  if (res.status === 501 && Object.keys(extra).length > 0) {
    const errBody = await res.clone().json().catch(() => ({}));
    if (errBody?.code === 'byok_not_enabled') {
      res = await runtimeFetch(`/api/agent/players/${encodeURIComponent(accountId)}/coach`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...internalHeaders() },
        body: payload,
        signal,
      });
    }
  }
  if (!res.ok || !res.body) {
    const b = await res.json().catch(() => ({}));
    throw new CoachApiError(b.code ?? 'failed', b.error ?? `HTTP ${res.status}`, res.status, b.retryAfterSec ?? b.retry_in_sec);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      if (!frame.startsWith('data: ')) continue;
      let msg: any;
      try { msg = JSON.parse(frame.slice(6)); } catch { continue; }
      if (msg.step) ev.onStep?.(msg.step);
      else if (msg.status === 'ready' && msg.review) ev.onReady?.(msg as PlayerCoachReadyPayload);
      else if (msg.status === 'ok' && typeof msg.text === 'string') {
        ev.onAskText?.(msg.text, msg.unverified ?? [], {
          model: msg.model ?? null,
          byok: msg.byok === true,
          turn_manifest: typeof msg.turn_manifest === 'string' && msg.turn_manifest ? msg.turn_manifest : null,
        });
      }
      else if (msg.error) ev.onError(String(msg.error), msg.retryAfterSec ?? msg.retry_in_sec);
      else if (msg.done) ev.onDone?.();
    }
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
