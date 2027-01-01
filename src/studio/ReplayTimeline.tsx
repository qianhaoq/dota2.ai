import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { activeControl, atTime, cooldownAt, distanceFromPlayer, sequenceOf, eventAt, eventIndex, fmt, parseClock, healthRatio, impactAt, reading, selectedEvent, recentDeath, sampleAt, type Lang, type Playback, type Shot, type Stop } from './playback';
import { label, eventText, type Label } from './replayCopy';
import { ChevronLeft, ChevronRight, X } from '../coach/Icons';
import { FrameComparison } from './FrameComparison';

export function TransportIcon({ kind }: { kind: 'play' | 'pause' | 'rewind' | 'forward' }) {
  return <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="currentColor">
    {kind==='play' ? <path d="M6 3v18l15-9z"/> : kind==='pause' ? <path d="M5 4h5v16H5zM14 4h5v16h-5z"/> :
      <g fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path transform={kind==='forward'?'translate(24) scale(-1 1)':''} d="M3 3v6h6 M3 9a9 9 0 1 1 1 8"/>
        <path d="M14.3 8.7h-4.2l-.3 3.3c6-1.3 5.6 6-.1 4"/>
      </g>}
  </svg>;
}

export function groupMarks(stops: Stop[], width: number, from: number, to: number) {
  const groups: { marks: number[]; at: number }[] = [];
  const order = stops.map((s,i) => ({ i, t:s.t })).sort((a,b)=>a.t-b.t);
  for (const { i,t } of order) {
    const last = groups.at(-1);
    if (last && (t-last.at) * width / (to-from) < 29) last.marks.push(i);
    else groups.push({ at:t, marks:[i] });
  }
  return groups;
}

function StopMarks({ stops, b, selected, lang, choose }: {
  stops:Stop[]; b:Playback; selected:number|null; lang:Lang; choose:(i:number)=>void;
}) {
  const layer=useRef<HTMLDivElement>(null);
  const [width,setWidth]=useState(320);
  const [open,pick]=useState<number|null>(null);
  useLayoutEffect(()=>{
    const node=layer.current;
    if(!node) return;
    const update=()=>setWidth(node.clientWidth || 320);
    update();
    if (typeof ResizeObserver==='undefined') return;
    const resize=new ResizeObserver(update);
    resize.observe(node);
    return ()=>resize.disconnect();
  },[]);
  useEffect(()=>{
    if (open==null) return;
    const clear=(e:PointerEvent)=>{
      if (!layer.current?.contains(e.target as Node)) pick(null);
    };
    document.addEventListener('pointerdown',clear);
    return ()=>document.removeEventListener('pointerdown',clear);
  },[open]);
  const marks=useMemo(()=>groupMarks(stops,width,b.from,b.to),[stops,width,b]);
  const describe=(i:number)=>fmt(stops[i].t)+' '+stops[i].title;
  const chooseAt=(i:number)=>{choose(i);pick(null);};
  return <div ref={layer} className="rd-marks" onKeyDown={e=>{
    if(e.key==='Escape' && open!==null) {
      e.stopPropagation();
      layer.current?.querySelector<HTMLButtonElement>('[aria-expanded=true]')?.focus();
      pick(null);
    }
  }} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node)) pick(null);}}>
    {marks.map(({at,marks:indices})=>{
      const i=indices[0], many=indices.length>1;
      const active=selected!=null && indices.includes(selected);
      const x=(at-b.from)/(b.to-b.from);
      const title=indices.map(describe).join(' · ');
      return <React.Fragment key={at}>
        <button type="button" className={'rd-marker'+(many?' group':'')} aria-pressed={active}
          aria-expanded={many ? open===i : undefined}
          style={{left:x*100+'%'}} aria-label={title} title={title}
          onClick={()=>many ? pick(open===i?null:i) : chooseAt(i)}>{many?indices.length:null}</button>
        {many && open===i && <div role="group" className="rd-mark-list" aria-label={label(lang)('guide')}
          style={{left:Math.max(0, Math.min(width-300,width*x-150))}}>
          {indices.map(k=><button key={k} type="button" onClick={()=>chooseAt(k)} aria-pressed={selected===k}>
            <time>{fmt(stops[k].t,true)}</time> {stops[k].title}
          </button>)}
        </div>}
      </React.Fragment>;
    })}
  </div>;
}

// On a phone, a pixel on the full slider can span an entire fight.
// Accept 2727 as well as 27:27.4 and Chinese IME punctuation.
export function readClock(text:string, from:number, to:number) {
  const s=text.trim().normalize('NFKC').replace(',', '.').replace(/^(\d{1,4})(\d\d)(\.\d+)?$/, '$1:$2$3');
  const t=parseClock(s);
  return t!=null && t>=from && t<=to ? t : null;
}

