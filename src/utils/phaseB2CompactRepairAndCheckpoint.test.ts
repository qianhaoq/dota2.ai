import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { openAiCompatible } from '../../lib/agent/loop.js';
import { openAiResponses } from '../../lib/agent/openaiResponses.js';
import { runDeepReview } from '../../lib/agent/deepReview.js';
import { parseRunArgs } from '../../lib/agent/evalRun.js';
import {
  buildCompactRepairMessages,
  extractFailedCardRefs,
  extractRefRecordsFromSources,
  shouldUseCompactRepair,
} from '../../lib/agent/review/compactRepair.js';

const trace = linkHeroNames(JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
));

const call = (name: string, args: any, id: string) => ({ id, name, args });

const validGamePlan = {
  main_reason: 'your_play',
  why: '27:27 吼中幻影刺客，但 36:05 阵亡时大招未放。',
  tempo_check: [
    { phase: 'mid', should: '把原始咆哮留给开黑皇杖的幻影刺客。', actual: '27:27 咆哮吼住幻影刺客。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼住开着黑皇杖的幻影刺客，她 11 秒后阵亡。' }] },
    { phase: 'late', should: '先手前提前捏好原始咆哮避免被秒。', actual: '36:05 阵亡时原始咆哮就绪未放。', evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 满血 2915 阵亡，原始咆哮就绪未放。' }] },
  ],
};

const cleanReview = {
  verdict: '27:27 吼中幻影刺客，但 36:05 阵亡时大招未放。',
  highlights: [],
  findings: [
    {
      title: '36:05 大招就绪未放',
      claim: '36:05 满血 2915 阵亡，原始咆哮就绪却未施放。',
      evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 满血 2915 阵亡，咆哮就绪未放。' }],
      actions: [{ when: '团战先手前', do: '盯住幻影刺客进场位置并优先交出原始咆哮。', why: '避免大招就绪被秒。' }],
    },
  ],
  game_plan: validGamePlan,
  blind_spots: ['录像不包含战争迷雾与视野数据。'],
};

const brokenDraft = {
  ...cleanReview,
  findings: [
    ...cleanReview.findings,
    {
      title: '伪造的高额伤害',
      claim: '36:05 承受了 8877 点真实伤害。',
      evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 满血 2915 阵亡，咆哮就绪未放。' }],
      actions: [{ when: '敌方集火时', do: '提前拉扯站位。', why: '减少正面承伤。' }],
    },
  ],
};

