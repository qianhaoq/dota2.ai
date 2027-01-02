import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { playbackOf } from '../../lib/agent/playback.js';
import { loggedSpells } from './loggedSpells';
import type { Playback } from './playback';

const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync('packages/review-engine/test/fixtures/trace-9091400302.json.gz')).toString()));
const hero='tidehunter';
const b=playbackOf(trace,hero,'zh') as Playback;
const i=b.heroes.findIndex(u=>u.hero===hero);
const mine=(change:Partial<Playback['heroes'][number]>)=>({...b,heroes:b.heroes.map((u,j)=>j===i?{...u,...change}:u)});
const checks=(source=trace)=>resolveRef(source,'audit:tidehunter:kraken_shell',{hero,lang:'zh'})?.record;

describe('ability charts use the selected seat and only recorded actions',()=>{
  it('binds the skill and the death clocks to distinct sources, without losing a fraction or target',()=>{
    const shell=loggedSpells(b,i).find(g=>g.key==='tidehunter_kraken_shell')!;
    expect(shell.audit).toBe('audit:tidehunter:kraken_shell');
    expect(shell.events.map(e=>e.t)).toEqual([366,667.1,886.4,1165.6,1435.9]);
    expect(loggedSpells(b,5).find(g=>g.key==='ursa_overpower')?.events).toHaveLength(176);
    const deaths=checks().deaths_with_it_ready_and_not_cast;
    expect(deaths.map((d:any)=>d.t)).toEqual([492.8,1111.4,1344.9,1533,1954.1,2234.2,2406.5,2720.3]);
    for(const d of deaths) {
      const e=b.events.filter(x=>x.t===d.t&&x.kind==='death'&&x.cite===d.ref);
      expect(e).toHaveLength(1);
      expect(e[0].target).toBe(i);
      expect(e[0].row).toBe(d.row);
    }
    for(const [seat,u] of b.heroes.entries())for(const g of loggedSpells(b,seat)){
      expect(g.events.every(e=>e.actor===seat&&e.kind==='cast'&&e.key===g.key)).toBe(true);
      if(g.audit)expect(resolveRef(trace,g.audit,{hero,lang:'zh'})?.record?.ability).toBe(g.key);
      expect(u.abilities?.some(a=>a.key===g.key)).toBe(true);
    }
  });
  it('does not derive a cast or an unused window from missing data',()=>{
    const a=structuredClone(trace);
    delete a.abilities[i].tidehunter_kraken_shell.cd;
    expect(checks(a).deaths_with_it_ready_and_not_cast_total).toBeNull();
    expect(checks(a).deaths_with_it_ready_and_not_cast).toBeNull();
    expect(checks({...trace,casts:undefined})).toBeUndefined();
    for(const board of [mine({singleBody:undefined}),mine({abilities:null}),{...b,heroes:[...b.heroes,b.heroes[i]]},
      {...b,events:b.events.filter(e=>e.kind!=='cast')},{...b,events:[...b.events,b.events.find(e=>e.actor===i&&e.kind==='cast')!]}]){
      expect(loggedSpells(board,i)).toEqual([]);
    }
    for(const board of [{...b,from:60},{...b,facts:null},{...b,end:'last_sample' as const},
      {...b,events:b.events.map(e=>({...e,cite:undefined}))}]){
      const spells=loggedSpells(board as Playback,i);
      expect(spells.length).toBeGreaterThan(0);
      expect(spells.every(s=>!s.audit)).toBe(true);
    }
  });
});
