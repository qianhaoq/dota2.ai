/**
 * How much credit the model account has left, read with the key a run would spend from — so a bulk run from a
 * developer's machine (scripts/probe-chat.mjs) stops before it takes the account to zero.
 *
 * Why: a developer's key and the site's key can bill one account, and a different key says nothing about that. On
 * 2026-11-25 the probe runs emptied the account the site runs on, and the site failed a visitor's review until it
 * was topped up. A run now reads the balance before it starts and as it goes, and leaves a floor untouched.
 *
 * DeepSeek only: GET https://api.deepseek.com/user/balance answers
 * { is_available, balance_infos: [{ currency, total_balance, granted_balance, topped_up_balance }] } (checked live
 * 2026-11-25). No other provider's balance endpoint is known here, and a balance that cannot be read is not
 * "enough": the verdict is then "do not go".
 */

/** What a run leaves in the account unless told otherwise, in the account's currency. */
export const DEFAULT_BALANCE_FLOOR = 10;
/** Site-level thresholds (#365): warn in logs before credit runs low; pause new reviews before visitors hit mid-run 402s. */
export const SITE_BALANCE_WARN = 20;
export const SITE_BALANCE_PAUSE = 1;
export const SITE_BALANCE_EVERY_MS = 5 * 60_000;
const BALANCE_URL = { deepseek: 'https://api.deepseek.com/user/balance' };
const TIMEOUT_MS = 15000;

export const hasBalanceEndpoint = (provider) => Boolean(BALANCE_URL[provider]);

/**
 * @param {{ provider: string, apiKey: string, fetchFn?: typeof fetch }} o
 * @returns {Promise<{ known: true, available: boolean, total: number, currency: string } | { known: false, reason: string }>}
 *   total: the largest balance the account holds in one currency (an account can hold more than one). The reason
 *   of an unknown balance never carries the key or the provider's response body.
 */
