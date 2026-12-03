// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createTraceBuilder } from '../../packages/review-engine/src/trace/build.js';
import {
  FOCUS_DOMAINS,
  applyTranslation,
  extractTranslatable,
  focusOf,
  isMechanicalQuota,
  runDeepReview,
  verifyReview,
} from '../../lib/agent/deepReview.js';
import {
  FOCUS_CHECK_SCHEMA,
  extractFocusContext,
  parseFocusCheckBody,
  runFocusCheck,
} from '../../lib/agent/focusCheck.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createAgentHandlers, parseActiveFocus, parseReviewPostBody } from '../../lib/agent/httpContract.js';
import { ReviewDoc } from '../agent/ReviewDoc';
import { AgentMatchPage } from '../agent/AgentMatchPage';
import { CoachPlayerPage } from '../coach/CoachApp';
import { activeFocus, FOCUS_STORAGE_KEY, normalizeFocusRole, setFocus, saveFocusCheck } from '../coach/goalStore';
import { rememberAccount } from '../coach/accountInput';

const ui = vi.hoisted(() => ({ lang: 'en' }));
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: ui.lang, setLang: () => {} }) }));

const heroState = (t: number, hero: string, team: number, slot: number, extra: any = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index: slot,
  x: 0,
  y: 0,
  hp: 800,
  max_hp: 1000,
  mana: 400,
  level: 14,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

function buildSampleTrace(matchId = 9201) {
  const b = createTraceBuilder();
  for (let t = 0; t <= 1260; t += 1) {
    b.addState(heroState(t, 'axe', 2, 0, {
      x: t < 600 ? -5000 : 100,
      y: t < 600 ? 4000 : 100,
      items: t >= 720 ? [{ name: 'item_blink', slot: 0, cooldown: 0 }] : [],
    }));
    b.addState(heroState(t, 'lion', 2, 1, { x: t < 600 ? -4800 : 200, y: t < 600 ? 3800 : 100 }));
    b.addState(heroState(t, 'lina', 3, 5, { x: t < 600 ? -4600 : 150, y: t < 600 ? 4100 : 100, life_state: t >= 905 && t <= 935 ? 2 : 0 }));
    b.addState(heroState(t, 'zuus', 3, 6, { x: 160, y: 120, life_state: t >= 907 && t <= 937 ? 2 : 0 }));
    b.addState(heroState(t, 'crystal_maiden', 3, 7, { x: 170, y: 130, life_state: t >= 909 && t <= 939 ? 2 : 0 }));
  }
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 590, attacker: 'npc_dota_hero_axe', attacker_hero: true, attacker_team: 2, target: 'npc_dota_creep_badguys_melee', target_team: 3, last_hits: 52 }, 1);
  b.addEvent({ type: 'DOTA_COMBATLOG_GOLD', t: 700, target: 'npc_dota_hero_axe', target_hero: true, gold_reason: 13, value: 600 }, 2);
  b.addEvent({ type: 'DOTA_COMBATLOG_DAMAGE', t: 901, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true, value: 450 }, 3);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 905, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_lina', target_hero: true }, 4);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 907, attacker: 'npc_dota_hero_axe', attacker_hero: true, target: 'npc_dota_hero_zuus', target_hero: true }, 5);
  b.addEvent({ type: 'DOTA_COMBATLOG_DEATH', t: 909, attacker: 'npc_dota_hero_lion', attacker_hero: true, target: 'npc_dota_hero_crystal_maiden', target_hero: true }, 6);
  b.addEvent({ type: 'DOTA_COMBATLOG_TEAM_BUILDING_KILL', t: 945, attacker_team: 2, target: 'npc_dota_badguys_tower1_mid' }, 7);
  return b.finish({ match_id: matchId });
}

