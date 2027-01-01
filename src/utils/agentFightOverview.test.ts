import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { reviewToolkit, verifyReview } from '../../lib/agent/deepReview.js';
import { fightReport } from '../../lib/agent/fightReport.js';
import { fightOverview, fightRow } from '../../lib/agent/fightOverview.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { AGENT_DEFAULTS, toolStats } from '../../lib/agent/loop.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const H = 'beastmaster';
const card = (ref: string) => resolveRef(trace, ref, { hero: H, lang: 'en', match })!.record as any;

// #537: fight_report ran to 31 000+ chars on a 42-minute game (and exceeds 40k on longer games) — progressive, not cut.
describe('PR-25 (#537): fight_report progressive overview & replay_query mode: "ref"', () => {
  const kit = reviewToolkit({ trace, hero: H, lang: 'en', match })!;

  it('without fight: summary whole, every fight as a brief row, strictly smaller than full and under budget', async () => {
    const full: any = fightReport(trace, { hero: H }, { match });
    const got: any = await kit.runTool('fight_report', { hero: H });

    const fullLen = JSON.stringify(full).length;
    const briefLen = JSON.stringify(got).length;
    expect(fullLen).toBeGreaterThan(30_000);
    expect(briefLen).toBeLessThan(20_000);
    expect(briefLen).toBeLessThan(AGENT_DEFAULTS.maxToolChars);

    // Level 0 summary counts are preserved whole.
    expect(got.ref).toBe(`fights:${H}`);
    expect(got.ref_scope).toBe('summary');
    expect(got.fights_total).toBe(full.fights_total);
    expect(got.fights_my_team_lost_fewer).toBe(full.fights_my_team_lost_fewer);
    expect(got.fights_enemy_lost_fewer).toBe(full.fights_enemy_lost_fewer);
    expect(got.fights_i_was_not_in).toEqual(full.fights_i_was_not_in);
    expect(got.lost_fights_with_an_ally_alive_tp_ready_not_in_it).toEqual(full.lost_fights_with_an_ally_alive_tp_ready_not_in_it);
    expect(got.open_one_in_full).toMatch(/fight_report/);
    expect(got.open_one_in_full).toMatch(/replay_query/);
    expect(got.child_ref_hint).toContain('fights:beastmaster:<n>');
    expect(got.child_ref_hint).not.toMatch(/\d/);
    expect(got.rule).toContain('clock–ended_at: first–last death');
    expect(got.gaps.map((g: any) => g.topic)).toEqual(['vision', 'creeps', 'buyback']);
    // Never inject stray digits into collectFacts via open_one_in_full.
    expect(got.open_one_in_full).not.toMatch(/\d/);

    // Every fight is present as a row and every row value matches its full record.
    expect(got.fights).toHaveLength(full.fights.length);
    for (let i = 0; i < got.fights.length; i += 1) {
      const r = got.fights[i];
      const f = card(r.ref);
      expect(r.ref).toBe(f.ref);
      expect(r.fight).toBe(f.fight);
      expect(r.clock).toBe(f.clock);
      expect(r.engaged_at).toBe(f.engaged_at);
      expect(r.ended_at).toBe(f.ended_at);
      expect(r.ended_at).toMatch(/^\d+:\d\d$/);
      expect(r.lost_fewer_heroes).toBe(f.lost_fewer_heroes);
      expect(r.more_heroes_took_part).toBe(f.more_heroes_took_part);
      expect(r.me).toBe(f.me);
      expect(r.me_in_fight).toEqual(f.me_in_fight);
      expect(r.observed_wave_fronts).toEqual(f.observed_wave_fronts);
      expect(r.my_team_gold_lead).toBe(f.my_team_gold_lead);

      expect(r.my_team.deaths).toBe(f.my_team.deaths);
      expect(r.my_team.took_part_count).toBe(f.my_team.took_part_count);
      expect(r.my_team.took_part).toEqual(f.my_team.took_part);
      expect(r.my_team.ultimates_ready_count).toBe(f.my_team.ultimates_ready.length);
      expect(r.my_team.black_king_bars_ready).toEqual(f.my_team.black_king_bars_ready);
      if (f.opener) {
        expect(r.opener).toEqual({
          side: f.opener.side,
          ...(f.opener.hero !== undefined ? { hero: f.opener.hero } : {}),
          ...(f.opener.target !== undefined ? { target: f.opener.target } : {}),
          at: f.opener.at,
        });
      } else {
        expect(r.opener).toBeNull();
      }
      if (f.my_team.initiation_gap) {
        expect(r.my_team.initiation_gap).toEqual({
          initiator: f.my_team.initiation_gap.initiator,
          at: f.my_team.initiation_gap.at,
          opened_fight: f.my_team.initiation_gap.opened_fight,
          contact_role: f.my_team.initiation_gap.contact_role,
          initiator_hp_pct: f.my_team.initiation_gap.initiator_hp_pct,
          nearest_ally_dist: f.my_team.initiation_gap.nearest_ally_dist,
          allies_within_1200: f.my_team.initiation_gap.allies_within_1200,
        });
        expect(r.my_team.initiation_gap).not.toHaveProperty('allies_at_initiation');
        expect(r.my_team.initiation_gap).not.toHaveProperty('furthest_ally_dist');
        expect(r.my_team.initiation_gap).not.toHaveProperty('other_allies_in_fight');
        expect(r.my_team.initiation_gap).not.toHaveProperty('initiator_hit_by_enemy_before');
        expect(Array.isArray(f.my_team.initiation_gap.allies_at_initiation)).toBe(true);
      } else {
        expect(r.my_team.initiation_gap).toBeNull();
      }
      expect(r.my_team.stun_overlap_seconds).toBe(f.my_team.stun_overlap_seconds);
      expect(r.my_team.observers_within_1600_of_the_fight).toBe(f.my_team.observers_within_1600_of_the_fight);
      expect(r.my_team.not_in_it.map((x: any) => x.hero)).toEqual(f.my_team.not_in_it.map((x: any) => x.hero));
      expect(r.my_team).not.toHaveProperty('ultimates_ready');
      expect(r.my_team).not.toHaveProperty('levels_of_those_in_it');

      expect(r.enemy.deaths).toBe(f.enemy.deaths);
      expect(r.enemy.took_part_count).toBe(f.enemy.took_part_count);
      expect(r.enemy.took_part).toEqual(f.enemy.took_part);
      expect(r.enemy.ultimates_ready_count).toBe(f.enemy.ultimates_ready.length);
      expect(r.enemy.black_king_bars_ready).toEqual(f.enemy.black_king_bars_ready);
      expect(r.enemy.observers_within_1600_of_the_fight).toBe(f.enemy.observers_within_1600_of_the_fight);
      expect(r.enemy.not_in_it).toEqual(f.enemy.not_in_it.map((x: any) => x.hero));
      expect(r.enemy).not.toHaveProperty('ultimates_ready');
      expect(r.enemy).not.toHaveProperty('initiation_gap');
      expect(r.enemy).not.toHaveProperty('stun_overlap_seconds');
    }
  });

  it('with fight: opens that single fight in full (matching resolveRef + gaps without leaking gaps into child ref) and rejects invalid indices', async () => {
    const got: any = await kit.runTool('fight_report', { hero: H, fight: 11 });
    const full = card(`fights:${H}:11`);
    expect(got.ref).toBe(`fights:${H}`);
    expect(got.ref_scope).toBe('summary');
    expect(got.fights_total).toBe(16);
    expect(Array.isArray(got.gaps)).toBe(true);
    expect(got.fight).toEqual(full);
    expect(got.fight.my_team.took_part).toEqual(['sven', 'beastmaster', 'undying', 'skywrath_mage', 'dark_willow']);
    expect(got.fight.enemy.initiation_gap).toEqual(full.enemy.initiation_gap);

    for (const bad of [0, -1, 1.5, 99, true, false, '', '11abc', []]) {
      const err: any = await kit.runTool('fight_report', { hero: H, fight: bad });
      expect(err.error, String(bad)).toBe('unknown_fight');
      expect(err.fights_total).toBe(16);
    }
  });

  it('replay_query mode: "ref" opens bounded child records in full, counts in toolStats.ref_opens, and refuses summary/non-model refs', async () => {
    const refs = [
      `fights:${H}:11`,
      `death:${H}:1`,
      `phase:${H}:2`,
      `sieges:${H}:1`,
      `decision:${H}:1`,
      `item:${H}:ultimate_scepter`,
      'fight:11',
    ];
    const transcript: any[] = [];
    for (const ref of refs) {
      const got: any = await kit.runTool('replay_query', { mode: 'ref', ref });
      const expected = card(ref);
      for (const [k, v] of Object.entries(expected)) expect(got[k], `${ref}.${k}`).toEqual(v);
      transcript.push({ name: 'replay_query', args: { mode: 'ref', ref }, result: got });
    }
    expect(toolStats(transcript).ref_opens).toBe(refs.length);

    // Summary refs, UI-only benchmark refs, out-of-range indices, and malformed refs are rejected.
    for (const bad of [`fights:${H}`, `deaths:${H}`, 'overview', `benchmark:${H}`, `fights:${H}:99`, '', 'not-a-ref']) {
      const err: any = await kit.runTool('replay_query', { mode: 'ref', ref: bad });
      expect(err.error, bad).toBe('unknown_ref');
    }

    // mode: "log" and mode: "track" still fail cleanly when from/to are omitted.
    expect((await kit.runTool('replay_query', { mode: 'log' }) as any).error).toBe('bad_window');
    expect((await kit.runTool('replay_query', { mode: 'track', hero: H }) as any).error).toBe('bad_window');
  });

  it('verifyReview backs claims against both brief overview rows and full ref/fight drill-downs without leaking gaps', async () => {
    const overview: any = await kit.runTool('fight_report', { hero: H });
    const full11Ref: any = await kit.runTool('replay_query', { mode: 'ref', ref: `fights:${H}:11` });
    const full11ByFight: any = await kit.runTool('fight_report', { hero: H, fight: 11 });

    const checkOverview = verifyReview({
      verdict: '30:26 fight with 5 ultimates ready.',
      findings: [{
        title: 'Initiation spread',
        claim: 'At 30:26 your team had 5 ultimates ready and 2.6 seconds of stun overlap.',
        fix: 'Group before engaging.',
        evidence: [{ refs: [`fights:${H}:11`], fact: '30:26 fight: 5 ultimates ready, 2.6 s stun overlap, 1140 hero damage dealt.' }],
      }],
    }, [overview]);
    expect(checkOverview.problems.filter((p: any) => !p.soft)).toEqual([]);

    for (const fullSource of [full11Ref, full11ByFight]) {
      const checkFull = verifyReview({
        verdict: 'At 30:26 the enemy initiated from 8154 units away.',
        findings: [{
          title: 'Full fight detail',
          claim: 'At 30:26 your team total level was 84 versus enemy 71.',
          fix: 'Fight together.',
          evidence: [{ refs: [`fights:${H}:11`], fact: '30:26 fight: team levels 84 vs 71; enemy furthest ally 8154 units away.' }],
        }],
      }, [fullSource]);
      expect(checkFull.problems.filter((p: any) => !p.soft)).toEqual([]);
    }
  });

  it('unknown stays unknown (absent or null) and errors pass through unchanged', () => {
    expect(fightOverview({ error: 'unknown_hero' })).toEqual({ error: 'unknown_hero' });
    expect(fightOverview({ ref: 'fights:a', fights: null })).toEqual({ ref: 'fights:a', fights: null });
    expect(fightRow({
      ref: 'fights:a:1',
      clock: '5:00',
      observed_wave_fronts: null,
      my_team: {
        deaths: 1,
        ultimates_ready: null,
        observers_within_1600_of_the_fight: null,
        not_in_it: [
          { hero: 'axe', known: false },
          { hero: 'sven', doing: 'none_of_these', place: 'dire_bot_lane', distance: 5000, tp_ready: null },
          { hero: 'lion', doing: 'dead', respawn_in: 18 },
        ],
      },
      enemy: {
        deaths: 0,
        ultimates_ready: null,
        not_in_it: null,
      },
    })).toEqual({
      ref: 'fights:a:1',
      clock: '5:00',
      observed_wave_fronts: null,
      my_team: {
        deaths: 1,
        ultimates_ready_count: null,
        observers_within_1600_of_the_fight: null,
        not_in_it: [
          { hero: 'axe', known: false },
          { hero: 'sven', distance: 5000, tp_ready: null },
          { hero: 'lion', doing: 'dead', respawn_in: 18 },
        ],
      },
      enemy: {
        deaths: 0,
        ultimates_ready_count: null,
        not_in_it: null,
      },
    });
  });
});
