// @vitest-environment jsdom
/**
 * A page about one hero tells the poster look so (#633): the hero's colours go on the document while the page is
 * up (src/agent/usePosterHero.ts) and every root of the app reads them through the tokens.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { FlagsProvider, LOOK_ATTRIBUTE, PREVIEW_STORE_KEY } from '../v2/FlagsProvider';
import { applyHeroColours, usePosterHero } from '../agent/usePosterHero';
import { BRAND_HUE, posterPalette, posterVars } from '../agent/heroHue';

const NAMES = Object.keys(posterVars(null));
const onDocument = () => Object.fromEntries(NAMES.map((n) => [n, document.documentElement.style.getPropertyValue(n)]));
const none = Object.fromEntries(NAMES.map((n) => [n, '']));

const Page: React.FC<{ hero: string | null }> = ({ hero }) => { usePosterHero(hero); return null; };
const mount = (url: string, hero: string | null) => render(<MemoryRouter initialEntries={[url]}><FlagsProvider><Page hero={hero} /></FlagsProvider></MemoryRouter>);

afterEach(() => {
  cleanup();
  window.sessionStorage.removeItem(PREVIEW_STORE_KEY);
  document.documentElement.removeAttribute(LOOK_ATTRIBUTE);
  for (const n of NAMES) document.documentElement.style.removeProperty(n);
});

describe('a page about a hero', () => {
  it('sets nothing while the look is off via ?ff=-ui_poster', () => {
    mount('/r/9100904020?ff=-ui_poster', 'beastmaster');
    expect(onDocument()).toEqual(none);
  });

  it('puts the hero\'s colours on the document by default, follows a change of hero, and takes them off', () => {
    const view = mount('/r/9100904020', 'beastmaster');
    expect(onDocument()).toEqual(posterVars('beastmaster'));
    view.rerender(<MemoryRouter initialEntries={['/r/9100904020']}><FlagsProvider><Page hero="crystal_maiden" /></FlagsProvider></MemoryRouter>);
    expect(onDocument()).toEqual(posterVars('crystal_maiden'));
    expect(posterVars('crystal_maiden')).not.toEqual(posterVars('beastmaster'));
    view.unmount();
    expect(onDocument()).toEqual(none);
    // Without a provider, DEFAULT_FLAGS.ui_poster is also true.
    const standalone = render(<Page hero="beastmaster" />);
    expect(onDocument()).toEqual(posterVars('beastmaster'));
    standalone.unmount();
    expect(onDocument()).toEqual(none);
  });

  it('about no hero: nothing is set, so the look\'s own default shows', () => {
    mount('/r/9100904020', null);
    expect(document.documentElement.getAttribute(LOOK_ATTRIBUTE)).toBe('poster');
    expect(onDocument()).toEqual(none);
  });

  it('a page that leaves takes off only what is still its own', () => {
    const leaveFirst = applyHeroColours(document, 'beastmaster');
    const leaveSecond = applyHeroColours(document, 'crystal_maiden');
    leaveFirst();
    expect(onDocument()).toEqual(posterVars('crystal_maiden'));
    leaveSecond();
    expect(onDocument()).toEqual(none);
    expect(() => applyHeroColours(null, 'beastmaster')()).not.toThrow();
    expect(() => applyHeroColours(document, null)()).not.toThrow();
    expect(onDocument()).toEqual(none);
  });
});

describe('the tokens read what the page set', () => {
  // Read from the repo root: under jsdom a module's own URL is not a file's.
  const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const index = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const brand = posterPalette(BRAND_HUE);

  it('each hero token is the page\'s value, or the brand\'s when the page set none', () => {
    const pairs: Array<[string, string, string]> = [
      ['--hero', '--dota2ai-hero', brand.hero],
      ['--hero-deep', '--dota2ai-hero-deep', brand.heroDeep],
      ['--hero-ink', '--dota2ai-hero-ink', brand.ink],
      ['--hero-ink-2', '--dota2ai-hero-ink-2', brand.ink2],
      ['--hero-tint', '--dota2ai-hero-tint', brand.tint],
      ['--hero-tint-2', '--dota2ai-hero-tint-2', brand.tint2],
    ];
    expect(pairs.map((p) => p[1])).toEqual(NAMES);
    for (const [token, set, fallback] of pairs) {
      expect(tokens, token).toContain(`${token}: var(${set}, ${fallback});`);
    }
    // The names a page sets are the app's own: on a host's document (DSH) they collide with nothing.
    for (const n of NAMES) expect(n.startsWith('--dota2ai-')).toBe(true);
  });

  it('the page outside the app\'s roots takes the same ground and ink', () => {
    expect(index).toContain(`background-color: var(--dota2ai-hero-tint, ${brand.tint});`);
    expect(index).toContain(`color: var(--dota2ai-hero-ink, ${brand.ink});`);
  });
});
