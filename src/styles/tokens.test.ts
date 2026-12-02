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
  'src/coach/poster.css',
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

describe('a card with its own hero in the poster look (.pz-own-hero)', () => {
  const css = readFileSync(resolve(ROOT, 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  /** The declarations of the block whose selector list begins with this text. */
  const block = (selector: string): Record<string, string> => {
    const at = css.indexOf(selector);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    const open = css.indexOf('{', at);
    return Object.fromEntries(css.slice(open + 1, css.indexOf('}', open)).split(';').map((d) => d.trim()).filter((d) => d.includes(':')).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; }));
  };
  const base = () => block('.cx,');
  const look = () => block("[data-dota2ai-look='poster'] .cx,");
  const own = () => block("[data-dota2ai-look='poster'] .cx .pz-own-hero");

  it('reads the hero\'s colours from the names the card sets on itself', () => {
    const [page, card] = [base(), own()];
    for (const runtime of Object.keys(posterVars(null))) {
      const token = runtime.replace('--dota2ai-', '--');
      expect(page[token], token).toContain(`var(${runtime},`);
      expect(card[token], token).toBe(page[token]);
    }
  });

  it('says again every token of the look that stands on the hero\'s colours — or what is inside would read the page\'s', () => {
    const card = own();
    const standing = Object.entries(look()).filter(([, value]) => /var\(--hero/.test(value));
    expect(standing.length).toBeGreaterThanOrEqual(8);
    for (const [name, value] of standing) expect(card[name], name).toBe(value);
  });
});
