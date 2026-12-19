import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createUpdates, n5HeroesOf } from '../../lib/agent/midway/updates.js';
import { N5_MIN_RUNS, rankN5Heroes } from '../../lib/agent/midway/n5.js';
import { createMidwayService } from '../../lib/agent/midway/service.js';
import { createMidwayRouter } from '../../lib/agent/midway/router.js';
import { runMidwayTool, stripToolEvidence } from '../../lib/agent/midway/tools.js';
import { verifyMidwayReply } from '../../lib/agent/midway/verify.js';
import { book } from '../../lib/agent/midway/data.js';

const express = createRequire(import.meta.url)('express');

/**
 * The N5-only table of all heroes (#800): each hero's N5 runs and wins. The hand-written execution tier says
 * how demanding a hero is to play; this says how often the teams that had it won. Neither stands in for the other.
 */
const NOW = Date.parse('2026-12-19T17:00:00Z');
const id = (key: string) => book.heroFor(key)!.id;
const file = {
  updated: '2026-12-19T16:21:20.765778+00:00', since: '2026-12-14T16:21:20.765778+00:00', level: 5, runs: 20769,
  heroes: [
    { hero_id: id('oracle'), name: 'ignored', img: 'https://untrusted.test/x.png', runs: 1316, wins: 883, win_rate: 883 / 1316 },
    { hero_id: id('axe'), runs: 3600, wins: 1834 },
    { hero_id: id('lina'), runs: 4183, wins: 1999 },
    { hero_id: id('spirit_breaker'), runs: 2616, wins: 1122 },
    { hero_id: id('mars'), runs: N5_MIN_RUNS - 1, wins: 20 }, // too few runs
    { hero_id: 999999, runs: 500, wins: 250 }, // not in the event's roster
    { hero_id: id('axe'), runs: 100, wins: 99 }, // a second row of a hero already read
  ],
};
const read = (patch: Record<string, unknown> = {}) => n5HeroesOf({ ...file, ...patch }, NOW);
const table = { data: read()!, checked: '2026-12-19T16:30:00.000Z', stale: false };

describe('the N5 table of all heroes (#800)', () => {
  it('keeps runs and wins per hero of the roster', () => {
    expect(read()).toEqual({
      since: '2026-12-14', updated: '2026-12-19T16:21:20.765Z', runs: 20769,
      heroes: {
        oracle: { runs: 1316, wins: 883 }, axe: { runs: 3600, wins: 1834 },
        lina: { runs: 4183, wins: 1999 }, spirit_breaker: { runs: 2616, wins: 1122 },
      },
    });
  });

  it('is nothing unless the file says level 5 and a plausible window, and never turns a missing count into 0', () => {
    expect(read({ level: 4 })).toBeNull();
    expect(read({ level: undefined })).toBeNull();
    expect(read({ updated: '2026-12-20T16:00:00Z' })).toBeNull();
    expect(read({ since: '2026-12-19T16:30:00Z' })).toBeNull();
    expect(read({ runs: 0 })).toBeNull();
    expect(read({ heroes: null })).toBeNull();
    expect(read({ heroes: [] })).toBeNull(); // no hero row: no table, not an empty one
    expect(n5HeroesOf(null, NOW)).toBeNull();
    const rows = (heroes: unknown[]) => read({ heroes })?.heroes ?? null;
    expect(rows([{ hero_id: id('axe'), runs: 3600 }])).toBeNull(); // wins unknown
    expect(rows([{ hero_id: id('axe'), runs: 3600, wins: 3601 }])).toBeNull();
    expect(rows([{ hero_id: id('axe'), runs: 3600, wins: 1834.5 }])).toBeNull();
    expect(rows([{ hero_id: id('axe'), runs: 30000, wins: 100 }])).toBeNull(); // more runs than the table holds
    expect(rows([{ hero_id: id('axe'), runs: 3600, wins: 0 }])).toEqual({ axe: { runs: 3600, wins: 0 } }); // a real zero stays
  });

  it('orders the heroes by rate, equal rates sharing a place, and drops what is not a count', () => {
    expect(rankN5Heroes(table.data.heroes).map(r => [r.key, r.rank])).toEqual([['oracle', 1], ['axe', 2], ['lina', 3], ['spirit_breaker', 4]]);
    // 1/2 and 50/100 are the same rate: both second, and the next hero is fourth.
    expect(rankN5Heroes({ a: { runs: 10, wins: 9 }, b: { runs: 2, wins: 1 }, c: { runs: 100, wins: 50 }, d: { runs: 10, wins: 1 } })
      .map(r => [r.key, r.rank])).toEqual([['a', 1], ['c', 2], ['b', 2], ['d', 4]]);
    expect(rankN5Heroes({ a: { runs: 0, wins: 0 }, b: { runs: 5, wins: 6 }, c: { runs: 5.5, wins: 1 } } as any)).toEqual([]);
    expect(rankN5Heroes(null)).toEqual([]);
  });

  it('is read from the level-5 heroes file, kept for an hour, and "none" when the read fails or there are no live sources', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url === 'https://midwaystats.com/data/levels/5/heroes.json') return Response.json(file);
      throw new Error('not in this test');
    });
    let now = NOW;
    const updates = createUpdates({ fetchImpl: fetchImpl as any, now: () => now });
    expect((await updates.n5Heroes())!.data.heroes.oracle).toEqual({ runs: 1316, wins: 883 });
    await updates.n5Heroes();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now = Date.parse(file.updated) + 25 * 3_600_000;
    expect((await updates.n5Heroes())!.stale).toBe(true);
    expect(await createUpdates({ fetchImpl: (async () => { throw new Error('network'); }) as any, now: () => NOW }).n5Heroes()).toBeNull();
    expect(await (createMidwayService({ getMatchDetail: vi.fn(), live: false } as any) as any).n5Heroes()).toBeNull();
  });
});

