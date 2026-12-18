#!/usr/bin/env node
/**
 * What each souvenir of the event does: Valve's own tooltip with its numbers filled in, the numbered rows the game
 * shows under it, and what a souvenir augment adds to each number per rarity.
 *
 *   node scripts/midway-souvenirs.mjs            rewrite lib/data/midway/souvenirs.json
 *   node scripts/midway-souvenirs.mjs --check    compare it with upstream (needs network)
 *   node scripts/midway-souvenirs.mjs --report <file>   also write the run's lists (below) as JSON
 *
 * English text and every number come from the game files at the revision catalog.json is pinned to, so this file and
 * the catalog always describe one snapshot. The game files in that repository carry English only. The Chinese,
 * Russian and Spanish tooltips are Valve's localized ones as Midway Wiki publishes them, and a wiki text is taken
 * only when it can be held to the pinned files:
 *   1. the wiki's English text for that souvenir is the sentence built here. The wiki can be a patch behind or
 *      ahead: when only numbers differ, the localized text gets the pinned values where the old ones stand
 *      (`renumber`, which gives up as soon as one old number could mean two things), and
 *   2. the localized text then prints every value the English one does, as often, and no number the souvenir lacks
 *      (a translation can lag behind the English, or name the wrong value).
 * A text that fails a check is not shipped as it is. Either a person read it against the pinned English and found it
 * says the same (REVIEWED: Russian tooltips are rewritten more freely than check 2 can follow), or CORRECTIONS holds
 * a translation of the English template, written with the game's own placeholders so that a later change of values
 * fills in by itself, and held to check 2. Both are tied to the exact English template they were read against and
 * stop applying when the game rewords it. With neither, readers of that language get the English text. The run
 * ends with a list of each.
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
export const numbersOf = text => (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map(n => String(Number(n.replace(',', '.'))));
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

/**
 * The same sentence at another patch: the localized text with the pinned values where the other patch's stand.
 * Null when the English wording differs, when one old number became two different ones (which is which in the
 * translation would be a guess), or when the translation does not print a changed number as often as the English.
 */
export function renumber(localized, before, after) {
  const mask = text => text.replace(/\d+(?:\.\d+)?/g, '#');
  if (mask(before) !== mask(after)) return null;
  const from = numbersOf(before), to = numbersOf(after);
  const next = new Map();
  for (const [i, n] of from.entries()) {
    if (next.has(n) && next.get(n) !== to[i]) return null;
    next.set(n, to[i]);
  }
  const count = (list, n) => list.filter(x => x === n).length;
  const printed = numbersOf(localized);
  for (const [n, m] of next) if (n !== m && count(printed, n) !== count(from, n)) return null;
  return localized.replace(/\d+(?:[.,]\d+)?/g, (raw) => {
    const n = String(Number(raw.replace(',', '.'))), m = next.get(n);
    return m === undefined || m === n ? raw : raw.includes(',') ? m.replace('.', ',') : m;
  });
}
export const fingerprint = text => createHash('sha256').update(text).digest('hex').slice(0, 12);

/**
 * Published tooltips a person read against the pinned English and found to say the same, where a check cannot tell:
 * `from` is the fingerprint of the English template, `text` of the localized text as published. The wiki has to be
 * at the pinned values for one to apply.
 */
export const REVIEWED = [
  // The Russian says once that size, damage and rum are 20% of Ghostship's; the English says 20% three times.
  { key: 'tiny_boat', lang: 'ru', from: 'ece10737e062', text: '5c2d83a7c1db' },
  // "25% of the usual size, attack speed bonus and barrier": 25% once for the English text's two.
  { key: 'bronze_legion_emblem', lang: 'ru', from: 'ae6284df4b3a', text: 'a917bc5020df' },
  // "Targets: 1 + the number of secondary targets" for "each secondary target adds another meteor".
  { key: 'starcallers_sight', lang: 'ru', from: '70b41f6715b7', text: 'b43bace22559' },
];

