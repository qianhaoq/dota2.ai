import { describe, expect, it } from 'vitest';
import { buildProdQualityReport, formatProdQualityMarkdown, reviewRow } from '../../lib/prodQuality.js';
import { parseProdQualityArgs } from '../../scripts/prod-quality.mjs';

/** A stored review bundle as the site writes it, with only the fields the report reads. */
function bundle(over: Record<string, unknown> = {}) {
  return {
    schema: 'dota2.ai/deep-review-bundle@1',
    model: 'deepseek-flash',
    latency_ms: 140_000,
    repair_rounds: 1,
    steps: 9,
    tool_calls: 16,
    truncation_retries: 0,
    tool_stats: { answers: 16, largest: 30_000, chars_total: 190_000, cut: [], ref_opens: 0 },
    verification: { repaired: true, dropped: 0 },
    usage: {
      input: 400_000, output: 40_000, input_uncached: 80_000,
      stages: {
        first: { input: 300_000, output: 30_000, steps: 8, tool_calls: 16 },
        repair: { input: 100_000, output: 10_000, steps: 1, tool_calls: 0, repair_mode: 'full' },
      },
    },
    check_counts: {
      first_pass_problems: 5,
      first_pass: { hard: { 'moment@finding': 3, 'number@finding': 1 }, soft: { 'key@finding': 1 } },
      residual: { hard: { 'moment@finding': 1 }, soft: {} },
    },
    review: { findings: [{}, {}, {}] },
    ...over,
  };
}

