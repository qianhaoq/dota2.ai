import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runDeepReview, verifyReview } from '../../lib/agent/deepReview.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { attachRowRefs } from '../../lib/agent/review/rowRefs.js';
import { applyTranslation, extractTranslatable } from '../../lib/agent/review/translate.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/build.js';

/**
 * The records under a line that names a summary's rows (#625).
 *
 * The check holds such a line to the rows' records as well as the ones it cites (`rowRefsNamedBy`, tested with the
 * check in deepReview.test.ts). What it was held to has to be what a reader can open: the review that ships
 * carries those records on the line as `row_refs`.
 */

const audit = { tool: 'ability_audit', ref: 'audit:x:roar', ref_scope: 'summary', casts_total: 5555,
  deaths_with_it_ready: [{ ref: 'death:x:5', t: 663, clock: '11:03', hp: 812 }, { ref: 'death:x:9', t: 2165, clock: '36:05', hp: 455 }] };
const refs = verifyReview({ verdict: 'v', findings: [] }, [audit]).refs;
const named = { refs: ['audit:x:roar'], fact: '11:03、36:05 两次阵亡时它亮着没放。' };
const plain = { refs: ['audit:x:roar'], fact: '全场施放 5555 次。' };

describe('attachRowRefs', () => {
  it('gives each evidence line the records it names, wherever in the review the line stands', () => {
    const review = {
      verdict: 'v',
      story: [{ clock: '11:03', title: 't', detail: 'd', evidence: [named] }],
      highlights: [{ title: 't', detail: 'd', evidence: [plain, named] }],
      findings: [{ title: 't', claim: 'c', evidence: [named], actions: [{ when: 'w', do: 'd', why: 'y' }] }],
      game_plan: { main_reason: 'your_play', why: 'w', evidence: [named], tempo_check: [{ phase: 'mid', should: 's', actual: 'a', evidence: [named] }] },
    };
    const out: any = attachRowRefs(review, refs);
    const rows = ['death:x:5', 'death:x:9'];
    expect(out.story[0].evidence[0]).toEqual({ ...named, row_refs: rows });
    expect(out.highlights[0].evidence).toEqual([plain, { ...named, row_refs: rows }]);
    expect(out.findings[0].evidence[0].row_refs).toEqual(rows);
    expect(out.game_plan.evidence[0].row_refs).toEqual(rows);
    expect(out.game_plan.tempo_check[0].evidence[0].row_refs).toEqual(rows);
    // Nothing else of the review changes, and the review handed in is not written to.
    expect({ ...out, story: null, highlights: null, findings: null, game_plan: null }).toEqual({ ...review, story: null, highlights: null, findings: null, game_plan: null });
    expect(out.findings[0].actions).toEqual(review.findings[0].actions);
    expect('row_refs' in named).toBe(false);
  });

  it('a line that names no row carries none — whatever it came in with', () => {
    const cited = { refs: ['audit:x:roar', 'death:x:5'], fact: '11:03 阵亡时它亮着没放。' };
    const stale = { ...plain, row_refs: ['death:x:9'] };
    const out: any = attachRowRefs({ findings: [{ evidence: [plain, cited, stale, 'not a line', null, { refs: ['audit:x:roar'] }] }] }, refs);
    expect(out.findings[0].evidence).toEqual([plain, cited, plain, 'not a line', null, { refs: ['audit:x:roar'] }]);
  });

  it('without the check\'s records it attaches nothing', () => {
    const review = { findings: [{ evidence: [named] }] };
    expect(attachRowRefs(review, null as any)).toBe(review);
    expect(attachRowRefs(review, undefined as any)).toBe(review);
  });

  it('a translation keeps the records of each line', () => {
    const base: any = attachRowRefs({
      schema: 'dota2.ai/deep-review@1', hero: 'x', lang: 'zh', verdict: 'v',
      highlights: [], blind_spots: [],
      findings: [{ title: 't', claim: 'c', evidence: [named], actions: [{ when: 'w', do: 'd', why: 'y' }] }],
      game_plan: { main_reason: 'your_play', why: 'w' },
    }, refs);
    const translated: any = applyTranslation(base, extractTranslatable(base), 'en');
    expect(translated.findings[0].evidence[0].row_refs).toEqual(['death:x:5', 'death:x:9']);
    expect(translated.findings[0].evidence[0].refs).toEqual(['audit:x:roar']);
  });
});

describe('a review whose line names a summary\'s rows', () => {
  const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
  const scripted = (replies: any[]) => { const seen: any[] = []; let i = 0; return { seen, complete: async (o: any) => { seen.push(JSON.parse(JSON.stringify(o))); return replies[Math.min(i++, replies.length - 1)]; } }; };
  const call = (name: string, args: any, id: string) => ({ id, name, args });
  const investigate = { toolCalls: [
    call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
    call('death_context', { hero: 'beastmaster', index: 9 }, 'c'),
  ] };
  const tempoCheck = [
    { phase: 'mid', should: '中期把原始咆哮留给幻影刺客。', actual: '27:27 咆哮吼中幻影刺客，定住后击杀。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮吼中幻影刺客' }] },
    { phase: 'late', should: '后期提前出手避免满血阵亡。', actual: '36:05 那次死亡时咆哮没有放。', evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 阵亡' }] },
  ];
  const finding = (fact: string) => ({
    title: '咆哮亮着没放',
    claim: '三次阵亡时原始咆哮都亮着。',
    evidence: [{ refs: ['audit:beastmaster:primal_roar'], fact }],
    actions: [{ when: '被先手时', do: '先放咆哮再后撤。', why: '原始咆哮无视减益免疫。' }],
  });
  const submit = (fact: string) => ({ toolCalls: [call('submit_review', { verdict: '咆哮亮着没放。', highlights: [], findings: [finding(fact)], game_plan: { main_reason: 'your_play', why: '咆哮没有放出来。', tempo_check: tempoCheck }, blind_spots: [] }, 's')] });

  it('ships on the first draft, with the rows\' records on the line — each one a record the reader can open', async () => {
    const m = scripted([investigate, submit('11:03、36:05、41:57 三次阵亡时原始咆哮亮着没放。')]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.verification).toMatchObject({ repaired: false, dropped: 0 });
    expect(m.seen).toHaveLength(2);
    const line = r.review.findings[0].evidence[0];
    expect(line.refs).toEqual(['audit:beastmaster:primal_roar']);
    expect(line.row_refs).toEqual(['death:beastmaster:5', 'death:beastmaster:9', 'death:beastmaster:11']);
    const clocks = line.row_refs.map((ref: string) => (resolveRef(trace, ref, { hero: 'beastmaster', lang: 'zh' }) as any)?.record?.clock);
    expect(clocks).toEqual(['11:03', '36:05', '41:57']);
    // A line that cites its record itself carries no rows.
    expect('row_refs' in r.review.game_plan.tempo_check[0].evidence[0]).toBe(false);
  });

  it('is still sent back for a death the audit does not list', async () => {
    const m = scripted([investigate, submit('11:03、36:05、43:57 三次阵亡时原始咆哮亮着没放。'), submit('11:03、36:05、41:57 三次阵亡时原始咆哮亮着没放。')]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.verification.repaired).toBe(true);
    expect(JSON.stringify(m.seen[2].messages)).toContain('43:57 (not in audit:beastmaster:primal_roar)');
    expect(r.review.findings[0].evidence[0].row_refs).toEqual(['death:beastmaster:5', 'death:beastmaster:9', 'death:beastmaster:11']);
  });
});
