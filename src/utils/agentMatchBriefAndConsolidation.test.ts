import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { buildMatchBrief } from '../../lib/agent/matchBrief.js';
import { AGENT_TOOLS } from '../../lib/agent/consolidatedTools.js';
import { collectFacts, deepReviewSystem, reviewToolkit, runDeepReview, SUBMIT_REVIEW, verifyReview } from '../../lib/agent/deepReview.js';
import { withChildRefHints, withHeroNames } from '../../lib/agent/review/toolkit.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));

describe('PR-03: pre-injected match_brief', () => {
  it('builds a compact, all-fact brief with resolvable refs and no win-chance percentages or PII', () => {
    const brief: any = buildMatchBrief(trace, 'beastmaster', { lang: 'zh', match });
    expect(brief).toMatchObject({
      match_id: 9100904020,
      player_hero: 'beastmaster',
      result: 'my_team_lost',
      data_patch: { name: '7.42', exact: true },
    });
    expect(brief.gaps.some((g: any) => g.topic === 'data_patch')).toBe(false);
    expect(brief.lineups.my_team).toHaveLength(5);
    expect(brief.lineups.enemy).toHaveLength(5);
    expect(brief.lineups.my_team.find((h: any) => h.hero === 'beastmaster')?.pos).toBe(3);
    expect(brief.lineups.my_team.find((h: any) => h.hero === 'sven')?.pos).toBe(1);
    expect(brief.my_deaths_total).toBe(11);
    expect(brief.killed_by.phantom_assassin).toBe(7);
    expect(brief.first_big_items.length).toBeGreaterThan(0);

    // Every embedded ref resolves through evidence.js.
    for (const f of brief.top_fights ?? []) {
      expect(resolveRef(trace, f.ref, { hero: 'beastmaster', lang: 'zh', match })).toBeTruthy();
      expect(f).not.toHaveProperty('before');
      expect(f).not.toHaveProperty('after');
      expect(f).not.toHaveProperty('drop');
    }
    for (const it of brief.first_big_items) {
      expect(resolveRef(trace, it.ref, { hero: 'beastmaster', lang: 'zh', match })).toBeTruthy();
    }

    // Compact (~< 5 KB) and contains no player personas or account IDs.
    const serialized = JSON.stringify(brief);
    expect(serialized.length).toBeLessThan(5000);
    for (const p of match.players ?? []) {
      if (p.personaname) expect(serialized).not.toContain(p.personaname);
      if (p.account_id) expect(serialized).not.toContain(String(p.account_id));
    }
  });

  it('respects unknown-is-not-false when trace arrays and match metadata are blanked', () => {
    const bare = {
      schema: 'dota2.ai/match-trace@1',
      match_id: 123456,
      heroes: trace.heroes,
      names: trace.names,
    };
    const brief: any = buildMatchBrief(bare, 'beastmaster', { lang: 'en', match: null });
    expect(brief.result).toBeNull();
    expect(brief.duration).toBeNull();
    expect(brief.bracket).toBeNull();
    expect(brief.data_patch).toMatchObject({ exact: false, reason: expect.any(String) });
    expect(brief.lineups.my_team.every((h: any) => h.pos === null)).toBe(true);
    expect(brief.fights_total).toBeNull();
    expect(brief.my_deaths_total).toBeNull();
    expect(brief.killed_by).toBeNull();
    expect(brief.first_big_items).toBeNull();
    expect(brief.gaps.map((g: any) => g.topic)).toEqual(expect.arrayContaining(['data_patch', 'match_overview', 'rank_bracket', 'player_items']));
  });

  it('injects match_brief into runDeepReview opening message and includes it as a verified source', async () => {
    const seen: any[] = [];
    const complete = async (o: any) => {
      seen.push(JSON.parse(JSON.stringify(o)));
      return {
        toolCalls: [{
          id: 's',
          name: 'submit_review',
          args: {
            verdict: '11 次阵亡里 7 次死于幻影刺客。',
            highlights: [],
            findings: [],
            game_plan: {
              main_reason: 'enemy_play',
              why: '幻影刺客击杀你 7 次。',
              tempo_check: [
                { phase: 'mid', should: '围绕关键装发力。', actual: '本局输了。', evidence: [{ refs: ['item:beastmaster:ultimate_scepter'], fact: '16:48 拿到阿哈利姆神杖' }] },
                { phase: 'late', should: '补足团队功能装。', actual: '后续出了洞察烟斗。', evidence: [{ refs: ['item:beastmaster:pipe'], fact: '29:08 拿到洞察烟斗' }] },
              ],
            },
            blind_spots: ['录像不含视野'],
          },
        }],
      };
    };
    const res: any = await runDeepReview({ complete, trace, hero: 'beastmaster', lang: 'zh', match });
    expect(seen[0].messages[0].content).toContain('"match_brief"');
    expect(res.status).toBe('ok');
    expect(res.verification.problems).toEqual([]);
  });
});

