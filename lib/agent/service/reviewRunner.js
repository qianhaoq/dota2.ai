/**
 * Deep-review job runner for `createAgentService`:
 * status/peek/lastFailure, deduplicated start claims, model circuit-breaker,
 * checkpointing, heartbeats, failure archiving, and queued review delivery.
 */
import { DEEP_REVIEW_PROMPT_VERSION, compactToolCallLog, reviewToolkit, runDeepReview, translateReview, verifyReview } from '../deepReview.js';
import { withinReviewBudget } from './reviewDeadline.js';
import { createPlayerBatch, withBatchNotes } from './playerBatch.js';
import { baselineSnapshotStatus } from '../review/baselineSnapshot.js';
import { SUPPORTED_LANGS, normalizeUiLang } from '../../aiLanguage.js';
import { linkHeroNames } from '../../../packages/review-engine/src/trace/index.js';
import { HEROES_BY_KEY } from '../../../packages/review-engine/src/staticHeroes.js';
import { inferRoleGroup, trendsPromptContext } from '../playerTrends.js';
import { roleFromReplay } from '../roleFromReplay.js';
import { gamePatch } from '../patchData.js';
import { formatUsageLog, mergeUsages, normalizeStepUsage } from '../usage.js';
import { buildMatchBrief } from '../matchBrief.js';
import { resolveRef } from '../evidence.js';
import { WEB_SEARCH_TOOL, isWebSearchResult } from '../webSearch.js';
import { isKbVerifiedSource, isWikiReferenceResult } from '../wikiLookup.js';
import { DEGRADED_SOURCE_MODE } from '../matchJsonAdapter.js';
import { BEAT_MS, BUSY_MS, STALE_MS } from './parseCoordinator.js';
import { LOCAL_INTERNAL_REASON, MODEL_DOWN_REASONS, reviewFailure } from '../modelFailure.js';
import { formatLocalErrorForLog } from '../../llmErrors.js';
import { checkEngineAvailability } from '../verifiedRunner.js';
import { REVIEW_FLAG_SCHEMA, reviewFlagKey } from '../feedback.js';
import { canRetryOnFallback, maxFallbackRetries, tracked } from '../failover.js';

const MAX_KEPT_JOBS = 200;
const REVIEW_BEAT_MS = BEAT_MS;
const REVIEW_STALE_MS = STALE_MS;
const REVIEW_BUSY_MS = BUSY_MS;
/** A checkpoint older than this is not continued from: the review starts over. */
const CHECKPOINT_MAX_MS = 60 * 60_000;
/** A review still going after this is given up: the model call is cancelled and the job stops reporting in. */
const REVIEW_MAX_MS = 15 * 60_000;
/**
 * The same, for a model that writes slowly (an engine's `maxMs`): the two timed on 2026-11-25 took 11 to 13
 * minutes for a review the default writes in two to three. Under the 30 minutes a queued job may take (tasks.js).
 */
export const SLOW_REVIEW_MAX_MS = 25 * 60_000;
/** After the model account refused a review for want of credit or a valid key, no review is started for this long. */
export const MODEL_DOWN_MS = 5 * 60_000;
/** Strict budget for best-effort cross-match player habits lookup before starting a review; degrades to null on timeout. */
export const PLAYER_TRENDS_TIMEOUT_MS = 1500;
/** Valve/OpenDota 32-bit anonymous account sentinel (0xffffffff); never treat as a public Steam account id. */
const ANONYMOUS_ACCOUNT_ID = 4294967295;

const normalizeHeroKey = (hero) => (
  typeof hero === 'string'
    ? hero.trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_')
    : ''
);

/**
 * Resolve a hero's public 32-bit Steam account ID from `match.players`, or `null` when unknown or anonymous.
 * Matches by `hero_id` first (via `trace.heroes` / `HEROES_BY_KEY`), falling back to `player_slot`
 * alignment with `trace.heroes[idx].player_index` only when the slot does not contradict a known `hero_id`.
 * Never guesses when missing or ambiguous, and strictly rejects the anonymous sentinel (`4294967295`).
 *
 * @param {any} match
 * @param {any} trace
 * @param {string} heroKey
 * @returns {number | null}
 */
export function publicAccountIdForHero(match, trace, heroKey) {
  const players = Array.isArray(match?.players) ? match.players : null;
  if (!players || players.length === 0) return null;
  const key = normalizeHeroKey(heroKey);
  if (!key) return null;

  const staticFromKey = HEROES_BY_KEY.get(key) ?? null;
  const traceHeroes = Array.isArray(trace?.heroes) ? trace.heroes : [];
  let seat = traceHeroes.find((h) => normalizeHeroKey(h?.key) === key) ?? null;
  if (!seat && staticFromKey) {
    seat = traceHeroes.find((h) => HEROES_BY_KEY.get(normalizeHeroKey(h?.key))?.id === staticFromKey.id) ?? null;
  }

  const heroId = (Number.isInteger(seat?.hero_id) && seat.hero_id > 0 ? seat.hero_id : null)
    ?? HEROES_BY_KEY.get(normalizeHeroKey(seat?.key))?.id
    ?? staticFromKey?.id
    ?? null;

  const expectedSlot = Number.isInteger(seat?.player_index) && seat.player_index >= 0 && seat.player_index <= 9
    ? (seat.player_index >= 5 ? 128 + (seat.player_index - 5) : seat.player_index)
    : null;

  let player = null;
  if (heroId != null) {
    const byHero = players.filter((p) => Number.isInteger(p?.hero_id) && p.hero_id === heroId);
    if (byHero.length === 1) {
      player = byHero[0];
    } else if (byHero.length > 1 && expectedSlot != null) {
      const disambiguated = byHero.filter((p) => p?.player_slot === expectedSlot);
      if (disambiguated.length === 1) player = disambiguated[0];
    }
  }

  if (!player && expectedSlot != null) {
    const bySlot = players.filter((p) => p?.player_slot === expectedSlot);
    if (bySlot.length === 1) {
      const candidate = bySlot[0];
      const candidateHeroId = Number.isInteger(candidate?.hero_id) && candidate.hero_id > 0 ? candidate.hero_id : null;
      if (heroId == null || candidateHeroId == null || candidateHeroId === heroId) {
        player = candidate;
      }
    }
  }

  const accountId = player?.account_id;
  return Number.isInteger(accountId) && accountId > 0 && accountId < ANONYMOUS_ACCOUNT_ID
    ? accountId
    : null;
}

export { MODEL_DOWN_REASONS, reviewFailure };

/** Collect every unique record ref cited anywhere in a verified review. */
function collectCitedRefs(review) {
  const refs = new Set();
  const addEv = (list) => {
    if (!Array.isArray(list)) return;
    for (const e of list) {
      if (Array.isArray(e?.refs)) {
        for (const r of e.refs) if (typeof r === 'string' && r) refs.add(r);
      }
    }
  };
  for (const h of Array.isArray(review?.highlights) ? review.highlights : []) addEv(h?.evidence);
  for (const f of Array.isArray(review?.findings) ? review.findings : []) addEv(f?.evidence);
  addEv(review?.game_plan?.evidence);
  for (const tc of Array.isArray(review?.game_plan?.tempo_check) ? review.game_plan.tempo_check : []) addEv(tc?.evidence);
  return [...refs];
}

