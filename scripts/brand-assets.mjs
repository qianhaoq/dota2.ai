#!/usr/bin/env node
/**
 * The site's mark as the files the pages load (#633) → public/brand/.
 *
 *   node scripts/brand-assets.mjs [--from docs/brand/logo-transparent.png] [--out public/brand] [--check]
 *
 * The logo is one square picture with a transparent ground: the mark (a horned face with a flame) above the
 * word "dota2.ai". A header and a browser tab have room for the mark only, so it is taken out of the picture —
 * the mark is its largest connected shape; the letters under it are separate shapes and are left behind,
 * wherever they stand — and written small:
 *
 *   mark.webp             128 px high   the mark alone, transparent: the top bar and the link card
 *   icon-64.png            64 px        the browser tab's icon: the mark, transparent
 *   apple-touch-icon.png  180 px        a phone's home-screen icon: the mark on the ground the logo was drawn
 *                                       on (opaque and square — the phone rounds it)
 *   ../favicon.svg        128 px        the address older links ask for (the MCP registry's listing, a page
 *                                       cached before the mark): the icon, wrapped in an SVG
 *
 * Like the hero renders (scripts/hero-renders.mjs) the work is done in a headless browser — Playwright's
 * Chromium, already a dev dependency — so no image library is needed.
 * --check: write nothing; exit 1 when a file is missing.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const USAGE = 'Usage: node scripts/brand-assets.mjs [--from <logo-transparent.png>] [--out <dir>] [--check]';

/** The near-black the logo was drawn on, before its ground was cut away (measured on that first copy). */
export const GROUND = '#110f13';
/** A pixel belongs to a shape when it is at least this opaque (of 255): the soft edge of a shape still joins it. */
export const SHAPE_ALPHA = 24;

/**
 * The files written, by name. `height`/`side` in pixels; `ground`: the colour behind the mark (none = the file
 * is transparent); `pad`: the share of the side left free around the mark; `svg`: the picture is written inside
 * an SVG of that name; `beside`: the file goes beside the output directory, not into it.
 */
export const FILES = {
  'mark.webp': { height: 128, type: 'image/webp', quality: 0.92 },
  'icon-64.png': { side: 64, type: 'image/png', quality: 1, pad: 0 },
  'apple-touch-icon.png': { side: 180, type: 'image/png', quality: 1, pad: 0.1, ground: GROUND },
  'favicon.svg': { side: 128, type: 'image/png', quality: 1, pad: 0, svg: true, beside: true },
};

/** Where a file of FILES is written, given the output directory. */
export const fileTarget = (outDir, name) => (FILES[name]?.beside ? resolve(outDir, '..', name) : resolve(outDir, name));

/** A PNG as an SVG picture of the same side: for an address that has to stay an SVG. */
export const svgAround = (pngBase64, side) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}"><image width="${side}" height="${side}" href="data:image/png;base64,${pngBase64}"/></svg>\n`;

