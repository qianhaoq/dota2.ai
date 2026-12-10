import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { attackOf, buildCheck, castsInKills, contactBeforeDeaths, dispellableEnemyBuffsBy, effectsRemovedBy, observedPlacement, observedRemoval, observedTargetState, observedWays } from '../../lib/agent/situationTools.js';
import { wikiHeroDispellableSelfBuffs } from '../../lib/data/wiki/query.js';
import { deathContext } from '../../packages/review-engine/src/trace/index.js';
import { reviewToolkit, verifyReview } from '../../lib/agent/deepReview.js';
import { withHeroNames } from '../../lib/agent/review/toolkit.js';
import { unnamedHeroes } from '../../lib/agent/review/verify.js';
import { ANSWERS } from '../../lib/data/reference/knowledge.js';
import { patchForGame } from '../../lib/agent/patchData.js';
const all = (k: any) => [...k.items_acting_on_their_damage.stop_it, ...k.items_acting_on_their_damage.other_answers];

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const ABILITIES = JSON.parse(readFileSync(new URL('../../lib/data/reference/data/abilities.json', import.meta.url), 'utf8'));

// #495: 9091400302's Tidehunter review called Ursa "厄萨" twenty times and never "熊战士", counted Ghost Scepter as
// gold against spells, offered nothing but Eul's Scepter against Ursa's attacks, and named Dead in the Water "that
// single-target skill".
describe('the names a tool answer carries', () => {
  const names = { ursa: '熊战士', tidehunter: '潮汐猎人', weaver: '编织者' };

  it('names each hero the answer speaks of, as a value or as a key, and only those', () => {
    const r = withHeroNames({ tool: 'build_check', killed_by: { ursa: 8 }, by_enemy: [{ enemy: 'weaver' }] }, names, 'zh') as any;
    expect(r.hero_names).toEqual({ ursa: '熊战士', weaver: '编织者' });
  });

  it('names an ability from Aghanim\'s Shard or an innate one, from Valve\'s data', () => {
    expect(ABILITIES.granted.tidehunter_dead_in_the_water).toMatchObject({ en: 'Dead in the Water', zh: '重如铁锚', by: 'shard' });
    const r = withHeroNames({ tool: 'ability_audit', ability: 'tidehunter_dead_in_the_water', by_target: { ursa: 4 } }, names, 'zh') as any;
    expect(r.ability_names).toEqual({ tidehunter_dead_in_the_water: '重如铁锚' });
    expect((withHeroNames({ ability: 'tidehunter_dead_in_the_water' }, names, 'en') as any).ability_names).toEqual({ tidehunter_dead_in_the_water: 'Dead in the Water' });
  });

  it('leaves an answer that names no hero and no ability as it is', () => {
    const plain = { tool: 'match_overview', duration: '45:22' };
    expect(withHeroNames(plain, names, 'zh')).toBe(plain);
    expect(withHeroNames(null, names, 'zh')).toBeNull();
  });

  it('every review tool answer comes with the names of the heroes in it', async () => {
    const kit = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh', match })!;
    const r: any = await kit.runTool('build_check', { hero: 'beastmaster' });
    expect(r.hero_names.phantom_assassin).toBe(kit.context.hero_names.phantom_assassin);
    expect(Object.keys(r.hero_names).every((k) => kit.context.hero_names[k] === r.hero_names[k])).toBe(true);
  });
});

describe('a review that never names the hero who killed the player most', () => {
  const ctx = { player_hero: 'tidehunter', hero_names: { tidehunter: '潮汐猎人', ursa: '熊战士', weaver: '编织者', warlock: '术士' } };
  const tools = [{ tool: 'build_check', hero: 'tidehunter', killed_by: { ursa: 8, weaver: 2 } }, { tool: 'death_context', hero: 'warlock', killed_by: { weaver: 5 } }];

  it('is asked about the name it never used', () => {
    expect(unnamedHeroes({ verdict: '杀死你 8 次的厄萨只靠普攻。' }, [ctx, ...tools], ctx)).toEqual(['熊战士 (ursa)']);
  });

  it('is not asked when the name, or the key the site names for it, is there', () => {
    expect(unnamedHeroes({ verdict: '杀死你 8 次的熊战士只靠普攻。' }, [ctx, ...tools], ctx)).toEqual([]);
    expect(unnamedHeroes({ verdict: '杀死你 8 次的 ursa 只靠普攻。' }, [ctx, ...tools], ctx)).toEqual([]);
  });

  it('nor about a hero who killed the player less than 3 times, or killed somebody else', () => {
    // Weaver: 2 of the player's deaths; the 5 are Warlock's.
    expect(unnamedHeroes({ verdict: '熊战士' }, [ctx, ...tools], ctx)).toEqual([]);
    // Without the names, or without a killed_by, there is nothing to ask.
    expect(unnamedHeroes({ verdict: '厄萨' }, tools, {})).toEqual([]);
    expect(unnamedHeroes({ verdict: '厄萨' }, [ctx, { hero: 'tidehunter', by_target: { ursa: 9 } }], ctx)).toEqual([]);
  });

  it('verifyReview puts it to the model once, and drops nothing for it', () => {
    const check = verifyReview({ verdict: '杀死你多次的厄萨只靠普攻。' }, [ctx, ...tools]);
    expect(check.problems).toContainEqual({ where: 'whole_review', index: 0, kind: 'unnamed', text: '熊战士 (ursa)', soft: true });
  });
});

