import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { reviewToolkit, verifyReview } from '../../lib/agent/deepReview.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { afterLastCast, chargeCooldowns } from '../../packages/review-engine/src/trace/tools/deaths/resources.js';

const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url)
)).toString()));
const hero='beastmaster',seat=trace.heroes.findIndex((h:any)=>h.key===hero);
const ref='death:'+hero+':4',wand='item_magic_wand';
const axes='beastmaster_wild_axes',boar='beastmaster_summon_razorback';
const recordedUse=trace.item_uses.find((u:number[])=>u[3]===14652);

// The old recording has an actual Wand use at 8:21.3 before this death,
// but no charge or cost series. Add separate synthetic series only to a copy.
function sample() {
  const t=structuredClone(trace);
  t.item_charges=t.heroes.map(()=>({}));
  t.item_charges[seat][wand]=[[495,1],[501.3,0],[505,5]];
  for(const ability of [axes,boar]) {
    const e=t.abilities[seat][ability];
    e.costs=[[e.levels[0][0],e.mana]];
  }
  const s=t.states[seat];
  s.mana_peak=[...s.mana];
  for (let i=498;i<=506;i++) {
    s.mana[i]=60;
    s.mana_peak[i]=i===501 ? 64 : 61;
  }
  return t;
}
function records(t:any) {
  const kit=reviewToolkit({trace:t,hero,lang:'zh'})!;
  const read=(args={})=>kit.runTool('death_context',{hero,...args}) as any;
  const full=read({index:4}), summary=read();
  return {kit, full, summary, detail:full.deaths[0],
    brief:summary.deaths.find((d:any)=>d.ref===ref), source:resolveRef(t,ref,{hero,lang:'zh'})?.record};
}
const t=sample(), out=records(t);

describe('resources in the same life at a cited death',()=>{
  it('relates charged items and spell costs to the time sampled, in both tool modes and recomputed evidence',()=>{
    expect(recordedUse?.[0]).toBe(501.3);
    for (const row of [out.detail,out.brief,out.source]) {
      expect(row.ref).toBe(ref);
      expect(row.charge_item_cooldowns).toEqual([{item:'magic_wand',charges:5,cooldown_from:'8:21',
        cooldown_left_at_death:9,last_use_in_window:'8:21'}]);
      expect(row.after_last_cast).toEqual({ability:boar,clock:'8:16',mana_cost:60,
        first_sample:'8:18',last_sample:'8:26',last_mana:60,peak_sampled_mana:64,
        costs_above_sampled_mana:[{ability:axes,min_mana_cost:65,cooldown_left_at_last_sample:0}]});
    }
    const old=records(trace);
    for(const row of [old.detail,old.brief,old.source]) {
      expect(row.charge_item_cooldowns).toBeUndefined();
      expect(row.after_last_cast).toBeUndefined();
    }
  });

  it('requires a complete post-cast bucket, a positive current cost and an unambiguous live body',()=>{
    const cast=trace.casts.find((c:number[])=>c[4]===14545);
    const read=(copy:any,casts=[cast],end=507.3)=>afterLastCast(copy,seat,end,casts,[{ability:axes}],new Set());
    expect(read(t)).toEqual(out.detail.after_last_cast);
    expect(read(t,[cast,cast])).toBeNull();
    expect(read(t,[cast],498.4)).toBeNull();
    expect(read(t,[cast],498.5)?.last_sample).toBe('8:18');
    expect(afterLastCast(t,seat,507.3,[cast],[{ability:axes}],new Set([axes]))).toBeNull();
    for(const change of [
      (x:any)=>delete x.states[seat].mana_peak,
      (x:any)=>x.states[seat].mana_peak[499]=null,
      (x:any)=>x.states[seat].mana_peak[500]=59,
      (x:any)=>x.states[seat].mana_peak[505]=65,
      (x:any)=>x.states[seat].mana[503]=null,
      (x:any)=>x.states[seat].alive[506]=0,
      (x:any)=>delete x.abilities[seat][axes].costs,
      (x:any)=>delete x.abilities[seat][boar].costs,
      (x:any)=>delete x.abilities[seat][axes].levels,
      (x:any)=>x.abilities[seat][axes].costs=[[501,65]],
      (x:any)=>x.abilities[seat][axes].levels.push([500,0],[502,2]),
      (x:any)=>x.abilities[seat][axes].levels.push([496,0],[497,2]),
      (x:any)=>x.abilities[seat][axes].costs.push([501,60]),
      (x:any)=>x.heroes[seat].key='meepo',
    ]) {
      const copy=structuredClone(t);
      change(copy);
      expect(read(copy),change.toString()).toBeNull();
    }
    const noTimer=structuredClone(t);
    delete noTimer.abilities[seat][axes].cd;
    expect(read(noTimer)?.costs_above_sampled_mana[0].cooldown_left_at_last_sample).toBeNull();
  });

  it('cannot turn a cooldown into a logged use or transfer an earlier copy’s timer',()=>{
    const read=(copy:any, uses:any=out.detail.my_item_uses)=>
      chargeCooldowns(copy,seat,507.3,out.detail.charge_items_at_death,uses);
    expect(read(t,null)?.[0].last_use_in_window).toBeNull();
    expect(read(t,[])?.[0].last_use_in_window).toBeNull();
    expect(read(t,[{item:'magic_stick',dt:-6}])?.[0].last_use_in_window).toBeNull();
    for(const change of [
      (x:any)=>delete x.items[seat][wand].cd,
      (x:any)=>x.items[seat][wand].cd=[[501.3,516.5]],
      (x:any)=>x.items[seat][wand].cd=[[501.3,516.5,5]],
      (x:any)=>x.items[seat][wand].cd=[[501.3,507.3,15]],
      (x:any)=>x.items[seat][wand].cd.push([503,520,17]),
      (x:any)=>x.items[seat][wand].held=[[0,502],[504,521]],
      (x:any)=>x.item_charges[seat][wand]=[[507.4,5]],
      (x:any)=>x.heroes[seat].key='arc_warden',
    ]) {
      const copy=structuredClone(t);
      change(copy);
      expect(read(copy),change.toString()).toBeNull();
    }
    const missing=structuredClone(t);
    delete missing.item_uses;
    expect(records(missing).detail.charge_item_cooldowns[0].last_use_in_window).toBeNull();
  });
  it('orders tied item uses by the original log row before assigning them to a death',()=>{
    const copy=structuredClone(t);
    const death=copy.deaths.find((d:number[])=>d[0]===507.3 && d[1]===recordedUse[1]);
    const same=[death[0],recordedUse[1],recordedUse[2],death[3]+1];
    copy.item_uses.push(same);
    // Reports are memoized by immutable trace identity.
    const use=()=>records(structuredClone(copy)).detail.charge_item_cooldowns[0].last_use_in_window;
    expect(use()).toBe('8:21');
    copy.item_uses=[same];
    expect(use()).toBeNull();
    same[3]=death[3]-1;
    expect(use()).toBe('8:27');
    death[3]=null;
    expect(use()).toBeNull();
  });
});

