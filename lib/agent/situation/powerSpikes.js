/**
 * `power_spikes` tool and legacy `SITUATION_TOOLS` definitions.
 */
import { consumedUpgradeAcquiredTime, itemTimeline, netWorthGraph, realDeaths, traceClock } from '../../../packages/review-engine/src/trace/index.js';
import { ownerHeroOfName } from '../../../packages/review-engine/src/trace/query.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { gameModeOf } from '../scoreboard.js';
import { ALWAYS_KEY_ITEMS, KEY_ITEM_MIN_COST } from '../../data/reference/knowledge.js';
import { isBigItemIn, patchForGame } from '../patchData.js';
import { MATCHUP_SOURCE, heroVs } from '../../data/reference/matchups.js';
import { BRACKET_LABEL, RANK_SOURCE, heroVsRank } from '../../data/reference/matchupsRank.js';
import { BY_SLUG, GAP, dataPatch, itemName, patchGap, r2, roleOf, slugOf } from './observedEffects.js';
import { buildCheck } from './buildCheck.js';

const LEVELS = [6, 12, 18];
const MARKS = [600, 1200, 1800];
/** When a hero first had each of `LEVELS`, and its level at each of `MARKS`, from the per-second samples. */
function levelsOf(trace, h) {
  const lv = trace.states?.[h]?.level;
  if (!Array.isArray(lv)) return { reached: {}, at: {} };
  const reached = {};
  let next = 0;
  for (let i = 0; i < lv.length && next < LEVELS.length; i += 1) while (next < LEVELS.length && lv[i] != null && lv[i] >= LEVELS[next]) { reached[`level_${LEVELS[next]}`] = traceClock(i + trace.t0); next += 1; }
  const at = {};
  for (const m of MARKS) { const i = m - trace.t0; if (i >= 0 && i < lv.length && lv[i] != null) at[traceClock(m)] = lv[i]; }
  return { reached, at };
}

