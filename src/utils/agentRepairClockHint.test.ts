import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { REPAIR_HELP, runDeepReview, verifyReview } from '../../lib/agent/deepReview.js';
import { recordsAtClock, suggestChildRefs } from '../../lib/agent/review/verify.js';
import { extractFailedCardRefs } from '../../lib/agent/review/compactRepair.js';
import { reviewToolkit } from '../../lib/agent/review/toolkit.js';

/**
 * #782. A first draft often names a moment that has a record of its own in the run — a death, a purchase, a decision,
 * a fight — while citing other records for it. The repair round is told which records of the run happened at that
 * clock. It is told nothing else: which of them the sentence is about is the model's to say, and the repaired line is
 * checked like any other.
 */
const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const scripted = (replies: any[]) => { const seen: any[] = []; let i = 0; return { seen, complete: async (o: any) => { seen.push(JSON.parse(JSON.stringify(o))); return replies[Math.min(i++, replies.length - 1)]; } }; };
const call = (name: string, args: any, id: string) => ({ id, name, args });
const moment = (text: string) => ({ kind: 'moment', text });

describe('the records of a run that happened at a rejected clock', () => {
  const kit: any = reviewToolkit({ trace, hero: 'beastmaster', lang: 'zh' });
  const sources = [
    kit.context,
    kit.runTool('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }),
    kit.runTool('fight_report', { hero: 'beastmaster' }),
    kit.runTool('tempo_report', { hero: 'beastmaster' }),
    kit.runTool('death_context', { hero: 'beastmaster', index: 9 }),
  ];
  const refs: Map<string, any> = verifyReview({ verdict: '复盘。', highlights: [], findings: [] }, sources).refs;

  it('names the death, the cast and the fight whose own moment is that clock', () => {
    expect(recordsAtClock(moment('36:05 (not in fights:beastmaster:6)'), refs)).toEqual(['death:beastmaster:9']);
    expect(recordsAtClock(moment('27:27 (not in death:beastmaster:9)'), refs)).toEqual(['cast:beastmaster:primal_roar:6']);
    // The child hint stays inside the cited summary and has nothing here; the fight is a record of the same run.
    expect(suggestChildRefs(moment('12:58 (not in audit:beastmaster:primal_roar)'), sources, refs)).toEqual([]);
    expect(recordsAtClock(moment('12:58 (not in audit:beastmaster:primal_roar)'), refs)).toEqual(['fights:beastmaster:6']);
  });

  it('allows the three seconds the check allows a clock, and no more', () => {
    expect(recordsAtClock(moment('12:59 (not in death:beastmaster:9)'), refs)).toEqual(['fights:beastmaster:6']);
    expect(recordsAtClock(moment('13:01 (not in death:beastmaster:9)'), refs)).toEqual(['fights:beastmaster:6']);
    expect(recordsAtClock(moment('13:02 (not in death:beastmaster:9)'), refs)).toEqual([]);
  });

  it('names a record for the moment it happened, not for a clock it only mentions', () => {
    // 40:13 is in phase:beastmaster:5 (a building fell then), whose own moment is the phase's start: no hint.
    expect([...refs.get('phase:beastmaster:5').times]).toContain(40 * 60 + 13);
    expect(recordsAtClock(moment('40:13 (not in fights:beastmaster:6)'), refs)).toEqual([]);
  });

  it('never names a record the line already cites, a summary, or anything for a number', () => {
    expect(recordsAtClock(moment('12:58 (not in fights:beastmaster:6)'), refs)).toEqual([]);
    expect(recordsAtClock(moment('36:05 (not in fights:beastmaster:6, death:beastmaster:9)'), refs)).toEqual([]);
    expect(recordsAtClock(moment('2915 (not in fights:beastmaster:6)'), refs)).toEqual([]);
    expect(recordsAtClock(moment('3.4 (not in audit:beastmaster:primal_roar)'), refs)).toEqual([]);
    // Other kinds of problem, other shapes of text, and a run whose records are not known: nothing, never a guess.
    expect(recordsAtClock({ kind: 'time', text: '36:05' }, refs)).toEqual([]);
    expect(recordsAtClock({ kind: 'headline', text: '36:05 (not in fights:beastmaster:6)' }, refs)).toEqual([]);
    expect(recordsAtClock(moment('36:05'), refs)).toEqual([]);
    expect(recordsAtClock(moment('36:05 (not in fights:beastmaster:6)'), null)).toEqual([]);
    expect(recordsAtClock(moment('36:05 (not in fights:beastmaster:6)'), new Map())).toEqual([]);
  });

  it('gives at most three, the exact second first, in the order the tools returned them', () => {
    const known = new Map<string, any>([
      ['late:1', { at: 103, scope: 'record' }],
      ['exact:1', { at: 100, scope: 'record' }],
      ['summary:1', { at: 100, scope: 'summary' }],
      ['near:1', { at: 99, scope: 'record' }],
      ['exact:2', { at: 100, scope: 'record' }],
      ['untimed:1', { at: null, scope: 'record' }],
      ['far:1', { at: 104, scope: 'record' }],
      ['near:2', { at: 101, scope: 'record' }],
    ]);
    expect(recordsAtClock(moment('1:40 (not in cited:1)'), known)).toEqual(['exact:1', 'exact:2', 'near:1']);
    known.delete('exact:1');
    expect(recordsAtClock(moment('1:40 (not in cited:1)'), known)).toEqual(['exact:2', 'near:1', 'near:2']);
    // A record without a moment of its own is unknown, not "at 0:00".
    expect(recordsAtClock(moment('0:00 (not in cited:1)'), new Map([['untimed:1', { at: null, scope: 'record' }]]))).toEqual([]);
  });

  it('sends the repair round the hint, and the compact repair the record it names', async () => {
    const finding = {
      title: '满血阵亡时咆哮没放',
      claim: '36:05 你满血阵亡，咆哮就绪没放。',
      actions: [{ when: '被先手时', do: '先放原始咆哮再走位', why: '原始咆哮能打断对方的先手' }],
    };
    const first = {
      verdict: '原始咆哮按住了幻影刺客，但有一次阵亡时没放。',
      highlights: [{
        title: '27:27 吼住开着黑皇杖的幻影刺客',
        detail: '27:27 吼住开着黑皇杖的幻影刺客 3.4 秒。',
        evidence: [{ refs: ['audit:beastmaster:primal_roar'], fact: '27:27 吼进黑皇杖，定住 3.4 秒。' }],
      }],
      // The death has a record of its own in this run; the line cites a fight for it.
      findings: [{ ...finding, evidence: [{ refs: ['fights:beastmaster:6'], fact: '36:05 满血 2915，咆哮就绪没放' }] }],
      blind_spots: ['录像里没有视野数据。'],
    };
    const repaired = {
      ...first,
      highlights: [{ ...first.highlights[0], evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 吼进黑皇杖，定住 3.4 秒。' }] }],
      findings: [{ ...finding, evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 满血 2915，咆哮就绪没放' }] }],
    };
    const investigate = { toolCalls: [
      call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
      call('fight_report', { hero: 'beastmaster' }, 'f'),
      call('death_context', { hero: 'beastmaster', index: 9 }, 'd'),
    ] };
    const m = scripted([investigate, { toolCalls: [call('submit_review', first, 's1')] }, { toolCalls: [call('submit_review', repaired, 's2')] }]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    const payload = JSON.parse(m.seen[2].messages.at(-1).content);
    const byText = (text: string) => payload.problems.filter((p: any) => p.text === text);

    const clock = byText('36:05 (not in fights:beastmaster:6)');
    expect(clock.length).toBeGreaterThan(0);
    for (const p of clock) {
      expect(p.records_at_this_clock).toEqual(['death:beastmaster:9']);
      expect(p).not.toHaveProperty('suggested_refs');
      expect(p.why).toBe(REPAIR_HELP.moment);
    }
    expect(REPAIR_HELP.moment).toContain('records_at_this_clock');
    // A number says nothing of when: no hint for it.
    for (const p of byText('2915 (not in fights:beastmaster:6)')) expect(p).not.toHaveProperty('records_at_this_clock');
    // Where the cited summary's own child answers, that is the one hint.
    const child = byText('27:27 (not in audit:beastmaster:primal_roar)');
    expect(child.length).toBeGreaterThan(0);
    for (const p of child) {
      expect(p.suggested_refs).toEqual(['cast:beastmaster:primal_roar:6']);
      expect(p).not.toHaveProperty('records_at_this_clock');
    }

    // The repaired review cites the death's own record and passes the same check as any other review.
    expect(r.status).toBe('ok');
    expect(r.verification).toMatchObject({ repaired: true, problems: [] });
    expect(r.review.findings[0].evidence).toEqual([{ refs: ['death:beastmaster:9'], clock: '36:05', fact: '36:05 满血 2915，咆哮就绪没放' }]);

    // A hint to a record the model cannot read is no help: the compact repair carries the records a hint names.
    expect(extractFailedCardRefs(first, [], [{ records_at_this_clock: ['death:beastmaster:9'] }, { suggested_refs: ['cast:beastmaster:primal_roar:6'] }]))
      .toEqual(['death:beastmaster:9', 'cast:beastmaster:primal_roar:6']);
    const c = scripted([investigate, { toolCalls: [call('submit_review', first, 's1')] }, { toolCalls: [call('submit_review', repaired, 's2')] }]);
    const compact: any = await runDeepReview({ complete: c.complete, trace, hero: 'beastmaster', lang: 'zh', compactRepair: true });
    const sent = JSON.parse(c.seen[2].messages[0].content);
    expect(sent.cited_ref_records['death:beastmaster:9']).toMatchObject({ ref: 'death:beastmaster:9' });
    expect(compact.status).toBe('ok');
    expect(compact.verification).toMatchObject({ repaired: true, problems: [] });
  });

  it('does not let a wrong repair through: the hinted record is checked like any other', async () => {
    const check = verifyReview({
      verdict: '复盘。',
      highlights: [],
      findings: [{
        title: '满血阵亡',
        claim: '36:05 你阵亡。',
        actions: [{ when: '被先手时', do: '先放原始咆哮再走位', why: '原始咆哮能打断对方的先手' }],
        // The hinted record is cited, with a number it does not hold.
        evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 满血 9999 阵亡' }],
      }],
    }, sources);
    expect(check.problems.map((p: any) => p.text)).toContain('9999 (not in death:beastmaster:9)');
  });
});
