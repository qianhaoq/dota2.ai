import { AgentApiError } from '../agent/api';
import { runtimeFetch } from '../runtime/dota2aiRuntime';
import type { Lang } from '../coach/ui';
import { heroFor, type heroes, type Move, type stages } from './guide';

export type Hero = typeof heroes[number];
export type Stage = keyof typeof stages;
export type View = 'guide' | 'points' | 'ask' | 'review' | 'updates';
export interface Timed { time: number; name: string }
export interface BossLog { boss: string; dealt: number | null; taken: number | null; deaths: number[] | null }
export interface Player {
  hero: string; level: number | null; deaths: number | null; spent: number | null;
  items: string[] | null; itemKeys?: (string | null)[] | null; skills: (string | null)[] | null;
  fights: BossLog[] | null; purchases: Timed[] | null; souvenirs: (Timed & { key: string })[] | null;
  boxDamage?: number | null; clownDamage?: number | null;
}
export interface MidwayMatch {
  id: string; win: boolean | null; duration: number | null; parsed: boolean | null; difficulty: string | null;
  players: Player[]; canSupplement: boolean;
  replay_trace?: MidwayTraceResponse | null;
}
export interface Run {
  id: string | null; notes: string; stage: Stage | null; difficulty: string | null; souvenirs: boolean;
  move?: Move | null; room?: string; boss?: string | null; attack?: string | null;
}
export type Source<T> = { data: T; checked: string; stale: boolean };
export interface Picks { total: number; picks: { key: string; runs: number }[] }
export interface Sample { since: string; updated: string; opening: Picks | null; final: Picks | null }
/** One hero's N5-only sample: runs and wins of the hero, and of each opening souvenir with enough runs. */
export interface N5Sample {
  since: string; updated: string; runs: number; wins: number;
  opening: { total: number; rows: { key: string; runs: number; wins: number }[] } | null;
}
/** The N5-only table of all heroes: per hero, its N5 runs and wins (the rate of the teams that had it). */
export interface N5Heroes { since: string; updated: string; runs: number; heroes: Record<string, { runs: number; wins: number }> }
export interface Article { title: string; date: string; url: string }
export interface Clear { id: string; start: number; duration: number; items: string[] | null }
export interface Updates {
  hero: string; stats: Source<Sample> | null; valve: Source<Article[]> | null; guides: Source<Article[]> | null;
  /** Absent from a host that predates it: read as "none here". */
  n5?: Source<N5Sample> | null;
  basics: Source<Article[]> | null; puppetVideos: Source<Article[]> | null;
  videos: Source<Article[]> | null; clears: Source<Clear[]> | null; canSearch: boolean;
}

