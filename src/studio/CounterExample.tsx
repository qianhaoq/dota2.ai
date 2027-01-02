import React, { useEffect, useState } from 'react';
import type { DefenseLesson, Match } from '../study/read';
import { replayLimit, PlaybackBusy, type Lang, type Playback } from './playback';
import { LimitedRead } from './PlaybackRetry';
import { answerText } from './answerCopy';
import { ten } from './tenCopy';
import { Face } from './MatchItems';

type Example=DefenseLesson&Pick<Match,'hero'|'match'|'tier'|'role'>;
type Menu={hero:string;enemy:string;omit:string;release:string;snapshot:string;
  examples:Example[];names:Record<string,string>};
type Props={board:Playback;enemy:string;patch:string;lang:Lang;item:DefenseLesson['item']};

// Only fetched when the user opens a counter. The current match is excluded
// on both sides. The example opens on a separate clock, labelled by patch.
export function CounterExample({board:b,enemy,patch,lang,item}:Props){
  const t=answerText(lang),w=ten(lang);
  const [menu,set]=useState<Menu|PlaybackBusy>();
  const [attempt,retry]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    async function load(){
      const url='/api/agent/study/'+encodeURIComponent(b.me)+'/counters/'+encodeURIComponent(enemy);
      const query=new URLSearchParams({omit:b.match_id,lang});
      const r=await fetch(url+'?'+query,{signal:controller.signal});
      if(r.status===429){
        const busy=await replayLimit(r);
        if(!controller.signal.aborted)set(busy);
        return;
      }
      if(!r.ok)return;
      const value:Menu=await r.json();
      if(!controller.signal.aborted&&value?.hero===b.me&&value.enemy===enemy&&value.omit===b.match_id&&
        value.release&&value.snapshot&&Array.isArray(value.examples))set(value);
    }
    void load().catch(()=>{});
    return ()=>controller.abort();
  },[b.match_id,b.me,enemy,lang,attempt]);
  if(menu instanceof PlaybackBusy) return <LimitedRead lang={lang} topic="caseRead" until={menu.until}
    retry={()=>{set(undefined);retry(n=>n+1);}}/>;
  const e=menu?.examples.find(x=>x.item===item&&x.enemy===enemy&&String(x.match)!==b.match_id);
  if(!menu||!e||!e.clocks?.length||!menu.names?.[e.hero])return null;
  const q=new URLSearchParams({hero:e.hero,match:String(e.match),lang,item,vs:enemy,at:e.clocks[0],edition:menu.snapshot});
  return <a className="cc-example" target="_blank" rel="noopener" href={'/study?'+q}>
    <b>{t('watch')}</b>
    <span className="tb-face" aria-hidden="true"><Face hero={e.hero} name={menu.names[e.hero]}/></span>
    <strong>{menu.names[e.hero]}</strong>
    <span>{w(e.tier)}</span>
    <time>{e.clocks[0]}</time>
    <span data-other={menu.release!==patch||undefined}>{menu.release!==patch&&t('another')+' '}{menu.release}<span aria-hidden="true"> ↗</span></span>
  </a>;
}
