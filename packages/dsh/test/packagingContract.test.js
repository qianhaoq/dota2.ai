import { describe, expect, it } from 'vitest';
import { realpathSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DSH_DATA_LAYOUT, stageDshData } from '../scripts/pack.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

const SOURCE_EXTS = new Set(['.js', '.mjs', '.ts', '.tsx']);
const LOADER_CALL_RE = /\b(?:loadDataJson|lazyDataJson|resolveDataPath)\s*\(\s*(['"`])([^'"`]+)\1/g;

/**
 * Only ADR-005 older-major Valve patch snapshots (`constants/patches/${file}` in `lib/agent/patchData.js`)
 * are intentionally omitted from packaged DSH tarballs; `index.json` + current-major snapshots are still verified.
 */
const ALLOWED_DYNAMIC_DATA_CALLS = new Set([
  'lib/agent/patchData.js:constants/patches/${file}',
]);

function walkSourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkSourceFiles(full, out);
    } else if (st.isFile()) {
      const ext = name.slice(name.lastIndexOf('.'));
      if (!SOURCE_EXTS.has(ext) || /\.test\.[^.]+$/.test(name)) continue;
      out.push(full);
    }
  }
  return out;
}

function collectDataLoaderReferences() {
  const roots = [join(REPO_ROOT, 'lib'), join(REPO_ROOT, 'packages/dsh/src')];
  const staticPaths = new Map();
  const dynamicCalls = [];

  for (const root of roots) {
    for (const file of walkSourceFiles(root)) {
      const relFile = relative(REPO_ROOT, file).replace(/\\/g, '/');
      if (relFile === 'lib/data/jsonLoader.js') continue;
      const src = readFileSync(file, 'utf8');
      for (const match of src.matchAll(LOADER_CALL_RE)) {
        const [, quote, rawPath] = match;
        if (quote === '`' && rawPath.includes('${')) {
          dynamicCalls.push(`${relFile}:${rawPath}`);
          continue;
        }
        if (!staticPaths.has(rawPath)) staticPaths.set(rawPath, []);
        staticPaths.get(rawPath).push(relFile);
      }
    }
  }
  return { staticPaths, dynamicCalls };
}

function isInsideDir(parentDir, candidatePath) {
  if (!candidatePath) return false;
  // Node resolves /var to /private/var on macOS when importing the staged
  // loader. Compare canonical paths on both sides, including symlink targets.
  if (!existsSync(candidatePath)) return false;
  const rel = relative(realpathSync(parentDir), realpathSync(candidatePath));
  return Boolean(rel) && !rel.startsWith('..') && !isAbsolute(rel);
}

