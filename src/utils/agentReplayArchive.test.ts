import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createGcsBucket } from '../../lib/matchReview/replayIngest/gcs.js';
import {
  createDirReplayArchive,
  createGcsReplayArchive,
  createReplayArchiveFromEnv,
} from '../../lib/agent/replayArchive.js';
import {
  createRemotePipeline,
  createTracePipeline,
  parseLocalDemFile,
  sniffReplayMagic,
} from '../../lib/agent/tracePipeline.js';
import { createParseCoordinator } from '../../lib/agent/service/parseCoordinator.js';
import { createDshTracePipeline, defaultSteamReplayDirs, findLocalSteamReplay } from '../../packages/dsh/src/traceSource.js';
import { parsePrepareArgs, runPrepare } from '../../packages/cli/src/prepare.js';
import { parseReparseArgs, runReparseFromArchive } from '../../scripts/reparse-from-archive.mjs';

const root = mkdtempSync(join(tmpdir(), 'agent-archive-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const fixtureBuf = gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)));
const fixtureObj = JSON.parse(fixtureBuf.toString());
const ID = 9100904020;
const URL_OK = `http://replay413.dota2.com.cn/570/${ID}_1851930271.dem.bz2`;

function makeDemoBytes(magic = 'PBDEMS2\0', total = 4096) {
  const buf = Buffer.alloc(total, 0x41);
  Buffer.from(magic, 'binary').copy(buf, 0);
  return buf;
}

describe('GCS streaming extensions (exists / saveStream / downloadStream)', () => {
  it('exists() returns true on 200, false on 404, and throws on 500', async () => {
    const responses = [
      new Response(JSON.stringify({ generation: '1' }), { status: 200 }),
      new Response('Not found', { status: 404 }),
      new Response('Boom', { status: 500 }),
    ];
    let idx = 0;
    const bucket = createGcsBucket('test-archive-bucket', {
      tokenProvider: async () => 'tok',
      fetchImpl: (async () => responses[idx++] ?? new Response('Boom', { status: 500 })) as any,
    });
    expect(await bucket.file('replays/1.dem.bin').exists()).toBe(true);
    expect(await bucket.file('replays/2.dem.bin').exists()).toBe(false);
    // 403 triggers immediate failure with status code preserved
    const fastFail = createGcsBucket('test-archive-bucket', {
      tokenProvider: async () => 'tok',
      fetchImpl: (async () => new Response('Forbidden', { status: 403 })) as any,
    });
    await expect(fastFail.file('replays/3.dem.bin').exists()).rejects.toMatchObject({
      message: 'gcs_request_failed',
      code: 403,
    });
  });

  it('saveStream() performs multi-chunk GCS resumable upload with Content-Range headers', async () => {
    const dir = mkdtempSync(join(root, 'gcs-up-'));
    const src = join(dir, 'sample.dem.bin');
    // 600 KiB -> with 256 KiB chunks, uploads in 3 chunks (256 KiB + 256 KiB + 88 KiB)
    const payload = Buffer.alloc(600 * 1024);
    for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff;
    writeFileSync(src, payload);

    const received: Buffer[] = [];
    const seenHeaders: Array<{ method: string; url: string; range: string | null; uploadType?: string | null; ifGen?: string | null }> = [];
    const bucket = createGcsBucket('test-archive-bucket', {
      tokenProvider: async () => 'tok',
      fetchImpl: (async (url: string, init: any) => {
        const u = new URL(url);
        const h = new Headers(init?.headers);
        seenHeaders.push({
          method: init?.method,
          url,
          range: h.get('Content-Range'),
          uploadType: u.searchParams.get('uploadType'),
          ifGen: u.searchParams.get('ifGenerationMatch'),
        });
        if (init?.method === 'POST') {
          expect(h.get('X-Upload-Content-Type')).toBe('application/octet-stream');
          expect(h.get('X-Upload-Content-Length')).toBe(String(payload.length));
          return new Response('', {
            status: 200,
            headers: { Location: 'https://storage.googleapis.com/upload/session/abc123' },
          });
        }
        if (init?.method === 'PUT') {
          const chunk = Buffer.from(init.body);
          received.push(chunk);
          const isFinal = received.reduce((s, b) => s + b.length, 0) === payload.length;
          return new Response(isFinal ? JSON.stringify({ name: 'replays/9100904020.dem.bin' }) : '', {
            status: isFinal ? 200 : 308,
          });
        }
        return new Response('unexpected', { status: 400 });
      }) as any,
    });

    const out = await bucket.file(`replays/${ID}.dem.bin`).saveStream(src, {
      contentType: 'application/octet-stream',
      metadata: { match_id: String(ID) },
      preconditionOpts: { ifGenerationMatch: '0' },
      chunkBytes: 256 * 1024,
    });

    expect(out).toEqual({ ok: true, bytes: payload.length });
    expect(seenHeaders[0]).toMatchObject({ method: 'POST', uploadType: 'resumable', ifGen: '0' });
    expect(seenHeaders.slice(1).map((x) => x.range)).toEqual([
      `bytes 0-${256 * 1024 - 1}/${payload.length}`,
      `bytes ${256 * 1024}-${512 * 1024 - 1}/${payload.length}`,
      `bytes ${512 * 1024}-${payload.length - 1}/${payload.length}`,
    ]);
    expect(Buffer.concat(received).equals(payload)).toBe(true);
  });

  it('saveStream() treats 412 on ifGenerationMatch=0 cleanly as alreadyExists: true', async () => {
    const dir = mkdtempSync(join(root, 'gcs-412-'));
    const src = join(dir, 'sample.dem.bin');
    writeFileSync(src, makeDemoBytes());

    const bucket = createGcsBucket('test-archive-bucket', {
      tokenProvider: async () => 'tok',
      fetchImpl: (async () => new Response('Precondition Failed', { status: 412 })) as any,
    });

    const out = await bucket.file(`replays/${ID}.dem.bin`).saveStream(src, {
      preconditionOpts: { ifGenerationMatch: '0' },
    });
    expect(out).toEqual({ ok: true, alreadyExists: true });
  });

  it('downloadStream() streams to disk and enforces maxBytes by aborting and deleting partial file', async () => {
    const dir = mkdtempSync(join(root, 'gcs-dl-'));
    const okDest = join(dir, 'ok.dem.bin');
    const payload = makeDemoBytes('PBDEMS2\0', 8192);

    const okBucket = createGcsBucket('test-archive-bucket', {
      tokenProvider: async () => 'tok',
      fetchImpl: (async () => new Response(payload, { status: 200, headers: { 'Content-Length': String(payload.length) } })) as any,
    });
    const res = await okBucket.file('replays/ok.dem.bin').downloadStream(okDest, { maxBytes: 16384 });
    expect(res).toEqual({ bytes: 8192 });
    expect(readFileSync(okDest).equals(payload)).toBe(true);

    // Oversized by Content-Length header
    const tooBigHdrDest = join(dir, 'too-big-hdr.dem.bin');
    await expect(
      okBucket.file('replays/ok.dem.bin').downloadStream(tooBigHdrDest, { maxBytes: 4096 }),
    ).rejects.toThrow('too_large');
    expect(existsSync(tooBigHdrDest)).toBe(false);

    // Oversized mid-stream (no Content-Length header)
    const streamBucket = createGcsBucket('test-archive-bucket', {
      tokenProvider: async () => 'tok',
      fetchImpl: (async () => new Response(new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(new Uint8Array(3000));
          ctrl.enqueue(new Uint8Array(3000));
          ctrl.close();
        },
      }), { status: 200 })) as any,
    });
    const tooBigStreamDest = join(dir, 'too-big-stream.dem.bin');
    await expect(
      streamBucket.file('replays/stream.dem.bin').downloadStream(tooBigStreamDest, { maxBytes: 4096 }),
    ).rejects.toThrow('too_large');
    expect(existsSync(tooBigStreamDest)).toBe(false);
  });
});

