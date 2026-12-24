import { describe, expect, it, vi } from 'vitest';
import { classifyGcFailure, createReplaySource } from '../../lib/agent/replaySource.js';
import { replayUrl, replayUrlIsFor } from '../../lib/matchReview/replayIngest/discovery.js';
import { createRemotePipeline, createTracePipeline } from '../../lib/agent/tracePipeline.js';
import { createSteamGcClient } from '../../lib/upstream/steamGc.js';

const ID = 9101399999;
describe('replay source', () => {
  it('uses the match record when it has an address, and never asks the game coordinator then', async () => {
    const gc = { fetchMatch: vi.fn() };
    const src = createReplaySource({ getMatchDetail: async () => ({ match_id: ID, replay_url: `http://replay1.valve.net/570/${ID}_5.dem.bz2` }), gc });
    expect(replayUrl(await src(ID))).toBe(`http://replay1.valve.net/570/${ID}_5.dem.bz2`);
    expect(gc.fetchMatch).not.toHaveBeenCalled();
  });

  it('asks the game coordinator when the record has none, or when the record cannot be fetched', async () => {
    const gc = { fetchMatch: vi.fn(async () => ({ match_id: ID, cluster: 153, replay_salt: 77, players: [{ account_id: 1 }] })) };
    const none = createReplaySource({ getMatchDetail: async () => ({ match_id: ID, players: [] }), gc });
    const got = await none(ID);
    expect(replayUrl(got)).toBe(`https://replay153.valve.net/570/${ID}_77.dem.bz2`);
    // Only what the address needs is passed on.
    expect(got).toEqual({ match_id: ID, cluster: 153, replay_salt: 77 });
    // When the match record carries start_time/duration, they are preserved alongside GC cluster/salt so replayPastKeeping still works.
    const withAge = createReplaySource({ getMatchDetail: async () => ({ match_id: ID, start_time: 1_700_000_000, duration: 2400 }), gc });
    expect(await withAge(ID)).toEqual({ match_id: ID, cluster: 153, replay_salt: 77, start_time: 1_700_000_000, duration: 2400 });
    const down = createReplaySource({ getMatchDetail: async () => { throw new Error('opendota 520'); }, gc });
    expect(replayUrl(await down(ID))).toBe(`https://replay153.valve.net/570/${ID}_77.dem.bz2`);
  });

  it('no address anywhere: the record as it was; no source at all: the error', async () => {
    const record = { match_id: ID, players: [] };
    expect(await createReplaySource({ getMatchDetail: async () => record })(ID)).toBe(record);
    expect(await createReplaySource({ getMatchDetail: async () => record, gc: { fetchMatch: async () => ({ match_id: ID }) } })(ID)).toBe(record);
    expect(await createReplaySource({ getMatchDetail: async () => record, gc: { fetchMatch: async () => { throw Object.assign(new Error('x'), { code: 'gc_budget' }); } } })(ID)).toBe(record);
    await expect(createReplaySource({ getMatchDetail: async () => { throw new Error('down'); } })(ID)).rejects.toThrow('down');
    await expect(createReplaySource({ getMatchDetail: async () => { throw new Error('down'); }, gc: { fetchMatch: async () => { throw new Error('gc down'); } } })(ID)).rejects.toThrow('down');
  });

  it('the pipeline downloads from the coordinator\'s address', async () => {
    const seen: string[] = [];
    const pipeline = createTracePipeline({
      getMatchDetail: createReplaySource({ getMatchDetail: async () => ({ match_id: ID }), gc: { fetchMatch: async () => ({ cluster: 153, replay_salt: 77 }) } }),
      extractorBin: '/bin/x', store: { put: async () => {} },
      fetchReplayImpl: (async (url: string) => { seen.push(url); return { ok: false, status: 404, body: null }; }) as any,
    } as any);
    expect(await pipeline.run(ID)).toEqual({ ok: false, reason: 'replay_gone' });
    expect(seen).toEqual([`https://replay153.valve.net/570/${ID}_77.dem.bz2`]);
  });

  it('logs structured GC outcomes without leaking upstream text', async () => {
    const logs: string[] = [];
    const record = { match_id: ID, players: [] };
    await createReplaySource({ getMatchDetail: async () => record, log: (m) => logs.push(m) })(ID);
    await createReplaySource({ getMatchDetail: async () => record, gc: { fetchMatch: async () => ({ match_id: ID }) }, log: (m) => logs.push(m) })(ID);
    await createReplaySource({ getMatchDetail: async () => record, gc: { fetchMatch: async () => { throw Object.assign(new Error('secret'), { code: 'gc_budget' }); } }, log: (m) => logs.push(m) })(ID);
    await createReplaySource({ getMatchDetail: async () => record, gc: { fetchMatch: async () => ({ cluster: 153, replay_salt: 77 }) }, log: (m) => logs.push(m) })(ID);
    expect(logs).toEqual([
      `replay_source match=${ID} outcome=gc_not_configured`,
      `replay_source match=${ID} outcome=gc_no_replay`,
      `replay_source match=${ID} outcome=gc_rate_limited detail=gc_budget`,
      `replay_source match=${ID} outcome=gc_ok`,
    ]);
    expect(classifyGcFailure({ status: 429 })).toBe('gc_rate_limited');
    expect(classifyGcFailure({ status: 404 })).toBe('gc_not_found');
    expect(classifyGcFailure({ status: 503 })).toBe('gc_unavailable');
  });

  it('synthesizes dota2.com.cn hosts for Perfect World CN clusters (221..236)', async () => {
    expect(replayUrl({ match_id: ID, cluster: 225, replay_salt: 77 })).toBe(`https://replay225.dota2.com.cn/570/${ID}_77.dem.bz2`);
    expect(replayUrl({ match_id: ID, cluster: 221, replay_salt: 77 })).toBe(`https://replay221.dota2.com.cn/570/${ID}_77.dem.bz2`);
    expect(replayUrl({ match_id: ID, cluster: 236, replay_salt: 77 })).toBe(`https://replay236.dota2.com.cn/570/${ID}_77.dem.bz2`);
    expect(replayUrl({ match_id: ID, cluster: 220, replay_salt: 77 })).toBe(`https://replay220.valve.net/570/${ID}_77.dem.bz2`);
  });

  it('surfaces gc_replay_state=expired so tracePipeline and remotePipeline return replay_gone (gc_expired) immediately unless still uploading', async () => {
    const logs: string[] = [];
    const nowSec = 1_800_000_000;
    const oldMatch = { match_id: ID, start_time: nowSec - 5 * 86_400, duration: 2400 };
    const src = createReplaySource({
      getMatchDetail: async () => oldMatch,
      gc: { fetchMatch: async () => ({ match_id: ID, gc_replay_state: 'expired', cluster: 225, replay_salt: 0 }) },
      log: (m) => logs.push(m),
    });
    const got = await src(ID);
    expect(got).toMatchObject({ match_id: ID, gc_replay_state: 'expired' });
    expect(logs).toEqual([`replay_source match=${ID} outcome=gc_expired`]);

    // Local tracePipeline returns replay_gone (detail: gc_expired) without attempting download.
    const metrics: any[] = [];
    const fetchReplayImpl = vi.fn();
    const localPipe = createTracePipeline({
      getMatchDetail: src,
      extractorBin: '/bin/x',
      store: { put: async () => {} },
      fetchReplayImpl: fetchReplayImpl as any,
      now: () => nowSec * 1000,
      onMetrics: (r: any) => metrics.push(r),
    } as any);
    expect(await localPipe.run(ID)).toEqual({ ok: false, reason: 'replay_gone' });
    expect(fetchReplayImpl).not.toHaveBeenCalled();
    expect(metrics[0]).toMatchObject({ reason: 'replay_gone', detail: 'gc_expired' });

    // Remote pipeline returns replay_gone (detail: gc_expired) without calling the remote worker.
    const remoteMetrics: any[] = [];
    const remoteFetch = vi.fn();
    const remotePipe = createRemotePipeline({
      url: 'https://worker.example',
      getMatchDetail: src,
      fetchImpl: remoteFetch as any,
      now: () => nowSec * 1000,
      onMetrics: (r) => remoteMetrics.push(r),
    });
    expect(await remotePipe.run(ID)).toEqual({ ok: false, reason: 'replay_gone' });
    expect(remoteFetch).not.toHaveBeenCalled();
    expect(remoteMetrics[0]).toMatchObject({ reason: 'replay_gone', detail: 'gc_expired' });

    // Even when primary getMatchDetail throws, gc_expired is still surfaced cleanly.
    const srcAfterErr = createReplaySource({
      getMatchDetail: async () => { throw new Error('opendota 500'); },
      gc: { fetchMatch: async () => ({ match_id: ID, gc_replay_state: 'expired', start_time: nowSec - 86_400, duration: 2000 }) },
    });
    expect(await srcAfterErr(ID)).toMatchObject({ match_id: ID, gc_replay_state: 'expired' });

    // Freshly ended match (replayStillUploading === true): NEVER mark expired!
    const freshSrc = createReplaySource({
      getMatchDetail: async () => ({ match_id: ID, start_time: nowSec - 2600, duration: 2400 }),
      gc: { fetchMatch: async () => ({ match_id: ID, gc_replay_state: 'expired', cluster: 225, replay_salt: 0 }) },
    });
    const freshMetrics: any[] = [];
    const freshPipe = createTracePipeline({
      getMatchDetail: freshSrc,
      extractorBin: '/bin/x',
      store: { put: async () => {} },
      fetchReplayImpl: fetchReplayImpl as any,
      now: () => nowSec * 1000,
      onMetrics: (r: any) => freshMetrics.push(r),
    } as any);
    expect(await freshPipe.run(ID)).toEqual({ ok: false, reason: 'no_replay_url' });
    expect(freshMetrics[0].reason).toBe('no_replay_url');
  });

  it('anchors replayUrlIsFor to /570/<matchId>_<salt>.dem(.bz2)? with no query string and falls back to GC on mismatched OpenDota URLs', async () => {
    expect(replayUrlIsFor(`https://replay153.valve.net/570/${ID}_77.dem.bz2`, ID)).toBe(true);
    expect(replayUrlIsFor(`https://replay225.dota2.com.cn/570/${ID}_77.dem`, ID)).toBe(true);
    // Reject prefix paths, query parameters, wrong match IDs, and non-Valve hosts.
    expect(replayUrlIsFor(`https://replay153.valve.net/evil/570/${ID}_77.dem.bz2`, ID)).toBe(false);
    expect(replayUrlIsFor(`https://replay153.valve.net/570/${ID}_77.dem.bz2?token=leak`, ID)).toBe(false);
    expect(replayUrlIsFor(`https://replay153.valve.net/570/${ID + 1}_77.dem.bz2`, ID)).toBe(false);
    expect(replayUrlIsFor(`https://evil.example/570/${ID}_77.dem.bz2`, ID)).toBe(false);

    // When OpenDota returns a mismatched replay_url for another match, replaySource falls back to Steam GC.
    const gc = { fetchMatch: vi.fn(async () => ({ match_id: ID, cluster: 153, replay_salt: 88 })) };
    const src = createReplaySource({
      getMatchDetail: async () => ({ match_id: ID, replay_url: `https://replay153.valve.net/570/${ID + 99}_12.dem.bz2` }),
      gc,
    });
    const got = await src(ID);
    expect(gc.fetchMatch).toHaveBeenCalledTimes(1);
    expect(replayUrl(got)).toBe(`https://replay153.valve.net/570/${ID}_88.dem.bz2`);
  });

  it('prefers gc.fetchReplayInfo so 4-player Midway of Madness PvE runs resolve Valve replay URLs end-to-end', async () => {
    const PVE_ID = 9163599161;
    const logs: string[] = [];
    const gcClient = createSteamGcClient({
      baseUrl: 'http://10.140.0.2:5700',
      secret: 'test-secret-token-for-unit',
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({
          match: {
            match_id: String(PVE_ID),
            starttime: 1798032958,
            duration: 469,
            cluster: 144,
            replay_salt: 987654321,
            game_mode: 19,
            lobby_type: 12,
            replay_state: 0,
            players: [
              { player_slot: 0, hero_id: 35 },
              { player_slot: 1, hero_id: 72 },
              { player_slot: 2, hero_id: 98 },
              { player_slot: 3, hero_id: 21 },
            ],
          },
        }),
      })) as any,
    });
    const src = createReplaySource({
      getMatchDetail: async () => ({ match_id: PVE_ID, cluster: 144, start_time: 1798032958, duration: 469, game_mode: 19, lobby_type: 12, players: [{}, {}, {}, {}] }),
      gc: gcClient,
      log: (m) => logs.push(m),
    });
    const resolved = await src(PVE_ID);
    expect(replayUrl(resolved)).toBe(`http://replay144.valve.net/570/${PVE_ID}_987654321.dem.bz2`);
    expect(resolved).toMatchObject({ match_id: PVE_ID, cluster: 144, replay_salt: 987654321, start_time: 1798032958, duration: 469, gc_replay_state: 'available' });
    expect(logs).toEqual([`replay_source match=${PVE_ID} outcome=gc_ok`]);

    // A GC answer whose URL is for a different match or non-Valve host is rejected.
    const badLogs: string[] = [];
    const badSrc = createReplaySource({
      getMatchDetail: async () => ({ match_id: PVE_ID }),
      gc: { fetchReplayInfo: async () => ({ match_id: PVE_ID, replay_url: `https://evil.example/570/${PVE_ID}_1.dem.bz2` }) },
      log: (m) => badLogs.push(m),
    });
    expect(await badSrc(PVE_ID)).toEqual({ match_id: PVE_ID });
    expect(badLogs).toEqual([`replay_source match=${PVE_ID} outcome=gc_no_replay`]);

    // Stable error code from steamGc surfaces in logs instead of opaque detail=Error.
    const errLogs: string[] = [];
    const downGc = createSteamGcClient({
      baseUrl: 'http://10.140.0.2:5700',
      secret: 'test-secret-token-for-unit',
      fetchImpl: (async () => ({ ok: false, status: 503, headers: { get: () => null } })) as any,
    });
    const errSrc = createReplaySource({
      getMatchDetail: async () => ({ match_id: PVE_ID }),
      gc: downGc,
      log: (m) => errLogs.push(m),
    });
    await errSrc(PVE_ID);
    expect(errLogs).toEqual([`replay_source match=${PVE_ID} outcome=gc_unavailable detail=gc_http_503`]);
  });
});
