import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  PLAYER_HISTORY_SCHEMA,
  PLAYER_HISTORY_SUMMARY_SCHEMA,
  createPlayerHistoryStore,
  extractMatchHistoryRecord,
  findForbiddenProseKeys,
  historyRef,
  playerHistoryPromptBlock,
  sanitizeHistoryRecord,
  sanitizePlayerHistoryContext,
  summarizePlayerHistory,
} from '../../lib/agent/playerHistory.js';
import { runDeepReview } from '../../lib/agent/review/run.js';
import { TOOL_NAMES } from '../../packages/dsh/src/toolNames.js';
import { DSH_TOOL_DOCS, PARAMETERS } from '../../packages/dsh/src/tools.js';
import { mountProfileSync } from '../../packages/dsh/src/client/transport.js';
import { USER_STATE_CHANGED_EVENT, USER_STATE_STORAGE_KEY } from '../user/userStore';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';

const trace = linkHeroNames(JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

describe('Phase C / PR-C3: local-first player_history memory, unified user.v1 sync, and Focus Card deletion', () => {
  it('extracts deterministic numeric metrics from a trace and preserves Unknown != false when fields are blanked', () => {
    const rec = extractMatchHistoryRecord({
      trace,
      match,
      hero: 'beastmaster',
      matchId: 9100904020,
      accountId: '123456789',
    });
    expect(rec).toBeTruthy();
    expect(rec!.schema).toBe(PLAYER_HISTORY_SCHEMA);
    expect(rec!.match_id).toBe(9100904020);
    expect(rec!.hero).toBe('beastmaster');
    expect(rec!.metrics.deaths_total).toBe(11);
    expect(findForbiddenProseKeys(rec)).toEqual([]);

    // Blank trace arrays: unknown metrics MUST remain null (never coerced to 0 or false).
    const blankTrace = {
      ...trace,
      deaths: undefined,
      states: undefined,
      wards: undefined,
      items: undefined,
      buybacks: undefined,
      damage: undefined,
      buildings: undefined,
    };
    const blankRec = extractMatchHistoryRecord({
      trace: blankTrace,
      match: null,
      hero: 'beastmaster',
      matchId: 9100904020,
      accountId: '123456789',
    });
    expect(blankRec).toBeTruthy();
    expect(blankRec!.won).toBeNull();
    expect(blankRec!.metrics.deaths_total).toBeNull();
    expect(blankRec!.metrics.lh_10m).toBeNull();
    expect(blankRec!.metrics.deaths_before_10).toBeNull();
    expect(blankRec!.metrics.idle_10_to_20_s).toBeNull();
    expect(blankRec!.metrics.obs_median_lifespan_s).toBeNull();
    expect(blankRec!.metrics.bkb_min).toBeNull();
    expect(blankRec!.metrics.late_deaths_no_buyback).toBeNull();
  });

  it('enforces the Iron Rule (zero prior LLM prose) across storage, sanitization, and prompt slot formatting', async () => {
    const mem = new Map<string, any>();
    const store = createPlayerHistoryStore({
      get: async (k: string) => mem.get(k) ?? null,
      put: async (k: string, v: any) => { mem.set(k, v); },
    });

    const poisoned: any = {
      match_id: 8888888888,
      hero: 'beastmaster',
      role_group: 'core',
      role_pos: 3,
      played_at: 1730000100,
      won: false,
      verdict: 'PRIOR LLM PROSE SHOULD NEVER SURVIVE',
      claim: 'You played poorly',
      fix: 'Buy BKB earlier',
      findings: [{ title: 'Bad finding', claim: 'Leaked prose' }],
      metrics: {
        deaths_total: 9,
        lh_10m: 47,
        idle_10_to_20_s: 1987,
        verdict: 'sneaky nested prose',
        commentary: 'never store this',
      },
    };
    const saved = await store.recordMatch('123456789', poisoned);
    expect(saved).toBeTruthy();
    expect(findForbiddenProseKeys(saved)).toEqual([]);
    expect(JSON.stringify(mem.get('player-history.json'))).not.toContain('PRIOR LLM PROSE');
    expect(JSON.stringify(mem.get('player-history.json'))).not.toContain('sneaky nested prose');

    // Turbo match is recorded but excluded from standard numeric averages.
    await store.recordMatch('123456789', {
      match_id: 8888888889,
      hero: 'beastmaster',
      role_group: 'core',
      played_at: 1730000200,
      won: true,
      mode_excluded: 'turbo',
      metrics: { deaths_total: 1, lh_10m: 99 },
    });

    const summary = await store.summarize('123456789', { excludeMatchId: 9100904020, roleGroup: 'core' });
    expect(summary.schema).toBe(PLAYER_HISTORY_SUMMARY_SCHEMA);
    expect(summary.storage).toBe('local_only');
    expect(summary.excluded_non_standard).toBe(1);
    expect(summary.sample_games).toBe(1);
    expect(summary.matches[0].metrics.deaths_total).toEqual({
      ref: historyRef(8888888888, 'deaths_total'),
      value: 9,
    });
    expect(summary.matches[0].metrics.deaths_total.ref).toBe('history:8888888888:deaths_total');
    expect(summary.gaps).toContain('small_sample:1_prior_standard_matches');

    const block = playerHistoryPromptBlock(
      { ...summary, verdict: 'INJECTED PROSE', findings: [{ claim: 'NOPE' }] },
      { currentMatchId: 9100904020, currentRoleGroup: 'core' },
    );
    expect(block).toContain('CROSS_MATCH_LOCAL_HISTORY');
    expect(block).toContain('history:8888888888:idle_10_to_20_s');
    expect(block).not.toContain('INJECTED PROSE');
    expect(block).not.toContain('NOPE');

    // Excluding current match removes it completely even if passed directly.
    const sameOnly = sanitizePlayerHistoryContext([saved], { currentMatchId: 8888888888 });
    expect(sameOnly).toBeNull();
  });

  it('enforces all 3 Isolation Walls in runDeepReview: history refs & numbers never enter current-match verifyReview sources()', async () => {
    const priorRecord = sanitizeHistoryRecord({
      match_id: 8888888888,
      hero: 'beastmaster',
      role_group: 'core',
      role_pos: 3,
      played_at: 1730000100,
      won: false,
      metrics: {
        deaths_total: 9,
        idle_10_to_20_s: 1987, // distinctive number ONLY present in prior history, NOT in match 9100904020
      },
    });
    const historySummary = summarizePlayerHistory([priorRecord], { accountId: '123456789', excludeMatchId: 9100904020 });

    const seenOpenings: string[] = [];
    let call = 0;
    const complete = async ({ messages }: any) => {
      if (call === 0) seenOpenings.push(String(messages[0]?.content ?? ''));
      call += 1;
      if (call === 1) {
        return {
          toolCalls: [{ id: 't1', name: 'death_context', args: { hero: 'beastmaster' } }],
          usage: { input: 50, output: 15 },
        };
      }
      if (call === 2) {
        // Draft 1 tries to smuggle a prior-match number (1987) AND cite `history:8888888888:idle_10_to_20_s` as current-match evidence!
        return {
          toolCalls: [{
            id: 's1',
            name: 'submit_review',
            args: {
              verdict: 'You had 11 deaths and 1987 idle seconds in this match.',
              highlights: [],
              findings: [{
                title: 'Leaked prior match stat',
                claim: 'You stood idle for 1987 seconds this game.',
                evidence: [{ refs: ['history:8888888888:idle_10_to_20_s'], fact: 'Idle time was 1987 seconds.' }],
                actions: [{ when: 'Between fights', do: 'Keep farming lanes.', why: 'Avoid idle gaps.' }],
              }],
              game_plan: {
                main_reason: 'enemy_play',
                why: 'You had 11 deaths.',
                tempo_check: [
                  { phase: 'mid', should: 'Limit deaths.', actual: 'You died 11 times.', evidence: [{ refs: ['deaths:beastmaster'], fact: '11 deaths total.' }] },
                  { phase: 'late', should: 'Adjust build.', actual: 'Adjust build.', evidence: [{ refs: ['deaths:beastmaster'], fact: '11 deaths total.' }] },
                ],
              },
              blind_spots: ['No vision data.'],
            },
          }],
          usage: { input: 60, output: 80 },
        };
      }
      // Repair round removes the leaked historical claim and submits clean current-match facts.
      return {
        toolCalls: [{
          id: 's2',
          name: 'submit_review',
          args: {
            verdict: 'You had 11 deaths, 7 to Phantom Assassin.',
            highlights: [],
            findings: [{
              title: 'Repeated deaths to Phantom Assassin',
              claim: 'Phantom Assassin killed you 7 times out of 11 deaths.',
              evidence: [{ refs: ['deaths:beastmaster'], fact: '11 deaths total, 7 to Phantom Assassin.' }],
              actions: [{ when: 'Before Phantom Assassin commits', do: 'Hold defensive items.', why: 'Survive her jump.' }],
            }],
            game_plan: {
              main_reason: 'enemy_play',
              why: 'Phantom Assassin killed you 7 times.',
              tempo_check: [
                { phase: 'mid', should: 'Limit deaths.', actual: 'You died 11 times.', evidence: [{ refs: ['deaths:beastmaster'], fact: '11 deaths total.' }] },
                { phase: 'late', should: 'Adjust build.', actual: 'Adjust build.', evidence: [{ refs: ['deaths:beastmaster'], fact: '11 deaths total.' }] },
              ],
            },
            blind_spots: ['No vision data.'],
          },
        }],
        usage: { input: 60, output: 80 },
      };
    };

    const res: any = await runDeepReview({
      complete,
      trace,
      match,
      hero: 'beastmaster',
      lang: 'en',
      playerHistory: historySummary,
    });
    expect(res.status).toBe('ok');
    // Wall #3: history appears in its dedicated demarcated cross-game slot in opening message.
    expect(seenOpenings[0]).toContain('CROSS_MATCH_LOCAL_HISTORY');
    expect(seenOpenings[0]).toContain('history:8888888888:idle_10_to_20_s');
    // Wall #2: verifyReview MUST have rejected Draft 1's leaked `1987` and `history:*` ref, forcing repair!
    expect(res.repair_rounds).toBe(1);
    expect(res.verification.repaired).toBe(true);
    expect(res.first_draft.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'verdict', text: expect.stringContaining('1987') }),
      expect.objectContaining({ where: 'finding', kind: 'ref', text: 'history:8888888888:idle_10_to_20_s' }),
    ]));
    // Final shipped review has zero leaked prior-match numbers.
    expect(JSON.stringify(res.review)).not.toContain('1987');
    expect(JSON.stringify(res.review)).not.toContain('history:8888888888');
  });

  it('replaces dota2ai_focus_check with dota2ai_player_history and deletes obsolete Focus Card files', () => {
    expect(TOOL_NAMES).toContain('dota2ai_player_history');
    expect(TOOL_NAMES).not.toContain('dota2ai_focus_check');
    expect(DSH_TOOL_DOCS).toHaveProperty('player_history');
    expect(DSH_TOOL_DOCS).not.toHaveProperty('focus_check');
    expect(PARAMETERS).toHaveProperty('player_history');
    expect(PARAMETERS).not.toHaveProperty('focus_check');

    expect(existsSync(new URL('../../lib/agent/focusCheck.js', import.meta.url))).toBe(false);
    expect(existsSync(new URL('../../lib/agent/activeFocusKey.js', import.meta.url))).toBe(false);
    expect(existsSync(new URL('../coach/goalStore.ts', import.meta.url))).toBe(false);
  });

  it('unifies Web & DSH dota2ai.user.v1 sync in mountProfileSync without legacy focus keys', async () => {
    const savedPatches: any[] = [];
    const storageMap = new Map<string, string>();
    const listeners = new Map<string, Set<() => void>>();
    const origWindow = (globalThis as any).window;
    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => { storageMap.set(k, v); },
        removeItem: (k: string) => { storageMap.delete(k); },
      },
      addEventListener: (ev: string, fn: () => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => { listeners.get(ev)?.delete(fn); },
      dispatchEvent: (ev: Event) => {
        for (const fn of listeners.get(ev.type) ?? []) fn();
        return true;
      },
    };
    try {
      const initialUserState = {
        schema: 1,
        tier: 'local',
        authEnabled: false,
        uid: null,
        primaryAccountId: '123456789',
        accounts: [{ accountId: '123456789', verified: false, label: 'Main', personaName: null, avatarUrl: null, rankTier: null, addedAt: 1 }],
        seenUntilByAccount: { '123456789': 1700000000 },
        reviewedMeta: {},
      };
      const remote: any = {
        request: vi.fn(),
        stream: vi.fn(),
        getProfile: vi.fn(async () => ({
          ok: true,
          value: {
            accountId: '123456789',
            reviewed: ['9100904020'],
            seenUntil: 1700000000,
            userState: initialUserState,
          },
        })),
        saveProfile: vi.fn(async (patch: any) => {
          savedPatches.push(patch);
          return { ok: true, value: patch };
        }),
      };

      const unmount = await mountProfileSync(remote);
      expect(JSON.parse(storageMap.get(USER_STATE_STORAGE_KEY)!)).toEqual(initialUserState);

      // Mutate dota2ai.user.v1 and emit USER_STATE_CHANGED_EVENT -> syncs cleanly to DSH profile.json
      const updated = { ...initialUserState, seenUntilByAccount: { '123456789': 1700009999 } };
      storageMap.set(USER_STATE_STORAGE_KEY, JSON.stringify(updated));
      (globalThis as any).window.dispatchEvent(new Event(USER_STATE_CHANGED_EVENT));
      await new Promise((r) => setTimeout(r, 10));

      expect(savedPatches).toHaveLength(1);
      expect(savedPatches[0].userState).toEqual(updated);
      expect(savedPatches[0]).not.toHaveProperty('focusCard');
      expect(savedPatches[0]).not.toHaveProperty('focusChecks');
      unmount();
    } finally {
      if (origWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = origWindow;
    }
  });

  it('preserves browser dota2ai.user.v1 and uploads it when migrating a legacy DSH profile without userState', async () => {
    const savedPatches: any[] = [];
    const storageMap = new Map<string, string>();
    const listeners = new Map<string, Set<() => void>>();
    const origWindow = (globalThis as any).window;
    const browserUserState = {
      schema: 1,
      tier: 'local',
      authEnabled: false,
      uid: null,
      primaryAccountId: '86745912',
      accounts: [
        { accountId: '86745912', verified: false, label: 'Main', personaName: null, avatarUrl: null, rankTier: null, addedAt: 1 },
        { accountId: '22222222', verified: false, label: 'Smurf', personaName: null, avatarUrl: null, rankTier: null, addedAt: 2 },
      ],
      seenUntilByAccount: { '86745912': 1700001234, '22222222': 1700005678 },
      reviewedMeta: { '9100904020': { hero: 'beastmaster', at: 1700001234 } },
    };
    storageMap.set(USER_STATE_STORAGE_KEY, JSON.stringify(browserUserState));
    (globalThis as any).window = {
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => { storageMap.set(k, v); },
        removeItem: (k: string) => { storageMap.delete(k); },
      },
      addEventListener: (ev: string, fn: () => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => { listeners.get(ev)?.delete(fn); },
      dispatchEvent: (ev: Event) => {
        for (const fn of listeners.get(ev.type) ?? []) fn();
        return true;
      },
    };
    try {
      // Legacy profile.json had no `userState` field at all (or returned userState: null with legacy fields).
      const remote: any = {
        request: vi.fn(),
        stream: vi.fn(),
        getProfile: vi.fn(async () => ({
          ok: true,
          value: {
            accountId: '86745912',
            reviewed: ['9100904020'],
            seenUntil: 1700001234,
          },
        })),
        saveProfile: vi.fn(async (patch: any) => {
          savedPatches.push(patch);
          return { ok: true, value: patch };
        }),
      };

      const unmount = await mountProfileSync(remote);
      await new Promise((r) => setTimeout(r, 10));

      // Browser snapshot is preserved intact and uploaded to disk!
      expect(JSON.parse(storageMap.get(USER_STATE_STORAGE_KEY)!)).toEqual(browserUserState);
      expect(savedPatches).toHaveLength(1);
      expect(savedPatches[0].userState).toEqual(browserUserState);
      unmount();
    } finally {
      if (origWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = origWindow;
    }
  });

  it('serializes concurrent recordMatch() RMW calls across accounts, retains mode_unknown gaps, resolves numeric trace teams, and filters role before limiting', async () => {
    // 1. Concurrent Promise.all recordMatch on an initially empty async store loses zero writes.
    const backing = new Map<string, any>();
    const delayedStore = {
      get: async (k: string) => {
        await new Promise((r) => setTimeout(r, 5));
        const v = backing.get(k);
        return v ? JSON.parse(JSON.stringify(v)) : null;
      },
      put: async (k: string, v: any) => {
        await new Promise((r) => setTimeout(r, 5));
        backing.set(k, JSON.parse(JSON.stringify(v)));
      },
    };
    const store = createPlayerHistoryStore(delayedStore);
    await Promise.all([
      store.recordMatch('1001', { match_id: 9001, hero: 'axe', role_group: 'core', played_at: 100, metrics: { deaths_total: 4 } }),
      store.recordMatch('2002', { match_id: 9002, hero: 'lion', role_group: 'support', played_at: 200, metrics: { deaths_total: 6 } }),
      store.recordMatch('1001', { match_id: 9003, hero: 'mars', role_group: 'core', played_at: 300, metrics: { deaths_total: 2 } }),
    ]);
    expect((await store.list('1001')).map((m: any) => m.match_id)).toEqual([9003, 9001]);
    expect((await store.list('2002')).map((m: any) => m.match_id)).toEqual([9002]);

    // 2. Numeric trace team IDs (2=Radiant, 3=Dire) resolve won: true/false accurately.
    const bmHero = trace.heroes.find((h: any) => h.key === 'beastmaster');
    expect([2, 3]).toContain(bmHero.team);
    const bmWinRec = extractMatchHistoryRecord({
      trace,
      match: { radiant_win: true, game_mode: 22, lobby_type: 7 },
      hero: 'beastmaster',
      accountId: '55555',
    });
    expect(bmWinRec?.won).toBe(bmHero.team === 2);
    const bmLossRec = extractMatchHistoryRecord({
      trace,
      match: { radiant_win: false, game_mode: 22, lobby_type: 7 },
      hero: 'beastmaster',
      accountId: '55555',
    });
    expect(bmLossRec?.won).toBe(bmHero.team === 3);

    // 3. Unknown-mode metadata survives summarize -> sanitizePlayerHistoryContext -> playerHistoryPromptBlock!
    const unknownModeRec = extractMatchHistoryRecord({
      trace,
      match: null,
      hero: 'beastmaster',
      accountId: '55555',
    });
    expect(unknownModeRec?.mode_unknown).toBe(true);
    const rawSummary = summarizePlayerHistory([unknownModeRec!], { accountId: '55555' });
    expect(rawSummary.gaps).toContain('mode_unknown_for_some_matches');
    expect(rawSummary.matches[0].mode_unknown).toBe(true);
    const sanitized = sanitizePlayerHistoryContext(rawSummary, { currentMatchId: 9999999999 });
    expect(sanitized?.gaps).toContain('mode_unknown_for_some_matches');
    expect(playerHistoryPromptBlock(rawSummary, { currentMatchId: 9999999999 })).toContain('mode_unknown_for_some_matches');

    // 4. Role-switcher: 10 older core games + 10 newer support games -> core review still receives all 10 core games!
    const mixedRecords: any[] = [];
    for (let i = 1; i <= 10; i += 1) {
      mixedRecords.push({ match_id: 8000 + i, hero: 'axe', role_group: 'core', played_at: 1000 + i, metrics: { deaths_total: 3 } });
    }
    for (let i = 1; i <= 10; i += 1) {
      mixedRecords.push({ match_id: 8100 + i, hero: 'lion', role_group: 'support', played_at: 2000 + i, metrics: { deaths_total: 7 } });
    }
    const coreSummary = summarizePlayerHistory(mixedRecords, { roleGroup: 'core' });
    expect(coreSummary.sample_games).toBe(10);
    expect(coreSummary.matches.every((m: any) => m.role_group === 'core')).toBe(true);
    const fullCapSummary = summarizePlayerHistory(mixedRecords, { limit: 50 });
    const corePrompt = playerHistoryPromptBlock(fullCapSummary, { currentRoleGroup: 'core' });
    expect(corePrompt).toContain('"sample_games":10');
    expect(corePrompt).toContain('"role_filter":"core"');
  });
});
