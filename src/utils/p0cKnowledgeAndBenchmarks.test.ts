import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { heroMatchup } from '../../lib/agent/referenceTools.js';
import { loadXpLevelThresholds } from '../../lib/agent/matchJsonAdapter.js';
import { loadDefaultBenchmarks } from '../../lib/agent/benchmarks.js';
import { createPlayerCoachTools } from '../../lib/agent/playerReview/tools.js';
import { itemPatch, mechanicsPatchLookup, patchDiff, publicItemStats, runPatchTool } from '../../lib/patch/tools.js';
import { CN_EN_GLOSSARY, EN_MECHANIC_ALIASES } from '../../lib/data/wiki/glossaries.js';

const trace = linkHeroNames(
  JSON.parse(
    gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
  ),
);
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

describe('P0-C: Knowledge, Benchmarks & 7.42a Data Unification', () => {
  it('wakes up the 629 STRATZ item_median_refs cohorts inside economy_and_tempo checkup_benchmark', () => {
    const econTool: any = AGENT_TOOLS.find((t: any) => t.name === 'economy_and_tempo')!;
    const out: any = econTool.run(trace, { hero: 'beastmaster', sections: ['farm'] }, { match, perspective: 'beastmaster', lang: 'en' });
    expect(out.checkup_benchmark).toBeTruthy();
    expect(out.checkup_benchmark.ref).toBe('benchmark:beastmaster');
    expect(out.checkup_benchmark.player_item_timings_vs_stratz).toBeTruthy();
    expect(out.checkup_benchmark.player_item_timings_vs_stratz.public_games).toBeGreaterThan(100);
    expect(out.checkup_benchmark.player_item_timings_vs_stratz.matched_built.length).toBeGreaterThan(0);

    // Non-standard (Turbo) match must still omit checkup_benchmark
    const turboOut: any = econTool.run(trace, { hero: 'beastmaster', sections: ['farm'] }, {
      match: { ...match, game_mode: 23 },
      perspective: 'beastmaster',
      lang: 'en',
    });
    expect(turboOut.checkup_benchmark).toBeUndefined();
  });

  it('unifies match_baselines(kind: matchup) with pro matchup win rate, 10m lane gold diff, and counter-item lifts', () => {
    const res: any = heroMatchup(trace, { hero: 'axe', against: 'sven' }, { match, perspective: 'axe', lang: 'en' });
    expect(res.by_bracket.length).toBeGreaterThan(0);
    expect(res.pro_matches).toBeTruthy();
    expect(res.pro_matches.source).toContain('OpenDota professional matches');
    expect(res.pro_matches.win_rate || res.pro_matches.lane_at_10_00 || res.pro_matches.pro_items_built_more_by_hero).toBeTruthy();
  });

  it('reads structured hero_xp_level_thresholds directly from compiled KB rules-and-formulas.json', () => {
    expect(loadXpLevelThresholds()).toEqual({ 6: 2440, 12: 8200, 18: 17500 });
    expect(EN_MECHANIC_ALIASES.armor).toBe('护甲');
    expect(CN_EN_GLOSSARY['弱驱散']).toBeTruthy();
  });

  it('upgrades Patch Advisor with STRATZ item stats, deterministic patch_diff, and KB-first mechanics_lookup', () => {
    // 1. STRATZ bracket-items on changed mid-game item vs absent late-game item
    const bmStats: any = publicItemStats('blade_mail', 'all', 'en');
    expect(bmStats).toBeTruthy();
    expect(bmStats.purchases).toBeGreaterThan(100_000);
    expect(bmStats.top_heroes.length).toBeGreaterThan(0);

    const bmPatch: any = itemPatch({ item: 'blade_mail' }, { lang: 'en' });
    expect(bmPatch.public_item_stats).toMatchObject({ source: 'STRATZ', purchases: bmStats.purchases });
    expect(bmPatch.gaps.some((g: any) => g.topic === 'item_win_rates_and_purchase_rates')).toBe(false);
    expect(bmPatch.gaps).toContainEqual({
      topic: 'item_before_after_delta',
      reason: 'stratz_bracket_items_is_midgame_10_to_25m_snapshot_not_before_after_patch_delta',
    });

    // Late-game item absent from 10-25m bracket-items honestly keeps not_in_data gap
    const skyPatch: any = itemPatch({ item: 'skypiercer' }, { lang: 'en' });
    expect(skyPatch.public_item_stats).toBeUndefined();
    expect(skyPatch.gaps).toEqual([{ topic: 'item_win_rates_and_purchase_rates', reason: 'not_in_data' }]);

    // 2. Deterministic release snapshot diff (`7.42` -> `7.42a`)
    const snapDiff: any = patchDiff({ hero: 'snapfire', from: '7.42', to: '7.42a' }, { lang: 'en' });
    expect(snapDiff.ref).toBe('patch_diff:hero:snapfire:7.42:7.42a');
    expect(snapDiff.abilities_changed).toBeGreaterThan(0);
    const shredder = snapDiff.ability_changes.find((a: any) => a.ability === 'snapfire_lil_shredder');
    expect(shredder?.diffs.some((d: any) => d.field === 'mc')).toBe(true);
    expect(patchDiff({ from: '7.42', to: '7.42' })).toMatchObject({ error: 'same_release' });
    expect(patchDiff({ hero: 'axe', from: '6.83', to: '7.42a' })).toMatchObject({ error: 'unknown_release' });

    // 3. KB-first mechanics_lookup + backward-compatible wiki_lookup alias in runPatchTool
    const kbRule: any = mechanicsPatchLookup({ source: 'kb', mode: 'rule', query: 'armor' }, { lang: 'en' });
    expect(kbRule.error).toBeUndefined();
    expect(kbRule.patch).toBeTruthy();
    const aliasRes: any = runPatchTool('wiki_lookup', { mode: 'item', item: 'consecrated_wraps' }, { lang: 'en' });
    expect(aliasRes.tool).toBe('wiki_lookup');
    expect(aliasRes.key).toBe('consecrated_wraps');
  });

  it('enriches Player Coach inspect_match_replay with ward/roshan/save/item_impact and hero_playbook_reference with STRATZ median refs, pro items, counter lifts & patch changes', () => {
    const dossier: any = {
      overview: { avg_rank_tier: 55, primary_role: 'core' },
      matches: [{ match_id: 9100904020, hero: 'beastmaster', en: 'Beastmaster', zh: '兽王', won: false, kda: '4/11/9', duration_min: 36 }],
    };
    const tools = createPlayerCoachTools({
      dossier,
      replayEntries: [{ matchId: 9100904020, hero: 'beastmaster', trace, match }],
      benchmarkTable: loadDefaultBenchmarks(),
      lang: 'en',
    });
    const run = (name: string, args: any) => tools.find((t: any) => t.name === name)!.run(args);

    const insp: any = run('inspect_match_replay', {
      match_id: 9100904020,
      sections: ['ward', 'roshan', 'save', 'item_impact'],
    });
    expect(insp.sections.ward.ref).toBe('match:9100904020:ward');
    expect(insp.sections.roshan.ref).toBe('match:9100904020:roshan');
    expect(insp.sections.save.ref).toBe('match:9100904020:save');
    expect(insp.sections.item_impact.ref).toBe('match:9100904020:item_impact');

    const ref: any = run('hero_playbook_reference', { hero: 'axe', pos: 3, against: 'sven' });
    expect(ref.stratz_item_median_ref).toBeTruthy();
    expect(ref.stratz_item_median_ref.cohort).toBe('axe:pos3');
    expect(ref.stratz_item_median_ref.games).toBeGreaterThan(10_000);
    expect(ref.pro_items).toBeTruthy();
    expect(ref.pro_items.games).toBeGreaterThanOrEqual(10);
    expect(ref.patch_changes).toBeTruthy();
  });
});
