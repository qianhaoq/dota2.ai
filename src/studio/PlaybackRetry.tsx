import React, { useEffect, useState } from 'react';
import { fmt, type Lang } from './playback';
import { label } from './replayCopy';

// This countdown only enables the button. Never poll or restart an AI job.
export function PlaybackRetry({lang, time, until, retry}: {
  lang: Lang; time: number | null; until: number | null; retry: React.MouseEventHandler<HTMLButtonElement>;
}) {
  const t=label(lang);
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
