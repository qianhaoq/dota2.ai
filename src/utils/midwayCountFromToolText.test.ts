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

  it('does not let a tool’s echo of the call vouch for the call', () => {
    // A failed lookup names what it could not find: that is the caller's text, not the game's.
    const args = { room: '躲13波' };
    const failed = stripToolEvidence(runMidwayTool('pve_encounter_math', args, { body } as any));
    expect(failed).toMatchObject({ error: 'unknown_room', gaps: ['room_not_in_active_rotation:躲13波'] });
    const refused = verifyMidwayReply('这个房间一共要躲13波。', { sources: [failed], body, transcript: [{ name: 'pve_encounter_math', args }], lang: 'zh' } as any);
    expect(refused.problems).toContainEqual({ kind: 'count', text: '13' });
    expect(shownToolText([failed], 24_000)).toEqual([]); // nothing in a failed lookup is the game's text

    const squadArgs = { heroes: ['axe', '打了17次的英雄'] };
    const squad = stripToolEvidence(runMidwayTool('pve_squad_analysis', squadArgs, { body } as any));
    expect(JSON.stringify(squad.gaps)).toContain('打了17次的英雄');
    expect(verifyMidwayReply('这个阵容打了17次。', { sources: [squad], body, transcript: [{ name: 'pve_squad_analysis', args: squadArgs }], lang: 'zh' } as any)
      .problems).toContainEqual({ kind: 'count', text: '17' });

    // Wherever else an argument is repeated (a ref, a label, an error), the string that repeats it is not read…
    const echo = { ref: 'midway:boss:cogliacci:连按14次', error: '没有“连按14次”这一招', asked_for: '连按14次', text: '这一招每次造成伤害，最多命中 6 次。' };
    const call = [{ name: 'pve_encounter_math', args: { boss: 'cogliacci', attack: '连按14次' } }];
    expect(shownToolText([echo], 24_000, call)).toEqual(['这一招每次造成伤害，最多命中 6 次。']);
    const out = (text: string) => verifyMidwayReply(text, { sources: [echo], body, transcript: call, lang: 'zh' } as any);
    expect(out('这一招要连按14次。').problems).toContainEqual({ kind: 'count', text: '14' });
    // …and the game's own sentence beside it still is.
    expect(out('这一招最多命中 6 次。').ok).toBe(true);
    // `ref` and `error` are never prose, with or without the call in hand.
    expect(shownToolText([echo], 24_000)).toEqual(['连按14次', '这一招每次造成伤害，最多命中 6 次。']);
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
