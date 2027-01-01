import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { itemVsBatches } from '../../scripts/item-vs-batches.mjs';
import { resumable } from '../../scripts/opendota-explorer.mjs';

type Row = { h: number | string; v: number; expected: number | string; n?: number; k?: string; c?: number };
const ids = (sql: string) => sql.match(/pm\.hero_id in \(([\d,]+)\)/)![1].split(',').map(Number);
const isPurchase = (sql: string) => sql.includes('unnest(pm.purchase_log)');
const games = { minGames: 30, since: 1774313459, inList: "'blink','cyclone'" };
const answers = { rows: (q: string, ask: (q: string) => Promise<Row[]>) => ask(q) };
async function collect(heroIds: number[], explorer: (sql: string) => Promise<Row[]>, cache = answers) {
  const result = [];
  for await (const batch of itemVsBatches({ heroIds, ...games, answers: cache, explorer })) result.push(batch);
  return result;
}

describe('OpenDota counter items (#738)', () => {
  it('covers 128 heroes once each in at most 16 pair and 32 purchase queries', async () => {
    const heroes = Array.from({ length: 128 }, (_, i) => i + 1);
    const explorer = vi.fn(async (sql: string) => {
      expect(sql).toContain('count(*) over() expected');
      expect(sql).toContain('m.start_time >= 1774313459');
      expect(sql).toContain('(pm.player_slot < 128) <> (b.player_slot < 128)');
      const group = ids(sql);
      if (isPurchase(sql)) {
        expect(sql).toContain("e->>'key' in ('blink','cyclone')");
        expect(sql).toContain('group by 1, 2, 3 having count(distinct pm.match_id) >= 5');
        return group.map(h => ({ h, v: 200, k: 'blink', c: 5, expected: String(group.length) }));
      }
      expect(sql).toContain('pm.purchase_log is not null');
      expect(sql).toContain('group by 1, 2 having count(distinct pm.match_id) >= 30');
      return group.map(h => ({ h: String(h), v: 200, n: h + 30, expected: group.length }));
    });
    const batches = await collect(heroes, explorer);
    const queries = explorer.mock.calls.map(([sql]) => sql);
    const pairs = queries.filter(q => !isPurchase(q)), purchases = queries.filter(isPurchase);
    expect(pairs).toHaveLength(16);
    expect(purchases).toHaveLength(32);
    expect(pairs.flatMap(ids)).toEqual(heroes);
    expect(purchases.flatMap(ids)).toEqual(heroes);
    expect(batches.flatMap(b => b.rows.map((r: Row) => [r.h, b.pairs[r.h + ':' + r.v]])))
      .toEqual(heroes.map(h => [h, h + 30]));
  });

  it('skips heroes without eligible pairs, including a whole batch, and covers a short tail', async () => {
    const explorer = vi.fn(async (sql: string) => {
      if (!ids(sql).includes(140)) return [];
      if (!isPurchase(sql)) return [{ h: 140, v: 9, n: 38, expected: 1 }];
      return [{ h: 140, v: 9, k: 'blink', c: 14, expected: 1 }];
    });
    const batches = await collect([1, 2, 3, 4, 5, 7, 8, 10, 128, 140], explorer);
    expect(explorer.mock.calls.map(([q]) => ids(q))).toEqual([[1, 2, 3, 4, 5, 7, 8, 10], [128, 140], [140]]);
    expect(batches.map(b => [b.processed, b.rows.length])).toEqual([[8, 0], [10, 1]]);
    expect(batches[1].pairs).toEqual({ '140:9': 38 });
  });

  it('rejects partial groups before caching and reuses only complete answers on retry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'item-vs-'));
    const cache = () => resumable({ name: 'test', scope: 'same-day', dir });
    const explorer = vi.fn()
      .mockResolvedValueOnce([{ h: 1, v: 2, n: 30, expected: 2 }])
      .mockResolvedValueOnce([{ h: 1, v: 2, n: 30, expected: 1 }])
      .mockResolvedValueOnce([{ h: 1, v: 2, k: 'blink', c: 8, expected: '2' }])
      .mockResolvedValueOnce([{ h: 1, v: 2, k: 'blink', c: 8, expected: '1' }]);
    try {
      await expect(collect([1], explorer, cache())).rejects.toThrow(/incomplete item-vs/);
      await expect(collect([1], explorer, cache())).rejects.toThrow(/incomplete item-vs/);
      const retry = cache();
      expect((await collect([1], explorer, retry))[0].rows).toHaveLength(1);
      expect(retry.reused).toBe(1);
      expect(explorer.mock.calls.map(([q]) => isPurchase(q))).toEqual([false, false, true, true]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
