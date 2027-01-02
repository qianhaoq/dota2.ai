import type {Harvest,Playback,Wave} from './playback';

export const lanes=['top_lane','mid','bot_lane'] as const;
export function frontsAt(b:Playback,time:number){
  if(!b.fronts||!Number.isFinite(time)||time<b.from||time>b.to)return null;
  const row=b.fronts[Math.floor(time)-b.from];
  if(!Array.isArray(row)||row.length!==6)return null;
  const entries:Wave[]=row.map(v=>{
    if(v===0)return 0;
    if(!Array.isArray(v)||v.length!==3||!v.every(Number.isFinite)||!Number.isSafeInteger(v[2])||v[2]<1||
      Math.max(Math.abs(v[0]),Math.abs(v[1]))>b.half)return null;
    return v;
  });
  return entries.some(v=>v!=null)?entries:null;
}
export const laneCount=(v:Wave)=>v===0?0:v?.[2]??null;
export function waveMarkers(b:Playback,time:number){
  const row=frontsAt(b,time);
  if(!row || !b.home)return [];
  return row.flatMap((v,i)=>{
    if(!v)return [];
    const [x,y,count]=v;
    const ally=i%2===0;
    // Opposed glyphs straddle the surveyed point, so both remain distinct
    // even when the two front clusters have the same center.
    return [{x,y,count,ally,lane:lanes[Math.floor(i/2)],slot:i,sw:ally===(b.home==='southwest')}];
  });
}

function lastThrough(rows:Harvest[],t:number){
  let lo=0,hi=rows.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(rows[mid][0]>t)hi=mid;
    else lo=mid+1;
  }
  return lo;
}
// Show the exact credited actions. No nearby enemy hit is a "miss". Creeps
// with an unresolved side cannot be added to lane last hits or denies.
export function farmNear(rows:Harvest[]|undefined,at:number,seat:number,seconds=30) {
  if(!rows?.length||!Number.isFinite(at)||!Number.isSafeInteger(seat)||!(seconds>0))return null;
  const from=Math.max(0,at-seconds);
  const hits:Harvest[]=[];
  for(let j=lastThrough(rows,at)-1;j>=0;j--){
    const r=rows[j];
    if(r[0]<from)break;
    if(r[1]===seat)hits.push(r);
  }
  if(!hits.length)return null;
  return hits.reverse();
}
