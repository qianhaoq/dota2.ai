import { gamePatch } from '../patchData.js';
import { gameEnd } from '../../../packages/review-engine/src/trace/tools/shared.js';
import { library,examples,caseId } from './library.js';
import { decisionContext,economicObservation,hasMultipleBodies } from './context.js';
import { namesIn } from '../evidence.js';
import { roleProfile } from './profile.js';
import {pathToDecision,developmentKey,openingKeys} from './development.js';

function timeValue(x) {
  if (Number.isFinite(x)) return x;
  const m=typeof x==='string' && /^(\d{1,4}):([0-5]\d(?:\.\d)?)$/.exec(x);
  return m ? Number(m[1])*60+Number(m[2]) : null;
}
const close=(x,y,width)=>x==null || y==null ? 0 : 1/(1+Math.abs(x-y)/width);
const keywords=x=>new Set([...(x.held??[]).map(k=>'held:'+k),...(x.control??[]).map(k=>'control:'+k),
  ...(x.prior??[]).map(([,side,key])=>side+':'+key)]);
const intersect=(a,b)=>[...a].filter(k=>b.has(k)).length;
const pressure=q=>q.enemy==null || q.ally==null ? null : Math.log((300+q.enemy)/(300+q.ally));
// Absolute distances alone let two isolated players across the map look
// less alike than an isolated player and one already fighting. Give the
// relative separation its own scale. No observed actions after the cut.
const spacing=(a,b)=>a==null || b==null ? 0 : Math.min(300+a,300+b)/Math.max(300+a,300+b);
const phase=t=>t<600?'lane':t<1800?'mid':'late';

// Local numeric ablation only. No text embeddings or network model.
// Both ranking strategies see exactly the same prefix observations.
export function prefixScore(x,y,mode='lexical') {
  if (x.hero!==y.hero || !x.role || x.role!==y.role || phase(x.at)!==phase(y.at))return null;
  if (hasMultipleBodies(x.hero)) {
    if (!economicObservation(x) || !economicObservation(y))return null;
    const a=keywords(x), b=keywords(y), shared=intersect(a,b);
    return 3*close(x.at,y.at,300)+3*close(x.net,y.net,2000)+close(x.lead,y.lead,3000)
      +4*shared/Math.max(1,a.size+b.size-shared);
  }
  if (x.sampled==null || y.sampled==null || x.level==null || y.level==null) return null;
  const a=keywords(x),b=keywords(y);
  const common=intersect(a,b);
  let score=2.5*close(x.at,y.at,300)+2*close(x.level,y.level,3)+1.5*close(x.hp,y.hp,25)
    +3*spacing(x.ally,y.ally)+4*spacing(x.enemy,y.enemy)+close(x.lead,y.lead,3000)
    +close(x.net,y.net,3000)+1.5*close(pressure(x),pressure(y),.5)
    +(x.region && x.region===y.region?1:0)+common/Math.max(1,a.size+b.size-common)*3
    +4*intersect(new Set(x.control),new Set(y.control));
  if(Boolean(x.control?.includes('out_of_game'))!==Boolean(y.control?.includes('out_of_game')))score-=4;
  if (mode==='numeric') {
    // Compare only jointly measured dimensions.
    const dims=[['hp',100],['level',30],['ally',1500],['enemy',1500],['net',15000],['lead',6000],['mana',1000]];
    let dot=0,left=0,right=0;
    for (const [key,width] of dims) if (x[key]!=null && y[key]!=null) {
      const a=Math.tanh(x[key]/width),b=Math.tanh(y[key]/width);
      dot+=a*b;left+=a*a;right+=b*b;
    }
    if (left && right) score+=2*dot/Math.sqrt(left*right);
  }
  return score;
}

export function rankCases(bundle,query,omit,mode='lexical') {
  if (!Number.isSafeInteger(omit) || omit<=0) return [];
  const candidates=[];
  for (const row of bundle.rows) {
    if (row.match===omit || row.hero!==query.hero || row.release!==bundle.release || row.hotfix!==bundle.hotfix) continue;
    let best=null;
    for (const example of examples(bundle,row)) {
      const score=prefixScore(query,example.before,mode);
      if (score!=null && (!best || score>best.score)) best={row,example,score};
    }
    if (best) candidates.push(best);
  }
  // Give leaderboard play the edge for similar states. It must not
  // override the difference between fighting alone and fighting together.
  const merit=c=>c.score+(c.row.tier==='leaderboard' ? 0.5 : 0);
  const byScore=(a,b)=>merit(b)-merit(a) || a.row.match-b.row.match;
  const ladder=candidates.filter(c=>c.row.tier==='leaderboard' || c.row.tier==='immortal').sort(byScore);
  const pro=candidates.filter(c=>c.row.tier==='pro').sort(byScore);
  // At most one window per external game. Professional team play remains
  // labelled separately, without displacing a ranked example.
  // Prefer different pre-decision states among otherwise comparable cases.
  // Neither a later outcome nor the action itself can affect either pass.
  const picks=[];
  const prefix=c=>[c.example.before.region,...(c.example.before.control??[])].join('/');
  for (const group of [ladder,pro.slice(0,1)]) {
    const other=group.slice();
    while (other.length && picks.length<3) {
      const i=other.findIndex(x=>merit(x)>=merit(other[0])-.5 &&
        !picks.some(y=>prefix(y)===prefix(x)));
      picks.push(other.splice(Math.max(0,i),1)[0]);
    }
  }
  return picks;
}

