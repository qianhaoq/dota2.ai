import {describe, expect, it, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {qualifyLadder, pickStudyMatch, auditedSeats} from '../../scripts/hero-study-collect.mjs';
import {CURRENT_RELEASE} from '../../lib/agent/patchData.js';
import {extractMatchMetadata} from '../../scripts/corpus-collect.mjs';
import {eligibleSeat, partition, prepareStudy, structure, readGame, selectReads} from '../../scripts/hero-study-read.mjs';
import {validRead} from '../../scripts/hero-study-compile.mjs';
import {checkPublicFields} from '../../scripts/hero-study-audit.mjs';
import {ballot, gradeComparison} from '../../scripts/hero-study-eval.mjs';
import {linkHeroNames} from '../../packages/review-engine/src/trace/index.js';

const fixture=()=>JSON.parse(readFileSync(new URL('../../evals/coach/match9184670298.public.json',import.meta.url),'utf8'));
const trace=()=>linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../evals/coach/trace-9184670298.json.gz',import.meta.url))).toString()));
const seat=4;
function input() {
  const rawMatch=fixture();
  // Synthetic identities, never written to the match fixture or the index.
  Object.assign(rawMatch.players[seat],{account_id:123456789,rank_tier:80,personaname:'PRIVATE'});
  Object.assign(rawMatch.players[0],{rank_tier:80,account_id:4294967295});
  rawMatch.avg_rank_tier=80;
  const compactMatch=extractMatchMetadata(rawMatch,'public') as any;
  const openDotaGet=vi.fn(async()=>({status:'ok',data:{profile:{account_id:123456789},rank_tier:80,leaderboard_rank:201}}));
  const options={now:()=>1000*(rawMatch.start_time+rawMatch.duration+60),pace:async()=>{}};
  return {args:{rawMatch,compactMatch,openDotaGet},options};
}
describe('anonymous replay qualification',()=>{
  it('checks the individual public seat, never copies a profile or promotes an average',async()=>{
    const {args,options}=input();
    expect(await qualifyLadder(args,options)).toBe(true);
    const {players}=args.compactMatch;
    expect(args.openDotaGet).toHaveBeenCalledTimes(1);
    expect(players[0].evidence.tier).toBe('immortal');
    expect(players[seat].evidence.tier).toBe('leaderboard');
    expect(players[1].evidence).toBeUndefined();
    expect(JSON.stringify(args.compactMatch)).not.toMatch(/123456789|PRIVATE|account_id|personaname|profile/);
    expect(eligibleSeat(args.compactMatch,players[seat],trace().heroes[seat])).toBe(true);
    args.rawMatch.players[seat].rank_tier=75;
    expect(await qualifyLadder(args,options)).toBe(false);
    expect(players[seat].evidence).toBeUndefined();
  });
  it.each(['other_player','stale','zero_rank','quota','disabled'])('does not promote %s',async failure=>{
    const {args,options}=input();
    if(failure==='other_player') args.openDotaGet.mockResolvedValueOnce({status:'ok',data:{profile:{account_id:9},rank_tier:80,leaderboard_rank:3}});
    if(failure==='stale')options.now=()=>1000*(args.rawMatch.start_time+args.rawMatch.duration+3601);
    if(failure==='quota')args.openDotaGet.mockResolvedValueOnce({status:'quota_reserve',data:null} as any);
    if(failure==='zero_rank')args.openDotaGet.mockResolvedValueOnce({status:'ok',data:{profile:{account_id:123456789},rank_tier:80,leaderboard_rank:0}});
    expect(await qualifyLadder(args,{...options,checkRank:()=>failure!=='disabled'})).toBe(true);
    expect(args.compactMatch.players[seat].evidence.tier).toBe('immortal');
    if(['disabled','stale'].includes(failure))expect(args.openDotaGet).not.toHaveBeenCalled();
  });
  it.each(['match','slot','hero','leaver'])('rejects mismatched %s before querying',async reason=>{
    const {args,options}=input();
    if(reason==='match')args.rawMatch.match_id++;
    if(reason==='slot')args.rawMatch.players.reverse();
    if(reason==='hero')args.rawMatch.players[0].hero_id=0;
    if(reason==='leaver')args.rawMatch.players[0].leaver_status=3;
    expect(await qualifyLadder(args,options)).toBe(false);
    expect(args.openDotaGet).not.toHaveBeenCalled();
  });
  it('requires a positive league ID and qualifying league tier for professional records',()=>{
    const {args}=input(),m=args.compactMatch,h=trace().heroes[seat];
    const p={...m.players[seat],evidence:{tier:'pro',source:'opendota.league',checked_at:m.start_time+m.duration+180}};
    expect(eligibleSeat(m,p,h)).toBe(false);
    const game={...m,source:'pro',leagueid:4,league_tier:'professional'};
    expect(eligibleSeat(game,p,h)).toBe(true);
    expect(eligibleSeat({...game,league_tier:'amateur'},p,h)).toBe(false);
    expect(eligibleSeat({...game,leagueid:null},p,h)).toBe(false);
    expect(eligibleSeat(game,p,{...h,team:3})).toBe(false);
  });
  it('does not schedule a duplicate lineup, unfinished match or an already covered pool',()=>{
    const game={match_id:10,start_time:100,duration:1200,radiant_team:[1,2,3,4,5],dire_team:[6,7,8,9,10]};
    expect(pickStudyMatch([game],[1],{},10,1300)).toBe(game);
    expect(pickStudyMatch([game],[1],{1:10},10,1300)).toBeNull();
    expect(pickStudyMatch([game],[1],{},10,1299)).toBeNull();
    expect(pickStudyMatch([{...game,dire_team:game.radiant_team}],[1],{},10,1300)).toBeNull();
  });
  it('keeps professional seats separate when resuming from the compiler audit',()=>{
    const tally={release:CURRENT_RELEASE,heroes:{29:{n:13,pro:2,leaderboard:7,immortal:4}}};
    expect(auditedSeats(tally,[29])).toEqual({counts:{29:11},ranked:{29:7}});
    expect(auditedSeats(tally,[29],true)).toEqual({counts:{29:2},ranked:{29:0}});
    expect(()=>auditedSeats(tally,[1])).toThrow();
    expect(()=>auditedSeats({...tally,release:'old'},[29])).toThrow();
    tally.heroes[29].n=14;
    expect(()=>auditedSeats(tally,[29])).toThrow();
  });
});
describe('full-game research boundaries',()=>{
  it('masks the retrieval order, match IDs and method keys, then grades every candidate',()=>{
    const run={
      summary:{snapshot:'frozen',split:'blind'},
      answers:[{match:9184670298,key:{A:'numeric',B:'none',C:'lexical'}}],
      cards:[{id:'one',hero:'tidehunter',role:3,query:{net:9000},samples:{
        fff:{action:'tidehunter_ravage'},aaa:{action:'</script><input value="bad">'}},
        shown:{A:['fff','aaa'],B:[],C:['aaa','fff']}}],
    };
    const html=ballot(run);
    expect(html).not.toMatch(/9184670298|"numeric"|"lexical"|"shown"|<input value="bad"/);
    const masked=JSON.parse(html.match(/application\/json">(.+?)<\/script>/)![1]);
    expect(masked.cards[0].options.map(([id]:[string])=>id)).toEqual(['aaa','fff']);
    const score=(one:Record<string,number>)=>gradeComparison(run,{...run.summary,ratings:{one}});
    expect(()=>score({fff:1})).toThrow();
    expect(score({aaa:0,fff:1}).scores).toEqual({
      none:{matches:1,topOne:0,topThree:0,empty:1},
      lexical:{matches:1,topOne:0,topThree:1,empty:0},
      numeric:{matches:1,topOne:1,topThree:1,empty:0},
    });
  });
  it('keeps private replay and player data out of the shipped reference data',()=>{
    for (const bad of [{account_id:5},{steamId:'an-id'},{replay_salt:1},{label:'https://example.invalid/replay'},
      {playerName:'x',profile:{value:123}},{raw:{}},{chat:'text'},{url:null},{apiKey:'test'}])
      expect(()=>checkPublicFields({rows:[{deep:[bad]}]})).toThrow();
    expect(()=>checkPublicFields({rows:[{match:9184670298,hero:'beastmaster',ref:'log:cast:7'}]})).not.toThrow();
  });
  it('checks every value under repeated keys and inspects decoded field names',()=>{
    for (const bad of [
      {label:'file.dem.bz2'}, {label:'file.dem'}, {label:'76561198000000000'},
      {label:76_561_198_000_000_000}, {label:'Bearer private'}, {label:'https://example.invalid'},
      {'quoted"name_account':null}, {playerName:'name'}, {'https://example.invalid':1},
      {toJSON:()=>({private_account:1})},
    ]) {
      expect(()=>checkPublicFields({rows:[{label:'public'},[bad]]})).toThrow();
    }
  });
  it('marks lost economic, hit-count and position sources without inventing a lane result',async()=>{
    const {args,options}=input();
    await qualifyLadder(args,options);
    const m=args.compactMatch,t=trace();
    const normal=structure(prepareStudy(m,t)!,seat)!;
    if(!normal.development)throw new Error('Missing the opening and rotations for the admitted seat');
    expect(normal.development.roster).toHaveLength(10);
    expect(normal.development.ledger.primary[seat].credit).toHaveLength(2);
    const noSource={...t,gold:null,creep_kills:null};
    const data=structure(prepareStudy(m,noSource)!,seat)!.development;
    if(!data)throw new Error('The remaining observations must survive missing gold and creep rows');
    expect(data.ledger).toMatchObject({at:null,differential:null,result:null});
    expect(data.ledger.primary[seat].credit).toBeNull();
    expect(data.ledger.primary[seat].marks[1].slice(0,2)).toEqual([null,null]);
    expect(data.after.every((s:any)=>s.earned===null)).toBe(true);
    const absent=trace();
    absent.states[0].x.fill(null);
    absent.states[0].y.fill(null);
    const blank=structure(prepareStudy(m,absent)!,seat)!.development;
    if(!blank)throw new Error('Missing the development record for a partially sampled match');
    expect(blank.ledger.primary[0].near).toBeNull();
    expect(blank.ledger.result).toBeNull();
  });
  it('reads the independent development example through the ancient, preserving row IDs',async()=>{
    const {args,options}=input();
    await qualifyLadder(args,options);
    const m=args.compactMatch,t=trace();
    expect(partition(m.match_id)).toBe('development');
    const g=prepareStudy(m,t)!;
    expect(m.duration).toBe(1777);
    expect(g.end).toBe(1777.6);
    const row=structure(g,seat)!;
    const read=readGame(g,seat)!;
    const queries=structure(g,seat,{query:true})!.examples;
    expect(queries).toHaveLength(2);
    expect(row.examples.length).toBeGreaterThan(queries.length);
    expect(row.examples).toEqual(expect.arrayContaining(queries));
    expect(row.examples.every((x:any,i:number,list:any[])=>i===0 || x.before.at-list[i-1].before.at>=75)).toBe(true);
    expect(row.hero).toBe('beastmaster');
    expect(row.match).toBe(9184670298);
    expect(row.stats.taken).toBeGreaterThan(0);
    expect(row.skills.length).toBeGreaterThan(5);
    expect(validRead(read,row)).toBe(true);
    expect(read.stages).toHaveLength(Math.ceil(g.end/300));
    expect(read.stages.reduce((n,r)=>n+r.taken!,0)).toBe(row.stats.taken);
    expect(read.stages.reduce((n,r)=>n+r.skills,0)).toBe(row.skills.length);
    expect(read.stages.reduce((n,r)=>n+r.points,0)).toBe(row.skills.filter(
      r=>!['linked','innate','granted'].includes(String(r[4]))).length);
    expect(read.stages.some(s=>s.points<s.skills)).toBe(true);
    const roars=t.casts.flatMap(([when,by,k]:number[],j:number)=>when>=0 && when<=g.end &&
      t.names[by]===t.heroes[seat].npc && t.names[k]==='beastmaster_primal_roar'?['log:cast:'+j]:[]);
    expect(roars.length).toBeGreaterThan(4);
    expect(read.cases.filter(c=>c.move.key==='beastmaster_primal_roar').map(c=>c.ref)).toEqual(roars);
    for(const c of read.cases){
      const [,kind,j]=c.ref.split(':');
      const entry=(kind==='cast'?t.casts:t.item_uses)[Number(j)];
      expect(t.names[entry[1]]).toBe(t.heroes[seat].npc);
      expect(t.names[entry[2]]).toBe(c.move.key);
      expect(c.before).not.toBeNull();
      expect(entry[0]).toBe(c.before!.at);
      expect(c.after.damageFrom).toBeGreaterThanOrEqual(entry[0]);
      expect(c.after.damageUntil).toBeLessThanOrEqual(c.after.to);
    }
    expect(prepareStudy(m,{...t,buildings:[]})).toBeNull();
    expect(prepareStudy(m,{...t,n:t.n-30})).toBeNull();
    expect(prepareStudy(m,{...t,n:Math.floor(g.end)-t.t0-1})).toBeNull();
    expect(prepareStudy(m,{...t,match_id:m.match_id+1})).toBeNull();
    const missing=trace();
    missing.states[seat].alive[600-missing.t0]=null;
    expect(structure(prepareStudy(m,missing)!,seat)).toBeNull();
    expect(readGame(prepareStudy(m,missing)!,seat)).toBeNull();
    expect(validRead({...read,stages:read.stages.slice(1)},row)).toBe(false);
    expect(validRead({...read,cases:[]},row)).toBe(false);
    expect(selectReads([row,row,row])).toEqual([]);
  });
});
