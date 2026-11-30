import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { reviewToolkit } from '../../lib/agent/deepReview.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { economyOverview } from '../../lib/agent/economyOverview.js';
import { collectFacts } from '../../lib/agent/review/verify.js';
import { AGENT_DEFAULTS } from '../../lib/agent/loop.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const H = 'beastmaster';
const card = (ref: string) => resolveRef(trace, ref, { hero: H, lang: 'zh', match })!.record as any;

// #537: economy_and_tempo ran to 53 000 characters and the model reads 40 000 — progressive, not cut.
describe('economy_and_tempo for the review model: progressive', () => {
  const kit = reviewToolkit({ trace, hero: H, lang: 'zh', match })!;

  it('without ref: each section summary whole, every child record as a row, under what the model reads', async () => {
    const got: any = await kit.runTool('economy_and_tempo', { hero: H });
    expect(JSON.stringify(got).length).toBeLessThan(AGENT_DEFAULTS.maxToolChars);
    const farm = card(`farm:${H}`); const win = card(`window:${H}`); const tempo = card(`tempo:${H}`);
    expect(got.farm.my_idle_stretches_after_10_00).toEqual(farm.my_idle_stretches_after_10_00);
    expect(got.windows.my_team_gold_lead_at).toEqual(win.my_team_gold_lead_at);
    expect(got.tempo.buildings_total).toEqual(tempo.buildings_total);
    // This fixture's replay has no gold log: farm stretches are unknown (null) and stay so.
    expect(got.farm).not.toHaveProperty('stretches');
    // Every window and phase is there as a row, and each row's ref opens its record.
    expect(got.windows.windows.length).toBe(win.windows_total.my_team + win.windows_total.enemy);
    expect(got.tempo.phases.length).toBe(tempo.phases_total);
    for (const r of [...got.windows.windows, ...got.tempo.phases]) expect(card(r.ref).ref).toBe(r.ref);
    expect(got.open_one_in_full).toMatch(/ref/);
  });

  it('every value in a row is its full record\'s own; per-hero tables keep only the player', async () => {
    const got: any = await kit.runTool('economy_and_tempo', { hero: H });
    const rows = [...(got.farm.stretches ?? []), ...(got.farm.windows ?? []), ...(got.windows.windows ?? []), ...(got.tempo.phases ?? [])];
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      const full = card(r.ref);
      for (const [k, v] of Object.entries(r)) {
        if (k === 'me') { for (const [kk, vv] of Object.entries(v as any)) expect(vv).toEqual(full[kk][H]); continue; }
        if (k === 'buildings_your_team_took_count') { expect(v).toEqual(Array.isArray(full.buildings_your_team_took) ? full.buildings_your_team_took.length : full.buildings_your_team_took); continue; }
        if (k === 'enemy_big_items_in_the_last_180s' || k === 'my_team_big_items_in_the_last_180s') {
          expect(v).toEqual(Array.isArray(full[k]) ? full[k].map((x: any) => x.name ?? x.item ?? x.ref) : full[k]);
          continue;
        }
        if (['fights', 'big_items_finished', 'hero_most_time_in'].includes(k)) continue;
        expect(v).toEqual(full[k]);
      }
      expect(r).not.toHaveProperty('gained');
      expect(r).not.toHaveProperty('last_hits');
    }
    // PR-B: enemy_big_items_in_the_last_180s must survive windowRow when my_team's lead window closed.
    const enemyEnded = got.windows.windows.find((w: any) => Array.isArray(w.enemy_big_items_in_the_last_180s) && w.enemy_big_items_in_the_last_180s.length > 0);
    expect(enemyEnded).toBeTruthy();
  });

  it('with ref: that record in full (including farm:b/i refs and parent gaps), as its evidence card opens it; other refs are refused', async () => {
    const ref = `phase:${H}:2`;
    const got: any = await kit.runTool('economy_and_tempo', { hero: H, ref });
    for (const [k, v] of Object.entries(card(ref))) expect(got[k]).toEqual(v);
    // PR-B: farm:<hero>:b<n> (buildings) and farm:<hero>:i<n> (idle stretches) open in full via ECONOMY_REF.
    const fullFarm = await kit.runTool('economy_and_tempo', { hero: H }) as any;
    const bRef = fullFarm.farm.buildings_your_team_took?.[0]?.ref;
    if (bRef) {
      const bGot: any = await kit.runTool('economy_and_tempo', { hero: H, ref: bRef });
      expect(bGot.ref).toBe(bRef);
      expect(bGot.error).toBeUndefined();
    }
    const iRef = fullFarm.farm.my_idle_stretches_after_10_00?.longest_stretches?.[0]?.ref;
    if (iRef) {
      const iGot: any = await kit.runTool('economy_and_tempo', { hero: H, ref: iRef });
      expect(iGot.ref).toBe(iRef);
      expect(iGot.error).toBeUndefined();
      // Parent farm gaps (no gold log in fixture 9100904020) are preserved for the LLM when opening a child ref.
      expect(Array.isArray(iGot.gaps) && iGot.gaps.length > 0).toBe(true);
    }
    expect((await kit.runTool('economy_and_tempo', { hero: H, ref: `death:${H}:1` }) as any).error).toBe('unknown_ref');
  });

  it('each row keeps its numeric time, so evidence citing it keeps its clock', async () => {
    const got: any = await kit.runTool('economy_and_tempo', { hero: H });
    const refs = (collectFacts([got]) as any).refs;
    for (const r of [...(got.farm.stretches ?? []), ...(got.windows.windows ?? [])]) expect(refs.get(r.ref)?.at).toBe(card(r.ref).t ?? card(r.ref).from);
  });

  it('absent stays absent; an error passes through', () => {
    expect(economyOverview({ error: 'unknown_hero' }, H)).toEqual({ error: 'unknown_hero' });
    const r: any = economyOverview({ tempo: { phases: [{ ref: 'phase:a:1', clock: '0:00–10:00' }] } }, 'a');
    expect(r.tempo.phases[0]).toEqual({ ref: 'phase:a:1', clock: '0:00–10:00' });
    expect(economyOverview({ farm: { stretches: null, windows: null } }, 'a').farm).toEqual({ stretches: null, windows: null });
    expect(economyOverview({ farm: { gaps: [] } }, 'a').farm).toEqual({ gaps: [] });
  });
});
