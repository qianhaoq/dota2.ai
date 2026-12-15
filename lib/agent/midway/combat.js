import { nameOf } from './guide.js';

// All inputs come from the reviewed game tables. Targets use the same IDs
// as the local icon sheets. A dual-skill augment occupies ONE socket.
export function createCombat(catalog, augments, combat) {
  function target(id, lang) {
    const key = id.slice(2);
    const source = id.startsWith('s-') ? catalog.souvenirs[key]
      : id.startsWith('a-') ? catalog.skills[key] : catalog.items[key] ?? catalog.parts[key];
    return nameOf(source ?? augments.extra[id], lang);
  }
  function gem(id, lang) {
    const { targets, effect, values } = augments.options[id];
    const skill = targets.map(k => target(k, lang)).join(' / ');
    const perk = nameOf(augments.effects[effect], lang);
    return { targets, skill, perk, values, label: [skill, perk].filter(Boolean).join(' · ') };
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
  return { target, gem, availability, offerUpgrade, timing };
}
