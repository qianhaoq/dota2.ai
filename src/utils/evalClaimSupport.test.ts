import { describe, expect, it } from 'vitest';
import { collectFacts } from '../../lib/agent/deepReview.js';
import { claimSupportOf } from '../../lib/agent/evalReview.js';
import { evaluate } from '../../scripts/eval-review.mjs';

const refs = collectFacts([{ rows: [
  { ref: 'fight:2', t: 600, damage: 2200, share: 0.5, duration_s: 11, kills: 3 },
  { ref: 'fight:3', t: 720, damage: 4600, assists: 6 },
] }]).refs;
const card = (claim: string, ...keys: string[]) => ({
  claim, title: '12:00', evidence: keys.map((key) => ({ refs: [key], fact: '12:00 4600 damage', clock: '12:00' })),
});

describe('claim support in a finding’s own records (#623)', () => {
  it('counts mentions only in the claim, never borrowing another card, evidence prose or an uncited result', () => {
    expect(claimSupportOf([
      card('10:00 2200 damage. At 12:00 another 4600.', 'fight:2', 'fight:2'),
      card('12:00 4600. 4600.', 'fight:3'),
      card('10:00 2200.', 'unknown'),
      card('10:00 2200.'),
    ], refs)).toEqual({ numbers: 6, supported_numbers: 3, clocks: 5, supported_clocks: 2 });
  });

  it('uses all surviving citations, normalizes the verifier’s figures and ignores positions and handles', () => {
    expect(claimSupportOf([
      card('4 号位 10:03 打了 2.2k，50％，11 秒内 3 次。12:00 有 6 次助攻（fight:123）。', 'fight:2', 'fight:3'),
    ], refs)).toEqual({ numbers: 5, supported_numbers: 5, clocks: 2, supported_clocks: 2 });
  });

  it('does not use a count as seconds, an unrelated number as a percent or an ID as a count', () => {
    expect(claimSupportOf([card('10:04 3 秒，3%，2 次。', 'fight:2')], refs))
      .toEqual({ numbers: 3, supported_numbers: 0, clocks: 1, supported_clocks: 0 });
    expect(claimSupportOf([], undefined)).toBeNull();
  });

  it('does not promote a hidden child into its parent summary', () => {
    const summary = collectFacts([{ ref: 'fight', ref_scope: 'summary', rows: [{ ref: 'fight:8', damage: 8943, t: 847 }] }]).refs;
    expect(claimSupportOf([card('14:07 8943', 'fight')], summary)).toMatchObject({ supported_numbers: 0, supported_clocks: 0 });
    expect(claimSupportOf([card('14:07 8943', 'fight:8')], summary)).toMatchObject({ supported_numbers: 1, supported_clocks: 1 });
  });

  it('separates an overview’s own counts from IDs, durations, damage and child rows without changing verification', () => {
    const summary = collectFacts([{
      ref: 'overview', ref_scope: 'summary', game_mode: 22, my_deaths_total: 7, duration: 11,
      gold_by_source: { kills: 31 }, fights_total: 13,
      rows: [{ ref: 'fight:1', kills: 17 }, { assists: 9 }],
    }]).refs;
    const score = (n: number) => claimSupportOf([card(`You had ${n} deaths.`, 'overview')], summary)?.supported_numbers;
    expect(score(22)).toBe(0);
    for (const n of [11, 31, 17]) expect(score(n)).toBe(0);
    for (const n of [7, 13, 2, 9]) expect(score(n)).toBe(1);
    // Do not expand the verifier's count pool just to supply an offline diagnostic.
    expect(summary.get('overview')?.counts).toEqual(new Set());
  });

  it('uses a summary’s original list size after truncation and honors typed counts', () => {
    const summary = collectFacts([{
      ref: 'casts', ref_scope: 'summary', entries: [{ ref: 'cast:1' }, { ref: 'cast:2' }],
      truncated_list: { field: 'entries', kept: 2, total: 14 }, __facts: { counts: [19] },
    }]).refs;
    expect(claimSupportOf([card('2 次。14 次。19 次。', 'casts')], summary))
      .toMatchObject({ numbers: 3, supported_numbers: 2 });
  });

  it('cannot recover truncated records by looking them up in the original trace', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ ref: `fight:${i}`, damage: 20000 + i, t: i * 60 }));
    const finding = card('29:00 20029', 'fight:29');
    expect(claimSupportOf([finding], collectFacts([{ rows }]).refs)).toMatchObject({ supported_numbers: 1, supported_clocks: 1 });
    expect(claimSupportOf([finding], collectFacts([{ rows }], { maxToolChars: 512 }).refs))
      .toEqual({ numbers: 1, supported_numbers: 0, clocks: 1, supported_clocks: 0 });
  });

  it('pools mentions across measured reviews, with old, malformed and empty samples distinct', () => {
    const row = (version: number, claim_support?: object | null) => ({
      match_id: '9100904020', hero: 'beastmaster', lang: 'zh', version, stored: { review: {}, verification: { claim_support } },
    });
    const out = evaluate([
      row(1), row(1, { numbers: 1, supported_numbers: 2, clocks: 0, supported_clocks: 0 }),
      row(2, claimSupportOf([card('No figures')], refs)),
      row(3), row(3, claimSupportOf([card('10:00', 'fight:2')], refs)),
      row(3, claimSupportOf([card('2400 4600 7800', 'fight:2')], refs)),
    ], new Map(), { allVersions: true });
    expect(out.by_version?.p1).toMatchObject({ claim_support_reviews: 0, claim_numbers: null, claim_local_support_rate: null });
    expect(out.by_version?.p2).toMatchObject({ claim_support_reviews: 1, claim_numbers: 0, claim_local_support_rate: null });
    expect(out.latest).toMatchObject({
      claim_support_reviews: 2, claim_numbers: 3, claim_supported_numbers: 0,
      claim_clocks: 1, claim_supported_clocks: 1, claim_local_support_rate: 0.25,
    });
  });
});
