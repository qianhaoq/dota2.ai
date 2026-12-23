import { describe, expect, it, vi } from 'vitest';
import { MIDWAY_TRACE_BUILD_VERSION, createMidwayTraceBuilder } from '../../packages/review-engine/src/trace/index.js';
import { PARSE_MARKER_BUILDS, TRACE_BUILD_VERSION, parseMarkerIsCurrentFor, traceIsOutdated } from '../../lib/agent/traceBuild.js';
import { createAgentService } from '../../lib/agent/service.js';
import { catalog } from '../../lib/agent/midway/data.js';

/**
 * A stored event (Midway) trace built before today's event build is parsed again (#805). The event trace has a
 * build number of its own; the parse marker used to record only the match trace's, so "already parsed under
 * today's build" was true for every stored event trace and raising the event build changed nothing: on
 * 2026-12-19 a run kept its 13 deaths after the fix that counts 8 was live.
 */
const ID = '9149999201';
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 19, 20, 0, 0);
const match = (ageDays: number) => ({
  match_id: Number(ID), start_time: Math.floor((NOW - ageDays * DAY) / 1000), duration: 2262, game_mode: 19, lobby_type: 12, human_players: 4,
  radiant_win: false, players: [35, 2, 98, 105].map((hero_id, player_slot) => ({ player_slot, hero_id, item_neutral: catalog.activator })),
});
const built = () => {
  const b = createMidwayTraceBuilder();
  b.addMidwayRow({ type: 'meta', schema: 'dota2.ai/midway-extract@1', match_id: Number(ID), game_mode: 19, game_winner: 3, difficulty: 5,
    heroes: ['sniper', 'axe', 'shredder', 'techies'].map((hero, slot) => ({ slot, hero, hero_unit: 'npc_dota_hero_' + hero })), affix_manager_seen: true, warnings: [] });
  b.addEvent({ t: 128, type: 'DOTA_COMBATLOG_DEATH', target: 'npc_dota_hero_sniper', target_hero: true, target_illusion: false, target_team: 2, attacker: 'npc_dota_clown_melee_creep', attacker_team: 3 });
  return b.finish() as any;
};
/** The trace as it was stored before the event build went up, with the marker parses wrote then. */
const stored = () => {
  const { deaths_off_scoreboard: _a, deaths_without_team: _b, ...rest } = built();
  return { ...rest, build: 1 };
};
const oldMarker = { state: 'done', trace_version: TRACE_BUILD_VERSION, at: NOW - 3 * DAY };