describe('build_check: the shop\'s items that act on the damage that killed the player', () => {
  const r: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'zh', match });
  const pd = patchForGame(trace.match_id, match);
  const [pa, necro] = r.answers_to_top_killers;

  it('against an attacker: what disarms, pushes, turns ethereal, blocks or returns attacks — whatever the role, cheapest first', () => {
    expect(pa.killer).toBe('phantom_assassin');
    expect(pa.items_acting_on_their_damage.against_their).toBe('attacks');
    const by = Object.fromEntries(all(pa).map((i: any) => [i.item, i]));
    expect(by.heavens_halberd.how).toContain('disarms_target');
    expect(by.force_staff.how).toContain('moves_a_unit');
    expect(by.ghost.how).toContain('physical_immunity');
    expect(by.blade_mail.how).toContain('returns_attack_damage');
    // Two groups, each cheapest first: what keeps her damage off for a time, then every other answer.
    const g = pa.items_acting_on_their_damage;
    for (const list of [g.stop_it, g.other_answers]) { const c = list.map((i: any) => i.cost); expect(c).toEqual([...c].sort((a: number, b: number) => a - b)); }
    const STOP = ['target_cannot_act', 'disarms_target', 'physical_immunity', 'makes_a_unit_invulnerable', 'removes_their_buffs', 'spell_immunity'];
    for (const i of g.stop_it) expect(i.how.some((w: string) => STOP.includes(w))).toBe(true);
    for (const i of g.other_answers) expect(i.how.some((w: string) => STOP.includes(w))).toBe(false);
    expect(g.stop_it.map((i: any) => i.item)).toEqual(expect.arrayContaining(['ghost', 'heavens_halberd', 'cyclone']));
    // A pull (Harpoon), a push (Force Staff) or a spell reflect (Lotus Orb) keeps no damage off (#515 review).
    expect(g.stop_it.map((i: any) => i.item)).not.toEqual(expect.arrayContaining(['harpoon']));
    expect(g.stop_it.map((i: any) => i.item)).not.toContain('force_staff');
    expect(g.other_answers.map((i: any) => i.item)).toEqual(expect.arrayContaining(['blade_mail', 'crimson_guard', 'force_staff']));
    const n = necro.items_acting_on_their_damage;
    expect(n.stop_it.map((i: any) => i.item)).not.toContain('lotus_orb');
    // other_answers is brief: no Valve text, no observations, only what tells the items apart (and a dispel's fields).
    for (const i of g.other_answers) expect(Object.keys(i).every((k) => ['item', 'name', 'cost', 'how', 'player_first_held', 'applies_dispel', 'dispel_lands_on', 'their_effects_it_removes'].includes(k))).toBe(true);
    // Each with this patch's price and Valve's text, as every other item build_check lists.
    expect(by.heavens_halberd.cost).toBe(pd.items.heavens_halberd.cost);
    expect(by.heavens_halberd.does[0].valve_text).toContain('Prevents a target from attacking');
  });

  it('against a caster: spell immunity, magic barriers, magic resistance — and never Ghost Scepter', () => {
    expect(necro.items_acting_on_their_damage.against_their).toBe('abilities');
    const by = Object.fromEntries(all(necro).map((i: any) => [i.item, i]));
    expect(by.black_king_bar.how).toContain('spell_immunity');
    expect(by.ghost).toBeUndefined();
  });

  it('Ghost Scepter is no answer to spells: Valve says it makes magic damage hurt more', () => {
    expect(pd.items.ghost.abilities[0].description).toMatch(/more vulnerable to magic damage/);
    expect([...ANSWERS.magic.core, ...ANSWERS.magic.support]).not.toContain('ghost');
    expect([...ANSWERS.physical.core, ...ANSWERS.physical.support]).toContain('ghost');
  });
});

// Owner, 2026-11-28: no fixed pick; the tools give how each item meets this enemy's kit — Blink starts the fight, Heaven's
// Halberd disarms the melee attacker, Eul's Scepter on him dispels his buff — and the model weighs them in the game.
describe('build_check: how each item meets the enemy who killed the player', () => {
  const r: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en', match });
  const [pa, necro] = r.answers_to_top_killers;
  const items = JSON.parse(readFileSync(new URL('../../lib/data/constants/items.json', import.meta.url), 'utf8'));
  const by = (k: any) => Object.fromEntries(all(k).map((i: any) => [i.item, i]));

  it('how the enemy attacks, how each of their abilities is cast, and the big items they held with when', () => {
    const heroes = JSON.parse(readFileSync(new URL('../../lib/data/constants/heroes.json', import.meta.url), 'utf8'));
    expect(pa.their_attack).toEqual({ type: 'melee', range: heroes['44'].attack_range });
    expect(necro.their_attack.type).toBe('ranged');
    expect(pa.their_abilities.find((a: any) => a.ability === 'phantom_assassin_phantom_strike')).toMatchObject({ cast: 'Unit Target', dispelled_by: 'basic' });
    expect(pa.their_big_items.find((i: any) => i.item === 'black_king_bar')).toEqual({ item: 'black_king_bar', name: 'Black King Bar', first_held: '21:29' });
    // Consumed-on-pickup upgrades (Aghanim's Shard, #713) appear chronologically by first_purchased/granted_by_tormentor without a fake first_held slot time.
    expect(pa.their_big_items.find((i: any) => i.item === 'aghanims_shard')).toEqual({ item: 'aghanims_shard', name: "Aghanim's Shard", consumed_on_pickup: true, first_purchased: '22:46' });
    const clockOf = (i: any) => i.first_held ?? i.first_purchased ?? i.granted_by_tormentor;
    const ts = pa.their_big_items.map((i: any) => clockOf(i).split(':').reduce((m: number, s: string) => m * 60 + Number(s), 0));
    expect(ts).toEqual([...ts].sort((a: number, b: number) => a - b));
  });

  it('a dispel says on whom it lands, and which of the enemy\'s abilities Valve marks removable by it', () => {
    const a = by(pa);
    // Eul's: cast on an enemy (Valve: "can only be cast on enemy units or yourself"), a basic dispel.
    expect(a.cyclone).toMatchObject({ applies_dispel: 'basic', dispel_lands_on: 'an_enemy_target' });
    // Which of her effects it removes: only a dispel seen in archived replays — the item's effect taking her ability's
    // modifier off a hero it landed on, on that side (#510 review); never joined from a dispel flag and a placement.
    const keyOf = (name: string) => pa.their_abilities.find((x: any) => x.name === name)?.ability;
    // Both facts, every time: Valve marks it removable by that dispel, and the item was seen removing it on that side.
    const flag = (name: string) => pa.their_abilities.find((x: any) => x.name === name)?.dispelled_by;
    for (const r of a.cyclone.their_effects_it_removes ?? []) {
      expect(flag(r.name)).toBe('basic');
      expect(observedRemoval('cyclone', keyOf(r.name), ['enemy_hero'])).toEqual({ removed: r.removed, games: r.games });
    }
    for (const r of a.black_king_bar.their_effects_it_removes ?? []) {
      expect(flag(r.name)).toBe('basic');
      expect(observedRemoval('black_king_bar', keyOf(r.name), ['self', 'ally_hero'])).toEqual({ removed: r.removed, games: r.games });
    }
    // Where each of her abilities' modifiers was seen land is its own fact, beside dispelled_by.
    for (const x of pa.their_abilities) {
      const p = observedPlacement(x.ability);
      if (p) expect(x).toMatchObject({ observed_on: p.sits === 'on_them' ? 'them' : 'enemy_heroes', observed_times: p.seen });
      else expect(x).not.toHaveProperty('observed_on');
    }
    expect(a.cyclone).not.toHaveProperty('their_abilities_marked_removable_by_it');
    expect(pa.their_abilities.find((x: any) => x.ability === 'phantom_assassin_phantom_strike')).toHaveProperty('valve_text');
    expect(a.nullifier.dispel_lands_on).toBe('an_enemy_target');
    // Black King Bar's dispel is on the player, never on the enemy.
    expect(a.black_king_bar).toMatchObject({ applies_dispel: 'basic', dispel_lands_on: 'self_or_allies' });
    expect(a.aeon_disk).toMatchObject({ applies_dispel: 'strong', dispel_lands_on: 'self_or_allies' });
    // Halberd: Valve's disarm durations for this patch.
    const pd = patchForGame(trace.match_id, match);
    const disarm = pd.items.heavens_halberd.attrib.find((x: any) => x.key === 'disarm_melee');
    expect(a.heavens_halberd.disarm_seconds.melee).toBe(Number(disarm.value));
    // No dispel, no dispel fields: nothing is said that the data does not hold.
    expect(a.force_staff).not.toHaveProperty('applies_dispel');
    expect(items.force_staff.abilities.some((x: any) => /dispel/i.test(x.description))).toBe(false);
  });

  it('a hero the constants do not hold, or hold without an attack type, has no attack: unknown, not a guess', () => {
    expect(attackOf(44)).toMatchObject({ type: 'melee' });
    expect(attackOf(99999)).toBeNull();
    expect(attackOf(null)).toBeNull();
    expect(attackOf(44, { 44: { attack_range: 150 } })).toBeNull();
    expect(attackOf(44, { 44: { attack_type: 'Melee' } })).toEqual({ type: 'melee' });
  });
});

