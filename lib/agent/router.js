/**
 * HTTP surface of the review agent.
 *
 *   GET  /api/agent/study/:hero                 one public study, no model call
 *   GET  /api/agent/study/:hero/plays/:reading  version-bound samples around cited times
 *   GET  /api/agent/study/:hero/counters/:foe   separate item study list or one saved excerpt
 *   GET  /api/agent/:matchId                    is there a replay trace (for which heroes), or how far the parse is
 *   POST /api/agent/:matchId/prepare            start parsing the replay into a trace (202)
 *   (review and chat also take `model`: one of the ids the first route lists; none means the default)
 *   GET  /api/agent/:matchId/review?hero=&lang= none | running (+ tool steps) | ready (+ review) | failed | no_trace
 *   GET  /api/agent/:matchId/evidence?hero=&ref= the tool record behind a ref (what an evidence card shows)
 *   GET  /api/agent/:matchId/playback?hero=&lang=  full-match spatial samples and whitelisted log events
 *   POST /api/agent/:matchId/clip   {from,to}      optional approved client recording, silent WebM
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
import { gzip } from 'node:zlib';
import { heroReader, studyExcerpt, defenseStudy } from './study/reader.js';
import { promisify } from 'node:util';
import { asyncHandler } from '../asyncHandler.js';
import { createSlidingWindowLimiter } from '../rateLimiter.js';
import { rateLimitKey } from '../rateLimitKey.js';
import { createSlots } from './slots.js';
import { createHttpAdmitter, sendRefusal } from './httpAdmit.js';
import { GROK_DEFAULT_CHAT_DAILY_MAX, GROK_DEFAULT_REVIEW_DAILY_MAX } from './grokChannel.js';
import { RUN_PATH } from './tasks.js';
import { DEFAULT_AGENT_MODEL, modelId } from './models.js';
import { formatUsageLog } from './usage.js';
import { normalizeUiLang } from '../aiLanguage.js';
import { validateSameOrigin } from '../matchReview/reviewRequestGuard.js';
import { buildScoreboard } from './scoreboard.js';
import { packPlayback } from './playbackColumns.js';
import { readerScoreboard } from './matchFacts.js';
import { parseAccountId } from './recent.js';
import { buildPlayerDossier, parsePlayerCoachBody, parsePlayerHeroFilter, parsePlayerScope } from './playerReview/index.js';
import { injectMeta, previewMeta, shareUrl } from './sharePreview.js';
import { GENERIC, PUBLIC_PATHS, PUBLIC_URLS, SITE, publicPageMeta } from './publicPages.js';
import { resolveHero } from './replayTool.js';
import { matchupBrief, matchupLines } from '../data/reference/matchupBrief.js';
import { dispatchMechanicsQuery, dispatchWikiQuery } from './wikiLookup.js';
import { siteChatErrorCode } from './modelFailure.js';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { normalizeMatchId } from '../../packages/review-engine/src/parseMatchId.js';
import { parseAccount } from '../../packages/cli/src/coachApi.js';
import {
  BYOK_CHAT_MAX_MS,
  BYOK_KEEPALIVE_MS,
  BYOK_REVIEW_MAX_MS,
  byokErrorCode,
  createByokConcurrencyGuard,
  parseByokHeader,
} from './byok.js';
import {
  MATCH_ID,
  chatPreconditionError,
  createAgentHandlers,
  langOf,
  parseChatRequest,
  parseEvidenceQuery,
  parseMomentQuery,
  parsePlaybackQuery,
  parseReviewPostBody,
  parseReviewQuery,
  parseTeamAuditPostRequest,
  parseTeamAuditQueryRequest,
  parseTrackQuery,
  unsupportedModeReply,
} from './httpContract.js';
import { GROK_BOT_URL } from './publicUrls.js';

/**
 * Said with refusals to start a review or answer on this site's model: own-model options
 * (DSH, which does not wait on this site's budget) and other entry points (Grok Bot, MCP/CLI).
 */
export const ALTERNATIVES = Object.freeze([
  Object.freeze({ id: 'dsh', url: 'https://dota2.ai/#ways-dsh' }),
  Object.freeze({ id: 'grok', url: GROK_BOT_URL }),
  Object.freeze({ id: 'agent', url: 'https://dota2.ai/#ways' }),
]);

/**
 * @param {{
 *   service: { availability?: Function, prepare?: Function, status?: Function, start?: Function, chat?: Function, evidence?: Function, moment?: Function, track?: Function, traceRaw?: Function, modelOf?: Function, lastFailure?: Function, feedback?: Function, run?: Function },
 *   getMatchDetail?: (id: number) => Promise<object>,
 *   mapError?: (error: unknown, isZh?: boolean) => { status: number, body: object },
 *   recent?: { get: (accountId: number) => Promise<object> },
 *   playerProfile?: { get: (accountId: number) => Promise<object>, resolveVanity?: (vanity: string) => Promise<object> },
 *   archiveScheduler?: { scheduleForAccount?: (accountId: number, opts?: { recentMatches?: any[] }) => any } | null,
 *   page?: { html: () => string | null, limiter?: { tryConsume: Function }, timeoutMs?: number, review?: Function },
 *   runAuth?: ((req: object) => Promise<boolean>) | null,
 *   resolveClientIp: (req: object) => string,
 *   checkReviewReserve?: (model: string | null) => boolean | Promise<boolean>,
 *   freeReviewPause?: (model: string | null) => {reason:string,retry_in_sec?:number} | null,
 *   guard?: (req: object) => { ok: true } | { ok: false, status: number, error: string },
 *   llm?: { acquire: (req: object) => { ok: boolean, reason?: string, retryAfterSec?: number } },
 *   readLimiter?: { tryConsume: Function }, reviewLimiter?: { tryConsume: Function }, chatLimiter?: { tryConsume: Function }, parseLimiter?: { tryConsume: Function }, uploadSignLimiter?: { tryConsume: Function },
 *   parseDailyMax?: number,
 *   parseDaily?: { full?: Function, check?: Function, retryAfterSec?: Function, tryConsume: Function, isAsync?: boolean },
 *   uploadSignLimiter?: { full?: Function, retryAfterSec?: Function, tryConsume: Function, refund?: Function },
 *   uploadSignGlobal?: { full?: Function, retryAfterSec?: Function, tryConsume: Function, refund?: Function },
 *   uploadSignGlobalMax?: number,
 *   uploadSignDaily?: { full?: Function, retryAfterSec?: Function, tryConsume: Function, refund?: Function, isAsync?: boolean },
 *   uploadSignDailyMax?: number,
 *   reviewDailyMax?: number, reviewHourlyMax?: number,
 *   reviewCallerDailyMax?: number, reviewCallerDaily?: { full?: Function, check?: Function, retryAfterSec?: Function, tryConsume: Function, refund?: Function, isAsync?: boolean },
 *   reviewDaily?: { full?: Function, check?: Function, retryAfterSec?: Function, tryConsume: Function, isAsync?: boolean },
 *   chatCallerDailyMax?: number, chatCallerDaily?: { full?: Function, check?: Function, retryAfterSec?: Function, tryConsume: Function, refund?: Function, isAsync?: boolean },
 *   chatDaily?: { full?: Function, check?: Function, retryAfterSec?: Function, tryConsume: Function, isAsync?: boolean },
 *   grokChannel?: { enabled?: boolean, isGrokRequest: (req: object) => boolean } | null,
 *   grokReviewDailyMax?: number, grokReviewDaily?: { full?: Function, check?: Function, retryAfterSec?: Function, tryConsume: Function, refund?: Function, isAsync?: boolean },
 *   grokReviewLimiter?: { full?: Function, retryAfterSec?: Function, tryConsume: Function, refund?: Function },
 *   grokParseLimiter?: { full?: Function, retryAfterSec?: Function, tryConsume: Function, refund?: Function },
 *   grokChatDailyMax?: number, grokChatDaily?: { full?: Function, check?: Function, retryAfterSec?: Function, tryConsume: Function, refund?: Function, isAsync?: boolean },
 *   grokChatLimiter?: { full?: Function, retryAfterSec?: Function, tryConsume: Function, refund?: Function },
 *   grokReadLimiter?: { tryConsume: Function },
 *   byok?: ((apiKey: string, opts?: { thinking?: 'enabled' | 'disabled' }) => { complete: Function, webSearch?: any, model?: string }) | null,
 *   byokGuard?: { tryAcquire: (callerKey: string) => any },
 *   byokReviewGuard?: { tryAcquire: (callerKey: string) => any },
 *   byokChatGuard?: { tryAcquire: (callerKey: string) => any },
 *   byokReviewLimiter?: { tryConsume: Function, full?: Function, retryAfterSec?: Function, refund?: Function },
 *   byokChatLimiter?: { tryConsume: Function, full?: Function, retryAfterSec?: Function, refund?: Function },
 *   byokAuthFailLimiter?: { tryConsume: Function, full?: Function, retryAfterSec?: Function },
 *   byokReviewMaxMs?: number,
 *   byokChatMaxMs?: number,
 *   byokKeepaliveMs?: number,
 *   feedbackLimiter?: { tryConsume: Function }, feedbackDailyMax?: number,
 *   modelHourlyMax?: number,
 *   log?: (msg: string) => void,
 *   chatLog?: (entry: object) => unknown,
 *   clips?: { windows: Function, cut: Function } | null,
 *   films?: { forBoard: Function, rolesForBoard?: Function, read: Function } | null,
 * }} deps
 */
