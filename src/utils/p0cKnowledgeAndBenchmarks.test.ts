import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { heroMatchup } from '../../lib/agent/referenceTools.js';
import { loadXpLevelThresholds } from '../../lib/agent/matchJsonAdapter.js';
import { loadDefaultBenchmarks } from '../../lib/agent/benchmarks.js';
import { createPlayerCoachTools } from '../../lib/agent/playerReview/tools.js';
import { collectDossierFacts, sanitizeAskAnswer } from '../../lib/agent/playerReview/verify.js';
import { runAdvisor } from '../../lib/patch/advisor.js';
import { PATCH, useLiveNotes } from '../../lib/patch/data.js';
import { itemPatch, mechanicsPatchLookup, patchDiff, publicItemStats, runPatchTool } from '../../lib/patch/tools.js';
import { patchData } from '../../lib/agent/patchData.js';
import { patchDataWithoutCdMc } from '../fixtures/agent/patchDataWithoutCdMc';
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

    // An item absent from the 10-25m bracket-items honestly keeps the not_in_data gap. The absence is given here
    // (a snapshot with no purchases of it), not read off the live snapshot: Skypiercer was absent from it until the
    // refresh of 2026-12-17 and is bought often enough since.
    const skyPatch: any = itemPatch({ item: 'skypiercer' }, { lang: 'en', bracketItemsData: { heroes: {} } });
    expect(skyPatch.public_item_stats).toBeUndefined();
    expect(skyPatch.gaps).toEqual([{ topic: 'item_win_rates_and_purchase_rates', reason: 'not_in_data' }]);
    // On the live snapshot the answer follows what the snapshot holds, either way.
    const skyLive: any = itemPatch({ item: 'skypiercer' }, { lang: 'en' });
    const skyStats: any = publicItemStats('skypiercer', 'all', 'en');
    expect(skyLive.public_item_stats).toEqual(skyStats ?? undefined);
    expect(skyLive.gaps.some((g: any) => g.topic === 'item_win_rates_and_purchase_rates')).toBe(!skyStats);

    // 2. Deterministic release snapshot diff (`7.42` -> `7.42a`)
    const snapDiff: any = patchDiff({ hero: 'snapfire', from: '7.42', to: '7.42a' }, { lang: 'en' });
    expect(snapDiff.ref).toBe('patch_diff:hero:snapfire:7.42:7.42a');
    expect(snapDiff.abilities_changed).toBeGreaterThan(0);
    const shredder = snapDiff.ability_changes.find((a: any) => a.ability === 'snapfire_lil_shredder');
    expect(shredder?.diffs.some((d: any) => d.field === 'mc')).toBe(true);

    // Codex P1 regression: ability `vals` store `.value` (e.g. Sven God's Strength slow resistance 40% -> 30%).
    const svenDiff: any = patchDiff({ hero: 'sven', from: '7.42', to: '7.42a' }, { lang: 'en' });
    const godsStrength = svenDiff.ability_changes.find((a: any) => a.ability === 'sven_gods_strength');
    expect(godsStrength?.diffs).toContainEqual(expect.objectContaining({
      field: 'val.bonus_slow_resistance',
      before: '40%',
      after: '30%',
    }));

    // Codex P1 regression: an older snapshot without recorded mana costs (7.40, before its snapshot was rebuilt, vs
    // 7.42a) reports a gap instead of fake `before: null` changes. The committed 7.40 snapshot records them now, so
    // the case is shown on that snapshot with cd/mc taken out.
    const without740 = { lang: 'en', patchData: (release: string) => (release === '7.40' ? patchDataWithoutCdMc('7.40') : patchData(release)) };
    const axeOldDiff: any = patchDiff({ hero: 'axe', from: '7.40', to: '7.42a' }, without740);
    expect(axeOldDiff.ability_changes.every((a: any) => !a.diffs?.some((d: any) => d.field === 'mc'))).toBe(true);
    expect(axeOldDiff.gaps).toContainEqual(expect.objectContaining({
      topic: 'ability_mc',
      from_recorded: false,
      to_recorded: true,
    }));
    const itemOldDiff: any = patchDiff({ item: 'black_king_bar', from: '7.40', to: '7.42a' }, without740);
    expect(itemOldDiff.changes.every((c: any) => c.field !== 'cd' && c.field !== 'mc')).toBe(true);
    expect(itemOldDiff.gaps).toContainEqual(expect.objectContaining({ topic: 'item_cd', from_recorded: false, to_recorded: true }));
    expect(itemOldDiff.gaps).toContainEqual(expect.objectContaining({ topic: 'item_mc', from_recorded: false, to_recorded: true }));
    // Pipe's cooldown did change (60 -> 50): with 7.40's not recorded it is a gap, not a change from nothing.
    const pipeBlank: any = patchDiff({ item: 'pipe', from: '7.40', to: '7.42a' }, without740);
    expect(pipeBlank.changes.every((c: any) => c.field !== 'cd' && c.field !== 'mc')).toBe(true);

    // With both releases recorded, as the committed snapshots are: compared, and no gap.
    const axeDiff: any = patchDiff({ hero: 'axe', from: '7.40', to: '7.42a' }, { lang: 'en' });
    expect(axeDiff.gaps).not.toContainEqual(expect.objectContaining({ topic: 'ability_mc' }));
    expect(axeDiff.ability_changes.every((a: any) => !a.diffs?.some((d: any) => d.field === 'mc'))).toBe(true);
    const amDiff: any = patchDiff({ hero: 'antimage', from: '7.40', to: '7.42a' }, { lang: 'en' });
    expect(amDiff.ability_changes.find((a: any) => a.ability === 'antimage_blink')?.diffs).toContainEqual(expect.objectContaining({ field: 'mc', before: [50], after: [60, 55, 50, 45] }));
    const pipeDiff: any = patchDiff({ item: 'pipe', from: '7.40', to: '7.42a' }, { lang: 'en' });
    expect(pipeDiff.changes).toContainEqual({ field: 'cd', before: 60, after: 50 });
    expect(pipeDiff.gaps).toEqual([]);
    const refresherDiff: any = patchDiff({ item: 'refresher', from: '7.40', to: '7.42a' }, { lang: 'en' });
    expect(refresherDiff.changes).toContainEqual({ field: 'mc', before: 400, after: 325 });
    const bkbDiff: any = patchDiff({ item: 'black_king_bar', from: '7.40', to: '7.42a' }, { lang: 'en' });
    expect(bkbDiff.changes.every((c: any) => c.field !== 'cd' && c.field !== 'mc')).toBe(true);
    expect(bkbDiff.gaps).toEqual([]);

    expect(patchDiff({ from: '7.42', to: '7.42' })).toMatchObject({ error: 'same_release' });
    expect(patchDiff({ hero: 'axe', from: '6.83', to: '7.42a' })).toMatchObject({ error: 'unknown_release' });

    // 3. KB-first mechanics_lookup + backward-compatible wiki_lookup alias in runPatchTool
    const kbRule: any = mechanicsPatchLookup({ source: 'kb', mode: 'rule', query: 'armor' }, { lang: 'en' });
    expect(kbRule.error).toBeUndefined();
    expect(kbRule.patch).toBeTruthy();
    expect(kbRule.background_only).toBeUndefined();
    expect(kbRule.patch_matched).toBe(true);
    const aliasRes: any = runPatchTool('wiki_lookup', { mode: 'item', item: 'consecrated_wraps' }, { lang: 'en' });
    expect(aliasRes.tool).toBe('wiki_lookup');
    expect(aliasRes.key).toBe('consecrated_wraps');
  });

  it('admits current-patch KB results into Patch Advisor verification sources and excludes stale-patch KB results', async () => {
    const saved = { ...PATCH };
    try {
      useLiveNotes({ ...saved, version: '7.42a', major: '7.42', releases: [] });
      let step = 0;
      const ok: any = await runAdvisor({
        complete: async () => {
          step += 1;
          if (step === 1) {
            return { toolCalls: [{ id: 'kb1', name: 'mechanics_lookup', args: { source: 'kb', mode: 'item', item: 'consecrated_wraps' } }] };
          }
          return { text: 'Consecrated Wraps costs 2600 gold total, with a 700 gold recipe.' };
        },
        lang: 'en',
        question: 'How much does Consecrated Wraps cost?',
      });
      expect(ok.status).toBe('ok');
      expect(ok.unverified).toEqual([]);
      expect(ok.repair_rounds).toBe(0);

      // When active patch advances past KB snapshot (7.42b), KB numbers are marked background_only and excluded from fact sources.
      useLiveNotes({ ...saved, version: '7.42b', major: '7.42', releases: [] });
      let staleStep = 0;
      const stale: any = await runAdvisor({
        complete: async () => {
          staleStep += 1;
          if (staleStep === 1) {
            return { toolCalls: [{ id: 'kb2', name: 'mechanics_lookup', args: { source: 'kb', mode: 'item', item: 'consecrated_wraps' } }] };
          }
          return { text: 'Consecrated Wraps costs 2600 gold.' };
        },
        lang: 'en',
        question: 'Cost?',
      });
      expect(stale.status).toBe('ok');
      expect(stale.unverified).toEqual([{ kind: 'number', text: '2600' }]);
    } finally {
      useLiveNotes(saved);
    }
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
    expect(insp.sections.ward.read).toBe(false);
    expect(insp.sections.ward.observers_placed).toBeNull();
    expect(insp.sections.ward.gaps).toContainEqual({ topic: 'wards', reason: 'no_ward_placements_in_trace' });
    expect(insp.sections.roshan.ref).toBe('match:9100904020:roshan');
    expect(insp.sections.roshan.takes).toContainEqual(expect.objectContaining({
      clock: '32:18',
      taken_by: 'enemy',
      aegis_holder: 'phantom_assassin',
      aegis: 'used',
    }));
    expect(insp.sections.save.ref).toBe('match:9100904020:save');
    expect(insp.sections.save.given_to_allies).toBe(0);
    expect(insp.sections.save.used_on_self).toBe(0);
    expect(insp.sections.item_impact.ref).toBe('match:9100904020:item_impact');
    const pipe = insp.sections.item_impact.items.find((it: any) => it.item === 'pipe');
    expect(pipe).toBeTruthy();
    expect(pipe.first_held).toBe('29:08');
    expect(pipe.uses_total).toBe(5);

    // With ward placements present, ward compactor maps actual wardReport fields cleanly (never nulling real data).
    const bmSeat = trace.heroes.find((h: any) => h.key === 'beastmaster')!;
    const namesWithWard = [...trace.names, 'item_ward_observer'];
    const obsItemIdx = namesWithWard.length - 1;
    const bmNpcIdx = namesWithWard.indexOf(bmSeat.npc);
    const traceWithWards = {
      ...trace,
      names: namesWithWard,
      wards: [[300, 360, bmSeat.team, 'o', 0, 0, 1]],
      item_uses: [...(trace.item_uses ?? []), [300, bmNpcIdx, obsItemIdx]],
    };
    const wardTools = createPlayerCoachTools({
      dossier,
      replayEntries: [{ matchId: 9100904020, hero: 'beastmaster', trace: traceWithWards, match }],
      benchmarkTable: loadDefaultBenchmarks(),
      lang: 'en',
    });
    const wardInsp: any = wardTools.find((t: any) => t.name === 'inspect_match_replay')!.run({
      match_id: 9100904020,
      sections: ['ward'],
    });
    expect(wardInsp.sections.ward.read).toBe(true);
    expect(wardInsp.sections.ward.observers_placed).toBe(1);
    expect(wardInsp.sections.ward.my_observer_median_lifespan_s).toBe(60);
    expect(wardInsp.sections.ward.my_observers_short_lived_under_90s).toBe(1);
    expect(wardInsp.sections.ward.placements[0]).toMatchObject({ clock: '5:00', kind: 'observer', lifespan_s: 60 });

    const ref: any = run('hero_playbook_reference', { hero: 'axe', pos: 3, against: 'sven' });
    expect(ref.stratz_item_median_ref).toBeTruthy();
    expect(ref.stratz_item_median_ref.cohort).toBe('axe:pos3');
    expect(ref.stratz_item_median_ref.games).toBeGreaterThan(10_000);
    expect(ref.pro_items).toBeTruthy();
    expect(ref.pro_items.games).toBeGreaterThanOrEqual(10);
    expect(ref.patch_changes).toBeTruthy();

    // Codex P2 regression: numbers from returned `patch_changes` enter `kb_verified_facts` so Player Coach prose citing them passes verification.
    const svenRef: any = run('hero_playbook_reference', { hero: 'sven' });
    expect(svenRef.patch_changes).toBeTruthy();
    expect(svenRef.kb_verified_facts.constants).toEqual(expect.arrayContaining([300, 350]));
    const facts = collectDossierFacts(dossier, [svenRef]);
    const sanitized = sanitizeAskAnswer(
      'In the current patch, Sven Warcry Aghanim Shard barrier increased from 300 to 350.',
      facts,
      'en',
    );
    expect(sanitized.ok).toBe(true);
  });
});
