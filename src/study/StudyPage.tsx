import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { heroByInput, heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { Shell } from '../coach/Shell';
import { useLang, type Lang } from '../coach/ui';
import { ChevronDown, Search, X } from '../coach/Icons';
import { Face } from '../studio/MatchItems';
import { studyName } from '../studio/StudyProgress';
import { fmt, replayLimit } from '../studio/playback';
import { LimitedRead } from '../studio/PlaybackRetry';
import { ten, val } from '../studio/tenCopy';
import { MatchStudy } from './MatchStudy';
import { fits, words, type Book, type Match } from './read';
import './study.css';

const featured = 'tidehunter';
const fold = (s:string) => s.replace(/[\s_\-'.]/g, '').toLowerCase();

function HeroPicker({book,lang,pick}:{book:Book; lang:Lang; pick:(hero:string)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const [query,search]=useState('');
  const [open,setOpen]=useState(false);
  const w=words(lang);
  const index=lang==='zh'?2:1;
  const term=fold(query);
  const exact=heroByInput(query)?.id;
  function relevance([key,en,zh]:Book['heroes'][number]){
    if(exact!=null&&heroByKey(key)?.id===exact)return 4;
    const names=[key,en,zh].map(fold);
    if(names.includes(term))return 3;
    if(names.some(s=>s.startsWith(term)))return 2;
    return names.some(s=>s.includes(term))?1:0;
  }
  const options=open?book.heroes.filter(relevance)
    .sort((a,b)=>relevance(b)-relevance(a)||a[index].localeCompare(b[index],lang)):[];
  const choose=(key:string)=>{
    dialog.current?.close();
    pick(key);
  };
  return <>
    <button type="button" className="hg-picker" aria-haspopup="dialog" onClick={()=>{
      search('');
      setOpen(true);
      dialog.current?.showModal();
      input.current?.focus();
    }}><Search size={16}/>{w('choose')}<ChevronDown size={15}/></button>
    <dialog className="hg-dialog" ref={dialog} aria-label={w('choose')} onClose={e=>{if(!e.currentTarget.open)setOpen(false)}}>
      <div className="hg-search"><Search size={18}/>
        <input type="search" placeholder={w('search')} aria-label={w('search')} ref={input} value={query}
          onChange={e=>search(e.target.value)} onKeyDown={e=>{
            if(e.key==='Enter'&&!e.nativeEvent.isComposing&&options.length){
              // Closing a modal returns focus to the opener. Do not let the
              // same keypress activate it again, even on the current hero.
              e.preventDefault();
              choose(options[0][0]);
            }
          }}/>
        <button type="button" aria-label={w('close')} onClick={()=>dialog.current?.close()}><X size={21}/></button>
      </div>
      <div className="hg-options">
        {!options.length&&<p>{w('empty')}</p>}
        {options.map(row=><button type="button" key={row[0]} onClick={()=>choose(row[0])} aria-pressed={book.hero===row[0]}>
          <span className="hg-face"><Face hero={row[0]} name={row[index]}/></span>{row[index]}
        </button>)}
      </div>
    </dialog>
  </>;
}

function Choices({book,lang,active,pick}:{book:Book;lang:Lang;active?:Match;pick:(id:number)=>void}){
  const t=ten(lang),w=words(lang),name=studyName(book.names);
  const [opponent,setOpponent]=useState('');
  const targets=(r:Match)=>r.laning?.lane.enemy.map(([k])=>k)??[];
  const all=[...new Set(book.rows.flatMap(targets))].sort((a,b)=>name(a).localeCompare(name(b),lang));
  const deep=book.reads.map(id=>book.rows.find(r=>r.match===id)!);
  const visible=book.rows.filter(r=>!opponent||targets(r).includes(opponent));
  const caption=(r:Match)=>lang==='zh' && r.study?r.study.zh.headline:
    targets(r).length?'vs. '+targets(r).map(name).join(' · '):'#'+r.match;
  const option=(r:Match)=><button key={r.match} type="button" aria-pressed={active?.match===r.match}
    className="hg-choice" data-game={r.match} onClick={()=>pick(r.match)}>
    <span className="hg-meta">
      <b data-win={r.won}>{r.won==null?'—':t(r.won?'won':'lost')}</b>
      {lang==='zh'?r.role+t('position'):t('position')+' '+r.role}
      <span>{t(r.tier)}</span>
      <time>{fmt(r.duration)}</time>
    </span>
    <strong>{caption(r)}</strong>
    <span className="hg-foes">
      {targets(r).map(key=><span className="hg-face" key={key} title={name(key)}><Face name={name(key)} hero={key}/></span>)}
      <small>#{r.match}</small>
    </span>
  </button>;
  return <aside className="hg-list" aria-label={w('pick')}>
    {deep.length>0&&<><h2>{w('deep')}</h2><div className="hg-deep">{deep.map(option)}</div></>}
    <details className="hg-pool" open={!deep.length||!active?.study}>
      <summary>{w('browse')} <b>{book.rows.length}</b></summary>
      {!!all.length&&<select value={opponent} aria-label={w('all')} onChange={e=>setOpponent(e.target.value)}>
        <option value="">{w('all')}</option>{all.map(k=><option key={k} value={k}>{name(k)}</option>)}
      </select>}
      <div className="hg-matches">{visible.map(option)}</div>
    </details>
  </aside>;
}

function Edition({book,lang,match,select}:{book:Book;lang:Lang;match:string|null;select:(key:string,m?:number)=>void}){
  const t=ten(lang),w=words(lang);
  const [params]=useSearchParams();
  const moment=params.get('play');
  const id=match??String(book.reads[0]??book.rows[0].match);
  const row=book.rows.find(r=>String(r.match)===id);
  const article=useRef<HTMLDivElement>(null);
  const name=studyName(book.names);
  const pick=(m:number)=>{
    select(book.hero,m);
    if(window.matchMedia('(max-width: 850px)').matches) {
      requestAnimationFrame(()=>article.current?.scrollIntoView({block:'start'}));
    }
  };
  return <>
    <div className="hg-title">
      <div className="hg-face"><Face hero={book.hero} name={name(book.hero)}/></div>
      <div>
        <small>{t('heroStudies')}　·　{book.release}</small>
        <h1>{name(book.hero)}</h1>
      </div>
      <HeroPicker book={book} lang={lang} pick={hero=>select(hero)}/>
    </div>
    {!params.has('item')&&lang==='zh'&&book.question&&row?.study&&(!moment||moment===row.study.clock)&&
      <p className="hg-question">{book.question}</p>}
    <div className="hg-grid">
      <Choices book={book} lang={lang} active={row} pick={pick}/>
      <div className="hg-main" ref={article}>
        {row?<MatchStudy key={row.match} row={row} book={book} lang={lang} />:
          <p role="status">{w('missing')} <button type="button" onClick={()=>select(book.hero)}>{w('browse')}</button></p>}
      </div>
    </div>
    <details className="hg-foot"><summary>{w('ladder')} · {book.heroes.length} {w('heroes')} · {book.games} {w('matches')} · {val(book.records)} {w('records')}</summary>
      <p>{w('source')} {w('details')}</p></details>
  </>;
}

export default function StudyPage(){
  const { lang }=useLang(),w=words(lang);
  const [params,update]=useSearchParams();
  const hero=params.get('hero')??featured;
  const [result,setResult]=useState<{key:string;data?:Book;until?:number|null}>();
  const [attempt,retry]=useState(0);
  const key=JSON.stringify([lang,hero,attempt]);
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    async function load(){
      try {
        if(!/^[a-z][a-z0-9_]{1,50}$/.test(hero))throw Error();
        const res=await fetch('/api/agent/study/'+hero+'?lang='+lang,{signal});
        if(res.status===429){
          const {until}=await replayLimit(res);
          if(!signal.aborted)setResult({key,until});
          return;
        }
        if(!res.ok)throw Error();
        const data:Book=await res.json();
        if(!fits(data,hero))throw Error();
        if(!signal.aborted)setResult({key,data});
      } catch {
        if(!signal.aborted)setResult({key});
      }
    }
    void load();
    return ()=>controller.abort();
  },[hero,key,lang]);
  function select(h:string,id?:number) {
    const q=new URLSearchParams({lang,hero:h});
    if(id)q.set('match',String(id));
    update(q);
  }
  return <Shell wide>
    <div className="hero-guide" lang={lang}>
      {result?.key!==key?<p role="status">{w('loading')}</p>:
        result.until!==undefined?<LimitedRead lang={lang} topic="caseRead" until={result.until} retry={()=>retry(n=>n+1)}/>:
        result.data?<Edition key={hero} book={result.data} lang={lang} match={params.get('match')} select={select}/>:
        <div className="hg-error" role="status"><p>{w('failed')}</p>
          <button type="button" onClick={()=>retry(n=>n+1)}>{w('retry')}</button>
          {hero!==featured&&<button type="button" onClick={()=>select(featured)}>{ten(lang)('heroStudies')}</button>}
        </div>}
    </div>
  </Shell>;
}
