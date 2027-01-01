// Keep the probe outside the website package and DSH release paths. The release
// smoke resolves its host modules relative to bin.js, not the npm .bin symlink.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { DSH_BIN, DSH_PACKAGE, DSH_VERSION, DSH_COMPAT_RECEIPT } = process.env;
assert.ok(DSH_BIN && DSH_PACKAGE && DSH_VERSION && DSH_COMPAT_RECEIPT, 'Missing DSH probe inputs');
const cli = realpathSync(DSH_BIN);
const host = execFileSync(process.execPath, [cli, '--version'], { encoding: 'utf8' }).trim();
assert.equal(host, DSH_VERSION, 'DSH CLI version');

const root = fileURLToPath(new URL('../../', import.meta.url));
execFileSync(process.execPath, [
  'packages/dsh/scripts/installed-smoke.mjs', DSH_PACKAGE, '--dsh', cli, '--browser',
], { cwd: root, stdio: 'inherit' });

// installed-smoke runs the seeded offline review and follow-up unconditionally.
// Only --live (public API access) is intentionally absent.
writeFileSync(DSH_COMPAT_RECEIPT, JSON.stringify({
  host, checks: ['tools', 'skill', 'review', 'ask', 'rpc', 'browser', 'remount'],
}), { flag: 'wx' });
