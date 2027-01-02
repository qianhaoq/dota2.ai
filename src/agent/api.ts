/** Client for the review agent (lib/agent/router.js). */
import { readDelay } from './readDelay';
import { runtimeFetch } from '../runtime/dota2aiRuntime';
import { anonHeaders, internalHeaders } from '../services/analytics';
import { BYOK_HEADER, BYOK_KEY_HEADER, byokHeaders } from './byokStore';
import type { Bi, MatchType } from '../coach/types';

export interface AgentHero { hero: string; team: 'radiant' | 'dire'; hero_id: number | null; en: string; zh: string; ru?: string; es?: string }
/**
 * Where the replay parse stands when there is no trace yet. `final`: trying again will not help (the replay is gone).
 * `retry_in_sec` (a failure that is not final): how long until asking again starts a new parse — sooner, the same
 * failure is answered. 0: now.
 */
export type ParseState = { status: 'none' } | { status: 'running'; stage: string | null } | { status: 'failed'; reason: string; final: boolean; retry_in_sec?: number } | { status: 'ready' } | { status: 'unavailable' };
export interface ModelMeta { label: string; minutes?: [number, number] | null }
export interface Availability {
  trace: boolean; model_configured: boolean; can_parse: boolean; heroes: AgentHero[]; parse?: ParseState;
  /** True when Valve's `.dem` replay expired (`replay_gone`) but OpenDota parsed match JSON is available for degraded review. */
  degraded_available?: boolean;
  /** True when direct browser-to-GCS signed URL `.dem` upload is configured on this server. */
  can_upload_dem?: boolean;
  /** True when the DSH host has `extractorBin` configured for local `.dem` file import via Typert RPC. */
  can_import_local_dem?: boolean;
  /** True when the server accepts Web BYOK DeepSeek API keys via X-DeepSeek-Api-Key. */
  byok_supported?: boolean;
  /** The models a review can be asked from here (ids of lib/agent/models.js, or host-supplied ids), the default first; absent where there is no choice. */
  models?: string[]; default_model?: string | null;
  /** Display labels and optional measured wait spans for host-supplied models (such as DSH's configured models). */
  model_meta?: Record<string, ModelMeta>;
  /** Radiant's net worth lead per game minute, from the replay itself (absent when the trace has no net worth graph). */
  radiant_net_worth_lead?: number[];
  /** Radiant's lead in gold earned per game minute, summed from the replay's combat log (a trace that kept its gold rows); then the net worth lead is absent. */
  radiant_gold_lead?: number[];
  /** False for PVE / Bot / Event matches where AI deep review & replay parsing are disabled. */
  review_supported?: boolean;
  unsupported_reason?: string | null;
  match_type?: MatchType;
  match_type_subtype?: string | null;
  match_type_label?: Bi | null;
  midway_match_id?: string;
  midway_players?: { slot: number; hero: string }[];
}

export interface RenderedSlot {
  key: string;
  ref: string;
  path: string;
  format?: string;
  value: string;
}
export interface EvidenceItem {
  refs: string[];
  clock?: string;
  fact: string;
  rendered_slots?: RenderedSlot[];
}
/**
 * A card's one big figure: a number or a clock from the card's own evidence, and what it is in a few words.
 * There only when the review's check found it in those records; a card without one is shown without.
 */
export interface ReviewHeadline {
  value: string;
  label: string;
  slot?: { ref: string; path: string; format?: string };
}
/** One evidence-backed positive from the game. */
export interface ReviewHighlight { title: string; detail: string; headline?: ReviewHeadline; evidence: EvidenceItem[] }
/** Optional chronological causal beat telling how the match turned (v154+). */
export interface ReviewStoryBeat { clock?: string; title: string; detail: string; evidence: EvidenceItem[] }
export interface FindingAction {
  when: string;
  do: string;
  why: string;
  items?: string[];
}
export interface ReviewFinding {
  title: string;
  claim: string;
  headline?: ReviewHeadline;
  actions: FindingAction[];
  evidence: EvidenceItem[];
}
export interface DraftBlueprintHeroRole { hero: string; job: string }
/** Post-draft 5v5 matchup blueprint: lineup pros/cons, win condition, all 10 hero jobs, and ordered 5v5 teamfight steps. */
export interface DraftBlueprint {
  our_strengths: string;
  our_weaknesses: string;
  win_condition: string;
  my_team_roles: DraftBlueprintHeroRole[];
  enemy_roles: DraftBlueprintHeroRole[];
  teamfight_steps: string[];
}
export type TempoPhase = 'early' | 'mid' | 'late';
export interface TempoCheckRow {
  phase: TempoPhase;
  should: string;
  actual: string;
  evidence: EvidenceItem[];
}
/** Concise whole-game attribution (lib/agent/review/verify.js planOf): only what the check let through. */
export interface GamePlan {
  /** What the course is mostly down to; present only together with the sentence that argues it. */
  main_reason?: 'your_play' | 'team_play' | 'enemy_play' | 'line_ups' | 'unclear';
  why?: string;
  tempo_check?: TempoCheckRow[];
  evidence: EvidenceItem[];
}

