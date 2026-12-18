/**
 * Match id → stored match trace: find the replay, download it, run the
 * extractor, compact the output, store it. One function, all IO injected.
 *
 *   locating → downloading → extracting → building → storing
 *
 * Safety:
 * - The replay address comes from the match record (OpenDota's replay_url,
 *   or cluster + salt from the GC) and must be a Valve / Perfect World
 *   replay host (discovery.js); the download refuses private addresses and
 *   never follows redirects (download.js). Nothing a visitor sends is part
 *   of that address.
 * - Size caps on the download and on the extractor's input and output
 *   (capacity.js), a deadline per stage, and the working directory is
 *   removed whatever happens.
 * - The extractor must report the match id that was asked for.
 * - Optional persistent `.dem` archive (`archive`): checked before Valve CDN
 *   (bypassing the 14-day TTL for archived matches) and written best-effort
 *   only AFTER `summary.match_id === id` and trace build succeed.
 *
 * A failure is a `reason`, never an exception:
 *   no_match · no_replay_url · replay_gone · download_failed · too_large ·
 *   extract_failed · wrong_match · store_failed · timeout · file_not_found ·
 *   invalid_replay · no_extractor
 */
import { createWriteStream } from 'node:fs';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { gzipSync } from 'node:zlib';
import { REPLAY_MAX_DEMO_BYTES, REPLAY_MAX_DOWNLOAD_BYTES, REPLAY_MAX_OUTPUT_BYTES } from '../matchReview/replayIngest/capacity.js';
import { isReplayUrl, replayUrl, replayUrlIsFor } from '../matchReview/replayIngest/discovery.js';
import { downloadReplay } from '../matchReview/replayIngest/edgeDownload.js';
import { runExtractor } from '../matchReview/replayIngest/extractor.js';
import { buildTraceFromExtract } from './traceBuild.js';
import { isMidwayTrace } from '../../packages/review-engine/src/trace/midway.js';

function isValidBuiltTrace(trace, expectedMatchId) {
  if (!trace || typeof trace !== 'object') return false;
  if (isMidwayTrace(trace)) {
    return String(trace.match_id) === String(expectedMatchId)
      && Array.isArray(trace.heroes)
      && trace.heroes.length === 4;
  }
  return Array.isArray(trace.heroes) && trace.heroes.length === 10 && trace.n >= 60;
}

export const PIPELINE_STAGES = ['locating', 'downloading', 'extracting', 'building', 'storing'];
const DEADLINE_MS = { downloading: 180_000, extracting: 360_000, building: 120_000 };
const ARCHIVE_STORE_TIMEOUT_MS = 60_000;
export const MAX_LOCAL_COMPRESSED_DEMO_BYTES = 600 * 1024 * 1024;
const EXPIRED_DOWNLOAD_REASONS = new Set(['download_failed', 'timeout']);
const fail = (reason) => ({ ok: false, reason });
const hostOf = (url) => { try { return typeof url === 'string' ? new URL(url).hostname : null; } catch { return null; } };
const elapsedMs = (since, now) => Math.max(0, Math.round(now - since));
const metricNum = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

/** Valve keeps a game's replay for about two weeks. */
export const REPLAY_KEPT_DAYS = 14;
/** No game lasts this long: when the record gives no duration, the game ended at most this long after it began. */
export const LONGEST_GAME_HOURS = 24;
/** Freshly ended games may take several minutes for Valve / Perfect World CDN upload and edge propagation. */
export const REPLAY_UPLOAD_GRACE_MS = 45 * 60_000;
/** Conservative upload-grace window when the match record lacks a duration (Unknown is not false). */
export const UNKNOWN_DURATION_UPLOAD_GRACE_MS = 3 * 3600_000;
/** Backoff in seconds when a freshly ended match's replay URL returns 404/410 while still uploading. */
export const REPLAY_UPLOAD_RETRY_SEC = 90;

/**
 * Identify a replay binary's format purely from its leading magic bytes:
 *   - `PBDEMS2` -> `'dem'` (uncompressed Source 2 demo)
 *   - `BZh[1-9]` -> `'bz2'` (bzip2-compressed demo)
 *   - `0x28 0xb5 0x2f 0xfd` -> `'zstd'` (zstd-compressed demo)
 * @param {Buffer | Uint8Array} buf
 * @returns {'dem' | 'bz2' | 'zstd' | null}
 */
export function sniffReplayMagic(buf) {
  if (!buf || typeof buf === 'string' || !Number.isInteger(buf.length) || buf.length < 4) return null;
  if (buf.length >= 7 && Buffer.from(buf.subarray(0, 7)).toString('latin1') === 'PBDEMS2') return 'dem';
  if (buf[0] === 0x42 && buf[1] === 0x5a && buf[2] === 0x68 && buf[3] >= 0x31 && buf[3] <= 0x39) return 'bz2';
  if (buf[0] === 0x28 && buf[1] === 0xb5 && buf[2] === 0x2f && buf[3] === 0xfd) return 'zstd';
  return null;
}

/**
 * Did this game end longer ago than replays are kept — for certain? "Gone" is final, so it is said only when
 * the match record's own times prove it:
 * - no start time: not known, so no (the reader may try again);
 * - start and duration: the end is known;
 * - a start with no duration (some sources give none): the end is somewhere within LONGEST_GAME_HOURS of the
 *   start, and it is "gone" only if even the latest possible end is past keeping. A game that began 14 days
 *   and ten minutes ago may have ended inside the two weeks: not said.
 * @param {{ start_time?: number, duration?: number | null } | null | undefined} match  the match record (start_time in Unix seconds)
 * @param {number} nowMs
 */
export function replayPastKeeping(match, nowMs) {
  const start = match?.start_time;
  if (!Number.isFinite(start) || start <= 0 || !Number.isFinite(nowMs)) return false;
  const lasted = Number.isFinite(match.duration) && match.duration > 0 ? match.duration : LONGEST_GAME_HOURS * 3600;
  return nowMs - (start + lasted) * 1000 > REPLAY_KEPT_DAYS * 86_400_000;
}

/**
 * Could this game's replay still be uploading to Valve / Perfect World CDN edges?
 * A freshly ended match can return HTTP 404 from replay hosts for several minutes after match end before
 * turning 200 OK; treating that 404 as final `replay_gone` permanently locks out the match.
 * @param {{ start_time?: number, duration?: number | null } | null | undefined} match  the match record (start_time in Unix seconds)
 * @param {number} nowMs
 */
