import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { DEEP_REVIEW_PROMPT_VERSION, deepReviewSystem, englishWords, runDeepReview, sentenceFacts, verifyReview, NUMBERS_PER_SENTENCE } from '../../lib/agent/deepReview.js';
import { styleOf } from '../../lib/agent/evalReview.js';
import { runTraceTool } from '../../packages/review-engine/src/trace/index.js';

/** How a review reads: English words left in a Chinese review, and sentences carrying more numbers than a reader keeps. */

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const lane = runTraceTool(trace, 'death_context', { hero: 'beastmaster', index: 1 }, { perspective: 'beastmaster' }) as any;
const finding = (extra: any = {}) => ({ title: '对线期的阵亡', claim: '你在对线期阵亡。', evidence: [{ refs: ['death:beastmaster:1'], fact: '对线期阵亡。' }], actions: [{ when: '敌方压线时', do: '退到塔后。', why: '避免对线期阵亡。' }], ...extra });
const defaultGamePlan = {
  main_reason: 'your_play',
  why: '对线期阵亡拖慢了节奏。',
  tempo_check: [
    { phase: 'early', should: '对线期控制血线。', actual: '对线期阵亡。', evidence: [{ refs: ['death:beastmaster:1'], fact: '对线期阵亡。' }] },
    { phase: 'mid', should: '中期保持谨慎站位。', actual: '对线期阵亡后需要更谨慎。', evidence: [{ refs: ['death:beastmaster:1'], fact: '对线期阵亡。' }] },
  ],
};
const review = (extra: any = {}) => ({ verdict: '对线期送了。', highlights: [], findings: [finding()], game_plan: defaultGamePlan, blind_spots: [], ...extra });
const notes = (r: any, kind: string) => verifyReview(r, [lane]).problems.filter((p: any) => p.kind === kind);

describe('englishWords', () => {
  it('finds non-loanword English words of three letters or more, and allows standard Chinese Dota loanwords & abbreviations', () => {
    expect(englishWords('这条线是 lost，对位 typical，打完 Roshan 拿了 Aegis。')).toEqual(['lost', 'typical', 'Roshan', 'Aegis']);
    // Standard Chinese Dota loanwords (gank, farm, push, carry, smoke, blink, stack, pull, solo, lotus, buff, debuff, combo, wave, split, mid, pos).
    expect(englishWords('中期先 smoke 去 gank，carry 补 farm 再 push，拉野 stack 和 pull 后拿 Lotus，注意 buff/debuff 和 combo。')).toEqual([]);
    // Abbreviations (BKB, TP, GPM) and names that are the same in Chinese are not leaks.
    expect(englishWords('没有 BKB，TP 也没带，GPM 落后；数据来自 OpenDota 和 STRATZ，Valve 的 Dota。')).toEqual([]);
    expect(englishWords('原始咆哮穿过了黑皇杖。')).toEqual([]);
    // A name the site itself writes with Latin letters in Chinese is the name.
    expect(englishWords('Eul的神圣法杖没出。')).toEqual([]);
    // An ability's English description quoted whole.
    expect(englishWords('它的效果是 Prevents target from attacking for 3 seconds。')).toEqual(['Prevents', 'target', 'from', 'attacking', 'for', 'seconds']);
    for (const not of [null, undefined, 7, {}]) expect(englishWords(not as any)).toEqual([]);
  });
});

describe('sentenceFacts', () => {
  it('counts the times and numbers each sentence states', () => {
    expect(sentenceFacts('你 11 次死亡里 7 次死在她手上，44% 的伤害是她的普攻。之后没有再出装备。30:26 那场你到了。')).toEqual([
      { sentence: '你 11 次死亡里 7 次死在她手上，44% 的伤害是她的普攻。', facts: 3 },
      { sentence: '之后没有再出装备。', facts: 0 },
      { sentence: '30:26 那场你到了。', facts: 1 },
    ]);
    expect(NUMBERS_PER_SENTENCE).toBe(2);
    expect(sentenceFacts('')).toEqual([]);
    expect(sentenceFacts(undefined as any)).toEqual([]);
  });
});

