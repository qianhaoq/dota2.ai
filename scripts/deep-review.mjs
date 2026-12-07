#!/usr/bin/env node
/**
 * Run the deep-review agent on a match trace and print the verified review.
 *
 *   node scripts/deep-review.mjs <trace.json.gz> --hero <hero> [--lang en|zh|ru|es]
 *                                [--provider deepseek|glm|openai|gemini] [--match <match.json>]
 *                                [--out <file.json>] [--steps]
 *
 * <trace.json.gz> comes from scripts/build-trace.mjs. --match adds the
 * scoreboard and the gold curve (an OpenDota-shaped match JSON; player names
 * and account ids are never sent to the model). --steps prints each tool
 * call to stderr as it happens.
 *
 * Model (--provider, default deepseek): DeepSeek through DEEPSEEK_API_KEY
 * (DEEPSEEK_MODEL, default deepseek-flash). Thinking is on;
 * DEEP_REVIEW_THINKING=disabled turns it off. `--provider glm`: GLM-5.3
 * Flash through GLM_API_KEY, for comparing (lib/agent/evalProviders.js).
 * `--provider openai`: the model OPENAI_MODEL names through OPENAI_API_KEY,
 * as the site asks it (lib/agent/providers.js `firstAsked`; no model is
 * assumed). `--provider gemini`: Gemini 4 Neon (`gemini-4-neon`, or GEMINI_MODEL)
 * through GEMINI_API_KEY via Google's native REST API (`geminiAsked`). Keys are
 * read from the environment only.
 * Exit status: 0 review written · 2 usage · 3 no API key or unreadable input ·
 * 4 the model produced no verifiable review.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import OpenAI from 'openai';
import { EVAL_PROVIDERS, evalProvider } from '../lib/agent/evalProviders.js';
import { firstAsked, geminiAsked } from '../lib/agent/providers.js';
import { completeFor } from '../lib/agent/openaiResponses.js';
import { runDeepReview } from '../lib/agent/deepReview.js';
import { linkHeroNames } from '../packages/review-engine/src/trace/build.js';

const USAGE = 'Usage: node scripts/deep-review.mjs <trace.json.gz> --hero <hero> [--lang en|zh|ru|es] [--provider deepseek|glm|openai|gemini] [--match <match.json>] [--out <file.json>] [--steps]';

export function parseArgs(argv) {
  const o = { hero: null, lang: 'en', provider: 'deepseek', match: null, out: null, steps: false }; const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--steps') o.steps = true;
    else if (['--hero', '--lang', '--provider', '--match', '--out'].includes(a)) { const v = argv[i += 1]; if (!v || v.startsWith('--')) return null; o[a.slice(2)] = v; } else if (a.startsWith('--')) return null;
    else rest.push(a);
  }
  if (rest.length !== 1 || !o.hero || !['en', 'zh', 'ru', 'es'].includes(o.lang) || ![...EVAL_PROVIDERS, 'openai', 'gemini'].includes(o.provider)) return null;
  return { ...o, trace: rest[0] };
}

const readJson = async (path) => { const b = await readFile(path); return JSON.parse((b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b).toString('utf8')); };

async function main(argv) {
  const o = parseArgs(argv);
  if (!o) { console.error(USAGE); return 2; }
  // OpenAI's settings need its key and a model name; Gemini defaults to gemini-4-neon when GEMINI_API_KEY is set.
  const cfg = o.provider === 'openai'
    ? firstAsked(process.env) ?? { ok: false, needs: 'OPENAI_API_KEY' }
    : o.provider === 'gemini'
      ? geminiAsked(process.env) ?? { ok: false, needs: 'GEMINI_API_KEY' }
      : evalProvider(o.provider, process.env);
  if (!cfg.ok) { console.error(`${cfg.needs ?? 'Provider'} is not set.`); return 3; }
  let trace; let match = null;
  try { trace = linkHeroNames(await readJson(o.trace)); if (o.match) match = await readJson(o.match); } catch { console.error('Could not read the trace or match file.'); return 3; }
  const client = cfg.api === 'gemini' ? undefined : new OpenAI({ baseURL: cfg.baseURL, apiKey: cfg.apiKey });
  const started = Date.now();
  const result = await runDeepReview({
    complete: completeFor(cfg, { client }),
    trace, match, hero: o.hero, lang: o.lang,
    onEvent: o.steps ? (e) => { if (e.type === 'tool_start') console.error(`· ${e.name} ${JSON.stringify(e.args)}`); } : undefined,
  });
  const body = JSON.stringify({ ...result, provider: cfg.provider, model: cfg.model, thinking: cfg.thinking, seconds: Math.round((Date.now() - started) / 1000) }, null, 2);
  if (o.out) await writeFile(o.out, `${body}\n`); else console.log(body);
  return result.status === 'ok' ? 0 : result.status === 'unknown_hero' ? 2 : 4;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
