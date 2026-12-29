import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { TRACE_TOOLS, linkHeroNames, runTraceTool } from '../../packages/review-engine/src/trace/index.js';
import { nearby } from '../../packages/review-engine/src/trace/query.js';
import { ultimateOf, ultimatesOf } from '../../lib/agent/ultimates.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { chatSystem } from '../../lib/agent/chat.js';

function makeTrace(overrides: any = {}) {
  const n = overrides.n ?? 400;
  const heroes = overrides.heroes ?? [
    { key: 'enchantress', npc: 'npc_dota_hero_enchantress', team: 2, player_index: 0 },
    { key: 'sven', npc: 'npc_dota_hero_sven', team: 2, player_index: 1 },
    { key: 'lion', npc: 'npc_dota_hero_lion', team: 3, player_index: 5 },
    { key: 'tidehunter', npc: 'npc_dota_hero_tidehunter', team: 3, player_index: 6 },
    { key: 'lina', npc: 'npc_dota_hero_lina', team: 3, player_index: 7 },
  ];
  const names = [
    ...heroes.map((h: any) => h.npc),
    ...(overrides.extraNames ?? []),
  ];
  const pos = overrides.pos ?? {};
  const dead = overrides.dead ?? {};
  const states = heroes.map((h: any) => {
    const p = pos[h.key] ?? [0, 0];
    const ranges: [number, number][] = dead[h.key] ?? [];
    const alive = Array.from({ length: n }, (_, s) => (ranges.some(([a, b]) => s >= a && s < b) ? 0 : 1));
    return {
      x: Array(n).fill(p[0]),
      y: Array(n).fill(p[1]),
      hp: Array(n).fill(900),
      max_hp: Array(n).fill(1000),
      mana: Array(n).fill(400),
      mana_peak: Array(n).fill(400),
      level: Array(n).fill(10),
      alive,
    };
  });
  return {
    schema: 'dota2.ai/match-trace@1',
    match_id: 9106163189,
    t0: 0,
    n,
    heroes,
    names,
    states,
    abilities: overrides.abilities ?? heroes.map(() => ({})),
    items: overrides.items ?? heroes.map(() => ({})),
    controls: overrides.controls ?? heroes.map(() => ({})),
    casts: overrides.casts ?? [],
    item_uses: overrides.item_uses ?? [],
    purchases: overrides.purchases ?? [],
    buildings: overrides.buildings ?? [],
    modifiers: overrides.modifiers ?? [],
    damage: overrides.damage ?? [],
    deaths: overrides.deaths ?? [],
    buybacks: overrides.buybacks ?? [],
    gaps: overrides.gaps ?? [],
    ...(overrides.roshan_damage ? { roshan_damage: overrides.roshan_damage } : {}),
    ...(overrides.roshan_kills ? { roshan_kills: overrides.roshan_kills } : {}),
  };
}

