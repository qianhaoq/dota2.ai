import { describe, expect, it } from 'vitest';
import { readFileSync, mkdtempSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { fightReport, gameState, ultimateEdges, FIGHT_TOOLS } from '../../lib/agent/fightReport.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { KNOWLEDGE_TOOLS } from '../../lib/agent/knowledgeTools.js';
import { reviewToolkit, deepReviewSystem, verifyReview, DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/deepReview.js';
import { chatSystem } from '../../lib/agent/chat.js';
import { linkHeroNames, fightParticipation, heroStateAt, matchFights, matchOverview } from '../../packages/review-engine/src/trace/index.js';

const FIXTURE = new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url);
/** A real ranked game (9100904020): Beastmaster on Dire, lost in 42:31. */
const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString()));

describe('the two sides of a play', () => {
  it('gives the coach separate contacts, including PA turning to the back line after Call', () => {
    const contacts = (hero:string) => (fightReport(trace, {hero}) as any).fights[10].first_logged_contacts_by_hero;
    expect(contacts('beastmaster')).toEqual(expect.arrayContaining([
      expect.objectContaining({side:'my_team',hero:'beastmaster',target:'necrolyte',at:'30:25'}),
      expect.objectContaining({side:'enemy',hero:'axe',target:'sven',at:'30:28'}),
      expect.objectContaining({side:'enemy',hero:'phantom_assassin',target:'skywrath_mage',at:'30:33'}),
    ]));
    expect(contacts('phantom_assassin')).toContainEqual(expect.objectContaining({
      side:'enemy',hero:'beastmaster',target:'necrolyte',at:'30:25',
    }));
  });
  it('does not manufacture a row of misses when a source is absent', () => {
    for (const key of ['damage', 'modifiers']) {
      const missing = {...trace, [key]:undefined};
      const report = fightReport(missing, {hero:'beastmaster'}) as any;
      expect(report.fights[10].first_logged_contacts_by_hero).toBeNull();
    }
  });
});

/**
 * A small hand-made trace: heroes stand where `pos` says (else at their fountain side), `damage` rows are
 * [second, attacker key, target key], `deaths` [second, victim key]. Ten seconds a row of states is plenty.
 */
function synth({ n = 200, heroes, damage = [], deaths = [], pos = {}, dead = {}, abilities = {}, items = {}, mana = 500 }: any) {
  const H = heroes.map(([key, team]: [string, number], i: number) => ({ key, npc: `npc_dota_hero_${key}`, team, player_index: i }));
  const names = H.map((h: any) => h.npc);
  const id = (k: string) => names.indexOf(`npc_dota_hero_${k}`);
  return {
    schema: 'dota2.ai/match-trace@1', match_id: 1, t0: 0, n, heroes: H, names,
    states: H.map((h: any) => {
      const p = pos[h.key] ?? (h.team === 2 ? [-3000, -3000] : [3000, 3000]);
      const deadFrom = dead[h.key];
      return {
        x: Array(n).fill(p[0]), y: Array(n).fill(p[1]), hp: Array(n).fill(500), max_hp: Array(n).fill(1000), mana: Array(n).fill(mana), level: Array(n).fill(12),
        alive: Array.from({ length: n }, (_, i) => (deadFrom && i >= deadFrom[0] && i < deadFrom[1] ? 0 : 1)), mana_peak: Array(n).fill(mana),
      };
    }),
    abilities: H.map((h: any) => abilities[h.key] ?? {}),
    items: H.map((h: any) => items[h.key] ?? {}),
    controls: H.map(() => ({})),
    casts: [], item_uses: [], purchases: [], buildings: [], modifiers: [],
    damage: damage.map(([s, a, t]: any) => [s, id(a), id(t), -1, 100]),
    deaths: deaths.map(([s, v]: any) => [s, id(v), -1, 0]),
    net_worth: [],
    gaps: [],
  };
}

describe('personal contact and the fight boundary', () => {
  const fight = (damage: any[], withControl: boolean) => {
    const heroes = [['bane', 2], ['sven', 2], ['axe', 3], ['antimage', 3], ['lion', 3]];
    const t = synth({
      heroes, damage, pos: Object.fromEntries(heroes.map(([hero]) => [hero, [80, 80]])),
      deaths: [[100, 'axe'], [102, 'sven'], [105.2, 'lion']],
    });
    if (withControl) {
      const modifier = t.names.push('modifier_bane_fiends_grip') - 1;
      (t.modifiers as any[]).push([90, 2, modifier, 0, 1, 2, 't', 1]);
    }
    return (fightReport(t, { hero: 'bane' }) as any).fights[0];
  };

  it('keeps initiating control before damage, even outside the short spacing window', () => {
    const row = fight([[95, 'sven', 'axe'], [97, 'bane', 'axe']], true);
    expect(row.opener).toMatchObject({ at: '1:30', kind: 'control', hero: 'bane', target: 'axe' });
    expect(row.my_first_logged_hit_or_control).toEqual(row.opener);
  });

  it('keeps the wide opener, a tied bucket and the last partial second on unsorted damage rows', () => {
    const hits=[[105,'bane','axe'],[85,'sven','axe'],[75,'bane','axe'],[74,'antimage','sven'],[106,'bane','lion']];
    const row = fight(hits,false);
    expect(row.engaged_at).toBe('1:25');
    expect(row.opener).toMatchObject({at:'1:15',hero:'bane',target:'axe'});
    expect(row.me_in_fight.hero_damage_dealt).toBe(100);
    const tied = fight([...hits,[75,'antimage','sven']],false);
    expect(tied.opener).toMatchObject({at:'1:15',side:null,hero:null});
  });

  it('does not attribute damage in the next second to a finished fight', () => {
    const row = fight([[95, 'sven', 'axe'], [101, 'antimage', 'sven'], [106, 'bane', 'antimage']], false);
    expect(row).toMatchObject({ me: 'not_in_it', me_in_fight: null, my_first_logged_hit_or_control: null });
    expect(row.my_team.took_part).not.toContain('bane');
  });
});

