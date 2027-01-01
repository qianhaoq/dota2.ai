/**
 * Fight timelines (`fight_timeline`), item purchase/delivery timelines (`item_timeline`),
 * and 10-minute tempo stretches (`tempo_report`).
 */
import { ENGAGE_LEAD, ENGAGE_RADIUS, classifyDeath, fightParticipation, realDeaths } from '../state.js';
import { positionsAt, uniqueUnit } from './decisionSample.js';
import {
  abilityLevel, clock, cooldownLeft, dist, heroOfName, immunityIntervals, nameId, ownerHeroOfName, region, seconds, stateAt, unit,
} from '../query.js';
import {
  TEAM, OBJECTIVE, NOISE_ITEMS, MAX_TIMELINE_ROWS, MAX_FIGHT_WINDOW, AUTO_TRIGGERED_ACTIVE_ABILITIES,
  fail, gapsFor, where, viewer, sideOf, buildingTeam, gameEnd, needHero, recentHeroHits, combatantName,
  refresherTimes, cooldownActivations, fights, goldAdvantage,
} from './shared.js';

// A TP click isn't an arrival. Only join the channel from that exact command,
// and never expose a conclusion beyond this timeline's right edge.
function tpResult(trace, view, hero, item, start, end) {
  if (!Array.isArray(trace.tp_events) || !uniqueUnit(trace, hero)) return null;
  const key = trace.heroes[hero].key;
  const hits = trace.tp_events.filter(e => e?.t === start && e.hero === key && e.item === item);
  if (hits.length !== 1) return null;
  const [e] = hits;
  const landed = e.outcome === 'completed';
  const t = landed ? e.completed_at : e.outcome === 'interrupted' ? e.interrupted_at : null;
  if (!Number.isFinite(t) || t < start || t > end) return null;
  const result = { outcome:e.outcome, t, clock:clock(t) };
  if (landed && view && view.h !== hero) {
    const sample = positionsAt(trace, view.h, t);
    result.distance_from_me = sample ? { clock: sample.clock, distance: sample.distance[key] } : null;
  }
  return result;
}

