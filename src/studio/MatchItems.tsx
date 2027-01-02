import React, {useState} from 'react';
import { abilityIconUrl, heroPortraitUrl, heroRenderPath, itemIconUrl } from '../agent/dotaAssets';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { atTime, cooldownAt, slotsAt, type Lang, type Playback, type Unit } from './playback';
import { ten } from './tenCopy';
import './matchItems.css';

function Picture({src,name,fallback,className}:{src:string|null;name:string;fallback?:string;className?:string}) {
  const [lost,fail]=useState<string[]>([]);
  const url=src && !lost.includes(src) ? src : fallback && !lost.includes(fallback) ? fallback:null;
  const [loaded,show]=useState<string|null>(null);
  return <>
    {(!url||loaded!==url)&&<span className="tb-missing-art" role="img" aria-label={name}>{Array.from(name).slice(0,2).join('')}</span>}
    {url&&<img key={url} className={className} alt={name} src={url} decoding="async"
      style={loaded===url?undefined:{visibility:'hidden'}} onLoad={()=>show(url)} onError={()=>fail(x=>[...x,url])}/>}
  </>;
}
export function Face({hero,name}:{hero:string;name:string}) {
  const base=useDota2AiRuntime().surface==='dsh'?shareOrigin():'';
  return <Picture key={hero} name={name} src={heroPortraitUrl(hero)} fallback={base+heroRenderPath(hero)}/>;
}
export function Item({id,name,lang,cd,charges,neutral=false}:{id?:string|null;name?:string;lang:Lang;
  cd?:number|null;charges?:number|null;neutral?:boolean}) {
  const t=ten(lang);
  const fallback=id?.replace(/^item_/,'').replace(/_/g,' ');
  const text=id ? name || fallback || t('unknown') : id===''?t('empty'):t('unknown');
  const title=[neutral && t('neutral'),text,cd!=null && cd+'s',!!charges && '×'+charges].filter(Boolean).join(' · ');
  return <span className="tb-item" data-empty={id===''||undefined} data-lost={id==null||undefined}
    data-neutral={neutral||undefined} data-item={id?.replace(/^item_/,'')} title={title}>
    {id ? <Picture className="pz-pl-item" key={id} src={itemIconUrl(id)} name={text}/> : <i role="img" aria-label={text}>{id==null?'?':''}</i>}
    {cd!=null && <b className="tb-cool">{cd}</b>}
    {!!charges && <b className="tb-charge">{charges}</b>}
  </span>;
}
export function Skill({id,name,level,ultimate=false}:{id:string;name:string;level?:number|null;ultimate?:boolean}) {
  const talent=id.startsWith('special_bonus_');
  return <span className="tb-skill" data-ult={ultimate||undefined} title={name}>
    {talent ? <span role="img" aria-label={name}>✦</span> : <Picture key={id} src={abilityIconUrl(id)} name={name}/>}
    {level!=null && <b>{level}</b>}
  </span>;
}

export function LiveItems({unit:u,time,lang,b,compact=false}:{unit:Unit;time:number;lang:Lang;b:Playback;compact?:boolean}) {
  const slots=slotsAt(u,time),t=ten(lang);
  const held=u.items?.filter(x=>atTime(x.held,time));
  const gear=(k:number)=>{
    const found=slots?.find(r=>r[0]===k);
    const id=found?.[1] ?? (slots ? '':null);
    const cd=cooldownAt(u.items?.find(x=>x.key===id)?.cd ?? null,time);
    return <Item key={k} id={id} name={id?b.names[id]:undefined} lang={lang} neutral={k===16} cd={cd?.seconds} charges={found?.[2]}/>;
  };
  return <div className="tb-live" data-compact={compact||undefined} aria-label={t('live')}>
    {!compact && <strong>{t('live')}</strong>}
    {u.slots ? <>
      <div className="tb-six">{[0,1,2,3,4,5,16].map(gear)}</div>
      {!compact && slots && slots.some(r=>[6,7,8,15,17].includes(r[0])) &&
        <div className="tb-bag">{[6,7,8].map(gear)}<small>{t('back')}</small>
          {slots.some(r=>r[0]===15) && gear(15)}{slots.some(r=>r[0]===17)&&gear(17)}</div>}
    </> : held?.length ? <>
      <div className="tb-loose">{held.map(x=><Item key={x.key} id={x.key} lang={lang} name={b.names[x.key]}
        cd={cooldownAt(x.cd,time)?.seconds}/>)}</div>
      {!compact && <small>{t('unplaced')}</small>}
    </> : <small>{t('unknown')}</small>}
  </div>;
}
