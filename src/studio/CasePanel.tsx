import React,{useEffect,useState} from 'react';
import type {DeepReview} from '../agent/api';
import {runtimeFetch} from '../runtime/dota2aiRuntime';
import {Item,Skill} from './MatchItems';
import {LimitedRead} from './PlaybackRetry';
import {fmt,replayLimit,PlaybackBusy,type Lang,type Playback,type Stop} from './playback';
import {label,type Label} from './replayCopy';
import {ten,val} from './tenCopy';
import {CaseMap,type ExampleScene} from './CaseMap';
import {PointStrip,Trading,Skirmish,signed,place,type Income,type Opening} from './StudyProgress';
import './casePanel.css';

type Citation=NonNullable<DeepReview['comparisons']>[number];
type Sample={picks:[string,number][];sample:number};
type StudyStats={role:number;games:number;leaderboard:number;first:Sample|null;held:(Sample&{before:number})|null};
type Prefix={at:number;sampled:number|null;level:number|null;hp:number|null;ally:number|null;enemy:number|null;
  net:number|null;netAt?:number|null;minute:number|null;held:string[]|null;control:string[]|null};
type Example=Prefix & {id:string;match:number;hero:string;role:number;tier:'leaderboard'|'pro'|'immortal';
  scene:ExampleScene|null;resources:{cooldown:[number,number]|null;hp:number|null;sampled:number|null}|null;
  action:string;target:string|null;next:[number,string,string|null]|null;checked:number|null;deep:boolean|null;
  opening?:Opening|null;damage:{from:number;until:number;direct:number|null;taken:number|null}};
type Answer={status:'ok';scope?:'economy';match_id:string;hero:string;at:number;snapshot:string;release:string;names:Record<string,string>;
  local:Prefix;profile:StudyStats|null;cases:Example[]};
type Props={board:Playback;lang:Lang;at:number;review?:DeepReview|null;refs?:string[];pause?:()=>void;hero?:string};

export function boundCases({board,review,refs,at,lang}:Props) {
  if(!review || String(review.match_id)!==board.match_id || review.hero!==board.me || review.lang!==lang)return [];
  return review.comparisons?.filter(c=>refs?.includes(c.match_ref) &&
    (c.at===at || (!c.after && Number.isInteger(c.at) && c.at===Math.floor(at))))??[];
}

/** Jump to the local command, not the clock in the comparison. Keep the
 * study itself closed until requested. No new lookup on the report page. */
export function CaseIndex({board,review,lang,stops,visit}:{
  board:Playback;review:DeepReview;lang:Lang;stops:Stop[];visit:(index:number)=>void;
}) {
  if (!review.comparisons?.length || review.source_mode==='opendota_parsed_only') return null;
  const seen=new Set<string>();
  const links=stops.flatMap((s,index)=>{
    if (!Number.isFinite(s.t) || s.t<board.from || s.t>board.to) return [];
    const refs=s.evidence.flatMap(e=>e.refs);
    return boundCases({board,review,lang,at:s.t,refs}).flatMap(c=>{
      if (seen.has(c.case_id) || !c.source || !Number.isSafeInteger(c.source.match) ||
          c.source.match===Number(board.match_id)) return [];
      seen.add(c.case_id);
      return [{index,at:s.t,c}];
    });
  }).sort((a,b)=>a.at-b.at);
  if (!links.length) return null;
  const t=ten(lang);
  return <nav className="cs-index" aria-label={t('cited')}>
    <strong>{t('cited')}</strong>
    {links.map(({index,at,c})=><button key={c.case_id} type="button" data-local-play="" onClick={()=>visit(index)}>
      <time>{fmt(at,true)}</time><span>{t(c.source!.tier)}</span>
    </button>)}
  </nav>;
}

