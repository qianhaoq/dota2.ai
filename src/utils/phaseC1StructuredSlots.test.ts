import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  formatSlotValue,
  materializeReviewSlots,
  resolveSlotPath,
  shouldUseStructuredSlots,
} from '../../lib/agent/review/slotRender.js';
import { verifyReview } from '../../lib/agent/review/verify.js';
import { runDeepReview } from '../../lib/agent/review/run.js';
import { parseRunArgs } from '../../lib/agent/evalRun.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';

const trace = linkHeroNames(JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

describe('Phase C / PR-C1: structured slot rendering pilot', () => {
  it('resolves primitive dot/index paths strictly and rejects missing/null/prototype/non-primitive paths', () => {
    const rec = {
      ref: 'deaths:beastmaster',
      deaths_total: 11,
      killed_by: { phantom_assassin: 7 },
      items: [{ clock: '16:56', gold: 2250 }],
      missing_field: null,
    };
    expect(resolveSlotPath(rec, 'deaths_total')).toEqual({ ok: true, value: 11 });
    expect(resolveSlotPath(rec, 'killed_by.phantom_assassin')).toEqual({ ok: true, value: 7 });
    expect(resolveSlotPath(rec, 'items.0.clock')).toEqual({ ok: true, value: '16:56' });
    expect(resolveSlotPath(rec, 'items.0.gold')).toEqual({ ok: true, value: 2250 });

    // Unknown != false: null/absent fields MUST fail, never coerce to 0 or "none"
    expect(resolveSlotPath(rec, 'missing_field')).toEqual({ ok: false, reason: 'missing_or_null' });
    expect(resolveSlotPath(rec, 'nonexistent')).toEqual({ ok: false, reason: 'missing_or_null' });
    expect(resolveSlotPath(rec, 'items.9.clock')).toEqual({ ok: false, reason: 'missing_or_null' });
    expect(resolveSlotPath(rec, 'killed_by')).toEqual({ ok: false, reason: 'non_primitive' });
    // Prototype pollution blocked
    expect(resolveSlotPath(rec, '__proto__.toString')).toEqual({ ok: false, reason: 'invalid_path' });
    expect(resolveSlotPath(rec, 'constructor.name')).toEqual({ ok: false, reason: 'invalid_path' });
  });

  it('formats slot values deterministically across clock, gold, percent, count, and all 4 UI languages', () => {
    expect(formatSlotValue(1826, 'clock', 'en')).toEqual({ ok: true, text: '30:26' });
    expect(formatSlotValue('16:56', 'clock', 'zh')).toEqual({ ok: true, text: '16:56' });
    expect(formatSlotValue(-4500, 'gold', 'en')).toEqual({ ok: true, text: '-4,500' });
    // Explicit scale separation: `percent` is percentage points (1 -> "1%", NEVER "100%"); `share` is 0..1 fraction.
    expect(formatSlotValue(1, 'percent', 'en')).toEqual({ ok: true, text: '1%' });
    expect(formatSlotValue(51.4, 'percent', 'en')).toEqual({ ok: true, text: '51.4%' });
    expect(formatSlotValue(0.514, 'share', 'en')).toEqual({ ok: true, text: '51.4%' });
    expect(formatSlotValue(0.5, 'share', 'ru')).toEqual({ ok: true, text: '50%' });
    expect(formatSlotValue(1, 'share', 'en')).toEqual({ ok: true, text: '100%' });
    expect(formatSlotValue(1.5, 'share', 'en')).toEqual({ ok: false, reason: 'out_of_range' });
    expect(formatSlotValue(-0.1, 'share', 'en')).toEqual({ ok: false, reason: 'out_of_range' });
    expect(formatSlotValue(11, 'count', 'es')).toEqual({ ok: true, text: '11' });
    expect(formatSlotValue(true, 'raw', 'zh')).toEqual({ ok: true, text: '是' });
    expect(formatSlotValue(false, 'raw', 'ru')).toEqual({ ok: true, text: 'нет' });
    expect(formatSlotValue(true, 'raw', 'es')).toEqual({ ok: true, text: 'sí' });
    expect(formatSlotValue('oops', 'gold', 'en')).toEqual({ ok: false, reason: 'not_a_number' });
  });

  it('materializes structured slots in evidence[] and highlights.headline with zero hallucinations and rejects un-cited/null slots', () => {
    const sources = [
      {
        ref: 'deaths:beastmaster',
        deaths_total: 11,
        killed_by: { phantom_assassin: 7 },
        null_stat: null,
      },
      {
        ref: 'fights:beastmaster:3',
        clock: '30:26',
        my_team_gold_lead_before: -4500,
      },
    ];

    const review = {
      verdict: 'You had 11 deaths, 7 to Phantom Assassin.',
      highlights: [
        {
          title: 'Survived early skirmish',
          detail: 'You stayed active around 30:26.',
          headline: { ref: 'fights:beastmaster:3', path: 'clock', format: 'clock', label: 'turning fight' },
          evidence: [
            {
              refs: ['fights:beastmaster:3'],
              fact: 'At {{at}}, team gold lead was {{lead}}.',
              slots: [
                { key: 'at', ref: 'fights:beastmaster:3', path: 'clock', format: 'clock' },
                { key: 'lead', ref: 'fights:beastmaster:3', path: 'my_team_gold_lead_before', format: 'gold' },
              ],
            },
          ],
        },
      ],
      findings: [
        {
          title: 'Repeated deaths to Phantom Assassin',
          claim: 'Phantom Assassin killed you 7 times out of 11 deaths.',
          headline: { ref: 'deaths:beastmaster', path: 'killed_by.phantom_assassin', format: 'count', label: 'deaths to PA' },
          evidence: [
            {
              refs: ['deaths:beastmaster'],
              fact: 'You died {{total}} times total, {{pa}} times to Phantom Assassin.',
              slots: [
                { key: 'total', ref: 'deaths:beastmaster', path: 'deaths_total', format: 'count' },
                { key: 'pa', ref: 'deaths:beastmaster', path: 'killed_by.phantom_assassin', format: 'count' },
              ],
            },
          ],
          actions: [{ when: 'Before Phantom Assassin commits', do: 'Play behind your frontline and hold defensive items.', why: 'Avoid getting burst first.' }],
        },
      ],
      game_plan: {
        main_reason: 'enemy_play',
        why: 'Phantom Assassin snowballed with 7 kills on you.',
        tempo_check: [
          {
            phase: 'mid',
            should: 'Contest fights before falling behind.',
            actual: 'Around 30:26 the deficit grew.',
            evidence: [
              {
                refs: ['fights:beastmaster:3'],
                fact: 'Fight at {{t}} started at {{g}} gold.',
                slots: [
                  { key: 't', ref: 'fights:beastmaster:3', path: 'clock', format: 'clock' },
                  { key: 'g', ref: 'fights:beastmaster:3', path: 'my_team_gold_lead_before', format: 'gold' },
                ],
              },
            ],
          },
          {
            phase: 'late',
            should: 'Survive burst in late fights.',
            actual: 'Focus on surviving burst.',
            evidence: [{ refs: ['deaths:beastmaster'], fact: '11 deaths total.' }],
          },
        ],
      },
      blind_spots: ['No vision data.'],
    };

    const checked: any = verifyReview(review, sources, [], { requireStructure: true, lang: 'en' });
    expect(checked.hardOk).toBe(true);
    expect(checked.problems).toEqual([]);
    expect(checked.slotStats).toEqual({ attempted: 8, resolved: 8, failed: 0 });
    expect(checked.headlines.highlights.has(0)).toBe(true);
    expect(checked.headlines.findings.has(0)).toBe(true);
    expect(checked.materializedReview.highlights[0].headline).toEqual({
      value: '30:26',
      label: 'turning fight',
      slot: { ref: 'fights:beastmaster:3', path: 'clock', format: 'clock' },
    });
    expect(checked.materializedReview.highlights[0].evidence[0].fact).toBe('At 30:26, team gold lead was -4,500.');
    expect(checked.materializedReview.findings[0].evidence[0].rendered_slots).toHaveLength(2);

    // Reject un-cited ref in headline & null path in evidence slot (never ships {{x}} or null -> 0)
    const badSlotReview = {
      ...review,
      highlights: [
        {
          ...review.highlights[0],
          headline: { ref: 'deaths:beastmaster', path: 'deaths_total', format: 'count', label: 'uncited' },
        },
      ],
      findings: [
        {
          ...review.findings[0],
          evidence: [
            {
              refs: ['deaths:beastmaster'],
              fact: 'Null stat was {{bad}}.',
              slots: [{ key: 'bad', ref: 'deaths:beastmaster', path: 'null_stat', format: 'count' }],
            },
          ],
        },
      ],
    };
    const badCheck: any = verifyReview(badSlotReview, sources, [], { requireStructure: true, lang: 'en' });
    expect(badCheck.hardOk).toBe(false);
    expect(badCheck.headlines.highlights.has(0)).toBe(false);
    expect(badCheck.unsupported.evidence.get(0)?.has(0)).toBe(true);
    expect(badCheck.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'highlight_headline', kind: 'slot', soft: true }),
      expect.objectContaining({ where: 'finding_evidence', index: 0, item: 0, kind: 'slot' }),
    ]));
  });

  it('ships deterministically rendered slots end-to-end in runDeepReview and supports opt-in --structured-slots flag', async () => {
    expect(shouldUseStructuredSlots({ env: {} })).toBe(false);
    expect(shouldUseStructuredSlots({ env: { AGENT_STRUCTURED_SLOTS: '1' } })).toBe(true);
    expect(shouldUseStructuredSlots({ structuredSlots: true, env: {} })).toBe(true);
    expect(parseRunArgs(['--traces', 't', '--out', 'o', '--structured-slots'])?.structuredSlots).toBe(true);

    const seenSystems: string[] = [];
    let step = 0;
    const complete = async ({ system }: any) => {
      seenSystems.push(system);
      step += 1;
      if (step === 1) {
        return {
          toolCalls: [{ id: 'c1', name: 'death_context', args: { hero: 'beastmaster' } }],
          usage: { input: 40, output: 15 },
        };
      }
      return {
        toolCalls: [{
          id: 's1',
          name: 'submit_review',
          args: {
            verdict: 'You had 11 deaths, 7 to Phantom Assassin.',
            highlights: [{
              title: 'Tracked total deaths',
              detail: 'You had 11 deaths across the game.',
              headline: { ref: 'deaths:beastmaster', path: 'deaths_total', format: 'count', label: 'deaths' },
              evidence: [{
                refs: ['deaths:beastmaster'],
                fact: 'Total deaths: {{d}} ({{pa}} to Phantom Assassin).',
                slots: [
                  { key: 'd', ref: 'deaths:beastmaster', path: 'deaths_total', format: 'count' },
                  { key: 'pa', ref: 'deaths:beastmaster', path: 'killed_by.phantom_assassin', format: 'count' },
                ],
              }],
            }],
            findings: [],
            game_plan: {
              main_reason: 'enemy_play',
              why: 'Phantom Assassin killed you 7 times.',
              tempo_check: [
                { phase: 'mid', should: 'Limit deaths.', actual: 'You died 11 times.', evidence: [{ refs: ['deaths:beastmaster'], fact: 'You had {{d}} deaths.', slots: [{ key: 'd', ref: 'deaths:beastmaster', path: 'deaths_total', format: 'count' }] }] },
                { phase: 'late', should: 'Build defensively.', actual: 'Build defensively.', evidence: [{ refs: ['deaths:beastmaster'], fact: 'You had 11 deaths.' }] },
              ],
            },
            blind_spots: ['No vision data.'],
          },
        }],
        usage: { input: 60, output: 80 },
      };
    };

    const res: any = await runDeepReview({
      complete,
      trace,
      match,
      hero: 'beastmaster',
      lang: 'en',
      structuredSlots: true,
    });
    expect(res.status).toBe('ok');
    expect(seenSystems[0]).toContain('STRUCTURED SLOT PILOT');
    expect(res.review.highlights[0].headline).toEqual({
      value: '11',
      label: 'deaths',
      slot: { ref: 'deaths:beastmaster', path: 'deaths_total', format: 'count' },
    });
    expect(res.review.highlights[0].evidence[0].fact).toBe('Total deaths: 11 (7 to Phantom Assassin).');
    expect(res.review.highlights[0].evidence[0].rendered_slots).toEqual([
      { key: 'd', ref: 'deaths:beastmaster', path: 'deaths_total', format: 'count', value: '11' },
      { key: 'pa', ref: 'deaths:beastmaster', path: 'killed_by.phantom_assassin', format: 'count', value: '7' },
    ]);
    expect(res.review.game_plan.tempo_check[0].evidence[0].fact).toBe('You had 11 deaths.');
    expect(res.verification.structured_slots).toEqual({
      enabled: true,
      attempted: 4,
      resolved: 4,
      failed: 0,
    });

    // Confirm raw materializeReviewSlots leaves plain reviews untouched
    const plain = { verdict: 'ok', findings: [{ title: 't', claim: 'c', evidence: [{ refs: ['overview'], fact: '11 deaths.' }], fix: 'f' }] };
    const m = materializeReviewSlots(plain, [{ ref: 'overview', deaths: 11 }]);
    expect(m.review).toBe(plain);
    expect(m.problems).toEqual([]);
  });

  it('resolves slot paths across all returned projections sharing a ref regardless of tool-call order', () => {
    const windowProjection = { ref: 'item:beastmaster:pipe', clock: '29:08' };
    const timelineProjection = { ref: 'item:beastmaster:pipe', first_held: { clock: '29:08', sec: 1748 } };
    const review = {
      verdict: 'Pipe finished at 29:08.',
      findings: [{
        title: 'Pipe timing',
        claim: 'Pipe completed at 29:08.',
        headline: { ref: 'item:beastmaster:pipe', path: 'first_held.clock', format: 'clock', label: 'Pipe timing' },
        evidence: [{
          refs: ['item:beastmaster:pipe'],
          fact: 'Pipe completed at {{t}}.',
          slots: [{ key: 't', ref: 'item:beastmaster:pipe', path: 'first_held.clock', format: 'clock' }],
        }],
        fix: 'Prioritize Pipe earlier against magic burst.',
      }],
    };
    const m1 = materializeReviewSlots(review, [windowProjection, timelineProjection], { lang: 'en' });
    expect(m1.problems).toEqual([]);
    expect(m1.review.findings[0].evidence[0].fact).toBe('Pipe completed at 29:08.');
    expect(m1.review.findings[0].headline.value).toBe('29:08');

    const m2 = materializeReviewSlots(review, [timelineProjection, windowProjection], { lang: 'en' });
    expect(m2.problems).toEqual([]);
    expect(m2.review.findings[0].evidence[0].fact).toBe('Pipe completed at 29:08.');
  });

  it('excludes slot-invalid highlight evidence from heldRefs so headline cannot lean on dropped evidence', () => {
    const sources = [
      { ref: 'a', damage: 1234, missing_stat: null },
      { ref: 'b', hp_pct: 1 },
    ];
    const review = {
      verdict: 'Survived at 1% HP.',
      highlights: [{
        title: 'Clutch survival',
        detail: 'Held at 1% HP.',
        headline: { value: '1234', label: 'damage' },
        evidence: [
          {
            refs: ['a'],
            fact: 'Bad slot {{bad}} with 1234 damage.',
            slots: [{ key: 'bad', ref: 'a', path: 'missing_stat', format: 'count' }],
          },
          {
            refs: ['b'],
            fact: 'Survived at {{hp}} HP.',
            slots: [{ key: 'hp', ref: 'b', path: 'hp_pct', format: 'percent' }],
          },
        ],
      }],
      findings: [],
    };
    const checked: any = verifyReview(review, sources, [], { requireStructure: false, lang: 'en' });
    expect(checked.materializedReview.highlights[0].evidence[1].fact).toBe('Survived at 1% HP.');
    // Slot-invalid item `a` must NOT enter heldRefs -> headline `1234` backed only by `a` is rejected!
    expect(checked.headlines.highlights.has(0)).toBe(false);
    expect(checked.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'highlight_evidence', index: 0, item: 0, kind: 'slot' }),
      expect.objectContaining({ where: 'highlight_headline', index: 0, soft: true }),
    ]));
  });
});
