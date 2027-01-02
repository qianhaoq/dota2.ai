/**
 * Full-match study, not a language-model verdict. Every seat is read through
 * to the fall of the ancient. Segment ledgers and alternate examples are
 * observations; their effect or the better choice belongs to the reviewer.
 */
import { heroByKey } from '../packages/review-engine/src/staticHeroes.js';
import { classifyDeath, matchFights, AUTO_TRIGGERED_ACTIVE_ABILITIES, isNonCombatAbility } from '../packages/review-engine/src/trace/index.js';
import { gamePatch } from '../lib/agent/patchData.js';
import { laneOf } from '../lib/agent/laneFromReplay.js';
import { uniqueUnit } from '../packages/review-engine/src/trace/tools/decisionSample.js';
import { studySkills, traceShop, wardPoints, SUPPORT_KEYS } from '../lib/agent/matchFacts.js';
import { datedWealth,decisionContext,earlyRoles } from '../lib/agent/study/context.js';
import {readResources,sceneFrames,stageMap} from './hero-study-scenes.mjs';
import {development} from '../lib/agent/study/progression.js';

const integer = n=>Number.isSafeInteger(n)&&n>=0?n:null;
const named = s=>typeof s==='string' && /^[a-z][a-z0-9_]{1,87}$/.test(s);
const inRange = (a,b) => r=>r[0]>=a && r[0]<b;
const chronological = (a,b)=>a[0]-b[0];
const gap = a=>a?.length?a:null;
const sums = rows=>rows?.reduce((n,r)=>n+r[4],0) ?? null;
const rank = {leaderboard:0,immortal:1,pro:2};
export const byTier=(a,b)=>rank[a.tier]-rank[b.tier] || b.match-a.match;

// Split before any hero selection. Every seat, clip and derived statistic
// belongs to the same partition. An ID in more than one input is still one game.
export const partition = id=>id%31===0?'blind':id%31===1?'development':'reference';

export function eligibleSeat(m,p,h) {
  if (!m || !p || !h?.key || p.hero_id!==heroByKey(h.key)?.id || ![2,3].includes(h.team) ||
      p.player_slot!==h.player_index+(h.team===3?123:0) || (p.player_slot<128)!==(h.team===2)) return false;
  const proof=p.evidence;
  const elapsed=proof?.checked_at-m.start_time-m.duration;
  if (!Number.isSafeInteger(elapsed) || elapsed<0) return false;
  if (proof.tier==='pro') return m.source==='pro' && proof.source==='opendota.league' &&
    ['premium','professional'].includes(m.league_tier) && integer(m.leagueid)>0;
  if (m.game_mode!==22 || m.lobby_type!==7 || m.source!=='public' || p.rank_tier!==80) return false;
  return proof.tier==='leaderboard' ? proof.source==='opendota.player.leaderboard_rank' && elapsed<=3600
    : proof.tier==='immortal' && proof.source==='opendota.match.rank_tier';
}

export function prepareStudy(m,t) {
  if(!m || !t || !Number.isSafeInteger(m.start_time) || m.start_time<=0 ||
     !Number.isSafeInteger(m.duration) || !Number.isInteger(t.t0) || !Number.isInteger(t.n) ||
     !Array.isArray(t.names) || !Array.isArray(t.buildings))return null;
  const version=gamePatch(m.match_id,m);
  const end=t.buildings?.find(r=>/^npc_dota_(goodguys|badguys)_fort$/.test(t.names[r[1]]))?.[0];
  if (!version.exact || !version.release || !Number.isSafeInteger(m.match_id) || Number(t.match_id)!==m.match_id ||
      m.duration<1200 || !Number.isFinite(end) || Math.abs(m.duration-end)>3 || t.t0>1 || t.t0+t.n<end ||
      ![true,false].includes(m.radiant_win) || ![t.heroes,m.players,t.states].every(a=>a?.length===10) ||
      !t.states.every(s=>[s?.x,s?.y,s?.level,s?.alive].every(column=>column?.length===t.n)) ||
      new Set(t.heroes.map(h=>h.key)).size!==10 || new Set(m.players.map(p=>p.player_slot)).size!==10 ||
      new Set(m.players.map(p=>p.hero_id)).size!==10 ||
      ![t.damage,t.casts,t.deaths,t.purchases,t.item_uses].every(a=>a?.length)) return null;
  const index=new Map(t.heroes.map((h,i)=>[t.names.indexOf(h.npc),i]));
  index.delete(-1);
  const who=n=>t.heroes[index.get(n)]?.key ?? null;
  const deaths=t.deaths.flatMap((r,j)=>classifyDeath(t,r).real && r[0]<=end && who(r[1])
    ? [[r[0],who(r[2]),who(r[1]),j]]:[]).sort(chronological);
  const wards=wardPoints(t);
  const fights=matchFights(t);
  const roles=earlyRoles(t);
  return {m,t,end,roles,wards,fights,deaths,version,who,index};
}

