import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { DEFAULT_IMAGE, GENERIC, publicPageMeta } from '../../lib/agent/publicPages.js';
import { useI18n } from '../v2/i18n/I18nProvider';

function setContent(selector: string, content: string) {
  document.head.querySelectorAll<HTMLMetaElement>(selector).forEach(tag => { tag.content = content; });
}

/** Web only. Leave the server's initial head intact. A language change or
 * client-side navigation can otherwise leave the previous page's canonical. */
export function PublicPageHead() {
  const { pathname, search } = useLocation();
  const { lang } = useI18n();
  const previous = useRef<ReturnType<typeof publicPageMeta>>(null);

  useEffect(() => {
    const page = publicPageMeta(pathname, search);
    const last = previous.current;
    previous.current = page;
    if (!page && !last) return; // Match and PvE pages own their previews and titles.
    if (page && document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')?.href === page.url) return;

    document.head.querySelectorAll('link[rel="canonical"], link[rel="alternate"][hreflang]').forEach(tag => tag.remove());
    const { title, description } = page ?? GENERIC[lang];
    if (page || document.title === last?.title) document.title = title;
    setContent('meta[property="og:title"], meta[name="twitter:title"], meta[itemprop="name"]', title);
    setContent('meta[name="description"], meta[property="og:description"], meta[name="twitter:description"], meta[itemprop="description"]', description);
    setContent('meta[property="og:image"], meta[name="twitter:image"], meta[itemprop="image"]', DEFAULT_IMAGE);

    const og = document.head.querySelector<HTMLMetaElement>('meta[property="og:url"]');
    if (!page) {
      og?.remove();
      return;
    }
    const url = og ?? document.createElement('meta');
    url.setAttribute('property', 'og:url');
    url.content = page.url;
    if (!og) document.head.append(url);
    document.head.append(Object.assign(document.createElement('link'), { rel: 'canonical', href: page.canonical }));
    for (const [hreflang, href] of page.alternates) {
      document.head.append(Object.assign(document.createElement('link'), { rel: 'alternate', hreflang, href }));
    }
  }, [pathname, search, lang]);
  return null;
}
