import React, {useMemo, useState} from 'react';
import type { DeepReview } from '../agent/api';
import { heroRenderPath } from '../agent/dotaAssets';
import { ArrowUpRight } from '../coach/Icons';
import { fmt, type Lang, type Playback, type ReplayEvent, type Stop } from './playback';
import { label, mapName } from './replayCopy';
import { roleJob, type Pick } from './director';
import './roles.css';

type Choice = {time:number;text:string} & ({event:ReplayEvent}|{stop:number});
type Reading = {hero:string;enemy:boolean;job:string;choices:Choice[]};

// Keep familiar short names on the five-across rails. The selected
// heading, button title and accessible name always carry the full name.
const shortNames:Record<string,[string,string]>={
  beastmaster:['Beast','Бист'], phantom_assassin:['PA','ПА'], skywrath_mage:['Sky','Скай'],
  venomancer:['Veno','Веник'], necrolyte:['Necro','Некр'], dark_willow:['Willow','Фея'],
  undying:['Undying','Зомби'], sven:['Sven','Свен'], axe:['Axe','Акс'], mirana:['Mirana','Мирана'],
};
function seatName(b:Playback,hero:string,lang:Lang) {
  if (lang==='zh') return mapName(b,hero,lang);
  return shortNames[hero]?.[lang==='ru'?1:0] ?? b.names[hero];
}

/** Don't infer a person's task from kills, position or their hero. A review
 * offers only its author's jobs and explicitly paired, verified choices.
 * An edited teaching match is displayed separately, with its own log links. */
export function readings(b:Playback,review:DeepReview|null,picks:Pick[],stops:Stop[]) {
  const edited=b.editedRoles?.length ? b.editedRoles : undefined;
  const seats:Reading[]=[];
  const events=edited && new Map(b.events.map(e=>[e.ref,e]));
  for (const {hero,side} of b.heroes) {
    const note=edited?.find(r=>r.hero===hero);
    const job=edited ? note?.job : roleJob(review,hero);
    if (!job) continue;
    const choices:Choice[]=[];
    if (note) {
      for (const play of note.plays) {
        const event=events?.get(play.ref);
        if (event && event.t===play.at) choices.push({time:play.at,text:play.text,event});
      }
      if (!choices.length) continue;
    } else {
      for (const pick of picks) {
        const stop=stops[pick.index];
        if (pick.pair?.includes(hero) && stop?.title) choices.push({time:stop.t,text:stop.title,stop:pick.index});
      }
    }
    seats.push({hero,enemy:side==='enemy',job,choices});
  }
  return seats;
}

type Props={
  board:Playback; review:DeepReview|null; picks:Pick[]; stops:Stop[]; lang:Lang; base:string;
  initial?:string; read:(hero:string,event:ReplayEvent)=>void; visit:(hero:string,i:number)=>void;
};
export function RoleReadings({board:b,review,picks,stops,lang,base,read,visit,initial}:Props) {
  const t=label(lang);
  const seats=useMemo(()=>readings(b,review,picks,stops),[b,review,picks,stops]);
  const [selected,setSelected]=useState(initial ?? b.me);
  const seat=seats.find(x=>x.hero===selected) ?? seats[0];
  if (!seat || !seats.some(s=>s.enemy) || !seats.some(s=>!s.enemy)) return null;
  return <section className="rd-roles" aria-label={t('roles')}>
    <div className="rd-cast">
      <h2>{t('roles')}</h2>
      {([false,true]).map(enemy=><div role="group" key={String(enemy)} data-rival={enemy || undefined}
        aria-label={t(enemy?'theirRoles':'ourRoles')}>
        {seats.filter(s=>s.enemy===enemy).map(s=><button type="button" data-local-play="" key={s.hero}
          title={b.names[s.hero]} aria-label={t('roleFor')+' · '+b.names[s.hero]} aria-pressed={s.hero===seat.hero}
          onClick={()=>setSelected(s.hero)}>
          <img src={base+heroRenderPath(s.hero)} alt="" loading="lazy" width="46" height="46"/>
          <span>{seatName(b,s.hero,lang)}</span>
        </button>)}
      </div>)}
    </div>
    <article data-rival={seat.enemy || undefined} aria-live="polite" aria-atomic="true" key={seat.hero}>
      <header><h3>{b.names[seat.hero]}</h3>
        <span>{t(seat.enemy?'theirRoles':'ourRoles')} · {t(b.editedRoles?.length?'editor':'coachRoles')}</span>
      </header>
      <p>{seat.job}</p>
      {seat.choices.map(x=><button type="button" data-local-play=""
        key={'event' in x?x.event.ref:x.stop}
        onClick={()=>'event' in x?read(seat.hero,x.event):visit(seat.hero,x.stop)}>
        <time>{fmt(x.time,true)}</time><span>{x.text}</span><ArrowUpRight size={15}/>
      </button>)}
    </article>
  </section>;
}
