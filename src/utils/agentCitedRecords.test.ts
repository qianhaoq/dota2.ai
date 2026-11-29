import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { runDeepReview } from '../../lib/agent/deepReview.js';
import { citedRecordsToOpen, citedRefs, CITED_RECORDS_MAX } from '../../lib/agent/review/citedRecords.js';

const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
const call = (name: string, args: any, id: string) => ({ id, name, args });
const scripted = (replies: any[]) => { const seen: any[] = []; let i = 0; return { seen, complete: async (o: any) => { seen.push(JSON.parse(JSON.stringify(o))); return replies[Math.min(i++, replies.length - 1)]; } }; };
const handedBack = (seen: any[]) => seen.flatMap((o) => o.messages).filter((m: any) => m.role === 'tool').map((m: any) => { try { return JSON.parse(m.content); } catch { return null; } }).find((c: any) => c?.cited_records_in_full);

// #537: tool answers are progressive and the model rarely opens a record in full (production: 0 opens in 20 reviews).
// The full records of what the draft cites that it read only as rows go back with the repair round.
describe('cited records handed back in full', () => {
  it('collects the refs a review cites, in order, once each', () => {
    const r = { findings: [{ evidence: [{ refs: ['death:a:2', 'deaths:a'] }] }], highlights: [{ evidence: [{ refs: ['death:a:2', 'fights:a:3'] }] }], chapters: [{ evidence: [{ refs: ['phase:a:1'] }] }], game_plan: { evidence: ['window:a:1'] } };
    expect(citedRefs(r)).toEqual(['death:a:2', 'deaths:a', 'fights:a:3', 'phase:a:1', 'window:a:1']);
    expect(citedRefs(null)).toEqual([]);
  });

  it('opens only child records read as rows, never a summary or one already read in full, within the cap', async () => {
    const full = (ref: string) => ({ ref, snapshots: 'x'.repeat(2000) });
    const review = { findings: [{ evidence: [{ refs: ['deaths:a', 'death:a:1', 'death:a:2', 'death:a:3', 'death:a:4', 'death:a:5', 'death:a:6'] }] }] };
    const transcript = [{ result: { deaths: [{ ref: 'death:a:1', clock: '1:00' }, full('death:a:2')] } }];
    const got = await citedRecordsToOpen(review, transcript, (ref) => (ref === 'death:a:6' ? { error: 'unknown_ref' } : full(ref)));
    expect(got.map((x) => x.ref)).toEqual(['death:a:1', 'death:a:3', 'death:a:4', 'death:a:5']);
    expect(got.length).toBeLessThanOrEqual(CITED_RECORDS_MAX);
  });

  it('a draft citing a death read as a row gets that death back in full, and its facts then verify', async () => {
    const draft = {
      verdict: '第 9 次阵亡时咆哮没放。', highlights: [], chapters: [], blind_spots: ['视野'],
      findings: [{ title: '咆哮没放', claim: '那次阵亡咆哮就绪。', evidence: [{ refs: ['death:beastmaster:9'], fact: '那次阵亡咆哮就绪没放。' }], fix: '留咆哮。' }],
      game_plan: { main_reason: 'team_play', why: '团战输了。' },
    };
    const m = scripted([
      { toolCalls: [call('death_context', { hero: 'beastmaster' }, 'a')] },
      { toolCalls: [call('submit_review', draft, 's1')] },
      { toolCalls: [call('submit_review', draft, 's2')] },
    ]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    const back = handedBack(m.seen);
    expect(back.cited_records_in_full.map((x: any) => x.ref)).toEqual(['death:beastmaster:9']);
    expect(back.cited_records_in_full[0]).toHaveProperty('snapshots');
    expect(r.tool_stats.cited_records_handed_back).toBe(1);
  });

  it('a death opened in full before the draft is not handed back', async () => {
    const draft = {
      verdict: '第 9 次阵亡时咆哮没放。', highlights: [], chapters: [], blind_spots: ['视野'],
      findings: [{ title: '咆哮没放', claim: '那次阵亡咆哮就绪。', evidence: [{ refs: ['death:beastmaster:9'], fact: '那次阵亡咆哮就绪没放。' }], fix: '留咆哮。' }],
      game_plan: { main_reason: 'team_play', why: '团战输了。' },
    };
    const m = scripted([
      { toolCalls: [call('death_context', { hero: 'beastmaster', index: 9 }, 'a')] },
      { toolCalls: [call('submit_review', draft, 's1')] },
      { toolCalls: [call('submit_review', draft, 's2')] },
    ]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(handedBack(m.seen)).toBeUndefined();
    expect(r.tool_stats.cited_records_handed_back).toBe(0);
  });
});
