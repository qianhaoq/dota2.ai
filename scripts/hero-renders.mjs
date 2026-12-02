#!/usr/bin/env node
/**
 * The hero renders of the poster look (#633) → public/renders/<hero>.webp.
 *
 *   node scripts/hero-renders.mjs [--out public/renders] [--only <hero>[,<hero>…]] [--height 720] [--quality 0.8] [--check]
 *
 * Valve serves a render of every hero as a PNG of 1–2 MB, far too heavy for a page that shows one. Each is
 * decoded in a headless browser (Playwright's Chromium, already a dev dependency — no image library), scaled to
 * `--height` pixels tall with its transparency kept, and written as WebP: about a twentieth of the bytes. A page
 * loads only the render of the hero it is about.
 *
 * A hero that already has a file is skipped unless named in --only, so a new hero costs one download.
 * --check: read nothing from the network; exit 1 when a hero in lib/data/constants/heroes.json has no file.
 */
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { heroList } from './hero-hues.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CDN = 'https://cdn.cloudflare.steamstatic.com/apps/dota2/videos/dota_react/heroes/renders';
const USAGE = 'Usage: node scripts/hero-renders.mjs [--out <dir>] [--only <hero>[,<hero>…]] [--height <px>] [--quality <0–1>] [--check]';

export function parseArgs(argv) {
  const o = { out: 'public/renders', only: null, height: 720, quality: 0.8, check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => { const v = argv[i += 1]; return v && !v.startsWith('--') ? v : null; };
    if (a === '--check') o.check = true;
    else if (a === '--out') { const v = value(); if (!v) return null; o.out = v; }
    else if (a === '--only') { const v = value(); if (!v) return null; o.only = v.split(',').map((s) => s.trim()).filter(Boolean); if (!o.only.length) return null; }
    else if (a === '--height') { const v = Number(value()); if (!Number.isInteger(v) || v < 64 || v > 2048) return null; o.height = v; }
    else if (a === '--quality') { const v = Number(value()); if (!(v > 0 && v <= 1)) return null; o.quality = v; }
    else return null;
  }
  return o;
}

/** The file of a hero's render under the site's static files, as the page asks for it. */
export const renderFile = (hero) => `${hero}.webp`;

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o) { console.error(USAGE); process.exit(2); }
  const outDir = resolve(ROOT, o.out);
  const heroes = (await heroList()).map((h) => h.key);
  let have = new Set();
  try { have = new Set(await readdir(outDir)); } catch { have = new Set(); }

  if (o.check) {
    const missing = heroes.filter((h) => !have.has(renderFile(h)));
    if (missing.length) { console.error(`No render for: ${missing.join(', ')}. Run: node scripts/hero-renders.mjs`); process.exit(1); }
    console.log(`${heroes.length} heroes, each with a render.`);
    return;
  }

  const unknown = (o.only ?? []).filter((h) => !heroes.includes(h));
  if (unknown.length) { console.error(`Not a hero of lib/data/constants/heroes.json: ${unknown.join(', ')}`); process.exit(2); }
  const todo = o.only ?? heroes.filter((h) => !have.has(renderFile(h)));
  if (!todo.length) { console.log(`${heroes.length} heroes, each with a render already.`); return; }

  await mkdir(outDir, { recursive: true });
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent('<!doctype html><canvas id="c"></canvas>');
  const failed = [];
  let bytesIn = 0;
  let bytesOut = 0;
  for (const hero of todo) {
    try {
      const res = await fetch(`${CDN}/${hero}.png`, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`http ${res.status}`);
      const png = Buffer.from(await res.arrayBuffer());
      const b64 = await page.evaluate(async ({ src, height, quality }) => {
        const img = new Image();
        img.src = `data:image/png;base64,${src}`;
        await img.decode();
        const h = Math.min(height, img.naturalHeight);
        const w = Math.round((img.naturalWidth * h) / img.naturalHeight);
        const c = document.getElementById('c');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        ctx.clearRect(0, 0, w, h);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        const blob = await new Promise((done) => c.toBlob(done, 'image/webp', quality));
        if (!blob || blob.type !== 'image/webp') throw new Error('no webp from this browser');
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(s);
      }, { src: png.toString('base64'), height: o.height, quality: o.quality });
      const webp = Buffer.from(b64, 'base64');
      await writeFile(resolve(outDir, renderFile(hero)), webp);
      bytesIn += png.length;
      bytesOut += webp.length;
    } catch (error) {
      failed.push(`${hero} (${error?.message ?? 'error'})`);
    }
  }
  await browser.close();
  const kb = (n) => `${Math.round(n / 1024)} KB`;
  console.log(`${todo.length - failed.length} of ${todo.length} renders written → ${o.out} (${kb(bytesIn)} of PNG → ${kb(bytesOut)} of WebP)`);
  if (failed.length) { console.error(`Not written: ${failed.join(', ')}`); process.exit(1); }
  let total = 0;
  for (const f of await readdir(outDir)) total += (await stat(resolve(outDir, f))).size;
  console.log(`${o.out}: ${kb(total)} in all`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error?.message ?? error); process.exit(1); });
}
