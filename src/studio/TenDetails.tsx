import React from 'react';
import {Item,Skill,Face} from './MatchItems';
import {timeText,type Seat,type View,type Jump} from './tenData';
import {val,supportKeys} from './tenCopy';
import {Spark} from './TenCharts';
import {eventText} from './replayCopy';
import {replayMoments} from './ReplayMoments';
import {unobservedLevels} from './openingLevels';
import type {ReplayEvent} from './playback';

type Props={row:Seat;seats:Seat[];view:View;large?:boolean;jump?:Jump;ceiling:number};
const percentage=(at:number,duration:number)=>Math.max(0,Math.min(100,100*at/Math.max(1,duration)))+'%';
export function Detail({row,seats,view,jump,large=false,ceiling}:Props) {
  const {txt:t,p,lang,game,f,taken,ledger,timeSpan,itemName,unit,wardTimes,placed}=row;
  const wardTotal=(j:number)=>p.detail?.vision.placed[j]??f?.placed?.[j];
  const wardCount=(j:number)=>wardTotal(j)==null && wardTimes[j]?.length
    ? '≥'+val(wardTimes[j]?.length) : val(wardTotal(j));
  const unknown=<small className="tb-gap">{t('unknown')}</small>;
  const link=(at:number,body:React.ReactNode,id:React.Key,title:string,ev?:ReplayEvent)=>
    large && jump && at>=(game?.from??0) && at<=(game?.to??timeSpan)
      ? <button type="button" key={id} title={title} aria-label={title} onClick={()=>jump(row.key,at,ev)}>{body}</button>
      : <span key={id} title={title}>{body}</span>;
  const head=(title:string,detail?:React.ReactNode)=><div className="tb-sub"><strong>{title}</strong>{detail!=null && <small>{detail}</small>}</div>;
  if (view==='taken') {
    if (!taken) return unknown;
    const all=taken.total;
    const pieces=[...taken.sources.map(([id,n])=>({seat:seats.find(s=>s.p.hero.id===id),n})),
      ...(taken.other!=null?[{seat:undefined,n:taken.other}]:[])];
    return <>
      {head(t('from'),t('enemy')+' '+val(taken.enemy))}
      {all!=null && all>0 && <div className="tb-split">
        {pieces.map(({n,seat},i)=><i key={i} style={{width:percentage(n,all)}} title={(seat?.name??t('rest'))+' '+val(n)}/>)}
      </div>}
      <div className="tb-sources">{pieces.slice(0,large?undefined:3).map(({n,seat},i)=>
        <span key={i} title={seat?.name??t('rest')}>{seat ? <i className="tb-face"><Face hero={seat.key} name={seat.name}/></i>:t('rest')}
          {large && seat && <small>{seat.name}</small>} <b>{val(n)}</b>{large && !!all && <small>{Math.round(n/all*100)}%</small>}</span>)}</div>
      {large && <div className="tb-sub"><span>{t('tower')} <b>{val(p.tower_damage)}</b></span><span>{t('heal')} <b>{val(p.detail?.healing)}</b></span></div>}
    </>;
  }
  if (view==='worth') {
    const held=unit?.items?.flatMap(x=>{
      const at=x.held?.[0]?.[0];
      return at!=null && at>=0 && !x.key.startsWith('item_recipe_') ? [[at,x.key] as const]:[];
    }).sort(([a],[b])=>a-b);
    const buys=f?.buys??p.detail?.buys;
    const moments=held?.length ? held:buys;
    return <>
      {head(row.curveTitle,t('cs')+' '+val(p.last_hits)+' / '+val(p.denies)+' · GPM '+val(p.gpm))}
      {row.line ? <div className="tb-farm">
        <Spark series={row.line} limit={ceiling} minutes={timeSpan/60} name={row.curveTitle} big/>
        <div className="tb-axis">{[0,10,20,30,40,50,60,70,80,90].filter(n=>n*60<=timeSpan).map(n=>
          <span key={n} style={{left:percentage(n*60,timeSpan)}} title={n+'′ · '+val(row.line?.[n])}>{n}′</span>)}</div>
      </div>:unknown}
      {large && <>
        {head(held?.length?t('held'):t('bought'),'XPM '+val(p.xpm))}
        <div className="tb-progress">{moments?.map(([at,k],i)=>link(at,<><Item lang={lang} id={k} name={itemName(k)}/>
          <time>{timeText(at)}</time></>,i,itemName(k)+' · '+timeText(at,true)))??unknown}</div>
        {held?.length && buys?.length ? <details className="tb-shop"><summary>{t('shop')}</summary>
          <div className="tb-progress">{buys.map(([at,k,ref],i)=>link(at,<><Item lang={lang} id={k} name={itemName(k)}/>
            <time>{timeText(at)}</time></>,ref+'-'+i,itemName(k)+' · '+timeText(at,true)))}</div>
        </details>:null}
      </>}
    </>;
  }
  if (view==='skills') {
    if (!f?.skills?.length) return unknown;
    const sequence=f.skills.filter(r=>large || !['innate','granted','linked'].includes(r[4]));
    const missing=large?unobservedLevels(sequence):null;
    return <>
      {head(t('order'),large?t('abilities'):undefined)}
      <div className="tb-progress tb-levels">{sequence.map(([at,k,lvl,heroLevel,kind],i)=>{
        const label=kind==='talent' && k==='special_bonus_attributes'?'statPoint':kind;
        const extra=label==='linked'||label==='innate'||label==='granted'||label==='talent'||label==='statPoint'?t(label):null;
        const name=game?.names[k]??extra??k.replace(/_/g,' ');
        const title=[name,extra===name?null:extra,lvl!=null?'×'+lvl:'',heroLevel?'Lv.'+heroLevel:'',timeText(at,true)].filter(Boolean).join(' · ');
        return link(at,<><Skill id={k} name={name} level={lvl} ultimate={kind==='ultimate'}/>
          {large && <>{heroLevel!=null&&<small>Lv.{heroLevel}</small>}<time>{timeText(at)}</time>{extra && <small>{extra}</small>}</>}</>,i,title);
      })}</div>
      {missing?.length ? <small className="tb-gap">Lv.{missing.join(', ')} · {t('pointGap')}</small>:null}
    </>;
  }
  if (view==='support') {
    const reported=p.detail?.reported;
    const amount=ledger?.estimate;
    return <>
      {head(t('support'),!ledger ? t(reported?'totalsOnly':'unknown'):row.partial?t('limited'):t('spend')+' '+val(amount))}
      <div className="tb-ledger">
        <div><span/><span>{t('bought')}</span><span>{t('use')}</span><span>{t('placed')}</span><span>{t('spend')}</span></div>
        {supportKeys.map((k,j)=>{
          const entry=ledger?.orders.find(o=>o.key===k);
          const order=entry??reported?.find(o=>o.key===k);
          const count=j<2 ? wardTotal(j)??wardTimes[j]?.length : null;
          const n=j===2||j===3 ? row.used(k):null;
          const buys=entry?.times;
          if (!large && !buys?.length && !order?.quantity && !count && !n) return null;
          return <React.Fragment key={k}>
            <div>
              <span><Item id={k} name={t(k)} lang={lang}/> {t(k)}</span>
              <b>{val(order?.quantity)}</b><span>{val(n)}</span><span>{j<2?wardCount(j):'—'}</span>
              <span>{val(order?.estimate)}</span>
            </div>
            {large && buys && buys.length>0 && <section className="tb-times" aria-label={t('bought')+' · '+t(k)}>
              {buys.map((at,i)=>link(at,timeText(at,true),i,t(k)+' · '+timeText(at,true)))}
            </section>}
          </React.Fragment>;
        })}
      </div>
      {large && row.disagrees && <small>{t('disagreement')}</small>}
      {large && <small>{t('costs')}</small>}
    </>;
  }
  if(view==='vision') {
    if (!wardTimes.some(a=>a?.length) && ![0,1].some(j=>wardTotal(j)!=null)) return unknown;
    const start=Math.min(0,...wardTimes.flatMap(s=>s??[]));
    return <>
      {head(t('placed'),t('deward')+' '+(p.detail?.vision.killed.map(val).join(' / ')??'—'))}
      <div className="tb-wards">{(['ward_observer','ward_sentry'] as const).map((k,j)=>
        <div key={k} data-kind={j===0?'o':'s'}>
          <span><Item id={k} lang={lang} name={t(k)}/>{wardCount(j)}</span>
          <div className="tb-line">{wardTimes[j]?.map((at,i)=><i key={i} style={{left:percentage(at-start,timeSpan-start)}}>
            {link(at,'',i,t(k)+' · '+timeText(at))}</i>)}</div>
        </div>)}</div>
      {large && <>
        {!!placed?.length && game && <div className="tb-locations">
          <svg role="img" aria-label={t('points')} viewBox="0 0 160 160">
            <path d="M4 0 160 156" stroke="var(--tb-dim)" strokeWidth="10" opacity=".16"/>
            <path d="M15 145 145 15M15 145H145V15H15Z" fill="none" stroke="currentColor" strokeWidth="2" opacity=".35"/>
            {placed.map(([at,,,kind,x,y],i)=><g key={i} data-kind={kind}>
              <circle cx={80+x/game.half*80} cy={80-y/game.half*80} r="4" fill="var(--ward)" stroke="white"><title>{timeText(at)}</title></circle>
            </g>)}
          </svg>
          <div>{(['ward_observer','ward_sentry'] as const).map((k,j)=><div key={k} className="tb-times">
            <strong>{t(k)}</strong>{wardTimes[j]?.map((at,i)=>link(at,timeText(at),i,t(k)+' · '+timeText(at)))??'—'}
          </div>)}</div>
        </div>}
        <small>{t('ambiguous')}</small>
      </>}
    </>;
  }
  return null;
}

export function Moments({row,jump,chosen}:{row:Seat;jump?:Jump;chosen?:ReplayEvent[]}) {
  const {game:b,i,txt:t}=row;
  if (!b || i<0 || !jump) return null;
  const groups=replayMoments(b,i);
  const events=[...(chosen??[]),...groups.flatMap(g=>g.rows).filter(e=>!chosen?.includes(e)).sort((a,b)=>a.t-b.t)];
  if (!events.length) return null;
  return <section className="tb-moments" aria-label={t('play')}>
    {events.map(e=><button key={e.ref} type="button" data-picked={chosen?.includes(e)||undefined}
      onClick={()=>jump(row.key,e.t,e)} title={eventText(b,e,row.lang)}>
      <time>▶ {timeText(e.t,true)}</time> {eventText(b,e,row.lang,{omitCaster:true})}
    </button>)}
  </section>;
}
