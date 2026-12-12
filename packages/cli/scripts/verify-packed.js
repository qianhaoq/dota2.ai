// Run from the repository: node packages/cli/scripts/verify-packed.js
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const packageDir = fileURLToPath(new URL('../', import.meta.url));
const directory = mkdtempSync(join(tmpdir(), 'dota2ai-pack-'));
try {
  execFileSync('npm', ['pack', '--pack-destination', directory], { cwd: packageDir, stdio: 'pipe' });
  const env = { ...process.env, npm_config_cache: join(directory, 'cache') };
  delete env.OPENDOTA_API_KEY;
  delete env.DEEPSEEK_API_KEY;
  delete env.GEMINI_API_KEY;

  const listing = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--pack-destination', directory], { cwd: packageDir, encoding: 'utf8' }))[0].files.map((f) => f.path);
  for (const f of [
    'src/coachApi.js',
    'src/agent.js',
    'src/coach.js',
    'src/trace.js',
    'src/wiki.js',
    'src/vendor/kb/query.js',
    'src/vendor/kb/dispatch.js',
    'skills/dota2ai-coach/SKILL.md',
    'skills/dota2-wiki/SKILL.md',
    'data/wiki/index.json',
    'data/wiki/en-abilities.json',
    'data/kb/meta.json',
    'data/kb/rules-and-formulas.json',
    'data/kb/heroes-mechanics.json',
    'data/kb/items-and-counters.json',
  ]) {
    assert.ok(listing.includes(f), `tarball misses ${f}`);
  }
  execFileSync('tar', ['-xzf', join(directory, 'dota2ai-0.1.0.tgz'), '-C', directory]);
  const enAbs = JSON.parse(readFileSync(join(directory, 'package/data/wiki/en-abilities.json'), 'utf8'));
  assert.equal(enAbs.morphling_replicate, 'Morph', 'packed en-abilities.json misses Morphling Morph mapping');
  const kbMeta = JSON.parse(readFileSync(join(directory, 'package/data/kb/meta.json'), 'utf8'));
  assert.ok(typeof kbMeta.target_patch === 'string' && kbMeta.target_patch.length > 0, 'packed KB meta.json misses target_patch');
  const bin = join(directory, 'package/bin/dota2ai.js');
  const help = execFileSync(process.execPath, [bin, 'help'], { cwd: directory, env, encoding: 'utf8' });
  assert.match(help, /dota2ai trace/);
  assert.match(help, /dota2ai scoreboard/);
  assert.match(help, /dota2ai wiki/);
  const wikiOut = execFileSync(process.execPath, [bin, 'wiki', 'search', '驱散', '--json'], { cwd: directory, env, encoding: 'utf8' });
  const parsedWiki = JSON.parse(wikiOut);
  assert.ok(parsedWiki.results?.some((r) => r.name === '驱散'), 'packed CLI offline wiki search failed');
  const kbCheck = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const { dispatchLocalMechanics } = await import(${JSON.stringify(pathToFileURL(join(directory, 'package/src/wiki.js')).href)});
       const res = await dispatchLocalMechanics({ source: 'kb', mode: 'item', item: 'black_king_bar' }, { env: {} });
       if (!res || res.error || res.kind !== 'kb_item') { console.error(JSON.stringify(res)); process.exit(1); }
       console.log(JSON.stringify({ kind: res.kind, kb_patch: res.kb_patch }));`,
    ],
    { cwd: directory, env, encoding: 'utf8' },
  );
  const parsedKb = JSON.parse(kbCheck);
  assert.equal(parsedKb.kind, 'kb_item', 'packed CLI offline KB mechanics lookup failed');
  console.log('Packed CLI verified: help + offline wiki search + bundled KB mechanics lookup run cleanly.');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
