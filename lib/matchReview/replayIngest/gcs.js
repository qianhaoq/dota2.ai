// Minimal injected bucket contract over the GCS JSON API; no cloud call until an
// explicitly configured store performs an operation. Uses workload identity.
import { createReadStream, createWriteStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const RESUMABLE_CHUNK_GRANULARITY = 256 * 1024;
const DEFAULT_STREAM_CHUNK_BYTES = 8 * 1024 * 1024;
const DEFAULT_STREAM_TIMEOUT_MS = 120_000;

function retryDelayMs(retryAfter, attempt) {
  const seconds = Number(retryAfter);
  const date = Date.parse(retryAfter);
  const delay = retryAfter == null ? 0 : Number.isFinite(seconds) ? seconds * 1000 : Number.isFinite(date) ? date - Date.now() : 0;
  return Math.max(1000 * 2 ** (attempt - 1), delay);
}

function combineSignals(timeoutMs, signal) {
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_STREAM_TIMEOUT_MS;
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function snapChunkSize(bytes) {
  const raw = Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : DEFAULT_STREAM_CHUNK_BYTES;
  const snapped = Math.floor(raw / RESUMABLE_CHUNK_GRANULARITY) * RESUMABLE_CHUNK_GRANULARITY;
  return Math.max(RESUMABLE_CHUNK_GRANULARITY, snapped);
}

/** @param {string} name @param {{fetchImpl?: typeof fetch, tokenProvider?: () => Promise<string>}} [options] */
export function createGcsBucket(name, { fetchImpl = fetch, tokenProvider } = {}) {
  if (!/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(name)) throw new Error('invalid_bucket');
  const token = tokenProvider ?? (async () => {
    const r = await fetchImpl('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
      headers: { 'Metadata-Flavor': 'Google' },
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error('workload_identity_unavailable');
    return (await r.json()).access_token;
  });

  async function request(url, options = {}, key, method, { timeoutMs = 30000, signal = null, acceptStatuses = null } = {}) {
    for (let attempt = 1; attempt <= 6; attempt++) {
      let r;
      try {
        r = await fetchImpl(url, {
          ...options,
          headers: { Authorization: `Bearer ${await token()}`, ...options.headers },
          signal: combineSignals(timeoutMs, signal),
        });
      } catch (error) {
        console.error('replay_store_request', { key, method, status: null, attempt, retryAfter: null });
        throw Object.assign(
          new Error(error?.message === 'workload_identity_unavailable' ? 'workload_identity_unavailable' : 'gcs_request_failed'),
          { code: error?.code },
        );
      }
      if (r.ok || (acceptStatuses && acceptStatuses.has(r.status))) return r;
      const retryAfter = r.headers?.get?.('Retry-After') ?? null;
      // Missing snapshots and CAS conflicts are expected transaction control flow.
      if (r.status !== 404 && r.status !== 412) {
        console.error('replay_store_request', { key, method, status: r.status, attempt, retryAfter });
      }
      if ((r.status === 429 || r.status === 503) && attempt < 6) {
        await r.body?.cancel?.();
        await new Promise((done) => setTimeout(done, retryDelayMs(retryAfter, attempt)));
        continue;
      }
      throw Object.assign(new Error('gcs_request_failed'), { code: r.status });
    }
  }

  return {
    async list(prefix = '', { maxPages = 5, maxResults = 200 } = {}) {
      const names = [];
      let pageToken = '';
      const pages = Number.isInteger(maxPages) && maxPages > 0 ? maxPages : 5;
      const pageSize = Number.isInteger(maxResults) && maxResults > 0 ? Math.min(1000, maxResults) : 200;
      for (let page = 0; page < pages; page++) {
        const params = new URLSearchParams({ fields: 'items(name),nextPageToken', maxResults: String(pageSize) });
        if (prefix) params.set('prefix', prefix);
        if (pageToken) params.set('pageToken', pageToken);
        const data = await (await request(`https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(name)}/o?${params}`, {}, prefix, 'list')).json();
        for (const item of data?.items ?? []) if (typeof item?.name === 'string') names.push(item.name);
        if (!data?.nextPageToken) break;
        pageToken = String(data.nextPageToken);
      }
      return names;
    },
    file(key) {
      const base = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(name)}/o/${encodeURIComponent(key)}`;
      return {
        async getMetadata() {
          return [await (await request(base, {}, key, 'getMetadata')).json()];
        },
        async exists({ timeoutMs = 15000, signal = null } = {}) {
          try {
            await request(base, {}, key, 'exists', { timeoutMs, signal });
            return true;
          } catch (error) {
            if (error?.code === 404) return false;
            throw error;
          }
        },
        async delete({ preconditionOpts } = {}) {
          const condition = preconditionOpts?.ifGenerationMatch;
          await request(base + (condition != null ? '?ifGenerationMatch=' + encodeURIComponent(condition) : ''), { method: 'DELETE' }, key, 'delete');
        },
        async download({ preconditionOpts } = {}) {
          const condition = preconditionOpts?.ifGenerationMatch;
          return [Buffer.from(await (await request(base + '?alt=media' + (condition != null ? '&ifGenerationMatch=' + encodeURIComponent(condition) : ''), {}, key, 'download')).arrayBuffer())];
        },
        async save(body, { preconditionOpts } = {}) {
          const condition = preconditionOpts?.ifGenerationMatch;
          const res = await request(
            `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(name)}/o?uploadType=media&name=${encodeURIComponent(key)}`
              + (condition != null ? '&ifGenerationMatch=' + encodeURIComponent(condition) : ''),
            { method: 'POST', headers: { 'Content-Type': 'application/json' }, body },
            key,
            'save',
          );
          return [await res.json().catch(() => ({}))];
        },
        /**
         * Stream a local file to GCS via the JSON Resumable Upload protocol in fixed chunks
         * (default 8 MiB) without buffering the full file in Node heap.
         * Treats 412 with `ifGenerationMatch: '0'` cleanly as `{ ok: true, alreadyExists: true }`.
         */
        async saveStream(filePath, {
          contentType = 'application/octet-stream',
          metadata = {},
          preconditionOpts = {},
          timeoutMs = DEFAULT_STREAM_TIMEOUT_MS,
          chunkBytes = DEFAULT_STREAM_CHUNK_BYTES,
          signal = null,
        } = {}) {
          const info = await stat(filePath);
          const totalBytes = info.size;
          const condition = preconditionOpts?.ifGenerationMatch;
          const isCreateOnly = condition != null && String(condition) === '0';
          const deadline = combineSignals(timeoutMs, signal);
          const initUrl = `https://storage.googleapis.com/upload/storage/v1/b/${encodeURIComponent(name)}/o?uploadType=resumable&name=${encodeURIComponent(key)}`
            + (condition != null ? '&ifGenerationMatch=' + encodeURIComponent(condition) : '');
          const cleanMeta = metadata && typeof metadata === 'object'
            ? Object.fromEntries(Object.entries(metadata).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]))
            : {};

          let initRes;
          try {
            initRes = await request(initUrl, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json; charset=UTF-8',
                'X-Upload-Content-Type': contentType,
                'X-Upload-Content-Length': String(totalBytes),
              },
              body: JSON.stringify(Object.keys(cleanMeta).length ? { metadata: cleanMeta } : {}),
            }, key, 'saveStream:init', { timeoutMs, signal: deadline });
          } catch (error) {
            if (isCreateOnly && error?.code === 412) return { ok: true, alreadyExists: true };
            throw error;
          }

          const sessionUri = initRes.headers?.get?.('location') ?? initRes.headers?.get?.('Location');
          if (!sessionUri) throw Object.assign(new Error('gcs_resumable_missing_location'), { code: 'missing_location' });

          const sendChunk = async (chunk, offset, isFinal) => {
            const headers = {
              'Content-Type': contentType,
              'Content-Length': String(chunk.length),
              'Content-Range': totalBytes === 0
                ? 'bytes */0'
                : `bytes ${offset}-${offset + chunk.length - 1}/${totalBytes}`,
            };
            const accept = isFinal ? new Set([200, 201]) : new Set([200, 201, 308]);
            try {
              const res = await request(sessionUri, {
                method: 'PUT',
                headers,
                body: chunk,
              }, key, 'saveStream:chunk', { timeoutMs, signal: deadline, acceptStatuses: accept });
              await res.body?.cancel?.();
              return { ok: true };
            } catch (error) {
              if (isCreateOnly && error?.code === 412) return { ok: true, alreadyExists: true };
              throw error;
            }
          };

          if (totalBytes === 0) {
            const emptyRes = await sendChunk(Buffer.alloc(0), 0, true);
            return emptyRes.alreadyExists ? { ok: true, alreadyExists: true } : { ok: true, bytes: 0 };
          }

          const chunkSize = snapChunkSize(chunkBytes);
          const stream = createReadStream(filePath, { highWaterMark: RESUMABLE_CHUNK_GRANULARITY });
          let pending = [];
          let pendingLen = 0;
          let offset = 0;

          try {
            for await (const piece of stream) {
              if (deadline.aborted) throw deadline.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' });
              const buf = Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
              pending.push(buf);
              pendingLen += buf.length;
              while (pendingLen >= chunkSize) {
                const combined = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingLen);
                const toSend = combined.subarray(0, chunkSize);
                const remainder = combined.subarray(chunkSize);
                pending = remainder.length ? [remainder] : [];
                pendingLen = remainder.length;
                const isFinal = offset + toSend.length >= totalBytes;
                const chunkOut = await sendChunk(toSend, offset, isFinal);
                if (chunkOut.alreadyExists) {
                  stream.destroy();
                  return { ok: true, alreadyExists: true };
                }
                offset += toSend.length;
              }
            }
            if (pendingLen > 0) {
              const finalChunk = pending.length === 1 ? pending[0] : Buffer.concat(pending, pendingLen);
              const chunkOut = await sendChunk(finalChunk, offset, true);
              if (chunkOut.alreadyExists) return { ok: true, alreadyExists: true };
              offset += finalChunk.length;
            }
          } finally {
            stream.destroy();
          }
          return { ok: true, bytes: offset };
        },
        /**
         * Stream a GCS object directly to `destPath`, enforcing `maxBytes` and cleaning up
         * any partial file on cap breach, error, or abort.
         */
        async downloadStream(destPath, {
          maxBytes = Infinity,
          timeoutMs = DEFAULT_STREAM_TIMEOUT_MS,
          signal = null,
          preconditionOpts = {},
        } = {}) {
          const condition = preconditionOpts?.ifGenerationMatch;
          const url = base + '?alt=media' + (condition != null ? '&ifGenerationMatch=' + encodeURIComponent(condition) : '');
          const deadline = combineSignals(timeoutMs, signal);
          const res = await request(url, {}, key, 'downloadStream', { timeoutMs, signal: deadline });
          const contentLen = Number(res.headers?.get?.('content-length'));
          if (Number.isFinite(maxBytes) && Number.isFinite(contentLen) && contentLen > maxBytes) {
            await res.body?.cancel?.();
            throw Object.assign(new Error('too_large'), { code: 'too_large' });
          }

          let bytes = 0;
          const cap = new Transform({
            transform(chunk, _enc, cb) {
              bytes += chunk.length;
              if (Number.isFinite(maxBytes) && bytes > maxBytes) {
                cb(Object.assign(new Error('too_large'), { code: 'too_large' }));
                return;
              }
              cb(null, chunk);
            },
          });

          try {
            let source;
            if (res.body && typeof res.body.getReader === 'function') {
              source = Readable.fromWeb(res.body);
            } else if (res.body && typeof res.body.pipe === 'function') {
              source = res.body;
            } else if (typeof res.arrayBuffer === 'function') {
              const buf = Buffer.from(await res.arrayBuffer());
              if (Number.isFinite(maxBytes) && buf.length > maxBytes) {
                throw Object.assign(new Error('too_large'), { code: 'too_large' });
              }
              source = Readable.from([buf]);
            } else {
              throw Object.assign(new Error('gcs_empty_body'), { code: 'empty_body' });
            }
            await pipeline(source, cap, createWriteStream(destPath), { signal: deadline });
            return { bytes };
          } catch (error) {
            await res.body?.cancel?.().catch?.(() => {});
            await rm(destPath, { force: true }).catch(() => {});
            throw error;
          }
        },
      };
    },
  };
}
