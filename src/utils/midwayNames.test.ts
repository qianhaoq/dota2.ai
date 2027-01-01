import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createMidwayTraceBuilder } from '../../packages/review-engine/src/trace/index.js';
import { catalog, names } from '../../lib/agent/midway/data.js';
import { humanizeMidwayAbility, humanizeMidwayUnit, projectMidwayTrace, runMidwayTool, stripToolEvidence } from '../../lib/agent/midway/tools.js';
import { abilityNames, itemNames, render, shownName, tokens, unitNames } from '../../scripts/midway-names.mjs';

/**
 * A run's replay names what killed a hero and what hit it by key. The coach showed such a key with its underscores
 * taken out ("frog melee creep", "dark carnival unwavering condition") — names that exist nowhere in the game. They
 * now come from the game's own files (#807): 重装步兵 / Hoplite for `npc_dota_frog_melee_creep`.
 */
const kv = (rows: Record<string, string>) => '"lang"\n{\n' + Object.entries(rows).map(([k, v]) => `\t\t"${k}"\t\t"${v}"`).join('\n') + '\n}\n';
const table = (...keys: string[]) => '"DOTAUnits"\n{\n' + keys.map(k => `\t"${k}"\n\t{\n\t\t"BaseClass"\t"npc_dota_creature"\n\t}\n`).join('') + '}\n';