function activity(game,i) {
  const {m,t,end,who,index,deaths,wards}=game;
  const h=t.heroes[i], hero=h.key, me=t.names.indexOf(h.npc);
  const p=m.players.find(x=>x.hero_id===heroByKey(hero)?.id);
  if (!eligibleSeat(m,p,h) || me<0) return null;
  const skills=studySkills(t,i,undefined,true);
  const shop=traceShop(t,i);
  const state=t.states?.[i];
  const last=Math.floor(end)-t.t0+1;
  if (!skills?.length || !shop?.length || !state?.level?.length || !state?.x || !state?.y ||
      !state.level.slice(0,65).some(n=>n>0) || !state.level.slice(last-90,last).some(n=>n>0)) return null;
  // A full-size column may contain a hole in the middle of the game.
  // Reject that seat. Death is an observation; an absent state is not.
  for(let k=-t.t0;k<last-1;k++){
    if (![0,1].includes(state.alive[k]) || (state.alive[k]===1 &&
        (!Number.isFinite(state.x[k]) || !Number.isFinite(state.y[k])))) return null;
  }
  const upgrades=skills.filter(inRange(-Infinity,end+.001));
  if(!upgrades.length)return null;
  const casts=t.casts.flatMap(([s,a,k,b],j)=>a===me && s<=end && named(t.names[k]) &&
    !isNonCombatAbility(t.names[k]) && !AUTO_TRIGGERED_ACTIVE_ABILITIES.has(t.names[k])
    ? [[s,t.names[k],who(b),'cast',j]] : []);
  if (!casts.length) return null;
  const uses=t.item_uses.flatMap(([s,a,k,,b],j)=>a===me && s<=end && named(t.names[k]) ? [[s,t.names[k],who(b),'item_use',j]] : []);
  const held=Object.entries(t.items?.[i]||{}).flatMap(([key,x])=>{
    const since=x.held?.[0]?.[0];
    return key.startsWith('item_') && named(key) && Number.isFinite(since) && since<=end?[[since,key.slice(5)]]:[];
  }).sort(chronological);
  const placed=wards?.filter(r=>r[6]===i && r[0]<=end).map(([s,,side,k,x,y,,j])=>[s,k,x,y,j]);
  const incoming=[],outgoing=[];
  for (const [s,a,b,k,d] of t.damage) {
    if (s>end || !Number.isFinite(d)) continue;
    if (b===me) incoming.push([s,who(a),hero,t.names[k]??null,d]);
    if (a===me && index.has(b) && t.heroes[index.get(b)].team!==h.team) outgoing.push([s,hero,who(b),t.names[k]??null,d]);
  }
  const targets=new Set(t.heroes.filter(o=>o.team!==h.team).map(o=>o.key));
  return {p,h,hero,me,skills:upgrades,shop:shop.filter(r=>r[0]<=end),casts,uses,held,placed,incoming,outgoing,targets,
    kills:deaths.filter(r=>r[1]===hero && targets.has(r[2])),lost:deaths.filter(r=>r[2]===hero)};
}

