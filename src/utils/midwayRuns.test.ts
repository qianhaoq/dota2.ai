import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { EVENT_START } from '../../lib/agent/midway/identity.js';
import { createRunsReader, eventDays, runsAccountId, shapeRuns, summarizeRuns } from '../../lib/agent/midway/runs.js';
import { createMidwayService } from '../../lib/agent/midway/service.js';
import { createMidwayRouter } from '../../lib/agent/midway/router.js';
import { heroes } from '../pve/guide';

const sniper = heroes.find(h => h.key === 'sniper')!;
const axe = heroes.find(h => h.key === 'axe')!;
const lina = heroes.find(h => h.key === 'lina')!;
const DAY = 86_400;
// express ships no types here; the other router tests load it the same way.
const express = createRequire(import.meta.url)('express');
type Server = { close: () => void; address: () => { port: number } };
/** One OpenDota `/players/:id/matches` row of an event run. */
const row = (match_id: number, hero_id: number, day: number, extra: Record<string, unknown> = {}) => ({
  match_id, hero_id, player_slot: 2, radiant_win: false, game_mode: 19, lobby_type: 12,
  start_time: EVENT_START + day * DAY, duration: 2000, kills: 300, deaths: 7, assists: 0,
  leaver_status: 0, party_size: 1, ...extra,
});

