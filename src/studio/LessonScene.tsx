import React, { useEffect, useMemo, useState } from 'react';
import type { DeepReview } from '../agent/api';
import { CirclePlay } from '../coach/Icons';
import { InkMap } from './InkMap';
import { InkPortrait } from './InkPortrait';
import { CLOCK_ONLY, defaultCamera, fmt, type Lang, type Playback, type ReplayEvent } from './playback';
import { eventText, label, mapName, type Label } from './replayCopy';
import { roleJob } from './director';
import { lessonCopy } from './lessonCopy';
import { lessonFrame, type LessonSeat } from './lessonFrame';
import type { Chapter } from './lessonChapters';

type Scene = { b:Playback; lang:Lang; review:DeepReview|null; c:Chapter; log:ReplayEvent[] };
export type Cursor = { time:number; ref:string; playing?:boolean };

function Readout({b,lang,seat:s}:Pick<Scene,'b'|'lang'> & {seat:LessonSeat}) {
  const t=label(lang), w=lessonCopy(lang);
  const gear=[...(s.ultimates ?? []), ...(s.items ?? []).filter(i=>/^(item_)?(black_king_bar|blink|tpscroll|refresher|force_staff|glimmer_cape)$/.test(i.key))];
  return <>
    <div className="il-health">
      <b>{!b.heroes[s.index].singleBody?w('ambiguous'):s.reviving?w('reviving'):s.alive==null?t('unknown'):!s.alive?t('fallen'):s.hp!=null ? <>
        {s.hp}{s.maxHp ? ' / '+s.maxHp : ''} HP
      </>:t('alive')}</b>
      {s.mana!=null && <span>{s.mana} MP</span>}
      {s.distance!=null && <span>{s.distance.toLocaleString(lang)} {w('units')}</span>}
      {s.controls?.map(k=><strong key={k}>{t(k as Label)}</strong>)}
    </div>
    {gear.length>0 && <div className="il-spells">{gear.map(({key,cd})=>
      <span key={key}>{b.names[key] || key} {cd && <b data-cooling={cd.cooling}>{cd.cooling ?
        [t('cd'),cd.seconds && cd.seconds+'s'].filter(Boolean).join(' ') : t('offCd')}</b>}</span>)}</div>}
    {s.actions && <small>{w('last')} · {s.actions.map(row=>eventText(b,row,lang,{omitCaster:true})).join(' / ')}</small>}
  </>;
}

export function LessonScene({b,lang,c,review,log,position,update,revealed,open}:Scene & {
  position:Cursor; update:(next:Cursor)=>void; revealed:boolean; open:(time:number,ref:string)=>void;
}) {
  const t=label(lang),w=lessonCopy(lang);
  const me=b.heroes.findIndex(h=>h.side==='me');
  const [focus,setFocus]=useState(me);
  const {time,ref,playing}=position;
  useEffect(()=>{
    if (!playing) return;
    const start=performance.now(), at=time;
    const id=setInterval(()=>{
      const next=Math.min(c.after, at+(performance.now()-start)/500);
      update({time:next,ref:CLOCK_ONLY,playing:next<c.after});
    },70);
    return ()=>clearInterval(id);
    // The start time stays fixed while the playhead advances.
  },[playing,c,update]);
  const stage=(time:number,ref=CLOCK_ONLY)=>update({time,ref});
  const seats=lessonFrame(b,time);
  const s=seats[focus];
  const ordered=(side:'ally'|'enemy')=>seats.filter(x=>x.side===side && x.alive===true && x.distance!=null)
    .sort((a,z)=>a.distance!-z.distance!);
  const targets=(['ally','enemy'] as const).flatMap(side=>{
    const named=revealed && c.pair ? seats.find(x=>x.side===side && c.pair!.includes(x.hero)) : null;
    const seat=named || ordered(side)[0];
    return seat?[seat]:[];
  });
  const selected=log.find(e=>e.t===time && e.ref===ref);
  const job=revealed && s && s.index!==me && roleJob(review,s.hero);
  const previous=useMemo(()=>b.events.filter(e=>e.t<=c.before && e.t>=c.before-60 &&
    (e.kind==='building'||e.kind==='death'||e.kind==='roshan')).slice(-3),[b,c]);
  return <div className="il-scene">
    <div className="il-map">
      <InkMap board={b} lang={lang} onSelect={setFocus} shot={{
        time,frameAt:time,eventRef:ref,focus,playing:!!playing,camera:defaultCamera,
        stop:null,mode:'map',rate:2,inspect:false,
      }}/>
      <time>{fmt(time,true)}</time>
    </div>
    {revealed && <>
      <div className="il-seek">
        <button type="button" aria-label={t(playing?'pause':'play')} onClick={()=>playing ? stage(time) :
          update({time:time>=c.after?c.before:time,ref:CLOCK_ONLY,playing:true})}>
          {playing?'Ⅱ':<CirclePlay size={24}/>} 2×
        </button>
        <input type="range" min={c.before} max={c.after} step=".1" aria-label={t('enterTime')} aria-valuetext={fmt(time,true)}
          value={time} onChange={e=>stage(Number(e.target.value))}/>
        <button type="button" onClick={()=>open(time,ref)}>{w('full')} ↗</button>
      </div>
      {selected && <div className="il-caption">{eventText(b,selected,lang)}</div>}
    </>}
    <div className="il-targets">{targets.map(x=>
      <button type="button" key={x.index} aria-pressed={x.index===focus} onClick={()=>setFocus(x.index)}>
        <small>{w(x.side==='enemy'?'enemy':'ally')}</small><b>{mapName(b,x.hero,lang)}</b>
        {x.distance!=null && <span>{x.distance.toLocaleString(lang)} {w('units')}</span>}
      </button>)}</div>
    <div className="il-seats" role="group" aria-label={w('positions')}>
      {(['ally','enemy'] as const).map(group=><div key={group} data-team={group}>
        {seats.filter(x=>(x.side==='enemy')===(group==='enemy')).map(x=>
          <button type="button" key={x.index} aria-pressed={x.index===focus} data-dead={x.alive===false||undefined}
            aria-label={t(x.side)+' · '+b.names[x.hero]} onClick={()=>setFocus(x.index)}>
            <InkPortrait hero={x.hero} loading="eager"/>
            {x.hp!=null && !!x.maxHp && <i style={{width:Math.min(100,100*x.hp/x.maxHp)+'%'}}/>}
          </button>)}
      </div>)}
    </div>
    {s && <div className="il-unit">
      <div><b>{b.names[s.hero]} · {t(s.side)}</b>
        {s.level!=null && <span>{t('level').replace('{n}',String(s.level))}</span>}
        <small>{w('sample')} {fmt(s.at)}</small></div>
      <Readout b={b} lang={lang} seat={s}/>
      {job && <p>{job}</p>}
      {revealed && log.some(e=>e.actor===focus || e.target===focus) && <details className="il-actor-log">
        <summary>{mapName(b,s.hero,lang)} · {t('replayLog')}</summary>
        {log.filter(e=>e.actor===focus || e.target===focus).map(e=>
        <button type="button" key={e.ref} onClick={()=>stage(e.t,e.ref)} aria-pressed={ref===e.ref}>
          <time>{fmt(e.t,true)}</time>{eventText(b,e,lang)}
        </button>)}</details>}
    </div>}
    {!revealed && previous.length>0 && <div className="il-recent"><b>{w('recent')}</b>
      {previous.map(e=><div key={e.ref}><time>{fmt(e.t,true)}</time>{eventText(b,e,lang)}</div>)}
    </div>}
  </div>;
}