export function structure(game,i,{query=false}={}) {
  const active=activity(game,i);
  if (!active) return null;
  const {m,t,end,roles,version,fights}=game;
  const {p,h,hero,me,skills,shop,uses,held,placed,incoming,outgoing,kills,lost}=active;
  const role=roles.get(i);
  const graph=t.net_worth?.[i];
  const lastHit=s=>integer(t.creep_kills?.filter(r=>r[1]===me && r[0]<s && integer(r[3])!=null).at(-1)?.[3]);
  const fightRows=fights.flatMap(f=>{
    const a=f.from-5,b=f.to+5;
    const involved=[...incoming,...outgoing,...kills,...lost].some(inRange(a,b));
    if (!involved) return [];
    return [[f.from,f.to,sums(outgoing.filter(inRange(a,b))),sums(incoming.filter(inRange(a,b)))]];
  });
  const gaps=[];
  if (!role) gaps.push('role');
  if (!uniqueUnit(t,i)) gaps.push('ambiguous_body');
  if (!graph?.length) gaps.push('net_worth');
  if (!placed?.length) gaps.push('no_attributed_ward_rows');
  const itemUses=uses.filter(r=>SUPPORT_KEYS.includes(r[1].slice(5)) || r[1]==='item_ward_dispenser');
  // A support purchase, a placement and an item activation are separate streams.
  const anchors=anchorActions(active).filter(e=>e[0]>600.5);
  // The test protocol selects the first observed action after each milestone
  // regardless of winner, nearby pressure or response. For a reference seat
  // retain the entire forward sample, not just the three query times.
  const sample=query ? anchors.filter((event,index)=>index===0 ||
    [1200,1800].some(mark=>event[0]>=mark && anchors[index-1]?.[0]<mark)) : anchors;
  return {match:m.match_id,seat:i,tier:p.evidence.tier,source:p.evidence.source,checked:p.evidence.checked_at,
    ended:m.start_time+m.duration,server:m.server_cluster ?? null,
    ...(m.source==='pro'?{league:m.leagueid,leagueTier:m.league_tier}:{}),
    start:m.start_time,build:integer(t.build),duration:end,release:version.release,hotfix:version.hotfix??null,
    hero,role:role?.pos??null,confidence:role?.confidence??null,lane:laneOf(t,i)??null,
    won:m.radiant_win===(h.team===2),kda:[integer(p.kills),integer(p.deaths),integer(p.assists)],
    stats:{damage:integer(p.hero_damage),taken:incoming.length?sums(incoming):null,tower:integer(p.tower_damage),heal:integer(p.hero_healing),
      net:integer(p.net_worth),lastHits:integer(p.last_hits),denies:integer(p.denies),gpm:integer(p.gold_per_min)},
    farm:[300,600,900,1200,1800,2400].filter(s=>s<end).map(s=>{
      const {net,netAt}=datedWealth(t,i,s);
      return [s,net,lastHit(s),netAt];
    }),
    skills,held:gap(held),purchases:shop.filter(r=>SUPPORT_KEYS.includes(r[1])),uses:gap(itemUses),
    wards:gap(placed),fights:gap(fightRows),gaps,examples:sample.map(e=>describeMove(game,i,active,e)),
    ...(!query?{development:development(game,i,active)}:{})};
}

function alternateBuild(a,b) {
  const early=row=>new Set((row.held??[]).filter(r=>r[0]>90 && r[0]<=1200).map(r=>r[1]));
  const x=early(a),y=early(b);
  return [...x].some(k=>!y.has(k)) || [...y].some(k=>!x.has(k));
}

export function selectReads(rows) {
  const seen=new Set(),counts=new Map();
  const pool=rows.filter(r=>r.tier!=='pro' && r.role!=null && !seen.has(r.match) && seen.add(r.match)).sort(byTier);
  if (pool.length<3) return [];
  // A less common role may be the newest game. Prefer the most represented
  // position, then verified ranked samples and a contrasting equipment path.
  for(const r of pool)counts.set(r.role,(counts.get(r.role)??0)+1);
  const size=Math.max(...counts.values());
  const first=pool.find(r=>counts.get(r.role)===size);
  const peers=pool.filter(r=>r.match!==first.match && r.role===first.role);
  const second=peers.find(r=>alternateBuild(first,r)) ?? peers[0] ?? pool.find(r=>r.match!==first.match);
  const other=pool.filter(r=>![first.match,second.match].includes(r.match));
  // Preserve a contrasting result, including a loss when the pair won.
  const different=other.filter(r=>r.won!==first.won && first.won===second.won);
  const third=different.find(r=>r.role===first.role)??different[0]??
    other.find(r=>r.role===first.role && !r.won)??other.find(r=>r.role===first.role)??other[0];
  return [first,second,third];
}

