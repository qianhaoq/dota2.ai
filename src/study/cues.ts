import { buildingText, eventText } from '../studio/replayCopy';
import { ten } from '../studio/tenCopy';
import { studyName } from '../studio/StudyProgress';
import type { Lang, Playback, ReplayEvent } from '../studio/playback';
import type { DefenseLesson } from './read';
import type { StudyGame } from '../studio/studyStage';

type Kind = 'cast'|'use'|'hold'|'buy'|'death'|'point'|'ward'|'structure'|'creep';
type Cue = [at:number,kind:Kind,key:string|null,what?:string|null,who?:string|null|number];
export type Excerpt={
  version:1; snapshot:string; hero:string; match:number; seat:number; game:StudyGame;
  names:Record<string,string>; cues:Record<string,Cue[]>;
  cut:{match:number;clock:string;at:number;chapter:'lane'|'mid';watch:string;after:string};
};

export type DefenseExcerpt=Omit<Excerpt,'cut'> & {cut?:never;
  lesson:{item:DefenseLesson['item'];enemy:string;times:{clock:string;at:number;ref:string;incoming?:number;note?:[string,string];refs?:string[]}[]}};
export type RecordingData=Excerpt|DefenseExcerpt;

export function matchesDefense(r:DefenseExcerpt,hero:string,snapshot:string,match:number,d:DefenseLesson){
  if(r?.version!==1||r.hero!==hero||r.match!==match||r.snapshot!==snapshot||r.cut||
     r.lesson?.item!==d.item||r.lesson.enemy!==d.enemy||r.game?.keys?.length!==10||
     r.game.keys[r.seat]!==hero||!r.cues||!d.clocks.length||!Array.isArray(r.lesson.times)||
     r.lesson.times.length!==d.clocks.length||Object.keys(r.cues).length!==d.clocks.length)return false;
  const foe=r.game.keys.indexOf(d.enemy);
  if(foe<0||!r.game.windows?.[foe]||!r.game.windows[r.seat]||
    r.game.teams[foe]===r.game.teams[r.seat])return false;
  return r.lesson.times.every(({at,clock,ref,incoming},i)=>{
    const cue=r.cues[clock]?.[0], key='item_'+d.item;
    if(clock!==d.clocks[i]||cue?.[0]!==at||cue[1]!=='use'||cue[2]!==key||
       !r.game.windows[r.seat]?.items?.some(([a,z,k])=>k===key&&a<=at&&at<z))return false;
    const found=r.game.actions.filter(x=>x[1]==='item_use'&&'log:item_use:'+x[5]===ref);
    if(found.length!==1||found[0][0]!==at||found[0][2]!==r.seat||found[0][3]!==key)return false;
    const target=found[0][4];
    if((target==null?null:r.game.keys[target])!==cue[3])return false;
    return d.item==='ghost'?(target===null||target===r.seat)&&incoming!=null&&Number.isFinite(incoming)&&incoming>0
      :target===foe&&incoming===undefined;
  });
}

export function matchesReading(r:Excerpt,hero:string,snapshot:string,match:number,clock:string){
  return r?.version===1&&r.hero===hero&&r.match===match&&r.snapshot===snapshot&&
    r.cut?.match===match&&r.cut.clock===clock&&r.game?.keys?.length===10&&
    r.game.keys[r.seat]===hero&&!!r.cues?.[clock]?.some(a=>a[0]===r.cut.at);
}

// The chapter owns a precise instant. An incidental clock elsewhere in the
// note can identify a second with several independent actions. Show all of
// those actions and never round a nearby cast into that second.
export function cueWindow(data:RecordingData, clock:string) {
  if(!Object.hasOwn(data.cues,clock))return null;
  const entries=data.cues[clock];
  const coached=clock===data.cut?.clock;
  if(!entries?.length)return null;
  const at=coached&&data.cut?data.cut.at:entries[0][0];
  const s=Math.floor(at);
  const first=Math.max(0,s-4),end=Math.min(data.game.end,s+('lesson' in data?8:4));
  if(at<first||at>end||!entries.some(a=>a[0]===at))return null;
  for(let i=first;i<=end;i++)if(data.game.frames[i]?.length!==10)return null;
  const lead='lesson' in data?4:1;
  return {at,first,start:Math.max(first,Math.round((at-lead)*10)/10),end,entries,coached};
}

export function cueEvent(b:Playback, entry:Cue) {
  const [t,kind,a,k,x]=entry;
  const key=(idx?:number|null)=>idx==null?null:b.heroes[idx]?.hero;
  const hits=b.events.filter(e=>{
    if(e.t!==t)return false;
    if(kind==='death')return e.kind==='death'&&key(e.target)===k&&key(e.actor)===a;
    const target=kind==='use'?k:x;
    return (kind==='cast'||kind==='use')&&(e.kind==='cast'||e.kind==='item')&&
      e.key===(kind==='use'?a:k)&&key(e.actor)===(kind==='use'?b.me:a)&&
      (target==null||key(e.target)===target);
  });
  return hits.length===1?hits[0]:null;
}

export function describeCue(b:Playback,e:Cue,lang:Lang) {
  const [,kind,a,k,x]=e;
  const name=studyName(b.names),t=ten(lang);
  const found=cueEvent(b,e);
  if(found)return eventText(b,found,lang);
  const unit=(h?:string|null)=>h?b.heroes.findIndex(u=>u.hero===h):null;
  if(kind==='death'){
    const row:ReplayEvent={kind,actor:unit(a),target:unit(k),t:e[0],ref:''};
    return eventText(b,row,lang);
  }
  if(kind==='structure'&&a){
    const [tower,lane]=a.split('_');
    if(/^tower[1-4]$/.test(tower)&&['top','bot','mid'].includes(lane))return buildingText(lang,k,tower,lane);
  }
  if(kind==='ward')return t('placed')+' · '+(a==='o'?t('ward_observer'):a==='s'?t('ward_sentry'):t('wardPins'));
  if(kind==='cast')return [a&&name(a),k&&name(k),typeof x==='string'&&'→ '+name(x)].filter(Boolean).join(' ');
  const labels={buy:'bought',hold:'held',use:'use',point:'skills',creep:'farmClock',structure:'towerMoney'} as const;
  return [t(labels[kind]),a&&name(a),kind==='use'&&k&&'→ '+name(k)].filter(Boolean).join(' · ');
}

export function localLog(b:Playback,window:NonNullable<ReturnType<typeof cueWindow>>,lang:Lang) {
  const linked=new Set<string>();
  const cited=window.entries.map(entry=>{
    const ref=cueEvent(b,entry)?.ref;
    if(ref)linked.add(ref);
    return {t:entry[0],ref,text:describeCue(b,entry,lang)};
  });
  const events=b.events.filter(e=>e.t>=window.first&&e.t<=window.end&&!linked.has(e.ref))
    .map(e=>({t:e.t,ref:e.ref,text:eventText(b,e,lang)}));
  return [...events,...cited].sort((a,b)=>a.t-b.t);
}