describe('PR-03: consolidated tools, child_ref_hint, zh_terms, and context budget', () => {
  const kit = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh', match })!;

  it('runs all 5 consolidated tools with backward-compatible refs and evidence resolution', () => {
    const dt: any = kit.runTool('draft_and_timing', { hero: 'beastmaster' });
    expect(dt.draft.ref).toBe('draft:beastmaster');
    expect(dt.lineup_timing.ref).toBe('lineup_timing');
    expect(resolveRef(trace, dt.draft.ref, { hero: 'beastmaster', lang: 'zh', match })).toBeTruthy();
    expect(resolveRef(trace, dt.lineup_timing.ref, { hero: 'beastmaster', lang: 'zh', match })).toBeTruthy();

    const eco: any = kit.runTool('economy_and_tempo', { hero: 'beastmaster' });
    expect(eco.farm.ref).toBe('farm:beastmaster');
    expect(eco.windows.ref).toBe('window:beastmaster');
    expect(eco.tempo.ref).toBe('tempo:beastmaster');
    expect(eco.tempo.child_ref_hint).toContain('phase:beastmaster:<n>');
    expect(resolveRef(trace, 'phase:beastmaster:1', { hero: 'beastmaster', lang: 'zh', match })).toBeTruthy();

    const itemsFull: any = kit.runTool('item_analysis', { hero: 'beastmaster' });
    expect(itemsFull.build.ref).toBe('build:beastmaster');
    expect(itemsFull.pro_items.ref).toBe('pro_items:beastmaster');
    expect(itemsFull.build_for_plan).toBeUndefined();
    expect(itemsFull.item_timeline.items.length).toBeGreaterThan(0);

    const itemsEnemy: any = kit.runTool('item_analysis', { hero: 'phantom_assassin', mode: 'timeline' });
    expect(itemsEnemy.items.some((x: any) => x.item === 'black_king_bar')).toBe(true);

    const logRes: any = kit.runTool('replay_query', { mode: 'log', from: '16:40', to: '16:55', hero: 'beastmaster' });
    expect(logRes.rows).toBeDefined();
    const trackRes: any = kit.runTool('replay_query', { mode: 'track', from: '16:40', to: '16:50', hero: 'beastmaster' });
    expect(trackRes.ref).toBe('track:beastmaster:1000:1010');

    const refAb: any = kit.runTool('match_patch_data', { kind: 'abilities', hero: 'beastmaster' });
    expect(refAb.ref).toBe('abilities:beastmaster');
    const refItem: any = kit.runTool('match_patch_data', { kind: 'item', item: 'glimmer_cape' });
    expect(refItem.ref).toBe('item_info:glimmer_cape');
    const refHero: any = kit.runTool('match_patch_data', { kind: 'hero', hero: 'sven' });
    expect(refHero.ref).toBe('hero_info:sven');
    const refMu: any = kit.runTool('match_baselines', { kind: 'matchup', hero: 'beastmaster', against: 'phantom_assassin' });
    expect(refMu.ref).toBe('matchup:beastmaster:phantom_assassin');
    const refPatch: any = kit.runTool('match_patch_data', { kind: 'patch', hero: 'beastmaster' });
    expect(refPatch.ref).toBe('patch_notes:beastmaster');

    // verifyReview validates citations and nested summary counts against consolidated tool outputs identically.
    const check = verifyReview({
      verdict: '16 波团战里你参加了 16 波。',
      findings: [{
        title: '中期节奏',
        claim: '洞察烟斗 29:08 到手。',
        actions: [{ when: '中期转防御装时', do: '优先保核心出装节奏。', why: '避免关键装延后。' }],
        evidence: [{ refs: ['build:beastmaster'], fact: '洞察烟斗 29:08 拿到，花了 3725 金币。' }],
      }],
    }, [itemsFull, eco]);
    expect(check.problems.filter((p: any) => !p.soft)).toEqual([]);
  });

  it('still rejects truly unknown tool names in runDeepReview while keeping the 22-tool schema', async () => {
    let step = 0;
    const seen: any[] = [];
    const complete = async (o: any) => {
      seen.push(JSON.parse(JSON.stringify(o)));
      step += 1;
      if (step === 1) return { toolCalls: [{ id: 'x', name: 'bogus_tool', args: {} }] };
      return {
        toolCalls: [{
          id: 's',
          name: 'submit_review',
          args: {
            verdict: '11 次阵亡。',
            highlights: [],
            findings: [],
            game_plan: {
              main_reason: 'enemy_play',
              why: '幻影刺客击杀你 7 次。',
              tempo_check: [
                { phase: 'mid', should: '中期把握强势期。', actual: '本局输了。', evidence: [{ refs: ['item:beastmaster:ultimate_scepter'], fact: '16:48 拿到阿哈利姆神杖' }] },
                { phase: 'late', should: '后期补团队装。', actual: '后续出了洞察烟斗。', evidence: [{ refs: ['item:beastmaster:pipe'], fact: '29:08 拿到洞察烟斗' }] },
              ],
            },
            blind_spots: ['录像不含视野'],
          },
        }],
      };
    };
    const res: any = await runDeepReview({ complete, trace, hero: 'beastmaster', lang: 'zh', match });
    expect(res.status).toBe('ok');
    const toolReply = JSON.parse(seen[1].messages.find((m: any) => m.role === 'tool').content);
    expect(toolReply.error).toBe('unknown_tool');
    expect(toolReply.tools).toHaveLength(AGENT_TOOLS.length + 1);
  });

  it('adds digit-free child_ref_hint on summary records without polluting collectFacts', () => {
    const sample = {
      ref: 'deaths:beastmaster',
      ref_scope: 'summary',
      deaths_total: 2,
      deaths: [{ ref: 'death:beastmaster:1', t: 100, clock: '1:40' }],
    };
    const decorated: any = withChildRefHints(sample);
    expect(decorated.child_ref_hint).toContain('death:beastmaster:<n>');
    expect(decorated.child_ref_hint).not.toMatch(/\d/);
    const before = collectFacts([sample]);
    const after = collectFacts([decorated]);
    expect([...after.numbers].sort((a, b) => a - b)).toEqual([...before.numbers].sort((a, b) => a - b));
    expect([...after.times].sort((a, b) => a - b)).toEqual([...before.times].sort((a, b) => a - b));
  });

  it('attaches selective zh_terms glossary only in Chinese without polluting collectFacts', () => {
    const raw = { lane_result: 'won big', matchup: 'unfavoured', doing: 'farming', other: 42 };
    const zh: any = withHeroNames(raw, {}, 'zh');
    expect(zh.zh_terms).toEqual({
      'won big': '大优',
      unfavoured: '劣势对位',
      farming: '刷钱',
    });
    const en: any = withHeroNames(raw, {}, 'en');
    expect(en.zh_terms).toBeUndefined();
    expect([...collectFacts([zh]).numbers]).toEqual([...collectFacts([raw]).numbers]);
  });

  it('keeps total per-step prompt + tool schemas + submit_review strictly under 20,000 chars', () => {
    const toolsJson = JSON.stringify(AGENT_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema })));
    const submitJson = JSON.stringify(SUBMIT_REVIEW);
    expect(AGENT_TOOLS.length).toBeLessThanOrEqual(25);
    for (const t of AGENT_TOOLS) expect(t.description.length).toBeLessThanOrEqual(450);
    expect(toolsJson.length + deepReviewSystem('zh').length + submitJson.length).toBeLessThan(20_000);
    expect(toolsJson.length + deepReviewSystem('en').length + submitJson.length).toBeLessThan(20_000);
  });
});
