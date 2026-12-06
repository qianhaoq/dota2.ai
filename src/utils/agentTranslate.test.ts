import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { applyTranslation, extractTranslatable, parseTranslationJson, translateReview } from '../../lib/agent/review/translate.js';
import { createAgentService } from '../../lib/agent/service.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';

const baseReview = {
  schema: 'dota2.ai/deep-review@1',
  prompt_version: 82,
  match_id: 9100904020,
  hero: 'beastmaster',
  lang: 'en',
  data_patch: { patch: '7.42', source: 'match' },
  verdict: 'Primal Roar was not saved for Phantom Assassin.',
  highlights: [
    {
      title: 'Roar through BKB at 27:27',
      detail: 'You stunned Phantom Assassin for 3.4 s at 27:27.',
      evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 roared into BKB; stunned 3.4 s.' }],
    },
  ],
  findings: [
    {
      title: 'Roar on the wrong target',
      claim: 'Phantom Assassin used BKB 7 times and only 27:27 was stopped.',
      actions: [{ when: 'When Phantom Assassin pops BKB', do: 'Hold Roar for her.', why: 'Roar pierces spell immunity.', items: ['blink'] }],
      evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 roared into BKB; stunned 3.4 s.' }],
    },
  ],
  blind_spots: ['Vision is not in the replay.'],
  game_plan: {
    main_reason: 'team_play',
    why: 'Teamfights collapsed after 29:00.',
    tempo_check: [
      {
        phase: 'mid',
        should: 'Keep Primal Roar for PA BKB in fights.',
        actual: 'You joined 15 fights, and 27:27 stopped her for 3.4 s.',
        evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: '27:27 roared into BKB; stunned 3.4 s.' }],
      },
      {
        phase: 'late',
        should: 'Convert the 25:00 lead into towers.',
        actual: 'Lead peaked at 25:00 and slipped after 29:00.',
        evidence: [{ refs: ['window:beastmaster:2'], clock: '19:00', fact: 'Lead peaked at 25:00.' }],
      },
    ],
    evidence: [{ refs: ['window:beastmaster:2'], clock: '19:00', fact: 'Lead peaked at 25:00.' }],
  },
};

const zhPayload = {
  verdict: '原始咆哮没有留给幻影刺客。',
  highlights: [
    {
      title: '27:27 隔着黑皇杖吼住她',
      detail: '27:27 你将幻影刺客定住 3.4 秒。',
      evidence: ['27:27 吼进黑皇杖，定住 3.4 秒。'],
    },
  ],
  findings: [
    {
      title: '咆哮给错了目标',
      claim: '幻影刺客开了 7 次黑皇杖，只有 27:27 那次被定住。',
      actions: [{ when: '幻影刺客开启黑皇杖时', do: '把咆哮留给她。', why: '原始咆哮无视减益免疫。' }],
      evidence: ['27:27 吼进黑皇杖，定住 3.4 秒。'],
    },
  ],
  blind_spots: ['录像里没有视野数据。'],
  game_plan: {
    why: '29:00 后团战溃败。',
    tempo_check: [
      {
        should: '团战把原始咆哮留给幻影刺客的黑皇杖。',
        actual: '你参加了 15 波团战，27:27 将她定住 3.4 秒。',
        evidence: ['27:27 吼进黑皇杖，定住 3.4 秒。'],
      },
      {
        should: '把 25:00 的领先转化为推塔。',
        actual: '25:00 领先到顶后 29:00 崩盘。',
        evidence: ['25:00 经济领先达到最高。'],
      },
    ],
    evidence: ['25:00 经济领先达到最高。'],
  },
};

