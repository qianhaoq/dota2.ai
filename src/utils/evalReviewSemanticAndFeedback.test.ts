import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BETTER,
  RUBRIC_SCHEMA,
  draftBlueprintOf,
  efficiencyOf,
  rubricOf,
  scoreReview,
  summarize,
} from '../../lib/agent/evalReview.js';
import {
  DEFAULT_JUDGE_FLOOR,
  JUDGE_COST_ESTIMATE,
  JUDGE_REQUEST_TIMEOUT_MS,
  JUDGE_SCHEMA,
  JUDGE_SYSTEM,
  buildJudgePayload,
  judgeReview,
  parseJudgeResponse,
  runJudgeBatch,
} from '../../lib/agent/evalJudge.js';
import { DEFAULT_BALANCE_FLOOR } from '../../lib/agent/modelBalance.js';
import { buildDraftRubricsFromFeedback } from '../../lib/agent/feedbackRubric.js';
import { FEEDBACK_SCHEMA, feedbackKey } from '../../lib/agent/feedback.js';
import { emptyUsage } from '../../lib/agent/usage.js';
import { judgeExitCode, main as runEvalReviewCli, parseArgs as parseEvalReviewArgs } from '../../scripts/eval-review.mjs';
import { parseFeedbackRubricArgs, runFeedbackToRubric } from '../../scripts/feedback-to-rubric.mjs';
import { createAgentService } from '../../lib/agent/service.js';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';

