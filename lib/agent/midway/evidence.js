import { book, catalog, labels, tactics } from './data.js';
import { nameOf, stages, timeOf } from './guide.js';

/** Server-owned references. Only these records can be rendered as observations.
 * History, article titles, user questions and proposed model quotations never join this list. */
export function evidenceFor(body, match, sample) {
  const { hero, lang, run, question } = body;
  const L = value => nameOf(value, lang);
  const guide = book.guideFor(hero, lang);
  const facts = {};
  function add(ref, kind, label, detail) {
    if (detail) facts[ref] = { kind, label, detail };
  }
  const route = (key, g) => {
    add(key + '_start', 'guide', g.hero + ' · ' + g.primary, g.opening);
    add(key + '_pivot', 'guide', g.hero + ' · ' + g.pivot, g.alternate);
    add(key + '_build', 'guide', g.hero + ' · ' + L(labels.build), g.items.join(' → ') + ' (' + g.parts.join(' + ') + ')');
    add(key + '_boss', 'guide', g.hero + ' · ' + L(labels.boss), g.boss);
  };
  route(hero, guide);
  for (const recipe of book.recipesFor(hero, lang)) {
    add('recipe_' + recipe.key, 'guide', recipe.name, recipe.parts.join(' + '));
  }
  for (const choice of book.choicesFor(hero, lang)) {
    const pool = choice.opening ? labels.opening : labels.flex;
    add('drop_' + choice.key, 'guide', L(pool) + ' · ' + choice.name, choice.detail);
  }
  // 'sp' in 'speed' and 'aw' in 'Dawnbreaker' are not hero requests.
  const query = [question, ...body.history.map(turn => turn.q)].join(' ').toLowerCase();
  const words = ' ' + query.replace(/[^a-zа-яё]+/giu, ' ') + ' ';
  const mentions = name => /\p{Script=Han}/u.test(name) ? query.includes(name)
    : words.includes(' ' + name.toLowerCase() + ' ');
  const others = new Set(match?.players.map(p => p.hero) ?? []);
  for (const h of book.heroes) {
    if ([h.en, h.zh, ...h.aliases.split(' ')].some(mentions)) others.add(h.key);
  }
  others.delete(hero);
  for (const key of [...others].slice(0, 4)) {
    route(key, book.guideFor(key, lang));
  }
  for (const [key, stage] of Object.entries(stages)) add(key, 'guide', L(stage), L(tactics[key]));
  if (sample?.data && !sample.stale) {
    for (const key of ['opening', 'final']) {
      const group = sample.data[key];
      if (!group) continue;
      const from = key === 'opening' ? catalog.souvenirs : catalog.items;
      const title = L(key === 'opening' ? labels.souvenirs : labels.inventory);
      const picks = group.picks.map(p => L(from[p.key]) + ' ' + p.runs + '/' + group.total);
      add('sample_' + key, 'sample', 'Midway Stats · ' + L(labels.popularity),
        [guide.hero, title, sample.data.since + ' – ' + sample.data.updated.slice(0, 10), ...picks].join(' · '));
    }
  }
  if (run) {
    const difficulty = run.difficulty === 'infinite' ? L(labels.infinite) : run.difficulty;
    add('reported', 'reported', L(labels.reported), [difficulty, L(stages[run.stage]), run.notes].filter(Boolean).join(' · '));
  }
  if (!match) return facts;

  const player = match.players.find(p => p.hero === hero);
  const join = values => values.filter(Boolean).join(' · ');
  const pair = (key, n) => n == null ? null : L(labels[key]) + ' ' + n;
  const timed = items => items?.map(e => timeOf(e.time) + ' ' + e.name).join(' → ');
  add('team', 'match', L(labels.team), match.players.map(p => L(book.heroFor(p.hero))).join(' · '));
  add('outcome', 'match', L(labels.record), join([
    match.win == null ? null : L(match.win ? labels.win : labels.loss),
    match.duration == null ? null : timeOf(match.duration),
  ]));
  add('score', 'match', guide.hero, join([pair('level', player.level), pair('deaths', player.deaths), pair('spent', player.spent)]));
  add('inventory', 'match', L(labels.inventory), player.items?.join(' · '));
  add('skills', 'match', L(labels.skills), player.skills?.map(s => s ?? '?').join(' → '));
  add('purchases', 'match', L(labels.purchases), timed(player.purchases));
  add('souvenirs', 'community', 'Midway Stats · ' + L(labels.souvenirs), timed(player.souvenirs));
  for (const [i, row] of (player.fights ?? []).entries()) {
    add('boss_log_' + i, 'match', row.boss, join([pair('dealt', row.dealt), pair('taken', row.taken),
      row.deaths && L(labels.lastHits) + ' ' + row.deaths.map(timeOf).join(' · ')]));
  }
  return facts;
}
