/**
 * Several providers behind one engine, asked in order (#633): the first that is not resting answers. One that
 * fails a conversation's first call rests and the next is asked, so the reader does not see the failure.
 *
 * A conversation stays with the provider that began it. A provider's tool-call turns go back to it with the next
 * request, and they are not interchangeable: DeepSeek's thinking mode rejects a tool-call turn without the
 * reasoning it wrote (loop.js), which another provider's turn never has. So every reply is marked with the engine
 * that gave it (`providerState`, which the loop keeps on the assistant turn as `provider_state`, checkpoints
 * included), and a request whose messages carry a mark goes to that engine and to no other. If that engine fails
 * then, the error is the caller's: the conversation cannot be moved, and the next one begins on another provider.
 *
 * Pure: no network, and the clock is passed in.
 */
import { MODEL_DOWN_REASONS, reviewFailure } from './modelFailure.js';

/** How long a provider rests after a failure: one the next call would meet too (credit, key, model name), or any other. */
export const REST_MS = Object.freeze({ lasting: 5 * 60_000, passing: 60_000 });
/** Default initial cooldown when a primary account runs out of credit (30 min), doubling up to 6 hours. */
export const DEFAULT_OUT_OF_CREDIT_REST_MS = 30 * 60_000;
export const MAX_OUT_OF_CREDIT_REST_MS = 6 * 60 * 60_000;

const DEFAULT_USD_PER_M = Object.freeze({ input: 2.5, cachedInput: 0.25, output: 10 });

function estimateCallUsd(usage, cfg) {
  if (!usage || typeof usage !== 'object') return 0;
  if (typeof cfg?.estimateUsd === 'function') {
    const v = Number(cfg.estimateUsd(usage));
    return Number.isFinite(v) && v > 0 ? v : 0;
  }
  const input = Number(usage.input ?? usage.input_tokens ?? usage.prompt_tokens ?? 0);
  const cached = Number(usage.cache_read ?? usage.cached_input ?? usage.cached_tokens ?? 0);
  const output = Number(usage.output ?? usage.output_tokens ?? usage.completion_tokens ?? 0);
  const uncachedIn = Math.max(0, (Number.isFinite(input) ? input : 0) - (Number.isFinite(cached) ? cached : 0));
  const cachedIn = Math.max(0, Number.isFinite(cached) ? cached : 0);
  const outTok = Math.max(0, Number.isFinite(output) ? output : 0);
  const inRate = Number.isFinite(cfg?.inputPerMillionUsd) ? cfg.inputPerMillionUsd : DEFAULT_USD_PER_M.input;
  const cachedRate = Number.isFinite(cfg?.cachedInputPerMillionUsd) ? cfg.cachedInputPerMillionUsd : DEFAULT_USD_PER_M.cachedInput;
  const outRate = Number.isFinite(cfg?.outputPerMillionUsd) ? cfg.outputPerMillionUsd : DEFAULT_USD_PER_M.output;
  return (uncachedIn * inRate + cachedIn * cachedRate + outTok * outRate) / 1_000_000;
}

/** Failures on a bound provider that may cleanly restart on a healthy fallback before any text was streamed. */
const FALLBACK_RETRY_REASONS = new Set([
  ...MODEL_DOWN_REASONS,
  'model_unavailable',
  'model_rate_limited',
]);

/**
 * Whether a multi-turn call that failed mid-conversation on a now-resting provider
 * (e.g. out of credit, refused key, transient 5xx/429, or per-request LLM timeout)
 * can safely start over on a healthy fallback provider before any text delta was shown.
 * @param {any} engine
 * @param {any} error
 * @param {{ signal?: AbortSignal | null, shown?: boolean }} [o]
 */
export function canRetryOnFallback(engine, error, { signal = null, shown = false } = {}) {
  if (signal?.aborted || shown) return false;
  const why = reviewFailure(error);
  if (!FALLBACK_RETRY_REASONS.has(why.reason) && error?.llmTimeout !== true) return false;
  return typeof engine?.usable === 'function' && engine.usable() === true;
}

/** Maximum mid-conversation fallback restarts allowed for a failover chain (`engines.length - 1`, minimum 1). */
export function maxFallbackRetries(engine) {
  const count = Number(engine?.providerCount);
  return Number.isInteger(count) && count > 1 ? count - 1 : 1;
}

