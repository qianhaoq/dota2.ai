import React, { useMemo, useState } from 'react';
import type { CoachReport } from '../coach/types';
import { fmt, type Lang } from '../studio/playback';
import { MatchBoard } from './MatchBoard';

const copy = {
  all: {en:'All heroes',zh:'全部英雄',ru:'Все герои',es:'Todos los héroes'},
  filter: {en:'Filter by hero',zh:'按英雄查看',ru:'Выбрать героя',es:'Filtrar por héroe'},
  item: {en:'Key items and Aegis pickups',zh:'关键装备与拿盾时间',ru:'Ключевые предметы и Эгида',es:'Objetos clave y Égida'},
  aegis: {en:'Picked up Aegis',zh:'拿盾',ru:'Подобрал Эгиду',es:'Recogió la Égida'},
  noLog: {en:'No timings recorded for this hero.',zh:'战报里没有这个英雄的时间记录。',ru:'Для этого героя нет отметок времени.',es:'No hay tiempos registrados para este héroe.'},
};

export function recordEvents(board: CoachReport, lang: Lang) {
  const valid=(t:number)=>Number.isFinite(t) && t>=0 && (!board.match.duration || t<=board.match.duration);
  return (board.spikes ?? []).flatMap(row=>{
    if (!row) return [];
    const player=board.players.find(p=>p.slot===row.slot);
    if (!player?.hero) return [];
    const info={slot:row.slot,name:player.hero[lang] || player.hero.en};
    const items=(row.items ?? []).flatMap(({time,item})=>valid(time) && item
      ? [{...info,time,description:item[lang] || item.en}] : []);
    const aegis=(row.aegis ?? []).flatMap(({time})=>valid(time)
      ? [{...info,time,description:copy.aegis[lang]}] : []);
    return [...items,...aegis];
  }).sort((a,b)=>a.time-b.time);
}

// For modes with only a public scoreboard. Never run a ranked baseline or
// infer a boss fight, position, save, delivery or death from a purchase.
export function EventRecord({board,lang,hero}:{board:CoachReport; lang:Lang;hero:string|null}) {
  const [slot,setSlot]=useState<number|null>(()=>board.players.find(p=>p.hero?.slug===hero)?.slot ?? null);
  const entries=useMemo(()=>recordEvents(board,lang),[board,lang]);
  const filtered=slot==null ? entries : entries.filter(row=>row.slot===slot);
  const slug=board.players.find(p=>p.slot===slot)?.hero?.slug ?? null;
  return <>
    {entries.length>0 && <section className="ag-event-log">
      <header>
        <h2>{copy.item[lang]}</h2>
        <select value={slot ?? ''} aria-label={copy.filter[lang]} onChange={e=>setSlot(e.target.value==='' ? null : Number(e.target.value))}>
          <option value="">{copy.all[lang]}</option>
          {board.players.filter(p=>p.hero).map(p=><option key={p.slot} value={p.slot}>{p.hero[lang] || p.hero.en}</option>)}
        </select>
      </header>
      {filtered.length>0 ? <ol>{filtered.map(({time,name,description},index)=><li key={index}>
        <time>{fmt(time)}</time><span>{name}</span><strong>{description}</strong>
      </li>)}</ol> : <p>{copy.noLog[lang]}</p>}
    </section>}
    <MatchBoard report={board} hero={slug} lang={lang} replayLead={null} replayLeadIs="net_worth" />
  </>;
}