export function fightTimeline(trace, args = {}, ctx = {}) {
  const view = viewer(trace, ctx);
  // Whole seconds, widened outward: the window the answer covers is exactly the one its ref names, so the
  // same answer can be made again from the ref.
  const f0 = seconds(args.from); const t0 = seconds(args.to);
  if (f0 == null || t0 == null || t0 <= f0) return fail('invalid_window');
  const from = Math.floor(f0); const to = Math.ceil(t0);
  if (to - from > MAX_FIGHT_WINDOW) return fail('window_too_long', { max_seconds: MAX_FIGHT_WINDOW });
  const inWindow = (t) => t >= from && t <= to;
  const positions = (t) => trace.heroes.map((h, i) => { const s = stateAt(trace, i, t); return { hero: h.key, ...(view ? sideOf(view, trace, i) : { team: TEAM[h.team] }), ...(s ? { alive: s.alive, hp: s.hp, max_hp: s.max_hp, ...where(s) } : { alive: null }) }; });
  const rows = [];
  // Keep the available event streams usable on old and partial traces.
  // An absent stream must not turn into a negative claim about this fight.
  const missing = ['deaths', 'buildings', 'item_uses', 'casts'].filter(key => !Array.isArray(trace[key]));
  for (const d of trace.deaths ?? []) {
    if (!inWindow(d[0])) continue;
    const c = classifyDeath(trace, d);
    if (c.by === 'clone') continue;
    rows.push({
      p: 0, t: d[0], kind: c.real ? 'death' : c.by, hero: combatantName(trace, d[1]),
      ...sideOf(view, trace, heroOfName(trace, d[1])), killer: combatantName(trace, d[2]), row: d[3],
      ...(c.real ? { recent_damage_buckets: recentHeroHits(trace, d) } : {}),
    });
  }
  for (const b of trace.buildings ?? []) if (inWindow(b[0])) {
    const owner = buildingTeam(trace.names[b[1]]);
    rows.push({ p: 0, t: b[0], kind: 'building', building: unit(trace.names[b[1]]), ...(view ? { lost_by: owner ? (owner === view.team ? 'my_team' : 'enemy') : null } : { taken_by: TEAM[b[2]] ?? null }), row: b[3] });
  }
  const loggedImm = [];
  for (const m of trace.modifiers ?? []) if (m[6] === 'i' && m[4] === 1 && inWindow(m[0])) {
    const h = heroOfName(trace, m[1]);
    const modifier = trace.names[m[2]].replace(/^modifier_/, '');
    loggedImm.push([h, m[0], modifier]);
    rows.push({ p: 0, t: m[0], kind: 'spell_immune', hero: combatantName(trace, m[1]), ...sideOf(view, trace, h), modifier, ...(m[7] == null ? {} : { row: m[7] }) });
  }
  for (const w of immunityIntervals(trace)) {
    if (!inWindow(w.from)) continue;
    const modifier = w.modifier.replace(/^modifier_/, '');
    if (loggedImm.some(([h, t, mod]) => h === w.hero && mod === modifier && Math.abs(t - w.from) <= 0.05)) continue;
    rows.push({ p: 0, t: w.from, kind: 'spell_immune', hero: trace.heroes[w.hero].key, ...sideOf(view, trace, w.hero), modifier });
  }
  for (const [t, actor, id, row, target] of trace.item_uses ?? []) {
    if (!Number.isFinite(t) || !inWindow(t)) continue;
    const item = trace.names[id];
    const tp = /^item_(tpscroll|travel_boots(?:_2)?)$/.test(item);
    if (!item || (!tp && NOISE_ITEMS.test(item))) continue;
    rows.push({
      p: 1, t, kind: 'item', hero: combatantName(trace, actor), item: item.replace(/^item_/, ''), row,
      // Newer extractors record a hero target. A blank target is unknown.
      ...(target != null && target >= 0 ? { target: combatantName(trace, target) } : {}),
      ...(tp ? { tp_result_in_window: tpResult(trace, view, heroOfName(trace,actor), item, t, to) } : {}),
    });
  }
  for (const c of trace.casts ?? []) if (inWindow(c[0])) {
    const ability = trace.names[c[2]];
    const entry = trace.abilities?.[heroOfName(trace, c[1])]?.[ability];
    const before = c[0] - 1;
    rows.push({
      p: heroOfName(trace, c[3]) >= 0 ? 1 : 2, t: c[0], kind: 'cast', hero: combatantName(trace, c[1]), ability,
      ...(c[3] >= 0 ? { target: combatantName(trace, c[3]) } : {}), row: c[4],
      // Cast time doesn't say when the cooldown ended or when control lifted.
      // This is only the cooldown, not mana, range, charges or castability.
      cooldown_left_one_second_before: abilityLevel(entry, before) > 0 ? cooldownLeft(entry, before) : null,
    });
  }
  let timelineAutoCooldownMissing = false;
  for (let i = 0; i < trace.heroes.length; i += 1) {
    const heroAbs = trace.abilities?.[i] ?? {};
    const hNpc = nameId(trace, trace.heroes[i].npc);
    const hRefreshers = refresherTimes(trace, hNpc);
    for (const [k, e] of Object.entries(heroAbs)) {
      if (!AUTO_TRIGGERED_ACTIVE_ABILITIES.has(k)) continue;
      const aid = nameId(trace, k);
      const manual = aid >= 0 ? trace.casts.filter((c) => c[1] === hNpc && c[2] === aid).sort((a, b) => a[0] - b[0]) : [];
      const info = cooldownActivations(e, manual, hRefreshers);
      if (!info) {
        if (abilityLevel(e, to) > 0) timelineAutoCooldownMissing = true;
        continue;
      }
      for (const tr of info.auto) {
        if (inWindow(tr.t)) rows.push({ p: 0, t: tr.t, kind: 'auto_trigger', hero: trace.heroes[i].key, ...sideOf(view, trace, i), ability: k });
      }
    }
  }
  let kept = rows; let truncated = false;
  for (const drop of [2, 1]) {
    if (kept.length <= MAX_TIMELINE_ROWS) break;
    truncated = true;
    kept = kept.filter((r) => r.p < drop);
  }
  if (kept.length > MAX_TIMELINE_ROWS) kept = kept.slice(0, MAX_TIMELINE_ROWS);
  const dealt = new Map(); const taken = new Map();
  const damage = Array.isArray(trace.damage) ? trace.damage : null;
  for (const [sec, a, target, , value] of damage ?? []) {
    if (sec < Math.floor(from) || sec > to) continue;
    const v = heroOfName(trace, target);
    if (v < 0) continue;
    const att = combatantName(trace, a);
    dealt.set(att, (dealt.get(att) ?? 0) + value);
    taken.set(trace.heroes[v].key, (taken.get(trace.heroes[v].key) ?? 0) + value);
  }
  const top = (m) => [...m].sort((x, y) => y[1] - x[1]).slice(0, 10).map(([k, v]) => ({ unit: k, value: v }));
  const real = realDeaths(trace);
  // Synthesized cooldown transitions do not have a combat-log row.
  const order = e => Number.isSafeInteger(e.row) ? e.row : 0;
  const firstDeath = real.filter((d) => inWindow(d[0])).sort((a, b) => a[0] - b[0])[0];
  // How many heroes each side lost in the window (real deaths, not Reincarnation or Aegis revivals).
  const lost = { 2: 0, 3: 0 };
  for (const d of real) { const v = heroOfName(trace, d[1]); if (inWindow(d[0]) && v >= 0 && d[1] === nameId(trace, trace.heroes[v].npc)) lost[trace.heroes[v].team] += 1; }
  return {
    ref: `timeline:${Math.round(from)}-${Math.round(to)}`, from, to, clock: `${clock(from)}–${clock(to)}`,
    hero_deaths_in_window: missing.includes('deaths') ? null : view ? { my_team: lost[view.team], enemy: lost[view.team === 2 ? 3 : 2] } : { radiant: lost[2], dire: lost[3] },
    positions_at_start: positions(from),
    ...(firstDeath ? { positions_at_first_death: { t: firstDeath[0], clock: clock(firstDeath[0]), heroes: positions(firstDeath[0]) } } : {}),
    // Times are rounded to 0.1 s: within one, the combat log's own order decides.
    events: kept.sort((a, b) => a.t - b.t || order(a) - order(b)).map(({ p, ...r }) => ({ clock: clock(r.t), ...r })),
    ...(truncated ? { truncated: 'casts_without_a_hero_target_dropped_first' } : {}),
    damage_to_heroes_by_unit: damage ? top(dealt) : null,
    damage_taken_by_hero: damage ? top(taken) : null,
    gaps: [
      ...missing.map(topic => ({ topic, reason: 'event_stream_missing' })),
      ...(!damage ? [{ topic: 'damage', reason: 'no_damage_log' }] : []),
      ...gapsFor(trace, ['vision', 'ability_immunity']),
      ...(timelineAutoCooldownMissing ? [{ topic: 'ability_casts', reason: 'auto_triggered_cooldowns_missing_in_trace' }] : []),
    ],
  };
}

/** Items that are bought to be used up, or are parts of nothing worth a line. */
const CONSUMABLE = /^item_(tango|clarity|flask|faerie_fire|branches|ward_|enchanted_mango|famango|great_famango|tpscroll|smoke_of_deceit|dust|blood_grenade|tome_of_knowledge|infused_raindrop|bottle|madstone|recipe_)/;
/**
 * Upgrades that are used up when they reach the hero (Aghanim's Shard, Aghanim's Blessing / `ultimate_scepter_2`).
 * They never sit in a slot — at most one 4 Hz sample catches one on its way in — so `trace.items` cannot say whether
 * a hero has one: only the purchase log (or Tormentor grant / scoreboard end flag) can. Read as "held" they are always
 * "never held", and a review tells the player to buy what they already own (#707, #713).
 */
export const CONSUMED_ON_PICKUP = new Set(['aghanims_shard', 'ultimate_scepter_2']);

/** Chronological display/spending timestamp `{ t, clock }` of a `consumed_upgrades` row (purchase, Tormentor grant, or brief slot catch). */
export function consumedUpgradeTime(row) {
  if (!row || typeof row !== 'object') return null;
  return row.first_purchased ?? row.granted_by_tormentor ?? row.first_held ?? null;
}

/**
 * Proven possession/acquisition timestamp `{ t, clock }` of a `consumed_upgrades` row.
 * Requires either a slot sample (`first_held`) or an instant Tormentor grant (`granted_by_tormentor`).
 * Returns `null` when only `first_purchased` is known, because a purchase timestamp does not establish
 * when the item left stash/courier and reached the hero.
 */
