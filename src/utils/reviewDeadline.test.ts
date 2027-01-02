import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentService } from '../../lib/agent/service.js';
import { withinReviewBudget } from '../../lib/agent/service/reviewDeadline.js';
import { studyComplete } from '../../scripts/coach-study.mjs';
import { tideStudy } from '../../scripts/tide-study.mjs';

const helper = new URL('../../lib/agent/service/reviewDeadline.js', import.meta.url).href;
const bytes = gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9091400302.json.gz', import.meta.url)));
const waitForAbort = (signal: AbortSignal) => new Promise<unknown>(resolve => {
  signal.addEventListener('abort', () => resolve(signal.reason), {once:true});
});

describe('per-stage review time limits', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps a short stage alive through garbage collection while the job stays open', () => {
    // A real child isolates --expose-gc from the test process. With an inline
    // AbortSignal.timeout only the long outer signal can survive this collection.
    const script = `
      import { withinReviewBudget } from ${JSON.stringify(helper)};
      const job = new AbortController();
      const guard = setTimeout(() => job.abort(new Error('late')), 1300);
      const result = await withinReviewBudget(job.signal, 90, async signal => {
        const reason = new Promise(ok => signal.addEventListener('abort', () => ok(signal.reason.name), {once:true}));
        await new Promise(ok => setImmediate(ok));
        global.gc();
        return reason;
      });
      clearTimeout(guard);
      console.log(result,job.signal.aborted);
    `;
    const log = execFileSync(process.execPath, ['--expose-gc','--input-type=module','-e',script],
      {encoding:'utf8', timeout:3000});
    expect(log.trim()).toBe('TimeoutError false');
  });

  it('respects prior cancellation, outer cancellation and local exhaustion and releases the timer', async () => {
    vi.useFakeTimers();
    const outer = new AbortController();
    const task = vi.fn();
    await expect(withinReviewBudget(outer.signal, 0, task)).rejects.toMatchObject({name:'TimeoutError'});
    expect(await withinReviewBudget(outer.signal, 100, () => 42)).toBe(42);
    const error = new Error('connection closed');
    await expect(withinReviewBudget(outer.signal, 100, () => {throw error;})).rejects.toBe(error);
    expect(vi.getTimerCount()).toBe(0);
    const waiting = withinReviewBudget(outer.signal, 100, waitForAbort);
    expect(vi.getTimerCount()).toBe(1);
    outer.abort(error);
    expect(await waiting).toBe(error);
    expect(vi.getTimerCount()).toBe(0);
    await expect(withinReviewBudget(outer.signal, 100, task)).rejects.toBe(error);
    expect(task).not.toHaveBeenCalled();
  });

  it.each([[18_000,13_000],[60_000,30_000]])('saves the main review when the optional pass ignores cancellation (job %i ms)',async(maxMs,limit)=>{
    vi.useFakeTimers({toFake:['setTimeout','clearTimeout','Date']});
    const store=new Map<string,any>();
    const id='9091400302',hero='tidehunter';
    let start!:(s:AbortSignal)=>void;
    const playerSignal=new Promise<AbortSignal>(resolve=>{start=resolve;});
    const complete=vi.fn(async (request:any)=>{
      if(request.tools.some((t:any)=>t.name==='submit_players')){
        start(request.signal);
        return new Promise(()=>{}); // an uncooperative client, even after abort
      }
      const r:any=await studyComplete(request);
      const submit=r.toolCalls?.find((c:any)=>c.name==='submit_review');
      if(submit)submit.args={...submit.args,players:undefined};
      return r;
    });
    const make=()=>createAgentService({
      traces:{get:async()=>JSON.parse(bytes.toString())},
      models:{'deepseek-flash':{complete,maxMs,name:'deepseek-flash'}},
      docs:{get:async(k:string)=>store.get(k)??null,put:async(k:string,v:unknown)=>{store.set(k,v);}},
      reparseOldTraces:false,fillPlayerNotes:true,now:()=>Date.now(),
    }) as any;
    const service=make();
    expect((await service.start(id,hero,'zh')).status).toBe('running');
    const signal=await playerSignal;
    await vi.advanceTimersByTimeAsync(limit-1);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(signal.reason).toMatchObject({name:'TimeoutError'});
    const response=await service.status(id,hero,'zh');
    expect(response.status).toBe('ready');
    expect(response.usage.stages.players).toMatchObject({accepted:0,status:'failed'});
    expect(response.review.verdict).toBe(tideStudy('zh').review.verdict);
    expect(response.review.players).toBeUndefined();
    expect((await make().status(id,hero,'zh')).review.verdict).toBe(response.review.verdict);
    expect(complete).toHaveBeenCalledTimes(3);
  });
});
