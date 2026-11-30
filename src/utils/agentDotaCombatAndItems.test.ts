import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  classifyDeath,
  fightParticipation,
  immunityIntervals,
  linkHeroNames,
  ownerHeroOfName,
  runTraceTool,
  sieges,
} from '../../packages/review-engine/src/trace/index.js';
import { buildCheck, contactBeforeDeaths } from '../../lib/agent/situationTools.js';
import { laneProcess } from '../../lib/agent/laneProcess.js';
import { ultimateOf, ultimatesOf } from '../../lib/agent/ultimates.js';

const fixture = linkHeroNames(
  JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()),
);
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

function makeSynth({
  n = 300,
  heroes,
  extraNames = [],
  pos = {},
  dead = {},
  abilities = [],
  items = [],
  controls = [],
  casts = [],
  item_uses = [],
  modifiers = [],
  damage = [],
  deaths = [],
  buybacks = [],
  buildings = [],
}: any) {
  const H = heroes.map(([key, team]: [string, number], i: number) => ({
    key,
    npc: `npc_dota_hero_${key}`,
    team,
    player_index: team === 2 ? i : 5 + i,
  }));
  const names = [...H.map((h: any) => h.npc), ...extraNames];
  const states = H.map((h: any) => {
    const p = pos[h.key] ?? (h.team === 2 ? [0, 0] : [200, 0]);
    const deadRanges: [number, number][] = dead[h.key] ?? [];
    const alive = Array.from({ length: n }, (_, s) => (deadRanges.some(([a, b]) => s >= a && s < b) ? 0 : 1));
    const x = p === null ? Array(n).fill(null) : Array(n).fill(p[0]);
    const y = p === null ? Array(n).fill(null) : Array(n).fill(p[1]);
    return {
      x,
      y,
      hp: alive.map((a) => (a ? 1000 : 0)),
      max_hp: Array(n).fill(1000),
      mana: Array(n).fill(500),
      mana_peak: Array(n).fill(500),
      level: Array(n).fill(14),
      alive,
    };
  });
  return {
    schema: 'dota2.ai/match-trace@1',
    match_id: 99001,
    t0: 0,
    n,
    heroes: H,
    names,
    states,
    abilities: H.map((_: any, i: number) => abilities[i] ?? {}),
    items: H.map((_: any, i: number) => items[i] ?? {}),
    controls: controls === null ? undefined : H.map((_: any, i: number) => controls[i] ?? {}),
    casts,
    item_uses,
    purchases: [],
    buildings,
    modifiers,
    damage,
    deaths,
    buybacks,
    net_worth: [],
    gaps: [],
  };
}

