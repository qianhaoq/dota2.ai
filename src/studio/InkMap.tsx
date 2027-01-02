import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { type Playback, type Shot, type Lang, limit, positionAt, approach, healthRatio, mapLink, activeControl, impactAt } from './playback';
import { label, mapName } from './replayCopy';
import { MapTools,type Mark } from './MapTools';
import { distanceBetween,readingAt } from './playback';
import { ten,val } from './tenCopy';
import { waveMarkers } from './waves';
import { fieldWards } from './sceneFacts';
import { timeText } from './tenData';
import { ROSHAN_PITS } from '../../lib/agent/mapBounds.js';
import { INK_LANES as lanes, INK_RIVER as river, towerBearings } from './landmarks';

// A schematic, not a navigability or fog-of-war layer. World origin is in
// the centre, positive Y points up. Keep label placement deterministic on seek.
const toBoard = (v: number, b: Playback) => 300 + v / b.half * 251;
function leader(x: number,y: number,w: number,h: number,occupied: number[][]) {
  let best = { x: 0, y: 0, cost: Infinity };
  for (const offset of [0,-1,1,-2,2,-3,3,-4,4,-5,5,-6,6]) {
    for (const dir of x<300 ? [1,-1] : [-1,1]) {
      const a = limit(dir > 0 ? x+20 : x-w-20, 9,591-w);
      const b = limit(y+offset*(h+4),h+15,582-h/2);
      const hits = occupied.filter(([u,v,width,height]) => a-4<=u+width && a+w+4>=u && Math.abs(b-v)<h/2+height).length;
      const cost = hits*500+Math.abs(b-y)+Math.min(Math.abs(x-a),Math.abs(x-a-w))*.45;
      if (cost < best.cost) best = { x:a, y:b,cost };
    }
  }
  occupied.push([best.x,best.y,w,h/2+2]);
  return best;
}

const Ground = React.memo(function Ground({ id, board }: { id: string; board: Playback }) {
  return <>
    <defs>
      <pattern id={id} width="50" height="50" patternUnits="userSpaceOnUse">
        <path d="M0 49.5 H50 M49.5 0 V50" fill="none" stroke="currentColor" opacity=".18" strokeDasharray="1 5" />
      </pattern>
      <radialGradient id={id+'fade'}>
        <stop offset=".78" stopColor="white"/><stop offset="1" stopColor="white" stopOpacity="0"/>
      </radialGradient>
      <mask id={id+'mask'}><rect width="600" height="600" fill={'url(#'+id+'fade)'} /></mask>
    </defs>
    <g mask={'url(#'+id+'mask)'} fill="none" strokeLinecap="round">
      <rect width="600" height="600" fill={'url(#'+id+')'}/>
      <path d={river} stroke="var(--rd-paper)" strokeWidth="51" opacity=".67"/>
      <path d={river} stroke="var(--rd-river)" strokeWidth="38"/>
      <path d={river} stroke="var(--rd-ally)" opacity=".2" strokeWidth="1.3" strokeDasharray="9 4 21 3 15"/>
      {ROSHAN_PITS.map(([x,y])=><g key={x} transform={'translate('+toBoard(x,board)+' '+toBoard(-y,board)+')'} stroke="var(--rd-route)">
        <circle r="10" fill="var(--rd-paper)" strokeWidth="1.5"/>
        <path d="M-6 -5 L-3 4 0 2 3 4 6 -5 0 -1Z" fill="var(--rd-route)"/>
      </g>)}
      <path d={lanes} stroke="var(--rd-route)" strokeWidth="13" opacity=".18"/>
      <path d={lanes} stroke="var(--rd-route)" strokeWidth="1.6" opacity=".62"/>
      <path d="M108 149 C178 214 269 203 248 302 S361 313 421 241 M475 452 C391 410 313 462 292 386 S188 393 139 422" stroke="var(--rd-route)" strokeWidth="2" opacity=".28" strokeDasharray="3 8"/>
      {[[118,478],[480,121]].map(([x,y])=><g key={x} transform={`translate(${x} ${y}) rotate(45)`} stroke="var(--rd-route)">
        <rect x="-17" y="-17" width="34" height="34" opacity=".44"/><rect x="-10" y="-10" width="20" height="20" opacity=".8"/>
      </g>)}
    </g>
  </>;
});

