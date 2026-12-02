// @vitest-environment jsdom
/**
 * The poster look (#633) is a second set of values for the same tokens, on while the document says so. The flag
 * `ui_poster` says so (src/v2/FlagsProvider.tsx); it is off unless a visitor asks for it by URL.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FlagsProvider, LOOK_ATTRIBUTE, POSTER_FONTS_HREF, PREVIEW_STORE_KEY, applyLook, useFlags } from '../v2/FlagsProvider';
import { contrast, posterPalette, BRAND_HUE } from '../agent/heroHue';
import hues from '../agent/heroHues.json';

// Read from the repo root: under jsdom a module's own URL is not a file's.
const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const index = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the first rule whose selector list has this text. */
function block(css: string, selectorPart: string): Record<string, string> {
  const at = css.indexOf(selectorPart);
  expect(at, selectorPart).toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', at);
  const body = css.slice(open + 1, css.indexOf('}', open));
  return Object.fromEntries(body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => { const i = d.indexOf(':'); return [d.slice(0, i).trim(), d.slice(i + 1).trim()]; }));
}

const base = block(tokens, '.cx,');
const poster = block(tokens, "[data-dota2ai-look='poster'] .cx,");

const Probe: React.FC = () => <output data-testid="flag">{String(useFlags().ui_poster)}</output>;
const mount = (url: string) => render(<MemoryRouter initialEntries={[url]}><FlagsProvider><Probe /></FlagsProvider></MemoryRouter>);
const fontLinks = () => document.head.querySelectorAll('link[data-dota2ai-fonts="poster"]');

afterEach(() => {
  cleanup();
  window.sessionStorage.removeItem(PREVIEW_STORE_KEY);
  document.documentElement.removeAttribute(LOOK_ATTRIBUTE);
  fontLinks().forEach((l) => l.remove());
});

describe('the poster look is switched by the flag', () => {
  it('off by default: the document says nothing and no font is asked for', () => {
    const { getByTestId } = mount('/');
    expect(getByTestId('flag').textContent).toBe('false');
    expect(document.documentElement.hasAttribute(LOOK_ATTRIBUTE)).toBe(false);
    expect(fontLinks().length).toBe(0);
  });

  it('?ff=ui_poster: the document says so, the fonts are asked for once, and the tab keeps the choice', () => {
    const first = mount('/r/9100904020?ff=ui_poster&internal=1');
    expect(first.getByTestId('flag').textContent).toBe('true');
    expect(document.documentElement.getAttribute(LOOK_ATTRIBUTE)).toBe('poster');
    expect(fontLinks().length).toBe(1);
    expect((fontLinks()[0] as HTMLLinkElement).href).toBe(POSTER_FONTS_HREF);
    first.unmount();
    // Unmounted: the document is as it was. Mounted again on a URL that says nothing: still on, one font sheet.
    expect(document.documentElement.hasAttribute(LOOK_ATTRIBUTE)).toBe(false);
    const second = mount('/');
    expect(second.getByTestId('flag').textContent).toBe('true');
    expect(document.documentElement.getAttribute(LOOK_ATTRIBUTE)).toBe('poster');
    expect(fontLinks().length).toBe(1);
    second.unmount();
    const third = mount('/?ff=-ui_poster');
    expect(third.getByTestId('flag').textContent).toBe('false');
    expect(document.documentElement.hasAttribute(LOOK_ATTRIBUTE)).toBe(false);
  });

  it('applyLook does nothing without a document', () => {
    expect(() => applyLook(null, true)).not.toThrow();
    expect(() => applyLook(undefined, false)).not.toThrow();
  });
});