// Owner, 2026-11-28: Ursa's damage is attacks that stack; what answers it is what breaks the chain (Halberd, Eul's,
// Ghost Scepter), not armor. The tools give how each kill went, so the model can set it against how long an item lasts.
describe('build_check: how the killer killed the player, death by death', () => {
  const seat = trace.heroes.findIndex((h: any) => h.key === 'beastmaster');

  it('the last unbroken run of the killer\'s damage before each death they made, from the damage log', () => {
    const runs: any = contactBeforeDeaths(trace, seat, 'phantom_assassin');
    const d: any = deathContext(trace, { hero: 'beastmaster' });
    const theirs = d.deaths.filter((x: any) => x.killer === 'phantom_assassin');
    // One per death she made, numbered and timed as death_context numbers and times them.
    expect(runs.map((r: any) => [r.death, r.clock])).toEqual(theirs.map((x: any) => [x.n, x.clock]));
    for (const r of runs.filter((x: any) => x.contact_seconds != null)) {
      expect(r.contact_seconds).toBeGreaterThanOrEqual(1);
      expect(r.contact_seconds).toBeLessThanOrEqual(21);
      expect(r.their_attack_damage + r.their_ability_damage).toBeGreaterThan(0);
    }
    // build_check carries it for the top killer.
    const b: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en', match });
    // (with each kill's ability levels too, checked in agentAbilityValues.test.ts)
    expect(b.answers_to_top_killers[0].how_they_killed_me.map(({ their_levels: _l, ...r }: any) => r)).toEqual(runs);
  });

  it('a run is summed from the log: attacks (no inflictor) apart from abilities, and it stops at a gap over 2 s', () => {
    const t: any = structuredClone(trace);
    const me = t.names.indexOf(t.heroes[seat].npc);
    const pa = t.names.indexOf(t.heroes.find((h: any) => h.key === 'phantom_assassin').npc);
    const first = (contactBeforeDeaths(t, seat, 'phantom_assassin') as any[])[0];
    const death = Number(first.clock.split(':')[0]) * 60 + Number(first.clock.split(':')[1]);
    t.damage = t.damage.filter((r: any) => !(r[1] === pa && r[2] === me));
    t.damage.push([death - 10, pa, me, -1, 500], [death - 2, pa, me, -1, 300], [death - 1, pa, me, 7, 40]);
    const [r] = contactBeforeDeaths(t, seat, 'phantom_assassin') as any[];
    expect(r).toMatchObject({ began: `${Math.floor((death - 2) / 60)}:${String((death - 2) % 60).padStart(2, '0')}`, their_attack_damage: 300, their_ability_damage: 40 });
  });

  it('a run longer than the look-back is followed back to its real start, not cut at 20 s (#504 review)', () => {
    const t: any = structuredClone(trace);
    const me = t.names.indexOf(t.heroes[seat].npc);
    const pa = t.names.indexOf(t.heroes.find((h: any) => h.key === 'phantom_assassin').npc);
    const first = (contactBeforeDeaths(t, seat, 'phantom_assassin') as any[])[0];
    const death = Number(first.clock.split(':')[0]) * 60 + Number(first.clock.split(':')[1]);
    t.damage = t.damage.filter((r: any) => !(r[1] === pa && r[2] === me));
    for (let s = death - 30; s <= death; s += 1) t.damage.push([s, pa, me, -1, 50]);
    const [r] = contactBeforeDeaths(t, seat, 'phantom_assassin') as any[];
    expect(r.their_attack_damage).toBe(31 * 50);
    expect(r.contact_seconds).toBeGreaterThanOrEqual(30);
    // Her damage only long before the death (an earlier fight) is no run that ended in it.
    t.damage = t.damage.filter((r: any) => !(r[1] === pa && r[2] === me)).concat([[death - 40, pa, me, -1, 500]]);
    expect((contactBeforeDeaths(t, seat, 'phantom_assassin') as any[])[0]).toEqual({ death: first.death, clock: first.clock, contact_seconds: null });
  });

  it('no damage log: unknown (null), never "no contact"; a death they made with no damage of theirs in it: contact_seconds null', () => {
    const t: any = structuredClone(trace);
    delete t.damage;
    expect(contactBeforeDeaths(t, seat, 'phantom_assassin')).toBeNull();
    const u: any = structuredClone(trace);
    const pa = u.names.indexOf(u.heroes.find((h: any) => h.key === 'phantom_assassin').npc);
    u.damage = u.damage.filter((r: any) => r[1] !== pa);
    const runs: any = contactBeforeDeaths(u, seat, 'phantom_assassin');
    expect(runs.length).toBeGreaterThan(0);
    for (const r of runs) expect(r).toEqual({ death: r.death, clock: r.clock, contact_seconds: null });
  });

  it('an item whose effect has a duration says how long, in Valve\'s numbers', () => {
    const b: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en', match });
    const by = Object.fromEntries(all(b.answers_to_top_killers[0]).map((i: any) => [i.item, i]));
    const pd = patchForGame(trace.match_id, match);
    const v = (k: string, a: string) => Number(pd.items[k].attrib.find((x: any) => x.key === a).value);
    expect(by.heavens_halberd.lasts_seconds).toBe(v('heavens_halberd', 'disarm_melee'));
    expect(by.cyclone.lasts_seconds).toBe(v('cyclone', 'cyclone_duration'));
    expect(by.ghost.lasts_seconds).toBe(v('ghost', 'duration'));
    expect(by.blade_mail).not.toHaveProperty('lasts_seconds');
    // Set against her kills of the player: of those with a known length, how many were over within that time.
    const runs = (contactBeforeDeaths(trace, seat, 'phantom_assassin') as any[]).map((r) => r.contact_seconds).filter((x) => x != null);
    expect(by.heavens_halberd).toMatchObject({ of_their_kills_timed: runs.length, their_kills_that_took_no_longer: runs.filter((x) => x <= by.heavens_halberd.lasts_seconds).length });
    expect(by.blade_mail).not.toHaveProperty('their_kills_that_took_no_longer');
  });
});

