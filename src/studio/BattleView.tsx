import React, { useEffect, useLayoutEffect, useRef } from 'react';
import * as THREE from 'three';
import { type Camera, type Playback, type Shot, type Lang, positionAt, sampleAt, limit, continuous, activeLink, healthRatio, impactAt, fmt } from './playback';
import { useTheme } from '../coach/themeStore';
import { label, mapName, type Label } from './replayCopy';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { INK_LANES, INK_RIVER, towerBearings } from './landmarks';

/** Carry the map's landmarks across the camera switch. Overlay on a level
 * surface, including the river. The trace cannot settle elevation or paths. */
function mapSurface(dark:boolean) {
  const ink = document.createElement('canvas');
  ink.width=ink.height=1536;
  const ctx = ink.getContext('2d');
  if (!ctx) return null;
  ctx.scale(ink.width/502,ink.height/502);
  ctx.translate(-49,-49);
  ctx.lineCap='round';
  ctx.lineJoin='round';
  const stroke=(path:string,color:string,width:number,dash:number[]=[])=>{
    ctx.setLineDash(dash);
    ctx.strokeStyle=color; ctx.lineWidth=width;
    ctx.stroke(new Path2D(path));
  };
  ctx.fillStyle=dark?'#b8b08a18':'#beae8f25';
  ctx.fillRect(49,49,502,502);
  stroke(INK_RIVER, dark?'#152b2966':'#fffef980',46);
  stroke(INK_RIVER, dark?'#53969257':'#6eaba332',38);
  stroke(INK_RIVER, dark?'#eae9cc4f':'#396d6248',.45,[1,2,6,3]);
  stroke(INK_LANES,dark?'#eed6a32a':'#94735722',13);
  stroke(INK_LANES,dark?'#ffe3ad44':'#6c594837',.7);
  const surface=new THREE.CanvasTexture(ink);
  surface.colorSpace=THREE.SRGBColorSpace;
  return surface;
}

/** A spatial diagram. The replay has no reliable 3D terrain, unit facing or
 * cast trajectories. Use upright game pieces, not animated guesses about those. */
