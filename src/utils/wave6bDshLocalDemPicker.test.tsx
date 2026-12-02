// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { TYPERT, TYPERT_REMOTE } from '../../packages/dsh/src/typert.js';
import { createDshService } from '../../packages/dsh/src/service.js';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { DemUploadCard } from '../agent/DemUploadCard';

const fakeLlmPrimitives = {
  listProviders: () => [{ id: 'mock', name: 'Mock' }],
  listModels: async () => [{ id: 'mock-model', name: 'Mock' }],
  resolveModelInfo: async () => null,
  prepareCall: async () => ({ async *stream() {} }),
};
const fakeCtx = { get: () => null };

afterEach(() => {
  cleanup();
  configureDota2AiRuntime(null);
});

describe('Wave 6b — DSH Typert importLocalDem RPC & UI local .dem picker', () => {
  describe('Typert descriptor & codecs', () => {
    it('registers dota2ai/importLocalDem with cancellation and strict/lenient codecs', () => {
      const m = (TYPERT_REMOTE.methods as Record<string, any>)['dota2ai/importLocalDem'];
      expect(m).toBeDefined();
      expect(m.service).toBe('dota2ai');
      expect(m.cancellation).toEqual({ parameter: 'signal' });
      expect(TYPERT.invocations.some((d: any) => d.namespace === 'dota2ai' && d.method === 'importLocalDem')).toBe(true);

      const strictSchema = m.input({ strict: true }).create();
      expect(strictSchema.safeParse({ req: { matchId: '9091400001' } }).success).toBe(true);
      expect(strictSchema.safeParse({ req: { matchId: '9091400001', demPath: '/tmp/9091400001.dem' } }).success).toBe(true);
      expect(strictSchema.safeParse({ req: { matchId: '9091400001', fileName: '9091400001.dem' } }).success).toBe(true);
      expect(strictSchema.safeParse({ req: { matchId: '9091400001', extra: 1 } }).success).toBe(false);
    });
  });

  describe('Host service importLocalDem security, auto-scan, concurrency & availability', () => {
    it('exposes can_import_local_dem only when extractorBin is configured and enforces strict input validation', async () => {
      const dirNoBin = mkdtempSync(join(tmpdir(), 'dsh-dem-nobin-'));
      const dirWithBin = mkdtempSync(join(tmpdir(), 'dsh-dem-bin-'));
      try {
        const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'not_found' }), { status: 404 }));

        const svcNoBin = createDshService({
          ctx: fakeCtx as any,
          config: { homeDir: dirNoBin, apiBase: 'https://dota2.ai' },
          fetchImpl: fetchImpl as any,
          llmPrimitives: fakeLlmPrimitives as any,
        });
        try {
          const availNoBin = await svcNoBin.handleRequest({ method: 'GET', url: '/api/agent/9091400001' });
          expect(availNoBin.status).toBe(200);
          expect((availNoBin.body as any).can_import_local_dem).toBeUndefined();

          const resNoBin = await svcNoBin.importLocalDemRpc({ matchId: '9091400001' });
          expect(resNoBin).toEqual({ ok: false, reason: 'no_extractor' });
        } finally {
          svcNoBin.shutdown();
        }

        const svc = createDshService({
          ctx: fakeCtx as any,
          config: { homeDir: dirWithBin, apiBase: 'https://dota2.ai', extractorBin: '/usr/local/bin/dota-extract', replaysDir: join(dirWithBin, 'replays-in') },
          fetchImpl: fetchImpl as any,
          llmPrimitives: fakeLlmPrimitives as any,
        });
        try {
          const avail = await svc.handleRequest({ method: 'GET', url: '/api/agent/9091400001' });
          expect(avail.status).toBe(200);
          expect((avail.body as any).can_import_local_dem).toBe(true);

          // Invalid match ID
          expect(await svc.importLocalDemRpc({ matchId: 'not-a-match' })).toEqual({ ok: false, reason: 'no_match' });
          // Reject non-replay extension (/etc/passwd)
          expect(await svc.importLocalDemRpc({ matchId: '9091400001', demPath: '/etc/passwd' })).toEqual({ ok: false, reason: 'invalid_replay' });
          // Reject relative path
          expect(await svc.importLocalDemRpc({ matchId: '9091400001', demPath: '9091400001.dem' })).toEqual({ ok: false, reason: 'invalid_replay' });
          // Reject NUL byte
          expect(await svc.importLocalDemRpc({ matchId: '9091400001', demPath: '/tmp/9091400001.dem\0.txt' })).toEqual({ ok: false, reason: 'invalid_replay' });
          // Reject fileName path traversal
          expect(await svc.importLocalDemRpc({ matchId: '9091400001', fileName: '../9091400001.dem' })).toEqual({ ok: false, reason: 'invalid_replay' });
          expect(await svc.importLocalDemRpc({ matchId: '9091400001', fileName: 'sub/9091400001.dem' })).toEqual({ ok: false, reason: 'invalid_replay' });
          // Auto-scan returns file_not_found when replaysDir has no matching replay
          expect(await svc.importLocalDemRpc({ matchId: '9091400001' })).toEqual({ ok: false, reason: 'file_not_found' });
        } finally {
          svc.shutdown();
        }
      } finally {
        rmSync(dirNoBin, { recursive: true, force: true });
        rmSync(dirWithBin, { recursive: true, force: true });
      }
    });

    it('resolves quoted paths, safe fileName lookup, prevents concurrent duplicate imports, and clears failed parse markers', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'dsh-dem-ok-'));
      try {
        const replaysDir = join(dir, 'steam-replays');
        mkdirSync(replaysDir, { recursive: true });
        const demFile = join(replaysDir, '9091400001.dem');
        // Write valid PBDEMS2 header + >= 1024 bytes so parseLocalDemFile passes magic + size checks
        const buf = Buffer.alloc(2048, 0);
        buf.write('PBDEMS2\0', 0, 'latin1');
        writeFileSync(demFile, buf);

        // Seed a persisted failed replay_gone marker in reviews dir
        mkdirSync(join(dir, 'reviews'), { recursive: true });
        writeFileSync(
          join(dir, 'reviews', '9091400001.parse.json'),
          JSON.stringify({ state: 'failed', reason: 'replay_gone', at: Date.now() }),
        );

        const svc = createDshService({
          ctx: fakeCtx as any,
          config: { homeDir: dir, apiBase: 'https://dota2.ai', extractorBin: '/usr/local/bin/dota-extract', replaysDir },
          fetchImpl: (async () => new Response('{}', { status: 404 })) as any,
          llmPrimitives: fakeLlmPrimitives as any,
        });
        try {
          let releaseExtract!: () => void;
          const gate = new Promise<void>((r) => { releaseExtract = r; });
          const fakeTrace = {
            schema: 'dota2.ai/match-trace@1',
            match_id: 9091400001,
            t0: 0,
            n: 120,
            names: [],
            heroes: Array.from({ length: 10 }, (_, i) => ({ key: `hero_${i + 1}`, npc: `npc_dota_hero_hero_${i + 1}`, team: i < 5 ? 2 : 3 })),
            deaths: [],
            casts: [],
            damage: [],
            buildings: [],
          };

          let extractorCalls = 0;
          // Start two concurrent imports synchronously in the same tick (before resolveLocalDemCandidate settles)
          // to verify the guard is acquired before the first await and prevents duplicate extractors.
          const p1 = svc.importLocalDem({ matchId: '9091400001', fileName: '9091400001.dem' }, {
            runExtractorImpl: async () => {
              extractorCalls += 1;
              await gate;
              return { match_id: 9091400001, trace_version: 5, clock: '40:00' };
            },
            buildImpl: async () => fakeTrace,
          });
          const p2 = svc.importLocalDem({ matchId: '9091400001', demPath: `"${demFile}"` }, {
            runExtractorImpl: async () => {
              extractorCalls += 1;
              return { match_id: 9091400001, trace_version: 5, clock: '40:00' };
            },
            buildImpl: async () => fakeTrace,
          });

          expect(await p2).toEqual({ ok: false, reason: 'busy' });

          // While local import is in flight, GET /api/agent/:id must report parse.status === 'running'
          // instead of stale final replay_gone so other DSH windows keep polling until completion.
          const availDuring = await svc.handleRequest({ method: 'GET', url: '/api/agent/9091400001' });
          expect(availDuring.status).toBe(200);
          expect((availDuring.body as any).trace).toBe(false);
          expect((availDuring.body as any).parse?.status).toBe('running');

          releaseExtract();
          const res1 = await p1;
          expect(res1.ok).toBe(true);
          expect(extractorCalls).toBe(1);

          // Availability must now report trace: true
          const avail = await svc.handleRequest({ method: 'GET', url: '/api/agent/9091400001' });
          expect(avail.status).toBe(200);
          expect((avail.body as any).trace).toBe(true);

          // Quoted path (like OS "Copy as path") is stripped and parsed cleanly after the lock is released
          const resQuoted = await svc.importLocalDem({ matchId: '9091400001', demPath: `"${demFile}"` }, {
            runExtractorImpl: async () => ({ match_id: 9091400001, trace_version: 5, clock: '40:00' }),
            buildImpl: async () => fakeTrace,
          });
          expect(resQuoted.ok).toBe(true);
        } finally {
          svc.shutdown();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('UI DemUploadCard (mode="local")', () => {
    it('imports via Electron file.path, browser fileName fallback, Steam scan, and direct path input', async () => {
      const importLocalDem = vi.fn(async (req: any) => {
        if (req.demPath === '/tmp/9091400001.dem') return { ok: true, bytes: 1000 };
        if (req.fileName === 'missing.dem') return { ok: false, reason: 'file_not_found' };
        if (req.demPath === '/tmp/wrong.dem') return { ok: false, reason: 'wrong_match' };
        if (!req.demPath && !req.fileName) return { ok: false, reason: 'busy' };
        return { ok: false, reason: 'no_extractor' };
      });
      configureDota2AiRuntime({ surface: 'dsh', importLocalDem });

      const onUploaded = vi.fn(async () => {});
      const { getByLabelText, getByRole, findByRole, getByText } = render(
        <DemUploadCard matchId="9091400001" lang="en" mode="local" onUploaded={onUploaded} />,
      );

      // 1. Plain browser file pick without Electron `file.path` sends `fileName` and shows browser-path hint on file_not_found
      const fileInput = getByLabelText('Choose .dem file') as HTMLInputElement;
      const browserFile = new File([new Uint8Array(2048)], 'missing.dem');
      fireEvent.change(fileInput, { target: { files: [browserFile] } });
      const alert1 = await findByRole('alert');
      expect(alert1.textContent).toContain('hides full local paths');
      expect(importLocalDem).toHaveBeenCalledWith({ matchId: '9091400001', fileName: 'missing.dem' }, expect.any(AbortSignal));

      // 2. Direct path submission right from the error state (wrong_match interpolates matchId)
      const pathInput = getByLabelText('Local .dem file path') as HTMLInputElement;
      fireEvent.change(pathInput, { target: { value: '/tmp/wrong.dem' } });
      fireEvent.submit(pathInput.closest('form')!);
      const alert2 = await findByRole('alert');
      expect(alert2.textContent).toContain('#9091400001');

      // Reset to idle
      fireEvent.click(getByRole('button', { name: 'Try another file' }));

      // 3. One-click Steam scan returning 'busy' triggers done_running + onUploaded and retains reset recovery control
      fireEvent.click(getByRole('button', { name: 'Scan Steam replays' }));
      await waitFor(() => expect(onUploaded).toHaveBeenCalledTimes(1));
      expect(getByText(/already in progress/i)).toBeTruthy();
      expect(getByRole('button', { name: 'Try another file' })).toBeTruthy();

      // 4. Electron file pick with `file.path` succeeds and calls onUploaded
      cleanup();
      const onUploaded2 = vi.fn(async () => {});
      const view2 = render(<DemUploadCard matchId="9091400001" lang="en" mode="local" onUploaded={onUploaded2} />);
      const electronFile = new File([new Uint8Array(2048)], '9091400001.dem');
      Object.defineProperty(electronFile, 'path', { value: '/tmp/9091400001.dem' });
      fireEvent.change(view2.getByLabelText('Choose .dem file'), { target: { files: [electronFile] } });
      await waitFor(() => expect(onUploaded2).toHaveBeenCalledTimes(1));
      expect(importLocalDem).toHaveBeenCalledWith({ matchId: '9091400001', demPath: '/tmp/9091400001.dem' }, expect.any(AbortSignal));
      expect(view2.getByText(/Replay verified/i)).toBeTruthy();
    });
  });
});
