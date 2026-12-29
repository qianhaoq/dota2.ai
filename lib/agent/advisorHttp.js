/**
 * Shared advisor transport. All registered surfaces share per-caller and
 * global capacity, the model circuit breaker, BYOK limits and disconnect
 * refunds. Logging conversation content requires an explicit per-route sink.
 */
import { asyncHandler } from '../asyncHandler.js';
import { rateLimitKey } from '../rateLimitKey.js';
import { createSlots } from './slots.js';
import { createHttpAdmitter, sendRefusal } from './httpAdmit.js';
import { BYOK_CHAT_MAX_MS, byokErrorCode, createByokConcurrencyGuard, parseByokHeader } from './byok.js';
import { canRetryOnFallback, maxFallbackRetries } from './failover.js';
import { MODEL_DOWN_REASONS, reviewFailure } from './modelFailure.js';
import { MODEL_DOWN_MS } from './service/reviewRunner.js';
import { checkEngineAvailability } from './verifiedRunner.js';

export function createAdvisorChat(deps) {
  const { resolveClientIp } = deps;
  const engine = deps.engine ?? null;
  const complete = deps.complete ?? engine?.complete ?? null;
  const balanceMonitor = deps.balanceMonitor ?? null;
  const modelDown = deps.modelDown instanceof Map ? deps.modelDown : null;
  const modelKey = typeof deps.modelKey === 'string' ? deps.modelKey : '';
  const now = deps.now ?? (() => Date.now());
  const log = deps.log ?? (() => {});
  const admit = createHttpAdmitter({ llm: deps.llm });
  const isInternal = (req) => req.get?.('x-dota2ai-internal') === '1';
  const chatLimiter = deps.chatLimiter ?? createSlots({ limit: 8, windowMs: 60_000 });
  const chatCallerDaily = deps.chatCallerDaily ?? (deps.chatCallerDailyMax > 0 ? createSlots({ limit: deps.chatCallerDailyMax, windowMs: 86_400_000 }) : null);
  const chatGlobal = createSlots({ limit: 300, windowMs: 60_000 });
  const byokGuard = deps.byokGuard ?? createByokConcurrencyGuard({ perCallerMax: 4, globalMax: 40 });
  const byokChatLimiter = deps.byokChatLimiter ?? createSlots({ limit: 20, windowMs: 60_000 });
  const byokChatGlobal = createSlots({ limit: 300, windowMs: 60_000 });
  const byokAuthFailLimiter = deps.byokAuthFailLimiter ?? createSlots({ limit: 5, windowMs: 600_000 });
  const byokChatMaxMs = deps.byokChatMaxMs ?? BYOK_CHAT_MAX_MS;
  const key = (req) => rateLimitKey(resolveClientIp(req));

  return ({ name, parse, run, before, aboutOf, chatLog, readCache }) => asyncHandler(async (req, res) => {
    const guard = deps.guard?.(req) ?? { ok: true };
    if (!guard.ok) return res.status(guard.status).json({ code: 'forbidden', error: guard.error });
    const callerKey = key(req);
    const byokParsed = parseByokHeader(req);
    if (byokParsed.present && byokAuthFailLimiter.full?.(callerKey)) {
      const retryAfterSec = byokAuthFailLimiter.retryAfterSec?.(callerKey) ?? 600;
      res.set('Retry-After', String(retryAfterSec));
      return res.status(429).json({ code: 'rate_limited', error: 'Too many invalid API key attempts; try again later', retryAfterSec });
    }
    if (byokParsed.error) {
      byokAuthFailLimiter.tryConsume(callerKey);
      return res.status(400).json({ code: byokParsed.error, error: 'Invalid BYOK provider, model, or API key format' });
    }
    const isByok = byokParsed.present;
    if (isByok && !deps.byok) return res.status(501).json({ code: 'byok_not_enabled', error: 'BYOK is not enabled on this server' });
    const body = parse(req.body);
    if (body.error) return res.status(400).json({ code: body.error, error: 'Invalid question' });
    // Public default cache hits return immediately over SSE without touching LLM quota, circuit breakers, or BYOK slots.
    if (typeof readCache === 'function') {
      const hit = await readCache(body, { ...(deps.manifestSecret ? { manifestSecret: deps.manifestSecret } : {}) }).catch(() => null);
      if (hit && typeof hit.text === 'string' && hit.text) {
        res.status(200);
        res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
        res.flushHeaders?.();
        if (hit.evidence?.length) res.write(`data: ${JSON.stringify({ evidence: hit.evidence })}\n\n`);
        res.write(`data: ${JSON.stringify({
          text: hit.text,
          cached: true,
          ...(hit.guide_spec ? { guide_spec: hit.guide_spec } : {}),
          ...(hit.version != null ? { version: hit.version } : {}),
          ...(hit.generated_at ? { generated_at: hit.generated_at } : {}),
          ...(hit.turn_manifest ? { turn_manifest: hit.turn_manifest } : {}),
        })}\n\n`);
        res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
        res.end();
        log(`${name} cache hit`);
        return undefined;
      }
    }
    // Nothing is spent on a turn that cannot be answered.
    if (!isByok && !complete) return res.status(503).json({ code: 'unavailable', error: 'The advisor is not configured' });
    if (!isByok) {
      const blocked = checkEngineAvailability({ modelKey, engine, modelDown, balanceMonitor, now });
      if (blocked) {
        if (blocked.retry_in_sec) res.set('Retry-After', String(blocked.retry_in_sec));
        return res.status(503).json({ code: 'unavailable', error: 'The advisor model is temporarily unavailable',
          ...(blocked.reason === 'model_out_of_credit' ? { reason: blocked.reason } : {}), retry_in_sec: blocked.retry_in_sec });
      }
      if (typeof engine?.usable === 'function' && engine.usable() === false) {
        return res.status(503).json({ code: 'unavailable', error: 'The advisor model is temporarily unavailable' });
      }
    }
    // Register disconnect handling BEFORE awaiting shared admission so a client leaving mid-acquire aborts immediately.
    const ac = new AbortController();
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) { gone = true; ac.abort(); } });
    let byokSlot = null;
    let callerDailyCharged = false;
    let callerDailyRefunded = false;
    const refundCallerDaily = () => {
      if (!callerDailyCharged || callerDailyRefunded) return;
      callerDailyRefunded = true;
      void chatCallerDaily?.refund?.(callerKey);
    };
    if (isByok) {
      const rc = byokChatLimiter.tryConsume(callerKey);
      if (!rc.ok) {
        res.set('Retry-After', String(rc.retryAfterSec ?? 60));
        return res.status(429).json({ code: 'rate_limited', error: 'Too many BYOK questions; try again shortly', retryAfterSec: rc.retryAfterSec ?? 60 });
      }
      const rg = byokChatGlobal.tryConsume('all');
      if (!rg.ok) {
        byokChatLimiter.refund?.(callerKey);
        res.set('Retry-After', String(rg.retryAfterSec ?? 60));
        return res.status(503).json({ code: 'busy', error: 'Server busy; try again shortly', retryAfterSec: rg.retryAfterSec ?? 60 });
      }
      const slot = byokGuard.tryAcquire(callerKey);
      if (!slot.ok) {
        byokChatLimiter.refund?.(callerKey);
        byokChatGlobal.refund?.('all');
        res.set('Retry-After', String(slot.retryAfterSec));
        return res.status(slot.status).json({ code: slot.code, error: slot.error, retryAfterSec: slot.retryAfterSec });
      }
      byokSlot = slot;
    } else {
      const no = await admit(req, [
        [chatLimiter, callerKey, 'caller'],
        ...(chatCallerDaily ? [[chatCallerDaily, callerKey, 'caller_daily']] : []),
        [chatGlobal, 'all', 'all'],
      ]);
      if (no) return gone || res.destroyed ? undefined : sendRefusal(res, no);
      if (chatCallerDaily) callerDailyCharged = true;
      if (gone || res.destroyed) { refundCallerDaily(); return undefined; }
    }
    const send = (obj) => { if (!gone && !res.writableEnded) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
    let sentDelta = false;
    try {
      if (gone || res.destroyed) { refundCallerDaily(); return undefined; }
      res.status(200);
      res.set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      res.flushHeaders?.();
      await before?.();
      if (gone || res.destroyed) { refundCallerDaily(); return undefined; }
      const runComplete = isByok ? deps.byok(byokParsed.key, { thinking: 'disabled', provider: byokParsed.provider, model: byokParsed.model }).complete : complete;
      const runSignal = isByok ? AbortSignal.any([ac.signal, AbortSignal.timeout(byokChatMaxMs)]) : ac.signal;
      const invokeAdvisor = () => run({
        complete: runComplete, body, lang: body.lang, question: body.question, history: body.history,
        isByok,
        ...(deps.manifestSecret ? { manifestSecret: deps.manifestSecret } : {}),
        signal: runSignal,
        // A step about a hero or an item carries the name to show for it: the model asks by engine key.
        onEvent: (e) => {
          if (e.type === 'tool_start') {
            const about = aboutOf?.(e.name, e.args, body.lang);
            send({ step: { tool: e.name, args: e.args, ...(about ? { about } : {}) } });
          } else if (e.type === 'text_delta' && typeof e.delta === 'string' && e.delta) {
            sentDelta = true;
            send({ delta: e.delta });
          } else if (e.type === 'text_reset' && sentDelta) {
            sentDelta = false;
            send({ replace_text: '' });
          }
        },
      });
      let out;
      const retries = maxFallbackRetries(engine);
      for (let attempt = 0; ; attempt += 1) {
        try {
          out = await invokeAdvisor();
          break;
        } catch (err) {
          if (isByok || attempt >= retries || !canRetryOnFallback(engine, err, { signal: runSignal, shown: sentDelta })) throw err;
          log(`${name} chat fallback: reason=${reviewFailure(err).reason}; retrying on fallback provider`);
        }
      }
      if (out.status === 'ok') {
        const metaFields = {
          ...(out.cached ? { cached: true } : {}),
          ...(out.guide_spec ? { guide_spec: out.guide_spec } : {}),
          ...(out.version != null ? { version: out.version } : {}),
          ...(out.generated_at ? { generated_at: out.generated_at } : {}),
          ...(out.turn_manifest ? { turn_manifest: out.turn_manifest } : {}),
        };
        if (out.evidence?.length) send({ evidence: out.evidence });
        if (sentDelta) {
          if (!out.stream_matches) send({ replace_text: out.text, ...(out.unverified.length ? { unverified: out.unverified } : {}), ...metaFields });
          else if (Object.keys(metaFields).length) send(metaFields);
        } else {
          send({ text: out.text, ...(out.unverified.length ? { unverified: out.unverified } : {}), ...metaFields });
        }
      } else {
        refundCallerDaily();
        if (sentDelta) send({ replace_text: '' });
        send({ error: out.status });
      }
      log(`${isByok ? 'byok ' : ''}${name} chat -> ${out.status} tools=${out.tool_calls?.length ?? 0} in=${out.usage?.input ?? 0} out=${out.usage?.output ?? 0} unverified=${out.unverified?.length ?? 0}`);
      if (!isByok && chatLog) {
        void chatLog({
          surface: name + '_chat',
          lang: body.lang,
          turn: (body.history?.length ?? 0) + 1,
          question: body.question,
          status: out.status,
          tool_calls: out.tool_calls,
          tool_details: out.tool_details,
          repair_rounds: out.repair_rounds,
          unverified: out.unverified,
          answer: out.text ?? null,
          internal: isInternal(req),
        });
      }
    } catch (error) {
      refundCallerDaily();
      if (!isByok && modelDown) {
        const why = reviewFailure(error);
        if (MODEL_DOWN_REASONS.has(why.reason) && !engine?.usable?.()) {
          const failedAt = now();
          modelDown.set(modelKey, { reason: why.reason, at: failedAt, until: failedAt + MODEL_DOWN_MS });
        }
      }
      if (!gone) {
        const errCode = isByok ? byokErrorCode(error)
          : reviewFailure(error).reason === 'model_out_of_credit' ? 'model_out_of_credit' : 'failed';
        if (isByok && errCode === 'byok_invalid_key') byokAuthFailLimiter.tryConsume(callerKey);
        log(`${isByok ? 'byok ' : ''}${name} chat failed: ${isByok ? errCode : (chatLog ? error?.name ?? 'error' : 'error')}`);
        if (!isByok && chatLog) {
          void chatLog({
            surface: name + '_chat',
            lang: body.lang,
            turn: (body.history?.length ?? 0) + 1,
            question: body.question,
            status: 'failed',
            internal: isInternal(req),
          });
        }
        if (res.headersSent) {
          if (sentDelta) send({ replace_text: '' });
          send({ error: errCode });
        } else {
          return res.status(errCode === 'byok_invalid_key' ? 401 : errCode === 'byok_insufficient_balance' ? 402 : errCode === 'byok_rate_limited' ? 429 : 502).json({ code: errCode, error: errCode });
        }
      }
    } finally {
      byokSlot?.release();
      if (res.headersSent && !res.writableEnded) {
        send({ done: true });
        res.end();
      }
    }
    return undefined;
  });
}
