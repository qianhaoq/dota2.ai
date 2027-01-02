import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DeepReview } from '../agent/api';
import type { CoachReport } from '../coach/types';
import { ArrowRight, ChevronLeft, ChevronRight, CirclePlay, X } from '../coach/Icons';
import { renderInlineProse } from '../coach/CoachProse';
import { InkPortrait } from './InkPortrait';
import { LessonCompare } from './LessonCompare';
import { CasePanel } from './CasePanel';
import { LessonScene, type Cursor } from './LessonScene';
import { chapterKeyPlays, chapterLog, controlWindows, linkedMoments, type Chapter, type LessonNote } from './lessonChapters';
import { lessonTrends, awaitingRevival } from './lessonFrame';
import { lessonCopy } from './lessonCopy';
import { CLOCK_ONLY, fmt, type Lang, type Playback } from './playback';
import { eventText, label, mapName, type Label } from './replayCopy';
import './inkLesson.css';

type Props = {
  b:Playback; review:DeepReview|null; lang:Lang; chapters:Chapter[]; initial:number;
  report?:CoachReport|null; close:()=>void; open:(time:number,ref:string)=>void;
};

export function LessonEntry({lang,chapters,start,launch}:{
  lang:Lang; chapters:Chapter[]; start:number; launch:(i:number)=>void;
}) {
  const w=lessonCopy(lang);
  if (!chapters.length) return null;
  const record=!chapters.some(c=>c.notes.length);
  return <div className="il-invite">
    <button className="il-entry" type="button" aria-haspopup="dialog" onClick={()=>launch(start)}>
      <span><CirclePlay size={22}/>{w(record?'record':'enter')}</span> <small>{w(record?'only':'intro')}</small> <ArrowRight size={20}/>
    </button>
    <div>{chapters.map((c,i)=><button key={i} type="button" aria-haspopup="dialog" title={c.notes[0]?.title}
      onClick={()=>launch(i)}><time>{fmt(c.at)}</time></button>)}</div>
  </div>;
}

const signed=(n:number,lang:Lang)=>n.toLocaleString(lang,{signDisplay:'exceptZero'});
function Swing({b,c,lang,report}:Pick<Props,'b'|'lang'|'report'> & {c:Chapter}) {
  const w=lessonCopy(lang);
  const rows=useMemo(()=>{
    const end=Math.min(b.to, Math.ceil(c.after/60)*60);
    const combat=(row:{key:string})=>row.key==='deaths'||row.key==='kills';
    return [...lessonTrends(b,c.before,end,report).filter(row=>!combat(row)),
      ...lessonTrends(b,c.before,c.after,report).filter(combat)];
  },[b,c,report]);
  if (!rows.length) return null;
  return <div className="il-swing"><small>{w('lead')}</small>
    {rows.map(r=><div key={r.key}><span>{w(r.key)}</span><time>{fmt(r.from)}–{fmt(r.to)}</time>
      <b>{signed(r.before,lang)} → {signed(r.after,lang)}</b></div>)}
  </div>;
}