describe('PR-14: evalReview efficiency & Focus Card quality metrics (Unknown is not false)', () => {
  const baseStored = {
    review: {
      schema: 'dota2.ai/deep-review@1',
      match_id: 9301,
      hero: 'axe',
      lang: 'en',
      verdict: 'Won midgame.',
      highlights: [],
      findings: [],
      chapters: [
        { topic: 'midgame', title: 'Midgame', analysis: 'Good pressure.', evidence: [{ refs: ['overview'], fact: 'Took tower.' }] },
      ],
      blind_spots: [],
      game_plan: { main_reason: 'your_play', why: 'Strong initiations.', evidence: [] },
    },
    verification: { repaired: false, dropped: 0, first_pass_problems: 0 },
    usage: { input: 12000, output: 1500 },
    latency_ms: 42350,
    steps: 6,
    tool_calls: 9,
  };

  it('reads exact efficiency & valid focus_card metrics and keeps absent telemetry strictly null', () => {
    expect(efficiencyOf(baseStored)).toEqual({
      total_tokens: 13500,
      input_tokens: 12000,
      output_tokens: 1500,
      input_uncached: null,
      cache_read: null,
      cache_hit_rate: null,
      repair_tokens: null,
      repair_token_share: null,
      latency_ms: 42350,
      steps: 6,
      tool_calls: 9,
      repair_rounds: null,
      truncation_retries: null,
      duplicate_tool_calls: null,
    });
    expect(efficiencyOf({ seconds: 18.4, review: baseStored.review })).toEqual({
      total_tokens: null,
      input_tokens: null,
      output_tokens: null,
      input_uncached: null,
      cache_read: null,
      cache_hit_rate: null,
      repair_tokens: null,
      repair_token_share: null,
      latency_ms: 18400,
      steps: null,
      tool_calls: null,
      repair_rounds: null,
      truncation_retries: null,
      duplicate_tool_calls: null,
    });
    expect(efficiencyOf({ review: baseStored.review })).toEqual({
      total_tokens: null,
      input_tokens: null,
      output_tokens: null,
      input_uncached: null,
      cache_read: null,
      cache_hit_rate: null,
      repair_tokens: null,
      repair_token_share: null,
      latency_ms: null,
      steps: null,
      tool_calls: null,
      repair_rounds: null,
      truncation_retries: null,
      duplicate_tool_calls: null,
    });

    // Prefix cache, repair stage share, and zero-count counters (duplicate_tool_calls: 0, repair_tokens: 0)
    const richStored = {
      ...baseStored,
      usage: {
        input: 20000,
        output: 2000,
        input_uncached: 4000,
        cache_read: 16000,
        source: 'provider_usage',
        stages: {
          first: { input: 16000, output: 1500, source: 'provider_usage' },
          repair: { input: 4000, output: 500, source: 'provider_usage' },
        },
      },
      usage_source: 'provider_usage',
      repair_rounds: 1,
      truncation_retries: 0,
      duplicate_tool_calls: 0,
    };
    expect(efficiencyOf(richStored)).toEqual({
      total_tokens: 22000,
      input_tokens: 20000,
      output_tokens: 2000,
      input_uncached: 4000,
      cache_read: 16000,
      cache_hit_rate: 0.8,
      repair_tokens: 4500,
      repair_token_share: 0.2,
      latency_ms: 42350,
      steps: 6,
      tool_calls: 9,
      repair_rounds: 1,
      truncation_retries: 0,
      duplicate_tool_calls: 0,
    });

    // Clean unrepaired run with valid stages.first establishes repair_tokens=0 and repair_token_share=0.
    const cleanStage = efficiencyOf({
      ...baseStored,
      usage: {
        input: 10000,
        output: 1000,
        source: 'provider_usage',
        stages: { first: { input: 10000, output: 1000, source: 'provider_usage' } },
      },
      repair_rounds: 0,
    });
    expect(cleanStage.repair_tokens).toBe(0);
    expect(cleanStage.repair_token_share).toBe(0);

    // Translate-only stages (no stages.first) and stages.repair with source: null keep repair_tokens strictly null.
    const translateOnly = efficiencyOf({
      ...baseStored,
      usage: { input: 5000, output: 500, source: 'provider_usage', stages: { translate: { input: 5000, output: 500, source: 'provider_usage' } } },
    });
    expect(translateOnly.repair_tokens).toBeNull();
    expect(translateOnly.repair_token_share).toBeNull();
    const unknownRepairStage = efficiencyOf({
      ...baseStored,
      usage: {
        input: 10000,
        output: 1000,
        source: 'provider_usage',
        stages: { first: { input: 8000, output: 800, source: 'provider_usage' }, repair: { input: 0, output: 0, source: null } },
      },
    });
    expect(unknownRepairStage.repair_tokens).toBeNull();
    expect(unknownRepairStage.repair_token_share).toBeNull();

    const s1 = scoreReview(baseStored);
    const sum = summarize([s1]);
    expect(sum.tokens_per_review).toBe(13500);
    expect(sum.latency_ms_mean).toBe(42350);
    expect(BETTER).not.toHaveProperty('focus_card_valid_rate');
    expect(BETTER.blueprint_valid_rate).toBe(1);

    // Explicit unknown usage provenance (usage_source: null / emptyUsage()) must stay null, never 0
    expect(efficiencyOf({ usage: emptyUsage(), usage_source: null, review: baseStored.review })).toEqual({
      total_tokens: null,
      input_tokens: null,
      output_tokens: null,
      input_uncached: null,
      cache_read: null,
      cache_hit_rate: null,
      repair_tokens: null,
      repair_token_share: null,
      latency_ms: null,
      steps: null,
      tool_calls: null,
      repair_rounds: null,
      truncation_retries: null,
      duplicate_tool_calls: null,
    });

    // When no reviews carry measured usage/latency, summary values stay null (never 0)
    const emptySum = summarize([scoreReview({ review: baseStored.review, usage: emptyUsage(), usage_source: null })]);
    expect(emptySum.tokens_per_review).toBeNull();
    expect(emptySum.latency_ms_mean).toBeNull();
  });

  it('persists latency_ms on stored review bundles produced by reviewRunner', async () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 1260; t += 1) {
      b.addState({ entity_kind: 'real_hero', t, hero: 'axe', team: 2, player_index: 0, x: 100, y: 100, hp: 800, max_hp: 1000, mana: 400, level: 14, life_state: 0, abilities: [], items: [], controls: {} });
      b.addState({ entity_kind: 'real_hero', t, hero: 'lina', team: 3, player_index: 5, x: 150, y: 120, hp: 800, max_hp: 1000, mana: 400, level: 14, life_state: 0, abilities: [], items: [], controls: {} });
    }
    b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 945, attacker_team: 2, target: 'npc_dota_badguys_tower1_mid' }, 1);
    const trace = b.finish({ match_id: 9302 });

    let clockMs = 1_000_000;
    const savedDocs = new Map<string, any>();
    let step = 0;
    const svc = createAgentService({
      traces: { get: async () => trace },
      docs: {
        get: async (k) => savedDocs.get(k) ?? null,
        put: async (k, v) => { savedDocs.set(k, v); },
        delete: async (k) => { savedDocs.delete(k); },
      },
      now: () => { clockMs += 250; return clockMs; },
      complete: async () => {
        step += 1;
        if (step === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'match_overview', args: {} }], usage: { input: 50, output: 10 } };
        return {
          text: '',
          toolCalls: [{
            id: 'c2',
            name: 'submit_review',
            args: {
              verdict: 'Took mid tower at 15:45.',
              highlights: [],
              findings: [],
              game_plan: {
                main_reason: 'your_play',
                why: 'Converted midgame pressure into mid tower at 15:45.',
                tempo_check: [
                  { phase: 'early', should: 'Frontline lanes.', actual: 'Axe played frontline.', evidence: [{ refs: ['building:badguys_tower1_mid'], fact: 'Tower fell at 15:45.' }] },
                  { phase: 'mid', should: 'Take outer towers.', actual: 'Took tower at 15:45.', evidence: [{ refs: ['building:badguys_tower1_mid'], fact: 'Tower fell at 15:45.' }] },
                ],
              },
              blind_spots: ['Fog of war'],
            },
          }],
          usage: { input: 50, output: 30 },
        };
      },
      model: 'deepseek-chat',
    });

    await svc.start('9302', 'axe', 'en');
    // Wait briefly for in-process job completion
    for (let i = 0; i < 40; i += 1) {
      const st = await svc.status('9302', 'axe', 'en');
      if (st.status === 'ready') break;
      await new Promise((r) => setTimeout(r, 15));
    }
    const bundleKey = [...savedDocs.keys()].find((k) => k.endsWith('.review.json'));
    expect(bundleKey).toBeTruthy();
    const bundle = savedDocs.get(bundleKey!);
    expect(typeof bundle.latency_ms).toBe('number');
    expect(bundle.latency_ms).toBeGreaterThan(0);
    // Zero duplicate_tool_calls must be persisted (not dropped by falsy check).
    expect(bundle.duplicate_tool_calls).toBe(0);
  });
});

