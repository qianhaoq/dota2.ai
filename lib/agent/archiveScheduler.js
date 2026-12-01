/**
 * Proactive pre-expiration replay archive scheduler (Phase 4.2).
 *
 * Prevents future `replay_gone` on active users' recent matches (within Valve's
 * 14-day TTL) and warms cached traces for `PlayerTrends` cold-start (< 3 games).
 *
 * Key invariants:
 * - Strictly non-blocking: `scheduleForAccount()` never delays or throws into HTTP callers.
 * - Isolated UTC-daily budget (`dailyMax`, default 25): NEVER steals from live `AGENT_PARSE_DAILY_MAX`.
 * - Deduplicated per account (`minIntervalMs`, default 30m) and sequential low-priority queue.
 * - Unknown is not false: matches with missing/invalid `start_time` are skipped rather than assumed fresh.
 */
import { parseAccountId } from './recent.js';
import { utcDay } from './sharedDailyCap.js';

export const DEFAULT_PREARCHIVE_DAILY_MAX = 25;
export const DEFAULT_PREARCHIVE_MAX_AGE_DAYS = 10;
export const DEFAULT_PREARCHIVE_MAX_PER_ACCOUNT = 5;
export const DEFAULT_PREARCHIVE_MIN_INTERVAL_MS = 30 * 60_000;
export const DEFAULT_PREARCHIVE_WAIT_TIMEOUT_MS = 15 * 60_000;
export const DEFAULT_PREARCHIVE_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_PREARCHIVE_MAX_PENDING_ACCOUNTS = 20;

const MATCH_ID_RE = /^[1-9]\d{0,12}$/;
const ANONYMOUS_ACCOUNT_ID = 4294967295;
const MAX_TRACKED_ACCOUNTS = 1000;
const FUTURE_SKEW_SEC = 3600;

