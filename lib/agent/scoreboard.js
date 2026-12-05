/**
 * Pure factual match scoreboard and OpenDota laning / role extraction.
 *
 * No IO, no clock, no LLM, no rule-engine findings/verdicts.
 * Input: a raw OpenDota / STRATZ / Steam GC match payload.
 * Output: `dota2.ai/scoreboard@1` — match metadata, 10 players with hero/items/stats/role,
 * minute-by-minute gold lead (when parsed), key-item completion timestamps, and honest data_gaps.
 */
import { lazyDataJson, loadDataJson } from '../data/jsonLoader.js';
import { isMatchParsed } from '../../packages/review-engine/src/matchParse.js';
import { powerSpikes } from '../data/reference/spikes.js';
import { laneBaseline } from '../data/reference/matchups.js';
import { laneVsRank, reviewBracket } from '../data/reference/matchupsRank.js';
import { isBuildingKill } from '../data/reference/objectives.js';

const NAMES = lazyDataJson('reference/data/names.json');

export const SCOREBOARD_SCHEMA = 'dota2.ai/scoreboard@1';
export const TURBO_GAME_MODE = 23;

/**
 * Factual Dota 2 game_mode extraction honoring "Unknown is not false":
 * returns `{ game_mode: number, is_turbo: boolean }` when established, or `{ game_mode: null, is_turbo: null }`.
 */
export function gameModeOf(match) {
  const gm = match?.game_mode;
  if (Number.isInteger(gm) && gm > 0) {
    return { game_mode: gm, is_turbo: gm === TURBO_GAME_MODE };
  }
  return { game_mode: null, is_turbo: null };
}

const CDN = 'https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react';
const t = (en, zh) => ({ en, zh });

const PATCHES = { 58: '7.39', 59: '7.40', 60: '7.41', 61: '7.42' };
const MODES = {
  1: t('All Pick', '全英雄选择'),
  2: t("Captains Mode", '队长模式'),
  3: t('Random Draft', '随机征召'),
  4: t('Single Draft', '单一征召'),
  5: t('All Random', '全部随机'),
  16: t("Captains Draft", '队长征召'),
  18: t('Ability Draft', '技能征召'),
  22: t('All Pick', '全英雄选择'),
  23: t('Turbo', '加速模式'),
};

/** Game mode label, or null for modes with no label. */
export const modeLabel = (id) => MODES[id] ?? null;

export function heroInfo(heroId) {
  const h = NAMES.heroes[String(heroId)];
  if (!h) return { id: heroId, en: `Hero ${heroId}`, zh: `英雄 ${heroId}`, slug: '', roles: [], img: null, icon: null };
  return {
    id: heroId, en: h.en, zh: h.zh, slug: h.slug, roles: h.roles, attack: h.attack,
    img: `${CDN}/heroes/${h.slug}.png`, icon: `${CDN}/heroes/icons/${h.slug}.png`,
  };
}

let _itemById = null;
const itemById = () => (_itemById ??= new Map(Object.entries(loadDataJson('reference/data/names.json').items ?? {}).map(([key, v]) => [v.id, key])));

export function itemInfo(key) {
  const it = NAMES.items[key];
  if (!it) return { key, en: key, zh: key, cost: 0, img: null };
  return { key, en: it.en, zh: it.zh, cost: it.cost, img: `${CDN}/items/${key}.png` };
}

const itemKeyById = (id) => (id ? itemById().get(id) ?? null : null);

export function isParsed(match) {
  return isMatchParsed(match);
}

/** Field-level gaps: a partial overlay may bring some fields but not others. */
export function dataGaps(match) {
  const ps = Array.isArray(match?.players) ? match.players : [];
  const any = (fn) => ps.some(fn);
  const arr = (v) => Array.isArray(v) && v.length > 0;
  const gaps = [];
  if (!any((p) => arr(p.gold_t) && arr(p.lh_t))) gaps.push(t('Laning (last hits, gold at 10:00)', '对线期（10 分钟正补、经济）'));
  if (!any((p) => arr(p.deaths_log) || arr(p.kills_log))) gaps.push(t('When and to whom you died', '死亡的时间与击杀者'));
  if (!any((p) => arr(p.purchase_log))) gaps.push(t('Item purchase timings and sold items', '出装时间与卖掉的装备'));
  if (!arr(match?.radiant_gold_adv) || !arr(match?.teamfights)) gaps.push(t('Gold graph, team fights, towers and Roshan', '经济曲线、团战、推塔与肉山'));
  if (!any((p) => p.obs_placed != null)) gaps.push(t('Wards and detection', '视野与反隐'));
  if (ps.length > 0 && !any((p) => p.benchmarks && typeof p.benchmarks === 'object' && Object.keys(p.benchmarks).length > 0)) {
    gaps.push(t('How your numbers rank against other players of the same hero (percentiles)', '你的数据在同英雄玩家中的百分位排名'));
  }
  return gaps;
}