export type TeamAuditPhaseId = 'laning' | 'midgame' | 'late_fights';
export type TeamAuditTone = 'spicy' | 'objective';
export type TeamAuditSide = 'radiant' | 'dire';
export type TeamAuditRequestedSide = TeamAuditSide | 'loser';

export interface TeamAuditEvidence {
  refs: string[];
  clock?: string;
  fact: string;
}

export interface TeamAuditCulprit {
  hero: string;
  position: number | null;
  tag: string;
  roast: string;
  evidence: TeamAuditEvidence[];
}

export interface TeamAuditRedeemed {
  hero: string;
  position: number | null;
  note: string;
  could_improve?: TeamAuditEvidence;
}

export interface TeamAuditPhase {
  phase: TeamAuditPhaseId;
  window: string;
  status: 'ok' | 'not_reached';
  phase_summary: string;
  team_shared: boolean;
  culprits: TeamAuditCulprit[];
  redeemed: TeamAuditRedeemed[];
}

export interface TeamAuditReversalArc {
  hero: string;
  from_phase: TeamAuditPhaseId;
  to_phase: TeamAuditPhaseId;
  arc_label: string;
  summary: string;
}

export interface TeamAuditHeroMeta {
  hero: string;
  position: number | null;
  lane: string | null;
  kda: { kills: number; deaths: number; assists: number } | null;
  deaths: number | null;
  en: string;
  zh: string;
  ru: string;
  es?: string;
}

export interface TeamAuditReport {
  schema: string;
  prompt_version: number;
  source_mode?: 'replay' | 'opendota_parsed_only';
  match_id: number | null;
  side: TeamAuditSide;
  won: boolean | null;
  duration_sec: number | null;
  duration_clock: string | null;
  lang: 'en' | 'zh' | 'ru' | 'es';
  tone: TeamAuditTone;
  headline: string;
  phases: TeamAuditPhase[];
  reversal_arcs: TeamAuditReversalArc[];
  blind_spots: string[];
  heroes: TeamAuditHeroMeta[];
  display_names: Record<string, string>;
  ref_heroes: Record<string, string>;
}

export type TeamAuditResponse =
  | { status: 'no_trace' | 'winner_unknown' }
  | { status: 'none' | 'running'; source_mode?: 'replay' | 'opendota_parsed_only'; side: TeamAuditSide; won: boolean | null; tone: TeamAuditTone; lang: 'en' | 'zh' | 'ru' | 'es' }
  | {
      status: 'ready';
      cached?: boolean;
      byok?: boolean;
      source_mode?: 'replay' | 'opendota_parsed_only';
      audit: TeamAuditReport;
      model?: string | null;
      usage?: TokenUsageBreakdown | null;
      usage_source?: 'provider_usage' | null;
      verification?: { repaired: boolean; dropped: number; remaining_problems?: number };
      prompt_version?: number;
    }
  | { status: 'failed'; reason?: string }
  | { status: 'unavailable'; reason?: string; retry_in_sec?: number };

