import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { combatLog } from '../../lib/agent/replayQuery.js';
import { heroStateAt, linkHeroNames, traceHeroIndex } from '../../packages/review-engine/src/trace/index.js';
import { cooldownLeft, dist, stateAt } from '../../packages/review-engine/src/trace/query.js';

const file = new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url);
const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(file)).toString()));
const frames = JSON.parse(readFileSync(new URL('../inkLesson/frames.json', import.meta.url), 'utf8'));
const bm = 'beastmaster', sky = 'skywrath_mage', pa = 'phantom_assassin', nec = 'necrolyte';
const seat = (hero: string) => traceHeroIndex(trace, hero);

// Check the shipped board against the exact live sample, never a neighbouring second.
function sample(t: number, hero: string) {
  const point = stateAt(trace, seat(hero), t);
  expect(point).toMatchObject({ t, alive: true });
  const frame = frames[t][hero];
  expect(frame).toMatchObject({ x: point!.x, y: point!.y, alive: true });
  expect(heroStateAt(trace, seat(hero), t)).toMatchObject({ hp_pct: frame.pct });
  return frame;
}
const distance = (t: number, a: string, b: string) => dist(sample(t, a), sample(t, b));

function checkLog(from: number, to: number, rows: object[], kinds = ['cast', 'item_use', 'effect', 'death']) {
  const log = combatLog(trace, { from, to, kinds });
  if ('error' in log) throw new Error(log.error);
  for (const row of rows) expect(log.rows).toContainEqual(expect.objectContaining(row));
}

