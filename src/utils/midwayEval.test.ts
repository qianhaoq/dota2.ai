import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MIDWAY_VERIFIER_MUTATIONS,
  evaluateMidwayTier0,
  runMidwayVerifierMutations,
  scoreMidwayLiveReply,
} from '../../lib/agent/midway/eval.js';

const fixture = JSON.parse(readFileSync(new URL('../../evals/pve/cases.json', import.meta.url), 'utf8'));

describe('Midway PvE Tier-0 eval & verifier mutation suite ($0 LLM cost)', () => {
  it('exposes every ground-truth fact across all curated 4-language PvE scenarios', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(15);
    const report = evaluateMidwayTier0(fixture.cases);
    const failures = report.results.filter((r) => !r.ok);
    expect(failures).toEqual([]);
    expect(report.ok).toBe(true);
    // Covers all 4 supported UI languages and all 14 eval tool categories.
    expect(new Set(fixture.cases.map((c: any) => c.lang))).toEqual(new Set(['en', 'zh', 'ru', 'es']));
    const toolsCovered = new Set(fixture.cases.flatMap((c: any) => c.expected_tools));
    expect(toolsCovered.size).toBe(14);
  });

  it('catches 100% of adversarial PvE verifier mutations with zero false positives on clean controls', () => {
    expect(MIDWAY_VERIFIER_MUTATIONS.filter((m) => m.expect_catch).length).toBeGreaterThanOrEqual(12);
    expect(MIDWAY_VERIFIER_MUTATIONS.filter((m) => !m.expect_catch).length).toBeGreaterThanOrEqual(3);
    const report = runMidwayVerifierMutations();
    const failures = report.results.filter((r) => !r.ok);
    expect(failures).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('scores live rubric hits, tool coverage, and must_not violations deterministically', () => {
    const sample = fixture.cases.find((c: any) => c.id === 'sven-cleave-survival-zh');
    const good = scoreMidwayLiveReply(sample, {
      status: 'ok',
      text: 'N5 斯温劈砍基础伤害 2730，30% 减伤后预计掉血 1911，单吃不会倒地。',
      tool_calls: [{ name: 'pve_encounter_math', args: {} }],
      repair_rounds: 0,
      unverified: [],
      usage: { input: 1800, output: 110 },
    });
    expect(good).toMatchObject({ ok: true, clean_first_pass: true, missing_tools: [], missed_hits: [], violated_must_not: [] });

    const bad = scoreMidwayLiveReply(sample, {
      status: 'ok',
      text: '调用 pve_encounter_math 后得出大概 1800 伤害。',
      tool_calls: [],
      repair_rounds: 1,
      unverified: [{ kind: 'raw_key', text: 'pve_encounter_math' }],
    });
    expect(bad.ok).toBe(false);
    expect(bad.missing_tools).toEqual(['pve_encounter_math']);
    expect(bad.violated_must_not).toEqual(['pve_encounter_math']);
  });
});
