// Release archive: stage the bundled host + client plugin, release-specific patch snapshots
// (`data/constants/patches/`), skill and manifest (`@deepseek-ai/*` as peers the DSH host supplies),
// `npm pack` it into dist/ and write SHA256SUMS. One archive serves Linux, macOS and Windows: no native code.
//   node packages/dsh/scripts/pack.mjs [--out <dir>] [--version <semver>]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlugin } from './build.mjs';
import { renderCommandPins } from './commandPins.mjs';
import { checkHostCompatibility } from './hostCompatibility.mjs';
import { auditStudy, readStudyFile } from '../../../scripts/hero-study-audit.mjs';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const repo = resolve(pkgDir, '../..');
const VERSION_OVERRIDE_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function assertValidVersionOverride(versionOverride) {
  if (typeof versionOverride !== 'string' || !VERSION_OVERRIDE_RE.test(versionOverride)) {
    throw new Error(`Invalid --version value: ${String(versionOverride)} (expected semver like 0.2.4 or 0.3.0-rc.1)`);
  }
}

/**
 * @param {Record<string, any>} source
 * @param {string | null} [versionOverride]
 * @returns {Record<string, any>}
 */
export function releaseManifest(source, versionOverride = null) {
  if (versionOverride !== null && versionOverride !== undefined) {
    assertValidVersionOverride(versionOverride);
  }
  const { devDependencies: _dev, scripts: _scripts, private: _private, 'dota2ai:release': release, ...rest } = source;
  checkHostCompatibility({ engines: source.engines, peerDependencies: release.peerDependencies });
  return {
    ...rest,
    ...(versionOverride !== null && versionOverride !== undefined ? { version: versionOverride } : {}),
    peerDependencies: release.peerDependencies,
  };
}

function parsePackArgs(argv) {
  let out = join(pkgDir, 'dist');
  let versionOverride = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing value for --out');
      out = next;
      i += 1;
    } else if (arg.startsWith('--out=')) {
      const val = arg.slice('--out='.length);
      if (!val) throw new Error('Missing value for --out');
      out = val;
    } else if (arg === '--version') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error('Missing value for --version');
      assertValidVersionOverride(next);
      versionOverride = next;
      i += 1;
    } else if (arg.startsWith('--version=')) {
      const val = arg.slice('--version='.length);
      assertValidVersionOverride(val);
      versionOverride = val;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { out: resolve(out), versionOverride };
}

/**
 * Select only `index.json` and current-major patch snapshots (e.g. `7.42*.json`) for DSH packaging (ADR-005).
 * Older major-patch matches cleanly degrade to `exact: false, reason: 'no_data_kept_for_this_release'` via `patchData.js`.
 * @param {string[]} filenames
 * @param {string} currentMajor e.g. `'7.42'`
 */
