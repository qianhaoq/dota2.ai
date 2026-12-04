// @vitest-environment jsdom
/**
 * Obsidian Forge dark tokens, synchronous dark Dota 2 boot (index.html + src/index.css),
 * 127-hero WCAG AA aura contrast, and DSH font injection.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BRAND_HUE, OBSIDIAN_BG, OBSIDIAN_PANEL, OBSIDIAN_PANEL_2, contrast, posterPalette } from '../agent/heroHue';
import hues from '../agent/heroHues.json';
import { POSTER_FONTS_HREF, mountPosterFonts } from '../../packages/dsh/src/client/fonts';

const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const index = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
const dshClientEntry = readFileSync(resolve(process.cwd(), 'packages/dsh/src/client/index.tsx'), 'utf8');

/** The declarations of the first rule whose selector list has this text. */
function block(css: string, selectorPart: string): Record<string, string> {
  const at = css.indexOf(selectorPart);
  expect(at, selectorPart).toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', at);
  const body = css.slice(open + 1, css.indexOf('}', open));
  return Object.fromEntries(body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; }));
}

const forge = block(tokens, '.cx,');
const fontLinks = () => document.head.querySelectorAll('link[data-dota2ai-fonts="poster"]');

afterEach(() => {
  cleanup();
  fontLinks().forEach((l) => l.remove());
});

describe('synchronous dark Dota 2 boot and Obsidian Forge fonts', () => {
  it('index.html boots straight into dark Obsidian Forge mode with Cinzel, Plus Jakarta Sans, Golos Text, Noto Sans SC, and JetBrains Mono', () => {
    expect(html).toContain('<meta name="color-scheme" content="dark" />');
    expect(html).toContain(`<meta name="theme-color" content="${OBSIDIAN_BG}" />`);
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

  it('the page outside the app\'s roots boots dark on Obsidian Forge ground and light ink at :root', () => {
    const root = block(index, ':root {');
    expect(root['color-scheme']).toBe('dark');
    const page = block(index, 'html,\nbody,\n#root {');
    expect(page['background-color']).toBe(`var(--dota2ai-hero-tint, ${OBSIDIAN_BG})`);
    const body = block(index, 'body {');
    expect(body.color).toBe(`var(--dota2ai-hero-ink, ${posterPalette(BRAND_HUE).ink})`);
    expect(body['background-color']).toBe(`var(--dota2ai-hero-tint, ${OBSIDIAN_BG})`);
    expect(index).not.toContain('data-dota2ai-look');
  });

  it('DSH plugin mounts the Obsidian Forge font link in ctx.effect and cleans up without mutating documentElement.dataset', () => {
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

describe('Obsidian Forge design tokens', () => {
  it('defines every dark surface, border, ink, accent, chiseled radius, and font token on all four app roots', () => {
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
      expect(forge[name], `${name} in tokens.css`).toBeTruthy();
    }
    expect(forge['color-scheme']).toBe('dark');
    expect(forge['--panel']).toBe(OBSIDIAN_PANEL);
    expect(forge['--panel-2']).toBe(OBSIDIAN_PANEL_2);
    expect(forge['--accent-text']).toBe('var(--hero-accent)');
    expect(forge['--accent-ink']).toBe('#ffffff');
    expect(forge['--r-card']).toBe('16px');
    expect(forge['--r-inner']).toBe('10px');
    expect(forge['--r-pill']).toBe('8px');
    expect(forge['--display']).toContain("'Cinzel'");
    expect(forge['--sans']).toContain("'Plus Jakarta Sans', 'Noto Sans SC', 'Golos Text'");
    for (const root of ['.cx', '.cx-modal-backdrop', '.dota2ai-dsh-host', '.dota2ai-tool-card']) {
      expect(tokens).toContain(root);
    }
    expect(tokens).not.toContain('data-dota2ai-look');
  });

  it('fixed semantic colours and --accent-text (--hero-accent) hit WCAG AA on Obsidian surfaces and every hero ground', () => {
    const palettes = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])].map((h) => posterPalette(h));
    for (const name of ['--gold', '--radiant', '--dire', '--good', '--bad', '--warn', '--fix', '--ally', '--muted']) {
      expect(forge[name], name).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrast(forge[name], OBSIDIAN_PANEL), `${name} on --panel`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(forge[name], OBSIDIAN_PANEL_2), `${name} on --panel-2`).toBeGreaterThanOrEqual(4.5);
      for (const p of palettes) {
        expect(contrast(forge[name], p.tint), `${name} on ${p.tint}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(forge[name], p.tint2), `${name} on ${p.tint2}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const p of palettes) {
      expect(contrast(p.heroAccent, OBSIDIAN_PANEL), `heroAccent ${p.heroAccent} on --panel`).toBeGreaterThanOrEqual(5.8);
      expect(contrast(p.heroAccent, OBSIDIAN_PANEL_2), `heroAccent ${p.heroAccent} on --panel-2`).toBeGreaterThanOrEqual(5.2);
      expect(contrast(p.heroAccent, p.tint2), `heroAccent ${p.heroAccent} on ${p.tint2}`).toBeGreaterThanOrEqual(5.4);
      expect(contrast(p.heroAccent, p.heroDeep), `heroAccent ${p.heroAccent} on ${p.heroDeep}`).toBeGreaterThanOrEqual(5.2);
    }
  });

  it('a forged deep-aura surface (.pz-ink) stays high-contrast on every hero\'s deep aura', () => {
    const ink = block(tokens, '.cx .pz-ink');
    for (const name of Object.keys(ink)) if (name.startsWith('--')) expect(forge[name], `${name} has no base value`).toBeTruthy();
    expect(tokens).toContain('.dota2ai-dsh-host .pz-ink');
    expect(ink['color-scheme']).toBe('dark');
    expect(ink['--text']).toBe('#eef2f8');
    expect(ink['--text-2']).toBe('#b2bfd4');
    const palettes = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])].map((h) => posterPalette(h));
    for (const name of ['--radiant', '--dire', '--good', '--bad', '--warn', '--fix', '--ally']) {
      expect(ink[name], name).toMatch(/^#[0-9a-f]{6}$/);
      for (const p of palettes) expect(contrast(ink[name], p.heroDeep), `${name} on ${p.heroDeep}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const p of palettes) {
      expect(contrast(ink['--text'], p.heroDeep), `text on ${p.heroDeep}`).toBeGreaterThanOrEqual(10);
      expect(contrast(ink['--text-2'], p.heroDeep), `text-2 on ${p.heroDeep}`).toBeGreaterThanOrEqual(7);
    }
  });
});