function ClockInput({b,shot,lang,jump,pause}:Pick<React.ComponentProps<typeof ReplayTimeline>,'b'|'shot'|'lang'|'jump'|'pause'>) {
  const [draft,setDraft]=useState<string|null>(null);
  const button=useRef<HTMLButtonElement>(null);
  const restore=useRef(false);
  const labelText=label(lang)('enterTime');
  const close=(focus:boolean)=>{restore.current=focus;setDraft(null);};
  useLayoutEffect(()=>{
    if(draft==null && restore.current){button.current?.focus({preventScroll:true});restore.current=false;}
  },[draft]);
  if(draft==null) return <button type="button" ref={button} className="rd-clock"
    title={labelText} aria-label={labelText+' · '+fmt(shot.time,true)}
    onClick={()=>{pause();setDraft(fmt(shot.time,true));}}>{fmt(shot.time,true)}</button>;
  const target=readClock(draft,b.from,b.to);
  return <form className="rd-clock-edit" onSubmit={e=>{
    e.preventDefault();
    if(target!=null){jump(target);close(true);}
  }}>
    <input type="text" autoFocus inputMode="decimal" maxLength={10} aria-label={labelText}
      aria-invalid={target==null} placeholder="00:00.0" value={draft} onChange={e=>setDraft(e.target.value)}
      onFocus={e=>e.currentTarget.select()} onBlur={()=>close(false)}
      onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close(true);}}}/>
    {target==null && <span role="status">{fmt(b.from)} – {fmt(b.to,true)}</span>}
  </form>;
}

export function ReplayTimeline({ b, shot, lang, stops, jump, choose, whole, toggle, pause, rate }: {
  b: Playback; shot: Shot; lang: Lang; stops: Stop[];
  jump: (t:number)=>void; choose: (i:number)=>void; whole: ()=>void; toggle: ()=>void; pause: ()=>void; rate: (value:number)=>void;
}) {
  const t=label(lang), mode=shot.playing?'pause':'play';
  const {from,to}=shot.range??b;
  const pct=(s:number)=>(s-from)/(to-from)*100+'%';
  const markers=useMemo(()=>b.events.filter(e=>e.t>=from&&e.t<=to&&
    (shot.range ? e.kind!=='effect' : ['death','roshan','building'].includes(e.kind))),[b,from,to,shot.range]);
  const beat=shot.stop==null?null:stops[shot.stop];
  const cues=useMemo(()=> {
    if (!shot.range || !beat) return [];
    const events=sequenceOf(beat.evidence,b,beat.t).map(e=>e.t);
    return [...new Set([beat.t,...events])].filter(v=>v>=from && v<=to);
  },[from,to,b,beat,shot.range]);
  return <div className="rd-transport" data-window={!!shot.range}>
    <div className="rd-controls">
      <button type="button" aria-label={t('rewind')} onClick={()=>jump(shot.time-5)}><TransportIcon kind="rewind"/></button>
      <button type="button" aria-label={t(mode)} className="rd-play" onClick={toggle}><TransportIcon kind={mode}/></button>
      <button type="button" aria-label={t('forward')} onClick={()=>jump(shot.time+5)}><TransportIcon kind="forward"/></button>
    </div>
    <ClockInput b={b} shot={shot} lang={lang} jump={jump} pause={pause}/>
    <div className="rd-scrub">
      <div className="rd-track" aria-hidden="true">
        {markers.map(e=><i key={e.ref} className={e.kind} style={{left:pct(e.t)}}/>)}
        <span style={{width:pct(shot.time)}}/>
      </div>
      <input type="range" aria-label={t('seek')} aria-valuetext={fmt(shot.time,true)}
        min={from} max={to} step=".1" value={shot.time}
        onPointerDown={()=>jump(shot.time)}
        onChange={e=>jump(e.currentTarget.valueAsNumber)}
        onKeyDown={e=>{
          if (e.key==='ArrowRight'||e.key==='ArrowLeft') {
            e.preventDefault();
            jump(shot.time+(e.key==='ArrowRight'?1:-1)*(e.shiftKey?5:.1));
          }
        }}/>
      {shot.range?<div className="rd-cues" aria-hidden="true">
        {cues.map(v=><i key={v} style={{left:pct(v)}} data-passed={shot.time>=v}/>)}
      </div>:<StopMarks stops={stops} b={b} selected={shot.stop} lang={lang} choose={choose}/>}
    </div>
    {shot.range?<button className="rd-whole" type="button" onClick={whole}>{t('whole')}</button>
      :<time className="rd-total">{fmt(b.to)}</time>}
    <select aria-label={t('speed')} value={shot.rate} onChange={e=>rate(Number(e.target.value))}>
      {[.25,.5,1,2,4,8,16].map(v=><option value={v} key={v}>{v}×</option>)}
    </select>
  </div>;
}