function stage(host: HTMLDivElement, b: Playback, tags: HTMLDivElement, onLost: () => void) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
  const canvas = renderer.domElement;
  canvas.addEventListener('webglcontextlost', onLost);
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  host.appendChild(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(39,1,.05,125);
  const hemi = new THREE.HemisphereLight(0xfff6de,0x918477,2.2);
  const sun = new THREE.DirectionalLight(0xfff4df,2.6);
  sun.position.set(-3,9,6);
  scene.add(hemi,sun);
  const span=b.half/250;
  const grid = new THREE.GridHelper(span,43,0x818983,0x9b9b90);
  grid.material.transparent = true;
  grid.material.opacity = .10;
  scene.add(grid);
  const surface=mapSurface(!!host.closest('[data-theme="dark"]'));
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(span,span),
    new THREE.MeshBasicMaterial({map:surface, transparent:true, opacity:surface?1:.12,depthWrite:false}));
  ground.rotation.x = -Math.PI/2;
  ground.position.y = -.012;
  ground.renderOrder=-2;
  scene.add(ground);

  const towers=towerBearings(b).map(place=>{
    const emblem = new THREE.Group();
    const color=place.side==='ally'?0x2e7465:place.side==='enemy'?0x9c3322:0x8a7b6b;
    const wall = new THREE.MeshBasicMaterial({color, transparent:true, opacity:.22});
    const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(.42,.52,.15,4),wall);
    const spire = new THREE.Mesh(new THREE.CylinderGeometry(.19,.35,.74,4),wall);
    const roof = new THREE.Mesh(new THREE.OctahedronGeometry(.25),wall);
    pedestal.position.y=.08; spire.position.y=.52; roof.position.y=1;
    emblem.add(pedestal,spire,roof);
    emblem.position.set(place.x/500,0,-place.y/500);
    scene.add(emblem);
    return {emblem,down:place.down};
  });
  const link = new THREE.Mesh(new THREE.CylinderGeometry(.018,.018,1,8),
    new THREE.MeshBasicMaterial({color:0xcea051,transparent:true,opacity:.95}));
  const up = new THREE.Vector3(0,1,0), dir=new THREE.Vector3();
  scene.add(link);
  // All dimensions below are display dimensions. Only the pivot positions
  // correspond to measured coordinates. Never infer range from piece size.
  const textures: THREE.Texture[] = [];
  let disposed=false;
  let last: Shot | undefined;
  const loader = new THREE.TextureLoader();
  const pieces = b.heroes.map((h,index)=>{
    const group = new THREE.Group();
    const color = h.side === 'enemy' ? 0xb8321c : 0x156959;
    const enamel = new THREE.MeshStandardMaterial({ color, roughness: .4, metalness: .15 });
    const brass = new THREE.MeshStandardMaterial({ color: 0xf7c380, metalness:.52,roughness:.25 });
    const stone = new THREE.MeshStandardMaterial({ color:0x32322f,roughness:.78 });
    function solid(geo: THREE.BufferGeometry, mat: THREE.Material, height: number) {
      const m = new THREE.Mesh(geo,mat); m.position.y = height; group.add(m); return m;
    }
    const shadow = solid(new THREE.CircleGeometry(.46,36),
      new THREE.MeshBasicMaterial({color:0x382c20,transparent:true,opacity:.14,depthWrite:false}),.012);
    shadow.rotation.x = -Math.PI/2;
    shadow.scale.set(1, .66, 1); shadow.position.x=.11;
    solid(new THREE.CylinderGeometry(.29,.32,.08,32),stone,.05);
    solid(new THREE.CylinderGeometry(.274,.29,.038,32),brass,.11);
    solid(new THREE.CylinderGeometry(.26,.274,.05,32),enamel,.155);
    const token=solid(new THREE.OctahedronGeometry(.238),enamel,.45);
    token.scale.y=1.32;
    // A printed standee on a measured pivot. The same local portrait as
    // the name tag faces the reader, never an inferred hero facing.
    const figure=solid(new THREE.PlaneGeometry(1,1),
      new THREE.MeshBasicMaterial({alphaTest:.36,side:THREE.FrontSide}),.18);
    figure.geometry.translate(0,.5,0);
    figure.visible=false;
    const portrait=tags.children[index]?.querySelector('img')?.src;
    if (portrait) {
      const map=loader.load(portrait,texture=>{
        if(disposed) return;
        const mat=figure.material as THREE.MeshBasicMaterial;
        mat.map=texture;
        mat.needsUpdate=true;
        figure.visible=true;
        token.visible=false;
        if(last) draw(last);
      });
      map.colorSpace=THREE.SRGBColorSpace;
      textures.push(map);
    }
    const ring = solid(new THREE.RingGeometry(.345,.382,48),
      new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide}),.02);
    ring.rotation.x = -Math.PI/2;
    const halo = solid(new THREE.RingGeometry(.41,.46,64),
      new THREE.MeshBasicMaterial({color:0xe5ae54,side:THREE.DoubleSide}),.03);
    halo.rotation.x=-Math.PI/2;
    const path=new THREE.BufferGeometry();
    const history=new THREE.BufferAttribute(new Float32Array(6*3),3);
    path.setAttribute('position',history);
    const trail=new THREE.Line(path,new THREE.LineBasicMaterial({color,transparent:true,opacity:.62}));
    trail.frustumCulled=false;
    scene.add(group,trail);
    return { group, figure, ring, halo, path, history, trail };
  });
  const point = new THREE.Vector3();
  const body = new THREE.Vector3();
  const target = new THREE.Vector3();
  const targets:{i:number;x:number;y:number;radius:number}[]=[];
  const draw = (s: Shot) => {
    targets.length=0;
    last=s;
    const w=host.clientWidth, h=host.clientHeight;
    if (!w || !h) return;
    const at = positionAt(b,s.focus,s.time) ?? sampleAt(b,s.focus,s.time);
    const origin = at ?? positionAt(b,b.heroes.findIndex(u=>u.side==='me'),s.time);
    if (origin) target.set(origin[0]/500,0,-origin[1]/500);
    else target.set(0,0,0);
    const {pitch,yaw,zoom}=s.camera;
    const dist=14/zoom;
    camera.position.set(target.x+dist*Math.cos(pitch)*Math.sin(yaw), dist*Math.sin(pitch),
      target.z+dist*Math.cos(pitch)*Math.cos(yaw));
    camera.aspect=w/h;
    camera.lookAt(target);
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    for(const {emblem,down} of towers) emblem.visible=down==null || down>s.time;
    const cast=activeLink(b,s.time,s.eventRef);
    const rects:number[][]=[[w-91,32,185,50],[54,h-35,115,48]];
    if(w>490) rects.push([w-62,h-84,124,132]);
    const anchors:{i:number;x:number;y:number;tag:HTMLButtonElement}[]=[];
    for (let i=0;i<pieces.length;i++) {
      const {group,figure,ring,halo,trail,history,path}=pieces[i];
      const tag=tags.children[i] as HTMLButtonElement;
      const p=positionAt(b,i,s.time);
      group.visible=Boolean(p);
      trail.visible=Boolean(p);
      if (!p) {tag.hidden=true;continue;}
      group.position.set(p[0]/500,0,-p[1]/500);
      figure.quaternion.copy(camera.quaternion);
      figure.scale.setScalar(i===s.focus ? 1.18 : 1.04);
      ring.visible=i===s.focus;
      halo.visible=Boolean(impactAt(b,i,s.time) || b.heroes[i].controls?.some(([a,z])=>s.time>=a && s.time<z));
      history.setXYZ(0,group.position.x,.025,group.position.z);
      let points=1;
      for(let k=Math.floor(s.time)-1;points<6 && continuous(b,i,k);k--) {
        const prev=sampleAt(b,i,k)!;
        history.setXYZ(points++,prev[0]/500,.025,-prev[1]/500);
      }
      history.needsUpdate=true;
      path.setDrawRange(0,points);

      point.set(0,figure.visible ? figure.scale.x : .55,0).applyQuaternion(camera.quaternion)
        .add(group.position);point.y+=.18;point.project(camera);
      body.copy(group.position); body.y=.1; body.project(camera);
      if (Math.abs(point.x)>.985 || Math.abs(point.y)>.965 || Math.abs(point.z)>1) {tag.hidden=true;continue;}
      tag.hidden=false;
      const height=Math.abs(body.y-point.y)*h/2;
      const x=(1+body.x)*w/2, y=(2-body.y-point.y)*h/4;
      targets.push({i,x,y,radius:Math.max(17,height*.58)});
      rects.push([x,y,Math.max(23,height*.78),height+7]);
      anchors.push({i,x:(1+point.x)*w/2,y:(1-point.y)*h/2,tag});
    }
    // Target line identifies a command in the log. Its path is not a projectile.
    const source = cast?.actor!=null && pieces[cast.actor]?.group;
    const dest = cast?.target!=null && pieces[cast.target]?.group;
    link.visible=false;
    if (source && source.visible && dest && dest.visible && cast) {
      dir.subVectors(dest.position,source.position);
      const length=dir.length();
      if (length>.02) {
        link.visible=true;
        link.scale.y=length;
        link.quaternion.setFromUnitVectors(up,dir.normalize());
        link.position.copy(source.position).lerp(dest.position,.5);
        link.position.y=.43;
        link.material.opacity=1-(s.time-cast.t)/1.15;
      }
    }

    const priority=(i:number)=>i===s.focus?2:cast?.target===i||cast?.actor===i?1:0;
    anchors.sort((a,c)=>priority(c.i)-priority(a.i));
    // Read all dimensions before any transform writes, then route the leaders.
    const sizes=anchors.map(({tag})=>[tag.offsetWidth,tag.offsetHeight]);
    anchors.forEach(({x,y,tag},i)=>{
      const [span,height]=sizes[i];
      let best={x,y,cost:Infinity};
      for (const dy of [-22,-56,-90,-124,66,100,134]) {
        for (const dx of [0,span*.58,-span*.58,span,-span]) {
          const cx=limit(x+dx,span/2+3,w-span/2-3),cy=limit(y+dy,height/2+4,h-height/2-6);
          const hits=rects.filter(([a,b,c,d])=>Math.abs(a-cx)<(c+span)/2+4&&Math.abs(b-cy)<(d+height)/2+4);
          const cost=hits.length*800+Math.hypot(cx-x,cy-y)+(cy>y?32:0);
          if (cost<best.cost) best={x:cx,y:cy,cost};
        }
      }
      rects.push([best.x,best.y,span,height]);
      const dx=x-best.x,dy=y-(best.y+height/2);
      tag.style.transform='translate('+(best.x-span/2)+'px,'+(best.y-height/2)+'px)';
      tag.style.setProperty('--stem',Math.hypot(dx,dy)+'px');
      tag.style.setProperty('--twist',Math.atan2(-dx,dy)+'rad');
    });
    renderer.render(scene,camera);
  };
  const resize = new ResizeObserver(()=>{
    if (!host.clientWidth || !host.clientHeight) return;
    renderer.setSize(host.clientWidth,host.clientHeight,false);
    if (last) draw(last);
  });
  resize.observe(host);
  renderer.setSize(host.clientWidth,host.clientHeight,false);
  function pick(clientX:number,clientY:number) {
    const {left,top}=host.getBoundingClientRect();
    let best=Infinity, hit:number|null=null;
    for(const unit of targets) {
      const d=Math.hypot((clientX-left-unit.x)*1.2,clientY-top-unit.y);
      if(d<=unit.radius && d<best){best=d;hit=unit.i;}
    }
    return hit;
  }
  return { draw, pick, dispose() {
    disposed=true;
    resize.disconnect();
    surface?.dispose();
    textures.forEach(texture=>texture.dispose());
    canvas.removeEventListener('webglcontextlost',onLost);
    scene.traverse(obj=>{
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
        obj.geometry.dispose();
        const mats=Array.isArray(obj.material)?obj.material:[obj.material];
        mats.forEach(mat=>mat.dispose());
      }
    });
    renderer.dispose();
    canvas.remove();
  } };
}

