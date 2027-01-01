import { describe, expect, it } from 'vitest';
import {
  MIDWAY_TRACE_BUILD_VERSION,
  createMidwayTraceBuilder,
  midwayDeathAudit,
  midwayTeamAudit,
} from '../../packages/review-engine/src/trace/index.js';
import { traceIsOutdated } from '../../lib/agent/traceBuild.js';
import { projectMidwayTrace, runMidwayTool, stripToolEvidence } from '../../lib/agent/midway/tools.js';

/**
 * A hero death in the combat log is not always a death of the run. Measured on three N4/N5 replays against
 * their scoreboards (2026-12-19, 12 heroes): a review said "13 deaths" for a hero whose scoreboard says 8.
 * The five extra were the squad's own heroes killing one another while each was on a team of its own; in
 * another run three heroes each had one death with no killer at all. The rows below are shaped like those.
 */
const meta = {
  type: 'meta', schema: 'dota2.ai/midway-extract@1', match_id: 9149999101, game_mode: 19, game_winner: 3, difficulty: 5,
  cogliacci_ability_level: 6, cogliacci_ability_count: 9, game_start_source: 'combatlog_game_state_5', game_start_time: 100,
  playback_time: 2300,
  heroes: ['sniper', 'axe', 'shredder', 'techies'].map((hero, slot) => ({ slot, hero, hero_unit: 'npc_dota_hero_' + hero })),
  affix_manager_seen: true, warnings: [],
};
const cogliacci = [
  { type: 'boss_contact', boss: 'cogliacci', boss_unit: 'npc_dota_boss_cogliacci', t: 2050, tick: 64000,
    heroes: [{ slot: 0, hero: 'sniper', hp: 3121, max_hp: 3121, level: 27, items: [] }, { slot: 1, hero: 'axe', hp: 5000, max_hp: 5000, level: 27, items: [] }] },
  { type: 'boss_window', boss: 'cogliacci', boss_unit: 'npc_dota_boss_cogliacci', first_damage_t: 2050, last_damage_t: 2262, deaths_t: [], death_t: null, killed: false },
];
type Row = Record<string, unknown>;
const death = (t: number, hero: string, extra: Row): Row => ({
  t, type: 'DOTA_COMBATLOG_DEATH', target: 'npc_dota_hero_' + hero, target_hero: true, target_illusion: false, ...extra,
});
/** An enemy of the run kills a hero of the squad: both on the standard teams. */
const byEnemy = (t: number, hero: string, attacker: string, inflictor = 'dota_unknown') =>
  death(t, hero, { target_team: 2, attacker, attacker_team: 3, attacker_hero: false, inflictor });
/** The squad's own contest: the hero and its killer are each on a custom team of their own. */
const inContest = (t: number, hero: string, team: number, killer: string, killerTeam: number, inflictor: string) =>
  death(t, hero, { target_team: team, attacker: killer, attacker_team: killerTeam, attacker_hero: killer.startsWith('npc_dota_hero_'), inflictor });
/** Nothing killed it: the attacker is unknown and on no team. */
const removed = (t: number, hero: string) => death(t, hero, { target_team: 2, attacker: 'dota_unknown', attacker_team: 0, attacker_hero: false, inflictor: 'dota_unknown' });

