/**
 * Persistent `.dem` replay archive: keeps raw/compressed replay binaries past Valve's
 * ~14-day CDN retention so traces can be rebuilt cleanly whenever `TRACE_BUILD_VERSION`
 * advances or an older match is requested again.
 *
 * Unified interface:
 *   { has(matchId), fetchToFile(matchId, destPath, opts), storeFile(matchId, filePath, meta), list(opts?) }
 *
 * Two backends:
 *   - `createGcsReplayArchive`: streams to/from GCS under `replays/<matchId>.dem.bin`
 *     using resumable uploads with `ifGenerationMatch: '0'` (write-once idempotent) and
 *     UTC-daily file + byte anti-abuse caps. Archival errors/cap hits are logged and non-fatal.
 *   - `createDirReplayArchive`: local filesystem archive (DSH / dev) with atomic temp+rename
 *     writes and LRU eviction by `mtimeMs` above `maxBytesTotal` (default 2 GB).
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { REPLAY_MAX_DOWNLOAD_BYTES } from '../matchReview/replayIngest/capacity.js';
import { createGcsBucket } from '../matchReview/replayIngest/gcs.js';
import { createBucketStore } from './stores.js';
import { utcDay } from './sharedDailyCap.js';

export const DEFAULT_ARCHIVE_PREFIX = 'replays/';
export const DEFAULT_DAILY_MAX_FILES = 300;
export const DEFAULT_DAILY_MAX_BYTES = 20_000_000_000; // 20 GB UTC daily ceiling
export const DEFAULT_DIR_MAX_BYTES_TOTAL = 2 * 1024 ** 3; // 2 GiB local LRU ceiling
const MATCH_ID_RE = /^[1-9]\d{0,14}$/;
const ARCHIVE_FILE_RE = /^([1-9]\d{0,14})\.dem\.bin$/;

function validMatchId(matchId) {
  const s = String(matchId ?? '').trim();
  return MATCH_ID_RE.test(s) ? s : null;
}

function normalizePrefix(prefix) {
  const s = String(prefix ?? '').trim().replace(/^\/+/, '');
  if (!s) return '';
  return s.endsWith('/') ? s : `${s}/`;
}

function parsePositiveEnvInt(raw, fallback) {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/**
 * Atomic UTC-daily counter enforcing BOTH file count and total bytes.
 * Uses CAS (`getWithMeta` + `putIfMatch`) over `blobs` when provided, or an in-process
 * counter fallback when no shared CAS store is supplied.
 */
