// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { AgentMatchPage } from '../agent/AgentMatchPage';
import { CheckupCardView } from '../agent/CheckupCard';
import { MatchBoard } from '../agent/MatchBoard';
import { renderCombatCard } from '../agent/evidence/CombatCards';
import { renderReferenceCard } from '../agent/evidence/ReferenceCards';
import { T as EV_T } from '../agent/evidence/shared';
import { StudioContextBar } from '../studio/StudioContextBar';
import { ChatRail } from '../agent/ChatRail';
import { MomentReplay } from '../agent/MomentReplay';
import { saveLocalByokReview, setByokKey } from '../agent/byokStore';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

const evCtx = (kind: string, record: any, lang: 'en' | 'zh' = 'en') => ({
  data: { kind, record, names: {} } as any,
  r: record,
  lang,
  t: (b: any) => b[lang] ?? b.en,
  N: (k: string | null | undefined) => (k ?? '').replace(/_/g, ' '),
  doingOf: (h: any) => h.doing ?? '',
});

describe('P2-B: MatchStudio workspace, verified exposure cards, 0s copilot, and click-to-interrogate', () => {
  it('renders verified exposed_to_enemy indicators on track/state/death cards and omits them when absent (Unknown != false)', () => {
    // 1. track: verified vs unverified
    const trackVerified = render(renderReferenceCard(evCtx('track', {
      hero: 'beastmaster',
      from: '10:00',
      to: '10:02',
      visibility_source: 'replay_verified_visibility_flag',
      seconds: [
        { clock: '10:00', alive: true, place: 'mid', doing: 'farming', hp_pct: 90, mana: 300, exposed_to_enemy: true },
        { clock: '10:01', alive: true, place: 'mid', doing: 'farming', hp_pct: 90, mana: 300, exposed_to_enemy: false },
        { clock: '10:02', alive: true, place: 'mid', doing: 'farming', hp_pct: 90, mana: 300, exposed_to_enemy: null },
      ],
    }))!);
    expect(trackVerified.getByText(EV_T.exposedCol.en)).toBeTruthy();
    expect(trackVerified.getByText(EV_T.exposedYes.en)).toBeTruthy();
    expect(trackVerified.getByText(EV_T.exposedNo.en)).toBeTruthy();
    expect(trackVerified.getByText(EV_T.exposedSource.en)).toBeTruthy();
    trackVerified.unmount();

    const trackUnverified = render(renderReferenceCard(evCtx('track', {
      hero: 'beastmaster',
      from: '10:00',
      to: '10:01',
      seconds: [
        { clock: '10:00', alive: true, place: 'mid', doing: 'farming', hp_pct: 90, mana: 300 },
      ],
    }))!);
    expect(trackUnverified.queryByText(EV_T.exposedCol.en)).toBeNull();
    expect(trackUnverified.queryByText(EV_T.exposedNo.en)).toBeNull();
    trackUnverified.unmount();

    // 2. state: verified vs unverified
    const stateVerified = render(renderCombatCard(evCtx('state', {
      clock: '15:00',
      my_team: { heroes: [{ hero: 'beastmaster', alive: true, level: 11, hp_pct: 85, exposed_to_enemy: true }] },
      enemy: { heroes: [{ hero: 'phantom_assassin', alive: true, level: 12, hp_pct: 100, exposed_to_enemy: null }] },
    }, 'zh'))!);
    expect(stateVerified.getByText(EV_T.exposedCol.zh)).toBeTruthy();
    expect(stateVerified.getByText(EV_T.exposedYes.zh)).toBeTruthy();
    expect(stateVerified.queryByText(EV_T.exposedNo.zh)).toBeNull();
    stateVerified.unmount();

    const stateUnverified = render(renderCombatCard(evCtx('state', {
      clock: '15:00',
      my_team: { heroes: [{ hero: 'beastmaster', alive: true, level: 11, hp_pct: 85 }] },
      enemy: { heroes: [] },
    }, 'zh'))!);
    expect(stateUnverified.queryByText(EV_T.exposedCol.zh)).toBeNull();
    stateUnverified.unmount();

    // 3. death: verified vs unverified
    const deathVerified = render(renderCombatCard(evCtx('death', {
      clock: '22:10',
      killer: 'phantom_assassin',
      snapshots: [],
      ready_not_cast: [],
      controls_on_me: [],
      damage_taken: [],
      exposed_to_enemy: {
        source: 'replay_verified_visibility_flag',
        at_window_start: true,
        seconds_exposed_in_window: 7,
        seconds_exposed_before_first_damage: 3,
        sampled_seconds: 12,
      },
    }))!);
    expect(deathVerified.getByText(EV_T.exposedCol.en)).toBeTruthy();
    expect(deathVerified.getByText(/At window start · Exposed/)).toBeTruthy();
    expect(deathVerified.getByText(/7s/)).toBeTruthy();
    expect(deathVerified.getByText(/3s/)).toBeTruthy();
    deathVerified.unmount();

    const deathUnverified = render(renderCombatCard(evCtx('death', {
      clock: '22:10',
      killer: 'phantom_assassin',
      snapshots: [],
      ready_not_cast: [],
      controls_on_me: [],
      damage_taken: [],
    }))!);
    expect(deathUnverified.queryByText(EV_T.exposedCol.en)).toBeNull();
  });

  it('renders 10-hero 1-click roster switcher and zero-PII Player Coach focus strip in StudioContextBar', () => {
    const onPickHero = vi.fn();
    const onAskFocus = vi.fn();
    const roster = [
      { hero: 'beastmaster', team: 'radiant' as const, hero_id: 38, en: 'Beastmaster', zh: '兽王' },
      { hero: 'axe', team: 'radiant' as const, hero_id: 2, en: 'Axe', zh: '斧王' },
      { hero: 'phantom_assassin', team: 'dire' as const, hero_id: 44, en: 'Phantom Assassin', zh: '幻影刺客' },
    ];
    render(
      <MemoryRouter>
        <StudioContextBar
          lang="en"
          roster={roster}
          activeHero="beastmaster"
          origin={{ fromPlayer: '186537905', focus: 'Check why BKB was delayed past 25:00' }}
          onPickHero={onPickHero}
          onAskFocus={onAskFocus}
        />
      </MemoryRouter>,
    );
    const back = screen.getByRole('link', { name: /Back to Player Coach/ });
    expect(back.getAttribute('href')).toBe('/p/186537905?lang=en#player-coach');
    expect(screen.getByText('Check why BKB was delayed past 25:00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ask coach about this' }));
    expect(onAskFocus).toHaveBeenCalledWith('Check why BKB was delayed past 25:00');

    expect(screen.getByRole('button', { name: 'Beastmaster' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Phantom Assassin' }));
    expect(onPickHero).toHaveBeenCalledWith('phantom_assassin');
  });

  it('unlocks ChatRail and TacticalStage at 0s while deep review is still running on a parsed trace', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/scoreboard')) {
        return new Response(JSON.stringify({
          match: { id: 9100904020, duration: 2400, radiant_win: false, score: [20, 35] },
          players: [
            { slot: 0, radiant: true, hero: { id: 38, slug: 'beastmaster', en: 'Beastmaster', zh: '兽王' }, kda: [4, 9, 10], net_worth: 14000, items: [] },
            { slot: 128, radiant: false, hero: { id: 44, slug: 'phantom_assassin', en: 'Phantom Assassin', zh: '幻影刺客' }, kda: [16, 2, 8], net_worth: 26000, items: [] },
          ],
          timeline: { radiant_gold_adv: [0, 200, -500, -1800, -4500] },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/review?')) {
        return new Response(JSON.stringify({ status: 'running', steps: [{ tool: 'match_overview', args: {} }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/agent/9100904020')) {
        return new Response(JSON.stringify({
          trace: true,
          model_configured: true,
          can_parse: true,
          heroes: [
            { hero: 'beastmaster', team: 'radiant', hero_id: 38, en: 'Beastmaster', zh: '兽王' },
            { hero: 'phantom_assassin', team: 'dire', hero_id: 44, en: 'Phantom Assassin', zh: '幻影刺客' },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({}), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={[{ pathname: '/r/9100904020', search: '?hero=beastmaster&lang=en', state: { fromPlayer: '186537905', focus: 'Late fight positioning' } }]}>
        <I18nProvider>
          <Routes>
            <Route path="/r/:matchId" element={<AgentMatchPage />} />
          </Routes>
        </I18nProvider>
      </MemoryRouter>,
    );

    // ChatRail is IMMEDIATELY unlocked while review is running (zero 3-minute lock)
    const chat = await screen.findByRole('complementary', { name: 'Ask the coach' });
    expect(within(chat).getByText(/The replay is parsed/)).toBeTruthy();
    // Persistent 2D Tactical Stage & 10-hero switcher are live at 0s
    expect(screen.getByRole('region', { name: '2D Tactical Stage' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Switch hero in this match' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Back to Player Coach/ }).getAttribute('href')).toBe('/p/186537905?lang=en#player-coach');

    // Switching heroes via 10-hero roster bar preserves Player Coach origin context for the same match
    fireEvent.click(screen.getByRole('button', { name: 'Phantom Assassin' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Phantom Assassin' }).getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByRole('link', { name: /Back to Player Coach/ }).getAttribute('href')).toBe('/p/186537905?lang=en#player-coach');
    expect(screen.getByText('Late fight positioning')).toBeTruthy();
  });

  it('forwards HMAC-signed byok_review and byok_review_sig from ChatRail to /api/agent/:matchId/chat', async () => {
    const posted: any[] = [];
    const sse = (frames: Record<string, unknown>[]) => {
      const bytes = new TextEncoder().encode(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''));
      return new Response(new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };
    vi.stubGlobal('fetch', vi.fn(async (u: RequestInfo | URL, init?: RequestInit) => {
      if (String(u).includes('/chat')) {
        posted.push(JSON.parse(String(init?.body ?? '{}')));
        return sse([{ text: 'Checked against your BYOK review.', unverified: [] }, { done: true }]);
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    const fakeReview: any = { hero: 'beastmaster', verdict: 'BKB timing decided the fight.', findings: [] };
    render(
      <ChatRail
        matchId="9100904020"
        hero="beastmaster"
        lang="en"
        suggestions={[]}
        byokReview={{ review: fakeReview, sig: 'hmac-sig-123' }}
      />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Why did I lose?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(screen.getByText('Checked against your BYOK review.')).toBeTruthy());
    expect(posted).toHaveLength(1);
    expect(posted[0].byok_review).toEqual(fakeReview);
    expect(posted[0].byok_review_sig).toBe('hmac-sig-123');
  });

  it('reads review_sig from browser-local BYOK review state in AgentMatchPage and sends byok_review_sig to /chat', async () => {
    setByokKey('sk-testbyokkey1234567890', false);
    const byokReview: any = {
      schema: 'dota2.ai/deep-review@1',
      match_id: '9100904020',
      hero: 'beastmaster',
      lang: 'en',
      verdict: 'Your BKB timing swung the 30:26 fight.',
      highlights: [],
      findings: [],
      game_plan: { main_reason: 'your_play', why: 'Save Roar for PA.', tempo_check: [] },
      blind_spots: ['No fog of war.'],
    };
    saveLocalByokReview(
      { matchId: '9100904020', hero: 'beastmaster', lang: 'en', sourceMode: 'trace' },
      {
        status: 'ready',
        byok: true,
        source_mode: 'replay',
        review: byokReview,
        review_sig: 'srv-hmac-review-sig-999',
        verification: { repaired: false, dropped: 0 },
        model: 'deepseek-chat',
        tool_calls: 4,
      },
    );

    const chatPosts: any[] = [];
    const sse = (frames: Record<string, unknown>[]) => {
      const bytes = new TextEncoder().encode(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''));
      return new Response(new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    };
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/chat')) {
        chatPosts.push(JSON.parse(String(init?.body ?? '{}')));
        return sse([{ text: 'Verified BYOK follow-up.', unverified: [] }, { done: true }]);
      }
      if (url.includes('/scoreboard')) {
        return new Response(JSON.stringify({
          match: { id: 9100904020, duration: 2400, radiant_win: false, score: [20, 35] },
          players: [{ slot: 0, radiant: true, hero: { id: 38, slug: 'beastmaster', en: 'Beastmaster', zh: '兽王' }, kda: [4, 9, 10], net_worth: 14000, items: [] }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/review?')) {
        return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.endsWith('/api/agent/9100904020')) {
        return new Response(JSON.stringify({
          trace: true,
          model_configured: true,
          byok_supported: true,
          can_parse: true,
          heroes: [{ hero: 'beastmaster', team: 'radiant', hero_id: 38, en: 'Beastmaster', zh: '兽王' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=en']}>
        <I18nProvider>
          <Routes>
            <Route path="/r/:matchId" element={<AgentMatchPage />} />
          </Routes>
        </I18nProvider>
      </MemoryRouter>,
    );

    const chat = await screen.findByRole('complementary', { name: 'Ask the coach' });
    fireEvent.change(within(chat).getByRole('textbox'), { target: { value: 'Explain my BKB timing' } });
    fireEvent.click(within(chat).getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(within(chat).getByText('Verified BYOK follow-up.')).toBeTruthy());
    expect(chatPosts).toHaveLength(1);
    expect(chatPosts[0].byok_review).toEqual(byokReview);
    expect(chatPosts[0].byok_review_sig).toBe('srv-hmac-review-sig-999');
  });

  it('includes clicked hero track ref alongside state ref when interrogating a hero in MomentReplay', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      t: 1826,
      from: 1820,
      to: 1830,
      box: { x: -2000, y: -2000, size: 4000 },
      place_name: 'River',
      heroes: [
        { hero: 'beastmaster', side: 'me' },
        { hero: 'phantom_assassin', side: 'enemy' },
      ],
      icons: { beastmaster: 'beastmaster', phantom_assassin: 'phantom_assassin' },
      names: { beastmaster: 'Beastmaster', phantom_assassin: 'Phantom Assassin' },
      frames: [
        { t: 1826, at: [[0, 0, 1], [300, 300, 1]], states: [[90, 50, 0], [80, 60, 0]] },
      ],
      deaths: [{ t: 1826, hero: 'phantom_assassin' }],
      casts: [],
      wards: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } })));

    const onAsk = vi.fn();
    const { container } = render(
      <MomentReplay matchId="9100904020" hero="beastmaster" lang="en" t={1826} onAsk={onAsk} />,
    );
    await waitFor(() => expect(container.querySelector('.ag-replay-hero.is-enemy')).toBeTruthy());
    fireEvent.click(container.querySelector('.ag-replay-hero.is-enemy')!);
    expect(onAsk).toHaveBeenCalledWith('Phantom Assassin · 30:26', ['state:1826', 'track:phantom_assassin:1821:1831']);
  });

  it('wires click-to-interrogate hooks on CheckupCard unbuilt items and MatchBoard player tiles + GoldCurve', () => {
    const onAsk = vi.fn();
    render(
      <CheckupCardView
        lang="en"
        record={{
          ref: 'benchmark:beastmaster',
          hero: 'beastmaster',
          position: 3,
          role_kind: 'offlane',
          cohort_found: true,
          compared_metrics: 0,
          benchmark_source: null,
          metrics: [],
          player_item_timings_vs_stratz: {
            scope: 'all_brackets',
            bracket: 'all',
            role: 'offlane',
            public_games: 1200,
            patch: '7.42',
            source: 'stratz',
            matched_built: [],
            notable_unbuilt: [{ item: 'black_king_bar', share_of_public_games: 0.62, win_rate: 0.56, median_minute: 22 }],
          },
        }}
        names={{ black_king_bar: 'Black King Bar' }}
        onAsk={onAsk}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Black King Bar/ }));
    expect(onAsk).toHaveBeenCalledWith('Should I have built Black King Bar?', ['item_info:black_king_bar', 'benchmark:beastmaster', 'build:beastmaster']);

    const onAskHero = vi.fn();
    const onJumpTime = vi.fn();
    render(
      <MatchBoard
        lang="en"
        hero="beastmaster"
        onAskHero={onAskHero}
        onJumpTime={onJumpTime}
        report={{
          match: { id: 9100904020, duration: 2400, radiant_win: false, score: [20, 35] },
          players: [
            { slot: 0, radiant: true, hero: { id: 38, slug: 'beastmaster', en: 'Beastmaster', zh: '兽王' }, kda: [4, 9, 10], net_worth: 14000, items: [] },
            { slot: 128, radiant: false, hero: { id: 44, slug: 'phantom_assassin', en: 'Phantom Assassin', zh: '幻影刺客' }, kda: [16, 2, 8], net_worth: 26000, items: [] },
          ],
          timeline: { radiant_gold_adv: [0, 300, -800, -2400] },
        } as any}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ask coach about Phantom Assassin' }));
    expect(onAskHero).toHaveBeenCalledWith('phantom_assassin', 'Phantom Assassin');
  });
});
