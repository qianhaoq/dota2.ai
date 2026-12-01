#!/usr/bin/env node
/**
 * The replay worker for the review agent: a private HTTP service that turns
 * a replay into a match trace and stores it where the site reads it.
 *
 *   POST /run   { "match_id": 9100904020, "replay_url": "http://replay413…/570/9100904020_….dem.bz2" }
 *               or { "match_id": 9100904020, "source": "archive" }
 *               or { "match_id": 9100904020, "source": "upload", "upload_key": "uploads/9100904020/<hex>.dem" }
 *               → { ok: true, bytes } | { ok: false, reason }
 *   GET  /health → ok
 *
 * It must never be public: host it behind IAM (Cloud Run
 * --no-allow-unauthenticated); the site calls it with an ID token. Even so,
 * the address it is given is checked: a Valve / Perfect World replay host,
 * for that match, fetched without following redirects and never from a
 * private address. When `source: "archive"` is given, the replay is streamed
 * solely from the configured internal `.dem` archive (`replays/<matchId>.dem.bin`).
 * When `source: "upload"` is given, `upload_key` must strictly match
 * `^uploads/${matchId}/[a-f0-9]{16,64}\.dem$`, is streamed under the 256 MB cap,
 * verified via `dota-extract` (`Number(summary?.match_id) === matchId`), promoted
 * to the archive only after verification succeeds, and ALWAYS deleted in `finally`.
 *
 * Environment: DOTA_EXTRACT_BIN (the pinned extractor), and where traces go:
 * AGENT_BUCKET (a GCS bucket; objects under agent/) or AGENT_TRACE_DIR.
 * Optional archive env: REPLAY_ARCHIVE_BUCKET (defaults to AGENT_BUCKET),
 * REPLAY_ARCHIVE_PREFIX (default replays/), AGENT_REPLAY_DIR, REPLAY_ARCHIVE_DISABLED=1.
 * One parse at a time: the extractor's output lives in memory-backed /tmp.
 */
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGcsBucket } from '../lib/matchReview/replayIngest/gcs.js';
import { createReplayArchiveFromEnv } from '../lib/agent/replayArchive.js';
import { createBucketStore, createFileStore, createTraceStore } from '../lib/agent/stores.js';
import { createTracePipeline, isUploadKeyFor, parseUploadedDem, replayUrlIsFor } from '../lib/agent/tracePipeline.js';