const ruPayload = {
  verdict: 'Primal Roar не приберегли для Phantom Assassin.',
  highlights: [
    {
      title: 'Primal Roar сквозь BKB на 27:27',
      detail: 'На 27:27 вы оглушили Phantom Assassin на 3.4 с.',
      evidence: ['27:27 ульт сквозь BKB; оглушение 3.4 с.'],
    },
  ],
  findings: [
    {
      title: 'Ульт не по приоритетной цели',
      claim: 'Phantom Assassin нажала BKB 7 раз, и только на 27:27 вы её остановили.',
      actions: [{ when: 'Когда Phantom Assassin жмёт BKB', do: 'Держите Primal Roar для неё.', why: 'Ульт пробивает невосприимчивость.' }],
      evidence: ['27:27 ульт сквозь BKB; оглушение 3.4 с.'],
    },
  ],
  blind_spots: ['В реплее нет данных об обзоре.'],
  game_plan: {
    why: 'После 29:00 драки проигрывались.',
    tempo_check: [
      {
        should: 'Беречь ульт под BKB керри.',
        actual: 'Вы были в 15 драках, а на 27:27 остановили её на 3.4 с.',
        evidence: ['27:27 ульт сквозь BKB; оглушение 3.4 с.'],
      },
      {
        should: 'Реализовать пик на 25:00 в башни.',
        actual: 'Пик на 25:00, спад после 29:00.',
        evidence: ['Пик преимущества пришёлся на 25:00.'],
      },
    ],
    evidence: ['Пик преимущества пришёлся на 25:00.'],
  },
};

const esPayload = {
  verdict: 'No guardaste Primal Roar para Phantom Assassin.',
  highlights: [
    {
      title: 'Primal Roar a través de BKB al 27:27',
      detail: 'Al 27:27 aturdiste a Phantom Assassin durante 3.4 s.',
      evidence: ['27:27 lanzaste Roar sobre BKB; aturdimiento de 3.4 s.'],
    },
  ],
  findings: [
    {
      title: 'Primal Roar sobre el objetivo equivocado',
      claim: 'Phantom Assassin usó BKB 7 veces y solo al 27:27 la detuviste.',
      actions: [{ when: 'Cuando Phantom Assassin active BKB', do: 'Guarda Primal Roar para ella.', why: 'Atraviesa inmunidad a desventajas.' }],
      evidence: ['27:27 lanzaste Roar sobre BKB; aturdimiento de 3.4 s.'],
    },
  ],
  blind_spots: ['El replay no registra datos de visión.'],
  game_plan: {
    why: 'Después del 29:00 las peleas en equipo colapsaron.',
    tempo_check: [
      {
        should: 'Guardar Primal Roar para su BKB.',
        actual: 'Participaste en 15 peleas y al 27:27 la detuviste durante 3.4 s.',
        evidence: ['27:27 lanzaste Roar sobre BKB; aturdimiento de 3.4 s.'],
      },
      {
        should: 'Convertir el pico del 25:00 en torres.',
        actual: 'El pico fue al 25:00 y cayó tras el 29:00.',
        evidence: ['La ventaja alcanzó su pico al 25:00.'],
      },
    ],
    evidence: ['La ventaja alcanzó su pico al 25:00.'],
  },
};

