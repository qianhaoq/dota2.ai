/**
 * Post-purchase impact & enemy counter-item timing windows for a hero's active big items (#595).
 *
 * Pure & deterministic over the parsed replay trace, Valve item constants (`lib/data/constants/items.json`),
 * patch item data (`patchData.js`), and the offline Dota 2 Wiki interaction matrix (`wikiInteract`).
 *
 * Rules upheld:
 * - Model judges; tools report objective counts, clocks, co-occurrences, and counter timing windows (#405).
 * - Unknown is not false: missing trace arrays or legacy 4-tuple `trace.item_uses` (without a target column)
 *   stay `null` + explicit `gaps` — never coerced to `0` or `[]`.
 * - Illusion targets (`illusion:<hero>`) are counted separately under `uses_on_illusions`, never mixed into
 *   real enemy hero counts.
 * - Enemy-only dispels (`nullifier`, `target_team: "Enemy"`) are excluded from enemy defensive dispel counters.
 */
import { lazyDataJson } from '../data/jsonLoader.js';
import { normalizeUiLang } from '../aiLanguage.js';
import { immunityIntervals, itemTimeline, linkHeroNames, realDeaths, traceClock } from '../../packages/review-engine/src/trace/index.js';
import { cooldownActivations, refresherTimes } from '../../packages/review-engine/src/trace/tools/shared.js';
import { ALWAYS_KEY_ITEMS, KEY_ITEM_MIN_COST } from '../data/reference/knowledge.js';
import { kbHero, kbItem } from '../data/kb/query.js';
import { wikiInteract, wikiItem } from '../data/wiki/query.js';
import { isBigItemIn, patchForGame } from './patchData.js';

const ITEM_NAMES = lazyDataJson('reference/data/names.json', { pick: 'items' });
const ITEM_CONST = lazyDataJson('constants/items.json');
const ABILITY_CONST = lazyDataJson('constants/abilities.json');

export const KILL_WINDOW_SEC = 10;
export const COUNTER_RESPONSE_SEC = 5;
export const BRIEF_COUNTER_HORIZON_SEC = 360;
const PASSIVE_TRIGGER_ITEMS = new Set(['sphere']);
const REFLECT_MODIFIER_MAX_SEC = new Map([
  ['modifier_item_lotus_orb_active', 6.5],
  ['modifier_antimage_counterspell', 2.0],
]);

/** Build `[from, to, modifier]` reflection intervals per hero NPC index from `trace.modifiers`. */
function buildReflectIntervalsByNpc(trace) {
  const byNpc = new Map();
  if (!Array.isArray(trace?.modifiers)) return byNpc;
  const open = new Map();
  const rows = trace.modifiers
    .filter((m) => Array.isArray(m) && Number.isFinite(m[0]) && REFLECT_MODIFIER_MAX_SEC.has(trace.names?.[m[2]]))
    .slice()
    .sort((a, b) => a[0] - b[0]);
  const push = (npc, iv) => {
    let arr = byNpc.get(npc);
    if (!arr) byNpc.set(npc, (arr = []));
    arr.push(iv);
  };
  for (const m of rows) {
    const t = m[0];
    const npc = m[1];
    const modName = trace.names[m[2]];
    const key = `${npc}|${modName}`;
    if (m[4] === 1) {
      if (open.has(key)) {
        const prev = open.get(key);
        push(npc, { from: prev.from, to: Math.min(t, prev.from + prev.maxSec), modifier: prev.modShort });
      }
      open.set(key, {
        from: t,
        maxSec: REFLECT_MODIFIER_MAX_SEC.get(modName) ?? 6.5,
        modShort: modName.replace(/^modifier_/, ''),
      });
    } else if (m[4] === 0 && open.has(key)) {
      const prev = open.get(key);
      push(npc, { from: prev.from, to: t, modifier: prev.modShort });
      open.delete(key);
    }
  }
  for (const [key, prev] of open.entries()) {
    const npc = Number(key.split('|')[0]);
    push(npc, { from: prev.from, to: prev.from + prev.maxSec, modifier: prev.modShort });
  }
  return byNpc;
}

const TARGET_DEFENSIVE_ITEMS = new Set([
  'cyclone',
  'wind_waker',
  'manta',
  'black_king_bar',
  'lotus_orb',
  'guardian_greaves',
  'disperser',
  'satanic',
  'ghost',
  'ethereal_blade',
  'glimmer_cape',
  'force_staff',
  'hurricane_pike',
]);

const ALLY_SAVE_ITEMS = new Set([
  'lotus_orb',
  'glimmer_cape',
  'force_staff',
  'hurricane_pike',
  'wind_waker',
  'disperser',
  'solar_crest',
  'ethereal_blade',
  'pavise',
]);

const FALLBACK_DEFENSIVE_BASIC_DISPELS = new Set([
  'cyclone',
  'wind_waker',
  'manta',
  'lotus_orb',
  'guardian_greaves',
  'disperser',
  'satanic',
]);

const INVULN_COUNTER_TARGETS = new Set(['nullifier', 'spirit_vessel']);
const NO_SPELL_BLOCK_REFLECT_ITEMS = new Set(['urn_of_shadows', 'spirit_vessel']);

