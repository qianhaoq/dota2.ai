// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '../v2/i18n/I18nProvider';
import { configureDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { catalog, heroFor, plans } from './guide';
import { MidwayPage } from './MidwayPage';
import { N5Table, OpeningSample, resetN5ForTests } from './N5Sample';
import type { N5Sample, Source } from './api';

/**
 * The N5-only sample on the page (#797): the reader sees the same counts the coach is given, and the guide
 * asks for them only when the reader opens the block.
 */
const [first, second] = plans.axe.souvenirs as string[];
const pool: string[] = catalog.roster.axe.opening;
const third = pool.find(k => k !== first && k !== second)!;
const fourth = pool.find(k => ![first, second, third].includes(k))!;
const zh = (key: string) => (catalog.souvenirs as Record<string, { zh: string; en: string }>)[key].zh;

const sample: Source<N5Sample> = {
  checked: '2026-12-19T16:30:00.000Z', stale: false,
  data: {
    since: '2026-12-14', updated: '2026-12-19T16:21:20.765Z', runs: 3600, wins: 1834,
    opening: { total: 3546, rows: [
      { key: third, runs: 900, wins: 597 },
      { key: first, runs: 546, wins: 254 },
      { key: second, runs: 391, wins: 177 },
      { key: fourth, runs: 386, wins: 179 },
    ] },
  },
};
const feed = (n5: unknown) => ({ hero: 'axe', stats: null, n5, valve: null, videos: null, puppetVideos: null, guides: null, basics: null, clears: null, canSearch: false });

const transport = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ code: 'failed' }, { status: 502 }));
let reset: () => void;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetN5ForTests();
  reset = configureDota2AiRuntime({ apiFetch: transport });
});
afterEach(() => {
  cleanup();
  reset();
  transport.mockReset();
});

const wrap = (node: React.ReactNode, lang = 'zh') => render(
  <MemoryRouter initialEntries={['/pve?lang=' + lang]}><I18nProvider><div className="mw">{node}</div></I18nProvider></MemoryRouter>,
);
const page = (query: string) => render(<MemoryRouter initialEntries={['/pve?' + query]}><I18nProvider><MidwayPage /></I18nProvider></MemoryRouter>);
const rows = () => [...document.querySelectorAll<HTMLElement>('.mw-n5-table li')];
const open = () => {
  const details = document.querySelector<HTMLDetailsElement>('.mw-n5')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
};

describe('the N5 sample table (#797)', () => {
  it('prints the hero’s own line, then every row with its two counts, its rate and the guide’s tag', () => {
    wrap(<N5Table hero={heroFor('axe')!} source={sample} />);
    const text = document.querySelector('.mw-n5-table')!.textContent!;
    expect(text).toContain('斧王在 N5：3,600 把，胜 1,834 把（51%）');
    expect(rows().map(li => li.querySelector('.mw-n5-name')!.textContent)).toEqual([zh(third), zh(first) + '攻略首选', zh(second) + '攻略备选', zh(fourth)]);
    expect(rows().map(li => li.querySelector('small:not(.mw-tag)')!.textContent)).toEqual(['900 把胜 597', '546 把胜 254', '391 把胜 177', '386 把胜 179']);
    expect(rows().map(li => li.querySelector('b')!.firstChild!.textContent + '%')).toEqual(['66%', '47%', '45%', '46%']);
    // A rate is marked only where the difference from the hero's own is more than the sample size explains,
    // and the mark is in words too, not in colour alone.
    expect(rows().map(li => li.dataset.side)).toEqual(['above', 'below', 'below', 'level']);
    expect(rows()[0].querySelector('.cx-sr')!.textContent).toContain('高于这个英雄的整体胜率');
    expect(rows()[3].querySelector('.cx-sr')).toBeNull();
    const bar = rows()[0].querySelector('progress')!;
    expect([bar.max, bar.value]).toEqual([900, 597]);
    expect(text).toContain('只算 N5 对局');
    expect(text).toContain('是参考，不是因果');
    expect(text).toContain('2026-12-14 – 2026-12-19 UTC');
    expect(document.querySelector<HTMLAnchorElement>('.mw-n5-table .mw-notes a')!.href).toBe('https://midwaystats.com/hero/axe');
    expect(document.querySelector('.mw-stale')).toBeNull();
  });

  it('says the rows cannot be read, not that no souvenir has enough runs, and marks old data', () => {
    wrap(<N5Table hero={heroFor('axe')!} source={{ ...sample, stale: true, data: { ...sample.data, opening: null } }} />);
    const text = document.querySelector('.mw-n5-table')!.textContent!;
    expect(text).toContain('斧王在 N5：3,600 把，胜 1,834 把（51%）');
    // Unknown is not "none": the table may be missing or its rows may not add up.
    expect(text).toContain('现在读不到每件开局纪念品的分项');
    expect(text).not.toContain('满 30 把');
    expect(text).toContain('资料可能已过期');
    expect(rows()).toHaveLength(0);
  });

  it('reads in English, Russian and Spanish', () => {
    for (const [lang, hero, row, tag] of [
      ['en', 'Axe at N5: 3,600 runs, 1,834 won (51%)', '597 won of 900', 'Guide: first pick'],
      ['ru', 'на N5: забегов 3', '597 побед из 900', 'Гайд: приоритет'],
      ['es', 'en N5: 3', '597 de 900', 'Guía: primera opción'],
    ]) {
      wrap(<N5Table hero={heroFor('axe')!} source={sample} />, lang);
      const text = document.querySelector('.mw-n5-table')!.textContent!;
      expect(text, lang).toContain(hero);
      expect(text, lang).toContain(row);
      expect(text, lang).toContain(tag);
      cleanup();
    }
  });
});

