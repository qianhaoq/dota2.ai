import React,{lazy,Suspense,useEffect,useMemo,useState} from 'react';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { InkMap } from '../studio/InkMap';
import { Face, Item } from '../studio/MatchItems';
import { replayTicks } from '../studio/motion';
import { LimitedRead } from '../studio/PlaybackRetry';
import { defaultCamera, fmt, PlaybackBusy, replayLimit, healthRatio, limit, recentDeath, type Lang, type Shot } from '../studio/playback';
import { label } from '../studio/replayCopy';
import { studyBoard } from '../studio/studyStage';
import { studyName } from '../studio/StudyProgress';
import { ten } from '../studio/tenCopy';
import { cueEvent,cueWindow,localLog,matchesReading,matchesDefense,type RecordingData } from './cues';
import { words, type DefenseLesson } from './read';
import '../studio/desk.css';
import '../studio/field.css';
import './studyFilm.css';

const BattleView=lazy(()=>import('../studio/BattleView'));
const none=new Map();
type PlayerProps={data:RecordingData;lang:Lang;clock:string;choose:(s:string)=>void};
type Props=Omit<PlayerProps,'data'> & {match:number;hero:string;snapshot:string;main:string;defense?:DefenseLesson};

function Recording({data,clock,lang,choose}:PlayerProps) {
  const w=words(lang),t=label(lang),say=ten(lang);
  const b=useMemo(()=>{
    // Use the web app's local standees. The standalone study adapter also
    // supports an offline viewer, which must never depend on these URLs.
    const board=studyBoard(data.game,data.match,data.seat,data.names);
    for(const unit of board.heroes) unit.icon=heroByKey(unit.hero)?.internalSlug??null;
    return board;
  },[data]);
  const name=studyName(b.names);
  const window=useMemo(()=>cueWindow(data,clock),[data,clock]);
  const log=useMemo(()=>window?localLog(b,window,lang):[],[window,b,lang]);
  const [time,seek]=useState(()=>window?.start??0);
  const [focus,select]=useState(data.seat);
  const [depth,enable]=useState(true);
  const [lost,fail]=useState(false);
  const [camera,move]=useState(defaultCamera);
  const [playing,play]=useState(false);
  const [rate,speed]=useState(1);
  const [ref,mark]=useState<string>();
  const at=window?.at??0;
  const end=window?.end??0;
  const stop=(point:number,event?:string)=>{
    play(false);seek(point);mark(event);
  };
  // A first press reaches the exact log time. The next press plays the
  // outcome. Never play through the unrecorded gap to another excerpt.
  useEffect(()=>{
    if(!playing)return;
    const start=performance.now(),base=time,to=time<at?at:end;
    const draw=replayTicks(start);
    let id=0;
    const tick=(now:number)=>{
      const next=Math.min(to,base+Math.max(0,now-start)*rate/1000);
      if(draw(now)>0||next>=to)seek(next);
      if(next<to)id=requestAnimationFrame(tick);
      else play(false);
    };
    const hide=()=>{if(document.hidden)play(false)};
    document.addEventListener('visibilitychange',hide);
    id=requestAnimationFrame(tick);
    return ()=>{cancelAnimationFrame(id);document.removeEventListener('visibilitychange',hide)};
    // The starting time is captured on play. All manual seeks pause playback.
  },[playing,rate,at,end]);
  const markClock=data.cut?data.cut.clock:data.lesson.times[0].clock;
  if(!window)return <p role="status">{w('noClip')} <button type="button" onClick={()=>choose(markClock)}>{w('shot')}</button></p>;
  const {first,entries,coached}=window;
  const past=log.filter(e=>e.t<=time).slice(-4);
  const mode=depth&&!lost?'depth':'map';
  const matches=entries.filter(row=>row[0]===at).map(row=>cueEvent(b,row)).filter(r=>r!=null);
  const example='lesson' in data?data.lesson:null;
  const use=example?.times.find(u=>u.clock===clock);
  const anchor=use?.ref??(matches.length===1?matches[0]?.ref:undefined);
  const replayed=use?.note&&time>=end&&use.refs
    ?log.filter(e=>e.ref&&use.refs!.includes(e.ref)):past;
  const shot:Shot={time,playing,camera,focus,rate,mode,stop:null,range:{from:first,to:end},
    frameAt:ref?time:at,eventRef:ref??(time>=at?anchor:undefined),directed:true,inspect:focus!==data.seat,
    waves:true,wards:true};
  const point=data.game.frames[Math.floor(time)]?.[focus];
  const dead=point?.[0]==='dead'||recentDeath(b,focus,time)?.kind==='death';
  const hero=data.game.keys[focus];
  const items=data.game.windows[focus]?.items?.filter(([a,z])=>a<=time&&time<z);
  function inspect(i:number){play(false);select(i);mark(undefined)}
  const press=()=>{
    if(playing)play(false);
    else if(time>=end)stop(first);
    else {mark(undefined);play(true)}
  };
  const button=playing?t('pause'):time>=end?w('again'):time<at?w('at'):w('result');
  return <section className="hg-record rd-desk" data-clip={clock} data-match-id={data.match}>
    <div className="hg-ribbon">
      <select value={clock} aria-label={w('cuts')} onChange={e=>choose(e.target.value)}>
        {Object.keys(data.cues).sort((a,b)=>data.cues[a][0][0]-data.cues[b][0][0]).map(k=>
          <option key={k} value={k}>{k===data.cut?.clock?'◆ ':''}{k}</option>)}
      </select>
      <div className="hg-views">
        <button type="button" aria-pressed={mode==='map'} onClick={()=>enable(false)}>{t('field')}</button>
        {!lost&&<button type="button" aria-pressed={mode==='depth'} onClick={()=>enable(true)}>{t('depth')}</button>}
      </div>
    </div>
    {coached&&data.cut&&lang==='zh'&&<p className="hg-ask">{data.cut.watch}</p>}
    {use&&<p className="hg-ask">{use.note?.[0]??w('intent')}</p>}
    <div className="rd-stage">
      <div className="rd-scene" data-mode={mode}>
        {mode==='depth'?<Suspense fallback={<small>{t('loading')}</small>}>
          <BattleView board={b} lang={lang} shot={shot} onSelect={inspect} onMove={move}
            models={none} onLost={()=>fail(true)} openMap={()=>enable(false)}/>
        </Suspense>:<InkMap board={b} shot={shot} lang={lang} onSelect={inspect}/>}
        {mode==='depth'&&<button className="hg-reset" type="button" onClick={()=>move(defaultCamera)}>{t('reset')}</button>}
      </div>
    </div>
    <div className="hg-scrub">
      <time data-at={time}>{fmt(time,true)}</time>
      <input aria-label={t('play')} type="range" min={first} max={end} step={.1}
        value={time} onChange={e=>stop(limit(Number(e.target.value),first,end))}/>
      <button type="button" onClick={()=>{play(false);speed(rate===1?.5:1)}}>{rate}×</button>
    </div>
    <div className="hg-jump">
      <button className="hg-run" type="button" onClick={press}>{playing?'Ⅱ ':'▶ '}{button}</button>
      <button type="button" onClick={()=>stop(first)}>↺ {fmt(first)}</button>
      <button type="button" onClick={()=>stop(at,anchor)}>◆ {fmt(at,true)}</button>
      <button type="button" onClick={()=>stop(end)}>{fmt(end)} →</button>
    </div>
    <div className="hg-roster" aria-label={w('team')}>
      {data.game.keys.map((key,i)=>{
        const hp=healthRatio(b,i,time);
        return <button type="button" key={key} aria-pressed={focus===i} data-enemy={b.heroes[i].side==='enemy'}
          title={name(key)} aria-label={name(key)} onClick={()=>inspect(i)}>
          <span className="hg-face"><Face hero={key} name={name(key)}/></span>
          {hp!=null&&<i style={{width:hp*100+'%'}}/>}
        </button>;
      })}
    </div>
    <div className="hg-inspect">
      <b>{name(hero)}</b>
      {dead?t('fallen'):point?<>
        {point[5]!=null&&<span>Lv.{point[5]}</span>}
        {point[2]!=null&&<span>{point[2]}{point[3]!=null?' / '+point[3]:''} HP</span>}
        {point[4]!=null&&<span>{point[4]} MP</span>}
      </>:say('unknown')}
      {!!items?.length&&<div title={w('carried')+' · '+say('unplaced')}>
        {items.map(([,,k],i)=><Item key={i} id={k} name={name(k)} lang={lang}/>)}
      </div>}
    </div>
    {example&&use&&time>=at&&<small className="hg-evidence">
      {use.incoming!=null?<>{fmt(Math.floor(at)-2)}–{fmt(Math.floor(at))} · {w('beforeItem')} · {name(example.enemy)} <b>{use.incoming}</b></>:w('targetLog')}
    </small>}
    {use?.note&&time>=end&&<p className="hg-answer"><b>{w('explain')}　</b>{use.note[1]}</p>}
    <div className="hg-logged">
      {replayed.map(({t,ref,text},i)=><button type="button" key={i} aria-pressed={t===time}
        onClick={()=>stop(t,ref)}>
        <time>{fmt(t,true)}</time>{text}
      </button>)}
    </div>
    {coached&&data.cut&&lang==='zh'&&time>=end&&<p className="hg-answer"><b>{w('explain')}　</b>{data.cut.after}</p>}
    <small>{w('readout')} {items?.length?say('unplaced'):null}</small>
  </section>;
}

