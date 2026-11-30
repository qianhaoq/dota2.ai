// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { focusFightKey } from '../../lib/agent/plans.js';
import { parseReviewPostBody, parseReviewQuery } from '../../lib/agent/httpContract.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import { runDeepReview } from '../../lib/agent/deepReview.js';
import { AgentMatchPage } from '../agent/AgentMatchPage';
import { ShareBar, shareLinks } from '../agent/ShareBar';
import { WaitFacts } from '../agent/WaitFacts';
import { clearAgentCaches } from '../agent/api';

const ui = vi.hoisted(() => ({ lang: 'en' }));
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: ui.lang, setLang: () => {} }) }));

const heroState = (t: number, hero: string, team: number, slot: number, extra: any = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: slot,
  x: 0,
  y: 0,
  hp: 800,
  max_hp: 1000,
  mana: 400,
  level: 14,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

function buildOneFightTrace() {
  const b = createTraceBuilder();
  for (let t = 890; t <= 920; t += 1) {
    b.addState(heroState(t, 'axe', 2, 0, { x: 0, y: 0 }));
    b.addState(heroState(t, 'lion', 2, 1, { x: 200, y: 0 }));
    b.addState(heroState(t, 'lina', 3, 5, { x: 100, y: 0, life_state: t >= 905 ? 2 : 0 }));
    b.addState(heroState(t, 'zuus', 3, 6, { x: 120, y: 0, life_state: t >= 907 ? 2 : 0 }));
    b.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 140, y: 0, life_state: t >= 909 ? 2 : 0 }));
  }
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 2);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 3);
  return b.finish({ match_id: 999010 });
}

afterEach(() => {
  ui.lang = 'en';
  cleanup();
  clearAgentCaches();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('PR-10: Active Recall contract, validation, and runDeepReview injection', () => {
  it('validates focus_fight strictly in plans.js and httpContract.js', () => {
    expect(focusFightKey('fight:1')).toBe('fight:1');
    expect(focusFightKey('fight:12')).toBe('fight:12');
    expect(focusFightKey('fight:0')).toBeNull();
    expect(focusFightKey('fight:1000')).toBeNull();
    expect(focusFightKey('deaths:axe')).toBeNull();

    const okQ = parseReviewQuery(null, { hero: 'axe', lang: 'zh', focus_fight: 'fight:2' });
    expect(okQ).toEqual({ hero: 'axe', lang: 'zh', plan: null, model: null, focusFight: 'fight:2' });
    const badQ = parseReviewQuery(null, { hero: 'axe', focus_fight: 'fight:0' });
    expect(badQ.error?.status).toBe(400);
    expect(badQ.error?.body.code).toBe('invalid_focus_fight');

    const badB = parseReviewPostBody(null, { hero: 'axe', focus_fight: 'not_a_fight' });
    expect(badB.error?.status).toBe(400);
    expect(badB.error?.body.code).toBe('invalid_focus_fight');

    expect(shareLinks('https://dota2.ai', '999010', 'axe', 'zh', 'push', null, 'fight:1').self).toContain('focus_fight=fight%3A1');
    expect(shareLinks('https://dota2.ai', '999010', 'axe', 'zh', 'push', null, null).self).not.toContain('focus_fight');
    expect(ShareBar).toBeTypeOf('function');
  });

  it('rejects out-of-range focus_fight in AgentService and isolates cache keys by focus_fight', async () => {
    const trace = buildOneFightTrace();
    const docsMap = new Map<string, any>();
    const svc = createAgentService({
      traces: { get: async () => trace },
      docs: {
        get: async (k) => docsMap.get(k) ?? null,
        put: async (k, v) => { docsMap.set(k, v); },
        delete: async (k) => { docsMap.delete(k); },
      },
      complete: async () => ({ content: 'unused' }),
    });

    expect(await svc.status('999010', 'axe', 'en', null, null, 'fight:1')).toEqual({ status: 'none' });
    expect(await svc.status('999010', 'axe', 'en', null, null, 'fight:2')).toEqual({ status: 'invalid_focus_fight' });
    expect(await svc.start('999010', 'axe', 'en', { focusFight: 'fight:2' })).toEqual({ status: 'invalid_focus_fight' });
  });

  it('injects the player-tagged focus_fight into runDeepReview opening prompt and output metadata', async () => {
    const trace = buildOneFightTrace();
    let seenOpening = '';
    let step = 0;
    const complete = async ({ messages }: { messages: any[] }) => {
      if (!seenOpening) seenOpening = messages.find((m) => m.role === 'user')?.content ?? '';
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'c_ov', name: 'match_overview', args: {} }],
          usage: { input: 100, output: 20 },
        };
      }
      return {
        text: '',
        toolCalls: [{
          id: 'call_submit',
          name: 'submit_review',
          args: {
            verdict: 'The midgame fight decided the match.',
            highlights: [],
            findings: [],
            chapters: [
              { topic: 'draft', title: 'Draft', analysis: 'Two melee and ranged heroes.', evidence: [{ refs: ['overview'], fact: 'One fight happened.' }] },
              { topic: 'midgame', title: 'Midgame', analysis: 'Fight at 15:05.', evidence: [{ refs: ['overview'], fact: 'Fight started at 15:05.' }] },
            ],
            blind_spots: ['Fog of war'],
          },
        }],
        usage: { input: 100, output: 50 },
      };
    };

    const res: any = await runDeepReview({ complete, trace, hero: 'axe', lang: 'en', focusFight: 'fight:1' });
    expect(seenOpening).toContain('The player thinks fight:1 (15:05–15:09) felt like the turning point');
    expect(res.status).toBe('ok');
    expect(res.review.focus_fight).toBe('fight:1');

    // Default (no focusFight) leaves opening untouched and omits focus_fight.
    seenOpening = '';
    step = 0;
    const resDefault: any = await runDeepReview({ complete, trace, hero: 'axe', lang: 'en' });
    expect(seenOpening).not.toContain('felt like the turning point');
    expect(resDefault.status).toBe('ok');
    expect(resDefault.review.focus_fight).toBeUndefined();
  });
});

