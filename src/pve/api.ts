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
  items: string[] | null; skills: (string | null)[] | null;
  fights: BossLog[] | null; purchases: Timed[] | null; souvenirs: (Timed & { key: string })[] | null;
  boxDamage?: number | null; clownDamage?: number | null;
}
export interface MidwayMatch {
  id: string; win: boolean | null; duration: number | null; parsed: boolean | null; difficulty: 'N5' | null;
  players: Player[]; canSupplement: boolean;
}
export interface Run {
  id: string | null; notes: string; stage: Stage | null; difficulty: string | null; souvenirs: boolean;
  move?: Move | null; room?: string; boss?: string | null; attack?: string | null;
}
export type Source<T> = { data: T; checked: string; stale: boolean };
export interface Picks { total: number; picks: { key: string; runs: number }[] }
export interface Sample { since: string; updated: string; opening: Picks | null; final: Picks | null }
export interface Article { title: string; date: string; url: string }
export interface Clear { id: string; start: number; duration: number; items: string[] | null }
export interface Updates {
  hero: string; stats: Source<Sample> | null; valve: Source<Article[]> | null; guides: Source<Article[]> | null;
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
