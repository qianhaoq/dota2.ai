import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const nodeMajor = Number(process.versions.node.split('.')[0]);

export default defineConfig({
  resolve: {
    alias: {
      // In a git worktree whose node_modules is symlinked to the main checkout,
      // node_modules/@dota2ai/* points back to the main checkout's packages/.
      // Resolve workspace packages from this checkout instead.
      '@dota2ai/review-engine': path.resolve(rootDir, 'packages/review-engine/src/index.js'),
      '@dota2ai/mcp': path.resolve(rootDir, 'packages/mcp/src/index.js'),
      'dota2ai/client': path.resolve(rootDir, 'packages/cli/src/client.js'),
      'dota2ai/coach': path.resolve(rootDir, 'packages/cli/src/coachApi.js'),
      'dota2ai/agent': path.resolve(rootDir, 'packages/cli/src/agent.js'),
      'dota2ai/render': path.resolve(rootDir, 'packages/cli/src/coach.js'),
      'dota2ai/handlers': path.resolve(rootDir, 'packages/cli/src/handlers.js'),
      'dota2ai/tools': path.resolve(rootDir, 'packages/cli/src/toolDocs.js'),
      'dota2ai/wiki': path.resolve(rootDir, 'packages/cli/src/wiki.js'),
    },
  },
  test: {
    globals: true,
    environment: 'node',
    // Node 25+/26+ exposes experimental global WebStorage that collides with jsdom's Storage
    // unless disabled; keep empty on Node 20–24 which do not recognize the flag.
    ...(nodeMajor >= 25 ? { execArgv: ['--no-experimental-webstorage'] } : {}),
    include: ['src/**/*.test.{ts,tsx}', 'packages/*/test/**/*.test.{js,ts}', 'evals/coaching/**/*.test.js'],
    // One temp directory per run, removed when the run ends: tests leave what they make in `os.tmpdir()` (#735).
    globalSetup: ['./scripts/vitest-tmp-root.mjs'],
    server: {
      deps: {
        inline: [/^@dota2ai\//],
      },
    },
    coverage: {
      reporter: ['text', 'html'],
      include: ['src/utils/**/*.ts'],
      exclude: ['**/*.test.ts']
    }
  }
});
