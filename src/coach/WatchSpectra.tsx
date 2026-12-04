import React from 'react';
import { normalizeMatchId } from '../../packages/review-engine/src/parseMatchId.js';
import type { Bi } from './types';
import { useLang, type Lang } from './ui';

export const WATCH_SPECTRA_HOME_URL = 'https://watchspectra.com';
export const WATCH_SPECTRA_DEMO_MATCH_ID = '9108581318';

/** Build a validated WatchSpectra 3D replay link for a canonical Dota 2 match ID. */
export function watchSpectraMatchUrl(matchId: string | number | null | undefined): string | null {
  const id = normalizeMatchId(matchId);
  return id ? `${WATCH_SPECTRA_HOME_URL}/#/match/${id}` : null;
}

const T = {
  badge: {
    en: '3D Replay Companion',
    zh: '推荐配合工具',
    ru: '3D-компаньон для реплеев',
    es: 'Complemento de replay 3D',
  },
  homeTitle: {
    en: 'WatchSpectra — Browser 3D Dota 2 Replay Viewer',
    zh: 'WatchSpectra — 浏览器里的 3D Dota 2 回放查看器',
    ru: 'WatchSpectra — 3D-просмотрщик реплеев Dota 2 в браузере',
    es: 'WatchSpectra — Visor 3D de replays de Dota 2 en el navegador',
  },
  homeDesc: {
    en: 'Watch full 3D Dota 2 replays right in your browser without launching the client — pairs naturally with dota2.ai’s replay breakdown.',
    zh: '无需打开游戏客户端，直接在浏览器里以 3D 视角观看完整 Dota 2 录像——配合 dota2.ai 的逐秒机制复盘一起看，体验非常棒。',
    ru: 'Смотрите полные 3D-реплеи Dota 2 прямо в браузере без запуска клиента — отличная пара к разбору матчей на dota2.ai.',
    es: 'Mira replays completos de Dota 2 en 3D directo en tu navegador sin abrir el cliente — el complemento ideal del análisis de dota2.ai.',
  },
  homeDemoCta: {
    en: 'Try 3D replay demo (#9108581318)',
    zh: '体验 3D 录像示例（#9108581318）',
    ru: 'Открыть 3D-демо (#9108581318)',
    es: 'Probar demo 3D (#9108581318)',
  },
  homeSiteCta: {
    en: 'watchspectra.com',
    zh: '访问 watchspectra.com',
    ru: 'Открыть watchspectra.com',
    es: 'Visitar watchspectra.com',
  },
  subnavLabel: {
    en: '3D Replay',
    zh: '3D 回放',
    ru: '3D-повтор',
    es: 'Replay 3D',
  },
  subnavAria: {
    en: 'Watch match #{id} in 3D in your browser on WatchSpectra',
    zh: '在 WatchSpectra 浏览器中以 3D 视角观看本局录像 #{id}',
    ru: 'Открыть 3D-реплей матча #{id} в браузере на WatchSpectra',
    es: 'Ver la partida #{id} en 3D en tu navegador en WatchSpectra',
  },
  replayLabel: {
    en: '3D Replay (WatchSpectra)',
    zh: '浏览器 3D 回放 (WatchSpectra)',
    ru: '3D-реплей (WatchSpectra)',
    es: 'Replay 3D (WatchSpectra)',
  },
  bannerTitle: {
    en: 'Want to watch match #{id} in 3D in your browser?',
    zh: '想在浏览器里直接看本局 #{id} 的 3D 录像？',
    ru: 'Хотите посмотреть матч #{id} в 3D прямо в браузере?',
    es: '¿Quieres ver la partida #{id} en 3D en tu navegador?',
  },
  bannerSub: {
    en: 'WatchSpectra plays full 3D Dota 2 replays in your browser — no game client needed.',
    zh: '推荐 WatchSpectra：基于浏览器的 3D Dota 2 回放查看器，免启动客户端即可回看视角与团战。',
    ru: 'WatchSpectra запускает полноценный 3D-реплей Dota 2 прямо в браузере без клиента игры.',
    es: 'WatchSpectra reproduce replays completos de Dota 2 en 3D en tu navegador — sin abrir el cliente del juego.',
  },
  bannerCta: {
    en: 'Open 3D replay on WatchSpectra',
    zh: '在 WatchSpectra 观看 3D 回放',
    ru: 'Открыть 3D-реплей в WatchSpectra',
    es: 'Abrir replay 3D en WatchSpectra',
  },
} as const satisfies Record<string, Bi>;