describe('death_context & ability_audit P1-1 enhancements', () => {
  it('attack modifiers (Enchantress Impetus, etc.) are never flagged as 0 casts or ready_not_cast, while active auto-triggering ultimates (Shadow Fiend Requiem) stay tracked', () => {
    const extraNames = ['enchantress_impetus', 'enchantress_enchant'];
    const tr = makeTrace({
      extraNames,
      abilities: [
        {
          enchantress_impetus: { levels: [[10, 1]], cd: [[20, 26, 6]], mana: 55, costs: [[10, 55]] },
          enchantress_enchant: { levels: [[10, 1]], cd: [], mana: 70, costs: [[10, 70]] },
        },
        {}, {}, {}, {},
      ],
      // Impetus deals damage with 0 cast rows (known attack modifier); enchant has 0 cast rows (genuinely unpressed active).
      damage: [
        [50, 0, 2, 5, 180], // enchantress -> lion via enchantress_impetus
        [55, 0, 2, 5, 220],
        [98, 2, 0, -1, 900],
      ],
      deaths: [[100, 0, 2, 1]],
    });
    const dc: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' }, { ultimateOf });
    expect(dc.deaths[0].ready_not_cast).toEqual(['enchantress_enchant']);
    expect(dc.deaths[0].ready_not_cast).not.toContain('enchantress_impetus');

    const imp: any = runTraceTool(tr, 'ability_audit', { hero: 'enchantress', ability: 'impetus' });
    expect(imp).toMatchObject({
      casts_logged: false,
      casts_total: null,
      deaths_with_it_ready_and_not_cast_total: null,
      deaths_with_it_ready_and_not_cast: null,
      damage_to_enemy_heroes_total: 400,
      damage_to_enemy_heroes_seconds: 2,
      casts: null,
    });
    expect(imp.gaps.some((g: any) => g.topic === 'ability_casts')).toBe(true);
    // Evidence ref for a cast on an unlogged ability safely returns null instead of throwing.
    expect(resolveRef(tr, 'cast:enchantress:impetus:1', { hero: 'enchantress', lang: 'zh' })).toBeNull();

    // Shadow Fiend Requiem triggers damage on death without a manual cast row: must NOT be misclassified as casts_logged: false (Codex P2 on #464).
    const sf = makeTrace({
      heroes: [
        { key: 'nevermore', npc: 'npc_dota_hero_nevermore', team: 2, player_index: 0 },
        { key: 'lion', npc: 'npc_dota_hero_lion', team: 3, player_index: 5 },
      ],
      extraNames: ['nevermore_requiem'],
      abilities: [
        { nevermore_requiem: { levels: [[10, 1]], cd: [], mana: 150, costs: [[10, 150]] } },
        {},
      ],
      damage: [[100, 0, 1, 2, 350], [99, 1, 0, -1, 900]],
      deaths: [[100, 0, 1, 1]],
    });
    const sfDc: any = runTraceTool(sf, 'death_context', { hero: 'nevermore' }, { ultimateOf, ultimatesOf });
    expect(sfDc.deaths[0].ready_not_cast).toContain('nevermore_requiem');
    const sfAudit: any = runTraceTool(sf, 'ability_audit', { hero: 'nevermore', ability: 'requiem' });
    expect(sfAudit.casts_logged).toBeUndefined();
    expect(sfAudit.casts_total).toBe(0);
    expect(sfAudit.deaths_with_it_ready_and_not_cast_total).toBe(1);
  });

  it('Undying Ceaseless Dirge reports triggered_on_death in ability_audit without hiding real deaths', () => {
    const heroes = [
      { key: 'undying', npc: 'npc_dota_hero_undying', team: 2, player_index: 0 },
      { key: 'lion', npc: 'npc_dota_hero_lion', team: 3, player_index: 5 },
    ];
    const tr = makeTrace({
      n: 1200,
      heroes,
      extraNames: ['undying_ceaseless_dirge'],
      abilities: [
        {
          undying_ceaseless_dirge: {
            levels: [[0.1, 1]],
            // Game-start cooldown [0.1, 390, 389.9], then triggers on the death at 765.1.
            cd: [[0.1, 390, 389.9], [765.2, 1199, 479.9]],
          },
        },
        {},
      ],
      deaths: [[300, 0, 1, 1], [765.1, 0, 1, 2]],
    });
    const dc: any = runTraceTool(tr, 'death_context', { hero: 'undying' });
    // Instant fountain respawn is still a real death on the scoreboard.
    expect(dc.deaths_total).toBe(2);
    const audit: any = runTraceTool(tr, 'ability_audit', { hero: 'undying', ability: 'ceaseless_dirge' });
    expect(audit).toMatchObject({
      triggered_on_death_total: 1,
      triggered_on_death: ['12:45'],
      deaths_with_it_ready_and_not_cast_total: 0,
      deaths_with_it_ready_and_not_cast: [],
    });
  });

  it('detects nearby_fight (pre-fight within 30 s) and respects unknown positions as null', () => {
    const tr = makeTrace({
      pos: { enchantress: [100, 100], sven: [300, 200], lion: [200, 150], tidehunter: [250, 100], lina: [220, 120] },
      // Enchantress dies at 100; a 3-death fight starts (first damage at 120, deaths at 125, 128, 130) nearby.
      damage: [[120, 1, 2, -1, 500], [122, 2, 1, -1, 600]],
      deaths: [
        [100, 0, 2, 1], // pre-fight pick (20 s before engaged_at=120, outside FIGHT_GAP=15 so not in fight.deaths)
        [125, 1, 2, 2],
        [128, 2, 1, 3],
        [130, 3, 1, 4],
      ],
    });
    const dc: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' }, { ultimateOf });
    expect(dc.deaths[0].in_a_fight).toBe(false);
    expect(dc.deaths[0].nearby_fight).toMatchObject({
      ref: 'fight:1',
      relation: 'before_fight',
      seconds_to_engaged: 20,
      my_team_deaths: 1,
      enemy_deaths: 2,
    });
    expect(dc.deaths_where.before_a_nearby_fight_within_30s).toEqual(['1:40']);

    // Blank Enchantress's position around t=99 -> nearby_fight must be null (unknown, never false).
    for (let s = 95; s <= 105; s += 1) { tr.states[0].x[s] = null; tr.states[0].y[s] = null; }
    const blanked: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' }, { ultimateOf });
    expect(blanked.deaths[0].nearby_fight).toBeNull();
    expect(blanked.deaths_not_known.before_a_nearby_fight_within_30s).toBe(1);
    expect(blanked.deaths_where.before_a_nearby_fight_within_30s).toEqual([]);
  });

  it('keeps contact exactly 30s later even with a fractional first death and sparsely sampled positions', () => {
    // 145.8 minus 15 seconds includes the 130 bucket, which is exactly 30
    // seconds after this pickoff. The limit applies to contact, not deaths.
    const read = (t:number, erase=false) => {
      const tr=makeTrace({damage:[[130,2,1,-1,100]],deaths:[
        [t,0,2,1],[145.8,1,2,2],[146,2,1,3],[148,3,1,4],
      ]});
      if (erase) tr.states[0].x.fill(null);
      const result:any=runTraceTool(tr,'death_context',{hero:'enchantress'});
      return result.deaths[0].nearby_fight;
    };
    expect(read(100)).toMatchObject({ref:'fight:1',engaged_at:'2:10',seconds_to_engaged:30});
    expect(read(99.9)).toBe(false);
    expect(read(100,true)).toBeNull();
  });

  it('keeps unsorted incoming damage in separate lives, including either end of the recorded window', () => {
    const game=makeTrace({deaths:[[100.5,0,2,1],[180.5,0,3,2]],damage:[
      [180,3,0,-1,11],[100,2,0,-1,70],[188,2,0,-1,300],[100,2,1,-1,700],
      [168,3,0,-1,9],[88,2,0,-1,30],[87,2,0,-1,80],[101,3,0,-1,500],
    ]});
    const read=(tr:any) => (runTraceTool(tr,'death_context',{hero:'enchantress'}) as any).deaths;
    expect(read(game).map((d:any)=>d.damage_taken)).toMatchObject([[{value:100}],[{value:20}]]);
    expect(read({...game,damage:undefined}).map((d:any)=>d.damage_taken)).toEqual([null,null]);
  });

  it('distinguishes neutral/tower death without enemy hero damage from enemy summon kill and unknown damage log', () => {
    const tr = makeTrace({
      extraNames: ['npc_dota_neutral_tadpole', 'npc_dota_warlock_golem', 'npc_dota_badguys_tower1_bot'],
      damage: [
        [95, 5, 0, -1, 200], // neutral damage
        [195, 6, 0, -1, 300], // warlock golem (enemy summon)
        [295, 2, 0, -1, 150], // enemy hero damage before tower last hit
      ],
      deaths: [
        [100, 0, 5, 1], // pure neutral suicide -> true
        [200, 0, 6, 2], // enemy summon kill -> false
        [300, 0, 7, 3], // tower kill after enemy hero damage -> false
      ],
    });
    const dc: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' });
    expect(dc.deaths.map((d: any) => [d.killer_kind, d.non_hero_death_without_enemy_hero_damage])).toEqual([
      ['neutral', true],
      ['other_unit', false],
      ['tower_or_fountain', false],
    ]);
    expect(dc.deaths_where.non_hero_without_enemy_hero_damage).toEqual(['1:40']);

    // Blank damage log -> unknown (null), never false.
    const noDmg = makeTrace({ extraNames: ['npc_dota_neutral_tadpole'], deaths: [[100, 0, 5, 1]] });
    (noDmg as any).damage = undefined;
    const out: any = runTraceTool(noDmg, 'death_context', { hero: 'enchantress' });
    expect(out.deaths[0].non_hero_death_without_enemy_hero_damage).toBeNull();
    expect(out.deaths_not_known.non_hero_without_enemy_hero_damage).toBe(1);
  });

  it('records absorbed enemy ultimates, merged disable seconds, nearby objective, and allies surviving 10 s (with null on blank sources)', () => {
    const tr = makeTrace({
      pos: { enchantress: [100, 100], sven: [500, 100], lion: [200, 100], tidehunter: [250, 100], lina: [300, 100] },
      extraNames: ['lion_finger_of_death', 'tidehunter_ravage', 'npc_dota_badguys_tower1_mid'],
      controls: [
        { stunned: [[92, 95], [94, 97]], rooted: [[96, 98]] }, // merged [92, 98] = 6.0 s
        {}, {}, {}, {},
      ],
      casts: [[95, 2, 5, 0, 10]], // lion casts finger_of_death on enchantress
      damage: [
        [94, 3, 0, 6, 400], // tidehunter deals ravage damage to enchantress
        [95, 2, 0, 5, 600],
        [105, 1, 7, -1, 300], // sven hits enemy mid T1 tower nearby 5 s after death
      ],
      deaths: [[100, 0, 2, 1]],
    });
    const dc: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' }, { ultimateOf });
    const d = dc.deaths[0];
    expect(d.disable_seconds_in_window).toBe(6);
    expect(d.enemy_ultimates_absorbed).toEqual([
      { hero: 'lion', ability: 'lion_finger_of_death' },
      { hero: 'tidehunter', ability: 'tidehunter_ravage' },
    ]);
    // Who was near, and who of them lived, is not told (owner, 2026-11-27).
    expect(d).not.toHaveProperty('allies_near_who_survived_10s');
    expect(d.nearby_objective).toMatchObject({ kind: 'building', building: 'badguys_tower1_mid', side: 'enemy' });
    expect(dc.deaths_where.absorbed_enemy_ultimate).toEqual(['1:40']);

    // Without ultimateOf in ctx -> enemy_ultimates_absorbed is null (unknown, never []).
    const noUltCtx: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' });
    expect(noUltCtx.deaths[0].enemy_ultimates_absorbed).toBeNull();
    expect(noUltCtx.deaths_not_known.absorbed_enemy_ultimate).toBe(1);

    // Evidence resolution populates localized names for absorbed enemy ultimates.
    const ev = resolveRef(tr, 'death:enchantress:1', { hero: 'enchantress', lang: 'zh' });
    expect(ev?.record.enemy_ultimates_absorbed).toHaveLength(2);
    expect(ev?.names.lion_finger_of_death).toBe('死亡之指');
    expect(ev?.names.tidehunter_ravage).toBe('毁灭');
  });

  it('does not label an isolated cross-map death in the same 15 s window as in_fight, and keeps nearby_objective null when Roshan logs are absent (Codex P1 on #464)', () => {
    const tr = makeTrace({
      // Enchantress dies alone at (-6000, -6000) while 2 other deaths happen at (4000, 4000) within 5 s.
      pos: { enchantress: [-6000, -6000], sven: [4000, 4000], lion: [4100, 4000], tidehunter: [4050, 4050], lina: [4150, 3950] },
      deaths: [
        [100, 0, 2, 1],
        [103, 1, 3, 2],
        [105, 3, 1, 3],
      ],
    });
    const dc: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' }, { ultimateOf });
    expect(dc.deaths[0].in_a_fight).toBe(false);
    expect(dc.deaths[0].nearby_fight).toBe(false);
    // Older trace without roshan_kills / roshan_damage cannot rule out Roshan -> nearby_objective must be null, not false.
    expect(dc.deaths[0].nearby_objective).toBeNull();

    // Modern trace with empty Roshan logs (and no nearby building activity) can establish false.
    const modern = makeTrace({
      pos: { enchantress: [-6000, -6000], sven: [4000, 4000], lion: [4100, 4000], tidehunter: [4050, 4050], lina: [4150, 3950] },
      roshan_kills: [],
      roshan_damage: [],
      deaths: [[100, 0, 2, 1]],
    });
    expect((runTraceTool(modern, 'death_context', { hero: 'enchantress' }, { ultimateOf }) as any).deaths[0].nearby_objective).toBe(false);
  });

  it('does not tell which nearby allies survived, even with too little trace left after the death to say (owner, 2026-11-27)', () => {
    const short = makeTrace({
      n: 105,
      pos: { enchantress: [100, 100], sven: [500, 100], lion: [200, 100], tidehunter: [250, 100], lina: [300, 100] },
      deaths: [[100, 0, 2, 1]],
    });
    expect((runTraceTool(short, 'death_context', { hero: 'enchantress' }, { ultimateOf }) as any).deaths[0]).not.toHaveProperty('allies_near_who_survived_10s');
  });

  it('keeps disable_seconds_in_window null when hero state samples are blanked in the death window (Codex P1 on #464)', () => {
    const tr = makeTrace({
      deaths: [[100, 0, 2, 1]],
    });
    // Intact samples with no controls -> 0 is established.
    expect((runTraceTool(tr, 'death_context', { hero: 'enchantress' }, { ultimateOf }) as any).deaths[0].disable_seconds_in_window).toBe(0);
    // Blank samples in [85, 105] -> snapshots are null and disable_seconds_in_window must be null, never 0.
    for (let s = 85; s <= 105; s += 1) {
      tr.states[0].x[s] = null;
      tr.states[0].y[s] = null;
      tr.states[0].hp[s] = null;
      tr.states[0].alive[s] = null;
    }
    const blanked: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' }, { ultimateOf });
    expect(blanked.deaths[0].disable_seconds_in_window).toBeNull();
  });

  it('keeps non_hero_death_without_enemy_hero_damage null when a window damage row has an unknown attacker (-1) (Codex P1 on #464)', () => {
    const tr = makeTrace({
      extraNames: ['npc_dota_badguys_tower1_bot'],
      damage: [
        [95, -1, 0, -1, 800], // unknown attacker (-1 / dota_unknown)
        [99, 5, 0, -1, 100],  // tower killing blow
      ],
      deaths: [[100, 0, 5, 1]],
    });
    const dc: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' }, { ultimateOf });
    expect(dc.deaths[0].killer_kind).toBe('tower_or_fountain');
    expect(dc.deaths[0].non_hero_death_without_enemy_hero_damage).toBeNull();
    expect(dc.deaths_not_known.non_hero_without_enemy_hero_damage).toBe(1);
    expect(dc.deaths_where.non_hero_without_enemy_hero_damage).toEqual([]);
  });

  it('checks actual fight event positions (not averaged centroid), simultaneous ally deaths, multi-ultimate heroes, and objective lookahead coverage (Codex P1s on #464)', () => {
    // 1. Death at (0,0) at t=100, followed by 4 fight deaths split between (6000,6000) and (-6000,-6000) at 125..132 -> centroid (0,0) must NOT match nearby_fight.
    const split = makeTrace({
      pos: { enchantress: [0, 0], sven: [6000, 6000], lion: [6100, 6000], tidehunter: [-6000, -6000], lina: [-6100, -6000] },
      deaths: [[100, 0, 2, 1], [125, 1, 2, 2], [127, 2, 1, 3], [129, 3, 1, 4], [132, 4, 1, 5]],
    });
    expect((runTraceTool(split, 'death_context', { hero: 'enchantress' }, { ultimateOf, ultimatesOf }) as any).deaths[0].nearby_fight).toBe(false);

    // 2. Simultaneous ally death at exact timestamp 100.1 (dead from second 101): no list of surviving allies is told.
    const simul = makeTrace({
      pos: { enchantress: [100, 100], sven: [300, 100], lion: [200, 100], tidehunter: [250, 100], lina: [350, 100] },
      dead: { enchantress: [[101, 130]], sven: [[101, 130]] },
      deaths: [[100.1, 0, 2, 1], [100.1, 1, 2, 2]],
    });
    expect((runTraceTool(simul, 'death_context', { hero: 'enchantress' }, { ultimateOf, ultimatesOf }) as any).deaths[0]).not.toHaveProperty('allies_near_who_survived_10s');

    // 3. Multi-ultimate enemy hero (Dark Willow: bedlam + terrorize) detects ground-cast Terrorize (target = -1) via modifier alias.
    const dw = makeTrace({
      heroes: [
        { key: 'enchantress', npc: 'npc_dota_hero_enchantress', team: 2, player_index: 0 },
        { key: 'dark_willow', npc: 'npc_dota_hero_dark_willow', team: 3, player_index: 5 },
      ],
      extraNames: ['dark_willow_terrorize', 'modifier_dark_willow_debuff_fear'],
      casts: [[95, 1, 2, -1, 10]],
      modifiers: [[95, 0, 3, 1, 1, 4, 't']],
      deaths: [[100, 0, 1, 1]],
    });
    const dwDc: any = runTraceTool(dw, 'death_context', { hero: 'enchantress' }, { ultimateOf, ultimatesOf });
    expect(dwDc.deaths[0].enemy_ultimates_absorbed).toEqual([{ hero: 'dark_willow', ability: 'dark_willow_terrorize' }]);
    expect(dwDc.deaths_where.absorbed_enemy_ultimate).toEqual(['1:40']);

    // 3b. Unclassified enemy debuff modifier when enemy has an unmatched ultimate -> unknown (null), never [].
    const unclassMod = makeTrace({
      heroes: [
        { key: 'enchantress', npc: 'npc_dota_hero_enchantress', team: 2, player_index: 0 },
        { key: 'dark_willow', npc: 'npc_dota_hero_dark_willow', team: 3, player_index: 5 },
      ],
      extraNames: ['modifier_some_unmapped_effect'],
      modifiers: [[95, 0, 2, 1, 1, 2, 't']],
      deaths: [[100, 0, 1, 1]],
    });
    const unclassDc: any = runTraceTool(unclassMod, 'death_context', { hero: 'enchantress' }, { ultimateOf, ultimatesOf });
    expect(unclassDc.deaths[0].enemy_ultimates_absorbed).toBeNull();
    expect(unclassDc.deaths_not_known.absorbed_enemy_ultimate).toBe(1);

    // 3c. Enemy with Helm of the Dominator or neutral-control hero (Chen) prevents neutral kill from being called environmental -> null (Codex P1 on #464).
    const domNeutral = makeTrace({
      extraNames: ['npc_dota_neutral_centaur_khan', 'item_helm_of_the_dominator'],
      items: [{}, {}, { item_helm_of_the_dominator: { held: [[40, 200]], cd: [] } }, {}, {}],
      damage: [[95, 5, 0, -1, 250]],
      deaths: [[100, 0, 5, 1]],
    });
    expect((runTraceTool(domNeutral, 'death_context', { hero: 'enchantress' }, { ultimateOf, ultimatesOf }) as any).deaths[0].non_hero_death_without_enemy_hero_damage).toBeNull();
    const chenNeutral = makeTrace({
      heroes: [
        { key: 'sven', npc: 'npc_dota_hero_sven', team: 2, player_index: 0 },
        { key: 'chen', npc: 'npc_dota_hero_chen', team: 3, player_index: 5 },
      ],
      extraNames: ['npc_dota_neutral_centaur_khan', 'npc_dota_roshan'],
      damage: [[95, 2, 0, -1, 250], [195, 3, 0, -1, 500]],
      deaths: [[100, 0, 2, 1], [200, 0, 3, 2]],
    });
    const chenDc: any = runTraceTool(chenNeutral, 'death_context', { hero: 'sven' }, { ultimateOf, ultimatesOf });
    expect(chenDc.deaths[0].non_hero_death_without_enemy_hero_damage).toBeNull(); // neutral kill with enemy Chen -> unknown
    expect(chenDc.deaths[1].non_hero_death_without_enemy_hero_damage).toBe(true); // Roshan cannot be dominated -> still true

    // 4. Short trace (n: 105, death at 100, empty Roshan logs) cannot rule out nearby_objective in [105..120] -> null, not false.
    const shortObj = makeTrace({
      n: 105,
      roshan_kills: [],
      roshan_damage: [],
      deaths: [[100, 0, 2, 1]],
    });
    expect((runTraceTool(shortObj, 'death_context', { hero: 'enchantress' }, { ultimateOf, ultimatesOf }) as any).deaths[0].nearby_objective).toBeNull();
  });
});

