/**
 * `build_check` tool: player build audit against death damage sources, top-killer answers,
 * pro/bracket baselines, and patch-scoped 5-enemy kit mechanics.
 */
import { consumedUpgradeTime, deathContext, itemTimeline } from '../../../packages/review-engine/src/trace/index.js';
import { uniqueUnit } from '../../../packages/review-engine/src/trace/tools/decisionSample.js';
import { ownerHeroOfName } from '../../../packages/review-engine/src/trace/query.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { classifyMatchType, gameModeOf } from '../scoreboard.js';
import { ALWAYS_KEY_ITEMS, KEY_ITEM_MIN_COST } from '../../data/reference/knowledge.js';
import { isBigItemIn, patchData, patchForGame } from '../patchData.js';
import { attachFactEnvelope } from '../review/factEnvelope.js';
import { MIN_FEW_GAMES, proItemsFor } from '../proItems.js';
import { ITEM_VS_SOURCE } from '../../data/reference/matchups.js';
import { BRACKET_LABEL } from '../../data/reference/matchupsRank.js';
import { ROLE_GROUP_LABEL, allBracketsItemsFor, bracketItemsFor } from '../../data/reference/bracketItems.js';
import { briefItemImpact, itemImpact } from '../itemImpact.js';
import { kbMeta, kbPatchCompatibility } from '../../data/kb/query.js';
import {
  BY_SLUG,
  GAP,
  OBSERVED,
  STOPPING_WAYS,
  curatedTraits,
  dataPatch,
  economyOf,
  goldOnTop,
  itemFacts,
  itemName,
  myHeroFacts,
  patchGap,
  purposesOf,
  r2,
  roleOf,
  slugOf,
} from './observedEffects.js';
import { buildKillerAnalysis } from './killerAnswers.js';
import { playerItemTimes, playerWhenOf, scepterAtEndOf, shardAtEndOf } from './playerItems.js';

