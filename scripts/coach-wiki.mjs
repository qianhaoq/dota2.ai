#!/usr/bin/env node
/**
 * Refreshes DOTA2 刀塔百科 (https://wiki.dota2.com.cn/) lossless snapshots under
 * lib/data/wiki/data/. Invoked by .github/scripts/data-refresh.cjs (daily cron)
 * or manually:
 *
 *   node scripts/coach-wiki.mjs                        # refresh lib/data/wiki/data/
 *   node scripts/coach-wiki.mjs --check                # exit 0 if fresh, 10 if upstream changed
 *   node scripts/coach-wiki.mjs --out <dir>            # write to custom cache directory
 *   node scripts/coach-wiki.mjs --dump-images <dir>    # also download mechanism images
 *   node scripts/coach-wiki.mjs --force                # bypass update_time check
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildWikiSnapshot, DEFAULT_WIKI_OUT, destroyWikiAgent, probeWikiFreshness } from '../lib/data/wiki/sync.js';

function parseCliArgs(argv) {
  const opts = { check: false, force: false, outDir: DEFAULT_WIKI_OUT, dumpImagesDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') opts.check = true;
    else if (a === '--force') opts.force = true;
    else if (a === '--out') opts.outDir = resolve(argv[++i]);
    else if (a === '--dump-images') opts.dumpImagesDir = resolve(argv[++i]);
    else throw new Error(`Unknown flag: ${a}`);
  }
  return opts;
}

const opts = parseCliArgs(process.argv.slice(2));
try {
  if (opts.check) {
    const metaPath = join(opts.outDir, 'meta.json');
    const cur = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, 'utf8')) : null;
    const heroNotesPath = join(opts.outDir, 'hero-notes.json');
    const heroAbIds = [];
    if (existsSync(heroNotesPath)) {
      const heroNotes = JSON.parse(readFileSync(heroNotesPath, 'utf8'));
      if (heroNotes && typeof heroNotes === 'object') {
        for (const h of Object.values(heroNotes)) {
          for (const ab of h?.abilities ?? []) {
            if (Number.isInteger(Number(ab?.id)) && Number(ab.id) > 0) heroAbIds.push(Number(ab.id));
          }
        }
      }
    }
    const { wikiPatch, maxUpdate, abilityFreshnessEstablished } = await probeWikiFreshness({ heroAbIds });
    if (
      cur
      && (!heroAbIds.length || abilityFreshnessEstablished)
      && cur.wiki_patch === wikiPatch
      && Number(cur.max_update_time) >= maxUpdate
    ) {
      console.log(`[wiki] up to date (patch=${wikiPatch}, max_update_time=${maxUpdate})`);
      process.exit(0);
    }
    console.log(`[wiki] update available (local=${cur?.wiki_patch}/${cur?.max_update_time} -> remote=${wikiPatch}/${maxUpdate})`);
    process.exit(10);
  }
  await buildWikiSnapshot(opts);
} finally {
  destroyWikiAgent();
}
