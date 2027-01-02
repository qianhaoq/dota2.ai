/**
 * Retrospective explanation for a single seat, separate from the prefix
 * used for nearest-neighbour search. Preserve the actors, the resource
 * ledger and the timed exchanges so that an editor can question a story.
 */
import { laneFromReplay, laneOf } from '../laneFromReplay.js';
import { goldBySource, GOLD_SOURCES } from '../goldSources.js';
import { uniqueUnit } from '../../../packages/review-engine/src/trace/tools/decisionSample.js';
import { AUTO_TRIGGERED_ACTIVE_ABILITIES, isNonCombatAbility, traceRegion } from '../../../packages/review-engine/src/trace/index.js';
import { patchForGame } from '../patchData.js';

const ordered=(a,b)=>a[0]-b[0];
const key=x=>typeof x==='string' && /^[a-z][a-z0-9_]{1,87}$/.test(x);
const nonempty=x=>x.length?x:null;
const integer=x=>Number.isSafeInteger(x)&&x>=0?x:null;
const total=x=>x.every(Number.isFinite)?x.reduce((a,b)=>a+b,0):null;
const relative=(k,team)=>k.replace(/^radiant_/,team===2?'ally_':'enemy_').replace(/^dire_/,team===3?'ally_':'enemy_');
const validGold=t=>Array.isArray(t.gold)&&t.gold.length>0&&t.gold.every(r=>
  Array.isArray(r)&&r.slice(0,4).length===4&&r.slice(0,4).every(Number.isFinite));
const inRange=(s,a,b)=>s>=a&&s<b;

// Keep this calculation identical to lane_report, including pre-horn
// rewards, the starting purse, passive income, selling and death losses.
function income(t,ids,first,end) {
  if(!ids.length || !ids.every(i=>i>=0))return null;
  const g=goldBySource(t,ids,first===0?-Infinity:first,end);
  if(!g)return null;
  return GOLD_SOURCES.map(k=>g[k]);
}

function state(t,j,s,team,known) {
  if(!known[j])return null;
  const v=t.states[j],k=s-t.t0;
  if(v?.alive?.[k]!==1||!Number.isFinite(v.x?.[k])||!Number.isFinite(v.y?.[k]))return null;
  const x=v.x[k],y=v.y[k];
  return {x,y,region:relative(traceRegion(x,y),team)};
}

function presence(t,j,start,stop,known,team) {
  if(!known[j])return {dead:null,places:null};
  const places=new Map();
  let dead=0,complete=true;
  for(let s=start;s<stop;s++){
    if(t.states[j]?.alive?.[s-t.t0]===0){dead++;continue;}
    const here=state(t,j,s,team,known);
    if(!here){complete=false;continue;}
    places.set(here.region,(places.get(here.region)??0)+1);
  }
  return {dead:complete?dead:null,places:nonempty([...places].sort((a,b)=>b[1]-a[1]).slice(0,3))};
}

// Contacts are measured independently of lane assignment. A mid can be
// responsible for a side-lane death with no change to the lane pairing.
function nearby(t,i,j,known,team) {
  if(!known[i]||!known[j]||i===j)return null;
  const count=[0,0],seen=[0,0],range=[null,null];
  for(let s=60;s<600;s++){
    const a=state(t,i,s,team,known),b=state(t,j,s,team,known);
    if(!a||!b)continue;
    const q=s<300?0:1;
    seen[q]++;
    if((a.x-b.x)**2+(a.y-b.y)**2>1600**2)continue;
    count[q]++;range[0]??=s;range[1]=s;
  }
  if(!seen[0]&&!seen[1])return null;
  return {seconds:count.map((n,k)=>seen[k]>0?n:null),first:range[0],last:range[1]};
}

function hitCount(t,n,at) {
  if(!t.creep_kills?.length||n<0)return [null,null];
  const rows=t.creep_kills.filter(r=>r[0]<at&&r[1]===n);
  const last=rows.findLast(r=>integer(r[3])!=null);
  return [rows.length?integer(last?.[3]):0,rows.some(r=>r[2]==='u')?null:rows.filter(r=>r[2]==='d').length];
}

function position(t,j,s,team,known) {
  return state(t,j,s,team,known)?.region??null;
}

