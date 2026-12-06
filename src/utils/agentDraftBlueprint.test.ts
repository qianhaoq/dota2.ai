import { describe, expect, it } from 'vitest';
import {
  applyTranslation,
  blueprintOf,
  deepReviewSystem,
  extractTranslatable,
  nameHeroes,
  SUBMIT_REVIEW,
  verifyReview,
  verifyText,
} from '../../lib/agent/deepReview.js';
import { checkedPart } from '../../lib/agent/chat.js';
import { reviewTexts, styleOf } from '../../lib/agent/evalReview.js';

const HERO_NAMES_ZH = {
  razor: '剃刀',
  weaver: '编织者',
  sand_king: '沙王',
  pudge: '帕吉',
  jakiro: '杰奇洛',
  sniper: '狙击手',
  faceless_void: '虚空假面',
  legion_commander: '军团指挥官',
  rubick: '拉比克',
  undying: '不朽尸王',
};

const HERO_NAMES_EN = {
  razor: 'Razor',
  weaver: 'Weaver',
  sand_king: 'Sand King',
  pudge: 'Pudge',
  jakiro: 'Jakiro',
  sniper: 'Sniper',
  faceless_void: 'Faceless Void',
  legion_commander: 'Legion Commander',
  rubick: 'Rubick',
  undying: 'Undying',
};

const DRAFT_SOURCE = {
  tool: 'draft_and_timing',
  hero: 'razor',
  hero_names: HERO_NAMES_ZH,
  draft: {
    ref: 'draft:razor',
    lineups: {
      my_team: [
        { hero: 'razor' }, { hero: 'weaver' }, { hero: 'sand_king' }, { hero: 'pudge' }, { hero: 'jakiro' },
      ],
      enemy: [
        { hero: 'sniper' }, { hero: 'faceless_void' }, { hero: 'legion_commander' }, { hero: 'rubick' }, { hero: 'undying' },
      ],
    },
  },
};

const VALID_BLUEPRINT_ZH = {
  our_strengths: '沙王和杰奇洛提供强阵地团控，剃刀静电连接克制敌方物理核，帕吉穿魔免肢解能破先手。',
  our_weaknesses: '敌方虚空假面和军团指挥官拥有双穿魔免硬控，且狙击手射程极长，拖进大后期正面拉扯吃亏。',
  win_condition: '前中期靠剃刀前排顶线逼团推塔压节奏，用沙王与编织者双切入瓦解狙击手阵地。',
  my_team_roles: [
    { hero: 'razor', job: '前排撑肉吸收第一波伤害，用静电连接废掉军团指挥官或虚空假面的输出。' },
    { hero: 'weaver', job: '侧翼隐身绕后，等决斗和时间结界交出后直切后排狙击手。' },
    { hero: 'sand_king', job: '藏侧翼反手跳地震打断敌方阵型并覆盖狙击手站位。' },
    { hero: 'pudge', job: '出钩破坏狙击手阵地，或留肢解打断决斗与虚空假面大招救队友。' },
    { hero: 'jakiro', job: '后手冰火封路限制敌方跟进并第一时间处理不朽尸王墓碑。' },
  ],
  enemy_roles: [
    { hero: 'sniper', job: '靠远距离阵地持续输出，我方必须靠沙王跳刀和编织者侧翼贴脸处理。' },
    { hero: 'faceless_void', job: '靠时间结界罩核心打爆发，我方阵型要分散并留帕吉大招打断。' },
    { hero: 'legion_commander', job: '靠跳刀决斗抓单滚雪球，我方核心吃线需警惕失踪并抱团反打。' },
    { hero: 'rubick', job: '靠偷大招打反手，沙王和杰奇洛交大后要立刻衔接小技能防被偷。' },
    { hero: 'undying', job: '靠墓碑打阵地消耗，团战优先点掉墓碑再拉扯反打。' },
  ],
  teamfight_steps: [
    '剃刀在队友跟进范围内顶前排吸引火力，绝不在减员或脱节时强接。',
    '帕吉与杰奇洛后手保阵型，沙王与编织者等敌方交完关键控后侧翼切入狙击手。',
  ],
};

