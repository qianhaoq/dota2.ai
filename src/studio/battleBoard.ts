import * as THREE from 'three';
import { INK_LANES, INK_RIVER, towerBearings } from './landmarks';
import type { Playback } from './playback';
import { UNITS } from './battleCamera';

/** Ink on a level relief board. Landmarks share the map's projection.
 * No invented walkable paths, height map, trees or line of sight. */
function boardPrint(dark: boolean) {
  const paper=document.createElement('canvas');
  paper.width=paper.height=2048;
  const c=paper.getContext('2d');
  if (!c) return null;
  c.scale(paper.width/502,paper.height/502);
  c.translate(-49,-49);
  c.lineJoin='round';
  const stroke=(path:Path2D,color:string,width:number,dash:number[]=[])=>{
    c.setLineDash(dash);
    c.strokeStyle=color;
    c.lineWidth=width;
    c.stroke(path);
  };
  const wash=c.createLinearGradient(55,545,545,55);
  const stops=dark?['#253934','#39423d','#392d2b']:['#b9cfc0','#ede7d8','#debeb1'];
  stops.forEach((color,i)=>wash.addColorStop(i/2,color));
  c.fillStyle=wash;
  c.fillRect(49,49,502,502);

  // Stable dry-brush grain. Never change the pattern when the camera moves.
  let seed=391;
  const random=()=> (seed=Math.imul(48271,seed)>>>0)/4294967296;
  for (let i=0;i<420;i++) {
    const x=49+random()*502,y=49+random()*502;
    const radius=5+random()*36;
    const pigment=c.createRadialGradient(x,y,0,x,y,radius);
    pigment.addColorStop(0,i%3===0?'#fff4d92a':'#40342c13');
    pigment.addColorStop(1,'#6f655000');
    c.fillStyle=pigment;
    c.fillRect(x-radius,y-radius,2*radius,2*radius);
  }
  const grid=new Path2D();
  for(let i=1;i<40;i++){
    const p=49+502*i/40;
    grid.moveTo(p,49); grid.lineTo(p,551);
    grid.moveTo(49,p); grid.lineTo(551,p);
  }
  stroke(grid,dark?'#fffbdd12':'#46362710',.26);
  const river=new Path2D(INK_RIVER), lanes=new Path2D(INK_LANES);
  stroke(river,'#394e4021',48);
  stroke(river,dark?'#968366':'#f1dbb0',43);
  stroke(river,dark?'#1a3838':'#619b96',41);
  stroke(river,dark?'#245555':'#80b9b1',37);
  stroke(river,dark?'#2e6767':'#9bccbf',28);
  c.lineCap='round';
  for (let i=0;i<16;i++) {
    c.save();
    const n=random()*24-12;
    c.translate(n,-n);
    c.lineDashOffset=random()*89;
    stroke(river,'#fcfff24a',random()*.48,[random()*12,5,3,random()*18]);
    c.restore();
  }
  stroke(lanes,'#4d351921',18);
  stroke(lanes,dark?'#88735c':'#b9a27e',14);
  stroke(lanes,dark?'#352d29':'#f9ecd0',12.2);
  stroke(lanes,dark?'#625a4e':'#c6b598',10.4);
  c.lineCap='butt';
  stroke(lanes,dark?'#817562':'#e7d7bb',9.8,[4.3,.36,5.5,.38,5,.28]);
  stroke(lanes,dark?'#2a21195e':'#75583632',.35);
  for (let i=0;i<39000;i++) {
    c.fillStyle=i%3===0?'#fffbe65e':'#382f2417';
    c.fillRect(49+random()*502,49+random()*502,.2+random()*.86,.18+random()*.32);
  }
  c.setLineDash([]);
  c.strokeStyle=dark?'#c7a365':'#b59a6c';
  c.lineWidth=1.1;
  c.strokeRect(50,50,500,500);
  c.lineWidth=.4;
  c.strokeRect(53,53,494,494);
  const texture=new THREE.CanvasTexture(paper);
  texture.colorSpace=THREE.SRGBColorSpace;
  texture.anisotropy=4;
  return texture;
}

