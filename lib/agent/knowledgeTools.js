/**
 * Knowledge tools for the review agent: what the repository's data snapshots
 * say about heroes and items, so the model never has to recall game facts.
 *
 * - hero_abilities: Valve's own ability flags (damage type, whether it goes
 *   through spell immunity, how it is dispelled), lib/coach/data/abilities.json.
 * - pro_item_choices: the finished items professional players build on a hero
 *   in the mid game and the ones they build clearly more often against each
 *   enemy of this match, next to when the player first held each. The
 *   mid-game items are from pro games of the game's own release
 *   (pro-items-by-release.json, see proItems.js); the counter items
 *   (item-vs.json) need whole patches of games and say so.
 *
 * - lane_report: the player's lane at 10:00 — last hits, denies, gold and XP
 *   of everyone in it, the lane's result, the player's deaths before 10:00 —
 *   next to how the same core matchup goes in professional games and in
 *   public games of the player's bracket. The economy comes from the match
 *   data (OpenDota's parse), the deaths from the replay; without the former
 *   the tool says so instead of guessing.
 *
 * - lineup_timing: for the ten heroes of this match, each hero's public win
 *   rate by how long the game lasted (under 35 minutes, 35 to 45, 45 or
 *   more) in the player's bracket, which heroes win more in shorter or in
 *   longer games, and the two sides next to each other. Each hero alone: it
 *   is not a line-up's win rate, and the answer says so.
 *
 * Pro data is association, not proof, and is not the player's rank bracket:
 * every answer says so and carries its sample size.
 */
import { lazyDataJson } from '../data/jsonLoader.js';
import { normalizeUiLang } from '../aiLanguage.js';
import { STATIC_HEROES, HEROES_BY_KEY } from '../../packages/review-engine/src/staticHeroes.js';
import { itemTimeline, realDeaths, traceClock } from '../../packages/review-engine/src/trace/index.js';
import { buildScoreboard, classifyMatchType, gameModeOf, openDotaLaneFor } from './scoreboard.js';
import { ITEM_VS_SOURCE, itemLifts } from '../data/reference/matchups.js';
import { BRACKET_LABEL, reviewBracket } from '../data/reference/matchupsRank.js';
import { ROLE_GROUP_LABEL, allBracketsItemsFor, bracketItemsFor } from '../data/reference/bracketItems.js';
import { roleFromReplay } from './roleFromReplay.js';
import { playerItemTimes, scepterAtEndOf, shardAtEndOf } from './situation/playerItems.js';
import { TIMING_GROUPS, TIMING_SOURCE, heroTiming, timingGroupOf } from '../data/reference/heroTiming.js';
import { matchOverview } from '../../packages/review-engine/src/trace/index.js';
import { WINDOW_TOOL } from './windowReport.js';
import { REFERENCE_TOOLS } from './referenceTools.js';
import { REPLAY_QUERY_TOOLS } from './replayQuery.js';
import { FARM_TOOL } from './farmReport.js';
import { SITUATION_TOOLS } from './situationTools.js';
import { FIGHT_TOOLS } from './fightReport.js';
import { SIEGE_TOOL } from './siegeReport.js';
import { ROSHAN_TOOL } from './roshanReport.js';
import { KEY_MOMENTS_TOOL } from './keyMoments.js';
import { DRAFT_TOOL } from './draftReport.js';
import { WARD_TOOL } from './wardReport.js';
import { SAVE_TOOL } from './saveReport.js';
import { DECISION_TOOL } from './decisionPoints.js';
import { SKILL_BUILD_TOOL } from './skillBuild.js';
import { CURRENT_RELEASE, patchForGame } from './patchData.js';
import { PRO_ITEMS_SOURCE, RELEASES_WITH_PRO_DATA, coversPatch, proItemsFor, releaseIsPlaced } from './proItems.js';
import { LANE_FROM_REPLAY_RULE, laneFromReplay } from './laneFromReplay.js';
import { LANE_PROCESS_REFERENCE, LANE_PROCESS_RULE, laneProcess } from './laneProcess.js';
import { xpBySource } from './goldSources.js';
import { wikiHeroAbilityMechanics } from '../data/wiki/query.js';

const ABILITIES = lazyDataJson('reference/data/abilities.json');
const ITEM_NAMES = lazyDataJson('reference/data/names.json', { pick: 'items' });

// By the key a replay uses for the hero, which is not always the internal slug ("queen_of_pain" for queenofpain).
const BY_SLUG = HEROES_BY_KEY;
const slugOf = (hero) => String(hero ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
const DMG = { P: 'physical', M: 'magical', U: 'pure' };
const share = (n, d) => Math.round((n / d) * 100) / 100;
const itemName = (key, lang) => ITEM_NAMES[key]?.[lang] ?? key;

function parseWikiDispelSet(dispelledBy) {
  if (typeof dispelledBy !== 'string' || !dispelledBy.trim()) return null;
  const s = dispelledBy.trim().toLowerCase();
  const m = /^mixed\(([^)]+)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(',').map((t) => t.trim()).filter(Boolean);
    return parts.length ? new Set(parts) : null;
  }
  return new Set([s]);
}

