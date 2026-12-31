import React, { forwardRef, lazy, Suspense, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import type { DeepReview, EvidenceItem, EvidenceQueryContext } from '../agent/api';
import { heroRenderPath } from '../agent/dotaAssets';
import { ChatRail, type ChatHandle } from '../agent/ChatRail';
import type { ModelChoice } from '../agent/byokStore';
import { CoachProse } from '../coach/CoachProse';
import { Lineup } from './Lineup';
import { useTheme } from '../coach/themeStore';
import { Check, Copy, ArrowUpRight, ChevronDown, ArrowRight, ChevronLeft, CirclePlay } from '../coach/Icons';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { clipFor, CLOCK_ONLY, coachStops, pauseRecords, deathSource, defaultCamera, distanceReadback, fmt, limit, pinnedAction, replayRange, selectedEvent, evidenceTime, exactEventRef, proseTarget, sequenceOf, shareReplay, type Playback, type Lang } from './playback';
import { eventText, intentChoices, label, mapName } from './replayCopy';
import { useReplay, type ReplayBookmark } from './useReplay';
import { useGuidedReel } from './useGuidedReel';
import { useFigures } from './useFigures';
import { MatchNotes, MatchReading, matchExamples, matchLead, openingPause, actionLine, moveAt } from './MatchReading';
import { CastOrder, questionPointer, QuestionReplay, ReplayMoments } from './ReplayMoments';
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

const BattleView = lazy(()=>import('./BattleView'));
type Props = {
  bookmark: ReplayBookmark; evidenceContext?: EvidenceQueryContext;
  report?: (time:number)=>void;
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

export const ReplayDesk=forwardRef<DeskHandle,Props>(function ReplayDesk({
  board,steam,lang,review:result,bookmark,evidenceContext,chatting,chat,question,initialTime,initialEvent,won,onPlayer,working,
  disabled,start,startLabel,team,report,status,problem,onQuestionSent,selfReplay,questionChoice,questionTime,questionEvent,spectator,initialCamera,initialRole,
},ref){
  const theme=useTheme();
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
  // A late or unreadable recording may change the picture, never the
  // programme. Keep the same stops during a video-to-map handoff.
  const stops=useMemo(()=>coachStops(review,board),[board,review]);
  const startAt = initialTime != null && initialTime >= b.from && initialTime <= b.to ? initialTime : null;
  const picks=useMemo(()=>programme(board,review,stops,openingPause(review,stops)),[board,review,stops]);
  const first=picks[0]?.index ?? 0;
  const player=useReplay(b,stops,startAt,question,bookmark,first,initialEvent,picks,initialCamera,
    {offerLesson:!review && !base && !working && selfReplay==='limit',initialRole});
  const figures=useFigures(b);
  const {shot,choose,seek,patch,inspect,toggle}=player;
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
  const [noDepth,setNoDepth]=useState(false);
  const [lineup,setLineup]=useState(false);
  const [facts,setFacts]=useState(false);
  const [record,setRecord]=useState<EvidenceItem | null>(null);
  const initial=useRef(false);
  const sendingInitial=useRef(false);
  const current=shot.stop!=null?stops[shot.stop]:null;
  const measurements=useMemo(()=>stops.map(stop=>distanceReadback(b,stop)),[b,stops]);
  const distances=shot.stop==null ? null : measurements[shot.stop];
  const guided=Boolean(current);
  const overview=Boolean(review && shot.overview && !shot.inspect && !player.chatting);
  const examples=useMemo(()=>review ? matchExamples(review,stops) : null,[review,stops]);
  const selectedNote=overview && shot.example && examples?.[shot.example.part][shot.example.n];
  const example=selectedNote && selectedNote.index===(shot.stop ?? -1) ? selectedNote : undefined;
  const openingRecord=example ? example.anchor : current?.anchors?.[0] ?? current?.evidence[0];
  const activeEvent=selectedEvent(b,shot);
  const selected=pinnedAction(b,shot,guided);
  const action=guided ? null : selected;
  const headingEvent=current?.pair?.cue.kind==='cast' ? selected : action;
  const deathRef=deathSource(selected,shot.eventRef,current);
  const excerpt=action && replayRange(b,action.t);
  const inExcerpt=!!excerpt && (shot.range?.exchangeRef===action?.ref ||
    (shot.range?.from===excerpt.from && shot.range.to===excerpt.to));
  const sequence = useMemo(()=>current ? sequenceOf(current.evidence,b,current.t) : [],[current,b]);
  const index=picks.findIndex(p=>p.index===shot.stop);
  const ownsMarker=!example || example.anchor===current?.anchors?.[0];
  const compare=ownsMarker ? picks[index]?.compare : undefined;
  // Only an explicit jump between linked observations opens a comparison.
  const from=shot.comparing && !overview && current ? player.stack.at(-1) : undefined;
  const source=from?.stop!=null && picks.some(p=>p.index===from.stop && p.compare===shot.stop)
    ? stops[from.stop] : undefined;
  const original=from?.overview && from.example && examples?.[from.example.part][from.example.n];
  const counterpart=original && original.index===from?.stop ? original : source;
  const setup=picks[index]?.setup;
  const move=current && review ? moveAt(review,current) : undefined;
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
  const direction=overview && review && current ? <div className="rd-leadin">
    <button type="button" className="rd-entry" onClick={()=>visit(shot.stop!)}>
      <span>{t('lookHere')} <time>{fmt(current.t,current.t%1!==0)}</time></span>
      {current.title!==matchLead(review).sentence && <strong>{current.title}</strong>}
      <ArrowUpRight size={16}/>
    </button>
    {pairedActions}
  </div> : undefined;
  const pauseHere=()=>patch({ playing:false });
  const intoView=()=>root.current?.scrollIntoView({block:'start',behavior:'instant'});
  const goTo=(time:number)=>{
    if (time<b.from || time>b.to) return;
    seek(time,true);
    intoView();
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
  const shareMatch=overview && !example?.anchor;
  const shareTitle=t(copied?'copied':shareMatch?'shareMatch':'share');
  const share=async()=>{
    const ref=shot.frameAt===shot.time ? shot.eventRef : activeEvent?.ref;
    const link=new URL(shareReplay(base || window.location.origin,b,lang,shareMatch ? null : shot.time,ref));
    if (movie && !shareMatch && film && shot.time<film.to) link.searchParams.set('film',movie.hero);
    if (edited && edited.at===shot.time && link.searchParams.get('event')===edited.ref) {
      link.searchParams.set('read_as',focused.hero);
    }
    const url=link.toString();
    try { await navigator.clipboard.writeText(url); setCopied(true); setPlainLink(''); }
    catch {setPlainLink(url);}
  };
  const jumpMarker=(i:number)=>{choose(i); setFacts(false);};
  const previous=player.stack.length>0;
  const nextIndex=shot.stop==null ? -1 : index>=0 ? picks[index+1]?.index ?? -1 : shot.stop+1;
  const next=stops[nextIndex];
  const canStart=!review&&!working;
  const reset=()=>{ seek(b.from,true); player.setChatting(false); patch({focus:player.me,inspect:false,range:null,stop:null,clip:null,mode:shot.mode==='video'?'map':shot.mode}); };
  const title=edited?.title ?? lesson?.title ?? (action ? eventText(b,action,lang) : selfReplay ? t('watchInstead') :
    current?.title ?? (review && !stops.length ? review.verdict : working ? t('drag') : t('manual')));
  const explanation=edited?.text ?? lesson?.byHero[focused.hero] ?? current?.detail ?? (!action && review && !stops.length ? review.game_plan?.why : '');
  const chatVisible=player.chatting && Boolean(chatting) && !shot.inspect;
  // On a phone the input starts below the map. Keep the reply and the
  // submitted question in view even if the previous chapter was much taller.
  function showOnPhone(selector:string, block:ScrollLogicalPosition) {
    const desk=root.current;
    if(!desk || desk.clientWidth>715) return;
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
  const offerReel=overview && !example && index===0 && picks.length>1 && !!steam && shot.mode!=='depth';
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
      onStart:()=>{player.onStart(sendingInitial.current); showOnPhone('.rd-dismiss','start');}, onAnswer:player.onAnswer,
      onDismiss:()=>{
        player.dismiss();
        requestAnimationFrame(()=>root.current?.querySelector<HTMLElement>('.rd-reading')?.focus({preventScroll:true}));
        showOnPhone('.rd-chapter','start');
      },
      onResume:()=>{
        player.setChatting(true);
        patch({playing:false,inspect:false});
        requestAnimationFrame(()=>root.current?.querySelector<HTMLElement>('.rd-dismiss')?.focus({preventScroll:true}));
        showOnPhone('.rd-dismiss','start');
      },
      describe:(at,q)=>(q && questionPointer(at,q)!==at ? t('atSend')+' ' : '')+
        fmt(at.time,at.time%1!==0)+' · '+mapName(b,at.focus,lang),
      onPrepare:()=>{pauseHere();showOnPhone('.ag-chat-form','nearest');},
      prompts:previous=>{
        const intent=(point?:ReturnType<typeof player.cursor>)=>({
          label:t('tellIntent'),text:'',point,choices:intentChoices(b,lang,point?.focus),
        });
        if (previous) {
          const point=previous.playhead ?? (previous.time!=null && previous.time>=b.from && previous.time<=b.to
            ? {time:previous.time,focus:b.me,eventRef:CLOCK_ONLY} : undefined);
          return [
            intent(point),
            {label:t('askAlternative'),text:t('askAlternativeDraft'),point},
          ];
        }
        // Scrubbing between chapters is still a valid question. It has a
        // clock and a hero, without the nearest chapter's event or intent.
        if ((!review && !current && !narrated && !shot.inspect) || selfReplay || askNow || working) return [];
        const point=player.cursor();
        return [
          {label:t('readCounter'),text:t('readCounterDraft'),point},
          {label:t('readMap'),text:t('readMapDraft'),point},
          intent(point),
        ];
      },
      answerLink:(time,at)=>{
        if (!Number.isFinite(time) || time<b.from || time>b.to || at.time===time) return null;
        return <button type="button" className="rd-answer-jump" onClick={()=>{
          seek(time,true,CLOCK_ONLY);
          const focus=b.heroes.findIndex(u=>u.hero===at.focus);
          if (focus>=0) patch({focus,inspect:false});
          intoView();
          showOnPhone('.rd-transport','end');
        }}>
          {t(time<at.time?'rewindTo':'alsoLook')} <time>{fmt(time,time%1!==0)}</time><ArrowUpRight size={14}/>
        </button>;
      },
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
      cue={(time,ref)=>readAt(time,undefined,record,ref)}/>}
    <header className="rd-head">
      <div className="rd-id">
        <div className="rd-perspective">
          <img src={base + heroRenderPath(b.me)} alt=""/>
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
    {lineup && <Lineup b={b} spectator={spectator} shot={shot} lang={lang} review={review} base={base}
      inspect={i=>{
        inspect(i); setLineup(false); intoView();
        requestAnimationFrame(()=>root.current?.querySelector<HTMLElement>('.rd-unit-view')?.focus({preventScroll:true}));
      }}
      close={()=>{setLineup(false);root.current?.querySelector<HTMLElement>('.rd-tools button')?.focus();}}
      jump={at=>{setLineup(false); goTo(at);}}/>}
    <div className="rd-stage" data-overview={overview || undefined}>
      <div className="rd-reading" tabIndex={-1}>
        {chatVisible && <h1 className="rd-heading-hidden">{b.names[b.me]} · {t('ask')}</h1>}
        {shot.inspect && <>
          <h1 className="rd-heading-hidden">{b.names[focused.hero]} · {fmt(shot.time,true)}</h1>
          <UnitPanel key={focused.hero} b={b} lang={lang} shot={shot} close={closeUnit} portrait={base + heroRenderPath(focused.hero)}>
            {focused.side!=='me' && <button type="button" className="rd-me" onClick={()=>inspect(player.me)}>
              <ChevronLeft size={15}/>{t('returnMe').replace('{hero}',mapName(b,b.me,lang))}
            </button>}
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
          {overview && review ? <MatchReading review={review} lang={lang} pause={current ?? undefined}
            jump={readAt} measurements={measurements} direction={direction}
            guide={examples ? {stops,examples,selected:example ? shot.example : undefined,inspect:proof,open:choice=>{
              setFacts(false);
              if (!choice) player.overview();
              else player.example(choice,examples[choice.part][choice.n].index);
            }} : undefined}/> : <>
          <div className="rd-kicker">
            {previous&&<button type="button" className="rd-back" onClick={back}><ChevronLeft size={14}/>{t('back')}</button>}
            <time>{fmt(lesson && film ? film.at : edited?.at ?? headingEvent?.t ?? current?.t ?? shot.time, narrated || !!headingEvent || !!current && current.t%1!==0)}</time>
            {lesson && <span>{t('lesson')}</span>}
            {review && <button type="button" className="rd-back" onClick={player.overview}>{t('overview')}</button>}
            {reel.phase==='hold' && <span className="rd-decision">{t('reelMoment')}</span>}
            {shot.stop==null && !lesson && <span>{b.names[focused.hero]}{edited && ' · '+t('editor')}</span>}
          </div>
          <h1>{title}</h1>
          {selfReplay && !narrated && <>
            {status}
            <ReplayMoments board={b} lang={lang} shot={shot} play={(e,group)=>{
              player.watchEvent(e,group);
              showOnPhone('.rd-transport','end');
            }}/>
          </>}
          {explanation && explanation!==title && <CoachProse text={explanation} onJumpTime={at=>readAt(at,shot.stop ?? undefined)} lang={lang}/>}
          {move && current && <div className="rd-task">
            <p className="rd-alternative"><strong>{actionLine(move,lang)}</strong> {move.why}</p>
          </div>}
          {source && counterpart && from && <aside className="rd-contrast">
            <button type="button" data-local-play="" onClick={back}>
              <ChevronLeft size={14}/>{t('otherMoment')} <time>{fmt(source.t)}</time>
            </button>
            <CoachProse text={counterpart.detail || counterpart.title} lang={lang}
              onJumpTime={at=>readAt(at,from.stop ?? undefined)}/>
          </aside>}
          {pairedActions}
          {distances && <aside className="rd-distances" aria-label={t('basis')}>
            <strong>{t('measured')}</strong>
            <span>{t('measuredDistance').replace('{hero}',distances.hero)
              .replace('{cast}',fmt(distances.at)).replace('{actual}',distances.actual.toLocaleString(lang))
              .replace('{start}',fmt(distances.from)).replace('{field}',distances.field.toLocaleString(lang))}</span>
          </aside>}
          {current && <button type="button" className="rd-source" aria-expanded={facts} onClick={()=>setFacts(!facts)}>
            {t('basis')} <ChevronDown size={13}/>
          </button>}
          {facts&&current && <ul className="rd-facts">{pauseRecords(current).map((ev,i)=>{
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
          </>}
          {setup!=null && <button type="button" className="rd-setup" onClick={()=>visit(setup)}>
            <ChevronLeft size={14}/>{t('setup')} <time>{fmt(stops[setup].t)}</time></button>}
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
            {guided && <>
              <button type="button" className="rd-primary" data-local-play="" data-coach-reel={!!offerReel || !!reel.phase || undefined} onClick={()=>{
                if (reel.phase) {reel.stop();return;}
                if (offerReel) reel.start();
                player.watch((!noClip || !!current && !!sceneFor(b,current)) && shot.mode!=='depth');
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
            {compare!=null && compare!==from?.stop && !reel.phase && <button type="button" className="rd-compare" data-local-play=""
              onClick={()=>{visit(compare);patch({comparing:true});}}>{t('compare')} <time>{fmt(stops[compare].t)}</time></button>}
            {overview && openingRecord && <button type="button" className="rd-inline-log" aria-haspopup="dialog"
              onClick={()=>proof(openingRecord)}>{t('replayLog')}<ArrowUpRight size={14}/></button>}
            {!narrated && !overview && (!next || !guided) && shot.time!==b.from && <button type="button" onClick={reset}>{t('start')}</button>}
          </div>
          {(!selfReplay || narrated) && status}
          {!lesson && selected && <CastOrder board={b} lang={lang} action={selected} select={e=>player.cue(e.t,e.ref)}/>}
          {!lesson && selected && deathRef && <PinnedDeath key={[b.match_id,b.me,lang,selected.ref,selected.t,deathRef].join('/')}
            board={b} lang={lang} event={selected} cite={deathRef} desk={root}/>}
        </div>}
        {active}
      </div>
      <div className="rd-scene" data-mode={shot.mode} data-recording={shot.clip?.local?.kind} tabIndex={0} role="group" aria-label={t('field')}>
        <div className="rd-perspectives">
          <button type="button" aria-pressed={shot.mode==='map'} onClick={()=>patch({mode:'map',clip:null,film:null,lesson:false})}>{t('field')}</button>
          <button type="button" aria-pressed={shot.mode==='depth'} disabled={noDepth} onClick={()=>patch({mode:'depth',clip:null,film:null,lesson:false})}>{t('depth')}</button>
          {showClip && <button type="button" aria-pressed={shot.mode==='video'} onClick={player.video}>{t('video')}</button>}
        </div>
        <div className="rd-art" style={{backgroundImage:'url('+base+'/brand/rift'+(theme==='dark'?'-night':'')+'.webp)'}}/>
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
            onMove={camera=>patch({camera,playing:false})} onLost={()=>{setNoDepth(true);patch({mode:'map'});}}/>
          <div className="rd-orbit">
            <button aria-label={t('in')} type="button" onClick={()=>patch({camera:{...shot.camera,zoom:limit(shot.camera.zoom*1.3,.45,3.4)}})}>+</button>
            <button aria-label={t('out')} type="button" onClick={()=>patch({camera:{...shot.camera,zoom:limit(shot.camera.zoom/1.3,.45,3.4)}})}>−</button>
            <button aria-label={t('reset')} type="button" onClick={()=>patch({camera:defaultCamera})}>↺</button>
          </div>
        </Suspense>:<InkMap board={b} shot={shot} lang={lang} onSelect={inspect}/>}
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
          : <p className="rd-note">{shot.mode==='video'?t('footage'):shot.mode==='depth'?t('tilt')+' · '+t('diagram'):noClip||missingHere?t('noClip'):noDepth?t('unavailable'):t('note')}</p>}
      </div>
      <EventLine b={b} shot={shot} lang={lang} pause={pauseHere} jump={(v,ref)=>seek(v,true,ref)}/>
      <ReplayTimeline b={b} shot={shot} lang={lang} stops={stops} jump={v=>seek(v)}
        choose={jumpMarker} whole={player.whole} toggle={toggle} pause={pauseHere} rate={rate=>patch({rate})}/>
    </div>
    <DirectorRail board={b} lang={lang} shot={shot} picks={picks} stops={stops} choose={watchPick} play={runScene}/>
    {review && <MatchNotes review={review} lang={lang} jump={readAt} stops={stops} selected={shot.stop} choose={visit} inspect={proof}/>}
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
    {report && <div className="rd-details">
      <button type="button" onClick={()=>report(shot.time)}>{t(review?'review':'record')}<ArrowRight size={16}/></button>
    </div>}
  </section>;
});
