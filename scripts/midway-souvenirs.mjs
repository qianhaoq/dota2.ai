#!/usr/bin/env node
/**
 * What each souvenir of the event does: Valve's own tooltip with its numbers filled in, the numbered rows the game
 * shows under it, and what a souvenir augment adds to each number per rarity.
 *
 *   node scripts/midway-souvenirs.mjs            rewrite lib/data/midway/souvenirs.json
 *   node scripts/midway-souvenirs.mjs --check    compare it with upstream (needs network)
 *
 * English text and every number come from the game files at the revision catalog.json is pinned to, so this file and
 * the catalog always describe one snapshot. The game files in that repository carry English only. The Chinese,
 * Russian and Spanish tooltips are Valve's localized ones as Midway Wiki publishes them, and a wiki text is taken
 * only when it can be held to the pinned files:
 *   1. the wiki's English text for that souvenir equals the text built here (the wiki may be at a newer patch), and
 *   2. the localized text prints every value the English one does, as often, and no number the souvenir lacks
 *      (a translation can lag behind the English, or name the wrong value).
 * A text that fails a check is not shipped as it is. Either a person read it against the pinned English and found it
 * says the same (REVIEWED: Russian tooltips are rewritten more freely than check 2 can follow), or CORRECTIONS holds
 * a translation of the pinned English, itself held to check 2. Both are tied to the exact English text they were
 * read against and stop applying when the game changes it. With neither, readers of that language get the English
 * text. The run ends with a list of all three.
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, 'lib/data/midway/souvenirs.json');
export const RELIC = 'item_dark_carnival_relic_';
const AFFIX = 'item_dark_carnival_affix_';
export const LANGS = ['zh', 'ru', 'es'];
const RARITIES = 4; // common, uncommon, rare, legendary: the first four of combat.json's `rarity`.

/**
 * Valve KeyValues: `"key" "value"` pairs and `"key" { … }` blocks. A `//` inside a quoted value is not a comment.
 * @returns {Record<string, any>}
 */
export function parseKV(text) {
  const tokens = [...text.matchAll(/"((?:[^"\\]|\\.)*)"|\/\/[^\n]*|([{}])/g)]
    .filter(m => m[1] !== undefined || m[2]).map(m => m[2] ?? { text: m[1] });
  let i = 0;
  const block = (depth) => {
    const out = {};
    while (i < tokens.length) {
      const key = tokens[i++];
      if (key === '}') { if (!depth) throw Error('KeyValues: a block closed that was never opened'); return out; }
      const value = tokens[i++];
      if (typeof key !== 'object' || value === undefined || value === '}') throw Error('KeyValues: a key without a value');
      out[key.text] = value === '{' ? block(depth + 1) : value.text;
    }
    if (depth) throw Error('KeyValues: a block was left open');
    return out;
  };
  return block(0);
}

/** The game prints 0.10000 as 0.1. Anything that is not one plain number needs a person to look. */
export function number(raw, where) {
  if (typeof raw !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(raw.trim())) throw Error('Review ' + where + ': ' + JSON.stringify(raw) + ' is not one number');
  return String(Number(raw));
}

