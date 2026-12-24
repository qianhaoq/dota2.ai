/**
 * A colour for every hero (#633, 127-Hero OKLCH Aura): src/agent/heroHues.json holds a hue per hero,
 * read from its portrait by scripts/hero-hues.mjs; src/agent/heroHue.ts computes WCAG-AA palettes
 * for BOTH Daylight Paper (default) and optional Obsidian Forge Dark mode.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  BRAND_HUE,
  DAYLIGHT_BG,
  DAYLIGHT_PANEL,
  DAYLIGHT_PANEL_2,
  OBSIDIAN_BG,
  OBSIDIAN_PANEL,
  OBSIDIAN_PANEL_2,
  contrast,
  heroHue,
  luminance,
  oklchHex,
  posterPalette,
  posterVars,
  shownHue,
} from '../agent/heroHue';
import hues from '../agent/heroHues.json';
import { dominantHue, heroList, parseArgs } from '../../scripts/hero-hues.mjs';

const heroes: Record<string, { name: string }> = JSON.parse(readFileSync(new URL('../../lib/data/constants/heroes.json', import.meta.url), 'utf8'));
const keys = Object.values(heroes).map((h) => h.name.replace(/^npc_dota_hero_/, '')).sort();
const table: Record<string, number> = hues;

/** A picture of one flat colour, with some grey around it, as RGBA bytes. */
function picture(rgb: [number, number, number], share = 0.5, n = 400): Uint8ClampedArray {
  const px = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i += 1) {
    const [r, g, b] = i < n * share ? rgb : [128, 128, 128];
    px.set([r, g, b, 255], i * 4);
  }
  return px;
}

describe('every hero has a hue', () => {
  it('a whole number of degrees for each of the 127 heroes it was read for, and none for a hero the snapshot does not have', () => {
    expect(Object.keys(table).length).toBeGreaterThanOrEqual(127);
    for (const k of Object.keys(table)) {
      expect(keys, `${k} is not a hero of the snapshot`).toContain(k);
      expect(Number.isInteger(table[k]), k).toBe(true);
      expect(table[k], k).toBeGreaterThanOrEqual(0);
      expect(table[k], k).toBeLessThan(360);
    }
  });

  it('the script lists the same heroes, by the key the app uses', async () => {
    const list = await heroList();
    expect(list.map((h: { key: string }) => h.key)).toEqual(keys);
    expect(list.find((h: { key: string }) => h.key === 'beastmaster')).toEqual({ key: 'beastmaster', img: '/apps/dota2/images/dota_react/heroes/beastmaster.png' });
  });

  it('a hero with no hue, or no hero at all, gets the brand\'s', () => {
    expect(heroHue('beastmaster')).toBe(table.beastmaster);
    for (const none of [null, undefined, '', 'not_a_hero', 'constructor', 'toString']) expect(heroHue(none as any), String(none)).toBe(BRAND_HUE);
  });
});

