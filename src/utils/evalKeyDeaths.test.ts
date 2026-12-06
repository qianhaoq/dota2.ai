import { describe, expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { runAgentLookup } from '../../lib/agent/consolidatedTools.js';
import { compactToolCallLog, runDeepReview, summarizeToolCall } from '../../lib/agent/deepReview.js';
import { BETTER, compareSummaries, rubricOf, scoreReview, summarize } from '../../lib/agent/evalReview.js';
import { serializeEvalReview } from '../../lib/agent/evalRun.js';
import { createAgentService, createFileTraceStore } from '../../lib/agent/service.js';
import { main as evalReviewMain } from '../../scripts/eval-review.mjs';

const TRACE_PATH = new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url);
function loadRealTrace() {
  return linkHeroNames(JSON.parse(gunzipSync(readFileSync(TRACE_PATH)).toString('utf8')));
}

function makeStored(overrides: Record<string, any> = {}, reviewOverrides: Record<string, any> = {}) {
  return {
    review: {
      schema: 'dota2.ai/deep-review@1',
      match_id: 9100904020,
      hero: 'beastmaster',
      lang: 'zh',
      verdict: '后期团战脱节导致失利。',
      highlights: [],
      findings: [
        {
          title: '团战切入时机',
          claim: '30:26 团战中团队阵亡 5 人。',
          fix: '等队友就位再开团。',
          evidence: [{ refs: ['fights:beastmaster:11'], clock: '30:26', fact: '30:26 团战阵亡 5 人' }],
        },
      ],
      chapters: [
        {
          topic: 'midgame',
          title: '中期团战',
          analysis: '30:26 团战决定走向。',
          evidence: [{ refs: ['fights:beastmaster:11'], clock: '30:26', fact: '30:26 团战' }],
        },
      ],
      game_plan: { main_reason: 'enemy_play', why: '中期团战多次减员。' },
      blind_spots: ['无战争迷雾'],
      ...reviewOverrides,
    },
    verification: { repaired: false, dropped: 0, first_pass_problems: 0 },
    ...overrides,
  };
}

function makeRubric(overrides: Record<string, any> = {}) {
  return {
    schema: 'dota2.ai/review-rubric@1',
    match_id: 9100904020,
    hero: 'beastmaster',
    status: 'approved',
    must_hit: [],
    key_deaths: ['11:03'],
    ...overrides,
  };
}

