/**
 * The advice under a finding ("fix") reaches the reader.
 *
 * On 2026-12-02, 74 of 365 stored reviews (p119–p131) had a finding whose advice was empty, and the English ones
 * showed "Fix: 0". Two causes, both tested here:
 * - nameHeroes used /$^/ as a pattern that matches nothing; it matches the empty string, and the replacement
 *   wrote the match offset, so an empty text became "0" in every review without Chinese place names;
 * - the model sometimes submits a finding's advice as an entry of its own after the finding, which the check
 *   dropped (no claim, no evidence) while the finding stayed without advice.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { nameHeroes, placeNames, rejoinSplitFindings, runDeepReview, verifyReview, withoutZeroFix } from '../../lib/agent/deepReview.js';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const scripted = (replies: any[]) => { let i = 0; return async () => replies[Math.min(i++, replies.length - 1)]; };
const call = (name: string, args: any, id: string) => ({ id, name, args });

/** Every text of a review nameHeroes rewrites, each one empty. */
const emptyTexts = () => ({
  verdict: '',
  highlights: [{ title: '', detail: '', evidence: [{ refs: ['death:sven:1'], fact: '' }] }],
  chapters: [{ topic: 'laning', title: '', analysis: '', evidence: [{ refs: ['death:sven:1'], fact: '' }] }],
  blind_spots: [''],
  findings: [{ title: '', claim: '', fix: '', evidence: [{ refs: ['death:sven:1'], fact: '' }] }],
  game_plan: { main_reason: 'your_play', why: '', course: '', evidence: [{ refs: ['death:sven:1'], fact: '' }] },
  next_game_focus: { check_domain: 'deaths', title: '', cue: '', action: '', why: '' },
  draft_blueprint: { our_strengths: '', our_weaknesses: '', win_condition: '', teamfight_plan: '', my_team_roles: [{ hero: 'sven', job: '' }], enemy_roles: [{ hero: 'lina', job: '' }] },
});
/** Every string in a value, with where it stands. */
function strings(v: any, at = ''): [string, string][] {
  if (typeof v === 'string') return [[at, v]];
  if (Array.isArray(v)) return v.flatMap((x, i) => strings(x, `${at}[${i}]`));
  if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => strings(x, at ? `${at}.${k}` : k));
  return [];
}

describe('nameHeroes leaves an empty text empty', () => {
  for (const lang of ['en', 'ru', 'zh']) {
    it(`in a ${lang} review, for every text it rewrites`, () => {
      const names = { sven: lang === 'zh' ? '斯温' : 'Sven', lina: lang === 'zh' ? '莉娜' : 'Lina' };
      const before = emptyTexts();
      const after = nameHeroes(before, names, placeNames(lang));
      // Nothing that was empty reads "0" (or anything else) afterwards, and nothing else changed.
      expect(strings(after)).toEqual(strings(before));
      expect(strings(after).filter(([, s]) => s === '0')).toEqual([]);
    });
  }

  it('still names heroes and places in a review without Chinese place names', () => {
    const out: any = nameHeroes({ verdict: 'sven died at dire_top_lane.', findings: [{ title: 't', claim: 'lina', fix: '', evidence: [] }] }, { sven: 'Sven', lina: 'Lina' }, placeNames('en'));
    expect(out.verdict).not.toContain('dire_top_lane');
    expect(out.verdict.startsWith('Sven died at ')).toBe(true);
    expect(out.findings[0]).toMatchObject({ claim: 'Lina', fix: '' });
  });

  it('an empty answer stays empty where a single text is named (chat, focus check)', () => {
    expect(nameHeroes({ verdict: '' }, { sven: 'Sven' }, placeNames('en')).verdict).toBe('');
  });
});

describe('withoutZeroFix', () => {
  it('gives a stored "0" back as no advice and touches nothing else', () => {
    const stored = { verdict: 'v', findings: [{ title: 'a', claim: 'c 0', fix: '0', evidence: [{ refs: ['x'], fact: '0' }] }, { title: 'b', claim: 'c', fix: 'Buy 0 wards? No: buy two.', evidence: [] }] };
    expect(withoutZeroFix(stored)).toEqual({ verdict: 'v', findings: [{ title: 'a', claim: 'c 0', fix: '', evidence: [{ refs: ['x'], fact: '0' }] }, { title: 'b', claim: 'c', fix: 'Buy 0 wards? No: buy two.', evidence: [] }] });
  });
  it('returns the same object when there is nothing to change, and anything that is not a review as it is', () => {
    const ok = { findings: [{ title: 'a', claim: 'c', fix: 'f', evidence: [] }] };
    expect(withoutZeroFix(ok)).toBe(ok);
    expect(withoutZeroFix(null)).toBe(null);
    expect(withoutZeroFix({ verdict: 'v' })).toEqual({ verdict: 'v' });
  });
});