export function createReplayArchiveDailyCap({
  blobs = null,
  maxFiles = DEFAULT_DAILY_MAX_FILES,
  maxBytes = DEFAULT_DAILY_MAX_BYTES,
  name = 'replay-archive',
  now = () => Date.now(),
  maxRetries = 6,
  log = () => {},
} = {}) {
  const hasCas = Boolean(blobs && typeof blobs.getWithMeta === 'function' && typeof blobs.putIfMatch === 'function');
  let localState = { day: '', files: 0, bytes: 0 };
  let queue = Promise.resolve();
  const keyFor = (day) => `daily-cap.${name}.${day}.json`;
  const enqueue = (fn) => {
    const run = queue.catch(() => {}).then(fn);
    queue = run.catch(() => {});
    return run;
  };
  const parseState = (buf) => {
    if (!buf) return { files: 0, bytes: 0 };
    try {
      const parsed = JSON.parse(buf.toString('utf8'));
      const files = Number(parsed?.files);
      const bytes = Number(parsed?.bytes);
      return {
        files: Number.isInteger(files) && files >= 0 ? files : 0,
        bytes: Number.isFinite(bytes) && bytes >= 0 ? Math.floor(bytes) : 0,
      };
    } catch {
      return { files: 0, bytes: 0 };
    }
  };
  const syncLocal = (day, files, bytes) => {
    if (localState.day !== day) localState = { day, files, bytes };
    else {
      if (files > localState.files) localState.files = files;
      if (bytes > localState.bytes) localState.bytes = bytes;
    }
  };

  return {
    async tryConsume(fileBytes) {
      const size = Number.isFinite(fileBytes) && fileBytes > 0 ? Math.floor(fileBytes) : 0;
      if (size <= 0) return { ok: false, reason: 'invalid_size' };
      return enqueue(async () => {
        const t0 = now();
        const day0 = utcDay(t0);
        if (localState.day === day0) {
          if (localState.files >= maxFiles) return { ok: false, reason: 'daily_files_cap' };
          if (localState.bytes + size > maxBytes) return { ok: false, reason: 'daily_bytes_cap' };
        }
        if (!hasCas) {
          if (localState.day !== day0) localState = { day: day0, files: 0, bytes: 0 };
          if (localState.files >= maxFiles) return { ok: false, reason: 'daily_files_cap' };
          if (localState.bytes + size > maxBytes) return { ok: false, reason: 'daily_bytes_cap' };
          localState.files += 1;
          localState.bytes += size;
          return { ok: true, files: localState.files, bytes: localState.bytes };
        }
        for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
          const t = now();
          const day = utcDay(t);
          let current;
          let generation;
          try {
            const res = await blobs.getWithMeta(keyFor(day));
            current = res.exists ? parseState(res.body) : { files: 0, bytes: 0 };
            generation = res.generation;
          } catch (err) {
            if (err?.code === 412 && attempt < maxRetries) continue;
            log(`replay-archive daily-cap read failed (${err?.code ?? err?.name ?? 'error'})`);
            return { ok: false, reason: 'daily_cap_unavailable' };
          }
          syncLocal(day, current.files, current.bytes);
          if (current.files >= maxFiles) return { ok: false, reason: 'daily_files_cap' };
          if (current.bytes + size > maxBytes) return { ok: false, reason: 'daily_bytes_cap' };
          const nextFiles = current.files + 1;
          const nextBytes = current.bytes + size;
          const body = Buffer.from(JSON.stringify({ day, files: nextFiles, bytes: nextBytes, updated_at: t }));
          try {
            const put = await blobs.putIfMatch(keyFor(day), body, generation);
            if (put.ok) {
              syncLocal(day, nextFiles, nextBytes);
              return { ok: true, files: nextFiles, bytes: nextBytes };
            }
          } catch (err) {
            log(`replay-archive daily-cap write failed (${err?.code ?? err?.name ?? 'error'})`);
            return { ok: false, reason: 'daily_cap_unavailable' };
          }
        }
        log('replay-archive daily-cap cas_retries_exhausted');
        return { ok: false, reason: 'daily_cap_unavailable' };
      });
    },
  };
}

/**
 * GCS-backed `.dem` archive storing replays under `${prefix}${matchId}.dem.bin` with
 * write-once precondition (`ifGenerationMatch: '0'`) and UTC-daily anti-abuse caps.
 *
 * @param {{
 *   bucket: any,
 *   prefix?: string,
 *   dailyCap?: { tryConsume: (bytes?: number) => Promise<{ ok: boolean, reason?: string }> } | null,
 *   capBlobs?: any,
 *   dailyMaxFiles?: number,
 *   dailyMaxBytes?: number,
 *   maxBytes?: number,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 * }} o
 */
