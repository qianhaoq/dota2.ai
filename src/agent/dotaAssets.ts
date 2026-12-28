/**
 * Pure Valve Dota 2 CDN asset URL helpers (CSP-whitelisted `cdn.cloudflare.steamstatic.com`).
 * Maps all 127 replay hero keys, internal slugs, items, and abilities to official Dota 2 PNGs,
 * returning `null` for unknown/missing/modifier/non-icon keys so UI components never fire 404s.
 */
import { heroByKey } from '../../packages/review-engine/src/staticHeroes.js';

export const DOTA_CDN_BASE = 'https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react';

/** Official English renames / alternate replay keys not directly equal to `static-heroes.json` `nameEn`. */
const HERO_ASSET_ALIASES: Record<string, string> = {
  outworld_destroyer: 'obsidian_destroyer',
  outworld_devourer: 'obsidian_destroyer',
  obsidian_destroyer: 'obsidian_destroyer',
  pit_lord: 'abyssal_underlord',
  pitlord: 'abyssal_underlord',
  underlord: 'abyssal_underlord',
  abyssal_underlord: 'abyssal_underlord',
  wraith_king: 'skeleton_king',
  skeleton_king: 'skeleton_king',
  necrophos: 'necrolyte',
  necrolyte: 'necrolyte',
  shadow_fiend: 'nevermore',
  nevermore: 'nevermore',
  natures_prophet: 'furion',
  nature_s_prophet: 'furion',
  furion: 'furion',
  zeus: 'zuus',
  zuus: 'zuus',
  windranger: 'windrunner',
  windrunner: 'windrunner',
  io: 'wisp',
  wisp: 'wisp',
  clockwerk: 'rattletrap',
  rattletrap: 'rattletrap',
  lifestealer: 'life_stealer',
  life_stealer: 'life_stealer',
  doom: 'doom_bringer',
  doom_bringer: 'doom_bringer',
  treant_protector: 'treant',
  treant: 'treant',
  centaur_warrunner: 'centaur',
  centaur: 'centaur',
  magnus: 'magnataur',
  magnataur: 'magnataur',
  timbersaw: 'shredder',
  shredder: 'shredder',
  vengeful_spirit: 'vengefulspirit',
  vengefulspirit: 'vengefulspirit',
  queen_of_pain: 'queenofpain',
  queenofpain: 'queenofpain',
  anti_mage: 'antimage',
  antimage: 'antimage',
};

const SAFE_SLUG_RE = /^[a-z0-9_]+$/;
const NON_ICON_KEYS = new Set([
  '',
  'unknown',
  'none',
  'empty',
  'attack',
  'attacks',
  'distance_jump',
  'dota_unknown',
  'dota_base_ability',
  'generic_hidden',
  'attribute_bonus',
  'plus_high_five',
  'plus_guild_banner',
]);

/**
 * Resolve any replay hero key (`queen_of_pain`, `outworld_destroyer`, `wraith_king`),
 * `npc_dota_hero_*` internal name, or English name to its exact Valve CDN filename slug.
 * Returns `null` for non-heroes (`roshan`, `tower`, `attack`, empty, unknown).
 */
