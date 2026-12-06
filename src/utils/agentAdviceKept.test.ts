/**
 * The playbook advice under a finding (`actions`) reaches the reader intact (v149 single canonical schema).
 *
 * Historical regressions kept covered here:
 * - nameHeroes must leave every empty text empty (never turning "" into "0");
 * - rejoinSplitFindings puts `{ actions }` submitted as an entry of its own back into the finding before it;
 * - missing or malformed `actions` emits `missing_actions` with the exact diagnostic `got` type.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { nameHeroes, placeNames, rejoinSplitFindings, runDeepReview, verifyReview } from '../../lib/agent/deepReview.js';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const scripted = (replies: any[]) => { let i = 0; return async () => replies[Math.min(i++, replies.length - 1)]; };
const call = (name: string, args: any, id: string) => ({ id, name, args });

/** Every text of a v149 review nameHeroes rewrites, each one empty. */
const emptyTexts = () => ({
  verdict: '',
  highlights: [{ title: '', detail: '', evidence: [{ refs: ['death:sven:1'], fact: '' }] }],
  blind_spots: [''],
  findings: [{
    title: '',
    claim: '',
    actions: [{ when: '', do: '', why: '' }],
    evidence: [{ refs: ['death:sven:1'], fact: '' }],
  }],
  game_plan: {
    main_reason: 'your_play',
    why: '',
    tempo_check: [{ phase: 'mid', should: '', actual: '', evidence: [{ refs: ['death:sven:1'], fact: '' }] }],
    evidence: [{ refs: ['death:sven:1'], fact: '' }],
  },
  draft_blueprint: {
    our_strengths: '',
    our_weaknesses: '',
    win_condition: '',
    teamfight_steps: [''],
    my_team_roles: [{ hero: 'sven', job: '' }],
    enemy_roles: [{ hero: 'lina', job: '' }],
  },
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
    const out: any = nameHeroes({
      verdict: 'sven died at dire_top_lane.',
      findings: [{ title: 't', claim: 'lina', actions: [{ when: '', do: 'focus sven', why: '' }], evidence: [] }],
    }, { sven: 'Sven', lina: 'Lina' }, placeNames('en'));
    expect(out.verdict).not.toContain('dire_top_lane');
    expect(out.verdict.startsWith('Sven died at ')).toBe(true);
    expect(out.findings[0]).toMatchObject({ claim: 'Lina', actions: [{ when: '', do: 'focus Sven', why: '' }] });
  });

  it('an empty answer stays empty where a single text is named (chat)', () => {
    expect(nameHeroes({ verdict: '' }, { sven: 'Sven' }, placeNames('en')).verdict).toBe('');
  });
});

const ev = [{ refs: ['death:beastmaster:9'], fact: 'f' }];
const act = (tag: string) => [{ when: `Cue ${tag}`, do: `Do ${tag}`, why: `Why ${tag}` }];