export function EventLine({ b, shot, lang, jump, pause, step=jump }: {
  pause:()=>void; b: Playback; shot: Shot; lang: Lang; jump:(time:number, ref?:string)=>void; step?:(time:number)=>void;
}) {
  const events=b.events, t=label(lang);
  let i=eventIndex(events,shot.time);
  const at=events[i]?.t;
  while(i>0 && events[i-1].t===at) i--;
  const current=eventAt(b,shot.time,shot.eventRef);
  const caption=selectedEvent(b,shot);
  let k=i;
  while (k<events.length-1 && events[k+1].t===at) k++;
  const prev=at<shot.time-.001?current:events[i-1], next=events[k+1];
  const compare = shot.mode !== 'video' && b.heroes?.length > 1 && b.heroes.some(u => u.singleBody);
  if (!events.length && !compare) return null;
  return <div className="rd-frame-line">
    {compare && <FrameComparison key={[b.match_id,b.me,shot.focus].join('/')}
      b={b} shot={shot} lang={lang} step={step} pause={pause}/>}
    {events.length > 0 && <div className="rd-events">
      <button type="button" aria-label={t('before')} disabled={!prev} onClick={()=>prev && jump(prev.t,prev.ref)}><ChevronLeft size={16}/></button>
      <details className="rd-event-details" onToggle={e=>{if(e.currentTarget.open && shot.playing) pause();}}
        onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();e.currentTarget.open=false;}}}>
        <summary aria-label={t('fight')}>
          {caption && shot.time-caption.t<8 ? <><time>{fmt(caption.t,true)}</time>
            <span>{eventText(b,caption,lang)}{k>i ? '  +'+(k-i):''}</span></> : reading(shot) ? t('fight') : t('all')}
        </summary>
        <div className="rd-event-list">
          {events.slice(Math.max(0,i-5),Math.max(i+8,k+1)).map(e=>
            <button type="button" key={e.ref} className={e.ref===caption?.ref?'is-on':''} onClick={ev=>{ev.currentTarget.closest('details')!.open=false;jump(e.t,e.ref);}}>
              <time>{fmt(e.t,true)}</time>{eventText(b,e,lang)}
            </button>)}
        </div>
      </details>
      <button type="button" aria-label={t('after')} disabled={!next} onClick={()=>next && jump(next.t,next.ref)}><ChevronRight size={16}/></button>
    </div>}
  </div>;
}

export function UnitPanel({ b, shot, lang, close, portrait, children }: { b: Playback; shot: Shot; lang: Lang; close:()=>void; portrait?:string; children?:React.ReactNode }) {
  const t=label(lang), u=b.heroes[shot.focus], p=sampleAt(b,shot.focus,shot.time);
  const impact=impactAt(b,shot.focus,shot.time);
  const status=activeControl(u,shot.time);
  const transition=recentDeath(b,shot.focus,shot.time);
  const distance=distanceFromPlayer(b,shot.focus,shot.time);
  const health=healthRatio(b,shot.focus,shot.time);
  const timer = (cd: ReturnType<typeof cooldownAt>) => cd == null ? t('cd') + ' ?' :
    cd.cooling ? [t('cd'), cd.seconds && cd.seconds + 's'].filter(Boolean).join(' ') : '';
  const gear=u.items?.filter(x=>atTime(x.held,shot.time));
  const spells=u.abilities?.filter(x=>(x.levels.filter(([a])=>a<=shot.time).at(-1)?.[1] ?? 0)>0);
  return <section className="rd-unit-view" data-side={u.side} aria-label={b.names[u.hero]} tabIndex={0}>
    <header>
      {portrait&&<img key={u.hero} src={portrait} alt="" width={38} height={38} onError={e=>{e.currentTarget.hidden=true;}}/>}
      <b>{b.names[u.hero]}</b>
      {!transition && p?.[6]!=null && <small>{t('level').replace('{n}',String(p[6]))}</small>}
      <time>{fmt(shot.time,true)}</time>
      <button aria-label={t('close')} type="button" onClick={close}><X size={15}/></button>
    </header>
    {p && !transition && <small>{t('sample')} · {fmt(Math.floor(shot.time))}
      {distance!=null && <strong>{t('distance').replace('{hero}',b.names[b.me] ?? b.me)} {distance}</strong>}
    </small>}
    <p>{transition ? t(transition.kind === 'revive' ? 'revive' : 'fallen') : !p || p[2]==null ? t('unknown') : p[2]===0 ? t('fallen') : <>
      {health!=null && <span>{p[3]} / {p[4]} HP · {Math.round(health*100)}%</span>}
      {p[5]!=null && <span>{p[5]} MP</span>}</>}
    </p>
    {!transition && (impact ? <strong>{fmt(impact.t,true)} · {t(impact.kind)}</strong> :
      status?.map(k=><strong key={k}>{t(k as Label)} </strong>))}
    {spells?.map(a=>{
      const cd=timer(cooldownAt(a.cd,shot.time));
      const level=a.levels.filter(([s])=>s<=shot.time).at(-1)?.[1];
      return <div key={a.key} className="rd-spell">
        <span>{b.names[a.key]} · {level}</span>
        {cd ? <strong>{cd}</strong> : a.ultimate && a.cd?.length ? <span className="rd-off-cd">{t('offCd')}</span> : null}
      </div>;
    })}
    <div className="rd-gear" aria-label={t('equipment')}>
      {gear?.map(a=>{
        const cd=timer(cooldownAt(a.cd,shot.time));
        return <span key={a.key}>{b.names[a.key]}{cd && ' · ' + cd}</span>;
      })}
      {gear==null && t('unknown')}
    </div>
    {children}
  </section>;
}
