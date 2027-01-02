import React,{useState} from 'react';
import {Item,Skill} from '../studio/MatchItems';
import {sampleAt,type Lang,type Playback,type ReplayEvent} from '../studio/playback';
import {elapsedDamage,timeText,type Jump} from '../studio/tenData';
import {ten,val} from '../studio/tenCopy';
import {studyName} from '../studio/StudyProgress';

type Props={board:Playback;seat:number;at:number;lang:Lang;jump?:Jump};

// Only whole, completed seconds can identify damage sources here. Targeting,
// casting, and dealing damage are separate observations. In particular a
// ground-targeted cast never gets assigned to the dying player.
export function leadUp(board:Playback,seat:number,at:number) {
  const from=Math.floor(at)-12;
  const damage=elapsedDamage(board,seat,at,12);
  const sources=new Set(damage?.sources.flatMap(([i,n])=>i!=null&&n>0?[i]:[]));
  const hero=board.heroes[seat];
  const frames=Array.from({length:13},(_,offset)=>{
    const tick=from+offset;
    const sample=tick<at?sampleAt(board,seat,tick):null;
    const hp=sample?.[3],max=sample?.[4];
    return {tick,hp:sample?.[2]===1&&hp!=null&&max!=null&&hp>0&&max>=hp?[hp,max]:null};
  });
  const events=board.events.filter(e=>{
    if((e.kind!=='cast'&&e.kind!=='item')||!e.key||e.actor==null||!board.heroes[e.actor]||
      e.t<at-12||e.t>=at)return false;
    if(e.actor===seat||e.target===seat||sources.has(e.actor))return true;
    return e.target!=null&&sources.has(e.target)&&
      (board.heroes[e.actor].side==='enemy')===(hero.side==='enemy');
  });
  return {frames,events};
}

export function BeforeDeath({board,seat,at,lang,jump}:Props) {
  const [expanded,expand]=useState(false);
  const t=ten(lang),name=studyName(board.names);
  const {frames,events}=leadUp(board,seat,at);
  const known=frames.filter(x=>x.hp);
  if(!events.length&&!known.length)return null;
  const unit=(i:number)=>name(board.heroes[i].hero);
  const action=(e:ReplayEvent)=>{
    const k=e.key!,i=e.actor!;
    // Opening the caster keeps the exact replay ref even when this is a
    // self buff, or when someone cast a stun at one of the attackers.
    return <button type="button" key={e.ref} disabled={!jump} onClick={()=>jump?.(board.heroes[i].hero,e.t,e)}>
      <time>▷ {timeText(e.t,true)}</time>
      {e.kind==='item'?<Item id={k} lang={lang} name={name(k)}/>:<Skill id={k} name={name(k)}/>}
      <span><b data-win={(board.heroes[i].side==='enemy')===(board.heroes[seat].side==='enemy')}>{unit(i)}</b> · {name(k)}
        {e.target!=null&&e.target!==i&&board.heroes[e.target]&&<> → {unit(e.target)}</>}</span>
    </button>;
  };
  return <details className="hg-leadup" onToggle={e=>expand(e.currentTarget.open)}>
    <summary>{t('leadUp')}</summary>
    {expanded&&<>
      {known.length>0&&<>
      <div className="hg-ends">{[known[0],...(known.length>1?known.slice(-1):[])].map(({tick,hp})=>
        <span key={tick}>{timeText(tick)}　<b>{val(hp![0])} HP</b></span>)}</div>
      <div className="hg-pulse">
        {frames.map(({tick,hp},i)=>{
          const clock=timeText(tick);
          if(!hp)return <span key={i}>—</span>;
          const label=clock+' · '+val(hp[0])+' / '+val(hp[1])+' HP';
          return <button key={i} type="button" disabled={!jump} title={label} aria-label={label}
            onClick={()=>jump?.(board.heroes[seat].hero,tick)}>
            <i><em style={{height:100*hp[0]/hp[1]+'%'}}/></i>
            <small>{clock.slice(-2)}</small>
          </button>;
        })}
      </div></>}
      <div className="hg-sequence">{events.map(action)}</div>
      <small>{t('leadUpHint')}</small>
    </>}
  </details>;
}
