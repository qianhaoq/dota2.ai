import { it, expect, describe } from 'vitest';
import { prepare, renderSheet, score } from '../../scripts/eval-coach-blind.mjs';

const decision={status:'ok',checks:[true,true,true],evidence:'27:21 TP starts'};
const fact={status:'ok',checks:[true],evidence:'27:27.4'};
const gap={status:'ok',checks:[true,true],evidence:'scoreboard'};
const unsupported={status:'unsupported',evidence:'no vision'};
const ballot=(run:string,reader:number,marks:unknown)=>({run,reader,marks});

describe('blind two-reader development evaluation',()=>{
  it('hides condition names and private assignment, reverses answers for the second reader and treats markup only as text',()=>{
    const {sheets,key}=prepare({D01:['</script><script>alert(1)</script>']},{D01:['watch']},()=>1);
    expect(sheets[0].cases[0].answers?.[0]).toStrictEqual(['watch']);
    expect(sheets[1].cases[0].answers?.[1]).toStrictEqual(['watch']);
    expect(sheets[0].cases[0]).not.toHaveProperty('offset');
    expect(key.cases.D01).not.toHaveProperty('answers');
    expect(renderSheet(sheets[0])).not.toContain('</script><script>alert');
    expect(()=>prepare({D04:['just one answer']},{})).toThrow(/per turn/);
    expect(()=>prepare({D02:[{account_id:2}]},{})).toThrow();
    expect(()=>prepare({D88:[]},{})).toThrow();
  });
  it('averages once per match, keeps no-answer separate from untested, and keeps simulated cases out of the real-game score',()=>{
    const first={D01:['a'],D12:['b'],D15:'failed',D16:['m'],D17:['c']};
    const second={D01:['x'],D12:['y'],D15:['z'],D16:['n']};
    const {key}=prepare(first,second,()=>0);
    const results=score(key,ballot(key.run,1,{
      D01:{A:decision,B:unsupported},D12:{A:fact,B:fact},D15:{B:gap},D16:{A:fact,B:unsupported},
    }),ballot(key.run,2,{
      D01:{B:decision,A:unsupported},D12:{B:fact,A:fact},D15:{A:gap},D16:{B:fact,A:unsupported},
    }));
    expect(results.meanByMatch).toEqual([.5,.75]);
    expect(results.unpaired).toContain('D17');
    expect(results.failedRequests).toEqual([['D15'],[]]);
    expect(results.realMatches).toBe(2);
    expect(results.rows[0].marks?.[1][0]).toEqual({status:'unsupported',score:0});
  });
  it('withholds totals on missing marks or equal totals with different reasons, and rejects mixed sessions',()=>{
    const {key}=prepare({D01:['a']},{D01:['b']},()=>1);
    const a=ballot(key.run,1,{D01:{A:decision,B:{...decision,checks:[false,true,true]}}});
    const b=ballot(key.run,2,{D01:{B:decision,A:{...decision,checks:[true,true,false]}}});
    expect(score(key,a,b)).toMatchObject({pending:['D01'],meanByMatch:null});
    expect(score(key,a,ballot(key.run,2,{}))).toMatchObject({pending:['D01'],meanByMatch:null});
    expect(()=>score(key,a,a)).toThrow(/distinct/);
    expect(()=>score(key,a,{...b,run:'another'})).toThrow(/Mixed/);
  });
});
