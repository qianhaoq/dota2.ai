// @vitest-environment jsdom
import React from 'react';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { STATIC_HEROES } from '../../packages/review-engine/src/staticHeroes.js';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { InkGallery, InkPortrait, inkPortraitUrl } from './InkPortrait';

beforeEach(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close');
});

describe('ink portraits', () => {
  it('resolves each hero individually, including alternate replay names, without fetching unknown keys', () => {
    const files = new Set<string>();
    for (const hero of Object.values(STATIC_HEROES)) {
      const path = inkPortraitUrl(hero.internalName);
      expect(path).toBe('/ink/' + hero.internalSlug + '.webp');
      const file = readFileSync(resolve('public', '.' + path));
      expect(file.toString('ascii', 8, 12)).toBe('WEBP');
      files.add(createHash('sha256').update(file).digest('hex'));
    }
    expect(files.size).toBe(Object.keys(STATIC_HEROES).length);
    expect(inkPortraitUrl('anti_mage')).toBe('/ink/antimage.webp');
    expect(inkPortraitUrl('wraith_king')).toBe('/ink/skeleton_king.webp');
    expect(inkPortraitUrl('roshan')).toBe('');
    const { container } = render(<InkPortrait hero="__proto__" />);
    expect(container.querySelector('img')).toBeNull();
  });

  it('uses the public asset host inside DSH', () => {
    const reset = configureDota2AiRuntime({ surface: 'dsh', publicOrigin: 'https://dota2.ai/' });
    try {
      render(<InkPortrait hero="axe" alt="Axe" />);
      expect(screen.getByRole('img').getAttribute('src')).toBe('https://dota2.ai/ink/axe.webp');
    } finally { reset(); }
  });

  it('keeps the catalog out of the page until asked and hands back the unmodified replay key', async () => {
    const onHero = vi.fn(), onOpen = vi.fn();
    render(<InkGallery lang="zh" heroes={['anti_mage', 'axe', 'unknown']} onHero={onHero} onOpen={onOpen} />);
    expect(document.querySelector('img')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '英雄图鉴' }));
    expect(onOpen).toHaveBeenCalledOnce();
    const dialog = within(screen.getByRole('dialog'));
    const match = await dialog.findByRole('button', { name: /本局英雄 2/ }, { timeout: 3000 });
    fireEvent.click(match);
    const search = dialog.getByRole('searchbox');
    fireEvent.change(search, { target: { value: 'AM' } });
    expect(dialog.queryByRole('button', { name: /斧王/ })).toBeNull();
    fireEvent.click(dialog.getByRole('button', { name: /敌法师/ }));
    fireEvent.click(dialog.getByRole('button', { name: '原立绘' }));
    expect(dialog.getByRole('img').getAttribute('src')).toBe('/renders/antimage.webp');
    fireEvent.click(dialog.getByRole('button', { name: '水墨画像' }));
    expect(dialog.getByRole('img').getAttribute('src')).toBe('/ink/antimage.webp');
    fireEvent.click(dialog.getByRole('button', { name: '查看本局表现' }));
    expect(onHero).toHaveBeenCalledWith('anti_mage');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['en', 'Hero gallery', 'All heroes'],
    ['ru', 'Галерея героев', 'Все герои'],
    ['es', 'Galería de héroes', 'Todos los héroes'],
  ] as const)('offers a localized gallery in %s without assuming a match', async (lang, title, all) => {
    render(<InkGallery lang={lang} />);
    fireEvent.click(screen.getByRole('button', { name: title }));
    const dialog = within(screen.getByRole('dialog'));
    await dialog.findByText(all, {}, { timeout: 3000 });
    fireEvent.click(dialog.getByRole('button', { name: 'Anti-Mage' }));
    expect(dialog.queryByRole('button', { name: /View in match|Показать в матче|Ver en la partida/ })).toBeNull();
  });
});
