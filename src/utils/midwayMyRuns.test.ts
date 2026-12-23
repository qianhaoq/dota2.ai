import { describe, expect, it, vi } from 'vitest';
import { createMidwayTraceBuilder } from '../../packages/review-engine/src/trace/index.js';
import { gzipSync } from 'node:zlib';
import { createMidwayService } from '../../lib/agent/midway/service.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createBucketStore, createTraceStore } from '../../lib/agent/stores.js';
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
    const out: any = await readHistory({ readRuns: async () => ({ data: listOf([...rows, row(9150000000, 'lina', 0, false)]) }), readTrace, account: ACCOUNT, hero: 'lina' });
    expect(asked.sort()).toEqual(['9150000000', '9150000001', '9150000002', '9150000003', '9150000004']);
    expect([...out.traces.keys()]).toEqual(['9150000004']);
    // "Not parsed" is only the run nothing is stored for. A read that failed, and a stored trace that is not this
    // hero's run, are not among the runs read: their replays stay unknown.
    expect([...out.read].sort()).toEqual(['9150000000', '9150000004']);
    expect(out.hero).toBe('lina');
  });

  it('reads at most the latest few, and leaves a replay that is late unknown', async () => {
    const count = HISTORY_RUNS + 4;
    const many = listOf(Array.from({ length: count }, (_, i) => row(9150001000 + i, 'lina', (i + 1) / 2, false)));
    const newest = String(9150001000 + count - 1);
    const asked: string[] = [];
    const out: any = await readHistory({
      readRuns: async () => ({ data: many }), account: ACCOUNT, hero: 'lina', budgetMs: 60,
      readTrace: async (id: string) => { asked.push(id); if (id === newest) await new Promise((r) => setTimeout(r, 500)); return null; },
    });
    expect(HISTORY_RUNS).toBe(8);
    expect(asked).toHaveLength(HISTORY_RUNS);
    expect(asked.sort()).toEqual(Array.from({ length: HISTORY_RUNS }, (_, i) => String(9150001000 + count - 1 - i)).sort());
    expect(out.read.has(newest)).toBe(false);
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
    expect(out).toMatchObject({ account_bound: false, n5_checklist: null, gaps: ['no_account_bound', 'n5_checklist_not_sent'] });
    expect(out.note).toContain('我的对局');
    expect(tool({}, null, 'lina', 'en').note).toContain('"My runs"');
    expect(out.totals).toBeUndefined();
  });

  it('says the record was not read now, without a tally', () => {
    const out = tool({}, { error: 'runs_busy' });
    expect(out).toEqual({ ref: 'midway:my_runs', account_bound: true, available: false, n5_checklist: null, gaps: ['runs_not_read_now:runs_busy', 'n5_checklist_not_sent'] });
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
    expect(newest).toMatchObject({ result: 'lost', length: null, deaths: null, left_early: null });
    expect(third).toMatchObject({ result: 'lost', length: '37:42', deaths: 8, left_early: false });
    // The size of the party the player queued with is not a fact about the run: a 1 was read as "a solo run" (#816).
    for (const run of out.hero_runs.latest_first) expect(Object.keys(run).sort()).toEqual(['date', 'deaths', 'left_early', 'length', 'replay', 'result']);
    expect(JSON.stringify(out)).not.toMatch(/party/);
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
      gaps: [],
    });
    expect(third.replay).toEqual({ parsed: false });
    expect(second.replay).toEqual({ parsed: false });
    expect(oldest.replay).toBeNull(); // not read this turn: unknown, never "not parsed"
    expect(out.gaps).toContain('some_replays_not_read_now');
    expect(out.gaps.some((g: string) => g.startsWith('a_run_not_parsed_has_no_boss_or_death_detail'))).toBe(true);
  });

  it('keeps what a replay could not establish unknown, with the audits\' gaps beside it', () => {
    const at = (trace: any) => tool({}, { data, hero: 'lina', traces: new Map([['9150000004', trace]]), read: new Set(['9150000004']) }).hero_runs.latest_first[0];
    // A trace from before squad-contest deaths were told apart: its count may include them, so it is no count.
    // The record's own deaths stay in the row.
    const { deaths_off_scoreboard: _a, deaths_without_team: _b, ...older } = traceOf(9150000004) as any;
    const old = at({ ...older, build: 1 });
    expect(old.replay.your_deaths).toBeNull();
    expect(old.replay.your_deaths_outside_boss_fights).toBeNull();
    expect(old.replay.gaps).toContain('trace_predates_scoreboard_death_filter_total_may_include_squad_contest_deaths');
    expect(old.replay.gaps).toContain('deaths_outside_boss_fights_not_established');
    expect(old.replay.bosses_met.map((b: any) => b.your_deaths_in_fight)).toEqual([0, 2]);
    expect(old.replay.difficulty).toBe('N5');

    // A trace with no boss fight recorded: the deaths are not "all outside the boss fights".
    const b = createMidwayTraceBuilder();
    b.addMidwayRow({ type: 'meta', schema: 'dota2.ai/midway-extract@1', match_id: 9150000004, game_mode: 19, game_winner: 3, difficulty: 5,
      heroes: ['lina', 'axe', 'sniper', 'techies'].map((h, slot) => ({ slot, hero: h, hero_unit: 'npc_dota_hero_' + h })), affix_manager_seen: true, warnings: [] });
    b.addEvent({ t: 600, type: 'DOTA_COMBATLOG_DEATH', attacker: 'npc_dota_frog_melee_creep', attacker_team: 3, target: 'npc_dota_hero_lina', target_hero: true, target_illusion: false, target_team: 2, inflictor: null });
    const bare = at(b.finish());
    expect(bare.replay.your_deaths).toBe(1);
    expect(bare.replay.your_deaths_outside_boss_fights).toBeNull();
    expect(bare.replay.bosses_met).toEqual([]);
    expect(bare.replay.gaps).toEqual(expect.arrayContaining(['no_boss_fights_recorded_in_trace', 'deaths_outside_boss_fights_not_established']));

    // No combat log at all: no death count, and no difficulty where the replay's rules did not say one.
    const mute = at({ ...(traceOf(9150000004) as any), has_combat_events: false, deaths: null, difficulty: null, difficulty_label: null });
    expect(mute.replay.your_deaths).toBeNull();
    expect(mute.replay.difficulty).toBeNull();
    expect(mute.replay.gaps).toEqual(expect.arrayContaining(['combat_events_missing_deaths_unknown', 'difficulty_not_in_replay_rules']));
    // Gaps about what the row does not show (damage, sockets, saves) are not repeated on it; an extractor's
    // warning about anything else is.
    const warned = at({ ...(traceOf(9150000004) as any), warnings: ['affix_owner_mismatch', 'boss_window_truncated'] });
    expect(warned.replay.gaps).toEqual(['extractor_warning:boss_window_truncated']);
    for (const row of [old, bare, mute, warned]) expect(row.replay.gaps.join(' ')).not.toMatch(/socket|affix|defensive|damage_may|cooldown/);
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

/**
 * The N5 checklist (#812). The public record has no difficulty, so a player who cleared every hero on a lower one
 * and is stuck at N5 has nobody on the "never won with" list. The page has a checklist they tick themselves; the
 * coach is now told what is on it.
 */
describe('the reader\'s N5 checklist', () => {
  const roster = book.heroes.map((h: any) => h.key);
  const ask = { hero: 'lina', mode: 'ask', question: '我还剩哪些英雄，先打哪个？', lang: 'zh' };
  const table = { stale: false, checked: '2026-12-19T16:30:00.000Z', data: {
    since: '2026-12-14', updated: '2026-12-19T16:21:20.765Z', runs: 20769,
    heroes: { oracle: { runs: 1316, wins: 883 }, axe: { runs: 3600, wins: 1834 }, lina: { runs: 4183, wins: 1999 } } } };
  const history = { data, hero: 'lina', traces: new Map(), read: new Set() };
  const tool = (ctx: Record<string, any>, cleared: string[] | null, lang = 'zh') =>
    stripToolEvidence(runMidwayTool('pve_my_runs', {}, { body: { hero: 'lina', lang, mode: 'ask', cleared }, ...ctx }));

  it('comes with the question as hero keys, each once and in roster order', () => {
    expect(parseMidwayBody({ ...ask, cleared: ['sniper', 'axe', 'axe'] }).cleared).toEqual(roster.filter((k: string) => k === 'axe' || k === 'sniper'));
    expect(parseMidwayBody({ ...ask, cleared: [] }).cleared).toEqual([]);
    // None sent is unknown: not "nothing ticked".
    expect(parseMidwayBody(ask).cleared).toBeNull();
    expect(parseMidwayBody({ ...ask, cleared: null }).cleared).toBeNull();
    for (const cleared of ['axe', ['not_a_hero'], [35], [null], { axe: true }, Array(3 * roster.length).fill('axe')]) {
      expect(parseMidwayBody({ ...ask, cleared })).toEqual({ error: 'invalid_cleared' });
    }
  });

  it('needs no account: ticked and not ticked heroes, as the reader\'s own marks', () => {
    const out = tool({}, ['axe', 'sniper']);
    expect(out.account_bound).toBe(false);
    const list = out.n5_checklist;
    expect(list.source).toContain('their own mark, not checked against any record');
    expect(list.note).toContain('not a hero they failed with');
    expect(list).toMatchObject({ ticked: 2, of: roster.length });
    expect(list.ticked_heroes).toEqual(roster.filter((k: string) => k === 'axe' || k === 'sniper').map((k: string) => book.heroFor(k)!.zh));
    // Every other hero, in roster order: no ranking of ours.
    expect(list.not_ticked.map((r: any) => r.hero)).toEqual(roster.filter((k: string) => k !== 'axe' && k !== 'sniper').map((k: string) => book.heroFor(k)!.zh));
    // No record and no table here: both unknown for every hero, never a zero.
    for (const row of list.not_ticked) expect(row).toMatchObject({ n5_sample: null, your_record: null });
    expect(list.n5_sample).toBeNull();
    expect(out.gaps).toEqual(['no_account_bound', 'n5_sample_of_heroes_not_known_now']);
  });

  it('puts the N5 sample row beside a hero not ticked, and nothing when the table is stale or has no row', () => {
    const rowOf = (ctx: Record<string, any>, hero: string) => tool(ctx, ['axe']).n5_checklist.not_ticked.find((r: any) => r.hero === book.heroFor(hero)!.zh);
    expect(rowOf({ n5Heroes: table }, 'oracle').n5_sample).toEqual({ runs: 1316, wins: 883, win_rate_pct: 67, place: 1 });
    expect(rowOf({ n5Heroes: table }, 'lina').n5_sample).toEqual({ runs: 4183, wins: 1999, win_rate_pct: 48, place: 3 });
    expect(rowOf({ n5Heroes: table }, 'sniper').n5_sample).toBeNull(); // no row for this hero: unknown
    const block = tool({ n5Heroes: table }, ['axe']);
    expect(block.n5_checklist.n5_sample).toEqual({ source: 'Midway Stats', difficulty: 'N5 only', window: '2026-12-14 – 2026-12-19', heroes_with_a_row: 3 });
    expect(block.n5_checklist.note).toContain('a reference, not this player\'s result');
    expect(block.gaps).not.toContain('n5_sample_of_heroes_not_known_now');
    for (const n5Heroes of [{ ...table, stale: true }, null, { stale: false, data: null }]) {
      const stale = tool({ n5Heroes }, ['axe']);
      expect(stale.n5_checklist.not_ticked.every((r: any) => r.n5_sample === null)).toBe(true);
      expect(stale.n5_checklist.n5_sample).toBeNull();
      expect(stale.gaps).toContain('n5_sample_of_heroes_not_known_now');
    }
  });

  it('puts the reader\'s own tally beside it when their record was read', () => {
    const list = tool({ history, n5Heroes: table }, ['axe']).n5_checklist;
    const rowOf = (hero: string) => list.not_ticked.find((r: any) => r.hero === book.heroFor(hero)!.zh);
    expect(rowOf('lina').your_record).toEqual({ runs: 4, wins: 0, losses: 4, result_unknown: 0 });
    expect(rowOf('sniper').your_record).toEqual({ runs: 2, wins: 0, losses: 1, result_unknown: 1 });
    // Not on a record that lists other runs: no run with this hero.
    expect(rowOf('oracle').your_record).toEqual({ runs: 0, wins: 0, losses: 0, result_unknown: 0 });
    // A record with no run at all may be a private profile: nothing is known of any hero.
    const empty = tool({ history: { data: listOf([]), hero: 'lina', traces: new Map(), read: new Set() } }, ['axe']).n5_checklist;
    expect(empty.not_ticked.every((r: any) => r.your_record === null)).toBe(true);
    // A record that could not be read: the checklist is still told, the tallies are unknown.
    const unread = tool({ history: { error: 'runs_busy' } }, ['axe']);
    expect(unread).toMatchObject({ account_bound: true, available: false });
    expect(unread.n5_checklist.ticked).toBe(1);
    expect(unread.n5_checklist.not_ticked.every((r: any) => r.your_record === null)).toBe(true);
  });

  it('tells nothing ticked from no checklist, and everything ticked', () => {
    expect(tool({}, null).n5_checklist).toBeNull();
    expect(tool({}, null).gaps).toContain('n5_checklist_not_sent');
    const none = tool({}, []).n5_checklist;
    expect(none).toMatchObject({ ticked: 0, ticked_heroes: [] });
    expect(none.not_ticked).toHaveLength(roster.length);
    const all = tool({}, roster).n5_checklist;
    expect(all).toMatchObject({ ticked: roster.length, not_ticked: [] });
  });

  it('shows a card in the reader\'s language, and names no account', () => {
    const card = (lang: string, cleared: string[]) => myRunsAnswer(history as any, 'lina', lang, { cleared, n5Heroes: table }).evidence.at(-1)!;
    const zh = card('zh', ['axe']);
    expect(zh).toMatchObject({ kind: 'reported', label: `全英雄挑战 · 1/${roster.length}` });
    expect(zh.detail.startsWith('未标记 · ')).toBe(true);
    expect(zh.detail).toContain('莉娜');
    expect(zh.detail).not.toContain('斧王');
    expect(card('en', ['axe']).label).toBe(`All-hero challenge · 1/${roster.length}`);
    expect(card('ru', ['axe']).detail.startsWith('Не отмечены · ')).toBe(true);
    expect(card('es', roster).detail).toBe(`${roster.length}/${roster.length}`);
    expect(JSON.stringify(myRunsAnswer(history as any, 'lina', 'zh', { cleared: ['axe'], n5Heroes: table }))).not.toContain(ACCOUNT);
    // No checklist: no card.
    expect(myRunsAnswer(null, 'lina', 'zh').evidence).toEqual([]);
  });

  it('reaches the coach with the question, beside the N5 table it already holds', async () => {
    const advisor = createMidwayAdvisor({ readMatch: async () => ({ error: 'not_found' }), updates: { n5Heroes: async () => table } as any });
    let step = 0;
    let handed: any = null;
    const out: any = await advisor({
      body: parseMidwayBody({ ...ask, history: [], cleared: ['axe', 'sniper'] }),
      complete: async ({ messages }: any) => {
        step += 1;
        if (step === 1) return { text: '', toolCalls: [{ id: 'c1', name: 'pve_my_runs', args: {} }], usage: { input: 100, output: 20 } };
        handed = JSON.parse(String(messages.find((m: any) => m.role === 'tool').content));
        return { text: `你标记了 2 个英雄，还有 ${roster.length - 2} 个没标记。神谕者在 N5 样本里是 1316 局 883 胜。`, toolCalls: [], usage: { input: 200, output: 40 } };
      },
    });
    expect(out.status).toBe('ok');
    expect(out.unverified ?? []).toEqual([]);
    expect(handed.n5_checklist.ticked).toBe(2);
    expect(handed.n5_checklist.not_ticked.find((r: any) => r.hero === book.heroFor('oracle')!.zh).n5_sample.wins).toBe(883);
    expect(midwaySystem('en')).toContain('N5 checklist they ticked on the page');
  });
});

describe('a question about the player\'s own record, end to end', () => {
  it('reads the record once with the bound account, hands the model the tallies and never the account', async () => {
    const readRuns = vi.fn(async (_account: string, _opts?: any) => ({ data }));
    const readTrace = vi.fn(async (id: string, _opts?: any) => (id === '9150000004' ? traceOf(9150000004) : null));
    const advisor = createMidwayAdvisor({ readMatch: async () => ({ error: 'not_found' }), readRunTrace: readTrace, readRuns });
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
    const advisor = createMidwayAdvisor({ readMatch: async () => ({ error: 'not_found' }), readRunTrace: readTrace, readRuns });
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

  it('through the store, the service and the coach: a bucket that fails for a run leaves that run unknown, not "not parsed"', async () => {
    // The chain production runs: bucket → trace store → agent service → event service → coach.
    const gz = (trace: any) => gzipSync(Buffer.from(JSON.stringify(trace)));
    const objects: Record<string, () => Buffer> = {
      '9150000004.trace.json.gz': () => gz(traceOf(9150000004)),
      '9150000003.trace.json.gz': () => { throw Object.assign(new Error('backend unavailable'), { code: 503 }); },
      '9150000002.trace.json.gz': () => Buffer.from('not a trace'), // stored, and unreadable
    };
    const downloads: string[] = [];
    const bucket = { file: (key: string) => ({ download: async () => {
      downloads.push(key);
      if (!objects[key]) throw Object.assign(new Error('No such object'), { code: 404 });
      return [objects[key]()];
    } }) };
    const traces = createTraceStore(createBucketStore(bucket as any));
    // The lenient read answers null for all three kinds: that is why the history does not use it.
    expect(await traces.get('9150000003')).toBeNull();
    expect(await traces.get('9150000001')).toBeNull();
    await expect(traces.readStrict('9150000003')).rejects.toMatchObject({ code: 503 });
    await expect(traces.readStrict('9150000002')).rejects.toThrow('trace_unreadable');
    expect(await traces.readStrict('9150000001')).toBeNull();
    expect((await traces.readStrict('9150000004')).match_id).toBe(9150000004);

    const agent: any = createAgentService({
      traces, docs: { get: async () => null, put: async () => {} }, getMatchDetail: async () => null, dispatch: async () => {},
    } as any);
    await expect(agent.readStoredMidwayTrace('9150000003')).rejects.toMatchObject({ code: 503 });
    expect(await agent.readStoredMidwayTrace('9150000001')).toBeNull();
    // A store with no strict read cannot tell the two apart: it is refused, not read leniently.
    const lenient: any = createAgentService({
      traces: { get: async () => null }, docs: { get: async () => null, put: async () => {} }, getMatchDetail: async () => null, dispatch: async () => {},
    } as any);
    await expect(lenient.readStoredMidwayTrace('9150000001')).rejects.toThrow('trace_store_unavailable');

    const fetchPlayerMatches = vi.fn(async (_account: string, _query?: any, _opts?: any) => rows);
    const ask = async (service: any) => {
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
      expect(handed).not.toContain(ACCOUNT);
      return JSON.parse(handed);
    };
    const wired: any = createMidwayService({
      getMatchDetail: vi.fn(), live: false, fetchPlayerMatches,
      readTrace: agent.readMidwayTrace, readStoredTrace: agent.readStoredMidwayTrace,
    } as any);
    const answer = await ask(wired);
    expect(fetchPlayerMatches.mock.calls[0][0]).toBe(ACCOUNT);
    // Newest first: parsed · the bucket failed (unknown) · stored and unreadable (unknown) · nothing stored.
    expect(answer.hero_runs.latest_first.map((r: any) => (r.replay ? r.replay.parsed : null))).toEqual([true, null, null, false]);
    expect(answer.gaps).toContain('some_replays_not_read_now');

    // A host wired with the lenient reader only reads no replay for the history: every one stays unknown.
    const before = downloads.length;
    const loose = await ask(createMidwayService({ getMatchDetail: vi.fn(), live: false, fetchPlayerMatches, readTrace: agent.readMidwayTrace } as any));
    expect(loose.hero_runs.latest_first.map((r: any) => r.replay)).toEqual([null, null, null, null]);
    expect(downloads.length).toBe(before);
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
