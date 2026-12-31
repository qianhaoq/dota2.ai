import type { DeepReview } from '../agent/api';
import { clipFor, evidenceTime, filmAt, sequenceOf, type Film, type Playback, type ReplayEvent, type Stop } from './playback';

export type Pick = { index:number; pair?:[string,string]; setup?:number; compare?:number };

/** The film, the empirical timeline and the coach's order are distinct.
 * Never rank a play by its kill count, the outcome or availability of video.
 * Even old reviews keep all of their notes and separately seekable rows. */
export function programme(b:Playback, review:DeepReview|null, stops:Stop[], opening:number):Pick[] {
  if (!review || review.hero!==b.me || String(review.match_id)!==b.match_id ||
      review.source_mode==='opendota_parsed_only' || !stops.length) return [];
  const picks:Pick[]=[];
  const side=(key:string)=>b.heroes.find(h=>h.hero===key)?.side;
  // Use the same addressable notes as verifiedPicks. A phase summary
  // re-citing a play is not a second decision. Two actual notes sharing
  // the same first ref remain ambiguous, even if they share one marker.
  const notes=[...review.story??[],...review.findings??[],...review.highlights??[]];
  const owner=(key:string)=>{
    const found=notes.filter(n=>n.evidence?.[0]?.refs?.[0]===key);
    if (found.length!==1) return undefined;
    const at=stops.findIndex(s=>(s.anchors ?? s.evidence)[0]===found[0].evidence[0]);
    return at>=0 ? at : undefined;
  };
  for (const p of review.watch ?? []) {
    if (!p?.ref || !side(p.ally) || side(p.ally)==='enemy' || side(p.enemy)!=='enemy') continue;
    const index=stops.findIndex(s=>(s.anchors ?? s.evidence).some(e=>e.refs?.[0]===p.ref));
    if (index<0 || picks.some(x=>x.index===index)) continue;
    const linked=(ref?:string)=>{
      if (!ref || ref===p.ref) return undefined;
      const to=owner(ref);
      if (to==null || owner(p.ref)!==index || stops[to].t===stops[index].t) return undefined;
      return to;
    };
    const earlier=linked(p.setup);
    const setup=earlier!=null && stops[earlier].t<stops[index].t ? earlier : undefined;
    const compare=linked(p.compare);
    picks.push({index,pair:[p.ally,p.enemy],...(setup!=null && {setup}),
      ...(compare!=null && compare!==setup && {compare})});
    if (picks.length===4) break;
  }
  if (picks.length) return picks;
  // No direction was supplied. Carry forward the opening and the author's
  // order. Collapse nearby chapters here only, never in the evidence log.
  for (const index of [opening,...stops.keys()]) {
    const next=stops[index];
    if (!next || picks.some(x=>Math.abs(next.t-stops[x.index].t)<20)) continue;
    picks.push({index});
    if (picks.length===4) break;
  }
  return picks;
}

export function anchorsOf(stop:Stop,b:Playback) {
  const anchors=stop.evidence.map(e=>evidenceTime(e,b))
    .filter((t):t is number=>t!=null && Math.abs(t-stop.t)<=20);
  const paired=stop.pair?.primary.t;
  if (paired!=null && Math.abs(Math.floor(paired)-Math.floor(stop.t))<=20) anchors.push(paired);
  return [stop.t,...anchors,...sequenceOf(stop.evidence,b,stop.t).map(e=>e.t)];
}

/** A native clip may trim padding, never the cited action or follow-up. */
export function sceneFor(b:Playback,stop:Stop) {
  const scene=filmAt(b,stop.t);
  if (!scene || !anchorsOf(stop,b).every(v=>v>=scene.from && v<scene.to)) return null;
  return scene;
}

/** Keep every cited event, trimming only the lead-in and tail when Steam
 * has rotated the recording. No jumping over a pause or a missing chunk. */
export function localPlay(b:Playback,stop:Stop) {
  const span=b.local?.windows.find(([a,z])=>a<=stop.t && stop.t<z);
  if (!span) return null;
  const times=anchorsOf(stop,b);
  const a=Math.min(...times), z=Math.max(...times);
  if (a<span[0] || z>=span[1] || z-a>=24) return null;
  const padding=Math.min(7,(24-(z-a))/2);
  const from=Math.max(span[0],b.from,a-padding);
  const to=Math.min(span[1],b.to,z+Math.min(6,padding),from+24);
  return clipFor(b,stop.t,{from,to});
}

export function cameraFor(scene:Film,preferred:(string|undefined)[]) {
  for (const hero of preferred) {
    if (hero && scene.views.some(v=>v.hero===hero)) return hero;
  }
  return scene.views[0].hero;
}

export function roleJob(review:DeepReview|null, hero:string) {
  const d=review?.draft_blueprint;
  return [...(d?.my_team_roles ?? []),...(d?.enemy_roles ?? [])].find(r=>r.hero===hero)?.job;
}

/** The two seats in a cast or kill are not necessarily the two cameras.
 * Prefer a concrete targeted cast to a generic label for unannotated films. */
export function actionAt(b:Playback,scene:Film):ReplayEvent|undefined {
  if (scene.lesson) return b.events.find(e=>e.ref===scene.lesson!.ref && e.t===scene.at);
  const rows=b.events.filter(e=>e.t>=scene.from && e.t<scene.to && Math.abs(e.t-scene.at)<.11);
  return rows.find(e=>e.kind==='cast' && e.target!=null) ??
    rows.find(e=>e.kind==='death'||e.kind==='building'||e.kind==='roshan') ??
    rows.find(e=>e.kind==='cast'||e.kind==='item');
}

/** For a free scrub use actual participants, never guesses based on
 * proximity, fog or cooldown. A friendly cast doesn't create an opponent. */
export function opponents(b:Playback,e?:ReplayEvent|null):[string,string]|undefined {
  if (!e || e.actor==null || e.target==null || !['cast','item','death'].includes(e.kind)) return;
  const a=b.heroes[e.actor], z=b.heroes[e.target];
  if (!a || !z || (a.side==='enemy')===(z.side==='enemy')) return;
  return a.side==='enemy' ? [z.hero,a.hero] : [a.hero,z.hero];
}

/** A positive log row per seat, at an explicit clock. Empty means unknown. */
export function actionFor(b:Playback,key:string,at:number) {
  const i=b.heroes.findIndex(h=>h.hero===key);
  if (i<0) return;
  const actions=b.events.filter(e=>e.actor===i && (e.kind==='cast' || e.kind==='item' || e.kind==='death') &&
    Math.abs(e.t-at)<=7);
  return actions.sort((a,z)=>Math.abs(a.t-at)-Math.abs(z.t-at))[0];
}
