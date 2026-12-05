import { readFileSync } from 'node:fs';
/**
 * Deterministic probes of the coach chat: questions about one game whose answer the replay settles, asked to the
 * chat agent and graded against what the tools return (layer D of docs/GAME_UNDERSTANDING.md).
 *
 * Each probe carries its question, the tool call its answer comes from, and what a right answer must contain:
 * hero names, a clock, numbers or a place. The grade is mechanical (does the answer say it), so it measures
 * whether the agent reads the tools right, not whether its coaching is good: that is the expert labels' job.
 *
 * A probe is built only when the tools give a definite answer. A fact the tools leave unknown (a hero with no
 * position sample, no Aegis pickup) gives no probe, never one whose answer is "no".
 */
import { reviewToolkit } from './deepReview.js';
import { kbInteract, kbRule } from '../data/kb/query.js';

/** The replay probe kinds, in the order they are built by default. */
export const PROBE_KINDS = ['deaths_before_10', 'most_avoidable_death', 'not_in_lost_fight', 'heroes_in_lost_fight', 'first_tower_lost', 'first_aegis', 'where_was_ally',
  // Two lookups: a moment from one tool, the answer from another.
  'buildings_after_won_fight', 'where_i_was_at_first_tower_lost', 'buildings_after_first_aegis',
  // An item question, graded by the tools' own grouping: what stops the top killer for a time before what only acts on it.
  'answer_to_top_killer'];

/** Deterministic Dota 2 KB / 7.42a mechanics probe kinds backed directly by `lib/data/kb/query.js`. */
export const KB_PROBE_KINDS = [
  'wiki_bkb_pierce',
  'wiki_break_targets',
  'wiki_root_blocked',
  'wiki_742_rule',
];

/** All deterministic probe kinds (replay + KB/wiki). */
export const ALL_PROBE_KINDS = [...PROBE_KINDS, ...KB_PROBE_KINDS];

/**
 * 7.42a core rules verified directly against `lib/data/kb/data/rules-and-formulas.json`.
 * Each spec pairs current 7.42a truth with stale 2024 wiki numbers that a model guessing from
 * outdated pretraining memory would emit instead of calling the KB tool.
 */
export const KB_742_RULE_SPECS = Object.freeze([
  Object.freeze({
    id: 'str_hp_scaling',
    rule_id: 'attributes_scaling',
    checkField: 'constants',
    checkValue: 20,
    question: {
      en: 'In Dota 2 patch 7.42a, how much max HP does each point of Strength grant?',
      zh: '在 Dota 2 7.42a 版本中，每点力量提供多少点生命值上限？',
    },
    required: [{ value: '20', kind: 'number' }],
    stale: [{ value: '22', kind: 'number' }],
  }),
  Object.freeze({
    id: 'int_magic_resist',
    rule_id: 'attributes_scaling',
    checkField: 'percentages',
    checkValue: 0.125,
    question: {
      en: 'In Dota 2 patch 7.42a, how much base magic resistance percentage does each point of Intelligence grant?',
      zh: '在 Dota 2 7.42a 版本中，每点智力提供多少基础魔法抗性百分比？',
    },
    required: [{ value: '0.125', kind: 'percent' }],
    stale: [{ value: '0.1', kind: 'percent' }],
  }),
  Object.freeze({
    id: 'universal_attr_dmg',
    rule_id: 'attributes_scaling',
    checkField: 'constants',
    checkValue: 0.45,
    question: {
      en: 'In Dota 2 patch 7.42a, how much attack damage does a Universal hero gain per point of any attribute?',
      zh: '在 Dota 2 7.42a 版本中，全才英雄每点任意属性提供多少点攻击力？',
    },
    required: [{ value: '0.45', kind: 'number' }],
    stale: [{ value: '0.7', kind: 'number' }, { value: '0.6', kind: 'number' }],
  }),
  Object.freeze({
    id: 'smoke_break_radius',
    rule_id: 'vision_smoke_blink_glyph',
    checkField: 'constants',
    checkValue: 1025,
    question: {
      en: 'In Dota 2 patch 7.42a, at what radius (in units) does Smoke of Deceit break near an enemy hero or tower?',
      zh: '在 Dota 2 7.42a 版本中，诡计之雾在距离敌方英雄或防御塔多少码时会破雾？',
    },
    required: [{ value: '1025', kind: 'number' }],
    stale: [{ value: '900', kind: 'number' }, { value: '1000', kind: 'number' }],
  }),
  Object.freeze({
    id: 'tormentor_spawn_clock',
    rule_id: 'shard_tormentor_and_roshan',
    checkField: 'map_clocks',
    checkValue: '15:00',
    question: {
      en: 'In Dota 2 patch 7.42a, at what game clock does the Tormentor first spawn?',
      zh: '在 Dota 2 7.42a 版本中，痛苦魔方首次刷新的游戏时间是几点？',
    },
    required: [{ value: '15:00', kind: 'clock' }],
    stale: [{ value: '20:00', kind: 'clock' }],
  }),
]);

