import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import type { CoachReport, Player, SupportLedger } from '../coach/types';
import type { DeepReview } from '../agent/api';
import { fmt, sampleAt, seatEvent, slotsAt, type Lang, type Playback, type ReplayEvent, type ReplayFacts } from './playback';
import { ten, supportKeys } from './tenCopy';

export type View = 'overview'|'taken'|'worth'|'skills'|'support'|'vision';
export const views:View[]=['overview','taken','worth','skills','support','vision'];
export const timeText=(n:number,exact=false)=>(n<0?'−':'')+fmt(Math.abs(n),exact);
export type Jump=(key:string,at:number,event?:ReplayEvent)=>void;

export function personalClip(b:Playback|null|undefined,review:DeepReview|null|undefined,lang:Lang,i:number) {
  if(!b || !review || review.lang!==lang || review.hero!==b.me || review.match_id!==Number(b.match_id))return;
  const note=review.players?.find(n=>n.hero===b.heroes[i]?.hero && n.slot===i && n.match_id===review.match_id);
  if(!note || note.clips?.length!==1)return;
  const [clip]=note.clips;
  const event=seatEvent(b,i,clip.at,clip.ref);
  return event?{event,text:note.text}:undefined;
}

export function identity(key:string) { return heroByKey(key)?.id; }
type RowPlayer=Omit<Player,'hero'|'items'> & {
  hero:Pick<Player['hero'],'id'|'en'|'zh'|'ru'|'es'|'slug'>;
  items:Player['items']|null;
};
export type TenReport={
  players:RowPlayer[];
  match:Pick<CoachReport['match'],'id'|'duration'|'score'|'radiant_win'>;
  replayOnly?:true;
};

/** The public scorecard can arrive after, or independently of, the replay.
 * Only direct actor damage can be recomputed. A missing scoreboard is not
 * evidence of zero assists, missing equipment or the outcome of a match. */
export function replayReport(b:Playback):TenReport|null {
  const id=Number(b.match_id);
  if(!b.facts || !Number.isSafeInteger(id) || id<=0 || !b.home || b.heroes.length!==10 ||
     new Set(b.heroes.map(u=>u.hero)).size!==10 || b.heroes.filter(u=>u.side==='enemy').length!==5 ||
     b.heroes.filter(u=>u.side==='me' && u.hero===b.me).length!==1)return null;
  const players:RowPlayer[]=[];
  const complete=b.end==='ancient' && b.from===0;
  const realDeaths=complete && !b.gaps.includes('deaths') && b.events.some(e=>e.kind==='death') ?
    b.events.filter(e=>e.kind==='death' && e.target!=null && b.heroes[e.target] && e.t<=b.to):null;
  for(const [i,u] of b.heroes.entries()) {
    const h=heroByKey(u.hero), seat=b.facts.players[i];
    if(!h || h.id!==seat?.id || seat.hero!==u.hero)return null;
    const enemy=u.side==='enemy';
    const radiant=enemy!==(b.home==='southwest');
    const last=complete ? sampleAt(b,i,b.to):null;
    const direct=complete ? b.facts.hits?.filter(r=>r[1]===i && (b.heroes[r[2]]?.side==='enemy')!==enemy):null;
    const kills=realDeaths?.filter(r=>r.actor===i && (b.heroes[r.target!]!.side==='enemy')!==enemy);
    const slots=complete?slotsAt(u,b.to):null;
    const at=(j:number)=>slots?slots.find(s=>s[0]===j)?.[1]?.replace(/^item_/,'')??'':null;
    players.push({slot:i,radiant,hero:{id:h.id,en:h.nameEn,zh:h.nameZh,slug:u.hero},rank_tier:null,
      kda:[kills?.length||null,realDeaths?.filter(e=>e.target===i).length??null,null],
      level:last?.[6]??null,net_worth:null,gpm:null,xpm:null,last_hits:null,denies:null,
      hero_damage:direct?.length?direct.reduce((n,r)=>n+r[4],0):null,tower_damage:null,
      benchmarks:null,items:null,
      ...(slots ? {detail:{gear:{main:[0,1,2,3,4,5].map(at),backpack:[6,7,8].map(at),
        neutral:at(16),enchantment:at(17),scepter:null,shard:null},taken:null,earned:null,healing:null,buys:null,
        support:null,used:{dust:null,smoke_of_deceit:null},vision:{placed:[null,null],killed:[null,null],times:[null,null]}}}:{})});
  }
  return {players,match:{id,duration:complete?b.to:null,score:[null,null],radiant_win:null},replayOnly:true};
}