describe('GET /api/pve/n5/heroes (#800)', () => {
  const servers: { close: () => void }[] = [];
  afterEach(() => { while (servers.length) servers.pop()!.close(); });
  const serve = async (service: Record<string, unknown>) => {
    const app = express();
    app.use(createMidwayRouter({
      service, chat: () => (_req: unknown, res: { end: () => void }) => res.end(),
      resolveClientIp: () => '203.0.113.11', guard: () => ({ ok: true }),
    } as never));
    const server = app.listen(0);
    servers.push(server);
    await new Promise(resolve => server.once('listening', resolve));
    return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  };

  it('answers with the table, or with null when it cannot be read', async () => {
    const ok = await serve({ n5Heroes: async () => table });
    const res = await fetch(ok + '/api/pve/n5/heroes');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ n5: table });
    expect(await (await fetch(await serve({ n5Heroes: async () => null }) + '/api/pve/n5/heroes')).json()).toEqual({ n5: null });
    // A service without the method (an older host) is "not readable", not an error page.
    expect(await (await fetch(await serve({}) + '/api/pve/n5/heroes')).json()).toEqual({ n5: null });
  });
});

describe('the coach’s reference to the N5 hero table (#800)', () => {
  const body = { hero: 'lina', lang: 'zh', mode: 'ask', roll: [], run: null, squad: ['axe', 'oracle'] };
  const run = (name: string, args: Record<string, unknown> = {}, ctx: Record<string, unknown> = { n5Heroes: table }) =>
    runMidwayTool(name, args, { body, ...ctx } as any);

  it('gives a squad each of its heroes’ runs, wins, rate and place, beside the hand-written tier', () => {
    const out = run('pve_squad_analysis');
    expect(out.n5_heroes).toMatchObject({ source: 'Midway Stats', difficulty: 'N5 only', window: '2026-12-14 – 2026-12-19', total_runs: 20769, heroes_with_a_row: 4 });
    expect(out.n5_heroes.rows).toEqual([
      { hero: '神谕者', runs: 1316, wins: 883, win_rate_pct: 67, place: 1, execution_tier: '高难度' },
      { hero: '斧王', runs: 3600, wins: 1834, win_rate_pct: 51, place: 2, execution_tier: '中等难度' },
      { hero: '莉娜', runs: 4183, wins: 1999, win_rate_pct: 48, place: 3, execution_tier: '易上手' },
    ]);
    expect(out.n5_heroes.note).toContain('not a win rate');
    expect(out.gaps).not.toContain('n5_hero_table_not_available_now');
    expect(out._evidence.at(-1)).toEqual({
      kind: 'sample', label: 'Midway Stats · 仅 N5 · 胜场 / 该英雄参与的场次',
      detail: '2026-12-14 – 2026-12-19 · 神谕者 883/1316 · 斧王 1834/3600 · 莉娜 1999/4183',
    });
    // No engine key reaches the model.
    expect(JSON.stringify(stripToolEvidence(out).n5_heroes)).not.toMatch(/spirit_breaker|"oracle"|"lina"/);
  });

  it('gives the breakthrough plan every hero with a row and the hero guide its own', () => {
    const plan = run('pve_breakthrough_plan', { hero: 'lina' });
    expect(plan.n5_heroes.rows.map((r: { hero: string }) => r.hero)).toEqual(['神谕者', '斧王', '莉娜', '裂魂人']);
    expect(plan._evidence[0].label).toContain('仅 N5');
    // The hand-written list stays as it was: the table is beside it, not instead of it.
    expect(plan.easiest_tier1_heroes.length).toBeGreaterThan(0);
    expect(plan.gaps).toContain('tier_ratings_reflect_execution_difficulty_not_guaranteed_win_rate');
    const guide = run('pve_hero_guide', { hero: 'lina' });
    expect(guide.n5_heroes.rows).toEqual([{ hero: '莉娜', runs: 4183, wins: 1999, win_rate_pct: 48, place: 3, execution_tier: '易上手' }]);
    expect(run('pve_hero_guide', { hero: 'lina' }, { n5Heroes: table, body: { ...body, lang: 'en' } }).n5_heroes.rows[0].hero).toBe('Lina');
  });

  it('says the table is not available rather than giving an empty one, and has no row for a hero the table lacks', () => {
    for (const ctx of [{}, { n5Heroes: null }, { n5Heroes: { ...table, stale: true } }, { n5Heroes: { ...table, data: null } }]) {
      const squad = run('pve_squad_analysis', {}, ctx);
      expect(squad.n5_heroes).toBeNull();
      expect(squad.gaps).toContain('n5_hero_table_not_available_now');
      const plan = run('pve_breakthrough_plan', { hero: 'lina' }, ctx);
      expect(plan.n5_heroes).toBeNull();
      expect(plan.gaps).toContain('n5_hero_table_not_available_now');
      expect(run('pve_hero_guide', { hero: 'lina' }, ctx).n5_heroes).toBeNull();
    }
    // Mars has no row (too few runs in this file): the squad's table lists the others, Mars is not given a 0.
    const withMars = run('pve_squad_analysis', { heroes: ['lina', 'mars', 'axe'] });
    expect(withMars.n5_heroes.rows.map((r: { hero: string }) => r.hero)).toEqual(['斧王', '莉娜']);
    expect(JSON.stringify(withMars.n5_heroes)).not.toContain('玛尔斯');
    // Asked only about a hero without a row: the table exists, the rows for this question do not.
    expect(run('pve_hero_guide', { hero: 'mars' }).n5_heroes).toMatchObject({ heroes_with_a_row: 4, rows: null });
  });

  it('lets a sentence state a figure of the hero table, and still refuses an N5 win rate with none', () => {
    const squad = stripToolEvidence(run('pve_squad_analysis'));
    const check = (text: string) => verifyMidwayReply(text, { sources: [squad], body, transcript: [{ name: 'pve_squad_analysis' }], lang: 'zh' });
    expect(check('Midway Stats 里莉娜的 N5 胜率是 48%（4183 把胜 1999 把），神谕者是 67%。')).toEqual({ ok: true, problems: [] });
    expect(check('Midway Stats shows Lina at an N5 win rate of 48%.').problems.some(p => p.text === 'sample_as_winrate_claim')).toBe(true); // the tool wrote 莉娜 in this language; "Lina" is not its row
    expect(check('社区样本说明莉娜的 N5 胜率很低。').problems.some(p => p.text === 'sample_as_winrate_claim')).toBe(true);
    // A figure of the table without the hero it belongs to is not a quotation of a row: 51 is Axe's rate,
    // and with 31 heroes nearly every rate from the 40s to the 60s is somebody's.
    expect(check('社区样本的选取次数证明这个开局的 N5 胜率有 51%。').problems.some(p => p.text === 'sample_as_winrate_claim')).toBe(true);
    // Another hero's figure beside this hero's name is not this hero's row either (67 is Oracle's).
    expect(check('社区样本说明莉娜的 N5 胜率是 67%。').problems.some(p => p.text === 'sample_as_winrate_claim')).toBe(true);
    // Nor does her correct run count carry Oracle's rate: every rate given must be the rate of a hero named.
    expect(check('Midway Stats 里莉娜的 N5 胜率是 67%（4183 把）。').problems.some(p => p.text === 'sample_as_winrate_claim')).toBe(true);
    expect(check('Midway Stats 里莉娜的 N5 胜率是 48%（4183 把），比 67% 的英雄低。').problems.some(p => p.text === 'sample_as_winrate_claim')).toBe(true);
    // Counts alone, of the hero named, are a quotation; so are two heroes each with its own rate.
    expect(check('Midway Stats 里莉娜的 N5 通关率不高：4183 把里赢了 1999 把。').ok).toBe(true);
    expect(check('Midway Stats 里斧王的 N5 胜率是 51%，莉娜是 48%。').ok).toBe(true);
    const invented = check('Midway Stats 里莉娜的 N5 胜率是 31%。');
    expect(invented.ok).toBe(false);
    expect(invented.problems.some(p => p.text.includes('31'))).toBe(true);
  });
});
