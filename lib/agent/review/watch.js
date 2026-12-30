import { MAX_REPLAY_PICKS } from './schema.js';

// A camera direction adds no facts. Only surviving, checked notes may be
// addressed. No model-supplied time, media path, text or log id is copied.
export function verifiedPicks(picks, notes, allies, enemies) {
  if (!Array.isArray(picks)) return null;
  const anchors = new Set(notes.map(note => note?.evidence?.[0]?.refs?.[0]));
  const kept = [];
  for (const pick of picks.slice(0, MAX_REPLAY_PICKS)) {
    const { ref, ally, enemy } = pick ?? {};
    if (typeof ref !== 'string' || !ref || !anchors.has(ref)) continue;
    if (!allies.has(ally) || !enemies.has(enemy) || allies.has(enemy) || enemies.has(ally)) continue;
    anchors.delete(ref);
    kept.push({ ref, ally, enemy });
  }
  return kept.length ? kept : null;
}
