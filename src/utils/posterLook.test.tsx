// @vitest-environment jsdom
/**
 * Dual-theme Daylight Paper (default) & Obsidian Forge (optional dark) tokens,
 * synchronous light boot with local dark preference restoration (index.html + src/index.css),
 * 127-hero WCAG AA aura contrast across both themes, and DSH host-DOM isolation.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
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
import { POSTER_FONTS_HREF, mountPosterFonts } from '../../packages/dsh/src/client/fonts';

const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const index = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const themeInit = readFileSync(resolve(process.cwd(), 'public/theme-init.js'), 'utf8');
const dshClientEntry = readFileSync(resolve(process.cwd(), 'packages/dsh/src/client/index.tsx'), 'utf8');

/** The declarations of the first rule whose selector list has this text. */
function block(css: string, selectorPart: string): Record<string, string> {
  const at = css.indexOf(selectorPart);
  expect(at, selectorPart).toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', at);
  const body = css.slice(open + 1, css.indexOf('}', open));
  return Object.fromEntries(body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; }));
}

const daylight = block(tokens, '.cx,');
const obsidian = block(tokens, ".cx[data-theme='dark'],");
const fontLinks = () => document.head.querySelectorAll('link[data-dota2ai-fonts="poster"]');

afterEach(() => {
  cleanup();
  fontLinks().forEach((l) => l.remove());
});

