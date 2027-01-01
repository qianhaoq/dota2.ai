import { describe, expect, it, vi } from 'vitest';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { SUPPORTED_LANGS } from '../../lib/aiLanguage.js';
import { createAgentService } from '../../lib/agent/service.js';
import { catalog, choicesFor, heroDrillsFor, heroes, n5Meta, n5MetaData, plays, recipesFor, references, rollFor, rosterMeta, stages, tactics } from '../pve/guide';
import { EVENT_START, isMidwayMatch } from '../../lib/agent/midway/identity.js';
import { createMatchReader, projectMatch } from '../../lib/agent/midway/match.js';
import { clearsOf, createUpdates, publicJson, publicationUrl, sampleOf } from '../../lib/agent/midway/updates.js';
import { createMidwayService } from '../../lib/agent/midway/service.js';

const ID = '9139904700';
const boss = 'npc_dota_boss_cogliacci';
// Only allowlisted fields from a public four-person record. Sentinels test
// that neither profile data nor the minigame's PvP damage gets forwarded.
function match() {
  const players = [2, 105, 98, 35].map((hero_id, player_slot) => ({
    hero_id, player_slot, item_neutral: 12422, custom_game: { team: 2, winner: false },
    account_id: 123456789, personaname: 'never-pass', chat: ['untrusted'],
  }));
  return {
    match_id: Number(ID), lobby_type: 12, game_mode: 19, start_time: 1797148796, human_players: 4,
    duration: 2262, radiant_win: false, od_data: { has_parsed: true },
    players: [...players.slice(0, 3), {
      ...players[3], level: 27, deaths: 8, gold_spent: 40637, hero_damage: 8712,
      item_0: 12326, item_1: 156, item_2: 141, item_3: 12354, item_4: 158, item_5: 17,
      ability_upgrades_arr: [5154, -1, 13073, 12019, 12020],
      damage: { [boss]: 63873, npc_dota_hero_axe: 333, npc_dota_pugna_automaton: 3481 },
      damage_taken: { [boss]: 17559 }, deaths_log: [{ time: 2117, key: boss }, { time: 12, key: 'npc_dota_hero_axe' }],
      purchase_log: [{ key: 'boots', time: 2 }, { key: 'mjollnir', time: 1353 }, { key: '__proto__', time: 33 }],
    }],
  };
}