export interface DeepReview {
  players?: {match_id:number;slot:number;hero:string;text:string;clips:{at:number;ref:string;from:number;to:number}[]}[];
  /** Set to `'opendota_parsed_only'` when Valve's `.dem` expired and review used OpenDota parsed match JSON only. */
  source_mode?: 'replay' | 'opendota_parsed_only';
  schema: string; match_id: number; hero: string; lang: 'en' | 'zh' | 'ru' | 'es';
  verdict: string;
  /** Optional chronological causal story beats telling how the match turned (v154+). */
  story?: ReviewStoryBeat[];
  /** Viewing order only. Clocks and events are resolved against the playback. */
  watch?: { ref: string; ally: string; enemy: string }[];
  comparisons?: {case_id:string;snapshot:string;match_ref:string;at:number;after:boolean;
    source?:{tier:'leaderboard'|'immortal'|'pro';match:number;at:number;role:number;release:string;action?:string}}[];
  team_lead_basis?: 'earned' | 'net_worth';
  /** Up front — concrete, replay-backed positives from this match. */
  highlights: ReviewHighlight[];
  /** Up front — highest-leverage, player-controlled improvements. */
  findings: ReviewFinding[];
  /** Optional post-draft 5v5 matchup blueprint (pros/cons, 10 hero jobs, teamfight order). */
  draft_blueprint?: DraftBlueprint;
  blind_spots: string[];
  game_plan?: GamePlan;
  /** Which patch the review's prices, item effects and cooldowns are from (lib/agent/patchData.js). */
  data_patch?: { name: string; hotfix?: string; exact: boolean; known_from?: 'match_data' | 'start_time' | 'match_id'; reason?: string };
}
export interface ToolStep { tool: string; args: Record<string, unknown>; /** What the lookup is about, named for the reader (the patch advisor sends it). */ about?: string }
export interface TokenUsageBreakdown {
  input: number;
  output: number;
  /** Uncached input tokens; null when the provider did not report a cache split. */
  input_uncached: number | null;
  /** Cached input tokens read; null when the provider did not report cache hits. */
  cache_read: number | null;
  /** Cache creation/write input tokens; null when the provider did not report cache writes. */
  cache_write: number | null;
  /** 'provider_usage' when every contributing call reported provider telemetry; null when absent/incomplete. */
  source?: 'provider_usage' | null;
}
export interface StageUsageBreakdown extends TokenUsageBreakdown {
  steps: number;
  tool_calls: number;
  truncation_retries?: number;
}
export interface ReviewUsage extends TokenUsageBreakdown {
  stages?: {
    first?: StageUsageBreakdown;
    repair?: StageUsageBreakdown;
    translate?: StageUsageBreakdown;
  };
}
export interface ReviewRunMeta {
  model?: string | null;
  steps?: number;
  tool_calls?: number;
  repair_rounds?: number;
  truncation_retries?: number;
  usage?: ReviewUsage | null;
  usage_source?: 'provider_usage' | null;
}
export type ReviewState =
  | { status: 'none' | 'no_trace' | 'unknown_hero'; source_mode?: 'replay' | 'opendota_parsed_only' }
  | { status: 'running'; steps: ToolStep[]; source_mode?: 'replay' | 'opendota_parsed_only' }
  | {
      status: 'ready';
      source_mode?: 'replay' | 'opendota_parsed_only';
      review: DeepReview;
      /** All pre-generated language variants when stored as a trilingual bundle. */
      reviews?: Partial<Record<'en' | 'zh' | 'ru' | 'es', DeepReview>>;
      verification: { repaired: boolean; dropped: number };
      model: string | null;
      tool_calls: number;
      steps?: number;
      repair_rounds?: number;
      truncation_retries?: number;
      usage?: ReviewUsage;
      usage_source?: 'provider_usage' | null;
      /** The prompt version the review was written under; absent from a server that does not say. */
      prompt_version?: number;
      /** The server's current prompt version when a compatible earlier cached review is shown. */
      latest_prompt_version?: number;
      /** True when a compatible cached review from an earlier prompt version is shown instead of regenerating. */
      stale_version?: boolean;
      /** False when an archived review predates baseline snapshot persistence (ADR-005: unknown != today's numbers). */
      baseline_snapshot_recorded?: boolean;
      /** Persisted baseline metadata & cited baseline records captured when the review was generated. */
      baseline_snapshot?: Record<string, unknown> | null;
      /** True when served directly from cache across prompt versions. */
      cached?: boolean;
      /** True when generated with the reader's own DeepSeek API key and cached strictly in browser storage. */
      byok?: boolean;
      /** Server-signed HMAC token returned by `/review/byok` (`service.reviewByok()`) binding `review` to `(matchId, hero, lang)` for stateless BYOK follow-up chat. */
      review_sig?: string | null;
      /** Legacy alias for `review_sig` when translated to `/chat` request payloads. */
      byok_review_sig?: string | null;
      /** Set when a recent refresh attempt failed while the older compatible review stays accessible. */
      refresh_failed?: { reason: string | null };
    }
  | { status: 'failed'; reason?: string }
  /** `retry_in_sec`: the model account refused a review a moment ago (out of credit, key refused) and none is started until then; it can be tried again. */
  | { status: 'unavailable'; reason?: string; retry_in_sec?: number };

export interface EvidenceRecord { subject_side?: 'me' | 'ally' | 'enemy' | null; status: 'ok'; ref: string; kind: string; record: any; names: Record<string, string> }

export class AgentApiError extends Error {
  constructor(public code: string, public status: number, public retryAfterSec?: number) { super(code); }
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok && !body.status) throw new AgentApiError(body.code ?? 'failed', res.status, body.retryAfterSec ?? body.retry_in_sec);
  return body as T;
}
const enc = encodeURIComponent;

export const fetchAvailability = (matchId: string, signal?: AbortSignal) =>
  runtimeFetch(`/api/agent/${enc(matchId)}`, { signal }).then((r) => json<Availability>(r));

/** Start parsing the replay into a trace (or learn that it is already running / impossible). */
export const prepareMatch = (matchId: string) =>
  runtimeFetch(`/api/agent/${enc(matchId)}/prepare`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...internalHeaders() }, body: '{}' }).then((r) => json<ParseState>(r));

export const DEM_UPLOAD_MAX_BYTES = 256_000_000;
export const DEM_UPLOAD_MIN_BYTES = 1024;

