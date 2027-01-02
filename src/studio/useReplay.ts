import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Playhead } from '../agent/ChatRail';
import { replayTicks } from './motion';
import { advance, clipFor, CLOCK_ONLY, defaultCamera, eventAt, seatEvent, exactEventRef, fetchPlayback, filmAt, fmt, limit, linkedStop, stopRef, replayRange, restoredActionRange, PlaybackBusy, type Playback, type Lang, type Shot, type Stop, type Film } from './playback';
import { actionAt, anchorsOf, cameraFor, localPlay, sceneFor, type Pick as CoachPick } from './director';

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
  current?: Pick<Shot,'time'|'rate'|'camera'|'inspect'|'frameAt'|'eventRef'|'range'|'readAs'> & {
    overview?: boolean; focusHero: string; mode: 'map' | 'depth'; touched?: boolean;
    stopAt?: number; stopEvent?: string; stopPrimary?: string;
  };
};

export function useReplay(b: Playback, stops: Stop[], initial: number | null, question: string, bookmark: ReplayBookmark, first = 0, initialEvent?:string,
  order:CoachPick[]=[], initialCamera?:string,
  {offerLesson,initialRole,depth}:{offerLesson?:boolean;initialRole?:string;depth?:boolean}={}) {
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
  const linkedFilm=hasStart && !resume && !question && initialCamera ? filmAt(b,start) : null;
  const initialFilm=linkedFilm?.views.some(v=>v.hero===initialCamera) ? linkedFilm : null;
  const seatOf=(key:string)=>b.heroes.findIndex(h=>h.hero===key);
  const requestedRole=resume ? resume.readAs : initialRole;
  const roleAt=resume?resume.frameAt:start??undefined;
  const roleRef=resume?resume.eventRef:initialEvent;
  const role=hasStart && requestedRole && !question && (!initialFilm || initialCamera===requestedRole) &&
    seatOf(requestedRole)>=0 && (
      b.editedRoles?.some(row=>row.hero===requestedRole && row.plays.some(p=>p.ref===roleRef && p.at===roleAt)) ||
      (!initialFilm && seatEvent(b,seatOf(requestedRole),roleAt,roleRef))
    ) ? requestedRole : undefined;
  const auto=useRef(!question && !initialFilm && !role);
  const touched=useRef(resume?.touched ?? false);
  const [shot,setShot]=useState<Shot>(()=>({
    frameAt:resume ? resume.frameAt : hasStart ? start : undefined,
    eventRef:resume ? resume.eventRef : !hasStart || !initialEvent ? undefined
      : exactEventRef(b,start,initialEvent) ?? CLOCK_ONLY,
    time:hasStart?start:b.from, rate:resume?.rate ?? 1, playing:false,
    range:resume ? restoredActionRange(b,resume) : undefined,
    focus:resume?.focus ?? me, inspect:resume?.inspect ?? false,
    stop:null, overview:resume?.overview ?? (!hasStart && !question), mode:resume?.mode ?? (depth?'depth':'map'), camera:resume?.camera ?? defaultCamera,
    ...(role && {readAs:role,focus:seatOf(role),range:resume ? restoredActionRange(b,resume) : replayRange(b,start!)}),
    ...(initialFilm && {mode:'video',film:initialFilm,lesson:!initialEvent || initialEvent===actionAt(b,initialFilm)?.ref,
      clip:initialFilm,range:initialFilm,focus:seatOf(initialCamera!)} as const),
  }));
  useLayoutEffect(()=>{
    // Seat indices and translated chapter order need not survive reloading a trace.
    // A client clip is never automatically requested again.
    const current = shot.stop!=null ? stops[shot.stop] : null;
    bookmark.current={
      readAs:shot.readAs===b.heroes[shot.focus].hero ? shot.readAs : undefined,
      frameAt:shot.frameAt,eventRef:shot.eventRef,time:shot.time,rate:shot.rate,overview:shot.overview,mode:shot.mode==='depth'?'depth':'map',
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
    // A link from the overview opens its own moment even inside the current clip.
    if (!(store && recent.current.overview) && range && time>=range.from && time<=range.to) {
      interrupt();
      // Scrubbing a clip moves the clock within the existing shot. Selecting
      // a specific row in the log deliberately reframes it.
      setShot(s=>({...s,...(eventRef && {...aim,eventRef,readAs:undefined}),time,playing:false,pauseOn:undefined}));
      return;
    }
    if (store || recent.current.stop!=null || range) remember();
    interrupt();
    setShot(s=>({...s,...aim,time:clamp(time),eventRef,readAs:undefined,playing:false,stop:null,overview:false,range:null,pauseOn:undefined}));
  }
  function choose(i:number, store=true, overview=false, play=false, allowVideo=true) {
    const stop=stops[i];
    if(!stop) return;
    if(store) remember();
    interrupt(store || !overview);
    setChatting(false);
    lastStop.current=i;
    const pair=order.find(p=>p.index===i)?.pair;
    setShot(s=>{
      const next:Shot={...s,readAs:undefined,stop:i,overview,frameAt:stop.t,eventRef:stopRef(stop),time:stop.t,range:null,pauseOn:undefined,
        focus:pair ? seatOf(pair[0]) : me,inspect:false,playing:false,film:null,lesson:false,clip:null,mode:s.mode==='video'?'map':s.mode};
      if (play) return playbackShot(next,stop,allowVideo && s.mode!=='depth');
      const scene=allowVideo && overview && s.mode!=='depth' && sceneFor(b,stop);
      const local=allowVideo && overview && s.mode!=='depth' && !scene && localPlay(b,stop);
      if (local) return {...next,mode:'video',clip:local,range:{from:local.from,to:local.to}};
      return scene ? {...next,...nativeView(scene,[pair?.[0],b.me,pair?.[1]])} : next;
    });
  }
  // A known free-account pause may arrive after the board. An editor's
  // opening frame never overrides an explicit link, question or interaction.
  // Leave auto enabled until the viewer acts or an actual review arrives.
  useLayoutEffect(()=>{
    if (!offerLesson || !auto.current || hasStart || touched.current || stops.length) return;
    const scenes=b.films?.filter(f=>f.lesson?.opening && f.lesson.byHero[b.me] &&
      f.views.some(v=>v.hero===b.me) && filmAt(b,f.at)===f);
    if (scenes?.length!==1) return;
    const scene=scenes[0], event=actionAt(b,scene);
    if (!event) return;
    setShot(s=>({...s,...nativeView(scene,[b.me]),overview:false,lesson:true,
      frameAt:scene.at,eventRef:event.ref,time:scene.at,playing:false}));
  },[offerLesson,b,hasStart,stops.length]);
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
  // A cached review may beat disk discovery. Only replace an untouched
  // opening frame, never an explicit link, chat jump, or camera selection.
  useLayoutEffect(()=>{
    if (!b.local || touched.current || hasStart || question || !shot.overview ||
        shot.stop==null || shot.mode!=='map' || shot.playing || !stops[shot.stop]) return;
    const clip=localPlay(b,stops[shot.stop]);
    if (clip) setShot(s=>({...s,mode:'video',clip,range:{from:clip.from,to:clip.to}}));
  },[b,stops,hasStart,question,shot.overview,shot.stop,shot.mode,shot.playing]);
  // Count from the transport click. A slow first WebGL draw should not
  // postpone the start of the replay clock by another frame.
  const playAt=useRef<number|null>(null);
  useLayoutEffect(()=>{
    const start=playAt.current;
    playAt.current=null;
    if (!shot.playing || shot.mode==='video') return;
    const tick=replayTicks(start??performance.now());
    let frame=0;
    const run=(now:number)=>{
      const delta=tick(now);
      if (delta>0) {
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
    const missingCamera=shot.film && !shot.film.views.some(v=>v.hero===b.heroes[shot.focus].hero);
    const stale=shot.clip?.local && shot.clip.local!==b.local?.source;
    if (shot.mode==='video' && (!shot.clip || missingCamera || stale || shot.time<shot.clip.from || shot.time>shot.clip.to)) {
      // Only the first lookup may fill an untouched opening frame. If the
      // source changed, never restart with a shorter excerpt on the next render.
      if (stale) touched.current=true;
      if (stale && shot.clip?.local?.kind==='steam' && b.local?.source.kind==='steam' &&
          shot.clip.from<=shot.time && shot.time<shot.clip.to) {
        const renewed=clipFor(b,shot.time,shot.clip);
        if (renewed) {
          setShot(s=>({...s,clip:renewed,playing:false}));
          return;
        }
      }
      setShot(s=>({...s,mode:'map',clip:null,film:null,lesson:false,playing:false}));
    }
  },[shot.mode,shot.clip,shot.time,shot.focus,shot.film,b]);
  function toggle(){
    playAt.current=shot.playing || shot.mode==='video' ? null : performance.now();
    if (shot.range) {
      interrupt();
      setShot(s=>({...s,overview:false,measureRef:undefined,playing:!s.playing,time:s.range && s.time>=s.range.to-.01 ? s.range.from : s.time}));
      return;
    }
    if (recent.current.stop!=null) remember();
    interrupt();
    setShot(s=>({...s,measureRef:undefined,playing:!s.playing,time:s.time>=b.to?b.from:s.time,stop:null,overview:false}));
  }
  function nativeView(scene:Film,prefer:(string|undefined)[]):Partial<Shot> {
    return {mode:'video',film:scene,clip:scene,range:{from:scene.from,to:scene.to},
      focus:seatOf(cameraFor(scene,prefer)),inspect:false};
  }
  function switchCamera(key:string) {
    const s=recent.current;
    if (!s.film?.views.some(v=>v.hero===key) || s.mode!=='video') return;
    interrupt();
    setShot(prev=>({...prev,focus:seatOf(key),inspect:false}));
  }
  function playFilm(scene:Film,hero?:string) {
    if (!b.films?.includes(scene)) return;
    interrupt();
    remember();
    setChatting(false);
    const event=actionAt(b,scene);
    setShot(s=>({...s,...nativeView(scene,[hero,b.me]),overview:false,stop:null,lesson:true,readAs:undefined,
      frameAt:event?.t ?? scene.at,eventRef:event?.ref ?? CLOCK_ONLY,time:scene.from,playing:true}));
  }
  // Inspect a decision without changing the player under review or spending
  // a model turn. A camera following a teammate cannot stand in for this hero.
  function inspectPlay(hero:string,at:number,event?:Playback['events'][number],depth=true) {
    const focus=seatOf(hero);
    if (focus<0 || !Number.isFinite(at) || at<b.from || at>b.to ||
        (event && (event.t!==at || !b.events.includes(event) || (event.actor!==focus && event.target!==focus)))) return;
    interrupt();
    remember();
    setChatting(false);
    setShot(s=>({...s,focus,time:at,frameAt:at,eventRef:event?.ref??CLOCK_ONLY,readAs:hero,
      mode:depth?'depth':'map',camera:defaultCamera,range:replayRange(b,at),stop:null,directed:true,pauseOn:undefined,
      inspect:false,playing:false,overview:false,lesson:false,film:null,clip:null}));
  }
  function readRole(hero:string,event:Playback['events'][number]) {
    const focus=seatOf(hero);
    if (focus<0 || !b.events.includes(event)) return;
    const scene=filmAt(b,event.t);
    const native=scene?.views.some(v=>v.hero===hero) ? scene : null;
    interrupt();
    remember();
    setChatting(false);
    setShot(s=>({...s,overview:false,stop:null,inspect:false,playing:false,focus,
      mode:'map',film:null,clip:null,range:replayRange(b,event.t),
      ...(native && nativeView(native,[hero])),lesson:!!native && native.at===event.t,readAs:hero,
      time:event.t,frameAt:event.t,eventRef:event.ref}));
  }
  function video() {
    const s=recent.current, clip=clipFor(b,s.time);
    const scene=filmAt(b,s.time);
    if (scene && s.mode!=='video') {
      interrupt();
      setShot({...s,...nativeView(scene,[b.heroes[s.focus].hero,b.me]),lesson:s.stop==null && !s.overview});
      return;
    }
    if (!clip || s.mode==='video') return;
    interrupt();
    setShot({...s,mode:'video',overview:false,film:null,clip,range:clip,inspect:false,playing:false});
  }
  function watch(allowVideo=true) {
    const s=recent.current, stop=s.stop==null?null:stops[s.stop];
    if(!stop) return;
    interrupt();
    if(!s.range) remember();
    setShot(playbackShot(s,stop,allowVideo));
  }
  function playbackShot(s:Shot,stop:Stop,allowVideo:boolean):Shot {
    const anchors=anchorsOf(stop,b);
    const range={from:clamp(Math.min(...anchors)-7),to:clamp(Math.max(...anchors)+6)};
    const film=allowVideo && sceneFor(b,stop);
    const clip=allowVideo && !film ? (b.local ? localPlay(b,stop) : clipFor(b,stop.t,range)) : null;
    const view=film ? nativeView(film,[b.heroes[s.focus].hero,b.me,order.find(p=>p.index===s.stop)?.pair?.[1]]) : null;
    return {...s,range:clip ? {from:clip.from,to:clip.to} : range,overview:false,frameAt:stop.t,eventRef:stopRef(stop),mode:clip?'video':s.mode==='video'?'map':s.mode,
      clip,film:null,...view,time:view?.range?.from ?? clip?.from ?? range.from,playing:true,inspect:false};
  }
  // A log entry can anchor a clip even if no review could be written.
  // Keep the exact row for simultaneous casts. Do not start a video request.
  function watchAt(at:Playhead, pauseAt?:Playback['events'][number], group?:{from:number;to:number}) {
    const focus=b.heroes.findIndex(u=>u.hero===at.focus);
    if (focus<0 || !Number.isFinite(at.time) || at.time<b.from || at.time>b.to) return;
    const s=recent.current;
    interrupt();
    remember();
    const range=group ? {...group,exchangeRef:at.eventRef} : replayRange(b,at.time);
    const frameAt=pauseAt?.t ?? at.time, eventRef=pauseAt?.ref ?? at.eventRef;
    const event=pauseAt ?? (eventRef && eventRef!==CLOCK_ONLY ? eventAt(b,frameAt,eventRef) : null);
    // The log may identify a structure without its coordinates. A close-up
    // on the player would often miss a tower falling on a different lane.
    const global=event?.t===frameAt && (event.kind==='building' || event.kind==='roshan');
    const clip=b.local && s.mode!=='depth' && !pauseAt ? clipFor(b,at.time,range) : null;
    setShot({...s,focus,overview:false,stop:null,inspect:false,mode:clip?'video':global||s.mode==='video'?'map':s.mode,
      clip,film:null,range,readAs:undefined,time:pauseAt?.t ?? range.from,frameAt,eventRef,playing:!pauseAt});
  }
  function watchEvent(event:Playback['events'][number], group?:{from:number;to:number}) {
    watchAt({time:event.t,focus:b.me,eventRef:event.ref},undefined,group);
  }
  // Compare actions inside this beat without discarding its evidence panel.
  function cue(time:number,eventRef?:string,saveFrame=false) {
    if (!Number.isFinite(time) || time<b.from || time>b.to) return;
    if (saveFrame) remember();
    interrupt();
    setShot(s=>({...s,time,frameAt:time,eventRef,readAs:undefined,overview:false,playing:false,inspect:false,
      range:s.range && time>=s.range.from && time<=s.range.to ? s.range : null}));
  }
  function whole(){
    interrupt();
    setShot(s=>({...s,playing:false,range:null,clip:null,film:null,mode:s.mode==='video'?'map':s.mode}));
  }
  function inspect(index:number){
    interrupt();
    setShot(s=>({...s,focus:index,frameAt:undefined,eventRef:undefined,readAs:undefined,inspect:true,playing:false,
      ...(s.mode==='video' && {mode:'map',clip:null,film:null} as const)}));
  }
  function patch(change: Partial<Shot>) {
    interrupt();
    setShot(s=>({...s,...(change.time!=null || change.mode==='video' ? {pauseOn:undefined}:{}),
      ...(change.camera || change.mode || change.time!=null || change.playing || change.focus!=null ? {measureRef:undefined}:{}),...change}));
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
  return {me,shot,stack,chatting,choose,back,watch,watchAt,watchEvent,video,switchCamera,playFilm,readRole,inspectPlay,whole,cue,seek,toggle,patch,inspect,cursor,onStart,onAnswer,
    overview:()=>{
      if (stops.length) choose(first,true,true);
      else { remember(); patch({overview:true,playing:false,inspect:false,range:null}); }
    },next:()=>choose(((shot.stop ?? lastStop.current)+1)%stops.length),
    resume:()=>choose(lastStop.current), setChatting, dismiss:()=>{
      request.current=null; setChatting(false);
    }, currentClock:fmt(shot.time)};
}
