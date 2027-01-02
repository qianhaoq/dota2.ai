import React,{useState} from 'react';
import {fmt,type Lang} from './playback';
import {MAP_WORLD_HALF} from '../../lib/agent/mapBounds.js';
import {Face} from './MatchItems';
import {ten} from './tenCopy';

type Dot=[number,number,number|null]|null;
export type ExampleScene={seats:(string|null)[];side:('ally'|'enemy')[];focus:number;prior:number;
  frames:[number,Dot[]][]};
type Props={sample:ExampleScene;hero:string;target:string|null;at:number;name:(k:string)=>string;lang:Lang};
const scale=(v:number)=>80+Math.max(-1,Math.min(1,v/MAP_WORLD_HALF))*76;

/** Inspection of another match has no access to the local player or seek
 * callback. Only observed points, no inferred paths or sight radius. */
export function CaseMap({sample:s,hero,target,at,name,lang}:Props) {
  const [clock,choose]=useState(s.prior);
  const [inspect,select]=useState(s.focus);
  const t=ten(lang);
  const row=s.frames.find(([sec])=>sec===clock);
  if(!row || s.seats[s.focus]!==hero || s.seats.length!==10 || row[1].length!==10)return null;
  const [time,dots]=row;
  const unit=(i:number)=>{
    const key=s.seats[i];
    const here=dots[i];
    return key && here ? name(key)+(here[2]==null?'':' · '+here[2]+'%'):'';
  };
  return <details className="cs-location">
    <summary>{t('otherMap')} · {fmt(at,true)}</summary>
    <div className="cs-sample">
      <svg viewBox="0 0 160 160" role="img" aria-label={t('recorded')+' · '+fmt(time)}>
        <title>{dots.map((_,i)=>unit(i)).filter(Boolean).join(' · ')}</title>
        <rect x={1} y={1} width={158} height={158} rx={6} fill="var(--rd-paper)" stroke="var(--rd-line)"/>
        <path d="M3 9 Q56 51 81 81 T151 155" stroke="var(--rd-ally)" strokeWidth={16} opacity=".13" fill="none"/>
        <path d="M14 146 L146 14 L24 14 Q14 14 14 24 L14 146 H136 Q146 146 146 136 V14"
          stroke="var(--rd-muted)" strokeWidth={3} fill="none" opacity=".36"/>
        {dots.map((dot,i)=>dot && <g key={i} transform={'translate('+scale(dot[0])+' '+scale(-dot[1])+')'}
          fill={s.side[i]==='ally'?'var(--rd-ally)':'var(--rd-red)'}>
          <title>{unit(i)}</title>
          {inspect===i&&<circle r={10} fill="none" stroke="currentColor" strokeWidth={1.2}/>}
          <circle r={s.focus===i?5:3.6} stroke="var(--rd-paper)" strokeWidth={1}/>
          {i===s.focus && <circle r={1.6} fill="var(--rd-paper)"/>}
          {s.seats[i]===target && <path d="M-4 -11 H4 L0 -6Z"/>}
        </g>)}
      </svg>
      <div>
        <strong>{t('otherGame')} · {fmt(time)}</strong>
        <p>{unit(inspect)||'—'}</p>
        {(['ally','enemy'] as const).map(side=><div className="cs-faces" data-side={side} key={side}>
          {s.seats.map((key,i)=>s.side[i]===side && <button key={i} type="button"
            disabled={!key||!dots[i]} aria-label={unit(i)||t('unknown')} title={unit(i)||t('unknown')}
            aria-pressed={inspect===i} onClick={()=>select(i)}>{key?<Face hero={key} name={name(key)}/>:'—'}</button>)}
        </div>)}
      </div>
    </div>
    <nav aria-label={t('otherMap')}>{s.frames.map(([sec])=>
      <button key={sec} type="button" onClick={()=>choose(sec)} aria-pressed={time===sec}>{fmt(sec)}</button>)}</nav>
    <small>{t('noVision')}</small>
  </details>;
}
