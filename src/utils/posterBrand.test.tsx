// @vitest-environment jsdom
/**
 * The site's mark in the poster look (#633): beside the name in the top bar, and as the browser tab's icon.
 * With the look off the bar and the tab are as they were. The files come from the logo by
 * scripts/brand-assets.mjs.
 */
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { FlagsProvider, LOOK_ATTRIBUTE, POSTER_ICON_HREF, PREVIEW_STORE_KEY, applyLook } from '../v2/FlagsProvider';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { Shell } from '../coach/CoachApp';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { FILES, MARK_BOX, SOURCE_SIDE, parseArgs } from '../../scripts/brand-assets.mjs';

const ROOT = process.cwd();

const mountShell = (url: string) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{"code":"not_found"}', { status: 404, headers: { 'content-type': 'application/json' } })));
  return render(
    <MemoryRouter initialEntries={[url]}>
      <I18nProvider><FlagsProvider><Shell><p>page</p></Shell></FlagsProvider></I18nProvider>
    </MemoryRouter>,
  );
};

/** A page head with the site's own icon link, as index.html has it. */
function withSiteIcon(): HTMLLinkElement {
  const link = document.createElement('link');
  link.rel = 'icon';
  link.type = 'image/svg+xml';
  link.href = '/favicon.svg';
  link.setAttribute('data-dota2ai-icon', '');
  document.head.appendChild(link);
  return link;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.removeItem(PREVIEW_STORE_KEY);
  window.localStorage.clear();
  document.documentElement.removeAttribute(LOOK_ATTRIBUTE);
  document.head.querySelectorAll('link[rel="icon"], link[data-dota2ai-fonts]').forEach((l) => l.remove());
  configureDota2AiRuntime({ surface: 'web' });
});

describe('the mark in the top bar', () => {
  it('with the look on, the site\'s mark stands beside the name; the name is still text', () => {
    const { container } = mountShell('/p/1?ff=ui_poster');
    const brand = container.querySelector('.cx-brand')!;
    const mark = brand.querySelector('img.cx-brand-mark')!;
    expect(mark.getAttribute('src')).toBe('/brand/mark.webp');
    // Decoration beside the link's own name ("dota2.ai home"): no second name for a screen reader.
    expect(mark.getAttribute('alt')).toBe('');
    expect(brand.querySelector('.cx-mark-svg')).toBeNull();
    expect(brand.querySelector('.cx-brand-word')!.textContent).toBe('dota2.ai');
    expect(brand.getAttribute('aria-label')).toBe('dota2.ai home');
  });

  it('a mark that does not load gives way to the drawn one, not to a broken picture', () => {
    const { container } = mountShell('/p/1?ff=ui_poster');
    fireEvent.error(container.querySelector('img.cx-brand-mark')!);
    expect(container.querySelector('img.cx-brand-mark')).toBeNull();
    expect(container.querySelector('.cx-brand .cx-mark-svg')).toBeTruthy();
  });

  it('with the look off the bar is as it was', () => {
    const { container } = mountShell('/p/1');
    expect(container.querySelector('img.cx-brand-mark')).toBeNull();
    expect(container.querySelector('.cx-brand .cx-mark-svg')).toBeTruthy();
  });

  it('hosted elsewhere (DSH) the mark is asked from the public site', () => {
    configureDota2AiRuntime({ surface: 'dsh' });
    const { container } = mountShell('/p/1?ff=ui_poster');
    expect(container.querySelector('img.cx-brand-mark')!.getAttribute('src')).toBe('https://dota2.ai/brand/mark.webp');
  });
});

