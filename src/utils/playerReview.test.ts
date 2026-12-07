import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  PLAYER_COACH_SCHEMA,
  PLAYER_DOSSIER_SCHEMA,
  buildPlayerDossier,
  inspectPlayerDiagnosis,
  parsePlayerCoachBody,
  runPlayerCoach,
  sanitizePlayerDiagnosis,
} from '../../lib/agent/playerReview/index.js';
import { createAgentService, createFileTraceStore } from '../../lib/agent/service.js';
import { createAgentRouter } from '../../lib/agent/router.js';

const express = createRequire(import.meta.url)('express');

const BASE_TIME = 1_796_000_000;
function makeRecentRow(idx: number, overrides: Record<string, any> = {}) {
  const id = 9_100_000_100 - idx;
  return {
    match_id: id,
    start_time: BASE_TIME - idx * 3_600,
    duration: 2_200,
    hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', slug: 'phantom_assassin', icon: null },
    slot: 0,
    radiant: true,
    won: false,
    kda: [5, 9, 8],
    game_mode: 22,
    lobby_type: 7,
    match_type: 'ranked',
    ranked: true,
    is_turbo: false,
    is_pve: false,
    is_standard_pvp: true,
    review_supported: true,
    gpm: 480,
    xpm: 540,
    last_hits: 180,
    hero_damage: 18000,
    tower_damage: 1200,
    lane_role: 1,
    party_size: 1,
    leaver_status: 0,
    ...overrides,
  };
}