const KIND_LABEL = { core: t('Core', '核心'), support: t('Support', '辅助') };
const POS_LABEL = {
  1: t('Pos 1 · carry', '1 号位 · 大哥'),
  2: t('Pos 2 · mid', '2 号位 · 中单'),
  3: t('Pos 3 · offlane', '3 号位 · 劣势路'),
  4: t('Pos 4 · soft support', '4 号位 · 游走辅助'),
  5: t('Pos 5 · hard support', '5 号位 · 保姆'),
};

const isRadiantPlayer = (p) => (
  typeof p?.isRadiant === 'boolean'
    ? p.isRadiant
    : Number.isInteger(p?.player_slot)
      ? p.player_slot < 128
      : false
);

export function inferRoles(players, parsed) {
  const roles = new Array(players.length).fill(null);
  for (const radiant of [true, false]) {
    const team = players.map((p, i) => ({ p, i })).filter(({ p }) => isRadiantPlayer(p) === radiant);
    const farmScore = ({ p }) => {
      const r = heroInfo(p.hero_id).roles;
      return (p.gold_per_min ?? 0) * (r.includes('Support') && !r.includes('Carry') ? 0.85 : 1);
    };
    const byFarm = [...team].sort((a, b) => farmScore(b) - farmScore(a));
    const lanesKnown = parsed && team.length === 5 && team.every(({ p }) => [1, 2, 3, 4].includes(p.lane_role));
    let assigned = false;
    if (lanesKnown) {
      const lane = (n) => team.filter(({ p }) => p.lane_role === n && !p.is_roaming)
        .sort((a, b) => (b.p.gold_per_min ?? 0) - (a.p.gold_per_min ?? 0));
      const safe = lane(1); const mid = lane(2); const off = lane(3);
      const pos = new Map();
      if (safe[0]) pos.set(safe[0].i, 1);
      if (mid[0]) pos.set(mid[0].i, 2);
      if (off[0]) pos.set(off[0].i, 3);
      const rest = team.filter(({ i }) => !pos.has(i));
      for (const r of rest) {
        const onSafe = r.p.lane_role === 1 && !r.p.is_roaming;
        pos.set(r.i, onSafe ? 5 : 4);
      }
      const counts = [1, 2, 3, 4, 5].map((n) => [...pos.values()].filter((v) => v === n).length);
      if (counts.every((c) => c === 1)) {
        for (const [i, n] of pos) {
          roles[i] = { pos: n, kind: n <= 3 ? 'core' : 'support', confidence: 'high', source: 'lanes', label: POS_LABEL[n] };
        }
        assigned = true;
      }
    }
    if (!assigned) {
      byFarm.forEach(({ i }, rank) => {
        const kind = rank < 3 ? 'core' : 'support';
        roles[i] = { pos: null, kind, farm_rank: rank + 1, confidence: 'medium', source: 'farm', label: KIND_LABEL[kind] };
      });
    }
  }
  return roles;
}

function inventory(p) {
  const keys = ['item_0', 'item_1', 'item_2', 'item_3', 'item_4', 'item_5', 'backpack_0', 'backpack_1', 'backpack_2']
    .map((k) => itemKeyById(p[k])).filter(Boolean);
  if (p.aghanims_scepter) keys.push('ultimate_scepter');
  if (p.aghanims_shard) keys.push('aghanims_shard');
  return [...new Set(keys)];
}

/**
 * Build a pure factual scoreboard from a raw match payload (10 players required).
 * @param {object} match raw OpenDota / STRATZ / Steam GC match
 */
export function buildScoreboard(match) {
  if (!match || !Array.isArray(match.players) || match.players.length !== 10) {
    throw Object.assign(new Error('match has no 10-player roster'), { code: 'INSUFFICIENT' });
  }
  const parsed = isParsed(match);
  const roles = inferRoles(match.players, parsed);
  const radiantWin = Boolean(match.radiant_win);
  const spikes = parsed ? powerSpikes(match) : null;
  const spikesOut = spikes
    ? spikes.map((s) => (s ? { slot: s.slot, items: s.items.map((x) => ({ time: x.time, item: itemInfo(x.key) })), aegis: s.aegis } : null))
    : null;

  const gm = gameModeOf(match);
  return {
    schema: SCOREBOARD_SCHEMA,
    match: {
      id: match.match_id,
      duration: match.duration ?? 0,
      radiant_win: radiantWin,
      score: [match.radiant_score ?? 0, match.dire_score ?? 0],
      patch: PATCHES[match.patch] ?? null,
      game_mode: gm.game_mode,
      mode: MODES[match.game_mode] ?? t('Match', '比赛'),
      ranked: match.lobby_type === 7,
      start_time: match.start_time ?? null,
      parsed,
      replay_available: Boolean(match.replay_url) || !String(match.data_source ?? '').startsWith('steam_gc'),
      turbo: gm.is_turbo === true,
      source: String(match.data_source ?? '').startsWith('stratz') ? 'stratz'
        : String(match.data_source ?? '').startsWith('steam_gc') ? 'steam_gc'
          : 'opendota',
    },
    players: match.players.map((raw, i) => {
      const hero = heroInfo(raw.hero_id);
      return {
        slot: i,
        radiant: isRadiantPlayer(raw),
        hero,
        role: roles[i],
        account_id: raw.account_id ?? null,
        rank_tier: raw.rank_tier ?? null,
        kda: [raw.kills ?? 0, raw.deaths ?? 0, raw.assists ?? 0],
        last_hits: raw.last_hits ?? 0,
        denies: raw.denies ?? 0,
        gpm: raw.gold_per_min ?? 0,
        xpm: raw.xp_per_min ?? 0,
        net_worth: raw.net_worth ?? 0,
        hero_damage: raw.hero_damage ?? 0,
        tower_damage: raw.tower_damage ?? 0,
        level: raw.level ?? null,
        obs_placed: raw.obs_placed ?? null,
        items: inventory(raw).map(itemInfo),
        benchmarks: raw.benchmarks ?? null,
      };
    }),
    timeline: parsed && Array.isArray(match.radiant_gold_adv) ? { radiant_gold_adv: match.radiant_gold_adv } : null,
    spikes: spikesOut,
    data_gaps: dataGaps(match),
  };
}