describe('fight_report on a real game', () => {
  const r: any = fightReport(trace, { hero: 'beastmaster' });

  it('reads the same fights as match_overview, in the same order, and accounts for all ten heroes in each', () => {
    const overview: any = matchOverview(trace, {});
    expect(r.fights.map((f: any) => f.fight)).toEqual(overview.fights.map((f: any) => f.ref));
    expect(r.fights_total).toBe(16);
    for (const f of r.fights) {
      for (const side of [f.my_team, f.enemy]) {
        expect(side.took_part_count).toBe(side.took_part.length);
        expect(side.took_part.length + side.not_in_it.length).toBe(5);
      }
      expect(f.my_team.deaths + f.enemy.deaths).toBeGreaterThanOrEqual(3);
    }
  });

  it('fight 9 (25:25): three of ours against four, the carry across the map, Skywrath near with a TP ready, their PA with BKB ready', () => {
    const f = r.fights.find((x: any) => x.fight === 'fight:9');
    expect(f).toMatchObject({ ref: 'fights:beastmaster:9', clock: '25:25', engaged_at: '25:10', lost_fewer_heroes: 'enemy', more_heroes_took_part: 'enemy', me: 'took_part' });
    expect(f.my_team.took_part).toEqual(['beastmaster', 'undying', 'dark_willow']);
    expect(f.enemy.took_part_count).toBe(4);
    expect(f.my_team.not_in_it).toEqual([
      { hero: 'sven', doing: 'none_of_these', place: 'dire_bot_lane', distance: 14151, tp_ready: null },
      { hero: 'skywrath_mage', doing: 'none_of_these', place: 'radiant_top_lane', distance: 1631, tp_ready: true },
    ]);
    expect(f.enemy.not_in_it).toEqual([{ hero: 'mirana', doing: 'dead', respawn_in: 32 }]);
    expect(f.enemy.black_king_bars_ready).toEqual(['phantom_assassin']);
    expect(f.my_team.ultimates_ready.map((u: any) => u.hero)).toEqual(['beastmaster', 'dark_willow']);
    expect(f.my_team.ultimates_not_ready).toEqual([{ hero: 'undying', ability: 'undying_flesh_golem', why: 'cooldown', seconds_left: 124 }]);
    expect(r.lost_fights_with_an_ally_alive_tp_ready_not_in_it).toContainEqual({ fight: 'fight:9', clock: '25:25', hero: 'skywrath_mage', place: 'radiant_top_lane', distance: 1631 });
  });

  it('fight 1 (2:35) is the two-on-two at the deaths, not the exchanges elsewhere on the map at the same time (review of #296)', () => {
    const f = r.fights[0];
    expect(f).toMatchObject({ fight: 'fight:1', clock: '2:35', engaged_at: '2:23' });
    expect(f.my_team.took_part).toEqual(['beastmaster', 'undying']);
    expect(f.enemy.took_part).toEqual(['phantom_assassin', 'venomancer']);
    // Skywrath was trading damage with Necrophos elsewhere: not in this fight, and said to be busy.
    expect(f.my_team.not_in_it).toContainEqual(expect.objectContaining({ hero: 'skywrath_mage', doing: 'trading_damage_with_enemy_heroes' }));
  });

  it('each fight says when it was over: the end the team\'s own row prints after the dash (#781)', () => {
    const raw = matchFights(trace);
    expect(r.fights).toHaveLength(16);
    for (const f of r.fights) {
      const n = Number(f.fight.split(':')[1]);
      const team: any = resolveRef(trace, f.fight, { hero: 'beastmaster', lang: 'en' });
      expect(team.record.clock).toBe(`${f.clock}–${f.ended_at}`);
      expect(team.record.to).toBe(raw[n - 1].to);
    }
    expect(r.fights[8]).toMatchObject({ fight: 'fight:9', clock: '25:25', ended_at: '25:30' });
    // The record opened through its ref carries it too.
    const opened: any = resolveRef(trace, 'fights:beastmaster:9', { hero: 'beastmaster', lang: 'en' });
    expect(opened.record.ended_at).toBe('25:30');
  });

  it('a line citing the hero\'s fight record may say when that fight ended, and only that end (#781)', () => {
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' });
    const rows = kit.runTool('fight_report', { hero: 'beastmaster' });
    const moments = (refs: string[], fact: string) => verifyReview({ verdict: 'v', mainline: [], findings: [], game_plan: { course: 'c', evidence: [{ refs, fact }] } }, [rows]).problems.filter((p: any) => p.kind === 'moment').map((p: any) => p.text);
    for (const row of rows.fights) {
      expect(moments([row.ref], `The fight was over at ${row.ended_at}.`)).toEqual([]);
      expect(moments([row.ref], `这波团战打到 ${row.ended_at} 才结束。`)).toEqual([]);
    }
    // Another fight's end is still not this record's: 27:48 is where fight 10 ended.
    expect(rows.fights[9].ended_at).toBe('27:48');
    expect(moments(['fights:beastmaster:9'], 'The fight was over at 27:48.')).toEqual(['27:48 (not in fights:beastmaster:9)']);
    // And the summary does not carry one fight's end.
    expect(moments(['fights:beastmaster'], 'The fight was over at 25:30.')).not.toEqual([]);
  });

  it('keeps the fight-center reading at engagement separate from distance to the later caster', () => {
    const hero='beastmaster', ref='fights:beastmaster:9';
    const kit:any=reviewToolkit({trace,hero,lang:'zh'});
    const cast:any=resolveRef(trace,'cast:beastmaster:primal_roar:5',{hero,lang:'zh'})?.record;
    expect(cast.positions_from_caster).toMatchObject({clock:'25:19',distance:{sven:12484}});
    const problems=(out:any,fact:string,detail='看站位。',extra:any[]=[])=>{
      const story=[{clock:'25:19',title:'上路',detail,evidence:[{refs:[ref],fact}]}];
      return verifyReview({story},[kit.context,out,...extra],[],{lang:'zh'}).problems
        .filter((p:any)=>p.kind==='play' && p.text.includes('fight center'));
    };
    const fact='25:19你开团，斯温距14,151。';
    for (const arg of [{},{fight:9}]) {
      const out=kit.runTool('fight_report',{hero,...arg});
      const found=problems(out,fact,'你吼斧王开团时斯温在14,151外，3打4丢2人。');
      expect(found.map((p:any)=>p.where).sort()).toEqual(['story','story_evidence']);
      expect(found[0].text).toContain('sven 14151 is distance to the fight center at 25:10');
      for (const other of ['25:10斯温距14,151。','25:19你开团，斯温距12,484。','25:19你开团，天怒距14,151。',
        '25:19斯温有14,151经济。','25:19斯温距141510。','25:19斯温距14,151吗？','25:19斯温距交战区14,151。',
        '25:19你吼斧王。开战时，斯温在14,151码外（相对战斗中心）。','25:19斯温距14,151经济还有差距。']) {
        expect(problems(out,other)).toEqual([]);
      }
      expect(problems(out,fact,'看站位。',[cast])).toHaveLength(1);
      const follow='你吼斧王，斯温离你14,151，队友没法接。';
      expect(problems(out,'25:19 你吼了斧王。',follow,[cast])).toHaveLength(1);
      expect(problems(out,'25:19 '+follow,'你吼斧王。',[cast])).toHaveLength(1);
      expect(problems(out,'25:05刚拆完塔，25:00领先3565，你25:19朝斧王先手时斯温在14,151外。')).toHaveLength(1);
      const matches={...cast,positions_from_caster:{clock:'25:19',distance:{sven:14151}}};
      expect(problems(out,fact,'看站位。',[matches])).toEqual([]);
      for (const missing of ['engaged_at','initiation_gap','not_in_it','distance']) {
        const partial=structuredClone(out);
        const f=partial.fight ?? partial.fights[8];
        if (missing==='engaged_at') delete f.engaged_at;
        else if (missing==='distance') delete f.my_team.not_in_it[0].distance;
        else delete f.my_team[missing];
        expect(problems(partial,fact)).toEqual([]);
      }
    }
  });

  it.each([['en','At 25:19 Sven was 14,151 units away from you.'],['ru','В 25:19 Sven был в 14 151 единицах от тебя.'],
    ['es','En 25:19 Sven estaba a 14.151 unidades de ti.']] as const)('checks a named distance in %s', (lang,fact)=>{
    const hero='beastmaster',kit:any=reviewToolkit({trace,hero,lang});
    const out=kit.runTool('fight_report',{hero,fight:9});
    const check=(text:string)=>verifyReview({story:[{clock:'25:19',title:'Sven',detail:'Sven',
      evidence:[{refs:['fights:beastmaster:9'],fact:text}]}]},[kit.context,out],[],{lang})
      .problems.filter((p:any)=>p.kind==='play' && p.text.includes('fight center'));
    expect(check(fact)).toHaveLength(1);
    expect(check(fact.replace('Sven','AxSven'))).toEqual([]);
    const earlier={en:'At the start of the fight Sven was 14,151 units away from the fight center.',
      ru:'В начале боя Sven был в 14151 единицах от центра.',es:'Al inicio, Sven estaba a 14151 unidades del centro.'};
    expect(check(earlier[lang])).toEqual([]);
  });

  it('a claim about one fight cannot be carried by the summary ref; it needs that fight\'s own (review of #296)', () => {
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en' });
    const record = kit.runTool('fight_report', { hero: 'beastmaster' });
    expect(record.ref_scope).toBe('summary');
    const ev = (refs: string[], fact: string) => verifyReview({ verdict: 'v', mainline: [], findings: [], game_plan: { course: 'c', evidence: [{ refs, fact }] } }, [record]).problems.filter((p: any) => p.where === 'plan_evidence');
    expect(ev(['fights:beastmaster'], 'At 25:25, the carry was 14151 units away.')).not.toEqual([]);
    expect(ev(['fights:beastmaster:9'], 'At 25:25, the carry was 14151 units away.')).toEqual([]);
    expect(ev(['fights:beastmaster'], `${r.fights_total} fights in the game.`)).toEqual([]);
  });

  it('without the replay\'s own net worth, the match record\'s gold lead is used, as match_overview does (review of #296)', () => {
    const match: any = { radiant_gold_adv: Array.from({ length: 43 }, (_, m) => m * 100) };
    expect(r.fights[8]).not.toHaveProperty('my_team_gold_lead');
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en', match });
    // Beastmaster is Dire: Radiant's +2500 at 25:00 is his team's -2500.
    expect(kit.runTool('fight_report', { hero: 'beastmaster' }).fights[8].my_team_gold_lead).toBe(-2500);
    expect(kit.runTool('game_state', { hero: 'beastmaster', at: 1510 }).my_team_gold_lead).toBe(-2500);
    expect(resolveRef(trace, 'fights:beastmaster:9', { hero: 'beastmaster', match })?.record.my_team_gold_lead).toBe(-2500);
    expect(resolveRef(trace, 'state:beastmaster:1510', { hero: 'beastmaster', match })?.record.my_team_gold_lead).toBe(-2500);
    // Places are named on the card.
    expect(resolveRef(trace, 'fights:beastmaster:9', { hero: 'beastmaster', lang: 'zh' })?.names.dire_bot_lane).toBe('夜魇下路');
  });

  it('the same fight read from the other side is the mirror', () => {
    const other: any = fightReport(trace, { hero: 'axe' });
    r.fights.forEach((f: any, i: number) => {
      const o = other.fights[i];
      expect(o.my_team.took_part).toEqual(f.enemy.took_part);
      expect(o.enemy.not_in_it).toEqual(f.my_team.not_in_it);
      expect(o.lost_fewer_heroes).toBe(f.lost_fewer_heroes === 'even' ? 'even' : f.lost_fewer_heroes === 'my_team' ? 'enemy' : 'my_team');
    });
    expect(other.fights_with_more_of_my_team).toBe(r.fights_with_more_of_the_enemy);
  });

  it('every record resolves by its ref, as an evidence card shows it', () => {
    expect(resolveRef(trace, 'fights:beastmaster:9', { hero: 'beastmaster' })?.record.my_team.took_part_count).toBe(3);
    expect(resolveRef(trace, 'fights:beastmaster', { hero: 'beastmaster' })?.record).toMatchObject({ fights_total: 16, fights_with_more_of_my_team: r.fights_with_more_of_my_team });
    expect(resolveRef(trace, 'state:beastmaster:1510', { hero: 'beastmaster' })?.record.clock).toBe('25:10');
    expect(resolveRef(trace, 'fights:beastmaster:17', { hero: 'beastmaster' })).toBeNull();
    expect(resolveRef(trace, 'state:beastmaster:99999', { hero: 'beastmaster' })).toBeNull();
    // A second before the horn is a game time like any other (review of #296).
    const early: any = { ...synth({ heroes: [['axe', 2], ['pudge', 3]] }), t0: -90 };
    const pre: any = gameState(early, { hero: 'axe', at: -30 });
    expect(pre.ref).toBe('state:axe:-30');
    expect(resolveRef(early, pre.ref, { hero: 'axe' })?.record).toMatchObject({ ref: 'state:axe:-30', clock: pre.clock });
  });
});

