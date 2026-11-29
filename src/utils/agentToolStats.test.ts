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
