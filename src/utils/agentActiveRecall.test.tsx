// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { parseReviewPostBody, parseReviewQuery } from '../../lib/agent/httpContract.js';
import { AgentMatchPage } from '../agent/AgentMatchPage';
import { ShareBar, shareLinks } from '../agent/ShareBar';
import { WaitFacts } from '../agent/WaitFacts';
import { clearAgentCaches } from '../agent/api';

const ui = vi.hoisted(() => ({ lang: 'en' }));
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: ui.lang, setLang: () => {} }) }));

afterEach(() => {
  ui.lang = 'en';
  cleanup();
  clearAgentCaches();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('v149: plan & focus_fight removed cleanly (legacy params silently ignored) and enriched WaitFacts dashboard', () => {
  it('silently ignores legacy plan and focus_fight query/body params in httpContract without 400 and omits them from shareLinks', () => {
    const okQ = parseReviewQuery(null, { hero: 'axe', lang: 'zh', plan: 'push', focus_fight: 'fight:2' });
    expect(okQ).toEqual({ hero: 'axe', lang: 'zh', model: null });
    const badLegacyQ = parseReviewQuery(null, { hero: 'axe', plan: 'invalid_plan', focus_fight: 'fight:0' });
    expect(badLegacyQ).toEqual({ hero: 'axe', lang: 'en', model: null });

    const okB = parseReviewPostBody(null, { hero: 'axe', plan: 'invalid_plan', focus_fight: 'not_a_fight' });
    expect(okB).toEqual({ hero: 'axe', lang: 'en', model: null, refresh: false });

    const links = shareLinks('https://dota2.ai', '999010', 'axe', 'zh', null);
    expect(links.self).not.toContain('plan=');
    expect(links.self).not.toContain('focus_fight');
    expect(ShareBar).toBeTypeOf('function');
  });

  it('starts review directly without pre-review plan/fight quizzes and ignores legacy ?plan= & ?focus_fight= URL params', async () => {
    const heroes = [{ hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' }];
    const posted: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/review') && init?.method === 'POST') {
        posted.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ status: 'running', steps: [] }), { status: 202, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/review?')) return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/api/agent/999010')) return new Response(JSON.stringify({ trace: true, model_configured: true, can_parse: true, heroes }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    // 1. Default match URL: zero pre-review plan or turning-point fight questionnaires; direct one-click start.
    const first = render(
      <MemoryRouter initialEntries={['/r/999010?hero=axe&lang=en']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );

    const startBtn = await screen.findByRole('button', { name: 'Review my game' });
    expect(screen.queryByRole('button', { name: 'Lanes into towers' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Tag as turning point/ })).toBeNull();
    expect(document.querySelector('.ag-recall')).toBeNull();

    fireEvent.click(startBtn);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ hero: 'axe', lang: 'en' });
    first.unmount();

    // 2. Legacy shared link with ?plan= & ?focus_fight= loads cleanly and starts canonical review without legacy keys.
    render(
      <MemoryRouter initialEntries={['/r/999010?hero=axe&lang=en&plan=push&focus_fight=fight:1']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );

    const legacyStartBtn = await screen.findByRole('button', { name: 'Review my game' });
    fireEvent.click(legacyStartBtn);
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toEqual({ hero: 'axe', lang: 'en' });
  });

  it('renders 10:00 lane snapshot, post-10m idle time, and observer median lifespan in WaitFacts while hiding null metrics', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('ref=lane%3Aaxe')) {
        return new Response(JSON.stringify({
          status: 'ok', ref: 'lane:axe', kind: 'lane', names: {},
          record: { lane: 'top', last_hits_at_10_00: { axe: 52 }, denies_at_10_00: { axe: 7 }, gold_at_10_00: { axe: 3950 }, lane_result: 'won big' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('ref=farm%3Aaxe')) {
        return new Response(JSON.stringify({
          status: 'ok', ref: 'farm:axe', kind: 'farm', names: {},
          record: { my_idle_stretches_after_10_00: { total_seconds: 95, stretches_count: 2 } },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('ref=wards%3Aaxe')) {
        return new Response(JSON.stringify({
          status: 'ok', ref: 'wards:axe', kind: 'wards', names: {},
          record: { read: true, my_observer_median_lifespan_s: null, my_team_observer_median_lifespan_s: 210, my_observers_short_lived_under_90s: null },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    render(<WaitFacts matchId="999010" hero="axe" lang="en" />);
    expect(await screen.findByText(/Top lane · CS 52\/7 · 3,950g · won big/)).toBeTruthy();
    expect(await screen.findByText(/95s · 2 stretches/)).toBeTruthy();
    expect(await screen.findByText('Team obs median')).toBeTruthy();
    expect(screen.getByText('210s')).toBeTruthy();
  });
});