function Towers({board, time}:{board:Playback; time:number}) {
  const towers=useMemo(()=>towerBearings(board),[board]);
  return <g aria-hidden="true">
    {towers.map(({x,y,down,side},i)=>{
      const fell=down!=null && down<=time;
      const dt=down!=null ? time-down : Infinity;
      return <g key={i} transform={'translate('+toBoard(x,board)+' '+toBoard(-y,board)+')'}
        stroke={side ? 'var(--rd-'+(side==='ally'?'ally':'red')+')':'var(--rd-route)'} strokeWidth="2" fill="var(--rd-paper)">
        {fell ? <>
          <path d="M-5 -5L5 5M-5 5L5 -5" opacity=".58"/>
          {dt<4 && <circle r={9+dt*5} opacity={1-dt/4} fill="none" strokeWidth="3"/>}
        </> : <path opacity=".74" d="M-5 5L-4 -1L-6 -3V-6H-2V-4H2V-6H6V-3L4 -1L5 5Z" strokeLinejoin="round"/>}
      </g>;
    })}
  </g>;
}

export function InkMap({ board: b, shot, lang, onSelect, onPlacement }: {
  board: Playback; shot: Shot; lang: Lang; onSelect: (index: number)=>void;onPlacement?:(t:number)=>void;
}) {
  const id = 'ground'+useId().replace(/[^a-z0-9]/ig,'');
  const t = label(lang);
  const details=ten(lang);
  const wards=shot.wards!==false ? fieldWards(b,shot.time) : null;
  const waves=shot.waves!==false?waveMarkers(b,shot.time):[];
  const svg=useRef<SVGSVGElement>(null);
  const [font,setFont]=useState(18);
  const tools=!!b.facts&&!!onPlacement;
  const [wide,makeWide]=useState(false);
  const [opened,setOpen]=useState(false);
  const [choice,choose]=useState<Mark|null>(null);
  const mark=choice?.type==='ward'?wards?.find(w=>w[7]===choice.id):null;
  const target=choice?.type==='hero'?choice.id:null;
  const distance=target!=null?distanceBetween(b,shot.focus,target,shot.time):null;
  const recorded=(i:number)=>{
    const sample=readingAt(b,i,shot.time).sample!;
    return {x:toBoard(sample[0],b),y:toBoard(-sample[1],b)};
  };
  const ruler=distance!=null&&target!=null?{start:recorded(shot.focus),end:recorded(target),distance}:null;
  useLayoutEffect(()=>{
    const parent=svg.current?.parentElement;
    if(!tools||!parent||typeof ResizeObserver==='undefined')return;
    const watch=new ResizeObserver(([{contentRect:r}])=>makeWide(r.width>=r.height+138&&r.height>305));
    watch.observe(parent);
    return ()=>watch.disconnect();
  },[tools]);
  useLayoutEffect(()=>{
    const node=svg.current;
    if (!node || typeof ResizeObserver==='undefined') return;
    const resize=new ResizeObserver(([{contentRect:r}])=>{
      const size=Math.min(r.width,r.height);
      if (size>0) setFont(limit(Math.round(7900/size),18,30));
    });
    resize.observe(node);
    return ()=>resize.disconnect();
  },[]);
  const height=font+11;
  const units = useMemo(()=> {
    const dots = b.heroes.flatMap((u,i)=>{
      const pos = positionAt(b,i,shot.time);
      if (!pos) return [];
      const trail=approach(b,i,shot.time).map(p=>toBoard(p[0],b)+','+toBoard(-p[1],b));
      return [{i,x:toBoard(pos[0],b),y:toBoard(-pos[1],b),u,trail}];
    }).sort((a,c)=>Number(c.i===shot.focus)-Number(a.i===shot.focus));
    const occupied = dots.map(d=>[d.x-11,d.y,22,11]);
    for(const w of wards??[])occupied.push([toBoard(w[4],b)-10,toBoard(-w[5],b),20,10]);
    for(const w of waves)occupied.push([toBoard(w.x,b)-10,toBoard(-w.y,b),20,13]);
    return dots.map(d=>{
      const text=mapName(b,d.u.hero,lang)+(d.i===target&&distance!=null?' · '+val(distance):'');
      const natural=Array.from(text).reduce((z,c)=>z+font*(/\p{Script=Han}/u.test(c) ? 1.03 : .61),0);
      const width=Math.min(226,natural+18);
      return { ...d,text,width,natural,tag:leader(d.x,d.y,width,height,occupied) };
    });
  },[b,shot,lang,font,height,distance,target]);
  const link = mapLink(b,shot);
  const from = link && units.find(d=>d.i===link.actor), to = link && units.find(d=>d.i===link.target);
  return <>
  {tools&&<MapTools b={b} s={shot} lang={lang} wards={wards} choice={choice} choose={choose}
    wide={wide} opened={opened} setOpen={setOpen} jump={onPlacement}/>}
  <svg ref={svg} className="rd-map" viewBox={tools&&wide?'22 22 556 556':'0 0 600 600'} role="group" aria-label={t('note')}>
    <Ground id={id} board={b}/>
    <Towers board={b} time={shot.time}/>
    {waves.map(({lane,slot,sw,ally,x,y,count})=>{
      const note=[details(lane),details(ally?'ally':'rival'),details('laneAlive'),count].join(' · ');
      return <g key={'wave'+slot} className={'rd-pin rf-wave '+(ally?'ally':'enemy')} role="img" aria-label={note}
        transform={'translate('+toBoard(x,b)+' '+toBoard(-y,b)+') rotate('+(sw?45:225)+')'}>
        <title>{note}</title>
        <path d="M-8 7L0 0L8 7 M-8 14L0 7L8 14" stroke="var(--rd-paper)" strokeWidth="6" fill="none"/>
        <path d="M-8 7L0 0L8 7 M-8 14L0 7L8 14" stroke="currentColor" strokeWidth="3.3" fill="none"/>
      </g>;
    })}
    {wards?.map(([start,,team,kind,x,y,placer,id])=>{
      const mine=placer===shot.focus;
      const caption=[timeText(start,true),details(team==='ally'?'ally':'rival'),details(kind==='o'?'ward_observer':'ward_sentry'),
        placer!=null && b.names[b.heroes[placer]?.hero]].filter(Boolean).join(' · ');
      const seek=onPlacement&&start>=b.from?()=>{
        choose({type:'ward',id});setOpen(false);onPlacement(start);
      }:undefined;
      const description=seek?details('watchWard')+' · '+caption:caption;
      return <g key={id} className={'rd-pin rf-point '+team} data-kind={kind} role={seek?'button':'img'} aria-label={description}
        tabIndex={seek?0:undefined} onClick={seek} onKeyDown={seek?e=>{
          if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();seek();}
        }:undefined}
        transform={'translate('+toBoard(x,b)+' '+toBoard(-y,b)+')'}>
        <title>{description}</title>
        {seek && <circle className="mi-hit" r="17" fill="transparent"/>}
        {mine && <circle r="16" stroke="currentColor" strokeWidth="2" fill="none"/>}
        <path d="M-12 0 Q0 -17 12 0 Q0 17 -12 0Z" stroke="currentColor" fill="var(--rd-paper)" strokeWidth="2.5"/>
        {kind==='o'?<circle r="5" fill="#d99916"/>:<path d="M0 -6 6 0 0 6 -6 0Z" fill="#227dbc"/>}
      </g>;
    })}
    {mark&&<g className="mi-highlight" transform={'translate('+toBoard(mark[4],b)+' '+toBoard(-mark[5],b)+')'}>
      <circle r="21" fill="none" stroke="var(--rd-ink)" strokeWidth="2.5" strokeDasharray="7 4"/>
      <circle r="27" fill="none" stroke="var(--rd-ink)" strokeWidth="1"/>
    </g>}
    {ruler&&<g className="mi-ruler" stroke="var(--rd-ink)" strokeWidth="2" fill="none">
      <line x1={ruler.start.x} y1={ruler.start.y} x2={ruler.end.x} y2={ruler.end.y} strokeDasharray="7 5"/>
      {[ruler.start,ruler.end].map(({x,y},i)=><circle cx={x} cy={y} r="15" key={i}/>)}
    </g>}
    {units.map(({i,x,y,trail,tag,width,u})=><g key={i} className={'rd-pin '+u.side}>
      {trail.length>0 && <polyline points={x+','+y+' '+trail.join(' ')} fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth={shot.focus===i?5:3} opacity=".48" />}
      <path d={`M${x} ${y} L${tag.x+(tag.x>x?4:width-4)} ${tag.y}`} stroke="currentColor" opacity=".68" fill="none" strokeWidth="1.65" />
    </g>)}
    {from && to && link && <g className={'rd-pin '+from.u.side} pointerEvents="none">
      <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="currentColor" strokeWidth="4" strokeDasharray="7 4"/>
      <circle cx={to.x} cy={to.y} fill="none" r={16+14*(shot.time-link.t)} stroke="currentColor" strokeWidth="2.5" opacity={1-(shot.time-link.t)*.82}/>
    </g>}
    {units.slice().reverse().map(({i,x,y,u})=>{
      const selected=i===shot.focus;
      const impact=impactAt(b,i,shot.time);
      const control=impact ? [impact.kind] : activeControl(u,shot.time);
      return <g key={u.hero} className={'rd-pin rd-dot '+u.side} aria-hidden="true" onClick={()=>onSelect(i)}>
        {control?.length ? <circle fill="none" stroke={control.includes('debuff_immune')?'#b88a34':'currentColor'}
          strokeWidth="3" strokeDasharray="5 2" cx={x} cy={y} r={selected?24:14}/> : null}
        <circle fill="transparent" cx={x} cy={y} r={20}/>
        {selected && <circle cx={x} cy={y} r={20} stroke="currentColor" strokeWidth="2" fill="currentColor" fillOpacity=".08"/>}
        <circle cx={x} cy={y} r={selected?12:8} fill="currentColor" stroke="var(--rd-paper)" strokeWidth="3"/>
        {u.side==='me' && <path transform={`translate(${x} ${y})`} d="M0 -5 4 0 0 5 -4 0Z" fill="var(--rd-paper)"/>}
      </g>;
    })}
    {/* All labels stay on top of the dot hit areas. Keep a stable tab order
        when the selected hero or its map coordinates change. */}
    {units.slice().sort((a,c)=>a.i-c.i).map(({i,u,tag,text,width,natural})=>{
      const selected=i===shot.focus;
      const pct=healthRatio(b,i,shot.time);
      return <g key={u.hero} className={'rd-pin rd-unit '+u.side+(selected?' selected':'')}
          role="button" tabIndex={0} aria-label={(b.names[u.hero]||text)+' · '+t(u.side)} aria-pressed={selected}
          onClick={()=>onSelect(i)} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();e.stopPropagation();onSelect(i);}}}
          transform={`translate(${tag.x} ${tag.y})`}>
          <rect x="0" width={width} height={height+5} y={-(height+5)/2} fill="transparent"/>
          <rect className="rd-tag" width={width} height={height} y={-height/2} rx="4" fill={selected?'currentColor':'var(--rd-paper)'} />
          <text x={width/2} y={font*.345} fontSize={font} textLength={natural>width-17?width-17:undefined} lengthAdjust="spacingAndGlyphs" fontWeight={selected?760:640} textAnchor="middle"
            fill={selected?'var(--rd-paper)':'currentColor'}>{text}</text>
          {pct!=null && pct<.99 && <rect x={0} y={height/2+1} width={width*pct} height={2.6} fill="currentColor"/>}
      </g>;
    })}
  </svg></>;
}
