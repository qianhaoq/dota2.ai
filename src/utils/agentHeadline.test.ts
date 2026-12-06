import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { nameHeroes, runDeepReview, SUBMIT_REVIEW, verifyReview } from '../../lib/agent/deepReview.js';
import { MAX_HEADLINE_VALUE } from '../../lib/agent/review/schema.js';
import { figureOf, highlightsOf } from '../../lib/agent/review/verify.js';
import { applyTranslation, extractTranslatable } from '../../lib/agent/review/translate.js';
import { reviewTexts } from '../../lib/agent/evalReview.js';

/**
 * A card's big figure (`headline`, #633): the one number or clock the model picks to show large on a highlight
 * or a finding, with a few words on what it is.
 *
 * It is a stated fact like any other, and the largest on the page — so it is held to the records the card's own
 * evidence cites, small numbers included. What does not hold costs the card its figure and nothing else: the
 * card ships, and the review is not sent back for it. A figure nothing can vouch for is not shown.
 */

const death9 = { ref: 'death:x:9', t: 2165, clock: '36:05', hp: 2915, enemies_dealing_damage: 4, unblocked_seconds_from_first_damage: 8.1, share_of_damage_from_attacks: 0.44 };
const death6 = { ref: 'death:x:6', t: 1647, clock: '27:27', hp: 1200, enemies_dealing_damage: 2 };
/** `killed_by` and the totals are in the run, but in no record a card below cites. */
const sources = [{ deaths_total: 11, killed_by: { phantom_assassin: 7 }, deaths: [death6, death9] }];

const ev9 = { refs: ['death:x:9'], fact: 'At 36:05 you had 2915 HP with 4 enemies on you.' };
const ev6 = { refs: ['death:x:6'], fact: 'At 27:27 you had 1200 HP.' };
const finding = (headline: unknown, evidence: unknown[] = [ev9]) => ({ title: 'Roar unused', claim: 'You died with Primal Roar ready.', ...(headline === undefined ? {} : { headline }), evidence, fix: 'Roar first, then step back.' });
const highlight = (headline: unknown, evidence: unknown[] | null = [ev9]) => ({ title: 'In every fight', detail: 'You showed up.', ...(headline === undefined ? {} : { headline }), ...(evidence ? { evidence } : {}) });
const review = (extra: Record<string, unknown>) => ({ verdict: 'You lost.', highlights: [], findings: [], ...extra });
const check = (r: Record<string, unknown>, src: unknown[] = sources, options: Record<string, unknown> = {}) => verifyReview(review(r), src, [], options);
const onFigure = (c: any) => c.problems.filter((p: any) => /_headline$/.test(p.where));
/** Whether a finding's figure holds, and what was found against it. */
const figure = (headline: unknown, evidence: unknown[] = [ev9], src: unknown[] = sources, options: Record<string, unknown> = {}) => {
  const c = check({ findings: [finding(headline, evidence)] }, src, options);
  return { holds: c.headlines.findings.has(0), found: onFigure(c).map((p: any) => p.text), check: c };
};

