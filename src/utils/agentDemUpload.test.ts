import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
const express = createRequire(import.meta.url)('express');
import {
  SIGNED_UPLOAD_MAX_BYTES,
  SIGNED_UPLOAD_MIN_BYTES,
  createV4SignedPutUrl,
} from '../../lib/matchReview/replayIngest/gcs.js';
import {
  createRemotePipeline,
  isUploadKeyFor,
  parseUploadedDem,
} from '../../lib/agent/tracePipeline.js';
import { createTraceWorkerServer } from '../../scripts/trace-worker.mjs';
import { createAgentService } from '../../lib/agent/service.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { createFileStore, createJsonStore, createTraceStore } from '../../lib/agent/stores.js';
import { REPLAY_MAX_DOWNLOAD_BYTES } from '../../lib/matchReview/replayIngest/capacity.js';

const MATCH_ID = 9100904020;
const VALID_HEX = '0123456789abcdef0123456789abcdef';
const VALID_KEY = `uploads/${MATCH_ID}/${VALID_HEX}.dem`;

function makeMinimalTrace(matchId = MATCH_ID) {
  const heroes = [
    'axe', 'phantom_assassin', 'necrolyte', 'venomancer', 'mirana',
    'sven', 'beastmaster', 'undying', 'skywrath_mage', 'dark_willow',
  ].map((key, idx) => ({ key, team: idx < 5 ? 2 : 3, player_index: idx }));
  return {
    schema: 'dota2.ai/match-trace@1',
    trace_build_version: 99,
    match_id: matchId,
    t0: 0,
    n: 120,
    heroes,
    deaths: [],
  };
}

function makeFakeDemBuffer(size = 4096) {
  const buf = Buffer.alloc(size, 0x41);
  buf.write('PBDEMS2\0', 0, 'latin1');
  return buf;
}