describe('replayArchive (GCS + local LRU dir + env factory + lifecycle policy)', () => {
  it('createGcsReplayArchive enforces daily file/byte caps, does not charge existing objects, and fails non-fatally', async () => {
    const dir = mkdtempSync(join(root, 'gcs-arch-'));
    const fileA = join(dir, 'a.dem.bin');
    const fileB = join(dir, 'b.dem.bin');
    const fileC = join(dir, 'c.dem.bin');
    writeFileSync(fileA, makeDemoBytes('PBDEMS2\0', 4000));
    writeFileSync(fileB, makeDemoBytes('PBDEMS2\0', 4000));
    writeFileSync(fileC, makeDemoBytes('PBDEMS2\0', 4000));

    const objects = new Map<string, Buffer>();
    const capStore = new Map<string, { raw: string; gen: number }>();
    const fakeBucket = {
      list: async (prefix: string) => [...objects.keys()].filter((k) => k.startsWith(prefix)),
      file(key: string) {
        return {
          exists: async () => objects.has(key),
          saveStream: async (p: string, opts: any = {}) => {
            if (opts?.preconditionOpts?.ifGenerationMatch === '0' && objects.has(key)) {
              return { ok: true, alreadyExists: true };
            }
            const buf = readFileSync(p);
            objects.set(key, buf);
            return { ok: true, alreadyExists: false, bytes: buf.length };
          },
          downloadStream: async (dest: string) => {
            const buf = objects.get(key);
            if (!buf) throw Object.assign(new Error('gcs_404'), { code: 404 });
            writeFileSync(dest, buf);
            return { bytes: buf.length };
          },
        };
      },
    };
    const capBlobs = {
      getWithGen: async (key: string) => capStore.get(key) ? { raw: capStore.get(key)!.raw, gen: String(capStore.get(key)!.gen) } : null,
      putIfGen: async (key: string, body: string, gen: string | null) => {
        const cur = capStore.get(key);
        if (gen === null) {
          if (cur) return false;
          capStore.set(key, { raw: body, gen: 1 });
          return true;
        }
        if (!cur || String(cur.gen) !== String(gen)) return false;
        capStore.set(key, { raw: body, gen: cur.gen + 1 });
        return true;
      },
    };

    const logs: string[] = [];
    const archive = createGcsReplayArchive({
      bucket: fakeBucket,
      prefix: 'replays/',
      dailyMaxFiles: 2,
      dailyMaxBytes: 6000,
      capBlobs,
      now: () => Date.UTC(2026, 11, 1, 12, 0, 0),
      log: (m) => logs.push(m),
    });

    // First store succeeds (4000 bytes <= 6000)
    expect(await archive.storeFile(101, fileA)).toMatchObject({ archived: true, alreadyExists: false, bytes: 4000 });
    expect(await archive.has(101)).toBe(true);
    expect(objects.has('replays/101.dem.bin')).toBe(true);

    // Storing same match again hits exists() fast-path and does NOT burn daily cap
    expect(await archive.storeFile(101, fileA)).toMatchObject({ archived: true, alreadyExists: true });

    // Second store exceeds daily byte cap (4000 + 4000 > 6000), returns non-fatally
    expect(await archive.storeFile(102, fileB)).toMatchObject({ archived: false, reason: 'daily_bytes_cap' });
    expect(await archive.has(102)).toBe(false);

    // Listing works
    expect(await archive.list()).toEqual(['101']);

    // Fetch streams out correctly
    const fetched = join(dir, 'fetched.dem.bin');
    expect(await archive.fetchToFile(101, fetched)).toMatchObject({ ok: true, bytes: 4000 });
    expect(readFileSync(fetched).equals(readFileSync(fileA))).toBe(true);

    // Underlying GCS error on storeFile is caught and returned non-fatally
    const brokenArchive = createGcsReplayArchive({
      bucket: {
        file: () => ({
          exists: async () => false,
          saveStream: async () => { throw new Error('network_down'); },
        }),
      },
      log: (m) => logs.push(m),
    });
    expect(await brokenArchive.storeFile(999, fileC)).toMatchObject({ archived: false });
    expect(logs.some((l) => l.includes('store failed'))).toBe(true);
  });

  it('createDirReplayArchive writes atomically and evicts oldest files by mtimeMs when exceeding maxBytesTotal', async () => {
    const archDir = mkdtempSync(join(root, 'dir-arch-'));
    const srcDir = mkdtempSync(join(root, 'dir-src-'));
    const f1 = join(srcDir, '1.dem.bin');
    const f2 = join(srcDir, '2.dem.bin');
    const f3 = join(srcDir, '3.dem.bin');
    writeFileSync(f1, makeDemoBytes('PBDEMS2\0', 3000));
    writeFileSync(f2, makeDemoBytes('PBDEMS2\0', 3000));
    writeFileSync(f3, makeDemoBytes('PBDEMS2\0', 3000));

    const archive = createDirReplayArchive({ dir: archDir, maxBytesTotal: 6500 });
    await archive.storeFile(1001, f1);
    await archive.storeFile(1002, f2);
    // Make 1001 explicitly older than 1002
    const tOld = new Date(Date.now() - 60_000);
    const tMid = new Date(Date.now() - 30_000);
    utimesSync(join(archDir, '1001.dem.bin'), tOld, tOld);
    utimesSync(join(archDir, '1002.dem.bin'), tMid, tMid);

    // Storing 1003 pushes total to 9000 > 6500 -> should evict 1001, keep 1002 and 1003
    const res = await archive.storeFile(1003, f3);
    expect(res).toMatchObject({ archived: true, bytes: 3000 });
    expect(await archive.has(1001)).toBe(false);
    expect(await archive.has(1002)).toBe(true);
    expect(await archive.has(1003)).toBe(true);
    expect(await archive.list()).toEqual(['1002', '1003']);
  });

  it('createReplayArchiveFromEnv respects REPLAY_ARCHIVE_DISABLED=1, GCS bucket, and AGENT_REPLAY_DIR', () => {
    expect(createReplayArchiveFromEnv({ REPLAY_ARCHIVE_DISABLED: '1', AGENT_BUCKET: 'my-bucket' })).toBeNull();
    expect(createReplayArchiveFromEnv({})).toBeNull();
    const dirArch = createReplayArchiveFromEnv({ AGENT_REPLAY_DIR: join(root, 'env-dir'), REPLAY_ARCHIVE_MAX_GB: '1' });
    expect(dirArch?.kind).toBe('dir');
    const gcsArch = createReplayArchiveFromEnv(
      { AGENT_BUCKET: 'dota2ai-prod', REPLAY_ARCHIVE_PREFIX: 'replays/' },
      { createBucketImpl: () => ({ file: () => ({ exists: async () => false }) }) },
    );
    expect(gcsArch?.kind).toBe('gcs');
  });

  it('infra/replay-archive-lifecycle.json keeps existing artifacts/ & agent/corpus/ 90d deletes alongside replays/ COLDLINE (14d) and uploads/ delete (1d), and never touches agent/', () => {
    const policy = JSON.parse(readFileSync(new URL('../../infra/replay-archive-lifecycle.json', import.meta.url), 'utf8'));
    const rules = policy?.lifecycle?.rule ?? [];
    expect(rules.length).toBe(4);
    const artifactsRule = rules.find((r: any) => r.condition?.matchesPrefix?.includes('artifacts/'));
    expect(artifactsRule).toEqual({
      action: { type: 'Delete' },
      condition: { age: 90, matchesPrefix: ['artifacts/'] },
    });
    const corpusRule = rules.find((r: any) => r.condition?.matchesPrefix?.includes('agent/corpus/'));
    expect(corpusRule).toEqual({
      action: { type: 'Delete' },
      condition: { age: 90, matchesPrefix: ['agent/corpus/'] },
    });
    const replayRule = rules.find((r: any) => r.condition?.matchesPrefix?.includes('replays/'));
    expect(replayRule).toEqual({
      action: { type: 'SetStorageClass', storageClass: 'COLDLINE' },
      condition: { age: 14, matchesPrefix: ['replays/'] },
    });
    const uploadRule = rules.find((r: any) => r.condition?.matchesPrefix?.includes('uploads/'));
    expect(uploadRule).toEqual({
      action: { type: 'Delete' },
      condition: { age: 1, matchesPrefix: ['uploads/'] },
    });
    for (const r of rules) {
      expect(r.condition?.matchesPrefix ?? []).not.toContain('agent/');
      if (r.condition?.matchesPrefix?.includes('replays/')) {
        expect(r.action?.type).not.toBe('Delete');
      }
    }
  });
});

