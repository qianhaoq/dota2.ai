/**
 * Explicit OpenDota-parsed degraded review adapter (`source_mode: 'opendota_parsed_only'`).
 *
 * Used ONLY when Valve's `.dem` replay has expired (>14 days, `replay_gone`) AND OpenDota's
 * match record has parsed data (`od_data.has_parsed === true`, 10 players, minute time-series).
 *
 * Invariants upheld:
 * - Unknown is never `false`: missing fields stay `null` with explicit `gaps` entries.
 * - Exposes ONLY honest OpenDota-backed lookup tools (`read_from: 'opendota_parsed_only'`),
 *   strictly excluding 1 Hz tools (`game_state`, `fight_timeline`, `fight_report`, `death_context`,
 *   `ability_audit`, `immunity_windows`, `save_report`, `siege_report`, `decision_points`, `replay_query`).
 * - Every ref (`od:...`) is deterministically recomputed from the OpenDota match JSON by
 *   `resolveDegradedRef` (wired into `lib/agent/evidence.js`), never copied from model prose.
 * - Speaks from the player's side (`me`, `ally`, `enemy`, `my_team_gold_lead`).
 * - Never claims vision or who could see whom.
 */
import { readFileSync } from 'node:fs';
import { lazyDataJson, loadDataJson } from '../data/jsonLoader.js';
import { join } from 'node:path';
import { getStaticHero, heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { normalizeUiLang } from '../aiLanguage.js';
import { isBuildingKill } from '../data/reference/objectives.js';
import { BRACKET_LABEL, reviewBracket } from '../data/reference/matchupsRank.js';
import { resolveKbDataDir } from '../data/kb/query.js';
import { resolveWikiDataDir } from '../data/wiki/query.js';
import { heroAbilities, lineupTiming, proItemChoices } from './knowledgeTools.js';
import { RELEASES, patchForGame } from './patchData.js';
import { placeNames } from './places.js';
import { heroInfo, heroMatchup, itemInfo, patchChanges } from './referenceTools.js';
import { gameModeOf, inferRoles, openDotaLaneFor } from './scoreboard.js';
import { ultimateOf, ultimatesOf } from './ultimates.js';
import { WEB_SEARCH_TOOL } from './webSearch.js';
import { mechanicsLookup } from './wikiLookup.js';
import { withChildRefHints, withHeroNames } from './review/toolNames.js';
import { DEGRADED_RECORD_REF, REF_SHAPE } from './refRegistry.js';
import { memoizeReport } from './reportMemo.js';

const NAMES = lazyDataJson('reference/data/names.json');
const HEROES_CONST = lazyDataJson('constants/heroes.json');
const ALL_ABILITIES = lazyDataJson('constants/abilities.json');
const ITEM_NAMES = lazyDataJson('reference/data/names.json', { pick: 'items' });
let _itemById = null;
const itemById = () => (_itemById ??= new Map(Object.entries(loadDataJson('reference/data/names.json').items ?? {}).map(([key, v]) => [v.id, key])));

export const DEGRADED_SOURCE_MODE = 'opendota_parsed_only';

export const DEGRADED_TOOL_NAMES = Object.freeze([
  'draft_and_timing',
  'lane_report',
  'economy_and_tempo',
  'item_analysis',
  'power_spikes',
  'ward_report',
  'roshan_report',
  'macro_report',
  'skill_build',
  'match_patch_data',
  'mechanics_lookup',
  'match_baselines',
]);

const DEGRADED_RETIRED_TOOLS = new Set(['match_overview', 'key_moments']);
const DEGRADED_REPLAY_TOOLS = new Set([
  'match_overview',
  'key_moments',
  'draft_and_timing',
  'lane_report',
  'economy_and_tempo',
  'item_analysis',
  'power_spikes',
  'ward_report',
  'roshan_report',
  'macro_report',
  'skill_build',
]);

export const DEGRADED_EXCLUDED_TOOLS = Object.freeze([
  'game_state',
  'fight_timeline',
  'fight_report',
  'death_context',
  'ability_audit',
  'immunity_windows',
  'save_report',
  'siege_report',
  'decision_points',
  'replay_query',
]);

const DEGRADED_TOOL_SET = new Set(DEGRADED_TOOL_NAMES);
const HERO_PROP = { type: 'string' };
export const DEGRADED_TOOL_SPECS = Object.freeze([
  {
    name: 'draft_and_timing',
    description: 'Draft roles, lanes, 10:00 lane gold (`od:draft:<hero>`) + public length curves (`lineup_timing`). [OpenDota parsed JSON only]',
    input_schema: { type: 'object', properties: { hero: HERO_PROP }, required: ['hero'], additionalProperties: false },
  },
  {
    name: 'lane_report',
    description: '0–10m lane (`od:lane:<hero>`): 5:00/10:00 LH/DN/gold/XP, T1 towers, matchup & rank baselines. [OpenDota parsed JSON only]',
    input_schema: { type: 'object', properties: { hero: HERO_PROP }, required: ['hero'], additionalProperties: false },
  },
  {
    name: 'economy_and_tempo',
    description: '10-minute gold/LH/XP phases, team gold lead & fight/building drill-down (`od:economy:<hero>`, `od:phase:<hero>:<n>`; pass `ref`: `od:fight:<n>` | `od:building:<n>` | `od:phase:<hero>:<n>` to open one in full). [OpenDota parsed JSON only]',
    input_schema: {
      type: 'object',
      properties: {
        hero: HERO_PROP,
        ref: { type: 'string' },
      },
      required: ['hero'],
      additionalProperties: false,
    },
  },
  {
    name: 'item_analysis',
    description: 'Purchase timings & final inventory (`od:items:<hero>`, `od:item:<hero>:<key>`) + pro builds (`pro_items:<hero>`). [OpenDota parsed JSON only]',
    input_schema: { type: 'object', properties: { hero: HERO_PROP }, required: ['hero'], additionalProperties: false },
  },
  {
    name: 'power_spikes',
    description: 'Big item timings, minute-XP Lv 6/12/18 estimates, kills before/after first big item (`od:spikes:<hero>`). [OpenDota parsed JSON only]',
    input_schema: { type: 'object', properties: { hero: HERO_PROP }, required: ['hero'], additionalProperties: false },
  },
  {
    name: 'ward_report',
    description: 'Observer/sentry counts & placement timestamps (`od:wards:<hero>`, `od:ward:<hero>:<n>`). No vision data. [OpenDota parsed JSON only]',
    input_schema: { type: 'object', properties: { hero: HERO_PROP }, required: ['hero'], additionalProperties: false },
  },
  {
    name: 'roshan_report',
    description: 'Roshan kills, Aegis carriers, Tormentors & 300s buildings (`od:roshan:<hero>`, `od:rosh:<hero>:<n>`). [OpenDota parsed JSON only]',
    input_schema: { type: 'object', properties: { hero: HERO_PROP }, required: ['hero'], additionalProperties: false },
  },
  {
    name: 'macro_report',
    description: 'Buybacks (`od:bb:<hero>:<n>`), runes (`od:rune:<hero>:<n>`), smoke purchases (`od:macro:<hero>`). [OpenDota parsed JSON only]',
    input_schema: { type: 'object', properties: { hero: HERO_PROP }, required: ['hero'], additionalProperties: false },
  },
  {
    name: 'skill_build',
    description: 'Recorded upgrades & teamfight ability use counts (`od:skill_build:<hero>`). [OpenDota parsed JSON only]',
    input_schema: { type: 'object', properties: { hero: HERO_PROP }, required: ['hero'], additionalProperties: false },
  },
  {
    name: 'match_patch_data',
    description: 'Exact game-patch Valve data & patch notes: `abilities`, `item` (or `items[]`), `hero`, `patch`.',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['abilities', 'item', 'hero', 'patch'] },
        hero: HERO_PROP,
        item: { type: 'string' },
        items: { type: 'array', items: { type: 'string' } },
      },
      required: ['kind'],
      additionalProperties: false,
    },
  },
  {
    name: 'mechanics_lookup',
    description: 'Dota 2 mechanics KB & Wiki (`source`: `"kb"` default or `"wiki"`): rules, formulas, interactions, counters, macro, units, tables.',
    input_schema: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['kb', 'wiki'] },
        mode: { type: 'string', enum: ['rule', 'hero', 'item', 'interact', 'counters', 'macro', 'units', 'search', 'mechanic', 'table', 'list'] },
        hero: HERO_PROP,
        heroes: { type: 'array', items: { type: 'string' } },
        ability: { type: 'string' },
        item: { type: 'string' },
        items: { type: 'array', items: { type: 'string' } },
        topics: { type: 'array', items: { type: 'string' } },
        query: { type: 'string' },
        section: { type: 'string' },
        table: { type: 'string' },
        type: { type: 'string', enum: ['all', 'mechanic', 'hero', 'item', 'table', 'formula'] },
        scope: { type: 'string', enum: ['categories', 'mechanisms', 'heroes', 'items'] },
        role: { type: 'string' },
        bracket: { type: 'string' },
        detail: { type: 'string', enum: ['brief', 'full'] },
        tables: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: 60 },
        offset: { type: 'integer' },
        include_items: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'match_baselines',
    description: 'Public rank matchup & pro item baselines (`kind`: `"matchup"` default or `"pro_items"`).',
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['matchup', 'pro_items'] },
        hero: HERO_PROP,
        against: HERO_PROP,
      },
      required: ['hero'],
      additionalProperties: false,
    },
  },
]);

const BIG_ITEM_MIN_GOLD = 1800;
const LANE_NAME = { 1: 'bot', 2: 'mid', 3: 'top' };
const RUNE_NAMES = {
  0: 'double_damage',
  1: 'haste',
  2: 'illusion',
  3: 'invisibility',
  4: 'regeneration',
  5: 'bounty',
  6: 'arcane',
  7: 'water',
  8: 'wisdom',
  9: 'shield',
};
const TARGET_SPIKE_LEVELS = Object.freeze([6, 12, 18]);
const INVERTED_LANE_OUTCOME = Object.freeze({
  stomp: 'stomped',
  won: 'lost',
  lost: 'won',
  stomped: 'stomp',
  draw: 'draw',
});

let cachedXpLevelThresholds = undefined;

function readFirstExistingUtf8(urls) {
  for (const url of urls) {
    try {
      return readFileSync(url, 'utf8');
    } catch { /* try next layout candidate */ }
  }
  return null;
}

/**
 * Read cumulative hero XP thresholds (`{ 6, 12, 18 }`) from compiled structured KB
 * (`lib/data/kb/data/rules-and-formulas.json`, rule `hero_xp_level_thresholds`) first,
 * falling back to `lib/data/wiki/data/mechanisms.json` only if KB lacks the entry.
 * Lazy-loaded via `readFileSync` so plugin bundles never inline KB/Wiki JSON.
 */