export function powerSpikes(trace, args = {}, ctx = {}) {
  const slug = slugOf(args.hero);
  const seatIndex = trace.heroes.findIndex((h) => h.key === slug);
  const hero = BY_SLUG.get(slug);
  if (seatIndex < 0 || !hero) return { error: 'unknown_hero', heroes: trace.heroes.map((h) => h.key) };
  const lang = normalizeUiLang(ctx.lang);
  const seat = trace.heroes[seatIndex];
  const role = roleOf(ctx.match, hero, trace, slug);
  const gm = gameModeOf(ctx.match);
  const isTurbo = gm.is_turbo === true;
  const pd = patchForGame(trace.match_id, ctx.match);
  const bigItems = (key) => {
    const tl = itemTimeline(trace, { hero: key });
    const heldRows = (tl.items ?? [])
      .filter((i) => isBigItemIn(pd, i.item, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS }))
      .map((i) => ({ item: i.item, t: i.first_held.t, first_held: i.first_held.clock, consumed_on_pickup: false }));
    const heldKeys = new Set(heldRows.map((x) => x.item));
    // Acquisition-based power spikes require proven possession (`first_held` or instant `granted_by_tormentor`);
    // purchase-only consumed upgrades are kept separately in `consumed_upgrades_purchased` so a stashed purchase
    // never splits `kills_of_me_before` / `kills_of_me_from_then_on`.
    const consumedRows = (Array.isArray(tl.consumed_upgrades) ? tl.consumed_upgrades : [])
      .filter((c) => !heldKeys.has(c.item) && !c.in_stash_at_end && isBigItemIn(pd, c.item, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS }))
      .map((c) => {
        const acquired = consumedUpgradeAcquiredTime(c);
        return acquired ? {
          item: c.item,
          t: acquired.t,
          ...(c.first_held ? { first_held: c.first_held.clock } : {}),
          ...(c.first_purchased ? { first_purchased: c.first_purchased.clock } : {}),
          ...(c.granted_by_tormentor ? { granted_by_tormentor: c.granted_by_tormentor.clock } : {}),
          consumed_on_pickup: true,
        } : null;
      })
      .filter(Boolean);
    const purchasedOnly = (Array.isArray(tl.consumed_upgrades) ? tl.consumed_upgrades : [])
      .filter((c) => !heldKeys.has(c.item) && !c.in_stash_at_end && consumedUpgradeAcquiredTime(c) == null && c.first_purchased && isBigItemIn(pd, c.item, { minCost: KEY_ITEM_MIN_COST, always: ALWAYS_KEY_ITEMS }))
      .map((c) => ({
        item: c.item,
        name: itemName(c.item, lang),
        consumed_on_pickup: true,
        first_purchased: c.first_purchased.clock,
      }));
    return { acquired: [...heldRows, ...consumedRows].sort((a, b) => a.t - b.t), purchasedOnly };
  };
  const npc = trace.names.indexOf(seat.npc);
  const hasDeaths = Array.isArray(trace.deaths);
  const myDeaths = hasDeaths
    ? realDeaths(trace).filter((d) => d[1] === npc).map((d) => {
      const own = ownerHeroOfName(trace, d[2]);
      return { t: d[0], killer: own ? trace.heroes[own.hero]?.key ?? null : null };
    })
    : null;

  const mine = levelsOf(trace, seatIndex);
  // The ultimate's cooldown as it was in this game's patch.
  const ult = pd.ultimate(hero.id);
  // One entry per mark, the time as a value: a sentence that says "at 20:00" is then one this record holds.
  const levelAt = Object.entries(mine.at).map(([clock, level]) => ({ at: clock, me: level }));

  const enemies = trace.heroes.map((h, i) => ({ h, i })).filter(({ h }) => h.team !== seat.team).map(({ h, i }) => {
    const lv = levelsOf(trace, i);
    for (const [clock, level] of Object.entries(lv.at)) { const row = levelAt.find((x) => x.at === clock); if (row) row[h.key] = level; }
    const kills = myDeaths ? myDeaths.filter((d) => d.killer === h.key) : null;
    const other = BY_SLUG.get(h.key);
    const pub = other && role.bracket ? heroVsRank(hero.id, other.id, role.bracket) : null;
    const pro = other ? heroVs(hero.id, other.id) : null;
    const enemyItems = bigItems(h.key);
    return {
      enemy: h.key, kills_of_me_total: kills ? kills.length : null, reached: lv.reached,
      // No ref of their own: the kill counts beside them are this player's, and belong to this record's ref alone.
      big_items: enemyItems.acquired.map((it) => ({
        item: it.item, name: itemName(it.item, lang),
        ...(it.first_held != null ? { first_held: it.first_held } : {}),
        ...(it.consumed_on_pickup ? { consumed_on_pickup: true, ...(it.first_purchased ? { first_purchased: it.first_purchased } : {}), ...(it.granted_by_tormentor ? { granted_by_tormentor: it.granted_by_tormentor } : {}) } : {}),
        ...(GAP.has(it.item) ? { gap_closer: true } : {}),
        // Only for an enemy who killed the player at all: every item here has a proven acquisition timestamp.
        ...(kills?.length ? { kills_of_me_before: kills.filter((d) => d.t < it.t).length, kills_of_me_from_then_on: kills.filter((d) => d.t >= it.t).length } : {}),
      })),
      ...(enemyItems.purchasedOnly.length ? { consumed_upgrades_purchased: enemyItems.purchasedOnly } : {}),
      // How the player's hero usually fares with this enemy hero on the other team. "even" is no measurable difference.
      ...(pub ? { my_hero_against_them_in_public_games: { bracket: pub.bracket, games: pub.n, win_rate: r2(pub.wr), my_hero_usually: r2(pub.base), matchup: pub.verdict } } : {}),
      ...(pro ? { my_hero_against_them_in_pro_games: { games: pro.n, win_rate: r2(pro.wr), my_hero_usually: r2(pro.base), matchup: pro.verdict } } : {}),
    };
  }).sort((a, b) => (b.kills_of_me_total ?? -1) - (a.kills_of_me_total ?? -1));

  // The same counts as flat maps ("<enemy>: <item>"), like the death tool's shares: a tool's own counts, which a sentence may quote.
  const before = hasDeaths ? {} : null;
  const after = hasDeaths ? {} : null;
  if (hasDeaths) {
    for (const e of enemies) for (const it of e.big_items) if (typeof it.kills_of_me_before === 'number') { before[`${e.enemy}: ${it.item}`] = it.kills_of_me_before; after[`${e.enemy}: ${it.item}`] = it.kills_of_me_from_then_on; }
  }
  const hasFullNetWorth = Array.isArray(trace?.net_worth)
    && trace.net_worth.length === trace.heroes.length
    && trace.net_worth.every((a) => Array.isArray(a) && a.length > 0);
  const hasAnyNetWorth = Array.isArray(trace?.net_worth)
    && trace.net_worth.some((a) => Array.isArray(a) && a.length > 0);
  const myItems = bigItems(slug);
  return {
    ref: `spikes:${slug}`, hero: slug, ...(gm.game_mode != null ? { game_mode: gm.game_mode, is_turbo: gm.is_turbo } : {}), ...dataPatch(pd),
    kills_of_me: hasDeaths ? Object.fromEntries(enemies.filter((e) => e.kills_of_me_total).map((e) => [e.enemy, e.kills_of_me_total])) : null,
    kills_of_me_before_their_item: before,
    kills_of_me_from_their_item_on: after,
    me: {
      reached: mine.reached,
      ...(ult?.key ? { ultimate: { ability: ult.key, name: ult[lang] ?? ult.en ?? ult.key, ...(Array.isArray(ult.cd) ? { cooldown_by_level: ult.cd } : {}) } } : {}),
      big_items: myItems.acquired.map((it) => ({
        item: it.item, name: itemName(it.item, lang),
        ...(it.first_held != null ? { first_held: it.first_held } : {}),
        ...(it.consumed_on_pickup ? { consumed_on_pickup: true, ...(it.first_purchased ? { first_purchased: it.first_purchased } : {}), ...(it.granted_by_tormentor ? { granted_by_tormentor: it.granted_by_tormentor } : {}) } : {}),
        ...(GAP.has(it.item) ? { gap_closer: true } : {}),
      })),
      ...(myItems.purchasedOnly.length ? { consumed_upgrades_purchased: myItems.purchasedOnly } : {}),
    },
    enemies,
    level_at: levelAt,
    ...(role.bracket ? { public_source: { bracket: role.bracket, bracket_name: BRACKET_LABEL[role.bracket]?.[lang] ?? BRACKET_LABEL[role.bracket]?.en ?? role.bracket, source: 'STRATZ', patch: RANK_SOURCE.patch } } : {}),
    pro_source: { since: MATCHUP_SOURCE.since, games: MATCHUP_SOURCE.games },
    note: 'A level or an item is when a hero could do more, not proof that it did. kills_of_me_before / from_then_on count this hero\'s kills of the player around the moment the item was first held. A matchup is how the two heroes fare on opposite teams over many games (the win rate of the player\'s hero with that enemy against it, next to its usual one), not what should have happened here; "even" means no measurable difference.',
    gaps: [
      ...(hasDeaths ? [] : [{ topic: 'deaths', reason: 'no_deaths_in_trace' }]),
      ...(isTurbo ? [{ topic: 'turbo_mode_baselines', reason: 'public_and_pro_matchups_are_from_standard_non_turbo_games' }] : []),
      ...(role.bracket ? [] : [{ topic: 'public_matchups', reason: ctx.match ? 'bracket_unknown_for_this_game' : 'no_match_data_for_this_game' }]),
      ...patchGap(pd),
      { topic: 'ability_levels_of_enemies', reason: 'only_hero_levels_are_read_here' },
      ...(hasFullNetWorth ? [] : [{ topic: 'net_worth_over_time', reason: hasAnyNetWorth ? 'incomplete_in_the_replay_trace' : 'not_in_the_replay_trace' }]),
    ],
  };
}

