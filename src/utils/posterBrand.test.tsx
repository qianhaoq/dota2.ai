// @vitest-environment jsdom
/**
 * The site's mark (#633): beside the name in the top bar, as the browser tab's icon and a phone's home-screen
 * icon, and on the link card — in the current look and in the poster look alike. The files come from the logo
 * by scripts/brand-assets.mjs.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { FlagsProvider, LOOK_ATTRIBUTE, PREVIEW_STORE_KEY } from '../v2/FlagsProvider';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { Shell } from '../coach/CoachApp';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { FILES, SHAPE_ALPHA, fileTarget, largestShape, parseArgs, svgAround } from '../../scripts/brand-assets.mjs';

const ROOT = process.cwd();

const mountShell = (url: string) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"code":"not_found"}', { status: 404, headers: { 'content-type': 'application/json' } })));
  return render(
    <MemoryRouter initialEntries={[url]}>
      <I18nProvider><FlagsProvider><Shell><p>page</p></Shell></FlagsProvider></I18nProvider>
    </MemoryRouter>,
  );
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.removeItem(PREVIEW_STORE_KEY);
  window.localStorage.clear();
  document.documentElement.removeAttribute(LOOK_ATTRIBUTE);
  document.head.querySelectorAll('link[data-dota2ai-fonts]').forEach((l) => l.remove());
  configureDota2AiRuntime({ surface: 'web' });
});

describe('the mark in the top bar', () => {
  it('stands beside the name in both looks; the name is still text', () => {
    for (const url of ['/p/1', '/p/1?ff=ui_poster']) {
      const { container } = mountShell(url);
      const brand = container.querySelector('.cx-brand')!;
      const mark = brand.querySelector('img.cx-brand-mark')!;
      expect(mark.getAttribute('src'), url).toBe('/brand/mark.webp');
      // The room is kept before the picture arrives: the name beside it does not jump.
      expect([mark.getAttribute('width'), mark.getAttribute('height')]).toEqual(['36', '32']);
      // Decoration beside the link's own name ("dota2.ai home"): no second name for a screen reader.
      expect(mark.getAttribute('alt')).toBe('');
      expect(brand.querySelector('.cx-mark-svg'), url).toBeNull();
      expect(brand.querySelector('.cx-brand-word')!.textContent).toBe('dota2.ai');
      expect(brand.getAttribute('aria-label')).toBe('dota2.ai home');
      cleanup();
      window.sessionStorage.removeItem(PREVIEW_STORE_KEY);
    }
  });

  it('a mark that does not load gives way to the drawn one, not to a broken picture', () => {
    const { container } = mountShell('/p/1');
    fireEvent.error(container.querySelector('img.cx-brand-mark')!);
    expect(container.querySelector('img.cx-brand-mark')).toBeNull();
    expect(container.querySelector('.cx-brand .cx-mark-svg')).toBeTruthy();
  });

  it('hosted elsewhere (DSH) the mark is asked from the public site', () => {
    configureDota2AiRuntime({ surface: 'dsh' });
    const { container } = mountShell('/p/1');
    expect(container.querySelector('img.cx-brand-mark')!.getAttribute('src')).toBe('https://dota2.ai/brand/mark.webp');
  });

  it('takes no more room in the bar than the drawn mark did, so the bar keeps its height', () => {
    const css = readFileSync(resolve(ROOT, 'src/coach/coach.css'), 'utf8');
    const rule = css.slice(css.indexOf('.cx-brand-mark {'), css.indexOf('}', css.indexOf('.cx-brand-mark {')));
    const px = (prop: string) => Number(rule.match(new RegExp(`${prop}:\\s*(-?\\d+)px`))?.[1]);
    // 32 px drawn, 24 px of room: the text line beside it is 24 px high, and the page's sticky bar sits at
    // --ag-subnav-top, measured for a top bar of that height.
    expect(px('height') + 2 * px('margin-block')).toBeLessThanOrEqual(24);
    // In the poster look the name is a size larger, in a line of the same height: 1.12 em × (1.6 / 1.12).
    const word = css.slice(css.indexOf("[data-dota2ai-look='poster'] .cx-brand-word {"));
    expect(word.slice(0, word.indexOf('}'))).toMatch(/font-size:\s*1\.12em;\s*line-height:\s*calc\(1\.6 \/ 1\.12\);/);
    const brand = css.slice(css.indexOf("[data-dota2ai-look='poster'] .cx-brand {"));
    expect(brand.slice(0, brand.indexOf('}'))).not.toContain('font-size');
  });
});

describe('the icons of the page', () => {
  const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');

  it('the tab icon and the home-screen icon are the mark, for every visitor', () => {
    const icons = html.match(/<link[^>]+rel="icon"[^>]*>/g) ?? [];
    expect(icons).toHaveLength(1);
    expect(icons[0]).toContain('href="/brand/icon-64.png"');
    expect(icons[0]).toContain('type="image/png"');
    expect(html).toContain('<link rel="apple-touch-icon" href="/brand/apple-touch-icon.png" />');
    expect(html).not.toContain('favicon.svg');
  });

  it('the old address of the icon still answers, with the mark: the MCP registry\'s listing points at it', () => {
    const listed = (JSON.parse(readFileSync(resolve(ROOT, 'server.json'), 'utf8')).icons as Array<{ src: string; mimeType: string }>);
    expect(listed.map((i) => i.src)).toEqual(['https://dota2.ai/favicon.svg']);
    const svg = readFileSync(resolve(ROOT, 'public/favicon.svg'), 'utf8');
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
    const png = Buffer.from(svg.match(/href="data:image\/png;base64,([A-Za-z0-9+/=]+)"/)![1], 'base64');
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(FILES['favicon.svg'].side);
    // The drawn diamond it used to be is gone.
    expect(svg).not.toContain('<path');
  });

  it('every file the page links under /brand/ is there', () => {
    const linked = [...html.matchAll(/href="\/brand\/([^"]+)"/g)].map((m) => m[1]);
    expect(linked.sort()).toEqual(['apple-touch-icon.png', 'icon-64.png']);
    for (const name of linked) expect(existsSync(resolve(ROOT, 'public/brand', name)), name).toBe(true);
  });

  it('the link card is drawn with the mark too', () => {
    const card = readFileSync(resolve(ROOT, 'scripts/og-card.html'), 'utf8');
    expect(card).toContain('../public/brand/mark.webp');
    expect(card).not.toContain('M32 6L58 32L32 58L6 32Z');
    const png = readFileSync(resolve(ROOT, 'public/og-card.png'));
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  });
});

describe('the files of the mark', () => {
  it('every file the pages ask for is one the script writes, and is there', () => {
    expect(Object.keys(FILES).sort()).toEqual(['apple-touch-icon.png', 'favicon.svg', 'icon-64.png', 'mark.webp']);
    const out = resolve(ROOT, 'public/brand');
    for (const name of Object.keys(FILES)) {
      const file = fileTarget(out, name);
      expect(existsSync(file), name).toBe(true);
      expect(statSync(file).size, name).toBeGreaterThan(500);
      // Small enough to load with every page: the logo itself is most of a megabyte.
      expect(statSync(file).size, name).toBeLessThan(40_000);
    }
    expect(fileTarget(out, 'favicon.svg')).toBe(resolve(ROOT, 'public/favicon.svg'));
    expect(fileTarget(out, 'mark.webp')).toBe(resolve(ROOT, 'public/brand/mark.webp'));
    // The picture they are cut from is kept beside the docs, not among the files the site serves.
    expect(existsSync(resolve(ROOT, 'docs/brand/logo-transparent.png'))).toBe(true);
    expect(existsSync(resolve(ROOT, 'public/brand/logo-transparent.png'))).toBe(false);
  });

  it('the files are the types their names say, transparent where a page shows through', () => {
    const png = readFileSync(resolve(ROOT, 'public/brand/icon-64.png'));
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([64, 64]);
    // Colour type 6 = RGB with alpha: the tab's own colour shows around the mark.
    expect(png[25]).toBe(6);
    const touch = readFileSync(resolve(ROOT, 'public/brand/apple-touch-icon.png'));
    expect([touch.readUInt32BE(16), touch.readUInt32BE(20)]).toEqual([180, 180]);
    // Colour type 2 = RGB, no alpha: a phone fills what is transparent in a home-screen icon with black.
    expect(touch[25]).toBe(2);
    const webp = readFileSync(resolve(ROOT, 'public/brand/mark.webp'));
    expect(webp.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(webp.subarray(8, 12).toString('latin1')).toBe('WEBP');
    // The extended format with its alpha flag set, 128 px high, and as wide as the header draws it (36 : 32).
    expect(webp.subarray(12, 16).toString('latin1')).toBe('VP8X');
    expect(webp[20] & 0x10).toBe(0x10);
    const width = webp.readUIntLE(24, 3) + 1;
    const height = webp.readUIntLE(27, 3) + 1;
    expect(height).toBe(FILES['mark.webp'].height);
    expect(Math.abs(width / height - 36 / 32)).toBeLessThan(0.01);
  });

  it('an SVG around a PNG says its side and carries the bytes', () => {
    expect(svgAround('QUJD', 128)).toBe('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><image width="128" height="128" href="data:image/png;base64,QUJD"/></svg>\n');
  });

  it('the script reads its arguments strictly', () => {
    expect(parseArgs([])).toEqual({ from: 'docs/brand/logo-transparent.png', out: 'public/brand', check: false });
    expect(parseArgs(['--check', '--from', 'a.png', '--out', 'b'])).toEqual({ from: 'a.png', out: 'b', check: true });
    expect(parseArgs(['--from'])).toBeNull();
    expect(parseArgs(['--from', '--check'])).toBeNull();
    expect(parseArgs(['--size', '64'])).toBeNull();
  });
});

describe('finding the mark in the logo: its largest connected shape', () => {
  /** A picture from rows of characters: '#' opaque, '+' a soft edge (above the threshold), '.' faint (below it), ' ' clear. */
  const picture = (rows: string[]) => {
    const width = rows[0].length;
    const alpha = new Uint8Array(width * rows.length);
    rows.forEach((row, y) => [...row].forEach((ch, x) => { alpha[y * width + x] = ch === '#' ? 255 : ch === '+' ? SHAPE_ALPHA + 1 : ch === '.' ? SHAPE_ALPHA : 0; }));
    return { alpha, width, height: rows.length };
  };
  const drawn = (mask: Uint8Array, width: number) => Array.from({ length: mask.length / width }, (_, y) => Array.from(mask.subarray(y * width, (y + 1) * width), (v) => (v ? '#' : ' ')).join(''));

  it('takes the large shape and leaves the letters under it, with its box', () => {
    const p = picture([
      '          ',
      '  ##  ##  ',
      '  ######  ',
      '   ####   ',
      '          ',
      ' ## # ##  ',
      ' ## # ##  ',
    ]);
    const shape = largestShape(p.alpha, p.width, p.height)!;
    expect(shape.pixels).toBe(14);
    expect(shape.box).toEqual({ x: 2, y: 1, w: 6, h: 3 });
    expect(shape.shapes).toBe(4);
    expect(drawn(shape.mask, p.width)).toEqual([
      '          ',
      '  ##  ##  ',
      '  ######  ',
      '   ####   ',
      '          ',
      '          ',
      '          ',
    ]);
  });

  it('a soft edge belongs to its shape; what is fainter than the threshold joins nothing', () => {
    const p = picture([
      '+##+ .##',
      '+##+ .##',
    ]);
    const shape = largestShape(p.alpha, p.width, p.height)!;
    expect(shape.pixels).toBe(8);
    expect(shape.box).toEqual({ x: 0, y: 0, w: 4, h: 2 });
    expect(drawn(shape.mask, p.width)).toEqual(['####    ', '####    ']);
  });

  it('shapes that touch only at a corner are two shapes', () => {
    const p = picture([
      '##  ',
      '##  ',
      '  # ',
    ]);
    const shape = largestShape(p.alpha, p.width, p.height)!;
    expect(shape.pixels).toBe(4);
    expect(shape.shapes).toBe(2);
  });

  it('a picture that is all ground has no mark', () => {
    const p = picture(['    ', ' .. ', '    ']);
    expect(largestShape(p.alpha, p.width, p.height)).toBeNull();
  });
});
