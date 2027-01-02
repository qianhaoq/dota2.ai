import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';
import {library,studyLibrary,caseId} from '../../lib/agent/study/library.js';
import {decisionContext,datedWealth} from '../../lib/agent/study/context.js';
import {lookupCases,rankCases,readerCases,bindComparisons,hasStudy,studyOpening,STUDY_HINT} from '../../lib/agent/study/lookup.js';
import {runDeepReview} from '../../lib/agent/deepReview.js';
import {shapeReview} from '../../lib/agent/replayTool.js';
import {studyComplete} from '../../scripts/coach-study.mjs';
import {visibleResultsOf} from '../../lib/agent/verifiedRunner.js';
import {isWikiReferenceResult,isKbVerifiedSource} from '../../lib/agent/wikiLookup.js';
import {boundCases,matchesCase} from '../studio/CasePanel';
import type {Playback} from '../studio/playback';
import type {DeepReview} from '../agent/api';

const load=(url:URL)=>linkHeroNames(JSON.parse(gunzipSync(readFileSync(url)).toString()));
const trace=load(new URL('../../evals/coach/trace-9184670298.json.gz',import.meta.url));
const old=load(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url));
const hero='beastmaster',at=1215.7,match_id=9184670298;
const local='cast:beastmaster:primal_roar:4';
const call=()=>({...lookupCases(trace,{hero,at:'20:15.7'}),tool:'match_baselines'}) as any;
const db=library.open(hero)!;
const anchor={hero,match_id,lang:'zh',story:[{evidence:[{clock:'20:15',refs:[local]}]}]};
const game={me:hero,match_id:String(match_id)} as Playback;
const ref={t:at,ref:local,tool:'ability_audit'};

const recorded=()=>vi.fn((request:{system:string;messages:Array<{content:string}>;tools:unknown[]})=>studyComplete(request));
describe('the review loop and the public, recorded walkthrough',()=>{
  it('tells the coach about a matching study without seeding unqueried claims',()=>{
    const patch={exact:true,hotfix:db.hotfix,release:db.release};
    expect(studyOpening(patch,hero)).toEqual({snapshot:db.snapshot,background_only:true,guide:STUDY_HINT});
    expect(studyOpening({...patch,exact:false},hero)).toBeNull();
    expect(studyOpening({...patch,hotfix:'earlier'},hero)).toBeNull();
    expect(studyOpening({...patch,release:'unknown'},hero)).toBeNull();
    expect(studyOpening(patch,'unknown')).toBeNull();
  });
  it.each(['zh','en','ru','es'])('checks both local anchors and all player cues in %s',async lang=>{
    const complete=recorded();
    const result:any=await runDeepReview({complete,trace,hero,lang});
    expect(complete).toHaveBeenCalledTimes(2);
    const opening=complete.mock.calls[0][0].messages[0].content;
    expect(opening).toContain(STUDY_HINT);
    expect(opening).toContain('"player_clips"');
    expect(result.status).toBe('ok');
    const r=result.review;
    expect(r.players.map((row:any)=>row.hero)).toEqual(trace.heroes.map((h:any)=>h.key));
    expect(r.comparisons.map((x:any)=>x.at)).toEqual([1215.7,1360.1]);
    expect(new Set(r.comparisons.map((x:any)=>x.source.match)).size).toBe(2);
    const via=(changes={},surface='native_dsh')=>shapeReview(String(match_id),hero,lang,
      {review:{...r,...changes}},{surface}) as any;
    for(const surface of ['native_dsh','remote_mcp']){
      const shaped=via({},surface);
      expect(shaped.players).toHaveLength(10);
      expect(shaped.players[0]).toEqual({hero:r.players[0].hero,at:r.players[0].clips[0].at,text:r.players[0].text});
      expect(shaped.comparisons).toHaveLength(2);
      expect(shaped.comparisons[0]).toMatchObject({background_only:true,local_at:at,
        other_match_id:String(r.comparisons[0].source.match),other_at:r.comparisons[0].source.at});
      expect(JSON.stringify([shaped.players,shaped.comparisons])).not.toMatch(/case_id|account|log:cast|match_ref/);
    }
    const corrupt=via({players:[r.players[0],r.players[0],{...r.players[1],match_id:123}],
      comparisons:[{...r.comparisons[0],case_id:'bogus'}]});
    expect(corrupt.players).toHaveLength(1);
    expect(corrupt.comparisons).toBeUndefined();
    expect(via({hero:'invoker'}).players).toBeUndefined();
    expect(via({source_mode:'opendota_parsed_only'}).comparisons).toBeUndefined();
    for (const c of r.comparisons) {
      expect(c.snapshot).toBe(db.snapshot);
      expect(c.source.match).not.toBe(match_id);
      expect(library.resolve(c.snapshot,c.case_id,match_id)?.row.match).toEqual(c.source.match);
    }
  });
  it.each([true,false])('binds an omitted selection from before repair only if the coach still wants it (omitted=%s)',async omitted=>{
    let written=0;
    const complete=async(request:Parameters<typeof studyComplete>[0])=>{
      const answer:any=await studyComplete(request);
      const final=answer.toolCalls?.find((c:any)=>c.name==='submit_review');
      if(final) {
        const clean={...final.args};
        if(written++===0) clean.verdict='在 87:39 打出 9876543 点伤害。';
        else if(omitted) delete clean.comparisons;
        else clean.comparisons=[];
        final.args=clean;
      }
      return answer;
    };
    const result:any=await runDeepReview({complete,trace,hero,lang:'zh'});
    expect(result.status).toBe('ok');
    expect(result.repair_rounds).toBe(1);
    expect(result.review.verdict).not.toContain('9876543');
    if(omitted) expect(result.review.comparisons.map((c:any)=>c.at)).toEqual([1215.7,1360.1]);
    else expect(result.review.comparisons).toBeUndefined();
  });
  it('keeps both local moments when there is no study snapshot',async()=>{
    try {
      vi.stubEnv('DOTA2AI_HERO_STUDY','0');
      const complete=recorded();
      const result:any=await runDeepReview({complete,trace,hero,lang:'zh'});
      expect(complete.mock.calls[0][0].messages[0].content).not.toContain(STUDY_HINT);
      expect(result.review.comparisons).toBeUndefined();
      expect(result.review.players).toHaveLength(10);
      expect(result.review.story).toHaveLength(2);
    } finally {vi.unstubAllEnvs();}
  });
});