describe('who took part is measured, not guessed from distance', () => {
  const heroes = [['axe', 2], ['lina', 2], ['sven', 2], ['pudge', 3], ['zuus', 3], ['lion', 3]];

  it('a hero standing at the fight who dealt and took no hero damage was not in it; the dead are always in it', () => {
    const t: any = synth({
      heroes,
      pos: { axe: [0, 0], lina: [100, 0], sven: [200, 0], pudge: [0, 100], zuus: [100, 100], lion: [9000, 9000] },
      // Sven stands in the middle of it and never trades damage.
      damage: [[95, 'axe', 'pudge'], [96, 'pudge', 'axe'], [97, 'zuus', 'lina'], [98, 'lina', 'zuus']],
      deaths: [[100, 'axe'], [104, 'lina'], [108, 'pudge']],
      dead: { axe: [100, 140], lina: [104, 150], pudge: [108, 160] },
    });
    const f = (fightReport(t, { hero: 'axe' }) as any).fights[0];
    expect(f.my_team.took_part).toEqual(['axe', 'lina']);
    expect(f.my_team.not_in_it).toEqual([expect.objectContaining({ hero: 'sven', doing: 'none_of_these', distance: expect.any(Number) })]);
    expect(f.enemy.took_part).toEqual(['pudge', 'zuus']);
    expect(f.engaged_at).toBe('1:35');
    expect(f.lost_fewer_heroes).toBe('enemy');
  });

  it('a hero damaged in the same seconds far from the fight is not in it, nor is whoever traded with them', () => {
    const t: any = synth({
      heroes,
      pos: { axe: [0, 0], lina: [100, 0], pudge: [0, 100], zuus: [100, 100], sven: [-6000, -6000], lion: [-6000, -5900] },
      damage: [[95, 'axe', 'pudge'], [97, 'zuus', 'lina'], [96, 'sven', 'lion'], [97, 'lion', 'sven']],
      deaths: [[100, 'axe'], [104, 'lina'], [108, 'pudge']],
      dead: { axe: [100, 140], lina: [104, 150], pudge: [108, 160] },
    });
    const f = (fightReport(t, { hero: 'axe' }) as any).fights[0];
    expect(f.my_team.took_part).toEqual(['axe', 'lina']);
    expect(f.enemy.took_part).toEqual(['pudge', 'zuus']);
    expect(f.enemy.not_in_it).toEqual([expect.objectContaining({ hero: 'lion', doing: 'trading_damage_with_enemy_heroes' })]);
  });

  it('with Boots of Travel the teleport is the scroll: its cooldown decides (review of #296)', () => {
    const held = { held: [[0, 200]] };
    const at60 = (items: any) => (heroStateAt(synth({ heroes, items: { axe: items } }), 0, 60) as any).tp_ready;
    expect(at60({ item_tpscroll: { ...held, cd: [[40, 120, 80]] }, item_travel_boots: { ...held, cd: [] } })).toBe(false);
    expect(at60({ item_tpscroll: { ...held, cd: [] }, item_travel_boots: { ...held, cd: [] } })).toBe(true);
    // No scroll held: the boots' own cooldown.
    expect(at60({ item_travel_boots: { ...held, cd: [[50, 100, 50]] } })).toBe(false);
  });

  it('a dead hero has no place or distance, only when they come back; a hero with no TP is null, not "not ready"', () => {
    const t: any = synth({ heroes, dead: { sven: [50, 80] } });
    const s: any = heroStateAt(t, 2, 60);
    expect(s).toMatchObject({ hero: 'sven', alive: false, doing: 'dead', respawn_in: 20 });
    expect('place' in s).toBe(false);
    expect((heroStateAt(t, 0, 60) as any).tp_ready).toBeNull();
    expect((heroStateAt(t, 0, 60) as any).black_king_bar_ready).toBeNull();
  });

  it('an ultimate is ready only when learned, off cooldown and affordable; an unknown cost with too little mana is null', () => {
    const ult = (extra: any) => ({ levels: [[0, 1]], cd: [], mana: 200, ...extra });
    const base = { heroes, mana: 150 };
    const read = (a: any, o: any = {}) => (heroStateAt(synth({ ...base, abilities: { axe: { axe_culling_blade: a } } }), 0, 60, { ultimate: 'axe_culling_blade', ...o }) as any).ultimate;
    expect(read(ult({ costs: [[0, 100]] }))).toEqual({ ability: 'axe_culling_blade', ready: true });
    expect(read(ult({ costs: [[0, 180]] }))).toMatchObject({ ready: false, why: 'mana', cost: 180 });
    expect(read(ult({ cd: [[40, 90, 70]] }))).toMatchObject({ ready: false, why: 'cooldown', seconds_left: 50 });
    expect(read(ult({ levels: [[0, 0]] }))).toMatchObject({ ready: false, why: 'not_learned' });
    // No cost over time, and less mana than the game's highest cost: cannot say.
    expect(read(ult({}))).toMatchObject({ ready: null, why: 'mana_cost_unknown' });
    // A passive or mana-only ultimate: "ready" says nothing.
    expect(read(ult({ costs: [[0, 100]] }), { passiveUltimate: true })).toMatchObject({ ready: null, why: 'no_cooldown' });
    expect(read(undefined)).toMatchObject({ ready: null, why: 'not_in_trace' });
  });

  it('game_state names the second it was asked for, and refuses one outside the replay', () => {
    const t: any = synth({ heroes, damage: [[60, 'axe', 'pudge']] });
    const g: any = gameState(t, { hero: 'pudge', at: '1:00' });
    expect(g.ref).toBe('state:pudge:60');
    expect(g.my_team.heroes.map((h: any) => h.hero)).toEqual(['pudge', 'zuus', 'lion']);
    expect(g.my_team.trading_damage_with_enemy_heroes).toBe(1);
    expect(g.enemy.heroes[0]).toMatchObject({ hero: 'axe', doing: 'trading_damage_with_enemy_heroes' });
    expect(gameState(t, { hero: 'pudge', at: 5000 })).toMatchObject({ error: 'time_outside_the_replay' });
    expect(gameState(t, { hero: 'nobody', at: 10 })).toMatchObject({ error: 'unknown_hero' });
  });
});