describe('prod-quality: what the stored reviews say about themselves (#623 0.4)', () => {
  it('reads one bundle: version, language and source from its name, the rest from what it holds', () => {
    const row = reviewRow('9100904020.sand_king.en.p161.review.json', bundle());
    expect(row).toMatchObject({
      match_id: 9100904020, hero: 'sand_king', version: 161, lang: 'en', model: 'deepseek-flash', source: 'replay',
      latency_ms: 140_000, repaired: true, dropped: 0, findings: 3, tool_calls: 16,
      input: 400_000, input_uncached: 80_000, output: 40_000, repair_input: 100_000, repair_output: 10_000,
      first_pass_problems: 5, first_hard: { 'moment@finding': 3, 'number@finding': 1 }, residual_hard: { 'moment@finding': 1 },
    });
    // Written from the match record alone (no replay): the store names it `.od`.
    expect(reviewRow('9100904020.sand_king.en.p161.od.review.json', bundle())?.source).toBe('match_record');
    // Not a review bundle: other files of the store, and a name that is not one of its keys.
    expect(reviewRow('9100904020.sand_king.en.p161.unverified.json', bundle())).toBeNull();
    expect(reviewRow('9100904020.trace.json.gz', bundle())).toBeNull();
    expect(reviewRow('9100904020.sand_king.en.p161.review.json', null)).toBeNull();
  });

  it('where the wait went: each stage\'s own time, unknown for an older bundle and for a stage taken up after a restart', () => {
    const name = '9100904020.sand_king.en.p161.review.json';
    // An older bundle holds the whole wait only.
    expect(reviewRow(name, bundle())).toMatchObject({ latency_ms: 140_000, first_ms: null, repair_ms: null });
    expect(reviewRow(name, bundle({ stage_ms: { first: 95_000, repair: 35_000 } }))).toMatchObject({ first_ms: 95_000, repair_ms: 35_000 });
    // No repair round ran: no time was spent repairing — zero, known.
    expect(reviewRow(name, bundle({ repair_rounds: 0, stage_ms: { first: 95_000 } }))).toMatchObject({ first_ms: 95_000, repair_ms: 0 });
    // The first draft was taken up after a restart: its time is not known, the repair round's is.
    expect(reviewRow(name, bundle({ stage_ms: { first: null, repair: 35_000 } }))).toMatchObject({ first_ms: null, repair_ms: 35_000 });
    expect(reviewRow(name, bundle({ stage_ms: { first: 95_000, repair: null } }))).toMatchObject({ first_ms: 95_000, repair_ms: null });
    // The bundle says a repair round ran and holds no time for it, or does not say how many ran: unknown, not zero.
    expect(reviewRow(name, bundle({ stage_ms: { first: 95_000 } }))).toMatchObject({ repair_ms: null });
    expect(reviewRow(name, bundle({ repair_rounds: undefined, stage_ms: { first: 95_000 } }))).toMatchObject({ repair_ms: null });
    // Not a record of times: nothing is read from it.
    for (const stage_ms of [null, [95_000, 35_000], 'fast', { first: -1, repair: 'x' }]) expect(reviewRow(name, bundle({ stage_ms })), JSON.stringify(stage_ms)).toMatchObject({ first_ms: null, repair_ms: null });

    // The share of the wait: only for a review written in one go. One taken up after a restart stores the wait of its
    // last process — a 100 s first draft before the restart, then a 10 s repair round, would read as 91% repair.
    expect(reviewRow(name, bundle({ stage_ms: { first: 95_000, repair: 35_000 } }))?.repair_share_of_wait).toBe(0.25);
    expect(reviewRow(name, bundle({ repair_rounds: 0, stage_ms: { first: 95_000 } }))?.repair_share_of_wait).toBe(0);
    expect(reviewRow(name, bundle({ latency_ms: 11_000, stage_ms: { first: null, repair: 10_000 } }))).toMatchObject({ repair_ms: 10_000, repair_share_of_wait: null });
    expect(reviewRow(name, bundle({ stage_ms: { first: 95_000, repair: null } }))?.repair_share_of_wait).toBeNull();
    // No whole wait to take a share of, or a part larger than the whole: unknown.
    expect(reviewRow(name, bundle({ latency_ms: undefined, stage_ms: { first: 95_000, repair: 35_000 } }))?.repair_share_of_wait).toBeNull();
    expect(reviewRow(name, bundle({ latency_ms: 0, stage_ms: { first: 0, repair: 0 } }))?.repair_share_of_wait).toBeNull();
    expect(reviewRow(name, bundle({ latency_ms: 30_000, stage_ms: { first: 95_000, repair: 35_000 } }))?.repair_share_of_wait).toBeNull();
    expect(reviewRow(name, bundle())?.repair_share_of_wait).toBeNull();

    const report = buildProdQualityReport([
      { file: '1.axe.zh.p161.review.json', data: bundle({ stage_ms: { first: 95_000, repair: 35_000 } }) },                        // 35 of 140 s
      { file: '2.lina.zh.p161.review.json', data: bundle({ latency_ms: 100_000, repair_rounds: 0, stage_ms: { first: 90_000 } }) }, // none of 100 s
      { file: '3.zuus.zh.p161.review.json', data: bundle({ latency_ms: 110_000, stage_ms: { first: null, repair: 100_000 } }) },   // taken up after a restart
      { file: '4.lion.zh.p161.review.json', data: bundle() },                                                                      // older: says nothing
      { file: '5.puck.zh.p161.review.json', data: bundle({ latency_ms: 150_000, stage_ms: { first: 60_000, repair: 60_000 } }) },  // 60 of 150 s
    ]);
    const g = report.groups[0];
    expect(g.first_s).toEqual({ known: 3, p50: 90, p90: 95 });
    // The restarted review's repair round still counts as a repair round's time…
    expect(g.repair_s).toEqual({ known: 4, p50: 35, p90: 100 });
    // …and not in the share: 0, 0.25 and 0.4 — its 100 of 110 s is not among them.
    expect(g.repair_share_of_wait).toEqual({ known: 3, p50: 0.25, p90: 0.4 });
    expect(formatProdQualityMarkdown(report)).toContain('- Where the wait went: first draft p50 90 s (3 reviews), repair round p50 35 s (4); the repair round is 25% of the wait at p50 (3 written in one go)');
    // Bundles that hold no stage times: said so, not 0 s.
    const older = buildProdQualityReport([{ file: '4.lion.zh.p161.review.json', data: bundle() }]);
    expect(older.groups[0].repair_share_of_wait).toEqual({ known: 0, p50: null, p90: null });
    expect(formatProdQualityMarkdown(older)).toContain('- Where the wait went: not recorded in these bundles');
  });

  it('a first draft that passed has no repair stage: zero repair tokens, not unknown', () => {
    const clean = bundle({
      repair_rounds: 0,
      verification: { repaired: false, dropped: 0 },
      usage: { input: 300_000, output: 30_000, input_uncached: 70_000, stages: { first: { input: 300_000, output: 30_000 } } },
      check_counts: { first_pass_problems: 0, first_pass: { hard: {}, soft: {} }, residual: { hard: {}, soft: {} } },
    });
    const row = reviewRow('9100904021.axe.zh.p161.review.json', clean);
    expect(row).toMatchObject({ repaired: false, repair_input: 0, repair_output: 0, first_hard: {}, residual_hard: {} });
  });

  it('a bundle that does not hold a field is unknown there, and is left out of that rate — never counted as clean', () => {
    // Blank the source: an older bundle with none of the check, usage-stage or verification fields.
    const old = bundle();
    for (const key of ['check_counts', 'verification', 'usage', 'repair_rounds', 'latency_ms', 'tool_stats', 'tool_calls', 'steps', 'truncation_retries']) delete (old as any)[key];
    (old as any).review = {};
    const row = reviewRow('9100904022.lina.en.p161.review.json', old)!;
    for (const key of ['latency_ms', 'repaired', 'dropped', 'findings', 'tool_calls', 'input', 'repair_input', 'repair_output', 'first_pass_problems', 'first_hard', 'residual_hard']) {
      expect(row[key], key).toBeNull();
    }

    const report = buildProdQualityReport([
      { file: '9100904020.sand_king.en.p161.review.json', data: bundle() },
      { file: '9100904022.lina.en.p161.review.json', data: old },
    ]);
    const g = report.groups[0];
    expect(g.reviews).toBe(2);
    expect(g.repaired).toEqual({ known: 1, yes: 1, rate: 1 });
    expect(g.residual_hard).toEqual({ known: 1, yes: 1, rate: 1 });
    expect(g.dropped).toEqual({ known: 1, yes: 0, rate: 0 });
    expect(g.latency_s).toEqual({ known: 1, p50: 140, p90: 140 });
    expect(g.first_pass_hard.known).toBe(1);

    // With nothing known the rate is unknown, and the page says so with a dash, not 0%.
    const onlyOld = buildProdQualityReport([{ file: '9100904022.lina.en.p161.review.json', data: old }]);
    expect(onlyOld.groups[0].repaired).toEqual({ known: 0, yes: 0, rate: null });
    expect(onlyOld.groups[0].latency_s.p50).toBeNull();
    const page = formatProdQualityMarkdown(onlyOld);
    expect(page).toContain('| p161 | 1 | – | – | – | – / – | – | – (–) | – | – / – | – |');
    expect(page).toContain('First draft, failed fact checks: not recorded in these bundles.');
    expect(page).not.toMatch(/\b0%/);
  });

  it('token counts a provider did not report are unknown, not zero and not a total', () => {
    // lib/agent/usage.js marks them `source: null`: the counters beside it are placeholders, or only part of the run.
    const file = '9100904023.zeus.en.p161.review.json';
    const placeholders = bundle({ usage_source: null, usage: { input: 0, output: 0, input_uncached: null, source: null, stages: { first: { input: 0, output: 0, source: null } } } });
    const partial = bundle({ usage_source: null, usage: { input: 120_000, output: 9_000, input_uncached: 30_000, source: null, stages: { first: { input: 120_000, output: 9_000, source: 'provider_usage' }, repair: { input: 0, output: 0, source: null } } } });
    for (const b of [placeholders, partial]) {
      expect(reviewRow(file, b)).toMatchObject({ input: null, input_uncached: null, output: null, repair_input: null, repair_output: null });
    }
    // Only the top-level marker, or only the one inside `usage`, says the same.
    expect(reviewRow(file, bundle({ usage_source: null }))!.input).toBeNull();
    expect(reviewRow(file, bundle({ usage: { input: 5, output: 5, source: null, stages: {} } }))!.output).toBeNull();
    // Counters with no marker at all and nothing counted: nothing was measured.
    expect(reviewRow(file, bundle({ usage: { input: 0, output: 0, stages: {} } }))!.input).toBeNull();
    // The whole run reported, the repair round's own share not: the totals are known, its share is not.
    const repairUnknown = bundle({ usage_source: 'provider_usage', usage: { input: 400_000, output: 40_000, input_uncached: 80_000, source: 'provider_usage', stages: { first: { input: 300_000, output: 30_000, source: 'provider_usage' }, repair: { input: 0, output: 0, source: null } } } });
    expect(reviewRow(file, repairUnknown)).toMatchObject({ input: 400_000, output: 40_000, repair_input: null, repair_output: null });

    // In the report they stay out of the percentiles and the shares, and the rest of the bundle still counts.
    const report = buildProdQualityReport([
      { file: '1.axe.en.p161.review.json', data: bundle() },
      { file: '2.lina.en.p161.review.json', data: placeholders },
      { file: '3.zeus.en.p161.review.json', data: partial },
    ]);
    const g = report.groups[0];
    expect(g.reviews).toBe(3);
    expect(g.repaired.known).toBe(3);
    expect(g.tokens.input).toEqual({ known: 1, p50: 400_000, p90: 400_000 });
    expect(g.tokens.output).toEqual({ known: 1, p50: 40_000, p90: 40_000 });
    expect(g.tokens.repair_share_of_input).toEqual({ known: 1, p50: 0.25, p90: 0.25 });
    expect(g.tokens.repair_share_of_output.known).toBe(1);
  });

  it('counts the findings that give the player nothing to do, in either shape the advice has had', () => {
    const file = '9100904024.lina.en.p161.review.json';
    const withAdvice = { title: 't', actions: [{ when: 'w', do: 'Buy Black King Bar after Radiance', why: 'y' }] };
    const row = (findings: unknown) => reviewRow(file, bundle({ review: { findings } }))!;
    expect(row([withAdvice, withAdvice]).findings_without_advice).toBe(0);
    // Today's shape with nothing in it, the older `fix` line left blank, and the "0" a bug once shipped as advice.
    expect(row([withAdvice, { title: 't', actions: [] }, { title: 't', actions: [{ when: 'w', do: '  ' }] }, { title: 't', fix: '' }, { title: 't', fix: '0' }, { title: 't' }]).findings_without_advice).toBe(5);
    expect(row([{ title: 't', fix: 'Carry a Town Portal Scroll from minute 10' }]).findings_without_advice).toBe(0);
    // A finding that cannot be read, or no list of findings: not known, which is not "all of them have advice".
    expect(row([withAdvice, null]).findings_without_advice).toBeNull();
    expect(row('none').findings_without_advice).toBeNull();
    expect(reviewRow(file, bundle({ review: undefined }))!.findings_without_advice).toBeNull();
  });

  it('counts both spellings of full item analysis once per review, for the same hero only (#626)', () => {
    const call = (args: Record<string, unknown>) => ({ name: 'item_analysis', args, ok: true });
    const implicit = call({ hero: 'omniknight' });
    const full = call({ mode: 'full', hero: 'omniknight' });
    const logs = [
      [implicit, full, full, implicit],
      [full, { name: 'game_state' }, implicit],
      [implicit, implicit, call({ hero: 'ursa', mode: 'full' })],
      [full, full, { ...implicit, ok: false }],
      [implicit, call({ hero: 'omniknight', mode: 'timeline' }), call({ hero: 'omniknight', mode: null })],
      [implicit, call({ hero: 'omniknight', mode: 'full', extra: 1 }), { ...full, name: 'other' }],
      [implicit],
      [full],
      [],
    ];
    const records = logs.map((log, i) => ({
      file: `${i + 1}.ursa.ru.p187.review.json`, data: bundle({ tool_call_log: log, tool_calls: log.length }),
    }));
    expect(records.map(({ file, data }) => reviewRow(file, data)!.item_analysis_both_defaults))
      .toEqual([true, true, false, false, false, false, false, false, false]);
    const report = buildProdQualityReport(records);
    expect(report.groups[0].item_analysis_both_defaults).toEqual({ known: 9, yes: 2, rate: 2 / 9 });
    expect(formatProdQualityMarkdown(report)).toContain('with and without `mode: "full"` · 22% (2/9)');
    expect(JSON.stringify(report)).not.toContain('omniknight');
    // A discarded repair still ran the tool. Its call remains only in the full log.
    expect(reviewRow(records[0].file, bundle({ tool_calls: 1, tool_call_log: [implicit, full] }))!.item_analysis_both_defaults).toBe(true);
  });

  it('excludes missing or incomplete logs and copied translation logs from item analysis rates', () => {
    const file = '1.ursa.ru.p187.review.json';
    const call = { name: 'item_analysis', args: { hero: 'ursa' }, ok: true };
    const full = { ...call, args: { hero: 'ursa', mode: 'full' } };
    const records = [
      {}, { tool_call_log: null }, { tool_call_log: [] }, { tool_call_log: [null] },
      { tool_call_log: [call, { ...full, ok: undefined }] },
      { tool_call_log: [call, { ...full, args: {} }] },
      { tool_call_log: [call, full], translated_from: 'en', tool_calls: 0 },
    ].map((over) => ({ file, data: bundle({ tool_calls: 1, ...over }) }));
    for (const { data } of records) expect(reviewRow(file, data)!.item_analysis_both_defaults).toBeNull();
    const report = buildProdQualityReport(records);
    expect(report.groups[0].item_analysis_both_defaults).toEqual({ known: 0, yes: 0, rate: null });
  });

  it('names the tools whose answer was cut for length, and leaves a bundle without that list out', () => {
    const file = '9100904025.juggernaut.en.p161.review.json';
    const cut = bundle({ tool_stats: { answers: 15, largest: 40_158, cut: [{ tool: 'economy_and_tempo', hero: 'juggernaut', chars: 40_158 }, { tool: 'economy_and_tempo', chars: 39_000 }, 'fight_report', { chars: 5 }] } });
    expect(reviewRow(file, cut)!.tool_answers_cut).toEqual({ economy_and_tempo: 2, fight_report: 1, unnamed: 1 });
    expect(reviewRow(file, bundle())!.tool_answers_cut).toEqual({});
    expect(reviewRow(file, bundle({ tool_stats: { answers: 3 } }))!.tool_answers_cut).toBeNull();
    expect(reviewRow(file, bundle({ tool_stats: undefined }))!.tool_answers_cut).toBeNull();

    const withAdvice = { title: 't', actions: [{ when: 'w', do: 'd' }] };
    const report = buildProdQualityReport([
      { file: '1.axe.en.p161.review.json', data: bundle({ review: { findings: [withAdvice] } }) },
      { file: '2.lina.en.p161.review.json', data: bundle({ review: { findings: [withAdvice, { title: 't', fix: '0' }] }, truncation_retries: 2 }) },
      { file: '3.juggernaut.en.p161.review.json', data: { ...cut, review: { findings: [withAdvice] } } },
      // No findings: nothing to give advice on, so it is not in the advice rate's count.
      { file: '4.zeus.en.p161.review.json', data: bundle({ review: { findings: [] }, tool_stats: undefined }) },
    ]);
    const g = report.groups[0];
    expect(g.advice_missing).toEqual({ known: 3, yes: 1, rate: 1 / 3 });
    expect(g.no_findings).toMatchObject({ known: 4, yes: 1 });
    expect(g.tool_answer_cut).toEqual({ known: 3, yes: 1, rate: 1 / 3 });
    expect(g.tools_cut.kinds.map((x: any) => [x.kind, x.reviews, x.total])).toEqual([['economy_and_tempo', 1, 2], ['fight_report', 1, 1], ['unnamed', 1, 1]]);
    const md = formatProdQualityMarkdown(report);
    expect(md).toContain('- A finding with no advice: 33% (1/3)');
    expect(md).toContain('- No findings at all: 25% (1/4)');
    expect(md).toContain('- A tool answer cut for length: 33% (1/3): `economy_and_tempo` in 1, `fight_report` in 1, `unnamed` in 1');
    expect(md).toContain('- The model\'s output ran into its limit and was asked again: 25% (1/4)');
  });

  it('an older bundle states the repair round only through its round count', () => {
    const b = bundle({ verification: undefined, repair_rounds: 0 });
    expect(reviewRow('9100904020.sand_king.en.p150.review.json', b)?.repaired).toBe(false);
    expect(reviewRow('9100904020.sand_king.en.p150.review.json', bundle({ verification: undefined, repair_rounds: 2 }))?.repaired).toBe(true);
  });

  it('summarizes by version, newest first, with rates, percentiles and the kinds of problem', () => {
    const passed = bundle({
      latency_ms: 90_000,
      repair_rounds: 0,
      verification: { repaired: false, dropped: 0 },
      usage: { input: 200_000, output: 20_000, input_uncached: 60_000, stages: { first: { input: 200_000, output: 20_000 } } },
      check_counts: { first_pass_problems: 0, first_pass: { hard: {}, soft: {} }, residual: { hard: {}, soft: {} } },
    });
    const report = buildProdQualityReport([
      { file: '1.axe.en.p161.review.json', data: bundle() },
      { file: '2.lina.zh.p161.review.json', data: bundle({ latency_ms: 200_000, verification: { repaired: true, dropped: 2 } }) },
      { file: '3.zeus.zh.p161.review.json', data: passed },
      { file: '4.axe.en.p160.review.json', data: bundle() },
      { file: '5.axe.en.p161.unverified.json', data: {} },
    ], { unreadable: 1 });
    expect(report).toMatchObject({ schema: 'dota2.ai/prod-quality@1', by: ['version'], reviews: 4, not_review_bundles: 1, unreadable: 1 });
    expect(report.groups.map((g: any) => g.key.version)).toEqual([161, 160]);
    const g = report.groups[0];
    expect(g.reviews).toBe(3);
    expect(g.repaired).toEqual({ known: 3, yes: 2, rate: 2 / 3 });
    expect(g.residual_hard).toEqual({ known: 3, yes: 2, rate: 2 / 3 });
    expect(g.dropped).toEqual({ known: 3, yes: 1, rate: 1 / 3 });
    expect(g.latency_s).toEqual({ known: 3, p50: 140, p90: 200 });
    expect(g.tokens.input.p50).toBe(400_000);
    expect(g.tokens.repair_share_of_input.p50).toBe(0.25);
    expect(g.tokens.repair_share_of_output.p50).toBe(0.25);
    expect(g.first_pass_problems).toEqual({ known: 3, mean: 10 / 3 });
    // In how many reviews a kind showed, and how many times in all — most reviews first.
    expect(g.first_pass_hard).toEqual({
      known: 3,
      kinds: [{ kind: 'moment@finding', reviews: 2, total: 6 }, { kind: 'number@finding', reviews: 2, total: 2 }],
    });
    expect(g.residual_hard_kinds.kinds).toEqual([{ kind: 'moment@finding', reviews: 2, total: 2 }]);

    const page = formatProdQualityMarkdown(report);
    expect(page).toContain('| p161 | 3 | 67% (2/3) | 67% (2/3) | 33% (1/3) | 140 / 200 | 16 | 400k (80k) | 40k | 25% / 25% | 3.3 |');
    expect(page).toContain('| `moment@finding` | 2 (67%) | 6 |');
    expect(page).toContain('1 file(s) could not be read as JSON');
  });

  it('filters by version and groups by what is asked for', () => {
    const files = [
      { file: '1.axe.en.p161.review.json', data: bundle() },
      { file: '2.lina.zh.p161.review.json', data: bundle() },
      { file: '3.axe.zh.p161.od.review.json', data: bundle() },
      { file: '4.axe.en.p150.review.json', data: bundle() },
      { file: '5.axe.en.p140.review.json', data: bundle() },
    ];
    expect(buildProdQualityReport(files, { version: 161 }).reviews).toBe(3);
    expect(buildProdQualityReport(files, { sinceVersion: 150 }).groups.map((g: any) => g.key.version)).toEqual([161, 150]);
    const byLang = buildProdQualityReport(files, { version: 161, by: ['lang', 'source'] });
    expect(byLang.groups.map((g: any) => [g.key.lang, g.key.source, g.reviews])).toEqual([
      ['en', 'replay', 1], ['zh', 'match_record', 1], ['zh', 'replay', 1],
    ]);
    // An unknown grouping is not guessed at: the default stands.
    expect(buildProdQualityReport(files, { by: ['mood'] }).by).toEqual(['version']);
  });

  it('parses its arguments and refuses what it does not know', () => {
    expect(parseProdQualityArgs(['./reviews'])).toMatchObject({ dir: './reviews', by: ['version'], version: null, kinds: 8, json: false });
    expect(parseProdQualityArgs(['./reviews', '--version', '161', '--by', 'version,lang', '--kinds', '5', '--json', '--out', 'r.md']))
      .toMatchObject({ dir: './reviews', version: 161, by: ['version', 'lang'], kinds: 5, json: true, out: 'r.md' });
    expect(parseProdQualityArgs(['./reviews', '--since-version', '150'])?.sinceVersion).toBe(150);
    for (const bad of [[], ['--json'], ['a', 'b'], ['a', '--by', 'mood'], ['a', '--version', 'x'], ['a', '--version'], ['a', '--nope']]) {
      expect(parseProdQualityArgs(bad), bad.join(' ')).toBeNull();
    }
  });
});