/** The engine a conversation is bound to: the mark on its last assistant turn that has one, or null. */
export function boundTo(messages) {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i -= 1) {
    const m = messages[i];
    const s = m?.role === 'assistant' ? m.provider_state : null;
    if (s && typeof s === 'object' && typeof s.engine === 'string' && s.engine) return s.engine;
  }
  return null;
}

/** Whether a conversation is under way: a turn of tool calls has been written. */
const underWay = (messages) => (messages ?? []).some((m) => m?.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0);

/** The messages as the engine itself wrote them: its own replay state back in place of the mark. */
function unmarked(messages) {
  if (!messages?.some((m) => m?.role === 'assistant' && m.provider_state !== undefined)) return messages;
  return messages.map((m) => {
    if (m?.role !== 'assistant' || m.provider_state === undefined) return m;
    const { provider_state: s, ...rest } = m;
    return s && typeof s === 'object' && 'state' in s ? { ...rest, provider_state: s.state } : rest;
  });
}

/**
 * @param {{
 *   engines: {
 *     name: string,
 *     label?: string,
 *     complete: Function,
 *     barred?: () => boolean,
 *     outOfCreditMs?: number | null,
 *     maxRestMs?: number | null,
 *     sharedCooldown?: { get: () => Promise<number>, set: (until: number, reason?: string) => void, snapshot?: () => { until?: number | null } } | null,
 *     dailyBudget?: { capUsd: number, inputPerMillionUsd?: number, cachedInputPerMillionUsd?: number, outputPerMillionUsd?: number, estimateUsd?: (usage: any) => number, store?: { get?: (day: string) => Promise<number> | number, add?: (day: string, deltaUsd: number) => Promise<any> | void, snapshot?: () => any } | null } | null,
 *   }[],
 *   maxMs?: number,
 *   outOfCreditMs?: number | null,
 *   maxRestMs?: number | null,
 *   sharedCooldown?: { get: () => Promise<number>, set: (until: number, reason?: string) => void, snapshot?: () => { until?: number | null } } | null,
 *   dailyBudget?: { capUsd: number, inputPerMillionUsd?: number, cachedInputPerMillionUsd?: number, outputPerMillionUsd?: number, estimateUsd?: (usage: any) => number, store?: { get?: (day: string) => Promise<number> | number, add?: (day: string, deltaUsd: number) => Promise<any> | void, snapshot?: () => any } | null } | null,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 * }} o
 * `engines`: in the order they are asked (e.g. Gemini -> OpenAI -> DeepSeek); the last is the one a conversation
 * already under way with no mark is given to (it was begun before this server asked several: by the catalog's own
 * provider, which comes last).
 * `label`: what the log calls an engine (a provider's name, never a model name somebody chose).
 * `barred`: whether this engine may not begin a conversation now, for a reason outside this module (its account
 * was read as empty: modelBalance.js). A barred engine is not asked when another fails a first call — the gate
 * that keeps a review from starting on an empty account holds for a fallback too. A conversation it began is
 * still its own to carry on.
 * `maxMs`: how long a review may take on this engine, when its engines differ.
 * `outOfCreditMs`: optional initial rest duration (ms) on `MODEL_DOWN_REASONS`, doubling on consecutive failures up to `maxRestMs` (default 6h). Can also be overridden per engine.
 * `sharedCooldown`: optional cross-instance cooldown store (e.g. GCS `createSharedCooldown`). Can be specified per engine, or top-level for `engines[0]`.
 * `dailyBudget`: optional per-instance UTC-day approximate USD soft cap; when exceeded, new traffic shifts smoothly to the next provider. Can be specified per engine, or top-level for `engines[0]`.
 *
 * The engine: `complete` as any engine's, each reply also saying which engine gave it (`engine`);
 * `name`, the engine a conversation begun now would be given to; `usable()`, whether one is neither resting nor
 * barred; `continues(name)`, whether a conversation the named engine began can be carried on now;
 * `providerCount`, number of engines in the chain; `status()`, safe zero-secret failover telemetry for `/api/health`.
 */
