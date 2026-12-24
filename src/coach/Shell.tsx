import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AUTHOR_EMAIL, AUTHOR_X_URL, GITHUB_ISSUES_URL, GITHUB_REPO_URL } from './HomeFeedback';
import { QuickJump } from './QuickJump';
import { useCanGoBack } from './panelHistory';
import { CURRENT_PATCH } from './patch';
import { MIDWAY } from '../../lib/agent/midway/event.js';
import type { Bi, Finding } from './types';
import { SafeImg, useLang, type Lang } from './ui';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { AccountMenu } from '../user/AccountMenu';
import { ModelRuntimeControl } from './OwnModel';
import { toggleTheme, useTheme } from './themeStore';
import { useUserState } from '../user/userStore';
import '../styles/tokens.css';
import './coach.css';
import './cards.css';

export { SafeImg };

const SHELL_UI = {
  brandHome: { en: 'dota2.ai home', zh: 'dota2.ai 首页', ru: 'dota2.ai главная', es: 'Inicio de dota2.ai' },
  navPatch: { en: 'Patch {v}', zh: '{v} 版本顾问', ru: 'Патч {v}', es: 'Parche {v}' },
  navDev: { en: 'MCP · CLI · DSH', zh: 'MCP · CLI · 桌面端', ru: 'MCP · CLI · DSH', es: 'MCP · CLI · DSH' },
  navCommunity: { en: 'Community', zh: '讨论区', ru: 'Форум', es: 'Comunidad' },
  navStats: { en: 'Monitor', zh: '监控看板', ru: 'Статистика', es: 'Monitor' },
  navMain: { en: 'Primary navigation', zh: '主导航', ru: 'Основная навигация', es: 'Navegación principal' },
  myGamesShort: { en: 'My games', zh: '我的比赛', ru: 'Мои игры', es: 'Mis partidas' },
  githubAria: { en: 'GitHub repository (open source)', zh: 'GitHub 开源仓库', ru: 'Репозиторий GitHub (открытый код)', es: 'Repositorio en GitHub (código abierto)' },
  langGroup: { en: 'Language', zh: '语言', ru: 'Язык', es: 'Idioma' },
  themeToDark: { en: 'Switch to dark mode', zh: '切换深色模式', ru: 'Тёмная тема', es: 'Cambiar a modo oscuro' },
  themeToLight: { en: 'Switch to light mode', zh: '切换浅色模式', ru: 'Светлая тема', es: 'Cambiar a modo claro' },
  footerLinks: { en: 'Links', zh: '链接', ru: 'Ссылки', es: 'Enlaces' },
  eventFooter: {
    en: 'Fan project unaffiliated with Valve. Event reviews use available match records and your notes.',
    zh: '粉丝项目，与 Valve 无关。活动复盘依据可获取的对局记录和你的自述。',
    ru: 'Фан-проект, не связанный с Valve. Разборы события основаны на доступных записях и ваших заметках.',
    es: 'Proyecto de fans sin afiliación con Valve. El análisis usa registros disponibles y tus notas.',
  },
  back: { en: 'Back', zh: '返回', ru: 'Назад', es: 'Volver' },
  footer: {
    en: "Not affiliated with Valve. Reviews are read from the game's replay; scoreboards from OpenDota.",
    zh: '粉丝项目，与 Valve 无关。复盘读的是对局录像；记分板来自 OpenDota。',
    ru: 'Не связано с Valve. Разборы строятся по реплею матча; таблицы — из OpenDota.',
    es: 'Sin afiliación con Valve. Los análisis se leen de la repetición de la partida; los marcadores vienen de OpenDota.',
  },
} satisfies Record<string, Bi>;

