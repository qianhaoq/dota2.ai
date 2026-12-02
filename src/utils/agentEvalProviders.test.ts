/**
 * The models the evaluation scripts may call (lib/agent/evalProviders.js): the site's DeepSeek, and GLM-5.3 Flash
 * for a judge that is not the model it grades and for comparing. None of them reaches the site (#447); what the
 * site asks besides DeepSeek is providers.js's `firstAsked` (#633, agentOpenAiFirst.test.ts).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { EVAL_PROVIDERS, DEFAULT_GLM_MODEL, evalProvider } from '../../lib/agent/evalProviders.js';
import { agentModel, agentModels, deepReviewProvider, DEEP_REVIEW_PROVIDERS } from '../../lib/agent/providers.js';
import { AGENT_MODEL_IDS } from '../../lib/agent/models.js';
import { estimatedBalance, hasBalanceEndpoint } from '../../lib/agent/modelBalance.js';
import { REVIEW_COST_ESTIMATE, parseRunArgs, planRuns, runAll, runFileName, spendVerdict } from '../../lib/agent/evalRun.js';
import { JUDGE_COST_ESTIMATE, runJudgeBatch } from '../../lib/agent/evalJudge.js';
import { parseArgs, parseName } from '../../scripts/eval-review.mjs';

const all = { DEEPSEEK_API_KEY: 'sk-d', GLM_API_KEY: 'g.h', KIMI_API_KEY: 'sk-kimi-k' };

describe('evalProvider', () => {
  it('deepseek is the site\'s own settings', () => {
    expect(evalProvider('deepseek', all)).toEqual(deepReviewProvider('deepseek', all));
    expect(evalProvider('deepseek', {})).toEqual({ ok: false, error: 'missing_key', needs: 'DEEPSEEK_API_KEY' });
  });

  it('glm is GLM-5.3 Flash on Zhipu\'s endpoint, always thinking', () => {
    expect(evalProvider('glm', all)).toEqual({ ok: true, provider: 'glm', baseURL: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'g.h', model: 'glm-5.3-flash', thinking: 'enabled', extraBody: { thinking: { type: 'enabled' } } });
    expect(DEFAULT_GLM_MODEL).toBe('glm-5.3-flash');
    // The 5.3 models reject `thinking: disabled`: "disabled" is sent as the lowest effort, and an effort can be named.
    expect(evalProvider('glm', { ...all, DEEP_REVIEW_THINKING: 'disabled' })).toMatchObject({ thinking: 'disabled', extraBody: { thinking: { type: 'enabled' }, reasoning_effort: 'low' } });
    expect((evalProvider('glm', { ...all, GLM_REASONING_EFFORT: 'high' }) as any).extraBody).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    expect((evalProvider('glm', { ...all, GLM_REASONING_EFFORT: 'silly' }) as any).extraBody).toEqual({ thinking: { type: 'enabled' } });
    // Another model of the same provider by name; a name that is not one is not sent.
    expect(evalProvider('glm', { ...all, GLM_MODEL: 'glm-5.3' })).toMatchObject({ model: 'glm-5.3' });
    expect(evalProvider('glm', { ...all, GLM_MODEL: 'x y/../z' })).toMatchObject({ model: 'glm-5.3-flash' });
  });

  it('says which key is missing, and knows no other provider', () => {
    expect(evalProvider('glm', { DEEPSEEK_API_KEY: 'sk-d' })).toEqual({ ok: false, error: 'missing_key', needs: 'GLM_API_KEY' });
    for (const name of ['kimi', 'openai', '', 'constructor', '__proto__']) expect(evalProvider(name, all)).toEqual({ ok: false, error: 'unknown_provider' });
    expect([...EVAL_PROVIDERS]).toEqual(['deepseek', 'glm']);
  });
});

describe('the site still offers DeepSeek only', () => {
  it('a GLM key changes nothing the server resolves', () => {
    expect(agentModels(all).models.map((m) => m.id)).toEqual(['deepseek-flash']);
    expect(agentModel('glm-5.3-flash', all)).toEqual({ ok: false, error: 'unknown_provider' });
    expect(deepReviewProvider('glm', all)).toEqual({ ok: false, error: 'unknown_provider' });
    expect(DEEP_REVIEW_PROVIDERS).toEqual(['deepseek']);
    expect(AGENT_MODEL_IDS).toEqual(['deepseek-flash']);
  });

  it('nothing the server runs imports the scripts\' provider list', () => {
    const read = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
    for (const f of ['server.js', 'lib/agent/router.js', 'lib/agent/service.js', 'lib/agent/service/reviewRunner.js', 'lib/agent/chat.js', 'lib/agent/providers.js', 'lib/agent/models.js', 'packages/dsh/src/llm.js']) {
      expect(read(f), f).not.toContain('evalProviders');
    }
  });

  it('every provider the site offers has a balance that can be read; the estimate is only for the others', () => {
    for (const m of agentModels(all).models) expect(hasBalanceEndpoint(m.provider)).toBe(true);
    expect(hasBalanceEndpoint('glm')).toBe(false);
  });
});

describe('a run on an account whose balance cannot be read is held to its budget by an estimate', () => {
  it('starts at floor + budget and loses what is charged', async () => {
    const m = estimatedBalance({ budget: 1, floor: 10 });
    expect(await m.read()).toEqual({ known: true, available: true, total: 11, currency: 'estimated', estimated: true });
    m.charge(0.25); m.charge(0.25); m.charge(NaN); m.charge(-5);
    expect((await m.read()).total).toBe(10.5);
    // The same verdict a DeepSeek run gets: within the budget go, past it stop.
    expect(spendVerdict({ balance: await m.read(), estimate: 0.25, floor: 10, budget: 1, spent: 0.5 }).go).toBe(true);
    m.charge(0.5);
    expect(spendVerdict({ balance: await m.read(), estimate: 0.25, floor: 10, budget: 1, spent: 1 }).go).toBe(false);
  });

  it('eval-run: a plan over the budget does not start; a run stops when the estimate is spent', async () => {
    const jobs = (n: number) => planRuns({ games: [{ match_id: 9100904020, hero: 'beastmaster' }], runs: n, lang: 'zh', version: 133, hasTrace: () => true, model: 'glm-5.3-flash' }).jobs;
    const over = estimatedBalance({ budget: 0.5, floor: 10 });
    const notStarted = await runAll({ jobs: jobs(3), floor: 10, budget: 0.5, balance: over.read, generate: async () => ({ status: 'ok' }), write: async () => {} });
    expect(notStarted).toMatchObject({ started: false, written: [] });

    const meter = estimatedBalance({ budget: 1, floor: 10 });
    let made = 0;
    const out = await runAll({
      jobs: jobs(4), floor: 10, budget: 1, balance: meter.read, concurrency: 1,
      generate: async () => { made += 1; meter.charge(REVIEW_COST_ESTIMATE); return { status: 'ok' }; },
      write: async () => {},
    });
    expect(out.started).toBe(true);
    expect(made).toBe(4);
    expect(out.spent).toBe(1);
    expect(out.written).toHaveLength(4);
  });

  it('eval-review --judge: the judge runs within its budget and not past it', async () => {
    const reply = { text: JSON.stringify({ must_hit_results: [{ id: 'a', hit: true, reason: 'r' }], must_not_violations: [], coaching_clarity: 4, coaching_insight: 4, coaching_depth: 4, summary: 's' }) };
    const item = (i: number) => ({ file: `f${i}`, match_id: 1, hero: 'axe', lang: 'en', stored: { review: { findings: [{ title: 't', claim: 'c', evidence: [], fix: 'f' }], verdict: 'v' } }, rubric: { match_id: 1, hero: 'axe', must_hit: [{ id: 'a', says: 's' }], must_not: [] } });
    const meter = estimatedBalance({ budget: 2, floor: 10 });
    let calls = 0;
    const complete = async () => { calls += 1; meter.charge(JUDGE_COST_ESTIMATE); return reply; };
    const done = await runJudgeBatch({ items: [item(1), item(2)], complete, balance: meter.read, budget: 2, floor: 10 });
    expect(done).toMatchObject({ started: true, reason: 'done' });
    expect(calls).toBe(2);
    // More reviews than the budget pays for: not started, nothing called.
    const tight = estimatedBalance({ budget: 0.03, floor: 10 });
    const refused = await runJudgeBatch({ items: [item(1), item(2)], complete, balance: tight.read, budget: 0.03, floor: 10 });
    expect(refused.started).toBe(false);
    expect(calls).toBe(2);
  });
});

describe('the scripts\' options', () => {
  it('eval-run takes --provider; a review by another model is named for it and still read by the scorer', () => {
    const base = ['--traces', 't', '--out', 'o'];
    expect(parseRunArgs(base)).toMatchObject({ provider: 'deepseek' });
    expect(parseRunArgs([...base, '--provider', 'glm'])).toMatchObject({ provider: 'glm' });
    for (const bad of ['kimi', 'GLM', '']) expect(parseRunArgs([...base, '--provider', bad])).toBeNull();
    expect(parseRunArgs([...base, '--provider'])).toBeNull();

    const own = runFileName({ match_id: 9100904020, hero: 'beastmaster', lang: 'zh', version: 133, run: 2 });
    expect(own).toBe('9100904020.beastmaster.zh.p133.r2.review.json');
    const other = runFileName({ match_id: 9100904020, hero: 'beastmaster', lang: 'zh', version: 133, run: 2, model: 'glm-5.3-flash' });
    expect(other).toBe('9100904020.beastmaster.zh.p133.m-glm-5.3-flash.r2.review.json');
    expect(parseName(other)).toMatchObject({ match_id: 9100904020, hero: 'beastmaster', lang: 'zh', version: 133, run: 2 });
    expect(parseName(runFileName({ match_id: 1, hero: 'axe', lang: 'en', version: 1, run: 1, model: 'Some Model/v2' }))).toMatchObject({ match_id: 1, run: 1 });
    expect(planRuns({ games: [{ match_id: 1, hero: 'axe' }], runs: 1, lang: 'en', version: 7, hasTrace: () => true, model: 'glm-5.3-flash' }).jobs[0].file).toBe('1.axe.en.p7.m-glm-5.3-flash.r1.review.json');
  });

  it('eval-review takes --judge-provider', () => {
    expect(parseArgs(['dir', '--judge'])).toMatchObject({ judge: true, judgeProvider: 'deepseek' });
    expect(parseArgs(['dir', '--judge', '--judge-provider', 'glm'])).toMatchObject({ judge: true, judgeProvider: 'glm' });
    expect(parseArgs(['dir', '--judge', '--judge-provider', 'kimi'])).toBeNull();
    expect(parseArgs(['dir', '--judge', '--judge-provider'])).toBeNull();
    // Without a judge option nothing about a judge is in the options (as before).
    expect(parseArgs(['dir'])).toEqual({ dir: 'dir', rubrics: 'evals/reviews', allVersions: false, json: null, baseline: null });
  });
});