describe('reading the game\'s name files (scripts/midway-names.mjs)', () => {
  it('reads key and value rows, the first row of a key winning, keys in lower case', () => {
    const read = tokens('﻿"lang"\r\n{\r\n\t"DOTA_Tooltip_Ability_x"\t"One"\r\n\t"dota_tooltip_ability_x"\t"Two"\r\n\t"quoted"\t"a \\"b\\""\r\n}\r\n');
    expect(read.get('dota_tooltip_ability_x')).toBe('One');
    expect(read.get('quoted')).toBe('a \\"b\\"');
  });

  it('shows a name as a reader sees it, and does not take a sentence or a template for a name', () => {
    expect(shownName('#|m|#Кольяччи, Король кукол')).toBe('Кольяччи, Король кукол');
    expect(shownName('Horror Cósmico')).toBe('Horror Cósmico');
    expect(shownName('  Hoplite ')).toBe('Hoplite');
    expect(shownName('Thanks for saving me!<br>Try your luck?')).toBeNull();
    expect(shownName('Receive {d:gold_reward} gold.')).toBeNull();
    expect(shownName('Gain 25% Max HP')).toBeNull();
    expect(shownName('')).toBeNull();
    expect(shownName(undefined)).toBeNull();
  });

  it('names a unit in another language only while the mirror calls it what the pin does', () => {
    const pinned = kv({ npc_dota_frog: 'Hoplite', 'npc_dota_boss:n': 'The Boss', npc_dota_renamed: 'New Name', npc_dota_not_a_unit_description: 'Thanks', npc_dota_talks: 'Hello <br> there' });
    const addon = kv({ npc_dota_turret: 'Turret', npc_dota_frog: 'Not this one' });
    const mirror = {
      en: kv({ npc_dota_frog: 'Hoplite', 'npc_dota_boss:n': 'The Boss', npc_dota_renamed: 'Old Name' }),
      zh: kv({ npc_dota_frog: '重装步兵', 'npc_dota_boss:n': '首领', npc_dota_renamed: '旧名', npc_dota_turret: '炮塔' }),
      ru: kv({ npc_dota_frog: 'Попрыгун', 'npc_dota_boss:n': '#|m|#Босс' }),
      es: kv({ npc_dota_frog: 'Hoplita' }),
    };
    const out = unitNames({ pinned, addon, table: table('npc_dota_frog', 'npc_dota_boss', 'npc_dota_renamed', 'npc_dota_turret', 'npc_dota_talks', 'npc_dota_unnamed'), mirror });
    expect(out.units).toEqual({
      npc_dota_boss: { en: 'The Boss', zh: '首领', ru: 'Босс' },
      npc_dota_frog: { en: 'Hoplite', zh: '重装步兵', ru: 'Попрыгун', es: 'Hoplita' },
      npc_dota_renamed: { en: 'New Name' },
      // Named by the addon alone, which the mirror does not carry: its translation is not vouched for.
      npc_dota_turret: { en: 'Turret' },
    });
    expect(out.renamed).toEqual(['npc_dota_renamed']);
  });

  it('gives an event copy of a hero ability the Chinese of the ability it copies, and nothing else a translation', () => {
    const addon = kv({
      DOTA_Tooltip_ability_axe_culling_blade_dc: 'Culling Blade',
      DOTA_Tooltip_ability_axe_culling_blade_dc_Description: 'Kills.',
      DOTA_Tooltip_ability_dark_carnival_morphling_automaton_sniper_shrapnel: 'Shrapnel',
      DOTA_Tooltip_ability_dark_carnival_faceless_void_time_zone_bolt: 'Time Zone',
      DOTA_Tooltip_ability_axe_berserkers_call_dc: 'Taunt',
      DOTA_Tooltip_ability_dark_carnival_undead_ogre_seal_flop: 'Belly Flop',
      DOTA_Tooltip_ability_item_dc_ballista: 'Ballista',
      DOTA_Tooltip_ability_not_listed: 'Not Listed',
    });
    const ids = ['"DOTAAbilityIDs"\n{\n\t"axe_culling_blade_dc"\t"1"\n\t"dark_carnival_morphling_automaton_sniper_shrapnel"\t"2"\n\t"dark_carnival_faceless_void_time_zone_bolt"\t"3"\n\t"axe_berserkers_call_dc"\t"4"\n', '\t"dark_carnival_undead_ogre_seal_flop"\t"5"\n\t"item_dc_ballista"\t"6"\n\t"Version"\t"1"\n}\n'];
    const heroAbilities = [
      { id: 'axe_culling_blade', en: 'Culling Blade', zh: '淘汰之刃' },
      { id: 'sniper_shrapnel', en: 'Shrapnel', zh: '榴霰弹' },
      { id: 'axe_berserkers_call', en: "Berserker's Call", zh: '狂战士之吼' },
      { id: 'faceless_void_time_zone', en: 'Time Zone', zh: '时间结界' },
    ];
    expect(abilityNames({ addon, ids, heroAbilities })).toEqual({
      // The event renamed its copy: the hero ability's Chinese is not its name.
      axe_berserkers_call_dc: { en: 'Taunt' },
      axe_culling_blade_dc: { en: 'Culling Blade', zh: '淘汰之刃' },
      // An ability of the same English name that this key does not end with is another ability.
      dark_carnival_faceless_void_time_zone_bolt: { en: 'Time Zone' },
      dark_carnival_morphling_automaton_sniper_shrapnel: { en: 'Shrapnel', zh: '榴霰弹' },
      dark_carnival_undead_ogre_seal_flop: { en: 'Belly Flop' },
    });
  });

  it('names an event item from the items this repository already names by that exact English name', () => {
    const addon = kv({
      DOTA_Tooltip_Ability_item_dark_carnival_unwavering_condition: 'Unwavering Condition',
      DOTA_Tooltip_ability_item_dark_carnival_unwavering_condition_Description: 'Passive.',
      DOTA_Tooltip_ability_item_dc_twin: 'Twin',
      DOTA_Tooltip_ability_item_dark_carnival_fragile_egg: 'Fragile Egg',
      DOTA_Tooltip_ability_item_dark_carnival_relic_listed: 'Listed Souvenir',
      DOTA_Tooltip_ability_item_dark_carnival_relic_unlisted: 'Unlisted Souvenir',
      DOTA_Tooltip_ability_item_dark_carnival_affix_fire: 'Fire',
      DOTA_Tooltip_ability_item_not_in_a_table: 'Ghost',
    });
    const items = (...keys: string[]) => '"DOTAAbilities"\n{\n' + keys.map(k => `\t"${k}"\n\t{\n\t\t"ID"\t"1"\n\t}\n`).join('') + '}\n';
    const out = itemNames({
      addon,
      tables: [items('item_dark_carnival_unwavering_condition', 'item_dc_twin', 'item_dark_carnival_fragile_egg'), items('item_dark_carnival_relic_listed', 'item_dark_carnival_relic_unlisted', 'item_dark_carnival_affix_fire')],
      known: [
        { en: 'Unwavering Condition', zh: '坚毅之件' },
        { en: 'Twin', zh: '双子', es: 'Gemelo' }, { en: 'Twin', zh: '孪生', es: 'Gemelo' },
        { en: 'Listed Souvenir', zh: '在册纪念品' },
      ],
      souvenirs: ['listed'],
    });
    expect(out).toEqual({
      dark_carnival_fragile_egg: { en: 'Fragile Egg' },
      dark_carnival_relic_unlisted: { en: 'Unlisted Souvenir' },
      dark_carnival_unwavering_condition: { en: 'Unwavering Condition', zh: '坚毅之件' },
      // Two items of this English name disagree in Chinese: the Chinese is not taken, the Spanish they share is.
      dc_twin: { en: 'Twin', es: 'Gemelo' },
    });
  });

  it('writes one entry a line and reads back as what it was given', () => {
    const data = { revision: 'a'.repeat(40), translations: 'b'.repeat(40), units: { npc_dota_frog: { en: 'Hoplite', zh: '重装步兵' } }, abilities: { x_dc: { en: "R'shan" } }, items: { dc_y: { en: 'Y' } } };
    const text = render(data);
    expect(JSON.parse(text)).toEqual(data);
    expect(text).toContain('\n    "npc_dota_frog": {"en":"Hoplite","zh":"重装步兵"}\n');
  });
});