export const AREA: Record<Finding['area'], Bi> = {
  items: { en: 'Items', zh: '出装', ru: 'Предметы', es: 'Objetos' },
  farm: { en: 'Farm', zh: '发育', ru: 'Фарм', es: 'Farmeo' },
  deaths: { en: 'Deaths', zh: '阵亡', ru: 'Смерти', es: 'Muertes' },
  fights: { en: 'Fights', zh: '团战', ru: 'Драки', es: 'Peleas' },
  objectives: { en: 'Objectives', zh: '目标', ru: 'Объекты', es: 'Objetivos' },
  team: { en: 'Team', zh: '全队', ru: 'Команда', es: 'Equipo' },
  laning: { en: 'Laning', zh: '对线', ru: 'Линия', es: 'Línea' },
  vision: { en: 'Vision', zh: '视野', ru: 'Вижн', es: 'Visión' },
};

export function useRememberedAccount(): string | null {
  return useUserState().primaryAccountId;
}

export const Shell: React.FC<{ children: React.ReactNode; wide?: boolean; isHome?: boolean; hideMyGames?: boolean }> = ({
  children,
  wide,
  isHome = false,
  hideMyGames = false,
}) => {
  const { lang, setLang, L } = useLang();
  const theme = useTheme();
  const known = useRememberedAccount();
  const inDsh = useDota2AiRuntime().surface === 'dsh';
  const canGoBack = useCanGoBack();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [markGone, setMarkGone] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useEffect(() => {
    if (inDsh || typeof document === 'undefined') return;
    if (theme === 'dark') {
      document.documentElement.dataset.theme = 'dark';
    } else {
      delete document.documentElement.dataset.theme;
    }
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = theme === 'dark' ? '#0b0e14' : '#f6f6f3';
  }, [theme, inDsh]);

  const patchLabel = L(SHELL_UI.navPatch).replace('{v}', CURRENT_PATCH.version);
  const themeLabel = L(theme === 'dark' ? SHELL_UI.themeToLight : SHELL_UI.themeToDark);

  return (
    <div className="cx" data-theme={theme}>
      <header className={scrolled ? 'cx-top is-scrolled' : 'cx-top'}>
        <div className="cx-top-left">
          {inDsh && canGoBack && (
            <button
              type="button"
              className="cx-dsh-back"
              aria-label={L(SHELL_UI.back)}
              title={L(SHELL_UI.back)}
              onClick={() => navigate(-1)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          )}
          <Link to={`/?lang=${lang}`} className="cx-brand" aria-label={L(SHELL_UI.brandHome)}>
            {!markGone ? (
              <img className="cx-brand-mark" src={`${inDsh ? shareOrigin() : ''}/brand/mark.webp`} width={36} height={32} alt="" decoding="async" onError={() => setMarkGone(true)} />
            ) : (
              <svg className="cx-mark-svg" width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M12 2.5L21.5 12L12 21.5L2.5 12Z" stroke="currentColor" strokeWidth="1.75" fill="currentColor" fillOpacity="0.14" />
                <path d="M12 7L17 12L12 17L7 12Z" fill="currentColor" />
              </svg>
            )}
            <span className="cx-brand-word">dota2<span className="cx-dot">.ai</span></span>
          </Link>
          <nav className="cx-top-nav" aria-label={L(SHELL_UI.navMain)}>
            <Link
              to={`/pve?lang=${lang}`}
              className={`cx-top-nav-link is-pve${pathname === '/pve' ? ' is-active' : ''}`}
              aria-current={pathname === '/pve' ? 'page' : undefined}
              title={L(MIDWAY.title)}
            >PVE</Link>
            <Link
              to={`/patch?lang=${lang}`}
              className={`cx-top-nav-link${pathname === '/patch' ? ' is-active' : ''}`}
            >
              {patchLabel}
            </Link>
            {!inDsh && (
              <>
                <Link
                  to={`/developers?lang=${lang}`}
                  className={`cx-top-nav-link is-dev${pathname === '/developers' ? ' is-active' : ''}`}
                >
                  <svg className="cx-top-nav-ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <polyline points="4 17 10 11 4 5" />
                    <line x1="12" y1="19" x2="20" y2="19" />
                  </svg>
                  {L(SHELL_UI.navDev)}
                </Link>
                <Link
                  to={`/community?lang=${lang}`}
                  className={`cx-top-nav-link${pathname === '/community' || pathname.startsWith('/community/') ? ' is-active' : ''}`}
                >
                  {L(SHELL_UI.navCommunity)}
                </Link>
                <Link
                  to={`/stats?lang=${lang}`}
                  className={`cx-top-nav-link${pathname === '/stats' ? ' is-active' : ''}`}
                >
                  {L(SHELL_UI.navStats)}
                </Link>
              </>
            )}
          </nav>
        </div>
        <div className="cx-top-right">
          {!isHome && <QuickJump />}
          {known && !hideMyGames && (
            <Link to={`/p/${known}?lang=${lang}`} className="cx-top-link">{L(SHELL_UI.myGamesShort)}</Link>
          )}
          {!inDsh && (
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="cx-top-gh"
              aria-label={L(SHELL_UI.githubAria)}
              title={L(SHELL_UI.githubAria)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.31.1-2.73 0 0 .84-.28 2.75 1.05A9.36 9.36 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.42.2 2.47.1 2.73.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.26 10.26 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z" />
              </svg>
              <span className="cx-top-gh-label">GitHub</span>
            </a>
          )}
          {!inDsh && <ModelRuntimeControl />}
          <AccountMenu />
          <button
            type="button"
            className="cx-theme-btn"
            aria-label={themeLabel}
            title={themeLabel}
            aria-pressed={theme === 'dark'}
            onClick={() => toggleTheme()}
          >
            {theme === 'dark' ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            )}
          </button>
          <div className="cx-lang" role="group" aria-label={L(SHELL_UI.langGroup)}>
            <button type="button" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>EN</button>
            <button type="button" aria-pressed={lang === 'zh'} onClick={() => setLang('zh')}>中文</button>
            <button type="button" aria-pressed={lang === 'ru'} onClick={() => setLang('ru')}>RU</button>
            <button type="button" aria-pressed={lang === 'es'} onClick={() => setLang('es')}>ES</button>
          </div>
        </div>
      </header>
      <main className={wide ? 'cx-main cx-main--wide' : 'cx-main'}>{children}</main>
      <footer className="cx-foot">
        <span className="cx-foot-note">{L(pathname === '/pve' ? SHELL_UI.eventFooter : SHELL_UI.footer)}</span>
        <nav className="cx-foot-links" aria-label={L(SHELL_UI.footerLinks)}>
          <Link to={`/pve?lang=${lang}`}>PVE · {L(MIDWAY.title)}</Link>
          <Link to={`/patch?lang=${lang}`}>{patchLabel}</Link>
          {!inDsh && <Link to={`/developers?lang=${lang}`}>{L(SHELL_UI.navDev)}</Link>}
          {!inDsh && <Link to={`/community?lang=${lang}`}>{L(SHELL_UI.navCommunity)}</Link>}
          {!inDsh && <Link to={`/stats?lang=${lang}`}>{L(SHELL_UI.navStats)}</Link>}
          <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer" aria-label={L(SHELL_UI.githubAria)}>GitHub</a>
          <a href={GITHUB_ISSUES_URL} target="_blank" rel="noopener noreferrer">GitHub Issues</a>
          <a href={AUTHOR_X_URL} target="_blank" rel="noopener noreferrer">X (@kilocean)</a>
          <a href={`mailto:${AUTHOR_EMAIL}`}>{AUTHOR_EMAIL}</a>
        </nav>
      </footer>
    </div>
  );
};

/** Share links: `ref` tells the next visit how it arrived; the team link has no seat, so each teammate picks their own. */
export function shareLinks(origin: string, matchId: number, slot: number | null, lang: Lang, pos: number | null = null) {
  const team = new URLSearchParams({ ref: 'team' });
  const self = new URLSearchParams();
  if (slot != null) self.set('p', String(slot));
  if (slot != null && pos != null && Number.isInteger(pos) && pos >= 1 && pos <= 5) self.set('pos', String(pos));
  self.set('ref', 'share');
  if (lang === 'zh' || lang === 'ru' || lang === 'es') { team.set('lang', lang); self.set('lang', lang); }
  return { team: `${origin}/r/${matchId}?${team}`, self: `${origin}/r/${matchId}?${self}` };
}
