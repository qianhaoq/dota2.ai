// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QuickJump } from './QuickJump';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', setLang: () => {} }) }));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const renderJump = () => render(
  <MemoryRouter initialEntries={['/r/9100904020']}>
    <Routes>
      <Route path="*" element={<div className="cx"><QuickJump /></div>} />
    </Routes>
  </MemoryRouter>,
);

describe('QuickJump accessibility & keyboard behavior', () => {
  it('traps Tab/Shift+Tab focus inside modal, restores trigger focus on Escape, and cleans up focus timer on unmount', () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(window, 'clearTimeout');
    const { unmount } = renderJump();

    const trigger = screen.getByRole('button', { name: 'Jump to match or player' });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog');
    const closeBtn = screen.getByRole('button', { name: 'Close' });
    const links = dialog.querySelectorAll<HTMLButtonElement>('.cx-qj-links button');
    const lastFocusable = links[links.length - 1];

    // Advance focus timer -> input gets focus.
    vi.advanceTimersByTime(30);
    expect(document.activeElement).toBe(screen.getByRole('textbox'));

    // Tab from last focusable wraps to first focusable (Close button).
    lastFocusable.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab from first focusable wraps to last focusable.
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(lastFocusable);

    // Escape closes modal and restores focus to trigger button.
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Opening and unmounting immediately cleans up the pending focus timer.
    fireEvent.click(trigger);
    const before = clearSpy.mock.calls.length;
    unmount();
    expect(clearSpy.mock.calls.length).toBeGreaterThan(before);
  });

  it('implements roving tabIndex, ArrowLeft/ArrowRight navigation, and aria-controls/tabpanel linkage', () => {
    renderJump();
    fireEvent.click(screen.getByRole('button', { name: 'Jump to match or player' }));

    const matchTab = screen.getByRole('tab', { name: 'Match ID / URL' });
    const accountTab = screen.getByRole('tab', { name: 'Steam friend code' });
    const panel = screen.getByRole('tabpanel');

    expect(matchTab.getAttribute('aria-selected')).toBe('true');
    expect(matchTab.getAttribute('tabindex')).toBe('0');
    expect(accountTab.getAttribute('tabindex')).toBe('-1');
    expect(matchTab.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(matchTab.id);

    // ArrowRight switches to account tab, updates roving tabIndex & focus.
    matchTab.focus();
    fireEvent.keyDown(matchTab, { key: 'ArrowRight' });
    expect(accountTab.getAttribute('aria-selected')).toBe('true');
    expect(accountTab.getAttribute('tabindex')).toBe('0');
    expect(matchTab.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(accountTab);
    expect(panel.getAttribute('aria-labelledby')).toBe(accountTab.id);

    // ArrowLeft switches back to match tab.
    fireEvent.keyDown(accountTab, { key: 'ArrowLeft' });
    expect(matchTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(matchTab);
  });

  it('shows platform-appropriate shortcut label (⌘K on Mac, Ctrl K on Linux/Windows)', () => {
    const platSpy = vi.spyOn(navigator, 'platform', 'get');
    platSpy.mockReturnValue('MacIntel');
    renderJump();
    expect(document.querySelector('.cx-qj-trigger .cx-kbd')?.textContent).toBe('⌘K');

    cleanup();
    platSpy.mockReturnValue('Linux x86_64');
    renderJump();
    expect(document.querySelector('.cx-qj-trigger .cx-kbd')?.textContent).toBe('Ctrl K');
  });
});
