import React, { useId, useState } from 'react';
import { CirclePlay } from '../coach/Icons';
import { InkPortrait } from './InkPortrait';
import { otherCasts, type Chapter } from './lessonChapters';
import { lessonFrame, type LessonSeat } from './lessonFrame';
import { fmt, type Playback, type ReplayEvent, type Lang } from './playback';
import { eventText, label, mapName, type Label } from './replayCopy';
import './lessonCompare.css';

type Props = {
  b: Playback; c: Chapter; log: ReplayEvent[]; lang: Lang; open: (t:number,ref:string) => void;
};
const copy = {
  en:['How else did you use this spell?', 'This play', 'Another cast', 'Compare with', 'Sample before cast', 'From you', 'Replay'],
  zh:['同一个技能，另一次怎么放的？', '这一波', '另一次施法', '对照英雄', '出手前采样', '距你', '回看'],
  ru:['Как ещё вы применяли это умение?', 'Этот момент', 'Другое применение', 'Сравнить с', 'До применения', 'От вас', 'Смотреть'],
  es:['¿Cómo más usaste esta habilidad?', 'Esta jugada', 'Otro uso', 'Comparar con', 'Antes de usarla', 'Distancia a ti', 'Ver'],
};
const comparison = {
  en:['Each cast’s target','Target','Position','No hero target recorded','Choose a hero to compare positions only.'],
  zh:['按各次施法目标','目标','站位对照','未记录英雄目标','自选英雄仅用于对照站位。'],
  ru:['Цель каждого применения','Цель','Позиция','Цель-герой не указана','Выбор героя нужен только для сравнения позиций.'],
  es:['Objetivo de cada uso','Objetivo','Posición','Sin héroe objetivo registrado','Elige un héroe solo para comparar posiciones.'],
};

/** Prefer the nearest other use on the same recorded hero. An absent target
 * never identifies a hero. A manual selection compares positions only. */
export function LessonCompare({b,c,log,lang,open}:Props) {
  const [left,setLeft] = useState('');
  const [right,setRight] = useState('');
  const [focus,setFocus] = useState('');
  const hintId = useId();
  const me = b.heroes.findIndex(h => h.side === 'me');
  const outside = otherCasts(b,c,log);
  if (!outside.length) return null;
  const keys = new Set(outside.map(e => e.key));
  const inside = log.filter(e => e.actor === me && e.kind === 'cast' && keys.has(e.key));
  const first = inside.find(e => e.ref === left) ?? inside.find(e => e.ref === c.ref) ?? inside[0];
  if (!first) return null;
  const others = outside.filter(e => e.key === first.key);
  const same = first.target != null ? others.filter(e => e.target === first.target) : [];
  const second = others.find(e => e.ref === right) ?? (same.length ? same : others)
    .reduce((a,z) => Math.abs(a.t - first.t) <= Math.abs(z.t - first.t) ? a : z);
  // Position data are sampled at 1 Hz. Show the actual clock beside each
  // sample and never replace a missing sample with one after the cast.
  const frames = [first, second].map(e => lessonFrame(b, e.t - 1));
  const peers = b.heroes.flatMap((h,i) => i !== me && h.singleBody ? [i] : []);
  const pinned = peers.find(i => b.heroes[i].hero === focus);
  const t = label(lang);
  const [heading,here,there,compare,sample,distance,replay] = copy[lang];
  const [auto,target,position,unknown,hint] = comparison[lang];
  const name = (e:ReplayEvent) => eventText(b,e,lang,{omitCaster:true});
  const status = (s:LessonSeat) => {
    const pct = s.hp != null && s.maxHp ? Math.min(100, Math.round(s.hp / s.maxHp * 100)) : null;
    return <div className="lc-unit" data-enemy={s.side === 'enemy' || undefined}>
      <span><InkPortrait hero={s.hero} width={25} height={25}/>{s.index === me ? t('me') : mapName(b,s.hero,lang)}</span>
      {s.alive === false ? t('fallen') : <>
        <small>HP {pct == null ? '—' : pct+'%'} · MP {s.mana ?? '—'}</small>
        {pct != null && <i aria-hidden="true"><i style={{width:pct+'%'}}/></i>}
        {s.controls?.map(k => <small key={k}>{t(k as Label)}</small>)}
      </>}
    </div>;
  };
  return <details className="lesson-compare">
    <summary>{heading}</summary>
    {peers.length > 0 && <>
      <label>{compare}
        <select aria-describedby={hintId} value={pinned ?? ''}
          onChange={e => setFocus(e.target.value === '' ? '' : b.heroes[Number(e.target.value)].hero)}>
          <option value="">{first.target == null && second.target == null ? unknown : auto}</option>
          {peers.map(i => <option key={i} value={i}>{t(b.heroes[i].side)} · {b.names[b.heroes[i].hero]}</option>)}
        </select>
      </label>
      <small id={hintId} className="lc-hint">{hint}</small>
    </>}
    <div className="lc-duo">
      {[first,second].map((cast,i) => {
        const picks = i ? others : inside;
        const peer = pinned ?? (cast.target != null && peers.includes(cast.target) ? cast.target : undefined);
        const frame = frames[i], hero = peer == null ? undefined : frame[peer];
        const caption = i ? there : here;
        const who = pinned ?? cast.target;
        const observed = who == null ? null : b.names[b.heroes[who]?.hero];
        return <section key={i} aria-label={caption}>
          <label>{caption}
            {picks.length === 1 ? <time>{fmt(cast.t,true)}</time> :
              <select value={cast.ref} onChange={e => {
                if (i) setRight(e.target.value);
                else { setLeft(e.target.value); setRight(''); }
              }}>
                {picks.map(row => <option key={row.ref} value={row.ref}>{fmt(row.t,true)} · {name(row)}</option>)}
              </select>}
          </label>
          <div className="lc-title">
            <strong>{pinned == null ? b.names[cast.key ?? ''] ?? t('cast') : name(cast)}</strong>
            <small>{observed ? (pinned == null ? target : position)+' · '+observed : unknown}</small>
          </div>
          {frame[me] && <>
            <small>{sample} <time>{frame[me].at==null?'—':fmt(frame[me].at,frame[me].at%1!==0)}</time></small>
            {status(frame[me])}
            <div className="lc-gap">{distance} <b>{hero?.distance?.toLocaleString(lang) ?? '—'}</b></div>
            {hero && status(hero)}
          </>}
          <button type="button" data-local-play="" onClick={() => open(cast.t, cast.ref)}>
            <CirclePlay size={16}/>{replay} {fmt(cast.t,true)}
          </button>
        </section>;
      })}
    </div>
  </details>;
}
