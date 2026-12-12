/**
 * Shared lazy JSON data loader for `lib/data/` snapshots (ADR-005).
 *
 * Uses `readFileSync` + in-memory cache (never static `createRequire` or ESM JSON
 * imports) so `packages/dsh` esbuild never inlines megabytes of JSON into
 * `packages/dsh/lib/index.js` and startup `import()` does zero disk I/O until
 * a tool actually accesses a table.
 *
 * Resolves both repository layout (`lib/data/<relPath>`) and packaged DSH plugin
 * layout (`../data/<relPath>` relative to `lib/index.js`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cache = new Map();

function candidatePaths(relPath) {
  const clean = String(relPath ?? '').replace(/^\/+/, '');
  // `packages/dsh/scripts/pack.mjs` stages the repository's `lib/data/kb/data/`
  // directory as `data/kb/` in the plugin archive, so a caller that names a
  // repository-layout path (`kb/data/<file>`) has no matching file once packaged.
  // Resolve that flattened spelling too, without giving up the repository layout.
  const cleans = [clean];
  if (clean.startsWith('kb/data/')) cleans.push(`kb/${clean.slice('kb/data/'.length)}`);
  const relUrls = [];
  for (const c of cleans) {
    relUrls.push(
      `./${c}`, // repo: lib/data/jsonLoader.js -> lib/data/<clean>
      `../data/${c}`, // packaged DSH: lib/index.js -> data/<clean>
      `../../data/${c}`, // nested DSH / test layout
      `../../../lib/data/${c}`, // repo checkout when loaded from packages/dsh/lib/
    );
  }
  const paths = [];
  for (const u of relUrls) {
    try {
      paths.push(fileURLToPath(new URL(u, import.meta.url)));
    } catch {
      // ignore non-file URLs (e.g. jsdom http://localhost:3000/...)
    }
  }
  // Only fall back to `process.cwd()` when `import.meta.url` is not a `file:` URL (e.g. jsdom tests).
  // Under real `file:` URLs (Node server, CLI, packaged DSH), missing package assets must never read a user's cwd.
  if (paths.length === 0) {
    try {
      const cwd = process.cwd();
      for (const c of cleans) {
        paths.push(join(cwd, 'lib/data', c));
        paths.push(join(cwd, 'data', c));
      }
    } catch {
      // ignore restricted cwd
    }
  }
  return paths;
}

/** Resolve the first existing disk path for `lib/data/<relPath>` (or `data/<relPath>` in packaged DSH). */
export function resolveDataPath(relPath) {
  for (const p of candidatePaths(relPath)) {
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * Lazily read and cache a JSON file under `lib/data/` (or packaged `data/`).
 * @param {string} relPath Path relative to `lib/data/` (e.g. `'reference/data/names.json'`).
 * @param {{ optional?: boolean }} [opts]
 */
export function loadDataJson(relPath, { optional = false } = {}) {
  const clean = String(relPath ?? '').replace(/^\/+/, '');
  if (cache.has(clean)) return cache.get(clean);
  const found = resolveDataPath(clean);
  if (!found) {
    if (optional) {
      cache.set(clean, null);
      return null;
    }
    throw new Error(`Data JSON not found: lib/data/${clean}`);
  }
  const parsed = JSON.parse(readFileSync(found, 'utf8'));
  cache.set(clean, parsed);
  return parsed;
}

/**
 * Proxy over a lazily built plain object so module exports stay synchronous and
 * read-only while deferring JSON loading until first property access.
 * @template {Record<string, any>} T
 * @param {() => T} build
 * @returns {T}
 */
export function lazyObject(build) {
  let value;
  let loaded = false;
  const get = () => {
    if (!loaded) {
      value = build() ?? {};
      loaded = true;
    }
    return value;
  };
  return /** @type {T} */ (new Proxy({}, {
    get(_target, prop) {
      const obj = get();
      const val = Reflect.get(obj, prop, obj);
      return typeof val === 'function' ? val.bind(obj) : val;
    },
    has(_target, prop) {
      return Reflect.has(get(), prop);
    },
    ownKeys() {
      return Reflect.ownKeys(get());
    },
    getOwnPropertyDescriptor(_target, prop) {
      const d = Reflect.getOwnPropertyDescriptor(get(), prop);
      return d ? { ...d, configurable: true } : undefined;
    },
    getPrototypeOf() {
      return Object.getPrototypeOf(get());
    },
  }));
}

/**
 * Proxy over a JSON object (or top-level property via `pick`) loaded lazily on first access.
 * @param {string} relPath
 * @param {{ optional?: boolean, pick?: string | null }} [opts]
 * @returns {Record<string, any>}
 */
export function lazyDataJson(relPath, { optional = false, pick = null } = {}) {
  return lazyObject(() => {
    const raw = loadDataJson(relPath, { optional });
    if (!raw || typeof raw !== 'object') return {};
    return pick ? (raw[pick] ?? {}) : raw;
  });
}

/**
 * Proxy over a lazily built `Set` (`instanceof Set === true`, supports `.has`, `.size`, iteration).
 * @template T
 * @param {() => Set<T>} build
 * @returns {Set<T>}
 */
export function lazySet(build) {
  let value;
  let loaded = false;
  const get = () => {
    if (!loaded) {
      value = build();
      loaded = true;
    }
    return value;
  };
  return /** @type {Set<T>} */ (new Proxy(new Set(), {
    get(_target, prop) {
      const s = get();
      const val = Reflect.get(s, prop, s);
      return typeof val === 'function' ? val.bind(s) : val;
    },
    has(_target, prop) {
      return Reflect.has(get(), prop);
    },
  }));
}

/** Clear cached JSON objects (used in tests). */
export function clearDataJsonCache() {
  cache.clear();
}
