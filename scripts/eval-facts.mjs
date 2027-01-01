#!/usr/bin/env node
/**
 * Check every review rubric with the real lookup tools. No model, no network.
 *   node scripts/eval-facts.mjs --traces <dir> [--rubrics evals/reviews] [--lang zh]
 * Exit 0 all facts covered, 1 failed check, 2 usage, 3 incomplete coverage.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { checkFactsExposed } from '../lib/agent/evalFacts.js';
import { reviewToolkit } from '../lib/agent/deepReview.js';
import { linkHeroNames, TRACE_SCHEMA } from '../packages/review-engine/src/trace/index.js';
import { loadRubrics } from './eval-review.mjs';

function readTrace(dir, id) {
  const file = [`${id}.trace.json.gz`, `trace-${id}.json.gz`].map(n => join(dir, n)).find(existsSync);
  if (!file) throw new Error(`no trace in ${dir}`);
  const trace = JSON.parse(gunzipSync(readFileSync(file)).toString());
  if (trace?.schema !== TRACE_SCHEMA || trace.match_id !== id) throw new Error(`wrong trace schema or match ID in ${file}`);
  return linkHeroNames(trace);
}

async function main() {
  const { values: { traces, rubrics: dir, lang } } = parseArgs({ options: {
    traces: { type: 'string' }, rubrics: { type: 'string', default: 'evals/reviews' }, lang: { type: 'string', default: 'zh' },
  } });
  if (!traces || !['en', 'zh', 'ru', 'es'].includes(lang)) {
    console.error('usage: node scripts/eval-facts.mjs --traces <dir> [--rubrics evals/reviews] [--lang zh]');
    return 2;
  }
  const rubrics = await loadRubrics(dir, { strict: true });
  if (!rubrics.size) throw new Error(`no rubrics in ${dir}`);
  const expected = new Set();
  const covered = new Set();
  const counts = { approved: { total: 0, ran: 0 }, draft: { total: 0, ran: 0 } };
  let listed = 0;
  let checked = 0;
  let failures = 0;
  for (const [key, rubric] of rubrics) {
    expected.add(rubric.match_id);
    try {
      if (!Object.hasOwn(counts, rubric.status)) throw new Error('invalid rubric status');
      const group = counts[rubric.status];
      group.total += 1;
      if (!Array.isArray(rubric.facts_exposed) || !rubric.facts_exposed.length) throw new Error('missing facts_exposed');
      for (const spec of rubric.facts_exposed) {
        for (const fields of [spec?.has, spec?.lacks]) if (Array.isArray(fields)) listed += fields.length;
      }
      const trace = readTrace(traces, rubric.match_id);
      const kit = reviewToolkit({ trace, hero: rubric.hero, lang, webSearch: null });
      if (!kit) throw new Error('hero not found in trace');
      const result = await checkFactsExposed(rubric, kit);
      covered.add(rubric.match_id);
      group.ran += 1;
      checked += result.checked;
      failures += result.failed.length;
      console.log(`${key}: ${result.checked - result.failed.length}/${result.checked} facts as listed (${rubric.status})`);
      for (const f of result.failed) console.log(`  ${f.want === 'has' ? 'MISSING' : 'PRESENT'}  ${f.tool} ${f.path}`);
    } catch (error) {
      console.error(`${key}: ${error.message}`);
    }
  }
  const { approved, draft } = counts;
  const ran = approved.ran + draft.ran;
  console.log(`Coverage: ${ran}/${rubrics.size} rubrics (approved ${approved.ran}/${approved.total}, draft ${draft.ran}/${draft.total}), `
    + `${covered.size}/${expected.size} matches, ${checked}/${listed} facts checked, ${failures} failed`);
  if (ran !== rubrics.size || checked !== listed) return 3;
  return failures ? 1 : 0;
}

main().then(code => { process.exitCode = code; }).catch(error => {
  console.error(error.message);
  process.exitCode = error.code?.startsWith('ERR_PARSE_ARGS') ? 2 : 3;
});
