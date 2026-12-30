import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { runtimeFetch } from '../runtime/dota2aiRuntime';
import type { Clip, Lang, Shot } from './playback';
import { label } from './replayCopy';

type Props = {
  match: string; clip: Clip; shot: Shot; lang: Lang;
  digest?: string; cameraName?:string; toggle?:()=>void;
  update: (next: Partial<Shot>)=>void;
  failed: ()=>void;
};

/** The element's media clock is authoritative while playing. The rest of the
 * desk, including follow-up questions, always uses game seconds. */
export function ClientClip({match,clip,shot,lang,update,failed,digest,cameraName,toggle}:Props) {
  const ref=useRef<HTMLVideoElement>(null);
  const [ready,setReady]=useState(false);
  const callbacks=useRef({update,failed});
  callbacks.current={update,failed};
  const {from,to}=clip;
  useEffect(()=>{
    const video=ref.current!;
    if (digest) {
      const timeout=window.setTimeout(()=>callbacks.current.failed(),16000);
      const loaded=()=>clearTimeout(timeout);
      video.addEventListener('loadeddata',loaded);
      video.src='/api/agent/'+encodeURIComponent(match)+'/film/'+digest+'.mp4';
      return ()=>{
        clearTimeout(timeout);
        video.removeEventListener('loadeddata',loaded);
        video.pause();
        video.removeAttribute('src');
        video.load();
      };
    }
    const controller=new AbortController();
    let url:string|undefined;
    const controllerTimeout=setTimeout(()=>controller.abort(),50000);
    let alive=true;
    const load=async()=>{
      try {
        const res=await runtimeFetch('/api/agent/'+encodeURIComponent(match)+'/clip',{
          method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
          body:JSON.stringify({from,to}),
        });
        if (!res.ok || !res.headers.get('Content-Type')?.startsWith('video/webm')) throw Error();
        const blob=await res.blob();
        if (!alive) return;
        url=URL.createObjectURL(blob);
        video.src=url;
      } catch {
        if (alive) callbacks.current.failed();
      } finally { clearTimeout(controllerTimeout); }
    };
    const start=setTimeout(()=>void load(),0);
    return ()=>{
      alive=false;
      clearTimeout(start);
      clearTimeout(controllerTimeout);
      controller.abort();
      video.pause();
      video.removeAttribute('src');
      video.load();
      if(url) URL.revokeObjectURL(url);
    };
  },[match,from,to,digest]);

  useLayoutEffect(()=>{
    const video=ref.current;
    if(!ready || !video) return;
    const position=shot.time-from;
    if (position<0 || shot.time>to) return;
    if (Math.abs(video.currentTime-position)>(shot.playing && !video.paused ? .4 : .016)) video.currentTime=position;
  },[shot.time,shot.playing,ready,from,to]);
  useEffect(()=>{
    const video=ref.current!;
    if(!ready) return;
    try { video.playbackRate=shot.rate; }
    catch { callbacks.current.update({rate:1}); }
  },[ready,shot.rate]);
  useEffect(()=>{
    if(!ready) return;
    const video=ref.current!;
    if (!shot.playing) {video.pause();return;}
    let raf=0,last=0,closed=false;
    const tick=(now:number)=>{
      if (closed || video.ended) return;
      if (!video.seeking && now-last>32) {
        last=now;
        callbacks.current.update({time:Math.min(to,from+video.currentTime)});
      }
      raf=requestAnimationFrame(tick);
    };
    const hide=()=>{if(document.hidden) callbacks.current.update({playing:false});};
    document.addEventListener('visibilitychange',hide);
    void video.play().then(()=>{ if (!closed) raf=requestAnimationFrame(tick); })
      .catch(()=>{ if (!closed) callbacks.current.update({playing:false}); });
    return ()=>{
      closed=true;
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange',hide);
    };
  },[ready,shot.playing,from,to]);

  return <div className="rd-client-clip">
    {!ready && <span role="status">{label(lang)(digest?'loadingFilm':'cutting')}</span>}
    <video ref={ref} muted playsInline preload="auto" disablePictureInPicture onClick={toggle}
      aria-label={[label(lang)('footage'),cameraName].filter(Boolean).join(' · ')}
      onLoadedMetadata={e=>{
        const duration=e.currentTarget.duration;
        if (!Number.isFinite(duration) || Math.abs(duration-(to-from))>.15) return failed();
        setReady(true);
      }}
      onError={failed} onEnded={()=>update({time:to,playing:false})} />
  </div>;
}
