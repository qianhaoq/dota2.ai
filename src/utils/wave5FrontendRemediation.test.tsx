// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { AgentMatchPage } from '../agent/AgentMatchPage';
import { PARSE_STALL_RECOVERY } from '../agent/useMatchReviewMachine';
import { DemUploadCard } from '../agent/DemUploadCard';
import { EvidenceCard, EvidenceRecordView } from '../agent/EvidenceCard';
import { MomentReplay } from '../agent/MomentReplay';
import { TeamAuditView } from '../agent/TeamAuditView';
import { CheckupCardView } from '../agent/CheckupCard';
import { MatchBoard } from '../agent/MatchBoard';
import { ShareBar } from '../agent/ShareBar';
import { clearAgentCaches, fetchMoment } from '../agent/api';
import { PatchAdvisor } from '../patch/PatchAdvisor';
import {
  activeFocus,
  clearFocusCard,
  FOCUS_STORAGE_KEY,
  saveFocusCard,
  saveFocusCheck,
  useFocusChecks,
} from '../coach/goalStore';
import { bindAccount, clearLocalIdentity, getUserState } from '../user/userStore';
import { AccountSettingsModal } from '../user/AccountSettingsModal';

const HEROES = [
  { hero: 'beastmaster', team: 'radiant' as const, hero_id: 38, en: 'Beastmaster', zh: '兽王', ru: 'Beastmaster' },
  { hero: 'axe', team: 'dire' as const, hero_id: 2, en: 'Axe', zh: '斧王', ru: 'Axe' },
];

const BOARD = {
  match: { id: 9100904020, radiant_win: true, duration: 2200, score: [30, 20] },
  players: [
    { slot: 0, radiant: true, hero: { id: 38, slug: 'beastmaster', en: 'Beastmaster', zh: '兽王', ru: 'Beastmaster', img: null, icon: null, roles: [] }, kda: [10, 4, 12], level: 22, last_hits: 210, denies: 12, net_worth: 19000, gpm: 520, xpm: 610, hero_damage: 24000, items: [] },
    { slot: 1, radiant: false, hero: { id: 2, slug: 'axe', en: 'Axe', zh: '斧王', ru: 'Axe', img: null, icon: null, roles: [] }, kda: [5, 8, 9], level: 19, last_hits: 150, denies: 5, net_worth: 14000, gpm: 400, xpm: 480, hero_damage: 16000, items: [] },
  ],
  timeline: { radiant_gold_adv: [0, 500, 1200, 2400] },
  spikes: [],
} as any;

const SAMPLE_REVIEW = {
  schema: 'dota2.ai/deep-review@1',
  match_id: 9100904020,
  hero: 'beastmaster',
  lang: 'en',
  source_mode: 'opendota_parsed_only',
  verdict: 'Won lane and held tempo.',
  highlights: [],
  findings: [{ title: 'Late BKB', claim: 'BKB arrived late.', evidence: [{ refs: ['pro_items:beastmaster'], fact: 'Pro timing comparison.' }], fix: 'Finish BKB before second Roshan.' }],
  chapters: [],
  blind_spots: ['No 1 Hz positioning in OpenDota mode.'],
} as any;