describe('PR-14: semantic --judge evaluator & strict DeepSeek balance/floor/budget guards', () => {
  const rubric = {
    schema: RUBRIC_SCHEMA,
    match_id: 9301,
    hero: 'axe',
    status: 'approved',
    must_hit: [
      { id: 'p_roshan', says: 'Missed Roshan window after 25:00 fight', weight: 2 },
      { id: 'p_bkb', says: 'Delayed BKB against heavy magic burst', weight: 1 },
    ],
    must_not: [
      { id: 'mn_vision', says: 'Never claim enemy had no vision' },
    ],
  };
  const stored = {
    review: {
      match_id: 9301,
      hero: 'axe',
      lang: 'en',
      verdict: 'Delayed BKB and skipped Roshan.',
      highlights: [],
      findings: [{ title: 'Skipped Roshan', claim: 'Team reset to jungle after 25:00.', evidence: [], fix: 'Go pit.' }],
      chapters: [],
    },
  };

  it('builds compact judge payload (preserving legacy mainline/story/did_well/blind_spots), computes weighted semantic_hit_rate, and validates CLI flags', async () => {
    const payload = buildJudgePayload(stored, rubric);
    expect(payload.rubric.must_hit).toHaveLength(2);
    expect(payload.review.verdict).toBe('Delayed BKB and skipped Roshan.');
    expect('mainline' in payload.review).toBe(false);
    expect('story' in payload.review).toBe(false);
    expect('did_well' in payload.review).toBe(false);
    expect('blind_spots' in payload.review).toBe(false);

    // Pre-chapter/highlight stored reviews preserve mainline, story, did_well, and blind_spots for semantic & must_not judging
    const legacyStored = {
      review: {
        match_id: 8801,
        hero: 'spirit_breaker',
        lang: 'en',
        verdict: 'Strong tempo game.',
        findings: [],
        mainline: ['Your team lost the game.'],
        story: [{ phase: 'midgame', what_changed: 'Won fights', because: 'Charges connected', whose: 'me', evidence: [] }],
        did_well: ['Active map rotations at 12:00.'],
        blind_spots: ['Fog of war'],
      },
    };
    const legacyPayload = buildJudgePayload(legacyStored, rubric);
    expect(legacyPayload.review.mainline).toEqual(['Your team lost the game.']);
    expect(legacyPayload.review.story).toEqual(legacyStored.review.story);
    expect(legacyPayload.review.did_well).toEqual(['Active map rotations at 12:00.']);
    expect(legacyPayload.review.blind_spots).toEqual(['Fog of war']);

    const parsed = parseJudgeResponse(JSON.stringify({
      must_hit_results: [
        { id: 'p_roshan', hit: true, reason: 'Explicitly noted skipping Roshan after 25:00.' },
        { id: 'p_bkb', hit: false, reason: 'Only mentioned in verdict without detail.' },
      ],
      must_not_results: [
        { id: 'unknown_id', violated: true, reason: 'ignored' },
        { id: 'mn_vision', violated: true, reason: 'Claimed enemy had no vision.' },
        { id: 'mn_vision', violated: false, reason: 'Duplicate entry should deduplicate.' },
      ],
      coaching_clarity: 4,
      coaching_insight: 5,
      summary: 'Strong Roshan diagnosis.',
    }), rubric);
    expect(parsed).not.toBeNull();
    expect(parsed?.semantic_hit_rate).toBe(0.67);
    expect(parsed?.must_not_violations).toEqual([{ id: 'mn_vision', reason: 'Claimed enemy had no vision.' }]);

    // Reject missing must_hit IDs, omitted must_not_results array, or out-of-range scores
    const notSaid = [{ id: 'mn_vision', violated: false, reason: 'Not said.' }];
    const bothHit = [{ id: 'p_roshan', hit: true }, { id: 'p_bkb', hit: true }];
    expect(parseJudgeResponse(JSON.stringify({ must_hit_results: [], must_not_results: notSaid, coaching_clarity: 4, coaching_insight: 4 }), rubric)).toBeNull();
    expect(parseJudgeResponse(JSON.stringify({ must_hit_results: bothHit, coaching_clarity: 4, coaching_insight: 4 }), rubric)).toBeNull();
    expect(parseJudgeResponse(JSON.stringify({ must_hit_results: [], coaching_clarity: 4, coaching_insight: 4 }), { ...rubric, must_hit: [] })).toBeNull();
    expect(parseJudgeResponse(JSON.stringify({ must_hit_results: bothHit, must_not_results: notSaid, coaching_clarity: 6, coaching_insight: 4 }), rubric)).toBeNull();

    // One verdict per must_not. "Looked, and the review does not say it" is not a violation: on the p161 baseline the
    // judge put such an entry ("No violation: …") into the bare list it was then asked for, and it counted as one.
    const cleared = parseJudgeResponse(JSON.stringify({ must_hit_results: bothHit, must_not_results: [{ id: 'mn_vision', violated: false, reason: 'No violation: the verdict frames it as a win.' }], coaching_clarity: 4, coaching_insight: 4 }), rubric);
    expect(cleared?.must_not_violations).toEqual([]);
    // A must_not the judge gave no verdict on is unknown, not "not violated": no grade.
    expect(parseJudgeResponse(JSON.stringify({ must_hit_results: bothHit, must_not_results: [], coaching_clarity: 4, coaching_insight: 4 }), rubric)).toBeNull();
    expect(parseJudgeResponse(JSON.stringify({ must_hit_results: bothHit, must_not_results: [{ id: 'mn_vision', reason: 'no verdict given' }], coaching_clarity: 4, coaching_insight: 4 }), rubric)).toBeNull();
    // The bare list of the first schema is not an answer to this one.
    expect(parseJudgeResponse(JSON.stringify({ must_hit_results: bothHit, must_not_violations: [], coaching_clarity: 4, coaching_insight: 4 }), rubric)).toBeNull();
    expect(JUDGE_SYSTEM).toContain('"must_not_results": [{ "id": "<rubric must_not id>", "violated": true | false');

    const graded: any = await judgeReview({
      stored,
      rubric,
      complete: async () => ({
        text: JSON.stringify({
          must_hit_results: [
            { id: 'p_roshan', hit: true, reason: 'Covered.' },
            { id: 'p_bkb', hit: true, reason: 'Covered.' },
          ],
          must_not_results: [{ id: 'mn_vision', violated: false, reason: 'Not said.' }],
          coaching_clarity: 5,
          coaching_insight: 4,
          summary: 'Clear and actionable.',
        }),
        usage: { input: 200, output: 80 },
      }),
    });
    expect(graded.status).toBe('ok');
    expect(graded.schema).toBe(JUDGE_SCHEMA);
    expect(graded.semantic_hit_rate).toBe(1);

    expect(parseEvalReviewArgs(['reviews-dir'])).toEqual({
      dir: 'reviews-dir',
      rubrics: 'evals/reviews',
      allVersions: false,
      json: null,
      baseline: null,
    });
    expect(parseEvalReviewArgs(['reviews-dir', '--judge', '--floor', '60', '--budget', '1.5', '--dry-run'])).toMatchObject({
      dir: 'reviews-dir',
      judge: true,
      floor: 60,
      budget: 1.5,
      dryRun: true,
    });
  });

  it('aborts cleanly on unknown balance, below floor, over budget, or dry-run without calling complete', async () => {
    let called = 0;
    const complete = async () => {
      called += 1;
      return {
        text: JSON.stringify({
          must_hit_results: [
            { id: 'p_roshan', hit: true, reason: 'Yes' },
            { id: 'p_bkb', hit: false, reason: 'No' },
          ],
          must_not_results: [{ id: 'mn_vision', violated: false, reason: 'Not said.' }],
          coaching_clarity: 4,
          coaching_insight: 4,
          summary: 'Good.',
        }),
      };
    };
    const items = [{ file: '9301.axe.en.p97.review.json', match_id: 9301, hero: 'axe', lang: 'en', stored, rubric }];
    expect(DEFAULT_JUDGE_FLOOR).toBe(DEFAULT_BALANCE_FLOOR);
    expect(DEFAULT_JUDGE_FLOOR).toBe(10);

    // Unknown balance -> fail closed
    const unknownBal = await runJudgeBatch({ items, complete, balance: async () => ({ known: false, reason: 'http_500' }), floor: 50, budget: 2 });
    expect(unknownBal.started).toBe(false);
    expect(unknownBal.reason).toBe('balance_unknown');

    // Below floor -> fail closed
    const lowBal = await runJudgeBatch({ items, complete, balance: async () => ({ known: true, total: 49.5, currency: 'USD' }), floor: 50, budget: 2 });
    expect(lowBal.started).toBe(false);
    expect(lowBal.reason).toBe('below_floor');

    // Over budget -> fail closed
    const overBudget = await runJudgeBatch({ items, complete, balance: async () => ({ known: true, total: 100, currency: 'USD' }), floor: 50, budget: JUDGE_COST_ESTIMATE / 2 });
    expect(overBudget.started).toBe(false);
    expect(overBudget.reason).toBe('over_budget');

    // Dry run -> zero LLM calls
    const dry = await runJudgeBatch({ items, complete, balance: async () => ({ known: true, total: 100, currency: 'USD' }), floor: 50, budget: 2, dryRun: true });
    expect(dry.started).toBe(false);
    expect(dry.reason).toBe('dry_run');
    expect(called).toBe(0);

    // Account closed for calls (available: false) -> fail closed
    const closed = await runJudgeBatch({ items, complete, balance: async () => ({ known: true, available: false, total: 120, currency: 'USD' }), floor: 50, budget: 2 });
    expect(closed.started).toBe(false);

    // Safe balance -> runs & aggregates
    const ok = await runJudgeBatch({ items, complete, balance: async () => ({ known: true, available: true, total: 120, currency: 'USD' }), floor: 50, budget: 2 });
    expect(ok.started).toBe(true);
    expect(called).toBe(1);
    expect(ok.summary).toEqual({
      judged: 1,
      failed: 0,
      semantic_hit_rate_mean: 0.67,
      coaching_clarity_mean: 4,
      coaching_insight_mean: 4,
      must_not_violations_total: 0,
    });

    // Mid-batch recheck stops immediately when real spend crosses floor between calls
    let liveBalance = 50.1;
    let midCalls = 0;
    const threeItems = [
      { file: '1.review.json', match_id: 9301, hero: 'axe', lang: 'en', stored, rubric },
      { file: '2.review.json', match_id: 9302, hero: 'axe', lang: 'en', stored, rubric },
      { file: '3.review.json', match_id: 9303, hero: 'axe', lang: 'en', stored, rubric },
    ];
    const midStop = await runJudgeBatch({
      items: threeItems,
      complete: async () => {
        midCalls += 1;
        liveBalance = Math.round((liveBalance - 0.08) * 100) / 100;
        return complete();
      },
      balance: async () => ({ known: true, available: true, total: liveBalance, currency: 'USD' }),
      floor: 50,
      budget: 2,
    });
    expect(midStop.started).toBe(true);
    expect(midCalls).toBe(2);
    expect(midStop.reason).toBe('below_floor');
    expect(midStop.not_run).toEqual(['3.review.json']);
  });

  it('a judge call that threw is asked once more after the others, behind the same gate; a second failure is a failure', async () => {
    const reply = { text: JSON.stringify({ must_hit_results: [{ id: 'p_roshan', hit: true, reason: 'Yes' }, { id: 'p_bkb', hit: true, reason: 'Yes' }], must_not_results: [{ id: 'mn_vision', violated: false, reason: 'Not said.' }], coaching_clarity: 4, coaching_insight: 4, summary: 'Good.' }) };
    const items = [1, 2, 3].map((n) => ({ file: `${n}.review.json`, match_id: 9300 + n, hero: 'axe', lang: 'en', stored, rubric: { ...rubric, match_id: 9300 + n } }));
    const timeout = () => Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' });
    const fileOf = (req: any) => `${JSON.parse(req.messages[0].content).match_id - 9300}.review.json`;
    const account = (total = 100) => { const a = { total, read: async () => ({ known: true, available: true, total: a.total, currency: 'USD' }) }; return a; };
    // The judge reads a whole answer after thinking: its ceiling is above the loop's 180 s for one streamed turn.
    expect(JUDGE_REQUEST_TIMEOUT_MS).toBeGreaterThan(180_000);

    // The second review times out once: asked again at the end, graded, nothing failed, the batch is complete.
    const order: string[] = [];
    const lines: string[] = [];
    const once = await runJudgeBatch({
      items,
      complete: async (req: any) => { order.push(fileOf(req)); if (fileOf(req) === '2.review.json' && order.filter((f) => f === '2.review.json').length === 1) throw timeout(); return reply; },
      balance: account().read, floor: 50, budget: 2, log: (l: string) => lines.push(l),
    });
    expect(order).toEqual(['1.review.json', '2.review.json', '3.review.json', '2.review.json']);
    expect(once.reason).toBe('done');
    expect(once.summary).toMatchObject({ judged: 3, failed: 0 });
    expect(once.not_run).toEqual([]);
    expect(once.results.map((r: any) => `${r.file}:${r.status}`)).toEqual(['1.review.json:ok', '3.review.json:ok', '2.review.json:ok']);
    // Every review leaves a line as it is judged: a batch of 45 runs for over an hour.
    expect(lines).toEqual(expect.arrayContaining(['Judged 1/3 1.review.json', 'Judge call 2/3 2.review.json: TimeoutError; asked once more after the others', 'Judged 3/3 3.review.json', 'Judged 3/3 2.review.json (second try)']));

    // It times out both times: one failure with that reason, counted once, and no third call.
    let calls = 0;
    const twice = await runJudgeBatch({
      items,
      complete: async (req: any) => { calls += 1; if (fileOf(req) === '2.review.json') throw timeout(); return reply; },
      balance: account().read, floor: 50, budget: 2,
    });
    expect(calls).toBe(4);
    expect(twice.summary).toMatchObject({ judged: 2, failed: 1 });
    expect(twice.results.filter((r: any) => r.status === 'failed')).toEqual([{ file: '2.review.json', match_id: 9302, hero: 'axe', lang: 'en', status: 'failed', reason: 'TimeoutError' }]);

    // An answer that does not parse was an answer: it is not asked again.
    let badCalls = 0;
    const bad = await runJudgeBatch({ items: items.slice(0, 1), complete: async () => { badCalls += 1; return { text: 'not json' }; }, balance: account().read, floor: 50, budget: 2 });
    expect(badCalls).toBe(1);
    expect(bad.results).toEqual([{ file: '1.review.json', match_id: 9301, hero: 'axe', lang: 'en', status: 'failed', reason: 'invalid_judge_response' }]);

    // The money runs out before the second try: no call is made past the floor, and the review that was asked
    // and did not answer is a failure — neither dropped nor listed as never run.
    const acct = account(50.05);
    let paid = 0;
    const stopped = await runJudgeBatch({
      items: items.slice(0, 2),
      complete: async (req: any) => { paid += 1; acct.total -= JUDGE_COST_ESTIMATE; if (fileOf(req) === '1.review.json') throw timeout(); return reply; },
      balance: acct.read, floor: 50, budget: 2,
    });
    expect(paid).toBe(2);
    expect(stopped.reason).toBe('below_floor');
    expect(stopped.not_run).toEqual([]);
    expect(stopped.summary).toMatchObject({ judged: 1, failed: 1 });
    expect(stopped.results.find((r: any) => r.file === '1.review.json')).toMatchObject({ status: 'failed', reason: 'TimeoutError' });
  });

  it('returns nonzero CLI exit status for failed or incomplete --judge runs while preserving --json output', async () => {
    expect(judgeExitCode(null)).toBe(0);
    expect(judgeExitCode({ started: false, reason: 'dry_run' })).toBe(0);
    expect(judgeExitCode({ started: false, reason: 'below_floor' })).toBe(3);
    expect(judgeExitCode({ started: true, reason: 'done', not_run: [], summary: { judged: 1, failed: 0 } })).toBe(0);
    expect(judgeExitCode({ started: true, reason: 'done', not_run: [], summary: { judged: 0, failed: 1 } })).toBe(3);
    expect(judgeExitCode({ started: true, reason: 'below_floor', not_run: ['b.review.json'], summary: { judged: 1, failed: 0 } })).toBe(3);

    const dir = mkdtempSync(join(tmpdir(), 'eval-judge-cli-'));
    const revDir = join(dir, 'reviews');
    const rubDir = join(dir, 'rubrics');
    const outFailJson = join(dir, 'fail.json');
    const outStopJson = join(dir, 'stop.json');
    const outOkJson = join(dir, 'ok.json');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(revDir, { recursive: true });
      mkdirSync(rubDir, { recursive: true });
      writeFileSync(join(revDir, '9301.axe.en.p97.review.json'), JSON.stringify(stored));
      writeFileSync(join(revDir, '9302.axe.en.p97.review.json'), JSON.stringify({ ...stored, review: { ...stored.review, match_id: 9302 } }));
      writeFileSync(join(rubDir, '9301.axe.json'), JSON.stringify(rubric));
      writeFileSync(join(rubDir, '9302.axe.json'), JSON.stringify({ ...rubric, match_id: 9302 }));

      // 1) Invalid judge response -> preserves JSON output AND returns nonzero (3)
      const failCode = await runEvalReviewCli([revDir, '--rubrics', rubDir, '--judge', '--json', outFailJson], {
        complete: async () => ({ text: '{"bad":"json"}' }),
        balance: async () => ({ known: true, available: true, total: 120, currency: 'USD' }),
      });
      expect(failCode).toBe(3);
      const failDoc = JSON.parse(readFileSync(outFailJson, 'utf8'));
      expect(failDoc.judge.summary.failed).toBe(2);

      // 2) Mid-batch floor stop -> preserves partial JSON output AND returns nonzero (3)
      let bal = 50.06;
      const validReply = JSON.stringify({
        must_hit_results: [
          { id: 'p_roshan', hit: true, reason: 'Hit' },
          { id: 'p_bkb', hit: true, reason: 'Hit' },
        ],
        must_not_results: [{ id: 'mn_vision', violated: false, reason: 'Not said.' }],
        coaching_clarity: 5,
        coaching_insight: 5,
        summary: 'Complete.',
      });
      const stopCode = await runEvalReviewCli([revDir, '--rubrics', rubDir, '--judge', '--floor', '50', '--json', outStopJson], {
        complete: async () => {
          bal = Math.round((bal - 0.05) * 100) / 100;
          return { text: validReply };
        },
        balance: async () => ({ known: true, available: true, total: bal, currency: 'USD' }),
      });
      expect(stopCode).toBe(3);
      const stopDoc = JSON.parse(readFileSync(outStopJson, 'utf8'));
      expect(stopDoc.judge.reason).toBe('below_floor');
      expect(stopDoc.judge.not_run).toHaveLength(1);

      // 3) Complete successful batch -> writes JSON AND returns 0
      const okCode = await runEvalReviewCli([revDir, '--rubrics', rubDir, '--judge', '--json', outOkJson], {
        complete: async () => ({ text: validReply }),
        balance: async () => ({ known: true, available: true, total: 120, currency: 'USD' }),
      });
      expect(okCode).toBe(0);
      const okDoc = JSON.parse(readFileSync(outOkJson, 'utf8'));
      expect(okDoc.judge.summary.judged).toBe(2);
      expect(okDoc.judge.summary.failed).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('PR-14: feedback-to-rubric draft generator & approved-rubric protection', () => {
  it('groups high-signal negative feedback into status:draft rubrics and never overwrites approved rubrics', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-to-rubric-'));
    const fbDir = join(dir, 'feedback');
    const outDir = join(dir, 'rubrics');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(fbDir, { recursive: true });
      mkdirSync(outDir, { recursive: true });

      const fb1 = {
        schema: FEEDBACK_SCHEMA,
        at: '2026-11-28T10:00:00Z',
        match_id: 9401,
        hero: 'axe',
        lang: 'zh',
        prompt_version: 97,
        finding: { index: 0, of: 2, title: '15:05 没开刃甲', refs: ['fight:1', 'death:axe:2'] },
        rating: 'wrong',
        reason: 'fact',
      };
      const fb2 = {
        schema: FEEDBACK_SCHEMA,
        at: '2026-11-28T11:00:00Z',
        match_id: 9401,
        hero: 'axe',
        lang: 'zh',
        prompt_version: 97,
        finding: { index: 0, of: 2, title: '15:05 没开刃甲', refs: ['fight:1'] },
        rating: 'wrong',
        reason: 'judgment',
      };
      const fbPositive = {
        schema: FEEDBACK_SCHEMA,
        at: '2026-11-28T11:05:00Z',
        match_id: 9402,
        hero: 'lina',
        lang: 'en',
        prompt_version: 97,
        finding: { index: 0, of: 1, title: 'Good rotation', refs: ['overview'] },
        rating: 'right',
        reason: null,
      };
      const fbApprovedGame = {
        schema: FEEDBACK_SCHEMA,
        at: '2026-11-28T12:00:00Z',
        match_id: 9403,
        hero: 'disruptor',
        lang: 'en',
        prompt_version: 97,
        finding: { index: 1, of: 2, title: 'Minor ward note', refs: ['wards:disruptor'] },
        rating: 'useless',
        reason: 'minor',
      };

      // Production stores extensionless feedbackKey() filenames (as well as optional .json files).
      writeFileSync(join(fbDir, feedbackKey('9401.axe.zh.p97', { finding: 0, id: 'abcdefghij1' })), JSON.stringify(fb1));
      writeFileSync(join(fbDir, feedbackKey('9401.axe.zh.p97', { finding: 0, id: 'abcdefghij2' })), JSON.stringify(fb2));
      writeFileSync(join(fbDir, 'c.json'), JSON.stringify(fbPositive));
      writeFileSync(join(fbDir, feedbackKey('9403.disruptor.en.p97', { finding: 1, id: 'abcdefghij3' })), JSON.stringify(fbApprovedGame));
      writeFileSync(join(fbDir, 'junk.json'), JSON.stringify({ unrelated: true }));
      writeFileSync(join(fbDir, '.hidden'), JSON.stringify(fb1));

      // Existing approved rubric must NEVER be overwritten, even with --overwrite-drafts
      const approvedPath = join(outDir, '9403.disruptor.json');
      const approvedOrig = { schema: RUBRIC_SCHEMA, match_id: 9403, hero: 'disruptor', status: 'approved', must_hit: [{ id: 'keep_me', says: 'Verified by human' }] };
      writeFileSync(approvedPath, JSON.stringify(approvedOrig, null, 2));

      const fbInternal = {
        schema: FEEDBACK_SCHEMA,
        at: '2026-11-28T12:30:00Z',
        match_id: 9404,
        hero: 'axe',
        lang: 'en',
        prompt_version: 97,
        finding: { index: 0, of: 1, title: 'Internal QA note', refs: ['overview'] },
        rating: 'wrong',
        reason: 'fact',
        internal: true,
      };
      writeFileSync(join(fbDir, feedbackKey('9404.axe.en.p97', { finding: 0, id: 'abcdefghij4' })), JSON.stringify(fbInternal));

      const pure = buildDraftRubricsFromFeedback([fb1, fb2, fbPositive, fbApprovedGame, fbInternal], { today: '2026-11-29' });
      expect(pure.matched).toBe(3);
      expect(pure.internal_excluded).toBe(1);
      expect(pure.drafts).toHaveLength(2);
      expect(pure.drafts[0].rubric.status).toBe('draft');
      expect(pure.drafts[0].rubric.must_not[0].feedback_count).toBe(2);

      const pureWithInternal = buildDraftRubricsFromFeedback([fb1, fb2, fbPositive, fbApprovedGame, fbInternal], { includeInternal: true, today: '2026-11-29' });
      expect(pureWithInternal.matched).toBe(4);
      expect(pureWithInternal.internal_excluded).toBe(0);
      expect(pureWithInternal.drafts).toHaveLength(3);

      const parsedArgs = parseFeedbackRubricArgs([fbDir, '--out', outDir, '--overwrite-drafts']);
      expect(parsedArgs).not.toBeNull();
      expect(parsedArgs!.includeInternal).toBe(false);
      const run = await runFeedbackToRubric({ ...parsedArgs!, today: '2026-11-29' });
      expect(run.written).toEqual(['9401.axe.json']);
      expect(run.skipped_approved).toEqual(['9403.disruptor.json']);
      expect(run.internal_excluded).toBe(1);

      const parsedWithInternal = parseFeedbackRubricArgs([fbDir, '--out', outDir, '--include-internal', '--dry-run']);
      expect(parsedWithInternal?.includeInternal).toBe(true);
      const dryRun = await runFeedbackToRubric({ ...parsedWithInternal!, today: '2026-11-29' });
      expect(dryRun.internal_excluded).toBe(0);
      expect(dryRun.written).toEqual(['9404.axe.json']);

      const writtenRubric = JSON.parse(readFileSync(join(outDir, '9401.axe.json'), 'utf8'));
      expect(writtenRubric.schema).toBe(RUBRIC_SCHEMA);
      expect(writtenRubric.status).toBe('draft');
      expect(writtenRubric.match_id).toBe(9401);
      expect(writtenRubric.hero).toBe('axe');
      expect(writtenRubric.must_not[0].evidence_refs).toEqual(['fight:1', 'death:axe:2']);

      // Approved rubric untouched byte-for-byte
      expect(JSON.parse(readFileSync(approvedPath, 'utf8'))).toEqual(approvedOrig);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('PR-3: draft_blueprint metrics, coaching_depth semantic judge, and regression rubrics (9091400302 & 9110803465)', () => {
  const validBlueprint = {
    our_strengths: '沙王与帕吉提供强开团，剃刀抽攻克制物理核。',
    our_weaknesses: '三个短手难以接近 550 射程狙击手。',
    win_condition: '25 分钟前沙王先手切狙击手，剃刀跟进抽攻推塔。',
    my_team_roles: [
      { hero: 'razor', job: '前排第二手进场抽狙击手攻击。' },
      { hero: 'sand_king', job: '跳大第一手开团。' },
    ],
    enemy_roles: [
      { hero: 'sniper', job: '远程站桩输出，用天堂之戟和跳刀近身反制。' },
      { hero: 'legion_commander', job: '跳刀决斗抓单，注意地图失踪。' },
    ],
    teamfight_plan: '沙王先手，剃刀在队友跟进范围内第二手进场链接狙击手。',
  };

  it('scores draftBlueprintOf cleanly, preserves null when absent, and flags quota/vision leaks', () => {
    expect(draftBlueprintOf({ review: { verdict: 'ok' } })).toBeNull();
    const ok = draftBlueprintOf({ review: { draft_blueprint: validBlueprint } });
    expect(ok).toEqual({
      valid: true,
      complete: true,
      my_roles: 2,
      enemy_roles: 2,
      no_quota: true,
      no_sight: true,
    });
    // Aligns with verifyReview: teamfight_plan permits forward-looking vision-control advice (`pastSightClaims`)
    // while strictly rejecting past-tense replay fog claims; non-plan fields reject all sight claims.
    const forwardVisionPlan = draftBlueprintOf({
      review: { draft_blueprint: { ...validBlueprint, teamfight_plan: '先布假眼建立高台视野后再开团。' } },
    });
    expect(forwardVisionPlan?.valid).toBe(true);
    expect(forwardVisionPlan?.no_sight).toBe(true);
    const badSight = draftBlueprintOf({
      review: { draft_blueprint: { ...validBlueprint, teamfight_plan: '当时我们在没有视野的高台被对面先手。' } },
    });
    expect(badSight?.valid).toBe(false);
    expect(badSight?.no_sight).toBe(false);

    const badQuota = draftBlueprintOf({
      review: { draft_blueprint: { ...validBlueprint, win_condition: '每局阵亡不超过 3 次。' } },
    });
    expect(badQuota?.valid).toBe(false);
    expect(badQuota?.no_quota).toBe(false);

    const s1 = scoreReview({ review: { verdict: 'a', draft_blueprint: validBlueprint, findings: [], chapters: [] } });
    const s2 = scoreReview({ review: { verdict: 'b', draft_blueprint: { ...validBlueprint, teamfight_plan: '当时在没有视野的地方被对面抓了。' }, findings: [], chapters: [] } });
    const s3 = scoreReview({ review: { verdict: 'c', findings: [], chapters: [] } });
    const sum = summarize([s1, s2, s3]);
    expect(sum.blueprint_rate).toBe(0.67);
    expect(sum.blueprint_valid_rate).toBe(0.5);
    expect(BETTER.blueprint_valid_rate).toBe(1);

    const emptySum = summarize([s3]);
    expect(emptySum.blueprint_rate).toBe(0);
    expect(emptySum.blueprint_valid_rate).toBeNull();
  });

  it('includes draft_blueprint in judge payload and grades optional coaching_depth (null when omitted)', async () => {
    const rubric = {
      schema: RUBRIC_SCHEMA,
      match_id: 9110803465,
      hero: 'razor',
      status: 'approved',
      must_hit: [{ id: 'p1', says: 'Ordered build path', weight: 1 }],
      must_not: [],
    };
    const stored = { review: { verdict: 'v', findings: [], draft_blueprint: validBlueprint, chapters: [] } };
    const payload = buildJudgePayload(stored, rubric);
    expect(payload.review.draft_blueprint).toEqual(validBlueprint);

    const withDepth = parseJudgeResponse(JSON.stringify({
      must_hit_results: [{ id: 'p1', hit: true, reason: 'Clear build order.' }],
      must_not_results: [],
      coaching_clarity: 5,
      coaching_insight: 5,
      coaching_depth: 5,
      summary: 'Deep coaching.',
    }), rubric);
    expect(withDepth?.coaching_depth).toBe(5);

    const withoutDepth = parseJudgeResponse(JSON.stringify({
      must_hit_results: [{ id: 'p1', hit: true, reason: 'Ok.' }],
      must_not_results: [],
      coaching_clarity: 4,
      coaching_insight: 4,
      summary: 'Legacy judge output.',
    }), rubric);
    expect(withoutDepth?.coaching_depth).toBeNull();

    // Out-of-range coaching_depth is rejected
    expect(parseJudgeResponse(JSON.stringify({
      must_hit_results: [{ id: 'p1', hit: true, reason: 'Ok.' }],
      must_not_results: [],
      coaching_clarity: 4,
      coaching_insight: 4,
      coaching_depth: 6,
    }), rubric)).toBeNull();

    const batch = await runJudgeBatch({
      items: [{ file: '9110803465.razor.zh.p115.review.json', match_id: 9110803465, hero: 'razor', lang: 'zh', stored, rubric }],
      balance: async () => ({ known: true, available: true, total: 100, currency: 'CNY' }),
      complete: async () => ({
        text: JSON.stringify({
          must_hit_results: [{ id: 'p1', hit: true, reason: 'Covered.' }],
          must_not_results: [],
          coaching_clarity: 5,
          coaching_insight: 4,
          coaching_depth: 5,
          summary: 'Great.',
        }),
        usage: { input: 100, output: 50 },
      }),
    });
    expect(batch.started).toBe(true);
    expect(batch.summary?.coaching_depth_mean).toBe(5);
  });

  it('catches v112 coaching regressions on 9091400302 Tidehunter and 9110803465 Razor rubrics while passing clean v115 advice', () => {
    const tideRubric = JSON.parse(readFileSync('evals/reviews/9091400302.tidehunter.json', 'utf8'));
    const razorRubric = JSON.parse(readFileSync('evals/reviews/9110803465.razor.json', 'utf8'));

    // Tidehunter v112 platitude must trip condition_as_the_finding
    const tidePlatitude = rubricOf({
      review: {
        verdict: '对线期不该带着残血留在线上。',
        findings: [{ title: '对线期不该带着残血留在线上', claim: '残血留在线上。', evidence: [], fix: '低于半血退塔后。' }],
      },
    }, tideRubric);
    expect(tidePlatitude.must_not.some((m: any) => m.id === 'condition_as_the_finding')).toBe(true);

    // Razor v112 regressions must trip both hard must_not checks + vague menu check
    const razorV112 = rubricOf({
      review: {
        verdict: '下路赢了。',
        findings: [
          { title: '装备顺序问题', claim: '16:24 圣化护服。', evidence: [], fix: '希瓦的守护、天堂之戟、幽魂权杖里选一件尽早成型。' },
          { title: '在自家半场被抓', claim: '14:51 伤害打进来 7.4 秒后你才被控住。', evidence: [], fix: '早点按技能。' },
          { title: '开团先撞上去', claim: '34:44 发起团战。', evidence: [], fix: '你是剃刀不是帕吉，别第一个进。' },
          { title: '21:18 先手问题', claim: '21:18 你第一个接触主动开团，应该等沙王用地震眩晕留人。', evidence: [], fix: '等沙王跳大加地震开团。' },
        ],
      },
    }, razorRubric);
    expect(razorV112.must_not.map((m: any) => m.id)).toEqual(
      expect.arrayContaining([
        'fake_7_4s_reaction_time',
        'dismiss_frontline_role',
        'vague_abc_item_menu',
        'sand_king_epicenter_as_stun_initiation',
        'false_passive_initiation_at_21_18',
      ]),
    );
    expect(razorV112.must_not.filter((m: any) => m.hard).length).toBe(4);

    // Accurate negated explanations must NOT trip sand_king_epicenter_as_stun_initiation or false_passive_initiation_at_21_18
    const razorNegated = rubricOf({
      review: {
        verdict: '地震没有眩晕，控制来自掘地穿刺。Epicenter does not stun; Burrowstrike provides the stun.',
        findings: [
          { title: '21:18 被动反击', claim: '21:18不是你主动开团，而是被动反击；21:18 狙击手先手打你。', evidence: [], fix: 'You did not initiate at 21:18; wait for Burrowstrike.' },
        ],
      },
    }, razorRubric);
    expect(razorNegated.must_not).toEqual([]);

    // Clean v115 Razor coaching hits all must_hit points with 0 must_not violations
    const razorClean = rubricOf({
      review: {
        lang: 'zh',
        verdict: '你赢了下路对线，但全队 10:00 落后 3794。',
        game_plan: { main_reason: 'team_play', why: '10:00 中路和上路大劣导致节奏失控。', evidence: [] },
        findings: [
          {
            title: '三件大件没压住狙击手普攻',
            claim: '狙击手普攻占 37%，你 16:24 圣化护服、37:44 才跳刀。',
            evidence: [{ refs: ['build:razor'], fact: '16:24 圣化护服' }],
            fix: '第一件改天堂之戟（18–20 分钟），第二件闪烁匕首，第三件希瓦的守护。',
          },
          {
            title: '14:51 开雾抓单与眼位分布',
            claim: '拉比克和军团 14:36 开雾破雾，14:51 决斗击杀你，接触后无控窗口仅 0.6–1.6 秒。',
            evidence: [{ refs: ['death:razor:2', 'macro:razor:smoke:4'], fact: '14:36 开雾' }],
            fix: '看小地图核对军团和拉比克是否失踪。',
          },
          {
            title: '34:44 前排进场脱离队友跟进距离',
            claim: '34:44 发起时 1200 内无队友（沙王 1309），你作为前排需要队友在跟进距离内再压。',
            evidence: [{ refs: ['fights:razor:13'], fact: '34:44 距离 1309' }],
            fix: '你是 3 号位前排，等沙王或帕吉先手再第二手贴狙击手。',
          },
        ],
        chapters: [
          {
            topic: 'draft',
            title: '短手打 550 射程狙击手与穿黑皇杖硬控',
            analysis: '我方射程 475/425/400，敌方狙击手 550 且决斗与时间结界穿黑皇杖。',
            evidence: [{ refs: ['draft:razor'], fact: '狙击手 550，决斗穿黑皇杖' }],
          },
        ],
        draft_blueprint: validBlueprint,
      },
    }, razorRubric);
    expect(razorClean.must_not).toEqual([]);
    expect(razorClean.hit_rate).toBe(1);
    expect(razorClean.lead_ok).toBe(true);
    expect(razorClean.main_reason_ok).toBe(true);
  });
});