describe('PR-10: Pre-review Active Recall UI and enriched WaitFacts dashboard', () => {
  it('lets the player optionally pick a game plan and turning-point fight before starting review', async () => {
    const heroes = [{ hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' }];
    const overview = {
      status: 'ok', ref: 'overview', kind: 'overview', names: {},
      record: {
        duration: { t: 2000 },
        fights: [{ ref: 'fight:1', from: 905, to: 909, clock: '15:05–15:09', my_team_deaths: 1, enemy_deaths: 3, my_team_gold_lead_before: 500 }],
        turning_fight: { ref: 'fight:1', clock: '15:05–15:09' },
      },
    };
    const posted: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/review') && init?.method === 'POST') {
        posted.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ status: 'running', steps: [] }), { status: 202, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/review?')) return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.includes('ref=overview')) return new Response(JSON.stringify(overview), { status: 200, headers: { 'content-type': 'application/json' } });
      if (url.endsWith('/api/agent/999010')) return new Response(JSON.stringify({ trace: true, model_configured: true, can_parse: true, heroes }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={['/r/999010?hero=axe&lang=en']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );

    const pushBtn = await screen.findByRole('button', { name: 'Lanes into towers' });
    const startBtn = screen.getByRole('button', { name: 'Review my game' });
    // Primary CTA sits above optional active-recall fieldsets for above-the-fold one-click start.
    expect(startBtn.compareDocumentPosition(pushBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(pushBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pushBtn);
    await waitFor(() => expect(pushBtn.getAttribute('aria-pressed')).toBe('true'));

    const fightBtn = await screen.findByRole('button', { name: /Tag as turning point 15:05–15:09/ });
    // Anti-spoiler: before the player tags a fight, the engine's turning_fight must NOT be highlighted.
    expect(document.querySelector('.ag-strip-fight.is-turn')).toBeNull();
    expect(document.querySelector('.ag-strip-fight text')).toBeNull();
    expect(screen.queryByText(/▲.*the turn/)).toBeNull();

    fireEvent.click(fightBtn);
    expect(await screen.findByText(/Tagged turning point:/)).toBeTruthy();
    expect(document.querySelector('.ag-strip-fight.is-turn')).toBeTruthy();
    expect(screen.getByText(/▲ 15:05 the turn/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({ hero: 'axe', lang: 'en', plan: 'push', focus_fight: 'fight:1' });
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
