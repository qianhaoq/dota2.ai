// Offline viewer. Shares the production renderer and clock, never the
// review route, navigation, results, model or coach-selected moments.
import React,{useEffect,useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {InkMap} from '../../src/studio/InkMap';
import {EventLine,ReplayTimeline,UnitPanel} from '../../src/studio/ReplayTimeline';
import {advance,defaultCamera,fmt,limit,type Playback,type Shot} from '../../src/studio/playback';
import {mapName} from '../../src/studio/replayCopy';
import {projection, type Material, type Question} from './reading';
import '../../src/studio/desk.css';
import './reader.css';

function Game({b,question,unlocked}:{b:Playback;question:Question;unlocked:boolean}){
  const board=useMemo(()=>projection(b,question,unlocked),[b,question,unlocked]);
  const {from,to}=board;
  const anchor=question.cue??question.turns[0]?.at;
  const [shot,set]=useState<Shot>(()=>({
    time:anchor??from,playing:false,rate:1,mode:'map',camera:defaultCamera,
    focus:board.heroes.findIndex(h=>h.side==='me'),stop:null,inspect:true,
  }));
  const patch=(change:Partial<Shot>)=>set(s=>({...s,...change}));
  const seek=(n:number)=>patch({playing:false,time:limit(n,from,to)});
  const select=(i:number)=>patch({focus:i,inspect:true});
  const pause=()=>patch({playing:false});
  useEffect(()=>{
    if(!shot.playing) return;
    let previous=performance.now(), timer=0;
    const tick=(now:number)=>{
      const elapsed=now-previous;
      previous=now;
      set(s=>advance(s,elapsed,to));
      timer=requestAnimationFrame(tick);
    };
    timer=requestAnimationFrame(tick);
    const stop=()=>{if(document.hidden)pause();};
    document.addEventListener('visibilitychange',stop);
    return ()=>{cancelAnimationFrame(timer);document.removeEventListener('visibilitychange',stop);};
  },[shot.playing,to]);
  const toggle=()=>patch({
    playing:!shot.playing,
    time:shot.time>=to ? (anchor && !unlocked ? Math.max(from,to-10) : from) : shot.time,
  });
  const cues=question.turns.flatMap(t=>t.at!=null && t.at<=to ? [t.at] : []);
  return <div className="rd-desk">
    <div className="film-head">
      <small>{question.source==='masked'?'有采样缺口':'全图记录 · 每秒采样'}</small>
      {anchor!=null && <button onClick={()=>patch({time:Math.max(from,anchor-10),playing:true})}>往前看 10 秒</button>}
      {cues.map((t,i)=><button key={i} onClick={()=>seek(t)}>{!unlocked && t===anchor?'回到 ':''}{fmt(t,t%1!==0)}</button>)}
    </div>
    <div className="film-stage">
      <div className="film-map">
        <InkMap board={board} shot={shot} lang="zh" onSelect={select}/>
      </div>
      <div className="film-roster">
        <div className="film-sides">
          {(['ally','enemy'] as const).map(side=><div key={side} className={side}>
            {board.heroes.map((u,i)=>(u.side==='enemy')!==(side==='enemy') ? null :
              <button key={i} aria-pressed={i===shot.focus} onClick={()=>select(i)}>
                {mapName(board,u.hero,'zh')}
              </button>)}
          </div>)}
        </div>
        {shot.inspect&&<UnitPanel b={board} shot={shot} lang="zh" close={()=>patch({inspect:false})}/>}
      </div>
    </div>
    <EventLine b={board} shot={shot} lang="zh" jump={seek} pause={pause}/>
    <ReplayTimeline b={board} shot={shot} lang="zh" stops={[]} jump={seek} choose={()=>{}}
      whole={()=>seek(from)} toggle={toggle} pause={pause} rate={rate=>patch({rate})}/>
  </div>;
}
function Evidence({data,c,unlocked}:{data:Material;c:Question;unlocked:boolean}) {
  const b=data.boards[String(c.match??'')];
  const tables=data.tables[c.id];
  return <>
    {b&&<Game b={b} question={c} unlocked={unlocked}/>}
    {tables?.map((table,i)=>c.id==='D10'&&!unlocked?null:
      <details className="film-data" key={i} open={i===0 || tables.length===1}>
        <summary>{table.title}</summary>
        <div><table><thead><tr>{table.headers.map((h,j)=><th key={j}>{h}</th>)}</tr></thead>
          <tbody>{table.rows.map((row,j)=><tr key={j}>{row.map((v,k)=><td key={k}>{v??'—'}</td>)}</tr>)}</tbody>
        </table></div>
      </details>)}
    {c.id==='D17'&&unlocked&&<Game b={data.boards['9100904020']} question={c} unlocked/>}
  </>;
}
const element=document.getElementById('film')!;
const root=createRoot(element);
export function present(data:Material,c:Question,unlocked:boolean){
  root.render(<Evidence key={c.id+':'+unlocked+':'+c.cue} data={data} c={c} unlocked={unlocked}/>);
}
