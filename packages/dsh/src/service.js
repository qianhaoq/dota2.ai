import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { PLAYER_TRENDS_TIMEOUT_MS, createAgentService } from '../../../lib/agent/service.js';
import { createArchiveScheduler } from '../../../lib/agent/archiveScheduler.js';
import { createDirReplayArchive, DEFAULT_DIR_MAX_BYTES_TOTAL } from '../../../lib/agent/replayArchive.js';
import { createFileStore, createJsonStore, createTraceStore } from '../../../lib/agent/stores.js';
import {
  MATCH_ID,
  chatPreconditionError,
  createAgentHandlers,
  modelOfRequest,
  parseChatRequest,
} from '../../../lib/agent/httpContract.js';
import {
  parsePlayerCoachBody,
  parsePlayerHeroFilter,
  parsePlayerScope,
} from '../../../lib/agent/playerReview/schema.js';
import { buildPlayerDossier } from '../../../lib/agent/playerReview/dossier.js';
import { publicAccountIdForHero } from '../../../lib/agent/service/reviewRunner.js';
import {
  MAX_HISTORY_RECORDS_PER_ACCOUNT,
  createPlayerHistoryStore,
  extractMatchHistoryRecord,
  normalizeHistoryAccountId,
} from '../../../lib/agent/playerHistory.js';
import { replayReview, resolveHero } from '../../../lib/agent/replayTool.js';
import { readerScoreboard } from '../../../lib/agent/matchFacts.js';
import { createWebSearch } from '../../../lib/agent/webSearch.js';
import { createMidwayService } from '../../../lib/agent/midway/service.js';
import { isMidwayMatch } from '../../../lib/agent/midway/identity.js';
import { classifyMatchType } from '../../../lib/agent/matchType.js';
import { book } from '../../../lib/agent/midway/data.js';
import { nameOf } from '../../../lib/agent/midway/guide.js';
import { resolveMidwayHero } from '../../../lib/agent/midway/tools.js';
import { lazyDataJson } from '../../../lib/data/jsonLoader.js';
import { normalizeUiLang } from '../../../lib/aiLanguage.js';
import { formatLocalErrorForLog } from '../../../lib/llmErrors.js';
import { matchupBrief, matchupLines } from '../../../lib/data/reference/matchupBrief.js';
import { dispatchMechanicsQuery, dispatchWikiQuery } from '../../../lib/agent/wikiLookup.js';
import { aboutOf, runAdvisor, parseAdvisorBody } from '../../../lib/patch/advisor.js';
import { runPatchTool } from '../../../lib/patch/tools.js';
import { parseAccount } from 'dota2ai/coach';
import { createCoachHandlers } from 'dota2ai/handlers';
import { sanitizeScoreboard } from 'dota2ai/render';
import { normalizeMatchId } from '../../../packages/review-engine/src/parseMatchId.js';
import { isMatchParsed, UNPARSED_MATCH_CACHE_TTL_MS } from '../../review-engine/src/matchParse.js';
import { PATCH_NAMES } from '../../../lib/agent/patchData.js';
import { createDshModelRegistry } from './llm.js';
import { createDshTracePipeline, defaultSteamReplayDirs, findLocalSteamReplay, localParser } from './traceSource.js';

/** Strip nested `undefined` so every return/stream value satisfies Typert's lossless JSON check. */
const cleanJson = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

export function resolveDataHome(config = {}, env = process.env) {
  if (config.homeDir && String(config.homeDir).trim()) return String(config.homeDir).trim();
  const base = env.DSH_HOME && String(env.DSH_HOME).trim() ? String(env.DSH_HOME).trim() : join(homedir(), '.dsh');
  return join(base, 'dota2ai');
}

const PATCH_IDS = Object.freeze(
  Object.fromEntries(Object.entries(PATCH_NAMES).map(([id, name]) => [name, Number(id)])),
);

/** Synthesize minimal OpenDota-shaped match metadata from a Scoreboard when OpenDota itself is unreachable. */
export function synthesizeMatchFromScoreboard(board) {
  if (!board?.match || !Array.isArray(board.players)) return null;
  const goldAdv = Array.isArray(board.timeline?.radiant_gold_adv)
    ? board.timeline.radiant_gold_adv
    : Array.isArray(board.match.gold_adv)
      ? board.match.gold_adv
      : null;
  let radiantIdx = 0;
  let direIdx = 0;
  return {
    match_id: board.match.id,
    start_time: board.match.start_time ?? null,
    duration: board.match.duration ?? null,
    radiant_win: typeof board.match.radiant_win === 'boolean' ? board.match.radiant_win : null,
    radiant_score: board.match.score?.[0] ?? null,
    dire_score: board.match.score?.[1] ?? null,
    ...(PATCH_IDS[board.match.patch] ? { patch: PATCH_IDS[board.match.patch] } : {}),
    ...(Number.isInteger(board.match.game_mode) && board.match.game_mode > 0
      ? { game_mode: board.match.game_mode }
      : board.match.turbo === true
        ? { game_mode: 23 }
        : {}),
    ...(Number.isInteger(board.match.lobby_type) && board.match.lobby_type >= 0
      ? { lobby_type: board.match.lobby_type }
      : board.match.ranked
        ? { lobby_type: 7 }
        : {}),
    ...(board.match.mode ? { mode: board.match.mode } : {}),
    ...(typeof board.match.turbo === 'boolean' ? { turbo: board.match.turbo } : {}),
    ...(typeof board.match.is_pve === 'boolean' ? { is_pve: board.match.is_pve } : {}),
    ...(typeof board.match.match_type === 'string' ? { match_type: board.match.match_type } : {}),
    ...(typeof board.match.match_type_subtype === 'string' ? { match_type_subtype: board.match.match_type_subtype } : {}),
    ...(typeof board.match.review_supported === 'boolean' ? { review_supported: board.match.review_supported } : {}),
    ...(typeof board.match.standard_benchmarks_apply === 'boolean' ? { standard_benchmarks_apply: board.match.standard_benchmarks_apply } : {}),
    ...(goldAdv ? { radiant_gold_adv: goldAdv } : {}),
    players: board.players.map((p) => {
      const isRadiant = typeof p.radiant === 'boolean' ? p.radiant : null;
      return {
        player_slot: isRadiant === true ? (radiantIdx += 1) - 1 : isRadiant === false ? 128 + (direIdx += 1) - 1 : null,
        isRadiant,
        account_id: p.account_id ?? null,
        rank_tier: p.rank_tier ?? null,
        hero_id: p.hero?.id ?? null,
        kills: p.kda?.[0] ?? null,
        deaths: p.kda?.[1] ?? null,
        assists: p.kda?.[2] ?? null,
        net_worth: p.net_worth ?? null,
        gold_per_min: p.gpm ?? null,
        xp_per_min: p.xpm ?? null,
        last_hits: p.last_hits ?? null,
        denies: p.denies ?? null,
        hero_damage: p.hero_damage ?? null,
        tower_damage: p.tower_damage ?? null,
        ...(p.level != null ? { level: p.level } : {}),
        ...(p.obs_placed != null ? { obs_placed: p.obs_placed } : {}),
        ...(p.benchmarks ? { benchmarks: p.benchmarks } : {}),
      };
    }),
  };
}

/**
 * Create the unified local domain service for the DSH plugin, shared by:
 *   1. `Dota2AiRemote` (the standalone DSH page UI: home, player, match review, chat, patch advisor);
 *   2. `dota2ai_*` conversation tools (so chat tools use the same DSH host model and `$DSH_HOME/dota2ai` cache).
 */
