import { describe, it, expect, vi } from 'vitest';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error express has no bundled @types in this workspace
import express from 'express';

import { UNTRUSTED_DATA_HINT } from '../../packages/cli/src/toolDocs.js';
import { DSH_TOOL_DOCS, PARAMETERS, TOOL_NAMES, toolOptions } from '../../packages/dsh/src/tools.js';
import { SKILL, skillRegistration } from '../../packages/dsh/src/skill.js';
import { createDshService } from '../../packages/dsh/src/service.js';
import { resolveProxyForUrl, createProxyFetch } from '../../packages/dsh/src/proxyFetch.js';
import { findLocalSteamReplay } from '../../packages/dsh/src/traceSource.js';
import { runWiki } from '../../packages/cli/src/wiki.js';
import { parseTraceArgs, readTraceFile, runTrace } from '../../packages/cli/src/trace.js';
import { runPrepare } from '../../packages/cli/src/prepare.js';
import { parseScoreboardArgs } from '../../packages/cli/src/coach.js';
import { createCoachApi } from '../../packages/cli/src/coachApi.js';
import { attachMcp, createMcpServer } from '../../packages/mcp/src/index.js';
import { TRACE_TOOLS } from '@dota2ai/review-engine';

const fakeLlmPrimitives = {
  listProviders: () => [{ id: 'mock', name: 'Mock' }],
  listModels: async () => [{ id: 'mock-model', name: 'Mock' }],
  resolveModelInfo: async () => null,
  prepareCall: async () => ({ async *stream() {} }),
};
const fakeCtx = { get: () => null };