export function buildCheck(trace, args = {}, ctx = {}) {
  const slug = slugOf(args.hero);
  const seatIndex = trace.heroes.findIndex((h) => h.key === slug);
  const seat = seatIndex >= 0 ? trace.heroes[seatIndex] : null;
  const hero = BY_SLUG.get(slug);
  if (!seat || !hero) return { error: 'unknown_hero', heroes: trace.heroes.map((h) => h.key) };
  const briefMode = args.detail === 'brief';
  const lang = normalizeUiLang(ctx.lang);
  const enemies = trace.heroes.filter((h) => h.team !== seat.team);
  let requestedKiller = null;
  if (args.killer != null) {
    requestedKiller = slugOf(args.killer);
    if (!enemies.some((e) => e.key === requestedKiller)) {
      return { error: 'unknown_enemy_hero', killer: args.killer, enemies: enemies.map((e) => e.key) };
    }
  }
  const role = roleOf(ctx.match, hero, trace, slug);
  const economy = economyOf(trace, seatIndex, hero, ctx.match);
  // Prices, recipes and what an item does, as they were in this game's patch.
  const pd = patchForGame(trace.match_id, ctx.match);
  const kbTargetPatch = kbMeta(ctx.kbOpts)?.target_patch ?? null;
  const kbScope = kbPatchCompatibility(pd, kbTargetPatch);
  const kbSnap = kbScope.usable && kbTargetPatch ? patchData(kbTargetPatch) : null;
  const kbSnapItems = kbSnap?.items ?? null;
  const big = (k) => isBigItemIn(pd, k, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS });

  // Where the damage in the deaths came from: the death tool's own shares, regrouped by enemy.
  // Every source, not the six largest the death tool shows: the two sums below are over all of it.
  const deaths = Array.isArray(trace.deaths) ? deathContext(trace, { hero: slug, all_damage_sources: true }) : { error: 'no_deaths_in_trace' };
  const hasDamageData = !deaths.error && deaths.damage_in_death_windows != null && deaths.damage_in_death_windows_total != null;
  const rawKills = deaths.error ? {} : deaths.killed_by ?? {};
  // Credit owned enemy summons/wards (e.g. Lone Druid Spirit Bear, Witch Doctor Death Ward) to their owning enemy hero
  // while keeping illusions separate in by_illusion_copy (ownerHeroOfName returns null for illusions).
  const enemyKeySet = new Set(enemies.map((e) => e.key));
  const ownerEnemyKeyOfUnit = (unitKey) => {
    if (enemyKeySet.has(unitKey)) return unitKey;
    if (!Array.isArray(trace.names)) return null;
    const idx = trace.names.indexOf(`npc_dota_${unitKey}`);
    if (idx < 0) return null;
    const own = ownerHeroOfName(trace, idx);
    if (!own) return null;
    const ownerKey = trace.heroes[own.hero]?.key;
    return enemyKeySet.has(ownerKey) ? ownerKey : null;
  };
  const kills = {};
  for (const [k, cnt] of Object.entries(rawKills)) {
    const targetKey = ownerEnemyKeyOfUnit(k) ?? k;
    kills[targetKey] = (kills[targetKey] ?? 0) + cnt;
  }
  // Summed from the amounts, not from the rounded shares, and over the enemy heroes (plus owned summons) only:
  // a tower's or a creep's damage is in the total but in neither sum.
  const amounts = hasDamageData ? deaths.damage_in_death_windows : {};
  const total = hasDamageData ? deaths.damage_in_death_windows_total : 0;
  const attackAmtByEnemy = new Map();
  const spellAmtByEnemy = new Map();
  for (const [k, amt] of Object.entries(amounts)) {
    if (!(amt > 0)) continue;
    const m = k.match(/^([^:]+): (attacks|abilities and items)$/);
    if (!m) continue;
    const ownerKey = ownerEnemyKeyOfUnit(m[1]);
    if (!ownerKey) continue;
    if (m[2] === 'attacks') attackAmtByEnemy.set(ownerKey, (attackAmtByEnemy.get(ownerKey) ?? 0) + amt);
    else spellAmtByEnemy.set(ownerKey, (spellAmtByEnemy.get(ownerKey) ?? 0) + amt);
  }
  const fromAttacks = total ? r2(enemies.reduce((a, e) => a + (attackAmtByEnemy.get(e.key) ?? 0), 0) / total) : 0;
  const fromSpells = total ? r2(enemies.reduce((a, e) => a + (spellAmtByEnemy.get(e.key) ?? 0), 0) / total) : 0;
  const enemyShare = (map, key) => (total && map.has(key) ? r2(map.get(key) / total) : 0);
  const byEnemy = enemies.map((e) => ({
    enemy: e.key, kills_of_me: kills[e.key] ?? 0,
    share_from_their_attacks: enemyShare(attackAmtByEnemy, e.key),
    share_from_their_abilities_and_items: enemyShare(spellAmtByEnemy, e.key),
    ...(curatedTraits(e.key).length ? { known_for: curatedTraits(e.key) } : {}),
  })).filter((e) => e.kills_of_me || e.share_from_their_attacks || e.share_from_their_abilities_and_items)
    .sort((a, b) => (b.share_from_their_attacks + b.share_from_their_abilities_and_items) - (a.share_from_their_attacks + a.share_from_their_abilities_and_items));
  // Illusions in the trace name only the copied hero (`illusion:<hero>`), never the controller
  // (e.g. Shadow Demon Disruption, Dark Seer Wall of Replica, Grimstroke Dark Portrait can copy any hero).
  // Preserve copied-unit identity separately from controller ownership rather than attributing it to the copied hero.
  const illusionMap = new Map();
  for (const [k, amt] of Object.entries(amounts)) {
    const m = k.match(/^illusion:([^:]+): (attacks|abilities and items)$/);
    if (!m || !(amt > 0)) continue;
    const [, copiedHero, kind] = m;
    const row = illusionMap.get(copiedHero) ?? { copied_hero: copiedHero, attacks: 0, abilities: 0 };
    if (kind === 'attacks') row.attacks += amt;
    else row.abilities += amt;
    illusionMap.set(copiedHero, row);
  }
  const byIllusionCopy = [...illusionMap.values()]
    .map((x) => ({
      copied_hero: x.copied_hero,
      share_from_attacks: total ? r2(x.attacks / total) : 0,
      share_from_abilities_and_items: total ? r2(x.abilities / total) : 0,
    }))
    .sort((a, b) => (b.share_from_attacks + b.share_from_abilities_and_items) - (a.share_from_attacks + a.share_from_abilities_and_items));
  const fromIllusions = total
    ? r2([...illusionMap.values()].reduce((s, x) => s + x.attacks + x.abilities, 0) / total)
    : 0;

  // The player's big items in the order they were first held, each with purchase vs delivery timing and what the data says it is for.
  const myAghs = typeof pd.aghsUpgrades === 'function' ? pd.aghsUpgrades(hero.id, lang) : null;
  const heroAghsNote = (key) => {
    if ((key === 'ultimate_scepter' || key === 'ultimate_scepter_2') && myAghs?.scepter?.length) return { for_this_hero: myAghs.scepter };
    if (key === 'aghanims_shard' && myAghs?.shard?.length) return { for_this_hero: myAghs.shard };
    return {};
  };
  const timelineRes = itemTimeline(trace, { hero: slug }, { ...ctx, perspective: slug, patchItems: pd.items });
  const timeline = timelineRes.items ?? [];
  // When the player got each item: held in a slot, or — for an upgrade used up on pickup — bought (#707, #713).
  const playerItems = playerItemTimes(timelineRes, {
    shardAtEnd: shardAtEndOf(ctx.match, hero.id),
    scepterAtEnd: scepterAtEndOf(ctx.match, hero.id),
  });
  const { firstHeld } = playerItems;
  // Count actual deaths strictly before a usable slot, not before the shop
  // order. Reconcile each killer independently. A summon attributed to its
  // owner, multiple bodies or an exact tie can make that split unknowable.
  const direct = new Map();
  if (!deaths.error && Array.isArray(deaths.deaths) && deaths.deaths_total === deaths.deaths.length &&
      uniqueUnit(trace, seatIndex)) {
    for (const foe of enemies) {
      if (!kills[foe.key] || !uniqueUnit(trace, trace.heroes.indexOf(foe))) continue;
      const rows = deaths.deaths.filter(d => d.killer_kind === 'enemy_hero' && d.killer === foe.key);
      if (rows.length === kills[foe.key] && rows.every(d => Number.isFinite(d.t))) direct.set(foe.key, rows);
    }
  }
  const beforeHeld = (t) => {
    if (!Number.isFinite(t) || !direct.size) return {};
    const counts = [...direct].flatMap(([killer, rows]) => rows.some(d => d.t === t) ? []
      : [[killer, rows.filter(d => d.t < t).length]]);
    return counts.length ? { killed_by_before_first_held: Object.fromEntries(counts) } : {};
  };
  const heldBig = timeline.filter((i) => big(i.item))
    // No ref of their own: cost, purpose and Valve's text are this record's, cited as build:<hero>.
    .map((i) => ({
      _t: i.first_held.t,
      item: i.item,
      name: itemName(i.item, lang),
      first_held: i.first_held.clock,
      ...beforeHeld(i.first_held.t),
      first_purchased: i.first_purchased?.clock ?? null,
      ...(i.delivery_delay_seconds != null && i.delivery_delay_seconds > 0 ? { delivery_delay_seconds: i.delivery_delay_seconds } : {}),
      ...(i.delivery_delay_seconds != null && i.delivery_delay_seconds > 0
        ? {
          my_team_courier_deaths_during_delivery: i.my_team_courier_deaths_during_delivery == null
            ? null
            : i.my_team_courier_deaths_during_delivery.map(({ clock, killed_by }) => ({ clock, killed_by })),
        }
        : {}),
      ...itemFacts(i.item, pd.items),
      ...heroAghsNote(i.item),
      built_for: purposesOf(i.item, pd.items, pd.id),
    }));
  const heldBigKeys = new Set(heldBig.map((i) => i.item));
  const consumedBig = (Array.isArray(timelineRes.consumed_upgrades) ? timelineRes.consumed_upgrades : [])
    .filter((c) => big(c.item) && !heldBigKeys.has(c.item))
    .map((c) => {
      const at = consumedUpgradeTime(c);
      if (!at) return null;
      return {
        _t: at.t,
        item: c.item,
        name: itemName(c.item, lang),
        consumed_on_pickup: true,
        ...(c.first_purchased ? { first_purchased: c.first_purchased.clock } : {}),
        ...(c.granted_by_tormentor ? { granted_by_tormentor: c.granted_by_tormentor.clock } : {}),
        ...(c.first_held ? { first_held: c.first_held.clock } : {}),
        ...(c.in_stash_at_end ? { in_stash_at_end: true } : {}),
        ...itemFacts(c.item, pd.items),
        ...heroAghsNote(c.item),
        built_for: purposesOf(c.item, pd.items, pd.id),
      };
    })
    .filter(Boolean);
  const mine = [...heldBig, ...consumedBig]
    .sort((a, b) => a._t - b._t)
    .map(({ _t: _, ...rest }) => rest);
  // An item built from a big item the player already held (Blink Dagger into Arcane Blink) cost only the rest:
  // the part is not paid for twice. Also attach deterministic economic opportunity-cost fields when GPM / 20m gold
  // are known (omitted when unknown, never 0) so the model can cite exact counterfactual farm time.
  const onTop = goldOnTop(mine.map((i) => i.item), pd.items);
  const myGpm = Number.isFinite(economy?.gold_per_min) && economy.gold_per_min > 0 ? economy.gold_per_min : null;
  const myGold20 = Number.isFinite(economy?.gold_at_20_00) && economy.gold_at_20_00 > 0 ? economy.gold_at_20_00 : null;
  const isFreeGrant = (i) => Boolean(i.granted_by_tormentor && !i.first_purchased);
  mine.forEach((i, n) => {
    // A Tormentor-granted Shard without a shop purchase cost 0 gold: keep it in the acquisition timeline,
    // but never feed its shop price into spending or farm-minute opportunity-cost fields.
    if (isFreeGrant(i)) return;
    if (onTop[n] != null) i.gold_on_top_of_items_already_held = onTop[n];
    if (myGpm != null && Number.isFinite(i.cost) && i.cost > 0) {
      i.gold_cost_in_farm_minutes = Number((i.cost / myGpm).toFixed(1));
    }
    if (myGold20 != null && Number.isFinite(i.cost) && i.cost > 0) {
      i.share_of_20m_gold_pct = Number(((i.cost / myGold20) * 100).toFixed(1));
    }
  });
  const goldBy = {};
  for (const i of mine) {
    if (isFreeGrant(i)) continue;
    for (const p of (i.built_for.length ? i.built_for : ['not_classified'])) {
      goldBy[p] ??= { gold: 0, items: [], first_at: i.first_held ?? i.first_purchased ?? i.granted_by_tormentor ?? null };
      goldBy[p].gold += i.gold_on_top_of_items_already_held ?? i.cost ?? 0;
      goldBy[p].items.push(i.name);
    }
  }


  // Look up STRATZ public mid-game items early so both `build_check` and `killerAnswers` can show each
  // candidate item's real pick share on this hero × position. When rank bracket is unknown (anonymous match),
  // keep `most_built_in_this_bracket: null` + its gap and additionally attach `public_items_all_brackets`.
  const pub = bracketItemsFor(hero.id, { bracket: role.bracket, pos: role.pos, kind: role.kind, hasMatch: Boolean(ctx.match) }, pd, ctx.bracketData);
  const allBracketsPub = !pub.result
    ? allBracketsItemsFor(hero.id, { pos: role.pos, kind: role.kind }, pd, ctx.bracketData)
    : { result: null, gaps: [] };
  const publicShareByItem = new Map(
    ((pub.result ?? allBracketsPub.result)?.items ?? []).map((x) => [x.item, x.share_of_public_games]),
  );

  const {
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
  } = buildKillerAnalysis({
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
    playerItems,
    publicShareByItem,
  });

  // The hero's most-built professional items, next to when the player had them, and when the gap closers arrived.
  // From pro games of this game's own release (never a later one). A patch days old with only a handful of games of the
  // hero: the patch before, said so — what pros built then is not what they build now, so it is not the first advice.
  const sample = proItemsFor(hero.id, pd);
  const fromBefore = Boolean(sample?.few_games && sample.games < MIN_FEW_GAMES);
  const row = fromBefore ? sample.before_this_patch ?? null : sample;
  // Items that did not exist in this game's patch are not offered as what pros build.
  const hadBy2459 = (k) => {
    const v = playerItems.hadBy(k, 1500);
    return typeof v === 'boolean' ? { player_had_it_by_24_59: v } : {};
  };
  const core = row ? row.items.filter(([k]) => pd.has(k)).slice(0, 3).map(([k, n]) => ({ item: k, name: itemName(k, lang), share_of_pro_games_with_it_by_24_59: r2(n / row.games), ...playerItems.when(k), ...hadBy2459(k), built_for: purposesOf(k, pd.items, pd.id) })) : [];
  const formatPublicRow = (res, includeAllBracketsScope = false) => ({
    bracket: res.bracket,
    ...(includeAllBracketsScope ? { scope: res.scope, brackets: res.brackets } : { bracket_name: BRACKET_LABEL[res.bracket]?.[lang] ?? BRACKET_LABEL[res.bracket]?.en ?? res.bracket }),
    role: res.role_group,
    role_name: ROLE_GROUP_LABEL[res.role_group]?.[lang] ?? ROLE_GROUP_LABEL[res.role_group]?.en ?? res.role_group,
    ...(res.position != null ? { position: res.position } : {}),
    public_games: res.public_games,
    patch: res.patch,
    weeks: res.weeks,
    ...(res.from_another_patch ? { from_another_patch: true } : {}),
    window: res.window,
    source: 'STRATZ',
    items: res.items.slice(0, 6).map((x) => ({
      item: x.item,
      name: itemName(x.item, lang),
      share_of_public_games_with_it_by_24_59: x.share_of_public_games,
      win_rate: x.win_rate,
      ...(x.median_minute != null ? { median_minute: x.median_minute } : {}),
      ...(Array.isArray(x.median_minute_range) ? { median_minute_range: x.median_minute_range } : {}),
      ...playerItems.when(x.item),
      ...hadBy2459(x.item),
      built_for: purposesOf(x.item, pd.items, pd.id),
    })),
  });
  const bracketCore = pub.result ? formatPublicRow(pub.result, false) : null;
  const allBracketsCore = !bracketCore && allBracketsPub.result ? formatPublicRow(allBracketsPub.result, true) : null;
  const heldFor = (...purposes) => mine
    .filter((i) => !i.in_stash_at_end && (i.first_held != null || i.granted_by_tormentor != null) && i.built_for.some((p) => purposes.includes(p)))
    .map((i) => ({
      item: i.item,
      name: i.name,
      ...(i.first_held != null ? { first_held: i.first_held } : {}),
      ...(i.consumed_on_pickup ? { consumed_on_pickup: true, ...(i.first_purchased ? { first_purchased: i.first_purchased } : {}), ...(i.granted_by_tormentor ? { granted_by_tormentor: i.granted_by_tormentor } : {}) } : {}),
      matched_purposes: i.built_for.filter((p) => purposes.includes(p)),
    }));
  const gapOf = (key) => (itemTimeline(trace, { hero: key }).items ?? []).filter((i) => GAP.has(i.item)).sort((a, b) => a.first_held.t - b.first_held.t)[0] ?? null;
  const myGap = gapOf(slug);
  const theirGaps = enemies.map((e) => ({ e, g: gapOf(e.key) })).filter((x) => x.g).sort((a, b) => a.g.first_held.t - b.g.first_held.t)
    .map(({ e, g }) => ({ enemy: e.key, item: g.item, name: itemName(g.item, lang), first_held: g.first_held.clock, ...(myGap ? { before_my_first_gap_closer: g.first_held.t < myGap.first_held.t } : {}) }));


  // The brief carries the replay's facts and Valve's, not the site's purpose labels: built_for, the gold per purpose and
  // the items held per purpose sorted damage kinds onto stats ("attack damage or armor"), and reviews of 9091400302
  // repeated it as "attacks → buy armor" against Ursa, whose kills the brief shows Halberd and Eul's outlasting. They
  // stay in mode "killer_detail".
  const mineOut = briefMode
    ? mine.map(({ gives: _g, does: _d, built_for: _b, for_this_hero, my_team_courier_deaths_during_delivery, ...rest }) => ({
      ...rest,
      ...(my_team_courier_deaths_during_delivery === null || (Array.isArray(my_team_courier_deaths_during_delivery) && my_team_courier_deaths_during_delivery.length > 0)
        ? { my_team_courier_deaths_during_delivery }
        : {}),
      ...(!myHeroKitUpgrades && for_this_hero ? { for_this_hero } : {}),
    }))
    : mine;
  const trimBriefProse = (text, maxChars) => {
    if (typeof text !== 'string') return text;
    const clean = text.replace(/\s+/g, ' ').trim();
    if (clean.length <= maxChars) return clean;
    const cut = clean.slice(0, maxChars - 1);
    const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '), cut.lastIndexOf(' '));
    return `${(stop >= Math.floor(maxChars * 0.6) ? cut.slice(0, stop) : cut).trimEnd()}…`;
  };
  const seenBriefMechanics = new Set();
  const takeBriefMechanics = (itemKey, mech, allow = true) => {
    if (!allow || !mech || seenBriefMechanics.has(itemKey)) return null;
    seenBriefMechanics.add(itemKey);
    return mech;
  };
  const MAX_BRIEF_KILLER_ABILITIES = 6;
  const MAX_BRIEF_STOP_IT = 10;
  const MAX_BRIEF_KIT_COUNTERS = 8;
  const MAX_BRIEF_REPOSITION = 2;
  const pickBriefAbilities = (abs, castsMap) => {
    if (!Array.isArray(abs)) return { list: abs ?? null, omitted: 0 };
    if (abs.length <= MAX_BRIEF_KILLER_ABILITIES) return { list: abs, omitted: 0 };
    const castNames = new Set(Object.keys(castsMap ?? {}).filter((k) => k !== 'of_kills'));
    const score = (a) => {
      let s = 0;
      if (castNames.has(a.name) || castNames.has(a.ability)) s += 10;
      if (a.ultimate) s += 5;
      if (a.cast === 'Passive' || (Array.isArray(a.cast) && a.cast.includes('Passive'))) s += 4;
      if (Array.isArray(a.control_types) && a.control_types.length) s += 3;
      if (Array.isArray(a.save_defense_types) && a.save_defense_types.length) s += 3;
      if (a.goes_through_spell_immunity) s += 2;
      if (a.granted_by) s -= 2;
      return s;
    };
    const picked = abs
      .map((a, idx) => ({ a, idx, s: score(a) }))
      .sort((x, y) => y.s - x.s || x.idx - y.idx)
      .slice(0, MAX_BRIEF_KILLER_ABILITIES)
      .sort((x, y) => x.idx - y.idx)
      .map((x) => x.a);
    return { list: picked, omitted: abs.length - picked.length };
  };
  const pickBriefStopIt = (items) => {
    if (!Array.isArray(items) || items.length <= MAX_BRIEF_STOP_IT) return { list: items ?? [], omitted: 0 };
    const picked = [];
    const seen = new Set();
    const coveredWays = new Set();
    const take = (it) => {
      if (seen.has(it.item)) return;
      seen.add(it.item);
      picked.push(it);
      for (const w of it.how ?? []) coveredWays.add(w);
    };
    for (const it of items) if (it.player_first_held != null) take(it);
    for (const it of items) if ((it.how ?? []).includes('removes_their_buffs')) take(it);
    for (const it of items) if ((it.how ?? []).some((w) => !coveredWays.has(w))) take(it);
    for (const it of items) {
      if (picked.length >= MAX_BRIEF_STOP_IT) break;
      take(it);
    }
    picked.sort((a, b) => (a.cost ?? 0) - (b.cost ?? 0) || a.item.localeCompare(b.item));
    return { list: picked, omitted: items.length - picked.length };
  };
  const answersOut = deaths.error
    ? null
    : briefMode
      ? answersToTopKillers.map((k) => {
        const proItems = (() => {
          if (!k.pro_items_against_this_killer) return null;
          const stopIds = new Set((k.items_acting_on_their_damage?.stop_it ?? []).map((x) => x.item));
          return k.pro_items_against_this_killer.map((proRow) => {
            const {
              item, name, cost, estimated_minutes_of_my_farm, share_of_pro_games_against_this_hero, share_usually, lift_ratio, pro_games,
              active_mechanics, allies_already_built,
              how, lasts_seconds, their_kills_that_took_no_longer, of_their_kills_timed,
              applies_dispel, dispel_lands_on, their_effects_it_removes, dispellable_enemy_buffs,
            } = proRow;
            const briefMech = takeBriefMechanics(item, active_mechanics, true);
            return {
              item, name, cost, ...(estimated_minutes_of_my_farm != null ? { farm_min: estimated_minutes_of_my_farm } : {}), share_of_pro_games_against_this_hero, share_usually, lift_ratio, pro_games, ...playerWhenOf(proRow),
              ...(briefMech ? { active_mechanics: briefMech } : {}),
              ...(allies_already_built ? { allies_already_built } : {}),
              ...(Array.isArray(how) ? { how: stopIds.has(item) ? how.filter((w) => STOPPING_WAYS.has(w) || w === 'applies_a_dispel') : how } : {}),
              ...(lasts_seconds != null ? {
                lasts_seconds,
                ...(their_kills_that_took_no_longer != null ? { their_kills_that_took_no_longer } : {}),
                ...(of_their_kills_timed != null ? { of_their_kills_timed } : {}),
              } : {}),
              ...(applies_dispel ? {
                applies_dispel, dispel_lands_on, their_effects_it_removes,
                ...(dispel_lands_on === 'an_enemy_target' && dispellable_enemy_buffs !== undefined ? { dispellable_enemy_buffs } : {}),
              } : {}),
            };
          });
        })();
        return {
        killer: k.killer,
        kills_of_me: k.kills_of_me,
        share_from_their_attacks: k.share_from_their_attacks,
        share_from_their_abilities_and_items: k.share_from_their_abilities_and_items,
        ability_damage_type: k.ability_damage_type ?? null,
        ability_damage_split: k.ability_damage_split ?? null,
        their_attack: k.their_attack,
        their_casts_in_their_kills: k.their_casts_in_their_kills,
        their_big_items: k.their_big_items,
        killer_built_bkb: k.killer_built_bkb,
        ...(() => {
          const { list: briefAbs, omitted } = pickBriefAbilities(k.their_abilities, k.their_casts_in_their_kills);
          return {
            // What makes this enemy's damage, in Valve's words (a passive that stacks on their attacks, a buff that adds
            // attack speed): without it the brief read "physical attacks" as "buy armor" (9091400302, Ursa's Fury Swipes).
            their_abilities: Array.isArray(briefAbs)
              // Numbers as one line each ("DAMAGE PER ATTACK 12/20/28/36": one value per level, or one for all), those
              // against heroes (not Roshan's or creeps'); the detail has them all with Valve's keys.
              ? briefAbs.map(({ ability, name, ultimate, granted_by, damage_type, goes_through_spell_immunity, cast, dispelled_by, control_types, save_defense_types, valve_text, values }) => ({
                ability,
                name,
                ...(ultimate ? { ultimate } : {}),
                ...(granted_by ? { granted_by } : {}),
                ...(damage_type ? { damage_type } : {}),
                ...(typeof goes_through_spell_immunity === 'boolean' ? { goes_through_spell_immunity } : {}),
                cast,
                dispelled_by,
                ...(control_types ? { control_types } : {}),
                ...(save_defense_types ? { save_defense_types } : {}),
                valve_text,
                ...(values ? { values: values.filter((v) => !/roshan|creep/i.test(v.key)).map((v) => `${v.label ?? v.key} ${Array.isArray(v.value) ? v.value.join('/') : v.value}`) } : {}),
              }))
              : briefAbs ?? null,
            ...(omitted > 0 ? { abilities_omitted_in_brief: omitted } : {}),
          };
        })(),
        // Death by death, how their kills of the player went (the run of damage, its length, health when it began,
        // their attack damage each second): what an item's lasts_seconds is set against.
        // Their casts before each kill are counted in their_casts_in_their_kills; killer_detail lists them per death.
        how_they_killed_me: Array.isArray(k.how_they_killed_me) ? k.how_they_killed_me.map(({ their_casts_in_the_15s_before: _c, ...run }) => run) : k.how_they_killed_me ?? null,
        stop_it_items: k.items_acting_on_their_damage
          ? (() => {
            const { list: stopList, omitted } = pickBriefStopIt(k.items_acting_on_their_damage.stop_it);
            return {
              against_their: k.items_acting_on_their_damage.against_their,
              ...(k.items_acting_on_their_damage.ability_damage_type ? { ability_damage_type: k.items_acting_on_their_damage.ability_damage_type } : {}),
              // lasts_seconds against how long their kills took: stopping the damage for longer than a kill takes.
              // `how` here is how each stops them (not stats like armor or evasion, which stay in killer_detail).
              items: stopList.map(({ item, name, cost, estimated_minutes_of_my_farm, how, active_mechanics, allies_already_built, player_first_held, lasts_seconds, their_kills_that_took_no_longer, of_their_kills_timed, applies_dispel, dispel_lands_on, their_effects_it_removes, dispellable_enemy_buffs }, idx) => {
                const briefMech = takeBriefMechanics(item, active_mechanics, idx < 2 || player_first_held != null);
                return {
                  item, name, cost, ...(estimated_minutes_of_my_farm != null ? { farm_min: estimated_minutes_of_my_farm } : {}), how: how.filter((w) => STOPPING_WAYS.has(w) || w === 'applies_a_dispel'), ...(player_first_held != null ? { player_first_held } : {}),
                  ...(briefMech ? { active_mechanics: briefMech } : {}),
                  ...(allies_already_built ? { allies_already_built } : {}),
                  ...(lasts_seconds != null ? { lasts_seconds, their_kills_that_took_no_longer, of_their_kills_timed } : {}),
                  ...(applies_dispel ? {
                    applies_dispel, dispel_lands_on, their_effects_it_removes,
                    ...(dispel_lands_on === 'an_enemy_target' && dispellable_enemy_buffs !== undefined ? { dispellable_enemy_buffs } : {}),
                  } : {}),
                };
              }),
              ...(omitted > 0 ? { omitted_in_brief: omitted } : {}),
            };
          })()
          : null,
        ...(() => {
          const acting = k.items_acting_on_their_damage;
          if (!acting || !Array.isArray(acting.other_answers) || !acting.other_answers.length) return {};
          const { activeWays, wantsBasicSelfDispel, wantsStrongSelfDispel } = kitRelevantCounterWays(k.killer, acting.against_their, kitList0(k.killer), k.their_big_items);
          const itemMatchesSelfDispel = (i) => (
            i.item !== 'satanic'
            && i.how.includes('applies_a_dispel')
            && i.dispel_lands_on === 'self_or_allies'
            && (
              (i.applies_dispel === 'strong' && (wantsStrongSelfDispel || wantsBasicSelfDispel))
              || (i.applies_dispel === 'basic' && wantsBasicSelfDispel)
            )
          );
          const matched = acting.other_answers
            .filter((i) => Array.isArray(i.how) && (
              i.how.some((w) => activeWays.has(w))
              || itemMatchesSelfDispel(i)
            ))
            .map((i) => {
              const { item, name, cost, how, player_first_held } = i;
              const dispelRelevant = itemMatchesSelfDispel(i);
              const allyBuilt = alliesAlreadyBuiltFor(item);
              return {
                item,
                name,
                cost,
                ...(economy?.gold_per_min > 0 && cost > 0 ? { farm_min: Math.round((cost / economy.gold_per_min) * 10) / 10 } : {}),
                how: how.filter((w) => activeWays.has(w) || (w === 'applies_a_dispel' && dispelRelevant)),
                ...(allyBuilt ? { allies_already_built: allyBuilt } : {}),
                ...(player_first_held != null ? { player_first_held } : {}),
              };
            });
          // Select up to 8 distinct high-signal kit counters: keep every held item + cheapest universal item per counter way
          // first (preferring universal Break like Silver Edge over spell-gated Khanda), then fill remaining slots by cost.
          const picked = [];
          const pickedSet = new Set();
          const coveredWays = new Set();
          const take = (it) => {
            if (pickedSet.has(it.item)) return;
            pickedSet.add(it.item);
            picked.push(it);
            for (const w of it.how) coveredWays.add(w);
          };
          const isPassiveMagicResOnly = (it) => it.how.length === 1 && it.how[0] === 'magic_resistance';
          const universalFirst = [...matched].sort((a, b) => (
            Number(isPassiveMagicResOnly(a)) - Number(isPassiveMagicResOnly(b))
            || Number(a.item === 'angels_demise') - Number(b.item === 'angels_demise')
            || a.cost - b.cost
          ));
          for (const it of universalFirst) if (it.player_first_held != null) take(it);
          for (const it of universalFirst) if (it.how.some((w) => !coveredWays.has(w))) take(it);
          for (const it of universalFirst) {
            if (picked.length >= MAX_BRIEF_KIT_COUNTERS) break;
            take(it);
          }
          picked.sort((a, b) => a.cost - b.cost || a.item.localeCompare(b.item));
          const compactPicked = picked.map((it, idx) => {
            const briefMech = takeBriefMechanics(it.item, activeMechanicsFor(it.item), idx < 1);
            return briefMech ? { ...it, active_mechanics: briefMech } : it;
          });
          return compactPicked.length ? { kit_counter_items: compactPicked } : {};
        })(),
        ...(() => {
          const repos = (k.items_acting_on_their_damage?.other_answers ?? [])
            .filter((x) => Array.isArray(x.how) && x.how.includes('moves_a_unit'))
            .slice(0, MAX_BRIEF_REPOSITION)
            .map(({ item, name, cost, player_first_held }, idx) => {
              const briefMech = takeBriefMechanics(item, activeMechanicsFor(item), idx < 1 || player_first_held != null);
              const allyBuilt = alliesAlreadyBuiltFor(item);
              return {
                item, name, cost,
                ...(economy?.gold_per_min > 0 && cost > 0 ? { farm_min: Math.round((cost / economy.gold_per_min) * 10) / 10 } : {}),
                ...(briefMech ? { active_mechanics: briefMech } : {}),
                ...(allyBuilt ? { allies_already_built: allyBuilt } : {}),
                player_first_held,
              };
            });
          return repos.length ? { reposition_items: repos } : {};
        })(),
        pro_items_against_this_killer: proItems,
        counter_mechanics: k.counter_mechanics ? (() => {
          const seenCmItems = new Set();
          return k.counter_mechanics.map((cm) => ({
            ...cm,
            ...(typeof cm.why === 'string' ? { why: trimBriefProse(cm.why, 120) } : {}),
            ...(Array.isArray(cm.recommended_items) ? {
              recommended_items: (() => {
                const kept = [];
                for (const it of cm.recommended_items) {
                  if (kept.length >= 3) break;
                  if (it && typeof it === 'object' && typeof it.item === 'string') {
                    if (seenCmItems.has(it.item)) continue;
                    seenCmItems.add(it.item);
                    const { active_mechanics: _am, ...rest } = it;
                    kept.push(rest);
                  } else {
                    kept.push(it);
                  }
                }
                return kept;
              })(),
            } : {}),
          }));
        })() : null,
        detail_available: true,
        };
      })
      : answersToTopKillers;
  const activeItemImpact = briefItemImpact(itemImpact(trace, { hero: slug }, { match: ctx.match, lang, patchData: pd, wikiOpts: ctx.wikiOpts }));
  const briefNote = 'Brief build summary (#512). enemy_kit_mechanics covers all 5 enemies. Per top killer: ability_damage_type & ability_damage_split (unknown = unflagged/item damage), their_abilities, how_they_killed_me, killer_built_bkb, counter_mechanics (null when KB has no archetype for that hero), stop_it_items, kit_counter_items, reposition_items, pro_items_against_this_killer (lift_ratio, active_mechanics, allies_already_built). Full: mode="killer_detail".';

  const isTurbo = gameModeOf(ctx.match).is_turbo === true;
  const mt = classifyMatchType(ctx.match);
  const nonStandardMode = !isTurbo && mt.standard_benchmarks_apply === false;

  return attachFactEnvelope({
    ref: requestedKiller ? `build:${slug}:${requestedKiller}` : `build:${slug}`, hero: slug, ...(briefMode ? { detail: 'brief' } : {}), ...(requestedKiller ? { killer_filter: requestedKiller } : {}), ...(isTurbo ? { is_turbo: true } : {}), ...(nonStandardMode ? { match_type: mt.match_type } : {}), ...dataPatch(pd),
    ...(role.kind ? { my_role: role.kind } : {}), ...(role.pos != null ? { my_position: role.pos } : {}), ...(role.source ? { role_source: role.source } : {}), ...(role.archetype ? { played_as: role.archetype } : {}),
    my_economy: economy,
    // What the player's own hero brings to an item choice: its primary attribute and attack (OpenDota's constants), and
    // how often a death came with one of its spells off cooldown but short of mana (death_context's
    // off_cooldown_without_the_mana) — facts an item's stats (`gives`) can be read against. Null when not known.
    my_hero: myHeroFacts(hero.id, deaths),
    deaths_total: deaths.error ? null : deaths.deaths_total ?? 0,
    // The death tool's own count, here too: a sentence that states it may cite this record.
    killed_by: deaths.error ? null : kills,
    damage_in_my_deaths: !hasDamageData ? null : {
      share_from_enemy_attacks: fromAttacks,
      share_from_enemy_abilities_and_items: fromSpells,
      ...(byIllusionCopy.length ? { share_from_illusions_controller_unknown: fromIllusions, by_illusion_copy: byIllusionCopy } : {}),
      by_enemy: briefMode ? byEnemy.map(({ known_for: _k, ...e }) => e) : byEnemy,
    },
    my_big_items_in_order: mineOut,
    my_active_item_impact: activeItemImpact,
    my_team_aura_and_utility_items: allyAuraUtility,
    enemy_core_big_items: enemyCoreBigItems,
    enemy_kit_mechanics: enemyKitMechanics,
    ...(myHeroKitUpgrades ? { my_hero_kit_upgrades: myHeroKitUpgrades } : {}),
    my_team_courier_deaths: timelineRes.my_team_courier_deaths ?? null,
    ...(briefMode ? {} : {
      gold_in_big_items_by_purpose: Object.fromEntries(Object.entries(goldBy).map(([p, v]) => [p, { gold: v.gold, items: v.items, first_at: v.first_at }])),
      player_already_held_for_this_purpose: {
        attack_damage_or_armor: heldFor('answer_to_attack_damage', 'armor'),
        spell_damage_or_magic_resistance: heldFor('answer_to_spell_damage', 'magic_resistance'),
        disables_or_silences: heldFor('answer_to_disables', 'answer_to_silences'),
        initiation_or_gap_closer: heldFor('initiation_or_gap_closer'),
      },
    }),
    // Null when the deaths could not be read: no deaths known is not "nobody killed me".
    answers_to_top_killers: answersOut,
    most_built_in_this_bracket: bracketCore ? (briefMode ? { ...bracketCore, items: bracketCore.items.map(({ built_for: _b, ...i }) => i) } : bracketCore) : null,
    ...(allBracketsCore ? { public_items_all_brackets: briefMode ? { ...allBracketsCore, items: allBracketsCore.items.slice(0, 5).map(({ built_for: _b, ...i }) => i) } : allBracketsCore } : {}),
    most_built_by_pros_on_this_hero: core.length ? { pro_games: row.games, played_on_releases: row.releases, ...(fromBefore ? { from_the_patch_before_this_game: true } : sample.few_games ? { few_games: true } : {}), window: 'finished between 10:00 and 24:59', items: briefMode ? core.map(({ built_for: _b, ...i }) => i) : core } : null,
    gap_closers: { mine: myGap ? { item: myGap.item, name: itemName(myGap.item, lang), first_held: myGap.first_held.clock } : null, enemies: theirGaps },
    note: briefMode ? briefNote : 'answers_to_top_killers lists each top killer with patch ability data, kill breakdown (15s casts & unbroken damage contact), candidate items by damage type (stop_it vs other_answers, cheapest first; observed_on_its_target & dispellable_enemy_buffs combine Valve flags with replay/wiki data; [] = observed none, null = unknown), and pro counter lifts (association, not proof). built_for empty means "not classified", not "offensive". first_purchased = buy time; first_held = usable inventory slot (delivery_delay_seconds = gap); shares cover 12s pre-death enemy-hero damage; pro shares are pro games, most_built_in_this_bracket is STRATZ public games.',
    gaps: [
      ...(isTurbo ? [{ topic: 'turbo_mode_baselines', reason: 'pro_and_bracket_item_timings_are_from_standard_non_turbo_games' }] : []),
      ...(nonStandardMode ? [{ topic: 'non_standard_mode_baselines', reason: 'pro_and_bracket_item_timings_are_from_standard_pvp_games' }] : []),
      ...(deaths.error ? [{ topic: 'deaths', reason: deaths.error }] : !hasDamageData ? [{ topic: 'damage', reason: 'no_damage_rows_in_trace' }] : []),
      ...(role.kind ? [] : [{ topic: 'role', reason: ctx.match ? (role.gaps[0] ?? 'role_not_established') : 'no_match_data_for_this_game' }]),
      ...(economy ? [
        ...(economy.source === 'replay_gold_log' || economy.gold_at_20_00_source === 'replay_gold_log' ? [{ topic: 'economy', reason: 'passive_gold_not_in_replay_gold_log' }] : []),
        ...(economy.gold_per_min == null ? [{ topic: 'economy_gpm', reason: 'net_worth_only_not_income_rate' }] : []),
      ] : [{ topic: 'economy', reason: 'no_gold_or_scoreboard_in_trace' }]),
      ...(row ? [] : [{ topic: 'pro_mid_game_items', reason: sample ? `too_few_pro_games_of_this_hero_in_${pd.name}` : 'no_pro_sample_for_hero_in_this_release' }]),
      ...(row && sample.few_games ? [{ topic: 'pro_mid_game_items', reason: `only_${sample.games}_pro_games_of_this_hero_in_${pd.major}_up_to_${pd.name}: shares are from ${row.releases.join(', ')}` }] : []),
      ...pub.gaps,
      ...patchGap(pd),
      ...answersToTopKillers.filter((k) => !k.pro_items_against_this_killer).map((k) => ({ topic: `pro_items_against_${k.killer}`, reason: `no_item_built_clearly_more_often_or_too_few_pro_games_since_${ITEM_VS_SOURCE.since}` })),
      ...(answersToTopKillers.some((k) => k.pro_items_against_this_killer) ? [{ topic: 'pro_items_against_killers', reason: `professional_matches_since_${ITEM_VS_SOURCE.since}_all_releases_together` }] : []),
      // Without the observed-effects data nothing observed is said: every their_effects_it_removes is null, not [].
      ...(OBSERVED?.removals ? [] : [{ topic: 'observed_effects', reason: 'no_observed_effects_data' }]),
      ...(answersToTopKillers.length && !pd.exact ? [{ topic: 'killer_ability_data_of_this_game_patch', reason: `${pd.reason}; ${pd.name} data used` }] : []),
      { topic: 'damage_type_of_abilities', reason: 'top_level_share_combines_ability_damage_types_and_items_without_valve_dmg_flag_stay_unknown' },
      { topic: 'gold_spent_on_small_items', reason: 'only_big_items_are_counted' },
      ...(byIllusionCopy.length ? [{ topic: 'illusion_controller', reason: 'trace_records_copied_hero_of_illusions_not_controller' }] : []),
      ...(!Array.isArray(trace.items)
        ? [{ topic: 'my_team_aura_and_utility_items', reason: 'no_items_in_trace' }]
        : missingAllyInventories.length > 0
          ? [{ topic: 'my_team_aura_and_utility_items', reason: `ally_inventories_missing_in_trace: ${missingAllyInventories.join(', ')}` }]
          : []),
      ...(!Array.isArray(trace.items)
        ? [{ topic: 'enemy_core_big_items', reason: 'no_items_in_trace' }]
        : missingEnemyInventories.length > 0
          ? [{ topic: 'enemy_core_big_items', reason: `enemy_inventories_missing_in_trace: ${missingEnemyInventories.join(', ')}` }]
          : []),
      ...(missingKillerBkb.length > 0
        ? [{ topic: 'killer_built_bkb', reason: `enemy_inventory_not_established_in_trace: ${missingKillerBkb.join(', ')}` }]
        : []),
      ...killersWithoutCounterArchetype.map((heroKey) => ({ topic: 'counter_mechanics', hero: heroKey, reason: 'no_counter_archetype_for_hero' })),
      ...enemyKitMechanicsGap,
      ...(timelineRes.gaps ?? []),
    ],
  }, {
    counts: [
      ...(Number.isFinite(deaths?.deaths_total) ? [deaths.deaths_total] : []),
      ...(Number.isFinite(row?.games) ? [row.games] : []),
    ],
    shares: [
      ...(Number.isFinite(fromAttacks) ? [fromAttacks] : []),
      ...(Number.isFinite(fromSpells) ? [fromSpells] : []),
    ],
  });
}
