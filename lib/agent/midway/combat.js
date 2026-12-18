import { nameOf, timeOf } from './guide.js';

// All inputs come from the reviewed game tables. Targets use the same IDs
// as the local icon sheets. A dual-skill augment occupies ONE socket.
export function createCombat(catalog, augments, combat) {
  function target(id, lang) {
    const key = id.slice(2);
    const source = id.startsWith('s-') ? catalog.souvenirs[key]
      : id.startsWith('a-') ? catalog.skills[key] : catalog.items[key] ?? catalog.parts[key];
    const resolved = source ?? augments.extra[id];
    return resolved ? nameOf(resolved, lang) : '';
  }
  function gem(id, lang) {
    const entry = augments.options[id];
    if (!entry) {
      return { targets: [], skill: '', perk: `#${id}`, values: undefined, label: `#${id}`, unknown: true };
    }
    const { targets, effect, values, retired, unread } = entry;
    const skill = targets.map(k => target(k, lang)).join(' / ');
    // A recorded run can hold an augment the game has since removed: name it, and say so. One whose values the
    // game has restructured carries no numbers until they are read again, and says that.
    const note = retired ? combat.retired : unread ? combat.unread : null;
    const effectRow = augments.effects[effect];
    const perk = (effectRow ? nameOf(effectRow, lang) : String(effect ?? '')) + (note ? ' (' + nameOf(note, lang) + ')' : '');
    return { targets, skill, perk, values, label: [skill, perk].filter(Boolean).join(' · '), unknown: false };
  }
  // Keep the coach's evidence text and the UI's exact citation match in sync.
  // Never substitute the hero's suggested items for the observed inventory.
  function equipmentRecord(run, heroName, bossName, fight, lang) {
    const pieces = fight.items.map(({ key, sockets }) => {
      const perks = sockets?.filter(Boolean).map(s => nameOf(combat.rarity[s.rank - 1], lang) + ' · ' + gem(s.id, lang).label
        + (s.penalty ? ' (' + gem(s.penalty, lang).label + ')' : ''));
      return target('i-' + key, lang) + (!perks ? ' — ' + nameOf(combat.missed, lang) : perks.length ? ' — ' + perks.join(', ') : '');
    });
    const header = ['#' + run.id, heroName, run.name, bossName, timeOf(fight.time)].join(' · ');
    return { header, label: header + ' · ' + nameOf(combat.snapshot, lang), detail: pieces.join('\n') };
  }
  // A component in a recipe and a discounted offer aren't promises that
  // the basic item will appear as a separate entry in this hero's shop.
  function availability(hero, tool, lang) {
    const { store, antiques } = catalog.roster[hero];
    if (store.includes(tool)) return target('i-' + tool, lang) + ' · ' + nameOf(combat.pool, lang) + ' / ' + nameOf(combat.deal, lang);
    const upgrades = [...store, ...antiques].filter(k =>
      tool === 'blink' ? k.endsWith('_blink') : tool === 'cyclone' ? k === 'wind_waker'
      : tool === 'force_staff' ? k === 'hurricane_pike' || k === 'dc_force_boots' : k === tool);
    return [
      nameOf(combat.deal, lang) + ' · ' + target('i-' + tool, lang),
      upgrades.length ? nameOf(combat.pool, lang) + ' · ' + upgrades.map(k => target('i-' + k, lang)).join(' / ') : '',
    ].filter(Boolean).join(' · ');
  }
  function offerUpgrade(hero, tool, lang) {
    const key = catalog.offerUpgrades[tool]?.[hero];
    return key ? nameOf(combat.upgrade, lang) + ' · ' + target('i-' + key, lang) : '';
  }
  function timing(tool, second, lang) {
    const included = tool === second || (tool === 'cyclone' && second === 'wind_waker');
    return nameOf(included ? combat.priority : combat.swap, lang).replace('@', target('i-' + second, lang));
  }
  return { target, gem, equipmentRecord, availability, offerUpgrade, timing };
}
