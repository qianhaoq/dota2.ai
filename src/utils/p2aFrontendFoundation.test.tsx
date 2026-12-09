// @vitest-environment jsdom
import React from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { AppRoutes } from '../App';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { MiniTacticalDemo } from '../studio/TacticalMapEngine';
import { AgentChatComposer, AgentChatLog } from '../studio/AgentChatEngine';
import { MiniMap } from '../agent/evidence/shared';
import { PatchAdvisor } from '../patch/PatchAdvisor';

const Where: React.FC = () => {
  const l = useLocation();
  return <output data-testid="where">{`${l.pathname}${l.search}${l.hash}`}</output>;
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

describe('P2-A: Frontend route splitting, homepage focus, and shared tactical/chat engines', () => {
  it('resolves lazy /patch and /developers routes cleanly and redirects legacy /#ways-dsh', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })));

    const r1 = render(
      <MemoryRouter initialEntries={['/patch?lang=en']}>
        <I18nProvider>
          <Where />
          <AppRoutes />
        </I18nProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(r1.container.querySelector('.pa')).toBeTruthy());
    expect(screen.getByTestId('where').textContent).toBe('/patch?lang=en');
    r1.unmount();

    const r2 = render(
      <MemoryRouter initialEntries={['/developers?lang=zh']}>
        <I18nProvider>
          <Where />
          <AppRoutes />
        </I18nProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(r2.container.querySelector('section.hm-ways#ways')).toBeTruthy());
    expect(screen.getByTestId('where').textContent).toBe('/developers?lang=zh');
    r2.unmount();
    window.localStorage.clear();

    const r3 = render(
      <MemoryRouter initialEntries={['/#ways-dsh']}>
        <I18nProvider>
          <Where />
          <AppRoutes />
        </I18nProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/developers?lang=en#ways-dsh'));
    r3.unmount();
    window.localStorage.clear();

    const r4 = render(
      <MemoryRouter initialEntries={['/#ways-mcp']}>
        <I18nProvider>
          <Where />
          <AppRoutes />
        </I18nProvider>
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/developers?lang=en#ways-mcp'));
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Agent (MCP)' }).getAttribute('aria-selected')).toBe('true'));
  });

  it('renders interactive 0-network MiniTacticalDemo with beat switching and play toggle', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { container } = render(
      <MemoryRouter>
        <MiniTacticalDemo lang="zh" />
      </MemoryRouter>,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    const tabs = screen.getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');

    fireEvent.click(tabs[1]);
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('.st-demo-bkb')).toBeTruthy();

    const playBtn = screen.getByRole('button', { name: /播放演示/ });
    fireEvent.click(playBtn);
    expect(playBtn.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('link', { name: /9100904020/ }).getAttribute('href')).toBe('/r/9100904020?hero=beastmaster&lang=zh');
    // Verify SVG coordinates are finite numbers (zero NaN attributes).
    expect(container.querySelector('svg')?.innerHTML).not.toContain('NaN');
  });

  it('renders shared AgentChatLog & AgentChatComposer with steps, unverified banner, anchor chip, and Stop control', () => {
    const onSubmit = vi.fn();
    const onStop = vi.fn();
    const onClear = vi.fn();
    render(
      <MemoryRouter>
        <AgentChatLog
          turns={[
            {
              id: 1,
              q: 'What happened at 27:27?',
              a: 'You stunned Phantom Assassin at 27:27.',
              steps: [{ tool: 'fight_report', args: {} }],
              pending: false,
              unverified: ['99:99'],
            },
          ]}
          lang="en"
          copy={{
            you: 'You',
            assistant: 'Coach',
            thinking: 'Thinking…',
            unverified: 'Not verified:',
            stop: 'Stop',
            send: 'Ask',
            placeholder: 'Ask a question…',
            logLabel: 'Chat log',
          }}
          formatStep={(s) => `Step: ${s.tool}`}
        />
        <AgentChatComposer
          value="Check 30:00"
          onChange={() => {}}
          onSubmit={onSubmit}
          onStop={onStop}
          busy={false}
          anchorLabel="About 27:27"
          onClearAnchor={onClear}
          copy={{ placeholder: 'Ask a question…', send: 'Ask', stop: 'Stop' }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText('Step: fight_report')).toBeTruthy();
    expect(screen.getByText(/99:99/)).toBeTruthy();
    expect(screen.getByText('About 27:27')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onClear).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('decouples PosterHome from agent/poster.css and removes dead v2/i18n dict files', () => {
    const posterHomeSrc = readFileSync(resolve(process.cwd(), 'src/coach/PosterHome.tsx'), 'utf8');
    expect(posterHomeSrc).not.toMatch(/import\s+.*PosterHeader/);
    expect(posterHomeSrc).not.toMatch(/import\s+['"].*agent\/poster\.css/);
    const i18nSrc = readFileSync(resolve(process.cwd(), 'src/v2/i18n/I18nProvider.tsx'), 'utf8');
    expect(i18nSrc).not.toContain('./en');
    expect(i18nSrc).not.toContain('./zh');
  });

  it('renders MiniMap with finite SVG coordinates via shared TacticalMapEngine', () => {
    const { container } = render(
      <MiniMap
        heroes={[
          { hero: 'beastmaster', side: 'me', alive: true, x: -3100, y: 2254 },
          { hero: 'phantom_assassin', side: 'enemy', alive: true, x: 1200, y: -800 },
        ]}
        N={(k) => k}
        label="Tactical map"
      />,
    );
    const svg = container.querySelector('svg');
    expect(svg).toBeTruthy();
    expect(svg?.innerHTML).not.toContain('NaN');
  });

  it('round-trips turn_manifest in PatchAdvisor Turn 2+ history', async () => {
    const postedBodies: Array<Record<string, unknown>> = [];
    const sse = (frames: Array<Record<string, unknown>>) => {
      const text = frames.map((d) => `data: ${JSON.stringify(d)}\n\n`).join('');
      const bytes = new TextEncoder().encode(text);
      return new Response(new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(bytes);
          ctrl.close();
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/patch?')) {
        return new Response(JSON.stringify({
          patch: '7.42a',
          major_patch: '7.42',
          released: '2026-11-18',
          notes: 'https://www.dota2.com/patches/7.42a',
          releases: [{ version: '7.42', released: '2026-11-17', url: 'https://www.dota2.com/patches/7.42' }],
          heroes_changed: 40,
          items_changed: 12,
          neutral_items_changed: 5,
          numbers: {
            source: 'STRATZ',
            bracket: 'all',
            numbers_patch: '7.42',
            before_the_patch: { from: '2026-11-10', to: '2026-11-16', days: 7 },
            since_the_patch: { from: '2026-11-18', to: '2026-11-24', days: 7 },
            matches: { before_the_patch: 100000, since_the_patch: 100000 },
          },
          win_rate_rose_most: [],
          win_rate_fell_most: [],
          pick_rate_rose_most: [],
          pick_rate_fell_most: [],
          advisor: true,
          byok_supported: true,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/patch/chat')) {
        postedBodies.push(JSON.parse(String(init?.body ?? '{}')));
        const turnNo = postedBodies.length;
        return sse([
          { delta: `Answer ${turnNo}` },
          { text: `Answer ${turnNo}`, unverified: [], turn_manifest: `signed-manifest-turn-${turnNo}` },
          { done: true },
        ]);
      }
      return new Response('{}', { status: 404 });
    }));

    render(<PatchAdvisor lang="en" version="7.42a" notesUrl="https://www.dota2.com/patches/7.42a" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ask your own question…' })).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Ask your own question…' }));
    const input = screen.getByRole('textbox', { name: 'Ask the advisor' });
    fireEvent.change(input, { target: { value: 'Turn 1?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(screen.getByText('Answer 1')).toBeTruthy());

    fireEvent.change(input, { target: { value: 'Turn 2?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(screen.getByText('Answer 2')).toBeTruthy());

    expect(postedBodies).toHaveLength(2);
    expect(postedBodies[1].history).toEqual([
      { q: 'Turn 1?', a: 'Answer 1', clean: true, turn_manifest: 'signed-manifest-turn-1' },
    ]);
  });
});