const slugOf = (hero) => String(hero ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
const stripItem = (name) => String(name ?? '').replace(/^item_/, '');
const r1 = (n) => Math.round(n * 10) / 10;

function itemName(key, lang, patchItems = null) {
  return ITEM_NAMES[key]?.[lang] ?? ITEM_NAMES[key]?.en ?? patchItems?.[key]?.dname ?? key;
}

function stat(it, key) {
  const a = (it?.attrib ?? []).find((x) => x?.key === key);
  const v = parseFloat(String(a?.value ?? ''));
  return Number.isFinite(v) ? v : null;
}

function hasBehavior(it, token) {
  const b = it?.behavior;
  if (typeof b === 'string') return b === token;
  return Array.isArray(b) && b.includes(token);
}

function targetTeamList(it) {
  const tt = it?.target_team;
  if (typeof tt === 'string') return [tt];
  return Array.isArray(tt) ? tt : [];
}

function isEnemyOnlyItem(key) {
  const teams = targetTeamList(ITEM_CONST[key]);
  return teams.length === 1 && teams[0] === 'Enemy';
}

function canTargetEnemy(key) {
  const teams = targetTeamList(ITEM_CONST[key]);
  if (teams.includes('Enemy') || teams.includes('Both')) return true;
  // Cyclone / Wind Waker leave target_team empty in OpenDota constants because they can target self or enemy.
  if (key === 'cyclone' || key === 'wind_waker') return true;
  return false;
}

function hasActiveAbility(key, patchItems) {
  const p = patchItems?.[key];
  if (Array.isArray(p?.abilities) && p.abilities.some((a) => a?.type === 'active')) return true;
  const c = ITEM_CONST[key];
  if (Array.isArray(c?.abilities) && c.abilities.some((a) => a?.type === 'active')) return true;
  return false;
}

function isNoTargetSelfItem(key) {
  const c = ITEM_CONST[key];
  return hasBehavior(c, 'No Target') && !hasBehavior(c, 'Unit Target');
}

function isCycloneInvuln(key, patchItems) {
  if (key === 'cyclone' || key === 'wind_waker') return true;
  return (stat(patchItems?.[key] ?? ITEM_CONST[key], 'cyclone_duration') ?? 0) > 0;
}

function activeAbilityText(key, patchItems) {
  const src = patchItems ? patchItems[key] : ITEM_CONST[key];
  if (!src) return '';
  const actives = (src.abilities ?? []).filter((a) => a?.type === 'active');
  const pool = actives.length ? actives : (src.abilities ?? []);
  return [...pool.map((a) => `${a?.title ?? ''}: ${a?.description ?? ''}`), src.desc ?? '', src.notes ?? ''].join(' ');
}

function itemPiercesImmunity(key, wikiSets, patchItems) {
  if (wikiSets?.piercesBkb.has(key)) return true;
  if (ITEM_CONST[key]?.bkbpierce === 'Yes') return true;
  const text = `${activeAbilityText(key, patchItems)} ${activeAbilityText(key, null)}`;
  return /pierces (?:debuff|spell) immunity/i.test(text) && !/does not pierce (?:debuff|spell) immunity/i.test(text);
}

function hasEnemyBasicDispellableEffect(itemKey, wikiOpts, itemFn) {
  const detail = itemFn({ item: itemKey }, wikiOpts);
  if (!detail || detail.error || !Array.isArray(detail.abilities)) return null;
  for (const ab of detail.abilities) {
    for (const eff of ab?.effects ?? []) {
      const tags = Array.isArray(eff?.tags) ? eff.tags : [];
      const basicDispellable = tags.includes('弱驱散');
      const landsOnEnemy = tags.includes('敌方英雄') || tags.includes('敌方暗红色DEBUFF');
      if (basicDispellable && landsOnEnemy) return true;
    }
  }
  return false;
}

function buildWikiSets(allItemKeys, wikiOpts, interactFn = wikiInteract, itemFn = wikiItem) {
  if (!allItemKeys.length) return { ok: true, wikiPatch: null, sets: null, error: null };
  const res = interactFn({ items: allItemKeys, includeItems: true }, wikiOpts);
  if (!res || res.error) {
    return { ok: false, wikiPatch: null, sets: null, error: res?.error ?? 'wiki_unavailable' };
  }
  const bucketSet = (name) => new Set((res.interactions?.[name] ?? []).map((e) => e?.item).filter(Boolean));
  const resolvedItems = new Set(Array.isArray(res.items) ? res.items : []);
  // Retain effect/recipient scope for dispellability: require a basic-dispellable effect on an enemy
  // (e.g. Hurricane Pike's attack-range buff on the caster is basic-dispellable, while its push on enemies is not).
  const enemyDispelledByBasic = new Set();
  const checkedDispelScope = new Map();
  for (const entry of res.interactions?.dispelled_by_basic ?? []) {
    const key = entry?.item;
    if (!key) continue;
    let scope = checkedDispelScope.get(key);
    if (scope === undefined) {
      scope = hasEnemyBasicDispellableEffect(key, wikiOpts, itemFn);
      checkedDispelScope.set(key, scope);
    }
    if (scope === true || (scope === null && entry?.note !== 'partial')) {
      enemyDispelledByBasic.add(key);
    }
  }
  return {
    ok: true,
    wikiPatch: res.wiki_patch ?? null,
    error: null,
    sets: {
      resolvedItems,
      piercesBkb: bucketSet('pierces_bkb'),
      appliesBasicDispel: bucketSet('applies_basic_dispel'),
      appliesBkbDispel: bucketSet('applies_bkb_dispel'),
      dispelledByBasic: enemyDispelledByBasic,
      dispelledByStrong: bucketSet('dispelled_by_strong'),
      blockedByLinkens: bucketSet('blocked_by_linkens'),
      reflectedByLotus: bucketSet('reflected_by_lotus'),
    },
  };
}

function counterKindsFor(myKey, enemyKey, wikiSets, patchItems) {
  const c = ITEM_CONST[myKey];
  const kbEnemyCaps = new Set(kbItem(enemyKey)?.item?.capabilities ?? []);
  const wikiResolvedMy = Boolean(wikiSets?.resolvedItems?.has(myKey));
  const dispelledBasic = wikiResolvedMy
    ? wikiSets.dispelledByBasic.has(myKey)
    : Boolean(c?.dispellable === 'Yes');
  const dispelledStrong = wikiResolvedMy
    ? wikiSets.dispelledByStrong.has(myKey)
    : Boolean(c?.dispellable === 'Strong Dispels Only');
  const pierces = itemPiercesImmunity(myKey, wikiSets, patchItems);
  const unitEnemy = canTargetEnemy(myKey)
    && !NO_SPELL_BLOCK_REFLECT_ITEMS.has(myKey)
    && hasBehavior(c, 'Unit Target')
    && !hasBehavior(c, 'Point Target');
  const blockedLinkens = Boolean(wikiSets?.blockedByLinkens.has(myKey) || unitEnemy);
  const reflectedLotus = Boolean(wikiSets?.reflectedByLotus.has(myKey) || unitEnemy);

  // Exclude enemy-only dispels (e.g. Nullifier: `target_team: "Enemy"`) from enemy defensive dispel counters.
  // Keep BKB classified under `debuff_immunity` (matching Wiki's `appliesBkbDispel` vs `appliesBasicDispel`
  // separation and `FALLBACK_DEFENSIVE_BASIC_DISPELS`), while preferring compiled KB capabilities for defensive
  // basic dispels, cyclone/invulnerability, spell block, and spell reflect.
  const isBkb = kbEnemyCaps.has('debuff_immune')
    || (wikiSets ? (wikiSets.appliesBkbDispel.has(enemyKey) || enemyKey === 'black_king_bar') : enemyKey === 'black_king_bar');
  const kbDefBasicDispel = !isBkb && (kbEnemyCaps.has('dispel_self') || kbEnemyCaps.has('dispel_ally'));
  const isDefBasicDispel = !isEnemyOnlyItem(enemyKey) && (
    kbDefBasicDispel
    || (wikiSets ? wikiSets.appliesBasicDispel.has(enemyKey) : FALLBACK_DEFENSIVE_BASIC_DISPELS.has(enemyKey))
  );
  const isInvuln = kbEnemyCaps.has('cyclone') || isCycloneInvuln(enemyKey, patchItems);

  const kinds = [];
  if (dispelledBasic && isDefBasicDispel) kinds.push('basic_dispel');
  if (isInvuln && (dispelledBasic || INVULN_COUNTER_TARGETS.has(myKey) || myKey.startsWith('dagon'))) {
    kinds.push('invulnerable');
  }
  if (isBkb && !pierces) kinds.push('debuff_immunity');
  if ((enemyKey === 'sphere' || kbEnemyCaps.has('spell_block')) && blockedLinkens) kinds.push('spell_block');
  if ((enemyKey === 'lotus_orb' || kbEnemyCaps.has('spell_reflect')) && reflectedLotus) kinds.push('spell_reflect');
  // Avoid unused var lint while keeping strong-dispel metadata available for future strong-dispel items.
  if (dispelledStrong && !kinds.length && isBkb && !pierces) kinds.push('debuff_immunity');
  return kinds;
}

/**
 * Analyze post-purchase usage, 10 s enemy real-death co-occurrence, 5 s enemy counter responses,
 * and enemy counter-item timing windows for `args.hero`'s active big items.
 *
 * @param {any} trace
 * @param {{ hero?: string }} [args]
 * @param {{ match?: any, lang?: string, patchData?: any, wikiOpts?: any, wikiInteract?: any, wikiItem?: any }} [ctx]
 */
export function itemImpact(rawTrace, args = {}, ctx = {}) {
  if (!rawTrace || !Array.isArray(rawTrace.heroes) || !Array.isArray(rawTrace.names)) {
    return { error: 'invalid_trace' };
  }
  const trace = linkHeroNames(rawTrace);
  const slug = slugOf(args.hero);
  const seatIndex = trace.heroes.findIndex((h) => h.key === slug);
  if (seatIndex < 0) return { error: 'unknown_hero', heroes: trace.heroes.map((h) => h.key) };

  const lang = normalizeUiLang(ctx.lang);
  const pd = ctx.patchData ?? patchForGame(trace.match_id, ctx.match);
  const seat = trace.heroes[seatIndex];
  const myNpcIdx = trace.names.indexOf(seat.npc);

  const hasHeroInventory = (idx) => Array.isArray(trace.items) && trace.items[idx] != null && typeof trace.items[idx] === 'object' && !Array.isArray(trace.items[idx]);
  const hasItemUses = Array.isArray(trace.item_uses);
  const hasTargets = hasItemUses && (trace.item_uses.length === 0 || trace.item_uses.some((u) => Array.isArray(u) && u.length >= 5));
  const hasDeaths = Array.isArray(trace.deaths);
  const hasModifiers = Array.isArray(trace.modifiers);
  const hasCasts = Array.isArray(trace.casts);

  const gaps = [];
  if (!hasItemUses) gaps.push({ topic: 'item_uses', reason: 'no_item_uses_in_trace' });
  else if (!hasTargets) gaps.push({ topic: 'item_use_targets', reason: 'item_targets_not_in_trace' });
  if (!hasDeaths) gaps.push({ topic: 'deaths', reason: 'no_deaths_in_trace' });
  if (!hasModifiers) gaps.push({ topic: 'modifiers', reason: 'no_modifiers_in_trace' });

  if (!hasHeroInventory(seatIndex)) {
    gaps.push({ topic: 'player_items', reason: 'no_items_in_trace' });
    return {
      ref: `item_impact:${slug}`,
      hero: slug,
      data_patch: pd.name,
      has_item_uses: hasItemUses,
      has_target_data: hasTargets,
      items: null,
      gaps,
    };
  }

  // Hero NPC index lookups.
  const heroByNpcIdx = new Map();
  const enemyByNpcIdx = new Map();
  const enemyTeamNpcIdxs = new Set();
  const allyOrSelfNpcIdxs = new Set();
  const enemySeats = [];
  for (let i = 0; i < trace.heroes.length; i += 1) {
    const h = trace.heroes[i];
    const npcIdx = trace.names.indexOf(h.npc);
    if (npcIdx >= 0) {
      heroByNpcIdx.set(npcIdx, h);
      if (h.team === seat.team) allyOrSelfNpcIdxs.add(npcIdx);
      else {
        enemyByNpcIdx.set(npcIdx, h);
        enemyTeamNpcIdxs.add(npcIdx);
      }
    }
    if (h.team !== seat.team) enemySeats.push({ h, idx: i });
  }

  // Gather my item_uses by item key.
  const myUsesByItem = new Map();
  if (hasItemUses && myNpcIdx >= 0) {
    for (const u of trace.item_uses) {
      if (!Array.isArray(u) || u[1] !== myNpcIdx) continue;
      const k = stripItem(trace.names[u[2]]);
      if (!k) continue;
      if (!myUsesByItem.has(k)) myUsesByItem.set(k, []);
      myUsesByItem.get(k).push(u);
    }
  }

  // Player's active big items in order of first_held.
  const tl = itemTimeline(trace, { hero: slug }, { match: ctx.match, perspective: slug, patchItems: pd.items });
  const myActiveBig = (tl?.items ?? [])
    .filter((it) => isBigItemIn(pd, it.item, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS })
      && (hasActiveAbility(it.item, pd.items) || myUsesByItem.has(it.item)))
    .sort((a, b) => a.first_held.t - b.first_held.t);

  // Enemy big items (required for enemy_counter_items_window).
  const missingEnemyInventories = Array.isArray(trace.items)
    ? enemySeats.filter(({ idx }) => !hasHeroInventory(idx)).map(({ h }) => h.key)
    : enemySeats.map(({ h }) => h.key);
  const canReadEnemyItems = Array.isArray(trace.items) && missingEnemyInventories.length === 0;
  if (!canReadEnemyItems) {
    gaps.push({
      topic: 'enemy_counter_items_window',
      reason: !Array.isArray(trace.items)
        ? 'no_items_in_trace'
        : `enemy_inventories_missing_in_trace: ${missingEnemyInventories.join(', ')}`,
    });
  }

  const enemyBigHeld = [];
  if (canReadEnemyItems) {
    for (const { h: enemy } of enemySeats) {
      const etl = itemTimeline(trace, { hero: enemy.key }, { match: ctx.match, perspective: slug, patchItems: pd.items });
      for (const it of etl?.items ?? []) {
        if (!isBigItemIn(pd, it.item, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS })) continue;
        enemyBigHeld.push({ enemy: enemy.key, item: it.item, first_held: it.first_held.clock, t: it.first_held.t });
      }
    }
  }

  // Pre-filter enemy item_uses and enemy immunity modifiers for fast 5 s window scans.
  const enemyItemUses = hasItemUses
    ? trace.item_uses.filter((u) => Array.isArray(u) && enemyTeamNpcIdxs.has(u[1]))
    : [];
  const enemyTeamHeroIdxs = new Set(
    trace.heroes.map((h, idx) => (h.team !== seat.team ? idx : -1)).filter((idx) => idx >= 0),
  );
  const enemyHeroIdxByNpc = new Map();
  trace.heroes.forEach((h, idx) => {
    if (h.team !== seat.team) {
      const ni = trace.names.indexOf(h.npc);
      if (ni >= 0) enemyHeroIdxByNpc.set(ni, idx);
    }
  });
  const enemyImmuneWindows = hasModifiers
    ? immunityIntervals(trace).filter((w) => enemyTeamHeroIdxs.has(w.hero))
    : [];
  const reflectIntervalsByNpc = hasModifiers ? buildReflectIntervalsByNpc(trace) : null;
  const myRefreshers = hasItemUses && myNpcIdx >= 0 ? refresherTimes(trace, myNpcIdx) : [];
  const enemyCastsOnMeRaw = hasCasts && myNpcIdx >= 0
    ? trace.casts
      .filter((c) => Array.isArray(c) && Number.isFinite(c[0]) && enemyTeamNpcIdxs.has(c[1]) && c[3] === myNpcIdx)
      .map((c) => ({ t: c[0], by: enemyByNpcIdx.get(c[1])?.key ?? 'enemy', ability: trace.names?.[c[2]] ?? null }))
    : [];
  const enemyItemUsesOnMeRaw = hasTargets && myNpcIdx >= 0
    ? enemyItemUses
      .filter((u) => u.length >= 5 && u[4] === myNpcIdx && Number.isFinite(u[0]))
      .map((u) => ({ t: u[0], by: enemyByNpcIdx.get(u[1])?.key ?? 'enemy', item: stripItem(trace.names?.[u[2]]) }))
      .filter((u) => Boolean(u.item))
    : [];
  const myEnemyTargetedEventsRaw = myNpcIdx >= 0
    ? [
        ...(hasCasts
          ? trace.casts
            .filter((c) => Array.isArray(c) && Number.isFinite(c[0]) && c[1] === myNpcIdx && enemyByNpcIdx.has(c[3]))
            .map((c) => ({ t: c[0], targetNpc: c[3], target: enemyByNpcIdx.get(c[3]).key, ability: trace.names?.[c[2]] ?? null }))
          : []),
        ...(hasTargets
          ? trace.item_uses
            .filter((u) => Array.isArray(u) && Number.isFinite(u[0]) && u[1] === myNpcIdx && u.length >= 5 && enemyByNpcIdx.has(u[4]))
            .map((u) => ({ t: u[0], targetNpc: u[4], target: enemyByNpcIdx.get(u[4]).key, item: stripItem(trace.names?.[u[2]]) }))
            .filter((u) => Boolean(u.item))
          : []),
      ]
    : [];

  // Query Wiki interaction matrix once across all relevant items (with Valve fallback).
  const allRelevantKeys = [...new Set([
    ...myActiveBig.map((i) => i.item),
    ...enemyBigHeld.map((i) => i.item),
    ...enemyItemUsesOnMeRaw.map((u) => u.item),
    ...myEnemyTargetedEventsRaw.filter((e) => e.item).map((e) => e.item),
  ])];
  const wiki = buildWikiSets(allRelevantKeys, ctx.wikiOpts, ctx.wikiInteract ?? wikiInteract, ctx.wikiItem ?? wikiItem);
  if (!wiki.ok) {
    gaps.push({ topic: 'wiki_item_interactions', reason: `${wiki.error}; valve_item_constants_fallback_used` });
  }

  // Spell-block & reflection eligibility filters so non-blockable/non-reflectable items (e.g. Spirit Vessel, Urn)
  // and non-blockable/point-target abilities are never misattributed to Linken's Sphere triggers.
  const kbHeroCache = new Map();
  const kbAbilityOf = (heroKey, abKey) => {
    if (!heroKey || !abKey) return null;
    if (!kbHeroCache.has(heroKey)) {
      kbHeroCache.set(heroKey, kbHero(heroKey)?.hero?.abilities ?? null);
    }
    const abs = kbHeroCache.get(heroKey);
    if (!Array.isArray(abs)) return null;
    return abs.find((a) => a && (a.key === abKey || (Array.isArray(a.aliases) && a.aliases.includes(abKey)))) ?? null;
  };
  const isUnitEnemyItem = (k) => {
    if (!k || NO_SPELL_BLOCK_REFLECT_ITEMS.has(k)) return false;
    const c = ITEM_CONST[k];
    return canTargetEnemy(k)
      && hasBehavior(c, 'Unit Target')
      && !hasBehavior(c, 'Point Target');
  };
  const isItemBlockedByLinkens = (k) => Boolean(
    k && !NO_SPELL_BLOCK_REFLECT_ITEMS.has(k) && (wiki.sets?.blockedByLinkens.has(k) || isUnitEnemyItem(k)),
  );
  const isItemReflectedToLinkens = (k) => Boolean(
    k
    && !NO_SPELL_BLOCK_REFLECT_ITEMS.has(k)
    && (wiki.sets?.blockedByLinkens.has(k) || isUnitEnemyItem(k))
    && (wiki.sets?.reflectedByLotus.has(k) || isUnitEnemyItem(k)),
  );
  const isAbilityBlockedByLinkens = (heroKey, abKey) => {
    if (!abKey) return false;
    const kbAb = kbAbilityOf(heroKey, abKey);
    if (kbAb?.linkens === 'not_blocked') return false;
    if (kbAb?.linkens === 'blocked' || kbAb?.linkens === 'primary_only') return true;
    const c = ABILITY_CONST[abKey];
    if (c) return hasBehavior(c, 'Unit Target');
    return true;
  };
  const isAbilityReflectedToLinkens = (heroKey, abKey) => {
    if (!abKey) return false;
    const kbAb = kbAbilityOf(heroKey, abKey);
    if (kbAb?.lotus === 'not_reflected' || kbAb?.linkens === 'not_blocked') return false;
    if (kbAb?.lotus === 'reflected' || kbAb?.lotus === 'primary_only') return isAbilityBlockedByLinkens(heroKey, abKey);
    const c = ABILITY_CONST[abKey];
    if (c) return hasBehavior(c, 'Unit Target');
    return true;
  };
  const enemyCastsOnMe = enemyCastsOnMeRaw.filter((ev) => isAbilityBlockedByLinkens(ev.by, ev.ability));
  const enemyItemUsesOnMe = enemyItemUsesOnMeRaw.filter((ev) => isItemBlockedByLinkens(ev.item));
  const myEnemyTargetedEvents = myEnemyTargetedEventsRaw.filter((ev) => (
    ev.ability ? isAbilityReflectedToLinkens(slug, ev.ability) : isItemReflectedToLinkens(ev.item)
  ));

  // Real enemy deaths by victim NPC index (excludes Aegis / Reincarnation).
  const enemyRealDeathsByNpc = new Map();
  if (hasDeaths) {
    for (const d of realDeaths(trace)) {
      if (!enemyByNpcIdx.has(d[1])) continue;
      if (!enemyRealDeathsByNpc.has(d[1])) enemyRealDeathsByNpc.set(d[1], []);
      enemyRealDeathsByNpc.get(d[1]).push(d[0]);
    }
  }
  const activeReflectModifierAt = (targetNpc, atT) => {
    const ivs = reflectIntervalsByNpc?.get(targetNpc);
    if (!ivs?.length) return null;
    const hit = ivs.find((iv) => atT >= iv.from - 0.15 && atT <= iv.to + 0.15);
    return hit ? hit.modifier : null;
  };

  const itemsOut = myActiveBig.map((it) => {
    const key = it.item;
    const uses = hasItemUses ? (myUsesByItem.get(key) ?? []).slice().sort((a, b) => a[0] - b[0]) : null;
    const isEnemyTargeted = canTargetEnemy(key);

    let usesOnEnemies = null;
    let usesOnIllusions = null;
    let usesOnAlliesOrSelf = null;
    let usesUntargeted = null;
    let usesByTarget = null;
    let targetDiedWithin10s = null;
    let targetDiedByTarget = null;
    let counterResponses = null;

    if (hasTargets && uses) {
      usesOnEnemies = 0;
      usesOnIllusions = 0;
      usesOnAlliesOrSelf = 0;
      usesUntargeted = 0;
      usesByTarget = {};
      const enemyTargetUses = [];

      for (const u of uses) {
        const targetIdx = u.length >= 5 ? u[4] : null;
        const tName = targetIdx != null && targetIdx >= 0 ? trace.names[targetIdx] : null;
        if (typeof tName === 'string' && tName.startsWith('illusion:')) {
          usesOnIllusions += 1;
        } else if (targetIdx != null && enemyByNpcIdx.has(targetIdx)) {
          const enemyKey = enemyByNpcIdx.get(targetIdx).key;
          usesOnEnemies += 1;
          usesByTarget[enemyKey] = (usesByTarget[enemyKey] ?? 0) + 1;
          enemyTargetUses.push({ t: u[0], enemyKey, enemyNpcIdx: targetIdx });
        } else if (targetIdx != null && allyOrSelfNpcIdxs.has(targetIdx)) {
          usesOnAlliesOrSelf += 1;
        } else {
          usesUntargeted += 1;
        }
      }

      if (hasDeaths) {
        targetDiedWithin10s = 0;
        targetDiedByTarget = {};
        for (const u of enemyTargetUses) {
          const deathsOf = enemyRealDeathsByNpc.get(u.enemyNpcIdx) ?? [];
          if (deathsOf.some((dt) => dt >= u.t && dt <= u.t + KILL_WINDOW_SEC)) {
            targetDiedWithin10s += 1;
            targetDiedByTarget[u.enemyKey] = (targetDiedByTarget[u.enemyKey] ?? 0) + 1;
          }
        }
      }

      // Combined item + immunity counter responses require both target data and trace.modifiers;
      // keep null (never 0 / []) when modifiers are missing so immunity counters are not misread as absent.
      if (hasModifiers) {
        counterResponses = [];
        for (const u of enemyTargetUses) {
          const bkbUseTimes = [];
          for (const eu of enemyItemUses) {
            if (eu[0] < u.t || eu[0] > u.t + COUNTER_RESPONSE_SEC) continue;
            const respKey = stripItem(trace.names[eu[2]]);
            if (!respKey) continue;
            if (eu[1] === u.enemyNpcIdx && TARGET_DEFENSIVE_ITEMS.has(respKey)) {
              const respTargetIdx = eu.length >= 5 ? eu[4] : null;
              const respTargetName = respTargetIdx != null && respTargetIdx >= 0 ? trace.names[respTargetIdx] : null;
              // Trace stores null for both untargeted activations and non-hero targets (e.g. creeps):
              // infer 'self' only when target === caster or the item is inherently No-Target (e.g. BKB/Manta).
              let castOn;
              if (respTargetIdx === u.enemyNpcIdx || (isNoTargetSelfItem(respKey) && (respTargetIdx == null || respTargetIdx < 0))) {
                castOn = 'self';
              } else if (respTargetIdx === myNpcIdx) {
                castOn = 'me';
              } else if (respTargetIdx != null && respTargetIdx >= 0 && heroByNpcIdx.has(respTargetIdx)) {
                castOn = heroByNpcIdx.get(respTargetIdx).key;
              } else if (typeof respTargetName === 'string' && respTargetName.startsWith('illusion:')) {
                castOn = 'illusion';
              } else {
                castOn = null;
              }
              if (respKey === 'black_king_bar') bkbUseTimes.push(eu[0]);
              counterResponses.push({
                clock: traceClock(u.t),
                target: u.enemyKey,
                dt_seconds: r1(eu[0] - u.t),
                response_item: respKey,
                response_name: itemName(respKey, lang, pd.items),
                by: 'target',
                cast_on: castOn,
              });
            } else if (eu[1] !== u.enemyNpcIdx && eu.length >= 5 && eu[4] === u.enemyNpcIdx && ALLY_SAVE_ITEMS.has(respKey)) {
              const helperKey = heroByNpcIdx.get(eu[1])?.key ?? 'enemy_ally';
              counterResponses.push({
                clock: traceClock(u.t),
                target: u.enemyKey,
                dt_seconds: r1(eu[0] - u.t),
                response_item: respKey,
                response_name: itemName(respKey, lang, pd.items),
                by: helperKey,
                cast_on: 'target',
              });
            }
          }
          const targetHeroIdx = enemyHeroIdxByNpc.get(u.enemyNpcIdx);
          for (const w of enemyImmuneWindows) {
            if (w.hero !== targetHeroIdx) continue;
            // For sampled tails clipped after an earlier logged immunity window, use the actual cast/item
            // activation time (never the previous window's end boundary) so prior casts aren't misattributed as reactions.
            const actT = w.clipped_start ? (Number.isFinite(w.activated_at) ? w.activated_at : null) : w.from;
            if (actT == null || actT < u.t || actT > u.t + COUNTER_RESPONSE_SEC) continue;
            if (bkbUseTimes.some((bt) => Math.abs(bt - actT) <= 1.0)) continue;
            const modName = w.modifier ?? 'debuff_immunity';
            counterResponses.push({
              clock: traceClock(u.t),
              target: u.enemyKey,
              dt_seconds: r1(actT - u.t),
              response_modifier: modName,
              by: 'target',
              cast_on: 'self',
            });
          }
        }
      }
    }

    let enemyCounters = undefined;
    if (isEnemyTargeted) {
      if (!canReadEnemyItems) {
        enemyCounters = null;
      } else {
        enemyCounters = enemyBigHeld
          .map((eb) => {
            const kinds = counterKindsFor(key, eb.item, wiki.sets, pd.items);
            if (!kinds.length) return null;
            return {
              enemy: eb.enemy,
              item: eb.item,
              name: itemName(eb.item, lang, pd.items),
              counter_kinds: kinds,
              enemy_first_held: eb.first_held,
              seconds_after_my_item: Math.round(eb.t - it.first_held.t),
            };
          })
          .filter(Boolean)
          .sort((a, b) => a.seconds_after_my_item - b.seconds_after_my_item || a.enemy.localeCompare(b.enemy));
      }
    }

    let passiveBlock = null;
    if (PASSIVE_TRIGGER_ITEMS.has(key)) {
      const rawItemEntry = trace.items?.[seatIndex]?.[`item_${key}`];
      const canCountAllTargeted = hasCasts && hasTargets;
      const targetedCounts = canCountAllTargeted
        ? (() => {
            const allOnMe = [...enemyCastsOnMe, ...enemyItemUsesOnMe];
            let before = 0;
            let after = 0;
            for (const ev of allOnMe) {
              if (ev.t < it.first_held.t) before += 1;
              else after += 1;
            }
            return { before_item: before, after_item: after };
          })()
        : null;
      if (!hasCasts) {
        gaps.push({ topic: 'passive_item_triggers_attribution', item: key, reason: 'no_casts_in_trace' });
      }
      if (!hasItemUses) {
        gaps.push({ topic: 'passive_item_triggers', item: key, reason: 'no_item_uses_in_trace_cannot_separate_manual_from_passive' });
        passiveBlock = {
          passive_triggers_total: null,
          passive_triggers_matched_to_an_enemy_cast: null,
          passive_triggers: null,
          enemy_targeted_casts_on_me: targetedCounts,
        };
      } else {
        const cdInfo = cooldownActivations(rawItemEntry, uses ?? [], myRefreshers, {
          checkLevel: false,
          excludeBackpackSwap: true,
        });
        if (!cdInfo) {
          gaps.push({ topic: 'passive_item_triggers', item: key, reason: 'no_item_cooldown_samples_in_trace' });
          passiveBlock = {
            passive_triggers_total: null,
            passive_triggers_matched_to_an_enemy_cast: null,
            passive_triggers: null,
            enemy_targeted_casts_on_me: targetedCounts,
          };
        } else {
          let matchedEnemy = 0;
          let matchedReflected = 0;
          const allDirectEnemyOnMe = [...enemyCastsOnMe, ...enemyItemUsesOnMe];
          const triggers = cdInfo.auto.map((st) => {
            if (!hasCasts) {
              return { clock: st.clock, t: Math.round(st.t), enemy_cast_on_me: null };
            }
            let bestDirect = null;
            let bestDirectAbs = Infinity;
            for (const ev of allDirectEnemyOnMe) {
              const dt = ev.t - st.t;
              if (dt < -2.5 || dt > 0.5) continue;
              const abs = Math.abs(dt);
              if (abs < bestDirectAbs) {
                bestDirectAbs = abs;
                bestDirect = {
                  by: ev.by,
                  ...(ev.ability ? { ability: ev.ability } : { item: ev.item }),
                  dt: r1(dt),
                };
              }
            }
            if (bestDirect) {
              matchedEnemy += 1;
              return { clock: st.clock, t: Math.round(st.t), enemy_cast_on_me: bestDirect };
            }
            let bestReflect = null;
            let bestReflectAbs = Infinity;
            if (hasModifiers) {
              for (const ev of myEnemyTargetedEvents) {
                const dt = ev.t - st.t;
                if (dt < -1.5 || dt > 0.5) continue;
                const mod = activeReflectModifierAt(ev.targetNpc, ev.t);
                if (!mod) continue;
                const abs = Math.abs(dt);
                if (abs < bestReflectAbs) {
                  bestReflectAbs = abs;
                  bestReflect = {
                    ...(ev.ability ? { ability: ev.ability } : { item: ev.item }),
                    target: ev.target,
                    reflected_by_modifier: mod,
                    dt: r1(dt),
                  };
                }
              }
            }
            if (bestReflect) {
              matchedReflected += 1;
              return {
                clock: st.clock,
                t: Math.round(st.t),
                enemy_cast_on_me: null,
                reflected_my_cast: bestReflect,
              };
            }
            return { clock: st.clock, t: Math.round(st.t), enemy_cast_on_me: null };
          });
          passiveBlock = {
            passive_triggers_total: triggers.length,
            passive_triggers_matched_to_an_enemy_cast: canCountAllTargeted ? matchedEnemy : null,
            ...(canCountAllTargeted && hasModifiers && matchedReflected > 0
              ? { passive_triggers_matched_to_reflected_my_cast: matchedReflected }
              : {}),
            passive_triggers: triggers,
            enemy_targeted_casts_on_me: targetedCounts,
          };
        }
      }
    }

    return {
      item: key,
      name: itemName(key, lang, pd.items),
      first_held: it.first_held.clock,
      ...(it.first_purchased?.clock ? { first_purchased: it.first_purchased.clock } : {}),
      active_role: isEnemyTargeted ? 'enemy_or_dual' : 'self_or_ally',
      uses_total: uses ? uses.length : null,
      ...(passiveBlock ?? {}),
      uses_on_enemy_heroes: usesOnEnemies,
      uses_on_illusions: usesOnIllusions,
      uses_on_allies_or_self: usesOnAlliesOrSelf,
      uses_untargeted: usesUntargeted,
      uses_by_target: usesByTarget,
      target_died_within_10s: targetDiedWithin10s,
      target_died_within_10s_by_target: targetDiedByTarget,
      target_counter_responses_within_5s: counterResponses,
      ...(enemyCounters !== undefined ? { enemy_counter_items_window: enemyCounters } : {}),
    };
  });

  // Top-level summary maps (keyed by item, like killed_by / last_hits_at_10_00) so prose claims citing
  // item_impact counts verify cleanly without loosening verifyReview. Unknown stays null.
  const usesByItem = hasItemUses ? Object.fromEntries(itemsOut.map((x) => [x.item, x.uses_total])) : null;
  const usesOnEnemiesByItem = hasTargets ? Object.fromEntries(itemsOut.map((x) => [x.item, x.uses_on_enemy_heroes])) : null;
  const targetDiedWithin10sByItem = hasTargets && hasDeaths
    ? Object.fromEntries(itemsOut.map((x) => [x.item, x.target_died_within_10s]))
    : null;
  const counterResponsesWithin5sByItem = hasTargets && hasModifiers
    ? Object.fromEntries(itemsOut.map((x) => [x.item, x.target_counter_responses_within_5s.length]))
    : null;
  const passiveTrackedItems = itemsOut.filter((x) => PASSIVE_TRIGGER_ITEMS.has(x.item));
  const passiveTriggersByItem = passiveTrackedItems.length > 0
    ? (passiveTrackedItems.every((x) => typeof x.passive_triggers_total === 'number')
        ? Object.fromEntries(passiveTrackedItems.map((x) => [x.item, x.passive_triggers_total]))
        : null)
    : undefined;

  return {
    ref: `item_impact:${slug}`,
    hero: slug,
    data_patch: pd.name,
    ...(wiki.wikiPatch ? { wiki_patch: wiki.wikiPatch } : {}),
    ...(wiki.wikiPatch && pd.name && wiki.wikiPatch !== pd.name
      ? { wiki_patch_note: `wiki item interactions are from ${wiki.wikiPatch} while this game used ${pd.name}` }
      : {}),
    has_item_uses: hasItemUses,
    has_target_data: hasTargets,
    uses_by_item: usesByItem,
    ...(passiveTriggersByItem !== undefined ? { passive_triggers_by_item: passiveTriggersByItem } : {}),
    uses_on_enemies_by_item: usesOnEnemiesByItem,
    target_died_within_10s_by_item: targetDiedWithin10sByItem,
    counter_responses_within_5s_by_item: counterResponsesWithin5sByItem,
    items: itemsOut,
    note: `Factual post-purchase record for active big items: uses_total counts every recorded manual activation; for Linken's Sphere (sphere), passive_triggers_total separately counts passive Spellblock cooldown starts (excluding manual ally transfers and 6 s backpack swaps) with matched direct enemy casts or verified Lotus/Counterspell reflections (unmatched triggers may come from secondary/bounced single-target effects such as Ignite multicast); when target data is present, uses_on_illusions is kept separate from real enemy heroes, target_died_within_10s counts per-use co-occurrence with real enemy deaths within ${KILL_WINDOW_SEC} s (association, not causal proof), and when trace.modifiers is present target_counter_responses_within_5s lists defensive items or debuff-immunity modifiers triggered within ${COUNTER_RESPONSE_SEC} s (cast_on is "self" only for explicit self-casts or no-target self items, "me" when cast on you, hero key/"illusion" when recorded, or null when a unit-target item had an unrecorded/non-hero target). On enemy_counter_items_window, negative seconds_after_my_item means the enemy already held that counter before your item finished; positive means they finished it N seconds later.`,
    gaps,
  };
}