// One coaching choice per frame. The full prose lives in the report.
// A condition can refer to an earlier decision (e.g. picking up Aegis).
// Keep its original clock and do not offer it as a mid-disable action.
function Coach({b,lang,c,open,read}:Pick<Props,'b'|'lang'|'open'> & {c:Chapter; read:(t:number,ref:string)=>void}) {
  const t=label(lang),w=lessonCopy(lang);
  const prose=(s:string)=>renderInlineProse(s,{lang,onJumpTime:at=>open(at,CLOCK_ONLY)});
  const kind=(n:LessonNote)=>n.kind==='story'||n.kind==='tempo'?w(n.kind):t(n.kind);
  const [first]=c.notes;
  const action=first?.actions?.[0];
  const cc=controlWindows(b,c);
  const overlap=controlWindows(b,c,true);
  const me=b.heroes.findIndex(h=>h.side==='me');
  const rewind=cc.length>0 && cc[0][0]-1>=b.from && !awaitingRevival(b,me,cc[0][0]-1);
  const inspect=(at:number)=>at<c.before ? open(at,CLOCK_ONLY) : read(at,CLOCK_ONLY);
  const cue=b.events.find(e=>e.ref===c.ref && e.t===c.at);
  return <div className="il-coach">
    <small>{first?kind(first):t('replayLog')} · {fmt(c.at,true)}</small>
    <h3>{first && first.kind==='keep' ? prose(first.title) : cue ? eventText(b,cue,lang) : first ? prose(first.title) : w('linked')}</h3>
    {!!cc.length && <div className="il-control">
      <b>{w('disabled')}</b>
      {cc.map(([from,to,key],i)=><button key={i} type="button" onClick={()=>inspect(from)}>
        <time>{fmt(from,true)}–{fmt(to,true)}</time> {t(key as Label)}
      </button>)}
      {rewind && <small>{w('timing')}</small>}
      {rewind && <button type="button" onClick={()=>inspect(cc[0][0]-1)}>
        {w('beforeCC')} · {fmt(cc[0][0]-1,true)} ↗
      </button>}
    </div>}
    {!!overlap.length && <details><summary>{t('replayLog')} · {t('stunned')}</summary>
      {overlap.map(([a,z])=><time key={a}>{fmt(a,true)}–{fmt(z,true)} </time>)}<p>{w('overlap')}</p>
    </details>}
    {action ? <div className="il-option">
      <span>{w('use')}</span> {action.when && <b>{prose(action.when)}</b>}
      <strong>{prose(action.do)}</strong>
    </div> : null}
  </div>;
}

function Page({b,c:original,lang,review,open,report}:Props & {c:Chapter}) {
  const w=lessonCopy(lang), t=label(lang);
  const linked=useMemo(()=>linkedMoments(b,original),[b,original]);
  const [alt,setAlt]=useState<Chapter|null>(null);
  const c=alt ?? original;
  const objectives=useMemo(()=>b.events.filter(e=>e.t>c.at && e.t<=c.at+120 && e.t<=b.to &&
    (e.kind==='building'||e.kind==='roshan')),[b,c]);
  const [position,update]=useState<Cursor>({time:c.before,ref:CLOCK_ONLY});
  const [revealed,reveal]=useState(false);
  const [all,setAll]=useState(false);
  const log=useMemo(()=>chapterLog(b,c),[b,c]);
  const keyPlays=useMemo(()=>chapterKeyPlays(b,c,log),[b,c,log]);
  const list=all || !keyPlays.length ? log : keyPlays;
  const scene=useRef<HTMLDivElement>(null);
  const read=(time:number,ref:string)=>{
    update({time,ref});
    scene.current?.scrollIntoView({block:'nearest'});
  };
  const go=()=>{
    reveal(true);
    update({time:c.at,ref:c.ref});
    if (window.matchMedia?.('(max-width:760px)').matches) requestAnimationFrame(()=>
      scene.current?.parentElement?.querySelector('.il-coach')?.scrollIntoView({block:'start'}));
  };
  const choose=(target:Chapter)=>{
    setAlt(target===original ? null : target);
    setAll(false);
    read(target.at,target.ref);
  };
  return <div className="il-page" data-shown={revealed}>
    {!revealed && <div className="il-question">
      <h3>{w('pause')}</h3><p>{w('hint')}</p>
      <button type="button" className="il-reveal" onClick={go}>{w(c.event?'look':'reveal')} <ArrowRight size={18}/></button>
    </div>}
    <div className="il-left" ref={scene}>
      {revealed && <div className="il-stages">{(['before','moment','after'] as const).map((k,i)=>{
        const at=[c.before,c.at,c.after][i];
        return <button type="button" key={k} aria-pressed={position.time===at} onClick={()=>read(at,i===1?c.ref:CLOCK_ONLY)}>
          {w(k)} <time>{fmt(at,at%1!==0)}</time>
        </button>;
      })}</div>}
      <LessonScene {...{b,lang,review,c,log,position,update,revealed,open}}/>
    </div>
    {revealed && <div className="il-right">
      <Coach {...{b,lang,c,open,read}}/>
      <CasePanel board={b} at={c.at} lang={lang} review={review} refs={c.notes.flatMap(n=>n.evidence.flatMap(e=>e.refs))}
        pause={()=>update(s=>({...s,playing:false}))}/>
      {linked.length>0 && <div className="il-linked">
        <b>{w('linked')}</b>
        {[original,...linked].map((ch,i)=>{
          const cc=controlWindows(b,ch);
          return <button key={i} type="button" aria-pressed={ch===c} onClick={()=>choose(ch)}>
            <time>{fmt(ch.at,ch.at%1!==0)}</time> {i===0 ? w('see') : ch.event ? eventText(b,ch.event,lang) : t('replayLog')}
            {i>0 && cc.length>0 && <small>{cc.map(([a,z,k])=>
              t(k as Label)+' '+fmt(a,true)+'–'+fmt(z,true)).join(' · ')}</small>}
          </button>;
        })}
      </div>}
      <Swing {...{b,c,lang,report}}/>
      {!!objectives.length && <div className="il-follow"><small>{w('mapNext')}</small>
        {objectives.map(e=><button type="button" key={e.ref} onClick={()=>open(e.t,e.ref)}>
          <time>{fmt(e.t,true)}</time> {eventText(b,e,lang)} ↗</button>)}
      </div>}
      <LessonCompare key={c.ref+'-'+c.at} {...{b,c,lang,log,open}}/>
      {log.length>0 && <div className="il-events">
        <div><b>{w('sent')}</b>
          {!!keyPlays.length && keyPlays.length<log.length && <button type="button" onClick={()=>setAll(!all)}>
            {all?w('follow'):t('all')} · {all?keyPlays.length:log.length}</button>}</div>
        <div className="il-list">{list.map(row=>{
          const hero=b.heroes[row.actor ?? row.target ?? -1]?.hero;
          return <button type="button" key={row.ref} aria-pressed={position.ref===row.ref} onClick={()=>read(row.t,row.ref)}>
            <time>{fmt(row.t,true)}</time>{hero?<InkPortrait hero={hero}/>:<i/>}
            <span>{eventText(b,row,lang)}</span>
          </button>;
        })}</div>
      </div>}
      {!!b.gaps?.length && <small>{w('gap')}</small>}
    </div>}
  </div>;
}