const events: Row[] = [
  byEnemy(128, 'sniper', 'npc_dota_clown_melee_creep'),
  byEnemy(784, 'sniper', 'npc_dota_frog_melee_creep'),
  removed(749, 'axe'),
  // 21:18–21:54, as recorded: Sniper on team 7, Timbersaw on 9, Axe on 6.
  inContest(1278, 'sniper', 7, 'npc_dota_hero_shredder', 9, 'shredder_whirling_death_dc'),
  inContest(1286, 'sniper', 7, 'npc_dota_witch_doctor_death_ward', 9, 'dota_unknown'),
  inContest(1296, 'sniper', 7, 'npc_dota_hero_axe', 6, 'axe_culling_blade_dc'),
  inContest(1300, 'axe', 6, 'npc_dota_hero_sniper', 7, 'sniper_assassinate_dc'),
  { t: 2116.5, type: 'DOTA_COMBATLOG_DAMAGE', attacker: 'npc_dota_boss_cogliacci', attacker_team: 3, target: 'npc_dota_hero_sniper', target_hero: true, target_illusion: false, target_team: 2, inflictor: 'dark_carnival_cogliacci_wheel_of_wonder', value: 1839, damage_type: 4 },
  byEnemy(2117, 'sniper', 'npc_dota_boss_cogliacci', 'dark_carnival_cogliacci_wheel_of_wonder'),
  byEnemy(2262, 'sniper', 'npc_dota_boss_cogliacci', 'dark_carnival_cogliacci_spotlight'),
  byEnemy(2200, 'axe', 'npc_dota_boss_cogliacci', 'dark_carnival_cogliacci_bounce_attack'),
  // An illusion's death was never a death, before or now.
  death(900, 'sniper', { target_illusion: true, target_team: 2, attacker: 'npc_dota_frog_melee_creep', attacker_team: 3 }),
];
// The builder's own types say `deaths` may be null (no combat events); here there always are some.
const build = (rows: Row[] = events): any => {
  const b = createMidwayTraceBuilder();
  for (const row of [meta, ...cogliacci]) b.addMidwayRow(row);
  for (const row of rows) b.addEvent(row);
  return b.finish();
};

