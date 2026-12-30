import { abilityLevel, clock, manaCost } from '../../query.js';
import { sampledTimer, uniqueUnit } from '../decisionSample.js';

// A cost first observed mid-interval says nothing about the earlier
// samples. A stolen spell can also disappear and be learned again.
function observedCost(entry, from, to = from) {
  if (!abilityLevel(entry,from) || !Array.isArray(entry.costs)) return null;
  const lost = entry.levels.filter(([t,lv]) => t <= to && !lv).at(-1);
  if (lost && (lost[0] >= from || !entry.costs.some(([t]) => t > lost[0] && t <= from))) return null;
  const start = manaCost(entry,from), least = manaCost(entry,from,to);
  return start != null && Number.isFinite(start) && least != null && Number.isFinite(least) && least > 0 ? least : null;
}

// State buckets are rounded to the nearest second. Only include complete
// buckets between the cast and death, never a nearby fallback or the cast's
// own bucket. This reports sampled mana, not continuous castability.
export function afterLastCast(trace, h, death, casts, abilities, triggered) {
  if (!casts.length || !uniqueUnit(trace,h)) return null;
  const at = Math.max(...casts.map(c => c[0]));
  const last = casts.filter(c => c[0] === at);
  if (last.length !== 1 || !Number.isFinite(at)) return null;
  const ability = trace.names[last[0][2]], entries = trace.abilities[h];
  const cost = observedCost(entries[ability], at);
  if (cost == null) return null;
  const first = Math.floor(at + .5) + 1, end = Math.floor(death - .5);
  if (first > end) return null;
  const state = trace.states[h];
  let peak = 0;
  for (let sec = first; sec <= end; sec++) {
    const i = sec - trace.t0, mana = state.mana?.[i], high = state.mana_peak?.[i];
    if (state.alive?.[i] !== 1 || !Number.isFinite(mana) || mana < 0 || !Number.isFinite(high) || high < mana) return null;
    peak = Math.max(peak, high);
  }
  const above = [];
  for (const { ability: key } of abilities) {
    if (triggered.has(key) || casts.some(c => trace.names[c[2]] === key)) continue;
    const entry = entries[key];
    const least = observedCost(entry, first - .5, end + .5);
    if (least != null && least > peak) {
      above.push({ ability: key, min_mana_cost: least, cooldown_left_at_last_sample: sampledTimer(entry,end) });
    }
  }
  if (!above.length) return null;
  return {
    clock: clock(at), ability, mana_cost: cost, first_sample: clock(first), last_sample: clock(end),
    last_mana: state.mana[end - trace.t0], peak_sampled_mana: peak, costs_above_sampled_mana: above,
  };
}

// Charges can build back up while an item is cooling down. The timer
// identifies a running cooldown. Only the same hero's item-use log can
// identify an activation, and only within this uninterrupted possession.
export function chargeCooldowns(trace, h, death, charged, uses, deathRow = null) {
  if (!charged?.length || !uniqueUnit(trace,h)) return null;
  const out = [];
  for (const {item, charges_at_death: count} of charged) {
    if (!(count > 0)) continue;
    const key = 'item_' + item, entry = trace.items[h][key];
    const held = entry?.held?.find(([a,b]) => a <= death && death < b);
    if (!held || !Array.isArray(entry.cd)) continue;
    const points = trace.item_charges[h][key];
    const last = points.filter(([t]) => t >= held[0] && t <= death).at(-1);
    if (!last || last[1] !== count) continue;
    const spans = entry.cd.filter(([a,b]) => a <= death && death < b);
    if (spans.length !== 1) continue;
    const [start, end, initial] = spans[0];
    if (![start,end,initial].every(Number.isFinite) || start < held[0]) continue;
    const left = Math.round((initial - (death - start)) * 10) / 10;
    if (left <= 0) continue;
    const logged = uses?.filter(x => x.item === item && Math.round((death + x.dt) * 10) / 10 >= held[0] &&
      (x.dt < 0 || (x.dt === 0 && deathRow != null && Number.isSafeInteger(deathRow) &&
        Number.isSafeInteger(x.row) && x.row >= 0 && x.row < deathRow)));
    const use = logged?.length ? Math.round((death + Math.max(...logged.map(x => x.dt))) * 10) / 10 : null;
    out.push({item, charges: count, cooldown_from: clock(start), cooldown_left_at_death: left,
      last_use_in_window: use == null ? null : clock(use)});
  }
  return out.length ? out : null;
}
