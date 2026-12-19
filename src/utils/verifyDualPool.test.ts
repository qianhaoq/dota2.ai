import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  applyTranslation,
  collectKnowledgeFacts,
  pastSightClaims,
  runDeepReview,
  sightClaims,
  verifyReview,
  verifyText,
} from '../../lib/agent/deepReview.js';
import { isKbVerifiedSource, kbLookup } from '../../lib/agent/wikiLookup.js';
import { kbMacroBenchmark } from '../../lib/data/kb/query.js';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const trace742aPreHotfix = { ...trace, match_id: 9105000000 };
const trace742a = { ...trace, match_id: 9106000000 };
const trace741 = { ...trace, match_id: 8500000000 };

const baseSources = [
  {
    ref: 'death:beastmaster:1',
    t: 600,
    clock: '10:00',
    last_hits: 42,
    level: 14,
    hp: 900,
    damage_taken: [{ source: 'phantom_assassin', amount: 1120 }],
    spell_blocked_seconds_in_window: 3.4,
    my_team_gold_lead: -4500,
    item_cost_reference: 4500,
  },
  {
    ref: 'death:beastmaster:2',
    t: 1500,
    clock: '25:00',
    hp: 1400,
    damage_taken: [{ source: 'phantom_assassin', amount: 2850 }],
  },
];

const mkReview = (overrides: Record<string, any> = {}) => ({
  verdict: '10:00 阵亡。',
  highlights: [],
  findings: [
    {
      title: '团战处理',
      claim: '10:00 阵亡。',
      evidence: [{ refs: ['death:beastmaster:1'], fact: '10:00 剩 900 血' }],
      actions: [{ when: '敌方先手前', do: '提前退到安全位置。', why: '避免无谓掉点。' }],
    },
  ],
  game_plan: {
    main_reason: 'your_play',
    why: '关键节点阵亡拖慢节奏。',
    tempo_check: [
      { phase: 'early', should: '对线期稳住血线。', actual: '10:00 阵亡。', evidence: [{ refs: ['death:beastmaster:1'], fact: '10:00 剩 900 血' }] },
      { phase: 'mid', should: '中期团战注意站位。', actual: '25:00 阵亡。', evidence: [{ refs: ['death:beastmaster:2'], fact: '25:00 剩 1400 血' }] },
    ],
  },
  blind_spots: [],
  ...overrides,
});

