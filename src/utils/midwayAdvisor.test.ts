import { createRequire } from 'node:module';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SUPPORTED_LANGS, deepseekLanguageLock } from '../../lib/aiLanguage.js';
import { createAdvisorChat } from '../../lib/agent/advisorHttp.js';
import { createMidwayService } from '../../lib/agent/midway/service.js';
import { priorities } from '../../lib/agent/midway/data.js';
import { createMidwayRouter } from '../../lib/agent/midway/router.js';
import { MIDWAY_PLAN, MIDWAY_REPAIR, parseMidwayBody } from '../../lib/agent/midway/advisor.js';
import { validateReviewPostRequest } from '../../lib/matchReview/reviewRequestGuard.js';

const id = '9139904700';
const ask = { mode: 'ask', hero: 'sniper', lang: 'zh', question: '木偶王怎么打？' };
const review = { ...ask, mode: 'review', run: { id } };
const plan = (refs = ['sniper_boss'], extra?: string, actions = ['focus_regroup']) => ({
  toolCalls: [{ name: MIDWAY_PLAN.name, args: { refs, actions, ...(extra == null ? {} : { advice: extra }) } }],
});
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
const answer = (body: object, complete: Function, signal = new AbortController().signal) =>
  service.answer({ body: service.parse(body), complete, signal });
function adviceOf(result: Awaited<ReturnType<typeof answer>>) {
  if (result.status !== 'ok' || !('text' in result)) throw new Error('missing verified event advice');
  return result.text;
}

afterEach(() => { vi.clearAllMocks(); });