describe('PR-21b: key_deaths_examined via review prose, evidence clocks, and death refs', () => {
  it('omits key_deaths fields when a rubric does not define key_deaths', () => {
    const res = rubricOf(makeStored(), makeRubric({ key_deaths: undefined }));
    expect(res).not.toHaveProperty('key_deaths');
    expect(res).not.toHaveProperty('key_deaths_examined');
    expect(rubricOf(makeStored(), makeRubric({ key_deaths: [] }))).not.toHaveProperty('key_deaths');
  });

  // Without a tool log only "examined" can be told, never "not examined": the review's verdict is unknown, so a run
  // without logs is not scored 1 against a logged run's real rate (v105 vs v106 read 1 → 0.65 for that alone).
  it('a review without a tool log is left out of the rate, though it names the death', () => {
    const named = makeStored({}, { chapters: [{ topic: 'laning', title: 't', analysis: 'a', evidence: [{ refs: ['death:beastmaster:5'], clock: '11:03', fact: 'f' }] }] });
    const r: any = rubricOf(named, makeRubric({ key_deaths: ['11:03'] }));
    expect(r.key_deaths).toEqual([{ label: '11:03', examined: true, by: 'review' }]);
    expect(r.key_deaths_examined).toBeNull();
  });

  it('matches review evidence clocks across chapters, story, game_plan, and death refs', () => {
    // Chapter evidence clock (without mentioning the time in prose) matches via whole.times fix.
    const byChapterClock = rubricOf(
      makeStored({ tool_call_log: [] }, {
        chapters: [{
          topic: 'laning',
          title: '对线期阵亡',
          analysis: '前中期出现关键掉点。',
          evidence: [{ refs: ['death:beastmaster:5'], clock: '11:03', fact: '被瘟疫法师击杀' }],
        }],
      }),
      makeRubric({ key_deaths: ['11:03'] }),
    );
    expect(byChapterClock.key_deaths).toEqual([{ label: '11:03', examined: true, by: 'review' }]);
    expect(byChapterClock.key_deaths_examined).toBe(true);

    // game_plan.evidence clock matches numeric second key_death.
    const byPlanClock = rubricOf(
      makeStored({ tool_call_log: [] }, {
        game_plan: {
          main_reason: 'enemy_play',
          why: '关键阵亡丢掉节奏。',
          evidence: [{ refs: ['death:beastmaster:5'], clock: '11:03', fact: '边路阵亡' }],
        },
      }),
      makeRubric({ key_deaths: [663] }),
    );
    expect(byPlanClock.key_deaths).toEqual([{ label: '11:03', examined: true, by: 'review' }]);

    // story[].evidence[].clock matches pre-horn negative clock too.
    const byStoryPreHorn = rubricOf(
      makeStored({ tool_call_log: [] }, {
        story: [{
          phase: '开局',
          what_changed: '抢符阵亡',
          because: '孤身深入河道',
          whose: 'me',
          evidence: [{ refs: ['death:beastmaster:1'], clock: '-0:15', fact: '开局前阵亡' }],
        }],
      }),
      makeRubric({ key_deaths: ['-0:15'] }),
    );
    expect(byStoryPreHorn.key_deaths).toEqual([{ label: '-0:15', examined: true, by: 'review' }]);

    // Index-only key_death matches non-default-window death ref and reconciles hero slug variants (queen_of_pain vs queenofpain).
    const byRef = rubricOf(
      makeStored({ tool_call_log: [] }, {
        hero: 'queen_of_pain',
        findings: [{
          title: '中路阵亡',
          claim: '中路被抓死。',
          fix: '留闪烁。',
          evidence: [{ refs: ['death:queenofpain:3:w20'], fact: '第三次阵亡' }],
        }],
      }),
      makeRubric({ hero: 'queen_of_pain', key_deaths: [{ index: 3 }] }),
    );
    expect(byRef.key_deaths).toEqual([{ label: '#3', examined: true, by: 'review' }]);
    expect(byRef.key_deaths_examined).toBe(true);
  });

  it('preserves explicit death-index disambiguation in review matching when a conflicting death ref is within CLOCK_SLACK', () => {
    // Review mentions 10:50 (13s from 11:03, inside CLOCK_SLACK) and cites only death:beastmaster:4.
    // With rubric { index: 5, clock: '11:03' } and empty tool_call_log, death #4 must NOT satisfy death #5.
    const conflicting = rubricOf(
      makeStored({ tool_call_log: [] }, {
        verdict: '10:50 在边路被抓导致崩盘。',
        findings: [{
          title: '10:50 走位过深',
          claim: '10:50 被先手击杀。',
          fix: '注意撤退。',
          evidence: [{ refs: ['death:beastmaster:4'], clock: '10:50', fact: '10:50 阵亡' }],
        }],
        chapters: [{
          topic: 'midgame',
          title: '中期掉点',
          analysis: '10:50 出现一次掉点。',
          evidence: [{ refs: ['death:beastmaster:4'], clock: '10:50', fact: '10:50 阵亡' }],
        }],
      }),
      makeRubric({ key_deaths: [{ index: 5, clock: '11:03' }] }),
    );
    expect(conflicting.key_deaths).toEqual([{ label: '11:03 (#5)', examined: false, by: null }]);
    expect(conflicting.key_deaths_examined).toBe(false);

    // An unrelated earlier death ref (death:beastmaster:1 at 02:00) does NOT block matching a non-conflicting
    // fight ref at 11:03 against { index: 5, clock: '11:03' }.
    const nonConflictingFight = rubricOf(
      makeStored({ tool_call_log: [] }, {
        findings: [
          {
            title: '前期阵亡',
            claim: '02:00 阵亡一次。',
            fix: '稳健对线。',
            evidence: [{ refs: ['death:beastmaster:1'], clock: '02:00', fact: '02:00 阵亡' }],
          },
          {
            title: '11:03 团战掉点',
            claim: '11:03 团战先手被秒。',
            fix: '等队友就位。',
            evidence: [{ refs: ['fights:beastmaster:4'], clock: '11:03', fact: '11:03 团战' }],
          },
        ],
      }),
      makeRubric({ key_deaths: [{ index: 5, clock: '11:03' }] }),
    );
    expect(nonConflictingFight.key_deaths).toEqual([{ label: '11:03 (#5)', examined: true, by: 'review' }]);
    expect(nonConflictingFight.key_deaths_examined).toBe(true);
  });
});

