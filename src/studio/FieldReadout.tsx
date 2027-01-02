import React, { useMemo, useState } from 'react';
import { Face, Item, LiveItems, Skill } from './MatchItems';
import { fmt, healthRatio, readingAt, type Lang, type Playback, type Shot } from './playback';
import { eventText, label, mapName } from './replayCopy';
import { castCue, followUp, priorPlayers, sceneStep } from './sceneFacts';
import { ten, val } from './tenCopy';
import { frontsAt, laneCount, lanes, farmNear } from './waves';
import { elapsedDamage } from './tenData';
import './field.css';

type Frame={b:Playback;s:Shot;lang:Lang};
export function PriorReadout({b,s,lang}:Frame) {
  const frame=priorPlayers(b,s.focus,s.time), txt=ten(lang);
  if(!frame) return null;
  const name=(i:number)=>mapName(b,b.heroes[i].hero,lang);
  return <div className="rf-prior">
    <small>{txt('measuredFrom')} {name(s.focus)} <time>{fmt(frame.time,true)}</time></small>
    {frame.rows.map((p,index)=>p && <div key={index} data-enemy={b.heroes[p.i].side==='enemy'||undefined}>
      <Face hero={b.heroes[p.i].hero} name={b.names[b.heroes[p.i].hero]}/>
      <div><small>{txt(p.rival?'rivalSide':'ownSide')}</small><b>{name(p.i)}</b></div>
      <span title={txt('healthNow')}>{p.health!=null?<>{Math.round(p.health*100)}%
        <i style={{width:p.health*100+'%'}}/></>:'—'}</span>
      <strong>{val(p.distance)} <small>{txt('units')}</small></strong>
    </div>)}
  </div>;
}

export function PlayBeats({b,s,lang,patch,toggle}:Frame & {patch:(change:Partial<Shot>)=>void;toggle:()=>void}) {
  if (s.frameAt==null || s.inspect || s.mode==='video' || s.overview) return null;
  const txt=ten(lang), at=s.frameAt;
  return <div className="rf-beats">
    {([-1,0,1] as const).map((n)=>{
      const step=sceneStep(b,s,n);
      if(step?.time==null || (n!==0 && step.time===at)) return null;
      const armed=n===-1 && s.pauseOn===at && s.time<at && !s.playing;
      const selected=(n===0 && s.time===at)||(n===-1 && s.time<at)||(n===1 && s.time>at);
      return <button key={n} type="button" data-local-play="" aria-pressed={selected} onClick={()=>armed?toggle():patch(step)}>
        <span>{armed?'▶ '+txt('stopHere'):txt(n===-1?'prior':n===1?'response':'moment')}</span>
        <time>{fmt(armed?at:step.time,true)}</time>
      </button>;
    })}
  </div>;
}

export function FieldCast({b,s,lang,measure}:Frame & {measure?:(ref?:string)=>void}) {
  const cue=castCue(b,s);
  if (!cue?.key || cue.actor==null || !b.heroes[cue.actor]) return null;
  const name=b.names[cue.key]||cue.key.replaceAll('_',' ');
  const near=measure ? followUp(b,s) : null;
  const txt=ten(lang);
  const unit=(i:number)=>mapName(b,b.heroes[i].hero,lang);
  const caption=near?[txt(near.active?'closeShot':'wideShot'),fmt(near.time,true),
    txt('assistSample').replace('{ally}',unit(near.ally)).replace('{anchor}',unit(near.anchor)),
    val(near.distance),txt('units')].join(' '):'';
  return <><div className="rf-command" title={eventText(b,cue,lang)} data-ref={cue.ref}>
    {cue.kind==='item'?<Item id={cue.key} name={name} lang={lang}/>:<Skill id={cue.key} name={name}/>}
    <span><b>{name}</b>
    <small>{mapName(b,b.heroes[cue.actor].hero,lang)}
      {cue.target!=null && b.heroes[cue.target] && cue.actor!==cue.target?' → '+mapName(b,b.heroes[cue.target].hero,lang):''}
    </small></span>
  </div>
    {near && <button className="rf-widen" type="button" aria-pressed={near.active} title={caption} aria-label={caption}
      onClick={()=>measure?.(near.active?undefined:near.ref)}>
      <Face hero={b.heroes[near.ally].hero} name={b.names[b.heroes[near.ally].hero]}/>
      <span><b>{txt(near.active?'closeShot':'wideShot')} {near.active?'↙':'↗'}</b>
        <small>{unit(near.ally)} ↔ {unit(near.anchor)}　{val(near.distance)}</small>
        {near.active && <small>{txt('sample')} {fmt(near.time,true)}</small>}
      </span>
    </button>}
  </>;
}

