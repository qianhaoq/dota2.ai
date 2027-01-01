import { describe, expect, it, vi } from 'vitest';
import { createUpdates, n5Of } from '../../lib/agent/midway/updates.js';
import { N5_MIN_RUNS, rateSide } from '../../lib/agent/midway/n5.js';
import { createMidwayService } from '../../lib/agent/midway/service.js';
import { runMidwayTool, stripToolEvidence } from '../../lib/agent/midway/tools.js';
import { verifyMidwayReply } from '../../lib/agent/midway/verify.js';
import { book, catalog } from '../../lib/agent/midway/data.js';

/**
 * The N5-only sample (#797): of the N5 runs that started with each opening souvenir, how many were won.
 * Every figure the coach or the page gives is a count the source file holds; what the file does not
 * establish is absent, never 0.
 */
const NOW = Date.parse('2026-12-19T17:00:00Z');
const axe = book.heroFor('axe')!;
const relic = (key: string) => 'item_dark_carnival_relic_' + key;
const pool: string[] = catalog.roster.axe.opening;
const [first, second, third, fourth] = pool;
const outside = Object.keys(catalog.souvenirs).find(k => !pool.includes(k))!;

/** Shaped like `/data/levels/5/heroes/2.json`. */
const file = {
  updated: '2026-12-19T16:21:20.765778+00:00', since: '2026-12-14T16:21:20.765778+00:00', level: 5, hero_id: axe.id,
  runs: 3600, wins: 1834, win_rate: 1834 / 3600,
  souvenirs: { runs: 3546, win_rate: 0.5, starting: [
    { key: relic(third), runs: 900, win_rate: 597 / 900, pick_rate: 0.25, name: 'ignored', img: 'https://untrusted.test/x.png' },
    { key: relic(first), runs: 546, win_rate: 254 / 546 },
    { key: relic(second), runs: 391, win_rate: 177 / 391 },
    { key: relic(fourth), runs: N5_MIN_RUNS - 1, win_rate: 20 / (N5_MIN_RUNS - 1) }, // too few runs
    { key: relic(outside), runs: 400, win_rate: 0.5 }, // not in this hero's opening pool
    { key: relic(third), runs: 100, win_rate: 0.5 }, // a second row of a souvenir already read
  ] },
};
const read = (patch: Record<string, unknown> = {}) => n5Of({ ...file, ...patch }, axe, NOW);