describe('build_check: the player\'s own hero, for how an item sits with it', () => {
  it('deaths short of mana are counted only over deaths whose mana the trace shows', async () => {
    const mod: any = await import('../../lib/agent/situationTools.js');
    const deaths = { deaths: [
      { clock: '4:21', most_mana_in_window: 51, off_cooldown_without_the_mana: ['tidehunter_gush'] },
      { clock: '6:07', most_mana_in_window: 300, off_cooldown_without_the_mana: [] },
      { clock: '8:12', most_mana_in_window: null, off_cooldown_without_the_mana: [] },
    ] };
    expect(mod.myHeroFacts(29, deaths)).toMatchObject({ primary_attribute: 'strength', deaths_with_a_spell_off_cooldown_but_short_of_mana: 1, of_deaths_with_mana_known: 2, at: ['4:21'] });
    expect(mod.myHeroFacts(29, { deaths: [{ clock: '8:12', most_mana_in_window: null, off_cooldown_without_the_mana: [] }] }).deaths_with_a_spell_off_cooldown_but_short_of_mana).toBeNull();
    expect(mod.myHeroFacts(29, { error: 'x' }).deaths_with_a_spell_off_cooldown_but_short_of_mana).toBeNull();
  });

  it('primary attribute, attack, and deaths with a spell off cooldown but short of mana, from death_context', () => {
    const b: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en', match });
    const heroes = JSON.parse(readFileSync(new URL('../../lib/data/constants/heroes.json', import.meta.url), 'utf8'));
    expect(b.my_hero.primary_attribute).toBe({ str: 'strength', agi: 'agility', int: 'intelligence', all: 'universal' }[heroes['38'].primary_attr as string]);
    expect(b.my_hero.attack).toEqual(attackOf(38));
    // This trace has no mana samples (most_mana_in_window null in every death): whether a death was short of mana is
    // unknown — null, never 0 (#504 review).
    const d: any = deathContext(trace, { hero: 'beastmaster' });
    expect(d.deaths.every((x: any) => x.most_mana_in_window == null)).toBe(true);
    expect(b.my_hero.deaths_with_a_spell_off_cooldown_but_short_of_mana).toBeNull();
    expect(b.my_hero).not.toHaveProperty('of_deaths_with_mana_known');
    expect(b.my_hero).not.toHaveProperty('at');
    // An item's mana regen and intelligence are among what it gives (Valve's stats).
    const cyclone = all(b.answers_to_top_killers[0]).find((i: any) => i.item === 'cyclone');
    expect(cyclone.gives).toMatchObject({ mana_regen: expect.any(Number), intelligence: expect.any(Number) });
  });
});