describe('Archive-first reparse & post-verify archival in pipeline + parseCoordinator', () => {
  it('archive-first skips Valve CDN & 14-day TTL for expired archived match', async () => {
    const archDir = mkdtempSync(join(root, 'pipe-arch-'));
    const work = mkdtempSync(join(root, 'pipe-work-'));
    const seedPath = join(root, 'seed-expired.dem.bin');
    writeFileSync(seedPath, makeDemoBytes('PBDEMS2\0', 5120));
    const archive = createDirReplayArchive({ dir: archDir, maxBytesTotal: 10 * 1024 * 1024 });
    await archive.storeFile(ID, seedPath);

    const fetchReplayImpl = vi.fn(async () => { throw new Error('must_not_call_cdn'); });
    const getMatchDetail = vi.fn(async () => { throw new Error('must_not_call_opendota'); });
    const put = vi.fn(async () => {});
    const stages: string[] = [];

    const pipeline = createTracePipeline({
      getMatchDetail,
      extractorBin: '/bin/extract',
      store: { put },
      archive,
      workRoot: work,
      fetchReplayImpl,
      runExtractorImpl: async (_bin: string, args: string[]) => {
        expect(readFileSync(args[0]).length).toBe(5120);
        return { ok: true, match_id: ID, trace_version: 4, clock: { zero: 'horn' } };
      },
      buildImpl: async (_dir: string, meta: any) => ({ ...fixtureObj, source: { extractor: meta.extractor } }),
    } as any);

    const out = await pipeline.run(ID, { onStage: (s: string) => stages.push(s) });
    expect(out).toMatchObject({ ok: true, source: 'archive' });
    expect(fetchReplayImpl).not.toHaveBeenCalled();
    expect(getMatchDetail).not.toHaveBeenCalled();
    expect(put).toHaveBeenCalledTimes(1);
    expect(stages).toEqual(['locating', 'downloading', 'extracting', 'building', 'storing']);
    expect(readdirSync(work)).toEqual([]);
  });

  it('post-verify archives CDN replay only after match_id verification & trace store, and archival error is non-fatal', async () => {
    const work = mkdtempSync(join(root, 'pipe-post-'));
    const demoBytes = makeDemoBytes('BZh9', 4096);
    const storeFile = vi.fn(async () => { throw new Error('archive_disk_full'); });
    const put = vi.fn(async () => {});

    const pipeline = createTracePipeline({
      getMatchDetail: async () => ({ match_id: ID, replay_url: URL_OK }),
      extractorBin: '/bin/extract',
      store: { put },
      archive: { has: async () => false, fetchToFile: async () => ({ ok: false }), storeFile },
      workRoot: work,
      fetchReplayImpl: async () => ({ ok: true, status: 200, body: new Response(demoBytes).body }),
      runExtractorImpl: async () => ({ ok: true, match_id: ID, trace_version: 4, clock: { zero: 'horn' } }),
      buildImpl: async () => ({ ...fixtureObj }),
    } as any);

    const out = await pipeline.run(ID);
    expect(out).toMatchObject({ ok: true, source: 'cdn' });
    expect(put).toHaveBeenCalledTimes(1);
    expect(storeFile).toHaveBeenCalledTimes(1);
    expect(readdirSync(work)).toEqual([]);

    // On wrong_match, archive.storeFile MUST NOT be called!
    const storeFileWrong = vi.fn(async () => ({ archived: true }));
    const wrongPipe = createTracePipeline({
      getMatchDetail: async () => ({ match_id: ID, replay_url: URL_OK }),
      extractorBin: '/bin/extract',
      store: { put: vi.fn() },
      archive: { has: async () => false, fetchToFile: async () => ({ ok: false }), storeFile: storeFileWrong },
      workRoot: work,
      fetchReplayImpl: async () => ({ ok: true, status: 200, body: new Response(demoBytes).body }),
      runExtractorImpl: async () => ({ ok: true, match_id: 999999 }),
      buildImpl: async () => ({ ...fixtureObj }),
    } as any);
    expect(await wrongPipe.run(ID)).toEqual({ ok: false, reason: 'wrong_match' });
    expect(storeFileWrong).not.toHaveBeenCalled();
  });

  it('createRemotePipeline sends source="archive" when archive has match, skipping getMatchDetail', async () => {
    const getMatchDetail = vi.fn(async () => { throw new Error('should_not_fetch_match'); });
    let postedBody: any = null;
    const remote = createRemotePipeline({
      url: 'https://worker.example',
      getMatchDetail,
      archive: { has: async (id: any) => Number(id) === ID },
      fetchImpl: (async (_u: string, init: any) => {
        postedBody = JSON.parse(init.body);
        return new Response(JSON.stringify({ ok: true, bytes: 1234, source: 'archive' }), { status: 200 });
      }) as any,
    } as any);

    expect(await remote.run(ID)).toEqual({ ok: true, bytes: 1234 });
    expect(postedBody).toEqual({ match_id: ID, source: 'archive' });
    expect(getMatchDetail).not.toHaveBeenCalled();
  });

  it('parseCoordinator checks archive.has(matchId) before declaring expired replay replay_gone', async () => {
    const oldStartTime = Math.floor(Date.now() / 1000) - 30 * 86400; // 30 days ago (>14d Valve TTL)
    const oldTrace = { ...fixtureObj, source: { extractor: { trace_version: 1 } } };
    const baseDeps = {
      traces: { get: async () => oldTrace, evict: () => {} },
      pipeline: { run: async () => ({ ok: true }) },
      reparseOldTraces: true,
      docs: null,
      dispatch: null,
      hasMatchDetail: true,
      now: () => Date.now(),
      log: () => {},
      runner: 'test-runner',
      read: async () => null,
      write: async () => {},
      matchOf: async () => ({ match_id: ID, start_time: oldStartTime }),
      raceSignal: (p: Promise<any>) => p,
      sleepSignal: async () => {},
    };
    const coordWithArchive = createParseCoordinator({
      ...baseDeps,
      archive: { has: async (id: any) => Number(id) === ID },
    } as any);
    expect(await coordWithArchive.shouldReparseTrace(String(ID), oldTrace)).toBe(true);

    const coordWithoutArchive = createParseCoordinator({
      ...baseDeps,
      archive: { has: async () => false },
    } as any);
    expect(await coordWithoutArchive.shouldReparseTrace(String(ID), oldTrace)).toBe(false);
  });
});