describe('pre-decision cutoff and ranking',()=>{
  it('disables both fresh and cached comparisons on demand and restores the same revision',()=>{
    const id=call().cases[0].id;
    try {
      vi.stubEnv('DOTA2AI_HERO_STUDY','0');
      expect(call().cases).toBeNull();
      expect(hasStudy(match_id,hero)).toBe(false);
      expect(library.resolve(db.snapshot,id,match_id)).toBeNull();
    } finally {vi.unstubAllEnvs();}
    expect(call().cases[0].id).toBe(id);
  });
  it('prefers ranked players in a tie but preserves the support distance in a split fight',()=>{
    const q=decisionContext(trace,4,at)!;
    const row=(tier:string,match:number,changes:object={})=>({tier,match,hero,hotfix:db.hotfix,release:db.release,
      examples:[{before:{...q,...changes}}]});
    const ranked=(change:object)=>rankCases({...db,rows:[
      row('immortal',101),row('leaderboard',102,change),row('pro',103),row('leaderboard',match_id),
    ]},q,match_id).map(c=>c.row.match);
    expect(ranked({})).toEqual([102,101,103]);
    expect(ranked({ally:135,enemy:4100})).toEqual([101,102,103]);
    expect(ranked({role:4})).toEqual([101,103]);
  });
  it('reads the independent query before the cast, even at a simultaneous log clock',()=>{
    const before=decisionContext(trace,4,at)!;
    expect(before).toMatchObject({role:5,net:6382,netAt:1161.6,sampled:1215,level:11,hp:100,ally:7465,enemy:507});
    expect(before.prior?.every(row=>row[0]<at)).toBe(true);
    expect(decisionContext(trace,4,at,{includeTies:true})!.prior).toContainEqual([at,'me','beastmaster_primal_roar']);
    expect(decisionContext(old,6,1316)?.control).toBeNull();
    expect(decisionContext(old,6,1318.7)?.control).toContain('taunted');
    const atCast=decisionContext(old,6,1318.7,{includeTies:true});
    expect(atCast?.prior).toContainEqual([1318.7,'enemy','phantom_assassin_phantom_strike']);
    expect(atCast?.prior).toContainEqual([1318.7,'ally','skywrath_mage_arcane_bolt']);
    expect(decisionContext(old,6,1318.7)?.prior?.some(r=>r[0]===1318.7)).not.toBe(true);
    expect(datedWealth({...trace,creep_kills:null,net_worth:null},4,at)).toEqual({net:null,netAt:null});
  });
  it('keeps future movements, actions, economy, outcome and reference labels out of the rank',()=>{
    const changed=structuredClone(trace);
    for(const s of changed.states)for(const col of ['x','y','hp','mana','level','alive'])s[col]?.fill(0,1216);
    for(const key of ['casts','deaths','item_uses','creep_kills','wards','damage'])changed[key]=changed[key]?.filter(([t]:number[])=>t<at);
    changed.gold=changed.gold.filter(([t]:number[])=>t<20);
    changed.net_worth=null;
    const before=decisionContext(trace,4,at)!;
    expect(decisionContext(changed,4,at)).toEqual(before);
    const altered=structuredClone(db);
    for(const r of altered.rows){
      r.won=!r.won;
      r.stats=null;r.kda=null;
      for(const c of r.examples??[]){c.move={};c.after={};c.resources=null;c.scene=null;}
    }
    for(const r of altered.reads)for(const c of r.cases){c.move={};c.after={};c.resources=null;c.scene=null;}
    for(const strategy of ['lexical','numeric']) {
      const scores=(d:typeof db,q:typeof before)=>rankCases(d,q,match_id,strategy).map(({row,example,score})=>[caseId(d,row,example),score]);
      const found=scores(db,before);
      expect(found.length).toBeGreaterThan(0);
      expect(scores(altered,decisionContext(changed,4,at)!)).toEqual(found);
    }
  });
  it('excludes the current match, enforces patch, role, distinct external matches and missing inputs',()=>{
    const a=call();
    expect(a.complete).toBe(true);
    expect(a.profile.games).toBe(db.rows.filter((x:any)=>x.role===5&&x.tier!=='pro'&&x.match!==match_id).length);
    expect(a.cases.length).toBeLessThanOrEqual(3);
    expect(new Set(a.cases.map((c:any)=>c.match)).size).toBe(a.cases.length);
    const first=a.cases[0];
    expect(rankCases(db,decisionContext(trace,4,at),first.match).every(x=>x.row.match!==first.match)).toBe(true);
    expect(rankCases(db,{...decisionContext(trace,4,at),role:null},match_id)).toEqual([]);
    expect(hasStudy(match_id,hero)).toBe(true);
    expect(hasStudy(9100904020,hero)).toBe(false);
    expect(lookupCases(old,{hero,at})).toMatchObject({cases:null,gaps:['different_game_build']});
    expect(lookupCases(trace,{hero,at:345})).toMatchObject({cases:null});
    expect(lookupCases({...trace,match_id:0},{hero,at})).toMatchObject({cases:null});
    expect(lookupCases(trace,{hero:'nevermore',at})).toMatchObject({cases:null});
    expect(lookupCases(trace,{hero,at:'20:61'})).toMatchObject({cases:null});
    expect(lookupCases({...trace,states:[]},{hero,at})).toMatchObject({cases:null});
  });
});

