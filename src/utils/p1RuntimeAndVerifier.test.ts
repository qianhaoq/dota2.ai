import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { buildFactEnvelope } from '../../lib/agent/review/factEnvelope.js';
import { verifyText } from '../../lib/agent/review/verify.js';
import { canRetryOnFallback, createFailover } from '../../lib/agent/failover.js';
import { createHttpAdmitter } from '../../lib/agent/httpAdmit.js';
import { createSlots } from '../../lib/agent/slots.js';
import { INTERACTIVE_LLM_PROFILE, runVerifiedJsonRound } from '../../lib/agent/verifiedRunner.js';
import { checkedPart, runChat } from '../../lib/agent/chat.js';
import { signReviewContext, verifyReviewContext } from '../../lib/agent/chatManifest.js';
import { createAgentService } from '../../lib/agent/service.js';
import { runAdvisor } from '../../lib/patch/advisor.js';
import { patchDiff } from '../../lib/patch/tools.js';
import { createPatchRouter } from '../../lib/patch/router.js';
import { inspectPlayerDiagnosis, sanitizeAskAnswer, sanitizePlayerDiagnosis, collectDossierFacts } from '../../lib/agent/playerReview/verify.js';
import { runPlayerCoach } from '../../lib/agent/playerReview/run.js';
import { applyTranslation } from '../../lib/agent/review/translate.js';

const express = createRequire(import.meta.url)('express');
const trace = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

