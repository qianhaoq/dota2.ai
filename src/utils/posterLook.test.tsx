// @vitest-environment jsdom
/**
 * Single-layer poster tokens, synchronous light boot (index.html + src/index.css), and DSH font injection.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { contrast, posterPalette, BRAND_HUE } from '../agent/heroHue';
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

const poster = block(tokens, '.cx,');
const fontLinks = () => document.head.querySelectorAll('link[data-dota2ai-fonts="poster"]');

afterEach(() => {
  cleanup();
  fontLinks().forEach((l) => l.remove());
});

describe('synchronous light boot and fonts', () => {
  it('index.html boots straight into light mode with the brand ground and poster font stack', () => {
    expect(html).toContain('<meta name="color-scheme" content="light" />');
    expect(html).toContain(`<meta name="theme-color" content="${posterPalette(BRAND_HUE).tint}" />`);
    expect(html).toContain('Bricolage+Grotesque');
    expect(html).toContain('Golos+Text');
    expect(html).toContain('Noto+Sans+SC');
    expect(html).toContain('JetBrains+Mono');
    expect(html).not.toContain('Newsreader');
    expect(html).not.toContain('family=Inter');
  });

  it('the page outside the app\'s roots takes the light ground and ink at :root with zero dark fallback', () => {
    const root = block(index, ':root {');
    expect(root['color-scheme']).toBe('light');
    const page = block(index, 'html,\nbody,\n#root {');
    expect(page['background-color']).toBe(`var(--dota2ai-hero-tint, ${posterPalette(BRAND_HUE).tint})`);
    const body = block(index, 'body {');
    expect(body.color).toBe(`var(--dota2ai-hero-ink, ${posterPalette(BRAND_HUE).ink})`);
    expect(body['background-color']).toBe(`var(--dota2ai-hero-tint, ${posterPalette(BRAND_HUE).tint})`);
    expect(index).not.toContain('#07090d');
    expect(index).not.toContain('data-dota2ai-look');
  });

  it('DSH plugin mounts the poster font link in ctx.effect and cleans up without mutating documentElement.dataset', () => {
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

describe('single-layer poster tokens', () => {
  it('defines every surface, text, accent and type token on all four app roots with light color-scheme', () => {
    for (const name of ['--ink', '--panel', '--panel-2', '--panel-3', '--inset', '--edge', '--line', '--line-2', '--line-strong', '--text', '--text-2', '--text-3', '--sans', '--serif', '--mono', '--accent', '--accent-bright', '--accent-text', '--accent-soft', '--accent-ink', '--radiant', '--radiant-soft', '--dire', '--dire-soft', '--good', '--fix', '--ally', '--radius-lg', '--radius-md', '--radius-sm', '--shadow-card', '--shadow-float']) {
      expect(poster[name], `${name} in tokens.css`).toBeTruthy();
    }
    expect(poster['--accent-text']).toBe('var(--hero-deep)');
    expect(poster['color-scheme']).toBe('light');
    expect(poster['--sans']).toContain("'Bricolage Grotesque', 'Golos Text', 'Noto Sans SC'");
    for (const root of ['.cx', '.cx-modal-backdrop', '.dota2ai-dsh-host', '.dota2ai-tool-card']) {
      expect(tokens).toContain(root);
    }
    expect(tokens).not.toContain('data-dota2ai-look');
  });

  it('its fixed colours and --accent-text (--hero-deep) read on every hero\'s ground and on a card', () => {
    const grounds = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])].map((h) => posterPalette(h));
    for (const name of ['--radiant', '--dire', '--good', '--fix', '--ally']) {
      expect(poster[name], name).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrast(poster[name], '#ffffff'), `${name} on a card`).toBeGreaterThanOrEqual(4.5);
      for (const g of grounds) {
        expect(contrast(poster[name], g.tint), `${name} on ${g.tint}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(poster[name], g.tint2), `${name} on ${g.tint2}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const g of grounds) {
      expect(contrast(g.heroDeep, '#ffffff'), `heroDeep ${g.heroDeep} on white`).toBeGreaterThanOrEqual(5.8);
      expect(contrast(g.heroDeep, g.tint2), `heroDeep ${g.heroDeep} on ${g.tint2}`).toBeGreaterThanOrEqual(5.8);
      expect(contrast(g.heroDeep, g.tint), `heroDeep ${g.heroDeep} on ${g.tint}`).toBeGreaterThanOrEqual(5.0);
    }
    expect(poster['--accent-ink']).toBe('#ffffff');
  });

  it('a surface in ink (.pz-ink) has its own values, readable on every hero\'s ink', () => {
    const ink = block(tokens, '.cx .pz-ink');
    for (const name of Object.keys(ink)) if (name.startsWith('--')) expect(poster[name], `${name} has no base value`).toBeTruthy();
    expect(tokens).toContain('.dota2ai-dsh-host .pz-ink');
    expect(ink['color-scheme']).toBe('dark');
    expect(ink['--text']).toBe('#ffffff');
    expect(ink['--text-2']).toBe('var(--hero-tint)');
    const grounds = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])].map((h) => posterPalette(h));
    for (const name of ['--radiant', '--dire', '--good', '--fix', '--ally']) {
      expect(ink[name], name).toMatch(/^#[0-9a-f]{6}$/);
      expect(ink[name], name).not.toBe(poster[name]);
      for (const g of grounds) expect(contrast(ink[name], g.ink), `${name} on ${g.ink}`).toBeGreaterThanOrEqual(4.5);
    }
    for (const g of grounds) {
      expect(contrast('#ffffff', g.ink), `white on ${g.ink}`).toBeGreaterThanOrEqual(7);
      expect(contrast(g.tint, g.ink), `${g.tint} on ${g.ink}`).toBeGreaterThanOrEqual(7);
    }
  });
});
