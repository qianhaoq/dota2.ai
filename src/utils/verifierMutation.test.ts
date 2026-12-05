import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import {
  MUTATION_CATEGORIES,
  MUTATION_SCHEMA,
  runVerifierMutationSuite,
} from '../../lib/agent/review/verifierMutations.js';

const trace = linkHeroNames(JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
));

describe('PR-B1: Verification v2 Mutation Test Suite (Tier-0 CI safety net)', () => {
  it('catches 100% of must-catch adversarial mutations (including promoted Verification v2 targets) with 0% false positives on clean controls', async () => {
    const report = await runVerifierMutationSuite(trace);
    expect(report.schema).toBe(MUTATION_SCHEMA);
    // Confirm the >40KB flat & depth-3 oversized fixtures actually hide sentinels past toolContent truncation.
    expect(report.truncated_view_hides_sentinel).toBe(true);
    expect(report.deep_truncated_view_hides_sentinel).toBe(true);

    // 0% false positives across all clean grounded controls (EN, ZH, patch-matched KB, RU/ES disclaimers, KB-backed fix).
    expect(report.controls.total).toBeGreaterThanOrEqual(5);
    expect(report.controls.false_positives, JSON.stringify(report.controls.failures, null, 2)).toBe(0);
    expect(report.controls.passed).toBe(report.controls.total);

    // 100% catch rate across every adversarial mutation class (including promoted v1_known_gaps -> Verification v2).
    expect(report.must_catch.total).toBeGreaterThanOrEqual(31);
    expect(report.must_catch.missed_ids, JSON.stringify(report.results.filter((r) => r.tier === 'must_catch' && !r.caught), null, 2)).toEqual([]);
    expect(report.must_catch.catch_rate).toBe(1);

    for (const cat of MUTATION_CATEGORIES) {
      expect(report.by_category[cat].total).toBeGreaterThan(0);
      expect(report.by_category[cat].catch_rate, `category ${cat} missed: ${report.by_category[cat].missed_ids.join(', ')}`).toBe(1);
    }

    // All 3 prior v1 blind spots have been promoted to must_catch with 0 remaining v2_targets.
    expect(report.v2_targets.total).toBe(0);
  });
});