export function loadXpLevelThresholds() {
  if (cachedXpLevelThresholds !== undefined) return cachedXpLevelThresholds;
  try {
    const kbResolved = resolveKbDataDir();
    const kbDir = typeof kbResolved === 'string' ? kbResolved : kbResolved?.dir;
    const rawKb = kbDir
      ? readFileSync(join(kbDir, 'rules-and-formulas.json'), 'utf8')
      : readFirstExistingUtf8([
        new URL('../data/kb/rules-and-formulas.json', import.meta.url),
        new URL('../data/kb/data/rules-and-formulas.json', import.meta.url),
      ]);
    const rules = rawKb ? (JSON.parse(rawKb)?.rules ?? []) : [];
    const rule = rules.find((r) => r?.id === 'hero_xp_level_thresholds');
    const t = rule?.thresholds;
    if (t && TARGET_SPIKE_LEVELS.every((lv) => Number.isFinite(t[lv]) || Number.isFinite(t[String(lv)]))) {
      cachedXpLevelThresholds = Object.freeze({
        6: Number(t[6] ?? t['6']),
        12: Number(t[12] ?? t['12']),
        18: Number(t[18] ?? t['18']),
      });
      return cachedXpLevelThresholds;
    }
  } catch { /* fall back to wiki mechanisms.json */ }
  try {
    const wikiResolved = resolveWikiDataDir();
    const wikiDir = typeof wikiResolved === 'string' ? wikiResolved : wikiResolved?.dir;
    const raw = wikiDir
      ? readFileSync(join(wikiDir, 'mechanisms.json'), 'utf8')
      : readFirstExistingUtf8([
        new URL('../data/wiki/mechanisms.json', import.meta.url),
        new URL('../data/wiki/data/mechanisms.json', import.meta.url),
      ]);
    // Slice only the ~3 KB XP table segment rather than JSON.parse()-ing the full 758 KB file.
    const idx = raw ? raw.indexOf('英雄升级所需经验') : -1;
    if (idx >= 0) {
      const slice = raw.slice(idx, idx + 4096).replace(/\\n/g, '\n');
      const section = slice.match(/英雄升级所需经验[\s\S]*?(?=\n###|\n####|"|$)/)?.[0] ?? '';
      const parsed = {};
      for (const [, lvStr, _deltaStr, totalStr] of section.matchAll(/^\|\s*(\d+)级\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|/gm)) {
        const lv = Number(lvStr);
        const total = Number(totalStr);
        if (Number.isInteger(lv) && Number.isFinite(total)) parsed[lv] = total;
      }
      if (TARGET_SPIKE_LEVELS.every((lv) => Number.isFinite(parsed[lv]))) {
        cachedXpLevelThresholds = Object.freeze({ 6: parsed[6], 12: parsed[12], 18: parsed[18] });
        return cachedXpLevelThresholds;
      }
    }
  } catch { /* fall through to unknown */ }
  cachedXpLevelThresholds = null;
  return null;
}

const fmtClock = (sec) => {
  if (!Number.isFinite(sec)) return null;
  const s = Math.trunc(sec);
  return `${s < 0 ? '-' : ''}${Math.floor(Math.abs(s) / 60)}:${String(Math.abs(s) % 60).padStart(2, '0')}`;
};
const normHero = (v) => String(v ?? '').trim().toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s'-]+/g, '_');

/**
 * Whether an OpenDota match JSON has enough parsed data for an honest degraded review.
 * Strictly requires `od_data.has_parsed === true`, 10 players, and at least one minute time-series.
 * @param {any} match
 */
export function canUseDegradedOpenDota(match) {
  if (!match || typeof match !== 'object' || Array.isArray(match)) return false;
  if (match.od_data?.has_parsed !== true) return false;
  if (!Array.isArray(match.players) || match.players.length !== 10) return false;
  const hasGoldAdv = Array.isArray(match.radiant_gold_adv) && match.radiant_gold_adv.length >= 5;
  const hasPlayerGoldT = match.players.some((p) => Array.isArray(p?.gold_t) && p.gold_t.length >= 5);
  return hasGoldAdv || hasPlayerGoldT;
}

/**
 * Mandatory non-removable blind spots always attached to degraded reviews.
 * @param {string} [lang]
 * @returns {string[]}
 */
export function DEGRADED_BLIND_SPOTS(lang = 'en') {
  const L = normalizeUiLang(lang);
  if (L === 'zh') {
    return [
      'Valve 官方 .dem 录像已过期（超过约 14 天），本次复盘仅基于 OpenDota 解析后的对局汇总数据（opendota_parsed_only）生成。',
      '缺少 1 Hz 英雄站位、移动路线、技能冷却/施放细节、控制链、BKB/免疫窗口、救人时机与 2D 团战回放；本地导入 .dem 录像可升级为完整录像复盘。',
    ];
  }
  if (L === 'ru') {
    return [
      'Реплей Valve (.dem) истёк (старше ~14 дней); этот разбор основан только на разобранных данных OpenDota (opendota_parsed_only).',
      'Нет посекундных (1 Гц) позиций, маршрутов движения, перезарядок и кастов, цепочек контроля, окон BKB, таймингов сейвов и 2D-повтора моментов; локальный импорт .dem позволяет перейти на полный разбор.',
    ];
  }
  if (L === 'es') {
    return [
      'La repetición .dem de Valve ha caducado (>14 días); este análisis usa solo el JSON procesado de OpenDota (opendota_parsed_only).',
      'No hay posiciones a 1 Hz, rutas de movimiento, recargas de habilidades, cadenas de control, ventanas de BKB/inmunidad, tiempos de salvación ni repetición 2D; importar un .dem local actualiza al análisis completo.',
    ];
  }
  return [
    'Valve\'s .dem replay has expired (>14 days); this review uses OpenDota\'s parsed match JSON only (opendota_parsed_only).',
    'No 1 Hz hero positions, movement paths, spell cooldowns, control chains, BKB/immunity windows, ally save timings, or 2D moment replay are available; importing a local .dem upgrades to a full review.',
  ];
}

/**
 * Concise system addendum appended ONLY for degraded OpenDota-parsed reviews and chat.
 * @param {string} [lang]
 */
export function degradedSystemAddendum(lang = 'en') {
  const L = normalizeUiLang(lang);
  const label = L === 'zh'
    ? '本局 Valve .dem 录像已过期，所有工具返回均来自 OpenDota 解析数据（source_mode: "opendota_parsed_only"）。'
    : L === 'ru'
      ? 'Реплей Valve (.dem) истёк; все ответы инструментов получены только из разобранного JSON OpenDota (source_mode: "opendota_parsed_only").'
      : L === 'es'
        ? 'La repetición .dem de Valve ha caducado; todas las respuestas de herramientas provienen únicamente del JSON procesado de OpenDota (source_mode: "opendota_parsed_only").'
        : 'Valve\'s .dem replay has expired; every tool output comes strictly from OpenDota\'s parsed match JSON (source_mode: "opendota_parsed_only").';
  return `\n\nDEGRADED SOURCE MODE (opendota_parsed_only)\n- ${label}\n- 1 Hz replay tools (game_state, fight_timeline, fight_report, death_context, ability_audit, immunity_windows, save_report, siege_report, decision_points, replay_query) are unavailable.\n- Never fabricate 1 Hz hero positions, distances, movement paths, spell cooldowns, control chains, BKB/immunity windows, or vision. When a detail requires 1 Hz replay data, state plainly that the Valve replay expired.\n- Cite the exact \`od:...\` refs (and reference refs) returned by the available tools in this run.`;
}

function isRadiantPlayer(p, index) {
  if (typeof p?.isRadiant === 'boolean') return p.isRadiant;
  if (Number.isInteger(p?.player_slot)) return p.player_slot < 128;
  return index < 5;
}

function heroKeyForPlayer(p) {
  const sh = getStaticHero(p?.hero_id);
  if (sh?.internalSlug) return sh.internalSlug;
  const fallback = NAMES.heroes?.[String(p?.hero_id)]?.slug;
  return fallback ? normHero(fallback) : `hero_${p?.hero_id ?? 'unknown'}`;
}

/** Build the 10-hero roster from an OpenDota match JSON (compatible with `availability().heroes`). */
export function degradedHeroes(match) {
  if (!Array.isArray(match?.players) || match.players.length !== 10) return [];
  return match.players.map((p, idx) => {
    const sh = getStaticHero(p?.hero_id);
    const key = heroKeyForPlayer(p);
    const radiant = isRadiantPlayer(p, idx);
    return {
      hero: key,
      team: radiant ? 'radiant' : 'dire',
      team_id: radiant ? 2 : 3,
      hero_id: Number.isInteger(p?.hero_id) ? p.hero_id : (sh?.id ?? null),
      player_index: idx,
      slot: Number.isInteger(p?.player_slot) ? p.player_slot : (radiant ? idx : 128 + (idx - 5)),
      en: sh?.nameEn ?? NAMES.heroes?.[String(p?.hero_id)]?.en ?? key,
      zh: sh?.nameZh ?? NAMES.heroes?.[String(p?.hero_id)]?.zh ?? key,
      ru: sh?.nameEn ?? NAMES.heroes?.[String(p?.hero_id)]?.en ?? key,
      es: sh?.nameEn ?? NAMES.heroes?.[String(p?.hero_id)]?.en ?? key,
    };
  });
}

function minimalTraceFor(match) {
  const heroes = degradedHeroes(match).map((h) => ({
    key: h.hero,
    team: h.team_id,
    hero_id: h.hero_id,
    player_index: h.player_index,
    npc: `npc_dota_hero_${h.hero}`,
  }));
  const names = heroes.map((h) => h.npc);
  const buildings = [];
  if (Number.isFinite(match?.duration) && match.duration > 0 && typeof match?.radiant_win === 'boolean') {
    const fortName = match.radiant_win ? 'npc_dota_badguys_fort' : 'npc_dota_goodguys_fort';
    const fortIdx = names.length;
    names.push(fortName);
    buildings.push([Math.round(match.duration), fortIdx, match.radiant_win ? 2 : 3, 0]);
  }
  return {
    schema: 'dota2.ai/match-trace@1',
    match_id: Number(match.match_id),
    t0: 0,
    n: 0,
    heroes,
    names,
    deaths: [],
    buildings,
    casts: [],
    item_uses: [],
    damage: [],
    items: heroes.map(() => ({})),
    states: heroes.map(() => ({ x: [], y: [], hp: [], max_hp: [], mana: [], level: [], alive: [] })),
  };
}

function resolveSeat(match, heroInput) {
  const roster = degradedHeroes(match);
  const wanted = normHero(heroInput);
  const matched = roster.find((h) => h.hero === wanted)
    ?? (() => {
      const resolved = heroByKey(wanted);
      return resolved ? roster.find((h) => h.hero_id === resolved.id || h.hero === resolved.internalSlug) : null;
    })();
  if (!matched) return null;
  return {
    ...matched,
    key: matched.hero,
    team: matched.team_id,
    teamName: matched.team,
    raw: match.players[matched.player_index],
  };
}

function heroNamesMap(roster, lang) {
  const L = normalizeUiLang(lang);
  return Object.fromEntries(roster.map((h) => [h.hero, L === 'zh' ? h.zh : h.en]));
}

function playerGoldLeadSample(match, myTeamId, sec, rounding = 'round') {
  const adv = Array.isArray(match?.radiant_gold_adv) ? match.radiant_gold_adv : null;
  if (!adv || !adv.length || !Number.isFinite(sec)) return null;
  const rawMin = rounding === 'floor' ? Math.floor(sec / 60) : rounding === 'ceil' ? Math.ceil(sec / 60) : Math.round(sec / 60);
  const min = Math.max(0, Math.min(adv.length - 1, rawMin));
  const v = adv[min];
  if (!Number.isFinite(v)) return null;
  return { gold: myTeamId === 2 ? Math.round(v) : -Math.round(v), minute: min, clock: `${min}:00` };
}

function playerGoldLeadAt(match, myTeamId, sec, rounding = 'round') {
  return playerGoldLeadSample(match, myTeamId, sec, rounding)?.gold ?? null;
}

function buildingKeyLabel(rawKey) {
  if (typeof rawKey !== 'string') return 'building';
  return rawKey.replace(/^npc_dota_/, '');
}

function buildDegradedMatchOverview(match, seat, roster) {
  const myTeamId = seat.team;
  const radiantWin = typeof match.radiant_win === 'boolean' ? match.radiant_win : null;
  const result = radiantWin == null ? null : ((myTeamId === 2) === radiantWin ? 'won' : 'lost');
  const durationSec = Number.isFinite(match.duration) ? Math.round(match.duration) : null;
  const mySign = myTeamId === 2 ? 1 : -1;

  const heroes = roster.map((h) => {
    const p = match.players[h.player_index] ?? {};
    return {
      hero: h.hero,
      side: h.hero === seat.hero ? 'me' : h.team_id === myTeamId ? 'ally' : 'enemy',
      kills: Number.isFinite(p.kills) ? p.kills : null,
      deaths: Number.isFinite(p.deaths) ? p.deaths : null,
      assists: Number.isFinite(p.assists) ? p.assists : null,
      last_hits: Number.isFinite(p.last_hits) ? p.last_hits : null,
      denies: Number.isFinite(p.denies) ? p.denies : null,
      level: Number.isFinite(p.level) ? p.level : null,
      net_worth: Number.isFinite(p.net_worth) ? p.net_worth : null,
      gold_per_min: Number.isFinite(p.gold_per_min) ? p.gold_per_min : null,
      xp_per_min: Number.isFinite(p.xp_per_min) ? p.xp_per_min : null,
      hero_damage: Number.isFinite(p.hero_damage) ? p.hero_damage : null,
      tower_damage: Number.isFinite(p.tower_damage) ? p.tower_damage : null,
    };
  });

  const hasTeamfights = Array.isArray(match.teamfights);
  const rawFights = hasTeamfights ? match.teamfights : [];
  let hasIncompleteFightPlayers = false;
  const fights = hasTeamfights ? rawFights.map((tf, i) => {
    const from = Number.isFinite(tf?.start) ? Math.round(tf.start) : 0;
    const to = Number.isFinite(tf?.end) ? Math.round(tf.end) : from;
    const tfPlayers = Array.isArray(tf?.players) ? tf.players : null;
    const hasRosterCoverage = Boolean(tfPlayers && roster.length > 0 && tfPlayers.length >= roster.length);
    let completeDeaths = hasRosterCoverage;
    let completeGoldDelta = hasRosterCoverage;
    let completeActivity = hasRosterCoverage;
    let myDeaths = 0;
    let enemyDeaths = 0;
    let myGoldDelta = 0;
    const myDeadHeroes = [];
    const enemyDeadHeroes = [];
    const activeHeroes = [];
    if (tfPlayers) {
      for (let idx = 0; idx < roster.length; idx += 1) {
        const h = roster[idx];
        const fp = tfPlayers[idx];
        if (!fp || typeof fp !== 'object') {
          completeDeaths = false;
          completeGoldDelta = false;
          completeActivity = false;
          continue;
        }
        const isAlly = h.team_id === myTeamId;
        if (Number.isFinite(fp.deaths)) {
          if (fp.deaths > 0) {
            if (isAlly) { myDeaths += fp.deaths; myDeadHeroes.push(h.hero); }
            else { enemyDeaths += fp.deaths; enemyDeadHeroes.push(h.hero); }
          }
        } else {
          completeDeaths = false;
        }
        if (Number.isFinite(fp.gold_delta)) {
          myGoldDelta += isAlly ? fp.gold_delta : -fp.gold_delta;
        } else {
          completeGoldDelta = false;
        }
        const hasAnyStat = Number.isFinite(fp.deaths) || Number.isFinite(fp.damage) || Number.isFinite(fp.healing);
        if (!hasAnyStat) {
          completeActivity = false;
        } else if ((Number(fp.deaths) || 0) > 0 || (Number(fp.damage) || 0) > 0 || (Number(fp.healing) || 0) > 0) {
          activeHeroes.push(h.hero);
        }
      }
    }
    const leadBefore = playerGoldLeadSample(match, myTeamId, from, 'floor');
    const leadAfter = playerGoldLeadSample(match, myTeamId, to + 120, 'ceil');
    const meFp = tfPlayers ? (tfPlayers[seat.player_index] ?? null) : null;
    const meHasStats = Boolean(meFp && typeof meFp === 'object' && (Number.isFinite(meFp.deaths) || Number.isFinite(meFp.damage) || Number.isFinite(meFp.healing)));
    const meActive = Boolean(meHasStats && ((Number(meFp.deaths) || 0) > 0 || (Number(meFp.damage) || 0) > 0 || (Number(meFp.healing) || 0) > 0));
    const fightIncomplete = !completeDeaths || !completeGoldDelta || !completeActivity || !meHasStats;
    if (fightIncomplete) hasIncompleteFightPlayers = true;
    return {
      ref: `od:fight:${i + 1}`,
      from,
      to,
      clock: `${fmtClock(from)}–${fmtClock(to)}`,
      my_team_deaths: completeDeaths ? myDeaths : null,
      enemy_deaths: completeDeaths ? enemyDeaths : null,
      lost_fewer_heroes: completeDeaths ? (myDeaths < enemyDeaths ? 'my_team' : enemyDeaths < myDeaths ? 'enemy' : 'even') : null,
      my_team_dead: completeDeaths ? myDeadHeroes : null,
      enemy_dead: completeDeaths ? enemyDeadHeroes : null,
      observed_participants: completeActivity ? activeHeroes : null,
      me_observed: meHasStats ? (meActive ? 'in_it' : 'not_observed_in_damage_or_deaths') : null,
      my_team_gold_delta_in_fight: completeGoldDelta ? Math.round(myGoldDelta) : null,
      ...(leadBefore != null ? { my_team_gold_lead_before: leadBefore.gold, gold_lead_before_clock: leadBefore.clock } : {}),
      ...(leadAfter != null ? { my_team_gold_lead_2min_after: leadAfter.gold, gold_lead_2min_after_clock: leadAfter.clock } : {}),
      ...(leadBefore != null && leadAfter != null ? { gold_swing: leadAfter.gold - leadBefore.gold } : {}),
      ...(fightIncomplete ? { gaps: [{ topic: 'teamfight_players', reason: 'incomplete_teamfight_players_in_opendota_json' }] } : {}),
      read_from: DEGRADED_SOURCE_MODE,
    };
  }) : null;

  const hasObjectives = Array.isArray(match.objectives);
  const buildings = hasObjectives
    ? match.objectives
      .filter((o) => isBuildingKill(o) && Number.isFinite(o?.time))
      .map((o, idx) => {
        const k = String(o.key ?? '');
        const destroyedIsRadiant = k.includes('goodguys') ? true : k.includes('badguys') ? false : null;
        const destroyedByMyTeam = destroyedIsRadiant == null ? null : ((myTeamId === 2) ? !destroyedIsRadiant : destroyedIsRadiant);
        return {
          ref: `od:building:${idx + 1}`,
          t: Math.round(o.time),
          clock: fmtClock(o.time),
          building: buildingKeyLabel(k),
          taken_by: destroyedByMyTeam == null ? null : (destroyedByMyTeam ? 'my_team' : 'enemy'),
          read_from: DEGRADED_SOURCE_MODE,
        };
      })
    : null;

  const fightsByGoldSwing = fights
    ? [...fights]
      .sort((a, b) => (
        Math.abs(b.gold_swing ?? b.my_team_gold_delta_in_fight ?? 0)
        - Math.abs(a.gold_swing ?? a.my_team_gold_delta_in_fight ?? 0)
      ) || (((b.my_team_deaths ?? 0) + (b.enemy_deaths ?? 0)) - ((a.my_team_deaths ?? 0) + (a.enemy_deaths ?? 0))))
      .slice(0, 6)
      .map((f) => ({
        ref: f.ref,
        from: f.from,
        to: f.to,
        clock: f.clock,
        my_team_deaths: f.my_team_deaths,
        enemy_deaths: f.enemy_deaths,
        lost_fewer_heroes: f.lost_fewer_heroes,
        my_team_gold_delta_in_fight: f.my_team_gold_delta_in_fight,
        gold_swing: f.gold_swing ?? null,
        ...(f.my_team_gold_lead_before != null ? { my_team_gold_lead_before: f.my_team_gold_lead_before, gold_lead_before_clock: f.gold_lead_before_clock } : {}),
        ...(f.my_team_gold_lead_2min_after != null ? { my_team_gold_lead_2min_after: f.my_team_gold_lead_2min_after, gold_lead_2min_after_clock: f.gold_lead_2min_after_clock } : {}),
      }))
    : null;

  const adv = Array.isArray(match.radiant_gold_adv) ? match.radiant_gold_adv : null;
  let peakLead = null;
  let deepestDeficit = null;
  if (adv && adv.length) {
    for (let m = 0; m < adv.length; m += 1) {
      const v = Number(adv[m]) * mySign;
      if (!Number.isFinite(v)) continue;
      if (peakLead == null || v > peakLead.gold) peakLead = { minute: m, clock: `${m}:00`, gold: Math.round(v) };
      if (deepestDeficit == null || v < deepestDeficit.gold) deepestDeficit = { minute: m, clock: `${m}:00`, gold: Math.round(v) };
    }
  }

  return {
    ref: 'od:overview',
    ref_scope: 'summary',
    read_from: DEGRADED_SOURCE_MODE,
    match_id: Number(match.match_id),
    result,
    duration: durationSec != null ? { t: durationSec, clock: fmtClock(durationSec) } : null,
    my_team_score: myTeamId === 2 ? (match.radiant_score ?? null) : (match.dire_score ?? null),
    enemy_score: myTeamId === 2 ? (match.dire_score ?? null) : (match.radiant_score ?? null),
    peak_lead: peakLead,
    deepest_deficit: deepestDeficit,
    heroes,
    fights_total: fights ? fights.length : null,
    fights_tally: fights && fights.every((f) => f.lost_fewer_heroes != null) ? {
      my_team_lost_fewer: fights.filter((f) => f.lost_fewer_heroes === 'my_team').length,
      enemy_lost_fewer: fights.filter((f) => f.lost_fewer_heroes === 'enemy').length,
      even: fights.filter((f) => f.lost_fewer_heroes === 'even').length,
    } : null,
    fights_by_gold_swing: fightsByGoldSwing,
    fights,
    buildings,
    gaps: [
      { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
      { topic: 'positions_and_cooldowns', reason: 'no_1hz_positions_or_cooldowns_in_opendota_json' },
      ...(!hasTeamfights
        ? [{ topic: 'teamfights', reason: 'teamfights_not_present_in_opendota_json' }]
        : rawFights.length === 0
          ? [{ topic: 'teamfights', reason: 'no_teamfights_in_opendota_json' }]
          : []),
      ...(hasIncompleteFightPlayers ? [{ topic: 'teamfight_players', reason: 'incomplete_teamfight_players_in_opendota_json' }] : []),
      ...(!hasObjectives ? [{ topic: 'objectives', reason: 'no_objectives_in_opendota_json' }] : []),
    ],
  };
}

function buildDegradedKeyMoments(match, targetSeat, seat, roster) {
  const ov = buildDegradedMatchOverview(match, seat, roster);
  if (!Array.isArray(ov.fights)) {
    return {
      ref: `od:moments:${targetSeat.hero}`,
      ref_scope: 'summary',
      read_from: DEGRADED_SOURCE_MODE,
      read: false,
      hero: targetSeat.hero,
      fights_total: null,
      largest_changes: null,
      gaps: [
        { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
        { topic: 'teamfights', reason: 'teamfights_not_present_in_opendota_json' },
      ],
    };
  }
  const sameSeat = targetSeat.hero === seat.hero;
  const rawTeamfights = Array.isArray(match.teamfights) ? match.teamfights : [];
  const hasIncompleteFightPlayers = ov.gaps.some((g) => g.topic === 'teamfight_players');
  const ranked = ov.fights
    .map((f, idx) => {
      const targetFp = Array.isArray(rawTeamfights[idx]?.players) ? (rawTeamfights[idx].players[targetSeat.player_index] ?? null) : null;
      const targetHasStats = Boolean(targetFp && typeof targetFp === 'object' && (Number.isFinite(targetFp.deaths) || Number.isFinite(targetFp.damage) || Number.isFinite(targetFp.healing)));
      const targetActive = Boolean(targetHasStats && ((Number(targetFp.deaths) || 0) > 0 || (Number(targetFp.damage) || 0) > 0 || (Number(targetFp.healing) || 0) > 0));
      return { f, targetObserved: targetHasStats ? (targetActive ? 'in_it' : 'not_observed_in_damage_or_deaths') : null };
    })
    .sort((a, b) => (
      Math.abs(b.f.gold_swing ?? b.f.my_team_gold_delta_in_fight ?? 0)
      - Math.abs(a.f.gold_swing ?? a.f.my_team_gold_delta_in_fight ?? 0)
    ) || (((b.f.my_team_deaths ?? 0) + (b.f.enemy_deaths ?? 0)) - ((a.f.my_team_deaths ?? 0) + (a.f.enemy_deaths ?? 0))))
    .slice(0, 6)
    .map(({ f, targetObserved }) => ({
      ref: f.ref,
      from: f.from,
      to: f.to,
      clock: f.clock,
      my_team_deaths: f.my_team_deaths,
      enemy_deaths: f.enemy_deaths,
      lost_fewer_heroes: f.lost_fewer_heroes,
      gold_swing: f.gold_swing ?? null,
      my_team_gold_delta_in_fight: f.my_team_gold_delta_in_fight,
      ...(f.my_team_gold_lead_before != null ? { my_team_gold_lead_before: f.my_team_gold_lead_before } : {}),
      ...(f.my_team_gold_lead_2min_after != null ? { my_team_gold_lead_2min_after: f.my_team_gold_lead_2min_after } : {}),
      me: f.me_observed,
      ...(!sameSeat ? { target_hero: targetSeat.hero, target_observed: targetObserved } : {}),
    }));
  return {
    ref: `od:moments:${targetSeat.hero}`,
    ref_scope: 'summary',
    read_from: DEGRADED_SOURCE_MODE,
    read: ranked.length > 0,
    hero: targetSeat.hero,
    fights_total: ov.fights_total,
    largest_changes: ranked,
    gaps: [
      { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
      { topic: 'presence', reason: 'without_1hz_positions_cannot_tell_dead_vs_elsewhere_when_no_damage_or_death_logged' },
      ...(hasIncompleteFightPlayers ? [{ topic: 'teamfight_players', reason: 'incomplete_teamfight_players_in_opendota_json' }] : []),
    ],
  };
}

function buildDegradedDraft(match, targetSeat, seat, roster, lang) {
  const roles = inferRoles(match.players, true);
  const myTeamId = seat.team;
  const lineFor = (teamId) => roster
    .filter((h) => h.team_id === teamId)
    .map((h) => {
      const p = match.players[h.player_index] ?? {};
      const r = roles[h.player_index];
      const hc = HEROES_CONST[String(h.hero_id)] ?? {};
      return {
        hero: h.hero,
        inferred_position: r?.pos ?? null,
        role_kind: r?.kind ?? null,
        lane: p.is_roaming ? 'roaming' : (LANE_NAME[p.lane] ?? null),
        attack_type: hc.attack_type ? String(hc.attack_type).toLowerCase() : null,
        roles: Array.isArray(hc.roles) ? hc.roles : [],
      };
    });

  const lanes = [1, 2, 3].map((laneNum) => {
    const inLane = roster.filter((h) => {
      const p = match.players[h.player_index];
      return p?.lane === laneNum && !p?.is_roaming;
    });
    const my = inLane.filter((h) => h.team_id === myTeamId);
    const enemy = inLane.filter((h) => h.team_id !== myTeamId);
    const sumAt10 = (list) => {
      const vals = list.map((h) => match.players[h.player_index]?.gold_t?.[10]).filter((v) => Number.isFinite(v));
      return vals.length === list.length && vals.length > 0 ? Math.round(vals.reduce((a, b) => a + b, 0)) : null;
    };
    const myG10 = sumAt10(my);
    const enG10 = sumAt10(enemy);
    return {
      lane: LANE_NAME[laneNum],
      my_team: my.map((h) => h.hero),
      enemy: enemy.map((h) => h.hero),
      ...(myG10 != null && enG10 != null ? { at_10_00: { my_team_gold: myG10, enemy_gold: enG10, gold_diff: myG10 - enG10 } } : {}),
    };
  });

  const minTrace = minimalTraceFor(match);
  const timing = lineupTiming(minTrace, {}, { match, perspective: seat.hero, lang });
  return {
    hero: targetSeat.hero,
    draft: {
      ref: `od:draft:${targetSeat.hero}`,
      read_from: DEGRADED_SOURCE_MODE,
      hero: targetSeat.hero,
      lineups: {
        my_team: lineFor(myTeamId),
        enemy: lineFor(myTeamId === 2 ? 3 : 2),
      },
      lanes,
      gaps: [
        { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
        { topic: 'lane_positions', reason: 'lanes_from_opendota_classification_not_1hz_replay_coordinates' },
      ],
    },
    lineup_timing: timing && !timing.error ? timing : null,
  };
}

function buildDegradedLane(match, targetSeat, seat, roster) {
  const p = targetSeat.raw ?? {};
  const odLane = openDotaLaneFor(match, targetSeat.hero_id);
  const at = (arr, m) => (Array.isArray(arr) && arr.length > m && Number.isFinite(arr[m]) ? Math.round(arr[m]) : null);
  const killsBefore10 = Array.isArray(p.kills_log)
    ? p.kills_log.filter((k) => Number.isFinite(k?.time) && k.time < 600).map((k) => ({
        t: Math.round(k.time),
        clock: fmtClock(k.time),
        victim: normHero(k.key),
      }))
    : null;
  const sameTeam = targetSeat.team === seat.team;
  const rowsBySlug = odLane
    ? odLane.rows.map((r) => {
        const h = roster[r.slot];
        return {
          hero: h?.hero ?? `hero_${r.hero}`,
          side: h?.hero === seat.hero ? 'me' : h?.team_id === seat.team ? 'ally' : 'enemy',
          lh_at_5: r.lh5 ?? null,
          lh_at_10: r.lh10 ?? null,
          denies_at_10: r.dn10 ?? null,
          gold_at_10: r.gold10 ?? null,
          xp_at_10: r.xp10 ?? null,
        };
      })
    : null;
  const hasObjectives = Array.isArray(match.objectives);
  const mySideLaneGold = odLane ? (sameTeam ? odLane.gold[0] : odLane.gold[1]) : null;
  const enemySideLaneGold = odLane ? (sameTeam ? odLane.gold[1] : odLane.gold[0]) : null;
  const flippedOutcome = odLane?.outcome ? (INVERTED_LANE_OUTCOME[odLane.outcome] ?? odLane.outcome) : null;
  const myTeamLaneOutcome = odLane ? (sameTeam ? odLane.outcome : flippedOutcome) : null;
  const ourTowerTime = hasObjectives && odLane?.towers ? (sameTeam ? odLane.towers.ours : odLane.towers.theirs) : null;
  const theirTowerTime = hasObjectives && odLane?.towers ? (sameTeam ? odLane.towers.theirs : odLane.towers.ours) : null;

  return {
    ref: `od:lane:${targetSeat.hero}`,
    read_from: DEGRADED_SOURCE_MODE,
    hero: targetSeat.hero,
    lane: odLane?.lane ?? (p.is_roaming ? 'roaming' : LANE_NAME[p.lane] ?? null),
    role: odLane?.role?.pos ?? null,
    at_5_00: {
      last_hits: at(p.lh_t, 5),
      denies: at(p.dn_t, 5),
      gold: at(p.gold_t, 5),
      xp: at(p.xp_t, 5),
    },
    at_10_00: {
      last_hits: at(p.lh_t, 10),
      denies: at(p.dn_t, 10),
      gold: at(p.gold_t, 10),
      xp: at(p.xp_t, 10),
    },
    lane_efficiency_pct: Number.isFinite(p.lane_efficiency_pct) ? p.lane_efficiency_pct : null,
    lane_outcome: myTeamLaneOutcome,
    lane_gold_at_10: odLane ? { my_side: mySideLaneGold, enemy_side: enemySideLaneGold, gold_diff: mySideLaneGold - enemySideLaneGold } : null,
    lane_heroes: rowsBySlug,
    t1_tower_fall: hasObjectives && odLane?.towers ? {
      ours: ourTowerTime != null ? fmtClock(ourTowerTime) : null,
      theirs: theirTowerTime != null ? fmtClock(theirTowerTime) : null,
    } : null,
    kills_before_10_00: killsBefore10,
    ...(targetSeat.hero === seat.hero ? { my_deaths_before_10_00: null } : { hero_deaths_before_10_00: null }),
    matchup_baseline: odLane?.baseline ?? null,
    rank_lane: odLane?.rank_lane ?? null,
    gaps: [
      { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
      { topic: 'lane_deaths_and_rotations', reason: 'opendota_json_lacks_per_death_timestamps_and_1hz_rotations' },
      { topic: 'harass_and_regen', reason: 'no_combat_log_harass_or_regen_in_opendota_json' },
      ...(!hasObjectives ? [{ topic: 'objectives', reason: 'no_objectives_in_opendota_json' }] : []),
    ],
  };
}

function buildDegradedEconomy(match, targetSeat, seat, roster) {
  const p = targetSeat.raw ?? {};
  const durationSec = Number.isFinite(match.duration) ? Math.round(match.duration) : 0;
  const maxMin = Math.max(
    Array.isArray(p.gold_t) ? p.gold_t.length - 1 : 0,
    Array.isArray(match.radiant_gold_adv) ? match.radiant_gold_adv.length - 1 : 0,
    Math.floor(durationSec / 60),
  );
  const ov = buildDegradedMatchOverview(match, seat, roster);
  const phases = [];
  const totalPhases = Math.max(1, Math.ceil(Math.max(1, maxMin) / 10));
  for (let i = 0; i < totalPhases; i += 1) {
    const startMin = i * 10;
    const endMin = Math.min(maxMin, (i + 1) * 10);
    if (startMin > maxMin) break;
    const from = startMin * 60;
    const to = Math.min(durationSec || endMin * 60, endMin * 60);
    const valAt = (arr, m) => (Array.isArray(arr) && m < arr.length && Number.isFinite(arr[m]) ? Math.round(arr[m]) : null);
    const gStart = valAt(p.gold_t, startMin);
    const gEnd = valAt(p.gold_t, endMin);
    const lhStart = valAt(p.lh_t, startMin);
    const lhEnd = valAt(p.lh_t, endMin);
    const xpStart = valAt(p.xp_t, startMin);
    const xpEnd = valAt(p.xp_t, endMin);
    const phaseFights = Array.isArray(ov.fights)
      ? ov.fights.filter((f) => f.from >= from && f.from < (i === totalPhases - 1 ? Infinity : to))
      : null;
    const phaseBuildings = Array.isArray(ov.buildings)
      ? ov.buildings.filter((b) => b.t >= from && b.t < (i === totalPhases - 1 ? Infinity : to))
      : null;
    phases.push({
      ref: `od:phase:${targetSeat.hero}:${i + 1}`,
      from,
      to,
      clock: `${fmtClock(from)}–${fmtClock(to)}`,
      gold_gained: gStart != null && gEnd != null ? gEnd - gStart : null,
      last_hits_gained: lhStart != null && lhEnd != null ? lhEnd - lhStart : null,
      xp_gained: xpStart != null && xpEnd != null ? xpEnd - xpStart : null,
      my_team_gold_lead_start: playerGoldLeadAt(match, seat.team, from),
      my_team_gold_lead_end: playerGoldLeadAt(match, seat.team, to),
      fights: phaseFights ? phaseFights.length : null,
      ...(phaseFights?.length ? { fight_refs: phaseFights.map((f) => ({ ref: f.ref, clock: f.clock, my_team_deaths: f.my_team_deaths, enemy_deaths: f.enemy_deaths })) } : {}),
      my_team_buildings_taken: phaseBuildings ? phaseBuildings.filter((b) => b.taken_by === 'my_team').length : null,
      enemy_buildings_taken: phaseBuildings ? phaseBuildings.filter((b) => b.taken_by === 'enemy').length : null,
      ...(phaseBuildings?.length ? { building_refs: phaseBuildings.map((b) => ({ ref: b.ref, clock: b.clock, building: b.building, taken_by: b.taken_by })) } : {}),
      read_from: DEGRADED_SOURCE_MODE,
    });
  }

  return {
    hero: targetSeat.hero,
    tempo: {
      ref: `od:economy:${targetSeat.hero}`,
      ref_scope: 'summary',
      read_from: DEGRADED_SOURCE_MODE,
      hero: targetSeat.hero,
      final_net_worth: Number.isFinite(p.net_worth) ? p.net_worth : null,
      gold_per_min: Number.isFinite(p.gold_per_min) ? p.gold_per_min : null,
      xp_per_min: Number.isFinite(p.xp_per_min) ? p.xp_per_min : null,
      last_hits: Number.isFinite(p.last_hits) ? p.last_hits : null,
      camps_stacked: Number.isFinite(p.camps_stacked) ? p.camps_stacked : null,
      peak_lead: ov.peak_lead,
      deepest_deficit: ov.deepest_deficit,
      phases,
      open_one_in_full: 'economy_and_tempo { hero, ref } — open any od:fight:<n>, od:building:<n>, or od:phase:<hero>:<n> in full',
      gaps: [
        { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
        { topic: 'farm_regions_and_idle', reason: 'no_1hz_map_regions_or_idle_stretches_in_opendota_json' },
        ...(!Array.isArray(ov.fights) ? [{ topic: 'teamfights', reason: 'teamfights_not_present_in_opendota_json' }] : []),
        ...(!Array.isArray(ov.buildings) ? [{ topic: 'objectives', reason: 'no_objectives_in_opendota_json' }] : []),
      ],
    },
  };
}

const MAIN_INVENTORY_SLOTS = ['item_0', 'item_1', 'item_2', 'item_3', 'item_4', 'item_5'];
const BACKPACK_SLOTS = ['backpack_0', 'backpack_1', 'backpack_2'];

function buildDegradedProItems(match, targetSeat, lang, pd = patchForGame(match.match_id, match)) {
  const L = normalizeUiLang(lang);
  const p = targetSeat.raw ?? {};
  const purchaseLog = Array.isArray(p.purchase_log) ? p.purchase_log : null;
  const firstPurchased = new Map();
  if (purchaseLog) {
    for (const entry of purchaseLog) {
      const key = typeof entry?.key === 'string' ? entry.key.replace(/^item_/, '') : null;
      if (!key || !Number.isFinite(entry?.time) || firstPurchased.has(key)) continue;
      firstPurchased.set(key, fmtClock(entry.time));
    }
  }
  const minTrace = minimalTraceFor(match);
  const raw = proItemChoices(minTrace, { hero: targetSeat.hero }, { match, perspective: targetSeat.hero, lang: L, patchItems: pd.items });
  if (!raw || raw.error) return raw;
  // The minimal trace has no purchase log, so a row about an upgrade used up on pickup (Aghanim's Shard, #707) comes
  // back saying its purchase is not known: OpenDota's purchase log stands in for it when the record carries one.
  const adaptRow = ({ purchase_not_known: _noPurchasesInTrace, ...row }) => ({
    ...row,
    player_first_held: null,
    player_first_purchased: purchaseLog ? (firstPurchased.get(row.item) ?? null) : null,
    ...(row.consumed_on_pickup && !purchaseLog ? { purchase_not_known: 'no_purchase_log_in_opendota_json' } : {}),
  });
  const adaptSection = (sec) => (sec && Array.isArray(sec.items) ? { ...sec, items: sec.items.map(adaptRow) } : sec);
  const cleanNote = String(raw.note ?? '')
    .replace(/No first-held time means the player never held it\.\s*/i, '')
    .trim();
  const degradedNote = `${cleanNote}${cleanNote ? ' ' : ''}In OpenDota-only mode (no 1 Hz replay), player_first_held is always unknown (null never means the player did not hold the item); use player_first_purchased and item_timeline instead.`;
  return {
    ...raw,
    read_from: DEGRADED_SOURCE_MODE,
    mid_game_items: adaptSection(raw.mid_game_items),
    ...(raw.mid_game_items_in_the_patch_before
      ? { mid_game_items_in_the_patch_before: adaptSection(raw.mid_game_items_in_the_patch_before) }
      : {}),
    public_items_in_this_bracket: adaptSection(raw.public_items_in_this_bracket),
    built_more_against_these_enemies: Array.isArray(raw.built_more_against_these_enemies)
      ? raw.built_more_against_these_enemies.map(adaptRow)
      : raw.built_more_against_these_enemies,
    note: degradedNote,
    gaps: [
      ...(Array.isArray(raw.gaps) ? raw.gaps : []),
      { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
      { topic: 'player_first_held', reason: 'no_1hz_inventory_samples_in_opendota_json_null_does_not_mean_never_held' },
      ...(purchaseLog ? [] : [{ topic: 'purchase_log', reason: 'no_purchase_log_in_opendota_json' }]),
    ],
  };
}

function buildDegradedItems(match, targetSeat, lang) {
  const p = targetSeat.raw ?? {};
  const pd = patchForGame(match.match_id, match);
  const L = normalizeUiLang(lang);
  const purchaseLog = Array.isArray(p.purchase_log) ? p.purchase_log : null;
  const seen = new Set();
  const items = [];
  if (purchaseLog) {
    for (const entry of purchaseLog) {
      const key = typeof entry?.key === 'string' ? entry.key.replace(/^item_/, '') : null;
      if (!key || !Number.isFinite(entry?.time)) continue;
      if (seen.has(key)) continue;
      seen.add(key);
      const cost = Number(pd.items?.[key]?.cost ?? ITEM_NAMES[key]?.cost ?? 0);
      items.push({
        ref: `od:item:${targetSeat.hero}:${key}`,
        item: key,
        name: ITEM_NAMES[key]?.[L] ?? pd.items?.[key]?.dname ?? key,
        t: Math.round(entry.time),
        clock: fmtClock(entry.time),
        cost: Number.isFinite(cost) && cost > 0 ? cost : null,
        big: cost >= BIG_ITEM_MIN_GOLD,
        read_from: DEGRADED_SOURCE_MODE,
      });
    }
  }
  const hasMainSlots = MAIN_INVENTORY_SLOTS.every((slot) => Number.isFinite(p[slot]));
  const hasBackpackSlots = BACKPACK_SLOTS.every((slot) => Number.isFinite(p[slot]));
  let finalInventory = null;
  if (hasMainSlots) {
    const inv = [...MAIN_INVENTORY_SLOTS, ...BACKPACK_SLOTS]
      .filter((slot) => Number.isFinite(p[slot]))
      .map((slot) => itemById().get(p[slot]) ?? null)
      .filter(Boolean);
    if (p.aghanims_scepter) inv.push('ultimate_scepter');
    if (p.aghanims_shard) inv.push('aghanims_shard');
    finalInventory = [...new Set(inv)];
  }

  const pro = buildDegradedProItems(match, targetSeat, L, pd);

  return {
    hero: targetSeat.hero,
    item_timeline: {
      ref: `od:items:${targetSeat.hero}`,
      ref_scope: 'summary',
      read_from: DEGRADED_SOURCE_MODE,
      hero: targetSeat.hero,
      data_patch: pd.name,
      final_inventory: finalInventory,
      big_items_count: purchaseLog ? items.filter((it) => it.big).length : null,
      items: purchaseLog ? items : null,
      gaps: [
        { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
        ...(purchaseLog ? [] : [{ topic: 'purchase_log', reason: 'no_purchase_log_in_opendota_json' }]),
        ...(!hasMainSlots
          ? [{ topic: 'final_inventory', reason: 'incomplete_inventory_slots_in_opendota_json' }]
          : !hasBackpackSlots
            ? [{ topic: 'backpack_slots', reason: 'backpack_slots_not_present_in_opendota_json' }]
            : []),
        { topic: 'item_uses_and_delivery', reason: 'no_courier_delivery_delay_or_active_item_use_audit_in_opendota_json' },
      ],
    },
    ...(pro && !pro.error ? { pro_items: pro } : {}),
  };
}

function buildDegradedPowerSpikes(match, targetSeat, lang) {
  const p = targetSeat.raw ?? {};
  const itemsRes = buildDegradedItems(match, targetSeat, lang).item_timeline;
  const bigItems = Array.isArray(itemsRes.items)
    ? itemsRes.items.filter((it) => it.big).map((it) => ({ ref: it.ref, item: it.item, name: it.name, t: it.t, clock: it.clock, cost: it.cost }))
    : null;
  const xpT = Array.isArray(p.xp_t) ? p.xp_t : null;
  const thresholds = loadXpLevelThresholds();
  const levelEstimates = {};
  for (const lv of TARGET_SPIKE_LEVELS) {
    const xpNeed = thresholds?.[lv];
    if (!xpT || !Number.isFinite(xpNeed)) {
      levelEstimates[`level_${lv}_approx`] = null;
      continue;
    }
    const minIdx = xpT.findIndex((x) => Number.isFinite(x) && x >= xpNeed);
    levelEstimates[`level_${lv}_approx`] = minIdx >= 0 ? `${minIdx}:00` : null;
  }
  const killsLog = Array.isArray(p.kills_log) ? p.kills_log : null;
  const firstBig = bigItems?.[0] ?? null;
  const killsBeforeFirstBig = killsLog && firstBig ? killsLog.filter((k) => Number.isFinite(k?.time) && k.time < firstBig.t).length : null;
  const killsAfterFirstBig = killsLog && firstBig ? killsLog.filter((k) => Number.isFinite(k?.time) && k.time >= firstBig.t).length : null;

  return {
    ref: `od:spikes:${targetSeat.hero}`,
    read_from: DEGRADED_SOURCE_MODE,
    hero: targetSeat.hero,
    big_items: bigItems,
    level_timings_from_minute_xp: levelEstimates,
    first_big_item: firstBig,
    kills_before_first_big: killsBeforeFirstBig,
    kills_after_first_big: killsAfterFirstBig,
    gaps: [
      { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
      { topic: 'level_precision', reason: 'level_timings_are_minute_xp_approximations_without_1hz_level_samples' },
    ],
  };
}

function buildDegradedWards(match, targetSeat) {
  const p = targetSeat.raw ?? {};
  const obsLog = Array.isArray(p.obs_log) ? p.obs_log : null;
  const senLog = Array.isArray(p.sen_log) ? p.sen_log : null;
  const obsLeft = Array.isArray(p.obs_left_log) ? p.obs_left_log : null;
  const senLeft = Array.isArray(p.sen_left_log) ? p.sen_left_log : null;
  const leftByHandle = new Map();
  for (const row of [...(obsLeft ?? []), ...(senLeft ?? [])]) {
    if (row?.ehandle != null && Number.isFinite(row?.time)) leftByHandle.set(row.ehandle, Math.round(row.time));
  }
  const placements = [];
  if (obsLog || senLog) {
    const raw = [
      ...(obsLog ?? []).map((w) => ({ ...w, kind: 'observer' })),
      ...(senLog ?? []).map((w) => ({ ...w, kind: 'sentry' })),
    ]
      .filter((w) => Number.isFinite(w?.time))
      .sort((a, b) => a.time - b.time);
    raw.forEach((w, idx) => {
      const placed = Math.round(w.time);
      const removed = w.ehandle != null && leftByHandle.has(w.ehandle) ? leftByHandle.get(w.ehandle) : null;
      const lifespan = removed != null && removed >= placed ? removed - placed : null;
      placements.push({
        ref: `od:ward:${targetSeat.hero}:${idx + 1}`,
        kind: w.kind,
        t: placed,
        clock: fmtClock(placed),
        lifespan_sec: lifespan,
        read_from: DEGRADED_SOURCE_MODE,
      });
    });
  }
  return {
    ref: `od:wards:${targetSeat.hero}`,
    ref_scope: 'summary',
    read_from: DEGRADED_SOURCE_MODE,
    hero: targetSeat.hero,
    observers_placed: Number.isFinite(p.obs_placed) ? p.obs_placed : (obsLog ? obsLog.length : null),
    sentries_placed: Number.isFinite(p.sen_placed) ? p.sen_placed : (senLog ? senLog.length : null),
    placements: (obsLog || senLog) ? placements : null,
    gaps: [
      { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
      { topic: 'vision', reason: 'ward_placements_do_not_show_fog_of_war_or_who_saw_whom' },
      ...(!obsLeft && !senLeft ? [{ topic: 'ward_lifespan', reason: 'no_obs_left_log_or_sen_left_log_in_opendota_json' }] : []),
    ],
  };
}

function buildDegradedRoshan(match, targetSeat, seat, roster) {
  const objs = Array.isArray(match.objectives) ? match.objectives : null;
  const ov = buildDegradedMatchOverview(match, seat, roster);
  const takes = [];
  const tormentors = [];
  if (objs) {
    const aegisEvents = objs.filter((o) => o?.type === 'CHAT_MESSAGE_AEGIS' && Number.isFinite(o?.time));
    const roshKills = objs.filter((o) => o?.type === 'CHAT_MESSAGE_ROSHAN_KILL' && Number.isFinite(o?.time));
    roshKills.forEach((o, idx) => {
      const t = Math.round(o.time);
      const takenByMyTeam = o.team === seat.team;
      const aegis = aegisEvents.find((a) => Math.abs(a.time - o.time) <= 20) ?? null;
      const carrier = aegis != null
        ? (roster.find((h) => h.slot === aegis.player_slot || h.player_index === aegis.slot)?.hero ?? null)
        : null;
      const buildingsNext300 = Array.isArray(ov.buildings)
        ? ov.buildings.filter((b) => b.t >= t && b.t <= t + 300).map((b) => ({
          ref: b.ref, clock: b.clock, building: b.building, taken_by: b.taken_by,
        }))
        : null;
      takes.push({
        ref: `od:rosh:${targetSeat.hero}:${idx + 1}`,
        t,
        clock: fmtClock(t),
        taken_by: Number.isInteger(o.team) ? (takenByMyTeam ? 'my_team' : 'enemy') : null,
        aegis_carrier: carrier,
        buildings_next_300s: buildingsNext300,
        read_from: DEGRADED_SOURCE_MODE,
      });
    });
    const torKills = objs.filter((o) => o?.type === 'CHAT_MESSAGE_MINIBOSS_KILL' && Number.isFinite(o?.time));
    torKills.forEach((o, idx) => {
      const t = Math.round(o.time);
      const killer = roster.find((h) => h.slot === o.player_slot || h.player_index === o.slot) ?? null;
      tormentors.push({
        ref: `od:rosh:${targetSeat.hero}:t${idx + 1}`,
        t,
        clock: fmtClock(t),
        taken_by: killer ? (killer.team_id === seat.team ? 'my_team' : 'enemy') : (Number.isInteger(o.team) ? (o.team === seat.team ? 'my_team' : 'enemy') : null),
        read_from: DEGRADED_SOURCE_MODE,
      });
    });
  }
  return {
    ref: `od:roshan:${targetSeat.hero}`,
    ref_scope: 'summary',
    read_from: DEGRADED_SOURCE_MODE,
    hero: targetSeat.hero,
    takes_total: objs ? takes.length : null,
    takes: objs ? takes : null,
    tormentors_total: objs ? tormentors.length : null,
    tormentors: objs ? tormentors : null,
    gaps: [
      { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
      { topic: 'roshan_attempt_positions', reason: 'no_1hz_hitters_or_hero_positions_when_attempt_began_in_opendota_json' },
      ...(!objs ? [{ topic: 'objectives', reason: 'no_objectives_in_opendota_json' }] : []),
    ],
  };
}

function buildDegradedMacro(match, targetSeat, seat, roster) {
  const myTeamId = seat.team;
  const buybacks = [];
  let bbSeq = 0;
  for (const h of roster) {
    const p = match.players[h.player_index];
    if (!Array.isArray(p?.buyback_log)) continue;
    for (const bb of p.buyback_log) {
      if (!Number.isFinite(bb?.time)) continue;
      bbSeq += 1;
      buybacks.push({
        ref: `od:bb:${targetSeat.hero}:${bbSeq}`,
        hero: h.hero,
        side: h.hero === seat.hero ? 'me' : h.team_id === myTeamId ? 'ally' : 'enemy',
        t: Math.round(bb.time),
        clock: fmtClock(bb.time),
        read_from: DEGRADED_SOURCE_MODE,
      });
    }
  }
  buybacks.sort((a, b) => a.t - b.t);

  const p = targetSeat.raw ?? {};
  const playersWithBuybackLog = roster.filter((h) => Array.isArray(match.players[h.player_index]?.buyback_log));
  const allHaveBuybackLog = roster.length > 0 && playersWithBuybackLog.length === roster.length;
  const someHaveBuybackLog = playersWithBuybackLog.length > 0;
  const runesLog = Array.isArray(p.runes_log) ? p.runes_log : null;
  const runes = runesLog
    ? runesLog.filter((r) => Number.isFinite(r?.time)).map((r, idx) => ({
        ref: `od:rune:${targetSeat.hero}:${idx + 1}`,
        t: Math.round(r.time),
        clock: fmtClock(r.time),
        rune: RUNE_NAMES[Number(r.key)] ?? `rune_${r.key}`,
        read_from: DEGRADED_SOURCE_MODE,
      }))
    : null;

  const smokePurchases = Array.isArray(p.purchase_log)
    ? p.purchase_log.filter((x) => x?.key === 'smoke_of_deceit' && Number.isFinite(x?.time)).map((x) => ({
        t: Math.round(x.time),
        clock: fmtClock(x.time),
      }))
    : null;

  const isMe = targetSeat.hero === seat.hero;
  const heroBuybacksTotal = Array.isArray(p.buyback_log) ? p.buyback_log.length : null;
  return {
    ref: `od:macro:${targetSeat.hero}`,
    ref_scope: 'summary',
    read_from: DEGRADED_SOURCE_MODE,
    hero: targetSeat.hero,
    side: isMe ? 'me' : targetSeat.team === myTeamId ? 'ally' : 'enemy',
    smokes: null,
    ...(isMe
      ? { my_smoke_purchases: smokePurchases, my_buybacks_total: heroBuybacksTotal }
      : { hero_smoke_purchases: smokePurchases, hero_buybacks_total: heroBuybacksTotal }),
    buybacks_total: allHaveBuybackLog ? buybacks.length : null,
    buybacks: allHaveBuybackLog ? buybacks : null,
    runes_total: runes ? runes.length : null,
    runes,
    gaps: [
      { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
      { topic: 'smokes', reason: 'opendota_json_does_not_record_smoke_activations_or_20s_post_break_deaths' },
      { topic: 'diebacks_and_liquid_gold', reason: 'opendota_json_lacks_exact_death_timestamps_and_buyback_gold_reserve' },
      ...(!allHaveBuybackLog ? [{ topic: 'buyback_log', reason: someHaveBuybackLog ? 'partial_buyback_log_in_opendota_json' : 'no_buyback_log_in_opendota_json' }] : []),
    ],
  };
}

function buildDegradedSkillBuild(match, targetSeat) {
  const p = targetSeat.raw ?? {};
  const arr = Array.isArray(p.ability_upgrades_arr) ? p.ability_upgrades_arr : null;
  const stringUpgrades = arr
    ? arr.map((x, idx) => (typeof x === 'string' ? { level: idx + 1, ability: x, name: ALL_ABILITIES[x]?.dname ?? x } : null)).filter(Boolean)
    : [];
  const hasUnmappedNumeric = Boolean(arr && arr.some((x) => typeof x === 'number'));

  // Aggregate ability_uses observed inside teamfights (OpenDota gives exact ability string keys here!).
  const tfAbilityUses = {};
  if (Array.isArray(match.teamfights)) {
    for (const tf of match.teamfights) {
      const uses = tf?.players?.[targetSeat.player_index]?.ability_uses;
      if (!uses || typeof uses !== 'object') continue;
      for (const [ab, count] of Object.entries(uses)) {
        if (Number.isFinite(count) && count > 0) tfAbilityUses[ab] = (tfAbilityUses[ab] ?? 0) + Math.round(count);
      }
    }
  }

  return {
    ref: `od:skill_build:${targetSeat.hero}`,
    read_from: DEGRADED_SOURCE_MODE,
    hero: targetSeat.hero,
    final_level: Number.isFinite(p.level) ? p.level : null,
    upgrade_points_recorded: arr ? arr.length : null,
    upgrade_timeline: stringUpgrades.length ? stringUpgrades : null,
    teamfight_ability_uses: Object.keys(tfAbilityUses).length ? tfAbilityUses : null,
    gaps: [
      { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
      ...(hasUnmappedNumeric ? [{ topic: 'skill_build', reason: 'opendota_numeric_ability_ids_not_mapped' }] : []),
      ...(!arr ? [{ topic: 'skill_build', reason: 'no_ability_upgrades_in_opendota_json' }] : []),
    ],
  };
}

/**
 * Build the opening context for a degraded review or chat turn.
 */
export function buildDegradedContext(match, heroKey, lang = 'en') {
  const language = normalizeUiLang(lang);
  const roster = degradedHeroes(match);
  const seat = resolveSeat(match, heroKey);
  if (!seat) return null;
  const p = seat.raw ?? {};
  const gm = gameModeOf(match);
  return {
    match_id: Number(match.match_id),
    player_hero: seat.hero,
    source_mode: DEGRADED_SOURCE_MODE,
    hero_names: heroNamesMap(roster, language),
    place_names: placeNames(language),
    ...(gm.game_mode != null ? { game_mode: gm.game_mode, is_turbo: gm.is_turbo } : {}),
    scoreboard: {
      kills: p.kills ?? null,
      deaths: p.deaths ?? null,
      assists: p.assists ?? null,
      net_worth: p.net_worth ?? null,
      gold_per_min: p.gold_per_min ?? null,
      last_hits: p.last_hits ?? null,
    },
  };
}

/**
 * Build a compact, all-fact opening brief from OpenDota parsed match JSON.
 */
export function buildDegradedMatchBrief(match, heroKey, lang = 'en') {
  const language = normalizeUiLang(lang);
  const roster = degradedHeroes(match);
  const seat = resolveSeat(match, heroKey);
  if (!seat) return null;
  const pd = patchForGame(match.match_id, match);
  const ov = memoizeReport(match, 'od:overview', {}, { perspective: seat.hero }, () => buildDegradedMatchOverview(match, seat, roster));
  const km = memoizeReport(match, 'od:moments', { target: seat.hero }, { perspective: seat.hero }, () => buildDegradedKeyMoments(match, seat, seat, roster));
  const itemsRes = memoizeReport(match, 'od:items', { target: seat.hero }, { perspective: seat.hero, lang: language }, () => buildDegradedItems(match, seat, language)).item_timeline;
  const roles = inferRoles(match.players, true);
  const bracketInfo = reviewBracket(match.players ?? [], seat.raw ?? {});
  const bracket = bracketInfo
    ? { key: bracketInfo.key, name: BRACKET_LABEL[bracketInfo.key]?.[language] ?? bracketInfo.key, basis: bracketInfo.basis }
    : null;

  const sideLineup = (teamId) => roster
    .filter((h) => h.team_id === teamId)
    .map((h) => {
      const p = match.players[h.player_index] ?? {};
      const r = roles[h.player_index];
      return {
        hero: h.hero,
        pos: r?.pos ?? null,
        lane: p.is_roaming ? 'roaming' : (LANE_NAME[p.lane] ?? null),
        level: Number.isFinite(p.level) ? p.level : null,
        kills: p.kills ?? null,
        deaths: p.deaths ?? null,
        assists: p.assists ?? null,
        gpm: p.gold_per_min ?? null,
        net_worth: p.net_worth ?? null,
      };
    });

  let buildingsLost = null;
  if (Array.isArray(ov.buildings)) {
    const myLost = ov.buildings.filter((b) => b.taken_by === 'enemy');
    const enemyLost = ov.buildings.filter((b) => b.taken_by === 'my_team');
    buildingsLost = {
      my_team: myLost.length,
      enemy: enemyLost.length,
      ...(myLost[0] ? { first_my_team_fallen: { ref: myLost[0].ref, clock: myLost[0].clock } } : {}),
      ...(enemyLost[0] ? { first_enemy_fallen: { ref: enemyLost[0].ref, clock: enemyLost[0].clock } } : {}),
    };
  }

  const firstBigItems = Array.isArray(itemsRes.items)
    ? itemsRes.items.filter((it) => it.big).slice(0, 4).map((it) => ({
        ref: it.ref,
        item: it.item,
        name: it.name,
        clock: it.clock,
      }))
    : null;

  const gm = gameModeOf(match);
  const isTurbo = gm.is_turbo === true;
  return {
    ref: 'od:overview',
    ref_scope: 'summary',
    match_id: Number(match.match_id),
    player_hero: seat.hero,
    source_mode: DEGRADED_SOURCE_MODE,
    ...(gm.game_mode != null ? { game_mode: gm.game_mode, is_turbo: isTurbo } : {}),
    result: ov.result,
    duration: ov.duration,
    data_patch: {
      name: pd.name,
      ...(pd.hotfix ? { hotfix: pd.hotfix } : {}),
      exact: pd.exact,
      ...(pd.how ? { known_from: pd.how } : {}),
      ...(pd.exact ? {} : { reason: pd.reason ?? 'patch_not_established' }),
    },
    bracket,
    lineups: {
      my_team: sideLineup(seat.team),
      enemy: sideLineup(seat.team === 2 ? 3 : 2),
    },
    ...(buildingsLost ? { buildings_lost: buildingsLost } : {}),
    ...(ov.peak_lead ? { peak_lead: ov.peak_lead } : {}),
    ...(ov.deepest_deficit ? { deepest_deficit: ov.deepest_deficit } : {}),
    fights_total: ov.fights_total,
    fights_tally: ov.fights_tally,
    ...(Array.isArray(ov.fights) ? {
      fights: ov.fights.map((f) => ({
        ref: f.ref,
        clock: f.clock,
        my_team_deaths: f.my_team_deaths,
        enemy_deaths: f.enemy_deaths,
      })),
    } : {}),
    top_fights: Array.isArray(km.largest_changes) ? km.largest_changes.slice(0, 3) : null,
    my_deaths_total: seat.raw?.deaths ?? null,
    first_big_items: firstBigItems,
    gaps: [
      { topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' },
      { topic: 'no_1hz_data', reason: 'no_1hz_positions_cooldowns_control_chains_or_moment_replay' },
      ...(isTurbo ? [{ topic: 'turbo_mode_baselines', reason: 'turbo_mode_accelerated_gold_xp_and_weaker_towers_standard_baselines_do_not_apply' }] : []),
      ...(!Array.isArray(match.teamfights) ? [{ topic: 'teamfights', reason: 'teamfights_not_present_in_opendota_json' }] : []),
      ...(ov.gaps.some((g) => g.topic === 'teamfight_players') ? [{ topic: 'teamfight_players', reason: 'incomplete_teamfight_players_in_opendota_json' }] : []),
      ...(!Array.isArray(match.objectives) ? [{ topic: 'objectives', reason: 'no_objectives_in_opendota_json' }] : []),
      ...(!pd.exact ? [{ topic: 'data_patch', reason: pd.reason ?? 'patch_not_established' }] : []),
    ],
  };
}

/**
 * Create the degraded lookup toolkit exposing ONLY the 12 honest OpenDota-backed tools
 * (excluding all 1 Hz replay tools).
 */
export function createDegradedToolkit(match, heroKey, { lang = 'en', webSearch = null } = {}) {
  if (!canUseDegradedOpenDota(match)) return null;
  const language = normalizeUiLang(lang);
  const roster = degradedHeroes(match);
  const seat = resolveSeat(match, heroKey);
  if (!seat) return null;

  const minTrace = minimalTraceFor(match);
  const pd = patchForGame(match.match_id, match);
  const ctx = { match, perspective: seat.hero, lang: language, ultimateOf, ultimatesOf, patchItems: pd.items };
  const gamePatch = pd.exact || /hotfix/.test(pd.reason ?? '')
    ? { name: pd.name, released: RELEASES.find((r) => r.name === pd.name)?.rollout_by ?? null }
    : { name: null, released: null, reason: pd.reason ?? 'patch_not_established' };
  const names = heroNamesMap(roster, language);
  const context = buildDegradedContext(match, seat.hero, language);

  const tools = [
    ...DEGRADED_TOOL_SPECS.map(({ name, description, input_schema }) => ({ name, description, input_schema })),
    ...(webSearch ? [{
      name: WEB_SEARCH_TOOL.name,
      description: 'Uncited web search (max 2); verify mechanics via `match_patch_data` / `mechanics_lookup`.',
      input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false },
    }] : []),
  ];

  const targetOf = (rawHero) => (rawHero == null || rawHero === '' ? seat : resolveSeat(match, rawHero));

  const runTool = (name, args = {}, runOpts = {}) => {
    if (name === WEB_SEARCH_TOOL.name) {
      return webSearch ? webSearch(args ?? {}, { patch: gamePatch, ...(runOpts?.signal ? { signal: runOpts.signal } : {}) }) : { error: 'web_search_disabled' };
    }
    if (!DEGRADED_TOOL_SET.has(name) && !DEGRADED_RETIRED_TOOLS.has(name)) {
      return {
        error: 'unavailable_in_degraded_mode',
        tool: name,
        source_mode: DEGRADED_SOURCE_MODE,
        reason: 'This tool requires Valve .dem 1 Hz replay data, which has expired (>14 days).',
        available_tools: [...DEGRADED_TOOL_NAMES],
      };
    }

    let rawOut;
    if (name === 'match_overview') {
      rawOut = memoizeReport(match, 'od:overview', {}, { perspective: seat.hero }, () => buildDegradedMatchOverview(match, seat, roster));
    } else if (name === 'key_moments') {
      const target = targetOf(args.hero);
      rawOut = target ? memoizeReport(match, 'od:moments', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedKeyMoments(match, target, seat, roster)) : { error: 'unknown_hero', heroes: roster.map((h) => h.hero) };
    } else if (name === 'draft_and_timing') {
      const target = targetOf(args.hero);
      rawOut = target ? memoizeReport(match, 'od:draft', { target: target.hero }, { perspective: seat.hero, lang: language }, () => buildDegradedDraft(match, target, seat, roster, language)) : { error: 'unknown_hero', heroes: roster.map((h) => h.hero) };
    } else if (name === 'lane_report') {
      const target = targetOf(args.hero);
      rawOut = target ? memoizeReport(match, 'od:lane', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedLane(match, target, seat, roster)) : { error: 'unknown_hero', heroes: roster.map((h) => h.hero) };
    } else if (name === 'economy_and_tempo') {
      if (args.ref != null) {
        const wantedRef = typeof args.ref === 'string' ? args.ref.trim() : '';
        if (!wantedRef || !DEGRADED_RECORD_REF.test(wantedRef)) {
          rawOut = { error: 'unknown_ref', ref: args.ref ?? null, refs: 'od:fight:<n>, od:building:<n>, od:phase:<hero>:<n>' };
        } else {
          const got = resolveDegradedRef(match, wantedRef, { hero: seat.hero, lang: language, includeGaps: true });
          rawOut = got?.record
            ? { ...got.record, ...(got.gaps?.length ? { gaps: got.gaps } : {}) }
            : { error: 'unknown_ref', ref: wantedRef };
        }
      } else {
        const target = targetOf(args.hero);
        rawOut = target ? memoizeReport(match, 'od:economy', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedEconomy(match, target, seat, roster)) : { error: 'unknown_hero', heroes: roster.map((h) => h.hero) };
      }
    } else if (name === 'item_analysis') {
      const target = targetOf(args.hero);
      rawOut = target ? memoizeReport(match, 'od:items', { target: target.hero }, { perspective: seat.hero, lang: language }, () => buildDegradedItems(match, target, language)) : { error: 'unknown_hero', heroes: roster.map((h) => h.hero) };
    } else if (name === 'power_spikes') {
      const target = targetOf(args.hero);
      rawOut = target ? memoizeReport(match, 'od:spikes', { target: target.hero }, { perspective: seat.hero, lang: language }, () => buildDegradedPowerSpikes(match, target, language)) : { error: 'unknown_hero', heroes: roster.map((h) => h.hero) };
    } else if (name === 'ward_report') {
      const target = targetOf(args.hero);
      rawOut = target ? memoizeReport(match, 'od:wards', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedWards(match, target)) : { error: 'unknown_hero', heroes: roster.map((h) => h.hero) };
    } else if (name === 'roshan_report') {
      const target = targetOf(args.hero);
      rawOut = target ? memoizeReport(match, 'od:roshan', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedRoshan(match, target, seat, roster)) : { error: 'unknown_hero', heroes: roster.map((h) => h.hero) };
    } else if (name === 'macro_report') {
      const target = targetOf(args.hero);
      rawOut = target ? memoizeReport(match, 'od:macro', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedMacro(match, target, seat, roster)) : { error: 'unknown_hero', heroes: roster.map((h) => h.hero) };
    } else if (name === 'skill_build') {
      const target = targetOf(args.hero);
      rawOut = target ? memoizeReport(match, 'od:skill_build', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedSkillBuild(match, target)) : { error: 'unknown_hero', heroes: roster.map((h) => h.hero) };
    } else if (name === 'match_patch_data') {
      switch (args.kind) {
        case 'abilities': rawOut = heroAbilities(minTrace, { hero: args.hero }, ctx); break;
        case 'item':
          if (!args.item && Array.isArray(args.items) && args.items.length) {
            rawOut = { items: args.items.slice(0, 6).map((item) => itemInfo(minTrace, { item }, ctx)) };
          } else {
            rawOut = itemInfo(minTrace, { item: args.item }, ctx);
          }
          break;
        case 'hero': rawOut = heroInfo(minTrace, { hero: args.hero }, ctx); break;
        case 'patch': rawOut = patchChanges(minTrace, { ...(args.hero != null ? { hero: args.hero } : {}), ...(args.item != null ? { item: args.item } : {}) }, ctx); break;
        default: rawOut = { error: 'invalid_kind', kinds: ['abilities', 'item', 'hero', 'patch'] };
      }
    } else if (name === 'mechanics_lookup') {
      rawOut = mechanicsLookup(minTrace, args, ctx);
    } else if (name === 'match_baselines') {
      const kind = args.kind == null || args.kind === '' ? 'matchup' : args.kind;
      if (kind === 'matchup') rawOut = heroMatchup(minTrace, { hero: args.hero, against: args.against }, ctx);
      else if (kind === 'pro_items') {
        const target = targetOf(args.hero);
        rawOut = target ? buildDegradedProItems(match, target, language, pd) : proItemChoices(minTrace, { hero: args.hero }, ctx);
      } else rawOut = { error: 'invalid_kind', kinds: ['matchup', 'pro_items'] };
    }

    // Unified degraded contract: every OpenDota replay-backed tool carries top-level `source_mode`
    // and a top-level `gaps` array (without disturbing child `read_from`/`gaps` fields).
    let wrapped = rawOut;
    if (rawOut && typeof rawOut === 'object') {
      const isReplayDegraded = DEGRADED_REPLAY_TOOLS.has(name) && !rawOut.error;
      const topGaps = Array.isArray(rawOut.gaps)
        ? rawOut.gaps
        : Array.isArray(rawOut.draft?.gaps)
          ? rawOut.draft.gaps
          : Array.isArray(rawOut.tempo?.gaps)
            ? rawOut.tempo.gaps
            : Array.isArray(rawOut.item_timeline?.gaps)
              ? rawOut.item_timeline.gaps
              : (isReplayDegraded ? [{ topic: 'source_mode', reason: 'valve_replay_expired_opendota_parsed_only' }] : null);
      wrapped = {
        tool: name,
        ...(isReplayDegraded ? { source_mode: DEGRADED_SOURCE_MODE } : {}),
        ...rawOut,
        ...(isReplayDegraded && topGaps ? { gaps: topGaps } : {}),
      };
    }
    return withHeroNames(withChildRefHints(wrapped), names, language);
  };

  return {
    sourceMode: DEGRADED_SOURCE_MODE,
    seat: { key: seat.hero, team: seat.team, hero_id: seat.hero_id },
    rosterHeroes: minTrace.heroes,
    matchId: Number(match.match_id),
    language,
    ctx,
    tools,
    matchBrief: () => buildDegradedMatchBrief(match, seat.hero, language),
    spendSearches: (n) => webSearch?.spend?.(n),
    runTool,
    patch: (({ name, hotfix, exact, how, reason }) => ({ name, ...(hotfix ? { hotfix } : {}), exact, ...(how ? { known_from: how } : {}), ...(exact ? {} : { reason }) }))(pd),
    context,
  };
}

function summaryOf(result) {
  if (!result || typeof result !== 'object') return null;
  return Object.fromEntries(Object.entries(result).filter(([, v]) => !Array.isArray(v)));
}

/**
 * Deterministically recompute the evidence record behind an `od:...` (or reference) ref
 * directly from OpenDota parsed match JSON. Returns `{ ref, kind, record, names, gaps? }` or `null`.
 * @param {any} match
 * @param {string} ref
 * @param {{ hero?: string, lang?: string, includeGaps?: boolean }} [opts]
 */
export function resolveDegradedRef(match, ref, { hero, lang = 'en', includeGaps = false } = {}) {
  if (!canUseDegradedOpenDota(match) || typeof ref !== 'string') return null;
  if (!REF_SHAPE.test(ref)) return null;
  const language = normalizeUiLang(lang);
  const roster = degradedHeroes(match);
  const seat = resolveSeat(match, hero);
  if (!seat) return null;

  const minTrace = minimalTraceFor(match);
  const pd = patchForGame(match.match_id, match);
  const ctx = { match, perspective: seat.hero, lang: language, ultimateOf, ultimatesOf, patchItems: pd.items };
  const parts = ref.split(':');
  let record = null;
  let parentGaps = null;
  let outKind = parts[0];

  const fromParent = (parent, pick) => {
    if (!parent || parent.error) return null;
    if (Array.isArray(parent.gaps)) parentGaps = parent.gaps;
    return pick(parent);
  };

  if (parts[0] === 'od') {
    const [, kind, a, b] = parts;
    outKind = `od_${kind}`;
    const odOverview = () => memoizeReport(match, 'od:overview', {}, { perspective: seat.hero }, () => buildDegradedMatchOverview(match, seat, roster));
    const odMoments = (target) => memoizeReport(match, 'od:moments', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedKeyMoments(match, target, seat, roster));
    const odEconomy = (target) => memoizeReport(match, 'od:economy', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedEconomy(match, target, seat, roster));
    const odItems = (target) => memoizeReport(match, 'od:items', { target: target.hero }, { perspective: seat.hero, lang: language }, () => buildDegradedItems(match, target, language));
    const odWards = (target) => memoizeReport(match, 'od:wards', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedWards(match, target));
    const odRoshan = (target) => memoizeReport(match, 'od:roshan', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedRoshan(match, target, seat, roster));
    const odMacro = (target) => memoizeReport(match, 'od:macro', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedMacro(match, target, seat, roster));
    if (kind === 'overview' && a === undefined) {
      record = odOverview();
    } else if (kind === 'fight' && /^\d{1,3}$/.test(a ?? '') && b === undefined) {
      record = fromParent(odOverview(), (r) => (r.fights ?? []).find((f) => f.ref === ref) ?? null);
    } else if (kind === 'building' && /^\d{1,3}$/.test(a ?? '') && b === undefined) {
      record = fromParent(odOverview(), (r) => (r.buildings ?? []).find((x) => x.ref === ref) ?? null);
    } else if (kind === 'moments' && a && b === undefined) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odMoments(target), summaryOf) : null;
    } else if (kind === 'draft' && a && b === undefined) {
      const target = resolveSeat(match, a);
      record = target ? memoizeReport(match, 'od:draft', { target: target.hero }, { perspective: seat.hero, lang: language }, () => buildDegradedDraft(match, target, seat, roster, language)).draft : null;
    } else if (kind === 'lane' && a && b === undefined) {
      const target = resolveSeat(match, a);
      record = target ? memoizeReport(match, 'od:lane', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedLane(match, target, seat, roster)) : null;
    } else if (kind === 'economy' && a && b === undefined) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odEconomy(target).tempo, summaryOf) : null;
    } else if (kind === 'phase' && a && /^\d{1,2}$/.test(b ?? '')) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odEconomy(target).tempo, (r) => r.phases.find((x) => x.ref === ref) ?? null) : null;
    } else if (kind === 'items' && a && b === undefined) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odItems(target).item_timeline, summaryOf) : null;
    } else if (kind === 'item' && a && b) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odItems(target).item_timeline, (r) => (r.items ?? []).find((x) => x.ref === ref) ?? null) : null;
    } else if (kind === 'spikes' && a && b === undefined) {
      const target = resolveSeat(match, a);
      record = target ? memoizeReport(match, 'od:spikes', { target: target.hero }, { perspective: seat.hero, lang: language }, () => buildDegradedPowerSpikes(match, target, language)) : null;
    } else if (kind === 'wards' && a && b === undefined) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odWards(target), summaryOf) : null;
    } else if (kind === 'ward' && a && /^\d{1,3}$/.test(b ?? '')) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odWards(target), (r) => (r.placements ?? []).find((x) => x.ref === ref) ?? null) : null;
    } else if (kind === 'roshan' && a && b === undefined) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odRoshan(target), summaryOf) : null;
    } else if (kind === 'rosh' && a && /^t?\d{1,2}$/.test(b ?? '')) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odRoshan(target), (r) => (b.startsWith('t') ? r.tormentors ?? [] : r.takes ?? []).find((x) => x.ref === ref) ?? null) : null;
    } else if (kind === 'macro' && a && b === undefined) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odMacro(target), summaryOf) : null;
    } else if (kind === 'bb' && a && /^\d{1,3}$/.test(b ?? '')) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odMacro(target), (r) => (r.buybacks ?? []).find((x) => x.ref === ref) ?? null) : null;
    } else if (kind === 'rune' && a && /^\d{1,3}$/.test(b ?? '')) {
      const target = resolveSeat(match, a);
      record = target ? fromParent(odMacro(target), (r) => (r.runes ?? []).find((x) => x.ref === ref) ?? null) : null;
    } else if (kind === 'skill_build' && a && b === undefined) {
      const target = resolveSeat(match, a);
      record = target ? memoizeReport(match, 'od:skill_build', { target: target.hero }, { perspective: seat.hero }, () => buildDegradedSkillBuild(match, target)) : null;
    }
  } else {
    // Allow non-1Hz reference refs (`pro_items:*`, `lineup_timing`, `abilities:*`, `item_info:*`, `hero_info:*`, `matchup:*`, `patch_notes:*`).
    const [kind, a, b, c] = parts;
    if (kind === 'lineup_timing' && a === undefined) record = lineupTiming(minTrace, {}, ctx);
    else if (kind === 'pro_items' && a && b === undefined) {
      const target = resolveSeat(match, a);
      const r = target ? buildDegradedProItems(match, target, language, pd) : null;
      record = r && !r.error ? r : null;
    }
    else if (kind === 'abilities' && a && b === undefined) { const r = heroAbilities(minTrace, { hero: a }, ctx); record = r.error ? null : r; }
    else if (kind === 'item_info' && a && b === undefined) { const r = itemInfo(minTrace, { item: a }, ctx); record = r.error ? null : r; }
    else if (kind === 'hero_info' && a && b === undefined) { const r = heroInfo(minTrace, { hero: a }, ctx); record = r.error ? null : r; }
    else if (kind === 'matchup' && a && b && c === undefined) { const r = heroMatchup(minTrace, { hero: a, against: b }, ctx); record = r.error ? null : r; }
    else if (kind === 'patch_notes' && a && b === undefined) {
      const r = patchChanges(minTrace, heroInfo(minTrace, { hero: a }, ctx).error ? { item: a } : { hero: a }, ctx);
      record = r.error ? null : r;
    }
  }

  if (!record || record.ref !== ref) return null;
  const { tool: _tool, gaps, ...rest } = record;
  const resolvedGaps = Array.isArray(gaps) ? gaps : Array.isArray(parentGaps) ? parentGaps : null;
  const hNames = heroNamesMap(roster, language);
  const itemDisplay = {};
  for (const [k, v] of Object.entries(ITEM_NAMES)) {
    itemDisplay[k] = v?.[language] ?? v?.en ?? k;
  }
  const names = { ...hNames };
  const walkNames = (v) => {
    if (typeof v === 'string') {
      const stripped = v.replace(/^item_/, '');
      if (itemDisplay[stripped]) names[v] = itemDisplay[stripped];
    } else if (Array.isArray(v)) v.forEach(walkNames);
    else if (v && typeof v === 'object') Object.values(v).forEach(walkNames);
  };
  walkNames(rest);
  return {
    ref,
    kind: outKind,
    record: rest,
    ...(includeGaps && resolvedGaps?.length ? { gaps: resolvedGaps } : {}),
    names,
  };
}