const LANE_NAME = { 1: 'bot', 2: 'mid', 3: 'top' };
const LANE_DRAW = 0.08;
const LANE_STOMP = 0.25;

/**
 * Factual 10:00 OpenDota lane table for `heroId` (used by `lane_report` in knowledgeTools.js).
 * Returns null when the match lacks 10 players, is not parsed with per-minute gold, or the hero roamed.
 */
export function openDotaLaneFor(match, heroId) {
  if (!match || !Array.isArray(match.players) || match.players.length !== 10) return null;
  const parsed = isParsed(match);
  const roles = inferRoles(match.players, parsed);
  const players = match.players.map((raw, slot) => ({
    slot,
    raw,
    hero: heroInfo(raw.hero_id),
    radiant: isRadiantPlayer(raw),
  }));
  const me = players.find((p) => p.hero.id === heroId);
  if (!me) return null;
  const lane = me.raw.lane;
  if (![1, 2, 3].includes(lane) || me.raw.is_roaming) return null;
  const at = (p, key, m) => (Array.isArray(p.raw[key]) && p.raw[key].length > m ? p.raw[key][m] : null);
  const inLane = players.filter((x) => x.raw.lane === lane && !x.raw.is_roaming);
  const allies = inLane.filter((x) => x.radiant === me.radiant);
  const enemies = inLane.filter((x) => x.radiant !== me.radiant);
  if (!allies.length || !enemies.length) return null;
  if ([...allies, ...enemies].some((x) => at(x, 'gold_t', 10) == null)) return null;

  const rows = [...allies, ...enemies].map((x) => ({
    slot: x.slot,
    hero: x.hero.id,
    ally: x.radiant === me.radiant,
    lh5: at(x, 'lh_t', 5),
    lh10: at(x, 'lh_t', 10),
    dn10: at(x, 'dn_t', 10),
    gold10: at(x, 'gold_t', 10),
    xp10: at(x, 'xp_t', 10),
  }));
  const us = allies.reduce((s, x) => s + at(x, 'gold_t', 10), 0);
  const them = enemies.reduce((s, x) => s + at(x, 'gold_t', 10), 0);
  const diff = (us - them) / Math.max(us, them, 1);
  const outcome = diff >= LANE_STOMP ? 'stomp'
    : diff >= LANE_DRAW ? 'won'
      : diff <= -LANE_STOMP ? 'stomped'
        : diff <= -LANE_DRAW ? 'lost'
          : 'draw';

  const name = LANE_NAME[lane];
  const t1 = (side) => (match.objectives ?? []).find((o) => isBuildingKill(o) && o.key === `npc_dota_${side}_tower1_${name}`);
  const ourT1 = t1(me.radiant ? 'goodguys' : 'badguys');
  const theirT1 = t1(me.radiant ? 'badguys' : 'goodguys');

  const vs = rows.filter((r) => !r.ally).sort((a, b) => (b.lh10 ?? 0) - (a.lh10 ?? 0))[0];
  const base = laneBaseline(allies, enemies);
  const bracket = reviewBracket(match.players, me.raw);
  const rankLane = bracket && vs ? laneVsRank(me.hero.id, vs.hero, bracket.key) : null;

  return {
    slot: me.slot,
    role: roles[me.slot],
    lane: name,
    rows,
    gold: [us, them],
    diff,
    outcome,
    towers: { ours: ourT1?.time ?? null, theirs: theirT1?.time ?? null },
    baseline: base ? {
      hero: base.core.hero.id, vs: base.vs.hero.id, n: base.lm.n,
      mean: base.lm.mean, p25: base.lm.p25, p75: base.lm.p75,
      ahead: base.lm.ahead, verdict: base.lm.verdict, actual: base.actual, standing: base.standing,
    } : null,
    rank_lane: rankLane ? {
      bracket: rankLane.bracket, hero: me.hero.id, vs: vs.hero, n: rankLane.n,
      won: rankLane.won, even: rankLane.even, lost: rankLane.lost, stomped: rankLane.stomped,
      usual_won: rankLane.base.won, usual_lost: rankLane.base.lost, verdict: rankLane.verdict,
    } : null,
  };
}