function service({ ageDays = 2, run, reparseOldTraces = true }: { ageDays?: number; run?: (id: any, opts?: any) => Promise<any>; reparseOldTraces?: boolean } = {}) {
  let trace: any = stored();
  const docs = new Map<string, any>([[`${ID}.parse.json`, oldMarker]]);
  const dispatched: any[] = [];
  let clock = NOW;
  const pipeline = { run: vi.fn(run ?? (async (_id: any, _opts?: any) => { trace = built(); return { ok: true }; })) };
  const agent: any = createAgentService({
    traces: { get: async () => trace, evict: () => {} },
    docs: { get: async (k: string) => docs.get(k) ?? null, put: async (k: string, v: any) => { docs.set(k, v); } },
    getMatchDetail: async () => match(ageDays),
    dispatch: async (job: any) => { dispatched.push(job); },
    pipeline, reparseOldTraces, now: () => clock,
  } as any);
  return { agent, docs, dispatched, pipeline, later: (ms: number) => { clock += ms; }, marker: () => docs.get(`${ID}.parse.json`) };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

describe('a parse marker is read for the kind of trace it stands beside (#805)', () => {
  it('knows the event trace has a build of its own', () => {
    expect(PARSE_MARKER_BUILDS).toEqual({ trace_version: TRACE_BUILD_VERSION, midway_trace_version: MIDWAY_TRACE_BUILD_VERSION });
    const event = stored();
    expect(traceIsOutdated(event)).toBe(true);
    expect(traceIsOutdated(built())).toBe(false);
    // A marker from before it carried the event build says nothing about an event trace…
    expect(parseMarkerIsCurrentFor(oldMarker, event)).toBe(false);
    expect(parseMarkerIsCurrentFor({ ...oldMarker, midway_trace_version: MIDWAY_TRACE_BUILD_VERSION - 1 }, event)).toBe(false);
    expect(parseMarkerIsCurrentFor({ ...oldMarker, ...PARSE_MARKER_BUILDS }, event)).toBe(true);
    // …and for a match trace it is read exactly as before, whatever it says about the event build.
    const matchTrace = { schema: 'dota2.ai/match-trace@1', build: TRACE_BUILD_VERSION };
    expect(parseMarkerIsCurrentFor(oldMarker, matchTrace)).toBe(true);
    expect(parseMarkerIsCurrentFor({ state: 'done', trace_version: TRACE_BUILD_VERSION - 1, midway_trace_version: MIDWAY_TRACE_BUILD_VERSION }, matchTrace)).toBe(false);
    expect(parseMarkerIsCurrentFor(null, matchTrace)).toBe(false);
    expect(parseMarkerIsCurrentFor(null, event)).toBe(false);
  });
});

describe('an outdated event trace is parsed again when it is read (#805)', () => {
  it('queues one re-parse, keeps the stored trace readable meanwhile, and serves the new one after', async () => {
    const s = service();
    const first = await s.agent.midwayTraceState(ID);
    expect(first.parse).toEqual({ status: 'ready' });
    expect(first.trace.build).toBe(1); // the reader is not kept waiting
    await vi.waitFor(() => expect(s.dispatched).toEqual([{ kind: 'parse', matchId: ID, allowMidway: true }]));
    // Reading again, by either reader, within the minute asks nothing more.
    expect((await s.agent.readMidwayTrace(ID)).build).toBe(1);
    await s.agent.midwayTraceState(ID);
    await settle();
    expect(s.dispatched).toHaveLength(1);
    expect(s.pipeline.run).not.toHaveBeenCalled();

    // The queue delivers the parse: this time it is not turned away as "already parsed".
    expect((await s.agent.run(s.dispatched[0])).status).toBe('ready');
    expect(s.pipeline.run).toHaveBeenCalledTimes(1);
    expect(s.pipeline.run.mock.calls[0][1]).toMatchObject({ allowMidway: true });
    expect(s.marker()).toMatchObject({ state: 'done', ...PARSE_MARKER_BUILDS });

    const after = await s.agent.midwayTraceState(ID);
    expect(after.trace.build).toBe(MIDWAY_TRACE_BUILD_VERSION);
    expect(after.trace.deaths_off_scoreboard).toEqual([]);
    s.later(5 * 60_000);
    await s.agent.midwayTraceState(ID);
    await settle();
    expect(s.dispatched).toHaveLength(1); // a current trace is left alone
    expect(s.pipeline.run).toHaveBeenCalledTimes(1);
  });

  it('leaves the stored trace as it is when the replay is past keeping, and does not ask again', async () => {
    const s = service({ ageDays: 20 });
    for (let i = 0; i < 3; i += 1) {
      expect((await s.agent.midwayTraceState(ID)).trace.build).toBe(1);
      await settle();
      s.later(2 * 60_000);
    }
    expect(s.dispatched).toEqual([]);
    expect(s.pipeline.run).not.toHaveBeenCalled();
    expect(s.marker()).toMatchObject({ state: 'failed', reason: 'replay_gone', ...PARSE_MARKER_BUILDS });
  });

  it('keeps the stored trace when the re-parse fails for good, and does not try that build again', async () => {
    const s = service({ run: async () => ({ ok: false, reason: 'replay_gone' }) });
    await s.agent.midwayTraceState(ID);
    await vi.waitFor(() => expect(s.dispatched).toHaveLength(1));
    expect((await s.agent.run(s.dispatched[0])).status).toBe('failed');
    expect(s.marker()).toMatchObject({ state: 'failed', reason: 'replay_gone', ...PARSE_MARKER_BUILDS });
    for (let i = 0; i < 3; i += 1) {
      s.later(2 * 60_000);
      const state = await s.agent.midwayTraceState(ID);
      expect(state.parse).toEqual({ status: 'ready' });
      expect(state.trace.build).toBe(1);
      await settle();
    }
    expect(s.dispatched).toHaveLength(1);
    expect(s.pipeline.run).toHaveBeenCalledTimes(1);
  });

  it('does nothing where re-parsing is switched off', async () => {
    const s = service({ reparseOldTraces: false });
    expect((await s.agent.midwayTraceState(ID)).trace.build).toBe(1);
    expect((await s.agent.readMidwayTrace(ID)).build).toBe(1);
    await settle();
    expect(s.dispatched).toEqual([]);
    expect(s.marker()).toEqual(oldMarker);
  });
});