export function createFailover({
  engines,
  maxMs,
  outOfCreditMs = null,
  maxRestMs = null,
  sharedCooldown = null,
  dailyBudget = null,
  now = () => Date.now(),
  log = () => {},
}) {
  const names = engines.map((e) => e?.name);
  if (!engines.length || names.some((n) => typeof n !== 'string' || !n) || new Set(names).size !== names.length) {
    throw new Error('failover: every engine needs a name of its own');
  }
  const byName = new Map(engines.map((e) => [e.name, e]));
  const primary = engines[0];
  const own = engines[engines.length - 1];

  const sharedCooldownOf = (e) => e.sharedCooldown ?? (e === primary ? sharedCooldown : null);
  const dailyBudgetOf = (e) => {
    const cfg = e.dailyBudget ?? (e === primary ? dailyBudget : null);
    return cfg && Number.isFinite(cfg.capUsd) && cfg.capUsd > 0 ? cfg : null;
  };
  const outOfCreditMsOf = (e) => {
    if (Number.isFinite(e.outOfCreditMs) && e.outOfCreditMs > 0) return e.outOfCreditMs;
    if (Number.isFinite(outOfCreditMs) && outOfCreditMs > 0) return outOfCreditMs;
    return null;
  };
  const creditCapMsOf = (e, baseMs) => {
    const rawMax = Number.isFinite(e.maxRestMs) ? e.maxRestMs : maxRestMs;
    return Number.isFinite(rawMax) && rawMax >= baseMs ? rawMax : Math.max(baseMs, MAX_OUT_OF_CREDIT_REST_MS);
  };

  /** @type {Map<string, { day: string, spentUsd: number }>} */
  const budgetState = new Map();
  const currentUtcDay = () => new Date(now()).toISOString().slice(0, 10);
  const getBudgetBucket = (e) => {
    const today = currentUtcDay();
    let b = budgetState.get(e.name);
    if (!b || b.day !== today) {
      b = { day: today, spentUsd: 0 };
      budgetState.set(e.name, b);
    }
    const cfg = dailyBudgetOf(e);
    if (typeof cfg?.store?.snapshot === 'function') {
      try {
        const shared = Number(cfg.store.snapshot(today));
        if (Number.isFinite(shared) && shared > b.spentUsd) b.spentUsd = shared;
      } catch { /* non-fatal */ }
    }
    return b;
  };
  const budgetExceeded = (e) => {
    const cfg = dailyBudgetOf(e);
    if (!cfg) return false;
    return getBudgetBucket(e).spentUsd >= cfg.capUsd;
  };
  const recordSpend = (e, reply) => {
    const cfg = dailyBudgetOf(e);
    if (!cfg) return;
    const usd = estimateCallUsd(reply?.usage, cfg);
    if (usd <= 0) return;
    const b = getBudgetBucket(e);
    const wasOver = b.spentUsd >= cfg.capUsd;
    b.spentUsd += usd;
    if (typeof cfg.store?.add === 'function') {
      try { Promise.resolve(cfg.store.add(b.day, usd)).catch(() => {}); } catch { /* best-effort shared spend sync */ }
    }
    if (!wasOver && b.spentUsd >= cfg.capUsd) {
      log(`model provider ${called(e)} reached daily soft budget cap ($${cfg.capUsd}); shifting new requests to fallback until next UTC day`);
    }
  };

  /** @type {Map<string, { reason: string, until: number }>} */
  const rests = new Map();
  /** @type {Map<string, number>} */
  const creditFailStreak = new Map();
  /** @type {Map<string, { lastSharedUntil: number, clearedSharedUntil: number }>} */
  const sharedMeta = new Map();
  const metaOf = (e) => {
    let m = sharedMeta.get(e.name);
    if (!m) { m = { lastSharedUntil: 0, clearedSharedUntil: 0 }; sharedMeta.set(e.name, m); }
    return m;
  };
  const applySharedUntil = (e, sharedUntil) => {
    const m = metaOf(e);
    if (!Number.isFinite(sharedUntil) || sharedUntil <= now() || sharedUntil <= m.clearedSharedUntil) return;
    m.lastSharedUntil = Math.max(m.lastSharedUntil, sharedUntil);
    const cur = rests.get(e.name);
    if (!cur || sharedUntil > cur.until) {
      rests.set(e.name, { reason: cur?.reason ?? 'shared_cooldown', until: sharedUntil });
    }
  };
  const restOf = (e) => {
    const sc = sharedCooldownOf(e);
    if (typeof sc?.snapshot === 'function') {
      try { applySharedUntil(e, sc.snapshot()?.until); } catch { /* non-fatal */ }
    }
    const r = rests.get(e.name);
    if (r && r.until <= now()) rests.delete(e.name);
    return rests.get(e.name) ?? null;
  };
  const resting = (e) => Boolean(restOf(e));
  const called = (e) => e.label ?? e.name;
  const barred = (e) => (typeof e.barred === 'function' && e.barred() === true) || budgetExceeded(e);
  /** The engines a conversation may begin on now. All barred: asked all the same — whether one begins at all is the caller's gate. */
  const open = () => { const free = engines.filter((e) => !barred(e)); return free.length ? free : engines; };

  const syncSharedCooldowns = async () => {
    const today = currentUtcDay();
    const tasks = [];
    for (const e of engines) {
      if (typeof sharedCooldownOf(e)?.get === 'function') {
        tasks.push((async () => {
          try { applySharedUntil(e, await sharedCooldownOf(e).get()); } catch { /* best-effort cross-instance cooldown read */ }
        })());
      }
      const bCfg = dailyBudgetOf(e);
      if (typeof bCfg?.store?.get === 'function') {
        tasks.push((async () => {
          try {
            const shared = Number(await bCfg.store.get(today));
            if (Number.isFinite(shared) && shared > 0) {
              const b = getBudgetBucket(e);
              if (b.day === today && shared > b.spentUsd) b.spentUsd = shared;
            }
          } catch { /* best-effort cross-instance spend read */ }
        })());
      }
    }
    if (tasks.length) await Promise.all(tasks);
  };

  const rest = (e, error, when) => {
    const why = reviewFailure(error);
    const oocMs = outOfCreditMsOf(e);
    let ms;
    if (MODEL_DOWN_REASONS.has(why.reason)) {
      if (oocMs != null) {
        const streak = (creditFailStreak.get(e.name) ?? 0) + 1;
        creditFailStreak.set(e.name, streak);
        ms = Math.min(creditCapMsOf(e, oocMs), oocMs * (2 ** Math.min(streak - 1, 6)));
      } else {
        ms = REST_MS.lasting;
      }
    } else if (why.status === 404) {
      ms = REST_MS.lasting;
    } else {
      ms = REST_MS.passing;
    }
    const until = now() + ms;
    rests.set(e.name, { reason: why.reason, until });
    const sc = sharedCooldownOf(e);
    if (sc && typeof sc.set === 'function' && MODEL_DOWN_REASONS.has(why.reason)) {
      try { sc.set(until, why.reason); } catch { /* best-effort cross-instance cooldown write */ }
    }
    log(`model provider ${called(e)} rests ${Math.round(ms / 1000)}s (${when}): reason=${why.reason}${why.status != null ? ` status=${why.status}` : ''}`);
  };
  const onSuccess = (e, reply) => {
    creditFailStreak.delete(e.name);
    rests.delete(e.name);
    const sc = sharedCooldownOf(e);
    if (sc) {
      const m = metaOf(e);
      let snapUntil = 0;
      try { snapUntil = Number(sc.snapshot?.()?.until) || 0; } catch { snapUntil = 0; }
      m.clearedSharedUntil = Math.max(m.clearedSharedUntil, m.lastSharedUntil, snapUntil);
    }
    recordSpend(e, reply);
  };
  /** A caller that gave up (its own cancel) says nothing about the provider; one that ran out of time waiting does. */
  const cancelled = (signal) => Boolean(signal?.aborted) && signal.reason?.name !== 'TimeoutError';
  const marked = (e, reply) => ({
    ...reply,
    engine: e.name,
    providerState: { engine: e.name, ...(reply?.providerState !== undefined ? { state: reply.providerState } : {}) },
  });
  const ask = (e, o, extra = {}) => e.complete({ ...o, ...extra, messages: unmarked(o.messages) });

  async function complete(o) {
    const bound = boundTo(o.messages) ?? (underWay(o.messages) ? own.name : null);
    if (bound != null) {
      const e = byName.get(bound);
      if (!e) throw new Error('failover: this conversation was begun by a provider this server no longer has');
      try {
        const reply = await ask(e, o);
        onSuccess(e, reply);
        return marked(e, reply);
      } catch (error) {
        // The caller's own stop (a cancel, or the time the whole job was given) says nothing about the provider;
        // a per-request first-byte or stream-stall timeout (`error.llmTimeout`) IS a provider hang and cools it down.
        if (!o.signal?.aborted || error?.llmTimeout === true) rest(e, error, 'conversation under way');
        throw error;
      }
    }
    if (!o.signal?.aborted) await syncSharedCooldowns();
    const pool = open();
    const awake = pool.filter((e) => !resting(e));
    // All resting: a rest is a guess about the next call, not a fact, so they are asked all the same.
    const order = awake.length ? awake : pool;
    for (let i = 0; i < order.length; i += 1) {
      const e = order[i];
      let shown = false;
      const onDelta = typeof o.onDelta === 'function' ? (d) => { shown = true; o.onDelta(d); } : null;
      try {
        const reply = await ask(e, o, onDelta ? { onDelta } : {});
        onSuccess(e, reply);
        return marked(e, reply);
      } catch (error) {
        if (cancelled(o.signal) && error?.llmTimeout !== true) throw error;
        rest(e, error, 'first call');
        // Out of time, text already on the reader's screen, or nobody left to ask: this failure is the answer.
        if (o.signal?.aborted || shown || i === order.length - 1) {
          if (i === order.length - 1) for (const b of engines) if (!pool.includes(b)) log(`model provider ${called(b)} not asked instead of ${called(e)}: it may not begin a conversation now`);
          throw error;
        }
        log(`model provider ${called(order[i + 1])} asked instead of ${called(e)}`);
      }
    }
    throw new Error('failover: no engine');
  }

  const activeEngine = () => {
    const pool = open();
    return pool.find((e) => !resting(e)) ?? pool[0];
  };

  const statusOf = (e) => {
    const r = restOf(e);
    const bCap = budgetExceeded(e);
    const isBarred = barred(e);
    return {
      provider: called(e),
      state: isBarred ? 'barred' : r ? 'resting' : 'up',
      ...(bCap ? { reason: 'daily_budget_cap' } : r?.reason ? { reason: r.reason } : {}),
      ...(!isBarred && r ? { restUntil: new Date(r.until).toISOString() } : {}),
    };
  };

  function status() {
    const active = activeEngine();
    const providers = engines.map(statusOf);
    return {
      configured: engines.length > 1,
      activeProvider: called(active),
      primary: providers[0],
      ...(own !== primary ? { fallback: providers[providers.length - 1] } : {}),
      providers,
    };
  }

  return {
    get name() { return activeEngine().name; },
    providerCount: engines.length,
    ...(Number.isFinite(maxMs) ? { maxMs } : {}),
    complete,
    // A short, independent follow-up to a verified response. It can use
    // only the engine that answered. Recheck credit and cooldown because
    // this is a fresh call, never switch providers or restart the review.
    async completeOptional(name, request) {
      const e = byName.get(name);
      if (!e || request.signal?.aborted) return null;
      await syncSharedCooldowns();
      if (request.signal?.aborted || barred(e) || resting(e)) return null;
      try {
        const reply = await ask(e, request);
        onSuccess(e, reply);
        return marked(e, reply);
      } catch (error) {
        if (!request.signal?.aborted || error?.llmTimeout === true) rest(e, error, 'optional follow-up');
        throw error;
      }
    },
    usable: () => engines.some((e) => !resting(e) && !barred(e)),
    continues: (name) => { const e = typeof name === 'string' ? byName.get(name) : null; return Boolean(e) && !resting(e); },
    status,
  };
}

/**
 * An engine's `complete`, and the name of the engine that answered: an engine that is several says so on each
 * reply; for any other it is the engine's own name.
 * @param {{ name?: string | null, complete: Function }} engine
 */
export function tracked(engine) {
  let last = null;
  return {
    complete: async (o) => {
      const reply = await engine.complete(o);
      if (typeof reply?.engine === 'string' && reply.engine) last = reply.engine;
      return reply;
    },
    name: () => last ?? engine.name ?? null,
  };
}
