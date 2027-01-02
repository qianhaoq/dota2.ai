import React,{lazy,Suspense,useMemo,useState} from 'react';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import type {DeepReview} from '../agent/api';
import type {CoachReport} from '../coach/types';
import {ChevronDown} from '../coach/Icons';
import {roleJob} from './director';
import type {Lang,Playback} from './playback';
import {groupValue,identity,personalClip,seatsOf,views,type Seat,type Jump,type View,type TenReport} from './tenData';
import {atTime} from './playback';
import {Face,Item} from './MatchItems';
import {Metric,Spark,Bar} from './TenCharts';
import {Detail,Moments} from './TenDetails';
import {CastHistory,type OpenAudit} from './CastHistory';
import {LaneCompare} from './LaneCompare';
import {ten,val,supportKeys} from './tenCopy';
import './tenBoard.css';

const LocalOpening=lazy(()=>import('../study/LocalOpening'));

type Props={
  report:TenReport;lang:Lang;hero?:string|null;board?:Playback|null;review?:DeepReview|null;
  jump?:Jump;openAudit?:OpenAudit;onHero?:(key:string)=>void;ask?:(key:string,name:string)=>void;
};
export function hasTen(report?:CoachReport|null):report is CoachReport {
  return !!report && report.players?.length===10 && report.players.every(p=>p.hero?.id!=null && typeof p.radiant==='boolean') &&
    new Set(report.players.map(p=>p.hero.id)).size===10 && report.players.filter(p=>p.radiant).length===5;
}

function FinalItems({row}:{row:Seat}) {
  const {p,lang,itemName,txt:t}=row;
  const gear=p.detail?.gear;
  if(!gear) {
    const {game,unit}=row;
    const ids=p.items?.map(x=>x.key)??(game?.end==='ancient'?unit?.items?.filter(x=>atTime(x.held,game.to)).map(x=>x.key):null);
    return <div className="tb-loose" aria-label={t('unplaced')} title={t('unplaced')}>
      {ids?.length ? ids.map((key,i)=><Item key={i} id={key} lang={lang} name={itemName(key)}/>):'—'}
    </div>;
  }
  return <div className="tb-six pz-pl-items" aria-label={t('final')}>
    {gear.main.map((k,i)=><Item key={i} lang={lang} id={k} name={itemName(k)}/>)}
    <Item id={gear.neutral} name={itemName(gear.neutral)} lang={lang} neutral/>
  </div>;
}
function SupportIcons({row}:{row:Seat}) {
  const {ledger,txt:t,lang}=row;
  const entries=ledger ? ledger.orders.filter(o=>o.times.length) : row.p.detail?.reported?.filter(o=>o.quantity>0);
  const known=ledger?.orders.every(o=>o.quantity===0);
  return <div className="tb-orders">
    <small>{t('bought')}</small>
    {entries?.length ? entries.map(o=>{
      const label=supportKeys.find(k=>k===o.key);
      return <span key={o.key} title={label?t(label):o.key}>
        <Item id={o.key} lang={lang} name={label?t(label):o.key}/>{val(o.quantity)}
      </span>;
    }):<span title={known?t('bought'):t('unknown')}>{known?'0':'—'}</span>}
  </div>;
}

function PlayerPanel({row,all,view,opts,ceiling}:{row:Seat;all:Seat[];view:View;opts:Props;ceiling:number}) {
  const site=useDota2AiRuntime().surface==='dsh'?shareOrigin():'';
  const {review,board,jump,ask,onHero}=opts;
  const [local,setLocal]=useState<View|null>(null);
  const tab=local??(view==='overview'?'taken':view);
  const [readLane,openLane]=useState(false);
  const {txt:t,lang,i,key,name,p}=row;
  const gear=p.detail?.gear;
  const clip=board?.heroes[i]?.hero===key?personalClip(board,review,lang,i):undefined;
  const chosen=clip?[clip.event]:undefined;
  const text=clip?.text??roleJob(review??null,key);
  return <div className="tb-detail">
    {gear && <div className="tb-extra">
      <span>{t('back')}</span>{gear.backpack.map((k,i)=><Item key={i} id={k} lang={lang} name={row.itemName(k)}/>)}
      {!!gear.enchantment && <><span>{t('enchant')}</span><Item id={gear.enchantment} name={row.itemName(gear.enchantment)} lang={lang}/></>}
      <span>{t('cs')} {val(p.last_hits)} / {val(p.denies)}</span>
    </div>}
    {text && <p>{text}</p>}
    <Moments row={row} jump={jump} chosen={chosen}/>
    <div className="tb-switch" role="group" aria-label={name}>{views.slice(1).map(k=>
      <button type="button" key={k} aria-pressed={k===tab} onClick={()=>setLocal(k)}>{t(k)}</button>)}</div>
    {tab==='skills'&&jump&&<CastHistory key={key} row={row} jump={jump} openAudit={site?undefined:opts.openAudit}/>}
    <Detail row={row} seats={all} view={tab} jump={jump} large ceiling={ceiling}/>
    {board&&board.to>600.5&&board.from<=0&&board.heroes[i]?.hero===key&&
      <details className="tb-opening" onToggle={e=>openLane(e.currentTarget.open)}>
        <summary>{t(['arc_warden','meepo'].includes(key)?'individualGold':'localLane')}</summary>
        {readLane&&<Suspense fallback={<small>{t('loading')}</small>}>
          <LocalOpening key={[board.match_id,key,lang].join('/')} board={board} seat={i} lang={lang} jump={jump}/>
        </Suspense>}
      </details>}
    {board?.study&&board.to>600.5&&board.heroes[i]?.hero===key&&!['arc_warden','meepo'].includes(key)&&
      <LaneCompare key={[board.match_id,key,lang].join('/')} hero={key} game={board.match_id} lang={lang} jump={jump}/>}
    <div className="tb-actions">
      {key && <a className="tb-book" href={site+'/study?'+new URLSearchParams({hero:key,lang})}
        target="_blank" rel="noopener noreferrer">{t('heroStudies')} ↗</a>}
      {ask && <button type="button" onClick={()=>ask(key,name)}>{t('ask')} ↗</button>}
      {onHero && key!==opts.hero && <button type="button" onClick={()=>onHero(key)}>{t('main')} ↗</button>}
    </div>
  </div>;
}

