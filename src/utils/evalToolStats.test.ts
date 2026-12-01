import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BETTER, compareSummaries, scoreReview, summarize, toolStatsOf } from '../../lib/agent/evalReview.js';
import { serializeEvalReview } from '../../lib/agent/evalRun.js';
import { emptyUsage } from '../../lib/agent/usage.js';
import { formatEfficiencyComparison, main as evalReviewMain } from '../../scripts/eval-review.mjs';

function makeStored(overrides: Record<string, any> = {}) {
  return {
    review: {
      schema: 'dota2.ai/deep-review@1',
      match_id: 9100904020,
      hero: 'beastmaster',
      lang: 'zh',
      verdict: '11 次阵亡里 7 次死于幻影刺客。',
      highlights: [],
      findings: [{ title: '团战切入', claim: '30:26 团战中团队阵亡 5 人。', fix: '等队友就位再开团。', evidence: [{ refs: ['fights:beastmaster:11'], clock: '30:26', fact: '30:26 团战阵亡 5 人' }] }],
      chapters: [{ topic: 'midgame', title: '中期团战', analysis: '30:26 团战决定走向。', evidence: [{ refs: ['fights:beastmaster:11'], clock: '30:26', fact: '30:26 团战' }] }],
      game_plan: { main_reason: 'enemy_play', why: '幻影刺客击杀你 7 次。' },
      blind_spots: ['无战争迷雾'],
    },
    verification: { repaired: false, dropped: 0, first_pass_problems: 0 },
    ...overrides,
  };
}

describe('PR-21a: serializeEvalReview preserves #538 tool_stats and usage_source', () => {
  it('writes tool_stats and usage_source alongside legacy tool_calls count and tool names', () => {
    const toolStats = {
      answers: 8,
      largest: 51200,
      chars_total: 120400,
      cut: [{ tool: 'death_context', hero: 'beastmaster', chars: 51200 }],
      ref_opens: 2,
    };
    const out = serializeEvalReview({
      job: { match_record: true },
      model: 'deepseek-chat',
      result: {
        review: makeStored().review,
        verification: { repaired: false, dropped: 0 },
        tool_calls: [{ name: 'match_overview', args: {} }, { name: 'death_context', args: { hero: 'beastmaster' } }],
        tool_stats: toolStats,
        usage: { input: 24000, output: 1200, source: 'provider_usage' },
        usage_source: 'provider_usage',
        steps: 6,
        repair_rounds: 0,
        truncation_retries: 0,
        duplicate_tool_calls: 0,
        seconds: 18.4,
      },
    });
    expect(out.tool_calls).toBe(2);
    expect(out.tools).toEqual(['match_overview', 'death_context']);
    expect(out.tool_stats).toEqual(toolStats);
    expect(out.usage_source).toBe('provider_usage');
    expect(out.steps).toBe(6);
    expect(out.repair_rounds).toBe(0);
    expect(out.truncation_retries).toBe(0);
    expect(out.duplicate_tool_calls).toBe(0);
    expect(out.match_record).toBe(true);

    // Explicit null usage_source is preserved (Unknown is not false), and absent tool_stats / counters stay omitted.
    const unknownUsage = serializeEvalReview({
      job: { match_record: false },
      model: 'deepseek-chat',
      result: {
        review: makeStored().review,
        verification: { repaired: false, dropped: 0 },
        tool_calls: 3,
        usage: emptyUsage(),
        usage_source: null,
        steps: 4,
        seconds: 10,
      },
    });
    expect(unknownUsage).not.toHaveProperty('tool_stats');
    expect(unknownUsage).not.toHaveProperty('repair_rounds');
    expect(unknownUsage).not.toHaveProperty('truncation_retries');
    expect(unknownUsage).not.toHaveProperty('duplicate_tool_calls');
    expect(unknownUsage.usage_source).toBeNull();
    expect(unknownUsage.tool_calls).toBe(3);
    expect(unknownUsage.tools).toBeNull();
  });
});