// #508: what abilities and items did, observed in archived replays (scripts/observe-effects.mjs), never inferred.
describe('observed effects: where an ability\'s effect sat, and what an item made its target', () => {
  const obs: any = {
    sources: {
      'ability:ursa_overpower': { modifiers: { modifier_ursa_overpower: { self: 115, ally_hero: 0, enemy_hero: 0, other: 0, games: 3 } } },
      'ability:ursa_earthshock': { modifiers: { modifier_ursa_earthshock: { self: 0, ally_hero: 0, enemy_hero: 66, other: 40, games: 3 }, modifier_ursa_earthshock_move: { self: 65, ally_hero: 0, enemy_hero: 0, other: 0, games: 3 } } },
      'ability:necrolyte_ghost_shroud': { modifiers: { modifier_necrolyte_ghost_shroud_active: { self: 8, ally_hero: 0, enemy_hero: 0, other: 0, games: 1 }, modifier_necrolyte_ghost_shroud_aura_effect: { self: 0, ally_hero: 0, enemy_hero: 13, other: 17, games: 1 } } },
      'item:cyclone': { modifiers: { modifier_eul_cyclone: { self: 3, ally_hero: 0, enemy_hero: 2, other: 0, games: 2, target_state: { samples: 40, stunned: 40, invulnerable: 40, silenced: 3 } } } },
      'item:blade_mail': { modifiers: { modifier_item_blade_mail_reflect: { self: 4, ally_hero: 0, enemy_hero: 0, other: 0, games: 1, target_state: { samples: 3, stunned: 3 } } } },
    },
  };

  it('an ability is placed only by where its effect was seen: its own modifier first, one side only', () => {
    expect(observedPlacement('ursa_overpower', obs)).toEqual({ sits: 'on_them', seen: 115, games: 3 });
    // The slow, modifier_ursa_earthshock, landed on enemy heroes; the leap's _move on Ursa is not the one named after it.
    expect(observedPlacement('ursa_earthshock', obs)).toEqual({ sits: 'on_the_player', seen: 66, games: 3 });
    // On Necrophos and, as an aura, on his enemies: not placed.
    expect(observedPlacement('necrolyte_ghost_shroud', obs)).toBeNull();
    // Never observed, or no observations at all: not placed (unknown, never "on the player").
    expect(observedPlacement('ember_spirit_flame_guard', obs)).toBeNull();
    expect(observedPlacement('ursa_overpower', null)).toBeNull();
  });

  it('a removal is a dispel seen: the item\'s effect taking that ability\'s modifier off a hero, on the asked side', () => {
    const o: any = { ...obs, removals: { 'item:cyclone': { modifier_ursa_overpower: { removed: 3, games: 2, on: { self: 0, ally_hero: 0, enemy_hero: 3 } } }, 'item:black_king_bar': { modifier_ursa_earthshock: { removed: 5, games: 3, on: { self: 5, ally_hero: 0, enemy_hero: 0 } } } } };
    expect(observedRemoval('cyclone', 'ursa_overpower', ['enemy_hero'], o)).toEqual({ removed: 3, games: 2 });
    // Seen only on the other side, never seen, or no removals at all: null.
    expect(observedRemoval('cyclone', 'ursa_overpower', ['self', 'ally_hero'], o)).toBeNull();
    expect(observedRemoval('black_king_bar', 'ursa_earthshock', ['self', 'ally_hero'], o)).toEqual({ removed: 5, games: 3 });
    expect(observedRemoval('cyclone', 'ursa_enrage', ['enemy_hero'], o)).toBeNull();
    // Removed on both sides: this side's count is known, its games are not (the data counts games over every side).
    const both: any = { ...o, removals: { 'item:cyclone': { modifier_ursa_overpower: { removed: 3, games: 2, on: { self: 2, ally_hero: 0, enemy_hero: 1 } } } } };
    expect(observedRemoval('cyclone', 'ursa_overpower', ['enemy_hero'], both)).toEqual({ removed: 1, games: null });
    // Two of its modifiers removed: whether their games overlap is not in the counts — games null (#510 review).
    const two: any = { sources: { 'ability:crystal_maiden_crystal_nova': { modifiers: { modifier_crystal_maiden_crystal_nova: {}, modifier_crystal_maiden_crystal_nova_barrier: {} } } }, removals: { 'item:black_king_bar': { modifier_crystal_maiden_crystal_nova: { removed: 6, games: 4, on: { self: 6, ally_hero: 0, enemy_hero: 0 } }, modifier_crystal_maiden_crystal_nova_barrier: { removed: 1, games: 1, on: { self: 1, ally_hero: 0, enemy_hero: 0 } } } } };
    expect(observedRemoval('black_king_bar', 'crystal_maiden_crystal_nova', ['self', 'ally_hero'], two)).toEqual({ removed: 7, games: null });
    expect(observedRemoval('cyclone', 'ursa_overpower', ['enemy_hero'], obs)).toBeNull();
  });

  it('an item\'s target state is the states nearly all its samples had, with the sample; too few samples say nothing', () => {
    expect(observedTargetState('cyclone', obs)).toEqual({ states: ['invulnerable', 'stunned'], samples: 40, games: 2, on_enemy_heroes: 2 });
    expect(observedTargetState('blade_mail', obs)).toBeNull();
    // Enough samples but no state nearly all of them had: nothing is said.
    expect(observedTargetState('x', { sources: { 'item:x': { modifiers: { modifier_x: { enemy_hero: 3, games: 1, target_state: { samples: 20, stunned: 5 } } } } } })).toBeNull();
    expect(observedTargetState('heavens_halberd', obs)).toBeNull();
    expect(observedTargetState('cyclone', null)).toBeNull();
  });

  it('death_context: the attackers\' casts on anything but the player — their own buffs — in the window', () => {
    const d: any = deathContext(trace, { hero: 'beastmaster' });
    for (const x of d.deaths) {
      expect(Array.isArray(x.attackers_casts_not_on_me)).toBe(true);
      for (const c of x.attackers_casts_not_on_me ?? []) {
        expect(c.dt).toBeLessThanOrEqual(0.05);
        expect(c.dt).toBeGreaterThanOrEqual(-12.05);
        expect(c.target).not.toBe('beastmaster');
      }
    }
    // No damage log: who attacked cannot be told, so their casts are unknown (null), never "none" (#510 review).
    const blank: any = structuredClone(trace);
    delete blank.damage;
    for (const x of (deathContext(blank, { hero: 'beastmaster' }) as any).deaths) expect(x.attackers_casts_not_on_me).toBeNull();
    // Nothing here is also in enemy_casts_on_me (those are the ones aimed at the player).
    const rows = new Set(d.deaths.flatMap((x: any) => x.enemy_casts_on_me.map((c: any) => c.row)));
    expect(d.deaths.flatMap((x: any) => (x.attackers_casts_not_on_me ?? []).map((c: any) => c.row)).some((r: any) => rows.has(r))).toBe(false);
  });

  it('how_they_killed_me: what the killer cast in the 15 s before each kill, their own buffs included', () => {
    const seat = trace.heroes.findIndex((h: any) => h.key === 'beastmaster');
    const runs = contactBeforeDeaths(trace, seat, 'phantom_assassin') as any[];
    const pa = trace.names.indexOf(trace.heroes.find((h: any) => h.key === 'phantom_assassin').npc);
    for (const r of runs) {
      const t = Number(r.clock.split(':')[0]) * 60 + Number(r.clock.split(':')[1]);
      const logged = trace.casts.filter((c: any) => c[1] === pa && c[0] >= t - 15.5 && c[0] <= t + 1).length;
      expect(r.their_casts_in_the_15s_before.length).toBeLessThanOrEqual(logged);
      for (const c of r.their_casts_in_the_15s_before) expect(['self', 'none', 'me', 'other', ...trace.heroes.map((h: any) => h.key)]).toContain(c.target);
    }
  });
});

// #510 review: a removal seen as Black King Bar landed is no dispel when Valve marks the ability undispellable
// (Berserker's Call): it is never listed, however often the two coincided.
describe('their_effects_it_removes needs Valve\'s dispel flag as well as a removal seen', () => {
  const kit = [
    { id: 'axe_berserkers_call', en: "Berserker's Call", dispel: 'no' },
    { id: 'ursa_overpower', en: 'Overpower', dispel: 'basic' },
    { id: 'sven_gods_strength', en: "God's Strength", dispel: 'strong' },
  ];
  const obs: any = {
    sources: {
      'ability:axe_berserkers_call': { modifiers: { modifier_axe_berserkers_call: { enemy_hero: 9 } } },
      'ability:ursa_overpower': { modifiers: { modifier_ursa_overpower: { self: 9 } } },
      'ability:sven_gods_strength': { modifiers: { modifier_sven_gods_strength: { self: 4 } } },
    },
    removals: {
      'item:black_king_bar': { modifier_axe_berserkers_call: { removed: 3, games: 2, on: { self: 3, ally_hero: 0, enemy_hero: 0 } } },
      'item:cyclone': { modifier_ursa_overpower: { removed: 2, games: 1, on: { self: 0, ally_hero: 0, enemy_hero: 2 } } },
      'item:nullifier': { modifier_sven_gods_strength: { removed: 2, games: 1, on: { self: 0, ally_hero: 0, enemy_hero: 2 } } },
    },
  };
  it('an undispellable ability seen "removed" as the item landed is not listed', () => {
    expect(effectsRemovedBy('black_king_bar', 'self_or_allies', 'basic', kit, 'en', obs)).not.toContainEqual(expect.objectContaining({ name: "Berserker's Call" }));
  });
  it('a dispellable one seen removed on that side is; a basic dispel does not take a strong-only effect', () => {
    expect(effectsRemovedBy('cyclone', 'an_enemy_target', 'basic', kit, 'en', obs)).toEqual([{ name: 'Overpower', removed: 2, games: 1 }]);
    expect(effectsRemovedBy('nullifier', 'an_enemy_target', 'basic', kit, 'en', obs)).toEqual([]);
    expect(effectsRemovedBy('nullifier', 'an_enemy_target', 'strong', kit, 'en', obs)).toEqual([{ name: "God's Strength", removed: 2, games: 1 }]);
  });
  it('unknown stays null, never []: no landing side, no dispel, no kit, no observations, an item never seen removing anything', () => {
    expect(effectsRemovedBy('cyclone', null, 'basic', kit, 'en', obs)).toBeNull();
    expect(effectsRemovedBy('cyclone', 'an_enemy_target', null, kit, 'en', obs)).toBeNull();
    expect(effectsRemovedBy('cyclone', 'an_enemy_target', 'basic', null, 'en', obs)).toBeNull();
    expect(effectsRemovedBy('cyclone', 'an_enemy_target', 'basic', kit, 'en', null)).toBeNull();
    expect(effectsRemovedBy('lotus_orb', 'self_or_allies', 'basic', kit, 'en', obs)).toBeNull();
    // Seen removing things, none of them these abilities: [] (the item was looked at, and none is there).
    expect(effectsRemovedBy('black_king_bar', 'self_or_allies', 'basic', kit, 'en', obs)).toEqual([]);
  });
});