describe('PR-C: ownerHeroOfName, fightParticipation, sieges, and earlyHarass summon/support attribution', () => {
  it('deterministically attributes heroes, illusions, and hero-exclusive summons while never guessing dominated creeps', () => {
    const tr = makeSynth({
      heroes: [['lone_druid', 2], ['phantom_lancer', 2], ['chen', 3]],
      extraNames: [
        'illusion:npc_dota_hero_phantom_lancer',
        'npc_dota_lone_druid_bear1',
        'npc_dota_neutral_centaur_khan',
        'npc_dota_creep_goodguys_melee',
      ],
    });
    expect(ownerHeroOfName(tr, 0)).toEqual({ hero: 0, kind: 'hero' });
    // Illusions keep ownership unknown (Wall of Replica / Disruption can create hostile illusions of opposing heroes).
    expect(ownerHeroOfName(tr, 3)).toBeNull();
    expect(ownerHeroOfName(tr, 4)).toEqual({ hero: 0, kind: 'summon' });
    expect(ownerHeroOfName(tr, 5)).toBeNull();
    expect(ownerHeroOfName(tr, 6)).toBeNull();

    // When Rubick (Spell Steal) or Morphling (Morph) is in the match, summon names identify the original
    // ability's hero rather than the controller -> ownership must stay unknown (null), never assigned to Warlock.
    const rubickTr = makeSynth({
      heroes: [['warlock', 2], ['axe', 2], ['rubick', 3]],
      extraNames: ['npc_dota_warlock_golem_1', 'warlock_rain_of_chaos'],
    });
    expect(ownerHeroOfName(rubickTr, 3)).toBeNull();
    expect(ownerHeroOfName(rubickTr, 0)).toEqual({ hero: 0, kind: 'hero' });
    expect(ownerHeroOfName(rubickTr, 2)).toEqual({ hero: 2, kind: 'hero' });

    const morphTr = makeSynth({
      heroes: [['beastmaster', 2], ['morphling', 3]],
      extraNames: ['npc_dota_beastmaster_boar_1'],
    });
    expect(ownerHeroOfName(morphTr, 2)).toBeNull();

    // Dominatable summons (e.g. Beastmaster boar): deterministic ONLY when trace proves no enemy can dominate it.
    const cleanBoar = makeSynth({
      heroes: [['beastmaster', 2], ['axe', 3]],
      extraNames: ['npc_dota_beastmaster_boar_1'],
    });
    expect(ownerHeroOfName(cleanBoar, 2)).toEqual({ hero: 0, kind: 'summon' });
    // Enemy holding Helm of the Dominator or Helm of the Overlord -> ownership unknown (null).
    const domBoar = makeSynth({
      heroes: [['beastmaster', 2], ['axe', 3]],
      extraNames: ['npc_dota_beastmaster_boar_1'],
      items: [{}, { item_helm_of_the_dominator: { held: [[30, 300]] } }],
    });
    expect(ownerHeroOfName(domBoar, 2)).toBeNull();
    const overlordBoar = makeSynth({
      heroes: [['beastmaster', 2], ['axe', 3]],
      extraNames: ['npc_dota_beastmaster_boar_1'],
      items: [{}, { item_helm_of_the_overlord: { held: [[30, 300]] } }],
    });
    expect(ownerHeroOfName(overlordBoar, 2)).toBeNull();
    // Enemy Enchantress or Chen -> ownership unknown (null) for dominatable summons.
    const enchBoar = makeSynth({
      heroes: [['beastmaster', 2], ['enchantress', 3]],
      extraNames: ['npc_dota_beastmaster_boar_1'],
    });
    expect(ownerHeroOfName(enchBoar, 2)).toBeNull();
    // Missing enemy inventory (`trace.items` absent) -> cannot rule out Helm -> ownership unknown (null).
    expect(ownerHeroOfName({ ...cleanBoar, items: undefined }, 2)).toBeNull();
  });

  it('includes backline saving supports, zero-damage controllers, and hidden-hero summon fighters (Brewmaster/LD) in fightParticipation', () => {
    const tr = makeSynth({
      heroes: [
        ['axe', 2],           // 0: frontline victim
        ['dazzle', 2],        // 1: backline support saving Axe via Shallow Grave / Glimmer (0 dmg)
        ['brewmaster', 2],    // 2: in Primal Split (hero hidden/unsampled), brewling deals damage
        ['sven', 2],          // 3: idle bystander (0 dmg, 0 casts, 0 items)
        ['lina', 3],          // 4: enemy core
        ['bane', 3],          // 5: enemy zero-damage controller applying Nightmare modifier
        ['pudge', 3],         // 6: enemy victim
      ],
      extraNames: [
        'dazzle_shallow_grave',    // 7
        'npc_dota_brewmaster_earth_1', // 8
        'modifier_bane_nightmare', // 9
      ],
      pos: {
        axe: [0, 0],
        dazzle: [-700, 0],
        brewmaster: null, // hidden during Primal Split
        sven: [300, 0],
        lina: [200, 0],
        bane: [500, 0],
        pudge: [150, 50],
      },
      damage: [
        [95, 0, 4, -1, 300], // axe <-> lina
        [96, 4, 0, -1, 400],
        [97, 8, 4, -1, 250], // brewmaster earth brewling hits lina
        [98, 4, 6, -1, 0],
      ],
      casts: [
        [96.5, 1, 7, 0, 10], // dazzle casts shallow grave on axe
      ],
      modifiers: [
        [97.2, 0, 9, 5, 1, 4.0, 't', 11], // bane applies nightmare to axe (0 dmg)
      ],
      deaths: [
        [100, 0, 4, 20],
        [102, 6, 0, 21],
        [104, 4, 8, 22],
      ],
      dead: { axe: [[100, 140]], pudge: [[102, 140]], lina: [[104, 140]] },
    });

    const fight = { from: 100, to: 104, deaths: tr.deaths };
    const part: any = fightParticipation(tr, fight);
    const tookKeys = [...part.took_part].map((i: number) => tr.heroes[i].key).sort();
    expect(tookKeys).toEqual(['axe', 'bane', 'brewmaster', 'dazzle', 'lina', 'pudge']);
    expect(tookKeys).not.toContain('sven');
    expect(part.participation_via.dazzle).toBe('ally_cast_or_item');
    expect(part.participation_via.bane).toBe('enemy_control');
    expect(part.participation_via.brewmaster).toBe('summon_or_illusion');

    // Summon-led engagement: Spirit Bear hits at 90s, Dazzle casts Shallow Grave on Lone Druid at 94s,
    // Lone Druid joins directly at 100s, death at 101s -> support window opens from earliest exchange (90s) so Dazzle is included.
    const summonFirst = makeSynth({
      n: 150,
      heroes: [['lone_druid', 2], ['dazzle', 2], ['lina', 3]],
      extraNames: ['npc_dota_lone_druid_bear1', 'dazzle_shallow_grave'],
      pos: { lone_druid: [0, 0], dazzle: [400, 0], lina: [200, 0] },
      damage: [
        [90, 3, 2, -1, 200],  // bear hits lina at 90s
        [100, 0, 2, -1, 300], // lone_druid hits lina directly at 100s
      ],
      casts: [
        [94, 1, 4, 0, 10], // dazzle casts Shallow Grave on lone_druid at 94s
      ],
      deaths: [[101, 2, 0, 20]],
      dead: { lina: [[101, 140]] },
    });
    const sfPart: any = fightParticipation(summonFirst, { from: 101, to: 101, deaths: summonFirst.deaths });
    expect([...sfPart.took_part].map((i: number) => summonFirst.heroes[i].key).sort()).toEqual(['dazzle', 'lina', 'lone_druid']);
    expect(sfPart.participation_via.dazzle).toBe('ally_cast_or_item');
  });

  it('credits summon building pushes without letting remote hero coordinates corrupt siege spot or defender proximity, and credits Boar harass in laneProcess', () => {
    const tr = makeSynth({
      n: 700,
      heroes: [['lone_druid', 2], ['axe', 3]],
      extraNames: ['npc_dota_lone_druid_bear1', 'npc_dota_badguys_tower1_bot'],
      pos: { lone_druid: [5200, -5200], axe: [5400, -5000] },
      damage: [
        // 0–6m harass: Spirit Bear hits Axe in bot lane
        [120, 2, 1, -1, 150],
        [125, 0, 1, -1, 100],
        // Summon-only tower siege by Spirit Bear (no direct hero hit -> spot remains null / unplaced)
        [400, 2, 3, -1, 120],
        [401, 2, 3, -1, 120],
        [402, 2, 3, -1, 120],
        [403, 2, 3, -1, 120],
      ],
    });
    const summonOnly = sieges(tr, { includeUnplaced: true });
    expect(summonOnly).toHaveLength(1);
    expect(summonOnly[0].hitters).toEqual([0]);
    expect(summonOnly[0].spot).toBeNull();
    expect(summonOnly[0].near).toEqual([]);

    // Mixed push: Shadow Shaman hero at (0, 0) + remote Furion Treants while Furion & defender are at (6000, 6000).
    // Both hitters are credited, but `spot` uses only direct hero hits and the remote defender is NOT in `near`.
    const remotePush = makeSynth({
      n: 500,
      heroes: [['shadow_shaman', 2], ['furion', 2], ['axe', 3]],
      extraNames: ['npc_dota_furion_treant_1', 'npc_dota_badguys_tower1_mid'],
      pos: { shadow_shaman: [0, 0], furion: [6000, 6000], axe: [6100, 6000] },
      damage: [
        [200, 0, 4, -1, 100], // direct hero hit by Shadow Shaman at (0, 0)
        [201, 3, 4, -1, 60],  // remote Treant hit (owned by Furion at (6000, 6000))
        [202, 3, 4, -1, 60],
      ],
    });
    const mixed = sieges(remotePush);
    expect(mixed).toHaveLength(1);
    expect(mixed[0].hitters.sort()).toEqual([0, 1]);
    expect(mixed[0].spot).toEqual({ x: 0, y: 0 });
    expect(mixed[0].near).toEqual([]);

    const lp: any = laneProcess(tr, 0);
    expect(lp.early_harass_damage_0_6.dealt_attacks).toBe(250);
  });
});

