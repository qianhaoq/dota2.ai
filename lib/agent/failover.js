/**
 * Several providers behind one engine, asked in order (#633): the first that is not resting answers. One that
 * fails a conversation's first call rests and the next is asked, so the reader does not see the failure.
 *
 * A conversation stays with the provider that began it. A provider's tool-call turns go back to it with the next
 * request, and they are not interchangeable: DeepSeek's thinking mode rejects a tool-call turn without the
 * reasoning it wrote (loop.js), which another provider's turn never has. So every reply is marked with the engine
 * that gave it (`providerState`, which the loop keeps on the assistant turn as `provider_state`, checkpoints
 * included), and a request whose messages carry a mark goes to that engine and to no other. If that engine fails
 * then, the error is the caller's: the conversation cannot be moved, and the next one begins on another provider.
 *
 * Pure: no network, and the clock is passed in.
 */
import { MODEL_DOWN_REASONS, reviewFailure } from './modelFailure.js';

/** How long a provider rests after a failure: one the next call would meet too (credit, key, model name), or any other. */
export const REST_MS = Object.freeze({ lasting: 5 * 60_000, passing: 60_000 });

/** The engine a conversation is bound to: the mark on its last assistant turn that has one, or null. */
export function boundTo(messages) {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i -= 1) {
    const m = messages[i];
    const s = m?.role === 'assistant' ? m.provider_state : null;
    if (s && typeof s === 'object' && typeof s.engine === 'string' && s.engine) return s.engine;
  }
  return null;
}

/** Whether a conversation is under way: a turn of tool calls has been written. */
const underWay = (messages) => (messages ?? []).some((m) => m?.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length > 0);

/** The messages as the engine itself wrote them: its own replay state back in place of the mark. */
function unmarked(messages) {
  if (!messages?.some((m) => m?.role === 'assistant' && m.provider_state !== undefined)) return messages;
  return messages.map((m) => {
    if (m?.role !== 'assistant' || m.provider_state === undefined) return m;
    const { provider_state: s, ...rest } = m;
    return s && typeof s === 'object' && 'state' in s ? { ...rest, provider_state: s.state } : rest;
  });
}

/**
 * @param {{
 *   engines: { name: string, label?: string, complete: Function, barred?: () => boolean }[],
 *   maxMs?: number,
 *   now?: () => number,
 *   log?: (msg: string) => void,
 * }} o
 * `engines`: in the order they are asked; the last is the one a conversation already under way with no mark is
 * given to (it was begun before this server asked several: by the catalog's own provider, which comes last).
 * `label`: what the log calls an engine (a provider's name, never a model name somebody chose).
 * `barred`: whether this engine may not begin a conversation now, for a reason outside this module (its account
 * was read as empty: modelBalance.js). A barred engine is not asked when another fails a first call — the gate
 * that keeps a review from starting on an empty account holds for a fallback too. A conversation it began is
 * still its own to carry on.
 * `maxMs`: how long a review may take on this engine, when its engines differ.
 *
 * The engine: `complete` as any engine's, each reply also saying which engine gave it (`engine`);
 * `name`, the engine a conversation begun now would be given to; `usable()`, whether one is neither resting nor
 * barred;
 * `continues(name)`, whether a conversation the named engine began can be carried on now.
 */
