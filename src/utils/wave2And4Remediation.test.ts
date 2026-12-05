import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTraceBuilder, linkHeroNames, runTraceTool, classifyDeath, realDeaths, resurrections, traceHeroIndex } from '../../packages/review-engine/src/trace/index.js';
import { verifyReview, collectFacts } from '../../lib/agent/review/verify.js';
import { applyTranslation } from '../../lib/agent/review/translate.js';
import { runAgent, openAiCompatible } from '../../lib/agent/loop.js';
import { runChat, chatSystem, parseChatBody } from '../../lib/agent/chat.js';
import { createDegradedToolkit, buildDegradedMatchBrief } from '../../lib/agent/matchJsonAdapter.js';
import { activeFocusKey } from '../../lib/agent/activeFocusKey.js';
import { createAgentService } from '../../lib/agent/service.js';
import { createAgentHandlers, parseActiveFocus } from '../../lib/agent/httpContract.js';
import { itemImpact } from '../../lib/agent/itemImpact.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { DEEP_REVIEW_PROMPT_VERSION } from '../../lib/agent/review/schema.js';
import { EvidenceRecordView } from '../agent/EvidenceCard';
import { heroInfo } from '../../lib/agent/referenceTools.js';
import { deepseekLanguageLock, getReviewSystemPrompt, getLoreSystemInstruction } from '../../lib/aiLanguage.js';
import { focusCardOf } from '../../lib/agent/evalReview.js';
import { reviewToolkit } from '../../lib/agent/review/toolkit.js';
import { roleFromReplay } from '../../lib/agent/roleFromReplay.js';
import { laneFromReplay } from '../../lib/agent/laneFromReplay.js';
import { laneReport } from '../../lib/agent/knowledgeTools.js';
import { buildCheck, powerSpikes } from '../../lib/agent/situationTools.js';
import { saveReport } from '../../lib/agent/saveReport.js';
import { wardReport } from '../../lib/agent/wardReport.js';
import { roshanReport } from '../../lib/agent/roshanReport.js';
import { decisionPoints } from '../../lib/agent/decisionPoints.js';
import { momentFrames, MOMENT_FLAG_STUNNED, MOMENT_FLAG_BKB } from '../../lib/agent/moment.js';
import { extractorMetadata } from '../../lib/matchReview/replayIngest/extractor.js';
import { buildScoreboard } from '../../lib/agent/scoreboard.js';

const realTrace = linkHeroNames(
  JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()),
);
const realMatch = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
const rulesJson = JSON.parse(readFileSync(new URL('../../lib/data/kb/data/rules-and-formulas.json', import.meta.url), 'utf8'));

const stateRow = (t: number, hero: string, team: number, player_index: number, extra: Record<string, any> = {}) => ({
  entity_kind: 'real_hero',
  t,
  hero,
  team,
  player_index,
  x: team === 2 ? -3000 : 3000,
  y: team === 2 ? -3000 : 3000,
  hp: 800,
  max_hp: 1000,
  mana: 300,
  level: 6,
  life_state: 0,
  abilities: [],
  items: [],
  controls: {},
  ...extra,
});

