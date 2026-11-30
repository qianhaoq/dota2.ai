import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CheckupCardView, type BenchmarkRecord } from '../agent/CheckupCard';

describe('PR-17 (#362/#363): CheckupCardView honest rendering & sample gating', () => {
  const sampleRecord: BenchmarkRecord = {
    ref: 'benchmark:beastmaster',
    hero: 'beastmaster',
    position: 3,
    role_kind: 'core',
    cohort_found: true,
    compared_metrics: 3,
    benchmark_source: {
      patch: '7.42',
      bracket: 'from_60',
      min_sample: 30,
      games_scanned: 340,
      generated: '2026-11-29',
    },
    metrics: [
      { key: 'lh_10m', value: 52, direction: 'higher', benchmark: { n: 45, p25: 42, p50: 50, p75: 58 }, band: 'p50_to_p75' },
      { key: 'gold_10m', value: 3600, direction: 'higher', benchmark: { n: 45, p25: 3200, p50: 3500, p75: 3900 }, band: 'p50_to_p75' },
      { key: 'first_big_item_min', value: 14.2, direction: 'lower', benchmark: { n: 42, p25: 13.5, p50: 15.0, p75: 16.8 }, band: 'p25_to_p50' },
      // Below min_sample (n=18 < 30) -> MUST be hidden even if present on payload!
      { key: 'post_10m_idle_sec', value: 85, direction: 'lower', benchmark: { n: 18, p25: 40, p50: 65, p75: 90 }, band: 'p50_to_p75' },
      // Null value -> hidden
      { key: 'fight_participation_rate', value: null, direction: 'higher', benchmark: { n: 45, p25: 0.55, p50: 0.68, p75: 0.8 }, band: null },
      // Null benchmark -> hidden
      { key: 'obs_median_lifespan_s', value: 280, direction: 'higher', benchmark: null, band: null },
    ],
  };

  it('renders only metrics with both measured value and n >= min_sample in zh, en, and ru', () => {
    const zhHtml = renderToStaticMarkup(React.createElement(CheckupCardView, { record: sampleRecord, lang: 'zh' }));
    expect(zhHtml).toContain('同英雄同位置体检');
    expect(zhHtml).toContain('3 号位');
    expect(zhHtml).toContain('万古及以上');
    expect(zhHtml).toContain('10:00 补刀');
    expect(zhHtml).toContain('10:00 经济');
    expect(zhHtml).toContain('首件大件时间');
    expect(zhHtml).toContain('↑ 越高越好');
    expect(zhHtml).toContain('↓ 越低越好');
    expect(zhHtml).toContain('样本 45 局');
    // Metrics with n < 30, null value, or null benchmark stay completely hidden
    expect(zhHtml).not.toContain('10:00 后空转');
    expect(zhHtml).not.toContain('参团率');
    expect(zhHtml).not.toContain('假眼中位存活');

    const enHtml = renderToStaticMarkup(React.createElement(CheckupCardView, { record: sampleRecord, lang: 'en' }));
    expect(enHtml).toContain('Hero &amp; role checkup');
    expect(enHtml).toContain('Pos 3');
    expect(enHtml).toContain('Ancient+');
    expect(enHtml).toContain('↑ Higher is better');
    expect(enHtml).toContain('↓ Lower is better');
    expect(enHtml).toContain('10:00 last hits (↑ Higher is better): you 52');
    expect(enHtml).toContain('First big item (↓ Lower is better): you 14.2m');
    expect(enHtml).toContain('n=45');

    const ruHtml = renderToStaticMarkup(React.createElement(CheckupCardView, { record: sampleRecord, lang: 'ru' }));
    expect(ruHtml).toContain('Чек-ап по герою и роли');
    expect(ruHtml).toContain('Поз. 3');
  });

  it('renders nothing at all when no metric passes the >=30 sample gate or record is null', () => {
    expect(renderToStaticMarkup(React.createElement(CheckupCardView, { record: null, lang: 'en' }))).toBe('');
    const emptyCohort: BenchmarkRecord = {
      ...sampleRecord,
      cohort_found: false,
      compared_metrics: 0,
      metrics: sampleRecord.metrics.map((m) => ({ ...m, benchmark: null, band: null })),
    };
    expect(renderToStaticMarkup(React.createElement(CheckupCardView, { record: emptyCohort, lang: 'zh' }))).toBe('');
  });
});