/** Crisp geometric 3D cube icon matching Obsidian Forge vector stroke language. */
export const SpectraCubeIcon: React.FC<{ size?: number }> = ({ size = 15 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 2.75 20.5 7.5v9L12 21.25 3.5 16.5v-9L12 2.75Z" />
    <path d="M12 12.25 20.5 7.5" />
    <path d="M12 12.25 3.5 7.5" />
    <path d="M12 12.25v9" />
  </svg>
);

/** Home page Obsidian Forge recommendation band for WatchSpectra. */
export const WatchSpectraHomeCard: React.FC = () => {
  const { L } = useLang();
  const demoUrl = watchSpectraMatchUrl(WATCH_SPECTRA_DEMO_MATCH_ID)!;
  return (
    <section className="hm-spectra" aria-labelledby="hm-spectra-title">
      <div className="hm-spectra-copy">
        <div className="hm-spectra-eyebrow">
          <span className="hm-spectra-icon" aria-hidden="true">
            <SpectraCubeIcon size={16} />
          </span>
          <span className="hm-spectra-badge">{L(T.badge)}</span>
          <span className="hm-spectra-tag">3D · Web</span>
        </div>
        <h2 id="hm-spectra-title">{L(T.homeTitle)}</h2>
        <p className="hm-spectra-desc">{L(T.homeDesc)}</p>
      </div>
      <div className="hm-spectra-actions">
        <a
          href={demoUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="hm-spectra-cta"
        >
          <SpectraCubeIcon size={15} />
          <span>{L(T.homeDemoCta)} ↗</span>
        </a>
        <a
          href={WATCH_SPECTRA_HOME_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="hm-spectra-link"
        >
          <span>{L(T.homeSiteCta)} ↗</span>
        </a>
      </div>
    </section>
  );
};

/** Contextual WatchSpectra 3D replay link for a specific match review. */
export const WatchSpectraMatchLink: React.FC<{
  matchId: string;
  lang: Lang;
  variant: 'subnav' | 'replay' | 'banner';
}> = ({ matchId, lang, variant }) => {
  const href = watchSpectraMatchUrl(matchId);
  if (!href) return null;
  const pick = (b: Bi) => b[lang] ?? b.en;
  const id = normalizeMatchId(matchId) ?? matchId;
  const aria = pick(T.subnavAria).replace('{id}', id);

  if (variant === 'subnav') {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="ag-subnav-spectra"
        aria-label={aria}
        title={aria}
      >
        <SpectraCubeIcon size={13} />
        <span>{pick(T.subnavLabel)} ↗</span>
      </a>
    );
  }

  if (variant === 'replay') {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="ag-replay-spectra"
        aria-label={aria}
        title={aria}
      >
        <SpectraCubeIcon size={13} />
        <span>{pick(T.replayLabel)} ↗</span>
      </a>
    );
  }

  return (
    <aside className="ag-spectra-bar" aria-label={aria}>
      <div className="ag-spectra-bar-copy">
        <span className="ag-spectra-bar-icon" aria-hidden="true">
          <SpectraCubeIcon size={16} />
        </span>
        <div className="ag-spectra-bar-text">
          <strong>{pick(T.bannerTitle).replace('{id}', id)}</strong>
          <span>{pick(T.bannerSub)}</span>
        </div>
      </div>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="ag-spectra-bar-cta"
      >
        <span>{pick(T.bannerCta)} ↗</span>
      </a>
    </aside>
  );
};