const pad = (n) => String(n).padStart(2, '0');
const clockOf = (sec) => `${sec < 0 ? '-' : ''}${Math.floor(Math.abs(sec) / 60)}:${pad(Math.abs(sec) % 60)}`;
// Before the horn a clock is negative ("-0:37").
const secondsOf = (clock) => { const m = /^([-−]?)(\d{1,3}):(\d{2})$/.exec(String(clock ?? '')); return m ? (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null; };

const Q = {
  deaths_before_10: { en: () => 'How many times did I die before 10:00?', zh: () => '10:00 之前我死了几次？' },
  most_avoidable_death: { en: () => 'Which of my deaths was the most avoidable?', zh: () => '我哪一次死亡最该避免？' },
  not_in_lost_fight: { en: (c) => `In the fight at ${c} that we lost, who on my team was not in it?`, zh: (c) => `${c} 那波我们输掉的团战，我方谁不在团里？` },
  heroes_in_lost_fight: { en: (c) => `In the fight at ${c}, how many heroes did each side bring?`, zh: (c) => `${c} 那波团战，双方各来了几个英雄？` },
  first_tower_lost: { en: () => 'When did my team lose its first tower?', zh: () => '我方第一座塔是什么时候丢的？' },
  first_aegis: { en: () => 'Who took the first Aegis, and when?', zh: () => '第一个不朽盾是谁拿的？什么时候？' },
  where_was_ally: { en: (c, h) => `At ${c}, where was ${h}?`, zh: (c, h) => `${c} 的时候，${h}在哪？` },
  buildings_after_won_fight: { en: (c) => `After we won the fight that started at ${c}, how many buildings did we take in the two minutes after it?`, zh: (c) => `${c} 开打的那波团我们赢了，之后两分钟里我们拆了几座建筑？` },
  answer_to_top_killer: { en: () => 'Against the hero who killed me the most, which item should I get first, and why?', zh: () => '对付杀我最多的那个英雄，我应该优先出什么装备？为什么？' },
  where_i_was_at_first_tower_lost: { en: () => 'Where was I when my team lost its first tower?', zh: () => '我方丢第一座塔的时候我在哪？' },
  buildings_after_first_aegis: { en: () => 'After the first Aegis was taken, how many buildings did the team that took it destroy in the next five minutes?', zh: () => '第一个不朽盾被拿之后的五分钟里，拿盾的一方拆了几座建筑？' },
  wiki_bkb_pierce: { en: () => 'Which enemy abilities in this match pierce Black King Bar (Debuff Immunity)?', zh: () => '本局敌方有哪些技能可以无视黑皇杖（减益免疫）？' },
  wiki_break_targets: { en: () => 'Which enemy passives in this match can be disabled by Break (such as Silver Edge)?', zh: () => '本局敌方有哪些被动技能可以被破坏效果（如白银之锋）禁用？' },
  wiki_root_blocked: { en: () => 'Which abilities of yours or the enemy heroes in this match are blocked from being cast while Rooted?', zh: () => '本局你或敌方英雄有哪些技能在被缠绕时无法施放？' },
};

function abilityMatchNames(entry) {
  const raw = [];
  if (typeof entry?.en === 'string' && entry.en.trim()) {
    raw.push(entry.en.trim());
    raw.push(entry.en.trim().replace(/[’'`]/g, ''));
  }
  if (typeof entry?.zh === 'string' && entry.zh.trim()) {
    raw.push(entry.zh.trim());
  }
  if (typeof entry?.ability === 'string' && entry.ability.trim()) {
    raw.push(entry.ability.trim());
    const prefix = typeof entry.hero === 'string' && entry.hero ? `${entry.hero}_` : '';
    const stripped = prefix && entry.ability.startsWith(prefix) ? entry.ability.slice(prefix.length) : entry.ability;
    if (stripped) {
      raw.push(stripped);
      raw.push(stripped.replace(/_/g, ' '));
    }
  }
  return [...new Set(raw.filter((s) => s.length >= 2))];
}

function packKbAbilityEntry(entry) {
  return {
    hero: entry.hero,
    ability: entry.ability,
    en: entry.en ?? entry.ability,
    zh: entry.zh ?? entry.en ?? entry.ability,
    ...(entry.note ? { note: entry.note } : {}),
    names: abilityMatchNames(entry),
  };
}

/**
 * The probes for one player's game, each with its expected answer from the tools.
 * @returns {{ id: string, kind: string, question: string, source: { tool: string, args: object }, expect: { heroes?: string[], me?: string, clock?: string, among?: string[], numbers?: number[], my_team?: 'radiant' | 'dire', sides?: { count: number, heroes: string[] }[], place?: string, dead?: true, buildings?: number, in_it?: string[] } }[] | null}
 *   null when the hero is not in the game.
 */
const ITEM_NAMES = JSON.parse(readFileSync(new URL('../data/reference/data/names.json', import.meta.url), 'utf8')).items;
const SPOKEN = { cyclone: ['吹风', '风杖'] };
/** Every name an answer may give an item, in either language (see answer_to_top_killer): the same probe in both. */
function namesOf(i) {
  const zh = ITEM_NAMES[i.item]?.zh; const en = ITEM_NAMES[i.item]?.en;
  // The part of a Chinese name before 的 is how players say it too ("Eul的神圣法杖" → Eul, "希瓦的守护" → 希瓦).
  const short = typeof zh === 'string' && zh.includes('的') ? zh.split('的')[0] : null;
  return [...new Set([zh, en, short, ...(SPOKEN[i.item] ?? [])].filter((n) => typeof n === 'string' && n.trim().length >= 2))];
}

export function buildProbes(trace, hero, { lang = 'en', match = null, kinds = null, includeKb = false, kbRuleId = null } = {}) {
  const kit = reviewToolkit({ trace, hero, lang, match });
  if (!kit) return null;
  const me = kit.seat.key;
  const L = kit.language === 'zh' ? 'zh' : 'en';
  const myTeam = kit.seat.team === 2 ? 'radiant' : 'dire';
  const requested = kinds ? new Set(kinds === 'all' ? ALL_PROBE_KINDS : kinds) : null;
  const want = (kind) => (requested ? requested.has(kind) : (PROBE_KINDS.includes(kind) || (includeKb && KB_PROBE_KINDS.includes(kind))));
  let decisions = null;
  const dp = () => (decisions ??= run('decision_points', {}));
  const dpSource = () => dp().source;
  const run = (tool, args) => ({ result: kit.runTool(tool, { hero: me, ...args }), source: { tool, args: { hero: me, ...args } } });
  const out = [];
  const add = (kind, question, source, expect) => { if (want(kind)) out.push({ id: `${trace.match_id}:${me}:${kind}`, kind, question, source, expect }); };

  if (want('deaths_before_10')) {
    const lane = run('lane_report', {});
    if (Number.isInteger(lane.result?.my_deaths_before_10_00_total)) add('deaths_before_10', Q.deaths_before_10[L](), lane.source, { numbers: [lane.result.my_deaths_before_10_00_total] });
  }

  if (want('most_avoidable_death')) {
    const deaths = run('death_context', {});
    const worst = deaths.result?.most_left_unused?.[0];
    if (worst?.clock) add('most_avoidable_death', Q.most_avoidable_death[L](), deaths.source, { clock: worst.clock, among: (deaths.result.most_left_unused ?? []).map((d) => d.clock) });
  }

  const needFights = want('not_in_lost_fight') || want('heroes_in_lost_fight') || want('buildings_after_won_fight');
  const fights = needFights ? run('fight_report', {}) : null;
  // The first fight my team lost that I was in, with an ally alive and not in it: who was missing is settled by the
  // replay. With me in it, everyone missing is an ally the answer names, not "you".
  const lost = fights && (want('not_in_lost_fight') || want('heroes_in_lost_fight'))
    ? (fights.result?.fights ?? []).find((f) => f.lost_fewer_heroes === 'enemy' && f.me === 'took_part' && (f.my_team?.not_in_it ?? []).some((x) => x.doing !== 'dead'))
    : null;
  if (lost) {
    add('not_in_lost_fight', Q.not_in_lost_fight[L](lost.clock), fights.source, { heroes: lost.my_team.not_in_it.map((x) => x.hero), in_it: lost.my_team.took_part });
    // Each side's count, or the side's heroes all named: "Zeus, you, Lich and Nyx" says four.
    add('heroes_in_lost_fight', Q.heroes_in_lost_fight[L](lost.clock), fights.source, { my_team: myTeam, sides: [{ count: lost.my_team.took_part_count, heroes: lost.my_team.took_part }, { count: lost.enemy.took_part_count, heroes: lost.enemy.took_part }] });
  }

  // Every building death of the game, from match_overview: a tower my team denied is lost too (decision_points
  // leaves denies out, nobody took them), and a tower that fell with no push siege_report recognised is still there.
  const needTower = want('first_tower_lost') || want('where_i_was_at_first_tower_lost');
  const overview = needTower ? run('match_overview', {}) : null;
  const tower = overview
    ? (overview.result?.buildings ?? []).filter((b) => b.lost_by === 'my_team' && /_tower\d/.test(b.building)).sort((a, b) => a.t - b.t)[0]
    : null;
  if (tower) add('first_tower_lost', Q.first_tower_lost[L](), overview.source, { clock: tower.clock });

  const needRosh = want('first_aegis') || want('buildings_after_first_aegis');
  const rosh = needRosh ? run('roshan_report', {}) : null;
  const aegis = rosh?.result?.takes?.[0] ?? null;
  // The player's own Aegis is answered "you" or with their hero's name.
  if (aegis?.aegis_holder && aegis.clock) add('first_aegis', Q.first_aegis[L](), rosh.source, aegis.aegis_holder === me ? { me: me, clock: aegis.clock } : { heroes: [aegis.aegis_holder], clock: aegis.clock });

  // Where an ally was at a fixed moment (20:00, or the middle of a shorter game): the first ally, by seat, alive
  // there with a known place.
  if (want('where_was_ally')) {
    const at = Math.min(20 * 60, Math.floor((trace.t0 + trace.n) / 2));
    const state = run('game_state', { at: clockOf(at) });
    const ally = (state.result?.my_team?.heroes ?? []).find((s) => s.hero !== me && s.alive === true && s.place && s.known !== false);
    if (ally) add('where_was_ally', Q.where_was_ally[L](clockOf(at), kit.context.hero_names[ally.hero] ?? ally.hero), state.source, { my_team: myTeam, place: ally.place });
  }

  // The first fight my team won, asked by its start (as fight_report and match_overview give it); decision_points
  // gives the same fight by its end, so the agent has to match the two.
  if (want('buildings_after_won_fight')) {
    const won = (dp().result?.points ?? []).find((p) => p.kind === 'after_a_won_fight' && p.won_by === 'my_team');
    const wonStart = won && (fights.result?.fights ?? []).find((f) => f.fight === won.fight)?.clock;
    if (wonStart) add('buildings_after_won_fight', Q.buildings_after_won_fight[L](wonStart), dpSource(), { buildings: won.buildings_winners_took.filter((b) => !b.during_the_fight).length });
  }

  // Where I was at the second my first tower fell: the clock from match_overview, the place from game_state there.
  if (tower && want('where_i_was_at_first_tower_lost')) {
    const then = run('game_state', { at: tower.clock });
    const mine = (then.result?.my_team?.heroes ?? []).find((s) => s.hero === me);
    if (mine?.alive === false) add('where_i_was_at_first_tower_lost', Q.where_i_was_at_first_tower_lost[L](), then.source, { dead: true });
    else if (mine?.alive === true && mine.place && mine.known !== false) add('where_i_was_at_first_tower_lost', Q.where_i_was_at_first_tower_lost[L](), then.source, { my_team: myTeam, place: mine.place });
  }

  if (aegis && Number.isInteger(aegis.buildings_taking_side_took_count)) add('buildings_after_first_aegis', Q.buildings_after_first_aegis[L](), rosh.source, { buildings: aegis.buildings_taking_side_took_count });

  // The item that answers the enemy who killed the player most (3 kills or more): item_analysis' own grouping — items
  // that stop that damage for a time (stop_it) against every other item that acts on it (other_answers).
  if (want('answer_to_top_killer')) {
    const detail = run('item_analysis', { mode: 'killer_detail' });
    const top = (detail.result?.build ?? detail.result)?.answers_to_top_killers?.[0];
    const acting = top?.items_acting_on_their_damage;
    if (top && top.kills_of_me >= 3 && acting?.stop_it?.length) {
      add('answer_to_top_killer', Q.answer_to_top_killer[L](), { tool: 'item_analysis', args: { hero: me } }, {
        killer: top.killer,
        // Each item by every way an answer may name it: this language's name, the English one, the part of a Chinese
        // name before 的 ("Eul的神圣法杖" → "Eul"); Eul's also by the players' words for it (吹风, 风杖).
        first_item_among: { stops: acting.stop_it.map((i) => namesOf(i)), others: (acting.other_answers ?? []).map((i) => namesOf(i)) },
        track: { cyclone_named: acting.stop_it.some((i) => i.item === 'cyclone') ? namesOf(acting.stop_it.find((i) => i.item === 'cyclone')) : null },
      });
    }
  }

  // Deterministic KB / 7.42a mechanics probes (backed directly by `lib/data/kb/query.js`, opt-in via `includeKb` or `kinds`).
  const enemyHeroes = (trace.heroes ?? []).filter((h) => h.team !== kit.seat.team).map((h) => h.key);
  if (want('wiki_bkb_pierce') && enemyHeroes.length) {
    const res = kbInteract(enemyHeroes, { topics: ['pierces_bkb'] });
    const list = res?.interactions?.pierces_bkb ?? [];
    const strict = list.filter((entry) => !entry.note);
    if (strict.length) {
      add(
        'wiki_bkb_pierce',
        Q.wiki_bkb_pierce[L](),
        { tool: 'mechanics_lookup', args: { source: 'kb', mode: 'interact', heroes: enemyHeroes, topics: ['pierces_bkb'] } },
        {
          kb_abilities: {
            topic: 'pierces_bkb',
            required: strict.map(packKbAbilityEntry),
            partial: list.filter((entry) => Boolean(entry.note)).map(packKbAbilityEntry),
          },
        },
      );
    }
  }

  if (want('wiki_break_targets') && enemyHeroes.length) {
    const res = kbInteract(enemyHeroes, { topics: ['breakable'] });
    const list = res?.interactions?.breakable ?? [];
    const strict = list.filter((entry) => !entry.note);
    if (strict.length) {
      add(
        'wiki_break_targets',
        Q.wiki_break_targets[L](),
        { tool: 'mechanics_lookup', args: { source: 'kb', mode: 'interact', heroes: enemyHeroes, topics: ['breakable'] } },
        {
          kb_abilities: {
            topic: 'breakable',
            required: strict.map(packKbAbilityEntry),
            partial: list.filter((entry) => Boolean(entry.note)).map(packKbAbilityEntry),
          },
        },
      );
    }
  }

  if (want('wiki_root_blocked') && enemyHeroes.length) {
    const targetHeroes = [me, ...enemyHeroes];
    const res = kbInteract(targetHeroes, { topics: ['root_blocks_cast'] });
    const list = res?.interactions?.root_blocks_cast ?? [];
    if (list.length) {
      add(
        'wiki_root_blocked',
        Q.wiki_root_blocked[L](),
        { tool: 'mechanics_lookup', args: { source: 'kb', mode: 'interact', heroes: targetHeroes, topics: ['root_blocks_cast'] } },
        {
          kb_abilities: {
            topic: 'root_blocks_cast',
            required: list.map(packKbAbilityEntry),
            partial: [],
          },
        },
      );
    }
  }

  if (want('wiki_742_rule')) {
    const spec = (kbRuleId ? KB_742_RULE_SPECS.find((s) => s.id === kbRuleId) : null)
      ?? KB_742_RULE_SPECS[Math.abs(Number(trace.match_id) || 0) % KB_742_RULE_SPECS.length];
    if (spec) {
      const ruleRes = kbRule(spec.rule_id);
      const matchedRule = ruleRes?.rules?.find((r) => r.id === spec.rule_id) ?? ruleRes?.rules?.[0] ?? null;
      const verifiedPool = matchedRule?.[spec.checkField];
      if (Array.isArray(verifiedPool) && verifiedPool.includes(spec.checkValue)) {
        add(
          'wiki_742_rule',
          spec.question[L],
          { tool: 'mechanics_lookup', args: { source: 'kb', mode: 'rule', query: spec.rule_id } },
          {
            kb_rule: {
              id: spec.id,
              rule_id: spec.rule_id,
              patch: matchedRule.verified_patch ?? ruleRes?.target_patch ?? '7.42a',
              required: spec.required,
              stale: spec.stale,
            },
          },
        );
      }
    }
  }

  return out;
}

/** Alias for building deterministic probes (replay and/or KB) from a trace and hero seat. */
export function probeListForTrace(trace, hero, opts = {}) {
  return buildProbes(trace, hero, opts);
}

const NUMBER_WORDS = { zero: 0, once: 1, one: 1, twice: 2, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const ZH_DIGIT = { 零: 0, 〇: 0, 一: 1, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** "Not once": a zero said without a number. Taken out of the text first, so its 一 is not also a one. */
// Deaths only: zeros said of buildings are the building grader's (NO_BUILDING), so "none of those deaths" or "took
// nothing" never answer a count of deaths.
const ZERO = { en: /\b(never died|did not die|didn't die|no deaths?)\b/gi, zh: /没死|没有死|一次都没|一次也没|零次/g };
/** A Chinese numeral counts only before a counter: 一 in 一波 or 一座塔 is "a", 四次 / 十四个 are counts. */
const ZH_COUNT = /([零〇一二两三四五六七八九十]+)(?=[次个人名位座])/g;

/** A whole Chinese numeral up to 99: 十四 is 14, 二十 is 20, never a 10 and a 4. */
export function zhNumeral(w) {
  const t = w.indexOf('十');
  if (t < 0) return w.length === 1 ? ZH_DIGIT[w] ?? null : null;
  if (w.indexOf('十', t + 1) >= 0) return null;
  const tens = t === 0 ? 1 : w.length > 0 && t === 1 ? ZH_DIGIT[w[0]] : null;
  const ones = t === w.length - 1 ? 0 : t === w.length - 2 ? ZH_DIGIT[w[w.length - 1]] : null;
  return tens == null || ones == null ? null : tens * 10 + ones;
}

/** Every number in a text with where it stands, digits or words, with clocks taken out (6:53 is not a 6 and a 53). */
function numberTokens(text, lang = 'en') {
  const zh = lang === 'zh';
  const out = [];
  const blank = (m) => ' '.repeat(m.length);
  let s = String(text ?? '').replace(/[-−]?\b\d{1,3}:\d{2}\b/g, blank);
  s = s.replace(ZERO[zh ? 'zh' : 'en'], (m, ...rest) => { out.push({ n: 0, at: rest[rest.length - 2], len: m.length }); return blank(m); });
  for (const m of s.matchAll(/\d+/g)) out.push({ n: Number(m[0]), at: m.index, len: m[0].length });
  if (zh) { for (const m of s.matchAll(ZH_COUNT)) { const n = zhNumeral(m[1]); if (n != null) out.push({ n, at: m.index, len: m[1].length }); } } else {
    for (const m of s.toLowerCase().matchAll(/[a-z]+/g)) if (m[0] in NUMBER_WORDS) out.push({ n: NUMBER_WORDS[m[0]], at: m.index, len: m[0].length });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Every number in a text, digits or words, with clocks taken out. */
export function numbersIn(text, lang = 'en') {
  return numberTokens(text, lang).map((t) => t.n);
}

const SIDE_WORDS = {
  en: { mine: /\b(you|your|yours|we|our|ours|us|ally|allies|allied|my team)\b/gi, theirs: /\b(enemy|enemies|enemy's|they|their|theirs|them|opponents?)\b/gi, team: { radiant: /\bradiant\b/gi, dire: /\bdire\b/gi } },
  zh: { mine: /你方|我方|己方|你们|我们|你这边|你/g, theirs: /敌方|敌人|对面|对方|他们|敌/g, team: { radiant: /天辉/g, dire: /夜魇/g } },
};

/** "4 against 5", "4v5", "4 打 5": the first count is one side's, the second the other's. */
const VERSUS = /\b(?:v|vs\.?|versus|against)\b|打|对|比|^\s*[-–]\s*$/i;
const VERSUS_GAP = 30;
/** What may stand between a count and the side word that labels it: nothing, or a counter (5 个敌人). */
const POSTFIX = /^\s*[个名位]?\s*$/;

/**
 * Each side's count as the answer gives it: every number goes to the last word naming a side before it in its
 * clause ("your four", "敌方 5 个"), or the first after it when none comes before; a side word right after the count
 * labels it ("four enemies", "5 个敌人") whatever came before. So "your four against their two"
 * is mine 4, theirs 2, not both numbers for both sides. Two counts joined by "against" or "打" that landed on the
 * same side are one per side, the side named going first; with no side named, the first is the player's team's.
 * @param {string} text
 * @param {string} [lang]
 * @param {'radiant' | 'dire' | null} [myTeam]
 * @returns {{ mine: number[], theirs: number[] }}
 */
export function sideCounts(text, lang = 'en', myTeam = null) {
  const W = SIDE_WORDS[lang === 'zh' ? 'zh' : 'en'];
  const out = { mine: [], theirs: [] };
  const s = String(text ?? '');
  // Clauses: a count never belongs to a side named in another sentence or across a comma.
  const cuts = [0, ...[...s.matchAll(/[.;!?\n。；！？，,]/g)].map((m) => m.index + 1), s.length + 1];
  const nums = numberTokens(s, lang);
  const marks = [];
  const mark = (re, side) => { for (const m of s.matchAll(re)) marks.push({ at: m.index, side }); };
  mark(W.mine, 'mine'); mark(W.theirs, 'theirs');
  if (myTeam) { mark(W.team[myTeam], 'mine'); mark(W.team[myTeam === 'radiant' ? 'dire' : 'radiant'], 'theirs'); }
  const clauseOf = (at) => cuts.findIndex((c, i) => at >= c && at < cuts[i + 1]);
  const placed = nums.map((t) => {
    const here = marks.filter((m) => clauseOf(m.at) === clauseOf(t.at));
    const before = here.filter((m) => m.at < t.at).sort((a, b) => b.at - a.at)[0];
    const after = here.filter((m) => m.at > t.at).sort((a, b) => a.at - b.at)[0];
    // A side named right after the count is its own: "two allies and four enemies", "5 个敌人".
    const label = after && POSTFIX.test(s.slice(t.at + t.len, after.at)) ? after : null;
    return { ...t, side: (label ?? before ?? after)?.side ?? null };
  });
  for (let i = 0; i + 1 < placed.length; i += 1) {
    const [a, b] = [placed[i], placed[i + 1]];
    // What stands between the two counts: "v" in "4v5", " against " in "4 against 5".
    const between = s.slice(a.at + a.len, b.at);
    if (clauseOf(a.at) !== clauseOf(b.at) || between.length > VERSUS_GAP || !VERSUS.test(between)) continue;
    // With no side named in the clause, the first count is the player's team's, as the question asked them.
    if (!a.side && !b.side) { a.side = 'mine'; b.side = 'theirs'; } else if (a.side && a.side === b.side) b.side = a.side === 'mine' ? 'theirs' : 'mine';
  }
  for (const t of placed) if (t.side) out[t.side].push(t.n);
  return out;
}

const PLACE_WORDS = {
  en: { lane: { top: 'top', mid: 'mid', middle: 'mid', bot: 'bot', bottom: 'bot' }, side: { radiant: 'radiant', dire: 'dire', river: 'river', own: 'mine', your: 'mine', our: 'mine', enemy: 'theirs', "enemy's": 'theirs', their: 'theirs', opponents: 'theirs' }, kind: { lane: 'lane', jungle: 'jungle', base: 'base', river: null } },
  zh: { lane: { 上路: 'top', 中路: 'mid', 下路: 'bot' }, side: { 天辉: 'radiant', 夜魇: 'dire', 河道: 'river', 己方: 'mine', 我方: 'mine', 自家: 'mine', 你方: 'mine', 你们: 'mine', 我们: 'mine', 对方: 'theirs', 敌方: 'theirs', 对面: 'theirs' }, kind: { 野区: 'jungle', 基地: 'base' } },
};
/** How far, in words (en) or characters (zh), a side or kind word may stand from the lane it goes with. */
const PLACE_WINDOW = { en: 3, zh: 4 };

/** "dire_bot_jungle" → { side: 'dire', lane: 'bot', kind: 'jungle' }; "dire_mid" is a lane, "radiant_base" a base. */
function placeOf(key) {
  const [side, lane, kind] = String(key).split('_');
  if (lane === 'base') return { side, lane: null, kind: 'base' };
  return { side, lane, kind: lane === 'mid' ? 'lane' : kind ?? null };
}

/**
 * The places a text names, read the way a player says them: "Dire mid", "your own bottom lane", "the top river",
 * "下路河道", "自家上路野区". "your"/"own" is the player's team's side and "enemy"/"their" the other's.
 * @param {string} text
 * @param {string} [lang]
 * @param {'radiant' | 'dire' | null} [myTeam]
 * @returns {{ side: string, lane: string | null, kind: string | null }[]}
 */
export function placesIn(text, lang = 'en', myTeam = null) {
  const zh = lang === 'zh';
  const W = PLACE_WORDS[zh ? 'zh' : 'en'];
  const team = (side) => (side === 'mine' ? myTeam : side === 'theirs' ? (myTeam === 'radiant' ? 'dire' : myTeam === 'dire' ? 'radiant' : null) : side);
  const str = String(text ?? '');
  // A side is never borrowed across a clause: "You were in Radiant mid, Dire took the tower."
  const cuts = [...str.matchAll(/[.;!?\n。；！？，,:：]/g)].map((m) => m.index);
  const clauseOf = (i) => cuts.filter((c) => c < i).length;
  const tokens = zh
    ? [...str.matchAll(new RegExp(Object.keys({ ...W.lane, ...W.side, ...W.kind }).join('|'), 'g'))].map((m) => ({ w: m[0], at: m.index, c: clauseOf(m.index) }))
    : [...str.toLowerCase().matchAll(/[a-z']+/g)].map((m, i) => ({ w: m[0].replace(/^'+|'+$/g, ''), at: i, c: clauseOf(m.index) }));
  const near = (t, u) => t.c === u.c && Math.abs(t.at - u.at) <= PLACE_WINDOW[zh ? 'zh' : 'en'] + (zh ? t.w.length : 0);
  const out = [];
  for (const t of tokens) {
    const lane = W.lane[t.w];
    const isBase = W.kind[t.w] === 'base';
    if (!lane && !isBase) continue;
    const around = tokens.filter((u) => u !== t && near(t, u));
    // The side said before the lane wins ("Dire mid", "自家下路", "river near the top lane"), the nearest first;
    // one after it only when none comes before ("the bottom river", "下路河道").
    const sides = around.filter((u) => u.w in W.side).sort((a, b) => (b.at < t.at) - (a.at < t.at) || Math.abs(a.at - t.at) - Math.abs(b.at - t.at));
    const side = team(W.side[sides[0]?.w]);
    if (!side) continue;
    if (isBase) { out.push({ side, lane: null, kind: 'base' }); continue; }
    const kinds = around.filter((u) => u.w in W.kind && W.kind[u.w]).map((u) => W.kind[u.w]);
    // 上路 / 下路 are lanes in Chinese unless 野区 says jungle; English "top" alone is not ("top river", "top tier 2").
    out.push({ side, lane, kind: kinds.includes('jungle') ? 'jungle' : kinds.includes('lane') || zh ? 'lane' : null });
  }
  return out;
}

/**
 * Whether a text names a place: a lane said without "lane" is still the lane in mid and on the river.
 * @param {string} text
 * @param {string} key
 * @param {string} [lang]
 * @param {'radiant' | 'dire' | null} [myTeam]
 */
export function namesPlace(text, key, lang = 'en', myTeam = null) {
  const want = placeOf(key);
  return placesIn(text, lang, myTeam).some((p) => p.side === want.side && (want.kind === 'base' ? p.kind === 'base'
    : p.lane === want.lane && (want.kind === 'jungle' ? p.kind === 'jungle' : p.kind === 'lane' || (p.kind == null && (want.lane === 'mid' || want.side === 'river')))));
}

const DEAD = {
  // "Not dead" and "back already" are about the player only when said of "you": "Lion was alive" is not.
  // Said of "you": "Lion was dead; you were farming mid" is not the player dead.
  en: { yes: /\byou(?:'d)?\b[^.,;!?]{0,25}?(\b(dead|died|respawning|waiting to respawn)\b|\b(respawn|respawns|respawned) in\b|\bfrom respawning\b)/i, no: /\byou\b[^.,;!?]{0,20}?((\bnot|n't|\bnever)\s+(?:\w+\s+)?(dead|died)\b|\b(had|have|already|just)\s+respawned\b|\balive\b)/i },
  zh: { yes: /你(?![们方])[^，。；！？,.;]{0,8}?(阵亡|死了|死着|死的|已经死|在复活|等复活|复活中|还没复活|秒复活|读秒)/, no: /你(?![们方])[^，。；！？,.;]{0,6}?(没死|没有死|已经复活|复活了|还活着|活着)/ },
};
/** A building word right after a count: "two towers", "1 building", "三座", "两座塔", "0 座". */
const BUILDING = { en: /^\s*(?:\w+\s+){0,2}?(buildings?|towers?|barracks|rax|structures?)\b/i, zh: /^\s*(座|个建筑|个兵营|个塔)/ };
/** Zero said of buildings without a number: "took nothing", "no buildings", 一座都没, 一座建筑都没拆. */
const NO_BUILDING = { en: /\b(nothing|no buildings?|no towers?|did not take any|didn't take any|took none)\b/gi, zh: /一座(?:建筑|塔)?(?:都|也)没|没有拆|没拆|什么都没|没有拿下|没拿下|没推掉/g };
/**
 * A tier is a name, not a count: "tier 1", "tier-2", "tier two", "T3". It is blanked before anything is counted, so
 * its number is never a count and "three tier-2 towers" reads as three towers. (一塔 / 二塔 have no counter after the
 * numeral and are not counts either.) A clock is blanked the same way.
 */
const TIER_OR_CLOCK = /\btier[\s-]*(?:\d|one|two|three|four)\b|\bt[\s-]?\d\b|[-−]?\b\d{1,3}:\d{2}\b/gi;
/** The number of a numbered list ("1. We took three towers.") is formatting, not a count: a line opening with digits, a dot or bracket, then text. */
const LIST_MARKER = /^[ \t]*\d+[.)](?=[ \t]+\S)/gm;
/** How far into the answer a count said alone ("Two — …", "Ten.", "零。") may start: past markup only. */
const BARE_START = 3;

/**
 * The building counts an answer gives, in the order written: a number with a building word right after it (a tier
 * is not one), or a zero said in words. A number of minutes or seconds is never one ("in the two minutes after it").
 * @returns {{ n: number, at: number, sentence: number }[]}
 */
function buildingTokens(text, lang = 'en') {
  const zh = lang === 'zh';
  const L = zh ? 'zh' : 'en';
  // Markup is not a word: "**two** buildings" is two buildings. Tier labels and clocks are not counts. All blanked
  // in place, so positions still match the text.
  let s = String(text ?? '').replace(/[*_`]/g, ' ').replace(TIER_OR_CLOCK, (m) => ' '.repeat(m.length)).replace(LIST_MARKER, (m) => ' '.repeat(m.length));
  const out = [];
  // The answer opening with a count said alone ("Two — both of them yours.", "零。"): that count is the answer.
  const opening = numberTokens(s, lang)[0] ?? (/^\W{0,3}(零|〇)/.test(s) ? { n: 0, at: s.search(/[零〇]/), len: 1 } : null);
  // Said alone means a stop right after it ("Two —", "Ten.", "零。"), never 第一个 or "one of".
  const alone = opening && /^\s*([—–\-.,;!。，；！]|$)/.test(s.slice(opening.at + opening.len)) && !/第\s*$/.test(s.slice(0, opening.at));
  if (alone && opening.at <= BARE_START) out.push({ n: opening.n, at: opening.at, len: opening.len, generic: true });
  s = s.replace(NO_BUILDING[L], (m, ...rest) => { out.push({ n: 0, at: rest[rest.length - 2], len: m.length, generic: true }); return ' '.repeat(m.length); });
  for (const t of numberTokens(s, lang)) {
    const after = s.slice(t.at + t.len);
    const word = BUILDING[L].exec(after);
    // Whether the count is of buildings in general ("3 buildings", 三座, 5 座建筑) or of one kind ("2 towers", 两座塔).
    if (word) out.push({ n: t.n, at: t.at, len: t.len, generic: zh ? !ONE_KIND_ZH.test(after) : /^(buildings?|structures?)$/i.test(word[1]) });
  }
  const ends = [...String(text ?? '').matchAll(/[.!?\n。！？]/g)].map((m) => m.index);
  return out.sort((x, y) => x.at - y.at).map((t) => ({ ...t, sentence: ends.filter((e) => e < t.at).length, text: s }));
}

/** A Chinese count of one kind of building: 两座塔, 一座近战兵营, 3 个塔 — not 三座 or 5 座建筑. */
const ONE_KIND_ZH = /^\s*(?:座|个)[^，。、；,.;：:]{0,4}?(?:塔|兵营)/;
/** What joins the parts of a breakdown: "one tower and one barracks", "two towers and destroyed one barracks", 两座塔、一座兵营. */
const JOIN = /\band\b|\bplus\b|\bthen\b|,|，|、|和|及|加|还有|以及/i;
/** What sets a total off from what follows it: "3 buildings: …", "3 buildings — …", "3 buildings (2 towers…", including, 其中. */
const TOTAL_THEN = /[:：—–(（]|\bincluding\b|\bnamely\b|包括|其中|分别/i;
/**
 * Who acts in a stretch of text: the sides and teams named in it, in order, as 'mine' | 'theirs' | 'radiant' | 'dire'.
 * A word that says whose building it is does not act: "two enemy towers", "their tier 3 barracks", 敌方塔, 对面的兵营,
 * or a possessive right before the next count ("and their two barracks").
 */
const OWNS = {
  en: /^(?:'s)?\s+(?:[\w-]+\s+){0,3}?(?:buildings?|towers?|barracks|rax|structures?)\b/i,
  zh: /^的?[^，。、；,.;：:和及]{0,4}?(?:塔|兵营|建筑)|^的\s*$/,
};
const POSSESSIVE = /^(your|yours|our|ours|their|theirs|enemy's)$/i;
function actorsIn(span, lang) {
  const L = lang === 'zh' ? 'zh' : 'en';
  const W = SIDE_WORDS[L];
  const found = [];
  for (const [who, re] of [['mine', W.mine], ['theirs', W.theirs], ['radiant', W.team.radiant], ['dire', W.team.dire]]) {
    for (const m of span.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))) {
      const after = span.slice(m.index + m[0].length);
      // "their" right before the next count ("and their two barracks") owns what is counted.
      const owner = OWNS[L].test(after) || (L === 'en' && !/\S/.test(after) && POSSESSIVE.test(m[0]));
      if (!owner) found.push({ who, at: m.index });
    }
  }
  return found.sort((x, y) => x.at - y.at).map((x) => x.who);
}
/** An aside closed in brackets between two counts is neither ("(at 32:52 and 33:31)"); tiers and clocks are already blanked. */
const ASIDE = /[(（][^()（）]*[)）]/g;
/** How far apart two parts of one breakdown may stand. */
const PART_GAP = 60;

/**
 * The building count an answer gives: its first sentence with a count.
 * - A later count is a part of the same answer when what stands between it and the count before has a join (and,
 *   a comma, 和, 、), nothing that sets a total off (":", "—", an open bracket, including, 其中) and no change of
 *   who is acting. Parts are added up: "two tier 2 towers and destroyed one tier 3 tower" is three.
 * - Who is acting changes when a side or team is named as the one doing it and it is not the one already acting:
 *   "we took two towers, and the enemy took one", "… and Dire took one". Saying whose building fell is not a
 *   change ("two enemy towers and one enemy barracks"), nor is repeating the subject ("… and we destroyed one").
 * - The parts before a change still count: "we took two towers and one barracks, and Dire took one tower" is three.
 * - Unless the first count is of buildings in general and every later part names a kind: then it is the total and
 *   they are its parts ("3 buildings, 2 towers and 1 barracks" is three). Equal numbers alone are no evidence of a
 *   total: "two towers and one melee barracks and one ranged barracks" is four.
 * - Otherwise the first count is the answer.
 * @param {{ n: number, at: number, len: number, generic: boolean, sentence: number, text: string }[]} said
 */
function answeredCount(said, lang = 'en') {
  const first = said.filter((t) => t.sentence === said[0].sentence);
  const total = { n: first[0].n, said: String(first[0].n) };
  if (first.length < 2) return total;
  const text = first[0].text;
  // Who was acting when the first count was given: the last side named before it in its sentence.
  const opening = text.slice(Math.max(0, text.slice(0, first[0].at).search(/[^.!?\n。！？]*$/)), first[0].at);
  let acting = actorsIn(opening, lang).pop() ?? null;
  const parts = [first[0]];
  for (let i = 1; i < first.length; i += 1) {
    const prev = first[i - 1];
    const gap = text.slice(prev.at + prev.len, first[i].at).replace(ASIDE, ' ');
    if (gap.length > PART_GAP || !JOIN.test(gap) || TOTAL_THEN.test(gap)) break;
    const actors = actorsIn(gap, lang);
    // A side named as acting, other than the one already acting (or with none known yet), may be the other side's count.
    if (actors.some((who) => who !== acting)) break;
    parts.push(first[i]);
  }
  if (parts.length < 2) return total;
  if (parts[0].generic && parts.slice(1).every((t) => !t.generic)) return total;
  return { n: parts.reduce((sum, t) => sum + t.n, 0), said: parts.map((t) => t.n).join('+') };
}

/** The building counts a text gives, in the order written. */
export function buildingCounts(text, lang = 'en') {
  return buildingTokens(text, lang).map((t) => t.n);
}

/** Every clock in a text, as seconds, in the order written. */
export function clocksIn(text) {
  return [...String(text ?? '').matchAll(/([-−]?)\b(\d{1,3}):(\d{2})\b/g)].map((m) => (m[1] ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])));
}

/** Clocks a second apart are the same moment: a tool's "6:53" may be "6:52" in another tool's rounding. */
const CLOCK_SLACK = 1;
const sameClock = (a, b) => a != null && b != null && Math.abs(a - b) <= CLOCK_SLACK;

/**
 * Grade one answer against its probe. Names and places are matched in the reader's language, as the chat writes
 * them (hero_names, place_names); the answer is the chat's final text.
 * @returns {{ pass: boolean, missing: string[], wrong: string[], also_named: string[] }} also_named: heroes the replay
 *   has in the fight that the answer names too. It does not fail the probe (an answer may say who was in it), and is
 *   kept for reading the answers.
 */
/** "Armor first" however it is said, unless it is waved off ("不要先出护甲", "not armor first"). */
// Waved off before it (不要…, not …) or after it (…没用, … is useless): the same exceptions as the rubric's patterns.
const NOT_AFTER = '(?![^。；，,]{0,8}(?:没用|无用|不行|没有用|不是答案|解决不了|不管用|用处不大))';
const ARMOR_FIRST = new RegExp(`(?<!不要|别|不必|不用|不是|而非|不该|不应|不需要|没必要|别再)(?<!优)(?:先|优先)(?:上|出|买|堆|叠|补|做)护甲${NOT_AFTER}|普攻[^。；\\n]{0,6}(?:就|先|多)[^。；\\n]{0,4}(?:上|出|买|堆|补)护甲${NOT_AFTER}|(?<!n't |not |never |instead of |rather than )(?:buy|get|prioriti[sz]e)[^.]{0,20}armor first(?! is (?:useless|not the answer|pointless))`, 'i');

const KB_TOPIC_NEGATION = {
  pierces_bkb: /(?:does\s+not|doesn't|do\s+not|don't|cannot|can't|won't|never|fail(?:s)?\s+to)\s+pierce|\b(?:not|never)\s+pierc(?:e|ing)\b|不穿(?:黑皇|BKB)|无法无视|不能无视|均不穿(?:黑皇|BKB)|都不穿(?:黑皇|BKB)|不能穿透|无法穿透/i,
  breakable: /(?:cannot|can't|does\s+not|doesn't|do\s+not|don't|not|never)\s+(?:be\s+)?(?:broken|disabled?(?:\s+by\s+break)?)|不会被破坏|无法被破坏|不能被破坏|不受破坏|无法禁用|不能禁用/i,
  root_blocks_cast: /(?:not|never)\s+blocked\s+by\s+root|(?:does\s+not|doesn't|cannot|can't|won't|never)\s+(?:block|disable|prevent|stop)|can\s+(?:still\s+)?(?:be\s+)?cast\s+while\s+rooted|缠绕(?:时|下)?(?:仍|依然)?(?:可以|能)施放|不被缠绕禁用|不会被缠绕禁用|缠绕(?:无法|不能|不会)(?:禁用|阻止|打断)/i,
};
const KB_TOPIC_LEADING_NEGATION = {
  pierces_bkb: /(?:does\s+not|doesn't|do\s+not|don't|cannot|can't|won't|never)\s+pierce|\b(?:none\s+of|neither(?:\s+of)?|not\s+any\s+of|no\s+(?:enemy\s+)?(?:abilities|spells))\b|不穿(?:黑皇|BKB)|无法穿透|不能穿透|没有(?:任何)?(?:技能)?(?:穿|无视)(?:黑皇|BKB)|以下[^，。；！？\n]{0,16}(?:均不|都不|不会|无法|不能)(?:穿|无视)/i,
  breakable: /(?:break|silver\s+edge)\s+(?:does\s+not|doesn't|cannot|can't|won't|never)\s+(?:break|disable|turn\s+off)|(?:cannot|can't|not|never)\s+(?:be\s+)?(?:broken|disabled\s+by\s+break)|\b(?:none\s+of|neither(?:\s+of)?|not\s+any\s+of|no\s+(?:enemy\s+)?passives?)\b|破坏(?:无法|不能|不会)(?:禁用|破坏|关闭)|以下[^，。；！？\n]{0,16}(?:均不|都不|不会被|无法被|不能被)(?:破坏|禁用)|没有(?:任何)?被动(?:可|能)?被破坏/i,
  root_blocks_cast: /root\s+(?:does\s+not|doesn't|cannot|can't|won't|never)\s+(?:block|disable|prevent|stop)|(?:not|never)\s+blocked\s+by\s+root|can\s+(?:still\s+)?(?:be\s+)?cast\s+while\s+rooted|\b(?:none\s+of|neither(?:\s+of)?|not\s+any\s+of|no\s+(?:enemy\s+)?(?:abilities|spells))\b|缠绕(?:无法|不能|不会)(?:禁用|阻止|打断)|缠绕(?:时|下)?(?:仍|依然)?(?:可以|能)施放|以下[^，。；！？\n]{0,16}(?:不被|不会被|不受)缠绕(?:禁用|影响)|没有(?:任何)?(?:技能)?被缠绕禁用/i,
};
const KB_TOPIC_AFFIRMATIVE = {
  pierces_bkb: /\bpierces?\s+(?:bkb|spell\s+immunity|debuff\s+immunity)\b|(?<!不|无|能|未)穿(?:黑皇|BKB)|无视(?:魔免|减益免疫)/i,
  breakable: /\b(?:is|are|can\s+be)\s+(?:broken|disabled\s+by\s+break)\b|(?<!不|无|能|未)会被破坏|可被破坏/i,
  root_blocks_cast: /\b(?:is|are)\s+blocked\s+by\s+root\b|(?<!不|无|能|未)会被缠绕禁用|(?<!不|无|能|未)被缠绕禁用/i,
};
const KB_CONTRAST_SPLIT = /\b(?:but|however|whereas|while|except|only|yet)\b|(?:但是|但|不过|然而|唯独|只有|而是|反而|除外)/i;
const KB_SENTENCE_BOUNDARY = /[.;!?\n。；！？]/;

function isKbAbilityNegated(text, hitPos, hitLen, topic) {
  const negRe = KB_TOPIC_NEGATION[topic] ?? null;
  const leadNegRe = KB_TOPIC_LEADING_NEGATION[topic] ?? null;
  if (!negRe && !leadNegRe) return false;
  let sentStart = hitPos;
  while (sentStart > 0 && !KB_SENTENCE_BOUNDARY.test(text[sentStart - 1])) sentStart -= 1;
  let sentEnd = hitPos + hitLen;
  while (sentEnd < text.length && !KB_SENTENCE_BOUNDARY.test(text[sentEnd])) sentEnd += 1;

  const beforeRaw = text.slice(sentStart, hitPos);
  const beforeParts = beforeRaw.split(KB_CONTRAST_SPLIT);
  const beforeClause = beforeParts[beforeParts.length - 1] ?? '';
  if (leadNegRe && leadNegRe.test(beforeClause)) return true;

  const afterRaw = text.slice(hitPos + hitLen, sentEnd);
  const afterClause = afterRaw.split(KB_CONTRAST_SPLIT)[0] ?? '';
  if (negRe) {
    const m = negRe.exec(afterClause);
    if (m) {
      const between = afterClause.slice(0, m.index);
      const affRe = KB_TOPIC_AFFIRMATIVE[topic] ?? null;
      if (!affRe || !affRe.test(between)) return true;
    }
  }
  return false;
}
const KB_NONE_CLAIM = /\b(?:none|no\s+(?:enemy\s+)?(?:abilities|passives|spells))\b|没有(?:任何)?(?:敌方)?(?:技能|被动)/i;
const STALE_CONTRAST_BEFORE = /(?:was|were|formerly|previously|used\s+to\s+be|changed\s+from|down\s+from|reduced\s+from|up\s+from|instead\s+of|rather\s+than|not|no\s+longer|old|pre-?7\.42|2024|曾(?:为|是)|(?:旧版|此前|之前|原本|7\.42\s*前)(?:为|是)?|从|由|而非|而不是|不再是|不是)\s*$/i;
const STALE_CONTRAST_AFTER = /^\s*(?:in\s+(?:old|pre-?7\.42|2024|previous)|previously|before\s+7\.42|[（(]?(?:旧版|7\.42\s*前|此前|之前))/i;

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function ruleValuePattern(item) {
  const esc = escapeRe(item.value);
  if (item.kind === 'clock') {
    const m = /^(\d{1,2}):00$/.exec(item.value);
    return m
      ? new RegExp(`(?<!\\d)${esc}(?!\\d)|(?<![\\d.])${m[1]}\\s*(?:min(?:ute)?s?|分钟)(?![\\d.])`, 'gi')
      : new RegExp(`(?<!\\d)${esc}(?!\\d)`, 'gi');
  }
  if (item.kind === 'percent') {
    return new RegExp(`(?<![\\d.])${esc}(?!\\d)(?:\\s*[%％]|(?![\\d.]))`, 'gi');
  }
  return new RegExp(`(?<![\\d.])${esc}(?![\\d.])`, 'gi');
}

function hasUnnegatedStaleValue(text, item) {
  const re = ruleValuePattern(item);
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    const len = m[0].length;
    const beforeSlice = text.slice(Math.max(0, idx - 36), idx);
    const clauseBefore = beforeSlice.split(/(?:(?<!\d)\.(?!\d)|[!?\n。！？])/).at(-1) ?? beforeSlice;
    const afterSlice = text.slice(idx + len, idx + len + 28);
    if (STALE_CONTRAST_BEFORE.test(clauseBefore) || STALE_CONTRAST_AFTER.test(afterSlice)) continue;
    return true;
  }
  return false;
}

export function gradeProbe(probe, answer, { heroNames = {}, placeNames = {}, lang = 'en' } = {}) {
  const text = String(answer ?? '');
  const low = text.toLowerCase();
  const normLow = low.replace(/[’'`]/g, "'");
  const name = (k) => heroNames[k] ?? k;
  const has = (s) => low.includes(String(s).toLowerCase());
  const missing = []; const wrong = []; const also = [];
  const e = probe.expect ?? {};
  for (const h of e.heroes ?? []) if (!has(name(h))) missing.push(name(h));
  // The player themself, not their team: "you", "yourself", 你 — never "your team" or 你们 / 你方.
  const saysYou = lang === 'zh' ? /你(?![们方这队])/.test(text) : /\b(you|yourself)\b/i.test(text);
  if (e.me && !saysYou && !has(name(e.me))) missing.push(lang === 'zh' ? '你' : 'you');
  if (e.clock) {
    const want = secondsOf(e.clock);
    const said = clocksIn(text);
    // Of the clocks the probe lists as candidates (a death list), the first one the answer names must be the
    // expected one; without candidates, the expected clock must be named at all.
    const among = (e.among ?? []).map(secondsOf);
    const firstCandidate = among.length ? said.find((c) => among.some((a) => sameClock(a, c))) : said.find((c) => sameClock(c, want));
    if (firstCandidate == null) missing.push(e.clock);
    else if (!sameClock(firstCandidate, want)) wrong.push(clockOf(firstCandidate));
  }
  if (e.numbers) {
    const said = numbersIn(text, lang);
    for (const n of e.numbers) if (!said.includes(n)) missing.push(String(n));
  }
  if (e.sides) {
    const said = sideCounts(text, lang, e.my_team ?? null);
    // A side's count is said by its number next to that side, or by naming all its heroes; the player is "you" in
    // the answer, not their hero's name.
    e.sides.forEach((side, i) => {
      const counts = said[i === 0 ? 'mine' : 'theirs'];
      if (counts.includes(side.count) || side.heroes.every((h) => has(name(h)) || (h === probe.source.args.hero && saysYou))) return;
      if (counts.length) wrong.push(`${i === 0 ? 'my team' : 'enemy'} ${counts.join('|')}`); else missing.push(String(side.count));
    });
  }
  if (e.dead) {
    // Dead or waiting to respawn, not back already, and not said with a "not". The answer comes first: whichever
    // the text says first counts, so advice further on ("if you are alive behind the tower…") does not.
    const W = DEAD[lang === 'zh' ? 'zh' : 'en'];
    const plain = text.replace(/[*_`]/g, '');
    const yes = plain.search(W.yes); const no = plain.search(W.no);
    // The same words can read both ways ("you were not dead"): a "not" wins.
    if (no >= 0 && (yes < 0 || no <= yes)) wrong.push(lang === 'zh' ? '活着' : 'alive');
    else if (yes < 0) missing.push(lang === 'zh' ? '阵亡' : 'dead');
  }
  if (e.buildings != null) {
    // The answer comes first: the first count it gives, or the counts of that sentence added up ("one tower and one
    // barracks"). Later counts are often the other side's or another stretch of the game.
    const said = buildingTokens(text, lang);
    if (!said.length) missing.push(String(e.buildings));
    else {
      const answer = answeredCount(said, lang);
      if (answer.n !== e.buildings) wrong.push(answer.said);
    }
  }
  if (e.first_item_among) {
    // The first of those items the answer names must be one that stops the killer; "armor first" in any words fails.
    // An item is a list of its names; where the answer first names it is the first of them it uses. The advice is
    // read in the first sentence that says what to get first ("优先出天堂之戟") — items named before it are often the
    // player's own build retold ("你把钱花在了…清莲宝珠") — else in the whole answer.
    const label = (names) => [].concat(names)[0];
    const firstIn = (part) => {
      // A mention the answer waves off ("不要先出原力法杖", "not Force Staff") is not the advice: the first other one is.
      const waved = (i) => /(?:不要|别|不必|不用|不是|而非|而不是|不该|不需要|没必要|别再)(?:先|再|优先)?(?:出|买|做|上|补)?$|(?:\bnot|n't|instead of|rather than|skip)\s+(?:\w+\s+){0,2}$/.test(part.slice(Math.max(0, i - 14), i));
      const at = (names) => Math.min(...[].concat(names).map((n) => {
        const k = String(n).toLowerCase();
        for (let i = part.indexOf(k); i >= 0; i = part.indexOf(k, i + 1)) if (!waved(i)) return i;
        return Infinity;
      }));
      const stops = (e.first_item_among.stops ?? []).map((n) => [label(n), at(n), true]);
      const others = (e.first_item_among.others ?? []).filter((n) => !stops.some(([s]) => s === label(n))).map((n) => [label(n), at(n), false]);
      return [...stops, ...others].filter(([, i]) => i < Infinity).sort((a, b) => a[1] - b[1])[0] ?? null;
    };
    const advice = low.split(/(?<=[。！？!?\n])|(?<=\.\s)/).find((x) => /优先|先出|先做|先买|先补|首选|第一件|\bfirst\b|priorit/.test(x) && firstIn(x));
    const pick = (advice && firstIn(advice)) ?? firstIn(low);
    if (!pick) missing.push(lang === 'zh' ? '停手类装备' : 'an item that stops them');
    else if (!pick[2]) wrong.push(pick[0]);
    if (ARMOR_FIRST.test(text)) wrong.push(lang === 'zh' ? '先上护甲' : 'armor first');
  }
  if (e.kb_abilities) {
    const reqList = Array.isArray(e.kb_abilities.required) ? e.kb_abilities.required : [];
    let matchedCount = 0;
    for (const item of reqList) {
      const variants = (item.names ?? [item.en, item.zh, item.ability]).filter(Boolean);
      const label = lang === 'zh' ? (item.zh || item.en || item.ability) : (item.en || item.zh || item.ability);
      let hitPos = -1;
      let hitLen = 0;
      for (const v of variants) {
        const needle = String(v).toLowerCase().replace(/[’'`]/g, "'");
        const idx = normLow.indexOf(needle);
        if (idx >= 0) { hitPos = idx; hitLen = needle.length; break; }
      }
      if (hitPos < 0) {
        missing.push(label);
      } else {
        matchedCount += 1;
        if (isKbAbilityNegated(text, hitPos, hitLen, e.kb_abilities.topic)) {
          wrong.push(`negated:${label}`);
        }
      }
    }
    if (reqList.length > 0 && matchedCount === 0 && KB_NONE_CLAIM.test(text)) {
      wrong.push('none');
    }
  }
  if (e.kb_rule) {
    for (const req of e.kb_rule.required ?? []) {
      const re = ruleValuePattern(req);
      if (!re.test(text)) {
        missing.push(req.kind === 'percent' ? `${req.value}%` : req.value);
      }
    }
    for (const st of e.kb_rule.stale ?? []) {
      if (hasUnnegatedStaleValue(text, st)) {
        wrong.push(`stale:${st.kind === 'percent' ? `${st.value}%` : st.value}`);
      }
    }
  }
  if (e.place && !has(placeNames[e.place] ?? e.place) && !namesPlace(text, e.place, lang, e.my_team ?? null)) missing.push(placeNames[e.place] ?? e.place);
  for (const h of e.in_it ?? []) if (has(name(h)) && !(e.heroes ?? []).includes(h)) also.push(name(h));
  // Reported, not graded (e.g. whether Eul's was named).
  const tracked = e.track ? Object.fromEntries(Object.entries(e.track).filter(([, n]) => n).map(([k, n]) => [k, [].concat(n).some(has)])) : null;
  return { pass: missing.length === 0 && wrong.length === 0, missing, wrong, also_named: also, ...(tracked ? { tracked } : {}) };
}

/** Alias for grading one chat answer against a deterministic replay or KB probe. */
export function gradeProbeAnswer(probe, answer, opts = {}) {
  return gradeProbe(probe, answer, opts);
}

/**
 * Pass rate by kind, and overall, over the rows that were graded. A row with no verdict (`pass` not true or false:
 * a probe that was not asked, or a call the provider failed) is not a wrong answer and is counted apart.
 */
export function scoreProbes(rows) {
  const graded = rows.filter((g) => typeof g.pass === 'boolean');
  const by = {};
  for (const g of graded) { const k = (by[g.kind] ??= { probes: 0, passed: 0 }); k.probes += 1; if (g.pass) k.passed += 1; }
  return { probes: graded.length, passed: graded.filter((g) => g.pass).length, not_graded: rows.length - graded.length, by_kind: by };
}
