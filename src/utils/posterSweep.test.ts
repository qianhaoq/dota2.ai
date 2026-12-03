/**
 * Strict zero-dark-literal guard: the site is now single-layer light poster styling.
 *
 * Legacy dark-mode CSS used literal pale greens/reds/near-whites for text and near-black fills/gradients for
 * backgrounds. With the dark look deleted, any literal pale text or near-black background outside explicit
 * ink/poster/ticket surfaces (.pz-ink, .pz-poster, .pz-ticket) would render unreadable on light cards — and
 * any leftover `[data-dota2ai-look]` attribute selector is dead code.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { contrast } from '../agent/heroHue';

const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

type Rule = { selectors: string[]; declarations: Record<string, string> };
/** Every rule of a stylesheet; a rule inside @media is read like any other. */
function rulesOf(css: string): Rule[] {
  return [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({
    selectors: m[1].split(',').map((s) => s.trim()).filter(Boolean),
    declarations: Object.fromEntries(
      m[2]
        .split(';')
        .map((d) => d.trim())
        .filter((d) => d.includes(':'))
        .map((d) => {
          const i = d.indexOf(':');
          return [d.slice(0, i).trim(), d.slice(i + 1).trim().replace(/\s+/g, ' ')];
        }),
    ),
  }));
}

const WHITE = '#ffffff';
const RGBA = 'rgba?\\(\\s*(\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)';
const hexOf = (r: string, g: string, b: string) => `#${[r, g, b].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`;
const alphaOf = (a: string | undefined) => (a === undefined ? 1 : Number(a));

