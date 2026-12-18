import { nameOf } from './guide.js';

/**
 * What the game says a souvenir does, for the page and for the coach: its tooltip with the numbers filled in, the
 * numbered rows under it, what a souvenir augment adds per rarity, and which heroes can be offered it. Everything
 * here is read from the reviewed game tables (scripts/midway-souvenirs.mjs). How to play it is a separate,
 * editorial line (plays.json) and never mixed into this record.
 *
 * Keep this module free of Node dependencies: the browser loads the table with the page, the host from disk.
 * @param {typeof import('../../data/midway/catalog.json')} catalog
 * @param {typeof import('../../data/midway/souvenirs.json')} tooltips
 */
export function createSouvenirs(catalog, tooltips) {
  const heroes = Object.entries(catalog.roster);
  const offered = (key, pool, lang) => heroes.filter(([, hero]) => hero[pool].includes(key)).map(([, hero]) => nameOf(hero, lang));

  /**
   * @returns {null | { key: string, name: string, text: string, active: boolean, cooldown: string | null,
   *   mana: string | null, early: string | null, rows: Array<{ key: string, label: string, value: string }>,
   *   augments: Array<{ key: string, stats: Array<{ key: string, label: string | null, skill: boolean, tiers: Array<string | null> }>, unnamed: number }>,
   *   opening: string[], flex: string[] }}
   *   `rows` leaves out a row the game hides (its value is 0) unless an augment raises it. A stat of an augment has
   *   the label of the row it changes; a cooldown has none here (`key` is 'cooldown', `skill` says whose). `unnamed`
   *   counts the values an augment changes that the game gives no name.
   */
  function souvenirFor(key, lang) {
    if (typeof key !== 'string' || !Object.hasOwn(tooltips.souvenirs, key) || !Object.hasOwn(catalog.souvenirs, key)) return null;
    const record = tooltips.souvenirs[key];
    const raised = new Set((record.augments ?? []).flatMap(a => a.stats.map(s => s.key)));
    const rows = (record.rows ?? []).filter(r => Number.parseFloat(r.value) !== 0 || raised.has(r.key))
      .map(r => ({ key: r.key, label: nameOf(r, lang), value: r.value }));
    const augments = (record.augments ?? []).map(a => ({
      key: a.key,
      stats: a.stats.filter(s => !s.unnamed).map(s => ({
        key: s.key, label: rows.find(r => r.key === s.key)?.label ?? null, skill: s.skill === true, tiers: s.tiers,
      })),
      unnamed: a.stats.filter(s => s.unnamed).length,
    }));
    return {
      key, name: nameOf(catalog.souvenirs[key], lang), text: nameOf(record.text, lang),
      active: record.active === true, cooldown: record.cooldown ?? null, mana: record.mana ?? null,
      early: nameOf(catalog.early[key], lang) ?? null, rows, augments,
      opening: offered(key, 'opening', lang), flex: offered(key, 'flex', lang),
    };
  }
  /** The tooltip alone, as one paragraph: what the coach is told a souvenir does. */
  const textFor = (key, lang) => souvenirFor(key, lang)?.text.replace(/\s*\n+\s*/g, ' ') ?? null;
  return { souvenirFor, textFor };
}