function PlayerRow({row,view,all,opts,isMe,cap,ceiling}:{row:Seat;view:View;all:Seat[];opts:Props;isMe:boolean;cap:number;ceiling:number}) {
  const [open,setOpen]=useState(false);
  const {p,txt:t,lang}=row;
  const gear=p.detail?.gear;
  const summary=view==='overview'||open;
  return <details className="tb-seat" data-me={isMe||undefined} data-hero={row.key} open={open}
    onToggle={e=>{if (e.currentTarget.open!==open) setOpen(e.currentTarget.open);}}>
    <summary onClick={e=>{e.preventDefault();setOpen(v=>!v);}} aria-expanded={open}>
      <div className="tb-portrait">
        <div className="tb-face"><Face hero={row.key} name={row.name}/></div>
        {isMe && <b>{t('you')}</b>}<small>Lv. {val(p.level)}</small>
      </div>
      <div className="tb-loadout">
        <div className="tb-name">
          <strong title={row.name}>{row.name}</strong>
          {gear?.scepter && <small>{t('scepter')}</small>}
          {gear?.shard && <small>{t('shard')}</small>}
          <span>{p.kda.map(val).join(' / ')}</span>
        </div>
        <FinalItems row={row}/>
        <SupportIcons row={row}/>
      </div>
      <div className="tb-nums">
        <div className="tb-num tb-net" title={t('net')+' · '+val(p.net_worth)}>
          <Metric name="net" lang={lang}/>
          {row.f?.worth ? <Spark series={row.f.worth} name={t('net')} limit={ceiling} minutes={row.timeSpan/60}/> : <span/>}
          <strong>{val(p.net_worth)}</strong>
        </div>
        <Bar name="dealt" n={p.hero_damage} limit={cap} lang={lang}/>
        <Bar name="total" n={row.taken?.total} limit={cap} lang={lang}/>
      </div>
      <ChevronDown size={13}/>
      {!summary && <div className="tb-mini"><Detail row={row} seats={all} view={view} ceiling={ceiling}/></div>}
    </summary>
    {open && <PlayerPanel key={view} row={row} all={all} view={view} opts={opts} ceiling={ceiling}/>}
  </details>;
}

export function TenBoard(opts:Props) {
  const {report,hero,lang,board}=opts;
  const [view,setView]=useState<View>('overview');
  const rows=useMemo(()=>seatsOf(report,board??null,lang),[report,board,lang]);
  const me=rows.find(r=>hero && (r.key===hero || r.p.hero.id===identity(hero)));
  const cap=Math.max(1,...rows.flatMap(r=>[r.p.hero_damage??0,r.taken?.total??0]));
  const ceiling=Math.max(1,...rows.flatMap(r=>[r.p.net_worth??0,...(r.line??[]).map(n=>n??0)]));
  const t=ten(lang);
  return <section className="tb" lang={lang} aria-label={t('report')}>
    <div className="tb-nav">
      <h2>{t('report')}</h2>
      <div className="tb-switch" role="group" aria-label={t('report')}>{views.map(k=>
        <button key={k} type="button" aria-pressed={k===view} onClick={()=>setView(k)}>{t(k)}</button>)}</div>
      <div className="tb-legend"><span>{t(report.replayOnly?'direct':'dealt')}</span><span>{t('total')}</span><span>K / D / A</span><span>{t('final')}</span></div>
    </div>
    {report.replayOnly && <small className="tb-unconfirmed">{t('replayOnly')}</small>}
    <div className="tb-teams">
      {(me && !me.p.radiant?[false,true]:[true,false]).map((radiant,index)=>{
        const team=rows.filter(r=>r.p.radiant===radiant);
        const won=report.match.radiant_win==null?null:report.match.radiant_win===radiant;
        const title=me ? t(index?'rival':'ally'):t(radiant?'radiant':'dire');
        return <section className="tb-team" key={String(radiant)} data-side={index?'enemy':'ally'} aria-label={title}>
          <header>
            <h3>{title}{won!=null && <small>{t(won?'won':'lost')}</small>}</h3>
            <span>{t('kills')} <b>{val(report.match.score?.[radiant?0:1])}</b></span>
            <span>{t('net')} <b>{val(groupValue(team.map(r=>r.p),'net_worth'))}</b></span>
          </header>
          <ul className="pz-five">{team.map(row=><li key={row.key} className={'pz-pl'+(row===me?' is-me':'')}><PlayerRow row={row} view={view} opts={opts} all={rows} cap={cap} ceiling={ceiling} isMe={row===me}/></li>)}</ul>
        </section>;
      })}
    </div>
    <details className="tb-method"><summary>{t('notes')}</summary>
      <p>{t('def')}</p><p>{t('costs')}</p><p>{t('ambiguous')}</p>
    </details>
  </section>;
}
