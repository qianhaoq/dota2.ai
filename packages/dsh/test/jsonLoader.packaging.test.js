import { describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * `packages/dsh/scripts/pack.mjs` stages the repository's `lib/data/kb/data/`
 * directory as `data/kb/` in the plugin archive:
 *
 *   cpSync(join(repo, 'lib/data/kb/data'), join(stage, 'data/kb'), { recursive: true });
 *
 * `lib/agent/review/verify.js` names the repository spelling
 * (`lazyDataJson('kb/data/items-and-counters.json', …)`), which `jsonLoader`
 * resolves against `lib/data/` in a checkout and against `data/` when packaged.
 * After packaging the file is one directory shallower, so the lookup missed and
 * `verifyReview` threw `Data JSON not found` — killing every replay review at
 * the verification step, on every model.
 *
 * The packaged cases load a COPY of `jsonLoader.js` from a temporary directory
 * that mirrors the archive layout. `candidatePaths` prefers `import.meta.url`
 * candidates over `process.cwd()`, so a loader still living in the repository
 * would resolve the real `lib/data/kb/data/…` file and never reach the packaged
 * branch.
 */
const LOADER_SOURCE = fileURLToPath(new URL('../../../lib/data/jsonLoader.js', import.meta.url));

/**
 * Mirror one runtime layout in a temporary tree and import that tree's own copy
 * of the loader, so its `import.meta.url` points at the tree.
 * @param {(dir: string) => void} writeFixture writes the layout's data files.
 * @returns {Promise<{ dir: string, loader: Record<string, any> }>} the tree and its loader.
 */
async function loadFromTemporaryLayout(writeFixture) {
  const dir = mkdtempSync(join(tmpdir(), 'dota2ai-jsonloader-'));
  writeFixture(dir);
  const copy = join(dir, 'lib', 'data', 'jsonLoader.js');
  mkdirSync(join(dir, 'lib', 'data'), { recursive: true });
  copyFileSync(LOADER_SOURCE, copy);
  // A fresh module instance per test: its cache and resolved URLs are per-import.
  const loader = await import(`${pathToFileURL(copy).href}?v=${Date.now()}-${Math.random()}`);
  return { dir, loader };
}

describe('jsonLoader across repository and packaged layouts', () => {
  it('resolves kb/data paths in a repository checkout', async () => {
    // The repository keeps the file at lib/data/kb/data/items-and-counters.json.
    const loader = await import('../../../lib/data/jsonLoader.js');
    expect(loader.resolveDataPath('kb/data/items-and-counters.json')).toBeTruthy();
    expect(loader.loadDataJson('kb/data/items-and-counters.json')?.items).toBeTruthy();
  });

  it('resolves the repository spelling against a flattened data/kb archive', async () => {
    // A packaged archive has data/kb/items-and-counters.json and no kb/data/,
    // while verify.js still names the repository spelling.
    const { dir, loader } = await loadFromTemporaryLayout((root) => {
      mkdirSync(join(root, 'data', 'kb'), { recursive: true });
      writeFileSync(
        join(root, 'data', 'kb', 'items-and-counters.json'),
        JSON.stringify({ items: { blink: { key: 'blink' } } }),
      );
    });
    try {
      const resolved = loader.resolveDataPath('kb/data/items-and-counters.json');
      expect(resolved).toBeTruthy();
      expect(resolved.replace(/\\/g, '/')).toMatch(/data\/kb\/items-and-counters\.json$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads the flattened kb file through the repository-layout spelling', async () => {
    // The value is one the repository's own file cannot hold. Vitest runs with the
    // checkout as cwd, so without the flattened spelling the loader's process.cwd()
    // fallback finds the real lib/data/kb/data file, whose blink key is 'blink'.
    const { dir, loader } = await loadFromTemporaryLayout((root) => {
      mkdirSync(join(root, 'data', 'kb'), { recursive: true });
      writeFileSync(
        join(root, 'data', 'kb', 'items-and-counters.json'),
        JSON.stringify({ items: { blink: { key: 'fixture' } } }),
      );
    });
    try {
      expect(loader.loadDataJson('kb/data/items-and-counters.json')?.items?.blink?.key).toBe('fixture');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prefers the repository layout when both spellings exist', async () => {
    // A tree carrying both must not let the flattened copy shadow the repository
    // file: `./kb/data/…` stays first in the candidate order.
    const { dir, loader } = await loadFromTemporaryLayout((root) => {
      mkdirSync(join(root, 'lib', 'data', 'kb', 'data'), { recursive: true });
      writeFileSync(
        join(root, 'lib', 'data', 'kb', 'data', 'items-and-counters.json'),
        JSON.stringify({ items: { from: { key: 'repo' } } }),
      );
      mkdirSync(join(root, 'data', 'kb'), { recursive: true });
      writeFileSync(
        join(root, 'data', 'kb', 'items-and-counters.json'),
        JSON.stringify({ items: { from: { key: 'packaged' } } }),
      );
    });
    try {
      expect(loader.loadDataJson('kb/data/items-and-counters.json')?.items?.from?.key).toBe('repo');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still reports a genuinely missing file', async () => {
    const loader = await import('../../../lib/data/jsonLoader.js');
    expect(() => loader.loadDataJson('kb/data/does-not-exist.json')).toThrow(/Data JSON not found/);
  });
});
