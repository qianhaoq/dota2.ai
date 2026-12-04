import React from 'react';
import { SafeImg } from '../coach/ui';
import { heroMiniIconUrl, itemIconUrl, spellOrItemIconUrl } from './dotaAssets';

export type DotaIconSize = 'xs' | 'sm' | 'md' | 'hud';

export interface DotaItemIconProps {
  itemKey?: string | null;
  /** Optional explicit CDN image URL (e.g. from OpenDota scoreboard payload). */
  src?: string | null;
  label?: string;
  title?: string;
  /** Keep empty string for decorative icons placed beside visible text labels; set descriptive text when standalone. */
  alt?: string;
  size?: DotaIconSize;
  className?: string;
}

/** Inline Valve Dota 2 item icon with zero-layout-shift fallback via `SafeImg`. */
export const DotaItemIcon: React.FC<DotaItemIconProps> = ({
  itemKey,
  src,
  label,
  title,
  alt = '',
  size = 'sm',
  className = '',
}) => {
  const url = (typeof src === 'string' && src.trim()) || itemIconUrl(itemKey);
  if (!url) return null;
  return (
    <SafeImg
      src={url}
      alt={alt}
      title={title ?? label}
      className={`d2-icon d2-icon--item d2-icon--${size}${className ? ` ${className}` : ''}`}
    />
  );
};

export interface DotaAbilityIconProps {
  abilityKey?: string | null;
  label?: string;
  title?: string;
  alt?: string;
  size?: Exclude<DotaIconSize, 'hud'>;
  className?: string;
}

/** Inline Valve Dota 2 ability icon (also gracefully renders `item_*` cast keys). */
export const DotaAbilityIcon: React.FC<DotaAbilityIconProps> = ({
  abilityKey,
  label,
  title,
  alt = '',
  size = 'sm',
  className = '',
}) => {
  const resolved = spellOrItemIconUrl(abilityKey);
  if (!resolved) return null;
  const kindCls = resolved.kind === 'item' ? 'd2-icon--item' : 'd2-icon--ability';
  return (
    <SafeImg
      src={resolved.url}
      alt={alt}
      title={title ?? label}
      className={`d2-icon ${kindCls} d2-icon--${size}${className ? ` ${className}` : ''}`}
    />
  );
};

export interface DotaHeroMiniProps {
  heroKey?: string | null;
  src?: string | null;
  label?: string;
  title?: string;
  alt?: string;
  size?: Exclude<DotaIconSize, 'hud'>;
  className?: string;
}

/** Inline 32×32 Valve Dota 2 minimap hero icon. Returns null for non-hero entities (Roshan, towers, creeps). */
export const DotaHeroMini: React.FC<DotaHeroMiniProps> = ({
  heroKey,
  src,
  label,
  title,
  alt = '',
  size = 'sm',
  className = '',
}) => {
  const url = (typeof src === 'string' && src.trim()) || heroMiniIconUrl(heroKey);
  if (!url) return null;
  return (
    <SafeImg
      src={url}
      alt={alt}
      title={title ?? label}
      className={`d2-icon d2-icon--hero d2-icon--${size}${className ? ` ${className}` : ''}`}
    />
  );
};
