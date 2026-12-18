// Last complete UTC day covered by the pinned game snapshot. Steam posts
// have date-only precision, so keep notices from the current day visible.
// The pin is from 2026-12-18 02:40 UTC: the day before is the last whole one.
export const CHECKED_ON = '2026-12-17';
export const fieldSlug = key => ({ shredder: 'timbersaw', windrunner: 'windranger' }[key] ?? key.replaceAll('_', '-'));
const text = (en, zh, ru, es) => ({ en, zh, ru, es });
export const nameOf = (record, lang) => record?.[lang] ?? record?.en;

export const roles = {
  front: text('Frontline', '前排', 'Передняя линия', 'Frente'),
  clear: text('Wave clear', '清场', 'Зачистка', 'Oleadas'),
  damage: text('Boss damage', '打首领', 'Урон по боссу', 'Daño al jefe'),
  support: text('Support', '支援', 'Поддержка', 'Apoyo'),
};

export const tiers = ['easy', 'medium', 'hard'];
export const finalStage = stage => stage === 'finale' || stage === 'encore';

export const stages = {
  rooms: text('Waves', '小怪关', 'Волны', 'Oleadas'),
  shop: text('Shop', '商店', 'Лавка', 'Tienda'),
  first: text('First boss', '第一幕首领', 'Первый босс', 'Primer jefe'),
  second: text('Second boss', '第二幕首领', 'Второй босс', 'Segundo jefe'),
  finale: text('Grand Finale', '盛大终场', 'Финал', 'Gran final'),
  encore: text('Encore', '安可', 'На бис', 'Bis'),
};

export const timeOf = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');

/**
 * Both the host and browser read the same catalog and editorial copy.
 * The host loads the JSON from disk on first use. The browser gets it
 * with the lazy route. Keep this module free of Node dependencies.
 * @param {typeof import('../../data/midway/catalog.json')} catalog
 * @param {typeof import('../../data/midway/plans.json')} plans
 * @param {typeof import('../../data/midway/plays.json')} plays
 * @param {typeof import('../../data/midway/heroes.json')} notes
 * @param {typeof import('../../data/midway/clears.json')} clears
 * @param {typeof import('../../data/midway/drills.json')} drills
 */
