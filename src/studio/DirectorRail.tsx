import React, {useMemo, useState} from 'react';
import { heroRenderPath } from '../agent/dotaAssets';
import { CirclePlay } from '../coach/Icons';
import { actionAt, actionFor, localPlay, sceneFor, type Pick } from './director';
import { fmt, type Film, type Lang, type Playback, type Shot, type Stop } from './playback';
import { eventText, label, mapName } from './replayCopy';

type Base = {board:Playback; lang:Lang; shot:Shot};

export function Cameras({board:b,lang,shot,base,swap}:Base & {
  base:string; swap:(hero:string)=>void;
}) {
  const scene=shot.film;
  if (!scene) return null;
  const t=label(lang);
  const both=new Set(scene.views.map(v=>b.heroes.find(h=>h.hero===v.hero)?.side==='enemy')).size>1;
  return <div className="rd-cameras" role="group" aria-label={t('cameras')}>
    <span>{t(both?'both':scene.views.length>1?'teammates':'camera')}</span>
    {scene.views.map(({hero})=>{
      const unit=b.heroes.find(h=>h.hero===hero);
      return <button key={hero} type="button" data-local-play="" data-side={unit?.side}
        aria-label={t('camera')+' · '+b.names[hero]} aria-pressed={hero===b.heroes[shot.focus].hero}
        onClick={()=>swap(hero)}>
        <img alt="" src={base+heroRenderPath(hero)}/><b>{mapName(b,hero,lang)}</b>
      </button>;
    })}
  </div>;
}

export function OpposingPlays({board:b,lang,shot,pair,at,follow,base}:Base & {
  pair:[string,string]; at:number; base:string; follow:(i:number,time?:number,ref?:string)=>void;
}) {
  const t=label(lang);
  const rows=useMemo(()=>pair.map(key=>({key, index:b.heroes.findIndex(h=>h.hero===key),event:actionFor(b,key,at)})),
    [b,pair,at]);
  return <div className="rd-pair" role="group" aria-label={t('matchup')}>
    {rows.map(({key,index,event})=><button type="button" key={key} data-local-play=""
      onClick={()=>follow(index,event?.t,event?.ref)}
      data-side={b.heroes[index].side} aria-pressed={shot.focus===index}>
      <img alt="" src={base+heroRenderPath(key)}/>
      <span><b>{mapName(b,key,lang)}</b>
        {event && <time>{fmt(event.t,true)}</time>}
        {event && <small>{eventText(b,event,lang,{omitCaster:true})}</small>}
      </span>
    </button>)}
  </div>;
}

type RailProps = Base & {
  picks:Pick[]; stops:Stop[]; choose:(i:number)=>void; play:(film:Film)=>void;
};

export function DirectorRail({board:b,lang,shot,picks,stops,choose,play}:RailProps) {
  const t=label(lang);
  const [tab,setTab]=useState<'guide'|'films'|null>(null);
  const hasGuide=picks.length>0;
  const films=b.films ?? [];
  const recording=!!films.length && (!hasGuide || (tab ? tab==='films':!!shot.lesson && !!shot.film));
  const chapters=useMemo(()=>picks.map(({index})=>({
    id:String(index),at:stops[index].t,title:stops[index].title,native:!!(sceneFor(b,stops[index]) || localPlay(b,stops[index])),index,
  })),[picks,b,stops]);
  const cuts=useMemo(()=>(b.films ?? []).map((f,index)=>{
    const event=actionAt(b,f);
    const title=f.lesson?.title || (event && eventText(b,event,lang)) ||
      f.views.map(v=>mapName(b,v.hero,lang)).join(' · ');
    return {id:String(f.at),at:f.at,title,index,native:true};
  }),[b,lang]);
  const items=recording?cuts:chapters;
  if (!items.length) return null;
  const toggle=hasGuide && films.length>0;
  return <section className="rd-programme" aria-label={t('replayChoice')}>
    <div className="rd-programme-title">
      {toggle ? <>
        <button type="button" aria-pressed={!recording} onClick={()=>setTab('guide')}>{t('keyPlays')}</button>
        <button type="button" aria-pressed={recording} onClick={()=>setTab('films')}>{t('video')} <small>{films.length}</small></button>
      </> : <strong>{t(recording?'video':'keyPlays')}</strong>}
    </div>
    <div className="rd-plays" style={{'--count':Math.min(6,items.length)} as React.CSSProperties}>
      {items.map(row=>{
        const current=recording ? shot.film?.at===row.at : shot.stop===row.index;
        return <button type="button" key={(recording?'f':'p')+row.id} data-local-play=""
          aria-current={current?'step':undefined} title={row.title}
          onClick={()=>recording ? play(films[row.index]) : choose(row.index)}>
          <span><time>{fmt(row.at)}</time>{row.native && <CirclePlay size={14}/>}</span>
          <b>{row.title}</b>
        </button>;
      })}
    </div>
  </section>;
}