function jsonResp(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sseResp(frames: string[]) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('Wave 5 frontend remediation (P1-23..P1-27 & P2s)', () => {
  beforeEach(() => {
    clearAgentCaches();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    clearAgentCaches();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('P1-23: DemUploadCard aborts & resets on matchId switch, ignores child dragLeave, and recovers on onUploaded error', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      capturedSignal = init?.signal ?? undefined;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });

    const onUploaded = vi.fn();
    const { rerender, container } = render(
      <DemUploadCard matchId="9100904020" lang="en" onUploaded={onUploaded} />,
    );

    const section = container.querySelector('.ag-dem-upload') as HTMLElement;
    const childBtn = screen.getByRole('button', { name: 'Choose .dem file' });
    fireEvent.dragOver(section);
    expect(section.className).toContain('is-drag');
    // Dragging into a child must not flicker is-drag off.
    fireEvent(section, new MouseEvent('dragleave', { bubbles: true, relatedTarget: childBtn }));
    expect(section.className).toContain('is-drag');
    // Dragging outside the container clears is-drag.
    fireEvent(section, new MouseEvent('dragleave', { bubbles: true, relatedTarget: document.body }));
    expect(section.className).not.toContain('is-drag');

    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    const dem = new File([new Uint8Array(2048)], '9100904020.dem', { type: 'application/octet-stream' });
    fireEvent.change(input, { target: { files: [dem] } });
    await waitFor(() => expect(capturedSignal).toBeDefined());
    expect(capturedSignal!.aborted).toBe(false);

    // Switching matchId aborts in-flight request and resets card back to idle.
    rerender(<DemUploadCard matchId="9100904021" lang="en" onUploaded={onUploaded} />);
    expect(capturedSignal!.aborted).toBe(true);
    expect(screen.getByRole('button', { name: 'Choose .dem file' })).toBeTruthy();

    // If onUploaded rejects after 409 ready, recover to error state instead of sticking on done.
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResp({ status: 'ready', code: 'already_parsed' }, 409));
    const failingRefresh = vi.fn().mockRejectedValueOnce(new Error('refresh_failed'));
    rerender(<DemUploadCard matchId="9100904022" lang="en" onUploaded={failingRefresh} />);
    const input2 = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input2, { target: { files: [dem] } });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try another file' })).toBeTruthy();
  });

  it('P1-23 & P1-25: AgentMatchPage exposes upload card on ready degraded review & no_replay_url, and skips track calls while waiting on degraded review', async () => {
    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes('/scoreboard')) return jsonResp(BOARD);
      if (url.includes('/review?')) {
        return jsonResp({
          status: 'ready',
          source_mode: 'opendota_parsed_only',
          review: SAMPLE_REVIEW,
          verification: { repaired: false, dropped: 0 },
        });
      }
      if (url.includes('/evidence?')) return jsonResp({ kind: 'overview', record: { fights: [], duration: { t: 2200 } }, names: {} });
      return jsonResp({
        trace: false,
        degraded_available: true,
        can_upload_dem: true,
        model_configured: true,
        can_parse: true,
        heroes: HEROES,
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      });
    });

    render(
      <MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=en']}>
        <I18nProvider>
          <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
        </I18nProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Won lane and held tempo.' })).toBeTruthy();
    // Ready degraded review banner exposes the local .dem upload card when can_upload_dem is true.
    expect(screen.getByRole('button', { name: 'Choose .dem file' })).toBeTruthy();
    cleanup();

    // Case 2: waiting screen during OpenDota degraded review must pass hasTrace={false} -> zero /track requests.
    requestedUrls.length = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes('/scoreboard')) return jsonResp(BOARD);
      if (url.includes('/review?')) return jsonResp({ status: 'running', steps: [] });
      return jsonResp({
        trace: false,
        degraded_available: true,
        can_upload_dem: false,
        model_configured: true,
        can_parse: true,
        heroes: HEROES,
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      });
    });

    render(
      <MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=en']}>
        <I18nProvider>
          <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
        </I18nProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
    expect(requestedUrls.some((u) => u.includes('/track'))).toBe(false);
    cleanup();

    // Case 3: no_replay_url dead screen also exposes DemUploadCard when can_upload_dem is true.
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/scoreboard')) return jsonResp(BOARD);
      return jsonResp({
        trace: false,
        degraded_available: false,
        can_upload_dem: true,
        model_configured: true,
        can_parse: true,
        heroes: [],
        parse: { status: 'failed', reason: 'no_replay_url', final: false },
      });
    });

    render(
      <MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=en']}>
        <I18nProvider>
          <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
        </I18nProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'The replay is not ready yet' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Choose .dem file' })).toBeTruthy();
  });

  it('P1-24: availability failure after 5 tries offers retryable error (not "switched off") and resets availTick across matches', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let failMatchA = true;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/scoreboard')) return jsonResp(BOARD);
      if (url.includes('/api/agent/9100904020') && failMatchA) return new Response('err', { status: 502 });
      if (url.includes('/review?')) return jsonResp({ status: 'none' });
      return jsonResp({ trace: true, model_configured: true, can_parse: true, heroes: HEROES });
    });

    const NavBtn = () => {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate('/r/9100904021?hero=beastmaster&lang=en')}>switch-match</button>;
    };

    render(
      <MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=en']}>
        <I18nProvider>
          <NavBtn />
          <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
        </I18nProvider>
      </MemoryRouter>,
    );

    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
    }

    expect(await screen.findByRole('heading', { name: 'Could not reach the review service' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Replay reviews are not switched on here' })).toBeNull();

    // Clicking Try again recovers cleanly once network returns.
    failMatchA = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Review this game' })).toBeTruthy();

    // Navigating to another match resets availTick cleanly and opens without stale error.
    fireEvent.click(screen.getByRole('button', { name: 'switch-match' }));
    expect(await screen.findByRole('heading', { name: 'Review this game' })).toBeTruthy();
  });

  it('P1-24: EvidenceCard resets on lang change and retries previously failed evidence on re-open', async () => {
    let calls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      calls += 1;
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (calls === 1) return new Response('boom', { status: 502 });
      const lang = url.includes('lang=zh') ? 'zh' : 'en';
      return jsonResp({
        kind: 'item',
        record: { item: 'black_king_bar', first_held: { clock: lang === 'zh' ? '22:00' : '21:00' } },
        names: { black_king_bar: lang === 'zh' ? '黑皇杖' : 'Black King Bar' },
      });
    });

    const item = { refs: ['item:beastmaster:bkb'], fact: 'BKB timing.' };
    const { rerender } = render(
      <ul>
        <EvidenceCard matchId="9100904020" hero="beastmaster" lang="en" item={item} onAsk={() => {}} />
      </ul>,
    );

    // First open fails.
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    expect(await screen.findByText('Could not load this record.')).toBeTruthy();

    // Close and re-open retries and succeeds.
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    expect(await screen.findByText('21:00')).toBeTruthy();

    // Switching language refetches localized record instead of showing stale English record.
    rerender(
      <ul>
        <EvidenceCard matchId="9100904020" hero="beastmaster" lang="zh" item={item} onAsk={() => {}} />
      </ul>,
    );
    expect(await screen.findByText('22:00')).toBeTruthy();
  });

  it('P1-25: EconomyCards pro_items shows player_first_purchased or unknown in degraded mode instead of "never held"', () => {
    const degradedData = {
      kind: 'pro_items',
      names: { axe: 'Axe' },
      record: {
        read_from: 'opendota_parsed_only',
        gaps: [{ topic: 'player_first_held', reason: 'no_1hz_inventory_samples_in_opendota_json_null_does_not_mean_never_held' }],
        public_items_in_this_bracket: {
          bracket_name: 'Legend',
          role_name: 'Offlane',
          public_games: 1200,
          items: [
            { item: 'black_king_bar', name: 'Black King Bar', win_rate: 0.54, share_of_public_games: 0.6, player_first_held: null, player_first_purchased: '18:10' },
            { item: 'pipe', name: 'Pipe of Insight', win_rate: 0.51, share_of_public_games: 0.25, player_first_held: null, player_first_purchased: null },
          ],
        },
        mid_game_items: {
          pro_games: 80,
          items: [
            { item: 'black_king_bar', name: 'Black King Bar', share_of_pro_games: 0.7, player_first_held: null, player_first_purchased: '18:10' },
          ],
        },
        built_more_against_these_enemies: [
          { enemy: 'axe', name: 'Pipe of Insight', share_of_pro_games_against_this_enemy: 0.4, share_usually: 0.2, player_first_held: null, player_first_purchased: null },
        ],
      },
    } as any;

    const { container } = render(<EvidenceRecordView data={degradedData} lang="en" />);
    const text = container.textContent ?? '';
    expect(text).toContain('Purchased 18:10');
    expect(text).toContain('unknown');
    expect(text).not.toContain('never held');
  });

  it('P1-26: fetchMoment rejects empty frames and MomentReplay does not crash on empty frames', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResp({
      status: 'ok', t: 100, clock: '1:40', from: 90, to: 110, me: 'beastmaster',
      heroes: [{ hero: 'beastmaster', side: 'me' }],
      frames: [],
      deaths: [], box: { x: 0, y: 0, size: 1000 }, away: [], not_known: [], place: null, place_name: null, names: {}, icons: {},
    }));
    await expect(fetchMoment('9100904020', 'beastmaster', 'en', 100)).rejects.toThrow();

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResp({
      status: 'ok', t: 100, clock: '1:40', from: 90, to: 110, me: 'beastmaster',
      heroes: [{ hero: 'beastmaster', side: 'me' }],
      frames: [],
      deaths: [], box: { x: 0, y: 0, size: 1000 }, away: [], not_known: [], place: null, place_name: null, names: {}, icons: {},
    }));
    render(<MomentReplay matchId="9100904020" hero="beastmaster" lang="en" t={100} />);
    expect(await screen.findByText('This moment could not be loaded.')).toBeTruthy();
  });

  it('P1-26: TeamAuditView displays unavailable status, uses shareOrigin() in DSH, and guards unknown phase keys', async () => {
    const dispose = configureDota2AiRuntime({ surface: 'dsh', publicOrigin: 'https://dota2.ai' });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const { rerender } = render(
        <TeamAuditView
          matchId="9100904020"
          lang="en"
          roster={HEROES}
          board={BOARD}
          side="loser"
          tone="spicy"
          modelConfigured={true}
          state={{ status: 'unavailable' } as any}
          busy={false}
          error={null}
          onChangeSide={() => {}}
          onChangeTone={() => {}}
          onRun={() => {}}
          onSwitchSolo={() => {}}
        />,
      );
      expect(screen.getByRole('alert').textContent).toContain('temporarily unavailable');

      rerender(
        <TeamAuditView
          matchId="9100904020"
          lang="en"
          roster={HEROES}
          board={BOARD}
          side="dire"
          tone="spicy"
          modelConfigured={true}
          state={{
            status: 'ready',
            audit: {
              schema: 'dota2.ai/team-audit@1',
              side: 'dire',
              tone: 'spicy',
              won: false,
              duration_clock: '36:40',
              headline: 'Tough late fights.',
              heroes: [{ hero: 'axe', position: 3, lane: 'off', kda: { kills: 5, deaths: 8, assists: 9 }, deaths: 8, en: 'Axe', zh: '斧王', ru: 'Axe' }],
              reversal_arcs: [{ hero: 'axe', from_phase: 'unknown_early' as any, to_phase: 'late_fights', arc_label: 'Drop', summary: 'Fell off.' }],
              phases: [{ phase: 'unknown_phase' as any, window: '0-10m', status: 'ok', phase_summary: 'Summary', team_shared: false, culprits: [], redeemed: [] }],
              blind_spots: [],
              ref_heroes: {},
              display_names: {},
            },
          } as any}
          busy={false}
          error={null}
          onChangeSide={() => {}}
          onChangeTone={() => {}}
          onRun={() => {}}
          onSwitchSolo={() => {}}
        />,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Copy Party Card' }));
      await waitFor(() => expect(writeText).toHaveBeenCalled());
      expect(writeText.mock.calls[0][0]).toContain('https://dota2.ai/r/9100904020');
      expect(writeText.mock.calls[0][0]).not.toContain('localhost');
    } finally {
      dispose();
    }
  });

  it('P1-27: goalStore rejects blank cue/action FocusCard, and useMatchReviewMachine auto-retries without active_focus on 400 invalid_active_focus', async () => {
    window.localStorage.setItem(FOCUS_STORAGE_KEY, JSON.stringify({
      id: 'bad-card',
      title: 'Old card',
      cue: '   ',
      action: '',
      why: 'old',
      check_domain: 'laning_trading',
      fromMatch: 9000000001,
      hero: 'beastmaster',
      createdAt: 1,
    }));
    expect(activeFocus()).toBeNull();

    // Now store a valid card, and simulate server returning 400 invalid_active_focus on first POST /review.
    saveFocusCard({
      id: 'focus-bkb-1',
      title: 'Hold BKB',
      cue: 'Enemy initiates',
      action: 'Pop BKB first',
      why: 'Survived bursts',
      check_domain: 'fight_positioning_and_spells',
      fromMatch: 9000000001,
      hero: 'beastmaster',
      setAt: Date.now(),
    });

    vi.useFakeTimers({ shouldAdvanceTime: true });
    const postBodies: any[] = [];
    const reviewGetUrls: string[] = [];
    let fallbackStarted = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/scoreboard')) return jsonResp(BOARD);
      if (url.includes('/evidence?')) return jsonResp({ kind: 'overview', record: { fights: [], duration: { t: 2200 } }, names: {} });
      if (url.includes('/review') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body));
        postBodies.push(body);
        if (body.active_focus) {
          return jsonResp({ code: 'invalid_active_focus', error: 'bad active_focus' }, 400);
        }
        fallbackStarted = true;
        return jsonResp({ status: 'running', steps: [] });
      }
      if (url.includes('/review?')) {
        reviewGetUrls.push(url);
        if (fallbackStarted && !url.includes('focus_key=')) {
          return jsonResp({
            status: 'ready',
            review: { ...SAMPLE_REVIEW, source_mode: undefined },
            verification: { repaired: false, dropped: 0 },
          });
        }
        return jsonResp({ status: 'none' });
      }
      return jsonResp({ trace: true, model_configured: true, can_parse: true, heroes: HEROES });
    });

    render(
      <MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=en']}>
        <I18nProvider>
          <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
        </I18nProvider>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    expect(await screen.findByRole('heading', { name: 'Working on your review' })).toBeTruthy();
    // Web UI no longer attaches client active_focus to POST /review, so canonical review starts cleanly in 1 request.
    expect(postBodies).toHaveLength(1);
    expect(postBodies[0].active_focus).toBeUndefined();

    // Advance past the 2.5s running poll interval: poll queries the canonical review (no focus_key=)
    // and transitions cleanly to ready without re-submitting POST /review.
    await act(async () => { await vi.advanceTimersByTimeAsync(2700); });
    expect(await screen.findByRole('heading', { name: 'Won lane and held tempo.' })).toBeTruthy();
    const postPolls = reviewGetUrls.slice(1);
    expect(postPolls.length).toBeGreaterThanOrEqual(1);
    expect(postPolls.every((u) => !u.includes('focus_key='))).toBe(true);
    expect(postBodies).toHaveLength(1);
  });

  it('P1-24 (Codex regression): parse stall-recovery polls stay alive until they settle instead of self-aborting', async () => {
    const prev = { ...PARSE_STALL_RECOVERY };
    PARSE_STALL_RECOVERY.pollMs = 20;
    PARSE_STALL_RECOVERY.maxPolls = 3;
    try {
      let availCalls = 0;
      let recoveryPollAborted = false;
      vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/scoreboard')) return Promise.resolve(jsonResp(BOARD));
        if (url.includes('/prepare') && init?.method === 'POST') {
          return Promise.resolve(jsonResp({ status: 'running', stage: 'locating' }));
        }
        if (url.includes('/review?')) return Promise.resolve(jsonResp({ status: 'none' }));
        if (url.includes('/evidence?')) return Promise.resolve(jsonResp({ kind: 'overview', record: { fights: [], duration: { t: 2200 } }, names: {} }));
        if (url.includes('/api/agent/9100904020')) {
          availCalls += 1;
          // Call 1 (initial) & Call 2 (immediate post-prepare): parse is 'none' (simulates lost marker).
          // Call 3 (first stall-recovery poll): resolves asynchronously after 25ms with trace: true.
          if (availCalls >= 3) {
            return new Promise((resolve, reject) => {
              const onAbort = () => {
                recoveryPollAborted = true;
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
              };
              init?.signal?.addEventListener('abort', onAbort, { once: true });
              setTimeout(() => {
                init?.signal?.removeEventListener('abort', onAbort);
                resolve(jsonResp({ trace: true, model_configured: true, can_parse: true, heroes: HEROES }));
              }, 25);
            });
          }
          return Promise.resolve(jsonResp({ trace: false, model_configured: true, can_parse: true, heroes: [], parse: { status: 'none' } }));
        }
        return Promise.resolve(jsonResp({}));
      });

      render(
        <MemoryRouter initialEntries={['/r/9100904020?hero=beastmaster&lang=en']}>
          <I18nProvider>
            <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
          </I18nProvider>
        </MemoryRouter>,
      );

      fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
      await waitFor(() => expect(availCalls).toBeGreaterThanOrEqual(3), { timeout: 3000 });
      await new Promise((r) => setTimeout(r, 80));
      expect(recoveryPollAborted).toBe(false);
    } finally {
      Object.assign(PARSE_STALL_RECOVERY, prev);
    }
  });

  it('P1-27: PatchAdvisor marks truncated SSE stream without {done} as failed instead of keeping partial draft', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/patch/ask')) {
        return sseResp(['data: {"delta":"Half-streamed unverified draft..."}\n\n']);
      }
      return jsonResp({
        patch: '7.42',
        win_rate_rose_most: [],
        win_rate_fell_most: [],
        pick_rate_rose_most: [],
        pick_rate_fell_most: [],
      });
    });

    render(<PatchAdvisor lang="en" version="7.42" notesUrl="https://example.com" />);
    const suggestBtn = await screen.findByRole('button', { name: /Who got stronger and who got weaker/i });
    fireEvent.click(suggestBtn);

    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/Half-streamed unverified draft/)).toBeNull();
  });

  it('P2: private-mode localStorage fallback works in goalStore & userStore, and useFocusChecks is memoized', () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    const remSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new DOMException('blocked', 'SecurityError'); });
    try {
      const bound = bindAccount('12345678', { setPrimary: true });
      expect(bound.ok).toBe(true);
      expect(getUserState().primaryAccountId).toBe('12345678');

      const card = {
        id: 'private-focus-1',
        title: 'Private mode card',
        cue: 'Midgame push',
        action: 'Keep TP ready',
        why: 'Avoid split deaths',
        check_domain: 'midgame_farm_tempo' as const,
        fromMatch: 9100904020,
        hero: 'beastmaster',
        setAt: Date.now(),
      };
      saveFocusCard(card);
      expect(activeFocus()?.id).toBe(card.id);
      saveFocusCheck({
        focusId: card.id,
        matchId: 9100904021,
        hero: 'beastmaster',
        lang: 'en',
        verdict: 'practiced',
        commentary: 'Good TP.',
        refs: [],
        checkedAt: 100,
      });

      const snapshots: unknown[] = [];
      const Probe = ({ n }: { n: number }) => {
        const list = useFocusChecks(card.id);
        snapshots.push(list);
        return <span>{n}:{list.length}</span>;
      };
      const { rerender } = render(<Probe n={1} />);
      rerender(<Probe n={2} />);
      expect(snapshots[0]).toBe(snapshots[1]);
    } finally {
      getSpy.mockRestore();
      setSpy.mockRestore();
      remSpy.mockRestore();
      clearLocalIdentity();
      clearFocusCard();
    }
  });

  it('P2: CheckupCard guards unknown metric key, MatchBoard scopes clipPath IDs, ShareBar resets manual box, AccountSettingsModal catches export error & 2MB cap', async () => {
    render(
      <CheckupCardView
        lang="en"
        record={{
          ref: 'benchmark:beastmaster',
          hero: 'beastmaster',
          position: 3,
          role_kind: 'core',
          cohort_found: true,
          compared_metrics: 1,
          benchmark_source: { patch: '7.42', bracket: 'all', min_sample: 30, games_scanned: 100, generated: '2026-12-01' },
          metrics: [{ key: 'future_metric_xyz' as any, value: 42, direction: 'higher', benchmark: { n: 50, p25: 20, p50: 40, p75: 60 }, band: 'p50_to_p75' }],
        }}
      />,
    );
    expect(screen.getByText('future_metric_xyz')).toBeTruthy();

    const { container: boards } = render(
      <>
        <MatchBoard report={BOARD} lang="en" />
        <MatchBoard report={BOARD} lang="en" />
      </>,
    );
    const clipIds = Array.from(boards.querySelectorAll('clipPath')).map((el) => el.getAttribute('id'));
    expect(clipIds.length).toBe(4);
    expect(new Set(clipIds).size).toBe(4);

    // ShareBar clears manual copy panel on matchId switch.
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true });
    const { rerender: rerenderShare } = render(<ShareBar matchId="9100904020" hero="beastmaster" lang="en" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy my link' }));
    expect(await screen.findByText('Copy this link:')).toBeTruthy();
    rerenderShare(<ShareBar matchId="9100904021" hero="beastmaster" lang="en" />);
    expect(screen.queryByText('Copy this link:')).toBeNull();

    // AccountSettingsModal: export failure shows error (not success) + >2MB import rejected.
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => { throw new Error('blocked'); });
    const { container: modalHost } = render(
      <MemoryRouter>
        <I18nProvider>
          <AccountSettingsModal open={true} onClose={() => {}} portalTarget={document.body} />
        </I18nProvider>
      </MemoryRouter>,
    );
    void modalHost;
    fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }));
    expect(screen.getByRole('alert').textContent).toContain('Could not download');
    expect(screen.queryByText('Backup downloaded.')).toBeNull();
    createUrlSpy.mockRestore();

    const fileInput = document.querySelector('input.ac-file-input') as HTMLInputElement;
    const huge = new File([new Uint8Array(2 * 1024 * 1024 + 10)], 'huge.json', { type: 'application/json' });
    fireEvent.change(fileInput, { target: { files: [huge] } });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('2 MB');
  });
});
