import React, { Component, Suspense, lazy, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useVisualViewportHeight } from './app/useVisualViewportHeight';
import { I18nProvider } from './v2/i18n/I18nProvider';
import { FlagsProvider } from './v2/FlagsProvider';
import { CoachHome, CoachPlayerPage } from './coach/CoachApp';
import { useLang } from './coach/ui';
import { useDota2AiRuntime } from './runtime/dota2aiRuntime';

const AgentMatchPage = lazy(() =>
  import('./agent/AgentMatchPage').then((m) => ({ default: m.AgentMatchPage })),
);

const ROUTE_COPY = {
  loading: {
    en: 'Loading review…',
    zh: '正在加载复盘页…',
    ru: 'Загружаем разбор…',
  },
  loadFailedTitle: {
    en: 'Could not load the review page',
    zh: '无法加载复盘页面',
    ru: 'Не удалось загрузить страницу разбора',
  },
  loadFailedBody: {
    en: 'Reload the page to fetch the latest version.',
    zh: '请刷新页面以加载最新版本。',
    ru: 'Обновите страницу, чтобы загрузить актуальную версию.',
  },
  reload: {
    en: 'Reload',
    zh: '刷新页面',
    ru: 'Обновить',
  },
};

const RouteFallback: React.FC = () => {
  const { L } = useLang();
  return (
    <main className="cx-route-loading">
      <p role="status" aria-live="polite" aria-busy="true">{L(ROUTE_COPY.loading)}</p>
    </main>
  );
};

class RouteChunkBoundary extends Component<
  { resetKey: string; title: string; body: string; reloadLabel: string; children: ReactNode },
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
        <main className="cx-route-loading">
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

const LazyMatchRoute: React.FC = () => {
  const { L } = useLang();
  const { pathname } = useLocation();
  const inDsh = useDota2AiRuntime().surface === 'dsh';
  const body = (
    <Suspense fallback={<RouteFallback />}>
      <AgentMatchPage />
    </Suspense>
  );
  // In DSH the host panel wraps AppRoutes in its own PanelErrorBoundary (without full-window reload).
  if (inDsh) return body;
  return (
    <RouteChunkBoundary
      resetKey={pathname}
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
  return <Navigate to={lang === 'en' || lang === 'zh' || lang === 'ru' ? `/?lang=${lang}` : '/'} replace />;
};

/**
 * Route table, exported separately from BrowserRouter so tests can render it
 * under a MemoryRouter. The coach is the only UI: home `/`, review `/r/:id`,
 * player `/p/:id`. Any other path goes to the home page. The visualViewport
 * `--app-height` sync runs here so it applies on every route.
 */
export const AppRoutes: React.FC = () => {
  useVisualViewportHeight();
  return (
    <Routes>
      <Route path="/r/:matchId" element={<LazyMatchRoute />} />
      <Route path="/p/:accountId" element={<CoachPlayerPage />} />
      <Route path="/" element={<CoachHome />} />
      <Route path="*" element={<ToHome />} />
    </Routes>
  );
};

const App: React.FC = () => (
  <BrowserRouter>
    <I18nProvider>
      <FlagsProvider>
        <AppRoutes />
      </FlagsProvider>
    </I18nProvider>
  </BrowserRouter>
);

export default App;
