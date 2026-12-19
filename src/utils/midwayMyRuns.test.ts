import { describe, expect, it, vi } from 'vitest';
import { createMidwayTraceBuilder } from '../../packages/review-engine/src/trace/index.js';
import { createMidwayService } from '../../lib/agent/midway/service.js';
import { MIDWAY_TOOLS, createMidwayAdvisor, midwaySystem, parseMidwayBody } from '../../lib/agent/midway/advisor.js';
import { HISTORY_RUNS, myRunsAnswer, readHistory } from '../../lib/agent/midway/history.js';
import { shapeRuns, summarizeRuns } from '../../lib/agent/midway/runs.js';
import { runMidwayTool, stripToolEvidence } from '../../lib/agent/midway/tools.js';
import { book, combat, encounters } from '../../lib/agent/midway/data.js';
import { EVENT_START } from '../../lib/agent/midway/identity.js';

/**
 * The coach reads the player's own runs (#809). "Which heroes can I not beat, and do I keep losing the same way?"
 * had no answer in the coach: it knew the guides and one attached run, never the player's record. With an account
 * bound on the page it now reads the public record, and the stored replays of the hero's latest runs.
 */
const ACCOUNT = '987654321';
const heroId = (key: string) => book.heroFor(key)!.id;
const DAY = 86_400;
/** OpenDota `/players/:id/matches` rows, as the "My runs" list reads them. `slot` < 128 is the first team. */
const row = (match_id: number, hero: string, day: number, won: boolean | null, extra: Record<string, unknown> = {}) => ({
  match_id, hero_id: heroId(hero), game_mode: 19, lobby_type: 12, start_time: EVENT_START + day * DAY + 3600, player_slot: 0,
  ...(won == null ? {} : { radiant_win: won }), duration: 2262, deaths: 8, party_size: 4, leaver_status: 0, ...extra,
});
const rows = [
  row(9150000001, 'lina', 1, false, { duration: 1300, deaths: 6 }),
  row(9150000002, 'lina', 2, false, { duration: 1410, deaths: 9 }),
  row(9150000003, 'lina', 3, false, { duration: 2262, deaths: 8 }),
  row(9150000004, 'lina', 4, false, { duration: null, deaths: null, party_size: null, leaver_status: undefined }),
  row(9150000005, 'axe', 2, true, { duration: 2400, deaths: 2 }),
  row(9150000006, 'axe', 3, false),
  row(9150000007, 'sniper', 4, null), // the record left the result out
  row(9150000008, 'sniper', 5, false),
];
const listOf = (source: unknown[]) => {
  const runs = shapeRuns(source);
  return { runs, ...summarizeRuns(runs), empty_hint: runs.length ? null : 'private_or_no_runs', checked: '2026-12-19T21:00:00.000Z' };
};
const data = listOf(rows);

/** A parsed replay of one run: two bosses met, the second not killed, three deaths the scoreboard counts. */
function traceOf(matchId: number, hero = 'lina') {
  const b = createMidwayTraceBuilder();
  b.addMidwayRow({ type: 'meta', schema: 'dota2.ai/midway-extract@1', match_id: matchId, game_mode: 19, game_winner: 3, difficulty: 5,
    heroes: [hero, 'axe', 'sniper', 'techies'].filter((h, i, all) => all.indexOf(h) === i).slice(0, 4).map((h, slot) => ({ slot, hero: h, hero_unit: 'npc_dota_hero_' + h })), affix_manager_seen: true, warnings: [] });
  const fight = (boss: string, unit: string, from: number, to: number, killed: boolean) => {
    b.addMidwayRow({ type: 'boss_contact', boss, boss_unit: unit, t: from, tick: from, heroes: [{ slot: 0, hero, hp: 2000, max_hp: 2400, level: 19, items: [] }] });
    b.addMidwayRow({ type: 'boss_window', boss, boss_unit: unit, first_damage_t: from, last_damage_t: to, deaths_t: killed ? [to] : [], death_t: killed ? to : null, killed });
  };
  fight('sven', 'npc_dota_sven_automaton', 1280, 1370, true);
  fight('cogliacci', 'npc_dota_boss_cogliacci', 2100, 2290, false);
  const death = (t: number, attacker: string) => b.addEvent({ t, type: 'DOTA_COMBATLOG_DEATH', attacker, attacker_team: 3, target: 'npc_dota_hero_' + hero, target_hero: true, target_illusion: false, target_team: 2, inflictor: null });
  death(600, 'npc_dota_frog_melee_creep');
  death(2200, 'npc_dota_boss_cogliacci');
  death(2280, 'npc_dota_boss_cogliacci');
  return b.finish();
}