/**
 * Translations of the English template where the published localized tooltip says less, something else, or still
 * the wording of an earlier patch. Written like the game's own templates: %name% is one of the souvenir's values,
 * %% a percent sign. `from` is the fingerprint of the English template translated.
 */
export const CORRECTIONS = [
  // Published with a sentence the game files do not have ("stays inactive when Roshan throws you backstage").
  { key: 'supernova', lang: 'zh', from: '5e43b8924f5f', text: '阵亡时，化为一颗燃烧的恒星，每秒对附近的敌人造成%burn_damage_per_second% + %str_damage_pct%%%自身力量值的魔法伤害。%egg_duration%秒后，恒星会爆炸，使附近的敌人眩晕%stun_duration%秒，并使你以满生命和魔法，还有已刷新的技能复活。恒星拥有%egg_attacks%格生命。\n\n每回合只能触发一次。' },
  // The published Russian text itself, as a template: the wiki's English has the extra sentence, the Russian does not.
  { key: 'supernova', lang: 'ru', from: '5e43b8924f5f', text: 'При смерти владелец превращается в обжигающее солнце, которое ежесекундно наносит врагам в радиусе %radius% магический урон, равный %burn_damage_per_second% + %str_damage_pct%%% от силы владельца. Спустя %egg_duration% сек. солнце взрывается, оглушая врагов в области действия на %stun_duration% сек. и воскрешая владельца со сброшенной перезарядкой всех способностей и полным запасом здоровья и маны. Солнце имеет сегменты здоровья и срабатывает не чаще, чем один раз за зал.\n\nСегменты здоровья: %egg_attacks%.' },
  { key: 'supernova', lang: 'es', from: '5e43b8924f5f', text: 'Al morir, te conviertes en un sol ardiente que inflige a los enemigos cercanos %burn_damage_per_second% + %str_damage_pct% %% de tu Fuerza como daño mágico por segundo. Tras %egg_duration% s, el sol explota, aturde durante %stun_duration% s y te revive con toda la vida y todo el maná, reiniciando la recarga de las habilidades. El sol resiste %egg_attacks% golpes.\n\nSolo puede activarse una vez por etapa.' },
  // Published with the invulnerability time where the cooldown belongs.
  { key: 'blade_dance', lang: 'zh', from: '0aee0c7d3cc8', text: '你的攻击有%crit_chance%%%的几率造成致命一击。致命一击造成100%% + %agility_crit_multiplier%%% * 敏捷值的伤害。\n\n你的下一次攻击会触发迅风斩，持续%swiftslash_duration%秒，提供%swiftslash_attack_speed%攻击速度。迅风斩期间的每次攻击都会造成致命一击。结束后%post_swiftslash_invulnerability_duration%秒内无敌。\n冷却时间：%AbilityCooldown%秒' },
  // Published without the damage multiplier.
  { key: 'sawed_off_barrel', lang: 'zh', from: '95f58b1932b3', text: '可以施放爆头，对前方%distance%距离的锥形区域内的每个敌人发动狙击手的攻击。每个击中的敌人都必定受到爆头效果，伤害为%headshot_damage_multiplier%倍，减速为%headshot_multiplier%倍，击退距离为该倍数的%knockback_pct%%%。\n\n冷却时间：%cooldown%秒。魔法消耗：%mana_cost%。' },
  { key: 'sawed_off_barrel', lang: 'ru', from: '95f58b1932b3', text: 'Способность Headshot можно применить, чтобы выстрелить во всех врагов в конусе перед собой. На всех жертв срабатывает эффект Headshot, урон которого умножается на %headshot_damage_multiplier%, замедление — на %headshot_multiplier%, а отталкивание — на %knockback_pct%%% от этого множителя.\n\nДальность действия: %distance%. Расход маны: %mana_cost%. Перезарядка: %cooldown% сек.' },
  { key: 'sawed_off_barrel', lang: 'es', from: '95f58b1932b3', text: 'Disparo a la Cabeza se puede lanzar para realizar el ataque de Sniper a todos los enemigos en un cono de %distance% de alcance frente a él. Cada enemigo alcanzado recibe un Disparo a la Cabeza garantizado con %headshot_damage_multiplier% veces el daño, %headshot_multiplier% veces la ralentización y un %knockback_pct% %% de ese multiplicador como retroceso.\n\nTiempo de recarga: %cooldown% s. Coste de maná: %mana_cost%.' },
  // Published without the first sentence (Greater Bash heals for a share of its damage).
  { key: 'heavy_dice', lang: 'zh', from: '4a8d232b27f8', text: '巨力重击会为裂魂人恢复相当于其所造成伤害%bash_lifesteal_pct%%%的生命值。\n\n巨力重击结束时，有等同于%rebash_chance_pct%%%巨力重击触发几率的几率再次重击同个单位。这个效果可以无限连锁。' },
  { key: 'heavy_dice', lang: 'ru', from: '4a8d232b27f8', text: 'Greater Bash восстанавливает владельцу здоровье в размере %bash_lifesteal_pct%%% от нанесённого им урона.\n\nПо окончании эффекта Greater Bash есть шанс, что он снова сработает на жертву. Этот шанс равен %rebash_chance_pct%%% от шанса оглушения у Greater Bash. Число повторных срабатываний не ограничено.' },
  { key: 'heavy_dice', lang: 'es', from: '4a8d232b27f8', text: 'Gran Golpetazo cura a Spirit Breaker un %bash_lifesteal_pct% %% del daño que inflige.\n\nCuando termina Gran Golpetazo, tiene una probabilidad de volver a golpear a la misma unidad equivalente al %rebash_chance_pct% %% de la probabilidad de golpe de Gran Golpetazo. Puede encadenarse indefinidamente.' },
  // Published without the movement speed and the better chance of random effects.
  { key: 'planeshifting_gauntlets', lang: 'zh', from: '4c41b8953eb0', text: '幽冥一击可在1级时学习，且最高等级+1。\n\n施放幽冥一击后，裂魂人会进入虚无状态，持续%ethereal_duration%秒并获得%bonus_attack_speed%攻击速度、%bonus_move_speed%移动速度，随机触发效果的几率提高%bonus_proc_chance_pct%%%。虚无状态下他仍可以攻击。' },
  { key: 'planeshifting_gauntlets', lang: 'ru', from: '4c41b8953eb0', text: 'Способность Nether Strike можно изучить на первом уровне героя, а её максимальный уровень повышается на 1.\n\nПосле применения Nether Strike владелец получает бесплотный облик, +%bonus_attack_speed% к скорости атаки, +%bonus_move_speed% к скорости передвижения и +%bonus_proc_chance_pct%%% к шансу срабатывания случайных эффектов. Длительность эффекта: %ethereal_duration% сек. Позволяет совершать атаки в бесплотном облике.' },
  { key: 'planeshifting_gauntlets', lang: 'es', from: '4c41b8953eb0', text: 'Puedes aprender Ataque Abisal en el nivel 1 y la habilidad gana +1 nivel máximo.\n\nTras lanzar Ataque Abisal, Spirit Breaker se vuelve etéreo durante %ethereal_duration% s y obtiene %bonus_attack_speed% de velocidad de ataque, %bonus_move_speed% de velocidad de movimiento y un %bonus_proc_chance_pct% %% más de probabilidad de que se activen los efectos aleatorios. Puede seguir atacando mientras es etéreo.' },
  // Published at the earlier values, where the interval was 1.0 like the level and the "+1": which 1 changed is not
  // something `renumber` may guess. The published texts, with the game's placeholders where the two values stand.
  { key: 'autocannon', lang: 'zh', from: '883cc1c89d54', text: '蜥蜴绝吻可在1级时学习，且最高等级+1。\n\n蜥蜴绝吻激活时，电炎绝手每%AbilityCooldown%秒会用电光石火轰击%radius%内范围最近的敌人。' },
  { key: 'autocannon', lang: 'ru', from: '883cc1c89d54', text: 'Способность Mortimer Kisses можно изучить на первом уровне героя, а её максимальный уровень повышается на 1.\n\nВо время применения способности герой каждые %AbilityCooldown% сек. выстреливает в ближайших врагов в радиусе %radius% способностью Scatterblast.' },
  { key: 'autocannon', lang: 'es', from: '883cc1c89d54', text: 'Puedes aprender Besos de Mortimer en el nivel 1 y la habilidad gana +1 nivel máximo.\n\nMientras Besos de Mortimer está activa, Snapfire dispara Ráfaga de Dispersión al enemigo más cercano en un alcance de %radius% cada %AbilityCooldown% s.' },
  // Reworded by the game on 2026-12-17, published in the earlier wording. Each keeps the published terms.
  // Slom Whistle: the raptors now dive "every N s".
  { key: 'wild_raptors', lang: 'zh', from: 'a5113b956839', text: '获得%hawk_count%只环绕你飞行的猛禽，它们每%hawk_base_attack_interval%秒俯冲攻击附近的敌人，造成%dive_damage% + %dive_damage_strength_pct%%%自身力量值的伤害，并将其缠绕%dive_root_duration%秒。' },
  { key: 'wild_raptors', lang: 'ru', from: 'a5113b956839', text: 'Над владельцем кружат хищные птицы, которые раз в %hawk_base_attack_interval% сек. пикируют на ближайших врагов, накладывая на них %dive_root_duration% сек. оцепенения и нанося им урон, равный %dive_damage% + %dive_damage_strength_pct%%% от силы владельца. Число птиц: %hawk_count%.' },
  { key: 'wild_raptors', lang: 'es', from: 'a5113b956839', text: 'Obtienes %hawk_count% rapaces que giran a tu alrededor y cada %hawk_base_attack_interval% s se abalanzan sobre los enemigos cercanos para infligirles %dive_damage% más un %dive_damage_strength_pct% %% de tu fuerza como daño, inmovilizándolos durante %dive_root_duration% s.' },
  // Miniature Igloo: "can target allies" (no longer Crystal Maiden herself), and no longer says it does not root.
  { key: 'miniature_igloo', lang: 'zh', from: '7aa502f78fe6', text: '冰封禁制的持续时间延长%bonus_duration%秒，并且能以友军为目标。对友方的冰封禁制会治疗相当于其伤害%heal_pct%%%的生命值，攻击目标的敌人会受到冰封禁制的作用，持续时间为%counter_duration_pct%%%。' },
  { key: 'miniature_igloo', lang: 'ru', from: '7aa502f78fe6', text: 'Способность Frostbite действует на %bonus_duration% сек. дольше. Её можно применить на союзника, чтобы излечить здоровье в размере %heal_pct%%% от урона способности. Она срабатывает на атакующих союзную цель врагов с уменьшенной до %counter_duration_pct%%% длительностью.' },
  { key: 'miniature_igloo', lang: 'es', from: '7aa502f78fe6', text: 'Congelación dura %bonus_duration% s más y puede tener como objetivo a aliados, en cuyo caso cura un %heal_pct% %% de su daño y congela a los enemigos que ataquen al objetivo durante un %counter_duration_pct% %% de su duración.' },
  // Squirrel Scope: Sharpshooter costs less mana, and the cap counts Captains per stage.
  { key: 'squirrel_scope', lang: 'zh', from: '2b41e1b6116a', text: '一箭穿心可在1级时学习，最高等级+1，且魔法消耗降低%manacost_reduction_pct%%%。\n\n使用一箭穿心击杀敌方队长会刷新其冷却时间，并永久获得%spell_amp_per_captain%%%技能增强，每关最多计入%max_captains_per_round%个队长。' },
  { key: 'squirrel_scope', lang: 'ru', from: '2b41e1b6116a', text: 'Способность Sharpshooter можно изучить на первом уровне героя, её максимальный уровень повышается на 1, а расход маны снижается на %manacost_reduction_pct%%%.\n\nУбив этой способностью капитана, владелец сбросит её перезарядку и навсегда получит +%spell_amp_per_captain%%% к урону от заклинаний (но не больше, чем за %max_captains_per_round% капитанов за зал).' },
  { key: 'squirrel_scope', lang: 'es', from: '2b41e1b6116a', text: 'Puedes aprender Tirador Certero en el nivel 1, la habilidad gana +1 nivel máximo y cuesta un %manacost_reduction_pct% %% menos de maná.\n\nAl matar a un capitán enemigo con Tirador Certero, se restablece su tiempo de recarga y consigues permanentemente un %spell_amp_per_captain% %% de amplificación de hechizos, hasta un máximo de %max_captains_per_round% capitanes por fase.' },
  // Deadeye Flintlocks: the tooltip now states the cooldown.
  { key: 'deadeye_flintlocks', lang: 'zh', from: 'f19f69ee0e92', text: '神枪在手触发时，被击中的目标会发射一次弹无虚发，伤害为正常伤害的%bounce_strength_pct%%%。\n冷却时间：%AbilityCooldown%秒' },
  { key: 'deadeye_flintlocks', lang: 'ru', from: 'f19f69ee0e92', text: 'При срабатывании способности Gunslinger от жертв атаки отлетают рикошеты от Dead Shot, наносящие %bounce_strength_pct%%% от урона способности.\nПерезарядка: %AbilityCooldown% сек.' },
  { key: 'deadeye_flintlocks', lang: 'es', from: 'f19f69ee0e92', text: 'Cuando se activa Pistolera, los objetivos alcanzados realizan un Disparo Mortal con un %bounce_strength_pct% %% del daño de dicha habilidad.\nTiempo de recarga: %AbilityCooldown% s.' },
  // Sugarsnaps: the cookie's impact damage grows with Snapfire's Strength.
  { key: 'sugarsnaps', lang: 'zh', from: 'ba01cf8c1a64', text: '龙炎饼干的撞击伤害提高，提高量为电炎绝手力量值的%strength_pct%%%，并且会治疗其目标，治疗量等同于饼干的撞击伤害。落地后，目标获得%bonus_movement_speed%%%移动速度，持续%duration%秒。' },
  { key: 'sugarsnaps', lang: 'ru', from: 'ba01cf8c1a64', text: 'Урон от приземления Firesnap Cookie увеличивается на %strength_pct%%% от силы владельца. Способность восстанавливает цели здоровье, равное урону от приземления, и увеличивает её скорость передвижения на %bonus_movement_speed%%%. Длительность ускорения: %duration% сек.' },
  { key: 'sugarsnaps', lang: 'es', from: 'ba01cf8c1a64', text: 'El daño por impacto de Galleta Fogosa aumenta un %strength_pct% %% de la Fuerza de Snapfire, y la galleta cura a su objetivo por su daño por impacto. Al aterrizar, el objetivo obtiene un %bonus_movement_speed% %% de velocidad de movimiento durante %duration% s.' },
  // Berserker's Kit: the axes also attack once, and the tooltip no longer names Maim and Ensnare.
  { key: 'berserkers_kit', lang: 'zh', from: '518403185f93', text: '旋风飞斧会对每个命中的敌人立即发动一次攻击，造成%rage_effect_pct%%%的伤害，并且总是会施加狂战士之怒的效果，伤害和持续时间为正常的%rage_effect_pct%%%。' },
  { key: 'berserkers_kit', lang: 'ru', from: '518403185f93', text: 'Топоры обеих способностей Whirling Axes мгновенно атакуют каждого задетого врага с уроном %rage_effect_pct%%% и всегда накладывают эффекты от Berserker\'s Rage. Такие эффекты имеют %rage_effect_pct%%% от обычных урона и длительности.' },
  { key: 'berserkers_kit', lang: 'es', from: '518403185f93', text: 'Hachas Giratorias realizan un ataque instantáneo con un %rage_effect_pct% %% del daño contra cada enemigo alcanzado y siempre aplican los efectos de Furia del Berserker, con un %rage_effect_pct% %% de su daño y duración normales.' },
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
  // Rows the game added or renamed on 2026-12-17.
  'squirrel_scope.max_captains_per_round': { en: 'MAX CAPTAINS PER STAGE', zh: '每关队长数上限', ru: 'Максимум капитанов за зал', es: 'Máximo de capitanes por fase' },
  'squirrel_scope.manacost_reduction_pct': { en: 'SHARPSHOOTER MANA COST REDUCTION', zh: '一箭穿心魔法消耗降低', ru: 'Снижение расхода маны Sharpshooter', es: 'Reducción del coste de maná de Tirador Certero' },
  'sugarsnaps.strength_pct': { en: 'STRENGTH AS DAMAGE', zh: '力量转化为伤害', ru: 'Урон от силы', es: 'Fuerza como daño' },
  'berserkers_kit.rage_effect_pct': { en: 'ATTACK AND MAIM/ENSNARE EFFECT', zh: '攻击与残废/诱捕效果', ru: 'Мощь атаки и травмы/оцепенения', es: 'Efecto de ataque y Mutilación/Atrapar' },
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
  /** @type {Record<'rejected' | 'renumbered' | 'reviewed' | 'corrected' | 'english' | 'stale', string[]>} */
  const report = { rejected: [], renumbered: [], reviewed: [], corrected: [], english: [], stale: [] };
  const used = new Set();
  for (const key of keys) {
    const id = RELIC + key, def = defs[id], template = words.get(id + '_description');
    if (!def || !template) throw Error('Missing souvenir ' + key);
    const read = reader(def);
    const { text: en, values: printed } = describe(template, def, key);
    const from = fingerprint(template);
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
      const current = published && plain(found.english ?? '') === plain(en);
      const candidate = !published || current ? published : renumber(published, plain(found.english ?? ''), plain(en));
      const why = !published ? 'no text' : !candidate ? 'the wiki describes another patch' : mismatch(printed, candidate, allowed);
      if (!why) {
        text[lang] = candidate;
        if (!current) report.renumbered.push(key + ' ' + lang);
        continue;
      }
      const mine = [...reviewed, ...corrections].filter(c => c.key === key && c.lang === lang);
      for (const c of mine) used.add(c);
      const seen = reviewed.find(c => mine.includes(c) && c.from === from && current && c.text === fingerprint(published));
      const fix = corrections.find(c => mine.includes(c) && c.from === from);
      report.rejected.push(key + ' ' + lang + ': ' + why);
      if (seen) {
        text[lang] = published;
        report.reviewed.push(key + ' ' + lang);
      } else if (fix) {
        const filled = describe(fix.text, def, key + ' ' + lang).text;
        const wrong = mismatch(printed, filled, allowed);
        if (wrong) throw Error('The correction for ' + key + ' ' + lang + ' ' + wrong);
        text[lang] = filled;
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
  // For midway-update.mjs: the lists themselves, before the run can fail on them.
  const listed = process.argv.includes('--report') ? process.argv[process.argv.indexOf('--report') + 1] : null;
  if (listed) await writeFile(listed, JSON.stringify(report) + '\n');
  if (report.stale.length) throw Error('These no longer apply, read them again: ' + report.stale.join(', '));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