const send = (res, status, body) => {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

const formatWorkerReply = (result, metrics) => (metrics ? {
  ...result,
  ...(typeof metrics.detail === 'string' && metrics.detail ? { detail: metrics.detail } : {}),
  metrics: {
    downloading_ms: metrics.downloading_ms,
    extracting_ms: metrics.extracting_ms,
    building_ms: metrics.building_ms,
    storing_ms: metrics.storing_ms,
    demo_bytes: metrics.demo_bytes,
  },
} : result);

/**
 * Create the private trace-worker HTTP server with injectable dependencies (for offline testing and production startup).
 * @param {{
 *   bin: string,
 *   traces: { put: (matchId: number | string, body: Buffer) => Promise<void> },
 *   archive?: any,
 *   uploadBucket?: any,
 *   workerRole?: string,
 *   runExtractorImpl?: any,
 *   buildImpl?: any,
 *   parseUploadedDemImpl?: any,
 *   createPipelineImpl?: any,
 *   log?: (msg: string) => void,
 * }} deps
 */
export function createTraceWorkerServer({
  bin,
  traces,
  archive = null,
  uploadBucket = null,
  workerRole = 'primary',
  runExtractorImpl = undefined,
  buildImpl = undefined,
  parseUploadedDemImpl = parseUploadedDem,
  createPipelineImpl = createTracePipeline,
  log = (m) => console.log(m),
}) {
  let busy = false;
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') { res.end('ok'); return; }
      if (req.method !== 'POST' || req.url !== '/run') { res.writeHead(404); res.end(); return; }
      let text = '';
      for await (const chunk of req) { text += chunk; if (text.length > 4096) { send(res, 413, { ok: false, reason: 'bad_request' }); return; } }
      let body;
      try { body = JSON.parse(text); } catch { send(res, 400, { ok: false, reason: 'bad_request' }); return; }
      const id = Number(body?.match_id);
      const fromArchive = body?.source === 'archive';
      const fromUpload = body?.source === 'upload';
      if (!Number.isSafeInteger(id) || id <= 0) { send(res, 400, { ok: false, reason: 'bad_request' }); return; }
      if (fromArchive) {
        if (!archive || !(await archive.has(id))) {
          send(res, 404, { ok: false, reason: 'replay_gone' });
          return;
        }
      } else if (fromUpload) {
        if (!isUploadKeyFor(body?.upload_key, id)) {
          send(res, 400, { ok: false, reason: 'bad_request' });
          return;
        }
        if (!uploadBucket || typeof uploadBucket.file !== 'function') {
          send(res, 503, { ok: false, reason: 'upload_not_configured' });
          return;
        }
      } else if (!replayUrlIsFor(body?.replay_url, id)) {
        send(res, 400, { ok: false, reason: 'bad_request' });
        return;
      }
      if (busy) { send(res, 429, { ok: false, reason: 'busy' }); return; }
      busy = true;
      const ac = new AbortController();
      const onClose = () => {
        if (!res.writableFinished) ac.abort(new DOMException('Client disconnected', 'AbortError'));
      };
      res.on('close', onClose);
      try {
        let metrics = null;
        if (fromUpload) {
          const result = await parseUploadedDemImpl({
            matchId: id,
            uploadKey: body.upload_key,
            bucket: uploadBucket,
            extractorBin: bin,
            store: traces,
            archive,
            worker: workerRole,
            keepUploadOnTransient: body.keep_upload_on_transient === true,
            signal: ac.signal,
            ...(runExtractorImpl ? { runExtractorImpl } : {}),
            ...(buildImpl ? { buildImpl } : {}),
            log,
            onMetrics: (m) => { metrics = m; },
          });
          send(res, 200, formatWorkerReply(result, metrics));
          return;
        }
        const pipeline = createPipelineImpl({
          getMatchDetail: async () => ({ match_id: id, ...(body.replay_url ? { replay_url: body.replay_url } : {}) }),
          extractorBin: bin,
          store: traces,
          archive,
          worker: workerRole,
          ...(runExtractorImpl ? { runExtractorImpl } : {}),
          ...(buildImpl ? { buildImpl } : {}),
          log,
          onMetrics: (m) => { metrics = m; },
        });
        const result = await pipeline.run(id, { ...(fromArchive ? { archiveOnly: true } : {}), signal: ac.signal });
        send(res, 200, formatWorkerReply(result, metrics));
      } catch {
        send(res, 500, { ok: false, reason: 'error' });
      } finally {
        res.off('close', onClose);
        busy = false;
      }
    } catch {
      send(res, 500, { ok: false, reason: 'error' });
    }
  });
  // A parse holds its request open (Cloud Run allocates CPU only during requests).
  server.requestTimeout = 900_000;
  return server;
}

const isMain = Boolean(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url));
if (isMain) {
  const bin = process.env.DOTA_EXTRACT_BIN;
  const bucket = (process.env.AGENT_BUCKET || '').trim();
  const dir = (process.env.AGENT_TRACE_DIR || '').trim();
  const workerRole = (process.env.TRACE_WORKER_ROLE || '').trim() || (/-hk$/i.test(process.env.K_SERVICE || '') ? 'fallback' : 'primary');
  if (!bin) throw new Error('DOTA_EXTRACT_BIN is required');
  if (!bucket && !dir) throw new Error('AGENT_BUCKET or AGENT_TRACE_DIR is required');
  const gcsBucket = bucket ? createGcsBucket(bucket) : null;
  const traces = createTraceStore(gcsBucket ? createBucketStore(gcsBucket, 'agent/') : createFileStore(dir));
  const archive = createReplayArchiveFromEnv(process.env, { log: (m) => console.warn(`[archive] ${m}`) });
  const server = createTraceWorkerServer({ bin, traces, archive, uploadBucket: gcsBucket, workerRole });
  server.listen(Number(process.env.PORT ?? 8080), '0.0.0.0', () => console.log(`trace worker listening on ${server.address().port}`));
}