describe('a player’s event runs (#794)', () => {
  it('keeps event-mode rows in the event’s window with an event hero, newest first', () => {
    const runs = shapeRuns([
      row(11, sniper.id, 1),
      row(12, sniper.id, 3, { radiant_win: true }),
      row(13, axe.id, 2),
      row(14, sniper.id, 2, { game_mode: 22 }), // a ranked game is not an event run
      row(15, sniper.id, 2, { lobby_type: 0 }),
      row(16, sniper.id, -1), // an earlier event shares the mode and the lobby
      row(17, 1, 2), // Anti-Mage is not in the event
      row(12, sniper.id, 3, { radiant_win: true }), // the same match twice
      { hero_id: sniper.id }, null, 'x',
    ]);
    expect(runs.map(r => r.id)).toEqual(['12', '13', '11']);
    expect(runs[0]).toEqual({ id: '12', hero: 'sniper', start: EVENT_START + 3 * DAY, duration: 2000, won: true, deaths: 7, party: 1, left: false });
    expect(shapeRuns(null)).toEqual([]);
    expect(shapeRuns({ error: 'x' })).toEqual([]);
  });

  it('leaves what the source did not give unknown: no result, no deaths, no leaver flag, no seat', () => {
    const bare = { match_id: 21, hero_id: sniper.id, game_mode: 19, lobby_type: 12, start_time: EVENT_START + DAY };
    expect(shapeRuns([bare])[0]).toEqual({ id: '21', hero: 'sniper', start: EVENT_START + DAY, duration: null, won: null, deaths: null, party: null, left: null });
    // A result without a seat cannot be read as this player's result, and a seat without a result is no result.
    expect(shapeRuns([{ ...bare, radiant_win: true }])[0].won).toBeNull();
    expect(shapeRuns([{ ...bare, player_slot: 0 }])[0].won).toBeNull();
    expect(shapeRuns([{ ...bare, player_slot: 0, radiant_win: null }])[0].won).toBeNull();
    // Zero deaths is a count, not a missing one. A leaver flag above zero is a run left early.
    const full = shapeRuns([{ ...bare, player_slot: 1, radiant_win: true, deaths: 0, leaver_status: 3, party_size: 4 }])[0];
    expect(full).toMatchObject({ won: true, deaths: 0, left: true, party: 4 });
    expect(shapeRuns([{ ...bare, deaths: -1, duration: 1.5, party_size: 9 }])[0]).toMatchObject({ deaths: null, duration: null, party: null });
  });

  it('counts per hero and tells "still no win" from "won on the third try"', () => {
    const runs = shapeRuns([
      row(31, sniper.id, 1), row(32, sniper.id, 2), row(33, sniper.id, 3, { radiant_win: true }), row(34, sniper.id, 4),
      row(41, axe.id, 1), row(42, axe.id, 5), row(43, axe.id, 6, { radiant_win: null }),
    ]);
    const { heroes: per, totals } = summarizeRuns(runs);
    expect(per.sniper).toEqual({
      runs: 4, wins: 1, losses: 3, unknown: 0, last: EVENT_START + 4 * DAY, last_win: '33', last_loss: '34', first_win: 3,
    });
    // A run with no result is neither a win nor a loss, and it is not the newest loss.
    expect(per.axe).toEqual({
      runs: 3, wins: 0, losses: 2, unknown: 1, last: EVENT_START + 6 * DAY, last_win: null, last_loss: '42', first_win: null,
    });
    expect(per.lina).toBeUndefined(); // never played is absent, not a row of zeros
    expect(totals).toEqual({ runs: 7, wins: 1, losses: 5, unknown: 1 });
    expect(summarizeRuns([])).toEqual({ heroes: {}, totals: { runs: 0, wins: 0, losses: 0, unknown: 0 } });
  });

  it('accepts a 32-bit account id only, and asks for the days since the event began', () => {
    expect(runsAccountId('123456789')).toBe('123456789');
    expect(runsAccountId(4294967295)).toBe('4294967295');
    for (const bad of ['', '0', '012', '4294967296', '12a', '-1', '1.5', null, undefined, '76561198000000000']) {
      expect(runsAccountId(bad)).toBeNull();
    }
    expect(eventDays((EVENT_START + 10) * 1000)).toBe(2);
    expect(eventDays((EVENT_START + 9 * DAY + 5) * 1000)).toBe(11);
    expect(eventDays(0)).toBe(1);
  });

  it('reads once a minute per account, shares a read in flight and never keeps a failure', async () => {
    let clock = (EVENT_START + 9 * DAY) * 1000;
    const fetchPlayerMatches = vi.fn(async (_id: string, _opts: { days: number }) => [row(51, sniper.id, 1), row(52, lina.id, 2, { radiant_win: true })]);
    const read = createRunsReader({ fetchPlayerMatches, now: () => clock });
    const [a, b] = await Promise.all([read('77'), read('77')]);
    expect(fetchPlayerMatches).toHaveBeenCalledTimes(1);
    expect(fetchPlayerMatches).toHaveBeenCalledWith('77', { days: 10 });
    expect(a).toEqual(b);
    expect(a.data).toMatchObject({
      runs: [{ id: '52', hero: 'lina', won: true }, { id: '51', hero: 'sniper', won: false }],
      heroes: { sniper: { runs: 1, wins: 0, losses: 1 }, lina: { runs: 1, wins: 1, first_win: 1 } },
      totals: { runs: 2, wins: 1, losses: 1, unknown: 0 },
      empty_hint: null,
    });
    // What goes to the page names no account.
    expect(JSON.stringify(a.data)).not.toContain('77');
    clock += 59_000;
    await read('77');
    expect(fetchPlayerMatches).toHaveBeenCalledTimes(1);
    clock += 2_000;
    await read('77');
    expect(fetchPlayerMatches).toHaveBeenCalledTimes(2);
    await read('78');
    expect(fetchPlayerMatches).toHaveBeenCalledTimes(3);

    fetchPlayerMatches.mockRejectedValueOnce(Object.assign(new Error('HTTP 429'), { status: 429 }));
    expect(await read('79')).toEqual({ error: 'runs_busy' });
    fetchPlayerMatches.mockRejectedValueOnce(new Error('timeout'));
    expect(await read('79')).toEqual({ error: 'runs_unavailable' });
    fetchPlayerMatches.mockResolvedValueOnce({ error: 'not a list' } as never);
    expect(await read('79')).toEqual({ error: 'runs_unavailable' });
    expect((await read('79')).data?.totals.runs).toBe(2); // the failures were not kept
  });

  it('counts every run when the list is longer than what it shows: an old win still counts', async () => {
    // Axe won once, then lost 400 times. The list shows the newest 400; the counts read all 401.
    const rows = [row(1000, axe.id, 0, { radiant_win: true }), ...Array.from({ length: 400 }, (_, i) => row(1001 + i, axe.id, 1, { start_time: EVENT_START + DAY + i }))];
    const read = createRunsReader({ fetchPlayerMatches: async () => rows });
    const { data } = await read('7');
    expect(data!.runs).toHaveLength(400);
    expect(data!.runs.some((r: { id: string }) => r.id === '1000')).toBe(false);
    expect(data!.heroes.axe).toMatchObject({ runs: 401, wins: 1, losses: 400, first_win: 1, last_win: '1000', last_loss: '1400' });
    expect(data!.totals).toEqual({ runs: 401, wins: 1, losses: 400, unknown: 0 });
    expect(shapeRuns(rows)).toHaveLength(401);
  });

  it('says an empty list may be a private profile, refuses a bad id before asking, and says so when it has no source', async () => {
    const fetchPlayerMatches = vi.fn(async () => []);
    const read = createRunsReader({ fetchPlayerMatches });
    expect((await read('5')).data).toMatchObject({ runs: [], heroes: {}, totals: { runs: 0 }, empty_hint: 'private_or_no_runs' });
    expect(await read('not-an-id')).toEqual({ error: 'invalid_account' });
    expect(fetchPlayerMatches).toHaveBeenCalledTimes(1);
    expect(await createRunsReader({ fetchPlayerMatches: null })('5')).toEqual({ error: 'runs_unavailable' });
  });

  it('gives up for a caller that went away without failing the shared read', async () => {
    let release: (rows: unknown[]) => void = () => {};
    const fetchPlayerMatches = vi.fn(() => new Promise<unknown[]>(resolve => { release = resolve; }));
    const read = createRunsReader({ fetchPlayerMatches });
    const gone = new AbortController();
    const first = read('9', { signal: gone.signal });
    const second = read('9');
    gone.abort();
    await Promise.resolve();
    release([row(61, sniper.id, 1)]);
    await expect(first).rejects.toThrow();
    expect((await second).data?.totals.runs).toBe(1);
    expect(fetchPlayerMatches).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/pve/players/:accountId/runs', () => {
  const fetchPlayerMatches = vi.fn(async (id: string) => {
    if (id === '404') throw Object.assign(new Error('HTTP 500'), { status: 500 });
    if (id === '429') throw Object.assign(new Error('HTTP 429'), { status: 429 });
    return [row(71, sniper.id, 1), row(72, sniper.id, 2), row(73, axe.id, 2, { radiant_win: true })];
  });
  let server: Server;
  let base = '';
  beforeAll(() => {
    const app = express();
    const service = createMidwayService({ getMatchDetail: async () => null, live: false, fetchPlayerMatches });
    app.use(createMidwayRouter({
      service, chat: () => (_req: unknown, res: { end: () => void }) => res.end(),
      resolveClientIp: () => '203.0.113.9', guard: () => ({ ok: true }),
    } as never));
    server = app.listen(0);
    base = 'http://127.0.0.1:' + server.address().port + '/api/pve/players/';
  });
  afterAll(() => server?.close());

  it('lists the runs with the optional feeds off, uncached, and names no account', async () => {
    const res = await fetch(base + '123456/runs');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    expect(text).not.toContain('123456');
    expect(JSON.parse(text)).toMatchObject({
      runs: [{ id: '73', hero: 'axe', won: true }, { id: '72', hero: 'sniper', won: false }, { id: '71', hero: 'sniper', won: false }],
      heroes: { sniper: { runs: 2, wins: 0, losses: 2, last_loss: '72', first_win: null }, axe: { runs: 1, wins: 1 } },
      totals: { runs: 3, wins: 1, losses: 2, unknown: 0 },
    });
  });

  it('answers a bad id with 400 without asking the source, a busy source with 503 and a failed one with 502', async () => {
    const before = fetchPlayerMatches.mock.calls.length;
    for (const bad of ['abc', '0', '99999999999']) {
      const res = await fetch(base + bad + '/runs');
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ code: 'invalid_account' });
    }
    expect(fetchPlayerMatches.mock.calls.length).toBe(before);
    const busy = await fetch(base + '429/runs');
    expect([busy.status, await busy.json()]).toEqual([503, { code: 'runs_busy' }]);
    const down = await fetch(base + '404/runs');
    expect([down.status, await down.json()]).toEqual([502, { code: 'runs_unavailable' }]);
  });

  it('says the list is unavailable where no source was wired (the local DSH service)', async () => {
    const app = express();
    app.use(createMidwayRouter({
      service: createMidwayService({ getMatchDetail: async () => null, live: false }),
      chat: () => (_req: unknown, res: { end: () => void }) => res.end(),
      resolveClientIp: () => '203.0.113.10', guard: () => ({ ok: true }),
    } as never));
    const s: Server = app.listen(0);
    try {
      const res = await fetch('http://127.0.0.1:' + s.address().port + '/api/pve/players/5/runs');
      expect([res.status, await res.json()]).toEqual([502, { code: 'runs_unavailable' }]);
    } finally { s.close(); }
  });
});
