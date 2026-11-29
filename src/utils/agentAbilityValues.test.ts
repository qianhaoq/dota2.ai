import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { reviewToolkit } from '../../lib/agent/deepReview.js';
import { patchForGame } from '../../lib/agent/patchData.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';

const URSA = 70;
const snap = (f: string) => JSON.parse(readFileSync(new URL(`../../lib/data/constants/patches/${f}`, import.meta.url), 'utf8'));

// An ability's numbers are the release's own (Fury Swipes 13/21/29/37 per attack on 7.40, 12/20/28/36 on 7.42a): the
// game files' values per release, never the current numbers on an older game.
describe('ability numbers per release', () => {
  it('every snapshot keeps Valve keys and values, one per level or one for all, none made up or zero', () => {
    const files = readdirSync(new URL('../../lib/data/constants/patches/', import.meta.url)).filter((f) => f.endsWith('.json') && f !== 'index.json');
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      for (const list of Object.values(snap(f).heroes) as any[]) for (const a of list) for (const v of a.vals ?? []) {
        expect(typeof v.key).toBe('string');
        const vals = Array.isArray(v.value) ? v.value : [v.value];
        for (const x of vals) expect(x).toMatch(/^-?\d+(\.\d+)?%?$/);
        expect(vals.some((x: string) => parseFloat(x) !== 0)).toBe(true);
      }
    }
    const swipes = (f: string) => snap(f).heroes.npc_dota_hero_ursa.find((a: any) => a.id === 'ursa_fury_swipes').vals.find((v: any) => v.key === 'damage_per_stack').value;
    expect(swipes('7.40.json')).toEqual(['13', '21', '29', '37']);
    // Every snapshot (14 MB) is parsed: over 5 s on CI's runners.
  }, 30_000);

  it('patchData hands an ability the numbers of the game\'s own release', () => {
    const pd = patchForGame(9091400302, null);
    const swipes = pd.heroAbilities(URSA)!.find((a: any) => a.id === 'ursa_fury_swipes') as any;
    const release = snap((pd as any).hotfix?.data ?? `${pd.name}.json`);
    const inRelease = release.heroes.npc_dota_hero_ursa.find((a: any) => a.id === 'ursa_fury_swipes');
    expect(swipes.vals).toEqual(inRelease.vals);
  });
});

describe('item brief: the killer\'s numbers and their level at each kill', () => {
  const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
  const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
  it('values come with the kit; levels are the replay\'s, only for abilities whose numbers change by level', async () => {
    const kit = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh', match })!;
    const b: any = (await kit.runTool('item_analysis', { hero: 'beastmaster' }) as any).build;
    const k = b.answers_to_top_killers[0];
    expect(k.their_abilities.some((a: any) => Array.isArray(a.values) && a.values.length)).toBe(true);
    const detail: any = await kit.runTool('item_analysis', { hero: 'beastmaster', mode: 'killer_detail', killer: k.killer });
    const dk = (detail.build ?? detail).answers_to_top_killers.find((x: any) => x.killer === k.killer);
    const byLevel = new Set(dk.their_abilities.filter((a: any) => (a.values ?? []).some((v: any) => Array.isArray(v.value))).map((a: any) => a.ability));
    const seat = trace.heroes.findIndex((h: any) => h.key === k.killer);
    for (const run of k.how_they_killed_me ?? []) {
      for (const [ab, lv] of Object.entries(run.their_levels ?? {})) {
        expect(byLevel.has(ab)).toBe(true);
        const steps = (trace as any).abilities[seat][ab].levels;
        expect(steps.some(([, l]: any) => l === lv)).toBe(true);
      }
    }
    expect((k.how_they_killed_me ?? []).some((r: any) => r.their_levels)).toBe(true);
  });

  // Unknown is not false: a trace without ability levels (an older one, or this one blanked) leaves the levels unknown.
  it('with the replay\'s level steps missing, no level is made up and nothing throws', async () => {
    // (`abilities` itself is a field of every trace version — the trace tools all read it; what can be missing is a
    // hero's entries, or an ability's level steps.)
    const blanks = [
      (t: any) => { t.abilities = t.abilities.map(() => ({})); },
      (t: any) => { for (const seat of t.abilities) for (const a of Object.values(seat ?? {}) as any[]) delete a.levels; },
    ];
    for (const blank of blanks) {
      const t: any = structuredClone(trace); blank(t);
      const kit = reviewToolkit({ trace: t, hero: 'beastmaster', lang: 'zh', match })!;
      const brief: any = (await kit.runTool('item_analysis', { hero: 'beastmaster' }) as any).build;
      const detail: any = await kit.runTool('item_analysis', { hero: 'beastmaster', mode: 'killer_detail' });
      for (const k of [...brief.answers_to_top_killers, ...(detail.build ?? detail).answers_to_top_killers]) {
        for (const run of k.how_they_killed_me ?? []) expect(run).not.toHaveProperty('their_levels');
        // The release's numbers do not come from the replay: they stay.
        expect(k.their_abilities?.some((a: any) => a.values)).toBe(true);
      }
    }
  });
});

