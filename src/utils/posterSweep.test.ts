/**
 * Dual-theme Daylight Paper (default) & Obsidian Forge (dark) CSS & WCAG AA guard.
 *
 * Ensures zero pastel-peach legacy hex regressions leak back into stylesheets,
 * zero legacy `[data-dota2ai-look]` selectors remain, zero `transition: all`,
 * zero hardcoded stark white backgrounds in component sheets (always use semantic `--panel`
 * so dark mode switches cleanly), zero `--hero-ink` or `--text` misused as a background fill,
 * and every semantic token hits WCAG AA contrast (>= 4.5:1) in BOTH Daylight and Dark themes.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  BRAND_HUE,
  DAYLIGHT_BG,
  DAYLIGHT_PANEL,
  DAYLIGHT_PANEL_2,
  OBSIDIAN_BG,
  OBSIDIAN_PANEL,
  OBSIDIAN_PANEL_2,
  contrast,
  posterPalette,
} from '../agent/heroHue';
import hues from '../agent/heroHues.json';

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

const BANNED_LIGHT_HEX = /#(?:ffd4cb|ffebe7|2e100b|2c1612|5a2a22)\b/i;
const STARK_WHITE_GROUND = /^(?:#fff(?:fff)?|white|rgb\(\s*255\s*,\s*255\s*,\s*255\s*\))$/i;

const COMPONENT_SHEETS = [
  'src/index.css',
  'src/coach/coach.css',
  'src/coach/cards.css',
  'src/coach/poster.css',
  'src/agent/agent.css',
  'src/agent/poster.css',
  'src/patch/patch.css',
  'src/studio/studio.css',
  'packages/dsh/src/client/dsh-overrides.css',
];

const ALL_SHEETS = ['src/styles/tokens.css', ...COMPONENT_SHEETS];

describe('Daylight Paper & Obsidian Forge CSS invariants', () => {
  it('contains zero legacy [data-dota2ai-look] attribute selectors anywhere', () => {
    for (const file of ALL_SHEETS) {
      expect(read(file), file).not.toContain('data-dota2ai-look');
    }
  });

  it.each(ALL_SHEETS)('%s has zero pastel-peach legacy hex leaks and zero transition: all', (file) => {
    const css = read(file);
    expect(css, file).not.toMatch(BANNED_LIGHT_HEX);
    expect(css, file).not.toMatch(/transition\s*:[^;]*\ball\b/i);
  });

  it.each(COMPONENT_SHEETS)('%s uses semantic tokens (no hardcoded stark white ground and never uses --hero-ink or --text as background)', (file) => {
    const rules = rulesOf(read(file));
    expect(rules.length).toBeGreaterThan(0);
    const whiteGrounds: string[] = [];
    const inkGrounds: string[] = [];
    for (const r of rules) {
      const ground = r.declarations.background ?? r.declarations['background-color'];
      if (!ground) continue;
      if (STARK_WHITE_GROUND.test(ground)) {
        whiteGrounds.push(...r.selectors.map((s) => `${s} (${ground})`));
      }
      if (/^var\(--(?:hero-ink|text)\)$/.test(ground)) {
        inkGrounds.push(...r.selectors.map((s) => `${s} (${ground})`));
      }
    }
    expect(whiteGrounds).toEqual([]);
    expect(inkGrounds).toEqual([]);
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

describe('what Daylight Paper & Obsidian Forge tokens stand on', () => {
  it('ink, muted, gold, and signal tokens all hit WCAG AA (>= 4.5:1) in BOTH Daylight default and Obsidian Dark modes', () => {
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
    const daylight = block('.cx,');
    const obsidian = block(".cx[data-theme='dark'],");
    const ink = block('.cx .pz-ink');

    const lightSurfaces = [DAYLIGHT_BG, DAYLIGHT_PANEL, DAYLIGHT_PANEL_2];
    const darkSurfaces = [OBSIDIAN_BG, OBSIDIAN_PANEL, OBSIDIAN_PANEL_2];
    for (const name of ['--muted', '--text-3', '--gold', '--radiant', '--dire', '--good', '--bad', '--warn', '--fix', '--ally']) {
      expect(daylight[name], `daylight ${name}`).toMatch(/^#[0-9a-f]{6}$/i);
      for (const bg of lightSurfaces) {
        expect(contrast(daylight[name], bg), `daylight ${name} (${daylight[name]}) on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(obsidian[name], `dark ${name}`).toMatch(/^#[0-9a-f]{6}$/i);
      for (const bg of darkSurfaces) {
        expect(contrast(obsidian[name], bg), `dark ${name} (${obsidian[name]}) on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }

    const palettes = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])].map((h) => posterPalette(h, 'dark'));
    for (const name of ['--accent-text', '--gold', '--radiant', '--dire', '--good', '--bad', '--warn', '--fix', '--ally']) {
      expect(ink[name], `.pz-ink ${name}`).toMatch(/^#[0-9a-f]{6}$/i);
      for (const p of palettes) {
        expect(contrast(ink[name], p.heroDeep), `.pz-ink ${name} on ${p.heroDeep}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('the match strip stands on the hero deep aura surface: its rule and its class go together', () => {
    expect(read('src/agent/MatchHeroBanner.tsx')).toContain('ag-head ag-banner pz-ink');
    const bannerRule = rulesOf(read('src/agent/agent.css')).find((r) => r.selectors.includes('.ag-head.ag-banner'));
    expect(bannerRule?.declarations.background).toBe('var(--hero-deep)');
  });
});