export function createFailover({ engines, maxMs, now = () => Date.now(), log = () => {} }) {
  const names = engines.map((e) => e?.name);
  if (!engines.length || names.some((n) => typeof n !== 'string' || !n) || new Set(names).size !== names.length) {
    throw new Error('failover: every engine needs a name of its own');
  }
  const byName = new Map(engines.map((e) => [e.name, e]));
  const own = engines[engines.length - 1];
  /** @type {Map<string, { reason: string, until: number }>} */
  const rests = new Map();
  const resting = (e) => { const r = rests.get(e.name); if (r && r.until <= now()) rests.delete(e.name); return rests.has(e.name); };
  const called = (e) => e.label ?? e.name;
  const barred = (e) => typeof e.barred === 'function' && e.barred() === true;
  /** The engines a conversation may begin on now. All barred: asked all the same — whether one begins at all is the caller's gate. */
  const open = () => { const free = engines.filter((e) => !barred(e)); return free.length ? free : engines; };

  const rest = (e, error, when) => {
    const why = reviewFailure(error);
    const ms = MODEL_DOWN_REASONS.has(why.reason) || why.status === 404 ? REST_MS.lasting : REST_MS.passing;
    rests.set(e.name, { reason: why.reason, until: now() + ms });
    log(`model provider ${called(e)} rests ${Math.round(ms / 1000)}s (${when}): reason=${why.reason}${why.status != null ? ` status=${why.status}` : ''}`);
  };
  /** A caller that gave up (its own cancel) says nothing about the provider; one that ran out of time waiting does. */
  const cancelled = (signal) => Boolean(signal?.aborted) && signal.reason?.name !== 'TimeoutError';
  const marked = (e, reply) => ({
    ...reply,
    engine: e.name,
    providerState: { engine: e.name, ...(reply?.providerState !== undefined ? { state: reply.providerState } : {}) },
  });
  const ask = (e, o, extra = {}) => e.complete({ ...o, ...extra, messages: unmarked(o.messages) });

  async function complete(o) {
    const bound = boundTo(o.messages) ?? (underWay(o.messages) ? own.name : null);
    if (bound != null) {
      const e = byName.get(bound);
      if (!e) throw new Error('failover: this conversation was begun by a provider this server no longer has');
      try { return marked(e, await ask(e, o)); } catch (error) {
        // The caller's own stop (a cancel, or the time the whole job was given) says nothing about the provider;
        // a per-request first-byte or stream-stall timeout (`error.llmTimeout`) IS a provider hang and cools it down.
        if (!o.signal?.aborted || error?.llmTimeout === true) rest(e, error, 'conversation under way');
        throw error;
      }
    }
    const pool = open();
    const awake = pool.filter((e) => !resting(e));
    // All resting: a rest is a guess about the next call, not a fact, so they are asked all the same.
    const order = awake.length ? awake : pool;
    for (let i = 0; i < order.length; i += 1) {
      const e = order[i];
      let shown = false;
      const onDelta = typeof o.onDelta === 'function' ? (d) => { shown = true; o.onDelta(d); } : null;
      try { return marked(e, await ask(e, o, onDelta ? { onDelta } : {})); } catch (error) {
        if (cancelled(o.signal) && error?.llmTimeout !== true) throw error;
        rest(e, error, 'first call');
        // Out of time, text already on the reader's screen, or nobody left to ask: this failure is the answer.
        if (o.signal?.aborted || shown || i === order.length - 1) {
          if (i === order.length - 1) for (const b of engines) if (!pool.includes(b)) log(`model provider ${called(b)} not asked instead of ${called(e)}: it may not begin a conversation now`);
          throw error;
        }
        log(`model provider ${called(order[i + 1])} asked instead of ${called(e)}`);
      }
    }
    throw new Error('failover: no engine');
  }

  return {
    get name() { const pool = open(); return (pool.find((e) => !resting(e)) ?? pool[0]).name; },
    ...(Number.isFinite(maxMs) ? { maxMs } : {}),
    complete,
    usable: () => engines.some((e) => !resting(e) && !barred(e)),
    continues: (name) => { const e = typeof name === 'string' ? byName.get(name) : null; return Boolean(e) && !resting(e); },
  };
}

/**
 * An engine's `complete`, and the name of the engine that answered: an engine that is several says so on each
 * reply; for any other it is the engine's own name.
 * @param {{ name?: string | null, complete: Function }} engine
 */
export function tracked(engine) {
  let last = null;
  return {
    complete: async (o) => {
      const reply = await engine.complete(o);
      if (typeof reply?.engine === 'string' && reply.engine) last = reply.engine;
      return reply;
    },
    name: () => last ?? engine.name ?? null,
  };
}
