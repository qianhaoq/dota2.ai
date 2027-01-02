import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import { playbackOf } from '../../lib/agent/playback.js';
import { packPlayback,unpackPlayback } from '../../lib/agent/playbackColumns.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';

const bytes=(x:unknown)=>gzipSync(JSON.stringify(x),{level:2}).length;
const serialize=(x:unknown)=>JSON.parse(JSON.stringify(x));
describe('lossless web replay',()=>{
  it.each([
    ['9091400302','tidehunter'],['9100904020','beastmaster'],['9184670298','beastmaster'],
  ])('retains every row, gap, amount, source, name and event on %s', (id,hero)=>{
    const base=id==='9184670298'?'evals/coach':'packages/review-engine/test/fixtures';
    const source=linkHeroNames(JSON.parse(gunzipSync(readFileSync(base+'/trace-'+id+'.json.gz')).toString()));
    const board=serialize(playbackOf(source,hero,'zh'));
    const raw=JSON.stringify(board);
    const pack=packPlayback(board);
    expect(pack.wire).toBe('columns1');
    expect(bytes(pack)).toBeLessThan(bytes(board));
    expect(JSON.stringify(board)).toBe(raw);
    expect(unpackPlayback(serialize(pack))).toEqual(board);
  });
  const samples=[[13,-90,1,null,125,55,2],null,[11,0,null,0,null,null,3],[11,0,0,0,0,0,3]];
  const input={from:0,to:3.5,heroes:[{samples}],facts:{
    hits:[[-2,null,1,null,5,4],[0,0,1,'item_urn_of_shadows',43,2],[0,0,1,null,0,3]]}};
  it('keeps an ordinary board readable on either side of an upgrade',()=>{
    expect(unpackPlayback(input)).toBe(input);
    expect(unpackPlayback(packPlayback(input))).toEqual(input);
    const fractional=structuredClone(input);
    fractional.heroes[0].samples[0]![1]=1.125;
    expect(packPlayback(fractional)).toBe(fractional);
    expect(unpackPlayback(packPlayback({...input,facts:{hits:null}}))).toEqual({...input,facts:{hits:null}});
  });
  it('rejects truncation, invalid keys, bogus rows and unknown formats',()=>{
    const x=()=>serialize(packPlayback(input));
    const a=x();a.heroes[0].samples[0].pop();
    const b=x();b.heroes[0].samples[0][1]=3;
    const c=x();c.facts.hits[1][0]=25;
    const d=x();d.facts.hits[3][0]='unexpected string';
    const e=x();e.facts.hits[0][2]=-9;
    const f=x();f.facts.hits[4].pop();
    for(const bad of [a,b,c,d,e,f,{...x(),wire:'other'},{...x(),to:1000000}])
      expect(()=>unpackPlayback(bad)).toThrow('invalid_playback_columns');
  });
});