describe('death_context PR 2 bilateral enemy kill-threat context & judgment-free framing', () => {
  it('enriches snapshots with hp_pct, mana, level and populates enemy_context_at_window_start, attackers_arrived_after_window_start, and enemy_active_buffs_in_window', () => {
    const tr: any = makeTrace({
      pos: {
        enchantress: [0, 0],
        sven: [400, 0],
        lion: [600, 0],          // within 2200 at window start (t=88)
        tidehunter: [5000, 5000], // far (>2200) at window start, arrives later and damages enchantress
        lina: [0, 0],            // dead at window start (dead [80, 92)), respawns and deals damage at 97
      },
      dead: { lina: [[80, 92]] },
      extraNames: ['lion_impale', 'lion_voodoo', 'lion_finger_of_death', 'ability_capture', 'item_blink', 'item_gungir', 'item_tango'],
      abilities: [
        {},
        {},
        {
          lion_impale: { levels: [[10, 4]], cd: [], mana: 130, costs: [[10, 130]] },
          lion_voodoo: { levels: [[10, 2]], cd: [[85, 97, 12]], mana: 150, costs: [[10, 150]] },
          lion_finger_of_death: { levels: [[10, 1]], cd: [], mana: 650, costs: [[10, 650]] }, // lion has 400 mana -> no_mana_abilities
          ability_capture: { levels: [[0, 1]], cd: [] }, // generic map ability -> excluded
        },
        {},
        {},
      ],
      items: [
        {},
        {},
        {
          item_blink: { held: [[20, 200]], cd: [] },
          item_gungir: { held: [[20, 200]], cd: [[84, 102, 18]] },
          item_tango: { held: [[0, 200]], cd: [] }, // not in KEY_COMBAT_ITEMS -> excluded
        },
        {},
        {},
      ],
      casts: [[50, 2, 8, -1, 1]], // lion cast ability_capture once earlier; still excluded as generic map ability
      damage: [
        [95, 2, 0, -1, 300], // lion
        [96, 3, 0, -1, 300], // tidehunter (far at window start)
        [97, 4, 0, -1, 300], // lina (dead at window start)
      ],
      deaths: [[100, 0, 2, 1]],
    });
    // Move Tidehunter from [5000, 5000] at window start into range [500, 0] at t=95..100 so Tidehunter genuinely arrives.
    for (let s = 95; s <= 100; s += 1) { tr.states[3].x[s] = 500; tr.states[3].y[s] = 0; }
    // Smoke overlapping window for tidehunter (enemy attacker), rune overlapping for lion, non-overlapping rune for tidehunter.
    tr.smokes = [[82, 3, 2, 93], [40, 3, 2, 50]];
    tr.runes = [[90, 2, 'haste', 110], [20, 2, 'arcane', 40]];

    const dc: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' }, { ultimateOf, ultimatesOf });
    const d = dc.deaths[0];

    // Enriched snapshot fields on enemies (death_context omits allies per #476; nearby() enriches both).
    expect(nearby(tr, 0, 88, 2200).allies).toEqual([
      { hero: 'sven', dist: 400, hp: 900, max_hp: 1000, hp_pct: 90, mana: 400, level: 10 },
    ]);
    expect(d.snapshots[0]).not.toHaveProperty('allies');
    expect(d.snapshots[0].enemies).toEqual([
      { hero: 'lion', dist: 600, hp: 900, max_hp: 1000, hp_pct: 90, mana: 400, level: 10 },
    ]);

    // Bilateral enemy status at window start.
    expect(d.enemy_context_at_window_start).toEqual([
      {
        hero: 'lion',
        dist: 600,
        hp_pct: 90,
        mana: 400,
        level: 10,
        ready_abilities: ['lion_impale'],
        no_mana_abilities: ['lion_finger_of_death'],
        on_cooldown_abilities: [{ ability: 'lion_voodoo', cooldown_left: 9 }],
        key_items: [
          { item: 'blink', ready: true },
          { item: 'gungir', ready: false, cooldown_left: 14 },
        ],
      },
    ]);

    // Attackers who arrived after window start (tidehunter was far; lina was dead).
    expect(d.attackers_arrived_after_window_start).toEqual([
      { hero: 'tidehunter', dist_at_window_start: 7071, place_at_window_start: 'dire_base' },
      { hero: 'lina', alive_at_window_start: false },
    ]);

    // Active smokes/runes overlapping [88, 100] for attackers only.
    expect(d.enemy_active_buffs_in_window).toEqual({
      smokes: [{ hero: 'tidehunter', by: 'lion', from: '1:22', until: '1:33' }],
      runes: [{ hero: 'lion', rune: 'haste', from: '1:30', until: '1:50' }],
    });

    // Evidence resolution localizes arrived attacker place names too.
    const ev = resolveRef(tr, 'death:enchantress:1', { hero: 'enchantress', lang: 'zh' })!;
    expect(ev.names.dire_base).toBe('夜魇基地');

    // Default LLM output omits noisy low-HP habit buckets while keeping factual health_share_at_window_start.
    expect('health_below_half_at_window_start' in dc.deaths_where).toBe(false);
    expect('health_below_half_at_window_start_outside_fights' in dc.deaths_where).toBe(false);
    expect('health_below_half_at_window_start_outside_fights' in dc.deaths_not_known).toBe(false);
    expect(d.health_share_at_window_start).toBe(0.9);

    // Legacy habit opt-in (used by evidence.js deaths:<hero> & run.js counts) preserves them.
    const evSummary = resolveRef(tr, 'deaths:enchantress', { hero: 'enchantress', lang: 'en' })!;
    expect(evSummary.record.deaths_where).toHaveProperty('health_below_half_at_window_start');
    expect(evSummary.record.deaths_where).toHaveProperty('health_below_half_at_window_start_outside_fights');
  });

  it('keeps bilateral death fields null on blank/missing sources (unknown is not false)', () => {
    // 1. Blank player position at window start -> enemy_context_at_window_start & attackers_arrived_after_window_start are null.
    const blankMe: any = makeTrace({
      pos: { enchantress: [0, 0], lion: [500, 0], tidehunter: [5000, 5000], lina: [5000, 5000], sven: [0, 0] },
      damage: [[95, 2, 0, -1, 500], [96, 3, 0, -1, 500]],
      deaths: [[100, 0, 2, 1]],
    });
    for (let s = 84; s <= 92; s += 1) { blankMe.states[0].x[s] = null; blankMe.states[0].y[s] = null; }
    const rMe: any = runTraceTool(blankMe, 'death_context', { hero: 'enchantress' });
    expect(rMe.deaths[0].enemy_context_at_window_start).toBeNull();
    expect(rMe.deaths[0].attackers_arrived_after_window_start).toBeNull();
    // Neither smokes nor runes in trace -> null.
    expect(rMe.deaths[0].enemy_active_buffs_in_window).toBeNull();

    // 2. Blank ONE enemy hero's position at window start -> enemy_context_at_window_start is null (never partial or false []);
    // and blanking an attacker's position makes attackers_arrived_after_window_start null.
    const blankEnemy: any = makeTrace({
      pos: { enchantress: [0, 0], lion: [500, 0], tidehunter: [5000, 5000], lina: [5000, 5000], sven: [0, 0] },
      damage: [[95, 2, 0, -1, 500], [96, 3, 0, -1, 500]],
      deaths: [[100, 0, 2, 1]],
    });
    for (let s = 84; s <= 92; s += 1) { blankEnemy.states[3].x[s] = null; blankEnemy.states[3].y[s] = null; blankEnemy.states[3].alive[s] = null; }
    const rEnemy: any = runTraceTool(blankEnemy, 'death_context', { hero: 'enchantress' });
    expect(rEnemy.deaths[0].enemy_context_at_window_start).toBeNull();
    expect(rEnemy.deaths[0].attackers_arrived_after_window_start).toBeNull();

    // 3. Enemy with empty abilities {}, missing items undefined, and missing mana/level -> null subfields, never 0 or [].
    const blankSub: any = makeTrace({
      pos: { enchantress: [0, 0], lion: [500, 0], tidehunter: [5000, 5000], lina: [5000, 5000], sven: [0, 0] },
      abilities: [{}, {}, {}, {}, {}],
      items: [{}, {}, null, {}, {}],
      damage: [[95, 2, 0, -1, 500]],
      deaths: [[100, 0, 2, 1]],
    });
    blankSub.states[2].mana[88] = null;
    blankSub.states[2].level[88] = null;
    blankSub.states[2].hp[88] = null;
    blankSub.smokes = []; // smokes present, runes absent -> { smokes: [], runes: null }
    const rSub: any = runTraceTool(blankSub, 'death_context', { hero: 'enchantress' });
    expect(rSub.deaths[0].enemy_context_at_window_start).toEqual([
      {
        hero: 'lion', dist: 500, hp_pct: null, mana: null, level: null,
        ready_abilities: null, no_mana_abilities: null, on_cooldown_abilities: null, key_items: null,
      },
    ]);
    expect(rSub.deaths[0].enemy_active_buffs_in_window).toEqual({ smokes: [], runes: null });

    // 4. Ability without `costs` array (legacy trace): when mana < e.mana, neither ready nor no_mana (unknown_mana_abilities);
    // when mana >= e.mana, proved ready.
    const noCosts: any = makeTrace({
      pos: { enchantress: [0, 0], lion: [500, 0], tidehunter: [5000, 5000], lina: [5000, 5000], sven: [0, 0] },
      abilities: [
        {}, {},
        {
          lion_impale: { levels: [[10, 1]], cd: [], mana: 150 },          // 400 >= 150 -> proved ready
          lion_finger_of_death: { levels: [[10, 1]], cd: [], mana: 650 }, // 400 < 650 without costs -> unknown
        },
        {}, {},
      ],
      deaths: [[100, 0, 2, 1]],
    });
    const rNoCosts: any = runTraceTool(noCosts, 'death_context', { hero: 'enchantress' });
    expect(rNoCosts.deaths[0].enemy_context_at_window_start[0]).toMatchObject({
      ready_abilities: ['lion_impale'],
      no_mana_abilities: [],
      unknown_mana_abilities: ['lion_finger_of_death'],
    });

    // 5. Missing damage log -> attackers_arrived_after_window_start & enemy_active_buffs_in_window are null.
    const noDmg: any = makeTrace({ deaths: [[100, 0, 2, 1]] });
    noDmg.damage = undefined;
    noDmg.smokes = [];
    noDmg.runes = [];
    const rNoDmg: any = runTraceTool(noDmg, 'death_context', { hero: 'enchantress' });
    expect(rNoDmg.deaths[0].attackers_arrived_after_window_start).toBeNull();
    expect(rNoDmg.deaths[0].enemy_active_buffs_in_window).toBeNull();

    // 6. Blank attacker alive samples (with x/y still present!) at window start on real fixture 9100904020 ->
    // stateAt coerces null alive to false, so attackers_arrived_after_window_start MUST return null rather than
    // reporting `{ hero: 'phantom_assassin', alive_at_window_start: false }`.
    const realTrace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
    const paIdx = realTrace.heroes.findIndex((h: any) => h.key === 'phantom_assassin');
    const bmIdx = realTrace.heroes.findIndex((h: any) => h.key === 'beastmaster');
    const blankPaAlive = {
      ...realTrace,
      states: realTrace.states.map((st: any, idx: number) => (idx === paIdx
        ? { ...st, alive: st.alive.map((v: any, k: number) => (k >= 30 && k <= 40 ? null : v)) }
        : st)),
    };
    const rPaBlank: any = runTraceTool(blankPaAlive, 'death_context', { hero: 'beastmaster', index: 1 });
    expect(rPaBlank.deaths[0].enemy_context_at_window_start).toBeNull();
    expect(rPaBlank.deaths[0].attackers_arrived_after_window_start).toBeNull();

    // Also blanking player's own alive sample at window start (with x/y intact) keeps both null.
    const blankBmAlive = {
      ...realTrace,
      states: realTrace.states.map((st: any, idx: number) => (idx === bmIdx
        ? { ...st, alive: st.alive.map((v: any, k: number) => (k >= 30 && k <= 40 ? null : v)) }
        : st)),
    };
    const rBmBlank: any = runTraceTool(blankBmAlive, 'death_context', { hero: 'beastmaster', index: 1 });
    expect(rBmBlank.deaths[0].enemy_context_at_window_start).toBeNull();
    expect(rBmBlank.deaths[0].attackers_arrived_after_window_start).toBeNull();

    // 7. Missing cooldown array on an enemy's learned castable ability (Venomancer Plague Ward at Beastmaster death 2
    // in fixture 9100904020) MUST NOT report it in ready_abilities — fail closed with null readiness fields.
    const venoIdx = realTrace.heroes.findIndex((h: any) => h.key === 'venomancer');
    const noVenoCd = {
      ...realTrace,
      abilities: realTrace.abilities.map((ab: any, idx: number) => (idx === venoIdx
        ? { ...ab, venomancer_plague_ward: { ...ab.venomancer_plague_ward, cd: undefined } }
        : ab)),
    };
    const rNoVenoCd: any = runTraceTool(noVenoCd, 'death_context', { hero: 'beastmaster', index: 2 });
    const venoCtx = rNoVenoCd.deaths[0].enemy_context_at_window_start.find((e: any) => e.hero === 'venomancer');
    expect(venoCtx).toMatchObject({
      hero: 'venomancer',
      ready_abilities: null,
      no_mana_abilities: null,
      on_cooldown_abilities: null,
    });
    // Sibling enemy with complete cooldown data (PA) still resolves normally.
    const paCtx = rNoVenoCd.deaths[0].enemy_context_at_window_start.find((e: any) => e.hero === 'phantom_assassin');
    expect(Array.isArray(paCtx.ready_abilities)).toBe(true);

    // Held key item with missing cd array -> ready: null (never falsely ready: true).
    const noItemCd: any = makeTrace({
      pos: { enchantress: [0, 0], lion: [500, 0], tidehunter: [5000, 5000], lina: [5000, 5000], sven: [0, 0] },
      items: [{}, {}, { item_blink: { held: [[0, 200]] } }, {}, {}],
      deaths: [[100, 0, 2, 1]],
    });
    const rNoItemCd: any = runTraceTool(noItemCd, 'death_context', { hero: 'enchantress' });
    expect(rNoItemCd.deaths[0].enemy_context_at_window_start[0].key_items).toEqual([{ item: 'blink', ready: null }]);

    // 8. Dead lingering-DoT attacker (Venomancer at Beastmaster's 30:42 death #8 in fixture 9100904020 stayed
    // dead for the entire 30:30–30:42 window) MUST NOT be listed in attackers_arrived_after_window_start.
    const rBmDeath8: any = runTraceTool(realTrace, 'death_context', { hero: 'beastmaster', index: 8 });
    expect(rBmDeath8.deaths[0].clock).toBe('30:42');
    expect(rBmDeath8.deaths[0].attackers_arrived_after_window_start.map((a: any) => a.hero)).not.toContain('venomancer');
    // Death #9 (36:05) attackers who genuinely approached from >2200 into <=2200 ARE still listed.
    const rBmDeath9: any = runTraceTool(realTrace, 'death_context', { hero: 'beastmaster', index: 9 });
    expect(rBmDeath9.deaths[0].attackers_arrived_after_window_start.map((a: any) => a.hero)).toEqual(['axe', 'phantom_assassin', 'necrolyte']);

    // Blanking a mid-window alive sample for the dead-at-start attacker makes arrival unknown -> null.
    const blankMidVeno = {
      ...realTrace,
      states: realTrace.states.map((st: any, idx: number) => (idx === venoIdx
        ? { ...st, alive: st.alive.map((v: any, k: number) => (k + realTrace.t0 === 1836 ? null : v)) }
        : st)),
    };
    const rBlankMid: any = runTraceTool(blankMidVeno, 'death_context', { hero: 'beastmaster', index: 8 });
    expect(rBlankMid.deaths[0].attackers_arrived_after_window_start).toBeNull();

    // Remote enemy attacker staying >2200 away for the entire window (e.g. global spell) is NOT listed as arrived.
    const remoteDmg: any = makeTrace({
      pos: { enchantress: [0, 0], lion: [500, 0], tidehunter: [5000, 5000], lina: [5000, 5000], sven: [0, 0] },
      damage: [[95, 2, 0, -1, 500], [96, 3, 0, -1, 300]], // tidehunter never moves from [5000, 5000]
      deaths: [[100, 0, 2, 1]],
    });
    const rRemote: any = runTraceTool(remoteDmg, 'death_context', { hero: 'enchantress' });
    expect(rRemote.deaths[0].attackers_arrived_after_window_start).toEqual([]);
  });

  it('de-biases death_context, ability_audit, match_overview descriptions and chatSystem rules', () => {
    const dcDesc = TRACE_TOOLS.find((t: any) => t.name === 'death_context')!.description;
    expect(dcDesc).not.toContain('began below half health');
    expect(dcDesc).not.toContain('which death was the most avoidable');
    expect(dcDesc).toContain('enemy_context_at_window_start');
    expect(dcDesc).toContain('attackers_arrived_after_window_start');
    expect(dcDesc).toContain('enemy_active_buffs_in_window');

    const aaDesc = TRACE_TOOLS.find((t: any) => t.name === 'ability_audit')!.description;
    expect(aaDesc).toContain('neutral outcome filters');
    const ovDesc = TRACE_TOOLS.find((t: any) => t.name === 'match_overview')!.description;
    expect(ovDesc).toContain('gold-curve indicators');

    const chat = chatSystem('en');
    expect(chat).not.toContain('answer with the first entry of "most_left_unused"');
    expect(chat).not.toContain('Asked about ');
    expect(chat).toContain('off_cooldown_without_the_mana');
    expect(chat).toContain('check enemy kill threat, control chains');
  });
});

