// Standalone/offline viewer. This adapter feeds the same board, camera,
// clock, collision-aware labels and verified position rules as the match UI.
import {gunzipSync} from 'fflate';
import {stage} from './battleStage';
import {defaultCamera, healthRatio, limit, type Camera, type Playback, type ReplayEvent, type Sample,type Wave,type Harvest} from './playback';
import {castCue} from './sceneFacts';
export {studyMinute} from './studyMinute';
export {studySide,studyGroups} from './studyPair';

type Point=[number,number,number|null,number|null,number|null,number|null]|['dead']|null;
export type StudyGame={
  half:number;end:number;teams:number[];keys:string[];
  frames:Record<number,Point[]>;
  fronts?:Record<number,Wave[]>|null;farm?:Harvest[]|null;
  windows:({controls:[number,number,string][]|null;items?:[number,number,string][]|null}|null)[];
  actions:[number,'cast'|'item_use'|'death',number|null,string|null,number|null,number][];
  towers:[number,number,string,string,number][];
  wards:[number,number|null,number,'o'|'s',number,number,number|null,number][]|null;
};

export function unpack(el:HTMLElement) {
  const ascii=atob(el.textContent??'');
  const bytes=new Uint8Array(ascii.length);
  for(let i=0;i<bytes.length;i++)bytes[i]=ascii.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(gunzipSync(bytes)));
}

export function studyBoard(game:StudyGame,id:number,seat:number,names:Record<string,string>):Playback {
  const {teams,keys,frames,windows,actions,towers,end}=game;
  const ally=(team:number)=>team===teams[seat]?'ally' as const:'enemy' as const;
  const events:ReplayEvent[]=actions.map(([t,k,actor,key,target,j])=>({
    t,kind:k==='item_use'?'item':k,actor,target,key,ref:'log:'+k+':'+j,
  }));
  for (const [t,team,key,lane,j] of towers)events.push({t,kind:'building',key,lane,side:ally(team),ref:'log:building:'+j});
  events.sort((a,b)=>a.t-b.t);
  const len=Math.max(0,1+Math.floor(end));
  let fronts:(Wave[]|null)[]|undefined;
  if(game.fronts){
    fronts=new Array<Wave[]|null>(len).fill(null);
    const flip=teams[seat]===3;
    for(const [k,pair] of Object.entries(game.fronts)){
      const s=Number(k);
      if(!Number.isInteger(s)||s<0||s>=len||String(s)!==k||!pair)continue;
      fronts[s]=flip?pair.map((_,i)=>pair[i^1]):pair;
    }
  }
  const samplesByHero:(Sample|null)[][]=keys.map(()=>new Array<Sample|null>(len).fill(null));
  for(const [k,row] of Object.entries(frames)){
    const s=Number(k);
    if(!Number.isInteger(s)||s<0||s>=len||String(s)!==k||!row)continue;
    for(let i=0;i<keys.length;i++){
      const v=row[i];
      if(v&&v[0]!=='dead')samplesByHero[i][s]=[v[0],v[1],1,v[2],v[3],v[4],v[5]];
    }
  }
  return {status:'ok',fronts,farm:game.farm??undefined,match_id:String(id),home:teams[seat]===2?'southwest':'northeast',half:game.half,
    me:keys[seat],from:0,to:end,end:'ancient',interval:1,gaps:[],names,
    heroes:keys.map((hero,i)=>({hero,side:i===seat?'me':ally(teams[i]),icon:null,samples:samplesByHero[i],
      ...(windows[i]?{singleBody:true as const}:{}),controls:windows[i]?.controls??null,items:null,abilities:null})),
    events,facts:{players:[],hits:null,wards:game.wards?.map(([a,b,team,...rest])=>[a,b,ally(team),...rest])??null},
  };
}

type Props={game:StudyGame;id:number;seat:number;names:Record<string,string>;art:(string|null)[];
  lost:()=>void;select:(index:number)=>void};

