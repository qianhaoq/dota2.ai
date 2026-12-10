import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearDataJsonCache, loadDataJson, resolveDataPath } from '../lib/data/jsonLoader.js';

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
 * These tests pin the loader behaviour that keeps both layouts working.
 */
describe('jsonLoader across repository and packaged layouts', () => {
  it('resolves kb/data paths in a repository checkout', () => {
    // The repository keeps the file at lib/data/kb/data/items-and-counters.json.
    expect(resolveDataPath('kb/data/items-and-counters.json')).toBeTruthy();
    expect(loadDataJson('kb/data/items-and-counters.json')?.items).toBeTruthy();
  });

  it('resolves the same repository spelling against a flattened data/kb archive', () => {
    // A packaged archive has data/kb/items-and-counters.json and no kb/data/.
    // verify.js still names the repository spelling, so the loader must find it.
    const dir = mkdtempSync(join(tmpdir(), 'dota2ai-kb-'));
    const previousCwd = process.cwd();
    try {
      mkdirSync(join(dir, 'data', 'kb'), { recursive: true });
      writeFileSync(
        join(dir, 'data', 'kb', 'items-and-counters.json'),
        JSON.stringify({ items: { blink: { key: 'blink' } } }),
      );
      process.chdir(dir);
      clearDataJsonCache();
      const resolved = resolveDataPath('kb/data/items-and-counters.json');
      expect(resolved).toBeTruthy();
      expect(resolved.replace(/\\/g, '/')).toMatch(/data\/kb\/items-and-counters\.json$/);
    } finally {
      process.chdir(previousCwd);
      clearDataJsonCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loads the flattened kb file through the repository-layout spelling', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dota2ai-kb-'));
    const previousCwd = process.cwd();
    try {
      mkdirSync(join(dir, 'data', 'kb'), { recursive: true });
      writeFileSync(
        join(dir, 'data', 'kb', 'items-and-counters.json'),
        JSON.stringify({ items: { blink: { key: 'blink' } } }),
      );
      process.chdir(dir);
      clearDataJsonCache();
      expect(loadDataJson('kb/data/items-and-counters.json')?.items?.blink?.key).toBe('blink');
    } finally {
      process.chdir(previousCwd);
      clearDataJsonCache();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still reports a genuinely missing file', () => {
    expect(() => loadDataJson('kb/data/does-not-exist.json')).toThrow(/Data JSON not found/);
  });
});