export function replayStillUploading(match, nowMs) {
  const start = match?.start_time;
  if (!Number.isFinite(start) || start <= 0 || !Number.isFinite(nowMs)) return false;
  const startMs = start * 1000;
  if (nowMs < startMs) return false;
  if (Number.isFinite(match.duration) && match.duration > 0) {
    const endMs = (start + match.duration) * 1000;
    return nowMs - endMs < REPLAY_UPLOAD_GRACE_MS;
  }
  return nowMs - startMs < UNKNOWN_DURATION_UPLOAD_GRACE_MS;
}

async function bestEffortArchive(archive, id, demoPath, meta, log) {
  if (!archive || typeof archive.storeFile !== 'function') return null;
  try {
    const res = await archive.storeFile(id, demoPath, meta, {
      timeoutMs: ARCHIVE_STORE_TIMEOUT_MS,
      signal: AbortSignal.timeout(ARCHIVE_STORE_TIMEOUT_MS),
    });
    if (res && res.archived === false && res.reason) {
      log(`trace archive skipped match=${id} reason=${res.reason}`);
    }
    return res;
  } catch (err) {
    log(`trace archive error match=${id}: ${err?.name ?? 'error'}`);
    return null;
  }
}

/**
 * Parse a local `.dem` / `.dem.bz2` / `.dem.zst` replay file into a verified `.trace.json.gz`.
 * Validates file existence, byte bounds, leading magic bytes, and `Number(summary?.match_id) === id`.
 * Never throws; returns `{ ok: true, bytes, demo_bytes, format, ms }` or `{ ok: false, reason }`.
 *
 * @param {{
 *   matchId: number | string,
 *   demPath: string,
 *   extractorBin: string,
 *   store: { put: (matchId: number | string, body: Buffer) => Promise<void> },
 *   archive?: { storeFile?: Function } | null,
 *   workRoot?: string,
 *   runExtractorImpl?: typeof runExtractor,
 *   buildImpl?: typeof buildTraceFromExtract,
 *   onStage?: (stage: string) => void,
 *   signal?: AbortSignal,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 * }} o
 */