describe('synchronous Daylight Paper boot, optional dark restore, and typography', () => {
  it('index.html boots into Daylight Paper mode with light/dark color-scheme, CSP-safe same-origin theme restore script, and brand fonts', () => {
    expect(html).toContain('<meta name="color-scheme" content="light dark" />');
    expect(html).toContain(`<meta name="theme-color" content="${DAYLIGHT_BG}" />`);
    expect(html).toContain('<script src="/theme-init.js"></script>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(themeInit).toContain("localStorage.getItem('dota2ai.theme') === 'dark'");
    expect(themeInit).toContain("document.documentElement.dataset.theme = 'dark'");
    expect(html).toContain('Cinzel');
    expect(html).toContain('Plus+Jakarta+Sans');
    expect(html).toContain('Golos+Text');
    expect(html).toContain('Noto+Sans+SC');
    expect(html).toContain('JetBrains+Mono');
    expect(html).toContain(POSTER_FONTS_HREF);
    expect(html).not.toContain('Bricolage+Grotesque');
    expect(html).not.toContain('Newsreader');
    expect(html).not.toContain('family=Inter');
  });

  it('the page outside the app\'s roots boots Daylight Paper and switches cleanly on :root[data-theme="dark"]', () => {
    const root = block(index, ':root {');
    expect(root['color-scheme']).toBe('light');
    const darkRoot = block(index, ":root[data-theme='dark'] {");
    expect(darkRoot['color-scheme']).toBe('dark');
    const page = block(index, 'html,\nbody,\n#root {');
    expect(page['background-color']).toBe(`var(--dota2ai-hero-tint, ${DAYLIGHT_BG})`);
    const body = block(index, 'body {');
    expect(body.color).toBe(`var(--dota2ai-hero-ink, ${posterPalette(BRAND_HUE, 'light').ink})`);
    expect(body['background-color']).toBe(`var(--dota2ai-hero-tint, ${DAYLIGHT_BG})`);
    expect(index).not.toContain('data-dota2ai-look');
    // Mobile iOS Safari input auto-zoom safeguard & reduced-motion accessibility safeguard.
    expect(index).toMatch(/@media \(max-width:\s*640px\)\s*\{[\s\S]*input,\s*textarea,\s*select\s*\{[\s\S]*font-size:\s*16px !important;/);
    expect(index).toMatch(/@media \(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*animation-duration:\s*0\.01ms !important;[\s\S]*transition-duration:\s*0\.01ms !important;/);
  });

  it('DSH plugin mounts the font link in ctx.effect and cleans up without mutating documentElement.dataset', () => {
    const datasetBefore = { ...document.documentElement.dataset };
    const unmount = mountPosterFonts(document);
    expect(fontLinks().length).toBe(1);
    expect((fontLinks()[0] as HTMLLinkElement).href).toBe(POSTER_FONTS_HREF);
    expect({ ...document.documentElement.dataset }).toEqual(datasetBefore);
    // Idempotent when already mounted.
    const second = mountPosterFonts(document);
    expect(fontLinks().length).toBe(1);
    second();
    expect(fontLinks().length).toBe(1);
    unmount();
    expect(fontLinks().length).toBe(0);
    expect({ ...document.documentElement.dataset }).toEqual(datasetBefore);
    // Safe with null/undefined document and wired into DSH client entry without dataset mutation.
    expect(() => mountPosterFonts(null)()).not.toThrow();
    expect(dshClientEntry).toContain('mountPosterFonts(document)');
    expect(dshClientEntry).not.toContain('documentElement.dataset');
    expect(dshClientEntry).not.toContain('data-dota2ai-look');
  });

  it('the DSH panel renders inside .dota2ai-dsh-host without touching documentElement.dataset', async () => {
    const { Dota2AiPanel } = await import('../../packages/dsh/src/client/Dota2AiPanel');
    const nav = { path: '/?lang=en', revision: 1 };
    const datasetBefore = { ...document.documentElement.dataset };
    const view = render(
      <Dota2AiPanel
        t={(k) => (k === 'open' ? 'Open' : k)}
        useNav={(sel) => sel(nav)}
      />,
    );
    expect(view.getByTestId('dota2ai-dsh-panel').classList.contains('dota2ai-dsh-host')).toBe(true);
    expect({ ...document.documentElement.dataset }).toEqual(datasetBefore);
    view.unmount();
    expect({ ...document.documentElement.dataset }).toEqual(datasetBefore);
  });
});

describe('Daylight Paper (default) & Obsidian Forge (dark) design tokens', () => {
  it('defines every surface, border, ink, accent, radius, and font token on all four app roots for both themes', () => {
    for (const name of [
      '--bg', '--ink', '--ink-2', '--panel', '--panel-2', '--panel-3', '--inset',
      '--border', '--border-strong', '--edge', '--line', '--line-2', '--line-strong',
      '--text', '--text-2', '--text-3', '--muted',
      '--display', '--sans', '--serif', '--mono',
      '--accent', '--accent-bright', '--accent-text', '--accent-soft', '--accent-ink',
      '--gold', '--gold-soft', '--radiant', '--radiant-soft', '--dire', '--dire-soft',
      '--good', '--bad', '--warn', '--fix', '--ally',
      '--r-card', '--r-inner', '--r-pill', '--radius-lg', '--radius-md', '--radius-sm',
      '--shadow-card', '--shadow-float',
    ]) {
      expect(daylight[name], `${name} in daylight tokens.css`).toBeTruthy();
    }
    expect(daylight['color-scheme']).toBe('light');
    expect(daylight['--panel']).toBe(DAYLIGHT_PANEL);
    expect(daylight['--panel-2']).toBe(DAYLIGHT_PANEL_2);
    expect(daylight['--accent-text']).toBe('var(--hero-accent)');
    expect(daylight['--accent-ink']).toBe('#ffffff');
    expect(daylight['--r-card']).toBe('16px');
    expect(daylight['--r-inner']).toBe('10px');
    expect(daylight['--r-pill']).toBe('8px');
    expect(daylight['--display']).toContain("'Cinzel'");
    expect(daylight['--sans']).toContain("'Plus Jakarta Sans', 'Noto Sans SC', 'Golos Text'");

    expect(obsidian['color-scheme']).toBe('dark');
    expect(obsidian['--panel']).toBe(OBSIDIAN_PANEL);
    expect(obsidian['--panel-2']).toBe(OBSIDIAN_PANEL_2);

    for (const root of ['.cx', '.cx-modal-backdrop', '.dota2ai-dsh-host', '.dota2ai-tool-card']) {
      expect(tokens).toContain(root);
      expect(tokens).toContain(`${root}[data-theme='dark']`);
    }
    expect(tokens).not.toContain('data-dota2ai-look');
  });

  it('fixed semantic colours and --accent-text (--hero-accent) hit WCAG AA on Daylight default AND Obsidian dark surfaces across all 127 heroes', () => {
    const uniqueHues = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])];
    const lightPalettes = uniqueHues.map((h) => posterPalette(h, 'light'));
    const darkPalettes = uniqueHues.map((h) => posterPalette(h, 'dark'));

    for (const name of ['--gold', '--radiant', '--dire', '--good', '--bad', '--warn', '--fix', '--ally', '--muted']) {
      expect(daylight[name], `daylight ${name}`).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrast(daylight[name], DAYLIGHT_PANEL), `daylight ${name} on --panel`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(daylight[name], DAYLIGHT_PANEL_2), `daylight ${name} on --panel-2`).toBeGreaterThanOrEqual(4.5);
      for (const p of lightPalettes) {
        expect(contrast(daylight[name], p.tint), `daylight ${name} on ${p.tint}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(daylight[name], p.tint2), `daylight ${name} on ${p.tint2}`).toBeGreaterThanOrEqual(4.5);
      }

      expect(obsidian[name], `dark ${name}`).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrast(obsidian[name], OBSIDIAN_PANEL), `dark ${name} on --panel`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(obsidian[name], OBSIDIAN_PANEL_2), `dark ${name} on --panel-2`).toBeGreaterThanOrEqual(4.5);
      for (const p of darkPalettes) {
        expect(contrast(obsidian[name], p.tint), `dark ${name} on ${p.tint}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(obsidian[name], p.tint2), `dark ${name} on ${p.tint2}`).toBeGreaterThanOrEqual(4.5);
      }
    }

    for (const p of lightPalettes) {
      expect(contrast(p.heroAccent, DAYLIGHT_PANEL), `light heroAccent ${p.heroAccent} on --panel`).toBeGreaterThanOrEqual(5.8);
      expect(contrast(p.heroAccent, DAYLIGHT_PANEL_2), `light heroAccent ${p.heroAccent} on --panel-2`).toBeGreaterThanOrEqual(5.2);
      expect(contrast(p.heroAccent, p.tint2), `light heroAccent ${p.heroAccent} on ${p.tint2}`).toBeGreaterThanOrEqual(5.2);
    }
    for (const p of darkPalettes) {
      expect(contrast(p.heroAccent, OBSIDIAN_PANEL), `dark heroAccent ${p.heroAccent} on --panel`).toBeGreaterThanOrEqual(5.8);
      expect(contrast(p.heroAccent, OBSIDIAN_PANEL_2), `dark heroAccent ${p.heroAccent} on --panel-2`).toBeGreaterThanOrEqual(5.2);
      expect(contrast(p.heroAccent, p.tint2), `dark heroAccent ${p.heroAccent} on ${p.tint2}`).toBeGreaterThanOrEqual(5.4);
      expect(contrast(p.heroAccent, p.heroDeep), `dark heroAccent ${p.heroAccent} on ${p.heroDeep}`).toBeGreaterThanOrEqual(5.2);
    }
  });

  it('a forged deep-aura surface (.pz-ink) stays high-contrast on every hero\'s deep aura in both themes', () => {
    const ink = block(tokens, '.cx .pz-ink');
    for (const name of Object.keys(ink)) if (name.startsWith('--')) expect(daylight[name], `${name} has no base value`).toBeTruthy();
    expect(tokens).toContain('.dota2ai-dsh-host .pz-ink');
    expect(ink['color-scheme']).toBe('dark');
    expect(ink['--text']).toBe('#eef2f8');
    expect(ink['--text-2']).toBe('#b2bfd4');
    const palettes = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])].map((h) => posterPalette(h, 'dark'));
    for (const name of ['--accent-text', '--gold', '--radiant', '--dire', '--good', '--bad', '--warn', '--fix', '--ally']) {
      expect(ink[name], name).toMatch(/^#[0-9a-f]{6}$/);
      for (const p of palettes) expect(contrast(ink[name], p.heroDeep), `${name} on ${p.heroDeep}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const p of palettes) {
      expect(contrast(ink['--text'], p.heroDeep), `text on ${p.heroDeep}`).toBeGreaterThanOrEqual(10);
      expect(contrast(ink['--text-2'], p.heroDeep), `text-2 on ${p.heroDeep}`).toBeGreaterThanOrEqual(7);
    }
  });
});
