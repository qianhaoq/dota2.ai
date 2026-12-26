import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { collectFacts, deepReviewSystem, headingOf, nameHeroes, placeNames, runDeepReview, statedFacts, SUBMIT_REVIEW, suggestChildRefs, verifyReview, verifyText, sightClaims, urlClaims, wordingProblems, DEEP_REVIEW_SCHEMA, TEMPO_PHASES } from '../../lib/agent/deepReview.js';
import { highlightsOf, tempoCheckOf } from '../../lib/agent/review/verify.js';
import { keyClockTimes, minuteFieldTimes, printedRowsOf, summaryFactsOf } from '../../lib/agent/review/factEnvelope.js';
import { MAX_ROW_REFS, rowRefsNamedBy } from '../../lib/agent/review/verify.js';
import { ZH_HERO_MISNAMES, findZhHeroMisnames, normalizeZhHeroMisnames } from '../../lib/agent/review/zhHeroNames.js';
import { KNOWN_ZH_NAMES } from '../../lib/agent/evidence.js';
import { STATIC_HEROES, heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { applyTranslation, extractTranslatable } from '../../lib/agent/review/translate.js';
import { logicOf, reviewTexts, rubricOf } from '../../lib/agent/evalReview.js';
import { shapeReview } from '../../lib/agent/replayTool.js';
import { checkedPart } from '../../lib/agent/chat.js';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const scripted = (replies: any[]) => { const seen: any[] = []; let i = 0; return { seen, complete: async (o: any) => { seen.push(JSON.parse(JSON.stringify(o))); return replies[Math.min(i++, replies.length - 1)]; } }; };
const call = (name: string, args: any, id: string) => ({ id, name, args });

const investigate = { toolCalls: [
  call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
  call('immunity_windows', { hero: 'phantom_assassin', watch_hero: 'beastmaster', watch_ability: 'primal_roar' }, 'b'),
  call('death_context', { hero: 'beastmaster', index: 9 }, 'c'),
] };
const good = {
  title: '咆哮没有留给幻影刺客的 BKB',
  claim: '幻影刺客开了 7 次 BKB，只有 27:27 那次你的咆哮吼中了她。',
  actions: [{ when: '幻影刺客开启黑皇杖进场时', do: '把原始咆哮留给开黑皇杖的核心', why: '原始咆哮无视减益免疫，能直接打断她的输出窗口' }],
  evidence: [
    { refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮吼中开着 BKB 的幻影刺客，她 11 秒后（27:38）阵亡' },
    { refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: '30:34 她开 BKB 时咆哮还在冷却，9 秒前 30:25 给了瘟疫法师' },
    { refs: ['death:beastmaster:9'], fact: '36:05 满血 2915，咆哮就绪没放' },
  ],
};
const invented = {
  title: '打钱',
  claim: '你 19:19 的经济只有 9,876。',
  actions: [{ when: '中期发育空档', do: '多刷野。', why: '加快节奏。' }],
  evidence: [{ refs: ['fight:99'], fact: '落后 4.2k' }],
};
/** What the reader gets: each evidence item with the game time of the first record it cites. */
const shown = (f: any, clocks: string[]) => ({ ...f, evidence: f.evidence.map((e: any, i: number) => ({ refs: e.refs, clock: clocks[i], fact: e.fact })) });
const goodShown = shown(good, ['27:27', '30:34', '36:05']);
const defaultTempoCheck = [
  { phase: 'mid', should: '把原始咆哮留给开黑皇杖的幻影刺客。', actual: '27:27 咆哮吼中幻影刺客，定住后击杀。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮吼中开着 BKB 的幻影刺客，她 11 秒后（27:38）阵亡' }] },
  { phase: 'late', should: '避免提前把咆哮交在非关键目标上。', actual: '幻影刺客开了 7 次 BKB，30:34 她开 BKB 时咆哮还在冷却。', evidence: [{ refs: ['immune:phantom_assassin:3:beastmaster-primal_roar'], fact: '30:34 她开 BKB 时咆哮还在冷却，9 秒前 30:25 给了瘟疫法师' }] },
];
const defaultGamePlan = {
  main_reason: 'your_play',
  why: '幻影刺客开了 7 次 BKB，只有 27:27 那次你的咆哮吼中了她。',
  tempo_check: defaultTempoCheck,
  evidence: [],
};
const review = (findings: any[], extra: any = {}) => ({ verdict: '咆哮没有留给幻影刺客的 BKB。', highlights: [], findings, blind_spots: ['视野'], ...extra });
const fullReview = (findings: any[], extra: any = {}) => review(findings, { game_plan: defaultGamePlan, ...extra });

describe('fact collection', () => {
  it('reads times, numbers, the tools\' own counts, and what was said about each moment', () => {
    const f = collectFacts([{ deaths_total: 11, killed_by: { phantom_assassin: 7 }, deaths: [{ t: 1647.4, clock: '27:27', hp: 2915, deaths_within_12s: [{ dt: 10.8 }] }], note: 'died at 36:05 with 1,455 mana' }]);
    expect([...f.times].sort((a, b) => a - b)).toEqual([1647, 2165]);
    expect(f.numbers.has(2915)).toBe(true);
    // Top-level numbers, one level of maps, and list lengths are the counts a review may quote.
    expect([...f.summary].sort((a, b) => a - b)).toEqual([1, 7, 11]);
    // The record at 27:27 holds its own numbers, including the 12 of "deaths_within_12s".
    expect(f.moments).toHaveLength(1);
    expect(f.moments[0]).toMatchObject({ from: 1647.4, to: 1647.4 });
    for (const n of [2915, 10.8, 12]) expect(f.moments[0].numbers.has(n)).toBe(true);
    expect(f.moments[0].numbers.has(11)).toBe(false);
    const st = statedFacts('27:27 满血 2,915，落后 4.2k，杀了 7 次，1.3 秒后');
    expect(st.times).toEqual(['27:27']);
    expect(st.numbers).toEqual([
      { text: '2,915', value: 2915, approx: false, decimal: false, counted: false },
      { text: '4.2k', value: 4200, approx: true, decimal: false, counted: false },
      { text: '7', value: 7, approx: false, decimal: false, counted: true },
      { text: '1.3', value: 1.3, approx: false, decimal: true, counted: true, seconds: true },
    ]);
  });
  it('passes what the tools said and names what they did not', () => {
    const sources = [{ deaths_total: 11, killed_by: { phantom_assassin: 7 }, gold: 4298, deaths: [{ ref: 'death:x:6', t: 1647.4, hp: 2915, deaths_within_12s: [{ t: 1658.2, dt: 10.8 }] }, { ref: 'death:x:4', t: 1321, hp: 1476 }] }];
    const fine = {
      title: 't',
      claim: '27:25 时 2915 血，领先 4.3k',
      actions: [{ when: '团战开打前', do: '站到队友身后，等技能就绪再上', why: '避免先手被秒' }],
      evidence: [{ refs: ['death:x:6'], fact: '27:27 之后 11 秒（27:38）阵亡，剩 2915 血' }],
    };
    const passed = verifyReview(review([fine], { verdict: '11 次阵亡里 7 次死于幻影刺客', mainline: [] }), sources);
    // Every fact in it is the tools': nothing is unsupported, and nothing would be dropped.
    expect(passed.problems.filter((p: any) => !p.soft)).toEqual([]);
    expect(passed.unsupported.findings.size).toBe(0);
    // Verification v2 (ADR-004) + v149: unbacked balance/range/cooldown numbers & distance rulers in `actions` are caught.
    const unbackedAction = verifyReview(review([{ ...fine, actions: [{ when: '对线期', do: '留 25 秒再出手，先打 700 伤害', why: '避免浪费技能' }] }], { verdict: '11 次阵亡里 7 次死于幻影刺客', mainline: [] }), sources);
    expect(unbackedAction.problems.filter((p: any) => p.where === 'finding_action' && !p.soft)).toEqual([
      { where: 'finding_action', index: 0, item: 0, kind: 'count', text: '25' },
      { where: 'finding_action', index: 0, item: 0, kind: 'number', text: '700' },
    ]);
    // How many numbers a sentence carries is the model's to judge (#405): nothing is asked about it.
    expect(passed.problems).toEqual([]);
    // With the claim cut to two, there is nothing to say at all.
    expect(verifyReview(review([{ ...fine, claim: '27:25 时 2915 血' }], { verdict: '11 次阵亡里 7 次死于幻影刺客', mainline: [] }), sources)).toMatchObject({ ok: true, problems: [] });
    const bad = {
      title: 't', claim: '经济只有 9,876，1.3 秒就倒了',
      actions: [{ when: '团战', do: '先走位', why: '保命' }],
      evidence: [
        { refs: ['death:x:99'], fact: 'x' },
        { fact: 'no ref at all' },
        // A real time and a real number, attached to the wrong record.
        { refs: ['death:x:4'], fact: '22:01 之后 27:38 阵亡，剩 2915 血' },
        { refs: ['death:x:6'], fact: '25 秒后阵亡' },
      ],
    };
    expect(verifyReview(review([bad], {
      verdict: '19:19 输了，8 次被杀',
      highlights: [{ title: '打钱', detail: '打了 3000 伤害', evidence: [{ refs: ['death:x:6'], fact: '27:27' }] }],
      game_plan: {
        main_reason: 'your_play',
        why: '11 次阵亡。',
        tempo_check: [{ phase: 'early', should: '稳住对线', actual: '5:00 崩了', evidence: [{ refs: ['death:x:6'], fact: '27:27' }] }],
      },
    }), sources).problems).toEqual([
      { where: 'verdict', index: 0, kind: 'time', text: '19:19' },
      // 8 is nowhere among the tools' counts (7 and 11 are).
      { where: 'verdict', index: 0, kind: 'count', text: '8' },
      { where: 'finding', index: 0, kind: 'number', text: '9,876' },
      { where: 'finding', index: 0, kind: 'number', text: '1.3' },
      { where: 'finding', index: 0, kind: 'ref', text: 'death:x:99' },
      { where: 'finding', index: 0, kind: 'ref', text: '(no ref)' },
      { where: 'finding', index: 0, kind: 'moment', text: '27:38 (not in death:x:4)' },
      { where: 'finding', index: 0, kind: 'moment', text: '2915 (not in death:x:4)' },
      { where: 'finding', index: 0, kind: 'moment', text: '25 (not in death:x:6)' },
      { where: 'highlight', index: 0, kind: 'number', text: '3000' },
      { where: 'plan_tempo', index: 0, kind: 'time', text: '5:00' },
      // And, apart from what is unsupported: the evidence item written in English ("no ref at all") in a Chinese review.
      { where: 'finding', index: 0, kind: 'english', text: 'ref, all', soft: true },
    ]);
  });
});

describe('who could see whom is never in the replay data', () => {
  it('a statement about vision is found in either language; saying the data lacks it is not one', () => {
    expect(sightClaims('那段时间斧王就站在你视野里，你只要把咆哮先手给斧王。')).toEqual(['站在你视野']);
    expect(sightClaims('Axe was in your vision the whole time.')).toEqual(['in your vision']);
    expect(sightClaims('对方看到了你进野区。')).toEqual(['看到了你']);
    expect(sightClaims('They could see you coming.')).toEqual(['could see']);
    expect(sightClaims('Axe estuvo en tu visión todo el tiempo.')).toEqual(['en tu visión']);
    expect(sightClaims('El enemigo te vio entrar a la jungla.')).toEqual(['te vio']);
    // The honest version, and plain distances, pass.
    expect(sightClaims('录像数据里没有视野，无法判断对方是否看得见你。')).toEqual([]);
    expect(sightClaims('The replay has no vision data, so we cannot tell whether they could see you.')).toEqual([]);
    expect(sightClaims('El replay no tiene datos de visión, así que no se puede saber si te vieron.')).toEqual([]);
    expect(sightClaims('斧王在 137 码内。他跳了进来。')).toEqual([]);
    expect(sightClaims(undefined as any)).toEqual([]);
  });

  it('it fails the check of an answer and of a review, with nothing else wrong', () => {
    expect(verifyText('Axe stood in your vision and you did not roar him.', [])).toEqual({ ok: false, problems: [{ kind: 'sight', text: 'in your vision' }] });
    expect(verifyText('Axe stood next to you and you did not roar him.', []).ok).toBe(true);
    const r = verifyReview({ verdict: 'You lost.', findings: [{ title: 'Roar', claim: '斧王一直在你视野里。', evidence: [] }] }, []);
    expect(r.problems).toContainEqual({ where: 'finding', index: 0, kind: 'sight', text: '在你视野' });
  });
});

describe('places are named in the reader\'s language', () => {
  it('every region the tools can name has a name in both languages', () => {
    const zh: Record<string, string> = placeNames('zh'); const en: Record<string, string> = placeNames('en');
    for (const side of ['radiant', 'dire', 'river']) for (const area of ['mid', 'top_lane', 'top_jungle', 'bot_lane', 'bot_jungle']) { expect(zh[`${side}_${area}`]).toMatch(/^[\u4e00-\u9fff]+$/); expect(en[`${side}_${area}`]).toMatch(/^[A-Za-z ]+$/); }
    expect(zh).toMatchObject({ dire_top_lane: '夜魇上路', radiant_bot_jungle: '天辉下路野区', river_mid: '河道中路', dire_base: '夜魇基地', dire: '夜魇', Dire: '夜魇' });
    expect(en).toMatchObject({ dire_top_lane: 'Dire top lane', radiant_base: 'Radiant base' });
    const es: Record<string, string> = placeNames('es');
    expect(es).toMatchObject({ dire_top_lane: 'línea superior de Dire', radiant_bot_jungle: 'jungla inferior de Radiant', river_mid: 'medio (río)', dire_base: 'base de Dire', radiant_base: 'base de Radiant' });
    // In English the bare word is left alone ("a dire mistake").
    expect('dire' in en).toBe(false);
  });

  it('a key, or half of one, left in the text is replaced; other words are not', () => {
    const names = { axe: '斧王' };
    expect(nameHeroes({ verdict: '在 dire 上路被杀；dire_top_lane 再死；Dire 一方；radiant_base 里。dire_tower 不动，by axe now' }, names, placeNames('zh')).verdict)
      .toBe('在夜魇上路被杀；夜魇上路再死；夜魇一方；天辉基地里。dire_tower 不动，by 斧王 now');
    expect(nameHeroes({ verdict: 'A dire mistake in dire_top_lane near radiant_base. Dire won.' }, {}, placeNames('en')).verdict)
      .toBe('A dire mistake in Dire top lane near Radiant base. Dire won.');
    // Numbers and times next to a name keep their spacing.
    expect(nameHeroes({ verdict: '36:05 dire 3 人' }, names, placeNames('zh')).verdict).toBe('36:05 夜魇 3 人');
  });
});

describe('a whole number of seconds may be a tool\'s number rounded', () => {
  const src = [{ before_death: 7.6 }];
  it('"8 s" for 7.6 passes, in either language; a count does not get the same leeway', () => {
    expect(verifyText('阵亡前 8 秒召唤了野猪。', src).ok).toBe(true);
    expect(verifyText('Summoned 8 seconds before the death.', src).ok).toBe(true);
    expect(verifyText('阵亡前 7 秒。', src).ok).toBe(true);
    expect(verifyText('阵亡前 9 秒。', src).problems).toEqual([{ kind: 'count', text: '9' }]);
    expect(verifyText('死了 8 次。', src).problems).toEqual([{ kind: 'count', text: '8' }]);
  });
});