function computeAbilityFlagDiff(valveAbility, wikiMech) {
  if (!valveAbility || !wikiMech) return null;
  const diff = {};
  if (typeof valveAbility.pierces === 'boolean' && typeof wikiMech.pierces_bkb === 'boolean') {
    if ((valveAbility.pierces === false && wikiMech.pierces_bkb === true)
      || (valveAbility.pierces === true && wikiMech.pierces_bkb === false)) {
      diff.pierces_bkb = { valve: valveAbility.pierces, wiki: wikiMech.pierces_bkb };
    }
  }
  const rawValveDispel = typeof valveAbility.dispel === 'string' && valveAbility.dispel.trim()
    ? valveAbility.dispel.trim().toLowerCase()
    : null;
  const wikiDispelSet = parseWikiDispelSet(wikiMech.dispelled_by);
  if (rawValveDispel && wikiDispelSet) {
    const normValve = rawValveDispel === 'no' ? 'death_only' : rawValveDispel;
    if (!wikiDispelSet.has(normValve)) {
      diff.dispelled_by = { valve: rawValveDispel, wiki: wikiMech.dispelled_by };
    }
  }
  return Object.keys(diff).length ? diff : null;
}

export function heroAbilities(trace, args = {}, ctx = {}) {
  const hero = BY_SLUG.get(slugOf(args.hero));
  // The abilities as they were in this game's patch: an ability changed or removed since is told as it was then.
  const pd = ctx.patchData ?? patchForGame(trace.match_id, ctx.match);
  const list = hero ? pd.heroAbilities(hero.id) : null;
  if (!Array.isArray(list)) return { error: 'unknown_hero' };
  const lang = normalizeUiLang(ctx.lang);
  const ult = pd.ultimate(hero.id);
  const aghs = typeof pd.aghsUpgrades === 'function' ? pd.aghsUpgrades(hero.id, lang) : null;
  const wikiMech = wikiHeroAbilityMechanics(slugOf(args.hero), ctx.wikiOpts);
  const wikiAbMap = wikiMech?.abilities ?? null;
  const pickText = (v) => (v && typeof v === 'object' ? v[lang] ?? v.en ?? null : typeof v === 'string' && v ? v : null);
  const gaps = [
    ...(pd.exact ? [] : [{ topic: 'ability_data_of_this_game_patch', reason: `${pd.reason}; ${pd.name} data used` }]),
    ...(aghs === null
      ? [{ topic: 'scepter_shard_upgrades_for_this_patch', reason: `scepter_shard_metadata_not_in_historical_snapshot_for_${pd.name}` }]
      : [
        ...(aghs.scepter == null ? [{ topic: 'aghanims_scepter', reason: 'not_in_valve_ability_data' }] : []),
        ...(aghs.shard == null ? [{ topic: 'aghanims_shard', reason: 'not_in_valve_ability_data' }] : []),
      ]),
    ...(pd.hasManaCost === false
      ? [{ topic: 'ability_mana_cost_for_this_patch', reason: `mana_cost_not_in_release_snapshot_for_${pd.name}` }]
      : []),
  ];
  let anyFlagDiff = false;
  const abilities = list.map((a) => {
    const desc = pickText(a.desc);
    const scepterUpgrade = pickText(a.scepter);
    const shardUpgrade = pickText(a.shard);
    const hasCd = Array.isArray(a.cd) && a.cd.some((c) => c > 0);
    const wm = wikiAbMap?.[a.id] ?? null;
    const flagDiff = computeAbilityFlagDiff(a, wm);
    if (flagDiff) anyFlagDiff = true;
    return {
      ability: a.id, name: a[lang] ?? a.en,
      ...(a.ult ? { ultimate: true } : {}),
      ...(a.granted_by ? { granted_by: a.granted_by } : {}),
      ...(Array.isArray(a.behavior) && a.behavior.length ? { behavior: a.behavior } : {}),
      ...(a.dmg ? { damage_type: DMG[a.dmg] } : {}),
      // Absent means Valve's data does not say; it is not "no".
      ...(typeof a.pierces === 'boolean' ? { goes_through_spell_immunity: a.pierces } : {}),
      ...(a.dispel ? { dispelled_by: a.dispel } : {}),
      ...(a.ult && ult?.key === a.id && Array.isArray(ult.cd) ? { cooldown_by_level: ult.cd } : {}),
      ...(!a.ult && hasCd ? { cooldown: a.cd } : {}),
      ...(Array.isArray(a.mc) && a.mc.some((m) => m > 0) ? { mana_cost: a.mc } : {}),
      ...(Array.isArray(a.vals) && a.vals.length ? { values: a.vals } : {}),
      ...(desc ? { description: desc } : {}),
      ...(scepterUpgrade ? { scepter_upgrade: scepterUpgrade } : {}),
      ...(shardUpgrade ? { shard_upgrade: shardUpgrade } : {}),
      ...(wm && Object.keys(wm).length ? { wiki_mechanics: wm } : {}),
      ...(flagDiff ? { flag_diff: flagDiff } : {}),
    };
  });
  const traceHero = Array.isArray(trace?.heroes) ? trace.heroes.find((h) => h.key === slugOf(args.hero)) : null;
  return {
    // Under the key that was asked for (a replay's "queen_of_pain"), so the ref is the one the caller can resolve.
    ref: `abilities:${slugOf(args.hero)}`, hero: slugOf(args.hero), ...(traceHero?.facet != null ? { selected_facet: traceHero.facet } : {}), patch: pd.name, ...(pd.hotfix ? { hotfix: pd.hotfix.slice(0, 10) } : {}), source: pd.name === CURRENT_RELEASE ? ABILITIES.source : 'Valve\'s game files of that release (dotabuff/d2vpkr), built with OpenDota\'s builder',
    abilities,
    aghanims_scepter: aghs ? aghs.scepter : null,
    aghanims_shard: aghs ? aghs.shard : null,
    ...(wikiMech
      ? {
          wiki_mechanics: {
            wiki_patch: wikiMech.wiki_patch,
            ...(wikiMech.wiki_patch && pd.name && wikiMech.wiki_patch !== pd.name
              ? { wiki_patch_note: `wiki flags are from ${wikiMech.wiki_patch} while this game used ${pd.name}` }
              : {}),
            hint: 'Use mechanics_lookup(source="wiki", hero, ability) for full edge-case notes.',
          },
        }
      : {}),
    ...(anyFlagDiff
      ? {
          flag_diff_note: 'One or more abilities carry flag_diff where Valve flags disagree with Wiki tags; verify via mechanics_lookup(source="wiki", hero, ability) before stating BKB or dispel rules.',
        }
      : {}),
    note: 'Flags and Aghanim\'s Scepter/Shard granted abilities and upgrades describe the hero as Valve lists it for the patch named here (when Scepter/Shard text is missing for a hero or historical patch it stays null and is listed under gaps). What happened in this game comes from the replay tools.',
    ...(pd.how ? { patch_known_from: pd.how } : {}),
    ...(gaps.length ? { gaps } : {}),
  };
}

