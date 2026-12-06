import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  TRADE_SECONDS,
  deathContext,
  deathControlSummary,
  ownFountain,
} from '../../packages/review-engine/src/trace/tools/deaths.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import * as situationTools from '../../lib/agent/situationTools.js';
import { AGENT_TOOLS, REPLAY_RECORD_REF, runAgentLookup } from '../../lib/agent/consolidatedTools.js';
import { ECONOMY_REF } from '../../lib/agent/economyOverview.js';
import {
  DEGRADED_REF,
  ECONOMY_REF as REGISTRY_ECONOMY_REF,
  REPLAY_RECORD_REF as REGISTRY_REPLAY_RECORD_REF,
  REF_SPECS,
  isDegradedRef,
  isEconomyRef,
  isReplayRecordRef,
  parseRef,
} from '../../lib/agent/refRegistry.js';
import { memoStats, memoizeReport } from '../../lib/agent/reportMemo.js';
import { buildMatchBrief } from '../../lib/agent/matchBrief.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { runDeepReview } from '../../lib/agent/review/run.js';
import { runChat } from '../../lib/agent/chat.js';
import {
  DEGRADED_SOURCE_MODE,
  DEGRADED_TOOL_NAMES,
  DEGRADED_TOOL_SPECS,
  buildDegradedMatchBrief,
  createDegradedToolkit,
  degradedHeroes,
  resolveDegradedRef,
} from '../../lib/agent/matchJsonAdapter.js';

const trace = linkHeroNames(JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
));
const match = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const parsedMatch = JSON.parse(readFileSync(new URL('../fixtures/match9035042364.parsed.json', import.meta.url), 'utf8'));
const sampleDegradedHero = degradedHeroes(parsedMatch)[0].hero;