describe('the browser tab\'s icon', () => {
  it('follows the look: the mark while it is on, the page\'s own icon again when it is off', () => {
    const link = withSiteIcon();
    applyLook(document, true);
    expect(link.getAttribute('href')).toBe(POSTER_ICON_HREF);
    expect(link.getAttribute('type')).toBe('image/png');
    // Applied again (every render of the provider does): what the page had is not forgotten.
    applyLook(document, true);
    applyLook(document, false);
    expect(link.getAttribute('href')).toBe('/favicon.svg');
    expect(link.getAttribute('type')).toBe('image/svg+xml');
    // And off twice is as good as off once.
    applyLook(document, false);
    expect(link.getAttribute('href')).toBe('/favicon.svg');
  });

  it('the flag in the URL is enough to change it, through the provider', () => {
    const link = withSiteIcon();
    mountShell('/p/1?ff=ui_poster');
    expect(link.getAttribute('href')).toBe(POSTER_ICON_HREF);
  });

  it('an icon that is not the site\'s own is left alone (another app\'s page, as in DSH)', () => {
    const host = document.createElement('link');
    host.rel = 'icon';
    host.href = '/host-app.ico';
    document.head.appendChild(host);
    applyLook(document, true);
    expect(host.getAttribute('href')).toBe('/host-app.ico');
    expect(document.head.querySelectorAll('link[rel="icon"]')).toHaveLength(1);
    applyLook(document, false);
    expect(host.getAttribute('href')).toBe('/host-app.ico');
  });

  it('the site\'s page marks exactly one icon link as its own', () => {
    const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
    const icons = html.match(/<link[^>]+rel="icon"[^>]*>/g) ?? [];
    expect(icons).toHaveLength(1);
    expect(icons[0]).toContain('data-dota2ai-icon');
    expect(icons[0]).toContain('href="/favicon.svg"');
  });
});

describe('the files of the mark', () => {
  it('every file the pages ask for is one the script writes, and is there', () => {
    expect(Object.keys(FILES).sort()).toEqual(['icon-64.png', 'mark.webp']);
    expect(POSTER_ICON_HREF).toBe('/brand/icon-64.png');
    for (const name of Object.keys(FILES)) {
      const file = resolve(ROOT, 'public/brand', name);
      expect(existsSync(file), name).toBe(true);
      expect(statSync(file).size, name).toBeGreaterThan(500);
      // Small enough for a header: the logo itself is over a megabyte.
      expect(statSync(file).size, name).toBeLessThan(40_000);
    }
    // The picture they are cut from is kept beside the docs, not among the files the site serves.
    expect(existsSync(resolve(ROOT, 'docs/brand/logo.png'))).toBe(true);
    expect(existsSync(resolve(ROOT, 'public/brand/logo.png'))).toBe(false);
  });

  it('the files are the types their names say', () => {
    const png = readFileSync(resolve(ROOT, 'public/brand/icon-64.png'));
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(64);
    expect(png.readUInt32BE(20)).toBe(64);
    const webp = readFileSync(resolve(ROOT, 'public/brand/mark.webp'));
    expect(webp.subarray(0, 4).toString('latin1')).toBe('RIFF');
    expect(webp.subarray(8, 12).toString('latin1')).toBe('WEBP');
  });

  it('the mark\'s box lies inside the logo, and the script reads its arguments strictly', () => {
    expect(MARK_BOX.x).toBeGreaterThanOrEqual(0);
    expect(MARK_BOX.y).toBeGreaterThanOrEqual(0);
    expect(MARK_BOX.x + MARK_BOX.size).toBeLessThanOrEqual(SOURCE_SIDE);
    expect(MARK_BOX.y + MARK_BOX.size).toBeLessThanOrEqual(SOURCE_SIDE);
    expect(parseArgs([])).toEqual({ from: 'docs/brand/logo.png', out: 'public/brand', check: false });
    expect(parseArgs(['--check', '--from', 'a.png', '--out', 'b'])).toEqual({ from: 'a.png', out: 'b', check: true });
    expect(parseArgs(['--from'])).toBeNull();
    expect(parseArgs(['--from', '--check'])).toBeNull();
    expect(parseArgs(['--size', '64'])).toBeNull();
  });
});