export default function StudyFilm({match,snapshot,lang,hero,main,clock,choose,defense}:Props){
  const w=words(lang);
  const [attempt,retry]=useState(0);
  const [result,set]=useState<RecordingData|PlaybackBusy|null>();
  useEffect(()=>{
    const controller=new AbortController();
    const {signal}=controller;
    const query=new URLSearchParams({snapshot,lang});
    async function load(){
      try {
        const path=defense?'counters/'+encodeURIComponent(defense.enemy):'plays/'+match;
        if(defense){
          query.set('item',defense.item);
          query.set('match',String(match));
        }
        const r=await fetch('/api/agent/study/'+hero+'/'+path+'?'+query,{signal});
        if(r.status===429)throw await replayLimit(r);
        if(!r.ok)throw Error();
        const value:RecordingData=await r.json();
        if(defense){
          if(!('lesson' in value)||!matchesDefense(value,hero,snapshot,match,defense))throw Error();
        }else if(!value.cut||!matchesReading(value,hero,snapshot,match,main))throw Error();
        if(!signal.aborted)set(value);
      }catch(error){if(!signal.aborted)set(error instanceof PlaybackBusy?error:null)}
    }
    void load();
    return ()=>controller.abort();
  },[hero,match,snapshot,lang,main,defense,attempt]);
  if(result instanceof PlaybackBusy)return <LimitedRead lang={lang} topic="caseRead" until={result.until}
    retry={()=>{set(undefined);retry(n=>n+1)}}/>;
  if(!result)return <p role="status">{result===null?<>{w('noClip')} <button type="button" onClick={()=>{set(undefined);retry(x=>x+1)}}>{w('retry')}</button></>:w('loading')}</p>;
  return <Recording key={clock} data={result} lang={lang} clock={clock} choose={choose}/>;
}
