// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AgentMatchPage } from './AgentMatchPage';
import { EvidenceRecordView } from './EvidenceCard';
import { createDegradedToolkit, degradedHeroes, resolveDegradedRef } from '../../lib/agent/matchJsonAdapter.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ui = vi.hoisted(() => ({ lang: 'en' }));
vi.mock('../v2/i18n/I18nProvider', () => ({ useI18n: () => ({ lang: ui.lang, setLang: () => {} }) }));

const heroes = [
  { hero: 'axe', team: 'radiant', hero_id: 2, en: 'Axe', zh: '斧王', ru: 'Axe' },
  { hero: 'beastmaster', team: 'dire', hero_id: 38, en: 'Beastmaster', zh: '兽王', ru: 'Beastmaster' },
];

const board = {
  match: { patch: '7.42', duration: 2400 },
  players: [
    { slot: 0, radiant: true, kda: [4, 12, 14], hero: { id: 2, en: 'Axe', zh: '斧王', slug: 'axe', img: null } },
    { slot: 128, radiant: false, kda: [9, 11, 18], hero: { id: 38, en: 'Beastmaster', zh: '兽王', slug: 'beastmaster', img: null } },
  ],
};

function mockFetch(routes: Record<string, any>) {
  vi.stubGlobal('fetch', vi.fn(async (input: any) => {
    const url = String(input);
    const key = Object.keys(routes).find((k) => (/^\/api\/agent\/\d+$/.test(k) ? url === k : url.includes(k)));
    const body = key ? (typeof routes[key] === 'function' ? await routes[key](url) : routes[key]) : null;
    if (body instanceof Response) return body;
    return new Response(JSON.stringify(body ?? { code: 'not_found' }), {
      status: body ? (body.__status ?? 200) : 404,
      headers: { 'content-type': 'application/json' },
    });
  }));
}

const openPage = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/r/:matchId" element={<AgentMatchPage />} />
      <Route path="/" element={<p>home</p>} />
    </Routes>
  </MemoryRouter>,
);

afterEach(() => {
  ui.lang = 'en';
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage?.clear?.();
  window.localStorage?.clear?.();
});

describe('AgentMatchPage Phase 1 expired replay & OpenDota degraded UI', () => {
  it('checks replay_gone BEFORE rendering HeroPickerView when neither trace nor degraded_available exists', async () => {
    mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/api/agent/9035042364': {
        trace: false,
        degraded_available: false,
        model_configured: true,
        can_parse: true,
        heroes: [],
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      },
    });
    openPage('/r/9035042364?lang=en');

    expect(await screen.findByRole('heading', { name: /replay of this game is no longer available/i })).toBeTruthy();
    // Must NOT ask the visitor to pick a hero for a permanently gone unparsed match
    expect(screen.queryByRole('heading', { name: /who did you play/i })).toBeNull();
  });

  it('shows OpenDota degraded banner on HeroPickerView and hides Party Match Recap CTA when degraded_available=true', async () => {
    mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/api/agent/9035042364': {
        trace: false,
        degraded_available: true,
        model_configured: true,
        can_parse: true,
        heroes,
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      },
    });
    openPage('/r/9035042364?lang=en');

    expect(await screen.findByText(/OpenDota parsed match analysis only/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Beastmaster/i })).toBeTruthy();
    // Party Match Recap CTA must be hidden in degraded mode
    expect(screen.queryByText(/Party Match Recap/i)).toBeNull();
  });

  it('renders ReviewDoc degraded banner and hides Tactical Map / Checkup / MomentReplay on degraded reviews', async () => {
    ui.lang = 'zh';
    mockFetch({
      '/api/agent/9035042364/scoreboard': board,
      '/api/agent/9035042364': {
        trace: false,
        degraded_available: true,
        model_configured: true,
        can_parse: true,
        heroes,
        parse: { status: 'failed', reason: 'replay_gone', final: true },
      },
      '/review?': {
        status: 'ready',
        source_mode: 'opendota_parsed_only',
        prompt_version: 120,
        verification: { dropped: 0 },
        review: {
          schema: 'dota2.ai/deep-review@1',
          match_id: 9035042364,
          hero: 'beastmaster',
          lang: 'zh',
          source_mode: 'opendota_parsed_only',
          verdict: '这是一场基于 OpenDota 解析数据的宏观复盘。',
          highlights: [],
          findings: [
            {
              title: '中期节奏偏慢',
              claim: '中期推塔转化不足。',
              evidence: [{ refs: ['od:overview'], fact: 'OpenDota 建筑记录。' }],
              fix: '建立优势后优先控盾推塔。',
            },
          ],
          chapters: [
            {
              topic: 'laning',
              title: '对线期',
              analysis: '10 分钟经济和补刀平稳。',
              evidence: [{ refs: ['od:lane:beastmaster'], fact: 'OpenDota 10 分钟面板。' }],
            },
            {
              topic: 'midgame',
              title: '中期节奏',
              analysis: '团战后缺少推塔衔接。',
              evidence: [{ refs: ['od:economy:beastmaster'], fact: 'OpenDota 经济曲线。' }],
            },
          ],
          blind_spots: ['本局 Valve .dem 录像已过期（>14 天），仅基于 OpenDota 解析数据生成降级复盘。'],
        },
      },
    });
    openPage('/r/9035042364?hero=beastmaster&lang=zh');

    expect(await screen.findByText(/Valve 官方 \.dem 录像已过期——本复盘仅基于 OpenDota 解析数据/)).toBeTruthy();
    expect(screen.getByText(/这是一场基于 OpenDota 解析数据的宏观复盘/)).toBeTruthy();
    // Tactical map nav button & track map must NOT appear on degraded review
    expect(screen.queryByRole('button', { name: /战术地图/ })).toBeNull();
    // Party Match Recap tab must NOT appear on degraded review
    expect(screen.queryByRole('tab', { name: /开黑复盘局/ })).toBeNull();
  });

  it('renders resolved degraded evidence records (od:fight, od:item, od:lane, od:overview) in EvidenceRecordView without throwing', () => {
    const parsedMatch = JSON.parse(readFileSync(join(process.cwd(), 'src/fixtures/match9035042364.parsed.json'), 'utf8'));
    const hero = degradedHeroes(parsedMatch)[0].hero;
    const kit = createDegradedToolkit(parsedMatch, hero, { lang: 'en' })!;
    const itemRef = kit.runTool('item_analysis', { hero }).item_timeline.items[0].ref;
    const refs = ['od:overview', 'od:fight:1', `od:lane:${hero}`, itemRef];
    for (const ref of refs) {
      const resolved = resolveDegradedRef(parsedMatch, ref, { hero, lang: 'en' });
      expect(resolved).toBeTruthy();
      expect(resolved!.kind.startsWith('od_')).toBe(true);
      const { container, unmount } = render(<EvidenceRecordView data={resolved as any} lang="en" />);
      expect(container.querySelector('.ag-rec')).toBeTruthy();
      unmount();
    }
  });
});