const ev = [{ refs: ['death:beastmaster:9'], fact: 'f' }];
describe('rejoinSplitFindings', () => {
  it('puts advice submitted as an entry of its own back into the finding before it', () => {
    // The shape of six stored p130–p131 reviews: finding, { fix }, finding, { fix }, finding, { fix }.
    const split = { verdict: 'v', findings: [
      { title: 'A', claim: 'a', evidence: ev }, { fix: 'do a' },
      { title: 'B', claim: 'b', evidence: ev }, { fix: 'do b' },
      { title: 'C', claim: 'c', evidence: ev }, { fix: 'do c' },
    ] };
    const { review, rejoined } = rejoinSplitFindings(split);
    expect(rejoined).toBe(3);
    expect(review.findings).toEqual([
      { title: 'A', claim: 'a', evidence: ev, fix: 'do a' },
      { title: 'B', claim: 'b', evidence: ev, fix: 'do b' },
      { title: 'C', claim: 'c', evidence: ev, fix: 'do c' },
    ]);
    expect(review.verdict).toBe('v');
  });

  it('says where each finding stood in what was submitted', () => {
    // The model still reads its own submission: what it is told about a finding must use that numbering.
    expect(rejoinSplitFindings({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { fix: 'do a' }, { title: 'B', claim: 'b', evidence: ev }] }).submittedAt).toEqual([0, 2]);
    expect(rejoinSplitFindings({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { fix: 'do a', title: 'B' }, { claim: 'b', evidence: ev }, { fix: 'do b' }, { fix: 'whose?' }] }).submittedAt).toEqual([0, 2, 4]);
    expect(rejoinSplitFindings({ findings: [{ title: 'A', claim: 'a', evidence: ev, fix: 'f' }] }).submittedAt).toBeNull();
    expect(rejoinSplitFindings(null).submittedAt).toBeNull();
  });

  it('a title that came with the advice is the next finding\'s', () => {
    // The shape of two stored reviews: { title, claim, evidence }, { fix, title }, { claim, evidence }, { fix, title }, …
    const split = { findings: [
      { title: 'A', claim: 'a', evidence: ev }, { fix: 'do a', title: 'B' },
      { claim: 'b', evidence: ev }, { fix: 'do b', title: 'C' },
      { claim: 'c', evidence: ev }, { fix: 'do c', title: 'nobody\'s' },
    ] };
    const { review, rejoined } = rejoinSplitFindings(split);
    expect(rejoined).toBe(3);
    expect(review.findings).toEqual([
      { title: 'A', claim: 'a', evidence: ev, fix: 'do a' },
      { claim: 'b', evidence: ev, title: 'B', fix: 'do b' },
      { claim: 'c', evidence: ev, title: 'C', fix: 'do c' },
    ]);
  });

  it('leaves alone what does not fit exactly', () => {
    const same = (r: any) => { const out = rejoinSplitFindings(r); expect(out.rejoined).toBe(0); expect(out.review).toBe(r); };
    // Whole findings.
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev, fix: 'do a' }, { title: 'B', claim: 'b', evidence: ev, fix: 'do b' }] });
    // Advice with no finding before it, or after a finding that has its own.
    same({ findings: [{ fix: 'do a' }, { title: 'A', claim: 'a', evidence: ev }] });
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev, fix: 'mine' }, { fix: 'another' }] });
    // Two entries of advice in a row: the second has no finding of its own.
    expect(rejoinSplitFindings({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { fix: 'do a' }, { fix: 'whose?' }] }).review.findings).toEqual([{ title: 'A', claim: 'a', evidence: ev, fix: 'do a' }, { fix: 'whose?' }]);
    // An entry with anything besides fix and title is a finding of its own, however thin.
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { fix: 'do b', claim: 'b' }] });
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { fix: 'do a', evidence: [] }] });
    // Empty advice is not advice; a fix that is not a string is not moved.
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { fix: '  ' }] });
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { fix: ['step 1', 'step 2'] }] });
    // Not a review, no findings, entries that are not objects.
    same(null); same({ verdict: 'v' }); same({ findings: 'none' }); same({ findings: [null, 'x', { fix: 'do' }] });
  });

  it('a title is not given to a finding that has one, nor kept when no finding follows', () => {
    const { review } = rejoinSplitFindings({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { fix: 'do a', title: 'X' }, { title: 'B', claim: 'b', evidence: ev, fix: 'do b' }] });
    expect(review.findings).toEqual([{ title: 'A', claim: 'a', evidence: ev, fix: 'do a' }, { title: 'B', claim: 'b', evidence: ev, fix: 'do b' }]);
  });
});

