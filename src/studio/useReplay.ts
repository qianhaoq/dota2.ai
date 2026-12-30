import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Playhead } from '../agent/ChatRail';
import { advance, clipFor, CLOCK_ONLY, defaultCamera, eventAt, exactEventRef, fetchPlayback, fmt, limit, linkedStop, stopRef, evidenceTime, sequenceOf, replayRange, restoredActionRange, PlaybackBusy, type Playback, type Lang, type Shot, type Stop } from './playback';

function readFilm(matchId:string,hero:string,lang:Lang,preview:boolean) {
  const ac=new AbortController();
  const timer=setTimeout(()=>ac.abort(),15000);
  const result=fetchPlayback(matchId,hero,lang,ac.signal)
    .catch(error=>error instanceof PlaybackBusy ? error : null).finally(()=>clearTimeout(timer));
  return {preview,result,cancel(){clearTimeout(timer);ac.abort();}};
}

export function usePlayback(matchId: string, hero: string | null, lang: Lang, pending = false) {
  return usePlaybackRead(matchId,hero,lang,pending).board;
}

export function usePlaybackRead(matchId: string, hero: string | null, lang: Lang, pending = false) {
  const key=hero ? [matchId,hero,lang].join('/') : '';
  const [value,setValue]=useState<{key:string; result: Playback | PlaybackBusy | null; pending:boolean} | null>(null);
  const current=value?.key===key ? value : null;
  // An explicit wait also survives confirmation. Only a click can clear it.
  const loaded=!!current?.result;
  const flight=useRef<ReturnType<typeof readFilm>|null>(null);
  // Confirmation of the same seat can arrive partway through the download.
  // Only a different game, player or language invalidates those bytes.
  useEffect(()=>()=>{flight.current?.cancel(); flight.current=null;},[key]);
  useEffect(()=>{
    if (!key || !hero) { setValue(null); return; }
    if (loaded) return;
    let active=true;
    const load=async()=>{
      const request=flight.current ??= readFilm(matchId,hero,lang,pending);
      const result=await request.result;
      if (!active) return;
      flight.current=null;
      if (!result && request.preview && !pending) { void load(); return; }
      setValue({key,result,pending});
    };
    // Fast metadata reads take the normal path. If an upstream match
    // lookup stalls, a previously parsed replay can answer independently.
    const timer=pending ? setTimeout(load,1200) : undefined;
    if (!pending) void load();
    return ()=>{active=false; clearTimeout(timer);};
  },[key,matchId,hero,lang,pending,loaded]);
  // undefined while loading, null when no spatial reconstruction can be drawn.
  // A failed preview doesn't rule out a replay once availability confirms it.
  const result=!key ? null : !pending && current?.pending && !loaded ? undefined : current?.result;
  const retry=()=>{
    if (!(result instanceof PlaybackBusy) || (result.until!=null && Date.now()<result.until)) return;
    setValue(previous=>previous===current ? null : previous);
  };
  return result instanceof PlaybackBusy
    ? {board:null, busy:result, retry}
    : {board:result, busy:null, retry};
}

// Owned by one mounted match page, scoped to the exact seat and entry link.
// Keep the camera, clock and local selection across a change of language.
export type ReplayBookmark = {
  retryTap?: {at:number; x:number; y:number};
  current?: Pick<Shot,'time'|'rate'|'camera'|'inspect'|'frameAt'|'eventRef'|'range'> & {
    overview?: boolean; focusHero: string; mode: 'map' | 'depth'; touched?: boolean;
    stopAt?: number; stopEvent?: string; stopPrimary?: string;
  };
};

