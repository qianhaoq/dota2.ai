import { MAX_REPLAY_PICKS } from './schema.js';

// A camera direction adds no facts. Only surviving, checked notes may be
// addressed. No model-supplied time, media path, text or log id is copied.
export function verifiedPicks(picks, notes, allies, enemies) {
  if (!Array.isArray(picks)) return null;
  const first = notes.map(note => note?.evidence?.[0]?.refs?.[0]);
  const anchors = new Set(first);
  const unique = ref => typeof ref === 'string' && !!ref && first.includes(ref) && first.indexOf(ref)===first.lastIndexOf(ref);
  const kept = [];
  for (const pick of picks.slice(0, MAX_REPLAY_PICKS)) {
    const { ref, ally, enemy } = pick ?? {};
    if (typeof ref !== 'string' || !ref || !anchors.has(ref)) continue;
    if (!allies.has(ally) || !enemies.has(enemy) || allies.has(enemy) || enemies.has(ally)) continue;
    anchors.delete(ref);
    // Optional links only address other unambiguous surviving notes. A setup
    // must actually precede the play. Recheck against the playable clock in
    // the client as it can cue an earlier cast within the cited fight.
    const when = key => notes[first.indexOf(key)]?.evidence?.[0]?.clock;
    const second = key => {
      const parts = /^(\d+):([0-5]\d(?:\.\d+)?)$/.exec(when(key));
      return parts ? Number(parts[1])*60+Number(parts[2]) : NaN;
    };
    const related = key => unique(ref) && unique(key) && key!==ref &&
      Number.isFinite(second(ref)) && Number.isFinite(second(key)) && second(key)!==second(ref);
    const setup = related(pick.setup) && second(pick.setup)<second(ref) ? pick.setup : null;
    const compare = related(pick.compare) && pick.compare!==setup ? pick.compare : null;
    kept.push({ref,ally,enemy,...(setup && {setup}),...(compare && {compare})});
  }
  return kept.length ? kept : null;
}