describe('PR-B2: Compact repair-round context experiment + provider_state / checkpoint integration', () => {
  it('resolves compactRepair flag cleanly (explicit opt > AGENT_COMPACT_REPAIR env > default false) and parses --compact-repair CLI arg', () => {
    expect(shouldUseCompactRepair(undefined, {})).toBe(false);
    expect(shouldUseCompactRepair(undefined, { AGENT_COMPACT_REPAIR: '1' })).toBe(true);
    expect(shouldUseCompactRepair(undefined, { AGENT_COMPACT_REPAIR: 'true' })).toBe(true);
    expect(shouldUseCompactRepair(undefined, { AGENT_COMPACT_REPAIR: '0' })).toBe(false);
    expect(shouldUseCompactRepair(false, { AGENT_COMPACT_REPAIR: '1' })).toBe(false);
    expect(shouldUseCompactRepair(true, { AGENT_COMPACT_REPAIR: '0' })).toBe(true);

    expect(parseRunArgs(['--traces', '/tmp/t', '--out', '/tmp/o'])).toMatchObject({ compactRepair: false });
    expect(parseRunArgs(['--traces', '/tmp/t', '--out', '/tmp/o', '--compact-repair'])).toMatchObject({ compactRepair: true });
  });

  it('compactRepair sends only failed-card ref records + draft + problems (much smaller than full) while keeping round-1 sources verified', async () => {
    const investigate = {
      toolCalls: [
        call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 't1'),
        call('death_context', { hero: 'beastmaster', index: 9 }, 't2'),
        call('fight_report', { hero: 'beastmaster' }, 't3'),
        call('item_analysis', { hero: 'beastmaster' }, 't4'),
        call('economy_and_tempo', { hero: 'beastmaster' }, 't5'),
      ],
    };

    const runWithMode = async (compactRepair: boolean) => {
      const seen: any[] = [];
      let turn = 0;
      const complete = async (req: any) => {
        seen.push(JSON.parse(JSON.stringify(req)));
        turn += 1;
        if (turn === 1) return { ...investigate, usage: { input: 1000, output: 100 } };
        if (turn === 2) return { toolCalls: [call('submit_review', brokenDraft, 'sub1')], usage: { input: 9000, output: 500 } };
        return { toolCalls: [call('submit_review', cleanReview, 'sub2')], usage: { input: 3000, output: 400 } };
      };
      const res: any = await runDeepReview({ complete, trace, hero: 'beastmaster', lang: 'zh', compactRepair });
      return { res, repairReq: seen[2] };
    };

    const fullRun = await runWithMode(false);
    const compactRun = await runWithMode(true);

    expect(fullRun.res.status).toBe('ok');
    expect(compactRun.res.status).toBe('ok');
    expect(fullRun.res.verification).toMatchObject({ repaired: true, dropped: 0 });
    expect(compactRun.res.verification).toMatchObject({ repaired: true, dropped: 0 });
    expect(fullRun.res.usage.stages.repair.repair_mode).toBe('full');
    expect(compactRun.res.usage.stages.repair.repair_mode).toBe('compact');

    const fullRepairChars = JSON.stringify(fullRun.repairReq.messages).length;
    const compactRepairChars = JSON.stringify(compactRun.repairReq.messages).length;
    // Compact repair omits unrelated large tool outputs (item_analysis, fight_report, economy_and_tempo) and stays dramatically smaller.
    expect(compactRun.repairReq.messages).toHaveLength(1);
    expect(compactRepairChars).toBeLessThan(fullRepairChars * 0.45);

    const parsedCompact = JSON.parse(compactRun.repairReq.messages[0].content);
    expect(parsedCompact.mode).toBe('compact_repair');
    expect(Object.keys(parsedCompact.cited_ref_records)).toEqual(['death:beastmaster:9']);
    expect(parsedCompact.cited_ref_records).not.toHaveProperty('build:beastmaster');
    expect(parsedCompact.submitted_draft.findings).toHaveLength(2);
    expect(parsedCompact.problems.some((p: any) => p.text === '8877')).toBe(true);

    // Codex P2 regression: when rejoinSplitFindings merges a standalone `{ actions }` entry before a broken finding,
    // compact repair addresses the rejoined finding index (`finding 2`, matching `submitted_draft.findings[1]`), NOT `finding 3`.
    const splitDraft = {
      ...cleanReview,
      findings: [
        { title: cleanReview.findings[0].title, claim: cleanReview.findings[0].claim, evidence: cleanReview.findings[0].evidence },
        { actions: cleanReview.findings[0].actions },
        brokenDraft.findings[1],
      ],
    };
    const splitSeen: any[] = [];
    let splitTurn = 0;
    const splitRes: any = await runDeepReview({
      complete: async (req: any) => {
        splitSeen.push(JSON.parse(JSON.stringify(req)));
        splitTurn += 1;
        if (splitTurn === 1) return { ...investigate, usage: { input: 500, output: 60 } };
        if (splitTurn === 2) return { toolCalls: [call('submit_review', splitDraft, 'sp1')], usage: { input: 900, output: 120 } };
        return { toolCalls: [call('submit_review', cleanReview, 'sp2')], usage: { input: 600, output: 100 } };
      },
      trace,
      hero: 'beastmaster',
      lang: 'zh',
      compactRepair: true,
    });
    expect(splitRes.status).toBe('ok');
    const splitCompact = JSON.parse(splitSeen[2].messages[0].content);
    expect(splitCompact.submitted_draft.findings).toHaveLength(2);
    expect(splitCompact.problems.find((p: any) => p.text === '8877')?.in).toBe('finding 2');
  });

  it('extracts failed-card refs and prefers full ref records over summary stubs', () => {
    const refs = extractFailedCardRefs(
      brokenDraft,
      [{ where: 'finding', index: 1, kind: 'number', text: '8877' }],
      [{ suggested_refs: ['cast:beastmaster:primal_roar:6'] }],
    );
    expect(refs).toEqual(['death:beastmaster:9', 'cast:beastmaster:primal_roar:6']);

    const records = extractRefRecordsFromSources([
      { ref: 'death:beastmaster:9', ref_scope: 'summary', hp: 1 },
      { ref: 'death:beastmaster:9', t: 2165, hp: 2915, killer: 'necrolyte' },
      { ref: 'unrelated:1', data: 'ignore' },
    ], ['death:beastmaster:9']);
    expect(records['death:beastmaster:9']).toMatchObject({ hp: 2915, killer: 'necrolyte' });
    expect(records['unrelated:1']).toBeUndefined();

    const msgs = buildCompactRepairMessages({
      hero: 'beastmaster',
      language: 'zh',
      firstDraft: brokenDraft,
      problems: [{ where: 'finding', index: 1, kind: 'number', text: '8877' }],
      formattedProblems: [{ in: 'finding 2', text: '8877', why: 'not in any tool result' }],
      sources: [{ ref: 'death:beastmaster:9', t: 2165, hp: 2915 }],
    });
    expect(msgs).toHaveLength(1);
    expect(msgs[0].role).toBe('user');
  });

  it('round-trips OpenAI Responses encrypted provider_state across JSON checkpoint save & resume', async () => {
    const seenInputs: any[] = [];
    let callCount = 0;
    const encryptedReasoning = {
      id: 'rs_enc_01',
      type: 'reasoning',
      encrypted_content: 'gAAAAAB_opaque_reasoning_payload',
      summary: [],
    };
    const fakeClient = {
      responses: {
        create: async (body: any) => {
          seenInputs.push(JSON.parse(JSON.stringify(body.input)));
          callCount += 1;
          if (callCount === 1) {
            return {
              status: 'completed',
              usage: { input_tokens: 500, output_tokens: 80, input_tokens_details: { cached_tokens: 0 } },
              output: [
                encryptedReasoning,
                { type: 'function_call', call_id: 'fc_1', name: 'ability_audit', arguments: JSON.stringify({ hero: 'beastmaster', ability: 'primal_roar' }) },
                { type: 'function_call', call_id: 'fc_2', name: 'death_context', arguments: JSON.stringify({ hero: 'beastmaster', index: 9 }) },
              ],
            };
          }
          if (callCount === 2) {
            throw Object.assign(new Error('simulated_crash_after_step_1'), { status: 503 });
          }
          return {
            status: 'completed',
            usage: { input_tokens: 900, output_tokens: 150, input_tokens_details: { cached_tokens: 450 } },
            output: [
              { type: 'function_call', call_id: 'fc_3', name: 'submit_review', arguments: JSON.stringify(cleanReview) },
            ],
          };
        },
      },
    };
    const complete = openAiResponses({ client: fakeClient, model: 'gpt-6.2-sol' });

    // Run 1: saves checkpoint after step 1, then crashes on step 2.
    let savedCheckpoint: any = null;
    await expect(runDeepReview({
      complete,
      trace,
      hero: 'beastmaster',
      lang: 'zh',
      onCheckpoint: (cp) => { savedCheckpoint = JSON.parse(JSON.stringify(cp)); },
    })).rejects.toThrow('simulated_crash_after_step_1');

    expect(savedCheckpoint).toBeTruthy();
    expect(savedCheckpoint.run.messages[1].provider_state.output).toEqual(expect.arrayContaining([encryptedReasoning]));

    // Run 2: resumes from JSON-serialized checkpoint; OpenAI Responses receives exact replayed encrypted reasoning + tool outputs.
    const resumedEvents: any[] = [];
    const res: any = await runDeepReview({
      complete,
      trace,
      hero: 'beastmaster',
      lang: 'zh',
      checkpoint: savedCheckpoint,
      onEvent: (e) => resumedEvents.push(e),
    });
    expect(res.status).toBe('ok');
    expect(res.verification).toMatchObject({ repaired: false, dropped: 0 });
    expect(resumedEvents.some((e) => e.type === 'resumed')).toBe(true);
    // Call 3 (resumed turn) received the exact encrypted reasoning item & function_call_output items from checkpoint.
    const resumedInput = seenInputs[2];
    expect(resumedInput).toEqual(expect.arrayContaining([
      encryptedReasoning,
      expect.objectContaining({ type: 'function_call', call_id: 'fc_1', name: 'ability_audit' }),
      expect.objectContaining({ type: 'function_call_output', call_id: 'fc_1' }),
      expect.objectContaining({ type: 'function_call_output', call_id: 'fc_2' }),
    ]));
  });

  it('round-trips DeepSeek reasoning_content across checkpoint resume AND resumes mid-repair in both full and compact modes', async () => {
    // 1. DeepSeek reasoning_content across mid-investigation checkpoint resume.
    const seenMessages: any[] = [];
    let dsCall = 0;
    const dsClient = {
      chat: {
        completions: {
          create: async (body: any) => {
            seenMessages.push(JSON.parse(JSON.stringify(body.messages)));
            dsCall += 1;
            if (dsCall === 1) {
              return {
                usage: { prompt_tokens: 400, completion_tokens: 60 },
                choices: [{
                  finish_reason: 'tool_calls',
                  message: {
                    content: '',
                    reasoning_content: 'Step 1 thinking: inspect primal_roar and death 9.',
                    tool_calls: [
                      { id: 'd1', function: { name: 'ability_audit', arguments: JSON.stringify({ hero: 'beastmaster', ability: 'primal_roar' }) } },
                      { id: 'd2', function: { name: 'death_context', arguments: JSON.stringify({ hero: 'beastmaster', index: 9 }) } },
                    ],
                  },
                }],
              };
            }
            if (dsCall === 2) throw new Error('deepseek_transient_drop');
            return {
              usage: { prompt_tokens: 800, completion_tokens: 140 },
              choices: [{
                finish_reason: 'tool_calls',
                message: {
                  content: '',
                  tool_calls: [{ id: 'd3', function: { name: 'submit_review', arguments: JSON.stringify(cleanReview) } }],
                },
              }],
            };
          },
        },
      },
    };
    const dsComplete = openAiCompatible({ client: dsClient, model: 'deepseek-reasoner' });
    let dsCp: any = null;
    await expect(runDeepReview({
      complete: dsComplete,
      trace,
      hero: 'beastmaster',
      lang: 'zh',
      onCheckpoint: (cp) => { dsCp = JSON.parse(JSON.stringify(cp)); },
    })).rejects.toThrow('deepseek_transient_drop');

    const dsRes: any = await runDeepReview({ complete: dsComplete, trace, hero: 'beastmaster', lang: 'zh', checkpoint: dsCp });
    expect(dsRes.status).toBe('ok');
    expect(seenMessages[2].some((m: any) => m.role === 'assistant' && m.reasoning_content === 'Step 1 thinking: inspect primal_roar and death 9.')).toBe(true);

    // 2. Mid-repair checkpoint resume in BOTH full and compact modes (crash after repair-stage tool lookup, then resume cleanly).
    for (const compactRepair of [false, true]) {
      let step = 0;
      let midRepairCp: any = null;
      const runComplete = async () => {
        step += 1;
        if (step === 1) {
          return {
            toolCalls: [
              call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'r1'),
              call('death_context', { hero: 'beastmaster', index: 9 }, 'r2'),
            ],
            usage: { input: 500, output: 60 },
          };
        }
        if (step === 2) return { toolCalls: [call('submit_review', brokenDraft, 'sub1')], usage: { input: 900, output: 120 } };
        if (step === 3) return { toolCalls: [call('fight_report', { hero: 'beastmaster' }, 'rep_tool1')], usage: { input: 700, output: 50 } };
        if (step === 4) throw new Error('mid_repair_crash');
        return { toolCalls: [call('submit_review', cleanReview, 'sub2')], usage: { input: 800, output: 120 } };
      };

      await expect(runDeepReview({
        complete: runComplete,
        trace,
        hero: 'beastmaster',
        lang: 'zh',
        compactRepair,
        onCheckpoint: (cp) => { midRepairCp = JSON.parse(JSON.stringify(cp)); },
      })).rejects.toThrow('mid_repair_crash');

      expect(midRepairCp?.first).toBeTruthy();
      expect(midRepairCp?.run).toBeTruthy();
      expect(Boolean(midRepairCp.run.compact)).toBe(compactRepair);

      const resumedEvents: any[] = [];
      const resumedRes: any = await runDeepReview({
        complete: runComplete,
        trace,
        hero: 'beastmaster',
        lang: 'zh',
        compactRepair,
        checkpoint: midRepairCp,
        onEvent: (e) => resumedEvents.push(e),
      });
      expect(resumedRes.status).toBe('ok');
      expect(resumedRes.verification).toMatchObject({ repaired: true, dropped: 0 });
      expect(resumedRes.usage.stages.repair.repair_mode).toBe(compactRepair ? 'compact' : 'full');
      expect(resumedEvents.some((e) => e.type === 'resumed')).toBe(true);
    }
  });
});
