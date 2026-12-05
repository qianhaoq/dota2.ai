import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  clearDataJsonCache,
  lazyDataJson,
  lazyObject,
  lazySet,
  loadDataJson,
  resolveDataPath,
} from '../../lib/data/jsonLoader.js';
import { KNOWN_ZH_NAMES } from '../../lib/agent/evidence.js';
import { RELEASES_WITH_PRO_DATA } from '../../lib/agent/proItems.js';
import { selectDshPatchSnapshots } from '../../packages/dsh/scripts/pack.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

function walkJsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walkJsFiles(p, out);
    else if (name.endsWith('.js')) out.push(p);
  }
  return out;
}

describe('Phase B / PR-B4b: lazy JSON loader & DSH slimming invariants', () => {
  it('defers JSON disk loading until first property access and supports optional missing files', () => {
    clearDataJsonCache();
    let built = 0;
    const obj: any = lazyObject(() => {
      built += 1;
      return { a: 1, b: 'two' };
    });
    expect(built).toBe(0);
    expect(obj.a).toBe(1);
    expect(built).toBe(1);
    expect({ ...obj }).toEqual({ a: 1, b: 'two' });
    expect(JSON.stringify(obj)).toBe('{"a":1,"b":"two"}');
    expect(built).toBe(1);

    const set = lazySet(() => new Set(['x', 'y']));
    expect(set).toBeInstanceOf(Set);
    expect(set.has('x')).toBe(true);
    expect(set.size).toBe(2);
    expect([...set]).toEqual(['x', 'y']);

    expect(loadDataJson('does-not-exist.json', { optional: true })).toBeNull();
    expect(resolveDataPath('constants/meta.json')).toBeTruthy();
    const meta: any = lazyDataJson('constants/meta.json');
    expect(typeof meta.patch).toBe('string');
  });

  it('preserves lazy Set exports (KNOWN_ZH_NAMES, RELEASES_WITH_PRO_DATA)', () => {
    expect(KNOWN_ZH_NAMES).toBeInstanceOf(Set);
    expect(KNOWN_ZH_NAMES.has('黑皇杖')).toBe(true);
    expect(RELEASES_WITH_PRO_DATA).toBeInstanceOf(Set);
    expect(RELEASES_WITH_PRO_DATA.has('7.42')).toBe(true);
  });

  it('enforces zero static createRequire JSON loading across lib/', () => {
    const files = walkJsFiles(join(repoRoot, 'lib'));
    const offenders = files.filter((f) => {
      const src = readFileSync(f, 'utf8');
      return /import\s*\{[^}]*createRequire[^}]*\}\s*from\s*['"]node:module['"]/.test(src);
    });
    expect(offenders).toEqual([]);
  });

  it('packs only index.json and current-major patch snapshots for DSH', () => {
    const picked = selectDshPatchSnapshots(
      [
        'index.json',
        '7.40.json',
        '7.40b.json',
        '7.41.json',
        '7.41f.2026-10-07T0040.json',
        '7.42.json',
        '7.42.2026-11-18T2200.json',
        '7.42a.json',
        '7.42a.2026-12-03T0040.json',
        'README.md',
      ],
      '7.42',
    );
    expect(picked).toEqual([
      'index.json',
      '7.42.json',
      '7.42.2026-11-18T2200.json',
      '7.42a.json',
      '7.42a.2026-12-03T0040.json',
    ]);
  });
});
