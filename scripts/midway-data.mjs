// Rebuild the small, factual Midway index from a reviewed snapshot of Valve's
// game files. Review new heroes / changed mechanics before moving the pin.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const revision = '0e84057648b457117a73390f7bc6299cc03e7eb2';
const source = 'https://raw.githubusercontent.com/SteamTracking/GameTracking-Dota2/' + revision + '/game/';
const addon = 'dota_addons/dark_carnival/';
const game = 'dota/pak01_dir/scripts/';
const output = resolve(root, 'lib/data/midway/catalog.json');
const json = async (key) => JSON.parse(await readFile(resolve(root, 'lib/data/reference/data/' + key + '.json'), 'utf8'));
const [names, abilities] = await Promise.all([json('names'), json('abilities')]);
async function download(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw Error(url + ' ' + response.status);
  return response.text();
}
const [pool, base, custom, strings, shop] = await Promise.all([
  game + 'dark_carnival_game_mode_item_pool.vdata',
  game + 'npc/npc_ability_ids.txt',
  addon + 'scripts/npc/npc_ability_ids_custom.txt',
  addon + 'resource/addon_english.txt',
  addon + 'scripts/npc/npc_items_custom.txt',
].map(path => download(source + path)));

// Valve's localized display names, cross-referenced by exact English name.
// Only names present in the pinned game files make it into the index.
async function displayNames(lang) {
  const lists = await Promise.all(['items', 'souvenirs'].map(page => download('https://midwaywiki.com/' + lang + '/' + page)));
  const labels = lists.join('\n').replaceAll('&#39;', "'").replaceAll('&amp;', '&').replaceAll('\u00a0', ' ');
  return new Map([...labels.matchAll(/<a href="\/\w+\/(?:item|souvenir)\/[\w-]+">([^<>]+?) \(([^<>]+)\)<\/a>/g)].map(([, label, name]) => [name, label]));
}
const [chinese, spanish] = await Promise.all(['zh', 'es'].map(displayNames));
const ids = Object.fromEntries([...(base + '\n' + custom).matchAll(/"(\w+)"\s+"(\d+)"/g)].map(([, k, v]) => [k, Number(v)]));
const words = new Map([...strings.matchAll(/"DOTA_Tooltip_ability_(\w+)"\s+"([^"\n]+)"/gi)].map(([, k, v]) => [k.toLowerCase(), v]));
words.set('item_pelt_of_the_old_wolf', 'Pelt of the Old Wolf'); // Only the recipe carries this item's name in the addon.
const recipes = new Map([...shop.matchAll(/"ItemResult"\s+"item_(\w+)"\s+"ItemRequirements"\s*\{\s*"01"\s+"(.+?)"/g)]
  .map(([, k, row]) => [k, row.split(';').map(x => x.slice(5).replace('*', ''))]));
const roster = {};
const items = {};
const souvenirs = {};
const skills = {};
function label(en) {
  const zh = chinese.get(en);
  assert(zh, 'Check the translation for ' + en);
  return { en, zh, ...(spanish.has(en) ? { es: spanish.get(en) } : {}) };
}
function itemLabel(key, name) {
  const translated = label(name);
  // Single-component upgrades refer to the fully upgraded base item. The
  // display name in the generic item glossary does not include its level.
  const level = { necronomicon_3: 3, dagon_5: 5 }[key];
  if (!level) return translated;
  return Object.fromEntries(Object.entries(translated).map(([lang, title]) =>
    [lang, title + (lang === 'zh' ? '（' + level + '级）' : ' ' + level)]));
}
for (const [, slug, block] of pool.matchAll(/m_sHeroName\s*=\s*"npc_dota_hero_(\w+)"([\s\S]+?)\n\t\}/g)) {
  const hero = Object.entries(names.heroes).find(([, h]) => h.slug === slug);
  assert(hero, 'Missing hero ' + slug);
  const [id, { en, zh }] = hero;
  const [store, antiques, opening, flex] = [...block.matchAll(/m_vecItemNames\s*=\s*\[([^\]]+)\]/g)].map(([, list]) =>
    [...list.matchAll(/"item_(?:dark_carnival_relic_)?(\w+)"/g)].map(([, name]) => name));
  assert(store?.length && antiques?.length && opening?.length && flex?.length, 'Pool changed ' + slug);
  roster[slug] = { id: Number(id), en, zh, store, antiques, opening, flex };
  for (const key of [...store, ...antiques, ...antiques.flatMap(k => recipes.get(k) ?? [])]) {
    const name = words.get('item_' + key) || names.items[key]?.en;
    const itemId = ids['item_' + key] ?? names.items[key]?.id;
    assert(name && itemId, 'Missing item ' + key);
    items[key] = { id: itemId, ...itemLabel(key, name), ...(antiques.includes(key) ? { parts: recipes.get(key) } : {}) };
  }
  for (const key of [...opening, ...flex]) {
    const name = words.get('item_dark_carnival_relic_' + key);
    assert(name, 'Missing souvenir ' + key);
    souvenirs[key] = label(name);
  }
  for (const a of abilities.heroes[id] ?? []) {
    if (ids[a.id]) skills[ids[a.id]] = { en: a.en, zh: a.zh };
  }
  for (const [key, n] of Object.entries(ids)) {
    if (n < 12000 || !key.startsWith(slug + '_') || !words.has(key)) continue;
    const name = words.get(key);
    const standard = (abilities.heroes[id] ?? []).find(a => a.en === name);
    skills[n] = { en: name, zh: standard?.zh || name };
  }
}
assert.equal(Object.keys(roster).length, 31, 'Review the complete roster on a new patch');
assert.equal(ids.item_dark_carnival_souvenir_activator, 12422);
const index = { revision, activator: ids.item_dark_carnival_souvenir_activator, roster, items, souvenirs, skills };
// One record per line keeps both changes and the generated file small.
const field = ([name, v]) => '  "' + name + '": ' + (typeof v === 'object'
  ? '{\n' + Object.entries(v).map(([k, row]) => '    "' + k + '": ' + JSON.stringify(row)).join(',\n') + '\n  }'
  : JSON.stringify(v));
const text = '{\n' + Object.entries(index).map(field).join(',\n') + '\n}\n';
if (process.argv.includes('--check')) assert.equal(text, await readFile(output, 'utf8'), 'Run node scripts/midway-data.mjs');
else await writeFile(output, text);
console.log('Midway', revision, Object.keys(roster).length, 'heroes,', Object.keys(items).length, 'build items,', Object.keys(souvenirs).length, 'souvenirs');
