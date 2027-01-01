import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { heroSlugForAssets } from '../agent/dotaAssets';
import { X } from '../coach/Icons';
import { getDota2AiRuntime, shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import type { Lang } from './playback';
import './inkPortrait.css';

const GalleryBody = lazy(() => import('./InkGalleryBody'));
const origin = () => getDota2AiRuntime().surface === 'dsh' ? shareOrigin() : '';

/** The replay's entity name can differ from the Valve slug, e.g. anti_mage. */
export function inkPortraitUrl(hero: string) {
  const slug = heroSlugForAssets(hero);
  return slug ? origin() + '/ink/' + slug + '.webp' : '';
}

type PortraitProps = Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> & { hero: string };
export function InkPortrait({ hero, className = '', ...props }: PortraitProps) {
  useDota2AiRuntime();
  const src = inkPortraitUrl(hero);
  return src ? <img alt="" loading="lazy" decoding="async" {...props} src={src}
    className={('ink-portrait ' + className).trim()} /> : null;
}

export interface InkGalleryProps {
  lang: Lang;
  heroes?: readonly string[];
  onHero?: (key: string) => void;
  onOpen?: () => void;
  className?: string;
}

const labels = {
  en: ['Hero gallery', 'Close gallery', 'Loading portraits…'],
  zh: ['英雄图鉴', '关闭图鉴', '正在展开画卷…'],
  ru: ['Галерея героев', 'Закрыть галерею', 'Загружаем портреты…'],
  es: ['Galería de héroes', 'Cerrar galería', 'Cargando retratos…'],
};

export function InkGallery({ lang, heroes, onHero, onOpen, className }: InkGalleryProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const [title, close, waiting] = labels[lang];
  const dismiss = () => { ref.current?.close(); setOpen(false); };

  useEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    el.showModal();
    return () => { if (el.open) el.close(); };
  }, [open]);

  return <>
    <button type="button" className={className} aria-haspopup="dialog" aria-expanded={open}
      onClick={() => { onOpen?.(); setOpen(true); }}>{title}</button>
    {open && createPortal(
      <dialog ref={ref} className="ink-gallery" aria-label={title} lang={lang}
        onClose={e => { if (!e.currentTarget.open) dismiss(); }}
        onKeyDown={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); if (e.target === e.currentTarget) dismiss(); }}
        onCancel={e => { e.preventDefault(); dismiss(); }}>
        <div className="ig-shell">
          <button type="button" className="ig-close" aria-label={close} onClick={dismiss}><X size={23} /></button>
          <Suspense fallback={<p role="status">{waiting}</p>}>
            <GalleryBody lang={lang} title={title} heroes={heroes}
              onHero={onHero ? key => { dismiss(); onHero(key); } : undefined} />
          </Suspense>
        </div>
      </dialog>, document.body)}
  </>;
}
