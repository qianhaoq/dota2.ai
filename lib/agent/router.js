/**
 * HTTP surface of the review agent.
 *
 *   GET  /api/agent/:matchId                    is there a replay trace (for which heroes), or how far the parse is
 *   POST /api/agent/:matchId/prepare            start parsing the replay into a trace (202)
 *   (review and chat also take `model`: one of the ids the first route lists; none means the default)
 *   GET  /api/agent/:matchId/review?hero=&lang= none | running (+ tool steps) | ready (+ review) | failed | no_trace
 *   GET  /api/agent/:matchId/evidence?hero=&ref= the tool record behind a ref (what an evidence card shows)
 *   GET  /api/agent/:matchId/moment?hero=&t=    where the ten heroes were around a game time (what the page replays)
 *   GET  /api/agent/:matchId/track?hero=&from=&to= one hero's movement path & activity heatmap over a window (no model call)
 *   POST /api/agent/:matchId/review  {hero,lang} start the deep review (202), or the state it is already in
 *   POST /api/agent/:matchId/chat    {hero,lang,question,history}  SSE: {step} … {text, unverified?} {done}
 *   POST /api/agent/:matchId/feedback {hero,lang,version,finding,title,rating,reason?,id}  a reader's word on one finding
 *                                    of the stored review: right | wrong | useless (feedback.js). No model call.
 *   POST /internal/agent/run         {kind,matchId,hero?,lang?}    a queued parse or review, done inside this
 *                                    request (tasks.js). Only with `runAuth`, and only for a caller it accepts.
 *
 * Starting a review and each chat turn call a model: both pass the
 * same-origin guard, a per-caller limit and the shared LLM budget. Reads are
 * only rate limited. All IO is injected.
 */
import express from 'express';
import { asyncHandler } from '../asyncHandler.js';
import { createSlidingWindowLimiter } from '../rateLimiter.js';
import { rateLimitKey } from '../rateLimitKey.js';
import { parseChatBody } from './chat.js';
import { parseFeedback } from './feedback.js';
import { createSlots } from './slots.js';
import { RUN_PATH } from './tasks.js';
import { planKey } from './plans.js';
import { DEFAULT_AGENT_MODEL, modelId } from './models.js';
import { formatUsageLog } from './usage.js';
import { normalizeUiLang } from '../aiLanguage.js';
import { buildScoreboard } from './scoreboard.js';
import { parseAccountId } from './recent.js';
import { GENERIC, SITE, injectMeta, previewMeta, shareUrl } from './sharePreview.js';
import { resolveHero } from './replayTool.js';
import { matchupBrief, matchupLines } from '../data/reference/matchupBrief.js';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { normalizeMatchId } from '../../packages/review-engine/src/parseMatchId.js';
import { parseAccount } from '../../packages/cli/src/coachApi.js';

const MATCH_ID = /^[1-9]\d{0,12}$/;
/**
 * Said with every refusal to start a review or answer on this site's model: the ways to run the same coach on a
 * model of the reader's own, which do not wait on this site's budget (packages/dsh; an agent over MCP or the CLI).
 */
export const ALTERNATIVES = Object.freeze([
  Object.freeze({ id: 'dsh', url: 'https://dota2.ai/#ways-dsh' }),
  Object.freeze({ id: 'agent', url: 'https://dota2.ai/#ways' }),
]);
const heroOf = (v) => (typeof v === 'string' && /^[A-Za-z][A-Za-z _-]{0,39}$/.test(v.trim()) ? v.trim() : null);
const langOf = (v) => normalizeUiLang(v);
/** The plan a request names: a known one, none (null), or `false` for a value that is no plan — refused, not ignored. */
const planOfRequest = (v) => (v == null || v === '' ? null : planKey(v) ?? false);

/**
 * @param {{
 *   service: { availability?: Function, prepare?: Function, status?: Function, start?: Function, chat?: Function, evidence?: Function, moment?: Function, track?: Function, traceRaw?: Function, modelOf?: Function, lastFailure?: Function, feedback?: Function, run?: Function },
 *   getMatchDetail?: (id: number) => Promise<object>,
 *   mapError?: (error: unknown, isZh?: boolean) => { status: number, body: object },
 *   recent?: { get: (accountId: number) => Promise<object> },
 *   page?: { html: () => string | null, limiter?: { tryConsume: Function }, timeoutMs?: number, review?: Function },
 *   runAuth?: ((req: object) => Promise<boolean>) | null,
 *   resolveClientIp: (req: object) => string,
 *   guard?: (req: object) => { ok: true } | { ok: false, status: number, error: string },
 *   llm?: { acquire: (req: object) => { ok: boolean, reason?: string, retryAfterSec?: number } },
 *   readLimiter?: { tryConsume: Function }, reviewLimiter?: { tryConsume: Function }, chatLimiter?: { tryConsume: Function }, parseLimiter?: { tryConsume: Function },
 *   parseDailyMax?: number,
 *   parseDaily?: { full?: Function, check?: Function, retryAfterSec?: Function, tryConsume: Function, isAsync?: boolean },
 *   reviewDailyMax?: number, reviewHourlyMax?: number,
 *   reviewDaily?: { full?: Function, check?: Function, retryAfterSec?: Function, tryConsume: Function, isAsync?: boolean },
 *   chatDaily?: { full?: Function, check?: Function, retryAfterSec?: Function, tryConsume: Function, isAsync?: boolean },
 *   feedbackLimiter?: { tryConsume: Function }, feedbackDailyMax?: number,
 *   modelHourlyMax?: number,
 *   log?: (msg: string) => void,
 * }} deps
 */
