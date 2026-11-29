import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  BETTER,
  RUBRIC_SCHEMA,
  compareSummaries,
  rubricOf,
  scoreReview,
  summarize,
  toolStatsOf,
} from '../../lib/agent/evalReview.js';
import { serializeEvalReview } from '../../lib/agent/evalRun.js';
import { DEEP_REVIEW_PROMPT_VERSION, runDeepReview } from '../../lib/agent/deepReview.js';
import { createAgentService } from '../../lib/agent/service.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { main as evalMain } from '../../scripts/eval-review.mjs';

const mkStored = (over: Record<string, unknown> = {}) => ({
  review: {
    schema: 'dota2.ai/deep-review@1',
    match_id: 9100904020,
    hero: 'beastmaster',
    lang: 'en',
    verdict: 'Missed BKB timing around 30:40 cost the decisive fight.',
    findings: [
      {
        title: 'Late death without BKB',
        claim: 'At 30:40 you died to Phantom Assassin before using Roar.',
        fix: 'Hold Roar for PA jump.',
        evidence: [{ refs: ['death:beastmaster:5'], clock: '30:40', fact: 'Died at 30:40.' }],
      },
    ],
    game_plan: { main_reason: 'your_play', why: 'Core died first at 30:40.' },
  },
  verification: { repaired: false, dropped: 0, first_pass_problems: 0 },
  steps: 10,
  tool_calls: 1,
  tool_call_log: [{ name: 'death_context', args: { hero: 'beastmaster' }, ok: true }],
  usage_source: 'provider',
  usage: { input: 40000, output: 2000, source: 'provider' },
  tool_stats: {
    answers: 12,
    largest: 69112,
    chars_total: 180000,
    cut: [{ tool: 'death_context', hero: 'beastmaster', chars: 69112 }],
    ref_opens: 2,
  },
  ...over,
});

