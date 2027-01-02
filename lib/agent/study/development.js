// Project an opening only after retrieving the external decision. The ranker
// never sees these aggregates, later uses of the items or the outcome.
const nonempty=rows=>rows?.length?rows:null;
const actor=(d,id)=>d.roster[id]?.[0]??null;

function firstTradeAfterFive(row) {
  const d=row.development,i=row.seat;
  // One chronological example. Mere proximity is not participation. A save
  // can be visible as a targeted cast without credit for damage or an assist.
  const e=d.losses?.find(e=>e.at>=300&&e.at<600&&e.killer!==e.victim&&(
    e.killer===i||e.victim===i||e.sources?.some(([j])=>j===i)||
    e.moves?.some(([,j,,target])=>j===i&&target===e.victim)));
  if(!e)return null;
  const key=j=>actor(d,j);
  const from=Math.max(0,Math.floor(e.at)-7);
  const actions=e.moves?.filter(([s,j,k,to])=>s>=from&&s<=e.at&&
    (j===i||j===e.killer||to===e.victim)&&!/^invoker_(wex|quas|exort|invoke)$/.test(k))
    .map(([s,j,k,to])=>[s,key(j),k,key(to)]);
  const source=e.sources?.map(([h,v,high])=>[key(h),v,high?.[1]??null,high?.[2]??null,high?.[0]??null]);
  const farm=e.farm&&e.farm[0]<e.at&&e.at<e.farm[1]&&e.farm[1]<600?
    [e.farm[0],e.farm[1],e.farm[2].map(([j,n])=>[key(j),n])]:null;
  return {at:e.at,killer:key(e.killer),victim:key(e.victim),from,
    actions:nonempty(actions?.length>10?[...actions.slice(0,3),...actions.slice(-7)]:actions),damage:nonempty(source),farm};
}
function trades(d) {
  const list=d.trades?.flatMap((w,idx)=>{
    if(!w?.length)return [];
    const [j,out,taken]=w[0];
    return [[idx*300,actor(d,j),out,taken]];
  });
  return nonempty(list);
}
export function pathToDecision(row,at) {
  const d=row.development;
  if(!d||!Number.isFinite(at)||!(at>600.5)||d.roster?.[row.seat]?.[0]!==row.hero)return null;
  const a=d.ledger.at?.[1],scores=d.ledger.differential;
  const group=side=>d.ledger.members.filter(i=>d.roster[i][1]===side).map(i=>{
    const [early,end]=d.ledger.primary[i].marks;
    return [d.roster[i][0],early[0],end[0],end[1],end[2]];
  });
  const lane=a&&scores?.length===10?{
    ally:group('ally'),enemy:group('enemy'),gain5:scores[4],gain10:scores[9],
    creeps:a[0][0]-a[1][0],neutral:a[0][1]-a[1][1],killsAssists:a[0][2]-a[1][2],structures:a[0][3]-a[1][3],
  }:null;
  const points=row.skills?.filter(x=>x[0]<at&&['ability','ultimate'].includes(x[4])).slice(0,6);
  // Select by patch metadata and fixed item identities. A later use must
  // not select an otherwise hidden component into an earlier equipment list.
  const items=d.steps?.filter(([s,k,b])=>s<at&&((b&&k!=='ward_dispenser')||k==='blink'||k==='boots'))
    .slice(-4).map(([s,k,,,u])=>[s,'item_'+k,u&&u[0]<at?u[0]:null,u&&u[0]<at?u[2]:null]);
  const segment=d.after?.findLast(s=>s.to+.5<at&&s.earned&&s.to-s.from===300);
  const interval=segment?{start:segment.from,end:segment.to,
    creeps:segment.earned[0],neutral:segment.earned[1],killsAssists:segment.earned[2]}:null;
  return {lane,order:nonempty(points?.map(x=>x[1])),orderLevels:nonempty(points?.map(x=>x[3])),
    trades:trades(d),exchange:firstTradeAfterFive(row),items:nonempty(items),interval,
    places:nonempty(segment?.places?.slice(0,2))};
}

export const developmentKey='External examples only. Lane groups [hero, last hits by 5 and 10 (lower bounds), denies and level at 10]. Income differences are ally minus enemy across the map, excluding passive gold, spending and losses. Order follows observed skill upgrades, orderLevels are hero levels at observation. Trades [start, opponent with most combined direct damage, dealt, taken] per 5m across the map. Exchange is the first death at 5–10m involving this hero as killer, victim, damage source or caster targeting victim. Up to ten selected actions [second,actor,key,target if known], direct damage [source,total to victim,highest bucket skill if known,bucket amount,second] from the indicated second through the whole death second, farm [victim last lane creep before, next after, opponents’ lane last hits between]. No implied assist, missed creeps or sight. Items [first held, item, first use, target if known]. Interval is personal income in a completed 5m block, places are up to two sampled regions and seconds there. Null means unconfirmed.';

// Name only the keys in the public projection. Use the same operation in
// the post-match lane comparison and in the independent replay clocks.
export function openingKeys(o) {
  if(!o)return [];
  const keys=[...o.order??[],...o.items?.flatMap(([,k,,to])=>[k,to])??[],
    ...o.trades?.map(r=>r[1])??[]];
  for(const lane of [o.lane?.ally,o.lane?.enemy])for(const [hero] of lane??[])keys.push(hero);
  const e=o.exchange;
  if(e)keys.push(e.killer,e.victim,...e.actions?.flatMap(a=>a.slice(1))??[],
    ...e.damage?.flatMap(a=>[a[0],a[2]])??[],...e.farm?.[2].map(a=>a[0])??[]);
  return keys.filter(Boolean);
}
