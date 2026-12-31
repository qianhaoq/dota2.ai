// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { markMatchReviewed } from '../user/userStore';
import { getActiveCoachId, pinCoachDrill } from './coachStore';
import { GameLookup } from './GameLookup';
import { QuickJump } from './QuickJump';
import { ReturnToReview } from './ReturnToReview';
import { Shell } from './Shell';

vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: 'en', setLang: () => {} }) }));

function RouteProbe() {
  const { pathname, search } = useLocation();
  return <output data-testid="route">{pathname + search}</output>;
}
const mount = (ui = <GameLookup />) => render(<MemoryRouter>{ui}<RouteProbe /></MemoryRouter>);
const route = () => screen.getByTestId('route').textContent;
const enter = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } });
const button = (name: string) => screen.getByRole('button', { name });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('finding a match or a player', () => {
  it('can attach a private question before opening the desk, without assuming the target is my hero',()=>{
    mount();
    enter('9100904020');
    fireEvent.click(button('Add a question'));
    const box=screen.getByRole('textbox',{name:'Add a question'});
    fireEvent.change(box,{target:{value:'Should I save Roar for Phantom Assassin at 30:32?'}});
    expect(screen.getByText('30:32')).toBeTruthy();
    fireEvent.submit(box.closest('form')!);
    expect(route()).toBe('/r/9100904020?lang=en');
    expect(JSON.stringify({...localStorage})).not.toContain('Roar');
  });

  it('preserves a chosen seat and a pasted frame when the question has another clock',()=>{
    mount();
    enter('https://dota2.ai/r/9100904020?hero=axe&t=1825&frame=clock');
    fireEvent.click(button('Add a question'));
    const box=screen.getByRole('textbox',{name:'Add a question'});
    fireEvent.change(box,{target:{value:'I played Beastmaster. At 30:32, should I have saved Roar?'}});
    fireEvent.submit(box.closest('form')!);
    expect(route()).toBe('/r/9100904020?lang=en&hero=beastmaster&t=1825&frame=clock');
  });

  it('discards a question when its match is replaced, the user removes it or switches to account lookup',()=>{
    mount();
    const field=screen.getByRole('textbox');
    const add=()=>{
      fireEvent.click(button('Add a question'));
      const box=screen.getByRole('textbox',{name:'Add a question'});
      expect((box as HTMLTextAreaElement).value).toBe('');
      fireEvent.change(box,{target:{value:'I played Beastmaster, should I push?'}});
    };
    enter('9100904020');add();
    fireEvent.change(field,{target:{value:'9080127650'}});add();
    fireEvent.click(button('Remove question'));add();
    fireEvent.click(screen.getByRole('radio',{name:'Friend code'}));
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    fireEvent.click(screen.getByRole('radio',{name:'Match'}));
    fireEvent.submit(field.closest('form')!);
    expect(route()).toBe('/r/9080127650?lang=en');
  });

  it('opens the available full replay directly without a new review intent', () => {
    mount();
    fireEvent.click(button('9100904020'));
    expect(route()).toBe('/r/9100904020?hero=beastmaster&lang=en');
  });

  it('copies the selected frame but leaves question text and provider options out of the route', () => {
    mount();
    enter('dota2.ai/r/9100904020?hero=axe&t=1647.4&model=unrelated I played Beastmaster, should we go?');
    fireEvent.submit(screen.getByRole('textbox').closest('form')!);
    expect(route()).toBe('/r/9100904020?lang=en&hero=beastmaster&t=1647.4');
  });

  it('keeps ambiguous digits when switching to a friend code and opens the player without a lookup request', () => {
    const lookup = vi.fn();
    vi.stubGlobal('fetch', lookup);
    mount();
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
    enter('86745912');
    expect(screen.getByText('Detected match #86745912')).toBeTruthy();
    fireEvent.click(button('Use as a friend code'));
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('86745912');
    fireEvent.click(button('Where do I find it?'));
    expect(screen.getByText(/does not link/)).toBeTruthy();
    fireEvent.click(button('Show my games'));
    expect(route()).toBe('/p/86745912?lang=en');
    expect(lookup).not.toHaveBeenCalled();
  });

  it('moves one tab stop through modes, focuses errors and accepts a corrected match link', () => {
    mount();
    const match = screen.getByRole('radio', { name: 'Match' });
    const player = screen.getByRole('radio', { name: 'Friend code' });
    fireEvent.keyDown(match, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(player);
    expect(player.getAttribute('aria-checked')).toBe('true');
    expect(match.tabIndex).toBe(-1);
    fireEvent.keyDown(player, { key: 'Home' });
    expect(document.activeElement).toBe(match);
    enter('??');
    fireEvent.click(button('Review'));
    expect(screen.getByRole('alert').textContent).toContain('match ID');
    expect(document.activeElement).toBe(screen.getByRole('textbox'));
    enter('https://www.opendota.com/matches/9100904020');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(button('Review'));
    expect(route()).toBe('/r/9100904020?lang=en');
  });

  it.each(['edit', 'switch', 'dismiss', 'unmount'])('ignores a late Steam response after %s', async action => {
    let finish!: (response: Response) => void;
    const lookup = vi.fn((_url: unknown, _opts: RequestInit) =>
      new Promise<Response>(resolve => { finish = resolve; }));
    vi.stubGlobal('fetch', lookup);
    const palette = action === 'dismiss';
    const view = mount(palette ? <QuickJump /> : <GameLookup compact />);
    if (palette) fireEvent.click(button('Jump to match or player'));
    enter('https://steamcommunity.com/id/some-name');
    const form = screen.getByRole('textbox').closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(lookup).toHaveBeenCalledTimes(1);
    const signal = lookup.mock.calls[0][1].signal!;
    expect(signal.aborted).toBe(false);
    if (action === 'edit') enter('9100904020');
    if (action === 'switch') fireEvent.click(screen.getByRole('radio', { name: 'Friend code' }));
    if (palette) fireEvent.keyDown(window, { key: 'Escape' });
    if (action === 'unmount') view.unmount();
    expect(signal.aborted).toBe(true);
    await act(async () => { finish(Response.json({ account_id: 86745912 })); });
    if (action !== 'unmount') expect(route()).toBe('/');
    if (palette) expect(screen.queryByRole('dialog')).toBeNull();
    if (action === 'edit') {
      fireEvent.click(button('Review'));
      expect(route()).toBe('/r/9100904020?lang=en');
    }
  });

  it('does not steal focus after a fast keyboard switch in the jump dialog', () => {
    vi.useFakeTimers();
    mount(<QuickJump />);
    fireEvent.click(button('Jump to match or player'));
    const match = screen.getByRole('tab', { name: 'Match ID / URL' });
    match.focus();
    fireEvent.keyDown(match, { key: 'ArrowRight' });
    act(() => { vi.advanceTimersByTime(100); });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Steam friend code' }));
  });

  it('closes the secondary navigation on Escape and restores focus', () => {
    mount(<Shell isHome><p>Landing</p></Shell>);
    const more = button('More');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    const panel = document.getElementById(more.getAttribute('aria-controls')!)!;
    const link = panel.querySelector<HTMLAnchorElement>('a[href^="/developers"]')!;
    link.focus();
    fireEvent.keyDown(link, { key: 'Escape' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(more);
  });

  it('shows the last three reviews with their perspective and clears only the pinned reminder', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const id = '9100904020';
    for (let i = 3; i >= 0; i--) markMatchReviewed(Number(id) - i, { hero: 'beastmaster', now: Date.now() - i * 1000 });
    pinCoachDrill({ matchId: id, hero: 'beastmaster', coachId: getActiveCoachId(), title: 'Practice example', when: 'Before', do: 'Check' });
    mount(<ReturnToReview />);
    expect(screen.getAllByRole('link', { name: /^#\d+$/ }).map(a => a.textContent))
      .toEqual(['#9100904020', '#9100904019', '#9100904018']);
    expect(screen.getByText('Practice example')).toBeTruthy();
    fireEvent.click(button('Clear'));
    expect(screen.queryByText('Practice example')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: '#' + id }));
    expect(route()).toBe('/r/9100904020?hero=beastmaster&lang=en');
    expect(fetch).not.toHaveBeenCalled();
  });
});