describe('Local .dem import (parseLocalDemFile + DSH Steam finder + CLI prepare + reparse-from-archive)', () => {
  it('sniffReplayMagic recognizes PBDEMS2, bzip2, zstd and rejects arbitrary bytes', () => {
    expect(sniffReplayMagic(Buffer.from('PBDEMS2\0extra'))).toBe('dem');
    expect(sniffReplayMagic(Buffer.from('BZh91AY&SY'))).toBe('bz2');
    expect(sniffReplayMagic(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x01]))).toBe('zstd');
    expect(sniffReplayMagic(Buffer.from('<html>not a demo</html>'))).toBeNull();
  });

  it('parseLocalDemFile validates magic/size/match_id, stores trace, and archives', async () => {
    const dir = mkdtempSync(join(root, 'local-dem-'));
    const work = mkdtempSync(join(root, 'local-work-'));
    const badMagic = join(dir, 'bad.dem');
    writeFileSync(badMagic, Buffer.alloc(2048, 0x20));
    const tooSmall = join(dir, 'tiny.dem');
    writeFileSync(tooSmall, Buffer.from('PBDEMS2\0tiny'));
    const goodDem = join(dir, `${ID}.dem`);
    writeFileSync(goodDem, makeDemoBytes('PBDEMS2\0', 4096));

    const put = vi.fn(async () => {});
    const storeFile = vi.fn(async () => ({ archived: true }));

    expect(await parseLocalDemFile({ matchId: ID, demPath: join(dir, 'missing.dem'), extractorBin: '/bin/x', store: { put }, workRoot: work } as any))
      .toEqual({ ok: false, reason: 'file_not_found' });
    expect(await parseLocalDemFile({ matchId: ID, demPath: tooSmall, extractorBin: '/bin/x', store: { put }, workRoot: work } as any))
      .toEqual({ ok: false, reason: 'invalid_replay' });
    expect(await parseLocalDemFile({ matchId: ID, demPath: badMagic, extractorBin: '/bin/x', store: { put }, workRoot: work } as any))
      .toEqual({ ok: false, reason: 'invalid_replay' });

    // Wrong match_id in extractor summary -> wrong_match and nothing stored
    expect(await parseLocalDemFile({
      matchId: ID,
      demPath: goodDem,
      extractorBin: '/bin/x',
      store: { put },
      archive: { storeFile },
      workRoot: work,
      runExtractorImpl: async () => ({ ok: true, match_id: 12345 }),
      buildImpl: async () => ({ ...fixtureObj }),
    } as any)).toEqual({ ok: false, reason: 'wrong_match' });
    expect(put).not.toHaveBeenCalled();
    expect(storeFile).not.toHaveBeenCalled();

    // Valid local .dem -> builds, stores, archives
    const ok = await parseLocalDemFile({
      matchId: ID,
      demPath: goodDem,
      extractorBin: '/bin/x',
      store: { put },
      archive: { storeFile },
      workRoot: work,
      runExtractorImpl: async () => ({ ok: true, match_id: ID, trace_version: 4, clock: { zero: 'horn' } }),
      buildImpl: async () => ({ ...fixtureObj }),
    } as any);
    expect(ok).toMatchObject({ ok: true, format: 'dem', source: 'local_dem' });
    expect(put).toHaveBeenCalledTimes(1);
    expect(storeFile).toHaveBeenCalledTimes(1);
    expect(readdirSync(work)).toEqual([]);
  });

  it('findLocalSteamReplay locates raw/bz2/salted demos across custom & OS paths and DSH pipeline clears stale replay_gone', async () => {
    expect(defaultSteamReplayDirs({ platform: 'darwin', homeDir: '/Users/p' })[0]).toContain('Application Support/Steam');
    expect(defaultSteamReplayDirs({ platform: 'win32', homeDir: 'C:\\Users\\p', env: {} })[0]).toContain('dota 2 beta');
    expect(defaultSteamReplayDirs({ platform: 'linux', homeDir: '/home/p' }).length).toBeGreaterThanOrEqual(2);

    const steamDir = mkdtempSync(join(root, 'steam-replays-'));
    const saltedBz2 = join(steamDir, `${ID}_99999.dem.bz2`);
    writeFileSync(saltedBz2, makeDemoBytes('BZh9', 4096));
    expect(await findLocalSteamReplay(ID, { replaysDir: steamDir })).toBe(saltedBz2);

    // Exact raw .dem preferred over salted .dem.bz2
    const exactDem = join(steamDir, `${ID}.dem`);
    writeFileSync(exactDem, makeDemoBytes('PBDEMS2\0', 4096));
    expect(await findLocalSteamReplay(ID, { replaysDir: steamDir })).toBe(exactDem);

    // DSH pipeline falls back to local Steam replay when remote returns replay_gone and clears stale marker
    const delDoc = vi.fn(async (_k?: string) => {});
    const putTrace = vi.fn(async (_id?: any, _buf?: any) => {});
    const dshPipe = createDshTracePipeline({
      apiBase: 'https://dota2.ai',
      traceStore: { get: async () => null, put: putTrace },
      reviewDocs: {
        get: async (k: string) => (k === `${ID}.parse.json` ? { state: 'failed', reason: 'replay_gone' } : null),
        delete: delDoc,
      },
      extractorBin: '/bin/extract',
      replaysDir: steamDir,
      workRoot: mkdtempSync(join(root, 'dsh-work-')),
      parseLocalDemImpl: async ({ matchId, demPath }: any) => {
        expect(matchId).toBe(String(ID));
        expect(demPath).toBe(exactDem);
        await putTrace(ID, Buffer.from('gz'));
        return { ok: true, bytes: 2, ms: 10, source: 'local_dem' };
      },
      fetchImpl: (async () => new Response(JSON.stringify({ status: 'failed', reason: 'replay_gone' }), { status: 200 })) as any,
    } as any);

    const out = await dshPipe.run(String(ID));
    expect(out).toMatchObject({ ok: true, source: 'local_dem' });
    expect(delDoc).toHaveBeenCalledWith(`${ID}.parse.json`);
  });

  it('CLI prepare command parses args and runs parseLocalDemFile with JSON/human output', async () => {
    expect(parsePrepareArgs(['9091400302', '--dem', '/tmp/a.dem', '--out', '/tmp/traces', '--extract', '/bin/ex', '--json'])).toEqual({
      matchId: '9091400302',
      demPath: '/tmp/a.dem',
      outDir: '/tmp/traces',
      extractorBin: '/bin/ex',
      lang: 'en',
      json: true,
    });
    expect(() => parsePrepareArgs(['9091400302'])).toThrow(/--dem/);
    expect(() => parsePrepareArgs(['bad', '--dem', '/tmp/a.dem'])).toThrow(/match/i);

    const outDir = mkdtempSync(join(root, 'cli-prep-'));
    const chunks: string[] = [];
    const errs: string[] = [];
    const code = await runPrepare(['prepare', String(ID), '--dem', '/tmp/a.dem', '--out', outDir, '--extract', '/bin/ex', '--json'], {
      stdout: { write: (s: string) => { chunks.push(s); return true; } } as any,
      stderr: { write: (s: string) => { errs.push(s); return true; } } as any,
      parseLocalDemFileImpl: async () => ({ ok: true, bytes: 4321, ms: 55, format: 'dem', source: 'local_dem' }),
      createTraceStoreImpl: () => ({ put: async () => {} }),
    });
    expect(code).toBe(0);
    expect(errs).toEqual([]);
    expect(JSON.parse(chunks.join(''))).toMatchObject({
      ok: true,
      match_id: ID,
      bytes: 4321,
      trace_path: join(outDir, `${ID}.trace.json.gz`),
    });

    // wrong_match returns exit 2
    const errChunks: string[] = [];
    const badCode = await runPrepare(['prepare', String(ID), '--dem', '/tmp/a.dem', '--out', outDir, '--extract', '/bin/ex', '--json'], {
      stdout: { write: (s: string) => { errChunks.push(s); return true; } } as any,
      stderr: { write: () => true } as any,
      parseLocalDemFileImpl: async () => ({ ok: false, reason: 'wrong_match' }),
      createTraceStoreImpl: () => ({ put: async () => {} }),
    });
    expect(badCode).toBe(2);
    expect(JSON.parse(errChunks.join(''))).toMatchObject({ ok: false, reason: 'wrong_match' });
  });

  it('scripts/reparse-from-archive.mjs parses args and runs dry-run + local + worker batch reparses', async () => {
    expect(parseReparseArgs(['--bucket', 'bkt', '--prefix', 'replays/', '--limit', '5', '--dry-run', '--json'])).toMatchObject({
      bucket: 'bkt',
      prefix: 'replays/',
      limit: 5,
      dryRun: true,
      json: true,
    });

    const dry = await runReparseFromArchive(
      { matches: [], dryRun: true, onlyOutdated: false, limit: null } as any,
      { archive: { list: async () => ['9100904020', '9100904021'] } },
    );
    expect(dry).toMatchObject({ dry_run: true, count: 2, matches: ['9100904020', '9100904021'] });

    const seen: number[] = [];
    const workerOut = await runReparseFromArchive(
      { matches: [], worker: 'https://worker.example', dryRun: false, onlyOutdated: false, limit: null } as any,
      {
        archive: { list: async () => ['9100904020', '9100904021'] },
        auth: async () => 'Bearer tok',
        fetchImpl: (async (_url: string, init: any) => {
          const body = JSON.parse(init.body);
          seen.push(body.match_id);
          expect(body.source).toBe('archive');
          return new Response(JSON.stringify({ ok: true, bytes: 100 }), { status: 200 });
        }) as any,
      },
    );
    expect(workerOut).toMatchObject({ dry_run: false, total: 2, succeeded: 2, failed: 0 });
    expect(seen).toEqual([9100904020, 9100904021]);
  });

  it('remote trace pipeline fails over to fallback worker on source=archive before CDN fallback, and preserves retryable error on expired CDN', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    const fetchMock = async (url: string, init: any) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      calls.push({ url, body });
      if (url.startsWith('https://primary.worker')) {
        return new Response(JSON.stringify({ ok: false, reason: 'busy' }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, bytes: 9999 }), { status: 200 });
    };
    const pipe = createRemotePipeline({
      url: 'https://primary.worker',
      fallback: { url: 'https://spare.worker', auth: async () => 'Bearer tok' },
      archive: { has: async () => true },
      getMatchDetail: async () => ({ match_id: ID, start_time: 1000 }), // expired, no replay URL
      fetchImpl: fetchMock as any,
      auth: async () => 'Bearer tok',
      timeoutMs: 840_000,
      log: () => {},
    } as any);

    const okRes = await pipe.run(ID, { onStage: () => {} });
    expect(okRes).toMatchObject({ ok: true, bytes: 9999 });
    expect(calls).toEqual([
      { url: 'https://primary.worker/run', body: { match_id: ID, source: 'archive' } },
      { url: 'https://spare.worker/run', body: { match_id: ID, source: 'archive' } },
    ]);

    // When both archive workers return busy on an expired match, do not misclassify as replay_gone
    const bothBusyPipe = createRemotePipeline({
      url: 'https://primary.worker',
      fallback: { url: 'https://spare.worker', auth: async () => 'Bearer tok' },
      archive: { has: async () => true },
      getMatchDetail: async () => ({ match_id: ID, start_time: 1000 }),
      fetchImpl: (async () => new Response(JSON.stringify({ ok: false, reason: 'busy' }), { status: 200 })) as any,
      auth: async () => 'Bearer tok',
      timeoutMs: 840_000,
      log: () => {},
    } as any);
    const busyRes = await bothBusyPipe.run(ID, { onStage: () => {} });
    expect(busyRes).toMatchObject({ ok: false, reason: 'busy' });
  });

  it('shares ONE timeoutMs deadline across archive attempts and subsequent CDN fallback attempts (must not run 1000s on 840s budget)', async () => {
    // Case 1: Two 400s archive failures consume 800s of an 840s deadline -> only 40s left, must NOT run two 100s CDN attempts (1000s).
    {
      let t = 0;
      const calls: Array<{ url: string; body: any }> = [];
      const stageLines: string[] = [];
      const getMatchDetail = vi.fn(async () => ({ match_id: ID, replay_url: URL_OK, start_time: Math.floor(Date.now() / 1000) }));
      const pipe = createRemotePipeline({
        url: 'https://primary.worker',
        fallback: { url: 'https://spare.worker', auth: async () => 'Bearer tok' },
        archive: { has: async () => true },
        getMatchDetail,
        auth: async () => 'Bearer tok',
        timeoutMs: 840_000,
        now: () => t,
        stageLog: (line: string) => stageLines.push(line),
        fetchImpl: (async (url: string, init: any) => {
          const body = JSON.parse(String(init?.body ?? '{}'));
          calls.push({ url, body });
          if (body.source === 'archive') {
            t += 400_000;
            return new Response(JSON.stringify({ ok: false, reason: 'worker_failed' }), { status: 200 });
          }
          t += 100_000;
          return new Response(JSON.stringify({ ok: false, reason: 'download_failed' }), { status: 200 });
        }) as any,
      } as any);

      const res = await pipe.run(ID);
      expect(res).toEqual({ ok: false, reason: 'worker_failed' });
      expect(t).toBe(800_000);
      expect(t).toBeLessThanOrEqual(840_000);
      expect(calls).toHaveLength(2);
      expect(calls.every((c) => c.body.source === 'archive')).toBe(true);
      expect(getMatchDetail).not.toHaveBeenCalled();
      expect(JSON.parse(stageLines[0])).toMatchObject({
        host: 'archive',
        total_ms: 800_000,
        detail: 'fallback_skipped_low_budget',
      });
    }

    // Case 2: Two 300s archive failures (600s) leave 240s >= 180s -> CDN primary runs (100s -> 700s), leaving 140s < 180s -> CDN spare is skipped.
    {
      let t = 0;
      const calls: Array<{ url: string; body: any }> = [];
      const pipe = createRemotePipeline({
        url: 'https://primary.worker',
        fallback: { url: 'https://spare.worker', auth: async () => 'Bearer tok' },
        archive: { has: async () => true },
        getMatchDetail: async () => ({ match_id: ID, replay_url: URL_OK, start_time: Math.floor(Date.now() / 1000) }),
        auth: async () => 'Bearer tok',
        timeoutMs: 840_000,
        now: () => t,
        fetchImpl: (async (url: string, init: any) => {
          const body = JSON.parse(String(init?.body ?? '{}'));
          calls.push({ url, body });
          if (body.source === 'archive') {
            t += 300_000;
            return new Response(JSON.stringify({ ok: false, reason: 'worker_failed' }), { status: 200 });
          }
          t += 100_000;
          return new Response(JSON.stringify({ ok: false, reason: 'download_failed' }), { status: 200 });
        }) as any,
      } as any);

      const res = await pipe.run(ID);
      expect(res).toEqual({ ok: false, reason: 'download_failed' });
      expect(t).toBe(700_000);
      expect(t).toBeLessThanOrEqual(840_000);
      expect(calls).toHaveLength(3);
      expect(calls.filter((c) => c.body.source === 'archive')).toHaveLength(2);
      expect(calls.filter((c) => c.body.replay_url === URL_OK)).toHaveLength(1);
    }

    // Case 3: Remaining budget <= 0 after archive stops immediately with deadline_exceeded.
    {
      let t = 0;
      const stageLines: string[] = [];
      const calls: any[] = [];
      const pipe = createRemotePipeline({
        url: 'https://primary.worker',
        fallback: { url: 'https://spare.worker', auth: async () => 'Bearer tok' },
        archive: { has: async () => true },
        getMatchDetail: async () => ({ match_id: ID, replay_url: URL_OK }),
        auth: async () => 'Bearer tok',
        timeoutMs: 840_000,
        now: () => t,
        stageLog: (line: string) => stageLines.push(line),
        fetchImpl: (async (_url: string, init: any) => {
          calls.push(JSON.parse(String(init?.body ?? '{}')));
          t += 420_000;
          return new Response(JSON.stringify({ ok: false, reason: 'timeout' }), { status: 200 });
        }) as any,
      } as any);

      const res = await pipe.run(ID);
      expect(res).toEqual({ ok: false, reason: 'timeout' });
      expect(t).toBe(840_000);
      expect(calls).toHaveLength(2);
      expect(JSON.parse(stageLines[0])).toMatchObject({ host: 'archive', detail: 'deadline_exceeded' });
    }
  });
});