// Choose review anchors using a single forward scan. Never condition the
// retrieval index on a kill, subsequent damage or a future item's timing.
function anchorActions(active,full=false) {
  const {uses,casts,skills}=active;
  const ults=new Set(skills.filter(r=>r[4]==='ultimate'||r[5]===true).map(r=>r[1]));
  const anchors=[];
  for (const event of [...casts,...uses].sort(chronological)) {
    const [at,key,target,kind]=event;
    if (at<90 || (anchors.at(-1)?.[0]??-Infinity)>at-75) continue;
    if (kind==='item_use' && !target && !/blink|black_king_bar|smoke_of_deceit|ward_|dust|force_staff|tpscroll/.test(key)) continue;
    if (!target && !ults.has(key) && kind==='cast' && at-(anchors.at(-1)?.[0]??0)<150) continue;
    anchors.push(event);
  }
  if (!full) return anchors;
  // Keep the independent time sample, then union every logged active
  // ultimate by row identity. An adjacent ward, jump or second cast must
  // never evict one. Don't use damage or outcomes to select examples.
  const spells=casts.filter(([at,key])=>at>=0 && ults.has(key));
  return [...new Set([...anchors,...spells])].sort(chronological);
}

function describeMove(game,i,active,event) {
  const {t,roles,end,deaths}=game;
  const {incoming,outgoing,uses,casts}=active;
  const [s,key,target,kind,j]=event;
  const before=decisionContext(t,i,s,{roles});
  const to=Math.min(end,s+12);
  const during=inRange(s,to);
  // Damage is binned by second, so count only bins wholly after the
  // decision, and identify the actual bounds next to the totals.
  const damage=inRange(Math.ceil(s),Math.floor(to));
  const after={to, damageFrom:Math.ceil(s),damageUntil:Math.floor(to),
    dealt:Math.floor(to)>Math.ceil(s)?sums(outgoing.filter(damage)):null,
    taken:Math.floor(to)>Math.ceil(s)?sums(incoming.filter(damage)):null,
    actions:gap([...casts,...uses].filter(r=>r[0]>s && r[0]<to).sort(chronological).slice(0,3)),
    deaths:gap(deaths.filter(during))};
  const move={key,target};
  return {ref:'log:'+kind+':'+j,before,move,after,resources:readResources(t,i,s,to,move,before),
    scene:sceneFrames(t,i,s,to)};
}

/** Five-minute ledgers cover every second including draft-horn purchases.
 * Each decision carries a prefix, the exact row, and an independent outcome.
 * Alternative choices are linked to other recordings by the compiler. */
export function readGame(game,i) {
  const active=activity(game,i);
  if (!active) return null;
  const {t,end,m}=game;
  const {hero,me,skills,casts,uses,held,placed,incoming,outgoing,kills,lost,shop}=active;
  const stages=[];
  for (let start=0;start<end;start+=300) {
    const finish=Math.min(end,start+300);
    const within=inRange(start===0?-Infinity:start,finish===end?end+.001:finish);
    const pos=[];
    for (let s=start;s<finish;s++) {
      const j=s-t.t0, state=t.states[i];
      if (state?.alive?.[j]===1 && Number.isFinite(state.x?.[j]) && Number.isFinite(state.y?.[j])) pos.push(j);
    }
    const hand=held.filter(within);
    const lh=integer(t.creep_kills?.filter(r=>r[1]===me && r[0]<finish && integer(r[3])!=null).at(-1)?.[3]);
    const segment={from:start,to:finish,positions:uniqueUnit(t,i)?pos.length:null,
      ...stageMap(t,i,start,finish,finish===end),...datedWealth(t,i,finish),
      level:integer(t.states[i]?.level?.[Math.floor(finish)-t.t0]),lh,
      // Keep raw changes for the audit, count a linked spell only once.
      skills:skills.filter(within).length,
      points:skills.filter(r=>within(r) && ['ability','ultimate','talent'].includes(r[4])).length,
      acquired:hand.length,buys:shop.filter(within).length,
      actions:casts.filter(within).length,uses:uses.filter(within).length,
      wards:placed?.filter(within).length??null, kills:kills.filter(within).map(r=>r[0]),deaths:lost.filter(within).map(r=>r[0]),
      direct:sums(outgoing.filter(within)),taken:sums(incoming.filter(within))};
    stages.push(segment);
  }
  const cases=anchorActions(active,true).map(e=>describeMove(game,i,active,e));
  if (!stages.length || !cases.length) return null;
  return {revision:1,method:'full_trace',match:m.match_id,hero,until:end,stages,cases};
}
