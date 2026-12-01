import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  CHAT_LOG_MAX_ANSWER_PREVIEW,
  CHAT_LOG_SCHEMA,
  buildChatLogRecord,
  chatLogKey,
  createChatLogger,
  parseChatLogText,
  splitQuestionAndRefs,
  summarizeChatLogs,
} from '../../lib/chatLog.js';
import { createFileStore, createJsonStore } from '../../lib/agent/stores.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createPatchRouter } from '../../lib/patch/router.js';

const express = createRequire(import.meta.url)('express');
const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const MATCH_ID = 9100904020;

describe('lib/chatLog', () => {
  it('separates ChatRail trailing (about ...) refs cleanly while preserving plain questions', () => {
    expect(splitQuestionAndRefs('30:26 那波团我该怎么打？\n(about fight:11, cast:beastmaster:primal_roar:6)')).toEqual({
      question: '30:26 那波团我该怎么打？',
      refs: ['fight:11', 'cast:beastmaster:primal_roar:6'],
    });
    expect(splitQuestionAndRefs('为什么我这把后期打不动？')).toEqual({
      question: '为什么我这把后期打不动？',
      refs: [],
    });
  });

  it('normalizes records, redacts credentials, caps answer preview, and omits match fields on patch_chat', () => {
    const qaFakeKey = 'sk-qa-fake-ABCD1234';
    const rec = buildChatLogRecord({
      surface: 'match_chat',
      matchId: String(MATCH_ID),
      hero: 'Beastmaster',
      lang: 'zh',
      plan: 'push',
      model: 'deepseek-flash',
      turn: 3,
      question: `我该出什么？顺便 token=${qaFakeKey}\n(about build:beastmaster)`,
      status: 'ok',
      tool_calls: [{ name: 'item_analysis', args: {} }, { name: 'death_context', args: {} }],
      unverified: [{ kind: 'number', text: '99%' }],
      answer: '答'.repeat(CHAT_LOG_MAX_ANSWER_PREVIEW + 50),
      internal: false,
    }, { now: () => Date.UTC(2026, 11, 1, 5, 30, 0), id: 'fixed-id01' });

    expect(rec).toMatchObject({
      schema: CHAT_LOG_SCHEMA,
      id: 'fixed-id01',
      at: '2026-12-01T05:30:00.000Z',
      surface: 'match_chat',
      match_id: MATCH_ID,
      hero: 'beastmaster',
      lang: 'zh',
      plan: 'push',
      model: 'deepseek-flash',
      turn: 3,
      refs: ['build:beastmaster'],
      status: 'ok',
      tools: ['item_analysis', 'death_context'],
      unverified_count: 1,
      internal: false,
    });
    expect(rec.question).not.toContain(qaFakeKey);
    expect(rec.question).toContain('[REDACTED]');
    expect(rec.answer_preview!.length).toBeLessThanOrEqual(CHAT_LOG_MAX_ANSWER_PREVIEW);
    expect(chatLogKey(rec)).toBe('2026-12-01.fixed-id01.json');

    const patchRec = buildChatLogRecord({
      surface: 'patch_chat',
      matchId: MATCH_ID,
      hero: 'axe',
      lang: 'en',
      question: 'Who got buffed in 7.42?',
      status: 'ok',
      tools: ['meta_movers'],
      internal: true,
    }, { now: () => Date.UTC(2026, 11, 1, 5, 31, 0), id: 'patch-0001' });
    expect(patchRec.match_id).toBeNull();
    expect(patchRec.hero).toBeNull();
    expect(patchRec.plan).toBeNull();
    expect(patchRec.internal).toBe(true);
  });

  it('emits structured JSON log lines, persists flat files via createFileStore, and never throws on store errors', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chat-log-store-'));
    try {
      const emitted: string[] = [];
      const store = createJsonStore(createFileStore(dir));
      const logger = createChatLogger({
        store,
        emit: (line: string) => emitted.push(line),
        now: () => Date.UTC(2026, 11, 1, 6, 0, 0),
      });
      const rec = await logger.record({
        surface: 'match_chat',
        matchId: MATCH_ID,
        hero: 'beastmaster',
        lang: 'zh',
        question: '36 分钟那波怎么死的？',
        status: 'ok',
        tool_calls: [{ name: 'death_context' }],
        answer: '36:05 被集火。',
      });
      expect(rec).toBeTruthy();
      expect(emitted).toHaveLength(1);
      const parsedEmit = JSON.parse(emitted[0]);
      expect(parsedEmit).toMatchObject({ type: 'chat_log', schema: CHAT_LOG_SCHEMA, question: '36 分钟那波怎么死的？' });
      const stored = await store.get(chatLogKey(rec!));
      expect(stored).toMatchObject({ id: rec!.id, question: '36 分钟那波怎么死的？', tools: ['death_context'] });

      // Store failure is swallowed cleanly and logged.
      const warns: string[] = [];
      const brokenLogger = createChatLogger({
        store: { put: async () => { throw new Error('gcs down'); } },
        emit: () => {},
        log: (m: string) => warns.push(m),
      });
      const out = await brokenLogger.record({ surface: 'patch_chat', lang: 'en', question: '7.42 meta?', status: 'ok' });
      expect(out?.question).toBe('7.42 meta?');
      expect(warns[0]).toMatch(/chat-log store failed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses Cloud Logging JSON / NDJSON, excludes internal by default, and renders scripts/chat-report.mjs', () => {
    const r1 = buildChatLogRecord({ surface: 'match_chat', matchId: 1001, hero: 'spectre', lang: 'zh', turn: 1, question: '为什么没出BKB？', status: 'ok', tools: ['item_analysis', 'death_context'] }, { now: () => Date.UTC(2026, 11, 1, 1, 0, 0), id: 'rec-1' });
    const r2 = buildChatLogRecord({ surface: 'patch_chat', lang: 'en', turn: 1, question: 'What changed for Chen?', status: 'ok', tools: ['hero_patch'] }, { now: () => Date.UTC(2026, 11, 1, 2, 0, 0), id: 'rec-2' });
    const r3 = buildChatLogRecord({ surface: 'match_chat', matchId: 1002, hero: 'axe', lang: 'zh', turn: 1, question: 'internal qa probe', status: 'ok', internal: true }, { now: () => Date.UTC(2026, 11, 1, 3, 0, 0), id: 'rec-3' });

    const cloudJson = JSON.stringify([
      { jsonPayload: { type: 'chat_log', ...r1 } },
      { jsonPayload: { type: 'chat_log', ...r2 } },
      { jsonPayload: { type: 'chat_log', ...r3 } },
      { jsonPayload: { type: 'analytics', event: 'match_opened' } },
    ]);
    const parsed = parseChatLogText(cloudJson);
    expect(parsed).toHaveLength(3);

    const summary = summarizeChatLogs(parsed);
    expect(summary.total).toBe(2);
    expect(summary.internal_excluded).toBe(1);
    expect(summary.by_surface).toEqual({ match_chat: 1, patch_chat: 1 });
    expect(summary.recent.map((x: any) => x.question)).toEqual(['What changed for Chen?', '为什么没出BKB？']);

    const withInternal = summarizeChatLogs(parsed, { includeInternal: true });
    expect(withInternal.total).toBe(3);

    const cliOut = execFileSync(process.execPath, ['scripts/chat-report.mjs', '--list', '10'], {
      input: cloudJson,
      encoding: 'utf8',
    });
    expect(cliOut).toContain('chat questions: 2 (excluded internal=1');
    expect(cliOut).toContain('Q: 为什么没出BKB？');
    expect(cliOut).toContain('Q: What changed for Chen?');
    expect(cliOut).not.toContain('internal qa probe');
  });
});

describe('router chatLog integration (match_chat, mcp_ask, patch_chat)', () => {
  it('records user questions from /api/agent/:matchId/chat and MCP ask without storing client IP', async () => {
    const logged: any[] = [];
    const emitted: string[] = [];
    const logger = createChatLogger({
      emit: (line: string) => emitted.push(line),
      store: { put: async (_k: string, v: any) => { logged.push(v); } },
    });
    const complete = async (o: any) => {
      const last = o.messages.at(-1);
      return last.role === 'tool'
        ? { text: '36:05 你满血 2915。' }
        : { toolCalls: [{ id: 'd1', name: 'death_context', args: { hero: 'beastmaster', index: 9 } }] };
    };
    const service = createAgentService({ traces: { get: async () => trace }, complete });
    const router = createAgentRouter({
      service,
      resolveClientIp: () => '203.0.113.77',
      chatLog: logger.record,
    });
    const app = express();
    app.use(express.json());
    app.use(router);
    // Expose MCP ask helper for testing
    app.post('/test-mcp-ask', async (req: any, res: any) => {
      const api = router.forRequest(req, res);
      const out = await api.ask(req.body.matchId, req.body.hero, req.body.question, { lang: req.body.lang });
      res.json(out);
    });
    const server = await new Promise<any>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(`${base}/api/agent/${MATCH_ID}/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dota2ai-internal': '1' },
        body: JSON.stringify({
          hero: 'beastmaster',
          lang: 'zh',
          plan: 'push',
          question: '36 分钟那次怎么死的？\n(about death:beastmaster:9)',
          history: [{ q: '上一问', a: '上一答', clean: true }],
        }),
      });
      await res.text();

      const mcpRes = await fetch(`${base}/test-mcp-ask`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ matchId: MATCH_ID, hero: 'beastmaster', lang: 'en', question: 'How did I die at 36:05?' }),
      });
      expect(mcpRes.status).toBe(200);

      // Wait a microtask for best-effort store writes
      await new Promise((r) => setTimeout(r, 20));
      expect(logged).toHaveLength(2);
      expect(logged[0]).toMatchObject({
        surface: 'match_chat',
        match_id: MATCH_ID,
        hero: 'beastmaster',
        lang: 'zh',
        plan: 'push',
        turn: 2,
        question: '36 分钟那次怎么死的？',
        refs: ['death:beastmaster:9'],
        status: 'ok',
        tools: ['death_context'],
        internal: true,
      });
      expect(logged[1]).toMatchObject({
        surface: 'mcp_ask',
        match_id: MATCH_ID,
        hero: 'beastmaster',
        lang: 'en',
        turn: 1,
        question: 'How did I die at 36:05?',
        status: 'ok',
        tools: ['death_context'],
        internal: false,
      });
      expect(JSON.stringify(logged)).not.toContain('203.0.113.77');
      expect(emitted.join('\n')).not.toContain('203.0.113.77');
    } finally {
      server.close();
    }
  });

  it('records user questions from /api/patch/chat', async () => {
    const logged: any[] = [];
    const logger = createChatLogger({
      store: { put: async (_k: string, v: any) => { logged.push(v); } },
    });
    const app = express();
    app.use(express.json());
    app.use(createPatchRouter({
      complete: async () => ({ text: 'ok' }),
      resolveClientIp: () => '198.51.100.9',
      run: async () => ({ status: 'ok', text: 'Chen win rate rose.', unverified: [], tool_calls: [{ name: 'meta_movers', args: {} }], usage: { input: 10, output: 5 } }),
      chatLog: logger.record,
    }));
    const server = await new Promise<any>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const res = await fetch(`${base}/api/patch/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ lang: 'zh', question: '7.42 谁变强了？', history: [] }),
      });
      await res.text();
      await new Promise((r) => setTimeout(r, 20));
      expect(logged).toHaveLength(1);
      expect(logged[0]).toMatchObject({
        surface: 'patch_chat',
        match_id: null,
        hero: null,
        lang: 'zh',
        turn: 1,
        question: '7.42 谁变强了？',
        status: 'ok',
        tools: ['meta_movers'],
        answer_preview: 'Chen win rate rose.',
        internal: false,
      });
      expect(JSON.stringify(logged)).not.toContain('198.51.100.9');
    } finally {
      server.close();
    }
  });
});
