#!/usr/bin/env node
/**
 * Regenerates lib/data/reference/data/patch-notes.json: Valve's own notes for a
 * major patch and all subsequent letter updates (e.g. 7.42 + 7.42a), in English
 * and Simplified Chinese, line for line.
 *
 *   node scripts/coach-patch-notes.mjs          # latest major patch + all its letter updates
 *   node scripts/coach-patch-notes.mjs 7.42     # 7.42 + all 7.42* letter updates
 *   node scripts/coach-patch-notes.mjs 7.42a    # 7.42 merged through 7.42a (or 7.42a alone if unlisted)
 *
 * Source: https://www.dota2.com/datafeed/patchnotes?version=<v>&language=…
 * (the data behind https://www.dota2.com/patches/<v>), with hero, ability and
 * item names from Valve's herolist / abilitylist / itemlist in the same two
 * languages. Nothing is paraphrased: a line is Valve's text with its markup
 * removed. The two languages come as two documents of the same shape; the
 * script stops without writing when they do not line up, so a Chinese line
 * can never be paired with another line's English.
 *
 * Shape (mergeReleases):
 *   version, major, released, url, releases: [{ version, released, url }], source, fetched
 *   general: [{ title, patch?, lines }]
 *   heroes:  { <slug>: [{ about, key?, name?, unit?, patch?, lines }] }
 *   items:   { <key>: { name, lines, tag?, neutral?, updates?: [{ patch, lines }] } }
 *   creeps:  [{ name, patch?, lines }]
 * A line is { en, zh } (+ sub: true for a sub-heading inside a section).
 * No key is needed.
 */
import { writeFileSync } from 'node:fs';
import {
  DATAFEED,
  buildReleaseNotes,
  currentReleases,
  fetchBoth,
  majorOf,
  mergeReleases,
} from '../lib/patch/valveNotes.js';

const arg = process.argv[2];
if (arg != null && !/^\d+\.\d+[a-z]?$/.test(arg)) {
  console.error('usage: node scripts/coach-patch-notes.mjs [version, e.g. 7.42]');
  process.exit(2);
}
const OUT = new URL('../lib/data/reference/data/patch-notes.json', import.meta.url);

async function fetchJson(url) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const res = await fetch(url, { headers: { 'user-agent': 'dota2.ai data refresh' } });
    if (res.ok) return res.json();
    await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
  }
  throw new Error(`${url} failed`);
}

const list = (await fetchJson(`${DATAFEED}/patchnoteslist?language=english`))?.patches ?? [];
let wanted;
if (!arg) {
  wanted = currentReleases(list);
  if (!wanted.length) throw new Error('patchnoteslist returned no releases');
} else {
  const names = list.map((p) => p?.patch_name).filter((n) => typeof n === 'string');
  const latest = currentReleases(list);
  if (/^\d+\.\d+$/.test(arg)) {
    wanted = latest[0] === arg ? latest : names.filter((n) => majorOf(n) === arg);
  } else {
    const major = majorOf(arg);
    const ofMajor = names.filter((n) => majorOf(n) === major);
    const upto = ofMajor.indexOf(arg);
    wanted = upto >= 0 ? ofMajor.slice(0, upto + 1) : [arg];
  }
  if (!wanted.length) wanted = [arg];
}

const [heroes, abilityLists, itemLists] = await Promise.all([
  fetchBoth(fetchJson, 'herolist'),
  fetchBoth(fetchJson, 'abilitylist'),
  fetchBoth(fetchJson, 'itemlist'),
]);
const lists = { heroList: heroes.en.result.data.heroes, abilityLists, itemLists };

const releases = [];
for (const version of wanted) {
  const notes = await fetchBoth(fetchJson, `patchnotes?version=${encodeURIComponent(version)}`);
  releases.push(buildReleaseNotes({ version, notes, ...lists }));
}

const out = mergeReleases(releases, new Date().toISOString().slice(0, 10));
const count = (parts) => parts.reduce((a, p) => a + p.lines.length, 0);
const itemLines = Object.values(out.items).reduce(
  (a, it) => a + it.lines.length + (it.updates ?? []).reduce((b, u) => b + u.lines.length, 0),
  0,
);
writeFileSync(OUT, `${JSON.stringify(out)}\n`);
console.error(
  `wrote ${OUT.pathname} (${wanted.join(' + ')}): ${out.general.reduce((a, g) => a + g.lines.length, 0)} general lines, ${Object.keys(out.heroes).length} heroes / ${Object.values(out.heroes).reduce((a, p) => a + count(p), 0)} lines, ${Object.keys(out.items).length} items / ${itemLines} lines, ${out.creeps.length} creeps`,
);
