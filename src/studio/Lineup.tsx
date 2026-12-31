import React,{useState} from 'react';
import type {DeepReview} from '../agent/api';
import {heroRenderPath} from '../agent/dotaAssets';
import {CoachProse} from '../coach/CoachProse';
import {X} from '../coach/Icons';
import {roleJob} from './director';
import {activeControl, cooldownAt, distanceFromPlayer, fmt, healthRatio, recentDeath, sampleAt, type Lang, type Playback, type Shot} from './playback';
import {label, mapName, type Label} from './replayCopy';

/** Give the player a testable read of both sides at a shared sample.
 * No "can join" badge. Off cooldown does not prove mana, range or input. */
export function seatFacts(b:Playback,i:number,time:number,lang:Lang,origin?:string) {
  const t=label(lang), u=b.heroes[i];
  const transition=recentDeath(b,i,time);
  const s=sampleAt(b,i,time);
  if (!u.singleBody) return [t('unknown')];
  if (transition) return [t(transition.kind==='death'?'fallen':'revive')];
  if (s?.[2]===0) return [t('fallen')];
  if (!s || s[2]!==1) return [t('unknown')];
  const health=healthRatio(b,i,time);
  const distance=distanceFromPlayer(b,i,time);
  const state:string[]=[];
  if (s[6]!=null) state.push(t('level').replace('{n}',String(s[6])));
  if (health!=null) state.push(Math.round(health*100)+'% HP');
  if (s[5]!=null) state.push(s[5]+' MP');
  if (distance!=null) {
    const format=origin ? t('fromHero').replace('{hero}',origin) : t('fromMe');
    state.push(format.replace('{n}',distance.toLocaleString(lang)));
  }
  for (const flag of activeControl(u,time) ?? []) {
    const name=t(flag as Label);
    if (name) state.push(name);
  }
  for (const spell of u.abilities ?? []) {
    if (!spell.ultimate || !b.names[spell.key] || !spell.levels.some(([at,n])=>at<=time && n>0)) continue;
    const cd=cooldownAt(spell.cd,time);
    // Only describe a cooldown seen to run by this frame. An empty
    // timer list can also belong to a passive without a cooldown.
    if (!cd || !spell.cd?.some(([a])=>a<=time)) continue;
    const value=cd.cooling ? t('cd')+(cd.seconds==null?'':' '+cd.seconds+'s') : t('offCd');
    state.push(b.names[spell.key]+' '+value);
  }
  return state.length ? state : [t('unknown')];
}

type Props={
  b:Playback; shot:Shot; lang:Lang; review:DeepReview|null; base:string; spectator?:boolean;
  inspect:(i:number)=>void; jump:(at:number)=>void; close:()=>void;
};

export function Lineup({b,shot,lang,review,base,spectator,inspect,jump,close}:Props) {
  const origin=spectator ? mapName(b,b.me,lang) : undefined;
  const t=label(lang), d=review?.draft_blueprint;
  const plan=d?.win_condition || review?.game_plan?.why;
  const [jobs,setJobs]=useState(false);
  const prose=(s:string)=><CoachProse text={s} lang={lang} onJumpTime={jump}/>;
  const hasJobs=d && b.heroes.some(u=>roleJob(review,u.hero));
  return <section className="rd-lineup" aria-label={t('lineup')}>
    <header>
      <strong><time>{fmt(shot.time,true)}</time></strong>
      <div>
        {hasJobs ? <>
          <button type="button" aria-pressed={!jobs} onClick={()=>setJobs(false)}>{t('now')}</button>
          <button type="button" aria-pressed={jobs} onClick={()=>setJobs(true)}>{t('jobs')}</button>
        </> : t('now')}
      </div>
      <button type="button" aria-label={t('close')} onClick={close}><X size={17}/></button>
    </header>
    {plan && jobs && <aside>{prose(plan)}</aside>}
    {(['ally','enemy'] as const).map(side=><div key={side}>
      <strong>{t(side)}</strong>
      {b.heroes.map((u,i)=>{
        if ((u.side==='enemy')!==(side==='enemy')) return null;
        const info=jobs ? roleJob(review,u.hero) || t('noJob') : seatFacts(b,i,shot.time,lang,origin).join(' · ');
        return <button type="button" key={u.hero} aria-pressed={i===shot.focus}
          aria-label={b.names[u.hero]} aria-description={info} onClick={()=>inspect(i)}>
          <img alt="" src={base + heroRenderPath(u.hero)}/>
          <span>{b.names[u.hero]}{u.side==='me' && <em>{t(spectator?'reviewSeat':'me')}</em>}<small>{info}</small></span>
        </button>;
      })}
    </div>)}
    {!jobs && <aside>{t('sample')} · {fmt(Math.floor(shot.time))} · {t('sampleLimit')}</aside>}
    {d && (d.our_strengths || d.our_weaknesses || d.teamfight_steps?.length) ? <details>
      <summary>{t('matchPlan')}</summary>
      <dl>
        {d.our_strengths && <div><dt>{t('strength')}</dt><dd>{prose(d.our_strengths)}</dd></div>}
        {d.our_weaknesses && <div><dt>{t('threat')}</dt><dd>{prose(d.our_weaknesses)}</dd></div>}
        {!jobs && plan && <div><dt>{t('read')}</dt><dd>{prose(plan)}</dd></div>}
      </dl>
      {!!d.teamfight_steps?.length && <ol>{d.teamfight_steps.map((step,n)=><li key={n}>{prose(step)}</li>)}</ol>}
    </details> : !jobs && plan && <aside>{prose(plan)}</aside>}
  </section>;
}