describe('PR-C: 7.33+ debuff_immune intervals, ability_audit modernization, and Rubick/Morphling + control metrics', () => {
  it('merges 4 Hz debuff_immune intervals (Rage, Blade Fury, Minotaur Horn, generic sampled) without duplicating BKB and stays safe on blank controls', () => {
    const tr = makeSynth({
      heroes: [['life_stealer', 2], ['juggernaut', 2], ['axe', 3]],
      extraNames: [
        'modifier_black_king_bar_immune', // 3
        'life_stealer_rage',              // 4
        'juggernaut_blade_fury',          // 5
        'item_minotaur_horn',             // 6
      ],
      modifiers: [
        [50, 0, 3, 0, 1, 0, 'i', 1],
        [56, 0, 3, 0, 0, 0, 'i', 2],
      ],
      casts: [
        [100.0, 0, 4, -1, 3], // Lifestealer Rage
        [120.0, 1, 5, -1, 4], // Juggernaut Blade Fury
      ],
      item_uses: [
        [140.0, 2, 6, 5, null], // Axe Minotaur Horn
      ],
      controls: [
        { debuff_immune: [[50.1, 56.1], [100.1, 106.1], [180.0, 183.0]] }, // BKB overlap skipped; Rage attributed; 180 unattributed
        { debuff_immune: [[120.2, 125.2]] },
        { debuff_immune: [[140.1, 142.1]] },
      ],
    });
    const wins = immunityIntervals(tr).map((w: any) => [tr.heroes[w.hero].key, w.modifier, w.from, w.to]);
    expect(wins).toEqual([
      ['life_stealer', 'modifier_black_king_bar_immune', 50, 56],
      ['life_stealer', 'life_stealer_rage', 100.1, 106.1],
      ['juggernaut', 'juggernaut_blade_fury', 120.2, 125.2],
      ['axe', 'modifier_minotaur_horn_immune', 140, 142.1],
      ['life_stealer', 'debuff_immune_sampled', 180, 183],
    ]);

    // Blank controls (legacy trace): modifier-only windows work identically without crashing.
    const legacy = { ...tr, controls: undefined };
    expect(immunityIntervals(legacy)).toHaveLength(1);
    expect(immunityIntervals(legacy)[0].modifier).toBe('modifier_black_king_bar_immune');

    // Overlapping BKB (50-56s) + Blade Fury cast at 55s with continuous sampled immunity 50.1-60.1s:
    // must retain the uncovered tail [56, 60.1] so a cast at 58s sees target_spell_immune: true.
    const overlapTr = makeSynth({
      n: 120,
      heroes: [['juggernaut', 2], ['lina', 3]],
      extraNames: ['modifier_black_king_bar_immune', 'item_black_king_bar', 'juggernaut_blade_fury', 'lina_dragon_slave'],
      abilities: [
        { juggernaut_blade_fury: { levels: [[1, 1]], cd: [], mana: 100, costs: [[1, 100]] } },
        { lina_dragon_slave: { levels: [[1, 1]], cd: [[58, 66, 8]], mana: 100, costs: [[1, 100]] } },
      ],
      modifiers: [
        [50, 0, 2, 0, 1, 6, 'i', 1],
        [56, 0, 2, 0, 0, 0, 'i', 2],
      ],
      item_uses: [[50, 0, 3, -1, -1]],
      casts: [
        [54, 1, 5, 0, 3],  // Lina cast at 54s during BKB -> contiguous immunity through 60.1s (remaining 6.1s, not 2s!)
        [55, 0, 4, -1, 4], // Blade Fury during BKB
        [58, 1, 5, 0, 5],  // Lina Dragon Slave during uncovered Blade Fury tail (remaining 2.1s)
      ],
      controls: [{ debuff_immune: [[50.1, 60.1]] }, {}],
    });
    const ovWins = immunityIntervals(overlapTr).map((w: any) => [overlapTr.heroes[w.hero].key, w.modifier, w.from, w.to]);
    expect(ovWins).toEqual([
      ['juggernaut', 'modifier_black_king_bar_immune', 50, 56],
      ['juggernaut', 'juggernaut_blade_fury', 56, 60.1],
    ]);
    const ovAudit: any = runTraceTool(overlapTr, 'ability_audit', { hero: 'lina', ability: 'dragon_slave' });
    expect(ovAudit.casts[0].target_spell_immune).toBe(true);
    expect(ovAudit.casts[0].target_immunity_remaining_s).toBe(6.1);
    expect(ovAudit.casts[1].target_spell_immune).toBe(true);
    expect(ovAudit.casts[1].target_immunity_remaining_s).toBe(2.1);
  });

  it('ability_audit: stops Rubick idle inflation when level drops to 0, records immunity remaining & damage hit, and recognizes BKB-piercing non-stun controls (Duel/Doom)', () => {
    const tr = makeSynth({
      n: 600,
      heroes: [['rubick', 2], ['legion_commander', 2], ['life_stealer', 3]],
      extraNames: [
        'tidehunter_ravage',       // 3
        'legion_commander_duel',   // 4
        'life_stealer_rage',       // 5
      ],
      abilities: [
        { tidehunter_ravage: { levels: [[100, 1], [130, 0]], cd: [], mana: 150, costs: [[100, 150]] } },
        { legion_commander_duel: { levels: [[50, 1]], cd: [[202, 252, 50]], mana: 75, costs: [[50, 75]] } },
        { life_stealer_rage: { levels: [[10, 1]], cd: [], mana: 0, costs: [[10, 0]] } },
      ],
      casts: [
        [200.0, 2, 5, -1, 1], // Lifestealer Rage at 200 -> debuff immune 200..206
        [202.0, 1, 4, 2, 2],  // Legion Commander Duels Lifestealer during Rage at 202 (4s remaining)
      ],
      controls: [
        {},
        {},
        { debuff_immune: [[200.0, 206.0]], taunted: [[202.1, 206.6]] },
      ],
      damage: [[203, 1, 2, 4, 150]],
    });

    // Rubick held Ravage for [100, 130) = 30 s, NOT 500 s!
    const rubickAudit: any = runTraceTool(tr, 'ability_audit', { hero: 'rubick', ability: 'tidehunter_ravage' });
    expect(rubickAudit.seconds_alive_since_learned).toBe(30);
    expect(rubickAudit.seconds_alive_and_ready).toBe(30);

    // Legion Commander Duel into Rage: target_spell_immune=true, remaining=4.0s, target_controlled=taunted, NOT counted in intoImmunity!
    const lcAudit: any = runTraceTool(tr, 'ability_audit', { hero: 'legion_commander', ability: 'duel' });
    expect(lcAudit.casts[0]).toMatchObject({
      target: 'life_stealer',
      target_spell_immune: true,
      target_immunity_remaining_s: 4,
      target_controlled: { kind: 'taunted', seconds: 4.5 },
      target_damaged_by_cast: true,
    });
    expect(lcAudit.casts_where.target_spell_immune_and_not_stunned).toEqual([]);

    // An unrelated hex sample during a non-hex cast (Dragon Slave into BKB) must NOT be credited to Dragon Slave.
    const unrelatedCtrl = makeSynth({
      n: 300,
      heroes: [['lina', 2], ['life_stealer', 3]],
      extraNames: ['lina_dragon_slave', 'modifier_black_king_bar_immune', 'modifier_orchid_malevolence_debuff'],
      abilities: [{ lina_dragon_slave: { levels: [[10, 1]], cd: [[100, 108, 8]], mana: 100, costs: [[10, 100]] } }, {}],
      modifiers: [
        [98, 1, 3, 1, 1, 0, 'i', 1],
        [105, 1, 3, 1, 0, 0, 'i', 2],
        // Lina applies Orchid silence 0.5s after Dragon Slave: modifier name does not match lina_dragon_slave -> must NOT be attributed to Dragon Slave!
        [100.5, 1, 4, 0, 1, 5.0, 's', 4],
      ],
      casts: [[100.0, 0, 2, 1, 3]],
      controls: [{}, { hexed: [[100.2, 103.0]], silenced: [[100.5, 105.5]] }],
    });
    const linaAudit: any = runTraceTool(unrelatedCtrl, 'ability_audit', { hero: 'lina', ability: 'dragon_slave' });
    expect(linaAudit.casts[0].target_controlled).toBeUndefined();
    expect(linaAudit.casts_where.target_spell_immune_and_not_stunned).toEqual(['1:40']);

    // Ability-matching control modifier (Skywrath Ancient Seal) IS credited to ancient_seal, never to arcane_bolt.
    const sealTr = makeSynth({
      n: 200,
      heroes: [['skywrath_mage', 2], ['axe', 3]],
      extraNames: ['skywrath_mage_ancient_seal', 'skywrath_mage_arcane_bolt', 'modifier_skywrath_mage_ancient_seal'],
      abilities: [{
        skywrath_mage_ancient_seal: { levels: [[1, 1]], cd: [[60, 70, 10]], mana: 80, costs: [[1, 80]] },
        skywrath_mage_arcane_bolt: { levels: [[1, 1]], cd: [[59.5, 62, 2.5]], mana: 70, costs: [[1, 70]] },
      }, {}],
      casts: [[59.5, 0, 3, 1, 1], [60.0, 0, 2, 1, 2]],
      modifiers: [[60.1, 1, 4, 0, 1, 4.0, 's', 3]],
      controls: [{}, { silenced: [[60.1, 64.1]] }],
    });
    const sealAudit: any = runTraceTool(sealTr, 'ability_audit', { hero: 'skywrath_mage', ability: 'ancient_seal' });
    expect(sealAudit.casts[0].target_controlled).toEqual({ kind: 'silenced', seconds: 4 });
    const boltAudit: any = runTraceTool(sealTr, 'ability_audit', { hero: 'skywrath_mage', ability: 'arcane_bolt' });
    expect(boltAudit.casts[0].target_controlled).toBeUndefined();

    // When a matching silence (Ancient Seal at 60.1s) is extended by another silence (Orchid at 63s) into one
    // continuous sampled interval [60.1, 68.0], keep cast-attributed `seconds` null and report `combined_control_seconds` separately.
    const mergedCtrlTr = makeSynth({
      n: 200,
      heroes: [['skywrath_mage', 2], ['axe', 3]],
      extraNames: ['skywrath_mage_ancient_seal', 'modifier_skywrath_mage_ancient_seal', 'modifier_orchid_malevolence_debuff'],
      abilities: [{ skywrath_mage_ancient_seal: { levels: [[1, 1]], cd: [[60, 70, 10]], mana: 80, costs: [[1, 80]] } }, {}],
      casts: [[60.0, 0, 2, 1, 1]],
      modifiers: [
        [60.1, 1, 3, 0, 1, 4.0, 's', 2],
        [63.0, 1, 4, 0, 1, 5.0, 's', 3],
      ],
      controls: [{}, { silenced: [[60.1, 68.0]] }],
    });
    const mergedAudit: any = runTraceTool(mergedCtrlTr, 'ability_audit', { hero: 'skywrath_mage', ability: 'ancient_seal' });
    expect(mergedAudit.casts[0].target_controlled).toEqual({ kind: 'silenced', seconds: null, combined_control_seconds: 7.9 });
  });

  it('deaths.js: counts hex/fear/sleep in disable_seconds, separates spell_blocked vs root seconds, keeps Rubick stolen spells in leftUnused & enemyUltimatesAbsorbed, and keeps Ceaseless Dirge as real death', () => {
    const tr = makeSynth({
      n: 300,
      heroes: [['rubick', 2], ['tidehunter', 2], ['lion', 3], ['undying', 3]],
      extraNames: ['tidehunter_ravage', 'ability_capture', 'undying_ceaseless_dirge'],
      abilities: [
        {
          tidehunter_ravage: { levels: [[50, 1]], cd: [], mana: 150, costs: [[50, 150]] },
          ability_capture: { levels: [[0, 1]], cd: [], mana: 0, costs: [[0, 0]] },
        },
        { tidehunter_ravage: { levels: [[50, 1]], cd: [], mana: 150, costs: [[50, 150]] } },
        {},
        { undying_ceaseless_dirge: { levels: [[0, 1]], cd: [[200.1, 680, 480]] } },
      ],
      controls: [
        { hexed: [[94.0, 96.5]], feared: [[96.5, 98.0]], rooted: [[90.0, 93.0]] },
        {},
        {},
        {},
      ],
      damage: [[94, 2, 0, -1, 900]],
      deaths: [[100, 0, 2, 1], [200, 3, 0, 2]],
      dead: { undying: [[200, 203]] }, // Instant 3s respawn right next to death spot
      buybacks: [],
    });

    const dc: any = runTraceTool(tr, 'death_context', { hero: 'rubick' }, { ultimateOf, ultimatesOf });
    const d = dc.deaths[0];
    // Hex (2.5) + Fear (1.5) = 4.0 spell-blocked; Root = 3.0; Total disable = 7.0.
    expect(d.spell_blocked_seconds_in_window).toBe(4);
    expect(d.root_seconds_in_window).toBe(3);
    expect(d.disable_seconds_in_window).toBe(7);
    expect(d.seconds_before_first_disable).toBe(2); // rooted started at 90 (from=88 -> 2.0s)
    // Stolen Ravage survives leftUnused, while ability_capture stays excluded.
    expect(dc.most_left_unused[0].ready_not_cast).toEqual(['tidehunter_ravage']);

    // Undying Ceaseless Dirge stays a real death even if respawn happens within 3s in-place.
    expect(classifyDeath(tr, tr.deaths[1])).toEqual({ real: true });

    // Enemy Rubick casting stolen ally Ravage is detected in enemy_ultimates_absorbed.
    const rubickEnemy = makeSynth({
      n: 200,
      heroes: [['sven', 2], ['tidehunter', 2], ['rubick', 3]],
      extraNames: ['tidehunter_ravage'],
      abilities: [{}, { tidehunter_ravage: { levels: [[50, 1]], cd: [] } }, { tidehunter_ravage: { levels: [[80, 1]], cd: [] } }],
      casts: [[95, 2, 3, 0, 1]],
      damage: [[95, 2, 0, 3, 400]],
      deaths: [[100, 0, 2, 2]],
    });
    const svenDc: any = runTraceTool(rubickEnemy, 'death_context', { hero: 'sven' }, { ultimateOf, ultimatesOf });
    expect(svenDc.deaths[0].enemy_ultimates_absorbed).toEqual([{ hero: 'rubick', ability: 'tidehunter_ravage' }]);

    // Blank controls keeps all three control duration metrics null (unknown is not 0).
    const noCtrl = { ...tr, controls: undefined };
    const dNoCtrl: any = runTraceTool(noCtrl, 'death_context', { hero: 'rubick' }).deaths[0];
    expect(dNoCtrl.disable_seconds_in_window).toBeNull();
    expect(dNoCtrl.spell_blocked_seconds_in_window).toBeNull();
    expect(dNoCtrl.root_seconds_in_window).toBeNull();

    // Blank trace.items keeps at_window_start.items null (never []) and emits an explicit items gap.
    const noItemsDc: any = runTraceTool({ ...tr, items: undefined }, 'death_context', { hero: 'rubick' });
    expect(noItemsDc.deaths[0].at_window_start.items).toBeNull();
    expect(noItemsDc.gaps).toContainEqual({ topic: 'items', reason: 'items_missing_in_trace' });
  });
});

