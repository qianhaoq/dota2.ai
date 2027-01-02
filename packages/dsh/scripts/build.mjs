// Bundle @qianhaoq/dsh-dota2ai into lib/:
//   - lib/index.js               Node 24 ESM host plugin (local agent service, tools, skill, Typert Remote)
//   - lib/typert.host.js         Host Typert reflection artifact
//   - lib/typert.remote-client.js Client Typert Remote Info artifact
//   - lib/client.js              Browser CJS factory for DSH's `window.__ModuleLoader__.load`
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(root, '../..');

/** Ensure workspace imports resolve to this checkout even when node_modules is symlinked to another worktree. */
const workspaceAliases = {
  '@dota2ai/review-engine': join(repoRoot, 'packages/review-engine/src/index.js'),
  'dota2ai/client': join(repoRoot, 'packages/cli/src/client.js'),
  'dota2ai/coach': join(repoRoot, 'packages/cli/src/coachApi.js'),
  'dota2ai/agent': join(repoRoot, 'packages/cli/src/agent.js'),
  'dota2ai/render': join(repoRoot, 'packages/cli/src/coach.js'),
  'dota2ai/handlers': join(repoRoot, 'packages/cli/src/handlers.js'),
  'dota2ai/tools': join(repoRoot, 'packages/cli/src/toolDocs.js'),
  'dota2ai/wiki': join(repoRoot, 'packages/cli/src/wiki.js'),
};

export async function buildPlugin({ outdir = join(root, 'lib'), outfile, version } = {}) {
  const targetDir = outfile ? dirname(outfile) : outdir;
  const hostOut = outfile ?? join(targetDir, 'index.js');
  mkdirSync(targetDir, { recursive: true });

  // 1. Host entry (`lib/index.js`) — JSON snapshots load lazily via `lib/data/jsonLoader.js` (never inlined, ADR-005).
  await build({
    entryPoints: [join(root, 'src/index.js')],
    outfile: hostOut,
    bundle: true,
    // Keep multilingual labels in native UTF-8 instead of expanding each
    // character into an ASCII escape. Both plugin runtimes read UTF-8.
    charset: 'utf8',
    minifySyntax: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['@deepseek-ai/*'],
    alias: workspaceAliases,
    legalComments: 'linked',
    logLevel: 'warning',
  });

  // Keep local replay reads independent of parsing, network requests, and PvE.
  // The host loads each sibling by its fixed relative name on first use.
  await build({
    entryPoints: {
      proxyFetch: join(root, 'src/proxyFetch.js'),
      midway: join(root, 'src/midway.js'),
      localParser: join(root, 'src/localParser.js'),
      traceAssembler: join(repoRoot, 'lib/agent/traceAssembler.js'),
    },
    outdir: targetDir,
    bundle: true,
    charset: 'utf8',
    minifySyntax: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    logLevel: 'warning',
  });

  // Loaded only on a local recording lookup, never by a CLI/tool-only host.
  await build({
    entryPoints: [join(root, 'src/recordings/index.js')],
    outfile: join(targetDir, 'recordings/index.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    logLevel: 'warning',
  });

  // 2. Host & Remote Typert descriptors (`lib/typert.host.js`, `lib/typert.remote-client.js`)
  await build({
    entryPoints: {
      'typert.host': join(root, 'src/typert.js'),
      'typert.remote-client': join(root, 'src/typert.js'),
    },
    outdir: targetDir,
    bundle: true,
    platform: 'neutral',
    format: 'esm',
    target: 'es2022',
    external: ['@deepseek-ai/*'],
    logLevel: 'warning',
  });

  // 3. Browser / Electron Web UI bundle (`lib/client.js`)
  await build({
    entryPoints: [join(root, 'src/client/index.tsx')],
    outfile: join(targetDir, 'client.js'),
    bundle: true,
    charset: 'utf8',
    platform: 'browser',
    format: 'cjs',
    target: 'es2022',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime', '@deepseek-ai/dsh-client-store'],
    alias: workspaceAliases,
    loader: { '.css': 'text' },
    define: {
      'import.meta.env.DEV': 'false',
      'import.meta.env.DSH_PACK_VERSION': JSON.stringify(version ?? ''),
      'import.meta.env.VITE_LANG_DETECT_BROWSER': '"0"',
      'import.meta.env': '{}',
    },
    banner: {
      js: 'window.__ModuleLoader__.load({ id: "@qianhaoq/dsh-dota2ai", factory: (require) => { var module = { exports: {} }; var exports = module.exports;',
    },
    footer: {
      js: 'return module.exports; } });',
    },
    legalComments: 'none',
    logOverride: { 'ignored-bare-import': 'silent' },
    logLevel: 'warning',
  });

  return hostOut;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(await buildPlugin());
}
