import React from 'react';
import { Link } from 'react-router-dom';
import type { AgentHero } from '../agent/api';
import { DotaHeroMini } from '../agent/DotaAssetIcons';
import type { CoachReport } from '../coach/types';
import './studio.css';

type Lang = 'en' | 'zh' | 'ru' | 'es';
type Bi = Record<Lang, string>;

const T = {
  backPlayer: {
    en: 'Back to Player Coach',
    zh: '返回跨场教练诊断',
    ru: 'Назад к профилю игрока',
    es: 'Volver al entrenador de jugador',
  },
  focusLabel: {
    en: 'Focus from Player Coach',
    zh: '来自跨场诊断的关注点',
    ru: 'Фокус из кросс-матчевой диагностики',
    es: 'Enfoque del entrenador de jugador',
  },
  askFocus: {
    en: 'Ask coach about this',
    zh: '围绕此焦点问教练',
    ru: 'Спросить тренера об этом',
    es: 'Preguntar al entrenador',
  },
  rosterNav: {
    en: 'Switch hero in this match',
    zh: '一键切换本局 10 位英雄',
    ru: 'Переключить героя матча',
    es: 'Cambiar de héroe en esta partida',
  },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света', es: 'Radiant' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы', es: 'Dire' },
} satisfies Record<string, Bi>;

export interface MatchOriginContext {
  fromPlayer?: string | null;
  focus?: string | null;
}

export interface StudioContextBarProps {
  lang: Lang;
  roster: AgentHero[];
  activeHero: string;
  board?: CoachReport | null;
  origin?: MatchOriginContext | null;
  onPickHero: (heroKey: string) => void;
  onAskFocus?: (focusText: string) => void;
}

/**
 * Compact 10-hero 1-click roster switcher + zero-PII Player Coach return/focus strip.
 * Placed directly under PosterHeader so players can switch between all 10 heroes in 1 click
 * without losing their place or bloating the match poster itself.
 */
export const StudioContextBar: React.FC<StudioContextBarProps> = ({
  lang,
  roster,
  activeHero,
  board = null,
  origin = null,
  onPickHero,
  onAskFocus,
}) => {
  const t = (b: Bi) => b[lang] ?? b.en;
  const fromPlayer = typeof origin?.fromPlayer === 'string' && /^\d{1,12}$/.test(origin.fromPlayer.trim())
    ? origin.fromPlayer.trim()
    : null;
  const focus = typeof origin?.focus === 'string' && origin.focus.trim() ? origin.focus.trim() : null;
  const radiant = roster.filter((h) => h.team === 'radiant');
  const dire = roster.filter((h) => h.team === 'dire');
  const hasRoster = radiant.length > 0 || dire.length > 0;

  if (!fromPlayer && !focus && !hasRoster) return null;

  const seatOf = (h: AgentHero) => board?.players?.find(
    (p) => (h.hero_id != null && p.hero?.id === h.hero_id) || p.hero?.slug === h.hero,
  ) ?? null;

  const renderTeam = (list: AgentHero[], side: 'radiant' | 'dire') => {
    if (!list.length) return null;
    return (
      <div className={`st-roster-group is-${side}`} role="group" aria-label={t(T[side])}>
        <span className="st-roster-side" aria-hidden="true">{t(T[side])}</span>
        {list.map((h) => {
          const isCurrent = h.hero === activeHero;
          const label = h[lang] ?? h.en;
          const seat = seatOf(h);
          const kda = Array.isArray(seat?.kda) && seat!.kda.length >= 3 ? `${seat!.kda[0]}/${seat!.kda[1]}/${seat!.kda[2]}` : null;
          return (
            <button
              key={h.hero}
              type="button"
              className={`st-roster-btn is-${side}${isCurrent ? ' is-active' : ''}`}
              aria-pressed={isCurrent}
              title={kda ? `${label} (${kda})` : label}
              onClick={() => { if (!isCurrent) onPickHero(h.hero); }}
            >
              <DotaHeroMini heroKey={h.hero} src={seat?.hero?.img ?? null} size="xs" />
              <span className="st-roster-name">{label}</span>
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="st-ctx-wrap">
      {(fromPlayer || focus) && (
        <aside className="st-ctx-origin" aria-label={t(T.focusLabel)}>
          {fromPlayer && (
            <Link to={`/p/${fromPlayer}?lang=${lang}#player-coach`} className="st-ctx-back">
              <span aria-hidden="true">←</span> {t(T.backPlayer)}
            </Link>
          )}
          {focus && (
            <p className="st-ctx-focus">
              <strong>{t(T.focusLabel)}:</strong> <span>{focus}</span>
            </p>
          )}
          {focus && onAskFocus && (
            <button type="button" className="st-ctx-ask" onClick={() => onAskFocus(focus)}>
              {t(T.askFocus)}
            </button>
          )}
        </aside>
      )}
      {hasRoster && (
        <nav className="st-roster-bar" aria-label={t(T.rosterNav)}>
          {renderTeam(radiant, 'radiant')}
          {renderTeam(dire, 'dire')}
        </nav>
      )}
    </div>
  );
};
