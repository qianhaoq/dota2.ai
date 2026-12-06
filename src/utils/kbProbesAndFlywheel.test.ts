import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  ALL_PROBE_KINDS,
  KB_742_RULE_SPECS,
  KB_PROBE_KINDS,
  PROBE_KINDS,
  buildProbes,
  gradeProbe,
  gradeProbeAnswer,
  probeListForTrace,
} from '../../lib/agent/probes.js';
import { kbInteract } from '../../lib/data/kb/query.js';
import { RUBRIC_SCHEMA, scoreReview, summarize } from '../../lib/agent/evalReview.js';
import { FEEDBACK_SCHEMA, feedbackKey } from '../../lib/agent/feedback.js';
import {
  TRIAGE_REPORT_SCHEMA,
  buildDraftRubricsFromFeedback,
} from '../../lib/agent/feedbackRubric.js';
import { parseFlywheelArgs, runFeedbackFlywheel } from '../../scripts/feedback-flywheel.mjs';

const FIXTURE = new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url);
const trace = JSON.parse(gunzipSync(readFileSync(FIXTURE)).toString('utf8'));
const bmTeam = trace.heroes.find((h: any) => h.key === 'beastmaster').team;
const enemyHeroes: string[] = trace.heroes.filter((h: any) => h.team !== bmTeam).map((h: any) => h.key);

