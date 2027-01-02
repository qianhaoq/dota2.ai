import React, { useState } from 'react';
import {
  eventIndex, fmt, mapLink, recentDeath, readingAt, selectedEvent,
  type Lang, type Playback, type Shot,
} from './playback';
import { label, mapName } from './replayCopy';
import { InkPortrait } from './InkPortrait';
import './frameComparison.css';

type Pair = [number, number | null];

const words = {
  compare: ['Compare two heroes', '对照两人站位和血量', 'Сравнить героев', 'Comparar dos héroes'],
  first: ['First hero', '第一个英雄', 'Первый герой', 'Primer héroe'],
  second: ['Second hero', '第二个英雄', 'Второй герой', 'Segundo héroe'],
  pick: ['Pick hero', '选英雄', 'Выбрать', 'Elegir'],
  before: ['Back one second', '后退一秒', 'На секунду назад', 'Retroceder un segundo'],
  after: ['Forward one second', '前进一秒', 'На секунду вперёд', 'Avanzar un segundo'],
  follow: ['Follow the action', '跟随当前动作', 'Следить за действием', 'Seguir la acción'],
  distance: ['Distance', '直线距离', 'Расстояние', 'Distancia'],
  units: ['u', '码', 'ед.', 'u.'],
  sec: ['s', '秒', 'с', 's'],
};

function autoPair(b: Playback, shot: Shot): Pair {
  const focus = shot.focus;
  const me = b.heroes.findIndex(u => u.side === 'me');
  if (!shot.inspect) {
    // The map link identifies the same target across a cast and its effect.
    // Respect pauses where the reviewer pinned a clock but no log event.
    const action = mapLink(b, shot) ?? selectedEvent(b, shot);
    if (action && shot.time - action.t <= 1 && action.actor != null && action.target != null &&
      action.actor !== action.target && b.heroes[action.actor] && b.heroes[action.target]) {
      return [action.actor, action.target];
    }
  }
  return me >= 0 && me !== focus ? [me, focus] : [focus, null];
}

/** Measurements use recorded positions, never the interpolated map.
 * Don't compare two lives, a missing sample or an ambiguous multi-body unit. */
function endpoints(b: Playback, seat: number | null, time: number) {
  if (seat == null || !b.heroes[seat]?.singleBody) return null;
  const state = (at: number) => {
    const {sample:p,time:sampled} = readingAt(b, seat, at);
    if (!p || sampled==null || p[2] !== 1 || recentDeath(b, seat, at)) return null;
    const [, , , hp, max] = p;
    const pct = hp != null && max != null && max > 0 && hp >= 0 && Number.isFinite(hp) && Number.isFinite(max)
      ? Math.min(100, Math.round(hp / max * 100)) : null;
    return { x: p[0], y: p[1], pct, sampled };
  };
  const now = state(time);
  const prior=time-1>=b.from ? state(time-1) : null;
  let sameLife = now != null && prior != null;
  for (let j = eventIndex(b.events, time); sameLife && j >= 0 && b.events[j].t >= prior!.sampled; j--) {
    const e = b.events[j];
    if (e.target === seat && (e.kind === 'death' || e.kind === 'revive')) sameLife = false;
  }
  return { now, prior: sameLife ? prior : null };
}

type Endpoint = NonNullable<ReturnType<typeof endpoints>>['now'];
function distance(a?: Endpoint, z?: Endpoint) {
  if (!a || !z || a.sampled!==z.sampled || ![a.x,a.y,z.x,z.y].every(Number.isFinite)) return null;
  return Math.round(Math.hypot(a.x - z.x, a.y - z.y));
}

