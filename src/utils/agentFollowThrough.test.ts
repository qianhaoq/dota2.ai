import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { abilityAudit } from '../../packages/review-engine/src/trace/tools/abilities.js';
import { verifyReview, verifyText } from '../../lib/agent/deepReview.js';
import { runChat } from '../../lib/agent/chat.js';
import { resolveRef } from '../../lib/agent/evidence.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url),
)).toString()));
const hero = 'beastmaster';
const ref = 'cast:beastmaster:primal_roar:6';
const read = (override: Record<string, unknown> = {}, key = ref) =>
  resolveRef({ ...trace, ...override }, key, { hero, lang: 'zh' })?.record as any;
const unit = (name: string) => trace.names.indexOf('npc_dota_hero_' + name);
const pa = unit('phantom_assassin'), sven = unit('sven');
const slot = (key: string) => trace.heroes.findIndex((h: any) => h.key === key);
const hit = (sec: number, amount: number, target = pa, source = sven) => [sec, source, target, -1, amount];

describe('damage on the stunned target, recomputed for the cited cast', () => {
  it('keeps the death contributors separate from damage during the stun', () => {
    const row = read();
    const f = row.target_follow_up;
    expect(f).toMatchObject({ from: 1647.5, to: 1650.9, sampled_end: 1650.9, end_clock: '27:30' });
    expect(f.hits.find((h: any) => h.hero === 'sven')).toEqual({
      hero: 'sven', source: 'hero', first_full_second_after: '27:34', distance_at_cast_sample: 8704,
    });
    expect(f.hits).toEqual(expect.arrayContaining([
      expect.objectContaining({ hero: 'skywrath_mage', inside_damage: 418, boundary_damage: 253 }),
      expect.objectContaining({ hero, source: 'hero', inside_damage: 90 }),
      expect.objectContaining({ hero, source: 'summon', inside_damage: 69, distance_at_cast_sample: null }),
      expect.objectContaining({ hero: 'dark_willow', inside_damage: 54 }),
    ]));
    expect(row.deaths_within_12s[1].recent_damage_buckets.by_hero.sven).toBe(1288);
  });

  it('does not infer order within a second, and does not attribute another overlapping stun', () => {
    const short = read({}, 'cast:sven:storm_bolt:7').target_follow_up;
    expect(short).toMatchObject({ from: 428.8, to: 429.6 });
    expect(short.hits.some((h: any) => h.inside_damage != null)).toBe(false);
    expect(short.hits.some((h: any) => h.boundary_damage > 0)).toBe(true);
    expect(read({}, 'cast:beastmaster:primal_roar:8').target_follow_up).toBeNull();
  });

  it('does not credit a single generic modifier to two different targeted spells from the same hero', () => {
    const names = [...trace.names,'rubick_fade_bolt'];
    const abilities = structuredClone(trace.abilities);
    const heroes = structuredClone(trace.heroes);
    const h = slot(hero), caster = unit(hero);
    heroes[h].key = 'rubick';
    names[caster] = heroes[h].npc = 'npc_dota_hero_rubick';
    abilities[h].rubick_fade_bolt = { levels:[[5,1]],cd:[] };
    const run = (target:number, key:string) => resolveRef({
      ...trace, abilities, heroes, names, casts:[...trace.casts,[1646.5,caster,names.length-1,target,999999]],
    }, 'cast:rubick:'+key, { hero:'rubick',lang:'zh' })?.record;
    for (const spell of ['fade_bolt:1','beastmaster_primal_roar:6']) {
      expect(run(pa,spell)).toMatchObject({ target_stunned_seconds:null,target_follow_up:null });
    }
    expect(run(unit('axe'),'beastmaster_primal_roar:6')).toMatchObject({ target_stunned_seconds:3.4 });
  });

  it('does not call an unrecorded immunity a failed BKB or a zero count', () => {
    const blank = { controls:undefined, modifiers:undefined };
    expect(read(blank).target_spell_immune).toBeNull();
    expect(read(blank,'audit:beastmaster:primal_roar')).toMatchObject({
      casts_on_spell_immune_target:null,of_those_target_was_stunned:null,
      casts_where:{target_spell_immune_and_not_stunned:null},
    });
  });

  it('treats a sampled but incomplete immunity spanning the cast as unknown', () => {
    const ninth = 'cast:beastmaster:primal_roar:9';
    const h=slot('phantom_assassin');
    expect(read({modifiers:undefined},ninth).target_spell_immune).toBe(true);
    const states=structuredClone(trace.states);
    states[h].alive[2277-trace.t0]=null;
    const controls=structuredClone(trace.controls);
    controls[h].debuff_immune=[[2271.5,2278.4,'unobserved_end']];
    for (const sparse of [{states},{controls}]) {
      const cast=read({modifiers:undefined,...sparse},ninth);
      expect(cast.target_spell_immune).toBeNull();
      expect(cast).not.toHaveProperty('target_immunity_remaining_s');
    }
  });

  it('keeps a rejected interval uncertain between item activation and the first positive sample', () => {
    const h=slot('phantom_assassin');
    const states=structuredClone(trace.states);
    states[h].alive[1648-trace.t0]=null;
    const controls=structuredClone(trace.controls);
    controls[h].debuff_immune=[[1647.5,1655.5,'unobserved_end']];
    const legacy={modifiers:undefined};
    // BKB 1647.3, Roar 1647.4, first sampled flag 1647.5.
    expect(read(legacy)).toMatchObject({t:1647.4, target_spell_immune:true});
    for (const sparse of [{states},{controls}]) {
      const cast=read({...legacy,...sparse});
      expect(cast.target_spell_immune).toBeNull();
      expect(cast).not.toHaveProperty('target_immunity_remaining_s');
      expect(read({...legacy,...sparse},'audit:beastmaster:primal_roar').casts_on_spell_immune_target).toBeNull();
    }
    // A different hero's BKB or an activation after the cast cannot fill this gap.
    const uses=trace.item_uses.filter(([t]:number[])=>t!==1647.3);
    const bkb=trace.names.indexOf('item_black_king_bar');
    expect(read({...legacy,controls,item_uses:[...uses,[1647.3,sven,bkb],[1647.5,pa,bkb]]})
      .target_spell_immune).toBe(false);
    expect(read({states,controls}).target_spell_immune).toBe(true);
  });

  it('takes an unordered log, not self hits, illusions, allied hits, hits on someone else or the death second', () => {
    const names = [...trace.names, 'illusion:npc_dota_hero_sven'];
    const damage = [
      hit(1657, 9), hit(1658, 900), hit(1646, 1), hit(1647, 2), hit(1650, 3), hit(1648, 4), hit(1652, 5),
      hit(1649, -8), hit(1649, NaN), hit(1649, 0), hit(1649, 500, sven), hit(1649, 100, unit('axe')),
      hit(1649, 100, pa, pa), hit(1649, 200, pa, unit('axe')), hit(1649, 300, pa, names.length - 1),
    ];
    expect(read({ damage, names }).target_follow_up.hits).toEqual([{
      hero: 'sven', source: 'hero', inside_damage: 4, boundary_damage: 5,
      first_full_second_after: '27:32', distance_at_cast_sample: 8704,
    }]);
  });

  it('does not carry hits over deaths, including an ambiguous resurrection bucket', () => {
    const damage = [hit(1647, 3), hit(1648, 7), hit(1651, 9), hit(1654, 99)];
    const deaths = [[1651.3, pa, sven, 1], [1647.1, pa, sven, 3]];
    const r = read({ damage, deaths });
    expect(r.target_follow_up.hits).toEqual([expect.objectContaining({ inside_damage: 7 })]);
    expect(r.target_follow_up.hits[0]).not.toHaveProperty('first_full_second_after');
    expect(r.target_follow_up.hits[0]).not.toHaveProperty('boundary_damage');
    expect(read({ damage, deaths: [[1647.4, pa, sven, 2]] }).target_follow_up).toBeNull();
    expect(read({ damage, deaths: [[1648.6, pa, sven, 2]] }).target_follow_up).toBeNull();
    expect(read({ damage: [hit(1659, 12)], deaths: [] }).target_follow_up).toBeNull();
  });

  it('requires measured control bounds, a direct hero and positive source records', () => {
    const controls = structuredClone(trace.controls);
    controls[slot('phantom_assassin')].stunned = [[1647.5, 1650.9, 'unobserved_end']];
    for (const blank of [{ controls }, { controls: [] }, { modifiers: undefined }, { damage: [] }]) {
      expect(read(blank).target_follow_up).toBeNull();
    }
    const heroes = structuredClone(trace.heroes);
    heroes[slot('sven')].key = 'arc_warden';
    expect(read({ heroes, damage: [hit(1649, 5)] }).target_follow_up).toBeNull();
    const items = structuredClone(trace.items);
    items[slot('axe')].item_helm_of_the_dominator = { held: [[1, 1680]] };
    expect(read({ items, damage: [hit(1649, 5, pa, trace.names.indexOf('npc_dota_beastmaster_boar'))] }).target_follow_up).toBeNull();
  });

  it.each(['casts', 'damage', 'deaths'])('reports an unknown %s stream as a gap', (log) => {
    const r = abilityAudit({ ...trace, [log]: undefined }, { hero, ability: 'primal_roar' }, { hero });
    expect(r).toMatchObject({ error: 'missing_log', gaps: [expect.objectContaining({ topic: log })] });
    expect(r).not.toHaveProperty('casts_total');
  });

  it.each(['x', 'y', 'alive'])('never substitutes adjacent samples for missing %s', (field) => {
    for (const key of ['sven', 'phantom_assassin']) {
      const states = structuredClone(trace.states);
      states[slot(key)][field][1647 - trace.t0] = null;
      const hits = read({ states }).target_follow_up.hits;
      expect(hits.find((h: any) => h.hero === 'sven')).toMatchObject({
        distance_at_cast_sample: null, first_full_second_after: '27:34',
      });
    }
  });
});