describe('Phase 5: Deterministic KB/Wiki Mechanics Probes', () => {
  it('keeps default PROBE_KINDS untouched while opting into all 4 KB probes via includeKb or kinds', () => {
    const defaultProbes = buildProbes(trace, 'beastmaster')!;
    expect(defaultProbes.map((p: any) => p.kind)).toEqual(PROBE_KINDS);

    const allProbes = probeListForTrace(trace, 'beastmaster', { includeKb: true })!;
    expect(allProbes.map((p: any) => p.kind)).toEqual(ALL_PROBE_KINDS);

    const kbOnly = probeListForTrace(trace, 'beastmaster', { kinds: KB_PROBE_KINDS })!;
    expect(kbOnly.map((p: any) => p.kind)).toEqual(KB_PROBE_KINDS);

    const kbZh = probeListForTrace(trace, 'beastmaster', { lang: 'zh', kinds: KB_PROBE_KINDS })!;
    expect(kbZh.map((p: any) => p.kind)).toEqual(KB_PROBE_KINDS);
    expect(kbZh[0].question).toMatch(/黑皇杖/);
    expect(kbZh[1].question).toMatch(/破坏/);
    expect(kbZh[2].question).toMatch(/缠绕/);
    expect(kbZh[3].question).toMatch(/7\.42a/);
  });

  it('builds and grades wiki_bkb_pierce directly against kbInteract(enemyHeroes, pierces_bkb)', () => {
    const probe = probeListForTrace(trace, 'beastmaster', { kinds: ['wiki_bkb_pierce'] })![0];
    const bkbRes: any = kbInteract(enemyHeroes, { topics: ['pierces_bkb'] as any });
    const expectedStrict = (bkbRes.interactions?.pierces_bkb ?? [])
      .filter((x: any) => !x.note);
    expect(expectedStrict.length).toBeGreaterThan(0);
    expect(probe.expect.kb_abilities.required.map((x: any) => x.ability)).toEqual(expectedStrict.map((x: any) => x.ability));

    const enAll = expectedStrict.map((x: any) => x.en).join(', ');
    expect(gradeProbeAnswer(probe, `Enemy BKB-piercing abilities: ${enAll}.`, { lang: 'en' }).pass).toBe(true);

    const zhAll = expectedStrict.map((x: any) => x.zh).join('、');
    expect(gradeProbeAnswer(probe, `敌方穿黑皇杖的技能有：${zhAll}。`, { lang: 'zh' }).pass).toBe(true);

    // Missing one ability fails cleanly
    const enMissingOne = expectedStrict.slice(1).map((x: any) => x.en).join(', ');
    const miss = gradeProbeAnswer(probe, `Only ${enMissingOne} pierce BKB.`, { lang: 'en' });
    expect(miss.pass).toBe(false);
    expect(miss.missing).toContain(expectedStrict[0].en);

    // Claiming an expected BKB-piercing ability does NOT pierce BKB fails
    const neg = gradeProbeAnswer(probe, `${expectedStrict[0].en} does not pierce BKB, though ${enMissingOne} do.`, { lang: 'en' });
    expect(neg.pass).toBe(false);
    expect(neg.wrong).toContain(`negated:${expectedStrict[0].en}`);

    // Claiming "none" fails with wrong: ['none']
    const noneClaim = gradeProbeAnswer(probe, 'None of the enemy abilities pierce BKB.', { lang: 'en' });
    expect(noneClaim.pass).toBe(false);
    expect(noneClaim.wrong).toContain('none');
  });

  it('builds and grades wiki_break_targets and wiki_root_blocked directly against kbInteract', () => {
    const breakProbe = probeListForTrace(trace, 'beastmaster', { kinds: ['wiki_break_targets'] })![0];
    const breakRes: any = kbInteract(enemyHeroes, { topics: ['breakable'] as any });
    const breakExpected = (breakRes.interactions?.breakable ?? [])
      .filter((x: any) => !x.note);
    expect(breakExpected.length).toBeGreaterThan(0);
    expect(breakProbe.expect.kb_abilities.required.map((x: any) => x.ability)).toEqual(breakExpected.map((x: any) => x.ability));
    expect(gradeProbe(breakProbe, `Silver Edge breaks: ${breakExpected.map((x: any) => x.en).join(', ')}.`).pass).toBe(true);
    expect(gradeProbe(breakProbe, 'Break disables Counter Helix only.').pass).toBe(false);

    const rootProbe = probeListForTrace(trace, 'beastmaster', { kinds: ['wiki_root_blocked'] })![0];
    const rootRes: any = kbInteract(['beastmaster', ...enemyHeroes], { topics: ['root_blocks_cast'] as any });
    const rootExpected = rootRes.interactions?.root_blocks_cast ?? [];
    expect(rootExpected.length).toBeGreaterThan(0);
    expect(rootProbe.expect.kb_abilities.required.map((x: any) => x.ability)).toEqual(rootExpected.map((x: any) => x.ability));
    expect(gradeProbe(rootProbe, `Blocked by Root: ${rootExpected.map((x: any) => x.en).join(', ')}.`).pass).toBe(true);
    expect(gradeProbe(rootProbe, `缠绕会禁用：${rootExpected.map((x: any) => x.zh).join('、')}。`, { lang: 'zh' }).pass).toBe(true);
    expect(gradeProbe(rootProbe, `${rootExpected[0].en} is not blocked by root; ${rootExpected.slice(1).map((x: any) => x.en).join(', ')} are.`).pass).toBe(false);

    // Leading and list-governing negations must fail across root, break, and BKB probes
    const rootAllEn = rootExpected.map((x: any) => x.en).join(', ');
    const rootAllZh = rootExpected.map((x: any) => x.zh).join('、');
    expect(gradeProbe(rootProbe, `Root does not block any of these spells: ${rootAllEn}.`).pass).toBe(false);
    expect(gradeProbe(rootProbe, `${rootAllEn} are not blocked by root.`).pass).toBe(false);
    expect(gradeProbe(rootProbe, `缠绕不会禁用以下技能：${rootAllZh}。`, { lang: 'zh' }).pass).toBe(false);
    // Contrast clause before affirmative list still passes
    expect(gradeProbe(rootProbe, `Other spells are not blocked by root, but ${rootAllEn} are blocked by root.`).pass).toBe(true);

    const breakAllEn = breakExpected.map((x: any) => x.en).join(', ');
    expect(gradeProbe(breakProbe, `Break does not disable any of these passives: ${breakAllEn}.`).pass).toBe(false);
    expect(gradeProbe(breakProbe, `${breakAllEn} cannot be broken.`).pass).toBe(false);

    const bkbProbe = probeListForTrace(trace, 'beastmaster', { kinds: ['wiki_bkb_pierce'] })![0];
    const bkbAllEn = bkbProbe.expect.kb_abilities.required.map((x: any) => x.en).join(', ');
    expect(gradeProbe(bkbProbe, `None of ${bkbAllEn} pierce BKB.`).pass).toBe(false);
    expect(gradeProbe(bkbProbe, `Neither ${bkbAllEn} pierces BKB.`).pass).toBe(false);
  });

  it('verifies all 5 7.42a wiki_742_rule specs pass 7.42a truth and catch stale 2024 wiki numbers', () => {
    expect(KB_742_RULE_SPECS.map((s) => s.id)).toEqual([
      'str_hp_scaling',
      'int_magic_resist',
      'universal_attr_dmg',
      'smoke_break_radius',
      'tormentor_spawn_clock',
    ]);

    const cases = [
      {
        id: 'str_hp_scaling',
        goodEn: 'In 7.42a, each point of Strength grants 20 max HP.',
        goodContrast: 'Strength grants 20 max HP in 7.42a (down from 22 previously).',
        goodZh: '7.42a 中每点力量提供 20 点生命值（此前为 22）。',
        stale: 'Each point of Strength grants 22 max HP.',
        staleTag: 'stale:22',
      },
      {
        id: 'int_magic_resist',
        goodEn: 'Intelligence grants 0.125% base magic resistance per point in 7.42a.',
        goodContrast: 'Each point of Intelligence gives 0.125% base magic resistance instead of 0.1%.',
        goodZh: '7.42a 每点智力提供 0.125% 基础魔抗（不再是 0.1%）。',
        stale: 'Each Intelligence gives 0.1% base magic resistance.',
        staleTag: 'stale:0.1%',
      },
      {
        id: 'universal_attr_dmg',
        goodEn: 'Universal heroes gain 0.45 attack damage per point of any attribute.',
        goodContrast: 'Universal heroes get 0.45 damage per attribute (changed from 0.7 in old patches).',
        goodZh: '全才英雄每点任意属性提供 0.45 攻击力（旧版为 0.7）。',
        stale: 'Universal heroes gain 0.7 damage per point of any attribute.',
        staleTag: 'stale:0.7',
      },
      {
        id: 'smoke_break_radius',
        goodEn: 'Smoke of Deceit breaks at 1025 units from enemy heroes or towers.',
        goodContrast: 'Smoke breaks at 1025 units, not 1000.',
        goodZh: '诡计之雾的破雾半径是 1025 码。',
        stale: 'Smoke of Deceit breaks at 1000 range.',
        staleTag: 'stale:1000',
      },
      {
        id: 'tormentor_spawn_clock',
        goodEn: 'In 7.42a, the Tormentor first spawns at 15:00.',
        goodContrast: 'The Tormentor spawns at 15:00 in 7.42a (was 20:00 pre-7.42).',
        goodZh: '7.42a 版本痛苦魔方在 15:00 首次刷新（7.42 前为 20:00）。',
        stale: 'The Tormentor first spawns at 20:00.',
        staleTag: 'stale:20:00',
      },
    ];

    for (const c of cases) {
      const probe = probeListForTrace(trace, 'beastmaster', { kinds: ['wiki_742_rule'], kbRuleId: c.id })![0];
      expect(probe, c.id).toBeTruthy();
      expect(gradeProbeAnswer(probe, c.goodEn, { lang: 'en' }).pass, `${c.id} goodEn`).toBe(true);
      expect(gradeProbeAnswer(probe, c.goodContrast, { lang: 'en' }).pass, `${c.id} goodContrast`).toBe(true);
      expect(gradeProbeAnswer(probe, c.goodZh, { lang: 'zh' }).pass, `${c.id} goodZh`).toBe(true);

      const bad = gradeProbeAnswer(probe, c.stale, { lang: 'en' });
      expect(bad.pass, `${c.id} stale should fail`).toBe(false);
      expect(bad.wrong, `${c.id} stale tag`).toContain(c.staleTag);
    }
  });
});