export function softShadow(){
  const ink=document.createElement('canvas');
  ink.width=ink.height=128;
  const c=ink.getContext('2d')!;
  const g=c.createRadialGradient(64,64,0,64,64,64);
  g.addColorStop(0,'#25180fea');
  g.addColorStop(.42,'#25180f86');
  g.addColorStop(1,'#25180f00');
  c.fillStyle=g;
  c.fillRect(0,0,128,128);
  return new THREE.CanvasTexture(ink);
}

export function battleBoard(scene: THREE.Scene,b: Playback,dark: boolean,shadow: THREE.Texture) {
  const span=b.half*2/UNITS;
  const print=boardPrint(dark);
  const mat=(color:number)=>new THREE.MeshStandardMaterial({color,roughness:.74,flatShading:true});
  const oak=mat(dark?0x372f2d:0x76523b);
  const rim=mat(0xc89c53);
  const plinth=new THREE.Mesh(new THREE.BoxGeometry(span,.43,span),oak);
  plinth.position.y=-.23;
  const trim=new THREE.Mesh(new THREE.BoxGeometry(span+.016,.044,span+.016),rim);
  trim.position.y=-.09;
  const top=new THREE.Mesh(new THREE.PlaneGeometry(span,span),new THREE.MeshBasicMaterial({
    map:print,color:print?0xffffff:dark?0x37322d:0xe8decd,
  }));
  top.rotation.x=-Math.PI/2;
  scene.add(plinth,trim,top);

  const towers=towerBearings(b);
  const base=new THREE.Object3D();
  const levels:THREE.InstancedMesh[]=[];
  // One draw per layer for both sides. Each tower uses a separate pivot.
  const layer=(geometry:THREE.BufferGeometry, material:THREE.Material, y:number, tint=false, offset=0)=>{
    const mesh=new THREE.InstancedMesh(geometry,material,towers.length);
    towers.forEach((p,i)=>{
      base.position.set(p.x/UNITS+offset,y,-p.y/UNITS-offset);
      base.updateMatrix();
      mesh.setMatrixAt(i,base.matrix);
      if (tint) mesh.setColorAt(i,new THREE.Color(p.side==='ally'?0x1c7765:p.side==='enemy'?0xb9321f:0xa49a88));
    });
    // Three caches the first visible set. Capture the full standing layout
    // before a late start can shrink it and cull restored towers on rewind.
    mesh.computeBoundingSphere();
    scene.add(mesh);
    levels.push(mesh);
  };
  const slate=mat(0x494035);
  const ivory=mat(0xd4c6a7);
  const enamel=mat(0xffffff);
  layer(new THREE.PlaneGeometry(2.3,1.8).rotateX(-Math.PI/2),
    new THREE.MeshBasicMaterial({map:shadow,transparent:true,opacity:.76,depthWrite:false}),.009,false,.13);
  layer(new THREE.CylinderGeometry(.52,.66,.16,8),slate,.08);
  layer(new THREE.CylinderGeometry(.42,.53,.1,8),ivory,.21);
  layer(new THREE.CylinderGeometry(.26,.37,.44,8),enamel,.48,true);
  layer(new THREE.CylinderGeometry(.38,.28,.13,8),rim,.76);
  layer(new THREE.CylinderGeometry(.33,.38,.12,8),ivory,.885);
  layer(new THREE.OctahedronGeometry(.26).scale(1,1.5,1),enamel,1.23,true);
  const coordinates=levels.map(m=>m.instanceMatrix.array.slice());
  const down = towers.map(()=>false);
  return {
    update(time:number) {
      towers.forEach((p,i)=>{
        const fallen=p.down!=null && p.down<=time;
        if (fallen===down[i]) return;
        down[i]=fallen;
        levels.forEach((mesh,j)=>{
          // A low socket remains after the logged loss.
          if (j<2) return;
          const m=mesh.instanceMatrix;
          if (fallen) mesh.setMatrixAt(i,base.matrix.identity().makeScale(0,0,0));
          else m.array.set(coordinates[j].subarray(i*16,i*16+16),i*16);
          m.needsUpdate=true;
        });
      });
    },
    dispose(){
      print?.dispose();
      levels.forEach(m=>m.dispose());
    },
  };
}