describe('the N5 sample in the guide and in the sources tab (#797)', () => {
  it('asks for nothing until the reader opens the block, then reads once and keeps it', async () => {
    transport.mockResolvedValue(Response.json(feed(sample)));
    wrap(<OpeningSample hero={heroFor('axe')!} />);
    expect(document.querySelector('.mw-n5 summary')!.textContent).toContain('N5 样本：每件开局赢了多少');
    expect(transport).not.toHaveBeenCalled();
    open();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][0]).toBe('/api/pve/updates/axe?lang=zh');
    expect(transport.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
    cleanup();
    wrap(<OpeningSample hero={heroFor('axe')!} />);
    open();
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('tells "no sample" from a failed read', async () => {
    // A host that does not send the field, or sends none: not an error, and not an empty table.
    for (const n5 of [null, undefined]) {
      resetN5ForTests();
      transport.mockResolvedValueOnce(Response.json(feed(n5)));
      wrap(<OpeningSample hero={heroFor('axe')!} />);
      open();
      await waitFor(() => expect(document.querySelector('.mw-n5-body')!.textContent).toContain('现在读不到这个英雄的 N5 样本'));
      expect(rows()).toHaveLength(0);
      cleanup();
    }
    resetN5ForTests();
    transport.mockResolvedValueOnce(Response.json({ code: 'rate_limited' }, { status: 429 }));
    wrap(<OpeningSample hero={heroFor('axe')!} />);
    open();
    await waitFor(() => expect(document.querySelector('.mw-n5-body [role=alert], .mw-n5-body .mw-error, .mw-n5-body p')).toBeTruthy());
    expect(document.querySelector('.mw-n5-body')!.textContent).not.toContain('现在读不到这个英雄的 N5 样本');
    expect(rows()).toHaveLength(0);
    // A failed read is not kept: opening again asks again.
    cleanup();
    transport.mockResolvedValueOnce(Response.json(feed(sample)));
    wrap(<OpeningSample hero={heroFor('axe')!} />);
    open();
    await waitFor(() => expect(rows()).toHaveLength(4));
  });

  it('sits folded under the two openings of the guide without a request, and open in the sources tab', async () => {
    page('lang=zh&hero=axe');
    const block = document.querySelector<HTMLDetailsElement>('.mw-guide .mw-learn .mw-n5')!;
    expect(block).toBeTruthy();
    expect(block.open).toBe(false);
    expect(block.previousElementSibling!.className).toContain('mw-choices');
    expect(transport).not.toHaveBeenCalled();
    cleanup();

    transport.mockResolvedValue(Response.json(feed(sample)));
    page('lang=zh&hero=axe&tab=updates');
    await waitFor(() => expect(document.querySelectorAll('.mw-updates .mw-n5-table li')).toHaveLength(4));
    expect(document.querySelector('.mw-updates .mw-n5-section h3')!.textContent).toBe('N5 样本 · 每件开局纪念品的胜率');
    cleanup();

    // A feed without the sample: the tab is as it was, with no empty table.
    transport.mockResolvedValue(Response.json(feed(null)));
    page('lang=zh&hero=axe&tab=updates');
    await waitFor(() => expect(transport).toHaveBeenCalled());
    await waitFor(() => expect(document.querySelector('.mw-updates')!.textContent).toContain('暂时无法取得动态数据'));
    expect(document.querySelector('.mw-n5-section')).toBeNull();
  });
});
