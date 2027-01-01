// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearByokKey, getByokConfig, setByokConfig } from '../agent/byokStore';
import { ByokKeyPanel } from './OwnModel';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', setLang: () => {} }) }));
vi.mock('../services/analytics', () => ({ trackEvent: vi.fn() }));
afterEach(() => { cleanup(); clearByokKey(); });

// Both providers accept this synthetic format. Format validation cannot prevent a mix-up.
const fakeKey = (digit: string) => ['sk', 'test', digit.repeat(16)].join('-');
const keyInput = () => screen.getByLabelText(/Use your own DeepSeek API key|Connect your own model/) as HTMLInputElement;

describe('BYOK provider changes', () => {
  it.each(['click', 'keyboard'])('requires a fresh key after switching providers by %s', (via) => {
    const saved = vi.fn();
    render(<ByokKeyPanel setupOnly onSaved={saved}/>);
    fireEvent.change(keyInput(), {target: {value: fakeKey('0')}});
    fireEvent.click(screen.getByRole('button', {name: 'deepseek-v4-pro'}));
    expect(keyInput().value).toBe(fakeKey('0'));
    const deepseek = screen.getByRole('radio', {name: 'DeepSeek'});
    if (via === 'click') fireEvent.click(screen.getByRole('radio', {name: 'Moonshot Kimi'}));
    else fireEvent.keyDown(deepseek, {key: 'ArrowRight'});
    expect(screen.getByRole('radio', {name: via === 'click' ? 'Moonshot Kimi' : 'OpenRouter', checked: true})).toBeTruthy();
    expect(keyInput().value).toBe('');
    const save = screen.getByRole('button', {name: 'Save model'});
    fireEvent.click(save);
    expect(saved).not.toHaveBeenCalled();
    expect(getByokConfig()).toBeNull();
    fireEvent.change(keyInput(), {target: {value: fakeKey('1')}});
    fireEvent.click(save);
    expect(saved).toHaveBeenCalledTimes(1);
    expect(getByokConfig()).toMatchObject({provider: via === 'click' ? 'moonshot' : 'openrouter', key: fakeKey('1')});
    expect(screen.queryByRole('button', {name: 'Retry with your key'})).toBeNull();
  });

  it('discards a draft when another panel changes the active provider', () => {
    render(<ByokKeyPanel/>);
    fireEvent.change(keyInput(), {target: {value: fakeKey('0')}});
    act(() => { setByokConfig({provider: 'moonshot', key: fakeKey('1')}); });
    fireEvent.click(screen.getByRole('button', {name: 'Change model'}));
    expect(screen.getByRole('radio', {name: 'Moonshot Kimi', checked: true})).toBeTruthy();
    expect(keyInput().value).toBe('');
  });
});