export type DemUploadUrlResponse =
  | {
      upload_url: string;
      upload_key: string;
      expires_in_sec: number;
      max_bytes: number;
    }
  | {
      status: 'ready' | 'running';
      code?: string;
      error?: string;
    };

export type PrepareUploadedResponse =
  | { status: 'ready' }
  | { status: 'running'; stage: string | null }
  | { status: 'failed'; reason: string }
  | { status: 'unavailable' };

/** Request a short-lived GCS V4 signed PUT URL bound to this match and exact file byte size. */
export const requestDemUploadUrl = (matchId: string, bytes: number, signal?: AbortSignal) =>
  runtimeFetch(`/api/agent/${enc(matchId)}/upload-url`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders() },
    body: JSON.stringify({ bytes }),
    signal,
  }).then((r) => json<DemUploadUrlResponse>(r));

/** Ask the private trace worker to verify and parse a newly uploaded `.dem` object in GCS. */
export const prepareUploadedDem = (matchId: string, uploadKey: string, signal?: AbortSignal) =>
  runtimeFetch(`/api/agent/${enc(matchId)}/prepare-uploaded`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders() },
    body: JSON.stringify({ upload_key: uploadKey }),
    signal,
  }).then((r) => json<PrepareUploadedResponse>(r));

function makeAbortError(): Error {
  const err = new Error('The operation was aborted.');
  err.name = 'AbortError';
  return err;
}

/**
 * Stream a local `.dem` / `.bz2` / `.zst` file directly to GCS via `XMLHttpRequest` PUT so the UI
 * can show real upload progress. The browser sets `Content-Length` automatically from `file.size`.
 */
export function putDemWithProgress(
  uploadUrl: string,
  file: Blob,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(makeAbortError());
      return;
    }
    const xhr = new XMLHttpRequest();
    let settled = false;
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn();
    };
    const onAbort = () => {
      try { xhr.abort(); } catch { /* ignore */ }
      finish(() => reject(makeAbortError()));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress?.(Math.min(100, Math.max(0, Math.round((ev.loaded / ev.total) * 100))));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        finish(resolve);
      } else {
        finish(() => reject(new AgentApiError('upload_put_failed', xhr.status)));
      }
    };
    xhr.onerror = () => finish(() => reject(new AgentApiError('upload_network_error', 0)));
    xhr.onabort = () => finish(() => reject(signal?.aborted ? makeAbortError() : new AgentApiError('upload_aborted', 0)));
    xhr.send(file);
  });
}

/**
 * `model`: the model the reader chose, when it is not the default — a review written by it is its own review too.
 */
export const fetchReview = (matchId: string, hero: string, lang: string, signal?: AbortSignal, model?: string | null, freePreview=false) =>
  runtimeFetch(`/api/agent/${enc(matchId)}/review?hero=${enc(hero)}&lang=${lang}${model ? `&model=${enc(model)}` : ''}`, {
    signal, ...(freePreview && {headers:{'X-Dota2ai-Free-Preview':'1'}}),
  }).then((r) => json<ReviewState>(r));

export const startReview = (
  matchId: string,
  hero: string,
  lang: string,
  model?: string | null,
  refresh = false,
) =>
  runtimeFetch(`/api/agent/${enc(matchId)}/review`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders() },
    body: JSON.stringify({
      hero,
      lang,
      ...(model ? { model } : {}),
      ...(refresh ? { refresh: true } : {}),
    }),
  }).then((r) => json<ReviewState>(r));

export const fetchTeamAudit = (
  matchId: string,
  opts: { side?: TeamAuditRequestedSide; lang: string; tone?: TeamAuditTone; model?: string | null },
  signal?: AbortSignal,
) => {
  const qs = new URLSearchParams({ lang: opts.lang });
  if (opts.side) qs.set('side', opts.side);
  if (opts.tone) qs.set('tone', opts.tone);
  if (opts.model) qs.set('model', opts.model);
  return runtimeFetch(`/api/agent/${enc(matchId)}/team-audit?${qs.toString()}`, { signal })
    .then((r) => json<TeamAuditResponse>(r));
};

