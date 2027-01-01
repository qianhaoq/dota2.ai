import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { LocalFigure } from './localFigure';
import type { Lang, Playback } from './playback';
import { label } from './replayCopy';

/** Local files live only in this match tab. The scene borrows them, so
 * toggling the map or theme does not reread a file or lose a miniature. */
export function useFigures(board:Playback) {
  const library=useMemo(()=>new Map<string,LocalFigure>(),[board]);
  const ticket=useRef(0);
  const [busy,setBusy]=useState<string|null>(null);
  const [failed,setFailed]=useState<string|null>(null);
  const [revision,refresh]=useState(0);
  useEffect(()=>{
    setBusy(null);
    setFailed(null);
    return ()=>{
      ++ticket.current;
      library.forEach(f=>f.dispose());
      library.clear();
    };
  },[library]);
  const replace=async (key:string,file:File|null)=>{
    const token=++ticket.current;
    setFailed(null);
    setBusy(key);
    try {
      const next=file ? await (await import('./localFigure')).localFigure(file) : null;
      if(ticket.current!==token){next?.dispose();return;}
      library.get(key)?.dispose();
      if(next) library.set(key,next);
      else library.delete(key);
      refresh(x=>x+1);
    } catch {
      if(ticket.current===token) setFailed(key);
    } finally {
      if(ticket.current===token) setBusy(null);
    }
  };
  const models=useMemo(()=>new Map(library),[library,revision]);
  const controls=(key:string,lang:Lang)=>{
    const t=label(lang);
    return <div className="rd-local">
      <label>
        <input type="file" accept=".glb" aria-label={t('loadModel')} disabled={!!busy}
          onChange={e=>{
            const file=e.target.files?.[0];
            e.target.value='';
            if(file) void replace(key,file);
          }}/>
        {t(busy===key?'loading':'loadModel')}
      </label>
      {models.has(key)&&<button type="button" disabled={!!busy} onClick={()=>void replace(key,null)}>{t('resetModel')}</button>}
      <small role="status">{t(failed===key?'badModel':'modelNote')}</small>
    </div>;
  };
  return {models,controls};
}
