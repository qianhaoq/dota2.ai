/**
 * Tell the poster look (#633) which hero a page is about: the hero's colours go on the document while the page
 * is up, and every root of the app reads them (src/styles/tokens.css: `--hero: var(--dota2ai-hero, …)`), a modal
 * opened over the page included. With the look off nothing is set.
 */
import { useEffect } from 'react';
import { useFlags } from '../v2/FlagsProvider';
import { posterVars } from './heroHue';

/**
 * Put a hero's colours on the document; the returned function takes them off again. No hero: nothing is set,
 * and the look's own default (the brand's colours) shows.
 */
export function applyHeroColours(doc: Document | null | undefined, hero: string | null | undefined): () => void {
  const root = doc?.documentElement;
  const vars = hero ? posterVars(hero) : null;
  if (!root || !vars) return () => {};
  for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  return () => {
    // Only what is still ours: a page mounted after this one may have set its own hero already.
    for (const [name, value] of Object.entries(vars)) if (root.style.getPropertyValue(name) === value) root.style.removeProperty(name);
  };
}

/** The page is about this hero (`beastmaster`), or about none. */
export function usePosterHero(hero: string | null | undefined): void {
  const on = useFlags().ui_poster;
  useEffect(() => {
    if (!on || typeof document === 'undefined') return undefined;
    return applyHeroColours(document, hero);
  }, [on, hero]);
}
