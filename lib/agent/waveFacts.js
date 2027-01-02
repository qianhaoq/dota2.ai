// Exact whole-second observations only. Each side is the centroid of the
// leading cluster, plus a count for that side's *whole lane*. A last hit,
// a hero position and an earlier observation cannot fill a missing wave.
const lanes=['top','mid','bot'];
function reading(value) {
  if(value===0)return 0;
  if(!Array.isArray(value)||value.length!==3)return null;
  const [x,y,count]=value;
  if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isSafeInteger(count)||count<=0)return null;
  return [x,y,count];
}

export function waveSample(t,s,team=2){
  if(!Number.isSafeInteger(s)||!Number.isSafeInteger(t?.t0)||![2,3].includes(team)||!t?.waves)return null;
  const sample=[];
  for(const key of lanes){
    const lane=t.waves[key];
    const row=Array.isArray(lane)?lane[s-t.t0]:null;
    if(!Array.isArray(row)||row.length!==2){sample.push(null,null);continue;}
    sample.push(reading(row[team-2]),reading(row[3-team]));
  }
  return sample.some(v=>v!==null)?sample:null;
}

export function waveTrack(trace,from,count,team){
  if(!trace?.waves||!Number.isSafeInteger(count)||count<1||count>86401)return null;
  const samples=Array.from({length:count},(_,i)=>waveSample(trace,from+i,team));
  return samples.some(Boolean)?samples:null;
}

// Link a hero or illusion row to its seat. Separate summon kills can affect
// the running count without rows of their own. A spell can kill at range.
// Do not attach a point, terrain or creep lane to that last hit.
export function farmTrack(trace,from,to) {
  if(!Array.isArray(trace?.creep_kills)||!trace.creep_kills.length||
    !Array.isArray(trace.names)||!Array.isArray(trace.heroes))return null;
  const seats=new Map(trace.heroes.map((h,i)=>[trace.names.indexOf(h.npc),i]));
  if(seats.has(-1)||seats.size!==trace.heroes.length)return null;
  const rows=[];
  for(const [index,row] of trace.creep_kills.entries()){
    if(!Array.isArray(row)||!Number.isFinite(row[0]))return null;
    const [at,key,kind]=row;
    if(at<from||at>to||!seats.has(key)||!['l','d','n','u'].includes(kind))continue;
    rows.push([at,seats.get(key),kind,index]);
  }
  return rows.length?rows.sort((a,b)=>a[0]-b[0]):null;
}
