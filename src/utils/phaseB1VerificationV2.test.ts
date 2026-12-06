import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { openAiCompatible, truncateToolResult } from '../../lib/agent/loop.js';
import { openAiResponses } from '../../lib/agent/openaiResponses.js';
import { attachFactEnvelope, buildFactEnvelope } from '../../lib/agent/review/factEnvelope.js';
import { verifyReview } from '../../lib/agent/review/verify.js';
import { buildCheck } from '../../lib/agent/situationTools.js';
import { createAgentService } from '../../lib/agent/service.js';
import { checkEngineAvailability, runVerifiedTextAgent } from '../../lib/agent/verifiedRunner.js';

const trace = linkHeroNames(JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
));

describe('PR-B1: Verification v2 clean cutover (ADR-004)', () => {
  it('recursively trims oversized arrays at arbitrary depth and strips __facts before LLM serialization', () => {
    const deep = {
      ref: 'deep:1',
      __facts: { numbers: [55555], durations: [17] },
      level1: {
        level2: {
          rows: Array.from({ length: 1200 }, (_, i) => ({
            i,
            pad: 'recursive_trim_payload_padding_entry',
            ...(i === 1199 ? { secret_tail: 99887 } : {}),
          })),
        },
      },
    };
    const projected = truncateToolResult(deep, 12_000);
    expect(projected.truncated).toBe(true);
    expect(projected.text.length).toBeLessThanOrEqual(12_000);
    expect(projected.text).not.toContain('__facts');
    expect(projected.text).not.toContain('99887');
    expect(JSON.stringify(projected.value)).not.toContain('99887');
    expect(projected.value.truncated_list.field).toBe('level1.level2.rows');
    expect(projected.value.truncated_list.kept).toBeGreaterThan(0);
    expect(projected.value.truncated_list.kept).toBeLessThan(1200);

    // Non-oversized payload strips __facts from LLM text while preserving __facts on `value` for the verifier.
    const small = { ref: 'small:1', label: 'ok', __facts: { durations: [42], shares: [0.35] } };
    const smallProj = truncateToolResult(small, 12_000);
    expect(smallProj.truncated).toBe(false);
    expect(smallProj.text).not.toContain('__facts');
    const env = buildFactEnvelope([smallProj.value]);
    expect(env.durations.has(42)).toBe(true);
    expect(env.shares.has(0.35)).toBe(true);

    // Codex P1 regression: truncated array's retained length must NEVER enter summary/count pools (use original total).
    const trimmedSummary = {
      ref: 'deaths:bm',
      ref_scope: 'summary',
      deaths_total: 42,
      deaths: Array.from({ length: 42 }, (_, i) => ({
        ref: `death:bm:${i + 1}`,
        clock: `${Math.floor((i + 1) / 2)}:${String(((i + 1) % 2) * 30).padStart(2, '0')}`,
        detail: 'x'.repeat(1100),
      })),
    };
    const trimProj = truncateToolResult(trimmedSummary, 40_000);
    expect(trimProj.truncated).toBe(true);
    const keptLen = trimProj.value.truncated_list.kept;
    expect(keptLen).toBeGreaterThan(10);
    expect(keptLen).toBeLessThan(42);
    const trimmedEnv = buildFactEnvelope([trimmedSummary]);
    expect(trimmedEnv.summary.has(42)).toBe(true);
    expect(trimmedEnv.summary.has(keptLen)).toBe(false);
    expect(trimmedEnv.refs.get('deaths:bm')?.numbers.has(42)).toBe(true);
    expect(trimmedEnv.refs.get('deaths:bm')?.numbers.has(keptLen)).toBe(false);

    const bogusCountCheck = verifyReview({
      verdict: `You died ${keptLen} times.`,
      findings: [{
        title: 'Deaths',
        claim: `You died ${keptLen} times.`,
        evidence: [{ refs: ['deaths:bm'], fact: `${keptLen} deaths recorded.` }],
        fix: 'Play safer.',
      }],
    }, [trimmedSummary], [], { lang: 'en' });
    expect(bogusCountCheck.hardOk).toBe(false);
    expect(bogusCountCheck.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'verdict', kind: 'count', text: String(keptLen) }),
      expect.objectContaining({ where: 'finding', kind: 'moment', text: `${keptLen} (not in deaths:bm)` }),
    ]));

    const trueCountCheck = verifyReview({
      verdict: 'You died 42 times.',
      findings: [{
        title: 'Deaths',
        claim: 'You died 42 times.',
        evidence: [{ refs: ['deaths:bm'], fact: '42 deaths recorded.' }],
        fix: 'Play safer.',
      }],
    }, [trimmedSummary], [], { lang: 'en' });
    expect(trueCountCheck.hardOk).toBe(true);
  });

  it('supports explicit attachFactEnvelope (non-enumerable, zero LLM token cost) and slimmed buildCheck note', () => {
    const rec = attachFactEnvelope({ ref: 'custom:1', summary: 'test' }, {
      times: ['12:34'],
      numbers: [4321],
      durations: [14],
      shares: [0.62],
      counts: [9],
    });
    // Non-enumerable symbol adds zero bytes to serialized JSON.
    expect(JSON.stringify(rec)).toBe('{"ref":"custom:1","summary":"test"}');
    const env = buildFactEnvelope([rec]);
    expect(env.times.has(754)).toBe(true);
    expect(env.numbers.has(4321)).toBe(true);
    expect(env.durations.has(14)).toBe(true);
    expect(env.shares.has(0.62)).toBe(true);
    expect(env.summary.has(9)).toBe(true);

    // buildCheck non-brief note was slimmed from ~5.1KB to < 1KB while keeping key assertions.
    const build: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en' });
    expect(build.note.length).toBeLessThan(1000);
    expect(build.note).toContain('answers_to_top_killers');
    expect(build.note).toContain('not "offensive"');
  });

  it('enforces 3-level prose scopes (card-local, tempo-row-local, global union) and finding.actions numeric checks', () => {
    const sources = [
      { ref: 'overview', ref_scope: 'summary', fights_total: 16, deaths_total: 9 },
      { ref: 'death:bm:1', t: 47, clock: '0:47', damage: [{ from: 'pa', amount: 201 }] },
      { ref: 'death:bm:5', t: 663, clock: '11:03', damage: [{ from: 'necro', amount: 395 }] },
    ];
    // Level 3 (verdict): global union allows facts from both death:bm:1 and death:bm:5.
    // Level 1 (finding[0]): citing only death:bm:1 rejects 395 from death:bm:5 without a clock.
    const bleed = verifyReview({
      verdict: 'Across 16 fights, 0:47 took 201 damage and 11:03 took 395 damage.',
      findings: [{
        title: 'Early death',
        claim: 'Took 395 burst damage in lane.',
        evidence: [{ refs: ['death:bm:1'], fact: '0:47 took 201 damage.' }],
        actions: [{ when: 'Lane wave pushes out', do: 'Wait behind creeps before walking up.', why: 'Avoid burst.' }],
      }],
    }, sources, [], { lang: 'en' });
    expect(bleed.hardOk).toBe(false);
    expect(bleed.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'finding', index: 0, kind: 'moment', text: '395 (not in death:bm:1)' }),
    ]));

    // finding.actions catches fabricated balance numbers while permitting called KB/patch numbers.
    const kb = [{ freshness: 'fresh', patch_matched: true, kb_verified_facts: { constants: [2250], durations: [90], percentages: [], map_clocks: [] } }];
    const goodFix = verifyReview({
      verdict: 'Early death at 0:47.',
      findings: [{
        title: 'Early death at 0:47',
        claim: 'Took 201 damage at 0:47 across 16 fights.',
        evidence: [{ refs: ['death:bm:1'], fact: '0:47 took 201 damage.' }],
        actions: [{ when: 'Entering midgame', do: 'Save 2250 gold for Blink Dagger and play around the 90 seconds cooldown.', why: 'Blink enables initiation.' }],
      }],
    }, sources, [], { lang: 'en', kbSources: kb });
    expect(goodFix.hardOk).toBe(true);

    const badFix = verifyReview({
      verdict: 'Early death at 0:47.',
      findings: [{
        title: 'Early death at 0:47',
        claim: 'Took 201 damage at 0:47.',
        evidence: [{ refs: ['death:bm:1'], fact: '0:47 took 201 damage.' }],
        actions: [{ when: 'Entering midgame', do: 'Save 6888 gold and wait 77 seconds.', why: 'Arbitrary timing.' }],
      }],
    }, sources, [], { lang: 'en', kbSources: kb });
    expect(badFix.hardOk).toBe(false);
    expect(badFix.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'finding_action', index: 0, kind: 'number', text: '6888' }),
      expect.objectContaining({ where: 'finding_action', index: 0, kind: 'count', text: '77' }),
    ]));

    // Codex P1 regression: a non-count number (< 100) inside a cited record must NEVER back an unrelated count claim.
    const countLeak = verifyReview({
      verdict: 'Died once at 0:47.',
      findings: [{
        title: 'Early death',
        claim: 'You died 42 times.',
        evidence: [{ refs: ['death:bm:1'], fact: '0:47 took 42 damage.' }],
        actions: [{ when: 'Lane wave pushes', do: 'Hold lane position.', why: 'Stay safe.' }],
      }],
    }, [
      { ref: 'overview', ref_scope: 'summary', deaths_total: 1 },
      { ref: 'death:bm:1', t: 47, clock: '0:47', damage: [{ from: 'pa', amount: 42 }] },
    ], [], { lang: 'en' });
    expect(countLeak.hardOk).toBe(false);
    expect(countLeak.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'finding', index: 0, kind: 'count', text: '42' }),
    ]));
  });

  it('parameterizes repairableTools across openAiCompatible and openAiResponses without hardcoding submit_review', async () => {
    const brokenJson = '{"answer": "ok",';
    const chatClient = {
      chat: {
        completions: {
          create: async () => ({
            choices: [{
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [{ id: 'c1', function: { name: 'custom_submit', arguments: brokenJson } }],
              },
            }],
          }),
        },
      },
    };
    const compat = openAiCompatible({ client: chatClient, model: 'deepseek-chat' });
    const repairedCompat = await compat({ system: 's', messages: [], tools: [], repairableTools: ['custom_submit'] });
    expect(repairedCompat.toolCalls[0]).toMatchObject({ name: 'custom_submit', args: { answer: 'ok' }, argsRepaired: true });
    const strictCompat = await compat({ system: 's', messages: [], tools: [], repairableTools: [] });
    expect(strictCompat.toolCalls[0]).toMatchObject({ name: 'custom_submit', argsError: true });

    const respClient = {
      responses: {
        create: async () => ({
          status: 'completed',
          output: [{ type: 'function_call', call_id: 'r1', name: 'custom_submit', arguments: brokenJson }],
        }),
      },
    };
    const resp = openAiResponses({ client: respClient, model: 'gpt-test' });
    const repairedResp = await resp({ system: 's', messages: [], tools: [], repairableTools: ['custom_submit'] });
    expect(repairedResp.toolCalls[0]).toMatchObject({ name: 'custom_submit', args: { answer: 'ok' }, argsRepaired: true });
    const strictResp = await resp({ system: 's', messages: [], tools: [], repairableTools: [] });
    expect(strictResp.toolCalls[0]).toMatchObject({ name: 'custom_submit', argsError: true });
  });

  it('VerifiedAgentRunner enforces repair + sight/URL stripping and service.chat respects balanceMonitor while BYOK bypasses it', async () => {
    let calls = 0;
    const out: any = await runVerifiedTextAgent({
      complete: async () => {
        calls += 1;
        return { text: calls === 1 ? 'Visit https://evil.example — you had no vision when you died.' : 'Still https://evil.example and you had no vision.' };
      },
      system: 'sys',
      messages: [{ role: 'user', content: 'q' }],
      tools: [],
      runTool: async () => ({}),
      budget: { maxSteps: 4, maxToolCalls: 4 },
      lang: 'en',
      verify: (text) => {
        const problems = [];
        if (/no vision/i.test(text)) problems.push({ kind: 'sight', text: 'no vision' });
        if (/https?:\/\//i.test(text)) problems.push({ kind: 'url', text: 'https://evil.example' });
        return { ok: problems.length === 0, problems };
      },
      buildRepairMessage: () => 'Fix it.',
    });
    expect(out.status).toBe('ok');
    expect(out.repair_rounds).toBe(1);
    expect(out.text).not.toContain('https://evil.example');
    expect(out.text).not.toMatch(/had no vision/i);

    expect(checkEngineAvailability({
      modelKey: 'deepseek',
      engine: {},
      balanceMonitor: { down: () => ({ reason: 'model_out_of_credit', retry_in_sec: 120 }) },
    })).toEqual({ status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 120 });

    // service.chat() honors balanceMonitor for site model, while BYOK bypasses site circuit-breaker.
    const svc = createAgentService({
      traces: { get: async () => trace },
      models: { deepseek: { complete: async () => ({ text: 'site answer' }) } },
      defaultModel: 'deepseek',
      balanceMonitor: { down: () => ({ reason: 'model_out_of_credit', retry_in_sec: 90 }) },
    });
    const blockedChat: any = await svc.chat({ matchId: 9100904020, hero: 'beastmaster', lang: 'en', question: 'Why?', history: [] });
    expect(blockedChat).toEqual({ status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 90 });

    const byokChat: any = await svc.chat({
      matchId: 9100904020,
      hero: 'beastmaster',
      lang: 'en',
      question: 'Why?',
      history: [],
      byokComplete: (async () => ({ text: 'Play safer around Primal Roar cooldown.' })) as any,
    });
    expect(byokChat.status).toBe('ok');
    expect(byokChat.text).toContain('Primal Roar');
  });
});