export function InkLesson(props:Props) {
  const {b,lang,chapters,initial,close}=props;
  const [page,pick]=useState(initial);
  const dialog=useRef<HTMLDialogElement>(null);
  const t=label(lang),w=lessonCopy(lang);
  const c=chapters[page];
  useLayoutEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  useLayoutEffect(()=>{
    if (dialog.current) {
      dialog.current.scrollTop=0;
      dialog.current.querySelector('.il-pick [aria-pressed=true]')?.scrollIntoView({inline:'nearest',block:'nearest'});
    }
  },[page]);
  const heading=w(props.review?'enter':'record');
  return <dialog ref={dialog} className="il-book" aria-label={heading} onCancel={e=>{e.preventDefault();close();}}
    onKeyDown={e=>e.stopPropagation()}>
    <header>
      <div><InkPortrait hero={b.me}/><b>{mapName(b,b.me,lang)} · {heading}</b><span>{page+1} / {chapters.length}</span>
        <button type="button" aria-label={w('previous')} disabled={!page} onClick={()=>pick(page-1)}><ChevronLeft size={18}/></button>
        <button type="button" aria-label={w('next')} disabled={page===chapters.length-1} onClick={()=>pick(page+1)}><ChevronRight size={18}/></button>
        <button type="button" aria-label={t('close')} onClick={close}><X size={20}/></button>
      </div>
      <nav className="il-pick">{chapters.map((ch,i)=><button key={i} type="button" aria-pressed={i===page}
        onClick={()=>pick(i)}><time>{fmt(ch.at,ch.at%1!==0)}</time></button>)}</nav>
    </header>
    {c && <Page key={page} {...props} c={c}/>}
  </dialog>;
}