const HERO = { type: 'string', description: 'Hero key as in match_overview, e.g. "beastmaster". Use the player\'s hero.' };
export const SITUATION_TOOLS = [
  {
    name: 'build_check',
    description: 'The player\'s build against what killed them. Gives their role and 1–5 position (from parsed match lanes or inferred from the replay), their economy (`my_economy`: GPM, net worth / 20:00 gold when known), where the damage in their deaths came from (which enemy, attacks or abilities), each big item they bought in order with its purchase vs delivery timing (`first_purchased`, `first_held`, positive `delivery_delay_seconds`, and any `my_team_courier_deaths_during_delivery`, alongside match-wide `my_team_courier_deaths`), its cost, what Valve lists for it and what it is for (built_for: an answer to attack damage, to spell damage, to disables, a gap closer, magic resistance, armor — empty means not classified), the gold put into each purpose, which big items the player already held for each purpose (player_already_held_for_this_purpose), for each of the (up to two) enemies who killed them most what that hero\'s abilities do in Valve\'s words, how that enemy attacks (melee or ranged), how each of their kills of the player went (what they cast in the 15 s before it, their own buffs included; how many seconds their last run of damage lasted, attack vs ability damage, the player\'s health when it began), the big items they held with when, the shop\'s big items whose Valve data acts on that enemy\'s kind of damage (disarm, push, physical immunity, damage block or return, lowered attack speed, armor, a dispel, on whom it lands and which of that enemy\'s effects it was seen removing there; where each of their abilities\' effects was seen land (observed_on); what the item\'s effect made its target in archived replays (observed_on_its_target, e.g. stunned); or spell immunity, magic barrier, magic resistance) with their cost, and the items pros on this hero build clearly more often against that hero (answers_to_top_killers), each with what it does, `estimated_minutes_of_my_farm` (item cost divided by the player\'s GPM) and whether the player held it, what players of this bracket and role build on the hero in public games (most_built_in_this_bracket, when known), the hero\'s most-built professional items with when the player had them, and when each side got its first gap closer (Blink Dagger and the like). Use it before saying anything about what an item is, what the player\'s build answered, or what to buy.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: buildCheck,
  },
  {
    name: 'power_spikes',
    description: 'When each side became strong. For the player and every enemy: when they reached level 6, 12 and 18, their big items with the time of each, everyone\'s level at 10:00, 20:00 and 30:00; for each enemy how often they killed the player before and after each of their items; and how the player\'s hero usually fares against each enemy hero in public games of this bracket and in professional games. Use it to say from when an enemy was the problem, whether the player\'s own timing came before or after it, and which enemies the hero is weak or strong against.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: powerSpikes,
  },
];
