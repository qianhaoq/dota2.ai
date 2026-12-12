/**
 * Lazy-loaded static multilingual mechanic alias & glossary tables (`lib/data/wiki/data/glossaries.json`).
 * Self-contained (zero relative imports outside `lib/data/wiki/`) so it works identically in repo,
 * packaged DSH (`data/wiki/glossaries.json`), and packaged CLI (`src/vendor/wiki/`), while preventing
 * esbuild from inlining 37 KB of static dictionary JSON into the DSH host bundle (ADR-005).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

let cached = null;
function loadGlossaries() {
  if (cached) return cached;
  const rels = [
    './data/glossaries.json',
    '../data/wiki/glossaries.json',
    '../../data/wiki/glossaries.json',
    '../../../data/wiki/glossaries.json',
    '../../../lib/data/wiki/data/glossaries.json',
  ];
  for (const r of rels) {
    try {
      const p = fileURLToPath(new URL(r, import.meta.url));
      if (existsSync(p)) {
        cached = JSON.parse(readFileSync(p, 'utf8'));
        return cached;
      }
    } catch { /* ignore non-file URLs */ }
  }
  if (!String(import.meta.url ?? '').startsWith('file:')) {
    for (const p of [
      join(process.cwd(), 'lib/data/wiki/data/glossaries.json'),
      join(process.cwd(), 'data/wiki/glossaries.json'),
    ]) {
      if (existsSync(p)) {
        cached = JSON.parse(readFileSync(p, 'utf8'));
        return cached;
      }
    }
  }
  throw new Error('Wiki glossaries JSON not found: glossaries.json');
}

/** @returns {Record<string, string>} */
function lazyDict(key) {
  let resolved = null;
  const get = () => (resolved ??= loadGlossaries()[key] ?? {});
  return /** @type {Record<string, string>} */ (new Proxy({}, {
    get: (_t, p) => Reflect.get(get(), p),
    has: (_t, p) => Reflect.has(get(), p),
    ownKeys: () => Reflect.ownKeys(get()),
    getOwnPropertyDescriptor: (_t, p) => {
      const d = Reflect.getOwnPropertyDescriptor(get(), p);
      return d ? { ...d, configurable: true } : undefined;
    },
    getPrototypeOf: () => Object.prototype,
  }));
}

export const EN_MECHANIC_ALIASES = lazyDict('EN_MECHANIC_ALIASES');
export const RU_MECHANIC_ALIASES = lazyDict('RU_MECHANIC_ALIASES');
export const ES_MECHANIC_ALIASES = lazyDict('ES_MECHANIC_ALIASES');
export const CN_EN_GLOSSARY = lazyDict('CN_EN_GLOSSARY');
export const CN_RU_GLOSSARY = lazyDict('CN_RU_GLOSSARY');
export const CN_ES_GLOSSARY = lazyDict('CN_ES_GLOSSARY');
