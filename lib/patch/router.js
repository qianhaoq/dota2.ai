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
import { createAdvisorChat } from '../agent/advisorHttp.js';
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
 *   chat?: ReturnType<typeof createAdvisorChat>,
 *   news?: { get: () => Promise<object | null> } | null,
 *   liveNotes?: { ensure: (waitMs?: number) => Promise<void> } | null,
 *   balanceMonitor?: { down?: Function, healthySince?: Function } | null,
 *   modelDown?: Map<string, number> | null,
 *   modelKey?: string | null,
 *   manifestSecret?: string | Buffer | null,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 *   chatLog?: (entry: object) => unknown,
 * }} deps
 */
export function createPatchRouter(deps) {
  const { resolveClientIp } = deps;
  const complete = deps.complete ?? deps.engine?.complete ?? null;
  const readLimiter = deps.readLimiter ?? createSlidingWindowLimiter({ limit: 60, globalLimit: 2400, windowMs: 60_000 });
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

  const chat = deps.chat ?? createAdvisorChat(deps);
  router.post('/api/patch/chat', chat({
    name: 'patch', parse: parseAdvisorBody, run: deps.run ?? runAdvisor, before: fresh, aboutOf, chatLog: deps.chatLog,
  }));

  return router;
}
