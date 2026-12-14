// Each pair is a branch and a stopping node. Costs, unlocks and gains are
// taken from the pinned tree. Only the order is editorial.
export const paths = ['power', 'resources', 'attack', 'spells', 'survival', 'shop', 'discounts', 'fortune'];
export const goals = ['balanced', 'lives', 'attack', 'spells', 'shop', 'fortune'];

export function price(tree, points) {
  return tree.base * points + tree.step * points * (points - 1) / 2;
}

/**
 * A reset lets players switch paths. Don't silently spend spare points on
 * temporary nodes. Keep the next prerequisite and the exact shortfall visible.
 * @param {typeof import('../../data/midway/catalog.json').exchange} tree
 * @param {string} main
 * @param {number} points
 * @param {string} [goal]
 */
export function planUpgrades(tree, main, points, goal = 'balanced') {
  if (!goals.includes(goal) || !['attack', 'spells'].includes(main) || !Number.isInteger(points) || points < 0) return null;
  const core = goal === 'attack' || goal === 'spells' ? goal : main;
  const life = ['resources', 4], start = ['power', 4], build = [core, 4], roll = ['shop', 5], luck = ['fortune', 4];
  const route = [
    ...({
      balanced: [],
      lives: [life, ['survival', 2], ['resources', 8], ['discounts', 4]],
      attack: [build, start, [core, 8]],
      spells: [build, start, [core, 8]],
      shop: [roll, start, ['shop', 7]],
      fortune: [luck, roll, start, ['fortune', 8]],
    })[goal],
    life, start, build, roll, luck, ['survival', 2], [core, 8], ['power', 6],
    ['shop', 7], ['discounts', 4], ['survival', 8], ['resources', 8],
    ['power', 8], ['shop', 8], ['fortune', 8], ['discounts', 8], [core === 'attack' ? 'spells' : 'attack', 8],
  ];
  const counts = Object.fromEntries(paths.map(k => [k, 0]));
  let spent = 0;
  const groups = [];
  for (const [key, stop] of route) {
    const path = String(key);
    const first = counts[path] + 1;
    for (let i = first; i <= stop; i++) {
      const node = tree.paths[path][i - 1];
      const target = spent + node.cost;
      if (target > points) {
        if (counts[path] >= first) groups.push({ path, first, last: counts[path], spent });
        const next = { path, index: i, node, target, cogs: price(tree, target) - price(tree, points) };
        return { groups, counts, next, spent, core };
      }
      spent = target;
      counts[path] = i;
    }
    if (counts[path] >= first) groups.push({ path, first, last: counts[path], spent });
  }
  return spent === points ? { groups, counts, next: null, spent, core } : null;
}