describe('event advisor evidence boundary', () => {
  it('canonicalizes input and rejects invalid or excessive requests before spending', () => {
    expect(parseMidwayBody({ ...ask, lang: 'xx', run: { id } })).toMatchObject({ lang: 'en', run: null });
    expect(parseMidwayBody({ ...review, run: { id: 'https://www.opendota.com/matches/' + id } }).run?.id).toBe(id);
    for (const extra of [
      { hero: 'lion' }, { hero: '__proto__' }, { mode: 'deep' }, { question: ' ' }, { question: 'a'.repeat(601) },
    ]) expect(parseMidwayBody({ ...ask, ...extra }).error).toBeTruthy();
    for (const run of [
      {}, { stage: 'constructor' }, { stage: ['rooms'] }, { notes: 'a'.repeat(1201) },
      { difficulty: 'N5' }, { difficulty: 'N6', id }, { id: 'https://evil.test/matches/' + id },
    ]) expect(parseMidwayBody({ ...review, run }).error).toBeTruthy();
  });

  it.each(SUPPORTED_LANGS)('makes only localized guide facts and legal choices available in %s', async lang => {
    const complete = vi.fn(async (_: any) => plan());
    const out = await answer({ ...ask, lang, question: 'Sniper + Axe?' }, complete);
    expect(out).toMatchObject({ status: 'ok', evidence: [{ kind: 'guide' }] });
    const input = complete.mock.calls[0][0];
    expect(input.system.startsWith(deepseekLanguageLock(lang))).toBe(true);
    expect(input.tools).toEqual([MIDWAY_PLAN]);
    const context = JSON.parse(input.messages[0].content);
    expect(adviceOf(out)).toEqual(priorities.focus_regroup[lang]);
    for (const [key, row] of Object.entries(priorities)) {
      expect(Object.keys(row).sort()).toEqual([...SUPPORTED_LANGS].sort());
      expect(row[lang].length).toBeGreaterThan(20);
      expect(context.priorities[key]).toBe(row[lang]);
    }
    expect(context.facts.axe_boss).toBeDefined();
    expect(context.starting_souvenirs).toHaveLength(16);
    expect(context.facts.score).toBeUndefined();
    expect(context.facts.reported).toBeUndefined();
    expect(getMatchDetail).not.toHaveBeenCalled();
  });

  it('rebuilds one player’s facts without profile, client-supplied stats, credentials or URL', async () => {
    const complete = vi.fn(async (_: any) => plan(['score', 'boss_log_0', 'reported', 'score']));
    const out = await answer({
      ...review, history: Array.from({ length: 7 }, (_, i) => ({ q: String(i), a: 'https://evil.example/' + id })),
      run: { id, stage: 'finale', difficulty: 'N5', notes: '开瞄准后 ' + synthetic + ' x@example.com', deaths: 666 },
      facts: { score: { detail: 'forged' } }, question: '怎么改 ' + id,
    }, complete);
    expect(getMatchDetail).toHaveBeenCalledWith(Number(id), expect.any(Object));
    const raw = complete.mock.calls[0][0].messages[0].content;
    expect(raw).not.toMatch(/PRIVATE|UNTRUSTED|123456789|forged|666|sk-|example|9139904700/);
    const context = JSON.parse(raw);
    expect(context.history.map((h: any) => h.q)).toEqual(['3', '4', '5', '6']);
    expect(context.facts.axe_start).toBeDefined();
    expect(context.facts.inventory).toBeUndefined();
    expect(out).toMatchObject({ status: 'ok', evidence: [
      { kind: 'match', detail: '等级 27 · 死亡 8' },
      { kind: 'match', detail: '对首领伤害 63873' },
      { kind: 'reported', detail: expect.stringMatching(/^N5 · 盛大终场 · 开瞄准后/) },
    ] });
  });

  it('provides checked triggers for the selected hero’s choices and keeps hypothetical rolls out of reviews', async () => {
    const roll = ['gatling_core', 'tailwind', 'not_an_item', 'frosty_locket', 'tailwind', '__proto__'];
    const complete = vi.fn(async (_: any) => plan(['drop_gatling_core', 'drop_tailwind'], undefined, ['drop_tailwind', 'drop_gatling_core']));
    const out = await answer({ ...ask, roll }, complete);
    expect(out.status).toBe('ok');
    const context = JSON.parse(complete.mock.calls[0][0].messages[0].content);
    expect(context.options_to_compare).toEqual(['drop_gatling_core', 'drop_tailwind']);
    const expected = [context.facts.drop_tailwind, context.facts.drop_gatling_core];
    expect(adviceOf(out)).toBe(expected.map(f => f.label + '\n' + f.detail).join('\n\n'));
    expect(context.facts.drop_gatling_core.detail).toContain('移动会清空攻速层数');
    expect(context.facts.drop_frosty_locket).toBeUndefined();
    expect(parseMidwayBody({ ...review, roll }).roll).toEqual([]);
  });

  it('can review a recollection without synthesizing a match, and accepts a JSON-only adapter', async () => {
    const complete = vi.fn(async () => ({ text: JSON.stringify(plan(['reported']).toolCalls[0].args) }));
    const out = await answer({ ...review, run: { stage: 'encore', notes: '灯灭了' } }, complete);
    expect(out).toMatchObject({ status: 'ok', evidence: [{ kind: 'reported', detail: '安可 · 灯灭了' }] });
    expect(getMatchDetail).not.toHaveBeenCalled();
  });

  it('only ranks guide content and never narrates unsupported observations, even with a valid run ref', async () => {
    const run = { stage: 'encore' };
    const claims = ['Sniper died repeatedly during Encore. Stay near the lantern next time.',
      'The squad wiped because Axe was out of position.', '安可阶段斧王站位失误导致全队团灭。'];
    const valid = plan(['reported'], undefined, ['focus_knives', 'sniper_boss']);
    const args = valid.toolCalls[0].args;
    for (const invalid of [
      ...claims.flatMap(advice => [
        { text: JSON.stringify({ refs: ['reported'], advice }) },
        plan(['reported'], advice), plan(['reported'], undefined, [advice]),
      ]),
      ...['reported', 'score', 'inventory', 'team', 'sample_final', 'toString', '__proto__', 'axe_boss', ''].map(
        key => plan(['reported'], undefined, [key])),
      { text: JSON.stringify({ ...args, actions: [] }) },
      { text: JSON.stringify({ ...args, actions: ['encore', 'encore'] }) },
      { text: JSON.stringify({ ...args, actions: ['finale', 'encore', 'sniper_boss', 'sniper_build'] }) },
      { text: JSON.stringify({ ...args, refs: ['focus_knives'] }) },
      { toolCalls: [...valid.toolCalls, ...valid.toolCalls] },
    ]) {
      const complete = vi.fn(async () => invalid);
      const out = await answer({ ...review, run }, complete);
      expect(out.status).toBe('unsupported_answer');
      expect(out).not.toHaveProperty('text');
      expect(complete).toHaveBeenCalledTimes(2);
    }
    const ok = await answer({ ...review, run }, vi.fn(async () => ({ ...valid, text: claims[0] })));
    expect(ok).toMatchObject({ status: 'ok', evidence: [{ kind: 'reported', detail: '安可' }] });
    expect(adviceOf(ok)).toContain(priorities.focus_knives.zh + '\n\n狙击手 · 木偶王战的分工\n');
    expect(adviceOf(ok)).not.toContain(claims[0]);
    expect(getMatchDetail).not.toHaveBeenCalled();
  });

  it('cannot promote a real score or a reported note from the evidence panel into advice', async () => {
    for (const key of ['reported', 'score', 'boss_log_0', 'team', 'outcome']) {
      const complete = vi.fn(async () => plan([key], undefined, [key]));
      const out = await answer({ ...review, run: { id, notes: 'UNVERIFIED' } }, complete);
      expect(out.status).toBe('unsupported_answer');
      expect(out).not.toHaveProperty('text');
    }
  });

  it('supplies actual recipes and keeps short aliases from matching unrelated words', async () => {
    const complete = vi.fn(async (_: any) => plan(['recipe_dc_ballista'], undefined, ['recipe_dc_ballista']));
    const out = await answer({ ...ask, question: 'What about attack speed if I play with Dawnbreaker?' }, complete);
    const { facts } = JSON.parse(complete.mock.calls[0][0].messages[0].content);
    expect(facts.arc_warden_start).toBeUndefined();
    expect(facts.dazzle_start).toBeUndefined();
    expect(facts.dawnbreaker_start).toBeDefined();
    expect(adviceOf(out)).toBe('弩炮\n魔力箭袋 + 魔龙枪');
    expect(out).toMatchObject({ status: 'ok', evidence: [
      { kind: 'guide', label: '弩炮', detail: '魔力箭袋 + 魔龙枪' },
    ] });
  });

  it('refuses unrelated heroes and matches without invoking the assistant', async () => {
    const complete = vi.fn();
    expect(await answer({ ...review, hero: 'lina' }, complete)).toEqual({ status: 'hero_mismatch' });
    expect(await answer({ ...review, run: { id: '9091400302' } }, complete)).toEqual({ status: 'not_midway' });
    expect(complete).not.toHaveBeenCalled();
  });

  it('repairs once and never sends invented claims, broken references or a review without evidence', async () => {
    for (const invalid of [
      { text: 'raw answer' }, plan(), plan([]), plan(['made_up']), plan(['__proto__']), plan(['inventory']),
      { ...plan(['score']), truncated: true },
      ...['你死了八次', 'You died twice.', 'Ты погиб дважды.', 'Moriste dos veces.', '你造成了 1111 点伤害。',
        '狙击手的输出量已经不是瓶颈，死在最后一段才是问题。', 'Your damage was too low.', 'You stood in the wrong place.',
        '<em>over</em>', 'https://example.com', synthetic].map(a => plan(['score'], a)),
    ]) {
      const complete = vi.fn(async (_: any) => invalid);
      const out = await answer(review, complete);
      expect(out.status).toBe('unsupported_answer');
      expect(complete).toHaveBeenCalledTimes(2);
      expect(complete.mock.calls[1][0].messages.at(-1).content).toBe(MIDWAY_REPAIR);
      expect(out).not.toHaveProperty('text');
    }
    const good = vi.fn().mockResolvedValueOnce(plan(['x'])).mockResolvedValueOnce(plan(['score']));
    expect(await answer(review, good)).toMatchObject({ status: 'ok', evidence: [{ kind: 'match' }] });
  });

  it('stops after a disconnect, including one during repair', async () => {
    const ac = new AbortController();
    const complete = vi.fn(async () => { ac.abort(); return plan([]); });
    await expect(answer(review, complete, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(complete).toHaveBeenCalledOnce();
  });
});

describe('event HTTP surface', () => {
  const logs: string[] = [];
  const complete = vi.fn(async (_: any) => plan());
  const paid = vi.fn(async (_: any) => plan(['score']));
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
    return (await res.text()).split('\n\n').filter(f => f.startsWith('data: ')).map(f => JSON.parse(f.slice(6)));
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
    expect(html).toContain('训练瞄准镜');
    expect(html).toContain('https://dota2.ai/pve?hero=sniper&amp;lang=zh&amp;roll=drum_magazine');
    expect(html).toContain('property="og:image" content="https://dota2.ai/midway-22899be7.png"');
    expect(html).toContain('name="twitter:image" content="https://dota2.ai/midway-22899be7.png"');
    expect(html).not.toMatch(/old|private|9139904700|constructor|internal/);
    expect(html).toContain('id="root"');
    const fallback = await (await fetch(new URL('/pve?hero=%3Cscript%3E&lang=bogus', base))).text();
    const defaultPreview = await (await fetch(new URL('/pve', base))).text();
    expect(fallback).toContain('Midway of Madness');
    expect(fallback).toContain('property="og:url" content="https://dota2.ai/pve?lang=en"');
    expect(fallback).toBe(defaultPreview);
    expect(fallback).not.toMatch(/\bscript\b|bogus/i);
    expect(getMatchDetail).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });

  it('returns only the allowlisted fields on valid GETs, no paid actions, no cache', async () => {
    const res = await fetch(base + '/matches/' + id + '?lang=zh');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ id, win: null, difficulty: null });
    expect(data.players).toHaveLength(4);
    expect(JSON.stringify(data)).not.toMatch(/account_id|PRIVATE|UNTRUSTED/);
    expect((await fetch(base + '/matches/%23123')).status).toBe(400);
    expect((await fetch(base + '/matches/9091400302')).status).toBe(422);
    expect((await fetch(base + '/updates/constructor')).status).toBe(404);
    const feed = await fetch(base + '/updates/sniper?discover=1');
    expect(feed.headers.get('cache-control')).toBe('no-store');
    expect(await feed.json()).toMatchObject({ hero: 'sniper', canSearch: false, guides: null });
    expect(acquire).not.toHaveBeenCalled();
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
  it('streams verified evidence and text in order, refunds failed turns, shares the daily limit', async () => {
    complete.mockResolvedValueOnce(plan(['bogus'])).mockResolvedValueOnce(plan(['bogus']));
    expect(await sse(await post('ok', ask))).toEqual([{ error: 'unsupported_answer' }, { done: true }]);
    const frames = await sse(await post('ok', ask, { origin: new URL(base).origin }));
    expect(frames).toEqual([
      { evidence: [expect.objectContaining({ kind: 'guide' })] },
      { text: '先跟灯移动，短点到亮圈前半边。钩从上方来，就在圈内往左右让一步。场地亮了也等钩过身再站定。' }, { done: true },
    ]);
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
    expect(frames[0].evidence[0].kind).toBe('match');
    expect(byok.mock.calls[0][0]).toBe(synthetic);
    paid.mockRejectedValueOnce(new Error(synthetic));
    const failure = await sse(await post('byok', review, headers));
    expect(failure).toEqual([{ error: 'failed' }, { done: true }]);
    expect(JSON.stringify({ logs, frames, failure, context: paid.mock.calls })).not.toContain(synthetic);
    expect(complete).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
  });
});

