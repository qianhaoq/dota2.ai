/**
 * Top-killer answer builders, active counter mechanics, ally aura/utility inventory audit,
 * enemy core big-item timelines, and patch-scoped 5-enemy kit mechanics for `build_check`.
 */
import { consumedUpgradeTime, itemTimeline } from '../../../packages/review-engine/src/trace/index.js';
import { itemLifts } from '../../data/reference/matchups.js';
import { wikiHeroAbilityMechanics, wikiHeroDispellableSelfBuffs } from '../../data/wiki/query.js';
import { kbCountersForHero, kbHero, kbItem } from '../../data/kb/query.js';
import {
  ABILITY_TEXT,
  ALL_ACTIVE_COUNTER_WAYS,
  ATTACK_WAYS,
  BY_SLUG,
  DMG_WORD,
  ITEM_CONST,
  KIT_COUNTER_BASE_WAYS,
  MAX_ITEMS_ON_THEIR_DAMAGE,
  MAX_OTHER_ANSWERS,
  PHYSICAL_SPELL_WAYS,
  PURE_WAYS,
  SPELL_WAYS,
  STOPPING_WAYS,
  TEAM_AURA_UTILITY_ITEMS,
  TOP_KILLERS,
  attackOf,
  castsInKills,
  contactBeforeDeaths,
  curatedTraits,
  dispelOf,
  dispelTarget,
  dispellableEnemyBuffsBy,
  effectsRemovedBy,
  enemyAbilityDamageSplit,
  itemFacts,
  itemName,
  lastsSeconds,
  observedPlacement,
  observedTargetState,
  observedWays,
  stat,
  waysOf,
} from './observedEffects.js';