describe('Beastmaster lesson · match 9100904020', () => {
  it('25:13 → 25:21 · who is close enough to threaten Undying changes', () => {
    expect(distance(1513, bm, 'undying')).toBe(493);
    expect(distance(1513, bm, sky)).toBe(2622);
    expect(distance(1521, bm, 'undying')).toBe(998);
    expect(distance(1521, nec, 'undying')).toBe(78);
    checkLog(1519, 1524, [
      { t: 1519.6, by: 'dark_willow', ability: 'dark_willow_terrorize' },
      { t: 1519.8, by: bm, ability: 'beastmaster_primal_roar', target: 'axe' },
      { t: 1520.1, by: 'dark_willow', effect_kind: 'fear', on: 'axe' },
      { t: 1523.1, by: nec, ability: 'necrolyte_reapers_scythe', target: 'undying' },
    ]);
    checkLog(1524, 1524, [{ from: nec, to: 'undying', source: 'necrolyte_reapers_scythe', amount: 786 }], ['damage']);
  });

  it('27:40 · Scythe precedes Storm Hammer, then Sven hits two heroes', () => {
    expect(sample(1659, 'sven').pct).toBe(92);
    checkLog(1660, 1662, [
      { t: 1660.3, by: nec, ability: 'necrolyte_reapers_scythe', target: 'undying' },
      { t: 1660.8, by: 'sven', ability: 'sven_storm_bolt', target: nec },
      { t: 1661.2, by: 'sven', effect_kind: 'stun', on: nec },
      { t: 1661.2, by: 'sven', effect_kind: 'stun', on: 'venomancer' },
    ]);
    checkLog(1663, 1663, [
      { from: 'sven', to: 'mirana', source: 'attack', amount: 771 },
      { from: 'sven', to: 'venomancer', source: 'sven_great_cleave', amount: 814 },
    ], ['damage']);
    expect(sample(1664, 'sven').pct).toBe(42);
    expect(sample(1664, 'venomancer').pct).toBe(9);
  });

  it('30:25 → 30:33 · Roar and Hammer are spent before the jump and bash', () => {
    checkLog(1825, 1834, [
      { t: 1825.6, by: bm, ability: 'beastmaster_primal_roar', target: nec },
      { t: 1826.5, hero: nec, killer: 'sven' },
      { t: 1827.9, by: 'sven', ability: 'sven_storm_bolt', target: 'venomancer' },
      { t: 1828.6, by: 'axe', effect_kind: 'taunt', on: 'sven' },
      { t: 1832.9, by: pa, ability: 'phantom_assassin_phantom_strike', target: sky },
      { t: 1833, by: pa, effect: 'modifier_bashed', on: sky },
      { t: 1833.7, hero: sky, killer: pa },
    ]);
    expect(distance(1831, bm, sky)).toBe(1400);
    checkLog(1831, 1832, [
      { t: 1831, from: bm, to: 'axe', source: 'attack', amount: 31 },
      { t: 1832, from: bm, to: 'axe', source: 'attack', amount: 56 },
      { t: 1831, from: 'axe', to: bm, source: 'item_blade_mail', amount: 91 },
      { t: 1832, from: 'axe', to: bm, source: 'item_blade_mail', amount: 94 },
    ], ['damage']);
    for (const ability of ['beastmaster_primal_roar', 'beastmaster_wild_axes', 'beastmaster_summon_raptor']) {
      expect(cooldownLeft(trace.abilities[seat(bm)][ability], 1831)).toBeGreaterThan(0);
    }
    expect(cooldownLeft(trace.abilities[seat('sven')].sven_storm_bolt, 1831)).toBeGreaterThan(0);
  });

  it('33:27 vs 39:13 · same target and ready Mystic Flare, different distances and support', () => {
    for (const t of [2007, 2353]) {
      expect(heroStateAt(trace, seat(sky), t, { ultimate: 'skywrath_mage_mystic_flare' }))
        .toMatchObject({ place: 'dire_base', ultimate: { ready: true } });
      expect(sample(t, sky)).toMatchObject({ pct: 100, flare: 0 });
    }
    expect(distance(2007, sky, 'axe')).toBe(2249);
    expect(distance(2010, sky, 'axe')).toBe(1170);
    expect(distance(2353, sky, 'axe')).toBe(6383);
    expect(heroStateAt(trace, seat('sven'), 2007, { ultimate: 'sven_gods_strength' }))
      .toMatchObject({ place: 'dire_bot_lane', hp_pct: 98, ultimate: { ready: true } });
    expect(distance(2007, 'sven', 'axe')).toBe(4540);
    expect(distance(2353, 'sven', 'axe')).toBe(590);
    expect(distance(2353, 'sven', bm)).toBe(567);
    expect(sample(2353, 'sven')).toMatchObject({ pct: 57, bkb: 8 });
    expect(heroStateAt(trace, seat('sven'), 2353)).toMatchObject({ place: 'dire_top_lane', black_king_bar_ready: false });
    const bkb = trace.items[seat('sven')].item_black_king_bar;
    expect(bkb.held[0][0]).toBe(2066.7);
    expect(Math.round(cooldownLeft(bkb, 2353)!)).toBe(8);
    checkLog(2007, 2012, [
      { t: 2007.4, by: bm, ability: 'beastmaster_primal_roar', target: 'axe' },
      { t: 2010.2, by: sky, ability: 'skywrath_mage_mystic_flare' },
      { t: 2011.2, hero: 'axe', killer: sky },
    ]);
  });

  it('39:03 → 39:15 · Axe is still on cooldown at Roar, close to ready when PA jumps', () => {
    checkLog(2343, 2357, [
      { t: 2343, by: 'axe', effect_kind: 'taunt', on: 'sven' },
      { t: 2353.8, by: bm, ability: 'beastmaster_primal_roar', target: 'axe' },
      { t: 2354.8, by: sky, item: 'item_tpscroll' },
      { t: 2355.3, by: pa, ability: 'phantom_assassin_phantom_strike', target: 'sven' },
      { t: 2356.5, hero: 'sven', killer: pa },
    ]);
    const call = trace.abilities[seat('axe')].axe_berserkers_call;
    expect(call.cd).toContainEqual([2343.2, 2355.2, expect.any(Number)]);
    expect(cooldownLeft(call, 2353.8)).toBeGreaterThan(0);
    expect(cooldownLeft(call, 2355.3)).toBe(0);
  });
});
