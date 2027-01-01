// @vitest-environment jsdom
import React from 'react';
import { readdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DOTA_CDN_BASE,
  abilityIconUrl,
  heroMiniIconUrl,
  heroPortraitUrl,
  heroSlugForAssets,
  heroRenderPath,
  itemIconUrl,
  spellOrItemIconUrl,
} from './dotaAssets';
import { DotaAbilityIcon, DotaHeroMini, DotaItemIcon } from './DotaAssetIcons';

const constantsHeroes: Record<string, { id: number; name: string; localized_name: string }> = JSON.parse(
  readFileSync(resolve(process.cwd(), 'lib/data/constants/heroes.json'), 'utf8'),
);

afterEach(cleanup);

describe('dotaAssets URL resolvers', () => {
  it('maps replay names to the portraits shipped with the replay desk and picker', () => {
    const files = new Set(readdirSync(resolve(process.cwd(), 'public/renders')));
    for (const h of Object.values(constantsHeroes)) {
      const filename = heroRenderPath(h.name).slice('/renders/'.length);
      expect(files.has(filename), h.name).toBe(true);
    }
    expect(heroRenderPath('vengeful_spirit')).toBe('/renders/vengefulspirit.webp');
    expect(heroRenderPath('queen_of_pain')).toBe('/renders/queenofpain.webp');
    expect(heroRenderPath('anti_mage')).toBe('/renders/antimage.webp');
    expect(heroSlugForAssets('constructor')).toBeNull();
  });

  it('resolves all 127 Dota 2 heroes to exact Valve CDN portrait and minimap icon URLs', () => {
    const allHeroes = Object.values(constantsHeroes);
    expect(allHeroes.length).toBeGreaterThanOrEqual(127);
    for (const h of allHeroes) {
      const expectedSlug = h.name.replace(/^npc_dota_hero_/, '');
      expect(heroSlugForAssets(expectedSlug), expectedSlug).toBe(expectedSlug);
      expect(heroSlugForAssets(h.name), h.name).toBe(expectedSlug);
      expect(heroSlugForAssets(h.localized_name), h.localized_name).toBe(expectedSlug);
      expect(heroPortraitUrl(expectedSlug)).toBe(`${DOTA_CDN_BASE}/heroes/${expectedSlug}.png`);
      expect(heroMiniIconUrl(expectedSlug)).toBe(`${DOTA_CDN_BASE}/heroes/icons/${expectedSlug}.png`);
    }
  });

  it('maps tricky replay entity keys and Valve renamed heroes to official CDN slugs', () => {
    const cases: Array<[string, string]> = [
      ['queen_of_pain', 'queenofpain'],
      ['wraith_king', 'skeleton_king'],
      ['necrophos', 'necrolyte'],
      ['outworld_destroyer', 'obsidian_destroyer'],
      ['outworld_devourer', 'obsidian_destroyer'],
      ['shadow_fiend', 'nevermore'],
      ['natures_prophet', 'furion'],
      ['zeus', 'zuus'],
      ['windranger', 'windrunner'],
      ['io', 'wisp'],
      ['clockwerk', 'rattletrap'],
      ['lifestealer', 'life_stealer'],
      ['doom', 'doom_bringer'],
      ['treant_protector', 'treant'],
      ['centaur_warrunner', 'centaur'],
      ['magnus', 'magnataur'],
      ['timbersaw', 'shredder'],
      ['underlord', 'abyssal_underlord'],
      ['vengeful_spirit', 'vengefulspirit'],
      ['anti_mage', 'antimage'],
    ];
    for (const [replayKey, cdnSlug] of cases) {
      expect(heroSlugForAssets(replayKey), replayKey).toBe(cdnSlug);
      expect(heroPortraitUrl(replayKey)).toBe(`${DOTA_CDN_BASE}/heroes/${cdnSlug}.png`);
      expect(heroMiniIconUrl(replayKey)).toBe(`${DOTA_CDN_BASE}/heroes/icons/${cdnSlug}.png`);
    }
  });

  it('returns null for non-hero entities, empty values, or unknown strings', () => {
    for (const bad of [null, undefined, '', '   ', 'roshan', 'tormentor', 'attack', 'npc_dota_goodguys_tower1_mid', 'not_a_hero']) {
      expect(heroSlugForAssets(bad as any), String(bad)).toBeNull();
      expect(heroPortraitUrl(bad as any)).toBeNull();
      expect(heroMiniIconUrl(bad as any)).toBeNull();
    }
  });

  it('normalizes item keys (stripping item_ prefix and mapping recipes) and rejects invalid/modifier keys', () => {
    expect(itemIconUrl('cyclone')).toBe(`${DOTA_CDN_BASE}/items/cyclone.png`);
    expect(itemIconUrl('item_cyclone')).toBe(`${DOTA_CDN_BASE}/items/cyclone.png`);
    expect(itemIconUrl('item_black_king_bar')).toBe(`${DOTA_CDN_BASE}/items/black_king_bar.png`);
    expect(itemIconUrl('item_recipe_cyclone')).toBe(`${DOTA_CDN_BASE}/items/recipe.png`);
    expect(itemIconUrl('recipe_force_staff')).toBe(`${DOTA_CDN_BASE}/items/recipe.png`);

    for (const bad of [null, undefined, '', 'unknown', 'none', 'attack', 'distance_jump', 'modifier_item_cyclone', 'special_bonus_unique_ursa', '../evil']) {
      expect(itemIconUrl(bad as any), String(bad)).toBeNull();
    }
  });

  it('resolves ability icon URLs and rejects modifiers, talents, attacks, items, and unknown keys', () => {
    expect(abilityIconUrl('tidehunter_ravage')).toBe(`${DOTA_CDN_BASE}/abilities/tidehunter_ravage.png`);
    expect(abilityIconUrl('ursa_overpower')).toBe(`${DOTA_CDN_BASE}/abilities/ursa_overpower.png`);

    for (const bad of [null, undefined, '', 'attack', 'distance_jump', 'item_blink', 'modifier_ursa_overpower', 'special_bonus_unique_tidehunter', 'npc_dota_creep', 'unknown']) {
      expect(abilityIconUrl(bad as any), String(bad)).toBeNull();
    }

    expect(spellOrItemIconUrl('item_blink')).toEqual({ kind: 'item', url: `${DOTA_CDN_BASE}/items/blink.png` });
    expect(spellOrItemIconUrl('blink')).toEqual({ kind: 'item', url: `${DOTA_CDN_BASE}/items/blink.png` });
    expect(spellOrItemIconUrl('silver_edge')).toEqual({ kind: 'item', url: `${DOTA_CDN_BASE}/items/silver_edge.png` });
    expect(spellOrItemIconUrl('force_staff')).toEqual({ kind: 'item', url: `${DOTA_CDN_BASE}/items/force_staff.png` });
    expect(spellOrItemIconUrl('antimage_blink')).toEqual({ kind: 'ability', url: `${DOTA_CDN_BASE}/abilities/antimage_blink.png` });
    expect(spellOrItemIconUrl('tidehunter_ravage')).toEqual({ kind: 'ability', url: `${DOTA_CDN_BASE}/abilities/tidehunter_ravage.png` });
    expect(spellOrItemIconUrl('attack')).toBeNull();
  });
});