describe('facts from the same cast still have to refer to the right period', () => {
  const names = { sven:'斯温', beastmaster:'兽王', skywrath_mage:'天怒法师', phantom_assassin:'幻影刺客' };
  const context = { player_hero:hero, hero_names:names };
  const audit = read();
  const check = (detail:string, row = audit, refs = [ref], meta = context) =>
    verifyReview({ story:[{ title:'动手时机', clock:'27:27', detail, evidence:[{ refs, fact:'出手' }] }] }, [meta, row], []);
  const issues = (r:any) => r.problems.filter((x:any)=>x.kind === 'play');

  it.each([
    ['27:27 斯温在眩晕期间打了 1288 点伤害。','ability_audit',{hero,ability:'primal_roar'}],
    ['27:27 sven 在眩晕期间打了 1288 点伤害。','ability_audit',{hero,ability:'primal_roar'}],
    ['27:27 Sven 在眩晕期间打了 1288 点伤害。','ability_audit',{hero,ability:'primal_roar'}],
    ['27:27 SVEN 在眩晕期间打了 1288 点伤害。','ability_audit',{hero,ability:'primal_roar'}],
    ['27:27 斯温在眩晕期间打了 8704 点伤害。','ability_audit',{hero,ability:'primal_roar'}],
    ['25:05 拆掉夜魇上路二塔。','fight_timeline',{from:1500,to:1545}],
  ])('removes a factual contradiction even after a stubborn chat repair — %s',async(text,name,args)=>{
    let calls=0;
    const complete=async()=>++calls===1?{toolCalls:[{name,args,id:'a1'}]}:{text};
    const out=await runChat({complete,trace,hero,lang:'zh',question:'这波发生了什么？'});
    expect(out).toMatchObject({status:'ok',repair_rounds:1,omitted_unverified:true,
      unverified:expect.arrayContaining([expect.objectContaining({kind:'play'})])});
    expect(out.text).not.toContain(text);
    expect(out.text).not.toContain(text.replace('sven','斯温'));
  });

  it('does not put death-window damage in the stun window and accepts a confirmed minimum', () => {
    const line = '斯温在眩晕期间打了 1288 点伤害。';
    expect(issues(check(line))).toMatchObject([{ where:'story', text:expect.stringContaining('27:34') }]);
    for (const claim of [
      '斯温在幻影刺客眩晕期间打了 1288 点伤害。','斯温在眩晕期间打了 8704 点伤害。',
      ...['sven','Sven','SVEN','sVeN','流浪剑客'].map(name => name+' 在 phantom_assassin 眩晕期间打了 1288 点伤害。'),
    ]) {
      expect(issues(check(claim))).toHaveLength(1);
      const text = '27:27 '+claim;
      expect(issues(verifyReview({verdict:text},[context,audit],[]))).toHaveLength(1);
      expect(verifyText(text,[context,audit],[],{lang:'zh'}).problems).toContainEqual(expect.objectContaining({kind:'play'}));
      for (const verdict of [claim,'27:26 '+claim]) expect(issues(verifyReview({verdict},[context,audit],[]))).toEqual([]);
      const competing = {...audit,ref:'cast:beastmaster:primal_roar:16'};
      expect(issues(verifyReview({verdict:text},[context,audit,competing],[]))).toEqual([]);
    }
    expect(issues(check(line, audit, ['cast:beastmaster:primal_roar:2']))).toEqual([]);
    expect(issues(check(line, {...audit,target_follow_up:null}))).toEqual([]);
    expect(issues(check('如果斯温在眩晕期间打了 1288 点伤害呢？'))).toEqual([]);
    expect(issues(check('斯温在幻刺醒后打了 1288 点伤害。'))).toEqual([]);
    expect(issues(check('斯温在眩晕期间吃了 1288 点伤害。'))).toEqual([]);
    expect(issues(check('幻影刺客在眩晕期间对斯温造成 1288 点伤害。'))).toEqual([]);
    expect(issues(check('phantom_assassin 在眩晕期间对 sven 造成 1288 点伤害。'))).toEqual([]);
    expect(issues(check('sven_storm_bolt 在眩晕期间打了 1288 点伤害。'))).toEqual([]);
    expect(issues(check('Phantom Assassin 在眩晕期间对 SVEN 造成 1288 点伤害。'))).toEqual([]);
    expect(issues(check('cast:sven:1 在眩晕期间打了 1288 点伤害。'))).toEqual([]);
    expect(issues(check('Skywrath Mage 在眩晕期间至少打了 418 点伤害。'))).toEqual([]);
    expect(check('天怒法师在眩晕期间至少打了 418 点伤害。').problems.filter((x:any)=>x.where==='story')).toEqual([]);
    for (const [sven,claim] of [
      ['Sven','Sven dealt 1,288 damage during the stun.'],
      ['Свен','Свен нанёс 1288 урона за стан.'],
      ['Sven','Sven infligió 1288 de daño durante el aturdimiento.'],
    ]) expect(issues(check(claim,audit,[ref],{...context,hero_names:{...names,sven}}))).toHaveLength(1);
  });

  it('checks a named tower against its own faction only at the cited second', () => {
    const row = read({}, 'timeline:1500-1545');
    const bad = '25:05 拆掉夜魇上路二塔。';
    expect(issues(check(bad,row,[row.ref]))).toMatchObject([{where:'story',text:expect.stringContaining('lost by enemy')}]);
    expect(issues(verifyReview({verdict:bad},[context,row],[]))).toHaveLength(1);
    expect(issues(check('25:05 we took the Dire top tier 2 tower.',row,[row.ref]))).toHaveLength(1);
    expect(issues(check('25:05 夜魇上路二塔掉了。',row,[row.ref]))).toHaveLength(1);
    for (const line of ['25:05 夜魇上路二塔还在。','25:05 守住夜魇上路二塔。','25:05 We still had the Dire top tier 2 tower.']) {
      expect(issues(check(line,row,[row.ref]))).toEqual([]);
    }
    for (const line of ['25:05 拆掉天辉上路二塔。','25:05 夜魇拿下上路二塔。','25:05 如果夜魇上路二塔掉了，就撤。','25:06 夜魇上路二塔掉了。']) {
      expect(issues(check(line,row,[row.ref]))).toEqual([]);
    }
    expect(issues(check(bad,row,['timeline:1501-1545']))).toEqual([]);
    expect(issues(check(bad,{ ...row,events:undefined },[row.ref]))).toEqual([]);
    const event = row.events.find((e:any)=>e.kind==='building');
    expect(issues(check(bad,{...row,events:[event,{...event,building:'badguys_tower2_top'}]},[row.ref]))).toEqual([]);
  });
});