describe('Phase B / PR-B3b: modularized barrels, single ref registry, report memoization & overlap retirement', () => {
  it('preserves full barrel parity for modularized deaths.js and situationTools.js', () => {
    expect(typeof deathControlSummary).toBe('function');
    expect(typeof ownFountain).toBe('function');
    expect(typeof deathContext).toBe('function');
    expect(TRADE_SECONDS).toBe(15);

    const dc: any = deathContext(trace, { hero: 'beastmaster' }, { perspective: 'beastmaster' });
    expect(dc.deaths_total).toBe(11);
    expect(dc.killed_by.phantom_assassin).toBe(7);

    const expectedSituationExports = [
      'attackOf',
      'contactBeforeDeaths',
      'observedPlacement',
      'observedTargetState',
      'observedRemoval',
      'effectsRemovedBy',
      'dispellableEnemyBuffsBy',
      'observedWays',
      'castsInKills',
      'myHeroFacts',
      'goldOnTop',
      'buildCheck',
      'powerSpikes',
      'SITUATION_TOOLS',
    ];
    for (const key of expectedSituationExports) {
      expect(situationTools).toHaveProperty(key);
    }
    const bc: any = situationTools.buildCheck(trace, { hero: 'beastmaster', detail: 'brief' }, { match, lang: 'en' });
    expect(bc.ref).toBe('build:beastmaster');
    const ps: any = situationTools.powerSpikes(trace, { hero: 'beastmaster' }, { match, lang: 'en' });
    expect(ps.ref).toBe('spikes:beastmaster');
  });

  it('derives REPLAY_RECORD_REF, ECONOMY_REF and DEGRADED_REF from one declarative refRegistry', () => {
    expect(REPLAY_RECORD_REF).toBe(REGISTRY_REPLAY_RECORD_REF);
    expect(ECONOMY_REF).toBe(REGISTRY_ECONOMY_REF);
    expect(REF_SPECS.length).toBeGreaterThanOrEqual(60);

    expect(isReplayRecordRef('fight:1')).toBe(true);
    expect(isReplayRecordRef('death:beastmaster:3:w16')).toBe(true);
    expect(isReplayRecordRef('macro:beastmaster:smoke:1')).toBe(true);
    expect(isReplayRecordRef('overview')).toBe(false);

    expect(isEconomyRef('farm:beastmaster:1')).toBe(true);
    expect(isEconomyRef('farm:beastmaster:w2')).toBe(true);
    expect(isEconomyRef('window:beastmaster:1')).toBe(true);
    expect(isEconomyRef('phase:beastmaster:2')).toBe(true);
    expect(isEconomyRef('fights:beastmaster:1')).toBe(false);

    expect(isDegradedRef('od:overview')).toBe(true);
    expect(isDegradedRef('od:phase:axe:1')).toBe(true);
    expect(DEGRADED_REF.test('death:axe:1')).toBe(false);

    expect(parseRef('fights:beastmaster:2')).toMatchObject({ kind: 'fights', scope: 'child', tool: 'fight_report', replayRecord: true });
    expect(parseRef('od:lane:axe')).toMatchObject({ kind: 'od_lane', degraded: true, tool: 'lane_report' });
    expect(parseRef('not valid ref!')).toBeNull();
  });

  it('memoizes pure reports per (trace, match), isolates overrides and never caches errors', () => {
    const fakeTrace = { match_id: 1 };
    const matchA = { match_id: 1, game_mode: 22 };
    const matchB = { match_id: 1, game_mode: 23 };
    const compute = vi.fn(() => ({ ref: 'fights:axe', fights: [] }));

    const r1 = memoizeReport(fakeTrace, 'fight_report', { hero: 'axe' }, { match: matchA, perspective: 'axe', lang: 'en' }, compute);
    const r2 = memoizeReport(fakeTrace, 'fight_report', { hero: 'axe' }, { match: matchA, perspective: 'axe', lang: 'en' }, compute);
    expect(r2).toBe(r1);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(memoStats(fakeTrace, matchA).entries).toBe(1);

    // Different match object -> distinct cache bucket
    memoizeReport(fakeTrace, 'fight_report', { hero: 'axe' }, { match: matchB, perspective: 'axe', lang: 'en' }, compute);
    expect(compute).toHaveBeenCalledTimes(2);

    // Custom test override bypasses cache
    memoizeReport(fakeTrace, 'fight_report', { hero: 'axe' }, { match: matchA, perspective: 'axe', lang: 'en', wikiOpts: { dir: '/tmp' } }, compute);
    expect(compute).toHaveBeenCalledTimes(3);

    // Error objects are never cached
    const errFn = vi.fn(() => ({ error: 'unknown_hero' }));
    memoizeReport(fakeTrace, 'fight_report', { hero: 'bogus' }, { match: matchA }, errFn);
    memoizeReport(fakeTrace, 'fight_report', { hero: 'bogus' }, { match: matchA }, errFn);
    expect(errFn).toHaveBeenCalledTimes(2);

    // Evidence resolution populates memo cache and reuses parent reports across child refs
    const freshTrace = { ...trace };
    const c1 = resolveRef(freshTrace, 'fights:beastmaster:1', { hero: 'beastmaster', lang: 'en', match });
    const c2 = resolveRef(freshTrace, 'fights:beastmaster:2', { hero: 'beastmaster', lang: 'en', match });
    expect(c1?.ref).toBe('fights:beastmaster:1');
    expect(c2?.ref).toBe('fights:beastmaster:2');
    expect(memoStats(freshTrace, match).entries).toBeGreaterThanOrEqual(1);
  });

  it('retires match_overview and key_moments from LLM tool surfaces while enriching match_brief and keeping refs & legacy callers working', async () => {
    const names = AGENT_TOOLS.map((t) => t.name);
    expect(names).toHaveLength(23);
    expect(names).not.toContain('match_overview');
    expect(names).not.toContain('key_moments');

    expect(DEGRADED_TOOL_NAMES).toHaveLength(12);
    expect(DEGRADED_TOOL_SPECS).toHaveLength(12);
    expect(DEGRADED_TOOL_NAMES).not.toContain('match_overview');
    expect(DEGRADED_TOOL_NAMES).not.toContain('key_moments');

    // Enriched match_brief covers overview ref, hero levels, buildings_lost, and falling_fights_by_my_part (counts only, no win-chance %)
    const brief: any = buildMatchBrief(trace, 'beastmaster', { lang: 'en', match });
    expect(brief.ref).toBe('overview');
    expect(brief.ref_scope).toBe('summary');
    expect(brief.lineups.my_team.every((h: any) => typeof h.level === 'number' && h.level > 0)).toBe(true);
    expect(brief.buildings_lost.my_team).toBeGreaterThan(0);
    expect(brief.buildings_lost.first_my_team_fallen?.ref).toMatch(/^building:/);
    expect(resolveRef(trace, brief.buildings_lost.first_my_team_fallen.ref, { hero: 'beastmaster', lang: 'en', match })).toBeTruthy();
    expect(brief.falling_fights_by_my_part).toMatchObject({
      in_it: expect.any(Number),
      dead: expect.any(Number),
      elsewhere: expect.any(Number),
      not_known: expect.any(Number),
    });
    expect(JSON.stringify(brief)).not.toContain('win_chance');
    expect(JSON.stringify(brief).length).toBeLessThan(5000);

    // Evidence resolution stays 100% backward-compatible for overview, fight:1, building:*, moments:*
    expect(resolveRef(trace, 'overview', { hero: 'beastmaster', lang: 'en', match })?.ref).toBe('overview');
    expect(resolveRef(trace, 'fight:1', { hero: 'beastmaster', lang: 'en', match })?.ref).toBe('fight:1');
    expect(resolveRef(trace, 'moments:beastmaster', { hero: 'beastmaster', lang: 'en', match })?.ref).toBe('moments:beastmaster');

    // Internal/legacy lookup callers keep working via runAgentLookup
    expect((runAgentLookup(trace, 'match_overview', {}, { perspective: 'beastmaster', match }) as any).ref).toBe('overview');
    expect((runAgentLookup(trace, 'key_moments', { hero: 'beastmaster' }, { match }) as any).ref).toBe('moments:beastmaster');

    // LLM calling retired match_overview gets unknown_tool
    let step = 0;
    const seen: any[] = [];
    const complete = async (o: any) => {
      seen.push(JSON.parse(JSON.stringify(o)));
      step += 1;
      if (step === 1) return { toolCalls: [{ id: 't1', name: 'match_overview', args: {} }] };
      return {
        toolCalls: [{
          id: 's',
          name: 'submit_review',
          args: {
            verdict: 'You had 11 deaths, 7 to Phantom Assassin.',
            highlights: [],
            findings: [],
            game_plan: {
              main_reason: 'enemy_play',
              why: 'Phantom Assassin killed you 7 times.',
              tempo_check: [
                { phase: 'mid', should: 'Limit deaths in midgame.', actual: 'Lost the match.', evidence: [{ refs: ['overview'], fact: 'You had 11 deaths.' }] },
                { phase: 'late', should: 'Finish defensive items on time.', actual: 'Built Pipe.', evidence: [{ refs: ['item:beastmaster:pipe'], fact: 'Pipe held at 29:08.' }] },
              ],
            },
            blind_spots: ['No vision data in replay.'],
          },
        }],
      };
    };
    const res: any = await runDeepReview({ complete, trace, hero: 'beastmaster', lang: 'en', match });
    expect(res.status).toBe('ok');
    const toolReply = JSON.parse(seen[1].messages.find((m: any) => m.role === 'tool').content);
    expect(toolReply.error).toBe('unknown_tool');
    expect(toolReply.tools).not.toContain('match_overview');
    expect(toolReply.tools).not.toContain('key_moments');
  });

  it('unifies degraded matchJsonAdapter contract (top-level source_mode + gaps, honest degraded pro_items, enriched brief)', () => {
    const kit = createDegradedToolkit(parsedMatch, sampleDegradedHero, { lang: 'en' })!;
    expect(kit).toBeTruthy();

    const replayTools = [
      'draft_and_timing',
      'lane_report',
      'economy_and_tempo',
      'item_analysis',
      'power_spikes',
      'ward_report',
      'roshan_report',
      'macro_report',
      'skill_build',
    ];
    for (const tool of replayTools) {
      const out: any = kit.runTool(tool, { hero: sampleDegradedHero });
      expect(out.source_mode, tool).toBe(DEGRADED_SOURCE_MODE);
      expect(Array.isArray(out.gaps) && out.gaps.length > 0, tool).toBe(true);
    }

    // match_baselines { kind: 'pro_items' } in degraded mode uses buildDegradedProItems (never claims player_first_held null == never held)
    const pro: any = kit.runTool('match_baselines', { kind: 'pro_items', hero: sampleDegradedHero });
    expect(pro.read_from).toBe(DEGRADED_SOURCE_MODE);
    expect(pro.gaps.some((g: any) => g.topic === 'player_first_held')).toBe(true);

    // Enriched degraded brief carries od:overview ref, levels, buildings_lost, peak_lead, and full fight index
    const dBrief: any = buildDegradedMatchBrief(parsedMatch, sampleDegradedHero, 'en');
    expect(dBrief.ref).toBe('od:overview');
    expect(dBrief.ref_scope).toBe('summary');
    expect(dBrief.lineups.my_team.every((h: any) => typeof h.level === 'number')).toBe(true);
    expect(Array.isArray(dBrief.fights) && dBrief.fights.length === parsedMatch.teamfights.length).toBe(true);
    expect(dBrief.fights[0].ref).toBe('od:fight:1');
    expect(resolveDegradedRef(parsedMatch, 'od:overview', { hero: sampleDegradedHero, lang: 'en' })?.ref).toBe('od:overview');

    // Bounded degraded fight & building record drill-down via economy_and_tempo { hero, ref }
    const fight1: any = kit.runTool('economy_and_tempo', { hero: sampleDegradedHero, ref: 'od:fight:1' });
    expect(fight1.ref).toBe('od:fight:1');
    expect(fight1.source_mode).toBe(DEGRADED_SOURCE_MODE);
    expect(Array.isArray(fight1.gaps) && fight1.gaps.length > 0).toBe(true);
    expect(fight1).toHaveProperty('clock');
    expect(fight1).toHaveProperty('observed_participants');
    const bld1: any = kit.runTool('economy_and_tempo', { hero: sampleDegradedHero, ref: 'od:building:1' });
    expect(bld1.ref).toBe('od:building:1');
    expect(bld1.source_mode).toBe(DEGRADED_SOURCE_MODE);
    const badRef: any = kit.runTool('economy_and_tempo', { hero: sampleDegradedHero, ref: 'death:axe:1' });
    expect(badRef.error).toBe('unknown_ref');
  });

  it('injects match_brief into runChat opening context and verification sources (full replay and degraded mode)', async () => {
    const seenReplay: any[] = [];
    const resReplay: any = await runChat({
      trace,
      match,
      hero: 'beastmaster',
      lang: 'en',
      question: 'Was the game lost from the lanes or a turning fight, and how many times did I die?',
      complete: async (o: any) => {
        seenReplay.push(JSON.parse(JSON.stringify(o)));
        return { text: 'You had 11 deaths total (7 to Phantom Assassin), and the game was lost with 16 teamfights.', toolCalls: [] };
      },
    });
    expect(resReplay.status).toBe('ok');
    expect(resReplay.unverified).toEqual([]);
    expect(seenReplay[0].messages[0].content).toContain('"match_brief"');
    expect(seenReplay[0].messages[0].content).toContain('"turning_fight"');
    expect(seenReplay[0].messages[0].content).toContain('"lanes_lost_indicator"');
    expect(seenReplay[0].tools.map((t: any) => t.name)).not.toContain('match_overview');
    expect(seenReplay[0].tools.map((t: any) => t.name)).not.toContain('key_moments');

    const seenDegraded: any[] = [];
    const resDegraded: any = await runChat({
      degradedMatch: parsedMatch,
      hero: sampleDegradedHero,
      lang: 'en',
      question: 'Give me the match overview.',
      complete: async (o: any) => {
        seenDegraded.push(JSON.parse(JSON.stringify(o)));
        return { text: 'This match used OpenDota parsed match summary data.', toolCalls: [] };
      },
    });
    expect(resDegraded.status).toBe('ok');
    expect(resDegraded.unverified).toEqual([]);
    expect(seenDegraded[0].messages[0].content).toContain('"match_brief"');
    expect(seenDegraded[0].messages[0].content).toContain('"od:overview"');
  });
});
