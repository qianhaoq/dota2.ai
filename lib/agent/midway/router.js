import express from 'express';
import { asyncHandler } from '../../asyncHandler.js';
import { createSlidingWindowLimiter } from '../../rateLimiter.js';
import { rateLimitKey } from '../../rateLimitKey.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { injectMeta, SITE } from '../sharePreview.js';
import { CARNIVAL_ART, MIDWAY } from './event.js';
import { book, drills, encounters, n5Meta, rooms } from './data.js';
import { nameOf, stages } from './guide.js';

// Sharing a hero page in a squad chat should show the hero and its measured N5 stats.
// No user-supplied text or match identifier enters a link preview.
function preview(query) {
  const lang = normalizeUiLang(query.lang);
  const hero = book.heroFor(query.hero);
  const summary = hero && n5Meta.heroSummary(hero.key, lang);
  const roll = hero && typeof query.roll === 'string' ? book.rollFor(hero.key, query.roll.split(',')) : [];
  const params = new URLSearchParams({ ...(hero && { hero: hero.key }), lang, ...(roll.length && { roll: roll.join(',') }) });
  const title = [MIDWAY.title[lang], MIDWAY.difficulty[lang] + ' N5', summary?.hero];
  let description = MIDWAY.teaser[lang];
  const L = value => nameOf(value, lang);
  const known = (table, key) => typeof key === 'string' && Object.hasOwn(table, key);
  if (summary) {
    const topOpen = summary.opening_souvenirs[0];
    const topItems = summary.final_items.slice(0, 3).map(it => it.name).join(' · ');
    description = [
      `#${summary.rank} ${summary.win_rate_pct}% N5 (${summary.runs})`,
      topOpen ? `${topOpen.name} ${topOpen.win_pct}%` : null,
      topItems || null,
    ].filter(Boolean).join(' · ');
  }
  // Match the page's precedence. A typed HP value, notes, match ID or
  // arbitrary free-form query never gets promoted to public metadata.
  if (known(drills, query.move)) {
    const d = drills[query.move][lang];
    params.set('move', query.move);
    title.push(d.title);
    description = [d.signal, ...d.steps].join(' ');
  } else if (known(encounters, query.boss)) {
    const row = encounters[query.boss];
    const attack = row.attacks.find(a => a.key === query.attack);
    params.set('boss', query.boss);
    title.push(L(row.name));
    if (attack) {
      params.set('attack', attack.key);
      title.push(L(attack.cue));
      description = L(attack.play) + ' ' + L(attack.save);
    } else description = L(row.lead);
  } else if (known(rooms, query.room)) {
    const room = rooms[query.room];
    params.set('room', query.room);
    title.push(L(room.name));
    description = L(room.play);
  }
  if (!params.has('room') && !params.has('boss') && query.phase === 'encore') {
    params.set('phase', 'encore');
    title.push(L(stages.encore));
  }
  return {
    title: title.filter(Boolean).join(' · ') + ' | dota2.ai',
    description,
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
 *   admitParse?: ((req: object) => any) | null,
 *   admitUploadSign?: ((req: object) => any) | null,
 *   manifestSecret?: string | Buffer | null,
 * }} deps
 */
