import React, { Component, useEffect, useRef, type ReactNode } from 'react';
import { MemoryRouter, parsePath, useNavigate } from 'react-router-dom';
import { AppRoutes } from '../../../../src/App';
import { useTheme } from '../../../../src/coach/themeStore';
import { I18nProvider, useI18n } from '../../../../src/v2/i18n/I18nProvider';
import type { LocaleKey } from './locales';

export interface PanelNavigationState {
  path: string;
  revision: number;
  sessionId?: string;
  reviewTicket?: number;
}

class PanelErrorBoundary extends Component<
  { children: ReactNode; t: (key: LocaleKey) => string },
  { hasError: boolean; revision: number }
> {
  state = { hasError: false, revision: 0 };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <section className="dota2ai-dsh-error" role="alert">
          <h2>{this.props.t('renderErrorTitle')}</h2>
          <p>{this.props.t('renderErrorBody')}</p>
          <button
            type="button"
            onClick={() => this.setState((s) => ({ hasError: false, revision: s.revision + 1 }))}
          >
            {this.props.t('restore')}
          </button>
        </section>
      );
    }
    return <React.Fragment key={this.state.revision}>{this.props.children}</React.Fragment>;
  }
}

/** Sync external navigation requests (e.g. clicking a `ToolCard` in DSH chat) into `MemoryRouter`. */
const NavigationBridge: React.FC<{ nav: PanelNavigationState; hostLang: 'en' | 'zh' | 'ru' | 'es' }> = ({ nav, hostLang }) => {
  const navigate = useNavigate();
  const { lang, setLang } = useI18n();
  const lastRev = useRef(nav.revision);
  const syncedInitialLang = useRef(false);

  useEffect(() => {
    if (!syncedInitialLang.current) {
      syncedInitialLang.current = true;
      if (lang !== hostLang && !nav.path.includes('lang=')) {
        setLang(hostLang);
      }
    }
  }, [hostLang, lang, nav.path, setLang]);

  useEffect(() => {
    if (nav.revision !== lastRev.current) {
      lastRev.current = nav.revision;
      navigate(nav.path, {state:nav.reviewTicket ? {reviewTicket:nav.reviewTicket} : null});
    }
  }, [nav.path, nav.revision, navigate]);

  return null;
};

export interface Dota2AiPanelProps {
  t: (key: LocaleKey) => string;
  useNav: <T>(selector: (state: PanelNavigationState) => T) => T;
}

export const Dota2AiPanel: React.FC<Dota2AiPanelProps> = ({ t, useNav }) => {
  const nav = useNav((s) => s);
  const theme = useTheme();
  const openLabel = t('open');
  const hostLang: 'en' | 'zh' | 'ru' | 'es' = openLabel.includes('打开')
    ? 'zh'
    : openLabel.includes('Открыть')
      ? 'ru'
      : openLabel.includes('Abrir')
        ? 'es'
        : 'en';
  const initialPath = nav.path || `/?lang=${hostLang}`;

  return (
    <div className="dota2ai-dsh-host" data-theme={theme} data-testid="dota2ai-dsh-panel">
      <PanelErrorBoundary t={t}>
        <MemoryRouter initialEntries={[nav.reviewTicket ? {...parsePath(initialPath),state:{reviewTicket:nav.reviewTicket}} : initialPath]}>
          <I18nProvider>
            <NavigationBridge nav={nav} hostLang={hostLang} />
            <AppRoutes />
          </I18nProvider>
        </MemoryRouter>
      </PanelErrorBoundary>
    </div>
  );
};
