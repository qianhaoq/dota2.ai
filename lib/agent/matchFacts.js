/**
 * Reader-only projections for the ten seats. No model prompts, display
 * names, account lookups, estimates of who could see whom, or merged logs.
 * The existing flat items array remains unchanged for old clients.
 */
import { buildScoreboard, itemKeyById } from './scoreboard.js';
import { patchForGame } from './patchData.js';
import { skillBuild } from './skillBuild.js';
import { wardPlacers } from './wardReport.js';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';

export const SUPPORT_KEYS = ['ward_observer','ward_sentry','dust','smoke_of_deceit','gem'];
const stat = v => Number.isSafeInteger(v) && v >= 0 ? v : null;
const series = a => Array.isArray(a) && a.length && a.some(v=>stat(v)!=null) ? a.map(stat) : null;
const bit = v => [true,false,0,1].includes(v) ? Boolean(v) : null;
const isKey = s => typeof s==='string' && /^[a-z][a-z0-9_]{0,88}$/.test(s);
const asItem = s => isKey(s) ? s.replace(/^item_/,'') : null;
const slot = v => v===0 ? '' : stat(v)!=null ? itemKeyById(v) : null;
const list = (n,f) => Array.from({length:n},(_,i)=>f(i));
const byTime = (a,b)=>a[0]-b[0];

export function gear(p) {
  return { main:list(6,i=>slot(p['item_'+i])),backpack:list(3,i=>slot(p['backpack_'+i])),
    neutral:slot(p.item_neutral), enchantment:slot(p.item_neutral2),
    scepter:bit(p.aghanims_scepter),shard:bit(p.aghanims_shard) };
}

function damageSources(table, foes, complete) {
  if (!table || typeof table!=='object' || Array.isArray(table) || !Object.keys(table).length) return null;
  const opponents = [], names = new Map(foes);
  let total=0, fromHeroes=0;
  for (const [unit,value] of Object.entries(table)) {
    if (stat(value)==null || !unit) { complete=false; continue; }
    total+=value;
    const hero=names.get(unit);
    if (hero!=null) { fromHeroes+=value; opponents.push([hero,value]); }
  }
  // Keep unresolvable summons, illusions, structures etc. in the residual.
  // Never add a second, overlapping breakdown by ability to the same total.
  const labelled=complete && names.size===5;
  return {total:complete?total:null, enemy:labelled?fromHeroes:null, other:labelled?total-fromHeroes:null,
    sources:opponents.sort((a,b)=>b[1]-a[1])};
}

function catalog(pd) {
  return Object.fromEntries(SUPPORT_KEYS.map(k=>[k,pd.exact?stat(pd.items?.[k]?.cost):null]));
}

// time (including pregame), item, original row. Two rows in a second are
// two events. Null for an absent/incomplete stream, not a zero-spend claim.
function shopRows(raw) {
  if (!Array.isArray(raw) || !raw.length || !raw.every(r=>Number.isFinite(r?.time) && asItem(r.key))) return null;
  return raw.map((r,i)=>[r.time,asItem(r.key),i]).sort(byTime);
}

/** @param {Array<unknown[]> | null} rows
 * @param {Record<string,number|null>} prices
 * @param {Record<string,number> | null} summary */
export function supportPurchases(rows,prices,summary=null) {
  if (!rows) return null;
  let subtotal=0, known=true;
  const orders=SUPPORT_KEYS.map(key=>{
    const times=rows.filter(r=>r[1]===key).map(r=>r[0]);
    const declared=summary && Object.hasOwn(summary,key) ? summary[key] : times.length;
    const quantity=stat(declared)===times.length ? times.length : null;
    const unit=stat(prices?.[key]);
    const estimate=quantity===0 ? 0 : unit!=null && quantity!=null ? unit*quantity : null;
    if (estimate==null) known=false;
    else subtotal+=estimate;
    return {key,times,quantity,unit,estimate};
  });
  return {orders,estimate:known?subtotal:null};
}

// A summary cannot supply buy times or prove that a missing key is zero.
// Keep this separate from the ordered purchase ledger.
function reportedPurchases(table,prices) {
  if (!table || typeof table!=='object' || Array.isArray(table)) return null;
  const entries=SUPPORT_KEYS.flatMap(key=>{
    const quantity=Object.hasOwn(table,key)?stat(table[key]):null;
    const cost=stat(prices?.[key]);
    return quantity==null ? [] : [{key,quantity,estimate:cost!=null ? cost*quantity : null}];
  });
  return entries.length?entries:null;
}