describe('the Daylight Paper (default) & Obsidian Forge (dark) 127-hero OKLCH palettes', () => {
  const HEX = /^#[0-9a-f]{6}$/;

  it('guarantee WCAG AA readability for all 127 heroes on Daylight Paper default surfaces', () => {
    for (const k of Object.keys(table)) {
      const p = posterPalette(table[k], 'light');
      expect(posterPalette(table[k])).toEqual(p);
      for (const c of Object.values(p)) expect(c, k).toMatch(HEX);
      // Button/badge solid hero fill + deep aura backdrop hold crisp white ink.
      expect(contrast('#ffffff', p.hero), `${k}: white on hero fill`).toBeGreaterThanOrEqual(4.8);
      expect(contrast('#ffffff', p.heroDeep), `${k}: white on heroDeep aura`).toBeGreaterThanOrEqual(10);
      // Jewel-toned daylight heroAccent text holds >= 5.2:1 on panel, panel-2, bg, and tint2.
      expect(contrast(p.heroAccent, DAYLIGHT_PANEL), `${k}: heroAccent on panel`).toBeGreaterThanOrEqual(5.8);
      expect(contrast(p.heroAccent, DAYLIGHT_PANEL_2), `${k}: heroAccent on panel-2`).toBeGreaterThanOrEqual(5.2);
      expect(contrast(p.heroAccent, DAYLIGHT_BG), `${k}: heroAccent on bg`).toBeGreaterThanOrEqual(5.4);
      expect(contrast(p.heroAccent, p.tint2), `${k}: heroAccent on tint2`).toBeGreaterThanOrEqual(5.2);
      // Primary & secondary charcoal inks read sharply on daylight hero-tinted surfaces.
      expect(contrast(p.ink, p.tint), `${k}: primary ink on page tint`).toBeGreaterThanOrEqual(14);
      expect(contrast(p.ink, DAYLIGHT_PANEL), `${k}: primary ink on panel`).toBeGreaterThanOrEqual(17);
      expect(contrast(p.ink2, p.tint), `${k}: secondary ink on page tint`).toBeGreaterThanOrEqual(7);
      expect(contrast(p.ink2, p.tint2), `${k}: secondary ink on inset tint`).toBeGreaterThanOrEqual(7);
      // Surface luminance ordering: tint is bright daylight alabaster, tint2 steps subtly deeper, heroDeep stays dark.
      expect(luminance(p.tint), k).toBeGreaterThan(0.85);
      expect(luminance(p.tint2), k).toBeLessThan(luminance(p.tint));
      expect(luminance(p.heroDeep), k).toBeLessThan(luminance(p.hero));
    }
  });

  it('guarantee WCAG AA readability for all 127 heroes on optional Obsidian Forge dark surfaces', () => {
    for (const k of Object.keys(table)) {
      const p = posterPalette(table[k], 'dark');
      for (const c of Object.values(p)) expect(c, k).toMatch(HEX);
      expect(contrast('#ffffff', p.hero), `${k}: white on hero fill`).toBeGreaterThanOrEqual(4.8);
      expect(contrast('#ffffff', p.heroDeep), `${k}: white on heroDeep aura`).toBeGreaterThanOrEqual(10);
      expect(contrast(p.heroAccent, OBSIDIAN_PANEL), `${k}: heroAccent on panel`).toBeGreaterThanOrEqual(5.8);
      expect(contrast(p.heroAccent, OBSIDIAN_PANEL_2), `${k}: heroAccent on panel-2`).toBeGreaterThanOrEqual(5.2);
      expect(contrast(p.heroAccent, p.tint2), `${k}: heroAccent on tint2`).toBeGreaterThanOrEqual(5.4);
      expect(contrast(p.heroAccent, p.heroDeep), `${k}: heroAccent on heroDeep`).toBeGreaterThanOrEqual(5.2);
      expect(contrast(p.ink, p.tint), `${k}: primary ink on page tint`).toBeGreaterThanOrEqual(12);
      expect(contrast(p.ink, OBSIDIAN_PANEL), `${k}: primary ink on panel`).toBeGreaterThanOrEqual(14);
      expect(contrast(p.ink2, p.tint), `${k}: secondary ink on page tint`).toBeGreaterThanOrEqual(7);
      expect(contrast(p.ink2, p.tint2), `${k}: secondary ink on inset tint`).toBeGreaterThanOrEqual(7);
      expect(luminance(p.tint), k).toBeLessThan(0.05);
      expect(luminance(p.tint2), k).toBeGreaterThan(luminance(p.tint));
      expect(luminance(p.heroDeep), k).toBeLessThan(luminance(p.hero));
    }
  });

  it('holds for any hue across the full 360° wheel in both Daylight and Dark themes', () => {
    for (let h = -30; h <= 400; h += 1) {
      const light = posterPalette(h, 'light');
      expect(contrast('#ffffff', light.hero), `light hue ${h}: white on hero`).toBeGreaterThanOrEqual(4.8);
      expect(contrast(light.heroAccent, DAYLIGHT_PANEL_2), `light hue ${h}: heroAccent on panel-2`).toBeGreaterThanOrEqual(5.2);
      expect(contrast(light.ink2, light.tint2), `light hue ${h}: ink2 on tint2`).toBeGreaterThanOrEqual(7);

      const dark = posterPalette(h, 'dark');
      expect(contrast('#ffffff', dark.hero), `dark hue ${h}: white on hero`).toBeGreaterThanOrEqual(4.8);
      expect(contrast(dark.heroAccent, OBSIDIAN_PANEL_2), `dark hue ${h}: heroAccent on panel-2`).toBeGreaterThanOrEqual(5.2);
      expect(contrast(dark.ink2, dark.tint2), `dark hue ${h}: ink2 on tint2`).toBeGreaterThanOrEqual(7);
    }
    expect(posterPalette(-30, 'light')).toEqual(posterPalette(330, 'light'));
    expect(posterPalette(400, 'light')).toEqual(posterPalette(40, 'light'));
    expect(posterPalette(-30, 'dark')).toEqual(posterPalette(330, 'dark'));
    expect(posterPalette(400, 'dark')).toEqual(posterPalette(40, 'dark'));
  });

  it('a yellow hero is shown golden and a yellow-green one green: dark yellow would be brown', () => {
    expect([shownHue(40), shownHue(58), shownHue(130), shownHue(250)]).toEqual([40, 58, 130, 250]);
    for (let h = 59; h < 96; h += 1) { expect(shownHue(h), String(h)).toBeGreaterThan(52); expect(shownHue(h), String(h)).toBeLessThan(58); }
    for (let h = 96; h < 128; h += 1) { expect(shownHue(h), String(h)).toBeGreaterThanOrEqual(120); expect(shownHue(h), String(h)).toBeLessThan(128); }
  });

  it('a colour sRGB does not have keeps its lightness and hue and gives up chroma', () => {
    expect(oklchHex(1, 0, 0)).toBe('#ffffff');
    expect(oklchHex(0, 0, 0)).toBe('#000000');
    const blue = oklchHex(0.6, 0.4, 264);
    expect(blue).toMatch(HEX);
    const n = Number.parseInt(blue.slice(1), 16);
    expect(n & 255).toBeGreaterThan((n >> 16) & 255);
    expect(Math.abs(luminance(blue) - luminance(oklchHex(0.6, 0.1, 264)))).toBeLessThan(0.05);
  });

  it('emits custom properties for known heroes and Daylight (default) or Obsidian (dark) canvas defaults when no hero is active', () => {
    const pLight = posterPalette(table.beastmaster, 'light');
    expect(posterVars('beastmaster')).toEqual({
      '--dota2ai-hero': pLight.hero,
      '--dota2ai-hero-deep': pLight.heroDeep,
      '--dota2ai-hero-accent': pLight.heroAccent,
      '--dota2ai-hero-ink': pLight.ink,
      '--dota2ai-hero-ink-2': pLight.ink2,
      '--dota2ai-hero-tint': pLight.tint,
      '--dota2ai-hero-tint-2': pLight.tint2,
    });
    expect(posterVars(null)).toEqual(posterVars('not_a_hero'));
    expect(posterVars(null)['--dota2ai-hero']).toBe(posterPalette(BRAND_HUE, 'light').hero);
    expect(posterVars(null)['--dota2ai-hero-tint']).toBe(DAYLIGHT_BG);
    expect(posterVars(null)['--dota2ai-hero-tint-2']).toBe(DAYLIGHT_PANEL_2);

    const pDark = posterPalette(table.beastmaster, 'dark');
    expect(posterVars('beastmaster', 'dark')['--dota2ai-hero-tint']).toBe(pDark.tint);
    expect(posterVars(null, 'dark')['--dota2ai-hero-tint']).toBe(OBSIDIAN_BG);
    expect(posterVars(null, 'dark')['--dota2ai-hero-tint-2']).toBe(OBSIDIAN_PANEL_2);
  });
});

