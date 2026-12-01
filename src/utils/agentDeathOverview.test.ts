import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { reviewToolkit } from '../../lib/agent/deepReview.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { attachDeathCastConstraints, deathOverview, deathRow } from '../../lib/agent/deathOverview.js';
import { extractFocusContext } from '../../lib/agent/focusCheck.js';
import { buildTeamPhaseDossier } from '../../lib/agent/teamAudit.js';
import { AGENT_DEFAULTS } from '../../lib/agent/loop.js';
import { linkHeroNames, runTraceTool } from '../../packages/review-engine/src/trace/index.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

// #537: death_context with every death ran to 85 000–127 000 characters and the model reads 40 000, so the later
// deaths were never seen. Progressive, not cut: the summary whole, each death as a decision row, one in full by index.
describe('death_context for the review model: progressive', () => {
  const kit = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh', match })!;
  const ctx = { match, perspective: 'beastmaster', lang: 'zh' };

  it('without index: the summary whole and every death as a row, under what the model reads', async () => {
    // The summary the waiting screen and goals read (`deaths:<hero>`), with the review's own context.
    const summary: any = resolveRef(trace, 'deaths:beastmaster', { hero: 'beastmaster', lang: 'zh', match })!.record;
    const got: any = await kit.runTool('death_context', { hero: 'beastmaster' });
    expect(JSON.stringify(got).length).toBeLessThan(AGENT_DEFAULTS.maxToolChars);
    expect(got.deaths.map((d: any) => d.ref)).toEqual(Array.from({ length: summary.deaths_total }, (_, i) => `death:beastmaster:${i + 1}`));
    for (const k of ['deaths_total', 'killed_by', 'damage_share_in_death_windows']) expect(got[k]).toEqual(summary[k]);
    for (const [k, v] of Object.entries(got.deaths_where)) expect(v).toEqual(summary.deaths_where[k]);
    expect(got.open_one_in_full).toMatch(/index/);
    // A row is no full record: no snapshots, no per-enemy context, no cast lists.
    for (const d of got.deaths) for (const k of ['snapshots', 'enemy_context_at_window_start', 'attackers_casts_not_on_me', 'other_deaths']) expect(d).not.toHaveProperty(k);
  });

  it('with index: that death in full, as before', async () => {
    // The record the `death:<hero>:<n>` evidence card opens, with the review's own context.
    const card: any = resolveRef(trace, 'death:beastmaster:3', { hero: 'beastmaster', lang: 'zh', match })!.record;
    const got: any = await kit.runTool('death_context', { hero: 'beastmaster', index: 3 });
    const d = got.deaths[0];
    expect(d.ref).toBe('death:beastmaster:3');
    for (const k of ['clock', 'killer', 'snapshots', 'enemy_context_at_window_start', 'damage_taken', 'ready_not_cast']) expect(d[k]).toEqual(card[k]);
    expect(got).not.toHaveProperty('open_one_in_full');
  });

  it('every value in a row is the full record\'s own', () => {
    const full: any = runTraceTool(trace, 'death_context', { hero: 'beastmaster' }, ctx);
    for (const d of full.deaths) {
      const r: any = deathRow(d);
      expect(r.ref).toBe(d.ref);
      expect(r.clock).toBe(d.clock);
      expect(r.t).toBe(d.t); // the evidence clock comes from the numeric time
      if (r.me) for (const [k, v] of Object.entries(r.me)) expect(v).toEqual(d[k]);
      if (r.controls) for (const [k, v] of Object.entries(r.controls)) expect(v).toEqual(d[k]);
      if (r.damage_top) expect(r.damage_top).toEqual(d.damage_taken.slice(0, 3));
      if (r.enemies?.near_at_window_start) expect(r.enemies.near_at_window_start).toEqual(d.enemy_context_at_window_start.map((e: any) => e.hero));
      if (r.around?.nearby_fight?.ref) expect(r.around.nearby_fight.ref).toBe(d.nearby_fight.ref);
    }
  });

  it('a field the record lacks stays absent, never 0 or []; unknown casts stay null', () => {
    const r: any = deathRow({ ref: 'death:a:1', n: 1, t: 60, clock: '1:00', killer: 'b' });
    expect(r).toEqual({ ref: 'death:a:1', n: 1, t: 60, clock: '1:00', killer: 'b' });
    expect(deathRow({ ref: 'death:a:1', killer: 'b', attackers_casts_not_on_me: null } as any).enemies).toEqual({ killer_casts_not_on_me: null });
    expect(deathOverview({ error: 'unknown_hero' })).toEqual({ error: 'unknown_hero' });
    expect(deathOverview(null as any)).toBeNull();
  });

  it('a death cited from the overview keeps its evidence clock (verify reads a ref\'s numeric time)', async () => {
    const { collectFacts } = await import('../../lib/agent/review/verify.js');
    const got: any = await kit.runTool('death_context', { hero: 'beastmaster' });
    const refs = (collectFacts([got]) as any).refs;
    for (const d of got.deaths) expect(refs.get(d.ref)?.at).toBe(d.t);
  });

  it('PR-B: surfaces doing_at_window_start & unblocked_seconds_from_first_damage, and preserves parent gaps on replay_query ref without changing UI resolveRef.record', async () => {
    const withExtra: any = deathRow({
      ref: 'death:a:1',
      n: 1,
      t: 300,
      clock: '5:00',
      killer: 'b',
      snapshots: [{ me: { doing: 'hitting_creeps' } }],
      unblocked_seconds_from_first_damage: { min: 1.2, max: 2.2 },
    });
    expect(withExtra.doing_at_window_start).toBe('hitting_creeps');
    expect(withExtra.controls.unblocked_seconds_from_first_damage).toEqual({ min: 1.2, max: 2.2 });

    // Blanked controls on trace: replay_query { mode: 'ref' } carries parent gaps, while UI resolveRef.record stays clean.
    const noControlsTrace = { ...trace, controls: undefined };
    const noCtrlKit = reviewToolkit({ trace: noControlsTrace, hero: 'beastmaster', lang: 'en', match })!;
    const byRef: any = await noCtrlKit.runTool('replay_query', { mode: 'ref', ref: 'death:beastmaster:1' });
    expect(byRef.ref).toBe('death:beastmaster:1');
    expect(Array.isArray(byRef.gaps) && byRef.gaps.some((g: any) => g.topic === 'control_intervals')).toBe(true);
    const uiCard = resolveRef(noControlsTrace, 'death:beastmaster:1', { hero: 'beastmaster', lang: 'en', match })!;
    expect(uiCard.record).not.toHaveProperty('gaps');
    expect(uiCard).not.toHaveProperty('gaps');
  });

  it('forwards gamePatch to deathOverview / attachDeathCastConstraints / focusCheck / teamAudit and flags wiki_patch mismatch honestly', async () => {
    const sampleDeath = { ref: 'death:antimage:1', n: 1, t: 600, clock: '10:00', ready_not_cast: ['antimage_blink'] };

    // Backward-compatible without gamePatch (and when gamePatch matches wiki_patch 7.42a): no mismatch fields
    const noPatch: any = deathRow(sampleDeath);
    expect(noPatch.wiki_cast_constraints?.antimage_blink?.blocked_by_root).toBe(true);
    expect(noPatch.wiki_cast_constraints?.wiki_patch_mismatch).toBeUndefined();

    const matchedPatch: any = deathRow(sampleDeath, null, { gamePatch: noPatch.wiki_cast_constraints.antimage_blink.wiki_patch });
    expect(matchedPatch.wiki_cast_constraints?.wiki_patch_mismatch).toBeUndefined();

    // Mismatched gamePatch emits game_patch, wiki_patch_mismatch: true, and wiki_patch_note
    const mismatchedRow: any = deathRow(sampleDeath, null, { gamePatch: '7.41f' });
    expect(mismatchedRow.wiki_cast_constraints).toMatchObject({
      antimage_blink: { blocked_by_root: true },
      game_patch: '7.41f',
      wiki_patch_mismatch: true,
    });
    expect(mismatchedRow.wiki_cast_constraints.wiki_patch_note).toContain('7.41f');

    const mismatchedFull: any = attachDeathCastConstraints({ hero: 'antimage', deaths: [sampleDeath] }, { gamePatch: '7.41f' });
    expect(mismatchedFull.deaths[0].wiki_cast_constraints?.wiki_patch_mismatch).toBe(true);
    expect(mismatchedFull.deaths[0].wiki_cast_constraints?.game_patch).toBe('7.41f');

    const mismatchedOv: any = deathOverview({ hero: 'antimage', deaths: [sampleDeath] }, { gamePatch: '7.41f' });
    expect(mismatchedOv.deaths[0].wiki_cast_constraints?.wiki_patch_mismatch).toBe(true);

    // collectFacts ignores wiki_cast_constraints so patch version strings never leak into replay verification
    const { collectFacts } = await import('../../lib/agent/review/verify.js');
    expect(collectFacts([mismatchedRow]).numbers.has(7.41)).toBe(false);
    expect(collectFacts([mismatchedRow]).numbers.has(7.42)).toBe(false);

    // End-to-end passthrough on 7.42 fixture 9100904020 (differs from 7.42a wiki snapshot) across teamAudit & focusCheck
    const built: any = buildTeamPhaseDossier(trace, { side: 'loser', lang: 'en', match });
    expect('error' in built).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(built.dossier), 'utf8')).toBeLessThanOrEqual(14_000);
    if (built.dossier.ability_mechanics) {
      expect(built.dossier.ability_mechanics.game_patch).toBe('7.42');
      expect(built.dossier.ability_mechanics.wiki_patch_mismatch).toBe(true);
    }

    // focusCheck & reviewToolkit death_context both pass gamePatch cleanly
    const focusCtx: any = extractFocusContext(trace, 'beastmaster', 'fight_positioning_and_spells', { match, lang: 'en' });
    expect(focusCtx?.tools?.death_context?.deaths?.length).toBeGreaterThan(0);
    const kitSingle: any = await kit.runTool('death_context', { hero: 'beastmaster', index: 1 });
    expect(kitSingle.deaths).toHaveLength(1);
  });
});