function sleepAbortable(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * @param {{
 *   service: {
 *     availability?: (matchId: string) => Promise<any>,
 *     prepare: (matchId: string, opts?: { admit?: () => any }) => Promise<any>,
 *     waitForParse?: (matchId: string, opts?: { timeoutMs?: number, pollMs?: number, signal?: AbortSignal }) => Promise<any>,
 *   },
 *   recent?: { get: (accountId: number) => Promise<{ matches?: any[] }> } | null,
 *   traces?: { has?: (matchId: string) => Promise<boolean>, get?: (matchId: string) => Promise<any> } | null,
 *   dailyMax?: number,
 *   maxAgeDays?: number,
 *   maxPerAccount?: number,
 *   minIntervalMs?: number,
 *   parseWaitTimeoutMs?: number,
 *   pollIntervalMs?: number,
 *   maxPendingAccounts?: number,
 *   dailyCap?: { full?: (k?: string) => boolean, tryConsume: (k?: string) => any, isAsync?: boolean } | null,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 * }} deps
 */
export function createArchiveScheduler({
  service,
  recent = null,
  traces = null,
  dailyMax = DEFAULT_PREARCHIVE_DAILY_MAX,
  maxAgeDays = DEFAULT_PREARCHIVE_MAX_AGE_DAYS,
  maxPerAccount = DEFAULT_PREARCHIVE_MAX_PER_ACCOUNT,
  minIntervalMs = DEFAULT_PREARCHIVE_MIN_INTERVAL_MS,
  parseWaitTimeoutMs = DEFAULT_PREARCHIVE_WAIT_TIMEOUT_MS,
  pollIntervalMs = DEFAULT_PREARCHIVE_POLL_INTERVAL_MS,
  maxPendingAccounts = DEFAULT_PREARCHIVE_MAX_PENDING_ACCOUNTS,
  dailyCap = null,
  now = () => Date.now(),
  log = () => {},
} = {}) {
  const capLimit = Number.isFinite(dailyMax) && dailyMax > 0 ? Math.floor(dailyMax) : DEFAULT_PREARCHIVE_DAILY_MAX;
  const ageWindowSec = (Number.isFinite(maxAgeDays) && maxAgeDays > 0 ? maxAgeDays : DEFAULT_PREARCHIVE_MAX_AGE_DAYS) * 86_400;
  const perAccountLimit = Number.isFinite(maxPerAccount) && maxPerAccount > 0 ? Math.floor(maxPerAccount) : DEFAULT_PREARCHIVE_MAX_PER_ACCOUNT;
  const cooldownMs = Number.isFinite(minIntervalMs) && minIntervalMs >= 0 ? minIntervalMs : DEFAULT_PREARCHIVE_MIN_INTERVAL_MS;
  const waitTimeoutMs = Number.isFinite(parseWaitTimeoutMs) && parseWaitTimeoutMs > 0 ? parseWaitTimeoutMs : DEFAULT_PREARCHIVE_WAIT_TIMEOUT_MS;
  const pollMs = Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : DEFAULT_PREARCHIVE_POLL_INTERVAL_MS;
  const pendingAccountCap = Number.isFinite(maxPendingAccounts) && maxPendingAccounts > 0 ? Math.floor(maxPendingAccounts) : DEFAULT_PREARCHIVE_MAX_PENDING_ACCOUNTS;

  /** @type {Map<number, number>} */
  const accountLastRun = new Map();
  /** @type {Set<number>} */
  const activeAccounts = new Set();
  /** @type {Set<string>} */
  const inFlightMatches = new Set();

  let localBudget = { day: '', used: 0 };
  let stopped = false;
  const stopController = new AbortController();
  let queue = Promise.resolve();

  const syncDay = () => {
    const day = utcDay(now());
    if (localBudget.day !== day) localBudget = { day, used: 0 };
    return day;
  };

  const isDailyExhausted = () => {
    syncDay();
    if (localBudget.used >= capLimit) return true;
    if (dailyCap?.full?.('all')) return true;
    return false;
  };

  async function consumeDailySlot() {
    syncDay();
    if (localBudget.used >= capLimit) return false;
    if (dailyCap) {
      try {
        const res = dailyCap.isAsync ? await dailyCap.tryConsume('all') : dailyCap.tryConsume('all');
        if (!res?.ok) return false;
      } catch {
        return false;
      }
    }
    localBudget.used += 1;
    return true;
  }

  async function hasCachedTrace(matchId) {
    if (!traces) return false;
    try {
      if (typeof traces.has === 'function') return Boolean(await traces.has(matchId));
      if (typeof traces.get === 'function') return Boolean(await traces.get(matchId));
    } catch {
      return false;
    }
    return false;
  }

  function isEligibleByAge(matchRow, nowSec) {
    const startTime = Number(matchRow?.start_time);
    if (!Number.isFinite(startTime) || startTime <= 0) return false;
    if (startTime > nowSec + FUTURE_SKEW_SEC) return false;
    const ageSec = nowSec - startTime;
    return ageSec < ageWindowSec;
  }

  async function waitForParseCompletion(matchId) {
    if (stopped || stopController.signal.aborted) return;
    if (typeof service.waitForParse === 'function') {
      const outcome = await service.waitForParse(matchId, {
        timeoutMs: waitTimeoutMs,
        pollMs,
        signal: stopController.signal,
      });
      if (outcome?.status === 'timeout') {
        log(`prearchive wait timed out match=${matchId}`);
      }
      return;
    }
    if (typeof service.availability !== 'function') return;
    const deadline = Date.now() + waitTimeoutMs;
    while (!stopped && !stopController.signal.aborted && Date.now() < deadline) {
      let avail = null;
      try {
        avail = await service.availability(matchId);
      } catch {
        return;
      }
      if (!avail || (avail.trace && !avail.trace_outdated) || avail.parse?.status !== 'running') {
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleepAbortable(Math.min(pollMs, remaining), stopController.signal);
    }
    if (!stopped && !stopController.signal.aborted) {
      log(`prearchive wait timed out match=${matchId}`);
    }
  }

  async function processAccount(accountId, preloadedMatches) {
    if (stopped || !service || typeof service.prepare !== 'function') return { queued: 0 };
    if (isDailyExhausted()) return { queued: 0 };

    let matches = Array.isArray(preloadedMatches) ? preloadedMatches : null;
    if (!matches) {
      if (!recent || typeof recent.get !== 'function') return { queued: 0 };
      try {
        const data = await recent.get(accountId);
        matches = Array.isArray(data?.matches) ? data.matches : [];
      } catch (err) {
        log(`recent lookup skipped account=${accountId} (${err?.name ?? 'error'})`);
        return { queued: 0 };
      }
    }
    if (stopped || !matches.length) return { queued: 0 };

    const nowSec = Math.floor(now() / 1000);
    const seen = new Set();
    const candidates = [];
    for (const row of matches) {
      const id = String(row?.match_id ?? '').trim();
      if (!MATCH_ID_RE.test(id) || seen.has(id) || inFlightMatches.has(id)) continue;
      if (!isEligibleByAge(row, nowSec)) continue;
      seen.add(id);
      candidates.push(id);
    }

    let queued = 0;
    for (const matchId of candidates) {
      if (stopped || queued >= perAccountLimit || isDailyExhausted()) break;
      if (inFlightMatches.has(matchId)) continue;
      inFlightMatches.add(matchId);
      try {
        if (await hasCachedTrace(matchId)) continue;

        if (typeof service.availability === 'function') {
          let avail = null;
          try {
            avail = await service.availability(matchId);
          } catch (err) {
            log(`match availability failed match=${matchId} (${err?.name ?? 'error'})`);
            continue;
          }
          if (avail) {
            if (avail.trace && !avail.trace_outdated) continue;
            if (avail.can_parse === false) break;
            if (avail.parse?.status === 'running') continue;
            if (avail.parse?.status === 'failed' && (avail.parse.final === true || (Number(avail.parse.retry_in_sec) > 0))) {
              continue;
            }
          }
        }

        if (stopped || isDailyExhausted()) break;

        let admitCalled = false;
        let refusedByCap = false;
        const admit = async () => {
          admitCalled = true;
          const ok = await consumeDailySlot();
          if (!ok) {
            refusedByCap = true;
            return { status: 503, body: { code: 'prearchive_daily_cap', error: 'Pre-archive daily cap reached' } };
          }
          return null;
        };

        const res = await service.prepare(matchId, { admit });
        if (refusedByCap || res?.status === 'refused') break;
        if (res?.status === 'unavailable') break;
        if (!admitCalled && res?.status === 'running') {
          const ok = await consumeDailySlot();
          if (!ok) break;
        }
        if (res?.status === 'running') {
          queued += 1;
          log(`queued match=${matchId} account=${accountId} (${queued}/${perAccountLimit}, daily=${localBudget.used}/${capLimit})`);
          await waitForParseCompletion(matchId);
        }
      } catch (err) {
        log(`prearchive match=${matchId} skipped (${err?.name ?? 'error'})`);
      } finally {
        inFlightMatches.delete(matchId);
      }
    }
    return { queued };
  }

  /**
   * Non-blocking background pre-archival trigger for an active user account.
   * Safe to invoke from read routes without awaiting; never throws.
   * @param {number | string} rawAccountId
   * @param {{ recentMatches?: any[] }} [opts]
   */
  function scheduleForAccount(rawAccountId, opts = {}) {
    if (stopped) return { scheduled: false, reason: 'stopped' };
    const accountId = parseAccountId(rawAccountId);
    if (accountId == null || accountId >= ANONYMOUS_ACCOUNT_ID) {
      return { scheduled: false, reason: 'invalid_account' };
    }
    if (!service || typeof service.prepare !== 'function') {
      return { scheduled: false, reason: 'unconfigured' };
    }
    if (isDailyExhausted()) {
      return { scheduled: false, reason: 'daily_cap' };
    }
    if (activeAccounts.has(accountId)) {
      return { scheduled: false, reason: 'in_flight' };
    }
    if (activeAccounts.size >= pendingAccountCap) {
      return { scheduled: false, reason: 'queue_full' };
    }
    const t = now();
    const lastAt = accountLastRun.get(accountId);
    if (lastAt != null && t - lastAt < cooldownMs) {
      return { scheduled: false, reason: 'cooldown' };
    }

    activeAccounts.add(accountId);
    accountLastRun.set(accountId, t);
    while (accountLastRun.size > MAX_TRACKED_ACCOUNTS) {
      accountLastRun.delete(accountLastRun.keys().next().value);
    }

    const preloaded = Array.isArray(opts?.recentMatches) ? opts.recentMatches : null;
    queue = queue
      .catch(() => {})
      .then(() => processAccount(accountId, preloaded))
      .catch(() => {})
      .finally(() => {
        activeAccounts.delete(accountId);
      });

    return { scheduled: true };
  }

  function drain() {
    return queue.then(() => undefined, () => undefined);
  }

  function stop() {
    stopped = true;
    stopController.abort();
  }

  function snapshot() {
    const day = syncDay();
    return {
      day,
      used: localBudget.used,
      dailyMax: capLimit,
      activeAccounts: activeAccounts.size,
      stopped,
    };
  }

  return {
    scheduleForAccount,
    drain,
    stop,
    snapshot,
  };
}