describe('a number stated plainly must be a tool\'s own, not one near an unrelated value (#295)', () => {
  // The real case: fight_report gave a distance of 11112; farm_report had a gold gain of 11297; the review wrote 11300.
  const src = [{ distance: 11112 }, { gained: { legion_commander: 11297 } }, { lead: 2915.4 }];
  it('a plain number passes only as the value itself, give or take rounding', () => {
    expect(verifyText('离战场 11300。', src).problems).toEqual([{ kind: 'number', text: '11300' }]);
    expect(verifyText('离战场 11112。', src).ok).toBe(true);
    expect(verifyText('领先 2915。', src).ok).toBe(true);
    expect(verifyText('领先 2916。', src).ok).toBe(true);
    expect(verifyText('领先 2930。', src).problems).toEqual([{ kind: 'number', text: '2930' }]);
    // The same in a review's own highlights.
    const r = verifyReview(review([], { verdict: 'v', highlights: [{ title: '回城', detail: '离战场 11300、回城卷轴可用。' }] }), src);
    expect(r.problems).toEqual([expect.objectContaining({ where: 'highlight', kind: 'number', text: '11300' })]);
  });

  it('a number the text calls approximate keeps the slack, in either language', () => {
    for (const t of ['离战场约 11000。', '离战场大约 11,000。', '离战场 11000 左右。', 'About 11,000 away.', 'roughly 11000 away', '~11000 away', '11k away']) expect(verifyText(t, src).ok).toBe(true);
    expect(verifyText('离战场约 13000。', src).ok).toBe(false);
    // 左右 after a unit (review of #300).
    for (const t of ['离战场 11100 码左右。', '差 11000 金左右。', '离战场 11000 码上下。']) expect(verifyText(t, src).ok).toBe(true);
  });

  it('a word that ends in 约 is not "about": 节约 11000 is exact (review of #300)', () => {
    const saved = [{ gold_saved: 10500 }];
    expect(verifyText('节约 11000 金币。', saved).ok).toBe(false);
    expect(verifyText('预约 11000。', saved).ok).toBe(false);
    expect(verifyText('节约 10500 金币。', saved).ok).toBe(true);
    // A bare 约 after any other word is still "about".
    expect(verifyText('省下约 11000 金币。', saved).ok).toBe(true);
    expect(verifyText('离战场约 11000。', [{ distance: 11112 }]).ok).toBe(true);
  });
});