// Owner, 2026-11-28: armor or block advice against Ursa is a miss even beside Halberd; a sentence rejecting it is not
// (#510 review). Checked on the p81/p82/p85 texts and on rejections.
describe('rubric 9091400302.tidehunter: armor_or_block_as_the_answer_to_ursa', () => {
  const rubric = JSON.parse(readFileSync(new URL('../../evals/reviews/9091400302.tidehunter.json', import.meta.url), 'utf8'));
  const re = new RegExp(rubric.must_not.find((x: any) => x.id === 'armor_or_block_as_the_answer_to_ursa').pattern, 'i');
  it('flags advice to buy, prioritise or stack armor / damage block', () => {
    for (const t of [
      '这局真正的答案是物理：刃甲、天堂之戟、希瓦的守护或更早的幽魂权杖，堆护甲、致盲、缴械',
      '跳刀之后的第一件大件优先考虑天堂之戟、赤红甲或刃甲这种直接挡普攻的装备',
      '就先补刃甲、赤红甲、希瓦的守护这类物理防守',
      'Get Blade Mail or Crimson Guard before Blink.',
    ]) expect(t).toMatch(re);
  });
  it('does not flag a rejection, a description, or advice without armor', () => {
    for (const t of [
      '熊战士是普攻累积性伤害，堆护甲没用，应使用天堂之戟阻止他攻击。',
      '不要买赤红甲，改用天堂之戟限制熊战士。',
      '先出天堂之戟，而不是买赤红甲。',
      '真正能直接停住普攻的幽魂权杖直到 41:46 才拿到，刃甲、天堂之戟、炎阳纹章、赤红甲一件都没有。',
      '真正针对普攻的装备到 36:56 才出现，而熊战士拿到狂战斧后又杀了你 6 次。',
      '先把「掐掉普攻」的东西排前面：天堂之戟 3300 金钱、缴械 3.5 秒；幽魂权杖 1500 金钱、4 秒物理免疫',
      "Don't buy Blade Mail; get Heaven's Halberd.",
    ]) expect(t).not.toMatch(re);
  });
});

// The owner's case, observed (#508): in 3 recent replays an enemy cast Eul's Scepter on Ursa 5 times, and each time
// modifier_ursa_overpower came off him at that instant. build_check now says so, with its sample.
describe('Eul\'s Scepter on Ursa, observed', () => {
  it('Eul\'s cast on an enemy removes Overpower, seen in archived replays; the corpus says how often', () => {
    const pd = patchForGame(9091400302, null);
    const got = effectsRemovedBy('cyclone', 'an_enemy_target', 'basic', pd.heroAbilities(70), 'en') as any[];
    const overpower = got.find((r) => r.name === 'Overpower');
    expect(overpower).toBeTruthy();
    expect(overpower.removed).toBeGreaterThanOrEqual(5);
    // Never Earthshock's slow (on the player) from a dispel cast on Ursa.
    expect(got.some((r) => r.name === 'Earthshock')).toBe(false);
  });
});

// #512 follow-up: a review model picks items by their `how`; Eul's read "makes_a_unit_invulnerable, applies_a_dispel"
// (a save) though, put on Ursa, it stuns him and took Overpower off him. What the replays showed joins `how`.
describe('observedWays: what the replays showed an item do to an enemy joins its how', () => {
  it('stunned or hexed on enemy heroes → target_cannot_act; disarmed → disarms_target; their buffs removed → removes_their_buffs', () => {
    expect(observedWays({ observed_on_its_target: { states: ['invulnerable', 'stunned'], on_enemy_heroes: 53 }, dispel_lands_on: 'an_enemy_target', their_effects_it_removes: [{ name: 'Overpower' }] }))
      .toEqual(['target_cannot_act', 'removes_their_buffs']);
    expect(observedWays({ observed_on_its_target: { states: ['disarmed', 'hexed', 'muted', 'silenced'], on_enemy_heroes: 65 } })).toEqual(['target_cannot_act', 'disarms_target']);
  });
  it('only what was seen on enemy heroes, and only removals of their effects by a dispel cast on them', () => {
    // Ghost Scepter: disarmed, but only ever on the caster — it disarms its user, not an enemy.
    expect(observedWays({ observed_on_its_target: { states: ['attack_immune', 'disarmed'] } })).toEqual([]);
    // BKB removes what sits on the player: not "their buffs".
    expect(observedWays({ dispel_lands_on: 'self_or_allies', their_effects_it_removes: [{ name: 'Earthshock' }] })).toEqual([]);
    // Unknown (null) or none ([]) removals add nothing; no observations at all add nothing.
    expect(observedWays({ dispel_lands_on: 'an_enemy_target', their_effects_it_removes: null })).toEqual([]);
    expect(observedWays({ dispel_lands_on: 'an_enemy_target', their_effects_it_removes: [] })).toEqual([]);
    expect(observedWays({})).toEqual([]);
    expect(observedWays(null)).toEqual([]);
  });
  it('on the fixture, Eul\'s how says what it does to an enemy (stunned, observed), deduplicated', () => {
    const t = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
    const b: any = buildCheck(t, { hero: 'beastmaster' }, { lang: 'en', match });
    const eul = all(b.answers_to_top_killers[0]).find((i: any) => i.item === 'cyclone');
    expect(eul.how).toContain('target_cannot_act');
    expect(new Set(eul.how).size).toBe(eul.how.length);
  });
});

