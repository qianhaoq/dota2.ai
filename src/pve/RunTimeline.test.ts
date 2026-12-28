import { describe, expect, it } from 'vitest';
import { directDamageShares } from '../../packages/review-engine/src/trace/directDamage.js';
import { compareSource } from './RunTimeline';
import type { LiveBattle } from './BattleView';

const fight = (damage: LiveBattle['damage']): LiveBattle => ({ boss: 'morphling', time: 125, items: null, used: null, damage });

describe('two fights by the same player', () => {
  it('counts unlabeled damage but never treats two missing sources as the same skill', () => {
    const before = fight([{ source: 'a', amount: 10 }, { source: null, amount: 30 }]);
    const after = fight([{ source: 'a', amount: 12 }, { source: 'a', amount: 13 }, { source: null, amount: 15 }]);
    expect(compareSource(after, before)).toMatchObject({ source: 'a', before: 25, now: 62.5 });
    expect(compareSource(fight([{ source: null, amount: 60 }]), before)).toBeNull();
    expect(compareSource(fight([{ source: 'b', amount: 55 }]), before)).toBeNull();
    expect(after.damage![0].amount).toBe(12);
  });

  it('withdraws the percentages with an unmeasured hit, missing record or zero denominator', () => {
    const before = fight([{ source: 'assassinate', amount: 11 }]);
    for (const damage of [null, [], ...[0, NaN, -2, Infinity].map(amount => [{ source: 'assassinate', amount }])]) {
      expect(directDamageShares(damage)).toBeNull();
      expect(compareSource(fight(damage), before)).toBeNull();
      expect(compareSource(before, fight(damage))).toBeNull();
    }
    expect(directDamageShares([...before.damage!, { source: null, amount: NaN }])).toBeNull();
    expect(compareSource(before)).toBeNull();
  });
});
