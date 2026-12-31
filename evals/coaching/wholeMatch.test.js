import {describe,expect,it} from 'vitest';
import {JSDOM} from 'jsdom';
import {auditSplits,matchReader,prepareMatches,roster,scoreMatches} from './wholeMatch.mjs';

const game={match_id:9100904020,source:'demo',hero:'beastmaster',lang:'zh',question:null};
const games={split:'development',games:[game]};
const a={[game.match_id]:{...game,verdict:'塔已拆完。',prompt_version:'secret',internal:'private byte'}};
const b={[game.match_id]:{...game,verdict:'跟着输出位。'}};
const make=(left=a,right=b)=>prepareMatches(games,left,right,()=>0);
const rate=(n,errors=[])=>({marks:new Array(5).fill(n),errors,reason:'25:06 斯温位置'});
function ballot(sheet,choice,first,second){
  const {version,reader,run,cases:[{panel}]}=sheet;
  return {version,reader,run,marks:{[panel]:{reference:'推塔后先退。',ratings:[first,second],choice,basis:'只剩兽王。'}}};
}
function filled(split,start) {
  const template=roster(split);
  return {split,games:template.games.map((g,i)=>({...g,match_id:start+i,source:'group-'+(start+i),hero:'axe',lang:'zh'}))};
}

describe('independence and uncertainty for the confirmatory set',()=>{
  it('detects cross-split leakage even through a different game ID or a renamed seat',()=>{
    const pilot=filled('pilot',101),holdout=filled('holdout',201);
    expect(auditSplits(pilot,holdout,games)).toEqual({pilot:20,holdout:100,development:1,independentSources:121});
    const replace=patch=>({...holdout,games:[{...holdout.games[0],...patch},...holdout.games.slice(1)]});
    expect(()=>auditSplits(pilot,replace({source:' GROUP-101 '}))).toThrow(/source group/);
    expect(()=>auditSplits(pilot,replace({match_id:'101',hero:'sven'}))).toThrow(/independent/);
    expect(()=>auditSplits(pilot,replace({source:'demo'}),games)).toThrow(/source group/);
    expect(()=>auditSplits(pilot,replace({match_id:9077301945}))).toThrow(/Public/);
    expect(()=>auditSplits(pilot,replace({match_id:9094562824}))).toThrow(/Public/);
    expect(()=>auditSplits(pilot,replace({phase:'quiet'}))).toThrow(/Unbalanced/);
    expect(()=>auditSplits(pilot,roster('holdout'))).toThrow(/Missing game/);
  });
  it('resamples the paired preference within each stratum and retains ties in the denominator',()=>{
    const set=filled('holdout',201);
    const run=Object.fromEntries(set.games.map(g=>[g.match_id,{...g,verdict:'先退'}]));
    const {key,sheets:[x,y]}=prepareMatches(set,run,run,()=>0);
    const votes=(sheet,choice)=>({
      ...sheet,marks:Object.fromEntries(sheet.cases.map(({panel},i)=>[panel,{
        reference:'先退',basis:'以存活队友为准',ratings:[rate(1),rate(1)],choice:i===0 ? choice:'tie',
      }])),
    });
    // Only one cell varies. One win in five, sampled five times, has
    // binomial tails at 0 and 3, divided by 100 games (not by five).
    const positive=scoreMatches(key,votes(x,'B'),votes(y,'A'));
    expect(positive.overall).toMatchObject({net:.01,net95:{strata:20,variableStrata:1,lower:0,upper:.03}});
    const negative=scoreMatches(key,votes(x,'A'),votes(y,'B'));
    expect(negative.overall).toMatchObject({net:-.01,net95:{lower:-.03,upper:0}});
    const same=scoreMatches(key,votes(x,'tie'),votes(y,'tie'));
    expect(same.overall.net95).toMatchObject({lower:null,upper:null,variableStrata:0});
    expect(scoreMatches(key,votes(x,'B'),votes(y,'B')).overall).toBeNull();
  });
});

