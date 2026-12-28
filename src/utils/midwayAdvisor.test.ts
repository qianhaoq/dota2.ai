import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SUPPORTED_LANGS, deepseekLanguageLock } from '../../lib/aiLanguage.js';
import { createAdvisorChat } from '../../lib/agent/advisorHttp.js';
import { createMidwayService } from '../../lib/agent/midway/service.js';
import { createMidwayRouter } from '../../lib/agent/midway/router.js';
import { MIDWAY_TOOLS, parseMidwayBody } from '../../lib/agent/midway/advisor.js';
import { runMidwayTool } from '../../lib/agent/midway/tools.js';
import { validateReviewPostRequest } from '../../lib/matchReview/reviewRequestGuard.js';

const id = '9139904700';
const ask = { mode: 'ask', hero: 'sniper', lang: 'zh', question: '木偶王怎么打？' };
const review = { ...ask, mode: 'review', run: { id } };
const synthetic = 'sk-' + 'sentinel'.repeat(3);

const getMatchDetail = vi.fn(async (match_id: number) => ({
  match_id, lobby_type: 12, game_mode: String(match_id) === id ? 19 : 22,
  start_time: 1797148796, human_players: 4, duration: 2262, od_data: { has_parsed: true },
  players: [2, 105, 98, 35].map((hero_id, player_slot) => ({
    hero_id, player_slot, item_neutral: 12422,
    account_id: 123456789, personaname: 'PRIVATE', chat: ['UNTRUSTED'],
    ...(hero_id === 35 ? { level: 27, deaths: 8, damage: { npc_dota_boss_cogliacci: 63873 } } : {}),
  })),
}));

const service = createMidwayService({ getMatchDetail, search: null, live: false });
const answer = (body: object, complete: Function, signal = new AbortController().signal, onEvent?: (e: any) => void): Promise<any> =>
  service.answer({ body: service.parse(body), complete, signal, ...(onEvent ? { onEvent } : {}) });

/** Build a scripted mock `complete` that executes a list of tool calls then outputs final prose. */
function scriptedComplete(toolCalls: Array<{ name: string; args: object }>, replyText: string, { stream = false } = {}) {
  let step = 0;
  return vi.fn(async (opts: any) => {
    if (step === 0 && toolCalls.length) {
      step += 1;
      return {
        text: '',
        toolCalls: toolCalls.map((c, i) => ({ id: `c${i}`, name: c.name, args: c.args })),
        usage: { input: 900, output: 45 },
      };
    }
    step += 1;
    if (stream && typeof opts?.onDelta === 'function') {
      opts.onDelta(replyText);
    }
    return { text: replyText, toolCalls: [], usage: { input: 1600, output: 120 } };
  });
}

afterEach(() => { vi.clearAllMocks(); });

