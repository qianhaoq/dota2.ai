import type {Harvest} from './playback';

export {studyGroups} from './studyGroups.js';

type Frame=[number,number,number|null,number|null,number|null,number|null];
type Point=Frame|['dead']|null;
type Action=[number,string,number|null,string|null,number|null,number];
type RecordGame={
  keys:string[];teams:number[];end:number;
  frames:Record<number,Point[]>;
  windows:({items:[number,number,string][]|null}|null)[];
  actions:Action[]|null;
  farm:Harvest[]|null;
};

// Each game uses its own samples. Do not carry a dead hero's last point or
// the other game's resources forward. At 08:00 show actions in [07:50,08:00).
export function studySide(g:RecordGame,me:string,foe:string,at:number){
  if(!Number.isSafeInteger(at)||at<0||at>1200||!(g?.end>=at)||
    g.keys?.length!==10||new Set(g.keys).size!==10||g.teams?.length!==10)return null;
  const i=g.keys.indexOf(me),j=g.keys.indexOf(foe);
  if(i<0||j<0||![2,3].includes(g.teams[i])||g.teams[i]+g.teams[j]!==5)return null;
  const row=g.frames?.[at];
  const point=(k:number):Frame|null=>{
    const p=row?.[k];
    return g.windows?.[k]&&p?.length===6&&Number.isFinite(p[0])&&Number.isFinite(p[1])?p:null;
  };
  const hero=(k:number)=>{
    const f=point(k);
    if(!f)return {dead:g.windows?.[k]&&row?.[k]?.[0]==='dead'?true:null,level:null,hp:null,max:null,mana:null};
    const number=(v:number|null)=>v!==null&&Number.isFinite(v)&&v>=0?v:null;
    return {dead:false,level:number(f[5]),hp:number(f[2]),max:number(f[3]),mana:number(f[4])};
  };
  const target=point(j);
  const distance=(k:number)=>{
    const p=point(k);
    return p&&target?Math.hypot(p[0]-target[0],p[1]-target[1]):null;
  };
  const gap=distance(i);
  const closest=g.teams.flatMap((team,k)=>{
    if(k===i||team!==g.teams[i])return [];
    const d=distance(k);
    return d===null?[]:[{seat:k,hero:g.keys[k],distance:d}];
  }).sort((a,b)=>a.distance-b.distance)[0];
  const from=Math.max(0,at-10);
  const involved=(x:number|null)=>x===i||x===j;
  const actions=g.actions?.filter(([s,type,a,,b])=>s>=from&&s<at&&
    (type==='cast'||type==='death')&&(involved(a)||involved(b)));
  const items=g.windows?.[i]?.items?.filter(([a,b])=>a<=at&&at<b).map(([,,k])=>k);
  const farm=g.farm?.filter(([s,h])=>h===i&&s>=from&&s<at);
  return {from,at,i,j,me:hero(i),enemy:hero(j),distance:gap===null?null:Math.round(gap),
    ally:closest?{...closest,distance:Math.round(closest.distance)}:null,
    farm:farm?.length?farm:null,items:items?.length?items:null,actions:actions?.length?actions:null};
}
