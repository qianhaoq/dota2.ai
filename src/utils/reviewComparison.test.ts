import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { reviewToolkit } from '../../lib/agent/deepReview.js';

const fixture = (kind: string) => JSON.parse(gunzipSync(
  readFileSync(new URL('../../packages/review-engine/test/fixtures/' + kind + '-9100904020.json.gz', import.meta.url)),
).toString());
const replay = () => linkHeroNames(fixture('trace'));
function kit(trace: any, hero = 'beastmaster') {
  const toolkit = reviewToolkit({ trace, hero, lang: 'zh', webSearch: null });
  if (!toolkit) throw new Error('Missing hero in fixture: ' + hero);
  return toolkit;
}
const pa = 'phantom_assassin';

it('recomputes the distance of the named pair with no interpolation or substitute when a sample is gone', () => {
  const t = replay();
  const q = { mode: 'distance', hero: 'beastmaster', against: pa, from: 2515, to: 2516 };
  const first = kit(t).runTool('replay_query', q);
  expect(first.samples.map((r: any) => r.distance)).toEqual([1047, 257]);
  const seat = t.heroes.findIndex((h: any) => h.key === pa);
  t.states[seat].x[2515 - t.t0] = null;
  const second = kit(t, pa).runTool('replay_query', { mode: 'ref', ref: first.ref });
  expect(second).toMatchObject({ side: 'enemy', against_side: 'me', samples: [{ distance: null }, { distance: 257 }] });
  expect(second.gaps).toContainEqual(expect.objectContaining({ topic: 'distance' }));
  expect(kit(t).runTool('replay_query', { ...q, from: 2400 })).toMatchObject({ error: 'window_too_long' });
  expect(kit(t).runTool('replay_query', { ...q, hero: pa })).toMatchObject({ error: 'two_distinct_heroes_required' });
});

it('preserves direction and gold source, refuses partial minute windows, and withdraws the difference if one side lacks rows', () => {
  const t = replay();
  const recorded = fixture('gold');
  expect(recorded.match_id).toEqual(t.match_id);
  t.gold = recorded.gold.map(([m, h, r, z]: any[]) => [m, t.names.indexOf(h), r, z]);
  const q = { mode: 'compare', hero: 'sven', against: pa, from: '25:00', to: '33:00' };
  const first = kit(t, 'sven').runTool('replay_query', q);
  expect(first).toMatchObject({ side: 'me', against_side: 'enemy',
    first_minus_second: { lane_plus_neutrals: 293, hero_kills_and_assists: -3051 } });
  expect(kit(t).runTool('replay_query', { ...q, from: 1506 })).toMatchObject({ error: 'whole_minutes_required' });
  t.gold = t.gold.filter((row: number[]) => t.names[row[1]] !== 'npc_dota_hero_' + pa);
  const second = kit(t).runTool('replay_query', { mode: 'ref', ref: first.ref });
  expect(second).toMatchObject({ first: first.first, second: null, first_minus_second: null,
    gaps: [{ hero: pa, topic: 'gold' }] });
});

it('distinguishes a taunt from a stun and its logged impact from control samples', () => {
  const t = replay();
  const hero = 'beastmaster';
  const state = (at: number) => kit(t).runTool('game_state', { hero, at }).my_team.heroes
    .find((h: any) => h.hero === 'sven').observed_controls;
  const { rows } = kit(t).runTool('replay_query', { mode: 'log', from: 1828, to: 1833, kinds: ['effect'] });
  expect(rows).toContainEqual(expect.objectContaining({ by: 'axe', on: 'sven', t: 1828.6, kind: 'effect', effect_kind: 'taunt' }));
  expect(state(1829)).toEqual([{ kind: 'taunted', from: 1828.8, until: 1831.7 }]);
  expect(state(1832)).toBeNull();
  t.controls = null;
  expect(state(1829)).toBeNull();
});
