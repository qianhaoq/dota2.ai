import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { formatLocalErrorForLog } from '../../../lib/llmErrors.js';

export function localParser() {
  const file = './localParser.js';
  return import(file);
}

/** Max compressed trace download size (10 MB; typical trace is ~250 KB). */
export const MAX_TRACE_GZIP_BYTES = 10 * 1024 * 1024;
/** Max decompressed trace JSON size (32 MB) to guard against gzip bombs. */
export const MAX_TRACE_JSON_BYTES = 32 * 1024 * 1024;
const MATCH_ID_RE = /^[1-9]\d{0,12}$/;

/**
 * Standard Steam Dota 2 replay folders per OS.
 * @param {{ platform?: string, homeDir?: string, env?: Record<string, string | undefined> }} [o]
 */
export function defaultSteamReplayDirs({ platform = process.platform, homeDir = homedir(), env = process.env } = {}) {
  const rel = join('steamapps', 'common', 'dota 2 beta', 'game', 'dota', 'replays');
  if (platform === 'darwin') {
    return [join(homeDir, 'Library', 'Application Support', 'Steam', rel)];
  }
  if (platform === 'win32') {
    const pf86 = env?.['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = env?.ProgramFiles || 'C:\\Program Files';
    return [
      join(pf86, 'Steam', rel),
      join(pf, 'Steam', rel),
      join('D:\\SteamLibrary', rel),
      join('E:\\SteamLibrary', rel),
    ];
  }
  return [
    join(homeDir, '.local', 'share', 'Steam', rel),
    join(homeDir, '.steam', 'steam', rel),
    join(homeDir, '.var', 'app', 'com.valvesoftware.Steam', '.local', 'share', 'Steam', rel),
  ];
}

/**
 * Search `replaysDir` (when given) and standard Steam Dota 2 replay directories for a local
 * `<matchId>.dem`, `<matchId>.dem.bz2`, `<matchId>_*.dem`, or `<matchId>_*.dem.bz2` file.
 * Returns the resolved path of the best matching candidate (>= 1024 bytes), or `null`.
 *
 * @param {string | number} matchId
 * @param {{ replaysDir?: string, extraDirs?: string[], platform?: string, homeDir?: string, env?: Record<string, string | undefined> }} [o]
 */
export async function findLocalSteamReplay(matchId, {
  replaysDir = '',
  extraDirs = [],
  platform = process.platform,
  homeDir = homedir(),
  env = process.env,
} = {}) {
  const id = String(matchId ?? '').trim();
  if (!MATCH_ID_RE.test(id)) return null;
  const dirs = [];
  const seen = new Set();
  for (const raw of [replaysDir, ...(Array.isArray(extraDirs) ? extraDirs : []), ...defaultSteamReplayDirs({ platform, homeDir, env })]) {
    const d = typeof raw === 'string' ? raw.trim() : '';
    if (!d || seen.has(d)) continue;
    seen.add(d);
    dirs.push(d);
  }
  const pattern = new RegExp(`^${id}(?:_\\d{1,12})?\\.dem(?:\\.bz2)?$`, 'i');
  for (const dir of dirs) {
    let entries;
    try { entries = await readdir(dir); } catch { continue; }
    const candidates = [];
    for (const name of entries) {
      if (!pattern.test(name)) continue;
      const full = resolve(dir, name);
      try {
        const s = await stat(full);
        if (s.isFile() && s.size >= 1024) {
          // Prefer uncompressed `.dem` first, then newest mtimeMs, then largest file.
          candidates.push({ full, isRaw: name.toLowerCase().endsWith('.dem'), mtimeMs: s.mtimeMs, size: s.size });
        }
      } catch { /* unreadable */ }
    }
    if (candidates.length > 0) {
      candidates.sort((a, b) => Number(b.isRaw) - Number(a.isRaw) || b.mtimeMs - a.mtimeMs || b.size - a.size);
      return candidates[0].full;
    }
  }
  return null;
}

/**
 * Validate raw bytes (gzipped or proxy-decompressed JSON) as a
 * `dota2.ai/match-trace@1` (or `dota2.ai/midway-trace@1` when `allowMidway` is true)
 * for `matchId`, returning canonical gzipped bytes.
 */
export function normalizeTraceGzip(bytes, matchId, { maxGzipBytes = MAX_TRACE_GZIP_BYTES, maxJsonBytes = MAX_TRACE_JSON_BYTES, allowMidway = false } = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buf.length < 2) throw new Error('empty_trace');
  const isGzip = buf[0] === 0x1f && buf[1] === 0x8b;
  if (isGzip && buf.length > maxGzipBytes) throw new Error('trace_too_large');
  if (!isGzip && buf.length > maxJsonBytes) throw new Error('trace_too_large');
  const rawJson = isGzip ? gunzipSync(buf, { maxOutputLength: maxJsonBytes }) : buf;
  const jsonText = rawJson.toString('utf8');
  const parsed = JSON.parse(jsonText);
  const validSchema = parsed?.schema === 'dota2.ai/match-trace@1'
    || (allowMidway && parsed?.schema === 'dota2.ai/midway-trace@1');
  if (!validSchema || String(parsed.match_id) !== String(matchId)) {
    throw new Error('invalid_trace');
  }
  return isGzip ? buf : gzipSync(Buffer.from(jsonText, 'utf8'));
}

