import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';
import { runAdvisor } from '../../lib/patch/advisor.js';
import { TEAM_AUDIT_SCHEMA, runTeamAudit } from '../../lib/agent/teamAudit.js';
import { translateReview } from '../../lib/agent/review/translate.js';
import { runDeepReview } from '../../lib/agent/review/run.js';
import { DEGRADED_SOURCE_MODE, degradedHeroes } from '../../lib/agent/matchJsonAdapter.js';
import { runChat } from '../../lib/agent/chat.js';
import { summarizePlayerTrends } from '../../lib/agent/playerTrends.js';
import { summarizePlayerHistory } from '../../lib/agent/playerHistory.js';
import { extractFailedCardRefs } from '../../lib/agent/review/compactRepair.js';
import { parseRunArgs, resolveEvalExperimentFlags } from '../../lib/agent/evalRun.js';
import {
  FEEDBACK_SCHEMA,
  REVIEW_FLAG_SCHEMA,
  feedbackKey,
  mergeReviewFlag,
  parseFeedback,
  reviewFlagKey,
} from '../../lib/agent/feedback.js';
import { DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/review/schema.js';
import { createAgentService } from '../../lib/agent/service.js';
import { parseFlywheelArgs, runFeedbackFlywheel } from '../../scripts/feedback-flywheel.mjs';
import { runFeedbackToRubric } from '../../scripts/feedback-to-rubric.mjs';

const trace9100904020 = linkHeroNames(JSON.parse(
  gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString(),
));
const match9100904020 = JSON.parse(
  readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'),
);
const degradedMatch9035042364 = JSON.parse(
  readFileSync(new URL('../fixtures/match9035042364.parsed.json', import.meta.url), 'utf8'),
);

describe('Phase C / PR-C4: Full-Surface Deterministic Offline Eval Suite ($0 LLM cost)', () => {
  it('Surface 1 (patch/advisor): verifies tool-backed numbers, strips forged URLs/sight claims, and translates verdict keys', async () => {
    let step = 0;
    const complete = async () => {
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'a1', name: 'hero_patch', args: { hero: 'antimage' } }],
          usage: { input: 120, output: 30 },
        };
      }
      if (step === 2) {
        return {
          text: 'Anti-Mage is "about_the_same" in public matches. See https://evil.example/patch for 9999 secret wins.',
          toolCalls: [],
          usage: { input: 200, output: 45 },
        };
      }
      return {
        text: 'Anti-Mage public win rate stayed about_the_same since patch release across public matches.',
        toolCalls: [],
        usage: { input: 240, output: 40 },
      };
    };

    const res: any = await runAdvisor({
      complete,
      lang: 'en',
      question: 'How is Anti-Mage doing this patch?',
    });
    expect(res.status).toBe('ok');
    expect(res.text).not.toContain('https://evil.example');
    expect(res.text).not.toContain('9999');
    expect(res.text).toContain('about the same');
    expect(res.unverified).toEqual([]);
    expect(res.tool_calls.map((t: any) => t.name)).toEqual(['hero_patch']);
    expect(res.usage?.input).toBeGreaterThanOrEqual(560);
  });

  it('Surface 2 (teamAudit): repairs an unverified clock + harsh tone draft into a verified 3-phase party recap', async () => {
    let calls = 0;
    const goodVerdict = {
      headline: 'Dire three-phase party recap',
      phase_verdicts: [
        {
          phase: 'laning',
          phase_summary: 'Early bot skirmishes set Dire behind in the opening phase.',
          team_shared: true,
          culprits: [],
          redeemed: [],
        },
        {
          phase: 'midgame',
          phase_summary: 'Midgame teamfights swung map control against Dire.',
          team_shared: true,
          culprits: [],
          redeemed: [],
        },
        {
          phase: 'late_fights',
          phase_summary: 'Late-game engagements sealed the match for Radiant.',
          team_shared: true,
          culprits: [],
          redeemed: [],
        },
      ],
      reversal_arcs: [],
      blind_spots: [
        'The replay does not record fog of war or who could see whom.',
      ],
    };
    const complete = async () => {
      calls += 1;
      if (calls === 1) {
        // First draft violates both factual clock check (77:77) and tone guardrail ("trash").
        return {
          text: JSON.stringify({
            ...goodVerdict,
            headline: 'Dire played like trash at 77:59 and threw.',
          }),
          usage: { input: 300, output: 120 },
        };
      }
      return {
        text: JSON.stringify(goodVerdict),
        usage: { input: 350, output: 110 },
      };
    };

    const res: any = await runTeamAudit({
      complete,
      trace: trace9100904020,
      match: match9100904020,
      side: 'dire',
      lang: 'en',
      tone: 'spicy',
    });
    expect(res.status).toBe('ok');
    expect(calls).toBe(2);
    expect(res.audit.schema).toBe(TEAM_AUDIT_SCHEMA);
    expect(res.audit.side).toBe('dire');
    expect(res.audit.phases).toHaveLength(3);
    expect(res.verification.repaired).toBe(true);
    expect(res.audit.headline).not.toContain('trash');
  });

  it('Surface 3 (translateReview): preserves clocks/numbers across zh/ru/es and rejects drifted numbers or vision leaks', async () => {
    const baseReview = {
      schema: 'dota2.ai/deep-review@1',
      match_id: 9100904020,
      hero: 'beastmaster',
      lang: 'en',
      verdict: 'Your midgame execution at 27:27 decided the game.',
      highlights: [],
      findings: [
        {
          title: 'Key Roar at 27:27',
          claim: 'At 27:27 you died 1 time before BKB.',
          evidence: [{ refs: ['death:beastmaster:1'], fact: '27:27 first death in the fight.' }],
          fix: 'Hold Primal Roar for the carry.',
        },
      ],
      chapters: [
        {
          topic: 'midgame',
          title: 'Midgame fights',
          analysis: 'One pivotal engagement at 27:27 shifted momentum.',
          evidence: [{ refs: ['death:beastmaster:1'], fact: '27:27 fight turning point.' }],
        },
      ],
      game_plan: {
        main_reason: 'your_play',
        why: 'Midgame target priority at 27:27 mattered most.',
        evidence: [{ refs: ['death:beastmaster:1'], fact: '27:27 engagement.' }],
      },
      blind_spots: ['Fog of war and voice chat are not in the replay.'],
    };

    const goodTranslation = {
      zh: {
        verdict: '27:27 的中期执行决定了本局走向。',
        highlights: [],
        findings: [{
          title: '27:27 的关键咆哮',
          claim: '27:27 你阵亡了 1 次。',
          evidence: ['27:27 团战首次阵亡。'],
          fix: '留好原始咆哮针对核心。',
        }],
        chapters: [{
          topic: 'midgame',
          title: '中期团战',
          analysis: '27:27 的关键团战改变了局势。',
          evidence: ['27:27 团战转折点。'],
        }],
        game_plan: {
          why: '27:27 的中期目标选择最为关键。',
          evidence: ['27:27 关键交火。'],
        },
        blind_spots: ['录像不包含战争迷雾与队内语音。'],
      },
      ru: {
        // Tampered clock 28:28 (drifted from 27:27) -> MUST be rejected!
        verdict: 'Твой мидгейм на 28:28 решил исход матча.',
        highlights: [],
        findings: [{
          title: 'Ключевой Roar на 28:28',
          claim: 'На 28:28 ты умер 1 раз.',
          evidence: ['28:28 первая смерть в драке.'],
          fix: 'Сохраняй Primal Roar на вражеского керри.',
        }],
        chapters: [{
          topic: 'midgame',
          title: 'Драки в мидгейме',
          analysis: 'Ключевая драка на 28:28 изменила темп.',
          evidence: ['28:28 переломная драка.'],
        }],
        game_plan: {
          why: 'Приоритет целей на 28:28 решил игру.',
          evidence: ['28:28 столкновение.'],
        },
        blind_spots: ['Туман войны и голосовой чат отсутствуют в реплее.'],
      },
      es: {
        verdict: 'Tu ejecución en el juego medio al 27:27 decidió la partida.',
        highlights: [],
        findings: [{
          title: 'Roar clave al 27:27',
          claim: 'Al 27:27 moriste 1 vez.',
          evidence: ['27:27 primera muerte en la pelea.'],
          fix: 'Guarda Primal Roar para el carry rival.',
        }],
        chapters: [{
          topic: 'midgame',
          title: 'Peleas de juego medio',
          analysis: 'Una pelea clave al 27:27 cambió el impulso.',
          evidence: ['27:27 punto de inflexión.'],
        }],
        game_plan: {
          why: 'La prioridad de objetivos al 27:27 fue decisiva.',
          evidence: ['27:27 enfrentamiento.'],
        },
        blind_spots: ['La niebla de guerra y el chat de voz no están en la repetición.'],
      },
    };

    const out: any = await translateReview({
      complete: async () => ({ text: JSON.stringify(goodTranslation), usage: { input: 200, output: 180 } }),
      review: baseReview,
      sourceLang: 'en',
      targetLangs: ['zh', 'ru', 'es'],
      trace: trace9100904020,
    });
    expect(out.reviews.zh).toBeTruthy();
    expect(out.reviews.es).toBeTruthy();
    // Drifted clock 28:28 in Russian MUST be rejected instead of shipping wrong facts!
    expect(out.reviews.ru).toBeUndefined();
    expect(out.reviews.zh.findings[0].evidence[0].refs).toEqual(['death:beastmaster:1']);
    expect(out.reviews.es.findings[0].evidence[0].refs).toEqual(['death:beastmaster:1']);
  });

  it('Surface 4 (Degraded OpenDota mode): enforces opendota_parsed_only, od:* refs, and mandatory blind spots', async () => {
    const hero = degradedHeroes(degradedMatch9035042364)[0].hero;
    let step = 0;
    const complete = async () => {
      step += 1;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [
            { id: 'd1', name: 'lane_report', args: { hero } },
            { id: 'd2', name: 'economy_and_tempo', args: { hero } },
          ],
          usage: { input: 120, output: 30 },
        };
      }
      return {
        text: '',
        toolCalls: [{
          id: 'sub1',
          name: 'submit_review',
          args: {
            verdict: 'OpenDota parsed summary points to early lane economy pressure.',
            highlights: [],
            findings: [{
              title: 'Early lane pace',
              claim: 'Early lane economy stayed behind target pace.',
              evidence: [{ refs: [`od:lane:${hero}`], fact: 'OpenDota lane summary reflects the early deficit.' }],
              actions: [{ when: 'Early laning phase', do: 'Stabilize lane creep score before rotating.', why: 'Keep item timings on pace.' }],
            }],
            game_plan: {
              main_reason: 'your_play',
              why: 'Early lane consistency sets up midgame timings.',
              evidence: [{ refs: [`od:lane:${hero}`], fact: 'Lane summary.' }],
              tempo_check: [
                { phase: 'early', should: 'Stabilize lane economy.', actual: 'Lane economy was contested.', evidence: [{ refs: [`od:lane:${hero}`], fact: 'Lane summary.' }] },
                { phase: 'mid', should: 'Hit midgame timings.', actual: 'Item timings followed lane pace.', evidence: [{ refs: [`od:economy:${hero}`], fact: 'Economy summary.' }] },
              ],
            },
            blind_spots: [],
          },
        }],
        usage: { input: 200, output: 120 },
      };
    };

    const res: any = await runDeepReview({
      complete,
      degradedMatch: degradedMatch9035042364,
      hero,
      lang: 'en',
      translate: false,
    });
    expect(res.status).toBe('ok');
    expect(res.source_mode).toBe(DEGRADED_SOURCE_MODE);
    expect(res.review.source_mode).toBe(DEGRADED_SOURCE_MODE);
    expect(res.review.blind_spots.length).toBeGreaterThan(0);
    expect(res.review.findings[0].evidence[0].refs[0]).toMatch(/^od:/);
  });

  it('Surface 5 (Multi-turn Chat HMAC replay): Turn 2 passes via signed manifest and rejects tampered manifest', async () => {
    const manifestSecret = 'eval-test-secret-for-chat-hmac';
    let turn1Step = 0;
    const t1: any = await runChat({
      complete: async () => {
        turn1Step += 1;
        if (turn1Step === 1) {
          return { text: '', toolCalls: [{ id: 'c1', name: 'death_context', args: { hero: 'beastmaster' } }] };
        }
        return { text: 'At 0:47 Phantom Assassin dealt 201 attack damage during your first death.' };
      },
      trace: trace9100904020,
      hero: 'beastmaster',
      lang: 'en',
      question: 'How did my first death happen?',
      manifestSecret,
    });
    expect(t1.status).toBe('ok');
    expect(t1.unverified).toEqual([]);
    expect(typeof t1.turn_manifest).toBe('string');
    expect(t1.turn_manifest.length).toBeGreaterThan(20);

    // Turn 2 repeats the tool-only fact (0:47, 201 damage) without calling any tool — verified via HMAC manifest replay!
    const t2Valid: any = await runChat({
      complete: async () => ({ text: 'As noted earlier, at 0:47 Phantom Assassin hit you for 201 damage.' }),
      trace: trace9100904020,
      hero: 'beastmaster',
      lang: 'en',
      question: 'Remind me of that first death damage.',
      history: [{ q: 'How did my first death happen?', a: t1.text, turn_manifest: t1.turn_manifest }],
      manifestSecret,
    });
    expect(t2Valid.status).toBe('ok');
    expect(t2Valid.unverified).toEqual([]);

    // Tampered manifest signature MUST fail closed!
    const tampered = `${t1.turn_manifest.slice(0, -1)}${t1.turn_manifest.endsWith('a') ? 'b' : 'a'}`;
    const t2Tampered: any = await runChat({
      complete: async () => ({ text: 'As noted earlier, at 0:47 Phantom Assassin hit you for 201 damage.' }),
      trace: trace9100904020,
      hero: 'beastmaster',
      lang: 'en',
      question: 'Remind me of that first death damage.',
      history: [{ q: 'How did my first death happen?', a: t1.text, turn_manifest: tampered }],
      manifestSecret,
    });
    expect(t2Tampered.unverified.some((u: any) => u.text === '201' || u.text === '0:47')).toBe(true);
  });

  it('Surface 6 (Russian lang=ru review): rejects non-Russian draft and verifies repaired Cyrillic review', async () => {
    let step = 0;
    const complete = async () => {
      step += 1;
      if (step === 1) {
        return { text: '', toolCalls: [{ id: 'r1', name: 'death_context', args: { hero: 'beastmaster' } }] };
      }
      if (step === 2) {
        // Draft 1 violates Russian language lock (plain English) + fake death count 99.
        return {
          text: '',
          toolCalls: [{
            id: 'r2',
            name: 'submit_review',
            args: {
              verdict: 'You died 99 times in English.',
              highlights: [],
              findings: [{
                title: 'Too many deaths',
                claim: 'You died 99 times.',
                evidence: [{ refs: ['deaths:beastmaster'], fact: '99 deaths.' }],
                actions: [{ when: 'In fights', do: 'Play safer.', why: 'Avoid deaths.' }],
              }],
              game_plan: {
                main_reason: 'your_play',
                why: 'Positioning.',
                evidence: [{ refs: ['deaths:beastmaster'], fact: 'Deaths.' }],
                tempo_check: [
                  { phase: 'early', should: 'Lane safely.', actual: 'Rough lane.', evidence: [{ refs: ['deaths:beastmaster'], fact: 'Deaths.' }] },
                  { phase: 'mid', should: 'Group with team.', actual: 'Midgame fights.', evidence: [{ refs: ['deaths:beastmaster'], fact: 'Deaths.' }] },
                ],
              },
              blind_spots: [],
            },
          }],
        };
      }
      return {
        text: '',
        toolCalls: [{
          id: 'r3',
          name: 'submit_review',
          args: {
            verdict: 'Позиционирование Beastmaster в драках определило темп матча.',
            highlights: [],
            findings: [{
              title: 'Смерти Beastmaster в драках',
              claim: 'За матч у Beastmaster было 9 смертей.',
              evidence: [{ refs: ['deaths:beastmaster'], fact: 'Всего 9 смертей за матч.' }],
              actions: [{ when: 'В командных драках против вражеского керри', do: 'Дожидайся BKB у вражеского керри перед использованием Primal Roar.', why: 'Пробивает невосприимчивость к эффектам.' }],
            }],
            game_plan: {
              main_reason: 'your_play',
              why: 'Более дисциплинированное позиционирование в драках снизило бы количество смертей.',
              evidence: [{ refs: ['deaths:beastmaster'], fact: 'Всего 9 смертей.' }],
              tempo_check: [
                { phase: 'early', should: 'Удержать темп на линии.', actual: 'Начальный этап прошёл в разменах.', evidence: [{ refs: ['deaths:beastmaster'], fact: 'Сводка смертей.' }] },
                { phase: 'mid', should: 'Сократить число смертей в драках.', actual: 'В мидгейме ключевыми стали командные драки.', evidence: [{ refs: ['deaths:beastmaster'], fact: 'Всего 9 смертей.' }] },
              ],
            },
            blind_spots: ['Туман войны и голосовой чат отсутствуют в реплее.'],
          },
        }],
      };
    };

    const res: any = await runDeepReview({
      complete,
      trace: trace9100904020,
      match: match9100904020,
      hero: 'beastmaster',
      lang: 'ru',
      translate: false,
    });
    expect(res.status).toBe('ok');
    expect(res.review.lang).toBe('ru');
    expect(res.verification.repaired).toBe(true);
    expect(res.review.verdict).toMatch(/[А-Яа-яЁё]/);
  });

  it('Surface 7 (playerTrends + playerHistory context reviews): isolates cross-match context and rejects history:* evidence refs', async () => {
    const trends = summarizePlayerTrends([
      { match_id: 8001, hero: 'beastmaster', trace: trace9100904020, match: match9100904020, start_time: 1700000100 },
      { match_id: 8002, hero: 'beastmaster', trace: trace9100904020, match: match9100904020, start_time: 1700000200 },
      { match_id: 8003, hero: 'beastmaster', trace: trace9100904020, match: match9100904020, start_time: 1700000300 },
    ]);
    const history = summarizePlayerHistory([
      { match_id: 8001, hero: 'axe', role_group: 'core', played_at: 100, won: true, metrics: { deaths_total: 4, lh_10m: 52 } },
      { match_id: 8002, hero: 'mars', role_group: 'core', played_at: 200, won: false, metrics: { deaths_total: 7, lh_10m: 48 } },
    ], { accountId: '123456' });

    const seenPrompts: string[] = [];
    let step = 0;
    const complete = async (req: any) => {
      seenPrompts.push(JSON.stringify(req.messages));
      step += 1;
      if (step === 1) {
        return { text: '', toolCalls: [{ id: 't1', name: 'death_context', args: { hero: 'beastmaster' } }] };
      }
      if (step === 2) {
        // Attempt to cite `history:8001:deaths_total` inside current-match evidence -> MUST be rejected by Wall #2!
        return {
          text: '',
          toolCalls: [{
            id: 't2',
            name: 'submit_review',
            args: {
              verdict: 'Midgame positioning decided the game.',
              highlights: [],
              findings: [{
                title: 'Midgame deaths',
                claim: 'You died 9 times in this match.',
                evidence: [{ refs: ['history:8001:deaths_total'], fact: '9 deaths.' }],
                actions: [{ when: 'Before fights start', do: 'Stay behind initiation.', why: 'Avoid dying first.' }],
              }],
              game_plan: {
                main_reason: 'your_play',
                why: 'Fight positioning.',
                evidence: [{ refs: ['deaths:beastmaster'], fact: '9 deaths.' }],
                tempo_check: [
                  { phase: 'early', should: 'Hold lane.', actual: 'Lane contested.', evidence: [{ refs: ['deaths:beastmaster'], fact: '9 deaths.' }] },
                  { phase: 'mid', should: 'Position carefully.', actual: 'Midgame fights.', evidence: [{ refs: ['deaths:beastmaster'], fact: '9 deaths.' }] },
                ],
              },
              blind_spots: [],
            },
          }],
        };
      }
      return {
        text: '',
        toolCalls: [{
          id: 't3',
          name: 'submit_review',
          args: {
            verdict: 'Midgame positioning decided the game.',
            highlights: [],
            findings: [{
              title: 'Midgame deaths',
              claim: 'You died 9 times in this match.',
              evidence: [{ refs: ['deaths:beastmaster'], fact: '9 total deaths.' }],
              actions: [{ when: 'Before fights start', do: 'Stay behind initiation.', why: 'Avoid dying first.' }],
            }],
            game_plan: {
              main_reason: 'your_play',
              why: 'Fight positioning.',
              evidence: [{ refs: ['deaths:beastmaster'], fact: '9 total deaths.' }],
              tempo_check: [
                { phase: 'early', should: 'Hold lane.', actual: 'Lane contested.', evidence: [{ refs: ['deaths:beastmaster'], fact: '9 total deaths.' }] },
                { phase: 'mid', should: 'Position carefully.', actual: 'Midgame fights.', evidence: [{ refs: ['deaths:beastmaster'], fact: '9 total deaths.' }] },
              ],
            },
            blind_spots: [],
          },
        }],
      };
    };

    const res: any = await runDeepReview({
      complete,
      trace: trace9100904020,
      match: match9100904020,
      hero: 'beastmaster',
      lang: 'en',
      playerTrends: trends,
      playerHistory: history,
      translate: false,
    });
    expect(res.status).toBe('ok');
    expect(res.verification.repaired).toBe(true);
    expect(seenPrompts[0]).toContain('CROSS_MATCH_LOCAL_HISTORY');
    expect(seenPrompts[0]).toContain('history:8001:deaths_total');
    expect(res.review.findings[0].evidence[0].refs).toEqual(['deaths:beastmaster']);
  });
});

