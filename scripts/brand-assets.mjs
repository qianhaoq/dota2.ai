#!/usr/bin/env node
/**
 * The site's mark as the files the pages load (#633) → public/brand/.
 *
 *   node scripts/brand-assets.mjs [--from docs/brand/logo.png] [--out public/brand] [--check]
 *
 * The logo is one square picture: the mark (a horned face with a flame) above the word "dota2.ai", on a ground
 * of near-black. A header and a browser tab have room for the mark only, so it is cut out here — the face, with
 * the picture's own ground around it — and written small:
 *
 *   mark.webp    192 px   the header's mark (shown at 32 px; the page rounds its corners)
 *   icon-64.png   64 px   the browser tab's icon, corners rounded in the file
 *
 * Like the hero renders (scripts/hero-renders.mjs) the work is done in a headless browser — Playwright's
 * Chromium, already a dev dependency — so no image library is needed.
 * --check: write nothing; exit 1 when a file is missing.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const USAGE = 'Usage: node scripts/brand-assets.mjs [--from <logo.png>] [--out <dir>] [--check]';

/** The side of the logo these boxes were measured on; another size is scaled to it. */
export const SOURCE_SIDE = 1254;
/**
 * The mark inside the logo, in the logo's pixels: a square from above the horn tips (y 62) to under the flame's
 * point (y 888). The wings are wider than that (x 132–1119) and run off its sides: at the size of a tab icon the
 * face has to fill the tile to be read at all.
 */
export const MARK_BOX = { x: 197, y: 40, size: 860 };
/**
 * What of the word under the mark reaches into that square — the top of its "d" (x 299–327 from y 888) — in the
 * logo's pixels: painted over with the logo's ground. Nothing of the mark is there (its wing ends at x ≥ 413).
 */
export const MARK_COVER = [{ x: 285, y: 880, w: 60, h: 24 }];

/** The files written, by name: side in pixels, type, and the share of the side its corners are rounded by. */
export const FILES = {
  'mark.webp': { side: 192, type: 'image/webp', quality: 0.9, round: 0 },
  'icon-64.png': { side: 64, type: 'image/png', quality: 1, round: 0.22 },
};

export function parseArgs(argv) {
  const o = { from: 'docs/brand/logo.png', out: 'public/brand', check: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const value = () => { const v = argv[i += 1]; return v && !v.startsWith('--') ? v : null; };
    if (a === '--check') o.check = true;
    else if (a === '--from') { const v = value(); if (!v) return null; o.from = v; }
    else if (a === '--out') { const v = value(); if (!v) return null; o.out = v; }
    else return null;
  }
  return o;
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  if (!o) { console.error(USAGE); process.exit(2); }
  // Found here, not at the top: a test that imports the lists above may run where this module has no file URL.
  const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const outDir = resolve(ROOT, o.out);

  if (o.check) {
    const missing = [];
    for (const name of Object.keys(FILES)) {
      try { if (!(await stat(resolve(outDir, name))).size) missing.push(name); } catch { missing.push(name); }
    }
    if (missing.length) { console.error(`Missing in ${o.out}: ${missing.join(', ')}. Run: node scripts/brand-assets.mjs`); process.exit(1); }
    console.log(`${Object.keys(FILES).length} brand files in ${o.out}.`);
    return;
  }

  const png = await readFile(resolve(ROOT, o.from));
  await mkdir(outDir, { recursive: true });
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent('<!doctype html><canvas id="c"></canvas>');
  const made = await page.evaluate(async ({ src, box, cover, side0, files }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${src}`;
    await img.decode();
    if (img.naturalWidth !== img.naturalHeight) throw new Error(`the logo is not square: ${img.naturalWidth}×${img.naturalHeight}`);
    const k = img.naturalWidth / side0;

    // The mark at the logo's own size, the word's reach painted over with the ground beside it.
    const full = document.createElement('canvas');
    full.width = Math.round(box.size * k); full.height = full.width;
    const f = full.getContext('2d');
    f.drawImage(img, -box.x * k, -box.y * k);
    const g = f.getImageData(2, 2, 1, 1).data;
    const ground = `rgb(${g[0]}, ${g[1]}, ${g[2]})`;
    f.fillStyle = ground;
    for (const r of cover) f.fillRect((r.x - box.x) * k, (r.y - box.y) * k, r.w * k, r.h * k);

    const out = {};
    for (const [name, spec] of Object.entries(files)) {
      const c = document.getElementById('c');
      c.width = spec.side; c.height = spec.side;
      const ctx = c.getContext('2d');
      ctx.clearRect(0, 0, spec.side, spec.side);
      ctx.imageSmoothingQuality = 'high';
      if (spec.round > 0) {
        ctx.beginPath();
        ctx.roundRect(0, 0, spec.side, spec.side, spec.side * spec.round);
        ctx.clip();
      }
      ctx.drawImage(full, 0, 0, spec.side, spec.side);
      const blob = await new Promise((done) => c.toBlob(done, spec.type, spec.quality));
      if (!blob || blob.type !== spec.type) throw new Error(`no ${spec.type} from this browser`);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      out[name] = btoa(s);
    }
    return { out, ground };
  }, { src: png.toString('base64'), box: MARK_BOX, cover: MARK_COVER, side0: SOURCE_SIDE, files: FILES });
  await browser.close();

  for (const [name, b64] of Object.entries(made.out)) {
    const bytes = Buffer.from(b64, 'base64');
    await writeFile(resolve(outDir, name), bytes);
    console.log(`${o.out}/${name}  ${FILES[name].side} px  ${(bytes.length / 1024).toFixed(1)} KB`);
  }
  console.log(`ground of the logo: ${made.ground}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error?.message ?? error); process.exit(1); });
}
