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
import { runChat } from '../../lib/agent/chat.js';
import { createPatchRouter } from '../../lib/patch/router.js';
import { runAdvisor } from '../../lib/patch/advisor.js';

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
      tool_details: [
        { name: 'item_analysis', mode: 'full', ok: true, had_gaps: false },
        { name: 'death_context', ok: false, had_gaps: false },
      ],
      repair_rounds: 1,
      unverified: [{ kind: 'number', text: '99%' }, { kind: 'number', text: '88%' }, { kind: 'language', text: '测试' }],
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
      tool_details: [
        { name: 'item_analysis', mode: 'full', ok: true, had_gaps: false },
        { name: 'death_context', ok: false, had_gaps: false },
      ],
      unverified_count: 3,
      unverified_kinds: ['language', 'number'],
      repair_rounds: 1,
      internal: false,
    });
    expect(rec.question).not.toContain(qaFakeKey);
    expect(rec.question).toContain('[REDACTED]');
    expect(rec.answer_preview!.length).toBeLessThanOrEqual(CHAT_LOG_MAX_ANSWER_PREVIEW);
    expect(chatLogKey(rec)).toBe('2026-12-01.fixed-id01.json');

    // Failed/unknown turns keep repair_rounds and tool_details strictly null (never coerce unknown to 0).
    const failedRec = buildChatLogRecord({
      surface: 'match_chat',
      matchId: MATCH_ID,
      hero: 'beastmaster',
      lang: 'en',
      question: 'Why did we lose?',
      status: 'failed',
    }, { now: () => Date.UTC(2026, 11, 1, 5, 30, 30), id: 'failed-001' });
    expect(failedRec.repair_rounds).toBeNull();
    expect(failedRec.tool_details).toBeNull();
    expect(failedRec.unverified_kinds).toEqual([]);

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
      expect(parsedEmit).toMatchObject({ type: 'chat_log', schema: CHAT_LOG_SCHEMA, question: null, answer_preview: null });
      const stored = await store.get(chatLogKey(rec!));
      expect(stored).toMatchObject({ id: rec!.id, question: null, answer_preview: null, tools: ['death_context'] });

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
    expect(summary.tool_errors).toBeNull();
    expect(summary.recent.map((x: any) => x.question)).toEqual(['What changed for Chen?', '为什么没出BKB？']);

    const withInternal = summarizeChatLogs(parsed, { includeInternal: true });
    expect(withInternal.total).toBe(3);

    const cliOut = execFileSync(process.execPath, ['scripts/chat-report.mjs', '--list', '10'], {
      input: cloudJson,
      encoding: 'utf8',
    });
    expect(cliOut).toContain('chat questions: 2 (excluded internal=1');
    expect(cliOut).toContain('tool errors: unknown');
    expect(cliOut).not.toContain('tool errors: none');
    expect(cliOut).toContain('Q: 为什么没出BKB？');
    expect(cliOut).toContain('Q: What changed for Chen?');
    expect(cliOut).not.toContain('internal qa probe');
    expect(cliOut).not.toContain('Issues (');

    // Unknown is not false: logs lacking boolean `ok` telemetry (malformed or empty tool_details) keep tool_errors=null,
    // while valid boolean `ok: true` telemetry reports tool_errors={} and prints `tool errors: none`.
    const malformedDetailsRec = {
      ...r1,
      id: 'rec-malformed',
      tool_details: [{ name: 'item_analysis' }],
    };
    const emptyDetailsRec = buildChatLogRecord({ surface: 'match_chat', matchId: 1001, hero: 'spectre', lang: 'en', question: 'Hi?', status: 'ok', tools: [], tool_details: [] }, { now: () => Date.UTC(2026, 11, 1, 3, 30, 0), id: 'rec-empty-td' });
    expect(summarizeChatLogs([malformedDetailsRec, emptyDetailsRec]).tool_errors).toBeNull();
    expect(summarizeChatLogs([]).tool_errors).toBeNull();
    const malformedCli = execFileSync(process.execPath, ['scripts/chat-report.mjs', '--list', '0'], {
      input: `${JSON.stringify(malformedDetailsRec)}\n`,
      encoding: 'utf8',
    });
    expect(malformedCli).toContain('tool errors: unknown');
    expect(malformedCli).not.toContain('tool errors: none');

    // Issue tracking: unverified turns, repair rate (only over known turns), tool errors, and Issues block.
    const rClean = buildChatLogRecord({ surface: 'match_chat', matchId: 1003, hero: 'axe', lang: 'en', question: 'Lane?', status: 'ok', repair_rounds: 0, tool_details: [{ name: 'lane_report', ok: true, had_gaps: false }] }, { now: () => Date.UTC(2026, 11, 1, 4, 0, 0), id: 'rec-4' });
    expect(summarizeChatLogs([rClean]).tool_errors).toEqual({});
    const cleanCli = execFileSync(process.execPath, ['scripts/chat-report.mjs', '--list', '0'], {
      input: `${JSON.stringify(rClean)}\n`,
      encoding: 'utf8',
    });
    expect(cleanCli).toContain('tool errors: none');
    const rUnv = buildChatLogRecord({ surface: 'match_chat', matchId: 1004, hero: 'lina', lang: 'zh', question: '伤害多少？', status: 'ok', repair_rounds: 1, unverified: [{ kind: 'number', text: '9999' }], tool_details: [{ name: 'fight_report', ok: false, had_gaps: false }] }, { now: () => Date.UTC(2026, 11, 1, 5, 0, 0), id: 'rec-5' });
    const rNoAns = buildChatLogRecord({ surface: 'patch_chat', lang: 'en', question: '7.42 meta?', status: 'no_answer', repair_rounds: 0, tool_details: [{ name: 'meta_movers', ok: false, had_gaps: false }] }, { now: () => Date.UTC(2026, 11, 1, 6, 0, 0), id: 'rec-6' });
    const rLegacy = buildChatLogRecord({ surface: 'match_chat', matchId: 1005, hero: 'lion', lang: 'en', question: 'Legacy failed?', status: 'failed' }, { now: () => Date.UTC(2026, 11, 1, 7, 0, 0), id: 'rec-7' });
    const issueSum = summarizeChatLogs([rClean, rUnv, rNoAns, rLegacy]);
    expect(issueSum.unverified_turns).toBe(1);
    expect(issueSum.unverified_by_kind).toEqual({ number: 1 });
    expect(issueSum.non_ok_turns).toBe(2);
    expect(issueSum.repair_known_turns).toBe(3);
    expect(issueSum.repaired_turns).toBe(1);
    expect(issueSum.repair_rate).toBe(0.33);
    expect(issueSum.tool_errors).toEqual({ fight_report: 1, meta_movers: 1 });
    expect(issueSum.issues.map((x: any) => x.question)).toEqual(['Legacy failed?', '7.42 meta?', '伤害多少？']);
    expect(issueSum.recent[0]).toMatchObject({ status: 'failed', repair_rounds: null, tool_details: null, unverified_count: 0, unverified_kinds: [] });

    const issueCli = execFileSync(process.execPath, ['scripts/chat-report.mjs', '--list', '10'], {
      input: [rClean, rUnv, rNoAns, rLegacy].map((x) => JSON.stringify(x)).join('\n'),
      encoding: 'utf8',
    });
    expect(issueCli).toContain('unverified: 1 (number=1)');
    expect(issueCli).toContain('repairs: 1/3 (33%)');
    expect(issueCli).toContain('tool errors: fight_report=1 meta_movers=1');
    expect(issueCli).toContain('Issues (3 of 3):');
    expect(issueCli).toContain('Q: 伤害多少？');
  });
});

