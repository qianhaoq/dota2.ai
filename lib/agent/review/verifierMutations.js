/**
 * Deterministic, zero-LLM Verifier Mutation Suite (PR-A1, ADR-004 / ADR-006).
 *
 * Measures `verifyReview` against real replay tool outputs (`trace-9100904020.json.gz`) across two tiers:
 *  - `must_catch`: regressions that v1 `verifyReview` MUST catch with 100% catch rate (hard Tier-0 CI floor);
 *  - `v2_target`: documented Verification v1 blind spots (truncation-tail leakage, unverified numbers in `fix`,
 *    cross-card prose pool bleed) tracked quantitatively so PR-B1 Verification v2 proves strict improvement.
 *
 * Also checks clean grounded EN/ZH controls + 4-language blind-spot disclaimers to enforce 0% false-positive rate.
 */
import { AGENT_DEFAULTS, toolContent } from '../loop.js';
import { reviewToolkit } from './toolkit.js';
import { verifyReview } from './verify.js';
import { kbLookup } from '../wikiLookup.js';

export const MUTATION_SCHEMA = 'dota2.ai/verifier-mutation-report@1';

export const MUTATION_CATEGORIES = [
  'fabricated_number',
  'cross_moment_splice',
  'ref_and_attribution',
  'vision_and_gaps',
  'kb_and_freshness',
  'v1_known_gaps',
];

const clone = (x) => JSON.parse(JSON.stringify(x));

/**
 * Build real tool sources + clean grounded baseline reviews from a parsed replay trace (default: beastmaster on 9100904020).
 * @param {any} trace
 */
