import React from 'react';
import { Shell } from '../coach/CoachApp';
import type { CoachReport } from '../coach/types';
import { SafeImg } from '../coach/ui';
import type { AgentHero } from './api';
import { FactionCrest } from './DotaIcons';
import { heroLabel, MATCH_PAGE_COPY as T, type Bi, type Lang } from './useMatchReviewMachine';

const Portrait: React.FC<{ hero: AgentHero; report: CoachReport | null }> = ({ hero, report }) => {
  const img = report?.players.find((p) => p.hero.id === hero.hero_id)?.hero.img;
  return img ? <SafeImg src={img} alt="" className="ag-portrait" /> : <span className="ag-portrait ag-portrait--blank" aria-hidden="true" />;
};

const PARTY_CTA = {
  eyebrow: { en: 'Party Mode · 5-Player Shared Cache', zh: '开黑模式 · 5 人共享 1 次复盘', ru: 'Режим пати · Общий кэш на команду' },
  title: { en: 'Played in a party? Settle the blame by phase', zh: '开黑打完来分锅？三阶段录像审案', ru: 'Играли в пати? Разберите матч по этапам' },
  desc: {
    en: 'Audit all 5 teammates across Laning, Midgame & Late Fights with clickable replay evidence and a chat-ready roast card.',
    zh: '按对线 / 中期 / 后期关键团逐段调录像取证，自带 2D 沙盘对质与群聊战报卡。',
    ru: 'Разбор всех 5 героев по лайнингу, мидгейму и поздним дракам с 2D-повторами и карточкой для чата.',
  },
  btn: { en: 'Party Blame Audit →', zh: '开黑抓战犯 →', ru: 'Разбор команды →' },
} as const;

interface HeroPickerViewProps {
  header: React.ReactNode;
  lang: Lang;
  roster: AgentHero[];
  board: CoachReport | null;
  arrivedBy: 'team' | 'share' | null;
  hasUnknownHeroParam: boolean;
  onPickHero: (key: string) => void;
  onOpenTeamAudit?: () => void;
}

export const HeroPickerView: React.FC<HeroPickerViewProps> = ({
  header, lang, roster, board, arrivedBy, hasUnknownHeroParam, onPickHero, onOpenTeamAudit,
}) => {
  const t = (b: Bi) => b[lang] ?? b.en;
  return (
    <Shell>
      {header}
      {onOpenTeamAudit && (
        <aside className="ag-pick-party" aria-label={t(PARTY_CTA.title)}>
          <div className="ag-pick-party-copy">
            <span className="ag-pick-party-eyebrow">{t(PARTY_CTA.eyebrow)}</span>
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
                  const miniItems = Array.isArray(pl?.items) ? pl.items.filter((it) => Boolean(it?.img)).slice(0, 6) : [];
                  return (
                    <button key={h.hero} type="button" onClick={() => onPickHero(h.hero)}>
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
                            {miniItems.map((it, idx) => <SafeImg key={`${it.key}-${idx}`} src={it.img!} alt="" className="ag-pick-item" />)}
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
    </Shell>
  );
};
