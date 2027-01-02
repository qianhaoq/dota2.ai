import React from 'react';
import {fmt,distanceBetween,readingAt,healthRatio,type Playback,type Shot,type Lang} from './playback';
import {timeText} from './tenData';
import {ten,val} from './tenCopy';
import {mapName} from './replayCopy';
import type {Ward} from './sceneFacts';
import {Face} from './MatchItems';
import './mapTools.css';

export type Mark={type:'hero'|'ward';id:number};
type Args={b:Playback;s:Shot;lang:Lang;wards:Ward[]|null;choice:Mark|null;choose:(v:Mark|null)=>void;
  jump:(t:number)=>void;wide:boolean;opened:boolean;setOpen:(v:boolean)=>void};

export function MapTools({b,s,lang,wards,choice,choose,jump,wide,opened,setOpen}:Args){
  const t=ten(lang);
  const who=(i:number)=>mapName(b,b.heroes[i].hero,lang);
  const current=readingAt(b,s.focus,s.time).time;
  const [layer,change]=React.useState<'hero'|'ward'>('hero');
  const ward=!!wards?.length&&layer==='ward';
  const select=(mark:Mark)=>{
    choose(mark.type===choice?.type&&mark.id===choice.id?null:mark);
    setOpen(false);
  };
  const panel=React.useRef<HTMLDivElement>(null);
  const toggle=React.useRef<HTMLButtonElement>(null);
  React.useEffect(()=>{
    if(!opened||wide)return;
    const hide=(e:PointerEvent)=>{if(!panel.current?.contains(e.target as Node))setOpen(false);};
    document.addEventListener('pointerdown',hide);
    return ()=>document.removeEventListener('pointerdown',hide);
  },[wide,opened,setOpen]);
  const close=()=>{setOpen(false);toggle.current?.focus({preventScroll:true});};
  const people=b.heroes.flatMap((h,id)=>{
    const distance=distanceBetween(b,s.focus,id,s.time);
    if(distance==null)return [];
    return [{id,name:who(id),distance,health:healthRatio(b,id,s.time),side:h.side}];
  }).sort((a,b)=>a.distance-b.distance);
  const display=choice?.type==='hero'?people.find(row=>row.id===choice.id):null;
  const post=choice?.type==='ward'?wards?.find(row=>row[7]===choice.id):null;
  const title=display?display.name+' · '+val(display.distance):post?timeText(post[0],true):t('mapTools');
  return <div className="mi" data-wide={wide||undefined} ref={panel}
    onKeyDown={e=>{if(!wide&&e.key==='Escape'&&opened){e.stopPropagation();close();}}}>
    {!wide && <button className="mi-open" type="button" aria-label={t('mapTools')} ref={toggle} aria-expanded={opened}
      onClick={()=>setOpen(!opened)}>{opened?'×':title}</button>}
    {(wide||opened)&&<div className="mi-sheet">
      <div className="mi-tabs">
        <button type="button" aria-pressed={!ward} onClick={()=>{change('hero');choose(null);}}>{t('separation')}</button>
        {!!wards?.length&&<button type="button" aria-pressed={ward}
          onClick={()=>{change('ward');choose(null);}}>{t('wardPins')}</button>}
      </div>
      {ward?<><small>{t('wardsOnly')}</small>
        <div className="mi-scroll">
          {[...wards!].reverse().map(([start,,side,kind,,,actor,id])=>{
            const label=t(kind==='o'?'ward_observer':'ward_sentry');
            const selected=choice?.type==='ward'&&choice.id===id;
            return <div className="mi-post" key={id}>
              <button type="button" className={'mi-row '+side} aria-pressed={selected}
                title={label+' · '+(actor!=null?who(actor):t('unknown'))}
                onClick={()=>select({type:'ward',id})}>
                <i className={'mi-emblem '+kind} aria-label={label} role="img"/>
                <span>{actor==null?t(side==='ally'?'ally':'rival'):who(actor)}</span><time>{timeText(start)}</time>
              </button>
              {start>=b.from&&<button type="button" className="mi-play" aria-label={t('watchWard')+' '+timeText(start,true)}
                title={t('watchWard')+' '+timeText(start,true)} onClick={()=>{choose({type:'ward',id});setOpen(false);jump(start);}}>▷</button>}
            </div>;
          })}
        </div></>:<>
        <small>{t('measuredFrom')} <b>{who(s.focus)}</b> {current!=null&&<time>{fmt(current,true)}</time>}</small>
        <div className="mi-scroll">{people.length===0?<small>{t('unknown')}</small>:
          people.map(({id,name,distance,side,health})=><button key={id} type="button"
            className={'mi-row '+side} title={name+' · '+val(distance)+' '+t('units')}
            aria-pressed={choice?.type==='hero'&&choice.id===id} onClick={()=>select({type:'hero',id})}>
            <span className="tb-face"><Face hero={b.heroes[id].hero} name={b.names[b.heroes[id].hero]}/></span>
            <span>{name}{health!=null&&<i style={{width:health*100+'%'}}/>}</span>
            <b>{val(distance)}</b>
          </button>)}
        </div>
        <small>{t('pathUnknown')}</small>
      </>}
    </div>}
  </div>;
}