export function createAgentRouter(deps) {
  const { service, resolveClientIp } = deps;
  const log = deps.log ?? (() => {});
  // Only operational metadata may leave the request. Tool arguments, even in
  // failed or cancelled calls, can include the player's words.
  const chatLog = ({ surface, matchId, hero, lang, model, turn, status, tool_calls, tool_details, repair_rounds, unverified, internal }) =>
    deps.chatLog?.({ surface, matchId, hero, lang, model, turn, status, repair_rounds, internal,
      tools: tool_calls?.map(t => typeof t === 'string' ? t : t.name).filter(Boolean) ?? [],
      tool_details: tool_details?.map(({ name, ok, had_gaps }) => ({ name, ok, had_gaps })),
      unverified_count: unverified?.length ?? 0, unverified_kinds: unverified?.map(u=>u.kind) ?? [] });
  const readLimiter = deps.readLimiter ?? createSlidingWindowLimiter({ limit: 60, globalLimit: 2400, windowMs: 60_000 });
  // A deep review is a few hundred thousand tokens: five per caller per ten minutes (a new reader tries a few
  // of their games at once), sixty an hour overall.
  const reviewLimiter = deps.reviewLimiter ?? createSlots({ limit: 5, windowMs: 600_000 });
  const reviewCallerDaily = deps.reviewCallerDaily ?? (deps.reviewCallerDailyMax > 0 ? createSlots({ limit: deps.reviewCallerDailyMax, windowMs: 86_400_000 }) : null);
  const reviewGlobal = createSlots({ limit: deps.reviewHourlyMax ?? 60, windowMs: 3_600_000 });
  // And a daily ceiling on what this site pays for at all: past it the reader is pointed at the ways to run the
  // same review on a model of their own (the DSH plugin, an agent over MCP), which cost this site nothing.
  // None unless one is set (AGENT_REVIEW_DAILY_MAX): the hour's ceiling and the caller's limit bound the day.
  const reviewDaily = deps.reviewDaily ?? (deps.reviewDailyMax > 0 ? createSlots({ limit: deps.reviewDailyMax, windowMs: 86_400_000 }) : null);
  // Each model other than models.js's first has its own hourly ceiling as well (keyed by its id): they are priced
  // differently, and one of them must not be able to take the whole hour's reviews. By what the model is: one
  // that is this server's default keeps its ceiling.
  const modelGlobal = createSlots({ limit: deps.modelHourlyMax ?? 20, windowMs: 3_600_000 });
  const ceilingOf = (model) => { const id = service.idOf ? service.idOf(model) : model; return id && id !== DEFAULT_AGENT_MODEL ? id : null; };
  const handlers = createAgentHandlers({ service });
  const sendReply = (res, r) => {
    if (r.cacheControl) res.set('Cache-Control', r.cacheControl);
    if (r.body?.retryAfterSec) res.set('Retry-After', String(r.body.retryAfterSec));
    else if (r.retryAfterSec) res.set('Retry-After', String(r.retryAfterSec));
    return res.status(r.status).json(r.body);
  };
  const chatLimiter = deps.chatLimiter ?? createSlots({ limit: 12, windowMs: 60_000 });
  const chatCallerDaily = deps.chatCallerDaily ?? (deps.chatCallerDailyMax > 0 ? createSlots({ limit: deps.chatCallerDailyMax, windowMs: 86_400_000 }) : null);
  const chatGlobal = createSlots({ limit: 600, windowMs: 60_000 });
  const byokReviewGuard = deps.byokReviewGuard ?? deps.byokGuard ?? createByokConcurrencyGuard({ perCallerMax: 2, globalMax: 20 });
  const byokChatGuard = deps.byokChatGuard ?? deps.byokGuard ?? createByokConcurrencyGuard({ perCallerMax: 4, globalMax: 40 });
  const byokReviewLimiter = deps.byokReviewLimiter ?? createSlots({ limit: 6, windowMs: 600_000 });
  const byokReviewGlobal = createSlots({ limit: 60, windowMs: 3_600_000 });
  const byokChatLimiter = deps.byokChatLimiter ?? createSlots({ limit: 20, windowMs: 60_000 });
  const byokChatGlobal = createSlots({ limit: 300, windowMs: 60_000 });
  // Per-IP throttle on BYOK key validation / 401 auth failures so BYOK cannot be abused as a key-probing oracle.
  const byokAuthFailLimiter = deps.byokAuthFailLimiter ?? createSlots({ limit: 5, windowMs: 600_000 });
  const byokReviewMaxMs = deps.byokReviewMaxMs ?? BYOK_REVIEW_MAX_MS;
  const byokChatMaxMs = deps.byokChatMaxMs ?? BYOK_CHAT_MAX_MS;
  const byokKeepaliveMs = deps.byokKeepaliveMs ?? BYOK_KEEPALIVE_MS;
  // A day's follow-up answers on this site's model. server.js passes one counter shared with the coach's and the
  // patch advisor's answers.
  const chatDaily = deps.chatDaily ?? createSlots({ limit: 2000, windowMs: 86_400_000 });
  // A parse downloads ~50 MB and runs the extractor: five per caller per ten minutes, and a daily ceiling overall.
  const parseLimiter = deps.parseLimiter ?? createSlots({ limit: 5, windowMs: 600_000 });
  const parseDaily = deps.parseDaily ?? createSlots({ limit: deps.parseDailyMax ?? 300, windowMs: 86_400_000 });
  // Dedicated Grok Bot channel limits (PR-10b): replace per-egress-IP caps so shared x.ai egress IPs do not
  // collapse all Grok users into 2 reviews/day, while keeping fleet-wide hourly/daily/model caps in full force.
  const grokChannel = deps.grokChannel ?? null;
  const grokReviewLimiter = deps.grokReviewLimiter ?? createSlots({ limit: 20, windowMs: 600_000 });
  const grokReviewDaily = deps.grokReviewDaily ?? (deps.grokReviewDailyMax > 0
    ? createSlots({ limit: deps.grokReviewDailyMax, windowMs: 86_400_000 })
    : (grokChannel?.enabled ? createSlots({ limit: GROK_DEFAULT_REVIEW_DAILY_MAX, windowMs: 86_400_000 }) : null));
  const grokParseLimiter = deps.grokParseLimiter ?? createSlots({ limit: 20, windowMs: 600_000 });
  const grokChatLimiter = deps.grokChatLimiter ?? createSlots({ limit: 60, windowMs: 60_000 });
  const grokChatDaily = deps.grokChatDaily ?? (deps.grokChatDailyMax > 0
    ? createSlots({ limit: deps.grokChatDailyMax, windowMs: 86_400_000 })
    : (grokChannel?.enabled ? createSlots({ limit: GROK_DEFAULT_CHAT_DAILY_MAX, windowMs: 86_400_000 }) : null));
  const grokReadLimiter = deps.grokReadLimiter ?? createSlidingWindowLimiter({ limit: 300, globalLimit: 2400, windowMs: 60_000 });
  // Signing a V4 `.dem` upload PUT URL uses its own per-caller bucket independent of `parseLimiter`
  // so an upload+prepare pair charges `parseLimiter` once (at `/prepare-uploaded`), plus global and
  // daily caps so unauthenticated callers cannot exhaust GCS `uploads/` storage or IAM `signBlob`.
  const uploadSignLimiter = deps.uploadSignLimiter ?? createSlots({ limit: 5, windowMs: 600_000 });
  const uploadSignGlobal = deps.uploadSignGlobal ?? createSlots({ limit: deps.uploadSignGlobalMax ?? 30, windowMs: 600_000 });
  const uploadSignDaily = deps.uploadSignDaily ?? createSlots({ limit: deps.uploadSignDailyMax ?? (deps.parseDailyMax ?? 300), windowMs: 86_400_000 });
  // Per-IP failed auth throttle on `/internal/agent/run`: stops floods without allowing random
  // attacker IPs to trip a global cap and block valid Cloud Tasks deliveries.
  const taskAuthFailLimiter = createSlots({ limit: 20, windowMs: 60_000 });
  // A word on a finding is one small object written: thirty per caller per ten minutes (a review has three
  // findings, and a mind may change), and a daily ceiling on what is written at all.
  const feedbackLimiter = deps.feedbackLimiter ?? createSlots({ limit: 30, windowMs: 600_000 });
  const feedbackDaily = createSlots({ limit: deps.feedbackDailyMax ?? 5000, windowMs: 86_400_000 });
  const router = express.Router();
  const limited = (res, g) => { res.set('Retry-After', String(g.retryAfterSec)); return res.status(429).json({ code: 'rate_limited', error: 'Too many requests', retryAfterSec: g.retryAfterSec }); };
  const key = (req) => rateLimitKey(resolveClientIp(req));
  /** A request from one of our own browsers or scripts (the X-Dota2ai-Internal header): said in the log line, nothing else changes. */
  const isInternal = (req) => req.get?.('x-dota2ai-internal') === '1';
  const ours = (req) => (isInternal(req) ? ' internal' : '');

  const admit = createHttpAdmitter({ llm: deps.llm, alternatives: ALTERNATIVES });
  const refuse = sendRefusal;

  router.param('matchId', (req, res, next, id) => (MATCH_ID.test(id) ? next() : res.status(400).json({ code: 'invalid_match_id', error: 'Invalid match ID' })));

  // Static hero-vs-hero brief and Dota 2 wiki lookups (committed snapshots only; no upstream call, no extra budget).
  // Registered before /api/agent/:matchId so "matchup" and "wiki" are not captured as :matchId.
  router.get('/api/agent/matchup', (req, res) => sendReply(res, handlers.matchup(req.query)));
  router.get(['/api/agent/study/:hero','/api/agent/study/:hero/plays/:reading',
    '/api/agent/study/:hero/counters/:foe'], asyncHandler(async (req, res) => {
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const {hero,reading}=req.params;
    const lang=normalizeUiLang(req.query.lang);
    const report = req.params.foe ? defenseStudy(hero,req.params.foe,req.query,lang)
      : reading ? studyExcerpt(hero,reading,req.query.snapshot,lang) : heroReader(hero,lang);
    if (!report) return res.status(404).json({ code: 'study_unavailable' });
    res.vary('Accept-Encoding').set('Cache-Control', 'public, max-age=300');
    if (req.acceptsEncodings('gzip', 'identity') !== 'gzip') return res.json(report);
    const data = await promisify(gzip)(JSON.stringify(report), { level: 2 });
    return res.set('Content-Encoding', 'gzip').type('json').send(data);
  }));
  router.get('/api/agent/wiki', (req, res) => {
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    return sendReply(res, handlers.wiki(req.query));
  });
  router.get('/api/agent/mechanics', (req, res) => {
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    return sendReply(res, handlers.mechanics(req.query));
  });

  // Steam custom vanity URL resolution & public player profile (registered before :accountId routes).
  if (deps.playerProfile) {
    if (typeof deps.playerProfile.resolveVanity === 'function') {
      router.get('/api/agent/players/resolve', asyncHandler(async (req, res) => {
        const g = readLimiter.tryConsume(key(req));
        if (!g.ok) return limited(res, g);
        const vanity = typeof req.query.vanity === 'string' ? req.query.vanity : '';
        const resolved = await deps.playerProfile.resolveVanity(vanity);
        if (!resolved.ok) {
          if (resolved.reason === 'invalid') return res.status(400).json({ code: 'invalid_vanity', error: 'Invalid Steam custom URL name' });
          if (resolved.reason === 'unconfigured') return res.status(501).json({ code: 'unconfigured', error: 'Steam custom URL resolution is not configured' });
          if (resolved.reason === 'not_found') return res.status(404).json({ code: 'not_found', error: 'No Steam account matches that custom URL' });
          return res.status(502).json({ code: 'upstream', error: 'Could not look up custom Steam URL right now' });
        }
        res.set('Cache-Control', 'private, max-age=300');
        return res.json({ account_id: resolved.account_id, steam_id64: resolved.steam_id64 });
      }));
    }

    router.get('/api/agent/players/:accountId/profile', asyncHandler(async (req, res) => {
      const accountId = parseAccountId(req.params.accountId);
      if (accountId == null) return res.status(400).json({ code: 'invalid_account', error: 'Not a Steam friend code' });
      const g = readLimiter.tryConsume(key(req));
      if (!g.ok) return limited(res, g);
      const profile = await deps.playerProfile.get(accountId);
      try { deps.archiveScheduler?.scheduleForAccount?.(accountId); } catch { /* non-blocking */ }
      res.set('Cache-Control', 'private, max-age=300');
      return res.json(profile);
    }));
  }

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
        const mapped = deps.mapError ? deps.mapError(error, normalizeUiLang(req.query.lang)) : { status: 502, body: { error: 'Upstream unavailable' } };
        return res.status(mapped.status === 404 ? 404 : 502).json({ code: mapped.status === 404 ? 'not_found' : 'upstream', ...mapped.body });
      }
    }));

    if (typeof service.playerTrends === 'function') {
      router.get('/api/agent/players/:accountId/trends', asyncHandler(async (req, res) => {
        const accountId = parseAccountId(req.params.accountId);
        if (accountId == null) return res.status(400).json({ code: 'invalid_account', error: 'Not a Steam friend code' });
        const g = readLimiter.tryConsume(key(req));
        if (!g.ok) return limited(res, g);
        try {
          const recent = await deps.recent.get(accountId);
          const trends = await service.playerTrends(recent?.matches ?? []);
          try { deps.archiveScheduler?.scheduleForAccount?.(accountId, { recentMatches: recent?.matches }); } catch { /* non-blocking */ }
          res.set('Cache-Control', 'private, max-age=60');
          return res.json({ account_id: accountId, ...trends });
        } catch (error) {
          const mapped = deps.mapError ? deps.mapError(error, normalizeUiLang(req.query.lang)) : { status: 502, body: { error: 'Upstream unavailable' } };
          return res.status(mapped.status === 404 ? 404 : 502).json({ code: mapped.status === 404 ? 'not_found' : 'upstream', ...mapped.body });
        }
      }));
    }

    // Layer A: Pure deterministic 30-match Standard PvP Player Dossier (0 LLM calls, ADR-003 zero server PII storage).
    if (typeof service.playerDossier === 'function') {
      router.get('/api/agent/players/:accountId/dossier', asyncHandler(async (req, res) => {
        const accountId = parseAccountId(req.params.accountId);
        if (accountId == null) return res.status(400).json({ code: 'invalid_account', error: 'Not a Steam friend code' });
        const scopeRes = parsePlayerScope(req.query.scope);
        if (!scopeRes.ok) return res.status(400).json({ code: scopeRes.error, error: 'scope must be standard or ranked' });
        const heroRes = parsePlayerHeroFilter(req.query.hero);
        if (!heroRes.ok) return res.status(400).json({ code: heroRes.error, error: 'Invalid hero filter' });
        const g = readLimiter.tryConsume(key(req));
        if (!g.ok) return limited(res, g);
        try {
          const recent = await deps.recent.get(accountId);
          const dossier = await service.playerDossier(recent, {
            accountId,
            scope: scopeRes.value,
            hero: heroRes.value,
          });
          res.set('Cache-Control', 'no-store');
          return res.json(dossier);
        } catch (error) {
          const mapped = deps.mapError ? deps.mapError(error, normalizeUiLang(req.query.lang)) : { status: 502, body: { error: 'Upstream unavailable' } };
          return res.status(mapped.status === 404 ? 404 : 502).json({ code: mapped.status === 404 ? 'not_found' : 'upstream', ...mapped.body });
        }
      }));
    }

    // Layer B: Stateless SSE Player-Level Cross-Match Coach (site failover Gemini->DeepSeek or Web BYOK; ADR-003 zero PII persistence).
    if (typeof service.playerCoach === 'function') {
      router.post('/api/agent/players/:accountId/coach', asyncHandler(async (req, res) => {
        const guard = deps.guard?.(req) ?? { ok: true };
        if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
        const accountId = parseAccountId(req.params.accountId);
        if (accountId == null) return res.status(400).json({ code: 'invalid_account', error: 'Not a Steam friend code' });

        const callerKey = key(req);
        const byokParsed = parseByokHeader(req);
        if (byokParsed.present && byokAuthFailLimiter.full?.(callerKey)) {
          const retryAfterSec = byokAuthFailLimiter.retryAfterSec?.(callerKey) ?? 600;
          res.set('Retry-After', String(retryAfterSec));
          return res.status(429).json({ code: 'rate_limited', error: 'Too many invalid API key attempts; try again later', retryAfterSec });
        }
        if (byokParsed.error) {
          byokAuthFailLimiter.tryConsume(callerKey);
          return res.status(400).json({ code: byokParsed.error, error: 'Invalid BYOK provider, model, or API key format' });
        }
        const isByok = byokParsed.present;
        if (isByok && !deps.byok) {
          return res.status(501).json({ code: 'byok_not_enabled', error: 'BYOK is not enabled on this server' });
        }

        const rawBody = isByok && req.body && typeof req.body === 'object' && !Array.isArray(req.body)
          ? { ...req.body, model: undefined }
          : req.body;
        const parsed = parsePlayerCoachBody(rawBody);
        if (parsed.error) {
          return res.status(400).json({ code: parsed.error, error: `Invalid player coach request (${parsed.error})` });
        }
        const model = isByok ? null : (parsed.model ? service.modelOf?.(parsed.model) : null);
        if (model === false) {
          return res.status(400).json({ code: 'invalid_model', error: 'Unknown model' });
        }
        if (!isByok && typeof service.hasModel === 'function' && !service.hasModel()) {
          return res.status(503).json({ code: 'unavailable', error: 'Model is not configured on this server' });
        }

        const ac = new AbortController();
        let gone = false;
        res.on('close', () => { if (!res.writableEnded) { gone = true; ac.abort(); } });

        let byokSlot = null;
        if (isByok) {
          const rc = byokChatLimiter.tryConsume(callerKey);
          if (!rc.ok) {
            res.set('Retry-After', String(rc.retryAfterSec ?? 60));
            return res.status(429).json({ code: 'rate_limited', error: 'Too many BYOK requests; try again shortly', retryAfterSec: rc.retryAfterSec ?? 60 });
          }
          const rg = byokChatGlobal.tryConsume('all');
          if (!rg.ok) {
            byokChatLimiter.refund?.(callerKey);
            res.set('Retry-After', String(rg.retryAfterSec ?? 60));
            return res.status(503).json({ code: 'busy', error: 'Server busy; try again shortly', retryAfterSec: rg.retryAfterSec ?? 60 });
          }
          const slot = byokChatGuard.tryAcquire(callerKey);
          if (!slot.ok) {
            byokChatLimiter.refund?.(callerKey);
            byokChatGlobal.refund?.('all');
            res.set('Retry-After', String(slot.retryAfterSec));
            return res.status(slot.status).json({ code: slot.code, error: slot.error, retryAfterSec: slot.retryAfterSec });
          }
          byokSlot = slot;
        }

        let callerDailyCharged = false;
        let callerDailyRefunded = false;
        const refundCallerDaily = () => {
          if (!callerDailyCharged || callerDailyRefunded) return;
          callerDailyRefunded = true;
          void chatCallerDaily?.refund?.(callerKey);
        };
        const refundByok = () => {
          if (!isByok) return;
          byokChatLimiter.refund?.(callerKey);
          byokChatGlobal.refund?.('all');
        };
        let keepalive = null;
        let modelStarted = false;

        try {
          let recent;
          try {
            recent = await deps.recent.get(accountId);
          } catch (error) {
            refundByok();
            const mapped = deps.mapError ? deps.mapError(error, parsed.lang) : { status: 502, body: { error: 'Upstream unavailable' } };
            return res.status(mapped.status === 404 ? 404 : 502).json({ code: mapped.status === 404 ? 'not_found' : 'upstream', ...mapped.body });
          }
          if (gone) { refundByok(); return undefined; }

          const quickCheck = buildPlayerDossier(Array.isArray(recent?.matches) ? recent.matches : [], {
            accountId,
            scope: parsed.scope,
            hero: parsed.hero,
            source: recent?.source === 'steam_web_api' ? 'steam_web_api' : 'opendota',
          });
          if (!quickCheck.matches.length) {
            refundByok();
            return res.status(422).json({
              code: 'no_standard_matches',
              error: 'No standard PvP matches found in recent games',
              overview: quickCheck.overview,
            });
          }

          if (!isByok) {
            const no = await admit(req, [
              [chatLimiter, callerKey, 'caller'],
              ...(chatCallerDaily ? [[chatCallerDaily, callerKey, 'caller_daily']] : []),
              [chatGlobal, 'all', 'all'],
              [chatDaily, 'all', 'daily'],
            ]);
            if (no) return refuse(res, no);
            if (chatCallerDaily) callerDailyCharged = true;
            if (gone) { refundCallerDaily(); return undefined; }
          }

          res.status(200);
          res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
          res.flushHeaders?.();
          const send = (obj) => { if (!gone && !res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
          if (byokKeepaliveMs > 0) {
            keepalive = setInterval(() => { if (!gone && !res.writableEnded) res.write(': keepalive\n\n'); }, byokKeepaliveMs);
            keepalive.unref?.();
          }

          const startedAt = Date.now();
          const bundle = typeof service.playerDossierBundle === 'function'
            ? await service.playerDossierBundle(recent, {
                accountId,
                scope: parsed.scope,
                hero: parsed.hero,
                enrichDetailFallback: true,
                prepareForInspection: (id) => startParse(req, id, ' via=player'),
                onPrepare: (mid) => send({step:{tool:'prepare_replay',args:{match_id:mid}}}),
                signal: ac.signal,
              })
            : {
                dossier: await service.playerDossier(recent, {
                  accountId,
                  scope: parsed.scope,
                  hero: parsed.hero,
                  signal: ac.signal,
                }),
                replayEntries: [],
                detailEntries: [],
                replayMetaById: null,
                loadTrace: null,
              };
          if (gone) { refundCallerDaily(); refundByok(); return undefined; }
          if (!bundle?.dossier) {
            refundCallerDaily();
            refundByok();
            send({ error: 'failed' });
            send({ done: true });
            return undefined;
          }
          const { dossier, replayEntries, detailEntries, replayMetaById, loadTrace } = bundle;

          const cachedReplaysCount = dossier.overview?.replays_parsed ?? dossier.replay_diagnostics?.replays_parsed ?? 0;
          send({
            step: {
              tool: 'player_dossier',
              args: {
                scope: parsed.scope,
                analyzed_games: dossier.overview.analyzed_games,
                cached_replays: cachedReplaysCount,
                data_depth: dossier.overview.data_depth,
              },
            },
          });

          const byokRuntime = isByok ? deps.byok(byokParsed.key, { thinking: 'disabled', provider: byokParsed.provider, model: byokParsed.model }) : null;
          const runSignal = isByok ? AbortSignal.any([ac.signal, AbortSignal.timeout(byokChatMaxMs)]) : ac.signal;
          modelStarted = true;
          const out = await service.playerCoach({
            dossier,
            replayEntries,
            detailEntries,
            replayMetaById,
            loadTrace,
            scope: parsed.scope,
            hero: parsed.hero,
            mode: parsed.mode,
            lang: parsed.lang,
            ...(parsed.coach ? { coach: parsed.coach } : {}),
            question: parsed.question,
            history: parsed.history,
            diagnosis: parsed.diagnosis,
            model,
            onStep: (step) => send({ step }),
            ...(byokRuntime ? { byokComplete: byokRuntime.complete } : {}),
            signal: runSignal,
          });
          if (gone) { refundCallerDaily(); return undefined; }

          if (out.status === 'ok') {
            if (out.mode === 'ask') {
              send({
                status: 'ok',
                mode: 'ask',
                text: out.text,
                unverified: out.unverified ?? [],
                ...(out.turn_manifest ? { turn_manifest: out.turn_manifest } : {}),
                model: out.model ?? null,
                ...(isByok ? { byok: true } : {}),
              });
            } else {
              send({
                status: 'ready',
                mode: 'diagnosis',
                review: out.review,
                dossier_meta: {
                  scope: dossier.scope,
                  analyzed_games: dossier.overview.analyzed_games,
                  excluded: dossier.overview.excluded_non_standard,
                  cached_replays: cachedReplaysCount,
                  data_depth: dossier.overview.data_depth,
                  primary_role: dossier.overview.primary_role ?? null,
                },
                verification: out.verification,
                model: out.model ?? null,
                usage: out.usage ?? null,
                usage_source: out.usage_source ?? null,
                ...(isByok ? { byok: true } : {}),
              });
            }
          } else {
            refundCallerDaily();
            send({ error: out.reason ?? out.status ?? 'failed', ...(out.retry_in_sec ? { retry_in_sec: out.retry_in_sec } : {}) });
          }
          const elapsedMs = Date.now() - startedAt;
          const v = out.verification ?? null;
          log(
            `player-coach mode=${parsed.mode} scope=${parsed.scope} games=${dossier.overview.analyzed_games} cached=${cachedReplaysCount} -> ${out.status}`
            + `${out.reason ? ` reason=${out.reason}` : ''}`
            + `${out.steps != null ? ` steps=${out.steps}` : ''}`
            + `${out.tool_calls != null ? ` tools=${out.tool_calls}` : ''}`
            + `${v ? ` repaired=${v.repaired ? 1 : 0} dropped=${v.dropped ?? 0} rem=${v.remaining_problems ?? 0}` : ''}`
            + `${out.model ? ` model=${out.model}` : ''} ms=${elapsedMs}${ours(req)}`,
          );
          send({ done: true });
        } catch (error) {
          refundCallerDaily();
          if (!modelStarted) refundByok();
          if (!gone) {
            const code = isByok ? byokErrorCode(error) : 'failed';
            if (isByok && code === 'byok_invalid_key') byokAuthFailLimiter.tryConsume(callerKey);
            if (!res.headersSent) {
              return res.status(code === 'byok_invalid_key' ? 401 : code === 'byok_insufficient_balance' ? 402 : code === 'byok_rate_limited' ? 429 : 502).json({ code, error: code });
            }
            if (!res.writableEnded) {
              res.write(`data: ${JSON.stringify({ error: code })}\n\n`);
              res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
            }
          }
        } finally {
          if (keepalive) clearInterval(keepalive);
          byokSlot?.release();
          if (res.headersSent && !res.writableEnded) res.end();
        }
        return undefined;
      }));
    }
  }

  // The queue's delivery of a started parse or review. It is answered when the work is over: 200 when there is
  // nothing more to do (done, failed for good, nothing to run), 503 when the queue should deliver it again.
  if (deps.runAuth && service.run) {
    router.post(RUN_PATH, asyncHandler(async (req, res) => {
      const callerKey = key(req);
      if (taskAuthFailLimiter.full?.(callerKey)) {
        const retryAfterSec = taskAuthFailLimiter.retryAfterSec?.(callerKey) ?? 60;
        res.set('Retry-After', String(retryAfterSec));
        return res.status(429).json({ code: 'rate_limited', error: 'Too many failed auth attempts', retryAfterSec });
      }
      if (!(await deps.runAuth(req))) {
        taskAuthFailLimiter.tryConsume(callerKey);
        return res.status(403).json({ code: 'forbidden', error: 'Forbidden' });
      }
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
    const out = await handlers.availability(req.params.matchId);
    if (deps.byok && out.status === 200 && out.body && typeof out.body === 'object') {
      return sendReply(res, { ...out, body: { ...out.body, byok_supported: true } });
    }
    return sendReply(res, out);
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
        const mapped = deps.mapError ? deps.mapError(error, normalizeUiLang(req.query.lang)) : { status: error?.status === 404 ? 404 : 502, body: { error: 'Could not load the match' } };
        return res.status(mapped.status).json({ code: mapped.status === 404 ? 'not_found' : 'upstream', ...mapped.body });
      }
      try {
        const board = readerScoreboard(match);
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

  function tryAdmitParse(req, { channel = null } = {}) {
    const isGrok = channel === 'grok';
    const limiter = isGrok ? grokParseLimiter : parseLimiter;
    const limitKey = isGrok ? 'grok' : key(req);
    if (limiter.full?.(limitKey)) return { status: 429, body: { code: 'rate_limited', error: 'Too many requests', retryAfterSec: limiter.retryAfterSec(limitKey) } };
    if (parseDaily.full?.('all')) return { status: 503, body: { code: 'busy', error: 'Replay parsing is at capacity today', retryAfterSec: parseDaily.retryAfterSec('all') } };
    const g = limiter.tryConsume(limitKey);
    if (!g.ok) return { status: 429, body: { code: 'rate_limited', error: 'Too many requests', retryAfterSec: g.retryAfterSec } };
    if (!parseDaily.isAsync) {
      parseDaily.tryConsume('all');
      return null;
    }
    return (async () => {
      try {
        const daily = await parseDaily.tryConsume('all');
        if (!daily.ok) {
          limiter.refund?.(limitKey);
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
        limiter.refund?.(limitKey);
        throw err;
      }
    })();
  }

  /**
   * Start this match's parse for the caller of `req`: shared by the page's POST and an agent's tool call.
   */
  async function startParse(req, matchId, via = '', { channel = null } = {}) {
    const res = await handlers.prepare(matchId, { admit: () => tryAdmitParse(req, { channel }) });
    if (res.status === 202 || (res.status === 200 && res.body?.status && res.body.status !== 'ready')) {
      log(`parse start match=${matchId} -> ${res.body.status}${ours(req)}${via}`);
    }
    return res;
  }

  /** Start (or find) a review for the caller of `req`: shared by the page's POST and an agent's tool call. */
  async function startReview(req, matchId, hero, lang, model, via = '', { refresh = false, channel = null, guarded = false } = {}) {
    const isGrok = channel === 'grok';
    const callerKey = key(req);
    const burstLimiter = isGrok ? grokReviewLimiter : reviewLimiter;
    const dailyCap = isGrok ? grokReviewDaily : reviewCallerDaily;
    const bucketKey = isGrok ? 'grok' : callerKey;
    const dailyKind = isGrok ? 'daily' : 'caller_daily';
    let callerDailyCharged = false;
    let callerDailyRefunded = false;
    const refundCallerDaily = () => {
      if (!callerDailyCharged || callerDailyRefunded) return;
      callerDailyRefunded = true;
      void dailyCap?.refund?.(bucketKey);
    };
    const charge = () => {
      const ref = admit(req, [[burstLimiter, bucketKey, 'caller'], ...(dailyCap ? [[dailyCap, bucketKey, dailyKind]] : []), [reviewGlobal, 'all', 'all'], ...(reviewDaily ? [[reviewDaily, 'all', 'daily']] : []), ...(ceilingOf(model) ? [[modelGlobal, ceilingOf(model), 'all']] : [])]);
      if (ref && typeof ref.then === 'function') {
        return ref.then((r) => { if (!r && dailyCap) callerDailyCharged = true; return r; });
      }
      if (!ref && dailyCap) callerDailyCharged = true;
      return ref;
    };
    const res = await handlers.reviewStart(matchId, { hero, lang, model, refresh }, {
      admit: guarded ? async () => {
        let ok = false;
        try { ok = (await deps.checkReviewReserve?.(model)) === true; } catch { /* fail closed */ }
        if (!ok) return { status: 503, body: { code: 'busy', error: 'Guarded start unavailable' } };
        return charge();
      } : charge,
      admitParse: () => tryAdmitParse(req, { channel }),
      onFailure: refundCallerDaily,
    });
    if (res.status >= 500 || res.body?.status === 'failed' || res.body?.status === 'unavailable') {
      refundCallerDaily();
    }
    if (res.status === 202 || (res.status === 200 && res.body?.status === 'running')) {
      log(`review start match=${matchId} hero=${hero}${model ? ` model=${model}` : ''}${refresh === true ? ' refresh=1' : ''} -> ${res.body.status}${ours(req)}${via}`);
    }
    return res;
  }

  router.post('/api/agent/:matchId/prepare', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    return sendReply(res, await startParse(req, req.params.matchId));
  }));

  function tryAdmitUploadSign(req) {
    const callerKey = key(req);
    if (uploadSignLimiter.full?.(callerKey)) {
      return { status: 429, body: { code: 'rate_limited', error: 'Too many requests', retryAfterSec: uploadSignLimiter.retryAfterSec?.(callerKey) ?? 60 } };
    }
    if (uploadSignGlobal.full?.('all')) {
      return { status: 503, body: { code: 'busy', error: 'Upload signing is at capacity; try again later', retryAfterSec: uploadSignGlobal.retryAfterSec?.('all') ?? 60 } };
    }
    if (uploadSignDaily.full?.('all') || parseDaily.full?.('all')) {
      const retryAfterSec = uploadSignDaily.full?.('all')
        ? (uploadSignDaily.retryAfterSec?.('all') ?? 3600)
        : (parseDaily.retryAfterSec?.('all') ?? 3600);
      return { status: 503, body: { code: 'busy', error: 'Replay uploads are at capacity today', retryAfterSec } };
    }
    const g = uploadSignLimiter.tryConsume(callerKey);
    if (!g.ok) {
      return { status: 429, body: { code: 'rate_limited', error: 'Too many requests', retryAfterSec: g.retryAfterSec ?? 60 } };
    }
    const gl = uploadSignGlobal.tryConsume('all');
    if (!gl.ok) {
      uploadSignLimiter.refund?.(callerKey);
      return { status: 503, body: { code: 'busy', error: 'Upload signing is at capacity; try again later', retryAfterSec: gl.retryAfterSec ?? 60 } };
    }
    if (!uploadSignDaily.isAsync) {
      const d = uploadSignDaily.tryConsume('all');
      if (!d.ok) {
        uploadSignLimiter.refund?.(callerKey);
        uploadSignGlobal.refund?.('all');
        return { status: 503, body: { code: 'busy', error: 'Replay uploads are at capacity today', retryAfterSec: d.retryAfterSec ?? 3600 } };
      }
      return null;
    }
    return (async () => {
      try {
        const d = await uploadSignDaily.tryConsume('all');
        if (!d.ok) {
          uploadSignLimiter.refund?.(callerKey);
          uploadSignGlobal.refund?.('all');
          return {
            status: 503,
            body: {
              code: 'busy',
              error: d.reason === 'unavailable' ? 'Replay upload limit store unavailable; try again later' : 'Replay uploads are at capacity today',
              retryAfterSec: d.retryAfterSec ?? 60,
            },
          };
        }
        return null;
      } catch (err) {
        uploadSignLimiter.refund?.(callerKey);
        uploadSignGlobal.refund?.('all');
        throw err;
      }
    })();
  }

  router.post('/api/agent/:matchId/upload-url', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    const out = await handlers.uploadUrl(req.params.matchId, req.body ?? {}, {
      admit: () => tryAdmitUploadSign(req),
    });
    if (out.status === 200) {
      log(`upload-url match=${req.params.matchId} bytes=${req.body?.bytes}${ours(req)}`);
    }
    return sendReply(res, out);
  }));

  router.post('/api/agent/:matchId/prepare-uploaded', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    const out = await handlers.prepareUploaded(req.params.matchId, req.body ?? {}, {
      admit: () => tryAdmitParse(req),
    });
    if (out.status === 200 || out.status === 202) {
      log(`prepare-uploaded match=${req.params.matchId} -> ${out.body?.status}${out.body?.reason ? ` (${out.body.reason})` : ''}${ours(req)}`);
    }
    return sendReply(res, out);
  }));

  router.get('/api/agent/:matchId/review', asyncHandler(async (req, res) => {
    const parsed = parseReviewQuery(service, req.query);
    if (parsed.error) return sendReply(res, parsed.error);
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const reply = await handlers.reviewStatus(req.params.matchId, req.query);
    // Only the web player asks for the free account's cached pause. Keep
    // jobs, existing answers, BYOK and other readers independent of it.
    if (req.headers['x-dota2ai-free-preview'] === '1' && reply.status === 200 && reply.body?.status === 'none') {
      const pause = deps.freeReviewPause?.(parsed.model);
      if (pause?.reason === 'model_out_of_credit') {
        return sendReply(res, { ...reply, body: {
          status: 'unavailable', reason: pause.reason, retry_in_sec: pause.retry_in_sec,
        } });
      }
    }
    return sendReply(res, reply);
  }));

  router.get('/api/agent/:matchId/evidence', asyncHandler(async (req, res) => {
    const parsed = parseEvidenceQuery(req.query);
    if (parsed.error) return sendReply(res, parsed.error);
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    return sendReply(res, await handlers.evidence(req.params.matchId, req.query));
  }));

  router.get('/api/agent/:matchId/cases',asyncHandler(async(req,res)=>{
    const g=readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res,g);
    return sendReply(res,await handlers.cases(req.params.matchId,req.query));
  }));

  router.get('/api/agent/:matchId/playback', asyncHandler(async (req, res) => {
    const parsed = parsePlaybackQuery(req.query);
    if (parsed.error) return sendReply(res, parsed.error);
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const reply = await handlers.playback(req.params.matchId, req.query);
    if (reply.status !== 200) return sendReply(res, reply);
    if (parsed.segment == null && deps.clips) {
      const windows = await deps.clips.windows(req.params.matchId);
      if (windows?.length) reply.body.clip_windows = windows;
    }
    if (parsed.segment == null && deps.films) {
      const scenes = await deps.films.forBoard(reply.body, parsed.lang);
      if (scenes.length) {
        const roles = await deps.films.rolesForBoard?.(reply.body, parsed.lang);
        reply.body = { ...reply.body, films: scenes, ...(roles && {editedRoles:roles}) };
      }
    }
    if (parsed.segment == null && req.query.wire==='columns1') reply.body=packPlayback(reply.body);
    res.vary('Accept-Encoding');
    if (req.acceptsEncodings('gzip', 'identity') === 'gzip') {
      const data = await promisify(gzip)(JSON.stringify(reply.body), { level: 2 });
      return res.set({ 'Content-Encoding': 'gzip', 'Cache-Control': reply.cacheControl }).type('json').send(data);
    }
    return sendReply(res, reply);
  }));

  const clipLimiter = createSlidingWindowLimiter({ limit: 12, globalLimit: 60, windowMs: 60_000 });
  // Released edits are immutable and silent. Safari issues byte-range
  // requests even for a very short video and seeks after a camera change.
  const filmLimiter = createSlidingWindowLimiter({ limit: 120, globalLimit: 1200, windowMs: 60_000 });
  router.get('/api/agent/:matchId/film/:hash.mp4', asyncHandler(async (req, res) => {
    if (!deps.films) return res.sendStatus(404);
    const g = filmLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const bytes = await deps.films.read(req.params.matchId, req.params.hash);
    if (!bytes) return res.sendStatus(404);
    res.set({ 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' });
    const ranges = req.range(bytes.length);
    if (ranges === -1) return res.set('Content-Range', 'bytes */' + bytes.length).status(416).end();
    res.set('Cache-Control', 'public, max-age=86400, immutable');
    if (Array.isArray(ranges) && ranges.type === 'bytes' && ranges.length === 1) {
      const { start, end } = ranges[0];
      return res.set('Content-Range', `bytes ${start}-${end}/${bytes.length}`)
        .status(206).send(bytes.subarray(start, end + 1));
    }
    return res.send(bytes);
  }));

  router.post('/api/agent/:matchId/clip', asyncHandler(async (req, res) => {
    res.set('Cache-Control','private, no-store');
    if (!deps.clips) return res.sendStatus(404);
    if (!validateSameOrigin(req, { allowLoopback: true }).ok || req.headers['sec-fetch-site'] === 'cross-site') return res.sendStatus(403);
    if (!req.is('application/json') || normalizeMatchId(req.params.matchId) !== req.params.matchId) return res.sendStatus(400);
    const g = clipLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    const result = await deps.clips.cut(req.params.matchId, req.body, controller.signal);
    if (controller.signal.aborted) return;
    if (!result) return res.sendStatus(404);
    if (result.busy) return res.set('Retry-After','3').sendStatus(503);
    return res.set('X-Content-Type-Options','nosniff').type('video/webm').send(result.bytes);
  }));

  router.get('/api/agent/:matchId/moment', asyncHandler(async (req, res) => {
    const parsed = parseMomentQuery(req.query);
    if (parsed.error) return sendReply(res, parsed.error);
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    return sendReply(res, await handlers.moment(req.params.matchId, req.query));
  }));

  router.get('/api/agent/:matchId/track', asyncHandler(async (req, res) => {
    const parsed = parseTrackQuery(req.query);
    if (parsed.error) return sendReply(res, parsed.error);
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    return sendReply(res, await handlers.track(req.params.matchId, req.query));
  }));

  // A distinct URL makes older revisions fail closed during a rollout.
  // The internal traffic marker is only a label, never authorization.
  const postReview = (guarded) => asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    const parsed = parseReviewPostBody(service, req.body);
    if (parsed.error) return sendReply(res, parsed.error);
    return sendReply(res, await startReview(req, req.params.matchId, parsed.hero, parsed.lang, parsed.model, '', { refresh: parsed.refresh, guarded }));
  });
  router.post('/api/agent/:matchId/review', postReview(false));
  router.post('/api/agent/:matchId/review/guarded', postReview(true));

  /**
   * Stateless SSE deep review using the caller's own DeepSeek API key (`X-DeepSeek-Api-Key`).
   * Runs strictly in memory without writing reviews, checkpoints, keys, or logs to server storage.
   */
  router.post('/api/agent/:matchId/review/byok', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    if (!deps.byok || typeof service.reviewByok !== 'function') {
      return res.status(501).json({ code: 'byok_not_enabled', error: 'BYOK deep review is not enabled on this server' });
    }
    const callerKey = key(req);
    if (byokAuthFailLimiter.full?.(callerKey)) {
      const retryAfterSec = byokAuthFailLimiter.retryAfterSec?.(callerKey) ?? 600;
      res.set('Retry-After', String(retryAfterSec));
      return res.status(429).json({ code: 'rate_limited', error: 'Too many invalid API key attempts; try again later', retryAfterSec });
    }
    const byokParsed = parseByokHeader(req);
    if (!byokParsed.present || byokParsed.error) {
      byokAuthFailLimiter.tryConsume(callerKey);
      return res.status(400).json({ code: byokParsed.error ?? 'byok_invalid_key', error: 'A valid API key is required in X-Byok-Api-Key or X-DeepSeek-Api-Key' });
    }
    const safeBody = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? { ...req.body, model: undefined } : req.body;
    const parsed = parseReviewPostBody(service, safeBody);
    if (parsed.error) return sendReply(res, parsed.error);
    const rateCaller = byokReviewLimiter.tryConsume(callerKey);
    if (!rateCaller.ok) {
      res.set('Retry-After', String(rateCaller.retryAfterSec ?? 60));
      return res.status(429).json({ code: 'rate_limited', error: 'Too many BYOK reviews started from here; try again shortly', retryAfterSec: rateCaller.retryAfterSec ?? 60 });
    }
    const rateGlobal = byokReviewGlobal.tryConsume('all');
    if (!rateGlobal.ok) {
      byokReviewLimiter.refund?.(callerKey);
      res.set('Retry-After', String(rateGlobal.retryAfterSec ?? 60));
      return res.status(503).json({ code: 'busy', error: 'Server busy; try again shortly', retryAfterSec: rateGlobal.retryAfterSec ?? 60 });
    }
    const slot = byokReviewGuard.tryAcquire(callerKey);
    if (!slot.ok) {
      byokReviewLimiter.refund?.(callerKey);
      byokReviewGlobal.refund?.('all');
      res.set('Retry-After', String(slot.retryAfterSec));
      return res.status(slot.status).json({ code: slot.code, error: slot.error, retryAfterSec: slot.retryAfterSec });
    }
    const ac = new AbortController();
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) { gone = true; ac.abort(); } });
    let keepalive = null;
    try {
      const avail = await service.availability(req.params.matchId);
      if (gone) return undefined;
      if (avail?.review_supported === false) {
        byokReviewLimiter.refund?.(callerKey);
        byokReviewGlobal.refund?.('all');
        return sendReply(res, unsupportedModeReply(avail));
      }
      if (!avail?.trace && !avail?.degraded_available) {
        return res.status(404).json({ code: 'no_trace', error: 'No trace for this match' });
      }
      const normHero = String(parsed.hero).trim().toLowerCase().replace(/[\s-]+/g, '_');
      if (!avail.heroes?.some((h) => h.hero === normHero)) {
        return res.status(404).json({ code: 'unknown_hero', error: 'Hero not in match' });
      }
      res.status(200);
      res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.flushHeaders?.();
      const send = (obj) => { if (!gone && !res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
      if (byokKeepaliveMs > 0) {
        keepalive = setInterval(() => { if (!gone && !res.writableEnded) res.write(': keepalive\n\n'); }, byokKeepaliveMs);
        keepalive.unref?.();
      }
      const runtime = deps.byok(byokParsed.key, { thinking: 'enabled', provider: byokParsed.provider, model: byokParsed.model });
      const runSignal = AbortSignal.any([ac.signal, AbortSignal.timeout(byokReviewMaxMs)]);
      const out = await service.reviewByok({
        matchId: req.params.matchId,
        hero: parsed.hero,
        lang: parsed.lang,
        complete: runtime.complete,
        webSearch: runtime.webSearch,
        signal: runSignal,
        onEvent: (e) => {
          if (e?.type === 'tool_start') send({ step: { tool: e.name, args: e.args } });
        },
      });
      if (!gone) {
        if (out.status === 'ready') send(out);
        else send({ error: out.reason ?? out.status ?? 'failed' });
        log(`byok review match=${req.params.matchId} hero=${parsed.hero} -> ${out.status} tools=${out.tool_calls ?? 0} steps=${out.steps ?? 0}${ours(req)}`);
        send({ done: true });
      }
    } catch (error) {
      if (!gone) {
        const code = byokErrorCode(error);
        if (code === 'byok_invalid_key') byokAuthFailLimiter.tryConsume(callerKey);
        log(`byok review failed match=${req.params.matchId} hero=${parsed.hero} -> ${code}${ours(req)}`);
        if (!res.headersSent) {
          return res.status(code === 'byok_invalid_key' ? 401 : code === 'byok_insufficient_balance' ? 402 : code === 'byok_rate_limited' ? 429 : 502).json({ code, error: code });
        }
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify({ error: code })}\n\n`);
          res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
        }
      }
    } finally {
      if (keepalive) clearInterval(keepalive);
      slot.release();
      if (res.headersSent && !res.writableEnded) res.end();
    }
    return undefined;
  }));

  router.post('/api/agent/:matchId/feedback', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    const out = await handlers.feedback(req.params.matchId, req.body ?? {}, {
      internal: isInternal(req),
      beforeCall: () => {
        if (feedbackDaily.full('all')) {
          const retryAfterSec = feedbackDaily.retryAfterSec('all') ?? 3600;
          return { status: 503, retryAfterSec, body: { code: 'busy', error: 'At capacity; try again later', retryAfterSec } };
        }
        const g = feedbackLimiter.tryConsume(key(req));
        if (!g.ok) return { status: 429, retryAfterSec: g.retryAfterSec, body: { code: 'rate_limited', error: 'Too many requests', retryAfterSec: g.retryAfterSec } };
        feedbackDaily.tryConsume('all');
        return null;
      },
    });
    return sendReply(res, out);
  }));

  router.post('/api/agent/:matchId/chat', asyncHandler(async (req, res) => {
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
      return res.status(400).json({ code: byokParsed.error, error: 'Invalid BYOK provider, model, or API key format' });
    }
    const isByok = byokParsed.present;
    if (isByok && !deps.byok) return res.status(501).json({ code: 'byok_not_enabled', error: 'BYOK is not enabled on this server' });
    const rawChatBody = isByok && req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? { ...req.body, model: undefined } : req.body;
    const body = parseChatRequest(service, rawChatBody);
    if (body.error) return sendReply(res, body.error);
    const { model } = body;
    // Listen for the caller leaving before the first await: one who is gone by the time the trace is read
    // must not be admitted, and a paid investigation must not run for a closed connection.
    const ac = new AbortController();
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) { gone = true; ac.abort(); } });
    // Enforce BYOK rate limits BEFORE loading traces / touching GCS so invalid-key bursts cannot amplify IO.
    let byokSlot = null;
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
      const slot = byokChatGuard.tryAcquire(callerKey);
      if (!slot.ok) {
        byokChatLimiter.refund?.(callerKey);
        byokChatGlobal.refund?.('all');
        res.set('Retry-After', String(slot.retryAfterSec));
        return res.status(slot.status).json({ code: slot.code, error: slot.error, retryAfterSec: slot.retryAfterSec });
      }
      byokSlot = slot;
    }
    let callerDailyCharged = false;
    let callerDailyRefunded = false;
    const refundCallerDaily = () => {
      if (!callerDailyCharged || callerDailyRefunded) return;
      callerDailyRefunded = true;
      void chatCallerDaily?.refund?.(callerKey);
    };
    let sentDelta = false;
    const send = (obj) => { if (!gone && !res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
    try {
      // Nothing is spent on a turn that cannot be answered: no replay trace, a hero not in it, no model.
      const avail = await service.availability(req.params.matchId);
      if (gone) return undefined;
      if (avail?.review_supported === false) {
        if (isByok) {
          byokChatLimiter.refund?.(callerKey);
          byokChatGlobal.refund?.('all');
        }
        return sendReply(res, unsupportedModeReply(avail));
      }
      const cannot = chatPreconditionError(isByok ? { ...avail, model_configured: true } : avail, body.hero);
      if (cannot) {
        res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' });
        res.write(`data: ${JSON.stringify({ error: cannot })}\n\ndata: ${JSON.stringify({ done: true })}\n\n`);
        return res.end();
      }
      if (!isByok) {
        const no = await admit(req, [[chatLimiter, callerKey, 'caller'], ...(chatCallerDaily ? [[chatCallerDaily, callerKey, 'caller_daily']] : []), [chatGlobal, 'all', 'all'], [chatDaily, 'all', 'daily']]);
        if (no) return refuse(res, no);
        if (chatCallerDaily) callerDailyCharged = true;
        if (gone) { refundCallerDaily(); return undefined; }
      }
      res.status(200);
      res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.flushHeaders?.();
      const byokRuntime = isByok ? deps.byok(byokParsed.key, { thinking: 'disabled', provider: byokParsed.provider, model: byokParsed.model }) : null;
      const chatSignal = isByok ? AbortSignal.any([ac.signal, AbortSignal.timeout(byokChatMaxMs)]) : ac.signal;
      const rawByokReview = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body.byok_review : null;
      const rawByokReviewSig = typeof req.body?.byok_review_sig === 'string' ? req.body.byok_review_sig.trim().slice(0, 256) : null;
      const out = await service.chat({
        matchId: req.params.matchId, hero: body.hero, lang: body.lang, ...(body.coach ? { coach: body.coach } : {}), model, question: body.question, history: body.history, signal: chatSignal,
        ...(body.playhead ? { playhead: body.playhead } : {}),
        ...(byokRuntime ? { byokComplete: byokRuntime.complete, byokWebSearch: byokRuntime.webSearch } : {}),
        ...(rawByokReview && rawByokReviewSig ? { byokReview: rawByokReview, byokReviewSig: rawByokReviewSig } : {}),
        onEvent: (e) => {
          if (e.type === 'tool_start') send({ step: { tool: e.name, args: e.args } });
          else if (e.type === 'text_delta' && typeof e.delta === 'string' && e.delta) { sentDelta = true; send({ delta: e.delta }); }
          else if (e.type === 'text_reset' && sentDelta) { sentDelta = false; send({ replace_text: '' }); }
        },
      });
      if (out.status === 'ok') {
        const manifestField = { ...(out.turn_manifest ? { turn_manifest: out.turn_manifest } : {}),
          ...(req.body?.resolve_replay_time === true && out.replay_time != null ? { replay_time: out.replay_time } : {}) };
        if (sentDelta) {
          if (!out.stream_matches) send({ replace_text: out.text, ...(out.unverified.length ? { unverified: out.unverified } : {}), ...manifestField });
          else if (Object.keys(manifestField).length) send(manifestField);
        } else {
          send({ text: out.text, ...(out.unverified.length ? { unverified: out.unverified } : {}), ...manifestField });
        }
      } else {
        refundCallerDaily();
        if (sentDelta) send({ replace_text: '' });
        send({
          error: out.status,
          ...(!isByok && out.reason === 'model_out_of_credit'
            ? { reason: out.reason, retry_in_sec: out.retry_in_sec } : {}),
        });
      }
      // Only operational counts. BYOK never enters the structured log.
      log(`${isByok ? 'byok ' : ''}chat match=${req.params.matchId} hero=${body.hero}${model ? ` model=${model}` : ''} -> ${out.status} tools=${out.tool_calls?.length ?? 0} ${formatUsageLog(out.usage)} unverified=${out.unverified?.length ?? 0}`);
      if (!isByok) {
        void chatLog({
          surface: 'match_chat',
          matchId: req.params.matchId,
          hero: body.hero,
          lang: body.lang,
          model: model ?? null,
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
        if (sentDelta) send({ replace_text: '' });
        const errCode = isByok ? byokErrorCode(error) : siteChatErrorCode(error);
        if (isByok && errCode === 'byok_invalid_key') byokAuthFailLimiter.tryConsume(callerKey);
        log(`${isByok ? 'byok ' : ''}chat failed match=${req.params.matchId}: ${isByok ? errCode : (error?.name ?? 'error')}`);
        if (!isByok) {
          void chatLog({
            surface: 'match_chat',
            matchId: req.params.matchId,
            hero: body.hero,
            lang: body.lang,
            model: model ?? null,
            turn: (body.history?.length ?? 0) + 1,
            question: body.question,
            status: 'failed',
            internal: isInternal(req),
          });
        }
        if (res.headersSent) send({ error: errCode });
        else return res.status(errCode === 'byok_invalid_key' ? 401 : errCode === 'byok_insufficient_balance' ? 402 : errCode === 'byok_rate_limited' ? 429 : 502).json({ code: errCode, error: errCode });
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

  router.get('/api/agent/:matchId/team-audit', asyncHandler(async (req, res) => {
    const parsed = parseTeamAuditQueryRequest(service, req.query);
    if (parsed.error) return sendReply(res, parsed.error);
    const g = readLimiter.tryConsume(key(req));
    if (!g.ok) return limited(res, g);
    return sendReply(res, await handlers.teamAuditStatus(req.params.matchId, req.query));
  }));

  router.post('/api/agent/:matchId/team-audit', asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    const callerKey = key(req);
    const parsed = parseTeamAuditPostRequest(service, req.body);
    if (parsed.error) return sendReply(res, parsed.error);
    const ac = new AbortController();
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) { gone = true; ac.abort(); } });
    let callerDailyCharged = false;
    const refundCallerDaily = () => {
      if (!callerDailyCharged) return;
      callerDailyCharged = false;
      void chatCallerDaily?.refund?.(callerKey);
    };
    const reply = await handlers.teamAuditStart(req.params.matchId, req.body, {
      signal: ac.signal,
      admit: async () => {
        if (gone) return { status: 499, body: { code: 'aborted', error: 'Client disconnected' } };
        const ref = await admit(req, [
          [chatLimiter, callerKey, 'caller'],
          ...(chatCallerDaily ? [[chatCallerDaily, callerKey, 'caller_daily']] : []),
          [chatGlobal, 'all', 'all'],
          [chatDaily, 'all', 'daily'],
          ...(ceilingOf(parsed.model) ? [[modelGlobal, ceilingOf(parsed.model), 'all']] : []),
        ]);
        if (!ref && chatCallerDaily) callerDailyCharged = true;
        return ref;
      },
    });
    if (gone || res.writableEnded || res.destroyed) {
      if (reply.status !== 200 || reply.body?.status !== 'ready') refundCallerDaily();
      return undefined;
    }
    if (reply.status >= 500 || reply.body?.status === 'failed' || reply.body?.status === 'unavailable') refundCallerDaily();
    if (reply.status === 200 && reply.body?.status === 'ready') {
      const a = reply.body.audit;
      log(`team-audit match=${req.params.matchId} side=${a?.side ?? parsed.side} tone=${a?.tone ?? parsed.tone} lang=${a?.lang ?? parsed.lang} cached=${reply.body.cached === true ? 1 : 0} ${formatUsageLog(reply.body.usage)} dropped=${reply.body.verification?.dropped ?? 0}${ours(req)}`);
    }
    return sendReply(res, reply);
  }));

  router.post('/api/agent/:matchId/team-audit/stream', asyncHandler(async (req, res) => {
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
      return res.status(400).json({ code: byokParsed.error, error: 'Invalid BYOK provider, model, or API key format' });
    }
    const isByok = byokParsed.present;
    if (isByok && !deps.byok) return res.status(501).json({ code: 'byok_not_enabled', error: 'BYOK is not enabled on this server' });

    const rawBody = isByok && req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? { ...req.body, model: undefined }
      : req.body;
    const parsed = parseTeamAuditPostRequest(service, rawBody);
    if (parsed.error) return sendReply(res, parsed.error);

    let byokSlot = null;
    if (isByok) {
      const rc = byokChatLimiter.tryConsume(callerKey);
      if (!rc.ok) {
        res.set('Retry-After', String(rc.retryAfterSec ?? 60));
        return res.status(429).json({ code: 'rate_limited', error: 'Too many BYOK requests; try again shortly', retryAfterSec: rc.retryAfterSec ?? 60 });
      }
      const rg = byokChatGlobal.tryConsume('all');
      if (!rg.ok) {
        byokChatLimiter.refund?.(callerKey);
        res.set('Retry-After', String(rg.retryAfterSec ?? 60));
        return res.status(503).json({ code: 'busy', error: 'Server busy; try again shortly', retryAfterSec: rg.retryAfterSec ?? 60 });
      }
      const slot = byokChatGuard.tryAcquire(callerKey);
      if (!slot.ok) {
        byokChatLimiter.refund?.(callerKey);
        byokChatGlobal.refund?.('all');
        res.set('Retry-After', String(slot.retryAfterSec));
        return res.status(slot.status).json({ code: slot.code, error: slot.error, retryAfterSec: slot.retryAfterSec });
      }
      byokSlot = slot;
    }

    const ac = new AbortController();
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) { gone = true; ac.abort(); } });
    let callerDailyCharged = false;
    let callerDailyRefunded = false;
    const refundCallerDaily = () => {
      if (!callerDailyCharged || callerDailyRefunded) return;
      callerDailyRefunded = true;
      void chatCallerDaily?.refund?.(callerKey);
    };
    let keepalive = null;
    const ensureSseHeaders = () => {
      if (res.headersSent || gone) return;
      res.status(200);
      res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.flushHeaders?.();
      if (byokKeepaliveMs > 0 && !keepalive) {
        keepalive = setInterval(() => { if (!gone && !res.writableEnded) res.write(': keepalive\n\n'); }, byokKeepaliveMs);
        keepalive.unref?.();
      }
    };
    const send = (obj) => {
      if (gone || res.writableEnded) return;
      ensureSseHeaders();
      res.write(`data: ${JSON.stringify(obj)}\n\n`);
    };

    try {
      const byokRuntime = isByok ? deps.byok(byokParsed.key, { thinking: 'disabled', provider: byokParsed.provider, model: byokParsed.model }) : null;
      const runSignal = isByok ? AbortSignal.any([ac.signal, AbortSignal.timeout(byokReviewMaxMs)]) : ac.signal;
      const reply = await handlers.teamAuditStart(req.params.matchId, rawBody, {
        signal: runSignal,
        ...(byokRuntime ? { byokComplete: byokRuntime.complete } : {}),
        onEvent: (e) => {
          if (e?.type === 'tool_start') send({ step: { tool: e.name, args: e.args } });
        },
        ...(isByok ? {} : {
          admit: async () => {
            if (gone) return { status: 499, body: { code: 'aborted', error: 'Client disconnected' } };
            const ref = await admit(req, [
              [chatLimiter, callerKey, 'caller'],
              ...(chatCallerDaily ? [[chatCallerDaily, callerKey, 'caller_daily']] : []),
              [chatGlobal, 'all', 'all'],
              [chatDaily, 'all', 'daily'],
              ...(ceilingOf(parsed.model) ? [[modelGlobal, ceilingOf(parsed.model), 'all']] : []),
            ]);
            if (!ref && chatCallerDaily) callerDailyCharged = true;
            return ref;
          },
        }),
      });
      if (gone || res.writableEnded || res.destroyed) {
        if (reply.status !== 200 || reply.body?.status !== 'ready') refundCallerDaily();
        return undefined;
      }
      if (!res.headersSent && reply.status !== 200) {
        if (reply.status >= 500 || reply.body?.status === 'failed' || reply.body?.status === 'unavailable') refundCallerDaily();
        return sendReply(res, reply);
      }
      if (reply.status === 200 && reply.body?.status === 'ready') {
        const a = reply.body.audit;
        log(`${isByok ? 'byok ' : ''}team-audit-stream match=${req.params.matchId} side=${a?.side ?? parsed.side} tone=${a?.tone ?? parsed.tone} lang=${a?.lang ?? parsed.lang} cached=${reply.body.cached === true ? 1 : 0} ${formatUsageLog(reply.body.usage)} dropped=${reply.body.verification?.dropped ?? 0}${ours(req)}`);
        send(reply.body);
      } else {
        refundCallerDaily();
        send({ error: reply.body?.code ?? reply.body?.reason ?? reply.body?.status ?? 'failed', ...(reply.body?.retry_in_sec ? { retry_in_sec: reply.body.retry_in_sec } : {}) });
      }
      send({ done: true });
    } catch (error) {
      refundCallerDaily();
      if (!gone) {
        const code = isByok ? byokErrorCode(error) : 'failed';
        if (isByok && code === 'byok_invalid_key') byokAuthFailLimiter.tryConsume(callerKey);
        log(`${isByok ? 'byok ' : ''}team-audit-stream failed match=${req.params.matchId}: ${isByok ? code : (error?.name ?? 'error')}`);
        if (!res.headersSent) {
          return res.status(code === 'byok_invalid_key' ? 401 : code === 'byok_insufficient_balance' ? 402 : code === 'byok_rate_limited' ? 429 : 502).json({ code, error: code });
        }
        send({ error: code });
        send({ done: true });
      }
    } finally {
      if (keepalive) clearInterval(keepalive);
      byokSlot?.release();
      if (res.headersSent && !res.writableEnded) res.end();
    }
    return undefined;
  }));

  // Public landing pages and link previews. Uses :pageMatchId so invalid IDs fall through to
  // the SPA shell with generic meta tags instead of tripping router.param('matchId') JSON 400.
  if (deps.page) {
    router.get([...PUBLIC_PATHS, '/index.html'], (req, res, next) => {
      const html = deps.page.html();
      if (!html) return next();
      const meta = publicPageMeta(req.path, new URL(req.url, SITE).searchParams.get('lang'));
      if (!meta) return next();
      res.set('Cache-Control', 'no-cache').type('html').send(injectMeta(html, meta));
    });

    // These must be served before the SPA fallback, which returns HTML for unknown paths.
    const sitemap = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...PUBLIC_URLS.map(href => `  <url><loc>${href}</loc></url>`),
      '</urlset>',
    ].join('\n');
    router.get('/sitemap.xml', (_req, res) => res.type('application/xml').send(sitemap));
    router.get('/robots.txt', (_req, res) => res.type('text/plain').send(`User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`));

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
      const model = hero ? modelId(req.query.model) : null;
      const urlLang = lang === 'en' ? null : lang;
      const url = !validId ? null : hero
        ? shareUrl(matchNum, { hero, model, lang: urlLang })
        : shareUrl(matchNum, { slot, pos, lang: urlLang });
      let meta = { ...GENERIC[lang], image: null, url };
      if (validId && deps.getMatchDetail && pageLimiter.tryConsume(key(req)).ok) {
        let timer; let verdictTimer;
        try {
          const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('preview timeout')), timeoutMs); });
          const verdictOf = hero && deps.page.review
            ? Promise.race([
              Promise.resolve().then(() => deps.page.review(matchNum, hero, lang, model)).then((r) => (typeof r?.verdict === 'string' ? r.verdict : null), () => null),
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
   * budget as the page's.
   *
   * Cross-origin policy (Option A): read-only tools (`recent_matches`, `match_scoreboard`, `hero_matchup`,
   * `wiki_lookup`, `mechanics_lookup`, and cached `replay_review` reads) stay cross-origin accessible with
   * `Access-Control-Allow-Origin: *`; paid actions (`prepare`, `start`, `ask`) reject foreign browser
   * `Origin` headers (allowing missing `Origin`, same-host, and loopback origins) before touching any quota.
   */
  router.forRequest = (req, res) => {
    const callerKey = key(req);
    const isGrok = Boolean(grokChannel?.isGrokRequest?.(req));
    const channel = isGrok ? 'grok' : null;
    const viaTag = isGrok ? ' mcp grok' : ' mcp';
    const activeReadLimiter = isGrok ? grokReadLimiter : readLimiter;
    const readBucketKey = isGrok ? 'grok' : callerKey;
    const originCheck = validateSameOrigin(req, { allowLoopback: true });
    const assertPaidOrigin = (action) => {
      if (originCheck.ok) return;
      log(`mcp cross-origin refused action=${action} origin_host=${originCheck.originHost ?? 'invalid'}${ours(req)}`);
      throw mcpError(
        'FORBIDDEN',
        'Cross-origin browser requests cannot start hosted replay parsing, reviews, or Q&A on /mcp. Use a non-browser MCP client, same origin, or localhost.',
      );
    };
    const ac = new AbortController();
    let gone = false;
    const markGone = () => { if (!res?.writableEnded) { gone = true; ac.abort(); } };
    if (res) {
      if (res.destroyed || req?.destroyed) markGone();
      else res.on?.('close', markGone);
    }
    const readGate = () => {
      const g = activeReadLimiter.tryConsume(readBucketKey);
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
      read: () => activeReadLimiter.tryConsume(readBucketKey),
      validMatch: (id) => MATCH_ID.test(String(id)),
      availability: (id) => service.availability(String(id)),
      status: (id, hero, lang) => service.status(String(id), hero, langOf(lang), null),
      lastFailure: (id, hero, lang) => (service.lastFailure ? service.lastFailure(String(id), hero, langOf(lang), null) : Promise.resolve(null)),
      prepare: (id) => {
        assertPaidOrigin('prepare');
        return startParse(req, String(id), viaTag, { channel });
      },
      start: (id, hero, lang, opts) => {
        assertPaidOrigin('start');
        return startReview(req, String(id), hero, langOf(lang), null, viaTag, { ...opts, channel });
      },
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
        return { ...brief, lines: { en: matchupLines(brief, 'en'), zh: matchupLines(brief, 'zh'), ru: matchupLines(brief, 'ru'), es: matchupLines(brief, 'es') } };
      },
      async wiki(args = {}) {
        readGate();
        const out = dispatchWikiQuery(args);
        if (out?.error) {
          const code = /missing/.test(out.error)
            ? 'UPSTREAM'
            : /not_found/.test(out.error)
              ? 'NOT_FOUND'
              : 'INVALID_INPUT';
          throw mcpError(code, out.error);
        }
        return out;
      },
      async mechanics(args = {}) {
        readGate();
        const out = dispatchMechanicsQuery(args);
        if (out?.error) {
          const code = /missing/.test(out.error)
            ? 'UPSTREAM'
            : /not_found/.test(out.error)
              ? 'NOT_FOUND'
              : 'INVALID_INPUT';
          throw mcpError(code, out.error);
        }
        return out;
      },
      async ask(matchIdRaw, heroRaw, questionRaw, { lang = 'en', coach = undefined, history = [] } = {}) {
        assertPaidOrigin('ask');
        const id = matchIdOf(matchIdRaw);
        const question = String(questionRaw ?? '').trim();
        if (!question || question.length > 500) throw mcpError('INVALID_INPUT', 'question must be 1–500 characters');
        if (heroRaw == null || String(heroRaw).trim() === '') throw mcpError('INVALID_INPUT', 'hero is required');
        if (gone) throw mcpError('UPSTREAM', 'Caller disconnected');
        const avail = await service.availability(id);
        if (gone) throw mcpError('UPSTREAM', 'Caller disconnected');
        if (!avail.trace && !avail.degraded_available) {
          if (avail.parse?.status === 'failed' && avail.parse.reason === 'replay_gone') {
            throw mcpError(
              'NOT_FOUND',
              'Valve\'s replay for this match has expired (>14 days) and OpenDota has no parsed match data for it. Use match_scoreboard for the scoreboard summary.',
              { reason: 'replay_gone' },
            );
          }
          throw mcpError('NOT_FOUND', 'This match has no parsed replay trace yet. Call replay_review first to parse the Valve replay.', { reason: 'no_trace' });
        }
        const resolvedHero = resolveHero(avail.heroes, heroRaw);
        if (!resolvedHero) throw mcpError('INVALID_INPUT', `Hero not in this match: ${heroRaw}`);
        if (!avail.model_configured) throw mcpError('UPSTREAM', 'Replay chat model is not configured on this server right now');
        const parsedChat = parseChatRequest(service, { hero: resolvedHero.hero, question, lang: langOf(lang), ...(coach ? { coach } : {}), history });
        if (parsedChat.error) throw mcpError('INVALID_INPUT', parsedChat.error.body?.error ?? 'Invalid chat request');
        const safeHistory = parsedChat.history ?? [];
        const chatChecks = isGrok
          ? [[grokChatLimiter, 'grok', 'caller'], ...(grokChatDaily ? [[grokChatDaily, 'grok', 'daily']] : []), [chatGlobal, 'all', 'all'], [chatDaily, 'all', 'daily']]
          : [[chatLimiter, callerKey, 'caller'], [chatGlobal, 'all', 'all'], [chatDaily, 'all', 'daily']];
        const no = await admit(req, chatChecks);
        if (no) {
          if (res && !res.headersSent && no.body?.retryAfterSec) res.set('Retry-After', String(no.body.retryAfterSec));
          const code = no.status === 429 || no.body?.code === 'daily_cap' ? 'RATE_LIMITED' : 'UPSTREAM';
          throw mcpError(code, no.body?.error ?? 'Too many requests', { retryAfterSec: no.body?.retryAfterSec });
        }
        if (gone) {
          if (isGrok) void grokChatDaily?.refund?.('grok');
          throw mcpError('UPSTREAM', 'Caller disconnected');
        }
        let out;
        try {
          out = await service.chat({
            matchId: id,
            hero: resolvedHero.hero,
            lang: langOf(lang),
            ...(parsedChat.coach ? { coach: parsedChat.coach } : {}),
            model: null,
            question,
            history: safeHistory,
            signal: ac.signal,
          });
        } catch (err) {
          if (isGrok) void grokChatDaily?.refund?.('grok');
          if (!gone) {
            void chatLog({
              surface: isGrok ? 'mcp_grok_ask' : 'mcp_ask',
              matchId: id,
              hero: resolvedHero.hero,
              lang: langOf(lang),
              model: null,
              turn: safeHistory.length + 1,
              question,
              status: 'failed',
              internal: isInternal(req),
            });
          }
          throw err;
        }
        if (out.status !== 'ok' && isGrok) void grokChatDaily?.refund?.('grok');
        void chatLog({
          surface: isGrok ? 'mcp_grok_ask' : 'mcp_ask',
          matchId: id,
          hero: resolvedHero.hero,
          lang: langOf(lang),
          model: null,
          turn: safeHistory.length + 1,
          question,
          status: out.status,
          tool_calls: out.tool_calls,
          tool_details: out.tool_details,
          repair_rounds: out.repair_rounds,
          unverified: out.unverified,
          answer: out.text ?? null,
          internal: isInternal(req),
        });
        if (out.status !== 'ok') throw mcpError('UPSTREAM', 'Could not answer from the replay right now');
        const isDegraded = Boolean(!avail.trace && avail.degraded_available) || out.source_mode === 'opendota_parsed_only';
        log(`chat match=${id} hero=${resolvedHero.hero} via=${isGrok ? 'mcp-grok' : 'mcp'} -> ${out.status} tools=${out.tool_calls?.length ?? 0} ${formatUsageLog(out.usage)} unverified=${out.unverified?.length ?? 0}`);
        return {
          match_id: Number(id),
          hero: resolvedHero.hero,
          lang: langOf(lang),
          answer: out.text,
          source: isDegraded ? 'opendota_parsed_only' : 'replay',
          ...(isDegraded ? { source_mode: 'opendota_parsed_only' } : {}),
          surface: 'remote_mcp',
          unverified: out.unverified ?? [],
          ...(out.turn_manifest ? { turn_manifest: out.turn_manifest } : {}),
        };
      },
    };
  };
  router.admitParse = tryAdmitParse;
  router.admitUploadSign = tryAdmitUploadSign;
  return router;
}
