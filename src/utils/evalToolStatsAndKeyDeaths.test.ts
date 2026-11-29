import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

  it('scores optional rubric key_deaths via review timestamps, death refs, or explicit death_context/replay_query drill-down calls', () => {
    const rubric = {
      schema: RUBRIC_SCHEMA,
      match_id: 9100904020,
      hero: 'beastmaster',
      status: 'approved',
      must_hit: [{ id: 'd5', says: 'late death', terms: { en: ['30:40'], zh: ['30:40'] } }],
      key_deaths: ['30:40', { index: 7, clock: '38:15' }],
    };

    // Review covers 30:40 only -> missing death #7 (38:15) -> key_deaths_examined: false
    const partial = rubricOf(mkStored(), rubric);
    expect(partial.key_deaths_examined).toBe(false);
    expect(partial.key_deaths).toEqual([
      { target: '30:40', examined: true },
      { target: '38:15', examined: false },
    ]);

    // Explicitly opening death #7 via death_context { index: 7 } OR replay_query { mode: 'ref', ref: 'death:beastmaster:7' } passes!
    const viaIndex = rubricOf(mkStored({
      tool_calls: [{ name: 'death_context', args: { hero: 'beastmaster', index: 7 } }],
    }), rubric);
    expect(viaIndex.key_deaths_examined).toBe(true);

    const viaRef = rubricOf(mkStored({
      tool_calls: [{ name: 'replay_query', args: { mode: 'ref', ref: 'death:beastmaster:7' } }],
    }), rubric);
    expect(viaRef.key_deaths_examined).toBe(true);

    // Unrelated hero's death #7 does NOT satisfy beastmaster's key death #7
    const wrongHero = rubricOf(mkStored({
      tool_calls: [{ name: 'death_context', args: { hero: 'phantom_assassin', index: 7 } }],
    }), rubric);
    expect(wrongHero.key_deaths_examined).toBe(false);

    // Aggregated into rubric_approved.key_deaths_examined and judged in BETTER
    const s = summarize([scoreReview(mkStored(), rubric), scoreReview(mkStored({ tool_calls: [{ name: 'death_context', args: { hero: 'beastmaster', index: 7 } }] }), rubric)]);
    expect(s.rubric_approved?.key_deaths_examined).toBe(0.5);
    expect(BETTER['rubric_approved.key_deaths_examined']).toBe(1);
  });

  it('writes tool_stats summary and key_deaths_examined cleanly via scripts/eval-review.mjs CLI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-tool-stats-'));
    try {
      const reviewsDir = join(dir, 'reviews');
      const rubricsDir = join(dir, 'rubrics');
      const jsonOut = join(dir, 'out.json');
      mkdirSync(reviewsDir, { recursive: true });
      mkdirSync(rubricsDir, { recursive: true });
      writeFileSync(
        join(reviewsDir, '9100904020.beastmaster.en.p101.review.json'),
        JSON.stringify(mkStored({ tool_calls: [{ name: 'death_context', args: { hero: 'beastmaster', index: 7 } }] })),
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
});