describe('a card\'s big figure: what the model may hand in', () => {
  it('is an optional value and label on a highlight and on a finding', () => {
    const props = SUBMIT_REVIEW.input_schema.properties;
    for (const card of [props.highlights.items, props.findings.items]) {
      expect(card.properties.headline).toMatchObject({ type: 'object', required: ['value', 'label'], properties: { value: { type: 'string' }, label: { type: 'string' } } });
      expect(card.required).not.toContain('headline');
    }
  });

  it('as it is shown: both parts trimmed, or nothing', () => {
    expect(figureOf({ value: ' 36:05 ', label: ' full health ' })).toEqual({ value: '36:05', label: 'full health' });
    for (const bad of [null, undefined, '36:05', 7, [], ['36:05', 'x'], {}, { value: '36:05' }, { label: 'x' }, { value: '', label: 'x' }, { value: '36:05', label: '  ' }, { value: 7, label: 'x' }]) {
      expect(figureOf(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe('a card\'s big figure: held to the records the card\'s own evidence cites', () => {
  it('a clock, a number, a share or a duration of those records holds', () => {
    expect(figure({ value: '36:05', label: 'the death at full health' })).toMatchObject({ holds: true, found: [] });
    expect(figure({ value: '2915', label: 'HP when they jumped you' })).toMatchObject({ holds: true, found: [] });
    expect(figure({ value: '2,915 HP', label: 'when they jumped you' })).toMatchObject({ holds: true, found: [] });
    expect(figure({ value: '44%', label: 'of the damage was attacks' })).toMatchObject({ holds: true, found: [] });
    expect(figure({ value: '8.1 s', label: 'before the first disable' })).toMatchObject({ holds: true, found: [] });
    // A clock is the record's to the second, give or take the rounding the review allows everywhere.
    expect(figure({ value: '36:07', label: 'the death at full health' }).holds).toBe(true);
    expect(figure({ value: '36:15', label: 'the death at full health' })).toMatchObject({ holds: false, found: ['36:15 (not in death:x:9)'] });
  });

  it('a number the run holds elsewhere — but no record this card cites — does not', () => {
    // 7 kills by Phantom Assassin and 11 deaths are in the tool's totals; this card cites one death.
    expect(figure({ value: '7', label: 'deaths to Phantom Assassin' })).toMatchObject({ holds: false, found: ['7 (not in death:x:9)'] });
    expect(figure({ value: '7 / 11', label: 'deaths were hers' })).toMatchObject({ holds: false, found: ['7 (not in death:x:9)', '11 (not in death:x:9)'] });
    // The other death's clock is not this card's either — until the card cites it.
    expect(figure({ value: '27:27', label: 'the earlier death' }).holds).toBe(false);
    expect(figure({ value: '27:27', label: 'the earlier death' }, [ev9, ev6]).holds).toBe(true);
  });

  it('a small whole number is checked too: here it is the figure, not a turn of phrase', () => {
    expect(figure({ value: '4', label: 'enemies on you' }).holds).toBe(true);
    expect(figure({ value: '3', label: 'enemies on you' })).toMatchObject({ holds: false, found: ['3 (not in death:x:9)'] });
    expect(figure({ value: '1', label: 'ally nearby' }).holds).toBe(false);
    // The same "3" in the card's sentence is not checked by matching, as before.
    const c = check({ findings: [{ ...finding(undefined), claim: 'You died in 3 fights with Primal Roar ready.' }] });
    expect(c.problems).toEqual([]);
  });

  it('a small duration is a duration: a count of the same size in a record whose duration is unknown does not back it', () => {
    const death = (seconds: number | null | undefined) => ({ ref: 'death:x:3', t: 600, clock: '10:00', enemies_dealing_damage: 3, ...(seconds === undefined ? {} : { unblocked_seconds_from_first_damage: seconds }) });
    const ev = [{ refs: ['death:x:3'], fact: 'At 10:00 3 enemies were on you.' }];
    const of = (seconds: number | null | undefined, headline: unknown) => figure(headline, ev, [{ deaths: [death(seconds)] }]);
    // The source blanked: the duration null, the duration absent.
    for (const blank of [null, undefined]) {
      expect(of(blank, { value: '3 seconds', label: 'time to react' })).toMatchObject({ holds: false, found: ['3 (not in death:x:3)'] });
      expect(of(blank, { value: '3s', label: 'to react' }).holds).toBe(false);
      // The count the record does hold is still a figure.
      expect(of(blank, { value: '3', label: 'enemies on you' }).holds).toBe(true);
    }
    // The duration there: it holds as one, and another length does not.
    expect(of(3, { value: '3 seconds', label: 'time to react' }).holds).toBe(true);
    expect(of(2, { value: '3 seconds', label: 'time to react' }).holds).toBe(false);
    expect(of(2, { value: '2 seconds', label: 'time to react' }).holds).toBe(true);
  });

  it('the label\'s numbers and clocks are the card\'s records\' as well', () => {
    expect(figure({ value: '2915', label: 'HP at 36:05' }).holds).toBe(true);
    expect(figure({ value: '2915', label: 'HP at 30:00' })).toMatchObject({ holds: false, found: ['30:00 (not in death:x:9)'] });
    expect(figure({ value: '2915', label: 'HP with 5 enemies on you' })).toMatchObject({ holds: false, found: ['5 (not in death:x:9)'] });
  });

  it('a number beside a clock is that moment\'s: one cited record holds both, not the card\'s records pooled', () => {
    const both = [ev9, ev6];
    // Each moment's own number at its own clock holds, whichever part the clock is in.
    expect(figure({ value: '2915 HP', label: 'at 36:05' }, both)).toMatchObject({ holds: true, found: [] });
    expect(figure({ value: '1200 HP', label: 'at 27:27' }, both)).toMatchObject({ holds: true, found: [] });
    expect(figure({ value: '27:27', label: 'down to 1200 HP' }, both)).toMatchObject({ holds: true, found: [] });
    expect(figure({ value: '4', label: 'enemies on you at 36:05' }, both)).toMatchObject({ holds: true, found: [] });
    // One moment's number at the other's clock does not — big or small, the clock in the label or in the value.
    expect(figure({ value: '1200 HP', label: 'at 36:05' }, both)).toMatchObject({ holds: false, found: ['1200 (not in one record with 36:05)'] });
    expect(figure({ value: '36:05', label: 'down to 1200 HP' }, both)).toMatchObject({ holds: false, found: ['1200 (not in one record with 36:05)'] });
    expect(figure({ value: '2', label: 'enemies on you at 36:05' }, both)).toMatchObject({ holds: false, found: ['2 (not in one record with 36:05)'] });
    expect(figure({ value: '4', label: 'enemies on you at 27:27' }, both)).toMatchObject({ holds: false, found: ['4 (not in one record with 27:27)'] });
    // With no clock beside it, a number of either record is the card's to show.
    expect(figure({ value: '1200 HP', label: 'when they jumped you' }, both).holds).toBe(true);
    // What it costs: the figure, softly — the highlight ships without it.
    const cards = [highlight({ value: '1200 HP', label: 'at 36:05' }, both)];
    const c = check({ highlights: cards });
    expect(c.headlines.highlights.has(0)).toBe(false);
    expect(onFigure(c)).toEqual([{ where: 'highlight_headline', index: 0, kind: 'headline', text: '1200 (not in one record with 36:05)', soft: true }]);
    const shipped = highlightsOf(cards, c.problems, c.refs, c.headlines.highlights);
    expect(shipped).toHaveLength(1);
    expect('headline' in shipped[0]).toBe(false);
    expect(shipped[0].evidence).toHaveLength(2);
  });

  it('unknown is not another moment\'s: the record at the clock without the field, the same number in another cited record', () => {
    for (const hp of [null, undefined]) {
      const src = [{ deaths: [{ ...death9, hp }, { ...death6, hp: 2915 }] }];
      const ev = [{ refs: ['death:x:9'], fact: 'At 36:05 4 enemies were on you.' }, { refs: ['death:x:6'], fact: 'At 27:27 you had 2915 HP.' }];
      expect(figure({ value: '2915 HP', label: 'at 36:05' }, ev, src), String(hp)).toMatchObject({ holds: false, found: ['2915 (not in one record with 36:05)'] });
      expect(figure({ value: '2915 HP', label: 'at 27:27' }, ev, src), String(hp)).toMatchObject({ holds: true, found: [] });
    }
  });

  it('inside one record that holds several moments, as in a sentence: the number is one near the clock', () => {
    const lane = { ref: 'lane:x', deaths: [{ t: 304, clock: '5:04', hp: 620 }, { t: 428, clock: '7:08', hp: 1480 }] };
    const ev = [{ refs: ['lane:x'], fact: 'You died at 5:04 with 620 HP and at 7:08 with 1480 HP.' }];
    expect(figure({ value: '1480 HP', label: 'at 7:08' }, ev, [lane])).toMatchObject({ holds: true, found: [] });
    expect(figure({ value: '620 HP', label: 'at 5:04' }, ev, [lane])).toMatchObject({ holds: true, found: [] });
    expect(figure({ value: '1480 HP', label: 'at 5:04' }, ev, [lane])).toMatchObject({ holds: false, found: ['1480 (not near 5:04)'] });
    // The figure is one statement, whatever its punctuation.
    expect(figure({ value: '1480 HP', label: 'low, at 5:04' }, ev, [lane])).toMatchObject({ holds: false, found: ['1480 (not near 5:04)'] });
    expect(figure({ value: '5:04', label: 'dead; 1480 HP left' }, ev, [lane])).toMatchObject({ holds: false, found: ['1480 (not near 5:04)'] });
  });

  it('a share is checked as a share', () => {
    expect(figure({ value: '0.44%', label: 'of the damage was attacks' }).holds).toBe(false);
    expect(figure({ value: '4%', label: 'of the damage was attacks' }).holds).toBe(false);
  });

  it('unknown is not shown: a record that does not hold the number, a card without evidence, evidence that fell', () => {
    const at = { value: '2915', label: 'HP when they jumped you' };
    // The record with the field blank, and without it.
    for (const hp of [null, undefined]) {
      const blank = [{ deaths: [{ ...death9, hp }] }];
      expect(figure(at, [{ refs: ['death:x:9'], fact: 'At 36:05 4 enemies were on you.' }], blank), String(hp)).toMatchObject({ holds: false, found: ['2915 (not in death:x:9)'] });
    }
    // No tool result at all: the card's evidence cites nothing known, so the card itself goes — and no figure holds.
    const none = figure(at, [ev9], []);
    expect(none.holds).toBe(false);
    expect(none.check.unsupported.findings.has(0)).toBe(true);
    // A highlight may come without evidence; then nothing can vouch for its figure.
    const bare = check({ highlights: [highlight(at, null)] });
    expect(bare.headlines.highlights.has(0)).toBe(false);
    expect(onFigure(bare)).toEqual([{ where: 'highlight_headline', index: 0, kind: 'headline', text: '2915 (this card has no evidence that holds)', soft: true }]);
    // One of two evidence items falls (its clock is not its record's): the figure may not stand on that one's record.
    const fell = { refs: ['death:x:6'], fact: 'At 30:00 you had 1200 HP.' };
    const mixed = figure({ value: '1200', label: 'HP' }, [ev9, fell]);
    expect(mixed.check.unsupported.evidence.get(0)).toEqual(new Set([1]));
    expect(mixed).toMatchObject({ holds: false, found: ['1200 (not in death:x:9)'] });
    expect(figure({ value: '1200', label: 'HP' }, [ev9, ev6]).holds).toBe(true);
  });

  it('a figure is a figure: words alone, or a sentence, are not shown large', () => {
    expect(figure({ value: 'many', label: 'deaths' })).toMatchObject({ holds: false, found: ['many (not a number or a clock)'] });
    const long = 'you had 2915 HP then';
    expect(long.length).toBeGreaterThan(MAX_HEADLINE_VALUE);
    expect(figure({ value: long, label: 'HP' })).toMatchObject({ holds: false, found: [`${long} (too long to show big)`] });
    expect(figure({ value: '2,915 HP', label: 'x' }).holds).toBe(true);
  });

  it('a malformed one is found and not shown; none at all is nothing to find', () => {
    for (const bad of ['36:05', 7, [], {}, { value: '36:05' }, { value: '36:05', label: '' }, { value: 36, label: 'x' }]) {
      expect(figure(bad), JSON.stringify(bad)).toMatchObject({ holds: false, found: ['a headline is a value and a label'] });
    }
    for (const none of [undefined, null]) expect(figure(none), String(none)).toMatchObject({ holds: false, found: [] });
  });

  it('what is said beside it is held to the review\'s other rules: no sight, no links, the reader\'s language', () => {
    const sight = figure({ value: '4', label: 'enemies who saw you' });
    expect(sight.holds).toBe(false);
    expect(onFigure(sight.check).map((p: any) => p.kind)).toEqual(['sight']);
    const link = figure({ value: '4', label: 'enemies, see https://example.com/x' });
    expect(link.holds).toBe(false);
    expect(onFigure(link.check).map((p: any) => p.kind)).toContain('url');
    // English review, Chinese label; Chinese review, English words as the value's unit.
    expect(figure({ value: '4', label: '名敌人在打你' }, [ev9], sources, { lang: 'en' }).holds).toBe(false);
    expect(figure({ value: '4 enemies', label: '在打你' }, [{ refs: ['death:x:9'], fact: '36:05 时 4 名敌人在打你。' }], sources, { lang: 'zh' }).holds).toBe(false);
    expect(figure({ value: '4 名', label: '敌人在打你' }, [{ refs: ['death:x:9'], fact: '36:05 时 4 名敌人在打你。' }], sources, { lang: 'zh' }).holds).toBe(true);
  });

  it('the value is words a reader sees too: sight and links in it are found like the label\'s', () => {
    const sight = figure({ value: '4 saw you', label: 'enemies' });
    expect(sight.holds).toBe(false);
    expect(onFigure(sight.check).map((p: any) => p.kind)).toEqual(['sight']);
    const zh = figure({ value: '4 人看到你', label: '敌人' }, [{ refs: ['death:x:9'], fact: '36:05 时 4 名敌人在打你。' }], sources, { lang: 'zh' });
    expect(zh.holds).toBe(false);
    expect(onFigure(zh.check).map((p: any) => p.kind)).toContain('sight');
    const link = figure({ value: '4 https://x.co', label: 'enemies' });
    expect(link.holds).toBe(false);
    expect(onFigure(link.check).map((p: any) => p.kind)).toContain('url');
  });

  it('a figure holds only when nothing stands against it — the notes on wording and language come last and count', () => {
    const zhEv = [{ refs: ['death:x:9'], fact: '36:05 时 4 名敌人在打你。' }];
    // Chinese with English words mixed in: a note, not a language problem — and the figure is not shown.
    for (const headline of [{ value: '4', label: '打你的 enemies' }, { value: '4 个 enemies', label: '在打你' }]) {
      const mixed = figure(headline, zhEv, sources, { lang: 'zh' });
      expect(onFigure(mixed.check).map((p: any) => [p.kind, p.soft])).toEqual([['english', true]]);
      expect(mixed.holds).toBe(false);
      // The same on a highlight, as it ships: the card stands, without the figure.
      const card = { ...highlight(headline, zhEv), title: '每波团战都在', detail: '你都到场了。' };
      const onHighlight = check({ verdict: '这局输了。', highlights: [card] }, sources, { lang: 'zh' });
      expect(onHighlight.problems.map((p: any) => [p.where, p.kind])).toEqual([['highlight_headline', 'english']]);
      expect(onHighlight.headlines.highlights.has(0)).toBe(false);
      const shipped = highlightsOf([card], onHighlight.problems, onHighlight.refs, onHighlight.headlines.highlights);
      expect(shipped).toHaveLength(1);
      expect(shipped[0]).toMatchObject({ title: '每波团战都在' });
      expect(shipped[0]).not.toHaveProperty('headline');
      // With the label in Chinese throughout, the same card ships its figure.
      const clean = { ...card, headline: { value: '4', label: '名敌人在打你' } };
      const ok = check({ verdict: '这局输了。', highlights: [clean] }, sources, { lang: 'zh' });
      expect(highlightsOf([clean], ok.problems, ok.refs, ok.headlines.highlights)[0]).toMatchObject({ headline: { value: '4', label: '名敌人在打你' } });
    }
    // A tool's key left in the label is a wording note: no figure either.
    const key = figure({ value: '4', label: 'enemies_dealing_damage' });
    expect(onFigure(key.check).map((p: any) => p.kind)).toEqual(['key']);
    expect(key.holds).toBe(false);
    // Every card the check lists has nothing at all against its figure.
    const both = check({ findings: [finding({ value: '4', label: '打你的 enemies' }, zhEv), finding({ value: '4', label: '名敌人在打你' }, zhEv)] }, sources, { lang: 'zh' });
    expect([...both.headlines.findings]).toEqual([1]);
    expect(onFigure(both).map((p: any) => p.index)).toEqual([0]);
  });

  it('costs the card its figure and nothing else: every problem is soft, the card and the review stand', () => {
    const c = check({ findings: [finding({ value: '7', label: 'deaths to Phantom Assassin' })], highlights: [highlight({ value: '99', label: 'fights' })] });
    expect(c.problems).toEqual([
      { where: 'finding_headline', index: 0, kind: 'headline', text: '7 (not in death:x:9)', soft: true },
      { where: 'highlight_headline', index: 0, kind: 'headline', text: '99 (not in death:x:9)', soft: true },
    ]);
    expect(c).toMatchObject({ ok: false, hardOk: true });
    expect(c.unsupported.findings.size).toBe(0);
    expect(c.headlines).toEqual({ findings: new Set(), highlights: new Set() });
    // And one that holds leaves nothing to say.
    const fine = check({ findings: [finding({ value: '36:05', label: 'the death at full health' })], highlights: [highlight({ value: '4', label: 'enemies on you' })] });
    expect(fine).toMatchObject({ ok: true, problems: [] });
    expect(fine.headlines).toEqual({ findings: new Set([0]), highlights: new Set([0]) });
  });

  it('each card is held to its own evidence, by its place in the list', () => {
    const c = check({
      findings: [finding({ value: '1200', label: 'HP' }, [ev9]), finding({ value: '1200', label: 'HP' }, [ev6])],
      highlights: [highlight({ value: '2915', label: 'HP' }, [ev6]), highlight({ value: '2915', label: 'HP' }, [ev9])],
    });
    expect(c.headlines).toEqual({ findings: new Set([1]), highlights: new Set([1]) });
  });
});

describe('a card\'s big figure: what ships', () => {
  it('a highlight ships its figure only when the check says it holds', () => {
    const cards = [highlight({ value: ' 2915 ', label: 'HP ' }), highlight({ value: '7', label: 'deaths' }), highlight(undefined)];
    const c = check({ highlights: cards });
    const shipped = highlightsOf(cards, c.problems, c.refs, c.headlines.highlights);
    expect(shipped.map((h: any) => h.headline)).toEqual([{ value: '2915', label: 'HP' }, undefined, undefined]);
    expect(Object.keys(shipped[0])).toEqual(['title', 'detail', 'headline', 'evidence']);
    // Without the check's word for it, none is shown — a caller that did not check cannot ship one.
    expect(highlightsOf(cards, c.problems, c.refs).some((h: any) => 'headline' in h)).toBe(false);
    expect(highlightsOf(cards, [], c.refs, null).some((h: any) => 'headline' in h)).toBe(false);
  });

  const trace = JSON.parse(gunzipSync(readFileSync(new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString());
  const scripted = (replies: any[]) => { const seen: any[] = []; let i = 0; return { seen, complete: async (o: any) => { seen.push(JSON.parse(JSON.stringify(o))); return replies[Math.min(i++, replies.length - 1)]; } }; };
  const call = (name: string, args: any, id: string) => ({ id, name, args });
  const investigate = { toolCalls: [
    call('ability_audit', { hero: 'beastmaster', ability: 'primal_roar' }, 'a'),
    call('death_context', { hero: 'beastmaster', index: 9 }, 'c'),
  ] };
  const roar = (headline?: unknown) => ({
    title: '咆哮没有留给幻影刺客',
    claim: '27:27 那次你的咆哮吼中了她。',
    ...(headline ? { headline } : {}),
    evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮吼中开着 BKB 的幻影刺客，她 11 秒后（27:38）阵亡' }],
    actions: [{ when: '对面核心开 BKB 时', do: '咆哮只留给他。', why: '原始咆哮无视减益免疫。' }],
  });
  const tempoCheck = [
    { phase: 'mid', should: '中期把原始咆哮留给幻影刺客。', actual: '27:27 咆哮吼中幻影刺客，定住后击杀。', evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮吼中幻影刺客' }] },
    { phase: 'late', should: '后期提前出手避免满血阵亡。', actual: '36:05 那次死亡时咆哮没有放。', evidence: [{ refs: ['death:beastmaster:9'], fact: '36:05 阵亡' }] },
  ];
  const submit = (findings: unknown[], highlights: unknown[] = []) => ({ toolCalls: [call('submit_review', { verdict: '咆哮没有留给幻影刺客。', highlights, findings, game_plan: { main_reason: 'your_play', why: '咆哮的目标选错了。', tempo_check: tempoCheck }, blind_spots: [] }, 's')] });

  it('a review ships a figure that holds, on the finding and on the highlight, without a second round', async () => {
    const good = { title: '吼中了一次', detail: '27:27 咆哮吼中了开着 BKB 的幻影刺客。', headline: { value: '11 秒', label: '吼中后她阵亡' }, evidence: [{ refs: ['cast:beastmaster:primal_roar:6'], fact: '27:27 咆哮吼中开着 BKB 的幻影刺客，她 11 秒后（27:38）阵亡' }] };
    const m = scripted([investigate, submit([roar({ value: '27:27', label: '吼中开着 BKB 的幻影刺客' })], [good])]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.verification).toMatchObject({ repaired: false, dropped: 0 });
    expect(r.review.findings[0].headline).toEqual({ value: '27:27', label: '吼中开着 BKB 的幻影刺客' });
    expect(r.review.highlights[0].headline).toEqual({ value: '11 秒', label: '吼中后她阵亡' });
    expect(m.seen).toHaveLength(2);
  });

  it('a figure that is not in the card\'s records is left off; the card ships and the model is not asked again', async () => {
    const m = scripted([investigate, submit([roar({ value: '7 次', label: '幻影刺客开 BKB' })])]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.status).toBe('ok');
    expect(r.verification).toMatchObject({ repaired: false, dropped: 0 });
    expect(r.review.findings).toHaveLength(1);
    expect(r.review.findings[0].title).toBe('咆哮没有留给幻影刺客');
    expect('headline' in r.review.findings[0]).toBe(false);
    expect(m.seen).toHaveLength(2);
  });

  it('when the review goes back for something else, the model is told which card\'s figure would be left off and why', async () => {
    const invented = { title: '打钱', claim: '你 19:19 的经济只有 9,876。', evidence: [{ refs: ['fight:99'], fact: '落后 4.2k' }], actions: [{ when: '局势平稳时', do: '多刷野。', why: '补经济。' }] };
    const first = submit([roar({ value: '7 次', label: '幻影刺客开 BKB' }), invented]);
    const m = scripted([investigate, first, submit([roar({ value: '27:27', label: '吼中开着 BKB 的幻影刺客' })])]);
    const r: any = await runDeepReview({ complete: m.complete, trace, hero: 'beastmaster', lang: 'zh' });
    expect(r.verification.repaired).toBe(true);
    const told = JSON.parse(m.seen[2].messages.filter((x: any) => x.role === 'tool').at(-1).content);
    expect(told.error).toBe('unsupported_facts');
    const figureNote = told.problems.find((p: any) => p.in === 'finding 1, headline');
    expect(figureNote).toMatchObject({ text: '7 (not in cast:beastmaster:primal_roar:6)' });
    expect(figureNote.why).toMatch(/headline would be left off/);
    // The second draft's figure holds and ships.
    expect(r.review.findings[0].headline).toEqual({ value: '27:27', label: '吼中开着 BKB 的幻影刺客' });
  });
});

describe('a card\'s big figure: in the other languages', () => {
  const base = {
    lang: 'zh',
    verdict: '你输了。',
    highlights: [{ title: '每场团战都在', detail: '你都到了。', headline: { value: '4 名', label: '36:05 时在打你的敌人' }, evidence: [{ refs: ['death:x:9'], clock: '36:05', fact: '36:05 时 4 名敌人在打你。' }] }],
    findings: [{ title: '咆哮没放', claim: '你死的时候咆哮亮着。', headline: { value: '2915', label: '被先手时的血量' }, evidence: [{ refs: ['death:x:9'], clock: '36:05', fact: '36:05 时你有 2915 血。' }], actions: [{ when: '被先手时', do: '先吼再退。', why: '打断集火。' }] }],
    blind_spots: [],
  };
  const translated = (h: unknown, f: unknown) => ({
    verdict: 'You lost.',
    highlights: [{ title: 'In every fight', detail: 'You showed up.', ...(h === undefined ? {} : { headline: h }), evidence: ['At 36:05, 4 enemies were on you.'] }],
    findings: [{ title: 'Roar unused', claim: 'You died with Primal Roar ready.', ...(f === undefined ? {} : { headline: f }), evidence: ['At 36:05 you had 2915 HP.'], actions: [{ when: 'When jumped', do: 'Roar first, then step back.', why: 'Interrupt focus fire.' }] }],
    blind_spots: [],
  });
  const en = (h: unknown, f: unknown, opts: Record<string, unknown> = {}) => applyTranslation(base, translated(h, f), 'en', opts) as any;

  it('the translator is given the figure with the card', () => {
    const out = extractTranslatable(base) as any;
    expect(out.highlights[0].headline).toEqual({ value: '4 名', label: '36:05 时在打你的敌人' });
    expect(out.findings[0].headline).toEqual({ value: '2915', label: '被先手时的血量' });
    expect('headline' in (extractTranslatable({ ...base, findings: [{ ...base.findings[0], headline: 'x' }] }) as any).findings[0]).toBe(false);
  });

  it('a translated figure keeps the base\'s numbers and clocks exactly; its words are the target language\'s', () => {
    const t = en({ value: '4', label: 'enemies on you at 36:05' }, { value: '2915', label: 'HP when they jumped you' });
    expect(t.highlights[0].headline).toEqual({ value: '4', label: 'enemies on you at 36:05' });
    expect(t.findings[0].headline).toEqual({ value: '2915', label: 'HP when they jumped you' });
    expect(Object.keys(t.findings[0])).toEqual(['title', 'claim', 'headline', 'evidence', 'actions']);
  });

  it.each([
    ['another number', { value: '5', label: 'enemies on you at 36:05' }, { value: '2900', label: 'HP when they jumped you' }],
    ['a number more', { value: '4 of 5', label: 'enemies on you at 36:05' }, { value: '2915 of 3000', label: 'HP' }],
    ['no number left', { value: 'four', label: 'enemies on you at 36:05' }, { value: 'nearly full', label: 'HP' }],
    ['a clock of its own in the label', { value: '4', label: 'enemies on you at 36:15' }, { value: '2915', label: 'HP at 30:00' }],
    ['a number of its own in the label', { value: '4', label: 'of 5 enemies on you at 36:05' }, { value: '2915', label: 'HP, 80 short' }],
    ['no label', { value: '4', label: '' }, { value: '2915' }],
    ['not there', undefined, undefined],
    ['not an object', '4 enemies', ['2915', 'HP']],
    ['a claim of sight in the label', { value: '4', label: 'enemies who saw you at 36:05' }, { value: '2915', label: 'HP when they saw you' }],
    ['a claim of sight in the value', { value: '4 saw you', label: 'enemies at 36:05' }, { value: '2915 saw you', label: 'HP' }],
  ])('a translated figure with %s leaves the card without one — and the translation stands', (_name, h, f) => {
    const t = en(h, f);
    expect(t).not.toBeNull();
    expect(t.verdict).toBe('You lost.');
    expect('headline' in t.highlights[0]).toBe(false);
    expect('headline' in t.findings[0]).toBe(false);
    // Never the base's words under another language.
    expect(JSON.stringify(t)).not.toContain('被先手时的血量');
    expect(t.findings[0]).toMatchObject({ title: 'Roar unused', actions: [{ when: 'When jumped', do: 'Roar first, then step back.', why: 'Interrupt focus fire.' }] });
  });

  it('checked again against the records in the target language: a figure that does not hold there is left off', () => {
    const fine = en({ value: '4', label: 'enemies on you at 36:05' }, { value: '2915', label: 'HP when they jumped you' }, { sources });
    expect(fine.highlights[0].headline).toEqual({ value: '4', label: 'enemies on you at 36:05' });
    expect(fine.findings[0].headline).toEqual({ value: '2915', label: 'HP when they jumped you' });
    // The label left in Chinese: this card has no figure in English; the rest of the translation ships.
    const mixed = en({ value: '4', label: '36:05 时在打你的敌人' }, { value: '2915', label: 'HP when they jumped you' }, { sources });
    expect(mixed).not.toBeNull();
    expect('headline' in mixed.highlights[0]).toBe(false);
    expect(mixed.findings[0].headline).toEqual({ value: '2915', label: 'HP when they jumped you' });
    // The records no longer hold the number (the source blanked): no figure, whatever the base said.
    const blank = [{ deaths: [{ ...death9, hp: null }] }];
    const gone = applyTranslation(
      { ...base, findings: [{ ...base.findings[0], evidence: [{ refs: ['death:x:9'], clock: '36:05', fact: '36:05 时 4 名敌人在打你。' }] }] },
      { ...translated({ value: '4', label: 'enemies on you at 36:05' }, { value: '2915', label: 'HP when they jumped you' }), findings: [{ title: 'Roar unused', claim: 'You died with Primal Roar ready.', headline: { value: '2915', label: 'HP when they jumped you' }, evidence: ['At 36:05, 4 enemies were on you.'], actions: [{ when: 'When jumped', do: 'Roar first, then step back.', why: 'Interrupt focus fire.' }] }] },
      'en',
      { sources: blank },
    ) as any;
    expect(gone).not.toBeNull();
    expect('headline' in gone.findings[0]).toBe(false);
    expect(gone.highlights[0].headline).toEqual({ value: '4', label: 'enemies on you at 36:05' });
  });
});

describe('a card\'s big figure: with the rest of the review\'s text', () => {
  it('a hero\'s key in the label is written as the hero\'s name, like everywhere else', () => {
    const named: any = nameHeroes({
      verdict: 'v',
      highlights: [{ title: 't', detail: 'd', headline: { value: '7', label: 'kills by phantom_assassin' } }],
      findings: [{ title: 't', claim: 'c', headline: { value: '7', label: 'deaths to phantom_assassin' }, evidence: [], fix: 'f' }],
      blind_spots: [],
    }, { phantom_assassin: 'Phantom Assassin' });
    expect(named.highlights[0].headline).toEqual({ value: '7', label: 'kills by Phantom Assassin' });
    expect(named.findings[0].headline).toEqual({ value: '7', label: 'deaths to Phantom Assassin' });
    expect(() => nameHeroes({ verdict: 'v', highlights: [{ title: 't', detail: 'd', headline: 'x' }], findings: [{ title: 't', claim: 'c', headline: null, evidence: [], fix: 'f' }], blind_spots: [] }, { phantom_assassin: 'Phantom Assassin' })).not.toThrow();
  });

  it('the eval reads the figure as something the review says — on a layer of its own, so a number standing alone is not counted as a dense sentence of the top layer', () => {
    const stored = { verdict: 'v', highlights: [highlight({ value: '4', label: 'enemies on you' })], findings: [finding({ value: '7 / 11', label: 'the death at full health' })] };
    const texts = reviewTexts(stored);
    expect(texts.filter((t: any) => /_headline$/.test(t.where)).map((t: any) => `${t.where}:${t.layer}:${t.text}`)).toEqual([
      'highlight_headline:figure:4', 'highlight_headline:figure:enemies on you', 'finding_headline:figure:7 / 11', 'finding_headline:figure:the death at full health',
    ]);
    const top = (r: Record<string, unknown>) => reviewTexts(r).filter((t: any) => t.layer === 'top').map((t: any) => t.text);
    expect(top(stored)).toEqual(top({ ...stored, findings: [finding(undefined)] }));
  });
});