export async function readBalance({ provider, apiKey, fetchFn = globalThis.fetch }) {
  const url = BALANCE_URL[provider];
  if (!url) return { known: false, reason: `no balance endpoint is known for ${provider}` };
  if (!apiKey) return { known: false, reason: 'no API key' };
  let body;
  try {
    const res = await fetchFn(url, { headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { known: false, reason: `the balance endpoint answered ${res.status}` };
    body = await res.json();
  } catch (e) {
    return { known: false, reason: `the balance endpoint could not be read (${e?.name ?? 'error'})` };
  }
  const held = (Array.isArray(body?.balance_infos) ? body.balance_infos : [])
    .map((b) => ({ currency: String(b?.currency ?? ''), total: Number(b?.total_balance) }))
    .filter((b) => b.currency && Number.isFinite(b.total));
  if (typeof body?.is_available !== 'boolean' || !held.length) return { known: false, reason: 'the balance endpoint answered in a shape not known here' };
  const most = held.reduce((a, b) => (b.total > a.total ? b : a));
  return { known: true, available: body.is_available, total: most.total, currency: most.currency };
}

/**
 * The budget of a script's run on an account whose balance cannot be read (no endpoint known: hasBalanceEndpoint is
 * false) and that the site does not run on. The run's own count stands in for the balance: it starts at
 * floor + budget and loses what the run charges to it (an estimate per call), so the same checks that hold a
 * DeepSeek run to its budget hold this one — by the estimate, which is said (`estimated: true`, currency
 * "estimated"). Never for an account the site bills: there an unknown balance stays "do not go" (readBalance).
 * @param {{ budget: number, floor?: number }} o
 * @returns {{ charge: (amount: number) => void, read: () => Promise<{ known: true, available: true, total: number, currency: 'estimated', estimated: true }> }}
 */
export function estimatedBalance({ budget, floor = 0 }) {
  let spent = 0;
  const cents = (n) => Math.round(n * 100) / 100;
  return {
    charge: (amount) => { if (Number.isFinite(amount) && amount > 0) spent += amount; },
    read: async () => ({ known: true, available: true, total: cents(floor + budget - spent), currency: 'estimated', estimated: true }),
  };
}

/**
 * Whether a run may spend from this account: only with a known balance, an account open for calls, and the floor
 * still under the balance.
 * @returns {{ go: boolean, reason: string }}
 */
export function balanceVerdict(balance, floor = DEFAULT_BALANCE_FLOOR) {
  if (!balance?.known) return { go: false, reason: `the balance is not known: ${balance?.reason ?? 'not read'}` };
  if (!balance.available) return { go: false, reason: 'the account is not open for calls (no credit left)' };
  if (balance.total < floor) return { go: false, reason: `the balance, ${balance.total} ${balance.currency}, is under the floor of ${floor}` };
  return { go: true, reason: `balance ${balance.total} ${balance.currency}, floor ${floor}` };
}

/**
 * Periodic balance monitor for the live server (#365):
 * - Checks offered models that have a balance endpoint (deduplicated by provider + key).
 * - Unknown is NOT empty on the live site: if the balance endpoint fails or a provider has none,
 *   visitors are never blocked.
 * - Logs a warning when a known balance drops below `warnBelow`, and pauses new reviews with
 *   `model_out_of_credit` when `!available` or `total < pauseBelow` until topped up.
 *
 * @param {{
 *   models: { id: string, provider: string, apiKey: string }[],
 *   billedNow?: (modelId: string) => boolean,
 *   warnBelow?: number,
 *   pauseBelow?: number,
 *   everyMs?: number,
 *   readBalanceFn?: typeof readBalance,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 * }} o
 */
export function createBalanceMonitor(o) {
  const warnBelow = Number.isFinite(o.warnBelow) && o.warnBelow >= 0 ? o.warnBelow : SITE_BALANCE_WARN;
  const pauseBelow = Number.isFinite(o.pauseBelow) && o.pauseBelow >= 0 ? o.pauseBelow : SITE_BALANCE_PAUSE;
  const everyMs = Number.isFinite(o.everyMs) && o.everyMs > 0 ? o.everyMs : SITE_BALANCE_EVERY_MS;
  const readFn = o.readBalanceFn ?? readBalance;
  const now = o.now ?? (() => Date.now());
  const log = o.log ?? (() => {});

  // Group model IDs sharing one (provider, apiKey) so one account is queried once per tick.
  const groups = new Map();
  for (const m of o.models ?? []) {
    if (!m?.id || !m?.apiKey || !hasBalanceEndpoint(m.provider)) continue;
    const k = `${m.provider}:${m.apiKey}`;
    const g = groups.get(k) ?? { provider: m.provider, apiKey: m.apiKey, ids: [] };
    g.ids.push(m.id);
    groups.set(k, g);
  }

  /** @type {Map<string, { reason: 'model_out_of_credit', until: number }>} */
  const paused = new Map();
  /** @type {Map<string, 'ok' | 'low' | 'paused'>} */
  const lastState = new Map();
  /** @type {Map<string, number>} */
  const healthyAt = new Map();
  let inflight = null;

  async function check() {
    if (!groups.size) return;
    if (inflight) return inflight;
    inflight = (async () => {
      for (const [k, g] of groups) {
        const checkedAt = now();
        const b = await readFn({ provider: g.provider, apiKey: g.apiKey });
        // Unknown balance is never treated as empty on the live server.
        if (!b?.known) continue;
        const label = g.ids.join(',');
        const prev = lastState.get(k) ?? 'ok';
        if (!b.available || b.total < pauseBelow) {
          const until = now() + everyMs;
          for (const id of g.ids) paused.set(id, { reason: 'model_out_of_credit', until });
          healthyAt.delete(k);
          lastState.set(k, 'paused');
          log(`model balance exhausted models=${label} balance=${b.total} ${b.currency} available=${b.available} pause_below=${pauseBelow}`);
        } else {
          for (const id of g.ids) paused.delete(id);
          healthyAt.set(k, checkedAt);
          if (b.total < warnBelow) {
            lastState.set(k, 'low');
            log(`model balance low models=${label} balance=${b.total} ${b.currency} warn_below=${warnBelow}`);
          } else {
            if (prev !== 'ok') log(`model balance restored models=${label} balance=${b.total} ${b.currency}`);
            lastState.set(k, 'ok');
          }
        }
      }
    })().finally(() => { inflight = null; });
    return inflight;
  }

  /** The pause on this model's own account, while the reading behind it still holds. */
  function pauseOf(modelId) {
    const entry = modelId ? paused.get(modelId) : null;
    if (!entry) return null;
    if (entry.until - now() <= 0) { paused.delete(modelId); return null; }
    return entry;
  }

  /**
   * Whether this model's own account was last read as empty — whoever is asked first. What keeps the account's
   * provider from being the fallback of a review another provider could not begin (failover.js `barred`).
   */
  function exhausted(modelId) {
    return pauseOf(modelId) != null;
  }

  function down(modelId) {
    const entry = pauseOf(modelId);
    if (!entry) return null;
    // Another provider is asked first for this model and is up (engines.js): this account is not the one a review
    // begun now would be billed to, so its balance does not stop one.
    if (o.billedNow && o.billedNow(modelId) === false) return null;
    return { reason: entry.reason, retry_in_sec: Math.max(1, Math.ceil((entry.until - now()) / 1000)) };
  }

  function healthySince(modelId, sinceMs = -Infinity) {
    if (!modelId || (!Number.isFinite(sinceMs) && sinceMs !== -Infinity)) return false;
    for (const [k, g] of groups) {
      if (g.ids.includes(modelId)) {
        const s = lastState.get(k);
        const at = healthyAt.get(k);
        return (s === 'ok' || s === 'low') && at != null && at > sinceMs;
      }
    }
    return false;
  }

  function healthy(modelId) {
    return healthySince(modelId, -Infinity);
  }

  // A voluntary stricter gate for serial evaluations on the account used by
  // the site. Do not reuse a previous 'healthy' tick: it could predate the
  // preceding review, and the normal site may continue on a failed read.
  // One attempt per account per minute per instance, including errors. An
  // observation authorizes at most one start. No amount reaches the caller.
  const nextCheck = new Map();
  async function checkReserve(modelId) {
    if (!modelId || o.billedNow?.(modelId) === false) return false;
    const group = [...groups.values()].find(g => g.ids.includes(modelId));
    if (!group) return false;
    const at = now();
    if ((nextCheck.get(group) ?? -Infinity) > at) return false;
    nextCheck.set(group, at + 60_000);
    try {
      const b = await readFn({ provider: group.provider, apiKey: group.apiKey });
      // Keep the script floor and at least one extra unit of headroom for
      // this job. This is an admission check, not a spending cap.
      return b?.known === true && b.available === true && Number.isFinite(b.total)
        && b.total >= Math.max(DEFAULT_BALANCE_FLOOR, pauseBelow) + 1;
    } catch { return false; }
  }

  let timer = null;
  function start() {
    if (!groups.size || timer) return;
    void check();
    timer = setInterval(() => { void check(); }, everyMs);
    timer.unref?.();
  }
  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  return { check, checkReserve, down, exhausted, healthy, healthySince, start, stop };
}
