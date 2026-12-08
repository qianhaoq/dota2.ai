/**
 * draft_report: who went to which lane, and how each pairing in a lane usually goes — the lane matchups of the draft,
 * told from one hero's side (use the player). #437 P3.
 *
 * - Lanes from the replay (laneOf, laneFromReplay.js): the third of the map a hero spent 60% of the lane stage in. A
 *   hero in no single lane is listed with their share in each lane, and under each lane they spent PART_TIME_SHARE
 *   of it in (a support splitting two lanes, as lane_report reads it); one whose positions are
 *   missing is "not known", never placed.
 * - A solo lane: one hero of a side in it, counting part-time sharers (a mid, or an offlane core alone against two).
 * - Each pairing of a hero of the player's side with a hero of the other side in the same lane: how their lanes went
 *   when they met and how the hero does against that enemy, in public games (STRATZ) of the player's bracket — the
 *   same numbers hero_matchup gives. With the bracket not known, each bracket's reading, so none is picked for it.
 *
 * Public games, not this game: a pairing "unfavoured" there is how the draft usually stands, not what happened here.
 * Strengths over time (levels, items) are power_spikes'; game length is lineup_timing's.
 */
import { loadDataJson } from '../data/jsonLoader.js';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { realDeaths } from '../../packages/review-engine/src/trace/index.js';
import { buildScoreboard } from './scoreboard.js';
import { THREAT_TAGS } from '../data/reference/knowledge.js';
import { BRACKETS, BRACKET_LABEL, RANK_SOURCE, heroVsRank, laneVsRank, reviewBracket } from '../data/reference/matchupsRank.js';
import { LANE_END, LANE_FROM, laneOf } from './laneFromReplay.js';
import { PART_TIME_SHARE, laneShare, sharedLane } from './laneProcess.js';
import { inferTeamRolesFromReplay } from './roleFromReplay.js';
import { patchForGame } from './patchData.js';
import { buildTeamStructure } from './draftStructure.js';
import { normalizeUiLang } from '../aiLanguage.js';
import { kbHero, kbMatchBrief, kbMeta, kbPatchCompatibility } from '../data/kb/query.js';

let _heroConstById = null;
const heroConstById = () => (_heroConstById ??= new Map(Object.values(loadDataJson('constants/heroes.json')).map((h) => [h.id, h])));
const ATTR_NAME = { str: 'strength', agi: 'agility', int: 'intelligence', all: 'universal' };
const DMG_WORD = { P: 'physical', M: 'magical', U: 'pure' };
const GOLD_SOLD = 6;

const LANE_NAME = { 1: 'bot', 2: 'mid', 3: 'top' };
const pct = (x) => Math.round(x * 1000) / 10;
const slugOf = (hero) => String(hero ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s-]+/g, '_');
const third = (x, y) => { const d = y - x; return Math.abs(d) < 2200 ? 2 : d > 0 ? 3 : 1; };
const inBase = (x, y) => (x > 4200 && y > 3800) || (x < -4600 && y < -4200);

function curatedTraits(internalSlug) {
  if (!internalSlug) return [];
  return Object.entries(THREAT_TAGS).filter(([, list]) => list.includes(internalSlug)).map(([tag]) => tag);
}

/** Running last hits before `at` from `trace.creep_kills`, or null if rows lack running counts. */
function replayLastHitsBefore(trace, nameIx, at) {
  let v = 0; let rows = 0; let counted = false;
  for (const r of trace.creep_kills) {
    if (r[1] !== nameIx || r[0] >= at) continue;
    rows += 1;
    if (Number.isInteger(r[3])) { v = r[3]; counted = true; }
  }
  return rows && !counted ? null : v;
}

/** Positive gold earned before minute 10 from `trace.gold` (excluding selling and 600g pre-horn starting purse). */
function replayGoldBefore10(trace, nameIx) {
  let sum = 0;
  for (const g of trace.gold) {
    if (g[1] === nameIx && g[0] < LANE_END / 60 && g[2] !== GOLD_SOLD && !(g[2] === 0 && g[0] < 0) && g[3] > 0) sum += g[3];
  }
  return sum;
}

