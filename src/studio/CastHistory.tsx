import React, { useState } from 'react';
import { Face, Skill } from './MatchItems';
import { eventText } from './replayCopy';
import { timeText, type Seat, type Jump } from './tenData';
import { loggedSpells } from './loggedSpells';

export type OpenAudit=(ref:string,name:string)=>void;

export function CastHistory({row,jump,openAudit}:{row:Seat;jump:Jump;openAudit?:OpenAudit}) {
  const {game:b,i,txt:t}=row;
  const [key,select]=useState<string>();
  if (!b || b.heroes[i]?.hero!==row.key) return null;
  const groups=loggedSpells(b,i);
  if (!groups.length)return null;
  const chosen=groups.find(g=>g.key===key);
  const span=Math.max(1,b.to-b.from);
  return <section className="tb-casts" aria-label={t('recordedCasts')}>
    <div className="tb-sub"><strong>{t('recordedCasts')}</strong>
      <small>{timeText(b.from)} – {timeText(b.to)}</small></div>
    {groups.map(g=><React.Fragment key={g.key}>
      <button type="button" className="tb-spell" data-ability={g.key} aria-expanded={chosen===g}
        aria-label={g.name+' · '+g.events.length} onClick={()=>select(chosen===g?undefined:g.key)}>
        <Skill id={g.key} name={g.name} ultimate={g.ultimate}/>
        <span>{g.name}</span>
        <svg viewBox="0 0 400 16" preserveAspectRatio="none" aria-hidden="true">
          <path d="M0 8H400" stroke="currentColor" opacity=".25"/>
          {g.events.map(e=><path key={e.ref} d={'M'+400*(e.t-b.from)/span+' 1v14'}
            stroke="currentColor" vectorEffect="non-scaling-stroke" strokeWidth="1.5"/>)}
        </svg>
        <b>{g.events.length}</b>
        <i aria-hidden="true">{chosen===g?'−':'+'}</i>
      </button>
      {chosen===g&&<div className="tb-cast-body">
        <div className="tb-instants">{g.events.map(e=>{
          const target=e.target==null?null:b.heroes[e.target]?.hero;
          const label=timeText(e.t,true)+' · '+eventText(b,e,row.lang);
          return <button type="button" key={e.ref} title={label} aria-label={label} data-ref={e.ref}
            onClick={()=>jump(row.key,e.t,e)}>
            <time>▶ {timeText(e.t,true)}</time>
            {target&&<span aria-hidden="true" className="tb-face"><Face hero={target} name={b.names[target]??target}/></span>}
          </button>;
        })}</div>
        {g.audit && openAudit && <button type="button" className="tb-audit"
          onClick={()=>openAudit(g.audit!,row.name+' · '+g.name+' · '+t('spellAudit'))}>{t('spellAudit')} ↗</button>}
      </div>}
    </React.Fragment>)}
  </section>;
}
