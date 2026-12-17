#!/usr/bin/env node
/**
 * The state of the reviews the site has stored, by prompt version (lib/prodQuality.js): how many needed
 * the repair round, how many still carried a failed fact check, the wait, the tokens, and the kinds of problem
 * a first draft has. No model, no network: it reads a directory of review bundles.
 *
 *   gcloud storage cp 'gs://<bucket>/agent/*.p161.review.json' ./reviews/
 *   node scripts/prod-quality.mjs ./reviews [--version 161 | --since-version 150] [--by version,lang,model,source]
 *                                           [--kinds 8] [--json] [--out report.md]
 *
 * --by: what a row of the table is (default: version). `source` tells reviews written from the replay from those
 * written from the match record alone.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildProdQualityReport, formatProdQualityMarkdown, PROD_QUALITY_GROUP_KEYS } from '../lib/prodQuality.js';

const USAGE = 'Usage: node scripts/prod-quality.mjs <dir> [--version <n>] [--since-version <n>] [--by version,lang,model,source] [--kinds <n>] [--json] [--out <file>]';

/** @param {string[]} argv */
export function parseProdQualityArgs(argv) {
  const o = { dir: null, version: null, sinceVersion: null, by: ['version'], kinds: 8, json: false, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--json') { o.json = true; continue; }
    if (['--version', '--since-version', '--by', '--kinds', '--out'].includes(a)) {
      const v = argv[i + 1];
      if (v == null || v.startsWith('--')) return null;
      i += 1;
      if (a === '--out') o.out = v;
      else if (a === '--by') {
        o.by = v.split(',').map((s) => s.trim()).filter(Boolean);
        if (!o.by.length || o.by.some((b) => !PROD_QUALITY_GROUP_KEYS.includes(b))) return null;
      } else {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1) return null;
        if (a === '--version') o.version = n; else if (a === '--since-version') o.sinceVersion = n; else o.kinds = n;
      }
      continue;
    }
    if (a.startsWith('--') || o.dir) return null;
    o.dir = a;
  }
  return o.dir ? o : null;
}

async function main() {
  const o = parseProdQualityArgs(process.argv.slice(2));
  if (!o) { console.error(USAGE); process.exit(2); }
  const names = (await readdir(o.dir)).filter((n) => n.endsWith('.review.json')).sort();
  const bundles = [];
  let unreadable = 0;
  for (const file of names) {
    try { bundles.push({ file, data: JSON.parse(await readFile(join(o.dir, file), 'utf8')) }); } catch { unreadable += 1; }
  }
  const report = buildProdQualityReport(bundles, { by: o.by, version: o.version, sinceVersion: o.sinceVersion, unreadable });
  const text = o.json ? `${JSON.stringify(report, null, 2)}\n` : formatProdQualityMarkdown(report, { kinds: o.kinds });
  if (o.out) await writeFile(o.out, text); else process.stdout.write(text);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