export function createMidwayRouter({ service, chat, resolveClientIp, guard, html = null, admitParse = null, admitUploadSign = null, manifestSecret = null }) {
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
  // The N5-only table of all heroes (#800): public sample data, no parameter and nothing about the caller.
  // `n5: null` is "not readable now" — a table with no heroes is never sent.
  router.get('/api/pve/n5/heroes', throttle(60, 1500), asyncHandler(async (_req, res) => {
    const n5 = typeof service.n5Heroes === 'function' ? await service.n5Heroes() : null;
    return res.set('Cache-Control', 'no-store').json({ n5: n5 ?? null });
  }));
  router.get('/api/pve/matches/:id', throttle(15, 240), asyncHandler(async (req, res) => {
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    res.set('Cache-Control', 'no-store');
    const result = await (service.readMatchWithTrace ?? service.readMatch)(req.params.id, req.query.lang, {
      signal: ac.signal, souvenirs: req.query.souvenirs === '1', hero: req.query.hero,
    }).catch(error => { if (!ac.signal.aborted) throw error; });
    if (ac.signal.aborted) return;
    if (result.error) {
      const status = result.error === 'invalid_match' ? 400 : result.error === 'not_midway' ? 422 : 502;
      return res.status(status).json({ code: result.error });
    }
    return res.json(result.match);
  }));
  // A player's event runs by public account id. No account is stored or logged; the list has no difficulty.
  router.get('/api/pve/players/:accountId/runs', throttle(12, 300), asyncHandler(async (req, res) => {
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    res.set('Cache-Control', 'no-store');
    if (typeof service.readRuns !== 'function') return res.status(502).json({ code: 'runs_unavailable' });
    const result = await service.readRuns(req.params.accountId, { signal: ac.signal })
      .catch(error => { if (!ac.signal.aborted) throw error; });
    if (ac.signal.aborted) return;
    if (result.error) {
      const status = result.error === 'invalid_account' ? 400 : result.error === 'runs_busy' ? 503 : 502;
      return res.status(status).json({ code: result.error });
    }
    return res.json(result.data);
  }));
  router.get('/api/pve/matches/:id/trace', throttle(30, 600), asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const result = await service.readTraceSummary(req.params.id, req.query.hero, req.query.lang);
    if (result.error) return res.status(400).json({ code: result.error });
    return res.json(result.data);
  }));
  const sendRefusal = (res, refusal) => {
    const retryAfterSec = refusal?.body?.retryAfterSec;
    if (Number.isFinite(retryAfterSec) && retryAfterSec > 0) {
      res.set('Retry-After', String(Math.ceil(retryAfterSec)));
    }
    return res.status(refusal?.status ?? 503).json(refusal?.body ?? { code: 'busy' });
  };
  router.post('/api/pve/matches/:id/prepare', throttle(6, 90), asyncHandler(async (req, res) => {
    const check = guard(req);
    if (!check.ok) return res.status(check.status).json({ code: 'forbidden', error: check.error });
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    res.set('Cache-Control', 'no-store');
    const result = await service.prepareTrace(req.params.id, req.body?.lang ?? req.query.lang, {
      signal: ac.signal,
      ...(admitParse ? { admit: () => admitParse(req) } : {}),
    }).catch(error => { if (!ac.signal.aborted) throw error; });
    if (ac.signal.aborted) return;
    if (result.error) {
      const status = result.error === 'invalid_match' ? 400 : result.error === 'not_midway' ? 422 : 502;
      return res.status(status).json({ code: result.error });
    }
    if (result.data?.status === 'refused' && result.data.refusal) {
      return sendRefusal(res, result.data.refusal);
    }
    const status = result.data?.status === 'unavailable' ? 503 : 200;
    return res.status(status).json(result.data);
  }));
  router.post('/api/pve/matches/:id/upload-url', throttle(6, 90), asyncHandler(async (req, res) => {
    const check = guard(req);
    if (!check.ok) return res.status(check.status).json({ code: 'forbidden', error: check.error });
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    res.set('Cache-Control', 'no-store');
    const bytes = Number(req.body?.bytes);
    const result = await service.createUploadUrl(req.params.id, bytes, req.body?.lang ?? req.query.lang, {
      signal: ac.signal,
      ...(admitUploadSign ? { admit: () => admitUploadSign(req) } : {}),
    }).catch(error => { if (!ac.signal.aborted) throw error; });
    if (ac.signal.aborted) return;
    if (result.error) {
      const status = result.error === 'invalid_match' ? 400 : result.error === 'not_midway' ? 422 : 502;
      return res.status(status).json({ code: result.error });
    }
    if (result.data?.status === 'refused' && result.data.refusal) {
      return sendRefusal(res, result.data.refusal);
    }
    const code = result.data?.status;
    const status = code === 'ok' || code === 'already_parsed' ? 200
      : code === 'invalid_size' ? 400
      : code === 'too_large' ? 413
      : code === 'parse_running' ? 409
      : code === 'upload_not_configured' ? 503
      : 500;
    return res.status(status).json(result.data);
  }));
  router.post('/api/pve/matches/:id/prepare-uploaded', throttle(6, 90), asyncHandler(async (req, res) => {
    const check = guard(req);
    if (!check.ok) return res.status(check.status).json({ code: 'forbidden', error: check.error });
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    res.set('Cache-Control', 'no-store');
    const uploadKey = typeof req.body?.upload_key === 'string' ? req.body.upload_key : '';
    const result = await service.prepareUploaded(req.params.id, uploadKey, req.body?.lang ?? req.query.lang, {
      signal: ac.signal,
      ...(admitParse ? { admit: () => admitParse(req) } : {}),
    }).catch(error => { if (!ac.signal.aborted) throw error; });
    if (ac.signal.aborted) return;
    if (result.error) {
      const status = result.error === 'invalid_match' ? 400 : result.error === 'not_midway' ? 422 : 502;
      return res.status(status).json({ code: result.error });
    }
    if (result.data?.status === 'refused' && result.data.refusal) {
      return sendRefusal(res, result.data.refusal);
    }
    const code = result.data?.status;
    const status = code === 'invalid_upload_key' ? 400
      : code === 'upload_not_configured' || code === 'unavailable' ? 503
      : 200;
    return res.status(status).json(result.data);
  }));
  // Agent-Core N5 Hero Guide: read-only cache peek + cached/personalized streaming generation.
  router.get('/api/pve/guide/:hero', throttle(60, 1500), asyncHandler(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (typeof service.parseGuide !== 'function' || typeof service.readCachedGuide !== 'function') {
      return res.json({ status: 'miss' });
    }
    const parsed = service.parseGuide({ hero: req.params.hero, lang: req.query.lang });
    if (parsed.error) return res.status(404).json({ code: parsed.error });
    const hit = await service.readCachedGuide(parsed, { ...(manifestSecret ? { manifestSecret } : {}) });
    if (!hit) return res.json({ status: 'miss' });
    return res.json({ status: 'hit', guide: hit });
  }));
  if (typeof service.parseGuide === 'function' && typeof service.generateGuide === 'function') {
    router.post('/api/pve/guide', chat({
      name: 'midway_guide',
      parse: service.parseGuide,
      readCache: service.readCachedGuide,
      run: service.generateGuide,
      aboutOf: service.aboutOf,
    }));
  }
  // No content logger, no public review store, no queue, including on failures.
  router.post('/api/pve/chat', chat({ name: 'midway', parse: service.parse, run: service.answer, aboutOf: service.aboutOf }));
  return router;
}
