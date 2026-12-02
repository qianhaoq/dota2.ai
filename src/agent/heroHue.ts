/**
 * A colour for every hero (#633, the poster look): the hue is read once from the hero's portrait
 * (scripts/hero-hues.mjs → heroHues.json), and the page's colours are worked out from that hue here, so that
 * every hero gets the same contrast whatever its hue. Pure: no DOM, no network.
 *
 * The colours are made in OKLCH (lightness and chroma that look the same across hues) and handed out as sRGB
 * hex, so nothing depends on a browser's own `oklch()`.
 */
import hues from './heroHues.json';

/** The hue of a page with no hero on it: the red of the dota2.ai mark. */
export const BRAND_HUE = 32;

export type PosterPalette = {
  /** The poster's ground. White text on it reads at 4.5:1 or better. */
  hero: string;
  /** A darker step of it: pressed states, the poster's shade. */
  heroDeep: string;
  /** Text on the tints and on white. */
  ink: string;
  /** Secondary text on the tints and on white (4.5:1 or better). */
  ink2: string;
  /** The page's ground. */
  tint: string;
  /** A lighter tint: insets on white cards. */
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

/**
 * The hue a hero is shown in. A poster's ground has to be dark enough for white text, and dark yellow is brown,
 * dark yellow-green olive: so a yellow hero is shown golden and a yellow-green one green.
 */
export function shownHue(hueDeg: number): number {
  const h = ((hueDeg % 360) + 360) % 360;
  if (h > 58 && h < 96) return 58 - (h - 58) * 0.15;
  if (h >= 96 && h < 128) return 128 - (128 - h) * 0.25;
  return h;
}

/**
 * The colours of a page for a hue. The poster's ground is as light as it can be with white text still at 4.5:1
 * on it (a hue's lightness that gives that differs: yellow has to go darker than blue), and as vivid as sRGB has.
 */
export function posterPalette(hueDeg: number): PosterPalette {
  const hue = shownHue(hueDeg);
  let l = 0.62;
  let hero = oklchHex(l, 0.19, hue);
  while (contrast(WHITE, hero) < 4.5 && l > 0.3) {
    l -= 0.005;
    hero = oklchHex(l, 0.19, hue);
  }
  return {
    hero,
    heroDeep: oklchHex(l - 0.1, 0.16, hue),
    ink: oklchHex(0.22, 0.05, hue),
    ink2: oklchHex(0.43, 0.05, hue),
    tint: oklchHex(0.905, 0.05, hue),
    tint2: oklchHex(0.955, 0.026, hue),
  };
}

/**
 * The palette as the custom properties a page about one hero sets on the document (src/agent/usePosterHero.ts).
 * The look's tokens read them (src/styles/tokens.css: `--hero: var(--dota2ai-hero, <the brand's>)`). The names
 * are the app's own, so on a host's document (the DSH plugin) they collide with nothing.
 */
export function posterVars(hero: string | null | undefined): Record<string, string> {
  const p = posterPalette(heroHue(hero));
  return {
    '--dota2ai-hero': p.hero,
    '--dota2ai-hero-deep': p.heroDeep,
    '--dota2ai-hero-ink': p.ink,
    '--dota2ai-hero-ink-2': p.ink2,
    '--dota2ai-hero-tint': p.tint,
    '--dota2ai-hero-tint-2': p.tint2,
  };
}