export function FrameComparison({ b, shot, lang, step, pause }: {
  b: Playback; shot: Shot; lang: Lang; step: (time:number)=>void; pause: ()=>void;
}) {
  const [pin, setPin] = useState<{ pair: Pair; stop: number | null; at?: number } | null>(null);
  const t = (key: keyof typeof words) => words[key][{ en:0, zh:1, ru:2, es:3 }[lang]];
  const say = label(lang);
  // Manual picks persist for the current play. Stepping keeps the same pair
  // even if the next second contains a different cast or clears the chapter.
  const locked = pin && (pin.at == null ? pin.stop === shot.stop : pin.at === shot.time);
  const pair = locked ? pin.pair : autoPair(b, shot);
  const ends = pair.map(seat => endpoints(b, seat, shot.time));
  const value = distance(ends[0]?.now, ends[1]?.now);
  const old = value == null ? null : distance(ends[0]?.prior, ends[1]?.prior);
  const ticks = (k:'now'|'prior') => {
    const times=ends.flatMap(e=>e?.[k] ? [e[k].sampled] : []);
    const at=times[0];
    return at!=null && times.every(t=>t===at) ? fmt(at,!Number.isInteger(at)):null;
  };
  const measure = (n: number) => n.toLocaleString(lang);
  const readout = value == null ? '—' : (old == null ? '' : measure(old) + ' → ') + measure(value) + ' ' + t('units');
  const prior=ticks('prior'), latest=ticks('now');
  const first = prior && latest ? prior + ' → ' : '';
  const shift = (delta: number) => {
    const at = (Math.floor(shot.time * 10 + .00001) + delta * 10) / 10;
    if (at < b.from || at > b.to) return;
    if (pair[1] != null) setPin({ pair, stop: shot.stop, at });
    step(at);
  };
  function hero(slot: 0 | 1) {
    const i = pair[slot], other = pair[slot === 1 ? 0 : 1];
    const unit = i == null ? null : b.heroes[i];
    const name = unit ? mapName(b, unit.hero, lang) : t('pick');
    const hp = ends[slot]?.now?.pct, oldHp = ends[slot]?.prior?.pct;
    const transition = i == null ? null : recentDeath(b, i, shot.time);
    const status = !unit ? '' : hp != null ? <>{oldHp != null && oldHp !== hp && <span className="rd-old-hp">{oldHp}→</span>}{hp}%</> :
      transition?.kind === 'revive' ? say('revive') :
        transition?.kind === 'death' || (i != null && ends[slot] && readingAt(b, i, shot.time).sample?.[2] === 0) ? say('fallen') : '—';
    return <div className="rd-compare-hero" data-side={unit?.side}>
      {unit && <InkPortrait hero={unit.hero} width={40} height={40}/>}
      <span>{name}</span>
      <small>{hp != null ? <><span className="rd-heading-hidden">HP </span>{status}</> : status}</small>
      <i aria-hidden="true">{hp != null && <i style={{width:hp+'%'}}/>}</i>
      <select aria-label={t(slot === 0 ? 'first' : 'second')} value={i ?? ''}
        onFocus={()=>{if(shot.playing) pause();}}
        onChange={e=>{
          const next = Number(e.currentTarget.value);
          setPin({pair: slot === 0 ? [next,other] : [pair[0],next], stop:shot.stop});
        }}>
        {i == null && <option disabled value="">{t('pick')}</option>}
        {b.heroes.map((u,j)=><option key={u.hero} disabled={j===other} value={j}>
          {b.names[u.hero] ?? u.hero} · {say(u.side)}
        </option>)}
      </select>
    </div>;
  }
  const numbers = <>
    <small>{first}{latest??'—'}{locked && <i aria-hidden="true">↺</i>}</small>
    <strong><span className="rd-heading-hidden">{t('distance')} </span>{readout}</strong>
  </>;
  return <div className="rd-compare-box"><div className="rd-compare" role="group" aria-label={t('compare')}>
    <button type="button" data-local-play="" aria-label={t('before')} disabled={shot.time - 1 < b.from}
      onClick={()=>shift(-1)}>−1 {t('sec')}</button>
    {hero(0)}
    {locked ? <button type="button" className="rd-compare-stamp" aria-label={t('follow')}
      title={t('follow')} onClick={()=>setPin(null)}>{numbers}</button> :
      <div className="rd-compare-stamp" title={t('distance')}>{numbers}</div>}
    {hero(1)}
    <button type="button" data-local-play="" aria-label={t('after')} disabled={shot.time + 1 > b.to}
      onClick={()=>shift(1)}>+1 {t('sec')}</button>
  </div></div>;
}
