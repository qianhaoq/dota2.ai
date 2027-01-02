import React, { Component, Suspense, lazy, useEffect, useRef, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { useVisualViewportHeight } from './app/useVisualViewportHeight';
import { PublicPageHead } from './app/PublicPageHead';
import { I18nProvider } from './v2/i18n/I18nProvider';
import { CoachHome } from './coach/CoachHome';
import { PanelHistoryProvider } from './coach/panelHistory';
import { useTheme, type ThemeMode } from './coach/themeStore';
import { useLang } from './coach/ui';
import { useDota2AiRuntime } from './runtime/dota2aiRuntime';
import { trackPageView } from './services/analytics';

const AgentMatchPage = lazy(() =>
  import('./agent/AgentMatchPage').then((m) => ({ default: m.AgentMatchPage })),
);
const PlayerHub = lazy(() =>
  import('./coach/PlayerHub').then((m) => ({ default: m.PlayerHub })),
);
const StudyPage = lazy(() => import('./study/StudyPage'));
const PatchPage = lazy(() =>
  import('./patch/PatchPage').then((m) => ({ default: m.PatchPage })),
);
const MidwayPage = lazy(() =>
  import('./pve/MidwayPage').then((m) => ({ default: m.MidwayPage })),
);
const DevelopersPage = lazy(() =>
  import('./developers/DevelopersPage').then((m) => ({ default: m.DevelopersPage })),
);
const CommunityPage = lazy(() =>
  import('./community/CommunityPage').then((m) => ({ default: m.CommunityPage })),
);
const StatsPage = lazy(() =>
  import('./stats/StatsPage').then((m) => ({ default: m.StatsPage })),
);

const ROUTE_COPY = {
  loading: {
    en: 'Loading page…',
    zh: '正在加载页面…',
    ru: 'Загружаем страницу…',
    es: 'Cargando página…',
  },
  loadFailedTitle: {
    en: 'Could not load this page',
    zh: '无法加载该页面',
    ru: 'Не удалось загрузить страницу',
    es: 'No se pudo cargar esta página',
  },
  loadFailedBody: {
    en: 'Reload the page to fetch the latest version.',
    zh: '请刷新页面以加载最新版本。',
    ru: 'Обновите страницу, чтобы загрузить актуальную версию.',
    es: 'Recarga la página para obtener la última versión.',
  },
  reload: {
    en: 'Reload',
    zh: '刷新页面',
    ru: 'Обновить',
    es: 'Recargar',
  },
};

const RouteFallback: React.FC = () => {
  const { L } = useLang();
  const theme = useTheme();
  return (
    <main className="cx cx-route-loading" data-theme={theme}>
      <p role="status" aria-live="polite" aria-busy="true">{L(ROUTE_COPY.loading)}</p>
    </main>
  );
};

class RouteChunkBoundary extends Component<
  { resetKey: string; theme: ThemeMode; title: string; body: string; reloadLabel: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (this.state.failed && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render() {
    if (this.state.failed) {
      return (
        <main className="cx cx-route-loading" data-theme={this.props.theme}>
          <section className="cx-route-error" role="alert">
            <h1>{this.props.title}</h1>
            <p>{this.props.body}</p>
            <button type="button" onClick={() => window.location.reload()}>
              {this.props.reloadLabel}
            </button>
          </section>
        </main>
      );
    }
    return this.props.children;
  }
}

const LazyRoute: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { L } = useLang();
  const theme = useTheme();
  const { pathname } = useLocation();
  const inDsh = useDota2AiRuntime().surface === 'dsh';
  const body = <Suspense fallback={<RouteFallback />}>{children}</Suspense>;
  if (inDsh) return body;
  return (
    <RouteChunkBoundary
      resetKey={pathname}
      theme={theme}
      title={L(ROUTE_COPY.loadFailedTitle)}
      body={L(ROUTE_COPY.loadFailedBody)}
      reloadLabel={L(ROUTE_COPY.reload)}
    >
      {body}
    </RouteChunkBoundary>
  );
};

/** Any path that is not a page goes home, keeping the language choice. */
const ToHome: React.FC = () => {
  const lang = new URLSearchParams(useLocation().search).get('lang');
  return <Navigate to={lang === 'en' || lang === 'zh' || lang === 'ru' || lang === 'es' ? `/?lang=${lang}` : '/'} replace />;
};

/**
 * A deliberate perspective change opens a new reading surface, even within the same
 * match route. Language changes, automatic replacements, hashes and POP keep position.
 */
const ScrollManager: React.FC = () => {
  const location = useLocation();
  const navType = useNavigationType();
  const inDsh = useDota2AiRuntime().surface === 'dsh';
  const params = new URLSearchParams(location.search);
  const perspective = location.pathname.startsWith('/r/')
    ? params.get('mode') === 'team' ? 'team' : params.get('hero')
    : null;
  const previous = useRef({ path: location.pathname, perspective });

  useEffect(() => {
    const prev = previous.current;
    previous.current = { path: location.pathname, perspective };
    if (navType === 'POP' || location.hash) return;
    if (prev.path === location.pathname) {
      if (navType !== 'PUSH' || prev.perspective === perspective) return;
      document.querySelector<HTMLElement>('.cx-main')?.focus({ preventScroll: true });
    }
    if (inDsh) {
      const scroller = document.querySelector<HTMLElement>('.dota2ai-dsh-host > .cx');
      if (scroller) scroller.scrollTop = 0;
    } else {
      window.scrollTo?.(0, 0);
    }
  }, [location.pathname, location.hash, perspective, navType, inDsh]);

  return null;
};

/** Emits one lightweight route-bucket `page_view` event on each pathname transition on the web surface. */
const PageViewTracker: React.FC = () => {
  const { pathname } = useLocation();
  const { lang } = useLang();
  const inDsh = useDota2AiRuntime().surface === 'dsh';
  const lastTrackedRef = useRef<string | null>(null);

  useEffect(() => {
    if (inDsh) return;
    if (lastTrackedRef.current === pathname) return;
    lastTrackedRef.current = pathname;
    trackPageView(pathname, lang);
  }, [pathname, lang, inDsh]);

  return null;
};

/**
 * Route table, exported separately from BrowserRouter so tests can render it
 * under a MemoryRouter. Routes:
 *  - `/`                    Focused command portal (guest) or lazy personal cockpit (bound)
 *  - `/r/:matchId`          Lazy Match Studio / Deep Replay Review
 *  - `/p/:accountId`        Lazy Player Hub & Cross-Match Coach
 *  - `/patch`               Lazy Patch Notes & Patch Advisor
 *  - `/pve`                 Midway of Madness hero guides, advisor and run reviews
 *  - `/developers`          Lazy DSH / BYOK / MCP / CLI / HTTP docs
 *  - `/community[/:topicId]` Lazy Community Discussion Board & Threads
 *  - `/stats`               Lazy Public Usage & Channel Monitoring Dashboard
 */
export const AppRoutes: React.FC = () => {
  useVisualViewportHeight();
  return (
    <PanelHistoryProvider>
      <ScrollManager />
      <PageViewTracker />
      <Routes>
        <Route path="/r/:matchId" element={<LazyRoute><AgentMatchPage /></LazyRoute>} />
        <Route path="/p/:accountId" element={<LazyRoute><PlayerHub /></LazyRoute>} />
        <Route path="/patch" element={<LazyRoute><PatchPage /></LazyRoute>} />
        <Route path="/study" element={<LazyRoute><StudyPage /></LazyRoute>} />
        <Route path="/pve" element={<LazyRoute><MidwayPage /></LazyRoute>} />
        <Route path="/developers" element={<LazyRoute><DevelopersPage /></LazyRoute>} />
        <Route path="/community" element={<LazyRoute><CommunityPage /></LazyRoute>} />
        <Route path="/community/:topicId" element={<LazyRoute><CommunityPage /></LazyRoute>} />
        <Route path="/stats" element={<LazyRoute><StatsPage /></LazyRoute>} />
        <Route path="/" element={<CoachHome />} />
        <Route path="*" element={<ToHome />} />
      </Routes>
    </PanelHistoryProvider>
  );
};

const App: React.FC = () => (
  <BrowserRouter>
    <I18nProvider>
      <PublicPageHead />
      <AppRoutes />
    </I18nProvider>
  </BrowserRouter>
);

export default App;
