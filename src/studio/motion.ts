import { useEffect, useState } from 'react';
import { runtimeFetch } from '../runtime/dota2aiRuntime';
import type { Playback, Shot, Lang, Sample } from './playback';

type Frame = [number,...Sample];
type Segment = (null|{hero:string; samples:Frame[]})[];
// A board instance is scoped to one match, build, language and perspective.
// Keep a small rolling cache. Never transfer a response to a remounted board.
const segments = new WeakMap<Playback, Map<number,Segment>>();

// Keep the 30 Hz boundaries relative to the play click. Restarting the
// interval on each render drops a frame whenever 33.333 ms rounds to 33.3.
// A late callback advances by its actual elapsed time in one step.
export function replayTicks(start:number) {
  let last=start, rendered=0;
  return (now:number)=>{
    if (!Number.isFinite(now) || now<=last) return 0;
    const frame=Math.floor((now-start+.1)*30/1000);
    if (frame<=rendered) return 0;
    const delta=now-last;
    rendered=frame;
    last=now;
    return delta;
  };
}

const part = (b:Playback,t:number) => b.segmentSeconds===30 && t>=b.from && t<=b.to
  ? Math.max(0, Math.floor((t===b.to ? t-.0001 : t)/b.segmentSeconds)) : -1;

export function acceptMotion(b:Playback, at:number, raw:unknown) {
  const block = raw as {status:string;match_id:string;me:string;segment:number;from:number;to:number;heroes:Segment};
  if (block?.status!=='ok' || block.match_id!==b.match_id || block.me!==b.me || at<0 ||
      block.segment!==at || b.segmentSeconds!==30 || block.from!==at*30 ||
      block.to!==Math.min(b.to,block.from+30) || block.to<=block.from ||
      !Array.isArray(block.heroes) || block.heroes.length!==b.heroes.length) return false;
  for (const [i,u] of block.heroes.entries()) {
    if (u===null) continue;
    if (!b.heroes[i].singleBody || u.hero!==b.heroes[i].hero ||
        !Array.isArray(u.samples) || u.samples.length>1024) return false;
    let prev=-Infinity;
    for (const row of u.samples) {
      if (!Array.isArray(row) || row.length!==8 || !row.slice(0,3).every(Number.isFinite) ||
          row[0]<block.from-.4 || row[0]>block.to+.4 || row[0]<=prev ||
          ![0,1,null].includes(row[3]) || !row.slice(4).every(n=>n===null || Number.isFinite(n))) return false;
      prev=row[0];
    }
  }
  const cache=segments.get(b) ?? new Map<number,Segment>();
  cache.set(at,block.heroes);
  if (cache.size>8) cache.delete(cache.keys().next().value!);
  segments.set(b,cache);
  return true;
}

// undefined means the ordinary one-second recording is in use. A known gap
// inside a loaded segment is null, never replaced by a future observation.
export function observedFrame(b:Playback,i:number,t:number) {
  const rows=segments.get(b)?.get(part(b,t))?.[i]?.samples;
  if (!rows) return undefined;
  let lo=0, hi=rows.length;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (rows[mid][0]<=t) lo=mid+1;
    else hi=mid;
  }
  const current=rows[lo-1], next=rows[lo];
  if (!current || t-current[0]>.4 || (t>current[0] && (!next || next[0]-current[0]>.4))) return null;
  return {current,next};
}

export function useMotion(b:Playback,shot:Shot,lang:Lang) {
  const here=shot.mode==='video' || shot.overview ? -1 : part(b,shot.time);
  const [revision,redraw]=useState(0);
  useEffect(()=>{
    if (here<0 || segments.get(b)?.has(here)) return;
    const control=new AbortController();
    const search=new URLSearchParams({hero:b.me,lang,segment:String(here)});
    // Avoid requests for all the windows crossed in a quick scrub.
    const timer=setTimeout(async()=>{
      try {
        const r=await runtimeFetch('/api/agent/'+encodeURIComponent(b.match_id)+'/playback?'+search,
          {signal:control.signal});
        if (!r.ok || control.signal.aborted) return;
        const payload:unknown=await r.json();
        if (!control.signal.aborted && acceptMotion(b,here,payload)) redraw(n=>n+1);
      } catch { /* the ordinary replay remains usable offline or under load */ }
    },75);
    return ()=>{clearTimeout(timer);control.abort();};
  },[b,here,lang]);
  return revision;
}
