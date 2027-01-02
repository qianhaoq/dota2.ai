import React, { useEffect, useId, useState } from 'react';
import { LimitedRead, useEvidenceRetry } from './PlaybackRetry';
import { fetchEvidence } from '../agent/api';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { CLOCK_ONLY, fmt, type Playback, type ReplayEvent, type Lang } from './playback';
import { CounterOrder, type OrderPick } from './CounterOrder';
import { CounterExample } from './CounterExample';
import { Face, Item } from './MatchItems';
import { attackAnswers, type Defense, type Matchup } from './attackAnswers';
import { answerText, explainItem } from './answerCopy';
import './counterItems.css';

type Props={board:Playback;lang:Lang;death?:ReplayEvent;onTime:(t:number,ref:string)=>void;onStep:(step:OrderPick)=>void};
export function CounterItems(props:Props) {
  const {board:b,lang,death}=props;
  const surface=useDota2AiRuntime().surface;
  if (surface==='dsh' || b.study || b.films?.length || b.local ||
      (death && (death.kind!=='death' || death.target==null || b.heroes[death.target]?.side!=='me'))) return null;
  return <FromEvidence key={[b.match_id,b.me,lang,death?.ref].join('/')} {...props}/>;
}

function FromEvidence({board:b,lang,death,onTime,onStep}:Props) {
  const [sheet,setSheet]=useState<{source:Playback;rows:Matchup[]}>();
  const [selected,select]=useState<string>();
  const [item,show]=useState<Defense>();
  const panel=useId();
  const {attempt,until,failed,retry}=useEvidenceRetry();
  useEffect(()=>{
    let current=true;
    fetchEvidence(b.match_id,b.me,lang,'build:'+b.me,{snapshot:'live'}).then(data=>{
      if (current) setSheet({source:b,rows:attackAnswers(b,data)});
    }).catch(error=>{if(current)failed(error);});
    return ()=>{current=false;};
  },[b,lang,attempt,failed]);
  if(until!==undefined) return <LimitedRead lang={lang} topic="counterRead" until={until} retry={retry}/>;
  const rows=sheet?.source===b ? sheet.rows : null;
  const row=death ? rows?.find(r=>r.options[0].windows.some(w=>w.death===death)) :
    rows?.find(r=>r.enemy===selected)??rows?.[0];
  if (!rows || !row) return null;
  const t=answerText(lang);
  const active=row.options.find(a=>a.id===item);
  const held=row.options.find(a=>a.first!=null);
  const before=held && !held.windows.some(w=>w.death.t===held.first)
    ? held.windows.filter(w=>w.death.t<held.first!).length : undefined;
  const same=active && row.milestones.find(i=>i.gold===active.gold && i.id!==active.id);
  const seen=active?.windows.filter(w=>!death || death===w.death)??[];
  const casts=seen.filter(w=>w.cast!=null);
  const cooling=seen.filter(w=>w.cooling!==undefined);
  const link=(e:ReplayEvent,label:string)=><button type="button" key={e.ref} data-local-play="" data-proof={e.ref}
    aria-label={label+' '+fmt(e.t,true)} onClick={()=>onTime(e.t,e.ref)}><time>{fmt(e.t,true)}</time></button>;
  const name=b.names[row.enemy];
  const arrival=held && held.first!=null && <button type="button" className="cc-arrival"
    aria-label={t('held')+' '+held.name+' '+fmt(held.first,true)} onClick={()=>onTime(held.first!,CLOCK_ONLY)}>
    <Item id={held.id} name={held.name} lang={lang}/><time>{fmt(held.first)}</time>
  </button>;
  return <section className="cc-answers" aria-label={t('options')+' · '+name} data-frame={!!death||undefined}>
    <div className="cc-line">
      <div className="cc-them">
        <span>{t('options')}</span>
        <span className="tb-face"><Face hero={row.enemy} name={name}/></span>
        {rows.length>1 && !death?<select aria-label={t('choose')} value={row.enemy} onChange={e=>{
          select(e.target.value);show(undefined);
        }}>{rows.map(r=><option value={r.enemy} key={r.enemy}>{b.names[r.enemy]}</option>)}</select>:<strong>{name}</strong>}
      </div>
      {!death && <div className="cc-count">{t('deaths')} <b>{row.count}</b> {t('times')}
        {held && !!before && <span> · {t('before',t(held.id),before)}</span>}
      </div>}
      {!death && held && held.first!=null && !!before && row.count<=10 &&
        <div className="cc-sequence">
          {held.windows.map(({death:d},i)=><React.Fragment key={d.ref}>
            {i===before && arrival}
            <button type="button" title={t('death')+' '+fmt(d.t,true)} aria-label={t('death')+' '+fmt(d.t,true)}
              onClick={()=>onTime(d.t,d.ref)}><span aria-hidden="true">×</span></button>
          </React.Fragment>)}
          {before===row.count && arrival}
        </div>}
      <div className="cc-picks">
        {row.options.map(a=><button type="button" key={a.id} data-defense={a.id}
          aria-expanded={a===active} aria-controls={panel}
          onClick={()=>show(a===active?undefined:a.id)}>
          <Item id={a.id} name={a.name} lang={lang}/>
          <span><b>{t(a.id)}</b>
          <small>{t(a.id==='ghost'?'self':a.id==='cyclone'?a.dispel?'strip':'wait':'disarm')}</small></span>
        </button>)}
      </div>
    </div>
    <div id={panel} className="cc-detail" hidden={!active}>
      {active && <>
        <div className="cc-terms">
          <strong>{active.name}</strong>
          {active.gold!=null && <span>{active.gold} {t('gold')}</span>}
          {active.duration!=null && <span>{t('base')} {active.duration} s</span>}
          <small>{row.patch}</small>
        </div>
        <p>{explainItem(active,lang)}</p>
        {!death && <CounterExample key={row.enemy} board={b} lang={lang} enemy={row.enemy}
          patch={row.patch} item={active.id}/>}
        {!death && row.milestones.length>0 && <details key={'prices/'+row.enemy+'/'+active.id} className="cc-prices">
          <summary>{t('compare')}{same && <> · {t('same',same.name)}</>}</summary>
          <table>
            <caption>{t('detail',name)}</caption>
            <thead><tr>
              <th scope="col">{t('item')}</th><th scope="col">{t('fullCost')}</th>
              <th scope="col">{t('arrival')}</th><th scope="col">{t('prior')}</th>
            </tr></thead>
            <tbody>{row.milestones.map(i=><tr key={i.id} data-peer={i.id!==active.id && i.gold===active.gold || undefined}>
              <th scope="row"><span><Item id={i.id} name={i.name} lang={lang}/>{i.name}</span></th>
              <td>{i.gold}</td>
              <td><button type="button" data-local-play="" aria-label={i.name+' · '+t('held')+' '+fmt(i.at,true)}
                onClick={()=>onTime(i.at,CLOCK_ONLY)}>{fmt(i.at,true)}</button></td>
              <td>{i.before}</td>
            </tr>)}</tbody>
          </table>
        </details>}
        <CounterOrder key={'order/'+row.enemy+'/'+active.id} b={b} lang={lang} deaths={seen.map(w=>w.death)}
          jump={at=>onTime(at,CLOCK_ONLY)} pick={onStep}/>
        {active.dispel && !!casts.length && <>
          <div className="cc-times">
            <b>{active.dispel}</b><span>{t('window')} {casts.length}/{seen.length}</span>
            <span>· {t('last')}</span>
          </div>
          <div className="cc-pairs">{casts.map(w=><div className="cc-times" key={w.death.ref}>
            {link(w.cast!,active.dispel!)} → {link(w.death,t('death'))}
          </div>)}</div>
        </>}
        {active.first!=null && (!death || active.first<=death.t) && <div className="cc-times">
          <b>{t('held')}</b>
          <button type="button" data-local-play="" onClick={()=>onTime(active.first!,CLOCK_ONLY)}>
            <time>{fmt(active.first,true)}</time></button>
          {!death && active.uses.length>0 && <><span>{t('used')}</span>{active.uses.map(e=>link(e,t('used')))}</>}
        </div>}
        {cooling.map(w=><div className="cc-times cc-cd" key={w.death.ref}>
          {w.prior && <>{t('used')} {link(w.prior,t('used'))} → </>}
          {link(w.death,t('death'))}<b>{t('cooling')}{w.cooling!=null?' · '+w.cooling+' s':''}</b>
        </div>)}
        {!death && seen.length>casts.length && <div className="cc-times">
          <b>{t('death')}</b>{seen.filter(w=>!w.cast).map(w=>link(w.death,t('death')))}
        </div>}
      </>}
    </div>
  </section>;
}