export function heroSlugForAssets(key: string | null | undefined): string | null {
  if (typeof key !== 'string') return null;
  const raw = key.trim();
  if (!raw) return null;
  const direct = heroByKey(raw);
  if (direct?.internalSlug) return direct.internalSlug;
  const normalized = raw.toLowerCase().replace(/^npc_dota_hero_/, '').replace(/[\s'-]+/g, '_');
  return Object.hasOwn(HERO_ASSET_ALIASES, normalized) ? HERO_ASSET_ALIASES[normalized] : null;
}

/** The replay entity class and the bundled filename can differ by word boundaries or an old Valve name. */
export function heroRenderPath(key: string): string {
  return `/renders/${encodeURIComponent(heroSlugForAssets(key) ?? key)}.webp`;
}

/** 16:9 Valve hero portrait (`256×144`), or `null` when `key` is not a known Dota 2 hero. */
export function heroPortraitUrl(key: string | null | undefined): string | null {
  const slug = heroSlugForAssets(key);
  return slug ? `${DOTA_CDN_BASE}/heroes/${slug}.png` : null;
}

/** 32×32 Valve hero minimap icon, or `null` when `key` is not a known Dota 2 hero. */
export function heroMiniIconUrl(key: string | null | undefined): string | null {
  const slug = heroSlugForAssets(key);
  return slug ? `${DOTA_CDN_BASE}/heroes/icons/${slug}.png` : null;
}

/** 88×64 Valve item icon (strips `item_` prefix; maps `recipe_*` to `recipe`), or `null` for unknown/modifiers. */
export function itemIconUrl(key: string | null | undefined): string | null {
  if (typeof key !== 'string') return null;
  const raw = key.trim().toLowerCase();
  if (!raw || raw.startsWith('modifier_') || raw.startsWith('special_bonus_')) return null;
  const stripped = raw.replace(/^item_/, '');
  if (!stripped || NON_ICON_KEYS.has(stripped) || !SAFE_SLUG_RE.test(stripped)) return null;
  const slug = stripped.startsWith('recipe_') ? 'recipe' : stripped;
  return `${DOTA_CDN_BASE}/items/${slug}.png`;
}

/** 128×128 Valve ability icon, or `null` for items, modifiers, talents (`special_bonus_*`), attacks, or unknown keys. */
export function abilityIconUrl(key: string | null | undefined): string | null {
  if (typeof key !== 'string') return null;
  const clean = key.trim().toLowerCase();
  if (
    !clean
    || NON_ICON_KEYS.has(clean)
    || clean.startsWith('item_')
    || clean.startsWith('modifier_')
    || clean.startsWith('special_bonus_')
    || clean.startsWith('npc_')
    || !SAFE_SLUG_RE.test(clean)
  ) {
    return null;
  }
  return `${DOTA_CDN_BASE}/abilities/${clean}.png`;
}

/** Bare item slugs emitted without `item_` prefix by replay tools (gap closers, damage sources, ready-not-cast). */
const BARE_ITEM_KEYS = new Set([
  'blink', 'overwhelming_blink', 'swift_blink', 'arcane_blink',
  'force_staff', 'hurricane_pike', 'invis_sword', 'shadow_blade', 'silver_edge', 'harpoon',
  'black_king_bar', 'blade_mail', 'shivas_guard', 'radiance', 'mjollnir', 'maelstrom',
  'dagon', 'dagon_2', 'dagon_3', 'dagon_4', 'dagon_5',
  'orchid', 'bloodthorn', 'sheepstick', 'cyclone', 'wind_waker', 'ethereal_blade',
  'spirit_vessel', 'urn_of_shadows', 'diffusal_blade', 'disperser', 'nullifier',
  'heavens_halberd', 'rod_of_atos', 'gungir', 'meteor_hammer', 'lotus_orb',
  'crimson_guard', 'pipe', 'mekansm', 'guardian_greaves', 'glimmer_cape', 'ghost',
  'solar_crest', 'pavise', 'sphere', 'manta', 'satanic', 'mask_of_madness', 'armlet',
  'hand_of_midas', 'refresher', 'smoke_of_deceit', 'dust', 'tpscroll',
  'travel_boots', 'travel_boots_2', 'phase_boots', 'power_treads', 'arcane_boots',
  'tranquil_boots', 'boots_of_bearing', 'ancient_janggo', 'helm_of_the_dominator',
  'helm_of_the_overlord', 'witch_blade', 'devastator', 'phylactery', 'angels_demise',
  'bloodstone', 'eternal_shroud', 'mage_slayer', 'abyssal_blade', 'basher', 'bfury',
  'desolator', 'butterfly', 'assault', 'heart', 'octarine_core', 'aeon_disk',
  'veil_of_discord', 'bottle', 'magic_wand', 'magic_stick', 'soul_ring', 'faerie_fire',
  'tango', 'clarity', 'flask', 'enchanted_mango', 'orb_of_corrosion', 'orb_of_venom',
]);

/** Resolve a replay combat/cast key that may be either an item (with or without `item_` prefix) or a hero ability. */
export function spellOrItemIconUrl(key: string | null | undefined): { kind: 'item' | 'ability'; url: string } | null {
  if (typeof key !== 'string') return null;
  const clean = key.trim().toLowerCase();
  if (!clean) return null;
  if (clean.startsWith('item_') || BARE_ITEM_KEYS.has(clean)) {
    const url = itemIconUrl(clean);
    return url ? { kind: 'item', url } : null;
  }
  const url = abilityIconUrl(clean);
  return url ? { kind: 'ability', url } : null;
}
