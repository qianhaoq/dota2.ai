/**
 * A colour for every hero (#633, the poster look): src/agent/heroHues.json holds a hue per hero, read from its
 * portrait by scripts/hero-hues.mjs; src/agent/heroHue.ts works the page's colours out of the hue.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { BRAND_HUE, contrast, heroHue, luminance, oklchHex, posterPalette, posterVars, shownHue } from '../agent/heroHue';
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
    // A hero released later has no hue until scripts/hero-hues.mjs is run again (`--check` names it) and is shown
    // in the brand's colour meanwhile: the scheduled data refresh is not held up by a colour.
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

describe('the colours worked out of a hue', () => {
  const HEX = /^#[0-9a-f]{6}$/;

  it('read well for every hero: white on the poster, ink on the tints and on white', () => {
    for (const k of Object.keys(table)) {
      const p = posterPalette(table[k]);
      for (const c of Object.values(p)) expect(c, k).toMatch(HEX);
      expect(contrast('#ffffff', p.hero), `${k}: white on the poster`).toBeGreaterThanOrEqual(4.5);
      expect(contrast('#ffffff', p.heroDeep), `${k}: white on the deeper step`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.ink, p.tint), `${k}: text on the page`).toBeGreaterThanOrEqual(7);
      expect(contrast(p.ink, '#ffffff'), `${k}: text on a card`).toBeGreaterThanOrEqual(7);
      expect(contrast(p.ink2, p.tint), `${k}: secondary text on the page`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.ink2, p.tint2), `${k}: secondary text on an inset`).toBeGreaterThanOrEqual(4.5);
      // The poster stands out from the page it sits on, and its tint is a tint: light, not white.
      expect(contrast(p.hero, p.tint), `${k}: poster on the page`).toBeGreaterThanOrEqual(3);
      expect(luminance(p.tint), k).toBeGreaterThan(0.6);
      expect(luminance(p.tint2), k).toBeGreaterThan(luminance(p.tint));
      expect(luminance(p.heroDeep), k).toBeLessThan(luminance(p.hero));
    }
  });

  it('holds for any hue, not only the ones heroes have today', () => {
    for (let h = -30; h <= 400; h += 1) {
      const p = posterPalette(h);
      expect(contrast('#ffffff', p.hero), `hue ${h}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.ink2, p.tint), `hue ${h}`).toBeGreaterThanOrEqual(4.5);
    }
    expect(posterPalette(-30)).toEqual(posterPalette(330));
    expect(posterPalette(400)).toEqual(posterPalette(40));
  });

  it('a yellow hero is shown golden and a yellow-green one green: dark yellow would be brown', () => {
    expect([shownHue(40), shownHue(58), shownHue(130), shownHue(250)]).toEqual([40, 58, 130, 250]);
    for (let h = 59; h < 96; h += 1) { expect(shownHue(h), String(h)).toBeGreaterThan(52); expect(shownHue(h), String(h)).toBeLessThan(58); }
    for (let h = 96; h < 128; h += 1) { expect(shownHue(h), String(h)).toBeGreaterThanOrEqual(120); expect(shownHue(h), String(h)).toBeLessThan(128); }
  });

  it('a colour sRGB does not have keeps its lightness and hue and gives up chroma', () => {
    expect(oklchHex(1, 0, 0)).toBe('#ffffff');
    expect(oklchHex(0, 0, 0)).toBe('#000000');
    // No such blue at this chroma: still a blue, and still about as light.
    const blue = oklchHex(0.6, 0.4, 264);
    expect(blue).toMatch(HEX);
    const n = Number.parseInt(blue.slice(1), 16);
    expect(n & 255).toBeGreaterThan((n >> 16) & 255);
    expect(Math.abs(luminance(blue) - luminance(oklchHex(0.6, 0.1, 264)))).toBeLessThan(0.05);
  });

  it('as the custom properties a page sets on the document', () => {
    const p = posterPalette(table.beastmaster);
    expect(posterVars('beastmaster')).toEqual({ '--dota2ai-hero': p.hero, '--dota2ai-hero-deep': p.heroDeep, '--dota2ai-hero-ink': p.ink, '--dota2ai-hero-ink-2': p.ink2, '--dota2ai-hero-tint': p.tint, '--dota2ai-hero-tint-2': p.tint2 });
    expect(posterVars(null)).toEqual(posterVars('not_a_hero'));
    expect(posterVars(null)['--dota2ai-hero']).toBe(posterPalette(BRAND_HUE).hero);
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
    // A little red in a grey picture is still the picture's colour; none at all is no colour.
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
