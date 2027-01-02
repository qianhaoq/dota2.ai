/**
 * A retrospective comparison for the score sheet. It is independent of
 * play-by-play search. Never put these completed windows into a decision
 * query or the evidence validator. Do not send any local statistics in the
 * response to the model. It has dedicated, reference-backed lane tools.
 */
import { classifyDeath } from '../../../packages/review-engine/src/trace/index.js';
import { gameEnd } from '../../../packages/review-engine/src/trace/tools/shared.js';
import { uniqueUnit } from '../../../packages/review-engine/src/trace/tools/decisionSample.js';
import { gamePatch } from '../patchData.js';
import { laneFromReplay } from '../laneFromReplay.js';
import { studySkills, traceShop, wardPoints, SUPPORT_KEYS } from '../matchFacts.js';
import { namesIn } from '../evidence.js';
import { earlyRoles } from './context.js';
import { pathToDecision, openingKeys, developmentKey } from './development.js';
import { library } from './library.js';
import { development } from './progression.js';
import { minuteBalance } from './minutes.js';

const nonempty=a=>a?.length?a:null;
const enemies=row=>row?.development?.ledger.members.flatMap(i=>{
  const [hero,side]=row.development.roster[i];
  return side==='enemy'?[hero]:[];
})??[];

// Rank by observed matchups. No won flag, lead, last hits, post-lane builds,
// deaths or editor selections participate. Keep unlike opponents explicit.
export function pickLanes(book,{hero,match,role,opponents,against}){
  if(!role||!opponents?.length||!Number.isSafeInteger(match)||match<=0)return [];
  if(against!=null&&!opponents.includes(against))return [];
  const ranked=[];
  for(const row of book.rows){
    if(row.match===match||row.hero!==hero||row.role!==role||row.release!==book.release||
       row.hotfix!==book.hotfix||!row.development?.ledger.at)continue;
    const other=enemies(row);
    if(!other.length||against!=null&&!other.includes(against))continue;
    const common=other.filter(key=>opponents.includes(key));
    ranked.push({row,shared:nonempty(common),differentCount:Math.abs(other.length-opponents.length)});
  }
  const order=(a,b)=>(b.shared?.length??0)-(a.shared?.length??0)||a.differentCount-b.differentCount||
    Number(b.row.tier==='leaderboard')-Number(a.row.tier==='leaderboard')||a.row.match-b.row.match;
  const pub=ranked.filter(r=>r.row.tier==='leaderboard'||r.row.tier==='immortal').sort(order);
  const pro=ranked.filter(r=>r.row.tier==='pro').sort(order);
  return [...pub,...pro.slice(0,1)].slice(0,3);
}

export function opening(row){
  // Complete, half-open time periods only. Presentation may include the
  // next two periods but the matchup is defined by the first ten minutes.
  const end=Math.min(row.duration,1200),d=row.development;
  const result=pathToDecision(row,end);
  if(!result?.lane)return null;
  const periods=d.after?.filter(s=>s.from>=600&&s.to<=end&&s.to-s.from===300).map(s=>({
    start:s.from,end:s.to,earned:s.earned?.slice(0,3)??null,places:nonempty(s.places?.slice(0,2)),
    movements:nonempty(s.movement),objectives:nonempty(s.objectives?.map(([at,key,side,by,where])=>[at,key,side,by,where])),
  }));
  const {places,interval,...start}=result;
  const minutes=minuteBalance(d);
  const deaths=nonempty(d.losses?.filter(e=>d.ledger.members.includes(e.victim)||d.ledger.members.includes(e.killer))
    .map(e=>[e.at,d.roster[e.killer]?.[0]??null,d.roster[e.victim][0]]));
  return {...start,until:end,minutes,deaths,periods:nonempty(periods),bought:nonempty(d.opening?.map(([,k])=>'item_'+k)),
    openingHeld:nonempty(row.held?.filter(([s])=>s<1).map(([,k])=>'item_'+k)),
    support:nonempty(row.purchases?.filter(([s])=>s<600).map(([s,k])=>[s,'item_'+k])),
    placed:nonempty(row.wards?.filter(([s])=>s<600).map(([s,k])=>[s,k]))};
}

