// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPlayerProfile, fetchPlayerTrends, fetchRecentMatches, resolveVanityAccount } from './api';

const id = '86745912';
const game = { match_id: 9100904020, hero: { id: 38, en: 'Beastmaster' } };
const reply = (body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => Response.json(body)));
afterEach(() => { vi.unstubAllGlobals(); });

describe('public history at the API boundary', () => {
  it('distinguishes an HTML app shell, the wrong player and malformed rows from an empty history', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<!doctype html>')));
    await expect(fetchRecentMatches(id)).rejects.toMatchObject({ code: 'invalid_history' });
    for (const bad of [
      { account_id: 123, matches: [] },
      { account_id: Number(id), matches: [null] },
      { account_id: Number(id), matches: [{ ...game, hero: null }] },
      { account_id: Number(id), matches: [{ ...game, match_id: -1 }] },
    ]) {
      reply(bad);
      await expect(fetchRecentMatches(id)).rejects.toMatchObject({ code: 'invalid_history' });
    }
    reply({ account_id: Number(id), matches: [] });
    await expect(fetchRecentMatches(id)).resolves.toMatchObject({ matches: [] });
  });

  it('keeps a verified loss, slot zero and all-zero KDA distinct from missing or invalid data', async () => {
    reply({ account_id: Number(id), matches: [
      game, { ...game, won: 0, slot: 10, kda: [1, -1, 2] },
      { ...game, won: false, slot: 0, kda: [0, 0, 0] },
    ] });
    const { matches } = await fetchRecentMatches(id);
    const unknown = { won: null, slot: null, kda: null };
    expect(matches).toMatchObject([unknown, unknown, { won: false, slot: 0, kda: [0, 0, 0] }]);
  });

  it('rejects mismatched optional data and out-of-range Steam accounts', async () => {
    reply({ account_id: 123, games_parsed: 10 });
    expect(await fetchPlayerProfile(id)).toBeNull();
    expect(await fetchPlayerTrends(id)).toBeNull();
    reply({ account_id: Number(id), games_parsed: -1 });
    expect(await fetchPlayerTrends(id)).toBeNull();
    reply({ account_id: 0x100000000 });
    expect(await resolveVanityAccount('invalid')).toBeNull();
    reply({ account_id: Number(id) });
    expect(await resolveVanityAccount('example')).toBe(id);
  });
});