describe('the N5-only sample of a hero (#797)', () => {
  it('keeps the hero’s two counts and, per opening souvenir of its own pool, runs and wins', () => {
    expect(read()).toEqual({
      since: '2026-12-14', updated: '2026-12-19T16:21:20.765Z', runs: 3600, wins: 1834,
      opening: { total: 3546, rows: [
        { key: third, runs: 900, wins: 597 },
        { key: first, runs: 546, wins: 254 },
        { key: second, runs: 391, wins: 177 },
      ] },
    });
  });

  it('is not an N5 sample unless the file says level 5, this hero, and a plausible window', () => {
    expect(read({ level: 4 })).toBeNull();
    expect(read({ level: undefined })).toBeNull(); // the mixed-difficulty file has no level
    expect(read({ level: '5' })).toBeNull();
    expect(read({ hero_id: 35 })).toBeNull();
    expect(read({ updated: 'soon' })).toBeNull();
    expect(read({ updated: '2026-12-20T16:00:00Z' })).toBeNull(); // later than now
    expect(read({ since: '2026-12-19T16:30:00Z' })).toBeNull(); // starts after it ends
    expect(n5Of(null, axe, NOW)).toBeNull();
  });

  it('gives nothing where the file establishes nothing: no count becomes 0', () => {
    // No hero totals: there is no base to read a row against.
    expect(read({ wins: undefined })).toBeNull();
    expect(read({ runs: 0 })).toBeNull();
    expect(read({ wins: 3601 })).toBeNull();
    expect(read({ wins: 1834.5 })).toBeNull();
    // Hero totals without a souvenir table: the totals stand, the rows are unknown.
    for (const souvenirs of [undefined, null, {}, { runs: 3546 }, { runs: 3546, starting: [] }, { starting: file.souvenirs.starting }]) {
      const out = read({ souvenirs });
      expect(out).toMatchObject({ runs: 3600, wins: 1834 });
      expect(out!.opening).toBeNull();
    }
  });

  it('drops a row whose win count cannot be read back as a whole number, or that cannot be', () => {
    const rows = (starting: unknown[]) => read({ souvenirs: { runs: 3546, starting } })?.opening?.rows ?? null;
    expect(rows([{ key: relic(first), runs: 546, win_rate: 0.4651 }])).toBeNull(); // 253.9446 wins
    expect(rows([{ key: relic(first), runs: 546 }])).toBeNull(); // no rate: wins unknown, not 0
    expect(rows([{ key: relic(first), runs: 546, win_rate: '0.5' }])).toBeNull();
    expect(rows([{ key: relic(first), runs: 546, win_rate: 1.2 }])).toBeNull();
    expect(rows([{ key: relic(first), runs: 4000, win_rate: 0.5 }])).toBeNull(); // more runs than the table holds
    expect(rows([{ key: first, runs: 546, win_rate: 0.5 }])).toBeNull(); // not a souvenir key
    expect(rows([{ key: relic(first), runs: 546, win_rate: 0 }])).toEqual([{ key: first, runs: 546, wins: 0 }]); // a real zero stays
  });

  it('sets a rate against the hero’s own only as far as the sample size allows', () => {
    expect(rateSide(597, 900, 1834, 3600)).toBe('above');
    expect(rateSide(177, 391, 1834, 3600)).toBe('below');
    expect(rateSide(179, 386, 1834, 3600)).toBe('level'); // 46% of 386 against 51%: within what chance gives
    expect(rateSide(20, 30, 1834, 3600)).toBe('level'); // 67% of 30 runs is not yet a difference
    expect(rateSide(0, 0, 1834, 3600)).toBeNull();
    expect(rateSide(5, 4, 1834, 3600)).toBeNull();
    expect(rateSide(5, 10, 0, 0)).toBeNull();
    expect(rateSide(5.5, 10, 1834, 3600)).toBeNull();
  });

  it('is read from the level-5 file of the hero, kept for an hour, and "none" when the read fails', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/data/levels/5/heroes/' + axe.id + '.json')) return Response.json(file);
      throw new Error('not in this test');
    });
    let now = NOW;
    const updates = createUpdates({ fetchImpl: fetchImpl as any, now: () => now });
    const sample = await updates.n5(axe);
    expect(sample).toMatchObject({ stale: false, data: { runs: 3600, wins: 1834 } });
    expect(sample!.data.opening!.rows[0]).toEqual({ key: third, runs: 900, wins: 597 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith('https://midwaystats.com/data/levels/5/heroes/' + axe.id + '.json', expect.objectContaining({ redirect: 'error' }));
    await updates.n5(axe);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    // A file older than a day is still given, marked stale: the tools then give no reference.
    now = Date.parse(file.updated) + 25 * 3_600_000;
    expect((await updates.n5(axe))!.stale).toBe(true);

    const down = createUpdates({ fetchImpl: (async () => { throw new Error('network'); }) as any, now: () => NOW });
    expect(await down.n5(axe)).toBeNull();
    // The page's feed carries it, and a service without live sources says "none".
    const feed = await createUpdates({ fetchImpl: (async (url: string) => url.includes('/levels/5/') ? Response.json(file) : Response.json({})) as any, now: () => NOW }).get('axe', 'zh');
    expect(feed!.n5!.data.runs).toBe(3600);
    const offline = createMidwayService({ getMatchDetail: vi.fn(), live: false } as any);
    expect((await offline.updates('axe', 'zh', {}))!.n5).toBeNull();
  });
});

