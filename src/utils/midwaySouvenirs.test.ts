import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildSouvenirs, CORRECTIONS, describe as fill, fingerprint, label, mismatch, number, parseKV, publishedTexts, readable,
  renumber, serialize,
} from '../../scripts/midway-souvenirs.mjs';
import { createSouvenirs } from '../../lib/agent/midway/souvenirs.js';
import { evidenceFor } from '../../lib/agent/midway/evidence.js';
import { parseMidwayBody } from '../../lib/agent/midway/advisor.js';
import { catalog, choicesFor, heroes, plays, souvenirFor } from '../pve/guide';
import tooltips from '../../lib/data/midway/souvenirs.json';
import augments from '../../lib/data/midway/augments.json';

const LANGS = ['en', 'zh', 'ru', 'es'] as const;
const numbersOf = (text: string) => (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map(n => String(Number(n.replace(',', '.'))));
type Row = { key: string; value: string; en: string; zh?: string; ru?: string; es?: string };
type Stat = { key: string; tiers: Array<string | null>; skill?: boolean; unnamed?: boolean };
type Record_ = {
  text: Record<string, string>; rows?: Row[]; augments?: Array<{ key: string; stats: Stat[] }>;
  active?: boolean; cooldown?: string; mana?: string;
};
const table = tooltips.souvenirs as unknown as Record<string, Record_>;

// A two-souvenir game: one with every kind of value, one whose name starts with the other's.
const relics = `
"DOTAAbilities"
{
  // The first souvenir.
  "item_dark_carnival_relic_spark"
  {
    "AbilityTextureName" "file://{images}/items/spark.png" // a path is not a comment
    "AbilityCooldown" "12.0"
    "RelicActivatable" "1"
    "AbilityValues"
    {
      "bonus_damage" "40"
      "slow_pct" { "value" "25.00" }
      "burn_interval" { "value" "600" "affix_percent_reduction" "1" }
      "rate" "10 11 12"
      "hidden" "3"
      "grows" { "dynamic_value" "true" }
    }
  }
  "item_dark_carnival_relic_spark_plug" { "AbilityValues" { "range" "0" } }
}`;
const template = 'Deals %bonus_damage% damage and slows by %slow_pct%%% every %AbilityCooldown% seconds.<br><br>Level 1 only.';
const strings = `
"DOTA_Tooltip_ability_item_dark_carnival_relic_spark_Description" "${template}"
"DOTA_Tooltip_ability_item_dark_carnival_relic_spark_bonus_damage" "+BONUS DAMAGE:"
"DOTA_Tooltip_ability_item_dark_carnival_relic_spark_slow_pct" "%SLOW:"
"DOTA_Tooltip_ability_item_dark_carnival_relic_spark_burn_interval" "DAMAGE PER BURN:"
"DOTA_Tooltip_ability_item_dark_carnival_relic_spark_rate" "ATTACKS PER SECOND:"
"DOTA_Tooltip_ability_item_dark_carnival_relic_spark_grows" "GROWTH:"
"DOTA_Tooltip_ability_item_dark_carnival_relic_spark_plug_Description" "Adds %range% range."
`;
const affixes = `
"DOTAAbilities"
{
  "item_dark_carnival_affix_relic_spark_damage" { "AbilityValues" { "item_dark_carnival_relic_spark" {
    "bonus_damage" "0 0 15 20" "burn_interval" "0 0 12 15" "hidden" "0 0 1 2" "AbilityCooldown" "0 0 10 20" } } }
  "item_dark_carnival_affix_relic_spark_plug_reach" { "AbilityValues" { "sniper_headshot" {
    "AbilityCooldown" "0 0 5 8" "knockback" "0 0 0 20" } } }
  "item_dark_carnival_affix_someone_elses" { "AbilityValues" { "sniper_headshot" { "damage" "0 0 1 2" } } }
}`;
const english = 'Deals 40 damage and slows by 25% every 12 seconds.\n\nLevel 1 only.';
const published = (text: string | null, from = english, rows = {}) => ({ spark: { text, english: from, rows } });
const build = (wiki: object, more: object = {}) => buildSouvenirs({
  keys: ['spark', 'spark_plug'], relics, affixes, strings, wiki, reviewed: [], corrections: [], rowLabels: {}, ...more,
} as never);

describe('the souvenir tooltips built from the game files', () => {
  it('reads Valve KeyValues, keeping a // inside a value and refusing a file that does not close', () => {
    const spark = parseKV(relics).DOTAAbilities.item_dark_carnival_relic_spark;
    expect(spark.AbilityTextureName).toBe('file://{images}/items/spark.png');
    expect(spark.AbilityValues.slow_pct).toEqual({ value: '25.00' });
    expect(() => parseKV('"a" { "b" "1"')).toThrow(/left open/);
    expect(() => parseKV('"a" "1" }')).toThrow(/never opened/);
    expect(() => parseKV('"a" { "b" }')).toThrow(/without a value/);
  });

  it('fills a tooltip from the souvenir’s values and stops at anything it cannot print as one number', () => {
    const def = parseKV(relics).DOTAAbilities.item_dark_carnival_relic_spark;
    expect(fill('Slows by %slow_pct%%% for %abilitycooldown% s.<br>Twice.', def, 'spark'))
      .toEqual({ text: 'Slows by 25% for 12 s.\nTwice.', values: ['25', '12'] });
    expect(() => fill('Fires %rate% times.', def, 'spark')).toThrow(/Review spark %rate%/);
    expect(() => fill('Uses %missing%.', def, 'spark')).toThrow(/Review spark %missing%/);
    expect(() => fill('Deals <b>%bonus_damage%</b>.', def, 'spark')).toThrow(/markup/);
    expect(number('0.10000', 'x')).toBe('0.1');
    expect(() => number('1 2', 'x')).toThrow(/not one number/);
    expect(() => number(undefined, 'x')).toThrow(/not one number/);
  });

  it('reads a row label’s unit and sign, and writes game capitals as a sentence', () => {
    expect(label('+BONUS DAMAGE:')).toEqual({ percent: false, signed: true, text: 'BONUS DAMAGE' });
    expect(label('%SLOW：')).toEqual({ percent: true, signed: false, text: 'SLOW' });
    expect(() => label('%')).toThrow(/row label/);
    expect(readable('GREATER BASH DAMAGE', 'When Greater Bash ends, it deals damage.')).toBe('Greater Bash damage');
    expect(readable('每层攻速', '每次攻击')).toBe('每层攻速');
    expect(readable('Урон за заряд', '')).toBe('Урон за заряд');
  });

  it('holds a localized text to the values the English one prints, as often, and to the souvenir’s own numbers', () => {
    const allowed = new Set(['40', '25', '12', '1']);
    expect(mismatch(['40', '25', '12'], '造成40点伤害，每12秒减速25%。仅限1级。', allowed)).toBeNull();
    expect(mismatch(['40', '25', '12'], 'Наносит 40 урона и замедляет на 25% раз в 12 сек. Только на первом уровне.', allowed)).toBeNull();
    expect(mismatch(['40', '25', '12'], '造成40点伤害，每12秒减速。', allowed)).toBe('lacks 25');
    expect(mismatch(['20', '20'], '获得20攻速。', allowed)).toBe('lacks 20');
    expect(mismatch(['40'], '造成40点伤害，持续0,3秒。', allowed)).toBe('adds 0.3');
    expect(mismatch(['-40'], '减少40点。', allowed)).toBeNull();
  });

  it('builds the text, the labelled rows and what each augment adds per rarity', () => {
    const zh = '造成40点伤害，每12秒减速25%。\n\n仅限1级。';
    const { souvenirs, report } = build({ zh: published(zh, english, {
      bonus_damage: { label: '+额外伤害:', english: '+BONUS DAMAGE:' },
      slow_pct: { label: '%SLOW:', english: '%SLOW:' },
      burn_interval: { label: '每次灼烧伤害:', english: 'ANOTHER LABEL:' },
    }) }, { rowLabels: { 'spark.slow_pct': { en: 'SLOW', zh: '减速' } } });
    expect(souvenirs.spark).toEqual({
      text: { en: english, zh },
      rows: [
        { key: 'bonus_damage', value: '+40', en: 'Bonus damage', zh: '额外伤害' },
        // Still in English on the wiki: the label written by hand for exactly this English label.
        { key: 'slow_pct', value: '25%', en: 'Slow', zh: '减速' },
        // The wiki's row is a translation of another label: not taken.
        { key: 'burn_interval', value: '600', en: 'Damage per burn' },
        { key: 'rate', value: '10 / 11 / 12', en: 'Attacks per second' },
      ],
      augments: [{ key: 'relic_spark_damage', stats: [
        { key: 'bonus_damage', tiers: [null, null, '+15', '+20'] },
        { key: 'burn_interval', tiers: [null, null, '−12%', '−15%'] },
        { key: 'hidden', unnamed: true, tiers: [null, null, '+1', '+2'] },
        { key: 'cooldown', tiers: [null, null, '−10%', '−20%'] },
      ] }],
      active: true, cooldown: '12',
    });
    // Named after spark_plug, not spark; it changes a skill, where only a cooldown has a name.
    expect(souvenirs.spark_plug).toEqual({
      text: { en: 'Adds 0 range.' },
      augments: [{ key: 'relic_spark_plug_reach', stats: [
        { key: 'cooldown', skill: true, tiers: [null, null, '−5%', '−8%'] },
        { key: 'knockback', skill: true, unnamed: true, tiers: [null, null, null, '+20'] },
      ] }],
    });
    const unpublished = ['spark ru', 'spark es', 'spark_plug zh', 'spark_plug ru', 'spark_plug es'];
    expect(report).toEqual({
      rejected: unpublished.map(row => row + ': no text'), renumbered: [], reviewed: [], corrected: [], english: unpublished, stale: [],
    });
  });

  it('never ships a localized text it could not hold to the pinned English: reviewed, corrected, or English', () => {
    const short = '造成40点伤害，每12秒减速。';
    // A review and a correction are tied to the English template, not to the values a patch fills it with.
    const from = fingerprint(template);
    // Fails a check and nobody looked: that language reads the English text.
    const plain = build({ zh: published(short), ru: published('Наносит 40 урона, 25%, 12.', 'Deals 50 damage.') });
    expect(plain.souvenirs.spark.text).toEqual({ en: english });
    expect(plain.report.rejected).toEqual(['spark zh: lacks 25', 'spark ru: the wiki describes another patch', 'spark es: no text',
      'spark_plug zh: no text', 'spark_plug ru: no text', 'spark_plug es: no text']);
    expect(plain.report.english).toContain('spark zh');
    // A person read exactly this text against exactly this English.
    const seen = build({ zh: published(short) }, { reviewed: [{ key: 'spark', lang: 'zh', from, text: fingerprint(short) }] });
    expect(seen.souvenirs.spark.text.zh).toBe(short);
    expect(seen.report.reviewed).toEqual(['spark zh']);
    // The published text changed since: the review no longer covers it.
    const moved = build({ zh: published(short + '新的一句。') }, { reviewed: [{ key: 'spark', lang: 'zh', from, text: fingerprint(short) }] });
    expect(moved.souvenirs.spark.text.zh).toBeUndefined();
    expect(moved.report.stale).toEqual(['spark zh']);
    // A translation of the English template replaces the published one, is filled from the same values, and is
    // held to the same numbers.
    const fixed = '造成40点伤害，每12秒减速25%。\n\n仅限1级。';
    const written = '造成%bonus_damage%点伤害，每%AbilityCooldown%秒减速%slow_pct%%%。\n\n仅限1级。';
    const corrections = [{ key: 'spark', lang: 'zh', from, text: written }];
    const corrected = build({ zh: published(short) }, { corrections });
    expect(corrected.souvenirs.spark.text.zh).toBe(fixed);
    expect(corrected.report.corrected).toEqual(['spark zh']);
    expect(() => build({ zh: published(short) }, { corrections: [{ key: 'spark', lang: 'zh', from, text: short }] })).toThrow(/correction for spark zh lacks 25/);
    expect(() => build({ zh: published(short) }, { corrections: [{ key: 'spark', lang: 'zh', from, text: '造成%damage%点伤害' }] })).toThrow(/Review spark zh %damage%/);
    // The game changed the values and kept the sentence: the correction prints the new ones.
    const stronger = build({ zh: published(short) }, { relics: relics.replace('"bonus_damage" "40"', '"bonus_damage" "55"'), corrections });
    expect(stronger.souvenirs.spark.text).toEqual({ en: english.replace('40', '55'), zh: fixed.replace('40', '55') });
    expect(stronger.report.stale).toEqual([]);
    // The game changed the English text: neither applies any more, and the run says so.
    const old = build({ zh: published(short) }, { corrections: [{ key: 'spark', lang: 'zh', from: 'an older text', text: written }] });
    expect(old.souvenirs.spark.text.zh).toBeUndefined();
    expect(old.report.stale).toEqual(['spark zh']);
    // A correction for a text that now passes is reported too, so the list does not rot.
    expect(build({ zh: published(fixed) }, { corrections }).report.stale).toEqual(['spark zh']);
    expect(build({}, { rowLabels: { 'spark.slow_pct': { en: 'OLD LABEL', zh: '旧' } } }).report.stale).toEqual(['spark.slow_pct']);
  });

  it('gives a published translation the pinned values when the wiki is a patch away, and only when that is not a guess', () => {
    const zh = '造成40点伤害，每12秒减速25%。\n\n仅限1级。';
    // The same sentence with other values: every old number has one new one.
    expect(renumber(zh, 'Deals 40 damage and slows by 25% every 12 seconds.', 'Deals 55 damage and slows by 25% every 9.5 seconds.'))
      .toBe('造成55点伤害，每9.5秒减速25%。\n\n仅限1级。');
    // A decimal comma stays one, and a language that writes the values in another order is followed.
    expect(renumber('Cada 1,5 s inflige 40.', 'Deals 40 every 1.5 s.', 'Deals 55 every 2.5 s.')).toBe('Cada 2,5 s inflige 55.');
    expect(renumber('造成40点伤害。', 'Deals 40.', 'Deals 40.')).toBe('造成40点伤害。');
    // The English wording differs: another sentence, not another value.
    expect(renumber(zh, 'Deals 40 damage.', 'Deals 55 damage and more.')).toBeNull();
    // One old number became two: "level 1" stays and "every 1 s" moves, and nothing says which is which in Chinese.
    expect(renumber('1级可学，每1秒一次。', 'Learned at level 1, fires every 1 s.', 'Learned at level 1, fires every 0.75 s.')).toBeNull();
    // The translation does not print the changed number as often as the English: it is not known which it left out.
    expect(renumber('造成40点伤害，减速。', 'Deals 40 and slows by 40%.', 'Deals 55 and slows by 55%.')).toBeNull();
    expect(renumber('造成40点伤害，共40次，减速40%。', 'Deals 40 and slows by 40%.', 'Deals 55 and slows by 55%.')).toBeNull();

    const later = relics.replace('"bonus_damage" "40"', '"bonus_damage" "55"');
    const built = build({ zh: published(zh), ru: published('Наносит 40 урона и замедляет раз в 12 сек.') }, { relics: later });
    expect(built.souvenirs.spark.text).toEqual({ en: english.replace('40', '55'), zh: zh.replace('40', '55') });
    expect(built.report.renumbered).toEqual(['spark zh']);
    // Renumbered, the Russian text still lacks the slow: it fails the same check as before.
    expect(built.report.rejected).toContain('spark ru: lacks 25');
    // A review covers the published text at the pinned values only.
    const ru = 'Наносит 40 урона и замедляет раз в 12 сек.';
    const reviewed = [{ key: 'spark', lang: 'ru', from: fingerprint(template), text: fingerprint(ru) }];
    expect(build({ ru: published(ru) }, { reviewed }).souvenirs.spark.text.ru).toBe(ru);
    const moved = build({ ru: published(ru) }, { relics: later, reviewed });
    expect(moved.souvenirs.spark.text.ru).toBeUndefined();
    expect(moved.report.stale).toEqual(['spark ru']);
  });

  it('writes every correction as a template of the souvenir’s own values', () => {
    expect(CORRECTIONS.length).toBe(34);
    for (const { key, lang, text } of CORRECTIONS) {
      // No number of the game is typed into one: a value comes from the files, by name.
      const typed = (text.replace(/%\w+%/g, '').match(/\d+(?:[.,]\d+)?/g) ?? []).filter(n => !['1', '100'].includes(n));
      expect(typed, key + ' ' + lang).toEqual([]);
      expect(text, key + ' ' + lang).toMatch(/%\w+%/);
    }
  });

  it('stops at a souvenir the files lack and at an augment it cannot read', () => {
    expect(() => buildSouvenirs({ keys: ['spark', 'gone'], relics, affixes, strings, wiki: {} })).toThrow('Missing souvenir gone');
    const five = affixes.replace('"0 0 15 20"', '"0 0 15 20 25"');
    expect(() => buildSouvenirs({ keys: ['spark'], relics, affixes: five, strings, wiki: {} })).toThrow(/Review item_dark_carnival_affix_relic_spark_damage.bonus_damage/);
    const unknown = affixes.replace('"hidden" "0 0 1 2"', '"renamed" "0 0 1 2"');
    expect(() => buildSouvenirs({ keys: ['spark'], relics, affixes: unknown, strings, wiki: {} })).toThrow(/\.renamed/);
    const grows = affixes.replace('"burn_interval" "0 0 12 15"', '"burn_interval" "0 0 -12 15"');
    expect(() => buildSouvenirs({ keys: ['spark'], relics, affixes: grows, strings, wiki: {} })).toThrow(/sign of/);
  });

  it('reads a wiki data file per language and drops the English name the Spanish pages append', () => {
    const data = { souvenirs: [{
      id: 'item_dark_carnival_relic_spark', description_en: english, description_es: 'Inflige 40.\n\nEn inglés: Spark.',
      description_ru: 'Наносит 40.', stats: [{ key: 'bonus_damage', label: 'Урон', label_es: 'Daño', label_en: 'DAMAGE' }],
    }] };
    expect(publishedTexts(data, 'es').spark).toEqual({ text: 'Inflige 40.', english, rows: { bonus_damage: { label: 'Daño', english: 'DAMAGE' } } });
    expect(publishedTexts(data, 'ru').spark.rows.bonus_damage.label).toBe('Урон');
    expect(publishedTexts(data, 'zh').spark).toEqual({ text: null, english, rows: { bonus_damage: { label: null, english: 'DAMAGE' } } });
    expect(publishedTexts({}, 'zh')).toEqual({});
  });
});

describe('the souvenir table in the repository', () => {
  it('describes exactly the catalog’s souvenirs, at the catalog’s revision, in the generator’s own layout', () => {
    expect(tooltips.revision).toBe(catalog.revision);
    expect(Object.keys(table)).toEqual(Object.keys(catalog.souvenirs));
    expect(Object.keys(table)).toHaveLength(184);
    expect(serialize(tooltips.revision, table)).toBe(readFileSync(new URL('../../lib/data/midway/souvenirs.json', import.meta.url), 'utf8'));
  });

  it('has a text for every souvenir and a label for every row in all four languages', () => {
    for (const [key, record] of Object.entries(table)) {
      for (const lang of LANGS) {
        expect(record.text[lang]?.trim(), key + ' ' + lang).toBeTruthy();
        expect(record.text[lang], key + ' ' + lang).not.toMatch(/[<>]|%\w+%|\\n|En inglés/);
        for (const row of record.rows ?? []) expect(row[lang]?.trim(), key + '.' + row.key + ' ' + lang).toBeTruthy();
      }
      // A Chinese tooltip that still carries a Latin word was not translated.
      expect(record.text.zh, key).not.toMatch(/[A-Za-z]{3,}/);
      for (const row of record.rows ?? []) expect(row.value, key + '.' + row.key).toMatch(/^[+−-]?\d+(\.\d+)?%?( \/ [+−-]?\d+(\.\d+)?%?)*$/);
    }
  });

  it('prints in every language each of the souvenir’s own values that the English tooltip prints', () => {
    for (const [key, record] of Object.entries(table)) {
      const own = new Set((record.rows ?? []).flatMap(row => numbersOf(row.value)));
      const printed = numbersOf(record.text.en).filter(n => own.has(n));
      for (const lang of ['zh', 'ru', 'es']) {
        const there = numbersOf(record.text[lang]);
        expect(printed.filter(n => !there.includes(n)), key + ' ' + lang).toEqual([]);
      }
    }
  });

  it('gives every augment the same four rarities, and agrees with the augment table checked by hand', () => {
    const mine = new Map(Object.values(table).flatMap(record => (record.augments ?? []).map(a => [a.key, a] as const)));
    expect(mine.size).toBe(238);
    for (const [key, augment] of mine) {
      expect(augment.stats.length, key).toBeGreaterThan(0);
      for (const stat of augment.stats) {
        expect(stat.tiers, key).toHaveLength(4);
        expect(stat.tiers.some(Boolean), key).toBe(true);
        for (const tier of stat.tiers) if (tier !== null) expect(tier, key).toMatch(/^[+−]\d+(\.\d+)?%?$/);
      }
    }
    const known = Object.values(augments.options as Record<string, { key: string; values?: Array<string | null>; unread?: boolean }>)
      .filter(option => mine.has(option.key));
    const options = known.filter(option => option.values?.length);
    // An augment the game restructured carries no numbers in the hand table until it is read again
    // (scripts/midway-update.mjs): it is still one of the table's, and there is nothing of it to compare.
    expect(options.length + known.filter(option => option.unread && !option.values).length).toBeGreaterThanOrEqual(60);
    expect(options.length).toBeGreaterThan(0);
    for (const option of options) {
      const stats = mine.get(option.key)!.stats;
      const joined = [0, 1, 2, 3].map((i) => {
        const parts = stats.map(stat => stat.tiers[i]);
        return parts.every(part => part === null) ? null : parts.map(part => part ?? '0').join(' / ');
      });
      // The hand table writes seconds with their unit; the game's rows, and so this table, do not.
      expect(joined, option.key).toEqual(option.values!.map(value => value && value.replace(/(\d)s(?= |$)/g, '$1')));
    }
  });

  it('belongs to the souvenir each augment names, and to a souvenir some hero can be offered', () => {
    const pools = new Set(Object.values(catalog.roster).flatMap(hero => [...hero.opening, ...hero.flex]));
    for (const [key, record] of Object.entries(table)) {
      expect(pools.has(key), key).toBe(true);
      expect(record.augments?.length, key).toBeGreaterThan(0);
    }
    // Hand-verified targets of the augments the guide recommends: the same souvenir here.
    for (const option of Object.values(augments.options as Record<string, { key: string; targets: string[] }>)) {
      const owner = Object.entries(table).find(([, record]) => record.augments?.some(a => a.key === option.key))?.[0];
      if (owner && option.targets.length) expect(option.targets, option.key).toContain('s-' + owner);
    }
  });
});

describe('what the page and the coach read about a souvenir', () => {
  it('composes the localized record: text, rows, augments by row name, unlock and who is offered it', () => {
    const zh = souvenirFor('gatling_core', 'zh')!;
    expect(zh).toMatchObject({
      key: 'gatling_core', name: '加特林核心', text: '每次攻击时获得一层20攻击速度（最高为10层）。移动会移除所有层数。',
      active: false, cooldown: null, mana: null, early: null,
    });
    expect(zh.rows).toEqual([
      { key: 'attack_speed_per_stack', label: '每层叠加攻速加成', value: '20' },
      { key: 'max_stacks', label: '最大叠加层数', value: '10' },
    ]);
    expect(zh.augments).toEqual([
      { key: 'relic_gatling_core_attack_speed', unnamed: 0, stats: [{ key: 'attack_speed_per_stack', label: '每层叠加攻速加成', skill: false, tiers: [null, null, '+15', '+20'] }] },
      { key: 'relic_gatling_core_stacks', unnamed: 0, stats: [{ key: 'max_stacks', label: '最大叠加层数', skill: false, tiers: [null, null, '+7', '+10'] }] },
    ]);
    expect(zh.opening).toContain('狙击手');
    expect(souvenirFor('gatling_core', 'en')!.opening).toContain('Sniper');
    const scope = souvenirFor('training_scope', 'ru')!;
    expect(scope.early).toBe(choicesFor('sniper', 'ru').find(choice => choice.key === 'training_scope')!.early);
    expect(scope.opening).toEqual(['Sniper']);
    expect(scope.flex).toEqual([]);
    // A cooldown changed by an augment has no row of its own: no label, and `skill` says whose cooldown it is.
    expect(souvenirFor('attunement_core', 'en')!.augments[0].stats.at(-1)).toEqual({ key: 'cooldown', label: null, skill: true, tiers: [null, null, '−6%', '−9%'] });
  });

  it('lists each hero’s pools exactly as the catalog does, for every souvenir', () => {
    for (const hero of heroes) {
      for (const choice of choicesFor(hero.key, 'en')) {
        const record = souvenirFor(choice.key, 'en')!;
        expect(record[choice.opening ? 'opening' : 'flex'], hero.key + ' ' + choice.key).toContain(hero.en);
        expect(record.name).toBe(choice.name);
        expect(record.early ?? undefined).toBe(choice.early ?? undefined);
      }
    }
  });

  it('keeps what is not in the tables unknown: no record, no cooldown, no invented zero', () => {
    for (const key of ['not_a_souvenir', 'toString', '__proto__', '', undefined, 7]) expect(souvenirFor(key as string, 'zh')).toBeNull();
    const none = createSouvenirs(catalog, { revision: catalog.revision, souvenirs: {} } as never);
    expect(none.souvenirFor('gatling_core', 'zh')).toBeNull();
    expect(none.textFor('gatling_core', 'zh')).toBeNull();
    // A language without a text of its own reads the English one, never an empty string.
    const partial = createSouvenirs(catalog, { souvenirs: { gatling_core: { text: { en: 'Gains attack speed.' } } } } as never);
    expect(partial.souvenirFor('gatling_core', 'zh')).toMatchObject({ text: 'Gains attack speed.', rows: [], augments: [], cooldown: null, mana: null, active: false });
    const timed = Object.entries(table).filter(([, record]) => record.cooldown);
    expect(timed.length).toBeGreaterThan(20);
    for (const [key, record] of timed) expect(Number(souvenirFor(key, 'en')!.cooldown), key).toBe(Number(record.cooldown));
    expect(Object.keys(table).filter(key => souvenirFor(key, 'en')!.active)).toEqual(Object.keys(table).filter(key => table[key].active));
  });

  it('hides a row the game hides at zero unless an augment raises it', () => {
    const made = createSouvenirs(catalog, { souvenirs: { gatling_core: {
      text: { en: 'x' },
      rows: [{ key: 'a', value: '0', en: 'A' }, { key: 'b', value: '0%', en: 'B' }, { key: 'c', value: '5', en: 'C' }, { key: 'd', value: '0.5', en: 'D' }],
      augments: [{ key: 'relic_x', stats: [{ key: 'b', tiers: [null, null, '+5%', '+10%'] }, { key: 'zz', unnamed: true, tiers: [null, null, '+1', '+2'] }] }],
    } } } as never).souvenirFor('gatling_core', 'en')!;
    expect(made.rows.map(row => row.key)).toEqual(['b', 'c', 'd']);
    expect(made.augments).toEqual([{ key: 'relic_x', unnamed: 1, stats: [{ key: 'b', label: 'B', skill: false, tiers: [null, null, '+5%', '+10%'] }] }]);
    for (const key of Object.keys(table)) {
      const record = souvenirFor(key, 'zh')!;
      for (const augment of record.augments) {
        for (const stat of augment.stats) if (stat.key !== 'cooldown') expect(stat.label, key + ' ' + stat.key).toBeTruthy();
      }
    }
  });

  it('tells the coach what a souvenir does before how to play it, for every souvenir of the hero and no other', () => {
    for (const lang of LANGS) {
      const facts = evidenceFor(parseMidwayBody({ hero: 'sniper', mode: 'ask', lang, question: 'Which one?' }), null, null) as Record<string, { detail: string }>;
      const choices = choicesFor('sniper', lang);
      expect(Object.keys(facts).filter(key => key.startsWith('drop_')).sort()).toEqual(choices.map(choice => 'drop_' + choice.key).sort());
      for (const choice of choices) {
        const tooltip = table[choice.key].text[lang].replace(/\s*\n+\s*/g, ' ');
        const lines = facts['drop_' + choice.key].detail.split('\n');
        expect(lines.slice(-2), choice.key + ' ' + lang).toEqual([tooltip, plays[choice.key as keyof typeof plays][lang]]);
        expect(lines.length, choice.key).toBe(choice.early ? 3 : 2);
      }
    }
  });
});