/** Read an HTTP response body into a Buffer with a hard byte cap. */
async function readBoundedBuffer(res, maxBytes) {
  const lenHeader = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) throw new Error('trace_too_large');
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('trace_too_large');
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }
    return Buffer.concat(chunks, total);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) throw new Error('trace_too_large');
  return buf;
}

const sleep = (ms, signal) => new Promise((resolveDone, reject) => {
  if (signal?.aborted) { reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); return; }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolveDone(); }, ms);
  timer.unref?.();
  function onAbort() {
    clearTimeout(timer);
    reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  signal?.addEventListener('abort', onAbort, { once: true });
});

const positiveSec = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : null;
};

const retryAfterFrom = (res, body) => (
  positiveSec(body?.retry_in_sec)
  ?? positiveSec(body?.retryAfterSec)
  ?? positiveSec(res?.headers?.get?.('retry-after'))
);

const failResult = (reason, retryIn = null) => ({
  ok: false,
  reason,
  ...(retryIn != null ? { retry_in_sec: retryIn } : {}),
});

/**
 * Hybrid trace pipeline for DSH:
 * - When `extractorBin` is configured:
 *   1. Checks local Steam replay folders (`replaysDir` + standard OS paths) and parses locally
 *      via `parseLocalDemFile` (clearing any stale `replay_gone` marker on success!).
 *   2. Otherwise checks local `.dem` archive (`archive`) and Valve CDN via `createTracePipeline`.
 * - Without `extractorBin`: asks `<apiBase>/api/agent/<id>/prepare` to parse on dota2.ai's worker
 *   (inheriting Steam GC discovery & shared trace cache, with zero server LLM cost)
 *   and downloads the ~250 KB `.trace.json.gz` from `<apiBase>/api/agent/<id>/trace`
 *   into `$DSH_HOME/dota2ai/traces/`.
 */