const kinds={l:'laneHit',d:'denyHit',n:'neutralHit',u:'unclearHit'} as const;

export function WaveStrip({b,s,lang,onToggle,seek}:Frame & {onToggle:()=>void;seek:(at:number)=>void}) {
  const t=ten(lang);
  if(s.mode==='video'||!b.fronts&&!b.farm)return null;
  const wave=frontsAt(b,s.time);
  const hits=farmNear(b.farm,s.time,s.focus);
  const shown=s.waves!==false;
  return <div className="rf-economy">
    {b.fronts && <button className="rf-waves" type="button" title={t('waveHint')} onClick={onToggle} aria-pressed={shown}>
      <span><svg width="14" height="12" viewBox="0 0 14 12" aria-hidden="true">
        <path d="M1 6L7 1L13 6M1 11L7 6L13 11" fill="none" stroke="currentColor" strokeWidth="1.75"/>
      </svg>{t('waveKey')}</span>
      {lanes.map((lane,i)=><span key={lane}>{t(lane)}
        <b>{val(wave?laneCount(wave[i*2]):null)}</b>/<b>{val(wave?laneCount(wave[i*2+1]):null)}</b></span>)}
    </button>}
    <details className="rf-last">
      <summary>{b.farm?t('farmClock'):t('waveKey')}</summary>
      <div>
        {b.fronts && <small>{t('waveHint')}</small>}
        {b.farm && <>
          <b>{mapName(b,b.heroes[s.focus].hero,lang)} · {fmt(Math.max(0,s.time-30),true)} – {fmt(s.time,true)}</b>
          <div>{hits?.map(([at,,k,id])=><button type="button" key={id} data-type={k} onClick={()=>seek(at)}>
            <time>{fmt(at,true)}</time> {t(kinds[k])}</button>)??'—'}</div>
          <small>{t('farmNote')}</small>
        </>}
      </div>
    </details>
  </div>;
}

export function RecentDamage({b,s,lang}:Frame) {
  const [expanded,show]=useState(false);
  const second=Math.floor(s.time);
  const d=useMemo(()=>elapsedDamage(b,s.focus,second),[b,s.focus,second]);
  const t=ten(lang);
  const label=d && fmt(d.from)+' – '+fmt(d.to);
  const hero=(i:number|null)=>i==null?t('rest'):b.names[b.heroes[i]?.hero]??t('unknown');
  return <div className="rf-damage">
    <button type="button" aria-expanded={expanded} onClick={()=>show(x=>!x)} disabled={!d} title={t('damageLog')}>
      <small>{label??t('unknown')}</small>
      <span><span title={t('direct')}>{t('outgoing')} <b>{val(d?.dealt)}</b></span>
      <span title={t('total')}>{t('incoming')} <b>{val(d?.taken)}</b></span></span>
    </button>
    {d && expanded && <div className="rf-sources">
      <div className="rf-heading"><b>{t('from')}</b><time>{label}</time><button type="button" aria-label={t('back')} onClick={()=>show(false)}>×</button></div>
      {d.sources.map(([i,n])=><div key={String(i)}>
        <span>{hero(i)}</span><div><i style={{width:(d.taken?n/d.taken*100:0)+'%'}}/></div><strong>{val(n)}</strong>
      </div>)}
      <footer>{t('total')} <b>{val(d.taken)}</b> · {t('direct')} <b>{val(d.dealt)}</b></footer>
    </div>}
  </div>;
}

