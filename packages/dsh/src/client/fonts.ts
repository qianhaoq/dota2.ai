export const POSTER_FONTS_HREF =
  'https://fonts.googleapis.com/css2?family=Cinzel:wght@600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&family=Golos+Text:wght@400;500;600;700;800&family=Noto+Sans+SC:wght@400;500;700;900&family=JetBrains+Mono:wght@400;500;600&display=swap';

export const POSTER_FONTS_MARK = 'data-dota2ai-fonts';

/** Injects the poster Google Fonts stylesheet into the host document head once, without touching documentElement.dataset. */
export function mountPosterFonts(doc: Document | null | undefined): () => void {
  if (!doc?.head) return () => {};
  if (doc.head.querySelector(`link[${POSTER_FONTS_MARK}="poster"]`)) return () => {};
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = POSTER_FONTS_HREF;
  link.setAttribute(POSTER_FONTS_MARK, 'poster');
  doc.head.appendChild(link);
  return () => {
    link.remove();
  };
}