describe('bodies sharing a player',()=>{
  it.each(['arc_warden','meepo'])('limits %s to observed seat economy and items',other=>{
    // Simulate a clone owner on the mid seat. The position and control
    // streams still exist, but cannot be attributed to the casting body.
    const game=structuredClone(trace);
    const mid=game.heroes[3];
    const id=game.names.indexOf(mid.npc);
    mid.key=other;
    mid.npc='npc_dota_hero_'+other;
    game.names[id]=mid.npc;
    const raw=lookupCases(game,{hero:other,at}) as any;
    expect(raw).toMatchObject({scope:'economy',complete:true,background_only:true});
    expect(raw.gaps).toContain('economy_only_actor_body_unknown');
    const card=readerCases(game,other,'zh',{at,id:raw.cases[0].id}) as any;
    expect(card.scope).toBe('economy');
    expect(card.local).toMatchObject({net:10620,hp:null,sampled:null,control:null,ally:null,enemy:null});
    expect(card.cases[0]).toMatchObject({hero:other,role:2,scope:'economy',resources:null,scene:null,hp:null,
      next:null,damage:{direct:null,taken:null}});
    const noNet={...game,net_worth:null,creep_kills:null};
    expect(lookupCases(noNet,{hero:other,at}).cases).toBeNull();
    expect(lookupCases({...game,items:null},{hero:other,at}).cases).toBeNull();
    expect(lookupCases(game,{hero:other,at:500}).cases).toBeNull();
  });
});