export function selectDshPatchSnapshots(filenames, currentMajor) {
  const escaped = String(currentMajor ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const majorRe = escaped ? new RegExp(`^${escaped}(?:[a-z])?(?:\\.|\\.json$)`) : null;
  return filenames.filter((name) => (
    name === 'index.json'
    || (name.endsWith('.json') && majorRe != null && majorRe.test(name))
  ));
}

/**
 * Declarative data staging table shared between `pack.mjs` (release tarball staging)
 * and `packages/dsh/test/packagingContract.test.js` (PR-time packaging contract gate).
 */
export const DSH_DATA_LAYOUT = Object.freeze([
  Object.freeze({
    kind: 'files',
    src: 'lib/data/constants',
    dest: 'data/constants',
    files: Object.freeze(['abilities.json', 'heroes.json', 'items.json', 'meta.json']),
  }),
  Object.freeze({
    kind: 'patchSnapshots',
    src: 'lib/data/constants/patches',
    dest: 'data/constants/patches',
  }),
  Object.freeze({
    kind: 'dir',
    src: 'lib/data/wiki/data',
    dest: 'data/wiki',
  }),
  Object.freeze({
    kind: 'dir',
    src: 'lib/data/kb/data',
    dest: 'data/kb',
  }),
  Object.freeze({
    kind: 'references',
    src: 'lib/data/reference/data',
    dest: 'data/reference/data',
  }),
  Object.freeze({
    kind: 'dir',
    src: 'lib/data/midway',
    dest: 'data/midway',
  }),
]);

// Package the exact buffers that passed the publication audit. Reopening
// source files after the checks lets a concurrent refresh mix revisions.
// Subsequent stages in the same process recheck every file type and byte
// digest. A new pointer, manifest or shard always needs a full audit.
let approved;
const digestFile=bytes=>createHash('sha256').update(bytes).digest('hex');
function releaseFiles(root) {
  const files=new Map();
  if(approved?.root===root) {
    for(const [name,hash] of approved.hashes) {
      const bytes=readStudyFile(root,name);
      if(digestFile(bytes)!==hash)break;
      files.set(name,bytes);
    }
    if(files.size===approved.hashes.size)return files;
    files.clear();
  }
  const {snapshot,coverage}=auditStudy({root,capture:files});
  const names=['current.json',snapshot+'/manifest.json',...coverage.map(r=>snapshot+'/'+r.id+'.json.gz')];
  const published=new Map(names.map(name=>[name,files.get(name)]));
  approved={root,hashes:new Map(names.map(name=>[name,digestFile(published.get(name))]))};
  return published;
}

export function stageStudy(root,out) {
  const files=releaseFiles(root);
  const {snapshot}=JSON.parse(files.get('current.json'));
  mkdirSync(join(out,snapshot),{recursive:true});
  for(const [name,bytes] of files)writeFileSync(join(out,name),bytes);
}

/**
 * Copy all DSH-packaged runtime JSON assets from `repoRoot` into `stageDir` according
 * to `DSH_DATA_LAYOUT`, returning the selected current-major patch snapshot metadata.
 * @param {{ repoRoot?: string, stageDir: string }} opts
 */
export function stageDshData({ repoRoot = repo, stageDir }) {
  let currentMajor = '';
  let packagedPatchFiles = [];
  for (const entry of DSH_DATA_LAYOUT) {
    const srcPath = join(repoRoot, entry.src);
    const destPath = join(stageDir, entry.dest);
    if (entry.kind === 'files') {
      mkdirSync(destPath, { recursive: true });
      for (const file of entry.files) {
        cpSync(join(srcPath, file), join(destPath, file));
      }
    } else if (entry.kind === 'patchSnapshots') {
      mkdirSync(destPath, { recursive: true });
      const patchIndex = JSON.parse(readFileSync(join(srcPath, 'index.json'), 'utf8'));
      currentMajor = patchIndex.releases?.at(-1)?.major ?? '';
      packagedPatchFiles = selectDshPatchSnapshots(readdirSync(srcPath), currentMajor);
      for (const file of packagedPatchFiles) {
        cpSync(join(srcPath, file), join(destPath, file));
      }
    } else if (entry.kind === 'references') {
      // Never recursively bundle a private corpus, unfinished index, evaluation
      // transcripts or a retired version that happens to be on the build host.
      stageStudy(join(srcPath,'study'),join(destPath,'study'));
      for(const file of readdirSync(srcPath,{withFileTypes:true})) {
        if (file.isFile() && file.name.endsWith('.json')) cpSync(join(srcPath,file.name),join(destPath,file.name));
      }
    } else if (entry.kind === 'dir') {
      cpSync(srcPath, destPath, { recursive: true });
    }
  }
  return { currentMajor, packagedPatchFiles };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { out, versionOverride } = parsePackArgs(process.argv.slice(2));
  const stage = mkdtempSync(join(tmpdir(), 'dsh-dota2ai-'));
  try {
    const source = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
    const manifest = releaseManifest(source, versionOverride);
    await buildPlugin({ outdir: join(stage, 'lib'), version: versionOverride });
    stageDshData({ repoRoot: repo, stageDir: stage });
    const readme = readFileSync(join(pkgDir, 'README.md'), 'utf8');
    writeFileSync(join(stage, 'README.md'), versionOverride
      ? renderCommandPins('packages/dsh/README.md', readme, manifest.version) : readme);
    for (const entry of ['skills', 'icon.svg', 'cordis.patch.yml']) {
      cpSync(join(pkgDir, entry), join(stage, entry), { recursive: true });
    }
    // Apache-2.0 §4(d): a copy that is passed on carries the NOTICE as well as the License.
    for (const file of ['LICENSE', 'NOTICE']) cpSync(join(repo, file), join(stage, file));
    writeFileSync(join(stage, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    mkdirSync(out, { recursive: true });
    const file = execFileSync('npm', ['pack', '--silent', '--pack-destination', out], { cwd: stage, encoding: 'utf8' }).trim().split('\n').pop();
    const expectedFilename = `${manifest.name.replace(/^@/, '').replace('/', '-')}-${manifest.version}.tgz`;
    if (basename(file) !== expectedFilename) {
      throw new Error(`Expected tarball ${expectedFilename}, got ${basename(file)}`);
    }
    const tgz = join(out, expectedFilename);
    const sum = createHash('sha256').update(readFileSync(tgz)).digest('hex');
    const checksumLine = `${sum}  ${expectedFilename}\n`;
    writeFileSync(join(out, 'SHA256SUMS'), checksumLine);
    const writtenSums = readFileSync(join(out, 'SHA256SUMS'), 'utf8');
    if (writtenSums !== checksumLine) {
      throw new Error(`SHA256SUMS verification mismatch for ${expectedFilename}`);
    }
    console.log(tgz);
    console.log(`sha256 ${sum}`);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