describe('reading a hue from a picture', () => {
  it('the hue most vivid pixels share; grey, near-black and near-white are left out', () => {
    const red = dominantHue(picture([220, 40, 30]));
    const blue = dominantHue(picture([30, 80, 220]));
    const green = dominantHue(picture([40, 170, 60]));
    expect(red).toBeGreaterThan(15); expect(red).toBeLessThan(45);
    expect(blue).toBeGreaterThan(240); expect(blue).toBeLessThan(280);
    expect(green).toBeGreaterThan(130); expect(green).toBeLessThan(160);
    expect(dominantHue(picture([220, 40, 30], 0.05))).toBe(red);
    expect(dominantHue(picture([220, 40, 30], 0))).toBeNull();
    expect(dominantHue(picture([250, 250, 252], 1))).toBeNull();
    expect(dominantHue(picture([8, 6, 6], 1))).toBeNull();
    expect(dominantHue(new Uint8ClampedArray(0))).toBeNull();
  });

  it('a faint colour is read only when asked for', () => {
    const steel = picture([118, 128, 142], 1);
    expect(dominantHue(steel)).toBeNull();
    const faint = dominantHue(steel, 0.02);
    expect(faint).toBeGreaterThan(220); expect(faint).toBeLessThan(280);
  });

  it('transparent pixels are not the picture', () => {
    const px = picture([220, 40, 30], 1);
    for (let i = 3; i < px.length; i += 4) px[i] = 0;
    expect(dominantHue(px)).toBeNull();
  });

  it('takes --out and --check and nothing else', () => {
    expect(parseArgs([])).toEqual({ out: 'src/agent/heroHues.json', check: false });
    expect(parseArgs(['--check', '--out', 'x.json'])).toEqual({ out: 'x.json', check: true });
    expect(parseArgs(['--out'])).toBeNull();
    expect(parseArgs(['--nope'])).toBeNull();
  });
});
