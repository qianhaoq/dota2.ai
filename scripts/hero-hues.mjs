#!/usr/bin/env node
/**
 * Read a hue for every hero from its portrait (#633, the poster look) → src/agent/heroHues.json.
 *
 *   node scripts/hero-hues.mjs [--out src/agent/heroHues.json] [--check]
 *
 * The page's colours are worked out from the hue alone (src/agent/heroHue.ts), so only the hue is kept: a whole
 * number of degrees on the OKLCH wheel. For each hero in lib/data/constants/heroes.json the portrait Valve
 * serves is decoded in a headless browser (Playwright's Chromium, already a dev dependency — no image library),
 * and the hue the vivid pixels agree on most is taken: grey, near-black and near-white pixels say nothing about
 * a hero's colour and are left out (a portrait with hardly any vivid pixel is read again for its faint colour).
 *
 * --check: read nothing from the network; exit 1 when a hero in heroes.json has no hue in the file (a new hero).
 * A hero whose portrait cannot be read keeps the hue it had; one that never had any is reported and left out
 * (the page then uses the brand's hue for it).
 */
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CDN = 'https://cdn.cloudflare.steamstatic.com';
const USAGE = 'Usage: node scripts/hero-hues.mjs [--out <file.json>] [--check]';

export function parseArgs(argv) {
  const o = { out: 'src/agent/heroHues.json', check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') o.check = true;
    else if (a === '--out') { const v = argv[i += 1]; if (!v || v.startsWith('--')) return null; o.out = v; } else return null;
  }
  return o;
}

/** The heroes of the data snapshot: `{ key, img }`, key as the rest of the app names a hero. */
export async function heroList() {
  const heroes = JSON.parse(await readFile(resolve(ROOT, 'lib/data/constants/heroes.json'), 'utf8'));
  return Object.values(heroes)
    .map((h) => ({ key: String(h.name ?? '').replace(/^npc_dota_hero_/, ''), img: String(h.img ?? '').replace(/\?$/, '') }))
    .filter((h) => h.key && h.img)
    .sort((a, b) => a.key.localeCompare(b.key));
}

/**
 * The hue most of a picture's vivid pixels share, in OKLCH degrees, or null when it has too few of them.
 * `pixels`: RGBA bytes. `minChroma`: how vivid a pixel has to be to count.
 * Runs in the page (it is serialised into it), so it uses nothing from this module.
 */
export function dominantHue(pixels, minChroma = 0.06) {
  const lin = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  const BINS = 72;
  const weight = new Array(BINS).fill(0);
  const sumA = new Array(BINS).fill(0);
  const sumB = new Array(BINS).fill(0);
  let vivid = 0;
  let seen = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 200) continue;
    seen += 1;
    const r = lin(pixels[i]); const g = lin(pixels[i + 1]); const b = lin(pixels[i + 2]);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    const C = Math.hypot(A, B);
    // Grey, near-black and near-white say nothing about a hero's colour.
    if (C < minChroma || L < 0.25 || L > 0.92) continue;
    vivid += 1;
    const hue = ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
    const bin = Math.floor(hue / (360 / BINS)) % BINS;
    weight[bin] += C;
    sumA[bin] += A;
    sumB[bin] += B;
  }
  if (!seen || vivid / seen < 0.02) return null;
  // The busiest stretch of the wheel, three bins wide (15°), so a colour that straddles a bin edge is not split.
  let best = 0;
  let bestWeight = -1;
  for (let i = 0; i < BINS; i += 1) {
    const w = weight[(i + BINS - 1) % BINS] + weight[i] + weight[(i + 1) % BINS];
    if (w > bestWeight) { bestWeight = w; best = i; }
  }
  const a = sumA[(best + BINS - 1) % BINS] + sumA[best] + sumA[(best + 1) % BINS];
  const b = sumB[(best + BINS - 1) % BINS] + sumB[best] + sumB[(best + 1) % BINS];
  return Math.round(((Math.atan2(b, a) * 180) / Math.PI + 360) % 360) % 360;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o) { console.error(USAGE); process.exit(2); }
  const outPath = resolve(ROOT, o.out);
  const heroes = await heroList();
  let kept = {};
  try { kept = JSON.parse(await readFile(outPath, 'utf8')); } catch { kept = {}; }

  if (o.check) {
    const missing = heroes.filter((h) => !Number.isInteger(kept[h.key])).map((h) => h.key);
    if (missing.length) { console.error(`No hue for: ${missing.join(', ')}. Run: node scripts/hero-hues.mjs`); process.exit(1); }
    console.log(`${heroes.length} heroes, each with a hue.`);
    return;
  }

  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  // A page of our own, so the portrait can be read back from a canvas (the bytes are fetched here and handed in).
  await page.setContent('<!doctype html><canvas id="c"></canvas>');
  const out = {};
  const failed = [];
  for (const h of heroes) {
    let hue = null;
    try {
      const res = await fetch(`${CDN}${h.img}`, { signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`http ${res.status}`);
      const bytes = Buffer.from(await res.arrayBuffer());
      hue = await page.evaluate(async ({ b64, fn }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const c = document.getElementById('c');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        // eslint-disable-next-line no-new-func
        const read = new Function(`return (${fn})`)();
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        // A portrait in steel and shadow has few vivid pixels: then the faint colour it has is the hero's.
        return read(data) ?? read(data, 0.03);
      }, { b64: bytes.toString('base64'), fn: dominantHue.toString() });
    } catch (error) {
      failed.push(`${h.key} (${error?.message ?? 'error'})`);
    }
    if (Number.isInteger(hue)) out[h.key] = hue;
    else if (Number.isInteger(kept[h.key])) out[h.key] = kept[h.key];
  }
  await browser.close();
  await writeFile(outPath, `${JSON.stringify(out, null, 2)}\n`);
  const without = heroes.filter((h) => !(h.key in out)).map((h) => h.key);
  console.log(`${Object.keys(out).length} of ${heroes.length} heroes have a hue → ${o.out}`);
  if (failed.length) console.log(`Portrait not read (kept what was there): ${failed.join(', ')}`);
  if (without.length) { console.error(`No hue at all for: ${without.join(', ')}`); process.exit(1); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error?.message ?? error); process.exit(1); });
}