describe('external evidence boundary',()=>{
  it('accepts a real local anchor and only a visible, immutable comparison',()=>{
    const a=call();
    const id=a.cases[0].id;
    const inputs=[{case_id:id,match_ref:local}];
    expect(isWikiReferenceResult(a)).toBe(true);
    expect(isKbVerifiedSource(a)).toBe(false);
    expect(a.kb_verified_facts).toBeUndefined();
    expect(bindComparisons(inputs,anchor,[ref,a])).toMatchObject([{case_id:id,match_ref:local,snapshot:a.snapshot,at}]);
    const earlier={evidence:[{refs:[local]}]};
    const repeated={...anchor,story:[earlier,...anchor.story]};
    expect(bindComparisons(inputs,repeated,[ref,a])).toMatchObject([{case_id:id,match_ref:local,at}]);
    expect(bindComparisons(inputs,{...anchor,story:[earlier]},[ref,a])).toEqual([]);
    for(const clock of ['20:14','20:15.8','bad']){
      expect(bindComparisons(inputs,{...repeated,findings:[{evidence:[{refs:[local],clock}]}]},[ref,a])).toEqual([]);
    }
    expect(bindComparisons(inputs,anchor,[a])).toEqual([]);
    expect(bindComparisons(inputs,anchor,[{...ref,background_only:true},a])).toEqual([]);
    expect(bindComparisons(inputs,anchor,[ref,{...ref,t:at+.1},a])).toEqual([]);
    expect(bindComparisons(inputs,anchor,[{...ref,t:at-.1},a])).toEqual([]);
    for(const forged of [null,{...a,complete:false},{...a,match:1},{...a,hero:'viper'},
      {...a,at:1215.9,local:{...a.local,at:1215.9}},{...a,release:'older'}, {...a,snapshot:'s1-deadbeef'},
      {...a,cases:[{...a.cases[0],level:55}]}]){
      expect(bindComparisons(inputs,anchor,[ref,forged])).toEqual([]);
    }
    for (const hidden of ['{"truncated":', {...a,cases:null}]){
      const visible=visibleResultsOf([{result:a,model_result:hidden}]);
      expect(bindComparisons(inputs,anchor,[ref,...visible])).toEqual([]);
    }
    expect(bindComparisons([{case_id:id,match_ref:'another'}],anchor,[ref,a])).toEqual([]);
    expect(bindComparisons(inputs,{...anchor,story:[]},[ref,a])).toEqual([]);
    expect(bindComparisons(inputs,{...anchor,match_id:1},[ref,a])).toEqual([]);
  });
  it('rejects a mismatched, retired, forged or local case instead of changing the snapshot',()=>{
    const a=call(), first=a.cases[0];
    expect(library.resolve(a.snapshot,first.id,match_id)?.row.match).toBe(first.match);
    for(const bad of [first.id+'.',first.id+'/../',first.id.replace('.38.','.29.'),'bad','../../current.json']){
      expect(library.resolve(a.snapshot,bad,match_id)).toBeNull();
    }
    expect(library.resolve(a.snapshot,first.id,first.match)).toBeNull();
    const missing='s1-00000000000000000000';
    expect(library.resolve(missing,first.id,match_id)).toBeNull();
    expect(readerCases(trace,hero,'zh',{at,snapshot:missing,id:first.id}).status).toBe('unavailable');
    expect(readerCases(trace,hero,'en',{at,snapshot:a.snapshot,id:first.id+'.'}).status).toBe('unavailable');
    const base=new URL('../../lib/data/reference/data/study/',import.meta.url);
    const corrupt=studyLibrary((path:string)=>path.endsWith('.gz')?Buffer.from('broken'):readFileSync(new URL(path,base)));
    expect(corrupt.open(hero)).toBeNull();
    const read=vi.fn(()=>{throw new Error('outside');});
    expect(studyLibrary(read).version('../../../')).toBeNull();
    expect(read).not.toHaveBeenCalled();
    vi.stubEnv('DOTA2AI_HERO_STUDY','0');
    try{ expect(library.open(hero)).toBeNull();expect(hasStudy(match_id,hero)).toBe(false); }
    finally{vi.unstubAllEnvs();}
  });
  it('keeps the displayed case tied to its original hero, clock, language and position',()=>{
    const a=call(),first=a.cases[0];
    const [c]=bindComparisons([{match_ref:local,case_id:first.id}],anchor,[ref,a]);
    const result=readerCases(trace,hero,'zh',{at,snapshot:c.snapshot,id:first.id}) as any;
    expect(matchesCase(result,game,at,c)).toBe(true);
    expect(c.source.action).toEqual(first.action);
    expect(matchesCase(result,game,at,{...c,source:{...c.source,action:'not_this_action'}})).toBe(false);
    expect(result.cases[0].scene.seats).toHaveLength(10);
    expect(result.cases[0].scene.frames.some((r:any[])=>r[0]===result.cases[0].sampled)).toBe(true);
    expect(a.cases[0].scene).toBeUndefined();
    expect(matchesCase(result,game,at+.1,c)).toBe(false);
    expect(matchesCase(result,game,at,{...c,source:{...c.source,role:3}})).toBe(false);
    expect(matchesCase({...result,cases:[{...result.cases[0],match:match_id}]},game,at,c)).toBe(false);
    const props={board:game,lang:'zh' as const,at,refs:[local],review:{...anchor,comparisons:[c]} as unknown as DeepReview};
    expect(boundCases(props)).toEqual([c]);
    expect(boundCases({...props,at:at+.1})).toEqual([]);
    expect(boundCases({...props,lang:'es'})).toEqual([]);
    expect(boundCases({...props,refs:[]})).toEqual([]);
    expect(boundCases({...props,board:{...game,me:'enigma'}})).toEqual([]);
  });
});