describe('Phase 2.3: GCS V4 Signed PUT URL & CORS config', () => {
  it('builds a standard GOOG4-RSA-SHA256 canonical request and signs via injected signBytes', async () => {
    let seenPayload = '';
    const res = await createV4SignedPutUrl({
      bucket: 'dota2ai-agent-prod',
      key: VALID_KEY,
      contentLength: 1048576,
      contentType: 'application/octet-stream',
      expiresSec: 600,
      serviceAccountEmail: 'upload-signer@dota2ai.iam.gserviceaccount.com',
      now: () => new Date('2026-12-01T06:00:00Z'),
      signBytes: async (buf) => {
        seenPayload = buf.toString('utf8');
        return Buffer.from('deadbeef01234567', 'hex');
      },
    });

    const expectedQuery = [
      'X-Goog-Algorithm=GOOG4-RSA-SHA256',
      `X-Goog-Credential=${encodeURIComponent('upload-signer@dota2ai.iam.gserviceaccount.com/20261201/auto/storage/goog4_request')}`,
      'X-Goog-Date=20261201T060000Z',
      'X-Goog-Expires=600',
      'X-Goog-SignedHeaders=content-length%3Bcontent-type%3Bhost',
    ].join('&');
    const expectedCanonical = [
      'PUT',
      `/dota2ai-agent-prod/${VALID_KEY}`,
      expectedQuery,
      'content-length:1048576\ncontent-type:application/octet-stream\nhost:storage.googleapis.com\n',
      'content-length;content-type;host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const expectedHash = createHash('sha256').update(expectedCanonical, 'utf8').digest('hex');
    const expectedStringToSign = `GOOG4-RSA-SHA256\n20261201T060000Z\n20261201/auto/storage/goog4_request\n${expectedHash}`;

    expect(res.canonicalRequest).toBe(expectedCanonical);
    expect(res.stringToSign).toBe(expectedStringToSign);
    expect(seenPayload).toBe(expectedStringToSign);
    expect(res.url).toBe(`https://storage.googleapis.com/dota2ai-agent-prod/${VALID_KEY}?${expectedQuery}&X-Goog-Signature=deadbeef01234567`);
    expect(res.headers).toEqual({
      'Content-Type': 'application/octet-stream',
      'Content-Length': '1048576',
    });
  });

  it('signs via IAM Credentials signBlob REST API using workload identity access token', async () => {
    const calls: { url: string; init: any }[] = [];
    const fakeSig = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd]);
    const fetchImpl = vi.fn(async (url: string, init?: any) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ signedBlob: fakeSig.toString('base64') }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const out = await createV4SignedPutUrl({
      bucket: 'dota2ai-agent-prod',
      key: VALID_KEY,
      contentLength: 2048,
      expiresSec: 600,
      serviceAccountEmail: 'web-sa@proj.iam.gserviceaccount.com',
      tokenProvider: async () => 'ya29.test-workload-token',
      fetchImpl: fetchImpl as any,
      now: () => new Date('2026-12-01T12:30:00Z'),
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/web-sa%40proj.iam.gserviceaccount.com:signBlob');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.headers.Authorization).toBe('Bearer ya29.test-workload-token');
    const sentBody = JSON.parse(calls[0].init.body);
    expect(Buffer.from(sentBody.payload, 'base64').toString('utf8')).toBe(out.stringToSign);
    expect(out.url).toContain('X-Goog-Signature=aabbccdd');
  });

  it('enforces byte limits (1024..256 MB), expiry cap (<=900s), and key/bucket safety', async () => {
    const base = {
      bucket: 'dota2ai-agent-prod',
      key: VALID_KEY,
      contentLength: 4096,
      expiresSec: 600,
      serviceAccountEmail: 'sa@proj.iam.gserviceaccount.com',
      signBytes: () => Buffer.from('00', 'hex'),
    };
    await expect(createV4SignedPutUrl({ ...base, contentLength: SIGNED_UPLOAD_MIN_BYTES - 1 })).rejects.toThrow(/invalid_content_length/);
    await expect(createV4SignedPutUrl({ ...base, contentLength: SIGNED_UPLOAD_MAX_BYTES + 1 })).rejects.toThrow(/too_large/);
    await expect(createV4SignedPutUrl({ ...base, expiresSec: 901 })).rejects.toThrow(/invalid_expires/);
    await expect(createV4SignedPutUrl({ ...base, key: `uploads/${MATCH_ID}/../other.dem` })).rejects.toThrow(/invalid_key/);
    await expect(createV4SignedPutUrl({ ...base, bucket: 'BAD_BUCKET' })).rejects.toThrow(/invalid_bucket/);
    await expect(createV4SignedPutUrl({ ...base, serviceAccountEmail: 'not-an-email' })).rejects.toThrow(/invalid_service_account/);
  });

  it('validates upload_key strictly against ^uploads/${matchId}/[a-f0-9]{16,64}\\.dem$', () => {
    expect(isUploadKeyFor(`uploads/${MATCH_ID}/0123456789abcdef.dem`, MATCH_ID)).toBe(true);
    expect(isUploadKeyFor(VALID_KEY, MATCH_ID)).toBe(true);
    expect(isUploadKeyFor(`uploads/${MATCH_ID}/${'a'.repeat(64)}.dem`, MATCH_ID)).toBe(true);

    // Reject path traversal, cross-match keys, uppercase, short/long hex, wrong suffix
    expect(isUploadKeyFor(`uploads/${MATCH_ID}/../999/0123456789abcdef.dem`, MATCH_ID)).toBe(false);
    expect(isUploadKeyFor(`uploads/9999999999/0123456789abcdef.dem`, MATCH_ID)).toBe(false);
    expect(isUploadKeyFor(`uploads/${MATCH_ID}/0123456789ABCDEF.dem`, MATCH_ID)).toBe(false);
    expect(isUploadKeyFor(`uploads/${MATCH_ID}/0123456789abcde.dem`, MATCH_ID)).toBe(false);
    expect(isUploadKeyFor(`uploads/${MATCH_ID}/${'a'.repeat(65)}.dem`, MATCH_ID)).toBe(false);
    expect(isUploadKeyFor(`uploads/${MATCH_ID}/0123456789abcdef.dem.bz2`, MATCH_ID)).toBe(false);
    expect(isUploadKeyFor(`replays/${MATCH_ID}.dem.bin`, MATCH_ID)).toBe(false);
    expect(isUploadKeyFor(null as any, MATCH_ID)).toBe(false);
  });

  it('ships valid declarative GCS CORS config in infra/replay-upload-cors.json', () => {
    const cors = JSON.parse(readFileSync('infra/replay-upload-cors.json', 'utf8'));
    expect(Array.isArray(cors)).toBe(true);
    expect(cors[0].origin).toEqual([
      'https://dota2.ai',
      'https://www.dota2.ai',
      'https://dota2-ai-33hsqtt6sq-de.a.run.app',
      'https://dota2-ai-preview-33hsqtt6sq-de.a.run.app',
      'http://localhost:5173',
      'http://localhost:8080',
    ]);
    expect(cors[0].method).toContain('PUT');
    expect(cors[0].responseHeader).toEqual(expect.arrayContaining(['Content-Type', 'Content-Length']));
  });
});

describe('Phase 2.3: trace-worker upload parsing, match_id enforcement & guaranteed temp cleanup', () => {
  let workDir: string;
  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), 'dem-upload-worker-'));
  });
  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function makeMockUploadBucket(objects: Map<string, Buffer>) {
    const deleted: string[] = [];
    const seenMaxBytes: number[] = [];
    return {
      deleted,
      seenMaxBytes,
      file(key: string) {
        return {
          async downloadStream(destPath: string, opts: any = {}) {
            seenMaxBytes.push(opts.maxBytes);
            const buf = objects.get(key);
            if (!buf) throw Object.assign(new Error('not_found'), { code: 404 });
            if (Number.isFinite(opts.maxBytes) && buf.length > opts.maxBytes) {
              throw Object.assign(new Error('too_large'), { code: 'too_large' });
            }
            writeFileSync(destPath, buf);
            return { bytes: buf.length };
          },
          async delete() {
            deleted.push(key);
            objects.delete(key);
          },
        };
      },
    };
  }

  it('verifies summary.match_id === id, stores trace, promotes verified bytes to archive, and ALWAYS deletes temp upload', async () => {
    const objects = new Map<string, Buffer>([[VALID_KEY, makeFakeDemBuffer(8192)]]);
    const bucket = makeMockUploadBucket(objects);
    const storedTraces = new Map<string, Buffer>();
    const archivedCalls: any[] = [];
    const traces = { put: async (id: any, body: Buffer) => { storedTraces.set(String(id), body); } };
    const archive = {
      storeFile: async (id: any, filePath: string, meta: any) => {
        archivedCalls.push({ id: String(id), bytes: readFileSync(filePath).length, meta });
        return { archived: true };
      },
    };

    const server = createTraceWorkerServer({
      bin: '/fake/dota-extract',
      traces,
      archive,
      uploadBucket: bucket,
      runExtractorImpl: async () => ({ match_id: MATCH_ID, trace_version: 2 }),
      buildImpl: async () => makeMinimalTrace(MATCH_ID),
      log: () => {},
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      // 1) Traversal / wrong-match upload_key rejected with 400 before touching bucket
      const bad1 = await fetch(`${base}/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ match_id: MATCH_ID, source: 'upload', upload_key: `uploads/${MATCH_ID}/../${VALID_HEX}.dem` }),
      });
      expect(bad1.status).toBe(400);
      const bad2 = await fetch(`${base}/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ match_id: MATCH_ID, source: 'upload', upload_key: `uploads/11111111/${VALID_HEX}.dem` }),
      });
      expect(bad2.status).toBe(400);
      expect(bucket.deleted).toEqual([]);

      // 2) Valid upload succeeds, archives, stores trace, and deletes temp upload object
      const ok = await fetch(`${base}/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ match_id: MATCH_ID, source: 'upload', upload_key: VALID_KEY }),
      });
      expect(ok.status).toBe(200);
      const body = await ok.json();
      expect(body.ok).toBe(true);
      expect(body.source).toBe('upload');
      expect(bucket.seenMaxBytes).toEqual([REPLAY_MAX_DOWNLOAD_BYTES]);
      expect(storedTraces.has(String(MATCH_ID))).toBe(true);
      expect(archivedCalls).toHaveLength(1);
      expect(archivedCalls[0]).toMatchObject({ id: String(MATCH_ID), bytes: 8192, meta: { source: 'upload' } });
      expect(bucket.deleted).toEqual([VALID_KEY]);
      expect(objects.has(VALID_KEY)).toBe(false);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('rejects wrong_match, NEVER promotes to archive or stores trace, and STILL deletes temp upload in finally', async () => {
    const objects = new Map<string, Buffer>([[VALID_KEY, makeFakeDemBuffer(4096)]]);
    const bucket = makeMockUploadBucket(objects);
    const storedTraces = new Map<string, Buffer>();
    const archivedCalls: any[] = [];
    const res = await parseUploadedDem({
      matchId: MATCH_ID,
      uploadKey: VALID_KEY,
      bucket,
      extractorBin: '/fake/dota-extract',
      store: { put: async (id: any, body: Buffer) => { storedTraces.set(String(id), body); } },
      archive: { storeFile: async (id: any) => { archivedCalls.push(id); return { archived: true }; } },
      workRoot: workDir,
      runExtractorImpl: async () => ({ match_id: 9999999999 }),
      buildImpl: async () => makeMinimalTrace(9999999999),
      log: () => {},
    });

    expect(res).toEqual({ ok: false, reason: 'wrong_match' });
    expect(storedTraces.size).toBe(0);
    expect(archivedCalls).toEqual([]);
    expect(bucket.deleted).toEqual([VALID_KEY]);
    expect(objects.has(VALID_KEY)).toBe(false);
  });

  it('rejects non-replay magic bytes and >256 MB uploads while still deleting temp upload in finally', async () => {
    const junkKey = `uploads/${MATCH_ID}/abcdef0123456789.dem`;
    const objects = new Map<string, Buffer>([[junkKey, Buffer.alloc(2048, 0x58)]]);
    const bucket = makeMockUploadBucket(objects);
    const archived: any[] = [];
    const badMagic = await parseUploadedDem({
      matchId: MATCH_ID,
      uploadKey: junkKey,
      bucket,
      extractorBin: '/fake/dota-extract',
      store: { put: async () => {} },
      archive: { storeFile: async (id: any) => { archived.push(id); } },
      workRoot: workDir,
      runExtractorImpl: async () => ({ match_id: MATCH_ID }),
      buildImpl: async () => makeMinimalTrace(MATCH_ID),
      log: () => {},
    });
    expect(badMagic).toEqual({ ok: false, reason: 'invalid_replay' });
    expect(archived).toEqual([]);
    expect(bucket.deleted).toEqual([junkKey]);

    const bigKey = `uploads/${MATCH_ID}/fedcba9876543210.dem`;
    const bigObjects = new Map<string, Buffer>([[bigKey, makeFakeDemBuffer(4096)]]);
    const bigBucket = makeMockUploadBucket(bigObjects);
    const tooBig = await parseUploadedDem({
      matchId: MATCH_ID,
      uploadKey: bigKey,
      bucket: bigBucket,
      maxBytes: 2048,
      extractorBin: '/fake/dota-extract',
      store: { put: async () => {} },
      workRoot: workDir,
      runExtractorImpl: async () => ({ match_id: MATCH_ID }),
      buildImpl: async () => makeMinimalTrace(MATCH_ID),
      log: () => {},
    });
    expect(tooBig).toEqual({ ok: false, reason: 'too_large' });
    expect(bigBucket.deleted).toEqual([bigKey]);
  });

  it('forwards { match_id, source: "upload", upload_key } from createRemotePipeline.runUploaded', async () => {
    const seen: any[] = [];
    const remote = createRemotePipeline({
      url: 'https://trace-worker.internal',
      getMatchDetail: async () => null,
      auth: async () => 'Bearer id-token-123',
      fetchImpl: (async (url: string, init: any) => {
        seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ ok: true, bytes: 12345 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as any,
    });

    expect(await remote.runUploaded(MATCH_ID, 'uploads/12345/bad.dem')).toEqual({ ok: false, reason: 'invalid_upload_key' });
    expect(seen).toHaveLength(0);

    const out = await remote.runUploaded(MATCH_ID, VALID_KEY);
    expect(out).toEqual({ ok: true, bytes: 12345 });
    expect(seen).toEqual([{
      url: 'https://trace-worker.internal/run',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer id-token-123' },
      body: { match_id: MATCH_ID, source: 'upload', upload_key: VALID_KEY },
    }]);
  });
});

describe('Phase 2.3: HTTP contract for /upload-url and /prepare-uploaded', () => {
  let root: string;
  let unconfServer: any;
  let unconfBase = '';
  let confServer: any;
  let confBase = '';
  let guardOk = true;
  let workerMode: 'ok' | 'wrong_match' = 'ok';
  let tracesDir: string;
  let docsDir: string;

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), 'dem-upload-http-'));
    tracesDir = join(root, 'traces');
    docsDir = join(root, 'docs');
    mkdirSync(tracesDir, { recursive: true });
    mkdirSync(docsDir, { recursive: true });

    // 1) Unconfigured server (no demUpload)
    const unconfSvc = createAgentService({
      traces: createTraceStore(createFileStore(join(root, 'unconf-traces'))),
      docs: createJsonStore(createFileStore(join(root, 'unconf-docs'))),
    });
    const app1 = express();
    app1.use(express.json());
    app1.use(createAgentRouter({
      service: unconfSvc,
      resolveClientIp: () => '10.0.0.1',
    }));
    unconfServer = app1.listen(0, '127.0.0.1');
    await new Promise((r) => unconfServer.once('listening', r));
    unconfBase = `http://127.0.0.1:${(unconfServer.address() as AddressInfo).port}`;

    // 2) Configured server with mocked trace store, docs store (with stale replay_gone), and mocked runUploaded
    const traceStore = createTraceStore(createFileStore(tracesDir));
    const docStore = createJsonStore(createFileStore(docsDir));
    // Seed a stale `replay_gone` marker for MATCH_ID
    await docStore.put(`${MATCH_ID}.parse.json`, {
      state: 'failed',
      reason: 'replay_gone',
      verified_gone: true,
      at: Date.now(),
    });
    const pipeline = {
      async run() { return { ok: false, reason: 'replay_gone' }; },
      async runUploaded(id: number | string) {
        if (workerMode === 'wrong_match') return { ok: false, reason: 'wrong_match' };
        const { gzipSync } = await import('node:zlib');
        await traceStore.put(id, gzipSync(JSON.stringify(makeMinimalTrace(Number(id)))));
        return { ok: true, bytes: 2048 };
      },
    };
    const confSvc = createAgentService({
      traces: traceStore,
      docs: docStore,
      pipeline,
      demUpload: {
        bucket: 'dota2ai-agent-test',
        serviceAccountEmail: 'upload@dota2ai.iam.gserviceaccount.com',
        signBytes: () => Buffer.from('cafebabe', 'hex'),
        randomHex: () => VALID_HEX,
      },
    });
    const app2 = express();
    app2.use(express.json());
    app2.use(createAgentRouter({
      service: confSvc,
      resolveClientIp: (req: any) => String(req.headers['x-test-ip'] ?? '10.0.0.2'),
      guard: () => (guardOk ? { ok: true } : { ok: false, status: 403, error: 'Cross-origin' }),
    }));
    confServer = app2.listen(0, '127.0.0.1');
    await new Promise((r) => confServer.once('listening', r));
    confBase = `http://127.0.0.1:${(confServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((r) => unconfServer.close(r));
    await new Promise((r) => confServer.close(r));
    rmSync(root, { recursive: true, force: true });
  });

  const post = async (base: string, path: string, body: any, ip = '10.0.0.2') => {
    const r = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-ip': ip },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };

  it('omits can_upload_dem and answers 503 upload_not_configured when unconfigured', async () => {
    const avail = await (await fetch(`${unconfBase}/api/agent/${MATCH_ID}`)).json();
    expect(avail).not.toHaveProperty('can_upload_dem');
    expect(await post(unconfBase, `/api/agent/${MATCH_ID}/upload-url`, { bytes: 8192 })).toMatchObject({
      status: 503,
      body: { code: 'upload_not_configured' },
    });
    expect(await post(unconfBase, `/api/agent/${MATCH_ID}/prepare-uploaded`, { upload_key: VALID_KEY })).toMatchObject({
      status: 503,
      body: { code: 'upload_not_configured' },
    });
  });

  it('validates upload-url size, same-origin guard, and rate limits via dedicated uploadSignLimiter (5 / 10 min)', async () => {
    const avail = await (await fetch(`${confBase}/api/agent/${MATCH_ID}`)).json();
    expect(avail.can_upload_dem).toBe(true);
    expect(avail.parse).toMatchObject({ status: 'failed', reason: 'replay_gone', final: true });

    // Invalid sizes
    expect((await post(confBase, `/api/agent/${MATCH_ID}/upload-url`, { bytes: 500 }, '10.0.1.1')).status).toBe(400);
    expect(await post(confBase, `/api/agent/${MATCH_ID}/upload-url`, { bytes: REPLAY_MAX_DOWNLOAD_BYTES + 1 }, '10.0.1.1')).toMatchObject({
      status: 413,
      body: { code: 'too_large' },
    });

    // Guard check
    guardOk = false;
    expect((await post(confBase, `/api/agent/${MATCH_ID}/upload-url`, { bytes: 8192 }, '10.0.1.2')).status).toBe(403);
    expect((await post(confBase, `/api/agent/${MATCH_ID}/prepare-uploaded`, { upload_key: VALID_KEY }, '10.0.1.2')).status).toBe(403);
    guardOk = true;

    // 5 successful signed URLs per caller IP -> 6th hits 429 rate_limited
    const statuses: number[] = [];
    let lastBody: any = null;
    for (let i = 0; i < 6; i += 1) {
      const r = await post(confBase, `/api/agent/${MATCH_ID}/upload-url`, { bytes: 8192 }, '10.0.1.9');
      statuses.push(r.status);
      lastBody = r.body;
    }
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect(lastBody.code).toBe('rate_limited');
  });

  it('rejects bad upload_key, preserves replay_gone on wrong_match, and clears replay_gone on verified upgrade', async () => {
    // Bad upload_key formats rejected with 400
    expect(await post(confBase, `/api/agent/${MATCH_ID}/prepare-uploaded`, { upload_key: `uploads/12345/${VALID_HEX}.dem` }, '10.0.2.1')).toMatchObject({
      status: 400,
      body: { code: 'invalid_upload_key' },
    });
    expect(await post(confBase, `/api/agent/${MATCH_ID}/prepare-uploaded`, { upload_key: `uploads/${MATCH_ID}/../${VALID_HEX}.dem` }, '10.0.2.1')).toMatchObject({
      status: 400,
      body: { code: 'invalid_upload_key' },
    });

    // Signed URL succeeds
    const signed = await post(confBase, `/api/agent/${MATCH_ID}/upload-url`, { bytes: 8192 }, '10.0.2.2');
    expect(signed.status).toBe(200);
    expect(signed.body).toMatchObject({
      upload_key: VALID_KEY,
      expires_in_sec: 600,
      max_bytes: REPLAY_MAX_DOWNLOAD_BYTES,
    });
    expect(signed.body.upload_url).toContain('X-Goog-Algorithm=GOOG4-RSA-SHA256');
    expect(signed.body.upload_url).toContain('X-Goog-Signature=cafebabe');

    // Wrong match file fails cleanly and preserves existing replay_gone marker
    workerMode = 'wrong_match';
    const wrong = await post(confBase, `/api/agent/${MATCH_ID}/prepare-uploaded`, { upload_key: VALID_KEY }, '10.0.2.3');
    expect(wrong).toEqual({ status: 200, body: { status: 'failed', reason: 'wrong_match' } });
    const afterWrong = await (await fetch(`${confBase}/api/agent/${MATCH_ID}`)).json();
    expect(afterWrong.trace).toBe(false);
    expect(afterWrong.parse).toMatchObject({ status: 'failed', reason: 'replay_gone', final: true });

    // Verified upload clears stale replay_gone marker and upgrades match to trace: true!
    workerMode = 'ok';
    const ready = await post(confBase, `/api/agent/${MATCH_ID}/prepare-uploaded`, { upload_key: VALID_KEY }, '10.0.2.4');
    expect(ready).toEqual({ status: 200, body: { status: 'ready' } });

    const afterReady = await (await fetch(`${confBase}/api/agent/${MATCH_ID}`)).json();
    expect(afterReady.trace).toBe(true);
    expect(afterReady.heroes.length).toBe(10);

    // Subsequent upload-url requests for an already-parsed match return 409 already_parsed
    expect(await post(confBase, `/api/agent/${MATCH_ID}/upload-url`, { bytes: 8192 }, '10.0.2.5')).toMatchObject({
      status: 409,
      body: { code: 'already_parsed' },
    });
  });

  it('rejects upload-url and prepare-uploaded with 409 upload_not_allowed on unfailed or transient-error matches when CDN parsing is enabled', async () => {
    const freshMatchId = 9100904091;
    const freshKey = `uploads/${freshMatchId}/${VALID_HEX}.dem`;
    expect(await post(confBase, `/api/agent/${freshMatchId}/upload-url`, { bytes: 8192 }, '10.0.4.1')).toMatchObject({
      status: 409,
      body: { code: 'upload_not_allowed' },
    });
    expect(await post(confBase, `/api/agent/${freshMatchId}/prepare-uploaded`, { upload_key: freshKey }, '10.0.4.1')).toMatchObject({
      status: 409,
      body: { code: 'upload_not_allowed' },
    });

    // Transient CDN failure (download_failed) must also reject upload until replay is actually gone/no_replay_url
    const transientMatchId = 9100904092;
    const transientKey = `uploads/${transientMatchId}/${VALID_HEX}.dem`;
    const docStore = createJsonStore(createFileStore(docsDir));
    await docStore.put(`${transientMatchId}.parse.json`, {
      state: 'failed',
      reason: 'download_failed',
      at: Date.now(),
    });
    expect(await post(confBase, `/api/agent/${transientMatchId}/upload-url`, { bytes: 8192 }, '10.0.4.2')).toMatchObject({
      status: 409,
      body: { code: 'upload_not_allowed' },
    });
    expect(await post(confBase, `/api/agent/${transientMatchId}/prepare-uploaded`, { upload_key: transientKey }, '10.0.4.2')).toMatchObject({
      status: 409,
      body: { code: 'upload_not_allowed' },
    });

    // no_replay_url failed match IS allowed to sign and upload
    const noUrlMatchId = 9100904093;
    await docStore.put(`${noUrlMatchId}.parse.json`, {
      state: 'failed',
      reason: 'no_replay_url',
      at: Date.now(),
    });
    const signed = await post(confBase, `/api/agent/${noUrlMatchId}/upload-url`, { bytes: 8192 }, '10.0.4.3');
    expect(signed.status).toBe(200);
    expect(signed.body.upload_key).toBe(`uploads/${noUrlMatchId}/${VALID_HEX}.dem`);
  });

  it('completes 3 consecutive upload-url + prepare-uploaded pairs under the default 5-slot parseLimiter without 429', async () => {
    workerMode = 'ok';
    const ip = '10.0.3.9';
    const docStore = createJsonStore(createFileStore(docsDir));
    for (const matchId of [9100904021, 9100904022, 9100904023]) {
      await docStore.put(`${matchId}.parse.json`, {
        state: 'failed',
        reason: 'replay_gone',
        verified_gone: true,
        at: Date.now(),
      });
      const signed = await post(confBase, `/api/agent/${matchId}/upload-url`, { bytes: 8192 }, ip);
      expect(signed.status).toBe(200);
      expect(signed.body.upload_key).toBe(`uploads/${matchId}/${VALID_HEX}.dem`);

      const prepped = await post(confBase, `/api/agent/${matchId}/prepare-uploaded`, {
        upload_key: signed.body.upload_key,
      }, ip);
      expect(prepped).toEqual({ status: 200, body: { status: 'ready' } });
    }
  });
});

describe('Phase 2.3: parseCoordinator concurrency & deduplication for prepareUploaded', () => {
  function makeHarness({ seededFailed = false } = {}) {
    const tracesMap = new Map<string, any>();
    const docsMap = new Map<string, any>();
    if (seededFailed) {
      docsMap.set(`${MATCH_ID}.parse.json`, {
        state: 'failed',
        reason: 'replay_gone',
        verified_gone: true,
        at: Date.now(),
      });
    }
    const traces = {
      async get(id: number | string) { return tracesMap.get(String(id)) ?? null; },
      async put(id: number | string, trace: any) { tracesMap.set(String(id), trace); },
      evict() {},
    };
    const docs = {
      async get(k: string) { return docsMap.get(k) ?? null; },
      async put(k: string, v: any) { docsMap.set(k, v); },
      async delete(k: string) { docsMap.delete(k); },
    };
    let resolveRun!: (v: { ok: boolean; reason?: string }) => void;
    let resolveUploaded!: (v: { ok: boolean; reason?: string }) => void;
    const runCalls: any[] = [];
    const runUploadedCalls: any[] = [];
    const pipeline = {
      run: vi.fn(async (id: number | string) => {
        runCalls.push(String(id));
        return await new Promise<{ ok: boolean; reason?: string }>((r) => { resolveRun = r; });
      }),
      runUploaded: vi.fn(async (id: number | string, uploadKey: string) => {
        runUploadedCalls.push({ id: String(id), uploadKey });
        const res = await new Promise<{ ok: boolean; reason?: string }>((r) => { resolveUploaded = r; });
        if (res.ok) tracesMap.set(String(id), makeMinimalTrace(Number(id)));
        return res;
      }),
    };
    const svc = createAgentService({
      traces,
      docs,
      pipeline,
      demUpload: {
        bucket: 'dota2ai-agent-test',
        serviceAccountEmail: 'upload@dota2ai.iam.gserviceaccount.com',
        signBytes: () => Buffer.from('cafebabe', 'hex'),
        randomHex: () => VALID_HEX,
      },
    });
    return {
      svc,
      pipeline,
      runCalls,
      runUploadedCalls,
      finishRun: (v: { ok: boolean; reason?: string }) => resolveRun(v),
      finishUploaded: (v: { ok: boolean; reason?: string }) => resolveUploaded(v),
    };
  }

  it('deduplicates two simultaneous prepareUploaded calls: invokes admit once and pipeline.runUploaded once', async () => {
    const h = makeHarness({ seededFailed: true });
    let admitCount = 0;
    const admit = vi.fn(async () => {
      admitCount += 1;
      await new Promise((r) => setTimeout(r, 15));
      return null;
    });

    const p1 = h.svc.prepareUploaded(MATCH_ID, VALID_KEY, { admit });
    const p2 = h.svc.prepareUploaded(MATCH_ID, `uploads/${MATCH_ID}/fedcba9876543210fedcba9876543210.dem`, { admit });

    // Wait for the single upload parse to start
    await vi.waitFor(() => expect(h.pipeline.runUploaded).toHaveBeenCalledTimes(1));
    // The joined duplicate resolves immediately with running state once the job is registered
    await expect(p2).resolves.toEqual({ status: 'running', stage: 'downloading' });

    // Complete the worker parse
    h.finishUploaded({ ok: true });
    await expect(p1).resolves.toEqual({ status: 'ready' });

    expect(admitCount).toBe(1);
    expect(admit).toHaveBeenCalledTimes(1);
    expect(h.pipeline.runUploaded).toHaveBeenCalledTimes(1);
    expect(h.runUploadedCalls).toEqual([{ id: String(MATCH_ID), uploadKey: VALID_KEY }]);
  });

  it('prevents races between concurrent prepareUploaded() and prepare() in both orderings', async () => {
    // 1) prepareUploaded first (on replay_gone match) + concurrent prepare -> prepare joins running upload without running CDN pipeline
    const h1 = makeHarness({ seededFailed: true });
    const admit1 = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return null;
    });
    const up1 = h1.svc.prepareUploaded(MATCH_ID, VALID_KEY, { admit: admit1 });
    const prep1 = h1.svc.prepare(MATCH_ID, { admit: admit1 });

    await vi.waitFor(() => expect(h1.pipeline.runUploaded).toHaveBeenCalledTimes(1));
    await expect(prep1).resolves.toEqual({ status: 'running', stage: 'downloading' });
    h1.finishUploaded({ ok: true });
    await expect(up1).resolves.toEqual({ status: 'ready' });
    expect(admit1).toHaveBeenCalledTimes(1);
    expect(h1.pipeline.run).not.toHaveBeenCalled();

    // 2) prepare first (healthy match) + concurrent prepareUploaded -> upload joins running CDN parse
    const h2 = makeHarness({ seededFailed: false });
    const admit2 = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 10));
      return null;
    });
    const prep2 = h2.svc.prepare(MATCH_ID, { admit: admit2 });
    const up2 = h2.svc.prepareUploaded(MATCH_ID, VALID_KEY, { admit: admit2 });

    await vi.waitFor(() => expect(h2.pipeline.run).toHaveBeenCalledTimes(1));
    await expect(prep2).resolves.toEqual({ status: 'running', stage: 'locating' });
    await expect(up2).resolves.toEqual({ status: 'running', stage: 'locating' });
    expect(admit2).toHaveBeenCalledTimes(1);
    expect(h2.pipeline.runUploaded).not.toHaveBeenCalled();
    h2.finishRun({ ok: false, reason: 'error' });

    // 3) prepare first (stale replay_gone marker) + concurrent prepareUploaded -> prepare reports replay_gone,
    //    and prepareUploaded serializes behind it and upgrades the match via runUploaded
    const h3 = makeHarness({ seededFailed: true });
    const admit3 = vi.fn(async () => null);
    const prep3 = h3.svc.prepare(MATCH_ID, { admit: admit3 });
    const up3 = h3.svc.prepareUploaded(MATCH_ID, VALID_KEY, { admit: admit3 });

    await expect(prep3).resolves.toMatchObject({ status: 'failed', reason: 'replay_gone', final: true });
    await vi.waitFor(() => expect(h3.pipeline.runUploaded).toHaveBeenCalledTimes(1));
    h3.finishUploaded({ ok: true });
    await expect(up3).resolves.toEqual({ status: 'ready' });
    expect(admit3).toHaveBeenCalledTimes(1);
    expect(h3.pipeline.run).not.toHaveBeenCalled();
  });

  it('waitForParse awaits active preparing entries for both prepare() and prepareUploaded() without throwing', async () => {
    // 1) Racing waitForParse against in-flight prepare() (`kind: 'parse'`)
    const tracesMap = new Map<string, any>();
    const docsMap = new Map<string, any>();
    let resolveRun!: (v: { ok: boolean }) => void;
    const svc1 = createAgentService({
      traces: {
        async get(id: number | string) { return tracesMap.get(String(id)) ?? null; },
        evict() {},
      },
      docs: {
        async get(k: string) { return docsMap.get(k) ?? null; },
        async put(k: string, v: any) { docsMap.set(k, v); },
        async delete(k: string) { docsMap.delete(k); },
      },
      pipeline: {
        run: vi.fn(async (id: number | string) => {
          const res = await new Promise<{ ok: boolean }>((r) => { resolveRun = r; });
          if (res.ok) tracesMap.set(String(id), makeMinimalTrace(Number(id)));
          return res;
        }),
      },
    });
    const slowAdmit = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return null;
    };
    const prepP = svc1.prepare(MATCH_ID, { admit: slowAdmit });
    // Invoke waitForParse immediately while preparing.get(id) is active (before activeParses exists)
    const waitP = svc1.waitForParse(MATCH_ID, { timeoutMs: 5000, pollMs: 10 });
    await expect(prepP).resolves.toEqual({ status: 'running', stage: 'locating' });
    resolveRun({ ok: true });
    await expect(waitP).resolves.toEqual({ status: 'ready' });

    // 2) Racing waitForParse against in-flight prepareUploaded() (`kind: 'upload'`)
    const h = makeHarness({ seededFailed: true });
    const upP = h.svc.prepareUploaded(MATCH_ID, VALID_KEY, { admit: slowAdmit });
    const waitUpP = h.svc.waitForParse(MATCH_ID, { timeoutMs: 5000, pollMs: 10 });
    await vi.waitFor(() => expect(h.pipeline.runUploaded).toHaveBeenCalledTimes(1));
    h.finishUploaded({ ok: true });
    await expect(upP).resolves.toEqual({ status: 'ready' });
    await expect(waitUpP).resolves.toEqual({ status: 'ready' });
  });

  it('keeps no_replay_url upload eligibility alive across the 10-min signed URL window (up to 15 min) and isolates per-IP 429 refusals', async () => {
    const tracesMap = new Map<string, any>();
    const docsMap = new Map<string, any>();
    let nowMs = 1_700_000_000_000;
    docsMap.set(`${MATCH_ID}.parse.json`, {
      state: 'failed',
      reason: 'no_replay_url',
      at: nowMs,
    });
    const runUploaded = vi.fn(async (id: number | string) => {
      tracesMap.set(String(id), makeMinimalTrace(Number(id)));
      return { ok: true, bytes: 1024 };
    });
    const svc = createAgentService({
      traces: { async get(id: number | string) { return tracesMap.get(String(id)) ?? null; }, evict() {} },
      docs: {
        async get(k: string) { return docsMap.get(k) ?? null; },
        async put(k: string, v: any) { docsMap.set(k, v); },
        async delete(k: string) { docsMap.delete(k); },
      },
      now: () => nowMs,
      pipeline: {
        run: async () => ({ ok: false, reason: 'no_replay_url' }),
        runUploaded,
      },
      demUpload: {
        bucket: 'dota2ai-agent-test',
        serviceAccountEmail: 'upload@dota2ai.iam.gserviceaccount.com',
        signBytes: () => Buffer.from('cafebabe', 'hex'),
        randomHex: () => VALID_HEX,
      },
    });

    // Advance 6 minutes (past 5-minute PARSE_RETRY_MS where parseState() flips to 'none', inside 15-min UPLOAD_ELIGIBILITY_MS).
    nowMs += 6 * 60_000;
    const avail = await svc.availability(MATCH_ID);
    expect(avail.parse).toEqual({ status: 'none' });
    const signed = await svc.createUploadUrl(MATCH_ID, 2048);
    expect(signed).toMatchObject({ status: 'ok', upload_key: VALID_KEY });

    // Caller A is refused with 429 while Caller B concurrently calls prepareUploaded -> Caller B must succeed!
    const refusal = { status: 429, body: { code: 'rate_limited' } };
    const [rA, rB] = await Promise.all([
      svc.prepareUploaded(MATCH_ID, VALID_KEY, {
        admit: async () => {
          await new Promise((r) => setTimeout(r, 10));
          return refusal;
        },
      }),
      svc.prepareUploaded(MATCH_ID, VALID_KEY, { admit: async () => null }),
    ]);
    expect(rA).toEqual({ status: 'refused', refusal });
    expect(rB).toEqual({ status: 'ready' });
    expect(runUploaded).toHaveBeenCalledTimes(1);

    // After 16 minutes (past UPLOAD_ELIGIBILITY_MS) on a fresh match, upload is no longer allowed.
    const oldId = MATCH_ID + 55;
    docsMap.set(`${oldId}.parse.json`, { state: 'failed', reason: 'no_replay_url', at: nowMs - 16 * 60_000 });
    expect(await svc.createUploadUrl(oldId, 2048)).toEqual({ status: 'upload_not_allowed' });
    expect(await svc.prepareUploaded(oldId, `uploads/${oldId}/${VALID_HEX}.dem`)).toEqual({ status: 'upload_not_allowed' });
  });

  it('falls back to spare worker in createRemotePipeline.runUploaded on busy/worker_failed/timeout and preserves upload object until fallback finishes', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const metrics: any[] = [];
    const remote = createRemotePipeline({
      url: 'https://primary-worker.internal',
      fallback: { url: 'https://spare-worker.internal' },
      getMatchDetail: async () => null,
      timeoutMs: 600_000,
      onMetrics: (m: any) => metrics.push(m),
      fetchImpl: (async (url: string, init: any) => {
        calls.push({ url, body: JSON.parse(init.body) });
        if (url.startsWith('https://primary-worker.internal')) {
          return new Response(JSON.stringify({ ok: false, reason: 'timeout' }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, bytes: 9999 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as any,
    });

    const out = await remote.runUploaded(MATCH_ID, VALID_KEY);
    expect(out).toEqual({ ok: true, bytes: 9999 });
    expect(calls).toEqual([
      { url: 'https://primary-worker.internal/run', body: { match_id: MATCH_ID, source: 'upload', upload_key: VALID_KEY, keep_upload_on_transient: true } },
      { url: 'https://spare-worker.internal/run', body: { match_id: MATCH_ID, source: 'upload', upload_key: VALID_KEY } },
    ]);
    expect(metrics[0]).toMatchObject({ ok: true, host: 'upload', worker: 'fallback', fallback_tried: true, first_reason: 'timeout' });

    // parseUploadedDem with keepUploadOnTransient=true retains the GCS object on timeout/abort so spare can parse & delete it.
    const makeBucket = (objects: Map<string, Buffer>) => {
      const deleted: string[] = [];
      return {
        deleted,
        file(key: string) {
          return {
            async downloadStream(destPath: string) {
              const buf = objects.get(key);
              if (!buf) throw Object.assign(new Error('not found'), { code: 404 });
              writeFileSync(destPath, buf);
              return { bytes: buf.length };
            },
            async delete() {
              deleted.push(key);
              objects.delete(key);
            },
          };
        },
      };
    };
    const objects = new Map<string, Buffer>([[VALID_KEY, makeFakeDemBuffer(2048)]]);
    const bucket = makeBucket(objects);
    const ac = new AbortController();
    const first = await parseUploadedDem({
      matchId: MATCH_ID,
      uploadKey: VALID_KEY,
      bucket,
      extractorBin: '/fake/dota-extract',
      store: { put: async () => {} },
      keepUploadOnTransient: true,
      signal: ac.signal,
      runExtractorImpl: async () => {
        ac.abort(new DOMException('Client disconnected', 'AbortError'));
        throw new DOMException('Client disconnected', 'AbortError');
      },
      buildImpl: async () => makeMinimalTrace(MATCH_ID),
      log: () => {},
    });
    expect(first).toEqual({ ok: false, reason: 'timeout' });
    expect(bucket.deleted).toEqual([]);
    expect(objects.has(VALID_KEY)).toBe(true);

    // Subsequent spare attempt (keepUploadOnTransient=false) succeeds and cleans up the GCS object.
    const saved: Array<number | string> = [];
    const second = await parseUploadedDem({
      matchId: MATCH_ID,
      uploadKey: VALID_KEY,
      bucket,
      extractorBin: '/fake/dota-extract',
      store: { put: async (id: number | string) => { saved.push(id); } },
      keepUploadOnTransient: false,
      runExtractorImpl: async () => ({ match_id: MATCH_ID }),
      buildImpl: async () => makeMinimalTrace(MATCH_ID),
      log: () => {},
    });
    expect(second.ok).toBe(true);
    expect(saved).toEqual([MATCH_ID]);
    expect(bucket.deleted).toEqual([VALID_KEY]);

    // Permanent failure (wrong_match) STILL deletes the GCS object immediately even with keepUploadOnTransient=true.
    const wrongObjects = new Map<string, Buffer>([[VALID_KEY, makeFakeDemBuffer(2048)]]);
    const wrongBucket = makeBucket(wrongObjects);
    const wrong = await parseUploadedDem({
      matchId: MATCH_ID,
      uploadKey: VALID_KEY,
      bucket: wrongBucket,
      extractorBin: '/fake/dota-extract',
      store: { put: async () => {} },
      keepUploadOnTransient: true,
      runExtractorImpl: async () => ({ match_id: MATCH_ID + 1 }),
      buildImpl: async () => makeMinimalTrace(MATCH_ID + 1),
      log: () => {},
    });
    expect(wrong).toEqual({ ok: false, reason: 'wrong_match' });
    expect(wrongBucket.deleted).toEqual([VALID_KEY]);

    // Non-transient wrong_match does NOT retry on spare worker.
    calls.length = 0;
    const remoteReject = createRemotePipeline({
      url: 'https://primary-worker.internal',
      fallback: { url: 'https://spare-worker.internal' },
      getMatchDetail: async () => null,
      fetchImpl: (async (url: string, init: any) => {
        calls.push({ url, body: JSON.parse(init.body) });
        return new Response(JSON.stringify({ ok: false, reason: 'wrong_match' }), { status: 200 });
      }) as any,
    });
    expect(await remoteReject.runUploaded(MATCH_ID, VALID_KEY)).toEqual({ ok: false, reason: 'wrong_match' });
    expect(calls.map((c) => c.url)).toEqual(['https://primary-worker.internal/run']);
  });

  it('enforces uploadSignGlobal, uploadSignDaily, and parseDaily caps on POST /api/agent/:matchId/upload-url', async () => {
    const docMap = new Map<string, any>([
      [`${MATCH_ID}.parse.json`, { state: 'failed', reason: 'replay_gone', verified_gone: true, at: Date.now() }],
    ]);
    const svc = createAgentService({
      traces: { get: async () => null },
      docs: { get: async (k: string) => docMap.get(k) ?? null, put: async (k: string, v: any) => { docMap.set(k, v); } },
      pipeline: { run: async () => ({ ok: false, reason: 'replay_gone' }), runUploaded: async () => ({ ok: true }) },
      demUpload: {
        bucket: 'dota2ai-agent-test',
        serviceAccountEmail: 'upload@dota2ai.iam.gserviceaccount.com',
        signBytes: () => Buffer.from('cafebabe', 'hex'),
        randomHex: () => VALID_HEX,
      },
    });
    const app = express();
    app.use(express.json());
    let parseDailyExhausted = false;
    app.use(createAgentRouter({
      service: svc,
      resolveClientIp: (req: any) => String(req.headers['x-test-ip'] ?? '10.0.0.1'),
      uploadSignGlobalMax: 2,
      uploadSignDailyMax: 5,
      parseDaily: {
        full: () => parseDailyExhausted,
        retryAfterSec: () => 120,
        tryConsume: () => ({ ok: !parseDailyExhausted, retryAfterSec: 120 }),
      },
    }));
    const srv = app.listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const sign = (ip: string) => fetch(`${base}/api/agent/${MATCH_ID}/upload-url`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-test-ip': ip },
        body: JSON.stringify({ bytes: 2048 }),
      });
      // When parseDaily is exhausted, signing immediately fails with 503.
      parseDailyExhausted = true;
      expect((await sign('10.0.0.10')).status).toBe(503);
      parseDailyExhausted = false;

      // Global cap of 2 allows 2 distinct IPs, then 3rd IP gets 503.
      expect((await sign('10.0.0.11')).status).toBe(200);
      expect((await sign('10.0.0.12')).status).toBe(200);
      const capped = await sign('10.0.0.13');
      expect(capped.status).toBe(503);
      expect(await capped.json()).toMatchObject({ code: 'busy' });
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
});