describe('Wave 6a remediation — DSH, CLI, MCP parity & hardening', () => {
  describe('DSH tools & skill parity', () => {
    it('appends UNTRUSTED_DATA_HINT to all 12 DSH tools and exposes lang on player_trends, player_coach, and pve_coach', () => {
      expect(TOOL_NAMES).toHaveLength(12);
      expect(DSH_TOOL_DOCS.player_history.description).toContain(UNTRUSTED_DATA_HINT);
      expect(DSH_TOOL_DOCS.player_trends.description).toContain(UNTRUSTED_DATA_HINT);
      expect(DSH_TOOL_DOCS.player_coach.description).toContain(UNTRUSTED_DATA_HINT);
      expect(DSH_TOOL_DOCS.patch_advisor.description).toContain(UNTRUSTED_DATA_HINT);
      expect(DSH_TOOL_DOCS.pve_coach.description).toContain(UNTRUSTED_DATA_HINT);
      expect(PARAMETERS.player_trends.lang).toMatchObject({ type: 'string', enum: ['en', 'zh', 'ru', 'es'] });
      expect(PARAMETERS.player_coach.lang).toMatchObject({ type: 'string', enum: ['en', 'zh', 'ru', 'es'] });
      expect(PARAMETERS.pve_coach.lang).toMatchObject({ type: 'string', enum: ['en', 'zh', 'ru', 'es'] });

      const dummyCoach = Object.fromEntries(
        ['recent_matches', 'match_scoreboard', 'replay_ask', 'hero_matchup', 'wiki_lookup', 'mechanics_lookup', 'player_history', 'player_trends', 'player_coach', 'patch_advisor', 'pve_coach']
          .map((n) => [n, vi.fn(async () => ({ ok: true }))]),
      );
      const defs = toolOptions({ coach: dummyCoach, replay: { review: vi.fn(async () => ({ ok: true })) } });
      expect(defs).toHaveLength(12);
      for (const def of defs as Array<{ description: string }>) {
        expect(def.description).toContain(UNTRUSTED_DATA_HINT);
      }
    });

    it('keeps SKILL metadata aligned with all 12 tools and parameters (including dota2ai_player_coach and dota2ai_pve_coach)', () => {
      const reg = skillRegistration();
      expect(SKILL.description).not.toContain('Focus Card');
      expect(SKILL.description).toContain('player trends');
      expect(SKILL.description).toContain('patch & meta advisor');
      expect(reg.content).toContain('dota2ai_player_history');
      expect(reg.content).not.toContain('dota2ai_focus_check');
      expect(reg.content).toContain('dota2ai_player_trends({account, lang?})');
      expect(reg.content).toContain('dota2ai_player_coach');
      expect(reg.content).toContain('dota2ai_patch_advisor');
      expect(reg.content).toContain('dota2ai_pve_coach');
      expect(reg.content).toContain('section?');
      expect(reg.content).toContain('include_items?');
    });
  });

  describe('DSH service hardening & Decision #4 Step 1 error guidance', () => {
    it('rejects non-GET /api/agent/:id requests and normalizes player_trends errors with bounded signal', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'dsh-wave6a-'));
      try {
        let capturedSignal: AbortSignal | undefined;
        const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
          capturedSignal = init?.signal ?? undefined;
          return new Response('<html>502 Bad Gateway</html>', { status: 502 });
        });
        const service = createDshService({
          ctx: fakeCtx as any,
          config: { homeDir: dir, apiBase: 'https://dota2.ai' },
          fetchImpl: fetchImpl as any,
          llmPrimitives: fakeLlmPrimitives as any,
        });

        try {
          // Method guard: POST /api/agent/:id must not match GET match-detail route
          const badMethod = await service.handleRequest({ method: 'POST', url: '/api/agent/9091400001' });
          expect(badMethod.status).toBe(404);

          // HTTP trends endpoint forwards bounded AbortSignal
          const trendsRes = await service.handleRequest({ method: 'GET', url: '/api/agent/players/123456/trends' });
          expect(trendsRes.status).toBe(502);
          expect(capturedSignal).toBeInstanceOf(AbortSignal);

          // Coach tool player_trends normalizes network failures cleanly without leaking raw errors
          const netErrFetch = vi.fn(async (_url: string, init?: RequestInit) => {
            expect(init?.signal).toBeInstanceOf(AbortSignal);
            throw new TypeError('fetch failed: ECONNREFUSED 127.0.0.1');
          });
          const service2 = createDshService({
            ctx: fakeCtx as any,
            config: { homeDir: dir, apiBase: 'https://dota2.ai' },
            fetchImpl: netErrFetch as any,
            llmPrimitives: fakeLlmPrimitives as any,
          });
          try {
            await expect(service2.coach.player_trends({ account: '123456', lang: 'en' })).rejects.toMatchObject({
              code: 'UPSTREAM',
              reason: 'network_unreachable',
            });
          } finally {
            service2.shutdown();
          }
        } finally {
          service.shutdown();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('rejects cached scoreboards without 10 players and gives replaysDir + dota2ai prepare hints on replay_gone', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'dsh-wave6a-sb-'));
      try {
        let sbCalls = 0;
        const makeTenPlayers = () => Array.from({ length: 10 }, (_, i) => ({
          slot: i,
          radiant: i < 5,
          hero: { id: i + 1, slug: `hero_${i + 1}`, en: `Hero ${i + 1}`, zh: `英雄${i + 1}` },
          kda: [1, 1, 1],
          net_worth: 10000,
          gpm: 400,
          xpm: 500,
          last_hits: 100,
          denies: 5,
          hero_damage: 12000,
          tower_damage: 1000,
          items: [],
        }));

        // Seed corrupted cached scoreboard (<10 players) directly on disk
        mkdirSync(join(dir, 'matches'), { recursive: true });
        writeFileSync(
          join(dir, 'matches', '9091400001.scoreboard.json'),
          JSON.stringify({
            schema: 'dota2.ai/scoreboard@1',
            match: { id: '9091400001', radiant_win: true, score: [2, 1], duration: 100, parsed: true },
            players: makeTenPlayers().slice(0, 2),
          }),
        );

        const fetchImpl = vi.fn(async (url: string) => {
          if (url.includes('/scoreboard')) {
            sbCalls += 1;
            return new Response(JSON.stringify({
              schema: 'dota2.ai/scoreboard@1',
              match: { id: '9091400001', radiant_win: true, score: [20, 15], duration: 2000, parsed: true },
              players: makeTenPlayers(),
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          if (url.endsWith('/api/agent/9091400001')) {
            return new Response(JSON.stringify({
              trace: false,
              can_parse: true,
              parse: { status: 'failed', final: true, reason: 'replay_gone' },
            }), { status: 200, headers: { 'content-type': 'application/json' } });
          }
          return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
        });

        const service = createDshService({
          ctx: fakeCtx as any,
          config: { homeDir: dir, apiBase: 'https://dota2.ai' },
          fetchImpl: fetchImpl as any,
          llmPrimitives: fakeLlmPrimitives as any,
        });
        try {
          const sb = await service.handleRequest({ method: 'GET', url: '/api/agent/9091400001/scoreboard' });
          expect(sb.status).toBe(200);
          expect(sbCalls).toBe(1);
          expect((sb.body as any).players).toHaveLength(10);

          // Trigger prepare so replay_gone is persisted cleanly
          await service.handleRequest({ method: 'POST', url: '/api/agent/9091400001/prepare' });
          // Wait briefly for the background prepare task to settle to replay_gone
          for (let i = 0; i < 40; i += 1) {
            const avail = await service.agent.availability('9091400001');
            if (avail.parse && 'reason' in avail.parse && avail.parse.reason === 'replay_gone') break;
            await new Promise((r) => setTimeout(r, 20));
          }

          // Verify replay_gone error hints point to replaysDir auto-scan + dota2ai prepare
          await expect(service.coach.replay_ask({
            match_id: '9091400001',
            hero: 'hero_1',
            question: 'Why did I die at 12:00?',
            lang: 'en',
          })).rejects.toThrow(/replaysDir.*dota2ai prepare/);
        } finally {
          service.shutdown();
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('DSH proxyFetch & traceSource hardening', () => {
    it('falls back to NO_PROXY when lowercase no_proxy is empty string', () => {
      const res = resolveProxyForUrl('https://api.opendota.com/api/matches/1', {
        env: { no_proxy: '', NO_PROXY: 'opendota.com', HTTPS_PROXY: 'http://127.0.0.1:7890' },
      });
      expect(res).toEqual({ proxyUrl: null, reason: 'no_proxy' });
    });

    it('rejects 14-digit match IDs in findLocalSteamReplay', async () => {
      const found = await findLocalSteamReplay('12345678901234', { replaysDir: tmpdir() });
      expect(found).toBeNull();
    });

    it('strips body headers on POST->303->GET, strips sensitive headers cross-origin, and tolerates % in proxy credentials', async () => {
      const seenAtTarget: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders }> = [];
      const targetA = http.createServer((req, res) => {
        seenAtTarget.push({ method: req.method!, url: req.url!, headers: req.headers });
        if (req.url === '/start') {
          res.writeHead(303, { Location: `http://127.0.0.1:${(targetB.address() as any).port}/dest` });
          res.end();
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok');
      });
      const targetB = http.createServer((req, res) => {
        seenAtTarget.push({ method: req.method!, url: req.url!, headers: req.headers });
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('dest-ok');
      });
      let proxyAuthSeen = '';
      const proxy = http.createServer((req, res) => {
        proxyAuthSeen = String(req.headers['proxy-authorization'] ?? '');
        const u = new URL(req.url!);
        const fwd = http.request(
          { hostname: u.hostname, port: u.port, path: u.pathname + u.search, method: req.method, headers: { ...req.headers, host: u.host } },
          (up) => {
            res.writeHead(up.statusCode!, up.headers);
            up.pipe(res);
          },
        );
        req.pipe(fwd);
      });

      await Promise.all([
        new Promise<void>((r) => targetA.listen(0, '127.0.0.1', r)),
        new Promise<void>((r) => targetB.listen(0, '127.0.0.1', r)),
        new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r)),
      ]);

      try {
        const proxyPort = (proxy.address() as any).port;
        const portA = (targetA.address() as any).port;
        const pFetch = createProxyFetch({
          proxy: `http://user:p%ZZword@127.0.0.1:${proxyPort}`,
          env: {},
        });
        const resp = await pFetch(`http://127.0.0.1:${portA}/start`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer secret-token',
            'Cookie': 'sid=secret',
            'X-Dota2ai-Internal': '1',
          },
          body: JSON.stringify({ hello: 'world' }),
        });
        expect(resp.status).toBe(200);
        expect(await resp.text()).toBe('dest-ok');
        expect(proxyAuthSeen).toMatch(/^Basic /);

        expect(seenAtTarget).toHaveLength(2);
        const destReq = seenAtTarget[1];
        expect(destReq.method).toBe('GET');
        expect(destReq.headers['content-type']).toBeUndefined();
        expect(destReq.headers['content-length']).toBeUndefined();
        expect(destReq.headers['authorization']).toBeUndefined();
        expect(destReq.headers['cookie']).toBeUndefined();
        expect(destReq.headers['x-dota2ai-internal']).toBeUndefined();
      } finally {
        await Promise.all([
          new Promise<void>((r) => targetA.close(() => r())),
          new Promise<void>((r) => targetB.close(() => r())),
          new Promise<void>((r) => proxy.close(() => r())),
        ]);
      }
    });
  });

  describe('CLI fixes — wiki, trace, prepare, coach, coachApi', () => {
    it('strips wiki link markup on default English dota2ai wiki lookup and documents --include-items', async () => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runWiki(['wiki', 'mechanic', 'spell_immunity', '--json'], {
        stdout: { write: (s: string) => { out.push(s); return true; } } as any,
        stderr: { write: (s: string) => { err.push(s); return true; } } as any,
      });
      expect(code).toBe(0);
      expect(out.join('')).not.toMatch(/\]\(wiki:/);

      const helpOut: string[] = [];
      const helpErr: string[] = [];
      await runWiki(['wiki', 'interact'], {
        stdout: { write: (s: string) => { helpOut.push(s); return true; } } as any,
        stderr: { write: (s: string) => { helpErr.push(s); return true; } } as any,
      });
      expect(helpErr.join('')).toContain('--include-items');
    });

    it('supports --lang and --json on dota2ai trace and rejects >32MB gzip bombs', () => {
      const tool = TRACE_TOOLS.find((t) => t.name === 'match_overview')!;
      expect(parseTraceArgs(tool, ['--trace', 'f.json', '--lang', 'zh', '--json'])).toEqual({
        file: 'f.json',
        args: {},
        lang: 'zh',
      });
      expect(parseTraceArgs(tool, ['--trace', 'f.json', '--lang', 'es'])).toEqual({
        file: 'f.json',
        args: {},
        lang: 'es',
      });
      expect(() => parseTraceArgs(tool, ['--trace', 'f.json', '--lang', 'fr'])).toThrow(/en, zh, ru or es/);

      // Gzip bomb (> 32 MB of zeros compresses to ~35 KB) must be rejected with exit code 3
      const bomb = gzipSync(Buffer.alloc(34 * 1024 * 1024, 0x20));
      let errObj: any = null;
      try {
        readTraceFile('bomb.json.gz', (() => bomb) as any);
      } catch (e) {
        errObj = e;
      }
      expect(errObj?.exit).toBe(3);

      const listOut: string[] = [];
      expect(runTrace(['trace', '--json'], { stdout: { write: (s: string) => listOut.push(s) }, stderr: { write: () => {} } })).toBe(0);
      expect(JSON.parse(listOut.join('')).tools.length).toBeGreaterThan(0);
    });

    it('catches unexpected errors in dota2ai prepare with clean exit code 4', async () => {
      const stdout = { write: vi.fn() };
      const stderr = { write: vi.fn() };
      const code = await runPrepare(['prepare', '9091400001', '--dem', '/tmp/fake.dem', '--extract', '/bin/true'], {
        stdout,
        stderr,
        createTraceStoreImpl: () => { throw new Error('disk_io_boom'); },
        parseLocalDemFileImpl: async () => ({ ok: true }),
      });
      expect(code).toBe(4);
      expect(stderr.write.mock.calls.flat().join('')).toContain('extract_failed');
    });

    it('preserves URL subpaths in coachApi and parses scoreboard flags via parseFlags', async () => {
      const seenUrls: string[] = [];
      const api = createCoachApi({
        env: { DOTA2AI_API_BASE: 'https://proxy.example/dota2' },
        fetchImpl: (async (url: URL | string) => {
          seenUrls.push(String(url));
          return new Response(JSON.stringify({ match: { id: '9091400001' }, players: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }) as any,
      });
      await api.scoreboard('9091400001');
      expect(seenUrls[0]).toBe('https://proxy.example/dota2/api/agent/9091400001/scoreboard');

      expect(parseScoreboardArgs(['scoreboard', '9091400001', '--hero', 'axe', '--lang', 'zh', '--json'])).toEqual({
        matchId: '9091400001',
        hero: 'axe',
        lang: 'zh',
        json: true,
      });
      expect(() => parseScoreboardArgs(['scoreboard', '9091400001', '--hero'])).toThrow();
    });
  });

  describe('MCP hardening — 405 Method Not Allowed & Zod input bounds', () => {
    it('returns 405 Allow: POST for PUT/PATCH on /mcp', async () => {
      const app = express();
      app.use(express.json());
      attachMcp(app, { path: '/mcp' });
      const server = http.createServer(app);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
      try {
        const port = (server.address() as any).port;
        for (const method of ['PUT', 'PATCH']) {
          const res = await fetch(`http://127.0.0.1:${port}/mcp`, { method });
          expect(res.status).toBe(405);
          expect(res.headers.get('allow')).toBe('POST');
        }
      } finally {
        await new Promise<void>((r) => server.close(() => r()));
      }
    });

    it('enforces max string lengths on MCP tool schemas while allowing URL match IDs', () => {
      const mcp = createMcpServer({
        coach: {
          recentMatches: async () => ({}),
          scoreboard: async () => ({}),
          ask: async () => ({}),
          matchup: async () => ({}),
        },
        replay: { review: async () => ({}) },
      });
      const tools = (mcp as any)._registeredTools;
      expect(tools.recent_matches.inputSchema.safeParse({ account: 'a'.repeat(257) }).success).toBe(false);
      expect(tools.hero_matchup.inputSchema.safeParse({ hero: 'h'.repeat(81), vs: 'axe' }).success).toBe(false);
      expect(tools.match_scoreboard.inputSchema.safeParse({ match_id: 'https://www.opendota.com/matches/9091400001' }).success).toBe(true);
      expect(tools.match_scoreboard.inputSchema.safeParse({ match_id: '1'.repeat(257) }).success).toBe(false);
    });
  });
});
