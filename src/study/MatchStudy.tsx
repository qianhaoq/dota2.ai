import React, { lazy, Suspense, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { unobservedLevels } from '../studio/openingLevels';
import type { Lang } from '../coach/ui';
import { answerText } from '../studio/answerCopy';
import { Face, Item, Skill } from '../studio/MatchItems';
import { LaneChart, Laners } from './LaneChart';
import { CaseMap } from '../studio/CaseMap';
import { MinuteComparison, Routes } from '../studio/LaneCompare';
import { studyName, signed, PointStrip } from '../studio/StudyProgress';
import { fmt } from '../studio/playback';
import { timeText } from '../studio/tenData';
import { ten, val } from '../studio/tenCopy';
import { words, type Book, type DefenseLesson, type Match } from './read';
import '../studio/casePanel.css';

type Props = {book:Book; row:Match; lang:Lang};
type Section = 'lane'|'mid'|'order'|'play'|'example';
const StudyFilm=lazy(()=>import('./StudyFilm'));

function Laning({row,book,lang}:Props) {
  return <LaneChart step={row.laning} book={book} lang={lang}/>;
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
  const it=answerText(lang);
  const itemMode=query.has('item');
  const defense=itemMode&&query.get('edition')===book.snapshot?row.defenses?.find(d=>
    d.item===query.get('item')&&d.enemy===query.get('vs')):undefined;
  const selected=defense&&query.get('at');
  const clock=!itemMode&&main?query.get('play'):null;
  const view=clock?'play':tab;
  const Part=section[view];
  function itemPlay(d:DefenseLesson,at=d.clocks[0]){
    const q=new URLSearchParams(query);
    q.delete('play');
    q.set('match',String(row.match));
    q.set('item',d.item);
    q.set('vs',d.enemy);
    q.set('at',at);
    q.set('edition',book.snapshot);
    update(q,{replace:itemMode});
  }
  function show(next:Section,at?:string){
    const q=new URLSearchParams(query);
    for(const k of ['item','vs','at','edition'])q.delete(k);
    if(next==='play'&&main){
      q.set('match',String(row.match));
      q.set('play',at||main);
      update(q,{replace:!!clock});
    }else{
      change(next);
      if(query.has('play')||itemMode){
        q.delete('play');update(q);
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
      <h2>{defense?<>{name(row.hero)} · {name('item_'+defense.item)}　vs. {name(defense.enemy)}</>:lang==='zh'&&note?note.headline:name(row.hero)+(fallback?'　vs. '+fallback:'')}</h2>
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
        <button type="button" key={k} data-section={k} aria-pressed={!itemMode&&view===k} onClick={()=>show(k)}>{w(k)}{k==='play'&&main?' · '+main:''}</button>)}
      {!!row.defenses?.length&&<button type="button" data-section="items" aria-pressed={itemMode}
        onClick={()=>itemPlay(row.defenses![0])}>{it('action')}</button>}
    </div>
    {itemMode&&!!row.defenses?.length&&<div className="hg-trials" role="group" aria-label={it('action')}>
      {row.defenses.map(d=><button type="button" key={d.item+'/'+d.enemy}
        aria-pressed={defense===d} onClick={()=>itemPlay(d)}>
        <Item id={d.item} name={name('item_'+d.item)} lang={lang}/>
        <span>{name(d.enemy)}</span>
        <small>{it('uses','',d.clocks.length)}</small>
      </button>)}
    </div>}
    {itemMode?defense&&selected&&defense.clocks.includes(selected)?
      <Suspense fallback={<p role="status">{w('loading')}</p>}>
        <StudyFilm key={[book.snapshot,row.match,lang,defense.item,defense.enemy].join('/')} hero={book.hero}
          lang={lang} defense={defense} match={row.match} snapshot={book.snapshot} main={defense.clocks[0]}
          clock={selected} choose={s=>itemPlay(defense,s)}/>
      </Suspense>:<p role="status">{w('noClip')}</p>:<>
    {lang==='zh'&&reading&&<p className="hg-copy">{view==='play'&&<b>{w('question')}　</b>}{linked(reading)}</p>}
    {view==='play'&&clock&&main?<><Suspense fallback={<p role="status">{w('loading')}</p>}>
      <StudyFilm key={[book.snapshot,row.match,lang].join('/')} main={main} clock={clock} hero={book.hero} lang={lang}
        match={row.match} snapshot={book.snapshot} choose={s=>show('play',s)}/>
    </Suspense>
      {lang==='zh'&&note&&clock===main&&<details><summary>{w('question')}</summary><p className="hg-copy">{linked(note.test)}</p></details>}
      <details className="hg-also"><summary>{w('extra')} · {fmt(row.study!.play.at,true)}</summary><Play {...props}/></details>
    </>:<Part {...props}/>}
    {note&&lang!=='zh'&&<details className="hg-original"><summary>{w('original')}</summary>
      <div lang="zh"><b>{note.headline}</b><p>{linked(note.lane)}</p><p>{linked(note.mid)}</p><p>{linked(note.test)}</p></div>
    </details>}
    </>}
  </article>;
}
