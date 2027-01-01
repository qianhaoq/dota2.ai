import {useEffect, useRef, useState} from 'react';
import type {Shot, Stop} from './playback';
import type {Pick} from './director';

type Phase = 'approach'|'hold'|'finish'|'next';
type Run = {order:Pick[]; index:number; phase:Phase};

// Opt-in playback of the coach's existing order. The viewer owns the cursor
// as soon as they touch the desk. Never advance in the background.
export function useGuidedReel(shot:Shot, current:Stop|null, picks:Pick[], index:number,
    patch:(change:Partial<Shot>)=>void, play:(stop:number)=>void) {
  const [run,setRun]=useState<Run|null>(null);
  const callbacks=useRef({patch,play});
  callbacks.current={patch,play};
  const active=run?.order===picks && run.index===index && current && shot.range ? run : null;
  const hit=!!current && shot.time>=current.t;
  const end=!!shot.range && shot.time>=shot.range.to-.001;
  useEffect(()=>{
    if (!run) return;
    if (!active || !current || document.hidden) {setRun(null);return;}
    const stop=()=>{if(document.hidden)setRun(null);};
    // Changing from the opening summary to a play can unmount the
    // focused button. Escape still needs to work with focus on body.
    const escape=(e:KeyboardEvent)=>{
      if (e.key==='Escape') {setRun(null);callbacks.current.patch({playing:false});}
    };
    let timer:ReturnType<typeof setTimeout>|undefined;
    document.addEventListener('visibilitychange',stop);
    window.addEventListener('keydown',escape,true);
    if (run.phase==='hold') {
      timer=setTimeout(()=>{
        if (document.hidden) return setRun(null);
        setRun({...run,phase:'finish'});
        callbacks.current.patch({playing:true});
      },2200);
    } else if (run.phase==='next') {
      timer=setTimeout(()=>{
        if (document.hidden) return setRun(null);
        setRun({...run,index:index+1,phase:'approach'});
        callbacks.current.play(picks[index+1].index);
      },1000);
    } else if (end) {
      setRun(index+1<picks.length ? {...run,phase:'next'} : null);
    } else if (!shot.playing) {
      setRun(null);
    } else if (hit && run.phase==='approach') {
      callbacks.current.patch({time:current.t,playing:false});
      setRun({...run,phase:'hold'});
    }
    return ()=>{
      clearTimeout(timer);
      document.removeEventListener('visibilitychange',stop);
      window.removeEventListener('keydown',escape,true);
    };
  },[run,active,hit,end,index,picks,current,shot.playing]);

  return {
    phase:active?.phase,
    start:()=>{
      if (index===0 && picks.length>1) setRun({order:picks,index,phase:'approach'});
    },
    cancel:()=>{if(run)setRun(null);},
    stop:()=>{setRun(null);patch({playing:false});},
  };
}
