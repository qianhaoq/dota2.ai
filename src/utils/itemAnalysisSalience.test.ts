import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import { buildCheck } from '../../lib/agent/situationTools.js';
import { runAgentLookup } from '../../lib/agent/consolidatedTools.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { verifyReview } from '../../lib/agent/deepReview.js';
import { EvidenceRecordView } from '../agent/EvidenceCard';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

describe('PR-15 (#512): item_analysis progressive disclosure without losing observed item mechanics', () => {
  it('shrinks default item_analysis build payload dramatically while preserving core facts and stop_it summaries', () => {
    const briefWrapped: any = runAgentLookup(trace, 'item_analysis', { hero: 'beastmaster' }, { lang: 'zh', match });
    const fullDetail: any = runAgentLookup(trace, 'item_analysis', { hero: 'beastmaster', mode: 'killer_detail' }, { lang: 'zh', match });
    const directBuild: any = buildCheck(trace, { hero: 'beastmaster' }, { lang: 'zh', match });

    expect(briefWrapped.build.ref).toBe('build:beastmaster');
    expect(briefWrapped.build.detail).toBe('brief');
    expect(fullDetail.ref).toBe('build:beastmaster');
    expect(fullDetail.detail).toBeUndefined();

    // Default build_check payload in item_analysis stays far smaller than full detail even after PR-B1 slimmed the 5.1 KB full note (< 1 KB)
    expect(fullDetail.note.length).toBeLessThan(1000);
    const briefBytes = JSON.stringify(briefWrapped.build).length;
    const fullBytes = JSON.stringify(fullDetail).length;
    expect(briefBytes).toBeLessThan(fullBytes * 0.6);

    // Brief mode keeps core build facts, economy, timings, and compact stop_it counter summaries
    expect(briefWrapped.build.my_big_items_in_order.length).toBe(directBuild.my_big_items_in_order.length);
    expect(briefWrapped.build.my_big_items_in_order[0].gives).toBeUndefined();
    expect(briefWrapped.build.my_big_items_in_order[0].does).toBeUndefined();
    expect(briefWrapped.build.my_big_items_in_order[0].cost).toBe(directBuild.my_big_items_in_order[0].cost);
    expect(briefWrapped.build.my_big_items_in_order[0].first_held).toBe(directBuild.my_big_items_in_order[0].first_held);

    expect(Array.isArray(briefWrapped.build.answers_to_top_killers)).toBe(true);
    const briefKiller = briefWrapped.build.answers_to_top_killers[0];
    expect(briefKiller.detail_available).toBe(true);
    // What makes the killer's damage and how their kills went are facts the brief must carry (9091400302: without
    // Ursa's Fury Swipes and the 1–3 s kills, "physical attacks" read as "buy armor"): the kit in Valve's words only,
    // the kills without their per-death cast lists (counted in their_casts_in_their_kills); the rest stays in the detail.
    const detailKiller = fullDetail.answers_to_top_killers.find((k: any) => k.killer === briefKiller.killer);
    expect(briefKiller.their_abilities.map((a: any) => Object.keys(a).sort())).toEqual(detailKiller.their_abilities.map((a: any) => [
      'ability', 'cast', 'dispelled_by', 'name', 'valve_text',
      ...(a.ultimate ? ['ultimate'] : []),
      ...(a.granted_by ? ['granted_by'] : []),
      ...(a.damage_type ? ['damage_type'] : []),
      ...(typeof a.goes_through_spell_immunity === 'boolean' ? ['goes_through_spell_immunity'] : []),
      ...(a.control_types ? ['control_types'] : []),
      ...(a.save_defense_types ? ['save_defense_types'] : []),
      ...(a.values ? ['values'] : []),
    ].sort()));
    for (const run of briefKiller.how_they_killed_me ?? []) expect(run).not.toHaveProperty('their_casts_in_the_15s_before');
    expect(briefKiller.items_acting_on_their_damage).toBeUndefined();
    expect(briefKiller.stop_it_items).toBeTruthy();
    expect(briefKiller.stop_it_items.items.length).toBeGreaterThan(0);

    // mode:"killer_detail" returns 100% of full Valve ability texts, contact runs, and observed item mechanics
    expect(fullDetail.answers_to_top_killers).toEqual(directBuild.answers_to_top_killers);
    expect(Array.isArray(fullDetail.answers_to_top_killers[0].their_abilities)).toBe(true);
    expect(Array.isArray(fullDetail.answers_to_top_killers[0].how_they_killed_me)).toBe(true);
    expect(fullDetail.answers_to_top_killers[0].items_acting_on_their_damage.stop_it.length).toBeGreaterThan(0);
    expect(fullDetail.answers_to_top_killers[0].items_acting_on_their_damage.other_answers.length).toBeGreaterThan(0);

    // evidence.js still resolves build:<hero> to full buildCheck without regression
    const ev: any = resolveRef(trace, 'build:beastmaster', { hero: 'beastmaster', lang: 'zh', match });
    expect(ev.record.answers_to_top_killers).toEqual(directBuild.answers_to_top_killers);
  });

  it('supports single-enemy killer drilldown (including non-top killers) with resolvable build:<hero>:<killer> refs and rejects allies/unknown killers', () => {
    const oneKiller: any = runAgentLookup(
      trace,
      'item_analysis',
      { hero: 'beastmaster', mode: 'killer_detail', killer: 'phantom_assassin' },
      { lang: 'en', match },
    );
    expect(oneKiller.ref).toBe('build:beastmaster:phantom_assassin');
    expect(oneKiller.killer_filter).toBe('phantom_assassin');
    expect(oneKiller.answers_to_top_killers).toHaveLength(1);
    expect(oneKiller.answers_to_top_killers[0].killer).toBe('phantom_assassin');
    expect(Array.isArray(oneKiller.answers_to_top_killers[0].their_abilities)).toBe(true);

    // Non-top killer (venomancer is not in default top 2 killers on 9100904020): ref encodes killer and resolveRef recomputes Venomancer's record
    const defaultEv: any = resolveRef(trace, 'build:beastmaster', { hero: 'beastmaster', lang: 'en', match });
    expect(defaultEv.record.answers_to_top_killers.map((k: any) => k.killer)).not.toContain('venomancer');

    const venoDetail: any = runAgentLookup(
      trace,
      'item_analysis',
      { hero: 'beastmaster', mode: 'killer_detail', killer: 'venomancer' },
      { lang: 'en', match },
    );
    expect(venoDetail.ref).toBe('build:beastmaster:venomancer');
    expect(venoDetail.answers_to_top_killers).toHaveLength(1);
    expect(venoDetail.answers_to_top_killers[0].killer).toBe('venomancer');

    const venoEv: any = resolveRef(trace, 'build:beastmaster:venomancer', { hero: 'beastmaster', lang: 'en', match });
    expect(venoEv).not.toBeNull();
    expect(venoEv.kind).toBe('build');
    expect(venoEv.record.answers_to_top_killers).toEqual(venoDetail.answers_to_top_killers);

    // Citations against build:<hero>:<killer> pass verifyReview cleanly
    const check = verifyReview({
      verdict: 'Finished Pipe of Insight at 29:08.',
      findings: [{
        title: 'Countering Venomancer',
        claim: 'Finished Pipe of Insight at 29:08.',
        fix: 'Consider an item that answers magic damage.',
        evidence: [{ refs: ['build:beastmaster:venomancer'], fact: 'Pipe of Insight was first held at 29:08.' }],
      }],
    }, [venoDetail]);
    expect(check.problems.filter((p: any) => !p.soft)).toEqual([]);

    // Rejects ally hero or nonexistent enemy hero
    const badAlly: any = runAgentLookup(
      trace,
      'item_analysis',
      { hero: 'beastmaster', mode: 'killer_detail', killer: 'sven' },
      { lang: 'en', match },
    );
    expect(badAlly.error).toBe('unknown_enemy_hero');
    expect(Array.isArray(badAlly.enemies)).toBe(true);
    expect(resolveRef(trace, 'build:beastmaster:sven', { hero: 'beastmaster', lang: 'en', match })).toBeNull();
  });

  it('keeps death fields strictly null when trace lacks deaths and renders build evidence card safely', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 120; t += 1) {
      b.addState({ entity_kind: 'real_hero', t, hero: 'axe', team: 2, player_index: 0, x: 0, y: 0, hp: 1000, max_hp: 1000, mana: 400, level: 4, life_state: 0, abilities: [], items: [], controls: {} });
      b.addState({ entity_kind: 'real_hero', t, hero: 'ursa', team: 3, player_index: 5, x: 500, y: 500, hp: 1000, max_hp: 1000, mana: 400, level: 4, life_state: 0, abilities: [], items: [], controls: {} });
    }
    const bare = b.finish({ match_id: 9501 });
    delete bare.deaths;

    const briefRes: any = buildCheck(bare, { hero: 'axe', detail: 'brief' }, { lang: 'en' });
    const fullRes: any = buildCheck(bare, { hero: 'axe', detail: 'full', killer: 'ursa' }, { lang: 'en' });
    expect(briefRes.deaths_total).toBeNull();
    expect(briefRes.killed_by).toBeNull();
    expect(briefRes.damage_in_my_deaths).toBeNull();
    expect(briefRes.answers_to_top_killers).toBeNull();
    expect(briefRes.gaps).toContainEqual({ topic: 'deaths', reason: 'no_deaths_in_trace' });
    expect(fullRes.answers_to_top_killers).toBeNull();

    // Real fixture with trace.deaths stripped: resolveRef returns build card with damage_in_my_deaths: null and renderer must not throw
    const noDeathsFixture: any = { ...trace };
    delete noDeathsFixture.deaths;
    const ev: any = resolveRef(noDeathsFixture, 'build:beastmaster', { hero: 'beastmaster', lang: 'en', match });
    expect(ev).not.toBeNull();
    expect(ev.record.damage_in_my_deaths).toBeNull();
    const html = renderToStaticMarkup(React.createElement(EvidenceRecordView, { data: ev, lang: 'en' }));
    expect(html).toContain('unknown');
    expect(html).toContain('Pipe of Insight');
  });

  it('surfaces KB counter_mechanics, reposition_items, and farm_min in brief item_analysis while omitting farm_min when economy is unknown', () => {
    const briefZh: any = runAgentLookup(trace, 'item_analysis', { hero: 'beastmaster' }, { lang: 'zh', match });
    const pa = briefZh.build.answers_to_top_killers.find((k: any) => k.killer === 'phantom_assassin');
    expect(pa).toBeTruthy();
    expect(Array.isArray(pa.counter_mechanics)).toBe(true);
    expect(pa.counter_mechanics.length).toBeGreaterThan(0);
    // Specific archetypes (e.g. root_dependent_catch) are surfaced with localized explanation and item names.
    expect(pa.counter_mechanics[0].id).toBe('root_dependent_catch');
    expect(pa.counter_mechanics[0].why).toMatch(/[\u4e00-\u9fff]/);
    expect(Array.isArray(pa.counter_mechanics[0].recommended_items)).toBe(true);
    expect(pa.counter_mechanics[0].recommended_items.length).toBeGreaterThan(0);
    // stop_it_items and reposition_items include farm_min when GPM is known.
    expect(typeof pa.stop_it_items.items[0].farm_min).toBe('number');
    expect(Array.isArray(pa.reposition_items)).toBe(true);
    expect(pa.reposition_items.some((i: any) => i.item === 'force_staff')).toBe(true);
    expect(typeof pa.reposition_items[0].farm_min).toBe('number');

    // When economy is unknown (no gold log & no scoreboard), farm_min is omitted (unknown != 0).
    const noEconTrace: any = { ...trace };
    delete noEconTrace.gold;
    const noEconBrief: any = runAgentLookup(noEconTrace, 'item_analysis', { hero: 'beastmaster' }, { lang: 'en' });
    const paNoEcon = noEconBrief.build.answers_to_top_killers.find((k: any) => k.killer === 'phantom_assassin');
    expect(paNoEcon.counter_mechanics[0].why).toMatch(/[A-Za-z]/);
    expect(paNoEcon.stop_it_items.items[0].farm_min).toBeUndefined();
    expect(paNoEcon.reposition_items[0].farm_min).toBeUndefined();
  });
});
