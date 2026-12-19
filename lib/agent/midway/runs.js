/**
 * "My runs": the event runs a public account has on OpenDota, for the Midway page.
 *
 * One upstream call lists them all (hero, result, length, deaths). Nothing here stores or logs an account:
 * the cache lives in memory for a minute, like the home page's recent list.
 *
 * What the list is not:
 * - It has no difficulty. A win is a win at a difficulty nobody published, so it never marks an N5 clear.
 * - A row is "event mode, in the event's window, with an event hero". Mode 19 and lobby 12 are shared by other
 *   events, and the row has neither four players nor the souvenir slot `isMidwayMatch` reads, so a run is checked
 *   in full only when it is opened.
 * - A field the source left out stays unknown (null). An unknown result is counted as neither a win nor a loss.
 */
import { book } from './data.js';
import { EVENT_START } from './identity.js';

/** How many runs are listed. The counts per hero are over all of them, however many there are. */
export const MAX_RUNS = 400;
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

/**
 * @param {unknown} rows OpenDota `/players/:id/matches` rows.
 * @returns {{ id: string, hero: string, start: number, duration: number | null, won: boolean | null,
 *   deaths: number | null, party: number | null, left: boolean | null }[]} newest first
 */
export function shapeRuns(rows) {
  const seen = new Set();
  const runs = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!Number.isSafeInteger(r?.match_id) || r.match_id <= 0 || seen.has(r.match_id)) continue;
    if (r.game_mode !== 19 || r.lobby_type !== 12) continue;
    if (!Number.isInteger(r.start_time) || r.start_time < EVENT_START) continue;
    const hero = book.heroById(r.hero_id);
    if (!hero) continue;
    seen.add(r.match_id);
    const seat = Number.isInteger(r.player_slot) ? r.player_slot < 128 : null;
    runs.push({
      id: String(r.match_id),
      hero: hero.key,
      start: r.start_time,
      duration: count(r.duration),
      won: typeof r.radiant_win === 'boolean' && seat != null ? r.radiant_win === seat : null,
      deaths: count(r.deaths),
      party: Number.isInteger(r.party_size) && r.party_size >= 1 && r.party_size <= 4 ? r.party_size : null,
      // 0 is "stayed to the end"; anything else is a disconnect or an abandon. Absent stays unknown.
      left: Number.isInteger(r.leaver_status) ? r.leaver_status !== 0 : null,
    });
  }
  return runs.sort((a, b) => b.start - a.start || Number(b.id) - Number(a.id));
}

/**
 * Per hero: how many runs, how many won and lost, and the newest of each. `first_win` is how many runs it took
 * to get the first win (null while there is none), so a page can tell "six tries, still none" from "won on the sixth".
 * @param {ReturnType<typeof shapeRuns>} runs
 * @returns {{
 *   heroes: Record<string, { runs: number, wins: number, losses: number, unknown: number, last: number | null,
 *     last_win: string | null, last_loss: string | null, first_win: number | null }>,
 *   totals: { runs: number, wins: number, losses: number, unknown: number },
 * }}
 */
export function summarizeRuns(runs) {
  /** @type {ReturnType<typeof summarizeRuns>['heroes']} */
  const heroes = {};
  const oldestFirst = [...runs].sort((a, b) => a.start - b.start || Number(a.id) - Number(b.id));
  for (const run of oldestFirst) {
    const h = heroes[run.hero] ??= {
      runs: 0, wins: 0, losses: 0, unknown: 0, last: null, last_win: null, last_loss: null, first_win: null,
    };
    h.runs += 1;
    if (run.won === true) {
      h.wins += 1;
      h.last_win = run.id;
      h.first_win ??= h.runs;
    } else if (run.won === false) {
      h.losses += 1;
      h.last_loss = run.id;
    } else h.unknown += 1;
    h.last = run.start;
  }
  const totals = { runs: runs.length, wins: 0, losses: 0, unknown: 0 };
  for (const h of Object.values(heroes)) {
    totals.wins += h.wins;
    totals.losses += h.losses;
    totals.unknown += h.unknown;
  }
  return { heroes, totals };
}

/** A 32-bit Steam account id as a string of digits, or null. */
export function runsAccountId(raw) {
  const s = String(raw ?? '');
  if (!/^[1-9]\d{0,9}$/.test(s)) return null;
  return Number(s) <= 2 ** 32 - 1 ? s : null;
}

/** Whole days from the event's start to now, plus one: the `date` window asked of the source. */
export const eventDays = (nowMs) => Math.max(1, Math.ceil((nowMs / 1000 - EVENT_START) / 86_400) + 1);

/**
 * @param {{
 *   fetchPlayerMatches: ((accountId: string, opts: { days: number, signal?: AbortSignal }) => Promise<unknown>) | null,
 *   ttlMs?: number, now?: () => number, max?: number,
 * }} deps
 */
export function createRunsReader({ fetchPlayerMatches, ttlMs = 60_000, now = Date.now, max = 300 }) {
  const cache = new Map(); // account id -> { at, value: Promise }
  return async function readRuns(rawAccountId, { signal } = {}) {
    const accountId = runsAccountId(rawAccountId);
    if (!accountId) return { error: 'invalid_account' };
    if (typeof fetchPlayerMatches !== 'function') return { error: 'runs_unavailable' };
    const hit = cache.get(accountId);
    let value = hit && now() - hit.at < ttlMs ? hit.value : null;
    if (!value) {
      // The request that started the read may go away; the read is shared, so it is never tied to one caller's signal.
      value = Promise.resolve().then(() => fetchPlayerMatches(accountId, { days: eventDays(now()) })).then((rows) => {
        if (!Array.isArray(rows)) throw new Error('runs: the source gave no list');
        const runs = shapeRuns(rows);
        return {
          // The counts read every run. Only the list is capped, newest first: a win older than the listed rows
          // still counts, so a hero is never "not won yet" because of where the list was cut.
          runs: runs.slice(0, MAX_RUNS),
          ...summarizeRuns(runs),
          // An empty list is a private profile or a player with no event games: the source does not say which.
          empty_hint: runs.length ? null : 'private_or_no_runs',
          checked: new Date(now()).toISOString(),
        };
      });
      cache.set(accountId, { at: now(), value });
      if (cache.size > max) cache.delete(cache.keys().next().value);
      value.catch(() => { if (cache.get(accountId)?.value === value) cache.delete(accountId); }); // never keep a failure
    }
    try {
      const data = await value;
      signal?.throwIfAborted();
      return { data };
    } catch (error) {
      signal?.throwIfAborted();
      return { error: error?.status === 429 ? 'runs_busy' : 'runs_unavailable' };
    }
  };
}
