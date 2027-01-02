import * as THREE from 'three';
import { UNITS } from './battleCamera';
import type { Playback } from './playback';
import { waveMarkers } from './waves';
import { fieldWards } from './sceneFacts';

// Two team-coloured feet with a type-specific bead. Display sizes are fixed
// to the board, bearing no relation to the ward's range or line of sight.
export function wardPosts(scene:THREE.Scene,b:Playback) {
  const count=b.facts?.wards?.length??0;
  if (!count) return null;
  const create=(geo:THREE.BufferGeometry)=>{
    const mesh=new THREE.InstancedMesh(geo,new THREE.MeshBasicMaterial(),count);
    mesh.frustumCulled=false;
    mesh.count=0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(mesh);
    return mesh;
  };
  const base=create(new THREE.CylinderGeometry(.165,.19,.065,8));
  const pole=create(new THREE.CylinderGeometry(.024,.036,.38,6));
  const observer=create(new THREE.SphereGeometry(.124,12,8).scale(1,.82,1));
  const sentry=create(new THREE.OctahedronGeometry(.145));
  const layers=[base,pole,observer,sentry];
  const pos=new THREE.Matrix4(), tint=new THREE.Color();
  const plot=(m:THREE.InstancedMesh,x:number,y:number,z:number,c:number)=>{
    const n=m.count++;
    m.setMatrixAt(n,pos.makeTranslation(x,y,z));
    m.setColorAt(n,tint.setHex(c));
  };
  let frame='';
  return {
    update(t:number,show:boolean) {
      const wards=show?fieldWards(b,t):null;
      const next=wards?.map(w=>w[7]).join('/')??'';
      if (next===frame)return;
      frame=next;
      for (const m of layers)m.count=0;
      for(const [,,side,kind,x,y] of wards??[]) {
        const a=x/UNITS,z=-y/UNITS;
        plot(base,a,.052,z,side==='ally'?0x046251:0xa12615);
        plot(pole,a,.21,z,0x473a25);
        plot(kind==='o'?observer:sentry,a,.44,z,kind==='o'?0xffbb24:0x168aca);
      }
      for(const m of layers) {
        m.instanceMatrix.needsUpdate=true;
        if (m.instanceColor)m.instanceColor.needsUpdate=true;
      }
    },
    dispose(){for(const m of layers)m.dispose();},
  };
}

// The arc joins the two named units. It is a direction annotation, with
// neither an inferred trajectory nor travel time. All parts share buffers.
export function castArc(scene:THREE.Scene) {
  const segments=14;
  const notation=new THREE.Group();
  notation.renderOrder=7;
  scene.add(notation);
  const ink=new THREE.MeshBasicMaterial({color:0x623617,transparent:true,depthWrite:false,depthTest:false});
  const gold=new THREE.MeshBasicMaterial({color:0xffc642,transparent:true,depthWrite:false,depthTest:false});
  const stroke=(radius:number,paint:THREE.Material,order:number)=>{
    const m=new THREE.InstancedMesh(new THREE.CylinderGeometry(radius,radius,1,8),paint,segments);
    m.frustumCulled=false;m.renderOrder=order;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    notation.add(m);
    return m;
  };
  const line=stroke(.026,gold,6),edge=stroke(.044,ink,5);
  const arrow=new THREE.Mesh(new THREE.ConeGeometry(.115,.255,10),gold);
  const rim=new THREE.Mesh(new THREE.ConeGeometry(.144,.31,10),ink);
  arrow.renderOrder=8;
  rim.renderOrder=7;
  notation.add(arrow,rim);
  const tangent=new THREE.Vector3(),up=new THREE.Vector3(0,1,0), from=new THREE.Vector3(), end=new THREE.Vector3(),
    next=new THREE.Vector3(), dir=new THREE.Vector3();
  const pose=new THREE.Object3D(),lift=new THREE.Vector3(),label=new THREE.Vector3();
  return {
    update(a:THREE.Vector3|null,z:THREE.Vector3|null,elapsed:number,camera:THREE.Camera,
      width:number,heightPx:number,reserved:{x:number;y:number;w:number;h:number}[]){
      line.visible=edge.visible=arrow.visible=rim.visible=false;
      if(!a || !z || elapsed<0 || elapsed>=1.05)return;
      const span=a.distanceTo(z);
      if(span<.35)return;
      line.visible=edge.visible=arrow.visible=rim.visible=true;
      ink.opacity=gold.opacity=Math.min(1,(1.05-elapsed)*3);
      dir.subVectors(z,a).normalize();
      // At melee distance the old ground-level arrow disappeared between
      // the two portraits. Bend its label in the reading plane instead.
      const near=Math.max(0,Math.min(1,(2.8-span)/1.45));
      const pad=Math.min(.35,span*.09);
      const height=Math.min(1.4,.43+span*.13);
      lift.copy(up).applyQuaternion(camera.quaternion);
      from.copy(a).addScaledVector(dir,pad).addScaledVector(lift,.45+.77*near);
      end.copy(z).addScaledVector(dir,-pad).addScaledVector(lift,.45+.77*near);
      from.y+=.16;end.y+=.16;
      for(let i=0;i<segments;i++) {
        const u=(i+1)/segments;
        next.copy(end).addScaledVector(dir,-(span-2*pad)*(1-u)).addScaledVector(lift,4*height*u*(1-u));
        if(i%2===1 || i===6){
          label.copy(next).project(camera);
          if(Math.abs(label.z)<1)reserved.push({x:(1+label.x)*width/2,y:(1-label.y)*heightPx/2,w:14,h:14});
        }
        pose.position.copy(from).lerp(next,.5);
        pose.quaternion.setFromUnitVectors(up,tangent.subVectors(next,from).normalize());
        pose.scale.y=next.distanceTo(from)+.009;
        pose.updateMatrix();
        edge.setMatrixAt(i,pose.matrix);
        line.setMatrixAt(i,pose.matrix);
        from.copy(next);
      }
      edge.instanceMatrix.needsUpdate=line.instanceMatrix.needsUpdate=true;
      for(const head of [arrow,rim]){
        head.quaternion.copy(pose.quaternion);
        head.position.copy(end);
      }
    },
    dispose(){line.dispose();edge.dispose();},
  };
}

