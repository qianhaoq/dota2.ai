import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SHOWCASE_REVIEWS, warmShowcase } from '../../lib/agent/showcase.js';

type Call = [string, string, string, Record<string, unknown> | undefined];

function fakeService(
  states: Record<string, string | Record<string, unknown>>,
  { throwOn }: { throwOn?: string } = {},
) {
  const started: Call[] = [];
  return {
    started,
    status: async (matchId: string, hero: string, lang: string) => {
      if (`${matchId}.${lang}` === throwOn) throw new TypeError('store down');
      const entry = states[`${matchId}.${lang}`];
      if (entry && typeof entry === 'object') return entry;
      return { status: entry ?? 'none' };
    },
    start: async (matchId: string, hero: string, lang: string, opts?: Record<string, unknown>) => {
      started.push([matchId, hero, lang, opts]);
      return { status: 'running' };
    },
  };
}

describe('showcase reviews are made before a visitor opens them', () => {
  it('starts only the ones this prompt version has none of, each natively in its language', async () => {
    const svc = fakeService({
      '9091400302.en': 'ready',
      '9091400302.zh': 'none',
      '9100904020.en': 'none',
      '9100904020.zh': 'ready',
    });
    const out = await warmShowcase(svc);
    expect(out).toEqual(['ready', 'started:running', 'started:running', 'ready']);
    expect(svc.started).toEqual([
      ['9091400302', 'tidehunter', 'zh', { native: true }],
      ['9100904020', 'beastmaster', 'en', { native: true }],
    ]);
  });

  it('replaces already-translated showcase caches with native reviews, while leaving native ready ones alone', async () => {
    const svc = fakeService({
      '9091400302.en': { status: 'ready' },
      '9091400302.zh': { status: 'ready', translated_from: 'en' },
      '9100904020.en': { status: 'ready' },
      '9100904020.zh': { status: 'ready', translated_from: 'en' },
    });
    const out = await warmShowcase(svc);
    expect(out).toEqual(['ready', 'started:running', 'ready', 'started:running']);
    expect(svc.started).toEqual([
      ['9091400302', 'tidehunter', 'zh', { refresh: true, native: true }],
      ['9100904020', 'beastmaster', 'zh', { refresh: true, native: true }],
    ]);
  });

  it('leaves a review that just failed, or has no trace, alone', async () => {
    const svc = fakeService({
      '9091400302.en': 'failed',
      '9091400302.zh': 'failed',
      '9100904020.en': 'no_trace',
      '9100904020.zh': 'no_trace',
    });
    expect(await warmShowcase(svc)).toEqual(['failed', 'failed', 'no_trace', 'no_trace']);
    expect(svc.started).toEqual([]);
  });

  it('one that cannot be read does not stop the rest, and nothing throws', async () => {
    const logs: string[] = [];
    const svc = fakeService({}, { throwOn: '9091400302.en' });
    const out = await warmShowcase(svc, { log: (m: string) => logs.push(m) });
    expect(out).toEqual(['error:TypeError', 'started:running', 'started:running', 'started:running']);
    expect(svc.started).toHaveLength(3);
    expect(logs).toContain('showcase match=9091400302 hero=tidehunter lang=en -> error:TypeError');
  });

  it('covers the matches the home page and the agent one-liner send people to, in both en and zh natively', () => {
    const app = readFileSync(new URL('../coach/CoachHome.tsx', import.meta.url), 'utf8');
    const snippets = readFileSync(new URL('../coach/accessSnippets.ts', import.meta.url), 'utf8');
    const example = app.match(/const EXAMPLE_MATCH = '(\d+)'/)?.[1];
    const oneLiner = snippets.match(/复盘我的 Dota 2 比赛 (\d+)/)?.[1];
    const ids = new Set(SHOWCASE_REVIEWS.map((r: { matchId: string }) => r.matchId));
    expect(example && ids.has(example)).toBe(true);
    expect(oneLiner && ids.has(oneLiner)).toBe(true);
    for (const id of ids) {
      const langs = SHOWCASE_REVIEWS.filter((r: { matchId: string }) => r.matchId === id).map((r: { lang: string }) => r.lang).sort();
      expect(langs).toEqual(['en', 'zh']);
    }
  });
});
