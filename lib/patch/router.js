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
import { aboutOf, parseAdvisorBody, runAdvisor } from './advisor.js';
import { PATCH_BRACKETS } from './data.js';
import { runPatchTool } from './tools.js';
import { normalizeUiLang } from '../aiLanguage.js';

export { aboutOf };
const langOf = (v) => normalizeUiLang(v);

/**
 * @param {{
 *   complete: Function | null,
 *   resolveClientIp: (req: object) => string,
 *   guard?: (req: object) => { ok: true } | { ok: false, status: number, error: string },
 *   llm?: { acquire: (req: object) => { ok: boolean, reason?: string, retryAfterSec?: number } | Promise<{ ok: boolean, reason?: string, retryAfterSec?: number }> },
 *   readLimiter?: { tryConsume: Function }, chatLimiter?: { tryConsume: Function, full?: Function, retryAfterSec?: Function },
 *   run?: typeof runAdvisor,
 *   news?: { get: () => Promise<object | null> } | null,
 *   liveNotes?: { ensure: (waitMs?: number) => Promise<void> } | null,
 *   log?: (msg: string) => void,
 *   chatLog?: (entry: object) => unknown,
 * }} deps
 */
export function createPatchRouter(deps) {
  const { complete, resolveClientIp } = deps;
  const log = deps.log ?? (() => {});
  const chatLog = deps.chatLog ?? (() => {});
  const isInternal = (req) => req.get?.('x-dota2ai-internal') === '1';
  const run = deps.run ?? runAdvisor;
  const readLimiter = deps.readLimiter ?? createSlidingWindowLimiter({ limit: 60, globalLimit: 2400, windowMs: 60_000 });
  const chatLimiter = deps.chatLimiter ?? createSlots({ limit: 8, windowMs: 60_000 });
  const chatGlobal = createSlots({ limit: 300, windowMs: 60_000 });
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
    return record(res, { ...runPatchTool('patch_overview', {}, { lang: langOf(req.query.lang) }), advisor: Boolean(complete) });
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
    const body = parseAdvisorBody(req.body);
    if (body.error) return res.status(400).json({ code: body.error, error: 'Invalid question' });
    // Nothing is spent on a turn that cannot be answered.
    if (!complete) return res.status(503).json({ code: 'unavailable', error: 'The advisor is not configured' });
    // Register disconnect handling BEFORE awaiting shared admission so a client leaving mid-acquire aborts immediately.
    const ac = new AbortController();
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) { gone = true; ac.abort(); } });
    // Reserve local caller/global slots first (with rollback on downstream refusal) so bursts cannot burn shared daily quota.
    const limits = [[chatLimiter, key(req), 429, 'rate_limited'], [chatGlobal, 'all', 503, 'busy']];
    const taken = [];
    const rollback = () => { for (const [l, k] of taken) l.refund?.(k); };
    for (const [limiter, k, status, code] of limits) {
      const g = limiter.tryConsume(k);
      if (!g.ok) { rollback(); res.set('Retry-After', String(g.retryAfterSec ?? 60)); return res.status(status).json({ code, error: 'Too many requests', retryAfterSec: g.retryAfterSec ?? 60 }); }
      taken.push([limiter, k]);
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
    if (gone || res.destroyed) return undefined;
    res.status(200);
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.flushHeaders?.();
    const send = (obj) => { if (!gone && !res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
    await fresh();
    if (gone || res.destroyed) return undefined;
    let sentDelta = false;
    try {
      const out = await run({
        complete, lang: body.lang, question: body.question, history: body.history, signal: ac.signal,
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
      if (out.status === 'ok') {
        if (sentDelta) {
          if (!out.stream_matches) send({ replace_text: out.text, ...(out.unverified.length ? { unverified: out.unverified } : {}) });
        } else {
          send({ text: out.text, ...(out.unverified.length ? { unverified: out.unverified } : {}) });
        }
      } else {
        if (sentDelta) send({ replace_text: '' });
        send({ error: out.status });
      }
      log(`patch chat -> ${out.status} tools=${out.tool_calls?.length ?? 0} in=${out.usage?.input ?? 0} out=${out.usage?.output ?? 0} unverified=${out.unverified?.length ?? 0}`);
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
    } catch (error) {
      if (!gone) {
        log(`patch chat failed: ${error?.name ?? 'error'}`);
        void chatLog({
          surface: 'patch_chat',
          lang: body.lang,
          turn: (body.history?.length ?? 0) + 1,
          question: body.question,
          status: 'failed',
          internal: isInternal(req),
        });
        if (sentDelta) send({ replace_text: '' });
        send({ error: 'failed' });
      }
    }
    send({ done: true });
    if (!res.writableEnded) res.end();
    return undefined;
  }));

  return router;
}
