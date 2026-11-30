/**
 * 5v5 draft team structure profile from Valve/OpenDota static hero & patch ability data (PR-08).
 *
 * Pure, deterministic, facts only — no subjective draft judgments or win-rate fabrication.
 * Unknown metadata stays `null` (never 0 or guessed).
 */
import { createRequire } from 'node:module';
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { THREAT_TAGS } from '../data/reference/knowledge.js';

const require = createRequire(import.meta.url);
const HEROES_CONST = require('../data/constants/heroes.json');
const ALL_ABILITIES = require('../data/constants/abilities.json');
const HERO_CONST_BY_ID = new Map(Object.values(HEROES_CONST).map((h) => [h.id, h]));

const ATTR_KEY = { str: 'strength', agi: 'agility', int: 'intelligence', all: 'universal' };
const DMG_KEY = { P: 'physical', M: 'magical', U: 'pure' };
const TRACKED_ROLES = ['Carry', 'Initiator', 'Disabler', 'Nuker', 'Pusher', 'Support', 'Durable', 'Escape'];

function behaviorsOf(abilityId) {
  const b = ALL_ABILITIES[abilityId]?.behavior;
  return Array.isArray(b) ? b : typeof b === 'string' ? [b] : [];
}

/**
 * Summarize structural traits for one team's hero keys (`['axe', 'lion', ...]`).
 * @param {string[]} heroKeys
 * @param {ReturnType<import('./patchData.js').patchForGame>} pd
 * @param {'en' | 'zh'} lang
 */
export function buildTeamStructure(heroKeys, pd, lang = 'en') {
  const missingHeroMeta = [];
  let melee = 0;
  let ranged = 0;
  let attackUnknown = false;
  const attackRangeBuckets = { melee: [], short_ranged_under_500: [], long_ranged_500_plus: [] };
  let rangeUnknown = false;
  const attrs = { strength: 0, agility: 0, intelligence: 0, universal: 0 };
  let attrUnknown = false;
  const dmgAbilities = { physical: 0, magical: 0, pure: 0 };
  let abilitiesUnknown = false;
  const bkbPiercing = [];
  const roleMap = Object.fromEntries(TRACKED_ROLES.map((r) => [r.toLowerCase(), []]));
  const traitMap = Object.fromEntries(Object.keys(THREAT_TAGS).map((t) => [t, []]));

  for (const k of heroKeys) {
    const info = heroByKey(k);
    const c = info?.id != null ? HERO_CONST_BY_ID.get(info.id) ?? null : null;
    if (!c) {
      missingHeroMeta.push(k);
      attackUnknown = true;
      rangeUnknown = true;
      attrUnknown = true;
    } else {
      const at = typeof c.attack_type === 'string' ? c.attack_type.toLowerCase() : null;
      if (at === 'melee') {
        melee += 1;
        attackRangeBuckets.melee.push(k);
      } else if (at === 'ranged') {
        ranged += 1;
        if (Number.isFinite(c.attack_range)) {
          if (c.attack_range >= 500) attackRangeBuckets.long_ranged_500_plus.push(k);
          else attackRangeBuckets.short_ranged_under_500.push(k);
        } else {
          rangeUnknown = true;
        }
      } else {
        attackUnknown = true;
        rangeUnknown = true;
      }

      const attr = ATTR_KEY[c.primary_attr];
      if (attr) attrs[attr] += 1;
      else attrUnknown = true;

      if (Array.isArray(c.roles)) {
        for (const r of TRACKED_ROLES) {
          if (c.roles.includes(r)) roleMap[r.toLowerCase()].push(k);
        }
      }
    }

    const slug = info?.internalSlug ?? k;
    for (const [tag, list] of Object.entries(THREAT_TAGS)) {
      if (list.includes(slug)) traitMap[tag].push(k);
    }

    const abList = info?.id != null && pd?.heroAbilities ? pd.heroAbilities(info.id) : null;
    if (!Array.isArray(abList)) {
      abilitiesUnknown = true;
    } else {
      for (const ab of abList) {
        const dk = DMG_KEY[ab.dmg];
        if (dk) dmgAbilities[dk] += 1;
        if (ab.pierces === true) {
          const beh = behaviorsOf(ab.id);
          // Exclude pure passive non-disable abilities (e.g. cleave, auras) while keeping active spells
          // (including Hidden-flagged spells like Sun Strike / Scepter spells) and strong-dispel bashes.
          if (beh.includes('Passive') && ab.dispel !== 'strong') continue;
          bkbPiercing.push({
            hero: k,
            ability: ab.id,
            name: ab[lang] ?? ab.en ?? ab.id,
            ...(ab.ult ? { ultimate: true } : {}),
            ...(ab.dispel ? { dispel: ab.dispel } : {}),
            ...(ab.granted_by ? { granted_by: ab.granted_by } : {}),
          });
        }
      }
    }
  }

  // Keep only non-empty role/trait buckets so the tool payload stays compact.
  const valveRoles = Object.fromEntries(Object.entries(roleMap).filter(([, list]) => list.length > 0));
  const curatedTraits = Object.fromEntries(Object.entries(traitMap).filter(([, list]) => list.length > 0));

  return {
    melee_count: attackUnknown ? null : melee,
    ranged_count: attackUnknown ? null : ranged,
    attack_range_profile: rangeUnknown ? null : attackRangeBuckets,
    primary_attributes: attrUnknown ? null : attrs,
    damage_profile_abilities: abilitiesUnknown ? null : dmgAbilities,
    bkb_piercing_abilities: abilitiesUnknown ? null : bkbPiercing,
    valve_roles: missingHeroMeta.length ? null : valveRoles,
    curated_traits: curatedTraits,
    ...(missingHeroMeta.length ? { missing_hero_metadata: missingHeroMeta } : {}),
  };
}