describe('the agent has the tools and is told how to read them', () => {
  it('both tools are offered to the review and the chat, and the prompt version moved', () => {
    for (const tool of FIGHT_TOOLS) expect(KNOWLEDGE_TOOLS).toContain(tool);
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh' });
    expect(kit.tools.map((t: any) => t.name)).toEqual(expect.arrayContaining(['fight_report', 'game_state']));
    expect(kit.runTool('fight_report', { hero: 'beastmaster' }).fights_total).toBe(16);
    expect(DEEP_REVIEW_PROMPT_VERSION).toBe(178);
    const review = deepReviewSystem('zh');
    expect(review).toContain('fight_report');
    // Still never a motive; "farming" only where the tool says so (#359: the replay's creep kills now show it).
    expect(review).toMatch(/never motives \([^)]*"refused", "ignored the call"\)\. Say "farming" only when a tool reports `doing: "farming"`/);
    expect(review).not.toMatch(/ignored the call or were farming/);
    expect(chatSystem('zh')).toContain('never infer motives or unstated intent');
    expect(chatSystem('zh')).not.toContain('Asked about ');
  });

  it('the calibration script reproduces its table from a directory of traces', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fights-'));
    copyFileSync(FIXTURE, join(dir, '9100904020.trace.json.gz'));
    const out = JSON.parse(execFileSync('node', ['scripts/calibrate.mjs', dir, '--json'], { encoding: 'utf8' }));
    expect(out.games).toBe(1);
    // Read once, from Radiant: the fights with a winner, and of those the ones a side brought more heroes to.
    const fights = (fightReport(trace, { hero: 'axe' }) as any).fights.filter((f: any) => f.lost_fewer_heroes !== 'even');
    expect(out.fights_with_a_winner).toBe(fights.length);
    const uneven = fights.filter((f: any) => f.more_heroes_took_part !== 'even');
    const more = out.measures.find((m: any) => m.measure === 'more heroes took part');
    expect(more).toMatchObject({ fights: uneven.length, side_ahead_won: uneven.filter((f: any) => f.more_heroes_took_part === f.lost_fewer_heroes).length });
  });

  it('the calibration script counts ultimate edges and what followed; the review is told they explain little alone', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ults-'));
    copyFileSync(FIXTURE, join(dir, '9100904020.trace.json.gz'));
    const ue = JSON.parse(execFileSync('node', ['scripts/calibrate.mjs', dir, '--json'], { encoding: 'utf8' })).ultimate_edges;
    expect(ue.moments).toBeGreaterThan(0);
    expect(ue.fight_within_90s).toBeLessThanOrEqual(ue.moments);
    expect(ue.edge_side_lost_fewer + ue.edge_side_lost_more + ue.even).toBe(ue.fight_within_90s);
    expect(deepReviewSystem('zh')).toContain('fight_report');
    // Each edge's fight began after it, at its first damage exchange — not merely its first death (review of #310).
    const edges = ultimateEdges(trace);
    expect(edges.length).toBe(ue.moments);
    for (const e of edges.filter((x: any) => x.fight)) {
      const f = matchFights(trace)[(e.fight as number) - 1];
      expect(e.engaged_at).toBe(fightParticipation(trace, f).engaged_at);
      expect(e.engaged_at).toBeGreaterThan(e.t);
      expect(e.engaged_at).toBeLessThanOrEqual(e.t + 90);
    }
  });
});