describe('DotaAssetIcons components', () => {
  it('renders crisp icons and degrades cleanly without broken img elements on error or unknown keys', () => {
    const { container, rerender } = render(
      React.createElement(
        'div',
        null,
        React.createElement(DotaItemIcon, { itemKey: 'item_cyclone', label: "Eul's Scepter" }),
        React.createElement(DotaAbilityIcon, { abilityKey: 'tidehunter_ravage', label: 'Ravage' }),
        React.createElement(DotaAbilityIcon, { abilityKey: 'item_blink', label: 'Blink Dagger' }),
        React.createElement(DotaHeroMini, { heroKey: 'queen_of_pain', label: 'Queen of Pain' }),
        React.createElement(DotaHeroMini, { heroKey: 'roshan', label: 'Roshan' }),
        React.createElement(DotaAbilityIcon, { abilityKey: 'modifier_ursa_enrage', label: 'Enrage' }),
      ),
    );
    const imgs = container.querySelectorAll('img');
    expect(imgs).toHaveLength(4);
    expect(imgs[0].getAttribute('src')).toBe(`${DOTA_CDN_BASE}/items/cyclone.png`);
    expect(imgs[1].getAttribute('src')).toBe(`${DOTA_CDN_BASE}/abilities/tidehunter_ravage.png`);
    expect(imgs[2].getAttribute('src')).toBe(`${DOTA_CDN_BASE}/items/blink.png`);
    expect(imgs[3].getAttribute('src')).toBe(`${DOTA_CDN_BASE}/heroes/icons/queenofpain.png`);

    // Simulate CDN error on decorative icon (alt=""): collapses to aria-hidden placeholder without empty role="img".
    fireEvent.error(imgs[0]);
    const missing = container.querySelector('.cx-img-missing')!;
    expect(missing).toBeTruthy();
    expect(missing.getAttribute('aria-hidden')).toBe('true');
    expect(missing.getAttribute('role')).toBeNull();

    // Named icon with alt falls back with accessible role="img".
    rerender(React.createElement(DotaItemIcon, { itemKey: 'blink', alt: 'Blink Dagger' }));
    fireEvent.error(container.querySelector('img')!);
    const namedMissing = container.querySelector('.cx-img-missing')!;
    expect(namedMissing.getAttribute('role')).toBe('img');
    expect(namedMissing.getAttribute('aria-label')).toBe('Blink Dagger');
  });
});
