/**
 * HTTP surface of the patch advisor.
 *
 *   GET  /api/patch            the patch at a glance (the patch_overview record): no model, cacheable
 *   GET  /api/patch/hero/:hero one hero's notes and numbers (the hero_patch record)
 *   GET  /api/patch/news       the home page's patch news, live from Valve (lib/patch/news.js)
 *   POST /api/patch/chat  {lang,question,history}   SSE: {step} … {text, unverified?} {done}
 *
 * A chat turn calls a model: it passes the same-origin guard, a per-caller
 * limit and the shared LLM budget, all taken in one step so a request refused
 * anywhere leaves nothing reserved. Reads are only rate limited. All IO is
 * injected.
 */
import express from 'express';
import { asyncHandler } from '../asyncHandler.js';
import { createSlidingWindowLimiter } from '../rateLimiter.js';
import { rateLimitKey } from '../rateLimitKey.js';
import { createSlots } from '../agent/slots.js';
import { BYOK_CHAT_MAX_MS, byokErrorCode, createByokConcurrencyGuard, parseByokHeader } from '../agent/byok.js';
import { canRetryOnFallback, maxFallbackRetries } from '../agent/failover.js';
import { reviewFailure } from '../agent/modelFailure.js';
import { aboutOf, parseAdvisorBody, runAdvisor } from './advisor.js';
import { PATCH_BRACKETS } from './data.js';
import { runPatchTool } from './tools.js';
import { normalizeUiLang } from '../aiLanguage.js';

export { aboutOf };
const langOf = (v) => normalizeUiLang(v);

/**
 * @param {{
 *   complete?: Function | null,
 *   engine?: { complete: Function, usable?: () => boolean } | null,
 *   resolveClientIp: (req: object) => string,
 *   guard?: (req: object) => { ok: true } | { ok: false, status: number, error: string },
 *   llm?: { acquire: (req: object) => { ok: boolean, reason?: string, retryAfterSec?: number } | Promise<{ ok: boolean, reason?: string, retryAfterSec?: number }> },
 *   readLimiter?: { tryConsume: Function }, chatLimiter?: { tryConsume: Function, full?: Function, retryAfterSec?: Function },
 *   chatCallerDailyMax?: number, chatCallerDaily?: { tryConsume: Function, full?: Function, check?: Function, retryAfterSec?: Function, refund?: Function, isAsync?: boolean },
 *   byok?: ((apiKey: string, opts?: { thinking?: 'enabled' | 'disabled' }) => { complete: Function, webSearch?: any, model?: string }) | null,
 *   byokGuard?: { tryAcquire: (callerKey: string) => any },
 *   byokChatLimiter?: { tryConsume: Function, full?: Function, retryAfterSec?: Function, refund?: Function },
 *   byokAuthFailLimiter?: { tryConsume: Function, full?: Function, retryAfterSec?: Function },
 *   byokChatMaxMs?: number,
 *   run?: typeof runAdvisor,
 *   news?: { get: () => Promise<object | null> } | null,
 *   liveNotes?: { ensure: (waitMs?: number) => Promise<void> } | null,
 *   log?: (msg: string) => void,
 *   chatLog?: (entry: object) => unknown,
 * }} deps
 */
