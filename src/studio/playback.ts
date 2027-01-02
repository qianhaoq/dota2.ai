import { modifierImpact } from '../../packages/review-engine/src/trace/modifierImpact.js';
import { fightOrigin, namesDistance } from '../../lib/agent/review/fightDistance.js';
import type { DeepReview, EvidenceItem } from '../agent/api';
import type { Incoming,Purchase,SupportLedger } from '../coach/types';
import { splitClockSegments } from '../agent/reviewShareCard';
import { runtimeFetch } from '../runtime/dota2aiRuntime';
import type { LocalRecording, LocalSource } from './localRecording';
import { unpackPlayback } from '../../lib/agent/playbackColumns.js';
import { observedFrame } from './motion';

export type Lang = DeepReview['lang'];
// A choice to show the clock alone survives sharing, including when there
// is no matching chapter in another language or version of the review.
export const CLOCK_ONLY = 'clock';
export const replayRange = (b:Playback, t:number) => ({from:Math.max(b.from,t-5),to:Math.min(b.to,t+5)});
export type Sample = [number, number, number | null, number | null, number | null, number | null, number | null];
type Spans = [number,number,number?][] | null;
export type Slot = [number,string,number|null];
export type Unit = {
  hero: string; side: 'ally' | 'enemy' | 'me'; icon: string | null;
  singleBody?: true;
  slots?: [number,number,Slot[]][];
  samples: (Sample | null)[]; controls: [number,number,string][] | null;
  items: { key: string; held: Spans; cd: Spans }[] | null;
  abilities: { key: string; levels: [number,number][]; ultimate: boolean; cd: Spans }[] | null;
};
export type ReplayEvent = {
  t: number; kind: 'cast' | 'item' | 'death' | 'revive' | 'effect' | 'building' | 'roshan';
  actor?: number | null; target?: number | null; key?: string | null;
  lane?: string; side?: string; ref: string; row?: number; cite?: string; pushFrom?: number;
  aliases?: string[]; fightFrom?:number; fightSeats?:number[]; fightCenter?:[number,number]; fightDeaths?:string[];
};
export type ReplayFacts = {
  complete?:boolean;
  players: {
    id:number|null; hero:string; worth:(number|null)[]|null;
    buys:Purchase[]|null; support:SupportLedger|null; taken:Incoming|null;
    placed?:[number|null,number|null]|null;
    skills:[number,string,number|null,number|null,'ultimate'|'innate'|'granted'|'linked'|'ability'|'talent'][]|null;
  }[];
  wards: [number,number|null,'ally'|'enemy','o'|'s',number,number,number|null,number][]|null;
  hits: [number,number|null,number,string|null,number,number][]|null;
};
export type Wave = [number,number,number] | 0 | null;
export type Harvest = [number,number,'l'|'n'|'d'|'u',number];

export type Playback = {
  /** Ally then enemy per lane, top to bottom. A 0 was observed empty. */
  fronts?: (Wave[]|null)[];
  farm?: Harvest[];
  facts?: ReplayFacts;
  study?:true;
  mapOnly?:true;
  status: 'ok'; match_id: string; me: string; from: number; to: number; half: number;
  segmentSeconds?: number;
  home?: 'southwest' | 'northeast';
  clip_windows?: [number,number][];
  local?: LocalRecording;
  films?: Film[];
  editedRoles?: {hero:string;job:string;plays:{at:number;ref:string;title:string;text:string}[]}[];
  /** Optional whole-minute leads from the replay, already relative to me. */
  trends?: {
    xp: (number | null)[] | null;
    gold: { kind:'net_worth'|'income'; lead:(number | null)[] } | null;
  } | null;
  leadPeaks?: {ref:string;from:number;t:number;value:number;ahead:'my_team'|'enemy'}[] | null;
  end: 'ancient' | 'last_sample'; interval: 1; names: Record<string,string>;
  heroes: Unit[]; events: ReplayEvent[]; gaps: string[];
};

// The replay is a read. Its throttle is independent of model availability.
export class PlaybackBusy extends Error {
  constructor(readonly until: number | null) { super('playback_rate_limited'); }
}

async function replayRetryTime(response: Response): Promise<number | null> {
  const header = response.headers?.get?.('Retry-After')?.trim();
  const seconds = header && /^\d+$/.test(header)
    ? Number(header) : (await response.json().catch(() => null))?.retryAfterSec;
  const until = Date.now() + seconds * 1000;
  return Number.isSafeInteger(seconds) && seconds > 0 && Number.isSafeInteger(until) ? until : null;
}

export async function fetchPlayback(id: string, hero: string, lang: Lang, signal: AbortSignal): Promise<Playback> {
  const response = await runtimeFetch('/api/agent/' + encodeURIComponent(id) + '/playback?' +
    new URLSearchParams({ hero, lang, wire:'columns1' }), { signal });
  if (response.status === 429) throw new PlaybackBusy(await replayRetryTime(response));
  if (!response.ok) throw new Error('playback_unavailable');
  const b: Playback = unpackPlayback(await response.json());
  if (b.status !== 'ok' || b.match_id !== id || b.me !== hero || b.interval !== 1 ||
      !Number.isSafeInteger(b.from) || !Number.isFinite(b.to) || b.to <= b.from ||
      !Number.isFinite(b.half) || b.half <= 0 || !Array.isArray(b.heroes) ||
      !b.heroes?.some(h => h.hero === hero && h.side === 'me') || !Array.isArray(b.events) ||
      !b.heroes.every(h => Array.isArray(h.samples))) throw new Error('invalid_playback');
  // A recording is a capability of the local panel, never wire data.
  delete b.local;
  return b;
}

