import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { createBalanceMonitor } from '../../lib/agent/modelBalance.js';
import { createAgentRouter } from '../../lib/agent/router.js';

const models = ['first', 'second'].map(id => ({ id, provider: 'deepseek', apiKey: 'fake' }));
const funds = (total: number) => ({ known: true as const, available: true, total, currency: 'CNY' });

describe('serial release checks', () => {
  it('requires a new reading even when the regular monitor is healthy, once per account, without reusing a permit', async () => {
    let now = 0;
    const readBalanceFn = vi.fn(async () => funds(12));
    const m = createBalanceMonitor({ models, readBalanceFn, now: () => now });
    await m.check();
    expect(m.healthy('first')).toBe(true);
    expect(await m.checkReserve('unknown')).toBe(false);
    readBalanceFn.mockRejectedValueOnce(new Error('not readable'));
    expect(await m.checkReserve('first')).toBe(false);
    expect(m.healthy('first')).toBe(true);
    expect(await m.checkReserve('second')).toBe(false);
    now += 60_000;
    expect(await Promise.all([m.checkReserve('second'), m.checkReserve('first')])).toEqual([true, false]);
    now += 60_000;
    readBalanceFn.mockResolvedValueOnce(funds(10.99));
    expect(await m.checkReserve('first')).toBe(false);
    expect(readBalanceFn).toHaveBeenCalledTimes(4);
  });

  it('refuses unknown balances, inactive accounts, another billed model and stricter site floors', async () => {
    for (const answer of [{ known: false as const, reason: 'unknown' }, { ...funds(100), available: false }, funds(20), funds(NaN)]) {
      const monitor = createBalanceMonitor({ models, pauseBelow: 20, readBalanceFn: async () => answer });
      expect(await monitor.checkReserve('first')).toBe(false);
    }
    const readBalanceFn = vi.fn(async () => funds(99));
    const m = createBalanceMonitor({ models, billedNow: () => false, readBalanceFn });
    expect(await m.checkReserve('first')).toBe(false);
    expect(readBalanceFn).not.toHaveBeenCalled();
  });
});

async function serve(checkReviewReserve?: (model: string | null) => Promise<boolean>, perCaller = false,
  freeReviewPause?: (model:string|null)=>{reason:string;retry_in_sec?:number}|null) {
  const start = vi.fn();
  const service = {
    modelOf: (id: string) => id === 'first' ? id : false,
    availability: async () => ({ trace: true, model_configured: true }),
    status: async (_m: string, hero: string) => ({ status: hero === 'axe' ? 'ready' : 'none' }),
    start: async (_m: string, hero: string, _l: string, o: { admit: () => unknown }) => {
      const refusal = await o.admit();
      if (refusal) return { status: 'refused', refusal };
      start(hero);
      return { status: 'running' };
    },
  };
  const express = createRequire(import.meta.url)('express');
  const app = express();
  app.use(express.json());
  app.use(createAgentRouter({
    service, checkReviewReserve, freeReviewPause, resolveClientIp: () => '127.0.0.1',
    llm: { acquire: () => ({ ok: true }) }, ...(perCaller ? { reviewCallerDailyMax: 1 } : { reviewDailyMax: 1 }),
  }));
  const srv = app.listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const url = 'http://127.0.0.1:' + (srv.address() as AddressInfo).port + '/api/agent/9100904020/review';
  const post = async (path = '/guarded', hero = 'beastmaster', model?: string) => {
    const r = await fetch(url + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dota2ai-Internal': '1' }, body: JSON.stringify({ hero, lang: 'zh', model }) });
    return { status: r.status, body: await r.json() };
  };
  return { start, post, url, close: () => new Promise((r) => srv.close(r)) };
}

it('shows a known site pause only on empty free previews, without polling or charging the provider',async()=>{
  const reserve=vi.fn(async()=>false);
  const paused=vi.fn((_model:string|null)=>({reason:'model_out_of_credit',retry_in_sec:70,total:0}));
  const s=await serve(reserve,false,paused);
  const read=async(hero:string,free=true)=>fetch(s.url+'?hero='+hero+'&lang=zh&model=first',
    free?{headers:{'X-Dota2ai-Free-Preview':'1'}}:{}).then(r=>r.json());
  try {
    expect(await read('axe')).toMatchObject({status:'ready'});
    expect(await read('beastmaster',false)).toEqual({status:'none'});
    expect(paused).not.toHaveBeenCalled();
    expect(await read('beastmaster')).toEqual({status:'unavailable',reason:'model_out_of_credit',retry_in_sec:70});
    expect(paused).toHaveBeenCalledWith('first');
    expect(reserve).not.toHaveBeenCalled();
    expect(s.start).not.toHaveBeenCalled();
    expect((await s.post('')).status).toBe(202);
  } finally { await s.close(); }
});

describe('guarded review HTTP admission', () => {
  it('fails closed when not configured; the traffic marker alone changes nothing', async () => {
    const s = await serve();
    try {
      expect(await s.post()).toMatchObject({ status: 503, body: { code: 'busy' } });
      expect(s.start).not.toHaveBeenCalled();
      expect((await s.post('')).status).toBe(202);
      expect(s.start).toHaveBeenCalledTimes(1);
    } finally { await s.close(); }
  });

  it('shares the per-caller daily quota in both directions', async () => {
    for (const first of ['', '/guarded']) {
      const s = await serve(async () => true, true);
      try {
        expect((await s.post(first)).status).toBe(202);
        expect(await s.post(first ? '' : '/guarded')).toMatchObject({ status: 429, body: { code: 'caller_daily_cap' } });
        expect(s.start).toHaveBeenCalledTimes(1);
      } finally { await s.close(); }
    }
  });

  it('preserves cached reads, input validation, ordinary quotas and model selection without leaking exceptions', async () => {
    const check = vi.fn(async (_id: string | null) => true).mockRejectedValueOnce(new Error('private'));
    const s = await serve(check);
    try {
      expect((await s.post('/guarded', 'axe')).status).toBe(200);
      expect((await s.post('/guarded', 'lion', 'unknown')).status).toBe(400);
      expect(check).not.toHaveBeenCalled();
      expect(await s.post()).toEqual({ status: 503, body: { code: 'busy', error: 'Guarded start unavailable' } });
      expect(check).toHaveBeenCalledWith(null);
      expect((await s.post('/guarded', 'lion', 'first')).status).toBe(202);
      expect(check).toHaveBeenLastCalledWith('first');
      expect(await s.post('')).toMatchObject({ status: 503, body: { code: 'daily_cap' } });
      expect(await s.post()).toMatchObject({ status: 503, body: { code: 'daily_cap' } });
      expect(s.start.mock.calls).toEqual([['lion']]);
    } finally { await s.close(); }
  });
});