describe('AI-Native PvE advisor input & tool boundary', () => {
  it('canonicalizes input, preserves 7-digit damage, redacts 9+ digit IDs, and rejects invalid requests before spending', () => {
    expect(parseMidwayBody({ ...ask, lang: 'xx', run: { id } })).toMatchObject({ lang: 'en', run: null });
    expect(parseMidwayBody({ ...review, run: { id: 'https://www.opendota.com/matches/' + id } }).run?.id).toBe(id);
    expect(parseMidwayBody({ ...ask, question: '打了 1200000 伤害，ID 9139904700' }).question).toBe('打了 1200000 伤害，ID …');
    // Accepts up to 3 unique valid Midway teammates in ask mode, ignores self/unknowns, strips in review mode.
    expect(parseMidwayBody({ ...ask, squad: ['axe', 'sniper', 'lion', 'dazzle', 'invoker', 'lina'] }).squad)
      .toEqual(['axe', 'dazzle', 'invoker']);
    expect(parseMidwayBody({ ...review, squad: ['axe'] }).squad).toEqual([]);
    for (const extra of [
      { hero: 'lion' }, { hero: '__proto__' }, { mode: 'deep' }, { question: ' ' }, { question: 'a'.repeat(601) },
    ]) expect(parseMidwayBody({ ...ask, ...extra }).error).toBeTruthy();
    for (const run of [
      {}, { stage: 'constructor' }, { stage: ['rooms'] }, { notes: 'a'.repeat(1201) },
      { difficulty: 'N5' }, { difficulty: 'N6', id }, { id: 'https://evil.test/matches/' + id },
    ]) expect(parseMidwayBody({ ...review, run }).error).toBeTruthy();
  });

  it.each(SUPPORTED_LANGS)('sends a compact turn-1 brief with all 8 tools and enforces language lock in %s', async (lang) => {
    const replies: Record<string, string> = {
      en: 'Start with Training Scope and keep moving in short bursts around the spotlight.',
      zh: '开局优先拿训练瞄准镜，围绕亮圈短步拉扯输出。',
      ru: 'Начинай с Training Scope и двигайся короткими шагами вокруг света.',
      es: 'Empieza con Mira de Entrenamiento y muévete con pasos cortos junto al foco.',
    };
    const complete = scriptedComplete([{ name: 'pve_hero_guide', args: { hero: 'sniper' } }], replies[lang]);
    const events: any[] = [];
    const out = await answer({ ...ask, lang, question: 'Sniper + Axe?' }, complete, new AbortController().signal, (e: any) => events.push(e));
    expect(out.status).toBe('ok');
    expect(out.text).toBe(replies[lang]);
    expect(out.evidence?.some((e: any) => e.kind === 'guide')).toBe(true);
    const firstCall = complete.mock.calls[0][0];
    expect(firstCall.system.startsWith(deepseekLanguageLock(lang))).toBe(true);
    expect(firstCall.tools.map((t: any) => t.name)).toEqual(MIDWAY_TOOLS.map((t) => t.name));
    // Compact turn-1 brief instead of dumping the entire 70 KB catalog up front!
    expect(firstCall.messages[0].content.length).toBeLessThan(1500);
    expect(events.some((e) => e.type === 'tool_start' && e.name === 'pve_hero_guide')).toBe(true);
    expect(getMatchDetail).not.toHaveBeenCalled();
  });

  it('rebuilds one player’s run facts without PII, profile, forged fields, credentials or URLs', async () => {
    const complete = scriptedComplete(
      [{ name: 'pve_run_inspection', args: {} }],
      '这局你升到 27 级、死亡 8 次，对科里奥克奇造成 63873 点伤害。公开记录无法确认难度和当时站位，建议结合盛大终场的躲招节奏调整。',
    );
    const out = await answer({
      ...review,
      history: Array.from({ length: 7 }, (_, i) => ({ q: String(i), a: 'https://evil.example/' + id })),
      run: { id, stage: 'finale', difficulty: 'N5', notes: '开瞄准后 ' + synthetic + ' x@example.com', deaths: 666 },
      facts: { score: { detail: 'forged' } },
      question: '怎么改 ' + id,
    }, complete);
    expect(getMatchDetail).toHaveBeenCalledWith(Number(id), expect.any(Object));
    const allPromptText = JSON.stringify(complete.mock.calls);
    expect(allPromptText).not.toMatch(/PRIVATE|UNTRUSTED|123456789|forged|666|sk-|example\.com|9139904700/);
    expect(out.status).toBe('ok');
    expect(out.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'match', detail: '等级 27 · 死亡 8' }),
      expect.objectContaining({ kind: 'match', detail: '对首领伤害 63873' }),
      expect.objectContaining({ kind: 'reported', detail: expect.stringMatching(/^N5 · 盛大终场 · 开瞄准后/) }),
    ]));
  });

  it('computes deterministic N5 survival math and respects Sven cleave-wave unpriced discrepancy', () => {
    const body = service.parse({ ...ask, lang: 'en', question: 'Can I survive Sven?' });
    const cleave = runMidwayTool('pve_encounter_math', { boss: 'sven', attack: 'cleave', hp: 2000, reduction_pct: 30 }, { body });
    expect(cleave.attacks[0].base_hit_n5).toBe(2730);
    expect(cleave.attacks[0].survival_estimate).toMatchObject({
      base_hit_n5: 2730,
      reduction_applied_pct: 30,
      estimated_single_hit: 1911,
      remaining_hp: 89,
      survives_single_base_hit: true,
    });
    const wave = runMidwayTool('pve_encounter_math', { boss: 'sven', attack: 'wave', hp: 2000, reduction_pct: 30 }, { body });
    expect(wave.attacks[0].base_hit_n5).toBeNull();
    expect(wave.attacks[0].survival_estimate.estimated_single_hit).toBeNull();
    expect(wave.gaps.some((g: string) => g.includes('unpriced'))).toBe(true);

    // Pure piercing Encore wheels ignore reduction %.
    const wheel = runMidwayTool('pve_encounter_math', { move: 'wheels', phase: 'encore', hp: 1950, reduction_pct: 60 }, { body });
    expect(wheel.survival_estimate).toMatchObject({
      base_hit_n5: 2000,
      reduction_applied_pct: 0,
      estimated_single_hit: 2000,
      remaining_hp: -50,
      survives_single_base_hit: false,
      hp_shortfall: 51,
    });
  });

  it('compares rolled souvenirs with official tooltips and analyzes 4-hero squad synergy', () => {
    const body = service.parse({
      ...ask,
      roll: ['gatling_core', 'tailwind', 'not_an_item', 'frosty_locket', 'tailwind'],
      squad: ['axe', 'dazzle', 'invoker'],
    });
    expect(body.roll).toEqual(['gatling_core', 'tailwind']);
    const cmp = runMidwayTool('pve_souvenir_compare', {}, { body });
    expect(cmp.souvenirs).toHaveLength(2);
    expect(cmp.souvenirs[0].in_game_tooltip).toContain('移动会移除所有层数');
    expect(cmp.souvenirs[0].tactical_play).toContain('移动会清空攻速层数');
    const sq = runMidwayTool('pve_squad_analysis', {}, { body });
    expect(sq.squad_size).toBe(4);
    expect(sq.members.map((m: any) => m.key)).toEqual(['sniper', 'axe', 'dazzle', 'invoker']);
    expect(sq.gaps).toContain('no_squad_win_rate_data_exists_for_hero_combinations');
  });

  it('refuses unrelated heroes and non-Midway matches without invoking the model', async () => {
    const complete = vi.fn();
    expect(await answer({ ...review, hero: 'lina' }, complete)).toEqual({ status: 'hero_mismatch' });
    expect(await answer({ ...review, run: { id: '9091400302' } }, complete)).toEqual({ status: 'not_midway' });
    expect(complete).not.toHaveBeenCalled();
  });

  it('blocks fabricated numbers, epistemic overclaims, and ungrounded reviews after 1 repair round', async () => {
    // 1. Review without calling pve_run_inspection -> repair -> still not called -> fails closed.
    const noRun = vi.fn(async () => ({ text: '记得跟灯躲钩子。', toolCalls: [] }));
    const outNoRun = await answer({ ...review, run: { stage: 'encore' } }, noRun);
    expect(outNoRun.status).toBe('unsupported_answer');
    expect(noRun).toHaveBeenCalledTimes(2);

    // 2. Model invents N5 confirmation on unverified scoreboard -> repaired cleanly on round 2.
    let turn = 0;
    const repairable = vi.fn(async () => {
      turn += 1;
      if (turn === 1) return { text: '', toolCalls: [{ id: 'r1', name: 'pve_run_inspection', args: {} }] };
      if (turn === 2) return { text: '公开记录确认这局是 N5，你打了 63873 伤害。', toolCalls: [] };
      return { text: '你在对局中对科里奥克奇造成了 63873 点伤害，公开记分板无法确认难度，下次注意保命装时机。', toolCalls: [] };
    });
    const repaired = await answer(review, repairable);
    expect(repaired.status).toBe('ok');
    expect(repaired.repair_rounds).toBe(1);
    expect(repaired.text).toContain('63873');
    expect(repaired.text).toContain('无法确认难度');

    // 3. Persistent epistemic violation (Luck 12% drop rate) after repair -> fails closed.
    let luckTurn = 0;
    const badLuck = vi.fn(async () => {
      luckTurn += 1;
      if (luckTurn === 1) return { text: '', toolCalls: [{ id: 'e1', name: 'pve_exchange_planner', args: { points: 6, goal: 'fortune' } }] };
      return { text: '点满 6 点运气可以直接提供 12% 掉率，保证开局拿到想要的纪念品。', toolCalls: [] };
    });
    const outLuck = await answer({ ...ask, question: '6 点运气能保证开局出核心纪念品吗？' }, badLuck);
    expect(outLuck.status).toBe('unsupported_answer');
  });

  it('attaches verified replay kit & direct damage ONLY when match fingerprint agrees with the checked N5 win', async () => {
    const match = {
      match_id: 9142103400, start_time: 1797205935, duration: 2715, lobby_type: 12, game_mode: 19,
      radiant_win: true, od_data: { has_parsed: true },
      players: [35, 72, 128, 104].map((hero_id, player_slot) => ({ hero_id, player_slot, item_neutral: 12422 })),
    };
    const run = { id: String(match.match_id), difficulty: 'N5' };
    const inspect = async (hero: string, patch = {}) => {
      const s = createMidwayService({ getMatchDetail: async () => ({ ...match, ...patch }), live: false });
      const complete = scriptedComplete([{ name: 'pve_run_inspection', args: {} }], '已核对本局 N5 录像与装备记录。');
      const out: any = await s.answer({ body: s.parse({ ...review, hero, run }), complete, signal: new AbortController().signal });
      const toolMsg = complete.mock.calls[1]?.[0]?.messages.find((m: any) => m.role === 'tool');
      return { out, payload: toolMsg ? JSON.parse(toolMsg.content) : null };
    };

    const sniper = await inspect('sniper');
    expect(sniper.out.status).toBe('ok');
    expect(sniper.payload.match.difficulty_verified).toBe('N5');
    expect(sniper.payload.match.verified_replay_battles).toHaveLength(3);
    const fights = sniper.payload.match.verified_replay_battles;
    expect(fights[2].direct_damage[0]).toMatchObject({ source: '暗杀', amount: 47864, share_of_direct_pct: 83 });
    expect(fights[1].direct_damage).toContainEqual({ source: '暗杀', amount: 2874, share_of_direct_pct: 23.2 });
    // Preserves exact equipmentRecord label + detail so CoachSource renders interactive socket Inventory!
    expect(sniper.out.evidence.some((e: any) => e.kind === 'match' && e.label.includes('#9142103400') && e.detail.includes('镶嵌未记录'))).toBe(true);

    // Mutating duration/start/win revokes verified replay attachment.
    for (const patch of [{ duration: 2714 }, { start_time: match.start_time + 1 }, { radiant_win: false }]) {
      const unverified = await inspect('sniper', patch);
      expect(unverified.payload.match.difficulty_verified).toBeNull();
      expect(unverified.payload.match.verified_replay_battles).toBeUndefined();
    }
  });

  it('stops cleanly on abort signal', async () => {
    const ac = new AbortController();
    const complete = vi.fn(async () => {
      ac.abort();
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    });
    await expect(answer(review, complete, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(complete).toHaveBeenCalledOnce();
  });
});