function laneLedger(game,i,roster,ids,known,gold) {
  const {t}=game, team=t.heroes[i].team;
  const members=roster.flatMap(([,,,lane],j)=>lane&&lane===roster[i][3]?[j]:[]);
  const allies=members.filter(j=>roster[j][1]==='ally'),enemies=members.filter(j=>roster[j][1]==='enemy');
  const card=gold?laneFromReplay(t,i):null;
  const valid=card?.lane_gold_earned_before_10_00!=null&&enemies.length&&allies.length;
  const gain=(seats,s)=>income(t,seats.map(j=>ids[j]),0,s);
  const at=valid?[5,10].map(m=>[gain(allies,m),gain(enemies,m)]):null;
  const differential=valid?Array.from({length:10},(_,m)=>total(gain(allies,m+1))-total(gain(enemies,m+1))):null;
  const primary=roster.map((_,j)=>{
    const credit=gold?[5,10].map(m=>income(t,[ids[j]],0,m)):null;
    // Keep pre-horn rewards separate. The existing score at 01:00 includes
    // them, but an event at 00:30 cannot explain money earned before 00:00.
    const minutes=valid&&members.includes(j)?Array.from({length:11},(_,m)=>{
      const entry=goldBySource(t,[ids[j]],m?m-1:-Infinity,m);
      return GOLD_SOURCES.map(k=>entry[k]);
    }):null;
    const marks=[300,600].map(s=>{
      const v=t.states[j],k=s-t.t0;
      return [...hitCount(t,ids[j],s),integer(v?.level?.[k]),integer(v?.xp?.[k])];
    });
    const dead=[0,300].map(s=>presence(t,j,s,s+300,known,team).dead);
    return {credit,minutes,marks,dead,near:nearby(t,i,j,known,team)};
  });
  const result=valid?card.lane_result:null;
  if(valid && (total(at[1][0])!==card.lane_gold_earned_before_10_00.my_team ||
    total(at[1][1])!==card.lane_gold_earned_before_10_00.enemy))throw Error('Mismatch with replay lane report');
  return {members,primary,at,differential,result,gap:result?null:card?.unknown??'unverified_lane'};
}

export function damageRows(game){
  const {t,index}=game;
  if(!t.damage?.length)return null;
  const out=[];
  for(const [id,[s,a,b,k,n]] of t.damage.entries()){
    const h=index.get(a),d=index.get(b);
    if(h==null||d==null||t.heroes[h].team===t.heroes[d].team||!Number.isFinite(n)||n<=0)continue;
    out.push([s,h,d,key(t.names[k])?t.names[k]:null,n,id]);
  }
  return out.sort(ordered);
}

// Name only credited hero damage. A time window can include pressure from
// several people. A contribution is not necessarily an assist or the cause.
function exchanges(rows,i,start,end) {
  if(!rows)return null;
  const totals=new Map();
  for(const [s,a,b,k,n,j] of rows) {
    if(!inRange(s,start,end)||(a!==i&&b!==i))continue;
    const enemy=a===i?b:a;
    const rec=totals.get(enemy)??[enemy,0,0,null,null];
    const at=a===i?1:2;
    rec[at]+=n;
    if(!rec[at+2]||n>rec[at+2][2])rec[at+2]=[s,k,n,j];
    totals.set(enemy,rec);
  }
  return nonempty([...totals.values()].sort((a,b)=>b[1]+b[2]-a[1]-a[2]));
}

function interruptions(t,victim,at,ids,foes,known){
  if(!known[victim]||!Array.isArray(t.creep_kills)||!t.creep_kills.length||ids[victim]<0)return null;
  const list=t.creep_kills.filter(r=>r[2]==='l'&&r[0]>=0&&r[0]<600);
  const before=list.findLast(r=>r[1]===ids[victim]&&r[0]<at);
  const after=list.find(r=>r[1]===ids[victim]&&r[0]>at);
  if(!before || !after || before[0]>=after[0])return null;
  const parallel=foes.map(j=>[j,list.filter(r=>r[1]===ids[j]&&r[0]>before[0]&&r[0]<after[0]).length]);
  return [before[0],after[0],parallel];
}

