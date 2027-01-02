import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { playbackOf } from '../../lib/agent/playback.js';
import { attackAnswers } from '../studio/attackAnswers';
import { explainItem } from '../studio/answerCopy';
import type { Playback } from '../studio/playback';

const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync('packages/review-engine/test/fixtures/trace-9091400302.json.gz')).toString()));
const hero='tidehunter';
const b=playbackOf(trace,hero,'zh') as Playback;
const record=(lang='zh')=>({status:'ok',...resolveRef(trace,'build:'+hero,{hero,lang,includeGaps:true})}) as any;
const zh=record();
const rows=(data=zh,board=b)=>attackAnswers(board,data);
const find=(id:string,data=zh,board=b)=>rows(data,board)[0].options.find(x=>x.id===id)!;
const blank=(change:(s:any)=>void)=>{const data=structuredClone(zh);change(data);return data;};
const killer=(s:any)=>s.record.answers_to_top_killers.find((k:any)=>k.killer==='ursa');
const me=b.heroes.findIndex(h=>h.side==='me');
const withMe=(edit:Partial<Playback['heroes'][number]>)=>({...b,heroes:b.heroes.map((h,i)=>i===me?{...h,...edit}:h)});

describe('the defensive options come from a particular fight and the patch of this game',()=>{
  it('keeps all three alternatives even without an item finding from the model',()=>{
    expect(rows().map(x=>[x.enemy,x.count,x.patch])).toEqual([['ursa',8,'7.41f']]);
    expect(rows()[0].options.map(x=>[x.id,x.gold,x.duration])).toEqual([
      ['ghost',1500,4],['cyclone',2600,2.5],['heavens_halberd',3300,3.5],
    ]);
    const a=find('cyclone');
    expect(a.first).toBeNull();
    expect(a.dispel).toBe('超强力量');
    expect(a.windows.map(w=>[w.cast?.t,w.death.t])).toEqual([
      [363.9,367.9],[481,492.8],[1339,1344.9],[1525.2,1533],
      [1952,1954.1],[2230.1,2234.2],[2391.9,2406.5],[2714.8,2720.3],
    ]);
    expect(explainItem(find('heavens_halberd'),'zh')).toContain('「激怒」能解缴械');
    expect(explainItem(find('ghost'),'zh')).toContain('怒意狂击');
  });
  it('separates the order, first usable slot, activations and cooldown from time to kill',()=>{
    const a=find('ghost',blank(s=>{
      const ghost=killer(s).items_acting_on_their_damage.stop_it[0];
      ghost.their_kills_that_took_no_longer=1;
      s.record.my_big_items_in_order.find((i:any)=>i.item==='ghost').first_purchased='25:00';
    }));
    expect(a.first).toBe(2506.8);
    expect(a.windows.filter(w=>w.death.t<a.first!)).toHaveLength(7);
    expect(a.uses.map(e=>e.t)).toEqual([2529.1,2574,2608.2,2634,2700.1]);
    expect(a.windows.filter(w=>w.cooling!==undefined)).toMatchObject([
      {death:{t:2720.3,ref:'log:death:110'},prior:{t:2700.1,ref:'log:item_use:1593'},cooling:2},
    ]);
  });
  it('compares full prices at each verified delivery, without claiming a purchase was possible',()=>{
    const steps=rows()[0].milestones;
    expect(steps.map(x=>[x.id,x.before])).toEqual([
      ['mage_slayer',2],['consecrated_wraps',2],['blink',4],['lotus_orb',5],['ghost',7],
    ]);
    expect(steps[1]).toMatchObject({at:1284.9,gold:2600});
    expect(steps[1].gold).toBe(find('cyclone').gold);
    expect(steps[2].at).toBe(1771.9);
    expect(steps[4].at).toBe(2506.8);
    expect(rows(zh,{...b,from:1})[0].milestones).toEqual([]);
    expect(rows(zh,{...b,facts:undefined})[0].milestones).toEqual([]);
    expect(rows(zh,withMe({items:null}))[0].milestones).toEqual([]);
    for(const change of [{cost:0},{cost:null},{first_held:'29:20'},{first_held:null},{consumed_on_pickup:true}]){
      const data=blank(s=>Object.assign(s.record.my_big_items_in_order.find((i:any)=>i.item==='blink'),change));
      expect(rows(data)[0].milestones.map(i=>i.id)).not.toContain('blink');
    }
    const tie={...b,events:b.events.map(e=>e.ref==='log:death:59'?{...e,t:1771.9}:e)};
    expect(rows(zh,tie)[0].milestones.map(i=>i.id)).not.toContain('blink');
    expect(rows(blank(s=>{s.record.my_big_items_in_order=null}))[0].milestones).toEqual([]);
  });
  it('does not fill missing holdings, cooldowns, casts or dispels',()=>{
    const a=find('ghost',zh,withMe({items:null}));
    expect(a.first).toBeNull();
    expect(a.windows.some(w=>w.cooling!==undefined)).toBe(false);
    const gear=b.heroes[me].items!.map(i=>({...i,cd:null}));
    expect(find('ghost',zh,withMe({items:gear})).windows.at(-1)?.cooling).toBeUndefined();
    expect(find('ghost',blank(s=>{killer(s).items_acting_on_their_damage.stop_it[0].player_first_held=null;})).first).toBeNull();
    // The fifth 15 s window has two casts. Removing just the later one
    // still leaves an observed cast, so both rows must be absent to lose that window.
    const withoutLast={...b,events:b.events.filter(e=>e.t!==1952)};
    expect(find('cyclone',zh,withoutLast).windows[4].cast?.t).toBe(1941.9);
    for (const board of [{...b,gaps:['casts']},{...b,events:withoutLast.events.filter(e=>e.t!==1941.9)}]) {
      expect(find('cyclone',zh,board).dispel).toBeUndefined();
    }
    const noRemovals=blank(s=>{killer(s).items_acting_on_their_damage.stop_it[1].their_effects_it_removes=null;});
    expect(find('cyclone',noRemovals).dispel).toBeUndefined();
    const otherSide=blank(s=>{killer(s).their_abilities.find((a:any)=>a.ability==='ursa_overpower').observed_on='enemy_heroes';});
    expect(find('cyclone',otherSide).dispel).toBeUndefined();
    const otherTarget={...b,events:b.events.map(e=>e.ref==='log:cast:144'?{...e,target:me}:e)};
    expect(find('cyclone',zh,otherTarget).dispel).toBeUndefined();
    const noWiki=blank(s=>{killer(s).wiki_mechanics={};killer(s).items_acting_on_their_damage.stop_it[1].dispellable_enemy_buffs=null;});
    expect(find('heavens_halberd',noWiki).strong).toBeUndefined();
    expect(find('cyclone',noWiki).dispel).toBeUndefined();
  });
  it('hides answers for a patch fallback, another seat, a lost death or a different damage source',()=>{
    for (const data of [
      blank(s=>{s.record.hero='pudge';}),blank(s=>{s.ref='build:pudge';}),blank(s=>{delete s.gaps;}),
      blank(s=>{s.gaps.push({topic:'killer_ability_data_of_this_game_patch'});}),
      blank(s=>{s.gaps.push({topic:'item_and_ability_data_of_this_game_patch'});}),
      blank(s=>{killer(s).items_acting_on_their_damage.against_their='abilities';}),
      blank(s=>{killer(s).items_acting_on_their_damage.stop_it=null;}),
    ])expect(rows(data)).toEqual([]);
    expect(rows(zh,{...b,gaps:['deaths']})).toEqual([]);
    expect(rows(zh,withMe({singleBody:undefined}))).toEqual([]);
    expect(rows(zh,{...b,heroes:b.heroes.map(h=>h.hero==='ursa'?{...h,singleBody:undefined}:h)})).toEqual([]);
    expect(rows(zh,{...b,events:b.events.filter(e=>e.t!==2720.3)})).toEqual([]);
    expect(rows(zh,{...b,heroes:b.heroes.map(h=>h.hero==='ursa'?{...h,side:'ally'}:h)})).toEqual([]);
  });
  it.each(['en','ru','es'] as const)('uses the same recorded casts when read in %s',lang=>{
    const a=find('cyclone',record(lang),playbackOf(trace,hero,lang) as Playback);
    expect(a.dispel).toBeTruthy();
    expect(a.windows.filter(w=>w.cast)).toHaveLength(8);
    expect(explainItem(a,lang)).toContain(a.dispel);
    expect(explainItem(a,lang)).not.toContain('超强力量');
  });
});
