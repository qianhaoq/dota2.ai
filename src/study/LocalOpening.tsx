import React,{useEffect,useState} from 'react';
import {runtimeFetch} from '../runtime/dota2aiRuntime';
import {fmt,type Lang,type Playback} from '../studio/playback';
import {type Jump,timeText} from '../studio/tenData';
import {ten,val} from '../studio/tenCopy';
import {Routes} from '../studio/LaneCompare';
import {studyName} from '../studio/StudyProgress';
import {BeforeDeath} from './BeforeDeath';
import {LaneChart,sources,type OpeningLane} from './LaneChart';

type Loss={
  at:number;from:number|null;killer:string|null;health:[number,number]|null;
  last:[number,'l'|'n'|'d']|null;toward:number|null;
};
type Income=[number,number,number,number,number,number,number,number|null][];
type Data={
  status:'ok';source:'local_opening';match_id:string;hero:string;
  names:Record<string,string>;local:OpeningLane|null;losses:Loss[]|null;income:Income;gaps?:string[];
};
type Props={board:Playback;seat:number;lang:Lang;jump?:Jump};

export function fitsLocal(data:Data,game:string,hero:string) {
  if(data?.status!=='ok'||data.source!=='local_opening'||data.match_id!==game||
     data.hero!==hero||!data.names||!Array.isArray(data.income)||data.income.length<2||data.income.length>4||
     !data.income.every(r=>Array.isArray(r)&&r.length===8&&r.slice(0,7).every(n=>n!=null&&Number.isFinite(n)&&n>=0)&&
       (r[7]===null||Number.isFinite(r[7]))))return false;
  if(!data.local)return ['arc_warden','meepo'].includes(hero)&&data.losses===null&&data.gaps?.includes('multiple_bodies')===true;
  if(!(data.local.until>600&&data.local.until<=1200))return false;
  const {lane,minutes}=data.local;
  if(lane!=null&&(!lane.ally.some(a=>a[0]===hero)||!lane.enemy.length))return false;
  if(minutes&&(!lane||minutes.length!==11||!minutes.every(r=>r.length===7&&r.every(Number.isFinite))))return false;
  return data.losses==null||Array.isArray(data.losses)&&data.losses.every(d=>d.at>=0&&d.at<600&&
    (d.from==null||d.from===Math.floor(d.at-12))&&(!d.last||(d.last[0]>=d.at-12&&d.last[0]<d.at)));
}

function IncomeTable({data,lang}:{data:Income;lang:Lang}){
  const t=ten(lang);
  const high=Math.max(1,...data.flatMap(r=>r.slice(0,7).map(n=>n??0)));
  const totals=data.map(r=>sources.reduce((s,_,i)=>s+(r[i]??0),0));
  return <>
    <table className="hg-money">
      <thead><tr><th scope="col">{t('individualGold')}</th>
        {data.map((_,j)=><th key={j} scope="col">{5*j}–{5*j+5}′</th>)}</tr></thead>
      <tbody>{[...sources,'deathCost' as const].map((key,i)=>
        (i===7||data.some(r=>r[i]))&&<tr key={key}><th scope="row">{t(key)}</th>
          {data.map((r,j)=><td key={j}>{i<7&&<i style={{width:100*(r[i]??0)/high+'%'}}/>}{val(r[i])}</td>)}</tr>)}</tbody>
      <tfoot><tr><th scope="row">{t('income')}</th>{totals.map((sum,j)=><td key={j}>{val(sum)}</td>)}</tr></tfoot>
    </table>
    <small>{t('incomeBins')}</small>
  </>;
}

export default function LocalOpening({board,seat,lang,jump}:Props) {
  const t=ten(lang),hero=board.heroes[seat].hero,game=String(board.match_id);
  const [data,show]=useState<Data|null>();
  useEffect(()=>{
    const c=new AbortController();
    const query=new URLSearchParams({hero,lang,view:'opening'});
    void runtimeFetch('/api/agent/'+encodeURIComponent(game)+'/cases?'+query,{signal:c.signal})
      .then(r=>r.ok?r.json():null)
      .then(x=>{if(!c.signal.aborted)show(fitsLocal(x,game,hero)?x:null);})
      .catch(()=>{if(!c.signal.aborted)show(null);});
    return ()=>c.abort();
  },[game,hero,lang]);
  if(!data)return <p role="status">{t(data===undefined?'loading':'unknown')}</p>;
  const name=studyName(data.names);
  const go=jump&&((at:number)=>{
    const event=board.events.find(e=>e.kind==='death'&&e.t===at&&(e.actor===seat||e.target===seat));
    jump(hero,at,event);
  });
  const watch=(at:number,text?:string)=>{
    const content=<><time>{timeText(at,!Number.isInteger(at))}</time> {text}</>;
    return go&&at>=board.from&&at<=board.to?
      <button type="button" onClick={()=>go(at)}>▷ {content}</button>:<span>{content}</span>;
  };
  const {local,losses}=data;
  const table=<IncomeTable data={data.income} lang={lang}/>;
  if(!local)return <div className="hero-guide hg-local">{table}<p>{t('sharedBodies')}</p></div>;
  return <div className="hero-guide hg-local">
    <LaneChart step={local} book={data} lang={lang} jump={go}/>
    {local.lane?<details className="hg-own"><summary>{t('individualGold')}</summary>{table}</details>:table}
    {!!losses?.length&&<section className="hg-losses">
      <h3>{t('beforeDeaths')}</h3>
      {losses.map((d,i)=><div key={i} className="hg-loss">
        <div>
          {d.from!=null&&watch(d.from)}
          {d.health&&<span className="hg-hp">
            <i style={{width:Math.round(100*d.health[0]/d.health[1])+'%'}}/>
            <b>{Math.round(100*d.health[0]/d.health[1])}% HP</b></span>}
        </div>
        <div>
          {d.last&&watch(d.last[0],t(d.last[1]==='l'?'laneHit':d.last[1]==='n'?'neutralHit':'denyHit'))}
          {d.toward!=null&&d.toward!==0&&<small>
            {t(d.toward>0?'nearerHome':'fartherHome')} {val(Math.abs(d.toward))}</small>}
        </div>
        <div>{watch(d.at)}<small>{d.killer?name(d.killer):'—'}</small></div>
        {d.from!=null&&<BeforeDeath board={board} seat={seat} at={d.at} lang={lang} jump={jump}/>}
      </div>)}
      <small>{t('lossNote')}</small>
    </section>}
    {local.periods?.map(stage=><details key={stage.start} className="hg-period">
      <summary>{fmt(stage.start)} – {fmt(stage.end)} · {t('midIncome')}</summary>
      <Routes stage={stage} lang={lang} hero={hero} items={local.items} names={data.names} jump={go}/>
      <small>{t('samplingNote')} {t('routeNote')}</small>
    </details>)}
  </div>;
}