function casualties(game,i,ledger,roster,ids,known,damage) {
  const {t,deaths}=game,team=t.heroes[i].team;
  const atKey=k=>roster.findIndex(([h])=>h===k);
  const involved=new Set([i,...ledger.members]);
  const events=[];
  for(const [s,killedBy,died,j] of deaths){
    if(s<0||s>=600)continue;
    const a=atKey(killedBy),b=atKey(died);
    if(b<0)continue;
    // Damage timestamps are whole seconds. Show bins explicitly and
    // avoid claiming a within-second order relative to the killing blow.
    const first=Math.max(0,Math.floor(s)-7),last=Math.floor(s)+1;
    const window=damage?.filter(r=>r[2]===b&&inRange(r[0],first,last));
    if(!involved.has(b)&&!involved.has(a)&&!window?.some(r=>r[1]===i))continue;
    const leaders=new Map();
    for(const [time,h,,spell,n,raw] of window??[]){
      const v=leaders.get(h)??[h,0,null];
      v[1]+=n;
      if(!v[2]||v[2][2]<n)v[2]=[time,spell,n,raw];
      leaders.set(h,v);
    }
    const foes=ledger.members.filter(h=>roster[h][1]!==roster[b][1]);
    const moves=[];
    for(const kind of ['casts','item_uses']){
      for(const [id,r] of (t[kind]??[]).entries()){
        if(r[0]<first || r[0]>s)continue;
        const user=game.index.get(r[1]),target=game.index.get(r[kind==='casts'?3:4]);
        const name=t.names[r[2]];
        if(user==null||!key(name)||isNonCombatAbility(name)||AUTO_TRIGGERED_ACTIVE_ABILITIES.has(name))continue;
        if(user!==b&&user!==a&&target!==b&&user!==i&&!leaders.has(user))continue;
        moves.push([r[0],user,name,target??null,id]);
      }
    }
    events.push({at:s,killer:a<0?null:a,victim:b,ref:j,
      moves:nonempty(moves.sort(ordered)),
      region:position(t,b,Math.ceil(s-.5)-1,team,known),
      sources:nonempty([...leaders.values()].sort((x,y)=>y[1]-x[1])),
      farm:involved.has(b)&&foes.length&&roster[b][2]!=null&&roster[b][2]<=3?
        interruptions(t,b,s,ids,foes,known):null});
  }
  return nonempty(events);
}

function itemSteps(game,active){
  const {end,m}=game;
  const patch=patchForGame(m.match_id,m);
  const eligible=patch.exact?patch.items:null;
  const first=new Set();
  const shop=active.shop.filter(r=>r[0]<end);
  const steps=active.held.flatMap(([s,k])=>{
    const data=eligible?.[k];
    if(!(s<end) || !data || first.has(k)||k.startsWith('recipe_')||!(data.cost>0))return [];
    first.add(k);
    const used=active.uses.filter(u=>u[1]==='item_'+k&&u[0]>=s-.35&&u[0]<end);
    const completed=!!data.components?.length;
    if(!completed && !used.length && !data.abilities?.some(a=>a.type==='active') && k!=='boots')return [];
    // A logged component purchase doesn't tell us when it was combined.
    const buys=shop.filter(r=>r[1]===k&&r[0]<=s+.1);
    return [[s,k,completed,buys[0]?.[0]??null,used.length?used[0].slice(0,3).concat(used[0][4]):null,used.length||null]];
  });
  return {steps:nonempty(steps),opening:nonempty(shop.filter(r=>r[0]<0).map(([s,k])=>[s,k])),
    orders:nonempty(shop.filter(r=>r[0]>=0).map(([s,k])=>[s,k]))};
}

