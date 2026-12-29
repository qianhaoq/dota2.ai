/**
 * Read helpers over a `dota2.ai/match-trace@1` object (./build.js). Pure.
 */

export const clock = (t) => {
  const s = Math.abs(Math.trunc(t));
  return `${t < 0 ? '-' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Seconds from a number, a numeric string, or "mm:ss" ("-1:30" before the horn). Null when unreadable. */
export function seconds(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const m = v.trim().match(/^(-)?(\d{1,3}):([0-5]\d)$/);
  if (m) return (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  const n = Number(v);
  return v.trim() !== '' && Number.isFinite(n) ? n : null;
}

const norm = (s) => String(s).trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/['’]/g, '').replace(/[\s-]+/g, '_');
const squash = (s) => norm(s).replace(/_/g, '');

/** Index of a hero in the trace by its key ("beastmaster", "Phantom Assassin", "Nature's Prophet", "antimage", "npc_dota_hero_axe"), or -1. */
export function heroIndex(trace, hero) {
  if (hero == null || !Array.isArray(trace?.heroes)) return -1;
  const k = norm(hero);
  const exact = trace.heroes.findIndex((h) => h.key === k);
  if (exact >= 0) return exact;
  const sq = squash(hero);
  return sq ? trace.heroes.findIndex((h) => squash(h.key) === sq) : -1;
}

/** A unit's name without the engine prefixes: "npc_dota_hero_axe" → "axe". */
export const unit = (s) => (typeof s === 'string' ? s.replace(/^(illusion:)?npc_dota_hero_/, '$1').replace(/^npc_dota_/, '') : null);
export const nameOf = (trace, i) => (i >= 0 ? unit(trace.names[i]) : null);
/** Index of a hero from an index into `trace.names`, or -1 when that name is not a hero of this match. */
export function heroOfName(trace, i) {
  const s = i >= 0 ? trace.names[i] : null;
  return s ? trace.heroes.findIndex((h) => h.npc === s) : -1;
}

/**
 * Creep-heroes and ward-type hero summons that cannot be dominated by Helm of the Dominator,
 * Helm of the Overlord, Enchantress Enchant, or Chen Holy Persuasion.
 */
const NON_DOMINATABLE_SUMMON_PREFIXES = [
  ['npc_dota_lone_druid_bear', 'lone_druid'],
  ['npc_dota_brewmaster_', 'brewmaster'],
  ['npc_dota_warlock_golem', 'warlock'],
  ['npc_dota_visage_familiar', 'visage'],
  ['npc_dota_shadow_shaman_ward', 'shadow_shaman'],
  ['npc_dota_witch_doctor_death_ward', 'witch_doctor'],
  ['npc_dota_venomancer_plague_ward', 'venomancer'],
  ['npc_dota_techies_', 'techies'],
  ['npc_dota_undying_zombie', 'undying'],
  ['npc_dota_unit_undying_zombie', 'undying'],
  ['npc_dota_pugna_nether_ward', 'pugna'],
  ['npc_dota_tusk_frozen_sigil', 'tusk'],
  ['npc_dota_rattletrap_cog', 'rattletrap'],
  ['npc_dota_phoenix_sun', 'phoenix'],
  ['npc_dota_weaver_swarm', 'weaver'],
  ['npc_dota_juggernaut_healing_ward', 'juggernaut'],
  ['npc_dota_ignis_fatuus', 'keeper_of_the_light'],
];

/**
 * Regular summoned creeps that can be dominated by enemy Helm of the Dominator / Helm of the Overlord
 * or by Enchantress / Chen. Ownership is resolved ONLY when the trace proves no enemy could dominate them
 * (every enemy inventory is present without Helm of the Dominator / Overlord, no enemy used either Helm,
 * and no enemy hero is Chen or Enchantress).
 */
const DOMINATABLE_SUMMON_PREFIXES = [
  ['npc_dota_furion_treant', 'furion'],
  ['npc_dota_lycan_wolf', 'lycan'],
  ['npc_dota_beastmaster_', 'beastmaster'],
  ['npc_dota_eidolon', 'enigma'],
  ['npc_dota_broodmother_spider', 'broodmother'],
  ['npc_dota_invoker_forged_spirit', 'invoker'],
  ['npc_dota_clinkz_skeleton_archer', 'clinkz'],
];

/**
 * Heroes that can steal or morph-copy other heroes' summoning spells (Rubick Spell Steal,
 * Morphling Morph). When either hero is in the match, summon unit names identify the original
 * ability's hero rather than the controller, so summon ownership stays unknown (`null`).
 */
const SPELL_COPIER_HEROES = new Set(['rubick', 'morphling']);
const DOMINATION_HEROES = new Set(['chen', 'enchantress']);
const DOMINATION_ITEMS = new Set(['item_helm_of_the_dominator', 'item_helm_of_the_overlord']);

function enemyCouldDominate(trace, ownerIdx) {
  const ownerTeam = trace.heroes[ownerIdx]?.team;
  if (!Array.isArray(trace.items)) return true;
  const enemyNpcs = new Set();
  for (let j = 0; j < trace.heroes.length; j += 1) {
    if (j === ownerIdx || trace.heroes[j].team === ownerTeam) continue;
    if (DOMINATION_HEROES.has(trace.heroes[j].key)) return true;
    const inv = trace.items[j];
    if (inv == null || typeof inv !== 'object' || Array.isArray(inv)) return true;
    for (const itemKey of DOMINATION_ITEMS) {
      if (inv[itemKey]?.held?.length) return true;
    }
    const npcIdx = trace.names.indexOf(trace.heroes[j].npc);
    if (npcIdx >= 0) enemyNpcs.add(npcIdx);
  }
  if (Array.isArray(trace.item_uses)) {
    for (const u of trace.item_uses) {
      if (enemyNpcs.has(u[1]) && DOMINATION_ITEMS.has(trace.names[u[2]])) return true;
    }
  }
  return false;
}

/**
 * Deterministic hero owner of a combat-log unit name index:
 * - direct hero -> `{ hero, kind: 'hero' }`
 * - non-dominatable creep-hero / ward summon -> `{ hero, kind: 'summon' }` (when no Rubick/Morphling)
 * - dominatable summon -> `{ hero, kind: 'summon' }` (only when no Rubick/Morphling and trace proves
 *   no enemy could dominate it via Chen/Enchantress/Helm of the Dominator/Overlord)
 * Returns `null` for illusions (`illusion:npc_dota_hero_<x>`), stealable/dominatable summons when
 * control transfer cannot be ruled out, and neutral/lane/dominated creeps.
 */
export function ownerHeroOfName(trace, i) {
  if (i == null || i < 0 || !Array.isArray(trace?.names) || !Array.isArray(trace?.heroes)) return null;
  const s = trace.names[i];
  if (typeof s !== 'string' || !s) return null;
  const direct = trace.heroes.findIndex((h) => h.npc === s);
  if (direct >= 0) return { hero: direct, kind: 'hero' };
  if (trace.heroes.some((h) => SPELL_COPIER_HEROES.has(h.key))) return null;
  for (const [prefix, slug] of NON_DOMINATABLE_SUMMON_PREFIXES) {
    if (s.startsWith(prefix)) {
      const npc = `npc_dota_hero_${slug}`;
      const sh = trace.heroes.findIndex((h) => h.npc === npc || h.key === slug);
      return sh >= 0 ? { hero: sh, kind: 'summon' } : null;
    }
  }
  for (const [prefix, slug] of DOMINATABLE_SUMMON_PREFIXES) {
    if (s.startsWith(prefix)) {
      const npc = `npc_dota_hero_${slug}`;
      const sh = trace.heroes.findIndex((h) => h.npc === npc || h.key === slug);
      if (sh < 0 || enemyCouldDominate(trace, sh)) return null;
      return { hero: sh, kind: 'summon' };
    }
  }
  return null;
}
/** Index of `name` in the string table, or -1. */
export const nameId = (trace, name) => trace.names.indexOf(name);

/** A hero's state at the nearest whole second with a sample (within 2 s), or null. */
export function stateAt(trace, h, t) {
  const s = trace.states?.[h];
  if (!s?.x || !s.y || !s.alive) return null;
  const i0 = Math.round(t) - trace.t0;
  for (const d of [0, -1, 1, -2, 2]) {
    const i = i0 + d;
    if (i >= 0 && i < trace.n && Number.isFinite(s.x[i]) && Number.isFinite(s.y[i]) && (s.alive[i] === 0 || s.alive[i] === 1)) {
      return {
        t: i + trace.t0, x: s.x[i], y: s.y[i],
        hp: s.hp?.[i] ?? null, max_hp: s.max_hp?.[i] ?? null,
        mana: s.mana?.[i] ?? null, level: s.level?.[i] ?? null, alive: s.alive[i] === 1,
      };
    }
  }
  return null;
}

export const dist = (a, b) => Math.round(Math.hypot(a.x - b.x, a.y - b.y));
export const hasHealthSample = s => Number.isFinite(s?.hp) && Number.isFinite(s.max_hp) && s.max_hp > 0;
const within = (intervals, t) => (intervals ?? []).find(([a, b]) => a <= t && t < b) ?? null;

/** Level of an ability at t (0 when not learned or unknown to the trace). */
export function abilityLevel(entry, t) {
  let lv = 0;
  for (const [at, level] of entry?.levels ?? []) { if (at <= t) lv = level; else break; }
  return lv;
}

/**
 * Seconds until an entry is off cooldown at t. Zero means off cooldown.
 * A missing series is unknown, even when the item was held or the ability learned.
 * From the cooldown sampled when the interval began, counted down — not from
 * the interval's end, which can come early (the item left the inventory, the
 * trace ended, the cooldown was reset). Inside an interval it is never 0.
 */
export function cooldownLeft(entry, t) {
  if (!Array.isArray(entry?.cd)) return null;
  const iv = within(entry.cd, t);
  if (!iv) return 0;
  const left = typeof iv[2] === 'number' ? iv[2] - (t - iv[0]) : iv[1] - t;
  return Math.max(0.1, Math.round(left * 10) / 10);
}

/**
 * The least mana an ability cost at any moment from `from` to `to`, or null
 * when the trace cannot say: 0 for one never seen with a cost; otherwise
 * from the sampled cost and when it changed (`costs`). The least, because
 * the question it answers is "could it have been cast at some point here".
 * A trace without `costs` knows only the highest cost of the game, which
 * is not the cost at this moment: null.
 */
export function manaCost(entry, from, to = from) {
  if (!entry?.mana) return 0;
  if (!Array.isArray(entry.costs)) return null;
  let least = null;
  entry.costs.forEach(([at, cost], i) => {
    const until = entry.costs[i + 1]?.[0] ?? Infinity;
    if (at <= to && until > from && (least == null || cost < least)) least = cost;
  });
  return least;
}

/**
 * The most mana hero h had in any second from `from` to `to`, over every
 * sample of each second (`mana_peak`). Null with no sample — and in a trace
 * that kept one sample a second only: a peak between those is not seen, so
 * such a trace cannot say the hero never had the mana.
 */
export function mostMana(trace, h, from, to) {
  const peak = trace.states[h].mana_peak;
  if (!peak) return null;
  let best = null;
  for (let sec = Math.floor(from); sec <= Math.ceil(to); sec += 1) {
    const i = sec - trace.t0;
    const m = i >= 0 && i < trace.n ? peak[i] : null;
    if (m != null && (best == null || m > best)) best = m;
  }
  return best;
}

export const heldAt = (entry, t) => within(entry?.held, t) != null;

/**
 * Where a point is, in words. World units; Radiant's base is bottom-left,
 * Dire's top-right, the river runs along x + y ≈ 0. A coarse label for
 * reading, not a measurement: the coordinates travel with it.
 */
export function region(x, y) {
  if (x > 4200 && y > 3800) return 'dire_base';
  if (x < -4600 && y < -4200) return 'radiant_base';
  const s = x + y; const d = y - x;
  const side = s > 1500 ? 'dire' : s < -1500 ? 'radiant' : 'river';
  let area;
  if (Math.abs(d) < 2200) area = 'mid';
  else if (d > 0) area = x < -4800 || y > 4800 ? 'top_lane' : 'top_jungle';
  else area = x > 4800 || y < -4800 ? 'bot_lane' : 'bot_jungle';
  return `${side}_${area}`;
}

/** Other living heroes within `radius` of hero h at t, split into allies and enemies, nearest first. */
export function nearby(trace, h, t, radius) {
  const me = stateAt(trace, h, t);
  const allies = []; const enemies = [];
  if (!me) return { me: null, allies, enemies };
  trace.heroes.forEach((o, i) => {
    if (i === h) return;
    const s = stateAt(trace, i, t);
    if (!s || !s.alive) return;
    const d = dist(me, s);
    if (d > radius) return;
    (o.team === trace.heroes[h].team ? allies : enemies).push({
      hero: o.key,
      dist: d,
      hp: s.hp,
      max_hp: s.max_hp,
      hp_pct: hasHealthSample(s) ? Math.round((s.hp / s.max_hp) * 100) : null,
      mana: s.mana != null ? Math.round(s.mana) : null,
      level: s.level ?? null,
    });
  });
  allies.sort((a, b) => a.dist - b.dist); enemies.sort((a, b) => a.dist - b.dist);
  return { me, allies, enemies };
}

/** Items and hero abilities known to grant 7.33+ Debuff Immunity (`trace.controls[h].debuff_immune`). */
const KNOWN_IMMUNITY_ITEMS = new Set(['item_black_king_bar', 'item_minotaur_horn']);
const ITEM_SAMPLE_TOLERANCE = 0.5;
const isImmunityUse = (u, npc, names) => (u[1] === npc || u[4] === npc) && KNOWN_IMMUNITY_ITEMS.has(names[u[2]]);

/** The fallback below can move an interval's beginning back to item use.
 * Discarding the interval must discard certainty over that same prefix too. */
export function mayCoverImmunity(trace, h, a, b, t) {
  if (!Number.isFinite(a) || (Number.isFinite(b) && t >= b)) return false;
  if (a <= t) return true;
  if (a - ITEM_SAMPLE_TOLERANCE > t) return false;
  const npc = nameId(trace, trace.heroes[h].npc);
  return npc >= 0 && (trace.item_uses ?? []).some(u =>
    Number.isFinite(u[0]) && u[0] >= a - ITEM_SAMPLE_TOLERANCE && u[0] <= t && isImmunityUse(u, npc, trace.names));
}
const KNOWN_IMMUNITY_ABILITIES = new Set([
  'life_stealer_rage',
  'juggernaut_blade_fury',
  'omniknight_martyr',
  'omniknight_repel',
  'pangolier_gyroshell',
  'huskar_life_break',
  'legion_commander_press_the_attack',
  'lion_mana_drain',
  'dawnbreaker_fire_wreath',
]);

/**
 * Spell/debuff-immunity windows per hero: `[{ hero, modifier, from, to }]`.
 * Reads logged `modifiers` (`kind === 'i'`, e.g. BKB) first, then merges non-overlapping 4 Hz
 * `trace.controls[h].debuff_immune` intervals (covering hero abilities like Rage, Blade Fury, Repel,
 * Rolling Thunder and neutral items like Minotaur Horn). When `trace.controls` is absent (legacy
 * traces), behaves identically to the modifier-log scan alone. `to` is null when no removal was logged.
 */
export function immunityIntervals(trace) {
  const open = new Map(); const out = [];
  for (const [t, target, mod, , add, , kind] of trace.modifiers ?? []) {
    if (kind !== 'i') continue;
    const h = heroOfName(trace, target);
    if (h < 0) continue;
    const key = `${h}|${mod}`;
    if (add) { if (!open.has(key)) { const w = { hero: h, modifier: trace.names[mod], from: t, to: null }; open.set(key, w); out.push(w); } }
    else { const w = open.get(key); if (w) { w.to = t; open.delete(key); } }
  }
  // Recover standalone unlogged 4 Hz `trace.controls[h].debuff_immune` intervals (hero abilities like Rage,
  // Blade Fury, Repel, Rolling Thunder, plus legacy Minotaur Horn traces built before `minotaur_horn_immune`
  // was tracked in `IMMUNITY`). Only admit intervals with an observed immunity end: reject spans marked
  // `unobserved_end` (auto-closed at trace end or after missing control samples), legacy 2-tuple spans reaching
  // the end of sampled states (which `finish()` may have closed without observing `debuff_immune: false`), spans
  // with missing state samples across `[a, b]`, and spans overlapping any logged `kind === 'i'` window.
  const logged = out.slice();
  const usedSpans = new Set();
  const traceEnd = Number.isFinite(trace.t0) && Number.isFinite(trace.n) && trace.n > 0 ? trace.t0 + trace.n - 1 : null;
  const lastHeroSampleSec = (h) => {
    const alive = trace.states?.[h]?.alive;
    if (!Array.isArray(alive) || traceEnd == null) return null;
    for (let k = Math.min(trace.n, alive.length) - 1; k >= 0; k -= 1) {
      if (alive[k] != null) return trace.t0 + k;
    }
    return null;
  };
  const continuouslySampled = (h, a, b) => {
    const alive = trace.states?.[h]?.alive;
    if (!Array.isArray(alive) || traceEnd == null) return false;
    const fromSec = Math.ceil(a);
    const toSec = Math.ceil(b);
    for (let sec = fromSec; sec <= toSec; sec += 1) {
      const k = sec - trace.t0;
      if (k < 0 || k >= trace.n || alive[k] == null) return false;
    }
    return true;
  };
  // Subtract already-logged `kind === 'i'` windows from a sampled interval so overlaps (e.g. Blade Fury
  // cast near the end of BKB) retain their uncovered tail while pure duplicates (<= 0.5 s jitter) are dropped.
  const subtractLogged = (h, a, b) => {
    const overlaps = logged
      .filter((w) => w.hero === h && w.from <= b + 0.5 && (w.to == null || w.to >= a - 0.5))
      .sort((x, y) => x.from - y.from);
    if (!overlaps.length) return [[a, b]];
    let segs = [[a, b]];
    for (const w of overlaps) {
      const next = [];
      const wEnd = w.to == null ? Infinity : w.to;
      for (const [s0, s1] of segs) {
        if (wEnd <= s0 || w.from >= s1) { next.push([s0, s1]); continue; }
        if (s0 < w.from) next.push([s0, w.from]);
        if (wEnd < s1) next.push([wEnd, s1]);
      }
      segs = next;
    }
    return segs.filter(([s0, s1]) => s1 - s0 > 0.5);
  };
  if (Array.isArray(trace.controls) && Array.isArray(trace.heroes) && traceEnd != null) {
    const names = trace.names ?? [];
    const itemUses = Array.isArray(trace.item_uses) ? trace.item_uses : [];
    const casts = Array.isArray(trace.casts) ? trace.casts : [];
    for (let h = 0; h < trace.heroes.length; h += 1) {
      const spans = trace.controls[h]?.debuff_immune;
      if (!Array.isArray(spans) || !spans.length) continue;
      const heroEnd = lastHeroSampleSec(h);
      if (heroEnd == null) continue;
      const npc = nameId(trace, trace.heroes[h].npc);
      const myTeam = trace.heroes[h].team;
      for (const row of spans) {
        if (!Array.isArray(row) || row.length < 2) continue;
        const [a, b, tag] = row;
        if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) continue;
        if (tag === 'unobserved_end') continue;
        if (b >= traceEnd - 0.6 || b >= heroEnd - 0.6) continue;
        if (!continuouslySampled(h, a, b)) continue;
        const spanKey = `${h}|${a}|${b}`;
        if (usedSpans.has(spanKey)) continue;
        usedSpans.add(spanKey);

        const uncovered = subtractLogged(h, a, b);
        for (const [segFrom, segTo] of uncovered) {
          const clippedStart = segFrom > a;
          const matchLo = (clippedStart ? a : segFrom) - ITEM_SAMPLE_TOLERANCE;
          const matchHi = segFrom + ITEM_SAMPLE_TOLERANCE;
          const endingMods = clippedStart
            ? new Set(logged.filter((w) => w.hero === h && w.to != null && Math.abs(w.to - segFrom) <= 0.5).map((w) => w.modifier))
            : null;
          let bestT = -Infinity;
          let sourceMod = null;
          let from = segFrom;
          if (npc >= 0) {
            for (const u of itemUses) {
              if (!Number.isFinite(u[0]) || u[0] < matchLo || u[0] > matchHi || segTo <= u[0]) continue;
              if (!isImmunityUse(u, npc, names)) continue;
              const itemName = names[u[2]];
              const mapped = itemName === 'item_minotaur_horn' ? 'modifier_minotaur_horn_immune' : itemName;
              if (endingMods && (endingMods.has(mapped) || (itemName === 'item_black_king_bar' && endingMods.has('modifier_black_king_bar_immune')))) continue;
              if (u[0] >= bestT) {
                bestT = u[0];
                sourceMod = mapped;
                from = clippedStart ? segFrom : u[0];
              }
            }
            for (const c of casts) {
              if (!Number.isFinite(c[0]) || c[0] < matchLo || c[0] > matchHi || segTo <= c[0]) continue;
              const abName = names[c[2]];
              if (!KNOWN_IMMUNITY_ABILITIES.has(abName)) continue;
              const sameCaster = c[1] === npc;
              const allyCast = !sameCaster && c[3] === npc && (() => {
                const ch = heroOfName(trace, c[1]);
                return ch >= 0 && trace.heroes[ch].team === myTeam;
              })();
              if (!sameCaster && !allyCast) continue;
              if (c[0] >= bestT) {
                bestT = c[0];
                sourceMod = abName;
                from = segFrom;
              }
            }
          }
          out.push({
            hero: h,
            modifier: sourceMod ?? 'debuff_immune_sampled',
            from,
            to: segTo,
            ...(clippedStart ? { clipped_start: true, ...(Number.isFinite(bestT) ? { activated_at: bestT } : {}) } : {}),
          });
        }
      }
    }
  }
  return out.sort((a, b) => a.from - b.from);
}