describe('P1: Unified Agent Runtime, Single Scoped Verifier & Full-Surface Latency', () => {
  it('compares patch_diff item recipe components as order-independent multisets (PR #699 P2)', () => {
    const bkb: any = patchDiff({ item: 'black_king_bar', from: '7.40', to: '7.42a' }, { lang: 'en' });
    expect(bkb.error).toBeUndefined();
    expect(bkb.changes.some((c: any) => c.field === 'components')).toBe(false);
  });

  it('forwards INTERACTIVE_LLM_PROFILE (thinking: disabled, reasoningEffort: low) on Chat, Patch Advisor, and Team Audit', async () => {
    const chatSeen: any[] = [];
    await runChat({
      complete: async (o: any) => {
        chatSeen.push(o);
        return { text: 'You played Beastmaster in this game.' };
      },
      trace,
      hero: 'beastmaster',
      lang: 'en',
      question: 'Who did I play?',
    });
    expect(chatSeen[0].extraBody).toEqual(INTERACTIVE_LLM_PROFILE.extraBody);
    expect(chatSeen[0].reasoningEffort).toBe('low');

    const advisorSeen: any[] = [];
    await runAdvisor({
      complete: async (o: any) => {
        advisorSeen.push(o);
        return { text: 'Patch 7.42a is live.' };
      },
      lang: 'en',
      question: 'What patch?',
    });
    expect(advisorSeen[0].extraBody).toEqual(INTERACTIVE_LLM_PROFILE.extraBody);
    expect(advisorSeen[0].reasoningEffort).toBe('low');

    const jsonSeen: any[] = [];
    await runVerifiedJsonRound({
      complete: async (o: any) => {
        jsonSeen.push(o);
        return { text: '{"ok":true}' };
      },
      system: 'sys',
      messages: [{ role: 'user', content: 'hi' }],
      parse: (s: string) => JSON.parse(s),
      inspect: () => [],
      buildRepairMessage: () => 'fix',
    });
    expect(jsonSeen[0].extraBody).toEqual(INTERACTIVE_LLM_PROFILE.extraBody);
    expect(jsonSeen[0].reasoningEffort).toBe('low');
  });

  it('extends canRetryOnFallback to pre-output 5xx/429/llmTimeout and syncs cross-instance dailyBudget.store', async () => {
    const healthyEngine = { usable: () => true };
    expect(canRetryOnFallback(healthyEngine, Object.assign(new Error('503'), { status: 503 }))).toBe(true);
    expect(canRetryOnFallback(healthyEngine, Object.assign(new Error('429'), { status: 429 }))).toBe(true);
    expect(canRetryOnFallback(healthyEngine, Object.assign(new Error('stall'), { llmTimeout: true }))).toBe(true);
    // Never retry after streaming text to the reader or after outer abort.
    expect(canRetryOnFallback(healthyEngine, Object.assign(new Error('503'), { status: 503 }), { shown: true })).toBe(false);
    const ac = new AbortController();
    ac.abort();
    expect(canRetryOnFallback(healthyEngine, Object.assign(new Error('503'), { status: 503 }), { signal: ac.signal })).toBe(false);

    let sharedUsd = 0;
    const budgetStore = {
      get: async () => sharedUsd,
      snapshot: () => sharedUsd,
      add: async (_day: string, usd: number) => { sharedUsd += usd; },
    };
    const primary = vi.fn(async () => ({ text: 'p', usage: { input: 500_000, output: 100_000 } }));
    const fallback = vi.fn(async () => ({ text: 'fb' }));
    const fo = createFailover({
      engines: [
        { name: 'gemini', complete: primary, dailyBudget: { capUsd: 5, inputPerMillionUsd: 3, outputPerMillionUsd: 15, store: budgetStore } },
        { name: 'deepseek', complete: fallback },
      ],
      now: () => Date.UTC(2026, 11, 9, 3, 0, 0),
    });
    // Another instance already spent $6 today -> first call shifts cleanly to fallback without calling primary!
    sharedUsd = 6;
    const reply = await fo.complete({ system: 's', messages: [{ role: 'user', content: 'hi' }], tools: [] });
    expect(reply.engine).toBe('deepseek');
    expect(primary).not.toHaveBeenCalled();
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it('strips residual unverified hard-fact sentences in Match Chat / Patch Advisor while transparently reporting unverified tokens', async () => {
    // Mixed answer: 1 verified sentence + 1 hallucinated sentence -> keeps clean sentence, strips hallucination!
    const mixed: any = await runChat({
      complete: async () => ({ text: 'You played Beastmaster in this match. At 19:19 you lost 99999 gold.' }),
      trace,
      hero: 'beastmaster',
      lang: 'en',
      question: 'Summary?',
    });
    expect(mixed.status).toBe('ok');
    expect(mixed.omitted_unverified).toBe(true);
    expect(mixed.text).toContain('Beastmaster');
    expect(mixed.text).not.toContain('99999');
    expect(mixed.text).not.toContain('19:19');
    expect(mixed.unverified).toEqual([{ kind: 'time', text: '19:19' }, { kind: 'number', text: '99999' }]);

    // Pure hallucination reply -> replaces text with honest localized disclosure (never shipping 99999 in text!)
    const pureBad: any = await runChat({
      complete: async () => ({ text: 'At 19:19 you lost 99999 gold.' }),
      trace,
      hero: 'beastmaster',
      lang: 'en',
      question: 'Summary?',
    });
    expect(pureBad.status).toBe('ok');
    expect(pureBad.omitted_unverified).toBe(true);
    expect(pureBad.text).not.toContain('99999');
    expect(pureBad.text).not.toContain('19:19');
    expect(pureBad.unverified).toEqual([{ kind: 'time', text: '19:19' }, { kind: 'number', text: '99999' }]);
  });

  it('shares modelDown circuit breaker and unified httpAdmit across chat and patch advisor', async () => {
    const localSlot = createSlots({ limit: 2, windowMs: 60_000 });
    const asyncDaily = {
      isAsync: true,
      check: async () => ({ ok: true }),
      tryConsume: async () => ({ ok: false, retryAfterSec: 120 }),
    };
    const admit = createHttpAdmitter({ llm: null });
    const refused = await admit({}, [
      [localSlot, 'caller-1', 'caller'],
      [asyncDaily, 'all', 'daily'],
    ]);
    expect(refused?.status).toBe(503);
    // Local slot was atomically rolled back after async daily refusal!
    expect(localSlot.tryConsume('caller-1').ok).toBe(true);
    expect(localSlot.tryConsume('caller-1').ok).toBe(true);

    // Shared modelDown written by service.chat() immediately pauses /api/patch/chat too.
    const sharedDown = new Map<string, any>();
    const oocErr = Object.assign(new Error('no credit'), { status: 402 });
    const failingEngine = { complete: async () => { throw oocErr; }, usable: () => false };
    const svc = createAgentService({
      traces: { get: async () => trace },
      models: { 'deepseek-flash': failingEngine },
      defaultModel: 'deepseek-flash',
      modelDown: sharedDown,
    });
    await expect(svc.chat({ matchId: '9100904020', hero: 'beastmaster', lang: 'en', question: 'hi', history: [] })).rejects.toThrow('no credit');
    expect(sharedDown.has('deepseek-flash')).toBe(true);

    const app = express();
    app.use(express.json());
    app.use(createPatchRouter({
      engine: failingEngine,
      modelDown: sharedDown,
      modelKey: 'deepseek-flash',
      resolveClientIp: () => '127.0.0.1',
    }));
    const server = app.listen(0);
    const port = (server.address() as AddressInfo).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/patch/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lang: 'en', question: 'What changed?' }),
      });
      expect(res.status).toBe(503);
    } finally {
      server.close();
    }
  });

  it('verifies HMAC-signed BYOK review context in Match Chat without trusting forged client reviews', async () => {
    const secret = 'test-manifest-secret-at-least-32-chars!!';
    const review = {
      verdict: 'You stunned Phantom Assassin for 3.4 s at 27:27.',
      findings: [{ title: 'Roar', claim: '27:27 stopped her BKB.', evidence: [{ clock: '27:27', fact: '3.4 s stun.' }] }],
    };
    const sig = signReviewContext({
      matchId: '9100904020',
      hero: 'beastmaster',
      sourceMode: 'replay',
      checkedReview: checkedPart(review),
      secret,
    })!;
    expect(verifyReviewContext(sig, {
      matchId: '9100904020',
      hero: 'beastmaster',
      sourceMode: 'replay',
      checkedReview: checkedPart(review),
      secret,
    })).toBe(true);
    // Cross-hero or tampered review fails verification
    expect(verifyReviewContext(sig, {
      matchId: '9100904020',
      hero: 'axe',
      sourceMode: 'replay',
      checkedReview: checkedPart(review),
      secret,
    })).toBe(false);
    expect(verifyReviewContext(sig, {
      matchId: '9100904020',
      hero: 'beastmaster',
      sourceMode: 'replay',
      checkedReview: checkedPart({ ...review, verdict: 'You had 99999 gold.' }),
      secret,
    })).toBe(false);

    const svc = createAgentService({
      traces: { get: async () => trace },
      manifestSecret: secret,
    });
    // Valid BYOK review signature backs the 3.4 s stat without re-calling ability_audit
    const ok: any = await svc.chat({
      matchId: '9100904020',
      hero: 'beastmaster',
      lang: 'en',
      question: 'How long did the 27:27 stun last?',
      history: [],
      byokComplete: async () => ({ text: 'At 27:27 you stunned Phantom Assassin for 3.4 s.' }),
      byokReview: review,
      byokReviewSig: sig,
    });
    expect(ok.status).toBe('ok');
    expect(ok.unverified).toEqual([]);
    expect(ok.text).toContain('3.4 s');

    // Forged signature is ignored (3.4 s is unverified because no tool was called)
    const forged: any = await svc.chat({
      matchId: '9100904020',
      hero: 'beastmaster',
      lang: 'en',
      question: 'How long did the 27:27 stun last?',
      history: [],
      byokComplete: async () => ({ text: 'At 27:27 you stunned Phantom Assassin for 3.4 s.' }),
      byokReview: review,
      byokReviewSig: 'r1.9999999999.forgedsig',
    });
    expect(forged.unverified.length).toBeGreaterThan(0);
  });

  it('enforces per-match evidence scoping, distanceRulerAdvice, nameHeroes, bounded repair tools, and turn_manifest in Player Coach', async () => {
    const dossier: any = {
      scope: 'standard',
      overview: { analyzed_games: 2, wins: 1, losses: 1, data_depth: 'summary_only', primary_role: 'core' },
      valid_refs: ['player:overview', 'match:100000001', 'match:100000001:deaths', 'match:100000002', 'match:100000002:deaths'],
      matches: [
        { match_id: 100000001, hero: 'axe', en: 'Axe', zh: '斧王', won: false, kills: 2, deaths: 11, assists: 4, kda: '2/11/4', gpm: 410, duration_min: 34 },
        { match_id: 100000002, hero: 'sven', en: 'Sven', zh: '斯温', won: true, kills: 12, deaths: 2, assists: 8, kda: '12/2/8', gpm: 760, duration_min: 38 },
      ],
    };

    // 1. Cross-match evidence contamination: citing ONLY match:100000001:deaths with match 2's 760 GPM is rejected!
    const badCrossMatch = {
      verdict: 'You went 1W-1L across 2 games.',
      root_causes: [{
        title: 'Early deaths',
        claim: 'In match 100000001 you had 11 deaths.',
        evidence: [
          { refs: ['match:100000001:deaths'], match_ids: [100000001], fact: 'Match 100000001 had 760 GPM.' },
          { refs: ['match:100000001:deaths'], match_ids: [100000001], fact: 'Match 100000001 had 11 deaths and 410 GPM.' },
        ],
        fix: {
          when: 'When no allies are within 1200 units.',
          do: 'Back up before showing on dire_top_lane against phantom_assassin.',
          why: 'Avoid solo pickoffs.',
        },
      }],
      win_playbook: [{
        stage: 'teamfight',
        title: 'Fight with allies',
        when: 'Before jumping phantom_assassin on dire_top_lane.',
        do: 'Wait for your support.',
        why: 'Keeps deaths down.',
      }],
      working_strengths: [],
      priority_matches: [{ match_id: 100000001, hero: 'Axe', why: '11 deaths.' }],
      blind_spots: ['No vision data.'],
    };

    const probs = inspectPlayerDiagnosis(badCrossMatch, dossier, 'en', []);
    expect(probs.some((p: any) => p.where === 'root_causes[0].evidence[0].fact' && p.kind === 'unsupported_number' && p.text === '760')).toBe(true);
    expect(probs.some((p: any) => p.where === 'root_causes[0].evidence[1].fact')).toBe(false);
    expect(probs.some((p: any) => p.where === 'root_causes[0].fix.when' && p.kind === 'advice_ruler')).toBe(true);

    // 2. nameHeroes post-processing replaces raw slugs (`phantom_assassin`, `dire_top_lane`) in sanitized prose & ask answers!
    const sanitized = sanitizePlayerDiagnosis(badCrossMatch, dossier, 'en', []);
    expect(sanitized.win_playbook[0].when).toContain('Phantom Assassin');
    expect(sanitized.win_playbook[0].when).not.toContain('phantom_assassin');
    expect(sanitized.win_playbook[0].when).not.toContain('dire_top_lane');

    const askFacts = collectDossierFacts(dossier, []);
    const askClean = sanitizeAskAnswer('Watch out for phantom_assassin on dire_top_lane.', askFacts, 'en');
    expect(askClean.ok).toBe(true);
    expect(askClean.text).toContain('Phantom Assassin');
    expect(askClean.text).not.toContain('phantom_assassin');

    // 3. Bounded lookup tools during Player Coach diagnosis repair round (calls hero_playbook_reference during repair!)
    let callIdx = 0;
    const repairedRes: any = await runPlayerCoach({
      complete: async () => {
        callIdx += 1;
        if (callIdx === 1) {
          return {
            toolCalls: [{
              id: 'sub1',
              name: 'submit_player_review',
              args: {
                ...badCrossMatch,
                root_causes: [{
                  ...badCrossMatch.root_causes[0],
                  evidence: [{ refs: ['match:100000001:deaths'], match_ids: [100000001], fact: 'Match 100000001 had 9999 GPM.' }],
                  fix: { when: 'When waves push in.', do: 'Buy BKB.', why: 'Need survival.' },
                }],
              },
            }],
          };
        }
        if (callIdx === 2) {
          // Repair round uses a bounded lookup tool!
          return { toolCalls: [{ id: 'ref1', name: 'hero_playbook_reference', args: { hero: 'axe', pos: 3 } }] };
        }
        return {
          toolCalls: [{
            id: 'sub2',
            name: 'submit_player_review',
            args: {
              ...badCrossMatch,
              root_causes: [{
                ...badCrossMatch.root_causes[0],
                evidence: [{ refs: ['match:100000001:deaths'], match_ids: [100000001], fact: 'Match 100000001 had 11 deaths and 410 GPM.' }],
                fix: { when: 'When waves push in.', do: 'Buy BKB.', why: 'Need survival.' },
              }],
            },
          }],
        };
      },
      dossier,
      mode: 'diagnosis',
      lang: 'en',
    });
    expect(repairedRes.status).toBe('ok');
    expect(repairedRes.verification.repaired).toBe(true);
    expect(repairedRes.tool_calls).toBe(1);

    // 4. Multi-turn HMAC turn_manifest in Player Coach `ask` replays prior hero_playbook_reference deterministically!
    const secret = 'player-coach-manifest-secret-32chars!';
    let askStep = 0;
    const t1: any = await runPlayerCoach({
      complete: async () => {
        askStep += 1;
        if (askStep === 1) return { toolCalls: [{ id: 'kb1', name: 'hero_playbook_reference', args: { hero: 'sven' } }] };
        return { text: 'In the current patch, Sven Warcry Shard barrier went from 300 to 350.' };
      },
      dossier,
      mode: 'ask',
      lang: 'en',
      question: 'What changed on Sven?',
      manifestSecret: secret,
    });
    expect(t1.status).toBe('ok');
    expect(t1.turn_manifest).toMatch(/^v1\./);

    // Turn 2 cites 300 and 350 WITHOUT calling any tool — verified via replayed turn_manifest!
    const t2: any = await runPlayerCoach({
      complete: async () => ({ text: 'Yes, Sven Warcry Shard barrier moved from 300 to 350.' }),
      dossier,
      mode: 'ask',
      lang: 'en',
      question: 'Confirm those barrier numbers?',
      history: [{ q: 'What changed on Sven?', a: t1.text, turn_manifest: t1.turn_manifest }],
      manifestSecret: secret,
    });
    expect(t2.status).toBe('ok');
    expect(t2.replayed_tool_calls).toBe(1);
    expect(t2.text).toContain('350');
  });

  it('softens translate.js zh English-loanword cliff while still rejecting untranslated English prose', () => {
    const base = {
      schema: 'dota2.ai/deep-review@1',
      prompt_version: 153,
      match_id: 9100904020,
      hero: 'beastmaster',
      lang: 'en',
      verdict: 'Primal Roar was not saved for Phantom Assassin.',
      highlights: [],
      findings: [{
        title: 'Roar target',
        claim: 'At 27:27 you stunned Phantom Assassin for 3.4 s.',
        actions: [{ when: 'When she pops BKB', do: 'Hold Roar for her.', why: 'Pierces debuff immunity.' }],
        evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 stunned 3.4 s.' }],
      }],
      blind_spots: ['No vision data.'],
      game_plan: {
        main_reason: 'your_play',
        why: '27:27 stunned 3.4 s.',
        tempo_check: [
          { phase: 'mid', should: 'Hold Roar.', actual: '27:27 stunned 3.4 s.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 stunned 3.4 s.' }] },
          { phase: 'late', should: 'Save Roar.', actual: '27:27 stunned 3.4 s.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 stunned 3.4 s.' }] },
        ],
        evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 stunned 3.4 s.' }],
      },
    };
    const sources = [{ ref: 'cast:beastmaster:primal_roar:6', t: 1647, clock: '27:27', target_stunned_seconds: 3.4 }];
    // 1 incidental gaming borrowing ("Pickoff") inside fluent Chinese prose should NOT throw away the whole translation!
    const mildZh = {
      verdict: '这把抓 Pickoff 时没把原始咆哮留给幻影刺客。',
      highlights: [],
      findings: [{
        title: '咆哮目标选择',
        claim: '27:27 你将幻影刺客定住 3.4 秒。',
        actions: [{ when: '她开黑皇杖时', do: '把咆哮留给她。', why: '原始咆哮无视减益免疫。' }],
        evidence: ['27:27 定住 3.4 秒。'],
      }],
      blind_spots: ['录像不含视野数据。'],
      game_plan: {
        why: '27:27 定住 3.4 秒。',
        tempo_check: [
          { should: '留大招。', actual: '27:27 定住 3.4 秒。', evidence: ['27:27 定住 3.4 秒。'] },
          { should: '后期留大。', actual: '27:27 定住 3.4 秒。', evidence: ['27:27 定住 3.4 秒。'] },
        ],
        evidence: ['27:27 定住 3.4 秒。'],
      },
    };
    expect(applyTranslation(base, mildZh, 'zh', { sources })).not.toBeNull();

    // Real untranslated English sentence (>= 4 non-loanword English words) in a zh field is STILL strictly rejected!
    const leakedZh = {
      ...mildZh,
      verdict: '这一波 Primal Roar was completely wasted before the real teamfight started.',
    };
    expect(applyTranslation(base, leakedZh, 'zh', { sources })).toBeNull();
  });

  it('supports optional compare_hero perspective lens in economy_and_tempo and fight_report', () => {
    const econTool: any = AGENT_TOOLS.find((t: any) => t.name === 'economy_and_tempo')!;
    // On an older trace/scoreboard without per-minute gold or net_worth, money & stretches stay null (unknown != false)
    // while first_big_items still loads patch item costs automatically.
    const econBlank: any = econTool.run(
      trace,
      { hero: 'beastmaster', sections: ['farm'], compare_hero: 'phantom_assassin' },
      { match, perspective: 'beastmaster', lang: 'en' },
    );
    expect(econBlank.compare_hero).toBeTruthy();
    expect(econBlank.compare_hero.hero).toBe('phantom_assassin');
    expect(econBlank.compare_hero.side).toBe('enemy');
    expect(econBlank.compare_hero.money).toBeNull();
    expect(econBlank.compare_hero.stretches).toBeNull();
    expect(Array.isArray(econBlank.compare_hero.first_big_items)).toBe(true);
    expect(econBlank.compare_hero.first_big_items.length).toBeGreaterThan(0);

    // When per-minute gold is present in match data, compare_hero returns real stretch gains.
    const matchWithGold = {
      ...match,
      players: match.players.map((p: any) => ({
        ...p,
        gold_t: Array.from({ length: 45 }, (_, m) => m * (p.hero_id === 44 ? 520 : 400)),
      })),
    };
    const econ: any = econTool.run(
      trace,
      { hero: 'beastmaster', sections: ['farm'], compare_hero: 'phantom_assassin' },
      { match: matchWithGold, perspective: 'beastmaster', lang: 'en' },
    );
    expect(econ.compare_hero.money).toBe('match_data_gold_earned');
    expect(Array.isArray(econ.compare_hero.stretches)).toBe(true);
    expect(econ.compare_hero.stretches.length).toBeGreaterThan(0);
    expect(econ.compare_hero.stretches[0].gained).toBe(5200);
    // Regression (PR #700 Codex P1/P2): compare_hero preserves item-level refs & summary scope so
    // item clocks bind strictly to resolvable `item:<hero>:<item>` records, never to `farm:<hero>`.
    const firstItem = econBlank.compare_hero.first_big_items[0];
    expect(econBlank.compare_hero.ref_scope).toBe('summary');
    expect(firstItem?.ref).toMatch(/^item:phantom_assassin:/);
    expect(typeof firstItem?.first_held).toBe('string');
    const resolvedItem: any = resolveRef(trace, firstItem.ref, { hero: 'beastmaster', lang: 'en', match });
    expect(resolvedItem?.record?.first_held?.clock).toBe(firstItem.first_held);
    const envelope = buildFactEnvelope([{ tool: 'economy_and_tempo', ...econBlank }]);
    expect(envelope.refs.get('farm:phantom_assassin')?.scope).toBe('summary');
    expect(envelope.refs.get(firstItem.ref)?.scope).toBe('record');
    const itemSec = Math.floor(firstItem.t);
    expect(envelope.refs.get('farm:phantom_assassin')?.times.has(itemSec)).toBe(false);
    expect(envelope.refs.get(firstItem.ref)?.times.has(itemSec)).toBe(true);
    const verifiedCmp = verifyText(
      `Phantom Assassin completed her first big item at ${firstItem.first_held}.`,
      [{ tool: 'economy_and_tempo', ...econBlank }],
    );
    expect(verifiedCmp.ok).toBe(true);

    const fightTool: any = AGENT_TOOLS.find((t: any) => t.name === 'fight_report')!;
    const fights: any = fightTool.run(
      trace,
      { hero: 'beastmaster', compare_hero: 'phantom_assassin' },
      { match, perspective: 'beastmaster', lang: 'en' },
    );
    expect(fights.compare_hero).toBeTruthy();
    expect(fights.compare_hero.ref_scope).toBe('summary');
    expect(fights.compare_hero.hero).toBe('phantom_assassin');
    expect(fights.compare_hero.side).toBe('enemy');
    expect(typeof fights.compare_hero.fights_joined).toBe('number');
    // Regression (PR #700 Codex P1): resolved `fights:<hero>` summary must substantiate survived/death totals.
    const resolvedFights: any = resolveRef(trace, 'fights:phantom_assassin', { hero: 'beastmaster', lang: 'en', match });
    expect(resolvedFights?.record?.fights_i_survived).toBe(fights.compare_hero.fights_survived);
    expect(resolvedFights?.record?.my_deaths_in_fights).toBe(fights.compare_hero.deaths_in_fights);

    // Unknown compare_hero reports an explicit gap instead of crashing
    const badCmp: any = fightTool.run(
      trace,
      { hero: 'beastmaster', compare_hero: 'not_in_match_hero' },
      { match, perspective: 'beastmaster', lang: 'en' },
    );
    expect(badCmp.compare_hero).toBeUndefined();
    expect(badCmp.gaps).toContainEqual({ topic: 'compare_hero', reason: 'unknown_compare_hero' });
  });

  it('refunds admitted daily quota when a /api/patch/chat client disconnects during deferred llm.acquire (PR #700 Codex P2)', async () => {
    let releaseAcquire!: () => void;
    let consumed = 0;
    let refunded = 0;
    let advisorCalls = 0;
    const chatCallerDaily = {
      full: () => false,
      tryConsume: () => { consumed += 1; return { ok: true }; },
      retryAfterSec: () => 60,
      refund: () => { refunded += 1; },
    };
    const app = express();
    app.use(express.json());
    app.use(createPatchRouter({
      complete: async () => { advisorCalls += 1; return { text: 'Patch 7.42a.' }; },
      resolveClientIp: () => '127.0.0.1',
      chatCallerDaily,
      llm: {
        acquire: () => new Promise<{ ok: true }>((resolve) => {
          releaseAcquire = () => resolve({ ok: true });
        }),
      },
    }));
    const srv = app.listen(0);
    try {
      const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
      const ac = new AbortController();
      const pending = fetch(`${base}/api/patch/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ question: 'What changed?', lang: 'en', history: [] }),
        signal: ac.signal,
      }).catch(() => null);
      await vi.waitFor(() => expect(typeof releaseAcquire).toBe('function'));
      ac.abort();
      await pending;
      await new Promise((r) => setTimeout(r, 30));
      releaseAcquire();
      await new Promise((r) => setTimeout(r, 30));
      expect(consumed).toBe(1);
      expect(refunded).toBe(1);
      expect(advisorCalls).toBe(0);
    } finally {
      srv.close();
    }
  });
});
