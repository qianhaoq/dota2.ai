import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { deepReviewSystem, planOf, planGapOf, runDeepReview, verifyReview, PLAN_REASONS, SUBMIT_REVIEW, DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/deepReview.js';
import { chatSystem, checkedPart } from '../../lib/agent/chat.js';
import { MOCK_REVIEW } from '../../scripts/mock-agent.mjs';

const SCOREBOARD = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const scripted = (replies: any[]) => { const seen: any[] = []; let i = 0; return { seen, complete: async (o: any) => { seen.push(JSON.parse(JSON.stringify(o))); return replies[Math.min(i++, replies.length - 1)]; } }; };
const call = (name: string, args: any, id: string) => ({ id, name, args });

const investigate = { toolCalls: [
  call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
  call('economy_and_tempo', { hero: 'beastmaster', sections: ['tempo', 'windows'] }, 'b'),
  call('economy_and_tempo', { hero: 'beastmaster', ref: 'phase:beastmaster:3' }, 'b3'),
  call('draft_and_timing', { hero: 'beastmaster' }, 'c'),
] };
const finding = {
  title: '咆哮没有留给幻影刺客的 BKB',
  claim: '10 次咆哮里只有 4 次给了幻影刺客。',
  actions: [{ when: '幻影刺客开启黑皇杖进场时', do: '把原始咆哮留给幻影刺客打断她的输出窗口', why: '原始咆哮无视减益免疫，是己方唯一稳定限制她的硬控' }],
  evidence: [{ refs: ['audit:beastmaster:primal_roar'], fact: '10 次咆哮里 4 次的目标是幻影刺客。' }],
};
const defaultTempoCheck = [
  {
    phase: 'mid',
    should: '赢下团战后立刻推进外塔兑现优势。',
    actual: '16 波团战里少死人的 6 波只有 22:57 后拆到建筑。',
    evidence: [{ refs: ['tempo:beastmaster'], fact: '16 波团战里你们少死人的 6 波，之后拆到建筑的只有 22:57 这 1 波。' }],
  },
  {
    phase: 'late',
    should: '守住中后期外塔节奏并把咆哮留给对面核心。',
    actual: '20:00 到 30:00 对面拆了 3 座塔（20:02、24:28、25:59），你们在 25:05 拆了 1 座。',
    evidence: [{ refs: ['phase:beastmaster:3'], fact: '20:00 到 30:00 对面拆了 3 座塔（20:02、24:28、25:59），你们在 25:05 拆了 1 座。' }],
  },
];
const plan = {
  main_reason: 'team_play',
  why: '你和 sven 几乎每波团都在，6 波少死人的团只换来 1 次建筑：不是你一个人的问题。',
  tempo_check: defaultTempoCheck,
  evidence: [
    { refs: ['tempo:beastmaster'], fact: '16 波团战里你们少死人的 6 波，之后拆到建筑的只有 22:57 这 1 波。' },
    { refs: ['phase:beastmaster:3'], fact: '20:00 到 30:00 对面拆了 3 座塔（20:02、24:28、25:59），你们在 25:05 拆了 1 座。' },
  ],
};
const review = (game_plan: any, extra: any = {}) => ({ verdict: '咆哮没有留给幻影刺客的 BKB。', highlights: [], findings: [finding], blind_spots: ['视野'], ...(game_plan === undefined ? {} : { game_plan }), ...extra });
const run = (replies: any[]) => { const m = scripted([investigate, ...replies]); return runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' }).then((r: any) => ({ r, m })); };
const submit = (r: any, id = 's') => ({ toolCalls: [call('submit_review', r, id)] });

describe('the game plan of a review (v149 single canonical schema)', () => {
  it('ships as written when rationale, tempo_check, and optional records hold, with heroes named and a clock per evidence item', async () => {
    const { r } = await run([submit(review(plan))]);
    expect(r.status).toBe('ok');
    expect(r.verification).toMatchObject({ repaired: false, first_pass_problems: 0 });
    expect(r.review.prompt_version).toBe(DEEP_REVIEW_PROMPT_VERSION);
    expect(r.review.game_plan).toEqual({
      main_reason: 'team_play',
      why: '你和 斯温 几乎每波团都在，6 波少死人的团只换来 1 次建筑：不是你一个人的问题。',
      tempo_check: [
        { phase: 'mid', should: defaultTempoCheck[0].should, actual: defaultTempoCheck[0].actual, evidence: [{ refs: ['tempo:beastmaster'], fact: defaultTempoCheck[0].evidence[0].fact }] },
        { phase: 'late', should: defaultTempoCheck[1].should, actual: defaultTempoCheck[1].actual, evidence: [{ refs: ['phase:beastmaster:3'], clock: '20:00', fact: defaultTempoCheck[1].evidence[0].fact }] },
      ],
      evidence: [{ refs: ['tempo:beastmaster'], fact: plan.evidence[0].fact }, { refs: ['phase:beastmaster:3'], clock: '20:00', fact: plan.evidence[1].fact }],
    });
    expect(r.review.findings).toHaveLength(1);
  });

  it('a review without a game plan omits game_plan cleanly when findings hold (and fails when empty), while optional top-level evidence failures drop only that evidence when tempo_check holds', async () => {
    const { r } = await run([submit(review(undefined)), submit(review(undefined), 's2')]);
    expect(r.status).toBe('ok');
    expect(r.review).not.toHaveProperty('game_plan');
    expect(r.verification.game_plan_missing).toBe('not_submitted');
    // Without game_plan AND without any verified findings/story/highlights -> fails cleanly as unverified.
    const emptyNoPlan = (await run([
      submit({ ...review(undefined), findings: [] }),
      submit({ ...review(undefined), findings: [] }, 's2'),
    ])).r;
    expect(emptyNoPlan.status).toBe('unverified');
    // Submitted with no tempo_check AND all-bad top-level evidence: entire plan drops and records why.
    const noTempoBadEv = (await run([
      submit(review({ ...plan, tempo_check: [], evidence: [{ refs: ['tempo:nobody'], fact: 'x' }] })),
      submit(review({ ...plan, tempo_check: [], evidence: [{ refs: ['tempo:nobody'], fact: 'x' }] }), 's2'),
    ])).r;
    expect(noTempoBadEv.status).toBe('ok');
    expect(noTempoBadEv.review).not.toHaveProperty('game_plan');
    expect(noTempoBadEv.verification.game_plan_missing).toBe('no_evidence_that_holds');
    // Submitted with valid tempo_check AND all-bad optional top-level evidence: drops ONLY the bad
    // top-level evidence instead of nuking the verified tempo_check backbone.
    const keptTempo = (await run([
      submit(review({ ...plan, evidence: [{ refs: ['tempo:nobody'], fact: 'x' }] })),
      submit(review({ ...plan, evidence: [{ refs: ['tempo:nobody'], fact: 'x' }] }), 's2'),
    ])).r;
    expect(keptTempo.status).toBe('ok');
    expect(keptTempo.review.game_plan).toMatchObject({ main_reason: 'team_play', evidence: [] });
    expect(keptTempo.review.game_plan.tempo_check).toHaveLength(2);
    // A plan that ships leaves no game_plan_missing field.
    const kept = (await run([submit(review(plan))])).r;
    expect(kept.review.game_plan).toBeTruthy();
    expect(kept.verification).not.toHaveProperty('game_plan_missing');
  });

  it('submit_review requires clean v154 fields and game_plan (main_reason + why, optional tempo_check)', () => {
    expect(SUBMIT_REVIEW.input_schema.required).toEqual(['verdict', 'highlights', 'findings', 'game_plan', 'blind_spots']);
    expect((SUBMIT_REVIEW.input_schema.properties as any).game_plan.required).toEqual(['main_reason', 'why']);
    expect((SUBMIT_REVIEW.input_schema.properties as any).game_plan.properties).not.toHaveProperty('against_your_plan');
  });

  it('a game_plan with tempo_check (no duplicate top-level evidence) ships cleanly while invalid evidence or bad why is caught', async () => {
    const slim = { main_reason: 'team_play', why: '你几乎每波团都在，6 波少死人的团只换来 1 次建筑：不是你一个人的问题。', tempo_check: defaultTempoCheck };
    const { r } = await run([submit(review(slim))]);
    expect(r.status).toBe('ok');
    expect(r.verification).toMatchObject({ repaired: false, first_pass_problems: 0 });
    expect(r.review.game_plan).toMatchObject({ main_reason: 'team_play', why: slim.why, evidence: [] });
    expect(r.review.game_plan.tempo_check).toHaveLength(2);
    expect(r.verification).not.toHaveProperty('game_plan_missing');

    const refs = new Map([['tempo:beastmaster', { at: null }], ['phase:beastmaster:3', { at: 1200 }]]);
    const slimNoTempo = { main_reason: 'team_play', why: slim.why };
    expect(planOf(slim, [], refs)).toMatchObject({ main_reason: 'team_play', why: slim.why, evidence: [] });
    expect(planGapOf(slim, [], refs)).toBeNull();
    // Without tempo_check, all-bad or malformed top-level evidence still rejects the whole plan.
    expect(planOf({ ...slimNoTempo, evidence: [{ refs: ['tempo:nobody'], fact: 'x' }] }, [{ where: 'plan_evidence', index: 0 }], refs)).toBeNull();
    expect(planGapOf({ ...slimNoTempo, evidence: [{ refs: ['tempo:nobody'], fact: 'x' }] }, [{ where: 'plan_evidence', index: 0 }], refs)).toBe('no_evidence_that_holds');
    expect(planOf({ ...slimNoTempo, evidence: 'tempo:beastmaster' }, [], refs)).toBeNull();
    expect(planGapOf({ ...slimNoTempo, evidence: 'tempo:beastmaster' }, [], refs)).toBe('no_evidence_that_holds');
    // With verified tempo_check rows, bad optional top-level evidence drops ONLY `evidence` while
    // planGapOf still flags `no_evidence_that_holds` so pass-1 repair gets asked to fix it.
    expect(planOf({ ...slim, evidence: [{ refs: ['tempo:nobody'], fact: 'x' }] }, [{ where: 'plan_evidence', index: 0 }], refs)).toMatchObject({
      main_reason: 'team_play',
      why: slim.why,
      evidence: [],
    });
    expect(planGapOf({ ...slim, evidence: [{ refs: ['tempo:nobody'], fact: 'x' }] }, [{ where: 'plan_evidence', index: 0 }], refs)).toBe('no_evidence_that_holds');
    expect(planOf({ ...slim, evidence: 'tempo:beastmaster' }, [], refs)).toMatchObject({
      main_reason: 'team_play',
      why: slim.why,
      evidence: [],
    });
    expect(planGapOf({ ...slim, evidence: 'tempo:beastmaster' }, [], refs)).toBe('no_evidence_that_holds');
    // If main_reason + why fail, planGapOf reports no_reason (PLAN_TEXTS index 0 = 'why');
    // unverified why/main_reason NEVER ship, while verified tempo_check rows are preserved.
    expect(planGapOf({ main_reason: 'bad_luck', why: 'x' }, [], refs)).toBe('no_reason');
    expect(planGapOf(slim, [{ where: 'plan', index: 0 }], refs)).toBe('no_reason');
    const withoutBadWhy = planOf(slim, [{ where: 'plan', index: 0 }], refs)!;
    expect(withoutBadWhy.main_reason).toBeUndefined();
    expect(withoutBadWhy.why).toBeUndefined();
    expect(withoutBadWhy.tempo_check).toHaveLength(2);

    // End-to-end repair round asks about no_reason when game_plan.why fails verification, and ships once repaired.
    const badSlim = { ...slim, why: '你们赢了 99 波团战。' };
    const repaired = await run([submit(review(badSlim), 's1'), submit(review(slim), 's2')]);
    expect(repaired.r.verification).toMatchObject({ repaired: true, problems: [] });
    expect(repaired.r.review.game_plan).toMatchObject({ main_reason: 'team_play', why: slim.why, evidence: [] });
    const asked = JSON.parse(repaired.m.seen[2].messages.at(-1).content);
    expect(asked.problems).toContainEqual(expect.objectContaining({ in: 'game_plan', text: 'no_reason' }));
  });

  it('a plan handed in that would be dropped is asked about once in the repair round, and ships when repaired (#388)', async () => {
    const bad = { ...plan, evidence: [{ refs: ['tempo:nobody'], fact: '无' }] };
    const { r, m } = await run([submit(review(bad), 's1'), submit(review(plan), 's2')]);
    expect(r.verification.repaired).toBe(true);
    expect(r.verification.first_pass_problems).toBeGreaterThan(0);
    expect(r.review.game_plan).toMatchObject({ main_reason: 'team_play' });
    expect(r.verification).not.toHaveProperty('game_plan_missing');
    const repairMsg = m.seen.flatMap((x: any) => x.messages ?? []).filter((x: any) => x.role === 'tool' && String(x.content).includes('unsupported_facts')).at(-1);
    const asked = JSON.parse(repairMsg.content);
    expect(asked.problems).toContainEqual(expect.objectContaining({ in: 'game_plan', text: 'no_evidence_that_holds', why: expect.stringContaining('would be left out of the review') }));
    // Still not repaired: optional bad top-level evidence is dropped cleanly while verified
    // main_reason, why, and tempo_check still ship; without tempo_check the entire game_plan drops.
    const stillWithTempo = (await run([submit(review(bad), 's1'), submit(review(bad), 's2')])).r;
    expect(stillWithTempo.status).toBe('ok');
    expect(stillWithTempo.review.game_plan).toMatchObject({ main_reason: 'team_play', evidence: [] });
    expect(stillWithTempo.review.game_plan.tempo_check).toHaveLength(2);
    const badNoTempo = { ...bad, tempo_check: [] };
    const stillNoTempo = (await run([submit(review(badNoTempo), 's1'), submit(review(badNoTempo), 's2')])).r;
    expect(stillNoTempo.status).toBe('ok');
    expect(stillNoTempo.review).not.toHaveProperty('game_plan');
    expect(stillNoTempo.verification.game_plan_missing).toBe('no_evidence_that_holds');
  });

  it('asks for a repair naming the field, then leaves out only what still fails', async () => {
    const wrong = {
      ...plan,
      evidence: [
        plan.evidence[0],
        { refs: ['phase:beastmaster:3'], fact: '20:00 到 30:00 对面拆了 12 座建筑。' },
        { refs: ['phase:beastmaster:42'], fact: '后期丢了高地。' },
      ],
    };
    const { r, m } = await run([submit(review(wrong), 's1'), submit(review(wrong), 's2')]);
    expect(r.status).toBe('ok');
    expect(r.verification.repaired).toBe(true);
    const asked = JSON.parse(m.seen[2].messages.at(-1).content);
    expect(asked.problems.map((p: any) => [p.in, p.text])).toEqual([
      ['game_plan.evidence 2', '12 (not in phase:beastmaster:3)'],
      ['game_plan.evidence 3', 'phase:beastmaster:42'],
    ]);
    expect(r.review.game_plan).toMatchObject({
      main_reason: 'team_play',
      why: '你和 斯温 几乎每波团都在，6 波少死人的团只换来 1 次建筑：不是你一个人的问题。',
      evidence: [{ refs: ['tempo:beastmaster'], fact: plan.evidence[0].fact }],
    });
    expect(r.review.findings).toHaveLength(1);
    expect(r.verification.dropped).toBe(0);
  });

  it('the reason is a judgment: it ships only with the sentence that argues it, and only as a known one', async () => {
    const noWhy = (await run([submit(review({ ...plan, why: '你们赢了 8 波团却没推。' }), 's1'), submit(review({ ...plan, why: '你们赢了 8 波团却没推。' }), 's2')])).r;
    expect(noWhy.status).toBe('ok');
    expect(noWhy.review.game_plan.main_reason).toBeUndefined();
    expect(noWhy.review.game_plan.why).toBeUndefined();
    expect(noWhy.review.game_plan.tempo_check).toHaveLength(2);
    const odd = (await run([submit(review({ ...plan, main_reason: 'bad_luck' }), 's1'), submit(review({ ...plan, main_reason: 'bad_luck' }), 's2')])).r;
    expect(odd.status).toBe('ok');
    expect(odd.review.game_plan.main_reason).toBeUndefined();
    expect(odd.review.game_plan.why).toBeUndefined();
    expect(odd.review.game_plan.tempo_check).toHaveLength(2);
    // Without verified tempo_check rows, invalid why or unknown main_reason drops the entire game_plan.
    const noWhyNoTempo = (await run([submit(review({ ...plan, tempo_check: [], why: '你们赢了 8 波团却没推。' }), 's1'), submit(review({ ...plan, tempo_check: [], why: '你们赢了 8 波团却没推。' }), 's2')])).r;
    expect(noWhyNoTempo.review).not.toHaveProperty('game_plan');
    expect(PLAN_REASONS).toEqual(['your_play', 'team_play', 'enemy_play', 'line_ups', 'unclear']);
  });

  it('planOf enforces ref limits and malformed input guards without against_your_plan', () => {
    const refs = new Map([['tempo:beastmaster', { at: null }], ['phase:beastmaster:3', { at: 1200 }]]);
    for (const bad of [null, undefined, 'a plan', 7]) expect(planOf(bad, [], new Map())).toBeNull();
    expect(planGapOf(null, [], refs)).toBe('not_submitted');
    expect(planOf({ ...plan, tempo_check: [], evidence: [{ refs: 'tempo:beastmaster', fact: 'x' }, { refs: ['tempo:beastmaster'] }, null] }, [], refs)).toBeNull();
    expect(planOf({ ...plan, evidence: [{ refs: 'tempo:beastmaster', fact: 'x' }, { refs: ['tempo:beastmaster'] }, null] }, [], refs)).toMatchObject({
      main_reason: 'team_play',
      why: plan.why,
      evidence: [],
    });
    // Problems elsewhere in the review do not touch the plan.
    expect(planOf(plan, [{ where: 'finding', index: 1 }], refs)).toMatchObject({ main_reason: 'team_play', why: plan.why });
    // At most four evidence items, each with at most three refs.
    const many = planOf({ ...plan, evidence: Array.from({ length: 6 }, () => ({ refs: ['tempo:beastmaster', 'a:1', 'b:2', 'c:3'], fact: 'x' })) }, [], refs)!;
    expect(many.evidence).toHaveLength(4);
    expect(many.evidence[0].refs).toHaveLength(3);
    // Refs are the strings the check read; an item left with none is dropped.
    const mixed = planOf({ ...plan, evidence: [{ refs: [7, 'tempo:beastmaster', null], fact: 'x' }, { refs: [7, {}], fact: 'y' }] }, [], refs)!;
    expect(mixed.evidence).toEqual([{ refs: ['tempo:beastmaster'], fact: 'x' }]);
    // against_your_plan is completely removed from canonical v149 output.
    expect(planOf({ ...plan, against_your_plan: 'fit well' }, [], refs)).not.toHaveProperty('against_your_plan');
  });

  it('is checked like the rest of the review: vision, and English in a Chinese review', () => {
    const kitSources = (r: any) => verifyReview(r, [], [], { lang: 'zh' }).problems.filter((p: any) => p.where.startsWith('plan'));
    expect(kitSources(review({ main_reason: 'team_play', why: '你们推塔时对面看不到你。', evidence: [] })).map((p: any) => [p.where, p.index, p.kind])).toEqual([['plan', 0, 'sight']]);
    expect(kitSources(review({ main_reason: 'team_play', why: 'You were away from the fights.', evidence: [] })).map((p: any) => [p.where, p.index, p.kind])).toEqual([['plan', 0, 'language']]);
    expect(kitSources(review('just text'))).toEqual([]);
    expect(kitSources(review({ why: 5, evidence: 'none' }))).toEqual([]);
  });

  it('the scripted review of the fixture server passes the same check, in all four languages', async () => {
    const fullInvestigate = [
      ...investigate.toolCalls,
      call('lane_report', { hero: 'beastmaster' }, 'l'),
      call('death_context', { hero: 'beastmaster', index: 9 }, 'd9'),
      call('immunity_windows', { hero: 'phantom_assassin', watch_hero: 'beastmaster', watch_ability: 'primal_roar' }, 'im'),
      call('fight_timeline', { from: 1805, to: 1860 }, 'ft'),
      call('item_analysis', { hero: 'beastmaster', mode: 'full' }, 'ia'),
    ];
    for (const lang of ['zh', 'en', 'ru', 'es'] as const) {
      const m = scripted([{ toolCalls: fullInvestigate }, submit((MOCK_REVIEW as any)[lang])]);
      const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang, match: SCOREBOARD });
      expect(r.verification.problems.filter((p: any) => p.where.startsWith('plan'))).toEqual([]);
    }
  });
});