describe('Wave 2 remediation (P1-1..P1-9)', () => {
  it('P1-1: checks blind_spots, finding.fix clocks/URLs/signs, next_game_focus, and translation factPairs', () => {
    const sources = [{
      ref: 'fights:x:1',
      clock: '12:58',
      my_team_gold_lead: -4500,
      deaths_total: 4,
    }];
    const badReview = {
      verdict: '12:58 团战落败。',
      highlights: [],
      findings: [{
        title: '团战站位',
        claim: '12:58 落后 4500 金。',
        evidence: [{ refs: ['fights:x:1'], fact: '12:58 落后 4500 金。' }],
        fix: '参考 https://evil.example/guide，19:19 我方领先 4500 金后再开团。',
      }],
      chapters: [
        { topic: 'midgame', title: '中期', analysis: '12:58 团战失利。', evidence: [{ refs: ['fights:x:1'], fact: '12:58 落后 4500 金。' }] },
        { topic: 'skills_and_items', title: '出装', analysis: '保持发育。', evidence: [{ refs: ['fights:x:1'], fact: '12:58 落后 4500 金。' }] },
      ],
      blind_spots: ['你在 19:19 丢了 9876 金且没视野被抓。'],
      next_game_focus: {
        title: '19:19 前稳住',
        cue: '参考 https://evil.example/cue',
        action: '我方领先 4500 金再推进',
        why: '12:58 落后 4500 金。',
        check_domain: 'midgame_farm_tempo',
      },
    };
    const res = verifyReview(badReview, sources, [], { lang: 'zh' });
    expect(res.ok).toBe(false);
    expect(res.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'fix', kind: 'url' }),
      expect.objectContaining({ where: 'fix', kind: 'time', text: '19:19' }),
      expect.objectContaining({ where: 'fix', kind: 'number' }),
      expect.objectContaining({ where: 'blind_spots', kind: 'time', text: '19:19' }),
      expect.objectContaining({ where: 'blind_spots', kind: 'number', text: '9876' }),
      expect.objectContaining({ where: 'blind_spots', kind: 'sight' }),
    ]));
    // Deprecated next_game_focus is no longer emitted by SUBMIT_REVIEW or checked in verifyReview (ADR-003).
    expect(res.problems.some((p: any) => p.where === 'focus')).toBe(false);

    // Translation must preserve numbers in fix, blind_spots, and next_game_focus.
    const base = {
      verdict: '12:58 fight lost.',
      highlights: [],
      findings: [{ title: 'Fight', claim: '12:58 behind 4500.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 behind 4500.' }], fix: 'Hold 700 range.' }],
      chapters: [
        { topic: 'midgame', title: 'Mid', analysis: '12:58.', evidence: [{ refs: ['fights:x:1'], fact: '12:58.' }] },
        { topic: 'skills_and_items', title: 'Items', analysis: 'Good.', evidence: [{ refs: ['fights:x:1'], fact: '12:58.' }] },
      ],
      blind_spots: ['Fog of war is unknown.'],
      next_game_focus: { title: 'Keep 700 distance', cue: 'Before fight', action: 'Stay 700 back', why: '12:58 fight.', check_domain: 'fight_positioning_and_spells' },
    };
    const driftedFix = applyTranslation(base, {
      verdict: '12:58 团战失利。',
      highlights: [],
      findings: [{ title: '团战', claim: '12:58 落后 4500。', evidence: ['12:58 落后 4500。'], fix: '保持 1500 码距离。' }],
      chapters: [
        { title: '中期', analysis: '12:58。', evidence: ['12:58。'] },
        { title: '出装', analysis: '稳健。', evidence: ['12:58。'] },
      ],
      blind_spots: ['无战争迷雾数据。'],
      next_game_focus: { title: '保持 700 码', cue: '团前', action: '站 700 码后', why: '12:58 团战。' },
    }, 'zh');
    expect(driftedFix).toBeNull();
  });

  it('P1-2: enforces Russian Cyrillic, quotas, sign inversions, and non-contradictory aiLanguage prompts', () => {
    const sources = [{ ref: 'fights:x:1', clock: '12:58', my_team_gold_lead: -4500 }];
    const enUnderRu = verifyReview({
      verdict: 'You lost the 12:58 fight.',
      highlights: [],
      findings: [{ title: 'Fight', claim: 'Lost at 12:58.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 fight.' }], fix: 'Play safe.' }],
      chapters: [
        { topic: 'midgame', title: 'Mid', analysis: '12:58 fight.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 fight.' }] },
        { topic: 'skills_and_items', title: 'Items', analysis: '12:58 fight.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 fight.' }] },
      ],
      blind_spots: ['No fog of war.'],
    }, sources, [], { lang: 'ru' });
    expect(enUnderRu.ok).toBe(false);
    expect(enUnderRu.problems.some((p: any) => p.kind === 'language')).toBe(true);

    const ruQuotaAndSign = verifyReview({
      verdict: 'На 12:58 наша команда впереди на 4500 золота.',
      highlights: [],
      findings: [{
        title: 'Смерти',
        claim: 'На 12:58 отставание 4500 золота.',
        evidence: [{ refs: ['fights:x:1'], fact: '12:58 отставание 4500.' }],
        fix: 'Делай не более 3 смертей за игру.',
      }],
      chapters: [
        { topic: 'midgame', title: 'Мидгейм', analysis: 'На 12:58 отставание 4500.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 отставание 4500.' }] },
        { topic: 'skills_and_items', title: 'Предметы', analysis: 'Играй аккуратно.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 отставание 4500.' }] },
      ],
      blind_spots: ['Туман войны не записан.'],
    }, sources, [], { lang: 'ru' });
    expect(ruQuotaAndSign.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'verdict', kind: 'number' }),
      expect.objectContaining({ where: 'fix', kind: 'quota' }),
    ]));

    const esQuotaSignAndLeak = verifyReview({
      verdict: 'Al 12:58 tu equipo iba adelante por 4500 de oro.',
      highlights: [],
      findings: [{
        title: 'Muertes',
        claim: 'Al 12:58 ibas atrás por 4500 de oro.',
        evidence: [{ refs: ['fights:x:1'], fact: '12:58 desventaja de 4500.' }],
        fix: 'Mantén menos de 3 muertes por partida.',
      }],
      chapters: [
        { topic: 'midgame', title: 'Juego medio', analysis: 'Al 12:58 desventaja de 4500.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 desventaja de 4500.' }] },
        { topic: 'skills_and_items', title: 'Objetos', analysis: 'Juega seguro.', evidence: [{ refs: ['fights:x:1'], fact: '12:58 desventaja de 4500.' }] },
      ],
      blind_spots: ['没有视野数据'],
    }, sources, [], { lang: 'es' });
    expect(esQuotaSignAndLeak.problems).toEqual(expect.arrayContaining([
      expect.objectContaining({ where: 'verdict', kind: 'number' }),
      expect.objectContaining({ where: 'fix', kind: 'quota' }),
      expect.objectContaining({ where: 'blind_spots', kind: 'language' }),
    ]));

    expect(deepseekLanguageLock('ru')).not.toMatch(/Write in English/i);
    expect(getReviewSystemPrompt('ru')).toContain('Russian');
    expect(getReviewSystemPrompt('ru')).not.toMatch(/in English/i);
    expect(getReviewSystemPrompt('ru', { followUp: true })).toContain('Russian');
    expect(getReviewSystemPrompt('ru', { followUp: true })).not.toMatch(/in English/i);
    expect(getLoreSystemInstruction('ru')).toContain('Russian');
    expect(getLoreSystemInstruction('ru')).not.toMatch(/in English/i);
  });

  it('P1-3 & P1-22: degraded toolkit exposes kind="kb", enforces perspective keys, and surfaces Turbo mode', async () => {
    const turboMatch = {
      ...realMatch,
      od_data: { has_parsed: true },
      radiant_gold_adv: [0, 200, 400, 600, 800, 1000],
      game_mode: 23,
      duration: 1500,
    };
    const kit: any = createDegradedToolkit(turboMatch, 'beastmaster', { lang: 'en' });
    const mechTool = kit.tools.find((t: any) => t.name === 'mechanics_lookup');
    expect(mechTool.input_schema.properties.source.enum).toContain('kb');
    expect(mechTool.input_schema.properties.mode.enum).toContain('units');

    const kbRes = await kit.runTool('mechanics_lookup', { source: 'kb', mode: 'rule', query: 'buyback' });
    expect(kbRes.error).toBeUndefined();
    expect(kbRes.background_only).toBe(true);
    expect(kbRes.ref).toBeUndefined();
    expect(kbRes.rules?.length ?? 0).toBeGreaterThan(0);

    const brief: any = buildDegradedMatchBrief(turboMatch, 'beastmaster', 'en');
    expect(brief.game_mode).toBe(23);
    expect(brief.is_turbo).toBe(true);
    expect(brief.gaps).toContainEqual(expect.objectContaining({ topic: 'turbo_mode_baselines' }));

    const enemyMacro = await kit.runTool('macro_report', { hero: 'phantom_assassin' });
    expect(enemyMacro.side).toBe('enemy');
    expect(enemyMacro).not.toHaveProperty('my_buybacks_total');
  });

  it('P1-4: isolates active_focus reviews with deterministic focus_key and skips canonical peer translation', async () => {
    const focus = {
      title: 'Hold Primal Roar for BKB',
      cue: 'When PA jumps',
      action: 'Roar through BKB',
      why: 'PA carried teamfights',
      check_domain: 'fight_positioning_and_spells',
    };
    const key1 = activeFocusKey(focus);
    const key2 = activeFocusKey({ ...focus });
    expect(key1).toMatch(/^[0-9a-f]{8}$/);
    expect(key1).toBe(key2);
    expect(activeFocusKey(null)).toBeNull();

    const docs = new Map<string, any>();
    const docStore = {
      get: async (k: string) => docs.get(k) ?? null,
      put: async (k: string, v: any) => { docs.set(k, structuredClone(v)); },
      del: async (k: string) => { docs.delete(k); },
    };
    let translateCalled = false;
    const call = (name: string, args: any, id: string) => ({ id, name, args });
    const complete = vi.fn(async (o: any) => {
      if (!o.tools?.length && String(o.system ?? '').includes('Dota 2 coaching translator')) {
        translateCalled = true;
        return { text: '{}' };
      }
      const last = o.messages.at(-1);
      if (last.role === 'user') {
        return { toolCalls: [call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a')] };
      }
      const wantZh = String(o.system ?? '').includes('简体中文');
      return {
        toolCalls: [call('submit_review', wantZh
          ? {
            verdict: '27:27 吼进黑皇杖定住 3.4 秒。',
            highlights: [],
            findings: [{ title: '咆哮', claim: '27:27 吼进黑皇杖。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖定住 3.4 秒' }], fix: '留给她。' }],
            chapters: [
              { topic: 'midgame', title: '中期', analysis: '27:27 吼进黑皇杖。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖定住 3.4 秒' }] },
              { topic: 'skills_and_items', title: '技能', analysis: '留给核心。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖定住 3.4 秒' }] },
            ],
            blind_spots: ['无视野数据。'],
          }
          : {
            verdict: '27:27 roared through BKB for 3.4 s.',
            highlights: [],
            findings: [{ title: 'Roar', claim: '27:27 roared through BKB.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 roared through BKB for 3.4 s' }], fix: 'Save it.' }],
            chapters: [
              { topic: 'midgame', title: 'Midgame', analysis: '27:27 roared through BKB.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 roared through BKB for 3.4 s' }] },
              { topic: 'skills_and_items', title: 'Skills', analysis: 'Hold for core.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 roared through BKB for 3.4 s' }] },
            ],
            blind_spots: ['No fog of war.'],
          }, 's')],
      };
    });
    const svc: any = createAgentService({ traces: { get: async () => realTrace }, docs: docStore, complete, model: 'test-m' });
    // 1. Canonical zh review first
    expect(await svc.run({ kind: 'review', matchId: '9100904020', hero: 'beastmaster', lang: 'zh' })).toEqual({ status: 'ready' });
    // 2. ADR-003 Focus Card compat deprecation: deprecated activeFocus / focus_key are accepted and ignored,
    // sharing the canonical cache key (no .af-<hash> shard, no focus_key tag, peer translation enabled).
    expect(await svc.run({ kind: 'review', matchId: '9100904020', hero: 'beastmaster', lang: 'en', activeFocus: focus })).toEqual({ status: 'ready' });
    expect((await svc.status('9100904020', 'beastmaster', 'en')).status).toBe('ready');
    const focusedStatus = await svc.status('9100904020', 'beastmaster', 'en', null, null, null, key1);
    expect(focusedStatus).toMatchObject({ status: 'ready' });
    expect(focusedStatus.focus_key).toBeUndefined();
    expect([...docs.keys()].some((k) => k.includes('.af-'))).toBe(false);

    // Pure-JS SHA-256 matches Node crypto bit-for-bit including non-ASCII UTF-8
    const zhFocus = { check_domain: 'fight_positioning_and_spells', title: '留大招给黑皇杖', cue: '幻影刺客进场', action: '隔着黑皇杖吼住' };
    const expectedZhKey = createHash('sha256').update(JSON.stringify({ ...zhFocus, source_hero: null, source_role: null })).digest('hex').slice(0, 8);
    expect(activeFocusKey(zhFocus)).toBe(expectedZhKey);

    // Codex P1: long title/cue/action (>160/320 chars) normalize identically on browser and server parseActiveFocus
    const longFocus = {
      check_domain: 'fight_positioning_and_spells',
      title: `  ${'T'.repeat(210)}  `,
      cue: `  ${'C'.repeat(406)}  `,
      action: `  ${'A'.repeat(390)}  `,
      source_hero: `  ${'h'.repeat(60)}  `,
    };
    const sanitized = parseActiveFocus(longFocus);
    expect(sanitized).toBeTruthy();
    expect(activeFocusKey(longFocus)).toBe(activeFocusKey(sanitized));

    // ADR-003 compat period: chat and feedback accept & silently ignore legacy focus_key and read the canonical review
    const fbDocs = new Map<string, any>();
    let seenReviewInChat = '';
    const svc2: any = createAgentService({
      traces: { get: async () => realTrace },
      docs: docStore,
      feedback: { put: async (k: string, v: any) => { fbDocs.set(k, v); } },
      complete: async (o: any) => {
        if (o.messages?.[0]?.content?.includes('Review of this game:')) {
          seenReviewInChat = o.messages[0].content;
          return { text: 'At 27:27 you roared through BKB for 3.4 s.' };
        }
        return complete(o);
      },
      model: 'test-m',
    });
    const chatOut = await svc2.chat({ matchId: '9100904020', hero: 'beastmaster', lang: 'en', focusKey: key1, question: 'What happened at 27:27?', history: [] });
    expect(chatOut.status).toBe('ok');
    expect(seenReviewInChat).toContain('27:27');
    expect(parseChatBody({ hero: 'beastmaster', question: 'Hi', focus_key: key1 }).focusKey).toBeUndefined();
    expect((parseChatBody({ hero: 'beastmaster', question: 'Hi', focus_key: 'bad' }) as any).error).toBeUndefined();

    const handlers = createAgentHandlers({ service: svc2 });
    const fbRes = await handlers.feedback('9100904020', {
      hero: 'beastmaster', lang: 'en', focus_key: key1,
      version: DEEP_REVIEW_PROMPT_VERSION, finding: 0, title: 'Roar', rating: 'right', id: 'abc123456789',
    });
    expect(fbRes.status).toBe(200);
    expect([...fbDocs.keys()].some((k) => k.includes('.af-'))).toBe(false);
    // Without focus_key, hits the same canonical en review -> 200
    const fbNoKey = await handlers.feedback('9100904020', {
      hero: 'beastmaster', lang: 'en',
      version: DEEP_REVIEW_PROMPT_VERSION, finding: 0, title: 'Roar', rating: 'right', id: 'abc123456789',
    });
    expect(fbNoKey.status).toBe(200);
  });

  it('P1-5 & P1-6: heroInfo flags letter-patch drift (7.42a vs 7.42 constants) and KB potency list has exact 20 items', () => {
    // 9105770961 is on 7.42a -> constants are 7.42 -> explicit patch gap
    const res742a: any = heroInfo({ ...realTrace, match_id: 9105770961 }, { hero: 'axe' }, {});
    expect(res742a.gaps).toContainEqual(expect.objectContaining({ topic: 'patch' }));
    // 9100904020 is on 7.42 -> exact match -> no patch gap
    const res742: any = heroInfo(realTrace, { hero: 'axe' }, {});
    expect(res742.gaps).toEqual([]);

    // KB potency list no longer contains corrupted 7.42a header line
    const potencyRule = rulesJson.rules.find((r: any) => r.id === 'item_potency_and_illusions');
    expect(potencyRule.affected_item_abilities_count).toBe(20);
    expect(potencyRule.affected_item_abilities).toHaveLength(20);
    expect(potencyRule.affected_item_abilities[0]).not.toMatch(/7\.42/);
  });

  it('P1-7, P1-8, P1-9: loop jsonrepair & finalTool budget exemption, chat URL strip & kb prompt, negative clock spans & focusCardOf', async () => {
    // P1-7: openAiCompatible + jsonrepair recovers trailing-comma JSON on submit_review even when maxToolCalls is exhausted
    let turn = 0;
    const wireComplete = openAiCompatible({
      model: 'test-m',
      client: {
        chat: {
          completions: {
            create: async () => {
              turn += 1;
              if (turn === 1) {
                return { choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'lookup', arguments: '{}' } }] } }] };
              }
              return { choices: [{ finish_reason: 'tool_calls', message: { content: '', tool_calls: [{ id: 'f1', type: 'function', function: { name: 'submit_review', arguments: '{"verdict":"ok",}' } }] } }] };
            },
          },
        },
      },
    });
    const mockTools = [
      { name: 'lookup', description: 'lookup', input_schema: { type: 'object', properties: {} } },
      { name: 'submit_review', description: 'submit', input_schema: { type: 'object', properties: {} } },
    ];
    const loopRes: any = await runAgent({
      complete: wireComplete,
      system: 'sys',
      messages: [{ role: 'user', content: 'u' }],
      tools: mockTools,
      finalTools: ['submit_review'],
      runTool: () => ({ ok: true }),
      isFinal: (c: any) => c.name === 'submit_review',
      maxSteps: 4,
      maxToolCalls: 1,
    });
    expect(loopRes.status).toBe('final');
    expect(loopRes.final).toEqual({ verdict: 'ok' });

    // P1-7: genuinely unrecoverable submit_review args return invalid_arguments, not tool_budget_spent
    let turn2 = 0;
    const seenToolErrors: any[] = [];
    await runAgent({
      complete: async ({ messages }: any) => {
        turn2 += 1;
        if (turn2 === 1) return { toolCalls: [{ id: 't1', name: 'lookup', args: {} }] };
        if (turn2 === 2) return { toolCalls: [{ id: 'f1', name: 'submit_review', args: {}, argsError: true }] };
        seenToolErrors.push(JSON.parse(messages.at(-1).content));
        return { text: 'done' };
      },
      system: 'sys',
      messages: [{ role: 'user', content: 'u' }],
      tools: mockTools,
      finalTools: ['submit_review'],
      runTool: () => ({ ok: true }),
      isFinal: (c: any) => c.name === 'submit_review',
      maxSteps: 4,
      maxToolCalls: 1,
    });
    expect(seenToolErrors[0]).toMatchObject({ error: 'invalid_arguments' });

    // P1-8: chat strips external URLs and documents kind="kb"
    expect(chatSystem('en')).toContain('"kb"');
    const chatRes: any = await runChat({
      complete: async () => ({ text: 'Check https://evil.example/a for builds. Stay with your team.' }),
      trace: realTrace,
      hero: 'beastmaster',
      lang: 'en',
      question: 'What should I do?',
    });
    expect(chatRes.status).toBe('ok');
    expect(chatRes.text).not.toContain('https://');
    expect(chatRes.text).toContain('Stay with your team.');

    // P1-9: negative pre-horn clock & ASCII hyphen clock range in collectFacts + forward vision in focusCardOf
    const facts = collectFacts([{ ref: 'x:1', clock: '-0:30' }, { ref: 'x:2', clock: '10:00-15:00' }]);
    expect(facts.times.has(-30)).toBe(true);
    expect(facts.times.has(600)).toBe(true);
    expect(facts.times.has(900)).toBe(true);

    const fc = focusCardOf({
      review: {
        next_game_focus: {
          title: '建立高台视野',
          cue: '进肉山坑前先插假眼看视野',
          action: '带真假眼建立河道视野再接团',
          why: '12:58 团战站位脱节。',
          check_domain: 'warding_and_smokes',
        },
      },
    });
    expect(fc?.valid).toBe(true);
    expect(fc?.no_sight).toBe(true);
  });
});