export function createAgentRouter(deps) {
  const { service, resolveClientIp } = deps;
  const log = deps.log ?? (() => {});
  const readLimiter = deps.readLimiter ?? createSlidingWindowLimiter({ limit: 60, globalLimit: 2400, windowMs: 60_000 });
  // A deep review is a few hundred thousand tokens: five per caller per ten minutes (a new reader tries a few
  // of their games at once), sixty an hour overall.
  const reviewLimiter = deps.reviewLimiter ?? createSlots({ limit: 5, windowMs: 600_000 });
  const reviewGlobal = createSlots({ limit: deps.reviewHourlyMax ?? 60, windowMs: 3_600_000 });
  // And a daily ceiling on what this site pays for at all: past it the reader is pointed at the ways to run the
  // same review on a model of their own (the DSH plugin, an agent over MCP), which cost this site nothing.
  // None unless one is set (AGENT_REVIEW_DAILY_MAX): the hour's ceiling and the caller's limit bound the day.
  const reviewDaily = deps.reviewDaily ?? (deps.reviewDailyMax > 0 ? createSlots({ limit: deps.reviewDailyMax, windowMs: 86_400_000 }) : null);
  // Each model other than models.js's first has its own hourly ceiling as well (keyed by its id): they are priced
  // differently, and one of them must not be able to take the whole hour's reviews. By what the model is: one
  // that is this server's default keeps its ceiling.
  const modelGlobal = createSlots({ limit: deps.modelHourlyMax ?? 20, windowMs: 3_600_000 });
  /** `model`: what modelOfRequest gave (null: the default here). The id its ceiling is kept under, or null for none. */
  const ceilingOf = (model) => { const id = service.idOf ? service.idOf(model) : model; return id && id !== DEFAULT_AGENT_MODEL ? id : null; };
  /**
   * The model a request names: null (none, or the default by name), the id of another model offered here, or
   * `false` — refused, not ignored: a review is never written by a model the reader did not ask for.
   */
  const modelOfRequest = (v) => (v == null || v === '' ? null : typeof v === 'string' && service.modelOf ? service.modelOf(v) : false);
  const chatLimiter = deps.chatLimiter ?? createSlots({ limit: 12, windowMs: 60_000 });
  const chatGlobal = createSlots({ limit: 600, windowMs: 60_000 });
  // A day's follow-up answers on this site's model. server.js passes one counter shared with the coach's and the
  // patch advisor's answers.
  const chatDaily = deps.chatDaily ?? createSlots({ limit: 2000, windowMs: 86_400_000 });
  // A parse downloads ~50 MB and runs the extractor: five per caller per ten minutes, and a daily ceiling overall.
  const parseLimiter = deps.parseLimiter ?? createSlots({ limit: 5, windowMs: 600_000 });
  const parseDaily = deps.parseDaily ?? createSlots({ limit: deps.parseDailyMax ?? 300, windowMs: 86_400_000 });
  // A word on a finding is one small object written: thirty per caller per ten minutes (a review has three
  // findings, and a mind may change), and a daily ceiling on what is written at all.
  const feedbackLimiter = deps.feedbackLimiter ?? createSlots({ limit: 30, windowMs: 600_000 });
  const feedbackDaily = createSlots({ limit: deps.feedbackDailyMax ?? 5000, windowMs: 86_400_000 });
  const router = express.Router();
  const limited = (res, g) => { res.set('Retry-After', String(g.retryAfterSec)); return res.status(429).json({ code: 'rate_limited', error: 'Too many requests', retryAfterSec: g.retryAfterSec }); };
  const key = (req) => rateLimitKey(resolveClientIp(req));
  /** A request from one of our own browsers or scripts (the X-Dota2ai-Internal header): said in the log line, nothing else changes. */
  const ours = (req) => (req.get?.('x-dota2ai-internal') === '1' ? ' internal' : '');

  /**
   * Admit one request that will call a model, in one synchronous step: look
   * at every limit, then take the model budget, then take the slots. A
   * request refused anywhere leaves nothing reserved — not a review slot when
   * the model budget says no, not model budget when a limit is full.
   * `limits`: [limiter, key, 'caller' | 'all'].
   * Returns null when admitted, else the refusal ({ status, body }) for the
   * caller to answer with: a start shared by several requests is refused to
   * each of them, and each must get its own response.
   */
  function admit(req, limits) {
    const refusal = (kind, retryAfterSec, reason = null) => (reason === 'unavailable'
      ? { status: 503, body: { code: 'busy', error: 'Daily limit store unavailable; try again later', retryAfterSec: retryAfterSec ?? 60, alternatives: ALTERNATIVES } }
      : kind === 'caller'
        ? { status: 429, body: { code: 'rate_limited', error: 'Too many requests', retryAfterSec, alternatives: ALTERNATIVES } }
        : kind === 'daily'
          ? { status: 503, body: { code: 'daily_cap', error: "Today's reviews on this site's model are used up", retryAfterSec, alternatives: ALTERNATIVES } }
          : { status: 503, body: { code: 'busy', error: 'At capacity; try again later', retryAfterSec, alternatives: ALTERNATIVES } });
    for (const [limiter, k, kind] of limits) if (limiter.full?.(k)) return refusal(kind, limiter.retryAfterSec?.(k) ?? 60);
    const hasAsync = limits.some(([limiter]) => limiter.isAsync) || Boolean(deps.llm?.isAsync);
    if (!hasAsync) {
      if (deps.llm) {
        const b = deps.llm.acquire(req);
        if (!b.ok) return { status: b.reason === 'cost_guard' ? 503 : 429, body: { code: b.reason === 'cost_guard' ? 'busy' : 'rate_limited', error: 'Model budget reached; try again later', retryAfterSec: b.retryAfterSec ?? 60, alternatives: ALTERNATIVES } };
      }
      const taken = [];
      for (const [limiter, k, kind] of limits) {
        const g = limiter.tryConsume(k);
        if (!g.ok) { for (const [l, tk] of taken) l.refund?.(tk); return refusal(kind, g.retryAfterSec, g.reason); }
        taken.push([limiter, k]);
      }
      return null;
    }
    // Synchronously reserve all local limiters BEFORE awaiting any shared GCS cap so concurrent bursts from
    // the same caller are rejected locally without burning the shared daily counter. Any downstream refusal
    // rolls back every local reservation.
    const taken = [];
    const rollback = () => { for (const [l, tk] of taken) l.refund?.(tk); };
    for (const [limiter, k, kind] of limits) {
      if (limiter.isAsync) continue;
      const g = limiter.tryConsume(k);
      if (!g.ok) { rollback(); return refusal(kind, g.retryAfterSec, g.reason); }
      taken.push([limiter, k]);
    }
    return (async () => {
      try {
        for (const [limiter, k, kind] of limits) {
          if (limiter.isAsync && typeof limiter.check === 'function') {
            const pre = await limiter.check(k);
            if (!pre.ok) { rollback(); return refusal(kind, pre.retryAfterSec, pre.reason); }
          }
        }
        if (deps.llm) {
          const b = await deps.llm.acquire(req);
          if (!b.ok) { rollback(); return { status: b.reason === 'cost_guard' ? 503 : 429, body: { code: b.reason === 'cost_guard' ? 'busy' : 'rate_limited', error: 'Model budget reached; try again later', retryAfterSec: b.retryAfterSec ?? 60, alternatives: ALTERNATIVES } }; }
        }
        for (const [limiter, k, kind] of limits) {
          if (!limiter.isAsync) continue;
          const g = await limiter.tryConsume(k);
          if (!g.ok) { rollback(); return refusal(kind, g.retryAfterSec, g.reason); }
        }
        return null;
      } catch (err) {
        rollback();
        throw err;
      }
    })();
  }
  const refuse = (res, r) => { if (r.body?.retryAfterSec) res.set('Retry-After', String(r.body.retryAfterSec)); return res.status(r.status).json(r.body); };

  router.param('matchId', (req, res, next, id) => (MATCH_ID.test(id) ? next() : res.status(400).json({ code: 'invalid_match_id', error: 'Invalid match ID' })));

  // Static hero-vs-hero brief (committed snapshots only; no upstream call, no extra budget).
  // Registered before /api/agent/:matchId so "matchup" is not captured as :matchId.
  router.get('/api/agent/matchup', (req, res) => {
    const hero = typeof req.query.hero === 'string' ? req.query.hero.slice(0, 40) : '';
    const vs = typeof req.query.vs === 'string' ? req.query.vs.slice(0, 40) : '';
    if (!hero || !vs) return res.status(400).json({ code: 'invalid_input', error: 'hero and vs are required' });
    const rank = typeof req.query.rank === 'string' ? req.query.rank.slice(0, 20) : null;
    const brief = matchupBrief(hero, vs, { rank });
    if (brief.error) return res.status(400).json({ code: 'invalid_input', error: brief.error });
    res.set('Cache-Control', 'public, max-age=3600');
    return res.json({ ...brief, lines: { en: matchupLines(brief, 'en'), zh: matchupLines(brief, 'zh') } });
  });

  // A player's recent public matches (Steam friend code -> match picker).
  if (deps.recent) {
    router.get('/api/agent/players/:accountId/recent', asyncHandler(async (req, res) => {
      const accountId = parseAccountId(req.params.accountId);
      if (accountId == null) return res.status(400).json({ code: 'invalid_account', error: 'Not a Steam friend code' });
      const g = readLimiter.tryConsume(key(req));
      if (!g.ok) return limited(res, g);
      try {
        const body = await deps.recent.get(accountId);
        res.set('Cache-Control', 'private, max-age=60');
        return res.json(body);
      } catch (error) {
        const mapped = deps.mapError ? deps.mapError(error, req.query.lang === 'zh') : { status: 502, body: { error: 'Upstream unavailable' } };
        return res.status(mapped.status === 404 ? 404 : 502).json({ code: mapped.status === 404 ? 'not_found' : 'upstream', ...mapped.body });
      }
    }));
  }

  // The queue's delivery of a started parse or review. It is answered when the work is over: 200 when there is
  // nothing more to do (done, failed for good, nothing to run), 503 when the queue should deliver it again.
  if (deps.runAuth && service.run) {
    router.post(RUN_PATH, asyncHandler(async (req, res) => {
      if (!(await deps.runAuth(req))) return res.status(403).json({ code: 'forbidden', error: 'Forbidden' });
      let out;
      try { out = await service.run(req.body ?? {}); } catch (error) { log(`run failed kind=${req.body?.kind} match=${req.body?.matchId}: ${error?.name ?? 'error'}`); out = { status: 'interrupted' }; }
      const again = out.status === 'busy' || out.status === 'interrupted';
      log(`run ${req.body?.kind} match=${req.body?.matchId}${req.body?.hero ? ` hero=${req.body.hero}` : ''}${typeof req.body?.model === 'string' ? ` model=${req.body.model.slice(0, 40)}` : ''} -> ${out.status}`);
      if (res.writableEnded || res.destroyed) return undefined;
      return res.status(again ? 503 : 200).json({ status: out.status });
    }));
  }

  router.get('/api/agent/:matchId', asyncHandler(async (req, res) => {
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    res.set('Cache-Control', 'no-store');
    return res.json(await service.availability(req.params.matchId));
  }));

  // Factual 10-player match scoreboard (OpenDota / STRATZ / Steam GC).
  if (deps.getMatchDetail) {
    router.get('/api/agent/:matchId/scoreboard', asyncHandler(async (req, res) => {
      const g = readLimiter.tryConsume(key(req));
      if (!g.ok) return limited(res, g);
      let match;
      try {
        match = await deps.getMatchDetail(Number(req.params.matchId));
      } catch (error) {
        const mapped = deps.mapError ? deps.mapError(error, req.query.lang === 'zh') : { status: error?.status === 404 ? 404 : 502, body: { error: 'Could not load the match' } };
        return res.status(mapped.status).json({ code: mapped.status === 404 ? 'not_found' : 'upstream', ...mapped.body });
      }
      try {
        const board = buildScoreboard(match);
        res.set('Cache-Control', board.match.parsed ? 'public, max-age=300' : 'no-store');
        return res.json(board);
      } catch (error) {
        if (error?.code === 'INSUFFICIENT') {
          return res.status(422).json({ code: 'insufficient', error: 'OpenDota has no player data for this match yet' });
        }
        log(`scoreboard failed match=${req.params.matchId}: ${error?.message ?? error}`);
        return res.status(500).json({ code: 'internal', error: 'Could not build the scoreboard' });
      }
    }));
  }

  router.get('/api/agent/:matchId/trace', asyncHandler(async (req, res) => {
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const raw = service.traceRaw ? await service.traceRaw(req.params.matchId) : null;
    if (!raw) return res.status(404).json({ code: 'no_trace', error: 'No trace for this match' });
    res.set({ 'Content-Type': 'application/gzip', 'Cache-Control': 'private, max-age=3600' });
    return res.send(raw);
  }));

  function tryAdmitParse(req) {
    const callerKey = key(req);
    if (parseLimiter.full?.(callerKey)) return { status: 429, body: { code: 'rate_limited', error: 'Too many requests', retryAfterSec: parseLimiter.retryAfterSec(callerKey) } };
    if (parseDaily.full?.('all')) return { status: 503, body: { code: 'busy', error: 'Replay parsing is at capacity today', retryAfterSec: parseDaily.retryAfterSec('all') } };
    const g = parseLimiter.tryConsume(callerKey);
    if (!g.ok) return { status: 429, body: { code: 'rate_limited', error: 'Too many requests', retryAfterSec: g.retryAfterSec } };
    if (!parseDaily.isAsync) {
      parseDaily.tryConsume('all');
      return null;
    }
    return (async () => {
      try {
        const daily = await parseDaily.tryConsume('all');
        if (!daily.ok) {
          parseLimiter.refund?.(callerKey);
          return {
            status: 503,
            body: {
              code: 'busy',
              error: daily.reason === 'unavailable' ? 'Replay parsing limit store unavailable; try again later' : 'Replay parsing is at capacity today',
              retryAfterSec: daily.retryAfterSec ?? 60,
            },
          };
        }
        return null;
      } catch (err) {
        parseLimiter.refund?.(callerKey);
        throw err;
      }
    })();
  }

  /**
   * Start this match's parse for the caller of `req`: the one path the page's POST and an agent's tool call
   * share, with the same limits. Returns the HTTP answer as { status, body }; a refusal's body carries
   * `retryAfterSec`. `via`: said in the log line (' mcp').
   */
  async function startParse(req, matchId, via = '') {
    // Already there, already running, or known to be impossible: answer without spending a slot.
    const now = await service.availability(matchId);
    if (now.trace && !now.trace_outdated) return { status: 200, body: { status: 'ready' } };
    if (!now.can_parse) return now.trace ? { status: 200, body: { status: 'ready' } } : { status: 503, body: { status: 'unavailable' } };
    // Already running, or known to be impossible: answer without spending a slot. A failure that may pass
    // (no address yet, a download that broke) can be tried again, within the caller's limit.
    if (now.parse && (now.parse.status === 'running' || (now.parse.status === 'failed' && now.parse.final))) return { status: 200, body: now.parse };
    // Charged inside the parse's claim, and both limits looked at before either is taken: of several requests
    // for the same match arriving together only the one that starts the parse takes a slot, and a full day
    // does not cost the caller one.
    const out = await service.prepare(matchId, { admit: () => tryAdmitParse(req) });
    // Refused: every request that shared this start gets the refusal, each on its own response.
    if (out.status === 'refused') return out.refusal;
    log(`parse start match=${matchId} -> ${out.status}${ours(req)}${via}`);
    return { status: out.status === 'running' ? 202 : 200, body: out };
  }

  /** Start (or find) a review for the caller of `req`: shared by the page's POST and an agent's tool call. Same shape as startParse. */
  async function startReview(req, matchId, hero, lang, plan, model, via = '', { refresh = false } = {}) {
    // Already running or done: answer without spending anyone's budget (unless explicitly refreshing a stale prompt version).
    const now = await service.status(matchId, hero, lang, plan, model);
    const canUpgradeStale = refresh === true && now.status === 'ready' && now.stale_version === true;
    if (now.status !== 'none' && now.status !== 'failed' && !canUpgradeStale) return { status: now.status === 'no_trace' || now.status === 'unknown_hero' ? 404 : 200, body: now };
    // Nothing is spent on a request that cannot be served: no model, no start.
    if (!(await service.availability(matchId)).model_configured) return { status: 503, body: { status: 'unavailable', reason: 'model_not_configured' } };
    // Charged inside the job's claim: of several requests for the same review arriving together, only the one
    // that creates the job takes a slot and model budget; the others join it for free. An automatic trace
    // upgrade is subject to the same parseLimiter + parseDaily admission as /prepare (#365).
    const out = await service.start(matchId, hero, lang, {
      plan,
      model,
      ...(refresh === true ? { refresh: true } : {}),
      admit: () => admit(req, [[reviewLimiter, key(req), 'caller'], [reviewGlobal, 'all', 'all'], ...(reviewDaily ? [[reviewDaily, 'all', 'daily']] : []), ...(ceilingOf(model) ? [[modelGlobal, ceilingOf(model), 'all']] : [])]),
      admitParse: () => tryAdmitParse(req),
    });
    // Refused: every request that shared this start gets the refusal, each on its own response.
    if (out.status === 'refused') return out.refusal;
    log(`review start match=${matchId} hero=${hero} plan=${plan ?? 'none'}${model ? ` model=${model}` : ''}${refresh === true ? ' refresh=1' : ''} -> ${out.status}${ours(req)}${via}`);
    return { status: out.status === 'running' ? 202 : out.status === 'unavailable' ? 503 : 200, body: out };
  }
  /** An answer from startParse / startReview, on the response: a refusal says when to come back. */
  const answer = (res, r) => { if (r.body?.retryAfterSec) res.set('Retry-After', String(r.body.retryAfterSec)); return res.status(r.status).json(r.body); };

  router.post('/api/agent/:matchId/prepare', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    return answer(res, await startParse(req, req.params.matchId));
  }));

  router.get('/api/agent/:matchId/review', asyncHandler(async (req, res) => {
    const hero = heroOf(req.query.hero);
    if (!hero) return res.status(400).json({ code: 'invalid_hero', error: 'hero is required' });
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const plan = planOfRequest(req.query.plan);
    if (plan === false) return res.status(400).json({ code: 'invalid_plan', error: 'Unknown plan' });
    const model = modelOfRequest(req.query.model);
    if (model === false) return res.status(400).json({ code: 'invalid_model', error: 'Unknown model' });
    res.set('Cache-Control', 'no-store');
    return res.json(await service.status(req.params.matchId, hero, langOf(req.query.lang), plan, model));
  }));

  router.get('/api/agent/:matchId/evidence', asyncHandler(async (req, res) => {
    const hero = heroOf(req.query.hero);
    const ref = typeof req.query.ref === 'string' ? req.query.ref.slice(0, 120) : '';
    if (!hero || !ref) return res.status(400).json({ code: 'invalid_input', error: 'hero and ref are required' });
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const out = await service.evidence(req.params.matchId, hero, langOf(req.query.lang), ref);
    if (out.status !== 'ok') return res.status(404).json({ code: out.status, error: 'No such evidence' });
    // A record is a pure function of the replay: safe to cache.
    res.set('Cache-Control', 'private, max-age=3600');
    return res.json(out);
  }));

  router.get('/api/agent/:matchId/moment', asyncHandler(async (req, res) => {
    const hero = heroOf(req.query.hero);
    const t = typeof req.query.t === 'string' && /^-?\d{1,6}(\.\d{1,3})?$/.test(req.query.t) ? Number(req.query.t) : NaN;
    const hasTo = req.query.to != null && req.query.to !== '';
    const to = hasTo ? (typeof req.query.to === 'string' && /^-?\d{1,6}(\.\d{1,3})?$/.test(req.query.to) ? Number(req.query.to) : NaN) : null;
    if (!hero || !Number.isFinite(t) || (hasTo && (!Number.isFinite(to) || to < t))) {
      return res.status(400).json({ code: 'invalid_input', error: 'hero and t (game seconds, with optional to >= t) are required' });
    }
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const out = await service.moment(req.params.matchId, hero, langOf(req.query.lang), t, to);
    if (out.status !== 'ok') return res.status(404).json({ code: out.status, error: 'No such moment' });
    // Positions are a pure function of the replay: safe to cache.
    res.set('Cache-Control', 'private, max-age=3600');
    return res.json(out);
  }));

  router.get('/api/agent/:matchId/track', asyncHandler(async (req, res) => {
    const hero = heroOf(req.query.hero);
    const hasViewer = req.query.viewer != null && req.query.viewer !== '';
    const viewer = hasViewer ? heroOf(req.query.viewer) : null;
    const numParam = (v) => (typeof v === 'string' && /^-?\d{1,6}(\.\d{1,3})?$/.test(v) ? Number(v) : NaN);
    const hasFrom = req.query.from != null && req.query.from !== '';
    const hasTo = req.query.to != null && req.query.to !== '';
    const from = hasFrom ? numParam(req.query.from) : null;
    const to = hasTo ? numParam(req.query.to) : null;
    if (!hero || (hasViewer && !viewer) || (hasFrom && !Number.isFinite(from)) || (hasTo && !Number.isFinite(to)) || (from != null && to != null && from > to)) {
      return res.status(400).json({ code: 'invalid_input', error: 'hero is required; optional from and to must be game seconds with from <= to' });
    }
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const out = await service.track(req.params.matchId, hero, langOf(req.query.lang), { from, to, viewer });
    if (out.status === 'invalid_window') return res.status(400).json({ code: out.status, error: 'Invalid time window' });
    if (out.status !== 'ok') return res.status(404).json({ code: out.status, error: 'No such track' });
    // Movement track & heatmap are a pure function of the replay: safe to cache.
    res.set('Cache-Control', 'private, max-age=3600');
    return res.json(out);
  }));

  router.post('/api/agent/:matchId/review', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    const hero = heroOf(req.body?.hero);
    if (!hero) return res.status(400).json({ code: 'invalid_hero', error: 'hero is required' });
    const lang = langOf(req.body?.lang);
    const plan = planOfRequest(req.body?.plan);
    if (plan === false) return res.status(400).json({ code: 'invalid_plan', error: 'Unknown plan' });
    const model = modelOfRequest(req.body?.model);
    if (model === false) return res.status(400).json({ code: 'invalid_model', error: 'Unknown model' });
    const refresh = req.body?.refresh === true || req.body?.force === true;
    return answer(res, await startReview(req, req.params.matchId, hero, lang, plan, model, '', { refresh }));
  }));

  router.post('/api/agent/:matchId/feedback', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    const hero = heroOf(req.body?.hero);
    const value = parseFeedback(req.body);
    if (!hero || !value) return res.status(400).json({ code: 'invalid_input', error: 'hero, version, finding, title, rating and id are required; reason must belong to the rating' });
    const plan = planOfRequest(req.body?.plan);
    if (plan === false) return res.status(400).json({ code: 'invalid_plan', error: 'Unknown plan' });
    const model = modelOfRequest(req.body?.model);
    if (model === false) return res.status(400).json({ code: 'invalid_model', error: 'Unknown model' });
    if (!service.feedback) return res.status(503).json({ code: 'unavailable', error: 'Feedback is not kept here' });
    // The day's ceiling is looked at before the caller is charged, and taken only for a request that was let in.
    if (feedbackDaily.full('all')) { const retryAfterSec = feedbackDaily.retryAfterSec('all') ?? 3600; res.set('Retry-After', String(retryAfterSec)); return res.status(503).json({ code: 'busy', error: 'At capacity; try again later', retryAfterSec }); }
    const g = feedbackLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    feedbackDaily.tryConsume('all');
    const out = await service.feedback(req.params.matchId, hero, langOf(req.body?.lang), { plan, model, value });
    if (out.status === 'ok') return res.json({ status: 'ok' });
    if (out.status === 'unavailable') return res.status(503).json({ code: 'unavailable', error: 'Feedback could not be kept' });
    // No such review, no such finding in it, or another finding stands there now: nothing is written.
    return res.status(404).json({ code: out.status, error: 'No such finding to speak of' });
  }));

  router.post('/api/agent/:matchId/chat', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    const body = parseChatBody(req.body);
    if (body.error) return res.status(400).json({ code: body.error, error: 'Invalid chat request' });
    if (!heroOf(body.hero)) return res.status(400).json({ code: 'invalid_hero', error: 'hero is required' });
    const model = modelOfRequest(body.model);
    if (model === false) return res.status(400).json({ code: 'invalid_model', error: 'Unknown model' });
    // Listen for the caller leaving before the first await: one who is gone by the time the trace is read
    // must not be admitted, and a paid investigation must not run for a closed connection.
    const ac = new AbortController();
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) { gone = true; ac.abort(); } });
    // Nothing is spent on a turn that cannot be answered: no replay trace, a hero not in it, no model.
    const avail = await service.availability(req.params.matchId);
    if (gone) return undefined;
    const cannot = !avail.trace ? 'no_trace' : !avail.heroes.some((h) => h.hero === body.hero.trim().toLowerCase().replace(/[\s-]+/g, '_')) ? 'unknown_hero' : !avail.model_configured ? 'unavailable' : null;
    if (cannot) {
      res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify({ error: cannot })}\n\ndata: ${JSON.stringify({ done: true })}\n\n`);
      return res.end();
    }
    const no = await admit(req, [[chatLimiter, key(req), 'caller'], [chatGlobal, 'all', 'all'], [chatDaily, 'all', 'daily']]);
    if (gone) return undefined;
    if (no) return refuse(res, no);
    res.status(200);
    res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    res.flushHeaders?.();
    const send = (obj) => { if (!gone && !res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
    try {
      const out = await service.chat({
        matchId: req.params.matchId, hero: body.hero, lang: body.lang, plan: body.plan, model, question: body.question, history: body.history, signal: ac.signal,
        onEvent: (e) => { if (e.type === 'tool_start') send({ step: { tool: e.name, args: e.args } }); },
      });
      if (out.status === 'ok') send({ text: out.text, ...(out.unverified.length ? { unverified: out.unverified } : {}) });
      else send({ error: out.status });
      // One line per turn: how it went, never what was asked.
      log(`chat match=${req.params.matchId} hero=${body.hero} plan=${body.plan ?? 'none'}${model ? ` model=${model}` : ''} -> ${out.status} tools=${out.tool_calls?.length ?? 0} ${formatUsageLog(out.usage)} unverified=${out.unverified?.length ?? 0}`);
    } catch (error) {
      if (!gone) { log(`chat failed match=${req.params.matchId}: ${error?.name ?? 'error'}`); send({ error: 'failed' }); }
    }
    send({ done: true });
    if (!res.writableEnded) res.end();
    return undefined;
  }));

  // Link previews for crawlers (/ and /r/:pageMatchId). Uses :pageMatchId so invalid IDs fall through to
  // the SPA shell with generic meta tags instead of tripping router.param('matchId') JSON 400.
  if (deps.page) {
    router.get('/', (req, res, next) => {
      const html = deps.page.html();
      if (!html) return next();
      const lang = normalizeUiLang(req.query.lang);
      res.set('Cache-Control', 'no-cache');
      res.type('html').send(injectMeta(html, { ...GENERIC[lang], image: null, url: `${SITE}/${lang === 'en' ? '' : `?lang=${lang}`}` }));
    });
    const pageLimiter = deps.page.limiter ?? createSlidingWindowLimiter({ limit: 30, globalLimit: 600, windowMs: 60_000 });
    const timeoutMs = deps.page.timeoutMs ?? 2500;
    router.get('/r/:pageMatchId', asyncHandler(async (req, res, next) => {
      const html = deps.page.html();
      if (!html) return next();
      const lang = normalizeUiLang(req.query.lang);
      const rawId = String(req.params.pageMatchId ?? '');
      const validId = MATCH_ID.test(rawId) && Number(rawId) <= 2 ** 40;
      const matchNum = validId ? Number(rawId) : null;
      const ref = typeof req.query.ref === 'string' && /^(team|share)$/.test(req.query.ref) ? req.query.ref : null;
      if (ref && validId) log(`share-visit ref=${ref} match=${matchNum}`);
      const rawSlot = Number(req.query.p);
      const slot = req.query.p !== undefined && Number.isInteger(rawSlot) && rawSlot >= 0 && rawSlot <= 9 ? rawSlot : null;
      const rawPos = Number(req.query.pos);
      const pos = slot != null && req.query.pos !== undefined && Number.isInteger(rawPos) && rawPos >= 1 && rawPos <= 5 ? rawPos : null;
      const hero = typeof req.query.hero === 'string' && /^[a-z][a-z0-9_]{1,39}$/.test(req.query.hero) ? req.query.hero : null;
      const plan = hero ? planKey(typeof req.query.plan === 'string' ? req.query.plan : null) : null;
      const model = hero ? modelId(req.query.model) : null;
      const urlLang = lang === 'en' ? null : lang;
      const url = !validId ? null : hero
        ? shareUrl(matchNum, { hero, plan, model, lang: urlLang })
        : shareUrl(matchNum, { slot, pos, lang: urlLang });
      let meta = { ...GENERIC[lang], image: null, url };
      if (validId && deps.getMatchDetail && pageLimiter.tryConsume(key(req)).ok) {
        let timer; let verdictTimer;
        try {
          const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('preview timeout')), timeoutMs); });
          const verdictOf = hero && deps.page.review
            ? Promise.race([
              Promise.resolve().then(() => deps.page.review(matchNum, hero, lang, plan, model)).then((r) => (typeof r?.verdict === 'string' ? r.verdict : null), () => null),
              new Promise((r) => { verdictTimer = setTimeout(() => r(null), Math.floor(timeoutMs * 0.8)); }),
            ])
            : Promise.resolve(null);
          const [match, verdict] = await Promise.race([Promise.all([deps.getMatchDetail(matchNum), verdictOf]), deadline]);
          const board = buildScoreboard(match);
          const heroId = hero ? heroByKey(hero)?.id ?? null : null;
          const seat = hero ? board.players.find((p) => (heroId != null && p.hero?.id === heroId) || p.hero?.slug === hero)?.slot ?? null : slot;
          meta = previewMeta(board, { slot: seat, lang, url, verdict: seat != null ? verdict : null });
        } catch {
          // Generic preview; the SPA reports the real error to the viewer.
        } finally {
          clearTimeout(timer);
          clearTimeout(verdictTimer);
        }
      }
      res.set('Cache-Control', 'no-cache');
      res.type('html').send(injectMeta(html, meta));
    }));
  }

  const mcpError = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });

  /**
   * The same review, scoreboard, recent games, matchup and replay Q&A for an agent's tool call (/mcp),
   * as the caller of `req`: its reads count on readLimiter, its starts/chats on the same limits and model
   * budget as the page's. There is no same-origin guard: agents are not browsers.
   */
  router.forRequest = (req, res) => {
    const callerKey = key(req);
    const ac = new AbortController();
    let gone = false;
    const markGone = () => { if (!res?.writableEnded) { gone = true; ac.abort(); } };
    if (res) {
      if (res.destroyed || req?.destroyed) markGone();
      else res.on?.('close', markGone);
    }
    const readGate = () => {
      const g = readLimiter.tryConsume(callerKey);
      if (!g.ok) {
        if (res && !res.headersSent) res.set('Retry-After', String(g.retryAfterSec));
        throw mcpError('RATE_LIMITED', `Rate limited: try again in ${g.retryAfterSec}s`, { retryAfterSec: g.retryAfterSec });
      }
    };
    const matchIdOf = (raw) => {
      const s = normalizeMatchId(raw);
      if (!s || !MATCH_ID.test(s)) throw mcpError('INVALID_INPUT', `Not a match id: ${String(raw ?? '').trim() || '(empty)'}`);
      return s;
    };
    return {
      surface: 'remote_mcp',
      read: () => readLimiter.tryConsume(callerKey),
      validMatch: (id) => MATCH_ID.test(String(id)),
      availability: (id) => service.availability(String(id)),
      status: (id, hero, lang) => service.status(String(id), hero, langOf(lang), null, null),
      lastFailure: (id, hero, lang) => (service.lastFailure ? service.lastFailure(String(id), hero, langOf(lang), null, null) : Promise.resolve(null)),
      prepare: (id) => startParse(req, String(id), ' mcp'),
      start: (id, hero, lang, opts) => startReview(req, String(id), hero, langOf(lang), null, null, ' mcp', opts),
      async scoreboard(matchIdRaw) {
        const id = matchIdOf(matchIdRaw);
        if (!deps.getMatchDetail) throw mcpError('NOT_FOUND', 'Scoreboard is not enabled');
        readGate();
        try {
          return buildScoreboard(await deps.getMatchDetail(Number(id)));
        } catch (error) {
          if (error?.code === 'INSUFFICIENT') throw mcpError('NOT_FOUND', 'OpenDota has no player data for this match yet');
          const mapped = deps.mapError ? deps.mapError(error, false) : { status: error?.status === 404 ? 404 : 502 };
          throw mcpError(mapped.status === 404 ? 'NOT_FOUND' : 'UPSTREAM', mapped.status === 404 ? 'Match not found' : 'Could not load the match right now');
        }
      },
      async recent(account) {
        let accountId;
        try { accountId = parseAccount(account); } catch (error) { throw mcpError('INVALID_INPUT', error.message); }
        if (!deps.recent) throw mcpError('NOT_FOUND', 'Recent games are not enabled');
        readGate();
        try {
          return await deps.recent.get(Number(accountId));
        } catch (error) {
          const mapped = deps.mapError ? deps.mapError(error, false) : { status: error?.status === 404 ? 404 : 502 };
          throw mcpError(mapped.status === 404 ? 'NOT_FOUND' : 'UPSTREAM', mapped.status === 404 ? 'No such player' : 'Could not load recent games right now');
        }
      },
      async matchup(hero, vs, rank) {
        const brief = matchupBrief(String(hero ?? '').slice(0, 40), String(vs ?? '').slice(0, 40), { rank: rank == null ? null : String(rank).slice(0, 20) });
        if (brief.error) throw mcpError('INVALID_INPUT', brief.error);
        return { ...brief, lines: { en: matchupLines(brief, 'en'), zh: matchupLines(brief, 'zh') } };
      },
      async ask(matchIdRaw, heroRaw, questionRaw, { lang = 'en' } = {}) {
        const id = matchIdOf(matchIdRaw);
        const question = String(questionRaw ?? '').trim();
        if (!question || question.length > 500) throw mcpError('INVALID_INPUT', 'question must be 1–500 characters');
        if (heroRaw == null || String(heroRaw).trim() === '') throw mcpError('INVALID_INPUT', 'hero is required');
        if (gone) throw mcpError('UPSTREAM', 'Caller disconnected');
        const avail = await service.availability(id);
        if (gone) throw mcpError('UPSTREAM', 'Caller disconnected');
        if (!avail.trace) throw mcpError('NOT_FOUND', 'This match has no parsed replay trace yet. Call replay_review first to parse the Valve replay.', { reason: 'no_trace' });
        const resolvedHero = resolveHero(avail.heroes, heroRaw);
        if (!resolvedHero) throw mcpError('INVALID_INPUT', `Hero not in this match: ${heroRaw}`);
        if (!avail.model_configured) throw mcpError('UPSTREAM', 'Replay chat model is not configured on this server right now');
        const no = await admit(req, [[chatLimiter, callerKey, 'caller'], [chatGlobal, 'all', 'all'], [chatDaily, 'all', 'daily']]);
        if (gone) throw mcpError('UPSTREAM', 'Caller disconnected');
        if (no) {
          if (res && !res.headersSent && no.body?.retryAfterSec) res.set('Retry-After', String(no.body.retryAfterSec));
          throw mcpError(no.status === 429 ? 'RATE_LIMITED' : 'UPSTREAM', no.body?.error ?? 'Too many requests', { retryAfterSec: no.body?.retryAfterSec });
        }
        const out = await service.chat({
          matchId: id,
          hero: resolvedHero.hero,
          lang: langOf(lang),
          plan: null,
          model: null,
          question,
          history: [],
          signal: ac.signal,
        });
        if (out.status !== 'ok') throw mcpError('UPSTREAM', 'Could not answer from the replay right now');
        log(`chat match=${id} hero=${resolvedHero.hero} via=mcp -> ${out.status} tools=${out.tool_calls?.length ?? 0} ${formatUsageLog(out.usage)} unverified=${out.unverified?.length ?? 0}`);
        return {
          match_id: Number(id),
          hero: resolvedHero.hero,
          lang: langOf(lang),
          answer: out.text,
          source: 'replay',
          surface: 'remote_mcp',
          unverified: out.unverified ?? [],
        };
      },
    };
  };
  return router;
}
