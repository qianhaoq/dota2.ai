import React,{useEffect,useRef,useState} from 'react';
import {runtimeFetch} from '../runtime/dota2aiRuntime';
import {Face,Item} from './MatchItems';
import {PointStrip,Trading,Skirmish,place,signed,studyName,type Opening} from './StudyProgress';
import {fmt,type Lang} from './playback';
import {buildingText,label} from './replayCopy';
import {timeText,type Jump} from './tenData';
import {ten,val} from './tenCopy';
import './laneCompare.css';

type Side='ally'|'enemy'|null;
type Period={start:number;end:number;earned:[number,number,number]|null;movements:[number,string|null][]|null;
  objectives?:[number,string,Side,Side,string|null][]|null};
export type Lane=Opening&{
  lane:NonNullable<Opening['lane']>;until:number;periods:Period[]|null;bought:string[]|null;
  minutes?:number[][]|null;deaths?:[number,string|null,string][]|null;
  openingHeld:string[]|null;support:[number,string][]|null;placed:[number,string][]|null;
};
type Reference={match:number;tier:'leaderboard'|'immortal'|'pro';opening:Lane;shared:string[]|null};
type Data={status:'ok';source:'lane_examples';match_id:string;hero:string;release:string;role:number;
  examples:Reference[];local:Lane;names:Record<string,string>};
type Props={game:string;hero:string;lang:Lang;jump?:Jump};

export function matchesLane(data:Data,game:string,hero:string){
  if(data?.status!=='ok'||data.source!=='lane_examples'||data.match_id!==game||data.hero!==hero||
     !data.names||!Number.isInteger(data.role)||data.role<1||data.role>5||!Array.isArray(data.examples)||
     !data.examples.length||data.examples.length>3)return false;
  const lane=(s:Lane)=>s?.lane?.ally?.some(a=>a[0]===hero)&&s.lane.enemy?.length>0&&s.until>600&&s.until<=1200;
  return lane(data.local)&&new Set(data.examples.map(e=>e.match)).size===data.examples.length&&
    data.examples.every(e=>Number.isSafeInteger(e.match)&&e.match>0&&String(e.match)!==game&&
      ['leaderboard','immortal','pro'].includes(e.tier)&&lane(e.opening)&&
      (!e.shared||e.shared.every(k=>[data.local,e.opening].every(s=>s.lane.enemy.some(a=>a[0]===k)))));
}

export function Routes({stage,lang,hero,items,names,jump}:{
  stage:Period;lang:Lang;hero:string;items:Lane['items'];names:Data['names'];jump?:(at:number)=>void;
}){
  const t=ten(lang),s=stage.earned,name=studyName(names),word=label(lang);
  const sum=s?.reduce((a,b)=>a+b,0);
  const inside=(at:number)=>stage.start<=at&&at<stage.end;
  const rows:{at:number;kind:string;mark:React.ReactNode}[]=[];
  const route=stage.movements;
  route?.forEach(([at,region],j)=>{
    if(j===0||region!==route[j-1][1])rows.push({at,kind:'move',mark:place(region,lang)});
  });
  for(const [at,key,owner,by,where] of stage.objectives??[]){
    const parts=key.match(/^(tower[1-4]|(?:melee|range)_rax)_(top|mid|bot)$/);
    if(!inside(at)||(!parts&&key!=='roshan'))continue;
    const title=parts?buildingText(lang,owner,parts[1],parts[2])
      :[word('roshan'),by&&word(by)].filter(Boolean).join(' · ');
    rows.push({at,kind:'objective',mark:<><b>{title}</b>
      {where&&<small>{name(hero)} · {place(where,lang)}</small>}</>});
  }
  for(const [held,k,used,to] of items??[]){
    const icon=<Item name={name(k)} id={k} lang={lang}/>;
    if(inside(held))rows.push({at:held,kind:'held',mark:<>{icon} {t('held')} {name(k)}</>});
    if(used!=null&&inside(used))rows.push({at:used,kind:'use',mark:<>{icon} {t('exampleUse')} {name(k)}
      {to&&<small>→ {name(to)}</small>}</>});
  }
  return <div className="lc-route">
    {s&&<><div className="lc-stream">{s.map((n,i)=><i key={i} style={{width:(sum?100*n/sum:0)+'%'}}/>)}</div>
      <div className="lc-sources">{(['creepMoney','neutralMoney','heroMoney'] as const).map((k,i)=>
        <span key={k}>{t(k)} <b>{val(s[i])}</b></span>)}</div></>}
    {rows.sort((a,b)=>a.at-b.at).map(({at,kind,mark},j)=>
      <div key={j} className="lc-step" data-kind={kind}>
        {jump?<button type="button" onClick={()=>jump(at)}>▷ {fmt(at,kind!=='move')}</button>
          :<time>{fmt(at,kind!=='move')}</time>}
        <span>{mark}</span>
      </div>)}
  </div>;
}