describe('Midway N5 editorial routes', () => {
  it('has one actionable explanation per event souvenir in every language and separates the two pools', () => {
    expect(Object.keys(plays).sort()).toEqual(Object.keys(catalog.souvenirs).sort());
    const played = new Set<string>();
    for (const hero of heroes) {
      const { opening, flex } = catalog.roster[hero.key as keyof typeof catalog.roster];
      const pool = [...opening, ...flex];
      expect(opening).toHaveLength(16);
      expect(new Set(pool).size).toEqual(pool.length);
      expect(rollFor(hero.key, ['__proto__', null, opening[0], opening[0], flex[0]])).toEqual([opening[0], flex[0]]);
      expect(rollFor(hero.key, pool)).toEqual(pool);
      for (const lang of ['en', 'zh', 'ru', 'es'] as const) {
        const rows = choicesFor(hero.key, lang);
        expect(rows.filter(r => r.opening).map(r => r.key)).toEqual(opening);
        expect(rows.filter(r => !r.opening).map(r => r.key)).toEqual(flex);
        for (const row of rows) {
          const key = row.key as keyof typeof plays;
          played.add(key);
          expect(row.name).toBeTruthy();
          expect(row.detail).toBe(plays[key][lang]);
          expect(row.detail).toMatch(lang === 'zh' ? /\p{Script=Han}/u : lang === 'ru' ? /\p{Script=Cyrillic}/u : /[a-z]/);
        }
      }
    }
    expect(played.size).toBe(184);
    for (const lang of ['en', 'zh', 'ru', 'es'] as const) {
      expect(new Set(Object.values(plays).map(p => p[lang])).size).toBe(played.size);
    }
    expect(rollFor('sniper', ['red_mist_war_drum', 'frosty_locket'])).toEqual([]);
    expect(choicesFor('__proto__', 'zh')).toEqual([]);
  });
  it('covers every event hero with measured N5 telemetry, legal pools, and recipes for each hero', () => {
    expect(heroes.map(h => h.id).sort((a, b) => a - b)).toEqual([
      2, 5, 9, 21, 23, 25, 35, 40, 50, 55, 70, 71, 72, 74, 90, 95, 98, 104, 105, 111, 113,
      123, 126, 128, 129, 135, 136, 138, 145, 150, 155,
    ]);
    expect(Object.keys(rosterMeta).sort()).toEqual(Object.keys(catalog.roster).sort());
    expect(Object.keys(n5MetaData.heroes).sort()).toEqual(Object.keys(catalog.roster).sort());
    expect(n5MetaData.total_runs).toBeGreaterThan(20_000);
    for (const hero of heroes) {
      const key = hero.key as keyof typeof catalog.roster;
      const pool = catalog.roster[key];
      const summary = n5Meta.heroSummary(hero.key, 'en')!;
      expect(heroByKey(hero.key)?.id).toBe(hero.id);
      expect(summary.runs).toBeGreaterThan(100);
      expect(summary.opening_souvenirs.length).toBeGreaterThan(0);
      expect(summary.final_items.length).toBeGreaterThan(0);
      const allPoolItems = new Set([...pool.store, ...pool.antiques]);
      for (const sv of summary.opening_souvenirs) {
        expect(pool.opening).toContain(sv.key);
        expect(Object.hasOwn(catalog.souvenirs, sv.key)).toBe(true);
      }
      for (const it of summary.final_items) {
        expect(allPoolItems.has(it.key) || Object.hasOwn(catalog.parts, it.key)).toBe(true);
      }
    }
    expect(n5Meta.heroSummary('lion', 'zh')).toBeNull();
    expect(n5Meta.heroSummary('constructor', 'en')).toBeNull();
    expect(heroDrillsFor('lion', 'zh')).toBeNull();
  });

  it.each(SUPPORTED_LANGS as (keyof typeof stages.first)[])('serves real N5 telemetry, recipes, and drills for every hero in %s', lang => {
    const summaries = heroes.map(h => n5Meta.heroSummary(h.key, lang)!);
    const allAntiques = new Set<string>();
    for (const hero of heroes) {
      const recipes = recipesFor(hero.key, lang);
      expect(recipes.map(r => r.key)).toEqual(catalog.roster[hero.key as keyof typeof catalog.roster].antiques);
      for (const { name, key, parts } of recipes) {
        expect(name).toBeTruthy();
        if (key === 'necronomicon_4') {
          expect(parts).toEqual([lang === 'zh' ? '死灵书（3级）' : lang === 'es' ? 'Necronomicón 3' : 'Necronomicon 3']);
        } else if (key === 'dc_devils_will') {
          expect(parts).toEqual([lang === 'zh' ? '达贡之神力（5级）' : lang === 'es' ? 'Dagón 5' : 'Dagon 5']);
        } else {
          expect(parts.length).toBeGreaterThan(1);
        }
        expect(parts.every(Boolean)).toBe(true);
        allAntiques.add(key);
      }
    }
    expect(allAntiques.size).toBe(25);
    for (const s of summaries) {
      expect(s.hero.trim()).not.toBe('');
      expect(s.role.trim()).not.toBe('');
      expect(s.opening_souvenirs.every(o => o.name && !o.name.includes('undefined'))).toBe(true);
      expect(s.final_items.every(it => it.name && !it.name.includes('undefined'))).toBe(true);
      expect(s.skills.levels.length).toBeGreaterThan(0);
    }
    expect(Object.keys(stages)).toEqual(Object.keys(tactics));
    for (const t of Object.values(tactics)) expect(t[lang as keyof typeof t].length).toBeGreaterThan(40);
    expect(references('shredder', lang).hero).toMatch(/\/heroes\/timbersaw$/);
    expect(references('windrunner', lang).stats).toMatch(/\/hero\/windranger$/);
  });
});

