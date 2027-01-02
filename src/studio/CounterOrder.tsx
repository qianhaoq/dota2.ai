import React, {useState} from 'react';
import {ChevronLeft, ChevronRight} from '../coach/Icons';
import {answerText} from './answerCopy';
import {beforeKill, lastReadings} from './beforeKill';
import {Face, Item, Skill} from './MatchItems';
import {fmt, type Lang, type Playback, type ReplayEvent} from './playback';
import {eventText} from './replayCopy';

export type OrderPick={rows:ReplayEvent[]; at:ReplayEvent};
type PickProps={lang:Lang; pick:(step:OrderPick)=>void};

type View={b:Playback; lang:Lang; jump:(at:number)=>void};

function Readings({b,lang,death,jump}:View & {death:ReplayEvent}) {
  const samples=lastReadings(b,death);
  if (!samples) return null;
  const t=answerText(lang);
  return <table className="cc-readings">
    <caption>{t('readings')}</caption>
    <thead><tr>
      <th scope="col">HP</th>
      {samples.map(s=><th key={s.at} scope="col">
        <button type="button" data-local-play="" disabled={!s.own && !s.other && s.distance==null}
          onClick={()=>jump(s.at)}>{fmt(s.at)}</button>
      </th>)}
    </tr></thead>
    <tbody>
      {(['own','other'] as const).map(key=>{
        const hero=b.heroes[key==='own'?death.target!:death.actor!].hero;
        return <tr key={key} data-seat={key}>
          <th scope="row"><span className="tb-face"><Face hero={hero} name={b.names[hero]}/></span></th>
          {samples.map(s=>{
            const r=s[key];
            return <td key={s.at}>{r ? <>{r.hp}<span className="cc-hp"><i style={{width:r.ratio*100+'%'}}/></span></> : '—'}</td>;
          })}
        </tr>;
      })}
      <tr><th scope="row">{t('apart')}</th>{samples.map(s=><td key={s.at}>{s.distance??'—'}</td>)}</tr>
    </tbody>
  </table>;
}

export function CounterOrder({b,lang,deaths,pick,jump}:View & PickProps & {deaths:ReplayEvent[]}) {
  const [expanded,setExpanded]=useState(false);
  const [choice,choose]=useState<ReplayEvent>();
  const groups=deaths.flatMap(d=>{
    const rows=beforeKill(b,d);
    return rows?[{death:d,rows}]:[];
  });
  const group=groups.find(g=>g.death===choice)??groups.at(-1);
  if (!group) return null;
  const {death,rows}=group,t=answerText(lang);
  return <details className="cc-order" onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary>{t('lastFive')}</summary>
    {expanded && <div className="cc-compare">
    <div>
    {groups.length>1 && <label>{t('death')}
      <select value={death.ref} onChange={e=>choose(groups.find(g=>g.death.ref===e.target.value)?.death)}>
        {groups.map(({death:d})=><option key={d.ref} value={d.ref}>{fmt(d.t,true)}</option>)}
      </select>
    </label>}
    <Readings b={b} lang={lang} death={death} jump={jump}/>
    <small>{t('actions')}</small>
    </div>
    <ol key={death.ref}>
      {rows.map(e=>{
        const actor=b.heroes[e.actor!],who=b.names[actor.hero],label=eventText(b,e,lang);
        const what=e.key && b.names[e.key];
        return <li key={e.ref}>
          <button type="button" data-local-play="" data-step={e.ref} data-own={actor.side==='me'||undefined}
            aria-label={fmt(e.t,true)+' '+label} onClick={()=>pick({rows,at:e})}>
            <time>{fmt(e.t,true)}</time>
            <span className="tb-face"><Face hero={actor.hero} name={who}/></span>
            {e.kind==='death'?<b aria-hidden="true">×</b>:e.kind==='cast'?
              <Skill id={e.key!} name={what!}/>:<Item id={e.key} name={what!} lang={lang}/>}
            <span>{e.kind==='death'?label:eventText(b,e,lang,{omitCaster:true})}</span>
          </button>
        </li>;
      })}
    </ol>
    </div>}
  </details>;
}

// Only follow the log while the viewer stays at a step they deliberately
// chose. Keep the next action hidden until they advance to its own clock.
export function OrderSteps({lang,pick,order:{rows,at}}:PickProps & {order:OrderPick}) {
  const i=rows.indexOf(at),t=answerText(lang);
  if (i<0) return null;
  return <div className="cc-stepper" role="group" aria-label={t('lastFive')}>
    <button type="button" disabled={i===0} aria-label={t('previous')} onClick={()=>pick({rows,at:rows[i-1]})}>
      <ChevronLeft size={16}/><span>{t('previous')}</span>
    </button>
    <span aria-live="polite">{t('lastFive')} · {i+1}/{rows.length}</span>
    <button type="button" disabled={i===rows.length-1} aria-label={t('following')} onClick={()=>pick({rows,at:rows[i+1]})}>
      <span>{t('following')}</span><ChevronRight size={16}/>
    </button>
  </div>;
}
