import React, { useCallback, useEffect, useState } from 'react';
import { AgentApiError } from '../agent/api';
import { retryDeadline } from '../agent/readDelay';
import './readRetry.css';
import { fmt, type Lang } from './playback';
import { label } from './replayCopy';

// This countdown only enables the button. Never poll or restart an AI job.
function useSecondsLeft(until:number|null){
  const [,refresh]=useState(0);
  const left=until==null ? 0 : Math.max(0,Math.ceil((until-Date.now())/1000));
  useEffect(()=>{
    if (!left || until==null) return;
    const tick=()=>refresh(n=>n+1);
    const timer=setTimeout(tick,Math.max(0,until-Date.now()-(left-1)*1000)+10);
    window.addEventListener('pageshow',tick);
    document.addEventListener('visibilitychange',tick);
    return ()=>{
      clearTimeout(timer);
      window.removeEventListener('pageshow',tick);
      document.removeEventListener('visibilitychange',tick);
    };
  },[left,until]);
  return left;
}

export function PlaybackRetry({lang, time, until, retry}: {
  lang: Lang; time: number | null; until: number | null; retry: React.MouseEventHandler<HTMLButtonElement>;
}) {
  const t=label(lang);
  const left=useSecondsLeft(until);
  return <div className="rd-read-retry" lang={lang}>
    <div role="status">
      {time!=null && <time>{fmt(time,true)}</time>}
      <strong>{t('replayBusy')}</strong>
      <p>{t('replayFree')}</p>
    </div>
    <button type="button" className="ag-btn" onClick={retry} disabled={left>0}>
      {left ? t('retryIn').replace('{n}',String(left)) : t('replayRetry')}
    </button>
  </div>;
}

// A single request can cite several records with different wait times.
// Retain the longest server deadline and keep the resolved records visible.
export function useEvidenceRetry(){
  const [attempt,increment]=useState(0);
  const [until,setUntil]=useState<number|null>();
  const failed=useCallback((error:unknown)=>{
    if(!(error instanceof AgentApiError) || error.status!==429) return;
    const end=retryDeadline(error.retryAfterSec);
    setUntil(prev=>prev==null ? end : Math.max(prev,end??0));
  },[]);
  const retry=()=>{ setUntil(undefined);increment(n=>n+1); };
  return {attempt,until,failed,retry,setUntil};
}

export function LimitedRead({lang,until,retry,topic='replayLog',pending=false}:{
  lang:Lang; until:number|null; retry:()=>void;
  topic?:'replayLog'|'caseRead'|'counterRead'; pending?:boolean;
}){
  const t=label(lang);
  const left=useSecondsLeft(until);
  return <div className="rd-limited" lang={lang} data-read={topic}>
    <span role="status"><b>{t(topic)}</b> · {t('moreReads')}</span>
    <button type="button" disabled={left>0 || pending} onClick={()=>{
      if(!pending && (until==null || Date.now()>=until)) retry();
    }}>{left ? t('retryIn').replace('{n}',String(left)) : t('retry')}</button>
  </div>;
}