function heroRoleAndBracket(match, heroId, trace = null, seatKey = null) {
  let bracket = null;
  let coachRole = null;
  const hasMatch = Boolean(match);
  if (match) {
    try {
      const board = buildScoreboard(match);
      const me = board.players.find((p) => p.hero?.id === heroId);
      coachRole = me?.role ?? null;
      bracket = me ? reviewBracket(board.players, me)?.key ?? null : null;
    } catch { /* fall through to replay inference */ }
  }
  if (coachRole?.source === 'lanes' && coachRole.kind) {
    return { bracket, pos: Number.isInteger(coachRole.pos) ? coachRole.pos : null, kind: coachRole.kind, hasMatch };
  }
  const rep = trace && seatKey ? roleFromReplay(trace, seatKey, match) : null;
  if (rep?.kind) {
    return { bracket, pos: rep.pos, kind: rep.kind, hasMatch };
  }
  return { bracket, pos: Number.isInteger(coachRole?.pos) ? coachRole.pos : null, kind: coachRole?.kind ?? null, hasMatch };
}

export function proItemChoices(trace, args = {}, ctx = {}) {
  const slug = slugOf(args.hero);
  const seat = trace.heroes.find((h) => h.key === slug);
  const hero = BY_SLUG.get(slug);
  if (!seat || !hero) return { error: 'unknown_hero', heroes: trace.heroes.map((h) => h.key) };
  const lang = normalizeUiLang(ctx.lang);
  // Only items that existed in this game's patch: a newer item is no advice for an older game.
  const pd = patchForGame(trace.match_id, ctx.match);
  // An upgrade used up on pickup (Aghanim's Shard, Aghanim's Blessing) is told by its purchase, not by a slot it never sat in (#707, #713).
  const playerItems = playerItemTimes(itemTimeline(trace, { hero: slug }), { shardAtEnd: shardAtEndOf(ctx.match, hero.id), scepterAtEnd: scepterAtEndOf(ctx.match, hero.id) });
  const bought = (key) => ({ item: key, name: itemName(key, lang), ...playerItems.when(key) });
  // The pro games of this game's own release (and the releases just before it in the same patch when it has few).
  const sample = proItemsFor(hero.id, pd);
  const listOf = (s, top) => s.items.filter(([k]) => pd.has(k)).slice(0, top).map(([k, n]) => ({ ...bought(k), share_of_pro_games: share(n, s.games) }));
  const midGame = (s) => ({ pro_games: s.games, played_on_releases: s.releases, window: 'finished between 10:00 and 24:59', items: listOf(s, 5) });
  // Public games of this player's rank bracket and role/position (STRATZ), when the match record and snapshot have them.
  const scope = heroRoleAndBracket(ctx.match, hero.id, trace, slug);
  const pub = bracketItemsFor(hero.id, scope, pd, ctx.bracketData);
  const allBracketsPub = !pub.result
    ? allBracketsItemsFor(hero.id, { pos: scope.pos, kind: scope.kind }, pd, ctx.bracketData)
    : { result: null, gaps: [] };
  const publicMidGame = pub.result ? {
    bracket: pub.result.bracket,
    bracket_name: BRACKET_LABEL[pub.result.bracket]?.[lang] ?? pub.result.bracket,
    role: pub.result.role_group,
    role_name: ROLE_GROUP_LABEL[pub.result.role_group]?.[lang] ?? pub.result.role_group,
    ...(pub.result.position != null ? { position: pub.result.position } : {}),
    public_games: pub.result.public_games,
    hero_win_rate: pub.result.win_rate,
    patch: pub.result.patch,
    weeks: pub.result.weeks,
    ...(pub.result.from_another_patch ? { from_another_patch: true } : {}),
    window: pub.result.window,
    source: 'STRATZ',
    items: pub.result.items.slice(0, 6).map((x) => ({
      ...bought(x.item),
      share_of_public_games: x.share_of_public_games,
      win_rate: x.win_rate,
      ...(x.median_minute != null ? { median_minute: x.median_minute } : {}),
    })),
  } : null;
  const publicAllBrackets = !publicMidGame && allBracketsPub.result ? {
    bracket: 'all',
    scope: allBracketsPub.result.scope,
    brackets: allBracketsPub.result.brackets,
    role: allBracketsPub.result.role_group,
    role_name: ROLE_GROUP_LABEL[allBracketsPub.result.role_group]?.[lang] ?? allBracketsPub.result.role_group,
    ...(allBracketsPub.result.position != null ? { position: allBracketsPub.result.position } : {}),
    public_games: allBracketsPub.result.public_games,
    hero_win_rate: allBracketsPub.result.win_rate,
    patch: allBracketsPub.result.patch,
    weeks: allBracketsPub.result.weeks,
    ...(allBracketsPub.result.from_another_patch ? { from_another_patch: true } : {}),
    window: allBracketsPub.result.window,
    source: 'STRATZ',
    items: allBracketsPub.result.items.slice(0, 6).map((x) => ({
      ...bought(x.item),
      share_of_public_games: x.share_of_public_games,
      win_rate: x.win_rate,
      ...(x.median_minute != null ? { median_minute: x.median_minute } : {}),
      ...(Array.isArray(x.median_minute_range) ? { median_minute_range: x.median_minute_range } : {}),
    })),
  } : null;
  const against = [];
  for (const e of trace.heroes.filter((h) => h.team !== seat.team)) {
    const enemy = BY_SLUG.get(e.key);
    for (const x of enemy ? itemLifts(hero.id, enemy.id).filter((l) => pd.has(l.key)) : []) against.push({ enemy: e.key, ...bought(x.key), share_of_pro_games_against_this_enemy: x.rate, share_usually: x.base, pro_games: x.n });
  }
  const isTurbo = gameModeOf(ctx.match).is_turbo === true;
  const mt = classifyMatchType(ctx.match);
  const nonStandardMode = !isTurbo && mt.standard_benchmarks_apply === false;
  return {
    ref: `pro_items:${slug}`, hero: slug, data_patch: pd.name,
    ...(isTurbo ? { is_turbo: true } : {}),
    ...(nonStandardMode ? { match_type: mt.match_type } : {}),
    mid_game_items: sample && sample.games ? { ...midGame(sample), source: PRO_ITEMS_SOURCE.source } : null,
    // Only when this game's patch has too few pro games of the hero yet: the patch before, told apart.
    ...(sample?.before_this_patch ? { mid_game_items_in_the_patch_before: midGame(sample.before_this_patch) } : {}),
    public_items_in_this_bracket: publicMidGame,
    ...(publicAllBrackets ? { public_items_all_brackets: publicAllBrackets } : {}),
    built_more_against_these_enemies: against,
    // The counter items need many games of each pairing: they are measured over whole patches, not one release.
    ...(against.length ? { against_source: `professional matches since ${ITEM_VS_SOURCE.since}, all its releases together` } : {}),
    note: 'mid_game_items and built_more_against_these_enemies are professional games, not this player\'s rank; public_items_in_this_bracket (when present) is public games of this bracket and role (STRATZ). A share is how often an item was built, not proof it wins. No first-held time means the player never held it. An upgrade used up on pickup (consumed_on_pickup: Aghanim\'s Shard) never sits in a slot: read player_first_purchased for it. mid_game_items are pro games of the release(s) named in played_on_releases, never of a later one.',
    gaps: [
      ...(isTurbo ? [{ topic: 'turbo_mode_baselines', reason: 'pro_and_bracket_item_timings_are_from_standard_non_turbo_games' }] : []),
      ...(nonStandardMode ? [{ topic: 'non_standard_mode_baselines', reason: 'pro_and_bracket_item_timings_are_from_standard_pvp_games' }] : []),
      ...(sample ? [] : [{ topic: 'pro_mid_game_items', reason: !releaseIsPlaced(pd) ? `release_of_this_game_not_known_${pd.reason ?? 'unknown'}` : RELEASES_WITH_PRO_DATA.has(pd.name) ? 'no_pro_sample_for_hero' : `no_pro_item_data_for_${pd.name}` }]),
      ...(sample?.few_games ? [{ topic: 'pro_mid_game_items', reason: `only_${sample.games}_pro_games_of_this_hero_in_${pd.major}_up_to_${pd.name}` }] : []),
      ...(against.length && !coversPatch(ITEM_VS_SOURCE.since, pd) ? [{ topic: 'pro_counter_items', reason: `measured_since_${ITEM_VS_SOURCE.since}_after_this_game` }] : []),
      ...pub.gaps,
    ],
  };
}