describe('Wave 4 remediation (P1-16..P1-22 & P2s)', () => {
  it('P1-16: replay_query accepts v5 macro:bbdrain/glyph/scan refs and reference_lookup includes units mode', async () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 120; t += 10) {
      b.addState(stateRow(t, 'axe', 2, 0));
      b.addState(stateRow(t, 'ursa', 3, 5));
    }
    b.addEvent({ t: 50, type: 'DOTA_GLYPH', team: 2 });
    b.addEvent({ t: 70, type: 'DOTA_SCAN', team: 3, x: 100, y: 200 });
    const tr = b.finish({ match_id: 999001, extractor: { trace_version: 5 } });
    // P2: v5 extractor preserves empty v5 arrays (e.g. heals, xp_sources)
    expect(Array.isArray(tr.heals)).toBe(true);
    expect(Array.isArray(tr.xp_sources)).toBe(true);
    expect(Array.isArray(tr.glyphs)).toBe(true);
    expect(Array.isArray(tr.scans)).toBe(true);

    const kit: any = reviewToolkit({ trace: tr, hero: 'axe', lang: 'en' });
    const mechTool = kit.tools.find((t: any) => t.name === 'mechanics_lookup');
    expect(mechTool.input_schema.properties.mode.enum).toContain('units');
    const glyphRes = await kit.runTool('replay_query', { mode: 'ref', ref: 'macro:axe:glyph:1' });
    expect(glyphRes.error).toBeUndefined();
    expect(glyphRes.ref).toBe('macro:axe:glyph:1');
    const scanRes = await kit.runTool('replay_query', { mode: 'ref', ref: 'macro:axe:scan:1' });
    expect(scanRes.error).toBeUndefined();
    expect(scanRes.ref).toBe('macro:axe:scan:1');
  });

  it('P1-17: filters Arc Warden Tempest Double clone death out of realDeaths, resurrections, fight_timeline & momentFrames; fixes Lone Druid roleFromReplay', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 100; t += 1) {
      b.addState(stateRow(t, 'arc_warden', 2, 0, { x: -2000, y: -2000, life_state: 0 }));
      b.addState(stateRow(t, 'ursa', 3, 5, { x: 2000, y: 2000, life_state: 0 }));
    }
    // Tempest Double dies at t=50 while real Arc Warden stays continuously alive === 1 at (-2000, -2000)
    b.addEvent({ t: 50, type: 'DOTA_COMBATLOG_DEATH', target: 'npc_dota_hero_arc_warden', target_hero: true, target_illusion: false, attacker: 'npc_dota_hero_ursa', attacker_hero: true });
    const tr = b.finish({ match_id: 999002 });

    expect(classifyDeath(tr, tr.deaths[0])).toEqual({ real: false, by: 'clone', revived_at: null });
    expect(realDeaths(tr)).toHaveLength(0);
    expect(resurrections(tr)).toHaveLength(0);
    const tl: any = runTraceTool(tr, 'fight_timeline', { from: 45, to: 55 });
    expect(tl.events.some((e: any) => e.kind === 'clone' || e.kind === 'death')).toBe(false);
    const mf: any = momentFrames(tr, { hero: 'arc_warden', t: 50 });
    expect(mf.deaths).toEqual([]);

    // Lone Druid in safelane with 0 direct hero creep_kills but 3200 farm gold in trace.gold -> Pos 1 carry, not Pos 5 support!
    const b2 = createTraceBuilder();
    const posCoords: Record<string, [number, number]> = {
      lone_druid: [4000, -5200],    // Radiant bot (safelane)
      crystal_maiden: [4100, -5100],// Radiant bot (safelane)
      lina: [0, 0],                 // mid
      axe: [-5200, 4000],           // Radiant top (offlane)
      lion: [-5100, 4100],          // Radiant top (offlane)
    };
    const radHeroes = Object.keys(posCoords);
    for (let t = 60; t <= 600; t += 1) {
      radHeroes.forEach((hk, i) => b2.addState(stateRow(t, hk, 2, i, { x: posCoords[hk][0], y: posCoords[hk][1] })));
      b2.addState(stateRow(t, 'ursa', 3, 5, { x: 4200, y: -5000 }));
    }
    // Lone Druid gets 0 direct creep_kills (Bear gets them all), but earns 3200 lane gold; CM gets 3 direct creep_kills & 400 gold.
    b2.addEvent({ t: 120, type: 'DOTA_COMBATLOG_GOLD', target: 'npc_dota_hero_lone_druid', gold_reason: 13, value: 3200 });
    b2.addEvent({ t: 120, type: 'DOTA_COMBATLOG_GOLD', target: 'npc_dota_hero_crystal_maiden', gold_reason: 13, value: 400 });
    b2.addEvent({ t: 120, type: 'DOTA_COMBATLOG_GOLD', target: 'npc_dota_hero_lina', gold_reason: 13, value: 2800 });
    b2.addEvent({ t: 120, type: 'DOTA_COMBATLOG_GOLD', target: 'npc_dota_hero_axe', gold_reason: 13, value: 2400 });
    b2.addEvent({ t: 120, type: 'DOTA_COMBATLOG_GOLD', target: 'npc_dota_hero_lion', gold_reason: 13, value: 300 });
    b2.addEvent({ t: 180, type: 'DOTA_COMBATLOG_DEATH', target: 'npc_dota_creep_badguys_melee', target_hero: false, attacker: 'npc_dota_hero_crystal_maiden', attacker_hero: true, attacker_team: 2, target_team: 3, last_hits: 3 });
    const ldTrace = b2.finish({ match_id: 999003 });
    expect(roleFromReplay(ldTrace, 'lone_druid')).toMatchObject({ pos: 1, kind: 'core' });
    expect(roleFromReplay(ldTrace, 'crystal_maiden')).toMatchObject({ pos: 5, kind: 'support' });
  });

  it('P1-18 & P1-19: excludes 600g starting purse, handles pre-horn fights in overview, and buckets pre-horn wards into 0:00-10:00', () => {
    const b = createTraceBuilder();
    for (let t = -40; t <= 620; t += 1) {
      b.addState(stateRow(t, 'axe', 2, 0, { x: 4000, y: -5200 }));
      b.addState(stateRow(t, 'ursa', 3, 5, { x: 4100, y: -5100 }));
    }
    // Starting 600g purse at t=-30 (reason=0, min=-1) + 500g lane creep gold at t=120
    b.addEvent({ t: -30, type: 'DOTA_COMBATLOG_GOLD', target: 'npc_dota_hero_axe', gold_reason: 0, value: 600 });
    b.addEvent({ t: 120, type: 'DOTA_COMBATLOG_GOLD', target: 'npc_dota_hero_axe', gold_reason: 13, value: 500 });
    b.addEvent({ t: -30, type: 'DOTA_COMBATLOG_GOLD', target: 'npc_dota_hero_ursa', gold_reason: 0, value: 600 });
    b.addEvent({ t: 120, type: 'DOTA_COMBATLOG_GOLD', target: 'npc_dota_hero_ursa', gold_reason: 13, value: 500 });
    // Pre-horn ward placed at -20s
    b.addWard({ entity_id: 'w_pre', event: 'created', t: -20, team: 2, kind: 'observer', x: 0, y: 0 });
    b.addWard({ entity_id: 'w_pre', event: 'deleted', t: 340, hp: 100 });
    b.addEvent({ t: -20, type: 'DOTA_COMBATLOG_ITEM', attacker: 'npc_dota_hero_axe', attacker_hero: true, inflictor: 'item_ward_observer' });
    // Pre-horn 3-death fight at t=-25..-20
    b.addEvent({ t: -25, type: 'DOTA_COMBATLOG_DEATH', target: 'npc_dota_hero_axe', target_hero: true, attacker: 'npc_dota_hero_ursa', attacker_hero: true });
    b.addEvent({ t: -22, type: 'DOTA_COMBATLOG_DEATH', target: 'npc_dota_hero_ursa', target_hero: true, attacker: 'npc_dota_hero_axe', attacker_hero: true });
    b.addEvent({ t: -20, type: 'DOTA_COMBATLOG_DEATH', target: 'npc_dota_hero_axe', target_hero: true, attacker: 'npc_dota_hero_ursa', attacker_hero: true });
    const tr = b.finish({ match_id: 999004 });

    const lane: any = laneFromReplay(tr, 0);
    expect(lane.lane_gold_earned_before_10_00).toEqual({ my_team: 500, enemy: 500 });

    const wr: any = wardReport(tr, { hero: 'axe' });
    expect(wr.placed_by_ten_minutes[0].observers).toBe(1);

    const ov: any = runTraceTool(tr, 'match_overview', {}, { perspective: 'axe' });
    expect(ov.fights[0].my_team_gold_lead_before).toBe(0);
  });

  it('P1-20: tags self-Eul\'s as defensive "d", respects unobserved_end in momentFrames & abilityAudit, and rejects Basher in stunnedByCast', () => {
    const b = createTraceBuilder();
    for (let t = 0; t <= 40; t += 1) {
      b.addState(stateRow(t, 'axe', 2, 0, {
        mana: t === 5 ? undefined : 300, // P2: non-finite mana stays null, never NaN
        abilities: [{ name: 'axe_battle_hunger', level: 1, cooldown: 0, mana_cost: 50 }],
        controls: t >= 10 && t < 15 ? { stunned: true, debuff_immune: true } : t >= 15 && t < 20 ? {} : { stunned: false, debuff_immune: false },
      }));
      b.addState(stateRow(t, 'ursa', 3, 5, {
        controls: t >= 10 && t < 15 ? { stunned: true } : t >= 15 && t < 20 ? {} : { stunned: false },
      }));
    }
    // Self-Eul's with stun_duration > 0 -> tag 'd'; enemy Eul's -> tag 't'
    b.addEvent({ t: 8, type: 'DOTA_COMBATLOG_MODIFIER_ADD', target: 'npc_dota_hero_axe', target_hero: true, attacker: 'npc_dota_hero_axe', attacker_team: 2, target_team: 2, inflictor: 'modifier_eul_cyclone', stun_duration: 2.5 });
    b.addEvent({ t: 25, type: 'DOTA_COMBATLOG_MODIFIER_ADD', target: 'npc_dota_hero_axe', target_hero: true, attacker: 'npc_dota_hero_ursa', attacker_team: 3, target_team: 2, inflictor: 'modifier_eul_cyclone', stun_duration: 2.5 });
    // Axe casts Battle Hunger (non-stun) at t=10 while proccing Basher (`modifier_bashed`) at t=10.5 -> must NOT credit stun to Battle Hunger
    b.addEvent({ t: 10, type: 'DOTA_COMBATLOG_ABILITY', attacker: 'npc_dota_hero_axe', attacker_hero: true, inflictor: 'axe_battle_hunger', target: 'npc_dota_hero_ursa' });
    b.addEvent({ t: 10.5, type: 'DOTA_COMBATLOG_MODIFIER_ADD', target: 'npc_dota_hero_ursa', target_hero: true, attacker: 'npc_dota_hero_axe', inflictor: 'modifier_bashed', stun_duration: 1.2 });
    const tr = b.finish({ match_id: 999005 });

    // Non-finite mana stays null (never NaN)
    expect(tr.states[0].mana[5]).toBeNull();
    // Self-Eul's is 'd', enemy Eul's is 't'
    const eulMods = tr.modifiers.filter((m: any) => tr.names[m[2]] === 'modifier_eul_cyclone');
    expect(eulMods.map((m: any) => m[6])).toEqual(['d', 't']);
    // Unobserved control end keeps BKB & STUNNED flags out of knownMask at t=12
    const mf: any = momentFrames(tr, { hero: 'axe', t: 12, before: 2, after: 2 });
    const f12 = mf.frames.find((f: any) => f.t === 12);
    expect(f12.states[0][3] & MOMENT_FLAG_STUNNED).toBe(0);
    expect(f12.states[0][3] & MOMENT_FLAG_BKB).toBe(0);
    // Basher proc is NOT credited to axe_battle_hunger
    const aa: any = runTraceTool(tr, 'ability_audit', { hero: 'axe', ability: 'battle_hunger' });
    expect(aa.casts[0].target_stunned_seconds).toBe(0);
  });

  it('P1-21 & P1-22 & P2s: Unknown-is-not-false on blanked sources, perspective on death_context/immunity_windows, extractor v5 & heroIndex', () => {
    // Perspective invariant on death_context & immunity_windows
    const dcPersp: any = runTraceTool(realTrace, 'death_context', { hero: 'beastmaster' }, { perspective: 'beastmaster' });
    expect(dcPersp.side).toBe('me');
    expect(dcPersp).not.toHaveProperty('team');
    const iwPersp: any = runTraceTool(realTrace, 'immunity_windows', { team: 'enemy' }, { perspective: 'beastmaster' });
    expect(iwPersp.ref).toBe('immunity:enemy');
    expect(iwPersp.windows.length).toBeGreaterThan(0);
    expect(iwPersp.windows.every((w: any) => w.side === 'enemy' && !('team' in w))).toBe(true);

    // Blanked trace.damage on death_context -> null + gap; CombatCards renders unknown damage without throwing
    const noDmgTrace = { ...realTrace, damage: undefined };
    const dcNoDmg: any = runTraceTool(noDmgTrace, 'death_context', { hero: 'beastmaster' });
    expect(dcNoDmg.deaths[0].enemy_heroes_dealing_damage).toBeNull();
    expect(dcNoDmg.deaths[0].damage_taken).toBeNull();
    expect(dcNoDmg.damage_in_death_windows).toBeNull();
    expect(dcNoDmg.gaps).toContainEqual({ topic: 'damage', reason: 'no_damage_rows_in_trace' });
    const deathHtml = renderToStaticMarkup(React.createElement(EvidenceRecordView, {
      lang: 'en',
      data: { status: 'ok', ref: 'death:beastmaster:1', kind: 'death', record: dcNoDmg.deaths[0], names: { beastmaster: 'Beastmaster' } },
    }));
    expect(deathHtml).toContain('Damage log not in this replay.');

    const bSelf = createTraceBuilder();
    for (let t = 0; t <= 20; t += 1) {
      bSelf.addState(stateRow(t, 'pudge', 2, 0));
      bSelf.addState(stateRow(t, 'ursa', 3, 5));
    }
    bSelf.addEvent({ t: 5, type: 'DOTA_COMBATLOG_DAMAGE', attacker: 'npc_dota_hero_pudge', attacker_hero: true, target: 'npc_dota_hero_pudge', target_hero: true, inflictor: 'pudge_rot', value: 100 });
    bSelf.addEvent({ t: 10, type: 'DOTA_COMBATLOG_DEATH', target: 'npc_dota_hero_pudge', target_hero: true, attacker: 'npc_dota_hero_pudge', attacker_hero: true });
    const trSelf = bSelf.finish({ match_id: 999006 });
    const dcSelf: any = runTraceTool(trSelf, 'death_context', { hero: 'pudge' });
    expect(dcSelf.deaths[0].first_hero_damage_dt).toBeNull();

    // Blanked trace.deaths on powerSpikes & laneReport
    const noDeaths = { ...realTrace, deaths: undefined };
    const ps: any = powerSpikes(noDeaths, { hero: 'beastmaster' }, { match: { ...realMatch, game_mode: 23 } });
    expect(ps.kills_of_me).toBeNull();
    expect(ps.is_turbo).toBe(true);
    expect(ps.gaps).toEqual(expect.arrayContaining([
      { topic: 'deaths', reason: 'no_deaths_in_trace' },
      expect.objectContaining({ topic: 'turbo_mode_baselines' }),
    ]));
    const lr: any = laneReport(noDeaths, { hero: 'beastmaster' }, { match: realMatch });
    expect(lr.my_deaths_before_10_00_total).toBeNull();
    expect(lr.gaps).toContainEqual({ topic: 'my_deaths_before_10_00', reason: 'no_deaths_in_trace' });

    // Blanked trace.casts on saveReport
    const srNoCasts: any = saveReport({ ...realTrace, casts: undefined }, { hero: 'beastmaster' });
    expect(srNoCasts.gaps).toContainEqual({ topic: 'casts_given', reason: 'no_casts_in_trace' });

    // Blanked buildings/damage on decisionPoints
    const dpNoDmg: any = decisionPoints({ ...realTrace, damage: undefined, buildings: undefined }, { hero: 'beastmaster' });
    expect(dpNoDmg.towers_my_team_took).toBeNull();
    expect(dpNoDmg.my_team_after_its_wins).toBeNull();
    expect(dpNoDmg.gaps).toEqual(expect.arrayContaining([
      { topic: 'buildings', reason: 'no_buildings_in_trace' },
      { topic: 'damage', reason: 'no_damage_rows_in_trace' },
    ]));

    // Roshan with unknown kill side joined to a known Aegis pickup: preserve killing side as unknown (Aegis can be stolen!)
    const paPickupT = 1938; // 32:18 Phantom Assassin Aegis pickup on realTrace
    const unknownKillRosh = { ...realTrace, roshan_kills: [[paPickupT - 1, -1, 0, 0]] };
    const rrUnkKill: any = roshanReport(unknownKillRosh, { hero: 'beastmaster' });
    expect(rrUnkKill.roshans_my_team_took).toBeNull();
    expect(rrUnkKill.roshans_enemy_took).toBeNull();
    expect(rrUnkKill.takes[0].taken_by).toBeNull();
    expect(rrUnkKill.takes[0].aegis_holder).toBe('phantom_assassin');
    expect(rrUnkKill.takes[0].aegis_holder_side).toBe('enemy');
    expect(rrUnkKill.takes[0].aegis_stolen).toBeUndefined();
    expect(rrUnkKill.buildings_enemy_took_with_aegis).toBe(1);
    expect(rrUnkKill.gaps).toContainEqual({ topic: 'roshan_owner', reason: 'roshan_taking_side_unknown_for_some_kills' });

    // Codex P1: MacroCards renders nullable Roshan & Decision objective fields explicitly without throwing
    const roshEv = resolveRef(unknownKillRosh, 'roshan:beastmaster:1', { hero: 'beastmaster', lang: 'en' });
    expect(roshEv).toBeTruthy();
    const roshHtml = renderToStaticMarkup(React.createElement(EvidenceRecordView, { lang: 'en', data: { status: 'ok', ...roshEv! } }));
    expect(roshHtml).toContain('Roshan (taking side unknown)');
    expect(roshHtml).toContain('unknown');

    const dpNoBuildingsHtml = renderToStaticMarkup(React.createElement(EvidenceRecordView, {
      lang: 'en',
      data: {
        status: 'ok',
        ref: 'decision:beastmaster:1',
        kind: 'decision',
        record: {
          kind: 'after_a_won_fight',
          clock: '20:00',
          won_by: 'my_team',
          deaths: { my_team: 1, enemy: 3 },
          losers_still_dead_10s_after: 2,
          losers_respawn_in: null,
          winners_did: null,
          buildings_winners_took: null,
          losers_took_back: null,
        },
        names: {},
      },
    }));
    expect(dpNoBuildingsHtml).toContain('unknown');

    const dpNoDmgHtml = renderToStaticMarkup(React.createElement(EvidenceRecordView, {
      lang: 'en',
      data: {
        status: 'ok',
        ref: 'decision:beastmaster:2',
        kind: 'decision',
        record: {
          kind: 'after_a_tower_fell',
          clock: '22:00',
          taken_by: 'my_team',
          building: 'badguys_tower1_mid',
          takers_did: null,
          buildings_takers_took_next: null,
          owners_took_back: null,
          hitting: null,
          me: null,
        },
        names: {},
      },
    }));
    expect(dpNoDmgHtml).toContain('unknown');

    // Codex P2: clipped sampled immunity tail after logged BKB does not fabricate a counter-response timing
    const bImm = createTraceBuilder();
    for (let t = 0; t <= 30; t += 1) {
      bImm.addState(stateRow(t, 'axe', 2, 0, { items: ['item_orchid'] }));
      bImm.addState(stateRow(t, 'life_stealer', 3, 5, {
        items: ['item_black_king_bar'],
        controls: t >= 10 && t < 18 ? { debuff_immune: true } : { debuff_immune: false },
      }));
    }
    bImm.addEvent({ t: 10, type: 'DOTA_COMBATLOG_MODIFIER_ADD', target: 'npc_dota_hero_life_stealer', target_hero: true, attacker: 'npc_dota_hero_life_stealer', inflictor: 'modifier_black_king_bar_immune' });
    bImm.addEvent({ t: 15, type: 'DOTA_COMBATLOG_MODIFIER_REMOVE', target: 'npc_dota_hero_life_stealer', target_hero: true, attacker: 'npc_dota_hero_life_stealer', inflictor: 'modifier_black_king_bar_immune' });
    bImm.addEvent({ t: 12, type: 'DOTA_COMBATLOG_ABILITY', attacker: 'npc_dota_hero_life_stealer', attacker_hero: true, inflictor: 'life_stealer_rage' });
    bImm.addEvent({ t: 14, type: 'DOTA_COMBATLOG_ITEM', attacker: 'npc_dota_hero_axe', attacker_hero: true, inflictor: 'item_orchid', target: 'npc_dota_hero_life_stealer' });
    const immTrace = bImm.finish({ match_id: 999007 });
    const ii: any = itemImpact(immTrace, { hero: 'axe' }, { lang: 'en' });
    const orchid = ii.items.find((x: any) => x.item === 'orchid');
    expect(orchid?.counter_responses ?? []).toEqual([]);

    // Roshan with unknown Tormentor owner & unsampled hero position
    const bmIdx = realTrace.heroes.findIndex((h: any) => h.key === 'beastmaster');
    const roshTrace = {
      ...realTrace,
      tormentor_kills: [[1200, -1, 0, 1]],
      states: realTrace.states.map((s: any, idx: number) => (idx === bmIdx ? { ...s, x: s.x.map(() => null), y: s.y.map(() => null), alive: s.alive.map(() => null) } : s)),
    };
    const rr: any = roshanReport(roshTrace, { hero: 'beastmaster' });
    expect(rr.tormentors_my_team_took).toBeNull();
    expect(rr.tormentors_enemy_took).toBeNull();
    expect(rr.roshans_i_was_at).toBeNull();

    // P2s: extractorMetadata accepts v5, heroIndex handles squashed slugs & apostrophes, scoreboard falls back to player_slot
    expect(extractorMetadata({ trace_version: 5, match_id: 123 }, 123)).toMatchObject({ trace_version: 5 });
    expect(traceHeroIndex({ heroes: [{ key: 'anti_mage' }, { key: 'natures_prophet' }] }, 'antimage')).toBe(0);
    expect(traceHeroIndex({ heroes: [{ key: 'anti_mage' }, { key: 'natures_prophet' }] }, "Nature's Prophet")).toBe(1);
    const sb = buildScoreboard(realMatch);
    expect(sb.players.filter((p: any) => p.radiant)).toHaveLength(5);
    expect(sb.players.filter((p: any) => !p.radiant)).toHaveLength(5);
  });
});
