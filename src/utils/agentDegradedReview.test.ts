import { afterAll, describe, expect, it, vi } from 'vitest';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEGRADED_BLIND_SPOTS,
  DEGRADED_EXCLUDED_TOOLS,
  DEGRADED_SOURCE_MODE,
  DEGRADED_TOOL_NAMES,
  buildDegradedMatchBrief,
  canUseDegradedOpenDota,
  createDegradedToolkit,
  degradedHeroes,
  loadXpLevelThresholds,
  resolveDegradedRef,
} from '../../lib/agent/matchJsonAdapter.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { runDeepReview } from '../../lib/agent/review/run.js';
import { DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/review/schema.js';
import {
  DEGRADED_SUPPORTED_FOCUS_DOMAINS,
  DEGRADED_UNSUPPORTED_FOCUS_DOMAINS,
  runFocusCheck,
} from '../../lib/agent/focusCheck.js';
import { createAgentService, createFileTraceStore } from '../../lib/agent/service.js';
import { createFileStore, createJsonStore } from '../../lib/agent/stores.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { replayReview } from '../../lib/agent/replayTool.js';

const root = mkdtempSync(join(tmpdir(), 'agent-degraded-test-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const parsedMatch = JSON.parse(readFileSync(new URL('../fixtures/match9035042364.parsed.json', import.meta.url), 'utf8'));
const unparsedMatch = JSON.parse(readFileSync(new URL('../fixtures/match9035042364.unparsed.json', import.meta.url), 'utf8'));
const MATCH_ID = String(parsedMatch.match_id);
const HEROES = degradedHeroes(parsedMatch);
const SAMPLE_HERO = HEROES[0].hero;

/** Scripted LLM `complete` for full end-to-end degraded review + chat runs (real verifyReview + verifyText). */
function makeDegradedComplete(heroKey: string, mode: 'review' | 'chat' = 'review') {
  let turn = 0;
  const seen: Array<{ system: string; toolNames: string[] }> = [];
  const complete = async ({ system, tools }: any) => {
    seen.push({ system: String(system ?? ''), toolNames: (tools ?? []).map((t: any) => t.name ?? t.function?.name) });
    turn += 1;
    if (mode === 'chat') {
      if (turn === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'tc1', name: 'lane_report', args: { hero: heroKey } }],
          usage: { input: 60, output: 20 },
        };
      }
      return {
        text: 'Based on the OpenDota parsed lane summary, focus on securing early farm.',
        toolCalls: [],
        usage: { input: 80, output: 40 },
      };
    }
    if (turn === 1) {
      return {
        text: '',
        toolCalls: [
          { id: 'c1', name: 'draft_and_timing', args: { hero: heroKey } },
          { id: 'c2', name: 'lane_report', args: { hero: heroKey } },
          { id: 'c3', name: 'economy_and_tempo', args: { hero: heroKey } },
        ],
        usage: { input: 100, output: 50 },
      };
    }
    const allyHero = HEROES.find((h: any) => h.hero === heroKey)!;
    const enemyHero = HEROES.find((h: any) => h.team !== allyHero.team)!;
    const review = {
      verdict: 'OpenDota parsed review completed without replay micro.',
      highlights: [
        {
          title: 'OpenDota lane summary',
          detail: 'Lane metrics from OpenDota parsed match records.',
          evidence: [{ refs: [`od:lane:${heroKey}`], fact: 'OpenDota lane metrics recorded.' }],
        },
      ],
      draft_blueprint: {
        our_strengths: 'Lineup draft summary from OpenDota.',
        our_weaknesses: 'Replay micro unavailable.',
        win_condition: 'Convert midgame economy into towers.',
        my_team_roles: [{ hero: allyHero.en, job: 'Scale economy and pressure lanes.' }],
        enemy_roles: [{ hero: enemyHero.en, job: 'Contest midgame map control.' }],
        teamfight_plan: 'Play around macro timings.',
      },
      game_plan: {
        main_reason: 'your_play',
        why: 'Observed from OpenDota parsed gold and tower records.',
        evidence: [{ refs: ['od:overview'], fact: 'OpenDota match overview summary.' }],
      },
      findings: [],
      chapters: [
        {
          topic: 'laning',
          title: 'Laning',
          analysis: 'Laning summary grounded in OpenDota lane benchmarks.',
          evidence: [{ refs: [`od:lane:${heroKey}`], fact: 'OpenDota lane report.' }],
        },
        {
          topic: 'midgame',
          title: 'Midgame',
          analysis: 'Midgame economy and objective pacing from OpenDota logs.',
          evidence: [{ refs: [`od:economy:${heroKey}`], fact: 'OpenDota economy and tempo report.' }],
        },
      ],
      blind_spots: [],
    };
    return {
      text: '',
      toolCalls: [{ id: 'c4', name: 'submit_review', args: review }],
      usage: { input: 120, output: 180 },
    };
  };
  return { complete, seen };
}

