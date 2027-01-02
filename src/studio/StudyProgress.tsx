import React from 'react';
import {Skill,Item} from './MatchItems';
import {fmt,type Lang} from './playback';
import {ten,val} from './tenCopy';
import './studyProgress.css';

export type Income={creeps:number;neutral:number;killsAssists:number};
type Laner=[string,number|null,number|null,number|null,number|null];
type Pair=[string,number];
type Cast=[number,string,string,string|null];
type Source=[string,number,string|null,number|null,number|null];
type Exchange={from:number;at:number;killer:string|null;victim:string;actions:Cast[]|null;
  damage:Source[]|null;farm:[number,number,Pair[]]|null};
type Places=Pair[]|null;
export type Opening={lane:(Income&{ally:Laner[];enemy:Laner[];gain5:number;gain10:number;structures:number})|null;
  interval?:(Income&{start:number;end:number})|null;order:string[]|null;orderLevels?:(number|null)[]|null;
  trades?:[number,string,number,number][]|null;exchange?:Exchange|null;places?:Places;
  items:[number,string,number|null,string|null][]|null};
type Args={step:Opening;names:Record<string,string>;lang:Lang};
export const studyName=(names:Args['names'])=>(k:string)=>names[k]??k.replace(/^item_/,'').replaceAll('_',' ');
export const signed=(n:number)=>(n>0?'+':'')+val(n);

export function place(id:string|null,lang:Lang){
  const m=id?.match(/^(ally|enemy|river)_(top_lane|bot_lane|mid|base|top_jungle|bot_jungle)$/);
  if(!m)return '—';
  const t=ten(lang);
  const side=t(m[1]==='ally'?'ourHalf':m[1]==='enemy'?'otherHalf':'riverArea');
  const zone=t(m[2] as 'top_lane'|'bot_lane'|'mid'|'base'|'top_jungle'|'bot_jungle');
  return lang==='zh'?side+zone:zone+' · '+side;
}

export function PointStrip({step,names}:Args){
  const name=studyName(names);
  if(!step.order?.length)return <>—</>;
  return <span className="sp-points">{step.order.map((k,i)=>{
    const level=step.orderLevels?.[i];
    return <span key={i}><Skill id={k} name={name(k)}/>
      {level!=null&&<small>Lv.{level}</small>}</span>;
  })}</span>;
}
export function Trading({step,lang,names,limit}:Args&{limit?:number}){
  const t=ten(lang),name=studyName(names);
  if(!step.trades?.length)return <>—</>;
  const scale=Math.max(1,limit??0,...step.trades.map(([,,a,b])=>a+b));
  return <div className="sp-trades">{step.trades.map(([from,k,out,taken])=>
    <div key={from}>
      <div><small>{from===0?'0–5′':'5–10′'}</small> <b>{name(k)}</b></div>
      <div className="sp-measure" aria-label={t('outgoing')+' '+val(out)+' · '+t('incoming')+' '+val(taken)}>
        <i style={{width:100*out/scale+'%'}}/><i style={{width:100*taken/scale+'%'}}/>
      </div>
      <div className="sp-key"><span>{t('outgoing')} <b>{val(out)}</b></span><span>{t('incoming')} <b>{val(taken)}</b></span></div>
    </div>)}</div>;
}

export function Skirmish({step,names,lang,jump}:Args&{jump?:(s:number)=>void}){
  const e=step.exchange;
  if(!e)return null;
  const t=ten(lang),name=studyName(names);
  const target=(k:string|null)=>k?' → '+name(k):'';
  const pair=([k,n]:Pair)=><span key={k}>{name(k)} <b>{val(n)}</b></span>;
  const heading=<><time>{fmt(e.at,true)}</time> {e.killer?name(e.killer)+' → ':''}{name(e.victim)}</>;
  return <div className="sp-skirmish">
    {jump?<button type="button" onClick={()=>jump(e.at)}>▷ {heading}</button>:<strong>{heading}</strong>}
    <small>{t('logNote')}</small>
    {e.actions?.map(([s,h,k,to],i)=><div key={i} className="sp-cast">
      <time>{fmt(s,true)}</time>
      {k.startsWith('item_')?<Item id={k} lang={lang} name={name(k)}/>:<Skill id={k} name={name(k)}/>}
      <span>{name(h)} · {name(k)}{target(to)}</span>
    </div>)}
    {e.damage?.length?<div><small>{t('direct')} · {fmt(e.from)} – {fmt(Math.floor(e.at))} → {name(e.victim)}</small>
      <div className="sp-damage">{e.damage.map(([k,v])=>pair([k,v]))}</div></div>:null}
    {e.farm && <div><small>{t('farmGap')} · {name(e.victim)}</small>
      <div>{fmt(e.farm[0],true)} → {fmt(e.farm[1],true)}</div>
      <div className="sp-damage"><small>{t('lhBetween')}</small>{e.farm[2].map(pair)}</div></div>}
  </div>;
}