function activeShard(patch,hero,db) {
  const version=db.version();
  if(!version || !patch?.exact || patch.release!==version.release)return null;
  const data=db.open(hero,version.snapshot);
  return data && (patch.hotfix??null)===data.hotfix ? data:null;
}

export function hasStudy(matchId,hero,db=library) {
  return !!activeShard(gamePatch(Number(matchId)),hero,db);
}

// Advertise an available comparison, never a conclusion, example or match
// statistic. A reference can be bound only after an actual tool call.
export const STUDY_HINT='A useful contrast starts with a local play you can cite. Take its timed ref and exact clock from a replay tool. Call match_baselines kind=situations with your hero and that clock as at. Pick a case where the target, support distance or build changes the decision. Keep the local clock and ref together in evidence. To show the player your example, submit comparisons [{match_ref: local ref, case_id: cases[i].id}]. The reader shows the games separately. For lane context use kind=lane_examples, optionally against a shared opponent. Compare trades and income before suggesting a build. A role match can have different opponents.';
export function studyOpening(patch,hero,db=library) {
  const data=activeShard(patch,hero,db);
  return data ? {snapshot:data.snapshot,background_only:true,guide:STUDY_HINT} : null;
}

function card(bundle,row,c) {
  const {before,move,after}=c;
  const aggregate=before.scope==='economy';
  return {...(aggregate?{scope:'economy'}:{}),id:caseId(bundle,row,c),match:row.match,tier:row.tier,hero:row.hero,role:before.role,at:before.at,
    sampled:before.sampled,level:before.level,hp:before.hp,ally:before.ally,enemy:before.enemy,control:before.control,
    held:before.held,net:before.net,netAt:before.netAt??null,minute:before.minute,
    action:move.key,target:move.target,until:after.to,
    ...(!aggregate&&row.development?{opening:pathToDecision(row,before.at)}:{}),
    next:aggregate?null:after.actions?.[0]?.slice(0,3)??null,
    damage:{from:after.damageFrom,until:after.damageUntil,direct:aggregate?null:after.dealt,taken:aggregate?null:after.taken},
    deaths:aggregate?null:after.deaths?.map(r=>r.slice(0,3))??null};
}

export function lookupCases(trace,args={},ctx={},db=library) {
  const hero=args.hero,at=timeValue(args.at);
  const base={background_only:true,source:'hero_study'};
  const gap=reason=>({...base,gaps:[reason],cases:null});
  const i=trace?.heroes?.findIndex(h=>h.key===hero);
  const omit=Number(trace?.match_id);
  if (i==null || i<0 || !(omit>0 && Number.isSafeInteger(omit))) return gap('unknown_seat');
  if (at==null || at<0 || at>gameEnd(trace)) return gap('invalid_clock');
  const data=db.open(hero,args.snapshot);
  if (!data) return gap('no_matching_snapshot');
  const patch=gamePatch(omit,ctx.match);
  if (!patch.exact || patch.release!==data.release || (patch.hotfix??null)!==data.hotfix) return gap('different_game_build');
  const query=decisionContext(trace,i,at,{includeTies:args.after===true});
  if (!economicObservation(query) && (query?.sampled==null || !query.role)) return gap('no_predecision_position_or_role');
  const selected=rankCases(data,query,omit);
  if (!selected.length) return gap('no_role_and_phase_match');
  return {...base,...(query.scope?{scope:query.scope}:{}),snapshot:data.snapshot,release:data.release,match:omit,hero,at,after:args.after===true,
    local:{at:query.at,sampled:query.sampled,hp:query.hp,ally:query.ally,enemy:query.enemy,level:query.level,net:query.net,
      netAt:query.netAt,minute:query.minute,held:query.held,control:query.control},
    profile:roleProfile(data,query,omit),
    ...(query.scope==='economy'?{}:{opening_key:developmentKey}),
    cases:selected.map(({row,example})=>card(data,row,example)),
    gaps:query.scope==='economy'
      ? ['different_games_not_match_evidence','economy_only_actor_body_unknown','items_observed_at_seat_not_casting_unit']
      : ['different_games_not_match_evidence','positions_not_visibility','direct_damage_excludes_summons'],
    complete:true};
}

// The verified review may have a whole-second label while an observed
// command in a local tool has a finer timestamp. Never align a comparison
// to a different command just because their display clocks look alike.
function seenTimes(visible,ref) {
  const found=new Set();
  const collect=x=>{
    if (!x || typeof x!=='object' || x.background_only)return;
    if (x.ref===ref && Number.isFinite(x.t))found.add(x.t);
    for(const entry of Object.values(x))collect(entry);
  };
  for(const r of visible) collect(r);
  return found;
}

