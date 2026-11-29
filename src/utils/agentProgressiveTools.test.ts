import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { reviewToolkit } from '../../lib/agent/deepReview.js';
import { shortenForModel, SHORTEN_AT } from '../../lib/agent/review/toolkit.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { AGENT_DEFAULTS } from '../../lib/agent/loop.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

// A tool answer longer than the model reads (40 000 characters) was cut where it stood: death_context with every death
// was 85 000 on 9091400302 and 127 000 on 9106692089, so the later deaths were never seen. Now the records are given
// shortened and any one is read in full by its ref.
describe('shortenForModel: a tool answer the model could not read whole', () => {
  it('reads under the limit the loop cuts at, and is left alone when it was short enough', () => {
    expect(SHORTEN_AT).toBeLessThan(AGENT_DEFAULTS.maxToolChars);
    const small = { tool: 'x', deaths: [{ ref: 'death:a:1', clock: '1:00', detail: { a: 1 } }] };
    expect(shortenForModel(small)).toBe(small);
  });

  it('shortens each record under a list of records to what it holds itself, top-level fields whole', () => {
    const big = {
      tool: 'death_context', ref: 'deaths:a', deaths_total: 3, killed_by: { b: 3 }, deaths_where: { in_fights: ['1:00', '2:00'] },
      deaths: [1, 2, 3].map((n) => ({ ref: `death:a:${n}`, n, clock: `${n}:00`, killer: 'b', in_a_fight: true, ready_not_cast: ['x'], nearby_fight: { ref: `fight:${n}`, deaths: [1, 2] }, snapshots: Array.from({ length: 50 }, () => ({ pad: 'y'.repeat(400) })) })),
    };
    const out: any = shortenForModel(big, 2000);
    expect(out.deaths_total).toBe(3);
    expect(out.killed_by).toEqual({ b: 3 });
    expect(out.deaths_where).toEqual({ in_fights: ['1:00', '2:00'] });
    expect(out.deaths[0]).toEqual({ ref: 'death:a:1', n: 1, clock: '1:00', killer: 'b', in_a_fight: true, ready_not_cast: ['x'], nearby_fight: { ref: 'fight:1' } });
    expect(out.shortened).toEqual({ records: 3, read_one_in_full: 'replay_query { mode: "ref", ref: "<its ref>" }' });
    expect(JSON.stringify(out).length).toBeLessThan(2000);
  });

  it('an answer with no list of records to shorten is left as it is, even when long', () => {
    const long = { tool: 'x', note: 'z'.repeat(5000) };
    expect(shortenForModel(long, 1000)).toBe(long);
  });

  it('death_context on the fixture: every death is listed, each by its ref, and the summary is whole', async () => {
    const kit = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh', match })!;
    // The summary the waiting screen and goals read (evidence.js `deaths:<hero>`), built with the review's own context.
    const full: any = resolveRef(trace, 'deaths:beastmaster', { hero: 'beastmaster', lang: 'zh', match })!.record;
    const got: any = await kit.runTool('death_context', { hero: 'beastmaster' });
    expect(JSON.stringify(got).length).toBeLessThanOrEqual(AGENT_DEFAULTS.maxToolChars);
    expect(got.deaths.map((d: any) => d.ref)).toEqual(Array.from({ length: full.deaths_total }, (_, i) => `death:beastmaster:${i + 1}`));
    expect(got.deaths_total).toBe(full.deaths_total);
    // Every list the tool gives under deaths_where is the summary's own (the summary adds two of its own for goals).
    expect(Object.keys(got.deaths_where).length).toBeGreaterThan(5);
    for (const [k, v] of Object.entries(got.deaths_where)) expect(v).toEqual(full.deaths_where[k]);
    expect(got.killed_by).toEqual(full.killed_by);
  });
});

describe('replay_query mode "ref": one record in full, the one an evidence card opens', () => {
  const kit = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh', match })!;
  it('a death, a fight and an unknown ref', async () => {
    for (const ref of ['death:beastmaster:3', 'fights:beastmaster:2']) {
      const got: any = await kit.runTool('replay_query', { mode: 'ref', ref });
      const card = resolveRef(trace, ref, { hero: 'beastmaster', lang: 'zh', match })!;
      expect(got.ref).toBe(ref);
      expect(got.clock ?? got.at ?? null).toEqual(card.record.clock ?? card.record.at ?? null);
    }
    expect(await kit.runTool('replay_query', { mode: 'ref', ref: 'nope:x' })).toMatchObject({ error: 'unknown_ref' });
    expect(await kit.runTool('replay_query', { mode: 'ref' })).toMatchObject({ error: 'ref_required' });
  });
  it('log and track still need from and to', async () => {
    expect(await kit.runTool('replay_query', { mode: 'log' })).toMatchObject({ error: 'from_and_to_required' });
    expect(await kit.runTool('replay_query', { mode: 'track', hero: 'beastmaster', from: 10 })).toMatchObject({ error: 'from_and_to_required' });
  });
});