async function request<T>(url: string, signal: AbortSignal, body?: object): Promise<T> {
  const res = await runtimeFetch(url, body ? {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : { signal });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new AgentApiError(data?.code ?? 'unavailable', res.status, data?.retryAfterSec);
  return data as T;
}

/** `n5: null` is "not readable now"; a host without the route answers with an error, read the same way by the caller. */
export function getN5Heroes(signal: AbortSignal) {
  return request<{ n5: Source<N5Heroes> | null }>('/api/pve/n5/heroes', signal);
}

export interface GuideSpecOpening {
  key: string;
  icon: string;
  name: string;
  badge: 'best' | 'alt' | 'pick' | 'avoid';
  win_pct: number | null;
  runs: number | null;
  note: string;
}

export interface GuideSpecAvoid {
  key?: string;
  icon?: string;
  title: string;
  reason: string;
}

export interface GuideSpecBuildItem {
  item_key: string;
  icon: string;
  name: string;
  sockets: number | null;
  is_antique: boolean;
  parts: string[] | null;
  pick_pct: number | null;
  win_pct: number | null;
  role: string;
  augments: { label: string; tier: 'legendary' | 'rare' | 'core' | 'warn' }[];
  tip: string;
}

export interface GuideSpec {
  verdict: string;
  openings: GuideSpecOpening[];
  avoid: GuideSpecAvoid[];
  build: GuideSpecBuildItem[];
  socket_tools: { tool: string; action: string }[];
  skills: {
    max_order: { id: number; slot: number; name: string; icon: string }[];
    early_6: { level: number; id: number; slot: number; name: string; icon: string }[];
    early_buys: string[];
    shard_scepter: string;
    top_augments: { name: string; value: string }[];
  };
  exchange: {
    budget_title: string;
    tracks: string[];
    survival_alt: string;
  };
  boss_rules: { cue: string; action: string; danger: 'high' | 'med' }[];
}

export interface CachedGuidePayload {
  cached: true;
  version: number;
  hero: string;
  lang: Lang;
  text: string;
  guide_spec?: GuideSpec | null;
  evidence: { kind: 'match' | 'community' | 'reported' | 'sample' | 'guide'; label: string; detail: string }[];
  generated_at: string | null;
  turn_manifest?: string;
}

/** Read-only peek at the cached default Agent guide for `(hero, lang)` — zero LLM spend. */
export async function getCachedGuide(key: string, lang: Lang, signal: AbortSignal): Promise<CachedGuidePayload | null> {
  try {
    const res = await request<{ status: 'hit'; guide: CachedGuidePayload } | { status: 'miss' }>(
      '/api/pve/guide/' + encodeURIComponent(key) + '?lang=' + lang,
      signal,
    );
    return res.status === 'hit' ? res.guide : null;
  } catch {
    return null;
  }
}

export function getUpdates(key: string, lang: Lang, signal: AbortSignal, discover = false) {
  return request<Updates>('/api/pve/updates/' + encodeURIComponent(key) + '?lang=' + lang, signal, discover ? {} : undefined);
}

export async function getRun(id: string, lang: Lang, signal: AbortSignal, souvenirs = false) {
  const path = '/api/pve/matches/' + encodeURIComponent(id) + '?lang=' + lang;
  const match = await request<MidwayMatch>(path + (souvenirs ? '&souvenirs=1' : ''), signal);
  if (match.id !== id || match.players?.length !== 4 || !match.players.every(p => heroFor(p.hero))) {
    throw new AgentApiError('match_unavailable', 502);
  }
  return match;
}

export function requestParse(id: string, lang: Lang, signal: AbortSignal) {
  return request<{ status: string; retryAfterSec: number | null }>(
    '/api/review/' + encodeURIComponent(id) + '/parse-request', signal, { lang });
}

export interface MidwayTraceDeath {
  t: number;
  clock: string;
  boss: string | null;
  boss_name: string | null;
  killer: string | null;
  killer_label?: string | null;
  fatal_ability: string | null;
  fatal_ability_label?: string | null;
  lethal_damage: number | null;
  damage_type: string | null;
  pre_death_hp: number | null;
  pre_death_max_hp: number | null;
  ready_defensive_items: { key: string; name: string }[] | null;
  state_sample_gap_sec: number | null;
}

export interface MidwayTraceTeamBoss {
  boss: string;
  boss_name: string;
  contact_clock: string | null;
  killed: boolean;
  duration_sec: number | null;
  team_deaths: number | null;
}

export interface MidwayTraceTeamHero {
  slot: number | null;
  hero: string;
  hero_name: string;
  role: string | null;
  total_boss_damage_dealt: number | null;
  observed_boss_damage_dealt?: number | null;
  boss_damage_fights_observed?: number | null;
  boss_fights_total?: number;
  boss_damage_share_pct: number | null;
  total_boss_damage_taken: number | null;
  observed_boss_damage_taken?: number | null;
  total_deaths: number | null;
  ready_saves_telemetry_complete?: boolean | null;
  deaths_with_ready_unused_save: number | null;
  observed_deaths_with_ready_unused_save?: number | null;
  defensive_activations: number | null;
  box_damage: number | null;
  clown_damage: number | null;
  has_defensive_save_at_latest_boss: boolean | null;
  held_defensive_saves: string[] | null;
  latest_boss_sockets: {
    boss: string;
    boss_name: string;
    total_items: number;
    sockets_complete?: boolean;
    total_sockets: number | null;
    empty_sockets: number | null;
    observed_empty_sockets?: number | null;
    penalty_count: number | null;
    penalties: string[] | null;
    observed_penalties?: string[] | null;
    items_missing_sockets: number;
  } | null;
}

export interface MidwayTraceTeamAudit {
  team_boss_damage_dealt: number | null;
  observed_team_boss_damage_dealt?: number | null;
  boss_progression: MidwayTraceTeamBoss[];
  heroes: MidwayTraceTeamHero[];
  gaps: string[];
}

export interface MidwayTraceBattle {
  boss: 'pugna' | 'tidehunter' | 'life_stealer' | 'sven' | 'lich' | 'morphling' | 'cogliacci';
  boss_name: string;
  time: number;
  contact_t: number | null;
  end_t: number | null;
  death_t: number | null;
  killed: boolean;
  duration_sec: number | null;
  hp_at_contact: number | null;
  max_hp_at_contact: number | null;
  items: { key: string; label?: string | null; sockets: ({ id?: number; key?: string; rank: number | null; penalty?: number } | null)[] | null }[] | null;
  damage: { source: string | null; label?: string | null; amount: number }[] | null;
  damage_dealt_total: number | null;
  damage_taken_total: number | null;
  used: { time: number; item: string }[] | null;
  deaths_in_fight: number | null;
}

export interface MidwayTraceData {
  schema: string;
  difficulty: number | null;
  difficulty_label: string | null;
  win: boolean | null;
  duration_sec: number | null;
  affix_manager_seen: boolean;
  warnings: string[];
  hero: string | null;
  relics: { key: string; name: string; time: number | null }[];
  unattributable_relics_count: number;
  battles: MidwayTraceBattle[];
  deaths: {
    total_deaths: number;
    deaths_with_pre_death_state: number;
    deaths_with_ready_unused_save: number | null;
    items: MidwayTraceDeath[];
  } | null;
  team_audit?: MidwayTraceTeamAudit | null;
  gaps: string[];
}

export interface MidwayTraceResponse {
  id: string;
  status: 'ready' | 'running' | 'failed' | 'none';
  stage: string | null;
  reason: string | null;
  retry_in_sec: number | null;
  can_parse: boolean;
  can_upload_dem: boolean;
  trace: MidwayTraceData | null;
  by_hero?: Record<string, MidwayTraceData> | null;
}

export async function getMidwayTrace(id: string, hero: string, lang: Lang, signal: AbortSignal): Promise<MidwayTraceResponse | null> {
  try {
    return await request<MidwayTraceResponse>(
      `/api/pve/matches/${encodeURIComponent(id)}/trace?hero=${encodeURIComponent(hero)}&lang=${lang}`,
      signal,
    );
  } catch {
    return null;
  }
}

export function prepareMidwayTrace(id: string, lang: Lang, signal: AbortSignal) {
  return request<{ status: string; stage?: string | null; reason?: string | null; retry_in_sec?: number | null }>(
    `/api/pve/matches/${encodeURIComponent(id)}/prepare`,
    signal,
    { lang },
  );
}

export function createMidwayUploadUrl(id: string, bytes: number, lang: Lang, signal: AbortSignal) {
  return request<{ status: string; upload_url?: string; upload_key?: string; max_bytes?: number }>(
    `/api/pve/matches/${encodeURIComponent(id)}/upload-url`,
    signal,
    { bytes, lang },
  );
}

export function prepareMidwayUploaded(id: string, uploadKey: string, lang: Lang, signal: AbortSignal) {
  return request<{ status: string; reason?: string | null }>(
    `/api/pve/matches/${encodeURIComponent(id)}/prepare-uploaded`,
    signal,
    { upload_key: uploadKey, lang },
  );
}