const lower = record => new Map(Object.entries(record ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
/** A value of a souvenir, by the name a tooltip uses for it: its AbilityValues first, then the item's own field
 *  (`%AbilityCooldown%`). An AbilityValues entry can be a block: the number is then under `value`, next to flags. */
function reader(def) {
  const values = lower(def.AbilityValues), fields = lower(def);
  return name => values.get(name.toLowerCase()) ?? fields.get(name.toLowerCase());
}
const plainValue = entry => entry && typeof entry === 'object' ? entry.value : entry;

const tidy = text => text.replace(/[ \t ]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** One souvenir's English tooltip with its numbers in place, and those numbers in the order it uses them. */
export function describe(template, def, key) {
  const read = reader(def);
  const values = [];
  const text = tidy(template
    .replace(/%(\w+)%/g, (_, name) => { values.push(number(plainValue(read(name)), key + ' %' + name + '%')); return values.at(-1); })
    .replace(/%%/g, '%').replace(/<br\s*\/?>/gi, '\n').replace(/\\n/g, '\n'));
  if (/[<>]|%\w+%/.test(text)) throw Error('Review the tooltip markup of ' + key + ': ' + text);
  return { text, values };
}

const sentence = text => text.charAt(0).toUpperCase() + text.slice(1);
/** A row label as the game files spell it: "%CONE DAMAGE:" is a percentage, "+ARMOR" is shown with its sign. */
export function label(raw) {
  const [, flags, body] = raw.match(/^([%+]*)\s*(.*?)\s*[:：]?\s*$/s);
  if (!body || /[%$]/.test(body)) throw Error('Review the row label ' + JSON.stringify(raw));
  return { percent: flags.includes('%'), signed: flags.includes('+'), text: body };
}
/** Game labels are upper case. Names the tooltip itself writes with a capital mid-sentence keep it. */
export function readable(text, tooltip) {
  if (text !== text.toUpperCase() || text === text.toLowerCase()) return text;
  const proper = new Set([...tooltip.matchAll(/(?<=[\p{Ll}\d,;:%)]\s)\p{Lu}[\p{L}'’-]*/gu)].map(m => m[0].toLowerCase()));
  return sentence(text.toLowerCase().replace(/[\p{L}'’-]+/gu, word => proper.has(word) ? sentence(word) : word));
}

/** Two spellings of one text: 0.10000 and 0.1, one space or two. */
const plain = text => tidy(text).replace(/\d+(?:\.\d+)?/g, n => String(Number(n)));
const numbersOf = text => (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map(n => String(Number(n.replace(',', '.'))));
/**
 * Check 2 of the header: null when the localized text can stand for the English one, else what is wrong. It has to
 * print each value the English tooltip prints, as often (a number the English text only spells out, like "level 1",
 * may be a word in another language), and may add only numbers the souvenir has.
 */
export function mismatch(values, localized, allowed) {
  const left = numbersOf(localized);
  for (const n of values.map(v => String(Math.abs(Number(v))))) {
    const at = left.indexOf(n);
    if (at < 0) return 'lacks ' + n;
    left.splice(at, 1);
  }
  const extra = left.find(n => !allowed.has(n));
  return extra === undefined ? null : 'adds ' + extra;
}

export const fingerprint = text => createHash('sha256').update(text).digest('hex').slice(0, 12);

/**
 * Published tooltips a person read against the pinned English and found to say the same, where a check cannot tell:
 * `from` is the fingerprint of that English text, `text` of the localized one.
 */
export const REVIEWED = [
  // The Russian says once that size, damage and rum are 20% of Ghostship's; the English says 20% three times.
  { key: 'tiny_boat', lang: 'ru', from: '6e9c9f9d8bce', text: '5c2d83a7c1db' },
  // "25% of the usual size, attack speed bonus and barrier": 25% once for the English text's two.
  { key: 'bronze_legion_emblem', lang: 'ru', from: '2e3c170513e6', text: 'a917bc5020df' },
  // "Targets: 1 + the number of secondary targets" for "each secondary target adds another meteor".
  { key: 'starcallers_sight', lang: 'ru', from: '1131ec6a9ed6', text: 'b43bace22559' },
  // The wiki's English already has the later sentence about Roshan. The Russian text does not, like the pinned files.
  { key: 'supernova', lang: 'ru', from: '03e4f98c7066', text: '7b7e3f894ad4' },
];

/**
 * Translations of the pinned English text where the published localized tooltip says less, or something else.
 * `from` is the fingerprint of the English text translated.
 */
export const CORRECTIONS = [
  // Published with the sentence a later patch added ("stays inactive when Roshan throws you backstage").
  { key: 'supernova', lang: 'zh', from: '03e4f98c7066', text: '阵亡时，化为一颗燃烧的恒星，每秒对附近的敌人造成40 + 100%自身力量值的魔法伤害。6秒后，恒星会爆炸，使附近的敌人眩晕1.5秒，并使你以满生命和魔法，还有已刷新的技能复活。恒星拥有8格生命。\n\n每回合只能触发一次。' },
  { key: 'supernova', lang: 'es', from: '03e4f98c7066', text: 'Al morir, te conviertes en un sol ardiente que inflige a los enemigos cercanos 40 + 100 % de tu Fuerza como daño mágico por segundo. Tras 6 s, el sol explota, aturde durante 1,5 s y te revive con toda la vida y todo el maná, reiniciando la recarga de las habilidades. El sol resiste 8 golpes.\n\nSolo puede activarse una vez por etapa.' },
  // Published with the invulnerability time (0.3 s) where the cooldown (15 s) belongs.
  { key: 'blade_dance', lang: 'zh', from: 'cb6eb8985fc6', text: '你的攻击有15%的几率造成致命一击。致命一击造成100% + 1% * 敏捷值的伤害。\n\n你的下一次攻击会触发迅风斩，持续2秒，提供50攻击速度。迅风斩期间的每次攻击都会造成致命一击。结束后0.3秒内无敌。\n冷却时间：15秒' },
  // Published without the damage multiplier (2x).
  { key: 'sawed_off_barrel', lang: 'zh', from: '5fecd102e6ae', text: '可以施放爆头，对前方600距离的锥形区域内的每个敌人发动狙击手的攻击。每个击中的敌人都必定受到爆头效果，伤害为2倍，减速为10倍，击退距离为该倍数的50%。\n\n冷却时间：8秒。魔法消耗：40。' },
  { key: 'sawed_off_barrel', lang: 'ru', from: '5fecd102e6ae', text: 'Способность Headshot можно применить, чтобы выстрелить во всех врагов в конусе перед собой. На всех жертв срабатывает эффект Headshot, урон которого умножается на 2, замедление — на 10, а отталкивание — на 50% от этого множителя.\n\nДальность действия: 600. Расход маны: 40. Перезарядка: 8 сек.' },
  { key: 'sawed_off_barrel', lang: 'es', from: '5fecd102e6ae', text: 'Disparo a la Cabeza se puede lanzar para realizar el ataque de Sniper a todos los enemigos en un cono de 600 de alcance frente a él. Cada enemigo alcanzado recibe un Disparo a la Cabeza garantizado con 2 veces el daño, 10 veces la ralentización y un 50 % de ese multiplicador como retroceso.\n\nTiempo de recarga: 8 s. Coste de maná: 40.' },
  // Published without the first sentence (Greater Bash heals for 50% of its damage).
  { key: 'heavy_dice', lang: 'zh', from: '55eb471a2e2c', text: '巨力重击会为裂魂人恢复相当于其所造成伤害50%的生命值。\n\n巨力重击结束时，有等同于60%巨力重击触发几率的几率再次重击同个单位。这个效果可以无限连锁。' },
  { key: 'heavy_dice', lang: 'ru', from: '55eb471a2e2c', text: 'Greater Bash восстанавливает владельцу здоровье в размере 50% от нанесённого им урона.\n\nПо окончании эффекта Greater Bash есть шанс, что он снова сработает на жертву. Этот шанс равен 60% от шанса оглушения у Greater Bash. Число повторных срабатываний не ограничено.' },
  { key: 'heavy_dice', lang: 'es', from: '55eb471a2e2c', text: 'Gran Golpetazo cura a Spirit Breaker un 50 % del daño que inflige.\n\nCuando termina Gran Golpetazo, tiene una probabilidad de volver a golpear a la misma unidad equivalente al 60 % de la probabilidad de golpe de Gran Golpetazo. Puede encadenarse indefinidamente.' },
  // Published without the movement speed (75) and the 25% better chance of random effects.
  { key: 'planeshifting_gauntlets', lang: 'zh', from: 'd7c4196cf307', text: '幽冥一击可在1级时学习，且最高等级+1。\n\n施放幽冥一击后，裂魂人会进入虚无状态，持续6秒并获得75攻击速度、75移动速度，随机触发效果的几率提高25%。虚无状态下他仍可以攻击。' },
  { key: 'planeshifting_gauntlets', lang: 'ru', from: 'd7c4196cf307', text: 'Способность Nether Strike можно изучить на первом уровне героя, а её максимальный уровень повышается на 1.\n\nПосле применения Nether Strike владелец получает бесплотный облик, +75 к скорости атаки, +75 к скорости передвижения и +25% к шансу срабатывания случайных эффектов. Длительность эффекта: 6 сек. Позволяет совершать атаки в бесплотном облике.' },
  { key: 'planeshifting_gauntlets', lang: 'es', from: 'd7c4196cf307', text: 'Puedes aprender Ataque Abisal en el nivel 1 y la habilidad gana +1 nivel máximo.\n\nTras lanzar Ataque Abisal, Spirit Breaker se vuelve etéreo durante 6 s y obtiene 75 de velocidad de ataque, 75 de velocidad de movimiento y un 25 % más de probabilidad de que se activen los efectos aleatorios. Puede seguir atacando mientras es etéreo.' },
];

/**
 * Row labels with no published translation: the game hides a row while its value is 0 (an augment can still raise
 * it, and the page then needs its name), and a row added by a later patch can still be in English everywhere.
 * `en` is the label these translate.
 */
export const ROW_LABELS = {
  'emberfall_gauntlets.bonus_burn_duration': { en: 'BONUS BURN DURATION', zh: '额外灼烧持续时间', ru: 'Доп. длительность горения', es: 'Duración adicional de la quemadura' },
  'total_rebuke.bonus_radius': { en: 'BONUS DISTANCE', zh: '额外距离', ru: 'Доп. расстояние', es: 'Distancia adicional' },
  'colosseum.bonus_duration': { en: 'BONUS ARENA DURATION', zh: '额外竞技场持续时间', ru: 'Доп. длительность арены', es: 'Duración adicional de la arena' },
  'trick_hatchets.radius_bonus_pct': { en: 'MELEE AXE ORBIT', zh: '近战飞斧环绕范围', ru: 'Орбита топоров ближнего боя', es: 'Órbita de las hachas cuerpo a cuerpo' },
  'claddish_cutlass.tidebringer_charges': { en: 'TIDEBRINGER CHARGES', zh: '潮汐使者能量点数', ru: 'Заряды Tidebringer', es: 'Cargas de Clamamareas' },
  'sawed_off_barrel.headshot_damage_multiplier': { en: 'DAMAGE MULTIPLIER', zh: '伤害倍数' },
  'heavy_dice.bash_lifesteal_pct': { en: 'BASH LIFESTEAL', zh: '重击吸血', ru: 'Вампиризм от Greater Bash', es: 'Robo de vida de Gran Golpetazo' },
  'planeshifting_gauntlets.bonus_move_speed': { en: 'MOVEMENT SPEED', zh: '移动速度' },
  'planeshifting_gauntlets.bonus_proc_chance_pct': { en: 'PROC CHANCE BONUS', zh: '触发几率加成', ru: 'Доп. шанс срабатывания', es: 'Probabilidad de activación adicional' },
};

/**
 * @param {{ keys: string[], relics: string, affixes: string, strings: string,
 *   wiki: Record<string, Record<string, { text: string | null, english: string | null, rows: Record<string, { label: string | null, english: string | null }> }>>,
 *   reviewed?: typeof REVIEWED, corrections?: typeof CORRECTIONS, rowLabels?: typeof ROW_LABELS }} input
 */
export function buildSouvenirs({ keys, relics, affixes, strings, wiki, reviewed = REVIEWED, corrections = CORRECTIONS, rowLabels = ROW_LABELS }) {
  const defs = parseKV(relics).DOTAAbilities ?? {};
  const words = new Map([...strings.matchAll(/"DOTA_Tooltip_ability_(\w+)"\s+"((?:[^"\\\n]|\\.)*)"/gi)].map(([, k, v]) => [k.toLowerCase(), v]));
  // A souvenir augment belongs to the souvenir whose values it changes. One that only changes the souvenir's skill is
  // named after its souvenir: take the longest souvenir key its name starts with.
  const byLength = [...keys].sort((a, b) => b.length - a.length);
  const augmentsOf = new Map();
  for (const [id, affix] of Object.entries(parseKV(affixes).DOTAAbilities ?? {})) {
    const changes = affix?.AbilityValues ?? {};
    const name = id.startsWith(AFFIX + 'relic_') ? id.slice((AFFIX + 'relic_').length) : '';
    const owner = Object.keys(changes).find(target => target.startsWith(RELIC) && keys.includes(target.slice(RELIC.length)))?.slice(RELIC.length)
      ?? byLength.find(key => name === key || name.startsWith(key + '_'));
    if (owner) augmentsOf.set(owner, [...augmentsOf.get(owner) ?? [], { id, changes }]);
  }
  /** @type {Record<string, { text: Record<string, string>, rows?: object[], augments?: object[], active?: true, cooldown?: string, mana?: string }>} */
  const souvenirs = {};
  /** @type {Record<'rejected' | 'reviewed' | 'corrected' | 'english' | 'stale', string[]>} */
  const report = { rejected: [], reviewed: [], corrected: [], english: [], stale: [] };
  const used = new Set();
  for (const key of keys) {
    const id = RELIC + key, def = defs[id], template = words.get(id + '_description');
    if (!def || !template) throw Error('Missing souvenir ' + key);
    const read = reader(def);
    const { text: en, values: printed } = describe(template, def, key);
    const from = fingerprint(en);
    // Every number a localized tooltip may state: the souvenir's values and the ones the English text spells out.
    const allowed = new Set(numbersOf(en));
    const valueKeys = Object.keys(def.AbilityValues ?? {});
    for (const name of [...valueKeys, 'AbilityCooldown', 'AbilityManaCost', 'AbilityCastRange']) {
      for (const n of String(plainValue(read(name)) ?? '').match(/\d+(?:\.\d+)?/g) ?? []) allowed.add(String(Number(n)));
    }
    const text = { en };
    for (const lang of LANGS) {
      const found = wiki[lang]?.[key];
      const published = found?.text ? tidy(found.text) : null;
      const why = !published ? 'no text'
        : plain(found.english ?? '') !== plain(en) ? 'the wiki describes another patch'
        : mismatch(printed, published, allowed);
      if (!why) { text[lang] = published; continue; }
      const mine = [...reviewed, ...corrections].filter(c => c.key === key && c.lang === lang);
      for (const c of mine) used.add(c);
      const seen = reviewed.find(c => mine.includes(c) && c.from === from && published && c.text === fingerprint(published));
      const fix = corrections.find(c => mine.includes(c) && c.from === from);
      report.rejected.push(key + ' ' + lang + ': ' + why);
      if (seen) {
        text[lang] = published;
        report.reviewed.push(key + ' ' + lang);
      } else if (fix) {
        const wrong = mismatch(printed, fix.text, allowed);
        if (wrong) throw Error('The correction for ' + key + ' ' + lang + ' ' + wrong);
        text[lang] = tidy(fix.text);
        report.corrected.push(key + ' ' + lang);
      } else {
        report.english.push(key + ' ' + lang);
        if (mine.length) report.stale.push(key + ' ' + lang);
      }
    }
    // The rows the game lists under a tooltip: a value shows there when the files give it a label. A value the game
    // works out as it goes (`dynamic_value`) has no number to print.
    const rows = [];
    for (const name of valueKeys) {
      const raw = words.get((id + '_' + name).toLowerCase());
      const entry = read(name);
      if (raw == null || (typeof entry === 'object' && entry.dynamic_value)) continue;
      const { percent, signed, text: title } = label(raw);
      // One number, or one per level of the skill the souvenir changes ("10 11 12").
      const value = String(plainValue(entry) ?? '').trim().split(/\s+/)
        .map(n => (signed && Number(n) > 0 ? '+' : '') + number(n, key + '.' + name) + (percent ? '%' : '')).join(' / ');
      const row = { key: name, value, en: readable(title, en) };
      const own = rowLabels[key + '.' + name];
      if (own && own.en !== title.toUpperCase()) report.stale.push(key + '.' + name);
      for (const lang of LANGS) {
        const local = wiki[lang]?.[key]?.rows?.[name];
        const same = local?.label && local.english && label(local.english).text.toUpperCase() === title.toUpperCase();
        const translated = same && label(local.label).text.toUpperCase() !== title.toUpperCase() ? label(local.label).text : null;
        if (translated) row[lang] = readable(translated, text[lang] ?? '');
        else if (own?.en === title.toUpperCase() && own[lang]) row[lang] = own[lang];
      }
      rows.push(row);
    }
    // What a souvenir augment adds, per rarity. A value flagged `affix_percent_reduction`, and a cooldown, shrink by
    // that percentage; any other value has the number added to it. An augment can also change the skill the
    // souvenir is about: only a cooldown has a name there.
    const augments = [];
    for (const { id: affix, changes } of augmentsOf.get(key) ?? []) {
      const stats = [];
      for (const [target, list] of Object.entries(changes)) {
        const own = target === id;
        for (const [name, raw] of Object.entries(typeof list === 'object' ? list : {})) {
          const steps = String(raw).trim().split(/\s+/).map(n => Number(number(n, affix + '.' + name)));
          const entry = own ? read(name) : null;
          if (steps.length !== RARITIES || (own && entry == null)) throw Error('Review ' + affix + '.' + name);
          const row = own ? rows.find(r => r.key.toLowerCase() === name.toLowerCase()) : null;
          const cooldown = name.toLowerCase() === 'abilitycooldown';
          const shrinks = cooldown || (entry && typeof entry === 'object' && Number(entry.affix_percent_reduction) === 1);
          if (shrinks && steps.some(n => n < 0)) throw Error('Review the sign of ' + affix + '.' + name);
          const show = n => shrinks ? '−' + n + '%' : (n > 0 ? '+' : '−') + Math.abs(n) + (row?.value.endsWith('%') ? '%' : '');
          stats.push({
            key: cooldown ? 'cooldown' : row?.key ?? name, ...(own ? {} : { skill: true }),
            ...(row || cooldown ? {} : { unnamed: true }), tiers: steps.map(n => n ? show(n) : null),
          });
        }
      }
      if (stats.length) augments.push({ key: affix.slice(AFFIX.length), stats });
    }
    const optional = (field) => {
      const raw = plainValue(read(field));
      return raw != null && Number(raw) ? number(raw, key + '.' + field) : null;
    };
    const cooldown = optional('AbilityCooldown'), mana = optional('AbilityManaCost');
    souvenirs[key] = {
      text, ...(rows.length ? { rows } : {}), ...(augments.length ? { augments } : {}),
      ...(def.RelicActivatable === '1' ? { active: true } : {}), ...(cooldown ? { cooldown } : {}), ...(mana ? { mana } : {}),
    };
  }
  for (const c of [...reviewed, ...corrections]) if (!used.has(c)) report.stale.push(c.key + ' ' + c.lang);
  return { souvenirs, report };
}

/** One souvenir per line, like catalog.json: a patch then changes the lines of the souvenirs it changed. */
export const serialize = (revision, souvenirs) => '{\n  "revision": ' + JSON.stringify(revision) + ',\n  "souvenirs": {\n'
  + Object.entries(souvenirs).map(([key, row]) => '    ' + JSON.stringify(key) + ': ' + JSON.stringify(row)).join(',\n') + '\n  }\n}\n';

/** What a wiki data file says about each souvenir, in the shape buildSouvenirs reads. */
export function publishedTexts(data, lang) {
  const field = lang === 'ru' ? 'label' : 'label_' + lang;
  return Object.fromEntries((data.souvenirs ?? []).map((s) => [String(s.id).slice(RELIC.length), {
    // The wiki's Spanish pages end every tooltip with the English name.
    text: s['description_' + lang]?.replace(/\n\nEn inglés: [^\n]+$/, '') ?? null,
    english: s.description_en ?? null,
    rows: Object.fromEntries((s.stats ?? []).map(r => [r.key, { label: r[field] ?? null, english: r.label_en ?? null }])),
  }]));
}

async function download(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw Error(url + ' ' + response.status);
  return response.text();
}

/** The wiki ships one data file per language, named by its content. Its page says which. */
async function published(lang) {
  const page = await download('https://midwaywiki.com/' + lang + '/souvenirs');
  const url = page.match(/https:\/\/[\w.-]+\/assets\/data-[\w-]+\.json/)?.[0];
  if (!url) throw Error('The wiki page for ' + lang + ' no longer names its data file');
  return publishedTexts(JSON.parse(await download(url)), lang);
}

async function main() {
  const catalog = JSON.parse(await readFile(resolve(root, 'lib/data/midway/catalog.json'), 'utf8'));
  const source = 'https://raw.githubusercontent.com/SteamTracking/GameTracking-Dota2/' + catalog.revision + '/game/dota_addons/dark_carnival/';
  const [strings, relics, affixes, ...pages] = await Promise.all([
    download(source + 'resource/addon_english.txt'),
    download(source + 'scripts/npc/npc_items_relics.txt'),
    download(source + 'scripts/npc/npc_items_souvenir_affixes.txt'),
    ...LANGS.map(published),
  ]);
  const wiki = Object.fromEntries(LANGS.map((lang, i) => [lang, pages[i]]));
  const { souvenirs, report } = buildSouvenirs({ keys: Object.keys(catalog.souvenirs), relics, affixes, strings, wiki });
  const text = serialize(catalog.revision, souvenirs);
  if (process.argv.includes('--check')) {
    if (text !== await readFile(output, 'utf8')) throw Error('Run node scripts/midway-souvenirs.mjs');
  } else await writeFile(output, text);
  console.log('Midway souvenirs', catalog.revision.slice(0, 10), Object.keys(souvenirs).length, 'tooltips,',
    Object.values(souvenirs).reduce((n, s) => n + (s.rows?.length ?? 0), 0), 'rows,',
    Object.values(souvenirs).reduce((n, s) => n + (s.augments?.length ?? 0), 0), 'augments');
  for (const [name, list] of Object.entries(report)) if (list.length) console.log(' ', name + ':', list.join('; '));
  if (report.stale.length) throw Error('These no longer apply, read them again: ' + report.stale.join(', '));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