export function matchesCase(payload:Answer,b:Playback,at:number,c?:Citation,hero=b.me) {
  return payload?.status==='ok' && payload.match_id===b.match_id && payload.hero===hero &&
    payload.at===at && payload.local?.at===at && !!payload.names &&
    Array.isArray(payload.cases) && payload.cases.length>0 && payload.cases.length<=3 &&
    payload.cases.every(row=>row?.hero===hero && row?.id?.startsWith(payload.snapshot+'.') && Number.isSafeInteger(row.match)
      && row.match!==Number(b.match_id) && Number.isFinite(row.at) && row.role>0 && row.role<=5 &&
      (!c || (c.snapshot===payload.snapshot && row.id===c.case_id &&
        (!c.source || (c.source.match===row.match && c.source.at===row.at && c.source.role===row.role &&
          c.source.release===payload.release && c.source.tier===row.tier &&
          (c.source.action==null || c.source.action===row.action))))));
}

function EarlierPlay({step,names,lang}:{step:Opening;names:Answer['names'];lang:Lang}) {
  const {lane,order,items,interval}=step;
  const t=ten(lang);
  const name=(k:string)=>names[k]??k.replace(/^item_/,'').replaceAll('_',' ');
  const parts={step,lang,names};
  const group=(v:Income,sign=false)=><div className="cs-farm">{([
    ['creepMoney',v.creeps],['neutralMoney',v.neutral],['heroMoney',v.killsAssists],
  ] as const).map(([k,x])=><span key={k}>{t(k)} <b>{sign?signed(x):val(x)}</b></span>)}</div>;
  return <details className="cs-earlier">
    <summary>{t('exampleBuild')}</summary>
    {lane && <>
      <table>
        <thead><tr><th>{t('exampleSide')}</th><th>{t('cs')} · 05:00 → 10:00</th></tr></thead>
        <tbody>{(['ally','enemy'] as const).map(key=><tr key={key}>
          <th>{t(key==='ally'?'exampleAllies':'exampleOpponents')}</th>
          <td>{lane[key].map(([k,early,end,denies])=>
            <div className="cs-pair" key={k}><span>{name(k)}</span><b>{val(early)} → {val(end)} / {val(denies)}</b></div>)}</td>
        </tr>)}</tbody>
      </table>
      <b>{t('openingLane')} · 05:00 {signed(lane.gain5)} → 10:00 {signed(lane.gain10)}</b>
      {group(lane,true)}
      <small>{t('exampleSources')}</small>
    </>}
    {order?.length ? <div className="cs-held">{t('startOrder')}<PointStrip {...parts}/></div>:null}
    {step.trades?.length?<><b>{t('tradeTitle')}</b><Trading {...parts}/><small>{t('tradeNote')}</small></>:null}
    {step.exchange&&<details className="sp-open"><summary>{t('deathLog')} · {fmt(step.exchange.at,true)}</summary>
      <Skirmish {...parts}/></details>}
    {items?.length ? <><small>{t('held')} → {t('exampleUse')}</small>
      {items.map(([at,k,used,who])=><div key={k} className="cs-step"><time>{fmt(at,true)}</time>
        <Item id={k} lang={lang} name={name(k)}/><span>{name(k)}
        {used!=null && <> → <time>{fmt(used,true)}</time>{who?' '+name(who):''}</>}</span>
      </div>)}</>:null}
    {interval && <><b>{t('individualGold')} · {fmt(interval.start)} – {fmt(interval.end)}</b>{group(interval)}</>}
    {step.places?.length?<small>{step.places.map(([key,n])=>place(key,lang)+' '+n+'s').join('　')}</small>:null}
  </details>;
}