export const limit = (t: number, a: number, b: number) => Math.max(a, Math.min(b,t));
export const fmt = (t: number, fine = false) => {
  const d = Math.floor(t * 10 + .00001);
  return String(Math.floor(d / 600)).padStart(2,'0') + ':' +
    String(Math.floor(d / 10) % 60).padStart(2,'0') + (fine ? '.' + d % 10 : '');
};
export function parseClock(s?: string | null) {
  const m = /^(\d{1,4}):([0-5]\d(?:\.\d+)?)$/.exec(s ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
export const eventIndex = (events: ReplayEvent[], t: number) => {
  let a = 0, b = events.length;
  while (a < b) {
    const m = (a + b) >>> 1;
    if (events[m].t <= t) a = m + 1;
    else b = m;
  }
  return a - 1;
};
export const atTime = (spans: Spans, t: number) => spans?.find(([a,b])=>a<=t && t<b);
export function cooldownAt(spans: Spans, t: number) {
  if (!spans) return null;
  const interval = atTime(spans,t);
  if (!interval) return { cooling:false };
  const [from,,timer] = interval;
  const left = timer == null ? null : timer - (t - from);
  return { cooling:true, seconds:left != null && left > 0 ? Math.ceil(left - 1e-6) : null };
}
export const activeControl = (u: Unit, t: number) =>
  u.controls?.filter(([a,b])=> a<=t && b>t).map(row => row[2]) ?? null;
export const sampleAt = (b: Playback, i: number, t: number) =>
  t >= b.from && t <= b.to ? b.heroes[i]?.samples[Math.floor(t) - b.from] ?? null : null;
export const wholeReadingAt = (b:Playback,i:number,t:number) => ({time:Math.floor(t),sample:sampleAt(b,i,t)});
export function readingAt(b:Playback,i:number,t:number) {
  const frame=observedFrame(b,i,t);
  if (frame === undefined) return wholeReadingAt(b,i,t);
  return {time:frame?.current[0] ?? null,sample:frame ? frame.current.slice(1) as Sample : null};
}
export const slotsAt = (u:Unit,t:number) => u.slots?.find(([a,z])=>a<=t && t<z)?.[2] ?? null;

// The animation can interpolate between points. A measurement must use the
// two recorded positions at the same sample time, even at a fractional log time.
export function distanceFromPlayer(b:Playback, focus:number, t:number) {
  return distanceBetween(b,b.heroes.findIndex(u=>u.side==='me'),focus,t);
}
export function distanceBetween(b:Playback,me:number,focus:number,t:number,read=readingAt) {
  if (me===focus || !b.heroes[me]?.singleBody || !b.heroes[focus]?.singleBody) return null;
  const {sample:a,time}=read(b,me,t), {sample:c,time:other}=read(b,focus,t);
  if (time==null || time!==other) return null;
  if (a?.[2]!==1 || c?.[2]!==1 || recentDeath(b,me,t) || recentDeath(b,focus,t) ||
      ![a[0],a[1],c[0],c[1]].every(Number.isFinite)) return null;
  return Math.round(Math.hypot(a[0]-c[0],a[1]-c[1]));
}

/**
 * A modifier landing can precede the corresponding sampled flag. For a
 * brief flash show the timestamped event itself, never an inferred duration.
 * A newer observed state takes over as soon as it arrives.
 */
export function impactAt(b: Playback, i: number, time: number) {
  for (let j = eventIndex(b.events, time); j >= 0 && b.events[j].t > time - .5; j--) {
    const e = b.events[j];
    if (e.target !== i) continue;
    if (e.kind === 'death' || e.kind === 'revive') break;
    const kind = e.kind === 'effect' ? modifierImpact(e.key) : null;
    if (!kind) continue;
    if (b.heroes[i].controls?.some(([a]) => a > e.t && a <= time)) break;
    return { t: e.t, kind } as const;
  }
  return null;
}

const discontinuities = new WeakMap<Playback, Set<string>>();
function cuts(b: Playback) {
  let result = discontinuities.get(b);
  if (result) return result;
  result = new Set<string>();
  for (const event of b.events) {
    if (event.kind === 'death' || event.kind === 'revive') result.add(event.target + '/' + Math.floor(event.t));
    if (event.actor == null || !/blink|teleport|tpscroll|phantom_strike|time_walk|waveform|ball_lightning|reality|astral_step|swashbuckle/.test(event.key ?? '')) continue;
    for (let s = Math.floor(event.t); s <= Math.floor(event.t) + (event.key?.includes('tpscroll') ? 6 : 1); s++) {
      result.add(event.actor + '/' + s);
    }
  }
  discontinuities.set(b,result);
  return result;
}

/** Only a rendering convenience between contiguous samples. HUDs read sampleAt.
 * Never draw a trail across a loss of data, a death, a blink, a TP or a large step. */
export function continuous(b: Playback, i: number, s: number) {
  const a = sampleAt(b,i,s), c = sampleAt(b,i,s+1);
  return Boolean(a && c && a[2] === 1 && c[2] === 1 &&
    Math.hypot(a[0]-c[0],a[1]-c[1]) < 640 && !cuts(b).has(i + '/' + s));
}
/** One trajectory for the overview and the 3D camera. A dense segment
 * must not be bridged with samples from the whole-second overview. */
export function approach(b:Playback,i:number,t:number):[number,number][] {
  const result:[number,number][]=[];
  if(recentDeath(b,i,t) || cuts(b).has(i+'/'+Math.floor(t)))return result;
  const row=observedFrame(b,i,t);
  if(row===undefined) {
    for(let k=Math.floor(t)-1;k>=Math.floor(t)-5 && continuous(b,i,k);k--){
      const p=sampleAt(b,i,k)!;
      result.push([p[0],p[1]]);
    }
    return result;
  }
  if(!row || row.current[3]!==1)return result;
  let [time,x,y]=row.current;
  if(time<t)result.push([x,y]);
  while(result.length<24 && time>t-5) {
    const prev=observedFrame(b,i,time-.001)?.current;
    if(!prev || prev[3]!==1 || prev[0]<t-5 || prev[0]>=time || time-prev[0]>.4 ||
       cuts(b).has(i+'/'+Math.floor(prev[0])) || Math.hypot(prev[1]-x,prev[2]-y)>640*(time-prev[0]))break;
    [time,x,y]=prev;
    result.push([x,y]);
  }
  return result;
}
export function positionAt(b: Playback,i: number,t: number): [number,number] | null {
  const frame=observedFrame(b,i,t);
  if (frame!==undefined) {
    if (!frame || frame.current[3]!==1 || recentDeath(b,i,t)) return null;
    const {current:[time,x,y],next}=frame;
    if (!next || next[3]!==1 || next[0]-time>.4 || Math.hypot(next[1]-x,next[2]-y)>640*(next[0]-time) ||
        cuts(b).has(i+'/'+Math.floor(time)) || cuts(b).has(i+'/'+Math.floor(next[0]))) return [x,y];
    const k=(t-time)/(next[0]-time);
    return [x+(next[1]-x)*k,y+(next[2]-y)*k];
  }
  const s = Math.floor(t), p = sampleAt(b,i,t);
  if (!p || p[2] !== 1) return null;
  if (recentDeath(b,i,t)) return null;
  if (t === s || !continuous(b,i,s)) return [p[0],p[1]];
  const q = sampleAt(b,i,s+1)!;
  return [p[0]+(q[0]-p[0])*(t-s), p[1]+(q[1]-p[1])*(t-s)];
}

export const matchesEvent = (e: ReplayEvent, ref?: string) => Boolean(ref && (e.ref === ref ||
  e.aliases?.includes(ref) ||
  e.cite === ref || (e.kind === 'death' && e.cite === ref.replace(/:w\d+$/, ''))));

// The review verifier prints only whole seconds. Restore a fraction only from
// that same first log reference, in that same second, in this playback.
export function evidenceTime(e: EvidenceItem, b: Playback) {
  const at = parseClock(e.clock);
  if (at == null || at < b.from || at > b.to) return null;
  if (e.refs?.[0]?.startsWith('sieges:')) return at;
  const rows = b.events.filter(event => Math.floor(event.t) === at && matchesEvent(event,e.refs?.[0]));
  return rows.length === 1 ? rows[0].t : at;
}

export function sequenceOf(evidence: EvidenceItem[], b: Playback, at: number) {
  const refs = new Set(evidence.flatMap(e => e.refs));
  return b.events.filter(e => refs.has(e.ref) && Math.abs(e.t - at) <= 20);
}

/** Recover the relevant commentary on a shared frame without moving the playhead.
 * A matching pause has priority over mentions of that event in other chapters. */
export function linkedStop(stops: Stop[], b: Playback, t: number, eventRef?:string) {
  if (eventRef) {
    // An explicitly selected row cannot be replaced by a different chapter
    // on the same tenth, even if the chosen row has since disappeared.
    if (eventRef === CLOCK_ONLY || exactEventRef(b,t,eventRef) !== eventRef) return -1;
    const direct = stops.findIndex(s => s.t === t && exactEventRef(b,t,stopRef(s)) === eventRef);
    if (direct >= 0) return direct;
    const pair = stops.findIndex(s => s.pair?.primary.t === t && s.pair.primary.ref === eventRef);
    if (pair >= 0) return pair;
    return stops.findIndex(s => Math.abs(t-s.t) <= 20 && s.evidence.some(e =>
      e.refs.includes(eventRef) || (evidenceTime(e,b) === t && exactEventRef(b,t,e.refs[0]) === eventRef)));
  }
  const exact = stops.findIndex(s => s.t === t);
  if (exact >= 0) return exact;
  return stops.findIndex(s => Math.abs(t-s.t) <= 20 && (
    sequenceOf(s.evidence,b,s.t).some(e=>e.t === t) ||
    s.evidence.some(e=>evidenceTime(e,b) === t)
  ));
}

const targeted = (e: ReplayEvent) => (e.kind === 'cast' || e.kind === 'item') &&
  e.actor != null && e.target != null && e.actor !== e.target;

// One event for both the caption and the two views. Default to the first
// targeted cast at this timestamp, but any explicitly picked record wins.
export function eventAt(b: Playback, time: number, chosen?: string): ReplayEvent | null {
  const last = eventIndex(b.events, time);
  if (last < 0) return null;
  const at = b.events[last].t;
  let first = last;
  while (first > 0 && b.events[first - 1].t === at) first--;
  let main: ReplayEvent | undefined;
  for (let i = first; i <= last; i++) {
    const e = b.events[i];
    if (matchesEvent(e,chosen)) return e;
    if (!main && targeted(e)) main = e;
  }
  return main ?? b.events[first];
}

// At a deliberate evidence pause only an identified event may claim the
// caption, selection and target line. Playing and scrubbing use the live log.
export const reading = (s: Shot) => !s.playing &&
  (s.overview || ((s.stop != null || s.eventRef === CLOCK_ONLY) && s.frameAt === s.time));
const namedFrame=(s:Shot)=>reading(s) || !!(s.eventRef && s.frameAt===s.time);
export function selectedEvent(b: Playback, s: Shot) {
  const e = eventAt(b,s.time,s.eventRef);
  return namedFrame(s) && (!e || e.t !== s.time || !matchesEvent(e,s.eventRef)) ? null : e;
}

/** A manually chosen log row owns the heading for its short replay. The
 * live ticker may move to a nearby cast, but a bare clock never names one. */
export function pinnedAction(b: Playback, s: Shot, includeGuided = false) {
  const {eventRef,frameAt,range}=s;
  if ((!includeGuided && s.stop!=null) || s.overview || s.inspect || s.mode==='video' || frameAt==null ||
      !eventRef || eventRef===CLOCK_ONLY) return null;
  if (range ? frameAt<range.from || frameAt>range.to : s.playing || s.time!==frameAt) return null;
  const e=eventAt(b,frameAt,eventRef);
  return e?.t===frameAt && matchesEvent(e,eventRef) ? e : null;
}

export function mapLink(b: Playback, s: Shot) {
  if (!namedFrame(s)) return activeLink(b,s.time,s.eventRef);
  const e = selectedEvent(b,s);
  return e && targeted(e) ? e : null;
}

export function activeLink(b: Playback, time: number, chosen?: string) {
  const current = eventAt(b, time, chosen);
  if (!current || time - current.t >= 1.05) return null;
  if (targeted(current)) return current;
  if (matchesEvent(current,chosen)) return null;
  for (let j = eventIndex(b.events, current.t); j >= 0 && b.events[j].t > time - 1.05; j--) {
    if (targeted(b.events[j])) return b.events[j];
  }
  return null;
}

export function recentDeath(b: Playback, i: number, t: number) {
  const s = Math.floor(t);
  for (let j = eventIndex(b.events, t); j >= 0 && b.events[j].t >= s; j--) {
    if (b.events[j].target === i && (b.events[j].kind === 'death' || b.events[j].kind === 'revive')) return b.events[j];
  }
  return null;
}

export function healthRatio(b: Playback, i: number, time: number, read=readingAt) {
  const p = read(b, i, time).sample;
  return p && p[2] === 1 && p[3] != null && p[4] != null && p[4] > 0 && !recentDeath(b,i,time)
    ? limit(p[3] / p[4], 0, 1) : null;
}

export type Stop = {
  t: number; title: string; detail: string; evidence: EvidenceItem[];
  // The first timed record is not necessarily the first citation. Preserve
  // the actual record behind each decision sharing this exact pause.
  anchors?: EvidenceItem[];
  // A chapter can start at another explicitly cited action in the same play.
  pair?: { cue: ReplayEvent; primary: ReplayEvent };
};

export const stopRef = (s: Stop) => s.pair?.cue.ref ?? s.anchors?.[0]?.refs[0];

// An older report may attach a teammate's distance at engagement to the
// player's later cast. Show both measured endpoints alongside the original.
export function distanceReadback(b:Playback, stop:Stop) {
  if (stop.pair?.cue.kind!=='cast') return null;
  const {cue,primary}=stop.pair;
  const {fightFrom:from,fightCenter:center,fightSeats:seats}=primary;
  const at=Math.floor(cue.t);
  if (primary.kind!=='death' || from==null || !Number.isSafeInteger(from) || from>=at ||
      !center || !center.every(Number.isFinite) || !seats || b.heroes[cue.actor ?? -1]?.side!=='me') return null;
  const readings=b.heroes.flatMap((unit,i)=>{
    if (unit.side!=='ally' || !unit.singleBody || seats.includes(i)) return [];
    const sample=sampleAt(b,i,from);
    if (sample?.[2]!==1 || recentDeath(b,i,from)) return [];
    const field=Math.round(Math.hypot(sample[0]-center[0],sample[1]-center[1]));
    const hero=b.names[unit.hero], actual=distanceFromPlayer(b,i,cue.t);
    if (actual==null || actual===field) return [];
    const inClaim=[stop.detail,...(stop.anchors ?? stop.evidence).map(e=>e.fact)].some(text=>
      text.split(/[。；;!?！？\n]/).some(sentence=>{
        const times=secondsIn(sentence);
        return !fightOrigin.test(sentence) && (!times.length || (times.length===1 && times[0]===at)) && namesDistance(sentence,hero,field);
      }));
    if (!inClaim) return [];
    return [{hero,from,field,at,actual}];
  });
  return readings.length===1 ? readings[0] : null;
}

// Whole-match prose has no implicit chapter clock. Only a distance in
// the same timed clause as the disputed play can replace the summary.
export function mentionsReadback(text:string, r:NonNullable<ReturnType<typeof distanceReadback>>) {
  return text.split(/[。；;!?！？\n]/).some(sentence=>!fightOrigin.test(sentence) &&
    sentence.split(/，|(?<!\d),|,(?!\d)/).some(clause=>{
      const times=secondsIn(clause);
      return times.length===1 && times[0]===r.at && namesDistance(clause,r.hero,r.field);
    }));
}

/** Keep a chapter's explicit 4–30 second evidence window. A shared log
 * row supplies the identity of the death but not a different duration. */
export function deathSource(event: ReplayEvent | null, chosen?:string, chapter?:Stop|null) {
  if (event?.kind!=='death' || !event.cite?.startsWith('death:')) return;
  const base=event.cite;
  const owns=(ref?:string)=>ref?.replace(/:w\d{1,2}$/,'')===base;
  const refs=new Set(chapter?.evidence.flatMap(e=>e.refs).filter(owns));
  // A language bookmark can carry the same death with a different
  // duration. Its old window cannot override the current chapter.
  if (chosen && owns(chosen) && (!refs.size || refs.has(chosen))) return chosen;
  if (refs.size>1) return;
  return [...refs][0] ?? base;
}

/** Only prose clicks may restore fractional clocks. An explicit sample,
 * a shared clock and a scrub each keep the time the player chose. */
export function proseTarget(stops: Stop[], b: Playback, time: number, chapter?: number) {
  const hits: {index: number; time: number; ref?: string}[] = [];
  const matches = (t: number) => time === t || time === Math.floor(t);
  for (const [index,stop] of stops.entries()) {
    if (matches(stop.t)) {
      const ref = stopRef(stop);
      hits.push({index,time:stop.t,ref:exactEventRef(b,stop.t,ref) ?? ref});
    }
    const row = stop.pair?.primary;
    if (row && matches(row.t)) hits.push({index,time:row.t,ref:row.ref});
  }
  const local = hits.find(hit => hit.index === chapter);
  if (chapter !== undefined) return local ?? {index:chapter,time,ref:CLOCK_ONLY};
  const first = hits[0];
  if (!first) return {index:linkedStop(stops,b,time),time,ref:CLOCK_ONLY};
  if (hits.every(hit => hit.time === first.time && hit.ref === first.ref)) return first;
  return {index:-1,time,ref:CLOCK_ONLY};
}

// A coach can cite the fight first, but start the chapter at the tower
// falling. Require two independently identified actions in this chapter.
// The evidence button still opens at the first record's original clock.
function pairedAction(e: EvidenceItem, evidence: EvidenceItem[], b: Playback, cue?: string) {
  const at = parseClock(e.clock), start = parseClock(cue);
  if (at == null || start == null || at === start || (e.refs.length < 2 && evidence.length < 2) ||
      !Number.isInteger(start) || e.refs[0].startsWith('sieges:')) return;
  const first = b.events.filter(row => Math.floor(row.t) === at && matchesEvent(row,e.refs[0]));
  if (first.length !== 1 || first[0].t < b.from || first[0].t > b.to) return;
  const candidates = b.events.filter(row => Math.floor(row.t) === start &&
    (e.refs.some((ref,i) => i > 0 && matchesEvent(row,ref)) ||
      evidence.some(other => other !== e && matchesEvent(row,other.refs[0]) &&
        pauseAt(other,b,cue).t === row.t)));
  if (candidates.length === 1 && candidates[0].t >= b.from && candidates[0].t <= b.to) {
    return {cue:candidates[0],primary:first[0]};
  }
}

const secondsIn = (text:string) => splitClockSegments(text).flatMap(p => p.kind === 'clock' ? [p.sec] : []);

// A fight citation points to the first death. A chapter can instead name
// the player's targeted ultimate a few seconds earlier. Use only that
// fight's own engagement interval and a single, named opposing target.
function fightCast(e:EvidenceItem,b:Playback,cue:string | undefined,detail:string) {
  const start=parseClock(cue), at=parseClock(e.clock), ref=e.refs[0];
  // Explicit action citations own the timing, even if two candidates tie.
  // A team gold window cannot itself identify a spell.
  if (!cue || start==null || at==null || !ref?.startsWith('fights:'+b.me+':') || start>=at ||
      e.refs.slice(1).some(r=>!r.startsWith('window:'+b.me+':')) ||
      !Array.isArray(b.gaps) || b.gaps.some(k=>['casts','deaths'].includes(k))) return;
  const lead=e.fact.trim().split(/[，,。；;!?！？\n]/,1)[0];
  if (!lead.startsWith(cue) || secondsIn(lead).length!==1 || secondsIn(lead)[0]!==start) return;
  const deaths=b.events.filter(row=>row.kind==='death' && row.aliases?.includes(ref));
  const [primary]=deaths;
  if (deaths.length!==1 || primary.fightFrom==null || !Number.isFinite(primary.fightFrom) ||
      Math.floor(primary.t)!==at || primary.t>b.to || start<primary.fightFrom || start<b.from) return;
  const me=b.heroes.findIndex(h=>h.side==='me' && h.hero===b.me);
  const casts=b.events.filter(row=>row.kind==='cast' && row.actor===me && Math.floor(row.t)===start);
  const [row]=casts;
  if (casts.length!==1 || !row.cite?.startsWith('cast:'+b.me+':') || !row.key || row.target==null ||
      !b.heroes[me]?.singleBody || !b.heroes[me].abilities?.some(a=>a.key===row.key && a.ultimate)) return;
  const target=b.heroes[row.target];
  if (!target?.singleBody || target.side!=='enemy' || !primary.fightSeats?.includes(row.target) ||
      !primary.fightSeats.includes(me)) return;
  const name=b.names[target.hero];
  if (!name || !detail.toLowerCase().includes(name.toLowerCase())) return;
  // A target mentioned elsewhere in the paragraph is unrelated. Require
  // the player's action in the timed clause, with the target as its object.
  const subject=lead.slice(cue.length).trim();
  const object=(text:string)=>{
    const i=text.toLowerCase().indexOf(name.toLowerCase());
    if (i<1) return false;
    const before=text.slice(0,i), after=text.slice(i+name.length);
    if (/^你(?:吼了?|晕了?|控住了?|大了?)\s*$/u.test(before)) return !/^(?:吗|还是|[?？])/u.test(after);
    if (/^你(?:对|朝|向)\s*$/u.test(before)) return /^\s*(?:开大|(?:放|交|用)了?(?:大招|大)|吼)/u.test(after);
    return !/^[\p{L}\p{N}_]/u.test(after) &&
      /^(?:you (?:ulted|used (?:your )?(?:ult|ultimate) on)|(?:usaste|lanzaste) (?:tu |la )?definitiva (?:a|sobre)|ты (?:дал ульт в|применил ульт к))\s+$/iu.test(before);
  };
  if (!object(subject) && !(/^你(?:开团|先手)$/u.test(subject) && object(detail.trim()))) return;
  return {cue:row,primary};
}

// A number beside a clock can also be damage, farm, etc. Only move the
// playhead for an unambiguous team lead in the same clause as that clock.
function namesLead(text:string, peak:NonNullable<Playback['leadPeaks']>[number]) {
  const clause=text.normalize('NFKC').replace(/^[\s,:]+/,'').split(/[;。!?！？\n]|[.,](?!\d)/,1)[0].trim();
  const m=/^([^0-9+−-]+)([+−-]?)(\d{1,3}(?:[,. ]\d{3})+|\d+)\s*(?:金(?:币)?|块|gold|oro|de oro|золота)?$/iu.exec(clause);
  if (!m || Number(m[3].replace(/[,. ]/g,''))!==peak.value) return false;
  const label=m[1].trim().replace(/^(?:我方|我队|我们|己方|你们)?(?:团队|全队|总)?(?:经济|金币)?/,'');
  if (peak.ahead==='my_team') return !/[-−]/.test(m[2]) &&
    /^(?:领先了?|(?:we (?:were |are )?)?(?:up|ahead|led)(?: by)?|(?:our |a )?(?:gold )?lead(?: of)?|(?:наше )?преимущество(?: в)?|(?:nuestra )?ventaja(?: de)?)$/iu.test(label);
  return peak.ahead==='enemy' && m[2]!=='+' &&
    /^(?:落后了?|(?:we (?:were |are )?)?(?:behind|trailed|down)(?: by)?|(?:наше )?отставание(?: в)?|(?:nuestra )?desventaja(?: de)?)$/iu.test(label);
}

// The first minute of a lead can be half an hour before its peak. A finding
// without a clock may use its own opening fact, unless it names another play.
function citedPeak(e:EvidenceItem, b:Playback, from:number, cue?:string, chapter?:Pick<Stop,'title'|'detail'>) {
  if (!Array.isArray(b.leadPeaks) || !e.refs?.[0]?.startsWith('window:'+b.me+':')) return;
  const peaks=b.leadPeaks.filter(p=>p?.ref===e.refs[0]);
  if (peaks.length!==1 || peaks[0].from!==from) return;
  const [peak]=peaks, at=peak.t;
  if (!Number.isSafeInteger(at) || at<=from || at>b.to || !Number.isFinite(peak.value)) return;
  const parts=splitClockSegments(e.fact.trimStart());
  if (cue!=null) {
    if (parseClock(cue)!==at) return;
  } else {
    if (parts[0]?.kind!=='clock' || parts[0].sec!==at) return;
    for (const line of [chapter?.title,chapter?.detail]) {
      const first=splitClockSegments(line?.trimStart() ?? '')[0];
      if (first?.kind==='clock' && first.sec!==at) return;
    }
  }
  const named=parts.some((p,i)=>{
    const next=parts[i+1];
    return (cue!=null || i===0) && p.kind==='clock' && p.sec===at && next?.kind==='text' && namesLead(next.text,peak);
  });
  return named ? at : undefined;
}

// The chapter clock can be inherited from the siege's first hit. Its title
// can instead name the fall. Require the same second in the siege record
// and a unique matching building in this replay.
function pauseAt(e: EvidenceItem, b: Playback, cue?: string,
  chapter?: Pick<Stop,'title'|'detail'|'evidence'>): { t: number | null; fall?: ReplayEvent } {
  const anchor = evidenceTime(e,b);
  if (anchor!=null) {
    const peak=citedPeak(e,b,anchor,cue,chapter);
    if (peak!=null) return {t:peak};
  }
  if (anchor != null && e.refs[0].startsWith('sieges:'+b.me+':')) {
    const rows = b.events.filter(row => row.kind==='building' && row.cite===e.refs[0]);
    const [fall] = rows;
    if (rows.length===1 && fall.pushFrom===anchor && fall.t>=anchor && fall.t<=b.to) {
      const sec = Math.floor(fall.t), at = parseClock(cue);
      if (at===sec) return {t:fall.t,fall};
      if (!chapter) return {t:anchor};
      // Findings have no separate clock. Only take their opening timestamp,
      // and only with their own evidence, even when a story shares this play.
      const named = secondsIn(chapter.title), lead = splitClockSegments(chapter.detail.trimStart())[0];
      const pointsHere = cue ? at===anchor && named.length===1 && named[0]===sec
        : lead?.kind==='clock' && lead.sec===sec;
      if (pointsHere && secondsIn(e.fact).includes(sec) && !b.events.some(other =>
        other!==fall && Math.floor(other.t)===sec && chapter.evidence.some(record =>
          record.refs.some(ref => matchesEvent(other,ref))))) {
        return {t:fall.t,fall};
      }
    }
  }
  return {t:timelineAt(e,b,anchor,cue)};
}

// A minute-long timeline does not identify a death. Its separate fight
// citation must resolve to a unique row at the time named in the prose.
function afterFall(cue:ReplayEvent, evidence:EvidenceItem[], b:Playback, detail:string) {
  const named = secondsIn(detail).filter(sec => sec>Math.floor(cue.t));
  if (!named.length) return;
  const cited = b.events.filter(row => row.t<=b.to && named.includes(Math.floor(row.t)) &&
    evidence.some(e => e.refs.some(ref => matchesEvent(row,ref))));
  const [primary] = cited;
  if (cited.length!==1 || primary.kind!=='death') return;
  for (const e of evidence) {
    const window = /^timeline:(-?\d+)-(-?\d+)$/.exec(e.refs[0]);
    if (!window || parseClock(e.clock)!==Number(window[1]) || Number(window[1])>cue.t || primary.t>Number(window[2])) continue;
    if (secondsIn(e.fact).includes(Math.floor(primary.t)) && e.refs.some(ref =>
      ref.startsWith('fights:'+b.me+':') && matchesEvent(primary,ref))) return {cue,primary};
  }
}

// A timeline citation opens at its left edge. When the coach called out a
// particular second inside it, pause there only if the film has an event in
// that second. A range alone cannot identify a particular log row.
function timelineAt(e: EvidenceItem, b: Playback, anchor:number | null, cue?: string) {
  const window = /^timeline:(-?\d+)-(-?\d+)$/.exec(e.refs[0]);
  if (!window || anchor == null || anchor !== Number(window[1])) return anchor;
  const sec = parseClock(cue);
  if (sec == null || sec < anchor || sec > Number(window[2]) || sec > b.to) return anchor;
  // Two heroes can die in the same second. Keep both deaths ahead of the
  // playhead instead of borrowing an unrelated event's fractional timestamp.
  return b.events.some(x => Math.floor(x.t) === sec && x.t <= Number(window[2]) && x.t <= b.to) ? sec : anchor;
}

/** Preserve the coach's reading order. Only a verified evidence clock can move the board. */
export function coachStops(review: DeepReview | null, b: Playback) {
  if (!review || String(review.match_id) !== b.match_id || review.hero !== b.me || review.source_mode === 'opendota_parsed_only') return [];
  const stops: Stop[] = [];
  const add = (title: string, detail: string, items: EvidenceItem[] = [], cue?: string) => {
    const evidence = items.filter(e => e.refs?.length && e.fact?.trim());
    for (const anchor of evidence) {
      const {t:at,fall} = pauseAt(anchor,b,cue,{title,detail,evidence});
      const pair = fall ? afterFall(fall,evidence,b,detail) :
        pairedAction(anchor,evidence,b,cue) ?? (evidence.length===1 ? fightCast(anchor,b,cue,detail) : undefined);
      const t = pair?.cue.t ?? at;
      if (t == null || t < b.from || t > b.to) continue;
      // Identical clocks can refer to different casts and deaths. Only
      // coalesce notes that open on the same row with the same follow-up.
      // A verified peak is a whole minute, not an event. A position sample
      // at that minute must not swallow its separately seekable source.
      const identity=(ref?:string,clock?:string|null)=>ref?.startsWith('window:') && parseClock(clock)!==t
        ? ref : exactEventRef(b,t,ref);
      const ref = identity(pair?.cue.ref ?? anchor.refs[0],anchor.clock);
      const other = stops.find(s => s.t === t && s.pair?.primary.ref === pair?.primary.ref &&
        identity(stopRef(s),s.anchors?.[0]?.clock) === ref);
      if (other) {
        // Share a marker, not the analysis. Keep the original sequence of
        // evidence for this beat separate from another decision at the same time.
        other.anchors?.push(anchor);
      } else stops.push({ t, title, detail, evidence, anchors:[anchor], ...(pair && {pair}) });
      return;
    }
  };
  for (const s of review.story ?? []) add(s.title,s.detail,s.evidence,s.clock ?? undefined);
  for (const f of review.findings ?? []) add(f.title,f.claim,f.evidence);
  for (const h of review.highlights ?? []) add(h.title,h.detail,h.evidence);
  if (review.game_plan?.why) add(review.verdict,review.game_plan.why,review.game_plan.evidence);
  for (const s of review.game_plan?.tempo_check ?? []) add(s.should,s.actual,s.evidence);
  return stops;
}

export interface Clip { from: number; to: number; local?: LocalSource }
export interface Film extends Clip {
  at: number;
  views: {hero: string; sha256: string}[];
  lesson?: { title:string; ref:string; byHero:Record<string,string>; opening?:boolean };
}
/** A release can have several player cameras on one contiguous clock.
 * Only the digest can vary in the URL, never a path supplied by a model. */
export function filmAt(board: Playback, time: number) {
  return board.films?.find(f => f.from >= board.from && f.to <= board.to &&
    time >= f.from && time < f.to && f.views.length &&
    f.views.every(v => /^[0-9a-f]{64}$/.test(v.sha256) && board.heroes.some(h=>h.hero===v.hero)));
}

/** Never request footage beyond a contiguous interval of game time. */
export function clipFor(board: Playback, time:number, range?:Clip): Clip | null {
  const window=(board.local?.windows ?? board.clip_windows)?.find(([a,z])=>Number.isFinite(a) && Number.isFinite(z) && a<=time && time<z);
  if(!window || time<board.from || time>board.to) return null;
  if(range && (range.from<window[0] || range.to>window[1])) return null;
  const from=Math.max(board.from,window[0],range?.from ?? time-7);
  const to=Math.min(board.to,window[1],range?.to ?? time+12);
  return to-from>=1 && to-from<=24 ? {from,to,...(board.local && {local:board.local.source})} : null;
}

export type Camera = { yaw: number; pitch: number; zoom: number };
export const defaultCamera: Camera = { yaw: -.46, pitch: .79, zoom: 1 };
export type Shot = {
  pauseOn?:number;
  directed?:boolean;
  measureRef?:string;
  wards?:boolean;
  waves?:boolean;
  // The deliberate cue survives play, pause and theme changes. Playing a
  // different event later cannot select a different camera target by itself.
  frameAt?: number;
  eventRef?: string; overview?: boolean; time: number; playing: boolean; rate: number; mode: 'map' | 'depth' | 'video';
  clip?: Clip | null;
  film?: Film | null;
  lesson?: boolean;
  readAs?: string;
  // A temporary display/transport range. Clocks remain absolute in every view.
  range?: (Clip & {exchangeRef?:string}) | null;
  camera: Camera; focus: number; stop: number | null; inspect: boolean;
};
export const advance = (shot: Shot, elapsedMs: number, end: number): Shot => {
  if (!shot.playing || elapsedMs <= 0) return shot;
  const time = Math.min(shot.time + elapsedMs / 1000 * shot.rate, end);
  if (shot.pauseOn!=null && shot.pauseOn===shot.frameAt && shot.time<shot.pauseOn && time>=shot.pauseOn)
    return {...shot,time:shot.pauseOn,playing:false,pauseOn:undefined};
  return { ...shot, time, playing: time < end };
};
/** Only a known row on the chosen tenth may disambiguate simultaneous plays. */
export function exactEventRef(b:Playback, time:number, ref?:string) {
  const e=ref && eventAt(b,time,ref);
  return e && e.t===time && matchesEvent(e,ref) && e.ref.startsWith('log:') ? e.ref : undefined;
}

/** Player notes and shared perspectives must identify the same record.
 * Neither a matching time alone nor a different player at that time works. */
export function seatEvent(b:Playback,i:number,at?:number,ref?:string) {
  if(!b.heroes[i] || !Number.isFinite(at) || !ref?.startsWith('log:'))return;
  return b.events.find(e=>e.t===at && e.ref===ref && (e.actor===i || e.target===i));
}

// A translated board may no longer have the row. Only keep a short, local
// window if it still contains both the selected event and the playhead.
export function restoredActionRange(b:Playback, s:Pick<Shot,'time'|'range'|'frameAt'|'eventRef'>) {
  const {range,frameAt,time,eventRef}=s;
  if (!range || frameAt==null) return;
  const {from,to}=range;
  if (b.from<=from && from<to && to<=b.to && from<=time && time<=to &&
      from<=frameAt && frameAt<=to && exactEventRef(b,frameAt,eventRef)) return range;
}

export function shareReplay(origin: string, b: Playback, lang: Lang, time: number | null, chosen?:string) {
  const url = new URL('/r/' + b.match_id, origin);
  url.search = new URLSearchParams({ hero: b.me, lang }).toString();
  if (time != null) {
    const at=Math.floor(time * 10 + 1e-6) / 10;
    url.searchParams.set('t',String(at));
    const ref=exactEventRef(b,at,chosen);
    if (ref) url.searchParams.set('event',ref);
    else if (chosen === CLOCK_ONLY) url.searchParams.set('frame',CLOCK_ONLY);
  }
  return url.toString();
}
