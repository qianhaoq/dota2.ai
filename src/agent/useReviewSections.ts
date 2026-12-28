import { useEffect, useRef, useState } from 'react';

/**
 * Keep the reading position relative to the actual sticky bars. A single
 * intersection callback can omit still-visible sections, especially when a
 * finding expands. The DSH panel scrolls independently from the window.
 */
export function useReviewSections(ready: boolean, selection: string) {
  const navRef = useRef<HTMLElement>(null);
  const [navVisible, setNavVisible] = useState(false);
  const [active, setActive] = useState('review-lead');

  useEffect(() => {
    const nav = navRef.current;
    const main = nav?.closest('main');
    if (!ready || !nav || !main) return;
    const header = main.closest('.cx')?.querySelector('header.cx-top');
    const scroller = main.closest('.dota2ai-dsh-host > .cx') ?? window;
    // A scoreboard can arrive after the first render, adding the Deep section.
    let links: HTMLAnchorElement[] = [];
    let sections: (HTMLElement | null)[] = [];
    const measure = () => {
      links = Array.from(nav.querySelectorAll<HTMLAnchorElement>('.ag-subnav-link'));
      sections = links.map((link) => main.querySelector<HTMLElement>(link.hash));
      update();
    };
    const update = () => {
      const top = header?.getBoundingClientRect().bottom ?? 0;
      const bounds = nav.getBoundingClientRect();
      const bottom = scroller instanceof Element ? scroller.getBoundingClientRect().bottom : window.innerHeight;
      setNavVisible(bounds.bottom <= bottom && bounds.top >= top - 3);
      const y = top + nav.offsetHeight + 32;
      let index = 0;
      sections.forEach((el, i) => {
        if (el && el.getBoundingClientRect().top <= y) index = i;
      });
      const section = sections[index];
      if (!section) return;
      setActive(section.id);
      const link = links[index];
      const rail = link.parentElement;
      if (rail && rail.scrollWidth > rail.clientWidth) {
        const bounds = rail.getBoundingClientRect();
        const { left, right } = link.getBoundingClientRect();
        if (left < bounds.left || right > bounds.right) {
          rail.scrollLeft += left - bounds.left - (bounds.width - link.offsetWidth) / 2;
        }
      }
    };
    measure();
    window.addEventListener('resize', measure);
    scroller.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(main);
    return () => {
      window.removeEventListener('resize', measure);
      scroller.removeEventListener('scroll', update);
      observer?.disconnect();
    };
  }, [ready, selection]);
  return { active, navRef, navVisible: ready && navVisible };
}