describe('the prompts know the game plan', () => {
  it('the review prompt asks for it from the two tools, and says what it must not claim', () => {
    const s = deepReviewSystem('en');
    expect(s).toContain('economy_and_tempo');
    expect(s).toContain('lineup_timing');
    expect(s).toContain('never motives ("intended"');
    expect(s).toContain('Say "farming" only when a tool reports `doing: "farming"`');
    const p = SUBMIT_REVIEW.input_schema.properties.game_plan;
    expect(p.required).toEqual(['main_reason', 'why']);
    expect(p.properties.main_reason.enum).toEqual(PLAN_REASONS);
    expect(p.properties.evidence.maxItems).toBe(4);
    expect('minItems' in p.properties.evidence).toBe(false);
    expect(SUBMIT_REVIEW.input_schema.required).toContain('game_plan');
  });

  it('the chat leans on the checked parts of the v149 review (highlights, game_plan.why, tempo_check)', () => {
    const s = chatSystem('en');
    expect(s).toContain('lineup_timing and match_baselines');
    expect(s).toContain('not proven to have ended it');
    expect(s).toContain('never infer motives or unstated intent');
    expect(s).not.toContain('Asked about ');
    const part: any = checkedPart({
      verdict: 'v',
      highlights: [{ title: 'Roar at 27:27', detail: 'Stunned PA through BKB.', evidence: [{ refs: ['cast:x:1'], clock: '27:27', fact: '3.4 s stun.' }] }],
      findings: [],
      game_plan: {
        main_reason: 'team_play',
        why: 'w',
        tempo_check: [{ phase: 'mid', should: 'Convert fights.', actual: 'High attendance.', evidence: [{ refs: ['fights:x:12'], clock: '33:23', fact: '841 damage.' }] }],
        evidence: [{ refs: ['tempo:x'], clock: '20:00', fact: 'f' }],
      },
    });
    // main_reason is a judgment: not part of what backs a later answer.
    expect(part.game_plan).toEqual({
      why: 'w',
      tempo_check: [{ phase: 'mid', actual: 'High attendance.', evidence: [{ clock: '33:23', fact: '841 damage.' }] }],
      evidence: [{ clock: '20:00', fact: 'f' }],
    });
    expect(part.highlights).toEqual([{ title: 'Roar at 27:27', detail: 'Stunned PA through BKB.', evidence: [{ clock: '27:27', fact: '3.4 s stun.' }] }]);
    expect(checkedPart({ verdict: 'v', findings: [] })).not.toHaveProperty('game_plan');
  });
});