describe('death_context control-chain intervals and cast-opportunity windows (#482)', () => {
  it('detects stun-locked / silence-chained to death from first enemy damage (0 s cast window)', () => {
    const tr = makeTrace({
      controls: [
        {
          stunned: [[95.5, 97.5]],
          silenced: [[97.0, 100.0]],
        },
        {}, {}, {}, {},
      ],
      damage: [[96, 2, 0, -1, 450], [98, 3, 0, -1, 550]],
      deaths: [[100, 0, 2, 1]],
    });
    const dc: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' });
    const d = dc.deaths[0];
    expect(d.control_intervals).toEqual([
      { kind: 'stunned', blocks_spells: true, from_dt: -4.5, to_dt: -2.5, seconds: 2 },
      { kind: 'silenced', blocks_spells: true, from_dt: -3, to_dt: 0, seconds: 3 },
    ]);
    expect(d.spell_blocked_intervals).toEqual([
      { from_dt: -4.5, to_dt: 0, seconds: 4.5, kinds: ['stunned', 'silenced'] },
    ]);
    expect(d.continuous_spell_block_to_death_seconds).toBe(4.5);
    expect(d.unblocked_seconds_from_first_damage).toEqual({ min: 0, max: 0 });
    expect(d.spell_blocked_at_first_damage).toBe(true);
    expect(dc.gaps.some((g: any) => g.topic === 'cast_opportunity')).toBe(true);
    expect(dc.note).toContain('4 Hz');
  });

  it('preserves uncertainty within the 1 s first-damage bucket instead of inventing a cast opportunity (Codex P1 on #502)', () => {
    // Hit at 95.8 (floored to 95) with continuous stun [95.5, 100]: player could have been stunned the entire
    // post-damage period (min: 0, max: 0.5) and spell_blocked_at_first_damage MUST stay null (not false).
    const sameBucket = makeTrace({
      controls: [{ stunned: [[95.5, 100.0]] }, {}, {}, {}, {}],
      damage: [[95, 2, 0, -1, 900]],
      deaths: [[100, 0, 2, 1]],
    });
    const d1: any = runTraceTool(sameBucket, 'death_context', { hero: 'enchantress' }).deaths[0];
    expect(d1.continuous_spell_block_to_death_seconds).toBe(4.5);
    expect(d1.unblocked_seconds_from_first_damage).toEqual({ min: 0, max: 0.5 });
    expect(d1.spell_blocked_at_first_damage).toBeNull();

    // Stun sampled at 96.1 (0.1 s after the 1 s damage bucket [95, 96], within 4 Hz 0.25 s tolerance):
    // spell_blocked_at_first_damage still stays null rather than asserting false.
    const boundaryTick = makeTrace({
      controls: [{ stunned: [[96.1, 100.0]] }, {}, {}, {}, {}],
      damage: [[95, 2, 0, -1, 900]],
      deaths: [[100, 0, 2, 1]],
    });
    const d2: any = runTraceTool(boundaryTick, 'death_context', { hero: 'enchantress' }).deaths[0];
    expect(d2.unblocked_seconds_from_first_damage).toEqual({ min: 0.1, max: 1.1 });
    expect(d2.spell_blocked_at_first_damage).toBeNull();
  });

  it('computes exact unblocked gap between separate stuns and handles 0.25 s death-boundary tolerance', () => {
    const tr = makeTrace({
      controls: [
        {
          hexed: [[93.5, 95.5]],
          feared: [[97.5, 99.8]], // ends 0.2 s before death (within 0.25 s 4 Hz sample tolerance)
        },
        {}, {}, {}, {},
      ],
      damage: [[92, 2, 0, -1, 200], [98, 3, 0, -1, 700]],
      deaths: [[100, 0, 3, 1]],
    });
    const dc: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' });
    const d = dc.deaths[0];
    expect(d.spell_blocked_intervals).toEqual([
      { from_dt: -6.5, to_dt: -4.5, seconds: 2, kinds: ['hexed'] },
      { from_dt: -2.5, to_dt: -0.2, seconds: 2.3, kinds: ['feared'] },
    ]);
    expect(d.continuous_spell_block_to_death_seconds).toBe(2.3);
    // Across the 1 s damage bucket [92, 93]: from 93 -> 7.0 - 4.3 = 2.7 s min; from 92 -> 8.0 - 4.3 = 3.7 s max.
    expect(d.unblocked_seconds_from_first_damage).toEqual({ min: 2.7, max: 3.7 });
    // Hex starts at 93.5 (> 93.25), so guaranteed unblocked at first damage.
    expect(d.spell_blocked_at_first_damage).toBe(false);

    // Free for 0.6 s before death (> 0.25 s tolerance) -> continuous_spell_block_to_death_seconds is 0.
    const freeTail = makeTrace({
      controls: [{ stunned: [[96.0, 99.4]] }, {}, {}, {}, {}],
      damage: [[96, 2, 0, -1, 900]],
      deaths: [[100, 0, 2, 1]],
    });
    const dFree: any = runTraceTool(freeTail, 'death_context', { hero: 'enchantress' }).deaths[0];
    expect(dFree.continuous_spell_block_to_death_seconds).toBe(0);
    expect(dFree.unblocked_seconds_from_first_damage).toEqual({ min: 0.6, max: 0.6 });
    expect(dFree.spell_blocked_at_first_damage).toBe(true);
  });

  it('does not treat rooted, muted, out_of_game, or debuff_immune as spell-blocking controls', () => {
    const tr = makeTrace({
      controls: [
        {
          rooted: [[95.0, 100.0]],
          muted: [[96.0, 100.0]],
          out_of_game: [[90.0, 92.0]],
          debuff_immune: [[94.0, 100.0]],
        },
        {}, {}, {}, {},
      ],
      damage: [[95, 2, 0, -1, 900]],
      deaths: [[100, 0, 2, 1]],
    });
    const d: any = runTraceTool(tr, 'death_context', { hero: 'enchantress' }).deaths[0];
    expect(d.control_intervals).toEqual([
      { kind: 'rooted', blocks_spells: false, from_dt: -5, to_dt: 0, seconds: 5 },
      { kind: 'muted', blocks_spells: false, from_dt: -4, to_dt: 0, seconds: 4 },
    ]);
    expect(d.spell_blocked_intervals).toEqual([]);
    expect(d.continuous_spell_block_to_death_seconds).toBe(0);
    expect(d.unblocked_seconds_from_first_damage).toEqual({ min: 4, max: 5 });
    expect(d.spell_blocked_at_first_damage).toBe(false);
    // Backwards-compatible disable_seconds_in_window still counts rooted.
    expect(d.disable_seconds_in_window).toBe(5);
  });

  it('keeps all control-chain and cast-opportunity fields null + gaps when controls or state samples are missing (unknown is not false)', () => {
    // 1. Missing trace.controls entirely.
    const noCtrl: any = makeTrace({
      damage: [[95, 2, 0, -1, 900]],
      deaths: [[100, 0, 2, 1]],
    });
    noCtrl.controls = undefined;
    const rNoCtrl: any = runTraceTool(noCtrl, 'death_context', { hero: 'enchantress' });
    expect(rNoCtrl.deaths[0]).toMatchObject({
      disable_seconds_in_window: null,
      control_intervals: null,
      spell_blocked_intervals: null,
      continuous_spell_block_to_death_seconds: null,
      unblocked_seconds_from_first_damage: null,
      spell_blocked_at_first_damage: null,
    });
    expect(rNoCtrl.gaps).toContainEqual({ topic: 'control_intervals', reason: 'controls_missing_in_trace' });

    // 2. Missing single state sample inside [from, t] while trace.controls exists.
    const blankSample: any = makeTrace({
      controls: [{ stunned: [[96, 100]] }, {}, {}, {}, {}],
      damage: [[95, 2, 0, -1, 900]],
      deaths: [[100, 0, 2, 1]],
    });
    blankSample.states[0].hp[94] = null;
    const rBlank: any = runTraceTool(blankSample, 'death_context', { hero: 'enchantress' });
    expect(rBlank.deaths[0]).toMatchObject({
      disable_seconds_in_window: null,
      control_intervals: null,
      spell_blocked_intervals: null,
      continuous_spell_block_to_death_seconds: null,
      unblocked_seconds_from_first_damage: null,
      spell_blocked_at_first_damage: null,
    });
    expect(rBlank.gaps).toContainEqual({ topic: 'control_intervals', reason: 'hero_state_samples_incomplete_in_death_window' });

    // 3. No enemy hero damage (pure neutral death) -> damage-based cast-window fields stay null while control_intervals stay exact.
    const neutralDeath: any = makeTrace({
      extraNames: ['npc_dota_neutral_centaur_khan'],
      controls: [{ stunned: [[98, 100]] }, {}, {}, {}, {}],
      damage: [[97, 5, 0, -1, 900]],
      deaths: [[100, 0, 5, 1]],
    });
    const rNeutral: any = runTraceTool(neutralDeath, 'death_context', { hero: 'enchantress' });
    expect(rNeutral.deaths[0]).toMatchObject({
      control_intervals: [{ kind: 'stunned', blocks_spells: true, from_dt: -2, to_dt: 0, seconds: 2 }],
      spell_blocked_intervals: [{ from_dt: -2, to_dt: 0, seconds: 2, kinds: ['stunned'] }],
      continuous_spell_block_to_death_seconds: 2,
      unblocked_seconds_from_first_damage: null,
      spell_blocked_at_first_damage: null,
    });

    // 4. Prior death/revival (in-place reincarnation AND buyback) inside the death window: dead seconds are never counted as unblocked cast time.
    const afterReinc: any = makeTrace({
      dead: { enchantress: [[91, 96]] }, // dead during [91, 96), revives in place at 96 (reincarnation -> t=100 is real death #1)
      controls: [{ stunned: [[96, 100]] }, {}, {}, {}, {}],
      damage: [
        [90, 2, 0, -1, 500], // previous life damage before death at 91
        [96, 2, 0, -1, 900], // current life damage immediately on revival
      ],
      deaths: [[91, 0, 2, 1], [100, 0, 2, 2]],
    });
    const rReinc: any = runTraceTool(afterReinc, 'death_context', { hero: 'enchantress', index: 1 });
    expect(rReinc.deaths[0]).toMatchObject({
      clock: '1:40',
      continuous_spell_block_to_death_seconds: 4,
      unblocked_seconds_from_first_damage: { min: 0, max: 0 },
      spell_blocked_at_first_damage: true,
    });

    const afterBuyback: any = makeTrace({
      dead: { enchantress: [[91, 96]] },
      buybacks: [[95, 0]], // real death #1 at 91, bought back at 95, real death #2 at 100
      controls: [{ stunned: [[96, 100]] }, {}, {}, {}, {}],
      damage: [[90, 2, 0, -1, 500], [96, 2, 0, -1, 900]],
      deaths: [[91, 0, 2, 1], [100, 0, 2, 2]],
    });
    const rBuyback: any = runTraceTool(afterBuyback, 'death_context', { hero: 'enchantress', index: 2 });
    expect(rBuyback.deaths[0]).toMatchObject({
      clock: '1:40',
      continuous_spell_block_to_death_seconds: 4,
      unblocked_seconds_from_first_damage: { min: 0, max: 0 },
      spell_blocked_at_first_damage: true,
    });

    // 5. Codex P1 on #502: revival between 1 Hz samples (dead sample at 95, buyback at 95.5, post-revival enemy
    // damage at 95.8 in bucket 95, then stun [97, 100] to death at 100) MUST NOT discard bucket 95 and claim
    // `{ min: 0, max: 0 }` + `spell_blocked_at_first_damage: true` — leave first-damage metrics null + gap.
    const buybackMidSec: any = makeTrace({
      dead: { enchantress: [[91, 96]] }, // dead at 91..95 (lastDeadSec=95), alive at 96..99
      buybacks: [[95.5, 0]],
      controls: [{ stunned: [[97, 100]] }, {}, {}, {}, {}],
      damage: [
        [90, 2, 0, -1, 500], // previous life damage
        [95, 2, 0, -1, 300], // hit at 95.8 after buyback at 95.5 (same bucket as lastDeadSec=95)
        [97, 2, 0, -1, 600], // follow-up hit starting stun [97, 100]
      ],
      deaths: [[91, 0, 2, 1], [100, 0, 2, 2]],
    });
    const rMidSec: any = runTraceTool(buybackMidSec, 'death_context', { hero: 'enchantress', index: 2 });
    expect(rMidSec.deaths[0]).toMatchObject({
      clock: '1:40',
      continuous_spell_block_to_death_seconds: 3,
      unblocked_seconds_from_first_damage: null,
      spell_blocked_at_first_damage: null,
    });
    expect(rMidSec.deaths[0]).not.toHaveProperty('_respawn_damage_ambiguous');
    expect(rMidSec.gaps).toContainEqual({
      topic: 'first_damage_after_revival',
      reason: 'revival_between_1hz_samples_makes_first_current_life_damage_bucket_ambiguous',
    });

    // Also when a control overlaps `lastDeadSec` itself (cannot tell how much fell in the current life),
    // continuous_spell_block_to_death_seconds stays null rather than clipping arbitrarily at `lastDeadSec + 1`.
    const crossDeadStun: any = makeTrace({
      dead: { enchantress: [[91, 96]] },
      buybacks: [[95.5, 0]],
      controls: [{ stunned: [[95.1, 100]] }, {}, {}, {}, {}],
      damage: [[97, 2, 0, -1, 900]],
      deaths: [[91, 0, 2, 1], [100, 0, 2, 2]],
    });
    const rCrossDead: any = runTraceTool(crossDeadStun, 'death_context', { hero: 'enchantress', index: 2 });
    expect(rCrossDead.deaths[0].continuous_spell_block_to_death_seconds).toBeNull();

    // Tool description documents the new control-chain fields.
    const dcDesc = TRACE_TOOLS.find((t: any) => t.name === 'death_context')!.description;
    expect(dcDesc).toContain('control_intervals');
    expect(dcDesc).toContain('spell_blocked_intervals');
    expect(dcDesc).toContain('continuous_spell_block_to_death_seconds');
    expect(dcDesc).toContain('unblocked_seconds_from_first_damage');
    expect(dcDesc).toContain('spell_blocked_at_first_damage');
  });
});