describe('rejoinSplitFindings (v149 actions)', () => {
  it('puts actions submitted as an entry of its own back into the finding before it', () => {
    const split = { verdict: 'v', findings: [
      { title: 'A', claim: 'a', evidence: ev }, { actions: act('a') },
      { title: 'B', claim: 'b', evidence: ev }, { actions: act('b') },
      { title: 'C', claim: 'c', evidence: ev }, { actions: act('c') },
    ] };
    const { review, rejoined } = rejoinSplitFindings(split);
    expect(rejoined).toBe(3);
    expect(review.findings).toEqual([
      { title: 'A', claim: 'a', evidence: ev, actions: act('a') },
      { title: 'B', claim: 'b', evidence: ev, actions: act('b') },
      { title: 'C', claim: 'c', evidence: ev, actions: act('c') },
    ]);
    expect(review.verdict).toBe('v');
  });

  it('says where each finding stood in what was submitted', () => {
    expect(rejoinSplitFindings({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { actions: act('a') }, { title: 'B', claim: 'b', evidence: ev }] }).submittedAt).toEqual([0, 2]);
    expect(rejoinSplitFindings({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { actions: act('a'), title: 'B' }, { claim: 'b', evidence: ev }, { actions: act('b') }, { actions: act('?') }] }).submittedAt).toEqual([0, 2, 4]);
    expect(rejoinSplitFindings({ findings: [{ title: 'A', claim: 'a', evidence: ev, actions: act('a') }] }).submittedAt).toBeNull();
    expect(rejoinSplitFindings(null).submittedAt).toBeNull();
  });

  it('a title that came with the actions is the next finding\'s', () => {
    const split = { findings: [
      { title: 'A', claim: 'a', evidence: ev }, { actions: act('a'), title: 'B' },
      { claim: 'b', evidence: ev }, { actions: act('b'), title: 'C' },
      { claim: 'c', evidence: ev }, { actions: act('c'), title: 'nobody\'s' },
    ] };
    const { review, rejoined } = rejoinSplitFindings(split);
    expect(rejoined).toBe(3);
    expect(review.findings).toEqual([
      { title: 'A', claim: 'a', evidence: ev, actions: act('a') },
      { claim: 'b', evidence: ev, title: 'B', actions: act('b') },
      { claim: 'c', evidence: ev, title: 'C', actions: act('c') },
    ]);
  });

  it('leaves alone what does not fit exactly', () => {
    const same = (r: any) => { const out = rejoinSplitFindings(r); expect(out.rejoined).toBe(0); expect(out.review).toBe(r); };
    // Whole findings.
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev, actions: act('a') }, { title: 'B', claim: 'b', evidence: ev, actions: act('b') }] });
    // Actions with no finding before it, or after a finding that already has actions.
    same({ findings: [{ actions: act('a') }, { title: 'A', claim: 'a', evidence: ev }] });
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev, actions: act('mine') }, { actions: act('other') }] });
    // Two entries of actions in a row: the second has no finding of its own.
    expect(rejoinSplitFindings({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { actions: act('a') }, { actions: act('?') }] }).review.findings)
      .toEqual([{ title: 'A', claim: 'a', evidence: ev, actions: act('a') }, { actions: act('?') }]);
    // An entry with anything besides actions and title is a finding of its own.
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { actions: act('b'), claim: 'b' }] });
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { actions: act('a'), evidence: [] }] });
    // Empty or non-array actions are not moved.
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { actions: [] }] });
    same({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { actions: 'string' }] });
    // Not a review, no findings, entries that are not objects.
    same(null); same({ verdict: 'v' }); same({ findings: 'none' }); same({ findings: [null, 'x', { actions: act('a') }] });
  });

  it('a title is not given to a finding that has one, nor kept when no finding follows', () => {
    const { review } = rejoinSplitFindings({ findings: [{ title: 'A', claim: 'a', evidence: ev }, { actions: act('a'), title: 'X' }, { title: 'B', claim: 'b', evidence: ev, actions: act('b') }] });
    expect(review.findings).toEqual([{ title: 'A', claim: 'a', evidence: ev, actions: act('a') }, { title: 'B', claim: 'b', evidence: ev, actions: act('b') }]);
  });
});