describe('lib/agent/playerReview — 30-match Standard PvP dossier, verification & stateless runner', () => {
  it('strictly filters up to 30 games to Standard PvP (dropping Turbo/PVE/Custom/Unknown) and detects 7-game Ranked losing streak, quick requeues & win-vs-loss deltas', () => {
    // 7 consecutive Ranked losses in one rapid session (5-min gaps), 1 Turbo win, 1 PVE win, 1 Ability Draft win,
    // 1 unknown-mode row, 2 Unranked wins, and 3 earlier Ranked wins in a separate session (2 hours earlier).
    const rows = [
      // Non-standard games on top MUST be excluded and never mask the 7-game Ranked losing streak!
      makeRecentRow(0, { match_id: 9100000901, won: true, game_mode: 23, lobby_type: 0, match_type: 'turbo', ranked: false, is_turbo: true, is_standard_pvp: false }),
      makeRecentRow(1, { match_id: 9100000902, won: true, game_mode: 22, lobby_type: 4, match_type: 'pve', ranked: false, is_pve: true, is_standard_pvp: false }),
      makeRecentRow(2, { match_id: 9100000903, won: true, game_mode: 18, lobby_type: 0, match_type: 'custom', ranked: false, is_standard_pvp: false }),
      makeRecentRow(3, { match_id: 9100000904, won: true, game_mode: null, lobby_type: 0, match_type: 'unknown', ranked: false, is_standard_pvp: null }),
      // 7 Ranked losses back-to-back within 5-minute requeue gaps (300s after previous game end)
      ...Array.from({ length: 7 }, (_, i) => makeRecentRow(10 + i, {
        match_id: 9100000800 - i,
        start_time: BASE_TIME - (6 - i) * 2_500, // duration 2200 -> 300s (5m) gap between each game!
        duration: 2_200,
        won: false,
        kda: [4, 10, 6],
        gpm: 450,
        hero: { id: 10 + i, en: `Hero${i}`, zh: `英雄${i}`, slug: `hero_${i}`, icon: null },
      })),
      // 2 Unranked wins in an earlier session (3 hours earlier)
      makeRecentRow(20, { match_id: 9100000701, start_time: BASE_TIME - 40_000, won: true, lobby_type: 0, game_mode: 22, match_type: 'unranked', ranked: false, kda: [12, 3, 14], gpm: 650 }),
      makeRecentRow(21, { match_id: 9100000702, start_time: BASE_TIME - 45_000, won: true, lobby_type: 0, game_mode: 22, match_type: 'unranked', ranked: false, kda: [10, 4, 12], gpm: 620 }),
      // 3 Ranked wins in an even earlier session
      makeRecentRow(22, { match_id: 9100000601, start_time: BASE_TIME - 90_000, won: true, kda: [14, 2, 11], gpm: 700 }),
      makeRecentRow(23, { match_id: 9100000602, start_time: BASE_TIME - 95_000, won: true, kda: [11, 3, 9], gpm: 680 }),
      makeRecentRow(24, { match_id: 9100000603, start_time: BASE_TIME - 100_000, won: true, kda: [9, 3, 15], gpm: 660 }),
    ];

    // Standard scope: Ranked + Unranked = 12 games (5W - 7L), excluding 4 non-standard/unknown
    const std = buildPlayerDossier(rows, { accountId: 86745912, scope: 'standard' });
    expect(std.schema).toBe(PLAYER_DOSSIER_SCHEMA);
    expect(std.overview.analyzed_games).toBe(12);
    expect(std.overview.wins).toBe(5);
    expect(std.overview.losses).toBe(7);
    expect(std.overview.excluded_non_standard).toEqual({
      total: 4,
      turbo: 1,
      pve: 1,
      custom: 1,
      unranked: 0,
      unknown_mode: 1,
    });
    expect(std.streak.current_streak).toMatchObject({ kind: 'loss', count: 7 });
    // Quick requeues within 10 min after a loss: 6 consecutive back-to-back games in the 7-loss session (all 6 losses!)
    expect(std.sessions.quick_requeue_after_loss?.games).toBe(6);
    expect(std.sessions.quick_requeue_after_loss?.losses).toBe(6);
    expect(std.sessions.quick_requeue_after_loss?.wins).toBe(0);
    // Win-vs-Loss deltas: losses averaged 10.0 deaths vs wins 3.0 deaths (+7.0)
    expect(std.contrasts.comparable).toBe(true);
    expect(std.contrasts.deltas_loss_minus_win?.deaths).toBe(7);
    expect(std.contrasts.deltas_loss_minus_win?.gpm).toBeLessThan(-150);

    // Ranked-only scope: excludes the 2 Unranked wins too -> 10 games (3W - 7L)
    const rnk = buildPlayerDossier(rows, { accountId: 86745912, scope: 'ranked' });
    expect(rnk.overview.analyzed_games).toBe(10);
    expect(rnk.overview.excluded_non_standard.unranked).toBe(2);
    expect(rnk.streak.current_streak).toMatchObject({ kind: 'loss', count: 7 });
  });

  it('honors Unknown != false: stops streaks at won: null and leaves missing telemetry null', () => {
    const rows = [
      makeRecentRow(0, { match_id: 9100000100, won: false, kda: null, gpm: null, xpm: null, hero_damage: null }),
      makeRecentRow(1, { match_id: 9100000099, won: null, kda: null, gpm: null, xpm: null, hero_damage: null }),
      makeRecentRow(2, { match_id: 9100000098, won: false, kda: null, gpm: null, xpm: null, hero_damage: null }),
    ];
    const d = buildPlayerDossier(rows, { scope: 'ranked', source: 'steam_web_api' });
    // Must stop at won: null -> only 1 loss before boundary -> current_streak is null
    expect(d.streak.current_streak).toBeNull();
    expect(d.overview.kda).toBeNull();
    expect(d.overview.avg_gpm).toBeNull();
    expect(d.contrasts.comparable).toBe(false);
    expect(d.gaps.some((g) => g.topic === 'match_outcomes')).toBe(true);
  });

  it('verifies diagnosis output: rejects hallucinated match IDs/vision claims/unsupported %%, strips account_id from LLM prompt, and runs repair', async () => {
    const rows = [
      makeRecentRow(0, { match_id: 9100000501, won: false, kda: [2, 10, 4], gpm: 420 }),
      makeRecentRow(1, { match_id: 9100000502, won: false, kda: [3, 9, 5], gpm: 430 }),
      makeRecentRow(2, { match_id: 9100000503, won: true, kda: [12, 2, 10], gpm: 680 }),
    ];
    const dossier = buildPlayerDossier(rows, { accountId: 86745912, scope: 'ranked' });

    const seenPrompts: string[] = [];
    let callCount = 0;
    const complete = vi.fn(async ({ messages }: any) => {
      callCount += 1;
      seenPrompts.push(JSON.stringify(messages));
      if (callCount === 1) {
        // First response contains hallucinated match_id, fake 88% stat, and vision claim -> triggers repair!
        return {
          text: JSON.stringify({
            verdict: '你最近 2 连败，因为对面没视野直接抓你 88%。',
            patterns: [{
              title: '连败期阵亡飙升',
              claim: '败局场均阵亡偏高，88% 都在野区没视野被抓。',
              evidence: [{ refs: ['player:streak'], match_ids: [9999999999], fact: '9999999999 场被抓' }],
              actions: [{ when: '连败后', do: '先停 15 分钟', why: '避免情绪化秒排' }],
            }],
            positives: [],
            next_session_plan: [{ when: '开排前', do: '限定 2 个熟练英雄', why: '稳定节奏' }],
            priority_matches: [{ match_id: 9999999999, hero: '幻影刺客', why: '假对局' }],
            blind_spots: ['无战争迷雾数据'],
          }),
        };
      }
      // Second response (repaired): strictly grounded in dossier facts & real match_ids!
      return {
        text: JSON.stringify({
          verdict: '近 3 场天梯 1 胜 2 负，当前 2 连败期间场均阵亡明显高于胜局。',
          patterns: [{
            title: '败局阵亡数大幅高于胜局',
            claim: '败局场均阵亡 9.5 次，而胜局仅 2 次，差值达 7.5 次。',
            evidence: [{ refs: ['player:contrasts', 'player:streak'], match_ids: [9100000501, 9100000502], fact: '2 连败对局阵亡分别为 10 次与 9 次' }],
            actions: [{ when: '对局前中期阵亡达到 3 次时', do: '优先收线发育避战，等关键装成型再接团', why: '减少连死拉大经济差' }],
          }],
          positives: [{
            title: '胜局发育效率很高',
            detail: '胜局 GPM 达到 680，阵亡仅 2 次。',
            evidence: [{ refs: ['player:contrasts'], match_ids: [9100000503], fact: '胜局 12/2/10，GPM 680' }],
          }],
          next_session_plan: [{ when: '遭遇 2 连败后', do: '暂停排位复盘一场录像再继续', why: '打断连败惯性' }],
          priority_matches: [{ match_id: 9100000501, hero: '幻影刺客', why: '本场 2/10/4 且 GPM 仅 420，最适合复盘前期阵亡原因' }],
          blind_spots: ['目前仅基于终局汇总数据，缺少已解析录像的 1 Hz 站位与技能细节。'],
        }),
      };
    });

    const out: any = await runPlayerCoach({ complete, dossier, mode: 'diagnosis', lang: 'zh' });
    expect(out.status).toBe('ok');
    expect(out.verification.repaired).toBe(true);
    expect(out.verification.dropped).toBe(0);
    expect(out.review.schema).toBe(PLAYER_COACH_SCHEMA);
    expect(out.review.priority_matches[0].match_id).toBe(9100000501);
    // ADR-003: Steam account_id must NEVER be sent into the LLM prompt!
    expect(seenPrompts.join('\n')).not.toContain('86745912');

    // Direct sanitize test: ungrounded cards, hallucinated match_ids, and ungrounded actions/priority_matches/blind_spots are dropped cleanly
    const bad = {
      verdict: '连败 2 场。',
      patterns: [
        { title: '假模式', claim: '9999999999 没视野 88%', evidence: [{ refs: ['fake:ref'], match_ids: [9999999999], fact: '假证据' }], actions: [] },
        {
          title: '真实连败',
          claim: '近 3 场 2 连败',
          evidence: [{ refs: ['player:streak'], match_ids: [9100000501], fact: '当前 2 连败' }],
          actions: [
            { when: '9999999999 场后', do: '提高 88% 发育', why: '假数字动作应被过滤' },
            { when: '连败后', do: '先复盘一场再排', why: '打破惯性' },
          ],
        },
      ],
      positives: [],
      next_session_plan: [
        { when: '开排前', do: '刷到 99999 经济', why: '捏造数字应被丢弃' },
        { when: '遭遇 2 连败后', do: '暂停排位', why: '避免情绪化秒排' },
      ],
      priority_matches: [
        { match_id: 9999999999, hero: 'X', why: 'fake' },
        { match_id: 9100000502, hero: 'PA', why: '这场有 88% 假概率应被过滤' },
        { match_id: 9100000501, hero: 'PA', why: '真实败局' },
      ],
      blind_spots: ['存在 88% 假盲区', '无视野与语音数据'],
    };
    expect(inspectPlayerDiagnosis(bad, dossier, 'zh').some((p) => p.kind === 'unknown_match_id')).toBe(true);
    const clean = sanitizePlayerDiagnosis(bad, dossier, 'zh');
    expect(clean.patterns).toHaveLength(1);
    expect(clean.patterns[0].actions).toHaveLength(1);
    expect(clean.patterns[0].actions[0].do).toBe('先复盘一场再排');
    expect(clean.next_session_plan).toHaveLength(1);
    expect(clean.next_session_plan[0].do).toBe('暂停排位');
    expect(clean.priority_matches).toHaveLength(1);
    expect(clean.priority_matches[0].match_id).toBe(9100000501);
    expect(clean.blind_spots).toEqual(['无视野与语音数据']);
    expect(clean.dropped).toBeGreaterThanOrEqual(5);

    // Follow-up ask mode strips external URLs and sight claims when remaining text is grounded
    const askComplete = vi.fn(async () => ({
      text: '你近 3 场是 1 胜 2 负。对手在没视野的地方抓了你。查看 https://evil.example.com 详情。',
    }));
    const askOut: any = await runPlayerCoach({
      complete: askComplete,
      dossier,
      mode: 'ask',
      lang: 'zh',
      question: '我最近战绩如何？',
    });
    expect(askOut.status).toBe('ok');
    expect(askOut.text).not.toContain('evil.example.com');
    expect(askOut.text).not.toContain('没视野');
    expect(askOut.unverified).toEqual([]);

    // Persistent factual fabrication in ask mode MUST fail verification (never ship invalid claims)
    const badAskComplete = vi.fn(async () => ({
      text: 'You lost 88% of your games in match 9999999999.',
    }));
    const badAskOut: any = await runPlayerCoach({
      complete: badAskComplete,
      dossier,
      mode: 'ask',
      lang: 'en',
      question: 'Why did I lose?',
    });
    expect(badAskOut.status).toBe('failed');
    expect(badAskOut.reason).toBe('unverified');

    // Persistent wrong language in diagnosis MUST fail after repair (never ship English labeled zh)
    const wrongLangComplete = vi.fn(async () => ({
      text: JSON.stringify({
        verdict: 'Your recent 3 ranked matches are 1 win and 2 losses with a 2-game losing streak.',
        patterns: [{
          title: 'Deaths increased in losses',
          claim: 'Average deaths in losses are 9.5 vs 2 in wins across the recent stretch.',
          evidence: [{ refs: ['player:contrasts'], match_ids: [9100000501], fact: 'Two losses with 10 and 9 deaths.' }],
          actions: [{ when: 'After two losses', do: 'Take a break before queueing again', why: 'Reset focus' }],
        }],
        positives: [],
        next_session_plan: [{ when: 'Next session', do: 'Play two comfort heroes', why: 'Stay consistent' }],
        priority_matches: [{ match_id: 9100000501, hero: 'Phantom Assassin', why: 'Check early deaths' }],
        blind_spots: ['No fog of war or voice comms recorded.'],
      }),
    }));
    const wrongLangOut: any = await runPlayerCoach({
      complete: wrongLangComplete,
      dossier,
      mode: 'diagnosis',
      lang: 'zh',
    });
    expect(wrongLangOut.status).toBe('failed');
    expect(wrongLangOut.reason).toBe('wrong_language');

    // Follow-up ask injects PRIOR_DIAGNOSIS_CONTEXT while keeping fact verification strictly bound to dossier
    const diagPrompts: string[] = [];
    const diagAskComplete = vi.fn(async ({ messages }: any) => {
      diagPrompts.push(JSON.stringify(messages));
      return { text: '第 1 场推荐 9100000501 是因为你在这场 2 胜负连败里阵亡 10 次。' };
    });
    const diagAskOut: any = await runPlayerCoach({
      complete: diagAskComplete,
      dossier,
      mode: 'ask',
      lang: 'zh',
      question: '为什么推荐第一场录像？',
      diagnosis: {
        verdict: '当前 2 连败，虚假数字 88% 不得成为事实依据。',
        priority_matches: [{ match_id: 9100000501, hero: '幻影刺客', why: '阵亡 10 次' }],
      },
    });
    expect(diagAskOut.status).toBe('ok');
    expect(diagPrompts[0]).toContain('PRIOR_DIAGNOSIS_CONTEXT');
    // Client-injected fake 88% in diagnosis must NOT become a supported percentage!
    const poisonedAskOut: any = await runPlayerCoach({
      complete: vi.fn(async () => ({ text: '根据报告你的胜率是 88%。' })),
      dossier,
      mode: 'ask',
      lang: 'zh',
      question: '我胜率多少？',
      diagnosis: { verdict: '假胜率 88%' },
    });
    expect(poisonedAskOut.status).toBe('failed');
    expect(poisonedAskOut.reason).toBe('unverified');
  });

  it('preserves unknown session boundaries when duration is missing and collects percentages from wrapped replay-rate metrics', () => {
    // 1. Missing duration must NOT collapse to 0s or invent definite sessions
    const noDurRows = [
      makeRecentRow(0, { match_id: 9100000901, start_time: BASE_TIME, duration: null, won: false }),
      makeRecentRow(1, { match_id: 9100000902, start_time: BASE_TIME - 50 * 60, duration: null, won: false }),
    ];
    const noDurDossier = buildPlayerDossier(noDurRows, { scope: 'ranked' });
    expect(noDurDossier.sessions.sessions_count).toBeNull();
    expect(noDurDossier.sessions.longest_session_games).toBeNull();
    expect(noDurDossier.sessions.multi_game_sessions).toBeNull();
    expect(noDurDossier.sessions.by_game_position_in_session).toBeNull();
    expect(noDurDossier.sessions.after_break_or_win).toBeNull();
    expect(noDurDossier.sessions.sessions).toEqual([]);
    expect(noDurDossier.sessions.unknown_duration_games).toBe(2);
    expect(noDurDossier.gaps.some((g: any) => g.topic === 'session_boundaries')).toBe(true);

    // 1b. Missing start_time on any analyzed match must preserve unknown sessions, requeue, AND chronology/streak/recent_form
    const missingStartRows = [
      makeRecentRow(0, { match_id: 9100000911, start_time: null, duration: 2000, won: true }),
      makeRecentRow(1, { match_id: 9100000912, start_time: BASE_TIME, duration: 2000, won: false }),
      makeRecentRow(2, { match_id: 9100000913, start_time: BASE_TIME - 6000, duration: 2000, won: false }),
    ];
    const missingStartDossier = buildPlayerDossier(missingStartRows, { scope: 'ranked' });
    expect(missingStartDossier.sessions.sessions_count).toBeNull();
    expect(missingStartDossier.sessions.by_game_position_in_session).toBeNull();
    expect(missingStartDossier.sessions.quick_requeue_after_loss).toBeNull();
    expect(missingStartDossier.sessions.sessions).toEqual([]);
    expect(missingStartDossier.sessions.missing_start_time_games).toBe(1);
    expect(missingStartDossier.streak.current_streak).toBeNull();
    expect(missingStartDossier.streak.longest_loss_streak_in_window).toBeNull();
    expect(missingStartDossier.streak.recent_form_newest_first).toBeNull();
    expect(missingStartDossier.streak.last_10).toBeNull();
    expect(missingStartDossier.matches[0].match_id).toBe(9100000911); // source order preserved, never demoted to oldest
    expect(missingStartDossier.gaps.some((g: any) => g.topic === 'session_boundaries')).toBe(true);
    expect(missingStartDossier.gaps.some((g: any) => g.topic === 'chronology')).toBe(true);

    // 1c. Known zero hero_damage (e.g. early abandon) is included in averages & win/loss contrasts, not discarded
    const zeroDmgRows = [
      makeRecentRow(0, { match_id: 9100000921, won: true, hero_damage: 10000 }),
      makeRecentRow(1, { match_id: 9100000922, won: false, hero_damage: 0 }),
      makeRecentRow(2, { match_id: 9100000923, won: false, hero_damage: 20000 }),
    ];
    const zeroDmgDossier = buildPlayerDossier(zeroDmgRows, { scope: 'ranked' });
    expect(zeroDmgDossier.contrasts.losses_avg?.avg_hero_damage).toEqual({ value: 10000, sample_games: 2 });
    expect(zeroDmgDossier.contrasts.deltas_loss_minus_win?.hero_damage).toBe(0);

    // 1d. Unresolved hero filter never silently broadens to all heroes
    expect(buildPlayerDossier(zeroDmgRows, { scope: 'ranked', hero: 'axe_typo' }).overview.analyzed_games).toBe(0);

    // 2. Wrapped replay-rate metrics ({ value: 0.37, sample_fights: 20, sample_games: 3 }) support 37% but still reject 88%
    const withTrends = buildPlayerDossier(
      [makeRecentRow(0, { match_id: 9100000905, won: false })],
      {
        scope: 'ranked',
        trends: {
          games_parsed: 3,
          enough_sample: true,
          match_ids: [9100000905],
          fights_and_objectives: {
            fight_participation_rate: { value: 0.37, sample_fights: 20, sample_games: 3 },
            post_fight_conversion_rate: { value: 0.5, sample_fights: 10, sample_games: 3 },
          },
          farm_tempo: {
            lane_share_after_10: { value: 0.42, sample_games: 3 },
          },
        },
      },
    );
    const wrappedDiag = {
      verdict: '近 3 场已解析录像显示你的参团率为 37%，10 分钟后线上占比 42%。',
      patterns: [{
        title: '中期参团率偏低',
        claim: '你在近 3 场已解析对局中的参团率为 37%，团后转目标率为 50%。',
        evidence: [{ refs: ['player:trends'], match_ids: [9100000905], fact: '参团率 37%，线上占比 42%' }],
        actions: [{ when: '己方关键技能就绪时', do: '提前向中路靠拢准备接团', why: '提升团战人数优势' }],
      }],
      positives: [],
      next_session_plan: [{ when: '10 分钟后', do: '观察边路兵线与队友动向', why: '减少脱节' }],
      priority_matches: [{ match_id: 9100000905, hero: '幻影刺客', why: '参团率 37% 值得复盘' }],
      blind_spots: ['缺少战争迷雾与语音数据。'],
    };
    expect(inspectPlayerDiagnosis(wrappedDiag, withTrends, 'zh')).toEqual([]);
    const cleanedWrapped = sanitizePlayerDiagnosis(wrappedDiag, withTrends, 'zh');
    expect(cleanedWrapped.dropped).toBe(0);
    expect(cleanedWrapped.patterns).toHaveLength(1);
    // Still rejects fabricated 88%
    const badPctDiag = { ...wrappedDiag, verdict: '参团率高达 88%。' };
    expect(inspectPlayerDiagnosis(badPctDiag, withTrends, 'zh').some((p) => p.kind === 'unsupported_pct')).toBe(true);
  });

  it('rejects fabricated small factual counts/averages (< 200) in prose & diagnosis while allowing prospective advice numbers', async () => {
    const oneWinDossier = buildPlayerDossier(
      [makeRecentRow(0, { match_id: 9100000950, won: true, kda: [8, 2, 10], gpm: 620, xpm: 680 })],
      { scope: 'ranked' },
    );

    // 1. Fabricated EN small counts ("lost 29 of your last 30 games", "average 99 deaths") fail verification
    const lieAsk1: any = await runPlayerCoach({
      complete: vi.fn(async () => ({ text: 'You lost 29 of your last 30 games.' })),
      dossier: oneWinDossier,
      mode: 'ask',
      lang: 'en',
      question: 'How am I doing?',
    });
    expect(lieAsk1.status).toBe('failed');
    expect(lieAsk1.reason).toBe('unverified');

    const lieAsk2: any = await runPlayerCoach({
      complete: vi.fn(async () => ({ text: 'You average 99 deaths per game.' })),
      dossier: oneWinDossier,
      mode: 'ask',
      lang: 'en',
      question: 'How many deaths?',
    });
    expect(lieAsk2.status).toBe('failed');
    expect(lieAsk2.reason).toBe('unverified');

    // 2. Fabricated ZH small counts fail in diagnosis too
    const lieDiag = {
      verdict: '你近 30 场输了 29 场，场均阵亡 99 次。',
      patterns: [{
        title: '场均阵亡 99 次',
        claim: '近 30 场输了 29 场。',
        evidence: [{ refs: ['player:overview'], match_ids: [9100000950], fact: '场均阵亡 99 次' }],
        actions: [{ when: '下局前', do: '先休息 15 分钟', why: '调整状态' }],
      }],
      positives: [],
      next_session_plan: [{ when: '下一轮', do: '固定 2 个拿手英雄', why: '稳定发挥' }],
      priority_matches: [{ match_id: 9100000950, hero: '幻影刺客', why: '唯一天梯样本' }],
      blind_spots: ['仅 1 场标准对局样本。'],
    };
    const lieProbs = inspectPlayerDiagnosis(lieDiag, oneWinDossier, 'zh');
    expect(lieProbs.some((p) => p.kind === 'unsupported_count')).toBe(true);
    const cleanedLie = sanitizePlayerDiagnosis(lieDiag, oneWinDossier, 'zh');
    expect(cleanedLie.patterns).toHaveLength(0);

    // 3. Legitimate grounded diagnosis + prospective advice numbers (2 heroes, 15 minutes) pass cleanly
    const honestDiag = {
      verdict: '近 1 场天梯取得 1 胜 0 负，本场 KDA 8/2/10。',
      patterns: [{
        title: '单场样本尚小',
        claim: '当前仅纳入 1 场天梯对局，阵亡 2 次且 GPM 620。',
        evidence: [{ refs: ['player:overview'], match_ids: [9100000950], fact: '1 胜 0 负，KDA 8/2/10，GPM 620' }],
        actions: [{ when: '后续连打多局时', do: '每输 2 场后先休息 15 分钟再排', why: '避免连续疲劳对局' }],
      }],
      positives: [],
      next_session_plan: [{ when: '下一轮排位', do: '固定 3 个熟练英雄积累样本', why: '建立可对比战绩' }],
      priority_matches: [{ match_id: 9100000950, hero: '幻影刺客', why: '8/2/10 胜局样本' }],
      blind_spots: ['当前仅 1 场样本，尚无法做胜负对比。'],
    };
    expect(inspectPlayerDiagnosis(honestDiag, oneWinDossier, 'zh')).toEqual([]);

    // 4. Ask mode allows a prospective advice sentence alongside grounded facts
    const goodAsk: any = await runPlayerCoach({
      complete: vi.fn(async () => ({ text: '你近 1 场天梯取得 1 胜 0 负，阵亡 2 次。建议下一轮排位固定 3 个拿手英雄并每输 2 场休息 15 分钟。' })),
      dossier: oneWinDossier,
      mode: 'ask',
      lang: 'zh',
      question: '接下来怎么排？',
    });
    expect(goodAsk.status).toBe('ok');
    expect(goodAsk.unverified).toEqual([]);
  });

  it('validates parsePlayerCoachBody inputs strictly', () => {
    expect(parsePlayerCoachBody({ scope: 'turbo' }).error).toBe('invalid_scope');
    expect(parsePlayerCoachBody({ scope: 'pve' }).error).toBe('invalid_scope');
    expect(parsePlayerCoachBody({ hero: 'axe_typo' }).error).toBe('invalid_hero');
    expect(parsePlayerCoachBody({ hero: '9999' }).error).toBe('invalid_hero');
    expect(parsePlayerCoachBody({ hero: 'axe' })).toMatchObject({ hero: 'axe' });
    expect(parsePlayerCoachBody({ hero: '44' })).toMatchObject({ hero: 44 });
    expect(parsePlayerCoachBody({ mode: 'ask', question: '' }).error).toBe('question_required');
    expect(parsePlayerCoachBody({ mode: 'diagnosis', scope: 'ranked', lang: 'zh' })).toMatchObject({
      scope: 'ranked',
      mode: 'diagnosis',
      lang: 'zh',
    });
  });
});

