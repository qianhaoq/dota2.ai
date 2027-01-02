import { patchForGame } from '../patchData.js';

const order=([a,x],[b,y])=>y-x || a.localeCompare(b);
/** A count of individual games with an observed opening or item at a fixed
 * horizon. A player's missing stream is excluded from that denominator.
 * Professional teams, the reviewed game and other positions never enter. */
export function roleProfile(data,query,omit) {
  if(!query?.role||!Number.isSafeInteger(omit)||omit<=0)return null;
  const peers=data.rows.filter(r=>r.hero===query.hero && r.role===query.role && r.tier!=='pro' &&
    r.match!==omit && r.hotfix===data.hotfix && r.release===data.release);
  if(!peers.length)return null;
  const first=new Map(),items=new Map();
  const increment=(m,k)=>m.set(k,(m.get(k)??0)+1);
  const horizon=Math.min(1200,Math.floor(query.at/300)*300);
  const patch=patchForGame(omit);
  let openings=0,samples=0;
  for(const r of peers) {
    const picks=r.skills?.filter(([at,,,lv,kind])=>at<query.at && lv>=1 && kind==='ability');
    if(picks?.[0]?.[3]===1 && picks.filter(x=>x[3]===1).length===1) {
      increment(first,picks[0][1]);openings++;
    }
    if (!patch.exact || patch.name!==data.release || !r.held?.length || horizon<=0 || r.duration<horizon)continue;
    samples++;
    const seen=new Set();
    for(const [at,key] of r.held) {
      if(at>=horizon || !key || seen.has(key) || key.startsWith('recipe_'))continue;
      const item=patch.items?.[key];
      if (!item || !(item.cost>0) || !(item.components?.length || item.abilities?.some(a=>a.type==='active')))continue;
      seen.add(key);increment(items,'item_'+key);
    }
  }
  return {role:query.role,games:peers.length,leaderboard:peers.filter(x=>x.tier==='leaderboard').length,
    first:openings?{sample:openings,picks:[...first].sort(order).slice(0,3)}:null,
    held:samples && items.size?{sample:samples,before:horizon,picks:[...items].sort(order).slice(0,5)}:null};
}