describe('the coach’s reference to the N5 sample (#797)', () => {
  const n5 = { data: read()!, checked: '2026-12-19T16:30:00.000Z', stale: false };
  const body = { hero: 'axe', lang: 'zh', mode: 'ask', roll: [], run: null };
  const guide = (ctx: Record<string, unknown> = { n5 }, hero = 'axe') => runMidwayTool('pve_hero_guide', { hero }, { body, ...ctx } as any);
  const name = (key: string) => (catalog.souvenirs as any)[key].zh;

  it('gives each opening souvenir its runs, wins and rate, in the reader’s language, next to the hero’s own', () => {
    const out = guide();
    expect(out.n5_sample).toMatchObject({
      source: 'Midway Stats', difficulty: 'N5 only', window: '2026-12-14 – 2026-12-19',
      hero_runs: 3600, hero_wins: 1834, hero_win_rate_pct: 51,
    });
    expect(out.n5_sample.opening_souvenirs).toEqual([
      { name: name(third), runs: 900, wins: 597, win_rate_pct: 66, vs_hero_rate: 'above' },
      { name: name(first), runs: 546, wins: 254, win_rate_pct: 47, vs_hero_rate: 'below' },
      { name: name(second), runs: 391, wins: 177, win_rate_pct: 45, vs_hero_rate: 'below' },
    ]);
    expect(out.n5_sample.note).toContain('not proof of cause');
    expect(out.gaps).not.toContain('live_n5_sample_not_fetched_using_pinned_n5_meta_snapshot');
    // No engine key reaches the model, and the reader can open the figures as a record.
    expect(JSON.stringify(stripToolEvidence(out).n5_sample)).not.toMatch(/item_dark_carnival|raging_rotor|red_mist/);
    expect(out._evidence.at(-1)).toEqual({
      kind: 'sample', label: 'Midway Stats · 仅 N5 · 胜场 / 以它开局的场次',
      detail: `斧王 1834/3600 · 2026-12-14 – 2026-12-19 · ${name(third)} 597/900 · ${name(first)} 254/546 · ${name(second)} 177/391`,
    });
    expect(runMidwayTool('pve_hero_guide', { hero: 'axe' }, { body: { ...body, lang: 'en' }, n5 } as any).n5_sample.opening_souvenirs[0].name)
      .toBe((catalog.souvenirs as any)[third].en);
  });

  it('says the live sample is not available rather than giving an empty one', () => {
    for (const ctx of [{}, { n5: null }, { n5: { ...n5, stale: true } }, { n5: { ...n5, data: null } }]) {
      const out = guide(ctx);
      expect(out.n5_sample).toBeNull();
      expect(out.gaps).toContain('live_n5_sample_not_fetched_using_pinned_n5_meta_snapshot');
      expect(out._evidence.some((e: { label: string }) => e.label.includes('仅 N5'))).toBe(false);
    }
    // Loaded for the selected hero only: asked about another hero, the tool does not pass Axe's rows off as theirs.
    const other = guide({ n5 }, 'sniper');
    expect(other.hero_key).toBe('sniper');
    expect(other.n5_sample).toBeNull();
    expect(other.gaps).toContain('live_n5_sample_not_fetched_using_pinned_n5_meta_snapshot');
    // Hero totals without rows: the totals are given, the rows are unknown (null), never an empty list.
    const bare = guide({ n5: { ...n5, data: { ...n5.data, opening: null } } });
    expect(bare.n5_sample).toMatchObject({ hero_runs: 3600, hero_wins: 1834, opening_souvenirs: null });
  });

  it('is in the run inspection too, beside the mixed-difficulty popularity', () => {
    const run = { ...body, mode: 'review', run: { id: null, notes: '', stage: 'final', difficulty: null, souvenirs: false } };
    const out = runMidwayTool('pve_run_inspection', {}, { body: run, n5 } as any);
    expect(out.n5_sample.opening_souvenirs).toHaveLength(3);
    expect(out._evidence.some((e: { label: string }) => e.label.includes('仅 N5'))).toBe(true);
    const none = runMidwayTool('pve_run_inspection', {}, { body: run } as any);
    expect(none.n5_sample).toBeNull();
    expect(none.gaps).toContain('n5_sample_not_available_for_this_hero_now');
  });

  it('keeps refusing an N5 win rate argued from pick counts, with the N5 table in the same answer', () => {
    // The run inspection returns both: the mixed-difficulty pick counts and the N5-only table.
    const sample = { stale: false, data: { since: '2026-12-08', updated: '2026-12-19T12:00:00.000Z',
      opening: { total: 6000, picks: [{ key: third, runs: 1500 }, { key: first, runs: 900 }] }, final: null } };
    const run = { ...body, mode: 'review', run: { id: null, notes: '', stage: 'final', difficulty: null, souvenirs: false } };
    const both = stripToolEvidence(runMidwayTool('pve_run_inspection', {}, { body: run, sample, n5 } as any));
    expect(both.community_popularity_sample.opening.picks).toHaveLength(2);
    expect(both.n5_sample.opening_souvenirs).toHaveLength(3);
    const check = (text: string) => verifyMidwayReply(text, { sources: [both], body: run, transcript: [{ name: 'pve_run_inspection' }], lang: 'zh' });
    const flagged = (text: string) => check(text).problems.some(p => p.text === 'sample_as_winrate_claim');
    // No figure of the N5 table in it: an inference from popularity, refused as before the table existed.
    expect(flagged('社区样本的选取次数证明这个开局的 N5 胜率更高。')).toBe(true);
    expect(flagged('Midway Stats 的选取次数说明它的 N5 胜率最高。')).toBe(true);
    // A figure that is only in the pick counts does not make it a statement of the N5 table.
    expect(flagged('社区样本里它被选了 1500 次，所以 N5 胜率更高。')).toBe(true);
    // Quoting the table is stating what the tool returned.
    expect(flagged(`社区样本里，${name(third)}开局的 N5 胜率是 66%（900 把胜 597 把）。`)).toBe(false);
    expect(check(`社区样本里，${name(third)}开局的 N5 胜率是 66%（900 把胜 597 把）。`).ok).toBe(true);
    expect(flagged('Midway Stats 里斧王的 N5 胜率是 51%（3,600 把）。')).toBe(false);
    // The denial is fine either way.
    expect(flagged('社区样本的选取次数混合了不同难度，不能用来推算 N5 胜率。')).toBe(false);
  });

  it('lets a sentence state the N5 table only when a tool of this turn returned it, and still holds its figures to it', () => {
    const withTable = stripToolEvidence(guide());
    const without = stripToolEvidence(guide({}));
    const check = (text: string, source: unknown) => verifyMidwayReply(text, { sources: [source], body, transcript: [{ name: 'pve_hero_guide' }], lang: 'zh' });
    const claim = `社区样本里，${name(third)}开局的 N5 胜率是 66%（900 把胜 597 把）。`;
    expect(check(claim, withTable)).toEqual({ ok: true, problems: [] });
    // The same sentence without the table in this turn: the old guard stands.
    expect(check(claim, without).problems.some(p => p.text === 'sample_as_winrate_claim')).toBe(true);
    // A figure the table does not hold is refused whether or not the table was returned.
    const invented = check(`社区样本里，${name(third)}开局的 N5 胜率是 97%。`, withTable);
    expect(invented.ok).toBe(false);
    expect(invented.problems.some(p => p.text.includes('97'))).toBe(true);
    // Hero totals without rows are not a table to quote from: the guard stands.
    const bare = stripToolEvidence(guide({ n5: { ...n5, data: { ...n5.data, opening: null } } }));
    expect(check('社区样本里斧王的 N5 胜率是 51%。', bare).problems.some(p => p.text === 'sample_as_winrate_claim')).toBe(true);
  });

  it('recognizes one-decimal N5 win rates from pve_hero_guide in verifyMidwayReply', () => {
    const awBody = { mode: 'ask', hero: 'arc_warden', lang: 'en', question: 'What is Arc Warden N5 win rate?' };
    const awGuide = stripToolEvidence(runMidwayTool('pve_hero_guide', { hero: 'arc_warden' }, { body: awBody }));
    const rate = awGuide.n5_meta.win_rate_pct;
    expect(Number.isInteger(rate)).toBe(false);
    const verified = verifyMidwayReply(`Midway Stats reports an N5 win rate of ${rate}% for Arc Warden.`, {
      sources: [awGuide],
      body: awBody,
      transcript: [{ name: 'pve_hero_guide', args: { hero: 'arc_warden' } }],
      lang: 'en',
    });
    expect(verified).toEqual({ ok: true, problems: [] });
    const fabricated = verifyMidwayReply('Midway Stats reports an N5 win rate of 77.7% for Arc Warden.', {
      sources: [awGuide],
      body: awBody,
      transcript: [{ name: 'pve_hero_guide', args: { hero: 'arc_warden' } }],
      lang: 'en',
    });
    expect(fabricated.ok).toBe(false);
    expect(fabricated.problems.some((p) => p.text === 'sample_as_winrate_claim' || p.text.includes('77.7'))).toBe(true);
  });
});
