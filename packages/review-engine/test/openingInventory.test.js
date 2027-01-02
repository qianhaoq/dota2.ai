import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../src/trace/index.js';
import { reviewToolkit } from '../../../lib/agent/deepReview.js';

// #904: the purchase log and the first inventory sample start at different
// times. They can also have different coverage for two heroes of the same game.
const file = new URL('./fixtures/trace-9100904020.json.gz', import.meta.url);
const replay = linkHeroNames(JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')));

function inspect(trace, hero) {
  const kit = reviewToolkit({ trace, hero, lang: 'en', webSearch: null });
  const lane = kit.runTool('lane_report', { hero }).how_the_lane_went;
  const timeline = kit.runTool('item_analysis', { hero, mode: 'timeline' });
  return { lane, timeline, item: key => timeline.items.find(row => row.item === key) };
}

describe('opening inventory and purchase evidence in match 9100904020 (#904)', () => {
  it('keeps Mirana’s starting items separate from her recorded Magic Wand purchase', () => {
    const seat = replay.heroes.findIndex(h => h.key === 'mirana');
    const npc = replay.names.indexOf(replay.heroes[seat].npc);
    expect(npc).toBeGreaterThanOrEqual(0);
    for (const key of ['item_magic_stick', 'item_tango', 'item_ward_sentry']) {
      expect(replay.items[seat][key].held[0][0]).toBe(0);
    }
    expect(replay.purchases.filter(([t, buyer]) => buyer === npc && t < 0)).toEqual([]);

    const { lane, item } = inspect(replay, 'mirana');
    expect(lane.lane_consumables_0_10.by_item).toEqual({ magic_wand: 1 });
    expect(lane.lane_consumables_0_10.total_purchases).toBe(1);
    expect(item('magic_stick')).toMatchObject({
      first_held: { t: 0 }, first_purchased: null, delivery_delay_seconds: null,
    });
    expect(item('magic_wand')).toMatchObject({
      first_purchased: { t: 185.9, source: 'components' }, first_held: { t: 222.4 },
    });
  });

  it('keeps Sven’s actual pre-horn purchases and counts repeated purchases once per log row', () => {
    const { lane, item } = inspect(replay, 'sven');
    expect(lane.lane_consumables_0_10.by_item).toEqual({ tango: 4, faerie_fire: 1 });
    expect(item('quelling_blade')).toMatchObject({
      first_purchased: { t: -84.4, source: 'direct' }, first_held: { t: 0 }, delivery_delay_seconds: null,
    });

    const afterHorn = inspect({ ...replay, purchases: replay.purchases.filter(([t]) => t >= 0) }, 'sven');
    expect(afterHorn.lane.lane_consumables_0_10.by_item).toEqual({ tango: 3 });
    expect(afterHorn.item('quelling_blade')).toMatchObject({ first_held: { t: 0 }, first_purchased: null });
  });

  it('can report possession but no purchase times or counts when a legacy trace lacks a shop log', () => {
    const { lane, timeline, item } = inspect({ ...replay, purchases: undefined }, 'mirana');
    expect(lane.lane_consumables_0_10).toBeNull();
    expect(lane.gaps).toContainEqual({ topic: 'lane_consumables_0_10', reason: 'no_purchases_in_trace' });
    expect(timeline.gaps).toContainEqual(expect.objectContaining({ topic: 'item_purchases' }));
    expect(item('magic_stick')).toMatchObject({ first_held: { t: 0 }, first_purchased: null });
    expect(item('magic_wand')).toMatchObject({ first_purchased: null, delivery_delay_seconds: null });
  });

  it('preserves purchases when the inventory source is absent', () => {
    const { lane } = inspect({ ...replay, items: undefined }, 'sven');
    expect(lane.lane_consumables_0_10.by_item).toEqual({ tango: 4, faerie_fire: 1 });
    expect(lane.lane_consumables_0_10.total_purchases).toBe(5);
  });
});