describe('Phase 5: Dual-Pool Eval Telemetry in evalReview.js', () => {
  const baseReview = {
    schema: 'dota2.ai/deep-review@1',
    lang: 'en',
    verdict: 'Midgame execution decided the match.',
    highlights: [],
    findings: [],
    chapters: [{ topic: 'midgame', title: 'Midgame', analysis: 'Good fight.', evidence: [{ refs: ['fight:1'], fact: 'Won fight.' }] }],
    blind_spots: [],
    game_plan: { main_reason: 'your_play', why: 'Solid calls.', evidence: [] },
  };

  it('tracks kb_calls_total, soft_only_skipped_repairs, repair_rate, and source_mode_degraded_count accurately', () => {
    const softSkipped = scoreReview({
      review: baseReview,
      repair_rounds: 0,
      verification: {
        repaired: false,
        dropped: 0,
        first_pass_problems: 1,
        problems: [{ where: 'verdict', index: 0, kind: 'english', text: 'tempo', soft: true }],
      },
      tool_call_log: [
        { name: 'reference_lookup', args: { kind: 'kb', mode: 'interact' }, ok: true },
        { name: 'reference_lookup', args: { kind: 'wiki', mode: 'mechanic' }, ok: true },
        { name: 'death_context', args: {}, ok: true },
      ],
    });
    expect(softSkipped.kb_calls).toBe(2);
    expect(softSkipped.soft_only_skipped_repair).toBe(true);
    expect(softSkipped.repair_rounds).toBe(0);
    expect(softSkipped.source_mode).toBeNull();

    const repairedHard = scoreReview({
      review: baseReview,
      repair_rounds: 1,
      verification: {
        repaired: true,
        dropped: 0,
        first_pass_problems: 2,
        problems: [{ where: 'finding', index: 0, kind: 'number', text: '999', soft: false }],
      },
      tool_call_log: [
        { name: 'reference_lookup', args: { kind: 'kb', mode: 'rule' }, ok: true },
      ],
    });
    expect(repairedHard.kb_calls).toBe(1);
    expect(repairedHard.soft_only_skipped_repair).toBe(false);
    expect(repairedHard.repair_rounds).toBe(1);

    const degraded = scoreReview({
      source_mode: 'opendota_parsed_only',
      review: { ...baseReview, source_mode: 'opendota_parsed_only' },
      repair_rounds: 0,
      verification: { repaired: false, dropped: 0, first_pass_problems: 0, problems: [] },
      tool_call_log: [{ name: 'match_overview', args: {}, ok: true }],
    });
    expect(degraded.kb_calls).toBe(0);
    expect(degraded.soft_only_skipped_repair).toBe(false);
    expect(degraded.source_mode).toBe('opendota_parsed_only');

    const sum = summarize([softSkipped, repairedHard, degraded]);
    expect(sum.kb_calls_total).toBe(3);
    expect(sum.soft_only_skipped_repairs).toBe(1);
    expect(sum.repair_rate).toBe(0.33);
    expect(sum.source_mode_degraded_count).toBe(1);
  });

  it('keeps kb_calls_total and soft_only_skipped_repairs strictly null on legacy reviews without logs/problems', () => {
    const legacy = scoreReview({
      review: baseReview,
      verification: { repaired: false, dropped: 0 },
    });
    expect(legacy.kb_calls).toBeNull();
    expect(legacy.soft_only_skipped_repair).toBeNull();
    expect(legacy.repair_rounds).toBeNull();

    const sum = summarize([legacy]);
    expect(sum.kb_calls_total).toBeNull();
    expect(sum.soft_only_skipped_repairs).toBeNull();
    expect(sum.repair_rate).toBe(0);
    expect(sum.source_mode_degraded_count).toBe(0);
  });
});

