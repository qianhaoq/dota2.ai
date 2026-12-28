// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { AppRoutes } from './App';
import { I18nProvider } from './v2/i18n/I18nProvider';
import { configureDota2AiRuntime } from './runtime/dota2aiRuntime';

// Pages fetch on mount; route tests only care where the router lands.
const fetchMock = vi.fn(() => Promise.reject(new Error('no network in route tests')));

const Where: React.FC = () => {
  const l = useLocation();
  return <output data-testid="where">{`${l.pathname}${l.search}${l.hash}`}</output>;
};

const NavControls: React.FC = () => {
  const navigate = useNavigate();
  return (
    <div>
      <button type="button" onClick={() => navigate('/p/123456?lang=en')}>go-player</button>
      <button type="button" onClick={() => navigate('/p/123456?lang=zh', { replace: true })}>replace-lang</button>
      <button type="button" onClick={() => navigate('/r/9100904020#review-whole')}>go-hash</button>
      <button type="button" onClick={() => navigate('?hero=axe&lang=en')}>pick-axe</button>
      <button type="button" onClick={() => navigate('?hero=axe&lang=zh')}>change-language</button>
      <button type="button" onClick={() => navigate('?hero=axe&mode=team')}>team</button>
      <button type="button" onClick={() => navigate(-1)}>go-back</button>
    </div>
  );
};

function renderRoute(entry: string, opts: { withControls?: boolean; dshHost?: boolean } = {}) {
  const inner = (
    <MemoryRouter initialEntries={[entry]}>
      <I18nProvider>
        <Where />
        {opts.withControls && <NavControls />}
        <AppRoutes />
      </I18nProvider>
    </MemoryRouter>
  );
  return render(opts.dshHost ? <div className="dota2ai-dsh-host">{inner}</div> : inner);
}

describe('App routes', () => {
  let scrollToSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.lang = 'en';
    vi.stubGlobal('fetch', fetchMock);
    scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  });
  afterEach(() => {
    cleanup();
    scrollToSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it('/ shows the coach home', () => {
    renderRoute('/');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('How do we win this game?');
    expect(screen.getByPlaceholderText('Match ID or OpenDota / Dotabuff / STRATZ link')).toBeTruthy();
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Review' })).toBeTruthy();
    const example=screen.getByRole('button', { name: '9100904020' });
    expect(example.getAttribute('type')).toBe('button');
    expect(example.hasAttribute('disabled')).toBe(false);
    expect(document.querySelector('meta[name="robots"]')).toBeNull();
  });

  // Retired pages are gone: every path but /, /r/:id and /p/:id goes home (keeping ?lang).
  it.each([
    ['/new', '/'],
    ['/new/anything?lang=zh', '/?lang=zh'],
    ['/legacy', '/'],
    ['/legacy/tools?lang=en', '/?lang=en'],
    ['/m', '/'],
    ['/m/9091400302?hero=pudge&lang=zh', '/?lang=zh'],
    ['/anything/else', '/'],
  ])('%s goes to %s', async (from, to) => {
    renderRoute(from);
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(to));
  });

  it('unknown routes fall back to the coach home', () => {
    renderRoute('/totally/unknown');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('How do we win this game?');
    expect(screen.queryByTestId('legacy-shell')).toBeNull();
  });

  it('/r/:matchId resolves the lazy match review page route', async () => {
    renderRoute('/r/9100904020?lang=en');
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/r/9100904020?lang=en');
      expect(screen.queryByText('Loading review…')).toBeNull();
      expect(document.querySelector('main')).not.toBeNull();
    });
  });

  it('/community and /stats resolve their lazy routes without falling back home', async () => {
    renderRoute('/community?lang=en');
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/community?lang=en');
      expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Community Discussions');
    });
    cleanup();

    renderRoute('/stats?lang=en');
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe('/stats?lang=en');
      expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Usage & Traffic Monitor');
    });
  });

  it('ScrollManager resets window scroll on pathname PUSH, skips search-only REPLACE, hash jumps, and POP', async () => {
    renderRoute('/', { withControls: true });
    expect(scrollToSpy).not.toHaveBeenCalled();

    // Forward pathname PUSH scrolls to top.
    fireEvent.click(screen.getByRole('button', { name: 'go-player' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/p/123456?lang=en'));
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenLastCalledWith(0, 0);

    // Search-only REPLACE (?lang=zh) does NOT reset scroll.
    scrollToSpy.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'replace-lang' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/p/123456?lang=zh'));
    expect(scrollToSpy).not.toHaveBeenCalled();

    // Navigation with #hash does NOT reset scroll.
    fireEvent.click(screen.getByRole('button', { name: 'go-hash' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/r/9100904020#review-whole'));
    expect(scrollToSpy).not.toHaveBeenCalled();

    // Back navigation (POP) preserves browser scroll restoration.
    fireEvent.click(screen.getByRole('button', { name: 'go-back' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/p/123456?lang=zh'));
    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it('starts a chosen perspective at the top, keeping language-only navigation and Back in place', async () => {
    renderRoute('/r/9100904020?lang=en', { withControls: true });
    fireEvent.click(screen.getByRole('button', { name: 'pick-axe' }));
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith(0, 0);
    fireEvent.click(screen.getByRole('button', { name: 'change-language' }));
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'team' }));
    expect(scrollToSpy).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'go-back' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/r/9100904020?hero=axe&lang=zh'));
    expect(scrollToSpy).toHaveBeenCalledTimes(2);
  });

  it('ScrollManager resets .dota2ai-dsh-host > .cx scrollTop instead of window in DSH surface', async () => {
    const restore = configureDota2AiRuntime({ surface: 'dsh' });
    try {
      const { container } = renderRoute('/', { withControls: true, dshHost: true });
      const scroller = container.querySelector<HTMLElement>('.dota2ai-dsh-host > .cx');
      expect(scroller).not.toBeNull();
      scroller!.scrollTop = 420;

      fireEvent.click(screen.getByRole('button', { name: 'go-player' }));
      await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/p/123456?lang=en'));
      expect(container.querySelector<HTMLElement>('.dota2ai-dsh-host > .cx')?.scrollTop).toBe(0);
      expect(scrollToSpy).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});
