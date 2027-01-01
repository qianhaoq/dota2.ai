import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkFactsExposed } from '../../lib/agent/evalFacts.js';

const fixtures = 'packages/review-engine/test/fixtures';
const corpus = 'evals/reviews';
const sample = '9100904020.beastmaster.json';

function run(traces: string, rubrics = corpus, lang = 'zh') {
  const { status, stdout, stderr } = spawnSync(process.execPath, [
    'scripts/eval-facts.mjs', '--traces', traces, '--rubrics', rubrics, '--lang', lang,
  ], { encoding: 'utf8' });
  return { status, log: stdout + stderr };
}

it.each(['zh', 'en', 'ru', 'es'])('%s executes every committed seat, counting shared matches once', lang => {
  const rubrics = readdirSync(corpus).filter(f => f.endsWith('.json'))
    .map(f => JSON.parse(readFileSync(join(corpus, f), 'utf8')));
  const seats = rubrics.length;
  const approved = rubrics.filter(r => r.status === 'approved').length;
  const draft = seats - approved;
  const matches = new Set(rubrics.map(r => r.match_id)).size;
  const facts = rubrics.flatMap(r => r.facts_exposed).reduce((n, spec) =>
    n + (spec.has?.length ?? 0) + (spec.lacks?.length ?? 0), 0);
  expect(seats).toBeGreaterThanOrEqual(16);
  expect(matches).toBeGreaterThanOrEqual(14);
  expect(facts).toBeGreaterThanOrEqual(201);
  const { status, log } = run(fixtures, corpus, lang);
  expect(status, log).toBe(0);
  expect(log).toContain(`${seats}/${seats} rubrics (approved ${approved}/${approved}, draft ${draft}/${draft})`);
  expect(log).toContain(`${matches}/${matches} matches, ${facts}/${facts} facts checked, 0 failed`);
  for (const r of rubrics) expect(log).toContain(`${r.match_id}.${r.hero}: `);
}, 20_000);

describe('free preflight fails closed', () => {
  let dir: string;
  let rubrics: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'eval-facts-'));
    rubrics = join(dir, 'rubrics');
    mkdirSync(rubrics);
    copyFileSync(join(corpus, sample), join(rubrics, sample));
    copyFileSync(join(fixtures, 'trace-9100904020.json.gz'), join(dir, '9100904020.trace.json.gz'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reports all missing or unusable seats even when a real match passes', () => {
    for (const name of ['9004052517.disruptor', '9081160964.centaur', '9091400302.ursa']) {
      copyFileSync(join(corpus, name + '.json'), join(rubrics, name + '.json'));
    }
    copyFileSync(join(dir, '9100904020.trace.json.gz'), join(dir, 'trace-9081160964.json.gz'));
    writeFileSync(join(dir, '9091400302.trace.json.gz'), 'broken gzip');
    const { status, log } = run(dir, rubrics);
    expect(status, log).toBe(3);
    expect(log).toContain('9100904020.beastmaster: 18/18');
    expect(log).toContain('9004052517.disruptor: no trace');
    expect(log).toContain('9081160964.centaur: wrong trace schema or match ID');
    expect(log).toContain('9091400302.ursa:');
    expect(log).toContain('1/4 rubrics');
    expect(log).toContain('1/4 matches, 18/41 facts checked');
  });

  it('rejects an unparseable or duplicate rubric even alongside a valid one', () => {
    writeFileSync(join(rubrics, 'invalid.json'), '{');
    expect(run(dir, rubrics)).toMatchObject({ status: 3, log: expect.stringContaining('invalid review rubric') });
    copyFileSync(join(corpus, sample), join(rubrics, 'invalid.json'));
    expect(run(dir, rubrics)).toMatchObject({ status: 3, log: expect.stringContaining('duplicate rubric') });
  });

  it('distinguishes an absent hero and empty checks from a real missing fact', () => {
    const r = JSON.parse(readFileSync(join(rubrics, sample), 'utf8'));
    writeFileSync(join(rubrics, 'other.json'), JSON.stringify({ ...r, hero: 'missing_hero' }));
    writeFileSync(join(rubrics, 'empty.json'), JSON.stringify({ ...r, hero: 'axe', facts_exposed: [] }));
    const { status, log } = run(dir, rubrics);
    expect(status).toBe(3);
    expect(log).toContain('missing facts_exposed');
    expect(log).toContain('hero not found in trace');
    const bad = { ...r, facts_exposed: [{ tool: 'match_brief', has: ['nonexistent_field'] }] };
    const single = join(dir, 'single');
    mkdirSync(single);
    writeFileSync(join(single, sample), JSON.stringify(bad));
    expect(run(dir, single)).toMatchObject({ status: 1, log: expect.stringContaining('MISSING  match_brief nonexistent_field') });
  });

  it('does not count a failed tool or a malformed selector as proof of absence', async () => {
    const rubric = { facts_exposed: [{ tool: 'lookup', lacks: ['field'] }] };
    for (const runTool of [() => { throw new Error('offline'); }, () => ({ error: 'unknown_tool' }), () => null]) {
      await expect(checkFactsExposed(rubric, { runTool })).rejects.toThrow(/lookup/);
    }
    await expect(checkFactsExposed({ facts_exposed: [{ tool: 'lookup', lacks: ['items[bad'] }] }, {
      runTool: () => ({}),
    })).rejects.toThrow(/invalid fact paths/);
  });
});
