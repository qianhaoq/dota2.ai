import React, { lazy, Suspense, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { unobservedLevels } from '../studio/openingLevels';
import type { Lang } from '../coach/ui';
import { Face, Item, Skill } from '../studio/MatchItems';
import { CaseMap } from '../studio/CaseMap';
import { MinuteComparison, Routes, type Lane } from '../studio/LaneCompare';
import { studyName, signed, Trading, Skirmish, PointStrip } from '../studio/StudyProgress';
import { fmt } from '../studio/playback';
import { timeText } from '../studio/tenData';
import { ten, val } from '../studio/tenCopy';
import { words, type Book, type Match } from './read';
import '../studio/casePanel.css';

type Props = {book:Book; row:Match; lang:Lang};
type Section = 'lane'|'mid'|'order'|'play'|'example';
const StudyFilm=lazy(()=>import('./StudyFilm'));

function Laners({group,book,lang}:{group:Lane['lane']['ally'];book:Book;lang:Lang}) {
  const name=studyName(book.names),t=ten(lang);
  return <div className="hg-group">
    <div><span/><small>5′</small><small>10′</small><small>{t('denyHit')}</small><small>Lv.</small></div>
    {group.map(([k,a,b,d,l])=><div key={k} data-focus={k===book.hero}>
      <span><span className="hg-face"><Face hero={k} name={name(k)}/></span>{name(k)}</span>
      <b>{val(a)}</b><b>{val(b)}</b><b>{val(d)}</b><b>{val(l)}</b>
    </div>)}
  </div>;
}

function Laning({row,book,lang}:Props) {
  const t=ten(lang),s=row.laning;
  const [minute,select]=useState(10);
  if(!s)return <p className="hg-muted">{words(lang)('uncertain')}</p>;
  const columns=s.minutes?.map(a=>a.reduce((n,x)=>n+x,0));
  const bound=columns&&Math.max(1,...columns.map(Math.abs));
  const labels=['creepMoney','neutralMoney','heroMoney','towerMoney','bossMoney','runeMoney','otherMoney'] as const;
  const current=s.minutes?.[minute];
  return <>
    <div className="hg-sub"><h3>{t('openingLane')}</h3>
      <span>05:00　<b data-win={s.lane.gain5>=0}>{signed(s.lane.gain5)}</b></span>
      <span>10:00　<b data-win={s.lane.gain10>=0}>{signed(s.lane.gain10)}</b></span>
    </div>
    <div className="hg-pair">
      <Laners group={s.lane.ally} book={book} lang={lang}/>
      <Laners group={s.lane.enemy} book={book} lang={lang}/>
    </div>
    <small>{t('lanerCs')} {s.lane.ally.length!==s.lane.enemy.length&&t('unequalLane')}</small>
    {columns&&bound&&current&&<div className="hg-minute">
      <div className="hg-sub"><h3>{words(lang)('minute')}</h3>
        <span>{minute?fmt((minute-1)*60)+' – '+fmt(minute*60):t('preHornPeriod')}</span>
        <b data-win={columns[minute]>=0}>{signed(columns[minute])}</b>
      </div>
      <div className="hg-bars">
        {columns.map((n,i)=><button type="button" key={i} aria-pressed={i===minute} data-win={n>=0}
          aria-label={(i?fmt(i*60):t('preHornPeriod'))+' · '+signed(n)} onClick={()=>select(i)}>
          <i><em style={{height:Math.abs(n)*49/bound+'%'}}/></i>{i?i+'′':'⏱'}
        </button>)}
      </div>
      <div className="hg-contrib">{labels.map((k,i)=>current[i]!==0&&<span key={k}>
        {t(k)} <b data-win={current[i]>0}>{signed(current[i])}</b></span>)}</div>
      <small>{words(lang)('difference')}</small>
    </div>}
    <h3>{t('startOrder')}</h3>
    <PointStrip step={s} lang={lang} names={book.names}/>
    {!!s.trades?.length&&<>
      <h3>{t('tradeTitle')}</h3>
      <Trading step={s} lang={lang} names={book.names}/>
      <small>{t('tradeNote')}</small>
    </>}
    {s.exchange&&<details><summary>{t('deathLog')} · {fmt(s.exchange.at,true)}</summary>
      <Skirmish step={s} lang={lang} names={book.names}/></details>}
  </>;
}

function Middle({row,lang,book}:Props) {
  const t=ten(lang),w=words(lang),s=row.laning;
  const stages=row.study?.stages;
  const peak=Math.max(1,...(stages??[]).map(r=>r[4]??0));
  const name=studyName(book.names);
  const items=s?.items?.filter(([at])=>at>=600);
  return <>
    {!s&&!stages&&<p>{t('unknown')}</p>}
    {!!items?.length&&<div className="hg-items">{items.map(([at,k,used,to],i)=>
      <span key={i}><Item id={k} name={name(k)} lang={lang}/>
        <span><b>{name(k)}</b>　{timeText(at)}{used!=null&&<small>{t('exampleUse')} {timeText(used,true)}{to&&' → '+name(to)}</small>}</span>
      </span>)}</div>}
    {!!s?.periods?.length&&<>
      <h3>{t('midIncome')}</h3>
      <div className="hg-periods">{s.periods.map(stage=>
        <section key={stage.start}><b>{fmt(stage.start)} – {fmt(stage.end)}</b>
          <Routes stage={stage} items={s.items} hero={book.hero} lang={lang} names={book.names}/>
        </section>)}
      </div>
      <small>{t('samplingNote')} {t('routeNote')}</small>
    </>}
    {stages&&<>
      <h3>{w('through')}</h3>
      <div className="hg-stages">
        <div><time/><span>Lv.</span><span>{w('lh')}</span><span>{t('net')}</span></div>
        {stages.map(([from,to,level,last,net,at])=>
          <div key={from}>
            <time>{fmt(to)}</time><span>{val(level)}</span><span>{val(last)}</span>
            <span><i style={{width:(net??0)*100/peak+'%'}}/>{val(net)} {at!=null&&<small>· {timeText(at,true)}</small>}</span>
          </div>)}
      </div>
    </>}
  </>;
}

function Build({row,book,lang}:Props){
  const name=studyName(book.names),t=ten(lang);
  const early=row.laning?.bought;
  const missing=unobservedLevels(row.skills);
  return <>
    {early&&<><h3>{t('beforeHorn')}</h3><div className="hg-line">{early.map((k,i)=>
      <Item key={i} id={k} lang={lang} name={name(k)}/>)}</div></>}
    <h3>{t('order')}</h3>
    <div className="hg-skills">{row.skills?.map(([at,k,level,l,kind],i)=>
      <span key={i} title={name(k)}>
        <small>{l==null?'—':'Lv.'+val(l)}</small>
        {kind==='talent'?<b title={name(k)}>{t(k==='special_bonus_attributes'?'statPoint':'talent')}</b>:<Skill id={k} level={level} name={name(k)} ultimate={kind==='ultimate'}/>}
        <time>{timeText(at)}</time>
      </span>)??'—'}</div>
    {!!missing?.length&&<small>Lv.{missing.join(', ')} · {t('pointGap')}</small>}
    <h3>{t('timing')}</h3><small>{words(lang)('first')}</small>
    <div className="hg-items">{row.gear?.map(([at,k],i)=>
      <span key={i}><Item id={k} name={name(k)} lang={lang}/><span>{name(k)}<small>{timeText(at,true)}</small></span></span>)??'—'}</div>
    {row.laning?.support&&<>
      <h3>{t('support')} · 0–10′</h3>
      <div className="hg-line">{row.laning.support.map(([at,k],i)=>
        <span key={i}><Item id={k} name={name(k)} lang={lang}/> {timeText(at,true)}</span>)}</div>
    </>}
  </>;
}

function Play({row,book,lang}:Props) {
  const name=studyName(book.names),t=ten(lang),w=words(lang);
  if(!row.study)return null;
  const p=row.study.play;
  const action=([when,k,to]:[number,string,string|null],i:number)=>
    <div className="hg-action" key={i}>
      <time>{fmt(when,true)}</time>
      {k.startsWith('item_')?<Item id={k} name={name(k)} lang={lang}/>:<Skill id={k} name={name(k)}/>}
      <span>{name(k)}{to?' → '+name(to):''}</span>
    </div>;
  return <>
    <h3>{name(row.hero)} · {t('action')}</h3>
    {action([p.at,p.action,p.target],0)}
    {p.follow?.length?<><h3>{t('logAfter')}</h3>{p.follow.map(action)}</>:null}
    {p.scene?<CaseMap sample={p.scene} hero={row.hero} target={p.target} at={p.at} name={name} lang={lang}/>:<small>{w('map')}</small>}
    <small>{t('noVision')}</small>
  </>;
}

function Compare({row,book,lang}:Props) {
  const t=ten(lang),w=words(lang),name=studyName(book.names);
  const opponents=(r:Match)=>r.laning?.lane.enemy.map(([key])=>key)??[];
  const local=opponents(row);
  const alternatives=book.rows.filter(r=>r.match!==row.match&&r.laning&&r.role===row.role);
  const common=(r:Match)=>opponents(r).filter(k=>local.includes(k)).length;
  alternatives.sort((a,b)=>common(b)-common(a));
  const [peer,pick]=useState(alternatives[0]?.match);
  const other=alternatives.find(r=>r.match===peer);
  const a=row.laning,b=other?.laning;
  if(!other||!a||!b)return <p>{t('unavailable')}</p>;
  return <div className="hg-compare tb">
    <label>{w('other')} <select value={peer} onChange={e=>pick(Number(e.target.value))}>
      {alternatives.map(r=><option value={r.match} key={r.match}>#{r.match} · {opponents(r).map(name).join(' / ')}</option>)}
    </select></label>
    <small>{common(other)?t('sameOpponents')+' · '+opponents(other).filter(k=>local.includes(k)).map(name).join(' / '):t('otherOpponents')}</small>
    <div className="hg-pair">{[a,b].map((s,i)=><div key={i}>
      <h3>{i?w('other'):w('own')} · #{i?peer:row.match}</h3>
      <Laners group={s.lane.ally} book={book} lang={lang}/>
      <Laners group={s.lane.enemy} book={book} lang={lang}/>
      <small>{t('openingLane')} · 05:00 → 10:00</small>
      <p><b>{signed(s.lane.gain5)} → {signed(s.lane.gain10)}</b></p>
      <PointStrip step={s} names={book.names} lang={lang}/>
    </div>)}</div>
    <small>{t('lanerCs')} {w('difference')}</small>
    <MinuteComparison key={peer} pair={[a,b]} lang={lang} names={book.names} hero={row.hero}/>
  </div>;
}

const section={lane:Laning,mid:Middle,order:Build,play:Play,example:Compare};
export function MatchStudy(props:Props) {
  const {row,book,lang}=props;
  const t=ten(lang),w=words(lang),name=studyName(book.names);
  const [query,update]=useSearchParams();
  const [tab,change]=useState<Section>('lane');
  const main=row.study?.clock;
  const clock=main?query.get('play'):null;
  const view=clock?'play':tab;
  const Part=section[view];
  function show(next:Section,at?:string){
    if(next==='play'&&main){
      const q=new URLSearchParams(query);
      q.set('match',String(row.match));
      q.set('play',at||main);
      update(q,{replace:!!clock});
    }else{
      change(next);
      if(query.has('play')){
        const q=new URLSearchParams(query);q.delete('play');update(q);
      }
    }
  }
  const note=row.study?.zh;
  const compare=row.laning && book.rows.some(r=>r.match!==row.match&&r.laning&&r.role===row.role);
  const reading=note && (view==='lane'?note.lane:view==='mid'?note.mid:view==='play'&&!clock?note.test:null);
  const linked=(s:string)=>!main?s:s.split(/(\d+:\d\d(?:\.\d+)?)/g).map((part,i)=>
    i%2===1?<button key={i} className="hg-link" type="button" onClick={()=>show('play',part)}>{part}</button>:part);
  const fallback=row.laning?.lane.enemy.map(([k])=>name(k)).join(' · ');
  const roster=row.roster;
  return <article className="hg-card" data-match={row.match}>
    <header>
      <div className="hg-meta">
        <b>{t(row.tier)}</b>
        <span>{lang==='zh'?row.role+t('position'):t('position')+' '+row.role}</span>
        <time>{fmt(row.duration)}</time>
        <span>#{row.match}</span>
      </div>
      <h2>{lang==='zh'&&note?note.headline:name(row.hero)+(fallback?'　vs. '+fallback:'')}</h2>
      <div className="hg-meta">
        <b data-win={row.won}>{row.won==null?'—':t(row.won?'won':'lost')}</b>
        <span>{row.kda?.join(' / ')}</span>
        <span>{t('net')} <strong>{val(row.stats.net)}</strong></span>
        <span>{t('dealt')} <strong>{val(row.stats.damage)}</strong></span>
        <span>{t('total')} <strong>{val(row.stats.taken)}</strong></span>
      </div>
      {roster&&<div className="hg-lineups" aria-label={w('team')}>{(['ally','enemy'] as const).map(side=>
        <div key={side}>{roster.filter(r=>r[1]===side).map(([k])=><span key={k}
          className="hg-face" title={name(k)} data-focus={k===book.hero}><Face hero={k} name={name(k)}/></span>)}</div>)}</div>}
    </header>
    <div className="hg-nav" role="group" aria-label={t('heroStudies')}>
      {(Object.keys(section) as Section[]).filter(k=>k==='example'?compare:k!=='play'||note).map(k=>
        <button type="button" key={k} data-section={k} aria-pressed={view===k} onClick={()=>show(k)}>{w(k)}{k==='play'&&main?' · '+main:''}</button>)}
    </div>
    {lang==='zh'&&reading&&<p className="hg-copy">{view==='play'&&<b>{w('question')}　</b>}{linked(reading)}</p>}
    {view==='play'&&clock&&main?<><Suspense fallback={<p role="status">{w('loading')}</p>}>
      <StudyFilm key={[book.snapshot,row.match,lang].join('/')} main={main} clock={clock} hero={book.hero} lang={lang}
        match={row.match} snapshot={book.snapshot} choose={s=>show('play',s)}/>
    </Suspense>
      {lang==='zh'&&note&&<details><summary>{w('question')}</summary><p className="hg-copy">{linked(note.test)}</p></details>}
      <details className="hg-also"><summary>{w('extra')} · {fmt(row.study!.play.at,true)}</summary><Play {...props}/></details>
    </>:<Part {...props}/>}
    {note&&lang!=='zh'&&<details className="hg-original"><summary>{w('original')}</summary>
      <div lang="zh"><b>{note.headline}</b><p>{linked(note.lane)}</p><p>{linked(note.mid)}</p><p>{linked(note.test)}</p></div>
    </details>}
  </article>;
}
