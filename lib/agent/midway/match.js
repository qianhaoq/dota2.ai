/**
 * A four-player event record is not a ten-player scoreboard. Project only
 * whitelisted, attributable fields before the browser or advisor sees it.
 */
import { normalizeMatchId } from '../../../packages/review-engine/src/parseMatchId.js';
import { isMatchParsed } from '../../matchReview/matchParse.js';
import { loadDataJson } from '../../data/jsonLoader.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { book, catalog, clears } from './data.js';
import { nameOf } from './guide.js';
import { isMidwayMatch } from './identity.js';
import { publicJson } from './updates.js';

const number = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const rows = value => Array.isArray(value) && value.length ? value : null;
const bosses = [
  ['npc_dota_tidehunter_automaton', { en: 'Tidehunter', zh: '潮汐猎人', ru: 'Тайдхантер', es: 'Tidehunter' }],
  ['npc_dota_pugna_automaton', { en: 'Pugna', zh: '帕格纳', ru: 'Пугна', es: 'Pugna' }],
  ['npc_dota_life_stealer_automaton', { en: 'Lifestealer', zh: '噬魂鬼', ru: 'Лайфстилер', es: 'Lifestealer' }],
  ['npc_dota_lich_automaton', { en: 'Lich', zh: '巫妖', ru: 'Лич', es: 'Lich' }],
  ['npc_dota_sven_automaton', { en: 'Sven', zh: '斯温', ru: 'Свен', es: 'Sven' }],
  ['npc_dota_morphling_automaton', { en: 'Morphling', zh: '变体精灵', ru: 'Морфлинг', es: 'Morphling' }],
  ['npc_dota_boss_cogliacci', { en: 'Cogliacci', zh: '科里奥克奇', ru: 'Кольяччи', es: 'Cogliacci' }],
];
let names, byId;
function itemKeyOf(keyOrId) {
  names ??= loadDataJson('reference/data/names.json').items;
  byId ??= new Map(Object.entries(names).map(([key, value]) => [value.id, key]));
  const key = typeof keyOrId === 'string' ? keyOrId : book.itemKeys.get(keyOrId) ?? byId.get(keyOrId);
  if (!key || keyOrId === catalog.activator || key === 'dark_carnival_souvenir_activator') return null;
  if (!Object.hasOwn(catalog.items, key) && !Object.hasOwn(names, key)) return null;
  return key;
}

function itemName(keyOrId, lang) {
  const key = itemKeyOf(keyOrId);
  if (!key) return null;
  const value = Object.hasOwn(catalog.items, key) ? catalog.items[key] : names[key];
  return value ? nameOf(value, lang) : null;
}

function fightLog(p, lang) {
  const found = [];
  for (const [key, labels] of bosses) {
    // In particular hero_damage includes other players during carnival games.
    // Do not add those deaths to the scoreboard or infer ability / positioning.
    const dealt = number(p.damage?.[key]);
    const taken = number(p.damage_taken?.[key]);
    const deaths = rows(rows(p.deaths_log)?.filter(e => e?.key === key && number(e.time) != null)
      .map(e => e.time).sort((a, b) => a - b).slice(-12));
    if (dealt == null && taken == null && !deaths) continue;
    found.push({ boss: nameOf(labels, lang), dealt, taken, deaths });
  }
  return rows(found);
}

function purchases(p, hero, lang) {
  const pool = catalog.roster[hero.key];
  // The log also lists components (and sometimes a recipe at the same tick).
  // Only label finished purchases in the event pool.
  return rows(rows(p.purchase_log)?.flatMap(row => {
    if (number(row?.time) == null || !(pool.store.includes(row.key) || pool.antiques.includes(row.key))) return [];
    return [{ time: row.time, name: itemName(row.key, lang) }];
  }).sort((a, b) => a.time - b.time).slice(-16));
}