const sum=(values:number[])=>values.reduce((a,b)=>a+b,0);
const sourceNames=['creepMoney','neutralMoney','heroMoney','towerMoney','bossMoney','runeMoney','otherMoney'] as const;

export function MinuteComparison({pair,lang,names,jump,hero}:{
  pair:readonly [Lane,Lane];lang:Lang;names:Data['names'];jump?:(t:number)=>void;hero:string;
}){
  const t=ten(lang),name=studyName(names);
  const [m,select]=useState(1);
  const balance=pair.map(x=>x.minutes);
  if(balance.some(a=>!Array.isArray(a)||a.length!==11||
    a.some(row=>!Array.isArray(row)||row.length!==7||row.some(v=>!Number.isSafeInteger(v)))))return null;
  const amounts=balance.map(x=>x!.map(sum));
  const scale=Math.max(1,...amounts.flat().map(Math.abs));
  const time=(i:number)=>i?fmt(60*(i-1))+' – '+fmt(60*i):t('preHornPeriod');
  const sign=(n:number)=><b className={n>0?'lc-plus':n<0?'lc-minus':''}>{signed(n)}</b>;
  const focus=(lane:Lane,i:number)=>{
    const selected=lane.minutes![m];
    const total=sum(amounts[i].slice(0,m+1));
    const events=lane.deaths?.filter(([at])=>at>=0&&at>=(m-1)*60&&at<m*60);
    const exchange=lane.exchange;
    // A rotation can end with a kill by a teammate from another lane. Keep
    // verified direct damage separate from the killer and from assist credit.
    const hit=exchange&&m>0&&exchange.at>=(m-1)*60&&exchange.at<m*60&&
      !events?.some(([s,,v])=>s===exchange.at&&v===exchange.victim)
      ?exchange.damage?.find(([k])=>k===hero):null;
    const timeAt=(at:number)=>!i&&jump
      ?<button type="button" onClick={()=>jump(at)}>▷ {fmt(at,true)}</button>:<time>{fmt(at,true)}</time>;
    return <div key={i}>
      <div className="lc-minute-sum"><span>{t('thatMinute')} {sign(amounts[i][m])}</span>
        <span>{t('accumulated')} {sign(total)}</span></div>
      {sourceNames.map((k,j)=>balance.some(a=>a![m][j]!==0)&&
        <div className="lc-source" key={k}><span>{t(k)}</span> {sign(selected[j])}</div>)}
      {events?.map(([at,k,v],idx)=><div className="lc-loss" key={idx}>
        {timeAt(at)} {k?name(k):'—'} → {name(v)}
      </div>)}
      {hit&&exchange&&<div className="lc-loss">{timeAt(exchange.at)} {exchange.killer?name(exchange.killer):'—'} → {name(exchange.victim)}
        <small>{name(hero)} · {t('outgoing')} {val(hit[1])} · {fmt(exchange.from)} – {fmt(Math.floor(exchange.at))}</small>
      </div>}
      {!i&&m>0&&jump&&<button type="button" className="lc-start" onClick={()=>jump((m-1)*60)}>▷ {fmt((m-1)*60)}</button>}
    </div>;
  };
  return <details className="lc-splits">
    <summary>{t('byMinute')}</summary>
    <small>{t('minuteHint')}</small>
    <div className="lc-legend"><span>{t('local')}</span><span>{t('otherGame')}</span></div>
    <div className="lc-minutes" role="group" aria-label={t('byMinute')}>
      {amounts[0].map((_,i)=><button type="button" key={i} data-minute={i} aria-pressed={i===m} onClick={()=>select(i)}
        aria-label={time(i)+' · '+t('local')+' '+signed(amounts[0][i])+' · '+t('otherGame')+' '+signed(amounts[1][i])}>
        {amounts.map((a,k)=><span key={k}><i className={a[i]<0?'down':'up'} style={{height:Math.abs(a[i])*49/scale+'%'}}/></span>)}
        <em>{i?i:'−'}</em>
      </button>)}
    </div>
    <div className="lc-pair" aria-live="polite"><b>{time(m)}</b>{pair.map(focus)}</div>
  </details>;
}