export function createPatchRouter(deps) {
  const { resolveClientIp } = deps;
  const engine = deps.engine ?? null;
  const complete = deps.complete ?? engine?.complete ?? null;
  const log = deps.log ?? (() => {});
  const chatLog = deps.chatLog ?? (() => {});
  const isInternal = (req) => req.get?.('x-dota2ai-internal') === '1';
  const run = deps.run ?? runAdvisor;
  const readLimiter = deps.readLimiter ?? createSlidingWindowLimiter({ limit: 60, globalLimit: 2400, windowMs: 60_000 });
  const chatLimiter = deps.chatLimiter ?? createSlots({ limit: 8, windowMs: 60_000 });
  const chatCallerDaily = deps.chatCallerDaily ?? (deps.chatCallerDailyMax > 0 ? createSlots({ limit: deps.chatCallerDailyMax, windowMs: 86_400_000 }) : null);
  const chatGlobal = createSlots({ limit: 300, windowMs: 60_000 });
  const byokGuard = deps.byokGuard ?? createByokConcurrencyGuard({ perCallerMax: 4, globalMax: 40 });
  const byokChatLimiter = deps.byokChatLimiter ?? createSlots({ limit: 20, windowMs: 60_000 });
  const byokChatGlobal = createSlots({ limit: 300, windowMs: 60_000 });
  const byokAuthFailLimiter = deps.byokAuthFailLimiter ?? createSlots({ limit: 5, windowMs: 600_000 });
  const byokChatMaxMs = deps.byokChatMaxMs ?? BYOK_CHAT_MAX_MS;
  const router = express.Router();
  const key = (req) => rateLimitKey(resolveClientIp(req));
  const limited = (res, g) => { res.set('Retry-After', String(g.retryAfterSec)); return res.status(429).json({ code: 'rate_limited', error: 'Too many requests', retryAfterSec: g.retryAfterSec }); };
  const record = (res, out) => {
    if (out.error) return res.status(404).json({ code: out.error, error: 'Not found' });
    const { tool, ...rest } = out;
    // A pure function of the notes in use (Valve's newest release, checked every 30 minutes) and the committed numbers.
    res.set('Cache-Control', 'public, max-age=300');
    return res.json(rest);
  };

  // The notes follow Valve's newest release (lib/patch/liveNotes.js); a due check is waited on briefly.
  const fresh = () => deps.liveNotes?.ensure().catch(() => {});

  router.get('/api/patch', asyncHandler(async (req, res) => {
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    await fresh();
    return record(res, { ...runPatchTool('patch_overview', {}, { lang: langOf(req.query.lang) }), advisor: Boolean(complete || deps.byok), ...(deps.byok ? { byok_supported: true } : {}) });
  }));

  router.get('/api/patch/news', asyncHandler(async (req, res) => {
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const news = await deps.news?.get().catch(() => null);
    // Unavailable (Valve not answering on a cold instance): the page keeps the patch it shipped with.
    if (!news) return res.status(503).set('Cache-Control', 'no-store').json({ code: 'patch_news_unavailable', error: 'Patch news unavailable' });
    // While the highlights are being chosen, ask again soon; after that, a few minutes is fine.
    res.set('Cache-Control', news.picking ? 'public, max-age=30' : 'public, max-age=300');
    return res.json(news);
  }));

  router.get('/api/patch/hero/:hero', asyncHandler(async (req, res) => {
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    await fresh();
    const hero = String(req.params.hero ?? '').slice(0, 40);
    const bracket = typeof req.query.bracket === 'string' && PATCH_BRACKETS.includes(req.query.bracket) ? req.query.bracket : undefined;
    return record(res, runPatchTool('hero_patch', { hero, ...(bracket ? { bracket } : {}) }, { lang: langOf(req.query.lang) }));
  }));

  router.post('/api/patch/chat', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    const callerKey = key(req);
    const byokParsed = parseByokHeader(req);
    if (byokParsed.present && byokAuthFailLimiter.full?.(callerKey)) {
      const retryAfterSec = byokAuthFailLimiter.retryAfterSec?.(callerKey) ?? 600;
      res.set('Retry-After', String(retryAfterSec));
      return res.status(429).json({ code: 'rate_limited', error: 'Too many invalid API key attempts; try again later', retryAfterSec });
    }
    if (byokParsed.error) {
      byokAuthFailLimiter.tryConsume(callerKey);
      return res.status(400).json({ code: 'byok_invalid_key', error: 'Invalid DeepSeek API key format' });
    }
    const isByok = byokParsed.present;
    if (isByok && !deps.byok) return res.status(501).json({ code: 'byok_not_enabled', error: 'BYOK is not enabled on this server' });
    const body = parseAdvisorBody(req.body);
    if (body.error) return res.status(400).json({ code: body.error, error: 'Invalid question' });
    // Nothing is spent on a turn that cannot be answered.
    if (!isByok && !complete) return res.status(503).json({ code: 'unavailable', error: 'The advisor is not configured' });
    if (!isByok && typeof engine?.usable === 'function' && engine.usable() === false) {
      return res.status(503).json({ code: 'unavailable', error: 'The advisor model is temporarily unavailable' });
    }
    // Register disconnect handling BEFORE awaiting shared admission so a client leaving mid-acquire aborts immediately.
    const ac = new AbortController();
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) { gone = true; ac.abort(); } });
    let byokSlot = null;
    let callerDailyCharged = false;
    let callerDailyRefunded = false;
    const refundCallerDaily = () => {
      if (!callerDailyCharged || callerDailyRefunded) return;
      callerDailyRefunded = true;
      void chatCallerDaily?.refund?.(callerKey);
    };
    if (isByok) {
      const rc = byokChatLimiter.tryConsume(callerKey);
      if (!rc.ok) {
        res.set('Retry-After', String(rc.retryAfterSec ?? 60));
        return res.status(429).json({ code: 'rate_limited', error: 'Too many BYOK questions; try again shortly', retryAfterSec: rc.retryAfterSec ?? 60 });
      }
      const rg = byokChatGlobal.tryConsume('all');
      if (!rg.ok) {
        byokChatLimiter.refund?.(callerKey);
        res.set('Retry-After', String(rg.retryAfterSec ?? 60));
        return res.status(503).json({ code: 'busy', error: 'Server busy; try again shortly', retryAfterSec: rg.retryAfterSec ?? 60 });
      }
      const slot = byokGuard.tryAcquire(callerKey);
      if (!slot.ok) {
        byokChatLimiter.refund?.(callerKey);
        byokChatGlobal.refund?.('all');
        res.set('Retry-After', String(slot.retryAfterSec));
        return res.status(slot.status).json({ code: slot.code, error: slot.error, retryAfterSec: slot.retryAfterSec });
      }
      byokSlot = slot;
    } else {
      // Reserve local caller/global slots first (with rollback on downstream refusal) so bursts cannot burn shared daily quota.
      const localLimits = [
        [chatLimiter, callerKey, 429, 'rate_limited'],
        ...((chatCallerDaily && !chatCallerDaily.isAsync) ? [[chatCallerDaily, callerKey, 429, 'caller_daily_cap']] : []),
        [chatGlobal, 'all', 503, 'busy'],
      ];
      if (chatCallerDaily?.full?.(callerKey)) {
        const retryAfterSec = chatCallerDaily.retryAfterSec?.(callerKey) ?? 3600;
        res.set('Retry-After', String(retryAfterSec));
        return res.status(429).json({ code: 'caller_daily_cap', error: "Today's free quota for this device is used up", retryAfterSec });
      }
      const taken = [];
      const rollback = () => { for (const [l, k] of taken) void l.refund?.(k); };
      for (const [limiter, k, status, code] of localLimits) {
        const g = limiter.tryConsume(k);
        if (!g.ok) { rollback(); res.set('Retry-After', String(g.retryAfterSec ?? 60)); return res.status(status).json({ code, error: code === 'caller_daily_cap' ? "Today's free quota for this device is used up" : 'Too many requests', retryAfterSec: g.retryAfterSec ?? 60 }); }
        taken.push([limiter, k]);
      }
      if (chatCallerDaily?.isAsync && typeof chatCallerDaily.check === 'function') {
        let pre;
        try { pre = await chatCallerDaily.check(callerKey); } catch (err) { rollback(); throw err; }
        if (!pre.ok) {
          rollback();
          if (gone || res.destroyed) return undefined;
          const retryAfterSec = pre.retryAfterSec ?? 60;
          res.set('Retry-After', String(retryAfterSec));
          const isUnavail = pre.reason === 'unavailable';
          return res.status(isUnavail ? 503 : 429).json({ code: isUnavail ? 'busy' : 'caller_daily_cap', error: isUnavail ? 'Daily limit store unavailable; try again later' : "Today's free quota for this device is used up", retryAfterSec });
        }
      }
      if (deps.llm) {
        let b;
        try { b = await deps.llm.acquire(req); } catch (err) { rollback(); throw err; }
        if (!b.ok) {
          rollback();
          if (gone || res.destroyed) return undefined;
          const retryAfterSec = b.retryAfterSec ?? 60;
          res.set('Retry-After', String(retryAfterSec));
          return res.status(b.reason === 'cost_guard' ? 503 : 429).json({ code: b.reason === 'cost_guard' ? 'busy' : 'rate_limited', error: 'Model budget reached; try again later', retryAfterSec });
        }
      }
      if (chatCallerDaily?.isAsync) {
        let g;
        try { g = await chatCallerDaily.tryConsume(callerKey); } catch (err) { rollback(); throw err; }
        if (!g.ok) {
          rollback();
          if (gone || res.destroyed) return undefined;
          const retryAfterSec = g.retryAfterSec ?? 60;
          res.set('Retry-After', String(retryAfterSec));
          const isUnavail = g.reason === 'unavailable';
          return res.status(isUnavail ? 503 : 429).json({ code: isUnavail ? 'busy' : 'caller_daily_cap', error: isUnavail ? 'Daily limit store unavailable; try again later' : "Today's free quota for this device is used up", retryAfterSec });
        }
      }
      if (chatCallerDaily) callerDailyCharged = true;
    }
    const send = (obj) => { if (!gone && !res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
    let sentDelta = false;
    try {
      if (gone || res.destroyed) { refundCallerDaily(); return undefined; }
      res.status(200);
      res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.flushHeaders?.();
      await fresh();
      if (gone || res.destroyed) { refundCallerDaily(); return undefined; }
      const runComplete = isByok ? deps.byok(byokParsed.key, { thinking: 'disabled' }).complete : complete;
      const runSignal = isByok ? AbortSignal.any([ac.signal, AbortSignal.timeout(byokChatMaxMs)]) : ac.signal;
      const invokeAdvisor = () => run({
        complete: runComplete, lang: body.lang, question: body.question, history: body.history, signal: runSignal,
        // A step about a hero or an item carries the name to show for it: the model asks by engine key.
        onEvent: (e) => {
          if (e.type === 'tool_start') {
            const about = aboutOf(e.name, e.args, body.lang);
            send({ step: { tool: e.name, args: e.args, ...(about ? { about } : {}) } });
          } else if (e.type === 'text_delta' && typeof e.delta === 'string' && e.delta) {
            sentDelta = true;
            send({ delta: e.delta });
          } else if (e.type === 'text_reset' && sentDelta) {
            sentDelta = false;
            send({ replace_text: '' });
          }
        },
      });
      let out;
      const retries = maxFallbackRetries(engine);
      for (let attempt = 0; ; attempt += 1) {
        try {
          out = await invokeAdvisor();
          break;
        } catch (err) {
          if (isByok || attempt >= retries || !canRetryOnFallback(engine, err, { signal: runSignal, shown: sentDelta })) throw err;
          log(`patch chat fallback: reason=${reviewFailure(err).reason}; retrying on fallback provider`);
        }
      }
      if (out.status === 'ok') {
        if (sentDelta) {
          if (!out.stream_matches) send({ replace_text: out.text, ...(out.unverified.length ? { unverified: out.unverified } : {}) });
        } else {
          send({ text: out.text, ...(out.unverified.length ? { unverified: out.unverified } : {}) });
        }
      } else {
        refundCallerDaily();
        if (sentDelta) send({ replace_text: '' });
        send({ error: out.status });
      }
      log(`${isByok ? 'byok ' : ''}patch chat -> ${out.status} tools=${out.tool_calls?.length ?? 0} in=${out.usage?.input ?? 0} out=${out.usage?.output ?? 0} unverified=${out.unverified?.length ?? 0}`);
      if (!isByok) {
        void chatLog({
          surface: 'patch_chat',
          lang: body.lang,
          turn: (body.history?.length ?? 0) + 1,
          question: body.question,
          status: out.status,
          tool_calls: out.tool_calls,
          tool_details: out.tool_details,
          repair_rounds: out.repair_rounds,
          unverified: out.unverified,
          answer: out.text ?? null,
          internal: isInternal(req),
        });
      }
    } catch (error) {
      refundCallerDaily();
      if (!gone) {
        const errCode = isByok ? byokErrorCode(error) : 'failed';
        if (isByok && errCode === 'byok_invalid_key') byokAuthFailLimiter.tryConsume(callerKey);
        log(`${isByok ? 'byok ' : ''}patch chat failed: ${isByok ? errCode : (error?.name ?? 'error')}`);
        if (!isByok) {
          void chatLog({
            surface: 'patch_chat',
            lang: body.lang,
            turn: (body.history?.length ?? 0) + 1,
            question: body.question,
            status: 'failed',
            internal: isInternal(req),
          });
        }
        if (res.headersSent) {
          if (sentDelta) send({ replace_text: '' });
          send({ error: errCode });
        } else {
          return res.status(errCode === 'byok_invalid_key' ? 401 : errCode === 'byok_insufficient_balance' ? 402 : errCode === 'byok_rate_limited' ? 429 : 502).json({ code: errCode, error: errCode });
        }
      }
    } finally {
      byokSlot?.release();
      if (res.headersSent && !res.writableEnded) {
        send({ done: true });
        res.end();
      }
    }
    return undefined;
  }));

  return router;
}
