import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Playhead } from '../agent/ChatRail';
import { advance, clipFor, CLOCK_ONLY, defaultCamera, eventAt, exactEventRef, fetchPlayback, fmt, limit, linkedStop, evidenceTime, sequenceOf, type Playback, type Lang, type Shot, type Stop } from './playback';

export function usePlayback(matchId: string, hero: string | null, lang: Lang) {
  const key=hero ? [matchId,hero,lang].join('/') : '';
  const [value,setValue]=useState<{key:string; board: Playback | null} | null>(null);
  useEffect(()=>{
    if (!key || !hero) { setValue(null); return; }
    const ac=new AbortController();
    const timer=setTimeout(()=>ac.abort(),15000);
    let active=true;
    void fetchPlayback(matchId,hero,lang,ac.signal).then(
      board=>{ if(active) setValue({key,board}); },
      ()=>{ if(active) setValue({key,board:null}); },
    ).finally(()=>clearTimeout(timer));
    return ()=>{active=false; clearTimeout(timer); ac.abort();};
  },[key,matchId,hero,lang]);
  // undefined while loading, null when no spatial reconstruction can be drawn.
  return !key ? null : value?.key===key ? value.board : undefined;
}

// Owned by one mounted match page, scoped to the exact seat and entry link.
// A language switch loads new labels. Only the camera and clock travel with it.
export type ReplayBookmark = {
  current?: Pick<Shot,'time'|'rate'|'camera'|'inspect'|'frameAt'|'eventRef'> & {
    overview?: boolean; focusHero: string; mode: 'map' | 'depth'; stopAt?: number;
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
  const [shot,setShot]=useState<Shot>(()=>({
    frameAt:resume ? resume.frameAt : hasStart ? start : undefined,
    eventRef:resume ? resume.eventRef : !hasStart ? undefined
      : initialEvent===CLOCK_ONLY ? CLOCK_ONLY : exactEventRef(b,start,initialEvent),
    time:hasStart?start:b.from, rate:resume?.rate ?? 1, playing:false,
    focus:resume?.focus ?? me, inspect:resume?.inspect ?? false,
    stop:null, overview:resume?.overview ?? (!hasStart && !question), mode:resume?.mode ?? 'map', camera:resume?.camera ?? defaultCamera,
  }));
  useLayoutEffect(()=>{
    // Seat indices and translated chapter order need not survive reloading a trace.
    // A client clip is never automatically requested again.
    bookmark.current={
      frameAt:shot.frameAt, eventRef:shot.eventRef, time:shot.time, rate:shot.rate, overview:shot.overview, mode:shot.mode==='depth'?'depth':'map',
      focusHero:b.heroes[shot.focus].hero, inspect:shot.inspect, camera:shot.camera,
      stopAt:shot.stop!=null ? stops[shot.stop]?.t : undefined,
    };
  },[bookmark,b,shot,stops]);
  const [stack,setStack]=useState<Shot[]>([]);
  const [chatting,setChatting]=useState(false);
  const lastStop=useRef(first);
  const request=useRef<{changed:boolean} | null>(null);
  const recent=useRef(shot); recent.current=shot;
  function interrupt() {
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
    interrupt();
    setChatting(false);
    lastStop.current=i;
    setShot(s=>({...s,stop:i,overview,frameAt:stop.t,eventRef:stop.anchors?.[0]?.refs[0],time:stop.t,range:null,focus:me,inspect:false,playing:false}));
  }
  useLayoutEffect(()=>{
    if (!auto.current || !stops.length) return;
    if (!hasStart) { choose(first,false,true); return; }
    auto.current=false;
    const index=linkedStop(stops,b,resume?.stopAt ?? start);
    if (index<0) return;
    lastStop.current=index;
    const stop=stops[index];
    const ref=stop.anchors?.[0]?.refs[0];
    // Exact links for a fight or objective always carry their log id. A
    // time-only link may be a separate sample within the same report.
    const anchor=!resume && stop.t===start && ref && !eventAt(b,start,ref)?.aliases?.includes(ref)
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
    const anchors=stop.evidence.map(e=>evidenceTime(e,b)).filter((t):t is number=>t!=null && Math.abs(t-stop.t)<=20);
    anchors.push(...sequenceOf(stop.evidence,b,stop.t).map(e=>e.t));
    const range={from:clamp(Math.min(stop.t,...anchors)-7),to:clamp(Math.max(stop.t,...anchors)+6)};
    const clip=allowVideo ? clipFor(b,stop.t,range) : null;
    setShot({...s,range,overview:false,frameAt:stop.t,eventRef:stop.anchors?.[0]?.refs[0],mode:clip?'video':s.mode==='video'?'map':s.mode,clip,time:range.from,playing:true,inspect:false});
  }
  // A log entry can anchor a clip even if no review could be written.
  // Keep the exact row for simultaneous casts. Do not start a video request.
  function watchEvent(event:Playback['events'][number]) {
    const s=recent.current;
    interrupt();
    remember();
    const range={from:clamp(event.t-5),to:clamp(event.t+5)};
    // The log may identify a structure without its coordinates. A close-up
    // on the player would often miss a tower falling on a different lane.
    const global=event.kind==='building' || event.kind==='roshan';
    setShot({...s,focus:me,overview:false,stop:null,inspect:false,mode:global||s.mode==='video'?'map':s.mode,
      clip:null,range,time:range.from,frameAt:event.t,eventRef:event.ref,playing:true});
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
    auto.current=false;
    if (request.current) request.current.changed=true;
    setShot(s=>({...s,...change}));
  }
  // The clock belongs to the question at send time. Only a verified answer to
  // an untouched initial question may choose a different frame automatically.
  function onStart(){
    auto.current=false;
    request.current={changed:false};
    setShot(s=>({...s,playing:false,inspect:false}));
    setChatting(true);
  }
  function onAnswer(time: number | undefined, at: Playhead | undefined){
    if (!request.current || request.current.changed || at || time == null ||
        !Number.isFinite(time) || time<b.from || time>b.to) return;
    if (recent.current.stop!=null) remember();
    setShot(s=>({...s,time,frameAt:time,eventRef:undefined,stop:null,overview:false,range:null,playing:false}));
  }
  const cursor=()=>({time:Math.floor(recent.current.time*10+1e-6)/10,focus:b.heroes[recent.current.focus].hero});
  return {me,shot,stack,chatting,choose,back,watch,watchEvent,video,whole,cue,seek,toggle,patch,inspect,cursor,onStart,onAnswer,
    overview:()=>{
      if (stops.length) choose(first,true,true);
      else { remember(); patch({overview:true,playing:false,inspect:false,range:null}); }
    },next:()=>choose(((shot.stop ?? lastStop.current)+1)%stops.length),
    resume:()=>choose(lastStop.current), setChatting, dismiss:()=>{
      request.current=null; setChatting(false);
    }, currentClock:fmt(shot.time)};
}