function CaseReader({data,lang}:{data:Answer;lang:Lang}) {
  const [index,pick]=useState(0);
  const {local,profile,names,cases}=data;
  const other=cases[index]??cases[0];
  const t=ten(lang);
  const name=(k:string)=>names[k]??k.replace(/^item_/,'').replaceAll('_',' ');
  const icon=(key:string)=>key.startsWith('item_') ? <Item id={key} name={name(key)} lang={lang}/> : <Skill id={key} name={name(key)}/>;
  const gear=(p:Prefix)=><div className="cs-held">{p.held?.length ? p.held.map(id=>
    <Item key={id} id={id} name={name('item_'+id)} lang={lang}/>):'—'}</div>;
  const skill=(at:number,key:string,target:string|null)=><div className="cs-step">
    <time>{fmt(at,true)}</time>{icon(key)}<span><b>{name(key)}</b>{target?' → '+name(target):''}</span>
  </div>;
  const datum=(n:number|null,unit='')=>n==null?'—':val(n)+unit;
  const range=Math.max(1,local.ally??0,local.enemy??0,other.ally??0,other.enemy??0);
  const meter=(key:'ally'|'enemy'|'hp',p:Prefix)=>{
    const value=p[key];
    return <>{datum(value,key==='hp'?'%':' '+t('units'))}
      {value!=null && <i aria-hidden="true" className="cs-scale" data-source={key}>
        <i style={{width:Math.min(100,Math.max(0,key==='hp'?value:value*100/range))+'%'}}/></i>}</>;
  };
  const status=(p:Prefix)=>p.control?.map(k=>label(lang)(k as Label)??t('unknown')).join(' · ')||'—';
  const d=other.damage;
  return <div className="cs-body">
    {cases.length>1 && <nav aria-label={t('cases')}>{cases.map((x,i)=>
      <button type="button" key={x.id} aria-pressed={i===index} onClick={()=>pick(i)}>{t(x.tier)} · {fmt(x.at)}</button>)}</nav>}
    <div className="cs-meta">
      <strong>{t(other.tier)}</strong><span>#{other.match}</span>
      <span>{data.release} · {name(other.hero)} · {lang==='zh'?other.role+t('position'):t('position')+' '+other.role}</span>
      {other.deep && <small>{t('deep')}</small>}
    </div>
    {data.scope==='economy' && <small>{t('economicsOnly')}</small>}
    <table>
      <thead><tr><th>{t('prior')}</th><th>{t('local')} <time>{fmt(local.at,true)}</time></th>
        <th>{t('otherGame')} <time>{fmt(other.at,true)}</time></th></tr></thead>
      <tbody>
        {data.scope!=='economy' && <><tr><th>{t('recorded')}</th>{[local,other].map((p,i)=><td key={i}>{p.sampled==null?'—':fmt(p.sampled)}</td>)}</tr>
        <tr><th>HP</th><td>{meter('hp',local)}</td><td>{meter('hp',other)}</td></tr>
        {(!!local.control?.length || !!other.control?.length) && <tr><th>{t('condition')}</th>
          <td>{status(local)}</td><td>{status(other)}</td></tr>}
        {(['ally','enemy'] as const).map(key=><tr key={key}><th>{t(key==='ally'?'nearest':'closest')}</th>
          <td>{meter(key,local)}</td><td>{meter(key,other)}</td></tr>)}
        </>}
        <tr><th>{t('net')}</th>{[local,other].map((p,i)=><td key={i}>{val(p.net)} {(p.netAt!=null||p.minute!=null) &&
          <small>{fmt(p.netAt??p.minute!*60,p.netAt!=null)}</small>}</td>)}</tr>
        <tr><th>{t('live')}</th><td>{gear(local)}</td><td>{gear(other)}</td></tr>
      </tbody>
    </table>
    <small>{t('separate')}</small>
    {skill(other.at,other.action,other.target)}
    {other.next && skill(...other.next)}
    {other.scene && <CaseMap key={other.id} sample={other.scene} at={other.at} name={name}
      hero={other.hero} target={other.target} lang={lang}/>}
    {other.resources && <div className="cs-damage">
      {other.resources.cooldown && <span>{t('otherCD')} <b>{other.resources.cooldown[1]}s</b></span>}
      {other.hp!=null && other.resources.hp!=null && other.resources.sampled!=null &&
        <span>{t('otherHP')} <b>{other.hp}% → {other.resources.hp}%</b> <time>{fmt(other.resources.sampled)}</time></span>}
    </div>}
    {(d.direct!=null || d.taken!=null) && <div className="cs-damage"><time>{fmt(d.from)} – {fmt(d.until)}</time>
      <span>{t('direct')} <b>{val(d.direct)}</b></span><span>{t('taken')} <b>{val(d.taken)}</b></span></div>}
    {other.opening && <EarlierPlay key={'opening-'+other.id} step={other.opening} lang={lang} names={names}/>}
    {profile && <details className="cs-cohort"><summary>{t('cohort')} · {profile.games}</summary>
      {([profile.first,profile.held] as const).map((s,i)=>s && <div key={i}>
        <span>{!i?t('learn'):lang==='zh'?fmt(profile.held!.before)+' '+t('beforeHeld'):t('beforeHeld')+' '+fmt(profile.held!.before)}</span>
        {s.picks.map(([k,n])=><span key={k}>{icon(k)}<b>{n}/{s.sample}</b></span>)}
      </div>)}
      <small>{t('leaderboard')} {profile.leaderboard}/{profile.games} · {t('scope')}</small>
    </details>}
    <small className="cs-id" title={data.snapshot}>{other.tier==='leaderboard'?t('checkRank')+' · ':''}{data.snapshot}</small>
  </div>;
}

