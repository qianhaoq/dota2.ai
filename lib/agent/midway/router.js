import express from 'express';
import { asyncHandler } from '../../asyncHandler.js';
import { createSlidingWindowLimiter } from '../../rateLimiter.js';
import { rateLimitKey } from '../../rateLimitKey.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { injectMeta, SITE } from '../sharePreview.js';
import { CARNIVAL_ART, MIDWAY } from './event.js';
import { book } from './data.js';

// Sharing a guide in a squad chat should show the hero and opening plan.
// No user-supplied text or match identifier enters a link preview.
function preview(query) {
  const lang = normalizeUiLang(query.lang);
  const hero = book.heroFor(query.hero);
  const guide = hero && book.guideFor(hero.key, lang);
  const roll = hero && typeof query.roll === 'string' ? book.rollFor(hero.key, query.roll.split(',')) : [];
  const params = new URLSearchParams({ ...(hero && { hero: hero.key }), lang, ...(roll.length && { roll: roll.join(',') }) });
  return {
    title: [MIDWAY.title[lang], MIDWAY.difficulty[lang] + ' N5', guide?.hero].filter(Boolean).join(' · ') + ' | dota2.ai',
    description: guide ? guide.primary + ' · ' + guide.opening : MIDWAY.teaser[lang],
    url: SITE + '/pve?' + params,
    image: SITE + CARNIVAL_ART,
  };
}

/**
 * @param {{
 *   service: ReturnType<typeof import('./service.js').createMidwayService>,
 *   chat: ReturnType<typeof import('../advisorHttp.js').createAdvisorChat>,
 *   resolveClientIp: (req: object) => string,
 *   guard: (req: { headers: Record<string, string | string[] | undefined>, method?: string }) =>
 *     { ok: boolean, status?: number, error?: string },
 *   html?: (() => string | null) | null,
 * }} deps
 */
export function createMidwayRouter({ service, chat, resolveClientIp, guard, html = null }) {
  const router = express.Router();
  if (html) router.get('/pve', (req, res, next) => {
    const shell = html();
    if (!shell) return next();
    res.set('Cache-Control', 'no-cache').type('html').send(injectMeta(shell, preview(req.query)));
  });
  const throttle = (limit, globalLimit) => {
    const limiter = createSlidingWindowLimiter({ limit, globalLimit, windowMs: 60_000 });
    return (req, res, next) => {
      const gate = limiter.tryConsume(rateLimitKey(resolveClientIp(req)));
      if (gate.ok) return next();
      return res.status(429).set('Retry-After', String(gate.retryAfterSec))
        .json({ code: 'rate_limited', retryAfterSec: gate.retryAfterSec });
    };
  };

  const feed = asyncHandler(async (req, res) => {
    const discover = req.method === 'POST';
    if (discover) {
      const check = guard(req);
      if (!check.ok) return res.status(check.status).json({ code: 'forbidden', error: check.error });
    }
    const data = await service.updates(req.params.hero, req.query.lang, { discover });
    if (!data) return res.status(404).json({ code: 'unknown_hero' });
    return res.set('Cache-Control', 'no-store').json(data);
  });
  router.get('/api/pve/updates/:hero', throttle(60, 1500), feed);
  router.post('/api/pve/updates/:hero', throttle(8, 120), feed);
  router.get('/api/pve/matches/:id', throttle(15, 240), asyncHandler(async (req, res) => {
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    res.set('Cache-Control', 'no-store');
    const result = await service.readMatch(req.params.id, req.query.lang, {
      signal: ac.signal, souvenirs: req.query.souvenirs === '1',
    }).catch(error => { if (!ac.signal.aborted) throw error; });
    if (ac.signal.aborted) return;
    if (result.error) {
      const status = result.error === 'invalid_match' ? 400 : result.error === 'not_midway' ? 422 : 502;
      return res.status(status).json({ code: result.error });
    }
    return res.json(result.match);
  }));
  // No content logger, no public review store, no queue, including on failures.
  router.post('/api/pve/chat', chat({ name: 'midway', parse: service.parse, run: service.answer }));
  return router;
}
