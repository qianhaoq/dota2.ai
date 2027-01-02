import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { type Camera, type Playback, type Shot, type Lang, positionAt, limit, healthRatio, impactAt, fmt } from './playback';
import { stage } from './battleStage';
import { waveMarkers } from './waves';
import { fieldWards, followUp } from './sceneFacts';
import { towerBearings } from './landmarks';
import type { LocalFigure } from './localFigure';
import { useTheme } from '../coach/themeStore';
import { label, mapName, type Label } from './replayCopy';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';

export default function BattleView({ board, shot, lang, onSelect, onMove, onLost, models,openMap }: {
  board: Playback; shot: Shot; lang: Lang; onSelect: (i:number)=>void;
  models: ReadonlyMap<string,LocalFigure>;
  onMove: (camera: Camera)=>void; onLost: ()=>void;
  openMap?:()=>void;
}) {
  const container=useRef<HTMLDivElement>(null), tags=useRef<HTMLDivElement>(null);
  const origin=useDota2AiRuntime().surface==='dsh'?shareOrigin():'';
  const t=label(lang);
  const measurement=shot.measureRef ? followUp(board,shot) : null;
  const theme=useTheme();
  const towers=React.useMemo(()=>towerBearings(board),[board]);
  const active=useRef<ReturnType<typeof stage> | null>(null);
  const fingers=useRef(new Map<number,{x:number;y:number}>());
  const drag=useRef<{ x:number; y:number; start:Camera; moved:boolean; span:number; tag?:string }|null>(null);
  const span=()=>{
    const [a,b]=fingers.current.values();
    return a&&b?Math.hypot(a.x-b.x,a.y-b.y):0;
  };
  const notify = useRef(onLost); notify.current=onLost;
  useLayoutEffect(()=>{
    try { active.current=stage(container.current!,board,tags.current!,()=>notify.current()); }
    catch { notify.current(); }
    return ()=>{active.current?.dispose();active.current=null;};
  },[board,theme]);
  useLayoutEffect(()=>{ active.current?.setModels(models); },[board,theme,models]);
  useEffect(()=>{ active.current?.draw(shot); },[shot,board,theme,models]);
  const rotate=(start: Camera,x:number,y:number)=>onMove({
    ...start,yaw:start.yaw+x*.009,pitch:limit(start.pitch+y*.006,.33,1.38),
  });
  return <div className="rd-depth"
      onPointerDown={e=>{
        if(e.button!==0 || fingers.current.size>=2) return;
        fingers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
        const tag=(e.target as HTMLElement).closest('button')?.dataset.heroIndex;
        drag.current={x:e.clientX,y:e.clientY,start:shot.camera,moved:fingers.current.size>1,span:span(),tag};
        e.currentTarget.setPointerCapture(e.pointerId);
        onMove(shot.camera);
      }}
      onPointerMove={e=>{
        const d=drag.current;
        if(!d || !fingers.current.has(e.pointerId))return;
        fingers.current.set(e.pointerId,{x:e.clientX,y:e.clientY});
        if(d.span>0) {
          onMove({...d.start,zoom:limit(d.start.zoom*span()/d.span,.45,3.4)});
        } else if(d.moved || Math.hypot(e.clientX-d.x,e.clientY-d.y)>4) {
          d.moved=true;
          rotate(d.start,e.clientX-d.x,e.clientY-d.y);
        }
      }}
      onPointerUp={e=>{
        if (drag.current && !drag.current.moved && fingers.current.has(e.pointerId)) {
          const hit=drag.current.tag==null?active.current?.pick(e.clientX,e.clientY):Number(drag.current.tag);
          if(hit!=null)onSelect(hit);
        }
      }}
      onLostPointerCapture={e=>{
        if(!fingers.current.delete(e.pointerId))return;
        const [rest]=fingers.current.values();
        drag.current=rest?{...rest,start:shot.camera,moved:true,span:0}:null;
      }}>
    <div ref={container} className="rd-space" tabIndex={0} role="group" aria-label={label(lang)('tilt')}
      onKeyDown={e=>{
        if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
        e.stopPropagation(); e.preventDefault();
        rotate(shot.camera,e.key==='ArrowLeft'?-18:e.key==='ArrowRight'?18:0,e.key==='ArrowUp'?-20:e.key==='ArrowDown'?20:0);
      }} />
    <div ref={tags} className="rd-tags">{board.heroes.map((u,i)=>{
      const hp=healthRatio(board,i,shot.time);
      const impact=impactAt(board,i,shot.time);
      const state=u.controls?.filter(([a,z])=>a<=shot.time && z>shot.time)
        .sort((a,c)=>Number(a[2]==='debuff_immune')-Number(c[2]==='debuff_immune'))[0];
      return <button type="button" data-hero-index={i} hidden key={u.hero} className={'rd-pin '+u.side} aria-pressed={shot.focus===i}
        title={board.names[u.hero]}
        onClick={()=>onSelect(i)}>
        {u.icon && <img src={origin+'/renders/'+u.icon+'.webp'} alt="" draggable={false}/>}
        <span><span aria-hidden="true">{mapName(board,u.hero,lang)}</span><span className="rd-heading-hidden">{board.names[u.hero]}</span></span>
        {impact ? <span className="rd-aura" title={fmt(impact.t,true)}>{t(impact.kind)}{!measurement?.active && ' · '+fmt(impact.t,true)}</span> :
          state && <span className="rd-aura">{t(state[2] as Label)} {(state[1]-shot.time).toFixed(1)}s</span>}
        {hp!=null && <span className="rd-php"><i style={{width:hp*100+'%'}}/></span>}
      </button>;
    })}</div>
    <button type="button" className="rd-inset" title={t('field')} aria-label={t('field')+' · '+fmt(shot.time,true)}
      onPointerDown={e=>e.stopPropagation()} onClick={openMap}>
    <svg viewBox="0 0 116 116" aria-hidden="true">
      <path d="M9 9 107 107" stroke="var(--rd-river)" strokeWidth="9"/>
      <path d="M17 99 H99 V17 H17 Z M17 99 99 17" stroke="var(--rd-route)" opacity=".6" fill="none"/>
      {towers.map(({x,y,down,side},i)=>(down==null || down>shot.time) &&
        <rect key={i} x={56.5+x*52/board.half} y={56.5-y*52/board.half} width={3} height={3}
          fill={side==='ally'?'var(--rd-ally)':side==='enemy'?'var(--rd-red)':'var(--rd-route)'} opacity=".65"/>)}
      {shot.waves!==false && waveMarkers(board,shot.time).map(w=><path key={'front'+w.slot} d="M-2.5 2L0 0L2.5 2"
        transform={'translate('+(58+w.x*52/board.half)+' '+(58-w.y*52/board.half)+') rotate('+(w.sw?45:225)+')'}
        fill="none" stroke={w.ally?'var(--rd-ally)':'var(--rd-red)'} strokeWidth="1.5"/>)}
      {shot.wards!==false && fieldWards(board,shot.time)?.map((w)=><circle key={w[7]} r="1.7"
        cx={58+w[4]*52/board.half} cy={58-w[5]*52/board.half} stroke="var(--rd-paper)" strokeWidth=".6"
        fill={w[3]==='o'?'#d79622':'#147fca'}/>)}
      <polygon data-frustum="" fill="var(--rd-ink)" fillOpacity=".1" stroke="var(--rd-ink)" strokeWidth="1.25" />
      {board.heroes.map((hero,i)=>{
        const p=measurement?.active?measurement.points[i]:positionAt(board,i,shot.time);
        if(!p) return null;
        return <circle key={i} className={'rd-pin '+hero.side} cx={58+p[0]*52/board.half} cy={58-p[1]*52/board.half}
          fill="currentColor" stroke="var(--rd-paper)" strokeWidth="1.2" r={i===shot.focus?5:3.6}/>;
      })}
    </svg>
    </button>
  </div>;
}
