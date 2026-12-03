import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { reviewToolkit } from '../../lib/agent/deepReview.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

// On 9091400302 the brief said Ursa's kills were "physical attacks" and listed items that stop them, without Ursa's
// kit or how long each item stops them: reviews read it as "buy armor". The brief now carries both, as the detail has them.
describe('item_analysis brief: each top killer\'s kit and how long each stop_it item lasts', () => {
  const kit = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh', match })!;
  it('matches what killer_detail holds', async () => {
    const brief: any = (await kit.runTool('item_analysis', { hero: 'beastmaster' }) as any).build;
    const killers = brief.answers_to_top_killers;
    expect(killers.length).toBeGreaterThan(0);
    for (const k of killers) {
      const detail: any = (await kit.runTool('item_analysis', { hero: 'beastmaster', mode: 'killer_detail', killer: k.killer }) as any);
      const d = (detail.build ?? detail).answers_to_top_killers.find((x: any) => x.killer === k.killer);
      // The numbers as one line each: label (or key) and the value, per level joined by "/", alongside structured flags.
      expect(k.their_abilities).toEqual(d.their_abilities == null ? null : d.their_abilities.map(({
        ability, name, cast, dispelled_by, valve_text, values, ultimate, granted_by, damage_type, goes_through_spell_immunity, control_types, save_defense_types,
      }: any) => ({
        ability, name, cast, dispelled_by, valve_text,
        ...(ultimate ? { ultimate: true } : {}),
        ...(granted_by ? { granted_by } : {}),
        ...(damage_type ? { damage_type } : {}),
        ...(typeof goes_through_spell_immunity === 'boolean' ? { goes_through_spell_immunity } : {}),
        ...(control_types ? { control_types } : {}),
        ...(save_defense_types ? { save_defense_types } : {}),
        ...(values ? { values: values.filter((v: any) => !/roshan|creep/i.test(v.key)).map((v: any) => `${v.label ?? v.key} ${Array.isArray(v.value) ? v.value.join('/') : v.value}`) } : {}),
      })));
      // How their kills went, as the detail has it; each second of the run has their attack damage, summing to the run's.
      expect(k.how_they_killed_me).toEqual(d.how_they_killed_me == null ? null : d.how_they_killed_me.map(({ their_casts_in_the_15s_before: _c, ...run }: any) => run));
      for (const run of k.how_they_killed_me ?? []) {
        if (run.contact_seconds == null) { expect(run).not.toHaveProperty('their_attack_damage_by_second'); continue; }
        const sum = run.their_attack_damage_by_second.reduce((a: number, b: number) => a + b, 0);
        expect(Math.abs(sum - run.their_attack_damage)).toBeLessThanOrEqual(run.their_attack_damage_by_second.length);
      }
      for (const i of k.stop_it_items?.items ?? []) {
        const full = d.items_acting_on_their_damage.stop_it.find((x: any) => x.item === i.item);
        expect(i.lasts_seconds ?? null).toBe(full.lasts_seconds ?? null);
        if (full.lasts_seconds != null) {
          expect(i.their_kills_that_took_no_longer).toBe(full.their_kills_that_took_no_longer);
          expect(i.of_their_kills_timed).toBe(full.of_their_kills_timed);
        }
        if (full.applies_dispel && full.dispel_lands_on === 'an_enemy_target') {
          expect(i.dispellable_enemy_buffs).toEqual(full.dispellable_enemy_buffs);
        }
      }
      // Pro counter items in brief mode retain counter-mechanism fields matching killer_detail.
      for (const p of k.pro_items_against_this_killer ?? []) {
        const fullP = (d.pro_items_against_this_killer ?? []).find((x: any) => x.item === p.item);
        expect(fullP).toBeTruthy();
        if (fullP.lasts_seconds != null) expect(p.lasts_seconds).toBe(fullP.lasts_seconds);
        if (fullP.applies_dispel) {
          expect(p.applies_dispel).toBe(fullP.applies_dispel);
          expect(p.dispel_lands_on).toBe(fullP.dispel_lands_on);
          expect(p.their_effects_it_removes).toEqual(fullP.their_effects_it_removes);
          if (fullP.dispel_lands_on === 'an_enemy_target') {
            expect(p.dispellable_enemy_buffs).toEqual(fullP.dispellable_enemy_buffs);
          }
        }
      }
    }
    expect(killers.some((k: any) => k.their_abilities?.some((a: any) => a.cast === 'Passive' || (Array.isArray(a.cast) && a.cast.includes('Passive'))))).toBe(true);
  });

  // The brief is the replay's and Valve's facts, not the site's purpose labels (which sorted "attack damage" with
  // "armor" and were repeated as "attacks → buy armor" against Ursa); mode "killer_detail" keeps them.
  it('carries no purpose labels; killer_detail does', async () => {
    const brief: any = (await kit.runTool('item_analysis', { hero: 'beastmaster' }) as any).build;
    for (const k of ['gold_in_big_items_by_purpose', 'player_already_held_for_this_purpose']) expect(brief).not.toHaveProperty(k);
    for (const i of brief.my_big_items_in_order) expect(i).not.toHaveProperty('built_for');
    for (const k of brief.answers_to_top_killers) expect(k).not.toHaveProperty('known_for');
    for (const e of brief.damage_in_my_deaths.by_enemy) expect(e).not.toHaveProperty('known_for');
    for (const i of brief.most_built_by_pros_on_this_hero?.items ?? []) expect(i).not.toHaveProperty('built_for');
    // stop_it's `how` is how each stops them: no stat (armor, evasion) among them.
    for (const k of brief.answers_to_top_killers) for (const i of k.stop_it_items?.items ?? []) for (const w of i.how) expect(['target_cannot_act', 'disarms_target', 'physical_immunity', 'makes_a_unit_invulnerable', 'removes_their_buffs', 'spell_immunity', 'applies_a_dispel']).toContain(w);
    const full: any = await kit.runTool('item_analysis', { hero: 'beastmaster', mode: 'killer_detail' });
    const f = full.build ?? full;
    expect(f).toHaveProperty('player_already_held_for_this_purpose');
    expect(f.my_big_items_in_order[0]).toHaveProperty('built_for');
  });
});