describe('a full review without a question',()=>{
  it('treats each independent game as one ballot and keeps known games out of a holdout',()=>{
    expect(roster('pilot').games).toHaveLength(20);
    expect(roster('holdout').games).toHaveLength(100);
    for(const extra of [{...game,lang:'en'},{...game,match_id:9080127650}]){
      expect(()=>prepareMatches({...games,games:[game,extra]},a,b)).toThrow();
    }
    expect(()=>prepareMatches({...games,split:'pilot'},a,b)).toThrow(/Public/);
    expect(()=>prepareMatches({...games,games:[{...game,question:'why'}]},a,b)).toThrow(/no question/);
    expect(()=>make({},b)).toThrow(/explicit failure/);
    expect(()=>make(a,{[game.match_id]:{...b[game.match_id],hero:'axe'}})).toThrow(/Mismatched/);
  });
  it('withholds the version, safely displays player text and waits for an independent assessment',()=>{
    const line='</script><i id="payload">secret</i>';
    const r={...a[game.match_id],verdict:line,author:'sensitive',highlights:[{title:'回头帮人',detail:'来得及',evidence:[]}]};
    const {sheets:[left,right]}=make({[game.match_id]:r});
    expect(right.cases[0].reports[1]).toEqual(left.cases[0].reports[0]);
    const html=matchReader(left);
    expect(html).not.toMatch(/sensitive|private byte|prompt_version|<i id="payload"/);
    const dom=new JSDOM(html,{runScripts:'dangerously',beforeParse:w=>{w.structuredClone=structuredClone;}});
    const doc=dom.window.document;
    const open=doc.querySelector('.primary');
    open.click();
    expect(doc.querySelector('article')).toBeNull();
    doc.querySelector('textarea').value='独立定位';
    doc.querySelector('textarea').dispatchEvent(new dom.window.Event('input'));
    open.click();
    expect(doc.querySelectorAll('article')).toHaveLength(2);
    expect(doc.querySelector('article').textContent).toContain(line);
    expect(doc.querySelector('#payload')).toBeNull();
    expect(doc.querySelector('article').textContent).toContain('回头帮人');
    dom.window.close();
  });
  it('inverts the second reader, preserves agreed grades and blocks scores pending resolution',()=>{
    const {key,sheets:[x,y,z]}=make();
    const first=ballot(x,'B',rate(0),rate(2)),second=ballot(y,'A',rate(2),rate(1));
    expect(scoreMatches(key,first,{...second,marks:{}}).overall).toBeNull();
    const split=scoreMatches(key,first,second);
    expect(split.overall).toBeNull();
    expect(split.disputed).toEqual([String(game.match_id)]);
    const r=scoreMatches(key,first,second,ballot(z,'B',rate(1),rate(0)));
    expect(r.overall.versions.map(x=>x.mean)).toEqual([5,10]);
    expect(r.overall.net).toBe(1);
    expect(r.initialAgreements).toBe(0);
    expect(()=>scoreMatches(key,first,first)).toThrow(/Mixed/);
    expect(()=>scoreMatches(key,first,{...second,run:'different'})).toThrow(/Mixed/);
  });
  it('cannot win on surface polish, an unavailable report or homework',()=>{
    const {key,sheets:[x,y]}=make(a,{[game.match_id]:{failed:true}});
    const one=rate(2,['homework']),two=rate(0,['failed']);
    const first=ballot(x,'neither',one,two),second=ballot(y,'neither',two,one);
    const result=scoreMatches(key,first,second);
    expect(result.overall.preferences.neither).toBe(1);
    expect(result.overall.versions.map(x=>x.mean)).toEqual([0,0]);
    expect(result.overall.versions[1].issues.failed).toBe(1);
    expect(()=>scoreMatches(key,ballot(x,'A',one,two),second)).toThrow(/disqualified/);
    expect(()=>scoreMatches(key,first,ballot(y,'A',rate(0),one))).toThrow(/delivery/);
  });
  it('withholds an aggregate for incomplete pilot cells and rejects an invalid dimension',()=>{
    const id=9175555555,entry={...game,match_id:id,role:3,phase:'hold'};
    const run={[id]:{...entry,verdict:'拿塔'}};
    const {key,sheets:[x,y]}=prepareMatches({split:'pilot',games:[entry]},run,run);
    const one=ballot(x,'tie',rate(2),rate(2)),two=ballot(y,'tie',rate(2),rate(2));
    const result=scoreMatches(key,one,two);
    expect(result.coverage['3-hold']).toBe(0);
    expect(result.coverage['5-stall']).toBe(1);
    expect(result.overall).toBeNull();
    expect(()=>scoreMatches(key,one,ballot(y,'tie',rate(3),rate(2)))).toThrow();
  });
});
