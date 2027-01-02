import { clock, cooldownLeft, heroOfName } from '../query.js';
import { uniqueUnit } from './decisionSample.js';
import { gameEnd } from './shared.js';

// The coach compares commands, not hits or immunity periods. A player can
// use BKB far from this fight. Never join across a death, even an Aegis
// resurrection. Keep the original tenth rather than ordering tied rows.
const unknown = () => null;
const limit = 6;
const stamp = t => Number.isFinite(t) && Number.isSafeInteger(t * 10);

export function opposingCommands(trace, h, key, ctx) {
  const hero = trace.heroes[h];
  const loggedUltimate = (i, k) => ctx?.isUltimate?.(k) === true &&
    trace.abilities?.[i]?.[k]?.levels?.some(([t, lv]) => Number.isFinite(t) && lv > 0);
  if (!uniqueUnit(trace, h) || ![2, 3].includes(hero.team) ||
      !loggedUltimate(h, key) ||
      ![trace.casts, trace.item_uses, trace.deaths].every(a => Array.isArray(a) &&
        a.every(r => Array.isArray(r) && r.length >= 3 && stamp(r[0])))) return unknown;
  const last = gameEnd(trace);
  const foe = new Map();
  trace.heroes.forEach((u, i) => {
    if (u.team === (hero.team === 2 ? 3 : 2) && uniqueUnit(trace, i)) {
      foe.set(u.npc, { hero: u.key, seat: i });
    }
  });
  const actions = [];
  function add(row, item) {
    const [t, by, ability] = row;
    if (t < 0 || t > last) return;
    const actor = foe.get(trace.names[by]);
    const action = trace.names[ability];
    if (!actor || !action || (item ? action !== 'item_black_king_bar' : !loggedUltimate(actor.seat, action))) return;
    const target = row[item ? 4 : 3];
    const unit = Number.isInteger(target) ? heroOfName(trace, target) : -1;
    const entry = { hero: actor.hero, action, clock: clock(t) + '.' + (t * 10) % 10 };
    if (unit >= 0 && uniqueUnit(trace, unit)) entry.target = trace.heroes[unit].key;
    actions.push({ t, entry });
  }
  for (const r of trace.casts) add(r, false);
  for (const r of trace.item_uses) add(r, true);
  const deaths = trace.deaths.map(([t, id]) => [t, trace.heroes[heroOfName(trace, id)]?.key]);
  return at => {
    if (!stamp(at) || at < 0 || at > last) return null;
    const nearby = actions.filter(({ t, entry }) => Math.abs(t * 10 - at * 10) <= 120 &&
      !deaths.some(([time, victim]) => (victim === hero.key || victim === entry.hero) &&
        time >= Math.min(at, t) && time <= Math.max(at, t)));
    if (!nearby.length) return null;
    const rows = nearby.sort((a, b) => Math.abs(a.t * 10 - at * 10) - Math.abs(b.t * 10 - at * 10))
      .slice(0, limit).sort((a, b) => a.t - b.t).map(({ t, entry }) => {
        const delta = (t * 10 - at * 10) / 10;
        const order = delta === 0 ? { same_tenth: true } : delta < 0 ? { earlier_by_s: -delta } : { later_by_s: delta };
        const remaining = delta > 0 ? cooldownLeft(trace.abilities[h][key], t) : null;
        const cooling = remaining != null && remaining > 0;
        return { ...entry, ...order, ...(cooling ? { audited_spell_cooling: true } : {}) };
      });
    return { rows, ...(nearby.length > limit ? { additional_pairs: nearby.length - limit } : {}) };
  };
}