function Matchup({data,jump,lang,hero,index,setIndex}:Props&{data:Data;index:number;setIndex:(i:number)=>void}){
  const ex=data.examples[index]??data.examples[0];
  const {names,local}=data;
  const name=studyName(names),t=ten(lang);
  const pair=[local,ex.opening] as const;
  const limit=Math.max(1,...pair.flatMap(o=>o.trades?.map(([,,a,b])=>a+b)??[]));
  const row=(title:string,body:(x:Lane,i:number)=>React.ReactNode)=><div className="lc-pair"><b>{title}</b>
    {pair.map((x,i)=><div key={i}>{body(x,i)}</div>)}</div>;
  const heroes=(x:Lane,side:'ally'|'enemy')=>x.lane[side].map(([k,early,late,denies])=>
    <div className="lc-player" key={k}><span className="tb-face"><Face hero={k} name={name(k)}/></span>
      <span><b>{name(k)}</b><small>{val(early)} → {val(late)} / {val(denies)}</small></span>
    </div>);
  const icons=(keys?:string[]|null)=>keys?.length?<div className="lc-items">{keys.map((k,i)=>
    <Item key={i} name={name(k)} id={k} lang={lang}/>)}</div>:'—';
  const orders=(a:[number,string][]|null,placed=false)=>a?.length?<div className="lc-items">{a.map(([s,k],j)=>{
    const id=placed?k==='o'?'ward_observer':'ward_sentry':k;
    return <span key={j}><Item name={placed?t(k==='o'?'ward_observer':'ward_sentry'):name(id)} id={id} lang={lang}/>
      <time>{timeText(s)}</time></span>;
  })}</div>:'—';
  const income=(n:number)=><b className={n<0?'lc-minus':n>0?'lc-plus':''}>{signed(n)}</b>;
  const hasExchange=pair.some(a=>!!a.exchange);
  return <div className="lc-sheet">
    <div className="lc-buttons" role="group" aria-label={t('otherGame')}>{data.examples.map((e,i)=>
      <button type="button" key={e.match} onClick={()=>setIndex(i)} aria-pressed={index===i}>
        {t(e.tier)} {e.opening.lane.enemy.map(r=>name(r[0])).join(' / ')}</button>)}</div>
    <div className="lc-context">{ex.shared?.length?<b>{t('sameOpponents')} · {ex.shared.map(name).join(', ')}</b>:t('otherOpponents')}
      <small>{data.release} · {lang==='zh'?data.role+t('position'):t('position')+' '+data.role}</small></div>
    <div key={ex.match}>
      {row(t('exampleOpponents'),x=>heroes(x,'enemy'))}
      {row(t('laners'),x=>heroes(x,'ally'))}
      <small>{t('lanerCs')}</small>
      {pair.some(x=>x.lane.ally.length!==x.lane.enemy.length)&&<small className="lc-unequal">{t('unequalLane')}</small>}
      {row(t('openingLane')+' · 05:00 → 10:00',x=><>{income(x.lane.gain5)} → {income(x.lane.gain10)}
        <div className="lc-money">{(['creeps','neutral','killsAssists'] as const).map((k,i)=>
          <span key={k}>{t((['creepMoney','neutralMoney','heroMoney'] as const)[i])} {income(x.lane[k])}</span>)}</div></>)}
      <small>{t('exampleSources')}</small>
      <MinuteComparison pair={pair} lang={lang} names={names} hero={hero} jump={jump&&((s)=>jump(hero,s))}/>
      {row(t('firstHold'),x=>icons(x.openingHeld))}
      {pair.some(x=>x.bought?.length)&&row(t('beforeHorn'),x=>icons(x.bought))}
      {row(t('startOrder'),x=><PointStrip step={x} names={names} lang={lang}/>)}
      {row(t('tradeTitle'),x=><Trading step={x} lang={lang} names={names} limit={limit}/>)}
      <small>{t('tradeNote')}</small>
      {hasExchange&&<details className="lc-fold"><summary>{t('deathLog')}</summary>
        {row(t('separate'),(x,i)=>x.exchange?<Skirmish names={names} step={x} lang={lang}
          jump={!i&&jump?s=>jump(hero,s):undefined}/>:'—')}</details>}
      {pair.some(x=>x.support?.length||x.placed?.length)&&<details className="lc-fold"><summary>{t('support')} · 0–10′</summary>
        {row(t('bought'),x=>orders(x.support))}
        {row(t('placed'),x=>orders(x.placed,true))}
      </details>}
      {row(t('knownGear'),x=><><small>&lt; {fmt(x.until)}</small>
        <div className="lc-items">{x.items?.map(([at,k,used,to])=>
          <span key={k} title={name(k)+(used!=null?' · '+t('exampleUse')+' '+fmt(used,true)+(to?' → '+name(to):''):'')}>
            <Item id={k} name={name(k)} lang={lang}/><time>{timeText(at)}</time></span>)??'—'}</div></>)}
      {pair.some(x=>x.periods?.length)&&<details className="lc-fold lc-mid"><summary>{t('midIncome')} · 10–20′</summary>
        <small>{t('samplingNote')} {t('routeNote')}</small>
        {[600,900].map(at=>pair.some(x=>x.periods?.some(p=>p.start===at))&&<React.Fragment key={at}>
          {row(fmt(at)+' – '+fmt(at+300),(x,i)=>{
            const stage=x.periods?.find(p=>p.start===at);
            return stage?<Routes stage={stage} items={x.items} hero={hero} names={names} lang={lang}
              jump={!i&&jump?a=>jump(hero,a):undefined}/>:'—';
          })}
        </React.Fragment>)}
      </details>}
    </div>
  </div>;
}

