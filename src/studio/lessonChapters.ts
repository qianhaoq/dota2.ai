import type { DeepReview, EvidenceItem, FindingAction, ReviewFinding, ReviewHighlight } from '../agent/api';
import { splitClockSegments } from '../agent/reviewShareCard';
import { citedPlay } from './inkCitations';
import { isNonCombatAbility } from '../../packages/review-engine/src/trace/tools/shared.js';
import { CLOCK_ONLY, eventAt, evidenceTime, exactEventRef, stopRef, type Playback, type Stop, type ReplayEvent } from './playback';

export type LessonNote = {
  kind: 'keep' | 'change' | 'story' | 'tempo' | 'plan';
  title: string; detail: string; actions?: FindingAction[]; evidence: EvidenceItem[];
};
export type Chapter = {
  at: number; ref: string; index: number; before: number; after: number;
  event?: ReplayEvent; notes: LessonNote[]; pair?: [string,string];
};

// The review chooses the plays. A timestamp is never enough to attach a
// different note to an action. Even notes with the same source can select
// different frames (e.g. a correction citing an earlier good cast first).
export function lessonChapters(b: Playback, review: DeepReview | null, stops: Stop[]) {
  const chapters: Chapter[] = [];
  if (!review || String(review.match_id) !== b.match_id || review.hero !== b.me ||
    review.source_mode === 'opendota_parsed_only' || !stops.length) return chapters;

  function add(note: LessonNote, decision?: ReviewHighlight | ReviewFinding) {
    const { index, direct } = decision ? citedPlay(decision, stops, b) : {
      index: stops.findIndex(s => (s.anchors ?? s.evidence).some(e => note.evidence?.includes(e))), direct: undefined,
    };
    const stop = stops[index];
    if (!stop) return;
    const at = direct?.time ?? stop.t;
    const ref = direct?.ref ?? exactEventRef(b, at, stopRef(stop)) ?? CLOCK_ONLY;
    if (!(at > b.from && at <= b.to)) return;
    const existing = chapters.find(c => c.at === at && c.ref === ref && (ref !== CLOCK_ONLY || c.index === index));
    if (existing) {
      existing.notes.push(note);
      return;
    }
    chapters.push({
      index, at, ref, notes: [note],
      before: Math.max(b.from, Math.floor(at) - 5),
      after: Math.min(b.to, Math.ceil(at) + 15),
    });
  }
  for (const f of review.findings ?? []) add({kind:'change',title:f.title,detail:f.claim,actions:f.actions,evidence:f.evidence}, f);
  for (const h of review.highlights ?? []) add({kind:'keep',title:h.title,detail:h.detail,evidence:h.evidence}, h);
  for (const s of review.story ?? []) add({kind:'story',title:s.title,detail:s.detail,evidence:s.evidence});
  for (const r of review.game_plan?.tempo_check ?? []) add({kind:'tempo',title:r.should,detail:r.actual,evidence:r.evidence});
  const plan = review.game_plan;
  if (plan?.why) add({kind:'plan',title:review.verdict,detail:plan.why,evidence:plan.evidence});

  // Preserve a verified directing pair for this specific citation only.
  for (const c of chapters) {
    const p = review.watch?.find(w => w.ref && c.ref!==CLOCK_ONLY &&
      exactEventRef(b,c.at,w.ref)===c.ref && c.notes.some(n => n.evidence[0]?.refs[0] === w.ref));
    if (p && b.heroes.some(h => h.hero === p.ally && h.side !== 'enemy') &&
      b.heroes.some(h => h.hero === p.enemy && h.side === 'enemy')) c.pair = [p.ally, p.enemy];
  }
  // Keep separated phases of one observation navigable, e.g. taking
  // Roshan and later losing Aegis. An extra camera carries no verdict.
  for (const original of [...chapters]) {
    for (const m of linkedMoments(b,original)) {
      if (!m.event || (m.at>=original.before && m.at<=original.after) ||
          chapters.some(c=>c.ref===m.ref && c.at===m.at)) continue;
      chapters.push(m);
    }
  }
  return chapters.sort((a,z) => a.at - z.at);
}

// A time window describes simultaneity, not causality. Include every
// player's casts and items, not just those of the two directed cameras.
export function chapterLog(b: Playback, c: Chapter) {
  return b.events.filter(e => e.t >= c.before && e.t <= c.after);
}

export function chapterKeyPlays(b: Playback, c: Chapter, log: ReplayEvent[]) {
  const me = b.heroes.findIndex(h => h.side === 'me');
  const ultimates = b.heroes.map(h => new Set(h.abilities?.filter(a=>a.ultimate).map(a=>a.key)));
  return log.filter(e => e.ref === c.ref || e.actor === me || e.target === me ||
    (e.kind==='cast' && e.actor!=null && !!e.key && (ultimates[e.actor]?.has(e.key) ||
      (e.target!=null && b.heroes[e.target]?.side==='ally' && b.heroes[e.actor]?.side==='enemy'))) ||
    e.kind === 'building' || e.kind === 'death' || e.kind === 'roshan');
}

