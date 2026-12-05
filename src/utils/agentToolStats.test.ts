import { describe, expect, it } from 'vitest';
import { AGENT_DEFAULTS, toolStats } from '../../lib/agent/loop.js';

// #537: before designing progressive answers, measure which tool answers the model gets cut (it reads 40 000 chars).
describe('toolStats: what the model was given by each tool call', () => {
  it('counts answers, the largest, the total, the ones longer than the model reads, and ref opens', () => {
    const big = { deaths: 'x'.repeat(AGENT_DEFAULTS.maxToolChars + 10) };
    const s = toolStats([
      { name: 'death_context', args: { hero: 'tidehunter' }, result: big },
      { name: 'lane_report', args: { hero: 'tidehunter' }, result: { a: 1 } },
      { name: 'replay_query', args: { mode: 'ref', ref: 'death:tidehunter:3' }, result: { ref: 'death:tidehunter:3' } },
      { name: 'replay_query', args: { mode: 'log', from: 1, to: 2 }, result: { rows: [] } },
    ]);
    expect(s.answers).toBe(4);
    expect(s.largest).toBe(JSON.stringify(big).length);
    expect(s.cut).toEqual([{ tool: 'death_context', hero: 'tidehunter', chars: JSON.stringify(big).length }]);
    expect(s.ref_opens).toBe(1);
    expect(s.chars_total).toBeGreaterThan(s.largest);
  });
  it('an empty or missing transcript gives zeros, not an error', () => {
    expect(toolStats([])).toEqual({ answers: 0, largest: 0, chars_total: 0, cut: [], ref_opens: 0 });
    expect(toolStats(undefined as any)).toEqual({ answers: 0, largest: 0, chars_total: 0, cut: [], ref_opens: 0 });
  });
});

describe('runDeepReview: tool_stats counts both rounds, whether or not the repair was taken (#538 review)', () => {
  it('a repair that looked things up and then answered in text still has its lookups counted', async () => {
    const { runDeepReview } = await import('../../lib/agent/deepReview.js');
    const { readFileSync } = await import('node:fs');
    const { gunzipSync } = await import('node:zlib');
    const { linkHeroNames } = await import('../../packages/review-engine/src/trace/index.js');
    const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
    const call = (name: string, args: any, id: string) => ({ id, name, args });
    // First pass: one lookup, then a review with an unbacked number (so a repair round runs).
    const review = { verdict: '你死了 99999 次。', findings: [], chapters: [], highlights: [], blind_spots: [], game_plan: { main_reason: 'team_play', why: 'x' } };
    const replies = [
      { toolCalls: [call('lane_report', { hero: 'beastmaster' }, 'a')] },
      { toolCalls: [call('submit_review', review, 's1')] },
      // Repair: one more lookup, then plain text (no review handed in).
      { toolCalls: [call('fight_report', { hero: 'beastmaster' }, 'b')] },
      { text: 'done' },
    ];
    let i = 0;
    const out: any = await runDeepReview({ complete: async () => replies[Math.min(i++, replies.length - 1)], trace, hero: 'beastmaster', lang: 'zh' });
    expect(out.tool_calls.map((c: any) => c.name)).toEqual(["lane_report"]);
    expect(out.tool_stats.answers).toBe(2);
  });
});
