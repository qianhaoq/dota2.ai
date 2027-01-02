/**
 * Display-only samples. The evidence tools still use their original columns.
 * Store the observed instant, not the nearest second. A sparse change list
 * preserves two copies of an item and backpack moves, unlike keyed intervals.
 * No entity handles, player IDs, raw rows or inferred visibility leave here.
 */
const rounded = n => Number.isFinite(n) ? Math.round(n) : null;
const key = /^item_[a-z0-9_]{1,88}$/;
export const SEGMENT_SECONDS = 30;
export const MAX_SAMPLE_STEP = 0.4;

function slotsOf(items) {
  if (!Array.isArray(items)) return null;
  const slots = new Set(), result = [];
  for (const item of items) {
    const s = item?.slot;
    if (!Number.isInteger(s) || s < 0 || s > 17 || slots.has(s) ||
        typeof item.name !== 'string' || !key.test(item.name)) return null;
    slots.add(s);
    // A purchase or an item in the fountain stash does not put it on the hero.
    if (s >= 9 && s <= 14) continue;
    const charges = Number.isSafeInteger(item.charges) && item.charges >= 0 ? item.charges : null;
    result.push([s, item.name, charges]);
  }
  return result.sort((a,b) => a[0] - b[0]);
}

export function frameRecorder() {
  /** @type {Array<Array<number|null>>|null} */
  let samples = [];
  /** @type {Array<[number,number,Array<Array<string|number|null>>]>|null} */
  let inventory = [];
  let previous = null, signature = null, observed = null;
  return {
    push(row) {
      if ((!samples && !inventory) || !Number.isFinite(row?.t)) return;
      const t = Math.round(row.t * 1000) / 1000;
      const slots = slotsOf(row.items);
      const next = slots && JSON.stringify(slots);
      const values=[row.x,row.y,row.life_state,row.hp,row.max_hp,row.mana,row.level];
      if (previous != null && t <= previous) {
        // The server keeps emitting state while the pause-adjusted game
        // clock stands still. Collapse only identical observations. Distinct
        // copies of an item still occupy different slots on the same frame.
        if (t===previous && next===signature && observed && values.every((v,i)=>v===observed[i]))return;
        // Multiple bodies or conflicting measurements cannot be disambiguated.
        samples = inventory = null;
        return;
      }
      const gap = previous == null || t - previous > MAX_SAMPLE_STEP;
      previous = t;
      observed=values;
      if (samples) {
        if (samples.length >= 30000) samples = null;
        else if (Number.isFinite(row.x) && Number.isFinite(row.y)) {
          samples.push([t, Math.round(row.x), Math.round(row.y),
            Number.isInteger(row.life_state) ? Number(row.life_state === 0) : null,
            rounded(row.hp), rounded(row.max_hp), rounded(row.mana), rounded(row.level)]);
        }
      }
      if (!inventory) return;
      // End-exclusive. A missing row terminates the previous known interval,
      // even if we see the very same items again in the following row.
      if (!gap && signature != null) inventory[inventory.length - 1][1] = t;
      const instant = Math.round(t * 1000 + 1) / 1000;
      if (!gap && signature === next && next != null) inventory[inventory.length - 1][1] = instant;
      else if (slots) {
        if (inventory.length >= 3000) inventory = null;
        else inventory.push([t, instant, slots]);
      }
      signature = next;
    },
    finish() {
      return {
        samples: samples?.length ? samples : null,
        // The final millisecond is the last observation at this precision.
        inventory: inventory?.length ? inventory : null,
      };
    },
  };
}
