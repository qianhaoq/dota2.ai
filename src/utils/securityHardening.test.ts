import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { asyncHandler, internalErrorHandler } from '../../lib/asyncHandler.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { createTraceStore, MAX_TRACE_JSON_BYTES } from '../../lib/agent/stores.js';
import { createSiteFeedbackRouter } from '../../lib/siteFeedback.js';
import { createGcsBucket } from '../../lib/matchReview/replayIngest/gcs.js';
import { createTraceWorkerServer } from '../../scripts/trace-worker.mjs';
import { securityHeaders } from '../../lib/securityHeaders.js';
import { createDshTracePipeline, MAX_TRACE_GZIP_BYTES, normalizeTraceGzip } from '../../packages/dsh/src/traceSource.js';

const express = createRequire(import.meta.url)('express');

async function withServer(setup: (app: any) => void, run: (base: string) => Promise<void>) {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(express.json());
  setup(app);
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    await run(base);
  } finally {
    await new Promise((r) => srv.close(r));
  }
}

describe('Express 4 async error handling and global error handler', () => {
  it('forwards rejected promises from async routes to internalErrorHandler without leaking error details', async () => {
    const logs: string[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => { unhandled.push(err); };
    process.on('unhandledRejection', onUnhandled);
    try {
      await withServer(
        (app) => {
          app.use(createAgentRouter({
            service: {
              availability: async () => { throw new Error('secret-db-connection-string'); },
              prepare: async () => ({ status: 'ready' }),
              status: async () => ({ status: 'none' }),
              start: async () => ({ status: 'none' }),
              chat: async () => ({ status: 'ok', text: '' }),
              evidence: async () => ({ status: 'ok' }),
              moment: async () => ({ status: 'ok' }),
            },
            resolveClientIp: () => '10.0.0.1',
          }));
          app.get('/boom', asyncHandler(async () => { throw new TypeError('internal-secret-detail'); }));
          app.use(internalErrorHandler({ log: (m) => logs.push(m) }));
        },
        async (base) => {
          const r1 = await fetch(`${base}/api/agent/9100904020`);
          expect(r1.status).toBe(500);
          expect(await r1.json()).toEqual({ code: 'internal_error', error: 'Internal Server Error' });

          const r2 = await fetch(`${base}/boom`);
          expect(r2.status).toBe(500);
          const body2 = await r2.text();
          expect(JSON.parse(body2)).toEqual({ code: 'internal_error', error: 'Internal Server Error' });
          expect(body2).not.toContain('internal-secret-detail');
          expect(logs.join('\n')).not.toContain('secret-db-connection-string');
          expect(logs.join('\n')).not.toContain('internal-secret-detail');
          expect(logs).toEqual([
            '[express] unhandled error GET /api/agent/9100904020: Error',
            '[express] unhandled error GET /boom: TypeError',
          ]);
        },
      );
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('Security headers and container/workflow hardening', () => {
  it('enforces CSP with Google Fonts, sets X-Frame-Options: DENY, and hides X-Powered-By', async () => {
    await withServer(
      (app) => {
        app.get('/ok', (_req: any, res: any) => res.json({ ok: true }));
      },
      async (base) => {
        const res = await fetch(`${base}/ok`);
        expect(res.headers.get('content-security-policy-report-only')).toBeNull();
        const csp = res.headers.get('content-security-policy') ?? '';
        expect(csp).toContain("default-src 'self'");
        expect(csp).toContain("connect-src 'self' https://storage.googleapis.com");
        expect(csp).toContain("frame-ancestors 'none'");
        expect(csp).toContain("object-src 'none'");
        expect(csp).toContain('https://fonts.googleapis.com');
        expect(csp).toContain('https://fonts.gstatic.com');
        expect(res.headers.get('x-frame-options')).toBe('DENY');
        expect(res.headers.get('x-powered-by')).toBeNull();
      },
    );
  });

  it('Dockerfile runs production container as non-root user node', () => {
    const dockerfile = readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8');
    expect(dockerfile).toMatch(/^\s*USER\s+node\s*$/m);
  });

  it('server.js disables x-powered-by and registers internalErrorHandler', () => {
    const srv = readFileSync(new URL('../../server.js', import.meta.url), 'utf8');
    expect(srv).toContain("app.disable('x-powered-by')");
    expect(srv).toContain('app.use(internalErrorHandler())');
  });

  it('ai-review.yml builds JSON via jq instead of raw heredoc interpolation', () => {
    const yml = readFileSync(new URL('../../.github/workflows/ai-review.yml', import.meta.url), 'utf8');
    expect(yml).toContain('jq -n');
    expect(yml).not.toContain('Review PR: ${PR_TITLE}');
  });
});

describe('Bounded trace decompression and download limits', () => {
  it('normalizeTraceGzip rejects gzip bombs and oversized buffers', () => {
    const valid = gzipSync(Buffer.from(JSON.stringify({ schema: 'dota2.ai/match-trace@1', match_id: 9100904020 })));
    expect(normalizeTraceGzip(valid, 9100904020)).toBeInstanceOf(Buffer);

    // Highly compressible payload exceeding maxJsonBytes (simulates a gzip bomb).
    const bomb = gzipSync(Buffer.alloc(2 * 1024 * 1024, 0x61));
    expect(() => normalizeTraceGzip(bomb, 9100904020, { maxJsonBytes: 64 * 1024 })).toThrow();

    // Compressed buffer exceeding maxGzipBytes.
    expect(() => normalizeTraceGzip(valid, 9100904020, { maxGzipBytes: 10 })).toThrow('trace_too_large');
    expect(MAX_TRACE_GZIP_BYTES).toBe(10 * 1024 * 1024);
  });

  it('createDshTracePipeline rejects oversized streamed trace downloads as too_large', async () => {
    let putCalled = false;
    const traceStore = { get: async () => null, put: async () => { putCalled = true; } };
    const fetchImpl = async (url: string) => {
      if (url.endsWith('/api/agent/9100904020')) {
        return { ok: true, status: 200, json: async () => ({ trace: true, trace_outdated: false }) };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-length': String(MAX_TRACE_JSON_BYTES + 1) }),
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };
    const pipe = createDshTracePipeline({ apiBase: 'https://dota2.ai', fetchImpl: fetchImpl as any, traceStore: traceStore as any, getMatchDetail: undefined, workRoot: undefined });
    const out = await pipe.run('9100904020');
    expect(out).toEqual({ ok: false, reason: 'too_large' });
    expect(putCalled).toBe(false);
  });

  it('createTraceStore returns null instead of crashing on a gzip bomb', async () => {
    // 33 MB of zeros compresses to ~33 KB, exceeding MAX_TRACE_JSON_BYTES (32 MB) on gunzip.
    const bomb = gzipSync(Buffer.alloc(MAX_TRACE_JSON_BYTES + 1024 * 1024, 0));
    const store = createTraceStore({ get: async () => bomb, put: async () => {} });
    expect(await store.get('9100904020')).toBeNull();
    expect(await store.raw('9100904020')).toBeNull();
  });
});

describe('Wave 3 hardening: GCS error names & body draining, siteFeedback asyncHandler, and trace-worker disconnect abort', () => {
  it('createGcsBucket preserves TimeoutError/AbortError names and cancels unread response bodies on exists/delete', async () => {
    let cancelCalls = 0;
    const makeOkRes = () => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { cancel: async () => { cancelCalls += 1; } },
      text: async () => '',
    });
    const okBucket = createGcsBucket('test-bucket', {
      tokenProvider: async () => 'tok',
      fetchImpl: (async () => makeOkRes()) as any,
    });
    expect(await okBucket.file('a.json').exists()).toBe(true);
    await okBucket.file('a.json').delete();
    expect(cancelCalls).toBe(2);

    const errBucket = createGcsBucket('test-bucket', {
      tokenProvider: async () => 'tok',
      fetchImpl: (async () => { throw new DOMException('timed out', 'TimeoutError'); }) as any,
    });
    await expect(errBucket.file('b.json').exists()).rejects.toMatchObject({ name: 'TimeoutError', message: 'gcs_request_failed' });
  });

  it('createSiteFeedbackRouter forwards unexpected async throws to internalErrorHandler without unhandledRejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => { unhandled.push(err); };
    process.on('unhandledRejection', onUnhandled);
    try {
      await withServer(
        (app) => {
          app.use(createSiteFeedbackRouter({
            resolveClientIp: () => '10.0.0.1',
            guard: () => { throw new Error('unexpected-guard-crash'); },
          }));
          app.use(internalErrorHandler({ log: () => {} }));
        },
        async (base) => {
          const res = await fetch(`${base}/api/site-feedback`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ message: 'hello' }),
          });
          expect(res.status).toBe(500);
          expect(await res.json()).toEqual({ code: 'internal_error', error: 'Internal Server Error' });
        },
      );
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('createTraceWorkerServer aborts in-flight parse when client disconnects and releases busy slot', async () => {
    let aborted = false;
    let startedResolve!: () => void;
    const started = new Promise<void>((r) => { startedResolve = r; });
    const srv = createTraceWorkerServer({
      bin: '/fake/bin',
      traces: { put: async () => {} },
      createPipelineImpl: () => ({
        run: async (_id: number, opts?: { signal?: AbortSignal }) => {
          startedResolve();
          await new Promise<void>((resolve) => {
            if (opts?.signal?.aborted) { aborted = true; resolve(); return; }
            opts?.signal?.addEventListener('abort', () => { aborted = true; resolve(); }, { once: true });
          });
          return { ok: false, reason: 'aborted' };
        },
      }),
    });
    srv.listen(0, '127.0.0.1');
    await new Promise((r) => srv.once('listening', r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    try {
      const ac = new AbortController();
      const pending = fetch(`${base}/run`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ match_id: 9101399999, replay_url: 'https://replay153.valve.net/570/9101399999_77.dem.bz2' }),
        signal: ac.signal,
      });
      await started;
      ac.abort();
      await expect(pending).rejects.toThrow();
      await vi.waitFor(() => expect(aborted).toBe(true), { timeout: 2000 });
      // After disconnect cleanup, /health responds and the worker is no longer stuck busy.
      const health = await fetch(`${base}/health`);
      expect(health.status).toBe(200);
    } finally {
      await new Promise((r) => srv.close(r));
    }
  });
});
