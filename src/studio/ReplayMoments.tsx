import React, {useLayoutEffect, useMemo, useRef, useState} from 'react';
import {modifierImpact} from '../../packages/review-engine/src/trace/modifierImpact.js';
import {CLOCK_ONLY, eventIndex, fmt, matchesEvent, parseClock, replayRange, type Lang, type Playback, type ReplayEvent, type Shot} from './playback';
import type {Playhead} from '../agent/ChatRail';
import {eventText, label, mapName, type Label} from './replayCopy';
import {CirclePlay} from '../coach/Icons';

type Category='ultimates'|'deaths'|'kills'|'buildings'|'rosh';

// Item use and ability casts are combat-log rows. Control spans are
// samples, never evidence of a command, a failed cast or its cause.
export function localSequence(b:Playback, seat:number, at:number) {
  const hero=b.heroes[seat];
  if (!hero?.singleBody || !Number.isFinite(at) || at<b.from || at>b.to) return null;
  const from=Math.max(b.from,at-7),to=Math.min(b.to,at+7);
  const rows=b.events.filter(e=>e.t>=from && e.t<=to && e.actor===seat && e.key &&
    (e.kind==='cast' || e.kind==='item'));
  const states=hero.controls?.filter(([start,end])=>start<=to && end>from)
    .sort(([a],[b])=>a-b);
  return rows.length ? {k:'nearbyActions' as const,rows,states} : null;
}

/** A replay index, never an automated verdict. Only show positive log entries.
 * Absence of a cast row does not prove a player held a skill. */
export function replayMoments(board:Playback,focus?:number){
  const seat=focus ?? board.heroes.findIndex(h=>h.side==='me');
  if(!board.heroes[seat]) return [];
  const enemy=board.heroes[seat].side==='enemy';
  const keys=new Set(board.heroes[seat]?.abilities?.filter(a=>a.ultimate).map(a=>a.key));
  const group:Record<Category,ReplayEvent[]>={ultimates:[],deaths:[],kills:[],buildings:[],rosh:[]};
  for(const e of board.events){
    if(!Number.isFinite(e.t) || e.t<board.from || e.t>board.to) continue;
    if(e.kind==='cast' && e.actor===seat && e.key && keys.has(e.key)) group.ultimates.push(e);
    if(e.kind==='death' && e.target===seat) group.deaths.push(e);
    if(e.kind==='death' && e.actor===seat && e.target!=null && board.heroes[e.target] &&
        (board.heroes[e.target].side==='enemy')!==enemy) group.kills.push(e);
    if(focus==null && e.kind==='building') group.buildings.push(e);
    if(focus==null && e.kind==='roshan') group.rosh.push(e);
  }
  return (Object.keys(group) as Category[]).filter(k=>group[k].length).map(k=>({k,rows:group[k]}));
}

type Window = {from:number;to:number};
type Props={board:Playback;lang:Lang;shot:Shot;play:(e:ReplayEvent,range?:Window)=>void;focus?:number};

/** Unranked, original matchFights groups with trace-backed participation.
 * Grouping by clock does not imply that all deaths were in one location. */
export function exchanges(b:Playback) {
  const groups=new Map<ReplayEvent,{fallen:number[];range:Window}>();
  const me=b.heroes.findIndex(h=>h.side==='me');
  if (me<0 || !Array.isArray(b.gaps) || b.gaps.includes('deaths')) return groups;
  const index=new Map(b.events.filter(e=>e.kind==='death').map(e=>[e.ref,e]));
  for (const e of index.values()) {
    const {fightFrom:start,fightDeaths:ids}=e;
    if (start==null || !Number.isFinite(start) || start<b.from || start>=e.t ||
        !e.fightSeats?.includes(me) || !ids?.length || ids[0]!==e.ref ||
        new Set(ids).size!==ids.length) continue;
    const fallen:number[]=[];
    let prev:ReplayEvent|undefined;
    for (const id of ids) {
      const row=index.get(id);
      if (!row || row.target==null || !b.heroes[row.target] || !Number.isFinite(row.t) ||
          row.t<b.from || row.t>b.to || (prev && (row.t<prev.t || (row.t===prev.t &&
            (row.row==null || prev.row==null || row.row<=prev.row))))) break;
      fallen.push(row.target);
      prev=row;
    }
    if (prev && fallen.length===ids.length) {
      groups.set(e,{fallen,range:{from:start,to:Math.min(b.to,prev.t+3)}});
    }
  }
  return groups;
}