export async function parseLocalDemFile({
  matchId,
  demPath,
  extractorBin,
  store,
  archive = null,
  workRoot,
  runExtractorImpl = runExtractor,
  buildImpl = buildTraceFromExtract,
  onStage = () => {},
  onTimings = null,
  archiveSource = 'local_dem',
  signal,
  now = () => Date.now(),
  log = () => {},
}) {
  const id = Number(matchId);
  if (!Number.isSafeInteger(id) || id <= 0) return fail('no_match');
  if (!extractorBin || typeof extractorBin !== 'string' || !extractorBin.trim()) return fail('no_extractor');
  if (!demPath || typeof demPath !== 'string') return fail('file_not_found');

  const started = now();
  let extractingMs = null;
  let buildingMs = null;
  let storingMs = null;
  const emitTimings = () => onTimings?.({ extracting_ms: extractingMs, building_ms: buildingMs, storing_ms: storingMs });
  const within = (stage) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(DEADLINE_MS[stage])]) : AbortSignal.timeout(DEADLINE_MS[stage]));

  let info;
  try {
    info = await stat(demPath);
  } catch {
    return fail('file_not_found');
  }
  if (!info.isFile()) return fail('file_not_found');
  if (info.size < 1024) return fail('invalid_replay');

  let format;
  try {
    const fh = await open(demPath, 'r');
    try {
      const head = Buffer.alloc(16);
      const { bytesRead } = await fh.read(head, 0, 16, 0);
      format = sniffReplayMagic(head.subarray(0, bytesRead));
    } finally {
      await fh.close();
    }
  } catch {
    return fail('file_not_found');
  }
  if (!format) return fail('invalid_replay');
  const maxBytes = format === 'dem' ? REPLAY_MAX_DEMO_BYTES : MAX_LOCAL_COMPRESSED_DEMO_BYTES;
  if (info.size > maxBytes) return fail('too_large');

  let dir = null;
  try {
    dir = await mkdtemp(join(workRoot ?? tmpdir(), 'trace-local-'));
    const out = join(dir, 'out');

    onStage('extracting');
    const extractBegan = now();
    let summary;
    try {
      summary = await runExtractorImpl(
        extractorBin,
        [demPath, out, '--max-bytes', String(REPLAY_MAX_DEMO_BYTES), '--max-output-bytes', String(REPLAY_MAX_OUTPUT_BYTES), '--quiet'],
        within('extracting'),
      );
    } catch (error) {
      extractingMs = elapsedMs(extractBegan, now());
      emitTimings();
      log(`local dem extract failed match=${id}: ${error?.message ?? 'error'}`);
      return fail(signal?.aborted ? 'timeout' : 'extract_failed');
    }
    extractingMs = elapsedMs(extractBegan, now());
    if (Number(summary?.match_id) !== id) {
      emitTimings();
      return fail('wrong_match');
    }

    onStage('building');
    const buildBegan = now();
    let body;
    try {
      const trace = await buildImpl(
        out,
        { match_id: id, extractor: { trace_version: summary.trace_version ?? null, clock: summary.clock ?? null } },
        within('building'),
      );
      if (!isValidBuiltTrace(trace, id)) {
        buildingMs = elapsedMs(buildBegan, now());
        emitTimings();
        return fail('extract_failed');
      }
      body = gzipSync(JSON.stringify(trace));
    } catch (error) {
      buildingMs = elapsedMs(buildBegan, now());
      emitTimings();
      log(`local dem build failed match=${id}: ${error?.name ?? 'error'}`);
      return fail('extract_failed');
    }
    buildingMs = elapsedMs(buildBegan, now());

    onStage('storing');
    const storeBegan = now();
    try {
      await store.put(id, body);
    } catch {
      storingMs = elapsedMs(storeBegan, now());
      emitTimings();
      return fail('store_failed');
    }
    storingMs = elapsedMs(storeBegan, now());
    emitTimings();

    await bestEffortArchive(archive, id, demPath, { match_id: String(id), bytes: String(info.size), source: archiveSource }, log);

    const ms = elapsedMs(started, now());
    log(`local dem ready match=${id} format=${format} demo_bytes=${info.size} trace_bytes=${body.length} ms=${ms}`);
    return { ok: true, bytes: body.length, demo_bytes: info.size, format, ms, source: archiveSource };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Stream a user-uploaded replay from temporary GCS key `uploads/<matchId>/<hex>.dem`,
 * enforce `REPLAY_MAX_DOWNLOAD_BYTES` (256 MB), verify magic bytes + `summary.match_id === id`,
 * store the verified trace, promote verified bytes to `archive`, and ALWAYS delete the temp
 * upload object in `finally` regardless of success or failure.
 *
 * @param {{
 *   matchId: number | string,
 *   uploadKey: string,
 *   bucket: { file: (key: string) => { downloadStream: Function, delete: Function } },
 *   extractorBin: string,
 *   store: { put: (matchId: number | string, body: Buffer) => Promise<void> },
 *   archive?: { storeFile?: Function } | null,
 *   maxBytes?: number,
 *   workRoot?: string,
 *   worker?: string,
 *   keepUploadOnTransient?: boolean,
 *   runExtractorImpl?: typeof runExtractor,
 *   buildImpl?: typeof buildTraceFromExtract,
 *   parseLocalDemImpl?: typeof parseLocalDemFile,
 *   onStage?: (stage: string) => void,
 *   onMetrics?: ((record: any) => void) | null,
 *   stageLog?: ((line: string) => void) | null,
 *   signal?: AbortSignal,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 * }} o
 */
export async function parseUploadedDem({
  matchId,
  uploadKey,
  bucket,
  extractorBin,
  store,
  archive = null,
  maxBytes = REPLAY_MAX_DOWNLOAD_BYTES,
  workRoot,
  worker = 'local',
  keepUploadOnTransient = false,
  runExtractorImpl = runExtractor,
  buildImpl = buildTraceFromExtract,
  parseLocalDemImpl = parseLocalDemFile,
  onStage = () => {},
  onMetrics = null,
  stageLog = undefined,
  signal,
  now = () => Date.now(),
  log = () => {},
}) {
  const id = Number(matchId);
  if (!Number.isSafeInteger(id) || id <= 0) return fail('no_match');
  if (!isUploadKeyFor(uploadKey, id)) return fail('invalid_upload_key');
  if (!bucket || typeof bucket.file !== 'function') return fail('upload_not_configured');

  const emitStageLog = stageLog === undefined ? log : stageLog;
  const started = now();
  let downloadingMs = null;
  let extractingMs = null;
  let buildingMs = null;
  let storingMs = null;
  let demoBytes = null;
  let traceBytes = null;
  let outcomeOk = false;
  let outcomeReason = null;
  const finish = (ok, reason = null, detail = null) => {
    outcomeOk = Boolean(ok);
    outcomeReason = reason;
    const totalMs = elapsedMs(started, now());
    const record = {
      event: 'trace_pipeline',
      match: id,
      ok,
      host: 'upload',
      worker,
      locating_ms: 0,
      downloading_ms: downloadingMs,
      extracting_ms: extractingMs,
      building_ms: buildingMs,
      storing_ms: storingMs,
      total_ms: totalMs,
      demo_bytes: demoBytes,
      trace_bytes: traceBytes,
      reason,
      ...(detail ? { detail } : {}),
    };
    onMetrics?.(record);
    emitStageLog?.(JSON.stringify(record));
    return ok ? { ok: true, bytes: traceBytes, demo_bytes: demoBytes, ms: totalMs, source: 'upload' } : fail(reason);
  };

  const within = (stage) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(DEADLINE_MS[stage])]) : AbortSignal.timeout(DEADLINE_MS[stage]));
  const uploadFile = bucket.file(uploadKey);
  let dir = null;

  try {
    onStage('downloading');
    dir = await mkdtemp(join(workRoot ?? tmpdir(), 'trace-upload-'));
    const demo = join(dir, 'replay.dem');
    const dlBegan = now();
    try {
      const fetched = await uploadFile.downloadStream(demo, { maxBytes, signal: within('downloading') });
      downloadingMs = elapsedMs(dlBegan, now());
      demoBytes = fetched?.bytes ?? null;
    } catch (error) {
      downloadingMs = elapsedMs(dlBegan, now());
      if (error?.code === 404) return finish(false, 'file_not_found', 'upload_missing');
      if (error?.code === 'too_large') return finish(false, 'too_large', 'upload_too_large');
      if (signal?.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError') return finish(false, 'timeout');
      log(`trace upload download failed match=${id}: ${error?.code ?? error?.name ?? 'error'}`);
      return finish(false, 'download_failed');
    }

    const parsed = await parseLocalDemImpl({
      matchId: id,
      demPath: demo,
      extractorBin,
      store,
      archive,
      workRoot,
      runExtractorImpl,
      buildImpl,
      onStage,
      onTimings: (t) => {
        if (t?.extracting_ms != null) extractingMs = t.extracting_ms;
        if (t?.building_ms != null) buildingMs = t.building_ms;
        if (t?.storing_ms != null) storingMs = t.storing_ms;
      },
      archiveSource: 'upload',
      signal,
      now,
      log,
    });
    if (!parsed.ok) return finish(false, parsed.reason ?? 'extract_failed');
    traceBytes = parsed.bytes ?? null;
    if (parsed.demo_bytes != null) demoBytes = parsed.demo_bytes;
    return finish(true);
  } finally {
    const keepForFallback = keepUploadOnTransient
      && !outcomeOk
      && (signal?.aborted || outcomeReason == null || UPLOAD_FALLBACK_ON.has(outcomeReason));
    if (!keepForFallback) {
      try {
        await uploadFile.delete();
      } catch (err) {
        if (err?.code !== 404) {
          log(`trace upload cleanup failed match=${id} key=${uploadKey}: ${err?.code ?? err?.name ?? 'error'}`);
        }
      }
    }
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * @param {{
 *   getMatchDetail: (id: number) => Promise<any>,
 *   extractorBin: string,
 *   store: { put: (matchId: number | string, body: Buffer) => Promise<void> },
 *   archive?: { has: (id: number | string) => Promise<boolean>, fetchToFile: (id: number | string, dest: string, o?: any) => Promise<{ ok?: boolean, bytes: number }>, storeFile?: (id: number | string, src: string, meta?: any, o?: any) => Promise<any> } | null,
 *   replayArchive?: any,
 *   workRoot?: string,
 *   fetchReplayImpl?: (url: string, o: { signal: AbortSignal }) => Promise<any>,
 *   downloadImpl?: typeof downloadReplay,
 *   runExtractorImpl?: typeof runExtractor,
 *   buildImpl?: typeof buildTraceFromExtract,
 *   maxDownloadBytes?: number,
 *   worker?: string,
 *   log?: (msg: string) => void,
 *   stageLog?: ((line: string) => void) | null,
 *   onMetrics?: ((record: any) => void) | null,
 *   now?: () => number,
 * }} deps
 */
export function createTracePipeline(deps) {
  const { getMatchDetail, extractorBin, store } = deps;
  const archive = deps.archive ?? deps.replayArchive ?? null;
  const nowMs = deps.now ?? (() => Date.now());
  // A test passes fetchReplayImpl (one response); otherwise the download goes edge by edge (edgeDownload.js).
  const fetchReplayImpl = deps.fetchReplayImpl ?? null;
  const downloadImpl = deps.downloadImpl ?? downloadReplay;
  const runExtractorImpl = deps.runExtractorImpl ?? runExtractor;
  const buildImpl = deps.buildImpl ?? buildTraceFromExtract;
  const maxDownload = deps.maxDownloadBytes ?? REPLAY_MAX_DOWNLOAD_BYTES;
  const worker = typeof deps.worker === 'string' && deps.worker ? deps.worker : 'local';
  const log = deps.log ?? (() => {});
  const stageLog = deps.stageLog === undefined ? log : deps.stageLog;
  const onMetrics = typeof deps.onMetrics === 'function' ? deps.onMetrics : null;

  /** @param {number | string} matchId @param {{ onStage?: (stage: string) => void, signal?: AbortSignal, archiveOnly?: boolean }} [o] */
  async function run(matchId, { onStage = () => {}, signal, archiveOnly = false } = {}) {
    const id = Number(matchId);
    if (!Number.isSafeInteger(id) || id <= 0) return fail('no_match');
    const started = nowMs();
    let dir = null;
    let host = null;
    let locatingMs = null;
    let downloadingMs = null;
    let extractingMs = null;
    let buildingMs = null;
    let storingMs = null;
    let demoBytes = null;
    let traceBytes = null;
    const finish = (ok, reason = null, detail = null, extra = null) => {
      const totalMs = elapsedMs(started, nowMs());
      const record = {
        event: 'trace_pipeline',
        match: id,
        ok,
        host,
        worker,
        locating_ms: locatingMs,
        downloading_ms: downloadingMs,
        extracting_ms: extractingMs,
        building_ms: buildingMs,
        storing_ms: storingMs,
        total_ms: totalMs,
        demo_bytes: demoBytes,
        trace_bytes: traceBytes,
        reason,
        ...(detail ? { detail } : {}),
      };
      onMetrics?.(record);
      stageLog?.(JSON.stringify(record));
      return ok
        ? { ok: true, bytes: traceBytes, ms: totalMs, source: host === 'archive' ? 'archive' : 'cdn' }
        : (extra ? { ok: false, reason, ...extra } : fail(reason));
    };
    const within = (stage) => (signal ? AbortSignal.any([signal, AbortSignal.timeout(DEADLINE_MS[stage])]) : AbortSignal.timeout(DEADLINE_MS[stage]));
    try {
      onStage('locating');
      const locateBegan = nowMs();
      // Archive-first: check persistent `.dem` archive before Valve 14-day TTL or CDN lookup.
      let archivedHit = false;
      if (archive && typeof archive.has === 'function') {
        try { archivedHit = Boolean(await archive.has(id)); } catch { archivedHit = false; }
      }

      let raw = null;
      let pastKeeping = false;
      let stillUploading = false;
      let gcExpired = false;
      let url = null;
      let loadedFromArchive = false;

      if (archivedHit) {
        locatingMs = elapsedMs(locateBegan, nowMs());
        host = 'archive';
        onStage('downloading');
        dir = await mkdtemp(join(deps.workRoot ?? tmpdir(), 'trace-'));
        const demo = join(dir, 'replay.dem');
        const dlBegan = nowMs();
        try {
          const fetched = await archive.fetchToFile(id, demo, { maxBytes: maxDownload, signal: within('downloading') });
          downloadingMs = elapsedMs(dlBegan, nowMs());
          demoBytes = fetched?.bytes ?? 0;
          if (demoBytes >= 1024) {
            loadedFromArchive = true;
          } else {
            log(`trace archive too_small match=${id} bytes=${demoBytes}; falling back`);
            await rm(demo, { force: true }).catch(() => {});
            demoBytes = null;
            downloadingMs = null;
          }
        } catch (error) {
          downloadingMs = elapsedMs(dlBegan, nowMs());
          if (signal?.aborted) return finish(false, 'timeout', 'caller_aborted');
          if (archiveOnly) return finish(false, error?.code === 'too_large' ? 'too_large' : 'download_failed', 'archive_fetch_failed');
          log(`trace archive fetch failed match=${id}: ${error?.code ?? error?.name ?? 'error'}; falling back to CDN`);
          await rm(demo, { force: true }).catch(() => {});
          downloadingMs = null;
        }
      }

      if (!loadedFromArchive) {
        if (archiveOnly) {
          locatingMs = locatingMs ?? elapsedMs(locateBegan, nowMs());
          return finish(false, 'replay_gone', 'archive_miss');
        }
        try { raw = await getMatchDetail(id); } catch { locatingMs = elapsedMs(locateBegan, nowMs()); return finish(false, 'no_match'); }
        locatingMs = elapsedMs(locateBegan, nowMs());
        pastKeeping = replayPastKeeping(raw, nowMs());
        stillUploading = replayStillUploading(raw, nowMs());
        gcExpired = !stillUploading && raw?.gc_replay_state === 'expired';
        url = raw ? replayUrl(raw) : null;
        if (!url || !replayUrlIsFor(url, id)) {
          if (gcExpired) return finish(false, 'replay_gone', 'gc_expired');
          return finish(false, pastKeeping ? 'replay_gone' : 'no_replay_url', pastKeeping ? 'past_keeping' : null);
        }
        host = hostOf(url);

        onStage('downloading');
        if (!dir) dir = await mkdtemp(join(deps.workRoot ?? tmpdir(), 'trace-'));
        // The extractor sniffs bzip2 / zstd / raw from the content, not the name.
        const demo = join(dir, 'replay.dem');
        const dlBegan = nowMs();
        let bytes = 0;
        const expired = pastKeeping || gcExpired;
        const expiredDetail = gcExpired ? 'gc_expired' : 'past_keeping';
        try {
          const s = within('downloading');
          if (!fetchReplayImpl) {
            try { bytes = (await downloadImpl(url, demo, { signal: s, maxBytes: maxDownload, log })).bytes; } catch (error) {
              downloadingMs = elapsedMs(dlBegan, nowMs());
              if (error?.code === 'replay_gone') {
                if (stillUploading) return finish(false, 'no_replay_url', 'uploading_404', { retry_in_sec: REPLAY_UPLOAD_RETRY_SEC });
                return finish(false, 'replay_gone', error?.why ?? null);
              }
              if (error?.code === 'too_large') return finish(false, error.code, error?.why ?? null);
              if (signal?.aborted) return finish(false, 'timeout', 'caller_aborted');
              const baseReason = s.aborted ? 'timeout' : 'download_failed';
              const reason = expired && error?.why !== 'write_error' ? 'replay_gone' : baseReason;
              log(`trace download failed match=${id} host=${host ?? 'unknown'}: ${error?.code ?? error?.name ?? 'error'}${error?.why ? ` (${error.why})` : ''}`);
              return finish(false, reason, reason === 'replay_gone' ? expiredDetail : (error?.why ?? null));
            }
          } else {
            const res = await fetchReplayImpl(url, { signal: s });
            if (res.status === 404 || res.status === 410) {
              await res.body?.cancel?.();
              downloadingMs = elapsedMs(dlBegan, nowMs());
              if (stillUploading) return finish(false, 'no_replay_url', 'uploading_404', { retry_in_sec: REPLAY_UPLOAD_RETRY_SEC });
              return finish(false, 'replay_gone', `http_${res.status}`);
            }
            if (!res.ok || !res.body) { await res.body?.cancel?.(); downloadingMs = elapsedMs(dlBegan, nowMs()); return finish(false, expired ? 'replay_gone' : 'download_failed', expired ? expiredDetail : `http_${res.status ?? 'error'}`); }
            const cap = new Transform({ transform(chunk, _enc, cb) { bytes += chunk.length; cb(bytes > maxDownload ? Object.assign(new Error('too_large'), { code: 'too_large' }) : null, chunk); } });
            await pipeline(Readable.fromWeb(res.body), cap, createWriteStream(demo), { signal: s });
          }
        } catch (error) {
          downloadingMs = elapsedMs(dlBegan, nowMs());
          if (error?.code === 'too_large') return finish(false, 'too_large');
          if (signal?.aborted) return finish(false, 'timeout', 'caller_aborted');
          const baseReason = error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'download_failed';
          const reason = expired ? 'replay_gone' : baseReason;
          log(`trace download failed match=${id} host=${host ?? 'unknown'}: ${error?.name ?? 'error'}`);
          return finish(false, reason, reason === 'replay_gone' ? expiredDetail : null);
        }
        downloadingMs = elapsedMs(dlBegan, nowMs());
        demoBytes = bytes;
        if (bytes < 1024) return finish(false, expired ? 'replay_gone' : 'download_failed', expired ? expiredDetail : 'too_small');
      }

      const demo = join(dir, 'replay.dem');

      onStage('extracting');
      const out = join(dir, 'out');
      const extractBegan = nowMs();
      let summary;
      try {
        summary = await runExtractorImpl(extractorBin, [demo, out, '--max-bytes', String(REPLAY_MAX_DEMO_BYTES), '--max-output-bytes', String(REPLAY_MAX_OUTPUT_BYTES), '--quiet'], within('extracting'));
      } catch (error) {
        extractingMs = elapsedMs(extractBegan, nowMs());
        log(`trace extract failed match=${id}: ${error?.message ?? 'error'}`);
        return finish(false, signal?.aborted ? 'timeout' : 'extract_failed');
      }
      extractingMs = elapsedMs(extractBegan, nowMs());
      if (Number(summary?.match_id) !== id) return finish(false, 'wrong_match');

      onStage('building');
      const buildBegan = nowMs();
      let body;
      try {
        const trace = await buildImpl(out, { match_id: id, extractor: { trace_version: summary.trace_version ?? null, clock: summary.clock ?? null } }, within('building'));
        if (!isValidBuiltTrace(trace, id)) { buildingMs = elapsedMs(buildBegan, nowMs()); return finish(false, 'extract_failed'); }
        body = gzipSync(JSON.stringify(trace));
      } catch (error) {
        buildingMs = elapsedMs(buildBegan, nowMs());
        log(`trace build failed match=${id}: ${error?.name ?? 'error'}`);
        return finish(false, 'extract_failed');
      }
      buildingMs = elapsedMs(buildBegan, nowMs());
      traceBytes = body.length;

      onStage('storing');
      const storeBegan = nowMs();
      try { await store.put(id, body); } catch { storingMs = elapsedMs(storeBegan, nowMs()); return finish(false, 'store_failed'); }
      storingMs = elapsedMs(storeBegan, nowMs());

      // Post-verify archival: only after CDN download + `summary.match_id === id` + trace build + store succeed.
      if (!loadedFromArchive && archive) {
        await bestEffortArchive(archive, id, demo, { match_id: String(id), bytes: String(demoBytes ?? 0), source: host ?? 'cdn' }, log);
      }

      const res = finish(true);
      log(`trace ready match=${id} host=${host ?? 'unknown'} demo_bytes=${demoBytes} trace_bytes=${body.length} ms=${res.ms}`);
      return res;
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  const uploadBucket = deps.uploadBucket ?? null;
  if (uploadBucket && typeof uploadBucket.file === 'function') {
    return {
      run,
      runUploaded(matchId, uploadKey, opts = {}) {
        return parseUploadedDem({
          matchId,
          uploadKey,
          bucket: uploadBucket,
          extractorBin,
          store,
          archive,
          maxBytes: maxDownload,
          workRoot: deps.workRoot,
          worker,
          runExtractorImpl,
          buildImpl,
          onStage: opts.onStage,
          onMetrics,
          stageLog,
          signal: opts.signal,
          now: nowMs,
          log,
        });
      },
    };
  }
  return { run };
}

/**
 * What sends a job to the fallback worker: the first could not download the replay (`download_failed`, or `timeout`
 * when its download stage ran out), or did not answer. Both runs share one deadline (`timeoutMs`): the fallback gets
 * what is left, and is not asked with less than FALLBACK_MIN_MS — so a parse never outlives the site's limit on it.
 */
export const FALLBACK_ON = new Set(['download_failed', 'worker_failed', 'timeout']);
const ARCHIVE_FALLBACK_ON = new Set([...FALLBACK_ON, 'busy']);
const UPLOAD_FALLBACK_ON = new Set(['busy', 'worker_failed', 'timeout']);
export const FALLBACK_MIN_MS = 180_000;
/** Default ceiling on the first worker call when a fallback exists, leaving room for the fallback to run. */
export const PRIMARY_FALLBACK_MAX_MS = 420_000;
const CN_REPLAY_HOST = /^replay\d+\.dota2\.com\.cn$/i;
const isCnReplayUrl = (url) => { try { return CN_REPLAY_HOST.test(new URL(url).hostname); } catch { return false; } };

/**
 * The same pipeline on a private worker service (scripts/trace-worker.mjs):
 * the web instance has neither the extractor nor the memory for it. The web
 * side finds the replay address (it has the match sources); the worker
 * checks that address again before fetching it. `auth` returns the
 * Authorization header (a Google ID token for Cloud Run).
 *
 * When `archive` has the `.dem`, the web side sends `{ match_id, source: 'archive' }`
 * directly without needing a Valve CDN URL or checking the 14-day TTL.
 *
 * @param {{
 *   url: string,
 *   getMatchDetail: (id: number) => Promise<any>,
 *   auth?: (() => Promise<string>) | null,
 *   archive?: any,
 *   replayArchive?: any,
 *   fallback?: { url: string, auth?: (() => Promise<string>) | null } | null,
 *   preferFallbackForCn?: boolean,
 *   primaryTimeoutMs?: number,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   now?: () => number,
 *   log?: (msg: string) => any,
 *   stageLog?: ((line: string) => any) | null,
 *   onMetrics?: ((record: any) => any) | null,
 * }} deps
 */
export function createRemotePipeline({
  url,
  getMatchDetail,
  auth,
  archive = null,
  replayArchive = null,
  fallback = null,
  preferFallbackForCn = false,
  primaryTimeoutMs,
  fetchImpl = (...a) => fetch(...a),
  timeoutMs = 840_000,
  now = () => Date.now(),
  log = () => {},
  stageLog = null,
  onMetrics = null,
}) {
  const activeArchive = archive ?? replayArchive ?? null;
  const primary = { name: 'primary', endpoint: new URL('/run', url).toString(), auth };
  const spare = fallback?.url ? { name: 'fallback', endpoint: new URL('/run', fallback.url).toString(), auth: fallback.auth } : null;
  // When a fallback exists, bound the first worker so a hanging primary cannot consume the entire deadline and
  // starve the fallback (always reserving at least FALLBACK_MIN_MS when timeoutMs allows).
  const firstBudgetMs = spare
    ? Math.max(1, Math.min(
      timeoutMs,
      Number.isFinite(primaryTimeoutMs) && primaryTimeoutMs > 0
        ? primaryTimeoutMs
        : Math.min(PRIMARY_FALLBACK_MAX_MS, Math.max(FALLBACK_MIN_MS, timeoutMs - FALLBACK_MIN_MS - 30_000)),
    ))
    : timeoutMs;
  const parseWorkerMetrics = (m) => (m && typeof m === 'object' ? {
    downloading_ms: metricNum(m.downloading_ms),
    extracting_ms: metricNum(m.extracting_ms),
    building_ms: metricNum(m.building_ms),
    storing_ms: metricNum(m.storing_ms),
    demo_bytes: metricNum(m.demo_bytes),
  } : null);
  const ask = async (target, payload, signal, budgetMs) => {
    const t0 = now();
    const safeBudgetMs = Math.max(1, Math.trunc(budgetMs));
    try {
      const res = await fetchImpl(target.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(target.auth ? { Authorization: await target.auth() } : {}) },
        body: JSON.stringify(payload),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(safeBudgetMs)]) : AbortSignal.timeout(safeBudgetMs),
      });
      const body = await res.json().catch(() => null);
      const workerMs = elapsedMs(t0, now());
      if (body && typeof body.ok === 'boolean') {
        const result = body.ok ? { ok: true, bytes: body.bytes ?? null } : fail(typeof body.reason === 'string' ? body.reason.slice(0, 40) : 'extract_failed');
        const rawDetail = typeof body.detail === 'string' ? body.detail : (typeof body.metrics?.detail === 'string' ? body.metrics.detail : null);
        const detail = rawDetail && /^[a-z0-9_]{1,40}$/i.test(rawDetail) ? rawDetail : null;
        return { result, workerMs, metrics: parseWorkerMetrics(body.metrics), detail };
      }
      return { result: fail('worker_failed'), workerMs, metrics: null, detail: null };
    } catch { return { result: fail('worker_failed'), workerMs: elapsedMs(t0, now()), metrics: null, detail: null }; }
  };
  return {
    /** @param {number | string} matchId @param {{ onStage?: (stage: string) => void, signal?: AbortSignal }} [o] */
    async run(matchId, { onStage = () => {}, signal } = {}) {
      const id = Number(matchId);
      const started = now();
      // One shared deadline across archive worker attempts and subsequent CDN fallback attempts.
      const deadlineMs = started + timeoutMs;
      let host = null;
      let locatingMs = null;
      const emit = (result, { worker = null, workerMs = null, metrics = null, fallbackTried = false, firstWorker = null, firstReason = null, detail = null } = {}) => {
        const record = {
          event: 'trace_pipeline',
          match: id,
          ok: result.ok,
          host,
          worker,
          locating_ms: locatingMs,
          downloading_ms: metrics?.downloading_ms ?? null,
          extracting_ms: metrics?.extracting_ms ?? null,
          building_ms: metrics?.building_ms ?? null,
          storing_ms: metrics?.storing_ms ?? null,
          worker_ms: workerMs,
          total_ms: elapsedMs(started, now()),
          demo_bytes: metrics?.demo_bytes ?? null,
          trace_bytes: result.ok ? (result.bytes ?? null) : null,
          reason: result.ok ? null : result.reason,
          ...(fallbackTried ? { fallback_tried: true, first_worker: firstWorker, first_reason: firstReason } : {}),
          ...(detail ? { detail } : {}),
        };
        if (typeof onMetrics === 'function') onMetrics(record);
        stageLog?.(JSON.stringify(record));
        return result;
      };
      onStage('locating');
      const locateBegan = now();
      let archivedHit = false;
      /** @type {{ call: any, worker: string, fallbackTried?: boolean, firstWorker?: string, firstReason?: string } | null} */
      let lastArchive = null;
      /** @type {{ call: any, worker: string, fallbackTried?: boolean, firstWorker?: string, firstReason?: string } | null} */
      let archiveTransientFailure = null;
      if (activeArchive && typeof activeArchive.has === 'function') {
        try { archivedHit = Boolean(await activeArchive.has(id)); } catch { archivedHit = false; }
      }
      if (archivedHit) {
        locatingMs = elapsedMs(locateBegan, now());
        host = 'archive';
        onStage('downloading');
        const archiveFirstLeft = deadlineMs - now();
        if (archiveFirstLeft <= 0) {
          return emit(fail('timeout'), { detail: 'deadline_exceeded' });
        }
        const firstCall = await ask(primary, { match_id: id, source: 'archive' }, signal, Math.min(firstBudgetMs, archiveFirstLeft));
        if (firstCall.result.ok || signal?.aborted) {
          return emit(firstCall.result, { worker: primary.name, workerMs: firstCall.workerMs, metrics: firstCall.metrics, detail: firstCall.detail });
        }
        lastArchive = { call: firstCall, worker: primary.name, fallbackTried: false };
        if (spare && ARCHIVE_FALLBACK_ON.has(firstCall.result.reason)) {
          const left = deadlineMs - now();
          if (left >= FALLBACK_MIN_MS) {
            log(`trace archive fallback match=${id} after=${firstCall.result.reason}`);
            const secondCall = await ask(spare, { match_id: id, source: 'archive' }, signal, left);
            if (secondCall.result.ok || signal?.aborted) {
              return emit(secondCall.result, {
                worker: spare.name,
                workerMs: secondCall.workerMs,
                metrics: secondCall.metrics,
                fallbackTried: true,
                firstWorker: primary.name,
                firstReason: firstCall.result.reason,
                detail: secondCall.detail,
              });
            }
            lastArchive = {
              call: secondCall,
              worker: spare.name,
              fallbackTried: true,
              firstWorker: primary.name,
              firstReason: firstCall.result.reason,
            };
          } else {
            log(`trace archive fallback match=${id} skipped: ${Math.max(0, Math.round(left / 1000))} s left`);
          }
        }
        if (ARCHIVE_FALLBACK_ON.has(lastArchive.call.result.reason)) {
          archiveTransientFailure = lastArchive;
        }
        const leftAfterArchive = deadlineMs - now();
        if (leftAfterArchive <= 0 || leftAfterArchive < FALLBACK_MIN_MS) {
          log(`trace cdn fallback match=${id} skipped: ${Math.max(0, Math.round(leftAfterArchive / 1000))} s left`);
          return emit(lastArchive.call.result, {
            worker: lastArchive.worker,
            workerMs: lastArchive.call.workerMs,
            metrics: lastArchive.call.metrics,
            fallbackTried: lastArchive.fallbackTried,
            firstWorker: lastArchive.firstWorker,
            firstReason: lastArchive.firstReason,
            detail: leftAfterArchive <= 0 ? 'deadline_exceeded' : 'fallback_skipped_low_budget',
          });
        }
        log(`trace archive remote failed match=${id} reason=${lastArchive.call.result.reason}; falling back to CDN discovery`);
      }

      let raw;
      try { raw = await getMatchDetail(id); } catch {
        locatingMs = elapsedMs(locateBegan, now());
        if (archiveTransientFailure) {
          host = 'archive';
          return emit(archiveTransientFailure.call.result, {
            worker: archiveTransientFailure.worker,
            workerMs: archiveTransientFailure.call.workerMs,
            metrics: archiveTransientFailure.call.metrics,
            fallbackTried: archiveTransientFailure.fallbackTried,
            firstWorker: archiveTransientFailure.firstWorker,
            firstReason: archiveTransientFailure.firstReason,
            detail: archiveTransientFailure.call.detail ?? 'archive_worker_failed_and_match_lookup_failed',
          });
        }
        return emit(fail('no_match'));
      }
      locatingMs = elapsedMs(locateBegan, now());
      const pastKeeping = replayPastKeeping(raw, now());
      const stillUploading = replayStillUploading(raw, now());
      const gcExpired = !stillUploading && raw?.gc_replay_state === 'expired';
      const replay = raw ? replayUrl(raw) : null;
      if (!replay || !replayUrlIsFor(replay, id)) {
        if (archiveTransientFailure) {
          host = 'archive';
          return emit(archiveTransientFailure.call.result, {
            worker: archiveTransientFailure.worker,
            workerMs: archiveTransientFailure.call.workerMs,
            metrics: archiveTransientFailure.call.metrics,
            fallbackTried: archiveTransientFailure.fallbackTried,
            firstWorker: archiveTransientFailure.firstWorker,
            firstReason: archiveTransientFailure.firstReason,
            detail: archiveTransientFailure.call.detail ?? 'archive_exists_worker_failed',
          });
        }
        if (gcExpired) return emit(fail('replay_gone'), { detail: 'gc_expired' });
        return emit(fail(pastKeeping ? 'replay_gone' : 'no_replay_url'), { detail: pastKeeping ? 'past_keeping' : null });
      }
      const cdnFirstLeft = deadlineMs - now();
      if (cdnFirstLeft <= 0 || (lastArchive && cdnFirstLeft < FALLBACK_MIN_MS)) {
        log(`trace cdn fallback match=${id} skipped: ${Math.max(0, Math.round(cdnFirstLeft / 1000))} s left`);
        if (lastArchive) {
          host = 'archive';
          return emit(lastArchive.call.result, {
            worker: lastArchive.worker,
            workerMs: lastArchive.call.workerMs,
            metrics: lastArchive.call.metrics,
            fallbackTried: lastArchive.fallbackTried,
            firstWorker: lastArchive.firstWorker,
            firstReason: lastArchive.firstReason,
            detail: cdnFirstLeft <= 0 ? 'deadline_exceeded' : 'fallback_skipped_low_budget',
          });
        }
        return emit(fail('timeout'), { detail: 'deadline_exceeded' });
      }
      host = hostOf(replay);
      onStage('downloading');
      const cnFirst = Boolean(preferFallbackForCn && spare && isCnReplayUrl(replay));
      const firstTarget = cnFirst ? spare : primary;
      const secondTarget = cnFirst ? primary : spare;
      const expired = pastKeeping || gcExpired;
      const expiredDetail = gcExpired ? 'gc_expired' : 'past_keeping';
      const shouldUpgradeExpired = (call) => !call.result.ok && !signal?.aborted && expired && EXPIRED_DOWNLOAD_REASONS.has(call.result.reason) && call.detail !== 'write_error';
      const shouldDowngradeUploading = (call) => !call.result.ok && !signal?.aborted && stillUploading && call.result.reason === 'replay_gone';
      const firstCall = await ask(firstTarget, { match_id: id, replay_url: replay }, signal, Math.min(firstBudgetMs, cdnFirstLeft));
      const first = firstCall.result;
      // A freshly ended match whose replay host answered 404/410 is still uploading: return retryable no_replay_url, never final replay_gone.
      if (shouldDowngradeUploading(firstCall)) {
        return emit({ ok: false, reason: 'no_replay_url', retry_in_sec: REPLAY_UPLOAD_RETRY_SEC }, { worker: firstTarget.name, workerMs: firstCall.workerMs, metrics: firstCall.metrics, detail: 'uploading_404' });
      }
      // An already-expired match whose first replay download failed on the CDN is gone: do not burn the fallback
      // worker or retry loop on it. Local worker write failures (`write_error`) stay retryable and may fall back.
      if (shouldUpgradeExpired(firstCall)) {
        return emit(fail('replay_gone'), { worker: firstTarget.name, workerMs: firstCall.workerMs, metrics: firstCall.metrics, detail: expiredDetail });
      }
      if (first.ok || !secondTarget || signal?.aborted || !FALLBACK_ON.has(first.reason)) {
        return emit(first, { worker: firstTarget.name, workerMs: firstCall.workerMs, metrics: firstCall.metrics, detail: firstCall.detail });
      }
      // One deadline for all attempts: the second worker gets what is left, or is not asked.
      const left = deadlineMs - now();
      if (left < FALLBACK_MIN_MS) {
        log(`trace fallback match=${id} skipped: ${Math.max(0, Math.round(left / 1000))} s left`);
        return emit(first, { worker: firstTarget.name, workerMs: firstCall.workerMs, metrics: firstCall.metrics, detail: 'fallback_skipped_low_budget' });
      }
      log(`trace fallback match=${id} after=${first.reason}${cnFirst ? ' from=cn_fallback' : ''}`);
      const secondCall = await ask(secondTarget, { match_id: id, replay_url: replay }, signal, left);
      const downgradedSecond = shouldDowngradeUploading(secondCall);
      const upgradedSecond = !downgradedSecond && shouldUpgradeExpired(secondCall);
      const second = downgradedSecond
        ? { ok: false, reason: 'no_replay_url', retry_in_sec: REPLAY_UPLOAD_RETRY_SEC }
        : upgradedSecond ? fail('replay_gone') : secondCall.result;
      log(`trace fallback match=${id} -> ${second.ok ? 'ok' : second.reason}`);
      return emit(second, {
        worker: secondTarget.name,
        workerMs: secondCall.workerMs,
        metrics: secondCall.metrics,
        fallbackTried: true,
        firstWorker: firstTarget.name,
        firstReason: first.reason,
        detail: downgradedSecond ? 'uploading_404' : upgradedSecond ? expiredDetail : secondCall.detail,
      });
    },
    /**
     * Ask the private trace worker to parse a user-uploaded `.dem` object from GCS (`uploads/<matchId>/<hex>.dem`).
     * The worker validates `upload_key`, verifies `summary.match_id === id`, promotes verified bytes to archive,
     * and always deletes the temporary upload object in `finally`.
     * @param {number | string} matchId
     * @param {string} uploadKey
     * @param {{ onStage?: (stage: string) => void, signal?: AbortSignal }} [o]
     */
    async runUploaded(matchId, uploadKey, { onStage = () => {}, signal } = {}) {
      const id = Number(matchId);
      if (!Number.isSafeInteger(id) || id <= 0) return fail('no_match');
      if (!isUploadKeyFor(uploadKey, id)) return fail('invalid_upload_key');
      const started = now();
      const deadlineMs = started + timeoutMs;
      const emitUpload = (call, worker, extra = {}) => {
        const record = {
          event: 'trace_pipeline',
          match: id,
          ok: call.result.ok,
          host: 'upload',
          worker,
          locating_ms: 0,
          downloading_ms: call.metrics?.downloading_ms ?? null,
          extracting_ms: call.metrics?.extracting_ms ?? null,
          building_ms: call.metrics?.building_ms ?? null,
          storing_ms: call.metrics?.storing_ms ?? null,
          worker_ms: call.workerMs,
          total_ms: elapsedMs(started, now()),
          demo_bytes: call.metrics?.demo_bytes ?? null,
          trace_bytes: call.result.ok ? (call.result.bytes ?? null) : null,
          reason: call.result.ok ? null : call.result.reason,
          ...(extra.fallbackTried ? { fallback_tried: true, first_worker: extra.firstWorker, first_reason: extra.firstReason } : {}),
          ...(call.detail ? { detail: call.detail } : {}),
        };
        if (typeof onMetrics === 'function') onMetrics(record);
        stageLog?.(JSON.stringify(record));
        return call.result;
      };
      onStage('downloading');
      const primaryBudget = spare ? Math.min(firstBudgetMs, timeoutMs) : timeoutMs;
      const canFallback = Boolean(spare) && (timeoutMs - primaryBudget) >= FALLBACK_MIN_MS;
      const firstPayload = {
        match_id: id,
        source: 'upload',
        upload_key: uploadKey,
        ...(canFallback ? { keep_upload_on_transient: true } : {}),
      };
      const firstCall = await ask(primary, firstPayload, signal, primaryBudget);
      if (firstCall.result.ok || !canFallback || signal?.aborted || !UPLOAD_FALLBACK_ON.has(firstCall.result.reason)) {
        return emitUpload(firstCall, primary.name);
      }
      const left = deadlineMs - now();
      if (left < FALLBACK_MIN_MS) {
        log(`trace upload fallback match=${id} skipped: ${Math.max(0, Math.round(left / 1000))} s left`);
        return emitUpload(firstCall, primary.name);
      }
      log(`trace upload fallback match=${id} after=${firstCall.result.reason}`);
      const secondCall = await ask(spare, { match_id: id, source: 'upload', upload_key: uploadKey }, signal, left);
      return emitUpload(secondCall, spare.name, {
        fallbackTried: true,
        firstWorker: primary.name,
        firstReason: firstCall.result.reason,
      });
    },
  };
}

/** Strict validation for temporary GCS upload keys: `uploads/<matchId>/<16..64 lowercase hex>.dem`. */
export const isUploadKeyFor = (uploadKey, matchId) => {
  const id = Number(matchId);
  if (!Number.isSafeInteger(id) || id <= 0) return false;
  if (typeof uploadKey !== 'string') return false;
  return new RegExp(`^uploads/${id}/[a-f0-9]{16,64}\\.dem$`).test(uploadKey);
};

export { replayUrlIsFor };