export function createDshTracePipeline({
  apiBase = 'https://dota2.ai',
  fetchImpl = globalThis.fetch,
  traceStore,
  getMatchDetail,
  extractorBin = '',
  replaysDir = '',
  archive = null,
  reviewDocs = null,
  findLocalReplayImpl = findLocalSteamReplay,
  parseLocalDemImpl = undefined,
  workRoot,
  pollIntervalMs = 2500,
  timeoutMs = 840_000,
  maxConsecutivePollErrors = 5,
  log = () => {},
}) {
  const bin = String(extractorBin || '').trim();
  const clearStaleReplayGone = async (id) => {
    if (!reviewDocs || typeof reviewDocs.get !== 'function' || typeof reviewDocs.delete !== 'function') return;
    try {
      const marker = await reviewDocs.get(`${id}.parse.json`);
      if (marker?.state === 'failed' && marker.reason === 'replay_gone') {
        await reviewDocs.delete(`${id}.parse.json`);
      }
    } catch { /* non-fatal */ }
  };

  if (bin) {
    let localPipeline;
    return {
      async run(matchId, opts = {}) {
        const {createTracePipeline,parseLocalDemFile}=await localParser();
        localPipeline ??= createTracePipeline({
          getMatchDetail, extractorBin:bin, store:traceStore, archive, workRoot, log,
        });
        const id = String(matchId);
        const onStage = opts.onStage ?? (() => {});
        const signal = opts.signal;
        if (archive && typeof archive.has === 'function' && await archive.has(id).catch(() => false)) {
          const archivedRes = await localPipeline.run(id, opts);
          if (archivedRes?.ok) {
            await clearStaleReplayGone(id);
            return archivedRes;
          }
        }
        const localDem = await findLocalReplayImpl(id, { replaysDir }).catch(() => null);
        if (localDem) {
          onStage('locating');
          const parsed = await (parseLocalDemImpl??parseLocalDemFile)({
            matchId: id,
            demPath: localDem,
            extractorBin: bin,
            store: traceStore,
            archive,
            workRoot,
            onStage,
            signal,
            log,
          });
          if (parsed?.ok) {
            await clearStaleReplayGone(id);
            return parsed;
          }
          log(`dsh local .dem import failed match=${id} reason=${parsed?.reason ?? 'error'}; falling back`);
        }
        const res = await localPipeline.run(id, opts);
        if (res?.ok) await clearStaleReplayGone(id);
        return res;
      },
    };
  }

  const base = String(apiBase || 'https://dota2.ai').replace(/\/+$/, '');

  async function downloadAndStore(id, onStage, signal, { allowMidway = false } = {}) {
    onStage('storing');
    const res = await fetchImpl(`${base}/api/agent/${encodeURIComponent(id)}/trace`, { signal });
    if (!res.ok) {
      if (res.status === 429) {
        const body = await res.json().catch(() => ({}));
        return failResult('rate_limited', retryAfterFrom(res, body));
      }
      return failResult(res.status === 404 ? 'extract_failed' : 'download_failed');
    }
    try {
      const raw = await readBoundedBuffer(res, MAX_TRACE_JSON_BYTES);
      const gz = normalizeTraceGzip(raw, id, { allowMidway });
      await traceStore.put(id, gz);
      return { ok: true, bytes: gz.length };
    } catch (error) {
      return failResult(error?.message === 'trace_too_large' || error?.code === 'ERR_BUFFER_TOO_LARGE' ? 'too_large' : 'extract_failed');
    }
  }

  async function runHostedMidway(id, onStage, bounded, signal) {
    onStage('locating');
    const statusRes = await fetchImpl(`${base}/api/pve/matches/${encodeURIComponent(id)}/trace`, { signal: bounded });
    if (!statusRes.ok) {
      const body = await statusRes.json().catch(() => ({}));
      const retryIn = retryAfterFrom(statusRes, body);
      if (statusRes.status === 429) return failResult('rate_limited', retryIn);
      if (statusRes.status === 503) {
        return failResult(body?.status === 'unavailable' ? 'unavailable' : body?.code === 'busy' ? 'busy' : 'worker_failed', retryIn);
      }
      return failResult('worker_failed', retryIn);
    }
    const initial = await statusRes.json().catch(() => null);
    if (!initial) return failResult('worker_failed');
    if (initial.status === 'ready') {
      return await downloadAndStore(id, onStage, bounded, { allowMidway: true });
    }
    if (!initial.can_parse) {
      return failResult('unavailable');
    }
    if (initial.status === 'failed' && initial.final) {
      return failResult(initial.reason || 'replay_gone');
    }
    if (initial.status === 'failed' && !initial.final && positiveSec(initial.retry_in_sec) != null) {
      return failResult(initial.reason || 'extract_failed', positiveSec(initial.retry_in_sec));
    }

    if (initial.status !== 'running') {
      const prepRes = await fetchImpl(`${base}/api/pve/matches/${encodeURIComponent(id)}/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: bounded,
      });
      const prep = await prepRes.json().catch(() => ({}));
      const retryIn = retryAfterFrom(prepRes, prep);
      if (!prepRes.ok) {
        if (prepRes.status === 429) return failResult('rate_limited', retryIn);
        if (prepRes.status === 422 && prep?.code === 'not_midway') return failResult('no_match');
        if (prepRes.status === 503) {
          return failResult(prep.status === 'unavailable' ? 'unavailable' : prep.code === 'busy' ? 'busy' : 'worker_failed', retryIn);
        }
        return failResult('worker_failed', retryIn);
      }
      if (prep.status === 'ready') {
        return await downloadAndStore(id, onStage, bounded, { allowMidway: true });
      }
      if (prep.status === 'failed') {
        return failResult(prep.reason || 'extract_failed', retryIn);
      }
      if (prep.status === 'unavailable') {
        return failResult('unavailable');
      }
      if (prep.status !== 'running') {
        return failResult('worker_failed');
      }
      if (prep.stage) onStage(prep.stage);
    } else if (initial.stage) {
      onStage(initial.stage);
    }

    let consecutiveErrors = 0;
    let lastPollReason = 'worker_failed';
    let lastRetryIn = null;
    for (;;) {
      await sleep(pollIntervalMs, bounded);
      let pollRes;
      try {
        pollRes = await fetchImpl(`${base}/api/pve/matches/${encodeURIComponent(id)}/trace`, { signal: bounded });
      } catch (error) {
        if (bounded.aborted || signal?.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError') throw error;
        consecutiveErrors += 1;
        lastPollReason = 'worker_failed';
        lastRetryIn = null;
        if (consecutiveErrors >= maxConsecutivePollErrors) return failResult(lastPollReason, lastRetryIn);
        continue;
      }
      if (!pollRes.ok) {
        const errBody = await pollRes.json().catch(() => ({}));
        consecutiveErrors += 1;
        lastRetryIn = retryAfterFrom(pollRes, errBody);
        lastPollReason = pollRes.status === 429
          ? 'rate_limited'
          : pollRes.status === 503 && errBody?.code === 'busy'
            ? 'busy'
            : 'worker_failed';
        if (consecutiveErrors >= maxConsecutivePollErrors) return failResult(lastPollReason, lastRetryIn);
        continue;
      }
      const state = await pollRes.json().catch(() => null);
      if (!state) {
        consecutiveErrors += 1;
        lastPollReason = 'worker_failed';
        lastRetryIn = null;
        if (consecutiveErrors >= maxConsecutivePollErrors) return failResult(lastPollReason, lastRetryIn);
        continue;
      }
      consecutiveErrors = 0;
      if (state.status === 'ready') {
        return await downloadAndStore(id, onStage, bounded, { allowMidway: true });
      }
      if (state.status === 'running') {
        if (state.stage) onStage(state.stage);
        continue;
      }
      if (state.status === 'failed' || state.status === 'none') {
        return failResult(state.reason || 'extract_failed', positiveSec(state.retry_in_sec));
      }
      consecutiveErrors += 1;
      if (consecutiveErrors >= maxConsecutivePollErrors) return failResult('worker_failed');
    }
  }

  return {
    async run(matchId, { onStage = () => {}, signal, allowMidway = false } = {}) {
      const id = String(matchId);
      if (!/^[1-9]\d{0,12}$/.test(id)) return failResult('no_match');
      const deadline = AbortSignal.timeout(timeoutMs);
      const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;

      try {
        if (allowMidway) {
          return await runHostedMidway(id, onStage, bounded, signal);
        }
        onStage('locating');
        const availRes = await fetchImpl(`${base}/api/agent/${encodeURIComponent(id)}`, { signal: bounded });
        if (!availRes.ok) {
          const body = await availRes.json().catch(() => ({}));
          const retryIn = retryAfterFrom(availRes, body);
          if (availRes.status === 429) return failResult('rate_limited', retryIn);
          if (availRes.status === 503) {
            return failResult(body?.status === 'unavailable' ? 'unavailable' : body?.code === 'busy' ? 'busy' : 'worker_failed', retryIn);
          }
          return failResult('worker_failed', retryIn);
        }
        const avail = await availRes.json().catch(() => null);
        if (!avail) return failResult('worker_failed');

        if (avail.trace && !avail.trace_outdated) {
          return await downloadAndStore(id, onStage, bounded);
        }

        const hadLocalTrace = Boolean(await traceStore.get(id));

        if (!avail.can_parse) {
          if (!hadLocalTrace && avail.trace) return await downloadAndStore(id, onStage, bounded);
          return failResult('unavailable');
        }
        if (avail.parse?.status === 'failed' && avail.parse.final) {
          // Server already holds a usable (older) trace whose reparse permanently failed (e.g. replay_gone > 14d):
          // download that existing trace if we do not have one locally, matching Web availability.
          if (!hadLocalTrace && avail.trace) return await downloadAndStore(id, onStage, bounded);
          return failResult(avail.parse.reason || 'replay_gone');
        }
        if (avail.parse?.status === 'failed' && !avail.parse.final && positiveSec(avail.parse.retry_in_sec) != null) {
          if (!hadLocalTrace && avail.trace) return await downloadAndStore(id, onStage, bounded);
          return failResult(avail.parse.reason || 'extract_failed', positiveSec(avail.parse.retry_in_sec));
        }

        if (avail.parse?.status !== 'running') {
          const prepRes = await fetchImpl(`${base}/api/agent/${encodeURIComponent(id)}/prepare`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
            signal: bounded,
          });
          const prep = await prepRes.json().catch(() => ({}));
          const retryIn = retryAfterFrom(prepRes, prep);
          if (!prepRes.ok) {
            // Reparse was refused/rate-limited/errored, but server already has a valid trace we lack locally: download it!
            if (!hadLocalTrace && avail.trace) return await downloadAndStore(id, onStage, bounded);
            if (prepRes.status === 429) return failResult('rate_limited', retryIn);
            if (prepRes.status === 503) {
              return failResult(prep.status === 'unavailable' ? 'unavailable' : prep.code === 'busy' ? 'busy' : 'worker_failed', retryIn);
            }
            return failResult('worker_failed', retryIn);
          }
          if (prep.status === 'ready') {
            if (!avail.trace_outdated) {
              return await downloadAndStore(id, onStage, bounded);
            }
            // Server finished or declined reparsing an outdated trace: check whether it was actually upgraded.
            const checkRes = await fetchImpl(`${base}/api/agent/${encodeURIComponent(id)}`, { signal: bounded });
            const check = checkRes.ok ? await checkRes.json().catch(() => null) : null;
            if (check?.trace && !check.trace_outdated) {
              return await downloadAndStore(id, onStage, bounded);
            }
            if (!hadLocalTrace && (check?.trace ?? avail.trace)) {
              return await downloadAndStore(id, onStage, bounded);
            }
            return failResult(check?.parse?.reason || 'replay_gone');
          }
          if (prep.status === 'failed') {
            if (!hadLocalTrace && avail.trace) {
              return await downloadAndStore(id, onStage, bounded);
            }
            return failResult(prep.reason || 'extract_failed', retryIn);
          }
          if (prep.status === 'unavailable') {
            if (!hadLocalTrace && avail.trace) return await downloadAndStore(id, onStage, bounded);
            return failResult('unavailable');
          }
          if (prep.status !== 'running') {
            if (!hadLocalTrace && avail.trace) return await downloadAndStore(id, onStage, bounded);
            return failResult('worker_failed');
          }
          if (prep.stage) onStage(prep.stage);
        } else if (avail.parse.stage) {
          onStage(avail.parse.stage);
        }

        let consecutiveErrors = 0;
        let lastPollReason = 'worker_failed';
        let lastRetryIn = null;
        for (;;) {
          await sleep(pollIntervalMs, bounded);
          let pollRes;
          try {
            pollRes = await fetchImpl(`${base}/api/agent/${encodeURIComponent(id)}`, { signal: bounded });
          } catch (error) {
            if (bounded.aborted || signal?.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError') throw error;
            consecutiveErrors += 1;
            lastPollReason = 'worker_failed';
            lastRetryIn = null;
            if (consecutiveErrors >= maxConsecutivePollErrors) {
              if (!hadLocalTrace && avail.trace) return await downloadAndStore(id, onStage, bounded);
              return failResult(lastPollReason, lastRetryIn);
            }
            continue;
          }
          if (!pollRes.ok) {
            const errBody = await pollRes.json().catch(() => ({}));
            consecutiveErrors += 1;
            lastRetryIn = retryAfterFrom(pollRes, errBody);
            lastPollReason = pollRes.status === 429
              ? 'rate_limited'
              : pollRes.status === 503 && errBody?.code === 'busy'
                ? 'busy'
                : 'worker_failed';
            if (consecutiveErrors >= maxConsecutivePollErrors) {
              if (!hadLocalTrace && avail.trace) return await downloadAndStore(id, onStage, bounded);
              return failResult(lastPollReason, lastRetryIn);
            }
            continue;
          }
          const state = await pollRes.json().catch(() => null);
          if (!state) {
            consecutiveErrors += 1;
            lastPollReason = 'worker_failed';
            lastRetryIn = null;
            if (consecutiveErrors >= maxConsecutivePollErrors) {
              if (!hadLocalTrace && avail.trace) return await downloadAndStore(id, onStage, bounded);
              return failResult(lastPollReason, lastRetryIn);
            }
            continue;
          }
          consecutiveErrors = 0;
          if (state.trace && !state.trace_outdated) {
            return await downloadAndStore(id, onStage, bounded);
          }
          if (state.parse?.status === 'running') {
            if (state.parse.stage) onStage(state.parse.stage);
            continue;
          }
          if (state.parse?.status === 'failed' || state.parse?.status === 'none') {
            // Reparse ended without producing a current trace: if we have no local trace yet, keep the server's older one;
            // otherwise report failure so `createAgentService` records the reparse backoff instead of thinking it upgraded.
            if (!hadLocalTrace && state.trace) {
              return await downloadAndStore(id, onStage, bounded);
            }
            return failResult(state.parse?.reason || 'extract_failed', positiveSec(state.parse?.retry_in_sec));
          }
          // Malformed/unknown state object: bound retries so we never spin until timeout.
          consecutiveErrors += 1;
          if (consecutiveErrors >= maxConsecutivePollErrors) {
            if (!hadLocalTrace && (state.trace || avail.trace)) return await downloadAndStore(id, onStage, bounded);
            return failResult('worker_failed');
          }
        }
      } catch (error) {
        if (signal?.aborted || error?.name === 'TimeoutError' || error?.name === 'AbortError') {
          return failResult('timeout');
        }
        const local = formatLocalErrorForLog(error);
        const detail = local ?? `${Number.isInteger(error?.status) ? `status=${error.status} ` : ''}(${error?.constructor?.name ?? error?.name ?? 'error'})`;
        log(`dsh trace fetch error match=${id}: ${detail}`);
        return failResult('worker_failed');
      }
    },
  };
}
