import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { reviewToolkit } from '../../lib/agent/deepReview.js';
import { checkFactsExposed } from '../../lib/agent/evalFacts.js';
import {
  BETTER,
  JUDGE_BETTER,
  RUBRIC_SCHEMA,
  checkJudgeFloors,
  compareSummaries,
  judgeSummaryForCompare,
} from '../../lib/agent/evalReview.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { main as runEvalReviewCli, parseArgs as parseEvalReviewArgs } from '../../scripts/eval-review.mjs';
import { PROBE_COST_ESTIMATE, parseArgs as parseProbeArgs, probeBudgetVerdict } from '../../scripts/probe-chat.mjs';

const VALID_MAIN_REASONS = new Set(['your_play', 'team_play', 'enemy_play', 'line_ups']);
const VALID_TOOLS = new Set([...AGENT_TOOLS.map((t: any) => t.name), 'match_brief']);
const PATH_SEG = /^([^[\]]+)?(?:\[([^=\]]+)=([^\]]+)\])?$/;

const trace9100 = linkHeroNames(JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
));

describe('PR-A1: Tier-0 rubric facts_exposed lint & fixture verification', () => {
  it('verifies all 15 approved rubrics carry valid non-empty facts_exposed, valid tool names, valid paths, and compilable regexes', () => {
    const dir = new URL('../../evals/reviews/', import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    expect(files.length).toBeGreaterThanOrEqual(15);

    let approvedCount = 0;
    for (const file of files) {
      const r = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
      expect(r.schema, file).toBe(RUBRIC_SCHEMA);
      expect(Number.isInteger(r.match_id), file).toBe(true);
      expect(typeof r.hero === 'string' && r.hero.length > 0, file).toBe(true);

      if (Array.isArray(r.main_reason)) {
        for (const reason of r.main_reason) {
          expect(VALID_MAIN_REASONS.has(reason), `${file}: unknown main_reason "${reason}"`).toBe(true);
        }
      }
      for (const mh of r.must_hit ?? []) {
        if (typeof mh.unless_pattern === 'string') {
          expect(() => new RegExp(mh.unless_pattern, 'i'), `${file}:${mh.id} unless_pattern`).not.toThrow();
        }
      }
      for (const mn of r.must_not ?? []) {
        if (typeof mn.pattern === 'string') {
          expect(() => new RegExp(mn.pattern, 'i'), `${file}:${mn.id} pattern`).not.toThrow();
        }
      }

      if (r.status === 'approved') {
        approvedCount += 1;
        expect(Array.isArray(r.facts_exposed) && r.facts_exposed.length > 0, `${file} missing facts_exposed`).toBe(true);
        for (const spec of r.facts_exposed) {
          expect(VALID_TOOLS.has(spec.tool), `${file}: invalid tool "${spec.tool}"`).toBe(true);
          const allPaths = [...(spec.has ?? []), ...(spec.lacks ?? [])];
          expect(allPaths.length, `${file}:${spec.tool} has empty paths`).toBeGreaterThan(0);
          for (const p of allPaths) {
            expect(typeof p === 'string' && p.length > 0, `${file}:${spec.tool}`).toBe(true);
            for (const seg of p.split('.')) {
              expect(PATH_SEG.test(seg), `${file}:${spec.tool} invalid path segment "${seg}" in "${p}"`).toBe(true);
            }
          }
        }
      }
    }
    expect(approvedCount).toBeGreaterThanOrEqual(15);
  });

  it('passes checkFactsExposed on committed fixture trace 9100904020.beastmaster in both zh and en', async () => {
    const rubric = JSON.parse(readFileSync(new URL('../../evals/reviews/9100904020.beastmaster.json', import.meta.url), 'utf8'));
    for (const lang of ['zh', 'en']) {
      const kit = reviewToolkit({ trace: trace9100, hero: 'beastmaster', lang, webSearch: null });
      expect(kit).toBeTruthy();
      const res = await checkFactsExposed(rubric, kit!);
      expect(res.checked).toBeGreaterThanOrEqual(15);
      expect(res.failed, `lang=${lang}`).toEqual([]);
    }
  });
});

describe('PR-A1: --judge gates in compareSummaries and eval-review CLI', () => {
  const mkJudgeBatch = (rows: Array<{ hit: number; clarity: number; insight: number; depth?: number; mustNot?: number }>) => {
    const results = rows.map((r, i) => ({
      file: `${9300 + i}.axe.en.p139.review.json`,
      status: 'ok',
      semantic_hit_rate: r.hit,
      coaching_clarity: r.clarity,
      coaching_insight: r.insight,
      ...(r.depth != null ? { coaching_depth: r.depth } : {}),
      must_not_violations: Array.from({ length: r.mustNot ?? 0 }, (_, k) => ({ id: `v${k}`, reason: 'bad' })),
    }));
    const mean = (xs: number[]) => Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100;
    const depths = rows.map((r) => r.depth).filter((x): x is number => x != null);
    return {
      started: true,
      reason: 'done',
      results,
      summary: {
        judged: rows.length,
        failed: 0,
        semantic_hit_rate_mean: mean(rows.map((r) => r.hit)),
        coaching_clarity_mean: mean(rows.map((r) => r.clarity)),
        coaching_insight_mean: mean(rows.map((r) => r.insight)),
        ...(depths.length ? { coaching_depth_mean: mean(depths) } : {}),
        must_not_violations_total: rows.reduce((a, r) => a + (r.mustNot ?? 0), 0),
      },
    };
  };

  it('wires JUDGE_BETTER into BETTER and compares judge batches with Welch spread + per-review normalization', () => {
    for (const [k, dir] of Object.entries(JUDGE_BETTER)) {
      expect(BETTER[k as keyof typeof BETTER]).toBe(dir);
    }
    expect(BETTER).not.toHaveProperty('thin_rules');
    expect(BETTER).not.toHaveProperty('rules_that_say_only_once');
    expect(BETTER).not.toHaveProperty('focus_card_valid_rate');

    const beforeJudge = mkJudgeBatch([
      { hit: 0.9, clarity: 4, insight: 4, depth: 4, mustNot: 0 },
      { hit: 0.95, clarity: 5, insight: 5, depth: 4, mustNot: 0 },
      { hit: 0.9, clarity: 5, insight: 4, depth: 5, mustNot: 0 },
      { hit: 0.95, clarity: 4, insight: 5, depth: 4, mustNot: 0 },
    ]);
    const worseJudge = mkJudgeBatch([
      { hit: 0.5, clarity: 2, insight: 2, depth: 2, mustNot: 1 },
      { hit: 0.55, clarity: 3, insight: 2, depth: 2, mustNot: 1 },
      { hit: 0.5, clarity: 2, insight: 3, depth: 2, mustNot: 1 },
      { hit: 0.55, clarity: 2, insight: 2, depth: 2, mustNot: 1 },
    ]);

    const view = judgeSummaryForCompare(beforeJudge);
    expect(view?.noise['judge.semantic_hit_rate_mean']?.n).toBe(4);

    const cmp = compareSummaries({}, {}, { beforeJudge, afterJudge: worseJudge });
    expect(cmp.worse.map((w) => w.key)).toEqual(expect.arrayContaining([
      'judge.semantic_hit_rate_mean',
      'judge.coaching_clarity_mean',
      'judge.coaching_insight_mean',
      'judge.coaching_depth_mean',
      'judge.must_not_violations_total',
    ]));

    // Per-review normalization: 1 violation across 2 reviews vs 2 violations across 4 reviews (same 0.5/review rate) -> NOT worse!
    const rateA = mkJudgeBatch([{ hit: 0.9, clarity: 4, insight: 4, mustNot: 1 }, { hit: 0.9, clarity: 4, insight: 4, mustNot: 0 }]);
    const rateB = mkJudgeBatch([
      { hit: 0.9, clarity: 4, insight: 4, mustNot: 1 },
      { hit: 0.9, clarity: 4, insight: 4, mustNot: 0 },
      { hit: 0.9, clarity: 4, insight: 4, mustNot: 1 },
      { hit: 0.9, clarity: 4, insight: 4, mustNot: 0 },
    ]);
    expect(compareSummaries({}, {}, { beforeJudge: rateA, afterJudge: rateB }).worse).toEqual([]);

    // Per-review normalization MUST ALSO apply when spread() is unavailable (n=1 or saved summaries without `results`):
    // 3 reviews with 3 violations (1.0/review) -> 1 review with 2 violations (2.0/review) MUST be WORSE, never better!
    const threeWithOneEach = mkJudgeBatch([
      { hit: 0.9, clarity: 4, insight: 4, mustNot: 1 },
      { hit: 0.9, clarity: 4, insight: 4, mustNot: 1 },
      { hit: 0.9, clarity: 4, insight: 4, mustNot: 1 },
    ]);
    const oneWithTwo = mkJudgeBatch([{ hit: 0.9, clarity: 4, insight: 4, mustNot: 2 }]);
    const cmpSingle = compareSummaries({}, {}, { beforeJudge: threeWithOneEach, afterJudge: oneWithTwo });
    expect(cmpSingle.worse).toContainEqual({ key: 'judge.must_not_violations_total', before: 3, after: 2 });
    expect(cmpSingle.better.map((b) => b.key)).not.toContain('judge.must_not_violations_total');

    // Saved judge summaries with no `results` array also normalize by `judged`.
    const cmpSummaryOnly = compareSummaries({}, {}, {
      beforeJudge: { summary: { judged: 3, must_not_violations_total: 3 } },
      afterJudge: { summary: { judged: 1, must_not_violations_total: 2 } },
    });
    expect(cmpSummaryOnly.worse).toContainEqual({ key: 'judge.must_not_violations_total', before: 3, after: 2 });
  });

  it('parses and enforces --budget in scripts/probe-chat.mjs', () => {
    expect(parseProbeArgs(['traces', '--budget', '0.5'])?.budget).toBe(0.5);
    expect(parseProbeArgs(['traces', '--budget', ''])).toBeNull();
    expect(parseProbeArgs(['traces', '--budget', '   '])).toBeNull();
    expect(parseProbeArgs(['traces', '--budget', '0'])).toBeNull();
    expect(parseProbeArgs(['traces', '--budget', '-1'])).toBeNull();

    // Pre-flight rejects planned probe count exceeding budget before any call is made.
    expect(probeBudgetVerdict({ budget: 0.2, attempted: 0, planned: 32, estimate: PROBE_COST_ESTIMATE }).go).toBe(false);
    expect(probeBudgetVerdict({ budget: 0.5, attempted: 0, planned: 32, estimate: PROBE_COST_ESTIMATE }).go).toBe(true);
    // Runtime check stops on either real balance drop or conservative per-probe estimate reaching budget.
    expect(probeBudgetVerdict({
      budget: 0.5,
      before: { known: true, currency: 'CNY', total: 100 },
      current: { known: true, currency: 'CNY', total: 99.51 },
      attempted: 5,
      estimate: PROBE_COST_ESTIMATE,
    }).go).toBe(false);
    expect(probeBudgetVerdict({
      budget: 0.5,
      before: { known: true, currency: 'CNY', total: 100 },
      current: { known: true, currency: 'CNY', total: 99.95 },
      attempted: 33,
      remaining: 1,
      estimate: PROBE_COST_ESTIMATE,
    }).go).toBe(false);
    // Exact-budget final probe completion (remaining=0) does not spuriously mark the run stopped.
    expect(probeBudgetVerdict({
      budget: 0.48,
      before: { known: true, currency: 'CNY', total: 100 },
      current: { known: true, currency: 'CNY', total: 99.6 },
      attempted: 32,
      remaining: 0,
      estimate: PROBE_COST_ESTIMATE,
    }).go).toBe(true);
  });

  it('enforces absolute judgeFloors (unknown/missing judge never silently passes) and deduplicates within_noise', () => {
    // Missing/empty judge fails closed when a floor is configured.
    expect(checkJudgeFloors(null, { minHitRate: 0.8 })).toEqual([{ key: 'judge.judged', before: 1, after: 0 }]);
    expect(checkJudgeFloors({ summary: { judged: 0 } }, { maxMustNot: 0 })).toEqual([{ key: 'judge.judged', before: 1, after: 0 }]);

    // Missing optional coaching_depth fails closed if minDepth is explicitly required.
    const noDepth = mkJudgeBatch([{ hit: 0.9, clarity: 4, insight: 4, mustNot: 0 }]);
    expect(checkJudgeFloors(noDepth, { minDepth: 3.5 })).toEqual([{ key: 'judge.coaching_depth_mean', before: 3.5, after: null }]);

    // Floor violation overrides small-sample noise and is not duplicated into within_noise.
    const base = mkJudgeBatch([{ hit: 0.9, clarity: 4, insight: 4, mustNot: 0 }, { hit: 0.9, clarity: 4, insight: 4, mustNot: 0 }]);
    const oneBad = mkJudgeBatch([{ hit: 0.9, clarity: 4, insight: 4, mustNot: 1 }, { hit: 0.9, clarity: 4, insight: 4, mustNot: 0 }]);
    const cmp = compareSummaries({}, {}, { beforeJudge: base, afterJudge: oneBad, judgeFloors: { maxMustNot: 0 } });
    expect(cmp.worse).toContainEqual({ key: 'judge.must_not_violations_total', before: 0, after: 1 });
    expect((cmp.within_noise ?? []).map((n) => n.key)).not.toContain('judge.must_not_violations_total');
  });

  it('parses and enforces --judge-min-* / --judge-max-must-not flags cleanly in scripts/eval-review.mjs', async () => {
    expect(parseEvalReviewArgs(['dir', '--judge-min-hit-rate', '0.8', '--judge-min-clarity', '3.5', '--judge-min-insight', '3.5', '--judge-min-depth', '3', '--judge-max-must-not', '0'])).toMatchObject({
      dir: 'dir',
      judge: true,
      judgeFloors: { minHitRate: 0.8, minClarity: 3.5, minInsight: 3.5, minDepth: 3, maxMustNot: 0 },
    });
    // Reject empty/whitespace/out-of-range values
    expect(parseEvalReviewArgs(['dir', '--judge-min-hit-rate', ''])).toBeNull();
    expect(parseEvalReviewArgs(['dir', '--judge-min-hit-rate', '   '])).toBeNull();
    expect(parseEvalReviewArgs(['dir', '--judge-min-hit-rate', '1.2'])).toBeNull();
    expect(parseEvalReviewArgs(['dir', '--judge-min-clarity', '0'])).toBeNull();
    expect(parseEvalReviewArgs(['dir', '--judge-min-depth', '6'])).toBeNull();
    expect(parseEvalReviewArgs(['dir', '--judge-max-must-not', '1.5'])).toBeNull();
    expect(parseEvalReviewArgs(['dir', '--judge-max-must-not', '-1'])).toBeNull();

    // End-to-end CLI execution with mocked judge: passes above floor (exit 0), fails below floor (exit 1).
    const tmp = mkdtempSync(join(tmpdir(), 'eval-judge-floor-'));
    try {
      const rubricsDir = join(tmp, 'rubrics');
      const reviewsDir = join(tmp, 'reviews');
      mkdirSync(rubricsDir);
      mkdirSync(reviewsDir);
      writeFileSync(join(rubricsDir, '9301.axe.json'), JSON.stringify({
        schema: RUBRIC_SCHEMA,
        match_id: 9301,
        hero: 'axe',
        status: 'approved',
        must_hit: [{ id: 'p1', says: 'Bought BKB late', weight: 1, terms: { en: ['BKB'] } }],
        must_not: [{ id: 'n1', says: 'Bad advice', pattern: 'never_match' }],
      }));
      writeFileSync(join(reviewsDir, '9301.axe.en.p139.review.json'), JSON.stringify({
        review: {
          schema: 'dota2.ai/deep-review@1',
          match_id: 9301,
          hero: 'axe',
          lang: 'en',
          verdict: 'Bought BKB late.',
          findings: [{ title: 'BKB timing', claim: 'Bought BKB late.', fix: 'Buy BKB earlier.', evidence: [{ refs: ['build:axe'], fact: 'Late BKB.' }] }],
          chapters: [],
          blind_spots: [],
          game_plan: { main_reason: 'your_play', why: 'Late BKB.', evidence: [] },
        },
        verification: { repaired: false, dropped: 0 },
      }));

      const okDeps = {
        env: { EVAL_DEEPSEEK_API_KEY: 'test-key' },
        balance: async () => ({ known: true, available: true, currency: 'USD', total: 100 }),
        complete: async () => ({
          text: JSON.stringify({
            must_hit_results: [{ id: 'p1', hit: true, reason: 'Covered' }],
            must_not_results: [{ id: 'n1', violated: false, reason: 'Not said.' }],
            coaching_clarity: 4,
            coaching_insight: 4,
            coaching_depth: 4,
            summary: 'Solid.',
          }),
          usage: { input: 100, output: 50 },
        }),
      };
      const passCode = await runEvalReviewCli(
        [reviewsDir, '--rubrics', rubricsDir, '--judge', '--judge-min-hit-rate', '0.8', '--judge-min-clarity', '3.5', '--judge-max-must-not', '0'],
        okDeps,
      );
      expect(passCode).toBe(0);

      const failCode = await runEvalReviewCli(
        [reviewsDir, '--rubrics', rubricsDir, '--judge', '--judge-min-clarity', '5', '--judge-max-must-not', '0'],
        okDeps,
      );
      expect(failCode).toBe(1);

      // Baseline + --judge comparison via CLI: baseline with clarity=5 vs current clarity=4 -> exit 1!
      const basePath = join(tmp, 'baseline.json');
      writeFileSync(basePath, JSON.stringify({
        schema: 'dota2.ai/review-eval@1',
        latest: { reviews: 1, rubric_approved: { hit_rate: 1, must_not_violations: 0, hard_violations: 0 } },
        judge: {
          summary: { judged: 1, failed: 0, semantic_hit_rate_mean: 1, coaching_clarity_mean: 5, coaching_insight_mean: 5, coaching_depth_mean: 5, must_not_violations_total: 0 },
        },
      }));
      const baseFailCode = await runEvalReviewCli(
        [reviewsDir, '--rubrics', rubricsDir, '--baseline', basePath, '--judge'],
        okDeps,
      );
      expect(baseFailCode).toBe(1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
