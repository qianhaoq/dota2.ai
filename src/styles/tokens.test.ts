import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { posterVars } from '../agent/heroHue';

const ROOT = resolve(import.meta.dirname, '../..');
const CSS_FILES = [
  'src/styles/tokens.css',
  'src/index.css',
  'src/coach/coach.css',
  'src/coach/cards.css',
  'src/agent/agent.css',
  'src/agent/poster.css',
  'src/patch/patch.css',
  'packages/dsh/src/client/dsh-overrides.css',
];

/**
 * Runtime-injected custom properties set via JS (not static CSS tokens): the viewport's height, and the colours
 * of the hero a page is about (src/agent/usePosterHero.ts sets exactly the names `posterVars` gives).
 */
const RUNTIME_VARS = new Set(['--app-height', ...Object.keys(posterVars(null))]);

describe('Phase 3 single-layer CSS token system', () => {
  const tokensCss = readFileSync(resolve(ROOT, 'src/styles/tokens.css'), 'utf8');
  const definedTokens = new Set(
    [...tokensCss.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map((m) => m[1]),
  );

  it('scopes tokens.css strictly to dota2.ai roots (never :root) for DSH host-page isolation', () => {
    expect(definedTokens.size).toBeGreaterThanOrEqual(30);
    // Strip comments before checking selectors.
    const noComments = tokensCss.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(noComments).not.toMatch(/:root\b/);
    expect(noComments).toMatch(/\.cx\b/);
    expect(noComments).toMatch(/\.cx-modal-backdrop\b/);
    expect(noComments).toMatch(/\.dota2ai-dsh-host\b/);
    expect(noComments).toMatch(/\.dota2ai-tool-card\b/);
  });

  it('keeps all CSS custom property usages backed by src/styles/tokens.css with zero legacy/undefined vars', () => {
    for (const rel of CSS_FILES) {
      const text = readFileSync(resolve(ROOT, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(text, `${rel} must not contain @tailwind directives`).not.toMatch(/@tailwind\b|@apply\b/);
      expect(text, `${rel} must not reintroduce --war-* or --k3-* parallel layers`).not.toMatch(/--(?:war|k3)-[a-z0-9-]+/);

      for (const m of text.matchAll(/var\(\s*(--[a-z0-9-]+)/g)) {
        const name = m[1];
        if (RUNTIME_VARS.has(name)) continue;
        expect(definedTokens.has(name), `Undefined CSS token ${name} in ${rel}`).toBe(true);
      }

      // Only tokens.css (and responsive --ag-subnav-top overrides) should define custom properties.
      if (rel !== 'src/styles/tokens.css') {
        const localDefs = [...text.matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map((m) => m[1]);
        const unexpected = localDefs.filter((v) => v !== '--ag-subnav-top');
        expect(unexpected, `Unexpected duplicate token definitions in ${rel}`).toEqual([]);
      }
    }
  });

  it('keeps unused Tailwind/PostCSS configs and legacy review.css removed', () => {
    expect(existsSync(resolve(ROOT, 'tailwind.config.js'))).toBe(false);
    expect(existsSync(resolve(ROOT, 'postcss.config.js'))).toBe(false);
    expect(existsSync(resolve(ROOT, 'src/coach/review.css'))).toBe(false);
  });
});