export function createGcsReplayArchive({
  bucket,
  prefix = DEFAULT_ARCHIVE_PREFIX,
  dailyCap = null,
  capBlobs = null,
  dailyMaxFiles = DEFAULT_DAILY_MAX_FILES,
  dailyMaxBytes = DEFAULT_DAILY_MAX_BYTES,
  maxBytes = REPLAY_MAX_DOWNLOAD_BYTES,
  now = () => Date.now(),
  log = () => {},
}) {
  if (!bucket || typeof bucket.file !== 'function') throw new Error('gcs_bucket_required');
  const pfx = normalizePrefix(prefix);
  const keyOf = (id) => `${pfx}${id}.dem.bin`;
  const byteAndFileCap = createReplayArchiveDailyCap({
    blobs: capBlobs,
    maxFiles: dailyMaxFiles,
    maxBytes: dailyMaxBytes,
    now,
    log,
  });

  async function checkExists(id, opts) {
    const file = bucket.file(keyOf(id));
    if (typeof file.exists === 'function') return Boolean(await file.exists(opts));
    try {
      await file.getMetadata();
      return true;
    } catch (err) {
      if (err?.code === 404) return false;
      throw err;
    }
  }

  return {
    kind: 'gcs',
    prefix: pfx,
    async has(matchId, opts = {}) {
      const id = validMatchId(matchId);
      if (!id) return false;
      try {
        return await checkExists(id, opts);
      } catch (err) {
        log(`replay-archive has failed match=${id} (${err?.code ?? err?.message ?? 'error'})`);
        return false;
      }
    },
    async fetchToFile(matchId, destPath, { maxBytes: cap = maxBytes, timeoutMs = 120_000, signal = null } = {}) {
      const id = validMatchId(matchId);
      if (!id) throw Object.assign(new Error('invalid_match_id'), { code: 'invalid_match_id' });
      const file = bucket.file(keyOf(id));
      if (typeof file.downloadStream !== 'function') {
        throw Object.assign(new Error('download_stream_unsupported'), { code: 'unsupported' });
      }
      const { bytes } = await file.downloadStream(destPath, { maxBytes: cap, timeoutMs, signal });
      return { ok: true, bytes };
    },
    async storeFile(matchId, filePath, meta = {}, { timeoutMs = 60_000, signal = null } = {}) {
      const id = validMatchId(matchId);
      if (!id) return { archived: false, reason: 'invalid_match_id' };
      try {
        const info = await stat(filePath);
        const size = info.size;
        if (!info.isFile() || size < 1024) return { archived: false, reason: 'too_small' };
        if (size > maxBytes) return { archived: false, reason: 'too_large' };

        // Avoid charging daily cap when this match is already archived.
        const exists = await checkExists(id, { timeoutMs: Math.min(timeoutMs, 15_000), signal }).catch(() => false);
        if (exists) return { archived: true, alreadyExists: true, bytes: size };

        if (dailyCap && typeof dailyCap.tryConsume === 'function') {
          const ext = await dailyCap.tryConsume(size);
          if (!ext?.ok) {
            const reason = ext?.reason ?? 'daily_cap';
            log(`replay-archive skipped match=${id} reason=${reason} bytes=${size}`);
            return { archived: false, reason };
          }
        }
        const capRes = await byteAndFileCap.tryConsume(size);
        if (!capRes.ok) {
          log(`replay-archive skipped match=${id} reason=${capRes.reason} bytes=${size}`);
          return { archived: false, reason: capRes.reason };
        }

        const file = bucket.file(keyOf(id));
        const res = await file.saveStream(filePath, {
          contentType: 'application/octet-stream',
          metadata: { match_id: id, bytes: String(size), ...meta },
          preconditionOpts: { ifGenerationMatch: '0' },
          timeoutMs,
          signal,
        });
        if (res?.alreadyExists) {
          return { archived: true, alreadyExists: true, bytes: size };
        }
        log(`replay-archive stored match=${id} bytes=${size}`);
        return { archived: true, alreadyExists: false, bytes: size };
      } catch (err) {
        const reason = err?.code != null ? String(err.code) : (err?.name ?? 'archive_failed');
        log(`replay-archive store failed match=${id} reason=${reason}`);
        return { archived: false, reason };
      }
    },
    async list({ maxPages = 50, maxResults = 1000 } = {}) {
      if (typeof bucket.list !== 'function') return [];
      const names = await bucket.list(pfx, { maxPages, maxResults });
      const ids = [];
      for (const name of names) {
        if (typeof name !== 'string' || !name.startsWith(pfx)) continue;
        const rel = name.slice(pfx.length);
        const m = ARCHIVE_FILE_RE.exec(rel);
        if (m) ids.push(m[1]);
      }
      return ids.sort((a, b) => Number(a) - Number(b));
    },
  };
}