describe('the poster look\'s tokens', () => {
  it('gives every surface, text and accent token a value of its own, under the same names', () => {
    for (const name of ['--ink', '--panel', '--panel-2', '--panel-3', '--inset', '--edge', '--line', '--line-2', '--line-strong', '--text', '--text-2', '--text-3', '--sans', '--serif', '--accent', '--accent-bright', '--accent-soft', '--accent-ink', '--radiant', '--radiant-soft', '--dire', '--dire-soft', '--good', '--fix', '--ally', '--radius-lg', '--radius-md', '--radius-sm', '--shadow-card', '--shadow-float']) {
      expect(base[name], `${name} in the base set`).toBeTruthy();
      expect(poster[name], `${name} in the poster set`).toBeTruthy();
      expect(poster[name], name).not.toBe(base[name]);
    }
    // Nothing new is named there: a component that reads a token works in both looks.
    for (const name of Object.keys(poster)) if (name.startsWith('--')) expect(base[name], `${name} has no base value`).toBeTruthy();
    expect(poster['color-scheme']).toBe('light');
    // The same roots as the base set, so the DSH host page is no more touched than before.
    for (const root of ['.cx', '.cx-modal-backdrop', '.dota2ai-dsh-host', '.dota2ai-tool-card']) expect(tokens).toContain(`[data-dota2ai-look='poster'] ${root}`);
  });

  it('its fixed colours read on every hero\'s ground and on a card', () => {
    const grounds = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])].map((h) => posterPalette(h));
    for (const name of ['--radiant', '--dire', '--good', '--fix', '--ally']) {
      expect(poster[name], name).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrast(poster[name], '#ffffff'), `${name} on a card`).toBeGreaterThanOrEqual(4.5);
      for (const g of grounds) {
        expect(contrast(poster[name], g.tint), `${name} on ${g.tint}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(poster[name], g.tint2), `${name} on ${g.tint2}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(poster['--accent-ink']).toBe('#ffffff');
  });

  it('a surface in ink inside the look (the card that says where the game turned) has its own values, readable on every hero\'s ink', () => {
    const ink = block(tokens, "[data-dota2ai-look='poster'] .cx .pz-ink");
    // Nothing new is named there either, and both of the app's roots that hold a review are covered.
    for (const name of Object.keys(ink)) if (name.startsWith('--')) expect(base[name], `${name} has no base value`).toBeTruthy();
    expect(tokens).toContain("[data-dota2ai-look='poster'] .dota2ai-dsh-host .pz-ink");
    expect(ink['color-scheme']).toBe('dark');
    expect(ink['--text']).toBe('#ffffff');
    expect(ink['--text-2']).toBe('var(--hero-tint)');
    const grounds = [...new Set([BRAND_HUE, ...Object.values(hues as Record<string, number>)])].map((h) => posterPalette(h));
    for (const name of ['--radiant', '--dire', '--good', '--fix', '--ally']) {
      expect(ink[name], name).toMatch(/^#[0-9a-f]{6}$/);
      expect(ink[name], name).not.toBe(poster[name]);
      for (const g of grounds) expect(contrast(ink[name], g.ink), `${name} on ${g.ink}`).toBeGreaterThanOrEqual(4.5);
    }
    // White and the hero's tint on the hero's ink: the text of the card.
    for (const g of grounds) {
      expect(contrast('#ffffff', g.ink), `white on ${g.ink}`).toBeGreaterThanOrEqual(7);
      expect(contrast(g.tint, g.ink), `${g.tint} on ${g.ink}`).toBeGreaterThanOrEqual(7);
    }
  });

  it('the page outside the app\'s roots takes the same ground, with the brand\'s as the fallback', () => {
    const page = block(index, "html[data-dota2ai-look='poster'] #root");
    expect(page['background-color']).toBe(`var(--dota2ai-hero-tint, ${posterPalette(BRAND_HUE).tint})`);
    const body = block(index, "html[data-dota2ai-look='poster'] body {");
    expect(body.color).toBe(`var(--dota2ai-hero-ink, ${posterPalette(BRAND_HUE).ink})`);
    // The current look's base rule is untouched.
    expect(block(index, 'body {')['background-color']).toBe('#07090d');
  });

  it('the DSH panel toggles the poster look cleanly when navigated with ?ff=ui_poster and clears it on unmount', async () => {
    const { Dota2AiPanel } = await import('../../packages/dsh/src/client/Dota2AiPanel');
    const nav = { path: '/?ff=ui_poster&lang=en', revision: 1 };
    const view = render(
      <Dota2AiPanel
        t={(k) => (k === 'open' ? 'Open' : k)}
        useNav={(sel) => sel(nav)}
      />,
    );
    expect(view.getByTestId('dota2ai-dsh-panel').classList.contains('dota2ai-dsh-host')).toBe(true);
    expect(document.documentElement.getAttribute(LOOK_ATTRIBUTE)).toBe('poster');
    view.unmount();
    expect(document.documentElement.hasAttribute(LOOK_ATTRIBUTE)).toBe(false);
  });
});