// A cast and an applied state are separate log entries. Pair observations
// only at the same recorded tenth with matching names and source order.
// The log cannot establish causality (a namesake illusion can share credit).
// Never project a sampled flag back onto the cast or infer a miss.
export function sameTimeEffect(board:Playback, action:ReplayEvent, shown?:ReplayEvent[]) {
  const {kind,key,actor,t,row}=action;
  if ((kind!=='cast' && kind!=='item') || !key || row==null || !Number.isSafeInteger(row) || row<0) return null;
  if (!Array.isArray(board.gaps) || board.gaps.some(k=>['deaths','casts','item_uses','modifiers'].includes(k))) return null;
  const bkb=kind==='item' && key==='item_black_king_bar';
  const target=action.target ?? (bkb ? actor : null);
  if (actor==null || target==null || !board.heroes[actor]?.singleBody || !board.heroes[target]?.singleBody ||
      (bkb && target!==actor)) return null;
  let effect:ReplayEvent|undefined, seen=false;
  for(let j=eventIndex(board.events,t);j>=0 && board.events[j].t===t;j--){
    const e=board.events[j];
    if ((e.kind==='death'||e.kind==='revive') && (e.target===target || e.target===actor)) return null;
    if (e.actor!==actor) continue;
    if (e.kind==='cast' || e.kind==='item') {
      // The immunity modifier names BKB explicitly even if another spell
      // was logged too. A generic stun gives us no such distinction.
      if (bkb && e.key!==key) continue;
      if (seen || e!==action) return null;
      seen=true;
    }
    if (e.kind!=='effect' || e.target!==target) continue;
    if (effect || e.row==null || !Number.isSafeInteger(e.row) || e.row<=row) return null;
    effect=e;
  }
  const state=modifierImpact(effect?.key);
  if (!seen || !effect || !state || bkb!==(state==='debuff_immune')) return null;
  if (shown?.some(e=>e.ref===effect.ref)) return null;
  return {state,ref:effect.ref};
}

function RecordedState({board,action,lang,shown}:Pick<Props,'board'|'lang'> & {action:ReplayEvent;shown?:ReplayEvent[]}) {
  const effect=sameTimeEffect(board,action,shown);
  if (!effect) return null;
  const t=label(lang);
  return <small className="rd-log-state" data-record={effect.ref}>
    {t('sameTime')} <strong>{t(effect.state)}</strong>
  </small>;
}

// Compare a targeted ultimate with the target's own two most recent
// commands in the lead-in. A cast is not evidence of a hit or of vision.
export function castOrder(b:Playback, cast:ReplayEvent) {
  const {actor,target,t}=cast;
  if (cast.kind!=='cast' || actor==null || target==null || !cast.cite ||
      b.heroes[actor]?.side!=='me' || b.heroes[target]?.side!=='enemy' ||
      !b.heroes[actor].singleBody || !b.heroes[target].singleBody ||
      !b.heroes[actor].abilities?.some(a=>a.ultimate && a.key===cast.key) ||
      !Array.isArray(b.gaps) || b.gaps.some(k=>['casts','item_uses','deaths'].includes(k))) return null;
  const from=replayRange(b,t).from;
  const rows: ReplayEvent[]=[];
  let seen=false;
  for (let i=eventIndex(b.events,t); i>=0 && b.events[i].t>=from; i--) {
    const row=b.events[i];
    if (row===cast) {seen=true; continue;}
    if ((row.kind==='death'||row.kind==='revive') && (row.target===actor || row.target===target)) break;
    if (row.actor!==target || (row.kind!=='item' && row.kind!=='cast')) continue;
    // The order of different log streams within one tenth is unknown
    // unless the original row ids survive.
    const next=seen ? rows.at(-1) ?? cast : cast;
    const a=row.row, z=next.row;
    if (row.t===next.t && (a==null || z==null || !Number.isSafeInteger(a) || !Number.isSafeInteger(z) ||
        a<0 || z<0 || (seen ? a>=z : a<=z))) return null;
    if (seen && row.key && (row.kind==='item' || row.cite)) rows.push(row);
    if (rows.length===2) break;
  }
  return seen && rows.length ? [...rows.reverse(),cast] : null;
}