export function createGuide(catalog, plans, plays, notes, clears, drills) {
  const heroes = Object.entries(catalog.roster).map(([key, hero]) => ({
    key, id: hero.id, en: hero.en, zh: hero.zh, role: plans[key].role, aliases: plans[key].aliases,
    tier: notes[key].tier, core: notes[key].core,
  }));
  const heroFor = key => heroes.find(h => h.key === key);
  const heroById = id => heroes.find(h => h.id === id);
  const early = (key, lang) => nameOf(catalog.early[key], lang) ?? null;
  const itemKeys = new Map(Object.entries(catalog.items).map(([key, v]) => [v.id, key]));
  /** A roll is a subset of this hero's souvenir pools. Only these engine keys
   * may be shared, carried into Q&A, or expanded into reference text.
   * @returns {string[]} */
  function rollFor(hero, keys) {
    if (!heroFor(hero) || !Array.isArray(keys)) return [];
    const { opening, flex } = catalog.roster[hero];
    const pool = [...opening, ...flex];
    return [...new Set(keys.slice(0, pool.length).filter(k => pool.includes(k)))];
  }
  /** @returns {Array<{ key: string, name: string, detail: string, opening: boolean, early: string | null }>} */
  function choicesFor(hero, lang) {
    if (!heroFor(hero)) return [];
    const { opening, flex } = catalog.roster[hero];
    return [...opening, ...flex].map(key => ({
      key, name: nameOf(catalog.souvenirs[key], lang), detail: nameOf(plays[key], lang),
      opening: opening.includes(key), early: early(key, lang),
    }));
  }
  /** @returns {Array<{ key: string, name: string, parts: string[] }>} */
  function recipesFor(hero, lang) {
    if (!heroFor(hero)) return [];
    const name = key => nameOf(catalog.items[key], lang);
    return catalog.roster[hero].antiques.map(key => ({
      key, name: name(key), parts: catalog.items[key].parts.map(name),
    }));
  }
  const gameFiles = 'https://github.com/SteamTracking/GameTracking-Dota2/blob/' + catalog.revision + '/game/';
  // Each observation belongs to one public clear. Keep the souvenir, order
  // and purchases together, even when another run has a more complete log.
  /** @returns {Array<{ id: string, duration: number, team: string[], souvenir: string, name: string,
   *  use: string, early: string | null, skills: string[], skillIds: number[], purchases: Array<{time: number, name: string}>,
   *  opening: Array<{time: number, name: string}>, later: Array<{time: number, name: string}> | null,
   *  inventory: Array<string | null>, casts: Array<{time: number, name: string}> | null }>} */
  function clearsFor(hero, lang) {
    if (!heroFor(hero)) return [];
    const order = plans[hero].souvenirs;
    const rank = key => order.includes(key) ? order.indexOf(key) : order.length;
    return Object.entries(clears).flatMap(([id, row]) => {
      const observed = row.players[hero];
      if (!observed?.souvenir) return [];
      const item = k => nameOf(catalog.items[k] ?? catalog.parts[k], lang);
      const timed = (list, source) => list?.map(([time, k]) => ({ time, name: nameOf(source[k], lang) })) ?? null;
      return [{
        id, duration: row.duration, team: Object.keys(row.players).map(k => nameOf(heroFor(k), lang)),
        souvenir: observed.souvenir, name: nameOf(catalog.souvenirs[observed.souvenir], lang),
        use: nameOf(plays[observed.souvenir], lang), early: early(observed.souvenir, lang),
        skills: observed.skills.map(k => nameOf(catalog.skills[k], lang)),
        skillIds: observed.skills.slice(0, 6),
        purchases: observed.purchases.map(([time, k]) => ({ time, name: item(k) })),
        opening: observed.opening.map(([time, k]) => ({ time, name: item(k) })),
        inventory: observed.inventory.map(k => k ? item(k) : null),
        later: timed(observed.later, catalog.souvenirs), casts: timed(observed.casts, catalog.skills),
      }];
    }).sort((a, b) => rank(a.souvenir) - rank(b.souvenir));
  }

  function drillFor(key, hero, lang) {
    if (typeof key !== 'string' || !Object.hasOwn(drills, key) || !heroFor(hero)) return null;
    const drill = drills[key];
    const [, escape, aid, , thief] = notes[hero][lang];
    return {
      ...drill[lang], skill: key === 'rescue' ? aid : key === 'thief' ? thief : escape,
      match: drill.match, time: drill.time,
      source: gameFiles + 'dota_addons/dark_carnival/scripts/npc/npc_abilities_cogliacci_boss.txt#L' + drill.lines,
    };
  }
  function loadoutFor(hero, roll, build) {
    const plan = plans[hero];
    const [first, second] = plan.souvenirs;
    const preferred = roll.includes(second) && !roll.includes(first) ? 1 : 0;
    const active = build === first ? 0 : build === second ? 1 : preferred;
    return {
      active, preferred, shared: active === preferred ? null : plan.souvenirs[active],
      core: (active && plan.alternateCore) || notes[hero].core,
    };
  }

  /** The browser and the advisor see the same loadout. Never join a PvP build into the event. */
  function guideFor(key, lang, alternateItems = false) {
    const hero = heroFor(key);
    if (!hero) return null;
    const route = plans[key];
    const [opening, alternate, boss] = route[lang];
    const [challenge, escape, aid, skillPlan, thief] = notes[key][lang];
    const item = k => nameOf(catalog.items[k], lang);
    const items = alternateItems ? route.alternative : route.items;
    const antique = catalog.items[items[2]];
    return {
      hero: nameOf(hero, lang), role: nameOf(roles[route.role], lang),
      primary: nameOf(catalog.souvenirs[route.souvenirs[0]], lang),
      pivot: nameOf(catalog.souvenirs[route.souvenirs[1]], lang),
      opening, alternate, boss, challenge, escape, aid, skillPlan, thief,
      items: items.map(item), parts: antique.parts.map(item),
    };
  }
  return { heroes, heroFor, heroById, itemKeys, choicesFor, rollFor, loadoutFor, recipesFor, guideFor, clearsFor, drillFor };
}
