/**
 * What a review run keeps of its first draft (plan item 0.2): the draft as submitted, what the check said of it,
 * the problems counted by kind and place with hard apart from soft, and which fields each finding carried.
 * Without these, "every review needs the repair round" could be seen and not explained.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runDeepReview } from '../../lib/agent/deepReview.js';
import { findingShapes, problemCounts } from '../../lib/agent/review/run.js';
import { openAiCompatible, runAgent } from '../../lib/agent/loop.js';
import { storedCheckCounts } from '../../lib/agent/service/reviewRunner.js';
import { failedFileName, planRuns, runAll, serializeEvalReview, serializeFailedRun } from '../../lib/agent/evalRun.js';
import { scoreReview } from '../../lib/agent/evalReview.js';
import { parseName } from '../../scripts/eval-review.mjs';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const scripted = (replies: any[]) => { let i = 0; return async () => replies[Math.min(i++, replies.length - 1)]; };
const call = (name: string, args: any, id: string, extra: any = {}) => ({ id, name, args, ...extra });
const investigate = { toolCalls: [
  call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
  call('immunity_windows', { hero: 'phantom_assassin', watch_hero: 'beastmaster', watch_ability: 'primal_roar' }, 'b'),
  call('death_context', { hero: 'beastmaster', index: 9 }, 'c'),
] };
const good = {
  title: 'Roar was not kept for Phantom Assassin',
  claim: 'Phantom Assassin used Black King Bar 7 times, and only at 27:27 did your Roar land on her.',
  evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: 'At 27:27 Roar landed on Phantom Assassin and she died at 27:38.' }],
  actions: [{ when: 'Their carry holds Black King Bar', do: 'Keep Roar for that hero.', why: 'Primal Roar pierces debuff immunity.' }],
};
const invented = { title: 'Farm', claim: 'At 19:19 your net worth was only 9,876.', evidence: [{ refs: ['fight:99'], fact: 'behind by 4.2k' }], actions: [{ when: 'Behind in gold', do: 'Farm more.', why: 'Gold helps.' }] };
const gamePlan = {
  main_reason: 'your_play',
  why: 'Phantom Assassin used Black King Bar 7 times.',
  tempo_check: [
    { phase: 'mid', should: 'Hold Roar for Phantom Assassin.', actual: 'At 27:27 Roar landed on Phantom Assassin.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: 'At 27:27 Roar landed on Phantom Assassin and she died at 27:38.' }] },
    { phase: 'late', should: 'Keep BKB-piercing lockdown ready.', actual: 'Phantom Assassin used Black King Bar 7 times.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: 'At 27:27 Roar landed on Phantom Assassin and she died at 27:38.' }] },
  ],
};
const submitted = (findings: any[]) => ({ verdict: 'Roar was not kept for Phantom Assassin.', highlights: [], findings, game_plan: gamePlan, blind_spots: [] });

describe('problemCounts / findingShapes', () => {
  it('counts by kind and place, hard apart from soft', () => {
    expect(problemCounts([
      { where: 'finding', kind: 'moment' }, { where: 'finding', kind: 'moment' }, { where: 'fix', kind: 'missing_fix' },
      { where: 'fix', kind: 'quota', soft: true },
    ] as any)).toEqual({ hard: { 'moment@finding': 2, 'missing_fix@fix': 1 }, soft: { 'quota@fix': 1 } });
    expect(problemCounts([])).toEqual({ hard: {}, soft: {} });
    expect(problemCounts(null as any)).toEqual({ hard: {}, soft: {} });
  });

  it('names the fields of each submitted finding, and does not make a list where there is none', () => {
    expect(findingShapes({ findings: [{ title: 't', claim: 'c', evidence: [] }, { fix: 'f' }, 'text', null] })).toEqual([['title', 'claim', 'evidence'], ['fix'], null, null]);
    expect(findingShapes({ findings: [] })).toEqual([]);
    // No list is not an empty list.
    expect(findingShapes({ verdict: 'v' })).toBeNull();
    expect(findingShapes(null)).toBeNull();
    expect(findingShapes({ findings: 'none' })).toBeNull();
  });
});

describe('runDeepReview keeps the first draft', () => {
  it('a draft that passes: the draft, no problems, the shapes — and no repaired draft', async () => {
    const draft = submitted([good]);
    const r: any = await runDeepReview({ complete: scripted([investigate, { toolCalls: [call('submit_review', draft, 's')] }]), trace, hero: 'beastmaster', lang: 'en' });
    expect(r.status).toBe('ok');
    expect(r.first_draft).toEqual({ submitted: draft, problems: [] });
    expect(r.repair_draft).toBeUndefined();
    expect(r.verification).toMatchObject({ repaired: false, first_pass: { hard: {}, soft: {} }, residual: { hard: {}, soft: {} }, shapes: { first: [['title', 'claim', 'evidence', 'actions']] } });
    expect(r.verification.shapes.repair).toBeUndefined();
    expect(r.verification.args_repaired).toBeUndefined();
  });

  it('a draft that needs the repair round: both drafts, and the first one\'s problems counted', async () => {
    const firstDraft = submitted([good, invented]);
    const secondDraft = submitted([good]);
    const r: any = await runDeepReview({ complete: scripted([investigate, { toolCalls: [call('submit_review', firstDraft, 's')] }, { toolCalls: [call('submit_review', secondDraft, 's2')] }]), trace, hero: 'beastmaster', lang: 'en' });
    expect(r.verification.repaired).toBe(true);
    expect(r.first_draft.submitted).toEqual(firstDraft);
    expect(r.first_draft.problems.length).toBe(r.verification.first_pass_problems);
    expect(r.first_draft.problems.some((p: any) => p.where === 'finding' && p.index === 1)).toBe(true);
    expect(r.repair_draft).toEqual({ submitted: secondDraft });
    // Every first-pass problem is in exactly one of the two counts.
    const total = (m: Record<string, number>) => Object.values(m).reduce((a, n) => a + n, 0);
    expect(total(r.verification.first_pass.hard) + total(r.verification.first_pass.soft)).toBe(r.verification.first_pass_problems);
    expect(total(r.verification.first_pass.hard)).toBeGreaterThan(0);
    expect(total(r.verification.residual.hard) + total(r.verification.residual.soft)).toBe(r.verification.problems.length);
    expect(r.verification.shapes).toEqual({ first: [['title', 'claim', 'evidence', 'actions'], ['title', 'claim', 'evidence', 'actions']], repair: [['title', 'claim', 'evidence', 'actions']] });
  });

  it('a finding the repaired draft left without its advice shows in the shapes', async () => {
    // The shape of a stored review that shipped with no advice and nothing dropped: the draft that shipped had no `actions`.
    const { actions: _actions, ...bare } = good;
    const r: any = await runDeepReview({ complete: scripted([investigate, { toolCalls: [call('submit_review', submitted([good, invented]), 's')] }, { toolCalls: [call('submit_review', submitted([bare]), 's2')] }]), trace, hero: 'beastmaster', lang: 'en' });
    expect(r.verification.shapes).toEqual({ first: [['title', 'claim', 'evidence', 'actions'], ['title', 'claim', 'evidence', 'actions']], repair: [['title', 'claim', 'evidence']] });
    expect(r.verification.residual.hard['missing_actions@finding_action']).toBe(1);
    expect(r.review.findings[0].actions).toEqual([]);
  });

  it('a submission that was not valid JSON and had to be repaired is said, with the text as written', async () => {
    const draft = submitted([good]);
    const raw = `${JSON.stringify(draft).slice(0, -1)},}`;
    const r: any = await runDeepReview({ complete: scripted([investigate, { toolCalls: [call('submit_review', draft, 's', { argsRepaired: true, rawArgs: raw })] }]), trace, hero: 'beastmaster', lang: 'en' });
    expect(r.status).toBe('ok');
    expect(r.verification.args_repaired).toBe(true);
    expect(r.first_draft).toEqual({ submitted: draft, args_repaired: true, raw, problems: [] });
  });
});

describe('the model client says when it repaired a submission', () => {
  const clientFor = (args: string, finish = 'tool_calls') => ({ chat: { completions: { create: async () => ({ choices: [{ finish_reason: finish, message: { content: '', tool_calls: [{ id: 'x', type: 'function', function: { name: 'submit_review', arguments: args } }] } }] }) } } });
  const ask = (client: any) => openAiCompatible({ client, model: 'm' })({ system: 's', messages: [], tools: [] });

  it('valid JSON is passed on as it is; broken JSON is repaired, flagged, and kept as written', async () => {
    const ok: any = await ask(clientFor('{"verdict":"v"}'));
    expect(ok.toolCalls[0]).toEqual({ id: 'x', name: 'submit_review', args: { verdict: 'v' } });
    const broken = '{"verdict":"v","findings":[{"title":"t"},],}';
    const fixed: any = await ask(clientFor(broken));
    expect(fixed.toolCalls[0]).toEqual({ id: 'x', name: 'submit_review', args: { verdict: 'v', findings: [{ title: 't' }] }, argsRepaired: true, rawArgs: broken });
    // A reply cut off by the token limit is not repaired (it would be read as a shorter review).
    const cut: any = await ask(clientFor('{"verdict":"v","findings":[{"title":"t"', 'length'));
    expect(cut.toolCalls[0].argsError).toBe(true);
    expect(cut.toolCalls[0].argsRepaired).toBeUndefined();
  });

  it('runAgent carries it to its result', async () => {
    const tools = [{ name: 'submit_review', description: 'd', input_schema: { type: 'object' }, run: async () => ({}) }];
    const base = { system: 's', messages: [{ role: 'user', content: 'go' }], tools, isFinal: (c: any) => c.name === 'submit_review' } as any;
    const plain: any = await runAgent({ ...base, complete: async () => ({ toolCalls: [{ id: 'x', name: 'submit_review', args: { verdict: 'v' } }] }) });
    expect(plain).toMatchObject({ status: 'final', final: { verdict: 'v' } });
    expect('final_repaired' in plain).toBe(false);
    const repaired: any = await runAgent({ ...base, complete: async () => ({ toolCalls: [{ id: 'x', name: 'submit_review', args: { verdict: 'v' }, argsRepaired: true, rawArgs: '{"verdict":"v",}' }] }) });
    expect(repaired).toMatchObject({ status: 'final', final: { verdict: 'v' }, final_repaired: true, final_raw: '{"verdict":"v",}' });
  });
});

describe('what is stored', () => {
  it('the site keeps the counts beside the review, apart from what the page is given; a count the run did not report is not written', () => {
    const counts = { hard: { 'moment@finding': 2 }, soft: { 'quota@fix': 1 } };
    expect(storedCheckCounts({ repaired: true, dropped: 1, rejoined_fixes: 2, first_pass_problems: 3, first_pass: counts, residual: { hard: {}, soft: {} }, shapes: { first: [['title']] }, args_repaired: true, problems: [{ where: 'finding', kind: 'moment', text: 'secret words' }] }))
      .toEqual({ first_pass_problems: 3, first_pass: counts, residual: { hard: {}, soft: {} }, args_repaired: true });
    // An older run's result (or the translation path): nothing is made up for what it does not say.
    expect(storedCheckCounts({ repaired: false, dropped: 0 })).toBeNull();
    expect(storedCheckCounts({ repaired: false, dropped: 0, first_pass: { hard: {} } })).toBeNull();
    expect(storedCheckCounts(null)).toBeNull();
  });

  it('an eval file keeps the drafts and where the review came from', () => {
    const result = { status: 'ok', review: { findings: [] }, verification: { repaired: true }, tool_calls: [{ name: 'a' }], usage: null, steps: 3, seconds: 9, first_draft: { submitted: { findings: [] }, problems: [] }, repair_draft: { submitted: { findings: [] } } };
    const provenance = { commit: 'abc', dirty: false, trace_sha256: 'h' };
    const kept = serializeEvalReview({ job: { match_record: true }, result, model: 'm', provenance });
    expect(kept).toMatchObject({ first_draft: result.first_draft, repair_draft: result.repair_draft, provenance, model: 'm', match_record: true });
    // A result without them (an older runner) gets none.
    const older = serializeEvalReview({ job: { match_record: false }, result: { status: 'ok', review: {}, verification: {}, tool_calls: 3, seconds: 1 }, model: 'm' });
    expect('first_draft' in older || 'repair_draft' in older || 'provenance' in older).toBe(false);
  });

  it('a run that gave no verifiable review is kept beside the reviews and never read as one', async () => {
    expect(failedFileName('9100904020.beastmaster.zh.p133.r2.review.json')).toBe('9100904020.beastmaster.zh.p133.r2.failed.json');
    expect(parseName('9100904020.beastmaster.zh.p133.r2.failed.json')).toBeNull();
    const failed = { status: 'unverified', verification: { repaired: true, problems: [{ where: 'finding', kind: 'moment' }] }, first_draft: { submitted: { findings: [1] }, problems: [] }, usage: { input: 5 }, steps: 4, seconds: 30 };
    expect(serializeFailedRun({ job: { match_record: false }, result: failed, model: 'm', provenance: { commit: 'abc' } })).toEqual({ status: 'unverified', model: 'm', verification: failed.verification, first_draft: failed.first_draft, usage: { input: 5 }, steps: 4, seconds: 30, match_record: false, provenance: { commit: 'abc' } });
    expect(serializeFailedRun({ job: {}, result: { status: 'error:boom' }, model: 'm' })).toEqual({ status: 'error:boom', model: 'm', usage: null, steps: null, seconds: null, match_record: undefined });

    const jobs = planRuns({ games: [{ match_id: 1, hero: 'axe' }], runs: 3, lang: 'en', version: 7, hasTrace: () => true }).jobs;
    const wrote: string[] = []; const kept: [string, string][] = []; let n = 0;
    const out = await runAll({
      jobs, floor: 10, budget: 5, balance: async () => ({ known: true, available: true, total: 100, currency: 'CNY' }),
      generate: async () => { n += 1; if (n === 2) throw new Error('boom'); return n === 3 ? { status: 'unverified', steps: 2 } : { status: 'ok' }; },
      write: async (job: any) => { wrote.push(job.file); },
      writeFailed: async (job: any, r: any) => { kept.push([job.file, r.status]); },
    });
    expect(wrote).toEqual(['1.axe.en.p7.r1.review.json']);
    expect(kept).toEqual([['1.axe.en.p7.r2.review.json', 'error:boom'], ['1.axe.en.p7.r3.review.json', 'unverified']]);
    expect(out.failed.map((f: any) => f.status)).toEqual(['error:boom', 'unverified']);
    // Not being able to keep a failed run does not stop the run.
    const again = await runAll({ jobs: jobs.slice(0, 2), floor: 10, budget: 5, balance: async () => ({ known: true, available: true, total: 100, currency: 'CNY' }), generate: async () => ({ status: 'unverified' }), write: async () => {}, writeFailed: async () => { throw new Error('disk'); } });
    expect(again.failed).toHaveLength(2);
    expect(again.reason).toBe('done');
  });

  it('the scorer reads the hard and soft totals, and has none for a review stored before they were kept', () => {
    const review = { findings: [{ title: 't', claim: 'c', evidence: [], fix: 'f' }], verdict: 'v' };
    const withCounts: any = scoreReview({ review, verification: { repaired: true, dropped: 0, first_pass_problems: 4, first_pass: { hard: { 'moment@finding': 2, 'ref@finding': 1 }, soft: { 'quota@fix': 1 } }, residual: { hard: {}, soft: { 'quota@fix': 1 } } } });
    expect(withCounts.verification).toEqual({ repaired: true, dropped: 0, first_pass_problems: 4, first_pass_hard: 3, first_pass_soft: 1, residual_hard: 0, residual_soft: 1 });
    const older: any = scoreReview({ review, verification: { repaired: true, dropped: 0, first_pass_problems: 4 } });
    expect(older.verification).toEqual({ repaired: true, dropped: 0, first_pass_problems: 4 });
    // A review stored by the site keeps the counts beside `verification`.
    const site: any = scoreReview({ review, verification: { repaired: true, dropped: 0 }, check_counts: { first_pass_problems: 4, first_pass: { hard: { 'moment@finding': 2 }, soft: {} }, residual: { hard: { 'moment@finding': 1 }, soft: {} } } });
    expect(site.verification).toEqual({ repaired: true, dropped: 0, first_pass_problems: 4, first_pass_hard: 2, first_pass_soft: 0, residual_hard: 1, residual_soft: 0 });
  });
});