describe('the committed table (lib/data/midway/names.json)', () => {
  const file = JSON.parse(readFileSync(new URL('../../lib/data/midway/names.json', import.meta.url), 'utf8'));

  it('was read at the pin of the catalog, and says which commit the other languages are from', () => {
    const pin = /const revision = '([0-9a-f]{40})';/.exec(readFileSync(new URL('../../scripts/midway-data.mjs', import.meta.url), 'utf8'))![1];
    expect(file.revision).toBe(pin);
    expect(file.translations).toMatch(/^[0-9a-f]{40}$/);
  });

  it('holds names only: an English one for every key, nothing with markup, no key of another kind', () => {
    const rows = (['units', 'abilities', 'items'] as const).flatMap(kind => Object.entries(file[kind] as Record<string, Record<string, string>>).map(([key, row]) => ({ kind, key, row })));
    expect(rows.length).toBeGreaterThan(300);
    for (const { kind, key, row } of rows) {
      expect(row.en, `${kind}.${key}`).toBeTruthy();
      for (const [lang, name] of Object.entries(row)) {
        expect(['en', 'zh', 'ru', 'es'], `${kind}.${key}`).toContain(lang);
        expect(name, `${kind}.${key}.${lang}`).toBe(shownName(name));
      }
      if (kind === 'units') expect(key).toMatch(/^npc_dota_[a-z0-9_]+$/);
      if (kind === 'abilities') expect(key.startsWith('item_')).toBe(false);
      if (kind === 'items') {
        expect(key.startsWith('item_')).toBe(false);
        expect(key.startsWith('dark_carnival_affix_')).toBe(false);
        // A souvenir the catalog lists is named there, in the catalog's languages.
        if (key.startsWith('dark_carnival_relic_')) expect(Object.hasOwn(catalog.souvenirs, key.slice('dark_carnival_relic_'.length))).toBe(false);
      }
    }
    expect(Object.keys(file.units).length).toBeGreaterThan(90);
    expect(Object.values(file.units as Record<string, Record<string, string>>).filter(row => row.zh && row.ru && row.es).length).toBeGreaterThan(90);
  });
});