export function groupValue(team:RowPlayer[],field:'net_worth'|'hero_damage') {
  return team.length===5 && team.every(p=>p[field]!=null) ?
    team.reduce((sum,p)=>sum+p[field]!,0) : null;
}
export function joinSupport(board?:SupportLedger|null,trace?:SupportLedger|null) {
  let disagrees=board?.orders.some(o=>o.quantity==null)??false;
  if (!board || !trace) return {ledger:board??trace,disagrees,partial:!board};
  const orders=board.orders.map(o=>{
    const exact=trace.orders.find(t=>t.key===o.key);
    // Compare sorted occurrences, never merge the two logs. Keep unmatched
    // negative-time purchases when an extractor started after a shop order.
    if (!exact || exact.times.length!==o.times.length ||
        exact.times.some((at,i)=>Math.abs(at-o.times[i])>1.1)) {
      disagrees=true;
      return o;
    }
    return {...o,times:exact.times};
  });
  return {ledger:{...board,orders},disagrees,partial:false};
}

export function seatsOf(report:TenReport,b:Playback|null,lang:Lang) {
  const game=b?.match_id===String(report.match.id)?b:null;
  const txt=ten(lang);
  return report.players.map((p)=>{
    const i=game?.heroes.findIndex(u=>identity(u.hero)===p.hero?.id || u.hero===p.hero?.slug)??-1;
    const unit=game?.heroes[i];
    const key=unit?.hero??p.hero.slug;
    const f=game?.facts?.players.find(v=>v.id===p.hero.id && v.hero===key);
    const name=game?.names[key]??p.hero[lang]??p.hero.en;
    const timeSpan=report.match.duration??game?.to??0;
    const itemName=(id?:string|null)=>{
      if (!id) return id===''?txt('empty'):txt('unknown');
      const key=id.replace(/^item_/,'');
      const known=p.items?.find(a=>a.key===key);
      const support=supportKeys.find(k=>k===key);
      return game?.names['item_'+key]??known?.[lang]??known?.en??(support?txt(support):key.replace(/_/g,' '));
    };
    const {ledger,disagrees,partial}=joinSupport(p.detail?.support,f?.support);
    const taken=p.detail?.taken?.total!=null ? p.detail.taken : f?.taken??p.detail?.taken;
    const placed=game?.facts?.wards?.filter(w=>w[6]===i);
    const actions=game?.events.filter(e=>e.actor===i && (e.kind==='cast'||e.kind==='item'));
    const timeList=(kind:'o'|'s',idx:number)=>{
      const raw=p.detail?.vision.times[idx];
      const replay=placed?.filter(w=>w[3]===kind).map(w=>w[0]);
      return raw && raw.length!==(replay?.length??0) ? raw : replay?.length?replay:raw;
    };
    const wardTimes=[timeList('o',0),timeList('s',1)];
    const used=(k:string)=>{
      const present=actions?.filter(e=>e.kind==='item' && e.key==='item_'+k);
      return p.detail?.used[k]??(game?.facts?.complete && present?.length ? present.length:null);
    };
    return {p,i,key,unit,name,f,itemName,ledger,disagrees,partial,used,wardTimes,placed,timeSpan,
      txt,lang,game,actions,taken,line:f?.worth??p.detail?.earned,curveTitle:f?.worth?txt('net'):txt('income')};
  });
}
export type Seat=ReturnType<typeof seatsOf>[number];
export type Upgrade=NonNullable<ReplayFacts['players'][number]['skills']>[number];

/** Whole seconds only. The current, still-open bin can contain future hits. */
export function elapsedDamage(b:Playback,seat:number,at:number,span=5) {
  if (!b.facts?.hits?.length || !b.heroes[seat] || !Number.isFinite(at)) return null;
  const to=Math.floor(at), from=Math.max(b.from,to-span);
  if (to<=from) return null;
  const rows=b.facts.hits;
  let lo=0,hi=rows.length;
  while(lo<hi){const m=(lo+hi)>>>1;if(rows[m][0]<from)lo=m+1;else hi=m;}
  let taken=0,dealt=0;
  const causes=new Map<number|null,number>();
  for(let j=lo;j<rows.length && rows[j][0]<to;j++) {
    const [,actor,target,,n]=rows[j];
    if(target===seat) {
      taken+=n;causes.set(actor,(causes.get(actor)??0)+n);
    }
    const opposing=(b.heroes[target]?.side==='enemy')!==(b.heroes[seat].side==='enemy');
    if(actor===seat && opposing) dealt+=n;
  }
  return {from,to,taken,dealt,sources:[...causes].sort((a,b)=>b[1]-a[1])};
}
