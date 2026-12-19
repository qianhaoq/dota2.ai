import { useEffect, useSyncExternalStore } from 'react';
import { runtimeFetch, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { useUserState } from '../user/userStore';
import { heroFor } from './guide';

/** One event run of the bound account, as the public list gives it. No difficulty: the list has none. */
export interface MyRun {
  id: string; hero: string; start: number; duration: number | null; won: boolean | null;
  deaths: number | null; party: number | null; left: boolean | null;
}
export interface HeroRuns {
  runs: number; wins: number; losses: number; unknown: number; last: number | null;
  last_win: string | null; last_loss: string | null; first_win: number | null;
}
export interface MyRuns {
  runs: MyRun[]; heroes: Record<string, HeroRuns>;
  totals: { runs: number; wins: number; losses: number; unknown: number };
  empty_hint: string | null; checked: string;
}
export type RunsState =
  | { status: 'none' }
  | { status: 'loading' }
  | { status: 'ready'; data: MyRuns }
  | { status: 'error'; code: string };

const NONE: RunsState = { status: 'none' };
const LOADING: RunsState = { status: 'loading' };
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const idOrNull = (v: unknown) => v === null || (typeof v === 'string' && /^\d{1,20}$/.test(v));

/** A host that does not serve the list (an older site, a DSH build) must read as "unavailable", never as an empty history. */
export function parseMyRuns(data: unknown): MyRuns | null {
  const d = data as MyRuns | null;
  if (!d || !Array.isArray(d.runs) || !d.heroes || typeof d.heroes !== 'object' || !d.totals) return null;
  const runs = d.runs.every(r => r && typeof r.id === 'string' && /^\d{1,20}$/.test(r.id) && heroFor(r.hero)
    && Number.isInteger(r.start) && (r.duration === null || count(r.duration)) && (r.won === null || typeof r.won === 'boolean')
    && (r.deaths === null || count(r.deaths)));
  const heroes = Object.entries(d.heroes).every(([key, h]) => heroFor(key) && h && count(h.runs) && count(h.wins)
    && count(h.losses) && count(h.unknown) && idOrNull(h.last_win) && idOrNull(h.last_loss));
  const totals = count(d.totals.runs) && count(d.totals.wins) && count(d.totals.losses) && count(d.totals.unknown);
  return runs && heroes && totals ? d : null;
}

// One read per account for the whole page: the roster and the review tab show the same list.
const TTL = 60_000;
const store = new Map<string, { at: number; state: RunsState }>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };

async function load(accountId: string) {
  const at = Date.now();
  store.set(accountId, { at, state: LOADING });
  emit();
  let state: RunsState;
  try {
    const res = await runtimeFetch('/api/pve/players/' + encodeURIComponent(accountId) + '/runs');
    const body = await res.json().catch(() => null);
    const data = res.ok ? parseMyRuns(body) : null;
    state = data ? { status: 'ready', data }
      : { status: 'error', code: res.status === 429 ? 'rate_limited' : typeof body?.code === 'string' && !res.ok ? body.code : 'runs_unavailable' };
  } catch {
    state = { status: 'error', code: 'runs_unavailable' };
  }
  // A newer read of the same account (a refresh) owns the entry.
  if (store.get(accountId)?.at === at) {
    store.set(accountId, { at, state });
    emit();
  }
}

/**
 * Whether this surface can list a player's runs at all. The desktop panel's local host does not serve the list yet,
 * so the block and the roster tally stay out of it rather than showing an error to everyone with an account.
 */
export function useRunsSupported(): boolean {
  return useDota2AiRuntime().surface !== 'dsh';
}

/** The account whose runs the page reads: the primary one bound on this device, where the list is served. */
export function useRunsAccount(): string | null {
  const supported = useRunsSupported();
  const id = useUserState().primaryAccountId;
  return supported ? id : null;
}

/** Ask again now, e.g. after a run just finished. */
export function refreshMyRuns(accountId: string | null) {
  if (accountId) void load(accountId);
}

/** The bound account's event runs. `none` while no account is bound. */
export function useMyRuns(accountId: string | null): RunsState {
  const state = useSyncExternalStore(subscribe, () => (accountId ? store.get(accountId)?.state ?? NONE : NONE), () => NONE);
  useEffect(() => {
    if (!accountId) return;
    const hit = store.get(accountId);
    if (!hit || (hit.state.status !== 'loading' && Date.now() - hit.at > TTL)) void load(accountId);
  }, [accountId]);
  return accountId && state.status === 'none' ? LOADING : state;
}

/** Heroes played and not won yet, most tried first. A run with no result is not a loss. */
export function unbeaten(data: MyRuns): { key: string; row: HeroRuns }[] {
  return Object.entries(data.heroes)
    .filter(([, row]) => row.wins === 0 && row.losses > 0)
    .map(([key, row]) => ({ key, row }))
    .sort((a, b) => b.row.losses - a.row.losses || (b.row.last ?? 0) - (a.row.last ?? 0) || a.key.localeCompare(b.key));
}

/** For tests: forget what was read. */
export function resetMyRunsForTests() {
  store.clear();
  emit();
}
