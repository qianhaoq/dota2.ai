import React, { forwardRef, lazy, Suspense, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { DeepReview, EvidenceItem, EvidenceQueryContext } from '../agent/api';
import { heroRenderPath } from '../agent/dotaAssets';
import { ChatRail, type ChatHandle } from '../agent/ChatRail';
import type { ModelChoice } from '../agent/byokStore';
import { CoachProse } from '../coach/CoachProse';
import { Check, Copy, ArrowUpRight, ChevronDown, ArrowRight, ChevronLeft, CirclePlay } from '../coach/Icons';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { clipFor, CLOCK_ONLY, coachStops, deathSource, defaultCamera, distanceReadback, fmt, limit, pinnedAction, replayRange, selectedEvent, evidenceTime, exactEventRef, proseTarget, sequenceOf, shareReplay, type Playback, type Lang } from './playback';
import { eventText, label, mapName } from './replayCopy';
import { useReplay, type ReplayBookmark } from './useReplay';
import { useMotion, observedFrame } from './motion';
import { FieldReadout, WaveStrip, FieldCast, PlayBeats, PriorReadout } from './FieldReadout';
import { beforeDecision } from './sceneFacts';
import { CaseIndex, CasePanel } from './CasePanel';
import { useGuidedReel } from './useGuidedReel';
import { useFigures } from './useFigures';
import { MatchNotes, MatchReading, openingPause, matchLead, reportCue } from './MatchReading';
import { CounterItems } from './CounterItems';
import { OrderSteps, type OrderPick } from './CounterOrder';
import { TenBoard,hasTen } from './TenBoard';
import { personalClip, replayReport } from './tenData';
import { ten } from './tenCopy';
import { CastOrder, replayMoments, questionPointer, QuestionReplay, ReplayMoments } from './ReplayMoments';
import { PinnedDeath, ReplayRecord } from './ReplayRecord';
import { ClientClip } from './ClientClip';
import { RecordingControl } from './RecordingControl';
import type { LocalRecording, LocalSource, SteamScan } from './localRecording';
import { Cameras, DirectorRail, OpposingPlays } from './DirectorRail';
import { RoleReadings } from './RoleReadings';
import { opponents, programme, roleJob, sceneFor } from './director';
import { filmAt, type Film } from './playback';
import { InkMap } from './InkMap';
import { ReplayTimeline, EventLine, TransportIcon, UnitPanel } from './ReplayTimeline';
import './desk.css';
import './director.css';
import type { CoachReport } from '../coach/types';
import { InkPortrait, InkGallery } from './InkPortrait';
import { InkDecisions, useDecisionPages } from './InkDecisions';
import { InkTrends } from './InkTrends';
import './inkOverview.css';
import { lessonCopy } from './lessonCopy';
import { lessonChapters, recordedChapters } from './lessonChapters';
import { InkLesson, LessonEntry } from './InkLesson';

const BattleView = lazy(()=>import('./BattleView'));
type Props = {
  archive?: React.ReactNode; scoreboard?: CoachReport | null; side?: 'radiant' | 'dire';
  bookmark: ReplayBookmark; evidenceContext?: EvidenceQueryContext;
  report?: (frame:URLSearchParams)=>void; hasChat:boolean;
  board: Playback; lang: Lang; review: DeepReview | null;
  chatting: React.ReactElement<React.ComponentProps<typeof ChatRail>> | null;
  chat: React.RefObject<ChatHandle>; question: string; initialTime: number | null; initialEvent?: string;
  questionChoice?: ModelChoice; questionTime?: number | null; questionEvent?: string;
  won: boolean | null; onPlayer: (hero:string,time?:number)=>void; start?: ()=>void;
  working?: boolean; disabled?: boolean; status?: React.ReactNode; selfReplay?: 'preview'|'limit';
  team: React.ReactNode; problem?: string; startLabel?: string | null; onQuestionSent?: () => void;
  spectator?:boolean; initialCamera?:string; initialRole?:string;
  steam?:SteamScan;
};
export type DeskHandle = { jump: (time:number)=>void; ask: ()=>void };

type NotesProps = {
  notes: React.ReactNode; lang: Lang; perspective: string; hero: string;
  time: number | null; onReturn?: () => void;
};

// Notes use the same reading desk, including for links shared before the
// replay player existed. Unmount the player here so no hidden clock, clip,
// keyboard listener or second chat competes with the evidence being read.
export const ReplayDesk=forwardRef<DeskHandle,Props | NotesProps>(function ReplayDesk(props,ref){
  if (!('notes' in props)) return <ReplayField ref={ref} {...props}/>;
  const {lang,hero,perspective,time,onReturn,notes}=props;
  const t=label(lang);
  return <section className="rd-desk rd-notebook" lang={lang} aria-label={t('takeaway')}>
    <header className="rd-head">
      <div className="rd-perspective">
        <InkPortrait hero={hero} loading="eager"/>
        <b>{perspective}</b>
      </div>
      {onReturn ? <button type="button" onClick={onReturn}>
        <ChevronLeft size={16}/>{t('first')}{time!=null && <time>{fmt(time,true)}</time>}
      </button> : <span>{t('takeaway')}</span>}
    </header>
    {notes}
  </section>;
});

const ReplayField=forwardRef<DeskHandle,Props>(function ReplayField({
  board,archive,scoreboard,side,steam,lang,review:result,bookmark,evidenceContext,chatting,chat,question,initialTime,initialEvent,won,onPlayer,working,
  disabled,start,startLabel,team,report,hasChat,status,problem,onQuestionSent,selfReplay,questionChoice,questionTime,questionEvent,spectator,initialCamera,initialRole,
},ref){
  const [manual,setManual]=useState<LocalRecording|null>(null);
  const [lost,setLost]=useState<{source:LocalSource;time:number}|null>(null);
  const recording=manual ?? steam?.recording;
  const b=useMemo(()=>{
    if (!recording) return board;
    const local=lost?.source===recording.source
      ? {...recording,windows:recording.windows.filter(([a,z])=>lost.time<a || lost.time>=z)}
      : recording;
    return {...board,local};
  },[board,recording,lost]);
  const base=useDota2AiRuntime().surface==='dsh'?shareOrigin():'';
  const root=useRef<HTMLElement>(null);
  const previewTap=useRef<{at:number;x:number;y:number} | null>(null);
  const t=label(lang);
  const review = result && result.lang === lang && result.hero === b.me && String(result.match_id) === b.match_id
    && result.source_mode !== 'opendota_parsed_only' ? result : null;
  const decisionPages = useDecisionPages(review, lang);
  // A late or unreadable recording may change the picture, never the
  // programme. Keep the same stops during a video-to-map handoff.
  const stops=useMemo(()=>coachStops(review,board),[board,review]);
  const match = String(scoreboard?.match?.id) === b.match_id ? scoreboard?.match : null;
  const score = side && match?.score?.length===2 && match.score.every(n=>Number.isFinite(n))
    ? (side==='radiant' ? match.score : [...match.score].reverse()) : null;
  const startAt = initialTime != null && initialTime >= b.from && initialTime <= b.to ? initialTime : null;
  const picks=useMemo(()=>programme(board,review,stops,openingPause(review,stops)),[board,review,stops]);
  const first=picks[0]?.index ?? 0;
  const player=useReplay(b,stops,startAt,question,bookmark,first,initialEvent,picks,initialCamera,
    {offerLesson:!review && !base && !working && selfReplay==='limit',initialRole,
      depth:!!b.facts && !b.mapOnly && !b.local && !b.films?.length && !steam});
  const chapters=useMemo(()=>{
    const written=lessonChapters(board,review,stops);
    if (written.length || (!review && selfReplay!=='limit' && (!start || working))) return written;
    return recordedChapters(board,replayMoments(board).flatMap(group=>group.rows));
  },[board,review,stops,selfReplay,!!start,working]);
  const [book,setBook]=useState<{source:typeof chapters;page:number}|null>(null);
  const entrance=Math.max(0,chapters.findIndex(c=>c.index===first && c.notes.length));
  const figures=useFigures(b);
  const {choose,seek,patch,inspect,toggle}=player;
  const motion=useMotion(b,player.shot,lang);
  const [depthLost,setNoDepth]=useState(false);
  const noDepth=!!b.mapOnly || depthLost;
  const shot=useMemo(()=>({directed:!!b.facts,...player.shot,
    ...(noDepth && player.shot.mode==='depth'?{mode:'map' as const}:{})}),[b,player.shot,motion,noDepth]);
  const [copied,setCopied]=useState(false);
  const [plainLink,setPlainLink]=useState('');
  const [noClip,setNoClip]=useState(false);
  const [missingFilm,setMissingFilm]=useState<Film|null>(null);
  const missingHere=!!missingFilm && shot.time>=missingFilm.from && shot.time<missingFilm.to;
  useEffect(()=>{if (!missingHere || shot.mode==='video') setMissingFilm(null);},[missingHere,shot.mode]);
  const [wide,setWide]=useState(false);
  const showClip=shot.mode==='video' || !!filmAt(b,shot.time) || (!noClip && !!clipFor(b,shot.time));
  const film=shot.mode==='video' ? shot.film : null;
  const canExpand=!!film || !!(shot.mode==='video' && shot.clip?.local);
  const movie=film?.views.find(v=>v.hero===b.heroes[shot.focus].hero);
  const focused=b.heroes[shot.focus];
  const edited=shot.stop==null && !shot.overview && shot.readAs===focused.hero && shot.eventRef
    ? b.editedRoles?.find(r=>r.hero===focused.hero)?.plays.find(p=>p.ref===shot.eventRef && p.at===shot.frameAt) : undefined;
  const lesson=film && shot.lesson && !edited ? film.lesson : undefined;
  const narrated=!!(lesson || edited);
  const preparing=beforeDecision(shot);
  const [lineup,setLineup]=useState(false);
  const [facts,setFacts]=useState(false);
  const [record,setRecord]=useState<EvidenceItem | null>(null);
  const [conversation,setConversation]=useState(hasChat);
  const initial=useRef(false);
  const sendingInitial=useRef(false);
  const current=shot.stop!=null?stops[shot.stop]:null;
  const measurements=useMemo(()=>stops.map(stop=>distanceReadback(b,stop)),[b,stops]);
  const distances=shot.stop==null ? null : measurements[shot.stop];
  const guided=Boolean(current);
  const overview=Boolean(review && shot.overview && !shot.inspect && !player.chatting);
  const reportVisible=Boolean(shot.overview && !shot.inspect && !player.chatting);
  const reportData=useMemo(()=>match && hasTen(scoreboard)?scoreboard:replayReport(b),[b,scoreboard,match]);
  // The hidden end-of-match report retains the reader's expanded hero.
  // Its data and controls do not need to re-render at playback speed.
  const nav=useRef({player,onPlayer,noDepth});
  nav.current={player,onPlayer,noDepth};
  const endReport=useMemo(()=>reportData && <TenBoard report={reportData} hero={b.me} lang={lang} board={b} review={review}
    jump={(hero,at,event)=>{
      nav.current.player.inspectPlay(hero,at,event,!nav.current.noDepth);
      root.current?.scrollIntoView({block:'start',behavior:'instant'});
    }}
    openAudit={(ref,name)=>setRecord({refs:[ref],fact:name})}
    onHero={key=>nav.current.onPlayer(key)}/>,[reportData,b,review,lang]);
  const captions=ten(lang);
  const lead=review ? matchLead(review).sentence : '';
  const cue=review ? reportCue(review,current) : '';
  const chapterFirst=cue!==lead;
  // Preserve direct clock links in a short explanation. Longer coaching
  // and detailed evidence stay one disclosure away below the ten players.
  const why=review?.game_plan?.why;
  const shortLine=why && why!==lead && /\d{1,3}:\d\d/.test(why) && why.length<=(lang==='zh'?48:124);
  const activeEvent=selectedEvent(b,shot);
  const selected=pinnedAction(b,shot,guided);
  const action=guided ? null : selected;
  const [order,setOrder]=useState<OrderPick|null>(null);
  const readingOrder=order && action===order.at && !shot.playing && shot.time===order.at.t &&
    !player.chatting && !shot.readAs ? order : null;
  useEffect(()=>{if (order && !readingOrder) setOrder(null);},[order,readingOrder]);
  const note=useMemo(()=>shot.readAs===focused.hero && action
    ? personalClip(b,review,lang,shot.focus) : undefined,[b,review,lang,shot.focus,shot.readAs,focused.hero,action]);
  const personal=note && note.event.ref===action?.ref && note.event.t===action.t ? note : undefined;
  const headingEvent=current?.pair?.cue.kind==='cast' ? selected : action;
  const deathRef=deathSource(selected,shot.eventRef,current);
  const excerpt=action && replayRange(b,action.t);
  const inExcerpt=!!excerpt && (shot.range?.exchangeRef===action?.ref ||
    (shot.range?.from===excerpt.from && shot.range.to===excerpt.to));
  const sequence = useMemo(()=>current ? sequenceOf(current.evidence,b,current.t) : [],[current,b]);
  const index=picks.findIndex(p=>p.index===shot.stop);
  const pair=useMemo(()=>picks[index]?.pair ?? opponents(b,current?.pair?.cue ?? selected),[picks,index,b,current,selected]);
  const pairedActions=pair && !shot.inspect && !player.chatting && !selfReplay && !film &&
    (current || (!shot.playing && selected)) ? <OpposingPlays board={b} shot={shot} lang={lang} pair={pair}
      at={current?.t ?? selected!.t} base={base} follow={(i,time,eventRef)=>{
        if(time!=null) player.cue(time,eventRef);
        patch({focus:i,playing:false,inspect:false,overview:false,
          ...(shot.clip?.local && {mode:'map' as const,clip:null,film:null})});
      }}/> : null;
  // The named choice and the first picture must agree. Don't paste a
  // compliment from a different fight under the selected replay frame.
  const direction=overview && current && picks[index]?.pair ? <div className="rd-leadin">
    <button type="button" data-local-play="" onClick={()=>visit(shot.stop!)}>
      <time>{fmt(current.t)}</time> {current.title} <ArrowUpRight size={15}/>
    </button>
  </div> : undefined;
  const pauseHere=()=>patch({ playing:false });
  const intoView=()=>root.current?.scrollIntoView({block:'start',behavior:'instant'});
  const goTo=(time:number,eventRef?:string)=>{
    if (time<b.from || time>b.to) return;
    seek(time,true,eventRef);
    intoView();
  };
  const itemTime=(time:number,ref:string)=>{
    goTo(time,ref);
    if (!noDepth && shot.mode!=='video') patch({mode:'depth',focus:player.me});
  };
  // One entry on the back stack for the whole sequence. A step can
  // share a timestamp with another event, so carry the exact log ref.
  const openStep=(step:OrderPick)=>{
    const {t:time,ref}=step.at;
    player.cue(time,ref,!readingOrder);
    if (!readingOrder) intoView();
    patch({stop:null,range:null,pauseOn:undefined,focus:player.me,...(!readingOrder && !noDepth && {mode:'depth'})});
    setOrder(step);
  };
  // Follow a cited pause without throwing away its explanation. A manual
  // scrub or chat jump still owns the playhead independently of the coach.
  const readAt=(at:number,chapter?:number,source?:EvidenceItem,eventRef?:string)=>{
    if (!Number.isFinite(at) || at<b.from || at>b.to) return;
    const {index:i,time,ref}=source ? {
      index:stops.findIndex(s=>s.evidence.includes(source) || s.anchors?.includes(source)),
      time:at,ref:eventRef ?? CLOCK_ONLY,
    } : proseTarget(stops,b,at,chapter);
    if (i<0) seek(time,true,ref);
    else {
      if (i!==shot.stop || overview || shot.inspect || player.chatting) choose(i);
      // A sample or an unresolved action in a record is a time-only seek.
      // Keep the chapter open without borrowing the chapter's event.
      player.cue(time,ref);
    }
    intoView();
  };
  const back=()=>{player.back(); setFacts(false);};
  useImperativeHandle(ref,()=>({
    jump:goTo, ask:()=>{player.setChatting(true); patch({playing:false,inspect:false}); intoView();},
  }));
  const askNow=Boolean(question && chatting && !initial.current);
  useEffect(()=>{
    if (!askNow || initial.current || !chat.current) return;
    // In StrictMode the first mount is torn down before an async turn can start.
    const timeout=setTimeout(()=>{
      if (!chat.current) return;
      if(questionChoice && !questionChoice.current()){
        chat.current.prefill(question);
        initial.current=true;
        onQuestionSent?.();
        return;
      }
      sendingInitial.current=true;
      initial.current=chat.current.send(question);
      if (initial.current) onQuestionSent?.();
      sendingInitial.current=false;
    },0);
    return ()=>clearTimeout(timeout);
  },[askNow,chat,question,onQuestionSent,questionChoice]);
  useEffect(()=>{
    if (!copied) return;
    const timer=setTimeout(()=>setCopied(false),2000);
    return ()=>clearTimeout(timer);
  },[copied]);
  useEffect(()=>{ setFacts(false); setRecord(null); },[shot.stop,review]);
  const shareTitle=t(copied?'copied':overview?'shareMatch':'share');
  const replayLink=()=>{
    const ref=shot.frameAt===shot.time ? shot.eventRef : activeEvent?.ref;
    const link=new URL(shareReplay(base || window.location.origin,b,lang,overview ? null : shot.time,ref));
    if (movie && !overview && film && shot.time<film.to) link.searchParams.set('film',movie.hero);
    if ((edited && edited.at===shot.time && link.searchParams.get('event')===edited.ref) ||
        (personal && personal.event.t===shot.time && link.searchParams.get('event')===personal.event.ref)) {
      link.searchParams.set('read_as',focused.hero);
    }
    return link;
  };
  const share=async()=>{
    const url=replayLink().toString();
    try { await navigator.clipboard.writeText(url); setCopied(true); setPlainLink(''); }
    catch {setPlainLink(url);}
  };
  const nearTitle=!review && !selfReplay && !shot.inspect && !player.chatting;
  const notesLink=report && <div className="rd-details">
    <button type="button" onClick={()=>report(replayLink().searchParams)}>
      {t(review?'review':'record')}<ArrowRight size={16}/>
    </button>
  </div>;
  const jumpMarker=(i:number)=>{choose(i); setFacts(false);};
  const trends=<InkTrends board={b} lang={lang} stops={stops} active={shot.stop} scoreboard={scoreboard}
    onStop={i=>visit(i)} onTime={goTo}/>;
  const previous=player.stack.length>0;
  const nextIndex=shot.stop==null ? -1 : index>=0 ? picks[index+1]?.index ?? -1 : shot.stop+1;
  const next=stops[nextIndex];
  const canStart=!review&&!working;
  const reset=()=>{ seek(b.from,true); player.setChatting(false); patch({focus:player.me,inspect:false,range:null,stop:null,clip:null,mode:shot.mode==='video'?'map':shot.mode}); };
  const title=edited?.title ?? lesson?.title ?? (action ? eventText(b,action,lang) : selfReplay ? t('watchInstead') :
    current?.title ?? (review && !stops.length ? review.verdict : working ? t('drag') : t('manual')));
  const explanation=edited?.text ?? lesson?.byHero[focused.hero] ?? personal?.text ?? current?.detail ?? (!action && review && !stops.length ? review.game_plan?.why : '');
  const alongside=personal && narrated && personal.text!==title && personal.text!==explanation;
  const shortPrompt=!!explanation && explanation!==title && Array.from(explanation).length<=(lang==='zh'?54:124);
  const plan=review?.draft_blueprint?.win_condition || review?.game_plan?.why;
  const chatVisible=player.chatting && Boolean(chatting) && !shot.inspect;
  // On a phone the input starts below the map. Keep the reply and the
  // submitted question in view even if the previous chapter was much taller.
  function showOnPhone(selector:string, block:ScrollLogicalPosition) {
    if(root.current && root.current.clientWidth<=715) revealControl(selector,block);
  }
  // A short desktop viewport can also put the clock beneath the event index.
  // Measure after the selected action and its details have actually changed.
  function revealControl(selector:string, block:ScrollLogicalPosition) {
    const desk=root.current;
    if(!desk) return;
    requestAnimationFrame(()=>{
      if(!desk.isConnected) return;
      const el=desk.querySelector<HTMLElement>(selector);
      if(!el) return;
      const box=el.getBoundingClientRect();
      if(box.top<64 || box.bottom>window.innerHeight) el.scrollIntoView({block,behavior:'instant'});
    });
  }
  const visit=(i:number)=>{
    jumpMarker(i);
    root.current?.querySelector<HTMLElement>('.rd-reading')?.focus({preventScroll:true});
    intoView();
  };
  const proof=(e:EvidenceItem)=>{pauseHere(); setRecord(e);};
  function watchPick(i:number){
    choose(i,true,false,true,!noClip || !!sceneFor(b,stops[i]));
    setFacts(false);
    intoView();
    showOnPhone('.rd-transport','end');
  }
  const reel=useGuidedReel(shot,current,picks,index,patch,i=>choose(i,true,false,true));
  const offerReel=overview && index===0 && picks.length>1 && !!steam && shot.mode!=='depth';
  const takeOver=(e:React.SyntheticEvent)=>{
    if (!(e.target as Element).closest('[data-coach-reel]')) reel.cancel();
  };
  function runScene(scene:Film){
    player.playFilm(scene);
    setFacts(false);
    intoView();
    showOnPhone('.rd-transport','end');
  }
  const closeUnit=()=>{
    patch({inspect:false});
    root.current?.querySelector<HTMLElement>('.rd-scene [aria-pressed="true"].rd-unit, .rd-tags button[aria-pressed="true"]:not([hidden])')
      ?.focus({preventScroll:true});
  };
  const active=chatting && React.cloneElement(chatting, {
    // Chat tickets and chapter indices both start small. If they share a
    // sibling key React leaves a stale chapter behind on every clock tick.
    key:'chat:'+String(chatting.key ?? 'link'),
    drawer:false, open:chatVisible, suggestions:[], onCollapse:undefined, onJumpTime:goTo,
    replay:{
      cursor:()=>{
        if(!sendingInitial.current) return player.cursor();
        if(questionTime==null || !Number.isFinite(questionTime) || questionTime<b.from || questionTime>b.to) return;
        // Preserve the submitted log row even if the preview has since moved.
        // A stale row or a clock-only link must not select a different action.
        const eventRef=questionEvent && (exactEventRef(b,questionTime,questionEvent) ?? CLOCK_ONLY);
        return {time:Math.floor(questionTime*10+1e-6)/10,focus:b.me,eventRef};
      },
      onStart:()=>{setConversation(true); player.onStart(sendingInitial.current); showOnPhone('.rd-dismiss','start');}, onAnswer:player.onAnswer,
      onDismiss:()=>{player.dismiss(); showOnPhone('.rd-chapter','start');},
      describe:(at,q)=>(q && questionPointer(at,q)!==at ? t('atSend')+' ' : '')+
        fmt(at.time,at.time%1!==0)+' · '+mapName(b,at.focus,lang),
      limitedReplay:(at,q)=>{
        const point=questionPointer(at,q);
        return point && <QuestionReplay board={b} at={point} lang={lang} onOpen={row=>{
          player.watchAt(point,row);
          showOnPhone('.rd-transport','end');
        }}/>;
      },
      revisit:at=>{
        const i=b.heroes.findIndex(u=>u.hero===at.focus);
        goTo(at.time);
        if(i>=0) patch({focus:i,inspect:false,eventRef:at.eventRef,frameAt:at.eventRef ? at.time : undefined});
      },
      placeholder:(focused.side==='me'?t('here'):t('about').replace('{hero}',mapName(b,focused.hero,lang)))+
        ' · '+fmt(shot.time,!shot.playing && Math.floor(shot.time*10+1e-6)%10!==0),
    },
  });
  return <section ref={root} className="rd-desk" lang={lang} aria-label={t('field')} data-mode={shot.mode}
    data-wide={canExpand && wide || undefined} data-reel={reel.phase}
    onPointerDownCapture={takeOver} onKeyDownCapture={e=>{
      if (e.key==='Escape' && reel.phase) e.stopPropagation();
      else takeOver(e);
    }}
    onFocusCapture={e=>{if ((e.target as Element).matches('input,textarea,[contenteditable]')) reel.cancel();}}
    onClickCapture={e=>{
      takeOver(e);
      // A phone can scroll a second row of actions under the finger when
      // bringing playback into view. Touch clicks can both have detail=1.
      if (!e.detail) return;
      const button=(e.target as Element).closest('button');
      if (!button) return;
      // A fast read can also replace the retry button with another control.
      const repeated=(last: ReplayBookmark['retryTap'] | null)=>last && e.timeStamp-last.at<550 &&
        Math.hypot(e.clientX-last.x,e.clientY-last.y)<32;
      const local=button.closest('[data-local-play]');
      if (repeated(bookmark.retryTap) || (!local && (button.type==='submit' || button.closest('.rd-actions, .ag-chat-retry')) &&
          repeated(previewTap.current))) {
        e.preventDefault();
        e.stopPropagation();
      } else if (local) {
        previewTap.current={at:e.timeStamp,x:e.clientX,y:e.clientY};
      }
    }}
    onKeyDown={e=>{
      const input=(e.target as HTMLElement).closest('input,textarea,button,select,summary,a,[role="button"]');
      if(e.key==='Escape'){
        if(wide && canExpand)setWide(false);
        else if(shot.inspect)closeUnit();
        else if(lineup)setLineup(false);
        else if(chatVisible)player.dismiss();
        else if(previous)back();
      } else if(!input && !e.altKey && !e.ctrlKey && !e.metaKey) {
        if(e.key===' '){e.preventDefault(); toggle();}
        if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault(); seek(shot.time+(e.key==='ArrowLeft'?-5:5));}
      }
    }}>
    {record && <ReplayRecord board={b} lang={lang}
      context={evidenceContext} item={record} onClose={()=>setRecord(null)}
      openDeath={(time,ref)=>{
        const event=b.events.find(e=>e.t===time && e.ref===ref && e.kind==='death');
        const hero=event?.target==null?null:b.heroes[event.target]?.hero;
        if (event&&hero) {
          player.inspectPlay(hero,time,event,!noDepth);
          intoView();
        }
      }}
      cue={(time,ref)=>readAt(time,undefined,record,ref)}/>}
    <header className="rd-head">
      <div className="rd-id">
        <div className="rd-perspective">
          <InkPortrait hero={b.me} loading="eager"/>
          {spectator && <small>{t('angleLabel')}</small>}
          <b>{b.names[b.me]}</b><ChevronDown size={14}/>
          <select aria-label={t('angle')} value={b.me} onChange={e=>onPlayer(e.target.value,overview ? undefined : shot.time)}>
            {(['ally','enemy'] as const).map(side=><optgroup label={t(side)} key={side}>
              {b.heroes.filter(u=>(u.side==='enemy')===(side==='enemy')).map(u=>
                <option key={u.hero} value={u.hero}>{b.names[u.hero]}</option>)}
            </optgroup>)}
          </select>
        </div>
        <span>#{b.match_id}</span>
        {score && <strong className="ink-result">{score.join(' : ')}</strong>}
        {Number.isFinite(match?.duration) && match?.duration!=null && match.duration>0 && <time className="ink-duration">{fmt(match.duration)}</time>}
        {won!=null && <span className={won?'is-win':''}>{t(won?'win':'loss')}</span>}
      </div>
      <div className="rd-tools">
        <button type="button" aria-expanded={lineup} onClick={()=>{setLineup(!lineup);pauseHere();}}>{t('lineup')}</button>
        {team}
        <button type="button" onClick={share} aria-label={shareTitle} title={shareTitle}>
          {copied?<Check size={16}/>:<Copy size={16}/>}
        </button>
      </div>
    </header>
    {plainLink && <input className="rd-share" aria-label={shareTitle} readOnly value={plainLink} onFocus={e=>e.target.select()} />}
    {lineup&&<div className="rd-lineup">
      {(['ally','enemy'] as const).map(side=><div key={side}><strong>{t(side)}</strong>
        {b.heroes.map((u,i)=>(u.side==='enemy')===(side==='enemy')&&<button key={u.hero}
          type="button" aria-pressed={i===shot.focus} aria-label={b.names[u.hero]} aria-description={roleJob(review,u.hero)}
          onClick={()=>{inspect(i);setLineup(false);}}>
          <InkPortrait hero={u.hero}/><span>{b.names[u.hero]}
            {roleJob(review,u.hero) && <small>{roleJob(review,u.hero)}</small>}</span>
        </button>)}</div>)}
      {plan && <CoachProse text={plan} lang={lang} onJumpTime={t=>{setLineup(false); goTo(t);}}/>}
    </div>}
    {archive}
    <div className={reportVisible && review && lead ? "rd-opening" : undefined}>
    {reportVisible && review && lead && <div className="tb-cue ink-summary" data-chapter={chapterFirst || undefined}>
      {current && <button type="button" aria-label={captions('play')+' '+fmt(current.t)} onClick={()=>{
        visit(shot.stop??first);
        if (!noDepth && shot.mode!=='video') patch({mode:'depth',focus:player.me});
      }}>{chapterFirst && <span>{captions('firstLook')}</span>}▶ {fmt(current.t)}</button>}
      <h1>{cue}</h1>
    </div>}
    {reportVisible && !preparing && <CounterItems board={b} lang={lang} onTime={itemTime} onStep={openStep}/>}
    {reportData && <div hidden={!reportVisible}>
      {endReport}
    </div>}
    {!review && !shot.inspect && !player.chatting && <LessonEntry chapters={chapters} lang={lang} start={0}
      launch={page=>{pauseHere();setBook({source:chapters,page});}}/>}
    {overview && review && <>
      <section className="ink-summary">
        {!preparing && <CaseIndex board={b} review={review} lang={lang} stops={stops} visit={visit}/>}
        <LessonEntry chapters={chapters} lang={lang} start={entrance}
          launch={page=>{pauseHere();setBook({source:chapters,page});}}/>
        <details className="tb-reading" open={shortLine ? true:undefined}><summary>{captions('explained')}</summary>
          <MatchReading review={review} lang={lang} pause={current ?? undefined} ink summaryLine={reportVisible?cue:undefined}
            jump={readAt} measurements={measurements} direction={direction ?? <></>}/>
        </details>
      </section>
    </>}
    </div>
    {overview && review && <section className="ink-summary">
      <InkDecisions review={review} pagination={decisionPages} board={b} lang={lang} stops={stops} jump={readAt} visit={visit} onTime={goTo}
        cue={(i,row)=>{choose(i);player.cue(row.t,row.ref);intoView();}}/>
    </section>}
    {book?.source===chapters && <InkLesson b={b} lang={lang} review={review}
      report={scoreboard} chapters={chapters} initial={book.page} close={()=>setBook(null)}
      open={(at,ref)=>{setBook(null);goTo(at,ref);}}/>}
    {overview && trends}
    <div className="rd-stage" data-overview={overview || undefined} data-guided={!!(b.facts && !overview && !shot.inspect &&
      !chatVisible && !selfReplay && shot.mode!=='video' && (current || selected)) || undefined}>
      <div className="rd-reading" tabIndex={-1}>
        {chatVisible && <h1 className="rd-heading-hidden">{b.names[b.me]} · {t('ask')}</h1>}
        {shot.inspect && <>
          <h1 className="rd-heading-hidden">{b.names[focused.hero]} · {fmt(shot.time,true)}</h1>
          <UnitPanel key={focused.hero} b={b} lang={lang} shot={shot} close={closeUnit} portrait={base + heroRenderPath(focused.hero)}>
            {roleJob(review,focused.hero) && <div className="rd-job">{roleJob(review,focused.hero)}</div>}
            <ReplayMoments board={b} lang={lang} shot={shot} focus={shot.focus} play={event=>{
              player.watchAt({time:event.t,focus:focused.hero,eventRef:event.ref});
              showOnPhone('.rd-transport','end');
            }}/>
            {shot.mode==='depth' && figures.controls(focused.hero,lang)}
          </UnitPanel>
        </>}
        {!chatVisible && !shot.inspect && <div className="rd-chapter" data-free={!!selfReplay || undefined}
          key={'chapter:'+(selfReplay?'free':overview ? 'overview' : shot.stop ?? 'manual')}>
          {overview && review ? <>
            {current && <div className="ink-now"><time>{fmt(current.t)}</time>
              <h2>{current.title}</h2>{!distances && current.detail && current.detail!==current.title &&
                <CoachProse text={current.detail} onJumpTime={at=>readAt(at,shot.stop ?? undefined)} lang={lang}/>}
            </div>}
            {pairedActions}
          </> : <>
          <div className="rf-prompt">
          <div className="rd-kicker">
            {previous&&<button type="button" className="rd-back" onClick={back}><ChevronLeft size={14}/>{t('back')}</button>}
            <time>{fmt(lesson && film ? film.at : edited?.at ?? headingEvent?.t ?? current?.t ?? shot.time, narrated || !!headingEvent || !!current && current.t%1!==0)}</time>
            {lesson && <span>{t('lesson')}</span>}
            {review && <button type="button" className="rd-back" onClick={player.overview}>{t('overview')}</button>}
            {reel.phase==='hold' && <span className="rd-decision">{t('reelMoment')}</span>}
            {shot.stop==null && !lesson && <span>{b.names[focused.hero]}{edited && ' · '+t('editor')}</span>}
          </div>
          <h1>{preparing?captions('lookFirst'):title}</h1>
          {!preparing && readingOrder && <OrderSteps lang={lang} order={readingOrder} pick={openStep}/>}
          {!preparing && alongside && <aside className="tb-personal">
            <strong>{captions('seatNote')}</strong>
            <CoachProse text={personal.text} onJumpTime={at=>readAt(at)} lang={lang}/>
          </aside>}
          {!!b.facts && (current || selected) && <PlayBeats b={b} lang={lang} s={shot} patch={patch} toggle={toggle}/>}
          {preparing?<PriorReadout b={b} lang={lang} s={shot}/>:shortPrompt &&
            <CoachProse text={explanation} onJumpTime={at=>readAt(at,shot.stop ?? undefined)} lang={lang}/>}
          </div>
          {!preparing && <div className="rf-evidence">
          {nearTitle && notesLink}
          {selfReplay && !narrated && <>
            {status}
            <ReplayMoments board={b} lang={lang} shot={shot} play={(e,group)=>{
              player.watchEvent(e,group);
              revealControl('.rd-transport','end');
            }}/>
          </>}
          {!shortPrompt && explanation && explanation!==title && <CoachProse text={explanation} onJumpTime={at=>readAt(at,shot.stop ?? undefined)} lang={lang}/>}
          {pairedActions}
          {(current || selected) && <CasePanel board={b} at={current?.t??selected!.t} lang={lang} review={review} pause={pauseHere}
            hero={shot.readAs} refs={current?.evidence.flatMap(e=>e.refs)??(selected?.cite?[selected.cite]:[])}/>}
          {distances && <aside className="rd-distances" aria-label={t('basis')}>
            <strong>{t('measured')}</strong>
            <span>{t('measuredDistance').replace('{hero}',distances.hero)
              .replace('{cast}',fmt(distances.at)).replace('{actual}',distances.actual.toLocaleString(lang))
              .replace('{start}',fmt(distances.from)).replace('{field}',distances.field.toLocaleString(lang))}</span>
          </aside>}
          {current && <button type="button" className="rd-source" aria-expanded={facts} onClick={()=>setFacts(!facts)}>
            {t('basis')} <ChevronDown size={13}/>
          </button>}
          {facts&&current && <ul className="rd-facts">{current.evidence.map((ev,i)=>{
            const when=evidenceTime(ev,b);
            return <li key={i}>{when!=null && when>=b.from && when<=b.to &&
              <button type="button" onClick={()=>player.cue(when,ev.refs[0])}>{fmt(when,when%1!==0)}</button>}{ev.fact}{' '}
              <button type="button" className="rd-proof" aria-haspopup="dialog"
                onClick={()=>proof(ev)}>{t('replayLog')}<ArrowUpRight size={13}/></button>
            </li>;
          })}</ul>}
          {current && facts && sequence.length>0 && <div className="rd-sequence" role="group" aria-label={t('fight')}>
            {sequence.map(event=><button type="button" key={event.ref} onClick={()=>player.cue(event.t,event.ref)}
              aria-pressed={activeEvent?.ref===event.ref && Math.abs(shot.time-event.t)<.05}>
              <time>{fmt(event.t,true)}</time><span>{eventText(b,event,lang)}</span>
            </button>)}
          </div>}
          </div>}
          </>}
          <div className="rf-options">
          {problem && <p role="status">{problem}</p>}
          <div className="rd-actions">
            {/* Keep the local control in place. A second tap must never land on a model request. */}
            {narrated && film && <button type="button" data-local-play="" className="rd-primary"
              onClick={()=>patch({time:film.from,playing:true})}><CirclePlay size={18}/>{t('fromStart')}</button>}
            {!lesson && action && <button type="button" data-local-play="" aria-pressed={inExcerpt && shot.playing}
              className={canStart && start && startLabel && !selfReplay && !narrated ? 'rd-replay-here' : 'rd-primary'}
              onClick={()=>{
                if(inExcerpt) { toggle(); return; }
                player.watchAt({time:action.t,focus:focused.hero,eventRef:action.ref});
                showOnPhone('.rd-transport','end');
              }}><TransportIcon kind={inExcerpt && shot.playing?'pause':'play'}/>{t(inExcerpt && shot.playing && shot.range?.exchangeRef?'pauseFight':'watch')}</button>}
            {canStart && start && startLabel && <button type="button" className={selfReplay || narrated?'rd-retry':'rd-primary'} disabled={disabled}
              onClick={start}>{selfReplay?t('reviewRetry'):startLabel}<ArrowRight size={16}/></button>}
            {guided && !overview && chapters.some(c=>c.index===shot.stop) &&
              <button type="button" aria-haspopup="dialog" data-local-play="" onClick={()=>{
                pauseHere();setBook({source:chapters,page:chapters.findIndex(c=>c.index===shot.stop && c.notes.length)});
              }}>{lessonCopy(lang)('enter')}<ArrowRight size={16}/></button>}
            {guided && <>
              <button type="button" className="rd-primary" data-local-play="" data-coach-reel={!!offerReel || !!reel.phase || undefined} onClick={()=>{
                if (reel.phase) {reel.stop();return;}
                if (offerReel) reel.start();
                player.watch((!noClip || !!current && !!sceneFor(b,current)) && shot.mode!=='depth');
                // Collapsing the report above the stage can leave the video above the viewport.
                if (overview) intoView();
                showOnPhone('.rd-transport','end');
              }}>{reel.phase ? <><TransportIcon kind="pause"/>{t('stopReel')} <time>{index+1}/{picks.length}</time></> :
                <><CirclePlay size={18}/>{offerReel ? t('reel').replace('{n}',String(picks.length)) : t('watch')}
                  {!offerReel && overview && current && <time>{fmt(current.t)}</time>}</>}</button>
              {next && !overview && <button type="button" className="rd-follow" data-local-play="" onClick={()=>watchPick(nextIndex)}
                title={t('more')+' · '+fmt(next.t)+' '+next.title}>
                <time>{fmt(next.t)}</time><span>{next.title || t('more')}</span><ArrowRight size={16}/>
              </button>}
            </>}
            {!guided && stops.length>0 && !narrated && <button type="button" className={action?'rd-follow':'rd-primary'} onClick={player.resume}>{t('guide')}<ArrowRight size={16}/></button>}
            {overview && current && <button type="button" className="rd-inline-log" aria-haspopup="dialog"
              onClick={()=>proof(current.anchors?.[0] ?? current.evidence[0])}>{t('replayLog')}<ArrowUpRight size={14}/></button>}
            {!narrated && !overview && (!next || !guided) && shot.time!==b.from && <button type="button" onClick={reset}>{t('start')}</button>}
            {conversation && <button type="button" onClick={()=>{player.setChatting(true); pauseHere();}}>{t('ask')}</button>}
          </div>
          {!preparing && (!selfReplay || narrated) && status}
          {!preparing && !lesson && selected && <CastOrder board={b} lang={lang} action={selected} select={e=>player.cue(e.t,e.ref)}/>}
          {!preparing && !lesson && selected && deathRef && <PinnedDeath key={[b.match_id,b.me,lang,selected.ref,selected.t,deathRef].join('/')}
            board={b} lang={lang} event={selected} cite={deathRef} desk={root}/>}
          {!reportVisible && !preparing && !lesson && selected?.kind==='death' && shot.time===selected.t && !shot.playing &&
            <CounterItems board={b} lang={lang} death={selected} onTime={itemTime} onStep={openStep}/>}
          </div>
        </div>}
        {active}
      </div>
      <div className="rf-viewport" data-controls={!!b.facts && shot.mode!=='video' || undefined}>
      <div className="rd-scene" data-mode={shot.mode} data-recording={shot.clip?.local?.kind} tabIndex={0} role="group" aria-label={t('field')}>
        <div className="rd-perspectives">
          {shot.mode!=='video' && !!b.facts?.wards?.length && <button type="button" className="rf-wards"
            title={captions('wardsOnly')} aria-pressed={shot.wards!==false}
            onClick={()=>patch({wards:shot.wards===false})}>
            <svg width="17" height="15" viewBox="0 0 20 16" aria-hidden="true"><path d="M1 8Q10 -4 19 8Q10 20 1 8Z" fill="none" stroke="currentColor" strokeWidth="1.8"/><circle cx="10" cy="8" r="3" fill="currentColor"/></svg>
            <span>{captions('points')}</span></button>}
          <button type="button" aria-pressed={shot.mode==='map'} onClick={()=>patch({mode:'map',clip:null,film:null,lesson:false})}>{t('field')}</button>
          <button type="button" aria-pressed={shot.mode==='depth'} disabled={noDepth} onClick={()=>patch({mode:'depth',clip:null,film:null,lesson:false})}>{t('depth')}</button>
          {showClip && <button type="button" aria-pressed={shot.mode==='video'} onClick={player.video}>{t('video')}</button>}
        </div>
        {shot.mode!=='video' && <FieldCast b={b} lang={lang} s={shot} measure={measureRef=>patch({measureRef})}/>}
        {film && <Cameras board={b} shot={shot} lang={lang} base={base} swap={player.switchCamera}/>}
        {shot.mode==='video' && shot.clip && (!film || movie) ? <ClientClip
          key={movie?.sha256 ?? shot.clip.from+'/'+shot.clip.to+'/'+(shot.clip.local?.kind ?? '')} match={b.match_id} clip={shot.clip} shot={shot} lang={lang}
          digest={movie?.sha256} cameraName={movie && b.names[movie.hero]} toggle={toggle}
          update={patch} failed={()=>{
            if (shot.clip?.local) setLost({source:shot.clip.local,time:shot.clip.from});
            else if (film) setMissingFilm(film); else setNoClip(true);
            patch({mode:'map',playing:!!(shot.clip?.local && reel.phase && shot.playing),clip:null,film:null,lesson:false});
          }}/>
          : shot.mode==='depth'?<Suspense fallback={<span className="rd-loading">{t('loading')}</span>}>
          <BattleView board={b} shot={shot} lang={lang} onSelect={inspect} models={figures.models}
            openMap={()=>patch({mode:'map'})}
            onMove={camera=>patch({camera,playing:false})} onLost={()=>{setNoDepth(true);patch({mode:'map'});}}/>
          <div className="rd-orbit">
            <button aria-label={t('in')} type="button" onClick={()=>patch({camera:{...shot.camera,zoom:limit(shot.camera.zoom*1.3,.45,3.4)}})}>+</button>
            <button aria-label={t('out')} type="button" onClick={()=>patch({camera:{...shot.camera,zoom:limit(shot.camera.zoom/1.3,.45,3.4)}})}>−</button>
            <button aria-label={t('reset')} type="button" onClick={()=>patch({camera:defaultCamera})}>↺</button>
          </div>
        </Suspense>:<InkMap board={b} shot={shot} lang={lang} onSelect={inspect} onPlacement={at=>seek(at,true,CLOCK_ONLY)}/>}
        {canExpand && <button type="button" aria-pressed={wide} className="rd-wide" onClick={()=>setWide(value=>!value)}>
          {t(wide?'compact':'cinema')}<ArrowUpRight size={14}/></button>}
        {steam && steam.state!=='disabled' && !film && shot.mode!=='depth' ?
          <RecordingControl b={b} scan={steam} lang={lang} time={shot.time} pause={pauseHere} viewing={shot.mode==='video'}
            lost={!!lost && lost.source===recording?.source && !showClip}
            sync={(local,at)=>{
              setManual(local);setLost(null);
              const clip=local && at!=null && clipFor({...board,local},at);
              if (clip && at!=null) {
                seek(at,true);
                patch({mode:'video',clip,range:{from:clip.from,to:clip.to},time:at,inspect:false,playing:false,overview:false});
              } else patch({mode:'map',clip:null,range:null,playing:false});
            }}/>
          : <p className="rd-note">{shot.mode==='video'?t('footage'):noClip||missingHere?t('noClip'):noDepth?t('unavailable'):
            (shot.mode==='depth'?t('tilt')+' · ':'')+(observedFrame(b,shot.focus,shot.time)!==undefined?captions('diagram')+' · '+captions('sample')+' ≈ 0.25s':shot.mode==='depth'?t('diagram'):t('note'))}</p>}
      </div>
      <WaveStrip b={b} s={shot} lang={lang} seek={at=>seek(at,true)} onToggle={()=>patch({waves:shot.waves===false})}/>
      {b.facts && <FieldReadout b={b} s={shot} lang={lang} inspect={inspect}
        select={i=>patch({focus:i,playing:false,readAs:undefined,overview:false,inspect:true})}/>}
      </div>
      <EventLine b={b} shot={shot} lang={lang} pause={pauseHere} step={v=>seek(v)} jump={(v,ref)=>seek(v,true,ref)}/>
      <ReplayTimeline b={b} shot={shot} lang={lang} stops={stops} jump={v=>seek(v)}
        choose={jumpMarker} whole={player.whole} toggle={toggle} pause={pauseHere} rate={rate=>patch({rate})}/>
    </div>
    {!review && !working && !selfReplay && !shot.inspect && !player.chatting && trends}
    <DirectorRail board={b} lang={lang} shot={shot} picks={picks} stops={stops} choose={watchPick} play={runScene}/>
    <div className="ink-index">
      <InkGallery lang={lang} heroes={b.heroes.map(h=>h.hero)} onOpen={pauseHere} onHero={hero=>{
        const i=b.heroes.findIndex(u=>u.hero===hero);
        if(i>=0){inspect(i);setLineup(false);intoView();}
      }}/>
      {!base && lang==='zh' && b.match_id==='9100904020' &&
        <a href="/ink-replay.html">兽王视角 · 八波精讲 <ArrowUpRight size={15}/></a>}
    </div>
    <RoleReadings initial={edited ? focused.hero : undefined} board={b} review={review} picks={picks} stops={stops} lang={lang} base={base}
      read={(hero,event)=>{
        player.readRole(hero,event);
        setFacts(false);
        setLineup(false);
        root.current?.querySelector<HTMLElement>('.rd-reading')?.focus({preventScroll:true});
        intoView();
      }} visit={(hero,i)=>{
        const focus=b.heroes.findIndex(u=>u.hero===hero);
        if (focus<0) return;
        visit(i);
        patch({focus});
      }}/>
    {review && <MatchNotes review={review} lang={lang} jump={readAt} stops={stops} selected={shot.stop} choose={visit} inspect={proof}/>}
    {!nearTitle && notesLink}
  </section>;
});
