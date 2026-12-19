/**
 * Replay parse lifecycle coordinator for `createAgentService`:
 * cross-instance CAS parse claims, outdated-trace reparse deduplication,
 * failure backoff escalation, legacy poisoned `replay_gone` healing, and heartbeats.
 */
import { PARSE_MARKER_BUILDS, TRACE_BUILD_VERSION, parseMarkerIsCurrentFor, traceIsOutdated } from '../traceBuild.js';
import { REPLAY_KEPT_DAYS, REPLAY_UPLOAD_RETRY_SEC, isUploadKeyFor, replayPastKeeping, replayStillUploading } from '../tracePipeline.js';

const MAX_KEPT_JOBS = 200;
/**
 * A running job says so again every BEAT_MS, also while the model is thinking or the replay is being read, so
 * one that died with its instance (a deploy, a crash) is seen as gone after STALE_MS rather than after the
 * longest a step may take. The page then starts it again by itself.
 */
export const BEAT_MS = 15_000;
export const STALE_MS = 90_000;
/** A queued job does not start beside one another runner reported on this recently (three beats). */
export const BUSY_MS = 45_000;
/** A parse still going after this has stopped reporting in: the pipeline's own deadlines end it sooner (tracePipeline.js). */
export const PARSE_MAX_MS = 15 * 60_000;
/** A failed parse may be tried again after this (a replay can appear late; a worker can recover). */
export const PARSE_RETRY_MS = 5 * 60_000;
/** How long a `no_replay_url` failure marker remains eligible for a signed `.dem` upload (outlives 10-min signed URL TTL). */
export const UPLOAD_ELIGIBILITY_MS = 15 * 60_000;

/**
 * How soon after a failure a new parse is started when a reader asks again. Until then the same failure is
 * answered, with how long is left. Consecutive failures within PARSE_RETRY_MS escalate (1×, 3×, 9× … capped
 * at PARSE_RETRY_MS) so a persistently failing replay cannot loop every 10 seconds across auto-retries.
 */
export const PARSE_BACKOFF_MS = { no_replay_url: 60_000 };
export const PARSE_BACKOFF_DEFAULT_MS = 10_000;
export const PARSE_BACKOFF_MULTIPLIER = 3;

export function parseBackoffMs(reason, attempts = 1) {
  const base = PARSE_BACKOFF_MS[reason] ?? PARSE_BACKOFF_DEFAULT_MS;
  const n = Number.isInteger(attempts) && attempts > 1 ? attempts : 1;
  return Math.min(PARSE_RETRY_MS, base * (PARSE_BACKOFF_MULTIPLIER ** (n - 1)));
}

/**
 * Reasons that will not change by trying again. Not `no_replay_url`: a game
 * that just ended has no address yet and gets one minutes later.
 */
export const FINAL_REASONS = new Set(['replay_gone', 'too_large', 'wrong_match']);

