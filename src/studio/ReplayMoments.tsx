import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {fmt, type Lang, type Playback, type ReplayEvent, type Shot} from './playback';
import {eventText, label} from './replayCopy';
import {CirclePlay} from '../coach/Icons';

type Category='ultimates'|'deaths'|'kills'|'buildings'|'rosh';

/** A replay index, never an automated verdict. Only show positive log entries.
 * Absence of a cast row does not prove a player held a skill. */
export function replayMoments(board:Playback){
  const seat=board.heroes.findIndex(h=>h.side==='me');
  const keys=new Set(board.heroes[seat]?.abilities?.filter(a=>a.ultimate).map(a=>a.key));
  const group:Record<Category,ReplayEvent[]>={ultimates:[],deaths:[],kills:[],buildings:[],rosh:[]};
  for(const e of board.events){
    if(!Number.isFinite(e.t) || e.t<board.from || e.t>board.to) continue;
    if(e.kind==='cast' && e.actor===seat && e.key && keys.has(e.key)) group.ultimates.push(e);
    if(e.kind==='death' && e.target===seat) group.deaths.push(e);
    if(e.kind==='death' && e.actor===seat && e.target!=null && board.heroes[e.target]?.side==='enemy') group.kills.push(e);
    if(e.kind==='building') group.buildings.push(e);
    if(e.kind==='roshan') group.rosh.push(e);
  }
  return (Object.keys(group) as Category[]).filter(k=>group[k].length).map(k=>({k,rows:group[k]}));
}

type Props={board:Playback;lang:Lang;shot:Shot;play:(e:ReplayEvent)=>void};
export function ReplayMoments({board,lang,shot,play}:Props){
  const groups=useMemo(()=>replayMoments(board),[board]);
  const [group,setGroup]=useState<{k:Category;ref?:string}>();
  const list=useRef<HTMLDivElement>(null);
  const t=label(lang);
  const active=groups.find(g=>g.rows.some(e=>e.ref===shot.eventRef));
  const selected=groups.find(g=>g.k===group?.k);
  const current=(group?.ref===shot.eventRef ? selected : active) ?? selected ?? active ?? groups[0];
  // Near the current fight when opening a category. Never scroll alongside
  // the ticking clock or displace the user's choice as they browse.
  useLayoutEffect(()=>{
    const root=list.current;
    if(!root || !current) return;
    const at=current.rows.findIndex(e=>e.ref===shot.eventRef);
    const i=at>=0 ? at : current.rows.reduce((best,e,i)=>
      Math.abs(e.t-shot.time)<Math.abs(current.rows[best].t-shot.time)?i:best,0);
    const row=root.children[i];
    if(row) root.scrollTop+=row.getBoundingClientRect().top-root.getBoundingClientRect().top+(row.clientHeight-root.clientHeight)/2;
  },[current,shot.eventRef]);
  function describe(e:ReplayEvent) {
    if(e.kind==='death' && e.actor!=null && e.target!=null && e.actor!==e.target){
      const a=board.heroes[e.actor], victim=board.heroes[e.target];
      if(a && victim && board.names[a.hero] && board.names[victim.hero]) return [board.names[a.hero],t('killed'),board.names[victim.hero]].join(' ');
    }
    return eventText(board,e,lang);
  }
  if(!current) return null;
  return <section className="rd-moments" aria-label={t('momentList')}>
    <div role="group" aria-label={t('momentList')}>
      {groups.map(({k,rows})=><button type="button" key={k} aria-pressed={current.k===k}
        onClick={()=>setGroup({k,ref:shot.eventRef})}>{t(k)}<small>{rows.length}</small></button>)}
    </div>
    <div className="rd-moments-list" key={current.k} ref={list}>
      {current.rows.map(e=><button key={e.ref} type="button" onClick={()=>play(e)}
        aria-current={shot.eventRef===e.ref?'true':undefined}>
        <time>{fmt(e.t,true)}</time><span>{describe(e)}</span><CirclePlay size={17}/>
      </button>)}
    </div>
  </section>;
}
