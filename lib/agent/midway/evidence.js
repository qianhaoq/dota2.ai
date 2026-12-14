import { book, catalog, drills, exchange, labels, tactics } from './data.js';
import { paths, planUpgrades } from './exchange.js';
import { nameOf, stages, tiers, timeOf } from './guide.js';

/** Server-owned references. Only these records can be rendered as observations.
 * History, article titles, user questions and proposed model quotations never join this list. */
export function evidenceFor(body, match, sample) {
  const { hero, lang, run, question } = body;
  const L = value => nameOf(value, lang);
  const guide = book.guideFor(hero, lang);
  const timed = items => items?.map(e => timeOf(e.time) + ' ' + e.name).join(' → ');
  const facts = {};
  function add(ref, kind, label, detail) {
    if (detail) facts[ref] = { kind, label, detail };
  }
  const route = (key, g) => {
    const tier = labels[tiers[book.heroFor(key).tier - 1]];
    add(key + '_tier', 'guide', g.hero + ' · ' + L(labels.tier) + ' · ' + L(tier), g.challenge);
    add(key + '_levels', 'guide', g.hero + ' · ' + L(labels.skillPlan), g.skillPlan);
    add(key + '_start', 'guide', g.hero + ' · ' + g.primary, g.opening);
    add(key + '_pivot', 'guide', g.hero + ' · ' + g.pivot, g.alternate);
    add(key + '_build', 'guide', g.hero + ' · ' + L(labels.build), g.items.join(' → ') + ' (' + g.parts.join(' + ') + ')');
    add(key + '_boss', 'guide', g.hero + ' · ' + L(labels.boss), g.boss);
  };
  route(hero, guide);
  for (const [key, entry] of Object.entries(exchange.lessons)) {
    add('rules_' + key, 'guide', L(entry.title), L(entry.body));
  }
  const tree = catalog.exchange;
  const gain = n => L(exchange.nodes[n.type]).replace('@', String(n.value));
  for (const path of paths) {
    let sum = 0;
    const rows = tree.paths[path].map(n => (sum += n.cost) + ' · ' + gain(n));
    add('path_' + path, 'guide', L(exchange.tracks[path]) + ' · ' + L(labels.cumulative), rows.join('\n'));
  }
  // Only recognize explicit point counts. No player stat, goal, free-form
  // request or client-supplied display text becomes an answer.
  const budgets = new Set(body.choice ? [body.choice.points] : []);
  for (const m of question.matchAll(/\b(\d{1,3})\s*(?:(?:升级)?点|(?:upgrade )?points?\b|pts?\b|puntos?\b|очк)/gi)) {
    if (Number(m[1]) <= 146 && budgets.size < 2) budgets.add(Number(m[1]));
  }
  const goal = body.choice?.goal ?? 'balanced';
  for (const points of budgets.size ? budgets : [18]) {
    const plan = planUpgrades(tree, book.heroFor(hero).core, points, goal);
    const lines = plan.groups.map(g => {
      const range = g.last === g.first ? g.last : g.first + '–' + g.last;
      return [g.spent, L(exchange.tracks[g.path]), L(labels.node) + ' ' + range, gain(tree.paths[g.path][g.last - 1])].join(' · ');
    });
    if (plan.next) {
      const n = plan.next;
      lines.push([L(labels.nextNode), L(exchange.tracks[n.path]), gain(n.node),
        '+' + (n.target - points) + ' ' + L(labels.points), n.cogs + ' ' + L(labels.cogs)].join(' · '));
    }
    add('plan_' + points, 'guide', [guide.hero, points + ' ' + L(labels.points), L(exchange.goals[goal])].join(' · '),
      [L(exchange.reasons[goal]), L(labels.cumulative), ...lines].join('\n'));
  }
  add(hero + '_escape', 'guide', guide.hero + ' · ' + L(labels.escape), guide.escape);
  add(hero + '_aid', 'guide', guide.hero + ' · ' + L(labels.aid), guide.aid);
  add(hero + '_thief', 'guide', guide.hero + ' · ' + drills.thief[lang].title, guide.thief);
  tiers.forEach((tier, i) => {
    const names = book.heroes.filter(h => h.tier === i + 1).map(L);
    add('tier_' + tier, 'guide', L(labels.tier) + ' · ' + L(labels[tier]), names.join(' · '));
  });
  for (const [i, row] of book.clearsFor(hero, lang).entries()) {
    add('clear_' + i, 'guide', [guide.hero, L(labels.clear), '#' + row.id, row.name].join(' · '), [
      ...(row.early ? [L(labels.unlock) + ' · ' + row.early] : []),
      L(labels.levels) + ' · ' + row.skills.slice(0, 6).join(' → '),
      L(labels.earlyBuys) + ' · ' + timed(row.opening),
      L(labels.shopLog) + ' · ' + timed(row.purchases),
      L(labels.inventory) + ' · ' + row.inventory.filter(Boolean).join(' · '),
      ...(row.later ? [L(labels.later) + ' · ' + timed(row.later)] : []),
      ...(row.casts ? [L(labels.bossCasts) + ' · ' + timed(row.casts)] : []),
    ].join('\n'));
  }
  for (const key of Object.keys(drills)) {
    const d = book.drillFor(key, hero, lang);
    add('move_' + key, 'guide', d.title, [d.signal, ...d.steps, d.fallback].join('\n'));
    add('check_' + key, 'guide', L(labels.reviewCheck) + ' · ' + d.title, d.check);
  }
  for (const recipe of book.recipesFor(hero, lang)) {
    add('recipe_' + recipe.key, 'guide', recipe.name, recipe.parts.join(' + '));
  }
  for (const choice of book.choicesFor(hero, lang)) {
    const pool = choice.opening ? labels.opening : labels.flex;
    add('drop_' + choice.key, 'guide', L(pool) + ' · ' + choice.name,
      choice.early ? L(labels.unlock) + ' · ' + choice.early + '\n' + choice.detail : choice.detail);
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
    const difficulty = match?.difficulty ? null : run.difficulty === 'infinite' ? L(labels.infinite) : run.difficulty;
    const move = run.move && drills[run.move][lang].title;
    add('reported', 'reported', L(labels.reported), [difficulty, L(stages[run.stage]), move, run.notes].filter(Boolean).join(' · '));
  }
  if (!match) return facts;

  const player = match.players.find(p => p.hero === hero);
  const join = values => values.filter(Boolean).join(' · ');
  const pair = (key, n) => n == null ? null : L(labels[key]) + ' ' + n;
  add('team', 'match', L(labels.team), match.players.map(p => L(book.heroFor(p.hero))).join(' · '));
  add('verified_level', 'match', L(labels.verified), match.difficulty);
  add('box_damage', 'match', guide.hero, pair('boxDamage', player.boxDamage));
  add('clown_damage', 'match', guide.hero, pair('clownDamage', player.clownDamage));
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