describe('OpenDota-parsed degraded mode detection & toolkit honesty', () => {
  it('canUseDegradedOpenDota requires od_data.has_parsed=true, 10 players, and parsed time-series', () => {
    expect(canUseDegradedOpenDota(parsedMatch)).toBe(true);
    expect(canUseDegradedOpenDota(unparsedMatch)).toBe(false);
    expect(canUseDegradedOpenDota(null)).toBe(false);
    expect(canUseDegradedOpenDota({ ...parsedMatch, od_data: { has_parsed: false } })).toBe(false);
    expect(canUseDegradedOpenDota({ ...parsedMatch, players: parsedMatch.players.slice(0, 9) })).toBe(false);
    expect(canUseDegradedOpenDota({
      ...parsedMatch,
      radiant_gold_adv: null,
      players: parsedMatch.players.map((p: any) => ({ ...p, gold_t: [], lh_t: [], xp_t: [] })),
    })).toBe(false);
  });

  it('createDegradedToolkit exposes ONLY honest OpenDota tools, excludes 1Hz tools, and returns od:* refs + gaps', () => {
    const kit = createDegradedToolkit(parsedMatch, SAMPLE_HERO, { lang: 'en' });
    expect(kit).not.toBeNull();
    const names = kit!.tools.map((t: any) => t.name).sort();
    expect(names).toEqual([...DEGRADED_TOOL_NAMES].sort());

    // Strictly excludes every 1Hz replay tool
    for (const excluded of DEGRADED_EXCLUDED_TOOLS) {
      expect(names).not.toContain(excluded);
      const res: any = kit!.runTool(excluded, {});
      expect(res).toMatchObject({ error: 'unavailable_in_degraded_mode', source_mode: DEGRADED_SOURCE_MODE });
    }

    // Call each supported tool and verify read_from + od:* ref + gaps
    const toolChecks: Array<[string, Record<string, any>, (r: any) => any]> = [
      ['match_overview', {}, (r) => r],
      ['key_moments', { hero: SAMPLE_HERO }, (r) => r],
      ['draft_and_timing', { hero: SAMPLE_HERO }, (r) => r.draft],
      ['lane_report', { hero: SAMPLE_HERO }, (r) => r],
      ['economy_and_tempo', { hero: SAMPLE_HERO }, (r) => r.tempo],
      ['item_analysis', { hero: SAMPLE_HERO }, (r) => r.item_timeline],
      ['power_spikes', { hero: SAMPLE_HERO }, (r) => r],
      ['ward_report', { hero: SAMPLE_HERO }, (r) => r],
      ['roshan_report', { hero: SAMPLE_HERO }, (r) => r],
      ['macro_report', { hero: SAMPLE_HERO }, (r) => r],
      ['skill_build', { hero: SAMPLE_HERO }, (r) => r],
    ];
    for (const [name, args, pick] of toolChecks) {
      const res: any = kit!.runTool(name, args);
      const body = pick(res);
      expect(body?.read_from, name).toBe(DEGRADED_SOURCE_MODE);
      expect(typeof body?.ref, name).toBe('string');
      expect(body.ref.startsWith('od:'), name).toBe(true);
      // Evidence REF regex allows at most 3 colons (4 segments)
      expect(body.ref.split(':').length, name).toBeLessThanOrEqual(4);
      expect(Array.isArray(body.gaps) && body.gaps.length > 0, name).toBe(true);
    }

    const brief = buildDegradedMatchBrief(parsedMatch, SAMPLE_HERO, 'en');
    expect(brief).toMatchObject({
      match_id: Number(MATCH_ID),
      player_hero: SAMPLE_HERO,
      source_mode: DEGRADED_SOURCE_MODE,
    });
    expect(Array.isArray(brief?.gaps) && brief!.gaps.length > 0).toBe(true);
  });

  it('resolveDegradedRef and evidence.resolveRef deterministically recompute od:* cards from match JSON', () => {
    const refs = [
      'od:overview',
      `od:moments:${SAMPLE_HERO}`,
      `od:draft:${SAMPLE_HERO}`,
      `od:lane:${SAMPLE_HERO}`,
      `od:economy:${SAMPLE_HERO}`,
      `od:items:${SAMPLE_HERO}`,
      `od:spikes:${SAMPLE_HERO}`,
      `od:wards:${SAMPLE_HERO}`,
      `od:roshan:${SAMPLE_HERO}`,
      `od:macro:${SAMPLE_HERO}`,
      `od:skill_build:${SAMPLE_HERO}`,
    ];
    if (Array.isArray(parsedMatch.teamfights) && parsedMatch.teamfights.length > 0) {
      refs.push('od:fight:1');
    }
    for (const ref of refs) {
      const direct = resolveDegradedRef(parsedMatch, ref, { hero: SAMPLE_HERO, lang: 'en' });
      const viaEvidence = resolveRef(null, ref, { hero: SAMPLE_HERO, lang: 'en', match: parsedMatch });
      expect(direct, ref).not.toBeNull();
      expect(direct?.record?.read_from, ref).toBe(DEGRADED_SOURCE_MODE);
      expect(viaEvidence, ref).toEqual(direct);
    }
    expect(resolveDegradedRef(parsedMatch, 'death:axe:1', { hero: SAMPLE_HERO })).toBeNull();
  });
});

describe('runDeepReview in degraded mode preserves verifyReview & mandatory blind spots', () => {
  it('tags source_mode=opendota_parsed_only, injects degraded system addendum, and forces DEGRADED_BLIND_SPOTS', async () => {
    const { complete, seen } = makeDegradedComplete(SAMPLE_HERO, 'review');

    const result: any = await runDeepReview({
      degradedMatch: parsedMatch,
      hero: SAMPLE_HERO,
      lang: 'en',
      complete,
    });

    expect(result.status).toBe('ok');
    expect(result.source_mode).toBe(DEGRADED_SOURCE_MODE);
    expect(result.review.source_mode).toBe(DEGRADED_SOURCE_MODE);
    // System message includes degraded addendum
    expect(seen[0].system).toContain('OpenDota');
    // Excluded 1Hz tools are NOT sent to the model
    for (const excluded of DEGRADED_EXCLUDED_TOOLS) {
      expect(seen[0].toolNames).not.toContain(excluded);
    }
    // Mandatory DEGRADED_BLIND_SPOTS are always present even though model submitted blind_spots: []
    for (const spot of DEGRADED_BLIND_SPOTS('en')) {
      expect(result.review.blind_spots).toContain(spot);
    }
  });
});