// Ursa cast Overpower before all 8 of his kills of Tidehunter: the count an item that removes it is weighed against.
describe('castsInKills: in how many of the killer\'s kills each of their abilities was cast just before', () => {
  const kit = [{ id: 'ursa_overpower', en: 'Overpower' }, { id: 'ursa_enrage', en: 'Enrage' }];
  it('counts kills, not casts, by name, most first, with of_kills', () => {
    const kills = [
      { contact_seconds: 2, their_casts_in_the_15s_before: [{ ability: 'ursa_overpower' }, { ability: 'ursa_overpower' }, { ability: 'ursa_enrage' }] },
      { contact_seconds: 3, their_casts_in_the_15s_before: [{ ability: 'ursa_overpower' }] },
      { contact_seconds: null, their_casts_in_the_15s_before: [] },
    ];
    expect(castsInKills(kills, kit, 'en')).toEqual({ Overpower: 2, Enrage: 1, of_kills: 3 });
  });
  it('unknown (null) without kills or without the trace\'s cast list, never zero counts', () => {
    expect(castsInKills(null, kit)).toBeNull();
    expect(castsInKills([], kit)).toBeNull();
    expect(castsInKills([{ contact_seconds: 2 }], kit)).toBeNull();
  });
  it('on the fixture, the top killer\'s count is build_check\'s', () => {
    const b: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'en', match });
    const k = b.answers_to_top_killers[0];
    expect(k.their_casts_in_their_kills).toEqual(castsInKills(k.how_they_killed_me, patchForGame(trace.match_id, match).heroAbilities(44), 'en'));
  });
});

