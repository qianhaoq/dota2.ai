/**
 * Optional lossless wire representation for the web player. Applying gzip
 * to columns of small differences compresses repeated states and row IDs.
 * The panel, saved replays and older clients keep the ordinary row format.
 * Missing samples reset the running value and remain null after decoding.
 */
const integer=Number.isSafeInteger;
const seat=x=>integer(x) && x>=0 && x<10;
const validKey=v=>v===null || (typeof v==='string' && /^[a-z][a-z0-9_]{0,88}$/.test(v));
const version='columns1';
const MAX_DAMAGE_ROWS=500_000;

function columns(rows,n,damage) {
  const out=Array.from({length:n},()=>new Array(rows.length));
  const previous=new Array(n).fill(0);
  for (let i=0;i<rows.length;i++) {
    const row=rows[i];
    if(row!==null && (!Array.isArray(row) || row.length!==n))return null;
    for(let col=0;col<n;col++) {
      const v=row===null?null:row[col];
      if(!damage || col===0 || col===5) {
        if(v!==null && (!integer(v) || !integer(v-previous[col])))return null;
        out[col][i]=v===null?null:v-previous[col];
        previous[col]=v??0;
      }else out[col][i]=v;
    }
  }
  return out;
}

export function packPlayback(b) {
  if(!b || b.wire || !Array.isArray(b.heroes) || !b.heroes.length || b.heroes.length>10)return b;
  const heroes=[];
  for(const h of b.heroes) {
    if(!Array.isArray(h.samples) || h.samples.length!==Math.floor(b.to)-b.from+1)return b;
    const samples=columns(h.samples,7,false);
    if(!samples)return b; // A future extractor may emit fractional coordinates.
    heroes.push({...h,samples});
  }
  const hits=b.facts?.hits;
  if(!hits)return {...b,wire:version,heroes};
  if(!Array.isArray(hits) || !hits.length || hits.length>MAX_DAMAGE_ROWS)return b;
  const table=columns(hits,6,true);
  return table?{...b,wire:version,heroes,facts:{...b.facts,hits:table}}:b;
}

function check(ok) {
  if(!ok)throw new Error('invalid_playback_columns');
}
function rows(columns,n,len,damage) {
  check(Array.isArray(columns) && columns.length===n && columns.every(c=>Array.isArray(c) && c.length===len));
  const result=new Array(len),previous=new Array(n).fill(0);
  for(let i=0;i<len;i++) {
    const r=new Array(n);
    for(let col=0;col<n;col++) {
      const v=columns[col][i];
      if(!damage || col===0 || col===5) {
        check(v===null || (integer(v) && integer(previous[col]+v)));
        r[col]=v===null?null:previous[col]+v;
        previous[col]=r[col]??0;
      }else r[col]=v;
    }
    if(damage) {
      check(integer(r[0]) && (i===0 || r[0]>=result[i-1][0]) &&
        (r[1]===null || seat(r[1])) && seat(r[2]) && validKey(r[3]) &&
        integer(r[4]) && r[4]>=0 && integer(r[5]) && r[5]>=0);
      result[i]=r;
    }else if(r[0]===null) {
      check(r.every(x=>x===null));
      result[i]=null;
    }else{
      check(r[1]!==null && (r[2]===null || r[2]===0 || r[2]===1));
      result[i]=r;
    }
  }
  return result;
}

export function unpackPlayback(input) {
  if(input?.wire===undefined)return input;
  const {wire,heroes,...b}=input;
  const n=Math.floor(b.to)-b.from+1;
  check(wire===version && integer(n) && n>=1 && n<=86401 && Array.isArray(heroes) &&
    heroes.length>0 && heroes.length<=10);
  b.heroes=heroes.map(h=>({...h,samples:rows(h?.samples,7,n,false)}));
  const hits=b.facts?.hits;
  if(hits!=null) {
    const len=hits?.[0]?.length;
    check(integer(len) && len>0 && len<=MAX_DAMAGE_ROWS);
    b.facts={...b.facts,hits:rows(hits,6,len,true)};
  }
  return b;
}