describe('deaths the scoreboard does not count (PVE trace)', () => {
  it('counts as deaths of the run only the deaths the scoreboard counts', () => {
    const trace = build();
    expect(trace.build).toBe(MIDWAY_TRACE_BUILD_VERSION);
    expect(trace.deaths.filter((d: Row) => d.hero === 'sniper').map((d: Row) => d.t)).toEqual([128, 784, 2117, 2262]);
    expect(trace.deaths.filter((d: Row) => d.hero === 'axe').map((d: Row) => d.t)).toEqual([2200]);
    // No death of the run was dealt by a hero of the squad.
    expect(trace.deaths.some((d: Row) => String(d.killer).startsWith('npc_dota_hero_'))).toBe(false);
    expect(trace.deaths_off_scoreboard).toEqual([
      { t: 749, hero: 'axe', why: 'no_killer' },
      { t: 1278, hero: 'sniper', why: 'squad_contest' },
      { t: 1286, hero: 'sniper', why: 'squad_contest' }, // killed by a summon of the other hero's team: still the contest
      { t: 1296, hero: 'sniper', why: 'squad_contest' },
      { t: 1300, hero: 'axe', why: 'squad_contest' },
    ]);
    expect(trace.deaths_without_team).toBe(0);
    // The boss fight's own count reads the same list: two of Sniper's deaths fall in it, none of the contest's.
    const fight = trace.boss_fights.find((f: Row) => f.boss === 'cogliacci');
    expect(fight.heroes.find((h: Row) => h.hero === 'sniper').deaths_in_fight).toBe(2);
  });

  it('gives the audit the count apart, and nothing of an uncounted death to audit', () => {
    const trace = build();
    const sniper = midwayDeathAudit(trace, { hero: 'sniper' })!;
    expect(sniper.total_deaths).toBe(4);
    expect(sniper.not_counted_as_deaths).toEqual({ in_squad_contest: 3, removed_with_no_killer: 0 });
    expect(sniper.deaths.map((d: Row) => d.killer)).toEqual([
      'npc_dota_clown_melee_creep', 'npc_dota_frog_melee_creep', 'npc_dota_boss_cogliacci', 'npc_dota_boss_cogliacci',
    ]);
    expect(sniper.gaps.some((g: string) => g.includes('squad_contest'))).toBe(false);
    const axe = midwayDeathAudit(trace, { hero: 'axe' })!;
    expect(axe.total_deaths).toBe(1);
    expect(axe.not_counted_as_deaths).toEqual({ in_squad_contest: 1, removed_with_no_killer: 1 });
    // Asked about one boss, the count apart is still the whole run's.
    const atBoss = midwayDeathAudit(trace, { hero: 'sniper', boss: 'cogliacci' })!;
    expect(atBoss.total_deaths).toBe(2);
    expect(atBoss.not_counted_as_deaths).toEqual({ in_squad_contest: 3, removed_with_no_killer: 0 });
    // A hero with none has zeros, which the trace knows; a hero that never died has no deaths at all.
    expect(midwayDeathAudit(trace, { hero: 'techies' })).toMatchObject({ total_deaths: 0, not_counted_as_deaths: { in_squad_contest: 0, removed_with_no_killer: 0 } });
    // The squad audit reads the same counts.
    const team = midwayTeamAudit(trace)!;
    expect(Object.fromEntries(team.heroes.map((h: Row) => [h.hero, h.total_deaths]))).toEqual({ sniper: 4, axe: 1, shredder: 0, techies: 0 });
  });

  it('does not guess when a row does not say the team, and says so', () => {
    // The same contest rows without the team fields: they cannot be told apart, so they are counted as before.
    const blank = events.map(({ target_team: _t, attacker_team: _a, ...row }) => row);
    const trace = build(blank);
    expect(trace.deaths_off_scoreboard).toEqual([]);
    expect(trace.deaths_without_team).toBe(10); // every hero death row but the illusion's: 5 by enemies, 4 of the contest, 1 with no killer
    const sniper = midwayDeathAudit(trace, { hero: 'sniper' })!;
    expect(sniper.total_deaths).toBe(7);
    expect(sniper.not_counted_as_deaths).toEqual({ in_squad_contest: 0, removed_with_no_killer: 0 });
    expect(sniper.gaps).toContain('some_death_rows_lack_team_squad_contest_deaths_may_be_counted');
    // An unknown attacker alone is not "no killer": it needs the row to say the attacker is on no team.
    const half = build([death(749, 'axe', { target_team: 2, attacker: 'dota_unknown', inflictor: 'dota_unknown' })]);
    expect(half.deaths.map((d: Row) => d.t)).toEqual([749]);
    expect(half.deaths_off_scoreboard).toEqual([]);
    // Team 3 or a team number that is not a custom team is not the contest.
    const odd = build([death(10, 'axe', { target_team: 3, attacker: 'npc_dota_frog_melee_creep', attacker_team: 2 }), death(20, 'axe', { target_team: 14, attacker: 'npc_dota_frog_melee_creep', attacker_team: 3 })]);
    expect(odd.deaths.map((d: Row) => d.t)).toEqual([10, 20]);
  });

  it('treats a trace from before this as out of date, and its total as possibly too high', () => {
    const trace = build();
    expect(traceIsOutdated(trace)).toBe(false);
    expect(traceIsOutdated({ ...trace, build: 1 })).toBe(true);
    const { deaths_off_scoreboard: _off, deaths_without_team: _n, ...old } = { ...trace, build: 1 };
    const audit = midwayDeathAudit(old, { hero: 'sniper' })!;
    expect(audit.not_counted_as_deaths).toBeNull(); // unknown, not zero
    expect(audit.gaps).toContain('trace_predates_scoreboard_death_filter_total_may_include_squad_contest_deaths');
    // Without combat events nothing is known, as before.
    expect(midwayDeathAudit({ ...trace, has_combat_events: false, deaths: null }, { hero: 'sniper' })).toMatchObject({ total_deaths: null, not_counted_as_deaths: null });
  });

  it('reaches the coach’s tools and the page’s projection', () => {
    const trace = build();
    const body = { hero: 'sniper', lang: 'zh', mode: 'review', roll: [], run: { id: '9149999101' } };
    const audit = stripToolEvidence(runMidwayTool('pve_replay_death_audit', {}, { body, trace } as any));
    expect(audit).toMatchObject({ total_deaths: 4, not_counted_as_deaths: { in_squad_contest: 3, removed_with_no_killer: 0 } });
    expect(audit.deaths.map((d: Row) => d.clock)).toEqual(['2:08', '13:04', '35:17', '37:42']);
    expect(JSON.stringify(audit.deaths)).not.toMatch(/21:1|21:2|21:3/);
    const team = stripToolEvidence(runMidwayTool('pve_replay_team_audit', {}, { body, trace } as any));
    expect(team.heroes.find((h: Row) => h.hero_key === 'sniper').total_deaths).toBe(4);
    expect(projectMidwayTrace(trace, 'sniper', 'zh')!.deaths).toMatchObject({ total_deaths: 4, not_counted_as_deaths: { in_squad_contest: 3, removed_with_no_killer: 0 } });
  });
});
