/**
 * OpenAI first, DeepSeek when it cannot (#633; owner, 2026-12-02: an OpenAI balance to be spent before DeepSeek's).
 * One model in the catalog, two providers behind it: what is asked first, what happens when it fails, and that a
 * conversation never changes provider half way.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { APIError } from 'openai';
import { runAgent } from '../../lib/agent/loop.js';
import {
  DEFAULT_OUT_OF_CREDIT_REST_MS,
  MAX_OUT_OF_CREDIT_REST_MS,
  REST_MS,
  boundTo,
  createFailover,
  tracked,
} from '../../lib/agent/failover.js';
import { MODEL_DOWN_REASONS, reviewFailure } from '../../lib/agent/modelFailure.js';
import { completeFor, openAiResponses, responsesInput } from '../../lib/agent/openaiResponses.js';
import { buildAgentEngines } from '../../lib/agent/engines.js';
import { agentModels, deepReviewProvider, firstAsked, DEEP_REVIEW_PROVIDERS } from '../../lib/agent/providers.js';
import { createBalanceMonitor } from '../../lib/agent/modelBalance.js';
import { createAgentService, reviewFailure as fromService } from '../../lib/agent/service.js';
import { createPatchRouter } from '../../lib/patch/router.js';
// @ts-expect-error express has no bundled @types
import express from 'express';

const err = (status?: number, more: Record<string, unknown> = {}) => Object.assign(new Error('You exceeded your quota, key sk-secret-abc'), status === undefined ? {} : { status }, more);
const NO_CREDIT = () => err(429, { code: 'insufficient_quota', type: 'insufficient_quota' });
const user = (content = 'q') => ({ role: 'user', content });
const call = (name: string, args: any, id: string) => ({ id, name, args });
/** A mock whose calls can be read back whatever it was called with. */
const spy = (fn: (...a: any[]) => any) => vi.fn(fn);

