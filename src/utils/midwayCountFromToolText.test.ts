import { describe, expect, it } from 'vitest';
import { runMidwayTool, stripToolEvidence } from '../../lib/agent/midway/tools.js';
import { shownToolText, verifyMidwayReply } from '../../lib/agent/midway/verify.js';

/**
 * A count written inside a tool's own text may be repeated (#799): the event's tools answer in the game's
 * sentences, and the count is in the sentence, not in a numeric field.
 */
const body = { hero: 'axe', lang: 'zh', mode: 'ask', roll: [], run: null };
const compare = stripToolEvidence(runMidwayTool('pve_souvenir_compare', { hero: 'axe', pool: 'opening' }, { body } as any));
const check = (text: string, sources: unknown[] = [compare], extra: Record<string, unknown> = {}) =>
  verifyMidwayReply(text, { sources, body, transcript: [{ name: 'pve_souvenir_compare' }], lang: 'zh', ...extra } as any);

describe('counts quoted from a tool’s own text (#799)', () => {
  it('lets the reply repeat the count a tooltip states', () => {
    // The sentence the tool returned, and the two ways a first draft put it on 2026-12-19.
    expect(JSON.stringify(compare)).toContain('2秒内激活技能5次');
    expect(check('狂暴旋翼：2 秒内主动放 5 次反击螺旋就进入癫狂状态。')).toEqual({ ok: true, problems: [] });
    expect(check('狂暴旋翼：2秒内激活技能5次会使斧王进入癫狂状态。').ok).toBe(true);
    expect(check('把这 5 次按满，癫狂时每 0.25 秒自动释放一次反击螺旋，持续 3 秒。').ok).toBe(true);
  });

  it('still refuses a count no tool text states', () => {
    for (const text of ['狂暴旋翼要连按 9 次才进入癫狂。', '这件纪念品要叠 17 次。', '一共要躲 13 波。']) {
      const out = check(text);
      expect(out.ok, text).toBe(false);
      expect(out.problems.some(p => p.kind === 'count'), text).toBe(true);
    }
    // Without the answer that states it, the same sentence is refused as before.
    const guide = stripToolEvidence(runMidwayTool('pve_encounter_math', { stage: 'first' }, { body } as any));
    expect(JSON.stringify(guide)).not.toContain('5次');
    expect(check('狂暴旋翼：2 秒内主动放 5 次反击螺旋就进入癫狂状态。', [guide]).problems.some(p => p.kind === 'count' && p.text === '5')).toBe(true);
  });

  it('does not take a duration in the text for a count', () => {
    // The opening pool's answer says a shield comes "每22秒"; no souvenir asks for 22 of anything.
    expect(JSON.stringify(compare)).toContain('每22秒');
    expect(JSON.stringify(compare)).not.toMatch(/22\s*次/);
    const invented = check('狂暴旋翼要连按 22 次才进入癫狂。');
    expect(invented.ok).toBe(false);
    expect(invented.problems).toContainEqual({ kind: 'count', text: '22' });
    // The duration itself may be repeated as a duration.
    expect(check('这面护盾每 22 秒才有一次。').ok).toBe(true);
    // Same in a small made-up answer, both ways round: seconds do not back a count, a count does not back seconds.
    const tip = { ref: 'midway:test', text: '每12秒获得一层，最多叠加14次。' };
    expect(check('最多叠 14 次，每 12 秒一层。', [tip]).ok).toBe(true);
    expect(check('最多叠 12 次。', [tip]).problems).toContainEqual({ kind: 'count', text: '12' });
    expect(check('每 14 秒一层。', [tip]).ok).toBe(false);
  });

  it('reads only what the model was shown, and never a player’s own note', () => {
    // A count that sits past the size limit was not shown: it backs nothing.
    const long = { ref: 'midway:souvenirs:axe', filler: 'x'.repeat(600), late_note: '这件要连按 11 次。' };
    expect(shownToolText([long], 24_000).join(' ')).toContain('11 次');
    expect(shownToolText([long], 200).join(' ')).not.toContain('11 次');
    expect(check('这件要连按 11 次。', [long], { maxToolChars: 24_000 }).ok).toBe(true);
    expect(check('这件要连按 11 次。', [long], { maxToolChars: 200 }).problems.some(p => p.kind === 'count')).toBe(true);
    // What the player typed is not a tool's text.
    const run = { ref: 'midway:run:axe', reported_by_player: { stage: 'final', notes: '我按了 12 次都没触发。' } };
    expect(check('你按了 12 次都没触发。', [run]).problems.some(p => p.kind === 'count' && p.text === '12')).toBe(true);
  });
});