function matchRow(t,i,roles,match){
  const end=gameEnd(t),me=t.names.indexOf(t.heroes[i].npc);
  const index=new Map(t.heroes.map((h,j)=>[t.names.indexOf(h.npc),j]));
  if(me<0||index.has(-1)||index.size!==10)return null;
  const key=n=>t.heroes[index.get(n)]?.key??null;
  const deaths=(t.deaths??[]).flatMap((r,j)=>r[0]<=end&&key(r[1])&&classifyDeath(t,r).real
    ? [[r[0],key(r[2]),key(r[1]),j]]:[]).sort(([a],[b])=>a-b);
  const shop=traceShop(t,i);
  const held=Object.entries(t.items?.[i]??{}).flatMap(([k,x])=>{
    const s=x?.held?.[0]?.[0];
    return Number.isFinite(s)&&k.startsWith('item_')?[[s,k.slice(5)]]:[];
  }).sort(([a],[b])=>a-b);
  const uses=t.item_uses?.flatMap(([s,a,k,,b],j)=>a===me&&t.names[k]?.startsWith('item_')?
    [[s,t.names[k],key(b),'item_use',j]]:[])??[];
  const placed=wardPoints(t)?.filter(r=>r[6]===i).map(([s,,,k])=>[s,k]);
  const g={m:{match_id:match},t,roles,deaths,end,index};
  const d=development(g,i,{shop:shop??[],held,uses,placed,casts:[]});
  return {hero:t.heroes[i].key,seat:i,duration:end,development:d,skills:studySkills(t,i),held,
    purchases:shop?.filter(([,k])=>SUPPORT_KEYS.includes(k)),wards:placed};
}

function compare(t,args,ctx,db,reader){
  const {hero,against}=args,match=Number(t?.match_id);
  const base={source:'lane_examples',background_only:true};
  const gap=why=>({...base,gaps:[why],examples:null});
  if(args.at!=null||args.after!=null)return gap('post_match_only');
  if(!Array.isArray(t?.heroes)||t.heroes.length!==10||!t.heroes.every(x=>x?.key&&x.npc))
    return gap('missing_single_body_or_full_lane');
  const i=t.heroes.findIndex(x=>x.key===hero);
  if(i<0||!Number.isSafeInteger(match)||match<=0||
     !uniqueUnit(t,i)||!Array.isArray(t.names)||!Array.isArray(t.states)||
     !Number.isFinite(t.t0)||!Number.isFinite(t.n)||!(gameEnd(t)>600.5))return gap('missing_single_body_or_full_lane');
  const book=db.open(hero),patch=gamePatch(match,ctx.match);
  if(!book||!patch.exact||patch.release!==book.release||(patch.hotfix??null)!==book.hotfix)return gap('no_matching_snapshot');
  if(!Array.isArray(t.gold)||!t.gold.length||!Array.isArray(t.creep_kills)||!t.creep_kills.length||
     ![t.gold,t.creep_kills].every(rows=>rows.every(row=>Array.isArray(row)&&Number.isFinite(row[0])))||
     !t.heroes.every((h,j)=>t.states[j]&&t.names.includes(h.npc)))return gap('incomplete_lane');
  const lane=laneFromReplay(t,i);
  if(!lane.lane_gold_earned_before_10_00)return gap(lane.unknown??'incomplete_lane');
  const opponents=Object.keys(lane.heroes_in_lane).filter(k=>lane.heroes_in_lane[k]==='enemy');
  const roles=earlyRoles(t),role=roles.get(i)?.pos;
  const rows=pickLanes(book,{hero,match,role,opponents,against});
  if(!rows.length)return gap(against!=null?'no_exact_lane_opponent':'no_matching_position');
  const examples=rows.flatMap(({row,shared})=>{
    const data=opening(row);
    return data?[{match:row.match,tier:row.tier,shared,opening:data}]:[];
  });
  if(!examples.length)return gap('incomplete_examples');
  const result={...base,snapshot:book.snapshot,release:book.release,hero,role,examples};
  if(!reader)return {...result,
    key:developmentKey+' Post-match only. Shared lists exact opposing laners in both games. Null shared = different opponents. Minutes are separate income differences [lane creeps, neutrals, kills+assists, buildings, Roshan+Tormentor, bounty runes, other]. Row 0 is pre-horn. Row 1 is [0,60s), up to row 10 [540,600s). Deaths [second,killer,victim] involve a laner as killer or victim anywhere. A nearby death does not explain all gold in that minute. Bought is pre-horn. OpeningHeld lists item types first seen before 00:01, not quantities. Support and placed are pre-10m including pre-horn. These are separate streams. Gear and periods stop at 20m or earlier. Periods have personal earned [creeps,neutrals,kills+assists], top places, mid-minute movement and team objectives [time,key,owner,credited side,hero region]. A region cannot prove participation.',
    gaps:['other_games_only','roles_inferred','not_visibility','no_causal_attribution']};
  const row=matchRow(t,i,roles,match);
  const local=row&&opening(row);
  if(!local)return gap('incomplete_lane');
  const keys=[local,...examples.map(e=>e.opening)].flatMap(x=>[
    ...openingKeys(x),...x.bought??[],...x.openingHeld??[],...x.support?.map(([,k])=>k)??[],
    ...x.deaths?.flatMap(([,k,v])=>[k,v].filter(Boolean))??[]]);
  return {...result,status:'ok',match_id:String(match),local,names:namesIn(keys,reader.lang)};
}

export function laneExamples(t,args={},ctx={},db=library) {
  return compare(t,args,ctx,db,null);
}
export function readerLanes(t,hero,lang,db=library) {
  const result=compare(t,{hero},{},db,{lang});
  return result.status==='ok'?result:{status:'unavailable',gaps:result.gaps};
}