describe('PR-21a: toolStatsOf & summarize (#538 truncation and per-step token telemetry)', () => {
  it('returns null when tool_stats is absent or invalid, and never coerces corrupted cut arrays to had_cut=false', () => {
    expect(toolStatsOf(makeStored())).toBeNull();
    expect(toolStatsOf(makeStored({ tool_stats: null }))).toBeNull();
    expect(toolStatsOf(makeStored({ tool_stats: [] }))).toBeNull();
    expect(toolStatsOf(makeStored({ tool_stats: {} }))).toBeNull();

    // Corrupted element inside cut[] must leave cut/cut_count/had_cut null rather than silently reporting 0 cuts.
    const damaged = toolStatsOf(makeStored({
      tool_stats: {
        answers: 5,
        largest: 18000,
        chars_total: 42000,
        ref_opens: 1,
        cut: [{ tool: 'death_context', chars: 55000 }, { bad: true }],
      },
    }));
    expect(damaged).toEqual({
      answers: 5,
      largest: 18000,
      chars_total: 42000,
      ref_opens: 1,
      cut: null,
      cut_count: null,
      had_cut: null,
    });
  });

  it('aggregates mixed historical and #538 reviews without diluting denominators or turning unknown into 0', () => {
    const legacy = scoreReview(makeStored({
      usage: emptyUsage(),
      usage_source: null,
      steps: 5,
    }));
    expect(legacy.tool_stats).toBeNull();
    expect(legacy.tokens_per_step).toBeNull();

    const zeroSteps = scoreReview(makeStored({
      usage: { input: 10000, output: 1000, source: 'provider_usage' },
      usage_source: 'provider_usage',
      steps: 0,
    }));
    expect(zeroSteps.tokens_per_step).toBeNull();

    const withCut = scoreReview(makeStored({
      usage: { input: 50000, output: 2000, source: 'provider_usage' },
      usage_source: 'provider_usage',
      steps: 4,
      tool_stats: {
        answers: 10,
        largest: 68000,
        chars_total: 150000,
        cut: [
          { tool: 'death_context', hero: 'beastmaster', chars: 68000 },
          { tool: 'economy_and_tempo', hero: 'beastmaster', chars: 53000 },
        ],
        ref_opens: 3,
      },
    }));
    expect(withCut.tokens_per_step).toBe(13000);
    expect(withCut.tool_stats?.had_cut).toBe(true);
    expect(withCut.tool_stats?.cut_count).toBe(2);

    const uncut = scoreReview(makeStored({
      usage: { input: 20000, output: 1000, source: 'provider_usage' },
      usage_source: 'provider_usage',
      steps: 3,
      tool_stats: {
        answers: 6,
        largest: 19000,
        chars_total: 70000,
        cut: [],
        ref_opens: 1,
      },
    }));
    expect(uncut.tokens_per_step).toBe(7000);
    expect(uncut.tool_stats?.had_cut).toBe(false);

    // Mixed batch: only the 2 reviews with tool_stats enter the denominator (1/2 = 0.5, NOT 1/4 = 0.25).
    const mixed = summarize([legacy, zeroSteps, withCut, uncut]);
    expect(mixed.tool_cut_rate).toBe(0.5);
    expect(mixed.tool_cut_total).toBe(2);
    expect(mixed.cut_by_tool).toEqual({ death_context: 1, economy_and_tempo: 1 });
    expect(mixed.largest_tool_chars_max).toBe(68000);
    expect(mixed.tool_chars_total_mean).toBe(110000);
    expect(mixed.ref_opens_mean).toBe(2);
    expect(mixed.tokens_per_step_mean).toBe(10000);

    // All-historical batch: every tool_stats aggregate stays strictly null.
    const allLegacy = summarize([legacy, zeroSteps]);
    expect(allLegacy.tool_cut_rate).toBeNull();
    expect(allLegacy.tool_cut_total).toBeNull();
    expect(allLegacy.cut_by_tool).toBeNull();
    expect(allLegacy.largest_tool_chars_max).toBeNull();
    expect(allLegacy.tool_chars_total_mean).toBeNull();
    expect(allLegacy.ref_opens_mean).toBeNull();
    expect(allLegacy.tokens_per_step_mean).toBeNull();

    // Observed zero-cut batch distinguishes 0 / {} from null.
    const allUncut = summarize([uncut]);
    expect(allUncut.tool_cut_rate).toBe(0);
    expect(allUncut.tool_cut_total).toBe(0);
    expect(allUncut.cut_by_tool).toEqual({});
  });

  it('preserves unknown wiki outcome telemetry on historical and mixed-version tool_call_log entries (Unknown is not false)', () => {
    // Historical log entry with kind='wiki' but no wiki_* outcome booleans: wiki_calls is known,
    // while truncated/patch_mismatch/upstream_empty MUST remain absent (never coerced to 0).
    const historicalLog = makeStored({
      tool_call_log: [
        { name: 'reference_lookup', args: { kind: 'wiki', query: 'dispel' }, ok: true },
        { name: 'reference_lookup', args: { kind: 'abilities', hero: 'beastmaster' }, ok: true },
      ],
    });
    const histStats = toolStatsOf(historicalLog);
    expect(histStats?.reference_lookup_by_kind).toEqual({ abilities: 1, wiki: 1 });
    expect(histStats?.wiki_calls).toBe(1);
    expect(histStats?.wiki_truncated).toBeUndefined();
    expect(histStats?.wiki_patch_mismatch).toBeUndefined();
    expect(histStats?.wiki_upstream_empty).toBeUndefined();

    // Partially instrumented review (one wiki call has flags, one lacks them): outcomes stay unknown.
    const partialLog = makeStored({
      tool_call_log: [
        { name: 'reference_lookup', args: { kind: 'wiki' }, ok: true, wiki_truncated: false, wiki_patch_mismatch: false, wiki_upstream_empty: false },
        { name: 'reference_lookup', args: { kind: 'wiki' }, ok: true },
      ],
    });
    const partialStats = toolStatsOf(partialLog);
    expect(partialStats?.wiki_calls).toBe(2);
    expect(partialStats?.wiki_truncated).toBeUndefined();
    expect(partialStats?.wiki_patch_mismatch).toBeUndefined();
    expect(partialStats?.wiki_upstream_empty).toBeUndefined();

    // Fully instrumented review records exact counts (including explicit 0).
    const instrumentedLog = makeStored({
      tool_call_log: [
        { name: 'reference_lookup', args: { kind: 'wiki' }, ok: true, wiki_truncated: true, wiki_patch_mismatch: false, wiki_upstream_empty: true },
        { name: 'reference_lookup', args: { kind: 'wiki' }, ok: true, wiki_truncated: false, wiki_patch_mismatch: false, wiki_upstream_empty: false },
      ],
    });
    const instStats = toolStatsOf(instrumentedLog);
    expect(instStats?.wiki_calls).toBe(2);
    expect(instStats?.wiki_truncated).toBe(1);
    expect(instStats?.wiki_patch_mismatch).toBe(0);
    expect(instStats?.wiki_upstream_empty).toBe(1);

    const histScore = scoreReview(historicalLog);
    const instScore = scoreReview(instrumentedLog);
    const noWikiScore = scoreReview(makeStored({
      tool_call_log: [{ name: 'match_overview', args: {}, ok: true }],
    }));

    // Pure historical batch: wiki_calls=1, all 3 outcome totals strictly null.
    const histSum = summarize([histScore]);
    expect(histSum.wiki_calls).toBe(1);
    expect(histSum.wiki_truncated).toBeNull();
    expect(histSum.wiki_patch_mismatch).toBeNull();
    expect(histSum.wiki_upstream_empty).toBeNull();

    // Mixed historical + instrumented batch: wiki_calls=3, all 3 outcome totals stay null
    // so missing historical telemetry never undercounts wiki failures.
    const mixedSum = summarize([histScore, instScore]);
    expect(mixedSum.wiki_calls).toBe(3);
    expect(mixedSum.wiki_truncated).toBeNull();
    expect(mixedSum.wiki_patch_mismatch).toBeNull();
    expect(mixedSum.wiki_upstream_empty).toBeNull();

    // Instrumented wiki review alongside a non-wiki review sums accurately.
    const cleanSum = summarize([instScore, noWikiScore]);
    expect(cleanSum.wiki_calls).toBe(2);
    expect(cleanSum.wiki_truncated).toBe(1);
    expect(cleanSum.wiki_patch_mismatch).toBe(0);
    expect(cleanSum.wiki_upstream_empty).toBe(1);
  });

  it('flags tool_cut_rate regressions in compareSummaries without gating raw token jitter in BETTER', () => {
    expect(BETTER.tool_cut_rate).toBe(-1);
    expect(BETTER).not.toHaveProperty('tokens_per_step_mean');

    const before = { tool_cut_rate: 0.1, tokens_per_step_mean: 10000 };
    const worse = compareSummaries(before, { tool_cut_rate: 0.5, tokens_per_step_mean: 10050 });
    expect(worse.worse).toEqual([{ key: 'tool_cut_rate', before: 0.1, after: 0.5 }]);
    expect(worse.better).toEqual([]);

    const improved = compareSummaries({ tool_cut_rate: 0.5 }, { tool_cut_rate: 0 });
    expect(improved.better).toEqual([{ key: 'tool_cut_rate', before: 0.5, after: 0 }]);
    expect(improved.worse).toEqual([]);
  });

  it('scripts/eval-review.mjs prints cut_by_tool breakdown and writes tool_stats summary into --json output', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-tool-stats-'));
    const outPath = join(dir, 'summary.json');
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => { logs.push(args.join(' ')); });
    try {
      const payload = serializeEvalReview({
        job: { match_record: true },
        model: 'deepseek-chat',
        result: {
          review: makeStored().review,
          verification: { repaired: false, dropped: 0, first_pass_problems: 0 },
          tool_calls: [{ name: 'death_context', args: { hero: 'beastmaster' } }],
          tool_stats: {
            answers: 7,
            largest: 54000,
            chars_total: 112000,
            cut: [{ tool: 'death_context', hero: 'beastmaster', chars: 54000 }],
            ref_opens: 2,
          },
          usage: { input: 36000, output: 1200, source: 'provider_usage' },
          usage_source: 'provider_usage',
          steps: 4,
          seconds: 15,
        },
      });
      writeFileSync(join(dir, '9100904020.beastmaster.zh.p105.r1.review.json'), JSON.stringify(payload));
      const code = await evalReviewMain([dir, '--rubrics', join(dir, 'no-rubrics'), '--json', outPath]);
      expect(code).toBe(0);
      expect(logs.some((l) => l.includes('Cut tool answers (> maxToolChars): death_context 1'))).toBe(true);
      const written = JSON.parse(readFileSync(outPath, 'utf8'));
      expect(written.latest.tool_cut_rate).toBe(1);
      expect(written.latest.tool_cut_total).toBe(1);
      expect(written.latest.cut_by_tool).toEqual({ death_context: 1 });
      expect(written.latest.largest_tool_chars_max).toBe(54000);
      expect(written.latest.tool_chars_total_mean).toBe(112000);
      expect(written.latest.ref_opens_mean).toBe(2);
      expect(written.latest.tokens_per_step_mean).toBe(9300);
    } finally {
      logSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tracks tool_error_count/tool_errors_by_name, pooled cache/repair telemetry (unjudged in BETTER), and read-only baseline comparison', async () => {
    // Historical tool_call_log lacking boolean `ok` must NOT emit tool_error_count / tool_errors_by_name.
    const noOkLog = toolStatsOf(makeStored({
      tool_call_log: [{ name: 'match_overview', args: {} }],
    }));
    expect(noOkLog).toBeNull();

    // Empty tool_call_log array establishes zero tool errors.
    const emptyLog = toolStatsOf(makeStored({ tool_call_log: [] }));
    expect(emptyLog).toMatchObject({ tool_error_count: 0, tool_errors_by_name: {} });

    // Pooled cache_hit_rate and repair_token_share + tool errors across mixed batch.
    const r1 = scoreReview(makeStored({
      usage: {
        input: 10000,
        output: 1000,
        input_uncached: 1000,
        cache_read: 9000,
        source: 'provider_usage',
        stages: { first: { input: 10000, output: 1000, source: 'provider_usage' } },
      },
      usage_source: 'provider_usage',
      steps: 4,
      tool_calls: 6,
      repair_rounds: 0,
      duplicate_tool_calls: 0,
      tool_call_log: [
        { name: 'match_overview', args: {}, ok: true },
        { name: 'death_context', args: { index: 1 }, ok: false },
      ],
    }));
    const r2 = scoreReview(makeStored({
      usage: {
        input: 20000,
        output: 2000,
        input_uncached: 10000,
        cache_read: 10000,
        source: 'provider_usage',
        stages: {
          first: { input: 15000, output: 1500, source: 'provider_usage' },
          repair: { input: 5000, output: 500, source: 'provider_usage' },
        },
      },
      usage_source: 'provider_usage',
      steps: 8,
      tool_calls: 10,
      repair_rounds: 1,
      duplicate_tool_calls: 2,
      tool_call_log: [
        { name: 'death_context', args: { index: 2 }, ok: false },
        { name: 'reference_lookup', args: { kind: 'wiki' }, ok: false },
      ],
    }));
    const rHistorical = scoreReview(makeStored({ usage: emptyUsage(), usage_source: null }));

    const sum = summarize([r1, r2, rHistorical]);
    expect(sum.steps_mean).toBe(6);
    expect(sum.tool_calls_mean).toBe(8);
    expect(sum.input_uncached_mean).toBe(5500);
    expect(sum.cache_read_mean).toBe(9500);
    // Weighted pooled cache_hit_rate: (9000 + 10000) / (10000 + 20000) = 19000 / 30000 = 0.63 (not unweighted 0.7)
    expect(sum.cache_hit_rate).toBe(0.63);
    expect(sum.output_tokens_mean).toBe(1500);
    // Weighted pooled repair_token_share: (0 + 5500) / (11000 + 22000) = 5500 / 33000 = 0.17
    expect(sum.repair_token_share).toBe(0.17);
    expect(sum.tool_error_count).toBe(3);
    expect(sum.tool_errors_by_name).toEqual({ death_context: 2, reference_lookup: 1 });
    expect(sum.duplicate_tool_calls_mean).toBe(1);

    // None of the 10 new efficiency/cache/error aggregates may be added to BETTER.
    for (const k of [
      'steps_mean', 'tool_calls_mean', 'input_uncached_mean', 'cache_read_mean',
      'cache_hit_rate', 'output_tokens_mean', 'repair_token_share',
      'tool_error_count', 'tool_errors_by_name', 'duplicate_tool_calls_mean',
    ]) {
      expect(BETTER).not.toHaveProperty(k);
    }

    // formatEfficiencyComparison omits when both sides are all null, and renders read-only block otherwise.
    expect(formatEfficiencyComparison({}, {})).toBe('');
    const block = formatEfficiencyComparison(
      { tokens_per_review: 20000, cache_hit_rate: 0.5, tool_error_count: 1 },
      { tokens_per_review: 15000, cache_hit_rate: 0.8, tool_error_count: 0 },
    );
    expect(block).toContain('Efficiency & cache (read-only, not judged):');
    expect(block).toContain('tokens_per_review: 20000 → 15000');
    expect(block).toContain('cache_hit_rate: 50% → 80% (+30pp)');

    // CLI prints Tool errors and read-only Efficiency & cache block even when baseline comparison exits 1.
    const dir = mkdtempSync(join(tmpdir(), 'eval-eff-cmp-'));
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...args) => { logs.push(args.join(' ')); });
    try {
      const payload = serializeEvalReview({
        job: { match_record: true },
        model: 'deepseek-chat',
        result: {
          review: makeStored().review,
          verification: { repaired: false, dropped: 0, first_pass_problems: 5 },
          tool_calls: [{ name: 'death_context', args: {} }],
          tool_call_log: [{ name: 'death_context', args: {}, ok: false }],
          usage: { input: 20000, output: 1000, input_uncached: 4000, cache_read: 16000, source: 'provider_usage', stages: { first: { input: 20000, output: 1000, source: 'provider_usage' } } },
          usage_source: 'provider_usage',
          steps: 4,
          repair_rounds: 0,
          duplicate_tool_calls: 0,
          seconds: 12,
        },
      });
      writeFileSync(join(dir, '9100904020.beastmaster.zh.p123.r1.review.json'), JSON.stringify(payload));
      const basePath = join(dir, 'baseline.json');
      writeFileSync(basePath, JSON.stringify({
        latest: { first_pass_problems_mean: 0, tokens_per_review: 25000, cache_hit_rate: 0.5 },
      }));
      const code = await evalReviewMain([dir, '--rubrics', join(dir, 'none'), '--baseline', basePath]);
      expect(code).toBe(1);
      expect(logs.some((l) => l.includes('Tool errors (ok=false): death_context 1'))).toBe(true);
      expect(logs.some((l) => l.includes('Efficiency & cache (read-only, not judged):'))).toBe(true);
    } finally {
      logSpy.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