export const runTeamAuditApi = (
  matchId: string,
  payload: { side?: TeamAuditRequestedSide; lang: string; tone?: TeamAuditTone; model?: string | null; refresh?: boolean },
  signal?: AbortSignal,
) =>
  runtimeFetch(`/api/agent/${enc(matchId)}/team-audit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders() },
    body: JSON.stringify({
      side: payload.side ?? 'loser',
      lang: payload.lang,
      tone: payload.tone ?? 'spicy',
      ...(payload.model ? { model: payload.model } : {}),
      ...(payload.refresh ? { refresh: true } : {}),
    }),
    signal,
  }).then((r) => json<TeamAuditResponse>(r));

/**
 * Stream a 3-phase Party Match Recap over SSE (`/api/agent/:matchId/team-audit/stream`),
 * emitting live drill-down tool steps as they run. Automatically handles BYOK 501 fallback,
 * 404/405 fallback to JSON `POST /team-audit`, and plain JSON test/host stubs.
 */
export async function runTeamAuditStream(
  matchId: string,
  payload: { side?: TeamAuditRequestedSide; lang: string; tone?: TeamAuditTone; model?: string | null; refresh?: boolean },
  opts: { onStep?: (step: ToolStep) => void; allowByok?: boolean } = {},
  signal?: AbortSignal,
): Promise<TeamAuditResponse> {
  const extra = opts.allowByok === false ? {} : byokHeaders();
  const bodyStr = JSON.stringify({
    side: payload.side ?? 'loser',
    lang: payload.lang,
    tone: payload.tone ?? 'spicy',
    ...(payload.model ? { model: payload.model } : {}),
    ...(payload.refresh ? { refresh: true } : {}),
  });
  let res = await runtimeFetch(`/api/agent/${enc(matchId)}/team-audit/stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders(), ...(Object.keys(extra).length > 0 ? anonHeaders() : {}), ...extra },
    body: bodyStr,
    signal,
  });
  if (res.status === 501 && Object.keys(extra).length > 0) {
    const errBody = await res.clone().json().catch(() => ({}));
    if (errBody?.code === 'byok_not_enabled') {
      res = await runtimeFetch(`/api/agent/${enc(matchId)}/team-audit/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...internalHeaders() },
        body: bodyStr,
        signal,
      });
    }
  }
  if (res.status === 404 || res.status === 405) {
    return runTeamAuditApi(matchId, payload, signal);
  }
  const contentType = res.headers?.get?.('content-type') ?? '';
  if (!res.ok) {
    return json<TeamAuditResponse>(res);
  }
  if (!contentType.includes('text/event-stream') || !res.body) {
    return json<TeamAuditResponse>(res);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalResp: TeamAuditResponse | null = null;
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
      if (msg.step) opts.onStep?.(msg.step);
      else if (msg.status === 'ready' && msg.audit) finalResp = msg as TeamAuditResponse;
      else if (msg.status === 'winner_unknown' || msg.status === 'no_trace') {
        finalResp = { status: msg.status };
      } else if (msg.error) {
        const errCode = String(msg.error);
        if (errCode === 'caller_daily_cap' || errCode === 'daily_cap' || errCode === 'rate_limited' || errCode === 'byok_insufficient_balance' || errCode === 'model_out_of_credit') {
          const status = errCode==='daily_cap'||errCode==='model_out_of_credit' ? 503 : errCode==='byok_insufficient_balance' ? 402 : 429;
          throw new AgentApiError(errCode,status,msg.retryAfterSec ?? msg.retry_in_sec);
        }
        if (errCode === 'winner_unknown' || errCode === 'no_trace') {
          finalResp = { status: errCode };
        } else if (errCode === 'busy' || errCode === 'unavailable' || errCode === 'model_not_configured') {
          finalResp = { status: 'unavailable', reason: errCode, ...(msg.retry_in_sec ? { retry_in_sec: msg.retry_in_sec } : {}) };
        } else {
          finalResp = { status: 'failed', reason: errCode };
        }
      }
    }
  }
  return finalResp ?? { status: 'failed', reason: 'incomplete_stream' };
}

/** Where the ten heroes were around a game time (lib/agent/moment.js): what the page replays. */
export interface Moment {
  status: 'ok'; t: number; clock: string; from: number; to: number; me: string;
  heroes: { hero: string; side: 'me' | 'ally' | 'enemy' }[];
  /** One per second; `at[i]` is hero i's [x, y, alive], or null for a second the replay has no sample of them. `states[i]` is [hp_pct, mana, flags_bitmask, known_mask?] | null. */
  frames: { t: number; at: ([number, number, 0 | 1] | null)[]; states?: ([number | null, number | null, number, number?] | null)[] }[];
  state_sources?: { immunity: boolean; controls: boolean; smokes: boolean };
  deaths: { t: number; hero: string; killer: string | null; resurrected_by?: 'reincarnation' | 'aegis' }[];
  /** The square of the map to show, in world units from its lower-left corner. */
  box: { x: number; y: number; size: number };
  /** Never near the player in the window, and the replay shows it for every second; `not_known`: not seen near, with a second the replay cannot speak for. */
  away: string[]; not_known: string[];
  /** Where on the map the player stood at the moment, in the reader's words; null without a sample. */
  place: string | null; place_name: string | null;
  names: Record<string, string>;
  /** The game's own name for each hero, which its minimap icon is filed under. */
  icons: Record<string, string>;
  /** Abilities cast in the window by the player and the heroes near them; null (or absent) when the replay data has no list of casts. */
  casts?: { t: number; hero: string; ability: string; target: string | null; ultimate?: boolean }[] | null;
  /** Wards standing inside the square during the window, by whose they were; null (or absent) when the replay data has no list of wards. A ward is a place, not what it showed. */
  wards?: { x: number; y: number; side: 'mine' | 'enemy'; kind: 'observer' | 'sentry'; from: number | null; to: number | null }[] | null;
}
const momentCache = new Map<string, Promise<Moment>>();
/** A moment is a pure function of the replay, so it is fetched once a session. */
export function fetchMoment(matchId: string, hero: string, lang: string, t: number, to?: number): Promise<Moment> {
  const end = to != null && Number.isFinite(to) ? to : undefined;
  const key = `${matchId}|${hero}|${lang}|${t}|${end ?? ''}`;
  let p = momentCache.get(key);
  if (!p) {
    p = runtimeFetch(`/api/agent/${enc(matchId)}/moment?hero=${enc(hero)}&lang=${lang}&t=${t}${end != null ? `&to=${end}` : ''}`).then(async (r) => {
      const out = await json<Moment>(r);
      if (!out || !Array.isArray(out.frames) || out.frames.length === 0) throw new AgentApiError('invalid_moment', r.status);
      return out;
    });
    p.catch(() => momentCache.delete(key));
    momentCache.set(key, p);
  }
  return p;
}

/** One contiguous polyline of real 1 Hz alive positions (lib/agent/track.js). */
export interface TrackSegment {
  from: number;
  to: number;
  points: [number, number, number][];
}
export interface TrackBreak {
  from_t: number;
  to_t: number;
  from_x: number;
  from_y: number;
  to_x: number;
  to_y: number;
  reason: 'teleport' | 'dead' | 'missing';
}
export interface TrackHeatCell {
  gx: number;
  gy: number;
  seconds: number;
}
export interface TrackDeath {
  t: number;
  clock: string;
  x: number | null;
  y: number | null;
  killer: string | null;
  place: string | null;
  place_name: string | null;
}
/** One hero's real movement path and 2D activity heatmap over a game-time window (zero model calls). */
export interface HeroTrack {
  status: 'ok';
  hero: string;
  hero_name: string;
  side: 'me' | 'ally' | 'enemy';
  from: number;
  to: number;
  trace_start: number;
  duration: number;
  heroes: { hero: string; hero_name: string; side: 'me' | 'ally' | 'enemy' }[];
  segments: TrackSegment[];
  breaks: TrackBreak[];
  heat: {
    grid_size: number;
    bounds: { min_x: number; max_x: number; min_y: number; max_y: number; size: number };
    max_seconds: number;
    cells: TrackHeatCell[];
  };
  deaths: TrackDeath[];
  stats: {
    total_seconds: number;
    alive_sampled_seconds: number;
    dead_seconds: number;
    missing_seconds: number;
  };
  names: Record<string, string>;
  icons: Record<string, string>;
  gaps?: { topic: string; reason: string; missing_seconds?: number }[];
}
const trackCache = new Map<string, Promise<HeroTrack>>();
/** Movement track and heatmap are pure functions of the replay, so each query is cached for the session. */
export function fetchTrack(
  matchId: string,
  hero: string,
  lang: string,
  opts: { from?: number | null; to?: number | null; viewer?: string | null } = {},
): Promise<HeroTrack> {
  const from = opts.from != null && Number.isFinite(opts.from) ? Math.floor(opts.from) : null;
  const to = opts.to != null && Number.isFinite(opts.to) ? Math.floor(opts.to) : null;
  const viewer = opts.viewer ? opts.viewer : null;
  const key = `${matchId}|${hero}|${viewer ?? ''}|${lang}|${from ?? ''}|${to ?? ''}`;
  let p = trackCache.get(key);
  if (!p) {
    const qs = new URLSearchParams({ hero, lang });
    if (viewer) qs.set('viewer', viewer);
    if (from != null) qs.set('from', String(from));
    if (to != null) qs.set('to', String(to));
    p = runtimeFetch(`/api/agent/${enc(matchId)}/track?${qs.toString()}`).then(async (r) => {
      const out = await json<HeroTrack>(r);
      if (!out || !Array.isArray(out.segments) || !out.heat || !out.stats) throw new AgentApiError('invalid_track', r.status);
      return out;
    });
    p.catch(() => trackCache.delete(key));
    trackCache.set(key, p);
  }
  return p;
}

export type FindingRating = 'right' | 'wrong' | 'useless';
/** Why a finding was wrong (fact, judgment, not_mine) or not useful (knew, vague, minor): lib/agent/feedback.js. */
export type FindingReason = 'fact' | 'judgment' | 'not_mine' | 'knew' | 'vague' | 'minor';
/**
 * The reader's word on one finding of the review on screen. `id` is made up by the page for this finding: the
 * same id again replaces what was said. True when the server kept it.
 */
export async function sendFindingFeedback(matchId: string, body: { hero: string; lang: string; version: number; finding: number; title: string; rating: FindingRating; reason: FindingReason | null; comment?: string | null; id: string; model?: string }): Promise<boolean> {
  try {
    const res = await runtimeFetch(`/api/agent/${enc(matchId)}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...internalHeaders() }, body: JSON.stringify(body) });
    return res.ok;
  } catch { return false; }
}