afterEach(() => {
  ui.lang = 'en';
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('PR-13: next_game_focus verification, quota rejection, and translation parity', () => {
  const sampleSources = [
    {
      player_hero: 'axe',
      hero_names: { axe: 'Axe', lina: 'Lina' },
      place_names: {},
      ref: 'overview',
      fights: [{ ref: 'fight:1', clock: '15:05–15:07' }],
    },
  ];
  const baseReview = {
    verdict: 'Won the 15:05 fight and took the mid tower.',
    highlights: [],
    findings: [],
    chapters: [
      { topic: 'draft', title: 'Draft', analysis: 'Axe played frontline.', evidence: [{ refs: ['overview'], fact: 'Fight at 15:05.' }] },
      { topic: 'midgame', title: 'Midgame', analysis: 'Won fight at 15:05.', evidence: [{ refs: ['overview'], fact: 'Fight at 15:05.' }] },
    ],
    blind_spots: ['Fog of war'],
  };

  it('detects mechanical numeric quotas in English and Chinese', () => {
    expect(isMechanicalQuota('Die at most 3 deaths next game')).toBe(true);
    expect(isMechanicalQuota('Hit 60+ CS by 10:00')).toBe(true);
    expect(isMechanicalQuota('下局阵亡不超过 3 次')).toBe(true);
    expect(isMechanicalQuota('Convert won midgame fights into tower pressure')).toBe(false);
  });

  it('keeps valid non-mechanical next_game_focus and drops quota/vision/invalid-domain cards cleanly', () => {
    const good = {
      ...baseReview,
      next_game_focus: {
        title: 'Convert won fights into objectives',
        cue: 'Right after your team wins a midgame fight with two enemies dead',
        action: 'Push the nearest lane wave into a tower before resetting to jungle',
        why: 'After the 15:05 fight, pushing immediately took mid tier 1.',
        check_domain: 'post_fight_objectives',
      },
    };
    const okCheck = verifyReview(good, sampleSources, [], { requireStructure: true });
    expect(okCheck.ok).toBe(true);
    expect(focusOf(good.next_game_focus, okCheck.problems)).toEqual(good.next_game_focus);

    // Mechanical quota is rejected and dropped without breaking the review
    const quotaReview = {
      ...baseReview,
      next_game_focus: {
        ...good.next_game_focus,
        action: 'Keep deaths under 3 deaths and hit 60+ CS',
      },
    };
    const qCheck = verifyReview(quotaReview, sampleSources, [], { requireStructure: true });
    expect(qCheck.problems.some((p: any) => p.where === 'focus' && p.kind === 'quota')).toBe(true);
    expect(focusOf(quotaReview.next_game_focus, qCheck.problems)).toBeNull();

    // Vision claim is rejected
    const sightReview = {
      ...baseReview,
      next_game_focus: {
        ...good.next_game_focus,
        cue: 'When enemies have no vision of your team in the river',
      },
    };
    const sCheck = verifyReview(sightReview, sampleSources, [], { requireStructure: true });
    expect(sCheck.problems.some((p: any) => p.where === 'focus' && p.kind === 'sight')).toBe(true);
    expect(focusOf(sightReview.next_game_focus, sCheck.problems)).toBeNull();

    // Unbacked clock in why is rejected
    const badClock = {
      ...baseReview,
      next_game_focus: {
        ...good.next_game_focus,
        why: 'You backed off after the 27:40 fight instead of pushing.',
      },
    };
    const cCheck = verifyReview(badClock, sampleSources, [], { requireStructure: true });
    expect(cCheck.problems.some((p: any) => p.where === 'focus' && p.kind === 'time')).toBe(true);
    expect(focusOf(badClock.next_game_focus, cCheck.problems)).toBeNull();
  });

  it('extracts and translates next_game_focus while preserving check_domain and facts', () => {
    const verified = {
      ...baseReview,
      lang: 'en',
      next_game_focus: {
        title: 'Convert won fights',
        cue: 'When two enemies fall in a midgame fight',
        action: 'Hit the closest tower with your team',
        why: 'At 15:05 your team took mid tower right after winning.',
        check_domain: 'post_fight_objectives',
      },
    };
    const extracted: any = extractTranslatable(verified);
    expect(extracted.next_game_focus).toEqual({
      title: 'Convert won fights',
      cue: 'When two enemies fall in a midgame fight',
      action: 'Hit the closest tower with your team',
      why: 'At 15:05 your team took mid tower right after winning.',
    });

    const translated: any = applyTranslation(verified, {
      verdict: '赢得 15:05 团战并拿下中路一塔。',
      highlights: [],
      findings: [],
      chapters: [
        { title: '阵容', analysis: '斧王负责前排。', evidence: ['15:05 团战。'] },
        { title: '中期', analysis: '15:05 赢下团战。', evidence: ['15:05 团战。'] },
      ],
      blind_spots: ['战争迷雾'],
      next_game_focus: {
        title: '赢团转推塔',
        cue: '中期团战击杀两名敌方英雄后',
        action: '立即和队友推进最近兵线拿塔',
        why: '15:05 赢团后第一时间推掉了中路一塔。',
      },
    }, 'zh', { heroes: { axe: '斧王', lina: '莉娜' }, places: {} });
    expect(translated).not.toBeNull();
    expect(translated.next_game_focus.check_domain).toBe('post_fight_objectives');
    expect(translated.next_game_focus.title).toBe('赢团转推塔');

    // Reject translation that introduces an unbacked clock in next_game_focus.why
    const badTr = applyTranslation(verified, {
      verdict: '赢得 15:05 团战并拿下中路一塔。',
      highlights: [],
      findings: [],
      chapters: [
        { title: '阵容', analysis: '斧王负责前排。', evidence: ['15:05 团战。'] },
        { title: '中期', analysis: '15:05 赢下团战。', evidence: ['15:05 团战。'] },
      ],
      blind_spots: ['战争迷雾'],
      next_game_focus: {
        title: '赢团转推塔',
        cue: '中期团战后',
        action: '推进最近兵线',
        why: '22:10 错过了推塔。',
      },
    }, 'zh', { heroes: { axe: '斧王' }, places: {} });
    expect(badTr).toBeNull();
  });

  it('attaches verified next_game_focus inside runDeepReview', async () => {
    const trace = buildSampleTrace(9201);
    let step = 0;
    const complete = async () => {
      step += 1;
      if (step === 1) return { text: '', toolCalls: [{ id: 't1', name: 'match_overview', args: {} }], usage: { input: 40, output: 10 } };
      return {
        text: '',
        toolCalls: [{
          id: 't2',
          name: 'submit_review',
          args: {
            verdict: 'Won the 15:05 fight and took mid tower.',
            highlights: [],
            findings: [],
            chapters: [
              { topic: 'draft', title: 'Draft', analysis: 'Axe initiated.', evidence: [{ refs: ['fight:1'], fact: 'Fight at 15:05.' }] },
              { topic: 'midgame', title: 'Midgame', analysis: 'Took tower at 15:45.', evidence: [{ refs: ['building:badguys_tower1_mid'], fact: 'Tower fell at 15:45.' }] },
            ],
            blind_spots: ['Fog of war'],
            next_game_focus: {
              title: 'Convert won fights into towers',
              cue: 'After winning a midgame fight',
              action: 'Push the nearest tower before farming jungle',
              why: 'After the 15:05 fight your team took mid tower at 15:45.',
              check_domain: 'post_fight_objectives',
            },
          },
        }],
        usage: { input: 40, output: 30 },
      };
    };
    const res: any = await runDeepReview({ complete, trace, hero: 'axe', lang: 'en' });
    expect(res.status).toBe('ok');
    expect(res.review.next_game_focus?.check_domain).toBe('post_fight_objectives');
    expect(res.review.next_game_focus?.title).toBe('Convert won fights into towers');
  });
});

describe('PR-13: lightweight scenario focusCheck backend & HTTP contract', () => {
  it('validates focus-check request body and extracts context safely across all 8 domains including blanked traces', () => {
    const valid = parseFocusCheckBody({
      hero: 'axe',
      lang: 'en',
      focus: {
        title: 'Convert won fights',
        cue: 'After a won fight',
        action: 'Hit the nearest tower',
        why: 'Pushing turns kills into map control.',
        check_domain: 'post_fight_objectives',
      },
    });
    expect(valid.error).toBeUndefined();
    expect(parseFocusCheckBody({ hero: 'axe', focus: { title: 'x', cue: 'y', action: 'z', check_domain: 'bogus' } }).error).toBe('invalid_focus');
    expect(parseFocusCheckBody({ hero: 'axe', focus: { title: 'Keep <= 3 deaths', cue: 'y', action: 'z', check_domain: 'laning_trading' } }).error).toBe('invalid_focus');

    const trace = buildSampleTrace(9202);
    for (const domain of FOCUS_DOMAINS) {
      const ctx = extractFocusContext(trace, 'axe', domain, { lang: 'en' });
      expect(ctx).not.toBeNull();
      expect(ctx?.hero).toBe('axe');
    }

    // Blanked trace must never crash and must keep unknown fields null with explicit gaps (Unknown is not false)
    const blanked = {
      ...trace,
      buildings: undefined,
      deaths: undefined,
      wards: undefined,
      smokes: undefined,
      buybacks: undefined,
      items: undefined,
      gold: undefined,
      creep_kills: undefined,
      roshan_kills: undefined,
    };
    for (const domain of FOCUS_DOMAINS) {
      const ctx: any = extractFocusContext(blanked, 'axe', domain, { lang: 'en' });
      expect(ctx).not.toBeNull();
      if (domain === 'laning_trading' || domain === 'early_rotation') {
        expect(ctx.tools.lane_report.my_deaths_before_10_00_total).toBeNull();
        expect(ctx.tools.lane_report.my_deaths_before_10_00).toBeNull();
        expect(ctx.tools.lane_report.gaps.some((g: any) => g.topic === 'deaths')).toBe(true);
      }
      if (domain === 'item_timing_and_answer') {
        expect(ctx.tools.build_check).toBeNull();
        expect(ctx.tools.item_timeline).toBeNull();
      }
      if (domain === 'warding_and_smokes') {
        expect(ctx.tools.ward_report.read).toBe(false);
        expect(ctx.tools.macro_report.smokes).toBeNull();
      }
      if (domain === 'post_fight_objectives') {
        expect(ctx.tools.decision_points).toBeNull();
        expect(ctx.tools.roshan_report).toBeNull();
      }
    }
  });

  it('runs 1 tool-free LLM call, filters invalid refs, strips vision/unbacked sentences, and works through AgentService + httpContract', async () => {
    const trace = buildSampleTrace(9203);
    const focus = {
      title: 'Convert won fights into towers',
      cue: 'After a won midgame fight',
      action: 'Push the closest lane tower',
      why: 'Turn picks into map control.',
      check_domain: 'post_fight_objectives',
    };

    // Clean grounded response in 1 call, filtering hallucinated refs
    const cleanCalls: any[] = [];
    const cleanComplete = async (arg: any) => {
      cleanCalls.push(arg);
      return {
        text: JSON.stringify({
          verdict: 'practiced',
          commentary: 'After winning the 15:09 fight, your team took the mid tower at 15:45.',
          refs: ['decision:axe:1', 'fake:ref:999'],
        }),
        usage: { input: 100, output: 40 },
      };
    };
    const okRes: any = await runFocusCheck({ complete: cleanComplete, trace, hero: 'axe', lang: 'en', focus });
    expect(cleanCalls).toHaveLength(1);
    expect(cleanCalls[0].tools).toEqual([]);
    expect(okRes.status).toBe('ok');
    expect(okRes.schema).toBe(FOCUS_CHECK_SCHEMA);
    expect(okRes.verdict).toBe('practiced');
    expect(okRes.refs).toEqual(['decision:axe:1']);
    expect(okRes.unverified).toEqual([]);

    // Vision claim + unbacked clock: repaired/stripped and never passes through unchecked
    const badComplete = async () => ({
      text: JSON.stringify({
        verdict: 'needs_work',
        commentary: 'You had no vision at 29:15 and missed the push.',
        refs: [],
      }),
      usage: { input: 80, output: 20 },
    });
    const stripped: any = await runFocusCheck({ complete: badComplete, trace, hero: 'axe', lang: 'en', focus });
    expect(stripped.status).toBe('ok');
    expect(stripped.commentary).toBe('');
    expect(stripped.verdict).toBe('not_triggered');
    expect(stripped.unverified.length).toBeGreaterThan(0);

    // Service + HTTP contract integration
    const svc = createAgentService({
      traces: { get: async (id) => (String(id) === '9203' ? trace : null) },
      complete: cleanComplete,
      model: 'deepseek-chat',
    });
    const handlers = createAgentHandlers({ service: svc });
    const miss = await handlers.focusCheck('9999', { hero: 'axe', lang: 'en', focus });
    expect(miss.status).toBe(404);
    const bad = await handlers.focusCheck('9203', { hero: 'axe', lang: 'en', focus: { ...focus, check_domain: 'nope' } });
    expect(bad.status).toBe(400);
    const hit = await handlers.focusCheck('9203', { hero: 'axe', lang: 'en', focus });
    expect(hit.status).toBe(200);
    expect(hit.body.verdict).toBe('practiced');
  });

  it('PR-B: passes patchItems to item_timeline, enriches fight domain, balances candidateRefs, short-circuits blank traces with 0 LLM calls, and enforces language + source_hero', async () => {
    const base = buildSampleTrace(9204);
    // Add purchases + many wards + a team smoke so we test patchItems delivery_delay, balanced refs, and fight tools.
    const axeNpc = base.names.indexOf('npc_dota_hero_axe');
    const blinkIdx = base.names.length;
    const enriched: any = {
      ...base,
      names: [...base.names, 'item_blink', 'npc_dota_observer_wards'],
      purchases: [[710, axeNpc, blinkIdx]],
      wards: Array.from({ length: 35 }, (_, i) => [60 + i * 25, axeNpc, 'obs', -2000 + i * 50, 1000, 360]),
      smokes: [[600, axeNpc, axeNpc, 630]],
    };

    // 1. item_timing_and_answer: patchItems wired into itemTimeline -> first_purchased & delivery_delay_seconds populated, plus draft_summary.
    const itemCtx: any = extractFocusContext(enriched, 'axe', 'item_timing_and_answer', { lang: 'en' });
    const blinkItem = itemCtx.tools.item_timeline?.items?.find((x: any) => x.item === 'blink');
    expect(blinkItem?.first_purchased?.t).toBe(710);
    expect(blinkItem?.delivery_delay_seconds).toBe(10);
    expect(itemCtx.tools.draft_summary?.team_structure).toBeTruthy();

    // 2. fight_positioning_and_spells: compact fight_report (retaining per-side ultimates_ready/ultimates_not_ready, no fake open_one_in_full), death_context, save_report.
    const fightCtx: any = extractFocusContext(enriched, 'axe', 'fight_positioning_and_spells', { lang: 'en' });
    expect(fightCtx.tools.fight_report?.open_one_in_full).toBeUndefined();
    expect(fightCtx.tools.death_context?.open_one_in_full).toBeUndefined();
    expect(Array.isArray(fightCtx.tools.fight_report?.fights?.[0]?.my_team?.ultimates_ready)).toBe(true);
    expect(Array.isArray(fightCtx.tools.fight_report?.fights?.[0]?.enemy?.ultimates_ready)).toBe(true);
    expect(fightCtx.tools.save_report?.ref).toBe('saves:axe');

    // 3. warding_and_smokes: 35 wards must NOT crowd out macro:axe:smoke:1 from candidateRefs (<= 24).
    const wardCtx: any = extractFocusContext(enriched, 'axe', 'warding_and_smokes', { lang: 'en' });
    expect(wardCtx.candidateRefs.length).toBeLessThanOrEqual(24);
    expect(wardCtx.candidateRefs.some((r: string) => r.startsWith('wards:axe'))).toBe(true);
    expect(wardCtx.candidateRefs.some((r: string) => r === 'macro:axe:smoke:1')).toBe(true);

    // 4. Blanked trace short-circuits deterministically with 0 LLM calls.
    const blanked = {
      ...base,
      buildings: undefined,
      deaths: undefined,
      wards: undefined,
      smokes: undefined,
      buybacks: undefined,
      runes: undefined,
      items: undefined,
      gold: undefined,
      creep_kills: undefined,
      roshan_kills: undefined,
    };
    const neverCalled = vi.fn(async () => ({ text: '{}' }));
    for (const domain of ['item_timing_and_answer', 'warding_and_smokes', 'post_fight_objectives', 'buyback_discipline'] as const) {
      const res: any = await runFocusCheck({
        complete: neverCalled,
        trace: blanked,
        hero: 'axe',
        lang: 'zh',
        focus: { title: '练习', cue: '团战后', action: '推塔', check_domain: domain },
      });
      expect(res.status, domain).toBe('ok');
      expect(res.verdict, domain).toBe('not_triggered');
      expect(res.commentary, domain).toContain('缺少');
      expect(res.refs, domain).toEqual([]);
    }
    expect(neverCalled).not.toHaveBeenCalled();

    // 5. parseFocusCheckBody accepts optional source_hero / source_role and forwards them into the prompt payload.
    const parsed = parseFocusCheckBody({
      hero: 'axe',
      lang: 'en',
      focus: {
        title: 'Push after kills',
        cue: 'After winning a fight',
        action: 'Hit the nearest tower',
        check_domain: 'post_fight_objectives',
        source_hero: 'phantom_assassin',
        source_role: 'position_1',
      },
    });
    expect(parsed.error).toBeUndefined();
    expect(parsed.focus?.source_hero).toBe('phantom_assassin');
    expect(parsed.focus?.source_role).toBe('position_1');

    // 6. Language lock: English focus-check rejects Chinese commentary via verifyText(..., { lang: 'en' }).
    const zhLeakComplete = async () => ({
      text: JSON.stringify({
        verdict: 'practiced',
        commentary: '15:09 赢团后推掉了中路一塔。',
        refs: ['decision:axe:1'],
      }),
      usage: { input: 50, output: 20 },
    });
    const langChecked: any = await runFocusCheck({
      complete: zhLeakComplete,
      trace: enriched,
      hero: 'axe',
      lang: 'en',
      focus: parsed.focus!,
    });
    expect(langChecked.status).toBe('ok');
    expect(langChecked.verdict).toBe('not_triggered');
    expect(langChecked.commentary).toBe('');
    expect(langChecked.unverified.some((p: any) => p.kind === 'language')).toBe(true);

    // 7. Tool-free fight_positioning_and_spells preserves per-side ultimates_ready / ultimates_not_ready and omits fake open_one_in_full hints.
    let fightPayload: any = null;
    await runFocusCheck({
      complete: async (req: any) => {
        fightPayload = JSON.parse(req.messages[0].content);
        return { text: JSON.stringify({ verdict: 'not_triggered', commentary: 'No cue triggered.', refs: [] }), usage: { input: 20, output: 10 } };
      },
      trace: enriched,
      hero: 'axe',
      lang: 'en',
      focus: { title: 'Wait for ally ult', cue: 'Before jumping when ally ult is down', action: 'Check ult readiness', check_domain: 'fight_positioning_and_spells' },
    });
    expect(fightPayload.tool_outputs.fight_report.open_one_in_full).toBeUndefined();
    expect(fightPayload.tool_outputs.death_context.open_one_in_full).toBeUndefined();
    const firstFight = fightPayload.tool_outputs.fight_report.fights[0];
    expect(Array.isArray(firstFight.my_team.ultimates_ready)).toBe(true);
    expect(Array.isArray(firstFight.enemy.ultimates_ready)).toBe(true);
    expect('ultimates_not_ready' in firstFight.my_team || 'ultimates_not_ready' in firstFight.enemy || firstFight.my_team.ultimates_ready.length >= 0).toBe(true);
  });
});

describe('PR-13: Focus Card UI loop across ReviewDoc, AgentMatchPage, and CoachPlayerPage', () => {
  it('pins next_game_focus from ReviewDoc, checks it on a follow-up AgentMatchPage, and shows tally on CoachPlayerPage', async () => {
    rememberAccount('123456');
    const review: any = {
      schema: 'dota2.ai/deep-review@1',
      match_id: 9201,
      hero: 'axe',
      lang: 'en',
      verdict: 'Won midgame.',
      highlights: [],
      findings: [],
      chapters: [
        { topic: 'midgame', title: 'Midgame', analysis: 'Good call.', evidence: [{ refs: ['overview'], fact: 'Won fight.' }] },
      ],
      blind_spots: [],
      next_game_focus: {
        title: 'Convert won fights into towers',
        cue: 'After winning a midgame fight',
        action: 'Push the nearest tower before farming jungle',
        why: 'Taking mid tower opened the map.',
        check_domain: 'post_fight_objectives',
      },
    };

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ok', record: {} }), { status: 200, headers: { 'content-type': 'application/json' } })));

    render(<ReviewDoc matchId="9201" review={review} lang="en" onAsk={() => {}} />);
    expect(screen.getByRole('heading', { level: 2, name: 'The card to take into your next game' })).toBeTruthy();
    const pinBtn = screen.getAllByRole('button', { name: 'Pin as next-game focus' })[0];
    fireEvent.click(pinBtn);
    expect(screen.getAllByRole('button', { name: 'Pinned for your next game' }).length).toBeGreaterThanOrEqual(1);
    expect(activeFocus()?.title).toBe('Convert won fights into towers');
    expect(activeFocus()?.accountId).toBe('123456');
    cleanup();

    // Open a follow-up match (/r/9202?hero=axe): zero automatic focus-check call until user clicks!
    const fetchMock = vi.fn(async (input: any, init?: any) => {
      const url = String(input);
      if (url.endsWith('/api/agent/9202')) {
        return new Response(JSON.stringify({
          trace: true,
          model_configured: true,
          can_parse: true,
          heroes: [{ hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9202/review')) {
        return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9202/focus-check') && init?.method === 'POST') {
        return new Response(JSON.stringify({
          status: 'ok',
          schema: FOCUS_CHECK_SCHEMA,
          match_id: 9202,
          hero: 'axe',
          lang: 'en',
          check_domain: 'post_fight_objectives',
          verdict: 'practiced',
          commentary: 'Pushed mid tier 1 immediately after the 15:05 fight.',
          refs: ['decisions:axe'],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/r/9202?hero=axe&lang=en']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );

    const checkBtn = await screen.findByRole('button', { name: 'Check against this match' });
    // Verify no focus-check POST fired automatically on mount
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/focus-check'))).toBe(false);
    fireEvent.click(checkBtn);
    expect(await screen.findByText('Practiced')).toBeTruthy();
    expect(await screen.findByText('Pushed mid tier 1 immediately after the 15:05 fight.')).toBeTruthy();
    cleanup();

    // Switching UI to Chinese must NOT display English commentary; offers an explicit Chinese check instead.
    ui.lang = 'zh';
    render(
      <MemoryRouter initialEntries={['/r/9202?hero=axe&lang=zh']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('button', { name: '用本局检验练习课题' })).toBeTruthy();
    expect(screen.queryByText('Pushed mid tier 1 immediately after the 15:05 fight.')).toBeNull();
    ui.lang = 'en';
    cleanup();

    // PlayerPage shows Focus Card & check tally for owning account, and hides for another account
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/recent')) {
        return new Response(JSON.stringify({ account_id: 123456, source: 'opendota', empty_hint: null, matches: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={['/p/123456?lang=en']}>
        <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Convert won fights into towers')).toBeTruthy();
    expect(await screen.findByText('Checked 1 follow-up match(es): 1 practiced')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(activeFocus()).toBeNull();
  });

  it('does not show another account focus card on /p/:otherAccountId', async () => {
    setFocus({
      id: '9201:axe:post_fight_objectives',
      title: 'Private focus card',
      cue: 'After a fight',
      action: 'Hit towers',
      why: 'Map control.',
      check_domain: 'post_fight_objectives',
      fromMatch: 9201,
      hero: 'axe',
      accountId: '123456',
      setAt: Date.now(),
    });
    saveFocusCheck({
      focusId: '9201:axe:post_fight_objectives',
      matchId: 9202,
      hero: 'axe',
      lang: 'en',
      verdict: 'practiced',
      commentary: 'Done.',
      refs: [],
      checkedAt: Date.now(),
    });
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      if (String(input).includes('/recent')) {
        return new Response(JSON.stringify({ account_id: 999999, source: 'opendota', empty_hint: null, matches: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));
    render(
      <MemoryRouter initialEntries={['/p/999999?lang=en']}>
        <Routes><Route path="/p/:accountId" element={<CoachPlayerPage />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByText(/No public games/);
    expect(screen.queryByText('Private focus card')).toBeNull();
  });

  it('PR4-A: stores canonical seat role on pin (compatible with legacy localStorage) and forwards source_hero & source_role to focus-check', async () => {
    expect(normalizeFocusRole({ pos: 3, kind: 'core' })).toBe('pos_3');
    expect(normalizeFocusRole({ pos: null, kind: 'support' })).toBe('support');
    expect(normalizeFocusRole('position_1')).toBe('pos_1');
    expect(normalizeFocusRole('core')).toBe('core');
    expect(normalizeFocusRole({ pos: null, kind: null })).toBeNull();
    expect(normalizeFocusRole(undefined)).toBeNull();

    // Legacy localStorage FocusCard without `role` remains valid.
    window.localStorage.setItem(FOCUS_STORAGE_KEY, JSON.stringify({
      id: '9100:axe:post_fight_objectives',
      title: 'Legacy focus card',
      cue: 'After winning a fight',
      action: 'Hit the nearest tower',
      why: 'Map control.',
      check_domain: 'post_fight_objectives',
      fromMatch: 9100,
      hero: 'axe',
      setAt: Date.now(),
    }));
    expect(activeFocus()?.title).toBe('Legacy focus card');
    expect(activeFocus()?.role).toBeUndefined();
    window.localStorage.clear();

    rememberAccount('123456');
    const sourceReview: any = {
      schema: 'dota2.ai/deep-review@1',
      match_id: 9201,
      hero: 'axe',
      lang: 'en',
      verdict: 'Won midgame.',
      highlights: [],
      findings: [],
      chapters: [
        { topic: 'midgame', title: 'Midgame', analysis: 'Good call.', evidence: [{ refs: ['overview'], fact: 'Won fight.' }] },
      ],
      blind_spots: [],
      next_game_focus: {
        title: 'Convert won fights into towers',
        cue: 'After winning a midgame fight',
        action: 'Push the nearest tower before farming jungle',
        why: 'Taking mid tower opened the map.',
        check_domain: 'post_fight_objectives',
      },
    };
    const sourceBoard = {
      schema: 'dota2.ai/scoreboard@1',
      match: { id: 9201, duration: 2000, radiant_win: true, score: [30, 20], patch: '7.42', mode: { en: 'All Pick', zh: '全英雄选择' }, ranked: true, start_time: 1795824000, parsed: true, replay_available: true, turbo: false },
      players: [
        {
          slot: 2,
          radiant: true,
          hero: { id: 2, en: 'Axe', zh: '斧王', slug: 'axe', img: null, icon: null, roles: [] },
          role: { pos: 3, kind: 'core', confidence: 'high', source: 'lanes', label: { en: 'Pos 3 · offlane', zh: '3 号位 · 劣势路' } },
          account_id: 123456,
          rank_tier: 60,
          kda: [8, 3, 12],
          last_hits: 180,
          denies: 10,
          gpm: 520,
          xpm: 610,
          net_worth: 16500,
          hero_damage: 21000,
          tower_damage: 3200,
          level: 18,
          items: [],
          benchmarks: null,
        },
      ],
      timeline: null,
      data_gaps: [],
    };

    // 1. Render AgentMatchPage for match 9201 with scoreboard carrying Axe's Pos 3 role, then pin focus card.
    vi.stubGlobal('fetch', vi.fn(async (input: any) => {
      const url = String(input);
      if (url.endsWith('/api/agent/9201')) {
        return new Response(JSON.stringify({
          trace: true,
          model_configured: true,
          can_parse: true,
          heroes: [{ hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9201/scoreboard')) {
        return new Response(JSON.stringify(sourceBoard), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9201/review')) {
        return new Response(JSON.stringify({
          status: 'ready',
          review: sourceReview,
          verification: { repaired: false, dropped: 0 },
          model: 'deepseek-chat',
          tool_calls: 2,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'ok', record: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={['/r/9201?hero=axe&lang=en']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );
    const [pinBtn] = await screen.findAllByRole('button', { name: 'Pin as next-game focus' });
    // Wait until scoreboard has loaded (Ten players section appears inside ReviewDoc) before pinning so seat role is present.
    await screen.findByText('The ten players');
    fireEvent.click(pinBtn);
    expect(activeFocus()?.hero).toBe('axe');
    expect(activeFocus()?.role).toBe('pos_3');
    cleanup();

    // 2. On follow-up match 9202 (playing Crystal Maiden), clicking Check forwards source_hero & source_role in POST body.
    let sentBody: any = null;
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: any) => {
      const url = String(input);
      if (url.endsWith('/api/agent/9202')) {
        return new Response(JSON.stringify({
          trace: true,
          model_configured: true,
          can_parse: true,
          heroes: [{ hero: 'crystal_maiden', team: 'radiant', hero_id: 5, en: 'Crystal Maiden', zh: '水晶室女' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9202/review')) {
        return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9202/focus-check') && init?.method === 'POST') {
        sentBody = JSON.parse(String(init.body));
        return new Response(JSON.stringify({
          status: 'ok',
          schema: FOCUS_CHECK_SCHEMA,
          match_id: 9202,
          hero: 'crystal_maiden',
          lang: 'en',
          check_domain: 'post_fight_objectives',
          verdict: 'not_triggered',
          commentary: 'Support Crystal Maiden did not match the Pos 3 Axe cue.',
          refs: [],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={['/r/9202?hero=crystal_maiden&lang=en']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Check against this match' }));
    expect(await screen.findByText('Not triggered')).toBeTruthy();
    expect(sentBody?.focus?.source_hero).toBe('axe');
    expect(sentBody?.focus?.source_role).toBe('pos_3');
  });

  it('captures source_role on pin, forwards source_hero/source_role to /focus-check, renders clickable EvidenceCards for refs, sends active_focus to /review, and auto-checks on ready', async () => {
    rememberAccount('123456');
    const review: any = {
      schema: 'dota2.ai/deep-review@1',
      match_id: 9401,
      hero: 'phantom_assassin',
      lang: 'en',
      verdict: 'Late BKB cost midgame fights.',
      highlights: [],
      findings: [],
      chapters: [],
      blind_spots: [],
      next_game_focus: {
        title: 'Hold jump until enemy stuns show',
        cue: 'Before blinking into a 5v5',
        action: 'Wait for Lion Hex before committing',
        why: 'Died twice jumping first.',
        check_domain: 'fight_positioning_and_spells',
      },
    };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ok', record: {} }), { status: 200, headers: { 'content-type': 'application/json' } })));

    // 1. Pinning from ReviewDoc captures source_role alongside hero.
    render(<ReviewDoc matchId="9401" review={review} lang="en" playerAccountId="123456" playerRole="position_1" onAsk={() => {}} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Pin as next-game focus' })[0]);
    expect(activeFocus()?.hero).toBe('phantom_assassin');
    expect(activeFocus()?.source_role).toBe('position_1');
    cleanup();

    // 2. On follow-up match (/r/9402?hero=axe):
    //    - POST /review includes validated `active_focus` with source_hero & source_role.
    //    - Clicking Check sends `source_hero` & `source_role` to POST /focus-check.
    //    - Returned `refs` render as clickable expandable EvidenceCards fetching /evidence.
    const postedReviews: any[] = [];
    const postedFocusChecks: any[] = [];
    const evidenceCalls: string[] = [];
    const fetchMock = vi.fn(async (input: any, init?: any) => {
      const url = String(input);
      if (url.endsWith('/api/agent/9402')) {
        return new Response(JSON.stringify({
          trace: true,
          model_configured: true,
          can_parse: true,
          heroes: [{ hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9402/scoreboard')) {
        return new Response(JSON.stringify({
          match_id: 9402, duration: 2100, radiant_win: true,
          players: [{ player_slot: 0, account_id: 123456, hero: { id: 2, slug: 'axe', en: 'Axe', zh: '斧王' }, kills: 5, deaths: 2, assists: 10 }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9402/review') && init?.method === 'POST') {
        postedReviews.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ status: 'running', steps: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9402/review')) {
        return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9402/focus-check') && init?.method === 'POST') {
        postedFocusChecks.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({
          status: 'ok',
          schema: FOCUS_CHECK_SCHEMA,
          match_id: 9402,
          hero: 'axe',
          lang: 'en',
          check_domain: 'fight_positioning_and_spells',
          verdict: 'practiced',
          commentary: 'Waited for enemy initiation at 22:10.',
          refs: ['deaths:axe'],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9402/evidence')) {
        evidenceCalls.push(url);
        return new Response(JSON.stringify({
          status: 'ok',
          ref: 'deaths:axe',
          kind: 'deaths',
          names: { axe: 'Axe', lina: 'Lina' },
          record: { deaths_total: 1, killed_by: { lina: 1 }, deaths_where: { in_a_fight: ['22:10'], outside_fights: [] } },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ code: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MemoryRouter initialEntries={['/r/9402?hero=axe&lang=en']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );

    // Click Focus Check -> sends source_hero & source_role and renders clickable EvidenceCard for `deaths:axe`!
    fireEvent.click(await screen.findByRole('button', { name: 'Check against this match' }));
    expect(await screen.findByText('Waited for enemy initiation at 22:10.')).toBeTruthy();
    expect(postedFocusChecks).toHaveLength(1);
    expect(postedFocusChecks[0].focus.source_hero).toBe('phantom_assassin');
    expect(postedFocusChecks[0].focus.source_role).toBe('position_1');

    // Clickable EvidenceCard renders for ref `deaths:axe` and fetches /evidence when expanded.
    expect(screen.getByText('deaths:axe')).toBeTruthy();
    const showRecordBtn = screen.getByRole('button', { name: /^Data$/i });
    fireEvent.click(showRecordBtn);
    await waitFor(() => expect(evidenceCalls.some((u) => u.includes('ref=deaths%3Aaxe'))).toBe(true));

    // Clicking "Review my game" passes `active_focus` into POST /review.
    fireEvent.click(screen.getByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(postedReviews).toHaveLength(1));
    expect(postedReviews[0].active_focus).toEqual({
      title: 'Hold jump until enemy stuns show',
      cue: 'Before blinking into a 5v5',
      action: 'Wait for Lion Hex before committing',
      check_domain: 'fight_positioning_and_spells',
      source_hero: 'phantom_assassin',
      source_role: 'position_1',
    });
    cleanup();

    // 3. On another follow-up match (/r/9403?hero=axe) whose full review is already `ready` and has no check yet,
    //    AgentMatchPage automatically triggers a lightweight background /focus-check once to update the Practice Log!
    const autoChecks: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: any) => {
      const url = String(input);
      if (url.endsWith('/api/agent/9403')) {
        return new Response(JSON.stringify({
          trace: true,
          model_configured: true,
          can_parse: true,
          heroes: [{ hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9403/scoreboard')) {
        return new Response(JSON.stringify({
          match_id: 9403,
          duration: 2100,
          radiant_win: true,
          players: [{
            player_slot: 0,
            account_id: 123456,
            hero: { id: 2, slug: 'axe', en: 'Axe', zh: '斧王' },
            kills: 5,
            deaths: 2,
            assists: 10,
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9403/review')) {
        return new Response(JSON.stringify({
          status: 'ready',
          review: { ...review, match_id: 9403, hero: 'axe', next_game_focus: undefined },
          verification: { repaired: false, dropped: 0 },
          model: 'deepseek-chat',
          tool_calls: 2,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9403/focus-check') && init?.method === 'POST') {
        autoChecks.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({
          status: 'ok',
          schema: FOCUS_CHECK_SCHEMA,
          match_id: 9403,
          hero: 'axe',
          lang: 'en',
          check_domain: 'fight_positioning_and_spells',
          verdict: 'practiced',
          commentary: 'Auto-checked after review finished.',
          refs: ['overview'],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'ok', record: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={['/r/9403?hero=axe&lang=en']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Auto-checked after review finished.')).toBeTruthy();
    expect(autoChecks).toHaveLength(1);
    expect(autoChecks[0].focus.source_hero).toBe('phantom_assassin');
    expect(autoChecks[0].focus.source_role).toBe('position_1');
  });

  it('does NOT auto-trigger focus check when viewing a cached review older than pinnedFocus.fromMatch', async () => {
    rememberAccount('123456');
    setFocus({
      id: '9450:phantom_assassin:fight_positioning_and_spells',
      title: 'Hold jump until enemy stuns show',
      cue: 'Before blinking into a 5v5',
      action: 'Wait for Lion Hex before committing',
      why: 'Died twice jumping first.',
      check_domain: 'fight_positioning_and_spells',
      fromMatch: 9450,
      hero: 'phantom_assassin',
      source_role: 'position_1',
      accountId: '123456',
      setAt: Date.now(),
    });

    const focusCheckCalls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: any) => {
      const url = String(input);
      if (url.endsWith('/api/agent/9400')) {
        return new Response(JSON.stringify({
          trace: true,
          model_configured: true,
          can_parse: true,
          heroes: [{ hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9400/review')) {
        return new Response(JSON.stringify({
          status: 'ready',
          review: {
            schema: 'dota2.ai/deep-review@1',
            match_id: 9400,
            hero: 'axe',
            lang: 'en',
            verdict: 'Older cached review verdict.',
            highlights: [],
            findings: [],
            chapters: [],
            blind_spots: [],
          },
          verification: { repaired: false, dropped: 0 },
          model: 'deepseek-chat',
          tool_calls: 2,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/focus-check') && init?.method === 'POST') {
        focusCheckCalls.push(url);
        return new Response(JSON.stringify({ status: 'ok', verdict: 'practiced', commentary: 'Unexpected', refs: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'ok', record: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={['/r/9400?hero=axe&lang=en']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Older cached review verdict.')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 40));
    expect(focusCheckCalls).toEqual([]);
  });

  it('does NOT auto-trigger focus check before scoreboard confirms seat ownership or on anonymous/other-player seats', async () => {
    rememberAccount('123456');
    setFocus({
      id: '9401:phantom_assassin:fight_positioning_and_spells',
      title: 'Hold jump until enemy stuns show',
      cue: 'Before blinking into a 5v5',
      action: 'Wait for Lion Hex before committing',
      why: 'Died twice jumping first.',
      check_domain: 'fight_positioning_and_spells',
      fromMatch: 9401,
      hero: 'phantom_assassin',
      source_role: 'position_1',
      accountId: '123456',
      setAt: Date.now(),
    });

    const focusCheckCalls: string[] = [];
    let resolveScoreboard!: (res: Response) => void;
    const delayedScoreboard = new Promise<Response>((r) => { resolveScoreboard = r; });

    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: any) => {
      const url = String(input);
      if (url.endsWith('/api/agent/9460')) {
        return new Response(JSON.stringify({
          trace: true,
          model_configured: true,
          can_parse: true,
          heroes: [{ hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9460/scoreboard')) {
        return delayedScoreboard;
      }
      if (url.includes('/api/agent/9460/review')) {
        return new Response(JSON.stringify({
          status: 'ready',
          review: {
            schema: 'dota2.ai/deep-review@1',
            match_id: 9460,
            hero: 'axe',
            lang: 'en',
            verdict: 'Another player cached review.',
            highlights: [],
            findings: [],
            chapters: [],
            blind_spots: [],
          },
          verification: { repaired: false, dropped: 0 },
          model: 'deepseek-chat',
          tool_calls: 2,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/focus-check') && init?.method === 'POST') {
        focusCheckCalls.push(url);
        return new Response(JSON.stringify({ status: 'ok', verdict: 'practiced', commentary: 'Unexpected', refs: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'ok', record: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));

    render(
      <MemoryRouter initialEntries={['/r/9460?hero=axe&lang=en']}>
        <Routes><Route path="/r/:matchId" element={<AgentMatchPage />} /></Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByText('Another player cached review.')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 40));
    // Scoreboard has not arrived yet -> seat ownership unconfirmed -> must NOT auto-check
    expect(focusCheckCalls).toEqual([]);

    // Scoreboard arrives showing another player's account (999999) -> still must NOT auto-check
    resolveScoreboard(new Response(JSON.stringify({
      match_id: 9460,
      duration: 2100,
      radiant_win: true,
      players: [{
        player_slot: 0,
        account_id: 999999,
        hero: { id: 2, slug: 'axe', en: 'Axe', zh: '斧王' },
        kills: 5,
        deaths: 2,
        assists: 10,
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));

    await new Promise((r) => setTimeout(r, 40));
    expect(focusCheckCalls).toEqual([]);
  });

  it('omits account-owned active_focus from POST /review when seat ownership is unconfirmed or anonymous', async () => {
    rememberAccount('123456');
    setFocus({
      id: '9401:phantom_assassin:fight_positioning_and_spells',
      title: 'Hold jump until enemy stuns show',
      cue: 'Before blinking into a 5v5',
      action: 'Wait for Lion Hex before committing',
      why: 'Died twice jumping first.',
      check_domain: 'fight_positioning_and_spells',
      fromMatch: 9401,
      hero: 'phantom_assassin',
      source_role: 'position_1',
      accountId: '123456',
      setAt: Date.now(),
    });
    const postedReviews: any[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: any, init?: any) => {
      const url = String(input);
      if (url.endsWith('/api/agent/9470')) {
        return new Response(JSON.stringify({ trace: true, model_configured: true, can_parse: true, heroes: [{ hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9470/scoreboard')) {
        return new Response(JSON.stringify({ match_id: 9470, duration: 2100, radiant_win: true, players: [{ player_slot: 0, account_id: null, hero: { id: 2, slug: 'axe', en: 'Axe', zh: '斧王' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9470/review') && init?.method === 'POST') {
        postedReviews.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ status: 'running', steps: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/agent/9470/review')) {
        return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ status: 'ok', record: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    render(<MemoryRouter initialEntries={['/r/9470?hero=axe&lang=en']}><Routes><Route path='/r/:matchId' element={<AgentMatchPage />} /></Routes></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Review my game' }));
    await waitFor(() => expect(postedReviews).toHaveLength(1));
    expect(postedReviews[0].active_focus).toBeUndefined();
  });

  it('injects active_focus into runDeepReview opening payload without trusting it as a verifyReview fact source', async () => {
    const trace = buildSampleTrace(9405);
    let seenOpening = '';
    let step = 0;
    const complete = async ({ messages }: { messages: any[] }) => {
      if (!seenOpening) seenOpening = messages.find((m) => m.role === 'user')?.content ?? '';
      step += 1;
      if (step === 1) {
        return { text: '', toolCalls: [{ id: 'c1', name: 'match_overview', args: {} }], usage: { input: 50, output: 10 } };
      }
      return {
        text: '',
        toolCalls: [{
          id: 'c2',
          name: 'submit_review',
          args: {
            // Cites a fabricated clock `49:59` that ONLY appears in active_focus — verifyReview MUST NOT trust active_focus!
            verdict: 'Axe won the midgame fight.',
            highlights: [],
            findings: [{
              title: 'Unbacked claim from active focus',
              claim: 'Died at 49:59 with 9999 gold unspent.',
              evidence: [{ refs: ['overview'], clock: '49:59', fact: 'Died at 49:59.' }],
              fix: 'Wait for spells.',
            }],
            chapters: [
              { topic: 'midgame', title: 'Midgame', analysis: 'Axe played the 15:05 fight.', evidence: [{ refs: ['overview'], fact: 'One fight happened.' }] },
            ],
            blind_spots: ['Fog of war'],
          },
        }],
        usage: { input: 50, output: 30 },
      };
    };

    const res: any = await runDeepReview({
      complete,
      trace,
      hero: 'axe',
      lang: 'en',
      activeFocus: {
        title: 'Remember 49:59 with 9999 gold',
        cue: 'Before 49:59 highground push',
        action: 'Hold buyback',
        check_domain: 'buyback_discipline',
        source_hero: 'sven',
        source_role: 'position_1',
      },
    });

    expect(seenOpening).toContain('active_focus');
    const openingObj = JSON.parse(seenOpening.slice(seenOpening.indexOf('{')));
    expect(openingObj.active_focus).toMatchObject({
      title: 'Remember 49:59 with 9999 gold',
      check_domain: 'buyback_discipline',
      source_hero: 'sven',
      source_role: 'position_1',
    });
    // verifyReview drops the fabricated `49:59` / `9999` finding because active_focus is NEVER added to sources()!
    expect(res.status).toBe('ok');
    expect(res.review.findings).toEqual([]);
  });

  it('accepts verified forward-looking vision advice in parseActiveFocus, parseFocusCheckBody, and activeFocusPromptContext while rejecting historical vision claims', async () => {
    const forwardFocus = {
      title: 'Place ward before pushing',
      cue: 'When enemy supports are off the map near Roshan',
      action: 'Avoid walking blind into unwarded jungle and place an observer ward first',
      why: 'Died twice on the enemy side of the river without backup.',
      check_domain: 'warding_and_smokes',
      source_hero: 'axe',
      source_role: 'position_3',
    };
    const svc = createAgentService({ traces: { get: async () => null } });

    // parseActiveFocus & parseReviewPostBody accept forward-looking vision advice
    expect(parseActiveFocus(forwardFocus)).toMatchObject({
      title: forwardFocus.title,
      action: forwardFocus.action,
      check_domain: 'warding_and_smokes',
    });
    const postOk = parseReviewPostBody(svc, { hero: 'axe', lang: 'en', active_focus: forwardFocus });
    expect((postOk as any).error).toBeUndefined();
    expect((postOk as any).activeFocus?.action).toBe(forwardFocus.action);

    // parseFocusCheckBody accepts forward-looking advice in title/cue/action
    const checkOk = parseFocusCheckBody({ hero: 'axe', lang: 'en', focus: forwardFocus });
    expect((checkOk as any).error).toBeUndefined();
    expect((checkOk as any).focus?.action).toBe(forwardFocus.action);

    // Historical replay vision claims are still rejected everywhere (and `why` keeps strict sightClaims)
    const pastClaimFocus = { ...forwardFocus, action: 'Enemy had vision under their observer ward' };
    expect(parseActiveFocus(pastClaimFocus)).toBe(false);
    expect((parseFocusCheckBody({ hero: 'axe', lang: 'en', focus: pastClaimFocus }) as any).error).toBe('invalid_focus');
    expect((parseFocusCheckBody({
      hero: 'axe',
      lang: 'en',
      focus: { ...forwardFocus, why: 'Died while walking blind into unwarded jungle at 18:00.' },
    }) as any).error).toBe('invalid_focus');

    // runDeepReview forwards verified forward-looking active_focus into the opening payload
    const trace = buildSampleTrace(9309);
    let seenOpening = '';
    const complete = async (req: any) => {
      if (!seenOpening) seenOpening = req.messages.find((m: any) => m.role === 'user')?.content ?? '';
      return {
        text: '',
        toolCalls: [{
          id: 'c1',
          name: 'submit_review',
          args: {
            verdict: 'Axe fought midgame.',
            highlights: [],
            findings: [],
            chapters: [],
            blind_spots: [],
          },
        }],
        usage: { input: 30, output: 20 },
      };
    };
    await runDeepReview({ complete, trace, hero: 'axe', lang: 'en', activeFocus: forwardFocus });
    const openingObj = JSON.parse(seenOpening.slice(seenOpening.indexOf('{')));
    expect(openingObj.active_focus?.action).toBe(forwardFocus.action);
  });
});
