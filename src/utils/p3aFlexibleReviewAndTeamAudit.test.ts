import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

const express = createRequire(import.meta.url)('express');
import { DEEP_REVIEW_PROMPT_VERSION, runDeepReview, verifyReview } from '../../lib/agent/deepReview.js';
import { checkedPart } from '../../lib/agent/chat.js';
import { storyOf } from '../../lib/agent/review/verify.js';
import { nameHeroes } from '../../lib/agent/review/toolkit.js';
import { applyTranslation, extractTranslatable } from '../../lib/agent/review/translate.js';
import {
  TEAM_AUDIT_PROMPT_VERSION,
  TEAM_AUDIT_TOOL_SPECS,
  buildDegradedTeamPhaseDossier,
  runTeamAudit,
} from '../../lib/agent/teamAudit.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { resolveRef } from '../../lib/agent/evidence.js';

const fixtureTrace = JSON.parse(
  gunzipSync(
    readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)),
  ).toString('utf8'),
);

function makeDegradedMatch() {
  const heroIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  return {
    match_id: 9100904020,
    duration: 2100,
    radiant_win: true,
    patch: 58,
    od_data: { has_parsed: true },
    radiant_gold_adv: Array.from({ length: 36 }, (_, m) => m * 250),
    radiant_xp_adv: Array.from({ length: 36 }, (_, m) => m * 200),
    teamfights: [
      {
        start: 1120,
        end: 1150,
        deaths: 4,
        players: heroIds.map((_, i) => ({
          deaths: i >= 5 ? 1 : 0,
          damage: 1200,
          healing: 0,
          gold_delta: i < 5 ? 450 : -300,
          xp_delta: i < 5 ? 500 : -200,
          ability_uses: {},
          item_uses: {},
          killed: {},
        })),
      },
    ],
    objectives: [
      { time: 1320, type: 'CHAT_MESSAGE_ROSHAN_KILL', team: 2 },
    ],
    players: heroIds.map((hero_id, idx) => ({
      player_slot: idx < 5 ? idx : 128 + (idx - 5),
      isRadiant: idx < 5,
      hero_id,
      kills: idx < 5 ? 8 : 3,
      deaths: idx < 5 ? 2 : 7,
      assists: 9,
      net_worth: idx < 5 ? 18500 : 12400,
      hero_damage: 19000,
      tower_damage: 3200,
      gold_t: Array.from({ length: 36 }, (_, m) => m * (idx < 5 ? 520 : 360)),
      lh_t: Array.from({ length: 36 }, (_, m) => m * 5),
      dn_t: Array.from({ length: 36 }, (_, m) => Math.min(m, 12)),
      xp_t: Array.from({ length: 36 }, (_, m) => m * 550),
      purchase_log: [
        { time: 960, key: 'black_king_bar' },
        { time: 1200, key: 'blink' },
      ],
      obs_log: idx === 4 || idx === 9 ? [{ time: 180 }, { time: 600 }] : [],
      sen_log: idx === 4 || idx === 9 ? [{ time: 240 }] : [],
      buyback_log: idx === 5 ? [{ time: 1800 }] : [],
    })),
  };
}

