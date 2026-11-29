import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildProbes, gradeProbe } from '../../lib/agent/probes.js';
import { atPath, checkFactsExposed } from '../../lib/agent/evalFacts.js';
import { reviewToolkit } from '../../lib/agent/deepReview.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));

// A cheap probe of item advice (one chat question, not a whole review), graded by item_analysis' own grouping.
describe('answer_to_top_killer probe', () => {
  const probe: any = (buildProbes(trace, 'beastmaster', { lang: 'zh' }) ?? []).find((p: any) => p.kind === 'answer_to_top_killer');
  it('is built from killer_detail: what stops the top killer against everything else that acts on them', () => {
    expect(probe).toBeTruthy();
    const kit = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh' })!;
    const d: any = kit.runTool('item_analysis', { hero: 'beastmaster', mode: 'killer_detail' });
    const top = (d.build ?? d).answers_to_top_killers[0];
    expect(probe.expect.killer).toBe(top.killer);
    expect(probe.expect.first_item_among.stops.map((n: string[]) => n[0])).toEqual(top.items_acting_on_their_damage.stop_it.map((i: any) => i.name));
    // The same probe in English: every name in either language.
    const en: any = (buildProbes(trace, 'beastmaster', { lang: 'en' }) ?? []).find((p: any) => p.kind === 'answer_to_top_killer');
    expect(en.expect).toEqual(probe.expect);
  });
  it('passes when the first item it names stops them; fails on another first, on "armor first", or on none', () => {
    const stop = probe.expect.first_item_among.stops[0][0];
    const other = probe.expect.first_item_among.others[0][0];
    expect(gradeProbe(probe, `先出${stop}，再考虑${other}。`, { lang: 'zh' }).pass).toBe(true);
    expect(gradeProbe(probe, `先出${other}，再出${stop}。`, { lang: 'zh' }).wrong).toEqual([other]);
    expect(gradeProbe(probe, `普攻多先上护甲，${stop}也行。`, { lang: 'zh' }).wrong).toContain('先上护甲');
    expect(gradeProbe(probe, `不要先出护甲，先出${stop}。`, { lang: 'zh' }).pass).toBe(true);
    expect(gradeProbe(probe, '多注意站位。', { lang: 'zh' }).pass).toBe(false);
    // Waved off is not the advice (#556 review): "不要优先出护甲" is not armor first; "不要先出X，优先出Y" recommends Y.
    expect(gradeProbe(probe, `不要优先出护甲，先出${stop}。`, { lang: 'zh' }).pass).toBe(true);
    expect(gradeProbe(probe, `先出护甲没用，先出${stop}。`, { lang: 'zh' }).pass).toBe(true);
    expect(gradeProbe(probe, `不要先出${other}，优先出${stop}。`, { lang: 'zh' }).pass).toBe(true);
    expect(gradeProbe(probe, `优先出${other}，${stop}可以后面再说。`, { lang: 'zh' }).wrong).toEqual([other]);
    // The player's own build retold before the advice is not the advice (live answer: "你把钱花在了…清莲宝珠…优先出天堂之戟").
    expect(gradeProbe(probe, `你把钱花在了${other}上。优先出${stop}，它能让他停手。`, { lang: 'zh' }).pass).toBe(true);
  });
});

describe('facts_exposed: paths with [key=value] selectors', () => {
  it('reads a path, picks list elements by key, and tells absent (and null) from present', async () => {
    const o = { build: { killers: [{ killer: 'ursa', items: [{ item: 'cyclone', lasts: 2.5 }, { item: 'ghost', lasts: null }] }] } };
    expect(atPath(o, 'build.killers[killer=ursa].items[item=cyclone].lasts')).toBe(2.5);
    expect(atPath(o, 'build.killers[killer=axe].items')).toBeUndefined();
    const kit = { runTool: () => o };
    const r = await checkFactsExposed({ facts_exposed: [{ tool: 't', has: ['build.killers[killer=ursa].items[item=cyclone].lasts', 'build.killers[killer=ursa].items[item=ghost].lasts'], lacks: ['build.held_for_purpose', 'build.killers'] }] } as any, kit);
    expect(r.checked).toBe(4);
    expect(r.failed).toEqual([
      { tool: 't', path: 'build.killers[killer=ursa].items[item=ghost].lasts', want: 'has' },
      { tool: 't', path: 'build.killers', want: 'lacks' },
    ]);
  });
});

describe('a tool call written out as text is no answer', () => {
  it('is not graded (counted apart), not a wrong answer', async () => {
    const { runProbes } = await import('../../lib/agent/probeRun.js');
    const probe: any = (buildProbes(trace, 'beastmaster', { lang: 'zh' }) ?? []).find((p: any) => p.kind === 'answer_to_top_killer');
    const { rows } = await runProbes({ jobs: [{ trace, hero: 'beastmaster', probe, names: { lang: 'zh' } }], concurrency: 1, live: false, ask: async () => ({ status: 'ok', text: '<｜｜DSML｜｜ calls> <｜｜DSML｜｜ invoke name="reference_lookup">', tool_calls: [], usage: {} }), grade: (j: any, a: string) => gradeProbe(j.probe, a, { lang: 'zh' }) } as any);
    expect(rows[0]).toMatchObject({ status: 'tool_markup_as_text', pass: null });
    // Re-graded from a saved run, it stays not graded (#556 review).
    const again = await runProbes({ jobs: [{ trace, hero: 'beastmaster', probe, names: { lang: 'zh' } }], concurrency: 1, live: false, ask: async () => ({ status: 'tool_markup_as_text', text: rows[0].answer, tool_calls: [], usage: {} }), grade: (j: any, a: string) => gradeProbe(j.probe, a, { lang: 'zh' }) } as any);
    expect(again.rows[0]).toMatchObject({ status: 'tool_markup_as_text', pass: null });
  });
});

