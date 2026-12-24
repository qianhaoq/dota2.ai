import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(process.cwd());
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

describe('Wave 7 — CI/CD security, Docker, .env.example & repo hygiene invariants', () => {
  it('restricts codex-request.yml pull_request_target to same-repository PRs', () => {
    const yml = read('.github/workflows/codex-request.yml');
    expect(yml).toContain('github.event.pull_request.head.repo.full_name == github.repository');
  });

  it('keeps ai-review.yml free of inline secret/base_ref shell interpolation and retired copilot-review', () => {
    const yml = read('.github/workflows/ai-review.yml');
    expect(yml).not.toContain('copilot-review:');
    expect(yml).toContain('--max-time 60');
    // Ensure ${{ secrets.* }} and ${{ github.base_ref }} appear only in `env:` declarations, not inside bash lines
    for (const line of yml.split('\n')) {
      const trimmed = line.trim();
      if (trimmed.includes('${{ secrets.') || trimmed.includes('${{ github.base_ref }}')) {
        expect(trimmed, `inline expression outside env: ${trimmed}`).toMatch(/^[A-Z0-9_]+:\s*\$\{\{/);
      }
    }
  });

  it('enforces review-engine typecheck, KB compile check, and packed CLI verify in ci.yml', () => {
    const ci = read('.github/workflows/ci.yml');
    expect(ci).toContain('npx tsc -p packages/review-engine/tsconfig.json --noEmit');
    expect(ci).toContain('node scripts/kb-compile.mjs --check');
    expect(ci).toContain('node packages/cli/scripts/verify-packed.js');
  });

  it('hardens Dockerfile and .dockerignore (workspace manifest, read-only app code, dynamic PORT healthcheck)', () => {
    const df = read('Dockerfile');
    expect(df).toContain('COPY packages/dsh/package.json ./packages/dsh/');
    expect(df).not.toContain('chown -R node:node /app');
    expect(df).toContain('${PORT:-8080}/health');

    const di = read('.dockerignore');
    expect(di).toContain('docs');
    expect(di).toContain('e2e');
    expect(di).toContain('packages/*/test');
    expect(di).toContain('!scripts/trace-worker.mjs');
  });

  it('keeps .env.example aligned with active env vars and free of retired variables', () => {
    const env = read('.env.example');
    for (const active of [
      'AGENT_UPLOAD_SA',
      'AGENT_UPLOAD_BUCKET',
      'AGENT_UPLOAD_DAILY_MAX',
      'AGENT_REPARSE_OLD_TRACES',
      'AGENT_PREARCHIVE_ENABLED',
      'DOTA2AI_DSH_WEB_SEARCH',
      'DEEPSEEK_API_KEY',
      'AGENT_BYOK_ENABLED',
    ]) {
      expect(env, `missing active var ${active}`).toContain(active);
    }
    for (const retired of [
      'REPLAY_INGEST_ENABLED',
      'REPLAY_WORKER_URL',
      'LLM_RATE_CHAT_PER_IP',
      'DEEPSEEK_THINKING',
      'GEMINI_API_KEY',
      'GEMINI_MODEL',
      'EVAL_GEMINI_API_KEY',
      'OPENAI_API_KEY',
      'OPENAI_MODEL',
      'EVAL_OPENAI_API_KEY',
    ]) {
      expect(env, `retired var still present: ${retired}`).not.toContain(retired);
    }
  });

  it('uses safe pathToFileURL/resolve ESM entrypoint checks across scripts/*.mjs and removes orphan files & unused deps', () => {
    const scriptsDir = join(root, 'scripts');
    for (const name of readdirSync(scriptsDir)) {
      if (!name.endsWith('.mjs')) continue;
      const src = readFileSync(join(scriptsDir, name), 'utf8');
      expect(src, `${name} still uses fragile file://\${process.argv[1]}`).not.toContain('`file://${process.argv[1]}`');
    }

    expect(existsSync(join(root, 'metadata.json'))).toBe(false);
    expect(existsSync(join(root, 'data/replay-facts/9088239359.json'))).toBe(false);
    expect(existsSync(join(root, 'data/replay-facts/9089115713.json'))).toBe(false);

    const pkg = JSON.parse(read('package.json'));
    expect(pkg.dependencies['lucide-react']).toBeUndefined();
    expect(pkg.dependencies.ws).toBeUndefined();
  });
});