/** Bind only explicitly selected examples the model actually received, and
 * only to an already verified local fact from the same decision clock. */
export function bindComparisons(submitted,review,visible,db=library) {
  if (!Array.isArray(submitted)) return [];
  const facts=[...review.story??[],...review.highlights??[],...review.findings??[],review.game_plan,
    ...review.game_plan?.tempo_check??[]].flatMap(r=>r?.evidence??[]);
  const result=[], used=new Set();
  for (const entry of submitted.slice(0,3)) {
    if (typeof entry?.case_id!=='string' || typeof entry.match_ref!=='string') continue;
    // A summary can repeat a ref without a clock before the actual timed
    // note. Require a timed note and agreement across every supplied clock.
    const stamps=facts.filter(e=>e.refs?.includes(entry.match_ref) && e.clock!=null).map(e=>timeValue(e.clock));
    const t=stamps[0];
    if (t==null) continue;
    const exact=seenTimes(visible,entry.match_ref);
    // A typed clock alone cannot anchor an external comparison. It must
    // resolve to a single event in local, untruncated tool output.
    if (exact.size!==1) continue;
    const [observed]=exact;
    if (stamps.some(s=>s==null || Math.floor(observed)!==Math.floor(s) || (!Number.isInteger(s) && observed!==s)))continue;
    const hit=visible.find(v=>v?.source==='hero_study' && v.tool==='match_baselines' && v.background_only===true &&
      v.complete===true && v.hero===review.hero && v.match===Number(review.match_id) && Math.floor(v.at)===Math.floor(t) &&
      v.local?.at===v.at && typeof v.after==='boolean' &&
      (observed===v.at || (!v.after && Number.isInteger(v.at) && Math.floor(observed)===v.at)) &&
      Array.isArray(v.cases) && v.cases.some(c=>c.id===entry.case_id));
    if (!hit) continue;
    const resolved=db.resolve(hit.snapshot,entry.case_id,Number(review.match_id));
    if (!resolved || used.has(resolved.row.match) || resolved.row.hero!==review.hero || hit.release!==resolved.row.release) continue;
    const candidate=hit.cases.find(c=>c.id===entry.case_id);
    if (JSON.stringify(card({snapshot:hit.snapshot,id:entry.case_id.split('.')[1]},resolved.row,resolved.example))!==JSON.stringify(candidate)) continue;
    used.add(resolved.row.match);
    result.push({case_id:entry.case_id,snapshot:hit.snapshot,match_ref:entry.match_ref,at:hit.at,after:hit.after,
      source:{tier:candidate.tier,match:candidate.match,at:candidate.at,role:candidate.role,
        release:hit.release,action:candidate.action}});
  }
  return result;
}

// Recompute on the server when a reader opens a comparison. No caller-supplied
// prose, inferred match result, opponent identity or account information.
export function readerCases(trace,hero,lang,options={},db=library) {
  const result=lookupCases(trace,{...options,hero},{},db);
  if (!result.complete) return {status:'unavailable',gaps:result.gaps};
  const cases=options.id ? result.cases.filter(c=>c.id===options.id) : result.cases;
  if (!cases.length) return {status:'unavailable',gaps:['unresolved_case']};
  const data=db.open(hero,result.snapshot);
  // Public inspection only. Never add post-decision frames to ranking or
  // the prompt. The case ID still must occur among the recomputed hits.
  const inspections=cases.map(c=>db.resolve(result.snapshot,c.id,Number(trace.match_id))?.example);
  if (inspections.some(c=>!c))return {status:'unavailable',gaps:['unresolved_case']};
  const keys=cases.flatMap(c=>[c.hero,c.action,c.target,c.next?.[1],c.next?.[2],
    ...c.deaths?.flatMap(r=>r.slice(1))??[],...c.held?.map(k=>'item_'+k)??[]]);
  keys.push(...result.local.held?.map(k=>'item_'+k)??[],...result.profile?.first?.picks.map(r=>r[0])??[],
    ...result.profile?.held?.picks.map(r=>r[0])??[]);
  for(const c of inspections)keys.push(...c.scene?.seats??[]);
  for(const {opening:o} of cases)keys.push(...openingKeys(o));
  const names=namesIn(keys.filter(Boolean),lang);
  return {status:'ok',match_id:String(trace.match_id),hero,at:result.at,release:result.release,
    ...(result.scope?{scope:result.scope}:{}),
    snapshot:result.snapshot,local:result.local,profile:result.profile,names,
    cases:cases.map((c,i)=>{
      const match=data?.rows.find(r=>r.match===c.match);
      const expanded=inspections[i];
      return {...c,checked:match?.checked??null,deep:data?.reads.some(r=>r.match===c.match)??null,
        scene:c.scope==='economy'?null:expanded.scene??null,resources:c.scope==='economy'?null:expanded.resources??null};
    })};
}