describe('fight_report me_in_fight factual player contribution', () => {
  it('reports exact player damage dealt/taken, enemy deaths damaged, ult cast, and key items used on real game 9100904020', () => {
    const r: any = fightReport(trace, { hero: 'beastmaster' });
    const f9 = r.fights.find((f: any) => f.fight === 'fight:9');
    expect(f9.me).toBe('took_part');
    expect(f9.me_in_fight).toEqual({
      died: true,
      // Includes Beastmaster's own hero damage (946) plus owned summons (boar 99 + hawk 421 + thunderhide 510 = 1030).
      hero_damage_dealt: 1976,
      hero_damage_taken: 2808,
      enemy_deaths_i_damaged: 1,
      ult_cast: true,
      key_items_used: [],
    });

    // When a hero did not take part in a fight (Sven in fight:9), me_in_fight is null.
    const sven: any = fightReport(trace, { hero: 'sven' });
    const svenF9 = sven.fights.find((f: any) => f.fight === 'fight:9');
    expect(svenF9.me).toBe('not_in_it');
    expect(svenF9.me_in_fight).toBeNull();

    // Off-fight skirmish damage during [engaged_at, to] is excluded: in fight:6, Undying dealt 70 damage to
    // Phantom Assassin at 789s away from the fight while PA did not participate, so encounter damage is 448
    // (256 direct hero + 192 Tombstone Zombies) and the wider damage sample includes an entire second after the fight.
    const undy: any = fightReport(trace, { hero: 'undying' });
    const undyF6 = undy.fights.find((f: any) => f.fight === 'fight:6');
    expect(undyF6.me).toBe('took_part');
    expect(undyF6.enemy.took_part).not.toContain('phantom_assassin');
    expect(undyF6.me_in_fight.hero_damage_dealt).toBe(448);
    const end = matchFights(trace)[5].to;
    expect(end).toBe(808.8);
    // Raw enemy damage totals 63 across seconds 807–809. The entire 809 bucket is after the final death.
    const hits = trace.damage.filter(([t, source, target]: number[]) =>
      t >= 807 && t <= 809 && trace.names[target] === 'npc_dota_hero_undying' && trace.names[source].includes('venomancer'));
    const sum = (rows: number[][]) => rows.reduce((total, row) => total + row[4], 0);
    expect(sum(hits)).toBe(63);
    expect(sum(hits.filter(([t]: number[]) => t > end))).toBe(23);
    expect(undyF6.me_in_fight.hero_damage_taken).toBe(40);
    expect(undyF6.me_in_fight.hero_damage_taken).toBe(sum(hits.filter(([t]: number[]) => t <= end)));

    // Initiating item use shortly before first damage exchange: in fight:7 Axe blinks at 1316.3 before first damage at 1317.
    const axe: any = fightReport(trace, { hero: 'axe' });
    const axeF7 = axe.fights.find((f: any) => f.fight === 'fight:7');
    expect(axeF7.me).toBe('took_part');
    expect(axeF7.me_in_fight.key_items_used).toContain('blink');

    // Blanking Beastmaster's positions during fight:9 (1490–1560) makes encounter proximity unknown ->
    // hero_damage_dealt, hero_damage_taken, and enemy_deaths_i_damaged MUST stay null (never 0).
    const bmIdx = trace.heroes.findIndex((h: any) => h.key === 'beastmaster');
    const blankPosTrace = {
      ...trace,
      states: trace.states.map((st: any, i: number) => (i === bmIdx
        ? {
          ...st,
          x: st.x.map((v: any, k: number) => (k + trace.t0 >= 1490 && k + trace.t0 <= 1560 ? null : v)),
          y: st.y.map((v: any, k: number) => (k + trace.t0 >= 1490 && k + trace.t0 <= 1560 ? null : v)),
        }
        : st)),
    };
    const bmBlankF9 = (fightReport(blankPosTrace, { hero: 'beastmaster' }) as any).fights.find((f: any) => f.fight === 'fight:9');
    expect(bmBlankF9.me).toBe('took_part');
    expect(bmBlankF9.me_in_fight).toMatchObject({
      died: true,
      hero_damage_dealt: null,
      hero_damage_taken: null,
      enemy_deaths_i_damaged: null,
    });
  });

  it('tracks key_items_used deduplicated in order, auto-triggered ultimates, passive ultimates, and null on blank sources', () => {
    const heroes = [['axe', 2], ['lina', 2], ['sven', 2], ['pudge', 3], ['zuus', 3], ['lion', 3]];
    const t: any = synth({
      heroes,
      pos: { axe: [0, 0], lina: [100, 0], sven: [9000, 9000], pudge: [100, 100], zuus: [150, 100], lion: [200, 100] },
      damage: [[95, 'axe', 'pudge'], [96, 'pudge', 'axe'], [97, 'axe', 'zuus'], [98, 'zuus', 'lina']],
      deaths: [[100, 'pudge'], [104, 'zuus'], [108, 'lina']],
      dead: { pudge: [100, 140], zuus: [104, 150], lina: [108, 160] },
    });
    t.names.push('axe_culling_blade', 'item_blink', 'item_blade_mail', 'item_tango');
    t.casts = [[99.8, 0, 6, 3, 1]];
    t.item_uses = [[95.2, 0, 8, 2], [95.0, 0, 7, 3], [96.0, 0, 7, 4], [97.0, 0, 9, 5]]; // blink (95.0), blade_mail (95.2), blink again, tango (excluded)
    const f = (fightReport(t, { hero: 'axe' }) as any).fights[0];
    expect(f.me_in_fight).toEqual({
      died: false,
      hero_damage_dealt: 200,
      hero_damage_taken: 100,
      enemy_deaths_i_damaged: 2,
      ult_cast: true,
      key_items_used: ['blink', 'blade_mail'],
    });
    // Sven not in fight -> null.
    expect((fightReport(t, { hero: 'sven' }) as any).fights[0].me_in_fight).toBeNull();

    // Auto-triggered ultimate (Abaddon Borrowed Time): cooldown start counts as ult_cast: true; missing cd -> null.
    const ab: any = synth({
      heroes: [['abaddon', 2], ['lina', 2], ['pudge', 3], ['zuus', 3]],
      pos: { abaddon: [0, 0], lina: [100, 0], pudge: [100, 100], zuus: [150, 100] },
      abilities: { abaddon: { abaddon_borrowed_time: { levels: [[10, 1]], cd: [[98, 158, 60]] } } },
      damage: [[95, 'abaddon', 'pudge'], [96, 'pudge', 'abaddon']],
      deaths: [[100, 'pudge'], [104, 'zuus'], [108, 'lina']],
    });
    expect((fightReport(ab, { hero: 'abaddon' }) as any).fights[0].me_in_fight.ult_cast).toBe(true);
    const abBlankCd: any = { ...ab, abilities: [{ abaddon_borrowed_time: { levels: [[10, 1]] } }, {}, {}, {}] };
    expect((fightReport(abBlankCd, { hero: 'abaddon' }) as any).fights[0].me_in_fight.ult_cast).toBeNull();
    // Deleting only `levels` while keeping a cooldown interval inside the fight MUST stay null (never false).
    const abBlankLevels: any = { ...ab, abilities: [{ abaddon_borrowed_time: { cd: [[98, 158, 60]] } }, {}, {}, {}] };
    expect((fightReport(abBlankLevels, { hero: 'abaddon' }) as any).fights[0].me_in_fight.ult_cast).toBeNull();

    // Passive / death-triggered ultimates -> ult_cast: null.
    const pa: any = synth({
      heroes: [['phantom_assassin', 2], ['lina', 2], ['pudge', 3], ['zuus', 3]],
      pos: { phantom_assassin: [0, 0], lina: [100, 0], pudge: [100, 100], zuus: [150, 100] },
      damage: [[95, 'phantom_assassin', 'pudge']],
      deaths: [[100, 'pudge'], [104, 'zuus'], [108, 'lina']],
    });
    expect((fightReport(pa, { hero: 'phantom_assassin' }) as any).fights[0].me_in_fight.ult_cast).toBeNull();

    // Cooldownless active ultimates (Storm Spirit Ball Lightning, Void Spirit Astral Step):
    // logged cast in action window -> true; no cast -> null (never false); pre-engagement cast with missing position -> null.
    for (const [heroKey, ultKey] of [['storm_spirit', 'storm_spirit_ball_lightning'], ['void_spirit', 'void_spirit_astral_step']] as const) {
      const baseNoCd: any = synth({
        heroes: [[heroKey, 2], ['lina', 2], ['pudge', 3], ['zuus', 3]],
        pos: { [heroKey]: [0, 0], lina: [100, 0], pudge: [100, 100], zuus: [150, 100] },
        // Fight engages at 95 (lina vs pudge); heroKey trades damage at 99 so pre-engagement window [92..95) can have blank positions independently.
        damage: [[95, 'lina', 'pudge'], [99, heroKey, 'pudge'], [99, 'pudge', heroKey]],
        deaths: [[100, 'pudge'], [104, 'zuus'], [108, 'lina']],
      });
      const ultNameIx = baseNoCd.names.length;
      baseNoCd.names.push(ultKey);
      // No logged cast -> null (cooldownless/passive never reported as false).
      expect((fightReport(baseNoCd, { hero: heroKey }) as any).fights[0].me_in_fight.ult_cast).toBeNull();
      // Logged cast inside [engaged_at, to] -> true.
      const withCast = { ...baseNoCd, casts: [[99.2, 0, ultNameIx, 2, 1]] };
      expect((fightReport(withCast, { hero: heroKey }) as any).fights[0].me_in_fight.ult_cast).toBe(true);
      // Pre-engagement cast (92.5 = engaged_at - 2.5) with known nearby position -> true; with missing position across stateAt ±2s -> null.
      const preCast = { ...baseNoCd, casts: [[92.5, 0, ultNameIx, 2, 1]] };
      expect((fightReport(preCast, { hero: heroKey }) as any).fights[0].me_in_fight.ult_cast).toBe(true);
      const preCastMissingPos = {
        ...preCast,
        states: preCast.states.map((st: any, idx: number) => (idx === 0
          ? { ...st, x: st.x.map((v: any, k: number) => (k >= 89 && k <= 96 ? null : v)), y: st.y.map((v: any, k: number) => (k >= 89 && k <= 96 ? null : v)) }
          : st)),
      };
      expect((fightReport(preCastMissingPos, { hero: heroKey }) as any).fights[0].me_in_fight.ult_cast).toBeNull();
    }

    // Blank casts / item_uses / damage -> null, never false / [] / 0.
    const blankCastsItems = { ...t, casts: undefined, item_uses: undefined };
    expect((fightReport(blankCastsItems, { hero: 'axe' }) as any).fights[0].me_in_fight).toMatchObject({
      ult_cast: null,
      key_items_used: null,
    });
    const blankDmg: any = synth({
      heroes,
      pos: { axe: [0, 0], lina: [100, 0], sven: [9000, 9000], pudge: [100, 100], zuus: [150, 100], lion: [200, 100] },
      deaths: [[100, 'axe'], [104, 'pudge'], [108, 'lina']],
    });
    blankDmg.damage = undefined;
    expect((fightReport(blankDmg, { hero: 'axe' }) as any).fights[0].me_in_fight).toMatchObject({
      died: true,
      hero_damage_dealt: null,
      hero_damage_taken: null,
      enemy_deaths_i_damaged: null,
    });

    // Off-fight enemy hero far outside ENGAGE_RADIUS exchanging damage with Axe during the fight window is excluded from both dealt and taken.
    const offFight: any = synth({
      heroes,
      pos: { axe: [0, 0], lina: [100, 0], sven: [9000, 9000], pudge: [100, 100], zuus: [150, 100], lion: [8000, 8000] },
      damage: [
        [95, 'axe', 'pudge'], [96, 'pudge', 'axe'], [97, 'axe', 'zuus'], [98, 'zuus', 'lina'],
        [96, 'axe', 'lion'], [97, 'lion', 'axe'], // separate skirmish / global ping with far non-participant lion
      ],
      deaths: [[100, 'pudge'], [104, 'zuus'], [108, 'lina']],
      dead: { pudge: [100, 140], zuus: [104, 150], lina: [108, 160] },
    });
    const fOff = (fightReport(offFight, { hero: 'axe' }) as any).fights[0];
    expect(fOff.enemy.took_part).not.toContain('lion');
    expect(fOff.me_in_fight).toMatchObject({
      hero_damage_dealt: 200,
      hero_damage_taken: 100,
      enemy_deaths_i_damaged: 2,
    });
  });
});
