// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { buildScoreboard } from '../../lib/agent/scoreboard.js';
import { createCoachHandlers } from '../../packages/cli/src/handlers.js';
import match from '../fixtures/coach/match9091400302.parsed.json';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { DevelopersPage } from './DevelopersPage';

const locale = vi.hoisted(()=>({lang:'en',setLang:()=>{}}));
vi.mock('../v2/i18n/I18nProvider',()=>({useI18n:()=>locale}));
afterEach(cleanup);
function page(lang:string) {
  locale.lang=lang;
  render(<MemoryRouter initialEntries={['/developers?lang='+lang+'#business']}><DevelopersPage/></MemoryRouter>);
  return document.getElementById('business')!;
}

describe('business integration guide',()=>{
  it.each([['en','Business integrations'],['zh','企业接入'],['ru','Интеграция для бизнеса'],['es','Integración para empresas']])(
    'focuses the section and links to the matching setup instructions in %s',(lang,title)=>{
      const section=page(lang);
      expect(document.activeElement).toBe(section);
      expect(within(section).getByRole('heading',{name:title})).toBeTruthy();
      expect(screen.getByRole('link',{name:title}).getAttribute('href')).toBe('/developers?lang='+lang+'#business');
      expect(section.querySelector('a[href$="#ways-http"]')?.getAttribute('href')).toBe('/developers?lang='+lang+'#ways-http');
      expect(section.textContent).toContain('Apache-2.0');
      for (const file of ['LICENSE','NOTICE']) {
        expect(section.querySelector('a[href$="/'+file+'"]')?.getAttribute('href')).toBe('https://github.com/qianhaoq/dota2.ai/blob/main/'+file);
      }
      fireEvent.click(within(section).getByRole('button',{name:/^MCP/}));
      expect(section.textContent).toContain('https://dota2.ai/mcp');
      fireEvent.click(section.querySelector('a[href$="#ways-mcp"]')!);
      expect(screen.getByRole('tab',{name:/MCP/}).getAttribute('aria-selected')).toBe('true');
    });
  it('scrolls and focuses the selected panel on initial load and on return from the browser key',()=>{
    const scroll = vi.fn();
    const prior=Object.getOwnPropertyDescriptor(HTMLElement.prototype,'scrollIntoView');
    Object.defineProperty(HTMLElement.prototype,'scrollIntoView',{configurable:true,value:scroll});
    try {
      const business = page('en');
      const assertDestination = (target: HTMLElement) => {
        expect(document.activeElement).toBe(target);
        expect(scroll.mock.contexts.at(-1)).toBe(target);
        expect(scroll).toHaveBeenLastCalledWith({block:'start'});
        scroll.mockClear();
      };
      assertDestination(business);
      fireEvent.click(screen.getByRole('link',{name:'Set up a browser API key'}));
      assertDestination(document.getElementById('byok')!);
      fireEvent.click(screen.getByRole('link',{name:'Business integrations'}));
      assertDestination(business);
    } finally {
      if (prior) Object.defineProperty(HTMLElement.prototype,'scrollIntoView',prior);
      else Reflect.deleteProperty(HTMLElement.prototype,'scrollIntoView');
    }
  });
  it('copies the visible read-only calls and checks both response shapes against the same recorded game',async()=>{
    const writeText = vi.fn().mockResolvedValue(undefined);
    const prior = Object.getOwnPropertyDescriptor(navigator,'clipboard');
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
    try {
      const section = page('en'), ui=within(section);
      const read = ()=>section.querySelector('pre')!.textContent!;
      fireEvent.click(ui.getByRole('button',{name:'Copy curl'}));
      expect(writeText).toHaveBeenCalledWith(read());
      expect(read()).toBe('curl https://dota2.ai/api/agent/'+match.match_id+'/scoreboard');
      const board = buildScoreboard(match);
      expect(board.match.id).toBe(match.match_id);
      expect(board.players).toHaveLength(10);
      await waitFor(()=>expect(ui.getByText('Copied')).toBeTruthy());
      fireEvent.click(ui.getByRole('button',{name:/^MCP/}));
      expect(ui.queryByText('Copied')).toBeNull();
      fireEvent.click(ui.getByRole('button',{name:'Copy match_scoreboard'}));
      expect(writeText).toHaveBeenLastCalledWith(read());
      const params = JSON.parse(read());
      expect(params).toEqual({name:'match_scoreboard',arguments:{match_id:match.match_id}});
      const scoreboard=vi.fn(async()=>board);
      const handlers=createCoachHandlers({coach:{scoreboard},surface:'remote_mcp'});
      const result = await handlers.match_scoreboard(params.arguments);
      expect(scoreboard).toHaveBeenCalledWith(match.match_id);
      expect(result.match.id).toBe(match.match_id);
      if (!('roster' in result)) throw new Error('Expected all players when no hero is specified');
      expect(result.roster).toHaveLength(10);
      expect(section.textContent).toContain('structuredContent.roster');
      expect(result.roster?.[0].kda).toEqual(board.players[0].kda);
      await waitFor(()=>expect(ui.getByText('Copied')).toBeTruthy());
    } finally {
      if (prior) Object.defineProperty(navigator,'clipboard',prior);
      else Reflect.deleteProperty(navigator,'clipboard');
    }
  });
  it('retains the guide inside DSH without offering a browser key',()=>{
    const restore=configureDota2AiRuntime({surface:'dsh'});
    try {
      expect(page('zh').textContent).toContain('赛后战报');
      expect(document.getElementById('byok')).toBeNull();
    } finally {restore();}
  });
});