const BY_ID = new Map(Object.values(STATIC_HEROES).map((h) => [h.id, h]));
const LANE_END = 600;
const LANE_RULE = 'lane gold at 10:00, both sides summed: within 8% is even, 8% or more is won or lost, 25% or more is won big or lost badly';
const LANE_RESULT = { stomp: 'won big', won: 'won', draw: 'even', lost: 'lost', stomped: 'lost badly' };

/**
 * The laning stage of `hero`, told from their side. Economy at 5:00 and 10:00
 * is in the match data only when OpenDota parsed the match; the replay trace
 * has positions and deaths but no gold or last hits. So: deaths before 10:00
 * always (from the replay), the rest when the match data has it, and a gap
 * that says which when it does not.
 */
export function laneReport(trace, args = {}, ctx = {}) {
  const slug = slugOf(args.hero);
  const seatIndex = trace.heroes.findIndex((h) => h.key === slug);
  const hero = BY_SLUG.get(slug);
  if (seatIndex < 0 || !hero) return { error: 'unknown_hero', heroes: trace.heroes.map((h) => h.key) };
  const npc = trace.names.indexOf(trace.heroes[seatIndex].npc);
  const hasDeaths = Array.isArray(trace.deaths) && npc >= 0;
  const early = hasDeaths
    ? realDeaths(trace).filter((d) => d[1] === npc && d[0] < LANE_END).sort((a, b) => a[0] - b[0])
    : null;
  const killer = (id) => { const k = trace.heroes.find((h) => h.npc === trace.names[id]); return k ? k.key : null; };
  const matchPlayer = Array.isArray(ctx.match?.players)
    ? ctx.match.players.find((p) => p?.hero_id === hero.id) ?? null
    : null;
  const campsStacked = Number.isInteger(matchPlayer?.camps_stacked)
    ? matchPlayer.camps_stacked
    : (Array.isArray(trace.camps_stacked) && Number.isInteger(trace.camps_stacked[seatIndex]) ? trace.camps_stacked[seatIndex] : null);
  const ancientKills = Number.isInteger(matchPlayer?.ancient_kills) ? matchPlayer.ancient_kills : null;
  const laneEfficiencyPct = Number.isFinite(matchPlayer?.lane_efficiency_pct)
    ? Math.round(matchPlayer.lane_efficiency_pct)
    : (Number.isFinite(matchPlayer?.lane_efficiency) ? Math.round(matchPlayer.lane_efficiency * 100) : null);
  const xpBySourceBefore10 = Array.isArray(trace.xp_sources) && npc >= 0
    ? xpBySource(trace, [npc], -Infinity, LANE_END / 60)
    : null;
  const extraLaneGaps = [
    ...(!hasDeaths ? [{ topic: 'my_deaths_before_10_00', reason: 'no_deaths_in_trace' }] : []),
    ...(campsStacked == null ? [{ topic: 'camps_stacked', reason: 'not_in_match_data_or_trace' }] : []),
    ...(ancientKills == null ? [{ topic: 'ancient_kills', reason: 'not_in_match_data' }] : []),
    ...(laneEfficiencyPct == null ? [{ topic: 'lane_efficiency_pct', reason: 'not_in_match_data' }] : []),
    ...(xpBySourceBefore10 == null ? [{ topic: 'xp_by_source_before_10_00', reason: 'no_xp_source_rows_in_trace' }] : []),
  ];

  // How the lane went, from the replay whatever the record says (laneProcess.js): where the gap came from, who came in.
  const proc = laneProcess(trace, seatIndex);
  const howTheLaneWent = proc.unknown
    ? null
    : proc.roaming_before_10_00
      ? { ...proc, rule: LANE_PROCESS_RULE }
      : (({ lane, heroes_in_lane, ...rest }) => ({ lane_read_from_replay: lane, heroes_in_lane_read_from_replay: heroes_in_lane, ...rest, rule: LANE_PROCESS_RULE, reference: LANE_PROCESS_REFERENCE }))(proc);
  const isTurbo = gameModeOf(ctx.match).is_turbo === true;
  const turboLaneGaps = isTurbo
    ? [{ topic: 'turbo_mode_baselines', reason: 'turbo_mode_accelerated_gold_xp_and_weaker_towers_pro_and_bracket_10m_baselines_are_from_standard_games' }]
    : [];
  const base = {
    ref: `lane:${slug}`, hero: slug,
    ...(isTurbo ? { is_turbo: true } : {}),
    my_deaths_before_10_00_total: early ? early.length : null,
    my_deaths_before_10_00: early ? early.map((d) => ({ clock: traceClock(d[0]), killer: killer(d[2]) })) : null,
    camps_stacked: campsStacked,
    ancient_kills: ancientKills,
    lane_efficiency_pct: laneEfficiencyPct,
    xp_by_source_before_10_00: xpBySourceBefore10,
    // Its own lane and roster, read from the replay's positions: the match record's lane above may group the heroes
    // differently (a hero it marks as roaming), and these sums are over this roster, not that one.
    how_the_lane_went: howTheLaneWent,
    ...(proc.unknown ? { how_the_lane_went_not_known: proc.unknown } : {}),
    // The visit counts again, one level down: the tool's own counts a sentence may quote (null: not known).
    ...(proc.unknown || proc.roaming_before_10_00 ? {} : { lane_visit_counts: {
      enemy_visits: proc.enemy_visits?.visits ?? null, my_team_deaths_in_enemy_visits: proc.enemy_visits?.my_team_deaths_in_them ?? null, enemy_deaths_in_enemy_visits: proc.enemy_visits?.enemy_deaths_in_them ?? null,
      my_team_visits: proc.my_team_visits?.visits ?? null, my_team_deaths_in_my_team_visits: proc.my_team_visits?.my_team_deaths_in_them ?? null, enemy_deaths_in_my_team_visits: proc.my_team_visits?.enemy_deaths_in_them ?? null,
    } }),
  };
  const none = (reason) => ({ ...base, lane: null, gaps: [...turboLaneGaps, { topic: 'lane_economy', reason }, { topic: 'creeps', reason: 'no_creep_entities_in_trace' }, ...extraLaneGaps] });
  // No record to read the lane from: the replay's own rows, when the trace has them (laneFromReplay.js).
  const fromReplay = (reason) => {
    const r = laneFromReplay(trace, seatIndex);
    if (r.unknown) return { ...base, lane: null, gaps: [...turboLaneGaps, { topic: 'lane_economy', reason }, { topic: 'lane_from_replay', reason: r.unknown }, ...extraLaneGaps] };
    const { gaps: own = [], ...rest } = r;
    const xpGaps = own.filter((g) => g.topic === 'xp_at_10_00');
    const otherOwnGaps = own.filter((g) => g.topic !== 'xp_at_10_00');
    return {
      ...base, read_from: 'replay', ...rest, lane_result_rule: LANE_FROM_REPLAY_RULE,
      note: 'Read from the replay: the match record has no per-minute numbers for this game. Last hits are at least these (a summon\'s kill shows only at the hero\'s next own last hit); lane gold is what the log says was earned, without the income every hero gets over time.',
      gaps: [...turboLaneGaps, { topic: 'lane_economy', reason }, ...xpGaps, { topic: 'pro_lane_baseline', reason: 'needs_the_match_record' }, { topic: 'lane_positions_of_creep_waves', reason: 'not_in_data' }, ...otherOwnGaps, ...extraLaneGaps],
    };
  };
  if (!ctx.match) return fromReplay('no_match_data_for_this_game');
  if (!Array.isArray(ctx.match.players) || ctx.match.players.length !== 10) return fromReplay('match_data_incomplete');
  const lane = openDotaLaneFor(ctx.match, hero.id);
  // No lane data: the match was not parsed by OpenDota (no per-minute gold), or the player roamed.
  const perMinute = Array.isArray(ctx.match.players?.find((p) => p?.hero_id === hero.id)?.gold_t);
  // The record says the player had no lane (roamed): that stands. The record has no per-minute numbers: the replay.
  if (!lane) return perMinute ? none('player_had_no_lane_or_roamed') : fromReplay('match_not_parsed_for_per_minute_gold');
  // A hero id of the match data as the key this replay uses for that hero.
  const key = (id) => trace.heroes.find((h) => BY_SLUG.get(h.key)?.id === id)?.key ?? BY_ID.get(id)?.internalSlug ?? null;
  const clockOf = (sec) => (Number.isFinite(sec) ? traceClock(sec) : null);
  const b = lane.baseline; const r = lane.rank_lane;
  const by = (f) => Object.fromEntries(lane.rows.filter((x) => key(x.hero)).map((x) => [key(x.hero), f(x)]));
  return {
    ...base,
    lane: lane.lane,
    // The two moments the numbers below are read at, as game times a sentence may state.
    measured_at: ['5:00', '10:00'],
    // One map per measure, keyed by hero (like killed_by): these are the tool's own counts, which a sentence may quote.
    heroes_in_lane: by((x) => (x.slot === lane.slot ? 'me' : x.ally ? 'ally' : 'enemy')),
    last_hits_at_5_00: by((x) => x.lh5), last_hits_at_10_00: by((x) => x.lh10), denies_at_10_00: by((x) => x.dn10),
    gold_at_10_00: by((x) => x.gold10), xp_at_10_00: by((x) => x.xp10),
    lane_gold_at_10_00: { my_team: lane.gold[0], enemy: lane.gold[1] },
    lane_result: LANE_RESULT[lane.outcome] ?? null, lane_result_rule: LANE_RULE,
    // The player's role in this game, as inferred from the match record.
    my_role: lane.role?.kind ?? null,
    first_tower_fell: { my_team: clockOf(lane.towers?.ours), enemy: clockOf(lane.towers?.theirs) },
    // The two lane cores in professional games: how this pairing usually stands at 10:00, and where this game fell.
    ...(b ? { same_cores_in_pro_games: {
      my_side_core: key(b.hero), enemy_core: key(b.vs), pro_games: b.n,
      core_gold_difference_at_10_00: { mean: b.mean, quarter_of_games_below: b.p25, quarter_of_games_above: b.p75, this_game: b.actual },
      share_of_pro_games_my_side_core_was_ahead: share(Math.round(b.ahead * 100), 100),
      matchup: b.verdict, this_game_against_that_range: b.standing,
    } } : {}),
    // The player against the enemy lane core in public games of the player's rank bracket.
    ...(r ? { same_lane_in_public_games_of_this_bracket: {
      bracket: r.bracket, hero: key(r.hero), against: key(r.vs), lanes: r.n,
      share_won: share(Math.round(r.won * 100), 100), share_even: share(Math.round(r.even * 100), 100), share_lost: share(Math.round(r.lost * 100), 100), share_lost_badly: share(Math.round(r.stomped * 100), 100),
      matchup: r.verdict, source: 'STRATZ',
    } } : {}),
    note: 'Gold, XP, last hits and denies are the match data\'s per-minute values. Pro and public numbers are how the matchup usually goes, not what should have happened here.',
    gaps: [...turboLaneGaps, { topic: 'creeps', reason: 'no_creep_entities_in_trace' }, { topic: 'lane_positions_of_creep_waves', reason: 'not_in_data' }, ...(b ? [] : [{ topic: 'pro_lane_baseline', reason: 'too_few_pro_games_of_this_matchup' }]), ...(r ? [] : [{ topic: 'bracket_lane_baseline', reason: 'rank_unknown_or_too_few_lanes' }]), ...extraLaneGaps],
  };
}