describe('review findings on #233', () => {
  it('evidence may state only what its cited records hold: a scoreboard number does not pass under a death', () => {
    const sources = [{ scoreboard: { net_worth: 16953 } }, { deaths_total: 1, deaths: [{ ref: 'death:x:1', t: 600, clock: '10:00', hp: 100 }] }];
    const at = (fact: string, refs = ['death:x:1']) => verifyReview(review([{ title: 't', claim: 'c', evidence: [{ refs, fact }], fix: 'f' }], { verdict: 'v', mainline: [] }), sources).problems;
    expect(at('At 10:00 you had 16953 HP')).toEqual([{ where: 'finding', index: 0, kind: 'moment', text: '16953 (not in death:x:1)' }]);
    expect(at('At 10:00 you had 100 HP')).toEqual([]);
  });

  it('a tool\'s counts have their own ref, which covers those counts and nothing nested below', () => {
    const sources = [{ ref: 'audit:x:roar', ref_scope: 'summary', casts_total: 5555, by_target: { pa: 4444 }, casts: [{ ref: 'cast:x:roar:1', t: 60, clock: '1:00', target_stunned_seconds: 3.4, damage: 777 }] }];
    const at = (refs: string[], fact: string) => verifyReview(review([{ title: 't', claim: 'c', evidence: [{ refs, fact }], fix: 'f' }], { verdict: 'v', mainline: [] }), sources).problems.map((p: any) => p.text);
    expect(at(['audit:x:roar'], '5555 casts, 4444 on her')).toEqual([]);
    // Inside one cast record, not among the audit's totals: citing the summary does not cover it.
    expect(at(['audit:x:roar'], 'stunned 3.4 s for 777 damage')).toEqual(['3.4 (not in audit:x:roar)', '777 (not in audit:x:roar)']);
    // One of the audit's totals, without citing the audit.
    expect(at(['cast:x:roar:1'], '5555 casts in all')).toEqual(['5555 (not in cast:x:roar:1)']);
    expect(at(['cast:x:roar:1', 'audit:x:roar'], 'at 1:00, one of 5555 casts, stunned 3.4 s')).toEqual([]);
  });

  it('a deaths summary backs the game times it lists its deaths by, and no others', () => {
    const src = { tool: 'death_context', ref: 'deaths:beastmaster', ref_scope: 'summary', deaths_total: 11, deaths_where: { outside_fights: ['2:51'], three_or_more_enemy_heroes_dealing_damage: ['8:27', '22:06', '25:30', '30:42', '36:05'] }, deaths: [{ ref: 'death:beastmaster:1', t: 47, clock: '0:47' }] };
    const f = (fact: string) => verifyReview({ verdict: 'v', findings: [{ title: 't', claim: 'c', evidence: [{ refs: ['deaths:beastmaster'], fact }] }] }, [src]).problems;
    expect(f('11 次阵亡里有 5 次是被三个以上敌人打死的：8:27、22:06、25:30、30:42、36:05；2:51 那次在团战之外。')).toEqual([]);
    // A death's own time is in its record, not in the summary — and the summary lists that record as a row at
    // 0:47, so the line that names it there is held to the death's record (#625; below). A time no row is
    // printed at is still nobody's.
    expect(f('0:47 那次也是。')).toEqual([]);
    expect(f('0:57 那次也是。')).toEqual([{ where: 'finding', index: 0, kind: 'moment', text: '0:57 (not in deaths:beastmaster)' }]);
    expect([...(verifyReview({ verdict: 'v', findings: [] }, [src]).refs as Map<string, any>).get('deaths:beastmaster').times]).not.toContain(47);
  });

  it('a summary backs its own rows — the ones with no ref of their own — and still not its child records', () => {
    // Two kinds of list in one summary: `placements` are records (each has a ref and speaks for itself);
    // `placed_by_ten_minutes` and `lanes_at_10` are rows only the summary states, with no other record to cite.
    const src = { tool: 'ward_report', ref: 'wards:x', ref_scope: 'summary', observers_placed: 7,
      placed_by_ten_minutes: [{ from: '0:00', to: '10:00', observers: 0, sentries: 3 }, { from: '10:00', to: '20:00', observers: 3, sentries: 2 }],
      lanes_at_10: [{ lane: 'top', at_10_00: { my_team_gold: 2369, enemy_gold: 3522 } }],
      placements: [{ ref: 'wards:x:1', t: 754, clock: '12:34', lasted_s: 366, gold_nearby: 4821 }] };
    const at = (refs: string[], fact: string) => verifyReview(review([{ title: 't', claim: 'c', evidence: [{ refs, fact }], fix: 'f' }], { verdict: 'v', mainline: [] }), [src]).problems.map((p: any) => p.text);
    expect(at(['wards:x'], '0:00–10:00 插了 3 个真眼、没有假眼；上路 10:00 线上金 2369 对 3522。')).toEqual([]);
    // A row's numbers are the summary's; a time no row states is still not.
    expect(at(['wards:x'], '30:00 线上金 2369。')).toEqual(['30:00 (not in wards:x)']);
    // A placement has its own record: its time and what it holds are not the summary's, as before. What it holds
    // without its time is not backed under the summary; named by its time there, the line is held to the
    // placement's record (#625; below).
    expect(at(['wards:x'], '那个眼旁边有 4821 金。')).toEqual(['4821 (not in wards:x)']);
    expect(at(['wards:x'], '12:44 那个眼旁边有 4821 金。')).toEqual(['12:44 (not in wards:x)', '4821 (not in wards:x)']);
    expect(at(['wards:x'], '12:34 那个眼旁边有 4821 金。')).toEqual([]);
    expect(at(['wards:x:1'], '12:34 那个眼旁边有 4821 金。')).toEqual([]);
    // What a whole answer backs for text that cites nothing is as it was: lists stay closed there.
    expect([...summaryFactsOf(src).numbers]).not.toContain(2369);
    expect([...summaryFactsOf(src).times]).toEqual([]);
    expect([...summaryFactsOf(src, null, { ownRows: true }).numbers]).toEqual(expect.arrayContaining([2369, 3522]));
    expect([...summaryFactsOf(src, null, { ownRows: true }).times].sort((a, b) => a - b)).toEqual([0, 600, 1200]);
    expect([...summaryFactsOf(src, null, { ownRows: true }).numbers]).not.toContain(4821);
  });

  it('a line that names a cited summary\'s rows by their clock is held to those rows\' records (#625)', () => {
    // The audit lists the deaths with the ability ready as rows: each carries its record's ref and its time. A
    // line may cite three records, so "ready at all four" cannot cite each death.
    const death = (n: number, t: number, clock: string, hp: number, more: Record<string, unknown> = {}) => ({ ref: `death:x:${n}`, t, clock, hp, ...more });
    const audit = { tool: 'ability_audit', ref: 'audit:x:roar', ref_scope: 'summary', casts_total: 5555, deaths_with_it_ready_total: 4,
      deaths_with_it_ready: [death(5, 663, '11:03', 812), death(9, 2165, '36:05', 455, { fight: { ref: 'fight:12', t: 2140, clock: '35:40', gold_swing: 5120 } }), death(10, 2361, '39:21', 903), death(11, 2517, '41:57', 677)],
      last_cast: { ref: 'cast:x:roar:6', t: 1647, clock: '27:27', damage: 777 },
      by_phase: { ref: 'phase:x', ref_scope: 'summary', t: 1200, clock: '20:00', casts: 3 } };
    const run = (refs: string[], fact: string, more: unknown[] = []) => verifyReview(review([{ title: 't', claim: 'c', evidence: [{ refs, fact }], fix: 'f' }], { verdict: 'v', mainline: [] }), [audit, ...more]);
    const at = (refs: string[], fact: string, more: unknown[] = []) => run(refs, fact, more).problems.map((p: any) => p.text);
    const known = run(['audit:x:roar'], 'x').refs as Map<string, any>;

    expect(at(['audit:x:roar'], '5555 次施放；11:03、36:05、39:21、41:57 四次阵亡时它亮着没放。')).toEqual([]);
    // A row in a single field is a row too.
    expect(at(['audit:x:roar'], '最后一次是 27:27，打了 777。')).toEqual([]);
    // A clock no row is printed at is nobody's; so is one a minute off a row's.
    expect(at(['audit:x:roar'], '12:00 那次也是。')).toEqual(['12:00 (not in audit:x:roar)']);
    expect(at(['audit:x:roar'], '12:03 那次也是。')).toEqual(['12:03 (not in audit:x:roar)']);
    // What a row's record holds stands at that row's clock, and nowhere else: not at another row's clock, and
    // not without a clock — the summary itself still backs only what it states.
    expect(at(['audit:x:roar'], '11:03 那次只剩 812 血。')).toEqual([]);
    expect(at(['audit:x:roar'], '11:03 那次只剩 455 血。')).toEqual(['455 (not in audit:x:roar)']);
    expect(at(['audit:x:roar'], '有一次只剩 812 血。')).toEqual(['812 (not in audit:x:roar)']);
    expect(at(['audit:x:roar'], '打了 777。')).toEqual(['777 (not in audit:x:roar)']);
    // A record nested inside a row is not a row of the summary, and a summary printed in a summary is not one
    // moment's record: neither is named.
    expect(at(['audit:x:roar'], '35:40 那场团战波动 5120。')).toEqual(['35:40 (not in audit:x:roar)', '5120 (not in audit:x:roar)']);
    expect(at(['audit:x:roar'], '20:00 前放了 3 次。')).toEqual(['20:00 (not in audit:x:roar)']);
    // Only under a summary that printed the row: another cited record does not open it.
    expect(at(['cast:x:roar:6'], '27:27 之后，11:03 那次也是。')).toEqual(['11:03 (not in cast:x:roar:6)']);

    // The summary's own facts are what they were; its rows are an index of records by their time.
    expect([...known.get('audit:x:roar').times]).toEqual([]);
    expect([...known.get('audit:x:roar').numbers]).not.toContain(812);
    expect([...known.get('audit:x:roar').rows.keys()]).toEqual(['death:x:5', 'death:x:9', 'death:x:10', 'death:x:11', 'cast:x:roar:6', 'phase:x']);
    expect(printedRowsOf(audit).map(([ref]: [string, unknown]) => ref)).toEqual(['death:x:5', 'death:x:9', 'death:x:10', 'death:x:11', 'cast:x:roar:6', 'phase:x']);
    expect(known.get('death:x:5').rows.size).toBe(0);

    // The records a line names, in the order it names them; each once, none it already cites or whose clock a
    // cited record holds, and no more than MAX_ROW_REFS.
    expect(rowRefsNamedBy(['36:05', '11:03', '36:05'], ['audit:x:roar'], known)).toEqual(['death:x:9', 'death:x:5']);
    expect(rowRefsNamedBy(['11:03', '36:05'], ['audit:x:roar', 'death:x:9'], known)).toEqual(['death:x:5']);
    expect(rowRefsNamedBy(['11:03'], ['death:x:9'], known)).toEqual([]);
    expect(rowRefsNamedBy(['11:03'], ['audit:x:roar'], null as any)).toEqual([]);
    const many = { ref: 'deaths:y', ref_scope: 'summary', deaths: Array.from({ length: 12 }, (_, i) => ({ ref: `death:y:${i + 1}`, t: 600 + 60 * i, clock: `${10 + i}:00` })) };
    const all = verifyReview({ verdict: 'v', findings: [] }, [many]).refs;
    const clocks = many.deaths.map((d) => d.clock);
    expect(rowRefsNamedBy(clocks, ['deaths:y'], all)).toEqual(many.deaths.slice(0, MAX_ROW_REFS).map((d) => d.ref));
    expect(MAX_ROW_REFS).toBe(8);
    // A ninth moment in one line is not cited for it: the line is a list to split.
    expect(verifyReview(review([{ title: 't', claim: 'c', evidence: [{ refs: ['deaths:y'], fact: clocks.slice(0, 9).join('、') }], fix: 'f' }], { verdict: 'v', mainline: [] }), [many]).problems.map((p: any) => p.text)).toEqual(['18:00 (not in deaths:y)']);
  });

  it('a card\'s own text and its big figure stand on the records its lines name (#625)', () => {
    const audit = { tool: 'ability_audit', ref: 'audit:x:roar', ref_scope: 'summary', casts_total: 5555,
      deaths_with_it_ready: [{ ref: 'death:x:5', t: 663, clock: '11:03', hp: 812 }, { ref: 'death:x:9', t: 2165, clock: '36:05', hp: 455 }] };
    const card = (headline: unknown, fact: string) => verifyReview({ verdict: 'v', highlights: [], findings: [{ title: 't', claim: '11:03 那次死的时候大招亮着。', headline, evidence: [{ refs: ['audit:x:roar'], fact }], fix: 'f' }] }, [audit]);
    const named = card({ value: '812', label: '11:03 阵亡时的血量' }, '11:03 阵亡时它亮着没放。');
    expect(named.problems.filter((p: any) => !p.soft)).toEqual([]);
    expect(named.headlines.findings.has(0)).toBe(true);
    // The figure is one record's: the other death's health is not the 11:03 death's, and a death the line does
    // not name is not behind the card at all.
    const spliced = card({ value: '455', label: '11:03 阵亡时的血量' }, '11:03、36:05 两次阵亡时它亮着没放。');
    expect(spliced.headlines.findings.has(0)).toBe(false);
    const unnamed = card({ value: '455', label: '阵亡时的血量' }, '11:03 阵亡时它亮着没放。');
    expect(unnamed.headlines.findings.has(0)).toBe(false);
  });

  it('a clock written into a field name, and a minute field, are times the record states', () => {
    const build = { ref: 'build:x', my_economy: { gold_per_min: 126, gold_at_20_00: 1658 }, deaths: { my_team_deaths_before_10_00: 4 }, item_had_by: { player_had_it_by_24_59: false } };
    const bench = { ref: 'benchmark:x', matched_built: [{ item: 'force_staff', player_clock: '24:43', player_minute: 24.7, median_minute_range: [20, 21] }], notable_unbuilt: [{ item: 'blink', median_minute: 19 }],
      by_minute: [{ minute: 12, net_worth: 5310 }], idle: { minutes: 33 }, target: { net_worth_rank_at_minute: 7 } };
    const at = (refs: string[], fact: string) => verifyReview(review([{ title: 't', claim: 'c', evidence: [{ refs, fact }], fix: 'f' }], { verdict: 'v', mainline: [] }), [build, bench]).problems.map((p: any) => p.text);
    expect(at(['build:x'], '20:00 时手上 1658 金，10:00 前死了 4 次，24:59 前没做出来。')).toEqual([]);
    expect(at(['build:x'], '21:00 时手上 1658 金。')).toEqual(['21:00 (not in build:x)']);
    expect(at(['benchmark:x'], '原力法杖 24:43 上手，同段位中位 21:00；闪烁中位 19:00；12:00 净值 5310。')).toEqual([]);
    // A length of time and a value read at a minute are not clocks; nor is a fraction of a minute.
    expect(at(['benchmark:x'], '33:00 那次。')).toEqual(['33:00 (not in benchmark:x)']);
    expect(at(['benchmark:x'], '7:00 那次。')).toEqual(['7:00 (not in benchmark:x)']);
    expect(keyClockTimes('gold_at_20_00')).toEqual([1200]);
    expect(keyClockTimes('share_of_public_games_with_it_by_24_59')).toEqual([1499]);
    expect(keyClockTimes('lane_consumables_0_10')).toEqual([]);
    expect(keyClockTimes('win_rate_from_35_to_45_min')).toEqual([]);
    expect(minuteFieldTimes('median_minute_range', [20, 21])).toEqual([1200, 1260]);
    expect(minuteFieldTimes('player_minute', 24)).toEqual([]);
    expect(minuteFieldTimes('median_minute', 24.7)).toEqual([]);
    expect(minuteFieldTimes('median_minute', null)).toEqual([]);
  });

  it('a finding with no cited evidence is not accepted, whatever it says', async () => {
    const bare = { title: 'Alone', claim: 'You repeatedly fought alone.', fix: 'Stay with the team.' };
    expect(verifyReview(review([bare], { verdict: 'v', mainline: [] }), []).problems).toEqual([{ where: 'finding', index: 0, kind: 'ref', text: '(no evidence)' }]);
    expect(verifyReview(review([{ ...bare, evidence: [] }], { verdict: 'v', mainline: [] }), []).problems).toEqual([{ where: 'finding', index: 0, kind: 'ref', text: '(no evidence)' }]);
    // Submitted without a single lookup: asked once to repair, then dropped; nothing left is not a review.
    const m = scripted([{ toolCalls: [call('submit_review', review([bare], { verdict: 'v', mainline: [] }), 's')] }]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster' });
    expect(r).toMatchObject({ status: 'unverified', review: { findings: [] }, verification: { repaired: true, dropped: 1 } });
  });

  it('a percentage is checked as what it says', () => {
    const sources = [{ ref: 'pro_items:x', items: [{ item: 'blink', share_of_pro_games: 0.71 }], lane_efficiency_pct: 75 }];
    const at = (fact: string) => verifyReview(review([{ title: 't', claim: 'c', evidence: [{ refs: ['pro_items:x'], fact }], fix: 'f' }], { verdict: 'v', mainline: [] }), sources).problems.map((p: any) => p.text);
    expect(at('Blink Dagger appears in 71% of professional games')).toEqual([]);
    expect(at('a share of 0.71')).toEqual([]);
    expect(at('lane efficiency 75%')).toEqual([]);
    // 0.71% is not what a share of 0.71 says.
    expect(at('Blink Dagger appears in 0.71% of professional games')).toEqual(['0.71% (not in pro_items:x)']);
    expect(at('in 17% of games')).toEqual(['17% (not in pro_items:x)']);
    expect(statedFacts('71％ 的职业局').numbers[0]).toMatchObject({ text: '71%', value: 71, percent: true });
    // In prose too.
    expect(verifyReview(review([], { verdict: 'Blink in 71% of pro games, BKB in 9%', mainline: [] }), sources).problems).toEqual([{ where: 'verdict', index: 0, kind: 'number', text: '9%' }]);
  });

  it('the review can still be handed in after the last lookup is spent', async () => {
    const m = scripted([investigate, { toolCalls: [call('submit_review', fullReview([good]), 's')] }]);
    // Three lookups allowed, three used: the next turn offers only submit_review, and it is accepted.
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh', maxToolCalls: 3 });
    expect(r.status).toBe('ok');
    expect(m.seen[1].tools.map((t: any) => t.name)).toEqual(['submit_review']);
  });
});

describe('runDeepReview', () => {
  it('investigates with the trace tools and returns the verified review', async () => {
    const m = scripted([investigate, { toolCalls: [call('submit_review', fullReview([good]), 's')] }]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'Beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.review).toMatchObject({ schema: DEEP_REVIEW_SCHEMA, match_id: 9100904020, hero: 'beastmaster', lang: 'zh', findings: [goodShown], verdict: '咆哮没有留给幻影刺客的 BKB。' });
    expect(r.verification).toEqual({ repaired: false, first_pass_problems: 0, first_pass: { hard: {}, soft: {} }, residual: { hard: {}, soft: {} }, shapes: { first: [['title', 'claim', 'actions', 'evidence']] }, dropped: 0, problems: [] });
    expect(r.tool_calls.map((c: any) => c.name)).toEqual(['ability_audit', 'immunity_windows', 'death_context']);
    // The model is told who it reviews and what to call the heroes, in the reader's language.
    expect(m.seen[0].system).toContain('简体中文');
    expect(m.seen[0].messages[0].content).toContain('"player_hero":"beastmaster"');
    expect(m.seen[0].messages[0].content).toContain('"necrolyte":"瘟疫法师"');
    expect(m.seen[0].tools.map((t: any) => t.name)).toEqual(['draft_and_timing', 'lane_report', 'economy_and_tempo', 'item_analysis', 'power_spikes', 'fight_report', 'fight_timeline', 'game_state', 'death_context', 'ability_audit', 'skill_build', 'immunity_windows', 'roshan_report', 'siege_report', 'decision_points', 'ward_report', 'macro_report', 'save_report', 'replay_query', 'match_patch_data', 'mechanics_lookup', 'match_baselines', 'web_search', 'submit_review']);
    // The tool results the model read are the real ones, told from the player's side.
    expect(JSON.parse(m.seen[1].messages.find((x: any) => x.tool_call_id === 'a').content).casts_total).toBe(10);
  });

  it('asks once for a repair, then drops what is still unsupported', async () => {
    const m = scripted([
      investigate,
      { toolCalls: [call('submit_review', fullReview([good, invented]), 's1')] },
      { toolCalls: [call('submit_review', fullReview([good, invented], {
        verdict: '19:19 崩了',
        highlights: [
          { title: '吼中', detail: '27:27 吼中', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼中' }] },
          { title: '假亮点', detail: '19:19 崩', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼中' }] },
        ],
      }), 's2')] },
    ]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.review.findings).toEqual([goodShown]);
    expect(r.review.highlights).toEqual([{ title: '吼中', detail: '27:27 吼中', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 吼中' }] }]);
    // An unsupported verdict falls back to the first finding that stands.
    expect(r.review.verdict).toBe(good.title);
    expect(r.verification).toMatchObject({ repaired: true, dropped: 1 });
    const repair = JSON.parse(m.seen[2].messages.at(-1).content);
    expect(repair).toMatchObject({ error: 'unsupported_facts', problems: expect.arrayContaining([{ in: 'finding 2', text: '19:19', why: 'this time is not in any tool result' }, expect.objectContaining({ in: 'finding 2', text: 'fight:99' })]) });
    // 3 investigation/repair turns, and no translation call: a review is written in the one language asked.
    expect(m.seen).toHaveLength(3);
    expect(Object.keys(r.reviews)).toEqual(['zh']);
  });

  it('translates into the other site languages only when asked (translate: true)', async () => {
    const m = scripted([investigate, { toolCalls: [call('submit_review', fullReview([good]), 's1')] }, { text: '{}' }, { text: '{}' }]);
    await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh', translate: true });
    expect(m.seen.length).toBeGreaterThan(2);
    expect(m.seen[2].tools).toEqual([]);
  });

  it('one evidence item the cited record does not hold is left out; the finding stays on the rest', async () => {
    // Seen in production: a finding about the ultimate lost whole because one of six items cited the summary for a stun length.
    const stray = { refs: ['audit:beastmaster:primal_roar'], fact: '咆哮定住了 98.7 秒。' };
    const mixed = { ...good, evidence: [...good.evidence, stray] };
    const m = scripted([investigate, { toolCalls: [call('submit_review', fullReview([mixed]), 's1')] }, { toolCalls: [call('submit_review', fullReview([mixed]), 's2')] }]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.review.findings).toEqual([goodShown]);
    expect(r.verification).toMatchObject({ repaired: true, dropped: 0, problems: [{ where: 'finding', index: 0, kind: 'moment', text: '98.7 (not in audit:beastmaster:primal_roar)' }] });
    // Nothing left to stand on: the finding goes, as before.
    const hollow = { ...good, evidence: [stray] };
    const m2 = scripted([investigate, { toolCalls: [call('submit_review', fullReview([good, hollow]), 's1')] }, { toolCalls: [call('submit_review', fullReview([good, hollow]), 's2')] }]);
    const r2: any = await runDeepReview({ complete: m2.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r2.review.findings).toEqual([goodShown]);
    expect(r2.verification).toMatchObject({ dropped: 1 });
    // A finding that is no finding (null, or evidence that is no list) is dropped like any other; the job does not fail.
    const broken = [good, null, { ...good, evidence: { refs: ['death:beastmaster:9'], fact: '36:05' } }];
    const m4 = scripted([investigate, { toolCalls: [call('submit_review', fullReview(broken), 's1')] }, { toolCalls: [call('submit_review', fullReview(broken), 's2')] }]);
    const r4: any = await runDeepReview({ complete: m4.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r4.status).toBe('ok');
    expect(r4.review.findings).toEqual([goodShown]);
    expect(r4.verification).toMatchObject({ dropped: 2 });
    // Its own claim unsupported: good evidence does not save it.
    const wrong = { ...good, claim: '你 19:19 的经济只有 9,876。' };
    const m3 = scripted([investigate, { toolCalls: [call('submit_review', fullReview([good, wrong]), 's1')] }, { toolCalls: [call('submit_review', fullReview([good, wrong]), 's2')] }]);
    const r3: any = await runDeepReview({ complete: m3.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r3.review.findings).toEqual([goodShown]);
    expect(r3.verification).toMatchObject({ dropped: 1 });
  });

  it('a line in English inside a Chinese review is sent back, and dropped if it stays', async () => {
    const submitted = fullReview([good], {
      highlights: [
        { title: 'Good farm', detail: 'Good farm overall', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼中' }] },
        { title: '关键大招', detail: '27:27 吼中', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼中' }] },
      ],
    });
    const m = scripted([investigate, { toolCalls: [call('submit_review', submitted, 's1')] }, { toolCalls: [call('submit_review', submitted, 's2')] }]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(JSON.parse(m.seen[2].messages.at(-1).content).problems).toEqual(expect.arrayContaining([
      { in: 'highlight 1', text: 'Good farm', why: 'write this in the language of the rest of the review' },
      { in: 'highlight 1', text: 'Good farm overall', why: 'write this in the language of the rest of the review' },
    ]));
    expect(r.review.highlights).toEqual([{ title: '关键大招', detail: '27:27 吼中', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 吼中' }] }]);
    // An English review is not held to this, and full localized names in Latin letters inside a Chinese line are fine.
    expect(verifyReview({ verdict: 'Roar was not saved.', highlights: [{ title: 'Farm', detail: 'Good farm overall', evidence: [{ refs: ['cast:x:1'], fact: 'ok' }] }], findings: [] }, [{ ref: 'cast:x:1' }]).problems).toEqual([]);
    expect(verifyReview({ verdict: '咆哮没有留住。', highlights: [{ title: 'BKB 及时', detail: 'Eul 的神圣法杖没出', evidence: [{ refs: ['cast:x:1'], fact: '正常' }] }], findings: [] }, [{ ref: 'cast:x:1' }]).problems).toEqual([]);
  });

  it('record handles written into a sentence in brackets are taken out; refs stay', () => {
    const out: any = nameHeroes({
      verdict: '对线没崩（lane:beastmaster）。',
      highlights: [
        { title: 't1', detail: '两次都定住了（audit:beastmaster:primal_roar、cast:beastmaster:primal_roar:6/9）。' },
        { title: 't2', detail: '8 次死于熊战士 (deaths:tidehunter)，4:21（第一次）最早 (见 12:30)' },
      ],
      findings: [{ title: 't', claim: '12 次里 8 次（deaths:sven）', fix: 'f', evidence: [{ refs: ['death:sven:1'], fact: 'sven 阵亡 (death:sven:1)' }] }],
    }, { sven: '斯温' });
    expect(out.verdict).toBe('对线没崩。');
    expect(out.highlights.map((h: any) => h.detail)).toEqual(['两次都定住了。', '8 次死于熊战士，4:21（第一次）最早 (见 12:30)']);
    expect(out.findings[0].claim).toBe('12 次里 8 次');
    // A handle whose first part is a range or carries a dash (seen in production: timeline:480-550).
    expect(nameHeroes({ verdict: '整段 8:00–9:10 我方 6 死（timeline:480-550）。她开了黑皇杖（immune:phantom_assassin:7:beastmaster-primal_roar），比分 3:1（上半场）' }, { sven: '斯温' }).verdict).toBe('整段 8:00–9:10 我方 6 死。她开了黑皇杖，比分 3:1（上半场）');
    expect(out.findings[0].evidence).toEqual([{ refs: ['death:sven:1'], fact: '斯温 阵亡' }]);
  });

  it('handles listed in a bracket beside other words, and tool names, are taken out too', () => {
    // Seen in production (p15): the sources of a line listed after it, bare or after other words.
    const out: any = nameHeroes({
      verdict: '团队经济从 -4972 掉到 -7895（overview、fight:3、fight:4）。',
      game_plan: {
        main_reason: 'team_play',
        why: '一起倒下（4 换 3，timeline:2194-2233），但兵营已破',
        tempo_check: [
          { phase: 'early', should: 's', actual: 'between 28:28 and 28:30 (fight:5, three heroes to none) while', evidence: [] },
          { phase: 'mid', should: 's', actual: 'in this game (immunity:dire, zero windows), so', evidence: [] },
          { phase: 'late', should: 's', actual: 'two fights ended even (fight:3 at 20:20–20:39, fight:4 at 24:10)', evidence: [] },
        ],
        evidence: [],
      },
    }, { sven: '斯温' });
    expect(out.verdict).toBe('团队经济从 -4972 掉到 -7895。');
    expect(out.game_plan.why).toBe('一起倒下（4 换 3），但兵营已破');
    // The last one cannot be cut without breaking the sentence: it is left for the repair round (below).
    expect(out.game_plan.tempo_check.map((c: any) => c.actual)).toEqual(['between 28:28 and 28:30 (three heroes to none) while', 'in this game (zero windows), so', 'two fights ended even (fight:3 at 20:20–20:39, fight:4 at 24:10)']);
  });

  it('wording: a tool key in a sentence, a hero name one character off, a time picked out of a list it is not in', () => {
    const names = { hero_names: { skywrath_mage: '天怒法师', storm_spirit: '风暴之灵', sven: '斯温' }, place_names: { dire_top_lane: '夜魇上路' } };
    expect(wordingProblems('天赋法师在 dire_top_lane 靠 no_ally_within_1200 抓你，skywrath_mage 配合风暴之拳，见 audit:sven:storm_hammer（lane:sven）', names)).toEqual([
      { kind: 'key', text: 'audit:sven:storm_hammer' },
      { kind: 'key', text: 'no_ally_within_1200' },
      { kind: 'name', text: '天赋法师 (天怒法师?)' },
    ]);
    // Not named: keys that are replaced afterwards, a real ability one character from a hero (风暴之拳 / 风暴之灵),
    // a web address, a score, a hyphenated word, handles that are stripped.
    expect(wordingProblems('风暴之拳砸中天怒法师，比分 3:1，mid-game 见 https://dota2.ai/r/1_2（overview、fight:3）', names)).toEqual([]);
    // The sentence production shipped (tidehunter p15), and its English form.
    expect(wordingProblems('6 次死亡是三个以上敌人同时在打你，4 次死时身边没有队友（18:31、19:29、25:33、32:34），其中 37:14 那次身边一个队友都没有。')).toEqual([{ kind: 'list', text: '37:14 (not among 18:31、19:29、25:33、32:34)' }]);
    expect(wordingProblems('Four deaths had no ally near (18:31, 19:29 and 25:33), of which the 37:14 one was at full health.')).toEqual([{ kind: 'list', text: '37:14 (not among 18:31, 19:29 and 25:33)' }]);
    // Sentences production shipped that are fine: the time is in the list; the bracket is not a list of times; "其中" is about something else.
    expect(wordingProblems('4 次身边没有队友（18:31、19:29、25:33、32:34），其中 25:33 那次满血。')).toEqual([]);
    expect(wordingProblems('三次妖术（11:28 帕吉 988/1644、13:38 力丸 912/912、16:42 露娜 1210/1264）的目标在之后全都还活着，其中 13:41 和 16:49 是你交出整套之后阵亡。')).toEqual([]);
    expect(wordingProblems('两次黑皇杖（34:44 那次 9 秒、38:26 那次 3.2 秒），唯一死在其中的就是 34:53 这一次')).toEqual([]);
  });

  it('soft-only wording notes are recorded without burning a repair round, and are bundled when a hard error triggers repair', async () => {
    const worded = {
      ...good,
      claim: '幻影剌客开了 7 次 BKB，只有 27:27 那次你的咆哮吼中了她（killed_by 里她最多）；吼中的两次（27:27、30:25），其中 36:05 那次没放。',
    };
    const sent = fullReview([worded], {
      game_plan: {
        ...defaultGamePlan,
        tempo_check: [
          { phase: 'mid', should: '把原始咆哮留给开黑皇杖的核心。', actual: '27:27 的咆哮吼中了幻影刺客，见 cast:beastmaster:primal_roar:6 那次。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼住她' }] },
          defaultTempoCheck[1],
        ],
      },
    });
    // Soft-only wording problems do NOT trigger an LLM repair round (`hardOk === true`), and ship whole with notes on record.
    const mSoftOnly = scripted([investigate, { toolCalls: [call('submit_review', sent, 's1')] }]);
    const rSoft: any = await runDeepReview({ complete: mSoftOnly.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(rSoft.status).toBe('ok');
    expect(rSoft.verification).toMatchObject({ repaired: false, dropped: 0 });
    expect(rSoft.verification.problems.every((p: any) => p.soft)).toBe(true);
    expect(rSoft.verification.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'finding', index: 0, kind: 'name', text: '幻影剌客 (幻影刺客?)', soft: true }),
      expect.objectContaining({ where: 'finding', index: 0, kind: 'key', text: 'killed_by', soft: true }),
      expect.objectContaining({ where: 'finding', index: 0, kind: 'list', text: '36:05 (not among 27:27、30:25)', soft: true }),
      expect.objectContaining({ where: 'plan_tempo', index: 0, kind: 'key', text: 'cast:beastmaster:primal_roar:6', soft: true }),
    ]));
    expect(rSoft.review.game_plan.tempo_check).toHaveLength(2);

    // When a hard problem triggers repair, soft wording notes are still included in the repair prompt.
    const withHard = fullReview([worded], {
      verdict: '19:44 团战失利。',
      game_plan: sent.game_plan,
    });
    const mHard = scripted([investigate, { toolCalls: [call('submit_review', withHard, 's1')] }, { toolCalls: [call('submit_review', sent, 's2')] }]);
    const rHard: any = await runDeepReview({ complete: mHard.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(JSON.parse(mHard.seen[2].messages.at(-1).content).problems).toEqual(expect.arrayContaining([
      { in: 'verdict', text: '19:44', why: expect.stringContaining('not in any tool result') },
      { in: 'finding 1', text: '幻影剌客 (幻影刺客?)', why: expect.stringContaining('hero_names') },
      { in: 'finding 1', text: 'killed_by', why: expect.stringContaining('key or field name') },
      { in: 'finding 1', text: '36:05 (not among 27:27、30:25)', why: expect.stringContaining('agree with itself') },
      { in: 'game_plan.tempo_check[0]', text: 'cast:beastmaster:primal_roar:6', why: expect.stringContaining('key or field name') },
    ]));
    expect(rHard.status).toBe('ok');
    expect(rHard.verification).toMatchObject({ repaired: true, dropped: 0 });
    expect(rHard.verification.problems.every((p: any) => p.soft)).toBe(true);
    expect(rHard.review.game_plan.tempo_check).toHaveLength(2);
    expect(rHard.review.findings[0].claim).toBe(worded.claim);
    expect(rHard.review.findings[0].evidence).toHaveLength(3);
    // A repair triggered by a hard problem that fixes both the hard error and the bundled soft wording comes back clean.
    const m2 = scripted([investigate, { toolCalls: [call('submit_review', withHard, 's1')] }, { toolCalls: [call('submit_review', fullReview([good]), 's2')] }]);
    const r2: any = await runDeepReview({ complete: m2.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r2.verification).toMatchObject({ repaired: true, dropped: 0, problems: [] });
    // A chat answer is not held to wording.
    expect(verifyText('killed_by 里她最多', [])).toEqual({ ok: true, problems: [] });
  });

  it('a repair that looks the fact up is accepted', async () => {
    const lane = {
      title: '一血',
      claim: '0:47 被击杀时身边没有队友。',
      actions: [{ when: '对线期血线偏低时', do: '等兵线进塔再补刀。', why: '避免送一血。' }],
      evidence: [{ refs: ['death:beastmaster:1'], fact: '0:47 一血' }],
    };
    const m = scripted([investigate, { toolCalls: [call('submit_review', fullReview([good, lane]), 's1')] }, { toolCalls: [call('death_context', { hero: 'beastmaster', index: 1 }, 'd')] }, { toolCalls: [call('submit_review', fullReview([good, lane]), 's2')] }]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.review.findings).toEqual([goodShown, shown(lane, ['0:47'])]);
    expect(r.verification).toMatchObject({ repaired: true, dropped: 0, problems: [] });
  });

  it('reports no review, nothing verifiable, and an unknown hero', async () => {
    expect(await runDeepReview({ complete: scripted([{ text: 'I think you played fine.' }]).complete, trace, hero: 'beastmaster' })).toMatchObject({ status: 'no_review' });
    expect(await runDeepReview({ complete: scripted([{ toolCalls: [call('submit_review', review([invented]), 's')] }]).complete, trace, hero: 'beastmaster' })).toMatchObject({ status: 'unverified', review: { findings: [] }, verification: { dropped: 1 } });
    expect(await runDeepReview({ complete: scripted([]).complete, trace, hero: 'pudge' })).toMatchObject({ status: 'unknown_hero', heroes: expect.arrayContaining(['beastmaster']) });
  });

  it('the scoreboard goes in without names or account ids', async () => {
    const m = scripted([{ toolCalls: [call('submit_review', review([{ ...good, evidence: [] , claim: '9 杀 11 死。' }]), 's')] }]);
    await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', match: { players: [{ hero_id: 38, kills: 9, deaths: 11, assists: 18, net_worth: 16953, gold_per_min: 450, last_hits: 260, personaname: 'someone', account_id: 123456789 }] } });
    const first = m.seen[0].messages[0].content;
    expect(first).toContain('"scoreboard":{"kills":9,"deaths":11,"assists":18,"net_worth":16953,"gold_per_min":450,"last_hits":260}');
    expect(first).not.toContain('someone');
    expect(first).not.toContain('123456789');
  });

  it('engine hero keys that slip through are replaced with the reader\'s names, refs untouched', () => {
    const out: any = nameHeroes({
      verdict: 'sven 先死，然后 skywrath_mage；svens 不变',
      highlights: [{ title: 'dark_willow 收掉 axe', detail: 'sven 配合击杀', evidence: [{ refs: ['death:sven:1'], fact: 'sven 助攻' }] }],
      game_plan: {
        main_reason: 'team_play',
        why: 'sven 节奏',
        tempo_check: [{ phase: 'mid', should: 'skywrath_mage 支援', actual: 'sven 阵亡', evidence: [{ refs: ['death:sven:1'], fact: 'sven 阵亡' }] }],
        evidence: [],
      },
      findings: [{ title: 'undying', claim: 'c', actions: [{ when: 'sven 进场', do: '配合 sven', why: '保住 sven' }], evidence: [{ refs: ['death:sven:1'], fact: 'sven 阵亡' }] }],
    }, { sven: '斯温', skywrath_mage: '天怒法师', dark_willow: '邪影芳灵', undying: '不朽尸王', axe: 'axe' });
    expect(out.verdict).toBe('斯温 先死，然后 天怒法师；svens 不变');
    expect(out.highlights[0]).toMatchObject({ title: '邪影芳灵 收掉 axe', detail: '斯温 配合击杀', evidence: [{ refs: ['death:sven:1'], fact: '斯温 助攻' }] });
    expect(out.game_plan.tempo_check[0]).toMatchObject({ should: '天怒法师 支援', actual: '斯温 阵亡', evidence: [{ refs: ['death:sven:1'], fact: '斯温 阵亡' }] });
    expect(out.findings[0]).toMatchObject({ title: '不朽尸王', actions: [{ when: '斯温 进场', do: '配合 斯温', why: '保住 斯温' }], evidence: [{ refs: ['death:sven:1'], fact: '斯温 阵亡' }] });
    expect(out).not.toHaveProperty('mainline');
    expect(out).not.toHaveProperty('did_well');
    expect(out).not.toHaveProperty('next_game');
  });

  it('dropped findings are kept in dropped_findings for diagnostics, and schema strips legacy compat fields', async () => {
    const props = SUBMIT_REVIEW.input_schema.properties as Record<string, any>;
    for (const removed of ['chapters', 'opening_note', 'encouragement', 'mainline', 'did_well', 'next_game', 'goal']) {
      expect(props).not.toHaveProperty(removed);
    }
    // v154 introduces structured optional causal `story` beats (not the retired prose string).
    expect(props.story).toMatchObject({ type: 'array', minItems: 0, maxItems: 6 });
    expect(props.story.items.required).toEqual(['title', 'detail', 'evidence']);
    expect(Object.keys(props.findings.items.properties).sort()).toEqual(['actions', 'claim', 'evidence', 'headline', 'title']);
    expect(Object.keys(props.game_plan.properties).sort()).toEqual(['evidence', 'main_reason', 'tempo_check', 'why']);
    // A finding that is dropped is kept as it was written, for whoever has to find out why.
    const m3 = scripted([investigate, { toolCalls: [call('submit_review', fullReview([good, invented]), 's')] }, { toolCalls: [call('submit_review', fullReview([good, invented]), 's2')] }]);
    const r3: any = await runDeepReview({ complete: m3.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r3.verification.dropped).toBe(1);
    expect(r3.dropped_findings).toEqual([invented]);
    expect(r3.review.findings[0]).not.toHaveProperty('rule');
    expect(r3.review.findings[0]).not.toHaveProperty('fix');
    expect(r3.review).not.toHaveProperty('chapters');
    expect(r3.review).not.toHaveProperty('next_game');
    expect(r3.review).not.toHaveProperty('goal');
  });

  it('how many heroes each side lost in a fight is backed by the timeline that is cited for it', async () => {
    const { runTraceTool } = await import('../../packages/review-engine/src/trace/index.js');
    const fight = runTraceTool(trace, 'fight_timeline', { from: 1805, to: 1860 }, { perspective: 'beastmaster' });
    const f = (fact: string) => review([{ title: '中路团', claim: '这波团打输了。', fix: '等队友。', evidence: [{ refs: ['timeline:1805-1860'], fact }] }]);
    const problems = (fact: string) => verifyReview(f(fact), [fight]).problems.filter((p: any) => p.where === 'finding');
    expect(problems('30:26 开始的这波团，你们死 5 人、对面死 3 人。')).toEqual([]);
    // A count the timeline does not give is still refused.
    expect(problems('30:26 开始的这波团，你们死 7 人。')).not.toEqual([]);
  });

  it('a finding sent without its heading is asked for one, and otherwise opens with its own claim', async () => {
    const { title, ...untitled } = good as any;
    expect(verifyReview(review([untitled]), []).problems).toContainEqual({ where: 'title', index: 0, kind: 'missing', text: 'title' });
    // Asked once; the repair supplies it.
    const m = scripted([investigate, { toolCalls: [call('submit_review', fullReview([untitled]), 's1')] }, { toolCalls: [call('submit_review', fullReview([good]), 's2')] }]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(JSON.parse(m.seen[2].messages.at(-1).content).problems).toEqual([{ in: 'finding 1, title', text: 'title', why: 'this finding has no title: give it a heading of a few words' }]);
    expect(r.review.findings[0].title).toBe(title);
    expect(r.verification).toMatchObject({ repaired: true, dropped: 0, problems: [] });
    // Still none after the repair: the finding stays, headed by the opening sentence of its own claim.
    const m2 = scripted([investigate, { toolCalls: [call('submit_review', fullReview([untitled]), 's1')] }, { toolCalls: [call('submit_review', fullReview([{ ...untitled, title: '  ' }]), 's2')] }]);
    const r2: any = await runDeepReview({ complete: m2.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r2.status).toBe('ok');
    expect(r2.verification.dropped).toBe(0);
    expect(r2.review.findings[0].title).toBe(headingOf({ claim: good.claim }));
    expect(good.claim.startsWith(r2.review.findings[0].title.replace(/…$/, ''))).toBe(true);
    expect(headingOf({ title: 'Kept', claim: 'x' })).toBe('Kept');
    expect(headingOf({ claim: '12 次死亡里有 4 次身边没有队友；其中 19:29 最亏。后面还有。' })).toBe('12 次死亡里有 4 次身边没有队友');
    expect(headingOf({ claim: 'Four of twelve deaths had no ally near. The 19:29 one cost most.' })).toBe('Four of twelve deaths had no ally near');
    // A time such as 4:21 or a number such as 1.7 is not the end of a sentence.
    expect(headingOf({ claim: 'At 4:21 you had 1.7 deaths per ten minutes. More.' })).toBe('At 4:21 you had 1.7 deaths per ten minutes');
  });

  it('verifies highlights and tempo_check strictly and ships spotless 0-finding wins without template fields', async () => {
    const cleanReview = {
      verdict: '这局 27:27 隔着黑皇杖的咆哮打出了关键价值。',
      highlights: [
        {
          title: '27:27 果断隔着黑皇杖控住幻影刺客',
          detail: '27:27 吼进她的黑皇杖，定住 3.4 秒并帮队伍在 27:38 击杀她。',
          evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮吼中开着 BKB 的幻影刺客，她 11 秒后（27:38）阵亡。' }],
        },
      ],
      findings: [],
      game_plan: {
        main_reason: 'your_play',
        why: '27:27 吼中开着黑皇杖的幻影刺客，36:05 遭连控阵亡。',
        tempo_check: [
          {
            phase: 'mid',
            should: '把大招果断交在开黑皇杖的核心身上。',
            actual: '27:27 你在幻影刺客开启黑皇杖时直接交出咆哮，成功将其定住 3.4 秒并在 27:38 击杀。',
            evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮定住 3.4 秒，27:38 阵亡。' }],
          },
          {
            phase: 'late',
            should: '避免满血被连控留大阵亡。',
            actual: '36:05 你在 2915 血时遭到连控阵亡，咆哮就绪但没能按出。',
            evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 满血 2915 阵亡，咆哮就绪没放。' }],
          },
        ],
      },
      blind_spots: ['录像里没有视野数据。'],
    };
    const m = scripted([investigate, { toolCalls: [call('submit_review', cleanReview, 's')] }]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.verification).toMatchObject({ repaired: false, first_pass_problems: 0, dropped: 0 });
    expect(r.review.highlights).toHaveLength(1);
    expect(r.review.highlights[0].evidence[0].clock).toBe('27:27');
    expect(r.review.game_plan.tempo_check).toHaveLength(2);
    expect(r.review.game_plan.tempo_check[0].evidence[0].clock).toBe('27:27');
    expect(r.review).not.toHaveProperty('chapters');
    expect(r.review).not.toHaveProperty('opening_note');
    expect(r.review).not.toHaveProperty('encouragement');
    expect(r.review).not.toHaveProperty('did_well');

    // Unsupported facts, vision claims, and missing refs in highlights & tempo_check are caught strictly and dropped if unrepaired.
    const badCoach = {
      ...cleanReview,
      highlights: [
        { ...cleanReview.highlights[0], evidence: [...cleanReview.highlights[0].evidence, { refs: ['fight:99'], fact: '假证据' }] },
        { title: '假亮点', detail: '你在 19:19 打了 9,876 伤害，对面看到了你。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27' }] },
      ],
      game_plan: {
        ...cleanReview.game_plan,
        tempo_check: [
          { ...cleanReview.game_plan.tempo_check[0], actual: '记得 19:19 买 9,876 金币的装备。' },
          { ...cleanReview.game_plan.tempo_check[1], evidence: [{ refs: ['fight:99'], fact: '无依据' }] },
          { phase: 'early', should: '前期稳住发育。', actual: '36:05 满血 2915 阵亡。', evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 满血 2915。' }, { refs: ['fight:99'], fact: '假证据' }] },
        ],
      },
      findings: [good],
    };
    const m2 = scripted([investigate, { toolCalls: [call('submit_review', badCoach, 's1')] }, { toolCalls: [call('submit_review', badCoach, 's2')] }]);
    const r2: any = await runDeepReview({ complete: m2.complete, trace, hero: 'beastmaster', lang: 'zh' });
    const repairProblems = JSON.parse(m2.seen[2].messages.at(-1).content).problems;
    expect(repairProblems).toEqual(expect.arrayContaining([
      expect.objectContaining({ in: 'highlight 1, evidence 2', text: 'fight:99' }),
      expect.objectContaining({ in: 'highlight 2', text: '19:19' }),
      expect.objectContaining({ in: 'highlight 2', text: '看到了你' }),
      expect.objectContaining({ in: 'game_plan.tempo_check[0]', text: '19:19' }),
      expect.objectContaining({ in: 'game_plan.tempo_check[1], evidence 1', text: 'fight:99' }),
    ]));
    expect(r2.review.highlights).toHaveLength(1);
    expect(r2.review.highlights[0].evidence).toHaveLength(1);
    expect(r2.review.game_plan.tempo_check).toEqual([{ phase: 'early', should: '前期稳住发育。', actual: '36:05 满血 2915 阵亡。', evidence: [{ refs: ['death:beastmaster:9'], clock: '36:05', fact: '36:05 满血 2915。' }] }]);

    // nameHeroes cleans hero/place keys and inline handles inside highlights & tempo_check without touching refs.
    const named: any = nameHeroes({
      verdict: 'v',
      highlights: [{ title: 'sven 配合', detail: 'phantom_assassin 阵亡 (cast:beastmaster:primal_roar:6)', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: 'phantom_assassin 被控' }] }],
      game_plan: {
        main_reason: 'your_play',
        why: '针对 phantom_assassin',
        tempo_check: [{ phase: 'mid', should: '针对 phantom_assassin', actual: 'sven 在 dire_top_lane', evidence: [{ refs: ['death:beastmaster:9'], fact: 'sven 旁' }] }],
        evidence: [],
      },
    }, { phantom_assassin: '幻影刺客', sven: '斯温' }, placeNames('zh'));
    expect(named.highlights[0]).toEqual({ title: '斯温 配合', detail: '幻影刺客 阵亡', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '幻影刺客 被控' }] });
    expect(named.game_plan.tempo_check[0]).toEqual({ phase: 'mid', should: '针对 幻影刺客', actual: '斯温 在夜魇上路', evidence: [{ refs: ['death:beastmaster:9'], fact: '斯温 旁' }] });
  });

  it('guards malformed non-array / non-object / non-string review fields without throwing across verify, run, translate, eval, chat and MCP', async () => {
    const malformedEn: any = {
      verdict: 'A close game.',
      findings: [],
      highlights: {},
      blind_spots: 42,
      game_plan: 'invalid',
    };
    const resEn = verifyReview(malformedEn, []);
    expect(resEn.ok).toBe(true);
    expect(resEn.problems).toEqual([]);

    const malformedZh: any = {
      ...malformedEn,
      verdict: '这是一局焦灼的对局。',
      findings: 'not-an-array',
    };
    const resZh = verifyReview(malformedZh, []);
    expect(resZh.ok).toBe(true);
    expect(resZh.problems).toEqual([]);

    const badItemsReview: any = {
      verdict: 'A close game.',
      findings: [],
      highlights: [null, 42, { text: 123, title: 123, detail: null, evidence: 'bad' }, { title: 'Clean start', detail: 'Held lane well.', evidence: [null, 99, { refs: 'bad', fact: 123 }] }],
      game_plan: {
        main_reason: 'your_play',
        why: 'Close.',
        tempo_check: [null, 'x', { phase: 'early', should: 123, actual: {}, evidence: null }, { phase: 'mid', should: 'Map play', actual: 'Good rotation.', evidence: [null] }],
      },
    };
    const resItems = verifyReview(badItemsReview, []);
    expect(resItems.ok).toBe(false);
    // In v149, highlights without any holding evidence are dropped cleanly.
    expect(highlightsOf(badItemsReview.highlights, resItems.problems, resItems.refs)).toEqual([]);
    expect(tempoCheckOf(badItemsReview.game_plan.tempo_check, resItems.problems, resItems.refs)).toEqual([]);

    expect(() => nameHeroes(malformedEn, { phantom_assassin: '幻影刺客' })).not.toThrow();
    expect(() => nameHeroes(badItemsReview, { phantom_assassin: '幻影刺客' })).not.toThrow();
    expect(() => extractTranslatable(malformedEn)).not.toThrow();
    expect(() => extractTranslatable(badItemsReview)).not.toThrow();
    expect(applyTranslation(malformedEn, { verdict: '焦灼对局。', highlights: [], findings: [], blind_spots: [] }, 'zh')).not.toBeNull();
    expect(() => reviewTexts(malformedEn)).not.toThrow();
    expect(() => logicOf(malformedEn)).not.toThrow();
    expect(() => rubricOf(malformedEn, { must_hit: [], must_praise: [] })).not.toThrow();
    expect(() => shapeReview('9100904020', 'beastmaster', 'en', { review: malformedEn })).not.toThrow();
    expect(() => shapeReview('9100904020', 'beastmaster', 'en', { review: badItemsReview })).not.toThrow();
    expect(() => checkedPart(malformedEn)).not.toThrow();
    expect(() => checkedPart(badItemsReview)).not.toThrow();

    const m = scripted([
      investigate,
      {
        toolCalls: [call('submit_review', {
          verdict: '咆哮没有留给幻影刺客的 BKB。',
          highlights: {},
          game_plan: 'bad',
          blind_spots: 99,
          findings: [good],
        }, 's1')],
      },
    ]);
    const ran: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    // v154 flexible structure: malformed non-object optional game_plan is safely dropped without throwing
    // when verified findings still carry the review; when NO verified body sections remain it is refused cleanly as unverified.
    expect(ran.status).toBe('ok');
    expect(ran.review.game_plan).toBeUndefined();
    expect(ran.review.findings).toHaveLength(1);
    expect(ran.review.highlights).toEqual([]);
    expect(ran.review.blind_spots).toEqual([]);

    const mEmpty = scripted([
      investigate,
      {
        toolCalls: [call('submit_review', {
          verdict: '咆哮没有留给幻影刺客的 BKB。',
          highlights: {},
          game_plan: 'bad',
          blind_spots: 99,
          findings: [],
        }, 's1')],
      },
    ]);
    const ranEmpty: any = await runDeepReview({ complete: mEmpty.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(ranEmpty.status).toBe('unverified');
    expect(ranEmpty.review.findings).toEqual([]);

    // Non-array optional fields (highlights / blind_spots) alongside valid game_plan.tempo_check still succeed without throwing.
    const mOk = scripted([
      investigate,
      {
        toolCalls: [call('submit_review', {
          verdict: '咆哮没有留给幻影刺客的 BKB。',
          highlights: {},
          game_plan: defaultGamePlan,
          blind_spots: 99,
          findings: [good],
        }, 's1')],
      },
    ]);
    const ranOk: any = await runDeepReview({ complete: mOk.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(ranOk.status).toBe('ok');
    expect(ranOk.review.findings).toHaveLength(1);
    expect(ranOk.review.highlights).toEqual([]);
    expect(ranOk.review.game_plan.tempo_check).toHaveLength(2);
    expect(ranOk.review.blind_spots).toEqual([]);
  });

  it('the prompt clarifies Dota 2 replay data facts, removes legacy compat bloat, and stays compact (< 10 KB)', () => {
    const s = deepReviewSystem('en');
    // Core safety & judgment rules
    expect(s).toContain('deaths_where');
    expect(s).toContain('damage_share_in_death_windows');
    expect(s).toContain('an ability under `off_cooldown_without_the_mana` could not be cast');
    expect(s).toContain('weigh laning, survival, item/objective trades, and fight execution strictly from what the tools show');
    expect(s).toContain('was not wasted because one target was spell immune');
    expect(s).toContain('ordered by player leverage');
    expect(s).toContain('enemy_context_at_window_start');
    expect(s).toContain('never hand out mechanical next-game numeric quotas');
    // Dota 2 data-fact & v149 coaching clarifications
    expect(s).toContain('first_held');
    expect(s).toContain('first_purchased');
    expect(s).toContain('my_team_courier_deaths_during_delivery');
    expect(s).toContain('controls_on_me');
    expect(s).toContain('match_patch_data');
    expect(s).toContain('mechanics_lookup');
    expect(s).toContain('match_baselines');
    expect(s).toContain('ward_report');
    expect(s).toContain('no vision data');
    expect(s).toContain('highlights');
    expect(s).toContain('tempo_check');
    expect(s).toContain('my_hero_kit_upgrades');
    // No legacy compat or template fluff left in prompt
    expect(s).not.toContain('opening_note');
    expect(s).not.toContain('encouragement');
    expect(s).not.toContain('build_for_plan');
    expect(s).not.toContain('against_your_plan');
    expect(s).not.toContain('the game ended before 25:00');
    expect(s).not.toContain('deaths_before_10 is four or more');
    // Compact (< 10 KB)
    expect(Buffer.byteLength(s, 'utf8')).toBeLessThan(10_000);
    expect(deepReviewSystem('zh')).toContain('ordered by player leverage');
  });

  it('uses clean v154 submit_review schema (optional causal story beats, optional tempo_check, no legacy chapters/fix) and teaches summary vs child refs', () => {
    const props = SUBMIT_REVIEW.input_schema.properties as Record<string, any>;
    expect(Object.keys(props).sort()).toEqual(['blind_spots', 'draft_blueprint', 'findings', 'game_plan', 'highlights', 'story', 'verdict']);
    expect(Object.keys(props.game_plan.properties).sort()).toEqual(['evidence', 'main_reason', 'tempo_check', 'why']);
    expect(props.game_plan.required).toEqual(['main_reason', 'why']);
    const s = deepReviewSystem('en');
    expect(s).toContain('cast:<hero>:<ability>:<n>');
    expect(s).toContain('fights:<hero>:<n>');
    expect(s).toContain('phase:<hero>:<n>');
  });

  it('suggests exact child refs for summary-ref moment failures; a summary still backs only what it states', async () => {
    const { reviewToolkit } = await import('../../lib/agent/review/toolkit.js');
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh' });
    const audit = kit.runTool('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' });
    const fights = kit.runTool('fight_report', { hero: 'beastmaster' });
    const tempo = kit.runTool('tempo_report', { hero: 'beastmaster' });
    const deaths = kit.runTool('death_context', { hero: 'beastmaster', index: 9 });
    const allSources = [kit.context, audit, fights, tempo, deaths];

    // 1. A summary ref backs what the summary states, not what its child records hold: a cast's stun length said
    // of no cast in particular, and a clock a minute off any cast, are rejected under the audit.
    const highlightOf = (text: string) => ({
      verdict: '原始咆哮两次按住法术免疫幻影刺客。',
      highlights: [{ title: '关键咆哮按住魔免幻影刺客', detail: text, evidence: [{ refs: ['audit:beastmaster:primal_roar'], fact: text }] }],
      findings: [],
    });
    const strictCheck = verifyReview(highlightOf('28:27 吼进黑皇杖，定住 3.4 秒。'), allSources);
    expect(strictCheck.ok).toBe(false);
    expect(strictCheck.problems).toEqual([
      { where: 'highlight_evidence', index: 0, item: 0, kind: 'moment', text: '28:27 (not in audit:beastmaster:primal_roar)' },
      { where: 'highlight_evidence', index: 0, item: 0, kind: 'moment', text: '3.4 (not in audit:beastmaster:primal_roar)' },
      { where: 'highlight', index: 0, kind: 'time', text: '28:27' },
      { where: 'highlight', index: 0, kind: 'moment', text: '3.4 (not in audit:beastmaster:primal_roar)' },
    ]);
    expect(verifyReview(highlightOf('有一次吼进黑皇杖，定住 3.4 秒。'), allSources).problems.map((p: any) => p.text)).toEqual(expect.arrayContaining(['3.4 (not in audit:beastmaster:primal_roar)']));
    // Until #625 the same was said of a cast named by its own clock. The audit prints that cast as a row at
    // 27:27, so the line is now held to the cast's record — which holds the 3.4 s, and not another cast's stun.
    expect(verifyReview(highlightOf('27:27 吼进黑皇杖，定住 3.4 秒。'), allSources).problems).toEqual([]);
    expect(verifyReview(highlightOf('27:27 吼进黑皇杖，定住 2.9 秒。'), allSources).problems.map((p: any) => p.text)).toEqual(expect.arrayContaining(['2.9 (not in audit:beastmaster:primal_roar)']));

    // 2. suggestChildRefs points strictly to matching child refs within THAT summary's own tool result.
    expect(suggestChildRefs({ kind: 'moment', text: '27:27 (not in audit:beastmaster:primal_roar)' }, allSources, strictCheck.refs)).toEqual(['cast:beastmaster:primal_roar:6']);
    expect(suggestChildRefs(strictCheck.problems[1], allSources, strictCheck.refs)).toContain('cast:beastmaster:primal_roar:6');
    // fights:<hero> -> fights:<hero>:6 (12:58, 904 damage = 753 hero + 151 Beastmaster Boar)
    expect(suggestChildRefs({ kind: 'moment', text: '12:58 (not in fights:beastmaster)' }, allSources, strictCheck.refs)).toEqual(['fights:beastmaster:6']);
    expect(suggestChildRefs({ kind: 'moment', text: '904 (not in fights:beastmaster)' }, allSources, strictCheck.refs)).toEqual(['fights:beastmaster:6']);
    // tempo:<hero> -> phase:<hero>:5 (40:13, 12 buildings)
    expect(suggestChildRefs({ kind: 'moment', text: '40:13 (not in tempo:beastmaster)' }, allSources, strictCheck.refs)).toEqual(['phase:beastmaster:5']);
    expect(suggestChildRefs({ kind: 'moment', text: '12 (not in tempo:beastmaster)' }, allSources, strictCheck.refs)).toContain('phase:beastmaster:5');
    // deaths:<hero> -> death:<hero>:9 (36:05, 2915 HP); does not leak nested nearby_fight grandchild
    expect(suggestChildRefs({ kind: 'moment', text: '36:05 (not in deaths:beastmaster)' }, allSources, strictCheck.refs)).toEqual(['death:beastmaster:9']);
    expect(suggestChildRefs({ kind: 'moment', text: '2915 (not in deaths:beastmaster)' }, allSources, strictCheck.refs)).toEqual(['death:beastmaster:9']);
    // ability_audit also holds deaths_with_it_ready_and_not_cast (death:beastmaster:9 at 36:05), so it suggests that exact child.
    expect(suggestChildRefs({ kind: 'moment', text: '36:05 (not in audit:beastmaster:primal_roar)' }, allSources, strictCheck.refs)).toEqual(['death:beastmaster:9']);
    // Never leaks an unrelated tool's child ref (12:58 is in fight_report, NOT in ability_audit; 40:13 is in tempo_report, NOT in fights).
    expect(suggestChildRefs({ kind: 'moment', text: '12:58 (not in audit:beastmaster:primal_roar)' }, allSources, strictCheck.refs)).toEqual([]);
    expect(suggestChildRefs({ kind: 'moment', text: '40:13 (not in fights:beastmaster)' }, allSources, strictCheck.refs)).toEqual([]);
    // Non-summary ref or non-matching value returns [].
    expect(suggestChildRefs({ kind: 'moment', text: '27:27 (not in death:beastmaster:9)' }, allSources, strictCheck.refs)).toEqual([]);
    expect(suggestChildRefs({ kind: 'moment', text: '98.7 (not in audit:beastmaster:primal_roar)' }, allSources, strictCheck.refs)).toEqual([]);

    // 3. End-to-end runDeepReview repair payload sends suggested_refs for summary-ref failures and omits it when no child matches.
    const firstSubmit = {
      verdict: '原始咆哮两次按住法术免疫幻影刺客。',
      highlights: [{
        title: '27:27 吼住开着黑皇杖的幻影刺客',
        detail: '27:27 吼住开着黑皇杖的幻影刺客 3.4 秒。',
        evidence: [
          // A cast's stun length, said of no cast in particular: not the audit's, and the 27:27 cast holds it.
          { refs: ['audit:beastmaster:primal_roar'], fact: '吼进黑皇杖，定住 3.4 秒。' },
          { refs: ['audit:beastmaster:primal_roar'], fact: '假数字 98.7 秒。' },
        ],
      }],
      findings: [],
      game_plan: {
        main_reason: 'your_play',
        why: '12:58 团战与 40:13 高地防守决定了局势。',
        tempo_check: [
          {
            phase: 'mid',
            should: '团战打足伤害并转推。',
            actual: '12:58 这波团你打出 904 点伤害。',
            evidence: [{ refs: ['fights:beastmaster'], fact: '有一波团战打出 904 点伤害。' }],
          },
          {
            phase: 'late',
            should: '守住中路高地。',
            actual: '40:13 高地告破。',
            // 40:13 is inside the phase's record; the summary's row for the phase prints only its span.
            evidence: [{ refs: ['tempo:beastmaster'], fact: '40:13 丢掉中路高地塔。' }],
          },
        ],
      },
      blind_spots: ['录像里没有视野数据。'],
    };
    const repairedSubmit = {
      ...firstSubmit,
      highlights: [{
        ...firstSubmit.highlights[0],
        evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒。' }],
      }],
      game_plan: {
        ...firstSubmit.game_plan,
        tempo_check: [
          { ...firstSubmit.game_plan.tempo_check[0], evidence: [{ refs: ['fights:beastmaster:6'], fact: '12:58 团战打出 904 点伤害。' }] },
          { ...firstSubmit.game_plan.tempo_check[1], evidence: [{ refs: ['phase:beastmaster:5'], fact: '40:13 丢掉中路高地塔。' }] },
        ],
      },
    };
    const m = scripted([
      { toolCalls: [
        call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
        call('fight_report', { hero: 'beastmaster' }, 'f'),
        call('economy_and_tempo', { hero: 'beastmaster', sections: ['tempo'] }, 't'),
        call('economy_and_tempo', { hero: 'beastmaster', ref: 'phase:beastmaster:5' }, 't5'),
      ] },
      { toolCalls: [call('submit_review', firstSubmit, 's1')] },
      { toolCalls: [call('submit_review', repairedSubmit, 's2')] },
    ]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    const repairPayload = JSON.parse(m.seen[2].messages.at(-1).content);
    const byText = (prefix: string) => repairPayload.problems.find((p: any) => p.text.startsWith(prefix));
    expect(byText('3.4 (not in audit:beastmaster:primal_roar)')).toMatchObject({
      in: 'highlight 1, evidence 1',
      why: expect.stringContaining('suggested_refs'),
    });
    expect(byText('3.4 (not in audit:beastmaster:primal_roar)').suggested_refs).toContain('cast:beastmaster:primal_roar:6');
    expect(byText('904 (not in fights:beastmaster)').suggested_refs).toEqual(['fights:beastmaster:6']);
    expect(byText('40:13 (not in tempo:beastmaster)').suggested_refs).toEqual(['phase:beastmaster:5']);
    // No child holds 98.7 -> suggested_refs is omitted completely.
    expect(byText('98.7 (not in audit:beastmaster:primal_roar)')).not.toHaveProperty('suggested_refs');
    // After repair using suggested_refs, the highlight keeps its clickable evidence with clock 27:27.
    expect(r.status).toBe('ok');
    expect(r.verification).toMatchObject({ repaired: true, problems: [] });
    expect(r.review.highlights[0].evidence).toEqual([{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 吼进黑皇杖，定住 3.4 秒。' }]);
  });

  it('accepts all 3 War Room tempo phases while strictly rejecting unbacked numbers and fog-of-war vision claims inside tempo_check', async () => {
    const { reviewToolkit } = await import('../../lib/agent/review/toolkit.js');
    const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh' });
    const lane = kit.runTool('lane_report', { hero: 'beastmaster' });
    const tempo = kit.runTool('tempo_report', { hero: 'beastmaster' });
    const audit = kit.runTool('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' });
    const death9 = kit.runTool('death_context', { hero: 'beastmaster', index: 9 });
    const sources = [kit.context, lane, tempo, audit, death9];

    const threePhases = [
      { phase: 'early', should: '前 10 分钟稳住对线补刀并控住线权。', actual: '前 10 分钟共阵亡 4 次（0:47、2:51、6:13、8:27）。', evidence: [{ refs: ['lane:beastmaster'], fact: '10:00 前共阵亡 4 次。' }] },
      { phase: 'mid', should: '赢下团战后把咆哮留给核心并转推外塔。', actual: '27:27 吼进黑皇杖定住 3.4 秒，16 波团战里少死人的 6 波仅 22:57 后拆到建筑，录像不显示战争迷雾。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖定住 3.4 秒。' }, { refs: ['tempo:beastmaster'], fact: '16 波团战里少死人的 6 波只有 22:57 后拆到建筑。' }] },
      { phase: 'late', should: '避免满血留大阵亡并保住高地买活。', actual: '36:05 阵亡时满血 2915，10 次咆哮里只有 4 次给了幻影刺客。', evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 满血 2915 阵亡。' }, { refs: ['audit:beastmaster:primal_roar'], fact: '10 次咆哮里 4 次给了幻影刺客。' }] },
    ];
    const clean = verifyReview({ verdict: '整体节奏清晰。', game_plan: { main_reason: 'your_play', why: '中期赢团未转推且 36:05 留大阵亡。', tempo_check: threePhases }, findings: [] }, sources);
    expect(clean.ok).toBe(true);
    expect(clean.problems).toEqual([]);
    const shipped = tempoCheckOf(threePhases, clean.problems, clean.refs);
    expect(shipped).toHaveLength(3);
    expect(shipped.map((c: any) => c.phase)).toEqual(TEMPO_PHASES);

    // Strictly rejects unbacked numbers AND fog-of-war / sight claims inside `tempo_check`.
    const badVisionAndNum = verifyReview({
      verdict: '整体节奏清晰。',
      game_plan: {
        main_reason: 'your_play',
        why: '节奏失衡。',
        tempo_check: [
          {
            phase: 'mid',
            should: '稳住视野与推进。',
            actual: '你在没有视野的地方走位被对面看到了你，导致 19:19 丢了 9876 金币。',
            evidence: [{ refs: ['tempo:beastmaster'], fact: '对方在视野里发现了你并拆了 99 座塔。' }],
          },
        ],
      },
      findings: [],
    }, sources);
    expect(badVisionAndNum.ok).toBe(false);
    expect(badVisionAndNum.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'plan_tempo', index: 0, kind: 'sight' }),
      expect.objectContaining({ where: 'plan_tempo', index: 0, kind: 'time', text: '19:19' }),
      expect.objectContaining({ where: 'plan_tempo', index: 0, kind: 'number', text: '9876' }),
      expect.objectContaining({ where: 'plan_tempo_evidence', index: 0, item: 0, kind: 'sight' }),
      expect.objectContaining({ where: 'plan_tempo_evidence', index: 0, item: 0, kind: 'moment', text: '99 (not in tempo:beastmaster)' }),
    ]));
    expect(tempoCheckOf([{ phase: 'mid', should: 's', actual: 'x', evidence: [{ refs: ['tempo:beastmaster'], fact: 'x' }] }], badVisionAndNum.problems, badVisionAndNum.refs)).toEqual([]);

    // English vision claim inside tempo_check is also strictly rejected.
    const badEnVision = verifyReview({
      verdict: 'Clear macro review.',
      game_plan: {
        main_reason: 'your_play',
        why: 'Macro stalled.',
        tempo_check: [
          {
            phase: 'mid',
            should: 'Push with allies.',
            actual: 'You walked in without vision and they saw you before the push.',
            evidence: [{ refs: ['tempo:beastmaster'], fact: 'Enemy had full vision of you during the 6 won fights.' }],
          },
        ],
      },
      findings: [],
    }, sources);
    expect(badEnVision.ok).toBe(false);
    expect(badEnVision.problems.filter((p: any) => p.kind === 'sight').length).toBeGreaterThanOrEqual(2);
  });

  it('the prompt states the rules the verifier enforces', () => {
    const s = deepReviewSystem('en');
    expect(s).toContain('MUST write ALL analysis and advice in English');
    expect(s).toContain('must come verbatim from a tool result in this conversation');
    expect(s).toContain('my_team_gold_lead is negative when behind');
    expect(s).toContain('never assume spell immunity stops an ability the tools show pierced it');
    expect(s).toContain('Never join a fact from one record to a different moment');
    expect(SUBMIT_REVIEW.input_schema.properties.findings.items.properties.evidence.items.required).toEqual(['refs', 'fact']);
    expect(s).toContain('submit_review` exactly once');
    expect(SUBMIT_REVIEW.input_schema.properties.findings.maxItems).toBe(3);
  });

  it('enforces v154 adaptive structure guard (findings <= 3, optional tempo_check, strict evidence verification): repairs 7-finding submissions, hard-caps stubborn excess, and catches bad tempo_check evidence', async () => {
    const sevenFindings = Array.from({ length: 7 }, (_, i) => ({ ...good, title: `咆哮问题 ${i + 1}` }));
    const brokenFirst = review(sevenFindings, { game_plan: { main_reason: 'your_play', why: '节奏偏慢。', tempo_check: [] } });
    const repairedSecond = fullReview([good]);
    const m = scripted([
      investigate,
      { toolCalls: [call('submit_review', brokenFirst, 's1')] },
      { toolCalls: [call('submit_review', repairedSecond, 's2')] },
    ]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.verification).toMatchObject({ repaired: true, dropped: 0, problems: [] });
    expect(JSON.parse(m.seen[2].messages.at(-1).content).problems).toEqual(expect.arrayContaining([
      { in: 'findings', text: 'too_many_findings (7 > 3)', why: expect.stringContaining('at most 3') },
    ]));
    expect(r.review.findings).toHaveLength(1);
    expect(r.review.game_plan.tempo_check).toHaveLength(2);

    // v154 flexible structure: a valid review with 0 tempo_check rows and grounded findings succeeds
    // while stubborn excess findings (7 > 3) remain hard-capped to MAX_FINDINGS (3).
    const mStubbornNoTempo = scripted([
      investigate,
      { toolCalls: [call('submit_review', brokenFirst, 's1')] },
      { toolCalls: [call('submit_review', brokenFirst, 's2')] },
    ]);
    const rStubbornNoTempo: any = await runDeepReview({ complete: mStubbornNoTempo.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(rStubbornNoTempo.status).toBe('ok');
    expect(rStubbornNoTempo.review.game_plan.tempo_check).toEqual([]);
    expect(rStubbornNoTempo.review.findings).toHaveLength(3);
    expect(rStubbornNoTempo.verification.dropped).toBe(4);

    // If the model supplies valid tempo_check rows in repair but still exceeds MAX_FINDINGS (7 > 3),
    // the review succeeds with findings hard-capped to MAX_FINDINGS (3).
    const sevenWithTempo = fullReview(sevenFindings);
    const mStubbornExcess = scripted([
      investigate,
      { toolCalls: [call('submit_review', sevenWithTempo, 's1')] },
      { toolCalls: [call('submit_review', sevenWithTempo, 's2')] },
    ]);
    const rStubbornExcess: any = await runDeepReview({ complete: mStubbornExcess.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(rStubbornExcess.status).toBe('ok');
    expect(rStubbornExcess.review.game_plan.tempo_check).toHaveLength(2);
    expect(rStubbornExcess.review.findings).toHaveLength(3);
    expect(rStubbornExcess.verification.dropped).toBe(4);

    // tempo_check rows whose evidence fails verification STILL fail verification and trigger repair.
    const unbackedTempo = review([good], {
      game_plan: {
        ...defaultGamePlan,
        tempo_check: [
          defaultTempoCheck[0],
          { phase: 'early', should: '稳住对线。', actual: '对线期表现稳定。', evidence: [{ refs: ['lane:missing_ref'], fact: '虚构数据' }] },
        ],
      },
    });
    const mBadTempo = scripted([
      investigate,
      { toolCalls: [call('submit_review', unbackedTempo, 's1')] },
      { toolCalls: [call('submit_review', repairedSecond, 's2')] },
    ]);
    const rBadTempo: any = await runDeepReview({ complete: mBadTempo.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(rBadTempo.verification).toMatchObject({ repaired: true, dropped: 0, problems: [] });
    expect(JSON.parse(mBadTempo.seen[2].messages.at(-1).content).problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ in: 'game_plan.tempo_check[1], evidence 1', text: 'lane:missing_ref' }),
    ]));
  });
});

describe('Phase 1 PR-A: explicit lang, hardened sightClaims, sign inversion, typed shares, action checks', () => {
  it('enforces explicit lang: stray CJK in an English review flags only that field without flipping to Chinese; pure English in a Chinese review is rejected', () => {
    const sources = [{ ref: 'fights:x:1', clock: '12:58', my_team_deaths: 3, enemy_deaths: 1 }];
    const enWithStrayZh = {
      verdict: 'Your team lost the 12:58 fight around 肉山.',
      highlights: [{ title: 'Strong lane', detail: 'Good positioning.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 fight.' }] }],
      findings: [{ title: 'Fight timing', claim: 'Entered late at 12:58.', actions: [{ when: 'Before 12:58 fight', do: 'Wait for your initiator.', why: 'Avoid entering alone.' }], evidence: [{ refs: ['fights:x:1'], fact: '12:58 fight ended 3 to 1.' }] }],
      game_plan: {
        main_reason: 'team_play',
        why: 'The 12:58 fight swung momentum.',
        tempo_check: [
          { phase: 'early', should: 'Hold lane.', actual: 'Lane went fine.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 fight.' }] },
          { phase: 'mid', should: 'Fight together.', actual: '12:58 fight swung momentum.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 fight.' }] },
        ],
      },
      blind_spots: ['Fog of war is not recorded.'],
    };
    const rEn = verifyReview(enWithStrayZh, sources, [], { lang: 'en', requireStructure: true });
    expect(rEn.ok).toBe(false);
    // Only verdict carried CJK; English tempo_check/highlights/findings are NOT flagged or converted to Chinese.
    expect(rEn.problems).toEqual([expect.objectContaining({ where: 'verdict', kind: 'language' })]);

    const zhAllEnglish = {
      verdict: 'Your team lost the 12:58 fight.',
      highlights: [],
      findings: [{ title: 'Fight timing', claim: 'Entered late at 12:58.', actions: [{ when: 'Before fight', do: 'Wait for your initiator.', why: 'Stay synced.' }], evidence: [{ refs: ['fights:x:1'], fact: '12:58 fight.' }] }],
      game_plan: enWithStrayZh.game_plan,
      blind_spots: ['Fog of war is not recorded.'],
    };
    const rZh = verifyReview(zhAllEnglish, sources, [], { lang: 'zh', requireStructure: true });
    expect(rZh.ok).toBe(false);
    expect(rZh.problems.some((p: any) => p.where === 'verdict' && p.kind === 'language')).toBe(true);
    expect(rZh.problems.some((p: any) => p.where === 'finding' && p.kind === 'language')).toBe(true);
    expect(rZh.problems.some((p: any) => p.where === 'finding_action' && p.kind === 'language')).toBe(true);

    // Spanish explicit-language guard rejects leaked Chinese characters and punctuation across verdict, findings, and blind_spots.
    const esWithChineseLeak = {
      verdict: '12:58 那波团战决定了局势。',
      highlights: [],
      findings: [{
        title: 'Ritmo de pelea',
        claim: 'Entraste tarde al 12:58，sin respaldo.',
        actions: [{ when: 'Antes de la pelea', do: 'Espera a tu iniciador.', why: 'Evita morir solo.' }],
        evidence: [{ refs: ['fights:x:1'], fact: 'Pelea al 12:58.' }],
      }],
      game_plan: {
        main_reason: 'team_play',
        why: 'La pelea del 12:58 cambió el ritmo.',
        tempo_check: [
          { phase: 'early', should: 'Asegurar línea.', actual: 'La línea fue estable.', evidence: [{ refs: ['fights:x:1'], fact: 'Pelea al 12:58.' }] },
          { phase: 'mid', should: 'Pelear en equipo.', actual: 'La pelea del 12:58 cambió el ritmo.', evidence: [{ refs: ['fights:x:1'], fact: 'Pelea al 12:58.' }] },
        ],
      },
      blind_spots: ['录像不包含战争迷雾数据。'],
    };
    const rEsLeak = verifyReview(esWithChineseLeak, sources, [], { lang: 'es', requireStructure: true });
    expect(rEsLeak.ok).toBe(false);
    expect(rEsLeak.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'verdict', kind: 'language' }),
      expect.objectContaining({ where: 'finding', kind: 'language' }),
      expect.objectContaining({ where: 'blind_spots', kind: 'language' }),
    ]));
    expect(rEsLeak.problems.filter((p: any) => p.where === 'plan_tempo' || p.where === 'finding_action')).toEqual([]);

    const esClean = {
      ...esWithChineseLeak,
      verdict: 'Tu equipo perdió la pelea del 12:58.',
      findings: [{ ...esWithChineseLeak.findings[0], claim: 'Entraste tarde al 12:58, sin respaldo.' }],
      blind_spots: ['El replay no registra la niebla de guerra.'],
    };
    expect(verifyReview(esClean, sources, [], { lang: 'es', requireStructure: true })).toMatchObject({ ok: true, problems: [] });
    expect(verifyText('En la pelea del 12:58 faltó 强驱散。', sources, [], { lang: 'es' })).toEqual({
      ok: false,
      problems: [expect.objectContaining({ kind: 'language' })],
    });
    expect(verifyText('En la pelea del 12:58 faltó disipación fuerte.', sources, [], { lang: 'es' })).toEqual({ ok: true, problems: [] });
  });

  it('closes sightClaims bypasses (无法/replay escape hatch, fog/unseen phrasings) while preserving honest disclaimers and BKB wording', () => {
    expect(sightClaims('你在没有视野的野区被抓，无法逃生。').length).toBeGreaterThan(0);
    expect(sightClaims('The replay shows you walked into enemy vision.').length).toBeGreaterThan(0);
    expect(sightClaims('You did not see them waiting in the fog.').length).toBeGreaterThan(0);
    expect(sightClaims('你在野区摸黑走位被先手。').length).toBeGreaterThan(0);
    expect(sightClaims('你没看到对面辅助绕后。').length).toBeGreaterThan(0);
    // Honest disclaimers, bare blind-spot labels, and BKB (黑皇杖) wording stay clean.
    expect(sightClaims('录像数据里没有视野，无法判断对方是否看得见你。')).toEqual([]);
    expect(sightClaims('录像不显示战争迷雾。')).toEqual([]);
    expect(sightClaims('The replay has no vision data, so we cannot tell whether they could see you.')).toEqual([]);
    expect(sightClaims('战争迷雾')).toEqual([]);
    expect(sightClaims('27:27 吼进黑皇杖，定住 3.4 秒。')).toEqual([]);
  });

  it('allows forward-looking vision-control advice in finding.actions while rejecting past fog claims and mechanical quotas, stripping stubborn bad actions cleanly', async () => {
    const sources = [{ ref: 'death:x:1', t: 600, clock: '10:00', hp: 900 }];
    // Forward-looking actionable vision-control advice in `actions` is permitted (`pastSightClaims`).
    const withForwardVisionAction = review([{
      title: '站位',
      claim: '10:00 阵亡。',
      actions: [{ when: '进野区前', do: '在肉山坑外布假眼建立视野后再进野区。', why: '提前发现对面先手。' }],
      evidence: [{ refs: ['death:x:1'], fact: '10:00 剩 900 血' }],
    }], { verdict: '10:00 阵亡。' });
    expect(verifyReview(withForwardVisionAction, sources, [], { lang: 'zh' }).problems.filter((p: any) => p.where === 'finding_action' && p.kind === 'sight')).toEqual([]);

    // Past-tense replay fog claims and mechanical quotas inside `actions` remain strictly rejected.
    const withPastVisionAction = review([{
      title: '站位',
      claim: '10:00 阵亡。',
      actions: [{ when: '被抓时', do: '当时没视野被敌方假眼照到，下次注意。', why: '避开危险区。' }],
      evidence: [{ refs: ['death:x:1'], fact: '10:00 剩 900 血' }],
    }], { verdict: '10:00 阵亡。' });
    const withQuotaAction = review([{
      title: '站位',
      claim: '10:00 阵亡。',
      actions: [{ when: '下局对线', do: '下局阵亡不超过 3 次。', why: '减少阵亡。' }],
      evidence: [{ refs: ['death:x:1'], fact: '10:00 剩 900 血' }],
    }], { verdict: '10:00 阵亡。' });
    expect(verifyReview(withPastVisionAction, sources, [], { lang: 'zh' }).problems).toContainEqual(expect.objectContaining({ where: 'finding_action', index: 0, kind: 'sight' }));
    expect(verifyReview(withQuotaAction, sources, [], { lang: 'zh' }).problems).toContainEqual(expect.objectContaining({ where: 'finding_action', index: 0, kind: 'quota' }));

    // When a finding's action stubbornly keeps a past-replay vision claim after repair, that action is stripped while the verified claim/evidence survive.
    const badActionFinding = { ...good, actions: [{ when: '团战前', do: '这波没视野被对面假眼照到了，下次别去。', why: '避开危险区。' }] };
    const m = scripted([
      investigate,
      { toolCalls: [call('submit_review', fullReview([badActionFinding]), 's1')] },
      { toolCalls: [call('submit_review', fullReview([badActionFinding]), 's2')] },
    ]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.review.findings).toHaveLength(1);
    expect(r.review.findings[0].actions).toEqual([]);
  });

  it('isolates share/pct values, rejects sign inversions on directional fields, ignores boilerplate/win-chance fields, checks CS/ward counts and 中文万, and resolves string clock `at`', () => {
    const sources = [{
      ref: 'death:luna:1',
      n: 1,
      row: 4210,
      match_id: 9100904020,
      clock: '12:58',
      last_hits: 42,
      my_team_gold_lead: -4500,
      moved_toward_own_fountain: -1800,
      my_team_win_chance_before: 67,
      rule: 'within 1800 units over 30 seconds',
    }];
    // `n: 1` and `last_hits: 42` must NOT back "100%" or "42%".
    expect(verifyText('100% HP and 42% damage share.', sources).problems).toEqual([
      { kind: 'number', text: '100%' },
      { kind: 'number', text: '42%' },
    ]);
    // Boilerplate `row: 4210`, `match_id`, `rule: 1800`, and forbidden `my_team_win_chance_before: 67%` must NOT back claims.
    expect(verifyText('Dealt 4210 damage with 67% win chance.', sources).problems).toEqual([
      { kind: 'number', text: '4210' },
      { kind: 'number', text: '67%' },
    ]);
    // Directional sign inversion: -4500 behind stated as 我方领先 4500 / +4500 / You were ahead by 4.5k, or enemy behind by 4500, or -1800 moved away stated as 往家走了 1800.
    expect(verifyText('我方此时领先 4500 金。', sources).ok).toBe(false);
    expect(verifyText('此时经济差 +4500。', sources).ok).toBe(false);
    expect(verifyText('You were ahead by 4.5k gold.', sources).ok).toBe(false);
    expect(verifyText('The enemy was behind by 4500 gold.', sources).ok).toBe(false);
    expect(verifyText('死前往家走了 1800 码。', sources).ok).toBe(false);
    // Matching negative direction — including enemy-subject framing ("对面领先 4500" / "The enemy was ahead by 4500") and unknown-subject sentences — passes cleanly.
    expect(verifyText('我方此时落后 4500 金。', sources).ok).toBe(true);
    expect(verifyText('对面领先 4500 金。', sources).ok).toBe(true);
    expect(verifyText('The enemy was ahead by 4500 gold.', sources).ok).toBe(true);
    expect(verifyText('敌方比我方领先 4500 金。', sources).ok).toBe(true);
    expect(verifyText('我方比敌方落后 4500 金。', sources).ok).toBe(true);
    expect(verifyText('Axe was ahead by 4500 gold.', sources).ok).toBe(true);
    expect(verifyText('Down 4.5k gold at 12:58.', sources).ok).toBe(true);
    // Explicitly returned progressive detail child record (`push.hitting_count: 4`) backs prose counts while keeping summary-ref isolation.
    const siegeDetail = [{
      ref: 'sieges:beastmaster',
      ref_scope: 'summary',
      pushes_total: 12,
      push: { ref: 'sieges:beastmaster:12', clock: '25:10', hitting_count: 4 },
    }];
    const siegeRev = review(
      [{ title: '推进人数', claim: '25:10 这次有 4 人打塔。', evidence: [{ refs: ['sieges:beastmaster:12'], fact: '25:10 有 4 人打塔。' }], fix: '看清人数再守塔。' }],
      { verdict: '25:10 这次有 4 人打塔。' },
    );
    expect(verifyReview(siegeRev, siegeDetail, [], { lang: 'zh' }).ok).toBe(true);
    // Summary ref itself still does NOT inherit child-only counts: said of no push in particular, the count is
    // not the summary's. (Named by the push's own clock under the summary that lists it, the line is held to
    // that push's record — #625.)
    const siegeSummaryCite = (fact: string) => review(
      [{ title: '推进人数', claim: '25:10 这次有 4 人打塔。', evidence: [{ refs: ['sieges:beastmaster'], fact }], fix: '看清人数再守塔。' }],
      { verdict: '25:10 这次有 4 人打塔。' },
    );
    expect(verifyReview(siegeSummaryCite('有一次有 4 人打塔。'), siegeDetail, [], { lang: 'zh' }).problems).toContainEqual(
      expect.objectContaining({ where: 'finding', kind: 'moment', text: '4 (not in sieges:beastmaster)' }),
    );
    expect(verifyReview(siegeSummaryCite('25:10 有 4 人打塔。'), siegeDetail, [], { lang: 'zh' }).ok).toBe(true);
    expect(verifyReview(siegeSummaryCite('25:10 有 5 人打塔。'), siegeDetail, [], { lang: 'zh' }).problems).toContainEqual(
      expect.objectContaining({ where: 'finding', kind: 'moment', text: '5 (not in sieges:beastmaster)' }),
    );
    // `draft_report` / `hero_matchup` `lane_when_they_met` 0-100 percentages (won/even/lost/own_lanes_won/own_lanes_lost)
    // and `hero_info.base.magic_resistance` back `%` claims, while raw `lanes` and `decision_points.even` counts do not.
    const draftAndDecision = [
      {
        ref: 'draft:beastmaster',
        lane_when_they_met: { lanes: 80, won: 40.8, even: 24.1, lost: 35.1, own_lanes_won: 46.2, own_lanes_lost: 31.0 },
      },
      { ref: 'decision:beastmaster', even: 1 },
    ];
    expect(verifyText('This pairing won 40.8% of public lanes, drew 24.1%, and lost 35.1% (baseline 46.2% won, 31% lost).', draftAndDecision).ok).toBe(true);
    expect(verifyText('100% of fights were even and 80% won.', draftAndDecision).problems).toEqual([
      { kind: 'number', text: '100%' },
      { kind: 'number', text: '80%' },
    ]);
    // Item reference `{ key, value }` percentage bonuses (Butterfly evasion, Cloak magic_resistance, Kaya spell_amp)
    // back `%` claims globally and inside cited evidence, while non-percentage bonuses (`bonus_damage: '25'`) do not.
    const itemRefs = [{
      ref: 'item_info:butterfly',
      item: 'butterfly',
      bonuses: [
        { key: 'bonus_evasion', value: '30' },
        { key: 'bonus_damage', value: '25' },
        { key: 'magic_resistance', value: '20' },
        { key: 'spell_amp', value: '10' },
      ],
    }];
    expect(verifyText('Butterfly grants 30% evasion, 20% magic resistance, and 10% spell amp.', itemRefs).ok).toBe(true);
    expect(verifyText('Butterfly grants 25% evasion.', itemRefs).problems).toEqual([{ kind: 'number', text: '25%' }]);
    const itemEvRev = review(
      [{ title: 'BKB', claim: '蝴蝶提供 30% 闪避。', evidence: [{ refs: ['item_info:butterfly'], fact: '30% BKB' }], fix: '出金箍棒。' }],
      { verdict: '蝴蝶有 30% 闪避。' },
    );
    // Both percentage bonus in cited evidence AND language-neutral acronym title/evidence (`BKB`) pass `{ lang: 'zh' }` cleanly.
    expect(verifyReview(itemEvRev, itemRefs, [], { lang: 'zh' }).ok).toBe(true);
    // Window `peak_lead.value` is an unsigned magnitude (owned by `ahead`), so an enemy window's peak is not misread as `+2585`.
    const enemyWindow = [{
      ref: 'window:beastmaster:1',
      clock: '12:00–20:00',
      ahead: 'enemy',
      peak_lead: { clock: '18:00', value: 2585 },
      lead_at_start: 2100,
    }];
    expect(verifyText('The enemy was ahead by 2585 gold at 18:00.', enemyWindow).ok).toBe(true);
    const enemyWinRev = review(
      [{ title: '中期经济', claim: '18:00 对面领先 2585 金。', evidence: [{ refs: ['window:beastmaster:1'], fact: '18:00 对面领先 2585 金。' }], fix: '稳住发育。' }],
      { verdict: '18:00 对面领先 2585 金。' },
    );
    expect(verifyReview(enemyWinRev, enemyWindow, [], { lang: 'zh' }).ok).toBe(true);
    // Expanded COUNT_UNIT (补刀 / 假眼 / CS) and Chinese 万.
    expect(verifyText('10 分钟只有 25 补刀、插了 8 假眼，打了 2.1万 伤害。', sources).problems).toEqual([
      { kind: 'count', text: '25' },
      { kind: 'count', text: '8' },
      { kind: 'number', text: '2.1万' },
    ]);
    // String `clock` populates `at` on collected ref so evidence cards get a clock badge.
    expect(collectFacts(sources).refs.get('death:luna:1')?.at).toBe(778);
  });

  it('bounds the repair pass to min(6, max(1, maxSteps - firstSteps)) steps and min(10, max(1, maxToolCalls - firstCalls)) tool calls', async () => {
    // 1. Default 28/60 budget: repair pass is capped at 6 steps (never another 28) when the model loops on lookups.
    let turn = 0;
    const repairStepCounter = async () => {
      turn += 1;
      if (turn === 1) return investigate;
      if (turn === 2) return { toolCalls: [call('submit_review', fullReview([good, invented]), 's1')] };
      // Repair pass keeps requesting distinct lookups forever; must terminate after 6 steps (total = 2 + 6 = 8).
      return { toolCalls: [call('game_state', { hero: 'beastmaster', at: 100 + turn * 10 }, `r${turn}`)] };
    };
    const rDefault: any = await runDeepReview({ complete: repairStepCounter, trace, hero: 'beastmaster', lang: 'zh' });
    expect(rDefault.steps).toBe(8);
    expect(rDefault.usage.stages.first.steps).toBe(2);
    expect(rDefault.usage.stages.repair.steps).toBe(6);

    // 2. Remaining budget below cap: maxSteps=5, first uses 2 -> repair gets at most 3 steps; maxToolCalls=4, first uses 3 -> repair gets 1 lookup then only submit_review.
    let turn2 = 0;
    const seenTools: string[][] = [];
    const tightComplete = async (o: any) => {
      turn2 += 1;
      seenTools.push(o.tools.map((t: any) => t.name));
      if (turn2 === 1) return investigate; // 3 tool calls
      if (turn2 === 2) return { toolCalls: [call('submit_review', fullReview([good, invented]), 's1')] };
      if (turn2 === 3) return { toolCalls: [call('game_state', { hero: 'beastmaster', at: 500 }, 'r1')] }; // uses remaining 1 call
      return { toolCalls: [call('submit_review', fullReview([good]), 's2')] };
    };
    const rTight: any = await runDeepReview({ complete: tightComplete, trace, hero: 'beastmaster', lang: 'zh', maxSteps: 5, maxToolCalls: 4 });
    expect(rTight.status).toBe('ok');
    expect(rTight.usage.stages.repair.steps).toBe(2);
    // On turn 4 (after repair spent its 1 remaining lookup), only submit_review is offered.
    expect(seenTools[3]).toEqual(['submit_review']);
  });

  it('urlClaims & verifyReview/verifyText block external URLs as hard errors everywhere without breaking wordingProblems, and blind_spots rejects/drops sight & url claims', async () => {
    expect(urlClaims('See https://example.org/guide. and http://foo.bar/a?b=1）参考https://liquipedia.net/dota2/Axe，详见下文')).toEqual([
      'https://example.org/guide',
      'http://foo.bar/a?b=1',
      'https://liquipedia.net/dota2/Axe',
    ]);
    expect(urlClaims('No links here, just 27:27 and cast:beastmaster:primal_roar:6.')).toEqual([]);
    expect(urlClaims(undefined as any)).toEqual([]);

    // verifyText (chat) treats URLs as hard errors.
    expect(verifyText('Check https://liquipedia.net/dota2/Beastmaster for details.', [])).toEqual({
      ok: false,
      problems: [{ kind: 'url', text: 'https://liquipedia.net/dota2/Beastmaster' }],
    });

    // verifyReview catches URLs across verdict, finding, finding_action, evidence, and blind_spots,
    // and catches vision claims in blind_spots while allowing honest replay-gap disclaimers.
    const dirty = {
      verdict: '详情见 https://evil.example/verdict。',
      highlights: [],
      findings: [{
        title: '链接测试',
        claim: '参考 https://evil.example/claim。',
        actions: [{ when: '团战前', do: '去 https://evil.example/fix 看攻略。', why: '学习打法。' }],
        evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 见 https://evil.example/ev。' }],
      }],
      game_plan: {
        main_reason: 'your_play',
        why: '27:27 吼进黑皇杖。',
        tempo_check: [
          { phase: 'mid', should: '保住先手。', actual: '27:27 吼进黑皇杖。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖。' }] },
          { phase: 'late', should: '保留咆哮。', actual: '27:27 定住 3.4 秒。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 定住 3.4 秒。' }] },
        ],
      },
      blind_spots: [
        '录像数据里没有视野，无法判断对方是否看得见你。',
        '对方在战争迷雾中埋伏并看到了你进野区。',
        '更多参考 https://evil.example/blind。',
      ],
    };
    const roarSource = { ref: 'cast:beastmaster:primal_roar:6', t: 1647, clock: '27:27', target_stunned_seconds: 3.4 };
    const check = verifyReview(dirty, [roarSource], [], { requireStructure: true, lang: 'zh' });
    const hardUrls = check.problems.filter((p: any) => p.kind === 'url' && !p.soft);
    expect(hardUrls.map((p: any) => `${p.where}:${p.index}`)).toEqual(expect.arrayContaining([
      'verdict:0',
      'finding:0',
      'finding_action:0',
      'blind_spots:2',
    ]));
    expect(check.problems.some((p: any) => p.where === 'blind_spots' && p.index === 1 && p.kind === 'sight' && !p.soft)).toBe(true);
    expect(check.problems.some((p: any) => p.where === 'blind_spots' && p.index === 0 && !p.soft)).toBe(false);

    // End-to-end runDeepReview: repair receives REPAIR_HELP.url, and persistent bad blind_spots (sight/url) are stripped while clean blind_spots survive.
    const reviewWithBadBlindSpots = fullReview([good], {
      blind_spots: [
        '录像数据里没有视野，无法判断对方是否看得见你。',
        '你在没有视野的野区被抓。',
        '攻略见 https://evil.example/blind。',
      ],
    });
    const m = scripted([
      investigate,
      { toolCalls: [call('submit_review', reviewWithBadBlindSpots, 's1')] },
      { toolCalls: [call('submit_review', reviewWithBadBlindSpots, 's2')] },
    ]);
    const out: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    const repairProblems = JSON.parse(m.seen[2].messages.at(-1).content).problems;
    expect(repairProblems).toEqual(expect.arrayContaining([
      expect.objectContaining({ in: 'blind_spots 2', why: expect.stringContaining('vision') }),
      expect.objectContaining({ in: 'blind_spots 3', text: 'https://evil.example/blind', why: expect.stringContaining('external URLs') }),
    ]));
    expect(out.status).toBe('ok');
    expect(out.review.blind_spots).toEqual(['录像数据里没有视野，无法判断对方是否看得见你。']);
  });

  it('IGNORED_FACT_KEYS prevents trends/patch/flag_diff metadata numbers from backing claims', () => {
    const metaSource = {
      games_parsed: 4,
      patch_scope: { current_patch: '7.42a', same_patch_games: 91, other_patch_games: 17, cross_patch: true, patches: [{ patch: '7.42a', games: 91, exact: true }] },
      patches: [{ patch: '7.41f', games: 88, exact: true }],
      positions_played: [{ pos: 3, games: 77 }],
      role_counts: { core: 66, support: 55, unknown: 44 },
      excluded_games: { total: 33, turbo: 22, non_standard_mode: 11 },
      flag_diff: { added: 999, removed: 888 },
    };
    const facts = collectFacts([metaSource]);
    for (const forbidden of [7.42, 7.41, 91, 88, 77, 66, 55, 44, 33, 22, 11, 999, 888]) {
      expect(facts.numbers.has(forbidden), `number ${forbidden}`).toBe(false);
      expect(facts.summary.has(forbidden), `summary ${forbidden}`).toBe(false);
    }
    expect(facts.numbers.has(4)).toBe(true);
    expect(verifyText('Dealt 999 damage across 91 games.', [metaSource]).ok).toBe(false);
  });

  it('ZH_HERO_MISNAMES has valid slugs, zero collisions with KNOWN_ZH_NAMES, and preserves community nicknames', () => {
    const validSlugs = new Set(Object.values(STATIC_HEROES as Record<string, any>).map((h) => h.internalSlug));
    const knownList = [...(KNOWN_ZH_NAMES as Set<string>)].filter((n) => typeof n === 'string' && /[\u3400-\u9fff]/.test(n));
    const allMisnames = new Set<string>();
    for (const [slug, list] of Object.entries(ZH_HERO_MISNAMES)) {
      expect(validSlugs.has(slug), `unknown slug ${slug}`).toBe(true);
      const canonical = heroByKey(slug)?.nameZh;
      for (const bad of list) {
        expect(bad.length, bad).toBeGreaterThanOrEqual(2);
        expect(/^[\u3400-\u9fff]+$/.test(bad), bad).toBe(true);
        expect(bad).not.toBe(canonical);
        expect(allMisnames.has(bad), `duplicate misname ${bad}`).toBe(false);
        allMisnames.add(bad);
        expect(KNOWN_ZH_NAMES.has(bad), `exact collision ${bad}`).toBe(false);
        const subHit = knownList.find((k) => k.includes(bad));
        expect(subHit ?? null, `substring collision ${bad} inside ${subHit}`).toBeNull();
      }
    }
    // Natural player shorthands and traditional old translations must never be overwritten.
    for (const nickname of ['拍拍熊', '剑圣', '潮汐', '蓝猫', '火猫', '剃刀', '先知', '德鲁伊', '死灵法师', '白虎', '蚂蚁', '幻影剌客', '天赋法师']) {
      expect(allMisnames.has(nickname), `nickname ${nickname} must stay preserved`).toBe(false);
    }
  });

  it('match-scoped Chinese hero misnames (e.g. 乌萨 → 熊战士) are flagged by wordingProblems and normalized by nameHeroes without touching natural shorthands', () => {
    const matchNames = { ursa: '熊战士', tidehunter: '潮汐猎人', queen_of_pain: '痛苦女王', razor: '雷泽', furion: '自然先知' };
    // Exact live 9091400302 prose cases
    expect(wordingProblems('谁能停住乌萨的普攻', { hero_names: matchNames })).toEqual([
      { kind: 'name', text: '乌萨 (熊战士?)' },
    ]);
    expect(findZhHeroMisnames('乌尔萨和厄萨开超强力量追人', matchNames).map((x) => x.bad)).toEqual(['乌尔萨', '厄萨']);
    const normalized: any = nameHeroes({
      verdict: '这局没人能限制乌萨和厄萨的输出，但拍拍熊和潮汐的对位思路是对的。',
      game_plan: {
        main_reason: 'line_ups',
        why: '谁能停住乌萨的普攻',
        tempo_check: [{ phase: 'mid', should: '限制乌萨', actual: '剃刀与先知思路不同。', evidence: [{ refs: ['build:tidehunter'], fact: '乌萨击杀你 8 次' }] }],
      },
      findings: [{ title: '打不过乌萨', claim: '乌尔萨前期起势', actions: [{ when: '团战', do: '早出风杖限制乌萨', why: '克制乌萨' }], evidence: [] }],
      draft_blueprint: {
        our_strengths: '潮汐先手强',
        our_weaknesses: '缺少限制乌萨的手段',
        win_condition: '防住乌萨',
        teamfight_steps: ['先控乌萨', '再集火后排'],
        my_team_roles: [{ hero: 'tidehunter', job: '顶住乌萨' }],
        enemy_roles: [{ hero: 'ursa', job: '乌萨收割' }],
      },
      blind_spots: [],
    }, matchNames, placeNames('zh'));
    expect(normalized.verdict).toBe('这局没人能限制熊战士和熊战士的输出，但拍拍熊和潮汐的对位思路是对的。');
    expect(normalized.game_plan.why).toBe('谁能停住熊战士的普攻');
    expect(normalized.game_plan.tempo_check[0].actual).toBe('剃刀与先知思路不同。');
    expect(normalized.game_plan.tempo_check[0].evidence[0].fact).toBe('熊战士击杀你 8 次');
    expect(normalized.findings[0].claim).toBe('熊战士前期起势');
    expect(normalized.findings[0].actions[0].do).toBe('早出风杖限制熊战士');
    expect(normalized.draft_blueprint.teamfight_steps[0]).toBe('先控熊战士');
    expect(normalized.draft_blueprint.enemy_roles[0].job).toBe('熊战士收割');

    // Match-scoped: when Ursa is NOT in the match, or in English reviews, "乌萨" is untouched.
    expect(normalizeZhHeroMisnames('谁能停住乌萨的普攻', { tidehunter: '潮汐猎人' })).toBe('谁能停住乌萨的普攻');
    expect(normalizeZhHeroMisnames('谁能停住乌萨的普攻', { ursa: 'Ursa' })).toBe('谁能停住乌萨的普攻');
    expect(wordingProblems('谁能停住乌萨的普攻', { hero_names: { tidehunter: '潮汐猎人' } })).toEqual([]);
  });
});
