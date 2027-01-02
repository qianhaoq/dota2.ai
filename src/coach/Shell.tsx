import React, { useEffect, useId, useRef, useState } from 'react';
import { Activity, ArrowUpRight, ChevronDown, CodeXml, Globe, Menu, Moon, Sun, Swords, X } from './Icons';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { HomeFeedback, AUTHOR_EMAIL, AUTHOR_X_URL, GITHUB_ISSUES_URL, GITHUB_REPO_URL } from './HomeFeedback';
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
  review: { en: 'Match review', zh: '比赛复盘', ru: 'Разбор матча', es: 'Analizar partida' },
  cockpit: { en: 'My games', zh: '我的比赛', ru: 'Мои игры', es: 'Mis partidas' },
  more: { en: 'More', zh: '更多', ru: 'Ещё', es: 'Más' },
  study: { en: 'Hero studies', zh: '英雄复盘库', ru: 'Разборы героев', es: 'Estudios de héroes' },
  skip: { en: 'Skip to content', zh: '跳至正文', ru: 'Перейти к содержанию', es: 'Saltar al contenido' },
  advisor: { en: 'Patch advisor', zh: '版本顾问', ru: 'Советник по патчу', es: 'Asesor del parche' },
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

const LANGUAGE_NAMES = { en: 'English', zh: '简体中文', ru: 'Русский', es: 'Español' };

/** One set of destinations, with the same reading order at every panel width. */
const PrimaryNavigation: React.FC = () => {
  const { lang, L } = useLang();
  const { pathname } = useLocation();
  const inDsh = useDota2AiRuntime().surface === 'dsh';
  const known = useRememberedAccount();
  const [open, setOpen] = useState<'all' | 'more' | null>(null);
  const nav = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!nav.current?.contains(event.target as Node)) setOpen(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      (open === 'all' ? toggle : more).current?.focus();
      setOpen(null);
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const destination = (path: string, label: React.ReactNode, active = pathname === path, cls = '') => (
    <Link
      className={`cx-top-nav-link ${cls}${active ? ' is-active' : ''}`}
      to={`${path}?lang=${lang}`}
      aria-current={active ? (pathname === path ? 'page' : 'location') : undefined}
      onClick={() => setOpen(null)}
    >{label}</Link>
  );
  return (
    <nav className="cx-top-nav" aria-label={L(SHELL_UI.navMain)} ref={nav} data-open={open}>
      <button ref={toggle} type="button" className="cx-menu-toggle" aria-label={L(SHELL_UI.navMain)}
        aria-expanded={open === 'all'} aria-controls={id} onClick={() => setOpen(open === 'all' ? null : 'all')}>
        {open === 'all' ? <X size={21} /> : <Menu size={21} />}
      </button>
      <div className="cx-menu-list" id={id}>
        {destination('/', L(known ? SHELL_UI.cockpit : SHELL_UI.review), pathname === '/' || /^\/(p|r)\//.test(pathname))}
        {destination('/patch', L(SHELL_UI.advisor))}
        {destination('/pve', 'PVE', pathname === '/pve', 'is-pve')}
        {!inDsh && (
          <>
            {destination('/community', L(SHELL_UI.navCommunity), pathname === '/community' || pathname.startsWith('/community/'))}
            <div className="cx-more">
              <button type="button" ref={more} className={`cx-top-nav-link${['/developers', '/stats', '/study'].includes(pathname) ? ' is-active' : ''}`}
                aria-expanded={open === 'more'} aria-controls={`${id}-more`}
                onClick={() => setOpen(open === 'more' ? null : 'more')}>
                {L(SHELL_UI.more)} <ChevronDown size={14} />
              </button>
              <div className="cx-more-list" id={`${id}-more`}>
                {destination('/study', <><Swords size={17} />{L(SHELL_UI.study)}</>)}
                {destination('/developers', <><CodeXml size={17} />{L(SHELL_UI.navDev)}</>, pathname === '/developers', 'is-dev')}
                {destination('/stats', <><Activity size={17} />{L(SHELL_UI.navStats)}</>)}
                <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer" className="cx-top-nav-link cx-top-gh"
                  aria-label={L(SHELL_UI.githubAria)} onClick={() => setOpen(null)}>
                  <ArrowUpRight size={17} />GitHub
                </a>
              </div>
            </div>
          </>
        )}
      </div>
    </nav>
  );
};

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
  const mainId = useId();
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
        <a className="cx-skip" href={`#${mainId}`}>{L(SHELL_UI.skip)}</a>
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
          <PrimaryNavigation />
        </div>
        <div className="cx-top-right">
          {!isHome && <QuickJump />}
          {known && !hideMyGames && !isHome && (
            <Link to={`/p/${known}?lang=${lang}`} className="cx-top-link">{L(SHELL_UI.myGamesShort)}</Link>
          )}
          {!inDsh && <ModelRuntimeControl />}
          <button type="button" className="cx-theme-btn" aria-label={themeLabel} title={themeLabel}
            aria-pressed={theme === 'dark'} onClick={toggleTheme}>
            {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          <label className="cx-lang">
            <Globe size={17} />
            <span aria-hidden="true">{lang === 'zh' ? '中文' : lang.toUpperCase()}</span>
            <ChevronDown size={13} />
            <select aria-label={L(SHELL_UI.langGroup)} value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
              {Object.entries(LANGUAGE_NAMES).map(([code, name]) => (
                <option key={code} lang={code} value={code}>{name}</option>
              ))}
            </select>
          </label>
          <AccountMenu />
        </div>
      </header>
      <main id={mainId} tabIndex={-1} className={wide ? 'cx-main cx-main--wide' : 'cx-main'}>{children}</main>
      <footer className="cx-foot">
        <span className="cx-foot-note">{L(pathname === '/pve' ? SHELL_UI.eventFooter : SHELL_UI.footer)}</span>
        <nav className="cx-foot-links" aria-label={L(SHELL_UI.footerLinks)}>
          <Link to={`/pve?lang=${lang}`}>PVE · {L(MIDWAY.title)}</Link>
          <Link to={`/patch?lang=${lang}`}>{patchLabel}</Link>
          {!inDsh && <Link to={`/developers?lang=${lang}`}>{L(SHELL_UI.navDev)}</Link>}
          {!inDsh && <Link to={`/community?lang=${lang}`}>{L(SHELL_UI.navCommunity)}</Link>}
          {!inDsh && <Link to={`/stats?lang=${lang}`}>{L(SHELL_UI.navStats)}</Link>}
          {(!isHome || inDsh) && (
            <>
              <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer" aria-label={L(SHELL_UI.githubAria)}>GitHub</a>
              <a href={GITHUB_ISSUES_URL} target="_blank" rel="noopener noreferrer">GitHub Issues</a>
              <a href={AUTHOR_X_URL} target="_blank" rel="noopener noreferrer">X (@kilocean)</a>
              <a href={`mailto:${AUTHOR_EMAIL}`}>{AUTHOR_EMAIL}</a>
            </>
          )}
        </nav>
        {isHome && !inDsh && <HomeFeedback />}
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