/**
 * Compact projection embedded inside `build_check` (`my_active_item_impact`) to keep `build_check` bounded.
 * Full per-target breakdowns and 5 s counter-response events live in `item_analysis { mode: "item_impact" }`.
 */
export function briefItemImpact(full) {
  if (!full || full.error || !Array.isArray(full.items)) return null;
  return {
    ref: full.ref,
    has_target_data: full.has_target_data,
    uses_by_item: full.uses_by_item ?? null,
    ...(full.passive_triggers_by_item !== undefined ? { passive_triggers_by_item: full.passive_triggers_by_item } : {}),
    uses_on_enemies_by_item: full.uses_on_enemies_by_item ?? null,
    target_died_within_10s_by_item: full.target_died_within_10s_by_item ?? null,
    counter_responses_within_5s_by_item: full.counter_responses_within_5s_by_item ?? null,
    items: full.items.map((it) => {
      const countersInWindow = Array.isArray(it.enemy_counter_items_window)
        ? it.enemy_counter_items_window
          .filter((c) => c.seconds_after_my_item <= BRIEF_COUNTER_HORIZON_SEC)
          .slice(0, 3)
          .map(({ name: _n, ...rest }) => rest)
        : it.enemy_counter_items_window;
      const isEnemyActive = it.active_role !== 'self_or_ally';
      return {
        item: it.item,
        name: it.name,
        first_held: it.first_held,
        uses_total: it.uses_total,
        ...(it.passive_triggers_total !== undefined ? { passive_triggers_total: it.passive_triggers_total } : {}),
        ...(it.passive_triggers_matched_to_an_enemy_cast !== undefined
          ? { passive_triggers_matched_to_an_enemy_cast: it.passive_triggers_matched_to_an_enemy_cast }
          : {}),
        ...(typeof it.passive_triggers_matched_to_reflected_my_cast === 'number' && it.passive_triggers_matched_to_reflected_my_cast > 0
          ? { passive_triggers_matched_to_reflected_my_cast: it.passive_triggers_matched_to_reflected_my_cast }
          : {}),
        ...(it.enemy_targeted_casts_on_me !== undefined ? { enemy_targeted_casts_on_me: it.enemy_targeted_casts_on_me } : {}),
        ...(it.uses_on_enemy_heroes != null && (isEnemyActive || it.uses_on_enemy_heroes > 0) ? { uses_on_enemy_heroes: it.uses_on_enemy_heroes } : {}),
        ...(typeof it.uses_on_illusions === 'number' && it.uses_on_illusions > 0 ? { uses_on_illusions: it.uses_on_illusions } : {}),
        ...(it.target_died_within_10s != null && (isEnemyActive || it.target_died_within_10s > 0) ? { target_died_within_10s: it.target_died_within_10s } : {}),
        ...(Array.isArray(it.target_counter_responses_within_5s) && (isEnemyActive || it.target_counter_responses_within_5s.length > 0)
          ? { counter_responses_within_5s_count: it.target_counter_responses_within_5s.length }
          : {}),
        ...(countersInWindow !== undefined ? { enemy_counters_within_6m: countersInWindow } : {}),
      };
    }),
    ...(Array.isArray(full.gaps) && full.gaps.length > 0 ? { gaps: full.gaps } : {}),
    detail_hint: 'Call item_analysis mode="item_impact" for per-target counts, post-use counter responses, and full enemy counter windows.',
  };
}
