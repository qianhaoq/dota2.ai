import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import { DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/deepReview.js';
import { PLAYER_TRENDS_TIMEOUT_MS, publicAccountIdForHero } from '../../lib/agent/service/reviewRunner.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createFileStore, createTraceStore } from '../../lib/agent/stores.js';
import { createDshService } from '../../packages/dsh/src/service.js';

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

function buildTrendTrace(matchId: number, lhAt10 = 50) {
  const b = createTraceBuilder();
  for (let t = 0; t <= 1860; t += 1) {
    const axePos = t < 600 ? { x: -5000, y: 4000 } : { x: 0, y: 0 };
    const items = [];
    if (t >= 720) items.push({ name: 'item_blink', slot: 0, cooldown: 0 });
    if (t >= 1200) items.push({ name: 'item_black_king_bar', slot: 1, cooldown: 0 });
    b.addState(heroState(t, 'axe', 2, 0, { ...axePos, items }));
    b.addState(heroState(t, 'lion', 2, 1, { x: t < 600 ? -4800 : 200, y: t < 600 ? 3800 : 0 }));
    b.addState(heroState(t, 'lina', 3, 5, { x: t < 600 ? -4600 : 100, y: t < 600 ? 4100 : 0, life_state: t >= 905 && t <= 935 ? 2 : 0 }));
    b.addState(heroState(t, 'zuus', 3, 6, { x: 120, y: 0, life_state: t >= 907 && t <= 937 ? 2 : 0 }));
    b.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 140, y: 0, life_state: t >= 909 && t <= 939 ? 2 : 0 }));
  }

  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 590, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_team: 3, last_hits: lhAt10 }, 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 700, target: 'npc_dota_hero_axe', target_hero: true, gold_reason: 13, value: 600 }, 2);
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 1810, target: 'npc_dota_hero_axe', target_hero: true, gold_reason: 14, value: 400 }, 3);
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 400 }, 4);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 5);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 6);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 7);
  b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 950, attacker_team: 2, target: 'npc_dota_badguys_tower1_mid' }, 8);
  b.addEvent({ type: 'DOTA_COMBATLOG_ITEM', t: 700, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, inflictor: 'item_ward_observer' }, 9);
  b.addWard({ entity_id: `obs-${matchId}`, event: 'created', t: 700, team: 2, kind: 'observer', x: 100, y: 100 });
  b.addWard({ entity_id: `obs-${matchId}`, event: 'deleted', t: 880 });

  return b.finish({ match_id: matchId });
}

// Reuse deterministic traces across tests: current match has 98 LH@10 while historical games have 50 LH@10
// so any leakage of the current match into its own baseline is immediately detectable.
const CURRENT_MATCH_ID = 9200001;
const CURRENT_TRACE = buildTrendTrace(CURRENT_MATCH_ID, 98);
const HIST_TRACE_1 = buildTrendTrace(9200011, 50);
const HIST_TRACE_2 = buildTrendTrace(9200012, 50);
const HIST_TRACE_3 = buildTrendTrace(9200013, 50);

const cloneTrace = (t: any) => JSON.parse(JSON.stringify(t));

function makeMatchDetail(matchId: number, axeAccountId: any) {
  return {
    match_id: matchId,
    radiant_win: true,
    duration: 1860,
    players: [
      { player_slot: 0, isRadiant: true, hero_id: 2, account_id: axeAccountId, kills: 5, deaths: 1, assists: 4 },
      { player_slot: 1, isRadiant: true, hero_id: 26, account_id: 222222, kills: 1, deaths: 2, assists: 8 },
      { player_slot: 128, isRadiant: false, hero_id: 25, account_id: 333333, kills: 2, deaths: 3, assists: 1 },
      { player_slot: 129, isRadiant: false, hero_id: 22, account_id: 444444, kills: 1, deaths: 3, assists: 2 },
      { player_slot: 130, isRadiant: false, hero_id: 5, account_id: 555555, kills: 0, deaths: 4, assists: 2 },
    ],
  };
}

function makeMemoryDocs() {
  const blobs = new Map<string, any>();
  const docs = {
    get: async (k: string) => (blobs.has(k) ? JSON.parse(JSON.stringify(blobs.get(k))) : null),
    put: async (k: string, v: any) => { blobs.set(k, JSON.parse(JSON.stringify(v))); },
    delete: async (k: string) => { blobs.delete(k); },
  };
  return { blobs, docs };
}

function scriptedReviewModel(opts: { verdict?: string; hangAfterFirstTool?: boolean } = {}) {
  const openingMessages: string[] = [];
  let calls = 0;

  const complete = async ({ messages }: { messages: any[] }) => {
    calls += 1;
    if (openingMessages.length === 0) {
      openingMessages.push(messages.find((m) => m.role === 'user')?.content ?? '');
    }
    const last = messages.at(-1);
    if (last?.role === 'user') {
      return {
        text: '',
        toolCalls: [{ id: 'c1', name: 'fight_report', args: { hero: 'axe' } }],
        usage: { input: 100, output: 20 },
      };
    }
    if (opts.hangAfterFirstTool) {
      return await new Promise<any>(() => {});
    }
    return {
      text: '',
      toolCalls: [{
        id: 'c2',
        name: 'submit_review',
        args: {
          verdict: opts.verdict ?? 'Won the midgame fight at 15:05 and took mid tower.',
          highlights: [],
          findings: [],
          game_plan: {
            main_reason: 'your_play',
            why: 'Axe won the 15:05 fight.',
            tempo_check: [
              { phase: 'early', should: 'Secure top lane timing.', actual: 'Axe played top lane.', evidence: [{ refs: ['overview'], fact: 'One fight happened.' }] },
              { phase: 'mid', should: 'Convert fights into mid tower.', actual: 'Won fight at 15:05.', evidence: [{ refs: ['overview'], fact: 'Radiant won the fight.' }] },
            ],
          },
          blind_spots: ['Fog of war'],
        },
      }],
      usage: { input: 120, output: 40 },
    };
  };

  return {
    complete,
    openingMessages,
    get calls() { return calls; },
  };
}