function Source({board:b,at,lang,citation:c,pause,hero=b.me}:Props & {citation?:Citation}) {
  const [open,toggle]=useState(false);
  const [result,accept]=useState<Answer|PlaybackBusy|null>();
  useEffect(()=>{
    if(!open || result!==undefined)return;
    const controller=new AbortController();
    const query=new URLSearchParams({hero,lang,at:String(at)});
    if(c) {
      query.set('snapshot',c.snapshot);
      query.set('case_id',c.case_id);
      query.set('after',c.after?'1':'0');
    }
    const load=async()=>{
      try {
        const r=await runtimeFetch('/api/agent/'+encodeURIComponent(b.match_id)+'/cases?'+query,{signal:controller.signal});
        if(r.status===429){
          const busy=await replayLimit(r);
          if(!controller.signal.aborted)accept(busy);
          return;
        }
        const next=r.ok ? await r.json() : null;
        if(!controller.signal.aborted)accept(next && matchesCase(next,b,at,c,hero)?next:null);
      }catch{if(!controller.signal.aborted)accept(null);}
    };
    void load();
    return ()=>controller.abort();
  },[open,result,lang,at,b,c,hero]);
  const t=ten(lang);
  return <details className="cs-panel" data-cited={!!c||undefined} onToggle={e=>{
    if(e.currentTarget.open)pause?.();
    toggle(e.currentTarget.open);
  }}>
    <summary>{c?t('cited'):t('cases')}
      {c?.source && <span> · {t(c.source.tier)} · {fmt(c.source.at,true)}</span>}
      {c?.source?.action && b.names[c.source.action] && <span> · {b.names[c.source.action]}</span>}
      {!c && <span> · {b.names[hero]??hero}</span>}
    </summary>
    {open && (result instanceof PlaybackBusy?
      <LimitedRead lang={lang} topic="caseRead" until={result.until} retry={()=>accept(undefined)}/>:
      result?<CaseReader data={result} lang={lang}/>:<small role="status">{t(result===null?'unavailable':'loading')}</small>)}
  </details>;
}

export function CasePanel(props:Props) {
  const {board:b,lang,at}=props;
  if(!Number.isFinite(at)||at<b.from||at>b.to)return null;
  const hero=props.hero??b.me;
  if(!b.heroes.some(h=>h.hero===hero))return null;
  const citations=hero===b.me?boundCases(props):[];
  const key=[b.match_id,hero,lang,at].join('/');
  if(citations.length)return <>{citations.map(c=><Source key={key+c.case_id} board={b} at={c.at} lang={lang} citation={c} pause={props.pause}/>)}</>;
  return b.study && at>600.5 ? <Source key={key} board={b} at={at} lang={lang} hero={hero} pause={props.pause}/>:null;
}
