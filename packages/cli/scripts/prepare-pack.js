// npm does not bundle workspace symlinks. Stage the workspace review engine and
// offline wiki query/snapshot data as real directories before `npm pack`.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const destination = new URL('../node_modules/@dota2ai/review-engine/', import.meta.url);
rmSync(destination, { recursive: true, force: true });
mkdirSync(destination, { recursive: true });
for (const entry of ['package.json', 'src', 'data']) {
  cpSync(new URL(`../../review-engine/${entry}`, import.meta.url), new URL(entry, destination), { recursive: true });
}

const wikiSrcRoot = new URL('../../../lib/data/wiki/', import.meta.url);
if (existsSync(wikiSrcRoot)) {
  const wikiVendor = new URL('../src/vendor/wiki/', import.meta.url);
  rmSync(wikiVendor, { recursive: true, force: true });
  mkdirSync(wikiVendor, { recursive: true });
  for (const file of ['query.js', 'sync.js', 'live.js']) {
    cpSync(new URL(file, wikiSrcRoot), new URL(file, wikiVendor));
  }
  const wikiData = new URL('../data/wiki/', import.meta.url);
  rmSync(wikiData, { recursive: true, force: true });
  mkdirSync(wikiData, { recursive: true });
  cpSync(new URL('data/', wikiSrcRoot), wikiData, { recursive: true });

  // Bundle compact Valve English ability display names so `dota2ai wiki sync`
  // from a packaged CLI preserves canonical `en` ability names without repo files.
  const enAbilities = {};
  const constAbsUrl = new URL('../../../lib/data/constants/abilities.json', import.meta.url);
  if (existsSync(constAbsUrl)) {
    const constAbs = JSON.parse(readFileSync(constAbsUrl, 'utf8'));
    for (const [k, v] of Object.entries(constAbs)) {
      if (v?.dname) enAbilities[k] = String(v.dname).trim();
    }
  }
  const refAbsUrl = new URL('../../../lib/data/reference/data/abilities.json', import.meta.url);
  if (existsSync(refAbsUrl)) {
    const refAbs = JSON.parse(readFileSync(refAbsUrl, 'utf8'));
    for (const list of Object.values(refAbs?.heroes ?? {})) {
      for (const a of Array.isArray(list) ? list : []) {
        if (a?.id && a?.en) enAbilities[a.id] = String(a.en).trim();
      }
    }
  }
  if (Object.keys(enAbilities).length) {
    writeFileSync(new URL('en-abilities.json', wikiData), `${JSON.stringify(enAbilities)}\n`);
  }
}

const kbDataSrc = new URL('../../../lib/data/kb/data/', import.meta.url);
if (existsSync(kbDataSrc)) {
  const kbDataDest = new URL('../data/kb/', import.meta.url);
  rmSync(kbDataDest, { recursive: true, force: true });
  mkdirSync(kbDataDest, { recursive: true });
  cpSync(kbDataSrc, kbDataDest, { recursive: true });
}
