import React from 'react';
import { Shell } from '../coach/CoachApp';
import { WatchSpectraMatchLink } from '../coach/WatchSpectra';
import type { CoachReport } from '../coach/types';
import { SafeImg } from '../coach/ui';
import type { AgentHero } from './api';
import { FactionCrest } from './DotaIcons';
import { itemIconUrl } from './dotaAssets';
import { posterVars } from './heroHue';
import { heroLabel, MATCH_PAGE_COPY as T, type Bi, type Lang } from './useMatchReviewMachine';

const Portrait: React.FC<{ hero: AgentHero; report: CoachReport | null }> = ({ hero, report }) => {
  const img = report?.players.find((p) => p.hero.id === hero.hero_id)?.hero.img;
  return img ? <SafeImg src={img} alt="" className="ag-portrait" /> : <span className="ag-portrait ag-portrait--blank" aria-hidden="true" />;
};

const PARTY_CTA = {
  title: { en: 'Played in a party? Rewatch the match together', zh: '开黑打完聊两句？三阶段录像复盘', ru: 'Играли в пати? Пересмотрите матч вместе', es: '¿Jugasteis en grupo? Repasad la partida juntos' },
  desc: {
    en: 'Recap all 5 teammates across Laning, Midgame & Late Fights with clickable 2D replays and a chat-ready party card.',
    zh: '按对线 / 中期 / 关键团三幕梳理名场面，自带 2D 沙盘回放与群聊花絮卡。',
    ru: 'Разбор всех 5 героев по лайнингу, мидгейму и поздним дракам с 2D-повторами и карточкой для чата.',
    es: 'Repasa a los 5 compañeros en Líneas, Juego medio y Peleas tardías con repeticiones 2D interactivas y tarjeta lista para compartir.',
  },
  btn: { en: 'Party Match Recap →', zh: '开黑复盘局 →', ru: 'Командный разбор →', es: 'Resumen en grupo →' },
} as const;

interface HeroPickerViewProps {
  header: React.ReactNode;
  banner?: React.ReactNode;
  matchId?: string;
  lang: Lang;
  roster: AgentHero[];
  board: CoachReport | null;
  arrivedBy: 'team' | 'share' | null;
  hasUnknownHeroParam: boolean;
  onPickHero: (key: string) => void;
  onOpenTeamAudit?: () => void;
}

export const HeroPickerView: React.FC<HeroPickerViewProps> = ({
  header, banner = null, matchId, lang, roster, board, arrivedBy, hasUnknownHeroParam, onPickHero, onOpenTeamAudit,
}) => {
  const t = (b: Bi) => b[lang] ?? b.en;
  return (
    <Shell>
      {header}
      {banner}
      {onOpenTeamAudit && (
        <aside className="ag-pick-party" aria-label={t(PARTY_CTA.title)}>
          <div className="ag-pick-party-copy">
            <h2>{t(PARTY_CTA.title)}</h2>
            <p>{t(PARTY_CTA.desc)}</p>
          </div>
          <button type="button" className="ag-btn is-primary ag-pick-party-btn" onClick={onOpenTeamAudit}>
            {t(PARTY_CTA.btn)}
          </button>
        </aside>
      )}
      <section className="ag-pick">
        <h1>{t(T.pick)}</h1>
        {arrivedBy === 'team' && <p className="ag-pick-from">{t(T.fromTeam)}</p>}
        <p className="ag-pick-sub">{t(T.pickSub)}</p>
        {hasUnknownHeroParam && <p className="ag-warn" role="alert">{t(T.unknownHero)}</p>}
        {(['radiant', 'dire'] as const).map((team) => {
          const won = typeof board?.match?.radiant_win === 'boolean'
            ? (team === 'radiant' ? board.match.radiant_win : !board.match.radiant_win)
            : null;
          return (
            <div key={team} className={`ag-pick-team is-${team}`}>
              <p className={`ag-team is-${team}`}>
                <FactionCrest side={team} size={13} />
                <span>{t(T[team])}</span>
                {won === true && <span className="ag-pick-win">★</span>}
              </p>
              <div className="ag-pick-row">
                {roster.filter((h) => h.team === team).map((h) => {
                  const pl = board?.players?.find((p) => p.hero.id === h.hero_id);
                  const kda = Array.isArray(pl?.kda) ? `${pl.kda[0]} / ${pl.kda[1]} / ${pl.kda[2]}` : null;
                  const nw = typeof pl?.net_worth === 'number' && Number.isFinite(pl.net_worth)
                    ? (pl.net_worth >= 1000 ? `${(pl.net_worth / 1000).toFixed(1)}k` : String(Math.round(pl.net_worth)))
                    : null;
                  const miniItems = Array.isArray(pl?.items) ? pl.items.filter((it) => Boolean(it && (it.img || it.key))).slice(0, 6) : [];
                  return (
                    <button
                      key={h.hero}
                      type="button"
                      className="pz-own-hero"
                      style={posterVars(h.hero) as React.CSSProperties}
                      onClick={() => onPickHero(h.hero)}
                    >
                      <Portrait hero={h} report={board} />
                      <span className="ag-pick-meta">
                        <span className="ag-pick-name">{heroLabel(h, lang)}</span>
                        {(kda || nw) && (
                          <small className="ag-pick-kda">
                            {kda && <span>{kda}</span>}
                            {nw && <span className="ag-pick-nw">{nw}</span>}
                          </small>
                        )}
                        {miniItems.length > 0 && (
                          <span className="ag-pick-items" aria-hidden="true">
                            {miniItems.map((it, idx) => {
                              const src = it.img ?? itemIconUrl(it.key);
                              return src ? <SafeImg key={`${it.key}-${idx}`} src={src} alt="" className="ag-pick-item" /> : null;
                            })}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </section>
      {matchId && <WatchSpectraMatchLink matchId={matchId} lang={lang} variant="banner" />}
    </Shell>
  );
};