/** A literal text colour that cannot be read on a white card: a pale hex, or a pale rgba that is not nearly clear. */
function paleText(value: string): boolean {
  if (/^#[0-9a-f]{6}$/i.test(value)) return contrast(value, WHITE) < 3;
  const m = value.match(new RegExp(`^${RGBA}$`));
  return m != null && contrast(hexOf(m[1], m[2], m[3]), WHITE) < 3 && alphaOf(m[4]) >= 0.3;
}

const darkStop = (r: string, g: string, b: string, a: string | undefined) => Math.max(Number(r), Number(g), Number(b)) < 60 && alphaOf(a) >= 0.35;
/**
 * A literal ground of near-black: one colour that is dark and mostly opaque, a gradient of dark hex colours,
 * or a gradient with a dark, mostly opaque rgba stop.
 */
function darkGround(value: string): boolean {
  const first = value.match(new RegExp(`^${RGBA}`));
  if (first) return darkStop(first[1], first[2], first[3], first[4]);
  if (/^#[0-9a-f]{6}\b/i.test(value)) return contrast(value.slice(0, 7), WHITE) > 15;
  if (!value.includes('gradient')) return false;
  const hex = value.match(/#[0-9a-f]{6}/gi) ?? [];
  if (hex.length > 0 && hex.every((c) => contrast(c, WHITE) > 15)) return true;
  return [...value.matchAll(new RegExp(RGBA, 'g'))].some((m) => darkStop(m[1], m[2], m[3], m[4]));
}

const DARK_SURFACE_SCOPES = /\.(?:pz-ink|pz-poster|pz-ticket)\b/;
const isDarkSurfaceScoped = (selector: string) => DARK_SURFACE_SCOPES.test(selector);

const COMPONENT_SHEETS = [
  'src/index.css',
  'src/coach/coach.css',
  'src/coach/cards.css',
  'src/coach/poster.css',
  'src/agent/agent.css',
  'src/agent/poster.css',
  'src/patch/patch.css',
  'packages/dsh/src/client/dsh-overrides.css',
];

const ALL_SHEETS = ['src/styles/tokens.css', ...COMPONENT_SHEETS];

describe('single-layer light poster CSS invariants', () => {
  it('contains zero legacy [data-dota2ai-look] attribute selectors anywhere', () => {
    for (const file of ALL_SHEETS) {
      expect(read(file), file).not.toContain('data-dota2ai-look');
    }
  });

  it.each(COMPONENT_SHEETS)('%s has zero literal pale text colours outside explicit dark surfaces', (file) => {
    const rules = rulesOf(read(file));
    expect(rules.length).toBeGreaterThan(0);
    const bad = rules.flatMap((r) => {
      if (!r.declarations.color || !paleText(r.declarations.color)) return [];
      return r.selectors.filter((s) => !isDarkSurfaceScoped(s)).map((s) => `${s} (${r.declarations.color})`);
    });
    expect(bad).toEqual([]);
  });

  it.each(COMPONENT_SHEETS)('%s has zero near-black literal backgrounds outside explicit dark surfaces', (file) => {
    const rules = rulesOf(read(file));
    const bad = rules.flatMap((r) => {
      const ground = r.declarations.background ?? r.declarations['background-color'];
      if (!ground || !darkGround(ground)) return [];
      return r.selectors.filter((s) => !isDarkSurfaceScoped(s)).map((s) => `${s} (${ground})`);
    });
    expect(bad).toEqual([]);
  });

  it.each(COMPONENT_SHEETS)('%s never sets text color directly to var(--accent) (use --accent-text for WCAG AA)', (file) => {
    const rules = rulesOf(read(file));
    const bad = rules.flatMap((r) => {
      if (!r.declarations.color || !/\bvar\(--accent\)/.test(r.declarations.color)) return [];
      return r.selectors.map((s) => `${s} (${r.declarations.color})`);
    });
    expect(bad).toEqual([]);
  });

  it('side colours stay semantic tokens: --radiant for Radiant, --dire for Dire', () => {
    for (const file of ['src/agent/agent.css', 'src/agent/poster.css']) {
      for (const r of rulesOf(read(file))) {
        if (!r.declarations.color) continue;
        for (const s of r.selectors) {
          if (/\.is-radiant(?![\w-])/.test(s) && !/\.is-dire(?![\w-])/.test(s)) {
            expect(r.declarations.color, `${file}: ${s}`).toBe('var(--radiant)');
          }
          if (/\.is-dire(?![\w-])/.test(s) && !/\.is-radiant(?![\w-])/.test(s)) {
            expect(r.declarations.color, `${file}: ${s}`).toBe('var(--dire)');
          }
        }
      }
    }
  });
});

describe('what the tokens stand on', () => {
  it('signal tokens read on a white card and are light again on a surface in ink', () => {
    const tokens = read('src/styles/tokens.css');
    const block = (selectorPart: string) => {
      const at = tokens.indexOf(selectorPart);
      expect(at, selectorPart).toBeGreaterThanOrEqual(0);
      const open = tokens.indexOf('{', at);
      return Object.fromEntries(
        tokens
          .slice(open + 1, tokens.indexOf('}', open))
          .split(';')
          .map((d) => d.trim())
          .filter((d) => d.includes(':'))
          .map((d) => {
            const i = d.indexOf(':');
            return [d.slice(0, i).trim(), d.slice(i + 1).trim()];
          }),
      ) as Record<string, string>;
    };
    const card = block('.cx,');
    const ink = block('.cx .pz-ink');
    for (const name of ['--radiant', '--dire', '--good', '--fix', '--ally']) {
      expect(contrast(card[name], WHITE), `${name} on a card`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(ink[name], WHITE), `${name} in ink is a light colour`).toBeLessThan(3);
    }
  });

  it('the match strip is one of the surfaces in ink: its rule and its class go together', () => {
    expect(read('src/agent/MatchHeroBanner.tsx')).toContain('ag-head ag-banner pz-ink');
    const bannerRule = rulesOf(read('src/agent/agent.css')).find((r) => r.selectors.includes('.ag-head.ag-banner'));
    expect(bannerRule?.declarations.background).toBe('var(--hero-ink)');
  });
});