export function readerScoreboard(match) {
  const result=buildScoreboard(match);
  const pd=patchForGame(match.match_id,match);
  const prices=catalog(pd);
  if (result.match.parsed && Array.isArray(match.radiant_xp_adv) && match.radiant_xp_adv.length) {
    result.timeline={ ...result.timeline,radiant_gold_adv:result.timeline?.radiant_gold_adv ?? null,
      radiant_xp_adv:match.radiant_xp_adv.map(v=>Number.isFinite(v)?v:null) };
  }
  result.release=pd.exact ? pd.name : null;
  for (const [i,p] of match.players.entries()) {
    const row=result.players[i];
    const enemy=result.players.filter(q=>q.radiant!==row.radiant && isKey(q.hero.slug))
      .map(q=>['npc_dota_hero_'+q.hero.slug,q.hero.id]);
    const buys=shopRows(p.purchase_log);
    const wardTimes=k=>Array.isArray(p[k]) && p[k].length && p[k].every(r=>Number.isFinite(r?.time))
      ? p[k].map(r=>r.time).sort((a,b)=>a-b) : null;
    row.detail={
      gear:gear(p), taken:damageSources(p.damage_taken,enemy,result.match.parsed),
      earned:series(p.gold_t),healing:stat(p.hero_healing), buys,
      support:supportPurchases(buys,prices,p.purchase),
      reported:buys ? null : reportedPurchases(p.purchase,prices),
      used:{dust:stat(p.item_uses?.dust),smoke_of_deceit:stat(p.item_uses?.smoke_of_deceit)},
      vision:{placed:[stat(p.obs_placed),stat(p.sen_placed)], killed:[stat(p.observer_kills),stat(p.sentry_kills)],
        times:[wardTimes('obs_log'),wardTimes('sen_log')]},
    };
  }
  return result;
}

export function traceShop(trace,i) {
  const actor=trace.names.indexOf(trace.heroes[i].npc);
  if (actor<0 || !Array.isArray(trace.purchases) || !trace.purchases.length) return null;
  const orders=[], seen=new Map();
  for (const row of trace.purchases) {
    if (!Array.isArray(row) || stat(row[1])==null) return null;
    if (row[1]!==actor) continue;
    const [time,,item,source]=row;
    const key=asItem(trace.names[item]);
    if (!Number.isFinite(time) || !key || stat(source)==null) return null;
    const signature=time+'/'+key;
    if (seen.has(source)) {
      if (seen.get(source)!==signature) return null;
      continue;
    }
    seen.set(source,signature);
    orders.push([time,key,source]);
  }
  return orders.length ? orders.sort(byTime) : null;
}

export function studySkills(trace,i,remember=k=>k,study=false) {
  const v=skillBuild(trace,{hero:trace.heroes[i].key});
  const shared=new Set();
  function kind(a) {
    if(a.granted_by) return 'granted';
    if(a.innate) return 'innate';
    if(a.sub_action) return 'linked';
    if(a.linked_with?.length) {
      // skillBuild already verifies that the entire sequences coincide.
      // Keep both icons in the detail view, one point in the compact row.
      const point=[a.ability,...a.linked_with].sort().join('+')+'/'+a.ability_level;
      if(shared.has(point))return 'linked';
      shared.add(point);
    }
    return a.ultimate ? 'ultimate' : 'ability';
  }
  const skills=v.upgrade_timeline?.flatMap(a=>Number.isFinite(a.t) && isKey(a.ability) ?
    [[a.t,remember(a.ability),stat(a.ability_level),stat(a.hero_level),kind(a),
      ...(study&&a.innate&&a.ultimate?[true]:[])]] : []) ?? [];
  const talents=Array.isArray(trace.talents?.[i]) ? trace.talents[i].flatMap(r=>
    Array.isArray(r) && Number.isFinite(r[0]) && isKey(r[1]) && r[1].startsWith('special_bonus_')
      ? [[r[0],remember(r[1]),null,null,'talent']] : []) : [];
  return skills.length || talents.length ? [...skills,...talents].sort(byTime) : null;
}