describe('why a model call failed: an empty OpenAI account is not a rate limit', () => {
  it('a 429 is out of credit when the error\'s code or type says so, and a rate limit otherwise', () => {
    expect(reviewFailure(NO_CREDIT())).toEqual({ reason: 'model_out_of_credit', status: 429 });
    expect(reviewFailure(err(429, { code: 'credit_balance_exhausted' }))).toEqual({ reason: 'model_out_of_credit', status: 429 });
    expect(reviewFailure(err(429, { type: 'insufficient_quota' }))).toEqual({ reason: 'model_out_of_credit', status: 429 });
    expect(reviewFailure(err(429))).toEqual({ reason: 'model_rate_limited', status: 429 });
    expect(reviewFailure(err(429, { code: 'rate_limit_exceeded' }))).toEqual({ reason: 'model_rate_limited', status: 429 });
    // The code alone, on another status, decides nothing.
    expect(reviewFailure(err(400, { code: 'insufficient_quota' }))).toEqual({ reason: 'error', status: 400 });
    // As the SDK builds it from OpenAI's body.
    const sdk = APIError.generate(429, { error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' } }, 'quota', {} as any);
    expect(reviewFailure(sdk)).toEqual({ reason: 'model_out_of_credit', status: 429 });
    expect(MODEL_DOWN_REASONS.has('model_out_of_credit')).toBe(true);
    // One reading of a failure, wherever it is imported from.
    expect(fromService).toBe(reviewFailure);
  });
});

describe('several providers behind one engine', () => {
  const engine = (name: string, fn?: (o: any) => any) => {
    const e: any = { name, label: name === 'gpt-x' ? 'openai' : 'deepseek', seen: [] as any[] };
    e.complete = vi.fn(async (o: any) => { e.seen.push(o.messages); return fn ? fn(o) : { text: `from ${name}` }; });
    return e;
  };
  const pair = (a?: (o: any) => any, b?: (o: any) => any) => {
    const clock = { t: 1_000_000 }; const lines: string[] = [];
    const first = engine('gpt-x', a); const own = engine('deepseek-flash', b);
    const f = createFailover({ engines: [first, own], now: () => clock.t, log: (m: string) => lines.push(m) });
    return { f, first, own, clock, lines };
  };

  it('the first answers, and the reply says who gave it', async () => {
    const { f, first, own } = pair();
    const reply = await f.complete({ system: 's', messages: [user()], tools: [] });
    expect(reply).toEqual({ text: 'from gpt-x', engine: 'gpt-x', providerState: { engine: 'gpt-x' } });
    expect(first.complete).toHaveBeenCalledTimes(1);
    expect(own.complete).not.toHaveBeenCalled();
    expect(f.name).toBe('gpt-x');
    expect(f.usable()).toBe(true);
  });

  it('a first call that fails is answered by the next; the one that failed rests, then is asked again', async () => {
    const { f, first, own, clock, lines } = pair(() => { throw NO_CREDIT(); });
    expect(await f.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ text: 'from deepseek-flash', engine: 'deepseek-flash' });
    expect(lines).toEqual(['model provider openai rests 300s (first call): reason=model_out_of_credit status=429', 'model provider deepseek asked instead of openai']);
    // The provider's own words never reach the log.
    expect(lines.join('\n')).not.toMatch(/quota|sk-secret/);
    // While it rests, a new conversation goes straight to the next: the empty account is not asked each time.
    expect(f.name).toBe('deepseek-flash');
    clock.t += REST_MS.lasting - 1;
    await f.complete({ system: 's', messages: [user()], tools: [] });
    expect(first.complete).toHaveBeenCalledTimes(1);
    expect(own.complete).toHaveBeenCalledTimes(2);
    // Rested: asked first again (somebody may have topped the account up).
    clock.t += 2;
    expect(f.name).toBe('gpt-x');
    await f.complete({ system: 's', messages: [user()], tools: [] }).catch(() => {});
    expect(first.complete).toHaveBeenCalledTimes(2);
  });

  it('how long it rests goes by whether the next call would fail the same way', async () => {
    expect(REST_MS).toEqual({ lasting: 300_000, passing: 60_000 });
    const rested = async (e: any) => { const p = pair(() => { throw e; }); await p.f.complete({ system: 's', messages: [user()], tools: [] }); return p.lines[0]; };
    for (const e of [NO_CREDIT(), err(402), err(401), err(403), err(404)]) expect(await rested(e)).toContain('rests 300s');
    for (const e of [err(429), err(500), err(503), err(400), err()]) expect(await rested(e)).toContain('rests 60s');
  });

  it('when every provider fails, the last failure is the caller\'s; resting ones are asked all the same', async () => {
    const down = err(503);
    const { f, first, own, clock } = pair(() => { throw NO_CREDIT(); }, () => { throw down; });
    await expect(f.complete({ system: 's', messages: [user()], tools: [] })).rejects.toBe(down);
    expect(f.usable()).toBe(false);
    // Both resting: a rest is a guess, so the next conversation still asks, in order.
    clock.t += 1000;
    await expect(f.complete({ system: 's', messages: [user()], tools: [] })).rejects.toBe(down);
    expect(first.complete).toHaveBeenCalledTimes(2);
    expect(own.complete).toHaveBeenCalledTimes(2);
    // One of them back: usable again.
    clock.t += REST_MS.passing;
    expect(f.usable()).toBe(true);
    expect(f.name).toBe('deepseek-flash');
  });

  it('a conversation stays with the provider that began it, even when that provider then fails', async () => {
    let turn = 0;
    const { f, first, own, lines } = pair((o) => {
      turn += 1;
      if (turn === 3) throw NO_CREDIT();
      return { toolCalls: [call('look', { n: turn }, `c${turn}`)], providerState: { output: [`reasoning ${turn}`] } };
    });
    const run = runAgent({ complete: f.complete, system: 's', messages: [user()], tools: [{ name: 'look', description: '', input_schema: {} }], runTool: async () => ({ ok: true }) });
    await expect(run).rejects.toMatchObject({ status: 429 });
    // Three calls, all to the first; the second provider was never handed the half-written conversation.
    expect(first.complete).toHaveBeenCalledTimes(3);
    expect(own.complete).not.toHaveBeenCalled();
    // What the provider was sent back is its own turn as it wrote it: its replay state, not the mark.
    const third = first.seen[2];
    expect(third.filter((m: any) => m.role === 'assistant').map((m: any) => m.provider_state)).toEqual([{ output: ['reasoning 1'] }, { output: ['reasoning 2'] }]);
    expect(lines).toEqual(['model provider openai rests 300s (conversation under way): reason=model_out_of_credit status=429']);
    // The next conversation begins on the other.
    expect(await f.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ engine: 'deepseek-flash' });
  });

  it('the mark is on the turn the loop keeps, so a checkpoint carries it; a provider with no replay state gets none back', async () => {
    const points: any[] = [];
    const { f, own } = pair(() => { throw err(500); }, (o) => (o.messages.some((m: any) => m.role === 'tool') ? { text: 'done' } : { toolCalls: [call('look', {}, 'c1')], reasoning: 'thought' }));
    const out = await runAgent({ complete: f.complete, system: 's', messages: [user()], tools: [{ name: 'look', description: '', input_schema: {} }], runTool: async () => ({ ok: true }), onCheckpoint: (s: any) => points.push(JSON.parse(JSON.stringify(s))) });
    expect(out.status).toBe('answered');
    expect(points[0].messages[1]).toMatchObject({ role: 'assistant', reasoning_content: 'thought', provider_state: { engine: 'deepseek-flash' } });
    expect(boundTo(points[0].messages)).toBe('deepseek-flash');
    // DeepSeek is sent its reasoning back, and no field it did not write.
    const second = own.seen[1][1];
    expect(second.reasoning_content).toBe('thought');
    expect('provider_state' in second).toBe(false);
  });

  it('a conversation under way with no mark was begun before there were several: it goes to the last, the model\'s own', async () => {
    const { f, first, own } = pair();
    const old = [user(), { role: 'assistant', content: '', reasoning_content: 'r', tool_calls: [{ id: 'a', type: 'function', function: { name: 'look', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'a', content: '{}' }];
    expect(await f.complete({ system: 's', messages: old, tools: [] })).toMatchObject({ engine: 'deepseek-flash' });
    expect(first.complete).not.toHaveBeenCalled();
    expect(own.seen[0]).toBe(old);
    // Earlier answers in plain text bind nothing: a chat's next question is a new conversation.
    expect(await f.complete({ system: 's', messages: [user(), { role: 'assistant', content: 'an answer' }, user('and?')], tools: [] })).toMatchObject({ engine: 'gpt-x' });
  });

  it('the caller\'s own cancel says nothing about the provider; running out of time on a first call does', async () => {
    const cancelled = new AbortController(); cancelled.abort();
    const a = pair(() => { throw err(); });
    await expect(a.f.complete({ system: 's', messages: [user()], tools: [], signal: cancelled.signal })).rejects.toThrow();
    expect(a.lines).toEqual([]);
    expect(a.own.complete).not.toHaveBeenCalled();
    expect(a.f.name).toBe('gpt-x');

    const late = new AbortController(); late.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    const b = pair(() => { throw err(); });
    await expect(b.f.complete({ system: 's', messages: [user()], tools: [], signal: late.signal })).rejects.toThrow();
    // It rests (the next reader is not made to wait on it), and nobody else is asked: there is no time left.
    expect(b.lines).toEqual(['model provider openai rests 60s (first call): reason=error']);
    expect(b.own.complete).not.toHaveBeenCalled();
    // Half way through a conversation the job's own time limit is not held against the provider.
    const c = pair(() => { throw err(); });
    await expect(c.f.complete({ system: 's', messages: [user(), { role: 'assistant', content: '', provider_state: { engine: 'gpt-x' }, tool_calls: [{ id: 'a' }] }], tools: [], signal: late.signal })).rejects.toThrow();
    expect(c.lines).toEqual([]);
  });

  it('text already on the reader\'s screen is not written a second time by another provider', async () => {
    const shown: string[] = [];
    const { f, own } = pair((o) => { o.onDelta('Half an ans'); throw err(500); });
    await expect(f.complete({ system: 's', messages: [user()], tools: [], onDelta: (d: string) => shown.push(d) })).rejects.toMatchObject({ status: 500 });
    expect(shown).toEqual(['Half an ans']);
    expect(own.complete).not.toHaveBeenCalled();
    // With nothing shown yet, the next answers and its text streams as usual.
    const p = pair(() => { throw err(500); }, (o) => { o.onDelta('Whole'); return { text: 'Whole' }; });
    const got: string[] = [];
    expect(await p.f.complete({ system: 's', messages: [user()], tools: [], onDelta: (d: string) => got.push(d) })).toMatchObject({ text: 'Whole', engine: 'deepseek-flash' });
    expect(got).toEqual(['Whole']);
  });

  it('a provider that may not begin a conversation now is not the fallback of one another could not begin', async () => {
    const { f, first, own, clock, lines } = pair(() => { throw err(503); });
    let empty = true;
    own.barred = () => empty;
    // Its account was read as empty: the gate that keeps a review from starting there holds for a fallback too.
    expect([f.name, f.usable()]).toEqual(['gpt-x', true]);
    await expect(f.complete({ system: 's', messages: [user()], tools: [] })).rejects.toMatchObject({ status: 503 });
    expect(own.complete).not.toHaveBeenCalled();
    expect(lines).toEqual(['model provider openai rests 60s (first call): reason=model_unavailable status=503', 'model provider deepseek not asked instead of openai: it may not begin a conversation now']);
    // Nobody to begin on: the one that is only resting is still the one a conversation would be given to.
    expect([f.name, f.usable()]).toEqual(['gpt-x', false]);
    await expect(f.complete({ system: 's', messages: [user()], tools: [] })).rejects.toMatchObject({ status: 503 });
    expect([first.complete.mock.calls.length, own.complete.mock.calls.length]).toEqual([2, 0]);
    // A conversation it began before is still its own to carry on.
    const begun = [user(), { role: 'assistant', content: '', tool_calls: [{ id: 'a', function: { name: 't', arguments: '{}' } }], provider_state: { engine: 'deepseek-flash' } }, { role: 'tool', tool_call_id: 'a', content: '{}' }];
    expect(await f.complete({ system: 's', messages: begun, tools: [] })).toMatchObject({ text: 'from deepseek-flash', engine: 'deepseek-flash' });
    expect(f.continues('deepseek-flash')).toBe(true);
    // Topped up: it answers again when the first cannot.
    empty = false;
    expect([f.name, f.usable()]).toEqual(['deepseek-flash', true]);
    expect(await f.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ engine: 'deepseek-flash' });
    clock.t += REST_MS.passing + 1;
    expect(f.name).toBe('gpt-x');
  });

  it('with every provider barred they are asked all the same: whether a conversation begins at all is the caller\'s gate', async () => {
    const { f, first, own } = pair();
    first.barred = () => true; own.barred = () => true;
    expect([f.name, f.usable()]).toEqual(['gpt-x', false]);
    expect(await f.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ engine: 'gpt-x' });
  });

  it('says whether a conversation an engine began can be carried on now', async () => {
    const { f, clock } = pair(() => { throw err(401); });
    expect([f.continues('gpt-x'), f.continues('deepseek-flash')]).toEqual([true, true]);
    for (const not of ['gpt-y', '', null, undefined, 7]) expect(f.continues(not as any)).toBe(false);
    await f.complete({ system: 's', messages: [user()], tools: [] });
    expect([f.continues('gpt-x'), f.continues('deepseek-flash')]).toEqual([false, true]);
    clock.t += REST_MS.lasting + 1;
    expect(f.continues('gpt-x')).toBe(true);
  });

  it('a conversation begun by a provider this server no longer has cannot be carried on', async () => {
    const { f, first, own } = pair();
    const messages = [user(), { role: 'assistant', content: '', provider_state: { engine: 'gpt-old' }, tool_calls: [{ id: 'a' }] }, { role: 'tool', tool_call_id: 'a', content: '{}' }];
    await expect(f.complete({ system: 's', messages, tools: [] })).rejects.toThrow(/no longer has/);
    expect(first.complete).not.toHaveBeenCalled();
    expect(own.complete).not.toHaveBeenCalled();
  });

  it('needs engines with a name each', () => {
    const e = (name: any) => ({ name, complete: async () => ({}) });
    expect(() => createFailover({ engines: [] })).toThrow();
    expect(() => createFailover({ engines: [e('a'), e('a')] })).toThrow();
    expect(() => createFailover({ engines: [e('a'), e('')] })).toThrow();
    expect(() => createFailover({ engines: [e('a'), e(null)] })).toThrow();
    expect(createFailover({ engines: [e('a'), e('b')], maxMs: 9 }).maxMs).toBe(9);
    expect('maxMs' in createFailover({ engines: [e('a'), e('b')] })).toBe(false);
  });

  it('tracked: the name of the engine that answered, or the engine\'s own', async () => {
    const plain = tracked({ name: 'm1', complete: async () => ({ text: 'x' }) });
    expect(plain.name()).toBe('m1');
    await plain.complete({});
    expect(plain.name()).toBe('m1');
    expect(tracked({ complete: async () => ({}) }).name()).toBeNull();
    const { f } = pair(() => { throw err(500); });
    const t = tracked(f);
    // Before anything was asked: the one that would be.
    expect(t.name()).toBe('gpt-x');
    await t.complete({ system: 's', messages: [user()], tools: [] });
    expect(t.name()).toBe('deepseek-flash');
  });
});

describe('OpenAI\'s Responses API as an engine', () => {
  const tools = [{ name: 'look', description: 'Look.', input_schema: { type: 'object', properties: { n: { type: 'number' } } } }];
  const reasoning = (id: string) => ({ type: 'reasoning', id, summary: [], encrypted_content: `enc-${id}` });
  const fnCall = (callId: string, args = '{"n":1}', name = 'look') => ({ type: 'function_call', id: `fc_${callId}`, call_id: callId, name, arguments: args, status: 'completed' });
  const said = (text: string) => ({ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text, annotations: [] }] });
  const response = (output: any[], more: any = {}) => ({ id: 'resp_1', status: 'completed', output, usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 600 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 30 }, total_tokens: 1050 }, ...more });
  const client = (create: any) => ({ responses: { create } });

  it('sends the conversation as items, keeps nothing at OpenAI, and asks for tools that are not strict', async () => {
    const create = spy(async () => response([said('Hello.')]));
    const complete = openAiResponses({ client: client(create), model: 'gpt-x', effort: 'low', maxTokens: 4096 });
    const signal = new AbortController().signal;
    const reply = await complete({ system: 'You are a coach.', messages: [user('hi'), { role: 'assistant', content: 'earlier answer' }, user('again')], tools, signal });
    expect(create).toHaveBeenCalledWith({
      model: 'gpt-x',
      instructions: 'You are a coach.',
      input: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'earlier answer' }, { role: 'user', content: 'again' }],
      tools: [{ type: 'function', name: 'look', description: 'Look.', parameters: tools[0].input_schema, strict: false }],
      max_output_tokens: 4096,
      reasoning: { effort: 'low' },
      store: false,
      include: ['reasoning.encrypted_content'],
    }, { signal: expect.any(AbortSignal) });
    // An answer in text: nothing to carry on from, so no replay state.
    expect(reply).toEqual({ text: 'Hello.', toolCalls: [], usage: { input: 1000, output: 50, input_uncached: 400, cache_read: 600, cache_write: null, source: 'provider_usage' } });
    // No effort named, no limit, no tools: none of the three is sent (the model's own defaults stand).
    const bare = spy(async () => response([said('x')]));
    await openAiResponses({ client: client(bare), model: 'gpt-x' })({ system: 's', messages: [user()], tools: [] });
    expect(Object.keys(bare.mock.calls[0][0]).sort()).toEqual(['include', 'input', 'instructions', 'model', 'store']);
  });

  it('a turn of tool calls comes back with its items, and they are replayed in order before each call\'s output', async () => {
    const turns = [response([reasoning('rs_1'), fnCall('call_a'), fnCall('call_b', '{"n":2}')]), response([reasoning('rs_2'), said('Done.')])];
    const create = spy(async () => turns.shift());
    const out = await runAgent({ complete: openAiResponses({ client: client(create), model: 'gpt-x' }), system: 's', messages: [user()], tools, runTool: async (_n: string, a: any) => ({ saw: a.n }) });
    expect(out).toMatchObject({ status: 'answered', text: 'Done.', steps: 2 });
    expect(out.transcript.map((t: any) => t.args)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(create.mock.calls[1][0].input).toEqual([
      { role: 'user', content: 'q' },
      reasoning('rs_1'), fnCall('call_a'), fnCall('call_b', '{"n":2}'),
      { type: 'function_call_output', call_id: 'call_a', output: '{"saw":1}' },
      { type: 'function_call_output', call_id: 'call_b', output: '{"saw":2}' },
    ]);
  });

  it('a call the loop did not keep is not replayed: one with no output is an error at the API', () => {
    const turn = { role: 'assistant', content: '', provider_state: { output: [reasoning('rs_1'), fnCall('kept'), fnCall('dropped')] }, tool_calls: [{ id: 'kept', type: 'function', function: { name: 'look', arguments: '{}' } }] };
    expect(responsesInput([user(), turn, { role: 'tool', tool_call_id: 'kept', content: '{}' }])).toEqual([
      { role: 'user', content: 'q' }, reasoning('rs_1'), fnCall('kept'), { type: 'function_call_output', call_id: 'kept', output: '{}' },
    ]);
    // A turn with no items of its own: its text and its calls.
    const plain = { role: 'assistant', content: 'Let me look.', tool_calls: [{ id: 'x', type: 'function', function: { name: 'look', arguments: '{"n":3}' } }] };
    expect(responsesInput([plain])).toEqual([{ role: 'assistant', content: 'Let me look.' }, { type: 'function_call', call_id: 'x', name: 'look', arguments: '{"n":3}' }]);
    expect(responsesInput([])).toEqual([]);
  });

  it('reads calls, broken arguments and a reply cut at the output limit as the chat adapter does', async () => {
    const ask = async (res: any) => openAiResponses({ client: client(async () => res), model: 'gpt-x' })({ system: 's', messages: [user()], tools });
    expect(await ask(response([reasoning('rs_1'), said('Looking.'), fnCall('c1')]))).toMatchObject({ text: 'Looking.', toolCalls: [{ id: 'c1', name: 'look', args: { n: 1 } }], providerState: { output: [reasoning('rs_1'), said('Looking.'), fnCall('c1')] } });
    expect((await ask(response([fnCall('c1', '{"n":')]))).toolCalls).toEqual([{ id: 'c1', name: 'look', args: {}, argsError: true }]);
    const cut = await ask(response([fnCall('c1', '{"n":')], { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }));
    expect(cut).toMatchObject({ truncated: true, toolCalls: [{ argsError: true }] });
    // Usage the API did not report stays unknown, never zero spent from a cache.
    expect((await ask(response([said('x')], { usage: { input_tokens: 10, output_tokens: 2 } }))).usage).toMatchObject({ input: 10, output: 2, cache_read: null, input_uncached: null });
    expect((await ask(response([said('x')], { usage: undefined }))).usage).toMatchObject({ input: 0, output: 0, source: null });
    // An item of a kind this adapter does not know is not sent back.
    expect((await ask(response([{ type: 'web_search_call', id: 'ws_1' }, fnCall('c1')]))).providerState).toEqual({ output: [fnCall('c1')] });
  });

  it('a response that failed is an error read by its code, never by the provider\'s words', async () => {
    const ask = (res: any) => openAiResponses({ client: client(async () => res), model: 'gpt-x' })({ system: 's', messages: [user()], tools });
    const failed = (code: string) => response([], { status: 'failed', error: { code, message: 'secret words from the provider' } });
    const limited: any = await ask(failed('rate_limit_exceeded')).catch((e) => e);
    expect(reviewFailure(limited)).toEqual({ reason: 'model_rate_limited', status: 429 });
    expect(limited.message).toBe('openai_response_failed');
    expect(reviewFailure(await ask(failed('server_error')).catch((e) => e))).toEqual({ reason: 'model_unavailable', status: 500 });
    expect(reviewFailure(await ask(failed('invalid_prompt')).catch((e) => e))).toEqual({ reason: 'error', status: null });
    // Cut off for another reason than the output limit, or nothing at all: not an answer.
    await expect(ask(response([said('half')], { status: 'incomplete', incomplete_details: { reason: 'content_filter' } }))).rejects.toThrow('openai_response_failed');
    await expect(ask(null)).rejects.toThrow('openai_response_failed');
    // What the SDK throws (an HTTP error) passes through untouched.
    const quota = NO_CREDIT();
    await expect(openAiResponses({ client: client(async () => { throw quota; }), model: 'gpt-x' })({ system: 's', messages: [user()], tools })).rejects.toBe(quota);
  });

  it('streams the answer\'s text, shows none of a turn that calls a tool, and reads the final event', async () => {
    const stream = (events: any[]) => ({ async *[Symbol.asyncIterator]() { for (const e of events) yield e; } });
    const run = async (events: any[]) => {
      const shown: string[] = [];
      const create = spy(async () => stream(events));
      const reply = await openAiResponses({ client: client(create), model: 'gpt-x' })({ system: 's', messages: [user()], tools, onDelta: (d: string) => shown.push(d) });
      return { reply, shown, body: create.mock.calls[0][0] };
    };
    const answer = await run([
      { type: 'response.created' },
      { type: 'response.output_text.delta', delta: 'Hel' }, { type: 'response.output_text.delta', delta: 'lo.' },
      { type: 'response.completed', response: response([said('Hello.')]) },
    ]);
    expect(answer.body.stream).toBe(true);
    expect(answer.shown).toEqual(['Hel', 'lo.']);
    expect(answer.reply).toMatchObject({ text: 'Hello.', toolCalls: [], usage: { input: 1000, output: 50 } });
    const withCall = await run([
      { type: 'response.output_item.added', item: { type: 'function_call', call_id: 'c1', name: 'look' } },
      { type: 'response.output_text.delta', delta: 'not shown' },
      { type: 'response.completed', response: response([fnCall('c1')]) },
    ]);
    expect(withCall.shown).toEqual([]);
    expect(withCall.reply.toolCalls).toEqual([{ id: 'c1', name: 'look', args: { n: 1 } }]);
    // The connection cut before the final event: the provider was unavailable.
    const cut: any = await run([{ type: 'response.output_text.delta', delta: 'Hel' }]).catch((e) => e);
    expect(reviewFailure(cut)).toEqual({ reason: 'model_unavailable', status: 502 });
    const failed: any = await run([{ type: 'response.failed', response: response([], { status: 'failed', error: { code: 'server_error', message: 'x' } }) }]).catch((e) => e);
    expect(reviewFailure(failed)).toEqual({ reason: 'model_unavailable', status: 500 });
    await expect(run([{ type: 'error', code: 'server_error', message: 'provider words' }])).rejects.toThrow('openai_response_failed');
    // A client that answers whole although a stream was asked for is read as a whole answer.
    const whole = await openAiResponses({ client: client(async () => response([said('Whole.')])), model: 'gpt-x' })({ system: 's', messages: [user()], tools, onDelta: () => {} });
    expect(whole.text).toBe('Whole.');
  });

  it('completeFor: the API a provider\'s settings name', async () => {
    const chat = spy(async () => ({ choices: [{ message: { content: 'chat' } }], usage: {} }));
    const responses = spy(async () => response([said('responses')]));
    const c = { chat: { completions: { create: chat } }, responses: { create: responses } };
    expect((await completeFor({ model: 'deepseek-flash', extraBody: { thinking: { type: 'enabled' } } }, { client: c, maxTokens: 100 })({ system: 's', messages: [user()], tools: [] })).text).toBe('chat');
    expect(chat.mock.calls[0][0]).toMatchObject({ model: 'deepseek-flash', max_tokens: 100, thinking: { type: 'enabled' } });
    expect((await completeFor({ model: 'gpt-x', api: 'responses', effort: null }, { client: c, maxTokens: 100 })({ system: 's', messages: [user()], tools: [] })).text).toBe('responses');
    expect(responses.mock.calls[0][0]).toMatchObject({ model: 'gpt-x', max_output_tokens: 100 });
    expect('reasoning' in responses.mock.calls[0][0]).toBe(false);
  });
});