export function consumedUpgradeAcquiredTime(row) {
  if (!row || typeof row !== 'object') return null;
  return row.first_held ?? row.granted_by_tormentor ?? null;
}

/**
 * The consumed-on-pickup upgrades a hero got, from the purchase log: `null` when the trace has no purchase log
 * (not known), `[]` when it has one and none was bought. A purchase is not the pickup: one still in the stash at the
 * end never reached the hero (`in_stash_at_end`). A Shard a Tormentor granted is no purchase; it is listed when the
 * trace names this hero as its recipient (`tormentor_shards`, Trace v6), and not otherwise.
 */
function consumedUpgrades(trace, h, heroKey, end) {
  if (!Array.isArray(trace.purchases)) return null;
  const npc = nameId(trace, trace.heroes[h].npc);
  const out = [];
  for (const itemKey of CONSUMED_ON_PICKUP) {
    const raw = `item_${itemKey}`;
    let first = null;
    for (const p of trace.purchases) {
      if (npc < 0 || !Array.isArray(p) || p[1] !== npc || !Number.isFinite(p[0]) || trace.names[p[2]] !== raw) continue;
      if (first == null || p[0] < first) first = p[0];
    }
    const grant = itemKey === 'aghanims_shard' && Array.isArray(trace.tormentor_shards)
      ? trace.tormentor_shards.find((r) => r && r.shard_recipient === heroKey && Number.isFinite(r.t)) ?? null
      : null;
    if (first == null && grant == null) continue;
    const seen = trace.items?.[h]?.[raw]?.held;
    const stash = Array.isArray(trace.stash_items) ? trace.stash_items[h]?.[raw] : null;
    const inStashAtEnd = first != null && Array.isArray(stash) && stash.length > 0 && stash.at(-1)[1] >= end - 2;
    out.push({
      ref: `item:${heroKey}:${itemKey}`,
      item: itemKey,
      ...(first != null ? { first_purchased: { t: first, clock: clock(first) } } : {}),
      ...(grant ? { granted_by_tormentor: { t: grant.t, clock: clock(grant.t) } } : {}),
      ...(Array.isArray(seen) && seen.length ? { first_held: { t: seen[0][0], clock: clock(seen[0][0]) } } : {}),
      ...(inStashAtEnd ? { in_stash_at_end: true } : {}),
    });
  }
  const at = (row) => (row.first_purchased ?? row.granted_by_tormentor).t;
  return out.sort((x, y) => at(x) - at(y));
}

/** Power Treads accepts any of the three +6 attribute items in place of Belt of Strength. */
const POWER_TREADS_STAT_ALTS = ['belt_of_strength', 'boots_of_elves', 'robe'];

/**
 * Factual hero-killed courier deaths for `heroTeam` from `trace.creep_kills`.
 * Row format: `[t, attackerNpcIdx, killKind, lastHits, networth]`, where `'c'` is an enemy-courier kill by a hero
 * (or hero illusion). When the attacker is on the opposing team, a courier belonging to `heroTeam` died at `t`.
 * Returns `null` when `trace.creep_kills` is absent (legacy trace: unknown, never 0 or empty).
 */