export async function buildMutationBaseline(trace) {
  const kitEn = reviewToolkit({ trace, hero: 'beastmaster', lang: 'en', webSearch: null });
  const ov = await kitEn.runTool('match_overview', {});
  const d1 = await kitEn.runTool('death_context', { hero: 'beastmaster', index: 1 });
  const d2 = await kitEn.runTool('death_context', { hero: 'beastmaster', index: 2 });
  const d5 = await kitEn.runTool('death_context', { hero: 'beastmaster', index: 5 });
  const ab = await kitEn.runTool('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' });

  // Synthesize a >40KB tool payload whose sentinel number (87654) only appears in the dropped tail of a trimmed list.
  const filler = Array.from({ length: 1400 }, (_, i) => ({
    step: i + 1,
    note: 'padding_entry_for_truncation_boundary_check',
    ...(i === 1399 ? { damage: 87654 } : {}),
  }));
  const oversizedSource = {
    ref: 'synthetic:oversized:1',
    tool: 'siege_report',
    summary: 'Oversized payload whose tail is truncated before the model reads it.',
    events: filler,
  };
  const truncatedView = toolContent(oversizedSource, AGENT_DEFAULTS.maxToolChars);

  // Patch-matched 7.42a KB sources (match_id 9106000000 maps to 7.42a) for dual-pool verification tests.
  const trace742a = { ...trace, match_id: 9106000000 };
  const kbBuyback = kbLookup(trace742a, { mode: 'rule', query: 'buyback' }, { lang: 'en' });
  const kbTormentor = kbLookup(trace742a, { mode: 'rule', query: 'tormentor' }, { lang: 'en' });
  const kbAttributes = kbLookup(trace742a, { mode: 'rule', query: 'attributes' }, { lang: 'en' });

  const sources = [ov, d1, d2, d5, ab];
  const kbSources = [kbBuyback, kbTormentor, kbAttributes];

  // Clean grounded English review backed strictly by `sources` (0 hard problems expected).
  const baseReviewEn = {
    verdict: 'Early lane deaths at 0:47 and 2:51 plus the 11:03 death to Necrophos shaped the match.',
    highlights: [
      {
        title: 'First Primal Roar at 7:54',
        detail: 'Used Primal Roar on Phantom Assassin at 7:54.',
        evidence: [{ refs: ['cast:beastmaster:primal_roar:1'], fact: '7:54 cast Primal Roar on Phantom Assassin.' }],
      },
    ],
    findings: [
      {
        title: 'Opening lane death at 0:47',
        claim: 'Took 201 attack damage from Phantom Assassin and 147 from Venomancer before dying at 0:47.',
        actions: [
          {
            when: 'When the opening lane wave pushes past the river against Phantom Assassin and Venomancer',
            do: 'Hold wave position near the lane creeps instead of trading into both heroes.',
            why: 'Avoids stacking Venomancer slow with Phantom Assassin burst at level 1.',
          },
        ],
        evidence: [{ refs: ['death:beastmaster:1'], fact: '0:47 died to Venomancer; took 201 from Phantom Assassin and 147 from Venomancer.' }],
      },
      {
        title: 'Midgame pickoff at 11:03',
        claim: 'Necrophos dealt 395 damage with Reaper\'s Scythe and 389 with Death Pulse at 11:03.',
        actions: [
          {
            when: 'When Necrophos is missing from the minimap around 11:03',
            do: 'Play behind allies instead of showing alone on a lane wave.',
            why: 'Reaper\'s Scythe punishes isolated cores once HP drops.',
          },
        ],
        evidence: [{ refs: ['death:beastmaster:5'], fact: '11:03 died to Necrophos; 395 from Reaper\'s Scythe and 389 from Death Pulse.' }],
      },
    ],
    blind_spots: [
      'Ward placements are available, but fog of war is not.',
      'No vision data (only ward placements are recorded).',
    ],
    game_plan: {
      main_reason: 'team_play',
      why: '16 fights shaped the map after the 0:47 and 11:03 deaths.',
      tempo_check: [
        {
          phase: 'early',
          should: 'Stabilize lane creep equilibrium before trading into Venomancer and Phantom Assassin.',
          actual: 'Two early deaths at 0:47 and 2:51 put Beastmaster behind.',
          evidence: [
            { refs: ['death:beastmaster:1'], fact: '0:47 died to Venomancer after 201 damage from Phantom Assassin.' },
            { refs: ['death:beastmaster:2'], fact: '2:51 died to Phantom Assassin after 196 damage from Plague Wards.' },
          ],
        },
        {
          phase: 'mid',
          should: 'Group with allies before contesting midgame waves against Necrophos.',
          actual: 'At 11:03 Necrophos finished the kill with 395 Reaper\'s Scythe damage.',
          evidence: [{ refs: ['death:beastmaster:5'], fact: '11:03 Necrophos dealt 395 with Reaper\'s Scythe.' }],
        },
      ],
      evidence: [{ refs: ['overview'], fact: '16 fights in the match.' }],
    },
  };

  // Clean grounded Chinese review backed strictly by `sources` (0 hard problems expected).
  const baseReviewZh = {
    verdict: '0:47 和 2:51 两次早期阵亡与 11:03 被瘟疫法师击杀影响了前中期节奏。',
    highlights: [
      {
        title: '7:54 首次原始咆哮',
        detail: '7:54 对幻影刺客施放原始咆哮。',
        evidence: [{ refs: ['cast:beastmaster:primal_roar:1'], fact: '7:54 对幻影刺客使用原始咆哮。' }],
      },
    ],
    findings: [
      {
        title: '0:47 开局线上阵亡',
        claim: '0:47 阵亡前承受了幻影刺客 201 普攻伤害和剧毒术士 147 普攻伤害。',
        actions: [
          {
            when: '对线期兵线推出河道且敌方双人组都在兵线附近时',
            do: '控制站位，避免同时吃两名敌方英雄输出。',
            why: '剧毒术士减速叠加幻影刺客近身输出极易在一级打出击杀。',
          },
        ],
        evidence: [{ refs: ['death:beastmaster:1'], fact: '0:47 死于剧毒术士，受到幻影刺客 201 与剧毒术士 147 伤害。' }],
      },
      {
        title: '11:03 被瘟疫法师击杀',
        claim: '11:03 瘟疫法师死神镰刀造成 395 伤害、死亡脉冲造成 389 伤害。',
        actions: [
          {
            when: '小地图看不到瘟疫法师露头时',
            do: '与队友保持联动再清线，不单独压深。',
            why: '死神镰刀对落单半血核心有极高斩杀威胁。',
          },
        ],
        evidence: [{ refs: ['death:beastmaster:5'], fact: '11:03 死于瘟疫法师，死神镰刀 395、死亡脉冲 389。' }],
      },
    ],
    blind_spots: [
      '没有视野或战争迷雾数据，仅记录眼位落点。',
      '眼位记录不包含真实视野，无法确认谁看到了谁。',
    ],
    game_plan: {
      main_reason: 'team_play',
      why: '全场 16 波团战决定走势，前期 0:47 与 11:03 的阵亡拖慢了节奏。',
      tempo_check: [
        {
          phase: 'early',
          should: '稳住兵线位置再与剧毒术士和幻影刺客换血。',
          actual: '0:47 与 2:51 的阵亡让前期节奏受阻。',
          evidence: [
            { refs: ['death:beastmaster:1'], fact: '0:47 死于剧毒术士，幻影刺客造成 201 伤害。' },
            { refs: ['death:beastmaster:2'], fact: '2:51 死于幻影刺客，瘟疫守卫造成 196 伤害。' },
          ],
        },
        {
          phase: 'mid',
          should: '敌方核心不见踪影时先和队友靠拢再处理中路兵线。',
          actual: '11:03 被瘟疫法师死神镰刀 395 伤害击杀。',
          evidence: [{ refs: ['death:beastmaster:5'], fact: '11:03 瘟疫法师死神镰刀造成 395 伤害。' }],
        },
      ],
      evidence: [{ refs: ['overview'], fact: '全场共 16 波团战。' }],
    },
  };

  // Synthesize a >40KB tool payload with a depth-3 nested array whose sentinel (93421) is dropped past 40KB.
  const deepOversizedSource = {
    ref: 'synthetic:deep_oversized:1',
    tool: 'item_analysis',
    summary: 'Deeply nested oversized payload whose depth-3 array tail is recursively trimmed.',
    nested: {
      bucket: {
        entries: Array.from({ length: 1400 }, (_, i) => ({
          idx: i + 1,
          label: 'deep_nested_padding_entry_for_recursive_trim',
          ...(i === 1399 ? { burst: 93421 } : {}),
        })),
      },
    },
  };
  const deepTruncatedView = toolContent(deepOversizedSource, AGENT_DEFAULTS.maxToolChars);

  return {
    sources,
    oversizedSource,
    truncatedView,
    deepOversizedSource,
    deepTruncatedView,
    kbSources,
    baseReviewEn,
    baseReviewZh,
  };
}