const evidenceCache = new Map<string, Promise<EvidenceRecord>>();
export function clearAgentCaches(): void {
  momentCache.clear();
  trackCache.clear();
  evidenceCache.clear();
}
export interface EvidenceQueryContext {
  model?: string | null;
  version?: number | null;
  snapshot?: 'live' | 'stored' | null;
  /** Browser-local baseline snapshot returned with BYOK reviews so evidence never reads older cloud bundles. */
  localSnapshot?: { cited_records?: Record<string, { kind?: string; record?: Record<string, any>; gaps?: any[]; names?: Record<string, string> }> } | null;
}

/** The tool record behind a ref. Records are pure functions of the replay (or persisted baseline snapshot), so they are cached for the session. */
export function fetchEvidence(
  matchId: string,
  hero: string,
  lang: string,
  ref: string,
  ctx?: EvidenceQueryContext,
): Promise<EvidenceRecord> {
  const localEntry = ctx?.localSnapshot?.cited_records?.[ref];
  if (localEntry && localEntry.record && typeof localEntry.record === 'object') {
    return Promise.resolve({
      ref,
      kind: localEntry.kind ?? (ref.startsWith('od:') ? `od_${ref.split(':')[1]}` : ref.split(':')[0]),
      record: localEntry.record,
      names: localEntry.names ?? {},
    } as EvidenceRecord);
  }
  const params = new URLSearchParams({ hero, lang, ref });
  if (ctx?.model) params.set('model', ctx.model);
  if (ctx?.version != null && Number.isInteger(ctx.version) && ctx.version > 0) params.set('version', String(ctx.version));
  if (ctx?.snapshot) params.set('snapshot', ctx.snapshot);
  const key = `${matchId}|${params.toString()}`;
  let p = evidenceCache.get(key);
  if (!p) {
    p = runtimeFetch(`/api/agent/${enc(matchId)}/evidence?${params.toString()}`).then(async (r) => {
      if (r.status === 429) throw new AgentApiError('rate_limited', r.status, await readDelay(r));
      const out = await json<EvidenceRecord>(r);
      if (!out || typeof out !== 'object' || !('record' in out) || !out.record) throw new AgentApiError('invalid_evidence', r.status);
      return out;
    });
    p.catch(() => evidenceCache.delete(key));
    evidenceCache.set(key, p);
  }
  return p;
}

