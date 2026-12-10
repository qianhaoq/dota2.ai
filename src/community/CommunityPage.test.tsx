// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { CommunityPage } from './CommunityPage';

function renderCommunity(entry = '/community?lang=en') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <I18nProvider>
        <Routes>
          <Route path="/community" element={<CommunityPage />} />
          <Route path="/community/:topicId" element={<CommunityPage />} />
          <Route path="/r/:matchId" element={<div data-testid="match-route">Match Page</div>} />
        </Routes>
      </I18nProvider>
    </MemoryRouter>,
  );
}

describe('CommunityPage (/community & /community/:topicId)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lists topics, creates a new topic with match link, and opens the thread detail view', async () => {
    const createdTopic = {
      schema: 'dota2.ai/discussion@1',
      id: 'm1abc-deadbeef',
      category: 'replay',
      title: 'Match 9091400302 Beastmaster BKB timing',
      body: 'Should I finish BKB before Blink in this draft?',
      author: 'OfflaneMain',
      lang: 'en',
      matchId: '9091400302',
      hero: 'beastmaster',
      createdAt: '2026-12-10T06:00:00.000Z',
      updatedAt: '2026-12-10T06:00:00.000Z',
      likes: 0,
      replies: [],
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.startsWith('/api/discussions') && !url.includes('m1abc-deadbeef') && method === 'GET') {
        return new Response(JSON.stringify({
          schema: 'dota2.ai/discussions-list@1',
          storage: 'file',
          total: 1,
          counts: { all: 1, replay: 1, strategy: 0, feedback: 0, tools: 0 },
          items: [{
            id: 'm0xyz-12345678',
            category: 'replay',
            title: 'Existing replay thread',
            excerpt: 'Check out my Roshan fight at 28m.',
            author: null,
            lang: 'en',
            matchId: '9100904020',
            hero: 'beastmaster',
            createdAt: '2026-12-10T05:00:00.000Z',
            updatedAt: '2026-12-10T05:00:00.000Z',
            replyCount: 2,
            likes: 3,
          }],
        }), { status: 200 });
      }
      if (url === '/api/discussions' && method === 'POST') {
        return new Response(JSON.stringify({ status: 'ok', topic: createdTopic }), { status: 201 });
      }
      if (url === '/api/discussions/m1abc-deadbeef' && method === 'GET') {
        return new Response(JSON.stringify({ schema: 'dota2.ai/discussion@1', storage: 'file', topic: createdTopic }), { status: 200 });
      }
      if (url === '/api/discussions/m1abc-deadbeef/replies' && method === 'POST') {
        return new Response(JSON.stringify({
          status: 'ok',
          reply: {
            id: 'r1-11223344',
            author: 'CoachHelper',
            body: 'Yes, grab BKB right after Helm!',
            lang: 'en',
            createdAt: '2026-12-10T06:05:00.000Z',
          },
          replyCount: 1,
          updatedAt: '2026-12-10T06:05:00.000Z',
        }), { status: 201 });
      }
      if (url === '/api/discussions/m1abc-deadbeef/like' && method === 'POST') {
        return new Response(JSON.stringify({ status: 'ok', likes: 1 }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderCommunity('/community?lang=en');

    await waitFor(() => expect(screen.getByText('Existing replay thread')).toBeTruthy());
    expect(screen.getByText('#9100904020 ↗')).toBeTruthy();

    // Open composer and publish a new topic
    fireEvent.click(screen.getByRole('button', { name: /\+ New topic/ }));
    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: createdTopic.title } });
    fireEvent.change(screen.getByLabelText(/Details/), { target: { value: createdTopic.body } });
    fireEvent.change(screen.getByLabelText(/Match ID/), { target: { value: '9091400302' } });
    fireEvent.change(screen.getByLabelText(/Hero/), { target: { value: 'Beastmaster' } });
    fireEvent.change(screen.getByLabelText(/Nickname/), { target: { value: 'OfflaneMain' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish topic' }));

    // Navigates into the thread detail view with match review CTA
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: createdTopic.title })).toBeTruthy());
    expect(screen.getByRole('link', { name: /Open replay review/ }).getAttribute('href')).toContain('/r/9091400302');

    // Like the topic and post a reply
    fireEvent.click(screen.getByRole('button', { name: 'Upvote topic' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Upvote topic' }).getAttribute('aria-pressed')).toBe('true'));

    fireEvent.change(screen.getByPlaceholderText(/Share your take/), { target: { value: 'Yes, grab BKB right after Helm!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));
    await waitFor(() => expect(screen.getByText('Yes, grab BKB right after Helm!')).toBeTruthy());
  });

  it('loads additional pages beyond the first 40 topics and resets offset on category change', async () => {
    const urls: string[] = [];
    const makeItem = (i: number) => ({
      id: `m000${i}-12345678`,
      category: 'strategy',
      title: `Strategy topic #${i}`,
      excerpt: `Excerpt for topic ${i}`,
      author: null,
      lang: 'en',
      matchId: null,
      hero: null,
      createdAt: '2026-12-10T05:00:00.000Z',
      updatedAt: '2026-12-10T05:00:00.000Z',
      replyCount: 0,
      likes: 0,
    });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('offset=40')) {
        return new Response(JSON.stringify({
          schema: 'dota2.ai/discussions-list@1',
          storage: 'file',
          total: 41,
          counts: { all: 41, replay: 0, strategy: 41, feedback: 0, tools: 0 },
          items: [makeItem(41)],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({
        schema: 'dota2.ai/discussions-list@1',
        storage: 'file',
        total: 41,
        counts: { all: 41, replay: 0, strategy: 41, feedback: 0, tools: 0 },
        items: Array.from({ length: 40 }, (_, i) => makeItem(i + 1)),
      }), { status: 200 });
    }));

    renderCommunity('/community?lang=en');
    await waitFor(() => expect(screen.getByText('Strategy topic #1')).toBeTruthy());
    expect(screen.getByText('Showing 40 of 41')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Load more topics' }));
    await waitFor(() => expect(screen.getByText('Strategy topic #41')).toBeTruthy());
    expect(urls.some((u) => u.includes('offset=40'))).toBe(true);

    // Changing category resets to offset=0
    fireEvent.click(screen.getByRole('tab', { name: /Strategy & Meta/ }));
    await waitFor(() => expect(urls[urls.length - 1]).toContain('category=strategy'));
    expect(urls[urls.length - 1]).toContain('offset=0');
  });
});
