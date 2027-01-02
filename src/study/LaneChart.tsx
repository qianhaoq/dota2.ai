import React, { useState } from 'react';
import { Face } from '../studio/MatchItems';
import type { Lane } from '../studio/LaneCompare';
import { studyName, signed, Trading, Skirmish, PointStrip } from '../studio/StudyProgress';
import { fmt, type Lang } from '../studio/playback';
import { ten, val } from '../studio/tenCopy';
import { words } from './read';
import './study.css';

type Legend= { hero:string; names:Record<string,string> };
export const sources=['creepMoney','neutralMoney','heroMoney','towerMoney','bossMoney','runeMoney','otherMoney'] as const;
export type OpeningLane=Omit<Lane,'lane'>&{lane:Lane['lane']|null};

export function Laners({group,book,lang}:{group:Lane['lane']['ally'];book:Legend;lang:Lang}) {
  const name=studyName(book.names),t=ten(lang);
  return <div className="hg-group">
    <div><span/><small>5′</small><small>10′</small><small>{t('denyHit')}</small><small>Lv.</small></div>
    {group.map(([k,a,b,d,l])=><div key={k} data-focus={k===book.hero}>
      <span><span className="hg-face"><Face hero={k} name={name(k)}/></span>{name(k)}</span>
      <b>{val(a)}</b><b>{val(b)}</b><b>{val(d)}</b><b>{val(l)}</b>
    </div>)}
  </div>;
}

export function LaneChart({step:s,book,lang,jump}:{step:OpeningLane|null;book:Legend;lang:Lang;jump?:(at:number)=>void}) {
  const t=ten(lang);
  const [minute,select]=useState<number|null>(null);
  if(!s)return <p className="hg-muted">{words(lang)('uncertain')}</p>;
  const columns=s.minutes?.map(a=>a.reduce((n,x)=>n+x,0));
  const bound=columns&&Math.max(1,...columns.map(Math.abs));
  const labels=sources;
  const current=minute==null?s.minutes?.reduce((a,r)=>a.map((v,j)=>v+r[j]),labels.map(()=>0)):s.minutes?.[minute];
  const scale=current&&Math.max(1,...current.map(Math.abs));
  const gain=current?.reduce((a,b)=>a+b,0);
  const period=minute==null?null:minute?fmt((minute-1)*60)+' – '+fmt(minute*60):t('preHornPeriod');
  return <>
    {s.lane?<>
    <div className="hg-sub"><h3>{t('openingLane')}</h3>
      <span>05:00　<b data-win={s.lane.gain5>=0}>{signed(s.lane.gain5)}</b></span>
      <span>10:00　<b data-win={s.lane.gain10>=0}>{signed(s.lane.gain10)}</b></span>
    </div>
    <div className="hg-pair">
      <Laners group={s.lane.ally} book={book} lang={lang}/>
      <Laners group={s.lane.enemy} book={book} lang={lang}/>
    </div>
    <small>{t('lanerCs')} {s.lane.ally.length!==s.lane.enemy.length&&t('unequalLane')}</small>
    {columns&&bound&&current&&scale&&gain!=null&&<div className="hg-minute">
      <div className="hg-sub"><h3>{words(lang)('minute')}</h3>
        <button type="button" className="hg-total" aria-pressed={minute==null} onClick={()=>select(null)}>{words(lang)('sumTen')}</button>
      </div>
      <div className="hg-bars">
        {columns.map((n,i)=><button type="button" key={i} aria-pressed={i===minute} data-win={n>=0}
          aria-label={(i?fmt(i*60):t('preHornPeriod'))+' · '+signed(n)} onClick={()=>select(i===minute?null:i)}>
          <i><em style={{height:Math.abs(n)*49/bound+'%'}}/></i>{i?i+'′':'⏱'}
        </button>)}
      </div>
      <div className="hg-income" aria-live="polite">
        <div><strong>{period??words(lang)('sumTen')}</strong><b data-win={gain>=0}>{signed(gain)}</b></div>
        {labels.map((k,i)=>current[i]!==0&&<div key={k}>
          <span>{t(k)}</span>
          <i data-win={current[i]>0} aria-hidden="true"><em style={{width:Math.abs(current[i])*50/scale+'%'}}/></i>
          <b data-win={current[i]>0}>{signed(current[i])}</b>
        </div>)}
      </div>
      <small>{words(lang)('difference')}</small>
    </div>}
    </>:<p className="hg-muted">{words(lang)('uncertain')}</p>}
    <h3>{t('startOrder')}</h3>
    <PointStrip step={s} lang={lang} names={book.names}/>
    {!!s.trades?.length&&<>
      <h3>{t('tradeTitle')}</h3>
      <Trading step={s} lang={lang} names={book.names}/>
      <small>{t('tradeNote')}</small>
    </>}
    {s.exchange&&<details><summary>{t('deathLog')} · {fmt(s.exchange.at,true)}</summary>
      <Skirmish jump={jump} step={s} lang={lang} names={book.names}/></details>}
  </>;
}