function LiveLineup({b,s,lang,select}:Frame & {select:(i:number)=>void}) {
  const t=ten(lang);
  return <section className="rf-loadouts" aria-label={t('allGear')}>
    {([false,true] as const).map(enemy=><div key={String(enemy)} data-enemy={enemy||undefined}>
      <h3>{t(enemy?'rival':'ally')} <time>{fmt(s.time,true)}</time></h3>
      {b.heroes.map((p,i)=>{
        if((p.side==='enemy')!==enemy)return null;
        const name=b.names[p.hero],hp=healthRatio(b,i,s.time);
        return <div key={p.hero} data-current={s.focus===i||undefined}>
          <button type="button" title={name} aria-label={t('focus')+' · '+name} onClick={()=>select(i)}>
            <Face hero={p.hero} name={name}/>
            <span>{mapName(b,p.hero,lang)}{hp!=null && <small>{Math.round(100*hp)}%</small>}</span>
          </button>
          <LiveItems b={b} unit={p} time={s.time} lang={lang} compact/>
        </div>;
      })}
    </div>)}
    {b.heroes.some(p=>!p.slots) && <small>{t('unplaced')}</small>}
  </section>;
}

export function FieldReadout({b,s,lang,select,inspect}:Frame & {select:(i:number)=>void;inspect:(i:number)=>void}) {
  const [all,showAll]=useState(false);
  const t=ten(lang);
  const u=b.heroes[s.focus];
  if (!u || s.mode==='video') return null;
  const name=b.names[u.hero];
  const current=readingAt(b,s.focus,s.time);
  return <div className="rf-live">
    <div className="rf-players">
    <div className="rf-roster" role="group" aria-label={t('focus')}>
      {([false,true] as const).map(enemy=><div key={String(enemy)}>
        {b.heroes.map((p,i)=>{
          if((p.side==='enemy')!==enemy)return null;
          const health=healthRatio(b,i,s.time), dead=readingAt(b,i,s.time).sample?.[2]===0;
          const state=health!=null ? Math.round(health*100)+'%':dead ? label(lang)('death'):t('unknown');
          return <button key={p.hero} type="button" className={p.side} aria-pressed={s.focus===i}
            aria-label={t('focus')+' · '+b.names[p.hero]+' · '+state}
            title={b.names[p.hero]+' · '+state} data-out={dead||undefined} onClick={()=>select(i)}>
            <Face hero={p.hero} name={b.names[p.hero]}/>{health!=null && <i style={{width:health*100+'%'}}/>}
          </button>;
        })}
      </div>)}
    </div>
    <button type="button" className="rf-inventory" aria-label={t('allGear')} title={t('allGear')}
      onClick={()=>showAll(!all)} aria-expanded={all}>
      <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.35" aria-hidden="true">
        <rect x="1.5" y="3" width="15" height="12" rx="1.5"/><path d="M2 9h14M6.5 3v12m5-12v12"/>
      </svg>
      <span>{t('gear')}</span>
    </button>
    </div>
    <div className="rf-stats">
      <button type="button" className="rf-current" title={t('inspect')+' · '+name} onClick={()=>inspect(s.focus)}>
        <strong>{mapName(b,u.hero,lang)}</strong>
        <small>{current.time!=null ? <>
          {!s.playing && Math.abs(s.time-current.time)>=0.05 && <span className="rf-sampled">{t('sample')}</span>}
          <time>{fmt(current.time,true)}</time>
        </>:'—'}</small>
      </button>
      <div title={t('live')+' · '+(u.slots?t('recorded'):t('unplaced'))}>
        <LiveItems b={b} unit={u} time={s.time} lang={lang} compact/>
      </div>
      <RecentDamage b={b} s={s} lang={lang}/>
    </div>
    {all && <LiveLineup b={b} s={s} lang={lang} select={select}/>}
  </div>;
}
