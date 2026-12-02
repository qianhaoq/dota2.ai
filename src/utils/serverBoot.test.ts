/**
 * server.js starts.
 *
 * `node --check server.js` (the CI gate) only parses the file: a name used and never imported passes it and then
 * throws the moment the module runs. On 2026-12-01 a route was wrapped in `asyncHandler` without importing it; every
 * deploy after that crashed at startup ("ReferenceError: asyncHandler is not defined") and Cloud Run kept serving
 * the last revision that did start, so seven merges did not reach the site and nothing in CI said so.
 *
 * This starts the real server on a free port — with no model key and no upstream key, so it calls nothing that
 * costs — and asks its health route.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const freePort = () => new Promise<number>((resolve, reject) => {
  const s = createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
});

let child: ChildProcess | null = null;
afterEach(() => { child?.kill('SIGKILL'); child = null; });

describe('server.js', () => {
  it('starts and answers its health route', async () => {
    const port = await freePort();
    let output = '';
    let exited: number | null | undefined;
    child = spawn(process.execPath, ['server.js'], {
      cwd: root,
      // Nothing from the developer's or CI's environment but what a process needs to run: no keys, no upstreams.
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', NODE_ENV: 'test', PORT: String(port), HOST: '127.0.0.1', AGENT_SHOWCASE_WARM: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d) => { output += d; });
    child.stderr?.on('data', (d) => { output += d; });
    child.once('exit', (code) => { exited = code; });

    let status = 0;
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline && exited === undefined) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2000) });
        status = res.status;
        break;
      } catch { await new Promise((r) => setTimeout(r, 250)); }
    }
    // A server that threw while loading has exited: its last lines say why.
    expect(exited, `server.js exited before it listened:\n${output.slice(-1500)}`).toBeUndefined();
    expect(status, output.slice(-1500)).toBe(200);
  }, 60_000);
});