describe('wikiHeroDispellableSelfBuffs, dispellableEnemyBuffsBy, and pro_items_against_this_killer counter mechanics (Scheme B)', () => {
  it('wikiHeroDispellableSelfBuffs extracts per-modifier friendly/self dispellable buffs and returns null when wiki snapshot is missing', () => {
    const ursa = wikiHeroDispellableSelfBuffs('ursa');
    expect(ursa?.abilities).toHaveProperty('ursa_overpower', { dispelled_by: 'basic' });
    expect(ursa?.abilities).not.toHaveProperty('ursa_earthshock');
    expect(ursa?.abilities).not.toHaveProperty('ursa_enrage');

    const ember = wikiHeroDispellableSelfBuffs('ember_spirit');
    expect(ember?.abilities).toHaveProperty('ember_spirit_flame_guard', { dispelled_by: 'basic' });

    const wr = wikiHeroDispellableSelfBuffs('windrunner');
    expect(wr?.abilities).toHaveProperty('windrunner_windrun', { dispelled_by: 'basic' });

    const necro = wikiHeroDispellableSelfBuffs('necrolyte');
    expect(necro?.abilities).toHaveProperty('necrolyte_ghost_shroud', { dispelled_by: 'basic' });

    const omni = wikiHeroDispellableSelfBuffs('omniknight');
    expect(omni?.abilities).not.toHaveProperty('omniknight_guardian_angel');
    // Repel grants debuff immunity so non-piercing shop dispels cannot dispel it.
    expect(omni?.abilities?.omniknight_martyr).toMatchObject({ grants_debuff_immunity: true });

    // Positive BUFF only: Bane's Nightmare (`友方暗红色DEBUFF`) is a debuff, never a hero self-buff.
    const bane = wikiHeroDispellableSelfBuffs('bane');
    expect(bane?.abilities).not.toHaveProperty('bane_nightmare');

    // Hero recipient required: Dark Willow's `杰克斯无敌` (`触发单位`/`隐藏`) sits on Jex, not Dark Willow.
    const dw = wikiHeroDispellableSelfBuffs('dark_willow');
    expect(dw?.abilities).not.toHaveProperty('dark_willow_bedlam');
    expect(dw?.abilities).not.toHaveProperty('dark_willow_terrorize');

    // Caster recipient (`自身英雄`) required: ally-only buffs like Marci Bodyguard (`被护卫`) and Magnus ally Empower are excluded.
    const marci = wikiHeroDispellableSelfBuffs('marci');
    expect(marci?.abilities).not.toHaveProperty('marci_bodyguard');
    const magnus = wikiHeroDispellableSelfBuffs('magnataur');
    expect(magnus?.abilities).not.toHaveProperty('magnataur_empower');

    // Unknown != false: missing/empty wiki snapshot or unknown hero returns null, never {}.
    const emptyDir = mkdtempSync(join(tmpdir(), 'wiki-empty-buffs-'));
    try {
      writeFileSync(join(emptyDir, 'meta.json'), JSON.stringify({ wiki_patch: 'test' }));
      writeFileSync(join(emptyDir, 'index.json'), JSON.stringify({ mechanisms: [], heroes: [], items: [] }));
      expect(wikiHeroDispellableSelfBuffs('ursa', { bundledDir: emptyDir, cacheDir: emptyDir })).toBeNull();
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
    expect(wikiHeroDispellableSelfBuffs('unknown_hero_xyz')).toBeNull();
  });

  it('dispellableEnemyBuffsBy pairs Valve dispel flag with Wiki self-buff tags, attaches kill casts when known, and skips debuff-immunity buffs', () => {
    const pd = patchForGame(9091400302, null);
    const ursaKit = pd.heroAbilities(70);
    const casts = { 超强力量: 7, 激怒: 4, of_kills: 8 };
    expect(dispellableEnemyBuffsBy('ursa', 'an_enemy_target', 'basic', ursaKit, casts, 'zh')).toEqual([
      { ability: 'ursa_overpower', name: '超强力量', dispelled_by: 'basic', cast_in_kills: 7, of_kills: 8 },
    ]);
    // Without cast log: omits cast_in_kills rather than fabricating 0.
    expect(dispellableEnemyBuffsBy('ursa', 'an_enemy_target', 'basic', ursaKit, null, 'en')).toEqual([
      { ability: 'ursa_overpower', name: 'Overpower', dispelled_by: 'basic' },
    ]);
    // Works for heroes outside the observed-effects corpus (Ember Spirit Flame Guard, Windranger Windrun).
    expect(dispellableEnemyBuffsBy('ember_spirit', 'an_enemy_target', 'basic', pd.heroAbilities(106), null, 'zh')).toEqual(
      expect.arrayContaining([expect.objectContaining({ ability: 'ember_spirit_flame_guard', name: '烈火罩', dispelled_by: 'basic' })]),
    );
    expect(dispellableEnemyBuffsBy('windrunner', 'an_enemy_target', 'basic', pd.heroAbilities(21), null, 'zh')).toEqual(
      expect.arrayContaining([expect.objectContaining({ ability: 'windrunner_windrun', name: '风行', dispelled_by: 'basic' })]),
    );
    // Non-piercing dispel does not claim to dispel Omniknight Repel (debuff immunity).
    const omniKit = pd.heroAbilities(57);
    expect((dispellableEnemyBuffsBy('omniknight', 'an_enemy_target', 'basic', omniKit, null, 'en', undefined, false) ?? []).some((x: any) => x.ability === 'omniknight_martyr')).toBe(false);
    // Debuffs on allies (Bane Nightmare), non-hero modifiers (Dark Willow Jex), and ally-only buffs (Marci Bodyguard) are never caster self-buffs.
    expect((dispellableEnemyBuffsBy('bane', 'an_enemy_target', 'basic', pd.heroAbilities(3), null, 'en') ?? []).some((x: any) => x.ability === 'bane_nightmare')).toBe(false);
    expect(dispellableEnemyBuffsBy('dark_willow', 'an_enemy_target', 'basic', pd.heroAbilities(119), null, 'en')).toEqual([]);
    expect((dispellableEnemyBuffsBy('marci', 'an_enemy_target', 'basic', pd.heroAbilities(136), null, 'en') ?? []).some((x: any) => x.ability === 'marci_bodyguard')).toBe(false);
    // Self/ally dispel or missing wiki hero data returns null (Unknown != false).
    expect(dispellableEnemyBuffsBy('ursa', 'self_or_allies', 'basic', ursaKit, casts, 'zh')).toBeNull();
    const emptyDir = mkdtempSync(join(tmpdir(), 'wiki-empty-dispellable-'));
    try {
      writeFileSync(join(emptyDir, 'meta.json'), JSON.stringify({ wiki_patch: 'test' }));
      writeFileSync(join(emptyDir, 'index.json'), JSON.stringify({ mechanisms: [], heroes: [], items: [] }));
      expect(dispellableEnemyBuffsBy('ursa', 'an_enemy_target', 'basic', ursaKit, casts, 'zh', { bundledDir: emptyDir, cacheDir: emptyDir })).toBeNull();
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it('build_check exposes dispellable_enemy_buffs and attaches counter-mechanism fields to pro_items_against_this_killer in both full and brief modes', () => {
    // Swap Beastmaster -> Tidehunter and Phantom Assassin -> Ursa on the fixture to verify Tidehunter vs Ursa pro items (cyclone) end-to-end.
    const t = JSON.parse(JSON.stringify(trace));
    const bmSeat = t.heroes.find((h: any) => h.key === 'beastmaster');
    const paSeat = t.heroes.find((h: any) => h.key === 'phantom_assassin');
    t.names[t.names.indexOf(bmSeat.npc)] = 'npc_dota_hero_tidehunter';
    bmSeat.key = 'tidehunter'; bmSeat.npc = 'npc_dota_hero_tidehunter';
    t.names[t.names.indexOf(paSeat.npc)] = 'npc_dota_hero_ursa';
    paSeat.key = 'ursa'; paSeat.npc = 'npc_dota_hero_ursa';
    const swappedMatch = {
      ...match,
      players: match.players.map((p: any) => (p.hero_id === 38 ? { ...p, hero_id: 29 } : p.hero_id === 44 ? { ...p, hero_id: 70 } : p)),
    };

    for (const detail of [undefined, 'brief'] as const) {
      const res: any = buildCheck(t, { hero: 'tidehunter', ...(detail ? { detail } : {}) }, { lang: 'zh', match: swappedMatch });
      const ursa = res.answers_to_top_killers.find((k: any) => k.killer === 'ursa');
      expect(ursa).toBeTruthy();
      const eulPro = (ursa.pro_items_against_this_killer ?? []).find((x: any) => x.item === 'cyclone');
      expect(eulPro).toBeTruthy();
      expect(eulPro.how).toEqual(expect.arrayContaining(['target_cannot_act', 'makes_a_unit_invulnerable', 'removes_their_buffs', 'applies_a_dispel']));
      expect(eulPro.lasts_seconds).toBe(2.5);
      expect(eulPro.applies_dispel).toBe('basic');
      expect(eulPro.dispel_lands_on).toBe('an_enemy_target');
      expect(eulPro.their_effects_it_removes).toEqual(expect.arrayContaining([expect.objectContaining({ name: '超强力量' })]));
      expect(eulPro.dispellable_enemy_buffs).toEqual(expect.arrayContaining([expect.objectContaining({ ability: 'ursa_overpower', name: '超强力量', dispelled_by: 'basic' })]));

      // Enemy-targeted dispels beyond observed corpus (Wind Waker, Nullifier, Disperser) enter stop_it with removes_their_buffs + dispellable_enemy_buffs.
      const stopList = detail === 'brief' ? ursa.stop_it_items.items : ursa.items_acting_on_their_damage.stop_it;
      for (const itemKey of ['cyclone', 'wind_waker', 'nullifier', 'disperser']) {
        const entry = stopList.find((x: any) => x.item === itemKey);
        expect(entry, `${detail ?? 'full'} stop_it ${itemKey}`).toBeTruthy();
        expect(entry.how).toContain('removes_their_buffs');
        expect(entry.dispellable_enemy_buffs).toEqual(expect.arrayContaining([expect.objectContaining({ ability: 'ursa_overpower', name: '超强力量' })]));
      }
    }

    // Non-acting pro items (e.g. Helm of the Dominator vs Necrophos on Beastmaster fixture) do NOT get invented mechanism fields.
    const orig: any = buildCheck(trace, { hero: 'beastmaster', detail: 'brief' }, { lang: 'zh', match });
    const necro = orig.answers_to_top_killers.find((k: any) => k.killer === 'necrolyte');
    const hotd = (necro?.pro_items_against_this_killer ?? []).find((x: any) => x.item === 'helm_of_the_dominator');
    if (hotd) {
      expect(hotd).not.toHaveProperty('how');
      expect(hotd).not.toHaveProperty('lasts_seconds');
      expect(hotd).not.toHaveProperty('dispellable_enemy_buffs');
    }
  });

  it('withHeroNames in Chinese attaches zh_terms for build_check counter-mechanism enums', () => {
    const out: any = withHeroNames({
      how: ['target_cannot_act', 'disarms_target', 'physical_immunity', 'makes_a_unit_invulnerable', 'removes_their_buffs', 'applies_a_dispel'],
      dispel_lands_on: 'an_enemy_target',
      other_target: 'self_or_allies',
    }, { ursa: '熊战士' }, 'zh');
    expect(out.zh_terms).toMatchObject({
      target_cannot_act: '目标无法行动/攻击/施法',
      disarms_target: '缴械目标（无法普攻）',
      physical_immunity: '物理免疫（虚无形态）',
      makes_a_unit_invulnerable: '吹风无敌（限制输出或保命）',
      removes_their_buffs: '驱散敌方自身增益',
      applies_a_dispel: '附带驱散',
      an_enemy_target: '可对敌方目标施放',
      self_or_allies: '对自身或队友施放',
    });
  });
});
