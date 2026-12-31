import React, {useEffect, useId, useRef, useState} from 'react';
import {ChevronDown, X} from '../coach/Icons';
import type {SteamScan,LocalRecording} from './localRecording';
import {label} from './replayCopy';
import {fmt,type Playback,type Lang} from './playback';

export function matchClock(raw:string, b:Pick<Playback,'from'|'to'>) {
  const m=/^(\d{1,4})[:：]([0-5]\d)(?:[.,](\d{1,3}))?$/.exec(raw.trim());
  if (!m) return null;
  const t=Number(m[1])*60+Number(m[2])+Number('0.'+(m[3] || '0'));
  return t>=b.from && t<b.to ? t : null;
}

type Props={
  b:Playback; lang:Lang; scan:SteamScan; time:number; lost:boolean; viewing:boolean;
  pause:()=>void; sync:(r:LocalRecording|null,at?:number)=>void;
};

export function RecordingControl({b,lang,scan,time,lost,viewing,pause,sync}:Props) {
  const t=label(lang);
  const [file,setFile]=useState<File>();
  const [clock,setClock]=useState('');
  const [error,setError]=useState<'steamBadClock'|'steamUnavailable'>();
  const [ready,setReady]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  const video=useRef<HTMLVideoElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const title=useId();
  const manual=b.local?.source.kind==='file';
  const state=lost ? 'steamUnavailable' : manual ? 'steamManual' :
    scan.state==='matched' ? viewing || b.local?.windows.some(([a,z])=>time>=a && time<z) ? 'steamMatched' : 'steamGap'
    : scan.state==='searching' ? 'steamSearch' : scan.state==='uncertain' ? 'steamUncertain' :
      scan.state==='missing' ? 'steamMissing' : 'steamUnavailable';

  useEffect(()=>{
    const v=video.current;
    if (!v || !file) return;
    const url=URL.createObjectURL(file);
    v.src=url;
    return ()=>{ v.pause();v.removeAttribute('src');v.load();URL.revokeObjectURL(url); };
  },[file]);

  function apply(e:React.FormEvent) {
    e.preventDefault();
    const v=video.current, at=matchClock(clock,b);
    if (!file || !v || !ready) return;
    v.pause();
    if (at==null) {setError('steamBadClock');return;}
    const zero=v.currentTime-at;
    const from=Math.max(b.from,-zero),to=Math.min(b.to,v.duration-zero);
    if (at>=to || to-from<1) {setError('steamUnavailable');return;}
    sync({source:{kind:'file',file,zero},windows:[[from,to]]},at);
    dialog.current?.close();
  }
  if (scan.state==='disabled') return null;
  return <>
    <button type="button" className="rd-note rd-recording" aria-haspopup="dialog"
      onClick={()=>{pause();dialog.current?.showModal();}}>
      {t(state)}<ChevronDown size={13}/>
    </button>
    <dialog ref={dialog} aria-labelledby={title} className="rd-record rd-recording-dialog"
      onKeyDown={e=>e.stopPropagation()} onClose={()=>{setFile(undefined);setError(undefined);setReady(false);setClock('');}}>
      <header>
        <strong id={title}>{t('steamVideo')} · #{b.match_id}</strong>
        <button type="button" aria-label={t('close')} onClick={()=>dialog.current?.close()}><X size={18}/></button>
      </header>
      {file ? <form onSubmit={apply}>
        <video ref={video} muted controls playsInline preload="metadata" disablePictureInPicture
          onLoadedMetadata={e=>{ if (Number.isFinite(e.currentTarget.duration)) setReady(true); else setError('steamUnavailable'); }}
          onError={()=>setError('steamUnavailable')}/>
        <p>{t('steamSync')}</p>
        <div>
          <label>{t('steamClock')}<input value={clock} placeholder={fmt(time)} maxLength={12}
            onFocus={()=>video.current?.pause()} onChange={e=>{setClock(e.target.value);if(ready)setError(undefined);}}/></label>
          <button className="rd-primary" type="submit" disabled={!ready}>{t('steamApply')}</button>
        </div>
        {error && <p role="alert">{t(error)}</p>}
      </form> : <>
        <p>{t(state==='steamMissing'?'steamEnable':state==='steamUncertain'?'steamReason':state)}</p>
        {b.local && <p className="rd-local-windows">{b.local.windows.map(([a,z])=>
          <span key={a}>{fmt(a)} – {fmt(z)}</span>)}</p>}
      </>}
      <footer>
        <input type="file" ref={input} accept="video/mp4,video/webm,video/quicktime" hidden
          onChange={e=>{
            const chosen=e.target.files?.[0];
            if (chosen) {setReady(false);setFile(chosen);setError(undefined);setClock('');}
            e.currentTarget.value='';
          }}/>
        <button type="button" onClick={()=>input.current?.click()}>{t('steamChoose')}</button>
        {manual ? <button type="button" onClick={()=>{sync(null);dialog.current?.close();}}>{t('steamRemove')}</button>
          : <button type="button" disabled={scan.state==='searching'} onClick={()=>{scan.retry();dialog.current?.close();}}>{t('steamRescan')}</button>}
      </footer>
      <small>{t('steamPrivacy')}</small>
    </dialog>
  </>;
}