describe('Midway record boundary', () => {
  it('requires the event slot, mode, ID, roster, date and compatible lobby together', () => {
    const raw = match();
    expect(isMidwayMatch(raw, ID)).toBe(true);
    expect(projectMatch(raw, '9139904701', 'en')).toBeNull();
    const mutations = [
      { game_mode: 22 }, { lobby_type: 4 }, { start_time: EVENT_START - 1 }, { start_time: null },
      { human_players: 10 }, { players: raw.players.slice(0, 3) }, { players: raw.players.map(p => ({ ...p, item_neutral: null })) },
      ...[0, 26, 35].map(hero_id => ({ players: [{ ...raw.players[0], hero_id }, ...raw.players.slice(1)] })),
    ];
    for (const mutation of mutations) expect(projectMatch({ ...raw, ...mutation }, ID, 'zh')).toBeNull();
  });

  it('routes a confirmed match to the event while retaining the normal PvE parse and review blocks', async () => {
    const run = vi.fn();
    const svc = createAgentService({
      traces: { get: async () => null }, getMatchDetail: async () => match(), pipeline: { run },
    } as any);
    expect(await svc.availability(ID)).toMatchObject({
      midway_match_id: ID, can_parse: false, review_supported: false, degraded_available: false,
      midway_players: [
        { slot: 0, hero: 'axe' },
        { slot: 1, hero: 'techies' },
        { slot: 2, hero: 'shredder' },
        { slot: 3, hero: 'sniper' },
      ],
    });
    expect(await svc.prepare(ID)).toMatchObject({ status: 'unsupported_mode', reason: 'pve_not_supported' });
    expect(run).not.toHaveBeenCalled();
  });

  it('localizes boss names into all four UI languages in projected boss combat logs', () => {
    const ru = projectMatch(match(), ID, 'ru')!;
    const es = projectMatch(match(), ID, 'es')!;
    expect(ru.players[3].fights?.map((f: any) => f.boss)).toEqual(['Пугна', 'Кольяччи']);
    expect(es.players[3].fights?.map((f: any) => f.boss)).toEqual(['Pugna', 'Cogliacci']);
  });

  it('keeps the scoreboard independent of boss log events, filters other units and maps event items and upgrades', () => {
    const result = projectMatch(match(), ID, 'zh')!;
    expect(result).toMatchObject({ win: false, parsed: true, difficulty: null });
    expect(result.players[3]).toEqual({
      hero: 'sniper', level: 27, deaths: 8, spent: 40637, souvenirs: null, boxDamage: null, clownDamage: null,
      items: ['艾莫克之鞋', '撒旦之邪力', '代达罗斯之殇', '弩炮', '雷神之锤', '力量腰带'],
      itemKeys: ['treads_of_ermacor', 'satanic', 'greater_crit', 'dc_ballista', 'mjollnir', 'belt_of_strength'],
      skills: ['榴霰弹', null, '爆头', '瞄准', '暗杀'],
      fights: [{ boss: '帕格纳', dealt: 3481, taken: null, deaths: null },
        { boss: '科里奥克奇', dealt: 63873, taken: 17559, deaths: [2117] }],
      purchases: [{ time: 1353, name: '雷神之锤' }],
    });
    expect(JSON.stringify(result)).not.toMatch(/never-pass|untrusted|account_id|123456789|8712|333|__proto__/);
  });

  it('blanking the source restores unknowns, including an unconfirmed outcome, never a loss or empty evidence', () => {
    const players = match().players.map(({ hero_id, item_neutral }) => ({ hero_id, item_neutral }));
    const stripped = { ...match(), duration: null, players, od_data: undefined, radiant_win: null };
    const result = projectMatch(stripped, ID, 'en')!;
    expect(result).toMatchObject({ win: null, parsed: null, duration: null, difficulty: null });
    expect(result.players[3]).toEqual({ hero: 'sniper', level: null, deaths: null, spent: null, items: null, skills: null, fights: null, purchases: null, souvenirs: null, boxDamage: null, clownDamage: null });
    expect(projectMatch({ ...stripped, radiant_win: true }, ID, 'en')).toMatchObject({ win: true, difficulty: null });
    expect(projectMatch({ ...match(), radiant_win: true }, ID, 'en')!.win).toBeNull();
    const base = projectMatch({ ...match(), od_data: { has_parsed: false } }, ID, 'es')!;
    expect(base.players[3]).toMatchObject({ fights: null, purchases: null, deaths: 8 });
    expect(base.players[3].items).toContain('Satánico');
    const zero = { ...stripped, players: players.map(p => ({ ...p, deaths: 0, damage_taken: { [boss]: 0 } })), od_data: { has_parsed: true } };
    expect(projectMatch(zero, ID, 'ru')!.players[0]).toMatchObject({ deaths: 0, fights: [{ taken: 0, dealt: null, deaths: null }] });
  });

  it('only asks for souvenirs after opt-in, then joins by the same match and four hero/slot pairs', async () => {
    const raw = match();
    const source = {
      match_id: raw.match_id, start_time: raw.start_time, duration: raw.duration,
      players: raw.players.map(({ player_slot, hero_id }) => ({
        player_slot, hero_id, name: 'do not trust', souvenirs: hero_id === 35 ? [
          { key: 'item_dark_carnival_relic_drum_magazine', time: 19, name: 'poison' },
          { key: 'item_dark_carnival_relic_drum_magazine', time: raw.duration + 10 },
          { key: 'item_dark_carnival_relic___proto__', time: 80 },
        ] : [],
      })).reverse(),
    };
    const fetchImpl = vi.fn(async (_url: string, _options: RequestInit) => Response.json(source));
    const getMatchDetail = vi.fn(async () => raw);
    const reader = createMatchReader({ fetchImpl: fetchImpl as any, getMatchDetail });
    expect((await reader('https://evil.test/' + ID, 'zh')).error).toBe('invalid_match');
    expect(getMatchDetail).not.toHaveBeenCalled();
    expect((await reader(ID, 'zh')).match?.players[3].souvenirs).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    const get = async () => (await reader(ID, 'zh', { souvenirs: true })).match?.players[3].souvenirs;
    expect(await get()).toEqual([{ name: '弹鼓', time: 19, key: 'drum_magazine' }]);
    expect(fetchImpl).toHaveBeenCalledWith('https://midwaystats.com/data/games/' + ID + '.json', expect.objectContaining({ redirect: 'error' }));
    for (const mutation of [
      { match_id: 42 }, { duration: 2260 }, { start_time: 123 }, { won: true },
      { players: source.players.map(p => ({ ...p, player_slot: (p.player_slot + 1) % 4 })) },
    ]) {
      fetchImpl.mockResolvedValueOnce(Response.json({ ...source, ...mutation }));
      expect(await get()).toBeNull();
    }
    fetchImpl.mockRejectedValueOnce(new Error('offline'));
    expect(await get()).toBeNull();
    const offline = createMidwayService({ getMatchDetail, live: false });
    expect((await offline.readMatch(ID, 'zh')).match?.canSupplement).toBe(false);
  });
});