export function useReplay(b: Playback, stops: Stop[], initial: number | null, question: string, bookmark: ReplayBookmark, first = 0, initialEvent?:string) {
  const [resume]=useState(()=>{
    const prev=bookmark.current;
    if (!prev || question || prev.time<b.from || prev.time>b.to) return null;
    const focus=b.heroes.findIndex(u=>u.hero===prev.focusHero);
    return focus<0 ? null : {...prev,focus};
  });
  const start=resume?.time ?? initial;
  const me=b.heroes.findIndex(u=>u.side==='me');
  const clamp=(n:number)=>limit(n,b.from,b.to);
  const hasStart=start!=null && Number.isFinite(start) && start>=b.from && start<=b.to;
  const auto=useRef(!question);
  const touched=useRef(resume?.touched ?? false);
  const [shot,setShot]=useState<Shot>(()=>({
    frameAt:resume ? resume.frameAt : hasStart ? start : undefined,
    eventRef:resume ? resume.eventRef : !hasStart || !initialEvent ? undefined
      : exactEventRef(b,start,initialEvent) ?? CLOCK_ONLY,
    time:hasStart?start:b.from, rate:resume?.rate ?? 1, playing:false,
    range:resume ? restoredActionRange(b,resume) : undefined,
    focus:resume?.focus ?? me, inspect:resume?.inspect ?? false,
    stop:null, overview:resume?.overview ?? (!hasStart && !question), mode:resume?.mode ?? 'map', camera:resume?.camera ?? defaultCamera,
  }));
  useLayoutEffect(()=>{
    // Seat indices and translated chapter order need not survive reloading a trace.
    // A client clip is never automatically requested again.
    const current = shot.stop!=null ? stops[shot.stop] : null;
    bookmark.current={
      frameAt:shot.frameAt, eventRef:shot.eventRef, time:shot.time, rate:shot.rate, overview:shot.overview, mode:shot.mode==='depth'?'depth':'map',
      focusHero:b.heroes[shot.focus].hero, inspect:shot.inspect, camera:shot.camera,
      range:shot.mode!=='video' && !current && !shot.overview ? shot.range : undefined,
      stopAt:current?.t,stopEvent:current ? exactEventRef(b,current.t,stopRef(current)) : undefined,
      stopPrimary:current?.pair?.primary.ref,touched:touched.current,
    };
  },[bookmark,b,shot,stops]);
  const [stack,setStack]=useState<Shot[]>([]);
  const [chatting,setChatting]=useState(false);
  const lastStop=useRef(first);
  const request=useRef<{changed:boolean} | null>(null);
  const recent=useRef(shot); recent.current=shot;
  function interrupt(manual=true) {
    if (manual) touched.current=true;
    if(request.current) request.current.changed=true;
    auto.current=false;
  }
  function remember() {
    const here=recent.current;
    setStack(prev=>prev.at(-1)===here?prev:[...prev.slice(-19),{...here,playing:false}]);
  }
  function back(){
    interrupt();
    const prev=stack.at(-1);
    setChatting(false);
    if(prev) {
      setShot(prev);
      if(prev.stop!=null) lastStop.current=prev.stop;
      setStack(s=>s.slice(0,-1));
    }
  }
  function seek(time:number, store=false, eventRef?:string) {
    if (!Number.isFinite(time)) return;
    const {range}=recent.current;
    const aim=eventRef ? {inspect:false,frameAt:clamp(time)} : {frameAt:recent.current.inspect ? undefined : clamp(time)};
    if (range && time>=range.from && time<=range.to) {
      interrupt();
      // Scrubbing a clip moves the clock within the existing shot. Selecting
      // a specific row in the log deliberately reframes it.
      setShot(s=>({...s,...(eventRef && {...aim,eventRef}),time,playing:false}));
      return;
    }
    if (store || recent.current.stop!=null || range) remember();
    interrupt();
    setShot(s=>({...s,...aim,time:clamp(time),eventRef,playing:false,stop:null,overview:false,range:null}));
  }
  function choose(i:number, store=true, overview=false) {
    const stop=stops[i];
    if(!stop) return;
    if(store) remember();
    interrupt(store || !overview);
    setChatting(false);
    lastStop.current=i;
    setShot(s=>({...s,stop:i,overview,frameAt:stop.t,eventRef:stopRef(stop),time:stop.t,range:null,focus:me,inspect:false,playing:false}));
  }
  useLayoutEffect(()=>{
    if (!auto.current || !stops.length) return;
    if (!hasStart) { choose(first,false,true); return; }
    auto.current=false;
    if (resume && resume.stopAt == null && resume.touched) return;
    const selected=resume ? (resume.stopAt!=null ? resume.stopEvent : resume.eventRef) : initialEvent;
    const index=resume?.stopPrimary
      ? stops.findIndex(s=>s.t===resume.stopAt && s.pair?.cue.ref===selected && s.pair?.primary.ref===resume.stopPrimary)
      : linkedStop(stops,b,resume?.stopAt ?? start,selected);
    if (index<0) return;
    lastStop.current=index;
    const stop=stops[index];
    const ref=stopRef(stop);
    // Exact links for a fight or objective always carry their log id. A
    // time-only link may be a separate sample within the same report.
    const anchor=!resume && !stop.pair && stop.t===start && ref && !eventAt(b,start,ref)?.aliases?.includes(ref)
      ? exactEventRef(b,start,ref) : undefined;
    setShot(s=>({...s,stop:index,eventRef:s.eventRef ?? anchor}));
  },[stops,b,start,hasStart,resume,first]);
  useEffect(()=>{
    if (!shot.playing || shot.mode==='video') return;
    let last=performance.now(), frame=0;
    const run=(now:number)=>{
      const delta=now-last;
      if (delta>=1000/30) {
        last=now;
        setShot(s=>advance(s,delta,s.range?.to??b.to));
      }
      frame=requestAnimationFrame(run);
    };
    const hide=()=>{ if(document.hidden) setShot(s=>({...s,playing:false})); };
    document.addEventListener('visibilitychange',hide);
    frame=requestAnimationFrame(run);
    return ()=>{cancelAnimationFrame(frame);document.removeEventListener('visibilitychange',hide);};
  },[shot.playing,shot.mode,b.to]);
  // Returning to a position outside the rendered clip must never keep a stale frame on screen.
  useLayoutEffect(()=>{
    if (shot.mode==='video' && (!shot.clip || shot.time<shot.clip.from || shot.time>shot.clip.to)) {
      setShot(s=>({...s,mode:'map',clip:null,playing:false}));
    }
  },[shot.mode,shot.clip,shot.time]);
  function toggle(){
    if (shot.range) {
      interrupt();
      setShot(s=>({...s,playing:!s.playing,time:s.range && s.time>=s.range.to-.01 ? s.range.from : s.time}));
      return;
    }
    if (recent.current.stop!=null) remember();
    interrupt();
    setShot(s=>({...s,playing:!s.playing,time:s.time>=b.to?b.from:s.time,stop:null,overview:false}));
  }
  function video() {
    const s=recent.current, clip=clipFor(b,s.time);
    if (!clip || s.mode==='video') return;
    interrupt();
    setShot({...s,mode:'video',overview:false,clip,range:clip,inspect:false,playing:false});
  }
  function watch(allowVideo=true) {
    const s=recent.current, stop=s.stop==null?null:stops[s.stop];
    if(!stop) return;
    interrupt();
    if(!s.range) remember();
    // Chapter clocks are printed to whole seconds. Include the other
    // cited action at the edge of a 20-second sequence, down to its tenth.
    const anchors=stop.evidence.map(e=>evidenceTime(e,b)).filter((t):t is number=>t!=null && Math.abs(t-stop.t)<=20);
    const paired=stop.pair?.primary.t;
    if (paired!=null && Math.abs(Math.floor(paired)-Math.floor(stop.t))<=20) anchors.push(paired);
    anchors.push(...sequenceOf(stop.evidence,b,stop.t).map(e=>e.t));
    const range={from:clamp(Math.min(stop.t,...anchors)-7),to:clamp(Math.max(stop.t,...anchors)+6)};
    const clip=allowVideo ? clipFor(b,stop.t,range) : null;
    setShot({...s,range,overview:false,frameAt:stop.t,eventRef:stopRef(stop),mode:clip?'video':s.mode==='video'?'map':s.mode,clip,time:range.from,playing:true,inspect:false});
  }
  // A log entry can anchor a clip even if no review could be written.
  // Keep the exact row for simultaneous casts. Do not start a video request.
  function watchAt(at:Playhead, pauseAt?:Playback['events'][number]) {
    const focus=b.heroes.findIndex(u=>u.hero===at.focus);
    if (focus<0 || !Number.isFinite(at.time) || at.time<b.from || at.time>b.to) return;
    const s=recent.current;
    interrupt();
    remember();
    const range=replayRange(b,at.time);
    const frameAt=pauseAt?.t ?? at.time, eventRef=pauseAt?.ref ?? at.eventRef;
    const event=pauseAt ?? (eventRef && eventRef!==CLOCK_ONLY ? eventAt(b,frameAt,eventRef) : null);
    // The log may identify a structure without its coordinates. A close-up
    // on the player would often miss a tower falling on a different lane.
    const global=event?.t===frameAt && (event.kind==='building' || event.kind==='roshan');
    setShot({...s,focus,overview:false,stop:null,inspect:false,mode:global||s.mode==='video'?'map':s.mode,
      clip:null,range,time:pauseAt?.t ?? range.from,frameAt,eventRef,playing:!pauseAt});
  }
  function watchEvent(event:Playback['events'][number]) {
    watchAt({time:event.t,focus:b.me,eventRef:event.ref});
  }
  // Compare actions inside this beat without discarding its evidence panel.
  function cue(time:number,eventRef?:string) {
    if (!Number.isFinite(time) || time<b.from || time>b.to) return;
    interrupt();
    setShot(s=>({...s,time,frameAt:time,eventRef,overview:false,playing:false,inspect:false,
      range:s.range && time>=s.range.from && time<=s.range.to ? s.range : null}));
  }
  function whole(){
    interrupt();
    setShot(s=>({...s,playing:false,range:null,clip:null,mode:s.mode==='video'?'map':s.mode}));
  }
  function inspect(index:number){
    interrupt();
    setShot(s=>({...s,focus:index,frameAt:undefined,eventRef:undefined,inspect:true,playing:false}));
  }
  function patch(change: Partial<Shot>) {
    interrupt();
    setShot(s=>({...s,...change}));
  }
  // The clock belongs to the question at send time. Only a verified answer to
  // an untouched initial question may choose a different frame automatically.
  function onStart(fromHome=false){
    auto.current=false;
    // The initial lookup was submitted at home, possibly before this film
    // was available. Keep any camera move made before the request could run.
    request.current={changed:fromHome && (touched.current || initial!=null)};
    setShot(s=>({...s,playing:false,inspect:false}));
    setChatting(true);
  }
  function onAnswer(time: number | undefined, at: Playhead | undefined){
    if (!request.current || request.current.changed || at || time == null ||
        !Number.isFinite(time) || time<b.from || time>b.to) return;
    if (recent.current.stop!=null) remember();
    setShot(s=>({...s,time,frameAt:time,eventRef:undefined,stop:null,overview:false,range:null,playing:false}));
  }
  const cursor=(): Playhead => {
    const s=recent.current;
    const time=Math.floor(s.time*10+1e-6)/10;
    return {time,focus:b.heroes[s.focus].hero,...(s.frameAt===time && s.eventRef ? {eventRef:s.eventRef} : {})};
  };
  return {me,shot,stack,chatting,choose,back,watch,watchAt,watchEvent,video,whole,cue,seek,toggle,patch,inspect,cursor,onStart,onAnswer,
    overview:()=>{
      if (stops.length) choose(first,true,true);
      else { remember(); patch({overview:true,playing:false,inspect:false,range:null}); }
    },next:()=>choose(((shot.stop ?? lastStop.current)+1)%stops.length),
    resume:()=>choose(lastStop.current), setChatting, dismiss:()=>{
      request.current=null; setChatting(false);
    }, currentClock:fmt(shot.time)};
}