export function createParseCoordinator({
  traces,
  pipeline,
  archive = null,
  reparseOldTraces,
  docs,
  dispatch,
  hasMatchDetail,
  beatMs,
  now,
  log,
  runner,
  read,
  write,
  matchOf,
  pveRefusalOf = null,
  raceSignal,
  sleepSignal,
}) {
  /** @type {Map<string, any>} */
  const parses = new Map();
  const activeParses = new Map();
  const preparing = new Map();
  const reparsing = new Map();
  const reparseClaims = new Map();
  /** How to hand back each parse running here when the instance is stopped (shutdown). */
  const parseStops = new Map();
  const parseBegan = new WeakMap();

  /** Read a stored trace, evicting an in-memory legacy trace if a remote worker or another runner finished upgrading it. */
  async function freshTraceOf(matchId) {
    let trace = await traces.get(matchId);
    if (trace && reparseOldTraces && traceIsOutdated(trace) && typeof traces.evict === 'function') {
      const id = String(matchId);
      const marker = parses.get(id)?.state === 'running' ? null : await read(`${id}.parse.json`);
      if (marker?.state === 'done' && parseMarkerIsCurrentFor(marker, trace)) {
        traces.evict(id);
        trace = (await traces.get(matchId)) ?? trace;
      }
    }
    return trace;
  }

  async function latestParseRecord(id) {
    const local = parses.get(id);
    // A parse running here (including while its terminal marker is flushing to disk) is the truth.
    // One that ended here may have been tried again on another instance: the shared marker wins when
    // it is strictly newer, or written by another runner in the same millisecond.
    const shared = local?.state === 'running' || activeParses.has(id) ? null : await read(`${id}.parse.json`);
    const job = shared && (!local || (shared.at ?? 0) > (local.at ?? 0) || ((shared.at ?? 0) === (local.at ?? 0) && shared.runner !== runner)) ? shared : local ?? shared;
    return { local, job };
  }

  const priorFailureCount = (record) => {
    if (!record) return 0;
    if (record.state === 'running' && Number.isInteger(record.prev_failures) && record.prev_failures > 0) return record.prev_failures;
    if (record.state === 'failed' && !FINAL_REASONS.has(record.reason) && now() - (record.at ?? 0) < PARSE_RETRY_MS) {
      return Number.isInteger(record.attempts) && record.attempts > 0 ? record.attempts : 1;
    }
    return 0;
  };

  /**
   * Self-heal a legacy `replay_gone` marker (without `verified_gone: true`) that was written while the match
   * was still inside the post-match upload grace window, so matches falsely locked out on a fresh 404 unlock
   * automatically without affecting genuinely expired (>14 day) matches.
   */
  async function healPoisonedReplayGone(id, job) {
    if (job?.state !== 'failed' || job.reason !== 'replay_gone' || job.verified_gone === true) return null;
    const markerAt = job.at ?? 0;
    const age = now() - markerAt;
    if (age >= REPLAY_KEPT_DAYS * 86_400_000 || !hasMatchDetail) return null;
    const match = await matchOf(id);
    if (!replayStillUploading(match, markerAt)) return null;
    if (replayStillUploading(match, now())) {
      const retryIn = Math.max(0, Math.ceil((REPLAY_UPLOAD_RETRY_SEC * 1000 - age) / 1000));
      if (retryIn > 0) return { status: 'failed', reason: 'no_replay_url', final: false, retry_in_sec: retryIn };
    }
    return { status: 'none' };
  }

  /** Where the replay parse of this match stands (when there is no trace). */
  async function parseState(matchId) {
    const id = String(matchId);
    const { local, job } = await latestParseRecord(id);
    if (!job) return { status: 'none' };
    const age = now() - (job.at ?? 0);
    // A parse running here is running for as long as it may take, whatever its marker's age (a timer can be
    // late); another instance's is believed only while it keeps reporting in.
    if (job.state === 'running') return (job === local ? now() - (parseBegan.get(job) ?? 0) < PARSE_MAX_MS : age < STALE_MS) ? { status: 'running', stage: job.stage ?? null } : { status: 'none' };
    if (job.state === 'failed') {
      const healed = await healPoisonedReplayGone(id, job);
      if (healed) return healed;
      if (job.reason === 'replay_gone' && await hasArchivedReplay(id)) return { status: 'none' };
      const final = FINAL_REASONS.has(job.reason);
      const defaultBackoff = parseBackoffMs(job.reason, job.attempts);
      const customBackoff = Number.isFinite(job.retry_in_sec) && job.retry_in_sec > 0 ? job.retry_in_sec * 1000 : 0;
      const backoff = Math.max(defaultBackoff, customBackoff);
      if (!final && age >= Math.max(PARSE_RETRY_MS, backoff)) return { status: 'none' };
      // How long until asking again starts a new parse (0: now). A final failure has no such time.
      return { status: 'failed', reason: job.reason, final, ...(final ? {} : { retry_in_sec: Math.max(0, Math.ceil((backoff - age) / 1000)) }) };
    }
    return { status: 'none' };
  }

  async function hasArchivedReplay(id) {
    if (!archive || typeof archive.has !== 'function') return false;
    try { return Boolean(await archive.has(id)); } catch { return false; }
  }

  /**
   * Whether an existing outdated trace can and should be re-parsed from its replay (#365):
   * - Only when `reparseOldTraces` and `pipeline` are enabled and `traceIsOutdated(trace)` is true.
   * - Checks persistent `.dem` archive BEFORE declaring `replayPastKeeping` → `replay_gone`.
   * - Never when a re-parse under `TRACE_BUILD_VERSION` already failed for good (`replay_gone`, `too_large`,
   *   `wrong_match`) unless an archived `.dem` exists for a prior `replay_gone`, or failed within `PARSE_RETRY_MS`,
   *   or when no archived `.dem` exists and the match record's own times prove the replay is past keeping (>14 days):
   *   then the existing trace stays as-is ("unknown" for missing fields).
   */
  async function shouldReparseTrace(matchId, trace) {
    if (!reparseOldTraces || !pipeline || !traceIsOutdated(trace)) return false;
    const id = String(matchId);
    const archived = await hasArchivedReplay(id);
    const { job: marker } = await latestParseRecord(id);
    // "Already tried under today's build" is read per kind of trace: an event trace has a build of its own.
    if (parseMarkerIsCurrentFor(marker, trace)) {
      if (marker.state === 'done') return false;
      if (marker.state === 'failed') {
        const healed = await healPoisonedReplayGone(id, marker);
        if (healed) {
          if (healed.status !== 'none') return false;
        } else {
          if (marker.reason === 'replay_gone' && archived) {
            // An archived `.dem` is available, superseding a prior CDN `replay_gone` marker.
          } else {
            if (FINAL_REASONS.has(marker.reason)) return false;
            if (now() - (marker.at ?? 0) < PARSE_RETRY_MS) return false;
          }
        }
      }
    }
    if (archived) return true;
    const match = await matchOf(matchId);
    if (replayPastKeeping(match, now())) {
      const gone = { state: 'failed', reason: 'replay_gone', verified_gone: true, ...PARSE_MARKER_BUILDS, at: now() };
      parses.set(id, gone);
      await write(`${id}.parse.json`, gone);
      return false;
    }
    return true;
  }

  /**
   * Cross-instance CAS lock around starting a parse (`<matchId>.parse.claim.json`), so two instances receiving
   * `prepare` for the same match in the same moment do not both charge `admit` and download the replay twice.
   * Expired claims (`STALE_MS`, left by a crashed instance) are atomically taken over.
   */
  async function acquireParseClaim(id) {
    if (typeof docs?.getWithMeta !== 'function' || typeof docs?.putIfMatch !== 'function') {
      return { acquired: true, claimed: false, generation: null, token: null };
    }
    const claimKey = `${id}.parse.claim.json`;
    const token = `${runner}:${now()}:${Math.random().toString(36).slice(2, 10)}`;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        const meta = await docs.getWithMeta(claimKey);
        const holder = meta.exists ? meta.value : null;
        if (holder?.runner && holder.runner !== runner && now() - (holder.at ?? 0) < STALE_MS) {
          return { acquired: false, running: true, generation: null, token: null };
        }
        const put = await docs.putIfMatch(claimKey, { runner, token, at: now() }, meta.exists ? meta.generation : '0');
        if (put.ok) return { acquired: true, claimed: true, generation: put.generation ?? null, token };
      } catch (err) {
        log(`parse claim store error match=${id} (${err?.code ?? err?.name ?? 'error'})`);
        return { acquired: true, claimed: false, generation: null, token: null };
      }
    }
    return { acquired: false, running: true, generation: null, token: null };
  }

  async function releaseParseClaim(id, claim) {
    if (!claim?.claimed) return;
    const claimKey = `${id}.parse.claim.json`;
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
   * Parse here. Returns once the job is set up; `done` resolves with how it ended (ready / failed / interrupted).
   * `queued`: as for a review — the queue delivers the job again when this instance is stopped, so a stop leaves
   * it "running" for the next delivery.
   */
  async function executeParse(id, { queued = false, signal, prevFailures = 0, uploadKey = null, priorFailed = null, allowMidway = false } = {}) {
    const priorFails = Number.isInteger(prevFailures) && prevFailures > 0 ? prevFailures : 0;
    const isUpload = typeof uploadKey === 'string' && uploadKey.length > 0;
    const job = { state: 'running', stage: isUpload ? 'downloading' : 'locating', at: now(), ...(priorFails ? { prev_failures: priorFails } : {}) };
    parses.set(id, job);
    parseBegan.set(job, now());
    // Marker writes go one after another, in the order they were made: a slow "downloading" must not land
    // after "failed" and bring a dead parse back to life for other instances.
    let last = Promise.resolve();
    const put = (value) => { last = last.then(() => write(`${id}.parse.json`, value)); return last; };
    // After `stop` (the instance is going away) nothing may say "running" again; how it ended still may.
    let stopped = false;
    const mark = (value) => (stopped && value.state === 'running' ? last : put(value));
    let interrupt;
    const interrupted = new Promise((resolve) => { interrupt = resolve; });
    const stop = () => {
      stopped = true;
      if (job.state !== 'running') return last;
      interrupt({ status: 'interrupted' });
      return put(queued ? { state: 'running', stage: job.stage, at: now(), ...(priorFails ? { prev_failures: priorFails } : {}) } : { state: 'interrupted', at: now() });
    };
    parseStops.set(id, stop);
    await mark({ ...job, runner });
    const began = now();
    const beat = setInterval(() => { if (now() - began > PARSE_MAX_MS) clearInterval(beat); else if (job.state === 'running') { job.at = now(); mark({ ...job, runner }); } }, beatMs ?? BEAT_MS);
    beat.unref?.();
    const work = (async () => {
      let out;
      try {
        const opts = {
          onStage: (stage) => { job.stage = stage; job.at = now(); mark({ ...job, runner }); },
          ...(signal ? { signal } : {}),
          ...(allowMidway ? { allowMidway: true } : {}),
        };
        out = isUpload
          ? await pipeline.runUploaded(id, uploadKey, opts)
          : await pipeline.run(id, opts);
      } catch (error) { log(`parse error match=${id}: ${error?.name ?? 'error'}`); out = { ok: false, reason: 'error' }; } finally { clearInterval(beat); if (parseStops.get(id) === stop) parseStops.delete(id); }
      if (out.ok) {
        traces.evict?.(id);
        job.state = 'done';
        if (parses.get(id) === job) parses.delete(id);
        await mark({ state: 'done', ...PARSE_MARKER_BUILDS, ...(isUpload ? { source: 'upload' } : {}), at: now() });
        log(`parse ready match=${id}${isUpload ? ' source=upload' : ''}`);
        return { status: 'ready' };
      }
      if (isUpload) {
        // Never allow a bad user-uploaded file (e.g. wrong_match or corrupt binary) to overwrite
        // the match's canonical parse marker or disable OpenDota degraded mode on a replay_gone match.
        if (priorFailed && priorFailed.state === 'failed') {
          const restored = { ...priorFailed, at: now() };
          parses.set(id, restored);
          await mark(restored);
        } else {
          if (parses.get(id) === job) parses.delete(id);
          await mark({ state: 'none', at: now() });
        }
        log(`parse upload failed match=${id} reason=${out.reason ?? 'error'}`);
        return { status: 'failed', reason: out.reason ?? 'error' };
      }
      const attempts = priorFails + 1;
      const retryInSec = Number.isFinite(out?.retry_in_sec) && out.retry_in_sec > 0 ? Math.ceil(out.retry_in_sec) : null;
      delete job.prev_failures;
      Object.assign(job, {
        state: 'failed',
        reason: out.reason ?? 'error',
        ...(out.reason === 'replay_gone' ? { verified_gone: true } : {}),
        ...(retryInSec != null ? { retry_in_sec: retryInSec } : {}),
        ...PARSE_MARKER_BUILDS,
        at: now(),
        attempts,
      });
      await mark({ ...job });
      log(`parse failed match=${id} reason=${job.reason} attempts=${attempts}`);
      while (parses.size > MAX_KEPT_JOBS) parses.delete(parses.keys().next().value);
      return { status: 'failed', reason: job.reason, ...(retryInSec != null ? { retry_in_sec: retryInSec } : {}) };
    })();
    const settled = Promise.race([work, interrupted]);
    activeParses.set(id, settled);
    settled.finally(() => { if (activeParses.get(id) === settled) activeParses.delete(id); });
    return { job, done: settled };
  }

  async function beginParse(id, admit, { allowMidway = false } = {}) {
    if (!allowMidway && typeof pveRefusalOf === 'function') {
      const pve = await pveRefusalOf(id);
      if (pve) return pve;
    }
    const existing = await freshTraceOf(id);
    if (existing && !(await shouldReparseTrace(id, existing))) return { status: 'ready' };
    if (!pipeline) return existing ? { status: 'ready' } : { status: 'unavailable' };
    const state = await parseState(id);
    // Running, failed for good, or failed a moment ago: answered as it stands, and nobody is charged for asking.
    if (state.status === 'running') return state;
    if (state.status === 'failed' && (state.final || state.retry_in_sec > 0)) return existing ? { status: 'ready' } : state;
    const claim = await acquireParseClaim(id);
    if (!claim.acquired) return { status: 'running', stage: 'locating' };
    try {
      // Re-check once holding the cross-instance claim: the previous holder may have just finished or marked running.
      if (claim.claimed) {
        const fresh = await freshTraceOf(id);
        if (fresh && !(await shouldReparseTrace(id, fresh))) return { status: 'ready' };
        const post = await parseState(id);
        if (post.status === 'running') return post;
        if (post.status === 'failed' && (post.final || post.retry_in_sec > 0)) return fresh ? { status: 'ready' } : post;
      }
      const refusal = admit ? await admit() : null;
      if (refusal) return { status: 'refused', refusal };
      const { job: prior } = await latestParseRecord(id);
      const prevFailures = priorFailureCount(prior);
      if (dispatch) {
        // Queued: the marker says "running" for every instance; the parse itself arrives as run({ kind: 'parse' }).
        await write(`${id}.parse.json`, { state: 'running', stage: 'locating', at: now(), ...(prevFailures ? { prev_failures: prevFailures } : {}) });
        try { await dispatch({ kind: 'parse', matchId: id, ...(allowMidway ? { allowMidway: true } : {}) }); return { status: 'running', stage: 'locating' }; } catch (error) { log(`parse not queued match=${id} (${error?.message ?? 'error'}): running here`); }
      }
      const { job } = await executeParse(id, { prevFailures, allowMidway });
      return { status: 'running', stage: job.stage };
    } finally {
      if (claim.claimed) await releaseParseClaim(id, claim);
    }
  }

  const isUploadAllowedRecord = (state, prior) => {
    const canCdnParse = typeof pipeline?.run === 'function';
    if (!canCdnParse) return true;
    if (state?.status === 'failed' && (state.reason === 'replay_gone' || state.reason === 'no_replay_url')) return true;
    // Preserve upload eligibility after a `no_replay_url` failure ages out of the 5-minute retry projection
    // (`parseState`), covering the full 10-minute signed upload URL lifetime plus grace.
    if (prior?.state === 'failed') {
      if (prior.reason === 'replay_gone') return true;
      if (prior.reason === 'no_replay_url' && now() - (prior.at ?? 0) < UPLOAD_ELIGIBILITY_MS) return true;
    }
    return false;
  };

  async function canUploadFor(matchId) {
    const id = String(matchId);
    const state = await parseState(id);
    if (state.status === 'running') return false;
    const { job: prior } = await latestParseRecord(id);
    return isUploadAllowedRecord(state, prior);
  }

  async function beginUploadedParse(id, uploadKey, admit, { allowMidway = false } = {}) {
    if (!allowMidway && typeof pveRefusalOf === 'function') {
      const pve = await pveRefusalOf(id);
      if (pve) return { result: pve, done: null };
    }
    const existing = await freshTraceOf(id);
    if (existing) return { result: { status: 'ready' }, done: null };
    if (!pipeline || typeof pipeline.runUploaded !== 'function') return { result: { status: 'unavailable' }, done: null };
    const state = await parseState(id);
    if (state.status === 'running') return { result: state, done: null };
    const { job: initialPrior } = await latestParseRecord(id);
    if (!allowMidway && !isUploadAllowedRecord(state, initialPrior)) return { result: { status: 'upload_not_allowed' }, done: null };
    const claim = await acquireParseClaim(id);
    if (!claim.acquired) return { result: { status: 'running', stage: 'downloading' }, done: null };
    try {
      let prior = initialPrior;
      if (claim.claimed) {
        const fresh = await freshTraceOf(id);
        if (fresh) return { result: { status: 'ready' }, done: null };
        const post = await parseState(id);
        if (post.status === 'running') return { result: post, done: null };
        prior = (await latestParseRecord(id)).job;
        if (!allowMidway && !isUploadAllowedRecord(post, prior)) return { result: { status: 'upload_not_allowed' }, done: null };
      }
      const refusal = admit ? await admit() : null;
      if (refusal) return { result: { status: 'refused', refusal }, done: null };
      const started = await executeParse(id, {
        uploadKey,
        priorFailed: prior?.state === 'failed' ? prior : null,
        allowMidway,
      });
      return { result: { status: 'running', stage: started.job.stage }, done: started.done };
    } finally {
      if (claim.claimed) await releaseParseClaim(id, claim);
    }
  }

  /**
   * Parse a user-uploaded `.dem` object (`uploads/<matchId>/<hex>.dem`) via the private worker.
   * Unlike `prepare()`, overrides prior `replay_gone` / failed markers, awaits worker verification so
   * Cloud Run keeps the request alive, clears stale `replay_gone` on success, and never poisons the
   * match marker if the uploaded file fails validation.
   *
   * Serializes/joins concurrent starts per match via the shared `preparing` map synchronously BEFORE
   * the first `await`, so simultaneous `prepareUploaded()` or `prepare()` calls on this instance
   * invoke admission once and never launch duplicate parses (while never propagating one caller's
   * per-IP 429 refusal to another concurrent caller).
   */
  async function prepareUploaded(matchId, uploadKey, { admit, allowMidway = false } = {}) {
    const id = String(matchId);
    if (!isUploadKeyFor(uploadKey, id)) return { status: 'invalid_upload_key' };
    if (!pipeline || typeof pipeline.runUploaded !== 'function') {
      const existing = await freshTraceOf(id);
      return existing ? { status: 'ready' } : { status: 'unavailable' };
    }
    let retries = 0;
    while (preparing.has(id) && retries < 5) {
      const pending = preparing.get(id);
      if (pending.kind === 'upload') {
        const res = await pending.promise;
        if (res?.status !== 'refused') return res;
        retries += 1;
        continue;
      }
      // Serialize behind an in-flight CDN `prepare()`: join if it started or found a trace,
      // otherwise fall through (e.g. `prepare()` hit `replay_gone` or was refused) to run this upload.
      const res = await pending.promise.catch(() => null);
      if (res?.status === 'running' || res?.status === 'ready') return res;
      retries += 1;
    }
    let done = null;
    let entry;
    const p = beginUploadedParse(id, uploadKey, admit, { allowMidway })
      .then((out) => {
        done = out.done;
        return out.result;
      })
      .finally(() => {
        if (preparing.get(id) === entry) preparing.delete(id);
      });
    entry = { kind: 'upload', promise: p };
    preparing.set(id, entry);
    const result = await p;
    return done ? await done : result;
  }

  /**
   * Start (or join) parsing this match's replay. Never throws; never waits for the parse.
   * Never propagates one caller's per-IP refusal to a different concurrent caller.
   */
  function prepare(matchId, { admit, allowMidway = false } = {}) {
    const id = String(matchId);
    const runAttempt = (retried = 0) => {
      const pending = preparing.get(id);
      if (pending) {
        return pending.promise.then((res) => (
          res?.status === 'refused' && retried < 4 ? runAttempt(retried + 1) : res
        ));
      }
      let entry;
      const p = beginParse(id, admit, { allowMidway }).finally(() => {
        if (preparing.get(id) === entry) preparing.delete(id);
      });
      entry = { kind: 'parse', promise: p };
      preparing.set(id, entry);
      return p;
    };
    return runAttempt();
  }

  async function claimReparse(id, trace, admitParse) {
    if (!reparseOldTraces || !pipeline || !traceIsOutdated(trace)) return false;
    if (reparseClaims.has(id)) {
      await reparseClaims.get(id);
      return false;
    }
    const p = (async () => {
      if (preparing.has(id)) await preparing.get(id).promise.catch(() => null);
      if (activeParses.has(id) || reparsing.has(id) || (await parseState(id)).status === 'running') return false;
      const latest = (await freshTraceOf(id)) ?? trace;
      if (!(await shouldReparseTrace(id, latest))) return false;
      if (admitParse) {
        const refusal = await admitParse();
        if (refusal) {
          log(`trace reparse skipped match=${id} reason=${refusal.body?.code ?? 'refused'}`);
          return false;
        }
      }
      return true;
    })().finally(() => reparseClaims.delete(id));
    reparseClaims.set(id, p);
    return p;
  }

  /**
   * Join an in-flight parse or re-parse an outdated trace in place, deduplicated per match, without ever deleting the
   * stored trace if the replay is gone or the download fails.
   */
  async function upgradeOutdatedTrace(matchId, fallbackTrace, { allowStart = true, signal } = {}) {
    const id = String(matchId);
    if (preparing.has(id)) await raceSignal(preparing.get(id).promise.catch(() => null), signal);
    if (activeParses.has(id)) {
      await raceSignal(activeParses.get(id), signal);
      traces.evict?.(id);
      return (await traces.get(id)) ?? fallbackTrace;
    }
    while ((await parseState(id)).status === 'running') {
      if (activeParses.has(id)) {
        await raceSignal(activeParses.get(id), signal);
        break;
      }
      await sleepSignal(Math.min(1000, beatMs ?? 250), signal);
    }
    const postWait = await freshTraceOf(id);
    if (postWait && !traceIsOutdated(postWait)) return postWait;
    if (!allowStart) return postWait ?? fallbackTrace;

    let entry = reparsing.get(id);
    if (!entry) {
      const abort = new AbortController();
      entry = {
        waiters: 0,
        abort,
        promise: (async () => {
          if (!(await shouldReparseTrace(id, postWait ?? fallbackTrace))) return (await freshTraceOf(id)) ?? fallbackTrace;
          if (activeParses.has(id)) {
            await activeParses.get(id);
            traces.evict?.(id);
            return (await traces.get(id)) ?? fallbackTrace;
          }
          const claim = await acquireParseClaim(id);
          if (!claim.acquired) {
            const waitStepMs = Math.min(1000, beatMs ?? 250);
            for (let i = 0; i < 10 && (await parseState(id)).status !== 'running'; i += 1) {
              const fresh = await freshTraceOf(id);
              if (fresh && !traceIsOutdated(fresh)) return fresh;
              const holder = (await docs?.getWithMeta?.(`${id}.parse.claim.json`).catch(() => null))?.value;
              if (!holder?.runner || now() - (holder.at ?? 0) >= STALE_MS) break;
              await sleepSignal(waitStepMs, abort.signal);
            }
            while ((await parseState(id)).status === 'running') {
              await sleepSignal(waitStepMs, abort.signal);
            }
            return (await freshTraceOf(id)) ?? fallbackTrace;
          }
          let claimReleased = false;
          const releaseNow = async () => {
            if (!claim.claimed || claimReleased) return;
            claimReleased = true;
            await releaseParseClaim(id, claim);
          };
          try {
            if (claim.claimed) {
              const fresh = await freshTraceOf(id);
              if (fresh && !traceIsOutdated(fresh)) return fresh;
              if ((await parseState(id)).status === 'running') {
                await releaseNow();
                while ((await parseState(id)).status === 'running') {
                  await sleepSignal(Math.min(1000, beatMs ?? 250), abort.signal);
                }
                return (await freshTraceOf(id)) ?? fallbackTrace;
              }
            }
            log(`trace reparse start match=${id} target_build=${TRACE_BUILD_VERSION}`);
            const { done } = await executeParse(id, { signal: abort.signal });
            await releaseNow();
            const res = await done;
            if (res?.status === 'ready') {
              traces.evict?.(id);
              const fresh = await traces.get(id);
              if (fresh) return fresh;
            }
            log(`trace reparse kept-old match=${id} reason=${res?.reason ?? res?.status ?? 'unknown'}`);
            return (await traces.get(id)) ?? fallbackTrace;
          } finally {
            await releaseNow();
          }
        })().finally(() => reparsing.delete(id)),
      };
      reparsing.set(id, entry);
    }
    entry.waiters += 1;
    let released = false;
    const release = (reason) => {
      if (released) return;
      released = true;
      entry.waiters -= 1;
      if (entry.waiters <= 0 && reason !== undefined) entry.abort.abort(reason);
    };
    const onAbort = () => release(signal?.reason ?? new DOMException('The operation timed out.', 'TimeoutError'));
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await raceSignal(entry.promise, signal);
    } finally {
      signal?.removeEventListener('abort', onAbort);
      release(undefined);
    }
  }

  /** Execute a queued parse task delivered to `service.run({ kind: 'parse' })`. */
  async function runQueuedParse(matchId, { allowMidway = false } = {}) {
    const existing = await traces.get(matchId);
    if (existing && !(await shouldReparseTrace(matchId, existing))) return { status: 'ready' };
    if (!pipeline) return existing ? { status: 'ready' } : { status: 'unavailable' };
    const { job: latest } = await latestParseRecord(matchId);
    if (latest?.state === 'running' && latest.runner && latest.runner !== runner && now() - (latest.at ?? 0) < BUSY_MS) return { status: 'busy' };
    // A stale or duplicate queue delivery must not re-run a final failure or bypass failure backoff.
    if (latest?.state === 'failed') {
      const archived = latest.reason === 'replay_gone' ? await hasArchivedReplay(matchId) : false;
      if (!archived) {
        const final = FINAL_REASONS.has(latest.reason);
        const age = now() - (latest.at ?? 0);
        const customBackoff = Number.isFinite(latest.retry_in_sec) && latest.retry_in_sec > 0 ? latest.retry_in_sec * 1000 : 0;
        const backoff = Math.max(parseBackoffMs(latest.reason, latest.attempts), customBackoff);
        if (final || age < backoff) return { status: 'failed', reason: latest.reason };
      }
    }
    // Looked at last, with no await before the job is registered: a background start here in the meantime is seen.
    if (parses.get(matchId)?.state === 'running' || preparing.has(String(matchId))) return { status: 'busy' };
    return await (await executeParse(matchId, { queued: true, prevFailures: priorFailureCount(latest), allowMidway })).done;
  }

  /**
   * Wait until an in-flight parse (local `activeParses` or remote dispatched parse) settles,
   * bounded by `timeoutMs` and optional `signal`. Never throws on timeout or abort.
   */
  async function waitForParse(matchId, { timeoutMs = PARSE_MAX_MS, pollMs = Math.min(1000, beatMs ?? 250), signal } = {}) {
    const id = String(matchId);
    if (signal?.aborted) return { status: 'aborted' };

    const boundMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : PARSE_MAX_MS;
    const stepMs = Number.isFinite(pollMs) && pollMs > 0 ? Math.min(pollMs, boundMs) : 250;
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    if (signal) signal.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException('Parse wait timed out.', 'TimeoutError'));
    }, boundMs);
    timer.unref?.();

    try {
      while (preparing.has(id)) {
        const pending = preparing.get(id);
        await raceSignal(pending.promise.catch(() => null), controller.signal);
        if (controller.signal.aborted) return { status: timedOut ? 'timeout' : 'aborted' };
      }
      if (activeParses.has(id)) {
        return await raceSignal(activeParses.get(id), controller.signal);
      }
      while (true) {
        if (controller.signal.aborted) return { status: timedOut ? 'timeout' : 'aborted' };
        if (activeParses.has(id)) {
          return await raceSignal(activeParses.get(id), controller.signal);
        }
        const state = await parseState(id);
        if (state.status !== 'running') {
          if (await freshTraceOf(id)) return { status: 'ready' };
          return state;
        }
        await sleepSignal(stepMs, controller.signal);
      }
    } catch {
      if (timedOut) return { status: 'timeout' };
      if (controller.signal.aborted) return { status: 'aborted' };
      return { status: 'failed' };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }
  }

  async function stopAll() {
    await Promise.all([...parseStops.values()].map((stop) => stop()));
  }

  return {
    freshTraceOf,
    latestParseRecord,
    priorFailureCount,
    healPoisonedReplayGone,
    parseState,
    canUploadFor,
    shouldReparseTrace,
    upgradeOutdatedTrace,
    prepare,
    waitForParse,
    prepareUploaded,
    claimReparse,
    executeParse,
    runQueuedParse,
    stopAll,
  };
}
