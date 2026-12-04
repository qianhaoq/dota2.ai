/**
 * A colour for every hero (#633, Obsidian Forge 127-Hero Aura): the hue is read once from the hero's portrait
 * (scripts/hero-hues.mjs → heroHues.json), and a complete WCAG-AA guaranteed dark-mode aura palette is worked out
 * from that hue here, so every hero reads crisply on obsidian surfaces whatever its hue. Pure: no DOM, no network.
 *
 * The colours are made in OKLCH (lightness and chroma that look the same across hues) and handed out as sRGB
 * hex, so nothing depends on a browser's own `oklch()`.
 */
import hues from './heroHues.json';

/** The hue of a page with no hero on it: Dota 2 ember crimson. */
export const BRAND_HUE = 24;

export type PosterPalette = {
  /** Solid hero fill for buttons & badges. White text (`--accent-ink`) on it reads at 4.8:1 or better. */
  hero: string;
  /** Rich atmospheric hero backdrop behind 3D hero cutouts and dark editorial stages (L≈0.25). */
  heroDeep: string;
  /** Luminous hero accent text & top rim-light calibrated >= 5.2:1 on both #131823 and #1a2130. */
  heroAccent: string;
  /** Primary bright ink on obsidian dark surfaces. */
  ink: string;
  /** Secondary crisp ink on obsidian dark surfaces. */
  ink2: string;
  /** Deep obsidian page ground subtly tinted with the hero's hue. */
  tint: string;
  /** Elevated hero-tinted obsidian slate surface. */
  tint2: string;
};

const HUES: Record<string, number> = hues;

/** The hue of a hero by its key (`beastmaster`, `phantom_assassin`), or the brand's when it has none. */
export function heroHue(hero: string | null | undefined): number {
  const h = hero ? HUES[hero] : undefined;
  return typeof h === 'number' && Number.isFinite(h) ? h : BRAND_HUE;
}

const toSrgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** OKLCH → linear sRGB (Björn Ottosson's OKLab matrices). Channels can fall outside 0…1: out of gamut. */
function oklchToLinear(l: number, c: number, hueDeg: number): [number, number, number] {
  const h = (hueDeg * Math.PI) / 180;
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const l3 = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m3 = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s3 = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ];
}

const inGamut = (rgb: number[]) => rgb.every((v) => v >= -0.0005 && v <= 1.0005);

/** The sRGB hex of an OKLCH colour; chroma is lowered until the colour exists in sRGB (lightness and hue kept). */
export function oklchHex(l: number, c: number, hueDeg: number): string {
  let chroma = c;
  let rgb = oklchToLinear(l, chroma, hueDeg);
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = c;
    for (let i = 0; i < 24; i += 1) {
      chroma = (lo + hi) / 2;
      if (inGamut(oklchToLinear(l, chroma, hueDeg))) lo = chroma;
      else hi = chroma;
    }
    chroma = lo;
    rgb = oklchToLinear(l, chroma, hueDeg);
  }
  return `#${rgb.map((v) => Math.round(Math.min(1, Math.max(0, toSrgb(Math.min(1, Math.max(0, v))))) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** WCAG relative luminance of a `#rrggbb` colour. */
export function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLinear(v / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two `#rrggbb` colours (1…21). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const WHITE = '#ffffff';
export const OBSIDIAN_BG = '#0b0e14';
export const OBSIDIAN_PANEL = '#131823';
export const OBSIDIAN_PANEL_2 = '#1a2130';
const INK = '#eef2f8';
const INK_2 = '#b2bfd4';

/**
 * The hue a hero is shown in. Dark yellow drifts muddy-brown and dark yellow-green olive:
 * nudge yellow heroes toward burnished gold and yellow-green ones toward clean emerald.
 */
export function shownHue(hueDeg: number): number {
  const h = ((hueDeg % 360) + 360) % 360;
  if (h > 58 && h < 96) return 58 - (h - 58) * 0.15;
  if (h >= 96 && h < 128) return 128 - (128 - h) * 0.25;
  return h;
}

/**
 * The Obsidian Forge dark-mode aura palette for a hue:
 * - `hero`: solid saturated hero fill calibrated so `#ffffff` text hits >= 4.8:1
 * - `heroDeep`: rich atmospheric hero aura surface behind 3D cutouts (L=0.25)
 * - `heroAccent`: luminous hero highlight calibrated >= 5.2:1 on `#131823`, `#1a2130`, `tint2`, and `heroDeep`
 * - `tint` / `tint2`: subtle hero-infused obsidian ground and elevated slate surfaces
 * - `ink` / `ink2`: crisp light inks (`#eef2f8` / `#b2bfd4`)
 */
export function posterPalette(hueDeg: number): PosterPalette {
  const hue = shownHue(hueDeg);
  let l = 0.6;
  let hero = oklchHex(l, 0.19, hue);
  while (contrast(WHITE, hero) < 4.8 && l > 0.28) {
    l -= 0.004;
    hero = oklchHex(l, 0.19, hue);
  }
  const heroDeep = oklchHex(0.25, 0.072, hue);
  const tint = oklchHex(0.145, 0.016, hue);
  const tint2 = oklchHex(0.2, 0.022, hue);

  let al = 0.75;
  let heroAccent = oklchHex(al, 0.14, hue);
  while (
    (contrast(heroAccent, OBSIDIAN_PANEL) < 5.8
      || contrast(heroAccent, OBSIDIAN_PANEL_2) < 5.2
      || contrast(heroAccent, tint2) < 5.4
      || contrast(heroAccent, heroDeep) < 5.2)
    && al < 0.94
  ) {
    al += 0.005;
    heroAccent = oklchHex(al, 0.14, hue);
  }

  return {
    hero,
    heroDeep,
    heroAccent,
    ink: INK,
    ink2: INK_2,
    tint,
    tint2,
  };
}

/**
 * The palette as the custom properties a page about one hero sets on the document (src/agent/usePosterHero.ts).
 * The look's tokens read them (src/styles/tokens.css: `--hero: var(--dota2ai-hero, <the brand's>)`). When no
 * hero is active, the canvas stays pure Obsidian Forge (`#0b0e14` / `#1a2130`) with the ember-crimson brand
 * accent. The names are the app's own, so on a host's document (the DSH plugin) they collide with nothing.
 */
export function posterVars(hero: string | null | undefined): Record<string, string> {
  const known = Boolean(hero && typeof HUES[hero] === 'number' && Number.isFinite(HUES[hero]));
  const p = posterPalette(heroHue(hero));
  return {
    '--dota2ai-hero': p.hero,
    '--dota2ai-hero-deep': p.heroDeep,
    '--dota2ai-hero-accent': p.heroAccent,
    '--dota2ai-hero-ink': p.ink,
    '--dota2ai-hero-ink-2': p.ink2,
    '--dota2ai-hero-tint': known ? p.tint : OBSIDIAN_BG,
    '--dota2ai-hero-tint-2': known ? p.tint2 : OBSIDIAN_PANEL_2,
  };
}