describe('PR-21 (#537): evalReview tool_stats aggregation and key_deaths_examined rubric check', () => {
  it('parses tool_stats strictly and keeps missing/malformed tool_stats strictly null (Unknown is not 0)', () => {
    expect(toolStatsOf({ review: {} })).toBeNull();
    expect(toolStatsOf({ tool_stats: {} })).toBeNull();
    expect(toolStatsOf({ tool_stats: 'bad' })).toBeNull();
    expect(toolStatsOf(mkStored())).toEqual({
      answers: 12,
      largest: 69112,
      chars_total: 180000,
      ref_opens: 2,
      cut: [{ tool: 'death_context', hero: 'beastmaster', chars: 69112 }],
      cut_count: 1,
      had_cut: true,
    });
  });

  it('aggregates tool_cut_rate, cut_by_tool, ref_opens_mean, and tokens_per_step_mean without letting legacy reviews dilute averages', () => {
    const cutOne = scoreReview(mkStored());
    const cleanOne = scoreReview(mkStored({
      steps: 8,
      usage: { input: 20000, output: 4000, source: 'provider' },
      tool_stats: { answers: 10, largest: 18000, chars_total: 90000, cut: [], ref_opens: 4 },
    }));
    // Legacy review without tool_stats or usage MUST NOT count as 0 cut or 0 tokens/step
    const legacy = scoreReview({ review: mkStored().review });

    const sum = summarize([cutOne, cleanOne, legacy]);
    expect(sum.tool_cut_rate).toBe(0.5);
    expect(sum.tool_cut_total).toBe(1);
    expect(sum.cut_by_tool).toEqual({ death_context: 1 });
    expect(sum.largest_tool_chars_max).toBe(69112);
    expect(sum.tool_chars_total_mean).toBe(135000);
    expect(sum.ref_opens_mean).toBe(3);
    expect(sum.tokens_per_step_mean).toBe(3600); // mean of 4200 and 3000

    // Legacy-only set stays strictly null
    const legacySum = summarize([legacy]);
    expect(legacySum.tool_cut_rate).toBeNull();
    expect(legacySum.tool_cut_total).toBeNull();
    expect(legacySum.cut_by_tool).toBeNull();
    expect(legacySum.largest_tool_chars_max).toBeNull();
    expect(legacySum.ref_opens_mean).toBeNull();
    expect(legacySum.tokens_per_step_mean).toBeNull();

    // compareSummaries treats lower tool_cut_rate and lower tokens_per_step_mean as improvements
    expect(BETTER.tool_cut_rate).toBe(-1);
    expect(BETTER.tokens_per_step_mean).toBe(-1);
    const cmp = compareSummaries(summarize([cutOne]), summarize([cleanOne]));
    expect(cmp.better.map((x) => x.key)).toEqual(expect.arrayContaining(['tool_cut_rate', 'tokens_per_step_mean']));
    expect(cmp.worse).toEqual([]);
  });

  it('scores optional rubric key_deaths via review timestamps (incl. chapter & game_plan evidence clocks), death refs, and successful supported tool calls only', () => {
    const rubric = {
      schema: RUBRIC_SCHEMA,
      match_id: 9100904020,
      hero: 'beastmaster',
      status: 'approved',
      must_hit: [{ id: 'd5', says: 'late death', terms: { en: ['30:40'], zh: ['30:40'] } }],
      key_deaths: ['30:40', { index: 7, clock: '38:15' }],
    };

    // Review covers 30:40 only and tool_call_log does NOT open death #7 -> confirmed false
    const partial = rubricOf(mkStored(), rubric);
    expect(partial.key_deaths_examined).toBe(false);
    expect(partial.key_deaths).toEqual([
      { target: '30:40', examined: true },
      { target: '38:15', examined: false },
    ]);

    // Explicitly opening death #7 via successful death_context { index: 7 } passes!
    const viaLogIndex = rubricOf(mkStored({
      tool_calls: 2,
      tool_call_log: [
        { name: 'death_context', args: { hero: 'beastmaster' }, ok: true },
        { name: 'death_context', args: { hero: 'beastmaster', index: 7 }, ok: true },
      ],
    }), rubric);
    expect(viaLogIndex.key_deaths_examined).toBe(true);

    // Supported replay lookups (`replay_query { mode: 'log' | 'track' }`, `fight_timeline`, `game_state`) with ok: true pass!
    expect(rubricOf(mkStored({
      tool_call_log: [{ name: 'replay_query', args: { mode: 'log', from: '38:00', to: '38:30' }, ok: true }],
    }), rubric).key_deaths_examined).toBe(true);
    expect(rubricOf(mkStored({
      tool_call_log: [{ name: 'replay_query', args: { mode: 'track', hero: 'beastmaster', from: 2280, to: 2310 }, ok: true }],
    }), rubric).key_deaths_examined).toBe(true);
    expect(rubricOf(mkStored({
      tool_call_log: [{ name: 'fight_timeline', args: { from: '37:50', to: '38:40' }, ok: true }],
    }), rubric).key_deaths_examined).toBe(true);
    expect(rubricOf(mkStored({
      tool_call_log: [{ name: 'game_state', args: { hero: 'beastmaster', at: '38:12' }, ok: true }],
    }), rubric).key_deaths_examined).toBe(true);

    // Failed calls (ok: false), unsupported replay_query modes ('ref', 'moment'), and filtered/empty log calls MUST NOT be credited!
    expect(rubricOf(mkStored({
      tool_call_log: [{ name: 'death_context', args: { hero: 'beastmaster', index: 7 }, ok: false }],
    }), rubric).key_deaths_examined).toBe(false);
    expect(rubricOf(mkStored({
      tool_call_log: [
        { name: 'replay_query', args: { mode: 'moment', t: 2295 }, ok: true },
        { name: 'replay_query', args: { mode: 'ref', ref: 'death:beastmaster:7' }, ok: true },
        { name: 'replay_query', args: { mode: 'log', hero: 'phantom_assassin', kinds: ['purchase'], from: '38:00', to: '38:30' }, ok: true, rows: 0, death_rows: [] },
        { name: 'replay_query', args: { mode: 'log', hero: 'beastmaster', kinds: ['purchase'], from: '38:00', to: '38:30' }, ok: true, rows: 2, death_rows: [] },
        { name: 'replay_query', args: { mode: 'log', from: '38:00', to: '38:30' }, ok: true, rows: 5, death_rows: [{ hero: 'phantom_assassin', t: 2295 }] },
      ],
    }), rubric).key_deaths_examined).toBe(false);

    // Matching call without boolean `ok` status is unknown (null), never confirmed true or false!
    expect(rubricOf(mkStored({
      tool_call_log: [{ name: 'death_context', args: { hero: 'beastmaster', index: 7 } }],
    }), rubric).key_deaths_examined).toBeNull();

    // Chapter and game_plan evidence clocks match timestamp-only key_deaths even when prose omits the timestamp!
    const chapterOnly = mkStored({
      review: {
        schema: 'dota2.ai/deep-review@1',
        match_id: 9100904020,
        hero: 'beastmaster',
        lang: 'en',
        verdict: 'Late-game positioning cost the decisive fight.',
        findings: [],
        chapters: [
          {
            topic: 'midgame',
            title: 'Key pickoff before Roshan',
            analysis: 'You stepped onto enemy high ground without vision.',
            evidence: [{ refs: ['death:beastmaster:5:w12'], clock: '30:40', fact: 'Picked off without BKB.' }],
          },
        ],
        game_plan: {
          main_reason: 'your_play',
          why: 'Core died first.',
          evidence: [{ refs: ['death:beastmaster:7:w12'], clock: '38:15', fact: 'Second core pickoff.' }],
        },
      },
      tool_calls: 1,
      tool_call_log: [{ name: 'death_context', args: { hero: 'beastmaster' }, ok: true }],
    });
    const chapterScore = rubricOf(chapterOnly, { ...rubric, key_deaths: ['30:40', '38:15'] });
    expect(chapterScore.key_deaths_examined).toBe(true);
    expect(chapterScore.key_deaths).toEqual([
      { target: '30:40', examined: true },
      { target: '38:15', examined: true },
    ]);

    // Unrelated hero's death #7 does NOT satisfy beastmaster's key death #7
    const wrongHero = rubricOf(mkStored({
      tool_calls: 1,
      tool_call_log: [{ name: 'death_context', args: { hero: 'phantom_assassin', index: 7 }, ok: true }],
    }), rubric);
    expect(wrongHero.key_deaths_examined).toBe(false);

    // Unknown is not false: historical stored file with numeric tool_calls and NO tool_call_log
    // marks prose-absent key deaths as null (unknown), not false, and excludes them from summarize() denominator!
    const historical = mkStored({ tool_calls: 8, tool_call_log: undefined });
    const histRubric = rubricOf(historical, rubric);
    expect(histRubric.key_deaths).toEqual([
      { target: '30:40', examined: true },
      { target: '38:15', examined: null },
    ]);
    expect(histRubric.key_deaths_examined).toBeNull();
    // Historical file that DOES cover all key deaths in prose still passes as true!
    expect(rubricOf(historical, { ...rubric, key_deaths: ['30:40'] }).key_deaths_examined).toBe(true);

    // Aggregated into rubric_approved.key_deaths_examined (historical null excluded from denominator!) and judged in BETTER
    const s = summarize([
      scoreReview(mkStored(), rubric),
      scoreReview(mkStored({ tool_call_log: [{ name: 'death_context', args: { hero: 'beastmaster', index: 7 }, ok: true }] }), rubric),
      scoreReview(historical, rubric),
    ]);
    expect(s.rubric_approved?.key_deaths_examined).toBe(0.5);
    expect(BETTER['rubric_approved.key_deaths_examined']).toBe(1);
  });

  it('persists tool_stats and tool_call_log (with ok status) in scripts/eval-run.mjs serializer and scores them end-to-end via eval-review.mjs', async () => {
    const evalRunSrc = readFileSync(new URL('../../scripts/eval-run.mjs', import.meta.url), 'utf8');
    expect(evalRunSrc).toContain('serializeEvalReview');

    const serialized = serializeEvalReview({
      job: { match_record: true },
      model: 'deepseek-chat',
      result: {
        review: mkStored().review,
        verification: { repaired: false, dropped: 0, first_pass_problems: 0 },
        tool_calls: [
          { name: 'death_context', args: { hero: 'beastmaster' }, ok: true },
          { name: 'death_context', args: { hero: 'beastmaster', index: 7 }, ok: true },
        ],
        tool_stats: {
          answers: 2,
          largest: 42100,
          chars_total: 51000,
          cut: [{ tool: 'death_context', hero: 'beastmaster', chars: 42100 }],
          ref_opens: 1,
        },
        usage: { input: 40000, output: 2000, source: 'provider' },
        steps: 10,
        seconds: 42,
      },
    });
    expect(serialized.tool_calls).toBe(2);
    expect(serialized.tools).toEqual(['death_context', 'death_context']);
    expect(serialized.tool_call_log).toEqual([
      { name: 'death_context', args: { hero: 'beastmaster' }, ok: true },
      { name: 'death_context', args: { hero: 'beastmaster', index: 7 }, ok: true },
    ]);
    expect(serialized.tool_stats?.largest).toBe(42100);

    const dir = mkdtempSync(join(tmpdir(), 'eval-tool-stats-'));
    try {
      const reviewsDir = join(dir, 'reviews');
      const rubricsDir = join(dir, 'rubrics');
      const jsonOut = join(dir, 'out.json');
      mkdirSync(reviewsDir, { recursive: true });
      mkdirSync(rubricsDir, { recursive: true });
      writeFileSync(
        join(reviewsDir, '9100904020.beastmaster.en.p101.r1.review.json'),
        JSON.stringify(serialized),
      );
      writeFileSync(
        join(rubricsDir, '9100904020.beastmaster.json'),
        JSON.stringify({
          schema: RUBRIC_SCHEMA,
          match_id: 9100904020,
          hero: 'beastmaster',
          status: 'approved',
          must_hit: [{ id: 'd5', says: 'late death', terms: { en: ['30:40'], zh: ['30:40'] } }],
          key_deaths: ['30:40', { index: 7, clock: '38:15' }],
        }),
      );
      const code = await evalMain([reviewsDir, '--rubrics', rubricsDir, '--json', jsonOut]);
      expect(code).toBe(0);
      const report = JSON.parse(readFileSync(jsonOut, 'utf8'));
      expect(report.latest.tool_cut_rate).toBe(1);
      expect(report.latest.cut_by_tool).toEqual({ death_context: 1 });
      expect(report.latest.tokens_per_step_mean).toBe(4200);
      expect(report.latest.rubric_approved.key_deaths_examined).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('executes real tools through reviewRunner.js: enforces log filters/returned coverage, rejects failed invalid_mode calls, and credits valid lookups', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-runner-bundle-'));
    try {
      const traceBuf = readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url));
      const trace = linkHeroNames(JSON.parse(gunzipSync(traceBuf).toString('utf8')));
      const storeDir = join(dir, 'store');
      const rubricsDir = join(dir, 'rubrics');
      const jsonOut = join(dir, 'out.json');
      mkdirSync(storeDir, { recursive: true });
      mkdirSync(rubricsDir, { recursive: true });
      writeFileSync(join(storeDir, '9100904020.trace.json.gz'), traceBuf);

      const replies = [
        {
          toolCalls: [
            { id: 'c1', name: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' } },
            // Succeeding death #5 lookup (11:03, off-prose)
            { id: 'c2', name: 'death_context', args: { hero: 'beastmaster', index: 5 } },
            // Failing unsupported mode (`replay_query` only supports `log` / `track`, returns `{ error: 'invalid_mode' }`)
            { id: 'c3', name: 'replay_query', args: { mode: 'moment', t: 2165 } },
            // Filtered log query covering death #9 (36:05) with wrong hero & non-death kind -> returns 0 rows, MUST NOT credit 36:05!
            { id: 'c4', name: 'replay_query', args: { mode: 'log', hero: 'phantom_assassin', kinds: ['purchase'], from: '35:55', to: '36:15' } },
            // Unfiltered/death log query covering real Beastmaster death #8 (30:42 / 1842.3s) -> returns death row, DOES credit 30:42!
            { id: 'c5', name: 'replay_query', args: { mode: 'log', from: '30:35', to: '30:50', kinds: ['death'] } },
          ],
        },
        {
          toolCalls: [{
            id: 's1',
            name: 'submit_review',
            args: {
              verdict: 'Primal Roar timing mattered.',
              findings: [
                {
                  title: 'Roar timing',
                  claim: 'At 27:27 Primal Roar was used early.',
                  fix: 'Hold Roar for the jump.',
                  evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 Primal Roar cast.' }],
                },
              ],
              highlights: [],
              chapters: [
                {
                  topic: 'midgame',
                  title: 'Midgame fights',
                  analysis: 'At 27:27 Primal Roar was committed early.',
                  evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 Primal Roar cast.' }],
                },
                {
                  topic: 'skills_and_items',
                  title: 'Ultimate discipline',
                  analysis: 'Hold Primal Roar for the key target.',
                  evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 Primal Roar cast.' }],
                },
              ],
              blind_spots: ['Vision'],
              game_plan: { main_reason: 'your_play', why: 'Key ultimate timing.' },
            },
          }],
        },
      ];
      let idx = 0;
      const svc = createAgentService({
        reviewDir: storeDir,
        traces: { get: async () => trace },
        model: 'mock-model',
        complete: async () => replies[Math.min(idx++, replies.length - 1)],
        log: () => {},
      });

      await svc.start(9100904020, 'beastmaster', 'en');
      let state: any = { status: 'running' };
      for (let i = 0; i < 60 && state.status === 'running'; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
        state = await svc.status(9100904020, 'beastmaster', 'en');
      }
      expect(state).toMatchObject({ status: 'ready' });

      const bundlePath = join(storeDir, `9100904020.beastmaster.en.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`);
      const written = JSON.parse(readFileSync(bundlePath, 'utf8'));
      expect(written.tool_calls).toBe(5);
      expect(written.tool_call_log).toEqual([
        { name: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' }, ok: true },
        { name: 'death_context', args: { hero: 'beastmaster', index: 5 }, ok: true },
        { name: 'replay_query', args: { mode: 'moment', t: 2165 }, ok: false },
        { name: 'replay_query', args: { mode: 'log', hero: 'phantom_assassin', kinds: ['purchase'], from: '35:55', to: '36:15' }, ok: true, rows: 0, death_rows: [] },
        expect.objectContaining({
          name: 'replay_query',
          args: { mode: 'log', from: '30:35', to: '30:50', kinds: ['death'] },
          ok: true,
          death_rows: expect.arrayContaining([{ hero: 'beastmaster', t: 1842 }]),
        }),
      ]);
      expect(written.tool_stats?.answers).toBe(5);

      // 1) Rubric asking for death #5 (11:03, succeeded) and death #8 (30:42, returned in replay_query log) -> passes!
      writeFileSync(
        join(rubricsDir, '9100904020.beastmaster.json'),
        JSON.stringify({
          schema: RUBRIC_SCHEMA,
          match_id: 9100904020,
          hero: 'beastmaster',
          status: 'approved',
          must_hit: [],
          key_deaths: [{ index: 5, clock: '11:03' }, '30:42'],
        }),
      );
      expect(await evalMain([storeDir, '--rubrics', rubricsDir, '--json', jsonOut])).toBe(0);
      const passReport = JSON.parse(readFileSync(jsonOut, 'utf8'));
      expect(passReport.latest.tool_cut_rate).toBe(0);
      expect(passReport.latest.rubric_approved.key_deaths_examined).toBe(1);

      // 2) Rubric asking for death #9 (36:05) where ONLY failed `mode:'moment'` and filtered `phantom_assassin`/`purchase` log ran -> MUST NOT be credited!
      writeFileSync(
        join(rubricsDir, '9100904020.beastmaster.json'),
        JSON.stringify({
          schema: RUBRIC_SCHEMA,
          match_id: 9100904020,
          hero: 'beastmaster',
          status: 'approved',
          must_hit: [],
          key_deaths: ['36:05'],
        }),
      );
      expect(await evalMain([storeDir, '--rubrics', rubricsDir, '--json', jsonOut])).toBe(0);
      const failReport = JSON.parse(readFileSync(jsonOut, 'utf8'));
      expect(failReport.latest.rubric_approved.key_deaths_examined).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('retains key-death examination calls from incomplete repair rounds in tool_call_log for both writers', async () => {
    const traceBuf = readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url));
    const trace = linkHeroNames(JSON.parse(gunzipSync(traceBuf).toString('utf8')));
    // First pass: ability_audit + review with one valid finding AND one unbacked finding (triggers repair; if repair does not submit, first review is accepted with unbacked finding dropped).
    const firstSubmit = {
      verdict: 'Primal Roar timing mattered.',
      findings: [
        {
          title: 'Roar timing',
          claim: 'At 27:27 Primal Roar was used early.',
          fix: 'Hold Roar for the jump.',
          evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 Primal Roar cast.' }],
        },
        {
          title: 'Unbacked count',
          claim: 'You died 99999 times before 10:00.',
          fix: 'Play safer.',
          evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 Primal Roar cast.' }],
        },
      ],
      highlights: [],
      chapters: [
        {
          topic: 'midgame',
          title: 'Midgame fights',
          analysis: 'At 27:27 Primal Roar was committed early.',
          evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 Primal Roar cast.' }],
        },
        {
          topic: 'skills_and_items',
          title: 'Ultimate discipline',
          analysis: 'Hold Primal Roar for the key target.',
          evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 Primal Roar cast.' }],
        },
      ],
      blind_spots: ['Vision'],
      game_plan: { main_reason: 'your_play', why: 'Key ultimate timing.' },
    };
    const replies = [
      { toolCalls: [{ id: 'c1', name: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' } }] },
      { toolCalls: [{ id: 's1', name: 'submit_review', args: firstSubmit }] },
      // Repair round opens death #5 and then ends in text without submit_review
      { toolCalls: [{ id: 'r1', name: 'death_context', args: { hero: 'beastmaster', index: 5 } }] },
      { text: 'done without resubmitting' },
    ];
    let idx = 0;
    const out: any = await runDeepReview({
      complete: async () => replies[Math.min(idx++, replies.length - 1)],
      trace,
      hero: 'beastmaster',
      lang: 'en',
      translate: false,
    });
    expect(out.status).toBe('ok');
    expect(out.verification.repaired).toBe(true);
    expect(out.verification.dropped).toBe(1);
    // Verification sources stay first-round only, while tool_stats & tool_call_log cover both rounds!
    expect(out.tool_calls.map((c: any) => c.name)).toEqual(['ability_audit']);
    expect(out.tool_stats.answers).toBe(2);
    expect(out.tool_call_log).toEqual([
      { name: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' }, ok: true },
      { name: 'death_context', args: { hero: 'beastmaster', index: 5 }, ok: true },
    ]);

    const serialized = serializeEvalReview({ job: { match_record: false }, model: 'mock', result: out });
    const rubric = {
      schema: RUBRIC_SCHEMA,
      match_id: 9100904020,
      hero: 'beastmaster',
      status: 'approved',
      must_hit: [],
      key_deaths: [{ index: 5, clock: '11:03' }],
    };
    expect(rubricOf(serialized, rubric).key_deaths_examined).toBe(true);
  });
});