export function CastOrder({board,lang,action,select}: Pick<Props,'board'|'lang'> & {
  action:ReplayEvent; select:(row:ReplayEvent)=>void;
}) {
  const [peek,setPeek]=useState<{at:ReplayEvent;rows:ReplayEvent[]}|null>(null);
  const rows=peek?.at===action ? peek.rows : castOrder(board,action);
  useLayoutEffect(()=>{ if (peek && peek.at!==action) setPeek(null); },[peek,action]);
  if (!rows) return null;
  return <div className="rd-sequence rd-cast-order" role="group" aria-label={label(lang)('castOrder')}>
    {rows.map(row=><button type="button" data-local-play="" key={row.ref} aria-pressed={row===action}
      onClick={()=>{setPeek({at:row,rows}); select(row);}}>
      <time>{fmt(row.t,true)}</time>
      <span>{eventText(board,row,lang)}</span>
      <RecordedState board={board} action={row} lang={lang}/>
    </button>)}
  </div>;
}

// A different minute typed by the reader is a link to that clock only.
// Never pair it with the events at the cursor, choose between two clocks
// or change the original playhead sent when retrying a question.
export function questionPointer(at:Playhead,question:string) {
  const text=question.normalize('NFKC').replace(/https?:\/\/\S+/gi,'');
  const tokens=text.match(/(?<![a-zA-Z0-9_:/])[-−]?\d{1,4}:[0-5]\d(?:[.,]\d+)?(?![\d:])/g);
  if (!tokens) return at;
  const times=new Set(tokens.map(t=>t.replace(',','.')));
  if (times.size!==1) return null;
  const [clock]=times, time=parseClock(clock);
  if (time==null || time<0) return null;
  if (time===(clock.includes('.') ? at.time : Math.floor(at.time))) return at;
  return {time,focus:at.focus,eventRef:CLOCK_ONLY};
}

// Two nearby log rows for a question we couldn't send to the coach. Prefer
// the selected row, then a player action and an adjacent action involving
// either participant. The full window still plays when there are no rows.
export function questionExcerpt(board:Playback, at:Playhead) {
  const seat=board.heroes.findIndex(h=>h.hero===at.focus);
  if (seat<0 || !Number.isFinite(at.time) || at.time<board.from || at.time>board.to) return null;
  const range=replayRange(board,at.time);
  if (at.eventRef===CLOCK_ONLY) return {range,rows:[]};
  const rows=board.events.filter(e=>e.t>=range.from && e.t<=range.to);
  const involves=(e:ReplayEvent,i:number|null|undefined)=>i!=null && (e.actor===i || e.target===i);
  // Compare in milliseconds so equidistant tenths keep log order.
  const gap=(event:ReplayEvent,time:number)=>Math.round(Math.abs(event.t-time)*1000);
  const closest=(time:number,candidates:ReplayEvent[])=>candidates.reduce<ReplayEvent|undefined>((best,e)=>
    !best || gap(e,time)<gap(best,time) ? e : best,undefined);
  const actions=rows.filter(e=>e.kind!=='effect');
  const first=rows.find(e=>e.t===at.time && matchesEvent(e,at.eventRef))
    ?? closest(at.time,actions.filter(e=>involves(e,seat) || (e.t===at.time && (e.kind==='roshan'||e.kind==='building'))));
  const second=first && closest(first.t,actions.filter(e=>e!==first &&
    (involves(e,first.actor) || involves(e,first.target)) &&
    !(e.kind===first.kind && e.key===first.key && e.actor===first.actor && e.target===first.target)));
  return {range,rows:rows.filter(e=>e===first || e===second)};
}

