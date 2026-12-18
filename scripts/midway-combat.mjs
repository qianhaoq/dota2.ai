// Invoked by midway-data.mjs for its exact revision. Fail on changed
// ability IDs, targets, tier magnitudes or damage, before updating the pin.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

async function data(name) {
  return JSON.parse(await readFile(new URL('../lib/data/midway/' + name + '.json', import.meta.url), 'utf8'));
}

// The event tables use nested, quoted KeyValues. Comments can include
// example keys. Only take records in these named addon tables.
export function table(raw) {
  const tokens = raw.replace(/\/\/[^\n]*/g, '').matchAll(/"([^"]*)"|([{}])/g);
  function record() {
    const row = new Map();
    for (const [, key, delimiter] of tokens) {
      if (delimiter === '}') return row;
      const [, value, next] = tokens.next().value;
      row.set(key, next === '{' ? record() : value);
    }
    return row;
  }
  return record().get('DOTAAbilities');
}

// Merged equal fields (both axe forms, two radii, etc.) and localized
// display order. A mirrored field must keep matching its partner.
const ORDER = {
  12486: [0], 12561: [0, 1], 12620: [1, 0], 12715: [0], 12716: [0, 2, 1],
  12791: [0], 13111: [0], 13199: [0, 1], 13420: [0, 2], 13458: [0, 1, 4],
};

/**
 * What the game files give one augment: its value groups, each field's four rank numbers, and which fields its
 * labels print, in their order. `row` is the augment's record in an affix table.
 */
export function ranksOf(id, row) {
  const values = [...row.get('AbilityValues')].filter(([, v]) => v instanceof Map);
  const fields = [...new Map(values.flatMap(([, v]) => [...v])).values()].map(t => t.trim().split(/\s+/).map(Number));
  return { values, fields, order: ORDER[id] ?? fields.map((_, i) => i) };
}

/** An augment the game no longer offers: its definition is gone from the affix tables, or switched off in them. */
export const gone = row => !row || row.get('AffixDropDisabled') === '1';

/** The numbers a rank label prints, without sign or unit: "+125 / +65" is [125, 65]. */
export const shownIn = label => label?.split(' / ').map(v => Number(v.replace(/[−+%s]/g, ''))) ?? null;

