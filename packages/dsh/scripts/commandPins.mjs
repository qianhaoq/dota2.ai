import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { DSH_PLUGIN_VERSION, newerDshVersion, publishedDshVersion } from '../../../lib/dshRelease.js';

// Shared by packaging, release planning and the post-publish documentation PR.
// Only the version in exact plugin specs changes. Host pins, package links and
// unrelated version numbers must survive a sync byte-for-byte.
export const PIN_FILES = [
  'lib/dshRelease.js', 'packages/dsh/README.md',
  'README.md', 'README.zh-CN.md', 'README.ru.md', 'README.es.md',
];

export function renderCommandPins(file, text, version) {
  if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error('Invalid plugin version');
  const pattern = file === 'lib/dshRelease.js'
    ? /(?<=^export const DSH_PLUGIN_VERSION = ')\d+\.\d+\.\d+(?=';$)/gm
    : /(?<=@qianhaoq\/dsh-dota2ai@)\d+\.\d+\.\d+(?![\w.+-])/g;
  if (!pattern.test(text)) throw new Error(`Missing DSH command pin in ${file}`);
  return text.replace(pattern, version);
}

// A duplicate publish or delayed run must never downgrade the instructions.
// Retry while npm metadata and tarball availability converge. Each probe has its own timeout.
export async function syncCommandPins(version, {
  cwd = process.cwd(), read = publishedDshVersion, wait = ms => delay(ms),
} = {}) {
  if (!newerDshVersion(version, DSH_PLUGIN_VERSION)) return false;
  for (let attempt = 1; ; attempt++) {
    const latest = await read().catch(error => {
      console.warn(error.message);
      return null;
    });
    if (latest === version) break;
    if (newerDshVersion(latest, version)) return false;
    if (attempt === 60) throw new Error(`npm has not served ${version} and its archive yet`);
    await wait(15_000);
  }
  const updates = PIN_FILES.map(file => {
    const path = join(cwd, file);
    return [path, renderCommandPins(file, readFileSync(path, 'utf8'), version)];
  });
  for (const [path, text] of updates) writeFileSync(path, text);
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const version = process.argv[2];
  console.log(await syncCommandPins(version) ? `Pinned DSH commands to ${version}` : 'No newer stable release to pin');
}