export function build(parent:HTMLElement,props:Props) {
  const {game,id,seat,names,art}=props,b=studyBoard(game,id,seat,names);
  const scene=document.createElement('div'),host=document.createElement('div'),tags=document.createElement('div');
  scene.className='rd-scene sf-stage';
  host.className='sf-canvas';
  host.tabIndex=0;
  host.setAttribute('aria-label','3D 站位示意，方向键转动视角');
  tags.className='sf-pins';
  scene.append(host,tags);
  parent.append(scene);
  const bars=b.heroes.map(({hero,side},i)=>{
    const pin=document.createElement('button');
    pin.type='button';
    pin.hidden=true;
    pin.className=side;
    pin.dataset.seat=String(i);
    pin.title=names[hero];
    if(art[i]){
      const img=document.createElement('img');
      img.alt='';img.src=art[i]!;img.draggable=false;
      pin.append(img);
    }
    pin.append(document.createTextNode(names[hero]));
    const bar=document.createElement('i');
    pin.append(bar);tags.append(pin);
    return bar;
  });
  const engine=stage(host,b,tags,props.lost);
  let camera:Camera={...defaultCamera,zoom:.87},at=0,focus=seat,ref:string|undefined,playing=false;
  let waves=true;
  const draw=()=>{
    const shot={time:at,camera,focus,playing,rate:1,mode:'depth' as const,stop:null,inspect:true,
      wards:true,waves,eventRef:ref,frameAt:ref?at:undefined};
    bars.forEach((bar,i)=>{
      const hp=healthRatio(b,i,at);
      bar.style.width=(hp==null?0:hp*100)+'%';
      bar.parentElement!.setAttribute('aria-pressed',String(focus===i));
    });
    engine.draw(shot);
    const cue=castCue(b,shot);
    return cue?.actor!=null&&!tags.children[cue.actor].hasAttribute('hidden')?cue:null;
  };
  function rotate(start:Camera,x:number,y:number){
    camera={...start,yaw:start.yaw+x*.009,pitch:limit(start.pitch+y*.006,.35,1.39)};
    draw();
  }
  let drag:{id:number;x:number;y:number;moving:boolean;seat?:string;start:Camera}|undefined;
  scene.onpointerdown=e=>{
    if(e.button!==0||drag)return;
    const seat=(e.target as HTMLElement).closest('button')?.dataset.seat;
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,moving:false,seat,start:camera};
    scene.setPointerCapture(e.pointerId);
  };
  scene.onpointermove=e=>{
    const d=drag;
    if(!d||e.pointerId!==d.id)return;
    const x=e.clientX-d.x,y=e.clientY-d.y;
    if(d.moving||Math.hypot(x,y)>5){d.moving=true;rotate(d.start,x,y);}
  };
  scene.onpointerup=e=>{
    if(!drag||e.pointerId!==drag.id)return;
    if(!drag.moving){
      const seat=drag.seat==null?engine.pick(e.clientX,e.clientY):Number(drag.seat);
      if(seat!=null)props.select(seat);
    }
    drag=undefined;
  };
  scene.addEventListener('lostpointercapture',()=>{drag=undefined;});
  scene.onclick=e=>{
    e.stopPropagation();
    const i=(e.target as HTMLElement).closest('button')?.dataset.seat;
    if(!e.detail&&i!=null)props.select(Number(i));
  };
  scene.onkeydown=e=>{
    if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key))return;
    e.preventDefault();
    rotate(camera,e.key==='ArrowLeft'?-18:e.key==='ArrowRight'?18:0,e.key==='ArrowUp'?-22:e.key==='ArrowDown'?22:0);
  };
  return {scene,update(time:number,i:number,moving:boolean,anchor?:string,showWaves=true){
    waves=showWaves;
    at=time;focus=i;playing=moving;ref=anchor;
    return draw();
  },zoom(scale:number){
    camera=scale===0?{...defaultCamera,zoom:.87}:{...camera,zoom:limit(camera.zoom*scale,.38,3.25)};
    draw();
  },dispose(){
    engine.dispose();
    scene.remove();
  }};
}