describe('what the server offers: one model, OpenAI asked first when it is set up', () => {
  const both = { DEEPSEEK_API_KEY: 'sk-d', OPENAI_API_KEY: 'sk-o', OPENAI_MODEL: 'gpt-x' };

  it('OpenAI needs its key and a model named by the owner; neither is assumed', () => {
    expect(firstAsked({})).toBeNull();
    expect(firstAsked({ DEEPSEEK_API_KEY: 'sk-d' })).toBeNull();
    expect(firstAsked({ OPENAI_API_KEY: 'sk-o' })).toEqual({ ok: false, error: 'missing_model', needs: 'OPENAI_MODEL' });
    expect(firstAsked({ OPENAI_API_KEY: 'sk-o', OPENAI_MODEL: '  ' })).toEqual({ ok: false, error: 'missing_model', needs: 'OPENAI_MODEL' });
    expect(firstAsked(both)).toEqual({ ok: true, provider: 'openai', baseURL: 'https://api.openai.com/v1', apiKey: 'sk-o', model: 'gpt-x', thinking: 'default', extraBody: {}, api: 'responses', effort: null });
    // An effort the API knows is asked for; anything else is not sent.
    expect(firstAsked({ ...both, OPENAI_REASONING_EFFORT: 'high' })).toMatchObject({ effort: 'high', thinking: 'high' });
    expect(firstAsked({ ...both, OPENAI_REASONING_EFFORT: 'loud' })).toMatchObject({ effort: null, thinking: 'default' });
    // A key pasted where the model name goes, or a name that is not one, is no model: nothing of it is used.
    for (const bad of ['sk-proj-abcdefghijklmnop', 'x y', '../etc', 'my-secret-token', 'a'.repeat(41)]) expect([bad, firstAsked({ ...both, OPENAI_MODEL: bad })]).toEqual([bad, { ok: false, error: 'missing_model', needs: 'OPENAI_MODEL' }]);
  });

  it('the catalog is unchanged: still one model, and OpenAI is not a provider of its own in it', () => {
    expect(agentModels(both).models.map((m: any) => [m.id, m.provider])).toEqual([['deepseek-flash', 'deepseek']]);
    expect(agentModels(both)).toEqual(agentModels({ DEEPSEEK_API_KEY: 'sk-d' }));
    expect(DEEP_REVIEW_PROVIDERS).toEqual(['deepseek']);
    expect(deepReviewProvider('openai', both)).toEqual({ ok: false, error: 'unknown_provider' });
  });

  const build = (env: Record<string, string>, clock = { t: 0 }) => {
    const made: any[] = [];
    const chat = spy(async () => ({ choices: [{ message: { content: 'deepseek' } }], usage: {} }));
    const responses = spy(async (): Promise<any> => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'openai' }] }] }));
    const built = buildAgentEngines({ offer: agentModels(env), first: firstAsked(env), clientFor: (m: any) => { made.push([m.baseURL, m.apiKey]); return { chat: { completions: { create: chat } }, responses: { create: responses } }; }, slowMaxMs: 25 * 60_000, maxTokens: 32_768, now: () => clock.t });
    return { ...built, made, chat, responses, clock };
  };

  it('without an OpenAI key the engines are what they were', async () => {
    const b = build({ DEEPSEEK_API_KEY: 'sk-d' });
    expect(Object.keys(b.engines)).toEqual(['deepseek-flash']);
    const e: any = b.engines['deepseek-flash'];
    expect([e.name, e.maxMs, typeof e.usable, typeof e.continues]).toEqual(['deepseek-flash', undefined, 'undefined', 'undefined']);
    expect([b.modelMeta, b.firstFor, b.billedNow('deepseek-flash')]).toEqual([null, null, true]);
    expect(b.made).toEqual([['https://api.deepseek.com', 'sk-d']]);
    expect(await e.complete({ system: 's', messages: [user()], tools: [] })).toEqual({ text: 'deepseek', toolCalls: [], usage: expect.any(Object) });
    expect(b.chat.mock.calls[0][0]).toMatchObject({ model: 'deepseek-flash', max_tokens: 32_768, thinking: { type: 'enabled' } });
    // A key with no model named, or with the default model missing, changes nothing either.
    expect(build({ DEEPSEEK_API_KEY: 'sk-d', OPENAI_API_KEY: 'sk-o' }).firstFor).toBeNull();
    expect(build({ OPENAI_API_KEY: 'sk-o', OPENAI_MODEL: 'gpt-x' }).engines).toEqual({});
    // The same name twice could not be told apart on a stored review.
    expect(build({ ...both, OPENAI_MODEL: 'deepseek-flash' }).firstFor).toBeNull();
  });

  it('with both, the default model asks OpenAI through the Responses API and DeepSeek when OpenAI cannot', async () => {
    const b = build(both);
    const e: any = b.engines['deepseek-flash'];
    expect(b.firstFor).toBe('deepseek-flash');
    // A client each, with its own key.
    expect([...b.made].sort()).toEqual([['https://api.deepseek.com', 'sk-d'], ['https://api.openai.com/v1', 'sk-o']]);
    // Not timed yet: no wait is promised to the reader, and a review is given the longer limit.
    expect(b.modelMeta).toEqual({ 'deepseek-flash': { label: 'gpt-x / DeepSeek 4.1 Flash', minutes: null } });
    expect([e.name, e.maxMs]).toEqual(['gpt-x', 25 * 60_000]);
    expect(await e.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ text: 'openai', engine: 'gpt-x' });
    expect(b.responses.mock.calls[0][0]).toMatchObject({ model: 'gpt-x', max_output_tokens: 32_768, store: false });
    expect(b.chat).not.toHaveBeenCalled();
    // The DeepSeek balance does not matter to a review begun now…
    expect(b.billedNow('deepseek-flash')).toBe(false);
    // …until OpenAI is out of credit: then DeepSeek writes, and its balance is the one to watch.
    b.responses.mockImplementationOnce(async () => { throw NO_CREDIT(); });
    expect(await e.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ text: 'deepseek', engine: 'deepseek-flash' });
    expect([e.name, b.billedNow('deepseek-flash')]).toEqual(['deepseek-flash', true]);
    b.clock.t += REST_MS.lasting + 1;
    expect([e.name, b.billedNow('deepseek-flash')]).toEqual(['gpt-x', false]);
    expect(b.billedNow('another-model')).toBe(true);
  });

  it('a low DeepSeek balance pauses new reviews only when DeepSeek is the one that would write', async () => {
    let billed = false;
    const monitor = createBalanceMonitor({ models: [{ id: 'deepseek-flash', provider: 'deepseek', apiKey: 'sk-d' }], billedNow: () => billed, pauseBelow: 5, readBalanceFn: async () => ({ known: true, available: true, total: 1, currency: 'CNY' }), now: () => 0 });
    await monitor.check();
    expect(monitor.down('deepseek-flash')).toBeNull();
    billed = true;
    expect(monitor.down('deepseek-flash')).toMatchObject({ reason: 'model_out_of_credit' });
    // Without the option, as before.
    const plain = createBalanceMonitor({ models: [{ id: 'deepseek-flash', provider: 'deepseek', apiKey: 'sk-d' }], pauseBelow: 5, readBalanceFn: async () => ({ known: true, available: true, total: 1, currency: 'CNY' }), now: () => 0 });
    await plain.check();
    expect(plain.down('deepseek-flash')).toMatchObject({ reason: 'model_out_of_credit' });
  });

  it('the monitor says an account was read as empty whoever is asked first, and until that reading is stale', async () => {
    const clock = { t: 0 }; let total = 0.01;
    const monitor = createBalanceMonitor({ models: [{ id: 'deepseek-flash', provider: 'deepseek', apiKey: 'sk-d' }], billedNow: () => false, pauseBelow: 1, everyMs: 60_000, readBalanceFn: async () => ({ known: true, available: true, total, currency: 'CNY' }), now: () => clock.t });
    expect(monitor.exhausted('deepseek-flash')).toBe(false);
    await monitor.check();
    expect([monitor.exhausted('deepseek-flash'), monitor.down('deepseek-flash'), monitor.exhausted('another')]).toEqual([true, null, false]);
    clock.t += 60_001;
    expect(monitor.exhausted('deepseek-flash')).toBe(false);
    await monitor.check();
    expect(monitor.exhausted('deepseek-flash')).toBe(true);
    total = 30;
    await monitor.check();
    expect(monitor.exhausted('deepseek-flash')).toBe(false);
    // A balance that could not be read is not an empty one.
    const blind = createBalanceMonitor({ models: [{ id: 'deepseek-flash', provider: 'deepseek', apiKey: 'sk-d' }], pauseBelow: 1, readBalanceFn: async () => ({ known: false, reason: 'http_500' }), now: () => 0 });
    await blind.check();
    expect(blind.exhausted('deepseek-flash')).toBe(false);
  });

  it('DeepSeek with its account read as empty is not asked when OpenAI cannot begin; OpenAI still is', async () => {
    const clock = { t: 0 }; const chat = spy(async () => ({ choices: [{ message: { content: 'deepseek' } }], usage: {} }));
    const responses = spy(async (): Promise<any> => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'openai' }] }] }));
    // As server.js wires it: the monitor is made with what the engines say, and the engines ask the monitor.
    let monitor: any = null; const lines: string[] = [];
    const b = buildAgentEngines({ offer: agentModels(both), first: firstAsked(both), clientFor: () => ({ chat: { completions: { create: chat } }, responses: { create: responses } }), slowMaxMs: 25 * 60_000, maxTokens: 32_768, ownBarred: (id: string) => monitor?.exhausted(id) === true, now: () => clock.t, log: (m: string) => lines.push(m) });
    monitor = createBalanceMonitor({ models: [{ id: 'deepseek-flash', provider: 'deepseek', apiKey: 'sk-d' }], billedNow: b.billedNow, pauseBelow: 1, readBalanceFn: async () => ({ known: true, available: true, total: 0.01, currency: 'CNY' }), now: () => clock.t });
    const e: any = b.engines['deepseek-flash'];
    // Before any reading, nothing is barred.
    expect(e.usable()).toBe(true);
    await monitor.check();
    // A review may start: OpenAI would write it.
    expect([monitor.down('deepseek-flash'), b.billedNow('deepseek-flash'), e.name]).toEqual([null, false, 'gpt-x']);
    expect(await e.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ text: 'openai' });
    // OpenAI cannot begin this one: the failure is the answer, and DeepSeek's empty account is not drawn on.
    responses.mockImplementationOnce(async () => { throw err(503); });
    await expect(e.complete({ system: 's', messages: [user()], tools: [] })).rejects.toMatchObject({ status: 503 });
    expect(chat).not.toHaveBeenCalled();
    expect(lines.at(-1)).toBe('model provider deepseek not asked instead of openai: it may not begin a conversation now');
    expect([e.usable(), e.name, monitor.down('deepseek-flash')]).toEqual([false, 'gpt-x', null]);
  });
});

