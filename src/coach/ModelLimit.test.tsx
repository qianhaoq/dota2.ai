// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { LimitNotice, limitText, modelLimit } from './ModelLimit';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';

afterEach(()=>{ cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('A refused request belongs to one model and one surface',()=>{
  it('does not blame site credit or invent a retry time for a DSH model',()=>{
    const reset=configureDota2AiRuntime({surface:'dsh'});
    try {
      render(<LimitNotice scope="team" lang="zh" limit={modelLimit('model_out_of_credit',240)!}/>);
      const alert=screen.getByRole('alert');
      expect(alert.textContent).toContain('你的模型账户余额不足');
      expect(alert.textContent).not.toContain('网站');
      expect(alert.querySelector('time')).toBeNull();
    } finally { reset(); }
  });
  it('does not guess limits, deadlines, credits or a top-up time',()=>{
    for (const code of ['rate_limited','unavailable','busy','byok_invalid_key','timeout',null]) {
      expect(modelLimit(code,60)).toBeUndefined();
    }
    for (const delay of [-10,0,NaN,Infinity,86401,undefined]) {
      expect(modelLimit('daily_cap',delay)).toEqual({cause:'shared'});
    }
    expect(modelLimit('caller_daily_cap',86400,500)).toEqual({cause:'personal',until:86400500});
    expect(modelLimit('model_out_of_credit',.5,100)).toEqual({cause:'site',until:600});
    expect(modelLimit('byok_insufficient_balance',86400)).toEqual({cause:'key'});
    render(<LimitNotice scope="question" lang="zh" limit={modelLimit('byok_insufficient_balance',3600)!}/>);
    const msg=screen.getByRole('alert');
    expect(msg.textContent).toContain('你的模型账户余额不足');
    expect(msg.querySelector('time')).toBeNull();
    expect(msg.textContent).not.toMatch(/402|DeepSeek|免费|明天/);
  });

  it.each(['en','zh','es','ru'] as const)('separates payer, action and scope in %s',lang=>{
    const messages = new Set<string>();
    for(const scope of ['question','review','team','player'] as const) {
      for (const cause of ['personal','shared','site','key'] as const) messages.add(limitText({cause},scope,lang));
    }
    expect(messages.size).toBe(10);
    for(const msg of messages) expect(msg).toBeTruthy();
  });

  it('shows the server delay in local time, survives tab restore and never submits a request',()=>{
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026,11,29,7,59,40));
    const fetch=vi.fn();
    vi.stubGlobal('fetch',fetch);
    const waiting = modelLimit('caller_daily_cap',20)!;
    const {rerender}=render(<LimitNotice scope="review" limit={waiting} lang="zh"/>);
    const alert=screen.getByRole('alert');
    expect(alert.querySelector('time')?.textContent).toBe('12月29日 08:00');
    expect(alert.querySelector('time')?.dateTime).toBe(new Date(2026,11,29,8,0,0).toISOString());
    act(()=>vi.advanceTimersByTime(19_900));
    expect(alert.textContent).toContain('免费复盘');
    act(()=>vi.advanceTimersByTime(150));
    expect(alert.textContent).toBe('现在可以再试了。');
    rerender(<LimitNotice scope="question" limit={modelLimit('daily_cap',3600)!} lang="zh"/>);
    expect(alert.textContent).toContain('全站的免费提问');
    vi.setSystemTime(Date.now()+3_610_000);
    act(()=>window.dispatchEvent(new Event('pageshow')));
    expect(alert.textContent).toBe('现在可以再试了。');
    expect(vi.getTimerCount()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });
});
