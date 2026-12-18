import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ANSWERS } from '../../lib/data/reference/knowledge.js';
import { answersByPro, itemLifts, proItemsLine } from '../../lib/data/reference/matchups.js';

const DATA = JSON.parse(readFileSync(path.join(process.cwd(), 'lib/data/reference/data/item-vs.json'), 'utf8'));
const NAMES = JSON.parse(readFileSync(path.join(process.cwd(), 'lib/data/reference/data/names.json'), 'utf8'));
const TIDE = 29; const URSA = 70; const AXE = 2; const BANE = 3;

describe('item-vs.json snapshot', () => {
  it('keeps only real lifts, biggest first, at most four per pair', () => {
    const { min_games: minN, min_lift: minLift, top } = DATA.rule;
    for (const [h, row] of Object.entries(DATA.item_vs) as [string, Record<string, [string, number, number, number][]>][]) {
      expect(NAMES.heroes[h], h).toBeTruthy();
      for (const [v, list] of Object.entries(row)) {
        expect(NAMES.heroes[v], v).toBeTruthy();
        expect(list.length).toBeLessThanOrEqual(top);
        list.forEach(([, rate, base, n], i) => {
          expect(n).toBeGreaterThanOrEqual(minN);
          expect(rate - base).toBeGreaterThanOrEqual(minLift - 0.001); // rates are rounded to 3 places
          if (i) expect(list[i - 1][1] - list[i - 1][2]).toBeGreaterThanOrEqual(rate - base - 0.001);
        });
      }
    }
  });
});

describe('item-vs.json: only items still sold in the current patch (review #199)', () => {
  it('filters at generation by what current-patch pro games bought; removed items never appear', () => {
    expect(DATA.source).toMatch(/finished items seen in \d+\.\d+ pro matches/);
    expect(DATA.available_in).toBe(NAMES.patch);
    const listed = new Set(Object.values(DATA.item_vs).flatMap((row: any) => Object.values(row).flatMap((l: any) => l.map((x: any) => x[0]))));
    // Removed in 7.42 but still in names.json (historical entries are kept there).
    expect(NAMES.items.helm_of_the_overlord).toBeTruthy();
    expect(listed.has('helm_of_the_overlord')).toBe(false);
    expect(itemLifts(38, 3).map((x) => x.key)).not.toContain('helm_of_the_overlord'); // Beastmaster vs Bane, the case from review
  });
});

describe('itemLifts / answersByPro', () => {
  it("reads pro Tidehunter's Eul's Scepter against Ursa from the snapshot", () => {
    // The pair's lifts as the snapshot has them that day: how many there are and which comes first move with the
    // pro games (Eul's stood alone on 12-02 and on 12-18), so nothing here counts on its place.
    const lifts = itemLifts(TIDE, URSA);
    expect(lifts).toEqual(DATA.item_vs[TIDE][URSA].map(([key, rate, base, n]: [string, number, number, number]) => ({ key, rate, base, n })));
    expect(lifts.map((x) => x.key), "Eul's no longer stands out for pro Tidehunter against Ursa: read the pair again").toContain('cyclone');
    expect(itemLifts(TIDE, 99999)).toEqual([]);
    const said = lifts.map((x) => `${Math.round(x.rate * 100)}% 出了${NAMES.items[x.key].zh}（平时 ${Math.round(x.base * 100)}%）`);
    expect(said.join('')).toContain('出了Eul的神圣法杖');
    expect(proItemsLine(NAMES.heroes[TIDE], NAMES.heroes[URSA], lifts)!.zh)
      .toBe(`职业比赛里潮汐猎人对上熊战士（${DATA.since} 以来 ${lifts[0].n} 场）：${said.join('，')}`);
  });

  it('moves the answer pros measurably reach for to the front, and adds nothing that is not an answer', () => {
    const answers = ANSWERS.disable.core;
    expect(answers.indexOf('lotus_orb')).toBeGreaterThan(0);
    const { ordered, lifted } = answersByPro(AXE, [{ id: BANE }], answers);
    expect(ordered[0]).toBe('lotus_orb');
    expect(lifted.get('lotus_orb')).toMatchObject({ key: 'lotus_orb', vs: { id: BANE } });
    expect([...ordered].sort()).toEqual([...answers].sort());
    // No pro data for the pair: the curated order stands.
    expect(answersByPro(AXE, [{ id: 99999 }], answers).ordered).toEqual(answers);
  });

  it('a pro answer on the other role\'s list comes first; an item on no answer list never does (owner, 2026-11-27)', () => {
    // Eul's is on the physical support list only: a core Tidehunter's list leaves it out, and pros build it against Ursa.
    const core = ANSWERS.physical.core; const pool = [...new Set([...ANSWERS.physical.core, ...ANSWERS.physical.support])];
    expect(core).not.toContain('cyclone');
    expect(pool).toContain('cyclone');
    expect(answersByPro(TIDE, [{ id: URSA }], core).ordered[0]).not.toBe('cyclone');
    const withPool = answersByPro(TIDE, [{ id: URSA }], core, pool);
    expect(withPool.ordered[0]).toBe('cyclone');
    expect(withPool.ordered.slice(1)).toEqual(core);
    // Helm of the Dominator is built more by pro Beastmasters against Necrophos, but it answers nothing on any list.
    expect(itemLifts(38, 36).map((x) => x.key)).toContain('helm_of_the_dominator');
    const all = Object.values(ANSWERS).flatMap((r: any) => [...r.core, ...r.support]);
    expect(all).not.toContain('helm_of_the_dominator');
    expect(answersByPro(38, [{ id: 36 }], ANSWERS.magic.core, [...ANSWERS.magic.core, ...ANSWERS.magic.support]).ordered).not.toContain('helm_of_the_dominator');
  });
});