/** A dashed ruler joins the two *samples*. No arrowhead or spell radius. */
export function distanceRuler(scene:THREE.Scene) {
  const line=new THREE.BufferGeometry();
  const track=new THREE.BufferAttribute(new Float32Array(6),3);
  const length=new THREE.BufferAttribute(new Float32Array(2),1);
  line.setAttribute('position',track);
  line.setAttribute('lineDistance',length);
  const ink=new THREE.LineDashedMaterial({color:0x447992,dashSize:.14,gapSize:.085});
  const ruler=new THREE.Line(line,ink);
  ruler.frustumCulled=false;
  const marker=new THREE.Mesh(new THREE.RingGeometry(.45,.5,48),
    new THREE.MeshBasicMaterial({color:0x298bbe,side:THREE.DoubleSide}));
  marker.rotation.x=-Math.PI/2;
  scene.add(ruler,marker);
  return (a?:THREE.Vector3,z?:THREE.Vector3)=>{
    ruler.visible=marker.visible=!!a && !!z;
    if(!a || !z)return;
    marker.position.set(a.x,.038,a.z);
    track.setXYZ(0,a.x,.04,a.z);track.setXYZ(1,z.x,.04,z.z);
    track.needsUpdate=true;
    length.setX(1,a.distanceTo(z));length.needsUpdate=true;
  };
}

// A single double chevron marks the leading cluster average, never a full
// wave of synthetic bodies. Opposing chevrons point to the same measured tip.
export function waveSigns(scene:THREE.Scene,b:Playback){
  if(!b.fronts)return null;
  const shape=new THREE.Shape();
  shape.moveTo(0,0);
  shape.lineTo(.215,-.19);
  shape.lineTo(.215,-.31);
  shape.lineTo(0,-.13);
  shape.lineTo(-.215,-.31);
  shape.lineTo(-.215,-.19);
  shape.closePath();
  const geometry=new THREE.ShapeGeometry(shape);
  geometry.rotateX(-Math.PI/2);
  const mat=new THREE.MeshBasicMaterial({side:THREE.DoubleSide});
  const mesh=new THREE.InstancedMesh(geometry,mat,24);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled=false;
  mesh.count=0;
  scene.add(mesh);
  const m=new THREE.Matrix4(),tint=new THREE.Color();
  let clock:number|null=NaN;
  return {update(t:number,show:boolean){
    const key=show?Math.floor(t):null;
    if(key===clock)return;
    clock=key;
    mesh.count=0;
    if(!show)return;
    for(const {x,y,sw,ally} of waveMarkers(b,t)){
      const yaw=sw?-Math.PI/4:3*Math.PI/4;
      for(const step of [0,.247])for(const paper of [true,false]){
        const j=mesh.count++;
        m.makeRotationY(yaw);
        if(paper)m.scale(scaleFront);
        const offset=step-(paper ? .034:0);
        m.setPosition(x/UNITS+Math.sin(yaw)*offset,paper ? .052:.062,-y/UNITS+Math.cos(yaw)*offset);
        mesh.setMatrixAt(j,m);
        mesh.setColorAt(j,tint.setHex(paper?0xfffdf1:ally?0x006454:0xac321a));
      }
    }
    mesh.instanceMatrix.needsUpdate=true;
    if(mesh.instanceColor)mesh.instanceColor.needsUpdate=true;
  },dispose(){mesh.dispose();}};
}
const scaleFront=new THREE.Vector3(1.22,1,1.26);