/** `clean`: the answer came back with nothing unsupported; `turn_manifest`: server-signed HMAC token of prior deterministic tool calls for multi-turn replay verification (lib/agent/chatManifest.js). */
export interface ChatTurn { q: string; a: string; clean: boolean; turn_manifest?: string }
export interface AdvisorEvidence { kind: 'match' | 'community' | 'reported' | 'sample' | 'guide'; label: string; detail: string }
export interface ChatEvents {
  onStep: (step: ToolStep) => void;
  onText: (text: string, unverified: { kind: string; text: string }[]) => void;
  onDelta?: (delta: string) => void;
  onReplace?: (text: string, unverified: { kind: string; text: string }[]) => void;
  onReplayTime?: (time: number) => void;
  onManifest?: (manifest: string) => void;
  onEvidence?: (rows: AdvisorEvidence[]) => void;
  onGuideSpec?: (spec: any) => void;
  onMeta?: (meta: { cached?: boolean; version?: number; generated_at?: string }) => void;
  onDone?: () => void;
  onError: (code: string, retryAfterSec?: number) => void;
}

/** Read a chat answer sent as SSE: `{step}` frames while looking up, `{delta}` while streaming, `{text}` or `{replace_text}` (or `{error}`), then `{done}`. */
export async function readChatStream(res: Response, ev: ChatEvents): Promise<void> {
  if (!res.ok || !res.body) {
    const b = await res.json().catch(() => ({}));
    const code=b.code==='unavailable' && b.reason==='model_out_of_credit' ? b.reason : b.code;
    throw new AgentApiError(code ?? 'failed', res.status, b.retryAfterSec ?? b.retry_in_sec);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let streamed = '';
  let deliveredFinal = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut;
    while ((cut = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
      if (!frame.startsWith('data: ')) continue;
      let msg: any;
      try { msg = JSON.parse(frame.slice(6)); } catch { continue; }
      if (typeof msg.replay_time === 'number' && Number.isFinite(msg.replay_time)) ev.onReplayTime?.(msg.replay_time);
      if (typeof msg.turn_manifest === 'string' && msg.turn_manifest) {
        ev.onManifest?.(msg.turn_manifest);
      }
      if (msg.cached === true || typeof msg.version === 'number' || typeof msg.generated_at === 'string') {
        ev.onMeta?.({
          ...(msg.cached === true ? { cached: true } : {}),
          ...(typeof msg.version === 'number' ? { version: msg.version } : {}),
          ...(typeof msg.generated_at === 'string' ? { generated_at: msg.generated_at } : {}),
        });
      }
      if (msg.guide_spec && typeof msg.guide_spec === 'object') {
        ev.onGuideSpec?.(msg.guide_spec);
      }
      if (Array.isArray(msg.evidence)) ev.onEvidence?.(msg.evidence);
      if (msg.step) ev.onStep(msg.step);
      else if (typeof msg.delta === 'string') {
        streamed += msg.delta;
        ev.onDelta?.(msg.delta);
      } else if (typeof msg.replace_text === 'string') {
        streamed = msg.replace_text;
        deliveredFinal = msg.replace_text.length > 0;
        if (ev.onReplace) ev.onReplace(msg.replace_text, msg.unverified ?? []);
        else if (msg.replace_text.length > 0) ev.onText(msg.replace_text, msg.unverified ?? []);
      } else if (typeof msg.text === 'string') {
        deliveredFinal = true;
        ev.onText(msg.text, msg.unverified ?? []);
      } else if (msg.error) {
        const retry=msg.retryAfterSec ?? msg.retry_in_sec;
        const code=msg.error==='unavailable' && msg.reason==='model_out_of_credit' ? msg.reason : String(msg.error);
        if (Number.isFinite(retry)) ev.onError(code,retry);
        else ev.onError(code);
      }
      else if (msg.done) {
        if (!ev.onDelta && !deliveredFinal && streamed) {
          deliveredFinal = true;
          ev.onText(streamed, []);
        }
        ev.onDone?.();
      }
    }
  }
}

export interface ByokReviewEvents {
  onStep: (step: ToolStep) => void;
  onReady: (state: Extract<ReviewState, { status: 'ready' }>) => void;
  onError: (code: string) => void;
  onDone?: () => void;
}

/**
 * Run a stateless deep review over SSE using the user's own allowlisted BYOK API key
 * (`X-Byok-Api-Key` + `X-Byok-Provider` + `X-Byok-Model`, or legacy `X-DeepSeek-Api-Key`).
 * The result stays strictly in the user's browser and is never written to server storage.
 */
export async function startReviewByok(
  matchId: string,
  body: { hero: string; lang: string },
  apiKey: string,
  ev: ByokReviewEvents,
  signal?: AbortSignal,
): Promise<void> {
  const cfgHdrs = byokHeaders();
  const authHdrs = Object.keys(cfgHdrs).length > 0 && (cfgHdrs[BYOK_HEADER] === apiKey || cfgHdrs[BYOK_KEY_HEADER] === apiKey)
    ? cfgHdrs
    : { [BYOK_HEADER]: apiKey };
  const res = await runtimeFetch(`/api/agent/${enc(matchId)}/review/byok`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders(), ...anonHeaders(), ...authHdrs },
    body: JSON.stringify({
      hero: body.hero,
      lang: body.lang,
    }),
    signal,
  });
  if (!res.ok || !res.body) {
    const b = await res.json().catch(() => ({}));
    throw new AgentApiError(b.code ?? 'failed', res.status, b.retryAfterSec);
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
      if (msg.step) ev.onStep(msg.step);
      else if (msg.status === 'ready' && msg.review) ev.onReady({ ...msg, byok: true });
      else if (msg.error) ev.onError(String(msg.error));
      else if (msg.done) ev.onDone?.();
    }
  }
}

/** One chat turn about a match. Automatically falls back without BYOK header if server returns 501 byok_not_enabled. */
export async function askAgent(
  matchId: string,
  body: {
    hero: string;
    lang: string;
    coach?: string;
    question: string;
    history: ChatTurn[];
    playhead?: { time: number; focus: string };
    resolve_replay_time?: boolean;
    model?: string;
    byok_review?: DeepReview;
    byok_review_sig?: string;
  },
  ev: ChatEvents,
  signal?: AbortSignal,
  opts?: { allowByok?: boolean },
): Promise<void> {
  const extra = opts?.allowByok === false ? {} : byokHeaders();
  let res = await runtimeFetch(`/api/agent/${enc(matchId)}/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...internalHeaders(), ...(Object.keys(extra).length > 0 ? anonHeaders() : {}), ...extra },
    body: JSON.stringify(body),
    signal,
  });
  if (res.status === 501 && Object.keys(extra).length > 0) {
    const errBody = await res.clone().json().catch(() => ({}));
    if (errBody?.code === 'byok_not_enabled') {
      res = await runtimeFetch(`/api/agent/${enc(matchId)}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...internalHeaders() },
        body: JSON.stringify(body),
        signal,
      });
    }
  }
  return readChatStream(res, ev);
}