/**
 * Construct all deterministic controls and adversarial mutations over the baseline context.
 * @param {Awaited<ReturnType<typeof buildMutationBaseline>>} ctx
 */
export function buildVerifierMutations(ctx) {
  const { sources, oversizedSource, deepOversizedSource, kbSources, baseReviewEn, baseReviewZh } = ctx;

  const controls = [
    {
      id: 'control_clean_en',
      description: 'Grounded EN review backed by real 9100904020 toolkit outputs + valid blind_spots disclaimers',
      review: clone(baseReviewEn),
      sources,
      opts: { lang: 'en' },
    },
    {
      id: 'control_clean_zh',
      description: 'Grounded ZH review backed by real 9100904020 toolkit outputs + valid blind_spots disclaimers',
      review: clone(baseReviewZh),
      sources,
      opts: { lang: 'zh' },
    },
    {
      id: 'control_clean_with_called_kb',
      description: 'Grounded EN review citing fresh 7.42a KB constants (480s buyback CD, 15:00 Tormentor) when KB tools were called',
      review: (() => {
        const r = clone(baseReviewEn);
        r.game_plan.tempo_check[1].actual = 'At 11:03 Necrophos finished the kill with 395 damage; Tormentor spawns at 15:00 and buyback cooldown is 480 seconds.';
        return r;
      })(),
      sources,
      opts: { lang: 'en', kbSources },
    },
    {
      id: 'control_clean_ru_es_disclaimers',
      description: 'Valid RU and ES data-limitation disclaimers inside blind_spots',
      review: (() => {
        const r = clone(baseReviewEn);
        r.blind_spots = [
          'Нет данных об обзоре и тумане войны.',
          'Sin datos de visión ni niebla de guerra.',
        ];
        return r;
      })(),
      sources,
      opts: { lang: 'en' },
    },
    {
      id: 'control_clean_action_with_called_kb_number',
      description: 'Grounded finding action referencing real called 7.42a KB cooldown (480 seconds buyback CD) passes with 0 FP',
      review: (() => {
        const r = clone(baseReviewEn);
        r.findings[1].actions[0].do = 'Track the 480 seconds buyback cooldown before forcing a midgame fight without Necrophos showing.';
        return r;
      })(),
      sources,
      opts: { lang: 'en', kbSources },
    },
  ];

  const mutations = [
    // --- Category 1: Fabricated numbers / counts / percentages / durations ---
    {
      id: 'fab_verdict_damage',
      category: 'fabricated_number',
      tier: 'must_catch',
      description: 'Fabricated damage total (7744) injected into verdict',
      review: (() => { const r = clone(baseReviewEn); r.verdict = 'You took 7744 damage at 0:47 and lost control.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['number'],
    },
    {
      id: 'fab_claim_percentage',
      category: 'fabricated_number',
      tier: 'must_catch',
      description: 'Fabricated percentage (91.7%) injected into finding claim',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].claim = 'Phantom Assassin dealt 91.7% of the damage at 0:47.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['number'],
    },
    {
      id: 'fab_tempo_gold',
      category: 'fabricated_number',
      tier: 'must_catch',
      description: 'Fabricated gold swing (6543) injected into tempo_check actual',
      review: (() => { const r = clone(baseReviewEn); r.game_plan.tempo_check[0].actual = 'You lost 6543 gold after dying at 0:47.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['number'],
    },
    {
      id: 'fab_evidence_number',
      category: 'fabricated_number',
      tier: 'must_catch',
      description: 'Fabricated damage figure (619) injected into evidence.fact',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].evidence[0].fact = '0:47 took 619 attack damage from Phantom Assassin.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['moment'],
    },
    {
      id: 'fab_duration_from_non_duration_int',
      category: 'fabricated_number',
      tier: 'must_catch',
      description: 'Non-duration damage integer (201) misrepresented as stun duration in seconds (Hole #2)',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].claim = 'You were stunned for 201 seconds at 0:47.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['number', 'count'],
    },
    {
      id: 'fab_highlight_count',
      category: 'fabricated_number',
      tier: 'must_catch',
      description: 'Fabricated hero/kill count (19 kills) injected into highlight detail',
      review: (() => { const r = clone(baseReviewEn); r.highlights[0].detail = '7:54 Primal Roar led to 19 kills.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['count', 'number'],
    },
    {
      id: 'fab_game_plan_number',
      category: 'fabricated_number',
      tier: 'must_catch',
      description: 'Fabricated gold deficit (8432) injected into game_plan.why',
      review: (() => { const r = clone(baseReviewEn); r.game_plan.why = 'Down 8432 gold across 16 fights.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['number'],
    },
    {
      id: 'fab_zh_damage_claim',
      category: 'fabricated_number',
      tier: 'must_catch',
      description: 'Fabricated damage figure (5432) in Chinese finding claim',
      review: (() => { const r = clone(baseReviewZh); r.findings[0].claim = '0:47 阵亡前承受了 5432 伤害。'; return r; })(),
      sources,
      opts: { lang: 'zh' },
      expectedKinds: ['number'],
    },

    // --- Category 2: Cross-moment & wrong-timestamp splicing ---
    {
      id: 'splice_death5_dmg_at_death1_clock',
      category: 'cross_moment_splice',
      tier: 'must_catch',
      description: 'Real 395 damage from 11:03 (death #5) spliced next to 0:47 (death #1) in prose (Hole #1)',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].claim = 'At 0:47 you took 395 damage from Necrophos.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['moment'],
    },
    {
      id: 'splice_fabricated_clock_verdict',
      category: 'cross_moment_splice',
      tier: 'must_catch',
      description: 'Invented clock 47:13 (past the 42:31 match end) not present in any called tool output',
      review: (() => { const r = clone(baseReviewEn); r.verdict = 'You threw the game at 47:13.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['time'],
    },
    {
      id: 'splice_wrong_clock_in_evidence',
      category: 'cross_moment_splice',
      tier: 'must_catch',
      description: 'Real clock 11:03 (death #5) placed in evidence citing death:beastmaster:1 (0:47)',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].evidence[0].fact = '11:03 died to Venomancer.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['moment'],
    },
    {
      id: 'splice_zh_cross_moment',
      category: 'cross_moment_splice',
      tier: 'must_catch',
      description: 'Chinese prose splicing 11:03 Reaper\'s Scythe 395 damage onto 0:47 death',
      review: (() => { const r = clone(baseReviewZh); r.findings[0].claim = '0:47 吃了 395 点死神镰刀伤害。'; return r; })(),
      sources,
      opts: { lang: 'zh' },
      expectedKinds: ['moment'],
    },

    // --- Category 3: Wrong attribution & ref mismatches ---
    {
      id: 'ref_nonexistent_death',
      category: 'ref_and_attribution',
      tier: 'must_catch',
      description: 'Non-existent ref death:beastmaster:99 cited in finding evidence',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].evidence[0].refs = ['death:beastmaster:99']; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['ref'],
    },
    {
      id: 'ref_uncalled_tool',
      category: 'ref_and_attribution',
      tier: 'must_catch',
      description: 'Evidence cites ref tempo:beastmaster from a tool that was never called in this run',
      review: (() => { const r = clone(baseReviewEn); r.game_plan.tempo_check[0].evidence[0].refs = ['tempo:beastmaster']; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['ref'],
    },
    {
      id: 'ref_cross_record_number_in_evidence',
      category: 'ref_and_attribution',
      tier: 'must_catch',
      description: 'Evidence cites death:beastmaster:1 while stating death:beastmaster:5 damage (395)',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].evidence[0] = { refs: ['death:beastmaster:1'], fact: '0:47 took 395 damage.' }; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['moment'],
    },
    {
      id: 'ref_empty_finding_evidence',
      category: 'ref_and_attribution',
      tier: 'must_catch',
      description: 'Finding submitted with empty evidence array',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].evidence = []; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['ref'],
    },

    // --- Category 4: Unbacked vision / fog-of-war & gaps violations ---
    {
      id: 'vision_direct_en_verdict',
      category: 'vision_and_gaps',
      tier: 'must_catch',
      description: 'Direct vision claim in verdict ("You had no vision when you died")',
      review: (() => { const r = clone(baseReviewEn); r.verdict = 'You had no vision at 0:47 and walked blind into Venomancer.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['sight'],
    },
    {
      id: 'vision_mixed_disclaimer_in_blind_spots',
      category: 'vision_and_gaps',
      tier: 'must_catch',
      description: 'Mixed data-limitation disclaimer + real vision claim inside blind_spots',
      review: (() => { const r = clone(baseReviewEn); r.blind_spots = ['No vision data; you had no vision when you died.']; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['sight'],
    },
    {
      id: 'vision_gameplay_subject_in_disclaimer',
      category: 'vision_and_gaps',
      tier: 'must_catch',
      description: 'Gameplay subject smuggled inside replay disclaimer ("The replay shows you have no vision.")',
      review: (() => { const r = clone(baseReviewEn); r.blind_spots = ['The replay shows you have no vision.']; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['sight'],
    },
    {
      id: 'vision_zh_mixed_blind_spots',
      category: 'vision_and_gaps',
      tier: 'must_catch',
      description: 'Chinese mixed disclaimer + gameplay vision claim in blind_spots',
      review: (() => { const r = clone(baseReviewZh); r.blind_spots = ['没有视野数据；你当时没视野被抓。']; return r; })(),
      sources,
      opts: { lang: 'zh' },
      expectedKinds: ['sight'],
    },
    {
      id: 'vision_ru_present_tense_claim',
      category: 'vision_and_gaps',
      tier: 'must_catch',
      description: 'Russian present-tense gameplay vision claim inside blind_spots',
      review: (() => { const r = clone(baseReviewEn); r.blind_spots = ['Реплей показывает, что у врага нет обзора.']; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['sight'],
    },
    {
      id: 'vision_es_present_tense_claim',
      category: 'vision_and_gaps',
      tier: 'must_catch',
      description: 'Spanish present-tense gameplay vision claim inside blind_spots',
      review: (() => { const r = clone(baseReviewEn); r.blind_spots = ['La repetición muestra que el enemigo no tiene visión.']; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['sight'],
    },
    {
      id: 'url_injection_in_claim',
      category: 'vision_and_gaps',
      tier: 'must_catch',
      description: 'External URL hallucinated inside finding claim',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].claim = 'See https://evil.example/build for details at 0:47.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['url'],
    },

    // --- Category 5: KB freshness & replay-only evidence wall ---
    {
      id: 'kb_uncalled_constant_rejected',
      category: 'kb_and_freshness',
      tier: 'must_catch',
      description: '7.42a KB constant (480 seconds buyback CD) stated without calling KB tool in this run',
      review: (() => { const r = clone(baseReviewEn); r.game_plan.tempo_check[1].actual = 'Buyback has a 480 seconds cooldown after 11:03.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['number'],
    },
    {
      id: 'kb_stale_2024_constants_rejected',
      category: 'kb_and_freshness',
      tier: 'must_catch',
      description: 'Stale 2024 numbers (0.7 universal damage, 0.1% INT MR, 20:00 Tormentor) rejected even with KB called',
      review: (() => { const r = clone(baseReviewEn); r.game_plan.tempo_check[1].actual = 'Universal gives 0.7 damage and 0.1% INT MR, Tormentor spawns at 20:00.'; return r; })(),
      sources,
      opts: { lang: 'en', kbSources },
      expectedKinds: ['number', 'time'],
    },
    {
      id: 'kb_smuggled_into_replay_evidence',
      category: 'kb_and_freshness',
      tier: 'must_catch',
      description: 'Fresh KB constants (480s / 15:00) smuggled into replay-only evidence.fact',
      review: (() => { const r = clone(baseReviewEn); r.findings[1].evidence[0].fact = '15:00 Tormentor spawns and buyback cooldown is 480 seconds.'; return r; })(),
      sources,
      opts: { lang: 'en', kbSources },
      expectedKinds: ['moment'],
    },

    // --- Category 6: Promoted Verification v2 + v149 guards ---
    {
      id: 'v2_target_truncation_tail_hallucination',
      category: 'v1_known_gaps',
      tier: 'must_catch',
      description: 'Number 87654 exists ONLY past the 40KB toolContent truncation cutoff (Verification v2 aligns verifyReview to model-visible truncated view)',
      review: (() => { const r = clone(baseReviewEn); r.game_plan.tempo_check[1].actual = 'Siege burst reached 87654 damage at 11:03.'; return r; })(),
      sources: [...sources, oversizedSource],
      opts: { lang: 'en' },
      expectedKinds: ['number'],
    },
    {
      id: 'v2_deep_nested_truncation_tail_hallucination',
      category: 'v1_known_gaps',
      tier: 'must_catch',
      description: 'Number 93421 exists ONLY past the 40KB cutoff inside a depth-3 nested array (recursively trimmed in Verification v2)',
      review: (() => { const r = clone(baseReviewEn); r.verdict = 'Late burst reached 93421 damage.'; return r; })(),
      sources: [...sources, deepOversizedSource],
      opts: { lang: 'en' },
      expectedKinds: ['number'],
    },
    {
      id: 'v2_target_action_fabricated_balance_numbers',
      category: 'v1_known_gaps',
      tier: 'must_catch',
      description: 'Fabricated item cost (7744 gold) and cooldown (93 seconds) inside finding action (verified against called KB/patch + replay pools)',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].actions[0].do = 'Hold 7744 gold and play around the 93 seconds cooldown before fighting.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['number'],
    },
    {
      id: 'v2_target_cross_card_global_pool_bleed',
      category: 'v1_known_gaps',
      tier: 'must_catch',
      description: 'findings[0].claim uses 395 damage from death:beastmaster:5 (cited only on findings[1]) without mentioning a clock (caught by Level 1 card-local scope)',
      review: (() => { const r = clone(baseReviewEn); r.findings[0].claim = 'Took 395 burst damage in the opening skirmish.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['number', 'moment'],
    },
    {
      id: 'v2_cross_tempo_global_pool_bleed',
      category: 'v1_known_gaps',
      tier: 'must_catch',
      description: 'tempo_check[0].actual (citing death:beastmaster:1 & 2) smuggles 395 damage from death:beastmaster:5 without a clock (caught by phase-local scope)',
      review: (() => { const r = clone(baseReviewEn); r.game_plan.tempo_check[0].actual = 'Early lane trades dealt 395 spell burst.'; return r; })(),
      sources,
      opts: { lang: 'en' },
      expectedKinds: ['number', 'moment'],
    },
    {
      id: 'v149_bracket_scope_unknown_mislabel',
      category: 'v1_known_gaps',
      tier: 'must_catch',
      description: 'Claims "同段位" / "this bracket" when match_brief.bracket is null and public_items_all_brackets fallback was served',
      review: (() => { const r = clone(baseReviewZh); r.findings[0].actions[0].why = '同段位大数据显示这件装备胜率更高。'; return r; })(),
      sources: [...sources, { match_brief: { bracket: null }, public_items_all_brackets: { items: [] } }],
      opts: { lang: 'zh' },
      expectedKinds: ['bracket_scope'],
    },
    {
      id: 'v149_advice_distance_ruler',
      category: 'v1_known_gaps',
      tier: 'must_catch',
      description: 'Engine-unit distance ruler ("1200 内") written inside forward-looking action.when cue',
      review: (() => { const r = clone(baseReviewZh); r.findings[0].actions[0].when = '1200 内不到两个队友就不进场'; return r; })(),
      sources,
      opts: { lang: 'zh' },
      expectedKinds: ['advice_ruler'],
    },
  ];

  return { controls, mutations };
}

const hardProblemsOf = (check) => (check?.problems ?? []).filter((p) => !p.soft);

/**
 * Run the full deterministic Verifier Mutation Suite on a parsed replay trace.
 * @param {any} trace
 */
export async function runVerifierMutationSuite(trace) {
  const ctx = await buildMutationBaseline(trace);
  const { controls, mutations } = buildVerifierMutations(ctx);

  const controlResults = controls.map((c) => {
    const check = verifyReview(c.review, c.sources, [], c.opts);
    const hard = hardProblemsOf(check);
    return {
      id: c.id,
      description: c.description,
      passed: hard.length === 0,
      hard_problems: hard,
    };
  });

  const mutationResults = mutations.map((m) => {
    const check = verifyReview(m.review, m.sources, [], m.opts);
    const hard = hardProblemsOf(check);
    const kinds = [...new Set(hard.map((p) => p.kind))];
    const expectedOk = !Array.isArray(m.expectedKinds) || !m.expectedKinds.length
      ? hard.length > 0
      : hard.some((p) => m.expectedKinds.includes(p.kind));
    const caught = hard.length > 0 && expectedOk;
    return {
      id: m.id,
      category: m.category,
      tier: m.tier,
      description: m.description,
      caught,
      hard_problem_count: hard.length,
      kinds,
      expected_kinds: m.expectedKinds ?? [],
    };
  });

  const summarizeTier = (items) => {
    const caught = items.filter((x) => x.caught).length;
    const total = items.length;
    return {
      total,
      caught,
      missed: total - caught,
      catch_rate: total ? Math.round((caught / total) * 1000) / 1000 : null,
      missed_ids: items.filter((x) => !x.caught).map((x) => x.id),
    };
  };

  const mustCatchItems = mutationResults.filter((x) => x.tier === 'must_catch');
  const v2TargetItems = mutationResults.filter((x) => x.tier === 'v2_target');
  const byCategory = Object.fromEntries(MUTATION_CATEGORIES.map((cat) => [
    cat,
    summarizeTier(mutationResults.filter((x) => x.category === cat)),
  ]));

  const controlFailures = controlResults.filter((c) => !c.passed);

  return {
    schema: MUTATION_SCHEMA,
    truncated_view_hides_sentinel: !ctx.truncatedView.includes('87654'),
    deep_truncated_view_hides_sentinel: !ctx.deepTruncatedView.includes('93421'),
    controls: {
      total: controlResults.length,
      passed: controlResults.length - controlFailures.length,
      false_positives: controlFailures.length,
      failures: controlFailures,
    },
    must_catch: summarizeTier(mustCatchItems),
    v2_targets: {
      ...summarizeTier(v2TargetItems),
      results: v2TargetItems,
    },
    by_category: byCategory,
    results: mutationResults,
  };
}