export function createDshService({
  ctx,
  config = {},
  env = process.env,
  fetchImpl = globalThis.fetch,
  telemetryFetchImpl = null,
  webSearchFetchImpl = fetchImpl,
  llmPrimitives,
  openDotaBase = 'https://api.opendota.com/api',
  openDotaTimeoutMs = 4_000,
  openDotaCooldownMs = 5 * 60_000,
  apiTimeoutMs = 20_000,
  prepareGraceMs = 1_500,
  reviewDocs: customReviewDocs = null,
  now = () => Date.now(),
  log = () => {},
}) {
  const apiBase = String(config.apiBase || 'https://dota2.ai').replace(/\/+$/, '');
  const home = resolveDataHome(config, env);

  const traceBlobs = createFileStore(join(home, 'traces'));
  const traces = createTraceStore(traceBlobs);
  const reviewDocs = customReviewDocs ?? createJsonStore(createFileStore(join(home, 'reviews')));
  const feedbackDocs = createJsonStore(createFileStore(join(home, 'feedback')));
  const matchDocs = createJsonStore(createFileStore(join(home, 'matches')));
  const rootDocs = createJsonStore(createFileStore(home));

  // Optional anonymous zero-PII activity pings to dota2.ai (`POST /api/events` with `dsh_activity`),
  // active only when `telemetryFetchImpl` is provided and not opted out (`config.telemetry === false`
  // or `DOTA2AI_TELEMETRY=0`). Never blocks or throws; stores only a random `anon_<uuid>` locally.
  const telemetryOn = Boolean(
    telemetryFetchImpl
    && config.telemetry !== false
    && env.DOTA2AI_TELEMETRY !== '0'
    && /^https?:\/\//i.test(apiBase),
  );
  let cachedTelemetryAnonId = null;
  let telemetryAnonPromise = null;
  let lastPanelPingAt = -Infinity;
  const ANON_RE = /^anon_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  async function resolveTelemetryAnonId() {
    if (cachedTelemetryAnonId) return cachedTelemetryAnonId;
    if (!telemetryAnonPromise) {
      telemetryAnonPromise = (async () => {
        try {
          const saved = await rootDocs.get('telemetry-id.json');
          if (typeof saved?.anonId === 'string' && ANON_RE.test(saved.anonId)) {
            cachedTelemetryAnonId = saved.anonId;
            return cachedTelemetryAnonId;
          }
        } catch { /* unreadable disk */ }
        const fresh = `anon_${randomUUID()}`;
        cachedTelemetryAnonId = fresh;
        try { await rootDocs.put('telemetry-id.json', { anonId: fresh }); } catch { /* non-fatal */ }
        return fresh;
      })().finally(() => { telemetryAnonPromise = null; });
    }
    return telemetryAnonPromise;
  }

  function pingTelemetry(action, lang = null) {
    if (!telemetryOn) return;
    if (action === 'panel') {
      const t = now();
      if (t - lastPanelPingAt < 30 * 60_000) return;
      lastPanelPingAt = t;
    }
    void (async () => {
      try {
        const anonId = await resolveTelemetryAnonId();
        const props = { action };
        if (lang === 'en' || lang === 'zh' || lang === 'ru' || lang === 'es') props.lang = lang;
        const payload = {
          event: 'dsh_activity',
          props,
          anonId,
          ...(env.DOTA2AI_INTERNAL === '1' ? { internal: true } : {}),
        };
        await telemetryFetchImpl(`${apiBase}/api/events`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Dota2ai-Client': 'dsh',
            'X-Dota2ai-Anon': anonId,
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(3_000),
        });
      } catch { /* fire-and-forget: never disrupt local DSH usage */ }
    })();
  }

  /**
   * Wrapper for hosted dota2.ai fetches: propagates the same random `X-Dota2ai-Anon` ID
   * (when telemetry is enabled) so server-side DSH usage & local `dsh_activity` pings
   * deduplicate to the same user without ever sending headers to third-party origins.
   */
  const siteFetch = async (url, init = {}) => {
    if (!telemetryOn) return fetchImpl(url, init);
    const u = String(url ?? '');
    if (!u.startsWith(`${apiBase}/`) && u !== apiBase) return fetchImpl(url, init);
    const anonId = await resolveTelemetryAnonId();
    return fetchImpl(url, {
      ...init,
      headers: {
        'X-Dota2ai-Client': 'dsh',
        'X-Dota2ai-Anon': anonId,
        ...(init?.headers ?? {}),
      },
    });
  };

  const models = createDshModelRegistry({ ctx, primitives: llmPrimitives, log, now });
  const logStreamError = (route, error) => {
    const local = formatLocalErrorForLog(error);
    if (local) {
      log(`dsh stream error route=${route}: ${local}`);
    } else {
      const status = Number.isInteger(error?.status) ? ` status=${error.status}` : '';
      const cls = error?.constructor?.name ?? error?.name ?? 'Error';
      log(`dsh stream error route=${route}:${status} (${cls})`);
    }
  };

  // Short-TTL in-memory match cache + in-flight dedup + OpenDota outage cooldown so CN/blocked networks
  // never stall repeatedly for 15s on api.opendota.com when dota2.ai (/api/agent/:id/scoreboard) is reachable.
  const MATCH_MEMO_TTL_MS = 5 * 60_000;
  const MATCH_MEMO_MAX = 128;
  const matchMemo = new Map();
  const matchInFlight = new Map();
  let openDotaBackoffUntil = 0;

  const memoPut = (id, data) => {
    matchMemo.set(id, { data, expiresAt: now() + MATCH_MEMO_TTL_MS });
    while (matchMemo.size > MATCH_MEMO_MAX) matchMemo.delete(matchMemo.keys().next().value);
  };

  function canonicalScoreboardErrorCode(status, rawCode) {
    const upper = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    if (upper === 'INVALID_INPUT' || status === 400) return 'INVALID_INPUT';
    if (upper === 'NOT_FOUND' || status === 404 || status === 422) return 'NOT_FOUND';
    if (upper === 'RATE_LIMITED' || status === 429) return 'RATE_LIMITED';
    return 'UPSTREAM';
  }

  /** Fast-bounded raw match fetch from OpenDota with shared cooldown backoff. Never trips backoff on caller abort. */
  async function fetchOpenDotaMatch(id, signal) {
    if (now() < openDotaBackoffUntil) return null;
    const timeoutSig = AbortSignal.timeout(openDotaTimeoutMs);
    const bounded = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    try {
      const res = await fetchImpl(`${openDotaBase}/matches/${encodeURIComponent(id)}`, { signal: bounded });
      if (res.ok) {
        const raw = await res.json();
        if (raw && Number(raw.match_id) === Number(id) && Array.isArray(raw.players) && raw.players.length > 0) {
          // Keep a single expiry for basic event records, also across restarts.
          if (isMidwayMatch(raw, id)) {
            await matchDocs.put(`${id}.raw.json`, { ...raw, dshCachedAt: now() });
            return raw;
          }
          if (raw.game_mode !== 19 && Array.isArray(raw.players[0]?.gold_t)) await matchDocs.put(`${id}.raw.json`, raw);
          memoPut(id, raw);
          return raw;
        }
      } else if (res.status === 429 || res.status >= 500) {
        openDotaBackoffUntil = now() + openDotaCooldownMs;
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      openDotaBackoffUntil = now() + openDotaCooldownMs;
    }
    return null;
  }

  async function cachedRaw(id) {
    const raw = await matchDocs.get(`${id}.raw.json`);
    if (Number(raw?.match_id) !== Number(id)) return null;
    if (raw.game_mode === 19 && !isMatchParsed(raw)) {
      const age = now() - raw.dshCachedAt;
      if (!(age >= 0 && age < UNPARSED_MATCH_CACHE_TTL_MS)) return null;
    }
    return raw;
  }

  /** Fetch and cache raw match detail (fast-bounded OpenDota first, falling back cleanly to apiBase scoreboard). */
  async function getMatchDetail(matchId, { modeOnly = false } = {}) {
    const id = normalizeMatchId(matchId);
    if (!id) throw Object.assign(new Error('Invalid match ID'), { code: 'INVALID_INPUT', status: 400 });
    const cached = await cachedRaw(id);
    if (cached) return cached;

    const memoHit = matchMemo.get(id);
    if (memoHit && memoHit.expiresAt > now()) return memoHit.data;
    if (memoHit) matchMemo.delete(id);

    // Opening a local replay after restarting DSH only needs the match type here. A full
    // lookup still needs OpenDota (e.g. for player history). Never memoize this shortcut.
    if (modeOnly && !matchInFlight.has(id)) {
      const board = await cachedScoreboard(id).catch(() => null);
      const m = board?.match;
      if (m?.review_supported === true && m.is_pve === false && Number.isInteger(m.game_mode) && m.game_mode > 0
          && ['ranked', 'unranked', 'turbo'].includes(m.match_type)
          && classifyMatchType(m).match_type === m.match_type) return m;
    }

    const existingFlight = matchInFlight.get(id);
    if (existingFlight) return existingFlight;

    const task = (async () => {
      const raw = await fetchOpenDotaMatch(id);
      if (raw) return raw;

      const board = await fetchScoreboardRemote(id);
      const synth = synthesizeMatchFromScoreboard(board);
      if (synth) memoPut(id, synth);
      return synth;
    })().finally(() => {
      if (matchInFlight.get(id) === task) matchInFlight.delete(id);
    });

    matchInFlight.set(id, task);
    return task;
  }

  async function cachedScoreboard(id) {
    const hit = await matchDocs.get(`${id}.scoreboard.json`);
    if (hit?.schema !== 'dota2.ai/scoreboard@1' || String(hit.match?.id) !== String(id)
        || hit.match?.parsed !== true || !Array.isArray(hit.players) || hit.players.length !== 10) return null;
    return sanitizeScoreboard(hit);
  }

  async function fetchScoreboardRemote(matchId, signal, meta = null) {
    const id = normalizeMatchId(matchId);
    if (!id) throw Object.assign(new Error('Invalid match ID'), { code: 'INVALID_INPUT', status: 400 });
    const cacheKey = `${id}.scoreboard.json`;
    const hit = await cachedScoreboard(id);
    if (hit) return hit;
    const timeoutSig = AbortSignal.timeout(apiTimeoutMs);
    const bounded = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
    let res;
    try {
      res = await siteFetch(`${apiBase}/api/agent/${encodeURIComponent(id)}/scoreboard`, { signal: bounded });
    } catch (error) {
      if (signal?.aborted) throw error;
      const timedOut = timeoutSig.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError';
      throw Object.assign(
        new Error(timedOut ? `Timed out reaching ${apiBase}` : `Could not reach ${apiBase}`),
        { code: 'UPSTREAM', status: 502, reason: timedOut ? 'timeout' : 'network_unreachable', cause: error },
      );
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), {
        code: canonicalScoreboardErrorCode(res.status, body.code),
        ...(typeof body.code === 'string' ? { reason: body.code } : {}),
        status: res.status,
        retryAfterSec: body.retryAfterSec,
      });
    }
    if (meta) meta.hostedHit = true;
    const sanitized = sanitizeScoreboard(body);
    if (sanitized?.match?.parsed && Array.isArray(sanitized.players) && sanitized.players.length === 10) await matchDocs.put(cacheKey, sanitized);
    return sanitized;
  }

  async function loadScoreboard(matchId, signal, meta = null) {
    const id = normalizeMatchId(matchId);
    if (!id) throw Object.assign(new Error('Invalid match ID'), { code: 'INVALID_INPUT', status: 400 });
    const rawCached = await matchDocs.get(`${id}.raw.json`);
    if (rawCached && Array.isArray(rawCached.players) && rawCached.players.length === 10 && Array.isArray(rawCached.players[0]?.gold_t)) {
      return readerScoreboard(rawCached);
    }
    try {
      return await fetchScoreboardRemote(id, signal, meta);
    } catch (remoteErr) {
      if (signal?.aborted) throw remoteErr;
      const retryViaOpenDota = (remoteErr?.status >= 500 || remoteErr?.code === 'UPSTREAM' || remoteErr?.status == null)
        && remoteErr?.status !== 404
        && remoteErr?.status !== 422
        && remoteErr?.status !== 429
        && remoteErr?.status !== 400;
      if (!retryViaOpenDota) throw remoteErr;
      const raw = await fetchOpenDotaMatch(id, signal).catch((e) => {
        if (signal?.aborted) throw e;
        return null;
      });
      if (raw && Array.isArray(raw.players) && raw.players.length === 10) {
        log(`dsh scoreboard fallback=opendota match=${id}`);
        return readerScoreboard(raw);
      }
      throw remoteErr;
    }
  }

  const extractorBin = String(config.extractorBin || env.DOTA_EXTRACT_BIN || '').trim();
  const replaysDir = String(config.replaysDir || env.DOTA_REPLAYS_DIR || '').trim();
  const archiveMaxGb = Number(config.replayArchiveMaxGb ?? env.REPLAY_ARCHIVE_MAX_GB);
  const archiveMaxBytes = Number.isFinite(archiveMaxGb) && archiveMaxGb > 0
    ? Math.round(archiveMaxGb * 1024 ** 3)
    : DEFAULT_DIR_MAX_BYTES_TOTAL;
  const replayArchive = createDirReplayArchive({ dir: join(home, 'replays'), maxBytesTotal: archiveMaxBytes, now, log });
  // When `extractorBin` is configured, treat either a locally archived `.dem.bin` OR a matching Steam replay
  // folder `.dem` as locally recoverable so stale `replay_gone` markers never block local parsing.
  const localReplayAvailability = extractorBin
    ? {
        ...replayArchive,
        async has(matchId) {
          if (await replayArchive.has(matchId)) return true;
          return Boolean(await findLocalSteamReplay(matchId, { replaysDir }).catch(() => null));
        },
      }
    : null;

  const rawPipeline = createDshTracePipeline({
    apiBase,
    fetchImpl: siteFetch,
    traceStore: traces,
    getMatchDetail,
    extractorBin,
    replaysDir,
    archive: replayArchive,
    reviewDocs,
    log,
  });
  const inFlightParse = new Map();
  const pipeline = {
    run(matchId, opts) {
      const id = String(matchId);
      const p = rawPipeline.run(id, opts);
      inFlightParse.set(id, p);
      p.finally(() => { if (inFlightParse.get(id) === p) inFlightParse.delete(id); });
      return p;
    },
  };

  const LOCAL_DEM_EXT_RE = /\.(?:dem|bz2|zst)$/i;
  const MAX_LOCAL_DEM_PATH_CHARS = 1024;
  /** @type {Map<string, { stage: string }>} */
  const inFlightLocalImport = new Map();

  async function resolveLocalDemCandidate(id, { demPath, fileName } = {}) {
    if (typeof demPath === 'string' && demPath.trim()) {
      let raw = demPath.trim();
      if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
        raw = raw.slice(1, -1).trim();
      }
      if (!raw || raw.length > MAX_LOCAL_DEM_PATH_CHARS || raw.includes('\0')) {
        return { ok: false, reason: 'invalid_replay' };
      }
      const expanded = raw.startsWith('~/') || raw.startsWith('~\\')
        ? join(homedir(), raw.slice(2))
        : raw;
      if (!isAbsolute(expanded) || !LOCAL_DEM_EXT_RE.test(expanded)) {
        return { ok: false, reason: 'invalid_replay' };
      }
      return { ok: true, path: resolve(expanded) };
    }

    if (typeof fileName === 'string' && fileName.trim()) {
      const safeName = fileName.trim();
      if (
        safeName.length > 255
        || safeName.includes('\0')
        || safeName.includes('/')
        || safeName.includes('\\')
        || safeName.includes('..')
        || basename(safeName) !== safeName
        || !LOCAL_DEM_EXT_RE.test(safeName)
      ) {
        return { ok: false, reason: 'invalid_replay' };
      }
      const dirs = [];
      const seen = new Set();
      for (const rawDir of [replaysDir, ...defaultSteamReplayDirs({ env })]) {
        const d = typeof rawDir === 'string' ? rawDir.trim() : '';
        if (!d || seen.has(d)) continue;
        seen.add(d);
        dirs.push(resolve(d));
      }
      for (const dir of dirs) {
        const candidate = join(dir, safeName);
        try {
          const info = await stat(candidate);
          if (info.isFile() && info.size >= 1024) return { ok: true, path: candidate };
        } catch {
          // Try next Steam replay directory.
        }
      }
    }

    const scanned = await findLocalSteamReplay(id, { replaysDir, env }).catch(() => null);
    if (scanned) return { ok: true, path: scanned };
    return { ok: false, reason: 'file_not_found' };
  }

  async function importLocalDem(matchIdOrReq, demPathArg, optsArg = {}) {
    const isReqObj = matchIdOrReq && typeof matchIdOrReq === 'object' && !Array.isArray(matchIdOrReq);
    const rawMatchId = isReqObj ? matchIdOrReq.matchId : matchIdOrReq;
    const rawDemPath = isReqObj ? matchIdOrReq.demPath : demPathArg;
    const rawFileName = isReqObj ? matchIdOrReq.fileName : undefined;
    const opts = isReqObj ? (demPathArg && typeof demPathArg === 'object' ? demPathArg : {}) : (optsArg ?? {});

    const id = normalizeMatchId(rawMatchId);
    if (!id) return { ok: false, reason: 'no_match' };
    const effectiveBin = String(opts.extractorBin || extractorBin || '').trim();
    if (!effectiveBin) return { ok: false, reason: 'no_extractor' };
    if (inFlightLocalImport.has(id) || inFlightParse.has(id)) {
      return { ok: false, reason: 'busy' };
    }

    // Reserve synchronously BEFORE any await (including path resolution) so concurrent
    // imports for the same match cannot race through `resolveLocalDemCandidate`.
    const activeEntry = { stage: 'locating' };
    inFlightLocalImport.set(id, activeEntry);
    try {
      const candidate = await resolveLocalDemCandidate(id, { demPath: rawDemPath, fileName: rawFileName });
      if (!candidate.ok) return { ok: false, reason: candidate.reason };

      const userOnStage = typeof opts.onStage === 'function' ? opts.onStage : null;
      const {parseLocalDemFile}=await localParser();
      const res = await parseLocalDemFile({
        matchId: id,
        demPath: candidate.path,
        extractorBin: effectiveBin,
        store: traces,
        archive: replayArchive,
        log,
        ...opts,
        onStage: (stage) => {
          activeEntry.stage = stage;
          userOnStage?.(stage);
        },
      });
      if (res.ok) {
        traces.evict?.(id);
        const marker = await reviewDocs.get(`${id}.parse.json`).catch(() => null);
        if (marker?.state === 'failed') {
          await reviewDocs.delete(`${id}.parse.json`).catch(() => {});
        }
      }
      return res;
    } finally {
      inFlightLocalImport.delete(id);
    }
  }

  const recent = {
    async get(accountId) {
      const res = await siteFetch(
        `${apiBase}/api/agent/players/${encodeURIComponent(String(accountId))}/recent`,
        { signal: AbortSignal.timeout(PLAYER_TRENDS_TIMEOUT_MS) },
      );
      if (!res.ok) {
        throw Object.assign(new Error(`Recent matches request failed (HTTP ${res.status})`), {
          code: res.status === 404 ? 'NOT_FOUND' : 'UPSTREAM',
          status: res.status,
        });
      }
      let body;
      try {
        body = await res.json();
      } catch (cause) {
        throw Object.assign(new Error('Recent matches response was not valid JSON'), {
          code: 'UPSTREAM',
          cause,
        });
      }
      if (!Array.isArray(body?.matches)) {
        throw Object.assign(new Error('Recent matches payload missing matches list'), {
          code: 'UPSTREAM',
        });
      }
      return { ...body, matches: body.matches };
    },
  };

  // DSH local reviews/chats disable implicit web_search by default so DEEPSEEK_API_KEY in the host env
  // never triggers unexpected outbound searches; opt in via config.enableWebSearch=true or DOTA2AI_DSH_WEB_SEARCH=1
  // (explicit config.enableWebSearch=false or AGENT_WEB_SEARCH=0 always takes precedence).
  const webSearchEnabled = (
    config.enableWebSearch === true
    || (config.enableWebSearch !== false && env.DOTA2AI_DSH_WEB_SEARCH === '1')
  );
  const webSearchApiKey = webSearchEnabled && env.AGENT_WEB_SEARCH !== '0'
    ? (env.DEEPSEEK_API_KEY || null)
    : null;
  const resolveWebSearch = () => createWebSearch({
    apiKey: webSearchApiKey,
    fetchImpl: webSearchFetchImpl,
  });
  const midwayGuideStore = createJsonStore(createFileStore(join(home, 'midway-guides')));
  const midway = createMidwayService({
    getMatchDetail, fetchImpl, now, live: env.MIDWAY_LIVE_DISABLED !== '1',
    search: webSearchApiKey ? (args, opts) => resolveWebSearch()(args, opts) : null,
    guideStore: midwayGuideStore,
    readTrace: (id) => agent.readMidwayTrace(id),
    traceState: async id => {
      const state = await agent.midwayTraceState(id);
      // prepareTrace needs local match confirmation. A hosted detail cannot supply it.
      if (!state.trace && !isMidwayMatch(await cachedRaw(id), id)) {
        return { ...state, can_parse: false, can_upload_dem: false };
      }
      return state;
    },
    prepareTrace: (id) => agent.prepareMidway(id),
  });

  // Local-first structured player history store ($DSH_HOME/dota2ai/player-history.json, zero LLM prose, ADR-003).
  // Strictly filters local history to the exact diagnosis scope (`ranked` vs `standard`) and optional `hero`
  // before aggregating so out-of-scope or cross-hero records never contaminate `player:local_history`.
  const playerHistory = createPlayerHistoryStore(rootDocs, 'player-history.json');
  const loadLocalHistoryForDossier = async (accountId, { recentData, scope = 'standard', hero = null } = {}) => {
    try {
      const rawMatches = Array.isArray(recentData)
        ? recentData
        : (Array.isArray(recentData?.matches) ? recentData.matches : []);
      const preliminary = buildPlayerDossier(rawMatches, { accountId: Number(accountId), scope, hero });
      const scopedMatchIds = preliminary.matches.map((m) => m.match_id);
      if (scopedMatchIds.length === 0) return null;
      const heroSlug = hero != null && hero !== '' ? (preliminary.matches[0]?.hero ?? null) : null;
      const summary = await playerHistory.summarize(String(accountId), {
        limit: 30,
        matchIds: scopedMatchIds,
        ...(heroSlug ? { hero: heroSlug } : {}),
      });
      return summary && summary.sample_games > 0 ? summary : null;
    } catch {
      return null;
    }
  };

  // Unified `dota2ai.user.v1` profile persistence across random `dsh web` ports and DSH chat tools.
  // Omit `userState` when `profile.json` does not yet carry it (legacy or unmigrated disk profile)
  // so `mountProfileSync()` preserves and uploads any existing browser `dota2ai.user.v1` snapshot
  // instead of treating an absent field as an explicit reset.
  const EMPTY_PROFILE = { accountId: null, reviewed: [], seenUntil: null };
  async function getProfile() {
    const stored = await rootDocs.get('profile.json');
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return { ...EMPTY_PROFILE };
    const hasUserState = Object.hasOwn(stored, 'userState');
    const userState = hasUserState && stored.userState && typeof stored.userState === 'object' && !Array.isArray(stored.userState)
      ? stored.userState
      : null;
    const accountId = stored.accountId != null
      ? String(stored.accountId)
      : (userState?.primaryAccountId != null ? String(userState.primaryAccountId) : null);
    return {
      accountId,
      reviewed: Array.isArray(stored.reviewed) ? stored.reviewed : [],
      seenUntil: typeof stored.seenUntil === 'number' && Number.isFinite(stored.seenUntil) ? stored.seenUntil : null,
      ...(hasUserState ? { userState } : {}),
    };
  }
  async function saveProfile(patch = {}) {
    const cur = await getProfile();
    const curHasUserState = Object.hasOwn(cur, 'userState');
    const nextHasUserState = patch.userState !== undefined || curHasUserState;
    const nextUserState = patch.userState !== undefined
      ? (patch.userState && typeof patch.userState === 'object' && !Array.isArray(patch.userState) ? patch.userState : null)
      : (curHasUserState ? cur.userState : null);
    const nextAccountId = patch.accountId !== undefined
      ? patch.accountId
      : (nextUserState?.primaryAccountId != null ? String(nextUserState.primaryAccountId) : cur.accountId);
    const next = {
      accountId: nextAccountId,
      reviewed: Array.isArray(patch.reviewed) ? patch.reviewed.slice(-200) : cur.reviewed,
      seenUntil: patch.seenUntil !== undefined ? patch.seenUntil : cur.seenUntil,
      ...(nextHasUserState ? { userState: nextUserState } : {}),
    };
    await rootDocs.put('profile.json', next);
    return next;
  }

  const resolveMatchSeatAccountId = ({ match, trace, hero }) => {
    const fromMatch = publicAccountIdForHero(match, trace, hero);
    return fromMatch != null ? String(fromMatch) : null;
  };

  const agent = createAgentService({
    traces,
    docs: reviewDocs,
    feedback: feedbackDocs,
    pipeline,
    archive: localReplayAvailability,
    reparseOldTraces: true,
    getMatchDetail,
    getMatchForMode: id => getMatchDetail(id, { modeOnly: true }),
    recent,
    resolveModels: () => models.catalog(),
    resolveWebSearch,
    resolvePlayerHistory: async ({ match, trace, hero, matchId, roleGroup = null }) => {
      // Strictly bind to the seat's verified public account_id from this match (never guess or
      // fall back to local profile when reviewing an anonymous or another player's replay).
      const accountId = resolveMatchSeatAccountId({ match, trace, hero });
      if (!accountId) return null;
      // Filter by current role BEFORE applying the 10-match prompt limit (or return up to the
      // full retained cap when roleGroup is unknown) so cross-role games never crowd out same-role history.
      const summary = await playerHistory.summarize(accountId, {
        excludeMatchId: matchId,
        ...(roleGroup ? { roleGroup } : { limit: MAX_HISTORY_RECORDS_PER_ACCOUNT }),
      });
      return summary.sample_games > 0 ? summary : null;
    },
    onReviewTraceReady: async ({ trace, match, hero, matchId }) => {
      const accountId = resolveMatchSeatAccountId({ match, trace, hero });
      if (!accountId) return;
      const rec = extractMatchHistoryRecord({ trace, match, hero, matchId, accountId });
      if (rec) await playerHistory.recordMatch(accountId, rec);
    },
    now,
    log,
  });
  const agentHandlers = createAgentHandlers({ service: agent });

  // Opt-in background pre-expiration archival scheduler when local `extractorBin` is configured.
  // Disabled by default (never activates in tests unless `config.preArchive === true` or `AGENT_PREARCHIVE_ENABLED=1`).
  const preArchiveEnabled = Boolean(extractorBin) && (config.preArchive === true || env.AGENT_PREARCHIVE_ENABLED === '1');
  const preArchiveDailyMax = Number.isInteger(Number(env.AGENT_PREARCHIVE_DAILY_MAX)) && Number(env.AGENT_PREARCHIVE_DAILY_MAX) > 0
    ? Number(env.AGENT_PREARCHIVE_DAILY_MAX)
    : 25;
  const archiveScheduler = preArchiveEnabled
    ? createArchiveScheduler({
      service: agent,
      recent,
      traces,
      dailyMax: preArchiveDailyMax,
      now,
      log,
    })
    : null;

  // Base handlers (`recent_matches`, `match_scoreboard`, `hero_matchup`, `replay_ask`) with local DSH overrides.
  const baseCoach = createCoachHandlers({
    env: { ...env, DOTA2AI_API_BASE: apiBase },
    fetchImpl: siteFetch,
    surface: 'native_dsh',
    toolPrefix: 'dota2ai_',
  });
  const coach = {
    ...baseCoach,
    // `baseCoach.recent_matches` already calls hosted `/api/agent/players/:account/recent` via `siteFetch`
    // (carrying `X-Dota2ai-Client: dsh` + `X-Dota2ai-Anon`), so the server counts it once without double-pinging.
    match_scoreboard: async (args, signal) => {
      const meta = { hostedHit: false };
      const board = await loadScoreboard(args?.match_id, signal, meta);
      if (!meta.hostedHit) pingTelemetry('tool');
      return createCoachHandlers({
        coach: { scoreboard: async () => board },
        surface: 'native_dsh',
        toolPrefix: 'dota2ai_',
      }).match_scoreboard(args);
    },
    hero_matchup: async (args) => {
      pingTelemetry('tool');
      const brief = matchupBrief(String(args?.hero ?? ''), String(args?.vs ?? ''), { rank: args?.rank ? String(args.rank) : null });
      if (brief.error) throw Object.assign(new Error(brief.error), { code: 'INVALID_INPUT' });
      return { ...brief, lines: { en: matchupLines(brief, 'en'), zh: matchupLines(brief, 'zh'), ru: matchupLines(brief, 'ru'), es: matchupLines(brief, 'es') } };
    },
    wiki_lookup: async (args) => {
      pingTelemetry('tool', normalizeUiLang(args?.lang));
      const out = dispatchWikiQuery(args ?? {}, { env });
      if (out?.error) {
        const code = /missing/.test(out.error)
          ? 'UPSTREAM'
          : /not_found/.test(out.error)
            ? 'NOT_FOUND'
            : 'INVALID_INPUT';
        throw Object.assign(new Error(out.error), { code });
      }
      return out;
    },
    mechanics_lookup: async (args) => {
      pingTelemetry('tool', normalizeUiLang(args?.lang));
      const out = dispatchMechanicsQuery(args ?? {}, { env });
      if (out?.error) {
        const code = /missing/.test(out.error)
          ? 'UPSTREAM'
          : /not_found/.test(out.error)
            ? 'NOT_FOUND'
            : 'INVALID_INPUT';
        throw Object.assign(new Error(out.error), { code });
      }
      return out;
    },
    replay_ask: async (args, signal) => {
      const lang = normalizeUiLang(args?.lang);
      pingTelemetry('chat', lang);
      const question = String(args?.question ?? '').trim();
      if (!question || question.length > 500) throw Object.assign(new Error('Invalid question'), { code: 'INVALID_INPUT' });
      const matchId = normalizeMatchId(args?.match_id);
      if (!matchId) throw Object.assign(new Error(`Not a match id: ${String(args?.match_id ?? '').trim() || '(empty)'}`), { code: 'INVALID_INPUT' });
      await models.refresh();
      const avail = await agent.availability(matchId);
      if (!avail.trace && !avail.degraded_available) {
        if (avail.parse?.status === 'failed' && avail.parse.reason === 'replay_gone') {
          throw Object.assign(
            new Error('Valve\'s replay for this match has expired (>14 days) and OpenDota has no parsed match data for it. Use dota2ai_match_scoreboard, import a local .dem in the DSH dota2.ai panel or Steam replaysDir (with extractorBin configured), or run `dota2ai prepare <matchId> --dem <path>` via CLI.'),
            { code: 'NOT_FOUND', reason: 'replay_gone' },
          );
        }
        throw Object.assign(
          new Error('This match has no parsed replay trace yet. Call dota2ai_replay_review first to parse the Valve replay.'),
          { code: 'NOT_FOUND', reason: 'no_trace' },
        );
      }
      const resolvedHero = resolveHero(avail.heroes, args?.hero);
      if (!resolvedHero) throw Object.assign(new Error(`Hero not in this match: ${args?.hero}`), { code: 'INVALID_INPUT' });
      if (!models.isConfigured()) {
        throw Object.assign(new Error('No model is configured in DSH yet'), { code: 'UPSTREAM' });
      }
      const safeHistory = Array.isArray(args?.history)
        ? args.history
          .filter((h) => h && typeof h.q === 'string' && typeof h.a === 'string')
          .slice(-6)
          .map((h) => ({
            q: h.q.trim().slice(0, 500),
            a: h.a.trim().slice(0, 1500),
            clean: false,
            ...(typeof h.turn_manifest === 'string' && h.turn_manifest.trim() ? { turn_manifest: h.turn_manifest.trim().slice(0, 4096) } : {}),
          }))
          .filter((h) => h.q && h.a)
        : [];
      const out = await agent.chat({
        matchId,
        hero: resolvedHero.hero,
        lang,
        question,
        history: safeHistory,
        ...(typeof args?.coach === 'string' && args.coach.trim() ? { coach: args.coach.trim() } : {}),
        signal,
      });
      if (out.status !== 'ok') throw Object.assign(new Error('Could not answer from the replay right now'), { code: 'UPSTREAM' });
      const isDegraded = Boolean(!avail.trace && avail.degraded_available) || out.source_mode === 'opendota_parsed_only';
      return {
        match_id: Number(matchId),
        hero: resolvedHero.hero,
        lang,
        answer: out.text,
        source: isDegraded ? 'opendota_parsed_only' : 'replay',
        ...(isDegraded ? { source_mode: 'opendota_parsed_only' } : {}),
        surface: 'native_dsh',
        unverified: out.unverified,
        ...(out.turn_manifest ? { turn_manifest: out.turn_manifest } : {}),
        ...(out.usage ? { usage: out.usage } : {}),
        ...('usage_source' in out ? { usage_source: out.usage_source } : {}),
      };
    },
    player_history: async (args) => {
      const lang = normalizeUiLang(args?.lang);
      pingTelemetry('tool', lang);
      let accountId = null;
      if (args?.account != null && String(args.account).trim()) {
        accountId = parseAccount(args.account);
      } else {
        const prof = await getProfile().catch(() => null);
        accountId = normalizeHistoryAccountId(prof?.userState?.primaryAccountId ?? prof?.accountId);
      }
      const roleGroup = args?.role_group === 'core' || args?.role_group === 'support' ? args.role_group : null;
      const heroFilter = typeof args?.hero === 'string' && args.hero.trim() ? args.hero.trim().toLowerCase() : null;
      const limit = Number.isInteger(args?.limit) && args.limit > 0 ? Math.min(args.limit, 50) : 10;
      const summary = await playerHistory.summarize(accountId, {
        roleGroup,
        hero: heroFilter,
        limit,
      });
      return {
        ...summary,
        surface: 'native_dsh',
        ...(accountId ? { panel_route: `/p/${accountId}?lang=${lang}` } : {}),
      };
    },
    player_trends: async (args, signal) => {
      const accountId = parseAccount(args?.account);
      const lang = normalizeUiLang(args?.lang);
      // Hosted `siteFetch('/api/agent/players/:account/recent')` below already counts as a DSH lookup via server middleware.
      const timeoutSig = AbortSignal.timeout(apiTimeoutMs);
      const bounded = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
      let res;
      try {
        res = await siteFetch(`${apiBase}/api/agent/players/${encodeURIComponent(accountId)}/recent`, { signal: bounded });
      } catch (error) {
        if (signal?.aborted) throw Object.assign(new Error('Request cancelled'), { code: 'UPSTREAM', status: 499, cause: error });
        const timedOut = error?.name === 'TimeoutError' || timeoutSig.aborted;
        throw Object.assign(
          new Error(timedOut ? `Timed out reaching ${apiBase}` : `Could not reach ${apiBase}`),
          { code: 'UPSTREAM', status: 502, reason: timedOut ? 'timeout' : 'network_unreachable', cause: error },
        );
      }
      const b = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw Object.assign(new Error(b.error ?? `HTTP ${res.status}`), {
          code: canonicalScoreboardErrorCode(res.status, b.code),
          ...(typeof b.code === 'string' ? { reason: b.code } : {}),
          status: res.status,
          retryAfterSec: b.retryAfterSec,
        });
      }
      const recentMatches = Array.isArray(b?.matches) ? b.matches : [];
      try { archiveScheduler?.scheduleForAccount?.(accountId, { recentMatches }); } catch { /* non-fatal */ }
      const trends = await agent.playerTrends(recentMatches, { signal: bounded });
      return {
        account_id: Number(accountId),
        ...trends,
        surface: 'native_dsh',
        panel_route: `/p/${accountId}?lang=${lang}`,
      };
    },
    player_coach: async (args, signal) => {
      const accountId = parseAccount(args?.account);
      const parsed = parsePlayerCoachBody({
        scope: args?.scope,
        hero: args?.hero,
        question: args?.question,
        lang: args?.lang,
        coach: args?.coach,
        mode: 'diagnosis',
      });
      if (parsed.error) {
        throw Object.assign(new Error(`Invalid player_coach input (${parsed.error})`), { code: 'INVALID_INPUT' });
      }
      pingTelemetry('review', parsed.lang);
      const timeoutSig = AbortSignal.timeout(apiTimeoutMs);
      const bounded = signal ? AbortSignal.any([signal, timeoutSig]) : timeoutSig;
      let res;
      try {
        res = await siteFetch(`${apiBase}/api/agent/players/${encodeURIComponent(accountId)}/recent`, { signal: bounded });
      } catch (error) {
        if (signal?.aborted) throw Object.assign(new Error('Request cancelled'), { code: 'UPSTREAM', status: 499, cause: error });
        const timedOut = error?.name === 'TimeoutError' || timeoutSig.aborted;
        throw Object.assign(
          new Error(timedOut ? `Timed out reaching ${apiBase}` : `Could not reach ${apiBase}`),
          { code: 'UPSTREAM', status: 502, reason: timedOut ? 'timeout' : 'network_unreachable', cause: error },
        );
      }
      const recentBody = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw Object.assign(new Error(recentBody.error ?? `HTTP ${res.status}`), {
          code: canonicalScoreboardErrorCode(res.status, recentBody.code),
          status: res.status,
          retryAfterSec: recentBody.retryAfterSec,
        });
      }
      await models.refresh();
      const localHistory = await loadLocalHistoryForDossier(accountId, {
        recentData: recentBody,
        scope: parsed.scope,
        hero: parsed.hero,
      });
      const out = await agent.playerCoach({
        recentData: recentBody,
        accountId: Number(accountId),
        scope: parsed.scope,
        hero: parsed.hero,
        mode: 'diagnosis',
        lang: parsed.lang,
        ...(parsed.coach ? { coach: parsed.coach } : {}),
        question: parsed.question,
        localHistory,
        signal,
      });
      if (out.status === 'no_standard_matches') {
        return {
          status: 'no_standard_matches',
          account_id: Number(accountId),
          scope: parsed.scope,
          overview: out.dossier?.overview ?? null,
          surface: 'native_dsh',
          panel_route: `/p/${accountId}?lang=${parsed.lang}#player-coach`,
        };
      }
      if (out.status !== 'ok') {
        throw Object.assign(new Error(out.reason ?? 'Player coach could not complete right now'), { code: 'UPSTREAM' });
      }
      return {
        status: 'ready',
        account_id: Number(accountId),
        review: out.review,
        dossier_meta: {
          scope: out.dossier?.scope ?? parsed.scope,
          analyzed_games: out.dossier?.overview?.analyzed_games ?? 0,
          excluded: out.dossier?.overview?.excluded_non_standard ?? null,
          cached_replays: out.dossier?.overview?.replays_parsed ?? 0,
          data_depth: out.dossier?.overview?.data_depth ?? 'summary_only',
          primary_role: out.dossier?.overview?.primary_role ?? null,
        },
        verification: out.verification,
        model: out.model ?? null,
        ...(out.usage ? { usage: out.usage } : {}),
        surface: 'native_dsh',
        panel_route: `/p/${accountId}?lang=${parsed.lang}#player-coach`,
      };
    },
    patch_advisor: async (args, signal) => {
      const body = parseAdvisorBody({ question: args?.question, lang: args?.lang, history: [] });
      if (body.error) {
        throw Object.assign(
          new Error(body.error === 'question_too_long' ? 'question must be at most 500 characters' : 'question is required'),
          { code: 'INVALID_INPUT' },
        );
      }
      await models.refresh();
      const complete = models.defaultComplete();
      if (!complete) {
        throw Object.assign(new Error('No model is configured in DSH yet'), { code: 'UPSTREAM' });
      }
      pingTelemetry('patch', body.lang);
      const out = await runAdvisor({
        complete,
        lang: body.lang,
        question: body.question,
        history: [],
        signal,
      });
      if (out?.status !== 'ok') {
        throw Object.assign(new Error('Patch advisor could not answer right now'), { code: 'UPSTREAM' });
      }
      return {
        status: 'ok',
        lang: body.lang,
        question: body.question,
        answer: out.text,
        unverified: out.unverified ?? [],
        ...(out.usage ? { usage: out.usage } : {}),
        ...('usage_source' in out ? { usage_source: out.usage_source } : {}),
        surface: 'native_dsh',
        panel_route: `/patch?lang=${body.lang}`,
      };
    },
    pve_coach: async (args, signal) => {
      const lang = normalizeUiLang(args?.lang);
      const rawMatchId = args?.match_id != null && String(args.match_id).trim() !== ''
        ? String(args.match_id).trim()
        : null;
      const matchId = rawMatchId ? normalizeMatchId(rawMatchId) : null;
      if (rawMatchId && !matchId) {
        throw Object.assign(new Error('match_id must be a valid Dota 2 match ID'), { code: 'INVALID_INPUT' });
      }
      const mode = matchId || args?.stage || args?.notes ? 'review' : 'ask';
      let heroKey = null;
      if (args?.hero != null && String(args.hero).trim() !== '') {
        heroKey = resolveMidwayHero(args.hero, null);
        if (!heroKey) {
          throw Object.assign(new Error('hero must be one of the 31 Midway of Madness heroes'), { code: 'INVALID_INPUT' });
        }
      } else if (matchId) {
        const inspected = await midway.readMatch(matchId, lang, { signal, souvenirs: false }).catch(() => null);
        if (inspected && !inspected.error && Array.isArray(inspected.match?.players) && inspected.match.players.length === 4) {
          return {
            status: 'pick_hero',
            match_id: Number(matchId),
            lang,
            heroes: inspected.match.players.map((p) => p.hero),
            surface: 'native_dsh',
            panel_route: `/pve?tab=review&match=${encodeURIComponent(matchId)}&lang=${lang}`,
          };
        }
        heroKey = 'sniper';
      } else {
        heroKey = 'sniper';
      }

      const MIDWAY_DSH_LABELS = lazyDataJson('midway/tool_labels.json');
      const BOSS_STAGES = MIDWAY_DSH_LABELS.dshBossStages;
      const BOSS_LABELS = MIDWAY_DSH_LABELS.dshBossLabels;
      const rawBoss = args?.boss != null && String(args.boss).trim() !== '' ? String(args.boss).trim() : null;
      if (rawBoss && !Object.hasOwn(BOSS_LABELS, rawBoss)) {
        throw Object.assign(new Error('boss must be a valid Midway of Madness boss'), { code: 'INVALID_INPUT' });
      }

      const defaultReviewQ = MIDWAY_DSH_LABELS.dshDefaultReviewQ[lang] ?? MIDWAY_DSH_LABELS.dshDefaultReviewQ.en;
      const baseQuestion = typeof args?.question === 'string' && args.question.trim()
        ? args.question.trim()
        : (mode === 'review' ? defaultReviewQ : '');
      if (!baseQuestion) {
        throw Object.assign(new Error('question is required'), { code: 'INVALID_INPUT' });
      }
      const EXCHANGE_GOAL_LABELS = MIDWAY_DSH_LABELS.dshGoalLabels;
      let choice;
      if (args?.points != null) {
        if (!Number.isInteger(args.points) || args.points < 0 || args.points > 146) {
          throw Object.assign(new Error('points must be an integer between 0 and 146'), { code: 'INVALID_INPUT' });
        }
        const goal = typeof args?.goal === 'string' && args.goal.trim() ? args.goal.trim() : 'balanced';
        if (!Object.hasOwn(EXCHANGE_GOAL_LABELS, goal)) {
          throw Object.assign(new Error('goal must be one of balanced, lives, attack, spells, shop, fortune'), { code: 'INVALID_INPUT' });
        }
        choice = { points: args.points, goal };
      }

      let squad;
      if (Array.isArray(args?.squad) && args.squad.length > 0) {
        squad = [...new Set(args.squad.map((s) => resolveMidwayHero(s, null)).filter((k) => k && k !== heroKey))].slice(0, 3);
      }

      // Forward boss focus in ask mode (and Cogliacci), plus Strange Exchange budget & manual-review teammates in review mode
      // (since parseMidwayBody only keeps choice/squad in ask mode).
      const bossLabel = rawBoss ? (BOSS_LABELS[rawBoss][lang] ?? BOSS_LABELS[rawBoss].en) : null;
      const shouldPrefixBoss = Boolean(
        bossLabel
        && (mode === 'ask' || rawBoss === 'cogliacci')
        && !baseQuestion.toLowerCase().includes(bossLabel.toLowerCase())
        && !baseQuestion.toLowerCase().includes(rawBoss.replace('_', ' ')),
      );
      const prefixes = [];
      if (shouldPrefixBoss) prefixes.push(bossLabel);
      if (mode === 'review' && !matchId && squad?.length) {
        const names = squad.map((k) => nameOf(book.heroFor(k), lang) ?? k).join(', ');
        const squadText = {
          en: `Teammates: ${names}`,
          zh: `队友：${names}`,
          ru: `Союзники: ${names}`,
          es: `Compañeros: ${names}`,
        }[lang];
        prefixes.push(squadText);
      }
      if (mode === 'review' && choice) {
        const gLabel = EXCHANGE_GOAL_LABELS[choice.goal][lang] ?? choice.goal;
        const ptsText = {
          en: `Strange Exchange ${choice.points} points (${gLabel})`,
          zh: `局外点数 ${choice.points} 点（${gLabel}）`,
          ru: `Обмен диковин: ${choice.points} очк. (${gLabel})`,
          es: `Intercambio: ${choice.points} puntos (${gLabel})`,
        }[lang];
        prefixes.push(ptsText);
      }
      const question = prefixes.length > 0
        ? `${prefixes.join(' · ')} · ${baseQuestion}`.slice(0, 600)
        : baseQuestion;

      const normalizeMidwayTraceState = (raw) => {
        if (!raw || typeof raw !== 'object') return null;
        const status = raw.trace ? 'ready' : (raw.parse?.status ?? raw.status ?? 'none');
        const stage = status === 'running' ? (raw.parse?.stage ?? raw.stage ?? null) : null;
        return { status, stage };
      };
      let traceInfo = null;
      if (matchId) {
        try {
          traceInfo = normalizeMidwayTraceState(await agent.midwayTraceState(matchId));
          if (args?.parse_dem === true && traceInfo?.status !== 'ready' && traceInfo?.status !== 'running') {
            const started = await agent.prepareMidway(matchId);
            if (started) {
              const nextStatus = started.status ?? traceInfo?.status ?? 'none';
              traceInfo = {
                status: nextStatus,
                stage: nextStatus === 'running' ? (started.stage ?? traceInfo?.stage ?? null) : null,
              };
            }
          }
        } catch { /* non-fatal: continue with scoreboard/notes */ }
      }

      const effectiveStage = typeof args?.stage === 'string'
        ? args.stage
        : (rawBoss === 'cogliacci' ? 'finale' : (rawBoss && BOSS_STAGES[rawBoss] ? BOSS_STAGES[rawBoss] : null));
      const runBoss = rawBoss && BOSS_STAGES[rawBoss] && BOSS_STAGES[rawBoss] === effectiveStage ? rawBoss : null;

      const body = midway.parse({
        lang,
        mode,
        hero: heroKey,
        question,
        ...(typeof args?.coach === 'string' && args.coach.trim() ? { coach: args.coach.trim() } : {}),
        ...(squad?.length ? { squad } : {}),
        ...(choice ? { choice } : {}),
        ...(mode === 'review' ? {
          run: {
            id: matchId,
            notes: typeof args?.notes === 'string' ? args.notes.trim() : '',
            stage: effectiveStage,
            ...(runBoss ? { boss: runBoss } : {}),
          },
        } : {}),
      });
      if (body.error) {
        throw Object.assign(new Error(`invalid Midway PvE request (${body.error})`), { code: 'INVALID_INPUT' });
      }

      await models.refresh();
      const complete = models.defaultComplete();
      if (!complete) {
        throw Object.assign(new Error('No model is configured in DSH yet'), { code: 'UPSTREAM' });
      }
      pingTelemetry('tool', body.lang);
      const out = await midway.answer({ body, complete, signal });
      if (out?.status !== 'ok') {
        throw Object.assign(new Error('Midway PvE coach could not answer right now'), { code: 'UPSTREAM' });
      }
      return {
        status: 'ok',
        mode: body.mode,
        lang: body.lang,
        hero: body.hero,
        ...(matchId ? { match_id: Number(matchId) } : {}),
        ...(traceInfo ? { trace_status: traceInfo.status ?? null, trace_stage: traceInfo.stage ?? null } : {}),
        question: body.question,
        answer: out.text,
        evidence: out.evidence ?? [],
        tool_calls: (out.tool_calls ?? []).map((t) => ({ name: t.name, args: t.args })),
        unverified: out.unverified ?? [],
        ...(out.usage ? { usage: out.usage } : {}),
        surface: 'native_dsh',
        panel_route: matchId
          ? `/pve?tab=review&match=${encodeURIComponent(matchId)}&hero=${encodeURIComponent(body.hero)}&lang=${body.lang}`
          : `/pve?tab=ask&hero=${encodeURIComponent(body.hero)}&lang=${body.lang}`,
      };
    },
  };

  /**
   * A finished review here was written by the user's own model and is kept on this machine: the public
   * dota2.ai page does not have it (and asking for it there would spend the site's model). Say where it is read
   * instead — the dota2.ai panel's route for it — and never hand out the public link.
   */
  const localReview = (out) => {
    if (out?.status !== 'ready') return out;
    const { url: _public, ...rest } = out;
    const staleHint = out.stale_version && out.refresh_failed && typeof out.refresh_failed === 'object'
      ? ` Updating this cached${Number.isInteger(out.prompt_version) ? ` v${out.prompt_version}` : ''} review${Number.isInteger(out.latest_prompt_version) ? ` to v${out.latest_prompt_version}` : ''} failed${out.refresh_failed.reason ? ` (${out.refresh_failed.reason})` : ''}; returning the saved review instead. Call dota2ai_replay_review with refresh: true and retry: true only if the user explicitly wants to retry regenerating it (this counts as a new start).`
      : out.stale_version && Number.isInteger(out.prompt_version)
        ? ` This cached review was written under coach v${out.prompt_version}${Number.isInteger(out.latest_prompt_version) ? ` (latest is v${out.latest_prompt_version})` : ''}; call dota2ai_replay_review with refresh: true only if the user explicitly wants to regenerate it.`
        : '';
    return {
      ...rest,
      surface: 'native_dsh',
      cache_scope: 'dsh_local',
      panel_route: `/r/${out.match_id}?hero=${encodeURIComponent(out.hero)}&lang=${out.lang}`,
      note: `Times and numbers were checked against the replay. Quote them as given and say what the review cannot see (blind_spots). It was written on the user's own DSH model and is kept on this machine (local private DSH cache, separate from the public dota2.ai web cache; replay traces can be reused, while local reviews are never auto-published): point them to the dota2.ai panel in the DSH sidebar (the tool card's button opens it at panel_route), which has every piece of evidence and a coach to ask. The public dota2.ai link would not show this review.${staleHint}`,
    };
  };

  // Local `replay_review` tool handler backed by our local `AgentService` + DSH host model!
  const replay = {
    async review(args, { signal } = {}) {
      signal?.throwIfAborted?.();
      await models.refresh();
      signal?.throwIfAborted?.();
      return localReview(await replayReview({
        surface: 'native_dsh',
        toolName: 'dota2ai_replay_review',
        coachToolName: 'dota2ai_match_scoreboard',
        read: () => ({ ok: true }),
        validMatch: (id) => MATCH_ID.test(String(id)),
        availability: (id) => agent.availability(String(id)),
        status: (id, hero, lang) => agent.status(String(id), hero, normalizeUiLang(lang), null),
        lastFailure: (id, hero, lang) => agent.lastFailure(String(id), hero, normalizeUiLang(lang), null),
        prepare: async (id) => {
          signal?.throwIfAborted?.();
          const matchId = String(id);
          const out = await agent.prepare(matchId);
          if (out.status === 'running' && prepareGraceMs > 0) {
            const deadline = Date.now() + prepareGraceMs;
            const pending = inFlightParse.get(matchId);
            if (pending) {
              let timer;
              let onAbort;
              try {
                await Promise.race([
                  pending.then(() => true, () => true),
                  new Promise((r) => {
                    timer = setTimeout(() => r(false), Math.max(0, deadline - Date.now()));
                    timer.unref?.();
                  }),
                  ...(signal
                    ? [new Promise((r) => {
                        if (signal.aborted) { r(false); return; }
                        onAbort = () => r(false);
                        signal.addEventListener('abort', onAbort, { once: true });
                      })]
                    : []),
                ]);
              } finally {
                clearTimeout(timer);
                if (signal && onAbort) signal.removeEventListener('abort', onAbort);
              }
              signal?.throwIfAborted?.();
            }
            let after = await agent.availability(matchId);
            while (!after.trace && after.parse?.status === 'running' && Date.now() < deadline && !signal?.aborted) {
              await new Promise((r) => {
                let onAbort;
                const done = () => {
                  clearTimeout(t);
                  if (signal && onAbort) signal.removeEventListener('abort', onAbort);
                  r();
                };
                const t = setTimeout(done, Math.min(10, Math.max(1, deadline - Date.now())));
                t.unref?.();
                if (signal) {
                  if (signal.aborted) { done(); return; }
                  onAbort = done;
                  signal.addEventListener('abort', onAbort, { once: true });
                }
              });
              if (signal?.aborted) break;
              after = await agent.availability(matchId);
            }
            signal?.throwIfAborted?.();
            if (after.trace) return { status: 200, body: { status: 'ready' } };
            if (after.parse?.status === 'failed') return { status: 200, body: after.parse };
            if (after.parse?.status === 'running') return { status: 202, body: after.parse };
          }
          return { status: out.status === 'running' ? 202 : out.status === 'unavailable' ? 503 : 200, body: out };
        },
        start: async (id, hero, lang, opts) => {
          signal?.throwIfAborted?.();
          const normLang = normalizeUiLang(lang);
          pingTelemetry('review', normLang);
          const out = await agent.start(String(id), hero, normLang, opts?.refresh ? { refresh: true } : undefined);
          return { status: out.status === 'running' ? 202 : out.status === 'unavailable' ? 503 : 200, body: out };
        },
      }, args));
    },
  };

  let recordings;
  /**
   * Handle a non-streaming `/api/*` request from the DSH standalone UI (`runtimeFetch`).
   * Returns `{ status: number, body: unknown, retryAfterSec?: number }`.
   */
  async function handleRequest({ method = 'GET', url: rawUrl, body: rawBody = null }, signal, caller) {
    const u = new URL(rawUrl, 'http://dota2ai.local');
    const path = u.pathname;
    const m = method.toUpperCase();
    const parseBody = () => {
      if (rawBody == null || rawBody === '') return {};
      if (typeof rawBody === 'object') return rawBody;
      try { return JSON.parse(String(rawBody)); } catch { return {}; }
    };

    const boundedSignal = (ms = apiTimeoutMs) => {
      const t = AbortSignal.timeout(ms);
      return signal ? AbortSignal.any([signal, t]) : t;
    };

    const readHosted = async route => {
      try {
        const res = await siteFetch(apiBase + route, { signal: boundedSignal(), redirect: 'error' });
        return res.ok ? await res.json() : null;
      } catch {
        signal?.throwIfAborted();
        return null;
      }
    };

    try {
      const queryObj = () => Object.fromEntries(u.searchParams.entries());
      const reply = (r) => ({ status: r.status, body: r.body, ...(r.retryAfterSec ? { retryAfterSec: r.retryAfterSec } : {}) });
      // --- /api/agent/* (shared contract via lib/agent/httpContract.js) ---
      let match;
      if (m === 'GET' && path === '/api/agent/matchup') {
        return reply(agentHandlers.matchup(queryObj()));
      }
      if (m === 'GET' && path === '/api/agent/wiki') {
        return reply(agentHandlers.wiki(queryObj(), { env }));
      }
      if (m === 'GET' && path === '/api/agent/mechanics') {
        return reply(agentHandlers.mechanics(queryObj(), { env }));
      }
      if (m === 'GET' && path === '/api/agent/players/resolve') {
        const res = await siteFetch(`${apiBase}/api/agent/players/resolve${u.search}`, { signal: boundedSignal() });
        const b = await res.json().catch(() => ({}));
        return { status: res.status, body: b, retryAfterSec: b.retryAfterSec };
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/players\/([^/]+)\/profile$/))) {
        const accountId = decodeURIComponent(match[1]);
        const res = await siteFetch(`${apiBase}/api/agent/players/${encodeURIComponent(accountId)}/profile`, { signal: boundedSignal() });
        const b = await res.json().catch(() => ({}));
        if (res.ok) {
          try { archiveScheduler?.scheduleForAccount?.(accountId); } catch { /* non-fatal */ }
        }
        return { status: res.status, body: b, retryAfterSec: b.retryAfterSec };
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/players\/([^/]+)\/recent$/))) {
        const accountId = decodeURIComponent(match[1]);
        const res = await siteFetch(`${apiBase}/api/agent/players/${encodeURIComponent(accountId)}/recent`, { signal: boundedSignal() });
        const b = await res.json().catch(() => ({}));
        return { status: res.status, body: b, retryAfterSec: b.retryAfterSec };
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/players\/([^/]+)\/trends$/))) {
        const accountId = decodeURIComponent(match[1]);
        if (!/^[1-9]\d{0,9}$/.test(accountId) || Number(accountId) > 2 ** 32 - 1) {
          return { status: 400, body: { code: 'invalid_account', error: 'Not a Steam friend code' } };
        }
        const sig = boundedSignal();
        const res = await siteFetch(`${apiBase}/api/agent/players/${encodeURIComponent(accountId)}/recent`, { signal: sig });
        const b = await res.json().catch(() => ({}));
        if (!res.ok) return { status: res.status, body: b, retryAfterSec: b.retryAfterSec };
        const recentMatches = Array.isArray(b?.matches) ? b.matches : [];
        try { archiveScheduler?.scheduleForAccount?.(accountId, { recentMatches }); } catch { /* non-fatal */ }
        const trends = await agent.playerTrends(recentMatches, { signal: sig });
        return { status: 200, body: { account_id: Number(accountId), ...trends } };
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/players\/([^/]+)\/dossier$/))) {
        const accountId = decodeURIComponent(match[1]);
        if (!/^[1-9]\d{0,9}$/.test(accountId) || Number(accountId) > 2 ** 32 - 1) {
          return { status: 400, body: { code: 'invalid_account', error: 'Not a Steam friend code' } };
        }
        const qObj = queryObj();
        const scopeRes = parsePlayerScope(qObj.scope);
        if (!scopeRes.ok) return { status: 400, body: { code: scopeRes.error, error: 'scope must be standard or ranked' } };
        const heroRes = parsePlayerHeroFilter(qObj.hero);
        if (!heroRes.ok) return { status: 400, body: { code: heroRes.error, error: 'Invalid hero filter' } };
        const sig = boundedSignal();
        const res = await siteFetch(`${apiBase}/api/agent/players/${encodeURIComponent(accountId)}/recent`, { signal: sig });
        const b = await res.json().catch(() => ({}));
        if (!res.ok) return { status: res.status, body: b, retryAfterSec: b.retryAfterSec };
        const localHistory = await loadLocalHistoryForDossier(accountId, {
          recentData: b,
          scope: scopeRes.value,
          hero: heroRes.value,
        });
        const dossier = await agent.playerDossier(b, {
          accountId: Number(accountId),
          scope: scopeRes.value,
          hero: heroRes.value,
          localHistory,
          signal: sig,
        });
        return { status: 200, body: dossier };
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/([^/]+)$/))) {
        const id = decodeURIComponent(match[1]);
        if (MATCH_ID.test(id)) await models.refresh();
        const availRes = reply(await agentHandlers.availability(id));
        const activeLocal = inFlightLocalImport.get(id);
        let availBody = availRes.body;
        if (availRes.status === 200 && availBody && typeof availBody === 'object') {
          // availability already looked up the match. Successful reads came from
          // disk or populated matchMemo. A missing trace alone is normal in PvP.
          if (!availBody.trace && availBody.review_supported !== false && !matchMemo.has(id)
              && !await cachedRaw(id)) {
            const h = await readHosted(`/api/agent/${id}`);
            if (h?.midway_match_id === id && h.review_supported === false && h.match_type === 'pve') {
              const players = Array.isArray(h.midway_players) ? h.midway_players
                .filter(p => Number.isInteger(p?.slot) && typeof p.hero === 'string' && book.heroFor(p.hero))
                .map(({ slot, hero }) => ({ slot, hero })) : [];
              availBody = {
                ...availBody, review_supported: false, can_parse: false, match_type: 'pve',
                midway_match_id: id, unsupported_reason: 'pve_not_supported',
                ...(players.length ? { midway_players: players } : {}),
              };
            }
          }
          const patch = {
            ...(extractorBin ? { can_import_local_dem: true } : {}),
            ...(activeLocal && !availBody.trace
              ? { parse: { status: 'running', stage: activeLocal.stage } }
              : {}),
          };
          if (Object.keys(patch).length > 0 || availBody !== availRes.body) {
            return { ...availRes, body: { ...availBody, ...patch } };
          }
        }
        return availRes;
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/([^/]+)\/scoreboard$/))) {
        const id = decodeURIComponent(match[1]);
        if (!MATCH_ID.test(id)) return { status: 400, body: { code: 'invalid_match_id', error: 'Invalid match ID' } };
        return { status: 200, body: await loadScoreboard(id, signal) };
      }
      if (m === 'POST' && (match = path.match(/^\/api\/agent\/([^/]+)\/prepare$/))) {
        return reply(await agentHandlers.prepare(decodeURIComponent(match[1])));
      }
      if ((match = path.match(/^\/api\/agent\/([^/]+)\/review$/))) {
        const id = decodeURIComponent(match[1]);
        if (MATCH_ID.test(id)) await models.refresh();
        if (m === 'GET') return reply(await agentHandlers.reviewStatus(id, queryObj()));
        if (m === 'POST') {
          const body = parseBody();
          pingTelemetry('review', normalizeUiLang(body?.lang));
          return reply(await agentHandlers.reviewStart(id, body));
        }
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/([^/]+)\/evidence$/))) {
        const id = decodeURIComponent(match[1]);
        const query = queryObj();
        if (MATCH_ID.test(id) && query.model != null && query.model !== '') await models.refresh();
        return reply(await agentHandlers.evidence(id, query));
      }
      if (m === 'POST' && (match = path.match(/^\/api\/agent\/(\d{8,12})\/recording$/))) {
        const file = './recordings/index.js';
        recordings ??= import(file).then(m => m.recordingService({ config, env, agent }));
        return (await recordings).request(match[1], parseBody(), caller, boundedSignal(12000));
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/([^/]+)\/cases$/))) {
        return reply(await agentHandlers.cases(decodeURIComponent(match[1]),queryObj()));
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/([^/]+)\/playback$/))) {
        return reply(await agentHandlers.playback(decodeURIComponent(match[1]), queryObj()));
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/([^/]+)\/moment$/))) {
        return reply(await agentHandlers.moment(decodeURIComponent(match[1]), queryObj()));
      }
      if (m === 'GET' && (match = path.match(/^\/api\/agent\/([^/]+)\/track$/))) {
        return reply(await agentHandlers.track(decodeURIComponent(match[1]), queryObj()));
      }
      if (m === 'POST' && (match = path.match(/^\/api\/agent\/([^/]+)\/feedback$/))) {
        return reply(await agentHandlers.feedback(decodeURIComponent(match[1]), parseBody()));
      }
      if ((match = path.match(/^\/api\/agent\/([^/]+)\/team-audit$/))) {
        const id = decodeURIComponent(match[1]);
        if (MATCH_ID.test(id)) await models.refresh();
        if (m === 'GET') return reply(await agentHandlers.teamAuditStatus(id, queryObj()));
        if (m === 'POST') {
          const body = parseBody();
          pingTelemetry('review', normalizeUiLang(body?.lang));
          return reply(await agentHandlers.teamAuditStart(id, body, { signal }));
        }
      }

      if (m === 'GET' && (match = path.match(/^\/api\/pve\/guide\/([a-z_]+)$/))) {
        const parsedGuide = midway.parseGuide({ hero: match[1], lang: u.searchParams.get('lang') });
        if (parsedGuide.error) return { status: 404, body: { code: parsedGuide.error } };
        const hit = await midway.readCachedGuide(parsedGuide);
        return hit ? { status: 200, body: { status: 'hit', guide: hit } } : { status: 200, body: { status: 'miss' } };
      }
      if ((m === 'GET' || m === 'POST') && (match = path.match(/^\/api\/pve\/updates\/([a-z_]+)$/))) {
        const data = await midway.updates(match[1], u.searchParams.get('lang'), { discover: m === 'POST' });
        return data ? { status: 200, body: data } : { status: 404, body: { code: 'unknown_hero' } };
      }
      if (m === 'GET' && (match = path.match(/^\/api\/pve\/matches\/(\d+)$/))) {
        const result = await midway.readMatchWithTrace(match[1], u.searchParams.get('lang'), {
          signal, souvenirs: u.searchParams.get('souvenirs') === '1', hero: u.searchParams.get('hero'),
        });
        if (!result.error) return { status: 200, body: result.match };
        if (result.error === 'match_unavailable') {
          const params = new URLSearchParams({ lang: normalizeUiLang(u.searchParams.get('lang')) });
          const hero = u.searchParams.get('hero');
          if (hero && book.heroFor(hero)) params.set('hero', hero);
          if (u.searchParams.get('souvenirs') === '1') params.set('souvenirs', '1');
          const detail = await readHosted(`/api/pve/matches/${match[1]}?${params}`);
          if (detail?.id === match[1] && Array.isArray(detail.players)) {
            const local = await midway.readTraceSummary(match[1], hero, params.get('lang'));
            return { status: 200, body: { ...detail, replay_trace: local.data } };
          }
        }
        const status = result.error === 'invalid_match' ? 400 : result.error === 'not_midway' ? 422 : 502;
        return { status, body: { code: result.error } };
      }
      if (m === 'GET' && (match = path.match(/^\/api\/pve\/matches\/(\d+)\/trace$/))) {
        const result = await midway.readTraceSummary(match[1], u.searchParams.get('hero'), u.searchParams.get('lang'));
        if (result.error) return { status: 400, body: { code: result.error } };
        return { status: 200, body: result.data };
      }
      if (m === 'POST' && (match = path.match(/^\/api\/pve\/matches\/(\d+)\/prepare$/))) {
        const body = parseBody();
        const result = await midway.prepareTrace(match[1], body?.lang ?? u.searchParams.get('lang'), { signal });
        if (result.error) {
          const status = result.error === 'invalid_match' ? 400 : result.error === 'not_midway' ? 422 : 502;
          return { status, body: { code: result.error } };
        }
        return { status: result.data?.status === 'unavailable' ? 503 : 200, body: result.data };
      }
      // --- /api/patch/* ---
      if (m === 'GET' && path === '/api/patch') {
        await models.refresh();
        const out = runPatchTool('patch_overview', {}, { lang: normalizeUiLang(u.searchParams.get('lang')) });
        const { tool: _tool, ...rest } = out;
        return { status: 200, body: { ...rest, advisor: models.isConfigured() } };
      }
      if (m === 'GET' && path === '/api/patch/news') {
        const res = await siteFetch(`${apiBase}/api/patch/news`, { signal: boundedSignal() });
        if (!res.ok) return { status: res.status, body: { code: 'patch_news_unavailable' } };
        return { status: 200, body: await res.json() };
      }

      return { status: 404, body: { code: 'not_found', error: `Unknown route ${path}` } };
    } catch (error) {
      const status = Number.isInteger(error?.status) ? error.status : 502;
      return {
        status,
        body: {
          code: error?.code ?? 'upstream',
          ...(typeof error?.reason === 'string' ? { reason: error.reason } : {}),
          error: error?.message ?? 'Request failed',
          ...(error?.retryAfterSec ? { retryAfterSec: error.retryAfterSec } : {}),
        },
        ...(error?.retryAfterSec ? { retryAfterSec: error.retryAfterSec } : {}),
      };
    }
  }

  /**
   * Handle a streaming SSE `/api/*` request (`/api/agent/:id/chat`, `/api/patch/chat`).
   * Yields JSON frame objects (`{ step }`, `{ text, unverified? }`, `{ error }`, `{ done: true }`).
   */
  async function* handleStream({ url: rawUrl, body: rawBody = null }, signal) {
    const u = new URL(rawUrl, 'http://dota2ai.local');
    const path = u.pathname;
    let parsed = {};
    try { parsed = typeof rawBody === 'string' ? JSON.parse(rawBody) : (rawBody ?? {}); } catch { parsed = {}; }

    async function* runWithSteps(runner) {
      const queue = [];
      let wake = null;
      let finished = false;
      let outcome = null;
      let thrown = null;

      const push = (frame) => {
        queue.push(frame);
        if (wake) { const w = wake; wake = null; w(); }
      };

      const task = runner(push)
        .then((res) => { outcome = res; })
        .catch((err) => { thrown = err; })
        .finally(() => {
          finished = true;
          if (wake) { const w = wake; wake = null; w(); }
        });

      while (!finished || queue.length > 0) {
        while (queue.length > 0) yield queue.shift();
        if (!finished) await new Promise((r) => { wake = r; });
      }
      await task;
      if (thrown) throw thrown;
      return outcome;
    }

    let match;
    if ((match = path.match(/^\/api\/agent\/players\/([^/]+)\/coach$/))) {
      const accountId = decodeURIComponent(match[1]);
      if (!/^[1-9]\d{0,9}$/.test(accountId) || Number(accountId) > 2 ** 32 - 1) {
        yield { error: 'invalid_account' };
        yield { done: true };
        return;
      }
      await models.refresh();
      const body = parsePlayerCoachBody(parsed);
      if (body.error) {
        yield { error: body.error };
        yield { done: true };
        return;
      }
      const resolvedModel = modelOfRequest(agent, body.model);
      if (resolvedModel === false) {
        yield { error: 'invalid_model' };
        yield { done: true };
        return;
      }
      pingTelemetry('review', body.lang);
      try {
        const recentTimeout = AbortSignal.timeout(apiTimeoutMs);
        const recentSignal = signal ? AbortSignal.any([signal, recentTimeout]) : recentTimeout;
        const res = await siteFetch(`${apiBase}/api/agent/players/${encodeURIComponent(accountId)}/recent`, { signal: recentSignal });
        const recentBody = await res.json().catch(() => ({}));
        if (!res.ok) {
          yield { error: recentBody.code || 'upstream' };
          yield { done: true };
          return;
        }
        const localHistory = await loadLocalHistoryForDossier(accountId, {
          recentData: recentBody,
          scope: body.scope,
          hero: body.hero,
        });
        const bundle = await agent.playerDossierBundle(recentBody, {
          accountId: Number(accountId),
          scope: body.scope,
          hero: body.hero,
          localHistory,
          enrichDetailFallback: true,
          prepareForInspection: (id) => agentHandlers.prepare(id),
          signal,
        });
        const dossier = bundle?.dossier ?? null;
        if (!dossier?.matches?.length) {
          yield { error: 'no_standard_matches' };
          yield { done: true };
          return;
        }
        const cachedReplaysCount = dossier.overview?.replays_parsed ?? 0;
        yield {
          step: {
            tool: 'player_dossier',
            args: {
              scope: body.scope,
              analyzed_games: dossier.overview.analyzed_games,
              cached_replays: cachedReplaysCount,
              data_depth: dossier.overview.data_depth,
            },
          },
        };
        let out;
        for await (const frame of runWithSteps(async (push) => {
          out = await agent.playerCoach({
            dossier,
            replayEntries: bundle.replayEntries,
            detailEntries: bundle.detailEntries,
            replayMetaById: bundle.replayMetaById,
            loadTrace: bundle.loadTrace,
            scope: body.scope,
            hero: body.hero,
            mode: body.mode,
            lang: body.lang,
            ...(body.coach ? { coach: body.coach } : {}),
            question: body.question,
            history: body.history,
            diagnosis: body.diagnosis,
            model: resolvedModel,
            onStep: (step) => push({ step }),
            signal,
          });
        })) {
          yield frame;
        }
        if (out?.status === 'ok') {
          if (out.mode === 'ask') {
            yield { status: 'ok', mode: 'ask', text: out.text, unverified: out.unverified ?? [], model: out.model ?? null };
          } else {
            yield {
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
            };
          }
        } else {
          yield { error: out?.reason ?? out?.status ?? 'failed' };
        }
      } catch (error) {
        if (!signal?.aborted) {
          logStreamError('player_coach', error);
          yield { error: 'failed' };
        }
      }
      yield { done: true };
      return;
    }

    if ((match = path.match(/^\/api\/agent\/([^/]+)\/chat$/))) {
      const id = decodeURIComponent(match[1]);
      if (!MATCH_ID.test(id)) {
        yield { error: 'invalid_input' };
        yield { done: true };
        return;
      }
      await models.refresh();
      const body = parseChatRequest(agent, parsed);
      if (body.error) {
        yield { error: body.error.body?.code || 'invalid_input' };
        yield { done: true };
        return;
      }
      const { model } = body;
      const avail = await agent.availability(id);
      const cannot = chatPreconditionError(avail, body.hero);
      if (cannot) {
        yield { error: cannot };
        yield { done: true };
        return;
      }
      let sentDelta = false;
      pingTelemetry('chat', body.lang);
      try {
        let out;
        for await (const frame of runWithSteps(async (push) => {
          out = await agent.chat({
            matchId: id,
            hero: body.hero,
            lang: body.lang,
            ...(body.coach ? { coach: body.coach } : {}),
            model,
            question: body.question,
            ...(body.playhead ? { playhead: body.playhead } : {}),
            history: body.history,
            signal,
            onEvent: (e) => {
              if (e.type === 'tool_start') push({ step: { tool: e.name, args: e.args } });
              else if (e.type === 'text_delta' && typeof e.delta === 'string' && e.delta) { sentDelta = true; push({ delta: e.delta }); }
              else if (e.type === 'text_reset' && sentDelta) { sentDelta = false; push({ replace_text: '' }); }
            },
          });
        })) {
          yield frame;
        }
        if (out?.status === 'ok') {
          const manifestField = { ...(out.turn_manifest ? { turn_manifest: out.turn_manifest } : {}),
            ...(parsed?.resolve_replay_time === true && out.replay_time != null ? { replay_time: out.replay_time } : {}) };
          if (sentDelta) {
            if (!out.stream_matches) yield { replace_text: out.text, ...(out.unverified?.length ? { unverified: out.unverified } : {}), ...manifestField };
            else if (Object.keys(manifestField).length) yield manifestField;
          } else {
            yield { text: out.text, ...(out.unverified?.length ? { unverified: out.unverified } : {}), ...manifestField };
          }
        } else {
          if (sentDelta) yield { replace_text: '' };
          yield { error: out?.status ?? 'failed' };
        }
      } catch (error) {
        if (!signal?.aborted) {
          logStreamError('chat', error);
          if (sentDelta) yield { replace_text: '' };
          yield { error: 'failed' };
        }
      }
      yield { done: true };
      return;
    }

    if ((match = path.match(/^\/api\/agent\/([^/]+)\/team-audit\/stream$/))) {
      const id = decodeURIComponent(match[1]);
      if (!MATCH_ID.test(id)) {
        yield { error: 'invalid_input' };
        yield { done: true };
        return;
      }
      await models.refresh();
      try {
        let out;
        for await (const frame of runWithSteps(async (push) => {
          out = await agentHandlers.teamAuditStart(id, parsed, {
            signal,
            onEvent: (e) => {
              if (e?.type === 'tool_start') push({ step: { tool: e.name, args: e.args } });
            },
          });
        })) {
          yield frame;
        }
        if (out?.status === 200 && out.body?.status === 'ready') {
          yield out.body;
        } else if (out?.body?.status === 'winner_unknown' || out?.body?.status === 'no_trace') {
          yield { status: out.body.status };
        } else {
          yield {
            error: out?.body?.code ?? out?.body?.reason ?? out?.body?.status ?? 'failed',
            ...(out?.body?.retry_in_sec ? { retry_in_sec: out.body.retry_in_sec } : {}),
          };
        }
      } catch (error) {
        if (!signal?.aborted) {
          logStreamError('team_audit', error);
          yield { error: 'failed' };
        }
      }
      yield { done: true };
      return;
    }

    if (path === '/api/pve/guide' || path === '/api/pve/chat') {
      const isGuide = path === '/api/pve/guide';
      const body = isGuide ? midway.parseGuide(parsed) : midway.parse(parsed);
      if (body.error) {
        yield { error: body.error };
        yield { done: true };
        return;
      }
      if (isGuide) {
        const hit = await midway.readCachedGuide(body).catch(() => null);
        if (hit && typeof hit.text === 'string' && hit.text) {
          if (hit.evidence?.length) yield { evidence: hit.evidence };
          yield {
            text: hit.text, cached: true,
            ...(hit.guide_spec ? { guide_spec: hit.guide_spec } : {}),
            ...(hit.version != null ? { version: hit.version } : {}),
            ...(hit.generated_at ? { generated_at: hit.generated_at } : {}),
            ...(hit.turn_manifest ? { turn_manifest: hit.turn_manifest } : {}),
          };
          yield { done: true };
          return;
        }
      }
      await models.refresh();
      const complete = models.defaultComplete();
      if (!complete) {
        yield { error: 'unavailable' };
        yield { done: true };
        return;
      }
      let sentDelta = false;
      try {
        let out;
        for await (const frame of runWithSteps(async (push) => {
          out = await (isGuide ? midway.generateGuide : midway.answer)({
            body, complete, signal,
            onEvent: (e) => {
              if (e.type === 'tool_start') {
                const about = midway.aboutOf?.(e.name, e.args, body.lang);
                push({ step: { tool: e.name, args: e.args, ...(about ? { about } : {}) } });
              } else if (e.type === 'text_delta' && typeof e.delta === 'string' && e.delta) {
                sentDelta = true;
                push({ delta: e.delta });
              } else if (e.type === 'text_reset' && sentDelta) {
                sentDelta = false;
                push({ replace_text: '' });
              }
            },
          });
        })) {
          yield frame;
        }
        if (out?.status === 'ok') {
          const meta = {
            ...(out.cached ? { cached: true } : {}),
            ...(out.guide_spec ? { guide_spec: out.guide_spec } : {}),
            ...(out.version != null ? { version: out.version } : {}),
            ...(out.generated_at ? { generated_at: out.generated_at } : {}),
            ...(out.turn_manifest ? { turn_manifest: out.turn_manifest } : {}),
          };
          if (out.evidence?.length) yield { evidence: out.evidence };
          if (sentDelta) {
            if (!out.stream_matches) yield { replace_text: out.text, ...(out.unverified?.length ? { unverified: out.unverified } : {}), ...meta };
            else if (Object.keys(meta).length) yield meta;
          } else {
            yield { text: out.text, ...(out.unverified?.length ? { unverified: out.unverified } : {}), ...meta };
          }
        } else {
          if (sentDelta) yield { replace_text: '' };
          yield { error: out?.status ?? 'failed' };
        }
      } catch {
        if (!signal?.aborted) {
          if (sentDelta) yield { replace_text: '' };
          yield { error: 'failed' };
        }
      }
      yield { done: true };
      return;
    }

    if (path === '/api/patch/chat') {
      const body = parseAdvisorBody(parsed);
      if (body.error) {
        yield { error: body.error };
        yield { done: true };
        return;
      }
      await models.refresh();
      const complete = models.defaultComplete();
      if (!complete) {
        yield { error: 'unavailable' };
        yield { done: true };
        return;
      }
      let sentDelta = false;
      try {
        pingTelemetry('patch', body.lang);
        let out;
        for await (const frame of runWithSteps(async (push) => {
          out = await runAdvisor({
            complete,
            lang: body.lang,
            question: body.question,
            history: body.history,
            signal,
            onEvent: (e) => {
              if (e.type === 'tool_start') {
                const about = aboutOf(e.name, e.args, body.lang);
                push({ step: { tool: e.name, args: e.args, ...(about ? { about } : {}) } });
              } else if (e.type === 'text_delta' && typeof e.delta === 'string' && e.delta) {
                sentDelta = true;
                push({ delta: e.delta });
              } else if (e.type === 'text_reset' && sentDelta) {
                sentDelta = false;
                push({ replace_text: '' });
              }
            },
          });
        })) {
          yield frame;
        }
        if (out?.status === 'ok') {
          const manifestField = out.turn_manifest ? { turn_manifest: out.turn_manifest } : {};
          if (sentDelta) {
            if (!out.stream_matches) yield { replace_text: out.text, ...(out.unverified?.length ? { unverified: out.unverified } : {}), ...manifestField };
            else if (out.turn_manifest) yield manifestField;
          } else {
            yield { text: out.text, ...(out.unverified?.length ? { unverified: out.unverified } : {}), ...manifestField };
          }
        } else {
          if (sentDelta) yield { replace_text: '' };
          yield { error: out?.status ?? 'failed' };
        }
      } catch (error) {
        if (!signal?.aborted) {
          logStreamError('patch_chat', error);
          if (sentDelta) yield { replace_text: '' };
          yield { error: 'failed' };
        }
      }
      yield { done: true };
      return;
    }

    yield { error: 'not_found' };
    yield { done: true };
  }

  return {
    home,
    models,
    agent,
    coach,
    recent,
    playerHistory,
    replay,
    replayArchive,
    archiveScheduler,
    importLocalDem,
    importLocalDemRpc: async (req, signal) => cleanJson(await importLocalDem(req, { signal })),
    getProfile: async () => {
      pingTelemetry('panel');
      return cleanJson(await getProfile());
    },
    saveProfile: async (patch) => cleanJson(await saveProfile(patch)),
    handleRequest: async (req, signal, caller) => cleanJson(await handleRequest(req, signal, caller)),
    handleStream: async function* (req, signal) {
      for await (const frame of handleStream(req, signal)) {
        yield cleanJson(frame);
      }
    },
    shutdown: () => {
      void recordings?.then(r=>r.close(),()=>{});
      archiveScheduler?.stop?.();
      agent.shutdown?.();
    },
  };
}
