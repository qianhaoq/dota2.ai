import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { reviewToolkit, verifyReview } from '../../lib/agent/deepReview.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { EvidenceRecordView } from '../agent/EvidenceCard';

const hero='tidehunter',file='packages/review-engine/test/fixtures/trace-9091400302.json.gz';
const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(file)).toString()));
function evidence(t:any=trace,lang='zh') {
  // Stored records are memoized by trace. Keep destructive missing-data
  // probes isolated from the original record used in the language cases.
  return structuredClone(resolveRef(t,'build:'+hero,{hero,lang})) as any;
}
const item=(row:any,id='ghost')=>row.my_big_items_in_order.find((i:any)=>i.item===id);
const before=(row:any,id='ghost')=>item(row,id)?.killed_by_before_first_held;
const worded='Move: buy the anti-Ursa button (a Ghost Scepter–type physical answer) before your third big item, not at 41:46 after eight deaths to him.';

describe('connect inventory delivery to the hero responsible for each death',()=>{
  it('reads the same per-killer counts from brief, full and reopened records',async()=>{
    const kit=reviewToolkit({trace,hero,lang:'zh'})!;
    const normal:any=await kit.runTool('item_analysis',{hero});
    const killer:any=await kit.runTool('item_analysis',{hero,mode:'killer_detail',killer:'ursa'});
    for(const row of [normal.build,killer,evidence().record]){
      expect(row.killed_by.ursa).toBe(8);
      expect(['mage_slayer','consecrated_wraps','blink','lotus_orb','ghost'].map(i=>before(row,i).ursa))
        .toEqual([2,2,4,5,7]);
      expect(before(row)).toEqual({ursa:7,hoodwink:2,skywrath_mage:1,dawnbreaker:1});
      expect(before(row,'mage_slayer').skywrath_mage).toBe(0);
      expect(before(row,'aghanims_shard')).toBeUndefined();
    }
  });
  it('uses only a recorded slot and a complete unambiguous set of deaths, preserving same-clock ties',()=>{
    const copy=structuredClone(trace);
    copy.items[0].item_ghost.held[0][0]=2406.5;
    const tied=before(evidence(copy).record);
    expect(tied.ursa).toBeUndefined();
    expect(tied.hoodwink).toBe(2);
    const earlier=structuredClone(trace);
    earlier.items[0].item_ghost.held[0][0]=2406.4;
    expect(before(evidence(earlier).record).ursa).toBe(6);
    expect(before(evidence({...trace,purchases:null}).record).ursa).toBe(7);
    expect(before(evidence({...trace,items:null}).record)).toBeUndefined();
    expect(before(evidence({...trace,deaths:null}).record)).toBeUndefined();
  });
  it('renders only proved counts in the replay record, retaining older evidence without a split',()=>{
    const data=evidence();
    const markup=()=>renderToStaticMarkup(<EvidenceRecordView data={data} lang="zh"/>);
    expect(markup()).toContain('熊战士 · 到手前被击杀次数 / 该对手全局击杀你的次数 7/8');
    delete item(data.record).killed_by_before_first_held;
    expect(markup()).not.toContain('7/8');
    for (const i of data.record.my_big_items_in_order)delete i.killed_by_before_first_held;
    expect(markup()).not.toContain('到手前被击杀次数');
  });
});

const check=(lang:string,text:string,edit:(data:any)=>any=x=>x)=>{
  const kit=reviewToolkit({trace,hero,lang})!;
  const data=edit(evidence(trace,lang).record);
  const result=verifyReview({verdict:text,findings:[]},[kit.context,data].filter(Boolean));
  return result.problems.filter((p:any)=>p.kind==='play');
};
describe('the verifier only contradicts impossible counts the model could check',()=>{
  it.each([
    ['zh','绿杖到手前，你已经被熊战士击杀八次。'],
    ['zh','幽魂权杖到手前，熊战士击杀了你8次。'],
    ['en','Before Ghost Scepter arrived, Ursa killed you 8 times.'],
    ['en',worded],
    ['ru','До получения Ghost Scepter Ursa убил тебя 8 раз.'],
    ['es','Antes de recibir Ghost Scepter, Ursa te mató 8 veces.'],
  ])('keeps total kills apart from deaths before the item in %s', (lang,text)=>{
    expect(check(lang,text)).toContainEqual(expect.objectContaining({where:'verdict',text:expect.stringMatching(/records 7 of 8 deaths to ursa/)}));
  });
  it('does not invent a cross-check from raw totals or another player',()=>{
    for(const edit of [()=>null,(b:any)=>({...b,hero:'pudge'}),(b:any)=>({...b,ref:'build:pudge'}),
      (b:any)=>({...b,killed_by:null}),(b:any)=>({...b,my_big_items_in_order:[]}),
      (b:any)=>{delete item(b).killed_by_before_first_held;return b;},
      (b:any)=>{before(b).ursa=null;return b;}]){
      expect(check('en',worded,edit)).toEqual([]);
    }
    for(const line of [worded.replace('eight','seven'),worded.replace('41:46','40:10'),
      'Ursa killed you 8 times. You received Ghost Scepter at 41:46.',
      'Before Pudge got Ghost Scepter, Ursa killed you 8 times.',
      'If Ursa killed you 8 times, would you buy Ghost Scepter?',
      'Ghost Scepter was bought after 8 deaths to Ursa.']){
      expect(check('en',line)).toEqual([]);
    }
    expect(check('zh','幽魂权杖到手前，你已经被熊战士击杀7次。')).toEqual([]);
  });
});
