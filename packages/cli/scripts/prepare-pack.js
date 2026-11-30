// npm does not bundle workspace symlinks. Stage the workspace review engine and
// offline wiki query/snapshot data as real directories before `npm pack`.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';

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
}
