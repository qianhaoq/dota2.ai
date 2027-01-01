import type { EvidenceItem, ReviewFinding, ReviewHighlight } from '../agent/api';
import { splitClockSegments } from '../agent/reviewShareCard';
import { namesDistance } from '../../lib/agent/review/fightDistance.js';
import { CLOCK_ONLY, evidenceTime, exactEventRef, type Stop, distanceFromPlayer, matchesEvent, parseClock, recentDeath, sampleAt, type Lang, type Playback, type ReplayEvent } from './playback';
import { mapName } from './replayCopy';

// "Axe" cannot match "Axel" or part of an item name.
function named(text: string, label: string) {
  const key = label.toLowerCase(), pos = text.indexOf(key);
  if (pos < 0) return false;
  return /\p{Script=Han}/u.test(key) || !/[\p{L}\p{N}_]/u.test((text[pos-1] ?? '') + (text[pos+key.length] ?? ''));
}

// An aggregate fight ref points at the first death. A second in its fact
// can also identify our earlier cast, but only with a named spell AND target.
// Never pick the nearest event, or a cast from a different part of the fight.
function citedCast(b: Playback, death: ReplayEvent, fact: string) {
  const {fightFrom:from, fightSeats:seats} = death;
  const me = b.heroes.findIndex(h => h.side === 'me' && h.hero === b.me);
  if (from == null || !Number.isSafeInteger(from) || from < b.from || !seats?.includes(me) ||
    !b.heroes[me]?.singleBody || !Array.isArray(b.gaps) || b.gaps.includes('casts') || b.gaps.includes('deaths')) return;
  const parts = splitClockSegments(fact);
  const hits = b.events.filter(row => {
    if (row.kind !== 'cast' || row.actor !== me || row.target == null || !row.key ||
      row.t < from || row.t >= death.t || !seats.includes(row.target) || !row.cite?.startsWith('cast:'+b.me+':')) return false;
    const foe = b.heroes[row.target];
    const spell = b.names[row.key], target = foe && b.names[foe.hero];
    if (foe?.side !== 'enemy' || !foe.singleBody || !spell || !target) return false;
    return parts.some((p,i) => {
      const tail = parts[i+1];
      if (p.kind !== 'clock' || p.sec !== Math.floor(row.t) || tail?.kind !== 'text') return false;
      const clause = tail.text.split(/[，,。；;.!?！？\n]/,1)[0].toLowerCase();
      return named(clause,spell) && named(clause,target);
    });
  });
  return hits.length === 1 ? hits[0] : undefined;
}

export function decisionRows(evidence: EvidenceItem[], b: Playback, time: number) {
  const rows = new Set<ReplayEvent>();
  for (const e of evidence) {
    if (!e.fact?.trim()) continue;
    const clocks = splitClockSegments(e.fact).flatMap(p => p.kind === 'clock' ? [p.sec] : []);
    for (const ref of e.refs ?? []) {
      const hits = b.events.filter(row => matchesEvent(row, ref));
      if (hits.length !== 1) continue;
      const row = hits[0], sec = Math.floor(row.t);
      if (!(row.t >= b.from && row.t <= b.to)) continue;
      const timed = parseClock(e.clock) === sec || parseClock(e.clock) === row.t || clocks.includes(sec);
      // Grouped objective refs (several towers, for instance) can span
      // minutes. Each must be timed in this note's own evidence.
      if (Math.abs(row.t - time) > 20 && !(row.kind === 'building' && timed)) continue;
      if (row.ref !== ref && !timed) continue;
      rows.add(row);
      if (row.kind === 'death' && ref.startsWith('fights:'+b.me+':') && e.refs[0]===ref) {
        const cast = citedCast(b,row,e.fact);
        if (cast) rows.add(cast);
      }
    }
  }
  return b.events.filter(row => rows.has(row));
}

// Keep the original fight measurement and the player's own sample separate.
// The two endpoints must both exist. Proximity never implies spell readiness.
export function decisionDistances(rows: ReplayEvent[], evidence: EvidenceItem[], b: Playback, lang: Lang) {
  const deaths = rows.filter(row => row.kind === 'death' && row.fightFrom != null);
  if (deaths.length !== 1) return;
  const [death] = deaths;
  const {fightFrom:from, fightCenter:center, fightSeats:seats} = death;
  if (from == null || !Number.isSafeInteger(from) || !center?.every(Number.isFinite) || !seats) return;
  const casts = rows.filter(row => row.kind === 'cast' && row.t >= from && row.t < death.t &&
    row.actor != null && b.heroes[row.actor]?.side === 'me');
  if (casts.length !== 1) return;
  const [cast] = casts;
  const sources = evidence.filter(e => e.refs?.some(ref => ref.startsWith('fights:'+b.me+':') && matchesEvent(death,ref)));
  const allies = b.heroes.flatMap((u,i) => {
    const name = b.names[u.hero];
    if (u.side !== 'ally' || seats.includes(i) || !name) return [];
    const a = sampleAt(b,i,from);
    if (a?.[2] !== 1 || recentDeath(b,i,from)) return [];
    const field = Math.round(Math.hypot(a[0]-center[0],a[1]-center[1]));
    if (!sources.some(e => [name,mapName(b,u.hero,lang)].some(n => namesDistance(e.fact,n,field)))) return [];
    const actual = distanceFromPlayer(b,i,cast.t);
    return actual == null ? [] : [{name,field,actual}];
  });
  if (allies.length) return {from,at:Math.floor(cast.t),allies};
}

/** An exact pause can be shared by different comments. Use this comment's
 * own citations, not all the references that landed in the chapter. */
export function citedPlay(note: ReviewHighlight | ReviewFinding, stops: Stop[], board: Playback) {
  const index = stops.findIndex(s => (s.anchors ?? s.evidence).some(item => note.evidence?.includes(item)));
  if (index < 0) return { index, rows: [] };
  const stop = stops[index];
  // A correction may cite a successful play first for comparison. Only use
  // the coach's chosen clock when it identifies a unique verified record.
  // Leave the film programme and chapter order untouched.
  const clock = parseClock(note.headline?.value);
  const named = clock == null ? [] : note.evidence.filter(e => e.refs?.length && e.fact?.trim() && parseClock(e.clock) === clock);
  const at = named.length === 1 ? evidenceTime(named[0],board) : null;
  const time = at ?? stop.t;
  const shared = !stop.evidence.some(e => note.evidence.includes(e));
  const source = at != null ? named[0] : stop.anchors?.find(e => note.evidence.includes(e));
  const direct = shared || time !== stop.t
    ? {time, ref:exactEventRef(board,time,source?.refs[0]) ?? CLOCK_ONLY} : undefined;
  const rows = decisionRows(note.evidence,board,time);
  // Three clocks fit across a narrow phone. Keep the cited pause in the
  // strip even when the evidence also includes a long lead-in.
  const pivot = rows.findIndex(row => row.t >= time);
  const first = Math.max(0, Math.min(rows.length - 3, (pivot < 0 ? rows.length : pivot) - 1));
  return { index, rows: rows.slice(first, first + 3), direct };
}