export async function checkCombat({ npc, mode, finale, baseItems, ids, roomsData }) {
  const [augments, plans, encounters, saves, common, pugna, morph, abilityGems, souvenirGems] = await Promise.all([
    ...['augments', 'plans', 'encounters', 'saves'].map(data),
    ...['abilities_custom', 'abilities_pugna_boss', 'abilities_morphling_boss', 'items_affixes', 'items_souvenir_affixes'].map(npc),
  ]);
  // Only the active room rotation is playable. The encounters file also
  // contains unused candidates and an alternative ending above N5.
  const rooms = await data('rooms');
  const rotation = [...mode.matchAll(/m_vecEncounterNames\s*=\s*\[([^\]]+)\]/g)]
    .map(([, names]) => [...names.matchAll(/"(\w+)"/g)].map(([, key]) => key));
  assert.deepEqual(rotation[0], ['starting_room']);
  const live = rotation.slice(1, 14).flatMap((names, i) => {
    const n = i + 1;
    if (n === 4 || n === 9) {
      const bosses = Object.keys(encounters).filter(k => encounters[k].stage === (n === 4 ? 'first' : 'second'));
      assert.deepEqual(names.sort(), bosses.map(k => 'combat_' + n + '_' + k + '_automaton').sort());
      return [];
    }
    for (const key of names) assert.equal(rooms[key]?.number, n, key);
    return names;
  });
  assert.deepEqual(live.sort(), Object.keys(rooms).sort());
  assert.deepEqual(rotation.slice(14, 16).flat(), ['combat_15_cogliacci', 'combat_16_cogliacci_transformed']);
  assert.match(roomsData, /combat_13_holdout_stadium\s*=\s*\{[^}]*m_nDuration = 120\b/);
  const lookup = new Map(Object.entries(ids).map(([k, n]) => [k.toLowerCase(), n]));
  const definitions = new Map([...table(abilityGems), ...table(souvenirGems)]);
  const priority = new Set(Object.values(plans).flatMap(p => [...p.augments.flat(), ...p.specials]));
  for (const [key, entry] of Object.entries(augments.options)) {
    const id = Number(key), name = 'item_dark_carnival_affix_' + entry.key;
    assert.equal(lookup.get(name.toLowerCase()), id, name);
    if (!entry.targets.length) continue;
    const row = definitions.get(name);
    // An augment a recorded run socketed can leave the game. It stays in the table to name that socket, marked
    // retired, and is never recommended.
    if (entry.retired) {
      assert(gone(row) && !priority.has(id), 'Review retired ' + name);
      continue;
    }
    assert(!gone(row), name);
    const { values, fields, order } = ranksOf(id, row);
    const relic = values.find(([k]) => k.startsWith('item_dark_carnival_relic_'));
    assert.deepEqual(entry.targets, relic ? ['s-' + relic[0].slice('item_dark_carnival_relic_'.length)]
      : values.map(([k]) => 'a-' + lookup.get(k.toLowerCase())), name);
    if (!priority.has(id)) continue;
    // Two attack-interval special cases only use text. The client field
    // alone doesn't establish whether an increase changes rate or period.
    // An augment whose values the game restructured shows no numbers until a person has read the new ones
    // (midway-update.mjs marks it `unread`): its name stays, nothing is held to the files, nothing is claimed.
    if (!entry.values) {
      assert([13053, 13065].includes(id) || entry.unread === true, name);
      continue;
    }
    assert(!entry.unread, name + ' is marked unread and has values');
    for (const f of fields) assert(order.some(i => String(f) === String(fields[i])), name);
    for (const [, group] of values) {
      for (const [field, raw] of group) assert.equal(new Map(values.flatMap(([, v]) => [...v])).get(field), raw, name);
    }
    assert.equal(entry.values.length, 4, name);
    entry.values.forEach((label, i) => {
      const actual = order.map(k => Math.abs(fields[k][i]));
      assert.deepEqual(shownIn(label), actual.some(n => n !== 0) ? actual : null, name + ' rank ' + (i + 1));
    });
  }

  const abilities = new Map([common, pugna, morph, finale].flatMap(raw => [...table(raw)]));
  const check = (key, type, ...fields) => {
    const a = abilities.get('dark_carnival_' + key);
    assert(a, key);
    assert.equal(a.get('AbilityUnitDamageType'), 'DAMAGE_TYPE_' + (type === 'magic' ? 'MAGICAL' : type.toUpperCase()), key);
    for (const [field, ...expected] of fields) {
      const raw = a.get(field) ?? a.get('AbilityValues').get(field);
      const values = (raw instanceof Map ? raw.get('value') : raw).trim().split(/\s+/).map(Number);
      assert.deepEqual(values.slice(values.length === 1 ? 0 : 4, values.length === 1 ? 1 : 4 + expected.length), expected, key + '.' + field);
    }
  };
  // Room-specific cues in rooms.json. Several NPC names have no event prefix.
  for (const [name, fields] of Object.entries({
    dark_carnival_bubble_cannon: { projectile_count: 9 },
    dark_carnival_cosmic_jelly_acid_burst: { radius: 330 },
    dark_carnival_frogmen_tendrils_of_the_deep: { range: 600 },
    giant_clown_melee_smash: { impact_radius: 225, stun_duration: 0.6 },
    dark_carnival_frog_shaman_fish_hex: { duration: 2 },
    dark_carnival_tendril_of_beyond_strike: { AbilityCastPoint: 1.2 },
    frog_emerge: { AbilityCastPoint: 1.7, radius: 300 },
    dark_carnival_splitting_horror_split_large: { split_count: 3 },
    dark_carnival_splitting_horror_split_medium: { split_count: 4 },
    pie_catapult_pie_launch: { radius: 275, movement_slow: 50, attack_speed_slow: 50 },
    dark_carnival_broodmother_lay_eggs: { egg_count: 3, hatch_time: 6, spiderlings_per_egg: 2 },
    dark_carnival_undead_ogre_seal_flop: { radius: 360, stun_duration: 1 },
    dark_carnival_frog_mystic_bubble_lob: { radius: 275, stun_duration: 1.2 },
    dark_carnival_undead_tusk_bone_ball: { windup: 1.5 },
    dark_carnival_undead_tusk_walrus_kick: { push_length: 600 },
    dark_carnival_undying_clown_tombstone: { tombstone_health: 12, zombie_interval: 4 },
    dark_carnival_primal_beast_boss_onslaught: { cast_count: 2 },
    dark_carnival_primal_beast_trample: { effect_radius: 300, duration: 5.5 },
    giga_frog_rock_throw: { impact_radius: 225, stun_duration: 1.4 },
    giga_clown_jump_smash: { impact_radius: 375, attack_damage_pct: 175, stun_duration: 1.25 },
    dark_carnival_faceless_void_time_zone_bolt: { zone_radius: 375, zone_duration: 5, enemy_move_slow: 50, enemy_cast_slow: 50 },
    dark_carnival_gaoler_shock: { shock_interval: 0.7 },
    dark_carnival_naga_siren_ensnare: { root_duration: 1.5 },
  })) {
    const ability = abilities.get(name);
    assert(ability, name);
    for (const [field, expected] of Object.entries(fields)) {
      const raw = ability.get(field) ?? ability.get('AbilityValues').get(field);
      assert.equal(Number(raw instanceof Map ? raw.get('value') : raw), expected, name + '.' + field);
    }
  }
  const sources = {
    tidehunter: { ravage: ['ravage', 'damage'] },
    pugna: { blast: ['nether_blast', 'blast_damage'] },
    life_stealer: { rage: ['swipe', 'rage_damage'], leap: ['open_wounds', 'impact_damage'], infest: ['infest', 'explosion_damage'] },
    sven: { cleave: ['cleaving_strike', 'gods_strength_damage'], hammer: ['storm_hammer', 'AbilityDamage'] },
    lich: { spire: ['chain_frost_linear', 'damage'], bomb: ['icicle_bomb', 'explosion_damage'] },
    morphling: { strike: ['agi_adaptive_strike', 'AbilityDamage'], wave: ['str_waveform', 'AbilityDamage'], tidal: ['tidal_wave', 'wave_damage'] },
  };
  for (const [boss, { attacks }] of Object.entries(encounters)) {
    for (const attack of attacks.filter(row => row.hit)) {
      const [ability, field] = sources[boss][attack.key];
      check(boss + '_automaton_' + ability, attack.type, [field, attack.hit]);
    }
  }
  // The wave logs as physical in 44 hits despite the magical KV tag.
  // Keep that discrepancy visible and out of the damage estimator.
  check('sven_automaton_cleave_wave', 'magic', ['wave_damage', 1715]);
  check('sven_automaton_cleaving_strike', 'physical', ['damage', 1365], ['gods_strength_cooldown', 0.75], ['angle', 140], ['radius', 500]);
  check('tidehunter_automaton_dead_in_the_water', 'magic', ['attacks_to_destroy', 3], ['chain_length', 350]);
  check('pugna_automaton_life_drain', 'magic', ['damage_to_interrupt', 2000]);
  check('life_stealer_automaton_infest', 'magic', ['explosion_radius', 450]);
  check('lich_automaton_hypothermia', 'pure', ['push_distance', 800], ['freeze_duration', 1.5]);
  for (const [key, ability, field] of [
    ['whip', 'whip', 'damage'], ['unicycle', 'unicycle_move', 'damage'], ['spotlight', 'spotlight', 'hook_damage'],
    ['wheels', 'wheel_of_wonder', 'wheel_damage'], ['daggers', 'impalement_arts', 'dagger_damage'],
    ['balls', 'bounce_attack', 'impact_damage'], ['balls', 'bounce_attack', 'roll_damage'],
  ]) check('cogliacci_' + ability, saves[key].type, [field, ...saves[key].hit]);

  const offers = mode.split('m_LimitedTimeOfferItems =')[1].split(']')[0];
  for (const [key, field, value] of [
    ['blink', 'blink_range', '1200'], ['force_staff', 'push_length', '600'], ['cyclone', 'cyclone_duration', '2.5'],
    ['wind_waker', 'cyclone_duration', '2.5'], ['black_king_bar', 'spell_reduce', '60'],
  ]) {
    assert(offers.includes('"item_' + key + '"'));
    const item = baseItems.split('"item_' + key + '"').find((block, i) => i && /^\s*\{/.test(block)).split('\n\t}')[0];
    assert.equal(item.split('"' + field + '"')[1]?.trim().split('"')[1], value, key);
  }
  const unread = Object.values(augments.options).filter(entry => entry.unread).length;
  console.log('Midway verified', priority.size, 'recommended augments' + (unread ? ' (' + unread + ' unread, shown without numbers)' : '') + ',', live.length, 'room variants and N5 boss values');
}
