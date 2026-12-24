// @vitest-environment jsdom
/**
 * A page about one hero sets the hero's colours on the document while the page is up
 * (src/agent/usePosterHero.ts), reacts live when the Daylight/Dark theme toggles, and
 * every root of the app reads them through the tokens.
 */
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { applyHeroColours, usePosterHero } from '../agent/usePosterHero';
import {
  BRAND_HUE,
  DAYLIGHT_BG,
  DAYLIGHT_PANEL_2,
  OBSIDIAN_BG,
  OBSIDIAN_PANEL_2,
  posterPalette,
  posterVars,
} from '../agent/heroHue';
import { resetThemeForTests, setTheme } from '../coach/themeStore';

const NAMES = Object.keys(posterVars(null));
const onDocument = () => Object.fromEntries(NAMES.map((n) => [n, document.documentElement.style.getPropertyValue(n)]));
const none = Object.fromEntries(NAMES.map((n) => [n, '']));

const Page: React.FC<{ hero: string | null }> = ({ hero }) => { usePosterHero(hero); return null; };

afterEach(() => {
  cleanup();
  window.localStorage.removeItem('dota2ai.theme');
  resetThemeForTests();
  for (const n of NAMES) document.documentElement.style.removeProperty(n);
});

describe('a page about a hero', () => {
  it('puts the hero\'s colours on the document, follows hero & theme changes, and takes them off', () => {
    const view = render(<Page hero="beastmaster" />);
    expect(onDocument()).toEqual(posterVars('beastmaster', 'light'));
    view.rerender(<Page hero="crystal_maiden" />);
    expect(onDocument()).toEqual(posterVars('crystal_maiden', 'light'));
    expect(posterVars('crystal_maiden', 'light')).not.toEqual(posterVars('beastmaster', 'light'));

    act(() => { setTheme('dark'); });
    expect(onDocument()).toEqual(posterVars('crystal_maiden', 'dark'));

    view.unmount();
    expect(onDocument()).toEqual(none);
  });

  it('about no hero: nothing is set, so the brand default shows', () => {
    render(<Page hero={null} />);
    expect(onDocument()).toEqual(none);
  });

  it('a page that leaves takes off only what is still its own', () => {
    const leaveFirst = applyHeroColours(document, 'beastmaster', 'light');
    const leaveSecond = applyHeroColours(document, 'crystal_maiden', 'light');
    leaveFirst();
    expect(onDocument()).toEqual(posterVars('crystal_maiden', 'light'));
    leaveSecond();
    expect(onDocument()).toEqual(none);
    expect(() => applyHeroColours(null, 'beastmaster')()).not.toThrow();
    expect(() => applyHeroColours(document, null)()).not.toThrow();
    expect(onDocument()).toEqual(none);
  });
});

describe('the tokens read what the page set', () => {
  const tokens = readFileSync(resolve(process.cwd(), 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const index = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const brandLight = posterPalette(BRAND_HUE, 'light');
  const brandDark = posterPalette(BRAND_HUE, 'dark');

  it('each hero token has exact Daylight default fallbacks and Obsidian Dark overrides', () => {
    const lightPairs: Array<[string, string, string]> = [
      ['--hero', '--dota2ai-hero', brandLight.hero],
      ['--hero-deep', '--dota2ai-hero-deep', brandLight.heroDeep],
      ['--hero-accent', '--dota2ai-hero-accent', brandLight.heroAccent],
      ['--hero-ink', '--dota2ai-hero-ink', brandLight.ink],
      ['--hero-ink-2', '--dota2ai-hero-ink-2', brandLight.ink2],
      ['--hero-tint', '--dota2ai-hero-tint', DAYLIGHT_BG],
      ['--hero-tint-2', '--dota2ai-hero-tint-2', DAYLIGHT_PANEL_2],
    ];
    expect(lightPairs.map((p) => p[1])).toEqual(NAMES);
    for (const [token, set, fallback] of lightPairs) {
      expect(tokens, `light ${token}`).toContain(`${token}: var(${set}, ${fallback});`);
    }

    const darkPairs: Array<[string, string, string]> = [
      ['--hero', '--dota2ai-hero', brandDark.hero],
      ['--hero-deep', '--dota2ai-hero-deep', brandDark.heroDeep],
      ['--hero-accent', '--dota2ai-hero-accent', brandDark.heroAccent],
      ['--hero-ink', '--dota2ai-hero-ink', brandDark.ink],
      ['--hero-ink-2', '--dota2ai-hero-ink-2', brandDark.ink2],
      ['--hero-tint', '--dota2ai-hero-tint', OBSIDIAN_BG],
      ['--hero-tint-2', '--dota2ai-hero-tint-2', OBSIDIAN_PANEL_2],
    ];
    for (const [token, set, fallback] of darkPairs) {
      expect(tokens, `dark ${token}`).toContain(`${token}: var(${set}, ${fallback});`);
    }
    // The names a page sets are the app's own: on a host's document (DSH) they collide with nothing.
    for (const n of NAMES) expect(n.startsWith('--dota2ai-')).toBe(true);
  });

  it('the page outside the app\'s roots boots Daylight Paper and switches to Obsidian when data-theme=dark', () => {
    expect(index).toContain(`background-color: var(--dota2ai-hero-tint, ${DAYLIGHT_BG});`);
    expect(index).toContain(`color: var(--dota2ai-hero-ink, ${brandLight.ink});`);
    expect(index).toContain(`background-color: var(--dota2ai-hero-tint, ${OBSIDIAN_BG});`);
    expect(index).toContain(`color: var(--dota2ai-hero-ink, ${brandDark.ink});`);
  });
});
