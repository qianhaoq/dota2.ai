// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { Shell } from './Shell';
import { getTheme, resetThemeForTests, setTheme, toggleTheme } from './themeStore';

afterEach(() => {
  cleanup();
  window.localStorage.removeItem('dota2ai.theme');
  delete document.documentElement.dataset.theme;
  resetThemeForTests();
});

describe('themeStore & Shell Daylight/Dark toggle', () => {
  it('defaults to light (Daylight Paper), persists dark when toggled, and restores from storage', () => {
    expect(getTheme()).toBe('light');
    expect(toggleTheme()).toBe('dark');
    expect(window.localStorage.getItem('dota2ai.theme')).toBe('dark');
    expect(getTheme()).toBe('dark');

    resetThemeForTests();
    expect(getTheme()).toBe('dark');

    setTheme('light');
    expect(window.localStorage.getItem('dota2ai.theme')).toBe('light');
    expect(getTheme()).toBe('light');
  });

  it('Shell renders Daylight default with data-theme="light" and toggles to dark cleanly on 1 click', () => {
    const view = render(
      <MemoryRouter initialEntries={['/?lang=zh']}>
        <I18nProvider>
          <Shell><p>hi</p></Shell>
        </I18nProvider>
      </MemoryRouter>,
    );
    const root = view.container.querySelector('.cx') as HTMLElement;
    expect(root.dataset.theme).toBe('light');
    expect(document.documentElement.dataset.theme).toBeUndefined();

    const btn = view.getByRole('button', { name: '切换深色模式' });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(btn);

    expect(root.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(view.getByRole('button', { name: '切换浅色模式' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(view.getByRole('button', { name: '切换浅色模式' }));
    expect(root.dataset.theme).toBe('light');
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });
});
