import { describe, expect, it } from 'vitest';
import { hasToolCallMarkup, runAgent, TOOL_MARKUP_RETRY_INSTRUCTION } from '../../lib/agent/loop.js';

// The answer seen in the #555 probe (answer_to_top_killer on 9091400302 tidehunter): a tool call written out as text.
const DSML = '<｜｜DSML｜｜ calls> <｜｜DSML｜｜ invoke name="reference_lookup"> <｜｜DSML｜｜ parameter name="kind" string="true">abilities</｜｜DSML｜｜ parameter> </｜｜DSML｜｜ invoke> </｜｜DSML｜｜ calls>';
const LEGACY = '<｜tool▁calls▁begin｜><｜tool▁call▁begin｜>function<｜tool▁sep｜>reference_lookup\n```json\n{"kind":"abilities"}\n```<｜tool▁call▁end｜><｜tool▁calls▁end｜>';
const tools = [{ name: 'reference_lookup', description: 'look up', input_schema: { type: 'object' } }];

describe('hasToolCallMarkup (#555)', () => {
  it('recognizes DSML markup with full-width or ASCII bars, and the older DeepSeek tool tokens', () => {
    expect(hasToolCallMarkup(DSML)).toBe(true);
    expect(hasToolCallMarkup('Let me check. <||DSML|| invoke name="x">')).toBe(true);
    expect(hasToolCallMarkup(LEGACY)).toBe(true);
  });

  it('leaves ordinary answers alone, including ones with angle brackets or bars', () => {
    for (const text of ['', 'You died at 12:30 to Tidehunter <Ravage> while 3 enemies were near.', 'HP < 30% | mana 120', '血量 < 30%｜蓝 120', 'a <b>bold</b> word']) {
      expect(hasToolCallMarkup(text)).toBe(false);
    }
    expect(hasToolCallMarkup(undefined as any)).toBe(false);
  });
});

describe('runAgent when the model writes a tool call out as text (#555)', () => {
  it('takes back the streamed markup and retries once in place; the retried call runs and the answer is prose', async () => {
    const events: any[] = [];
    const seen: any[] = [];
    let turn = 0;
    const res = await runAgent({
      complete: async (o: any) => {
        seen.push(o.messages);
        turn += 1;
        if (turn === 1) { o.onDelta?.(DSML); return { text: DSML, toolCalls: [] }; }
        if (turn === 2) return { text: '', toolCalls: [{ id: 'c1', name: 'reference_lookup', args: { kind: 'abilities' } }] };
        return { text: 'Ravage stuns for 2.4 s.', toolCalls: [] };
      },
      system: 'sys',
      messages: [{ role: 'user', content: 'what killed me' }],
      tools,
      runTool: () => ({ ok: true }),
      streamText: true,
      onEvent: (e: any) => events.push(e),
    } as any);
    expect(res.status).toBe('answered');
    expect(res.text).toBe('Ravage stuns for 2.4 s.');
    expect(res.transcript.map((t) => t.name)).toEqual(['reference_lookup']);
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['text_delta', 'text_reset', 'tool_markup_retry']));
    expect(events.findIndex((e) => e.type === 'text_reset')).toBeGreaterThan(events.findIndex((e) => e.type === 'text_delta'));
    // The retry asks in place: the nudge is sent once and the markup never enters the kept conversation.
    expect(seen[1].at(-1)).toEqual({ role: 'user', content: TOOL_MARKUP_RETRY_INSTRUCTION });
    expect(seen[2].some((m: any) => m.content === TOOL_MARKUP_RETRY_INSTRUCTION)).toBe(false);
    expect(res.messages.some((m: any) => typeof m.content === 'string' && hasToolCallMarkup(m.content))).toBe(false);
  });

  it('ends without an answer when the retry writes markup again, never returning the markup as text', async () => {
    let turns = 0;
    const res = await runAgent({
      complete: async () => { turns += 1; return { text: `Checking. ${LEGACY}`, toolCalls: [] }; },
      system: 'sys',
      messages: [{ role: 'user', content: 'q' }],
      tools,
      runTool: () => ({}),
    });
    expect(turns).toBe(2);
    expect(res.status).toBe('tool_markup');
    expect(res.text).toBe('');
  });
});