describe('review multilingual translation', () => {
  it('extracts only translatable prose and preserves all structural fields on applyTranslation', () => {
    const extracted: any = extractTranslatable(baseReview);
    expect(extracted.highlights).toEqual([{ title: 'Roar through BKB at 27:27', detail: 'You stunned Phantom Assassin for 3.4 s at 27:27.', evidence: ['27:27 roared into BKB; stunned 3.4 s.'] }]);
    expect(extracted.findings[0]).toEqual({
      title: 'Roar on the wrong target',
      claim: 'Phantom Assassin used BKB 7 times and only 27:27 was stopped.',
      actions: [{ when: 'When Phantom Assassin pops BKB', do: 'Hold Roar for her.', why: 'Roar pierces spell immunity.' }],
      evidence: ['27:27 roared into BKB; stunned 3.4 s.'],
    });
    expect(extracted.game_plan.tempo_check[0]).toEqual({
      should: 'Keep Primal Roar for PA BKB in fights.',
      actual: 'You joined 15 fights, and 27:27 stopped her for 3.4 s.',
      evidence: ['27:27 roared into BKB; stunned 3.4 s.'],
    });

    const zh = applyTranslation(baseReview, zhPayload, 'zh')!;
    expect(zh.lang).toBe('zh');
    expect(zh.verdict).toBe(zhPayload.verdict);
    expect(zh.highlights[0]).toEqual({ title: zhPayload.highlights[0].title, detail: zhPayload.highlights[0].detail, evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: zhPayload.highlights[0].evidence[0] }] });
    expect(zh.findings[0].evidence[0]).toEqual({ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: zhPayload.findings[0].evidence[0] });
    expect(zh.findings[0].actions[0].items).toEqual(['blink']);
    expect(zh.game_plan.tempo_check[0]).toEqual({ phase: 'mid', should: zhPayload.game_plan.tempo_check[0].should, actual: zhPayload.game_plan.tempo_check[0].actual, evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '27:27', fact: zhPayload.game_plan.tempo_check[0].evidence[0] }] });
    expect(zh.game_plan.main_reason).toBe('team_play');
    expect(zh.game_plan.evidence[0].refs).toEqual(['window:beastmaster:2']);
    expect(zh.data_patch).toEqual(baseReview.data_patch);

    const ru = applyTranslation(baseReview, ruPayload, 'ru')!;
    expect(ru.lang).toBe('ru');
    expect(ru.game_plan.tempo_check[0].phase).toBe('mid');

    const es = applyTranslation(baseReview, esPayload, 'es')!;
    expect(es.lang).toBe('es');
    expect(es.verdict).toBe(esPayload.verdict);
    expect(es.game_plan.tempo_check[0].phase).toBe('mid');
  });

  it('rejects malformed translations, invented clock times, altered numbers/counts/durations/percentages, and invented vision claims', () => {
    expect(applyTranslation(baseReview, null, 'ru')).toBeNull();
    expect(applyTranslation(baseReview, { ...ruPayload, findings: [] }, 'ru')).toBeNull();
    // Fabricated clock time 19:19 not present in baseReview
    expect(applyTranslation(baseReview, { ...ruPayload, verdict: 'На 19:19 вы проиграли.' }, 'ru')).toBeNull();
    // Vision claim introduced in Russian or Spanish
    expect(applyTranslation(baseReview, { ...ruPayload, verdict: 'Враг видел вас на линии.' }, 'ru')).toBeNull();
    expect(applyTranslation(baseReview, { ...esPayload, verdict: 'El enemigo te vio en la línea.' }, 'es')).toBeNull();
    // Fabricated clock time in Spanish
    expect(applyTranslation(baseReview, { ...esPayload, verdict: 'Al 19:19 perdiste la pelea.' }, 'es')).toBeNull();
    // Altered count in claim (7 -> 9)
    expect(applyTranslation(baseReview, { ...ruPayload, findings: [{ ...ruPayload.findings[0], claim: 'Phantom Assassin нажала BKB 9 раз на 27:27.' }] }, 'ru')).toBeNull();
    // Altered duration in evidence (3.4 -> 9.4)
    expect(applyTranslation(baseReview, { ...ruPayload, findings: [{ ...ruPayload.findings[0], evidence: ['27:27 ульт сквозь BKB; оглушение 9.4 с.'] }] }, 'ru')).toBeNull();
    // Altered number in highlight or tempo_check
    expect(applyTranslation(baseReview, { ...zhPayload, highlights: [{ ...zhPayload.highlights[0], detail: '27:27 你将幻影刺客定住 9.9 秒。' }] }, 'zh')).toBeNull();
    expect(applyTranslation(baseReview, { ...zhPayload, game_plan: { ...zhPayload.game_plan, tempo_check: [{ ...zhPayload.game_plan.tempo_check[0], actual: '你参加了 18 波团战，27:27 定住 3.4 秒。' }, zhPayload.game_plan.tempo_check[1]] } }, 'zh')).toBeNull();
    // Codex P1 repro: altering damage value in evidence (300 -> 999999) is rejected
    const dmgBase = { ...baseReview, findings: [{ ...baseReview.findings[0], evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], clock: '10:00', fact: '10:00: 300 damage.' }] }] };
    const dmgOk = { ...ruPayload, findings: [{ ...ruPayload.findings[0], evidence: ['10:00: 300 урона.'] }] };
    const dmgBad = { ...ruPayload, findings: [{ ...ruPayload.findings[0], evidence: ['10:00: 999999 урона.'] }] };
    expect(applyTranslation(dmgBase, dmgOk, 'ru')).not.toBeNull();
    expect(applyTranslation(dmgBase, dmgBad, 'ru')).toBeNull();
    // Altered percentage (71% -> 72% or 71% -> 71)
    const pctBase = { ...baseReview, verdict: '71% of games.' };
    expect(applyTranslation(pctBase, { ...ruPayload, verdict: '71% игр.' }, 'ru')).not.toBeNull();
    expect(applyTranslation(pctBase, { ...ruPayload, verdict: '72% игр.' }, 'ru')).toBeNull();
    expect(applyTranslation(pctBase, { ...ruPayload, verdict: '71 игр.' }, 'ru')).toBeNull();
    // When sources are provided, verifyReview also enforces ref/moment checks and target-language CJK leak guards.
    expect(applyTranslation(baseReview, ruPayload, 'ru', { sources: [] })).toBeNull();
    const validSources = [
      { ref: 'cast:beastmaster:primal_roar:6', t: 1647, clock: '27:27', target_stunned_seconds: 3.4 },
      { ref: 'window:beastmaster:2', from: 1140, to: 1740, clocks: ['19:00', '25:00', '29:00'], count: 7, fights: 15 },
    ];
    expect(applyTranslation(baseReview, { ...esPayload, verdict: '原始咆哮没有留给 Phantom Assassin。' }, 'es', { sources: validSources })).toBeNull();
    expect(applyTranslation(baseReview, { ...esPayload, blind_spots: ['录像里没有视野数据。'] }, 'es', { sources: validSources })).toBeNull();
  });

  it('parses fenced and slightly broken JSON via jsonrepair', () => {
    expect(parseTranslationJson('```json\n{"zh": {"verdict": "ok",},}\n```')).toEqual({ zh: { verdict: 'ok' } });
    expect(parseTranslationJson('not json at all')).toBeNull();
  });

  it('translateReview translates into all remaining languages in one call, retries once if any language is missing, and never throws', async () => {
    let calls = 0;
    const out = await translateReview({
      review: baseReview,
      sourceLang: 'en',
      complete: async () => {
        calls += 1;
        return { text: JSON.stringify({ zh: zhPayload, ru: ruPayload, es: esPayload }), usage: { input: 500, output: 400 } };
      },
    });
    expect(calls).toBe(1);
    expect(Object.keys(out.reviews).sort()).toEqual(['es', 'ru', 'zh']);
    expect(out.usage).toEqual({
      input: 500,
      output: 400,
      input_uncached: null,
      cache_read: null,
      cache_write: null,
      source: 'provider_usage',
    });

    const asked: string[][] = [];
    const partial = await translateReview({
      review: baseReview,
      sourceLang: 'en',
      complete: async (o: any) => {
        const req = JSON.parse(o.messages[0].content);
        asked.push(Object.keys(req.target_languages));
        return asked.length === 1
          ? { text: JSON.stringify({ zh: zhPayload }), usage: { input: 200, output: 150 } }
          : { text: JSON.stringify({ ru: ruPayload, es: esPayload }), usage: { input: 150, output: 120 } };
      },
    });
    expect(asked).toEqual([['zh', 'ru', 'es'], ['ru', 'es']]);
    expect(Object.keys(partial.reviews).sort()).toEqual(['es', 'ru', 'zh']);
    expect(partial.usage).toEqual({
      input: 350,
      output: 270,
      input_uncached: null,
      cache_read: null,
      cache_write: null,
      source: 'provider_usage',
    });

    const failed = await translateReview({
      review: baseReview,
      sourceLang: 'en',
      complete: async () => { throw new Error('upstream down'); },
    });
    expect(failed.reviews).toEqual({});
  });
});