const BASE_REVIEW_ZH = {
  verdict: '这是一场中期节奏失控的对局。',
  highlights: [],
  findings: [],
  draft_blueprint: VALID_BLUEPRINT_ZH,
  game_plan: {
    main_reason: 'your_play',
    why: '中期关键节奏点决策失误。',
    tempo_check: [
      {
        phase: 'early',
        should: '前中期建立线上与阵型节奏优势。',
        actual: '本局需要在中期建立节奏优势。',
        evidence: [{ refs: ['draft:razor'], fact: '剃刀对位狙击手与虚空假面阵容。' }],
      },
      {
        phase: 'mid',
        should: '保持接团阵型与反手距离。',
        actual: '团队需要保持接团阵型。',
        evidence: [{ refs: ['draft:razor'], fact: '己方具备沙王与帕吉控制。' }],
      },
    ],
    evidence: [],
  },
  blind_spots: [],
};

describe('PR-2: draft_blueprint strict verification, normalization, translation, and prompt depth', () => {
  it('verifies a complete 5v5 symmetric blueprint cleanly and normalizes localized hero names to canonical keys', () => {
    const localized = {
      ...BASE_REVIEW_ZH,
      draft_blueprint: {
        ...VALID_BLUEPRINT_ZH,
        my_team_roles: [
          { hero: '剃刀', job: VALID_BLUEPRINT_ZH.my_team_roles[0].job },
          ...VALID_BLUEPRINT_ZH.my_team_roles.slice(1),
        ],
      },
    };
    const res = verifyReview(localized, [DRAFT_SOURCE], [], { lang: 'zh' });
    expect(res.problems.filter((p) => !p.soft)).toEqual([]);

    const teams = {
      myTeam: new Set(['razor', 'weaver', 'sand_king', 'pudge', 'jakiro']),
      enemy: new Set(['sniper', 'faceless_void', 'legion_commander', 'rubick', 'undying']),
    };
    const out = blueprintOf(localized.draft_blueprint, res.problems, { heroNames: HERO_NAMES_ZH, teams });
    expect(out).not.toBeNull();
    expect(out!.my_team_roles[0].hero).toBe('razor');
    expect(out!.my_team_roles).toHaveLength(5);
    expect(out!.enemy_roles).toHaveLength(5);
  });

  it('allows forward-looking vision setup in teamfight_steps while rejecting past fog claims, fabricated clocks/numbers, mechanical quotas, and wrong-team or duplicate heroes inside draft_blueprint', () => {
    // 1a. Forward-looking vision-control advice in teamfight_steps is allowed (`pastSightClaims`).
    const forwardVisionOk = {
      ...BASE_REVIEW_ZH,
      draft_blueprint: {
        ...VALID_BLUEPRINT_ZH,
        teamfight_steps: [
          '先在河道和肉山坑附近布假眼建立视野再开团。',
          VALID_BLUEPRINT_ZH.teamfight_steps[1],
        ],
      },
    };
    const vOk = verifyReview(forwardVisionOk, [DRAFT_SOURCE], [], { lang: 'zh' });
    expect(vOk.problems.filter((p) => p.where === 'blueprint_step' && p.kind === 'sight')).toEqual([]);

    // 1b. Past-replay fog-of-war claim in teamfight_steps -> hard sight problem; dropping it leaves <2 steps so blueprintOf returns null.
    const visionBad = {
      ...BASE_REVIEW_ZH,
      draft_blueprint: {
        ...VALID_BLUEPRINT_ZH,
        teamfight_steps: [
          '当时没视野被敌方假眼照到，不要强行开团。',
          VALID_BLUEPRINT_ZH.teamfight_steps[1],
        ],
      },
    };
    const vRes = verifyReview(visionBad, [DRAFT_SOURCE], [], { lang: 'zh' });
    expect(vRes.problems.some((p) => p.where === 'blueprint_step' && p.kind === 'sight')).toBe(true);
    expect(blueprintOf(visionBad.draft_blueprint, vRes.problems, { heroNames: HERO_NAMES_ZH })).toBeNull();

    // 2. Fabricated clock + big number + quota in individual role row -> drops only that bad row while keeping valid rows.
    const rowBad = {
      ...BASE_REVIEW_ZH,
      draft_blueprint: {
        ...VALID_BLUEPRINT_ZH,
        my_team_roles: [
          { hero: 'razor', job: '在 12:34 前拿到 5500 经济，死亡不超过 3 次。' },
          ...VALID_BLUEPRINT_ZH.my_team_roles.slice(1),
        ],
        enemy_roles: [
          { hero: 'razor', job: '错误放进了己方英雄。' }, // wrong side!
          { hero: 'sniper', job: VALID_BLUEPRINT_ZH.enemy_roles[0].job },
          { hero: 'sniper', job: '重复的敌方英雄。' }, // duplicate!
          ...VALID_BLUEPRINT_ZH.enemy_roles.slice(1),
        ],
      },
    };
    const rRes = verifyReview(rowBad, [DRAFT_SOURCE], [], { lang: 'zh' });
    expect(rRes.problems.some((p) => p.where === 'blueprint_my_role' && p.kind === 'time')).toBe(true);
    expect(rRes.problems.some((p) => p.where === 'blueprint_my_role' && p.kind === 'number')).toBe(true);
    expect(rRes.problems.some((p) => p.where === 'blueprint_my_role' && p.kind === 'quota')).toBe(true);
    expect(rRes.problems.some((p) => p.where === 'blueprint_enemy_role' && p.kind === 'structure')).toBe(true);

    const teams = {
      myTeam: new Set(['razor', 'weaver', 'sand_king', 'pudge', 'jakiro']),
      enemy: new Set(['sniper', 'faceless_void', 'legion_commander', 'rubick', 'undying']),
    };
    const kept = blueprintOf(rowBad.draft_blueprint, rRes.problems, { heroNames: HERO_NAMES_ZH, teams });
    expect(kept).not.toBeNull();
    expect(kept!.my_team_roles.map((r) => r.hero)).toEqual(['weaver', 'sand_king', 'pudge', 'jakiro']);
    expect(kept!.enemy_roles.map((r) => r.hero)).toEqual(['sniper', 'faceless_void', 'legion_commander']);
  });

  it('localizes raw hero keys inside blueprint prose via nameHeroes without mutating canonical role hero keys', () => {
    const withRawKey = {
      ...BASE_REVIEW_ZH,
      draft_blueprint: {
        ...VALID_BLUEPRINT_ZH,
        win_condition: '靠 razor 与 sand_king 联动打前中期节奏。',
        my_team_roles: [
          { hero: 'razor', job: '盯紧 sniper 与 legion_commander。' },
          ...VALID_BLUEPRINT_ZH.my_team_roles.slice(1),
        ],
      },
    };
    const named = nameHeroes(withRawKey, HERO_NAMES_ZH, {});
    expect(named.draft_blueprint.win_condition).toBe('靠 剃刀 与 沙王 联动打前中期节奏。');
    expect(named.draft_blueprint.my_team_roles[0].hero).toBe('razor');
    expect(named.draft_blueprint.my_team_roles[0].job).toBe('盯紧 狙击手 与 军团指挥官。');
  });

  it('round-trips draft_blueprint through extractTranslatable and applyTranslation while rejecting hallucinated clocks or vision claims', () => {
    const ext = extractTranslatable(BASE_REVIEW_ZH) as any;
    expect(ext.draft_blueprint.my_team_roles).toHaveLength(5);
    expect(ext.draft_blueprint.enemy_roles).toHaveLength(5);

    const trGood = {
      verdict: 'Midgame tempo slipped away in this match.',
      highlights: [],
      findings: [],
      draft_blueprint: {
        our_strengths: 'Sand King and Jakiro bring area control while Razor drains physical cores and Pudge pierces BKB.',
        our_weaknesses: 'Faceless Void and Legion Commander have dual BKB-piercing lockdown with Sniper behind them.',
        win_condition: 'Force midgame tower fights behind frontline Razor while Sand King and Weaver flank Sniper.',
        my_team_roles: [
          'Frontline and absorb the opening wave while draining Legion Commander or Faceless Void.',
          'Flank backline Sniper after Duel and Chronosphere are committed.',
          'Blink Epicenter from side angles to break Sniper positioning.',
          'Hook to break enemy setup or hold Dismember to interrupt Duel and Chronosphere.',
          'Layer Ice Path and Macropyre on chokes and clear Undying Tombstone first.',
        ],
        enemy_roles: [
          'Long-range siege turret; answer with Sand King Blink and Weaver flank.',
          'Chronosphere burst setup; spread formation and hold Pudge Dismember.',
          'Blink Duel snowball; track map disappearance and group to counter-initiate.',
          'Spell Steal counterplay; follow ultimates with basic spells immediately.',
          'Tombstone attrition; focus Tombstone before extending the fight.',
        ],
        teamfight_steps: [
          'Razor anchors the front only with teammates in follow-up range, never forcing outnumbered fights.',
          'Pudge and Jakiro protect formation while Sand King and Weaver dive Sniper after enemy lockdown commits.',
        ],
      },
      game_plan: {
        why: 'Key midgame tempo decisions cost control.',
        tempo_check: [
          { should: 'Build early lane and formation tempo.', actual: 'Need midgame tempo.', evidence: ['Razor into Sniper and Faceless Void.'] },
          { should: 'Keep tight fight spacing.', actual: 'Keep tight fight spacing.', evidence: ['Sand King and Pudge control.'] },
        ],
        evidence: [],
      },
      blind_spots: [],
    };
    const merged = applyTranslation(BASE_REVIEW_ZH, trGood, 'en', {
      heroes: HERO_NAMES_EN,
      sources: [{ ...DRAFT_SOURCE, hero_names: HERO_NAMES_EN }],
    }) as any;
    expect(merged).not.toBeNull();
    expect(merged.draft_blueprint.my_team_roles.map((r: any) => r.hero)).toEqual(['razor', 'weaver', 'sand_king', 'pudge', 'jakiro']);
    expect(merged.draft_blueprint.enemy_roles.map((r: any) => r.hero)).toEqual(['sniper', 'faceless_void', 'legion_commander', 'rubick', 'undying']);

    // Translation introducing a past-replay vision claim or fabricated clock in draft_blueprint is rejected cleanly.
    const trSight = structuredClone(trGood);
    trSight.draft_blueprint.teamfight_steps[0] = 'You had no vision and were spotted by their ward in fog.';
    expect(applyTranslation(BASE_REVIEW_ZH, trSight, 'en', { heroes: HERO_NAMES_EN })).toBeNull();

    // Translation introducing any vision claim in descriptive fields (e.g. our_weaknesses) is also rejected.
    const trDescSight = structuredClone(trGood);
    trDescSight.draft_blueprint.our_weaknesses = 'Hard to fight without vision of enemy fog.';
    expect(applyTranslation(BASE_REVIEW_ZH, trDescSight, 'en', { heroes: HERO_NAMES_EN })).toBeNull();

    const trClock = structuredClone(trGood);
    trClock.draft_blueprint.win_condition = 'Push high ground by 22:15.';
    expect(applyTranslation(BASE_REVIEW_ZH, trClock, 'en', { heroes: HERO_NAMES_EN })).toBeNull();
  });

  it('teaches root-cause depth, ordered build paths, smoke/ward/reaction separation, frontline role respect, and draft_blueprint in deepReviewSystem', () => {
    const sys = deepReviewSystem('zh');
    expect(sys).toContain('Upstream root cause');
    expect(sys).toContain('Concrete itemization & kit upgrades');
    expect(sys).toContain('unblocked_seconds_from_first_damage');
    expect(sys).toContain('frontline_core');
    expect(sys).toContain('damage_profile_abilities');
  });

  /**
   * The checklist used to say "optional `draft_blueprint`". With one more thing to hand in per card (its big
   * figure), gpt-6.1-terra took the word at its meaning: 0 of 12 Chinese reviews carried a blueprint, against 6
   * of 6 before, and without the list of its fields the English one went too. The line names the part and its
   * fields; whether to hand it in stays the model's — the schema does not require it, and the check takes out
   * one that does not hold.
   */
  it('the checklist names the blueprint and its fields, and the schema leaves handing it in to the model', () => {
    for (const lang of ['zh', 'en', 'ru'] as const) {
      expect(deepReviewSystem(lang)).toContain('- `draft_blueprint` (ground controls in `signature_abilities`/`abilities` — slows!=stuns): `our_strengths`/`our_weaknesses`/`win_condition`, `my_team_roles`/`enemy_roles` (<=5), and 2–4 ordered `teamfight_steps`.');
    }
    expect(SUBMIT_REVIEW.input_schema.required).not.toContain('draft_blueprint');
    expect(SUBMIT_REVIEW.input_schema.properties.draft_blueprint.required).toEqual(['our_strengths', 'our_weaknesses', 'win_condition', 'my_team_roles', 'enemy_roles', 'teamfight_steps']);
  });

  it('includes draft_blueprint prose and role jobs in evalReview reviewTexts() and styleOf() English-leak scoring', () => {
    const zhWithEnglishInBlueprint = {
      ...BASE_REVIEW_ZH,
      verdict: '这局关键在于中期团战站位。',
      highlights: [],
      findings: [],
      draft_blueprint: {
        ...VALID_BLUEPRINT_ZH,
        teamfight_steps: [
          '剃刀负责 frontline 吸收伤害并等 initiation 落地。',
          VALID_BLUEPRINT_ZH.teamfight_steps[1],
        ],
      },
    };
    const texts = reviewTexts(zhWithEnglishInBlueprint);
    expect(texts.some((t) => t.where === 'blueprint_step')).toBe(true);
    expect(texts.filter((t) => t.where === 'blueprint_my_role')).toHaveLength(5);
    expect(texts.filter((t) => t.where === 'blueprint_enemy_role')).toHaveLength(5);
    const style = styleOf(zhWithEnglishInBlueprint);
    expect(style.english?.words).toBeGreaterThanOrEqual(2);
    expect(style.english?.examples).toEqual(expect.arrayContaining(['frontline', 'initiation']));
  });

  it('flags missing finding.actions when requireStructure is enabled', () => {
    const withEmptyActions = {
      ...BASE_REVIEW_ZH,
      findings: [
        {
          title: '中期出装顺序缺少针对狙击手普攻的答案',
          claim: '本局在 10:00 后没有针对狙击手普攻的装备顺序。',
          evidence: [{ refs: ['draft:razor'], fact: '敌方阵容有狙击手。' }],
          actions: [],
        },
      ],
    };
    const strict = verifyReview(withEmptyActions, [DRAFT_SOURCE], [], { requireStructure: true, lang: 'zh' });
    expect(strict.problems.some((p) => p.where === 'finding_action' && p.index === 0 && p.kind === 'missing_actions')).toBe(true);
    const loose = verifyReview(withEmptyActions, [DRAFT_SOURCE], [], { lang: 'zh' });
    expect(loose.problems.some((p) => p.where === 'finding_action' && p.kind === 'missing_actions')).toBe(false);
  });

  it('includes draft_blueprint prose and role jobs in chat checkedPart so follow-up answers citing the blueprint verify cleanly', () => {
    const revWithNums = {
      ...BASE_REVIEW_ZH,
      draft_blueprint: {
        ...VALID_BLUEPRINT_ZH,
        win_condition: '利用 20:00 前 1850 码开团优势压制狙击手。',
        my_team_roles: [
          { hero: 'razor', job: '在 2400 血量线上顶前排吸收第一波输出。' },
          ...VALID_BLUEPRINT_ZH.my_team_roles.slice(1),
        ],
      },
    };
    const part: any = checkedPart(revWithNums);
    expect(part.draft_blueprint).toEqual({
      our_strengths: VALID_BLUEPRINT_ZH.our_strengths,
      our_weaknesses: VALID_BLUEPRINT_ZH.our_weaknesses,
      win_condition: '利用 20:00 前 1850 码开团优势压制狙击手。',
      teamfight_steps: VALID_BLUEPRINT_ZH.teamfight_steps,
      my_team_roles: revWithNums.draft_blueprint.my_team_roles,
      enemy_roles: VALID_BLUEPRINT_ZH.enemy_roles,
    });

    // Follow-up chat answer citing numbers from draft_blueprint passes verifyText cleanly without triggering unverified.
    const check = verifyText('按复盘蓝图，20:00 前靠 1850 码开团压制狙击手，剃刀 2400 血顶前排。', [part], [JSON.stringify(part)], { lang: 'zh' });
    expect(check).toEqual({ ok: true, problems: [] });
  });
});