describe('HTTP routes: GET /api/agent/players/:id/dossier & POST /api/agent/players/:id/coach (ADR-003 stateless)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'player-coach-http-'));
  let server: any;
  let baseUrl = '';
  const completeSpy = vi.fn(async () => ({
    text: JSON.stringify({
      verdict: '近 2 场天梯 2 连败。',
      patterns: [{
        title: '连败阵亡偏高',
        claim: '近 2 场天梯均落败。',
        evidence: [{ refs: ['player:streak'], match_ids: [9100000501], fact: '当前 2 连败' }],
        actions: [{ when: '连败后', do: '先复盘再排', why: '避免情绪上头' }],
      }],
      positives: [],
      next_session_plan: [{ when: '下一轮', do: '缩减英雄池', why: '提高稳定度' }],
      priority_matches: [{ match_id: 9100000501, hero: '幻影刺客', why: '连败代表局' }],
      blind_spots: ['无视野与语音数据'],
    }),
  }));

  const recentByAccount: Record<number, any> = {
    86745912: {
      account_id: 86745912,
      source: 'opendota',
      matches: [
        makeRecentRow(0, { match_id: 9100000501, won: false }),
        makeRecentRow(1, { match_id: 9100000502, won: false }),
        makeRecentRow(2, { match_id: 9100000503, won: true, game_mode: 23, lobby_type: 0, match_type: 'turbo', ranked: false, is_turbo: true, is_standard_pvp: false }),
      ],
    },
    77777777: {
      account_id: 77777777,
      source: 'opendota',
      matches: [
        makeRecentRow(0, { match_id: 9100000601, won: true, game_mode: 23, lobby_type: 0, match_type: 'turbo', ranked: false, is_turbo: true, is_standard_pvp: false }),
        makeRecentRow(1, { match_id: 9100000602, won: true, game_mode: 22, lobby_type: 4, match_type: 'pve', ranked: false, is_pve: true, is_standard_pvp: false }),
      ],
    },
  };

  beforeAll(async () => {
    const service = createAgentService({
      traces: createFileTraceStore(dir),
      reviewDir: dir,
      complete: completeSpy,
    });
    const app = express();
    app.use(express.json());
    app.use(createAgentRouter({
      service,
      resolveClientIp: () => '127.0.0.1',
      guard: () => ({ ok: true }),
      recent: { get: async (id: number) => recentByAccount[id] ?? { account_id: id, matches: [], source: 'opendota' } },
      byok: () => ({ complete: completeSpy }),
    }));
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves deterministic GET /dossier, rejects invalid scopes with 400, rejects all-Turbo/PVE accounts with 422 without calling LLM, streams SSE diagnosis, and writes ZERO files to disk (ADR-003)', async () => {
    // 1. Invalid scope -> 400
    const badScope = await fetch(`${baseUrl}/api/agent/players/86745912/dossier?scope=turbo`);
    expect(badScope.status).toBe(400);
    expect((await badScope.json()).code).toBe('invalid_scope');

    // 2. Valid GET /dossier -> 200, Cache-Control: no-store, excludes Turbo
    const dosRes = await fetch(`${baseUrl}/api/agent/players/86745912/dossier?scope=ranked`);
    expect(dosRes.status).toBe(200);
    expect(dosRes.headers.get('cache-control')).toBe('no-store');
    const dos = await dosRes.json();
    expect(dos.overview.analyzed_games).toBe(2);
    expect(dos.overview.excluded_non_standard.turbo).toBe(1);
    expect(completeSpy).not.toHaveBeenCalled();

    // 3. Account with ONLY Turbo + PVE -> POST /coach returns HTTP 422 no_standard_matches, zero LLM calls
    const noStdRes = await fetch(`${baseUrl}/api/agent/players/77777777/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'standard', lang: 'zh', mode: 'diagnosis' }),
    });
    expect(noStdRes.status).toBe(422);
    expect((await noStdRes.json()).code).toBe('no_standard_matches');
    expect(completeSpy).not.toHaveBeenCalled();

    // 4. Valid POST /coach -> 200 SSE with step + ready + done
    const coachRes = await fetch(`${baseUrl}/api/agent/players/86745912/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'ranked', lang: 'zh', mode: 'diagnosis' }),
    });
    expect(coachRes.status).toBe(200);
    const sseText = await coachRes.text();
    const frames = sseText
      .split('\n\n')
      .filter((f) => f.startsWith('data: '))
      .map((f) => JSON.parse(f.slice(6)));
    expect(frames.some((f) => f.step?.tool === 'player_dossier')).toBe(true);
    const ready = frames.find((f) => f.status === 'ready');
    expect(ready?.review?.schema).toBe(PLAYER_COACH_SCHEMA);
    expect(ready?.review?.verdict).toContain('2 连败');
    expect(frames[frames.length - 1]).toEqual({ done: true });

    // 5. Valid BYOK header (`X-DeepSeek-Api-Key`) passes header check and streams with `byok: true`; invalid format returns 400 `byok_invalid_key`
    const badByok = await fetch(`${baseUrl}/api/agent/players/86745912/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeepSeek-Api-Key': 'not-a-valid-key' },
      body: JSON.stringify({ scope: 'ranked', lang: 'zh', mode: 'diagnosis' }),
    });
    expect(badByok.status).toBe(400);
    expect((await badByok.json()).code).toBe('byok_invalid_key');

    const fakeByokKey = `sk-${'0'.repeat(24)}`;
    const okByok = await fetch(`${baseUrl}/api/agent/players/86745912/coach`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-DeepSeek-Api-Key': fakeByokKey },
      body: JSON.stringify({ scope: 'ranked', lang: 'zh', mode: 'diagnosis' }),
    });
    expect(okByok.status).toBe(200);
    const byokSse = await okByok.text();
    expect(byokSse).toContain('"byok":true');
    expect(byokSse).toContain('"status":"ready"');

    // 6. ADR-003 zero server-side account PII persistence: reviewDir must still have ZERO files!
    expect(readdirSync(dir)).toEqual([]);
  });
});
