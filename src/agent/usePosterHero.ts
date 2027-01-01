/**
 * Tell the poster design system which hero a page is about: the hero's colours go on the document while the page
 * is up, and every root of the app reads them (src/styles/tokens.css: `--hero: var(--dota2ai-hero, …)`), a modal
 * opened over the page included. Follows the active Daylight/Dark appearance theme automatically.
 */
import { useEffect } from 'react';
import { posterVars, type ThemeMode } from './heroHue';
import { useTheme } from '../coach/themeStore';

const activeOwner = new WeakMap<HTMLElement, symbol>();

/**
 * Put a hero's colours on the document; the returned function takes them off again. No hero: nothing is set,
 * and the site's own default (the brand's colours) shows.
 */
export function applyHeroColours(
  doc: Document | null | undefined,
  hero: string | null | undefined,
  theme: ThemeMode = 'light',
): () => void {
  const root = doc?.documentElement;
  const vars = hero ? posterVars(hero, theme) : null;
  if (!root || !vars) return () => {};
  const token = Symbol('posterHero');
  activeOwner.set(root, token);
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  return () => {
    // Only take off if no later mount has superseded our hero palette on this root.
    if (activeOwner.get(root) !== token) return;
    activeOwner.delete(root);
    for (const [name, value] of Object.entries(vars)) if (root.style.getPropertyValue(name) === value) root.style.removeProperty(name);
  };
}

/** The page is about this hero (`beastmaster`), or about none. */
export function usePosterHero(hero: string | null | undefined): void {
  const theme = useTheme();
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    return applyHeroColours(document, hero, theme);
  }, [hero, theme]);
}