describe('PR-21b: real-trace tool coverage facts (all 4 #542 Codex findings)', () => {
  it('P1 PRRT_kwDORFnYps69NCsd: death_context { index } persists deaths_opened and matches clock-only rubric', () => {
    const trace = loadRealTrace();
    const ctx = { perspective: 'beastmaster' };

    // Unindexed death_context overview does NOT count as opening a specific death.
    const overviewRes = runAgentLookup(trace, 'death_context', { hero: 'beastmaster' }, ctx);
    const overviewCall = summarizeToolCall({ name: 'death_context', args: { hero: 'beastmaster' }, result: overviewRes });
    expect(overviewCall.ok).toBe(true);
    expect(overviewCall).not.toHaveProperty('deaths_opened');
    expect(rubricOf(makeStored({ tool_call_log: [overviewCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths_examined).toBe(false);

    // Indexed death_context { hero: 'beastmaster', index: 5 } (11:03 = 663s) matches clock-only ['11:03'] and [{ index: 5 }].
    const idx5Res = runAgentLookup(trace, 'death_context', { hero: 'beastmaster', index: 5 }, ctx);
    const idx5Call = summarizeToolCall({ name: 'death_context', args: { hero: 'beastmaster', index: 5 }, result: idx5Res });
    expect(idx5Call.ok).toBe(true);
    expect(idx5Call.deaths_opened).toEqual([{ ref: 'death:beastmaster:5', hero: 'beastmaster', index: 5, t: 663 }]);

    const clockOnly = rubricOf(makeStored({ tool_call_log: [idx5Call] }), makeRubric({ key_deaths: ['11:03'] }));
    expect(clockOnly.key_deaths).toEqual([{ label: '11:03', examined: true, by: 'tool' }]);
    expect(clockOnly.key_deaths_examined).toBe(true);

    // Legacy tool_call_log without deaths_opened + clock-only rubric stays unknown (null), never false.
    const legacyCall = { name: 'death_context', args: { hero: 'beastmaster', index: 5 }, ok: true };
    const legacyClockOnly = rubricOf(makeStored({ tool_call_log: [legacyCall] }), makeRubric({ key_deaths: ['11:03'] }));
    expect(legacyClockOnly.key_deaths).toEqual([{ label: '11:03', examined: null, by: null }]);
    expect(legacyClockOnly.key_deaths_examined).toBeNull();

    // Exact index disambiguation: opening death #4 at 10:50 does NOT falsely satisfy { index: 5, clock: '11:03' }.
    const closeWrongIdx = {
      name: 'death_context',
      args: { hero: 'beastmaster', index: 4 },
      ok: true,
      deaths_opened: [{ ref: 'death:beastmaster:4', hero: 'beastmaster', index: 4, t: 650 }],
    };
    const disambig = rubricOf(makeStored({ tool_call_log: [closeWrongIdx] }), makeRubric({ key_deaths: [{ index: 5, clock: '11:03' }] }));
    expect(disambig.key_deaths).toEqual([{ label: '11:03 (#5)', examined: false, by: null }]);
    expect(disambig.key_deaths_examined).toBe(false);
  });

  it('P1 PRRT_kwDORFnYps69NlJ6: replay_query { mode: "ref" } opening death:<hero>:<n> and log:death:<n> counts as examined', () => {
    const trace = loadRealTrace();
    const ctx = { perspective: 'beastmaster' };

    const refRes = runAgentLookup(trace, 'replay_query', { mode: 'ref', ref: 'death:beastmaster:5' }, ctx);
    const refCall = summarizeToolCall({ name: 'replay_query', args: { mode: 'ref', ref: 'death:beastmaster:5' }, result: refRes });
    expect(refCall.ok).toBe(true);
    expect(refCall.deaths_opened).toEqual([{ ref: 'death:beastmaster:5', hero: 'beastmaster', index: 5, t: 663 }]);

    expect(rubricOf(makeStored({ tool_call_log: [refCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths).toEqual([
      { label: '11:03', examined: true, by: 'tool' },
    ]);
    expect(rubricOf(makeStored({ tool_call_log: [refCall] }), makeRubric({ key_deaths: [{ index: 5 }] })).key_deaths).toEqual([
      { label: '#5', examined: true, by: 'tool' },
    ]);

    // log:death:28 is Beastmaster's 11:03 death in trace 9100904020.
    const logRefRes = runAgentLookup(trace, 'replay_query', { mode: 'ref', ref: 'log:death:28' }, ctx);
    const logRefCall = summarizeToolCall({ name: 'replay_query', args: { mode: 'ref', ref: 'log:death:28' }, result: logRefRes });
    expect(logRefCall.death_rows).toEqual([{ hero: 'beastmaster', t: 663 }]);
    expect(rubricOf(makeStored({ tool_call_log: [logRefCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths).toEqual([
      { label: '11:03', examined: true, by: 'tool' },
    ]);

    // Unrelated ref (fight:11) returns false, not null.
    const fightRefRes = runAgentLookup(trace, 'replay_query', { mode: 'ref', ref: 'fight:11' }, ctx);
    const fightRefCall = summarizeToolCall({ name: 'replay_query', args: { mode: 'ref', ref: 'fight:11' }, result: fightRefRes });
    expect(rubricOf(makeStored({ tool_call_log: [fightRefCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths_examined).toBe(false);
  });

  it('P1 PRRT_kwDORFnYps69NCsj: hero_track and game_state require sampled player state and stay null when samples are blanked', () => {
    const trace = loadRealTrace();
    const ctx = { perspective: 'beastmaster' };

    // Normal trace: hero_track returns known_spans covering 11:03 -> examined: true.
    const trackOkRes = runAgentLookup(trace, 'replay_query', { mode: 'track', hero: 'beastmaster', from: '10:55', to: '11:08' }, ctx);
    const trackOkCall = summarizeToolCall({ name: 'replay_query', args: { mode: 'track', hero: 'beastmaster', from: '10:55', to: '11:08' }, result: trackOkRes });
    expect(trackOkCall.known_spans).toEqual([[655, 668]]);
    expect(trackOkCall.has_sample_gap).toBeUndefined();
    expect(rubricOf(makeStored({ tool_call_log: [trackOkCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths).toEqual([
      { label: '11:03', examined: true, by: 'tool' },
    ]);

    // Normal trace: game_state at 11:03 has empty unknown_heroes -> examined: true.
    const gsOkRes = runAgentLookup(trace, 'game_state', { hero: 'beastmaster', at: '11:03' }, ctx);
    const gsOkCall = summarizeToolCall({ name: 'game_state', args: { hero: 'beastmaster', at: '11:03' }, result: gsOkRes });
    expect(gsOkCall.at_sec).toBe(663);
    expect(gsOkCall.unknown_heroes).toEqual([]);
    expect(rubricOf(makeStored({ tool_call_log: [gsOkCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths).toEqual([
      { label: '11:03', examined: true, by: 'tool' },
    ]);

    // Tracking another hero (necrolyte) does NOT examine Beastmaster's death.
    const otherTrackRes = runAgentLookup(trace, 'replay_query', { mode: 'track', hero: 'necrolyte', from: '10:55', to: '11:08' }, ctx);
    const otherTrackCall = summarizeToolCall({ name: 'replay_query', args: { mode: 'track', hero: 'necrolyte', from: '10:55', to: '11:08' }, result: otherTrackRes });
    expect(rubricOf(makeStored({ tool_call_log: [otherTrackCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths_examined).toBe(false);

    // Blank Beastmaster's trace samples: both hero_track and game_state MUST stay null (unknown, never true and never false).
    const blankTrace = loadRealTrace();
    const bmIdx = blankTrace.heroes.findIndex((h: any) => h.key === 'beastmaster');
    blankTrace.states[bmIdx].x = blankTrace.states[bmIdx].x.map(() => null);

    const trackBlankRes = runAgentLookup(blankTrace, 'replay_query', { mode: 'track', hero: 'beastmaster', from: '10:55', to: '11:08' }, ctx);
    const trackBlankCall = summarizeToolCall({ name: 'replay_query', args: { mode: 'track', hero: 'beastmaster', from: '10:55', to: '11:08' }, result: trackBlankRes });
    expect(trackBlankCall.known_spans).toEqual([]);
    expect(trackBlankCall.has_sample_gap).toBe(true);
    const trackBlankScored = rubricOf(makeStored({ tool_call_log: [trackBlankCall] }), makeRubric({ key_deaths: ['11:03'] }));
    expect(trackBlankScored.key_deaths).toEqual([{ label: '11:03', examined: null, by: null }]);
    expect(trackBlankScored.key_deaths_examined).toBeNull();

    const gsBlankRes = runAgentLookup(blankTrace, 'game_state', { hero: 'beastmaster', at: '11:03' }, ctx);
    const gsBlankCall = summarizeToolCall({ name: 'game_state', args: { hero: 'beastmaster', at: '11:03' }, result: gsBlankRes });
    expect(gsBlankCall.unknown_heroes).toContain('beastmaster');
    const gsBlankScored = rubricOf(makeStored({ tool_call_log: [gsBlankCall] }), makeRubric({ key_deaths: ['11:03'] }));
    expect(gsBlankScored.key_deaths).toEqual([{ label: '11:03', examined: null, by: null }]);
    expect(gsBlankScored.key_deaths_examined).toBeNull();
  });

  it('P2 PRRT_kwDORFnYps69NpgB: combat_log filtered by killer matches returned player death_rows, while truncation/gaps stay null', () => {
    const trace = loadRealTrace();
    const ctx = { perspective: 'beastmaster' };

    // Filtered by killer `necrolyte` (NOT victim `beastmaster`) still returns Beastmaster's 11:03 death row -> true!
    const byKillerRes = runAgentLookup(trace, 'replay_query', { mode: 'log', hero: 'necrolyte', kinds: ['death'], from: '11:00', to: '11:10' }, ctx);
    const byKillerCall = summarizeToolCall({ name: 'replay_query', args: { mode: 'log', hero: 'necrolyte', kinds: ['death'], from: '11:00', to: '11:10' }, result: byKillerRes });
    expect(byKillerCall.death_rows).toEqual([{ hero: 'beastmaster', t: 663 }]);
    expect(rubricOf(makeStored({ tool_call_log: [byKillerCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths).toEqual([
      { label: '11:03', examined: true, by: 'tool' },
    ]);

    // Filtered by unrelated hero `axe` (untruncated, empty death_rows) -> false.
    const unrelatedRes = runAgentLookup(trace, 'replay_query', { mode: 'log', hero: 'axe', kinds: ['death'], from: '11:00', to: '11:10' }, ctx);
    const unrelatedCall = summarizeToolCall({ name: 'replay_query', args: { mode: 'log', hero: 'axe', kinds: ['death'], from: '11:00', to: '11:10' }, result: unrelatedRes });
    expect(unrelatedCall.death_rows).toEqual([]);
    expect(rubricOf(makeStored({ tool_call_log: [unrelatedCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths_examined).toBe(false);

    // Truncated combat_log (`rows_not_listed > 0`) missing the death -> null (unknown).
    const truncLogCall = summarizeToolCall({
      name: 'replay_query',
      args: { mode: 'log', from: '10:30', to: '11:30' },
      result: { from: '10:30', to: '11:30', rows: [], rows_not_listed: 42, gaps: [] },
    });
    expect(truncLogCall.truncated).toBe(true);
    expect(rubricOf(makeStored({ tool_call_log: [truncLogCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths_examined).toBeNull();

    // Missing trace.deaths gap (`has_death_gap`) -> null (unknown).
    const gapLogCall = summarizeToolCall({
      name: 'replay_query',
      args: { mode: 'log', from: '11:00', to: '11:10', kinds: ['death'] },
      result: { from: '11:00', to: '11:10', rows: [], gaps: [{ topic: 'death', reason: 'not_in_this_trace' }] },
    });
    expect(gapLogCall.has_death_gap).toBe(true);
    expect(rubricOf(makeStored({ tool_call_log: [gapLogCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths_examined).toBeNull();

    // fight_timeline on real trace returns Beastmaster death -> true; truncated timeline missing death -> null.
    const ftRes = runAgentLookup(trace, 'fight_timeline', { from: 655, to: 670 }, ctx);
    const ftCall = summarizeToolCall({ name: 'fight_timeline', args: { from: 655, to: 670 }, result: ftRes });
    expect(ftCall.death_rows).toEqual([{ hero: 'beastmaster', t: 663 }]);
    expect(rubricOf(makeStored({ tool_call_log: [ftCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths).toEqual([
      { label: '11:03', examined: true, by: 'tool' },
    ]);

    const ftTruncCall = summarizeToolCall({
      name: 'fight_timeline',
      args: { from: 655, to: 670 },
      result: { from: 655, to: 670, events: [], truncated: 'casts_without_a_hero_target_dropped_first' },
    });
    expect(rubricOf(makeStored({ tool_call_log: [ftTruncCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths_examined).toBeNull();

    // Hero slug equivalence in death_rows (`queenofpain` from combatLog vs `queen_of_pain` in rubric/review).
    const qopLogCall = summarizeToolCall({
      name: 'replay_query',
      args: { mode: 'log', from: 590, to: 610, kinds: ['death'] },
      result: { from: '9:50', to: '10:10', rows: [{ kind: 'death', hero: 'queenofpain', killer: 'axe', t: 600 }], gaps: [] },
    });
    expect(rubricOf(
      makeStored({ tool_call_log: [qopLogCall] }, { hero: 'queen_of_pain' }),
      makeRubric({ hero: 'queen_of_pain', key_deaths: ['10:00'] }),
    ).key_deaths).toEqual([{ label: '10:00', examined: true, by: 'tool' }]);
  });
});

describe('PR-21b: persistence, cut answers, repair rounds, Kleene 3-valued logic, summarize & CLI', () => {
  it('runDeepReview retains tool_call_log across repair rounds (even when repair fails to resubmit) and serializeEvalReview compacts it', async () => {
    const trace = loadRealTrace();
    let step = 0;
    const complete = async () => {
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'c1', name: 'fight_report', args: { hero: 'beastmaster' } }],
        };
      }
      if (step === 2) {
        // First submission has an intentionally unsupported time (`99:59`) in one finding so a repair round runs,
        // while keeping valid chapters + verdict so first pass still verifies as `ok` if repair hits budget.
        return {
          text: '',
          toolCalls: [{
            id: 's1',
            name: 'submit_review',
            args: {
              verdict: '这局后期团战节奏偏慢。',
              highlights: [],
              findings: [{
                title: '测试问题',
                claim: '你在 99:59 出现了一次失误。',
                evidence: [{ refs: ['overview'], fact: '全场共发生多次团战。' }],
                actions: [{ when: '无视野区域推进时', do: '注意走位。', why: '减少无谓掉点。' }],
              }],
              game_plan: {
                main_reason: 'enemy_play',
                why: '对手后期团战更强。',
                tempo_check: [
                  { phase: 'early', should: '对线期稳住发育。', actual: '前期正常发育。', evidence: [{ refs: ['overview'], fact: '全局概览。' }] },
                  { phase: 'mid', should: '中期控制团战节奏。', actual: '中期多次交战。', evidence: [{ refs: ['overview'], fact: '全局概览。' }] },
                ],
              },
              blind_spots: ['无战争迷雾数据'],
            },
          }],
        };
      }
      if (step === 3) {
        // Repair round inspects death #5 (`11:03`), then stops without calling submit_review.
        return {
          text: '',
          toolCalls: [{ id: 'c2', name: 'death_context', args: { hero: 'beastmaster', index: 5 } }],
        };
      }
      return { text: 'done without resubmitting', toolCalls: [] };
    };

    const out: any = await runDeepReview({ complete, trace, hero: 'beastmaster', lang: 'zh', maxSteps: 6 });
    expect(out.status).toBe('ok');
    expect(out.verification.repaired).toBe(true);
    expect(out.tool_call_log).toHaveLength(2);
    expect(out.tool_call_log[1]).toMatchObject({
      name: 'death_context',
      args: { hero: 'beastmaster', index: 5 },
      ok: true,
      deaths_opened: [{ ref: 'death:beastmaster:5', hero: 'beastmaster', index: 5, t: 663 }],
    });

    const serialized = serializeEvalReview({ job: { match_record: true }, result: { ...out, seconds: 12 }, model: 'deepseek-chat' });
    expect(serialized.tool_call_log).toEqual(out.tool_call_log);
    expect(rubricOf(serialized, makeRubric({ key_deaths: ['11:03'] })).key_deaths).toEqual([
      { label: '11:03', examined: true, by: 'tool' },
    ]);

    // Absent tool_call_log is omitted; corrupted list compacts to null; genuine empty list stays [].
    expect(serializeEvalReview({
      job: { match_record: false },
      result: { review: makeStored().review, verification: { repaired: false, dropped: 0 }, tool_calls: [], seconds: 5 },
      model: 'deepseek-chat',
    })).not.toHaveProperty('tool_call_log');
    expect(compactToolCallLog(undefined)).toBeNull();
    expect(compactToolCallLog([{ bad: true }])).toBeNull();
    expect(compactToolCallLog([])).toEqual([]);
  });

  it('reviewRunner persists compact tool_call_log into stored .review.json bundle for offline rubric scoring', async () => {
    const work = mkdtempSync(join(tmpdir(), 'review-runner-tool-log-'));
    try {
      copyFileSync(TRACE_PATH, join(work, '9100904020.trace.json.gz'));
      let turn = 0;
      const complete = async () => {
        turn += 1;
        if (turn === 1) {
          return {
            text: '',
            toolCalls: [{ id: 'd5', name: 'death_context', args: { hero: 'beastmaster', index: 5 } }],
          };
        }
        return {
          text: '',
          toolCalls: [{
            id: 'sub',
            name: 'submit_review',
            args: {
              verdict: '中期团战脱节是失利主因。',
              highlights: [],
              findings: [],
              game_plan: {
                main_reason: 'enemy_play',
                why: '对手抓单效率更高。',
                tempo_check: [
                  { phase: 'early', should: '前十分钟平稳发育。', actual: '前十分钟发育平稳。', evidence: [{ refs: ['death:beastmaster:5'], fact: '瘟疫法师完成击杀。' }] },
                  { phase: 'mid', should: '中期减少单人掉点。', actual: '中期出现关键掉点。', evidence: [{ refs: ['death:beastmaster:5'], fact: '瘟疫法师完成击杀。' }] },
                ],
              },
              blind_spots: ['无战争迷雾'],
            },
          }],
        };
      };
      const service = createAgentService({
        traces: createFileTraceStore(work),
        reviewDir: work,
        complete,
        model: 'deepseek-chat',
      });
      await service.start('9100904020', 'beastmaster', 'zh');
      // Wait for async job to finish writing the bundle.
      for (let i = 0; i < 60; i += 1) {
        const st = await service.status('9100904020', 'beastmaster', 'zh');
        if (st.status === 'ready') break;
        await new Promise((r) => setTimeout(r, 25));
      }
      const reviewFile = readdirSync(work).find((f) => f.endsWith('.review.json'));
      expect(reviewFile).toBeTruthy();
      const storedOnDisk = JSON.parse(readFileSync(join(work, reviewFile!), 'utf8'));
      expect(storedOnDisk.tool_call_log).toEqual([{
        name: 'death_context',
        args: { hero: 'beastmaster', index: 5 },
        ok: true,
        deaths_opened: [{ ref: 'death:beastmaster:5', hero: 'beastmaster', index: 5, t: 663 }],
      }]);
      // Score directly from disk bundle against a clock-only key_deaths rubric.
      expect(rubricOf(storedOnDisk, makeRubric({ key_deaths: ['11:03'] })).key_deaths_examined).toBe(true);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  it('enforces Kleene three-valued logic for unknown, failed, cut, and mixed key_deaths', () => {
    // Historical review without tool_call_log -> null.
    expect(rubricOf(makeStored(), makeRubric({ key_deaths: ['11:03'] })).key_deaths_examined).toBeNull();

    // Failed tool call (ok: false) -> false.
    expect(rubricOf(
      makeStored({ tool_call_log: [{ name: 'death_context', args: { hero: 'beastmaster', index: 5 }, ok: false }] }),
      makeRubric({ key_deaths: [{ index: 5, clock: '11:03' }] }),
    ).key_deaths_examined).toBe(false);

    // Missing `ok` on a targeting call -> null (cannot tell if it errored).
    expect(rubricOf(
      makeStored({ tool_calls: [{ name: 'death_context', args: { hero: 'beastmaster', index: 5 } }] }),
      makeRubric({ key_deaths: [{ index: 5 }] }),
    ).key_deaths_examined).toBeNull();

    // Tool output cut past maxToolChars -> cut: true -> null (cannot trust truncated tail).
    const hugeDeathResult = { deaths: [{ ref: 'death:beastmaster:5', n: 5, t: 663 }], pad: 'x'.repeat(500) };
    const cutCall = summarizeToolCall({ name: 'death_context', args: { hero: 'beastmaster', index: 5 }, result: hugeDeathResult }, 100);
    expect(cutCall.cut).toBe(true);
    expect(cutCall).not.toHaveProperty('deaths_opened');
    expect(rubricOf(makeStored({ tool_call_log: [cutCall] }), makeRubric({ key_deaths: ['11:03'] })).key_deaths_examined).toBeNull();

    // Kleene AND across two key deaths:
    // [true, null] -> null
    const trueAndNull = rubricOf(
      makeStored({
        tool_call_log: [
          { name: 'death_context', args: { hero: 'beastmaster', index: 5 }, ok: true, deaths_opened: [{ hero: 'beastmaster', index: 5, t: 663 }] },
          { name: 'replay_query', args: { mode: 'track', hero: 'beastmaster', from: 1195, to: 1205 }, ok: true, known_spans: [], has_sample_gap: true },
        ],
      }),
      makeRubric({ key_deaths: ['11:03', '20:00'] }),
    );
    expect(trueAndNull.key_deaths).toEqual([
      { label: '11:03', examined: true, by: 'tool' },
      { label: '20:00', examined: null, by: null },
    ]);
    expect(trueAndNull.key_deaths_examined).toBeNull();

    // [false, null] -> false (one confirmed unexamined death falsifies "all examined").
    const falseAndNull = rubricOf(
      makeStored({
        tool_call_log: [
          { name: 'replay_query', args: { mode: 'track', hero: 'beastmaster', from: 1195, to: 1205 }, ok: true, known_spans: [], has_sample_gap: true },
        ],
      }),
      makeRubric({ key_deaths: ['11:03', '20:00'] }),
    );
    expect(falseAndNull.key_deaths).toEqual([
      { label: '11:03', examined: false, by: null },
      { label: '20:00', examined: null, by: null },
    ]);
    expect(falseAndNull.key_deaths_examined).toBe(false);
  });

  it('summarizes key_deaths_examined without null dilution, compares in BETTER, and prints in eval-review.mjs', async () => {
    const rubric = makeRubric({ key_deaths: ['11:03'] });
    const sTrue = scoreReview(
      makeStored({ tool_call_log: [{ name: 'death_context', args: { hero: 'beastmaster', index: 5 }, ok: true, deaths_opened: [{ hero: 'beastmaster', index: 5, t: 663 }] }] }),
      rubric,
    );
    const sFalse = scoreReview(makeStored({ tool_call_log: [] }), rubric);
    const sNull = scoreReview(makeStored(), rubric);

    const mixed = summarize([sTrue, sFalse, sNull]);
    expect(mixed.rubric_approved?.key_deaths_examined).toBe(0.5);
    expect(summarize([sNull]).rubric_approved?.key_deaths_examined).toBeNull();
    expect(summarize([scoreReview(makeStored(), makeRubric({ key_deaths: undefined }))]).rubric_approved).not.toHaveProperty('key_deaths_examined');

    expect(BETTER['rubric_approved.key_deaths_examined']).toBe(1);
    expect(BETTER['rubric_draft.key_deaths_examined']).toBe(1);
    expect(compareSummaries({ rubric_approved: { key_deaths_examined: 1 } }, { rubric_approved: { key_deaths_examined: 0.5 } }).worse).toEqual([
      { key: 'rubric_approved.key_deaths_examined', before: 1, after: 0.5 },
    ]);

    const dir = mkdtempSync(join(tmpdir(), 'eval-key-deaths-'));
    const rubDir = join(dir, 'rubrics');
    const outPath = join(dir, 'out.json');
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => { logs.push(args.join(' ')); });
    try {
      mkdirSync(rubDir);
      writeFileSync(join(rubDir, '9100904020.beastmaster.json'), JSON.stringify(rubric));
      writeFileSync(join(dir, '9100904020.beastmaster.zh.p105.r1.review.json'), JSON.stringify(
        makeStored({ tool_call_log: [{ name: 'death_context', args: { hero: 'beastmaster', index: 5 }, ok: true, deaths_opened: [{ hero: 'beastmaster', index: 5, t: 663 }] }] }),
      ));
      writeFileSync(join(dir, '9100904020.beastmaster.zh.p105.r2.review.json'), JSON.stringify(makeStored({ tool_call_log: [] })));
      writeFileSync(join(dir, '9100904020.beastmaster.zh.p105.r3.review.json'), JSON.stringify(makeStored()));

      const code = await evalReviewMain([dir, '--rubrics', rubDir, '--json', outPath]);
      expect(code).toBe(0);
      expect(logs.some((l) => l.includes('r1.review.json') && l.includes('key_deaths:✓'))).toBe(true);
      expect(logs.some((l) => l.includes('r2.review.json') && l.includes('key_deaths:✗'))).toBe(true);
      expect(logs.some((l) => l.includes('r3.review.json') && l.includes('key_deaths:–'))).toBe(true);
      const written = JSON.parse(readFileSync(outPath, 'utf8'));
      expect(written.latest.rubric_approved.key_deaths_examined).toBe(0.5);
    } finally {
      logSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