describe('router chatLog integration (match_chat, mcp_ask, patch_chat)', () => {
  it('records operational metadata only for match and MCP questions', async () => {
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
        plan: null,
        turn: 2,
        question: null,
        answer_preview: null,
        refs: [],
        status: 'ok',
        tools: ['death_context'],
        tool_details: [{ name: 'death_context', ok: true, had_gaps: expect.any(Boolean) }],
        repair_rounds: 0,
        unverified_kinds: [],
        internal: true,
      });
      // The scripted mock replies in Chinese to the English mcp_ask turn, triggering 1 repair round and a language unverified tag.
      expect(logged[1]).toMatchObject({
        surface: 'mcp_ask',
        match_id: MATCH_ID,
        hero: 'beastmaster',
        lang: 'en',
        turn: 1,
        question: null, answer_preview: null,
        status: 'ok',
        tools: ['death_context'],
        tool_details: [{ name: 'death_context', ok: true, had_gaps: expect.any(Boolean) }],
        repair_rounds: 1,
        unverified_kinds: ['language'],
        internal: false,
      });
      for (const secret of ['36 分钟那次', 'How did I die', 'death:beastmaster:9', '你满血 2915']) {
        expect(JSON.stringify(logged)).not.toContain(secret);
        expect(emitted.join('')).not.toContain(secret);
      }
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
      run: async () => ({
        status: 'ok',
        text: 'Chen win rate rose.',
        unverified: [],
        tool_calls: [{ name: 'meta_movers', args: {} }],
        tool_details: [{ name: 'meta_movers', ok: true, had_gaps: false }],
        repair_rounds: 0,
        usage: { input: 10, output: 5 },
      }),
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
        tool_details: [{ name: 'meta_movers', ok: true, had_gaps: false }],
        repair_rounds: 0,
        answer_preview: 'Chen win rate rose.',
        internal: false,
      });
      expect(JSON.stringify(logged)).not.toContain('198.51.100.9');
    } finally {
      server.close();
    }
  });

  it('runChat and runAdvisor attach tool_details, tool_calls, and repair_rounds on both ok and no_answer', async () => {
    // runChat no_answer after a tool call
    let chatCalls = 0;
    const chatNoAns: any = await runChat({
      complete: async () => {
        chatCalls += 1;
        if (chatCalls === 1) return { toolCalls: [{ id: 'c1', name: 'match_patch_data', args: { kind: 'item', item: 'black_king_bar' } }] };
        return { text: '   ' };
      },
      trace,
      hero: 'beastmaster',
      lang: 'en',
      question: 'What does BKB do?',
    });
    expect(chatNoAns.status).toBe('no_answer');
    expect(chatNoAns.repair_rounds).toBe(0);
    expect(chatNoAns.tool_calls).toEqual([{ name: 'match_patch_data', args: { kind: 'item', item: 'black_king_bar' } }]);
    expect(chatNoAns.tool_details).toEqual([{ name: 'match_patch_data', kind: 'item', ok: true, had_gaps: expect.any(Boolean) }]);

    // runAdvisor no_answer after a failing tool call
    let advCalls = 0;
    const advNoAns: any = await runAdvisor({
      complete: async () => {
        advCalls += 1;
        if (advCalls === 1) return { toolCalls: [{ id: 'a1', name: 'hero_patch', args: { hero: 'not_a_hero' } }] };
        return { text: '' };
      },
      lang: 'en',
      question: 'Unknown hero?',
    });
    expect(advNoAns.status).toBe('no_answer');
    expect(advNoAns.repair_rounds).toBe(0);
    expect(advNoAns.tool_calls).toEqual([{ name: 'hero_patch', args: { hero: 'not_a_hero' } }]);
    expect(advNoAns.tool_details).toEqual([{ name: 'hero_patch', ok: false, had_gaps: false }]);

    // runAdvisor ok with repair_rounds=1
    let advRep = 0;
    const advRepaired: any = await runAdvisor({
      complete: async () => {
        advRep += 1;
        if (advRep === 1) return { text: 'Lion win rate is 99.9%.' };
        return { text: 'Lion changed in this patch.' };
      },
      lang: 'en',
      question: 'Lion?',
    });
    expect(advRepaired.status).toBe('ok');
    expect(advRepaired.repair_rounds).toBe(1);
    expect(advRepaired.tool_details).toEqual([]);

    // Unsuccessful repair attempts (empty answer after executing a failing tool call) MUST retain repair tool_calls & tool_details
    // across both runAdvisor and runChat without letting rejected repair results verify the original answer.
    let advFailRep = 0;
    const advFailedRepair: any = await runAdvisor({
      complete: async () => {
        advFailRep += 1;
        if (advFailRep === 1) return { text: 'Lion win rate is 99.9%.' }; // triggers repair
        if (advFailRep === 2) return { toolCalls: [{ id: 'r1', name: 'hero_patch', args: { hero: 'not_a_hero' } }] }; // failing tool during repair
        return { text: '   ' }; // repair finishes without an answer -> original text kept
      },
      lang: 'en',
      question: 'Lion win rate?',
    });
    expect(advFailedRepair.status).toBe('ok');
    expect(advFailedRepair.repair_rounds).toBe(1);
    expect(advFailedRepair.unverified.length).toBeGreaterThan(0);
    expect(advFailedRepair.tool_calls).toEqual([{ name: 'hero_patch', args: { hero: 'not_a_hero' } }]);
    expect(advFailedRepair.tool_details).toEqual([{ name: 'hero_patch', ok: false, had_gaps: false }]);

    let chatFailRep = 0;
    const chatFailedRepair: any = await runChat({
      complete: async () => {
        chatFailRep += 1;
        if (chatFailRep === 1) return { text: 'You had 99999 gold at 10:00.' }; // triggers repair
        if (chatFailRep === 2) return { toolCalls: [{ id: 'rc1', name: 'death_context', args: { hero: 'not_a_hero', index: 99 } }] }; // failing tool during repair
        return { text: '' }; // repair finishes without an answer
      },
      trace,
      hero: 'beastmaster',
      lang: 'en',
      question: 'How much gold did I have?',
    });
    expect(chatFailedRepair.status).toBe('ok');
    expect(chatFailedRepair.repair_rounds).toBe(1);
    expect(chatFailedRepair.unverified.length).toBeGreaterThan(0);
    expect(chatFailedRepair.tool_calls).toEqual([{ name: 'death_context', args: { hero: 'not_a_hero', index: 99 } }]);
    expect(chatFailedRepair.tool_details).toEqual([{ name: 'death_context', ok: false, had_gaps: false }]);
  });
});