/** The two sides' mean change from short to long games must differ by this much to say longer games favour one of them. */
const TIMING_SIDE_GAP = 0.03;
const points = (share) => Math.round(share * 1000) / 10;

/**
 * Which heroes of this match win more in shorter or in longer public games,
 * and the two sides next to each other. From the player's bracket when the
 * match data says what it is, else from all brackets together (stated).
 * What the data cannot say stays null: a hero with too few games in a group
 * has no win rate there, and a side with such a hero has no mean.
 */
export function lineupTiming(trace, _args = {}, ctx = {}) {
  const view = ctx.perspective == null ? null : trace.heroes.find((h) => h.key === slugOf(ctx.perspective)) ?? null;
  const me = view ? (ctx.match?.players ?? []).find((p) => p && p.hero_id === BY_SLUG.get(view.key)?.id) : null;
  const bracket = ctx.match ? reviewBracket(ctx.match.players, me ?? {}) : null;
  const side = (team) => {
    const heroes = trace.heroes.filter((h) => h.team === team).map((h) => {
      const id = BY_SLUG.get(h.key)?.id;
      const t = id == null ? null : heroTiming(id, bracket?.key ?? null);
      if (!t) return { hero: h.key, games: null, wins_more_in: null };
      return {
        hero: h.key, games: t.games, win_rate: t.win_rate,
        ...Object.fromEntries(TIMING_GROUPS.map((g) => [`win_rate_${g}`, t.by_length[g].win_rate])),
        change_from_short_to_long_games_in_points: t.short_to_long == null ? null : points(t.short_to_long),
        wins_more_in: t.wins_more_in,
      };
    });
    const where = (lean) => heroes.filter((x) => x.wins_more_in === lean).map((x) => x.hero);
    // A mean over fewer than the side's heroes would be a different thing: none then.
    const mean = (f) => (heroes.length && heroes.every((x) => Number.isFinite(f(x))) ? heroes.reduce((a, x) => a + f(x), 0) / heroes.length : null);
    const change = mean((x) => x.change_from_short_to_long_games_in_points);
    return {
      heroes,
      // "No clear lean" is no claim either way (under the gap, or within the noise) — not "wins as often in both".
      heroes_that_win_more_in_shorter_games: where('shorter_games'), heroes_that_win_more_in_longer_games: where('longer_games'), heroes_with_no_clear_lean: where('neither'), heroes_not_known: where(null),
      mean_win_rate_of_its_heroes: Object.fromEntries(TIMING_GROUPS.map((g) => { const m = mean((x) => x[`win_rate_${g}`]); return [g, m == null ? null : Math.round(m * 1000) / 1000]; })),
      mean_change: change == null ? null : Math.round(change * 10) / 10,
    };
  };
  const a = side(view ? view.team : 2); const b = side(view ? (view.team === 2 ? 3 : 2) : 3);
  const [ka, kb] = view ? ['my_team', 'enemy'] : ['radiant', 'dire'];
  const { mean_change: ca, ...sideA } = a; const { mean_change: cb, ...sideB } = b;
  const length = matchOverview(trace).duration;
  const gap = ca == null || cb == null ? null : ca - cb;
  const isTurbo = gameModeOf(ctx.match).is_turbo === true;
  return {
    ref: 'lineup_timing',
    ...(isTurbo ? { is_turbo: true } : {}),
    source: TIMING_SOURCE.source, patch: TIMING_SOURCE.patch, weeks: TIMING_SOURCE.weeks,
    bracket: bracket ? bracket.key : 'all', bracket_name: bracket ? (BRACKET_LABEL[bracket.key]?.[normalizeUiLang(ctx.lang)] ?? BRACKET_LABEL[bracket.key].en) : (normalizeUiLang(ctx.lang) === 'zh' ? '全部分段' : normalizeUiLang(ctx.lang) === 'ru' ? 'все рейтинги' : normalizeUiLang(ctx.lang) === 'es' ? 'todos los rangos' : 'all brackets'),
    // Whose medal it is read from: the player's own, the middle of the match's public medals, or none known (all brackets together).
    bracket_from: bracket ? (bracket.basis === 'player' ? 'the_players_medal' : 'the_medals_public_in_this_match') : 'no_medal_known',
    game_length_groups: { under_35_min: 'ended before 35:00', from_35_to_45_min: 'ended from 35:00 to 45:00', over_45_min: 'lasted 45:00 or more' },
    // Null when the replay does not show the game's end.
    this_game: length ? { length: length.clock, group: timingGroupOf(length.t) } : null,
    [ka]: sideA, [kb]: sideB,
    // One map per measure, keyed by side: the tool's own numbers, which a sentence may quote.
    mean_change_from_short_to_long_games_in_points: { [ka]: ca, [kb]: cb },
    longer_games_favour: gap == null ? null : Math.abs(gap) >= TIMING_SIDE_GAP * 100 ? (gap > 0 ? ka : kb) : 'neither',
    longer_games_favour_rule: `the side whose heroes' win rates rise more (or fall less) from games under 35 minutes to games of 45 or more, when the two sides' mean changes are at least ${TIMING_SIDE_GAP * 100} points apart; else neither`,
    note: 'Public games, each hero on its own: how five heroes work together and against the other five is not in these numbers, and a mean of five win rates is not a line-up\'s win rate. A hero that wins more in shorter games is a reason to look at what its team did early, not proof of a plan.',
    gaps: [
      ...(isTurbo ? [{ topic: 'turbo_mode_baselines', reason: 'turbo_mode_game_length_and_scaling_differ_from_standard_under_35_35_to_45_over_45_curves' }] : []),
      ...(bracket ? [] : [{ topic: 'rank_bracket', reason: ctx.match ? 'too_few_public_medals_in_this_match' : 'no_match_data_for_this_game' }]),
      ...(sideA.heroes_not_known.length || sideB.heroes_not_known.length ? [{ topic: 'hero_timing', reason: 'too_few_public_games_for_some_heroes' }] : []),
      { topic: 'line_up_synergy', reason: 'each_hero_measured_alone' },
      { topic: 'patch', reason: `measured_in_${TIMING_SOURCE.patch}` },
    ],
  };
}