/** The share of hero i's living lane-stage seconds outside base in each lane ({ bot, mid, top }), or null without any. */
function laneShares(trace, i) {
  const st = trace.states?.[i]; if (!st) return null;
  const c = { 1: 0, 2: 0, 3: 0 }; let n = 0;
  for (let s = LANE_FROM; s < LANE_END; s += 1) {
    const k = s - trace.t0;
    if (st.alive?.[k] !== 1 || st.x?.[k] == null || st.y?.[k] == null || inBase(st.x[k], st.y[k])) continue;
    c[third(st.x[k], st.y[k])] += 1; n += 1;
  }
  return n ? Object.fromEntries([1, 2, 3].map((l) => [LANE_NAME[l], Math.round((c[l] / n) * 100) / 100])) : null;
}

export function draftReport(trace, args = {}, ctx = {}) {
  const slug = slugOf(args.hero);
  const h = trace.heroes.findIndex((x) => x.key === slug);
  if (h < 0) return { error: 'unknown_hero', heroes: trace.heroes.map((x) => x.key) };
  const team = trace.heroes[h].team;
  const side = (i) => (trace.heroes[i].team === team ? 'my_team' : 'enemy');
  const key = (i) => trace.heroes[i].key;
  const lanes = trace.heroes.map((_, i) => laneOf(trace, i));
  const all = trace.heroes.map((_, i) => i);
  const shares = all.map((i) => (lanes[i] === null ? laneShares(trace, i) : null));

  // The bracket the numbers are read in: the player's medal, else the match's median public medal (as hero_matchup).
  const me = (ctx.match?.players ?? []).find((p) => p && p.hero_id === heroByKey(slug)?.id) ?? {};
  const known = ctx.match ? reviewBracket(ctx.match.players ?? [], me) : null;
  const brackets = known ? [known.key] : BRACKETS;
  const lang = normalizeUiLang(ctx.lang);

  // Per-hero 1–5 position inference: prefer OpenDota parsed lane roles (buildScoreboard), else infer from replay.
  let scoreboard = null;
  if (ctx.match) {
    try { scoreboard = buildScoreboard(ctx.match); } catch { scoreboard = null; }
  }
  const replayRolesByTeam = new Map();
  const teamRoles = (tm) => {
    if (!replayRolesByTeam.has(tm)) replayRolesByTeam.set(tm, inferTeamRolesFromReplay(trace, tm, ctx.match).roles);
    return replayRolesByTeam.get(tm);
  };
  const positionOf = (i) => {
    const hInfo = heroByKey(key(i));
    if (scoreboard && hInfo?.id != null) {
      const p = scoreboard.players.find((x) => x.hero?.id === hInfo.id);
      const role = p?.role ?? null;
      if (role?.source === 'lanes' && Number.isInteger(role.pos)) return role.pos;
    }
    const rep = teamRoles(trace.heroes[i].team)?.get(i) ?? null;
    return Number.isInteger(rep?.pos) ? rep.pos : null;
  };
  const pd = patchForGame(trace.match_id, ctx.match);
  const kbTargetPatch = kbMeta(ctx.kbOpts)?.target_patch ?? null;
  const kbScope = kbPatchCompatibility(pd, kbTargetPatch);
  const CONTROL_VAL_RE = /stun|slow|silence|root|taunt|fear|hex|sleep|disarm|channel|cast_point/i;
  const controlValuesOf = (vals) => {
    if (!Array.isArray(vals) || !vals.length) return [];
    const out = [];
    for (const v of vals) {
      if (!v || typeof v !== 'object') continue;
      const keyStr = `${v.label ?? ''} ${v.key ?? ''}`;
      if (!CONTROL_VAL_RE.test(keyStr)) continue;
      const valStr = Array.isArray(v.value) ? v.value.join('/') : String(v.value ?? '');
      if (!valStr) continue;
      out.push(`${v.label ?? v.key}: ${valStr}`);
      if (out.length >= 3) break;
    }
    return out;
  };
  const signatureAbilitiesOf = (heroId, heroSlug) => {
    if (heroId == null || typeof pd?.heroAbilities !== 'function') return null;
    const abList = pd.heroAbilities(heroId);
    if (!Array.isArray(abList)) return null;
    const kbH = kbScope.usable && heroSlug ? kbHero(heroSlug, ctx.kbOpts) : null;
    const kbAbByKey = new Map();
    for (const ab of (kbH && !kbH.error && Array.isArray(kbH.hero?.abilities) ? kbH.hero.abilities : [])) {
      kbAbByKey.set(ab.key, ab);
      for (const alias of Array.isArray(ab.aliases) ? ab.aliases : []) {
        if (!kbAbByKey.has(alias)) kbAbByKey.set(alias, ab);
      }
    }
    return abList.map((ab) => {
      const controlValues = controlValuesOf(ab.vals);
      const kbAb = kbAbByKey.get(ab.id) ?? null;
      const grantedTag = ab.granted_by === 'scepter'
        ? 'with_scepter'
        : ab.granted_by === 'shard'
          ? 'with_shard'
          : null;
      return {
        ability: ab.id,
        name: ab[lang] ?? ab.en ?? ab.id,
        ...(ab.ult ? { ultimate: true } : {}),
        ...(grantedTag ? { granted_by: grantedTag } : {}),
        ...(ab.dmg && DMG_WORD[ab.dmg] ? { damage_type: DMG_WORD[ab.dmg] } : {}),
        ...(ab.pierces === true ? { pierces_bkb: true } : {}),
        ...(ab.dispel === 'strong' ? { dispel: 'strong' } : {}),
        ...(Array.isArray(ab.behavior) && ab.behavior.length ? { behavior: ab.behavior } : {}),
        ...(Array.isArray(kbAb?.control_types) && kbAb.control_types.length ? { control_types: kbAb.control_types } : {}),
        ...(Array.isArray(kbAb?.save_defense_types) && kbAb.save_defense_types.length ? { save_defense_types: kbAb.save_defense_types } : {}),
        ...(controlValues.length ? { control_values: controlValues } : {}),
      };
    });
  };
  const lineupEntry = (i) => {
    const k = key(i);
    const hInfo = heroByKey(k);
    const c = hInfo?.id != null ? heroConstById().get(hInfo.id) ?? null : null;
    return {
      hero: k,
      ...(trace.heroes[i]?.facet != null ? { facet: trace.heroes[i].facet } : {}),
      inferred_position: positionOf(i),
      primary_attribute: c?.primary_attr ? (ATTR_NAME[c.primary_attr] ?? c.primary_attr) : null,
      attack_type: typeof c?.attack_type === 'string' ? c.attack_type.toLowerCase() : null,
      attack_range: Number.isFinite(c?.attack_range) ? c.attack_range : null,
      roles: Array.isArray(c?.roles) ? c.roles : null,
      traits: curatedTraits(hInfo?.internalSlug ?? k),
      signature_abilities: signatureAbilitiesOf(hInfo?.id ?? null, hInfo?.internalSlug ?? k),
    };
  };
  const lineups = {
    my_team: all.filter((i) => side(i) === 'my_team').map(lineupEntry),
    enemy: all.filter((i) => side(i) === 'enemy').map(lineupEntry),
  };
  const teamStructure = {
    data_patch: pd.name,
    data_patch_exact: pd.exact,
    my_team: buildTeamStructure(lineups.my_team.map((x) => x.hero), pd, lang),
    enemy: buildTeamStructure(lineups.enemy.map((x) => x.hero), pd, lang),
    note: 'damage_profile_abilities counts Valve ability entries by damage type and is NOT the team\'s actual physical vs magical damage output share; use hero roles, attack_range, signature_abilities, and bkb_piercing_abilities for 5v5 draft analysis.',
  };
  const unknownPositions = [...lineups.my_team, ...lineups.enemy].filter((x) => x.inferred_position == null).map((x) => x.hero);

  // Per-lane 10:00 factual metrics (deaths, gold, last hits).
  const hasDeaths = Array.isArray(trace.deaths);
  const earlyDeaths = hasDeaths ? realDeaths(trace).filter((d) => d[0] < LANE_END) : [];
  const nameIx = (i) => trace.names.indexOf(trace.heroes[i].npc);
  const matchPlayersByHeroId = new Map((ctx.match?.players ?? []).filter((p) => p && Number.isInteger(p.hero_id)).map((p) => [p.hero_id, p]));
  const hasReplayGold = Array.isArray(trace.gold);
  const hasReplayCreeps = Array.isArray(trace.creep_kills);
  const myTeamNotKnown = all.some((i) => lanes[i] === undefined && side(i) === 'my_team');
  const enemyNotKnown = all.some((i) => lanes[i] === undefined && side(i) === 'enemy');
  let anyLaneEconomyUnknown = false;
  let anyReplayLaneGold = false;
  let anyUnequalReplayLaneGold = false;
  let anyReplayLaneLastHits = false;

  const laneAt10 = (mine, theirs) => {
    const countDeaths = (indices) => {
      const npcSet = new Set(indices.map(nameIx).filter((nx) => nx >= 0));
      return earlyDeaths.filter((d) => npcSet.has(d[1])).length;
    };
    const myDeaths = !hasDeaths || myTeamNotKnown ? null : countDeaths(mine);
    const enemyDeaths = !hasDeaths || enemyNotKnown ? null : countDeaths(theirs);
    const laneHeroes = [...mine, ...theirs];
    if (myTeamNotKnown || enemyNotKnown || !laneHeroes.length) {
      anyLaneEconomyUnknown = true;
      return {
        my_team_deaths_before_10_00: myDeaths,
        enemy_deaths_before_10_00: enemyDeaths,
        my_team_gold: null,
        enemy_gold: null,
        gold_diff: null,
        my_team_last_hits: null,
        enemy_last_hits: null,
        source: null,
      };
    }
    const matchRows = laneHeroes.map((i) => {
      const id = heroByKey(key(i))?.id;
      const p = id != null ? matchPlayersByHeroId.get(id) ?? null : null;
      return [i, p];
    });
    const allMatchRecord = matchRows.every(([, p]) => p && Array.isArray(p.gold_t) && Number.isFinite(p.gold_t[10]) && Array.isArray(p.lh_t) && Number.isFinite(p.lh_t[10]));
    if (allMatchRecord) {
      const byIdx = new Map(matchRows);
      const myGold = mine.reduce((s, i) => s + byIdx.get(i).gold_t[10], 0);
      const enemyGold = theirs.reduce((s, i) => s + byIdx.get(i).gold_t[10], 0);
      const myLh = mine.reduce((s, i) => s + byIdx.get(i).lh_t[10], 0);
      const enemyLh = theirs.reduce((s, i) => s + byIdx.get(i).lh_t[10], 0);
      return {
        my_team_deaths_before_10_00: myDeaths,
        enemy_deaths_before_10_00: enemyDeaths,
        my_team_gold: myGold,
        enemy_gold: enemyGold,
        gold_diff: myGold - enemyGold,
        my_team_last_hits: myLh,
        enemy_last_hits: enemyLh,
        source: 'match_record',
      };
    }
    const traceEnd = Number.isFinite(trace.t0) && Number.isFinite(trace.n) ? trace.t0 + trace.n - 1 : null;
    const reached10 = traceEnd == null ? true : traceEnd >= LANE_END;
    if (reached10 && hasReplayGold && hasReplayCreeps) {
      const lhMap = new Map(laneHeroes.map((i) => [i, replayLastHitsBefore(trace, nameIx(i), LANE_END)]));
      if (laneHeroes.every((i) => lhMap.get(i) != null)) {
        const myGold = mine.reduce((s, i) => s + replayGoldBefore10(trace, nameIx(i)), 0);
        const enemyGold = theirs.reduce((s, i) => s + replayGoldBefore10(trace, nameIx(i)), 0);
        const myLh = mine.reduce((s, i) => s + lhMap.get(i), 0);
        const enemyLh = theirs.reduce((s, i) => s + lhMap.get(i), 0);
        // Replay combat-log gold omits passive income: it cancels in gold_diff only when both
        // sides have the same number of heroes in the lane, never in a 1v2 solo-vs-duo lane.
        // Replay creep_kills running counts are lower bounds (summon kills appear only on the
        // hero's next own last hit, matching laneFromReplay.js).
        anyReplayLaneGold = true;
        anyReplayLaneLastHits = true;
        const equalHeadcount = mine.length === theirs.length;
        if (!equalHeadcount) anyUnequalReplayLaneGold = true;
        return {
          my_team_deaths_before_10_00: myDeaths,
          enemy_deaths_before_10_00: enemyDeaths,
          my_team_gold: myGold,
          enemy_gold: enemyGold,
          gold_diff: equalHeadcount ? myGold - enemyGold : null,
          my_team_last_hits: myLh,
          enemy_last_hits: enemyLh,
          source: 'replay',
          passive_income_omitted: true,
          last_hits_are_lower_bounds: true,
        };
      }
    }
    anyLaneEconomyUnknown = true;
    return {
      my_team_deaths_before_10_00: myDeaths,
      enemy_deaths_before_10_00: enemyDeaths,
      my_team_gold: null,
      enemy_gold: null,
      gold_diff: null,
      my_team_last_hits: null,
      enemy_last_hits: null,
      source: null,
    };
  };

  const pair = (a, b, isMyLane = false) => {
    const ida = heroByKey(key(a))?.id; const idb = heroByKey(key(b))?.id;
    const rows = brackets.map((br) => {
      const l = ida && idb ? laneVsRank(ida, idb, br) : null; const w = ida && idb ? heroVsRank(ida, idb, br) : null;
      if (known) {
        return {
          bracket: BRACKET_LABEL[br][lang],
          lane_when_they_met: l ? { lanes: l.n, won: pct(l.won), even: pct(l.even), lost: pct(l.lost), own_lanes_won: pct(l.base.won), own_lanes_lost: pct(l.base.lost), reading: l.verdict } : null,
          game: w ? { games: w.n, win_rate: pct(w.wr), own_win_rate: pct(w.base), reading: w.verdict } : null,
        };
      }
      if (isMyLane) {
        return {
          bracket: BRACKET_LABEL[br][lang],
          lane_when_they_met: l ? { lanes: l.n, won: pct(l.won), lost: pct(l.lost), reading: l.verdict } : null,
          game: w ? { games: w.n, win_rate: pct(w.wr), reading: w.verdict } : null,
        };
      }
      return {
        bracket: BRACKET_LABEL[br][lang],
        lane_reading: l ? l.verdict : null,
        game_reading: w ? w.verdict : null,
      };
    });
    return { hero: key(a), against: key(b), ...(known ? rows[0] : { by_bracket: rows }) };
  };

  const laneList = [1, 2, 3].map((l) => {
    const mine = all.filter((i) => lanes[i] === l && side(i) === 'my_team');
    const theirs = all.filter((i) => lanes[i] === l && side(i) === 'enemy');
    // Heroes in no single lane who spent PART_TIME_SHARE of the lane stage here shared it (as lane_report reads it).
    // Read as lane_report reads it (laneProcess.js): with missing positions that could tip it, it is not settled.
    const part = all.filter((i) => lanes[i] === null && sharedLane(trace, i, l) === true);
    const maybe = all.filter((i) => lanes[i] === null && sharedLane(trace, i, l) === null);
    // A lane only part-time sharers were in is still a lane (two supports splitting it, say).
    if (!mine.length && !theirs.length && !part.length) return null;
    const count = (who, list) => list.length + part.filter((i) => side(i) === who).length;
    // Solo is not known for a side with a hero who may or may not have shared the lane.
    // Solo is not known for a side with a hero who may have been in the lane: one who may have shared it part-time,
    // or one whose lane is not known at all — unless two heroes of that side are known to have been in it.
    const unsure = (who) => maybe.some((i) => side(i) === who) || all.some((i) => lanes[i] === undefined && side(i) === who);
    const solo = (who, list) => (unsure(who) ? (count(who, list) >= 2 ? false : null) : count(who, list) === 1);
    const isMyLane = mine.includes(h) || part.includes(h);
    return {
      lane: LANE_NAME[l],
      ...(mine.includes(h) ? { my_lane: true } : {}),
      my_team: mine.map(key), enemy: theirs.map(key),
      ...(part.length ? { shared_part_time_by: part.map((i) => ({ hero: key(i), side: side(i), share_of_lane_stage_here: Math.round(laneShare(trace, i, l) * 100) / 100 })) } : {}),
      ...(maybe.length ? { may_have_shared_part_time: maybe.map((i) => ({ hero: key(i), side: side(i) })) } : {}),
      // Solo: one hero of that side, counting those who shared the lane part-time; null when that is not settled.
      solo: { my_team: solo('my_team', mine), enemy: solo('enemy', theirs) },
      at_10_00: laneAt10(mine, theirs),
      // Every hero of the player's side in the lane against every enemy in it, part-time sharers included (marked).
      pairings: [...mine, ...part.filter((i) => side(i) === 'my_team')].flatMap((a) => [...theirs, ...part.filter((i) => side(i) === 'enemy')]
        .map((b) => ({ ...pair(a, b, isMyLane), ...(part.includes(a) || part.includes(b) ? { part_time: true } : {}) }))),
    };
  }).filter(Boolean);

  const noLane = all.filter((i) => lanes[i] === null);
  const notKnown = all.filter((i) => lanes[i] === undefined);
  const pairs = laneList.flatMap((l) => l.pairings);
  const anyNumber = pairs.some((p) => (p.by_bracket ?? [p]).some((r) => r.lane_when_they_met || r.game || r.lane_reading || r.game_reading));
  const useStrictAllIds = typeof pd?.heroAllAbilities === 'function' || typeof pd?.heroAllAbilityIds === 'function';
  const allowedAbilitiesByHero = kbScope.usable && (useStrictAllIds || typeof pd?.heroAbilities === 'function')
    ? new Map(
      all.map((i) => {
        const k = key(i);
        const hInfo = heroByKey(k);
        if (hInfo?.id == null) return [hInfo?.internalSlug ?? k, null];
        if (typeof pd.heroAllAbilities === 'function') {
          const allList = pd.heroAllAbilities(hInfo.id);
          return [hInfo.internalSlug ?? k, Array.isArray(allList) ? new Set(allList.map((a) => a.id)) : null];
        }
        if (typeof pd.heroAllAbilityIds === 'function') {
          const allSet = pd.heroAllAbilityIds(hInfo.id);
          return [hInfo.internalSlug ?? k, allSet instanceof Set ? allSet : null];
        }
        const list = pd.heroAbilities(hInfo.id);
        return [hInfo.internalSlug ?? k, Array.isArray(list) ? new Set(list.map((a) => a.id)) : null];
      }).filter(([, set]) => set != null),
    )
    : null;
  const releaseAbilityFlagsByHero = kbScope.usable && (typeof pd?.heroAllAbilities === 'function' || typeof pd?.heroAbilities === 'function')
    ? new Map(
      all.map((i) => {
        const k = key(i);
        const hInfo = heroByKey(k);
        const list = hInfo?.id != null
          ? (typeof pd.heroAllAbilities === 'function' ? pd.heroAllAbilities(hInfo.id) : pd.heroAbilities(hInfo.id))
          : null;
        return [hInfo?.internalSlug ?? k, Array.isArray(list) ? new Map(list.map((a) => [a.id, a])) : null];
      }).filter(([, map]) => map != null),
    )
    : null;
  const matchKbInteractions = kbScope.usable
    ? kbMatchBrief(
      all.map((i) => ({ key: key(i), side: i === h ? 'me' : side(i) === 'my_team' ? 'ally' : 'enemy' })),
      {
        ...ctx.kbOpts,
        ...(allowedAbilitiesByHero ? { allowedAbilitiesByHero, strictAllAbilities: useStrictAllIds } : {}),
        ...(releaseAbilityFlagsByHero ? { releaseAbilityFlagsByHero } : {}),
      },
    )
    : null;
  const kbPatchGap = !kbTargetPatch
    ? [{ topic: 'match_kb_interactions', reason: 'kb_not_available' }]
    : !kbScope.usable
      ? [{ topic: 'match_kb_interactions', reason: kbScope.reason }]
      : !matchKbInteractions
        ? [{ topic: 'match_kb_interactions', reason: 'kb_not_available' }]
        : kbScope.reason
          ? [{ topic: 'match_kb_interactions', reason: kbScope.reason }]
          : [];
  return {
    ref: `draft:${slug}`, hero: slug,
    told_from: { hero: slug, note: 'my_team is this hero\'s team' },
    lineups,
    team_structure: teamStructure,
    match_kb_interactions: matchKbInteractions,
    lanes: laneList,
    in_no_single_lane: noLane.map((i) => ({ hero: key(i), side: side(i), share_of_lane_stage_by_lane: shares[i] })),
    ...(notKnown.length ? { lane_not_known: notKnown.map(key) } : {}),
    bracket_basis: known ? (known.basis === 'player' ? 'the player\'s medal' : 'the median public medal of the match') : 'not known: every bracket',
    lane_rule: `lane = the third of the map a hero spent 60% or more of their living seconds in between 1:00 and 10:00, from the replay; a hero in no single lane who spent ${PART_TIME_SHARE * 100}% or more of it in a lane shared that lane part-time (shared_part_time_by); solo = one hero of that side in the lane, counting those; when at_10_00.source is "replay", gold totals omit passive income (gold_diff is null on unequal lane headcounts) and last hits are lower bounds (summon kills appear only on the hero's next own last hit)`,
    reading_rule: 'lane_when_they_met: how the hero\'s lane went when it met that enemy (won / even / lost shares; own_lanes_won / own_lanes_lost: the hero\'s lanes against everyone); game: the hero\'s win rate with that enemy on the other team against its own. "reading" is favoured / unfavoured only two standard errors from the hero\'s own (100+ games, 50+ lanes). Public games, not this game.',
    source: `${RANK_SOURCE.attribution?.en ?? 'STRATZ'}; public matches of ${RANK_SOURCE.patch}, ${RANK_SOURCE.weeks?.count ?? '?'} weeks to ${RANK_SOURCE.weeks?.to ?? '?'}`,
    gaps: [
      ...(notKnown.length ? [{ topic: 'lanes', reason: 'a_hero_s_lane_stage_positions_not_in_trace', heroes: notKnown.map(key) }] : []),
      ...(laneList.some((x) => x.may_have_shared_part_time) ? [{ topic: 'part_time_sharing', reason: 'missing_positions_could_tip_it', heroes: [...new Set(laneList.flatMap((x) => (x.may_have_shared_part_time ?? []).map((m) => m.hero)))] }] : []),
      ...(pairs.length && !anyNumber ? [{ topic: 'pairings', reason: 'too_few_public_games' }] : []),
      ...(known ? [] : [{ topic: 'bracket', reason: 'not_known' }]),
      ...(unknownPositions.length ? [{ topic: 'positions', reason: 'inferred_position_not_settled_for_all_heroes', heroes: unknownPositions }] : []),
      ...kbPatchGap,
      ...(anyLaneEconomyUnknown ? [{ topic: 'lane_at_10_00', reason: notKnown.length ? 'a_hero_s_lane_stage_positions_not_in_trace' : 'no_lane_economy_in_match_record_or_trace' }] : []),
      ...(anyReplayLaneGold ? [{ topic: 'lane_gold_at_10_00', reason: 'replay_gold_log_omits_passive_income' }] : []),
      ...(anyUnequalReplayLaneGold ? [{ topic: 'lane_gold_diff_at_10_00', reason: 'unequal_lane_headcount_with_replay_gold_log' }] : []),
      ...(anyReplayLaneLastHits ? [{ topic: 'lane_last_hits_at_10_00', reason: 'replay_last_hits_are_lower_bounds_summon_kills_appear_on_next_hero_kill' }] : []),
      ...(!hasDeaths ? [{ topic: 'lane_deaths_before_10_00', reason: 'no_deaths_in_trace' }] : []),
    ],
  };
}

export const DRAFT_TOOL = {
  name: 'draft_report',
  description: 'The draft as it was played, told from a hero\'s side (use the player): both teams\' `lineups` with inferred 1–5 positions, primary attribute, attack type, Valve roles, and curated threat traits; which heroes went to which lane (from the replay), which lanes were solo, per-lane `at_10_00` results (deaths before 10:00, team gold, gold diff, and last hits from match record or replay), the heroes in no single lane and where they spent most of the lane stage, and for every pairing of a hero of the player\'s side with an enemy in the same lane, how their lanes went when they met and how the hero does against that enemy in public games of the player\'s bracket. Use it for lineup roles, matchup traits, and all three lanes\' 10:00 outcomes before saying why a lane or the game went as it did. Public games, not this game; strengths over time are power_spikes\', game length lineup_timing\'s.',
  input_schema: { type: 'object', properties: { hero: { type: 'string', description: 'Hero key as in match_overview. Use the player\'s hero.' } }, required: ['hero'], additionalProperties: false },
  run: draftReport,
};