describe('P3-A Half 1: Flexible Deep Review v154 (optional story beats & optional tempo_check)', () => {
  it('accepts a grounded v154 review with causal story beats and 0 tempo_check rows, and translates/localizes story beats', async () => {
    expect(DEEP_REVIEW_PROMPT_VERSION).toBeGreaterThanOrEqual(154);

    let step = 0;
    const complete = vi.fn(async () => {
      step += 1;
      if (step === 1) {
        return {
          toolCalls: [
            { id: 'c1', name: 'ability_audit', args: { hero: 'beastmaster', ability: 'primal_roar' } },
            { id: 'c2', name: 'immunity_windows', args: { hero: 'phantom_assassin' } },
          ],
        };
      }
      return {
        toolCalls: [
          {
            id: 's1',
            name: 'submit_review',
            args: {
              verdict: '这局关键在于 beastmaster 后期没有把咆哮留给幻影刺客的 BKB。',
              story: [
                {
                  clock: '27:27',
                  title: '关键团战交出咆哮',
                  detail: '27:27 你在团战中用咆哮晕住了目标 3.4 秒，但后续面对幻影刺客的 7 次 BKB 窗口缺乏稳定反手。',
                  evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 施放咆哮晕住目标 3.4 秒。' }],
                },
              ],
              highlights: [],
              findings: [
                {
                  title: '把咆哮留给幻影刺客的 BKB',
                  claim: '幻影刺客本局开启了 7 次 BKB，你需要留住无视魔免的控制。',
                  actions: [{ when: '团战幻影刺客开启 BKB 切入时', do: '第一时间交咆哮打断其输出窗口', why: '咆哮无视减益免疫。' }],
                  evidence: [
                    { refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮持续 3.4 秒。' },
                    { refs: ['immunity:phantom_assassin'], fact: '幻影刺客开启了 7 次 BKB。' },
                  ],
                },
              ],
              game_plan: {
                main_reason: 'your_play',
                why: '关键团战的控制分配决定了后期团战走势。',
              },
              blind_spots: ['录像不包含视野与语音信息。'],
            },
          },
        ],
      };
    });

    const out: any = await runDeepReview({ complete, trace: fixtureTrace, hero: 'beastmaster', lang: 'zh' });
    expect(out.status).toBe('ok');
    expect(out.verification).toMatchObject({ repaired: false, dropped: 0, problems: [] });
    expect(out.review.story).toHaveLength(1);
    expect(out.review.story[0]).toMatchObject({
      clock: '27:27',
      title: '关键团战交出咆哮',
    });
    expect(out.review.verdict).toContain('兽王');
    expect(out.review.game_plan.tempo_check).toEqual([]);

    // Localization via nameHeroes & translation round-trip preserve story beats cleanly
    const localized = nameHeroes(out.review, { beastmaster: '兽王' });
    expect(localized.story[0].title).toBe('关键团战交出咆哮');
    const extracted = extractTranslatable(out.review);
    expect(extracted.story).toHaveLength(1);
    const applied = applyTranslation(out.review, {
      verdict: 'The late fights hinged on holding Primal Roar for Phantom Assassin BKB.',
      story: [{ title: 'Midgame Roar timing', detail: 'At 27:27 you stunned for 3.4s.', evidence: ['27:27 Roar stunned for 3.4s.'] }],
      highlights: [],
      findings: [{
        title: 'Hold Roar for PA BKB',
        claim: 'PA used BKB 7 times.',
        actions: [{ when: 'PA pops BKB', do: 'Cast Primal Roar immediately', why: 'Roar pierces BKB.' }],
        evidence: ['27:27 Roar lasted 3.4s.', 'PA used BKB 7 times.'],
      }],
      game_plan: { why: 'Target selection decided late fights.' },
      blind_spots: ['Vision and voice comms are not recorded.'],
    }, 'en');
    expect(applied?.story).toHaveLength(1);
    expect(applied?.story[0].clock).toBe('27:27');
    expect(applied?.story[0].title).toBe('Midgame Roar timing');

    // Follow-up chat context projection (`checkedPart`) preserves verified story beats cleanly
    const projected: any = checkedPart(out.review);
    expect(projected?.story).toHaveLength(1);
    expect(projected?.story[0]).toMatchObject({
      clock: '27:27',
      title: '关键团战交出咆哮',
    });
    expect(projected?.story[0].evidence?.[0]?.fact).toContain('3.4');
  });

  it('strictly rejects hallucinated numbers, fake refs, and vision claims inside story beats', () => {
    const sources = [
      { ref: 'cast:beastmaster:primal_roar:6', clock: '27:27', stun_s: 3.4 },
    ];
    const bad = {
      verdict: '27:27 团战走势。',
      story: [
        {
          clock: '27:27',
          title: '虚构视野与数据',
          detail: '你在 99:59 走进战争迷雾没有视野被击杀 42 次。',
          evidence: [{ refs: ['fight:999'], fact: '99:59 敌方有高台视野。' }],
        },
      ],
      highlights: [],
      findings: [],
      game_plan: { main_reason: 'your_play', why: '27:27 施放咆哮。' },
      blind_spots: [],
    };
    const checked = verifyReview(bad, sources, [], { lang: 'zh', requireStructure: true });
    expect(checked.ok).toBe(false);
    const storyProbs = checked.problems.filter((p) => p.where === 'story' || p.where === 'story_evidence');
    expect(storyProbs.some((p) => p.kind === 'sight')).toBe(true);
    expect(storyProbs.some((p) => p.kind === 'ref' && p.text === 'fight:999')).toBe(true);
    expect(storyProbs.some((p) => p.kind === 'time')).toBe(true);

    // Codex P1 regression: beats beyond MAX_STORY_BEATS (index >= 6) are outside verifyReview's checked range
    // and MUST never slip into shipped output even when earlier beats are dropped.
    const emptyBeat = { title: 'Empty', detail: 'No evidence.', evidence: [] };
    const unverifiedSeventh = {
      clock: '88:88',
      title: 'Unchecked 7th beat',
      detail: 'They walked into fog with no vision and died 999 times.',
      evidence: [{ refs: ['fight:999'], fact: 'Fabricated 88:88 fight.' }],
    };
    const sevenBeats = [emptyBeat, emptyBeat, emptyBeat, emptyBeat, emptyBeat, emptyBeat, unverifiedSeventh];
    const checkedSeven = verifyReview(
      { ...bad, story: sevenBeats },
      sources,
      [],
      { lang: 'en', requireStructure: true },
    );
    expect(storyOf(sevenBeats, checkedSeven.problems, checkedSeven.refs)).toEqual([]);
  });
});

describe('P3-A Half 2: Agentic Team Audit v4 (tool drill-down, SSE stream, degraded OpenDota, BYOK)', () => {
  it('runs optional replay drill-down tools, emits live tool_start events, and accepts drill-down refs in submit_team_audit', async () => {
    expect(TEAM_AUDIT_PROMPT_VERSION).toBe(4);
    expect(TEAM_AUDIT_TOOL_SPECS.map((t) => t.name)).toEqual([
      'inspect_fight',
      'inspect_death',
      'inspect_state',
      'mechanics_lookup',
      'submit_team_audit',
    ]);

    const events: any[] = [];
    const seenToolOutputs: Record<string, any> = {};
    let callIdx = 0;
    const complete = vi.fn(async (req: any) => {
      callIdx += 1;
      if (callIdx === 1) {
        return {
          toolCalls: [
            { id: 't1', name: 'inspect_death', args: { hero: 'undying', index: 1 } },
            { id: 't2', name: 'inspect_fight', args: { fight_index: 1 } },
            { id: 't3', name: 'inspect_state', args: { t: 80, hero: 'undying' } },
            { id: 't4', name: 'mechanics_lookup', args: { source: 'kb', mode: 'rule', query: 'black_king_bar' } },
          ],
          usage: { input: 1200, output: 120, source: 'provider_usage' },
        };
      }
      for (const m of req.messages ?? []) {
        if (m.role === 'tool' && typeof m.content === 'string') {
          try {
            const parsed = JSON.parse(m.content);
            seenToolOutputs[m.tool_call_id] = parsed;
          } catch { /* ignore */ }
        }
      }
      const timelineRef = seenToolOutputs.t2?.ref;
      const stateRef = seenToolOutputs.t3?.ref;
      return {
        toolCalls: [
          {
            id: 'sub1',
            name: 'submit_team_audit',
            args: {
              headline: 'Dire dropped early laning momentum after Undying fell at 1:20.',
              phase_verdicts: [
                {
                  phase: 'laning',
                  phase_summary: 'Undying fell at 1:20 during early lane skirmishing.',
                  team_shared: false,
                  culprits: [
                    {
                      hero: 'undying',
                      tag: 'Early Fountain Trip',
                      roast: 'Undying took an early trip back to fountain at 1:20.',
                      evidence: [
                        { refs: ['death:undying:1'], fact: '1:20 death recorded for undying.' },
                        ...(stateRef ? [{ refs: [stateRef], fact: '1:20 snapshot checked.' }] : []),
                      ],
                    },
                  ],
                  redeemed: [],
                },
                {
                  phase: 'midgame',
                  phase_summary: 'Beastmaster fell at 11:03 in the midgame.',
                  team_shared: true,
                  culprits: [],
                  redeemed: [],
                },
                {
                  phase: 'late_fights',
                  phase_summary: 'Late fights swung against Dire.',
                  team_shared: false,
                  culprits: timelineRef
                    ? [{
                        hero: 'sven',
                        tag: 'Key Fight Moment',
                        roast: 'Dire dropped the fight checked in the timeline.',
                        evidence: [{ refs: [timelineRef], fact: 'Fight timeline checked.' }],
                      }]
                    : [],
                  redeemed: [],
                },
              ],
              reversal_arcs: [],
              blind_spots: ['Replays do not record fog of war or team voice comms.'],
            },
          },
        ],
        usage: { input: 1600, output: 300, source: 'provider_usage' },
      };
    });

    const out = await runTeamAudit({
      complete,
      trace: fixtureTrace,
      side: 'loser',
      lang: 'en',
      tone: 'spicy',
      onEvent: (e) => events.push(e),
    });

    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    expect(events.filter((e) => e.type === 'tool_start').map((e) => e.name)).toEqual([
      'inspect_death',
      'inspect_fight',
      'inspect_state',
      'mechanics_lookup',
    ]);
    expect(out.tool_calls).toHaveLength(4);
    expect(seenToolOutputs.t2?.error).toBeUndefined();
    expect(seenToolOutputs.t2?.ref).toMatch(/^timeline:\d+-\d+$/);
    expect(seenToolOutputs.t3?.error).toBeUndefined();
    expect(seenToolOutputs.t3?.ref).toBe('state:undying:80');
    // Every drill-down ref returned by inspect_fight / inspect_state / inspect_death MUST resolve cleanly in evidence.js!
    expect(resolveRef(fixtureTrace, seenToolOutputs.t2.ref, { hero: out.audit.ref_heroes[seenToolOutputs.t2.ref], lang: 'en' })).not.toBeNull();
    expect(resolveRef(fixtureTrace, seenToolOutputs.t3.ref, { hero: out.audit.ref_heroes[seenToolOutputs.t3.ref], lang: 'en' })).not.toBeNull();
    expect(out.audit.prompt_version).toBe(4);
    expect(out.audit.phases[0].culprits[0].evidence[0].clock).toBe('1:20');
    expect(out.usage?.input).toBe(2800);
  }, 20_000);

  it('builds degraded OpenDota 3-phase Party Recap when Valve .dem expired and excludes 1 Hz tools', async () => {
    const match = makeDegradedMatch();
    const dossierBuilt = buildDegradedTeamPhaseDossier(match, { side: 'loser', lang: 'en' });
    expect('error' in dossierBuilt).toBe(false);
    if ('error' in dossierBuilt) return;
    expect(dossierBuilt.source_mode).toBe('opendota_parsed_only');
    expect(dossierBuilt.side).toBe('dire');
    expect(dossierBuilt.candidateRefs.every((r) => r.startsWith('od:'))).toBe(true);
    // Codex P1 regression: actual degraded toolkit response fields are mapped verbatim (never empty shells).
    const firstHeroKey = dossierBuilt.heroKeys[0];
    const laning: any = dossierBuilt.dossier.phases.laning;
    const midgame: any = dossierBuilt.dossier.phases.midgame;
    expect(laning.by_hero[firstHeroKey].at_5_00).toBeTruthy();
    expect(laning.by_hero[firstHeroKey].at_10_00).toBeTruthy();
    expect(midgame.by_hero[firstHeroKey].ref).toBe(`od:economy:${firstHeroKey}`);
    expect(midgame.by_hero[firstHeroKey].item_ref).toBe(`od:items:${firstHeroKey}`);
    expect(midgame.by_hero[firstHeroKey].phases?.length).toBeGreaterThan(0);
    expect(midgame.by_hero[firstHeroKey].key_items?.some((x: any) => x.item === 'black_king_bar')).toBe(true);
    expect(midgame.fights?.length).toBe(1);
    expect(midgame.roshan_takes?.length).toBe(1);

    // Unknown is not false: blanking objectives & teamfights keeps roshan_takes/fights null + explicit gaps (never []).
    const blankedMatch = { ...match, objectives: undefined, teamfights: undefined };
    const blankedBuilt = buildDegradedTeamPhaseDossier(blankedMatch, { side: 'loser', lang: 'en' });
    expect('error' in blankedBuilt).toBe(false);
    if (!('error' in blankedBuilt)) {
      const blankedMid: any = blankedBuilt.dossier.phases.midgame;
      expect(blankedMid.fights).toBeNull();
      expect(blankedMid.roshan_takes).toBeNull();
      expect(blankedMid.gaps.some((g: any) => g.topic === 'objectives')).toBe(true);
      expect(blankedMid.gaps.some((g: any) => g.topic === 'teamfights')).toBe(true);
    }

    const firstRef = dossierBuilt.candidateRefs[0];
    const firstHero = dossierBuilt.heroKeys[0];
    const seenTools: string[] = [];
    const complete = vi.fn(async (req: any) => {
      for (const t of req.tools ?? []) seenTools.push(t.name);
      return {
        toolCalls: [
          {
            id: 'sub_od',
            name: 'submit_team_audit',
            args: {
              headline: 'Dire fell behind across the midgame fights.',
              phase_verdicts: [
                {
                  phase: 'laning',
                  phase_summary: 'Laning stats stayed close early.',
                  team_shared: true,
                  culprits: [],
                  redeemed: [],
                },
                {
                  phase: 'midgame',
                  phase_summary: 'Dire fell behind in midgame economy.',
                  team_shared: false,
                  culprits: [
                    {
                      hero: firstHero,
                      tag: 'Slow Midgame Pace',
                      roast: 'Economy pace slowed down through the midgame.',
                      evidence: [{ refs: [firstRef], fact: 'Midgame pace trailed in OpenDota parsed stats.' }],
                    },
                  ],
                  redeemed: [],
                },
                {
                  phase: 'late_fights',
                  phase_summary: 'Late game closed out in Radiant favor.',
                  team_shared: true,
                  culprits: [],
                  redeemed: [],
                },
              ],
              reversal_arcs: [],
              blind_spots: [],
            },
          },
        ],
      };
    });

    const out = await runTeamAudit({ complete, trace: null, match, side: 'loser', lang: 'en', tone: 'objective' });
    expect(out.status).toBe('ok');
    if (out.status !== 'ok') return;
    expect(seenTools).toContain('inspect_od_ref');
    expect(seenTools).not.toContain('inspect_fight');
    expect(seenTools).not.toContain('inspect_death');
    expect(seenTools).not.toContain('inspect_state');
    expect(out.audit.source_mode).toBe('opendota_parsed_only');
    expect(out.audit.blind_spots.some((b: string) => /OpenDota|14 days|1 Hz/i.test(b))).toBe(true);
  });

  it('streams SSE steps on POST /api/agent/:matchId/team-audit/stream and isolates stateless BYOK from shared cache', async () => {
    const docsMap = new Map<string, any>();
    const docs = {
      get: vi.fn(async (k: string) => docsMap.get(k) ?? null),
      put: vi.fn(async (k: string, v: any) => { docsMap.set(k, v); }),
      delete: vi.fn(async (k: string) => { docsMap.delete(k); }),
    };

    const makeMockComplete = () => {
      let step = 0;
      return vi.fn(async () => {
        step += 1;
        if (step === 1) {
          return { toolCalls: [{ id: 'd1', name: 'inspect_death', args: { hero: 'undying', index: 1 } }] };
        }
        return {
          toolCalls: [
            {
              id: 's1',
              name: 'submit_team_audit',
              args: {
                headline: 'Dire dropped early tempo after 1:20.',
                phase_verdicts: [
                  {
                    phase: 'laning',
                    phase_summary: 'Undying fell at 1:20.',
                    team_shared: false,
                    culprits: [{ hero: 'undying', tag: 'Early Slip', roast: 'Undying died at 1:20.', evidence: [{ refs: ['death:undying:1'], fact: '1:20 death.' }] }],
                    redeemed: [],
                  },
                  { phase: 'midgame', phase_summary: 'Midgame stayed tough.', team_shared: true, culprits: [], redeemed: [] },
                  { phase: 'late_fights', phase_summary: 'Late fights closed the game.', team_shared: true, culprits: [], redeemed: [] },
                ],
                reversal_arcs: [],
                blind_spots: [],
              },
            },
          ],
        };
      });
    };

    const serverComplete = makeMockComplete();
    const byokComplete = makeMockComplete();
    const service = createAgentService({
      traces: { get: async () => fixtureTrace },
      docs,
      complete: serverComplete,
      model: 'deepseek-chat',
    });

    const app = express();
    app.use(express.json());
    app.use(createAgentRouter({
      service,
      resolveClientIp: () => '127.0.0.1',
      byok: () => ({ complete: byokComplete, webSearch: null }),
    }));

    const server = app.listen(0);
    try {
      const addr = server.address() as any;
      const base = `http://127.0.0.1:${addr.port}`;

      // 1) BYOK SSE stream: emits live step + ready + done, NEVER touches shared server cache (`docs.put`)
      const syntheticByokKey = ['sk', 'unit', '0'.repeat(24)].join('-');
      const byokRes = await fetch(`${base}/api/agent/9100904020/team-audit/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-DeepSeek-Api-Key': syntheticByokKey,
        },
        body: JSON.stringify({ side: 'loser', lang: 'en', tone: 'spicy' }),
      });
      expect(byokRes.status).toBe(200);
      expect(byokRes.headers.get('content-type')).toContain('text/event-stream');
      const byokBody = await byokRes.text();
      const byokFrames = byokBody
        .split('\n\n')
        .filter((f) => f.startsWith('data: '))
        .map((f) => JSON.parse(f.slice(6)));

      expect(byokFrames.some((m) => m.step?.tool === 'inspect_death')).toBe(true);
      expect(byokFrames.some((m) => m.status === 'ready' && m.byok === true && m.audit?.side === 'dire')).toBe(true);
      expect(byokFrames.at(-1)).toEqual({ done: true });
      expect(docs.put).not.toHaveBeenCalled();
      expect(serverComplete).not.toHaveBeenCalled();
      expect(byokComplete).toHaveBeenCalledTimes(2);

      // 2) Server-hosted SSE stream: streams live step + ready + writes shared cache
      const srvRes = await fetch(`${base}/api/agent/9100904020/team-audit/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ side: 'loser', lang: 'en', tone: 'spicy' }),
      });
      expect(srvRes.status).toBe(200);
      const srvBody = await srvRes.text();
      const srvFrames = srvBody
        .split('\n\n')
        .filter((f) => f.startsWith('data: '))
        .map((f) => JSON.parse(f.slice(6)));

      expect(srvFrames.some((m) => m.step?.tool === 'inspect_death')).toBe(true);
      expect(srvFrames.some((m) => m.status === 'ready' && m.cached === false)).toBe(true);
      expect(docs.put).toHaveBeenCalledTimes(1);
    } finally {
      server.close();
    }
  }, 20_000);
});