const NOW = Date.parse('2026-12-13T15:00:00Z');
const snap = {
  hero_id: 35, since: '2026-12-08T12:00:00Z', updated: '2026-12-13T12:00:00Z',
  souvenirs: { runs: 60, starting: [
    { runs: 30, key: 'item_dark_carnival_relic_drum_magazine' },
    { runs: 25, key: 'item_dark_carnival_relic_drum_magazine' },
    { runs: 50, key: 'item_dark_carnival_relic_double_bubble' },
    { runs: 70, key: 'item_dark_carnival_relic_gatling_core' },
  ] },
  items: { runs: 40, final: [{ runs: 10, item_id: 156 }, { runs: 30, item_id: 12354 }, { runs: 40, item_id: 9999999 }] },
};
const storeNotice = {
  appid: 570, gid: '689775938650508005', clan_steamid: '103582791433224455',
  event_name: '更新', announcement_body: { body: '迷乱奇境' }, rtime32_start_time: 1797148796,
};
const entry = '<entry><yt:videoId>IPYsch6cb00</yt:videoId><yt:channelId>UCNRQ-DWUXf4UVN9L31Y9f3Q</yt:channelId>'
  + '<title>Midway of Madness &amp; N5</title><published>2026-12-10T03:02:50+00:00</published></entry>';
function liveResponse(url: string) {
  if (url.startsWith('https://midwaystats.com/')) return Response.json(snap);
  if (url.startsWith('https://www.youtube.com/')) return new Response('<feed xmlns:yt="test">' + entry
    + entry.replace('UCNRQ', 'other') + entry.replace('Midway of Madness', 'Patch') + '</feed>');
  return Response.json({ events: [storeNotice,
    { ...storeNotice, appid: 571 }, { ...storeNotice, gid: 'https://untrusted.test' },
    { ...storeNotice, clan_steamid: 'another' }, { ...storeNotice, announcement_body: { body: 'Dota 2' } },
  ] });
}