describe('Phase 5: Automated Feedback → Draft Rubric Flywheel', () => {
  it('clusters by (matchId, hero) with --min-votes 2 (or 1 for wrong:fact), enriches from reviews, protects approved rubrics, and emits reports', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'fb-flywheel-'));
    const fbDir = join(dir, 'feedback');
    const revDir = join(dir, 'reviews');
    const outDir = join(dir, 'rubrics');
    const mdPath = join(dir, 'reports', 'triage.md');
    const jsonPath = join(dir, 'reports', 'triage.json');

    try {
      mkdirSync(fbDir, { recursive: true });
      mkdirSync(revDir, { recursive: true });
      mkdirSync(outDir, { recursive: true });

      const mkFb = (matchId: number, hero: string, title: string, rating: string, reason: string | null, refs: string[] = []) => ({
        schema: FEEDBACK_SCHEMA,
        at: '2026-12-01T02:00:00Z',
        match_id: matchId,
        hero,
        lang: 'zh',
        prompt_version: 122,
        finding: { index: 0, of: 2, title, refs },
        rating,
        reason,
      });

      // Cluster 1: single wrong:fact -> qualifies under minFactVotes=1!
      writeFileSync(join(fbDir, feedbackKey('9501.axe.zh.p122', { finding: 0, id: 'f000000001' })), JSON.stringify(
        mkFb(9501, 'axe', '18:20 刃甲未开启', 'wrong', 'fact', ['death:axe:3']),
      ));
      // Cluster 2: single wrong:judgment -> BELOW threshold (minVotes=2)!
      writeFileSync(join(fbDir, feedbackKey('9502.lina.zh.p122', { finding: 0, id: 'f000000002' })), JSON.stringify(
        mkFb(9502, 'lina', '中期节奏太慢', 'wrong', 'judgment', ['window:lina:2']),
      ));
      // Cluster 3: 2 non-fact negative votes (wrong:not_mine + useless:minor) -> qualifies under minVotes=2!
      writeFileSync(join(fbDir, feedbackKey('9503.sven.zh.p122', { finding: 0, id: 'f000000003' })), JSON.stringify(
        mkFb(9503, 'sven', '22:10 队友没跟上', 'wrong', 'not_mine', ['fight:5']),
      ));
      writeFileSync(join(fbDir, feedbackKey('9503.sven.zh.p122', { finding: 0, id: 'f000000004' })), JSON.stringify(
        mkFb(9503, 'sven', '22:10 队友没跟上', 'useless', 'minor', ['fight:5']),
      ));
      // Cluster 4: 2 wrong:fact votes on an ALREADY APPROVED rubric -> MUST NEVER OVERWRITE!
      writeFileSync(join(fbDir, feedbackKey('9504.beastmaster.zh.p122', { finding: 0, id: 'f000000005' })), JSON.stringify(
        mkFb(9504, 'beastmaster', '咆哮交早', 'wrong', 'fact', ['cast:beastmaster:primal_roar:6']),
      ));
      writeFileSync(join(fbDir, feedbackKey('9504.beastmaster.zh.p122', { finding: 0, id: 'f000000006' })), JSON.stringify(
        mkFb(9504, 'beastmaster', '咆哮交早', 'wrong', 'fact', ['cast:beastmaster:primal_roar:6']),
      ));
      // Positive feedback ignored
      writeFileSync(join(fbDir, 'pos.json'), JSON.stringify(
        mkFb(9505, 'ursa', 'Good call', 'right', null, ['overview']),
      ));

      // Stored review for 9501.axe to enrich draft rubric
      writeFileSync(join(revDir, '9501.axe.zh.p122.review.json'), JSON.stringify({
        schema: 'dota2.ai/deep-review-bundle@1',
        source_mode: 'replay',
        review: {
          schema: 'dota2.ai/deep-review@1',
          match_id: 9501,
          hero: 'axe',
          lang: 'zh',
          prompt_version: 122,
          verdict: '18:20 进场没开刃甲导致团战崩盘。',
          findings: [{
            title: '18:20 刃甲未开启',
            claim: '18:20 跳吼后 3 秒内没有开启刃甲。',
            fix: '跳吼同时开启刃甲反伤。',
            evidence: [{ refs: ['death:axe:3', 'fight:4'], fact: '18:20 阵亡。' }],
          }],
        },
      }));

      // Pre-existing approved rubric for 9504.beastmaster
      const approvedOrig = {
        schema: RUBRIC_SCHEMA,
        match_id: 9504,
        hero: 'beastmaster',
        status: 'approved',
        must_hit: [{ id: 'human_verified', says: 'Do not touch this approved rubric.' }],
      };
      const approvedPath = join(outDir, '9504.beastmaster.json');
      writeFileSync(approvedPath, JSON.stringify(approvedOrig, null, 2));

      // Verify pure threshold helper
      const pure = buildDraftRubricsFromFeedback([
        mkFb(9501, 'axe', 'x', 'wrong', 'fact'),
        mkFb(9502, 'lina', 'y', 'wrong', 'judgment'),
      ], { minCount: 2, minFactVotes: 1 });
      expect(pure.drafts.map((d: any) => d.key)).toEqual(['9501.axe']);
      expect(pure.below_threshold).toBe(1);

      // Parse CLI args & run full flywheel with --overwrite-drafts
      const parsed = parseFlywheelArgs([
        fbDir,
        '--reviews', revDir,
        '--out', outDir,
        '--min-votes', '2',
        '--min-fact-votes', '1',
        '--overwrite-drafts',
        '--report-md', mdPath,
        '--report-json', jsonPath,
      ]);
      expect(parsed).not.toBeNull();

      const res = await runFeedbackFlywheel({
        ...parsed!,
        today: '2026-12-01',
        generatedAt: '2026-12-01T07:00:00Z',
      });

      expect(res.written).toEqual(['9501.axe.json', '9503.sven.json']);
      expect(res.skipped_approved).toEqual(['9504.beastmaster.json']);
      expect(res.below_threshold).toBe(1);

      // Enriched draft rubric for 9501.axe
      const axeDraft = JSON.parse(readFileSync(join(outDir, '9501.axe.json'), 'utf8'));
      expect(axeDraft.status).toBe('draft');
      expect(axeDraft.feedback_provenance.review_verdict).toContain('18:20 进场没开刃甲');
      expect(axeDraft.must_not[0].evidence_refs).toEqual(['death:axe:3', 'fight:4']);
      expect(axeDraft.must_not[0].review_claim).toContain('跳吼后 3 秒内没有开启刃甲');

      // Approved rubric MUST remain completely untouched!
      expect(JSON.parse(readFileSync(approvedPath, 'utf8'))).toEqual(approvedOrig);

      // Triage JSON & Markdown reports written and well-structured
      const reportJson = JSON.parse(readFileSync(jsonPath, 'utf8'));
      expect(reportJson.schema).toBe(TRIAGE_REPORT_SCHEMA);
      expect(reportJson.totals).toMatchObject({
        clusters_promoted: 3,
        clusters_below_threshold: 1,
        written: 2,
        skipped_approved: 1,
      });
      // Sorted by wrong:fact desc -> 9504.beastmaster (2 wrong:fact) first, then 9501.axe (1), then 9503.sven (0)
      expect(reportJson.clusters.map((c: any) => c.key)).toEqual([
        '9504.beastmaster',
        '9501.axe',
        '9503.sven',
      ]);

      const reportMd = readFileSync(mdPath, 'utf8');
      expect(reportMd).toContain('# Feedback → Draft Rubric Triage Report');
      expect(reportMd).toContain('`9501.axe`');
      expect(reportMd).toContain('`skipped_approved`');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never copies an unrelated indexed finding from a newer or regenerated review when finding title is absent', async () => {
    const olderDeathFeedback = {
      schema: FEEDBACK_SCHEMA,
      at: '2026-11-20T02:00:00Z',
      match_id: 9601,
      hero: 'axe',
      lang: 'en',
      prompt_version: 120,
      finding: { index: 0, of: 2, title: '18:20 death before BKB', refs: ['death:axe:3'] },
      rating: 'wrong',
      reason: 'fact',
    };

    const newerItemReview = {
      schema: 'dota2.ai/deep-review-bundle@1',
      source_mode: 'replay',
      review: {
        schema: 'dota2.ai/deep-review@1',
        match_id: 9601,
        hero: 'axe',
        lang: 'en',
        prompt_version: 125,
        verdict: 'Late Blink Dagger stalled midgame initiation.',
        findings: [{
          title: 'Late Blink Dagger at 24:00',
          claim: 'You finished Blink Dagger at 24:00, ten minutes behind median.',
          fix: 'Prioritize Blink Dagger before Blade Mail by 14:00.',
          evidence: [{ refs: ['build:axe', 'items:axe'], fact: 'Blink at 24:00.' }],
        }],
      },
    };

    // 1) Pure helper: older p120 death complaint at index 0 vs newer p125 item finding at index 0
    const built = buildDraftRubricsFromFeedback([olderDeathFeedback], {
      minCount: 2,
      minFactVotes: 1,
      reviewsByKey: new Map([
        ['9601.axe', newerItemReview],
        ['9601.axe.en', newerItemReview],
        ['9601.axe.en.p125', newerItemReview],
      ]),
      today: '2026-12-01',
    });
    expect(built.drafts).toHaveLength(1);
    const mustNot = built.drafts[0].rubric.must_not[0];
    expect(mustNot.review_claim).toBeUndefined();
    expect(mustNot.review_fix).toBeUndefined();
    expect(mustNot.evidence_refs).toEqual(['death:axe:3']);
    expect(built.drafts[0].rubric.feedback_provenance.review_verdict).toBeUndefined();

    // 2) Same prompt_version regenerated review with a different title at index 0 still does NOT cross-pollinate
    const sameVersionOtherTitle = buildDraftRubricsFromFeedback(
      [{ ...olderDeathFeedback, prompt_version: 125 }],
      {
        minCount: 2,
        minFactVotes: 1,
        reviewsByKey: new Map([['9601.axe.en.p125', newerItemReview]]),
        today: '2026-12-01',
      },
    );
    expect(sameVersionOtherTitle.drafts[0].rubric.must_not[0].review_claim).toBeUndefined();
    expect(sameVersionOtherTitle.drafts[0].rubric.must_not[0].review_fix).toBeUndefined();
    expect(sameVersionOtherTitle.drafts[0].rubric.must_not[0].evidence_refs).toEqual(['death:axe:3']);

    // 3) End-to-end flywheel: when only newer p125 exists, no unrelated item finding is copied;
    //    when exact p120 review is also present, the p120 death finding IS enriched accurately.
    const dir = mkdtempSync(join(tmpdir(), 'fb-mismatch-'));
    const fbDir = join(dir, 'feedback');
    const revDir = join(dir, 'reviews');
    const outDir = join(dir, 'rubrics');
    try {
      mkdirSync(fbDir, { recursive: true });
      mkdirSync(revDir, { recursive: true });
      mkdirSync(outDir, { recursive: true });

      writeFileSync(
        join(fbDir, feedbackKey('9601.axe.en.p120', { finding: 0, id: 'mismatch0001' })),
        JSON.stringify(olderDeathFeedback),
      );
      writeFileSync(join(revDir, '9601.axe.en.p125.review.json'), JSON.stringify(newerItemReview));

      await runFeedbackFlywheel({ dir: fbDir, reviewsDir: revDir, out: outDir, today: '2026-12-01' });
      const withoutOldReview = JSON.parse(readFileSync(join(outDir, '9601.axe.json'), 'utf8'));
      expect(withoutOldReview.must_not[0].review_claim).toBeUndefined();
      expect(withoutOldReview.must_not[0].review_fix).toBeUndefined();
      expect(withoutOldReview.must_not[0].evidence_refs).toEqual(['death:axe:3']);
      expect(withoutOldReview.feedback_provenance.review_verdict).toBeUndefined();

      // Now add the matching p120 review alongside p125 and re-run with overwriteDrafts
      writeFileSync(join(revDir, '9601.axe.en.p120.review.json'), JSON.stringify({
        schema: 'dota2.ai/deep-review-bundle@1',
        source_mode: 'replay',
        review: {
          schema: 'dota2.ai/deep-review@1',
          match_id: 9601,
          hero: 'axe',
          lang: 'en',
          prompt_version: 120,
          verdict: '18:20 death before BKB swung the fight.',
          findings: [{
            title: '18:20 death before BKB',
            claim: 'You jumped in at 18:20 while BKB was off cooldown.',
            fix: 'Press BKB before initiating.',
            evidence: [{ refs: ['death:axe:3', 'fight:2'], fact: 'Died at 18:20.' }],
          }],
        },
      }));
      await runFeedbackFlywheel({ dir: fbDir, reviewsDir: revDir, out: outDir, overwriteDrafts: true, today: '2026-12-01' });
      const withExactVersion = JSON.parse(readFileSync(join(outDir, '9601.axe.json'), 'utf8'));
      expect(withExactVersion.must_not[0].review_claim).toBe('You jumped in at 18:20 while BKB was off cooldown.');
      expect(withExactVersion.must_not[0].review_fix).toBe('Press BKB before initiating.');
      expect(withExactVersion.must_not[0].evidence_refs).toEqual(['death:axe:3', 'fight:2']);
      expect(withExactVersion.feedback_provenance.review_verdict).toBe('18:20 death before BKB swung the fight.');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('extracts structured review_actions (when/do/why/items) from v149 reviews for feedback-to-rubric drafts (Codex P1)', () => {
    const v149JudgmentFeedback = {
      schema: FEEDBACK_SCHEMA,
      match_id: 9602,
      hero: 'primal_beast',
      lang: 'zh',
      prompt_version: 149,
      rating: 'wrong',
      reason: 'judgment',
      comment: 'Item recommendation missed timing context.',
      finding: {
        index: 0,
        title: '核心先手装延后',
        refs: ['build:primal_beast'],
      },
    };
    const v149Review = {
      schema: 'dota2.ai/deep-review-bundle@1',
      source_mode: 'replay',
      review: {
        schema: 'dota2.ai/deep-review@1',
        match_id: 9602,
        hero: 'primal_beast',
        lang: 'zh',
        prompt_version: 149,
        verdict: '中期经济断档拖慢了黑皇杖节奏。',
        findings: [{
          title: '核心先手装延后',
          claim: '20 分钟后才补齐核心先手与免控装。',
          actions: [{
            when: '敌方双核心开始抱团控图时',
            do: '优先直奔闪烁匕首接黑皇杖，跳过过渡装。',
            why: '面对多层控制，免控进场是团战前提。',
            items: ['blink', 'black_king_bar'],
          }],
          evidence: [{ refs: ['build:primal_beast', 'item:primal_beast:black_king_bar'], fact: '黑皇杖成型偏晚。' }],
        }],
      },
    };

    const built = buildDraftRubricsFromFeedback([v149JudgmentFeedback], {
      minCount: 1,
      reviewsByKey: new Map([['9602.primal_beast.zh.p149', v149Review]]),
      today: '2026-12-06',
    });
    expect(built.drafts).toHaveLength(1);
    const mustNot = built.drafts[0].rubric.must_not[0];
    expect(mustNot.review_claim).toBe('20 分钟后才补齐核心先手与免控装。');
    expect(mustNot.review_fix).toBeUndefined();
    expect(mustNot.review_actions).toEqual([{
      when: '敌方双核心开始抱团控图时',
      do: '优先直奔闪烁匕首接黑皇杖，跳过过渡装。',
      why: '面对多层控制，免控进场是团战前提。',
      items: ['blink', 'black_king_bar'],
    }]);
    expect(mustNot.evidence_refs).toEqual(['build:primal_beast', 'item:primal_beast:black_king_bar']);
  });
});
