// Replay samples can record two upgrades on the same hero level. Report
// gaps only up to the highest observed level, never infer a skipped point.
/** @param {ReadonlyArray<readonly unknown[]>|null|undefined} skills */
export function unobservedLevels(skills) {
  const observed = new Set();
  for (const record of skills??[]) {
    if (record[4]!=='ability' && record[4]!=='ultimate') continue;
    const level = record[3];
    if (typeof level!=='number'||!Number.isSafeInteger(level)||level<1) return null;
    observed.add(level);
  }
  if (!observed.size) return null;
  const missing = [];
  for (let level=1;level<=Math.min(7,Math.max(...observed));level++) {
    if (!observed.has(level)) missing.push(level);
  }
  return missing;
}