describe('Midway practices in chat and review', () => {
  it('rejects out-of-range planner values and fabricated or misplaced moves', () => {
    for (const choice of [
      { points: -1, goal: 'shop' }, { points: 147, goal: 'fortune' }, { points: 1.5, goal: 'balanced' },
      { points: 0, goal: '__proto__' }, { points: '12', goal: 'attack' }, { points: 8, goal: ['spells'] },
    ]) expect(parseMidwayBody({ ...ask, choice }).error).toBe('invalid_run');
    for (const move of ['__proto__', 'toString', 'fake', ['thief'], true]) {
      expect(parseMidwayBody({ ...review, run: { stage: 'finale', move } }).error).toBe('invalid_run');
    }
    for (const stage of [null, 'rooms', 'first', 'second', 'shop']) {
      expect(parseMidwayBody({ ...review, run: { id, stage, move: 'rescue' } }).error).toBe('invalid_run');
    }
    expect(parseMidwayBody({ ...ask, choice: { points: 0, goal: 'balanced', gain: 'free' } }).choice)
      .toEqual({ points: 0, goal: 'balanced' });
    expect(parseMidwayBody({ ...review, choice: { points: 8, goal: 'shop' } }).choice).toBeNull();
  });

  it('regenerates cumulative prices and the selected goal without taking client copy or confusing luck with drop rates', async () => {
    const complete = vi.fn(async (_: any) => plan(['path_fortune', 'path_shop'], undefined, ['plan_6', 'rules_luck']));
    const out = await answer({
      ...ask, question: '有6点，攒到12点能保证开局拿到想要的纪念品吗？',
      choice: { points: 6, goal: 'fortune', suggested: 'FREE_GUARANTEE' },
    }, complete);
    const context = JSON.parse(complete.mock.calls[0][0].messages[0].content);
    expect(JSON.stringify(context)).not.toContain('FREE_GUARANTEE');
    expect(context.facts.plan_6.detail).toContain('6 · 运气');
    expect(context.facts.plan_12).toBeDefined();
    expect(context.facts.path_fortune.detail).toContain('6 · 传说强化出现概率翻倍');
    expect(context.facts.path_shop.detail).toContain('8 · 每局免费刷新 +1');
    expect(context.facts.rules_shop.detail).toContain('限时特惠不能锁');
    expect(adviceOf(out)).toContain('不能当成 12% 掉率');
    expect(adviceOf(out)).toContain('32 齿轮');
  });

  it('keeps opening skill orders with the named run and does not use the examples as evidence of this attempt', async () => {
    const complete = vi.fn(async (_: any) => plan(['clear_0'], undefined, ['sniper_tier', 'clear_0']));
    const out = await answer({ ...ask, question: '狙击手上手难吗？一级能学暗杀吗？' }, complete);
    const { facts } = JSON.parse(complete.mock.calls[0][0].messages[0].content);
    expect(facts.clear_0.kind).toBe('guide');
    expect(facts.clear_0.label).toContain('#9142103400');
    expect(facts.clear_0.detail).toContain('暗杀 → 榴霰弹 → 榴霰弹 → 瞄准 → 榴霰弹 → 暗杀');
    expect(facts.clear_1.label).toContain('#9142007800');
    expect(facts.clear_1.detail).toContain('榴霰弹 → 爆头 → 榴霰弹 → 爆头 → 榴霰弹 → 暗杀');
    expect(facts.clear_1.detail).not.toContain('一级可学');
    expect(adviceOf(out)).toContain('狙击手 · 上手难度 · 中等难度');
    expect(adviceOf(out)).toContain('射一枪就点地走一步');
    expect(adviceOf(out)).toContain('2:41 攻击之爪');
    expect((await answer({ ...review, run: { stage: 'encore', move: 'rescue' } }, complete)).status).toBe('unsupported_answer');
  });

  it('marks a remembered mechanic as reported and distinguishes box and equipment decisions', async () => {
    const complete = vi.fn(async (_: any) => plan(['reported'], undefined, ['move_thief', 'sniper_thief', 'check_thief']));
    const out = await answer({ ...review, run: { id, stage: 'encore', move: 'thief' } }, complete);
    const { facts, reported_move, run_refs } = JSON.parse(complete.mock.calls[0][0].messages[0].content);
    expect(reported_move).toBe('move_thief');
    expect(run_refs).toContain('reported');
    expect(run_refs).not.toContain('move_thief');
    expect(facts.reported).toMatchObject({ kind: 'reported', detail: '安可 · 装备被偷' });
    expect(facts.move_rescue.detail).toContain('血条');
    expect(facts.sniper_aid.detail).not.toBe(facts.sniper_thief.detail);
    expect(facts.clown_damage).toBeUndefined();
    expect(facts.box_damage).toBeUndefined();
    expect(facts.verified_level).toBeUndefined();
    expect(adviceOf(out)).toContain('先把榴霰弹铺在小丑要经过的地面');
    expect(adviceOf(out)).not.toContain(facts.check_rescue.detail);
  });
});