describe('Phase C / PR-C4: Deferred Codex P2 fixes, Unified Feedback Flywheel, and Live Factual-Error Flagging', () => {
  it('Deferred P2 (PRRT_kwDORFnYps7AKx6r): extractFailedCardRefs pulls cited refs for finding_evidence slot errors', () => {
    const review = {
      findings: [
        {
          title: 'Card 0',
          evidence: [{ refs: ['death:beastmaster:1', 'fight:11'], fact: 'Bad slot {{missing}}' }],
        },
      ],
    };
    const refs = extractFailedCardRefs(review, [
      { where: 'finding_evidence', index: 0, item: 0, kind: 'slot', text: 'slot missing' },
    ]);
    expect(refs).toEqual(['death:beastmaster:1', 'fight:11']);
  });

  it('Deferred P2s (PRRT_kwDORFnYps7AInFu & PRRT_kwDORFnYps7AKx6p): resolveEvalExperimentFlags honors env fallbacks without breaking parseRunArgs', () => {
    const parsed = parseRunArgs(['--traces', 't', '--out', 'o'])!;
    expect(parsed.compactRepair).toBe(false);
    expect(parsed.structuredSlots).toBe(false);

    expect(resolveEvalExperimentFlags(parsed, {})).toEqual({ compactRepair: false, structuredSlots: false });
    expect(resolveEvalExperimentFlags(parsed, { AGENT_COMPACT_REPAIR: '1', AGENT_STRUCTURED_SLOTS: '1' })).toEqual({
      compactRepair: true,
      structuredSlots: true,
    });
    expect(resolveEvalExperimentFlags({ compactRepair: true, structuredSlots: false }, { AGENT_COMPACT_REPAIR: '0', AGENT_STRUCTURED_SLOTS: 'true' })).toEqual({
      compactRepair: true,
      structuredSlots: true,
    });
  });

  it('Live factual-error feedback flags stored reviews (zero PII, idempotent, retractable, ignores internal) and surfaces on service.status()', async () => {
    const docsMap = new Map<string, any>();
    const fbMap = new Map<string, any>();
    const docs = {
      get: async (k: string) => docsMap.get(k) ?? null,
      put: async (k: string, v: any) => { docsMap.set(k, JSON.parse(JSON.stringify(v))); },
    };
    const fbStore = {
      get: async (k: string) => fbMap.get(k) ?? null,
      put: async (k: string, v: any) => { fbMap.set(k, JSON.parse(JSON.stringify(v))); },
    };
    const reviewKey = `9100904020.beastmaster.zh.p${DEEP_REVIEW_PROMPT_VERSION}`;
    const storedReview = {
      schema: 'dota2.ai/deep-review@1',
      match_id: 9100904020,
      hero: 'beastmaster',
      lang: 'zh',
      verdict: '测试结论。',
      findings: [
        { title: '27:27 咆哮目标选择', claim: '27:27 咆哮给了错误目标。', evidence: [{ refs: ['fight:11'], fact: '27:27 团战。' }], fix: '留给核。' },
      ],
      chapters: [],
      blind_spots: [],
    };
    docsMap.set(`${reviewKey}.review.json`, {
      review: storedReview,
      verification: { repaired: false, dropped: 0 },
      model: 'mock',
    });

    const service = createAgentService({
      traces: { get: async () => ({ heroes: [{ key: 'beastmaster' }] }) },
      complete: async () => ({}),
      model: 'mock',
      docs,
      feedback: fbStore,
      now: () => Date.UTC(2026, 11, 5, 20, 0, 0),
    });

    // Baseline unflagged status does NOT add factual_error_flagged.
    const st0: any = await service.status('9100904020', 'beastmaster', 'zh');
    expect(st0.status).toBe('ready');
    expect(st0.factual_error_flagged).toBeUndefined();

    // Internal wrong:fact feedback MUST NOT flag the stored review.
    const fbInternal = parseFeedback({
      version: DEEP_REVIEW_PROMPT_VERSION,
      finding: 0,
      title: '27:27 咆哮目标选择',
      rating: 'wrong',
      reason: 'fact',
      id: 'internal123456',
    })!;
    expect(await service.feedback('9100904020', 'beastmaster', 'zh', { internal: true, value: fbInternal })).toEqual({ status: 'ok' });
    expect(await service.reviewFlag('9100904020', 'beastmaster', 'zh')).toBeNull();

    // Real reader wrong:fact flags the stored review with zero PII (no raw comment persisted in flag sidecar!).
    const reader1 = parseFeedback({
      version: DEEP_REVIEW_PROMPT_VERSION,
      finding: 0,
      title: '27:27 咆哮目标选择',
      rating: 'wrong',
      reason: 'fact',
      comment: 'My steam email is private@example.com — time was 27:30',
      id: 'reader1token99',
    })!;
    expect(await service.feedback('9100904020', 'beastmaster', 'zh', { value: reader1 })).toEqual({ status: 'ok' });
    // Duplicate submission by same reader token is idempotent (still count=1).
    expect(await service.feedback('9100904020', 'beastmaster', 'zh', { value: reader1 })).toEqual({ status: 'ok' });

    const flag1: any = await service.reviewFlag('9100904020', 'beastmaster', 'zh');
    expect(flag1).toMatchObject({
      schema: REVIEW_FLAG_SCHEMA,
      match_id: 9100904020,
      hero: 'beastmaster',
      needs_recheck: true,
      wrong_fact_count: 1,
      finding_indices: [0],
      finding_titles: ['27:27 咆哮目标选择'],
      refs: ['fight:11'],
    });
    expect(JSON.stringify(flag1)).not.toContain('private@example.com');
    expect(docsMap.has(reviewFlagKey(reviewKey))).toBe(true);

    const stFlagged: any = await service.status('9100904020', 'beastmaster', 'zh');
    expect(stFlagged.factual_error_flagged).toBe(true);
    expect(stFlagged.factual_error_flags_count).toBe(1);

    // Reader 1 changes mind to `right` -> retracts flag cleanly!
    const retracted = parseFeedback({
      version: DEEP_REVIEW_PROMPT_VERSION,
      finding: 0,
      title: '27:27 咆哮目标选择',
      rating: 'right',
      reason: null,
      id: 'reader1token99',
    })!;
    expect(await service.feedback('9100904020', 'beastmaster', 'zh', { value: retracted })).toEqual({ status: 'ok' });
    const flagCleared: any = await service.reviewFlag('9100904020', 'beastmaster', 'zh');
    expect(flagCleared.needs_recheck).toBe(false);
    expect(flagCleared.wrong_fact_count).toBe(0);
    const stCleared: any = await service.status('9100904020', 'beastmaster', 'zh');
    expect(stCleared.factual_error_flagged).toBeUndefined();
    expect(mergeReviewFlag(null, { schema: FEEDBACK_SCHEMA, internal: true }, 'reader1token99')).toBeNull();
  });

  it('Consolidated feedback-flywheel.mjs + wrapper feedback-to-rubric.mjs handle --include-internal, live review flags, and approved-rubric protection', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pr-c4-flywheel-'));
    const fbDir = join(root, 'feedback');
    const revDir = join(root, 'reviews');
    const outDir = join(root, 'rubrics');
    try {
      const { mkdirSync } = await import('node:fs');
      mkdirSync(fbDir, { recursive: true });
      mkdirSync(revDir, { recursive: true });
      mkdirSync(outDir, { recursive: true });

      const fbRecord = {
        schema: FEEDBACK_SCHEMA,
        at: '2026-12-05T19:00:00Z',
        match_id: 9601,
        hero: 'axe',
        lang: 'zh',
        prompt_version: 147,
        internal: true,
        finding: { index: 0, of: 1, title: 'Internal QA fact bug', refs: ['fight:2'] },
        rating: 'wrong',
        reason: 'fact',
      };
      const liveFlag = {
        schema: REVIEW_FLAG_SCHEMA,
        match_id: 9602,
        hero: 'lina',
        lang: 'en',
        prompt_version: 147,
        needs_recheck: true,
        wrong_fact_count: 2,
        finding_indices: [0],
        finding_titles: ['Wrong stun timing'],
        refs: ['death:lina:2'],
        latest_flagged_at: '2026-12-05T19:30:00Z',
      };
      writeFileSync(join(fbDir, feedbackKey('9601.axe.zh.p147', { finding: 0, id: 'internal0001' })), JSON.stringify(fbRecord));
      writeFileSync(join(revDir, '9602.lina.en.p147.flagged.json'), JSON.stringify(liveFlag));

      const parsed = parseFlywheelArgs([fbDir, '--reviews', revDir, '--out', outDir, '--include-internal', '--dry-run']);
      expect(parsed?.includeInternal).toBe(true);

      // Default excludes internal, still surfaces live flagged stored reviews in triage report.
      const resDefault = await runFeedbackFlywheel({ dir: fbDir, reviewsDir: revDir, out: outDir, dryRun: true });
      expect(resDefault.internal_excluded).toBe(1);
      expect(resDefault.flagged_reviews).toBe(1);
      expect(resDefault.report.totals.flagged_reviews_needing_recheck).toBe(1);
      expect(resDefault.markdown).toContain('Live Flagged Stored Reviews Needing Recheck');
      expect(resDefault.markdown).toContain('9602.lina');

    // With --include-internal, thin wrapper feedback-to-rubric delegates cleanly to flywheel.
      const resCompat = await runFeedbackToRubric({ dir: fbDir, out: outDir, includeInternal: true, dryRun: true });
      expect(resCompat.internal_excluded).toBe(0);
      expect(resCompat.written).toEqual(['9601.axe.json']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('Preserves unresolved overflow reports past 50 entries (Unknown != false) and prevents stale cross-instance wrong:fact from overriding a newer retraction', async () => {
    // 1. 51 distinct wrong:fact reports, then retract the newest 50 -> oldest overflow report stays active!
    let flag: any = null;
    for (let i = 1; i <= 51; i += 1) {
      const id = `reporttok${String(i).padStart(4, '0')}`;
      flag = mergeReviewFlag(flag, {
        schema: FEEDBACK_SCHEMA,
        at: new Date(Date.UTC(2026, 11, 5, 10, 0, i)).toISOString(),
        match_id: 9100904020,
        hero: 'beastmaster',
        lang: 'zh',
        prompt_version: DEEP_REVIEW_PROMPT_VERSION,
        internal: false,
        finding: { index: 0, of: 1, title: 'Finding 0', refs: ['fight:11'] },
        rating: 'wrong',
        reason: 'fact',
      }, id);
    }
    expect(flag.wrong_fact_count).toBe(51);
    expect(flag.overflow_count).toBe(1);
    expect(flag.overflow_truncated).toBe(true);
    expect(flag.needs_recheck).toBe(true);

    // Retract the newest 50 retained reports (2..51): report #1 is still unresolved in overflow!
    for (let i = 2; i <= 51; i += 1) {
      const id = `reporttok${String(i).padStart(4, '0')}`;
      flag = mergeReviewFlag(flag, {
        schema: FEEDBACK_SCHEMA,
        at: new Date(Date.UTC(2026, 11, 5, 11, 0, i)).toISOString(),
        match_id: 9100904020,
        hero: 'beastmaster',
        lang: 'zh',
        prompt_version: DEEP_REVIEW_PROMPT_VERSION,
        internal: false,
        finding: { index: 0, of: 1, title: 'Finding 0', refs: ['fight:11'] },
        rating: 'right',
        reason: null,
      }, id);
    }
    expect(Object.keys(flag.reports)).toHaveLength(0);
    expect(flag.overflow_count).toBe(1);
    expect(flag.wrong_fact_count).toBe(1);
    expect(flag.needs_recheck).toBe(true);

    // 2. Cross-instance race: Instance A saves wrong:fact (T1) and pauses before sidecar write;
    //    Instance B saves right (T2 > T1) and sees no sidecar; then Instance A resumes.
    //    Store-load barrier reconciles against persisted feedback -> needs_recheck MUST be false!
    const sharedDocs = new Map<string, { value: any; gen: number }>();
    const sharedFb = new Map<string, any>();
    const reviewKey = `9100904020.beastmaster.zh.p${DEEP_REVIEW_PROMPT_VERSION}`;
    sharedDocs.set(`${reviewKey}.review.json`, {
      value: {
        review: {
          schema: 'dota2.ai/deep-review@1',
          match_id: 9100904020,
          hero: 'beastmaster',
          lang: 'zh',
          verdict: '测试。',
          findings: [{ title: '咆哮时机', claim: '27:27', evidence: [{ refs: ['fight:11'], fact: '27:27' }], fix: '留大' }],
          chapters: [],
          blind_spots: [],
        },
        verification: { repaired: false, dropped: 0 },
        model: 'mock',
      },
      gen: 1,
    });

    let releasePauseA!: () => void;
    const pausedAtSidecarWriteA = new Promise<void>((r) => { releasePauseA = r; });
    let hitPauseA!: () => void;
    const reachedSidecarWriteA = new Promise<void>((r) => { hitPauseA = r; });
    let pausedOnce = false;

    const makeSharedDocs = (pauseFirstFlagPut: boolean) => ({
      get: async (k: string) => {
        const e = sharedDocs.get(k);
        return e ? JSON.parse(JSON.stringify(e.value)) : null;
      },
      put: async (k: string, v: any) => {
        const cur = sharedDocs.get(k);
        sharedDocs.set(k, { value: JSON.parse(JSON.stringify(v)), gen: (cur?.gen ?? 0) + 1 });
      },
      getWithMeta: async (k: string) => {
        const e = sharedDocs.get(k);
        return e ? { exists: true, value: JSON.parse(JSON.stringify(e.value)), generation: String(e.gen) } : { exists: false, value: null, generation: '0' };
      },
      putIfMatch: async (k: string, v: any, expectedGen: string) => {
        if (pauseFirstFlagPut && !pausedOnce && k.endsWith('.flagged.json')) {
          pausedOnce = true;
          hitPauseA();
          await pausedAtSidecarWriteA;
        }
        const cur = sharedDocs.get(k);
        const curGen = cur ? String(cur.gen) : '0';
        if (curGen !== String(expectedGen)) return { ok: false, generation: curGen };
        const nextGen = (cur?.gen ?? 0) + 1;
        sharedDocs.set(k, { value: JSON.parse(JSON.stringify(v)), gen: nextGen });
        return { ok: true, generation: String(nextGen) };
      },
    });
    const sharedFbStore = {
      get: async (k: string) => {
        const v = sharedFb.get(k);
        return v ? JSON.parse(JSON.stringify(v)) : null;
      },
      put: async (k: string, v: any) => {
        sharedFb.set(k, JSON.parse(JSON.stringify(v)));
      },
    };

    const instanceA = createAgentService({
      traces: { get: async () => ({ heroes: [{ key: 'beastmaster' }] }) },
      complete: async () => ({}),
      model: 'mock',
      docs: makeSharedDocs(true),
      feedback: sharedFbStore,
      now: () => Date.UTC(2026, 11, 5, 20, 0, 1),
    });
    const instanceB = createAgentService({
      traces: { get: async () => ({ heroes: [{ key: 'beastmaster' }] }) },
      complete: async () => ({}),
      model: 'mock',
      docs: makeSharedDocs(false),
      feedback: sharedFbStore,
      now: () => Date.UTC(2026, 11, 5, 20, 0, 5),
    });

    const token = 'racechecktoken01';
    const reqWrongA = instanceA.feedback('9100904020', 'beastmaster', 'zh', {
      value: parseFeedback({ version: DEEP_REVIEW_PROMPT_VERSION, finding: 0, title: '咆哮时机', rating: 'wrong', reason: 'fact', id: token })!,
    });
    await reachedSidecarWriteA;

    // While Instance A is paused right before its CAS putIfMatch, Instance B writes `right` (T2 > T1) and finishes.
    const resB = await instanceB.feedback('9100904020', 'beastmaster', 'zh', {
      value: parseFeedback({ version: DEEP_REVIEW_PROMPT_VERSION, finding: 0, title: '咆哮时机', rating: 'right', reason: null, id: token })!,
    });
    expect(resB).toEqual({ status: 'ok' });

    // Now Instance A resumes and completes its sidecar update + post-write barrier reconciliation.
    releasePauseA();
    expect(await reqWrongA).toEqual({ status: 'ok' });

    const finalFlag: any = await instanceB.reviewFlag('9100904020', 'beastmaster', 'zh');
    expect(finalFlag?.needs_recheck ?? false).toBe(false);
    expect(finalFlag?.wrong_fact_count ?? 0).toBe(0);
    const finalStatus: any = await instanceB.status('9100904020', 'beastmaster', 'zh');
    expect(finalStatus.factual_error_flagged).toBeUndefined();
  });
});
