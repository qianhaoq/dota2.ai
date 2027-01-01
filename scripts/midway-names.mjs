#!/usr/bin/env node
/**
 * The names the game itself shows for the event's units and abilities. A run's replay names what killed a hero and
 * what hit it by key (`npc_dota_frog_melee_creep`, `axe_culling_blade_dc`); the player knows them by the name on the
 * health bar ("Hoplite", 重装步兵). Without this table the coach showed the key with its underscores taken out — a
 * name that exists nowhere in the game.
 *
 *   node scripts/midway-names.mjs                        rebuild lib/data/midway/names.json at the pin of midway-data.mjs
 *   node scripts/midway-names.mjs --translations <sha>   take Chinese, Russian and Spanish from that commit of the mirror
 *   node scripts/midway-names.mjs --check                rebuild in memory and fail when the file differs
 *
 * Where each name comes from:
 *   - English, and which keys are units and abilities at all: the pinned game files (the revision of
 *     scripts/midway-data.mjs) — the event's localization, its addon's tooltips, its unit table and the two tables
 *     of ability ids.
 *   - Chinese, Russian and Spanish of a unit: the same Valve localization file in dotabuff/d2vpkr (the mirror
 *     scripts/coach-abilities.mjs reads; the pinned source carries English only). A translation is taken only for a
 *     key whose English name in that commit equals the pinned one, so a unit the game has renamed since ships in
 *     English until the two agree.
 *   - Chinese of an ability: the event's addon ships its tooltips in English only. A hero's event copy of an
 *     ability (`axe_culling_blade_dc`, "Culling Blade") takes the Chinese of the ability it copies — the one whose
 *     key it ends with and whose English name is the same (lib/data/reference/data/abilities.json). Every other
 *     ability has its English name only.
 *   - The other languages of an event item that is not a souvenir or an augment (`item_dark_carnival_unwavering_condition`,
 *     "Unwavering Condition"): those of the item this repository already names with that exact English name — the
 *     event catalog's or the main game's (lib/data/reference/data/names.json). The catalog is built the same way.
 * Nothing here is translated by hand, and a key the files do not name is not in the table.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { UPSTREAM, pinnedRevision } from './midway-drift.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = resolve(root, 'lib/data/midway/names.json');
export const MIRROR = 'dotabuff/d2vpkr';
const LOCALIZATION = 'dark_carnival_game_mode_';
const OTHER = { zh: 'schinese', ru: 'russian', es: 'spanish' };

/** `"key" "value"` rows of a Valve localization or key-value file, first row of a key wins. Keys are lower-cased. */
export function tokens(text) {
  const out = new Map();
  for (const [, key, value] of String(text).replace(/^﻿/, '').matchAll(/^[ \t]*"([^"\n]+)"[ \t]+"((?:[^"\\\n]|\\.)*)"/gm)) {
    const k = key.toLowerCase();
    if (!out.has(k)) out.set(k, value);
  }
  return out;
}

/**
 * A localized name as a reader sees it: the grammar marks some languages carry (`#|m|#Кольяччи`) are dropped, a
 * non-breaking space is a space. A value that is a sentence or a template rather than a name gives null.
 */
export function shownName(value) {
  if (typeof value !== 'string') return null;
  const name = value.replace(/#\|[^|#]*\|#/g, '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
  if (!name || /[<>{}%\\]/.test(name)) return null;
  return name;
}

/** The top-level keys of one of the event's tables that start with `prefix`: what is a unit, or an item, of this event at all. */
export function tableKeys(table, prefix) {
  return new Set([...String(table).matchAll(/^\t"([a-z0-9_]+)"[ \t]*(?:\/\/.*)?\r?\n\t\{/gim)]
    .map(([, key]) => key.toLowerCase()).filter(key => key.startsWith(prefix)));
}
export const unitKeys = table => tableKeys(table, 'npc_dota_');

/** A unit's name row may carry a form suffix (`npc_dota_boss_cogliacci:n`): the key without it. */
const unitOf = key => key.replace(/:[a-z]+$/, '');

/**
 * @param {{ pinned: string, addon: string, table: string, mirror: Record<'en' | 'zh' | 'ru' | 'es', string> }} files
 * @returns {{ units: Record<string, Record<string, string>>, renamed: string[] }} `renamed`: units whose English
 *   name in the mirror's commit is not the pinned one — they carry English only.
 */
export function unitNames({ pinned, addon, table, mirror }) {
  const known = unitKeys(table);
  const english = new Map();
  for (const text of [pinned, addon]) {
    for (const [key, value] of tokens(text)) {
      const unit = unitOf(key);
      const name = shownName(value);
      if (name && known.has(unit) && !english.has(unit)) english.set(unit, name);
    }
  }
  const read = text => new Map([...tokens(text)].map(([key, value]) => [unitOf(key), shownName(value)]));
  const there = { en: read(mirror.en), zh: read(mirror.zh), ru: read(mirror.ru), es: read(mirror.es) };
  const units = {}, renamed = [];
  for (const key of [...english.keys()].sort()) {
    const en = english.get(key);
    const row = { en };
    if (there.en.get(key) === en) {
      for (const lang of ['zh', 'ru', 'es']) {
        const name = there[lang].get(key);
        if (name) row[lang] = name;
      }
    } else if (there.en.has(key)) renamed.push(key);
    units[key] = row;
  }
  return { units, renamed };
}

/**
 * @param {{ addon: string, ids: string[], heroAbilities: Array<{ id: string, en: string, zh?: string }> }} files
 * @returns {Record<string, { en: string, zh?: string }>} the event's abilities that have a tooltip name.
 */
export function abilityNames({ addon, ids, heroAbilities }) {
  const isAbility = new Set(ids.flatMap(text => [...tokens(text)].filter(([, id]) => /^\d+$/.test(id)).map(([key]) => key)));
  const copied = new Map(heroAbilities.filter(row => row?.id && row.en).map(row => [row.id, row]));
  const out = {};
  for (const [token, value] of tokens(addon)) {
    if (!token.startsWith('dota_tooltip_ability_')) continue;
    const key = token.slice('dota_tooltip_ability_'.length);
    const en = shownName(value);
    if (!en || key.startsWith('item_') || !isAbility.has(key)) continue;
    const row = { en };
    // The ability this one copies: the longest hero ability key it ends with, once the event's own suffix is off.
    const parts = key.replace(/_dc$/, '').split('_');
    for (let i = 0; i < parts.length - 1; i += 1) {
      const base = copied.get(parts.slice(i).join('_'));
      if (!base) continue;
      if (base.en === en && base.zh) row.zh = base.zh;
      break;
    }
    out[key] = row;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * @param {{ addon: string, tables: string[], known: Array<Record<string, string>>, souvenirs?: Iterable<string> }} files
 *   `known`: the name rows this repository already holds (`{ en, zh?, ru?, es? }`), to cross-reference by exact
 *   English name. `souvenirs`: the souvenir keys the catalog lists — it names those.
 * @returns {Record<string, Record<string, string>>} the event's own items, by key without `item_`, that have a
 *   tooltip name and that the catalog does not name: no augment, and no souvenir it lists.
 */
export function itemNames({ addon, tables, known, souvenirs = [] }) {
  const listed = new Set(souvenirs);
  const isItem = new Set(tables.flatMap(table => [...tableKeys(table, 'item_')]));
  const byEnglish = new Map();
  for (const row of known) {
    if (!row?.en) continue;
    const seen = byEnglish.get(row.en) ?? {};
    for (const lang of ['zh', 'ru', 'es']) {
      if (!row[lang]) continue;
      // Two items of one English name that disagree in a language: that language is not taken.
      seen[lang] = lang in seen && seen[lang] !== row[lang] ? null : row[lang];
    }
    byEnglish.set(row.en, seen);
  }
  const out = {};
  for (const [token, value] of tokens(addon)) {
    if (!token.startsWith('dota_tooltip_ability_item_')) continue;
    const item = token.slice('dota_tooltip_ability_'.length);
    const en = shownName(value);
    if (!en || !isItem.has(item) || item.startsWith('item_dark_carnival_affix_')) continue;
    if (item.startsWith('item_dark_carnival_relic_') && listed.has(item.slice('item_dark_carnival_relic_'.length))) continue;
    const row = { en };
    for (const [lang, name] of Object.entries(byEnglish.get(en) ?? {})) if (name) row[lang] = name;
    out[item.slice('item_'.length)] = row;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** One entry a line: a rename is a one-line diff. */
export function render({ revision, translations, units, abilities, items }) {
  const rows = record => Object.entries(record).map(([key, row]) => '    ' + JSON.stringify(key) + ': ' + JSON.stringify(row)).join(',\n');
  return '{\n'
    + '  "revision": ' + JSON.stringify(revision) + ',\n'
    + '  "translations": ' + JSON.stringify(translations) + ',\n'
    + '  "units": {\n' + rows(units) + '\n  },\n'
    + '  "abilities": {\n' + rows(abilities) + '\n  },\n'
    + '  "items": {\n' + rows(items) + '\n  }\n'
    + '}\n';
}

async function download(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw Error(url + ' ' + response.status);
  return response.text();
}

/** The mirror's newest commit: the translations are read at one commit, and the file says which. */
async function mirrorHead() {
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch('https://api.github.com/repos/' + MIRROR + '/commits/master', {
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'midway-names', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw Error('GitHub ' + response.status + ' for the newest commit of ' + MIRROR);
  return (await response.json()).sha;
}

async function main() {
  const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1] ?? null; };
  const check = process.argv.includes('--check');
  const current = await readFile(OUTPUT, 'utf8').catch(() => null);
  const revision = await pinnedRevision();
  // A check reads the commit the file was built from: it asks whether the file is what the script writes.
  const translations = arg('--translations') ?? (check && current ? JSON.parse(current).translations : await mirrorHead());
  if (!/^[0-9a-f]{40}$/.test(translations)) throw Error('Not a full commit id: ' + translations);
  const game = 'https://raw.githubusercontent.com/' + UPSTREAM + '/' + revision + '/game/';
  const there = 'https://raw.githubusercontent.com/' + MIRROR + '/' + translations + '/dota/resource/localization/' + LOCALIZATION;
  const [pinned, addon, table, custom, base, shop, relics, en, zh, ru, es] = await Promise.all([
    game + 'dota/pak01_dir/resource/localization/' + LOCALIZATION + 'english.txt',
    game + 'dota_addons/dark_carnival/resource/addon_english.txt',
    game + 'dota_addons/dark_carnival/scripts/npc/npc_units_custom.txt',
    game + 'dota_addons/dark_carnival/scripts/npc/npc_ability_ids_custom.txt',
    game + 'dota/pak01_dir/scripts/npc/npc_ability_ids.txt',
    game + 'dota_addons/dark_carnival/scripts/npc/npc_items_custom.txt',
    game + 'dota_addons/dark_carnival/scripts/npc/npc_items_relics.txt',
    there + 'english.txt',
    ...Object.values(OTHER).map(language => there + language + '.txt'),
  ].map(download));
  const json = async path => JSON.parse(await readFile(resolve(root, path), 'utf8'));
  const [reference, catalog, base_names] = await Promise.all([
    json('lib/data/reference/data/abilities.json'), json('lib/data/midway/catalog.json'), json('lib/data/reference/data/names.json'),
  ]);
  const { units, renamed } = unitNames({ pinned, addon, table, mirror: { en, zh, ru, es } });
  const abilities = abilityNames({ addon, ids: [custom, base], heroAbilities: Object.values(reference.heroes ?? {}).flat() });
  if (Object.keys(units).length < 50) throw Error('Only ' + Object.keys(units).length + ' units named: the files changed shape, read them before writing.');
  const items = itemNames({
    addon, tables: [shop, relics],
    known: [catalog.items, catalog.parts, catalog.souvenirs, base_names.items].flatMap(record => Object.values(record ?? {})),
    souvenirs: Object.keys(catalog.souvenirs ?? {}),
  });
  const text = render({ revision, translations, units, abilities, items });
  const count = lang => Object.values(units).filter(row => row[lang]).length;
  console.log(Object.keys(units).length + ' units (zh ' + count('zh') + ', ru ' + count('ru') + ', es ' + count('es') + '), '
    + Object.keys(abilities).length + ' abilities (zh ' + Object.values(abilities).filter(row => row.zh).length + '), '
    + Object.keys(items).length + ' items (zh ' + Object.values(items).filter(row => row.zh).length + ')');
  if (renamed.length) console.log('English only, renamed since the pin: ' + renamed.join(', '));
  if (check) {
    if (text !== current) { console.error('lib/data/midway/names.json is not what this script writes: run node scripts/midway-names.mjs'); process.exitCode = 1; }
    return;
  }
  await writeFile(OUTPUT, text);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
