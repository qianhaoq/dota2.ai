import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { momentFrames } from '../../lib/agent/moment.js';
import { homeFight } from '../../scripts/home-fight.mjs';
import clip from './homeFight.json';

it('ships just the offline projection of the same matchup and timestamps as the replay service', () => {
  expect(clip).toEqual(homeFight());
  expect(clip.frames.map(f => f.t)).toEqual(Array.from({ length: 16 }, (_, i) => 1644 + i));
  expect(clip.heroes.filter(h => h.side === 'me').map(h => h.hero)).toEqual(['beastmaster']);
  for (const labels of Object.values(clip.names)) {
    expect(Object.keys(labels).sort()).toEqual(clip.heroes.map(h => h.hero).sort());
  }
});

it('uses replay events for the three stops and the first whole sample after the cast and death', () => {
  const url = new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url);
  const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(url)).toString()));
  const window = momentFrames(trace, { hero: 'beastmaster', t: 1647, before: 3, after: 12 })!;
  if ('error' in window) throw new Error(window.error);
  expect(window.place).toBe('dire_bot_lane');
  expect(window.casts).toContainEqual(expect.objectContaining({
    hero: 'beastmaster', ability: 'beastmaster_primal_roar', target: 'phantom_assassin', t: 1647.4,
  }));
  expect(window.deaths).toContainEqual(expect.objectContaining({ t: 1653.3, hero: 'skywrath_mage' }));
  expect(window.deaths).toContainEqual(expect.objectContaining({ t: 1658.2, hero: 'phantom_assassin' }));
  const pa = clip.heroes.findIndex(h => h.hero === 'phantom_assassin');
  const sample = (t: number) => clip.frames.find(f => f.t === t)!.samples[pa];
  expect(sample(1648)[3] & 3).toBe(3);
  expect(sample(1658)[2]).toBe(1);
  expect(sample(1659)[2]).toBe(0);
});