export function parseArgs(argv) {
  const o = { from: 'docs/brand/logo-transparent.png', out: 'public/brand', check: false };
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

/**
 * The largest connected shape of a picture's alpha (4-neighbours, alpha > `min`): its pixel count, its box, and
 * a mask of the pixels in it. Pure — `alpha` is one byte per pixel, row by row.
 */
export function largestShape(alpha, width, height, min = SHAPE_ALPHA) {
  const label = new Int32Array(width * height);
  const stack = [];
  let best = null;
  let next = 0;
  for (let start = 0; start < alpha.length; start += 1) {
    if (label[start] || alpha[start] <= min) continue;
    next += 1;
    let n = 0; let minX = width; let maxX = -1; let minY = height; let maxY = -1;
    label[start] = next; stack.push(start);
    while (stack.length) {
      const i = stack.pop();
      const x = i % width; const y = (i - x) / width;
      n += 1;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0 && !label[i - 1] && alpha[i - 1] > min) { label[i - 1] = next; stack.push(i - 1); }
      if (x < width - 1 && !label[i + 1] && alpha[i + 1] > min) { label[i + 1] = next; stack.push(i + 1); }
      if (y > 0 && !label[i - width] && alpha[i - width] > min) { label[i - width] = next; stack.push(i - width); }
      if (y < height - 1 && !label[i + width] && alpha[i + width] > min) { label[i + width] = next; stack.push(i + width); }
    }
    if (!best || n > best.pixels) best = { id: next, pixels: n, box: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } };
  }
  if (!best) return null;
  const mask = new Uint8Array(width * height);
  for (let i = 0; i < label.length; i += 1) if (label[i] === best.id) mask[i] = 1;
  return { pixels: best.pixels, box: best.box, mask, shapes: next };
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
      try { if (!(await stat(fileTarget(outDir, name))).size) missing.push(name); } catch { missing.push(name); }
    }
    if (missing.length) { console.error(`Missing from ${o.out}: ${missing.join(', ')}. Run: node scripts/brand-assets.mjs`); process.exit(1); }
    console.log(`${Object.keys(FILES).length} brand files from ${o.out}.`);
    return;
  }

  const png = await readFile(resolve(ROOT, o.from));
  await mkdir(outDir, { recursive: true });
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.setContent('<!doctype html><title>brand</title>');
  await page.addScriptTag({ content: `window.largestShape = ${largestShape.toString()};` });
  const made = await page.evaluate(async ({ src, files, min }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${src}`;
    await img.decode();
    const W = img.naturalWidth; const H = img.naturalHeight;
    const all = document.createElement('canvas');
    all.width = W; all.height = H;
    const actx = all.getContext('2d', { willReadFrequently: true });
    actx.drawImage(img, 0, 0);
    const data = actx.getImageData(0, 0, W, H);
    const alpha = new Uint8Array(W * H);
    let clear = 0;
    for (let i = 0; i < alpha.length; i += 1) { alpha[i] = data.data[i * 4 + 3]; if (alpha[i] === 0) clear += 1; }
    if (clear < alpha.length * 0.2) throw new Error('this picture has no transparent ground: give the transparent copy of the logo');
    const shape = window.largestShape(alpha, W, H, min);
    if (!shape) throw new Error('nothing but ground in this picture');
    // Everything that is not the mark goes: the word, and any speck the cutting-out left.
    for (let i = 0; i < alpha.length; i += 1) if (!shape.mask[i]) data.data[i * 4 + 3] = 0;
    actx.putImageData(data, 0, 0);
    const { box } = shape;
    const mark = document.createElement('canvas');
    mark.width = box.w; mark.height = box.h;
    mark.getContext('2d').drawImage(all, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);

    /** The mark scaled to w×h, by halves first: one large step down would alias its thin horns. */
    const scaled = (w, h) => {
      let cur = mark;
      while (cur.width / 2 >= w * 1.5) {
        const t = document.createElement('canvas');
        t.width = Math.round(cur.width / 2); t.height = Math.round(cur.height / 2);
        const q = t.getContext('2d'); q.imageSmoothingQuality = 'high';
        q.drawImage(cur, 0, 0, t.width, t.height);
        cur = t;
      }
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      const q = c.getContext('2d'); q.imageSmoothingQuality = 'high';
      q.drawImage(cur, 0, 0, w, h);
      return c;
    };

    const out = {};
    for (const [name, spec] of Object.entries(files)) {
      const c = document.createElement('canvas');
      let ctx;
      if (spec.height) {
        c.height = spec.height; c.width = Math.round((spec.height * box.w) / box.h);
        ctx = c.getContext('2d');
        ctx.drawImage(scaled(c.width, c.height), 0, 0);
      } else {
        c.width = spec.side; c.height = spec.side;
        ctx = c.getContext('2d', { alpha: !spec.ground });
        if (spec.ground) { ctx.fillStyle = spec.ground; ctx.fillRect(0, 0, spec.side, spec.side); }
        const room = spec.side * (1 - 2 * (spec.pad ?? 0));
        const k = Math.min(room / box.w, room / box.h);
        const w = Math.round(box.w * k); const h = Math.round(box.h * k);
        ctx.drawImage(scaled(w, h), Math.round((spec.side - w) / 2), Math.round((spec.side - h) / 2));
      }
      const blob = await new Promise((done) => c.toBlob(done, spec.type, spec.quality));
      if (!blob || blob.type !== spec.type) throw new Error(`no ${spec.type} from this browser`);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      out[name] = { b64: btoa(s), size: `${c.width}×${c.height}` };
    }
    return { out, box, pixels: shape.pixels, shapes: shape.shapes, picture: `${W}×${H}` };
  }, { src: png.toString('base64'), files: FILES, min: SHAPE_ALPHA });
  await browser.close();

  console.log(`${o.from}: ${made.picture}, ${made.shapes} shapes; the mark is ${made.box.w}×${made.box.h} at (${made.box.x}, ${made.box.y}), ${made.pixels} pixels`);
  for (const [name, f] of Object.entries(made.out)) {
    const bytes = FILES[name].svg ? Buffer.from(svgAround(f.b64, FILES[name].side), 'utf8') : Buffer.from(f.b64, 'base64');
    await writeFile(fileTarget(outDir, name), bytes);
    console.log(`${FILES[name].beside ? `${o.out}/../${name}` : `${o.out}/${name}`}  ${f.size}  ${(bytes.length / 1024).toFixed(1)} KB`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { console.error(error?.message ?? error); process.exit(1); });
}