describe('a review submitted with its playbook actions split off', () => {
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
  const playbook = [{
    when: 'When their carry holds Black King Bar',
    do: 'Keep Primal Roar strictly for Phantom Assassin during her spell immunity.',
    why: 'Primal Roar pierces Black King Bar and enables the kill.',
  }];
  const gamePlan = {
    main_reason: 'your_play',
    why: 'Phantom Assassin used Black King Bar 7 times and only 27:27 was stopped.',
    tempo_check: [
      { phase: 'mid', should: 'Hold Roar for Phantom Assassin BKB.', actual: 'At 27:27 Roar landed on Phantom Assassin.', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: 'At 27:27 Roar landed on Phantom Assassin and she died at 27:38.' }] },
      { phase: 'late', should: 'Avoid dying with Roar off cooldown.', actual: 'Died at 36:05 with Roar ready.', evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 died at 2915 HP with Roar ready.' }] },
    ],
    evidence: [],
  };
  const submitted = (findings: any[]) => ({ verdict: 'Roar was not kept for Phantom Assassin.', highlights: [], findings, game_plan: gamePlan, blind_spots: [] });

  it('the check sees the split as a finding without actions and an entry without a claim', () => {
    const kinds = verifyReview(submitted([finding, { actions: playbook }]), [], [], { requireStructure: true, lang: 'en' }).problems.map((p: any) => `${p.where}:${p.index}:${p.kind}`);
    expect(kinds).toEqual(expect.arrayContaining(['finding_action:0:missing_actions', 'title:1:missing']));
  });

  it('ships the finding with its playbook actions, in English, with no repair round for the split', async () => {
    const r: any = await runDeepReview({ complete: scripted([investigate, { toolCalls: [call('submit_review', submitted([finding, { actions: playbook }]), 's')] }]), trace, hero: 'beastmaster', lang: 'en' });
    expect(r.status).toBe('ok');
    expect(r.review.findings).toHaveLength(1);
    expect(r.review.findings[0]).toMatchObject({ title: finding.title, actions: playbook });
    expect(r.verification).toMatchObject({ repaired: false, dropped: 0, rejoined_fixes: 1 });
    expect(r.verification.problems.filter((p: any) => p.kind === 'missing_actions')).toEqual([]);
  });

  it('what the repair round is told about a finding uses the numbering of what the model submitted', async () => {
    const seen: any[] = []; let i = 0;
    const replies = [
      investigate,
      { toolCalls: [call('submit_review', submitted([finding, { actions: playbook }, { ...finding, title: 'Roar again' }]), 's')] },
      { toolCalls: [call('submit_review', submitted([{ ...finding, actions: playbook }, { ...finding, title: 'Roar again', actions: playbook }]), 's2')] },
    ];
    const complete = async (o: any) => { seen.push(JSON.parse(JSON.stringify(o))); return replies[Math.min(i++, replies.length - 1)]; };
    const r: any = await runDeepReview({ complete, trace, hero: 'beastmaster', lang: 'en' });
    expect(r.verification.repaired).toBe(true);
    const told = JSON.parse(seen[2].messages.filter((m: any) => m.role === 'tool').at(-1).content);
    expect(told.error).toBe('unsupported_facts');
    const places = told.problems.map((p: any) => p.in);
    expect(places).toContain('finding 3, actions');
    expect(places.filter((p: string) => /^finding 2\b/.test(p))).toEqual([]);
    expect(r.review.findings.map((f: any) => f.actions)).toEqual([playbook, playbook]);
  });

  it('a finding that truly has no actions is kept with empty actions — never "0"', async () => {
    const bare = { toolCalls: [call('submit_review', submitted([finding]), 's')] };
    const r: any = await runDeepReview({ complete: scripted([investigate, bare, bare]), trace, hero: 'beastmaster', lang: 'en' });
    expect(r.review.findings).toHaveLength(1);
    expect(r.review.findings[0].actions).toEqual([]);
    expect(r.verification.problems).toEqual(expect.arrayContaining([{ where: 'finding_action', index: 0, kind: 'missing_actions', text: 'actions', got: 'absent' }]));
    expect(r.verification.rejoined_fixes).toBeUndefined();
    expect(JSON.stringify(r.reviews)).not.toContain('"fix":"0"');
  });

  it('says what stood in place of actions', () => {
    const got = (actions: any) => verifyReview(submitted([{ ...finding, ...(actions === undefined ? {} : { actions }) }]), [], [], { requireStructure: true, lang: 'en' }).problems.find((p: any) => p.kind === 'missing_actions')?.got;
    expect(got(undefined)).toBe('absent');
    expect(got([])).toBe('empty');
    expect(got('do x')).toBe('string');
    expect(got({ steps: [] })).toBe('object');
    expect(got(null)).toBe('null');
    expect(got(playbook)).toBeUndefined();
  });
});