export function LaneCompare(props:Props){
  const {hero,lang,game}=props,t=ten(lang);
  const dialog=useRef<HTMLDialogElement>(null);
  const [open,toggle]=useState(false),[data,set]=useState<Data|null>();
  const [index,setIndex]=useState(0);
  const selected=data?.examples[index]??data?.examples[0];
  useEffect(()=>{
    const d=dialog.current;
    if(open&&d&&!d.open)d.showModal();
  },[open]);
  useEffect(()=>{
    if(!open||data!==undefined)return;
    const controller=new AbortController();
    const query=new URLSearchParams({hero,lang,view:'lane'});
    void runtimeFetch('/api/agent/'+encodeURIComponent(game)+'/cases?'+query,{signal:controller.signal})
      .then(r=>r.ok?r.json():null).then(next=>{
        if(!controller.signal.aborted)set(matchesLane(next,game,hero)?next:null);
      }).catch(()=>{if(!controller.signal.aborted)set(null);});
    return ()=>controller.abort();
  },[game,hero,lang,open,data]);
  return <>
    <button type="button" className="lc-trigger" aria-haspopup="dialog" aria-expanded={open}
      onClick={()=>toggle(true)}>{t('compareLane')} ↗</button>
    {open&&<dialog ref={dialog} className="lc" onClose={()=>toggle(false)}
      onClick={e=>{if(e.target===dialog.current)dialog.current?.close();}} aria-label={t('compareLane')}>
      <div className="lc-inner">
        <div className="lc-sticky">
          <div className="lc-top"><b>{data?.names[hero]}　{t('compareLane')}</b>
            <button type="button" onClick={()=>dialog.current?.close()}>{label(lang)('close')} ×</button></div>
          {data&&selected&&<div className="lc-pair lc-head" aria-live="polite">
            <div>{t('local')} <span>#{data.match_id}</span></div>
            <div>{t(selected.tier)} <span>#{selected.match}</span></div>
          </div>}
        </div>
        {data?<Matchup {...props} data={data} index={index} setIndex={setIndex} jump={props.jump&&((...a)=>{
          dialog.current?.close();
          props.jump?.(...a);
        })}/>:<small role="status">{t(data===null?'unavailable':'loading')}</small>}
      </div>
    </dialog>}
  </>;
}