describe('the check asks once about how a review reads', () => {
  it('names non-loanword English words left in a Chinese review, wherever they stand, and removes nothing for them', () => {
    const r = review({
      verdict: '这条线是 lost。',
      game_plan: {
        ...defaultGamePlan,
        tempo_check: [
          { phase: 'mid', should: '打完肉山后稳住推进。', actual: '打完肉山之后 tempo 断了，属于 awkward 推进。', evidence: [{ refs: ['death:beastmaster:1'], fact: '对线期阵亡。' }] },
          defaultGamePlan.tempo_check[1],
        ],
      },
      blind_spots: ['Vision 数据不可用。'],
      findings: [finding({ claim: '这组对位算 favoured，这局是 typical 的。', evidence: [{ refs: ['death:beastmaster:1'], fact: '效果是 Prevents target from attacking。' }] })],
    });
    expect(notes(r, 'english').map((p: any) => [p.where, p.index, p.text])).toEqual([
      ['verdict', 0, 'lost'], ['blind_spots', 0, 'Vision'], ['finding', 0, 'favoured, typical, Prevents, target, from, attacking'], ['plan_tempo', 0, 'tempo, awkward'],
    ]);
    const check = verifyReview(r, [lane]);
    expect(check.problems.filter((p: any) => p.kind === 'english').every((p: any) => p.soft === true)).toBe(true);
    expect(check.unsupported.findings.size).toBe(0);
    expect(check.ok).toBe(false);
    expect(check.hardOk).toBe(true);
    // A review written in English is not a Chinese review with English in it.
    expect(notes({ verdict: 'The lane was lost.', findings: [finding({ title: 'Lane deaths', claim: 'You died in the lane.', actions: [{ when: 'Lane pushed', do: 'Back off.', why: 'Avoid death.' }], evidence: [{ refs: ['death:beastmaster:1'], fact: 'Died in the lane.' }] })], blind_spots: [] }, 'english')).toEqual([]);
    // Abbreviations are not asked about.
    expect(notes(review({ verdict: '没有 BKB，TP 也没带。' }), 'english')).toEqual([]);
    // Nor what is not prose yet: hero/place keys, tool keys, and record handles.
    const named = { hero_names: { sven: '斯温', phantom_assassin: '幻影刺客' }, place_names: { river_mid: '河道中路' } };
    const withNames = (r: any) => verifyReview(r, [lane, named]).problems.filter((p: any) => p.kind === 'english');
    expect(withNames(review({ verdict: 'sven 在 river_mid 被 phantom_assassin 杀了。' }))).toEqual([]);
    expect(withNames(review({ verdict: '这次阵亡（death:beastmaster:1）no_ally_within_2200。' }))).toEqual([]);
    // A hero of another game, or a key written as a word of a sentence, is still English in a Chinese review.
    expect(withNames(review({ verdict: 'lion 的打法是 lost。' })).map((p: any) => p.text)).toEqual(['lion, lost']);
    // A whole line in English, where the language check already names it, is named once — by that check.
    const whole = verifyReview(review({
      highlights: [
        { title: 'Good farm', detail: 'Good farm overall' },
        { title: '补刀稳', detail: '补刀是 good 的' },
      ],
    }), [lane]).problems.filter((p: any) => p.where === 'highlight');
    expect(whole.map((p: any) => [p.index, p.kind, p.text])).toEqual([
      [0, 'language', 'Good farm'],
      [0, 'language', 'Good farm overall'],
      [1, 'english', 'good'],
    ]);
  });

  it('the eval still counts dense sentences; the check names English words and no longer asks about density (#405)', () => {
    const r = { lang: 'zh', ...review({ verdict: '这条线是 lost，你 11 次死亡里 7 次死在她手上，44% 是普攻。' }) };
    const s = styleOf({ review: r });
    expect(s.english).toMatchObject({ words: 1, examples: ['lost'] });
    expect(s.top.dense).toBe(1);
    expect(notes(r, 'english')).toHaveLength(1);
    expect(notes(r, 'dense')).toEqual([]);
  });
});

describe('the repair round and the prompt', () => {
  it('soft-only style notes do NOT burn an LLM repair round, while a hard error bundles soft notes into the repair prompt', async () => {
    const call = (name: string, args: any, id: string) => ({ id, name, args });
    const said = review({ verdict: '这条线是 lost。' });

    // Soft-only notes ship whole in 2 turns without burning a repair round (`hardOk === true`).
    const softReplies = [
      { toolCalls: [call('death_context', { hero: 'beastmaster', index: 1 }, 'b')] },
      { toolCalls: [call('submit_review', said, 's1')] },
    ];
    const softSeen: any[] = []; let j = 0;
    const softComplete = async (o: any) => { softSeen.push(JSON.parse(JSON.stringify(o))); return softReplies[Math.min(j++, softReplies.length - 1)]; };
    const softOut: any = await runDeepReview({ complete: softComplete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(softSeen).toHaveLength(2);
    expect(softOut.status).toBe('ok');
    expect(softOut.review.verdict).toBe('这条线是 lost。');
    expect(softOut.verification).toMatchObject({ repaired: false, dropped: 0 });
    expect(softOut.verification.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'verdict', kind: 'english', text: 'lost', soft: true }),
      expect.objectContaining({ where: 'whole_review', kind: 'unnamed', text: '幻影刺客 (phantom_assassin)', soft: true }),
    ]));

    // Hard problem present alongside soft notes: triggers 1 repair round and bundles soft notes into the repair prompt.
    const withHard = review({ verdict: '19:44 这条线是 lost。' });
    const replies = [
      { toolCalls: [call('death_context', { hero: 'beastmaster', index: 1 }, 'b')] },
      { toolCalls: [call('submit_review', withHard, 's1')] },
      { toolCalls: [call('submit_review', said, 's2')] },
    ];
    const seen: any[] = []; let i = 0;
    const complete = async (o: any) => { seen.push(JSON.parse(JSON.stringify(o))); return replies[Math.min(i++, replies.length - 1)]; };
    const out: any = await runDeepReview({ complete, trace, hero: 'beastmaster', lang: 'zh' });
    const repair = JSON.parse(seen[2].messages.at(-1).content);
    expect(repair.problems).toEqual([
      { in: 'verdict', text: '19:44', why: expect.stringContaining('not in any tool result') },
      { in: 'verdict', text: 'lost', why: expect.stringContaining('these English words stand in a Chinese review') },
      { in: 'whole_review', text: '幻影刺客 (phantom_assassin)', why: expect.stringContaining('never calls it by this name') },
    ]);
    expect(repair.problems[1].why).toContain('Roshan is 肉山');
    expect(seen).toHaveLength(3);
    expect(out.status).toBe('ok');
    expect(out.review.verdict).toBe('这条线是 lost。');
    expect(out.review.findings).toHaveLength(1);
    expect(out.verification).toMatchObject({ repaired: true, dropped: 0 });
    expect(DEEP_REVIEW_PROMPT_VERSION).toBeGreaterThanOrEqual(121);
    expect(deepReviewSystem('zh')).toContain('natural Dota 2 Chinese');
  });
});