describe('a review submitted with its advice split off', () => {
  const investigate = { toolCalls: [
    call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
    call('immunity_windows', { hero: 'phantom_assassin', watch_hero: 'beastmaster', watch_ability: 'primal_roar' }, 'b'),
    call('death_context', { hero: 'beastmaster', index: 9 }, 'c'),
  ] };
  const finding = {
    title: 'Roar was not kept for Phantom Assassin',
    claim: 'Phantom Assassin used Black King Bar 7 times, and only at 27:27 did your Roar land on her.',
    evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: 'At 27:27 Roar landed on Phantom Assassin and she died at 27:38.' }],
  };
  const advice = 'When their carry holds Black King Bar, keep Roar for that hero.';
  const chapters = [
    { topic: 'midgame', title: 'Midgame fights', analysis: 'At 27:27 Roar landed on Phantom Assassin.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: 'At 27:27 Roar landed on Phantom Assassin and she died at 27:38.' }] },
    { topic: 'skills_and_items', title: 'Who Roar is for', analysis: 'Phantom Assassin used Black King Bar 7 times.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: 'At 27:27 Roar landed on Phantom Assassin and she died at 27:38.' }] },
  ];
  const submitted = (findings: any[]) => ({ verdict: 'Roar was not kept for Phantom Assassin.', highlights: [], findings, chapters, blind_spots: [] });

  it('the check sees the split as a finding without advice and an entry without a claim', () => {
    // What used to ship: the finding kept with no advice, the advice dropped with its entry.
    const kinds = verifyReview(submitted([finding, { fix: advice }]), [], [], { requireStructure: true, lang: 'en' }).problems.map((p: any) => `${p.where}:${p.index}:${p.kind}`);
    expect(kinds).toEqual(expect.arrayContaining(['fix:0:missing_fix', 'title:1:missing']));
  });

  it('ships the finding with its advice, in English, with no repair round for the split', async () => {
    const r: any = await runDeepReview({ complete: scripted([investigate, { toolCalls: [call('submit_review', submitted([finding, { fix: advice }]), 's')] }]), trace, hero: 'beastmaster', lang: 'en' });
    expect(r.status).toBe('ok');
    expect(r.review.findings).toHaveLength(1);
    expect(r.review.findings[0]).toMatchObject({ title: finding.title, fix: advice });
    expect(r.verification).toMatchObject({ repaired: false, dropped: 0, rejoined_fixes: 1 });
    expect(r.verification.problems.filter((p: any) => p.kind === 'missing_fix')).toEqual([]);
  });

  it('what the repair round is told about a finding uses the numbering of what the model submitted', async () => {
    // Submitted: finding 1, its advice as entry 2, and finding 3 with no advice at all. After the advice is put
    // back the check sees two findings and the second lacks a fix — which the model knows as its entry 3.
    const seen: any[] = []; let i = 0;
    const replies = [investigate, { toolCalls: [call('submit_review', submitted([finding, { fix: advice }, { ...finding, title: 'Roar again' }]), 's')] }, { toolCalls: [call('submit_review', submitted([{ ...finding, fix: advice }, { ...finding, title: 'Roar again', fix: advice }]), 's2')] }];
    const complete = async (o: any) => { seen.push(JSON.parse(JSON.stringify(o))); return replies[Math.min(i++, replies.length - 1)]; };
    const r: any = await runDeepReview({ complete, trace, hero: 'beastmaster', lang: 'en' });
    expect(r.verification.repaired).toBe(true);
    const told = JSON.parse(seen[2].messages.filter((m: any) => m.role === 'tool').at(-1).content);
    expect(told.error).toBe('unsupported_facts');
    const places = told.problems.map((p: any) => p.in);
    expect(places).toContain('finding 3, fix');
    expect(places.filter((p: string) => /^finding 2\b/.test(p))).toEqual([]);
    // And the repaired review ships both findings with their advice.
    expect(r.review.findings.map((f: any) => f.fix)).toEqual([advice, advice]);
  });

  it('a finding that truly has no advice is said to have none — never "0"', async () => {
    // The model leaves the advice out in both rounds: the finding is kept (its claim holds) and its advice is empty.
    const bare = { toolCalls: [call('submit_review', submitted([finding]), 's')] };
    const r: any = await runDeepReview({ complete: scripted([investigate, bare, bare]), trace, hero: 'beastmaster', lang: 'en' });
    expect(r.review.findings).toHaveLength(1);
    expect(r.review.findings[0].fix).toBe('');
    expect(r.verification.problems).toEqual(expect.arrayContaining([{ where: 'fix', index: 0, kind: 'missing_fix', text: 'fix', got: 'absent' }]));
    expect(r.verification.rejoined_fixes).toBeUndefined();
    expect(JSON.stringify(r.reviews)).not.toContain('"fix":"0"');
  });

  it('says what stood in place of the advice', () => {
    const got = (fix: any) => verifyReview(submitted([{ ...finding, ...(fix === undefined ? {} : { fix }) }]), [], [], { requireStructure: true, lang: 'en' }).problems.find((p: any) => p.kind === 'missing_fix')?.got;
    expect(got(undefined)).toBe('absent');
    expect(got('  ')).toBe('empty');
    expect(got(['a', 'b'])).toBe('array');
    expect(got({ steps: [] })).toBe('object');
    expect(got(null)).toBe('null');
    expect(got('advice')).toBeUndefined();
  });
});