/**
 * Local filesystem `.dem` archive (for DSH Desktop and local dev).
 * Uses atomic temp-file + rename writes and LRU eviction by `mtimeMs` above `maxBytesTotal`.
 *
 * @param {{
 *   dir: string,
 *   maxBytesTotal?: number,
 *   maxBytes?: number,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 * }} o
 */
export function createDirReplayArchive({
  dir,
  maxBytesTotal = DEFAULT_DIR_MAX_BYTES_TOTAL,
  maxBytes = REPLAY_MAX_DOWNLOAD_BYTES,
  now = () => Date.now(),
  log = () => {},
}) {
  if (!dir || typeof dir !== 'string') throw new Error('archive_dir_required');
  const limitTotal = Number.isFinite(maxBytesTotal) && maxBytesTotal > 0 ? Math.floor(maxBytesTotal) : DEFAULT_DIR_MAX_BYTES_TOTAL;
  const pathOf = (id) => join(dir, `${id}.dem.bin`);
  let seq = 0;

  async function touch(filePath) {
    const t = new Date(now());
    await utimes(filePath, t, t).catch(() => {});
  }

  async function evictIfNeeded(keepName) {
    let entries;
    try { entries = await readdir(dir); } catch { return; }
    const items = [];
    let total = 0;
    for (const name of entries) {
      if (!ARCHIVE_FILE_RE.test(name)) continue;
      const full = join(dir, name);
      try {
        const s = await stat(full);
        if (!s.isFile()) continue;
        total += s.size;
        items.push({ name, full, size: s.size, mtimeMs: s.mtimeMs });
      } catch { /* disappeared */ }
    }
    if (total <= limitTotal) return;
    items.sort((a, b) => a.mtimeMs - b.mtimeMs || a.name.localeCompare(b.name));
    for (const item of items) {
      if (total <= limitTotal) break;
      if (item.name === keepName) continue;
      await rm(item.full, { force: true }).catch(() => {});
      total -= item.size;
      log(`replay-archive evicted ${item.name} size=${item.size}`);
    }
  }

  return {
    kind: 'dir',
    dir,
    async has(matchId) {
      const id = validMatchId(matchId);
      if (!id) return false;
      try {
        const s = await stat(pathOf(id));
        return s.isFile() && s.size >= 1024;
      } catch {
        return false;
      }
    },
    async fetchToFile(matchId, destPath, { maxBytes: cap = maxBytes, signal = null } = {}) {
      const id = validMatchId(matchId);
      if (!id) throw Object.assign(new Error('invalid_match_id'), { code: 'invalid_match_id' });
      const src = pathOf(id);
      const s = await stat(src);
      if (!s.isFile()) throw Object.assign(new Error('not_found'), { code: 'ENOENT' });
      if (Number.isFinite(cap) && s.size > cap) throw Object.assign(new Error('too_large'), { code: 'too_large' });
      let bytes = 0;
      const counter = new Transform({
        transform(chunk, _enc, cb) {
          bytes += chunk.length;
          if (Number.isFinite(cap) && bytes > cap) {
            cb(Object.assign(new Error('too_large'), { code: 'too_large' }));
            return;
          }
          cb(null, chunk);
        },
      });
      try {
        await pipeline(createReadStream(src), counter, createWriteStream(destPath), ...(signal ? [{ signal }] : []));
        await touch(src);
        return { ok: true, bytes };
      } catch (err) {
        await rm(destPath, { force: true }).catch(() => {});
        throw err;
      }
    },
    async storeFile(matchId, srcPath, _meta = {}, { signal = null } = {}) {
      const id = validMatchId(matchId);
      if (!id) return { archived: false, reason: 'invalid_match_id' };
      const targetName = `${id}.dem.bin`;
      const target = pathOf(id);
      let tmp = null;
      try {
        const srcStat = await stat(srcPath);
        if (!srcStat.isFile() || srcStat.size < 1024) return { archived: false, reason: 'too_small' };
        if (srcStat.size > maxBytes) return { archived: false, reason: 'too_large' };
        await mkdir(dir, { recursive: true });
        try {
          const existing = await stat(target);
          if (existing.isFile() && existing.size >= 1024) {
            await touch(target);
            return { archived: true, alreadyExists: true, bytes: existing.size };
          }
        } catch { /* not archived yet */ }

        tmp = join(dir, `.${id}.${process.pid}.${seq += 1}.tmp`);
        await pipeline(createReadStream(srcPath), createWriteStream(tmp), ...(signal ? [{ signal }] : []));
        await touch(tmp);
        await rename(tmp, target);
        tmp = null;
        await evictIfNeeded(targetName);
        return { archived: true, alreadyExists: false, bytes: srcStat.size };
      } catch (err) {
        if (tmp) await rm(tmp, { force: true }).catch(() => {});
        const reason = err?.code != null ? String(err.code) : (err?.name ?? 'archive_failed');
        log(`replay-archive dir store failed match=${id} reason=${reason}`);
        return { archived: false, reason };
      }
    },
    async list() {
      try {
        const entries = await readdir(dir);
        const ids = [];
        for (const name of entries) {
          const m = ARCHIVE_FILE_RE.exec(name);
          if (m) ids.push(m[1]);
        }
        return ids.sort((a, b) => Number(a) - Number(b));
      } catch {
        return [];
      }
    },
  };
}

