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

describe('PR-A1: Verifier Mutation Test Suite (Tier-0 CI safety net)', () => {
  it('catches 100% of must-catch adversarial mutations with 0% false positives on clean EN/ZH/KB controls', async () => {
    const report = await runVerifierMutationSuite(trace);
    expect(report.schema).toBe(MUTATION_SCHEMA);
    // Confirm the >40KB oversized fixture actually hides sentinel 87654 past toolContent truncation.
    expect(report.truncated_view_hides_sentinel).toBe(true);

    // 0% false positives across all clean grounded controls (EN, ZH, patch-matched KB, RU/ES disclaimers).
    expect(report.controls.false_positives, JSON.stringify(report.controls.failures, null, 2)).toBe(0);
    expect(report.controls.passed).toBe(report.controls.total);

    // 100% catch rate across every must-catch adversarial mutation class.
    expect(report.must_catch.total).toBeGreaterThanOrEqual(25);
    expect(report.must_catch.missed_ids, JSON.stringify(report.results.filter((r) => r.tier === 'must_catch' && !r.caught), null, 2)).toEqual([]);
    expect(report.must_catch.catch_rate).toBe(1);

    for (const cat of MUTATION_CATEGORIES.filter((c) => c !== 'v1_known_gaps')) {
      expect(report.by_category[cat].total).toBeGreaterThan(0);
      expect(report.by_category[cat].catch_rate, `category ${cat} missed: ${report.by_category[cat].missed_ids.join(', ')}`).toBe(1);
    }

    // Quantify documented Verification v1 blind spots (PR-B1 Verification v2 targets):
    // all 3 known v1 gaps are currently missed in v1; PR-B1 will promote them to must_catch with catch_rate = 1.
    expect(report.v2_targets.total).toBe(3);
    expect(report.v2_targets.missed_ids).toEqual([
      'v2_target_truncation_tail_hallucination',
      'v2_target_fix_fabricated_balance_numbers',
      'v2_target_cross_card_global_pool_bleed',
    ]);
  });
});
