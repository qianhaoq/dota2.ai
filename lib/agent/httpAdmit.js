/**
 * Shared HTTP model-admission helper for Express routers (`lib/agent/router.js`, `lib/patch/router.js`).
 *
 * Reserves synchronous local caller/global slots BEFORE awaiting any shared async GCS daily cap
 * or shared LLM budget so concurrent bursts never burn shared daily quota; any downstream refusal
 * or error rolls back every reserved local slot atomically.
 */

/**
 * @param {{
 *   llm?: { acquire: (req: object) => any, isAsync?: boolean } | null,
 *   alternatives?: readonly object[] | null,
 *   dailyFullMessage?: string,
 * }} [opts]
 */
export function createHttpAdmitter({
  llm = null,
  alternatives = null,
  dailyFullMessage = "Today's reviews on this site's model are used up",
} = {}) {
  const withAlt = (body) => (alternatives ? { ...body, alternatives } : body);

  const refusalOf = (kind, retryAfterSec = 60, reason = null) => {
    const sec = retryAfterSec ?? 60;
    if (reason === 'unavailable') {
      return { status: 503, body: withAlt({ code: 'busy', error: 'Daily limit store unavailable; try again later', retryAfterSec: sec }) };
    }
    if (kind === 'caller_daily') {
      return { status: 429, body: withAlt({ code: 'caller_daily_cap', error: "Today's free quota for this device is used up", retryAfterSec: sec }) };
    }
    if (kind === 'caller') {
      return { status: 429, body: withAlt({ code: 'rate_limited', error: 'Too many requests', retryAfterSec: sec }) };
    }
    if (kind === 'daily') {
      return { status: 503, body: withAlt({ code: 'daily_cap', error: dailyFullMessage, retryAfterSec: sec }) };
    }
    return { status: 503, body: withAlt({ code: 'busy', error: 'At capacity; try again later', retryAfterSec: sec }) };
  };

  const budgetRefusal = (b) => ({
    status: b.reason === 'cost_guard' ? 503 : 429,
    body: withAlt({
      code: b.reason === 'cost_guard' ? 'busy' : 'rate_limited',
      error: 'Model budget reached; try again later',
      retryAfterSec: b.retryAfterSec ?? 60,
    }),
  });

  /**
   * Admit one request that will call a model.
   * Returns `null` (or `Promise<null>`) when admitted, else `{ status, body }`.
   *
   * @param {object} req
   * @param {Array<[any, string, 'caller' | 'caller_daily' | 'all' | 'daily']>} limits
   */
  function admit(req, limits) {
    for (const [limiter, k, kind] of limits) {
      if (limiter.full?.(k)) return refusalOf(kind, limiter.retryAfterSec?.(k) ?? (kind === 'caller_daily' ? 3600 : 60));
    }
    const hasAsync = limits.some(([limiter]) => limiter.isAsync) || Boolean(llm?.isAsync);
    if (!hasAsync) {
      if (llm) {
        const b = llm.acquire(req);
        if (b && typeof b.then === 'function') {
          return admitAsync(req, limits, b);
        }
        if (!b.ok) return budgetRefusal(b);
      }
      const taken = [];
      for (const [limiter, k, kind] of limits) {
        const g = limiter.tryConsume(k);
        if (!g.ok) {
          for (const [l, tk] of taken) l.refund?.(tk);
          return refusalOf(kind, g.retryAfterSec, g.reason);
        }
        taken.push([limiter, k]);
      }
      return null;
    }
    return admitAsync(req, limits, null);
  }

  function admitAsync(req, limits, pendingBudget) {
    const taken = [];
    const rollback = () => { for (const [l, tk] of taken) void l.refund?.(tk); };
    for (const [limiter, k, kind] of limits) {
      if (limiter.isAsync) continue;
      const g = limiter.tryConsume(k);
      if (!g.ok) { rollback(); return refusalOf(kind, g.retryAfterSec, g.reason); }
      taken.push([limiter, k]);
    }
    return (async () => {
      try {
        for (const [limiter, k, kind] of limits) {
          if (limiter.isAsync && typeof limiter.check === 'function') {
            const pre = await limiter.check(k);
            if (!pre.ok) { rollback(); return refusalOf(kind, pre.retryAfterSec, pre.reason); }
          }
        }
        if (llm) {
          const b = pendingBudget ? await pendingBudget : await llm.acquire(req);
          if (!b.ok) { rollback(); return budgetRefusal(b); }
        }
        for (const [limiter, k, kind] of limits) {
          if (!limiter.isAsync) continue;
          const g = await limiter.tryConsume(k);
          if (!g.ok) { rollback(); return refusalOf(kind, g.retryAfterSec, g.reason); }
          taken.push([limiter, k]);
        }
        return null;
      } catch (err) {
        rollback();
        throw err;
      }
    })();
  }

  return admit;
}

/** Send an admission refusal response with optional `Retry-After` header. */
export function sendRefusal(res, refusal) {
  if (refusal.body?.retryAfterSec) res.set('Retry-After', String(refusal.body.retryAfterSec));
  return res.status(refusal.status).json(refusal.body);
}
