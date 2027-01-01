import React, { Component, useLayoutEffect, useState, type ReactNode } from 'react';
import { MemoryRouter, parsePath } from 'react-router-dom';
import { AppRoutes } from '../../../../src/App';
import { useTheme } from '../../../../src/coach/themeStore';
import { PanelVisitContext, type PanelVisit } from '../../../../src/coach/panelHistory';
import { useUserState } from '../../../../src/user/userStore';
import { I18nProvider } from '../../../../src/v2/i18n/I18nProvider';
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

/** Owned by the plugin scope, which outlives the main slot. An explicit
 * ToolCard navigation starts a fresh visit even if it opens the same URL. */
export interface PanelResume {
  current?: { revision: number; owner: string | null; visit: PanelVisit };
}

export interface Dota2AiPanelProps {
  t: (key: LocaleKey) => string;
  useNav: <T>(selector: (state: PanelNavigationState) => T) => T;
  resume?: PanelResume;
}

function PanelRouter({ nav, owner, resume, hostLang }: {
  nav: PanelNavigationState; owner: string | null; resume?: PanelResume; hostLang: string;
}) {
  const [visit] = useState<PanelVisit>(() => {
    const last = resume?.current;
    return last?.revision === nav.revision && last.owner === owner ? last.visit : {};
  });
  useLayoutEffect(() => {
    if (resume) resume.current = { revision: nav.revision, owner, visit };
  }, [resume, nav.revision, owner, visit]);

  const last = resume?.current;
  const changedOwner = last?.revision === nav.revision && last.owner !== owner;
  const path = parsePath(changedOwner ? '/' : nav.path || '/');
  const params = new URLSearchParams(path.search);
  if (!params.has('lang')) params.set('lang', hostLang);
  const entry = { ...path, search: '?' + params, state: !changedOwner && nav.reviewTicket ? { reviewTicket: nav.reviewTicket } : null };
  return (
    <PanelVisitContext.Provider value={visit}>
      <MemoryRouter initialEntries={visit.history?.stack ?? [entry]} initialIndex={visit.history?.index}>
        <I18nProvider>
          <AppRoutes />
        </I18nProvider>
      </MemoryRouter>
    </PanelVisitContext.Provider>
  );
}

export const Dota2AiPanel: React.FC<Dota2AiPanelProps> = ({ t, useNav, resume }) => {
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
  const owner = useUserState().primaryAccountId;

  return (
    <div className="dota2ai-dsh-host" data-theme={theme} data-testid="dota2ai-dsh-panel">
      <PanelErrorBoundary t={t}>
        <PanelRouter key={JSON.stringify([nav.revision, owner])}
          nav={nav} owner={owner} resume={resume} hostLang={hostLang} />
      </PanelErrorBoundary>
    </div>
  );
};
