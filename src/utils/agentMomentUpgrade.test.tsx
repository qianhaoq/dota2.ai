// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import {
  MOMENT_FLAG_BKB,
  MOMENT_FLAG_ROOTED,
  MOMENT_FLAG_SILENCED,
  MOMENT_FLAG_SMOKED,
  MOMENT_FLAG_STUNNED,
  momentFrames,
} from '../../lib/agent/moment.js';
import { MomentReplay, STEP_MS, clientJumpText } from '../agent/MomentReplay';
import { ReviewDoc } from '../agent/ReviewDoc';
import { clearAgentCaches, type DeepReview, type Moment } from '../agent/api';

const heroState = (t: number, hero: string, team: number, slot: number, extra: any = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: slot,
  x: 0,
  y: 0,
  hp: 600,
  max_hp: 1000,
  mana: 320,
  level: 14,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

function buildMomentStatusTrace() {
  const b = createTraceBuilder();
  for (let t = 595; t <= 610; t += 1) {
    // Axe: BKB immunity 600..605, smoked 596..599, 60% HP.
    b.addState(heroState(t, 'axe', 2, 0, {
      x: 0, y: 0, hp: 600, max_hp: 1000, mana: 350,
      controls: { debuff_immune: t >= 600 && t < 605 },
    }));
    // Lina: stunned at 601..603, silenced at 602..604, rooted at 604..606.
    b.addState(heroState(t, 'lina', 3, 5, {
      x: 200, y: 0, hp: 250, max_hp: 1000, mana: 120,
      controls: {
        stunned: t >= 601 && t < 603,
        silenced: t >= 602 && t < 604,
        rooted: t >= 604 && t < 606,
      },
    }));
  }
  // Closed smoke 596..599 for Axe, plus an open-ended smoke (to: null) at 608 for Lina (must NOT mark smoked forever).
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 596, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit', attacker_team: 2, target_team: 2 }, 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', t: 599, attacker: 'npc_dota_hero_axe', target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit', attacker_team: 2, target_team: 2 }, 2);
  b.addEvent({ type: 'DOTA_COMBATLOG_MODIFIER_ADD', t: 608, attacker: 'npc_dota_hero_lina', target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, inflictor: 'modifier_smoke_of_deceit', attacker_team: 3, target_team: 3 }, 3);
  return b.finish({ match_id: 999011 });
}

afterEach(() => {
  cleanup();
  clearAgentCaches();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('PR-11: momentFrames per-frame combat states & bitmask flags', () => {
  it('encodes HP%, raw mana, and BKB/stunned/silenced/rooted/smoked bitmasks without guessing open-ended intervals', () => {
    const tr = buildMomentStatusTrace();
    const m: any = momentFrames(tr, { hero: 'axe', t: 602, before: 6, after: 7 });
    const axeI = m.heroes.findIndex((h: any) => h.hero === 'axe');
    const linaI = m.heroes.findIndex((h: any) => h.hero === 'lina');
    const frameAt = (sec: number) => m.frames.find((f: any) => f.t === sec);

    // At 597: Axe is smoked (closed 596..599), 60% HP, 350 mana.
    expect(frameAt(597).states[axeI]).toEqual([60, 350, MOMENT_FLAG_SMOKED]);
    // At 602: Axe has BKB active; Lina is both stunned & silenced at 25% HP.
    expect(frameAt(602).states[axeI]).toEqual([60, 350, MOMENT_FLAG_BKB]);
    expect(frameAt(602).states[linaI]).toEqual([25, 120, MOMENT_FLAG_STUNNED | MOMENT_FLAG_SILENCED]);
    // At 604: Lina is rooted.
    expect(frameAt(604).states[linaI]).toEqual([25, 120, MOMENT_FLAG_ROOTED]);
    // At 609: Lina's smoke had no end timestamp (to === null), so smoked bit stays unset (never assumed infinite).
    expect(frameAt(609).states[linaI][2] & MOMENT_FLAG_SMOKED).toBe(0);
    expect(m.state_sources).toEqual({ immunity: true, controls: true, smokes: true });
  });

  it('keeps hp_pct and mana null when state source fields are blanked or position sample is missing', () => {
    const tr: any = structuredClone(buildMomentStatusTrace());
    const idx = 602 - tr.t0;
    tr.states[0].hp[idx] = null;
    tr.states[0].mana[idx] = null;
    tr.states[1].x[idx] = null;
    tr.states[1].y[idx] = null;
    const m: any = momentFrames({ ...tr, controls: undefined, smokes: undefined }, { hero: 'axe', t: 602, before: 1, after: 1 });
    const f = m.frames.find((x: any) => x.t === 602);
    expect(f.states[0]).toEqual([null, null, 0]);
    expect(f.states[1]).toBeNull();
    expect(m.state_sources).toEqual({ immunity: true, controls: false, smokes: false });
  });
});

describe('PR-11: MomentReplay visual upgrades, speed toggle, client jump & ReviewDoc pro-builds reference', () => {
  it('renders HP bars, BKB/smoked/CC indicators, targeted cast lines, 0.5x/1x/2x speed toggle, and Dota 2 jump copy', async () => {
    vi.useFakeTimers();
    const mom: Moment = {
      status: 'ok', t: 602, clock: '10:02', from: 601, to: 603, me: 'axe',
      heroes: [{ hero: 'axe', side: 'me' }, { hero: 'lina', side: 'enemy' }],
      frames: [
        { t: 601, at: [[0, 0, 1], [300, 0, 1]], states: [[80, 350, MOMENT_FLAG_BKB | MOMENT_FLAG_SMOKED], [25, 100, MOMENT_FLAG_STUNNED]] },
        { t: 602, at: [[100, 0, 1], [300, 0, 1]], states: [[60, 280, MOMENT_FLAG_BKB], [10, 80, MOMENT_FLAG_STUNNED]] },
        { t: 603, at: [[150, 0, 1], [300, 0, 0]], states: [[60, 280, 0], [0, 80, 0]] },
      ],
      deaths: [{ t: 602.5, hero: 'lina', killer: 'axe' }],
      box: { x: -1000, y: -1000, size: 2000 }, away: [], not_known: [], place: 'river_mid', place_name: 'river mid',
      names: { axe: 'Axe', lina: 'Lina', axe_culling_blade: 'Culling Blade' }, icons: { axe: 'axe', lina: 'lina' },
      casts: [{ t: 601.3, hero: 'axe', ability: 'axe_culling_blade', target: 'lina', ultimate: true }],
    };
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(mom), { status: 200, headers: { 'content-type': 'application/json' } })));

    render(<MomentReplay matchId="999011" hero="axe" lang="en" t={602} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });

    // HP bars, BKB halo, smoked ring, CC indicator, and targeted cast line on frame 601.
    expect(document.querySelectorAll('.ag-replay-hp-fill')).toHaveLength(2);
    expect(document.querySelector('.ag-replay-bkb')).toBeTruthy();
    expect(document.querySelector('.ag-replay-smoked')).toBeTruthy();
    expect(document.querySelector('.ag-replay-cc.is-stunned')).toBeTruthy();
    expect(document.querySelector('.ag-replay-cast-line.is-ultimate')).toBeTruthy();

    // Speed toggle to 2x advances frame in STEP_MS / 2.
    fireEvent.click(screen.getByRole('button', { name: '2×' }));
    expect(screen.getByRole('button', { name: '2×' }).getAttribute('aria-pressed')).toBe('true');
    await act(async () => { await vi.advanceTimersByTimeAsync(Math.round(STEP_MS / 2)); });
    expect(document.querySelector('.ag-replay-controls output')!.textContent).toBe('10:02');

    // Locate in Dota 2 button copies accurate match ID + current clock note.
    fireEvent.click(screen.getByRole('button', { name: 'Locate in Dota 2' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(writeText).toHaveBeenCalledWith(clientJumpText('999011', 602, 'en'));
    expect(screen.getByRole('button', { name: 'Copied time' })).toBeTruthy();
  });

  it('lazy-loads pro & bracket item builds under skills_and_items chapter only when opened', async () => {
    const fetchedRefs: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = String(input);
      const ref = new URL(url, 'http://localhost').searchParams.get('ref') ?? '';
      fetchedRefs.push(ref);
      if (ref === 'pro_items:axe') {
        return new Response(JSON.stringify({
          status: 'ok', ref: 'pro_items:axe', kind: 'pro_items', names: { axe: 'Axe', blink: 'Blink Dagger' },
          record: {
            ref: 'pro_items:axe', hero: 'axe', data_patch: '7.42',
            mid_game_items: {
              pro_games: 120,
              window: '7.42',
              items: [{ item: 'blink', name: 'Blink Dagger', share_of_pro_games: 0.92, player_first_held: '14:10' }],
            },
            built_more_against_these_enemies: [],
            note: 'Pro mid-game builds for Axe.',
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    const rev: DeepReview = {
      schema: 'dota2.ai/deep-review@1', match_id: 999011, hero: 'axe', lang: 'en',
      verdict: 'Blink timing set the pace.',
      highlights: [],
      findings: [],
      chapters: [
        { topic: 'skills_and_items', title: 'Items', analysis: 'Blink at 14:10.', evidence: [{ refs: ['build:axe'], fact: 'Blink held at 14:10.' }] },
      ],
      blind_spots: [],
    };
    render(<ReviewDoc matchId="999011" review={rev} lang="en" onAsk={() => {}} />);

    // Must not fetch pro_items until the reader explicitly opens the collapsible reference.
    expect(fetchedRefs).not.toContain('pro_items:axe');
    const details = document.querySelector('details.ag-chapter-proref') as HTMLDetailsElement;
    expect(details).toBeTruthy();
    details.open = true;
    fireEvent(details, new Event('toggle'));

    await waitFor(() => expect(fetchedRefs).toContain('pro_items:axe'));
    expect(await screen.findByText(/Blink Dagger/)).toBeTruthy();
  });
});
