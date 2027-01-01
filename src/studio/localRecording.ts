import {useEffect, useRef, useState} from 'react';
import {getDota2AiRuntime} from '../runtime/dota2aiRuntime';

export type LocalSource = {kind:'steam'; ticket:string} | {kind:'file'; file:File; zero:number};
export type LocalRecording = {source:LocalSource; windows:[number,number][]};
export type RecordingStatus = 'searching'|'missing'|'uncertain'|'matched'|'unavailable'|'disabled';
type Result = {state:RecordingStatus; recording?:LocalRecording; hero?:string};
export type SteamScan = Result & {initial:boolean; retry:()=>void};

// Use only the installed DSH transport. No web fetch fallback, even if a
// panel unmounts, the host disconnects, or playback arrives from a deep link.
function localTransport() {
  const runtime = getDota2AiRuntime();
  if (runtime.surface!=='dsh' || !runtime.apiFetch || typeof window==='undefined') return;
  const {protocol,hostname} = window.location;
  if (/^https?:$/.test(protocol) && !['localhost','127.0.0.1','[::1]'].includes(hostname)) return;
  return runtime.apiFetch;
}

async function request(id:string, data:object, signal:AbortSignal) {
  signal.throwIfAborted();
  const fetch = localTransport();
  if (!fetch) throw Error('local_only');
  const res = await fetch('/api/agent/'+encodeURIComponent(id)+'/recording',
    {method:'POST', body:JSON.stringify(data), signal});
  if (!res.ok) throw Error('expired');
  return res.json();
}

async function find(id:string,hero:string,startTime:number|null,signal:AbortSignal):Promise<Result> {
  const info = await request(id,{op:'find',hero,startTime},signal);
  if (['missing','uncertain','disabled'].includes(info?.state)) return {state:info.state};
  if (info?.state!=='matched' || typeof info.ticket!=='string' || !Array.isArray(info.windows) || !info.windows.length ||
      !info.windows.every((w:unknown)=>Array.isArray(w) && w.length===2 && w.every(Number.isFinite) && w[0]<w[1]))
    return {state:'unavailable'};
  return {state:'matched',hero:info.hero ?? undefined,recording:{
    source:{kind:'steam',ticket:info.ticket},windows:info.windows,
  }};
}

// A different review seat or UI language doesn't change the local footage.
// A retry may recover bytes but cannot switch the hero or spend another turn.
export function useSteamRecording(id:string, hero:string|undefined, startTime:number|null):SteamScan|undefined {
  const enabled = !!hero && !!localTransport();
  const [revision,retry] = useState(0);
  const [value,setValue] = useState<{id:string; result:Result; revision:number}>();
  const input = useRef({hero,startTime});
  input.current = {hero,startTime};
  useEffect(()=>{
    const {hero,startTime} = input.current;
    if (!enabled || !hero) {setValue(undefined);return;}
    const ac = new AbortController();
    const done=(result:Result)=>{
      if (!ac.signal.aborted) setValue(prev=>({id,result:{...result,hero:prev?.id===id ? prev.result.hero : result.hero},revision}));
      ac.abort();
    };
    const timeout=setTimeout(()=>done({state:'unavailable'}),8000);
    const timer=setTimeout(()=>void find(id,hero,startTime,ac.signal)
      .then(done,()=>done({state:'unavailable'})).finally(()=>clearTimeout(timeout)),0);
    return ()=>{clearTimeout(timer);clearTimeout(timeout);ac.abort();};
  },[enabled,id,revision]);
  if (!enabled) return;
  const current = value?.id===id ? value : undefined;
  return {initial:!current,retry:()=>retry(n=>n+1),...(current?.revision===revision ? current.result :
    {state:'searching',hero:current?.result.hero,recording:current?.result.recording} as const)};
}

// Frame-sized RPC messages keep DSH responsive. Discard the entire cut on
// interruption. A partial buffer must never be mistaken for a complete play.
export async function localMovie(id:string, source:LocalSource, from:number, to:number, signal:AbortSignal) {
  if (source.kind==='file') return {blob:source.file, lead:source.zero+from};
  const {key,lead,parts,size} = await request(id,{op:'cut',ticket:source.ticket,from,to},signal);
  if (typeof key!=='string' || !Number.isFinite(lead) || lead<0 || lead>30 ||
      !Number.isSafeInteger(parts) || parts<1 || parts>512 || !Number.isSafeInteger(size) || size<=0 || size>96*1024*1024)
    throw Error('missing_cut');
  const bytes = new Uint8Array(size);
  let at = 0;
  for (let index=0;index<parts;index++) {
    const {data} = await request(id,{op:'part',key,index},signal);
    if (typeof data!=='string') throw Error('missing_part');
    const block = atob(data);
    if (at+block.length>size) throw Error('bad_part');
    for (let j=0;j<block.length;j++) bytes[at++]=block.charCodeAt(j);
  }
  if (at!==size) throw Error('incomplete_cut');
  return {blob:new Blob([bytes],{type:'video/mp4'}),lead};
}