// For "same button, different situation" compare recorded casts of this
// spell. Never transfer the coach's conclusion to a different use of it.
export function otherCasts(b: Playback, c: Chapter, log: ReplayEvent[]) {
  const me = b.heroes.findIndex(h => h.side === 'me');
  if (me < 0 || !b.heroes[me].singleBody || !b.gaps || b.gaps.includes('casts')) return [];
  const keys = new Set(log.filter(e => e.actor === me && e.kind === 'cast' && e.key && !isNonCombatAbility(e.key)).map(e => e.key));
  return b.events.filter(e => e.actor === me && e.kind === 'cast' && keys.has(e.key) &&
    (e.t < c.before || e.t > c.after) && e.t >= b.from && e.t <= b.to);
}

// No model verdict is inferred from the number of deaths or from the
// winner. These are a chronological index of events in the replay log.
export function recordedChapters(b: Playback, rows: ReplayEvent[]): Chapter[] {
  const events = new Set(rows);
  return b.events.flatMap(event => {
    const { t:at, ref }=event;
    if (!events.has(event) || !(at > b.from && at <= b.to) ||
        exactEventRef(b,at,ref)!==ref) return [];
    return [{event, index:-1, at, ref, notes:[],
      before:Math.max(b.from,Math.floor(at)-5), after:Math.min(b.to,Math.ceil(at)+15)}];
  });
}

// Follow longer arguments across distinct clocks. A state sample must not
// acquire a nearby cast. Each additional clip keeps its own log identity.
export function linkedMoments(b: Playback,c:Chapter) {
  const moments:Chapter[]=[];
  for (const item of c.notes.flatMap(n=>n.evidence)) {
    if (!item.refs?.[0] || !item.fact?.trim()) continue;
    const at=evidenceTime(item,b);
    if (at==null || at<b.from || at>b.to) continue;
    const ref=exactEventRef(b,at,item.refs[0]) ?? CLOCK_ONLY;
    if ((at===c.at && ref===c.ref) || moments.some(m=>m.at===at && m.ref===ref)) continue;
    const event=ref===CLOCK_ONLY ? undefined : eventAt(b,at,ref) ?? undefined;
    moments.push({index:c.index, at, ref, notes:[], event, before:Math.max(b.from,Math.floor(at)-5),
      after:Math.min(b.to,Math.ceil(at)+15)});
  }
  // A positive may begin with a death and explicitly discuss a later
  // buyback fight. Show the player's actual credited kills at the named
  // seconds, never a teammate's kill or a nearby one. Do not infer buyback.
  const me=b.heroes.findIndex(h=>h.side==='me');
  if(me>=0 && b.heroes[me].singleBody && !b.gaps?.includes('deaths')){
    const clocks=new Set(c.notes.filter(n=>n.kind==='keep').flatMap(n=>splitClockSegments(n.detail)
      .flatMap(part=>part.kind==='clock'?[part.sec]:[])));
    for(const event of b.events){
      if(event.kind!=='death' || event.actor!==me || event.target==null ||
         b.heroes[event.target]?.side!=='enemy' || !clocks.has(Math.floor(event.t)) ||
         event.t<=c.after || event.t>b.to || moments.some(m=>m.ref===event.ref)) continue;
      moments.push({index:c.index,at:event.t,ref:event.ref,event,notes:[],
        before:Math.max(b.from,Math.floor(event.t)-9),after:Math.min(b.to,Math.ceil(event.t)+15)});
    }
  }
  return moments.sort((a,z)=>a.at-z.at);
}

// Include the actual timing on both sides of a cited revive or death.
// Keep overlapping silence/stun intervals separate. Their durations
// cannot be added together, nor do gaps imply a usable cast window.
export function controlWindows(b:Playback,c:Chapter,overlapping=false) {
  const me=b.heroes.find(h=>h.side==='me');
  if(!me?.singleBody || !me.controls) return [];
  return me.controls.filter(([a,z,key])=>key!=='debuff_immune' && a<z && a>=b.from && z<=b.to &&
    a<=c.after && z>c.before &&
    // Separate overlapping orders from uncontested control records.
    // Neither establishes whether a specific command was possible.
    (key==='stunned' && b.events.some(e=>e.actor!=null && b.heroes[e.actor]===me &&
      ((e.kind==='cast' && !isNonCombatAbility(e.key))||e.kind==='item') && e.t>a && e.t<z))===overlapping)
    .sort(([a],[t])=>a-t);
}
