// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { StatsPage } from './StatsPage';

const MOCK_STATS = {
  schema: 'dota2.ai/usage-stats@1',
  generated_at: '2026-12-10T07:00:00.000Z',
  storage: 'gcs',
  window_days: 30,
  tracking_since: '2026-12-01',
  summary: {
    today_dau: 42,
    today_visits: 180,
    today_uses: 95,
    wau_7d: 210,
    window_unique_users: 512,
    window_visits: 4200,
    window_uses: 1850,
    window_reviews: 620,
    window_chats: 540,
    window_parses: 310,
  },
  channels: [
    { channel: 'web', today_dau: 25, today_uses: 50, today_visits: 170, window_users: 350, window_uses: 1000, window_visits: 4000, share_pct: 54.1, actions: { reviews: 320, chats: 300, parses: 200, lookups: 180 } },
    { channel: 'byok', today_dau: 4, today_uses: 10, today_visits: 0, window_users: 40, window_uses: 220, window_visits: 0, share_pct: 11.9, actions: { reviews: 120, chats: 80, parses: 0, lookups: 20 } },
    { channel: 'dsh', today_dau: 8, today_uses: 20, today_visits: 10, window_users: 70, window_uses: 350, window_visits: 200, share_pct: 18.9, actions: { reviews: 150, chats: 120, parses: 60, lookups: 20 } },
    { channel: 'grok', today_dau: 2, today_uses: 5, today_visits: 0, window_users: 18, window_uses: 90, window_visits: 0, share_pct: 4.9, actions: { reviews: 40, chats: 30, parses: 10, lookups: 10 } },
    { channel: 'remote_mcp', today_dau: 2, today_uses: 6, today_visits: 0, window_users: 22, window_uses: 110, window_visits: 0, share_pct: 5.9, actions: { reviews: 30, chats: 25, parses: 20, lookups: 35 } },
    { channel: 'local_mcp', today_dau: 1, today_uses: 3, today_visits: 0, window_users: 10, window_uses: 50, window_visits: 0, share_pct: 2.7, actions: { reviews: 0, chats: 10, parses: 10, lookups: 30 } },
    { channel: 'cli', today_dau: 1, today_uses: 4, today_visits: 0, window_users: 12, window_uses: 70, window_visits: 0, share_pct: 3.8, actions: { reviews: 0, chats: 5, parses: 10, lookups: 55 } },
    { channel: 'http_api', today_dau: 1, today_uses: 2, today_visits: 0, window_users: 8, window_uses: 50, window_visits: 0, share_pct: 2.7, actions: { reviews: 0, chats: 0, parses: 10, lookups: 40 } },
  ],
  daily: [
    {
      day: '2026-12-09',
      dau: 38,
      visits: 155,
      uses: 80,
      reviews: 25,
      chats: 22,
      by_channel: {
        web: { dau: 22, uses: 45, visits: 147 },
        byok: { dau: 3, uses: 8, visits: 0 },
        dsh: { dau: 7, uses: 16, visits: 8 },
        grok: { dau: 1, uses: 4, visits: 0 },
        remote_mcp: { dau: 2, uses: 5, visits: 0 },
        local_mcp: { dau: 1, uses: 2, visits: 0 },
        cli: { dau: 2, uses: 3, visits: 0 },
        http_api: { dau: 1, uses: 1, visits: 0 },
      },
    },
    {
      day: '2026-12-10',
      dau: 42,
      visits: 180,
      uses: 95,
      reviews: 31,
      chats: 28,
      by_channel: {
        web: { dau: 25, uses: 50, visits: 170 },
        byok: { dau: 4, uses: 10, visits: 0 },
        dsh: { dau: 8, uses: 20, visits: 10 },
        grok: { dau: 2, uses: 5, visits: 0 },
        remote_mcp: { dau: 2, uses: 6, visits: 0 },
        local_mcp: { dau: 1, uses: 3, visits: 0 },
        cli: { dau: 1, uses: 4, visits: 0 },
        http_api: { dau: 1, uses: 2, visits: 0 },
      },
    },
  ],
  pages: { home: 1800, match: 1500, player: 450, patch: 250, pve: 333, developers: 100, community: 70, stats: 30, other: 0 },
  sources: { nga: 140, bili: 85 },
  funnel: { match_opened: 1500, review_requested: 620, review_refused: 210, review_ready: 540, chat_asked: 300, report_shared: 95, return_visit: 130 },
  funnel_users: {
    since: '2026-12-18',
    days_known: 12,
    days_unknown: 0,
    counts: { match_opened: 473, review_requested: 271, review_refused: 47, review_ready: 222, chat_asked: 75, report_shared: 14, return_visit: 84 },
  },
};

