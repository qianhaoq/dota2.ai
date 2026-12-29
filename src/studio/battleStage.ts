import * as THREE from 'three';
import { type Playback, type Shot, positionAt, sampleAt, continuous, activeLink, impactAt } from './playback';
import { battleCamera, UNITS, FIELD_OF_VIEW } from './battleCamera';
import { battleBoard, softShadow } from './battleBoard';
import { layoutPins, type LabelPoint } from './battleLabels';
import type { LocalFigure } from './localFigure';

function footprint(camera:THREE.Camera, half:number) {
  const ray=new THREE.Vector3();
  return [[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,y])=>{
    ray.set(x,y,.5).unproject(camera).sub(camera.position).normalize();
    const toEdge=half*6/UNITS;
    ray.multiplyScalar(ray.y<0 ? Math.min(toEdge,-camera.position.y/ray.y) : toEdge);
    ray.add(camera.position);
    return (58+ray.x*UNITS*52/half)+','+(58+ray.z*UNITS*52/half);
  }).join(' ');
}

/** A diagram with measured pivots. The unit art faces the viewer, never an
 * invented in-game direction. The arrow identifies a logged target. */
export function stage(host: HTMLDivElement, b: Playback, tags: HTMLDivElement, onLost: () => void) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
  const canvas = renderer.domElement;
  canvas.addEventListener('webglcontextlost', onLost);
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  host.appendChild(canvas);
  const scene = new THREE.Scene();
  const inset=host.parentElement?.querySelector('[data-frustum]');
  const camera = new THREE.PerspectiveCamera(FIELD_OF_VIEW,1,.05,320);
  const hemi = new THREE.HemisphereLight(0xfff6e6,0x948879,1.76);
  const sun = new THREE.DirectionalLight(0xfff8e7,2.35);
  sun.position.set(-3,9,6);
  scene.add(hemi,sun);
  const shadowMap=softShadow();
  const board=battleBoard(scene,b,!!host.closest('[data-theme="dark"]'),shadowMap);
  const pointer=new THREE.MeshBasicMaterial({color:0xca871b,transparent:true,depthWrite:false});
  const link=new THREE.Mesh(new THREE.CylinderGeometry(.033,.033,1,8),pointer);
  const arrow=new THREE.Mesh(new THREE.ConeGeometry(.126,.26,8),pointer);
  const outline=new THREE.Mesh(new THREE.CylinderGeometry(.055,.055,1,8),
    new THREE.MeshBasicMaterial({color:0x503417,transparent:true,depthWrite:false}));
  outline.renderOrder=1;
  link.renderOrder=2;
  arrow.renderOrder=3;
  scene.add(outline,arrow);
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
    const shadow=solid(new THREE.PlaneGeometry(1.6,1.24),
      new THREE.MeshBasicMaterial({map:shadowMap,transparent:true,depthWrite:false}),.014);
    shadow.rotation.x=-Math.PI/2;
    shadow.position.set(.09,.014,-.078);
    solid(new THREE.CylinderGeometry(.29,.35,.08,12),stone,.05);
    solid(new THREE.CylinderGeometry(.29,.309,.036,12),brass,.103);
    solid(new THREE.CylinderGeometry(.268,.29,.066,12),enamel,.154);
    const token=solid(new THREE.OctahedronGeometry(.238),enamel,.45);
    token.scale.y=1.32;
    // A printed standee on a measured pivot. The same local portrait as
    // the name tag faces the reader, never an inferred hero facing.
    const portraitInk=new THREE.MeshBasicMaterial({alphaTest:.12,side:THREE.FrontSide,transparent:true});
    const figure=solid(new THREE.PlaneGeometry(1,1),portraitInk,.18);
    figure.geometry.translate(0,.5,0);
    figure.visible=false;
    const portrait=tags.children[index]?.querySelector('img')?.src;
    if (portrait) {
      const map=loader.load(portrait,texture=>{
        if(disposed) return;
        const mat=figure.material as THREE.MeshBasicMaterial;
        mat.map=texture;
        mat.needsUpdate=true;
        if(last) draw(last);
      });
      map.colorSpace=THREE.SRGBColorSpace;
      textures.push(map);
    }
    const ring = solid(new THREE.RingGeometry(.36,.407,48),
      new THREE.MeshBasicMaterial({color,side:THREE.DoubleSide}),.02);
    ring.rotation.x = -Math.PI/2;
    const halo = solid(new THREE.RingGeometry(.433,.499,64),
      new THREE.MeshBasicMaterial({color:0xffbd45,side:THREE.DoubleSide}),.03);
    halo.rotation.x=-Math.PI/2;
    const path=new THREE.BufferGeometry();
    const history=new THREE.BufferAttribute(new Float32Array(6*3),3);
    path.setAttribute('position',history);
    const trail=new THREE.Line(path,new THREE.LineBasicMaterial({color,transparent:true,opacity:.62}));
    trail.frustumCulled=false;
    scene.add(group,trail);
    return { group, figure, portraitInk, token, ring, halo, path, history, trail };
  });
  let models: ReadonlyMap<string,LocalFigure>=new Map();
  function setModels(next:ReadonlyMap<string,LocalFigure>) {
    models.forEach(f=>f.root.removeFromParent());
    models=next;
    b.heroes.forEach(({hero},i)=>{
      const asset=next.get(hero);
      if (asset) pieces[i].group.add(asset.root);
    });
  }
  const point = new THREE.Vector3();
  const body = new THREE.Vector3();
  const target = new THREE.Vector3();
  const targets:{i:number;x:number;y:number;radius:number}[]=[];
  const draw = (s: Shot) => {
    targets.length=0;
    last=s;
    const w=host.clientWidth, h=host.clientHeight;
    if (!w || !h) return;
    const {pitch}=s.camera;
    const view=battleCamera(b,s,w/h);
    const {distance:dist,yaw}=view;
    target.set(view.x,.45,view.z);
    camera.position.set(target.x+dist*Math.cos(pitch)*Math.sin(yaw), target.y+dist*Math.sin(pitch),
      target.z+dist*Math.cos(pitch)*Math.cos(yaw));
    camera.aspect=w/h;
    camera.lookAt(target);
    camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    inset?.setAttribute('points',footprint(camera,b.half));
    board.update(s.time);
    const cast=activeLink(b,s.time,s.eventRef);
    const hostBox=host.getBoundingClientRect();
    const reserved=Array.from(host.closest('.rd-scene')!.querySelectorAll(
      '.rd-perspectives,.rd-orbit,.rd-inset,.rd-note'
    ),el=>{
      const r=el.getBoundingClientRect();
      return {x:r.left-hostBox.left+r.width/2,y:r.top-hostBox.top+r.height/2,w:r.width,h:r.height};
    });
    const anchors:LabelPoint[]=[];
    const bodies:{x:number;y:number;w:number;h:number;i:number;priority:number}[]=[];
    for (let i=0;i<pieces.length;i++) {
      const {group,figure,ring,halo,trail,history,path}=pieces[i];
      const tag=tags.children[i] as HTMLButtonElement;
      const model=models.get(b.heroes[i].hero);
      figure.visible=!model && !!pieces[i].portraitInk.map;
      pieces[i].token.visible=!model && !figure.visible;
      const p=positionAt(b,i,s.time);
      group.visible=Boolean(p);
      trail.visible=Boolean(p);
      if (!p) {tag.hidden=true;tag.dataset.link='';continue;}
      group.position.set(p[0]/UNITS,0,-p[1]/UNITS);
      figure.quaternion.copy(camera.quaternion);
      const role=cast?.actor===i?'from':cast?.target===i?'to':'';
      if(tag.dataset.link!==role) tag.dataset.link=role;
      const priority=role?3:i===s.focus?2:1;
      figure.scale.setScalar(priority>1 ? 1.24 : 1.03);
      group.renderOrder=priority;
      // Reset even when only part of the piece is inside the viewport.
      pieces[i].portraitInk.opacity=1;
      ring.visible=priority>1;
      halo.visible=Boolean(impactAt(b,i,s.time) || b.heroes[i].controls?.some(([a,z])=>s.time>=a && s.time<z));
      history.setXYZ(0,group.position.x,.025,group.position.z);
      let points=1;
      for(let k=Math.floor(s.time)-1;points<6 && continuous(b,i,k);k--) {
        const prev=sampleAt(b,i,k)!;
        history.setXYZ(points++,prev[0]/UNITS,.025,-prev[1]/UNITS);
      }
      history.needsUpdate=true;
      path.setDrawRange(0,points);

      if(model) point.set(0,model.height,0);
      else point.set(0,figure.visible ? figure.scale.x : .55,0).applyQuaternion(camera.quaternion);
      point.add(group.position);point.y+=.18;point.project(camera);
      body.copy(group.position); body.y=.1; body.project(camera);
      const height=Math.abs(body.y-point.y)*h/2;
      const x=(1+body.x)*w/2, y=(2-body.y-point.y)*h/4;
      // A miniature can still be visible and selectable with its name offscreen.
      const radius=Math.max(17,height*.58);
      if (Math.abs(body.z)<=1 && x>=-radius && x<=w+radius && y>=-radius && y<=h+radius) {
        targets.push({i,x,y,radius});
        bodies.push({x,y,w:Math.max(23,height*.78),h:height+7,i,priority});
      }
      if (Math.abs(point.x)>.985 || Math.abs(point.y)>.965 || Math.abs(point.z)>1) {tag.hidden=true;continue;}
      tag.hidden=false;
      anchors.push({i,priority,x:(1+point.x)*w/2,y:(1-point.y)*h/2,tag});
    }
    // Target line identifies a command in the log. Its path is not a projectile.
    const source = cast?.actor!=null && pieces[cast.actor]?.group;
    const dest = cast?.target!=null && pieces[cast.target]?.group;
    link.visible=outline.visible=arrow.visible=false;
    if (source && source.visible && dest && dest.visible && cast) {
      dir.subVectors(dest.position,source.position);
      const length=dir.length();
      if (length>.27) {
        dir.normalize();
        link.visible=outline.visible=true;
        link.scale.y=outline.scale.y=Math.max(.08,length-.53);
        link.quaternion.setFromUnitVectors(up,dir);
        link.position.copy(source.position).lerp(dest.position,.5);
        link.position.y=.26;
        outline.quaternion.copy(link.quaternion);
        outline.position.copy(link.position);
        pointer.opacity=1-(s.time-cast.t)/1.15;
        outline.material.opacity=pointer.opacity*.9;
        arrow.visible=length>.7;
        arrow.position.copy(link.position).addScaledVector(dir,Math.max(0,length/2-.54));
        arrow.quaternion.copy(link.quaternion);
      }
    }
    // Preserve every pivot, name and health bar when two units overlap.
    for (const box of bodies) {
      const overlaps=bodies.some(other=>other.priority>box.priority &&
        Math.abs(other.x-box.x)<(other.w+box.w)*.39 && Math.abs(other.y-box.y)<(other.h+box.h)*.36);
      if (overlaps) pieces[box.i].portraitInk.opacity=.26;
    }
    layoutPins(w,h,anchors,bodies,reserved);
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
    // Dispose renderer-owned resources while borrowed figures are still in
    // the scene. The tab retains the CPU buffers and decoded bitmaps for reuse.
    board.dispose();
    shadowMap.dispose();
    textures.forEach(texture=>texture.dispose());
    canvas.removeEventListener('webglcontextlost',onLost);
    scene.traverse(obj=>{
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
        obj.geometry.dispose();
        const mats=Array.isArray(obj.material)?obj.material:[obj.material];
        mats.forEach(mat=>mat.dispose());
      }
    });
    setModels(new Map());
    renderer.dispose();
    canvas.remove();
  }, setModels };
}
