import { it, expect, describe } from 'vitest';
import { readFileSync } from 'node:fs';
import express from 'express';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createMcpServer, attachMcp } from '../src/index.js';
import { buildScoreboard } from '../../../lib/agent/scoreboard.js';
import { matchupBrief, matchupLines } from '../../../lib/data/reference/matchupBrief.js';

const load = (f) => JSON.parse(readFileSync(new URL(`../../../src/fixtures/coach/${f}`, import.meta.url), 'utf8'));
const raw = load('match9091400302.parsed.json');
const later = load('match9094562824.parsed.json');
const board = buildScoreboard(raw);

/** The API shape (packages/cli/src/coachApi.js) over the fixtures. */
const coach = {
  scoreboard: async (id) => {
    if (String(id) === '9091400302') return board;
    if (String(id) === '9094562824') return buildScoreboard(later);
    throw Object.assign(new Error('Match not found'), { code: 'NOT_FOUND' });
  },
  recent: async (account) => ({ account_id: Number(account), matches: [{ match_id: 9091400302, slot: 0 }] }),
  ask: async (id, hero, question) => ({ match_id: Number(id), hero: String(hero), answer: `answer about ${hero}: ${question}`, source: 'replay', unverified: [] }),
  matchup: async (hero, vs, rank) => {
    const b = matchupBrief(hero, vs, { rank });
    if (b.error) throw Object.assign(new Error(b.error), { code: 'INVALID_INPUT' });
    return { ...b, lines: { en: matchupLines(b, 'en'), zh: matchupLines(b, 'zh') } };
  },
};

async function connect(options) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer({ ...options });
  await server.connect(a);
  const client = new Client({ name: 't', version: '0' });
  await client.connect(b);
  return client;
}
const call = async (client, name, args) => {
  const r = await client.callTool({ name, arguments: args });
  return r.isError ? { error: r.content[0].text } : r.structuredContent;
};

describe('MCP tools (stdio)', () => {
  it('lists the five scoreboard/matchup/chat/wiki tools', async () => {
    const client = await connect({ coach });
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(['hero_matchup', 'match_scoreboard', 'recent_matches', 'replay_ask', 'wiki_lookup']);
  });

  it('match_scoreboard: roster without a hero, player scoreboard with one', async () => {
    const client = await connect({ coach });
    const roster = await call(client, 'match_scoreboard', { match_id: 9091400302 });
    expect(roster.roster).toHaveLength(10);
    expect(roster.note).toMatch(/replay_review/);
    const seat = await call(client, 'match_scoreboard', { match_id: 9091400302, hero: 'tidehunter' });
    expect(seat.schema).toBe('dota2.ai/scoreboard@1');
    expect(seat.player.hero.id).toBe(29);
    expect(seat.url).toBe('https://dota2.ai/r/9091400302?hero=tidehunter');
  });

  it('replay_ask and recent_matches work; errors are explicit', async () => {
    const client = await connect({ coach });
    expect((await call(client, 'replay_ask', { match_id: 9091400302, hero: 'tidehunter', question: 'why?' })).answer).toBe('answer about tidehunter: why?');
    expect((await call(client, 'match_scoreboard', { match_id: 9091400302, hero: 'axe' })).error).toMatch(/not in this match/);
    expect((await call(client, 'match_scoreboard', { match_id: 1 })).error).toMatch(/not found/);
    expect((await call(client, 'recent_matches', { account: '42' })).matches).toHaveLength(1);
  });
});

it('the shared HTTP /mcp only exposes tools wired per caller (one IP must not carry every agent\'s calls)', async () => {
  const app = express();
  app.use(express.json());
  attachMcp(app, { replayForRequest: () => ({ review: async () => ({}) }) });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const client = new Client({ name: 't', version: '0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`)));
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(['replay_review']);
    await client.close();
  } finally {
    server.close();
  }
});

describe('hero_matchup', () => {
  it('returns the pro matchup brief with ready-made lines, and a readable error for an unknown hero', async () => {
    const client = await connect({ coach });
    const r = await call(client, 'hero_matchup', { hero: 'tidehunter', vs: '熊战士' });
    expect(r.hero).toMatchObject({ id: 29, en: 'Tidehunter' });
    expect(r.vs).toMatchObject({ id: 70, zh: '熊战士' });
    expect(r.lane).toMatchObject({ verdict: 'unfavoured' });
    expect(r.your_items_vs_them[0].item.key).toBe('cyclone');
    expect(r.lines.zh[0]).toBe('潮汐猎人 对 熊战士（职业比赛，7.41 以来）');
    expect(await call(client, 'hero_matchup', { hero: 'nobody', vs: 'ursa' })).toEqual({ error: 'Unknown hero: nobody' });
  });

  it('passes rank through: by_rank for every bracket, lines for the one asked, STRATZ credited', async () => {
    const client = await connect({ coach });
    const r = await call(client, 'hero_matchup', { hero: 'tidehunter', vs: 'ursa', rank: 'ca' });
    expect(r.rank).toBe('ca');
    expect(Object.keys(r.by_rank)).toEqual(['hg', 'ca', 'la', 'di']);
    expect(r.rank_source.attribution).toEqual({ en: 'Data: STRATZ', url: 'https://stratz.com' });
    expect(r.lines.en.some((x) => x.startsWith('Crusader–Archon public games ('))).toBe(true);
  });
});

describe('wiki_lookup (offline-first stdio)', () => {
  it('runs mechanic, interact, and list mechanisms offline with lang decoration and maps not_found cleanly', async () => {
    const client = await connect({ coach });
    const mech = await call(client, 'wiki_lookup', { mode: 'mechanic', query: 'strong dispel', lang: 'en' });
    expect(mech).toMatchObject({ kind: 'mechanic', name: '驱散', redirected_from: '强驱散' });
    expect(mech.body).not.toContain('wiki:mechanic:');
    expect(mech.en_glossary?.['强驱散']).toBe('strong dispel');

    const mechRu = await call(client, 'wiki_lookup', { mode: 'mechanic', query: 'strong dispel', lang: 'ru' });
    expect(mechRu.ru_glossary).toBeTruthy();

    const inter = await call(client, 'wiki_lookup', {
      mode: 'interact',
      heroes: ['axe', 'bristleback'],
      items: ['bkb'],
      topics: ['bkb', 'break'],
      lang: 'en',
    });
    expect(inter.kind).toBe('interact');
    expect(inter.heroes).toEqual(['axe', 'bristleback']);
    expect(inter.items).toEqual(['black_king_bar']);
    expect(inter.interactions.breakable?.some((e) => e.hero === 'bristleback')).toBe(true);

    const ls = await call(client, 'wiki_lookup', { mode: 'list', scope: 'mechanisms' });
    expect(ls.kind).toBe('list');
    expect(ls.scope).toBe('mechanisms');
    expect(Object.keys(ls.sections).length).toBeGreaterThan(3);

    const missing = await call(client, 'wiki_lookup', { mode: 'item', item: 'nonexistent_item_xyz_999' });
    expect(missing.error).toBe('item_not_found');
  });
});
