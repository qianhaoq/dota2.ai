/** The replay may run on after the Ancient falls. Keep combat-log precision, but never
 * extend a partial recording past its final sampled second. Both board and track use this cut. */
export function recordedAncientFall({ t0, n, buildings, names }) {
  if (!Array.isArray(buildings) || !Array.isArray(names)) return null;
  const from = Math.max(0, t0);
  return buildings.find(r => Array.isArray(r) && Number.isFinite(r[0]) && r[0] >= from && r[0] < t0 + n &&
    typeof names[r[1]] === 'string' && /^npc_dota_(goodguys|badguys)_fort$/.test(names[r[1]]))?.[0] ?? null;
}