describe('Midway live sources', () => {
  it('returns recent dated hero clears, filters unrelated items and keeps community names and raw figures out', async () => {
    const hero = heroes.find(h => h.key === 'sniper')!;
    const win = { match_id: 9139904100, won: true, boss3: 'Cogliacci', start_time: 1797148796, duration: 2697,
      items: [12354, 232323232, '156', '<img>', 156], name: 'private', account_id: 987654321, damage: 999999 };
    const source = { updated: snap.updated, matches: [
      { ...win, won: null }, { ...win, won: false }, { ...win, boss3: null }, { ...win, start_time: null },
      { ...win, start_time: NOW / 1000 }, { ...win, match_id: '9139904100/x' }, { ...win, duration: '10' },
      { ...win, match_id: win.match_id - 1, start_time: win.start_time - 200, items: null }, win, win,
    ] };
    const expected = [
      { id: '9139904100', duration: 2697, start: win.start_time, items: ['dc_ballista', 'satanic'] },
      { id: '9139904099', duration: 2697, start: win.start_time - 200, items: null },
    ];
    expect(clearsOf(source, hero, NOW)).toEqual(expected);
    expect(clearsOf({ ...source, hero_id: 2 }, hero, NOW)).toBeNull();
    expect(clearsOf({ ...source, matches: null }, hero, NOW)).toBeNull();
    const fetchImpl = vi.fn(async (url: string) => url.includes('/matches/') ? Response.json(source) : liveResponse(url));
    const getMatchDetail = vi.fn();
    const service = createMidwayService({ getMatchDetail, fetchImpl: fetchImpl as any, search: null, now: () => NOW });
    const feed = await service.updates(hero.key, 'zh', {});
    expect(feed?.clears?.data).toEqual(expected);
    expect(getMatchDetail).not.toHaveBeenCalled();
    // Five upstream reads: the clears, the mixed sample, the N5-only sample (#797), Valve's news and the video feed.
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    expect(fetchImpl).toHaveBeenCalledWith('https://midwaystats.com/data/matches/35.json', expect.objectContaining({ redirect: 'error' }));
    expect(fetchImpl).toHaveBeenCalledWith('https://midwaystats.com/data/levels/5/heroes/35.json', expect.objectContaining({ redirect: 'error' }));
    await service.updates(hero.key, 'zh', {});
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });

  it('flags a stale upstream sample even when the download succeeded', async () => {
    const updates = createUpdates({ fetchImpl: (async (url: string) => liveResponse(url)) as any, now: () => NOW + 86_400_000 });
    const feed = await updates.get('sniper', 'zh');
    expect(feed?.stats?.stale).toBe(true);
    expect(feed?.stats?.data.updated).toBe('2026-12-13T12:00:00.000Z');
  });

  it('uses each sample denominator and the selected hero pool, excluding impossible counts and mixed win rates', () => {
    const hero = heroes.find(h => h.key === 'sniper')!;
    const sample = sampleOf({ ...snap, win_rate: 0.1234 }, hero, NOW)!;
    expect(sample).toEqual({
      since: '2026-12-08', updated: '2026-12-13T12:00:00.000Z',
      opening: { total: 60, picks: [{ key: 'drum_magazine', runs: 30 }] },
      final: { total: 40, picks: [{ key: 'dc_ballista', runs: 30 }, { key: 'satanic', runs: 10 }] },
    });
    expect(sampleOf({ ...snap, hero_id: 2 }, hero, NOW)).toBeNull();
    expect(sampleOf({ ...snap, updated: '2026-12-14' }, hero, NOW)).toBeNull();
    expect(sampleOf({ ...snap, souvenirs: null }, hero, NOW)?.opening).toBeNull();
    expect(sampleOf({ ...snap, items: null, souvenirs: {} }, hero, NOW)).toBeNull();
  });

  it('coalesces identical refreshes, caches by language and hero, and keeps the old timestamp on failures', async () => {
    let now = NOW;
    let failed = false;
    const fetchImpl = vi.fn(async (url: string) => {
      if (failed) throw new Error('network');
      return liveResponse(url);
    });
    const updates = createUpdates({ fetchImpl: fetchImpl as any, now: () => now });
    expect(await updates.get('../../malicious', 'zh')).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([updates.get('sniper', 'zh'), updates.get('sniper', 'zh')]);
    expect(a).toEqual(b);
    // One read more than before #797 at every step below: the N5-only sample is a source of its own. This
    // fixture answers it with the mixed file, which is not an N5 file: read as "none", retried like a failure.
    expect(a?.n5).toBeNull();
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(a?.valve.data).toEqual([{ title: '更新', url: 'https://store.steampowered.com/news/app/570/view/689775938650508005?l=schinese', date: '2026-12-13' }]);
    expect(a?.videos.data).toEqual([{ title: 'Midway of Madness & N5', date: '2026-12-10', url: 'https://www.youtube.com/watch?v=IPYsch6cb00' }]);
    expect(a?.puppetVideos).toEqual(a?.videos);
    await updates.get('sniper', 'en');
    expect(fetchImpl).toHaveBeenCalledTimes(5);
    failed = true;
    now += 31 * 60_000;
    const partial = await updates.get('sniper', 'zh');
    expect(partial?.stats.stale).toBe(false);
    expect(partial?.valve).toEqual({ ...a?.valve, stale: true });
    expect(fetchImpl).toHaveBeenCalledTimes(7);
    now += 30 * 60_000;
    const stale = await updates.get('sniper', 'zh');
    expect(stale?.stats).toEqual({ ...a?.stats, stale: true });
    expect(stale?.videos).toEqual({ ...a?.videos, stale: true });
    expect(fetchImpl).toHaveBeenCalledTimes(11);
    await updates.get('sniper', 'zh');
    expect(fetchImpl).toHaveBeenCalledTimes(11);
    failed = false;
    now += 11 * 60_000;
    const fresh = await updates.get('sniper', 'zh');
    expect(fresh?.stats.stale).toBe(false);
    expect(fresh?.stats.checked).toBe(new Date(now).toISOString());
  });

  it('only spends on explicit discovery, filters unrelated or undated results and strips trackers', async () => {
    const hit = { title: 'Dota 2 迷乱奇境 N5 攻略', date: '2026-12-12', url: 'https://www.bilibili.com/video/BV1vSCpzJEJj/?from=test' };
    const second = { ...hit, url: 'https://www.youtube.com/watch?v=IPYsch6cb00' };
    const search = vi.fn(async () => ({
      results: [hit, hit, { ...second, date: null }, { ...second, date: '2026-12-02' },
        { ...second, title: 'Football' }, { ...second, url: 'https://www.youtube.com/redirect?u=bad' }],
    }));
    const updates = createUpdates({ fetchImpl: (async (url: string) => liveResponse(url)) as any, search: search as any, now: () => NOW });
    expect((await updates.get('sniper', 'zh'))?.guides).toBeNull();
    expect(search).not.toHaveBeenCalled();
    const result = await updates.get('sniper', 'zh', { discover: true });
    expect(result?.guides.data).toEqual([{ ...hit, url: 'https://www.bilibili.com/video/BV1vSCpzJEJj/' }]);
    expect(search).toHaveBeenCalledWith({ query: expect.stringContaining('狙击手') }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect((await updates.get('sniper', 'zh'))?.guides).toEqual(result?.guides);
    await updates.get('sniper', 'zh', { discover: true });
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('separates dated introductory guides from Puppet King results without a second search', async () => {
    const guide = { title: 'Dota 2 Midway of Madness N5 Sniper', date: '2026-12-12', url: 'https://www.youtube.com/watch?v=IPYsch6cb00' };
    const basics = { title: 'Best heroes for Midway of Madness', date: '2026-12-04', url: 'https://www.hotspawn.com/dota2/news/midway' };
    const search = vi.fn(async () => ({ results: [
      guide, basics, basics, { ...guide, date: '2026-12-06', url: 'https://www.youtube.com/watch?v=O-48i7Id7bA' },
      { ...basics, url: 'https://www.hotspawn.com/login' },
      { ...basics, url: 'https://www.hotspawn.com/dota2/news/no-date', date: null },
    ] }));
    const updates = createUpdates({ fetchImpl: (async (url: string) => liveResponse(url)) as any, search: search as any, now: () => NOW });
    const feed = await updates.get('sniper', 'zh', { discover: true });
    expect(feed?.guides.data).toEqual([guide]);
    expect(feed?.basics.data).toHaveLength(2);
    expect(feed?.basics.data).toContainEqual(basics);
    expect((await updates.get('sniper', 'zh'))?.basics).toEqual(feed?.basics);
    expect(search).toHaveBeenCalledOnce();
  });

  it('never follows source redirects, trusts a title as a URL or accepts oversized decoded responses', async () => {
    for (const url of ['http://youtu.be/example', 'javascript:alert(1)', 'https://www.youtube.com.evil.test/watch?v=IPYsch6cb00',
      'https://a@www.bilibili.com/video/BVtest/', 'https://www.youtube.com/watch?v=%0Atest', 'https://steamcommunity.com/login']) {
      expect(publicationUrl(url)).toBeNull();
    }
    expect(publicationUrl('https://www.youtube.com/watch?v=IPYsch6cb00&tracker=7')).toBe('https://www.youtube.com/watch?v=IPYsch6cb00');
    const fetchImpl = vi.fn(async () => new Response('a'.repeat(512 * 1024 + 1)));
    await expect(publicJson(fetchImpl, 'https://example.org/', 500, undefined)).rejects.toThrow('midway_source_too_large');
    expect(fetchImpl).toHaveBeenCalledWith('https://example.org/', expect.objectContaining({ redirect: 'error' }));
  });
});