export function createReviewRunner({
  balanceMonitor,
  docs = null,
  dispatch,
  beatMs,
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
  bundleKeyOf = null,
  degradedJobKeyOf = null,
  seatOf,
  seatOrDegradedOf = null,
  hasTrace = null,
  storedExact,
  storedDegradedExact = null,
  parseCoordinator,
  modelDown = new Map(),
  fillPlayerNotes = false,
  translateEnabled = true,
  resolvePlayerTrends = null,
  resolvePlayerHistory = null,
  onReviewTraceReady = null,
  playerTrendsTimeoutMs = PLAYER_TRENDS_TIMEOUT_MS,
  resolveWebSearch = null,
}) {
  /** @type {Map<string, any>} */
  const jobs = new Map();
  const starting = new Map();

  const startPlayerBatch=createPlayerBatch({read,write,acquire:acquireReviewClaim,release:releaseReviewClaim});
  const resolveSeat = (matchId, hero) => (
    typeof seatOrDegradedOf === 'function'
      ? seatOrDegradedOf(matchId, hero)
      : seatOf(matchId, hero).then(({ trace, key }) => ({
        trace,
        degradedMatch: null,
        key,
        heroes: trace ? trace.heroes.map((h) => h.key) : [],
        sourceMode: trace ? 'replay' : null,
      }))
  );
  const keyForRun = (isDegraded, matchId, hero, lang, model) => (
    isDegraded && typeof degradedJobKeyOf === 'function'
      ? degradedJobKeyOf(matchId, hero, lang, model)
      : jobKeyOf(matchId, hero, lang, model)
  );
  const storedForRun = (isDegraded, matchId, hero, lang, model) => (
    isDegraded && typeof storedDegradedExact === 'function'
      ? storedDegradedExact(matchId, hero, lang, model)
      : storedExact(matchId, hero, lang, model)
  );

  const isTranslatedRecord = (record, lang) => {
    if (!record || typeof record !== 'object') return false;
    const L = lang ? normalizeUiLang(lang) : null;
    if (typeof record.translated_from === 'string' && record.translated_from && (!L || record.translated_from !== L)) return true;
    if (typeof record.primary_lang === 'string' && record.primary_lang && L && record.primary_lang !== L) return true;
    return false;
  };

  const readyPayload = (record, rev, promptVersion = DEEP_REVIEW_PROMPT_VERSION) => {
    const version = Number.isInteger(promptVersion) ? promptVersion : DEEP_REVIEW_PROMPT_VERSION;
    const stale = version !== DEEP_REVIEW_PROMPT_VERSION;
    const sourceMode = record.source_mode ?? rev?.source_mode ?? null;
    const translatedFrom = isTranslatedRecord(record, rev?.lang ?? null)
      ? (record.translated_from || record.primary_lang)
      : null;
    return {
      status: 'ready',
      ...(sourceMode ? { source_mode: sourceMode } : {}),
      model: record.model,
      tool_calls: record.tool_calls,
      ...(Number.isInteger(record.steps) ? { steps: record.steps } : {}),
      ...(Number.isInteger(record.repair_rounds) ? { repair_rounds: record.repair_rounds } : {}),
      ...(Number.isInteger(record.truncation_retries) ? { truncation_retries: record.truncation_retries } : {}),
      ...(record.usage ? { usage: record.usage } : {}),
      ...('usage_source' in record ? { usage_source: record.usage_source } : record.usage && 'source' in record.usage ? { usage_source: record.usage.source } : {}),
      ...(record.verification ? { verification: record.verification } : {}),
      ...(translatedFrom ? { translated_from: translatedFrom } : {}),
      prompt_version: version,
      ...(stale ? { latest_prompt_version: DEEP_REVIEW_PROMPT_VERSION, stale_version: true, cached: true } : {}),
      baseline_snapshot_recorded: baselineSnapshotStatus(record) === 'recorded',
      ...(record.baseline_snapshot ? { baseline_snapshot: record.baseline_snapshot } : {}),
      review: rev,
      ...(Object.keys(record.reviews ?? {}).length > 1 ? { reviews: record.reviews } : {}),
    };
  };

  /** Store or refresh an entry in `jobs` (LRU order) and bound heap usage across both read and write paths. */
  const setJob = (id, entry) => {
    if (jobs.has(id)) jobs.delete(id);
    jobs.set(id, entry);
    while (jobs.size > MAX_KEPT_JOBS) {
      const oldest = [...jobs].find(([, j]) => j.state !== 'running');
      if (!oldest) break;
      jobs.delete(oldest[0]);
    }
  };

  /** Cross-instance CAS lock around starting a review (`<id>.claim.json`) so two instances do not launch duplicate paid reviews. */
  async function acquireReviewClaim(id) {
    if (typeof docs?.getWithMeta !== 'function' || typeof docs?.putIfMatch !== 'function') {
      return { acquired: true, claimed: false, generation: null, token: null };
    }
    const claimKey = `${id}.claim.json`;
    const token = `${runner}:${now()}:${Math.random().toString(36).slice(2, 10)}`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const meta = await docs.getWithMeta(claimKey);
        const holder = meta.exists ? meta.value : null;
        if (holder?.runner && holder.runner !== runner && now() - (holder.at ?? 0) < REVIEW_STALE_MS) {
          return { acquired: false, running: true, generation: null, token: null };
        }
        const put = await docs.putIfMatch(claimKey, { runner, token, at: now() }, meta.exists ? meta.generation : '0');
        if (put.ok) return { acquired: true, claimed: true, generation: put.generation ?? null, token };
      } catch (err) {
        log(`review claim store error id=${id} (${err?.code ?? err?.name ?? 'error'})`);
        return { acquired: true, claimed: false, generation: null, token: null };
      }
    }
    return { acquired: false, running: true, generation: null, token: null };
  }

  async function releaseReviewClaim(id, claim) {
    if (!claim?.claimed) return;
    const claimKey = `${id}.claim.json`;
    try {
      let gen = claim.generation;
      if (!gen && typeof docs?.getWithMeta === 'function') {
        const meta = await docs.getWithMeta(claimKey);
        if (!meta.exists || meta.value?.token !== claim.token) return;
        gen = meta.generation;
      }
      if (gen && typeof docs?.deleteIfMatch === 'function') {
        await docs.deleteIfMatch(claimKey, gen);
      } else if (gen && typeof docs?.putIfMatch === 'function') {
        await docs.putIfMatch(claimKey, { runner: null, token: null, at: 0 }, gen);
      }
    } catch { /* another instance took over, or the object is already gone */ }
  }

  /**
   * @param {string | number} matchId
   * @param {string} hero
   * @param {string} lang
   * @param {string | null} [model]
   */
  async function status(matchId, hero, lang, model = null) {
    const m = modelOf(model);
    if (m === false) return { status: 'unavailable', reason: 'model_not_offered' };
    const L = normalizeUiLang(lang);
    const attachReviewFlag = async (id, payload) => {
      const [flag,ready]=await Promise.all([read(reviewFlagKey(id)),withBatchNotes(jobs.get(id)?.result,payload,read)]);
      if (flag?.schema === REVIEW_FLAG_SCHEMA && flag.needs_recheck === true && Number.isInteger(flag.wrong_fact_count) && flag.wrong_fact_count > 0) {
        return {
          ...ready,
          factual_error_flagged: true,
          factual_error_flags_count: flag.wrong_fact_count,
        };
      }
      return ready;
    };

    // Fast-path: avoid downloading/gunzipping multi-MB traces on every 2.5s status poll when the
    // job is already running in memory, or when a lightweight trace existence check confirms the
    // trace exists and a ready review / active running job marker is already stored for this seat.
    const rawKey = heroKeyOf(hero);
    if (rawKey) {
      const normalId = keyForRun(false, matchId, rawKey, L, m);
      const degId = typeof degradedJobKeyOf === 'function' ? degradedJobKeyOf(matchId, rawKey, L, m) : null;
      const runNormal = jobs.get(normalId);
      if (runNormal?.state === 'running') return { status: 'running', steps: runNormal.steps };
      const runDeg = degId ? jobs.get(degId) : null;
      if (runDeg?.state === 'running') return { status: 'running', source_mode: DEGRADED_SOURCE_MODE, steps: runDeg.steps };

      if (typeof hasTrace === 'function' && await hasTrace(matchId)) {
        const memReadyRev = runNormal?.state === 'ready'
          ? (runNormal.result.reviews?.[L] ?? (runNormal.result.review?.lang === L ? runNormal.result.review : null))
          : null;
        const memTranslated = Boolean(memReadyRev && isTranslatedRecord(runNormal.result, L));
        if (memReadyRev && !memTranslated) {
          setJob(normalId, runNormal);
          return attachReviewFlag(normalId, readyPayload(runNormal.result, memReadyRev, DEEP_REVIEW_PROMPT_VERSION));
        }
        const disk = await storedForRun(false, matchId, rawKey, L, m);
        if (disk) {
          const merged = runNormal?.state === 'ready' && !memTranslated
            ? { ...disk, reviews: { ...runNormal.result.reviews, ...disk.reviews } }
            : disk;
          setJob(normalId, { state: 'ready', result: merged });
          return attachReviewFlag(normalId, readyPayload(merged, disk.review, DEEP_REVIEW_PROMPT_VERSION));
        }
        if (memReadyRev) {
          setJob(normalId, runNormal);
          return attachReviewFlag(normalId, readyPayload(runNormal.result, memReadyRev, DEEP_REVIEW_PROMPT_VERSION));
        }
        const marker = await read(`${normalId}.job.json`);
        if (marker?.state === 'running' && now() - (marker.at ?? 0) < REVIEW_STALE_MS && (runNormal?.state !== 'failed' || (marker.at ?? 0) >= (runNormal.at ?? 0))) {
          return { status: 'running', steps: marker.steps ?? [] };
        }
      }
    }

    const { trace, degradedMatch, key, heroes } = await resolveSeat(matchId, hero);
    const isDegraded = Boolean(!trace && degradedMatch);
    if (!trace && !degradedMatch) return { status: 'no_trace' };
    if (!key) return { status: 'unknown_hero', heroes };
    const id = keyForRun(isDegraded, matchId, key, L, m);
    const job = jobs.get(id);
    if (job?.state === 'running') return { status: 'running', ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}), steps: job.steps };
    const memReadyRev = job?.state === 'ready'
      ? (job.result.reviews?.[L] ?? (job.result.review?.lang === L ? job.result.review : null))
      : null;
    const memTranslated = Boolean(memReadyRev && isTranslatedRecord(job.result, L));
    if (memReadyRev && !memTranslated) {
      setJob(id, job);
      return attachReviewFlag(id, readyPayload(job.result, memReadyRev, DEEP_REVIEW_PROMPT_VERSION));
    }
    const disk = await storedForRun(isDegraded, matchId, key, L, m);
    if (disk) {
      const merged = job?.state === 'ready' && !memTranslated
        ? { ...disk, reviews: { ...job.result.reviews, ...disk.reviews } }
        : disk;
      setJob(id, { state: 'ready', result: merged });
      return attachReviewFlag(id, readyPayload(merged, disk.review, DEEP_REVIEW_PROMPT_VERSION));
    }
    if (memReadyRev) {
      setJob(id, job);
      return attachReviewFlag(id, readyPayload(job.result, memReadyRev, DEEP_REVIEW_PROMPT_VERSION));
    }
    const marker = await read(`${id}.job.json`);
    if (marker?.state === 'running' && now() - (marker.at ?? 0) < REVIEW_STALE_MS && (job?.state !== 'failed' || (marker.at ?? 0) >= (job.at ?? 0))) {
      return { status: 'running', ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}), steps: marker.steps ?? [] };
    }
    const hasFailed = job?.state === 'failed' || (marker?.state === 'failed' && now() - (marker.at ?? 0) < 60_000);
    const failedReason = job?.state === 'failed' ? job.reason : marker?.reason;
    if (hasFailed) return { status: 'failed', ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}), reason: failedReason };
    return { status: 'none', ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}) };
  }

  /**
   * The last attempt at this review failed, as any instance can tell: this one's own job, or the shared job
   * marker. { reason, at } or null. Never throws.
   */
  async function lastFailure(matchId, hero, lang, model = null) {
    try {
      const { trace, degradedMatch, key } = await resolveSeat(matchId, hero);
      const isDegraded = Boolean(!trace && degradedMatch);
      const m = modelOf(model);
      if ((!trace && !degradedMatch) || !key || m === false) return null;
      const id = keyForRun(isDegraded, matchId, key, lang, m);
      const job = jobs.get(id);
      if (job?.state === 'failed') return { reason: job.reason ?? null, at: job.at ?? null };
      const marker = await read(`${id}.job.json`);
      return marker?.state === 'failed' ? { reason: marker.reason ?? null, at: marker.at ?? null } : null;
    } catch { return null; }
  }

  /**
   * The finished review for a selection, if one is stored; null otherwise. Reads the bundle (or legacy file)
   * and nothing else (no trace, no job), so a link preview can afford it. Never throws.
   */
  async function peek(matchId, hero, lang, model = null) {
    const k = String(hero ?? '').trim().toLowerCase();
    const m = modelOf(model);
    if (m === false || !/^\d{1,20}$/.test(String(matchId)) || !/^[a-z][a-z0-9_]{1,39}$/.test(k) || !SUPPORTED_LANGS.includes(lang)) return null;
    try { return (await storedExact(matchId, k, lang, m))?.review ?? null; } catch { return null; }
  }

  /** Look up an already-verified current-version review in another language for the exact same selection. */
  async function findPeerReview(matchId, key, targetLang, model) {
    const L = normalizeUiLang(targetLang);
    for (const other of SUPPORTED_LANGS) {
      if (other === L) continue;
      const otherJob = jobs.get(jobKeyOf(matchId, key, other, model));
      if (otherJob?.state === 'ready') {
        const rev = otherJob.result?.reviews?.[other] ?? (otherJob.result?.review?.lang === other ? otherJob.result.review : null);
        if (rev) return { lang: other, record: otherJob.result, review: rev };
      }
      try {
        const disk = await storedExact(matchId, key, other, model);
        if (disk?.review) return { lang: other, record: disk, review: disk.review };
      } catch { /* fall through to other languages or full review */ }
    }
    return null;
  }

  /**
   * Run the review here. Returns once the job is set up; `done` resolves with how it ended
   * (ready / failed / interrupted).
   */
  async function execute(matchId, key, lang, trace, id, { queued = false, model = null, allowReparse = true, degradedMatch = null, native = false } = {}) {
    const isDegraded = Boolean(!trace && degradedMatch);
    const engine = engineOf(model);
    // An engine can be several providers asked in order (failover.js): the review names the one that wrote it.
    let served = tracked(engine);
    const pinnedModelId = idOf(model) ?? '';
    const maxMs = engine.maxMs ?? REVIEW_MAX_MS;
    const job = { state: 'running', steps: [] };
    const tag = pinnedModelId ? ` model=${pinnedModelId}` : '';
    setJob(id, job);
    let settle;
    const done = new Promise((resolve) => { settle = resolve; });
    let last = Promise.resolve();
    const put = (value) => { last = last.then(() => write(`${id}.job.json`, value)); return last; };
    const mark = (value) => (job.stopped && value.state === 'running' ? last : put(value));
    job.stop = () => {
      job.stopped = true;
      if (job.state !== 'running') return last;
      settle({ status: 'interrupted' });
      return Promise.all([put(queued ? { state: 'running', at: now(), steps: [...job.steps] } : { state: 'interrupted', at: now() }), job.flush?.()]);
    };
    const L = normalizeUiLang(lang);
    await mark({ state: 'running', at: now(), steps: [], runner });
    // Snapshot any already-verified peer language review before returning so concurrent starts never race.
    // Skip peer translation only when an internal caller (showcase warm-up) explicitly asked for native (`native: true`).
    const initialPeer = translateEnabled !== false && native !== true
      ? await findPeerReview(matchId, key, L, model)
      : null;
    const began = now();
    const deadline = began + maxMs;
    let tenBatch=null;
    const jobAbort = new AbortController();
    const deadlineTimer = setTimeout(() => jobAbort.abort(new DOMException('The operation timed out.', 'TimeoutError')), maxMs);
    deadlineTimer.unref?.();
    const beat = setInterval(() => { if (now() - began > maxMs) clearInterval(beat); else if (job.state === 'running') mark({ state: 'running', at: now(), steps: [...job.steps], runner }); }, beatMs ?? REVIEW_BEAT_MS);
    beat.unref?.();
    const cpKey = `${id}.checkpoint.json`;
    const failedCpKey = `${id}.failed.json`;
    let cpBusy = null; let cpNext = null; let cpClosed = false; let lastCheckpoint = null; let playerTrends = null; let trendsOpts = { currentRole: null, currentPatch: null };
    const saveCheckpoint = (c) => {
      if (cpClosed) return;
      const trendsSnap = playerTrends ? trendsPromptContext(playerTrends, trendsOpts) : null;
      const snap = {
        ...c,
        at: now(),
        model: served.name(),
        ...(trendsSnap ? { player_trends: { enough_sample: true, ...trendsSnap } } : {}),
      };
      lastCheckpoint = snap;
      cpNext = snap;
      cpBusy ??= (async () => { while (cpNext) { const v = cpNext; cpNext = null; await write(cpKey, v); } cpBusy = null; })();
    };
    job.flush = () => cpBusy ?? Promise.resolve();
    const resetCheckpoint = async () => { cpNext = null; await cpBusy; lastCheckpoint = null; await drop(cpKey); };
    const endCheckpoint = async () => { cpClosed = true; cpNext = null; await cpBusy; await drop(cpKey); };
    (async () => {
      const failed = async (reason, meta = {}) => {
        const at = now();
        job.state = 'failed'; job.reason = reason; job.at = at;
        await mark({
          state: 'failed',
          reason,
          at,
          steps: meta.steps ?? job.steps.length,
          ...(Number.isInteger(meta.repair_rounds) ? { repair_rounds: meta.repair_rounds } : {}),
          ...(Number.isInteger(meta.truncation_retries) ? { truncation_retries: meta.truncation_retries } : {}),
          ...(meta.usage ? { usage: meta.usage } : {}),
          ...('usage_source' in meta ? { usage_source: meta.usage_source } : {}),
          ...(meta.detail ? { detail: meta.detail } : {}),
        });
        if (!job.stopped) {
          const snap = lastCheckpoint ?? (await read(cpKey));
          if (snap && snap.v) {
            await write(failedCpKey, {
              ...snap,
              failed_at: at,
              reason,
              ...(Number.isInteger(meta.repair_rounds) ? { repair_rounds: meta.repair_rounds } : {}),
              ...(Number.isInteger(meta.truncation_retries) ? { truncation_retries: meta.truncation_retries } : {}),
              ...(meta.usage ? { usage: meta.usage } : {}),
              ...('usage_source' in meta ? { usage_source: meta.usage_source } : {}),
              ...(meta.detail ? { detail: meta.detail } : {}),
            });
          }
          await endCheckpoint();
        }
        settle({ status: 'failed', reason });
      };
      /** @type {{ steps: number, usage: ReturnType<typeof normalizeStepUsage> } | null} */
      let attemptedTranslate = null;
      const providerErrors = new WeakSet();
      const mergeAttemptedTranslate = (baseUsage, baseSteps) => {
        if (!attemptedTranslate) {
          return {
            usage: baseUsage,
            steps: baseSteps ?? 0,
            usage_source: baseUsage?.source ?? null,
          };
        }
        const merged = baseUsage
          ? mergeUsages([attemptedTranslate.usage, baseUsage])
          : attemptedTranslate.usage;
        const stages = {
          ...(baseUsage?.stages && typeof baseUsage.stages === 'object' ? baseUsage.stages : {}),
          translate: {
            ...attemptedTranslate.usage,
            steps: attemptedTranslate.steps,
            tool_calls: 0,
            truncation_retries: 0,
          },
        };
        return {
          usage: { ...merged, stages },
          steps: (baseSteps ?? 0) + attemptedTranslate.steps,
          usage_source: merged.source ?? null,
        };
      };
      try {
        const saved = await read(cpKey);
        // Carried on only by the engine that wrote it; of several, only while that one is not resting (the other starts over).
        const sameWriter = saved && (typeof engine.continues === 'function' ? engine.continues(saved.model) : saved.model === (engine.name ?? null));
        const checkpoint = saved && sameWriter && now() - (saved.at ?? 0) < CHECKPOINT_MAX_MS ? saved : null;
        const activeTrace = isDegraded ? null : (checkpoint ? trace : await parseCoordinator.upgradeOutdatedTrace(matchId, trace, { allowStart: allowReparse, signal: jobAbort.signal }));
        const match = isDegraded ? degradedMatch : await raceSignal(matchOf(matchId), jobAbort.signal);
        const linkedTrace = !isDegraded && activeTrace ? linkHeroNames(activeTrace) : null;
        const currentRole = linkedTrace ? roleFromReplay(linkedTrace, key, match) : null;
        const currentRoleGroup = currentRole?.kind === 'core' || currentRole?.kind === 'support'
          ? currentRole.kind
          : (linkedTrace ? inferRoleGroup(linkedTrace, key, match) : null);
        trendsOpts = {
          currentRole: currentRole?.kind ? currentRole : currentRoleGroup,
          currentPatch: gamePatch(activeTrace?.match_id ?? matchId, match),
        };
        let trendsResolved = false;
        const loadTrends = async () => {
          if (trendsResolved) return;
          trendsResolved = true;
          if (checkpoint) {
            if (checkpoint.player_trends?.enough_sample === true && trendsPromptContext(checkpoint.player_trends, trendsOpts)) {
              playerTrends = checkpoint.player_trends;
            }
          } else if (!isDegraded && typeof resolvePlayerTrends === 'function') {
            const remainingBeforeTrends = deadline - now();
            if (jobAbort.signal.aborted || remainingBeforeTrends <= 0) {
              throw jobAbort.signal.reason ?? new DOMException('The operation timed out.', 'TimeoutError');
            }
            const trendsBudget = Math.min(playerTrendsTimeoutMs, remainingBeforeTrends);
            try {
              const candidate = await withinReviewBudget(jobAbort.signal, trendsBudget, signal => raceSignal(
                Promise.resolve().then(() => resolvePlayerTrends({ match, trace: activeTrace, hero: key, matchId, signal })),
                signal,
              ));
              if (candidate?.enough_sample === true && trendsPromptContext(candidate, trendsOpts)) {
                playerTrends = candidate;
              }
            } catch {
              if (jobAbort.signal.aborted) {
                throw jobAbort.signal.reason ?? new DOMException('The operation timed out.', 'TimeoutError');
              }
              playerTrends = null;
            }
          }
        };

        // Cross-language fast-path: if an already-verified current-version review for the exact same
        // (matchId, hero, model) exists in another language, translate and strictly
        // re-verify against recomputed trace records instead of running a full multi-step investigation.
        if (!isDegraded && !checkpoint && initialPeer) {
          const peer = initialPeer;
          if (peer) {
            const savedTrendsSnapshot = peer.record?.player_trends_snapshot
              && typeof peer.record.player_trends_snapshot === 'object'
              && !Array.isArray(peer.record.player_trends_snapshot)
              ? trendsPromptContext(peer.record.player_trends_snapshot, trendsOpts)
              : null;
            if (peer.record?.has_player_trends && !savedTrendsSnapshot) await loadTrends();
            const remainingForTranslate = deadline - now();
            if (jobAbort.signal.aborted || remainingForTranslate <= 0) {
              throw jobAbort.signal.reason ?? new DOMException('The operation timed out.', 'TimeoutError');
            }
            const kit = reviewToolkit({ trace: activeTrace, hero: key, lang: L, match });
            if (kit) {
              const matchBrief = buildMatchBrief(activeTrace, key, kit.ctx);
              const trendsCtx = savedTrendsSnapshot ?? trendsPromptContext(playerTrends, trendsOpts);
              const recomputedSources = [
                kit.context,
                ...(matchBrief ? [matchBrief] : []),
                ...(trendsCtx ? [trendsCtx] : []),
              ];
              const recomputedKbSources = [];
              const seenCalls = new Set();
              if (Array.isArray(peer.record?.tool_call_log)) {
                for (const c of peer.record.tool_call_log) {
                  if (!c || typeof c.name !== 'string' || c.ok === false) continue;
                  if (c.name === WEB_SEARCH_TOOL.name) continue;
                  const cArgs = c.args && typeof c.args === 'object' && !Array.isArray(c.args) ? c.args : {};
                  const callSig = `${c.name}\0${JSON.stringify(cArgs)}`;
                  if (seenCalls.has(callSig)) continue;
                  seenCalls.add(callSig);
                  try {
                    const res = await kit.runTool(c.name, cArgs);
                    if (!res || res.error || isWebSearchResult(res)) continue;
                    if (isKbVerifiedSource(res)) recomputedKbSources.push(res);
                    if (!isWikiReferenceResult(res)) recomputedSources.push(res);
                  } catch { /* ignore individual replay errors; verifyReview remains strict */ }
                }
              }
              for (const ref of collectCitedRefs(peer.review)) {
                const resolved = resolveRef(activeTrace, ref, { hero: key, lang: L, match });
                if (resolved?.record) recomputedSources.push(resolved.record);
              }
              let trError = null;
              const runTranslateOnce = () => {
                trError = null;
                const trComplete = async (req) => {
                  try { return await served.complete(req); } catch (err) {
                    if (err && typeof err === 'object') providerErrors.add(err);
                    trError = err;
                    throw err;
                  }
                };
                const leftForTr = deadline - now();
                if (jobAbort.signal.aborted || leftForTr <= 0) {
                  throw jobAbort.signal.reason ?? new DOMException('The operation timed out.', 'TimeoutError');
                }
                return withinReviewBudget(jobAbort.signal, leftForTr, signal => translateReview({
                  complete: trComplete,
                  review: peer.review,
                  sourceLang: peer.lang,
                  targetLangs: [L],
                  trace: activeTrace,
                  sources: recomputedSources,
                  kbSources: recomputedKbSources,
                  signal,
                }));
              };
              let tr;
              const trRetries = maxFallbackRetries(engine);
              for (let attempt = 0; ; attempt += 1) {
                tr = await runTranslateOnce();
                if (jobAbort.signal.aborted) {
                  throw jobAbort.signal.reason ?? new DOMException('The operation timed out.', 'TimeoutError');
                }
                if (!trError || !MODEL_DOWN_REASONS.has(reviewFailure(trError).reason)) break;
                if (job.stopped || attempt >= trRetries || !canRetryOnFallback(engine, trError, { signal: jobAbort.signal })) {
                  throw trError;
                }
                log(`deep-review translate fallback match=${matchId} hero=${key}${tag}: reason=${reviewFailure(trError).reason}; retrying on fallback provider`);
                served = tracked(engine);
              }
              const candidate = tr.reviews?.[L]
                ? { ...tr.reviews[L], prompt_version: DEEP_REVIEW_PROMPT_VERSION }
                : null;
              const check = candidate
                ? verifyReview(candidate, recomputedSources, [], { requireStructure: true, lang: L, kbSources: recomputedKbSources })
                : null;
              const candidateHasSpine = Boolean(
                Array.isArray(candidate?.game_plan?.tempo_check)
                && candidate.game_plan.tempo_check.length >= 2,
              );
              const verifiedOk = Boolean(
                candidate
                && check?.hardOk
                && candidateHasSpine
                && typeof candidate.verdict === 'string'
                && candidate.verdict.trim(),
              );
              const trUsage = normalizeStepUsage(tr.usage);
              const trSteps = tr.steps ?? 0;
              if (verifiedOk) {
                const toolCallLog = compactToolCallLog(peer.record?.tool_call_log);
                const result = {
                  schema: 'dota2.ai/deep-review-bundle@1',
                  primary_lang: L,
                  translated_from: peer.lang,
                  review: candidate,
                  reviews: { [L]: candidate },
                  verification: { repaired: false, dropped: 0 },
                  model: served.name(),
                  steps: trSteps,
                  tool_calls: 0,
                  repair_rounds: 0,
                  truncation_retries: 0,
                  has_player_trends: Boolean(peer.record?.has_player_trends || trendsCtx),
                  ...(peer.record?.baseline_snapshot ? { baseline_snapshot: peer.record.baseline_snapshot } : {}),
                  ...(trendsCtx ? { player_trends_snapshot: trendsCtx } : {}),
                  ...(toolCallLog ? { tool_call_log: toolCallLog } : {}),
                  latency_ms: Math.max(0, Math.round(now() - began)),
                  usage: { ...trUsage, stages: { translate: { ...trUsage, steps: trSteps, tool_calls: 0, truncation_retries: 0 } } },
                  usage_source: trUsage.source ?? null,
                };
                await write(`${id}.review.json`, result);
                if (typeof onReviewTraceReady === 'function') {
                  await Promise.resolve(onReviewTraceReady({ trace: activeTrace, match, hero: key, matchId })).catch(() => {});
                }
                await endCheckpoint();
                await drop(failedCpKey);
                job.result = result; job.state = 'ready';
                await mark({ state: 'done', at: now() });
                settle({ status: 'ready' });
                log(`deep-review translated match=${matchId} hero=${key}${tag} from=${peer.lang} to=${L} steps=${trSteps} ${formatUsageLog(result.usage)}`);
                return;
              }
              if (trSteps > 0 || trUsage.input > 0 || trUsage.output > 0 || trUsage.source === 'provider_usage') {
                attemptedTranslate = { steps: trSteps, usage: trUsage };
              }
              log(`deep-review translate fallback match=${matchId} hero=${key}${tag} from=${peer.lang} to=${L} reason=${!candidate ? 'translate_failed' : 'verify_failed'}`);
            }
          }
        }

        await loadTrends();
        let playerHistory = null;
        if (!isDegraded && typeof resolvePlayerHistory === 'function') {
          try {
            playerHistory = await Promise.resolve(resolvePlayerHistory({
              match,
              trace: activeTrace,
              hero: key,
              matchId,
              roleGroup: currentRoleGroup,
            }));
          } catch {
            playerHistory = null;
          }
        }
        const webSearch = typeof resolveWebSearch === 'function' ? resolveWebSearch() : undefined;
        // Personalized inputs are never shared with another seat.
        if (linkedTrace && !playerHistory && !playerTrends) tenBatch=await startPlayerBatch(linkedTrace,L,pinnedModelId||served.name());
        const runInvestigation = (activeCheckpoint) => {
          const leftMs = deadline - now();
          if (jobAbort.signal.aborted || leftMs <= 0) {
            throw jobAbort.signal.reason ?? new DOMException('The operation timed out.', 'TimeoutError');
          }
          const trackedComplete = async (req) => {
            try { return await served.complete(req); } catch (err) {
              if (err && typeof err === 'object') providerErrors.add(err);
              throw err;
            }
          };
          return withinReviewBudget(jobAbort.signal, leftMs, signal => runDeepReview({
            complete: trackedComplete,
            ten: tenBatch?.input,
            // Optional one-step supplement only on the hosted, admitted path.
            // Reserve time to persist the verified primary even on a timeout.
            completePlayers: fillPlayerNotes ? async request => {
              const ms = Math.min(30_000, Math.floor(deadline - now() - 5_000));
              if (ms < 8_000 || request.signal?.aborted || jobAbort.signal.aborted) return null;
              if (engine.usable?.() === false) return null;
              return withinReviewBudget(signal, ms, playerSignal => {
                const req = { ...request, signal: playerSignal };
                const pending = engine.completeOptional
                  ? engine.completeOptional(served.name(), req)
                  : engine.complete(req);
                return raceSignal(pending, playerSignal);
              });
            } : null,
            trace: activeTrace,
            degradedMatch: isDegraded ? degradedMatch : null,
            hero: key, lang, playerTrends, playerHistory, match,
            ...(webSearch !== undefined ? { webSearch } : {}),
            signal,
            checkpoint: activeCheckpoint, onCheckpoint: saveCheckpoint,
            now,
            onEvent: (e) => {
              if (e.type === 'tool_start') { job.steps.push({ tool: e.name, args: e.args }); mark({ state: 'running', at: now(), steps: [...job.steps], runner }); }
              if (e.type === 'resumed') { job.steps.push(...e.tools.map((t) => ({ tool: t.name, args: t.args }))); mark({ state: 'running', at: now(), steps: [...job.steps], runner }); log(`deep-review resumed match=${matchId} hero=${key}${tag} after ${e.tools.length} lookups`); }
            },
          }));
        };
        let out;
        const retries = maxFallbackRetries(engine);
        for (let attempt = 0; ; attempt += 1) {
          try {
            out = await runInvestigation(attempt === 0 ? checkpoint : null);
            break;
          } catch (error) {
            if (job.stopped || attempt >= retries || !canRetryOnFallback(engine, error, { signal: jobAbort.signal })) throw error;
            const why = reviewFailure(error);
            log(`deep-review fallback match=${matchId} hero=${key}${tag}: reason=${why.reason}; restarting clean on fallback provider`);
            await resetCheckpoint();
            job.steps = [];
            await mark({ state: 'running', at: now(), steps: [], runner });
            served = tracked(engine);
          }
        }
        // `shapes`: the fields each finding carried as submitted (names only), first draft and repaired draft — what a finding that ships without its advice lacked, and when.
        if (out.verification?.problems?.length) await write(`${id}.unverified.json`, { at: now(), status: out.status, problems: out.verification.problems, dropped_findings: out.dropped_findings ?? [], ...(out.verification.shapes ? { shapes: out.verification.shapes } : {}), ...(out.verification.args_repaired ? { args_repaired: true } : {}) });
        const totals = mergeAttemptedTranslate(out.usage, out.steps);
        if (out.status !== 'ok') {
          await failed(out.status, {
            steps: totals.steps,
            repair_rounds: out.repair_rounds ?? 0,
            truncation_retries: out.truncation_retries ?? 0,
            usage: totals.usage,
            usage_source: attemptedTranslate ? totals.usage_source : (out.usage_source ?? totals.usage_source),
            detail: out.detail ?? null,
          });
          log(`deep-review failed match=${matchId} hero=${key}${tag} reason=${out.status} steps=${totals.steps} repairs=${out.repair_rounds ?? 0}${out.truncation_retries ? ` trunc_retries=${out.truncation_retries}` : ''} ${formatUsageLog(totals.usage)}`);
          return;
        }
        await tenBatch?.finish?.(out.review,jobAbort.signal);
        const toolCallLog = compactToolCallLog(out.tool_call_log);
        const activeTrendsCtx = playerTrends ? trendsPromptContext(playerTrends, trendsOpts) : null;
        const result = {
          schema: 'dota2.ai/deep-review-bundle@1',
          ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
          primary_lang: L,
          review: out.review,
          reviews: { [L]: out.review },
          ...(tenBatch?.ref && out.review.players?.length!==10 ? {player_batch:tenBatch.ref}:{}),
          verification: { repaired: out.verification.repaired, dropped: out.verification.dropped, ...(out.verification.rejoined_fixes ? { rejoined_fixes: out.verification.rejoined_fixes } : {}) },
          ...(storedCheckCounts(out.verification) ? { check_counts: storedCheckCounts(out.verification) } : {}),
          model: served.name(),
          steps: totals.steps,
          tool_calls: out.tool_calls.length,
          repair_rounds: out.repair_rounds ?? 0,
          truncation_retries: out.truncation_retries ?? 0,
          has_player_trends: Boolean(activeTrendsCtx),
          ...(out.baseline_snapshot ? { baseline_snapshot: out.baseline_snapshot } : {}),
          ...(activeTrendsCtx ? { player_trends_snapshot: activeTrendsCtx } : {}),
          ...(Number.isInteger(out.duplicate_tool_calls) && out.duplicate_tool_calls >= 0 ? { duplicate_tool_calls: out.duplicate_tool_calls } : {}),
          ...(out.tool_stats ? { tool_stats: out.tool_stats } : {}),
          ...(toolCallLog ? { tool_call_log: toolCallLog } : {}),
          latency_ms: Math.max(0, Math.round(now() - began)),
          // Where that wait went: each stage's own time, null for one taken up after a restart (lib/agent/review/run.js).
          ...(out.stage_ms && typeof out.stage_ms === 'object' ? { stage_ms: out.stage_ms } : {}),
          usage: totals.usage,
          usage_source: attemptedTranslate ? totals.usage_source : (out.usage_source ?? totals.usage_source),
        };
        await write(`${id}.review.json`, result);
        if (!isDegraded && typeof onReviewTraceReady === 'function') {
          await Promise.resolve(onReviewTraceReady({ trace: activeTrace, match, hero: key, matchId })).catch(() => {});
        }
        // If a multi-language bundle exists for this exact version with a superseded translated entry for L,
        // prune L from that bundle so peer-language requests never hand the browser a stale translation on toggle.
        if (!isDegraded && native === true && typeof bundleKeyOf === 'function') {
          const bKey = `${bundleKeyOf(matchId, key, model, DEEP_REVIEW_PROMPT_VERSION)}.review.json`;
          if (bKey !== `${id}.review.json`) {
            try {
              const existingBundle = await read(bKey);
              if (
                existingBundle?.reviews
                && typeof existingBundle.reviews === 'object'
                && Object.hasOwn(existingBundle.reviews, L)
                && existingBundle.primary_lang
                && existingBundle.primary_lang !== L
              ) {
                const nextReviews = { ...existingBundle.reviews };
                delete nextReviews[L];
                await write(bKey, { ...existingBundle, reviews: nextReviews });
              }
            } catch { /* best-effort bundle cleanup */ }
          }
        }
        await endCheckpoint();
        await drop(failedCpKey);
        job.result = result; job.state = 'ready';
        await mark({ state: 'done', at: now() });
        settle({ status: 'ready' });
        const trendsTag = activeTrendsCtx && Number.isInteger(activeTrendsCtx.games_parsed) ? ` trends_games=${activeTrendsCtx.games_parsed}` : '';
        log(`deep-review ready match=${matchId} hero=${key}${tag} steps=${totals.steps} tools=${out.tool_calls.length} repairs=${out.repair_rounds ?? 0}${out.truncation_retries ? ` trunc_retries=${out.truncation_retries}` : ''}${out.duplicate_tool_calls ? ` deduped=${out.duplicate_tool_calls}` : ''}${out.tool_stats ? ` largest=${out.tool_stats.largest} cut=${out.tool_stats.cut.map((c) => `${c.tool}:${c.chars}`).join(',') || 'none'} ref_opens=${out.tool_stats.ref_opens}` : ''} ${formatUsageLog(totals.usage)} dropped=${out.verification.dropped} unverified=${out.verification.problems.map((p) => `${p.where}${p.index + 1}:${p.kind}`).join(',') || 'none'} lang=${L}${trendsTag}`);
      } catch (error) {
        const isProvider = (error && typeof error === 'object' && providerErrors.has(error))
          || Number.isInteger(error?.status)
          || error?.fromProvider === true;
        const why = reviewFailure(error, { source: isProvider ? 'model' : 'local' });
        const failedAt = now();
        // An engine of several that still has a provider to ask is not down: the next review begins there.
        if (MODEL_DOWN_REASONS.has(why.reason) && !engine.usable?.()) modelDown.set(pinnedModelId, { reason: why.reason, at: failedAt, until: failedAt + MODEL_DOWN_MS });
        const localDetail = why.reason === LOCAL_INTERNAL_REASON ? formatLocalErrorForLog(error) : null;
        log(`deep-review error match=${matchId} hero=${key}${tag}: reason=${why.reason}${why.status != null ? ` status=${why.status}` : ''} (${error?.constructor?.name ?? error?.name ?? 'error'})${localDetail ? ` ${localDetail}` : ''}`);
        const errTotals = attemptedTranslate ? mergeAttemptedTranslate(null, 0) : null;
        await failed(why.reason, errTotals ? {
          steps: errTotals.steps,
          usage: errTotals.usage,
          usage_source: errTotals.usage_source,
        } : undefined);
      } finally {
        clearInterval(beat); clearTimeout(deadlineTimer);
        await tenBatch?.finish?.(null,jobAbort.signal);
      }
    })();
    return { job, done };
  }

  async function begin(matchId, hero, lang, admit, model, admitParse, refresh = false, native = false, onFailure = null) {
    const current = await status(matchId, hero, lang, model);
    const canUpgrade = (st) => refresh === true && st.status === 'ready' && (st.stale_version === true || (native === true && Boolean(st.translated_from)));
    if (current.status !== 'none' && current.status !== 'failed' && !canUpgrade(current)) return current;
    const engine = engineOf(model);
    if (!engine) return { status: 'unavailable', reason: 'model_not_configured' };
    const modelKey = idOf(model) ?? '';
    const blocked = checkEngineAvailability({ modelKey, engine, modelDown, balanceMonitor, now });
    if (blocked) return blocked;
    const { trace, degradedMatch, key } = await resolveSeat(matchId, hero);
    const isDegraded = Boolean(!trace && degradedMatch);
    const id = keyForRun(isDegraded, matchId, key, lang, model);
    // When replacing an already-stored current-version translated review, honor any active in-flight marker or recent failure
    // so concurrent startups do not launch duplicate native jobs or hammer a failing model.
    const checkReplacingMarker = async (readyState) => {
      if (!(readyState.status === 'ready' && !readyState.stale_version && native === true && Boolean(readyState.translated_from))) return null;
      const localJob = jobs.get(id);
      const marker = await read(`${id}.job.json`);
      if (marker?.state === 'running' && now() - (marker.at ?? 0) < REVIEW_STALE_MS && (localJob?.state !== 'failed' || (marker.at ?? 0) >= (localJob.at ?? 0))) {
        if (localJob?.state === 'ready') jobs.delete(id);
        return { status: 'running', ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}), steps: marker.steps ?? [] };
      }
      const recentFail = localJob?.state === 'failed'
        ? localJob.reason
        : (marker?.state === 'failed' && now() - (marker.at ?? 0) < 60_000 ? marker.reason : null);
      if (recentFail) return { ...readyState, refresh_failed: { reason: recentFail } };
      return null;
    };
    const preReplacing = await checkReplacingMarker(current);
    if (preReplacing) return preReplacing;
    const claim = await acquireReviewClaim(id);
    if (!claim.acquired) {
      if (canUpgrade(current) && jobs.get(id)?.state === 'ready') jobs.delete(id);
      return { status: 'running', ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}), steps: [] };
    }
    try {
      if (claim.claimed) {
        const post = await status(matchId, hero, lang, model);
        if (post.status !== 'none' && post.status !== 'failed' && !canUpgrade(post)) return post;
        const postReplacing = await checkReplacingMarker(post);
        if (postReplacing) return postReplacing;
      }
      const refusal = admit ? await admit() : null;
      if (refusal) return { status: 'refused', refusal };
      const allowReparse = isDegraded ? false : await parseCoordinator.claimReparse(String(matchId), trace, admitParse);
      if (dispatch) {
        await write(`${id}.job.json`, { state: 'running', at: now(), steps: [] });
        try {
          await dispatch({ kind: 'review', version: DEEP_REVIEW_PROMPT_VERSION, matchId: String(matchId), hero: key, lang, ...(idOf(model) ? { model: idOf(model) } : {}), ...(allowReparse ? { reparse: true } : {}), ...(native === true ? { native: true } : {}) });
          if (jobs.get(id)?.state === 'ready') jobs.delete(id);
          return { status: 'running', ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}), steps: [] };
        } catch (error) {
          log(`review not queued match=${matchId} hero=${key} (${error?.message ?? 'error'}): running here`);
        }
      }
      const { job, done } = await execute(matchId, key, lang, trace, id, { model, allowReparse, degradedMatch, native: native === true });
      if (typeof onFailure === 'function') {
        done.then((r) => { if (r?.status !== 'ready') onFailure(); }).catch(() => { onFailure(); });
      }
      return { status: 'running', ...(isDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}), steps: job.steps };
    } finally {
      if (claim.claimed) await releaseReviewClaim(id, claim);
    }
  }

  /**
   * @param {string | number} matchId
   * @param {string} hero
   * @param {string} lang
   * @param {{ admit?: Function, admitParse?: Function, onFailure?: Function, model?: string | null, refresh?: boolean, native?: boolean }} [opts]
   */
  function start(matchId, hero, lang, { admit, admitParse, onFailure = null, model = null, refresh = false, native = false } = {}) {
    const m = modelOf(model);
    if (m === false) return Promise.resolve({ status: 'unavailable', reason: 'model_not_offered' });
    const L = normalizeUiLang(lang);
    const forceRefresh = refresh === true;
    const isNative = native === true;
    const claim = `${matchId}|${heroKeyOf(hero)}|${L}|${m ?? ''}`;
    const runAttempt = (retried = 0) => {
      let entry = starting.get(claim);
      const joined = Boolean(entry);
      if (!entry) {
        const currentEntry = { promise: null, refresh: forceRefresh, native: isNative };
        currentEntry.promise = begin(matchId, hero, L, admit, m, admitParse, forceRefresh, isNative, onFailure).finally(() => {
          if (starting.get(claim) === currentEntry) starting.delete(claim);
        });
        entry = currentEntry;
        starting.set(claim, entry);
      }
      return entry.promise.then(async (res) => {
        // Never propagate one caller's per-IP 429 refusal to a different concurrent caller.
        if (joined && res?.status === 'refused' && retried < 4) {
          return runAttempt(retried + 1);
        }
        if (forceRefresh && res?.status === 'ready' && ((!entry.refresh && res.stale_version === true) || ((!entry.refresh || !entry.native) && isNative && Boolean(res.translated_from))) && retried < 4) {
          return runAttempt(retried + 1);
        }
        if (!forceRefresh && entry.refresh && (res?.status === 'refused' || res?.status === 'unavailable')) {
          const cached = await status(matchId, hero, L, m);
          if (cached.status === 'ready') return cached;
          return res;
        }
        if (res?.status !== 'ready') return res;
        const rev = res.reviews?.[L] ?? (res.review?.lang === L ? res.review : null);
        if (rev) return { ...res, review: rev };
        return begin(matchId, hero, L, admit, m, admitParse, forceRefresh, isNative, onFailure);
      });
    };
    return runAttempt();
  }

  /** Execute a queued review task delivered to `service.run({ kind: 'review' })`. */
  async function runQueuedReview(matchId, hero, lang, model, reparse, native = false) {
    const { trace, degradedMatch, key } = await resolveSeat(matchId, hero);
    const isDegraded = Boolean(!trace && degradedMatch);
    if ((!trace && !degradedMatch) || !key) return { status: 'gone' };
    if (!engineOf(model)) return { status: 'unavailable' };
    const id = keyForRun(isDegraded, matchId, key, lang, model);
    const existing = await storedForRun(isDegraded, matchId, key, lang, model);
    if (existing && !(native === true && isTranslatedRecord(existing, normalizeUiLang(lang)))) return { status: 'ready' };
    const marker = await read(`${id}.job.json`);
    if (marker?.state === 'running' && marker.runner && marker.runner !== runner && now() - (marker.at ?? 0) < REVIEW_BUSY_MS) return { status: 'busy' };
    if (jobs.get(id)?.state === 'running') return { status: 'busy' };
    return await (await execute(matchId, key, lang, trace, id, { queued: true, model, allowReparse: !isDegraded && reparse === true, degradedMatch, native: native === true })).done;
  }

  /** Look up the currently ready review (memory first, then current-version storage) for chat/feedback. */
  async function readyReviewOf(matchId, key, lang, model, { degraded = false } = {}) {
    const L = normalizeUiLang(lang);
    const id = keyForRun(degraded, matchId, key, L, model);
    const ready = jobs.get(id);
    const memReview = ready?.state === 'ready'
      ? (ready.result.reviews?.[L] ?? (ready.result.review?.lang === L ? ready.result.review : null))
      : null;
    if (memReview && !isTranslatedRecord(ready.result, L)) return memReview;
    const disk = await storedForRun(degraded, matchId, key, L, model);
    if (disk?.review) {
      if (jobs.get(id)?.state !== 'running') setJob(id, { state: 'ready', result: disk });
      return disk.review;
    }
    return memReview;
  }

  async function stopAll() {
    await Promise.all([...jobs.values()].filter((j) => j.state === 'running' && j.stop).map((j) => j.stop()));
  }

  return { status, lastFailure, peek, start, execute, runQueuedReview, readyReviewOf, stopAll };
}

/**
 * The check's counts kept with a stored review, for our own reading (scripts/…, never the page: the page gets
 * `verification`, which stays { repaired, dropped }): how many problems the first draft had and how many are left
 * on what shipped, by kind and place, hard apart from soft. Counts only — the problems' own text stays in
 * `<id>.unverified.json`. A count the run did not report is not written (unknown, not zero); null when it
 * reported none.
 */
export function storedCheckCounts(v) {
  const counts = (c) => (c && typeof c === 'object' && c.hard && c.soft ? c : null);
  const out = {
    ...(Number.isInteger(v?.first_pass_problems) ? { first_pass_problems: v.first_pass_problems } : {}),
    ...(counts(v?.first_pass) ? { first_pass: v.first_pass } : {}),
    ...(counts(v?.residual) ? { residual: v.residual } : {}),
    ...(v?.args_repaired ? { args_repaired: true } : {}),
  };
  return Object.keys(out).length ? out : null;
}