describe('PR-C: build_check illusion damage, physical/pure ability routing, >5000g anti-carry items, and ally aura inventory', () => {
  it('retains >5000g anti-carry answers (Hex, Ethereal Blade, Abyssal, Wind Waker, Aeon Disk, Silver Edge, Skadi) and excludes Harpoon pull from moves_a_unit on 9100904020', () => {
    const r: any = buildCheck(fixture, { hero: 'beastmaster' }, { lang: 'en', match });
    const pa = r.answers_to_top_killers.find((k: any) => k.killer === 'phantom_assassin');
    const stopKeys = pa.items_acting_on_their_damage.stop_it.map((i: any) => i.item);
    const otherKeys = pa.items_acting_on_their_damage.other_answers.map((i: any) => i.item);
    expect(stopKeys).toEqual(expect.arrayContaining(['ghost', 'heavens_halberd', 'cyclone', 'ethereal_blade', 'sheepstick', 'abyssal_blade', 'wind_waker']));
    expect(otherKeys).toEqual(expect.arrayContaining(['aeon_disk', 'silver_edge', 'skadi', 'assault']));
    // Harpoon pulls enemies closer and must never be labeled moves_a_unit.
    const allPa = [...pa.items_acting_on_their_damage.stop_it, ...pa.items_acting_on_their_damage.other_answers];
    const harpoon = allPa.find((i: any) => i.item === 'harpoon');
    expect(harpoon?.how ?? []).not.toContain('moves_a_unit');

    // Ally aura/utility items surfaced on real fixture; null + gap when trace.items or any ally inventory is absent.
    expect(Array.isArray(r.my_team_aura_and_utility_items)).toBe(true);
    expect(r.my_team_aura_and_utility_items.length).toBeGreaterThan(0);
    const noItems: any = buildCheck({ ...fixture, items: undefined }, { hero: 'beastmaster' }, { lang: 'en', match });
    expect(noItems.my_team_aura_and_utility_items).toBeNull();
    expect(noItems.gaps).toEqual(expect.arrayContaining([expect.objectContaining({ topic: 'my_team_aura_and_utility_items', reason: 'no_items_in_trace' })]));

    // Deleting allied inventory entries while trace.items remains an array must return null + gap (never []).
    const bmTeam = fixture.heroes.find((h: any) => h.key === 'beastmaster').team;
    const partialItems = fixture.items.map((inv: any, idx: number) => (
      fixture.heroes[idx].team === bmTeam && fixture.heroes[idx].key !== 'beastmaster' ? undefined : inv
    ));
    const missingAllies: any = buildCheck({ ...fixture, items: partialItems }, { hero: 'beastmaster' }, { lang: 'en', match });
    expect(missingAllies.my_team_aura_and_utility_items).toBeNull();
    expect(missingAllies.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'my_team_aura_and_utility_items', reason: expect.stringContaining('ally_inventories_missing_in_trace') }),
    ]));

    // Even a single missing ally inventory must mark coverage incomplete (null + gap) rather than returning a partial list.
    const firstAllyIdx = fixture.heroes.findIndex((h: any) => h.team === bmTeam && h.key !== 'beastmaster');
    const oneMissingItems = fixture.items.map((inv: any, idx: number) => (idx === firstAllyIdx ? null : inv));
    const oneMissing: any = buildCheck({ ...fixture, items: oneMissingItems }, { hero: 'beastmaster' }, { lang: 'en', match });
    expect(oneMissing.my_team_aura_and_utility_items).toBeNull();
    expect(oneMissing.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'my_team_aura_and_utility_items', reason: expect.stringContaining(fixture.heroes[firstAllyIdx].key) }),
    ]));
  });

  it('keeps illusion damage separate by copied hero (controller unknown) in buildCheck and excludes illusions from contactBeforeDeaths', () => {
    const tr = makeSynth({
      n: 200,
      heroes: [['axe', 2], ['phantom_lancer', 3]],
      extraNames: ['illusion:npc_dota_hero_phantom_lancer'],
      damage: [
        [95, 1, 0, -1, 200], // real PL
        [96, 2, 0, -1, 800], // PL illusions (80% of total damage, controller unknown in trace)
      ],
      deaths: [[100, 0, 1, 1]],
    });
    const r: any = buildCheck(tr, { hero: 'axe' }, { lang: 'en' });
    expect(r.damage_in_my_deaths.share_from_enemy_attacks).toBe(0.2);
    expect(r.damage_in_my_deaths.share_from_illusions_controller_unknown).toBe(0.8);
    expect(r.damage_in_my_deaths.by_illusion_copy).toEqual([
      { copied_hero: 'phantom_lancer', share_from_attacks: 0.8, share_from_abilities_and_items: 0 },
    ]);
    expect(r.damage_in_my_deaths.by_enemy[0]).toMatchObject({
      enemy: 'phantom_lancer',
      share_from_their_attacks: 0.2,
    });
    expect(r.damage_in_my_deaths.by_enemy[0].share_from_their_illusions).toBeUndefined();
    expect(r.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ topic: 'illusion_controller', reason: 'trace_records_copied_hero_of_illusions_not_controller' }),
    ]));
    // contactBeforeDeaths counts only direct hero damage (200), never illusions with unknown controller.
    const runs = contactBeforeDeaths(tr, 0, 'phantom_lancer')!;
    expect(runs[0].their_attack_damage).toBe(200);

    // Shadow Demon Disruption on an enemy/allied Phantom Assassin: only illusion:phantom_assassin damages Axe ->
    // must NOT attribute 100% of incoming damage to Phantom Assassin in by_enemy or contactBeforeDeaths!
    const sdTr = makeSynth({
      n: 200,
      heroes: [['axe', 2], ['phantom_assassin', 3], ['shadow_demon', 3]],
      extraNames: ['illusion:npc_dota_hero_phantom_assassin', 'shadow_demon_disruption'],
      casts: [[92, 2, 4, 1, 1]],
      damage: [[96, 3, 0, -1, 1000]],
      deaths: [[100, 0, 3, 2]],
    });
    const sdRes: any = buildCheck(sdTr, { hero: 'axe' }, { lang: 'en' });
    expect(sdRes.damage_in_my_deaths.by_enemy).toEqual([]);
    expect(sdRes.damage_in_my_deaths.share_from_illusions_controller_unknown).toBe(1);
    expect(sdRes.damage_in_my_deaths.by_illusion_copy).toEqual([
      { copied_hero: 'phantom_assassin', share_from_attacks: 1, share_from_abilities_and_items: 0 },
    ]);
    expect(contactBeforeDeaths(sdTr, 0, 'phantom_assassin')).toEqual([]);
  });

  it('routes physical abilities (Bristleback Quill Spray) and pure abilities (Timbersaw) away from magic-resistance items', () => {
    const bbTrace = makeSynth({
      n: 200,
      heroes: [['axe', 2], ['bristleback', 3]],
      extraNames: ['bristleback_quill_spray'],
      damage: [[95, 1, 0, 2, 900], [96, 1, 0, -1, 100]],
      deaths: [[100, 0, 1, 1]],
    });
    const bb: any = buildCheck(bbTrace, { hero: 'axe' }, { lang: 'en' });
    const bbAns = bb.answers_to_top_killers[0].items_acting_on_their_damage;
    expect(bbAns.against_their).toBe('abilities');
    expect(bbAns.ability_damage_type).toBe('physical');
    const bbAll = [...bbAns.stop_it, ...bbAns.other_answers].map((x: any) => x.item);
    expect(bbAll).toContain('ghost');
    expect(bbAll).toContain('assault');
    expect(bbAll).toContain('silver_edge');
    // Crimson Guard only blocks incoming attacks (not physical spells like Quill Spray).
    const cg = [...bbAns.stop_it, ...bbAns.other_answers].find((x: any) => x.item === 'crimson_guard');
    expect(cg?.how ?? []).not.toContain('blocks_attack_damage');
    expect(bbAll).not.toContain('pipe');

    const timberTrace = makeSynth({
      n: 200,
      heroes: [['axe', 2], ['shredder', 3]],
      extraNames: ['shredder_chakram'],
      damage: [[95, 1, 0, 2, 950], [96, 1, 0, -1, 50]],
      deaths: [[100, 0, 1, 1]],
    });
    const timber: any = buildCheck(timberTrace, { hero: 'axe' }, { lang: 'en' });
    const timberAns = timber.answers_to_top_killers[0].items_acting_on_their_damage;
    expect(timberAns.against_their).toBe('abilities');
    expect(timberAns.ability_damage_type).toBe('pure');
    const timberAll = [...timberAns.stop_it, ...timberAns.other_answers].map((x: any) => x.item);
    expect(timberAll).toContain('black_king_bar');
    expect(timberAll).toContain('aeon_disk');
    expect(timberAll).not.toContain('pipe');
    expect(timberAll).not.toContain('glimmer_cape');
  });
});
