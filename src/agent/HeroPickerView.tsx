import React from 'react';
import { inkPortraitUrl } from '../studio/InkPortrait';
import { InkScene } from '../coach/InkScene';
import { ChevronRight } from '../coach/Icons';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { Shell } from '../coach/Shell';
import { useTheme } from '../coach/themeStore';
import type { CoachReport } from '../coach/types';
import { SafeImg } from '../coach/ui';
import type { AgentHero } from './api';
import { FactionCrest } from './DotaIcons';
import { heroRenderPath, itemIconUrl } from './dotaAssets';
import { posterVars } from './heroHue';
import { heroLabel, MATCH_PAGE_COPY as T, type Bi, type Lang } from './useMatchReviewMachine';
import './inkHeroPicker.css';

// An unrecognised key can still use its scoreboard portrait. Failed images fall back to the bundled render.
const Portrait: React.FC<{ hero: AgentHero; src?: string | null }> = ({ hero, src }) => {
  const base = useDota2AiRuntime().surface === 'dsh' ? shareOrigin() : '';
  const art = inkPortraitUrl(hero.hero);
  const portrait = art || src;
  const [broken, setBroken] = React.useState<string>();
  return portrait && portrait !== broken
    ? <img className={art ? 'ag-portrait ink-portrait' : 'ag-portrait'} src={portrait} alt="" decoding="async" onError={() => setBroken(portrait)} />
    : <SafeImg className="ag-portrait is-render" src={base + heroRenderPath(hero.hero)} alt="" />;
};

const PARTY_CTA = {
  win: { en: 'Victory', zh: '胜利', ru: 'Победа', es: 'Victoria' },
  gold: { en: 'Net worth', zh: '总经济', ru: 'Нетворс', es: 'Patrimonio' },
  title: { en: 'Played together?', zh: '和朋友一起打的？', ru: 'Играли вместе?', es: '¿Jugasteis en grupo?' },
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
  const theme = useTheme();
  const players = Array.isArray(board?.players) ? board.players : [];
  return (
    <Shell wide>
      <div className="ag-pick-page ink-pick">
        <section className="ag-pick">
          <div className="ink-mast">
            <div className="ink-mast-copy">
              <h1>{t(T.pick)}</h1>
              {arrivedBy === 'team' && <p className="ag-pick-from">{t(T.fromTeam)}</p>}
              {header}
            </div>
            <InkScene subject="rift" />
          </div>
          {banner}
          {hasUnknownHeroParam && <p className="ag-warn" role="alert">{t(T.unknownHero)}</p>}
          <div className="ag-pick-teams">
            {(['radiant', 'dire'] as const).map((team) => {
              const won = typeof board?.match?.radiant_win === 'boolean'
                ? (team === 'radiant' ? board.match.radiant_win : !board.match.radiant_win)
                : null;
              return (
                <section key={team} aria-label={t(T[team])} className={`ag-pick-team is-${team}`}>
                  <h2 className={`ag-team is-${team}`}>
                    <FactionCrest side={team} size={13} />
                    <span>{t(T[team])}</span>
                    {won === true && <span className="ag-pick-win">{t(PARTY_CTA.win)}</span>}
                  </h2>
                  <div className="ag-pick-row">
                    {roster.filter((h) => h.team === team).map((h) => {
                      // Never match a player's numbers to another slot with a null ID.
                      const pl = players.find((p) => (h.hero_id != null && p.hero?.id === h.hero_id) || p.hero?.slug === h.hero);
                      const kda = Array.isArray(pl?.kda) && pl.kda.length >= 3 && pl.kda.every(Number.isFinite) ? `${pl.kda[0]} / ${pl.kda[1]} / ${pl.kda[2]}` : null;
                      const nw = typeof pl?.net_worth === 'number' && Number.isFinite(pl.net_worth)
                        ? (pl.net_worth >= 1000 ? `${(pl.net_worth / 1000).toFixed(1)}k` : String(Math.round(pl.net_worth)))
                        : null;
                      const miniItems = Array.isArray(pl?.items) ? pl.items.filter((it) => Boolean(it && (it.img || it.key))).slice(0, 6) : [];
                      return (
                        <button
                          key={h.hero}
                          type="button"
                          className="pz-own-hero"
                          style={posterVars(h.hero, theme) as React.CSSProperties}
                          onClick={() => onPickHero(h.hero)}
                        >
                          <Portrait hero={h} src={pl?.hero.img} />
                          <span className="ag-pick-meta">
                            <span className="ag-pick-name">{heroLabel(h, lang)}</span>
                            {(kda || nw) && (
                              <small className="ag-pick-kda">
                                {kda && <span>{kda}</span>}
                                {nw && <span className="ag-pick-nw" title={t(PARTY_CTA.gold)}>{nw}</span>}
                              </small>
                            )}
                          </span>
                          {miniItems.length > 0 && (
                            <span className="ag-pick-items" aria-hidden="true">
                              {miniItems.map((it, idx) => {
                                const src = it.img ?? itemIconUrl(it.key);
                                return src ? <SafeImg key={`${it.key}-${idx}`} src={src} alt="" title={it[lang] ?? it.en ?? it.key} className="ag-pick-item" /> : null;
                              })}
                            </span>
                          )}
                          <ChevronRight className="ag-pick-open" size={17} />
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        </section>
        {onOpenTeamAudit && (
          <aside className="ag-pick-party" aria-label={t(PARTY_CTA.title)}>
            <div className="ag-pick-party-copy">
              <h2>{t(PARTY_CTA.title)}</h2>
            </div>
            <button type="button" className="ag-btn ag-pick-party-btn" onClick={onOpenTeamAudit}>
              {t(PARTY_CTA.btn)}
            </button>
          </aside>
        )}
      </div>
    </Shell>
  );
};