describe('the request may carry the bound account', () => {
  const ask = { hero: 'lina', mode: 'ask', question: '我哪些英雄一直打不过？', lang: 'zh' };
  it('keeps a Steam account id, and has none when none was sent', () => {
    expect(parseMidwayBody({ ...ask, account: ACCOUNT }).account).toBe(ACCOUNT);
    expect(parseMidwayBody({ ...ask, account: 987654321 }).account).toBe(ACCOUNT);
    expect(parseMidwayBody(ask).account).toBeNull();
    expect(parseMidwayBody({ ...ask, account: null }).account).toBeNull();
  });
  it('refuses what is not an account id rather than reading somebody else\'s record', () => {
    for (const account of ['12ab', '', '0', '-5', '99999999999', { id: 1 }, ['1']]) {
      expect(parseMidwayBody({ ...ask, account })).toEqual({ error: 'invalid_account' });
    }
  });
});

describe('reading the record and the stored replays for a turn', () => {
  it('reads nothing without an account, or where the list is not served', async () => {
    const readRuns = vi.fn(async () => ({ data }));
    expect(await readHistory({ readRuns, readTrace: null, account: null, hero: 'lina' })).toBeNull();
    expect(await readHistory({ readRuns: null, readTrace: null, account: ACCOUNT, hero: 'lina' })).toBeNull();
    expect(readRuns).not.toHaveBeenCalled();
  });

  it('says the record was not read when the source fails or is late — never an empty record', async () => {
    expect(await readHistory({ readRuns: async () => ({ error: 'runs_busy' }), readTrace: null, account: ACCOUNT, hero: 'lina' })).toEqual({ error: 'runs_busy' });
    expect(await readHistory({ readRuns: async () => { throw new Error('boom'); }, readTrace: null, account: ACCOUNT, hero: 'lina' })).toEqual({ error: 'runs_unavailable' });
    const never = new Promise<any>(() => {});
    expect(await readHistory({ readRuns: () => never, readTrace: null, account: ACCOUNT, hero: 'lina', budgetMs: 20 })).toEqual({ error: 'runs_unavailable' });
  });

  it('looks for the stored replays of the hero\'s latest runs only, and takes a replay only when it is that run\'s', async () => {
    const asked: string[] = [];
    const readTrace = async (id: string) => {
      asked.push(id);
      if (id === '9150000004') return traceOf(9150000004);
      if (id === '9150000003') return traceOf(9150000099); // a trace that names another match
      if (id === '9150000002') return traceOf(9150000002, 'axe'); // a trace without this hero
      if (id === '9150000001') throw new Error('store unavailable');
      return null;
    };
    const out: any = await readHistory({ readRuns: async () => ({ data }), readTrace, account: ACCOUNT, hero: 'lina' });
    expect(asked.sort()).toEqual(['9150000001', '9150000002', '9150000003', '9150000004']);
    expect([...out.traces.keys()]).toEqual(['9150000004']);
    // Looked for and not found is "not parsed"; a read that failed is not among them.
    expect([...out.read].sort()).toEqual(['9150000002', '9150000003', '9150000004']);
    expect(out.hero).toBe('lina');
  });

  it('reads at most the latest few, and leaves a replay that is late unknown', async () => {
    const many = listOf(Array.from({ length: 9 }, (_, i) => row(9150001000 + i, 'lina', i + 1, false)));
    const asked: string[] = [];
    const out: any = await readHistory({
      readRuns: async () => ({ data: many }), account: ACCOUNT, hero: 'lina', budgetMs: 60,
      readTrace: async (id: string) => { asked.push(id); if (id === '9150001008') await new Promise((r) => setTimeout(r, 500)); return null; },
    });
    expect(asked).toHaveLength(HISTORY_RUNS);
    expect(asked).toContain('9150001008');
    expect(out.read.has('9150001008')).toBe(false);
    expect(out.read.size).toBe(HISTORY_RUNS - 1);
  });
});