describe('Phase 2.3: Dual-pool verifyReview (replayFacts + patch-matched fresh kbFacts)', () => {
  it('admits fresh patch-matched KB rule constants in prose and chat, while blocking stale 2024 numbers and uncalled KB constants', () => {
    const attrKb = kbLookup(trace742a, { mode: 'rule', query: 'attributes' }, { lang: 'en' }) as any;
    const objKb = kbLookup(trace742a, { mode: 'rule', query: 'tormentor' }, { lang: 'en' }) as any;
    const bbKb = kbLookup(trace742a, { mode: 'rule', query: 'buyback' }, { lang: 'en' }) as any;
    const potKb = kbLookup(trace742a, { mode: 'rule', query: 'item potency' }, { lang: 'en' }) as any;

    expect(isKbVerifiedSource(attrKb)).toBe(true);
    expect(isKbVerifiedSource(objKb)).toBe(true);
    expect(isKbVerifiedSource(bbKb)).toBe(true);
    expect(isKbVerifiedSource(potKb)).toBe(true);
    const kbSources = [attrKb, objKb, bbKb, potKb];

    // Fresh 7.42a KB constants pass in prose and chat when KB tools were called in this run
    const goodProse = verifyReview(
      mkReview({
        verdict: '10:00 death; universal heroes get 0.45 damage per attribute and 0.125% MR per INT.',
        findings: [{
          title: 'Fight positioning',
          claim: 'Died at 10:00.',
          evidence: [{ refs: ['death:beastmaster:1'], fact: '10:00 HP 900' }],
          actions: [{ when: 'Low HP in lane', do: 'Back off to safety.', why: 'Avoid dying.' }],
        }],
        game_plan: {
          main_reason: 'your_play',
          why: 'Died at 10:00 and 25:00.',
          tempo_check: [
            { phase: 'early', should: 'Contest Tormentor timing.', actual: 'Tormentor spawns at 15:00 and Manta illusions inherit 35% item potency.', evidence: [{ refs: ['death:beastmaster:1'], fact: '10:00 HP 900' }] },
            { phase: 'mid', should: 'Track buyback cooldown.', actual: 'Buyback has a 480 seconds cooldown after 25:00.', evidence: [{ refs: ['death:beastmaster:2'], fact: '25:00 HP 1400' }] },
          ],
        },
      }),
      baseSources,
      [],
      { lang: 'en', kbSources },
    );
    expect(goodProse.hardOk).toBe(true);

    const goodChat = verifyText('Buyback cooldown is 480 seconds and Tormentor spawns at 15:00 with 0.125% INT magic resist.', baseSources, [], { lang: 'en', kbSources });
    expect(goodChat.ok).toBe(true);

    // Without calling KB tools, those KB constants are rejected!
    const withoutKb = verifyText('Buyback cooldown is 480 seconds and Tormentor spawns at 15:00.', baseSources, [], { lang: 'en' });
    expect(withoutKb.ok).toBe(false);

    // Stale 2024 numbers (0.7 universal, 0.1% INT MR, 20:00 Tormentor) are STRICTLY BLOCKED even when KB was called!
    const staleProse = verifyText('Universal gives 0.7 damage and 0.1% INT MR, Tormentor spawns at 20:00.', baseSources, [], { lang: 'en', kbSources });
    expect(staleProse.ok).toBe(false);
    expect(staleProse.problems.map((p: any) => p.text)).toEqual(expect.arrayContaining(['0.7', '0.1%', '20:00']));
  });

  it('rejects stale_unverified and patch-mismatched KB sources in collectKnowledgeFacts and kbLookup', () => {
    const oldPatchKb = kbLookup(trace741, { mode: 'rule', query: 'attributes' }, { lang: 'en' }) as any;
    expect(oldPatchKb.patch_matched).toBe(false);
    expect(isKbVerifiedSource(oldPatchKb)).toBe(false);
    expect(oldPatchKb.kb_verified_facts).toBeUndefined();

    const rejected = collectKnowledgeFacts([
      { freshness: 'stale_unverified', kb_verified_facts: { freshness: 'stale_unverified', constants: [22, 0.7], percentages: [0.1], durations: [300], map_clocks: ['20:00'] } },
      { patch_matched: false, kb_verified_facts: { freshness: 'fresh', patch_matched: false, constants: [20, 0.45], percentages: [0.125], durations: [480], map_clocks: ['15:00'] } },
    ]);
    expect(rejected.constants.size).toBe(0);
    expect(rejected.percentages.size).toBe(0);
    expect(rejected.durations.size).toBe(0);
    expect(rejected.map_clocks.size).toBe(0);
  });

  it('keeps evidence.fact strictly replay-only (zero KB relaxation) while allowing standard Dota shorthand (4号位/5v5/6级/4塔)', () => {
    const bbKb = kbLookup(trace742a, { mode: 'rule', query: 'buyback' }, { lang: 'en' }) as any;
    const objKb = kbLookup(trace742a, { mode: 'rule', query: 'tormentor' }, { lang: 'en' }) as any;

    // KB constant 480s or map clock 15:00 MUST NOT pass inside evidence.fact!
    const kbInEvidence = verifyReview(
      mkReview({
        findings: [{
          title: '买活',
          claim: '10:00 阵亡。',
          evidence: [{ refs: ['death:beastmaster:1'], fact: '15:00 魔方刷新，买活冷却 480 秒' }],
          actions: [{ when: '关键时间点前', do: '留意节奏。', why: '避免错过资源。' }],
        }],
      }),
      baseSources,
      [],
      { lang: 'zh', kbSources: [bbKb, objKb] },
    );
    expect(kbInEvidence.hardOk).toBe(false);
    expect(kbInEvidence.problems.filter((p: any) => p.where === 'finding' && p.kind === 'moment').length).toBeGreaterThanOrEqual(2);

    // Static role & building-tier shorthand passes in evidence.fact
    const shorthandOk = verifyReview(
      mkReview({
        findings: [{
          title: '站位',
          claim: '10:00 阵亡。',
          evidence: [{ refs: ['death:beastmaster:1'], fact: '10:00 4号位和5号位在4塔前交火，剩 900 血' }],
          actions: [{ when: '高地防守时', do: '稳住站位。', why: '减少阵亡。' }],
        }],
      }),
      baseSources,
      [],
      { lang: 'zh' },
    );
    expect(shorthandOk.problems.filter((p: any) => !p.soft)).toEqual([]);

    const shorthandEnOk = verifyReview(
      mkReview({
        verdict: 'Died at 10:00.',
        findings: [{
          title: 'Positioning',
          claim: 'Died at 10:00.',
          evidence: [{ refs: ['death:beastmaster:1'], fact: 'At 10:00 pos 4 and pos 5 fought at tier 4 (T4) with 900 HP.' }],
          actions: [{ when: 'High ground defense', do: 'Wait for your team.', why: 'Avoid staggered deaths.' }],
        }],
        game_plan: {
          main_reason: 'your_play',
          why: 'Key deaths slowed tempo.',
          tempo_check: [
            { phase: 'early', should: 'Stay healthy in lane.', actual: 'Died at 10:00.', evidence: [{ refs: ['death:beastmaster:1'], fact: '10:00 HP 900' }] },
            { phase: 'mid', should: 'Group with team.', actual: 'Died at 25:00.', evidence: [{ refs: ['death:beastmaster:2'], fact: '25:00 HP 1400' }] },
          ],
        },
      }),
      baseSources,
      [],
      { lang: 'en' },
    );
    expect(shorthandEnOk.problems.filter((p: any) => !p.soft)).toEqual([]);

    // Factual match levels (`level 6` / `6级`) and fight headcounts (`5v5`) remain STRICTLY verified against cited replay records!
    const badLevelAndHeadcount = verifyReview(
      mkReview({
        verdict: 'Died at 10:00.',
        findings: [{
          title: 'Positioning',
          claim: 'Died at 10:00.',
          evidence: [{ refs: ['death:beastmaster:1'], fact: 'At 10:00 you were level 6 in a 5v5.' }],
          actions: [{ when: 'Before engaging', do: 'Wait for your team.', why: 'Avoid outnumbered fights.' }],
        }],
        game_plan: {
          main_reason: 'your_play',
          why: 'Key deaths slowed tempo.',
          tempo_check: [
            { phase: 'early', should: 'Stay healthy in lane.', actual: 'Died at 10:00.', evidence: [{ refs: ['death:beastmaster:1'], fact: '10:00 HP 900' }] },
            { phase: 'mid', should: 'Group with team.', actual: 'Died at 25:00.', evidence: [{ refs: ['death:beastmaster:2'], fact: '25:00 HP 1400' }] },
          ],
        },
      }),
      baseSources,
      [],
      { lang: 'en' },
    );
    expect(badLevelAndHeadcount.hardOk).toBe(false);
    expect(badLevelAndHeadcount.problems.filter((p: any) => p.kind === 'moment').length).toBeGreaterThanOrEqual(2);

    // Non-shorthand unbacked integers (16级, 88补刀, 1850伤害) remain STRICTLY rejected in evidence.fact!
    const badEvidence = verifyReview(
      mkReview({
        findings: [{
          title: '站位',
          claim: '10:00 阵亡。',
          evidence: [{ refs: ['death:beastmaster:1'], fact: '10:00 16级吃了 1850 伤害' }],
          fix: '稳住站位。',
        }],
      }),
      baseSources,
      [],
      { lang: 'zh' },
    );
    expect(badEvidence.hardOk).toBe(false);
    expect(badEvidence.problems.filter((p: any) => p.kind === 'moment').length).toBeGreaterThanOrEqual(2);
  });

  it('Hole #1 fix (known.moments): catches cross-moment splicing in prose without false-positiving matched or untimed facts', () => {
    // 2850 damage belongs ONLY to the 25:00 death record, NOT 10:00!
    const spliced = verifyText('10:00 阵亡时承受了 2850 伤害。', baseSources, [], { lang: 'zh' });
    expect(spliced.ok).toBe(false);
    expect(spliced.problems).toContainEqual(expect.objectContaining({ kind: 'moment', text: '2850 (not near 10:00)' }));

    // Matched to the right moment passes cleanly!
    const matched = verifyText('10:00 阵亡承伤 1120，25:00 阵亡承伤 2850。', baseSources, [], { lang: 'zh' });
    expect(matched.ok).toBe(true);

    // Untimed item cost from a static reference tool beside a replay clock does not false-positive!
    const withStaticItem = [...baseSources, { tool: 'reference_lookup', item: 'black_king_bar', cost: 4050 }];
    const staticOk = verifyText('25:00 还没买出 4050 金的黑皇杖。', withStaticItem, [], { lang: 'zh' });
    expect(staticOk.ok).toBe(true);

    // Records with BOTH `t` and `[from, to]` preserve the full interval span so endpoint clocks (20:00) verify cleanly!
    const stretchSource = [{ ref: 'farm:beastmaster:1', t: 600, from: 600, to: 1200, clock: '10:00–20:00', gained_total: 4567 }];
    expect(verifyText('By 20:00 you gained 4567 gold.', stretchSource, [], { lang: 'en' })).toEqual({ ok: true, problems: [] });
  });

  it('Hole #2 fix (known.durations): blocks CS/level integers from backing seconds while accepting genuine duration fields', () => {
    // last_hits is 42 and level is 14 — neither is a duration!
    const csAsSeconds = verifyText('你被控了 42 秒。', baseSources, [], { lang: 'zh' });
    expect(csAsSeconds.ok).toBe(false);
    expect(csAsSeconds.problems).toContainEqual(expect.objectContaining({ kind: 'count', text: '42' }));

    const lvAsSeconds = verifyText('Stunned for 14 seconds.', baseSources, [], { lang: 'en' });
    expect(lvAsSeconds.ok).toBe(false);
    expect(lvAsSeconds.problems).toContainEqual(expect.objectContaining({ kind: 'count', text: '14' }));

    // Genuine duration field `spell_blocked_seconds_in_window: 3.4` passes (exact decimal or rounded integer 3s/4s)!
    const realDur = verifyText('技能被控 3.4 秒（约 4 秒）。', baseSources, [], { lang: 'zh' });
    expect(realDur.ok).toBe(true);
  });

  it('a duration in already-accepted text backs no count, and is still a duration (#799)', () => {
    // The other way round from the case above: text that was checked says "every 22 seconds" and "17 times".
    const accepted = ['The shield comes back every 22 seconds, and he cast it 17 times.', '护盾每 22 秒回来一次，他一共放了 17 次。'];
    for (const [counted, lang] of [['He cast it 22 times.', 'en'], ['他一共放了 22 次。', 'zh']] as const) {
      const out = verifyText(counted, baseSources, accepted, { lang });
      expect(out.ok, counted).toBe(false);
      expect(out.problems, counted).toContainEqual(expect.objectContaining({ kind: 'count', text: '22' }));
    }
    for (const [repeated, lang] of [
      ['The shield comes back every 22 seconds.', 'en'], ['He cast it 17 times.', 'en'],
      ['护盾每 22 秒回来一次。', 'zh'], ['他一共放了 17 次。', 'zh'],
    ] as const) expect(verifyText(repeated, baseSources, accepted, { lang }).ok, repeated).toBe(true);
    // And a count in accepted text does not become a duration.
    expect(verifyText('The shield comes back every 17 seconds.', baseSources, accepted, { lang: 'en' }).ok).toBe(false);
  });

  it('Hole #3 fix (signMismatches): catches directional sign flip even when an unrelated unsigned value collides', () => {
    // baseSources has BOTH `my_team_gold_lead: -4500` (signed) AND `item_cost_reference: 4500` (unsigned)!
    const flippedZh = verifyText('10:00 我方领先 4500 经济。', baseSources, [], { lang: 'zh' });
    expect(flippedZh.ok).toBe(false);
    expect(flippedZh.problems).toContainEqual(expect.objectContaining({ kind: 'number', text: '+4500' }));

    const flippedOp = verifyText('10:00 经济差 +4500。', baseSources, [], { lang: 'zh' });
    expect(flippedOp.ok).toBe(false);

    const correctSign = verifyText('10:00 我方落后 4500 经济。', baseSources, [], { lang: 'zh' });
    expect(correctSign.ok).toBe(true);

    // window_report `{ ahead: 'enemy', peak_lead: { value: 2585 } }` records signed -2585
    const winSources = [{ ref: 'window:x:1', clock: '12:00–20:00', ahead: 'enemy', peak_lead: { value: 2585 } }];
    expect(verifyText('12:00–20:00 敌方领先 2585 经济。', winSources, [], { lang: 'zh' }).ok).toBe(true);
    expect(verifyText('12:00–20:00 我方落后 2585 经济。', winSources, [], { lang: 'zh' }).ok).toBe(true);
    expect(verifyText('12:00–20:00 我方领先 2585 经济。', winSources, [], { lang: 'zh' }).ok).toBe(false);

    // Chinese & English stat bonuses (`+250 生命值。`, `+250 HP.`) must not trigger sign mismatches against a negative lead
    const statBonusSource = { my_team_gold_lead: -250, bonus_health: 250 };
    expect(verifyText('该物品提供 +250 生命值。', statBonusSource, [], { lang: 'zh' })).toEqual({ ok: true, problems: [] });
    expect(verifyText('该物品提供 +250 血量，提升生存。', statBonusSource, [], { lang: 'zh' })).toEqual({ ok: true, problems: [] });
    expect(verifyText('Provides +250 HP.', statBonusSource, [], { lang: 'en' })).toEqual({ ok: true, problems: [] });
    // Non-stat directional sign flip & Latin prefix collision (`+250 assets` != `as`) remain blocked
    expect(verifyText('经济差 +250。', statBonusSource, [], { lang: 'zh' }).ok).toBe(false);
    expect(verifyText('Gold swing +250 assets.', statBonusSource, [], { lang: 'en' }).ok).toBe(false);
  });

  it('separates sightClaims vs pastSightClaims across advice fields vs descriptive fields and preserves translated forward vision advice', () => {
    // Forward-looking vision advice allowed by pastSightClaims, blocked by strict sightClaims
    expect(sightClaims('在肉山坑附近布假眼建立视野后再开雾。').length).toBeGreaterThan(0);
    expect(pastSightClaims('在肉山坑附近布假眼建立视野后再开雾。')).toEqual([]);
    expect(pastSightClaims('Establish vision around Roshan before smoking.')).toEqual([]);

    // Past-tense & affirmative historical fog assertions STILL blocked by pastSightClaims
    expect(pastSightClaims('当时没视野被敌方假眼照到，下次别去了。').length).toBeGreaterThan(0);
    expect(pastSightClaims('敌方有视野，所以下次等队友。').length).toBeGreaterThan(0);
    expect(pastSightClaims('You had no vision and were spotted by their ward.').length).toBeGreaterThan(0);
    expect(pastSightClaims('The enemy could see you, so wait for your team.').length).toBeGreaterThan(0);
    expect(pastSightClaims('Враг мог увидеть тебя, поэтому подожди команду.').length).toBeGreaterThan(0);

    // Allowed in fix, next_game_focus.cue/action, draft_blueprint.teamfight_plan
    const adviceOk = verifyReview(
      mkReview({
        findings: [{
          title: '视野控制',
          claim: '10:00 阵亡。',
          evidence: [{ refs: ['death:beastmaster:1'], fact: '10:00 剩 900 血' }],
          actions: [{ when: '准备进敌方野区前', do: '在肉山坑附近布假眼建立视野，不要独自摸黑进敌方野区。', why: '降低被抓风险。' }],
        }],
        draft_blueprint: {
          our_strengths: '开团稳定。',
          our_weaknesses: '缺反手。',
          win_condition: '围绕强势期推进。',
          my_team_roles: [{ hero: 'beastmaster', job: '先手开团。' }],
          enemy_roles: [{ hero: 'phantom_assassin', job: '切后排。' }],
          teamfight_steps: [
            '先在肉山坑外做好视野再开雾先手。',
            '等敌方核心现身后再交出大招定人集火。',
          ],
        },
      }),
      [...baseSources, { hero_names: { beastmaster: '兽王', phantom_assassin: '幻影刺客' } }],
      [],
      { lang: 'zh' },
    );
    expect(adviceOk.hardOk).toBe(true);

    // Past fog claim in verdict or draft_blueprint.our_weaknesses is STILL blocked!
    const badDescriptive = verifyReview(
      mkReview({
        verdict: '10:00 在敌方视野里阵亡。',
        draft_blueprint: {
          our_strengths: '兽王控制足。',
          our_weaknesses: '10:00 对方看到了你进野区。',
          win_condition: '围绕肉山推进。',
          my_team_roles: [{ hero: 'beastmaster', job: '先手控制。' }],
          enemy_roles: [{ hero: 'phantom_assassin', job: '核心输出。' }],
          teamfight_steps: [
            '先在肉山坑外做好视野再开雾先手。',
            '控住核心后迅速集火秒杀。',
          ],
        },
      }),
      [...baseSources, { hero_names: { beastmaster: '兽王', phantom_assassin: '幻影刺客' } }],
      [],
      { lang: 'zh' },
    );
    expect(badDescriptive.hardOk).toBe(false);
    expect(badDescriptive.problems).toContainEqual(expect.objectContaining({ where: 'verdict', index: 0, kind: 'sight' }));
    expect(badDescriptive.problems).toContainEqual(expect.objectContaining({ where: 'blueprint', index: 1, kind: 'sight' }));

    // Forward-looking vision advice survives applyTranslation!
    const baseRev = mkReview({
      findings: [{
        title: '视野节奏',
        claim: '10:00 阵亡。',
        evidence: [{ refs: ['death:beastmaster:1'], fact: '10:00 剩 900 血' }],
        actions: [{ when: '开雾前', do: '在肉山坑附近布假眼建立视野后再开雾。', why: '提前掌握关键路口信息。' }],
      }],
    });
    const translated = applyTranslation(
      baseRev,
      {
        verdict: 'Died at 10:00.',
        highlights: [],
        findings: [{
          title: 'Vision tempo',
          claim: 'Died at 10:00.',
          evidence: ['HP 900 at 10:00'],
          actions: [{ when: 'Before smoking', do: 'Establish vision around Roshan with observer wards before smoking.', why: 'Control key choke points.' }],
        }],
        game_plan: {
          why: 'Key deaths slowed tempo.',
          tempo_check: [
            { should: 'Keep health high in lane.', actual: 'Died at 10:00.', evidence: ['HP 900 at 10:00'] },
            { should: 'Position carefully midgame.', actual: 'Died at 25:00.', evidence: ['HP 1400 at 25:00'] },
          ],
        },
        blind_spots: [],
      },
      'en',
      { sources: baseSources },
    );
    expect(translated).toBeTruthy();
    expect(translated.findings[0].actions[0].do).toContain('Establish vision');
  });

  it('returns hardOk: true on soft-only notes and skips repair in runDeepReview', async () => {
    const softOnly = verifyReview(
      mkReview({ verdict: '10:00 这条线是 lost。' }),
      baseSources,
      [],
      { lang: 'zh' },
    );
    expect(softOnly.ok).toBe(false);
    expect(softOnly.hardOk).toBe(true);
    expect(softOnly.problems.every((p: any) => p.soft === true)).toBe(true);

    // End-to-end runDeepReview with soft-only wording note runs 0 repair rounds
    const calls = (name: string, args: any, id: string) => ({ id, name, args });
    const replies = [
      { toolCalls: [calls('death_context', { hero: 'beastmaster', index: 1 }, 'c1')] },
      {
        toolCalls: [calls('submit_review', {
          verdict: '这条线是 lost。',
          highlights: [],
          findings: [{ title: '对线阵亡', claim: '对线期阵亡。', evidence: [{ refs: ['death:beastmaster:1'], fact: '对线期阵亡。' }], actions: [{ when: '敌方压线时', do: '稳住站位。', why: '减少对线阵亡。' }] }],
          game_plan: {
            main_reason: 'your_play',
            why: '对线阵亡拖慢了节奏。',
            tempo_check: [
              { phase: 'early', should: '稳住对线。', actual: '对线期阵亡。', evidence: [{ refs: ['death:beastmaster:1'], fact: '对线期阵亡。' }] },
              { phase: 'mid', should: '保持发育。', actual: '保持发育。', evidence: [{ refs: ['death:beastmaster:1'], fact: '对线期阵亡。' }] },
            ],
          },
          blind_spots: [],
        }, 's1')],
      },
    ];
    let idx = 0;
    const out: any = await runDeepReview({
      complete: async () => replies[Math.min(idx++, replies.length - 1)],
      trace,
      hero: 'beastmaster',
      lang: 'zh',
    });
    expect(out.status).toBe('ok');
    expect(out.verification.repaired).toBe(false);
    expect(out.repair_rounds).toBe(0);
    expect(out.verification.problems.every((p: any) => p.soft === true)).toBe(true);
  });

  it('seals dual-pool KB leakage: blocks fabricated counts, cross-type durations, 6% approx KB constants, unfiltered macro dumps, and non-schedule map clocks', () => {
    const objKb = kbLookup(trace742a, { mode: 'rule', query: 'tormentor' }, { lang: 'en' }) as any;
    const bbKb = kbLookup(trace742a, { mode: 'rule', query: 'buyback' }, { lang: 'en' }) as any;
    const waveKb = kbLookup(trace742a, { mode: 'rule', query: 'creep waves' }, { lang: 'en' }) as any;
    const macroAll = kbLookup(trace742a, { mode: 'macro' }, { lang: 'en' }) as any;
    const kbSources = [objKb, bbKb, waveKb, macroAll];

    // 1) Fabricated match counts ("8 deaths", "10 wards", "15 CS") must NOT pass via kb.constants
    const fakeCounts = verifyText('You had 8 deaths, 10 wards, and 15 CS in lane.', baseSources, [], { lang: 'en', kbSources });
    expect(fakeCounts.ok).toBe(false);
    expect(fakeCounts.problems.filter((p: any) => p.kind === 'count').map((p: any) => p.text)).toEqual(
      expect.arrayContaining(['8', '10', '15']),
    );

    // 2) Cross-type leakage: kb.durations (480s, 660s) must NOT back non-duration big numbers (gold/damage)
    const fakeDamageFromDur = verifyText('You took 480 damage and lost 660 gold.', baseSources, [], { lang: 'en', kbSources });
    expect(fakeDamageFromDur.ok).toBe(false);
    expect(fakeDamageFromDur.problems.filter((p: any) => p.kind === 'number').map((p: any) => p.text)).toEqual(
      expect.arrayContaining(['480', '660']),
    );
    // Genuine duration citation still passes
    expect(verifyText('Buyback cooldown is 480 seconds.', baseSources, [], { lang: 'en', kbSources }).ok).toBe(true);

    // 3) Approximate 6% band must NOT let fabricated numbers piggyback on KB constants (4000 barrier != ~4200 damage)
    const fakeApproxKb = verifyText('You took about 4200 damage in that fight.', baseSources, [], { lang: 'en', kbSources });
    expect(fakeApproxKb.ok).toBe(false);
    expect(fakeApproxKb.problems).toContainEqual(expect.objectContaining({ kind: 'number', text: '4200' }));
    // Exact KB constant 4000 (and "4k") still passes
    expect(verifyText('Tormentor starts with a 4000 barrier.', baseSources, [], { lang: 'en', kbSources }).ok).toBe(true);

    // 4) Cross-moment splice guard must NOT be bypassed by kb.durations for non-duration numbers
    const spliceSources = [
      { ref: 'death:beastmaster:1', t: 600, clock: '10:00', hp: 900 },
      { ref: 'death:beastmaster:2', t: 1500, clock: '25:00', damage_taken: [{ source: 'pa', amount: 480 }] },
    ];
    const splicedDur = verifyText('At 10:00 you took 480 damage.', spliceSources, [], { lang: 'en', kbSources });
    expect(splicedDur.ok).toBe(false);
    expect(splicedDur.problems).toContainEqual(expect.objectContaining({ kind: 'moment', text: '480 (not near 10:00)' }));

    // 5) Unfiltered kbMacroBenchmark does not dump 200+ STRATZ cohort/purchase integers into kb.constants
    const rawUnfiltered = kbMacroBenchmark({}) as any;
    expect((rawUnfiltered.kb_verified_facts?.constants ?? []).length).toBeLessThan(30);
    const filteredMacro = kbMacroBenchmark({ role: 'pos1', bracket: 'di' }) as any;
    const diPos1 = filteredMacro.stratz_bracket_timings?.by_bracket_and_role?.di?.pos_1;
    for (const item of diPos1?.top_midgame_items ?? []) {
      if (Number.isFinite(item?.purchases)) {
        expect(filteredMacro.kb_verified_facts?.constants ?? []).not.toContain(item.purchases);
      }
    }

    // 6) Unbounded kb.map_clocks: fabricated match-event timestamps (35:00, 60:00) without schedule/spawn context are BLOCKED,
    //    while genuine Dota 2 map-schedule statements PASS
    const fakeMatchEventClock = verifyText('At 35:00 you died top and at 60:00 you lost the fight.', baseSources, [], { lang: 'en', kbSources });
    expect(fakeMatchEventClock.ok).toBe(false);
    expect(fakeMatchEventClock.problems.filter((p: any) => p.kind === 'time').map((p: any) => p.text)).toEqual(
      expect.arrayContaining(['35:00', '60:00']),
    );
    const fakeMatchClockZh = verifyText('35:00 团战阵亡，60:00 高地被破。', baseSources, [], { lang: 'zh', kbSources });
    expect(fakeMatchClockZh.ok).toBe(false);
    expect(fakeMatchClockZh.problems.filter((p: any) => p.kind === 'time').map((p: any) => p.text)).toEqual(
      expect.arrayContaining(['35:00', '60:00']),
    );
    const validScheduleProse = verifyText('Flagbearer creeps spawn at 30:00 and an extra ranged creep joins at 35:00.', baseSources, [], { lang: 'en', kbSources });
    expect(validScheduleProse.ok).toBe(true);
    const validScheduleZh = verifyText('痛苦魔方在 15:00 刷新，30:00 起每波兵线自带旗手兵。', baseSources, [], { lang: 'zh', kbSources });
    expect(validScheduleZh.ok).toBe(true);
  });

  it('admits kb_item verification on live 7.42a hotfix matches, keeps unchanged items valid across hotfixes, and rejects hotfix-changed or older-patch items with non-contradictory gaps', () => {
    // 1) Live 7.42a post-hotfix match (match_id > 9105770960) matches compiled KB target_hotfix cleanly
    const liveBkb = kbLookup(trace742a, { mode: 'item', item: 'black_king_bar' }, { lang: 'en' }) as any;
    expect(liveBkb.patch_matched).toBe(true);
    expect(isKbVerifiedSource(liveBkb)).toBe(true);
    expect(liveBkb.kb_verified_facts?.constants).toContain(4050);
    expect((liveBkb.gaps ?? []).some((g: any) => g.topic === 'kb_patch')).toBe(false);

    // 2) Pre-hotfix 7.42a match: unchanged item (BKB) still passes exact snapshot comparison,
    //    while hotfix-modified item (horn_of_battle_greater) is rejected with a clear hotfix-specific gap
    const preHotfixBkb = kbLookup(trace742aPreHotfix, { mode: 'item', item: 'black_king_bar' }, { lang: 'en' }) as any;
    expect(preHotfixBkb.patch_matched).toBe(true);
    expect(preHotfixBkb.kb_verified_facts?.constants).toContain(4050);

    const preHotfixHorn = kbLookup(trace742aPreHotfix, { mode: 'item', item: 'horn_of_battle_greater' }, { lang: 'en' }) as any;
    expect(preHotfixHorn.patch_matched).toBe(false);
    expect(preHotfixHorn.kb_verified_facts).toBeUndefined();
    const hornGap = (preHotfixHorn.gaps ?? []).find((g: any) => g.topic === 'kb_patch');
    expect(hornGap?.reason).toContain('horn_of_battle_greater');
    expect(hornGap?.reason).not.toBe('kb_compiled_for_7.42a_does_not_match_game_patch_7.42a');

    // 3) Same major patch (7.42 vs 7.42a): unchanged item (BKB) stays patch_matched with verified cost/cd/mc,
    //    while 7.42a-changed item (skadi) and older major (7.41) STILL reject kb_item cleanly.
    const item742Bkb = kbLookup(trace, { mode: 'item', item: 'black_king_bar' }, { lang: 'en' }) as any;
    expect(item742Bkb.patch_matched).toBe(true);
    expect(isKbVerifiedSource(item742Bkb)).toBe(true);
    expect(item742Bkb.kb_verified_facts?.constants).toEqual(expect.arrayContaining([4050, 50]));
    expect(item742Bkb.kb_verified_facts?.durations).toContain(95);

    const item742Skadi = kbLookup(trace, { mode: 'item', item: 'skadi' }, { lang: 'en' }) as any;
    expect(item742Skadi.patch_matched).toBe(false);
    expect(item742Skadi.kb_verified_facts).toBeUndefined();
    expect((item742Skadi.gaps ?? []).find((g: any) => g.topic === 'kb_patch')?.reason).toContain('skadi');

    const item741 = kbLookup(trace741, { mode: 'item', item: 'black_king_bar' }, { lang: 'en' }) as any;
    expect(item741.patch_matched).toBe(false);
    expect(item741.kb_verified_facts).toBeUndefined();
  });

  it('CLOCK_RE avoids compound-word hyphen (-10:00 from pre-10:00) and punctuation-colon (40:06:) splits while keeping negative pre-horn clocks', () => {
    const enSources = [
      { ref: 'lane:tidehunter', clock: '10:00', deaths_before_10: 3 },
      { ref: 'macro:tidehunter:ld:3', t: 2406, clock: '40:06', bought_back: false, estimated_buyback_cost: 1473 },
      { ref: 'death:tidehunter:0', t: -45, clock: '-0:45', hp: 620 },
    ];
    // English compound hyphen ("pre-10:00", "post-40:06") must parse 10:00 / 40:06, never bogus negative clocks.
    expect(verifyText('Three pre-10:00 deaths set the lane behind.', enSources, [], { lang: 'en' })).toEqual({ ok: true, problems: [] });
    // Trailing punctuation colon ("40:06: bought_back") must stay one clock, never split into standalone 40 and 06.
    expect(verifyText('40:06: died with 1,473 estimated buyback cost.', enSources, [], { lang: 'en' })).toEqual({ ok: true, problems: [] });
    // Genuine negative pre-horn clocks still parse as negative and verify against -0:45.
    expect(verifyText('Died at -0:45 with 620 HP.', enSources, [], { lang: 'en' })).toEqual({ ok: true, problems: [] });
    expect(verifyText('在-0:45阵亡时有 620 血。', enSources, [], { lang: 'zh' })).toEqual({ ok: true, problems: [] });
    // Bogus negative clock (-10:00 preceded by space) is still rejected!
    const badNeg = verifyText('Died at -10:00 in lane.', enSources, [], { lang: 'en' });
    expect(badNeg.ok).toBe(false);
    expect(badNeg.problems).toContainEqual(expect.objectContaining({ kind: 'time', text: '-10:00' }));
    // HH:MM:SS is still ignored (not misparsed as MM:SS).
    expect(verifyText('Timestamp 1:23:45 is ignored.', enSources, [], { lang: 'en' }).problems.filter((p: any) => p.kind === 'time')).toEqual([]);
  });

  it('allows counted integers backed by a card’s own cited child record (e.g. farm:hero:2 last_hits) while still blocking uncited/summed counts', () => {
    const farmSources = [
      {
        ref: 'farm:primal_beast',
        ref_scope: 'summary',
        stretches: [
          {
            ref: 'farm:primal_beast:2',
            t: 600,
            from: 600,
            to: 1200,
            clock: '10:00–20:00',
            me: { gained: 2887, last_hits: 41 },
            gold_by_source: { enemy: { hero_kills_and_assists: 76, buildings: 0 } },
          },
          { ref: 'farm:primal_beast:3', t: 1200, from: 1200, to: 1800, clock: '20:00–30:00', me: { gained: 2667, last_hits: 32 } },
        ],
      },
    ];
    const baseRev = {
      verdict: '中期刷钱效率偏低拖慢了关键装备节奏。',
      highlights: [],
      findings: [{
        title: '中期刷钱不够导致装备偏晚',
        claim: '10:00–20:00 你只有 41 个正补，20:00–30:00 只有 32 个正补。',
        actions: [{ when: '团战结束后兵线推过来时', do: '优先收掉两波线上小兵再转野区。', why: '10:00–20:00 的 41 个正补拉慢了关键装节奏。' }],
        evidence: [{ refs: ['farm:primal_beast:2', 'farm:primal_beast:3'], fact: '10:00–20:00 你 41 个正补；20:00–30:00 32 个正补。' }],
      }],
      game_plan: {
        main_reason: 'your_play',
        why: '中期刷钱效率偏低拖慢了关键装备节奏。',
        tempo_check: [
          { phase: 'mid', should: '优先收线上兵线补足经济。', actual: '10:00–20:00 你只有 41 个正补。', evidence: [{ refs: ['farm:primal_beast:2'], fact: '10:00–20:00 41 个正补。' }] },
          { phase: 'late', should: '保持兵线压力。', actual: '20:00–30:00 只有 32 个正补。', evidence: [{ refs: ['farm:primal_beast:3'], fact: '20:00–30:00 32 个正补。' }] },
        ],
      },
      blind_spots: [],
    };
    const okCheck = verifyReview(baseRev, farmSources, [], { lang: 'zh', requireStructure: true });
    expect(okCheck.problems.filter((p: any) => !p.soft)).toEqual([]);

    // Summed / unbacked count ("73 个正补" = 41 + 32, not in any record) is STILL strictly rejected!
    const summedCheck = verifyReview({
      ...baseRev,
      findings: [{ ...baseRev.findings[0], claim: '10:00 到 30:00 一共拿到 73 个正补。' }],
    }, farmSources, [], { lang: 'zh', requireStructure: true });
    expect(summedCheck.problems).toContainEqual(expect.objectContaining({ where: 'finding', index: 0, kind: 'count', text: '73' }));

    // Non-count gold breakdown fields inside `gold_by_source` (e.g. `hero_kills_and_assists: 76` gold) MUST NOT back a count!
    const goldAsCount = verifyReview({
      ...baseRev,
      findings: [{ ...baseRev.findings[0], claim: '10:00–20:00 你拿到 76 次助攻。' }],
    }, farmSources, [], { lang: 'zh', requireStructure: true });
    expect(goldAsCount.problems).toContainEqual(expect.objectContaining({ where: 'finding', index: 0, kind: 'count', text: '76' }));

    // Codex P1 regression: building-damage fields (`hero_damage_to_buildings`, `team_heroes_damage_to_buildings`)
    // end in `_buildings` but hold damage, NEVER counts — whether nested inside `phases[]` or returned standalone,
    // they must NOT authorize fabricated kill/assist counts!
    const phaseRecord = { ref: 'phase:pb:2', t: 600, from: 600, to: 1200, clock: '10:00–20:00', hero_damage_to_buildings: 42, team_heroes_damage_to_buildings: 85 };
    const dmgRev = {
      verdict: '中期推进偏慢。',
      highlights: [],
      findings: [{
        title: '推进伤害偏低',
        claim: '10:00–20:00 你拿到了 42 次击杀，队友拿到 85 次助攻。',
        actions: [{ when: '赢下团战后', do: '优先推进外塔。', why: '把人头优势换成地图控制。' }],
        evidence: [{ refs: ['phase:pb:2'], fact: '10:00–20:00 建筑伤害 42，全队建筑伤害 85。' }],
      }],
      game_plan: {
        main_reason: 'your_play',
        why: '中期推进偏慢。',
        tempo_check: [
          { phase: 'mid', should: '赢团推塔。', actual: '10:00–20:00 建筑伤害偏低。', evidence: [{ refs: ['phase:pb:2'], fact: '10:00–20:00 建筑伤害 42。' }] },
          { phase: 'late', should: '守住高地。', actual: '推进节奏不足。', evidence: [{ refs: ['phase:pb:2'], fact: '10:00–20:00 全队建筑伤害 85。' }] },
        ],
      },
      blind_spots: [],
    };
    for (const srcList of [[{ ref: 'tempo:pb', ref_scope: 'summary', phases: [phaseRecord] }], [phaseRecord]]) {
      const dmgAsCount = verifyReview(dmgRev, srcList, [], { lang: 'zh', requireStructure: true });
      expect(dmgAsCount.problems).toEqual(expect.arrayContaining([
        expect.objectContaining({ where: 'finding', index: 0, kind: 'count', text: '42' }),
        expect.objectContaining({ where: 'finding', index: 0, kind: 'count', text: '85' }),
      ]));
    }

    // Uncited card / top-level verdict STILL requires known.summary (cannot quote 41 without citing farm:primal_beast:2)!
    const uncitedVerdict = verifyReview({
      ...baseRev,
      verdict: '10:00–20:00 你只有 41 个正补。',
    }, farmSources, [], { lang: 'zh', requireStructure: true });
    expect(uncitedVerdict.problems).toContainEqual(expect.objectContaining({ where: 'verdict', index: 0, kind: 'count', text: '41' }));
  });
});