function teamCourierDeaths(trace, heroTeam) {
  if (!Array.isArray(trace.creep_kills)) return null;
  const out = [];
  for (const row of trace.creep_kills) {
    if (!Array.isArray(row) || row[2] !== 'c' || !Number.isFinite(row[0])) continue;
    const ah = heroOfName(trace, row[1]);
    if (ah < 0 || trace.heroes[ah].team === heroTeam) continue;
    out.push({ t: row[0], clock: clock(row[0]), killed_by: trace.heroes[ah].key });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/** Component & recipe specification of `key` in a patch item table (`patchItems`). */
function itemRecipeSpec(key, patchItems) {
  const def = patchItems?.[key];
  if (!def || typeof def !== 'object') return null;
  const comps = Array.isArray(def.components)
    ? def.components.filter((c) => typeof c === 'string' && c.length > 0)
    : [];
  const recipeKey = `recipe_${key}`;
  const hasRecipe = Number(patchItems?.[recipeKey]?.cost) > 0;
  if (!comps.length && !hasRecipe) {
    // Created/upgraded item without a component list (e.g. dagon_2..5): do not guess purchase time from combine rows.
    return def.created === true ? { composite: true, parts: null } : { composite: false, parts: [] };
  }
  return { composite: true, parts: [...comps, ...(hasRecipe ? [recipeKey] : [])] };
}

function recipeDepth(key, patchItems, seen = new Set()) {
  if (seen.has(key)) return 0;
  const spec = itemRecipeSpec(key, patchItems);
  if (!spec?.composite || !spec.parts?.length) return 0;
  seen.add(key);
  let d = 1;
  for (const p of spec.parts) d = Math.max(d, 1 + recipeDepth(p, patchItems, seen));
  seen.delete(key);
  return d;
}

/**
 * Resolve each held item's `first_purchased` moment (`{ t, clock, source: 'direct' | 'components' }` or `null`)
 * for hero `h` from `trace.purchases` and optional patch item recipes (`patchItems`).
 *
 * In Dota 2 combat logs, `DOTA_COMBATLOG_PURCHASE` for a composite item fires when its parts *combine* (often on
 * courier delivery), while each component and recipe logs when the gold was actually spent. Tracking leaf purchases
 * and composite builds chronologically through a single inventory pool recovers the true completion purchase time
 * for both direct items (`blink`) and composite items with or without recipes (`black_king_bar`, `ultimate_scepter`),
 * while returning `null` whenever a component is missing or multiplicity is ambiguous.
 */
function buildPurchaseMatcher(trace, h, patchItems) {
  // Without patch item recipes, direct shop purchases cannot be told apart from composite combine-log rows,
  // so purchase timing stays unknown (`null`) rather than mislabeling combine timestamps as payment times.
  if (!Array.isArray(trace.purchases) || !patchItems) return () => null;
  const npc = nameId(trace, trace.heroes[h].npc);
  const rawPurchases = [];
  if (npc >= 0) {
    for (let i = 0; i < trace.purchases.length; i += 1) {
      const p = trace.purchases[i];
      if (!Array.isArray(p) || p[1] !== npc || !Number.isFinite(p[0])) continue;
      const raw = trace.names[p[2]];
      if (typeof raw !== 'string' || !raw.startsWith('item_')) continue;
      rawPurchases.push({ t: p[0], item: raw.slice(5), row: p[3] ?? i, ord: i });
    }
  }
  rawPurchases.sort((a, b) => a.t - b.t || (a.row ?? 0) - (b.row ?? 0) || a.ord - b.ord);

  /** @type {{ item: string, createdT: number, minT: number | null, maxT: number | null, unknown: boolean, source: 'direct' | 'components', syntheticT0: boolean, consumedAt: number | null }[]} */
  const pool = [];
  for (const p of rawPurchases) {
    const spec = itemRecipeSpec(p.item, patchItems);
    if (!spec?.composite) {
      pool.push({ item: p.item, createdT: p.t, minT: p.t, maxT: p.t, unknown: false, source: 'direct', syntheticT0: false, consumedAt: null });
    }
  }
  const heldEntries = Object.entries(trace.items?.[h] ?? {})
    .filter(([, e]) => e?.held?.length)
    .map(([rawK, e]) => ({ item: rawK.replace(/^item_/, ''), firstHeld: e.held[0][0] }));
  // Starting non-composite items already held at `trace.t0` whose strategy-time buy was before the combat log began:
  // allow them to satisfy a component slot of a later composite (e.g. starting Quelling Blade -> Battle Fury),
  // without inventing a standalone purchase timestamp for them.
  for (const he of heldEntries) {
    if (he.firstHeld > trace.t0 + 0.5) continue;
    const spec = itemRecipeSpec(he.item, patchItems);
    if (spec?.composite) continue;
    if (!pool.some((x) => x.item === he.item && x.createdT <= trace.t0 + 1)) {
      pool.push({ item: he.item, createdT: trace.t0, minT: trace.t0, maxT: trace.t0, unknown: false, source: 'direct', syntheticT0: true, consumedAt: null });
    }
  }
  pool.sort((a, b) => a.createdT - b.createdT);

  const compositeEvents = [];
  const loggedCompositeAt = new Map();
  for (const p of rawPurchases) {
    const spec = itemRecipeSpec(p.item, patchItems);
    if (spec?.composite) {
      compositeEvents.push({ item: p.item, combineT: p.t, limitT: p.t + 2, ord: p.ord });
      if (!loggedCompositeAt.has(p.item)) loggedCompositeAt.set(p.item, p.t);
    }
  }
  for (const he of heldEntries) {
    const spec = itemRecipeSpec(he.item, patchItems);
    if (!spec?.composite) continue;
    const firstLog = loggedCompositeAt.get(he.item);
    if (firstLog == null || firstLog > he.firstHeld + 2) {
      compositeEvents.push({ item: he.item, combineT: null, limitT: he.firstHeld + 2, ord: Infinity });
    }
  }
  compositeEvents.sort((a, b) => (a.combineT ?? a.limitT - 2) - (b.combineT ?? b.limitT - 2)
    || recipeDepth(a.item, patchItems) - recipeDepth(b.item, patchItems)
    || a.ord - b.ord);

  const expandParts = (itemKey, parts, limitT, depth = 0) => {
    if (depth > 6) return null;
    const groups = new Map();
    const addReq = (alts) => {
      const gk = alts.join('|');
      const cur = groups.get(gk) ?? { alts, count: 0 };
      cur.count += 1;
      groups.set(gk, cur);
    };
    for (const part of parts) {
      if (itemKey === 'power_treads' && part === 'belt_of_strength') { addReq(POWER_TREADS_STAT_ALTS); continue; }
      const directAvail = pool.filter((x) => x.consumedAt == null && x.item === part && x.createdT <= limitT).length;
      const alreadyNeeded = groups.get(part)?.count ?? 0;
      if (directAvail > alreadyNeeded) { addReq([part]); continue; }
      const subSpec = itemRecipeSpec(part, patchItems);
      if (subSpec?.composite && subSpec.parts?.length) {
        const sub = expandParts(part, subSpec.parts, limitT, depth + 1);
        if (!sub) return null;
        for (const [gk, g] of sub) {
          const cur = groups.get(gk) ?? { alts: g.alts, count: 0 };
          cur.count += g.count;
          groups.set(gk, cur);
        }
      } else {
        addReq([part]);
      }
    }
    return groups;
  };

  const sortAvail = (a, b) => (a.unknown === b.unknown ? (a.unknown ? 0 : (a.minT ?? 0) - (b.minT ?? 0)) : a.unknown ? -1 : 1) || a.createdT - b.createdT;

  for (const ev of compositeEvents) {
    const consumedAt = ev.combineT ?? ev.limitT - 2;
    const spec = itemRecipeSpec(ev.item, patchItems);
    if (!spec?.parts?.length) {
      pool.push({ item: ev.item, createdT: consumedAt, minT: null, maxT: null, unknown: true, source: 'components', syntheticT0: false, consumedAt: null });
      pool.sort((a, b) => a.createdT - b.createdT);
      continue;
    }
    const groups = expandParts(ev.item, spec.parts, ev.limitT);
    if (!groups) {
      pool.push({ item: ev.item, createdT: consumedAt, minT: null, maxT: null, unknown: true, source: 'components', syntheticT0: false, consumedAt: null });
      pool.sort((a, b) => a.createdT - b.createdT);
      continue;
    }
    const matched = [];
    let ok = true;
    for (const g of groups.values()) {
      const avail = pool
        .filter((x) => x.consumedAt == null && g.alts.includes(x.item) && x.createdT <= ev.limitT)
        .sort(sortAvail);
      if (avail.length < g.count) ok = false;
      const groupUnknown = avail.some((x) => x.unknown);
      const groupMinT = !groupUnknown && avail.length ? avail[0].minT : null;
      const earliestMax = !groupUnknown && avail.length >= g.count ? avail[g.count - 1].minT : null;
      const latestMax = !groupUnknown && avail.length ? Math.max(...avail.map((x) => x.maxT ?? 0)) : null;
      matched.push({ g, avail, groupUnknown, groupMinT, earliestMax, latestMax });
    }
    const taken = [];
    // Even when a composite is missing one required purchase row (`!ok`), still reserve/consume the copies of its
    // other components present in the pool (and propagate uncertainty to leftover copies), and push an unknown-time
    // token for the composite so subsequent items cannot steal those components or invent a time for downstream upgrades.
    for (const m of matched) {
      const take = Math.min(m.g.count, m.avail.length);
      for (let i = 0; i < take; i += 1) { m.avail[i].consumedAt = consumedAt; taken.push(m.avail[i]); }
      // When multiple copies could satisfy this component, the unconsumed copies left in the pool inherit the full
      // uncertainty (unknown or [groupMinT, latestMax]) so subsequent items cannot pretend a single arbitrary copy remained.
      if (m.avail.length > take) {
        for (let i = take; i < m.avail.length; i += 1) {
          if (m.groupUnknown) {
            m.avail[i].unknown = true;
            m.avail[i].minT = null;
            m.avail[i].maxT = null;
          } else if (m.groupMinT != null && m.latestMax != null && !m.avail[i].unknown) {
            m.avail[i].minT = Math.min(m.avail[i].minT ?? m.groupMinT, m.groupMinT);
            m.avail[i].maxT = Math.max(m.avail[i].maxT ?? m.latestMax, m.latestMax);
          }
        }
      }
    }
    const evUnknown = !ok || matched.some((m) => m.groupUnknown);
    if (evUnknown) {
      pool.push({ item: ev.item, createdT: consumedAt, minT: null, maxT: null, unknown: true, source: 'components', syntheticT0: false, consumedAt: null });
    } else {
      const minT = Math.max(...matched.map((m) => m.earliestMax ?? -Infinity));
      const maxT = Math.max(...matched.map((m) => m.latestMax ?? -Infinity));
      const anyReal = taken.some((x) => !x.syntheticT0);
      pool.push({ item: ev.item, createdT: consumedAt, minT, maxT, unknown: false, source: 'components', syntheticT0: !anyReal, consumedAt: null });
    }
    pool.sort((a, b) => a.createdT - b.createdT);
  }

  return (itemKey, firstHeld) => {
    const cands = pool.filter((x) => !x.syntheticT0 && x.item === itemKey && x.createdT <= firstHeld + 2 && (x.consumedAt == null || x.consumedAt >= firstHeld - 2));
    if (!cands.length || cands.some((x) => x.unknown)) return null;
    const earliest = Math.min(...cands.map((x) => x.minT ?? 0));
    const latest = Math.max(...cands.map((x) => x.maxT ?? 0));
    if (latest - earliest > 2) return null;
    return { t: earliest, clock: clock(earliest), source: cands[0].source };
  };
}

/** When a hero purchased and first held each item (in a usable slot), in order. Works for any hero of the match. */
export function itemTimeline(trace, args = {}, ctx = {}) {
  const { h, err } = needHero(trace, args.hero);
  if (err) return err;
  const view = viewer(trace, ctx);
  const heroKey = trace.heroes[h].key;
  const heroTeam = trace.heroes[h].team;
  const isEnemyView = Boolean(view && heroTeam !== view.team);
  const courierListKey = isEnemyView ? 'enemy_team_courier_deaths' : 'my_team_courier_deaths';
  const courierDeliveryKey = isEnemyView ? 'enemy_team_courier_deaths_during_delivery' : 'my_team_courier_deaths_during_delivery';
  const end = trace.t0 + trace.n - 1;
  const hasPurchases = Array.isArray(trace.purchases);
  const patchItems = ctx?.patchItems && typeof ctx.patchItems === 'object' ? ctx.patchItems : null;
  const matchPurchase = buildPurchaseMatcher(trace, h, patchItems);
  const courierDeaths = teamCourierDeaths(trace, heroTeam);

  const hasBackpack = Array.isArray(trace.backpack_items);
  const hasStash = Array.isArray(trace.stash_items);
  const hasNeutralItems = Array.isArray(trace.neutral_items);
  const overlapIntervals = (ivs, a, b) => Array.isArray(ivs) && ivs.some(([s, e]) => e >= a - 0.5 && s <= b + 0.5);
  const formatNeutralSlot = (slotMap) => Object.entries(slotMap ?? {})
    .filter(([, held]) => Array.isArray(held) && held.length > 0)
    .map(([k, held]) => {
      const first = held[0][0];
      const last = held.at(-1)[1];
      return {
        item: k.replace(/^item_/, ''),
        first_held: { t: first, clock: clock(first) },
        held_at_end: last >= end - 2,
        ...(last >= end - 2 ? {} : { last_held: { t: last, clock: clock(last) } }),
      };
    })
    .sort((a, b) => a.first_held.t - b.first_held.t);
  const heroNeutral = hasNeutralItems
    ? (trace.neutral_items[h] && typeof trace.neutral_items[h] === 'object'
      ? {
        artifacts: formatNeutralSlot(trace.neutral_items[h].artifacts),
        enchantments: formatNeutralSlot(trace.neutral_items[h].enchantments),
      }
      : null)
    : undefined;

  const items = Object.entries(trace.items?.[h] ?? {}).filter(([k, e]) => !CONSUMABLE.test(k) && e.held.length).map(([k, e]) => {
    const itemKey = k.replace(/^item_/, '');
    const first = e.held[0][0]; const last = e.held.at(-1)[1];
    const purchased = matchPurchase(itemKey, first);
    // An item already held when state sampling started (`trace.t0`) and bought before `trace.t0` cannot have its
    // delivery delay measured because hero inventory was not sampled prior to `trace.t0`.
    const preHornStart = purchased != null && first <= trace.t0 + 0.5 && purchased.t < trace.t0;
    const delaySec = purchased == null || preHornStart ? null : Math.max(0, Math.round(first - purchased.t));
    const courierDuring = purchased != null && delaySec != null && delaySec > 0
      ? (courierDeaths == null ? null : courierDeaths.filter((d) => d.t >= purchased.t && d.t <= first))
      : undefined;
    const inBackpack = purchased != null && delaySec != null && delaySec > 0 && hasBackpack
      ? overlapIntervals(trace.backpack_items[h]?.[k], purchased.t, first)
      : false;
    const inStash = purchased != null && delaySec != null && delaySec > 0 && hasStash
      ? overlapIntervals(trace.stash_items[h]?.[k], purchased.t, first)
      : false;
    return {
      ref: `item:${heroKey}:${itemKey}`,
      item: itemKey,
      first_purchased: purchased,
      first_held: { t: first, clock: clock(first) },
      delivery_delay_seconds: delaySec,
      ...(delaySec != null && delaySec > 0 ? { [courierDeliveryKey]: courierDuring } : {}),
      ...(inBackpack ? { seen_in_backpack_before_held: true } : {}),
      ...(inStash ? { seen_in_stash_before_held: true } : {}),
      held_at_end: last >= end - 2,
      ...(last >= end - 2 ? {} : { last_held: { t: last, clock: clock(last) } }),
      // Leaving the slot is its use, not its loss.
      ...(CONSUMED_ON_PICKUP.has(itemKey) ? { consumed_on_pickup: true } : {}),
    };
  }).sort((a, b) => a.first_held.t - b.first_held.t);

  return {
    hero: heroKey,
    ...sideOf(view, trace, h),
    [courierListKey]: courierDeaths,
    items,
    consumed_upgrades: consumedUpgrades(trace, h, heroKey, end),
    ...(hasNeutralItems ? { neutral_items: heroNeutral } : {}),
    note: 'first_purchased is when the hero paid for the item (direct shop purchase, or the last required component/recipe purchase for a composite item; null when absent or ambiguous in the purchase log). first_held is when the item first sat in an inventory, TP or neutral slot (not stash, backpack, or on a courier); components appear until they are built into something else. consumed_upgrades are upgrades used up on pickup (Aghanim\'s Shard, Aghanim\'s Blessing / ultimate_scepter_2), which never sit in a slot: told by their purchase (null = no purchase log, [] = none bought), or granted_by_tormentor when the trace names this hero as the recipient of a Tormentor\'s Shard. delivery_delay_seconds is first_held minus first_purchased (0 when held immediately, null when purchase or pre-horn delivery time is unknown). Courier deaths are hero-killed couriers of this hero\'s team from the combat log; a death during [first_purchased, first_held] is a factual lead, not proof of which courier died or what it carried.',
    gaps: [
      ...(!hasPurchases ? [{ topic: 'item_purchases', reason: 'no_purchases_in_trace' }] : []),
      ...(hasPurchases && !patchItems ? [{ topic: 'item_purchases', reason: 'patch_item_recipes_not_provided: purchase_timing_requires_item_recipes' }] : []),
      ...(courierDeaths == null
        ? [{ topic: 'courier_deaths', reason: 'no_creep_kills_in_trace' }]
        : [{ topic: 'courier_ownership_and_cargo', reason: 'trace_does_not_record_courier_owner_carried_items_or_non_hero_courier_kills' }]),
      ...(!hasBackpack && !hasStash ? [{ topic: 'stash_and_backpack_state', reason: 'trace_does_not_separate_courier_transit_from_stash_backpack_or_lock_combining_time' }] : []),
    ],
  };
}

/** Buildings that share their name with another: each side's two towers beside its Ancient. */
const SHARED_NAME = /_tower4$/;
/** The game is read in stretches of this many seconds. */
const PHASE_SECONDS = 600;
/** A building taken this long after a fight (or during it) is counted as following from the fight. */
const FOLLOW_UP_SECONDS = 120;
/** "Near": the same distance death_context uses for allies and enemies around a hero. */
const NEAR = 2200;

/** Section builders also use these logs indirectly via the match overview. */
export function missingTempoLog(trace, withTempo = true) {
  const gaps = (withTempo ? ['buildings', 'damage'] : ['buildings']).filter(key => !Array.isArray(trace[key]));
  return gaps.length ? fail('missing_tempo_log', { gaps: gaps.map(topic => ({ topic, reason: 'not_in_trace' })) }) : null;
}

/**
 * What a hero's team did with the game, stretch by stretch, and where the
 * hero was while it happened: buildings taken and lost, hero deaths, fights
 * and whether a building followed them, and for the hero the share of their
 * living time on each side of the map, alone or with allies, and their damage
 * to buildings.
 *
 * Told from the hero's own side whoever asks: `team` is the hero's team,
 * `opponents` the other. Numbers only — whether a stretch was "pushing" or
 * "farming" is the reader's judgment, and the trace has no creeps to settle
 * it: time in a lane is not time spent pushing it.
 */
export function tempoReport(trace, args = {}, ctx = {}) {
  const { h, err } = needHero(trace, args.hero);
  if (err) return err;
  const missing = missingTempoLog(trace);
  if (missing) return missing;
  const view = viewer(trace, ctx);
  const key = trace.heroes[h].key;
  const team = trace.heroes[h].team; const other = team === 2 ? 3 : 2;
  const own = team === 2 ? 'radiant' : 'dire';
  const end = Math.floor(gameEnd(trace));
  if (!(end > 0)) return fail('no_game_time');
  const adv = goldAdvantage(trace, ctx);
  const leadAt = (t) => { const v = adv ? adv[Math.max(0, Math.floor(t / 60))] : null; return typeof v === 'number' && Number.isFinite(v) ? (team === 2 ? v : -v) : null; };
  const r2 = (n, d) => (d > 0 ? Math.round((n / d) * 100) / 100 : null);

  // A building its own side destroyed (a deny) is nobody's objective.
  const objectives = (trace.buildings ?? []).filter((b) => OBJECTIVE.test(trace.names[b[1]]) && b[0] <= end + 1)
    .map((b) => ({ t: b[0], id: b[1], name: unit(trace.names[b[1]]), owner: buildingTeam(trace.names[b[1]]), by: b[2] }))
    .filter((b) => b.owner && b.by !== b.owner);
  // Damage heroes (and deterministic hero-owned summons) dealt to the other side's buildings: [second, hero index, building name id, value].
  const hits = [];
  for (const [sec, a, target, , value] of trace.damage) {
    const name = trace.names[target];
    if (!name || !OBJECTIVE.test(name)) continue;
    const owner = ownerHeroOfName(trace, a);
    const ah = owner ? owner.hero : -1;
    // Up to the second the Ancient fell, like the buildings themselves: the whole game's sums and the stretches' are over the same rows.
    if (ah >= 0 && trace.heroes[ah].team !== buildingTeam(name) && sec <= end + 1) hits.push([sec, ah, target, value]);
  }
  // Two buildings with one name (the towers beside the Ancient) cannot be told apart in the damage log: who
  // damaged which is then unknown (null), not "nobody" — also when only one of the two fell, or the other
  // was denied: the damage to the one still standing is logged under the same name.
  const twins = new Set(objectives.filter((b, i) => SHARED_NAME.test(b.name) || objectives.some((o, j) => j !== i && o.id === b.id)).map((b) => b.id));
  const damagedBy = (b) => (twins.has(b.id) ? null : [...new Set(hits.filter((x) => x[2] === b.id && x[0] <= b.t).map((x) => x[1]))]);
  const buildingRow = (b) => {
    const mine = b.owner !== team;
    const by = damagedBy(b);
    return {
      building: b.name, t: b.t, clock: clock(b.t), taken_by: mine ? 'team' : 'opponents',
      ...(mine && by ? { heroes_who_damaged_it: by.filter((i) => trace.heroes[i].team === team).map((i) => trace.heroes[i].key) } : {}),
      ...(mine ? { hero_damaged_it: by ? by.includes(h) : null } : {}),
    };
  };

  const all = fights(trace).map((f, fi) => {
    const lost = { 2: 0, 3: 0 };
    const fp = fightParticipation(trace, f);
    const tookPart = fp.took_part.has(h);
    let compared = 0; let missing = 0;
    for (const d of f.deaths) {
      const v = heroOfName(trace, d[1]);
      if (v < 0) { missing += 1; continue; }
      lost[trace.heroes[v].team] += 1;
      if (v === h) continue;
      const at = stateAt(trace, v, d[0]); const me = stateAt(trace, h, d[0]);
      if (!at || !me) { missing += 1; continue; }
      compared += 1;
    }
    if (!tookPart) {
      // fightParticipation inspects engagement/casts across [from - ENGAGE_LEAD, to] and treats
      // unsampled seconds as not-near. Missing samples on hero h, on any fight death spot, or on
      // another hero that dropped a candidate link to h keep `there` null (unknown, not absent).
      if (fp.has_missing_spots || fp.uncertain?.has(h)) {
        missing += 1;
      } else {
        const winFrom = Math.max(trace.t0, Math.floor(f.from - ENGAGE_LEAD));
        const winTo = Math.min(trace.t0 + trace.n - 1, Math.ceil(f.to));
        for (let sec = winFrom; sec <= winTo; sec += 1) {
          if (!stateAt(trace, h, sec)) { missing += 1; break; }
        }
      }
    }
    const fewer = lost[team] === lost[other] ? 'even' : lost[team] < lost[other] ? 'team' : 'opponents';
    const followed = (side) => trace.buildings.length ? objectives.some((b) => b.owner !== side && b.t >= f.from && b.t <= f.to + FOLLOW_UP_SECONDS) : null;
    return {
      ref: `fight:${fi + 1}`, from: f.from, to: f.to, clock: clock(f.from), fewer,
      team_deaths: lost[team], opponents_deaths: lost[other],
      // Unified with fight_report (`fightParticipation`): died, traded damage (including deterministic summons/illusions),
      // or cast ally/control abilities/combat items on fight participants. "Not there" still requires every death of the
      // fight to have position samples for victim and hero — missing samples stay null (unknown, not absent).
      there: tookPart ? true : compared > 0 && missing === 0 ? false : null,
      team_took_a_building: followed(team), opponents_took_a_building: followed(other),
    };
  });

  const phases = [];
  for (let from = 0, n = 1; from < end; from += PHASE_SECONDS, n += 1) {
    const to = Math.min(from + PHASE_SECONDS, end);
    // What happened before the horn belongs to the first stretch; the Ancient's fall to the last.
    const inPhase = (t) => (t >= from || from === 0) && (t < to || (to === end && t <= end + 1));
    let alive = 0; let dead = 0; const sides = { own: 0, river: 0, enemy: 0 }; const places = new Map();
    // Opponents near are known for a second only when every opponent has a position then: one without a sample may
    // have been standing next to the hero. Counted apart, so a missing sample is not "nobody near".
    let crowded = 0; let crowdKnown = 0;
    // Seconds of the stretch with no sample of the hero (none within two seconds either): where they were then,
    // and whether they were alive, is not known.
    let unsampled = 0;
    for (let sec = from; sec < to; sec += 1) {
      const me = stateAt(trace, h, sec);
      if (!me) { unsampled += 1; continue; }
      if (!me.alive) { dead += 1; continue; }
      alive += 1;
      const place = region(me.x, me.y);
      places.set(place, (places.get(place) ?? 0) + 1);
      const side = place.split('_')[0];
      sides[side === 'river' ? 'river' : side === own ? 'own' : 'enemy'] += 1;
      const near = { [team]: 0, [other]: 0 }; const unseen = { [team]: false, [other]: false };
      trace.heroes.forEach((o, j) => {
        if (j === h) return;
        const at = stateAt(trace, j, sec);
        if (!at) { unseen[o.team] = true; return; }
        if (at.alive && dist(me, at) <= NEAR) near[o.team] += 1;
      });
      if (!unseen[other]) { crowdKnown += 1; if (near[other] >= 3) crowded += 1; }
    }
    // A share of the living time needs the whole of it: with seconds where it cannot be told — the hero's own
    // (they may have been alive and elsewhere), or for who was near, another hero's — none is stated.
    const whole = (n, known = alive) => (unsampled === 0 && known === alive ? r2(n, alive) : null);
    const taken = objectives.filter((b) => inPhase(b.t)).map(buildingRow);
    // An entire base can fall in this stretch. Only towers count as towers.
    const breakdown = side => {
      if (!trace.buildings?.length) return null;
      const rows = taken.filter(b => b.taken_by === side);
      const n = re => rows.filter(b => re.test(b.building)).length;
      return { towers: n(/_tower\d/), barracks: n(/_rax/), ancients: n(/_fort$/) };
    };
    const real = realDeaths(trace);
    const lost = { [team]: 0, [other]: 0 };
    for (const d of real) { const v = heroOfName(trace, d[1]); if (v >= 0 && inPhase(d[0])) lost[trace.heroes[v].team] += 1; }
    const fought = all.filter((f) => inPhase(f.from));
    const dmg = { hero: 0, team: 0 };
    // By the same rule as buildings and deaths: the second the Ancient falls belongs to the last stretch.
    for (const [sec, ah, , value] of hits) { if (!inPhase(sec) || trace.heroes[ah].team !== team) continue; dmg.team += value; if (ah === h) dmg.hero += value; }
    phases.push({
      ref: `phase:${key}:${n}`, from, to, clock: `${clock(from)}–${clock(to)}`,
      buildings_team_took: trace.buildings?.length ? taken.filter((b) => b.taken_by === 'team').length : null,
      buildings_opponents_took: trace.buildings?.length ? taken.filter((b) => b.taken_by === 'opponents').length : null,
      team_took: breakdown('team'), opponents_took: breakdown('opponents'),
      buildings: trace.buildings.length ? taken : null,
      team_hero_deaths: lost[team], opponents_hero_deaths: lost[other],
      hero_deaths: real.filter((d) => heroOfName(trace, d[1]) === h && inPhase(d[0])).length,
      // Not records of their own: whether this hero was there is part of this stretch (cite the stretch's ref).
      // `overview_fight` names the same fight in match_overview, which holds its deaths and gold.
      fights: fought.map((f) => ({ overview_fight: f.ref, clock: f.clock, team_deaths: f.team_deaths, opponents_deaths: f.opponents_deaths, lost_fewer_heroes: f.fewer, hero_was_there: f.there })),
      ...(adv ? { team_gold_lead: { at_start: leadAt(from), at_end: leadAt(to) } } : {}),
      hero_alive_seconds: alive, hero_dead_seconds: dead, hero_seconds_not_sampled: unsampled,
      hero_share_of_alive_time: {
        on_own_side_of_the_map: whole(sides.own), around_the_river: whole(sides.river), on_the_opponents_side: whole(sides.enemy),
        with_three_or_more_opponents_within_2200: whole(crowded, crowdKnown),
      },
      // Null (not an empty list) when the stretch was not sampled throughout: the place they spent most time in may be one never seen.
      hero_most_time_in: unsampled === 0 ? [...places].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([place, sec]) => ({ place, share_of_alive_time: r2(sec, alive) })) : null,
      hero_damage_to_buildings: dmg.hero, team_heroes_damage_to_buildings: dmg.team,
    });
  }

  const label = (list, f) => Object.fromEntries(list.map((p) => [p.clock, f(p)]));
  const mine = objectives.filter((b) => b.owner !== team); const theirs = objectives.filter((b) => b.owner === team);
  const clocks = (list) => list.map((f) => f.clock);
  const wonF = all.filter((f) => f.fewer === 'team'); const lostF = all.filter((f) => f.fewer === 'opponents');
  const byHero = {};
  for (const [, ah, , value] of hits) if (trace.heroes[ah].team === team) byHero[trace.heroes[ah].key] = (byHero[trace.heroes[ah].key] ?? 0) + value;
  return {
    ref: `tempo:${key}`, ref_scope: 'summary', hero: key, ...sideOf(view, trace, h),
    told_from: { hero: key, note: 'team is this hero\'s team, opponents the other; "hero" is this hero' },
    duration: { t: end, clock: clock(end) },
    phases_total: phases.length,
    buildings_total: trace.buildings.length ? { team_took: mine.length, opponents_took: theirs.length } : null,
    first_building_taken: { by_team: mine[0] ? clock(mine[0].t) : null, by_opponents: theirs[0] ? clock(theirs[0].t) : null },
    // One map per count, keyed by the stretch of the game: the tool's own counts, which a sentence may quote.
    buildings_team_took_by_phase: label(phases, (p) => p.buildings_team_took),
    buildings_opponents_took_by_phase: label(phases, (p) => p.buildings_opponents_took),
    team_hero_deaths_by_phase: label(phases, (p) => p.team_hero_deaths),
    opponents_hero_deaths_by_phase: label(phases, (p) => p.opponents_hero_deaths),
    fights_total: all.length,
    // Fights by the game time they began, like death_context's deaths_where: a fight can be in several lists.
    fights_where: {
      team_lost_fewer_heroes: clocks(wonF),
      team_lost_fewer_heroes_and_took_a_building_within_120s: trace.buildings.length ? clocks(wonF.filter((f) => f.team_took_a_building)) : null,
      opponents_lost_fewer_heroes: clocks(lostF),
      opponents_lost_fewer_heroes_and_took_a_building_within_120s: trace.buildings.length ? clocks(lostF.filter((f) => f.opponents_took_a_building)) : null,
      hero_was_there: clocks(all.filter((f) => f.there === true)),
      hero_was_not_there: clocks(all.filter((f) => f.there === false)),
      // A position was not sampled at one of the fight's deaths, and nothing else places the hero there: in neither list above.
      hero_presence_not_known: clocks(all.filter((f) => f.there === null)),
    },
    fights_where_rule: `a fight is three or more hero deaths within 15 seconds of each other; "there" matches fight_report participation (died in it, traded hero/summon damage with fight participants within ${ENGAGE_RADIUS} units starting up to ${ENGAGE_LEAD}s before the first death, or cast abilities/combat items/controls on participants; null when position samples are missing in the fight window); a building counts when it fell during the fight or within 120 seconds after it`,
    buildings_team_took_where: !trace.buildings.length ? null : {
      hero_damaged_it: mine.filter((b) => damagedBy(b)?.includes(h)).map((b) => clock(b.t)),
      hero_did_not_damage_it: mine.filter((b) => damagedBy(b)?.includes(h) === false).map((b) => clock(b.t)),
      // Two buildings share the name (the towers beside the Ancient): the log cannot say which one a hero hit.
      not_known: mine.filter((b) => damagedBy(b) == null).map((b) => clock(b.t)),
    },
    team_heroes_damage_to_buildings: byHero,
    phases,
    note: 'Buildings are towers, barracks and the Ancient; hero building damage includes deterministic hero-owned summons (such as Lone Druid Spirit Bear) when attribution is unambiguous. Shares are of the seconds the hero was alive in that stretch; a share is null when it could not be told for all of them (hero_seconds_not_sampled counts the seconds with no sample of the hero). What happened before 0:00 is counted in the first stretch. Where a hero stood says nothing about creep waves: time in a lane is not time spent pushing it.',
    gaps: [
      ...gapsFor(trace, ['creeps', 'roshan', 'vision']),
      ...(!trace.buildings.length ? [{ topic: 'buildings', reason: 'no_building_log' }] : []),
      { topic: 'building_damage_by_summoned_units_and_illusions', reason: 'only_damage_dealt_by_heroes_and_deterministic_hero_summons_is_counted' },
      ...(adv ? [] : [{ topic: 'gold_advantage', reason: 'not_in_trace' }]),
    ],
  };
}