describe('what the coach is told (pve_my_runs)', () => {
  const history = { data, hero: 'lina', traces: new Map([['9150000004', traceOf(9150000004)]]), read: new Set(['9150000004', '9150000003', '9150000002']) };
  const tool = (args: Record<string, unknown>, ctxHistory: any, hero = 'lina', lang = 'zh') =>
    stripToolEvidence(runMidwayTool('pve_my_runs', args, { body: { hero, lang, mode: 'ask' }, history: ctxHistory }));

  it('is one of the coach\'s tools, named in its prompt in every language', () => {
    expect(MIDWAY_TOOLS.map((t: any) => t.name)).toContain('pve_my_runs');
    for (const lang of ['en', 'zh', 'ru', 'es']) expect(midwaySystem(lang)).toContain('- pve_my_runs: ');
  });

  it('says so when no account is bound, and where one is bound', () => {
    const out = tool({}, null);
    expect(out).toMatchObject({ account_bound: false, gaps: ['no_account_bound'] });
    expect(out.note).toContain('我的对局');
    expect(tool({}, null, 'lina', 'en').note).toContain('"My runs"');
    expect(out.totals).toBeUndefined();
  });

  it('says the record was not read now, without a tally', () => {
    const out = tool({}, { error: 'runs_busy' });
    expect(out).toEqual({ ref: 'midway:my_runs', account_bound: true, available: false, gaps: ['runs_not_read_now:runs_busy'] });
  });

  it('gives the tallies per hero and names the heroes never won with — not one whose result is unknown', () => {
    const out = tool({}, history);
    expect(out.totals).toEqual({ runs: 8, wins: 1, losses: 6, result_unknown: 1 });
    expect(out.heroes).toEqual([
      { hero: '莉娜', runs: 4, wins: 0, losses: 4, result_unknown: 0, first_win_on_run: null },
      { hero: '斧王', runs: 2, wins: 1, losses: 1, result_unknown: 0, first_win_on_run: 1 },
      { hero: '狙击手', runs: 2, wins: 0, losses: 1, result_unknown: 1, first_win_on_run: null },
    ]);
    expect(out.never_won_with).toEqual(['莉娜']);
    expect(out.record.difficulty).toBeNull();
    expect(out.record.checked).toBe('2026-12-19T21:00:00.000Z');
    expect(out.gaps).toContain('difficulty_not_published_by_the_public_record');
  });

  it('lists the hero\'s latest runs, newest first, with what the record left out unknown', () => {
    const out = tool({}, history);
    expect(out.hero_runs).toMatchObject({ hero: '莉娜', runs: 4, wins: 0, losses: 4, result_unknown: 0 });
    const [newest, third, second, oldest] = out.hero_runs.latest_first;
    expect(newest).toMatchObject({ result: 'lost', length: null, deaths: null, party_size: null, left_early: null });
    expect(third).toMatchObject({ result: 'lost', length: '37:42', deaths: 8, party_size: 4, left_early: false });
    expect(second).toMatchObject({ length: '23:30', deaths: 9 });
    expect(oldest).toMatchObject({ length: '21:40', deaths: 6 });
    expect(out.hero_runs.latest_first.map((r: any) => r.date)).toEqual([...out.hero_runs.latest_first.map((r: any) => r.date)].sort().reverse());
  });

  it('tells a parsed run from one not parsed and from one whose replay was not read', () => {
    const out = tool({}, history);
    const [newest, third, second, oldest] = out.hero_runs.latest_first;
    expect(newest.replay).toEqual({
      parsed: true,
      difficulty: 'N5',
      bosses_met: [
        // Named as the zone names its bosses everywhere else.
        { boss: encounters.sven.name.zh, killed: true, your_deaths_in_fight: 0 },
        { boss: combat.cogliacci.zh, killed: false, your_deaths_in_fight: 2 },
      ],
      your_deaths: 3,
      your_deaths_outside_boss_fights: 1,
    });
    expect(third.replay).toEqual({ parsed: false });
    expect(second.replay).toEqual({ parsed: false });
    expect(oldest.replay).toBeNull(); // not read this turn: unknown, never "not parsed"
    expect(out.gaps).toContain('some_replays_not_read_now');
    expect(out.gaps.some((g: string) => g.startsWith('a_run_not_parsed_has_no_boss_or_death_detail'))).toBe(true);
  });

  it('lists a hero whose replays were not read, without making anything up about them', () => {
    const out = tool({ hero: 'axe' }, history);
    expect(out.hero_runs).toMatchObject({ hero: '斧王', runs: 2, wins: 1, losses: 1 });
    expect(out.hero_runs.latest_first.map((r: any) => r.replay)).toEqual([null, null]);
    expect(out.gaps).toContain('replays_of_this_hero_not_read_now');
    expect(out.gaps).not.toContain('some_replays_not_read_now');
    // A hero never played: no runs, and nothing made up.
    expect(tool({ hero: 'oracle' }, history).hero_runs).toEqual({ hero: book.heroFor('oracle')!.zh, runs: 0, wins: 0, losses: 0, result_unknown: 0, latest_first: [] });
    expect(tool({ hero: 'not a hero' }, history)).toEqual({ error: 'unknown_hero:not a hero' });
  });

  it('says an empty list may be a private profile', () => {
    const out = tool({}, { data: listOf([]), hero: 'lina', traces: new Map(), read: new Set() });
    expect(out.totals).toEqual({ runs: 0, wins: 0, losses: 0, result_unknown: 0 });
    expect(out.never_won_with).toEqual([]);
    expect(out.gaps).toContain('no_runs_listed:profile_private_or_no_event_runs');
  });

  it('names no account and no match, in the answer or on its cards', () => {
    const { result, evidence } = myRunsAnswer(history as any, 'lina', 'zh');
    const text = JSON.stringify({ result, evidence });
    expect(text).not.toContain(ACCOUNT);
    expect(text).not.toMatch(/91500000\d\d/);
    expect(evidence.map((e) => e.label)).toEqual(['我的对局', '我的对局 · 莉娜']);
    expect(evidence[0].detail).toContain('莉娜 0/4');
    expect(evidence[1].detail.split('\n')).toHaveLength(4);
    expect(evidence[1].detail).toContain('N5');
  });
});