describe('the table follows the game with the rest of the event data', () => {
  const read = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

  it('is rebuilt by the daily update after the catalog it reads, and put back with the rest when the update stops', () => {
    const update = read('scripts/midway-update.mjs');
    const catalogStep = update.indexOf("run('scripts/midway-data.mjs')");
    const namesStep = update.indexOf("run('scripts/midway-names.mjs')");
    expect(catalogStep).toBeGreaterThan(0);
    expect(namesStep).toBeGreaterThan(catalogStep);
    expect(update).toContain("if (!naming.ok) return stop('scripts/midway-names.mjs', naming.out);");
    expect(update).toContain("for (const path of ['lib/data/midway/catalog.json', 'lib/data/midway/souvenirs.json', 'lib/data/midway/names.json']) await edit(path, text => text);");
  });

  it('is part of what the coach is pinned to, and ships with the event data the plugin packs', () => {
    expect(read('scripts/midway-pin.mjs')).toMatch(/tooltips, names,\n\}\)\)\.digest\('hex'\)/);
    expect(read('packages/dsh/scripts/pack.mjs')).toContain("src: 'lib/data/midway',");
  });
});

describe('what a review calls a unit, an ability and an item (#807)', () => {
  it('uses the name on the unit\'s health bar, in the reader\'s language', () => {
    expect(humanizeMidwayUnit('npc_dota_frog_melee_creep', 'zh')).toBe('重装步兵');
    expect(humanizeMidwayUnit('npc_dota_frog_melee_creep', 'en')).toBe('Hoplite');
    expect(humanizeMidwayUnit('npc_dota_frog_melee_creep', 'ru')).toBe('Попрыгун');
    expect(humanizeMidwayUnit('npc_dota_frog_melee_creep', 'es')).toBe('Hoplita');
    expect(humanizeMidwayUnit('npc_dota_dark_carnival_undead_ogre_seal', 'zh')).toBe(names.units.npc_dota_dark_carnival_undead_ogre_seal.zh);
    // A unit the addon alone names has its English name in every language.
    expect(names.units.npc_dota_dc_gyrocopter_barrage_turret).toEqual({ en: 'Turret' });
    expect(humanizeMidwayUnit('npc_dota_dc_gyrocopter_barrage_turret', 'zh')).toBe('Turret');
  });

  it('keeps the names the zone already uses for its bosses and for heroes', () => {
    expect(humanizeMidwayUnit('npc_dota_pugna_automaton', 'zh')).toBe('帕格纳');
    expect(humanizeMidwayUnit('npc_dota_cosmic_roshan', 'en')).toBe('Cosmic Roshan');
    expect(humanizeMidwayUnit('npc_dota_hero_axe', 'zh')).toBe('斧王');
  });

  it('shows the key of a unit or an ability the game\'s files and boss tables do not name, as before', () => {
    expect(Object.hasOwn(names.units, 'npc_dota_witch_doctor_death_ward')).toBe(false);
    expect(humanizeMidwayUnit('npc_dota_witch_doctor_death_ward', 'zh')).toBe('witch doctor death ward');
    expect(Object.hasOwn(names.abilities, 'dark_carnival_not_named_anywhere')).toBe(false);
    expect(humanizeMidwayAbility('dark_carnival_not_named_anywhere', 'zh')).toBe('not named anywhere');
    expect(humanizeMidwayUnit(null as any, 'zh')).toBeNull();
    expect(humanizeMidwayAbility('dota_unknown', 'zh')).toBeNull();
  });

  it('names Cogliacci drills, Automaton boss mechanics, and Primal Beast abilities from drills, encounters, units, and hero abilities (#810)', () => {
    // Cogliacci drill mechanics in all 4 languages
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_wheel_of_wonder', 'zh')).toBe('成排飞轮');
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_wheel_of_wonder', 'en')).toBe('Wheel rows');
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_wheel_of_wonder', 'ru')).toBe('Ряды колёс');
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_wheel_of_wonder', 'es')).toBe('Filas de ruedas');
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_bounce_attack', 'zh')).toBe('弹球连晕');
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_spotlight', 'zh')).toBe('追灯躲钩');
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_whip', 'zh')).toBe('连鞭与恐惧');
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_unicycle_move', 'zh')).toBe('独轮车与尾气');
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_the_box_summons', 'zh')).toBe('点名救人箱');
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_impalement_arts', 'zh')).toBe('车边飞刀与流血');
    expect(humanizeMidwayAbility('dark_carnival_cogliacci_weak_man_tonic', 'zh')).toBe('弱者补剂');

    // Automaton bosses & Primal Beast
    expect(humanizeMidwayAbility('dark_carnival_sven_automaton_cleave_wave', 'zh')).toBe('直线剑气');
    expect(humanizeMidwayAbility('dark_carnival_sven_automaton_warcry_orbit', 'zh')).toBe('复仇之盾');
    expect(humanizeMidwayAbility('dark_carnival_sven_automaton_storm_hammer', 'zh')).toBe('风暴之拳');
    expect(humanizeMidwayAbility('dark_carnival_lich_automaton_chain_frost_linear', 'zh')).toBe('直线连环霜冻');
    expect(humanizeMidwayAbility('dark_carnival_lich_automaton_icicle_bomb', 'zh')).toBe('冰弹落地再炸八向');
    expect(humanizeMidwayAbility('dark_carnival_morphling_automaton_tidal_wave', 'zh')).toBe('两圈潮汐巨浪');
    expect(humanizeMidwayAbility('dark_carnival_morphling_automaton_agi_waveform', 'zh')).toBe('波浪形态');
    expect(humanizeMidwayAbility('dark_carnival_pugna_automaton_nether_blast', 'zh')).toBe('幽冥爆轰');
    expect(humanizeMidwayAbility('dark_carnival_tidehunter_automaton_ravage', 'zh')).toBe('毁灭');
    expect(humanizeMidwayAbility('dark_carnival_life_stealer_automaton_infest', 'zh')).toBe('感染');
    expect(humanizeMidwayAbility('dark_carnival_primal_beast_trample', 'zh')).toBe('踏');
    expect(humanizeMidwayAbility('dark_carnival_primal_beast_trample', 'en')).toBe('Trample');
    expect(humanizeMidwayAbility('dark_carnival_primal_beast_boss_onslaught', 'zh')).toBe('突');
  });

  it('names an ability and an item from the files', () => {
    expect(humanizeMidwayAbility('axe_culling_blade_dc', 'zh')).toBe('淘汰之刃');
    expect(humanizeMidwayAbility('axe_culling_blade_dc', 'en')).toBe('Culling Blade');
    // The addon names this one in English only: that name, not a made-up one.
    expect(humanizeMidwayAbility('dark_carnival_undead_ogre_seal_flop', 'zh')).toBe('Belly Flop');
    expect(humanizeMidwayAbility('item_dark_carnival_unwavering_condition', 'zh')).toBe('坚毅之件');
    const souvenir = Object.keys(catalog.souvenirs)[0];
    expect(humanizeMidwayAbility('item_dark_carnival_relic_' + souvenir, 'zh')).toBe(catalog.souvenirs[souvenir].zh);
    expect(humanizeMidwayAbility('item_dark_carnival_relic_' + souvenir, 'en')).toBe(catalog.souvenirs[souvenir].en);
  });

  const souvenir = Object.keys(catalog.souvenirs)[0];
  const trace = (() => {
    const b = createMidwayTraceBuilder();
    b.addMidwayRow({ type: 'meta', schema: 'dota2.ai/midway-extract@1', match_id: 9149999301, game_mode: 19, game_winner: 3, difficulty: 5,
      heroes: ['axe', 'sniper', 'shredder', 'techies'].map((hero, slot) => ({ slot, hero, hero_unit: 'npc_dota_hero_' + hero })), affix_manager_seen: true, warnings: [] });
    b.addMidwayRow({ type: 'boss_contact', boss: 'sven', boss_unit: 'npc_dota_sven_automaton', t: 1280, tick: 41400,
      heroes: [{ slot: 0, hero: 'axe', hp: 2100, max_hp: 2400, level: 19, items: [{ slot: 0, key: 'dark_carnival_unwavering_condition', sockets: [] }, { slot: 1, key: 'dark_carnival_not_named_anywhere', sockets: [] }] }] });
    b.addMidwayRow({ type: 'boss_window', boss: 'sven', boss_unit: 'npc_dota_sven_automaton', first_damage_t: 1280, last_damage_t: 1370, deaths_t: [], death_t: null, killed: false });
    const hit = (t: number, inflictor: string | null, value: number) => b.addEvent({ t, type: 'DOTA_COMBATLOG_DAMAGE', attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_illusion: false, attacker_team: 2, target: 'npc_dota_sven_automaton', target_team: 3, inflictor, value });
    hit(1285, 'axe_culling_blade_dc', 900);
    hit(1286, 'dota_unknown', 4000);
    hit(1287, 'item_dark_carnival_relic_' + souvenir, 700);
    hit(1288, 'dark_carnival_not_named_anywhere', 50);
    b.addEvent({ t: 1300, type: 'DOTA_COMBATLOG_DAMAGE', attacker: 'npc_dota_sven_automaton', attacker_team: 3, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, target_team: 2, inflictor: 'dark_carnival_undead_ogre_seal_flop', value: 600 });
    b.addEvent({ t: 1302, type: 'DOTA_COMBATLOG_DAMAGE', attacker: 'npc_dota_sven_automaton', attacker_team: 3, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, target_team: 2, inflictor: 'dark_carnival_sven_automaton_cleave_wave', value: 950 });
    b.addEvent({ t: 1310, type: 'DOTA_COMBATLOG_DEATH', attacker: 'npc_dota_frog_melee_creep', attacker_team: 3, target: 'npc_dota_hero_axe', target_hero: true, target_illusion: false, target_team: 2, inflictor: 'dark_carnival_undead_ogre_seal_flop' });
    return b.finish();
  })();

  it('carries them onto the run\'s page: who killed, with what, what was held and what dealt the damage', () => {
    const zh = projectMidwayTrace(trace, 'axe', 'zh')!;
    const death = zh.deaths!.items[0];
    expect(death.killer).toBe('npc_dota_frog_melee_creep');
    expect(death.killer_label).toBe('重装步兵');
    expect(death.fatal_ability_label).toBe('Belly Flop');
    const fight = zh.battles[0];
    expect(fight.items!.map((it: any) => it.label)).toEqual(['坚毅之件', 'dark carnival not named anywhere']);
    const dealt = Object.fromEntries(fight.damage!.map((d: any) => [d.amount, d]));
    expect(dealt[900].label).toBe('淘汰之刃');
    expect(dealt[700].label).toBe(catalog.souvenirs[souvenir].zh);
    expect(dealt[700].source).toBe('s-' + souvenir);
    expect(dealt[50].label).toBe('dark carnival not named anywhere');
    // The log named no source for this damage: the row has none, and no label made of the placeholder.
    expect(dealt[4000]).toEqual({ source: null, amount: 4000 });
    expect(projectMidwayTrace(trace, 'axe', 'en')!.deaths!.items[0].killer_label).toBe('Hoplite');
  });

  it('gives the coach the same names beside the keys, and no name where the files have none', () => {
    const body = { mode: 'review', hero: 'axe', lang: 'zh', run: { id: '9149999301' } };
    const out = stripToolEvidence(runMidwayTool('pve_replay_boss_audit', { hero: 'axe' }, { body, trace }));
    const fight = out.boss_fights.find((row: any) => Array.isArray(row.damage_dealt_by_source));
    const dealt = Object.fromEntries(fight.damage_dealt_by_source.map((d: any) => [d.amount, d]));
    expect(dealt[900]).toEqual({ source: 'axe_culling_blade_dc', amount: 900, name: '淘汰之刃' });
    expect(dealt[700].name).toBe(catalog.souvenirs[souvenir].zh);
    expect(dealt[4000]).toEqual({ source: 'dota_unknown', amount: 4000 });
    expect(dealt[50]).toEqual({ source: 'dark_carnival_not_named_anywhere', amount: 50 });
    expect(fight.damage_taken_by_source.find((d: any) => d.source === 'dark_carnival_undead_ogre_seal_flop').name).toBe('Belly Flop');
    expect(fight.damage_taken_by_source.find((d: any) => d.source === 'dark_carnival_sven_automaton_cleave_wave').name).toBe('直线剑气');
  });
});
