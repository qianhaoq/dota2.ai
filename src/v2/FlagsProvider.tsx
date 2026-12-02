import React, { createContext, useContext, useEffect, useMemo } from 'react';
import { useLocation } from 'react-router-dom';
import { parseFfOverride, previewOnly, resolveFlags, type Flags } from './flags';

const FlagsContext = createContext<Flags | null>(null);

/** Where a tab keeps the preview flags it chose by URL, so the look survives a link that drops the query. */
export const PREVIEW_STORE_KEY = 'dota2ai.ff.preview';
/** The attribute on the document that the poster look's styles hang on (src/styles/tokens.css). */
export const LOOK_ATTRIBUTE = 'data-dota2ai-look';
/**
 * The poster look's type: one family for Latin and one for Chinese. Asked for only while the look is on, so the
 * current look pays nothing for it; where the sheet cannot load (some networks, a host's policy) the stack falls
 * back to the system's fonts.
 */
export const POSTER_FONTS_HREF = 'https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400..800&family=Noto+Sans+SC:wght@400;500;700;900&display=swap';
const POSTER_FONTS_MARK = 'data-dota2ai-fonts';
/**
 * The browser tab's icon in the poster look: the site's mark (scripts/brand-assets.mjs). Only the icon link the
 * site's own page marks as its own (index.html) is touched — hosted in another app's page (DSH) there is none,
 * and that app's icon is not ours to change.
 */
export const POSTER_ICON_HREF = '/brand/icon-64.png';
const ICON_MARK = 'data-dota2ai-icon';
const ICON_WAS = 'data-dota2ai-icon-was';

function applyIcon(doc: Document, poster: boolean): void {
  const link = doc.head?.querySelector<HTMLLinkElement>(`link[${ICON_MARK}]`);
  if (!link) return;
  const was = link.getAttribute(ICON_WAS);
  if (poster && was == null) {
    link.setAttribute(ICON_WAS, JSON.stringify([link.getAttribute('href') ?? '', link.getAttribute('type') ?? '']));
    link.setAttribute('type', 'image/png');
    link.setAttribute('href', POSTER_ICON_HREF);
  } else if (!poster && was != null) {
    let before: unknown = null;
    try { before = JSON.parse(was); } catch { before = null; }
    const [href, type] = Array.isArray(before) ? before : ['', ''];
    if (typeof href === 'string' && href) link.setAttribute('href', href);
    if (typeof type === 'string' && type) link.setAttribute('type', type); else link.removeAttribute('type');
    link.removeAttribute(ICON_WAS);
  }
}

/** Say on the document which look is on; with the poster look, ask for its fonts once and show its tab icon. */
export function applyLook(doc: Document | null | undefined, poster: boolean): void {
  const root = doc?.documentElement;
  if (!doc || !root) return;
  applyIcon(doc, poster);
  if (!poster) {
    root.removeAttribute(LOOK_ATTRIBUTE);
    return;
  }
  root.setAttribute(LOOK_ATTRIBUTE, 'poster');
  if (doc.head && !doc.head.querySelector(`link[${POSTER_FONTS_MARK}="poster"]`)) {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = POSTER_FONTS_HREF;
    link.setAttribute(POSTER_FONTS_MARK, 'poster');
    doc.head.appendChild(link);
  }
}

/**
 * The preview flags this tab has chosen: what it kept, with what this URL asks laid over it.
 * Session storage can be missing or refuse (private windows, embedded hosts): then the URL alone counts.
 */
export function rememberPreview(search: string, store: Pick<Storage, 'getItem' | 'setItem'> | null): Partial<Flags> {
  let kept: Partial<Flags> = {};
  try {
    const raw = store?.getItem(PREVIEW_STORE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') kept = previewOnly(parsed as Partial<Flags>);
  } catch {
    kept = {};
  }
  const asked = previewOnly(parseFfOverride(new URLSearchParams(search.replace(/^\?/, '')).get('ff')));
  if (!Object.keys(asked).length) return kept;
  const next = { ...kept, ...asked };
  try {
    store?.setItem(PREVIEW_STORE_KEY, JSON.stringify(next));
  } catch {
    // Not kept: the flag still holds for this page through the URL.
  }
  return next;
}

function sessionStore(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

/** Resolves flags from build env + current route + (allowed) ?ff= override. */
export const FlagsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname, search } = useLocation();
  const flags = useMemo(
    () =>
      resolveFlags({
        env: import.meta.env as Record<string, string | undefined>,
        pathname,
        search,
        allowOverride: Boolean(import.meta.env.DEV) || import.meta.env.VITE_ALLOW_FF_OVERRIDE === '1',
        preview: rememberPreview(search, sessionStore()),
      }),
    [pathname, search],
  );
  // The look is a set of tokens, so the document says which one is on and the styles follow.
  const poster = flags.ui_poster;
  useEffect(() => {
    const doc = typeof document !== 'undefined' ? document : null;
    applyLook(doc, poster);
    return () => applyLook(doc, false);
  }, [poster]);
  return <FlagsContext.Provider value={flags}>{children}</FlagsContext.Provider>;
};

/** Falls back to env-based defaults (path '/') when no provider is present. */
export function useFlags(): Flags {
  const fromContext = useContext(FlagsContext);
  return useMemo(
    () =>
      fromContext ??
      resolveFlags({
        env: import.meta.env as Record<string, string | undefined>,
        pathname: '/',
        search: '',
      }),
    [fromContext],
  );
}
