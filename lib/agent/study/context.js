/** Prefix-only information shared by the offline compiler and live lookup.
 * Do not use stateAt here: it may select a later, closer sample. A whole
 * second in the ordinary trace can contain a sample rounded back by 0.5s.
 */
import { traceRegion } from '../../../packages/review-engine/src/trace/index.js';
import { uniqueUnit } from '../../../packages/review-engine/src/trace/tools/decisionSample.js';
import { inferTeamRolesFromReplay } from '../roleFromReplay.js';
import { laneOf } from '../laneFromReplay.js';

const key = s => typeof s==='string' && /^[a-z][a-z0-9_]{0,87}$/.test(s);
const positive = n => Number.isFinite(n) && n>0;
const valid = x => Number.isFinite(x) ? x : null;
const active = (ranges,at) => Array.isArray(ranges) && ranges.some(r=>
  Array.isArray(r) && Number.isFinite(r[0]) && r[0]<at && Number.isFinite(r[1]) && r[1]>=at);

/** Latest dated observation, never interpolate one hero's wealth. A kill
 * counter has no synchronized team total. Keep the observation's own clock. */
export function datedWealth(t,i,at) {
  const minute=Math.floor(at/60)-1;
  const m=minute>=0 && t.net_worth?.length===10 ? t.net_worth[i]?.[minute]:null;
  let net=Number.isSafeInteger(m) && m>=0 ? m:null;
  let netAt=net==null?null:minute*60;
  const actor=t.names.indexOf(t.heroes[i].npc);
  if(actor>=0 && Array.isArray(t.creep_kills)) for(const event of t.creep_kills) {
    const when=event?.[0], n=event?.[4];
    if(event?.[1]!==actor || !Number.isFinite(when) || when<0 || when>=at ||
        !Number.isSafeInteger(n) || n<0 || (netAt!=null && when<=netAt))continue;
    net=n;netAt=when;
  }
  return {net,netAt};
}

export function earlyRoles(trace) {
  // Use the same role method for references and the query, including a
  // hard cut on ward placers, a tie breaker normally computed over the match.
  const cut=(rows,before=600)=>Array.isArray(rows) ? rows.filter(r=>Array.isArray(r) && Number.isFinite(r[0]) && r[0]<before) : null;
  const early={...trace, wards:cut(trace.wards), item_uses:cut(trace.item_uses), creep_kills:cut(trace.creep_kills),
    gold:cut(trace.gold,10), net_worth:null};
  const seats = new Map();
  for (const team of [2,3]) {
    const {roles}=inferTeamRolesFromReplay(early,team);
    if (roles) for (const [i,role] of roles.entries()) seats.set(i,role);
  }
  return seats;
}

// These two engine keys can represent multiple bodies under a single seat.
// A repeated hero in a custom match is unsafe even for this narrow view.
export const hasMultipleBodies=hero=>hero==='meepo' || hero==='arc_warden';
export function economicObservation(q) {
  return q?.scope==='economy' && hasMultipleBodies(q.hero) && q.role && q.at>600.5 &&
    Number.isFinite(q.net) && q.net>=0 && Number.isFinite(q.netAt) && q.netAt<q.at &&
    q.held?.length>0 && q.sampled==null && q.hp==null && q.ally==null && q.enemy==null &&
    q.level==null && q.region==null && q.mana==null && q.control==null && q.prior==null;
}

export function decisionContext(t,i,at,{roles,includeTies=false}={}) {
  if (!Number.isFinite(at) || at<0 || !t?.heroes?.[i]) return null;
  const h=t.heroes[i], hero=h.key;
  const known=r=>Array.isArray(r) && Number.isFinite(r[0]) && (includeTies ? r[0]<=at : r[0]<at);
  const when=Math.ceil(at-.5)-1;
  const k=when-t.t0;
  const atPoint=j=>{
    const s=t.states?.[j];
    if (!s || k<0 || !uniqueUnit(t,j) || s.alive?.[k]!==1 || ![s.x?.[k],s.y?.[k]].every(Number.isFinite)) return null;
    if (t.deaths?.some(d=>known(d) && d[0]>=when && t.names[d[1]]===t.heroes[j].npc)) return null;
    return {x:s.x[k],y:s.y[k],level:valid(s.level?.[k]),hp:valid(s.hp?.[k]),max:valid(s.max_hp?.[k]),mana:valid(s.mana?.[k])};
  };
  const self=atPoint(i);
  const perSide=[[],[]];
  if (self) for (const [j,seat] of t.heroes.entries()) {
    if (i===j) continue;
    const point=atPoint(j);
    if (point) perSide[seat.team===h.team ? 0 : 1].push(Math.round(Math.hypot(point.x-self.x,point.y-self.y)));
  }
  const minute=Math.floor(at/60)-1;
  const graph=minute>=0 && t.net_worth?.length===10 ? t.net_worth.map(row=>valid(row?.[minute])) : null;
  const {net,netAt}=datedWealth(t,i,at);
  const lead=graph?.every(v=>v!=null) ? graph.reduce((s,v,j)=>s+(t.heroes[j].team===h.team?v:-v),0) : null;
  // Names of objects present at the cut, never durations or the time at
  // which something will be ready. Tie handling only affects log events.
  const held=t.items?.[i] && Object.entries(t.items[i]).flatMap(([name,item])=>
    key(name)&&name.startsWith('item_')&&active(item?.held,at)?[name.slice(5)]:[]).sort();
  const role=at>600.5 ? (roles ?? earlyRoles(t)).get(i) : null;
  if(hasMultipleBodies(hero) && h.npc && !t.heroes.some((other,j)=>j!==i && (other.key===hero||other.npc===h.npc))) {
    return {hero,at,role:role?.pos??null,scope:'economy',lane:null,sampled:null,region:null,level:null,
      hp:null,mana:null,ally:null,enemy:null,minute:graph?.[i]!=null?minute:null,net,netAt,lead,
      held:held?.length?held:null,control:null,prior:null};
  }
  const control=t.controls?.[i] && Object.entries(t.controls[i]).flatMap(([name,r])=>key(name)&&active(r,at)?[name]:[]).sort();
  const actions=[];
  const seatByNpc=new Map(t.heroes.map((s,index)=>[s.npc,index]));
  for (const rows of [t.casts,t.item_uses]) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!known(row) || row[0]<at-6) continue;
      const caster=seatByNpc.get(t.names[row[1]]),name=t.names[row[2]];
      if (caster==null || !key(name)) continue;
      const side=caster===i?'me':t.heroes[caster].team===h.team?'ally':'enemy';
      actions.push([row[0],side,name]);
    }
  }
  const nearby=group=>group?.length ? Math.min(...group) : null;
  const hp=self && positive(self.max) && self.hp!=null ? Math.round(self.hp/self.max*100) : null;
  return {hero,at,role:role?.pos ?? null,lane:role ? laneOf(t,i) ?? null : null,
    sampled:self?when:null,region:self?traceRegion(self.x,self.y)
      .replace(/^radiant_/,h.team===2?'ally_':'enemy_').replace(/^dire_/,h.team===3?'ally_':'enemy_'):null,
    level:self?.level ?? null,
    hp,mana:self?.mana ?? null,ally:nearby(perSide[0]),enemy:nearby(perSide[1]),
    minute:graph?.[i]!=null?minute:null,net,netAt,lead,held:held?.length ? held:null,
    control:control?.length ? control:null, prior:actions.length ? actions.sort((a,b)=>a[0]-b[0]).slice(-5) : null};
}