describe('event HTTP surface', () => {
  const logs: string[] = [];
  const baseAnswer = '开局优先拿训练瞄准镜，跟灯短步走位躲钩子。';
  const complete = vi.fn(async (opts: any) => {
    const hasTool = opts.messages.some((m: any) => m.role === 'tool');
    if (!hasTool) return { text: '', toolCalls: [{ id: 'c1', name: 'pve_hero_guide', args: { hero: 'sniper' } }] };
    if (typeof opts.onDelta === 'function') opts.onDelta(baseAnswer);
    return { text: baseAnswer, toolCalls: [] };
  });
  const paid = vi.fn(async (opts: any) => {
    const hasTool = opts.messages.some((m: any) => m.role === 'tool');
    if (!hasTool) return { text: '', toolCalls: [{ id: 'c2', name: 'pve_run_inspection', args: {} }] };
    return { text: '本局你升到 27 级、死亡 8 次，对科里奥克奇造成 63873 点伤害。', toolCalls: [] };
  });
  const acquire = vi.fn(() => ({ ok: true }));
  const byok = vi.fn((_key: string) => ({ complete: paid }));
  let server: any;
  let base: string;
  const post = (ip: string, body: object, headers: Record<string, string> = {}, path = '/chat') =>
    fetch(base + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-ip': ip, ...headers }, body: JSON.stringify(body),
    });
  const sse = async (res: Response) => {
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('cache-control')).toBe('no-store');
    return (await res.text()).split('\n\n').filter((f) => f.startsWith('data: ')).map((f) => JSON.parse(f.slice(6)));
  };
  beforeAll(() => {
    const express = createRequire(import.meta.url)('express');
    const app = express();
    app.use(express.json());
    const guard = validateReviewPostRequest;
    const resolveClientIp = (req: any) => req.headers['x-test-ip'] ?? 'reader';
    const chat = createAdvisorChat({
      resolveClientIp, complete, guard, byok, chatCallerDailyMax: 1,
      log: (msg: string) => logs.push(msg), llm: { acquire },
    });
    const html = () => '<html><head><title>old</title></head><body><div id="root"></div></body></html>';
    app.use(createMidwayRouter({ service, chat, resolveClientIp, guard, html }));
    server = app.listen(0);
    base = 'http://127.0.0.1:' + server.address().port + '/api/pve';
  });
  afterAll(() => server?.close());

  it('shares localized hero metadata without forwarding the match or unapproved query fields', async () => {
    const url = new URL('/pve?lang=zh&hero=sniper&match=' + id + '&notes=private&roll=drum_magazine,constructor&internal=1', base);
    const html = await (await fetch(url)).text();
    expect(html).toContain('迷乱奇境 · 木偶王 N5 · 狙击手');
    expect(html).toContain('侧翼机枪');
    expect(html).toContain('https://dota2.ai/pve?hero=sniper&amp;lang=zh&amp;roll=drum_magazine');
    expect(html).not.toMatch(/old|private|9139904700|constructor|internal/);
    expect(complete).not.toHaveBeenCalled();
  });

  it('guards discovery and chat before budgets, including malformed BYOK', async () => {
    for (const path of ['/updates/sniper', '/chat']) {
      expect((await post('cross', ask, { Origin: 'https://other.example' }, path)).status).toBe(403);
      expect((await post('cross', ask, { 'Content-Type': 'text/plain' }, path)).status).toBe(415);
    }
    expect((await post('cross', ask, { 'X-DeepSeek-Api-Key': 'invalid' })).status).toBe(400);
    expect((await post('cross', { ...ask, hero: 'lion' })).status).toBe(400);
    expect(acquire).not.toHaveBeenCalled();
    expect(byok).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('streams tool step, text delta, and server-owned evidence in SSE, refunds failed turns, and shares the daily limit', async () => {
    complete.mockResolvedValueOnce({ text: '', toolCalls: [] });
    const failFrames = await sse(await post('ok', ask));
    expect(failFrames).toEqual([{ error: 'unsupported_answer' }, { done: true }]);

    const okFrames = await sse(await post('ok', ask, { origin: new URL(base).origin }));
    expect(okFrames).toContainEqual({ step: { tool: 'pve_hero_guide', args: { hero: 'sniper' }, about: '狙击手' } });
    expect(okFrames).toContainEqual({ delta: baseAnswer });
    expect(okFrames).toContainEqual({ evidence: expect.arrayContaining([expect.objectContaining({ kind: 'guide' })]) });
    expect(okFrames.at(-1)).toEqual({ done: true });

    const refused = await post('ok', ask);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'caller_daily_cap' });
    expect(acquire).toHaveBeenCalledTimes(2);
    expect(logs.join(' ')).not.toContain(ask.question);
  });

  it('honors shared cost admission before calling the model', async () => {
    acquire.mockReturnValueOnce({ ok: false, reason: 'cost_guard', retryAfterSec: 45 } as any);
    const refused = await post('budget', ask);
    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toBe('45');
    expect(complete).not.toHaveBeenCalled();
  });

  it('keeps the BYOK header out of context/logs, never charges or retries on the site model', async () => {
    const headers = { 'X-DeepSeek-Api-Key': synthetic };
    const frames = await sse(await post('byok', review, headers));
    expect(frames.some((f) => Array.isArray(f.evidence) && f.evidence.some((e: any) => e.kind === 'match'))).toBe(true);
    expect(byok.mock.calls[0][0]).toBe(synthetic);
    paid.mockRejectedValueOnce(new Error(synthetic));
    const failure = await sse(await post('byok', review, headers));
    expect(failure).toEqual([{ error: 'failed' }, { done: true }]);
    expect(JSON.stringify({ logs, frames, failure, context: paid.mock.calls })).not.toContain(synthetic);
    expect(complete).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
  });
});