export default function BattleView({ board, shot, lang, onSelect, onMove, onLost }: {
  board: Playback; shot: Shot; lang: Lang; onSelect: (i:number)=>void;
  onMove: (camera: Camera)=>void; onLost: ()=>void;
}) {
  const container=useRef<HTMLDivElement>(null), tags=useRef<HTMLDivElement>(null);
  const origin=useDota2AiRuntime().surface==='dsh'?shareOrigin():'';
  const t=label(lang);
  const theme=useTheme();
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
  useEffect(()=>{ active.current?.draw(shot); },[shot,board,theme]);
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
        {impact ? <span className="rd-aura">{t(impact.kind)} · {fmt(impact.t,true)}</span> :
          state && <span className="rd-aura">{t(state[2] as Label)} {(state[1]-shot.time).toFixed(1)}s</span>}
        {hp!=null && <span className="rd-php"><i style={{width:hp*100+'%'}}/></span>}
      </button>;
    })}</div>
    <svg className="rd-inset" viewBox="0 0 116 116" aria-hidden="true">
      <path d="M9 9 107 107" stroke="var(--rd-river)" strokeWidth="9"/>
      <path d="M17 99 H99 V17 H17 Z M17 99 99 17" stroke="var(--rd-route)" opacity=".6" fill="none"/>
      {board.heroes.map((hero,i)=>{
        const p=positionAt(board,i,shot.time);
        if(!p) return null;
        return <circle key={i} className={'rd-pin '+hero.side} cx={58+p[0]*52/board.half} cy={58-p[1]*52/board.half}
          fill="currentColor" stroke="var(--rd-paper)" strokeWidth="1.2" r={i===shot.focus?5:3.6}/>;
      })}
    </svg>
  </div>;
}
