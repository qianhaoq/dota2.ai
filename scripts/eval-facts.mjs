#!/usr/bin/env node
/**
 * Free check before a paid eval: do the tools give the review model the facts each rubric's game turns on?
 * (lib/agent/evalFacts.js; a rubric's `facts_exposed`.) No model, no network: the review's own toolkit on the trace.
 *
 *   node scripts/eval-facts.mjs --traces <dir of <match>.trace.json.gz> [--rubrics evals/reviews] [--lang zh]
 *
 * Exit status: 0 every listed fact is there · 1 some are not · 2 usage · 3 no rubric with facts_exposed has a trace.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { checkFactsExposed } from '../lib/agent/evalFacts.js';
import { reviewToolkit } from '../lib/agent/deepReview.js';
import { linkHeroNames } from '../packages/review-engine/src/trace/index.js';
import { loadRubrics } from './eval-review.mjs';

const arg = (name, dflt = null) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };

const traceFileFor = (tracesDir, matchId) => {
  for (const name of [`${matchId}.trace.json.gz`, `trace-${matchId}.json.gz`]) {
    const file = join(tracesDir, name);
    if (existsSync(file)) return file;
  }
  return null;
};

async function main() {
  const traces = arg('traces');
  if (!traces) { console.error('usage: node scripts/eval-facts.mjs --traces <dir> [--rubrics evals/reviews] [--lang zh]'); return 2; }
  const rubrics = await loadRubrics(arg('rubrics', 'evals/reviews'));
  const lang = arg('lang', 'zh');
  let ran = 0; let bad = 0;
  for (const [key, rubric] of rubrics) {
    if (!Array.isArray(rubric.facts_exposed) || !rubric.facts_exposed.length) continue;
    const file = traceFileFor(traces, rubric.match_id);
    if (!file) { console.log(`${key}: no trace in ${traces}`); continue; }
    const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(file)).toString()));
    const kit = reviewToolkit({ trace, hero: rubric.hero, lang, webSearch: null });
    const { checked, failed } = await checkFactsExposed(rubric, kit);
    ran += 1; if (failed.length) bad += 1;
    console.log(`${key}: ${checked - failed.length}/${checked} facts as listed`);
    for (const f of failed) console.log(`  ${f.want === 'has' ? 'MISSING' : 'PRESENT'}  ${f.tool} ${f.path}`);
  }
  if (!ran) { console.error('No rubric with facts_exposed has a trace here.'); return 3; }
  return bad ? 1 : 0;
}

main().then((code) => { process.exitCode = code; });