describe('Agent service, focusCheck, replayTool & router in degraded mode', () => {
  function makeDegradedService({ match, traceDir, docDir, complete }: any) {
    const traces = createFileTraceStore(traceDir);
    const docs = createJsonStore(createFileStore(docDir));
    return {
      traces,
      docs,
      service: createAgentService({
        traces,
        docs,
        getMatchDetail: async () => match,
        complete: complete ?? makeDegradedComplete(SAMPLE_HERO, 'review').complete,
      }),
    };
  }

  it('stores degraded reviews separately (.od.review.json), supersedes with .dem trace later, and blocks Party Recap & unparsed expired matches', async () => {
    const traceDir = mkdtempSync(join(root, 'svc-trace-'));
    const docDir = mkdtempSync(join(root, 'svc-doc-'));
    const { docs, service } = makeDegradedService({
      match: parsedMatch,
      traceDir,
      docDir,
      complete: makeDegradedComplete(SAMPLE_HERO, 'review').complete,
    });

    // Mark match as replay_gone (expired >14d)
    await docs.put(`${MATCH_ID}.parse.json`, { state: 'failed', reason: 'replay_gone', verified_gone: true, at: Date.now() });

    const avail = await service.availability(MATCH_ID);
    expect(avail.trace).toBe(false);
    expect(avail.degraded_available).toBe(true);
    expect(avail.heroes.length).toBe(10);

    // Party Match Recap MUST remain strictly .dem-only!
    expect(await service.teamAuditStatus(MATCH_ID, { side: 'radiant', lang: 'en' })).toEqual({ status: 'no_trace' });
    expect(await service.teamAuditStart(MATCH_ID, { side: 'radiant', lang: 'en' })).toEqual({ status: 'no_trace' });

    // Solo Deep Review succeeds in degraded mode and stores under .od.review.json
    const started: any = await service.start(MATCH_ID, SAMPLE_HERO, 'en');
    expect(['running', 'ready']).toContain(started.status);
    let st: any = await service.status(MATCH_ID, SAMPLE_HERO, 'en');
    for (let i = 0; i < 40 && st.status === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 15));
      st = await service.status(MATCH_ID, SAMPLE_HERO, 'en');
    }
    expect(st.status).toBe('ready');
    expect(st.source_mode).toBe(DEGRADED_SOURCE_MODE);
    expect(st.review.source_mode).toBe(DEGRADED_SOURCE_MODE);
    for (const spot of DEGRADED_BLIND_SPOTS('en')) {
      expect(st.review.blind_spots).toContain(spot);
    }

    // Verify stored under separate .od.review.json key (NOT full .dem review key!)
    const odKey = `${MATCH_ID}.${SAMPLE_HERO}.en.p${DEEP_REVIEW_PROMPT_VERSION}.od.review.json`;
    const demKey = `${MATCH_ID}.${SAMPLE_HERO}.p${DEEP_REVIEW_PROMPT_VERSION}.review.json`;
    expect(await docs.get(odKey)).not.toBeNull();
    expect(await docs.get(demKey)).toBeNull();

    // Evidence resolution works for od:* refs without a trace
    const ev: any = await service.evidence(MATCH_ID, SAMPLE_HERO, 'en', 'od:overview');
    expect(ev.status).toBe('ok');
    expect(ev.record?.read_from).toBe(DEGRADED_SOURCE_MODE);

    // Chat works in degraded mode with its own fresh scripted complete
    const chatSvc = makeDegradedService({
      match: parsedMatch,
      traceDir,
      docDir,
      complete: makeDegradedComplete(SAMPLE_HERO, 'chat').complete,
    }).service;
    const chatRes: any = await chatSvc.chat({
      matchId: MATCH_ID,
      hero: SAMPLE_HERO,
      lang: 'en',
      question: 'How was my laning?',
      history: [],
    });
    expect(chatRes).toMatchObject({ status: 'ok', source_mode: DEGRADED_SOURCE_MODE });
    expect(typeof chatRes.text).toBe('string');

    // Now drop a real .dem trace into traceDir -> full .dem supersedes degraded mode!
    const traceMatchId = '9100904020';
    copyFileSync(
      new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url),
      join(traceDir, `${traceMatchId}.trace.json.gz`),
    );
    await docs.put(`${traceMatchId}.parse.json`, { state: 'failed', reason: 'replay_gone', verified_gone: true, at: Date.now() });
    await docs.put(`${traceMatchId}.beastmaster.en.p${DEEP_REVIEW_PROMPT_VERSION}.od.review.json`, {
      status: 'ready',
      source_mode: DEGRADED_SOURCE_MODE,
      review: { schema: 'dota2.ai/deep-review@1', verdict: 'Old degraded', findings: [], chapters: [{ topic: 'laning', title: 'L', analysis: 'S', evidence: [] }] },
    });
    const availAfter = await service.availability(traceMatchId);
    expect(availAfter.trace).toBe(true);
    expect(availAfter.degraded_available).toBe(false);
    expect(await service.status(traceMatchId, 'beastmaster', 'en')).toEqual({ status: 'none' });

    // Unparsed expired match stays strictly scoreboard-only
    const unpTraceDir = mkdtempSync(join(root, 'svc-unp-trace-'));
    const unpDocDir = mkdtempSync(join(root, 'svc-unp-doc-'));
    const unp = makeDegradedService({ match: unparsedMatch, traceDir: unpTraceDir, docDir: unpDocDir });
    await unp.docs.put(`${MATCH_ID}.parse.json`, { state: 'failed', reason: 'replay_gone', verified_gone: true, at: Date.now() });
    const unpAvail = await unp.service.availability(MATCH_ID);
    expect(unpAvail.trace).toBe(false);
    expect(unpAvail.degraded_available).toBe(false);
    expect(await unp.service.start(MATCH_ID, SAMPLE_HERO, 'en')).toEqual({ status: 'no_trace' });
    expect(await unp.service.chat({
      matchId: MATCH_ID,
      hero: SAMPLE_HERO,
      lang: 'en',
      question: 'Why did I lose?',
      history: [],
    })).toEqual({ status: 'no_trace' });
  });

  it('focusCheck runs on OpenDota-supported domains and returns 0-LLM not_triggered for 1Hz micro domains', async () => {
    const llmCalls = vi.fn(async () => ({
      text: JSON.stringify({
        verdict: 'practiced',
        commentary: 'Lane metrics from OpenDota look solid for this game.',
        refs: [`od:lane:${SAMPLE_HERO}`],
      }),
      toolCalls: [],
      usage: { input: 50, output: 30 },
    }));

    // 1Hz domains return honest not_triggered with 0 LLM calls
    for (const domain of DEGRADED_UNSUPPORTED_FOCUS_DOMAINS) {
      const res: any = await runFocusCheck({
        degradedMatch: parsedMatch,
        hero: SAMPLE_HERO,
        focus: {
          title: 'Hold disable',
          cue: 'Enemy core activates BKB',
          action: 'Hold stun for key target',
          check_domain: domain,
        },
        lang: 'en',
        complete: llmCalls,
      });
      expect(res.status).toBe('ok');
      expect(res.verdict).toBe('not_triggered');
      expect(res.source_mode).toBe(DEGRADED_SOURCE_MODE);
      expect(res.commentary).toMatch(/replay|14 days|OpenDota/i);
    }
    expect(llmCalls).not.toHaveBeenCalled();

    // OpenDota-supported domain executes with OpenDota facts
    expect(DEGRADED_SUPPORTED_FOCUS_DOMAINS.has('laning_trading')).toBe(true);
    const sup: any = await runFocusCheck({
      degradedMatch: parsedMatch,
      hero: SAMPLE_HERO,
      focus: {
        title: 'Lane farm',
        cue: 'During the first ten minutes',
        action: 'Prioritize contested lane creeps',
        check_domain: 'laning_trading',
      },
      lang: 'en',
      complete: llmCalls,
    });
    expect(sup.status).toBe('ok');
    expect(sup.verdict).toBe('practiced');
    expect(sup.source_mode).toBe(DEGRADED_SOURCE_MODE);
    expect(llmCalls).toHaveBeenCalledTimes(1);
  });

  it('replayReview & router.forRequest.ask surface source_mode and distinguish replay_gone vs no_trace', async () => {
    // 1. replayReview on degraded-available expired match proceeds to pick_hero / ready with source_mode
    const degradedApi = {
      read: () => ({ ok: true }),
      validMatch: (id: string) => /^[1-9]\d{0,12}$/.test(id),
      availability: async () => ({
        trace: false,
        degraded_available: true,
        can_parse: true,
        model_configured: true,
        heroes: HEROES,
        parse: { status: 'failed', reason: 'replay_gone' },
      }),
      status: async () => ({
        status: 'ready',
        source_mode: DEGRADED_SOURCE_MODE,
        review: {
          verdict: 'OpenDota review verdict',
          source_mode: DEGRADED_SOURCE_MODE,
          findings: [],
          chapters: [],
          blind_spots: DEGRADED_BLIND_SPOTS('en'),
        },
      }),
      prepare: async () => ({ status: 200, body: { status: 'failed', reason: 'replay_gone' } }),
      start: async () => ({ status: 202, body: { status: 'running', source_mode: DEGRADED_SOURCE_MODE } }),
    };

    const pick = await replayReview(degradedApi as any, { match_id: MATCH_ID });
    expect(pick).toMatchObject({ status: 'pick_hero', source_mode: DEGRADED_SOURCE_MODE });

    const ready = await replayReview(degradedApi as any, { match_id: MATCH_ID, hero: SAMPLE_HERO });
    expect(ready).toMatchObject({ status: 'ready', source_mode: DEGRADED_SOURCE_MODE });

    // 2. replayReview on expired unparsed match reports parse failure (`replay_gone`) cleanly
    const goneApi = {
      ...degradedApi,
      availability: async () => ({
        trace: false,
        degraded_available: false,
        can_parse: true,
        model_configured: true,
        heroes: [],
        parse: { status: 'failed', reason: 'replay_gone' },
      }),
    };
    expect(await replayReview(goneApi as any, { match_id: MATCH_ID, hero: SAMPLE_HERO }))
      .toMatchObject({ status: 'failed', stage: 'parse', reason: 'replay_gone' });

    // 3. router.forRequest(...).ask distinguishes replay_gone vs no_trace, and allows degraded ask
    const traceDir = mkdtempSync(join(root, 'rtr-trace-'));
    const docDir = mkdtempSync(join(root, 'rtr-doc-'));
    const { docs, service } = makeDegradedService({ match: unparsedMatch, traceDir, docDir });
    const router = createAgentRouter({ service, resolveClientIp: () => '127.0.0.1' } as any);
    const reqApi = (router as any).forRequest({ ip: '127.0.0.1', headers: {} });

    // Before parse failure -> NOT_FOUND with reason: no_trace
    await expect(reqApi.ask(MATCH_ID, SAMPLE_HERO, 'Why?', 'en')).rejects.toMatchObject({ code: 'NOT_FOUND', reason: 'no_trace' });

    // After replay_gone on unparsed match -> NOT_FOUND with reason: replay_gone
    await docs.put(`${MATCH_ID}.parse.json`, { state: 'failed', reason: 'replay_gone', verified_gone: true, at: Date.now() });
    await expect(reqApi.ask(MATCH_ID, SAMPLE_HERO, 'Why?', 'en')).rejects.toMatchObject({ code: 'NOT_FOUND', reason: 'replay_gone' });

    // On OpenDota-parsed expired match -> ask succeeds with source_mode
    const degTraceDir = mkdtempSync(join(root, 'rtr-deg-trace-'));
    const degDocDir = mkdtempSync(join(root, 'rtr-deg-doc-'));
    const deg = makeDegradedService({
      match: parsedMatch,
      traceDir: degTraceDir,
      docDir: degDocDir,
      complete: makeDegradedComplete(SAMPLE_HERO, 'chat').complete,
    });
    await deg.docs.put(`${MATCH_ID}.parse.json`, { state: 'failed', reason: 'replay_gone', verified_gone: true, at: Date.now() });
    const degRouter = createAgentRouter({ service: deg.service, resolveClientIp: () => '127.0.0.1' } as any);
    const degReqApi = (degRouter as any).forRequest({ ip: '127.0.0.1', headers: {} });
    const asked = await degReqApi.ask(MATCH_ID, SAMPLE_HERO, 'How was my lane?', 'en');
    expect(asked).toMatchObject({
      source: DEGRADED_SOURCE_MODE,
      source_mode: DEGRADED_SOURCE_MODE,
    });
    expect(typeof asked.answer).toBe('string');
  });

  it('preserves reviewed player perspective on enemy lookups, keeps absent teamfights as null, and namespaces od_* evidence kinds', () => {
    const kit = createDegradedToolkit(parsedMatch, SAMPLE_HERO, { lang: 'en' })!;
    const heroes = degradedHeroes(parsedMatch);
    const mySeat = heroes.find((h: any) => h.hero === SAMPLE_HERO)!;
    const enemyHero = heroes.find((h: any) => h.team_id !== mySeat.team_id)!.hero;

    // 1. Enemy lookup in key_moments/draft/roshan/lane keeps reviewed player's team perspective
    const ownKm = kit.runTool('key_moments', { hero: SAMPLE_HERO });
    const enemyKm = kit.runTool('key_moments', { hero: enemyHero });
    expect(enemyKm.largest_changes?.[0]).toMatchObject({
      ref: ownKm.largest_changes[0].ref,
      my_team_deaths: ownKm.largest_changes[0].my_team_deaths,
      enemy_deaths: ownKm.largest_changes[0].enemy_deaths,
      gold_swing: ownKm.largest_changes[0].gold_swing,
      target_hero: enemyHero,
    });
    const resolvedFight = resolveDegradedRef(parsedMatch, ownKm.largest_changes[0].ref, { hero: SAMPLE_HERO, lang: 'en' });
    expect(resolvedFight?.kind).toBe('od_fight');
    expect(resolvedFight?.record.my_team_deaths).toBe(enemyKm.largest_changes[0].my_team_deaths);
    expect(resolvedFight?.record.enemy_deaths).toBe(enemyKm.largest_changes[0].enemy_deaths);

    const ownDraft = kit.runTool('draft_and_timing', { hero: SAMPLE_HERO });
    const enemyDraft = kit.runTool('draft_and_timing', { hero: enemyHero });
    expect(enemyDraft.draft.lineups.my_team.map((h: any) => h.hero)).toEqual(
      ownDraft.draft.lineups.my_team.map((h: any) => h.hero),
    );

    const ownRosh = kit.runTool('roshan_report', { hero: SAMPLE_HERO });
    const enemyRosh = kit.runTool('roshan_report', { hero: enemyHero });
    if (ownRosh.takes?.length) {
      expect(enemyRosh.takes[0].taken_by).toBe(ownRosh.takes[0].taken_by);
    }

    const resolvedLane = resolveDegradedRef(parsedMatch, `od:lane:${SAMPLE_HERO}`, { hero: SAMPLE_HERO, lang: 'en' });
    expect(resolvedLane?.kind).toBe('od_lane');
    const itemsRes = kit.runTool('item_analysis', { hero: SAMPLE_HERO });
    const firstItemRef = itemsRes.item_timeline?.items?.[0]?.ref;
    if (firstItemRef) {
      const resolvedItem = resolveDegradedRef(parsedMatch, firstItemRef, { hero: SAMPLE_HERO, lang: 'en' });
      expect(resolvedItem?.kind).toBe('od_item');
    }

    // 2. Absent match.teamfights stays null (never 0 or a turning_fight judgment)
    const noTeamfightsMatch = structuredClone(parsedMatch);
    delete noTeamfightsMatch.teamfights;
    const noTfKit = createDegradedToolkit(noTeamfightsMatch, SAMPLE_HERO, { lang: 'en' })!;
    const ovNoTf = noTfKit.runTool('match_overview', {});
    expect(ovNoTf.fights_total).toBeNull();
    expect(ovNoTf.fights_tally).toBeNull();
    expect(ovNoTf).not.toHaveProperty('turning_fight');
    expect(ovNoTf.fights_by_gold_swing).toBeNull();
    expect(ovNoTf.fights).toBeNull();
    expect(ovNoTf.gaps.some((g: any) => g.reason === 'teamfights_not_present_in_opendota_json')).toBe(true);
    const kmNoTf = noTfKit.runTool('key_moments', { hero: SAMPLE_HERO });
    expect(kmNoTf.fights_total).toBeNull();
    expect(kmNoTf.largest_changes).toBeNull();
    expect(kmNoTf.read).toBe(false);
    const econNoTf = noTfKit.runTool('economy_and_tempo', { hero: SAMPLE_HERO });
    expect(econNoTf.tempo.phases[0].fights).toBeNull();
    const briefNoTf = buildDegradedMatchBrief(noTeamfightsMatch, SAMPLE_HERO, 'en')!;
    expect(briefNoTf.fights_total).toBeNull();
    expect(briefNoTf).not.toHaveProperty('turning_fight');
    expect(briefNoTf.top_fights).toBeNull();
  });

  it('preserves unknown building data as null (never 0 or []) and emits objectives gap when objectives are absent', () => {
    const noObjMatch = structuredClone(parsedMatch);
    delete noObjMatch.objectives;
    expect(canUseDegradedOpenDota(noObjMatch)).toBe(true);

    const kit = createDegradedToolkit(noObjMatch, SAMPLE_HERO, { lang: 'en' })!;
    const ov = kit.runTool('match_overview', {});
    expect(ov.buildings).toBeNull();
    expect(ov.gaps).toContainEqual({ topic: 'objectives', reason: 'no_objectives_in_opendota_json' });

    const econ = kit.runTool('economy_and_tempo', { hero: SAMPLE_HERO });
    expect(econ.tempo.phases.length).toBeGreaterThan(0);
    for (const phase of econ.tempo.phases) {
      expect(phase.my_team_buildings_taken).toBeNull();
      expect(phase.enemy_buildings_taken).toBeNull();
    }
    expect(econ.tempo.gaps).toContainEqual({ topic: 'objectives', reason: 'no_objectives_in_opendota_json' });

    const lane = kit.runTool('lane_report', { hero: SAMPLE_HERO });
    expect(lane.t1_tower_fall).toBeNull();
    expect(lane.gaps).toContainEqual({ topic: 'objectives', reason: 'no_objectives_in_opendota_json' });

    const rosh = kit.runTool('roshan_report', { hero: SAMPLE_HERO });
    expect(rosh.takes).toBeNull();
    expect(rosh.takes_total).toBeNull();
    expect(rosh.gaps).toContainEqual({ topic: 'objectives', reason: 'no_objectives_in_opendota_json' });

    const brief = buildDegradedMatchBrief(noObjMatch, SAMPLE_HERO, 'en')!;
    expect(brief.gaps).toContainEqual({ topic: 'objectives', reason: 'no_objectives_in_opendota_json' });

    // Recomputed evidence preserves null building counts and surfaces the objectives gap
    const evOverview = resolveDegradedRef(noObjMatch, 'od:overview', { hero: SAMPLE_HERO, lang: 'en', includeGaps: true });
    expect(evOverview?.record?.buildings).toBeNull();
    expect(evOverview?.gaps).toContainEqual({ topic: 'objectives', reason: 'no_objectives_in_opendota_json' });

    const evEconomy = resolveDegradedRef(noObjMatch, `od:economy:${SAMPLE_HERO}`, { hero: SAMPLE_HERO, lang: 'en', includeGaps: true });
    expect(evEconomy?.gaps).toContainEqual({ topic: 'objectives', reason: 'no_objectives_in_opendota_json' });

    const evPhase = resolveDegradedRef(noObjMatch, `od:phase:${SAMPLE_HERO}:1`, { hero: SAMPLE_HERO, lang: 'en', includeGaps: true });
    expect(evPhase?.record?.my_team_buildings_taken).toBeNull();
    expect(evPhase?.record?.enemy_buildings_taken).toBeNull();
    expect(evPhase?.gaps).toContainEqual({ topic: 'objectives', reason: 'no_objectives_in_opendota_json' });

    expect(resolveDegradedRef(noObjMatch, 'od:building:1', { hero: SAMPLE_HERO, lang: 'en' })).toBeNull();
  });

  it('inverts stomp and stomped lane outcomes when lane_report queries an enemy lane', () => {
    // Bottom lane (lane === 1): Radiant (reviewed player's side) vs Dire (enemy side)
    const botEnemy = HEROES.find((h: any, idx: number) => h.team === 'dire' && parsedMatch.players[idx]?.lane === 1 && !parsedMatch.players[idx]?.is_roaming)!;
    expect(botEnemy).toBeTruthy();

    // Case 1: Radiant bot gets stomped (200 vs 8000 at 10:00) -> both own & enemy lookups report 'stomped'
    const stompedMatch = structuredClone(parsedMatch);
    stompedMatch.players.forEach((p: any) => {
      if (p.lane === 1 && !p.is_roaming && Array.isArray(p.gold_t)) {
        p.gold_t[10] = p.isRadiant ? 100 : 4000;
      }
    });
    const stompedKit = createDegradedToolkit(stompedMatch, SAMPLE_HERO, { lang: 'en' })!;
    const ownStomped = stompedKit.runTool('lane_report', { hero: SAMPLE_HERO });
    const enemyStomped = stompedKit.runTool('lane_report', { hero: botEnemy.hero });
    expect(ownStomped.lane_outcome).toBe('stomped');
    expect(enemyStomped.lane_outcome).toBe('stomped');
    expect(enemyStomped.lane_gold_at_10).toEqual({ my_side: 200, enemy_side: 8000, gold_diff: -7800 });
    expect(resolveDegradedRef(stompedMatch, `od:lane:${botEnemy.hero}`, { hero: SAMPLE_HERO, lang: 'en' })?.record?.lane_outcome).toBe('stomped');

    // Case 2: Radiant bot stomps enemy (8000 vs 200 at 10:00) -> both own & enemy lookups report 'stomp'
    const stompMatch = structuredClone(parsedMatch);
    stompMatch.players.forEach((p: any) => {
      if (p.lane === 1 && !p.is_roaming && Array.isArray(p.gold_t)) {
        p.gold_t[10] = p.isRadiant ? 4000 : 100;
      }
    });
    const stompKit = createDegradedToolkit(stompMatch, SAMPLE_HERO, { lang: 'en' })!;
    const ownStomp = stompKit.runTool('lane_report', { hero: SAMPLE_HERO });
    const enemyStomp = stompKit.runTool('lane_report', { hero: botEnemy.hero });
    expect(ownStomp.lane_outcome).toBe('stomp');
    expect(enemyStomp.lane_outcome).toBe('stomp');
    expect(enemyStomp.lane_gold_at_10).toEqual({ my_side: 8000, enemy_side: 200, gold_diff: 7800 });
  });

  it('exposes factual ranked fights without declaring a turning_fight judgment even when largest swing favors the losing team', () => {
    const customMatch = structuredClone(parsedMatch);
    // Reviewed player (faceless_void) is Radiant; Radiant loses the match.
    customMatch.radiant_win = false;
    customMatch.radiant_gold_adv = Array.from({ length: 40 }, () => 0);
    // Fight 1 (15:00–15:30): +6000 swing in losing team's favor (Radiant wins fight decisively)
    customMatch.radiant_gold_adv[15] = 0;
    customMatch.radiant_gold_adv[18] = 6000;
    // Fight 2 (25:00–25:30): -3500 swing against Radiant
    customMatch.radiant_gold_adv[25] = 4000;
    customMatch.radiant_gold_adv[28] = 500;
    customMatch.teamfights = [
      {
        start: 900,
        end: 930,
        players: Array.from({ length: 10 }, (_, idx) => ({
          deaths: idx >= 5 && idx < 9 ? 1 : 0,
          damage: idx === 0 ? 2500 : 500,
          healing: 0,
          gold_delta: idx < 5 ? 900 : -300,
        })),
      },
      {
        start: 1500,
        end: 1530,
        players: Array.from({ length: 10 }, (_, idx) => ({
          deaths: idx < 4 ? 1 : idx === 5 ? 1 : 0,
          damage: idx === 0 ? 1200 : 600,
          healing: 0,
          gold_delta: idx < 5 ? -500 : 700,
        })),
      },
    ];

    const kit = createDegradedToolkit(customMatch, SAMPLE_HERO, { lang: 'en' })!;
    const ov = kit.runTool('match_overview', {});
    const km = kit.runTool('key_moments', { hero: SAMPLE_HERO });
    const brief = buildDegradedMatchBrief(customMatch, SAMPLE_HERO, 'en')!;
    const evOv = resolveDegradedRef(customMatch, 'od:overview', { hero: SAMPLE_HERO, lang: 'en' });

    expect(ov).not.toHaveProperty('turning_fight');
    expect(km).not.toHaveProperty('turning_fight');
    expect(brief).not.toHaveProperty('turning_fight');
    expect(evOv?.record).not.toHaveProperty('turning_fight');

    // Factual ranked fights expose swing, deaths, and time so the model judges which fight turned the game
    expect(ov.fights_by_gold_swing).toHaveLength(2);
    expect(ov.fights_by_gold_swing[0]).toMatchObject({
      ref: 'od:fight:1',
      from: 900,
      to: 930,
      clock: '15:00–15:30',
      my_team_deaths: 0,
      enemy_deaths: 4,
      gold_swing: 6000,
      my_team_gold_lead_before: 0,
      my_team_gold_lead_2min_after: 6000,
    });
    expect(ov.fights_by_gold_swing[1]).toMatchObject({
      ref: 'od:fight:2',
      from: 1500,
      to: 1530,
      clock: '25:00–25:30',
      my_team_deaths: 4,
      enemy_deaths: 1,
      gold_swing: -3500,
    });
    expect(km.largest_changes[0]).toMatchObject({
      ref: 'od:fight:1',
      from: 900,
      to: 930,
      gold_swing: 6000,
      my_team_deaths: 0,
      enemy_deaths: 4,
    });
    expect(brief.top_fights?.[0]).toMatchObject({
      ref: 'od:fight:1',
      from: 900,
      to: 930,
      gold_swing: 6000,
    });
  });

  it('derives level 6/12/18 timings from checked-in mechanisms.json XP thresholds (2440/8200/17500)', () => {
    expect(loadXpLevelThresholds()).toEqual({ 6: 2440, 12: 8200, 18: 17500 });

    const kit = createDegradedToolkit(parsedMatch, 'faceless_void', { lang: 'en' })!;
    const spikes = kit.runTool('power_spikes', { hero: 'faceless_void' });
    expect(spikes.ref).toBe('od:spikes:faceless_void');
    expect(spikes.level_timings_from_minute_xp).toEqual({
      level_6_approx: '10:00',
      level_12_approx: '23:00',
      level_18_approx: '33:00',
    });

    const resolved = resolveDegradedRef(parsedMatch, 'od:spikes:faceless_void', { hero: 'faceless_void', lang: 'en' });
    expect(resolved?.record?.level_timings_from_minute_xp).toEqual({
      level_6_approx: '10:00',
      level_12_approx: '23:00',
      level_18_approx: '33:00',
    });
  });

  it('preserves unknown teamfight player metrics as null with a gap when teamfight.players is absent or incomplete', () => {
    const brokenFights = structuredClone(parsedMatch);
    delete brokenFights.teamfights[0].players;
    expect(canUseDegradedOpenDota(brokenFights)).toBe(true);

    const kit = createDegradedToolkit(brokenFights, 'faceless_void', { lang: 'en' })!;
    const ov = kit.runTool('match_overview', { hero: 'faceless_void' });
    const fight1 = ov.fights[0];
    expect(fight1.my_team_deaths).toBeNull();
    expect(fight1.enemy_deaths).toBeNull();
    expect(fight1.lost_fewer_heroes).toBeNull();
    expect(fight1.my_team_gold_delta_in_fight).toBeNull();
    expect(fight1.me_observed).toBeNull();
    expect(fight1.observed_participants).toBeNull();
    expect(fight1.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'teamfight_players' }),
    ]));
    expect(ov.fights_tally).toBeNull();
    expect(ov.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'teamfight_players' }),
    ]));

    const resolvedFight1 = resolveDegradedRef(brokenFights, 'od:fight:1', { hero: 'faceless_void', lang: 'en' });
    expect(resolvedFight1?.record?.my_team_deaths).toBeNull();
    expect(resolvedFight1?.record?.lost_fewer_heroes).toBeNull();
    expect(resolvedFight1?.record?.my_team_gold_delta_in_fight).toBeNull();

    const brief = buildDegradedMatchBrief(brokenFights, 'faceless_void', 'en')!;
    expect(brief.fights_tally).toBeNull();
    expect(brief.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'teamfight_players' }),
    ]));
  });

  it('keeps big_items_count null when purchase_log is absent instead of reporting 0', () => {
    const noPurchase = structuredClone(parsedMatch);
    const fv = noPurchase.players.find((p: any) => p.hero_id === 41);
    delete fv.purchase_log;

    const kit = createDegradedToolkit(noPurchase, 'faceless_void', { lang: 'en' })!;
    const res = kit.runTool('item_analysis', { hero: 'faceless_void' });
    expect(res.item_timeline.items).toBeNull();
    expect(res.item_timeline.big_items_count).toBeNull();
    expect(res.item_timeline.final_inventory.length).toBeGreaterThan(0);
    expect(res.item_timeline.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'purchase_log' }),
    ]));

    const resolved = resolveDegradedRef(noPurchase, 'od:items:faceless_void', { hero: 'faceless_void', lang: 'en' });
    expect(resolved?.record?.big_items_count).toBeNull();
  });

  it('requires complete buyback_log across all players before reporting match-wide buybacks_total', () => {
    const partialBb = structuredClone(parsedMatch);
    const fv = partialBb.players.find((p: any) => p.hero_id === 41);
    delete fv.buyback_log;

    const kit = createDegradedToolkit(partialBb, 'faceless_void', { lang: 'en' })!;
    const macro = kit.runTool('macro_report', { hero: 'faceless_void' });
    expect(macro.buybacks_total).toBeNull();
    expect(macro.buybacks).toBeNull();
    expect(macro.my_buybacks_total).toBeNull();
    expect(macro.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'buyback_log', reason: 'partial_buyback_log_in_opendota_json' }),
    ]));

    const resolved = resolveDegradedRef(partialBb, 'od:macro:faceless_void', { hero: 'faceless_void', lang: 'en' });
    expect(resolved?.record?.buybacks_total).toBeNull();
    expect(resolved?.record?.buybacks).toBeNull();
  });

  it('uses the preceding minute gold sample for pre-fight measurements and exposes sample clocks', () => {
    const kit = createDegradedToolkit(parsedMatch, 'faceless_void', { lang: 'en' })!;
    const ov = kit.runTool('match_overview', { hero: 'faceless_void' });
    // od:fight:11 starts at 55:37 -> pre-fight sample must be minute 55 (-19377), NOT rounded up to minute 56 (-13863)
    const fight11 = ov.fights.find((f: any) => f.ref === 'od:fight:11');
    expect(fight11).toBeTruthy();
    expect(fight11.gold_lead_before_clock).toBe('55:00');
    expect(fight11.my_team_gold_lead_before).toBe(-19377);
    expect(fight11.gold_lead_2min_after_clock).toMatch(/^\d+:00$/);

    const resolved11 = resolveDegradedRef(parsedMatch, 'od:fight:11', { hero: 'faceless_void', lang: 'en' });
    expect(resolved11?.record?.gold_lead_before_clock).toBe('55:00');
    expect(resolved11?.record?.my_team_gold_lead_before).toBe(-19377);
  });

  it('preserves unknown final_inventory when slot data is missing and removes false never-held claims from degraded pro_items', () => {
    // 1. Missing inventory slot fields -> final_inventory is null with explicit gap (never [])
    const missingInv = structuredClone(parsedMatch);
    const fv = missingInv.players.find((p: any) => p.hero_id === 41);
    for (const slot of ['item_0', 'item_1', 'item_2', 'item_3', 'item_4', 'item_5', 'backpack_0', 'backpack_1', 'backpack_2']) {
      delete fv[slot];
    }
    expect(canUseDegradedOpenDota(missingInv)).toBe(true);
    const kitMissing = createDegradedToolkit(missingInv, 'faceless_void', { lang: 'en' })!;
    const missingItems = kitMissing.runTool('item_analysis', { hero: 'faceless_void' });
    expect(missingItems.item_timeline.final_inventory).toBeNull();
    expect(missingItems.item_timeline.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'final_inventory', reason: 'incomplete_inventory_slots_in_opendota_json' }),
    ]));

    // 2. Degraded pro_items removes replay-only "never held" claim, exposes player_first_purchased, and adds player_first_held gap
    const kit = createDegradedToolkit(parsedMatch, 'faceless_void', { lang: 'en' })!;
    const itemsRes = kit.runTool('item_analysis', { hero: 'faceless_void' });
    expect(itemsRes.pro_items).toBeTruthy();
    expect(itemsRes.pro_items.note).not.toMatch(/No first-held time means the player never held it/i);
    expect(itemsRes.pro_items.note).toMatch(/null never means the player did not hold/i);
    expect(itemsRes.pro_items.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'player_first_held' }),
    ]));
    const allProRows = [
      ...(itemsRes.pro_items.mid_game_items?.items ?? []),
      ...(itemsRes.pro_items.public_items_in_this_bracket?.items ?? []),
      ...(itemsRes.pro_items.built_more_against_these_enemies ?? []),
    ];
    const bkbRow = allProRows.find((r: any) => r.item === 'black_king_bar' || r.item === 'mjollnir' || r.item === 'manta');
    expect(bkbRow).toBeTruthy();
    expect(bkbRow.player_first_held).toBeNull();
    expect(bkbRow.player_first_purchased).toMatch(/^\d+:\d{2}$/);

    // Recomputed pro_items:faceless_void evidence also removes the false never-held claim
    const resolvedPro = resolveDegradedRef(parsedMatch, 'pro_items:faceless_void', { hero: 'faceless_void', lang: 'en', includeGaps: true });
    expect(resolvedPro?.record?.note).not.toMatch(/No first-held time means the player never held it/i);
    expect(resolvedPro?.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'player_first_held' }),
    ]));
  });
});