describe('a question about the player\'s own record, end to end', () => {
  it('reads the record once with the bound account, hands the model the tallies and never the account', async () => {
    const readRuns = vi.fn(async (_account: string, _opts?: any) => ({ data }));
    const readTrace = vi.fn(async (id: string, _opts?: any) => (id === '9150000004' ? traceOf(9150000004) : null));
    const advisor = createMidwayAdvisor({ readMatch: async () => ({ error: 'not_found' }), readTrace, readRuns });
    const seen: string[] = [];
    let step = 0;
    const out: any = await advisor({
      body: parseMidwayBody({ mode: 'ask', hero: 'lina', lang: 'zh', question: '我的莉娜为什么一直打不过？', history: [], account: ACCOUNT }),
      complete: async ({ messages, tools }: any) => {
        seen.push(JSON.stringify({ messages, tools }));
        step += 1;
        if (step === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'pve_my_runs', args: {} }], usage: { input: 100, output: 20 } };
        return { text: '莉娜你打了 4 把，4 把都没过。最近一把在录像里是 N5：斯温打掉了，木偶王没打掉，你在这场首领战里死了 2 次。', toolCalls: [], usage: { input: 200, output: 60 } };
      },
    });
    expect(out.status).toBe('ok');
    expect(out.unverified ?? []).toEqual([]);
    expect(readRuns).toHaveBeenCalledTimes(1);
    expect(readRuns.mock.calls[0][0]).toBe(ACCOUNT);
    expect(readTrace.mock.calls.map(([id]) => id).sort()).toEqual(['9150000001', '9150000002', '9150000003', '9150000004']);
    expect(seen).toHaveLength(2);
    for (const sent of seen) expect(sent).not.toContain(ACCOUNT);
    expect(seen[1]).toContain('never_won_with');
    expect(JSON.stringify(out)).not.toContain(ACCOUNT);
  });

  it('reads nothing when the coach does not ask for the record, and each hero asked about once', async () => {
    const readRuns = vi.fn(async (_account: string, _opts?: any) => ({ data }));
    const readTrace = vi.fn(async (_id: string, _opts?: any) => null);
    const advisor = createMidwayAdvisor({ readMatch: async () => ({ error: 'not_found' }), readTrace, readRuns });
    const body = () => parseMidwayBody({ mode: 'ask', hero: 'lina', lang: 'zh', question: '莉娜开局选什么纪念品？', history: [], account: ACCOUNT });
    let step = 0;
    await advisor({
      body: body(),
      complete: async () => {
        step += 1;
        if (step === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'pve_hero_guide', args: {} }], usage: { input: 100, output: 20 } };
        return { text: '先看英雄打法里的首选纪念品。', toolCalls: [], usage: { input: 200, output: 20 } };
      },
    });
    expect(readRuns).not.toHaveBeenCalled();
    expect(readTrace).not.toHaveBeenCalled();

    // Asked about Axe twice and Lina once: the record is read for each hero once, and the replays are that hero's.
    step = 0;
    const seen: any[] = [];
    await advisor({
      body: body(),
      complete: async ({ messages }: any) => {
        step += 1;
        if (step === 1) return { text: '', toolCalls: [
          { id: 'c1', name: 'pve_my_runs', args: { hero: 'axe' } },
          { id: 'c2', name: 'pve_my_runs', args: { hero: '斧王' } },
          { id: 'c3', name: 'pve_my_runs', args: {} },
        ], usage: { input: 100, output: 20 } };
        seen.push(...messages.filter((m: any) => m.role === 'tool'));
        return { text: '斧王打了 2 把，赢了 1 把。', toolCalls: [], usage: { input: 200, output: 20 } };
      },
    });
    expect(readRuns).toHaveBeenCalledTimes(2);
    expect(readTrace.mock.calls.map(([id]) => id).sort()).toEqual(['9150000001', '9150000002', '9150000003', '9150000004', '9150000005', '9150000006']);
    expect(seen).toHaveLength(3);
    // Looked for and not stored: "not parsed", for the hero each call asked about.
    for (const message of seen) expect(String(message.content)).toContain('"parsed":false');
    expect(String(seen[0].content)).not.toContain('replays_of_this_hero_not_read_now');
  });

  it('through the service: the store failing for a run leaves that run unknown, not "not parsed"', async () => {
    const fetchPlayerMatches = vi.fn(async (_account: string, _query?: any, _opts?: any) => rows);
    const readTrace = vi.fn(async (id: string) => {
      if (id === '9150000004') return traceOf(9150000004);
      if (id === '9150000003') throw new Error('store unavailable');
      return null;
    });
    const service: any = createMidwayService({ getMatchDetail: vi.fn(), live: false, readTrace, fetchPlayerMatches } as any);
    let step = 0;
    let handed = '';
    const out = await service.answer({
      body: service.parse({ mode: 'ask', hero: 'lina', lang: 'zh', question: '我的莉娜为什么一直打不过？', history: [], account: ACCOUNT }),
      complete: async ({ messages }: any) => {
        step += 1;
        if (step === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'pve_my_runs', args: {} }], usage: { input: 100, output: 20 } };
        handed = String(messages.find((m: any) => m.role === 'tool').content);
        return { text: '莉娜你打了 4 把，都没赢。', toolCalls: [], usage: { input: 200, output: 20 } };
      },
    });
    expect(out.status).toBe('ok');
    expect(fetchPlayerMatches).toHaveBeenCalledTimes(1);
    expect(fetchPlayerMatches.mock.calls[0][0]).toBe(ACCOUNT);
    const answer = JSON.parse(handed);
    expect(answer.hero_runs.latest_first.map((r: any) => r.replay?.parsed ?? null)).toEqual([true, null, false, false]);
    expect(answer.gaps).toContain('some_replays_not_read_now');
    expect(handed).not.toContain(ACCOUNT);
  });

  it('does not read anybody\'s record when no account came with the question', async () => {
    const readRuns = vi.fn(async () => ({ data }));
    const advisor = createMidwayAdvisor({ readMatch: async () => ({ error: 'not_found' }), readRuns });
    let step = 0;
    const out: any = await advisor({
      body: parseMidwayBody({ mode: 'ask', hero: 'lina', lang: 'zh', question: '我的莉娜为什么一直打不过？', history: [] }),
      complete: async ({ messages }: any) => {
        step += 1;
        if (step === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'pve_my_runs', args: {} }], usage: { input: 100, output: 20 } };
        expect(JSON.stringify(messages)).toContain('no_account_bound');
        return { text: '这台设备上还没有绑定 Steam 账号，所以我看不到你自己的对局记录。在复盘页的「我的对局」里输入好友码后再问我。', toolCalls: [], usage: { input: 200, output: 60 } };
      },
    });
    expect(readRuns).not.toHaveBeenCalled();
    expect(out.status).toBe('ok');
  });
});