function parseOpeningPayload(opening: string) {
  const idx = opening.indexOf('{');
  return idx >= 0 ? JSON.parse(opening.slice(idx)) : null;
}

describe('publicAccountIdForHero', () => {
  it('resolves valid public account_id by hero_id (including underscored replay keys and npc prefixes)', () => {
    const match = {
      players: [
        { player_slot: 0, hero_id: 2, account_id: 123456789 },
        { player_slot: 128, hero_id: 39, account_id: 987654321 },
      ],
    };
    const trace = {
      heroes: [
        { key: 'axe', team: 2, player_index: 0 },
        { key: 'queen_of_pain', team: 3, player_index: 5 },
      ],
    };

    expect(publicAccountIdForHero(match, trace, 'axe')).toBe(123456789);
    expect(publicAccountIdForHero(match, trace, 'npc_dota_hero_axe')).toBe(123456789);
    expect(publicAccountIdForHero(match, trace, 'queen_of_pain')).toBe(987654321);
    expect(publicAccountIdForHero(match, trace, 'queenofpain')).toBe(987654321);
    // Works even if trace is null when hero_id resolves via HEROES_BY_KEY
    expect(publicAccountIdForHero(match, null, 'axe')).toBe(123456789);
  });

  it('falls back to player_slot alignment with trace.heroes[idx].player_index for Radiant and Dire', () => {
    const trace = {
      heroes: [
        { key: 'custom_radiant_hero', team: 2, player_index: 3 },
        { key: 'custom_dire_hero', team: 3, player_index: 6 },
        { key: 'axe', team: 2, player_index: 0 },
      ],
    };
    const match = {
      players: [
        { player_slot: 3, hero_id: 9991, account_id: 11111 },
        { player_slot: 129, hero_id: 9992, account_id: 22222 },
        // Missing hero_id on player row: slot alignment still matches axe at player_index 0 -> player_slot 0
        { player_slot: 0, account_id: 33333 },
      ],
    };

    expect(publicAccountIdForHero(match, trace, 'custom_radiant_hero')).toBe(11111);
    expect(publicAccountIdForHero(match, trace, 'custom_dire_hero')).toBe(22222);
    expect(publicAccountIdForHero(match, trace, 'axe')).toBe(33333);
  });

  it('never guesses when player_slot contradicts known hero_id or when hero_id is ambiguous', () => {
    const trace = {
      heroes: [{ key: 'axe', team: 2, player_index: 0 }],
    };
    const mismatched = {
      players: [{ player_slot: 0, hero_id: 25, account_id: 44444 }],
    };
    expect(publicAccountIdForHero(mismatched, trace, 'axe')).toBeNull();

    const duplicateNoTrace = {
      players: [
        { player_slot: 0, hero_id: 2, account_id: 11111 },
        { player_slot: 128, hero_id: 2, account_id: 22222 },
      ],
    };
    expect(publicAccountIdForHero(duplicateNoTrace, null, 'axe')).toBeNull();
    // With trace slot, duplicate hero_id can be disambiguated cleanly
    expect(publicAccountIdForHero(duplicateNoTrace, trace, 'axe')).toBe(11111);
  });

  it('strictly rejects anonymous sentinel 4294967295 and invalid/missing account_id or match data', () => {
    const trace = { heroes: [{ key: 'axe', team: 2, player_index: 0 }] };
    const invalidIds = [4294967295, 4294967296, 0, -1, 12.5, Number.NaN, Number.POSITIVE_INFINITY, null, undefined, '12345', true];
    for (const badId of invalidIds) {
      const match = { players: [{ player_slot: 0, hero_id: 2, account_id: badId }] };
      expect(publicAccountIdForHero(match, trace, 'axe'), `account_id=${String(badId)}`).toBeNull();
    }
    expect(publicAccountIdForHero(null, trace, 'axe')).toBeNull();
    expect(publicAccountIdForHero({}, trace, 'axe')).toBeNull();
    expect(publicAccountIdForHero({ players: [] }, trace, 'axe')).toBeNull();
    expect(publicAccountIdForHero({ players: [{ player_slot: 0, hero_id: 2, account_id: 12345 }] }, trace, '')).toBeNull();
  });
});