export function QuestionReplay({board,at,lang,onOpen}:Pick<Props,'board'|'lang'> & {
  at: Playhead; onOpen: (row?:ReplayEvent)=>void;
}) {
  const excerpt=useMemo(()=>questionExcerpt(board,at),[board,at]);
  if (!excerpt) return null;
  const {from,to}=excerpt.range, t=label(lang);
  return <div className="rd-excerpt" data-local-play="" role="group" aria-label={t('replayLog')}>
    <button type="button" className="rd-excerpt-play" onClick={()=>onOpen()}>
      <CirclePlay size={17}/>{t('watch')} <time>{at.eventRef===CLOCK_ONLY
        ? fmt(at.time,at.time%1!==0) : <>{fmt(from,true)}–{fmt(to,true)}</>}</time>
    </button>
    {excerpt.rows.map(e=><button type="button" key={e.ref} onClick={()=>onOpen(e)}>
      <time>{fmt(e.t,true)}</time>
      <span className="rd-log-entry">{eventText(board,e,lang)}<RecordedState board={board} action={e} lang={lang} shown={excerpt.rows}/></span>
    </button>)}
  </div>;
}

export function ReplayMoments({board,lang,shot,play,focus}:Props){
  const all=useMemo(()=>replayMoments(board,focus),[board,focus]);
  const fights=useMemo(()=>focus==null?exchanges(board):null,[board,focus]);
  const battles=useMemo(()=>fights?.size?{k:'exchanges' as const,rows:[...fights.keys()]}:null,[fights]);
  const at=focus==null ? null : shot.time;
  const local=useMemo(()=>at==null || focus==null ? null : localSequence(board,focus,at),[board,focus,at]);
  const groups=local ? [local,...all] : battles ? [battles,...all] : all;
  const [group,setGroup]=useState<{k:Category|'nearbyActions'|'exchanges';ref?:string}>();
  const list=useRef<HTMLDivElement>(null);
  const t=label(lang);
  const active=groups.find(g=>g.rows.some(e=>e.ref===shot.eventRef));
  const selected=groups.find(g=>g.k===group?.k);
  const current=(group?.ref===shot.eventRef ? selected : active) ?? selected ?? active ??
    (battles && shot.frameAt!=null ? all[0] : groups[0]) ?? battles;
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
    return eventText(board,e,lang,{omitCaster:e.kind==='cast' || e.kind==='item'});
  }
  if(!current) return null;
  return <section className="rd-moments" aria-label={t('momentList')}>
    <div role="group" aria-label={t('momentList')}>
      {groups.map(({k,rows})=><button type="button" key={k} aria-pressed={current.k===k}
        onClick={()=>setGroup({k,ref:shot.eventRef})}>{t(k)}<small>{rows.length}</small></button>)}
    </div>
    {current.k==='nearbyActions' && !!current.states?.length && <div className="rd-states">
      <span>{t('sampledStates')}</span>
      {current.states.map(([from,to,key])=><span key={[from,to,key].join(':')}>
        {t(key as Label)} <time>{fmt(from,true)}–{fmt(to,true)}</time>
      </span>)}
    </div>}
    {current.k==='exchanges' && <div className="rd-fall-caption">{t('fallOrder')}</div>}
    <div className="rd-moments-list" data-local-play="" key={current.k} ref={list}>
      {current.rows.map(e=>{
        const fight=current.k==='exchanges' && fights?.get(e);
        return <button key={e.ref} type="button" onClick={()=>{
          setGroup({k:current.k,ref:e.ref});
          if (fight) play(e,fight.range); else play(e);
        }} aria-current={shot.eventRef===e.ref?'true':undefined}>
          <time>{fight?fmt(fight.range.from):fmt(e.t,true)}</time>
          {fight ? <span className="rd-victims">{fight.fallen.map((i,n)=>
            <span key={n} data-side={board.heroes[i].side}>{mapName(board,board.heroes[i].hero,lang)}</span>)}</span> :
            <span className="rd-log-entry">{describe(e)}<RecordedState board={board} action={e} lang={lang}/></span>}
          <CirclePlay size={17}/>
        </button>;
      })}
    </div>
  </section>;
}