describe('cited item cooldowns can correct a claim without assigning blame',()=>{
  const claim='8:27 接战到死，战鹰已好、魔杖有 5 层却没用，结果被击杀';
  const check=(why:string,source:any=out.full,key=ref,heroKit=out.kit) => {
    const finding={title:'团战',claim:'先倒下了。',evidence:[{refs:[key],fact:'双方交战。'}],
      actions:[{when:'接团前',do:'先看蓝量。',why}]};
    return verifyReview({findings:[finding]},[heroKit.context,source],[],{lang:'zh'})
      .problems.filter((p:any)=>p.kind==='play');
  };
  it('returns the timer and the actual use for repair, including in the compact tool result',()=>{
    for (const row of [out.full,out.summary]) {
      const errors=check(claim,row);
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({where:'finding_action',item:0});
      expect(errors[0].text).toContain('magic_wand');
      expect(errors[0].text).toContain('8:21');
      expect(errors[0].text).toContain('9s');
      for (const text of ['08:27 魔杖可用','8:27 Magic Wand was ready.','8:27 твоя Magic Wand была готова','8:27 tu varita mágica estaba lista']) {
        expect(check(text,row),text).toHaveLength(1);
      }
    }
  });
  it('keeps another actor, item or time separate and preserves negatives, questions and literal observations',()=>{
    for(const text of [
      '8:27 斯温的魔杖有 5 层却没用。','8:27 斯温的魔杖已转好。','8:27 魔棒有 5 层却没用。',
      '8:27 魔杖有 5 层。','8:27 魔杖有5层却没用上，冷却还没好。','8:27 魔杖有5层却没用，还差9秒。',
      '8:21 按过魔杖，到 8:27 还有五层。','8:27 魔杖有5层但没再按。','8:27 不是魔杖可用，而是还在冷却。',
      '8:27 不代表魔杖可用。','8:27 要等魔杖转好再打。','8:27 魔杖可用？','8:27 如果魔杖可用，就先按。',
      '8:27 You died before Magic Wand was ready.','8:27 Magic Wand was not ready.',
      '8:27 Magic Wand была не готова.','8:27 la varita mágica no estaba lista.',
      '8:26 魔杖可用。','8:27 魔杖有 6 层却没用。','8:27 前魔杖已转好。',
    ]) expect(check(text),text).toEqual([]);
    expect(check(claim,out.full,'death:beastmaster:3')).toEqual([]);
    expect(check(claim,records(trace).full)).toEqual([]);
    const other=structuredClone(out.full);
    other.deaths[0].ref='death:sven:4';
    expect(check(claim,other,'death:sven:4')).toEqual([]);
    const noLog=structuredClone(out.full);
    noLog.deaths[0].charge_item_cooldowns[0].last_use_in_window=null;
    expect(check(claim,noLog)).toEqual([]);
    expect(check('8:27 魔杖可以按',noLog)).toHaveLength(1);
    const tied=structuredClone(out.full);
    Object.assign(tied.deaths[0].charge_item_cooldowns[0],{cooldown_from:'8:27',last_use_in_window:'8:27'});
    expect(check('8:27 魔杖可用，按掉后才进入冷却。',tied)).toEqual([]);
  });
});