function playerRecord(p, lang, parsed) {
  const hero = book.heroById(p.hero_id);
  const itemPairs = Array.from({ length: 6 }, (_, i) => {
    const rawId = number(p['item_' + i]);
    const key = rawId != null ? itemKeyOf(rawId) : null;
    const label = key ? itemName(key, lang) : null;
    return label ? { key, label } : null;
  }).filter(Boolean);
  const items = itemPairs.map(x => x.label);
  const itemKeys = itemPairs.map(x => x.key);
  const upgrades = rows(p.ability_upgrades_arr)?.slice(0, 32).map(id =>
    number(id) != null ? nameOf(catalog.skills[id], lang) ?? null : null);
  return {
    hero: hero.key, level: number(p.level), deaths: number(p.deaths), spent: number(p.gold_spent),
    items: rows(items),
    ...(itemKeys.length ? { itemKeys } : {}),
    skills: upgrades?.some(Boolean) ? upgrades : null,
    fights: parsed === true ? fightLog(p, lang) : null,
    // These are totals against unit types, not rescue or item-return counts.
    boxDamage: parsed === true ? number(p.damage?.npc_dota_cogliacci_summon_box) : null,
    clownDamage: parsed === true ? number(p.damage?.npc_dota_cogliacci_box_clown) : null,
    purchases: parsed === true ? purchases(p, hero, lang) : null,
    souvenirs: null,
  };
}

function outcome(raw) {
  const results = new Set([raw.radiant_win, ...raw.players.map(p => p.custom_game?.winner)].filter(v => typeof v === 'boolean'));
  return results.size === 1 ? [...results][0] : null;
}

export function projectMatch(raw, id, language) {
  if (!isMidwayMatch(raw, id)) return null;
  const lang = normalizeUiLang(language);
  const parsed = isMatchParsed(raw) ? true : raw.od_data?.has_parsed === false ? false : null;
  const win = outcome(raw);
  // The public scoreboard has no difficulty. Attach a separately reviewed
  // replay only to the same win, with the same clock and all four heroes.
  const known = clears[String(id)];
  const verified = known?.difficulty === 5 && win === true && raw.start_time === known.start &&
    raw.duration === known.duration && raw.players.every(p => Number.isInteger(p.player_slot) &&
      known.players[book.heroById(p.hero_id).key]?.slot === p.player_slot);
  return {
    id: String(id), win, duration: number(raw.duration),
    difficulty: verified ? 'N5' : null, parsed,
    players: raw.players.map(p => playerRecord(p, lang, parsed)),
  };
}

// Optional community lookup. Never substitute a community game for a match,
// forward third-party text or treat a missing record as an empty loadout.
function souvenirsOf(data, raw, lang) {
  const players = data?.players;
  if (data?.match_id !== Number(raw.match_id) || data.start_time !== raw.start_time ||
      number(raw.duration) == null || data.duration !== raw.duration ||
      (typeof data.won === 'boolean' && outcome(raw) != null && outcome(raw) !== data.won) ||
      !Array.isArray(players) || players.length !== 4 ||
      new Set(players.map(p => p?.player_slot)).size !== 4 ||
      !raw.players.every(p => number(p.player_slot) != null &&
        players.some(x => x?.player_slot === p.player_slot && x.hero_id === p.hero_id))) return null;
  return raw.players.map(p => {
    const found = players.find(x => x.hero_id === p.hero_id);
    const list = rows(found.souvenirs)?.flatMap(row => {
      if (number(row?.time) == null || row.time > raw.duration || typeof row.key !== 'string') return [];
      const key = /^item_dark_carnival_relic_(\w+)$/.exec(row.key)?.[1];
      if (!key || !Object.hasOwn(catalog.souvenirs, key)) return [];
      return [{ time: row.time, key, name: nameOf(catalog.souvenirs[key], lang) }];
    });
    return rows(list?.sort((a, b) => a.time - b.time).slice(0, 12));
  });
}

export function createMatchReader({ getMatchDetail, fetchImpl = globalThis.fetch }) {
  return async function readMatch(id, language, { signal, souvenirs = false } = {}) {
    if (typeof id !== 'string' || normalizeMatchId(id) !== id) return { error: 'invalid_match' };
    const lang = normalizeUiLang(language);
    let raw;
    try {
      raw = await getMatchDetail(Number(id), { signal, timeoutMs: 12_000 });
    } catch {
      signal?.throwIfAborted();
      return { error: 'match_unavailable' };
    }
    signal?.throwIfAborted();
    if (!raw || String(raw.match_id) !== id) return { error: 'match_unavailable' };
    const match = projectMatch(raw, id, lang);
    if (!match) return { error: 'not_midway' };
    if (souvenirs && fetchImpl) {
      try {
        const data = await publicJson(fetchImpl, 'https://midwaystats.com/data/games/' + id + '.json', 4500, signal);
        const lists = souvenirsOf(data, raw, lang);
        if (lists) match.players.forEach((p, i) => { p.souvenirs = lists[i]; });
      } catch { signal?.throwIfAborted(); }
    }
    return { match: { ...match, canSupplement: Boolean(fetchImpl) } };
  };
}
