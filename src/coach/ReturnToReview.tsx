import React from 'react';
import { History } from './Icons';
import { Link } from 'react-router-dom';
import { useUserState } from '../user/userStore';
import { useCoachPreferences } from './coachStore';
import { clock, useLang } from './ui';

const T = {
  recent: { en: 'Recent reviews on this device', zh: '本机最近复盘', ru: 'Недавние разборы на устройстве', es: 'Análisis recientes en este dispositivo' },
  drillsTitle: { en: 'Saved plays', zh: '收藏的复盘片段', ru: 'Сохранённые моменты', es: 'Jugadas guardadas' },
  drillDone: { en: 'Clear', zh: '取消收藏', ru: 'Убрать', es: 'Quitar' },
  drillSource: { en: 'Match #{id}', zh: '来自比赛 #{id}', ru: 'Матч #{id}', es: 'Partida #{id}' },
};

/** A guest can bookmark a play too. Reuse existing local records without fetching a player. */
export const ReturnToReview: React.FC<React.PropsWithChildren<{ compact?: boolean }>> = ({ compact = false, children }) => {
  const { lang, L } = useLang();
  const coachPrefs = useCoachPreferences('pvp');
  const { reviewedMeta } = useUserState();
  const latest = Object.entries(reviewedMeta)
    .filter(([id]) => /^[1-9]\d{0,12}$/.test(id))
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, 3);
  return (
    <>
      {latest.length > 0 && (
        <nav className="hp-history" aria-label={L(T.recent)}>
          <span><History size={17} />{L(T.recent)}</span>
          {latest.map(([id, { hero }]) => (
            <Link key={id} to={`/r/${id}?${hero ? `hero=${encodeURIComponent(hero)}&` : ''}lang=${lang}`}>#{id}</Link>
          ))}
        </nav>
      )}
      {coachPrefs.drills.length > 0 && (
        <section className="hp-pins" data-compact={compact}>
          <h2>{L(T.drillsTitle)}</h2>
          <ul className="hc-drills">
            {coachPrefs.drills.map((d) => (
              <li key={d.id} className="hc-drill-item">
                <div className="hc-drill-copy">
                  <strong className="hc-drill-title">{d.title || d.do}</strong>
                  {d.when && <span className="hc-drill-when">{d.when}</span>}
                  {d.title && d.do && d.do !== d.title && <span className="hc-drill-do">{d.do}</span>}
                </div>
                <div className="hc-drill-ops">
                  {d.matchId && /^[1-9]\d{0,12}$/.test(d.matchId) && (
                    <Link
                      to={`/r/${d.matchId}?${d.hero ? `hero=${encodeURIComponent(d.hero)}&` : ''}lang=${lang}${d.clockSec == null ? '' : `&t=${d.clockSec}&frame=clock`}`}
                      className="hc-drill-link"
                    >
                      {L(T.drillSource).replace('{id}', d.matchId)}
                      {d.clockSec != null && <> · <time>{clock(d.clockSec)}</time></>}
                    </Link>
                  )}
                  <button
                    type="button"
                    className="hc-drill-done"
                    onClick={() => coachPrefs.unpinDrill(d.id)}
                  >
                    {L(T.drillDone)}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {children}
    </>
  );
};