/**
 * Construct the replay archive from environment variables:
 *   - Disabled cleanly when `REPLAY_ARCHIVE_DISABLED=1`.
 *   - `REPLAY_ARCHIVE_BUCKET || AGENT_BUCKET` → GCS archive under `REPLAY_ARCHIVE_PREFIX || 'replays/'`.
 *   - Otherwise `AGENT_REPLAY_DIR` → local directory archive with LRU cap (`REPLAY_ARCHIVE_MAX_GB`, default 2 GB).
 *   - Otherwise `null`.
 */
export function createReplayArchiveFromEnv(env = process.env, deps = {}) {
  if (String(env?.REPLAY_ARCHIVE_DISABLED ?? '').trim() === '1') return null;
  const log = deps.log ?? (() => {});
  const now = deps.now ?? (() => Date.now());
  const bucketName = String(env?.REPLAY_ARCHIVE_BUCKET || env?.AGENT_BUCKET || '').trim();
  if (bucketName) {
    try {
      const gcsBucket = deps.bucket ?? (deps.createBucket ?? createGcsBucket)(bucketName);
      const prefix = String(env?.REPLAY_ARCHIVE_PREFIX || DEFAULT_ARCHIVE_PREFIX).trim() || DEFAULT_ARCHIVE_PREFIX;
      const dailyMaxFiles = parsePositiveEnvInt(env?.REPLAY_ARCHIVE_DAILY_MAX_FILES, DEFAULT_DAILY_MAX_FILES);
      const dailyMaxBytes = parsePositiveEnvInt(env?.REPLAY_ARCHIVE_DAILY_MAX_BYTES, DEFAULT_DAILY_MAX_BYTES);
      const capBlobs = deps.capBlobs ?? createBucketStore(gcsBucket, 'agent/');
      return createGcsReplayArchive({
        bucket: gcsBucket,
        prefix,
        dailyCap: deps.dailyCap ?? null,
        capBlobs,
        dailyMaxFiles,
        dailyMaxBytes,
        now,
        log,
      });
    } catch (err) {
      log(`replay-archive disabled (${err?.message ?? err})`);
      return null;
    }
  }
  const dir = String(env?.AGENT_REPLAY_DIR || '').trim();
  if (dir) {
    const rawGb = Number(env?.REPLAY_ARCHIVE_MAX_GB);
    const maxBytesTotal = Number.isFinite(rawGb) && rawGb > 0
      ? Math.round(rawGb * 1024 ** 3)
      : DEFAULT_DIR_MAX_BYTES_TOTAL;
    return createDirReplayArchive({ dir, maxBytesTotal, now, log });
  }
  return null;
}