function rotations(game,i,ids,known,damage,active,gold){
  const {t,end,deaths}=game, team=t.heroes[i].team;
  const out=[];
  for(let from=600;from<Math.min(end,1800);from+=300){
    const to=Math.min(end,from+300);
    const period=s=>inRange(s,from,to);
    const places=presence(t,i,from,to,known,team);
    const movements=[];
    for(const s of [from+30,from+90,from+150,from+210,from+270]){
      if(!known[i]||s>=to)continue;
      const p=position(t,i,s,team,known);
      movements.push([s,p]);
    }
    const next=gold&&to-from>=60?income(t,[ids[i]],from/60,Math.floor(to/60)):null;
    const encounters=exchanges(damage,i,from,Math.floor(to));
    const objectives=[];
    for(const [j,[s,k,attacker]] of (t.buildings??[]).entries()){
      const parts=/^npc_dota_(goodguys|badguys)_(tower\d_(?:bot|mid|top)|.*_rax_(?:bot|mid|top))$/.exec(t.names[k]);
      if(!period(s)||!parts)continue;
      const owner=parts[1]==='goodguys'?2:3;
      objectives.push([s,parts[2],owner===team?'ally':'enemy',attacker===2||attacker===3?attacker===team?'ally':'enemy':null,
        position(t,i,Math.ceil(s-.5)-1,team,known),j]);
    }
    for(const [j,[s,,owner]] of (t.roshan_kills??[]).entries()){
      if(period(s))objectives.push([s,'roshan',null,owner===2||owner===3?owner===team?'ally':'enemy':null,
        position(t,i,Math.ceil(s-.5)-1,team,known),j]);
    }
    const hero=t.heroes[i].key;
    const deathsIn=deaths.filter(([s,a,b])=>period(s)&&(a===hero||b===hero)).map(([s,a,b,j])=>[s,a,b,j]);
    const tp=active.uses.filter(u=>period(u[0])&&/^item_(tpscroll|travel_boots(_2)?)$/.test(u[1])).map(([s,k,,,j])=>{
      const after=Math.ceil(s)+6;
      return [s,k,position(t,i,Math.ceil(s-.5)-1,team,known),after<to?position(t,i,after,team,known):null,j];
    });
    const wards=active.placed?.filter(r=>period(r[0]));
    const spells=active.casts.filter(r=>period(r[0]));
    const origins=new Map();
    for(const [s,k,target,,j] of spells){
      if(!origins.has(k))origins.set(k,[]);
      origins.get(k).push([s,target,j]);
    }
    const castGroups=[...origins].map(([k,group])=>{
      const targets=new Map();
      for(const [,h] of group)if(h)targets.set(h,(targets.get(h)??0)+1);
      return [k,group.length,group[0],nonempty([...targets].sort((a,b)=>b[1]-a[1]))];
    });
    out.push({from,to,...places,movement:nonempty(movements),earned:next,against:encounters,objectives:nonempty(objectives.sort(ordered)),
      teleports:nonempty(tp),encounters:nonempty(deathsIn),casts:nonempty(castGroups),wards:wards?.length??null});
  }
  return out;
}

/** Game identifies all ten observed heroes. Only the focal seat is an
 * admitted high-level sample. Other seats never inherit that qualification. */
export function development(game,i,active){
  const {t,roles}=game, team=t.heroes[i].team;
  const ids=t.heroes.map(h=>t.names.indexOf(h.npc));
  const known=t.heroes.map((_,j)=>uniqueUnit(t,j));
  const roster=t.heroes.map(({key,team:other},j)=>[key,team===other?'ally':'enemy',roles.get(j)?.pos??null,laneOf(t,j)??null]);
  const gold=validGold(t)&&ids.every(n=>n>=0);
  const ledger=laneLedger(game,i,roster,ids,known,gold);
  const damage=damageRows(game);
  const trades=[0,300].map(from=>exchanges(damage,i,from,from+300));
  const losses=casualties(game,i,ledger,roster,ids,known,damage);
  const earlyActions=active.casts.filter(r=>r[0]<600).map(([at,k,target,,j])=>[at,k,target,j]);
  const start=active.uses.filter(r=>r[0]<600).map(([at,k,target,,j])=>[at,k,target,j]);
  const after=rotations(game,i,ids,known,damage,active,gold);
  const towers=(t.buildings??[]).flatMap(([s,k,attacker],j)=>{
    const m=/^npc_dota_(goodguys|badguys)_(tower\d_(?:bot|mid|top))$/.exec(t.names[k]);
    return s>=0&&s<600&&m?[[s,m[2],(m[1]==='goodguys'?2:3)===team?'ally':'enemy',
      attacker===2||attacker===3?attacker===team?'ally':'enemy':null,j]]:[];
  });
  return {roster,ledger,trades,losses,towers:nonempty(towers),spells:nonempty(earlyActions),uses:nonempty(start),
    ...itemSteps(game,active),after};
}