export function wardPoints(trace) {
  if (!Array.isArray(trace.wards) || !trace.wards.length ||
      !trace.wards.every(Array.isArray) || (Array.isArray(trace.item_uses) && !trace.item_uses.every(Array.isArray))) return null;
  const by=wardPlacers(trace);
  const points=trace.wards.flatMap(([t,end,team,kind,x,y],index)=>
    [t,x,y].every(Number.isFinite) && ['o','s'].includes(kind) && [2,3].includes(team)
      ? [[t,Number.isFinite(end)&&end>=t?end:null,team,kind,x,y,by?.[index]??null,index]] : []);
  return points.length ? points.sort(byTime) : null;
}

// Positions and attribution are independent. A removal without a spawn time,
// a missing coordinate or two possible placers can leave the map useful while
// making an exact per-player total unknowable for that side and ward type.
function wardTotals(trace,points,end,complete) {
  if (!complete || !points || !Array.isArray(trace.item_uses) || !trace.item_uses.length) return null;
  const owner=new Map(points.map(w=>[w[7],w[6]]));
  const counts=trace.heroes.map(()=>[0,0]);
  for (const [index,[time,,team,kind]] of trace.wards.entries()) {
    if (Number.isFinite(time) && time>end) continue;
    if (![2,3].includes(team) || !['o','s'].includes(kind)) return null;
    const j=kind==='o'?0:1;
    const i=owner.get(index);
    if (i==null) {
      for (const [slot,hero] of trace.heroes.entries()) if (hero.team===team) counts[slot][j]=null;
    } else if (counts[i][j]!=null) counts[i][j]++;
  }
  return counts;
}

export function replayFacts(trace,remember,team,end,complete) {
  const ids=trace.heroes.map(h=>heroByKey(h.key)?.id ?? null);
  const seats=new Map(trace.heroes.flatMap((h,i)=>h.npc ? [[h.npc,i]] : []));
  const prices=catalog(patchForGame(trace.match_id));
  const points=wardPoints(trace);
  const placed=wardTotals(trace,points,end,complete);
  const players=trace.heroes.map((h,i)=>{
    const buys=traceShop(trace,i)?.filter(([at])=>at<=end && (trace.t0<=0 || at>=trace.t0)) ?? null;
    buys?.forEach(r=>remember('item_'+r[1]));
    return {hero:h.key,id:ids[i],worth:complete?series(trace.net_worth?.[i]):null,
      buys:buys?.length?buys:null,placed:placed?.[i]??null,
      support:complete && buys?.length?supportPurchases(buys,prices):null,
      skills:complete?studySkills(trace,i,remember):null,taken:null};
  });
  const totals=trace.heroes.map(()=>Object.create(null));
  const hits=[];
  let valid=Array.isArray(trace.damage) && trace.damage.length>0 && seats.size===trace.heroes.length;
  if (valid) for (const [index,row] of trace.damage.entries()) {
    if (!Array.isArray(row) || !Number.isSafeInteger(row[0]) || stat(row[4])==null || trace.names[row[2]]==null) {valid=false;continue;}
    const [s,a,b,k,d]=row;
    const target=seats.get(trace.names[b]);
    if (target==null || s>Math.floor(end) || (trace.t0>0 && s<trace.t0)) continue;
    const source=trace.names[a] || 'other';
    const actor=seats.get(source) ?? null;
    totals[target][source]=(totals[target][source] || 0)+d;
    // One aggregate in a whole second. Never render this as an exact hit or
    // use it as an ability cast. Names only come from the fixed engine keys.
    const key=trace.names[k];
    hits.push([s,actor,target,isKey(key)?remember(key):null,d,index]);
  }
  if (complete && valid) for (const [i,h] of trace.heroes.entries()) {
    const foes=trace.heroes.flatMap((f,j)=>f.team!==h.team && ids[j]!=null?[[f.npc,ids[j]]]:[]);
    players[i].taken=damageSources(totals[i],foes,complete);
  }
  const wards=points?.filter(w=>w[0]<=end && (trace.t0<=0 || w[0]>=trace.t0))
    .map(([time,to,side,...rest])=>[time,to,side===team?'ally':'enemy',...rest]);
  // Retain time-local evidence for the player, independently of whole-game rollups.
  return {complete,players,wards:wards?.length?wards:null,hits:valid && hits.length ? hits.sort(byTime) : null};
}