export function buildKillerAnalysis({
  trace,
  seatIndex,
  seat,
  slug,
  hero,
  lang,
  ctx,
  pd,
  kbTargetPatch,
  kbScope,
  kbSnap,
  kbSnapItems,
  big,
  deaths,
  kills,
  byEnemy,
  enemies,
  requestedKiller,
  enemyShare,
  attackAmtByEnemy,
  spellAmtByEnemy,
  economy,
  firstHeld,
  playerItems = null,
  publicShareByItem = null,
}) {
  // When the player got an item: `player_first_held`, or the purchase of an upgrade used up on pickup (#707).
  const playerWhen = playerItems?.when ?? ((k) => ({ player_first_held: firstHeld.get(k)?.clock ?? null }));
  const playerGot = playerItems?.known ?? ((k) => firstHeld.has(k));
  // The enemies who killed the player most, one by one: what each one's abilities do (Valve's words), the shop's items
  // whose Valve data acts on that kind of damage, and the items pros on this hero build clearly more often against that
  // hero. There is no curated list of "items that answer attack (or spell) damage" here: cut to a role, it hid Eul's
  // Scepter, the item pros on Tidehunter build against Ursa, and put Shiva's Guard in front of the model (owner,
  // 2026-11-27). What Valve's data says each item does is not cut to a role (#495). The model weighs the items itself.
  const killers = requestedKiller
    ? [
      byEnemy.find((e) => e.enemy === requestedKiller) ?? {
        enemy: requestedKiller,
        kills_of_me: kills[requestedKiller] ?? 0,
        share_from_their_attacks: enemyShare(attackAmtByEnemy, requestedKiller),
        share_from_their_abilities_and_items: enemyShare(spellAmtByEnemy, requestedKiller),
        ...(curatedTraits(requestedKiller).length ? { known_for: curatedTraits(requestedKiller) } : {}),
      },
    ]
    : [...byEnemy].sort((a, b) => b.kills_of_me - a.kills_of_me
      || (b.share_from_their_attacks + b.share_from_their_abilities_and_items) - (a.share_from_their_attacks + a.share_from_their_abilities_and_items))
      .filter((e) => e.kills_of_me > 0).slice(0, TOP_KILLERS);
  const itemEntry = (k) => {
    const facts = itemFacts(k, pd.items);
    const farmMin = economy?.gold_per_min > 0 && Number.isFinite(facts.cost) ? Math.round((facts.cost / economy.gold_per_min) * 10) / 10 : null;
    return { item: k, name: itemName(k, lang), ...facts, ...(farmMin != null ? { estimated_minutes_of_my_farm: farmMin } : {}), ...playerWhen(k) };
  };
  const shopBig = Object.keys(pd.items).filter((k) => pd.has(k) && big(k));
  const releaseAbilityContext = (enemySlug) => {
    const enemyHero = BY_SLUG.get(enemySlug);
    const allAbs = enemyHero && typeof pd.heroAllAbilities === 'function' ? pd.heroAllAbilities(enemyHero.id) : null;
    const allIds = Array.isArray(allAbs)
      ? new Set(allAbs.map((a) => a.id))
      : (enemyHero && typeof pd.heroAllAbilityIds === 'function' ? pd.heroAllAbilityIds(enemyHero.id) : null);
    const releaseAbs = Array.isArray(allAbs)
      ? allAbs
      : (enemyHero && typeof pd.heroAbilities === 'function' ? pd.heroAbilities(enemyHero.id) : null);
    const releaseById = Array.isArray(releaseAbs) ? new Map(releaseAbs.map((a) => [a.id, a])) : null;
    const kbAbs = enemyHero && typeof kbSnap?.heroAllAbilities === 'function' ? kbSnap.heroAllAbilities(enemyHero.id) : null;
    const kbReleaseById = Array.isArray(kbAbs) ? new Map(kbAbs.map((a) => [a.id, a])) : null;
    return { allIds, releaseById, kbReleaseById };
  };
  const abilityInRelease = (abKey, aliases, isInnate, { allIds, releaseById }) => {
    const keys = [abKey, ...(Array.isArray(aliases) ? aliases : [])];
    if (allIds instanceof Set) return keys.some((k) => allIds.has(k));
    if (releaseById instanceof Map) return isInnate === true || keys.some((k) => releaseById.has(k));
    return true;
  };
  const releaseAbFor = (abKey, aliases, releaseById) => {
    if (!(releaseById instanceof Map)) return null;
    if (releaseById.has(abKey)) return releaseById.get(abKey);
    for (const k of Array.isArray(aliases) ? aliases : []) if (releaseById.has(k)) return releaseById.get(k);
    return null;
  };
  const applyReleaseFlagOverrides = (obj, rel, kbRel) => {
    if (!rel) return obj;
    const out = { ...obj };
    if (rel.pierces === false && (out.pierces_bkb === true || (out.pierces_bkb && kbRel?.pierces === true))) {
      delete out.pierces_bkb;
    }
    if (rel.dispel === 'no') {
      const unconditionalDispel = out.dispelled_by === 'basic' || out.dispelled_by === 'strong';
      const crossPatchDispelFlip = Boolean(out.dispelled_by && out.dispelled_by !== 'death_only' && out.dispelled_by !== 'undispellable' && kbRel?.dispel && kbRel.dispel !== 'no');
      if (unconditionalDispel || crossPatchDispelFlip) out.dispelled_by = 'death_only';
    } else if ((rel.dispel === 'basic' || rel.dispel === 'strong') && kbRel?.dispel === 'no' && out.dispelled_by === 'death_only') {
      out.dispelled_by = rel.dispel;
    }
    return out;
  };
  const kbHeroCache = new Map();
  const getKbHero = (enemySlug) => {
    if (ctx.wikiOpts || !kbScope.usable) return null;
    if (!kbHeroCache.has(enemySlug)) {
      const h = kbHero(enemySlug, ctx.kbOpts);
      if (!h || h.error || !h.hero) {
        kbHeroCache.set(enemySlug, null);
      } else {
        const relCtx = releaseAbilityContext(enemySlug);
        const filteredAbilities = (h.hero.abilities ?? [])
          .filter((ab) => abilityInRelease(ab.key, ab.aliases, ab.innate, relCtx))
          .map((ab) => applyReleaseFlagOverrides(
            ab,
            releaseAbFor(ab.key, ab.aliases, relCtx.releaseById),
            releaseAbFor(ab.key, ab.aliases, relCtx.kbReleaseById),
          ));
        kbHeroCache.set(enemySlug, { ...h, hero: { ...h.hero, abilities: filteredAbilities } });
      }
    }
    return kbHeroCache.get(enemySlug);
  };
  const kbCountersCache = new Map();
  const getKbCounters = (enemySlug) => {
    if (ctx.wikiOpts || !kbScope.usable) return null;
    if (!kbCountersCache.has(enemySlug)) {
      const c = kbCountersForHero(enemySlug, ctx.kbOpts);
      if (!c || c.error) {
        kbCountersCache.set(enemySlug, null);
      } else {
        const relCtx = releaseAbilityContext(enemySlug);
        const kbH = getKbHero(enemySlug);
        const aliasMap = new Map((kbH?.hero?.abilities ?? []).map((ab) => [ab.key, ab.aliases]));
        const innateSet = new Set((kbH?.hero?.abilities ?? []).filter((ab) => ab.innate).map((ab) => ab.key));
        const filteredFlags = {};
        for (const [abKey, flags] of Object.entries(c.ability_flags ?? {})) {
          if (!abilityInRelease(abKey, aliasMap.get(abKey), innateSet.has(abKey), relCtx)) continue;
          const next = applyReleaseFlagOverrides(
            flags,
            releaseAbFor(abKey, aliasMap.get(abKey), relCtx.releaseById),
            releaseAbFor(abKey, aliasMap.get(abKey), relCtx.kbReleaseById),
          );
          if (Object.keys(next).length) filteredFlags[abKey] = next;
        }
        const filteredArchetypes = (c.threat_archetypes ?? []).map((a) => ({
          ...a,
          recommended_items: (Array.isArray(a.recommended_items) ? a.recommended_items : []).filter((k) => pd.has(k)),
        }));
        const filteredByTag = {};
        for (const [tag, list] of Object.entries(c.counter_items_by_tag ?? {})) {
          const kept = (Array.isArray(list) ? list : []).filter((it) => pd.has(it.key));
          if (kept.length) filteredByTag[tag] = kept;
        }
        kbCountersCache.set(enemySlug, {
          ...c,
          ability_flags: filteredFlags,
          threat_archetypes: filteredArchetypes,
          counter_items_by_tag: filteredByTag,
        });
      }
    }
    return kbCountersCache.get(enemySlug);
  };
  const activeMechanicsCache = new Map();
  const activeMechanicsFor = (itemKey) => {
    if (ctx.wikiOpts || !kbScope.usable || !pd.has(itemKey)) return null;
    if (!activeMechanicsCache.has(itemKey)) {
      const it = kbItem(itemKey, ctx.kbOpts)?.item ?? null;
      const mech = typeof it?.active_mechanics === 'string' && it.active_mechanics.trim() ? it.active_mechanics.trim() : null;
      let resolved = null;
      if (mech) {
        if (pd.exact && pd.name === kbTargetPatch) {
          resolved = mech;
        } else {
          const gameAb = pd.items?.[itemKey]?.abilities ?? null;
          const kbAb = kbSnapItems?.[itemKey]?.abilities ?? null;
          if (gameAb && kbAb && JSON.stringify(gameAb) === JSON.stringify(kbAb)) {
            resolved = mech;
          } else if (!/\d/.test(mech) && gameAb?.[0]?.title && gameAb[0].title === kbAb?.[0]?.title) {
            resolved = mech;
          }
        }
      }
      activeMechanicsCache.set(itemKey, resolved);
    }
    return activeMechanicsCache.get(itemKey);
  };
  const allies = trace.heroes
    .map((h, idx) => ({ h, idx }))
    .filter(({ h }) => h.team === seat.team && h.key !== slug);
  const hasHeroInventory = (idx) => Array.isArray(trace.items) && trace.items[idx] != null && typeof trace.items[idx] === 'object' && !Array.isArray(trace.items[idx]);
  const missingAllyInventories = Array.isArray(trace.items)
    ? allies.filter(({ idx }) => !hasHeroInventory(idx)).map(({ h }) => h.key)
    : [];
  const allyAuraUtility = !Array.isArray(trace.items) || missingAllyInventories.length > 0
    ? null
    : allies
      .flatMap(({ h: ally }) => (itemTimeline(trace, { hero: ally.key }).items ?? [])
        .filter((i) => TEAM_AURA_UTILITY_ITEMS.has(i.item))
        .map((i) => ({ hero: ally.key, item: i.item, name: itemName(i.item, lang), first_held: i.first_held.clock, _t: i.first_held.t })))
      .sort((a, b) => a._t - b._t)
      .map(({ _t: _, ...rest }) => rest);
  const allyBuiltByItem = allyAuraUtility == null
    ? null
    : allyAuraUtility.reduce((m, row) => {
      const list = m.get(row.item) ?? [];
      list.push(`${row.hero} ${row.first_held}`);
      m.set(row.item, list);
      return m;
    }, new Map());
  const alliesAlreadyBuiltFor = (itemKey) => {
    const list = allyBuiltByItem?.get(itemKey);
    return list && list.length ? list : null;
  };
  const theirBigItems = (enemy) => {
    const tl = itemTimeline(trace, { hero: enemy });
    const heldRows = (tl.items ?? [])
      .filter((i) => big(i.item))
      .map((i) => ({ item: i.item, name: itemName(i.item, lang), first_held: i.first_held.clock, _t: i.first_held.t }));
    const heldKeys = new Set(heldRows.map((x) => x.item));
    const consumedRows = (Array.isArray(tl.consumed_upgrades) ? tl.consumed_upgrades : [])
      .filter((c) => big(c.item) && !heldKeys.has(c.item) && !c.in_stash_at_end)
      .map((c) => {
        const at = consumedUpgradeTime(c);
        if (!at) return null;
        return {
          item: c.item,
          name: itemName(c.item, lang),
          consumed_on_pickup: true,
          ...(c.first_purchased ? { first_purchased: c.first_purchased.clock } : {}),
          ...(c.granted_by_tormentor ? { granted_by_tormentor: c.granted_by_tormentor.clock } : {}),
          ...(c.first_held ? { first_held: c.first_held.clock } : {}),
          _t: at.t,
        };
      })
      .filter(Boolean);
    return [...heldRows, ...consumedRows]
      .sort((x, y) => x._t - y._t)
      .map(({ _t: _, ...rest }) => rest);
  };
  /**
   * Kit-relevant active counter ways for one killer, derived deterministically from their
   * compiled KB abilities, threat archetypes, Valve flags, and held items in this match.
   */
  const kitRelevantCounterWays = (enemySlug, against, kitList, enemyHeldItems) => {
    const active = new Set(KIT_COUNTER_BASE_WAYS);
    const kbC = getKbCounters(enemySlug);
    const kbH = getKbHero(enemySlug);
    const archIds = new Set((kbC?.threat_archetypes ?? []).map((x) => x.id));
    const kbAbilities = kbH?.hero?.abilities ?? [];
    const traits = curatedTraits(enemySlug);
    const heldSet = new Set((enemyHeldItems ?? []).map((x) => x.item));

    if (
      archIds.has('evasion_core')
      || traits.includes('evasion')
      || heldSet.has('butterfly')
      || heldSet.has('radiance')
      || heldSet.has('skypiercer')
    ) {
      active.add('true_strike');
    }
    if (archIds.has('break_vulnerable_passive')) {
      active.add('breaks_passives');
    }
    if (
      archIds.has('high_regen_tank')
      || archIds.has('ally_save_support')
      || traits.includes('healing')
    ) {
      active.add('reduces_healing');
    }
    if (
      archIds.has('root_dependent_catch')
      || kbAbilities.some((ab) => ab.blocked_by_root === true && !ab.granted_by)
    ) {
      active.add('roots_target');
    }
    if (
      against === 'abilities'
      || archIds.has('root_dependent_catch')
      || archIds.has('ally_save_support')
      || archIds.has('magic_burst')
      || archIds.has('mana_shield_or_drain_sensitive')
    ) {
      active.add('silences_target');
    }
    if (against === 'abilities' || archIds.has('magic_burst')) {
      active.add('magic_damage_barrier');
      active.add('magic_resistance');
    }
    // Linken's/Lotus are promoted when the killer has a single-target ultimate or hard control
    // (e.g. Reaper's Scythe, Duel, Primal Roar, Fiend's Grip, Hex), not spam low-CD slows like Dagger.
    const kitById = new Map((Array.isArray(kitList) ? kitList : []).map((a) => [a.id, a]));
    if (
      kbAbilities.some((ab) => (
        !ab.granted_by
        && (
          ab.linkens === 'blocked'
          || ab.linkens === 'primary_only'
          || ab.lotus === 'reflected'
          || ab.lotus === 'primary_only'
        )
        && (ab.is_control === true || kitById.get(ab.key)?.ult === true)
      ))
    ) {
      active.add('reflects_or_blocks_targeted_spells');
    }
    if (against === 'attacks' && !archIds.has('undispellable_attack_stacker')) {
      active.add('lowers_enemy_attack_speed');
    }
    if (against !== 'attacks' && !archIds.has('magic_burst') && !archIds.has('ranged_backline_artillery')) {
      active.delete('returns_attack_damage');
    }
    const selfBuffs = kbScope.usable
      ? (wikiHeroDispellableSelfBuffs(enemySlug, ctx.wikiOpts)?.abilities ?? {})
      : {};
    const kbAbByKey = new Map(kbAbilities.map((ab) => [ab.key, ab]));
    const BASIC_DISPELLABLE_CONTROL_TYPES = new Set(['silence', 'root', 'disarm', 'mute', 'fear', 'hex', 'sleep']);
    const STRONG_DISPELLABLE_CONTROL_TYPES = new Set(['stun', ...BASIC_DISPELLABLE_CONTROL_TYPES]);
    // Preserve required dispel tier (`basic` vs `strong`) so basic-dispel items (Manta, Guardian Greaves,
    // Lotus Orb) are never promoted via `applies_a_dispel` against strong-dispel-only killers (e.g. Lion).
    let wantsBasicSelfDispel = false;
    let wantsStrongSelfDispel = false;
    for (const ab of Array.isArray(kitList) ? kitList : []) {
      if (ab.granted_by || (ab.dispel !== 'basic' && ab.dispel !== 'strong')) continue;
      if (selfBuffs[ab.id] || observedPlacement(ab.id)?.sits === 'on_them') continue;
      const kbAb = kbAbByKey.get(ab.id);
      const isCtrl = Array.isArray(kbAb?.control_types) && kbAb.control_types.some((c) => (
        ab.dispel === 'strong' ? STRONG_DISPELLABLE_CONTROL_TYPES.has(c) : BASIC_DISPELLABLE_CONTROL_TYPES.has(c)
      ));
      const isSpellThreat = against !== 'attacks' && (ab.dmg === 'M' || ab.dmg === 'U');
      if (!isCtrl && !isSpellThreat) continue;
      if (ab.dispel === 'basic') wantsBasicSelfDispel = true;
      else if (ab.dispel === 'strong') wantsStrongSelfDispel = true;
    }
    return { activeWays: active, wantsBasicSelfDispel, wantsStrongSelfDispel };
  };
  const itemsActingOn = (e, theirCasts = null, enemyHeldItems = [], precomputedAbSplit = undefined) => {
    const a = e.share_from_their_attacks; const b = e.share_from_their_abilities_and_items;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a + b <= 0) return null;
    const against = a >= b ? 'attacks' : 'abilities';
    const other0 = BY_SLUG.get(e.enemy);
    const kitList = other0 ? pd.heroAbilities(other0.id) : null;
    const abSplit = precomputedAbSplit !== undefined
      ? precomputedAbSplit
      : enemyAbilityDamageSplit(trace, seatIndex, e.enemy, kitList);
    const ways = against === 'attacks'
      ? ATTACK_WAYS
      : abSplit?.dominant === 'physical'
        ? PHYSICAL_SPELL_WAYS
        : abSplit?.dominant === 'pure'
          ? PURE_WAYS
          : SPELL_WAYS;
    const removedBy = (k, on, dispel) => effectsRemovedBy(k, on, dispel, kitList, lang);
    const relation = (k) => {
      const it = pd.items[k];
      const text = (it?.abilities ?? []).map((x) => `${x?.title ?? ''}: ${x?.description ?? ''}`).join(' ');
      const dispel = dispelOf(text);
      const on = dispel ? dispelTarget(k, text) : null;
      const pierces = /pierces debuff immunity/i.test(text);
      const dispellableBuffs = dispel && on === 'an_enemy_target'
        ? dispellableEnemyBuffsBy(e.enemy, on, dispel, kitList, theirCasts, lang, ctx.wikiOpts, pierces)
        : undefined;
      const disarm = { melee: stat(it, 'disarm_melee'), ranged: stat(it, 'disarm_range') };
      return {
        // `dispel_lands_on`: an enemy it is cast on (removes what sits on that enemy), or the player and allies
        // (removes what sits on them); null when the data does not say. `their_effects_it_removes`: see removedBy.
        // `dispellable_enemy_buffs`: Valve + Wiki self/ally buffs removable by an enemy-targeted dispel (null if unknown).
        ...(dispel ? {
          applies_dispel: dispel,
          dispel_lands_on: on,
          their_effects_it_removes: removedBy(k, on, dispel),
          ...(on === 'an_enemy_target' ? { dispellable_enemy_buffs: dispellableBuffs } : {}),
        } : {}),
        // What the engine showed its target to be while it was on: Eul's → stunned, invulnerable (observed).
        ...(observedTargetState(k) ? { observed_on_its_target: observedTargetState(k) } : {}),
        ...(disarm.melee != null || disarm.ranged != null ? { disarm_seconds: Object.fromEntries(Object.entries(disarm).filter(([, v]) => v != null)) } : {}),
        ...(pierces ? { goes_through_debuff_immunity: true } : {}),
      };
    };
    // An item whose effect lasts set against how long this enemy's kills of the player took: of the runs with a known
    // length, how many were over before it would have run out (arithmetic on the two numbers above, nothing more).
    const runs = (contactBeforeDeaths(trace, seatIndex, e.enemy) ?? []).map((r) => r.contact_seconds).filter((x) => Number.isFinite(x));
    const within = (lasts) => (runs.length ? { their_kills_that_took_no_longer: runs.filter((x) => x <= lasts).length, of_their_kills_timed: runs.length } : {});
    // Evaluate Valve ways AND observed replay ways BEFORE filtering or capping, then group stop_it vs other_answers
    // so late-game >5000g items (Hex, Ethereal Blade, Abyssal, Wind Waker, Disperser, Satanic, AC, Skadi) are never truncated away.
    const candidates = [];
    for (const k of shopBig) {
      const baseHow = waysOf(pd.items[k], ways);
      const rel = relation(k);
      const obs = observedWays(rel).filter((w) => w !== 'disarms_target' || against === 'attacks');
      const extraStop = [
        ...((baseHow.includes('hexes_target') || baseHow.includes('stuns_target')) ? ['target_cannot_act'] : []),
        ...(rel.dispel_lands_on === 'an_enemy_target' && Array.isArray(rel.dispellable_enemy_buffs) && rel.dispellable_enemy_buffs.length > 0 ? ['removes_their_buffs'] : []),
      ];
      const all = [...new Set([...baseHow, ...obs, ...extraStop])];
      if (!all.length) continue;
      candidates.push({ k, cost: pd.items[k].cost ?? 0, how: all, rel });
    }
    candidates.sort((x, y) => x.cost - y.cost || x.k.localeCompare(y.k));
    const built = candidates.map(({ k, how, rel }) => {
      const lasts = lastsSeconds(pd.items[k], how);
      const activeMech = activeMechanicsFor(k);
      const allyBuilt = alliesAlreadyBuiltFor(k);
      return {
        ...itemEntry(k),
        how,
        ...(activeMech ? { active_mechanics: activeMech } : {}),
        ...(allyBuilt ? { allies_already_built: allyBuilt } : {}),
        ...(lasts != null ? { lasts_seconds: lasts, ...within(lasts) } : {}),
        ...rel,
      };
    });
    const stops = (i) => i.how.some((w) => STOPPING_WAYS.has(w));
    // other_answers carries only what tells the items apart (name, cost, how, when the player had it): the full entries of
    // every item would cut the answer at the model's 40 000 characters (loop.js maxToolChars).
    const brief = ({ item, name, cost, how, player_first_held, applies_dispel, dispel_lands_on, their_effects_it_removes }) => ({
      item, name, cost, how, player_first_held,
      ...(applies_dispel ? { applies_dispel, dispel_lands_on, their_effects_it_removes } : {}),
    });
    const stopIt = built.filter(stops);
    const otherAll = built.filter((i) => !stops(i)).map(brief);
    const otherAnswers = otherAll.length <= MAX_OTHER_ANSWERS
      ? otherAll
      : [...otherAll.slice(0, 16), ...otherAll.slice(-(MAX_OTHER_ANSWERS - 16))];
    return {
      against_their: against,
      ...(abSplit ? { ability_damage_type: abSplit.dominant, ability_damage_split: abSplit.shares } : {}),
      stop_it: stopIt,
      other_answers: otherAnswers,
    };
  };
  const kitList0 = (enemy) => { const o = BY_SLUG.get(enemy); const l = o ? pd.heroAbilities(o.id) : null; return Array.isArray(l) ? l : null; };
  /** How the enemy attacks and the big items they held, with when: what an answer meets. */
  const theirAttack = (other) => attackOf(other?.id);
  const MAX_KILLER_WIKI_BYTES = 700;
  const ARCHETYPE_ORDER = {
    undispellable_attack_stacker: 0,
    root_dependent_catch: 0,
    ally_save_support: 0,
    ranged_backline_artillery: 0,
    channel_ult_piercing_bkb: 1,
    illusion_army: 1,
    mana_shield_or_drain_sensitive: 1,
    evasion_core: 2,
    high_regen_tank: 2,
    dispellable_save_or_buff: 3,
    magic_burst: 3,
    invis_initiator: 4,
    break_vulnerable_passive: 5,
  };
  const archetypePriority = (id) => ARCHETYPE_ORDER[id] ?? 6;
  const killerCounterMechanics = (enemySlug) => {
    const kb = getKbCounters(enemySlug);
    if (!kb || !Array.isArray(kb.threat_archetypes) || !kb.threat_archetypes.length) return null;
    const sorted = [...kb.threat_archetypes].sort((a, b) => archetypePriority(a.id) - archetypePriority(b.id));
    const chosen = sorted.slice(0, 3);
    const out = chosen.map((a) => {
      const items = (Array.isArray(a.recommended_items) ? a.recommended_items : [])
        .filter((k) => pd.has(k))
        .slice(0, 4)
        .map((k) => {
          const mech = activeMechanicsFor(k);
          const cost = Number.isFinite(pd.items?.[k]?.cost) ? pd.items[k].cost : null;
          const pubShare = publicShareByItem?.get(k) ?? null;
          return {
            item: k,
            name: itemName(k, lang),
            ...(cost != null ? { cost } : {}),
            ...(mech ? { active_mechanics: mech } : {}),
            ...(pubShare != null ? { hero_pos_public_share: pubShare } : {}),
            ...(playerGot(k) ? playerWhen(k) : {}),
          };
        });
      const why = lang === 'zh' ? (a.zh || a.en) : (a.en || a.zh);
      return {
        id: a.id,
        ...(why ? { why } : {}),
        ...(items.length ? { recommended_items: items } : {}),
        ...(Array.isArray(a.anti_patterns) && a.anti_patterns.length ? { anti_patterns: a.anti_patterns } : {}),
      };
    });
    return out.length ? out : null;
  };
  const killerWikiMechanics = (enemySlug, abilitiesList) => {
    const kb = getKbCounters(enemySlug);
    const useKb = Boolean(kb && !kb.error && (Object.keys(kb.ability_flags ?? {}).length || (kb.threat_archetypes ?? []).length));
    const wikiFallback = useKb || (!kbScope.usable && !ctx.wikiOpts) ? null : wikiHeroAbilityMechanics(enemySlug, ctx.wikiOpts);
    if (!useKb && !wikiFallback?.abilities) return null;

    const listedSet = new Set(Array.isArray(abilitiesList) ? abilitiesList.map((a) => a?.id).filter(Boolean) : []);
    const patch = useKb ? kb.target_patch : wikiFallback.wiki_patch;
    const archetypes = useKb
      ? (kb.threat_archetypes ?? []).map((a) => ({
        id: a.id,
        counter_tags: a.counter_tags,
        ...(a.anti_patterns?.length ? { anti_patterns: a.anti_patterns } : {}),
      }))
      : [];

    const brk = {};
    const app = {};
    const dsp = {};
    const dspDeathOnly = [];
    const pierces = {};
    const rootBlk = [];
    const stunCast = {};
    const linkens = {};
    const lotus = {};

    const sourceAbilities = useKb ? (kb.ability_flags ?? {}) : (wikiFallback.abilities ?? {});
    for (const [k, v] of Object.entries(sourceAbilities)) {
      const brkVal = useKb ? v.break_interaction : v.break;
      if (brkVal) brk[k] = brkVal;
      if (v.dispel_applied) app[k] = v.dispel_applied;
      if (v.pierces_bkb) pierces[k] = v.pierces_bkb;
      if (v.blocked_by_root === true) rootBlk.push(k);
      if (v.castable_while_stunned) stunCast[k] = v.castable_while_stunned;
      if (v.linkens === 'blocked' || v.linkens === 'primary_only') linkens[k] = v.linkens;
      if (v.lotus === 'reflected' || v.lotus === 'primary_only') lotus[k] = v.lotus;
      if (v.dispelled_by && (!listedSet.size || listedSet.has(k) || brkVal || v.dispel_applied)) {
        if (v.dispelled_by === 'basic' || v.dispelled_by === 'strong' || (typeof v.dispelled_by === 'string' && v.dispelled_by.startsWith('mixed('))) {
          dsp[k] = v.dispelled_by;
        } else if (v.dispelled_by === 'death_only' || v.dispelled_by === 'undispellable') {
          dspDeathOnly.push([k, v.dispelled_by]);
        }
      }
    }

    const build = () => ({
      wiki_patch: patch,
      ...(archetypes.length ? { threat_archetypes: archetypes } : {}),
      ...(Object.keys(brk).length ? { break: brk } : {}),
      ...(Object.keys(pierces).length ? { pierces_bkb: pierces } : {}),
      ...(Object.keys(app).length ? { dispel_applied: app } : {}),
      ...(Object.keys(dsp).length ? { dispelled_by: dsp } : {}),
      ...(rootBlk.length ? { blocked_by_root: rootBlk } : {}),
      ...(Object.keys(stunCast).length ? { castable_while_stunned: stunCast } : {}),
      ...(Object.keys(linkens).length ? { linkens } : {}),
      ...(Object.keys(lotus).length ? { lotus } : {}),
    });

    const byteLen = () => Buffer.byteLength(JSON.stringify(build()), 'utf8');
    for (const [k, tier] of dspDeathOnly) {
      dsp[k] = tier;
      if (byteLen() > MAX_KILLER_WIKI_BYTES) delete dsp[k];
    }

    const trimMap = (obj) => {
      const keys = Object.keys(obj);
      while (keys.length && byteLen() > MAX_KILLER_WIKI_BYTES) {
        delete obj[keys.pop()];
      }
    };
    trimMap(lotus);
    trimMap(linkens);
    trimMap(stunCast);
    while (rootBlk.length && byteLen() > MAX_KILLER_WIKI_BYTES) rootBlk.pop();
    trimMap(dsp);
    trimMap(app);
    trimMap(pierces);
    while (archetypes.length > 1 && byteLen() > MAX_KILLER_WIKI_BYTES) archetypes.pop();
    trimMap(brk);

    const out = build();
    return Object.keys(out).length > 1 ? out : null;
  };
  const answersToTopKillers = deaths.error ? [] : killers.map((e) => {
    const other = BY_SLUG.get(e.enemy);
    const abilities = other ? pd.heroAbilities(other.id) : null;
    const pro = other ? itemLifts(hero.id, other.id).filter((x) => pd.has(x.key)) : [];
    const tags = curatedTraits(e.enemy);
    const killerWiki = killerWikiMechanics(e.enemy, abilities);
    const counterMechs = killerCounterMechanics(e.enemy);
    const leveledAbilities = Array.isArray(abilities)
      ? abilities.filter((a) => Array.isArray(a.vals) && a.vals.some((v) => Array.isArray(v.value))).map((a) => a.id)
      : [];
    const howKilled = contactBeforeDeaths(trace, seatIndex, e.enemy, leveledAbilities);
    const theirCasts = castsInKills(howKilled, kitList0(e.enemy), lang);
    const enemyHeldItems = theirBigItems(e.enemy);
    const enemySeatIdx = trace.heroes.findIndex((h) => h.key === e.enemy);
    const enemyInvKnown = enemySeatIdx >= 0 && hasHeroInventory(enemySeatIdx) && Object.keys(trace.items[enemySeatIdx]).length > 0;
    const enemyBkb = enemyHeldItems.find((i) => i.item === 'black_king_bar') ?? null;
    const killerBuiltBkb = !enemyInvKnown ? null : (enemyBkb ? enemyBkb.first_held : false);
    const abSplit = enemyAbilityDamageSplit(trace, seatIndex, e.enemy, abilities);
    const acting = itemsActingOn(e, theirCasts, enemyHeldItems, abSplit);
    const kbH = getKbHero(e.enemy);
    const kbAbMap = new Map();
    for (const ab of kbH?.hero?.abilities ?? []) {
      kbAbMap.set(ab.key, ab);
      for (const alias of Array.isArray(ab.aliases) ? ab.aliases : []) if (!kbAbMap.has(alias)) kbAbMap.set(alias, ab);
    }
    const actingByItem = new Map([
      ...(acting?.stop_it ?? []),
      ...(acting?.other_answers ?? []),
    ].map((i) => [i.item, i]));
    const attachActing = (itemKey) => {
      const m = actingByItem.get(itemKey);
      if (!m) return {};
      return {
        how: m.how,
        ...(m.lasts_seconds != null ? {
          lasts_seconds: m.lasts_seconds,
          ...(m.their_kills_that_took_no_longer != null ? { their_kills_that_took_no_longer: m.their_kills_that_took_no_longer } : {}),
          ...(m.of_their_kills_timed != null ? { of_their_kills_timed: m.of_their_kills_timed } : {}),
        } : {}),
        ...(m.applies_dispel ? {
          applies_dispel: m.applies_dispel,
          dispel_lands_on: m.dispel_lands_on,
          their_effects_it_removes: m.their_effects_it_removes,
          ...(m.dispel_lands_on === 'an_enemy_target' && m.dispellable_enemy_buffs !== undefined ? { dispellable_enemy_buffs: m.dispellable_enemy_buffs } : {}),
        } : {}),
      };
    };
    return {
      killer: e.enemy, kills_of_me: e.kills_of_me,
      share_from_their_attacks: e.share_from_their_attacks, share_from_their_abilities_and_items: e.share_from_their_abilities_and_items,
      ability_damage_type: abSplit?.dominant ?? null,
      ability_damage_split: abSplit?.shares ?? null,
      their_abilities: Array.isArray(abilities) ? abilities.map((a) => {
        const text = ABILITY_TEXT[a.id]?.desc;
        const kbAb = kbAbMap.get(a.id) ?? null;
        return {
          ability: a.id, name: a[lang] ?? a.en, ...(a.ult ? { ultimate: true } : {}),
          ...(a.granted_by ? { granted_by: a.granted_by } : {}),
          ...(a.dmg ? { damage_type: DMG_WORD[a.dmg] } : {}),
          // Absent means Valve's data does not say; it is not "no".
          ...(typeof a.pierces === 'boolean' ? { goes_through_spell_immunity: a.pierces } : {}),
          ...(a.dispel ? { dispelled_by: a.dispel } : {}),
          ...(Array.isArray(kbAb?.control_types) && kbAb.control_types.length ? { control_types: kbAb.control_types } : {}),
          ...(Array.isArray(kbAb?.save_defense_types) && kbAb.save_defense_types.length ? { save_defense_types: kbAb.save_defense_types } : {}),
          // Where this ability's modifiers were seen land in archived replays — on the hero itself or its allies
          // (`them`), or on enemy heroes — with how often: a fact of its own, not which modifier dispelled_by is about.
          ...(observedPlacement(a.id) ? { observed_on: observedPlacement(a.id).sits === 'on_them' ? 'them' : 'enemy_heroes', observed_times: observedPlacement(a.id).seen } : {}),
          // How it is cast, in OpenDota's words ("No Target", "Passive", "Unit Target"); absent when not listed.
          ...(ABILITY_TEXT[a.id]?.behavior ? { cast: ABILITY_TEXT[a.id].behavior } : {}),
          ...(text ? { valve_text: String(text).replace(/\s+/g, ' ').slice(0, 320) } : {}),
          // This release's numbers from its game files (Fury Swipes: damage per attack 12/20/28/36 by level);
          // the level each was at in each kill is in how_they_killed_me (their_levels).
          ...(Array.isArray(a.vals) ? { values: a.vals } : {}),
        };
      }) : null,
      ...(killerWiki ? { wiki_mechanics: killerWiki } : {}),
      // Always explicit (`null` when the KB has no threat archetypes for this hero or KB is unavailable), never silently omitted (#713).
      counter_mechanics: counterMechs ?? null,
      // Null when the constants do not say: unknown, not "ranged" or "melee".
      their_attack: theirAttack(other),
      // Death by death: how long their last unbroken run of damage on the player lasted, and what it was made of.
      how_they_killed_me: howKilled,
      // Over those kills: in how many each of their abilities was cast in the 15 s before (Overpower in 7 of Ursa's 8),
      // by its name — the buffs an item that removes them would have met. Null without casts in the trace.
      their_casts_in_their_kills: theirCasts,
      their_big_items: enemyHeldItems,
      killer_built_bkb: killerBuiltBkb,
      // The shop's big items whose Valve data acts on the kind of damage this enemy did in the player's deaths, cheapest
      // first, each with what it does: every one, whatever the player's role. The model weighs them (cost, timing, this
      // hero's kit); no item is picked here. Null when the split of the damage is not known.
      items_acting_on_their_damage: acting,
      // Null, not [], when no item stood out: too few pro games of the pair, or none built clearly more often.
      pro_items_against_this_killer: pro.length ? pro.map((x) => {
        const liftRatio = Number.isFinite(x.rate) && Number.isFinite(x.base) && x.base > 0
          ? Math.round((x.rate / x.base) * 10) / 10
          : null;
        const activeMech = activeMechanicsFor(x.key);
        const allyBuilt = alliesAlreadyBuiltFor(x.key);
        return {
          ...itemEntry(x.key),
          share_of_pro_games_against_this_hero: x.rate,
          share_usually: x.base,
          lift_ratio: liftRatio,
          pro_games: x.n,
          ...(activeMech ? { active_mechanics: activeMech } : {}),
          ...(allyBuilt ? { allies_already_built: allyBuilt } : {}),
          ...attachActing(x.key),
        };
      }) : null,
      ...(tags.length ? { known_for: tags } : {}),
    };
  });

  const enemySeats = trace.heroes
    .map((h, idx) => ({ h, idx }))
    .filter(({ h }) => h.team !== seat.team);
  const missingEnemyInventories = Array.isArray(trace.items)
    ? enemySeats.filter(({ idx }) => !hasHeroInventory(idx)).map(({ h }) => h.key)
    : [];
  const enemyCoreBigItems = !Array.isArray(trace.items) || missingEnemyInventories.length > 0
    ? null
    : enemySeats
      .map(({ h: enemy }) => ({ enemy: enemy.key, items: theirBigItems(enemy.key) }))
      .filter((x) => x.items.length > 0);
  // Compact 5-enemy mechanics map (digit-free) covering ALL 5 enemies — including non-killers,
  // ally-save supports, backline cores, and 0-death games — so itemization and fight execution
  // weigh both defensive survival AND offensive win-condition counters.
  // Patch-scoped: within 1 major patch of the KB (`kbScope.usable`), every hero ability is filtered
  // strictly against the game release's snapshot (`pd.heroAllAbilityIds` / `pd.heroAbilities`) so no
  // newer-patch ability (e.g. 7.42 Zombie Bite or Lycan Pack Hunter on a 7.41f match) leaks in, while
  // unknown or >1-major-old patches stay `null` + explicit gap (`Unknown != false`).
  const enemyKitMechanicsRows = [];
  let enemyKitMissing = 0;
  if (kbScope.usable) {
    for (const e of enemies) {
      const kbH = getKbHero(e.key);
      const kbC = getKbCounters(e.key);
      if (!kbH?.hero) {
        enemyKitMissing += 1;
        continue;
      }
      const enemyHero = BY_SLUG.get(e.key);
      const relCtx = releaseAbilityContext(e.key);
      const abs = kbH.hero.abilities ?? [];
      const abByKey = new Map(abs.map((ab) => [ab.key, ab]));
      const shortAb = (abKey) => (abKey.startsWith(`${e.key}_`) ? abKey.slice(e.key.length + 1) : abKey);
      const grantTag = (ab) => (ab?.granted_by === 'shard' ? 'with_shard' : ab?.granted_by === 'scepter' ? 'with_scepter' : null);
      const fmtAb = (ab, tags = []) => {
        const g = grantTag(ab);
        const all = [...tags, ...(g ? [g] : [])];
        return all.length ? `${shortAb(ab.key)}(${all.join(',')})` : shortAb(ab.key);
      };
      const baseFirst = (list) => [...list.filter((ab) => !grantTag(ab)), ...list.filter((ab) => grantTag(ab))];
      const hardControlKeys = new Set(
        abs.filter((ab) => Array.isArray(ab.control_types) && ab.control_types.length > 0).map((ab) => ab.key),
      );
      const bkbPiercing = baseFirst(abs.filter((ab) => ab.pierces_bkb === true && !hardControlKeys.has(ab.key)))
        .map((ab) => fmtAb(ab));
      const hardControls = baseFirst(abs.filter((ab) => Array.isArray(ab.control_types) && ab.control_types.length > 0))
        .map((ab) => fmtAb(ab, [ab.control_types.join('/'), ...(ab.pierces_bkb === true ? ['bkb'] : [])]));
      const saves = baseFirst(abs.filter((ab) => Array.isArray(ab.save_defense_types) && ab.save_defense_types.length > 0))
        .map((ab) => fmtAb(ab, [ab.save_defense_types.join('/')]));
      const dispellableBuffs = Object.keys(wikiHeroDispellableSelfBuffs(e.key, ctx.wikiOpts)?.abilities ?? {})
        .filter((abKey) => {
          const abObj = abByKey.get(abKey);
          if (!abilityInRelease(abKey, abObj?.aliases, abObj?.innate, relCtx)) return false;
          const rel = releaseAbFor(abKey, abObj?.aliases, relCtx.releaseById);
          return rel?.dispel !== 'no';
        })
        .map((abKey) => fmtAb(abByKey.get(abKey) ?? { key: abKey }));
      const breakablePassives = baseFirst(abs.filter(
        (ab) => (ab.break_interaction === 'disabled' && !ab.innate) || (e.key === 'shredder' && ab.key === 'shredder_reactive_armor'),
      )).map((ab) => fmtAb(ab));
      const linkensLotus = baseFirst(abs.filter(
        (ab) => ab.linkens === 'blocked' || ab.linkens === 'primary_only' || ab.lotus === 'reflected' || ab.lotus === 'primary_only',
      )).map((ab) => fmtAb(ab)).slice(0, 3);
      const archetypes = [...(kbC?.threat_archetypes ?? [])]
        .sort((a, b) => archetypePriority(a.id) - archetypePriority(b.id))
        .slice(0, 3)
        .map((a) => a.id);
      const atk = attackOf(enemyHero?.id);
      enemyKitMechanicsRows.push({
        enemy: e.key,
        ...(atk ? { attack: atk.type } : {}),
        ...(bkbPiercing.length ? { bkb_piercing: bkbPiercing } : {}),
        ...(hardControls.length ? { hard_controls: hardControls } : {}),
        ...(saves.length ? { saves_and_defense: saves } : {}),
        ...(dispellableBuffs.length ? { dispellable_buffs: dispellableBuffs } : {}),
        ...(breakablePassives.length ? { breakable_passives: breakablePassives } : {}),
        ...(linkensLotus.length ? { linkens_lotus_targets: linkensLotus } : {}),
        ...(archetypes.length ? { counter_archetypes: archetypes } : {}),
      });
    }
  }
  const enemyKitMechanics = !kbScope.usable || (enemies.length > 0 && enemyKitMissing === enemies.length)
    ? null
    : enemyKitMechanicsRows;
  const enemyKitMechanicsGap = !enemies.length
    ? []
    : !kbTargetPatch
      ? [{ topic: 'enemy_kit_mechanics', reason: 'kb_mechanics_unavailable' }]
      : !kbScope.usable
        ? [{ topic: 'enemy_kit_mechanics', reason: kbScope.reason }]
        : enemyKitMechanics == null
          ? [{ topic: 'enemy_kit_mechanics', reason: 'kb_mechanics_unavailable' }]
          : kbScope.reason
            ? [{ topic: 'enemy_kit_mechanics', reason: kbScope.reason }]
            : [];
  const missingKillerBkb = answersToTopKillers.filter((k) => k.killer_built_bkb === null).map((k) => k.killer);
  const killersWithoutCounterArchetype = kbScope.usable && !ctx.wikiOpts
    ? answersToTopKillers.filter((k) => k.counter_mechanics === null).map((k) => k.killer)
    : [];

  // Player's own hero patch-scoped Scepter & Shard upgrades + pure factual intersections against the 5 enemies'
  // KB mechanics (e.g. Primal Beast Scepter applies Break -> matches enemy breakable passives; Shard adds ranged stun ->
  // matches enemy channeling threats). Facts only; never prescribes a build (#405).
  let myHeroKitUpgrades = null;
  if (kbScope.usable) {
    const myKb = getKbHero(slug);
    const myAbs = myKb?.hero?.abilities ?? [];
    const myAghs = typeof pd.aghsUpgrades === 'function' ? pd.aghsUpgrades(hero.id, lang) : null;
    const myAghsEn = typeof pd.aghsUpgrades === 'function' ? pd.aghsUpgrades(hero.id, 'en') : null;
    const enemyBreakables = (enemyKitMechanics ?? [])
      .filter((r) => Array.isArray(r.breakable_passives) && r.breakable_passives.length > 0)
      .map((r) => ({ enemy: r.enemy, passives: r.breakable_passives }));
    const enemyDispellables = (enemyKitMechanics ?? [])
      .filter((r) => Array.isArray(r.dispellable_buffs) && r.dispellable_buffs.length > 0)
      .map((r) => ({ enemy: r.enemy, buffs: r.dispellable_buffs }));
    const enemyChannelers = (enemyKitMechanics ?? [])
      .filter((r) => Array.isArray(r.counter_archetypes) && r.counter_archetypes.includes('channel_ult_piercing_bkb'))
      .map((r) => r.enemy);
    const upgradeFlags = (kind) => {
      const tag = kind === 'scepter' ? 'with_scepter' : 'with_shard';
      const flags = [];
      const matches = {};
      const appliesBreak = myAbs.some((ab) => ab.applies_break === tag || (ab.granted_by === kind && ab.applies_break));
      if (appliesBreak) {
        flags.push('applies_break');
        if (enemyBreakables.length) matches.enemy_breakable_passives = enemyBreakables;
      }
      const enEntries = Array.isArray(myAghsEn?.[kind]) ? myAghsEn[kind] : [];
      const dispelAbs = myAbs.filter((ab) => {
        const d = typeof ab.dispel_applied === 'string' ? ab.dispel_applied : '';
        if (!d || d.startsWith('bkb:')) return false;
        return d.includes(tag) || (ab.granted_by === kind && Boolean(d));
      });
      let appliesEnemyDispel = false;
      let appliesSelfOrAllyDispel = false;
      for (const ab of dispelAbs) {
        const abId = ab.key ?? ab.id ?? ab.ability ?? null;
        const enMatch = enEntries.find((e) => e && typeof e === 'object' && abId && e.ability === abId);
        const enText = typeof enMatch?.description === 'string' ? enMatch.description : '';
        const targetsEnemies = /\b(?:dispels?|purges?)\s+(?:nearby\s+)?enem|\bbasic\s+dispel\s+on\s+the\s+target\b/i.test(enText)
          && !/\b(?:allied\s+(?:unit|hero)|an\s+ally)\b/i.test(enText);
        if (targetsEnemies) appliesEnemyDispel = true;
        else appliesSelfOrAllyDispel = true;
      }
      if (appliesEnemyDispel) {
        flags.push('applies_enemy_dispel');
        if (enemyDispellables.length) matches.enemy_dispellable_buffs = enemyDispellables;
      }
      if (appliesSelfOrAllyDispel) {
        flags.push('applies_self_or_ally_dispel');
      }
      const grantsStun = myAbs.some((ab) => ab.granted_by === kind && Array.isArray(ab.control_types) && ab.control_types.includes('stun'));
      if (grantsStun) {
        flags.push('grants_stun');
        if (enemyChannelers.length) matches.enemy_channeling_threats = enemyChannelers;
      }
      const desc = Array.isArray(myAghs?.[kind]) && myAghs[kind].length ? myAghs[kind] : null;
      const summary = desc
        ? desc
          .map((entry) => {
            if (typeof entry === 'string') return entry.replace(/\s+/g, ' ').trim();
            if (!entry || typeof entry !== 'object') return '';
            const label = typeof entry.name === 'string' && entry.name.trim()
              ? entry.name.trim()
              : (typeof entry.ability === 'string' && entry.ability.trim() ? entry.ability.trim() : '');
            const body = typeof entry.description === 'string' && entry.description.trim()
              ? entry.description.trim()
              : '';
            const text = label && body ? `${label}: ${body}` : (body || label);
            return text.replace(/\s+/g, ' ').trim();
          })
          .filter(Boolean)
          .slice(0, 1)
          .map((s) => s.slice(0, 140))
        : [];
      if (!flags.length && !summary.length) return null;
      const itemKey = kind === 'scepter' ? 'ultimate_scepter' : 'aghanims_shard';
      return {
        item: itemKey,
        name: itemName(itemKey, lang),
        ...playerWhen(itemKey),
        ...(publicShareByItem?.has(itemKey) ? { hero_pos_public_share: publicShareByItem.get(itemKey) } : {}),
        ...(flags.length ? { mechanics: flags } : {}),
        ...(Object.keys(matches).length ? { matches_enemies: matches } : {}),
        ...(summary.length ? { summary } : {}),
      };
    };
    const scepter = upgradeFlags('scepter');
    const shard = upgradeFlags('shard');
    if (scepter || shard) {
      myHeroKitUpgrades = {
        ...(scepter ? { scepter } : {}),
        ...(shard ? { shard } : {}),
      };
    }
  }

  return {
    answersToTopKillers,
    allyAuraUtility,
    missingAllyInventories,
    enemyCoreBigItems,
    missingEnemyInventories,
    enemyKitMechanics,
    enemyKitMechanicsGap,
    missingKillerBkb,
    killersWithoutCounterArchetype,
    kitRelevantCounterWays,
    kitList0,
    alliesAlreadyBuiltFor,
    activeMechanicsFor,
    myHeroKitUpgrades,
  };
}