describe('#568 reviewRunner + service playerTrends wiring', () => {
  it('injects playerTrends for public account with >= 3 cached historical traces, excludes current matchId, triggers zero parses, and persists metadata', async () => {
    const cached = new Map<string, any>([
      [String(CURRENT_MATCH_ID), CURRENT_TRACE],
      ['9200011', HIST_TRACE_1],
      ['9200012', HIST_TRACE_2],
      ['9200013', HIST_TRACE_3],
    ]);
    const pipelineRun = vi.fn(async () => ({ ok: true }));
    const recentGet = vi.fn(async (accountId: number) => ({
      account_id: accountId,
      matches: [
        // Current match included in recent matches MUST be filtered out (its 98 CS must not leak into baseline)
        { match_id: CURRENT_MATCH_ID, hero: { id: 2 } },
        { match_id: 9200011, hero: { id: 2 } },
        { match_id: 9299999, hero: { id: 2 } }, // uncached -> skipped without triggering download/parse
        { match_id: 9200012, hero: { id: 2 } },
        { match_id: 9200013, hero: { id: 2 } },
      ],
    }));
    const { blobs, docs } = makeMemoryDocs();
    const logs: string[] = [];
    const model = scriptedReviewModel({
      verdict: 'Across 3 recent games you averaged 50 CS in lane and won the 15:05 fight.',
    });

    const svc = createAgentService({
      traces: { get: async (id: any) => (cached.has(String(id)) ? cloneTrace(cached.get(String(id))) : null) },
      pipeline: { run: pipelineRun },
      docs,
      complete: model.complete,
      model: 'deepseek-flash',
      getMatchDetail: async (id: number) => makeMatchDetail(id, 77712345),
      recent: { get: recentGet },
      log: (msg: string) => logs.push(msg),
    });

    const startRes = await svc.start(CURRENT_MATCH_ID, 'axe', 'en');
    expect(startRes.status).toBe('running');
    await vi.waitFor(async () => {
      const st = await svc.status(CURRENT_MATCH_ID, 'axe', 'en');
      expect(st.status).toBe('ready');
    }, { timeout: 5000 });

    expect(recentGet).toHaveBeenCalledTimes(1);
    expect(recentGet).toHaveBeenCalledWith(77712345);
    expect(pipelineRun).not.toHaveBeenCalled();

    const payload = parseOpeningPayload(model.openingMessages[0]);
    expect(payload?.recent_player_trends).toBeTruthy();
    expect(payload.recent_player_trends.games_parsed).toBe(3);
    // Strict exclusion check: historical mean is 50 (not polluted by current match's 98 CS).
    expect(payload.recent_player_trends.laning.avg_last_hits_at_10).toEqual({ value: 50, sample_games: 3 });
    expect(payload.recent_player_trends.account_id).toBeUndefined();
    expect(payload.recent_player_trends.match_ids).toBeUndefined();

    // Cache key unchanged; bundle metadata persists has_player_trends: true.
    const reviewKey = `${CURRENT_MATCH_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`;
    const stored = blobs.get(reviewKey);
    expect(stored).toBeTruthy();
    expect(stored.has_player_trends).toBe(true);
    expect(stored.review.verdict).toContain('50 CS');

    const readyLog = logs.find((l) => l.startsWith('deep-review ready'));
    expect(readyLog).toBeTruthy();
    expect(readyLog).toContain('trends_games=3');
  });

  it('degrades gracefully to null when fewer than 3 historical traces are cached (including after excluding current matchId)', async () => {
    const cached = new Map<string, any>([
      [String(CURRENT_MATCH_ID), CURRENT_TRACE],
      ['9200011', HIST_TRACE_1],
      ['9200012', HIST_TRACE_2],
    ]);
    const pipelineRun = vi.fn(async () => ({ ok: true }));
    const recentGet = vi.fn(async () => ({
      matches: [
        // 3 cached traces exist, but one is CURRENT_MATCH_ID -> only 2 historical remain (< 3)
        { match_id: CURRENT_MATCH_ID, hero: { id: 2 } },
        { match_id: 9200011, hero: { id: 2 } },
        { match_id: 9200012, hero: { id: 2 } },
        { match_id: 9299998, hero: { id: 2 } }, // uncached
      ],
    }));
    const { blobs, docs } = makeMemoryDocs();
    const logs: string[] = [];
    const model = scriptedReviewModel();

    const svc = createAgentService({
      traces: { get: async (id: any) => (cached.has(String(id)) ? cloneTrace(cached.get(String(id))) : null) },
      pipeline: { run: pipelineRun },
      docs,
      complete: model.complete,
      model: 'deepseek-flash',
      getMatchDetail: async (id: number) => makeMatchDetail(id, 77712345),
      recent: { get: recentGet },
      log: (msg: string) => logs.push(msg),
    });

    await svc.start(CURRENT_MATCH_ID, 'axe', 'en');
    await vi.waitFor(async () => expect((await svc.status(CURRENT_MATCH_ID, 'axe', 'en')).status).toBe('ready'), { timeout: 5000 });

    expect(recentGet).toHaveBeenCalledTimes(1);
    expect(pipelineRun).not.toHaveBeenCalled();
    const payload = parseOpeningPayload(model.openingMessages[0]);
    expect(payload?.recent_player_trends).toBeUndefined();

    const stored = blobs.get(`${CURRENT_MATCH_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`);
    expect(stored.has_player_trends).toBe(false);
    expect(logs.find((l) => l.startsWith('deep-review ready'))).not.toContain('trends_games=');
  });

  it('never calls recent.get for anonymous sentinel 4294967295 or missing account_id', async () => {
    for (const badAccountId of [4294967295, null]) {
      const recentGet = vi.fn(async () => ({ matches: [] }));
      const { blobs, docs } = makeMemoryDocs();
      const model = scriptedReviewModel();
      const svc = createAgentService({
        traces: { get: async () => cloneTrace(CURRENT_TRACE) },
        docs,
        complete: model.complete,
        model: 'deepseek-flash',
        getMatchDetail: async (id: number) => makeMatchDetail(id, badAccountId),
        recent: { get: recentGet },
      });

      await svc.start(CURRENT_MATCH_ID, 'axe', 'en');
      await vi.waitFor(async () => expect((await svc.status(CURRENT_MATCH_ID, 'axe', 'en')).status).toBe('ready'), { timeout: 5000 });

      expect(recentGet).not.toHaveBeenCalled();
      const payload = parseOpeningPayload(model.openingMessages[0]);
      expect(payload?.recent_player_trends).toBeUndefined();
      expect(blobs.get(`${CURRENT_MATCH_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`).has_player_trends).toBe(false);
    }
  });

  it('degrades gracefully when recent.get throws without failing the review', async () => {
    const recentGet = vi.fn(async () => { throw new Error('upstream 503'); });
    const { blobs, docs } = makeMemoryDocs();
    const model = scriptedReviewModel();
    const svc = createAgentService({
      traces: { get: async () => cloneTrace(CURRENT_TRACE) },
      docs,
      complete: model.complete,
      model: 'deepseek-flash',
      getMatchDetail: async (id: number) => makeMatchDetail(id, 77712345),
      recent: { get: recentGet },
    });

    await svc.start(CURRENT_MATCH_ID, 'axe', 'en');
    await vi.waitFor(async () => expect((await svc.status(CURRENT_MATCH_ID, 'axe', 'en')).status).toBe('ready'), { timeout: 5000 });

    expect(recentGet).toHaveBeenCalledTimes(1);
    expect(parseOpeningPayload(model.openingMessages[0])?.recent_player_trends).toBeUndefined();
    expect(blobs.get(`${CURRENT_MATCH_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`).has_player_trends).toBe(false);
  });

  it('degrades gracefully within PLAYER_TRENDS_TIMEOUT_MS when recent.get hangs indefinitely', async () => {
    expect(PLAYER_TRENDS_TIMEOUT_MS).toBe(1500);
    const recentGet = vi.fn(() => new Promise<any>(() => {}));
    const { blobs, docs } = makeMemoryDocs();
    const model = scriptedReviewModel();
    const svc = createAgentService({
      traces: { get: async () => cloneTrace(CURRENT_TRACE) },
      docs,
      complete: model.complete,
      model: 'deepseek-flash',
      getMatchDetail: async (id: number) => makeMatchDetail(id, 77712345),
      recent: { get: recentGet },
    });

    const startedAt = Date.now();
    await svc.start(CURRENT_MATCH_ID, 'axe', 'en');
    await vi.waitFor(async () => expect((await svc.status(CURRENT_MATCH_ID, 'axe', 'en')).status).toBe('ready'), { timeout: 6000 });
    const elapsedMs = Date.now() - startedAt;

    expect(recentGet).toHaveBeenCalledTimes(1);
    expect(elapsedMs).toBeGreaterThanOrEqual(PLAYER_TRENDS_TIMEOUT_MS - 100);
    expect(elapsedMs).toBeLessThan(PLAYER_TRENDS_TIMEOUT_MS + 2500);
    expect(parseOpeningPayload(model.openingMessages[0])?.recent_player_trends).toBeUndefined();
    expect(blobs.get(`${CURRENT_MATCH_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`).has_player_trends).toBe(false);
  });

  it('does not re-fetch playerTrends on checkpoint resume and preserves compatibility both without and with trends', async () => {
    const cached = new Map<string, any>([
      [String(CURRENT_MATCH_ID), CURRENT_TRACE],
      ['9200011', HIST_TRACE_1],
      ['9200012', HIST_TRACE_2],
      ['9200013', HIST_TRACE_3],
    ]);
    const traces = { get: async (id: any) => (cached.has(String(id)) ? cloneTrace(cached.get(String(id))) : null) };
    const recentMatches = {
      matches: [
        { match_id: 9200011, hero: { id: 2 } },
        { match_id: 9200012, hero: { id: 2 } },
        { match_id: 9200013, hero: { id: 2 } },
      ],
    };

    // Case A: checkpoint saved WITHOUT trends -> resumed on a service that HAS recent configured:
    // must NOT call recent.get and must resume from checkpoint (not restart from turn 1).
    {
      const { blobs, docs } = makeMemoryDocs();
      const firstModel = scriptedReviewModel({ hangAfterFirstTool: true });
      const svc1 = createAgentService({
        traces,
        docs,
        complete: firstModel.complete,
        model: 'deepseek-flash',
        getMatchDetail: async (id: number) => makeMatchDetail(id, 77712345),
      });
      await svc1.start(CURRENT_MATCH_ID, 'axe', 'en');
      await vi.waitFor(() => expect(blobs.get(`${CURRENT_MATCH_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.checkpoint.json`)?.run?.steps).toBe(1));
      await svc1.shutdown();

      const recentGetOnResume = vi.fn(async () => recentMatches);
      const resumeLogs: string[] = [];
      const secondModel = scriptedReviewModel();
      const svc2 = createAgentService({
        traces,
        docs,
        complete: secondModel.complete,
        model: 'deepseek-flash',
        getMatchDetail: async (id: number) => makeMatchDetail(id, 77712345),
        recent: { get: recentGetOnResume },
        log: (msg: string) => resumeLogs.push(msg),
      });
      await svc2.start(CURRENT_MATCH_ID, 'axe', 'en');
      await vi.waitFor(async () => expect((await svc2.status(CURRENT_MATCH_ID, 'axe', 'en')).status).toBe('ready'), { timeout: 5000 });

      expect(recentGetOnResume).not.toHaveBeenCalled();
      expect(secondModel.calls).toBe(1); // resumed directly on turn 2!
      expect(resumeLogs.some((l) => l.startsWith('deep-review resumed'))).toBe(true);
      expect(blobs.get(`${CURRENT_MATCH_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`).has_player_trends).toBe(false);
    }

    // Case B: checkpoint saved WITH trends -> resumed on a second service:
    // must NOT re-fetch recent.get, must preserve opening payload + checkpoint match + has_player_trends: true.
    {
      const { blobs, docs } = makeMemoryDocs();
      const recentGetInitial = vi.fn(async () => recentMatches);
      const firstModel = scriptedReviewModel({ hangAfterFirstTool: true });
      const svc1 = createAgentService({
        traces,
        docs,
        complete: firstModel.complete,
        model: 'deepseek-flash',
        getMatchDetail: async (id: number) => makeMatchDetail(id, 77712345),
        recent: { get: recentGetInitial },
      });
      await svc1.start(CURRENT_MATCH_ID, 'axe', 'en');
      await vi.waitFor(() => expect(blobs.get(`${CURRENT_MATCH_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.checkpoint.json`)?.run?.steps).toBe(1));
      await svc1.shutdown();
      expect(recentGetInitial).toHaveBeenCalledTimes(1);

      const recentGetOnResume = vi.fn(async () => recentMatches);
      const resumeLogs: string[] = [];
      const secondModel = scriptedReviewModel({
        verdict: 'Across 3 recent games you averaged 50 CS in lane and won the 15:05 fight.',
      });
      const svc2 = createAgentService({
        traces,
        docs,
        complete: secondModel.complete,
        model: 'deepseek-flash',
        getMatchDetail: async (id: number) => makeMatchDetail(id, 77712345),
        recent: { get: recentGetOnResume },
        log: (msg: string) => resumeLogs.push(msg),
      });
      await svc2.start(CURRENT_MATCH_ID, 'axe', 'en');
      await vi.waitFor(async () => expect((await svc2.status(CURRENT_MATCH_ID, 'axe', 'en')).status).toBe('ready'), { timeout: 5000 });

      expect(recentGetOnResume).not.toHaveBeenCalled();
      expect(secondModel.calls).toBe(1); // resumed directly on turn 2 without re-running turn 1!
      expect(resumeLogs.some((l) => l.startsWith('deep-review resumed'))).toBe(true);
      expect(resumeLogs.find((l) => l.startsWith('deep-review ready'))).toContain('trends_games=3');
      const stored = blobs.get(`${CURRENT_MATCH_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`);
      expect(stored.has_player_trends).toBe(true);
      expect(stored.review.verdict).toContain('50 CS');
    }
  });

  it('keeps DSH createDshService in sync by wiring lightweight recent adapter with graceful fallback', async () => {
    const makeDshLlm = (seenOpenings: string[]) => ({
      listProviders: () => [{ id: 'deepseek', name: 'DeepSeek' }],
      listModels: async () => [{ id: 'deepseek-chat', name: 'DeepSeek V3' }],
      prepareCall: async (config: any) => ({
        config,
        async *stream(opts: any) {
          if (seenOpenings.length === 0) {
            const firstUser = opts.messages.find((m: any) => m.role === 'user');
            const text = typeof firstUser?.content === 'string'
              ? firstUser.content
              : Array.isArray(firstUser?.content)
                ? firstUser.content.map((b: any) => b?.text ?? '').join('')
                : '';
            seenOpenings.push(text);
          }
          const hasTrends = seenOpenings[0]?.includes('recent_player_trends');
          const last = opts.messages.at(-1);
          const tc = last?.role === 'user'
            ? { id: 'c1', name: 'fight_report', args: { hero: 'axe' } }
            : {
                id: 'c2',
                name: 'submit_review',
                args: {
                  verdict: hasTrends
                    ? 'Across 3 recent games you averaged 50 CS in lane and won the 15:05 fight.'
                    : 'Won the midgame fight at 15:05 and took mid tower.',
                  highlights: [],
                  findings: [],
                  game_plan: {
                    main_reason: 'your_play',
                    why: 'Axe won the 15:05 fight.',
                    tempo_check: [
                      { phase: 'early', should: 'Secure top lane.', actual: 'Axe played top lane.', evidence: [{ refs: ['overview'], fact: 'One fight happened.' }] },
                      { phase: 'mid', should: 'Win midgame fights.', actual: 'Won fight at 15:05.', evidence: [{ refs: ['overview'], fact: 'Radiant won the fight.' }] },
                    ],
                  },
                  blind_spots: ['Fog of war'],
                },
              };
          yield {
            type: 'block-end',
            index: 0,
            block: { type: 'tool-call', id: tc.id, name: tc.name, arguments: JSON.stringify(tc.args) },
          };
          yield { type: 'finish', reason: { kind: 'tool-use' } };
        },
      }),
    });

    const dir = mkdtempSync(join(tmpdir(), 'dsh-trends-568-'));
    try {
      const store = createTraceStore(createFileStore(join(dir, 'traces')));
      await store.put(String(CURRENT_MATCH_ID), gzipSync(Buffer.from(JSON.stringify(CURRENT_TRACE))));
      await store.put('9200011', gzipSync(Buffer.from(JSON.stringify(HIST_TRACE_1))));
      await store.put('9200012', gzipSync(Buffer.from(JSON.stringify(HIST_TRACE_2))));
      await store.put('9200013', gzipSync(Buffer.from(JSON.stringify(HIST_TRACE_3))));

      const seenOpenings: string[] = [];
      const fetchImpl = vi.fn(async (url: any) => {
        const u = String(url);
        if (u.includes(`api.opendota.com/api/matches/${CURRENT_MATCH_ID}`)) {
          return new Response(JSON.stringify(makeMatchDetail(CURRENT_MATCH_ID, 77712345)), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (u === 'https://dota2.ai/api/agent/players/77712345/recent') {
          return new Response(JSON.stringify({
            account_id: 77712345,
            matches: [
              { match_id: CURRENT_MATCH_ID, hero: { id: 2 } },
              { match_id: 9200011, hero: { id: 2 } },
              { match_id: 9200012, hero: { id: 2 } },
              { match_id: 9200013, hero: { id: 2 } },
            ],
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
      });

      const dsh = createDshService({
        ctx: {
          llm: makeDshLlm(seenOpenings),
          agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
        },
        config: { homeDir: dir, apiBase: 'https://dota2.ai' },
        fetchImpl: fetchImpl as any,
        llmPrimitives: undefined,
      });

      const started = await dsh.replay.review({ match_id: CURRENT_MATCH_ID, hero: 'axe', lang: 'en' });
      expect(['reviewing', 'ready']).toContain(started.status);
      await vi.waitFor(async () => {
        const res = await dsh.replay.review({ match_id: CURRENT_MATCH_ID, hero: 'axe', lang: 'en' });
        expect(res.status).toBe('ready');
      }, { timeout: 5000 });

      expect(fetchImpl.mock.calls.some(([u]) => String(u) === 'https://dota2.ai/api/agent/players/77712345/recent')).toBe(true);
      const payload = parseOpeningPayload(seenOpenings[0]);
      expect(payload?.recent_player_trends?.games_parsed).toBe(3);
      expect(payload?.recent_player_trends?.laning?.avg_last_hits_at_10).toEqual({ value: 50, sample_games: 3 });
      await dsh.shutdown();

      // Also verify graceful degradation in DSH when /recent returns 503.
      const dir2 = mkdtempSync(join(tmpdir(), 'dsh-trends-fallback-'));
      try {
        const store2 = createTraceStore(createFileStore(join(dir2, 'traces')));
        await store2.put(String(CURRENT_MATCH_ID), gzipSync(Buffer.from(JSON.stringify(CURRENT_TRACE))));
        const fallbackOpenings: string[] = [];
        const fetchFailingRecent = vi.fn(async (url: any) => {
          const u = String(url);
          if (u.includes(`api.opendota.com/api/matches/${CURRENT_MATCH_ID}`)) {
            return new Response(JSON.stringify(makeMatchDetail(CURRENT_MATCH_ID, 77712345)), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ error: 'upstream_down' }), { status: 503 });
        });
        const dsh2 = createDshService({
          ctx: {
            llm: makeDshLlm(fallbackOpenings),
            agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
          },
          config: { homeDir: dir2, apiBase: 'https://dota2.ai' },
          fetchImpl: fetchFailingRecent as any,
          llmPrimitives: undefined,
        });
        await dsh2.replay.review({ match_id: CURRENT_MATCH_ID, hero: 'axe', lang: 'en' });
        await vi.waitFor(async () => {
          const res = await dsh2.replay.review({ match_id: CURRENT_MATCH_ID, hero: 'axe', lang: 'en' });
          expect(res.status).toBe('ready');
        }, { timeout: 5000 });
        expect(parseOpeningPayload(fallbackOpenings[0])?.recent_player_trends).toBeUndefined();
        await dsh2.shutdown();
      } finally {
        rmSync(dir2, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('PR4-A: injects only same-role trends on 10-hero traces, omits when same-role < 3, excludes Turbo, and resumes checkpoints idempotently', async () => {
    const TS_742A = Math.floor(Date.parse('2026-11-28T00:00:00Z') / 1000);
    const TS_741F = Math.floor(Date.parse('2026-10-15T00:00:00Z') / 1000);

    const buildTenHeroTrace = (matchId: number, axeLh: number, cmLh: number) => {
      const b = createTraceBuilder();
      const rad = [
        { hero: 'phantom_assassin', slot: 0, x: 4000, y: -4000, lh: 65 },
        { hero: 'lina', slot: 1, x: 0, y: 0, lh: 60 },
        { hero: 'axe', slot: 2, x: -5000, y: 4000, lh: axeLh },
        { hero: 'lion', slot: 3, x: -4800, y: 3900, lh: 8 },
        { hero: 'crystal_maiden', slot: 4, x: 3900, y: -3900, lh: cmLh },
      ];
      const dire = [
        { hero: 'juggernaut', slot: 5, x: -4700, y: 4100, lh: 55 },
        { hero: 'zuus', slot: 6, x: 200, y: 200, lh: 52 },
        { hero: 'tidehunter', slot: 7, x: 4200, y: -3800, lh: 45 },
        { hero: 'rubick', slot: 8, x: 4100, y: -3700, lh: 6 },
        { hero: 'witch_doctor', slot: 9, x: -4600, y: 4200, lh: 4 },
      ];
      for (let t = 0; t <= 1260; t += 1) {
        for (const r of rad) b.addState(heroState(t, r.hero, 2, r.slot, { x: t < 600 ? r.x : 0, y: t < 600 ? r.y : 0 }));
        for (const d of dire) b.addState(heroState(t, d.hero, 3, d.slot, { x: t < 600 ? d.x : 120, y: t < 600 ? d.y : 0, life_state: t >= 905 && t <= 935 ? 2 : 0 }));
      }
      let seq = 1;
      for (const r of rad) b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 590, attacker: `npc_dota_hero_${r.hero}`, attacker_hero: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_team: 3, last_hits: r.lh }, seq++);
      for (const d of dire) b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 590, attacker: `npc_dota_hero_${d.hero}`, attacker_hero: true, attacker_team: 3, target: 'npc_dota_creep_goodguys_melee', target_team: 2, last_hits: d.lh }, seq++);
      b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 700, target: 'npc_dota_hero_axe', target_hero: true, gold_reason: 13, value: 600 }, seq++);
      b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 700, target: 'npc_dota_hero_crystal_maiden', target_hero: true, gold_reason: 13, value: 200 }, seq++);
      b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_juggernaut', target_hero: true, value: 400 }, seq++);
      b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_juggernaut', target_hero: true }, seq++);
      b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, seq++);
      b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_crystal_maiden', attacker_hero: true, target: 'npc_dota_hero_tidehunter', target_hero: true }, seq++);
      b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 950, attacker_team: 2, target: 'npc_dota_badguys_tower1_mid' }, seq++);
      return b.finish({ match_id: matchId });
    };

    const CUR_ID = 9109000001;
    const curTrace = buildTenHeroTrace(CUR_ID, 80, 7);
    const hCore1 = buildTenHeroTrace(9109000011, 52, 5);
    const hCore2 = buildTenHeroTrace(9109000012, 54, 5);
    const hCore3 = buildTenHeroTrace(9109000013, 56, 5);
    const hSup1 = buildTenHeroTrace(9109000021, 50, 4);
    const hSup2 = buildTenHeroTrace(9109000022, 50, 6);
    const hTurbo = buildTenHeroTrace(9109000099, 99, 9);

    const cached = new Map<string, any>([
      [String(CUR_ID), curTrace],
      ['9109000011', hCore1],
      ['9109000012', hCore2],
      ['9109000013', hCore3],
      ['9109000021', hSup1],
      ['9109000022', hSup2],
      ['9109000099', hTurbo],
    ]);

    const matchDetailFor = (axeAcct: number, cmAcct: number) => ({
      match_id: CUR_ID,
      start_time: TS_742A,
      game_mode: 22,
      radiant_win: true,
      duration: 1260,
      players: [
        { player_slot: 0, isRadiant: true, hero_id: 44, account_id: 111111 },
        { player_slot: 1, isRadiant: true, hero_id: 25, account_id: 222222 },
        { player_slot: 2, isRadiant: true, hero_id: 2, account_id: axeAcct },
        { player_slot: 3, isRadiant: true, hero_id: 26, account_id: 444444 },
        { player_slot: 4, isRadiant: true, hero_id: 5, account_id: cmAcct },
        { player_slot: 128, isRadiant: false, hero_id: 8, account_id: 555555 },
        { player_slot: 129, isRadiant: false, hero_id: 22, account_id: 666666 },
        { player_slot: 130, isRadiant: false, hero_id: 29, account_id: 777777 },
        { player_slot: 131, isRadiant: false, hero_id: 86, account_id: 888888 },
        { player_slot: 132, isRadiant: false, hero_id: 30, account_id: 999999 },
      ],
    });

    const recentRows = {
      matches: [
        { match_id: CUR_ID, hero: { id: 2 }, game_mode: 22, start_time: TS_742A },
        { match_id: 9109000099, hero: { id: 2 }, game_mode: 23, mode: { en: 'Turbo' }, start_time: TS_742A }, // Turbo -> excluded
        { match_id: 9109000011, hero: { id: 2 }, game_mode: 22, start_time: TS_742A },
        { match_id: 9109000012, hero: { id: 2 }, game_mode: 22, start_time: TS_742A },
        { match_id: 9109000013, hero: { id: 2 }, game_mode: 22, start_time: TS_741F },
        { match_id: 9109000021, hero: { id: 5 }, game_mode: 22, start_time: TS_742A },
        { match_id: 9109000022, hero: { id: 5 }, game_mode: 22, start_time: TS_742A },
      ],
    };

    // 1. Core hero (Axe, Pos 3) gets ONLY the 3 core games (mean 54 CS, cross_patch: true) and resumes checkpoint cleanly on turn 2.
    {
      const { blobs, docs } = makeMemoryDocs();
      const readIds: string[] = [];
      const traces = {
        get: async (id: any) => {
          readIds.push(String(id));
          return cached.has(String(id)) ? cloneTrace(cached.get(String(id))) : null;
        },
      };
      const firstModel = scriptedReviewModel({ hangAfterFirstTool: true });
      const svc1 = createAgentService({
        traces,
        docs,
        complete: firstModel.complete,
        model: 'deepseek-flash',
        getMatchDetail: async () => matchDetailFor(77712345, 55500001),
        recent: { get: async () => recentRows },
      });
      await svc1.start(CUR_ID, 'axe', 'en');
      await vi.waitFor(() => expect(blobs.get(`${CUR_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.checkpoint.json`)?.run?.steps).toBe(1));
      await svc1.shutdown();

      // Turbo match trace was NEVER fetched.
      expect(readIds).not.toContain('9109000099');
      const openPayload = parseOpeningPayload(firstModel.openingMessages[0]);
      expect(openPayload?.recent_player_trends?.games_parsed).toBe(3);
      expect(openPayload?.recent_player_trends?.role_scope).toBe('core');
      expect(openPayload?.recent_player_trends?.laning?.avg_last_hits_at_10).toEqual({ value: 54, sample_games: 3 });
      expect(openPayload?.recent_player_trends?.patch_scope).toMatchObject({
        current_patch: '7.42a',
        same_patch_games: 2,
        other_patch_games: 1,
        cross_patch: true,
      });

      const resumeLogs: string[] = [];
      const recentOnResume = vi.fn(async () => recentRows);
      const secondModel = scriptedReviewModel({
        verdict: 'Across 3 recent core games you averaged 54 CS and won the 15:05 fight.',
      });
      const svc2 = createAgentService({
        traces,
        docs,
        complete: secondModel.complete,
        model: 'deepseek-flash',
        getMatchDetail: async () => matchDetailFor(77712345, 55500001),
        recent: { get: recentOnResume },
        log: (msg: string) => resumeLogs.push(msg),
      });
      await svc2.start(CUR_ID, 'axe', 'en');
      await vi.waitFor(async () => expect((await svc2.status(CUR_ID, 'axe', 'en')).status).toBe('ready'), { timeout: 5000 });

      expect(recentOnResume).not.toHaveBeenCalled();
      expect(secondModel.calls).toBe(1); // resumed cleanly on turn 2 -> strict opening/trends idempotency!
      expect(resumeLogs.some((l) => l.startsWith('deep-review resumed'))).toBe(true);
      expect(resumeLogs.find((l) => l.startsWith('deep-review ready'))).toContain('trends_games=3');
      const stored = blobs.get(`${CUR_ID}.axe.en.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`);
      expect(stored.has_player_trends).toBe(true);
      expect(stored.review.verdict).toContain('54 CS');
    }

    // 2. Support hero (Crystal Maiden, Pos 5) has only 2 support historical games (< 3): degrades to null, never injects core/mixed baseline.
    {
      const { blobs, docs } = makeMemoryDocs();
      const model = scriptedReviewModel();
      const svc = createAgentService({
        traces: { get: async (id: any) => (cached.has(String(id)) ? cloneTrace(cached.get(String(id))) : null) },
        docs,
        complete: model.complete,
        model: 'deepseek-flash',
        getMatchDetail: async () => matchDetailFor(55500001, 77712345),
        recent: { get: async () => recentRows },
      });
      await svc.start(CUR_ID, 'crystal_maiden', 'en');
      await vi.waitFor(async () => expect((await svc.status(CUR_ID, 'crystal_maiden', 'en')).status).toBe('ready'), { timeout: 5000 });

      expect(parseOpeningPayload(model.openingMessages[0])?.recent_player_trends).toBeUndefined();
      expect(blobs.get(`${CUR_ID}.crystal_maiden.en.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`).has_player_trends).toBe(false);
    }
  });

  it('P0-A: getNoCache never pins/evicts LRU traces, playerTrends streams via getNoCache with sample LRU, status() avoids trace unzips on polls, and resolvePlayerHistory gets true currentRoleGroup', async () => {
    // 1. createTraceStore.getNoCache loads traces without pinning them in LRU or evicting active traces
    const blobGets = vi.fn(async (name: string) => {
      const m = /^(\d+)\.trace\.json\.gz$/.exec(name);
      if (!m) return null;
      const id = Number(m[1]);
      if (id === CURRENT_MATCH_ID) return gzipSync(Buffer.from(JSON.stringify(CURRENT_TRACE)));
      if (id === 9200011) return gzipSync(Buffer.from(JSON.stringify(HIST_TRACE_1)));
      if (id === 9200012) return gzipSync(Buffer.from(JSON.stringify(HIST_TRACE_2)));
      if (id === 9200013) return gzipSync(Buffer.from(JSON.stringify(HIST_TRACE_3)));
      return null;
    });
    const store = createTraceStore({ get: blobGets, has: async () => true, put: async () => {} }, { keep: 1 });
    // Pin CURRENT_MATCH_ID via get()
    expect((await store.get(CURRENT_MATCH_ID))?.match_id).toBe(CURRENT_MATCH_ID);
    expect(blobGets).toHaveBeenCalledTimes(1);
    // Scan 3 historical traces via getNoCache() -> must NOT evict CURRENT_MATCH_ID!
    expect((await store.getNoCache(9200011))?.match_id).toBe(9200011);
    expect((await store.getNoCache(9200012))?.match_id).toBe(9200012);
    expect((await store.getNoCache(9200013))?.match_id).toBe(9200013);
    expect(blobGets).toHaveBeenCalledTimes(4);
    // Active CURRENT_MATCH_ID is STILL cached in LRU (0 extra blobGets)!
    expect((await store.get(CURRENT_MATCH_ID))?.match_id).toBe(CURRENT_MATCH_ID);
    expect(blobGets).toHaveBeenCalledTimes(4);
    // Calling getNoCache on 9200011 again hits blob store because it was NOT pinned in LRU
    expect((await store.getNoCache(9200011))?.match_id).toBe(9200011);
    expect(blobGets).toHaveBeenCalledTimes(5);

    // 2. service.playerTrends streams via getNoCache (0 traces.get calls) and caches compact samples
    const cached = new Map<string, any>([
      [String(CURRENT_MATCH_ID), CURRENT_TRACE],
      ['9200011', HIST_TRACE_1],
      ['9200012', HIST_TRACE_2],
      ['9200013', HIST_TRACE_3],
    ]);
    const getSpy = vi.fn(async (id: any) => (cached.has(String(id)) ? cloneTrace(cached.get(String(id))) : null));
    const getNoCacheSpy = vi.fn(async (id: any) => (cached.has(String(id)) ? cloneTrace(cached.get(String(id))) : null));
    const hasSpy = vi.fn(async (id: any) => cached.has(String(id)));
    const historyArgs: any[] = [];
    const { docs } = makeMemoryDocs();
    const model = scriptedReviewModel();
    const tenPlayerMatch = {
      match_id: CURRENT_MATCH_ID,
      radiant_win: true,
      duration: 1860,
      players: [
        { player_slot: 0, isRadiant: true, hero_id: 2, lane_role: 3, is_roaming: false, gold_per_min: 540, last_hits: 210, account_id: 77712345 },
        { player_slot: 1, isRadiant: true, hero_id: 26, lane_role: 3, is_roaming: false, gold_per_min: 280, last_hits: 35, account_id: 222222 },
        { player_slot: 2, isRadiant: true, hero_id: 44, lane_role: 1, is_roaming: false, gold_per_min: 620, last_hits: 260, account_id: 333331 },
        { player_slot: 3, isRadiant: true, hero_id: 11, lane_role: 2, is_roaming: false, gold_per_min: 590, last_hits: 240, account_id: 333332 },
        { player_slot: 4, isRadiant: true, hero_id: 5, lane_role: 1, is_roaming: false, gold_per_min: 250, last_hits: 30, account_id: 333333 },
        { player_slot: 128, isRadiant: false, hero_id: 25, lane_role: 2, is_roaming: false, gold_per_min: 560, last_hits: 220, account_id: 444441 },
        { player_slot: 129, isRadiant: false, hero_id: 22, lane_role: 3, is_roaming: false, gold_per_min: 480, last_hits: 180, account_id: 444442 },
        { player_slot: 130, isRadiant: false, hero_id: 8, lane_role: 1, is_roaming: false, gold_per_min: 600, last_hits: 250, account_id: 444443 },
        { player_slot: 131, isRadiant: false, hero_id: 86, lane_role: 3, is_roaming: false, gold_per_min: 290, last_hits: 40, account_id: 444444 },
        { player_slot: 132, isRadiant: false, hero_id: 30, lane_role: 1, is_roaming: false, gold_per_min: 260, last_hits: 28, account_id: 444445 },
      ],
    };
    const svc = createAgentService({
      traces: { get: getSpy, getNoCache: getNoCacheSpy, has: hasSpy },
      docs,
      complete: model.complete,
      model: 'deepseek-flash',
      getMatchDetail: async (id: number) => (id === CURRENT_MATCH_ID ? tenPlayerMatch : makeMatchDetail(id, 77712345)),
      resolvePlayerHistory: async (args: any) => {
        historyArgs.push(args);
        return null;
      },
    });

    const recentList = [
      { match_id: 9200011, hero: { id: 2 } },
      { match_id: 9200012, hero: { id: 2 } },
      { match_id: 9200013, hero: { id: 2 } },
    ];
    const tr1 = await svc.playerTrends(recentList);
    expect(tr1?.games_parsed).toBe(3);
    expect(getSpy).not.toHaveBeenCalled();
    expect(getNoCacheSpy).toHaveBeenCalledTimes(3);
    // 2nd playerTrends call hits compact non-PII sample cache (0 extra trace reads!)
    const tr2 = await svc.playerTrends(recentList);
    expect(tr2?.games_parsed).toBe(3);
    expect(getNoCacheSpy).toHaveBeenCalledTimes(3);

    // 3. reviewRunner passes true `currentRoleGroup` (not broken `inferRoleGroup(currentRole)`) to resolvePlayerHistory,
    //    and status() polling avoids unzipping traces once running or stored!
    await svc.start(CURRENT_MATCH_ID, 'axe', 'en');
    await vi.waitFor(async () => expect((await svc.status(CURRENT_MATCH_ID, 'axe', 'en')).status).toBe('ready'), { timeout: 5000 });
    expect(historyArgs).toHaveLength(1);
    expect(historyArgs[0].roleGroup).toBe('core');

    // Polling status() for an already-ready review uses hasTrace + stored/mem lookup -> ZERO traces.get() calls!
    const getsBeforePoll = getSpy.mock.calls.length;
    const polled = await svc.status(CURRENT_MATCH_ID, 'axe', 'en');
    expect(polled.status).toBe('ready');
    expect(getSpy.mock.calls.length).toBe(getsBeforePoll);

    // Unknown hero still falls through cleanly and returns unknown_hero
    const unknown = await svc.status(CURRENT_MATCH_ID, 'pudge', 'en');
    expect(unknown.status).toBe('unknown_hero');
  });
});
