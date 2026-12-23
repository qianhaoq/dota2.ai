import { battles, book, catalog, combat, counters, defense, drills, encounters, exchange, kit, labels, n5Meta, rooms, saves, souvenirs, tactics } from './data.js';
import { paths, planUpgrades } from './exchange.js';
import { nameOf, stages, tiers, timeOf } from './guide.js';

/** Server-owned references. Only these records can be rendered as observations.
 * History, article titles, user questions and proposed model quotations never join this list. */
export function evidenceFor(body, match, sample) {
  const { hero, lang, run, question } = body;
  const L = value => nameOf(value, lang);
  const heroMeta = book.heroFor(hero);
  const heroName = L(heroMeta);
  const summary = n5Meta.heroSummary(hero, lang);
  const timed = items => items?.map(e => timeOf(e.time) + ' ' + e.name).join(' → ');
  const facts = {};
  function add(ref, kind, label, detail) {
    if (detail) facts[ref] = { kind, label, detail };
  }
  const item = k => kit.target('i-' + k, lang);
  const route = (key) => {
    const h = book.heroFor(key);
    const s = n5Meta.heroSummary(key, lang);
    const fit = defense[key];
    const hName = L(h);
    if (s) {
      add(key + '_n5', 'sample', `${hName} · N5 #${s.rank} (${s.win_rate_pct}%, n=${s.runs})`,
        s.opening_souvenirs.slice(0, 4).map(o => `${o.name} ${o.win_pct}% (${o.runs})`).join(' · '));
      add(key + '_items', 'sample', `${hName} · ${L(labels.inventory)} (N5)`,
        s.final_items.slice(0, 6).map(it => `${it.name} ${it.pick_pct}%/${it.win_pct}%`).join(' · '));
      if (s.top_augments.length) {
        add(key + '_augments', 'sample', `${hName} · ${L(combat.augment)} (N5)`,
          s.top_augments.slice(0, 6).map(a => `${a.label} ${a.pick_pct}%`).join(' → '));
      }
    }
    add(key + '_defense', 'guide', `${hName} · ${L(counters[fit.tool].name)}`, L(fit.tip));
  };
  route(hero);
  if (hero === 'troll_warlord') {
    const report = combat.trollExample;
    add('troll_report', 'guide', 'midwaymadness.org · ' + L(report.title),
      [L(report.detail), L(report.limit), report.items.map(item).join(' · ')].join('\n'));
  }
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
  const budgets = new Set(body.choice ? [body.choice.points] : []);
  for (const m of question.matchAll(/\b(\d{1,3})\s*(?:(?:升级)?点|(?:upgrade )?points?\b|pts?\b|puntos?\b|очк)/gi)) {
    if (Number(m[1]) <= 146 && budgets.size < 2) budgets.add(Number(m[1]));
  }
  const goal = body.choice?.goal ?? 'balanced';
  const coreTrack = body.core ?? heroMeta.core;
  for (const points of budgets.size ? budgets : [40]) {
    const plan = planUpgrades(tree, coreTrack, points, goal);
    const lines = plan.groups.map(g => {
      const range = g.last === g.first ? g.last : g.first + '–' + g.last;
      return [g.spent, L(exchange.tracks[g.path]), L(labels.node) + ' ' + range, gain(tree.paths[g.path][g.last - 1])].join(' · ');
    });
    if (plan.next) {
      const n = plan.next;
      lines.push([L(labels.nextNode), L(exchange.tracks[n.path]), gain(n.node),
        '+' + (n.target - points) + ' ' + L(labels.points), n.cogs + ' ' + L(labels.cogs)].join(' · '));
    }
    add('plan_' + points, 'guide', [heroName, points + ' ' + L(labels.points), L(exchange.goals[goal])].join(' · '),
      [L(exchange.reasons[goal]), L(labels.cumulative), ...lines].join('\n'));
  }
  const heroDrills = book.heroDrillsFor(hero, lang);
  add(hero + '_escape', 'guide', heroName + ' · ' + L(labels.escape), heroDrills.escape);
  add(hero + '_aid', 'guide', heroName + ' · ' + L(labels.aid), heroDrills.aid);
  add(hero + '_thief', 'guide', heroName + ' · ' + drills.thief[lang].title, heroDrills.thief);
  tiers.forEach((tier, i) => {
    const names = book.heroes.filter(h => h.tier === i + 1).map(L);
    add('tier_' + tier, 'guide', L(labels.tier) + ' · ' + L(labels[tier]), names.join(' · '));
  });
  for (const [i, row] of book.clearsFor(hero, lang).entries()) {
    const verified = match?.difficulty === 'N5' && match.id === row.id;
    for (const fight of battles[row.id][hero]) {
      const title = L(encounters[fight.boss]?.name ?? combat.cogliacci);
      const { header, label, detail } = kit.equipmentRecord(row, heroName, title, fight, lang);
      add('kit_' + i + '_' + fight.boss, verified ? 'match' : 'guide', label, detail);
      if (verified) {
        const hits = fight.damage?.map(d => (d.source ? kit.target(d.source, lang) : L(combat.other)) + ' ' + d.amount);
        const uses = fight.used?.map(u => timeOf(u.time) + ' ' + item(u.item));
        if (hits) add('hits_' + fight.boss, 'match', header + ' · ' + L(combat.damage), [...hits, L(combat.note)].join('\n'));
        if (uses) add('uses_' + fight.boss, 'match', header + ' · ' + L(combat.recorded), [...uses, L(combat.note)].join('\n'));
      }
    }
    add('clear_' + i, 'guide', [heroName, L(labels.clear), '#' + row.id, row.name].join(' · '), [
      ...(row.early ? [L(labels.unlock) + ' · ' + row.early] : []),
      L(labels.levels) + ' · ' + row.skills.slice(0, 6).join(' → '),
      L(labels.earlyBuys) + ' · ' + timed(row.opening),
      L(labels.shopLog) + ' · ' + timed(row.purchases),
      L(labels.inventory) + ' · ' + row.inventory.filter(Boolean).join(' · '),
      ...(row.later ? [L(labels.later) + ' · ' + timed(row.later)] : []),
      ...(row.casts ? [L(labels.bossCasts) + ' · ' + timed(row.casts)] : []),
    ].join('\n'));
  }
  const second = summary?.final_items?.[1]?.key ?? summary?.final_items?.[0]?.key ?? null;
  for (const [key, card] of Object.entries(counters)) {
    add('counter_' + key, 'guide', [L(card.name), L(card.use)].join(' · '),
      [L(card.press), L(card.risk), second ? kit.timing(key, second, lang) : null, kit.availability(hero, key, lang),
        kit.offerUpgrade(hero, key, lang), L(combat.offer)].filter(Boolean).join('\n'));
  }
  const threat = (key, title, move) => {
    const amount = Array.isArray(move.hit) ? move.hit.join(' → ') : move.hit;
    const type = L(combat[move.type]) + (amount ? ' · N5 ' + L(combat.base) + ' ' + amount : '');
    add(key, 'guide', [title, L(move.cue), type].join(' · '),
      [L(move.play), L(counters[move.tool].name) + ' · ' + L(move.save)].filter(Boolean).join('\n'));
  };
  for (const [key, room] of Object.entries(rooms)) {
    add(key, 'guide', room.number + ' · ' + L(room.name), L(room.play));
  }
  for (const [boss, row] of Object.entries(encounters)) {
    for (const move of row.attacks) threat('boss_' + boss + '_' + move.key, L(row.name), move);
  }
  for (const key of Object.keys(drills)) {
    threat('save_' + key, drills[key][lang].title, saves[key]);
    const d = book.drillFor(key, hero, lang);
    add('move_' + key, 'guide', d.title, [d.signal, ...d.steps, d.fallback].join('\n'));
    add('check_' + key, 'guide', L(labels.reviewCheck) + ' · ' + d.title, d.check);
  }
  for (const recipe of book.recipesFor(hero, lang)) {
    add('recipe_' + recipe.key, 'guide', recipe.name, recipe.parts.join(' + '));
  }
  for (const choice of book.choicesFor(hero, lang)) {
    const pool = choice.opening ? labels.opening : labels.flex;
    add('drop_' + choice.key, 'guide', L(pool) + ' · ' + choice.name, [
      choice.early && L(labels.unlock) + ' · ' + choice.early, souvenirs.textFor(choice.key, lang), choice.detail,
    ].filter(Boolean).join('\n'));
  }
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
    route(key);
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
        [heroName, title, sample.data.since + ' – ' + sample.data.updated.slice(0, 10), ...picks].join(' · '));
    }
  }
  if (run) {
    const difficulty = match?.difficulty ? null : run.difficulty === 'infinite' ? L(labels.infinite) : run.difficulty;
    const boss = encounters[run.boss];
    const move = run.move ? drills[run.move][lang].title : L(boss?.attacks.find(m => m.key === run.attack)?.cue);
    add('reported', 'reported', L(labels.reported), [difficulty, L(stages[run.stage]), L(rooms[run.room]?.name), L(boss?.name), move, run.notes].filter(Boolean).join(' · '));
  }
  if (!match) return facts;

  const player = match.players.find(p => p.hero === hero);
  const join = values => values.filter(Boolean).join(' · ');
  const pair = (key, n) => n == null ? null : L(labels[key]) + ' ' + n;
  add('team', 'match', L(labels.team), match.players.map(p => L(book.heroFor(p.hero))).join(' · '));
  add('verified_level', 'match', L(labels.verified), match.difficulty);
  add('box_damage', 'match', heroName, pair('boxDamage', player.boxDamage));
  add('clown_damage', 'match', heroName, pair('clownDamage', player.clownDamage));
  add('outcome', 'match', L(labels.record), join([
    match.win == null ? null : L(match.win ? labels.win : labels.loss),
    match.duration == null ? null : timeOf(match.duration),
  ]));
  add('score', 'match', heroName, join([pair('level', player.level), pair('deaths', player.deaths), pair('spent', player.spent)]));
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
