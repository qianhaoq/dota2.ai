// Rebuild the small, factual Midway index from a reviewed snapshot of Valve's
// game files. Review new heroes / changed mechanics before moving the pin.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { checkCombat } from './midway-combat.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const revision = '6b7e8b19cf7bc6bec917a9c9b6a3adef253d7edc';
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
const [pool, base, custom, strings, shop, finale, blessings, mode, rules] = await Promise.all([
  game + 'dark_carnival_game_mode_item_pool.vdata',
  game + 'npc/npc_ability_ids.txt',
  addon + 'scripts/npc/npc_ability_ids_custom.txt',
  addon + 'resource/addon_english.txt',
  addon + 'scripts/npc/npc_items_custom.txt',
  addon + 'scripts/npc/npc_abilities_cogliacci_boss.txt',
  game + 'events/dark_carnival/blessings.vdata',
  game + 'dark_carnival_game_mode.vdata',
  'dota/pak01_dir/resource/localization/dark_carnival_game_mode_english.txt',
].map(path => download(source + path)));

// The diagrams cite these exact event abilities. A patch changing one of
// these fields needs an editorial check before we move the snapshot.
const mechanics = {
  spotlight: { AbilityChannelTime: '7.0', hook_count: 3, transformed_spotlight_heal_reduction_pct: 50 },
  unicycle_move: { hit_radius: 225, whoopee_cloud_radius: 450, whoopee_cloud_duration: '6.0', whoopee_cloud_slow: -35 },
  the_box_summons: { stolen_item_count: 1, respawn_box_health: 30000, respawn_box_health_per_ascension: 2000 },
  wheel_of_wonder: { num_waves: 4, AbilityUnitDamageType: 'DAMAGE_TYPE_PURE', SpellImmunityType: 'SPELL_IMMUNITY_ENEMIES_YES' },
  impalement_arts: { wave_count: 4, warning_lead_time: '1.0', wave_angle_offset: 45 },
  whip: { whips_per_phase: 3, whip_interval: '0.5' },
  bounce_attack: { bounce_count: 3, impact_stun_duration: '0.5', roll_stun_duration: '1.0' },
};
for (const [ability, expected] of Object.entries(mechanics)) {
  const block = finale.split('"dark_carnival_cogliacci_' + ability + '"')[1]?.split('"dark_carnival_cogliacci_')[0];
  assert(block, 'Missing Cogliacci ability ' + ability);
  const values = Object.fromEntries([...block.matchAll(/"(\w+)"\s+"([^"]+)"/g)].map(([, k, v]) => [k, v]));
  for (const [key, v] of Object.entries(expected)) {
    assert.equal(values[key], String(v), 'Review Cogliacci ' + ability + '.' + key);
  }
}

// Walk the actual edges, not the order in which the nodes were serialized.
// Reject a branch or changed prerequisite before offering a new click order.
const numbers = v => Object.fromEntries([...v.matchAll(/\b(\w+)\s*=\s*(-?[\d.]+)\s*$/gm)].map(([, k, n]) => [k, Number(n)]));
const cfg = numbers(blessings);
const nodes = new Map(), next = new Map();
const tracks = ['shop', 'resources', 'power', 'discounts', 'fortune', 'survival', 'attack', 'spells'];
const keys = [];
const tree = blessings.split('m_mapBlessings =')[1].split('m_vecPaths =')[0];
for (const [, name, body] of tree.matchAll(/(\w+) =\s*\{([^{}]+)\}/g)) {
  const { nCost: cost, flValue: value } = numbers(body);
  const type = body.match(/BlessingType = "(\w+)"/)?.[1];
  assert(type && cost && value && rules.includes('DOTA_LabyrinthBlessing_' + type + '_Desc:'));
  nodes.set(name, { type, cost, value });
  if (body.includes('bStartNode = true')) {
    const index = Number(body.match(/Blessings_Category_(\d+)/)[1]) - 1;
    assert(rules.includes('Blessings_Category_' + (index + 1) + '"'));
    keys[index] = name;
  }
}
for (const [, from, to] of blessings.matchAll(/Node1 = "(\w+)"\s+Node2 = "(\w+)"/g)) {
  assert(nodes.has(from) && nodes.has(to) && !next.has(from));
  next.set(from, to);
}
assert.equal(nodes.size, 64);
const visited = new Set();
const paths = Object.fromEntries(tracks.map((path, i) => {
  const list = [];
  for (let key = keys[i]; key; key = next.get(key)) {
    assert(!visited.has(key));
    list.push(nodes.get(key));
    visited.add(key);
  }
  assert.equal(list.length, 8);
  return [path, list];
}));
const exchange = { base: cfg.m_nBlessingLevelBaseCost, step: cfg.m_nBlessingLevelCostPerLevel, paths };
assert.equal(exchange.base, 20);
assert.equal(exchange.step, 2);
assert.equal([...nodes.values()].reduce((sum, n) => sum + n.cost, 0), 146);
assert.match(rules, /legendary_augment_chance_Desc:f"\s+"Doubles chance for Augments to be Legendary\./);
const limits = numbers(mode);
for (const [field, expected] of Object.entries({
  m_nPlayerCount: 4, m_nPlayerStartingRespawns: 2, m_flPlayerRespawnTime: 6, m_flPlayerRespawnInvulnerabilityTime: 4,
  m_nLifePrice: 500, m_nLifePriceIncreasePerAscension: 100, m_nLifeMaxPrice: 800, m_nPlayerMaxHealthLostPerNoRespawnDeath: 30,
  m_nMaxHealthLostForNoRespawnDeaths: 90, m_nCarnivalTicketsPerStar: 1, m_nCarnivalTicketsForAscensionUnlock: 100,
  m_nCarnivalTicketsForFirstForm: 16, m_nCarnivalTicketsForSecondForm: 16, m_nPartyBonusPctPerMember: 5,
})) assert.equal(limits[field] ?? cfg[field], expected, 'Review Midway ' + field);
assert.deepEqual([...new Set([...mode.matchAll(/m_nRerollBaseCost = (\d+)/g)].map(([, n]) => Number(n)))], [50, 125, 200]);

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
    const standard = (abilities.heroes[id] ?? []).find(a => a.en === name)
      ?? Object.values(abilities.granted).find(a => a.hero === Number(id) && a.en === name);
    skills[n] = { en: name, zh: standard?.zh || name };
  }
}
assert.equal(Object.keys(roster).length, 31, 'Review the complete roster on a new patch');
// The event restores Solar Flare even though it isn't in Mirana's PvP kit.
assert.equal(ids.mirana_solar_flare, 1214);
assert.match(strings, /"DOTA_Tooltip_ability_mirana_solar_flare_Description"/);
skills[ids.mirana_solar_flare] = { en: 'Solar Flare', zh: '太阳金辉' };
for (const [key, zh] of Object.entries({
  legion_commander_gladiators_unite: '格斗士集结！', venomancer_snakekiss: '蛇吻', kunkka_return_dc: '返回',
})) {
  assert.equal(skills[ids[key]].en, words.get(key));
  skills[ids[key]].zh = zh;
}
assert.equal(ids.item_dark_carnival_souvenir_activator, 12422);
// Some opening souvenirs lift the normal level requirement on a specific
// skill. Keep this exception with that souvenir, never with the hero alone.
const early = {};
// "… can be learned at level 1." or "…, gains +1 max level, and costs 50% less mana."
const descriptions = /"DOTA_Tooltip_ability_item_dark_carnival_relic_(\w+)_Description"\s+"([^"\n]+?) can be learned at level 1(?=[ ,.])/gi;
for (const [, rawKey, name] of strings.matchAll(descriptions)) {
  const key = rawKey.toLowerCase();
  const skill = Object.values(skills).find(s => s.en === name);
  assert(Object.hasOwn(souvenirs, key) && skill, 'Missing unlock ' + name);
  early[key] = skill;
}
assert.equal(Object.keys(early).length, 35, 'Check level-one unlocks');
// Opening purchases can include ordinary components outside the event's
// list of finished items. Never add them to a hero's legal final-item pool.
const clears = JSON.parse(await readFile(resolve(root, 'lib/data/midway/clears.json'), 'utf8'));
const parts = {};
for (const { players } of Object.values(clears)) {
  for (const player of Object.values(players)) {
    const recorded = [...(player.opening ?? []), ...player.purchases].map(([, key]) => key);
    for (const key of [...recorded, ...(player.inventory ?? [])]) {
      if (!key || items[key] || parts[key]) continue;
      const item = names.items[key];
      if (!item) parts[key] = label(words.get('item_' + key));
      else parts[key] = { en: item.en, zh: item.zh, ...(spanish.has(item.en) ? { es: spanish.get(item.en) } : {}) };
    }
  }
}
await checkCombat({
  npc: name => download(source + addon + 'scripts/npc/npc_' + name + '.txt'),
  mode, finale, ids,
  baseItems: await download(source + game + 'npc/items.txt'),
  roomsData: await download(source + game + 'dark_carnival_game_mode_encounters.vdata'),
});
// Per-hero upgrades for special offers can point outside the ordinary
// shop and antique pools (for example Troll's Force Staff).
const offerUpgrades = {};
const overrides = mode.split('m_mapLimitedTimeOfferUpgrades =')[1].split('m_mapLimitedTimeSlotTypeToWeight')[0];
for (const [, item, block] of overrides.matchAll(/\bitem_(\w+)\s*=\s*\{\s*m_mapHeroToUpgrade\s*=\s*\{([^}]*)\}/g)) {
  const pairs = [...block.matchAll(/npc_dota_hero_(\w+)\s*=\s*"item_(\w+)"/g)];
  for (const [, hero, key] of pairs) assert(roster[hero] && items[key], hero + ' ' + key);
  offerUpgrades[item] = Object.fromEntries(pairs.map(([, hero, key]) => [hero, key]));
}
assert.equal(Object.keys(offerUpgrades.blink).length, 3);
assert.equal(Object.keys(offerUpgrades.force_staff).length, 11);
const index = { revision, activator: ids.item_dark_carnival_souvenir_activator, roster, items, souvenirs, skills, early, exchange, parts, offerUpgrades };
// One record per line keeps both changes and the generated file small.
const field = ([name, v]) => '  "' + name + '": ' + (typeof v === 'object'
  ? '{\n' + Object.entries(v).map(([k, row]) => '    "' + k + '": ' + JSON.stringify(row)).join(',\n') + '\n  }'
  : JSON.stringify(v));
const text = '{\n' + Object.entries(index).map(field).join(',\n') + '\n}\n';
if (process.argv.includes('--check')) assert.equal(text, await readFile(output, 'utf8'), 'Run node scripts/midway-data.mjs');
else await writeFile(output, text);
console.log('Midway', revision, Object.keys(roster).length, 'heroes,', Object.keys(items).length, 'build items,', Object.keys(souvenirs).length, 'souvenirs');