describe('DSH packaging data contract (PR-1)', () => {
  it('resolves every static loadDataJson / lazyDataJson / resolveDataPath reference strictly inside staged packaged data/ outside the repo', async () => {
    expect(DSH_DATA_LAYOUT.length).toBeGreaterThanOrEqual(5);
    const { staticPaths, dynamicCalls } = collectDataLoaderReferences();
    expect(staticPaths.size).toBeGreaterThan(10);

    const unexpectedDynamic = dynamicCalls.filter((entry) => !ALLOWED_DYNAMIC_DATA_CALLS.has(entry));
    expect(unexpectedDynamic, 'dynamic data paths must be explicitly reviewed/whitelisted (ADR-005)').toEqual([]);

    const stageDir = mkdtempSync(join(tmpdir(), 'dsh-pkg-contract-stage-'));
    const outsideCwd = mkdtempSync(join(tmpdir(), 'dsh-pkg-contract-cwd-'));
    const prevCwd = process.cwd();
    try {
      const { currentMajor, packagedPatchFiles } = stageDshData({ repoRoot: REPO_ROOT, stageDir });
      mkdirSync(join(stageDir, 'lib'), { recursive: true });
      const stagedLoaderPath = join(stageDir, 'lib/jsonLoader.js');
      copyFileSync(join(REPO_ROOT, 'lib/data/jsonLoader.js'), stagedLoaderPath);

      process.chdir(outsideCwd);
      expect(existsSync(join(process.cwd(), 'lib/data'))).toBe(false);
      expect(existsSync(join(process.cwd(), 'data'))).toBe(false);

      const stagedLoader = await import(`${pathToFileURL(stagedLoaderPath).href}?contract=${Date.now()}`);
      const packagedDataDir = join(stageDir, 'data');
      const studies=join(packagedDataDir,'reference/data/study');
      const {snapshot}=JSON.parse(readFileSync(join(studies,'current.json'),'utf8'));
      expect(readdirSync(studies).sort()).toEqual(['current.json',snapshot]);
      const current=join(studies,snapshot);
      const {index,deep}=JSON.parse(readFileSync(join(current,'manifest.json'),'utf8'));
      expect(Object.keys(index)).toHaveLength(128);
      expect(deep).toBe(384);
      expect(readdirSync(current).sort()).toEqual(['manifest.json',...Object.keys(index).map(k=>k+'.json.gz')].sort());

      const failures = [];
      for (const [relPath, callers] of staticPaths.entries()) {
        const resolved = stagedLoader.resolveDataPath(relPath);
        if (!resolved || !existsSync(resolved) || !isInsideDir(packagedDataDir, resolved)) {
          failures.push({ relPath, callers, resolved });
        }
      }
      expect(
        failures,
        `Every data path referenced in lib/** and packages/dsh/src/** must resolve inside staged data/: ${JSON.stringify(failures, null, 2)}`,
      ).toEqual([]);

      // Verify ADR-005 current-major patch snapshots resolve strictly inside staged data/ while older majors are intentionally omitted.
      expect(currentMajor).toMatch(/^\d+\.\d+$/);
      expect(packagedPatchFiles).toContain('index.json');
      for (const patchFile of packagedPatchFiles) {
        const resolved = stagedLoader.resolveDataPath(`constants/patches/${patchFile}`);
        expect(isInsideDir(packagedDataDir, resolved), `packaged patch snapshot ${patchFile}`).toBe(true);
      }
    } finally {
      process.chdir(prevCwd);
      rmSync(stageDir, { recursive: true, force: true });
      rmSync(outsideCwd, { recursive: true, force: true });
    }
  });

  it('resolves KB, Wiki glossaries, and matchJsonAdapter XP thresholds inside the staged package outside the repo', async () => {
    const { build } = await import('esbuild');
    const stageDir = mkdtempSync(join(tmpdir(), 'dsh-pkg-kb-wiki-stage-'));
    const outsideCwd = mkdtempSync(join(tmpdir(), 'dsh-pkg-kb-wiki-cwd-'));
    const prevCwd = process.cwd();
    try {
      stageDshData({ repoRoot: REPO_ROOT, stageDir });
      mkdirSync(join(stageDir, 'lib'), { recursive: true });
      const entry = [
        `export { resolveKbDataDir } from ${JSON.stringify(join(REPO_ROOT, 'lib/data/kb/query.js'))};`,
        `export { EN_MECHANIC_ALIASES } from ${JSON.stringify(join(REPO_ROOT, 'lib/data/wiki/glossaries.js'))};`,
        `export { loadXpLevelThresholds } from ${JSON.stringify(join(REPO_ROOT, 'lib/agent/matchJsonAdapter.js'))};`,
      ].join('\n');
      const bundlePath = join(stageDir, 'lib/packagedCheck.mjs');
      await build({
        stdin: { contents: entry, resolveDir: REPO_ROOT, loader: 'js' },
        bundle: true,
        platform: 'node',
        format: 'esm',
        outfile: bundlePath,
      });

      process.chdir(outsideCwd);
      expect(existsSync(join(process.cwd(), 'lib/data'))).toBe(false);

      const mod = await import(`${pathToFileURL(bundlePath).href}?b=${Date.now()}`);
      expect(Object.keys(mod.EN_MECHANIC_ALIASES).length).toBeGreaterThan(0);

      const kbDir = mod.resolveKbDataDir();
      expect(kbDir).toBeTruthy();
      expect(isInsideDir(join(stageDir, 'data'), kbDir) || kbDir === join(stageDir, 'data/kb')).toBe(true);
      expect(existsSync(join(kbDir, 'rules-and-formulas.json'))).toBe(true);
      expect(existsSync(join(kbDir, 'items-and-counters.json'))).toBe(true);

      const xp = mod.loadXpLevelThresholds();
      expect(xp).toBeTruthy();
      expect(Number.isFinite(xp[6])).toBe(true);
      expect(Number.isFinite(xp[12])).toBe(true);
      expect(Number.isFinite(xp[18])).toBe(true);
    } finally {
      process.chdir(prevCwd);
      rmSync(stageDir, { recursive: true, force: true });
      rmSync(outsideCwd, { recursive: true, force: true });
    }
  });

  it('never falls back to process.cwd() under file: URLs when packaged data is missing', async () => {
    const { build } = await import('esbuild');
    const emptyPkg = mkdtempSync(join(tmpdir(), 'dsh-pkg-no-data-'));
    try {
      mkdirSync(join(emptyPkg, 'lib'), { recursive: true });
      const stagedLoaderPath = join(emptyPkg, 'lib/jsonLoader.js');
      copyFileSync(join(REPO_ROOT, 'lib/data/jsonLoader.js'), stagedLoaderPath);

      const entry = [
        `export { resolveKbDataDir } from ${JSON.stringify(join(REPO_ROOT, 'lib/data/kb/query.js'))};`,
        `export { EN_MECHANIC_ALIASES } from ${JSON.stringify(join(REPO_ROOT, 'lib/data/wiki/glossaries.js'))};`,
      ].join('\n');
      const bundlePath = join(emptyPkg, 'lib/emptyCheck.mjs');
      await build({
        stdin: { contents: entry, resolveDir: REPO_ROOT, loader: 'js' },
        bundle: true,
        platform: 'node',
        format: 'esm',
        outfile: bundlePath,
      });

      // Even though process.cwd() IS the repository root (which has lib/data/), file: modules outside the repo must not read cwd.
      expect(existsSync(join(process.cwd(), 'lib/data/constants/heroes.json'))).toBe(true);

      const loader = await import(`${pathToFileURL(stagedLoaderPath).href}?nocwd=${Date.now()}`);
      expect(loader.resolveDataPath('constants/heroes.json')).toBeNull();
      expect(loader.resolveDataPath('kb/data/items-and-counters.json')).toBeNull();

      const mod = await import(`${pathToFileURL(bundlePath).href}?nocwd=${Date.now()}`);
      expect(mod.resolveKbDataDir()).toBeNull();
      expect(() => Object.keys(mod.EN_MECHANIC_ALIASES)).toThrow(/Wiki glossaries JSON not found/);
    } finally {
      rmSync(emptyPkg, { recursive: true, force: true });
    }
  });
});