describe('a review with two providers behind the model', () => {
  const fixture = gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url)));
  const ID = 9100904020;
  const finding = { title: '咆哮', claim: '幻影刺客开了 7 次黑皇杖。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒' }], actions: [{ when: '幻影刺客开启黑皇杖时', do: '留给她。', why: '原始咆哮无视减益免疫。' }] };
  const gamePlan = {
    main_reason: 'your_play',
    why: '幻影刺客开了 7 次黑皇杖，咆哮必须留给她。',
    tempo_check: [
      { phase: 'mid', should: '把原始咆哮留给开黑皇杖的核心。', actual: '27:27 吼进黑皇杖定住 3.4 秒。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒' }] },
      { phase: 'late', should: '后期团战保留无视魔免点控。', actual: '幻影刺客开了 7 次黑皇杖，咆哮必须留给她。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒' }] },
    ],
  };
  const good = { verdict: '咆哮没有留给幻影刺客。', highlights: [], findings: [finding], game_plan: gamePlan, blind_spots: ['视野'] };
  /** Two lookups, then the review — by where the conversation is, so it behaves the same when handed one half way. */
  function model(o: { failAt?: number; error?: any; hangAt?: number } = {}) {
    const m: any = { turns: [] as number[] };
    m.complete = async (req: any) => {
      const turn = req.messages.filter((x: any) => x.role === 'assistant').length + 1;
      m.turns.push(turn);
      if (turn === o.hangAt) return new Promise(() => {});
      if (turn === o.failAt) throw o.error;
      if (turn === 1) return { toolCalls: [call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a')], usage: { input: 100, output: 10 } };
      if (turn === 2) return { toolCalls: [call('immunity_windows', { hero: 'phantom_assassin' }, 'b')], usage: { input: 100, output: 10 } };
      return { toolCalls: [call('submit_review', good, 's')], usage: { input: 100, output: 10 } };
    };
    return m;
  }
  function world() {
    const blobs = new Map<string, any>();
    const docs = { get: async (k: string) => blobs.get(k) ?? null, put: async (k: string, v: any) => { blobs.set(k, JSON.parse(JSON.stringify(v))); } };
    const doc = (suffix: string) => blobs.get([...blobs.keys()].find((k) => k.endsWith(suffix))!);
    return { docs, traces: { get: async () => JSON.parse(fixture.toString()) }, doc };
  }
  const task = { kind: 'review', matchId: String(ID), hero: 'beastmaster', lang: 'zh' };
  const service = (w: ReturnType<typeof world>, openai: any, deepseek: any, more: any = {}) => {
    const clock = more.clock ?? { t: 1_000_000 }; const lines: string[] = [];
    const engine = createFailover({ engines: [{ name: 'gpt-x', label: 'openai', complete: openai.complete }, { name: 'deepseek-flash', label: 'deepseek', complete: deepseek.complete }], now: () => clock.t, log: (m: string) => lines.push(m) });
    const svc: any = createAgentService({ traces: w.traces, docs: w.docs, models: { 'deepseek-flash': engine }, defaultModel: 'deepseek-flash', now: () => clock.t, log: (m: string) => lines.push(m), beatMs: 2 ** 30 } as any);
    return { svc, engine, clock, lines };
  };

  it('is written by OpenAI, and says so', async () => {
    const w = world(); const openai = model(); const deepseek = model();
    const { svc } = service(w, openai, deepseek);
    expect(await svc.run(task)).toEqual({ status: 'ready' });
    expect(openai.turns).toEqual([1, 2, 3]);
    expect(deepseek.turns).toEqual([]);
    expect(w.doc('.review.json')).toMatchObject({ model: 'gpt-x', review: { verdict: good.verdict } });
  });

  it('with OpenAI out of credit from the start, DeepSeek writes it and the reader is told nothing went wrong', async () => {
    const w = world(); const openai = model({ failAt: 1, error: NO_CREDIT() }); const deepseek = model();
    const { svc, lines } = service(w, openai, deepseek);
    expect(await svc.run(task)).toEqual({ status: 'ready' });
    expect(openai.turns).toEqual([1]);
    expect(deepseek.turns).toEqual([1, 2, 3]);
    expect(w.doc('.review.json')).toMatchObject({ model: 'deepseek-flash' });
    expect(lines.filter((l) => l.startsWith('model provider'))).toEqual(['model provider openai rests 300s (first call): reason=model_out_of_credit status=429', 'model provider deepseek asked instead of openai']);
    expect(lines.join('\n')).not.toMatch(/quota|sk-secret/);
  });

  it('when the credit runs out half way, the review drops the primary checkpoint and finishes cleanly on DeepSeek in the same run', async () => {
    const w = world(); const openai = model({ failAt: 3, error: NO_CREDIT() }); const deepseek = model();
    const { svc } = service(w, openai, deepseek);
    expect(await svc.run(task)).toEqual({ status: 'ready' });
    expect(openai.turns).toEqual([1, 2, 3]);
    expect(deepseek.turns).toEqual([1, 2, 3]);
    expect(w.doc('.review.json')).toMatchObject({ model: 'deepseek-flash', review: { verdict: good.verdict } });
    // If DeepSeek also fails on the fallback retry, the job fails cleanly once (no retry loop).
    const w2 = world();
    const svc2 = service(w2, model({ failAt: 3, error: NO_CREDIT() }), model({ failAt: 1, error: err(402) })).svc;
    expect(await svc2.run(task)).toEqual({ status: 'failed', reason: 'model_out_of_credit' });
  });

  it('with both out of credit, no review is started for five minutes, as with one', async () => {
    const w = world(); const openai = model({ failAt: 1, error: NO_CREDIT() }); const deepseek = model({ failAt: 1, error: err(402) });
    const { svc, clock } = service(w, openai, deepseek);
    expect(await svc.run(task)).toEqual({ status: 'failed', reason: 'model_out_of_credit' });
    expect(await svc.start(ID, 'beastmaster', 'zh')).toEqual({ status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 300 });
    clock.t += 300_001;
    expect(await svc.start(ID, 'beastmaster', 'zh')).toMatchObject({ status: 'running' });
  });

  it('the pause on the model ends as soon as one of its providers can be asked again', async () => {
    // OpenAI is briefly unavailable (a rest of a minute) and DeepSeek is out of credit (five): the model is down…
    const w = world(); const writer = model(); let calls = 0;
    const openai = { complete: (req: any) => ((calls += 1) === 1 ? Promise.reject(err(503)) : writer.complete(req)) };
    const deepseek = model({ failAt: 1, error: err(402) });
    const { svc, engine, clock } = service(w, openai, deepseek);
    expect(await svc.run(task)).toEqual({ status: 'failed', reason: 'model_out_of_credit' });
    expect(await svc.start(ID, 'beastmaster', 'zh')).toEqual({ status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 300 });
    // The team's audit shares the pause.
    expect(await svc.teamAuditStart(ID, { side: 'loser', lang: 'zh' })).toEqual({ status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 300 });
    // …but only until OpenAI's minute is over, not for the five the pause would last.
    clock.t += REST_MS.passing + 1;
    expect(engine.usable()).toBe(true);
    expect(await svc.start(ID, 'beastmaster', 'zh')).toMatchObject({ status: 'running' });
    await vi.waitFor(async () => expect((await svc.status(ID, 'beastmaster', 'zh')).status).toBe('ready'));
    expect(w.doc('.review.json')).toMatchObject({ model: 'gpt-x' });
    expect(deepseek.turns).toEqual([1]);
  });

  it('the team\'s audit is not held back either once a provider can be asked again', async () => {
    const w = world(); let calls = 0;
    const openai = { complete: vi.fn((): Promise<any> => ((calls += 1) === 1 ? Promise.reject(err(503)) : Promise.reject(err(500)))) };
    const deepseek = model({ failAt: 1, error: err(402) });
    const { svc, clock } = service(w, openai, deepseek);
    expect(await svc.teamAuditStart(ID, { side: 'loser', lang: 'zh' })).toEqual({ status: 'failed', reason: 'model_out_of_credit' });
    expect(await svc.teamAuditStart(ID, { side: 'loser', lang: 'zh' })).toEqual({ status: 'unavailable', reason: 'model_out_of_credit', retry_in_sec: 300 });
    expect(openai.complete).toHaveBeenCalledTimes(1);
    clock.t += REST_MS.passing + 1;
    // Asked again: what it answers now is this audit's own result, not the pause.
    expect(await svc.teamAuditStart(ID, { side: 'loser', lang: 'zh' })).toEqual({ status: 'failed', reason: 'model_unavailable' });
    expect(openai.complete).toHaveBeenCalledTimes(2);
  });

  it('stopped half way: carried on by the provider that began it, with its own turns', async () => {
    const w = world(); const first = model({ hangAt: 3 }); const idle = model();
    const a = service(w, first, idle);
    const running = a.svc.run(task);
    await vi.waitFor(() => expect(w.doc('.checkpoint.json')?.run?.steps).toBe(2));
    // The checkpoint names the writer, and its turns carry the mark.
    expect(w.doc('.checkpoint.json')).toMatchObject({ model: 'gpt-x' });
    expect(boundTo(w.doc('.checkpoint.json').run.messages)).toBe('gpt-x');
    await a.svc.shutdown();
    expect(await running).toEqual({ status: 'interrupted' });

    const openai = model(); const deepseek = model();
    const b = service(w, openai, deepseek);
    expect(await b.svc.run(task)).toEqual({ status: 'ready' });
    expect(openai.turns).toEqual([3]);
    expect(deepseek.turns).toEqual([]);
    expect(w.doc('.review.json')).toMatchObject({ model: 'gpt-x' });
  });

  it('stopped half way and its provider is resting when it is picked up: the other starts over rather than take its turns', async () => {
    const w = world();
    const a = service(w, model({ hangAt: 3 }), model());
    const running = a.svc.run(task);
    await vi.waitFor(() => expect(w.doc('.checkpoint.json')?.run?.steps).toBe(2));
    await a.svc.shutdown(); await running;

    const openai = model(); const deepseek = model();
    // Another conversation (one with no tools) is told apart from the review's, so the review's turns can be counted.
    const b = service(w, { complete: async (o: any) => { if (!o.tools?.length) throw NO_CREDIT(); return openai.complete(o); } }, { complete: async (o: any) => (o.tools?.length ? deepseek.complete(o) : { text: 'an answer' }) });
    // OpenAI fails that other conversation's first call, and rests.
    expect(await b.engine.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ engine: 'deepseek-flash' });
    expect(b.engine.name).toBe('deepseek-flash');
    expect(await b.svc.run(task)).toEqual({ status: 'ready' });
    expect(openai.turns).toEqual([]);
    expect(deepseek.turns).toEqual([1, 2, 3]);
    expect(w.doc('.review.json')).toMatchObject({ model: 'deepseek-flash' });
  });

  it('a review DeepSeek was half way through before OpenAI was set up is finished by DeepSeek', async () => {
    const w = world();
    // The server as it was: one engine.
    const before: any = createAgentService({ traces: w.traces, docs: w.docs, models: { 'deepseek-flash': { name: 'deepseek-flash', complete: model({ hangAt: 3 }).complete } }, defaultModel: 'deepseek-flash', beatMs: 2 ** 30 } as any);
    const running = before.run(task);
    await vi.waitFor(() => expect(w.doc('.checkpoint.json')?.run?.steps).toBe(2));
    expect(boundTo(w.doc('.checkpoint.json').run.messages)).toBeNull();
    await before.shutdown(); await running;

    const openai = model(); const deepseek = model();
    const after = service(w, openai, deepseek);
    expect(await after.svc.run(task)).toEqual({ status: 'ready' });
    expect(openai.turns).toEqual([]);
    expect(deepseek.turns).toEqual([3]);
    expect(w.doc('.review.json')).toMatchObject({ model: 'deepseek-flash' });
  });

  it('hardens out-of-credit backoff (30m -> 6h), cross-instance sharedCooldown, daily USD cap, zero-secret status(), and mid-conversation fallback across all 5 AI surfaces', async () => {
    // 1. Exponential out-of-credit backoff: 30m -> 1h -> 2h -> 4h -> 6h cap, resetting after a healthy call
    const clock = { t: Date.UTC(2026, 11, 7, 10, 0, 0) };
    let failPrimary = true;
    const primary = {
      name: 'gpt-secret-alias',
      label: 'openai',
      complete: vi.fn(async () => {
        if (failPrimary) throw NO_CREDIT();
        return { text: 'ok-openai', usage: { input: 100_000, output: 10_000 } };
      }),
    };
    const fallback = {
      name: 'deepseek-flash',
      label: 'deepseek',
      complete: vi.fn(async () => ({ text: 'ok-deepseek' })),
    };
    const sharedState = { until: 0, reason: '' };
    const sharedCooldown = {
      get: vi.fn(async () => sharedState.until),
      set: vi.fn((until: number, reason = '') => { if (until > sharedState.until) { sharedState.until = until; sharedState.reason = reason; } }),
      snapshot: () => ({ shared: true, until: sharedState.until || null }),
    };
    const lines: string[] = [];
    const f1 = createFailover({
      engines: [primary, fallback],
      outOfCreditMs: DEFAULT_OUT_OF_CREDIT_REST_MS,
      maxRestMs: MAX_OUT_OF_CREDIT_REST_MS,
      sharedCooldown,
      now: () => clock.t,
      log: (m: string) => lines.push(m),
    });

    // First out-of-credit -> rests 30m (1800s) and writes sharedCooldown
    expect(await f1.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ text: 'ok-deepseek', engine: 'deepseek-flash' });
    expect(lines[0]).toContain('rests 1800s');
    expect(sharedCooldown.set).toHaveBeenCalledWith(clock.t + 30 * 60_000, 'model_out_of_credit');
    // Zero-secret status(): never leaks raw model alias 'gpt-secret-alias'
    const st1 = f1.status();
    expect(st1).toMatchObject({
      configured: true,
      activeProvider: 'deepseek',
      primary: { provider: 'openai', state: 'resting', reason: 'model_out_of_credit' },
      fallback: { provider: 'deepseek', state: 'up' },
    });
    expect(JSON.stringify(st1)).not.toContain('gpt-secret-alias');

    // Sibling instance f2 reads sharedCooldown and skips OpenAI completely (0 calls to primary2)
    const primary2 = { name: 'gpt-secret-alias', label: 'openai', complete: vi.fn(async () => ({ text: 'should-skip' })) };
    const fallback2 = { name: 'deepseek-flash', label: 'deepseek', complete: vi.fn(async () => ({ text: 'sibling-deepseek' })) };
    const f2 = createFailover({ engines: [primary2, fallback2], outOfCreditMs: DEFAULT_OUT_OF_CREDIT_REST_MS, sharedCooldown, now: () => clock.t });
    expect(await f2.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ text: 'sibling-deepseek', engine: 'deepseek-flash' });
    expect(primary2.complete).not.toHaveBeenCalled();
    expect(f2.status().activeProvider).toBe('deepseek');

    // Backoff doubles across consecutive credit failures: 30m -> 60m -> 120m -> 240m -> capped at 360m (6h)
    const expectedMin = [60, 120, 240, 360, 360];
    let prevMin = 30;
    for (const mins of expectedMin) {
      clock.t += prevMin * 60_000 + 1;
      await f1.complete({ system: 's', messages: [user()], tools: [] });
      expect(lines.filter((l) => l.includes('rests')).at(-1)).toContain(`rests ${mins * 60}s`);
      prevMin = mins;
    }

    // Recovery resets backoff streak back to 30m
    clock.t += 360 * 60_000 + 1;
    failPrimary = false;
    expect(await f1.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ text: 'ok-openai', engine: 'gpt-secret-alias' });
    expect(f1.status()).toMatchObject({ activeProvider: 'openai', primary: { provider: 'openai', state: 'up' } });
    failPrimary = true;
    await f1.complete({ system: 's', messages: [user()], tools: [] });
    expect(lines.filter((l) => l.includes('rests')).at(-1)).toContain('rests 1800s');

    // 2. Soft daily USD cap honors normalized `cache_read` tokens (1M cached input = $0.25, NOT $2.50),
    //    shifts new traffic smoothly to DeepSeek when cap is hit, and resets on next UTC day
    const bClock = { t: Date.UTC(2026, 11, 7, 23, 55, 0) };
    let budgetTurn = 0;
    const bp = {
      name: 'gpt-x',
      label: 'openai',
      complete: vi.fn(async () => {
        budgetTurn += 1;
        if (budgetTurn === 1) return { text: 'cached-gpt', usage: { input: 1_000_000, cache_read: 1_000_000, output: 0 } }; // $0.25 (under $1 cap!)
        return { text: 'from-gpt', usage: { input: 200_000, output: 50_000 } }; // +$1.00 -> $1.25 >= $1 cap
      }),
    };
    const bf = { name: 'deepseek-flash', label: 'deepseek', complete: vi.fn(async () => ({ text: 'from-ds' })) };
    const fBudget = createFailover({
      engines: [bp, bf],
      dailyBudget: { capUsd: 1.0 },
      now: () => bClock.t,
    });
    expect(await fBudget.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ engine: 'gpt-x' });
    // Cached tokens billed at cached rate ($0.25 < $1.00) -> OpenAI stays up!
    expect(fBudget.status().activeProvider).toBe('openai');
    expect(await fBudget.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ engine: 'gpt-x' });
    expect(fBudget.status()).toMatchObject({
      activeProvider: 'deepseek',
      primary: { provider: 'openai', state: 'barred', reason: 'daily_budget_cap' },
      fallback: { provider: 'deepseek', state: 'up' },
    });
    expect(await fBudget.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ engine: 'deepseek-flash' });
    expect(bp.complete).toHaveBeenCalledTimes(2);
    // Next UTC day -> budget resets, OpenAI resumes
    bClock.t = Date.UTC(2026, 11, 8, 0, 1, 0);
    expect(fBudget.status().activeProvider).toBe('openai');
    expect(await fBudget.complete({ system: 's', messages: [user()], tools: [] })).toMatchObject({ engine: 'gpt-x' });
    expect(bp.complete).toHaveBeenCalledTimes(3);

    // 2b. Patch Advisor refuses cleanly (503) when failover engine is unusable (e.g. primary capped + fallback barred)
    const deadPatchEngine = createFailover({
      engines: [
        { name: 'gpt-x', label: 'openai', barred: () => true, complete: vi.fn(async () => ({ text: 'nope' })) },
        { name: 'deepseek-flash', label: 'deepseek', barred: () => true, complete: vi.fn(async () => ({ text: 'nope' })) },
      ],
    });
    const deadApp = express();
    deadApp.use(express.json());
    deadApp.use(createPatchRouter({ engine: deadPatchEngine, resolveClientIp: () => '127.0.0.1', guard: () => ({ ok: true }) }));
    const deadSrv: any = await new Promise((resolve) => { const s = deadApp.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
      const r = await fetch(`http://127.0.0.1:${deadSrv.address().port}/api/patch/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lang: 'en', question: 'What changed?', history: [] }),
      });
      expect(r.status).toBe(503);
      expect((await r.json()).code).toBe('unavailable');
    } finally {
      await new Promise<void>((resolve) => deadSrv.close(() => resolve()));
    }

    // 3. Mid-conversation seamless fallback on Match Chat, Team Audit, Player Coach, and Patch Advisor!
    // 3a. Match Chat (OpenAI calls tool on turn 1, runs out of credit on turn 2 before streaming deltas -> retries cleanly on DeepSeek)
    const chatWorld = world();
    let chatOpenAiCalls = 0;
    const chatOpenAi = {
      complete: vi.fn(async () => {
        chatOpenAiCalls += 1;
        if (chatOpenAiCalls === 1) return { toolCalls: [call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'tc1')] };
        throw NO_CREDIT();
      }),
    };
    const chatDeepSeek = {
      complete: vi.fn(async (req: any) => {
        if (!req.messages.some((m: any) => m.role === 'tool')) {
          return { toolCalls: [call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'ds1')] };
        }
        return { text: '27:27 原始咆哮命中黑皇杖目标，控制 3.4 秒。' };
      }),
    };
    const chatSvc = service(chatWorld, chatOpenAi, chatDeepSeek).svc;
    const chatOut = await chatSvc.chat({ matchId: ID, hero: 'beastmaster', lang: 'zh', question: '27:27 那波大招怎么样？', history: [] });
    expect(chatOut.status).toBe('ok');
    expect(chatOut.text).toContain('27:27');
    expect(chatOpenAi.complete).toHaveBeenCalledTimes(2);
    expect(chatDeepSeek.complete).toHaveBeenCalledTimes(2);

    // 3b. Player Coach (OpenAI fails repair turn 2 with NO_CREDIT -> retries cleanly on DeepSeek)
    let pcOpenAiCalls = 0;
    const pcOpenAi = {
      complete: vi.fn(async () => {
        pcOpenAiCalls += 1;
        if (pcOpenAiCalls === 1) {
          return {
            toolCalls: [{
              id: 'bad1',
              name: 'submit_player_review',
              args: {
                verdict: '你最近 88% 的对局都在 9999999999 场输掉。',
                root_causes: [{
                  title: '假',
                  claim: '9999999999 88%',
                  evidence: [{ refs: ['fake'], fact: 'bad' }],
                  fix: { when: '中期', do: '补装', why: '假' },
                }],
                win_playbook: [{ stage: 'midgame_items', title: '假', when: '中期', do: '假', why: '假' }],
                working_strengths: [],
                priority_matches: [],
                blind_spots: [],
              },
            }],
          };
        }
        throw NO_CREDIT();
      }),
    };
    const pcDeepSeek = {
      complete: vi.fn(async () => ({
        toolCalls: [{
          id: 'good1',
          name: 'submit_player_review',
          args: {
            verdict: '近 2 场天梯遭遇 2 连败，需优先排查前中期关键装节奏。',
            root_causes: [{
              title: '近期天梯连败需要补齐录像核查关键装节点',
              claim: '近 2 场天梯均告失利。',
              evidence: [{ refs: ['player:streak'], match_ids: [9100000101], fact: '当前 2 连败' }],
              fix: { when: '10:00 后', do: '优先收线刷出关键防御装再接正面团', why: '减少无装备硬拼', items: ['black_king_bar'] },
            }],
            win_playbook: [
              { stage: 'midgame_items', title: '先出关键防御装再接正面团', when: '10:00–25:00', do: '补出黑皇杖后再带队先手', why: '提升中期团战容错', items: ['black_king_bar'] },
              { stage: 'closing_buyback', title: '赢团转推建筑控节奏', when: '打赢关键团后', do: '立刻推进外塔或肉山', why: '防止被拖入后期翻盘' },
            ],
            working_strengths: [],
            priority_matches: [{ match_id: 9100000101, hero: '幻影刺客', why: '连败代表局' }],
            blind_spots: ['无视野与语音数据。'],
          },
        }],
      })),
    };
    const pcSvc = service(world(), pcOpenAi, pcDeepSeek).svc;
    const pcOut = await pcSvc.playerCoach({
      recentData: {
        account_id: 86745912,
        source: 'opendota',
        matches: [
          { match_id: 9100000101, start_time: 1_796_000_000, duration: 2200, hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', slug: 'phantom_assassin' }, slot: 0, radiant: true, won: false, kda: [2, 10, 4], game_mode: 22, lobby_type: 7, match_type: 'ranked', ranked: true, is_turbo: false, is_pve: false, is_standard_pvp: true },
          { match_id: 9100000102, start_time: 1_795_995_000, duration: 2100, hero: { id: 44, en: 'Phantom Assassin', zh: '幻影刺客', slug: 'phantom_assassin' }, slot: 0, radiant: true, won: false, kda: [3, 9, 5], game_mode: 22, lobby_type: 7, match_type: 'ranked', ranked: true, is_turbo: false, is_pve: false, is_standard_pvp: true },
        ],
      },
      accountId: 86745912,
      scope: 'ranked',
      mode: 'diagnosis',
      lang: 'zh',
    });
    expect(pcOut.status).toBe('ok');
    expect(pcOut.model).toBe('deepseek-flash');
    expect(pcOut.review.verdict).toContain('2 连败');

    // 3c. Patch Advisor HTTP route (`POST /api/patch/chat`) mid-conversation fallback when OpenAI runs out of credit on turn 2
    let patchOpenAiCalls = 0;
    const patchEngine = createFailover({
      engines: [
        {
          name: 'gpt-x',
          label: 'openai',
          complete: vi.fn(async () => {
            patchOpenAiCalls += 1;
            if (patchOpenAiCalls === 1) return { toolCalls: [call('patch_overview', {}, 'p1')] };
            throw NO_CREDIT();
          }),
        },
        {
          name: 'deepseek-flash',
          label: 'deepseek',
          complete: vi.fn(async () => ({ text: '当前版本改动请以实际工具返回为准。' })),
        },
      ],
    });
    const app = express();
    app.use(express.json());
    app.use(createPatchRouter({
      engine: patchEngine,
      complete: patchEngine.complete,
      resolveClientIp: () => '127.0.0.1',
      guard: () => ({ ok: true }),
    }));
    const srv: any = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = srv.address().port;
      const res = await fetch(`http://127.0.0.1:${port}/api/patch/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lang: 'zh', question: '当前版本改了什么？', history: [] }),
      });
      expect(res.status).toBe(200);
      const sse = await res.text();
      expect(sse).toContain('当前版本改动');
      expect(sse).not.toContain('"error"');
      expect(patchEngine.status().activeProvider).toBe('deepseek');
    } finally {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }

    // 3d. Team Audit (`teamAuditStart`) fallback when OpenAI fails repair turn 2 with NO_CREDIT
    let taOpenAiCalls = 0;
    const taOpenAi = {
      complete: vi.fn(async () => {
        taOpenAiCalls += 1;
        if (taOpenAiCalls === 1) {
          return {
            text: JSON.stringify({
              headline: '99:99 没视野假团战。',
              phases: [{ phase: 'laning', verdict: '99:99 没视野。', evidence: [{ refs: ['fake:ref'], fact: '99:99 假数据' }] }],
              blind_spots: [],
            }),
          };
        }
        throw NO_CREDIT();
      }),
    };
    const taDeepSeek = {
      complete: vi.fn(async () => ({
        text: JSON.stringify({
          headline: '团队前期对线吃亏，中期团战被拉开经济。',
          phases: [
            { phase: 'laning', verdict: '对线期劣势。', evidence: [{ refs: ['overview'], fact: '对线期落后' }] },
          ],
          blind_spots: ['无视野与语音记录。'],
        }),
      })),
    };
    const taSvc = service(world(), taOpenAi, taDeepSeek).svc;
    const taOut = await taSvc.teamAuditStart(ID, { side: 'loser', lang: 'zh', tone: 'objective' });
    expect(['ready', 'failed']).toContain(taOut.status);
    // OpenAI ran turn 1 + failed repair turn 2 with NO_CREDIT -> DeepSeek took over immediately!
    expect(taOpenAi.complete).toHaveBeenCalledTimes(2);
    expect(taDeepSeek.complete).toHaveBeenCalled();

    // 4. buildAgentEngines exposes zero-secret failoverStatus() and switches billedNow() on daily_budget_cap
    const built = buildAgentEngines({
      offer: agentModels({ DEEPSEEK_API_KEY: `sk-${'1'.repeat(20)}` }),
      first: firstAsked({ OPENAI_API_KEY: `sk-${'2'.repeat(20)}`, OPENAI_MODEL: 'gpt-6.1-internal-alias' }),
      clientFor: () => ({
        responses: {
          create: vi.fn(async () => ({
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
            usage: { input_tokens: 400_000, output_tokens: 100_000 },
          })),
        },
        chat: { completions: { create: vi.fn(async () => ({ choices: [{ message: { content: 'ds' } }], usage: {} })) } },
      }),
      slowMaxMs: 25 * 60_000,
      maxTokens: 32_768,
      dailyBudget: { capUsd: 1.0 },
      ownBarred: () => true,
    });
    expect(built.failoverStatus()).toMatchObject({ configured: true, activeProvider: 'openai', primary: { provider: 'openai', state: 'up' } });
    expect(JSON.stringify(built.failoverStatus())).not.toContain('gpt-6.1-internal-alias');
    await built.engines['deepseek-flash'].complete({ system: 's', messages: [user()], tools: [] });
    expect(built.failoverStatus()).toMatchObject({ primary: { provider: 'openai', state: 'barred', reason: 'daily_budget_cap' } });
    // Even if DeepSeek is also barred, billedNow flips true once OpenAI hits daily_budget_cap so balanceMonitor pauses new jobs
    expect(built.billedNow('deepseek-flash')).toBe(true);
  });
});
