/**
 * The agent as a service: replay → trace jobs, deep-review jobs, and what is
 * kept of both. All IO is injected, so it runs offline in tests.
 *
 * Parse coordination lives in `./service/parseCoordinator.js`; deep-review
 * execution, checkpointing and circuit breaking live in `./service/reviewRunner.js`.
 */
import { randomBytes } from 'node:crypto';
import { DEEP_REVIEW_PROMPT_VERSION, DEEP_REVIEW_SCHEMA, MAX_FINDINGS, runDeepReview, withoutHandles } from './deepReview.js';
import { baselineSnapshotStatus, isBaselineRef, localizeBaselineRecord } from './review/baselineSnapshot.js';
import { gzipSync } from 'node:zlib';
import { normalizeUiLang } from '../aiLanguage.js';
import {
  SIGNED_UPLOAD_MAX_BYTES,
  SIGNED_UPLOAD_MIN_BYTES,
  createV4SignedPutUrl,
} from '../matchReview/replayIngest/gcs.js';
import { isUploadKeyFor } from './tracePipeline.js';
import { REVIEW_FLAG_SCHEMA, feedbackKey, feedbackRecord, mergeReviewFlag, reviewFlagKey } from './feedback.js';
import { checkedPart, runChat } from './chat.js';
import { signReviewContext, verifyReviewContext } from './chatManifest.js';
import {
  TEAM_AUDIT_PROMPT_VERSION,
  TEAM_AUDIT_SCHEMA,
  TEAM_AUDIT_TONES,
  resolveAuditSide,
  runTeamAudit,
} from './teamAudit.js';
import { isUltimate, lanePlaces, namesIn, resolveRef } from './evidence.js';
import {
  DEGRADED_SOURCE_MODE,
  canUseDegradedOpenDota,
  degradedHeroes,
  resolveDegradedRef,
} from './matchJsonAdapter.js';
import { playbackOf, playbackFrames } from './playback.js';
import { readerCases, hasStudy } from './study/lookup.js';
import { readerLanes, readerOpening } from './study/lanes.js';
import { momentFrames } from './moment.js';
import { heroTrackData } from './track.js';
import { placeNames } from './places.js';
import { HEROES_BY_KEY, getStaticHero, heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { createFileStore, createJsonStore, createTraceStore } from './stores.js';
import { DEFAULT_AGENT_MODEL } from './models.js';
import { checkEngineAvailability } from './verifiedRunner.js';
import { createWebSearch } from './webSearch.js';
import { canRetryOnFallback, maxFallbackRetries, tracked } from './failover.js';
import { traceIsOutdated } from './traceBuild.js';
import { goldLead, isMidwayTrace } from '../../packages/review-engine/src/trace/index.js';
import {
  TRENDS_MAX_GAMES,
  TRENDS_MIN_GAMES,
  classifyTrendMatchMode,
  extractPlayerTrendSample,
  summarizePlayerTrends,
} from './playerTrends.js';
import { playerReplayAccess } from './playerReview/replayAccess.js';
import { MAX_DETAIL_ONLY_MATCHES, MAX_DIAGNOSTIC_REPLAYS, buildPlayerDossier, buildReplayDiagnostics, extractReplayGameDiagnostics, runPlayerCoach } from './playerReview/index.js';
import { classifyMatchType } from './matchType.js';
import { isMidwayMatch, midwayPlayersOf } from './midway/identity.js';
import {
  PARSE_BACKOFF_DEFAULT_MS,
  PARSE_BACKOFF_MS,
  PARSE_BACKOFF_MULTIPLIER,
  createParseCoordinator,
  parseBackoffMs,
} from './service/parseCoordinator.js';
import {
  MODEL_DOWN_MS,
  MODEL_DOWN_REASONS,
  PLAYER_TRENDS_TIMEOUT_MS,
  SLOW_REVIEW_MAX_MS,
  createReviewRunner,
  publicAccountIdForHero,
  reviewFailure,
} from './service/reviewRunner.js';

export {
  SLOW_REVIEW_MAX_MS,
  PLAYER_TRENDS_TIMEOUT_MS,
  PARSE_BACKOFF_MS,
  PARSE_BACKOFF_DEFAULT_MS,
  PARSE_BACKOFF_MULTIPLIER,
  parseBackoffMs,
  MODEL_DOWN_MS,
  publicAccountIdForHero,
  reviewFailure,
};

const HERO_BY_SLUG = HEROES_BY_KEY;

/** Traces from a directory (what scripts/build-trace.mjs writes). */
export function createFileTraceStore(dir, options) {
  return createTraceStore(dir ? createFileStore(dir) : null, options);
}

/**
 * @param {{
 *   traces: { get: (matchId: number | string) => Promise<any>, getNoCache?: (matchId: number | string) => Promise<any>, readStrict?: (matchId: number | string) => Promise<any>, has?: (matchId: number | string) => Promise<boolean>, raw?: (matchId: number | string) => Promise<Buffer | null>, evict?: (matchId: number | string) => void },
 *   complete?: Function | null,
 *   model?: string | null,
 *   models?: Record<string, { complete: Function, name?: string | null, maxMs?: number }> | null,
 *   defaultModel?: string | null,
 *   resolveModels?: () => { models?: Record<string, any>, defaultModel?: string | null, modelMeta?: Record<string, any> | null },
 *   resolveWebSearch?: (() => ((args: any) => Promise<object>)) | null,
 *   modelMeta?: Record<string, any> | null,
 *   pipeline?: { run: (matchId: number | string, o?: { onStage?: (stage: string) => void }) => Promise<{ ok: boolean, reason?: string }>, runUploaded?: (matchId: number | string, uploadKey: string, o?: any) => Promise<{ ok: boolean, reason?: string }> } | null,
 *   archive?: any,
 *   replayArchive?: any,
 *   demUpload?: { bucket: string, serviceAccountEmail: string, signPutUrl?: Function, tokenProvider?: () => Promise<string>, signBytes?: Function, fetchImpl?: typeof fetch, maxBytes?: number, expiresSec?: number, randomHex?: () => string } | null,
 *   reparseOldTraces?: boolean,
 *   translateEnabled?: boolean,
 *   getMatchDetail?: (id: number, opts?: { signal?: AbortSignal }) => Promise<any>,
 *   getMatchForMode?: (id: number) => Promise<any>,
 *   recent?: { get: (accountId: number) => Promise<{ matches?: any[] }> } | null,
 *   resolvePlayerHistory?: ((o: { match: any, trace: any, hero: string, matchId: number | string, roleGroup: string | null }) => Promise<any> | any) | null,
 *   onReviewTraceReady?: Function | null,
 *   docs?: { get: (key: string) => Promise<any>, put: (key: string, value: any) => Promise<void>, list?: (prefix?: string) => Promise<string[]>, delete?: (key: string) => Promise<void>, getWithMeta?: Function, putIfMatch?: Function, deleteIfMatch?: Function } | null,
 *   feedback?: { put: (key: string, value: any) => Promise<void> } | null,
 *   balanceMonitor?: { down?: Function, healthySince?: Function } | null,
 *   modelDown?: Map<string, number> | null,
 *   manifestSecret?: string | Buffer | null,
 *   reviewDir?: string | null,
 *   beatMs?: number,
 *   fillPlayerNotes?: boolean,
 *   dispatch?: ((task: { kind: 'parse' | 'review', matchId: string, hero?: string, lang?: string, model?: string }) => Promise<void>) | null,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 *   feedbackLog?: (record: object) => void,
 * }} deps
 */
export function createAgentService(deps) {
  const { traces } = deps;
  const currentCatalog = () => {
    if (typeof deps.resolveModels === 'function') {
      const resolved = deps.resolveModels() ?? {};
      const map = resolved.models ?? {};
      const ids = Object.keys(map);
      const def = ids.length ? (resolved.defaultModel && map[resolved.defaultModel] ? resolved.defaultModel : ids[0]) : null;
      const rest = new Map(Object.entries(map).filter(([id]) => id !== def));
      return { hasCatalog: ids.length > 0, defaultModel: def, mainEngine: def != null ? map[def] ?? null : null, others: rest, modelMeta: resolved.modelMeta ?? null };
    }
    const def = deps.models ? deps.defaultModel ?? Object.keys(deps.models)[0] ?? null : null;
    const main = deps.models ? (def != null ? deps.models[def] ?? null : null) : deps.complete ? { complete: deps.complete, name: deps.model ?? null } : null;
    const rest = new Map(Object.entries(deps.models ?? {}).filter(([id]) => id !== def));
    return { hasCatalog: Boolean(deps.models), defaultModel: def, mainEngine: main, others: rest, modelMeta: deps.modelMeta ?? null };
  };
  const modelOf = (v) => {
    const { defaultModel, others } = currentCatalog();
    return v == null || v === '' || (defaultModel != null && v === defaultModel) ? null : others.has(v) ? v : false;
  };
  const engineOf = (model) => {
    const { mainEngine, others } = currentCatalog();
    return (model ? others.get(model) : mainEngine) ?? null;
  };
  const idOf = (model) => model ?? currentCatalog().defaultModel;
  const pipeline = deps.pipeline ?? null;
  const reparseOldTraces = deps.reparseOldTraces === true;
  const resolveWebSearch = typeof deps.resolveWebSearch === 'function' ? deps.resolveWebSearch : null;
  const log = deps.log ?? (() => {});
  const feedbackLog = deps.feedbackLog ?? (() => {});
  const now = deps.now ?? (() => Date.now());
  const docs = deps.docs ?? (deps.reviewDir ? createJsonStore(createFileStore(deps.reviewDir)) : null);
  const dispatch = deps.dispatch ?? null;
  const runner = `${now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  const suffixOf = (model = null, version = DEEP_REVIEW_PROMPT_VERSION) => {
    const id = idOf(model);
    return `p${version}${id && id !== DEFAULT_AGENT_MODEL ? `.m-${id}` : ''}`;
  };
  const keyOf = (matchId, hero, model = null, version = DEEP_REVIEW_PROMPT_VERSION) => `${matchId}.${hero}.${suffixOf(model, version)}`;
  const legacyKeyOf = (matchId, hero, lang, model = null, version = DEEP_REVIEW_PROMPT_VERSION) => `${matchId}.${hero}.${lang}.${suffixOf(model, version)}`;
  const jobKeyOf = (matchId, hero, lang, model = null) => legacyKeyOf(matchId, hero, normalizeUiLang(lang), model, DEEP_REVIEW_PROMPT_VERSION);
  const degradedJobKeyOf = (matchId, hero, lang, model = null) => `${legacyKeyOf(matchId, hero, normalizeUiLang(lang), model, DEEP_REVIEW_PROMPT_VERSION)}.od`;
  const read = async (key) => { try { return docs ? await docs.get(key) : null; } catch { return null; } };
  const write = async (key, value) => { try { if (docs) await docs.put(key, value); } catch { log(`agent doc not saved key=${key}`); } };
  const drop = async (key) => { await write(key, { v: 0 }); try { await docs?.delete?.(key); } catch { /* emptied above */ } };

  async function matchOf(matchId, opts = undefined) {
    if (!deps.getMatchDetail) return null;
    try { return await (opts ? deps.getMatchDetail(Number(matchId), opts) : deps.getMatchDetail(Number(matchId))); } catch { return null; }
  }

  const heroKeyOf = (hero) => String(hero ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');

  function raceSignal(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('The operation timed out.', 'TimeoutError'));
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(signal.reason ?? new DOMException('The operation timed out.', 'TimeoutError'));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (v) => { signal.removeEventListener('abort', onAbort); resolve(v); },
        (e) => { signal.removeEventListener('abort', onAbort); reject(e); },
      );
    });
  }
  const sleepSignal = (ms, signal) => raceSignal(new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); }), signal);

  const archive = deps.archive ?? deps.replayArchive ?? null;
  const demUploadCfg = deps.demUpload
    && typeof deps.demUpload.bucket === 'string' && deps.demUpload.bucket.trim()
    && typeof deps.demUpload.serviceAccountEmail === 'string' && deps.demUpload.serviceAccountEmail.includes('@')
    ? {
        bucket: deps.demUpload.bucket.trim(),
        serviceAccountEmail: deps.demUpload.serviceAccountEmail.trim(),
        signPutUrl: deps.demUpload.signPutUrl ?? createV4SignedPutUrl,
        tokenProvider: deps.demUpload.tokenProvider,
        signBytes: deps.demUpload.signBytes,
        fetchImpl: deps.demUpload.fetchImpl,
        maxBytes: Number.isSafeInteger(deps.demUpload.maxBytes) && deps.demUpload.maxBytes > 0
          ? Math.min(deps.demUpload.maxBytes, SIGNED_UPLOAD_MAX_BYTES)
          : SIGNED_UPLOAD_MAX_BYTES,
        expiresSec: Number.isInteger(deps.demUpload.expiresSec) && deps.demUpload.expiresSec >= 1 && deps.demUpload.expiresSec <= 900
          ? deps.demUpload.expiresSec
          : 600,
        randomHex: deps.demUpload.randomHex ?? (() => randomBytes(16).toString('hex')),
      }
    : null;
  const canUploadDem = Boolean(demUploadCfg && typeof pipeline?.runUploaded === 'function');

  /** Block AI deep review / replay parse / team audit / chat on PVE, Bot, and Event matches. */
  async function pveRefusalOf(matchId, prefetchedMatch = undefined) {
    const match = prefetchedMatch !== undefined ? prefetchedMatch : await matchOf(matchId);
    if (!match) return null;
    const mt = classifyMatchType(match);
    if (mt.review_supported !== false) return null;
    const midway = isMidwayMatch(match, matchId);
    return {
      status: 'unsupported_mode',
      reason: 'pve_not_supported',
      match_type: mt.match_type,
      ...(midway ? { midway_match_id: String(matchId), midway_players: midwayPlayersOf(match) } : {}),
      ...(mt.subtype ? { subtype: mt.subtype } : {}),
      ...(mt.label ? { match_type_label: mt.label } : {}),
    };
  }

  const parseCoordinator = createParseCoordinator({
    traces,
    pipeline,
    archive,
    reparseOldTraces,
    docs,
    dispatch,
    hasMatchDetail: Boolean(deps.getMatchDetail),
    beatMs: deps.beatMs,
    now,
    log,
    runner,
    read,
    write,
    matchOf,
    pveRefusalOf,
    raceSignal,
    sleepSignal,
  });

  async function seatOf(matchId, hero) {
    const trace = await parseCoordinator.freshTraceOf(matchId);
    if (!trace || isMidwayTrace(trace)) return { trace: null, key: null };
    const k = heroKeyOf(hero);
    return { trace, key: trace.heroes.some((h) => h.key === k) ? k : null };
  }

  async function degradedMatchOf(matchId) {
    const parse = await parseCoordinator.parseState(matchId);
    if (parse?.status !== 'failed' || parse.reason !== 'replay_gone') return null;
    const match = await matchOf(matchId);
    return canUseDegradedOpenDota(match) ? match : null;
  }

  async function seatOrDegradedOf(matchId, hero) {
    const { trace, key } = await seatOf(matchId, hero);
    if (trace) return { trace, degradedMatch: null, key, heroes: trace.heroes.map((h) => h.key), sourceMode: 'replay' };
    const degradedMatch = await degradedMatchOf(matchId);
    if (!degradedMatch) return { trace: null, degradedMatch: null, key: null, heroes: [], sourceMode: null };
    const roster = degradedHeroes(degradedMatch);
    const k = heroKeyOf(hero);
    const matched = roster.find((h) => h.hero === k)
      ?? (() => {
        const resolved = heroByKey(k);
        return resolved ? roster.find((h) => h.hero_id === resolved.id || h.hero === resolved.internalSlug) : null;
      })();
    return {
      trace: null,
      degradedMatch,
      key: matched ? matched.hero : null,
      heroes: roster.map((h) => h.hero),
      sourceMode: DEGRADED_SOURCE_MODE,
    };
  }

  const isCompatibleReview = (r, { lang = null, hero = null, matchId = null } = {}) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
    if (r.schema !== DEEP_REVIEW_SCHEMA) return false;
    if (typeof r.verdict !== 'string' || !r.verdict.trim()) return false;
    if (!Array.isArray(r.findings) || r.findings.length > MAX_FINDINGS) return false;
    if (Number.isInteger(r.prompt_version) && r.prompt_version >= 149) {
      if (Array.isArray(r.chapters)) return false;
      if (r.prompt_version < 154) {
        if (!Array.isArray(r.game_plan?.tempo_check) || r.game_plan.tempo_check.length < 2) return false;
      } else {
        const hasBody = r.findings.length > 0
          || (Array.isArray(r.story) && r.story.length > 0)
          || (Array.isArray(r.highlights) && r.highlights.length > 0)
          || (Array.isArray(r.game_plan?.tempo_check) && r.game_plan.tempo_check.length > 0)
          || (Boolean(typeof r.game_plan?.why === 'string' && r.game_plan.why.trim()) && Array.isArray(r.game_plan?.evidence) && r.game_plan.evidence.length > 0);
        if (!hasBody) return false;
      }
    }
    if (lang != null && r.lang != null && normalizeUiLang(r.lang) !== lang) return false;
    if (hero != null && r.hero != null && heroKeyOf(r.hero) !== hero) return false;
    if (matchId != null && r.match_id != null && String(r.match_id) !== String(matchId)) return false;
    return true;
  };
  const cleanReviewsMap = (map, check = {}) => Object.fromEntries(
    Object.entries(map ?? {})
      .filter(([l, r]) => isCompatibleReview(r, { ...check, lang: normalizeUiLang(l) }))
      .map(([l, r]) => [l, withoutHandles(r)]),
  );
  const extractBundleRecord = (bundle, L, check, version) => {
    if (!bundle?.reviews || typeof bundle.reviews !== 'object') return null;
    const reviews = cleanReviewsMap(bundle.reviews, check);
    if (!reviews[L]) return null;
    return { ...bundle, review: reviews[L], reviews, prompt_version: version };
  };
  const extractLegacyRecord = (legacy, L, check, version) => {
    if (!isCompatibleReview(legacy?.review, { ...check, lang: L })) return null;
    const review = withoutHandles(legacy.review);
    return { ...legacy, review, reviews: { [L]: review }, prompt_version: version };
  };
  const storedAtVersion = async (matchId, hero, lang, model = null, version = DEEP_REVIEW_PROMPT_VERSION) => {
    const L = normalizeUiLang(lang);
    const check = { hero, matchId };
    const isNative = (rec) => Boolean(rec && !rec.translated_from && (!rec.primary_lang || rec.primary_lang === L));
    const bundle = await read(`${keyOf(matchId, hero, model, version)}.review.json`);
    const fromBundle = extractBundleRecord(bundle, L, check, version);
    if (isNative(fromBundle)) return fromBundle;
    const legacy = await read(`${legacyKeyOf(matchId, hero, L, model, version)}.review.json`);
    const fromLegacy = extractLegacyRecord(legacy, L, check, version);
    if (isNative(fromLegacy)) return fromLegacy;
    return fromBundle ?? fromLegacy;
  };
  // Only a review of the current prompt version is a review (owner, 2026-11-28).
  const storedExact = (matchId, hero, lang, model = null) =>
    storedAtVersion(matchId, hero, lang, model, DEEP_REVIEW_PROMPT_VERSION);
  const storedDegradedAtVersion = async (matchId, hero, lang, model = null, version = DEEP_REVIEW_PROMPT_VERSION) => {
    const L = normalizeUiLang(lang);
    const check = { hero, matchId };
    const raw = await read(`${legacyKeyOf(matchId, hero, L, model, version)}.od.review.json`);
    const rec = extractBundleRecord(raw, L, check, version)
      ?? extractLegacyRecord(raw, L, check, version);
    if (!rec) return null;
    return { ...rec, source_mode: rec.source_mode ?? rec.review?.source_mode ?? DEGRADED_SOURCE_MODE };
  };
  const storedDegradedExact = (matchId, hero, lang, model = null) =>
    storedDegradedAtVersion(matchId, hero, lang, model, DEEP_REVIEW_PROMPT_VERSION);

  async function resolvePlayerTrends({ match, trace, hero, matchId, signal } = {}) {
    if (typeof deps.recent?.get !== 'function' || signal?.aborted) return null;
    const accountId = publicAccountIdForHero(match, trace, hero);
    if (accountId == null) return null;
    const recentData = await deps.recent.get(accountId);
    if (signal?.aborted) return null;
    const currentId = String(matchId ?? '').trim();
    const filtered = (Array.isArray(recentData?.matches) ? recentData.matches : [])
      .filter((m) => m != null && String(m?.match_id ?? '').trim() !== currentId);
    if (filtered.length < TRENDS_MIN_GAMES) return null;
    const trends = await playerTrends(filtered, { signal });
    return trends?.enough_sample === true ? trends : null;
  }

  /** Shared model circuit-breaker map across deep-review, chat, player-coach, team-audit, and patch-advisor paths (402/401/403). */
  /** @type {Map<string, { reason: string, at: number, until: number }>} */
  const modelDown = deps.modelDown instanceof Map ? deps.modelDown : new Map();

  const reviewRunner = createReviewRunner({
    balanceMonitor: deps.balanceMonitor,
    docs,
    dispatch,
    beatMs: deps.beatMs,
    now,
    log,
    runner,
    read,
    write,
    drop,
    matchOf,
    raceSignal,
    modelOf,
    engineOf,
    idOf,
    heroKeyOf,
    jobKeyOf,
    bundleKeyOf: keyOf,
    degradedJobKeyOf,
    seatOf,
    seatOrDegradedOf,
    hasTrace: typeof traces?.has === 'function' ? (id) => traces.has(id) : null,
    storedExact,
    storedDegradedExact,
    parseCoordinator,
    modelDown,
    fillPlayerNotes: deps.fillPlayerNotes === true,
    translateEnabled: deps.translateEnabled !== false,
    resolvePlayerTrends: typeof deps.recent?.get === 'function' ? resolvePlayerTrends : null,
    resolvePlayerHistory: typeof deps.resolvePlayerHistory === 'function' ? deps.resolvePlayerHistory : null,
    onReviewTraceReady: typeof deps.onReviewTraceReady === 'function' ? deps.onReviewTraceReady : null,
    resolveWebSearch,
  });

  const goldOf = (trace) => {
    const g = goldLead(trace, {});
    // The availability chart is indexed by whole minutes. Never collapse a
    // gap and move later balances to the wrong time.
    if (!g || !g.lead.every(Number.isFinite)) return {};
    return g.source === 'replay_gold_log' ? { radiant_gold_lead: g.lead } : { radiant_net_worth_lead: g.lead };
  };

  /** What exists for this match: the heroes a review can be made for, or how far the replay is. */
  async function availability(matchId) {
    const { hasCatalog, defaultModel, others, mainEngine, modelMeta } = currentCatalog();
    // A local client can classify a saved scoreboard here. Parse and review admission still read full detail.
    const mode = deps.getMatchForMode ? await deps.getMatchForMode(Number(matchId)).catch(() => null) : undefined;
    const detectedPve = await pveRefusalOf(matchId, mode);
    // Parsing may finish while the external scoreboard is still loading.
    const trace = await parseCoordinator.freshTraceOf(matchId);
    const pve = detectedPve ?? (isMidwayTrace(trace) ? {
      status: 'unsupported_mode',
      reason: 'pve_not_supported',
      match_type: 'pve',
      midway_match_id: String(matchId),
      midway_players: Array.isArray(trace.heroes)
        ? trace.heroes.map((h) => ({ slot: h.slot, hero: h.hero }))
        : [],
    } : null);
    const pveFields = pve ? {
      review_supported: false,
      unsupported_reason: pve.reason,
      match_type: pve.match_type,
      ...(pve.midway_match_id ? { midway_match_id: pve.midway_match_id } : {}),
      ...(pve.midway_players?.length ? { midway_players: pve.midway_players } : {}),
      ...(pve.subtype ? { match_type_subtype: pve.subtype } : {}),
      ...(pve.match_type_label ? { match_type_label: pve.match_type_label } : {}),
    } : {};
    const base = {
      model_configured: Boolean(mainEngine),
      can_parse: pve ? false : Boolean(pipeline),
      ...(canUploadDem && !pve ? { can_upload_dem: true } : {}),
      ...(hasCatalog && mainEngine ? { models: [defaultModel, ...others.keys()], default_model: defaultModel, ...(modelMeta ? { model_meta: modelMeta } : {}) } : {}),
      ...pveFields,
    };
    if (pve) {
      return { trace: Boolean(trace), degraded_available: false, ...base, heroes: [] };
    }
    if (trace) {
      const outdated = traceIsOutdated(trace);
      return {
        trace: true,
        degraded_available: false,
        ...(outdated ? { trace_outdated: true, parse: await parseCoordinator.parseState(matchId) } : {}),
        ...base,
        heroes: trace.heroes.map((h) => ({
          hero: h.key,
          team: h.team === 2 ? 'radiant' : 'dire',
          hero_id: HERO_BY_SLUG.get(h.key)?.id ?? null,
          en: HERO_BY_SLUG.get(h.key)?.nameEn ?? h.key,
          zh: HERO_BY_SLUG.get(h.key)?.nameZh ?? h.key,
          ru: HERO_BY_SLUG.get(h.key)?.nameEn ?? h.key,
          es: HERO_BY_SLUG.get(h.key)?.nameEn ?? h.key,
        })),
        ...goldOf(trace),
      };
    }
    const parse = await parseCoordinator.parseState(matchId);
    if (parse?.status === 'failed' && parse.reason === 'replay_gone') {
      const match = await matchOf(matchId);
      if (canUseDegradedOpenDota(match)) {
        return {
          trace: false,
          degraded_available: true,
          ...base,
          heroes: degradedHeroes(match).map(({ hero, team, hero_id, en, zh, ru }) => ({ hero, team, hero_id, en, zh, ru })),
          parse,
        };
      }
    }
    return { trace: false, degraded_available: false, ...base, heroes: [], parse };
  }

  /** Gzipped `dota2.ai/match-trace@1` bytes for a read-only caller (such as the DSH plugin's local cache), or null. */
  async function traceRaw(matchId) {
    const trace = await parseCoordinator.freshTraceOf(matchId);
    if (!trace) return null;
    if (typeof traces.raw === 'function') {
      const raw = await traces.raw(matchId);
      if (raw) return raw;
    }
    return gzipSync(JSON.stringify(trace));
  }

  const delivering = new Set();
  async function run(task) {
    const matchId = String(task?.matchId ?? '');
    if (!/^[1-9]\d{0,12}$/.test(matchId)) return { status: 'invalid' };
    if (task.kind !== 'parse' && (task.kind !== 'review' || typeof task.hero !== 'string')) return { status: 'invalid' };
    const lang = normalizeUiLang(task.lang);
    const model = task.kind === 'review' ? modelOf(task.model) : null;
    if (model === false) return { status: 'invalid' };
    // A review asked for by a newer prompt version than this instance writes: a deploy in progress, where the
    // new revision queues its work while this one still takes the traffic. It is not this instance's to write,
    // and a review this instance has stored under its own version does not make it done. Said busy, the queue
    // delivers it again and the revision that asked gets it. A task that names no version (or an older one) is
    // run as before: the reader gets the newest review this instance can write.
    if (task.kind === 'review' && Number.isInteger(task.version) && task.version > DEEP_REVIEW_PROMPT_VERSION) return { status: 'busy' };
    const claim = task.kind === 'parse' ? `parse|${matchId}` : `review|${matchId}|${heroKeyOf(task.hero)}|${lang}|${model ?? ''}`;
    if (delivering.has(claim)) return { status: 'busy' };
    delivering.add(claim);
    try {
      const allowMidwayParse = task.kind === 'parse' && task.allowMidway === true;
      const pve = await pveRefusalOf(matchId);
      if (pve && !(allowMidwayParse && pve.midway_match_id)) {
        if (task.kind === 'parse') await drop(`${matchId}.parse.json`);
        else await drop(`${jobKeyOf(matchId, heroKeyOf(task.hero), lang, model)}.job.json`);
        return pve;
      }
      if (task.kind === 'parse') return await parseCoordinator.runQueuedParse(matchId, { allowMidway: allowMidwayParse });
      return await reviewRunner.runQueuedReview(matchId, task.hero, lang, model, task.reparse, task.native === true);
    } finally { delivering.delete(claim); }
  }

  /**
   * Stateless in-memory deep review for Web BYOK (ADR-008):
   * runs `runDeepReview` directly with the caller's ephemeral DeepSeek client,
   * never touches GCS review cache, checkpoints, Cloud Tasks, or server `modelDown` state.
   */
  async function reviewByok({ matchId, hero, lang, complete, webSearch, signal = undefined, onEvent = undefined }) {
    if (typeof complete !== 'function') return { status: 'unavailable' };
    const pve = await pveRefusalOf(matchId);
    if (pve) return pve;
    const { trace, degradedMatch, key, heroes } = await seatOrDegradedOf(matchId, hero);
    if (!trace && !degradedMatch) return { status: 'no_trace' };
    if (!key) return { status: 'unknown_hero', heroes };
    const isDegraded = Boolean(!trace && degradedMatch);
    const L = normalizeUiLang(lang);
    const match = isDegraded ? degradedMatch : await matchOf(matchId);
    const out = await runDeepReview({
      complete,
      trace: isDegraded ? null : trace,
      degradedMatch: isDegraded ? degradedMatch : null,
      hero: key,
      lang: L,
      match,
      webSearch: webSearch ?? createWebSearch({ apiKey: null }),
      signal,
      onEvent,
      checkpoint: null,
      onCheckpoint: null,
    });
    if (out.status !== 'ok') {
      return {
        status: 'failed',
        reason: out.status,
        steps: out.steps ?? 0,
        repair_rounds: out.repair_rounds ?? 0,
      };
    }
    const buildSnapshotRecordResponse = (ref, snapEntry, langCode) => {
      const rawRec = snapEntry.record && typeof snapEntry.record === 'object' ? snapEntry.record : snapEntry;
      const rec = localizeBaselineRecord(rawRec, langCode);
      const kind = typeof snapEntry.kind === 'string' && snapEntry.kind
        ? snapEntry.kind
        : (ref.startsWith('od:') ? `od_${ref.split(':')[1]}` : ref.split(':')[0]);
      const places = kind === 'lane' ? placeNames(langCode) : null;
      const placed = kind === 'lane'
        ? lanePlaces(rec)
        : [];
      return {
        status: 'ok',
        ref,
        kind,
        record: rec,
        ...(Array.isArray(snapEntry.gaps) && snapEntry.gaps.length ? { gaps: snapEntry.gaps } : {}),
        names: {
          ...namesIn(rec, langCode),
          ...(places ? Object.fromEntries(placed.filter(Boolean).map((p) => [p, places[p] ?? p])) : {}),
        },
        baseline_snapshot: true,
      };
    };

    const byokSnapshot = out.baseline_snapshot
      ? {
          ...out.baseline_snapshot,
          cited_records: Object.fromEntries(
            Object.entries(out.baseline_snapshot.cited_records ?? {}).map(([ref, entry]) => {
              const built = buildSnapshotRecordResponse(ref, entry, L);
              return [ref, {
                kind: built.kind,
                record: built.record,
                ...(built.gaps ? { gaps: built.gaps } : {}),
                names: built.names,
              }];
            }),
          ),
        }
      : null;

    const byokReviewSig = signReviewContext({
      matchId,
      hero: key,
      sourceMode: isDegraded ? DEGRADED_SOURCE_MODE : 'replay',
      checkedReview: checkedPart(out.review),
      secret: deps.manifestSecret,
      now,
    });

    return {
      status: 'ready',
      byok: true,
      ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
      model: DEFAULT_AGENT_MODEL,
      prompt_version: DEEP_REVIEW_PROMPT_VERSION,
      review: out.review,
      ...(byokReviewSig ? { review_sig: byokReviewSig } : {}),
      baseline_snapshot_recorded: baselineSnapshotStatus(out) === 'recorded',
      ...(byokSnapshot ? { baseline_snapshot: byokSnapshot } : {}),
      verification: {
        repaired: Boolean(out.verification?.repaired),
        dropped: out.verification?.dropped ?? 0,
      },
      tool_calls: Array.isArray(out.tool_calls) ? out.tool_calls.length : 0,
      steps: out.steps ?? 0,
      repair_rounds: out.repair_rounds ?? 0,
      truncation_retries: out.truncation_retries ?? 0,
      usage: out.usage,
      usage_source: out.usage_source ?? null,
    };
  }

  /** One chat turn. `onEvent` gets the tool steps as they happen. */
  /**
   * @param {{
   *   matchId: number | string,
   *   hero: string,
   *   lang?: string,
   *   model?: string | null,
   *   question: string,
   *   history?: { q: string, a: string, clean?: boolean, turn_manifest?: string }[],
   *   signal?: AbortSignal,
   *   onEvent?: (e: any) => void,
   *   byokComplete?: Function | null,
   *   byokWebSearch?: Function | null,
   *   byokReview?: object | null,
   *   byokReviewSig?: string | null,
   * }} o
   */
  async function chat({ matchId, hero, lang, coach = null, model = null, question, history, playhead = null, signal = undefined, onEvent = undefined, byokComplete = null, byokWebSearch = undefined, byokReview = null, byokReviewSig = null }) {
    const pve = await pveRefusalOf(matchId);
    if (pve) return pve;
    const { trace, degradedMatch, key } = await seatOrDegradedOf(matchId, hero);
    if (!trace && !degradedMatch) return { status: 'no_trace' };
    if (!key) return { status: 'unknown_hero' };
    const isByok = typeof byokComplete === 'function';
    const m = isByok ? null : modelOf(model);
    const engine = isByok ? { complete: byokComplete } : (m === false ? null : engineOf(m));
    if (!engine) return { status: 'unavailable' };
    const modelKey = idOf(m) ?? '';
    if (!isByok) {
      const blocked = checkEngineAvailability({ modelKey, engine, modelDown, balanceMonitor: deps.balanceMonitor, now });
      if (blocked) return blocked;
    }
    const L = normalizeUiLang(lang);
    const isDegraded = Boolean(!trace && degradedMatch);
    // Share only this seat's checked, versioned match review. No questions,
    // profile memory or conversation history survive the caller's session.
    let review = await reviewRunner.readyReviewOf(matchId, key, L, m, { degraded: isDegraded });
    if (!review && byokReview && byokReviewSig) {
      const checkedByok = checkedPart(byokReview);
      if (checkedByok && verifyReviewContext(byokReviewSig, {
        matchId,
        hero: key,
        sourceMode: isDegraded ? DEGRADED_SOURCE_MODE : 'replay',
        checkedReview: checkedByok,
        secret: deps.manifestSecret,
        now,
      })) {
        review = byokReview;
      }
    }
    const webSearch = isByok ? (byokWebSearch ?? createWebSearch({ apiKey: null })) : (resolveWebSearch ? resolveWebSearch() : undefined);
    const resolvedMatch = isDegraded ? degradedMatch : await matchOf(matchId);
    let shown = false;
    const wrappedOnEvent = typeof onEvent === 'function'
      ? (e) => {
          if (e?.type === 'text_delta' && typeof e.delta === 'string' && e.delta) shown = true;
          else if (e?.type === 'text_reset') shown = false;
          onEvent(e);
        }
      : undefined;
    const invokeChat = () => runChat({
      complete: engine.complete,
      trace,
      degradedMatch: isDegraded ? degradedMatch : null,
      matchId,
      hero: key,
      lang: L,
      ...(coach ? { coach } : {}),
      match: resolvedMatch,
      review,
      question,
      playhead,
      history,
      ...(deps.manifestSecret ? { manifestSecret: deps.manifestSecret } : {}),
      signal,
      ...(wrappedOnEvent ? { onEvent: wrappedOnEvent } : {}),
      ...(webSearch !== undefined ? { webSearch } : {}),
    });
    const retries = maxFallbackRetries(engine);
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await invokeChat();
      } catch (error) {
        if (!isByok && attempt < retries && canRetryOnFallback(engine, error, { signal, shown })) {
          log(`chat fallback match=${matchId} hero=${key}: reason=${reviewFailure(error).reason}; retrying on fallback provider`);
          continue;
        }
        if (!isByok) {
          const why = reviewFailure(error);
          if (MODEL_DOWN_REASONS.has(why.reason) && !engine.usable?.()) {
            const failedAt = now();
            modelDown.set(modelKey, { reason: why.reason, at: failedAt, until: failedAt + MODEL_DOWN_MS });
          }
        }
        throw error;
      }
    }
  }

  /**
   * Party Phase Audit (#558): shared 3-phase team verdict cached per (matchId, side, lang, tone, model, version)
   * with in-memory single-flight deduplication so 5 friends viewing the same match share 1 LLM call.
   */
  const TEAM_AUDIT_MAX_MS = 180_000;
  /** @type {Map<string, { controller: AbortController, waiters: number, promise: Promise<any> }>} */
  const inFlightTeamAudits = new Map();
  /** @type {Map<string, Promise<void>>} */
  const teamAuditStartGates = new Map();

  const teamAuditKeyOf = (matchId, resolvedSide, lang, tone, model = null, sourceMode = 'replay') => {
    const id = idOf(model);
    const modelTag = id && id !== DEFAULT_AGENT_MODEL ? `.m-${id}` : '';
    const modeTag = sourceMode === DEGRADED_SOURCE_MODE ? '.od' : '';
    return `team-audit.${matchId}.${resolvedSide}.${lang}.${tone}${modelTag}${modeTag}.v${TEAM_AUDIT_PROMPT_VERSION}.json`;
  };

  const isCompatibleTeamAudit = (rec, { matchId, side, lang, tone }) => {
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return false;
    const a = rec.audit;
    if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
    if (a.schema !== TEAM_AUDIT_SCHEMA) return false;
    if (a.prompt_version !== TEAM_AUDIT_PROMPT_VERSION) return false;
    if (a.match_id != null && String(a.match_id) !== String(matchId)) return false;
    if (a.side !== side || normalizeUiLang(a.lang) !== lang || a.tone !== tone) return false;
    if (!Array.isArray(a.phases) || a.phases.length === 0) return false;
    return true;
  };

  const attachTeamAuditWaiter = async (entry, signal, coalesced = false, onEvent = null) => {
    entry.waiters += 1;
    let released = false;
    if (typeof onEvent === 'function') {
      if (Array.isArray(entry.steps)) {
        for (const stepEv of entry.steps) {
          try { onEvent(stepEv); } catch { /* ignore listener errors */ }
        }
      }
      entry.listeners?.add(onEvent);
    }
    const release = (abortIfEmpty) => {
      if (released) return;
      released = true;
      if (typeof onEvent === 'function') entry.listeners?.delete(onEvent);
      entry.waiters = Math.max(0, entry.waiters - 1);
      if (abortIfEmpty && entry.waiters === 0) {
        entry.controller.abort(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      }
    };
    const onAbort = () => release(true);
    if (signal) {
      if (signal.aborted) {
        release(true);
        return { status: 'aborted' };
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
      const out = await raceSignal(entry.promise, signal);
      if (coalesced && out?.status === 'ready') return { ...out, cached: true };
      return out;
    } catch {
      return { status: 'aborted' };
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
      release(false);
    }
  };

  /**
   * @param {string | number} matchId
   * @param {{ side?: 'radiant' | 'dire' | 'loser', lang?: string, tone?: 'spicy' | 'objective', model?: string | null }} [opts]
   */
  async function teamAuditStatus(matchId, { side = 'loser', lang = 'en', tone = 'spicy', model = null } = {}) {
    const trace = await parseCoordinator.freshTraceOf(matchId);
    const degradedMatch = trace ? null : await degradedMatchOf(matchId);
    if (!trace && !degradedMatch) return { status: 'no_trace' };
    const m = modelOf(model);
    if (m === false) return { status: 'unavailable', reason: 'model_not_offered' };
    const normTone = TEAM_AUDIT_TONES.includes(tone) ? tone : 'spicy';
    const L = normalizeUiLang(lang);
    const match = degradedMatch ?? await matchOf(matchId);
    const sourceMode = trace ? 'replay' : DEGRADED_SOURCE_MODE;
    const resolved = resolveAuditSide(trace, side, match);
    if ('error' in resolved) return { status: resolved.error };
    const cacheKey = teamAuditKeyOf(matchId, resolved.side, L, normTone, m, sourceMode);
    const stored = await read(cacheKey);
    if (isCompatibleTeamAudit(stored, { matchId, side: resolved.side, lang: L, tone: normTone })) {
      return { status: 'ready', cached: true, source_mode: sourceMode, ...stored };
    }
    if (inFlightTeamAudits.has(cacheKey)) {
      return { status: 'running', source_mode: sourceMode, side: resolved.side, won: resolved.won, tone: normTone, lang: L };
    }
    return { status: 'none', source_mode: sourceMode, side: resolved.side, won: resolved.won, tone: normTone, lang: L };
  }

  /**
   * @param {string | number} matchId
   * @param {{ side?: 'radiant' | 'dire' | 'loser', lang?: string, tone?: 'spicy' | 'objective', model?: string | null, refresh?: boolean, admit?: Function | null, signal?: AbortSignal | null, onEvent?: ((e: any) => void) | null, byokComplete?: Function | null }} [opts]
   */
  async function teamAuditStart(matchId, { side = 'loser', lang = 'en', tone = 'spicy', model = null, refresh = false, admit = null, signal = null, onEvent = null, byokComplete = null } = {}) {
    const match = await matchOf(matchId);
    const pve = await pveRefusalOf(matchId, match);
    if (pve) return pve;
    const trace = await parseCoordinator.freshTraceOf(matchId);
    const degradedMatch = trace ? null : await degradedMatchOf(matchId);
    if (!trace && !degradedMatch) return { status: 'no_trace' };
    const effectiveMatch = degradedMatch ?? match;
    const sourceMode = trace ? 'replay' : DEGRADED_SOURCE_MODE;
    const normTone = TEAM_AUDIT_TONES.includes(tone) ? tone : 'spicy';
    const L = normalizeUiLang(lang);
    const resolved = resolveAuditSide(trace, side, effectiveMatch);
    if ('error' in resolved) return { status: resolved.error };

    // Stateless BYOK execution: never reads or writes shared server cache or in-flight state (ADR-003).
    if (typeof byokComplete === 'function') {
      if (signal?.aborted) return { status: 'aborted' };
      const out = await runTeamAudit({
        complete: byokComplete,
        trace,
        side: resolved.side,
        lang: L,
        tone: normTone,
        match: effectiveMatch,
        signal,
        onEvent: (e) => { if (typeof onEvent === 'function') onEvent(e); },
      });
      if (out.status !== 'ok') {
        return { status: 'failed', reason: out.reason ?? out.status ?? 'failed', ...(out.usage ? { usage: out.usage } : {}) };
      }
      return {
        status: 'ready',
        cached: false,
        byok: true,
        source_mode: sourceMode,
        audit: out.audit,
        model: 'byok',
        usage: out.usage,
        usage_source: out.usage_source ?? out.usage?.source ?? null,
        verification: out.verification,
        prompt_version: TEAM_AUDIT_PROMPT_VERSION,
        created_at: now(),
      };
    }

    const m = modelOf(model);
    if (m === false) return { status: 'unavailable', reason: 'model_not_offered' };
    const cacheKey = teamAuditKeyOf(matchId, resolved.side, L, normTone, m, sourceMode);

    if (refresh !== true) {
      const stored = await read(cacheKey);
      if (isCompatibleTeamAudit(stored, { matchId, side: resolved.side, lang: L, tone: normTone })) {
        return { status: 'ready', cached: true, source_mode: sourceMode, ...stored };
      }
      const existing = inFlightTeamAudits.get(cacheKey);
      if (existing) return attachTeamAuditWaiter(existing, signal, true, onEvent);
    }

    // Serialize start/admit per cacheKey so concurrent teammates coalesce onto one in-flight run
    // without charging `admit()` twice, while a refused caller never blocks a different caller.
    while (teamAuditStartGates.has(cacheKey)) {
      try {
        await raceSignal(teamAuditStartGates.get(cacheKey), signal);
      } catch {
        return { status: 'aborted' };
      }
      if (refresh !== true) {
        const storedAfterGate = await read(cacheKey);
        if (isCompatibleTeamAudit(storedAfterGate, { matchId, side: resolved.side, lang: L, tone: normTone })) {
          return { status: 'ready', cached: true, source_mode: sourceMode, ...storedAfterGate };
        }
        const existingAfterGate = inFlightTeamAudits.get(cacheKey);
        if (existingAfterGate) return attachTeamAuditWaiter(existingAfterGate, signal, true, onEvent);
      }
    }

    let releaseGate;
    const gate = new Promise((r) => { releaseGate = r; });
    teamAuditStartGates.set(cacheKey, gate);
    let entry = null;
    try {
      const engine = engineOf(m);
      if (!engine) return { status: 'unavailable', reason: 'model_not_configured' };
      // An engine can be several providers asked in order (failover.js): the audit names the one that wrote it.
      let served = tracked(engine);
      const modelKey = idOf(m) ?? '';
      const blocked = checkEngineAvailability({ modelKey, engine, modelDown, balanceMonitor: deps.balanceMonitor, now });
      if (blocked) return blocked;

      if (signal?.aborted) return { status: 'aborted' };
      const refusal = admit ? await admit() : null;
      if (refusal) return { status: 'refused', refusal };
      if (signal?.aborted) return { status: 'aborted' };

      const runController = new AbortController();
      const maxMs = Math.min(engine.maxMs ?? TEAM_AUDIT_MAX_MS, SLOW_REVIEW_MAX_MS);
      const timeoutTimer = setTimeout(() => {
        runController.abort(new DOMException('The operation timed out.', 'TimeoutError'));
      }, maxMs);
      timeoutTimer.unref?.();

      const listeners = new Set();
      const steps = [];
      const fanoutEvent = (ev) => {
        if (ev?.type === 'tool_start') steps.push(ev);
        for (const fn of listeners) {
          try { fn(ev); } catch { /* ignore listener errors */ }
        }
      };

      entry = { controller: runController, waiters: 0, promise: null, listeners, steps };
      entry.promise = (async () => {
        try {
          const invokeAudit = () => runTeamAudit({
            complete: served.complete,
            trace,
            side: resolved.side,
            lang: L,
            tone: normTone,
            match: effectiveMatch,
            signal: runController.signal,
            onEvent: fanoutEvent,
          });
          let out;
          const retries = maxFallbackRetries(engine);
          for (let attempt = 0; ; attempt += 1) {
            try {
              out = await invokeAudit();
              break;
            } catch (err) {
              if (attempt >= retries || !canRetryOnFallback(engine, err, { signal: runController.signal })) throw err;
              log(`team-audit fallback match=${matchId} side=${resolved.side}: reason=${reviewFailure(err).reason}; retrying on fallback provider`);
              served = tracked(engine);
            }
          }
          if (out.status !== 'ok') {
            return { status: 'failed', reason: out.reason ?? out.status ?? 'failed', ...(out.usage ? { usage: out.usage } : {}) };
          }
          const record = {
            audit: out.audit,
            source_mode: sourceMode,
            model: served.name(),
            usage: out.usage,
            usage_source: out.usage_source ?? out.usage?.source ?? null,
            verification: out.verification,
            prompt_version: TEAM_AUDIT_PROMPT_VERSION,
            created_at: now(),
          };
          await write(cacheKey, record);
          return { status: 'ready', cached: false, ...record };
        } catch (error) {
          if (runController.signal.aborted && error?.name === 'AbortError') {
            return { status: 'aborted' };
          }
          const why = reviewFailure(error);
          const failedAt = now();
          if (MODEL_DOWN_REASONS.has(why.reason) && !engine.usable?.()) {
            modelDown.set(modelKey, { reason: why.reason, at: failedAt, until: failedAt + MODEL_DOWN_MS });
          }
          log(`team-audit error match=${matchId} side=${resolved.side} tone=${normTone}: reason=${why.reason}${why.status != null ? ` status=${why.status}` : ''}`);
          return { status: 'failed', reason: why.reason };
        } finally {
          clearTimeout(timeoutTimer);
          if (inFlightTeamAudits.get(cacheKey) === entry) inFlightTeamAudits.delete(cacheKey);
        }
      })();

      inFlightTeamAudits.set(cacheKey, entry);
    } finally {
      if (teamAuditStartGates.get(cacheKey) === gate) teamAuditStartGates.delete(cacheKey);
      releaseGate();
    }

    return attachTeamAuditWaiter(entry, signal, false, onEvent);
  }

  /**
   * The tool record behind a ref, recomputed from the trace (or OpenDota parsed match), with display names.
   * For rolling-baseline refs (`pro_items:*`, `matchup:*:*`, `lineup_timing`, `benchmark:*`, `draft:*`,
   * `lane:*`, `build:*`, `spikes:*`, `od:lane:*`, `od:spikes:*`), prefers the persisted `baseline_snapshot`
   * stored with the review bundle so archived claims always match the historical baseline numbers they cited.
   */
  async function evidence(matchId, hero, lang, ref, opts = {}) {
    const { trace, degradedMatch, key } = await seatOrDegradedOf(matchId, hero);
    if (!trace && !degradedMatch) return { status: 'no_trace' };
    if (!key) return { status: 'unknown_hero' };
    const L = normalizeUiLang(lang);
    if (isBaselineRef(ref) && opts?.snapshot !== 'live') {
      const model = opts?.model ? modelOf(opts.model) : null;
      const version = Number.isInteger(opts?.version) && opts.version >= 1 ? opts.version : DEEP_REVIEW_PROMPT_VERSION;
      if (model !== false) {
        const stored = trace
          ? await storedAtVersion(matchId, key, L, model, version)
          : await storedDegradedAtVersion(matchId, key, L, model, version);
        const snapEntry = stored?.baseline_snapshot?.cited_records?.[ref];
        if (snapEntry && typeof snapEntry === 'object') {
          const rawRec = snapEntry.record && typeof snapEntry.record === 'object' ? snapEntry.record : snapEntry;
          const rec = localizeBaselineRecord(rawRec, L);
          const kind = typeof snapEntry.kind === 'string' && snapEntry.kind
            ? snapEntry.kind
            : (ref.startsWith('od:') ? `od_${ref.split(':')[1]}` : ref.split(':')[0]);
          const places = kind === 'lane' ? placeNames(L) : null;
          const placed = kind === 'lane'
            ? lanePlaces(rec)
            : [];
          return {
            status: 'ok',
            ref,
            kind,
            record: rec,
            ...(Array.isArray(snapEntry.gaps) && snapEntry.gaps.length ? { gaps: snapEntry.gaps } : {}),
            names: {
              ...namesIn(rec, L),
              ...(places ? Object.fromEntries(placed.filter(Boolean).map((p) => [p, places[p] ?? p])) : {}),
            },
            baseline_snapshot: true,
          };
        }
      }
    }
    // The replay's item strip asks for live build evidence even when the
    // coach never cited it. Preserve patch gaps so it can omit guesses.
    const includeGaps = opts?.snapshot === 'live' && ref === `build:${key}`;
    const out = trace
      ? resolveRef(trace, ref, { hero: key, lang: L, match: await matchOf(matchId), includeGaps })
      : resolveDegradedRef(degradedMatch, ref, { hero: key, lang: L });
    return out ? { status: 'ok', ...out } : { status: 'unknown_ref' };
  }

  /** Where the ten heroes were around a game time (lib/agent/moment.js), with display names: what the page replays. */
  async function playback(matchId, hero, lang, segment = null) {
    const { trace, key } = await seatOf(matchId, hero);
    if (!trace || String(trace.match_id) !== String(matchId)) return { status: 'no_trace' };
    if (segment != null) return playbackFrames(trace, key, segment);
    const result=playbackOf(trace,key,lang);
    if(result.status==='ok' && hasStudy(matchId,key))result.study=true;
    return result;
  }

  async function cases(matchId,hero,lang,options) {
    const {trace,key}=await seatOf(matchId,hero);
    if (!trace || String(trace.match_id)!==String(matchId)) return {status:'no_trace'};
    if (!key) return {status:'unknown_hero'};
    if(options?.view==='opening')return readerOpening(trace,key,lang);
    return options?.view==='lane'?readerLanes(trace,key,lang):readerCases(trace,key,lang,options);
  }

  async function moment(matchId, hero, lang, t, to = null) {
    const { trace, key } = await seatOf(matchId, hero);
    if (!trace) return { status: 'no_trace' };
    if (!key) return { status: 'unknown_hero' };
    const out = momentFrames(trace, { hero: key, t, ...(to != null ? { to } : {}) });
    if (out.error) return { status: out.error };
    const icons = Object.fromEntries(out.heroes.map((h) => [h.hero, heroByKey(h.hero)?.internalSlug]).filter(([, slug]) => typeof slug === 'string' && slug));
    const casts = out.casts ? out.casts.map((c) => ({ ...c, ...(isUltimate(c.ability) ? { ultimate: true } : {}) })) : null;
    return { status: 'ok', names: namesIn([...out.heroes.map((h) => h.hero), ...(casts ?? []).map((c) => c.ability)], lang), icons, place_name: out.place ? placeNames(lang)[out.place] ?? null : null, ...out, casts };
  }

  /** One hero's contiguous movement path and 2D activity heatmap over a time window (lib/agent/track.js), zero model calls. */
  async function track(matchId, hero, lang, { from = null, to = null, viewer = null } = {}) {
    const { trace, key } = await seatOf(matchId, hero);
    if (!trace) return { status: 'no_trace' };
    if (!key) return { status: 'unknown_hero' };
    let viewerKey = null;
    if (viewer != null && viewer !== '') {
      const vk = heroKeyOf(viewer);
      if (!trace.heroes.some((h) => h.key === vk)) return { status: 'unknown_hero' };
      viewerKey = vk;
    }
    const out = heroTrackData(trace, {
      hero: key,
      ...(viewerKey ? { viewer: viewerKey } : {}),
      ...(from != null ? { from } : {}),
      ...(to != null ? { to } : {}),
    });
    if (out.error) return { status: out.error };
    const names = namesIn([...out.heroes.map((h) => h.hero), ...out.deaths.map((d) => d.killer).filter(Boolean)], lang);
    const icons = Object.fromEntries(out.heroes.map((h) => [h.hero, heroByKey(h.hero)?.internalSlug]).filter(([, slug]) => typeof slug === 'string' && slug));
    const places = placeNames(lang);
    const deaths = out.deaths.map((d) => ({ ...d, place_name: d.place ? places[d.place] ?? null : null }));
    return {
      status: 'ok',
      ...out,
      hero_name: names[out.hero] ?? out.hero,
      heroes: out.heroes.map((h) => ({ ...h, hero_name: names[h.hero] ?? h.hero })),
      deaths,
      names,
      icons,
    };
  }

  /**
   * Serialized best-effort persistence for live zero-PII review factual-error flags (`<key>.flagged.json`).
   * Coordinates with the durable feedback record (`deps.feedback.get`) both before and after writing an
   * active flag (store-load barrier) so cross-instance concurrent updates for the same `(finding, id)`
   * can never leave a stale `wrong:fact` flag active after a newer retraction.
   */
  const flagWriteChains = new Map();
  const readLatestFeedback = async (fbRecordKey, fallback) => {
    if (typeof deps.feedback?.get !== 'function') return fallback;
    try {
      const latest = await deps.feedback.get(fbRecordKey);
      return latest?.schema === fallback.schema ? latest : fallback;
    } catch {
      return fallback;
    }
  };
  const applyFlagRecord = async (flagKey, effectiveRecord, reportId) => {
    if (typeof docs.getWithMeta === 'function' && typeof docs.putIfMatch === 'function') {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const meta = await docs.getWithMeta(flagKey);
        const next = mergeReviewFlag(meta.exists ? meta.value : null, effectiveRecord, reportId);
        if (!next) return false;
        const res = await docs.putIfMatch(flagKey, next, meta.exists ? meta.generation : '0');
        if (res?.ok) return true;
      }
      log(`review flag CAS exhausted key=${flagKey}`);
      return false;
    }
    const existing = await read(flagKey);
    const next = mergeReviewFlag(existing, effectiveRecord, reportId);
    if (!next) return false;
    await write(flagKey, next);
    return true;
  };
  const updateReviewFlag = async (fbKeyPrefix, fbRecordKey, record, reportId) => {
    if (!docs || record.internal === true) return;
    const flagKey = reviewFlagKey(fbKeyPrefix);
    const prev = flagWriteChains.get(flagKey) ?? Promise.resolve();
    const task = prev.then(async () => {
      const initial = await readLatestFeedback(fbRecordKey, record);
      const wrote = await applyFlagRecord(flagKey, initial, reportId);
      // Store-load barrier across service instances: if we just wrote an active wrong:fact flag,
      // re-read the durable feedback object to catch a concurrent retraction on another instance
      // that observed no flag sidecar before our write landed, and reconcile immediately.
      if (wrote && initial.rating === 'wrong' && initial.reason === 'fact' && typeof deps.feedback?.get === 'function') {
        const after = await readLatestFeedback(fbRecordKey, initial);
        if (after && !(after.rating === 'wrong' && after.reason === 'fact')) {
          await applyFlagRecord(flagKey, after, reportId);
        }
      }
    });
    const tail = task.catch(() => {});
    flagWriteChains.set(flagKey, tail);
    try {
      await task;
    } catch {
      log(`review flag not saved key=${flagKey}`);
    } finally {
      if (flagWriteChains.get(flagKey) === tail) flagWriteChains.delete(flagKey);
    }
  };

  /** Read the live zero-PII factual-error flag sidecar for a stored review, or null if none. */
  async function reviewFlag(matchId, hero, lang, { model = null } = {}) {
    const m = modelOf(model);
    if (m === false) return null;
    const L = normalizeUiLang(lang);
    const key = heroKeyOf(hero);
    const { trace, degradedMatch } = await seatOrDegradedOf(matchId, key);
    const isDegraded = Boolean(!trace && degradedMatch);
    const fbKeyPrefix = isDegraded
      ? degradedJobKeyOf(matchId, key, L, m)
      : legacyKeyOf(matchId, key, L, m, DEEP_REVIEW_PROMPT_VERSION);
    const flag = await read(reviewFlagKey(fbKeyPrefix));
    return flag?.schema === REVIEW_FLAG_SCHEMA ? flag : null;
  }

  /** A reader's word on one finding of the review they are looking at (lib/agent/feedback.js). */
  async function feedback(matchId, hero, lang, o) {
    const { model = null, value, internal = false } = o;
    if (!deps.feedback) return { status: 'unavailable' };
    if (value.version !== DEEP_REVIEW_PROMPT_VERSION) return { status: 'stale' };
    const m = modelOf(model);
    if (m === false) return { status: 'unavailable', reason: 'model_not_offered' };
    const L = normalizeUiLang(lang);
    const key = heroKeyOf(hero);
    const { trace, degradedMatch } = await seatOrDegradedOf(matchId, key);
    const isDegraded = Boolean(!trace && degradedMatch);
    const fbKeyPrefix = isDegraded
      ? degradedJobKeyOf(matchId, key, L, m)
      : legacyKeyOf(matchId, key, L, m, DEEP_REVIEW_PROMPT_VERSION);
    const rev = await reviewRunner.readyReviewOf(matchId, key, L, m, { degraded: isDegraded });
    if (!rev) return { status: 'no_review' };
    const record = feedbackRecord({
      matchId,
      hero: key,
      lang: L,
      model: idOf(m),
      internal: Boolean(internal),
      promptVersion: DEEP_REVIEW_PROMPT_VERSION,
      review: rev,
      value,
      at: now(),
    });
    if (record.error) return { status: record.error };
    const fbRecordKey = feedbackKey(fbKeyPrefix, value);
    try { await deps.feedback.put(fbRecordKey, record); } catch { log(`feedback not saved match=${matchId} hero=${key}`); return { status: 'unavailable' }; }
    await updateReviewFlag(fbKeyPrefix, fbRecordKey, record, value.id);
    log(`feedback match=${matchId} hero=${key} p${DEEP_REVIEW_PROMPT_VERSION} finding=${value.finding + 1}/${record.finding.of} ${value.rating}${value.reason ? `:${value.reason}` : ''}${record.comment ? ' +comment' : ''}${record.internal ? ' internal' : ''}`);
    try { feedbackLog(record); } catch { /* logging must not break feedback response */ }
    return { status: 'ok' };
  }

  /**
   * Aggregate cross-match habits purely from ALREADY-CACHED replay traces for a player's recent matches.
   * Uses a bounded-concurrency worker pool (default 6) preserving chronological order and best-effort
   * cached match metadata lookup without ever triggering a replay download or parse job.
   */
  // Keep concurrency low (2) so 512Mi Cloud Run instances never hold >2 full 1 Hz traces (~35 MB)
  // concurrently during player-trends or player-dossier scans.
  const PLAYER_TRENDS_CONCURRENCY = 3;
  const PLAYER_TRENDS_MATCH_TIMEOUT_MS = 800;
  const PLAYER_DETAIL_FALLBACK_BUDGET_MS = 2500;

  // Strictly non-PII in-memory LRU cache of per-(match_id, hero) deterministic replay diagnostic cards
  // (~3 KB each, max 200 entries, 10m TTL, zero account_id/user PII, never persisted to disk/GCS: ADR-003).
  // Eliminates redundant GCS reads when `GET /dossier` is immediately followed by `POST /coach`.
  const REPLAY_DIAG_CACHE_MAX = 200;
  const REPLAY_DIAG_CACHE_TTL_MS = 10 * 60_000;
  const REPLAY_DIAG_CACHE_PARTIAL_TTL_MS = 90_000;
  /** @type {Map<string, { card: any, hero: string, match: any, expiresAt: number }>} */
  const replayDiagCardCache = new Map();
  /** @type {Map<string, { sample: any, expiresAt: number }>} */
  const playerTrendSampleCache = new Map();

  const loadTraceEphemeral = (id) => (
    typeof traces?.getNoCache === 'function' ? traces.getNoCache(id) : traces.get(id)
  );

  function getCachedLru(map, key) {
    const hit = map.get(key);
    if (!hit) return null;
    if (hit.expiresAt <= now()) {
      map.delete(key);
      return null;
    }
    map.delete(key);
    map.set(key, hit);
    return hit;
  }

  function setCachedLru(map, key, entry, ttlMs = REPLAY_DIAG_CACHE_TTL_MS) {
    if (map.has(key)) map.delete(key);
    else if (map.size >= REPLAY_DIAG_CACHE_MAX) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.set(key, { ...entry, expiresAt: now() + ttlMs });
  }

  const getCachedDiagCard = (key) => getCachedLru(replayDiagCardCache, key);
  const setCachedDiagCard = (key, entry, ttlMs) => setCachedLru(replayDiagCardCache, key, entry, ttlMs);
  const getCachedTrendSample = (key) => getCachedLru(playerTrendSampleCache, key);
  const setCachedTrendSample = (key, entry, ttlMs) => setCachedLru(playerTrendSampleCache, key, entry, ttlMs);

  function slimMatchForMeta(match) {
    if (!match || typeof match !== 'object') return null;
    const players = Array.isArray(match.players)
      ? match.players.map((p) => ({
          hero_id: p?.hero_id ?? null,
          player_slot: p?.player_slot ?? null,
          ...(typeof p?.isRadiant === 'boolean' ? { isRadiant: p.isRadiant } : {}),
          ...(p?.rank_tier != null ? { rank_tier: p.rank_tier } : {}),
          lane_role: p?.lane_role ?? null,
          is_roaming: p?.is_roaming ?? null,
          ...(p?.kills != null ? { kills: p.kills } : {}),
          ...(p?.deaths != null ? { deaths: p.deaths } : {}),
          ...(p?.assists != null ? { assists: p.assists } : {}),
          ...(p?.net_worth != null ? { net_worth: p.net_worth } : {}),
          gold_per_min: p?.gold_per_min ?? null,
          ...(p?.xp_per_min != null ? { xp_per_min: p.xp_per_min } : {}),
          last_hits: p?.last_hits ?? null,
          ...(p?.denies != null ? { denies: p.denies } : {}),
          ...(p?.hero_damage != null ? { hero_damage: p.hero_damage } : {}),
          ...(p?.tower_damage != null ? { tower_damage: p.tower_damage } : {}),
          ...(p?.ancient_kills != null ? { ancient_kills: p.ancient_kills } : {}),
          ...(p?.neutral_kills != null ? { neutral_kills: p.neutral_kills } : {}),
          ...(p?.lane_efficiency_pct != null ? { lane_efficiency_pct: p.lane_efficiency_pct } : {}),
          ...(p?.lane_efficiency != null ? { lane_efficiency: p.lane_efficiency } : {}),
          ...(Array.isArray(p?.gold_t) ? { gold_t: p.gold_t } : {}),
          ...(Array.isArray(p?.lh_t) ? { lh_t: p.lh_t } : {}),
          ...(Array.isArray(p?.xp_t) ? { xp_t: p.xp_t } : {}),
          ...(Array.isArray(p?.dn_t) ? { dn_t: p.dn_t } : {}),
        }))
      : undefined;
    return {
      match_id: match.match_id ?? null,
      start_time: match.start_time ?? null,
      duration: match.duration ?? null,
      patch: match.patch ?? null,
      game_mode: match.game_mode ?? null,
      lobby_type: match.lobby_type ?? null,
      mode: match.mode ?? null,
      ranked: match.ranked ?? null,
      radiant_win: match.radiant_win ?? null,
      ...(match.radiant_score != null ? { radiant_score: match.radiant_score } : {}),
      ...(match.dire_score != null ? { dire_score: match.dire_score } : {}),
      average_rank: match.average_rank ?? null,
      ...(Array.isArray(match.radiant_gold_adv) ? { radiant_gold_adv: match.radiant_gold_adv } : {}),
      ...(players ? { players } : {}),
    };
  }

  /**
   * Stream-extract compact (~3 KB) per-game replay diagnostic cards at concurrency 2 and immediately
   * drop every full 1 Hz trace reference so peak heap stays well below 512Mi container limits.
   */
  async function loadPlayerReplayDiagnosticCards(recentMatches, {
    maxGames = MAX_DIAGNOSTIC_REPLAYS,
    scanLimit = 30,
    concurrency = PLAYER_TRENDS_CONCURRENCY,
    matchTimeoutMs = PLAYER_TRENDS_MATCH_TIMEOUT_MS,
    wonByMatchId = new Map(),
    signal = null,
  } = {}) {
    const candidates = (Array.isArray(recentMatches) ? recentMatches : []).slice(0, scanLimit);
    if (signal?.aborted) return null;
    const eligible = [];
    const seenIds = new Set();
    for (const m of candidates) {
      const id = String(m?.match_id ?? '');
      if (!/^[1-9]\d{0,12}$/.test(id) || seenIds.has(id)) continue;
      seenIds.add(id);
      const matchMeta = {
        match_id: Number(id),
        start_time: m?.start_time ?? null,
        game_mode: Number.isInteger(m?.game_mode) ? m.game_mode : null,
        lobby_type: Number.isInteger(m?.lobby_type) ? m.lobby_type : null,
        mode: m?.mode ?? null,
        ranked: typeof m?.ranked === 'boolean' ? m.ranked : null,
      };
      if (classifyTrendMatchMode(matchMeta).excluded) continue;
      eligible.push({ m, id, matchMeta });
    }

    const total = eligible.length;
    const results = new Array(total).fill(undefined);
    let nextIdx = 0;
    const poolSize = Math.max(1, Math.min(Number.isFinite(concurrency) ? Math.floor(concurrency) : PLAYER_TRENDS_CONCURRENCY, total || 1));

    const prefixHitsReady = () => {
      let hits = 0;
      for (let i = 0; i < total; i += 1) {
        if (results[i] === undefined) return false;
        if (results[i] !== null) {
          hits += 1;
          if (hits >= maxGames) return true;
        }
      }
      return true;
    };

    const loadMatchBestEffort = async (id, timeoutMs = matchTimeoutMs) => {
      if (!deps.getMatchDetail || signal?.aborted) return null;
      const signals = [AbortSignal.timeout(timeoutMs)];
      if (signal) signals.push(signal);
      const bounded = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
      try {
        return await raceSignal(matchOf(id, { signal: bounded }), bounded);
      } catch {
        return null;
      }
    };

    const worker = async () => {
      while (nextIdx < total) {
        if (signal?.aborted || prefixHitsReady()) return;
        const idx = nextIdx;
        nextIdx += 1;
        const { m, id, matchMeta } = eligible[idx];
        const mid = Number(id);
        const heroId = Number(m?.hero?.id ?? m?.hero_id);
        const byId = Number.isInteger(heroId) ? getStaticHero(heroId) : null;
        const expectedHero = byId?.internalSlug ?? (typeof m?.hero === 'string' ? heroKeyOf(m.hero) : null);
        const won = typeof m?.won === 'boolean' ? m.won : (wonByMatchId.has(mid) ? wonByMatchId.get(mid) : null);

        if (expectedHero) {
          const cached = getCachedDiagCard(`${mid}:${expectedHero}`);
          if (cached) {
            results[idx] = {
              match_id: mid,
              hero: cached.hero,
              match: cached.match,
              card: won === cached.card.won ? cached.card : { ...cached.card, won },
            };
            continue;
          }
        }

        let trace = null;
        try {
          trace = signal ? await raceSignal(loadTraceEphemeral(id), signal) : await loadTraceEphemeral(id);
        } catch {
          trace = null;
        }
        if (signal?.aborted) return;
        if (!trace || !Array.isArray(trace.heroes)) {
          results[idx] = null;
          continue;
        }
        let seat = byId ? trace.heroes.find((h) => h.key === byId.internalSlug || HERO_BY_SLUG.get(h.key)?.id === heroId) : null;
        if (!seat && typeof m?.hero === 'string') {
          const k = heroKeyOf(m.hero);
          seat = trace.heroes.find((h) => h.key === k) ?? null;
        }
        if (!seat && Number.isInteger(m?.slot)) {
          const slotIdx = m.slot >= 128 ? m.slot - 128 + 5 : m.slot;
          seat = trace.heroes.find((h) => h.player_index === slotIdx) ?? null;
        }
        if (!seat) {
          results[idx] = null;
          continue;
        }
        const rawDetail = await loadMatchBestEffort(id);
        if (signal?.aborted) return;
        const detail = rawDetail && typeof rawDetail === 'object'
          && (rawDetail.match_id == null || String(rawDetail.match_id) === id)
          ? rawDetail
          : null;
        const mergedMatch = detail
          ? {
              ...matchMeta,
              ...detail,
              match_id: mid,
              start_time: Number.isFinite(matchMeta.start_time) && matchMeta.start_time > 0
                ? matchMeta.start_time
                : (detail.start_time ?? null),
              game_mode: Number.isInteger(detail.game_mode) ? detail.game_mode : matchMeta.game_mode,
              lobby_type: Number.isInteger(detail.lobby_type) ? detail.lobby_type : matchMeta.lobby_type,
              mode: detail.mode ?? matchMeta.mode,
              ranked: typeof detail.ranked === 'boolean' ? detail.ranked : matchMeta.ranked,
            }
          : matchMeta;
        if (detail && classifyTrendMatchMode(mergedMatch).excluded) {
          results[idx] = null;
          continue;
        }
        const card = extractReplayGameDiagnostics(
          { match_id: mid, hero: seat.key, trace, match: mergedMatch, won },
          { won },
        );
        // Immediately release `trace` reference for GC after extracting the ~3 KB diagnostic card.
        trace = null;
        if (!card) {
          results[idx] = null;
          continue;
        }
        const slimMeta = slimMatchForMeta(mergedMatch);
        const hasFullDetail = detail != null || card.role_group != null || typeof deps.getMatchDetail !== 'function';
        setCachedDiagCard(
          `${mid}:${seat.key}`,
          { card, hero: seat.key, match: slimMeta },
          hasFullDetail ? REPLAY_DIAG_CACHE_TTL_MS : REPLAY_DIAG_CACHE_PARTIAL_TTL_MS,
        );
        results[idx] = { match_id: mid, hero: seat.key, match: slimMeta, card };
      }
    };

    await Promise.all(Array.from({ length: poolSize }, () => worker()));
    if (signal?.aborted) return null;
    return results.filter((r) => r != null).slice(0, maxGames);
  }

  /**
   * Stream-extract compact (~1.5 KB) per-game player trend samples without pinning full 1 Hz traces
   * in memory or evicting active single-match traces from the trace store LRU.
   */
  async function loadPlayerTrendSamples(recentMatches, {
    maxGames = TRENDS_MAX_GAMES,
    scanLimit = 20,
    concurrency = PLAYER_TRENDS_CONCURRENCY,
    matchTimeoutMs = PLAYER_TRENDS_MATCH_TIMEOUT_MS,
    signal = null,
  } = {}) {
    const candidates = (Array.isArray(recentMatches) ? recentMatches : []).slice(0, scanLimit);
    if (signal?.aborted) return null;
    const eligible = [];
    const preExcluded = { turbo: 0, non_standard_mode: 0 };
    const seenIds = new Set();
    for (const m of candidates) {
      const id = String(m?.match_id ?? '');
      if (!/^[1-9]\d{0,12}$/.test(id)) continue;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      const matchMeta = {
        match_id: Number(id),
        start_time: m?.start_time ?? null,
        game_mode: Number.isInteger(m?.game_mode) ? m.game_mode : null,
        lobby_type: Number.isInteger(m?.lobby_type) ? m.lobby_type : null,
        mode: m?.mode ?? null,
        ranked: typeof m?.ranked === 'boolean' ? m.ranked : null,
      };
      const modeCheck = classifyTrendMatchMode(matchMeta);
      if (modeCheck.excluded) {
        if (modeCheck.reason === 'turbo') preExcluded.turbo += 1;
        else preExcluded.non_standard_mode += 1;
        continue;
      }
      eligible.push({ m, id, matchMeta });
    }

    const total = eligible.length;
    const results = new Array(total).fill(undefined);
    let nextIdx = 0;
    const poolSize = Math.max(1, Math.min(Number.isFinite(concurrency) ? Math.floor(concurrency) : PLAYER_TRENDS_CONCURRENCY, total || 1));

    const prefixHitsReady = () => {
      let hits = 0;
      for (let i = 0; i < total; i += 1) {
        if (results[i] === undefined) return false;
        if (results[i] !== null) {
          hits += 1;
          if (hits >= maxGames) return true;
        }
      }
      return true;
    };

    const loadMatchBestEffort = async (id, timeoutMs = matchTimeoutMs) => {
      if (!deps.getMatchDetail || signal?.aborted) return null;
      const signals = [AbortSignal.timeout(timeoutMs)];
      if (signal) signals.push(signal);
      const bounded = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
      try {
        return await raceSignal(matchOf(id, { signal: bounded }), bounded);
      } catch {
        return null;
      }
    };

    const worker = async () => {
      while (nextIdx < total) {
        if (signal?.aborted || prefixHitsReady()) return;
        const idx = nextIdx;
        nextIdx += 1;
        const { m, id, matchMeta } = eligible[idx];
        const mid = Number(id);
        const heroId = Number(m?.hero?.id ?? m?.hero_id);
        const byId = Number.isInteger(heroId) ? getStaticHero(heroId) : null;
        const expectedHero = byId?.internalSlug ?? (typeof m?.hero === 'string' ? heroKeyOf(m.hero) : null);

        if (expectedHero) {
          const cached = getCachedTrendSample(`${mid}:${expectedHero}`);
          if (cached?.sample) {
            results[idx] = cached.sample;
            continue;
          }
        }

        let trace = null;
        try {
          trace = signal ? await raceSignal(loadTraceEphemeral(id), signal) : await loadTraceEphemeral(id);
        } catch {
          trace = null;
        }
        if (signal?.aborted) return;
        if (!trace || !Array.isArray(trace.heroes)) {
          results[idx] = null;
          continue;
        }
        let seat = byId ? trace.heroes.find((h) => h.key === byId.internalSlug || HERO_BY_SLUG.get(h.key)?.id === heroId) : null;
        if (!seat && typeof m?.hero === 'string') {
          const k = heroKeyOf(m.hero);
          seat = trace.heroes.find((h) => h.key === k) ?? null;
        }
        if (!seat && Number.isInteger(m?.slot)) {
          const slotIdx = m.slot >= 128 ? m.slot - 128 + 5 : m.slot;
          seat = trace.heroes.find((h) => h.player_index === slotIdx) ?? null;
        }
        if (!seat) {
          trace = null;
          results[idx] = null;
          continue;
        }
        const rawDetail = await loadMatchBestEffort(id);
        if (signal?.aborted) return;
        const detail = rawDetail && typeof rawDetail === 'object'
          && (rawDetail.match_id == null || String(rawDetail.match_id) === id)
          ? rawDetail
          : null;
        const mergedMatch = detail
          ? {
              ...matchMeta,
              ...detail,
              match_id: mid,
              start_time: Number.isFinite(matchMeta.start_time) && matchMeta.start_time > 0
                ? matchMeta.start_time
                : (detail.start_time ?? null),
              game_mode: Number.isInteger(detail.game_mode) ? detail.game_mode : matchMeta.game_mode,
              lobby_type: Number.isInteger(detail.lobby_type) ? detail.lobby_type : matchMeta.lobby_type,
              mode: detail.mode ?? matchMeta.mode,
              ranked: typeof detail.ranked === 'boolean' ? detail.ranked : matchMeta.ranked,
            }
          : matchMeta;
        const extracted = extractPlayerTrendSample({
          match_id: mid,
          start_time: Number.isFinite(mergedMatch.start_time) ? mergedMatch.start_time : null,
          hero: seat.key,
          trace,
          match: mergedMatch,
        });
        // Immediately drop full 1 Hz trace reference for GC after extracting the ~1.5 KB sample.
        trace = null;
        if (!extracted.ok) {
          if (extracted.excluded === 'turbo') preExcluded.turbo += 1;
          else if (extracted.excluded === 'non_standard_mode') preExcluded.non_standard_mode += 1;
          results[idx] = null;
          continue;
        }
        const hasFullDetail = detail != null || extracted.sample.roleKind != null || typeof deps.getMatchDetail !== 'function';
        setCachedTrendSample(
          `${mid}:${seat.key}`,
          { sample: extracted.sample },
          hasFullDetail ? REPLAY_DIAG_CACHE_TTL_MS : REPLAY_DIAG_CACHE_PARTIAL_TTL_MS,
        );
        results[idx] = extracted.sample;
      }
    };

    await Promise.all(Array.from({ length: poolSize }, () => worker()));
    if (signal?.aborted) return null;
    const samples = results.filter((r) => r != null).slice(0, maxGames);
    return { samples, preExcluded };
  }

  async function playerTrends(recentMatches, opts = {}) {
    const loaded = await loadPlayerTrendSamples(recentMatches, opts);
    if (!loaded) return null;
    return summarizePlayerTrends([], {
      prebuiltSamples: loaded.samples,
      excluded: loaded.preExcluded,
      gamesConsidered: loaded.samples.length,
    });
  }

  /**
   * Load the stateless Player Dossier v2 (`dota2.ai/player-dossier@2`) together with in-memory
   * cached 1 Hz replay diagnostic cards and an on-demand `loadTrace` loader (plus optional bounded
   * OpenDota `match_detail` fallback when < 3 cached replays exist during `POST /coach`).
   * Reading the dossier never fetches a replay. Explicit inspection can
   * request one later through the caller's normal parse admission path.
   *
   * @param {any} recentData
   * @param {{ accountId?: number | string | null, scope?: string, hero?: number | string | null, localHistory?: any, enrichDetailFallback?: boolean, prepareForInspection?: Function, onPrepare?: Function, signal?: AbortSignal | null }} [opts]
   */
  async function playerDossierBundle(recentData, {
    accountId = null,
    scope = 'standard',
    hero = null,
    localHistory = null,
    enrichDetailFallback = false,
    prepareForInspection = null,
    onPrepare = null,
    signal = null,
  } = {}) {
    const rawMatches = Array.isArray(recentData)
      ? recentData
      : Array.isArray(recentData?.matches)
        ? recentData.matches
        : [];
    const source = !Array.isArray(recentData) && recentData?.source === 'steam_web_api' ? 'steam_web_api' : 'opendota';
    const preliminary = buildPlayerDossier(rawMatches, { accountId, scope, hero, source, localHistory });
    if (signal?.aborted) return null;
    const scopedIds = new Set(preliminary.matches.map((m) => m.match_id));
    const scopedRaw = rawMatches.filter((m) => scopedIds.has(m?.match_id));
    const wonByMatchId = new Map(preliminary.matches.map((m) => [m.match_id, m.won]));

    const loadedCards = scopedRaw.length > 0
      ? await loadPlayerReplayDiagnosticCards(scopedRaw, { scanLimit: 30, wonByMatchId, signal })
      : [];
    if (signal?.aborted || loadedCards == null) return null;

    const replayIdSet = new Set(loadedCards.map((c) => c.match_id));
    /** @type {Map<number, { match_id: number, hero: string, match: any }>} */
    const replayMetaById = new Map(loadedCards.map((c) => [c.match_id, { match_id: c.match_id, hero: c.hero, match: c.match }]));

    // When a player has < 3 cached 1 Hz replays during active coaching (`POST /coach`), best-effort
    // fetch up to 4 priority match details (3 losses + 1 win) under a strict 2.5s budget so the
    // coach sees drafts, final items, and OpenDota-parsed timelines without hanging.
    let detailEntries = [];
    if (enrichDetailFallback && loadedCards.length < 3 && deps.getMatchDetail && preliminary.matches.length > 0) {
      const uncached = preliminary.matches.filter((m) => !replayIdSet.has(m.match_id));
      const losses = uncached.filter((m) => m.won === false).slice(0, 3);
      const wins = uncached.filter((m) => m.won === true).slice(0, 1);
      const picks = [...losses, ...wins];
      if (picks.length < MAX_DETAIL_ONLY_MATCHES) {
        const pickedIds = new Set(picks.map((p) => p.match_id));
        for (const m of uncached) {
          if (picks.length >= MAX_DETAIL_ONLY_MATCHES) break;
          if (!pickedIds.has(m.match_id)) {
            picks.push(m);
            pickedIds.add(m.match_id);
          }
        }
      }
      if (picks.length > 0) {
        const budgetSignals = [AbortSignal.timeout(PLAYER_DETAIL_FALLBACK_BUDGET_MS)];
        if (signal) budgetSignals.push(signal);
        const bounded = budgetSignals.length > 1 ? AbortSignal.any(budgetSignals) : budgetSignals[0];
        const fetched = await Promise.all(
          picks.map(async (m) => {
            try {
              const detail = await raceSignal(matchOf(String(m.match_id), { signal: bounded }), bounded);
              if (detail && typeof detail === 'object' && (detail.match_id == null || Number(detail.match_id) === m.match_id)) {
                return { match: { ...detail, match_id: m.match_id }, hero: m.hero, slot: m.slot, won: m.won };
              }
            } catch { /* best-effort bounded fallback */ }
            return null;
          }),
        );
        detailEntries = fetched.filter(Boolean);
      }
    }
    if (signal?.aborted) return null;

    const replayDiagnostics = buildReplayDiagnostics([], {
      prebuiltReplayCards: loadedCards.map((c) => c.card),
      detailOnlyEntries: detailEntries,
      wonByMatchId,
    });
    const dossier = buildPlayerDossier(rawMatches, {
      accountId,
      scope,
      hero,
      source,
      replayDiagnostics,
      localHistory,
      cachedTraceIds: replayIdSet.size ? replayIdSet : null,
    });

    // On-demand single-trace loader: loads ONE trace when `inspect_match_replay` or `mechanics_lookup`
    // requests it and immediately releases it after tool execution (never pinning 10 traces in RAM).
    const loadTrace = playerReplayAccess({
      matches:dossier.matches, metadata:replayMetaById, details:detailEntries, signal,
      prepare:prepareForInspection, wait:parseCoordinator.waitForParse, progress:onPrepare,
      read:id=>signal ? raceSignal(loadTraceEphemeral(id),signal) : loadTraceEphemeral(id),
    });

    return { dossier, replayEntries: [], detailEntries, replayMetaById, loadTrace };
  }

  /**
   * Build a pure, stateless cross-match Player Dossier (`dota2.ai/player-dossier@2`) over up to 30
   * recent public matches (strictly Standard PvP), enriched with any already-cached replay traces
   * (zero downloads, zero OpenDota detail bursts, zero LLM, zero server PII storage).
   */
  async function playerDossier(recentData, opts = {}) {
    const bundle = await playerDossierBundle(recentData, { ...opts, enrichDetailFallback: false });
    return bundle?.dossier ?? null;
  }

  /**
   * Stateless Player-Level Cross-Match AI Coach v2 (`dota2.ai/player-review@2`, ADR-003 zero server PII storage).
   * Runs on the site's default failover engine (Gemini-first -> DeepSeek) or a caller-provided BYOK client.
   */
  async function playerCoach({
    recentData,
    dossier: prebuiltDossier = null,
    replayEntries: prebuiltReplays = null,
    detailEntries: prebuiltDetails = null,
    replayMetaById: prebuiltReplayMeta = null,
    loadTrace: prebuiltLoadTrace = null,
    accountId = null,
    scope = 'standard',
    hero = null,
    mode = 'diagnosis',
    lang = 'en',
    coach = null,
    question = '',
    history = [],
    diagnosis = null,
    model = null,
    localHistory = null,
    byokComplete = null,
    onStep = undefined,
    signal = undefined,
  }) {
    const isByok = typeof byokComplete === 'function';
    const m = isByok ? null : modelOf(model);
    if (!isByok && m === false) return { status: 'invalid_model' };
    const engine = isByok ? { complete: byokComplete, name: DEFAULT_AGENT_MODEL } : engineOf(m);
    if (!engine) return { status: 'unavailable', reason: 'model_not_configured' };
    const modelKey = idOf(m) ?? '';
    if (!isByok) {
      const blocked = checkEngineAvailability({ modelKey, engine, modelDown, balanceMonitor: deps.balanceMonitor, now });
      if (blocked) return blocked;
    }

    let dossier = prebuiltDossier;
    let replayEntries = Array.isArray(prebuiltReplays) ? prebuiltReplays : [];
    let detailEntries = Array.isArray(prebuiltDetails) ? prebuiltDetails : [];
    let replayMetaById = prebuiltReplayMeta instanceof Map ? prebuiltReplayMeta : null;
    let loadTrace = typeof prebuiltLoadTrace === 'function' ? prebuiltLoadTrace : null;
    if (!dossier) {
      const bundle = await playerDossierBundle(recentData, {
        accountId,
        scope,
        hero,
        localHistory,
        enrichDetailFallback: true,
        signal,
      });
      if (signal?.aborted || !bundle?.dossier) return { status: 'aborted' };
      dossier = bundle.dossier;
      replayEntries = bundle.replayEntries;
      detailEntries = bundle.detailEntries;
      replayMetaById = bundle.replayMetaById ?? null;
      loadTrace = bundle.loadTrace ?? null;
    }
    if (signal?.aborted || !dossier) return { status: 'aborted' };
    if (!dossier.matches.length) {
      return { status: 'no_standard_matches', reason: 'no_standard_pvp_matches', dossier };
    }

    let served = isByok ? { complete: byokComplete, name: () => DEFAULT_AGENT_MODEL } : tracked(engine);
    const invokeCoach = () => runPlayerCoach({
      complete: served.complete,
      dossier,
      replayEntries,
      detailEntries,
      replayMetaById,
      loadTrace,
      mode,
      lang,
      ...(coach ? { coach } : {}),
      question,
      history,
      diagnosis,
      ...(deps.manifestSecret ? { manifestSecret: deps.manifestSecret } : {}),
      onStep,
      signal,
    });
    try {
      let out;
      const retries = maxFallbackRetries(engine);
      for (let attempt = 0; ; attempt += 1) {
        try {
          out = await invokeCoach();
          break;
        } catch (err) {
          if (isByok || attempt >= retries || !canRetryOnFallback(engine, err, { signal })) throw err;
          log(`player-coach fallback mode=${mode} scope=${scope}: reason=${reviewFailure(err).reason}; retrying on fallback provider`);
          served = tracked(engine);
        }
      }
      return {
        ...out,
        model: served.name(),
        dossier,
      };
    } catch (error) {
      if (signal?.aborted && error?.name === 'AbortError') return { status: 'aborted' };
      const why = reviewFailure(error);
      const failedAt = now();
      if (!isByok && MODEL_DOWN_REASONS.has(why.reason) && !engine.usable?.()) {
        modelDown.set(modelKey, { reason: why.reason, at: failedAt, until: failedAt + MODEL_DOWN_MS });
      }
      // `byok=1`: the reader's own key failed, not the site's account. The out-of-credit alert reads this line
      // and leaves those out (infra/alerts/model-out-of-credit.json, src/utils/alertPolicies.test.ts).
      log(`player-coach error mode=${mode} scope=${scope}${isByok ? ' byok=1' : ''}: reason=${why.reason}${why.status != null ? ` status=${why.status}` : ''}`);
      if (isByok) throw error;
      if (MODEL_DOWN_REASONS.has(why.reason)) {
        return { status: 'unavailable', reason: why.reason, retry_in_sec: Math.ceil(MODEL_DOWN_MS / 1000) };
      }
      return { status: 'failed', reason: why.reason };
    }
  }

  /** Issue a time-limited, exact-byte-length GCS V4 signed PUT URL for user-uploaded `.dem` files. */
  async function createUploadUrl(matchId, bytes) {
    if (!canUploadDem || !demUploadCfg) return { status: 'upload_not_configured' };
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < SIGNED_UPLOAD_MIN_BYTES) {
      return { status: 'invalid_size', min_bytes: SIGNED_UPLOAD_MIN_BYTES, max_bytes: demUploadCfg.maxBytes };
    }
    if (bytes > demUploadCfg.maxBytes) {
      return { status: 'too_large', max_bytes: demUploadCfg.maxBytes };
    }
    const id = String(matchId);
    const avail = await availability(id);
    if (avail?.review_supported === false) return { status: 'unsupported_mode', reason: avail.unsupported_reason ?? 'pve_not_supported', match_type: avail.match_type ?? 'pve', ...(avail.match_type_subtype ? { subtype: avail.match_type_subtype } : {}) };
    if (avail.trace) return { status: 'already_parsed' };
    if (avail.parse?.status === 'running') return { status: 'parse_running', stage: avail.parse.stage ?? null };
    const isUploadAllowed = !avail.can_parse || (await parseCoordinator.canUploadFor(id));
    if (!isUploadAllowed) {
      return { status: 'upload_not_allowed' };
    }
    const uploadKey = `uploads/${id}/${demUploadCfg.randomHex()}.dem`;
    if (!isUploadKeyFor(uploadKey, id)) return { status: 'sign_failed' };
    try {
      const signed = await demUploadCfg.signPutUrl({
        bucket: demUploadCfg.bucket,
        key: uploadKey,
        contentLength: bytes,
        contentType: 'application/octet-stream',
        expiresSec: demUploadCfg.expiresSec,
        serviceAccountEmail: demUploadCfg.serviceAccountEmail,
        ...(demUploadCfg.tokenProvider ? { tokenProvider: demUploadCfg.tokenProvider } : {}),
        ...(demUploadCfg.signBytes ? { signBytes: demUploadCfg.signBytes } : {}),
        ...(demUploadCfg.fetchImpl ? { fetchImpl: demUploadCfg.fetchImpl } : {}),
        now: () => new Date(now()),
      });
      return {
        status: 'ok',
        upload_url: signed.url,
        upload_key: uploadKey,
        expires_in_sec: demUploadCfg.expiresSec,
        max_bytes: demUploadCfg.maxBytes,
      };
    } catch (error) {
      log(`upload-url sign failed match=${id}: ${error?.code ?? error?.message ?? 'error'}`);
      return { status: 'sign_failed' };
    }
  }

  /** Trigger worker verification + parsing of a newly uploaded `.dem` object in GCS. */
  function prepareUploaded(matchId, uploadKey, opts = {}) {
    if (!canUploadDem) return Promise.resolve({ status: 'upload_not_configured' });
    return parseCoordinator.prepareUploaded(matchId, uploadKey, opts);
  }

  function prepare(matchId, opts = {}) {
    return parseCoordinator.prepare(matchId, opts);
  }

  /** When each outdated event trace was last offered for a re-parse here: at most once a minute per run. */
  const midwayUpgradeAsked = new Map();
  /**
   * A stored event trace built before today's event build is parsed again in the background when it is read
   * (#805). It stays readable meanwhile and is replaced only by a finished parse; when the replay can no longer
   * be had, or the download fails for good, it stays as it is and its own `gaps` say what it lacks. Nobody is
   * charged: there is one such parse per stored run and build.
   */
  function upgradeOutdatedMidway(matchId, trace) {
    if (!reparseOldTraces || !pipeline || !isMidwayTrace(trace) || !traceIsOutdated(trace)) return;
    const id = String(matchId);
    const at = now();
    if (at - (midwayUpgradeAsked.get(id) ?? -Infinity) < 60_000) return;
    midwayUpgradeAsked.set(id, at);
    while (midwayUpgradeAsked.size > 500) midwayUpgradeAsked.delete(midwayUpgradeAsked.keys().next().value);
    Promise.resolve()
      .then(() => parseCoordinator.prepare(id, { allowMidway: true }))
      .then((res) => { if (res?.status === 'running') log(`midway trace reparse queued match=${id}`); })
      .catch(() => null);
  }

  /** Read a parsed Dark Carnival / Midway trace (`dota2.ai/midway-trace@1`), or null. */
  async function readMidwayTrace(matchId) {
    const trace = await parseCoordinator.freshTraceOf(matchId);
    upgradeOutdatedMidway(matchId, trace);
    return isMidwayTrace(trace) ? trace : null;
  }

  /**
   * The stored event trace of a run, for a scan over several runs (#809): null only when none is stored. A store
   * that could not be read is thrown — `readMidwayTrace` answers null for that too.
   */
  async function readStoredMidwayTrace(matchId) {
    if (typeof traces?.readStrict !== 'function') throw new Error('trace_store_unavailable');
    const trace = await traces.readStrict(matchId);
    upgradeOutdatedMidway(matchId, trace);
    return isMidwayTrace(trace) ? trace : null;
  }

  /** Report Midway replay trace readiness, parse state, and upload/parse capability. */
  async function midwayTraceState(matchId) {
    const trace = await parseCoordinator.freshTraceOf(matchId);
    upgradeOutdatedMidway(matchId, trace);
    const parse = isMidwayTrace(trace) ? { status: 'ready' } : await parseCoordinator.parseState(matchId);
    return {
      trace: isMidwayTrace(trace) ? trace : null,
      parse,
      can_parse: Boolean(pipeline),
      can_upload_dem: Boolean(canUploadDem),
    };
  }

  /** Start (or join) `.dem` parsing for a confirmed Midway of Madness match. */
  function prepareMidway(matchId, opts = {}) {
    return parseCoordinator.prepare(matchId, { ...opts, allowMidway: true });
  }

  /** Issue a time-limited GCS V4 signed PUT URL for a user-uploaded Midway `.dem` replay. */
  async function createMidwayUploadUrl(matchId, bytes, { admit } = {}) {
    if (!canUploadDem || !demUploadCfg) return { status: 'upload_not_configured' };
    if (typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < SIGNED_UPLOAD_MIN_BYTES) {
      return { status: 'invalid_size', min_bytes: SIGNED_UPLOAD_MIN_BYTES, max_bytes: demUploadCfg.maxBytes };
    }
    if (bytes > demUploadCfg.maxBytes) {
      return { status: 'too_large', max_bytes: demUploadCfg.maxBytes };
    }
    const id = String(matchId);
    const existing = await parseCoordinator.freshTraceOf(id);
    if (isMidwayTrace(existing)) return { status: 'already_parsed' };
    const state = await parseCoordinator.parseState(id);
    if (state.status === 'running') return { status: 'parse_running', stage: state.stage ?? null };
    if (admit) {
      const refusal = await admit();
      if (refusal) return { status: 'refused', refusal };
    }
    const uploadKey = `uploads/${id}/${demUploadCfg.randomHex()}.dem`;
    if (!isUploadKeyFor(uploadKey, id)) return { status: 'sign_failed' };
    try {
      const signed = await demUploadCfg.signPutUrl({
        bucket: demUploadCfg.bucket,
        key: uploadKey,
        contentLength: bytes,
        contentType: 'application/octet-stream',
        expiresSec: demUploadCfg.expiresSec,
        serviceAccountEmail: demUploadCfg.serviceAccountEmail,
        ...(demUploadCfg.tokenProvider ? { tokenProvider: demUploadCfg.tokenProvider } : {}),
        ...(demUploadCfg.signBytes ? { signBytes: demUploadCfg.signBytes } : {}),
        ...(demUploadCfg.fetchImpl ? { fetchImpl: demUploadCfg.fetchImpl } : {}),
        now: () => new Date(now()),
      });
      return {
        status: 'ok',
        upload_url: signed.url,
        upload_key: uploadKey,
        expires_in_sec: demUploadCfg.expiresSec,
        max_bytes: demUploadCfg.maxBytes,
      };
    } catch (error) {
      log(`midway upload-url sign failed match=${id}: ${error?.code ?? error?.message ?? 'error'}`);
      return { status: 'sign_failed' };
    }
  }

  /** Trigger private-worker verification & parsing of a newly uploaded Midway `.dem` object. */
  function prepareMidwayUploaded(matchId, uploadKey, opts = {}) {
    if (!canUploadDem) return Promise.resolve({ status: 'upload_not_configured' });
    return parseCoordinator.prepareUploaded(matchId, uploadKey, { ...opts, allowMidway: true });
  }

  async function start(matchId, hero, lang, opts = {}) {
    const pve = await pveRefusalOf(matchId);
    if (pve) return pve;
    return reviewRunner.start(matchId, hero, lang, opts);
  }

  async function shutdown() {
    for (const entry of inFlightTeamAudits.values()) entry.controller.abort(new DOMException('Shutdown', 'AbortError'));
    await Promise.all([reviewRunner.stopAll(), parseCoordinator.stopAll()]);
  }

  return {
    availability,
    traceRaw,
    prepare,
    readMidwayTrace,
    readStoredMidwayTrace,
    midwayTraceState,
    prepareMidway,
    createMidwayUploadUrl,
    prepareMidwayUploaded,
    waitForParse: parseCoordinator.waitForParse,
    createUploadUrl,
    prepareUploaded,
    status: reviewRunner.status,
    lastFailure: reviewRunner.lastFailure,
    peek: reviewRunner.peek,
    start,
    reviewByok,
    run,
    chat,
    teamAuditStatus,
    teamAuditStart,
    evidence,
    moment,
    playback,
    cases,
    track,
    feedback,
    reviewFlag,
    playerTrends,
    playerDossier,
    playerDossierBundle,
    playerCoach,
    hasModel: () => Boolean(currentCatalog().mainEngine),
    shutdown,
    modelOf,
    idOf,
  };
}
