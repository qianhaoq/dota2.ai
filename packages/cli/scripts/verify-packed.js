// Run from the repository: node packages/cli/scripts/verify-packed.js
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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
  for (const f of ['src/coachApi.js', 'src/agent.js', 'src/coach.js', 'src/trace.js', 'src/wiki.js', 'skills/dota2ai-coach/SKILL.md', 'skills/dota2-wiki/SKILL.md', 'data/wiki/index.json', 'data/wiki/en-abilities.json']) {
    assert.ok(listing.includes(f), `tarball misses ${f}`);
  }
  execFileSync('tar', ['-xzf', join(directory, 'dota2ai-0.1.0.tgz'), '-C', directory]);
  const enAbs = JSON.parse(readFileSync(join(directory, 'package/data/wiki/en-abilities.json'), 'utf8'));
  assert.equal(enAbs.morphling_replicate, 'Morph', 'packed en-abilities.json misses Morphling Morph mapping');
  const bin = join(directory, 'package/bin/dota2ai.js');
  const help = execFileSync(process.execPath, [bin, 'help'], { cwd: directory, env, encoding: 'utf8' });
  assert.match(help, /dota2ai trace/);
  assert.match(help, /dota2ai scoreboard/);
  assert.match(help, /dota2ai wiki/);
  const wikiOut = execFileSync(process.execPath, [bin, 'wiki', 'search', '驱散', '--json'], { cwd: directory, env, encoding: 'utf8' });
  const parsedWiki = JSON.parse(wikiOut);
  assert.ok(parsedWiki.results?.some((r) => r.name === '驱散'), 'packed CLI offline wiki search failed');
  console.log('Packed CLI verified: help + offline wiki search run, scoreboard/trace/wiki/skill files present.');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