describe('StatsPage (/stats)', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('renders KPIs, all 8 usage channels, trend toggles, and requests updated windows', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      const m = /days=(\d+)/.exec(url);
      const d = m ? Number(m[1]) : 30;
      return new Response(JSON.stringify({ ...MOCK_STATS, window_days: d }), { status: 200 });
    }));

    render(
      <MemoryRouter initialEntries={['/stats?lang=en']}>
        <I18nProvider>
          <StatsPage />
        </I18nProvider>
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText('512')).toBeTruthy());
    expect(screen.getByText('4,200')).toBeTruthy();
    expect(screen.getByText('1,850')).toBeTruthy();
    expect(screen.getByText('GCS Persistent')).toBeTruthy();

    // All 8 usage channels are displayed
    for (const label of ['Web (Free)', 'Web BYOK', 'DSH Desktop', 'Grok Bot', 'Remote MCP', 'Local MCP', 'CLI', 'HTTP API']) {
      expect(screen.getAllByText(label).length).toBeGreaterThanOrEqual(1);
    }

    // Switch trend metric to DAU and Visits
    fireEvent.click(screen.getByRole('button', { name: 'DAU' }));
    expect(screen.getByRole('button', { name: 'DAU' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Visits (PV)' }));
    expect(screen.getByRole('button', { name: 'Visits (PV)' }).getAttribute('aria-pressed')).toBe('true');

    // Switch window to 7D and verify API call
    fireEvent.click(screen.getByRole('button', { name: '7D' }));
    await waitFor(() => expect(calls).toContain('/api/stats?days=7'));
  });

  it('shows each funnel step by distinct browsers with how often it happened beside it, and the event page by name', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(MOCK_STATS)));
    const { container } = render(<MemoryRouter initialEntries={['/stats?lang=en']}>
      <I18nProvider><StatsPage /></I18nProvider>
    </MemoryRouter>);
    await screen.findByText('512');
    const step = (key: string) => container.querySelector(`.st-funnel-step[data-step="${key}"]`) as HTMLElement;
    expect(step('review_requested').querySelector('strong')?.textContent).toBe('271');
    expect(step('review_requested').querySelector('small')?.textContent).toBe('620 times');
    expect(step('review_refused').querySelector('strong')?.textContent).toBe('47');
    expect(step('return_visit').querySelector('strong')?.textContent).toBe('84');
    expect(container.querySelectorAll('.st-funnel-step')).toHaveLength(7);
    expect(container.querySelector('.st-funnel-note')?.textContent).toContain('distinct browsers since 2026-12-18');
    expect(screen.getByText('Midway (/pve)')).toBeTruthy();
  });

  it('shows how often each step happened, and says so, while distinct browsers are not known', async () => {
    // An answer with no sketches yet (null), and one from a server that does not send the new steps at all.
    for (const answer of [
      { ...MOCK_STATS, funnel_users: null },
      { ...MOCK_STATS, funnel_users: undefined, funnel: { match_opened: 1500, review_requested: 620, review_ready: 540, chat_asked: 300, report_shared: 95 } },
    ]) {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(answer)));
      const { container, unmount } = render(<MemoryRouter initialEntries={['/stats?lang=en']}>
        <I18nProvider><StatsPage /></I18nProvider>
      </MemoryRouter>);
      await screen.findByText('512');
      const requested = container.querySelector('.st-funnel-step[data-step="review_requested"]') as HTMLElement;
      expect(requested.querySelector('strong')?.textContent).toBe('620');
      expect(requested.querySelector('small')).toBeNull();
      expect(container.querySelector('.st-funnel-note')?.textContent).toContain('not of people');
      // A step the server does not count is left out, never shown as zero.
      expect(container.querySelectorAll('.st-funnel-step')).toHaveLength(Object.keys(answer.funnel).length);
      unmount();
    }
  });

  it('leaves out a step and a page that no day of the window counted, instead of showing zero', async () => {
    // What the server answers until the first day recorded whole: the two newer steps and the event page are null.
    const answer = {
      ...MOCK_STATS,
      funnel_users: null,
      funnel: { ...MOCK_STATS.funnel, review_refused: null, return_visit: null },
      pages: { ...MOCK_STATS.pages, pve: null },
    };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(answer)));
    const { container } = render(<MemoryRouter initialEntries={['/stats?lang=en']}>
      <I18nProvider><StatsPage /></I18nProvider>
    </MemoryRouter>);
    await screen.findByText('512');
    expect([...container.querySelectorAll('.st-funnel-step')].map((el) => el.getAttribute('data-step'))).toEqual(['match_opened', 'review_requested', 'review_ready', 'chat_asked', 'report_shared']);
    expect(container.querySelector('.st-funnel-step[data-step="review_refused"]')).toBeNull();
    expect(screen.queryByText('Midway (/pve)')).toBeNull();
    // The pages that were counted are still listed.
    expect(container.querySelectorAll('.st-rank-list')[0].textContent).toContain('1,800');
  });

  it('scrubs dates without a pointer, skips a missing value in the chart and distinguishes absent counts from zero', async () => {
    const { daily } = MOCK_STATS;
    const response = {
      ...MOCK_STATS,
      daily: [
        { ...daily[0], day: '2026-12-08', dau: 0 },
        { ...daily[0], dau: null },
        daily[1],
      ],
      pages: { home: null, match: null },
    };
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(response))
      .mockResolvedValueOnce(Response.json({ ...response, pages: { home: 0, match: null } })));
    const { container } = render(<MemoryRouter initialEntries={['/stats?lang=en']}>
      <I18nProvider><StatsPage /></I18nProvider>
    </MemoryRouter>);
    const slider = await screen.findByRole('slider');
    expect(screen.getByText('No page counts recorded for this period.')).toBeTruthy();
    expect(slider.getAttribute('aria-valuetext')).toBe('2026-12-10');
    fireEvent.click(screen.getByRole('button', { name: 'DAU' }));
    fireEvent.click(screen.getByRole('button', { name: 'Previous day' }));
    expect(slider.getAttribute('aria-valuetext')).toBe('2026-12-09');
    const value = () => container.querySelector('.st-chart-readout > span:first-of-type strong')?.textContent;
    expect(value()).toBe('—');
    expect(container.querySelectorAll('svg.st-chart-svg circle')).toHaveLength(2);
    const path = container.querySelector('svg.st-chart-svg path[fill="none"]')!.getAttribute('d')!;
    expect(path.match(/M/g)).toHaveLength(2);
    expect(path).not.toMatch(/NaN|L/);
    fireEvent.change(slider, { target: { value: '0' } });
    expect(value()).toBe('0');
    expect((screen.getByRole('button', { name: 'Previous day' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '7D' }));
    await screen.findByText('512');
    expect(container.querySelector('.st-rank-list .st-rank-val')?.textContent).toBe('0');
    expect(screen.queryByText('No page counts recorded for this period.')).toBeNull();
  });

  it('shows a failed window change instead of presenting the previous totals, and retries', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json(MOCK_STATS))
      .mockResolvedValueOnce(Response.json({ code: 'unavailable' }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ ...MOCK_STATS, window_days: 7 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<MemoryRouter initialEntries={['/stats?lang=en']}>
      <I18nProvider><StatsPage /></I18nProvider>
    </MemoryRouter>);
    await screen.findByText('512');
    fireEvent.click(screen.getByRole('button', { name: '7D' }));
    await screen.findByRole('alert');
    expect(screen.queryByText('512')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await screen.findByText('512');
    expect(fetchMock.mock.calls.at(-1)?.[0]).toBe('/api/stats?days=7');
  });
});