const HERO = { type: 'string', description: 'Hero key as in match_overview, e.g. "beastmaster".' };
export const KNOWLEDGE_TOOLS = [
  {
    name: 'hero_abilities',
    description: "Valve's data on a hero's abilities for this game's patch (including Aghanim's Scepter and Aghanim's Shard granted abilities and upgrade effects): which is the ultimate, which are granted by Scepter or Shard (`granted_by`), damage type, whether each goes through spell immunity (Black King Bar), how it is dispelled, and official Scepter/Shard effect text (`aghanims_scepter`, `aghanims_shard`). Look here before saying what an ability, Aghanim's Scepter, or Aghanim's Shard can or cannot do — yours or an enemy's.",
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: heroAbilities,
  },
  // A hero's ability leveling timeline, level-6/10 distributions, maxed order, ultimate levels (skillBuild.js).
  SKILL_BUILD_TOOL,
  {
    name: 'pro_item_choices',
    description: 'What professional players and public players of this rank bracket and role build on this hero: the finished mid-game items with how often (and win rate in public games of this bracket and role, when known), and the items pros build clearly more often against each enemy hero of this match — each next to when this player first held it (null = never). Use it as a reference alongside build_check; say whether a share is from professional games or public games of the bracket when you quote it.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: proItemChoices,
  },
  {
    name: 'lane_report',
    description: 'The laning stage of a hero (use it for the player): who was in the lane, and per hero the last hits at 5:00 and 10:00, denies, gold and XP at 10:00, the lane\'s result and the rule it is called by, when each side\'s first tower fell, the player\'s deaths before 10:00, and how the lane went (how_the_lane_went, from the replay, with the lane and the heroes it was read over — the record may group them differently): the lane\'s gold gap before 10:00 split by source — last hits, kills and assists, gold lost on dying — and running every two minutes, the visits of heroes from outside the lane who exchanged damage in it and who died then, where the player spent the lane stage, and the player\'s early rotation trips away from their main lane (`my_rotations_before_10_00`: trips of 20 s+ with destination, power runes activated, wards placed, enemy deaths damaged, and lane partner deaths while away) — or, for a roaming hero in no single lane before 10:00, `roaming_before_10_00: true`, `my_lane_seconds_by_third` (seconds in top/mid/bot/base/dead/not_known), and `roaming_trips_before_10_00` (contiguous 20 s+ lane stays with enemy damage exchange, lane deaths, and own death, while `lane` stays null) — next to how the same core matchup usually stands at 10:00 in professional games and how the lane goes in public games of the player\'s bracket. Look here before saying anything about the lane. When the match data has no per-minute numbers it reads the lane, last hits, denies and the lane\'s result from the replay instead (read_from: replay; no XP, no pro or public baseline), and says what it could not read under gaps.',
    input_schema: { type: 'object', properties: { hero: HERO }, required: ['hero'], additionalProperties: false },
    run: laneReport,
  },
  // Who went to which lane and how each lane pairing usually goes (draftReport.js).
  DRAFT_TOOL,
  {
    name: 'lineup_timing',
    description: 'For the ten heroes of this match: each hero\'s win rate in public games of the player\'s bracket by how long the game lasted (under 35 minutes, 35 to 45, 45 or more), which heroes win more in shorter or in longer games, the two sides next to each other, and which group this game fell in. Use it for whether time was on the player\'s side or the enemy\'s. It measures each hero alone, not the line-up: say "public games" and name the heroes when you quote it.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    run: lineupTiming,
  },
  // When each side was ahead in gold, and what it took in that time (windowReport.js).
  WINDOW_TOOL,
  // What the other side was doing: who got richer when, and who stood by what the team took (farmReport.js).
  FARM_TOOL,
  // What the player was up against and what their build answered; when each side became strong (situationTools.js).
  ...SITUATION_TOOLS,
  // The state of the game around each fight and at any second: who was in it, what was ready, where the others were (fightReport.js).
  ...FIGHT_TOOLS,
  // Every push on a building: who hit it, who of its owners was near, where the rest were (siegeReport.js).
  SIEGE_TOOL,
  // Every Roshan (an Aegis pickup): who took it, who was there, what the Aegis bought (roshanReport.js).
  ROSHAN_TOOL,
  // The fights that moved the team's chance to win the most, and where the player was (keyMoments.js).
  KEY_MOMENTS_TOOL,
  // The wards a hero placed and the other side's they killed (wardReport.js).
  WARD_TOOL,
  // What a hero gave their own side: abilities and items used on allies (saveReport.js).
  SAVE_TOOL,
  // The moments a side had a choice: what it did with each fight it won (decisionPoints.js).
  DECISION_TOOL,
  // The replay's own rows and one hero over a window, to check a fact (replayQuery.js).
  ...REPLAY_QUERY_TOOLS,
  // Dota knowledge to look up instead of recall: items, heroes, matchups, patch notes (referenceTools.js).
  ...REFERENCE_TOOLS,
];