describe('reviewRunner cross-language translation fast-path', () => {
  const fixtureTrace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
  const MATCH = '9100904020';
  const call = (name: string, args: any, id: string) => ({ id, name, args });

  const zhSubmit = {
    verdict: '原始咆哮没有留给幻影刺客。',
    highlights: [
      {
        title: '27:27 隔着黑皇杖吼住她',
        detail: '27:27 你将幻影刺客定住 3.4 秒。',
        evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒。' }],
      },
    ],
    findings: [
      {
        title: '咆哮给错了目标',
        claim: '幻影刺客开了 7 次黑皇杖，只有 27:27 那次被定住。',
        actions: [{ when: '幻影刺客开启黑皇杖时', do: '把咆哮留给她。', why: '原始咆哮无视减益免疫。' }],
        evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒。' }],
      },
    ],
    game_plan: {
      main_reason: 'your_play',
      why: '幻影刺客开了 7 次黑皇杖，只有 27:27 那次被定住。',
      tempo_check: [
        {
          phase: 'mid',
          should: '把大招留给开黑皇杖的幻影刺客。',
          actual: '27:27 你将幻影刺客定住 3.4 秒。',
          evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒。' }],
        },
        {
          phase: 'late',
          should: '后期团战保留原始咆哮反制黑皇杖。',
          actual: '幻影刺客开了 7 次黑皇杖，咆哮必须留给她。',
          evidence: [{ refs: ['immunity:phantom_assassin'], fact: '幻影刺客开了 7 次黑皇杖。' }],
        },
      ],
      evidence: [{ refs: ['immunity:phantom_assassin'], fact: '幻影刺客开了 7 次黑皇杖。' }],
    },
    blind_spots: ['录像里没有视野数据。'],
  };

  const enTranslatedPayload = {
    verdict: 'Primal Roar was not saved for Phantom Assassin.',
    highlights: [
      {
        title: 'Roar through BKB at 27:27',
        detail: 'At 27:27 you stunned Phantom Assassin for 3.4 s.',
        evidence: ['27:27 roared into BKB; stunned 3.4 s.'],
      },
    ],
    findings: [
      {
        title: 'Roar used on the wrong target',
        claim: 'Phantom Assassin used BKB 7 times and only 27:27 was stopped.',
        actions: [{ when: 'When Phantom Assassin pops BKB', do: 'Hold Primal Roar for her.', why: 'Primal Roar pierces spell immunity.' }],
        evidence: ['27:27 roared into BKB; stunned 3.4 s.'],
      },
    ],
    game_plan: {
      why: 'Phantom Assassin used BKB 7 times and only 27:27 was stopped.',
      tempo_check: [
        {
          should: 'Hold Roar for Phantom Assassin BKB.',
          actual: 'At 27:27 you stunned Phantom Assassin for 3.4 s.',
          evidence: ['27:27 roared into BKB; stunned 3.4 s.'],
        },
        {
          should: 'Save Primal Roar for BKB in late fights.',
          actual: 'Phantom Assassin used BKB 7 times, so Primal Roar must be held for her.',
          evidence: ['Phantom Assassin used BKB 7 times.'],
        },
      ],
      evidence: ['Phantom Assassin used BKB 7 times.'],
    },
    blind_spots: ['Vision is not recorded in the replay.'],
  };

  const enFullSubmit = {
    ...enTranslatedPayload,
    highlights: [{ title: enTranslatedPayload.highlights[0].title, detail: enTranslatedPayload.highlights[0].detail, evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: enTranslatedPayload.highlights[0].evidence[0] }] }],
    findings: [{ ...enTranslatedPayload.findings[0], evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: enTranslatedPayload.findings[0].evidence[0] }] }],
    game_plan: {
      main_reason: 'your_play',
      why: enTranslatedPayload.game_plan.why,
      tempo_check: [
        { phase: 'mid', should: enTranslatedPayload.game_plan.tempo_check[0].should, actual: enTranslatedPayload.game_plan.tempo_check[0].actual, evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: enTranslatedPayload.game_plan.tempo_check[0].evidence[0] }] },
        { phase: 'late', should: enTranslatedPayload.game_plan.tempo_check[1].should, actual: enTranslatedPayload.game_plan.tempo_check[1].actual, evidence: [{ refs: ['immunity:phantom_assassin'], fact: enTranslatedPayload.game_plan.tempo_check[1].evidence[0] }] },
      ],
      evidence: [{ refs: ['immunity:phantom_assassin'], fact: enTranslatedPayload.game_plan.evidence[0] }],
    },
  };

  const makeDocs = () => {
    const map = new Map<string, any>();
    return {
      map,
      get: async (k: string) => map.get(k) ?? null,
      put: async (k: string, v: any) => { map.set(k, structuredClone(v)); },
      delete: async (k: string) => { map.delete(k); },
    };
  };

  it('translates from an existing verified review in another language in 1 call with 0 tool calls and re-verifies strictly', async () => {
    const docs = makeDocs();
    let translateCalls = 0;
    let investigateCalls = 0;
    const complete = vi.fn(async (o: any) => {
      if (!o.tools?.length && String(o.system ?? '').includes('Dota 2 coaching translator')) {
        translateCalls += 1;
        return { text: JSON.stringify({ en: enTranslatedPayload }), usage: { input: 600, output: 300, source: 'provider_usage' } };
      }
      const wantZh = String(o.system ?? '').includes('简体中文');
      const last = o.messages.at(-1);
      if (last.role === 'user') {
        investigateCalls += 1;
        return {
          toolCalls: [
            call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
            call('immunity_windows', { hero: 'phantom_assassin' }, 'b'),
          ],
          usage: { input: 1000, output: 200 },
        };
      }
      return { toolCalls: [call('submit_review', wantZh ? zhSubmit : enFullSubmit, 's')], usage: { input: 1200, output: 400 } };
    });

    const svc: any = createAgentService({
      traces: { get: async () => fixtureTrace },
      docs,
      models: {
        'deepseek-flash': { complete, name: 'deepseek-flash' },
        'kimi-k3.1-pro': { complete, name: 'kimi-k3.1-pro' },
      },
      defaultModel: 'deepseek-flash',
    });
    // 1. Generate zh review first (full investigation: 2 model calls).
    expect(await svc.run({ kind: 'review', matchId: MATCH, hero: 'beastmaster', lang: 'zh' })).toEqual({ status: 'ready' });
    expect(investigateCalls).toBe(1);
    expect(translateCalls).toBe(0);

    // 2. Request en review for exact same (match, hero, model, promptVersion) -> fast-path translation!
    expect(await svc.run({ kind: 'review', matchId: MATCH, hero: 'beastmaster', lang: 'en' })).toEqual({ status: 'ready' });
    expect(translateCalls).toBe(1);
    expect(investigateCalls).toBe(1); // zero new investigation calls!
    const enStatus = await svc.status(MATCH, 'beastmaster', 'en');
    expect(enStatus).toMatchObject({
      status: 'ready',
      tool_calls: 0,
      steps: 1,
      review: { lang: 'en', verdict: enTranslatedPayload.verdict },
    });

    // 3. Mismatched model ('kimi-k3.1-pro') must NOT reuse default ('deepseek-flash') peer review.
    expect(await svc.run({ kind: 'review', matchId: MATCH, hero: 'beastmaster', lang: 'en', model: 'kimi-k3.1-pro' })).toEqual({ status: 'ready' });
    expect(translateCalls).toBe(1); // still 1 — did not cross-translate!
    expect(investigateCalls).toBe(2);
  });

  it('falls back cleanly to full runDeepReview when translation fails verification or when translateEnabled is false', async () => {
    const docs = makeDocs();
    let translateCalls = 0;
    let enFullCalls = 0;
    const complete = vi.fn(async (o: any) => {
      if (!o.tools?.length && String(o.system ?? '').includes('Dota 2 coaching translator')) {
        translateCalls += 1;
        // Bad translation: hallucinates clock 19:19 and leaks Chinese characters into English review!
        return {
          text: JSON.stringify({ en: { ...enTranslatedPayload, verdict: '19:19 乱写的时间' } }),
          usage: { input: 250, output: 100, source: 'provider_usage' },
        };
      }
      const sys = String(o.system ?? '');
      const wantZh = sys.includes('简体中文');
      const wantRu = sys.includes('Russian') || sys.includes('русском');
      const last = o.messages.at(-1);
      if (last.role === 'user') {
        if (!wantZh && !wantRu) enFullCalls += 1;
        return {
          toolCalls: [
            call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
            call('immunity_windows', { hero: 'phantom_assassin' }, 'b'),
          ],
          usage: { input: 1000, output: 200, source: 'provider_usage' },
        };
      }
      const ruFullSubmit = {
        verdict: 'Primal Roar не приберегли для Phantom Assassin.',
        highlights: [],
        findings: [{
          title: 'Рёв',
          claim: 'Phantom Assassin нажала Black King Bar 7 раз.',
          actions: [{ when: 'Когда Phantom Assassin жмёт BKB', do: 'Берегите ульт для неё.', why: 'Пробивает BKB.' }],
          evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 ульт сквозь BKB, оглушение 3.4 с' }],
        }],
        game_plan: {
          main_reason: 'your_play',
          why: 'Phantom Assassin нажала Black King Bar 7 раз.',
          tempo_check: [
            { phase: 'mid', should: 'Беречь ульт.', actual: '27:27 ульт сквозь BKB оглушил на 3.4 с.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 ульт сквозь BKB, оглушение 3.4 с' }] },
            { phase: 'late', should: 'Держать цель.', actual: 'Phantom Assassin нажала Black King Bar 7 раз.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 ульт сквозь BKB, оглушение 3.4 с' }] },
          ],
          evidence: [],
        },
        blind_spots: ['Обзор'],
      };
      return {
        toolCalls: [call('submit_review', wantZh ? zhSubmit : wantRu ? ruFullSubmit : enFullSubmit, 's')],
        usage: { input: 1200, output: 400, source: 'provider_usage' },
      };
    });

    const svc: any = createAgentService({ traces: { get: async () => fixtureTrace }, docs, complete, model: 'deepseek-flash' });
    expect(await svc.run({ kind: 'review', matchId: MATCH, hero: 'beastmaster', lang: 'zh' })).toEqual({ status: 'ready' });

    // Translation fails verification -> falls back to full runDeepReview and succeeds,
    // retaining attempted translation usage and steps in the merged telemetry.
    expect(await svc.run({ kind: 'review', matchId: MATCH, hero: 'beastmaster', lang: 'en' })).toEqual({ status: 'ready' });
    expect(translateCalls).toBeGreaterThanOrEqual(1);
    expect(enFullCalls).toBe(1);
    const readyEn = await svc.status(MATCH, 'beastmaster', 'en');
    expect(readyEn).toMatchObject({
      status: 'ready',
      tool_calls: 2,
      steps: 2 + translateCalls,
      review: { lang: 'en', verdict: enFullSubmit.verdict },
      usage: {
        input: 2200 + translateCalls * 250,
        output: 600 + translateCalls * 100,
        source: 'provider_usage',
        stages: {
          translate: {
            input: translateCalls * 250,
            output: translateCalls * 100,
            steps: translateCalls,
          },
        },
      },
    });

    // With translateEnabled: false, skips translation completely on Russian request.
    const prevTranslateCalls = translateCalls;
    const svcNoTr: any = createAgentService({ traces: { get: async () => fixtureTrace }, docs, complete, model: 'deepseek-flash', translateEnabled: false });
    expect(await svcNoTr.run({ kind: 'review', matchId: MATCH, hero: 'beastmaster', lang: 'ru' })).toEqual({ status: 'ready' });
    expect(translateCalls).toBe(prevTranslateCalls);
  });

  it('preserves attempted translation usage and steps on fallback failure records', async () => {
    const docs = makeDocs();
    let trCalls = 0;
    const complete = vi.fn(async (o: any) => {
      if (!o.tools?.length && String(o.system ?? '').includes('Dota 2 coaching translator')) {
        trCalls += 1;
        return { text: 'not valid json', usage: { input: 300, output: 90, source: 'provider_usage' } };
      }
      const wantZh = String(o.system ?? '').includes('简体中文');
      if (wantZh) {
        const last = o.messages.at(-1);
        if (last.role === 'user') {
          return {
            toolCalls: [
              call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
              call('immunity_windows', { hero: 'phantom_assassin' }, 'b'),
            ],
            usage: { input: 900, output: 150, source: 'provider_usage' },
          };
        }
        return { toolCalls: [call('submit_review', zhSubmit, 's')], usage: { input: 1000, output: 300, source: 'provider_usage' } };
      }
      // Fallback investigation fails with no tool call / empty review.
      return { text: 'I cannot review this.', usage: { input: 400, output: 50, source: 'provider_usage' } };
    });

    const svc: any = createAgentService({ traces: { get: async () => fixtureTrace }, docs, complete, model: 'deepseek-flash' });
    expect(await svc.run({ kind: 'review', matchId: MATCH, hero: 'beastmaster', lang: 'zh' })).toEqual({ status: 'ready' });
    const res = await svc.run({ kind: 'review', matchId: MATCH, hero: 'beastmaster', lang: 'en' });
    expect(res.status).toBe('failed');
    const failedRec = [...docs.map.entries()].find(([k]) => k.endsWith('.job.json') && k.includes('.en.'))?.[1];
    expect(failedRec).toBeTruthy();
    expect(failedRec.state).toBe('failed');
    expect(trCalls).toBeGreaterThanOrEqual(1);
    expect(failedRec.steps).toBeGreaterThanOrEqual(trCalls + 1);
    expect(failedRec.usage?.input).toBeGreaterThanOrEqual(trCalls * 300 + 400);
    expect(failedRec.usage?.stages?.translate?.steps).toBe(trCalls);
  });
});
