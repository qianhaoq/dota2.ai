import { InkScene } from '../coach/InkScene';
import React, { useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AccessModes } from '../coach/HomeBlocks';
import { HomeFeedback } from '../coach/HomeFeedback';
import { Sliders } from '../coach/Icons';
import { ByokKeyPanel } from '../coach/OwnModel';
import { Shell } from '../coach/Shell';
import type { Bi } from '../coach/types';
import { useLang } from '../coach/ui';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';

const EXAMPLE_MATCH = '9091400302';

const T = {
  title: {
    en: 'Connect to dota2.ai',
    zh: '接入 dota2.ai',
    ru: 'Подключение к dota2.ai',
    es: 'Conéctate a dota2.ai',
  },
  byok: {
    en: 'Set up a browser API key',
    zh: '设置浏览器 API Key',
    ru: 'Настроить API-ключ в браузере',
    es: 'Configurar la clave API del navegador',
  },
} satisfies Record<string, Bi>;

export const DevelopersPage: React.FC = () => {
  const { lang, L } = useLang();
  const inDsh = useDota2AiRuntime().surface === 'dsh';
  const navigate = useNavigate();
  const location = useLocation();
  const byok = useRef<HTMLElement>(null);
  useEffect(() => {
    if (location.hash !== '#byok') return;
    byok.current?.focus({ preventScroll: true });
    byok.current?.scrollIntoView?.({ block: 'start' });
  }, [location]);

  return (
    <Shell wide>
      <header className="st-page-head ink-mast">
        <div className="ink-mast-copy">
          <h1>{L(T.title)}</h1>
          {!inDsh && (
            <div className="ink-mast-actions">
              <Link to={{ search: location.search, hash: '#byok' }} className="st-key-link">
                <Sliders size={16} /> {L(T.byok)}
              </Link>
            </div>
          )}
        </div>
        <InkScene subject="tinkerer" />
      </header>
      <AccessModes matchId={EXAMPLE_MATCH} onWeb={() => navigate(`/?lang=${lang}`)} />
      {!inDsh && (
        <>
          <section className="st-key-panel" id="byok" tabIndex={-1} ref={byok} aria-label={L(T.byok)}>
            <ByokKeyPanel />
          </section>
          <HomeFeedback />
        </>
      )}
    </Shell>
  );
};
