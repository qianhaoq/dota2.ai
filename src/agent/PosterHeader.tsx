/**
 * The poster at the top of a match page (#633, the poster look): the result, the score, the hero, and — once the
 * review is written — its verdict, one sentence to a line, on the hero's own colour with the hero's render.
 * It stands where the match banner and the review's lead stood. It states only what the scoreboard holds: a
 * field the scoreboard lacks is left out, never filled in.
 */
import { Check, Copy, Swap } from '../coach/Icons';
import React, { useEffect, useState } from 'react';
import type { CoachReport, Player } from '../coach/types';
import { InkPortrait } from '../studio/InkPortrait';
import { InkScene } from '../coach/InkScene';
import { useTheme } from '../coach/themeStore';
import type { AgentHero } from './api';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { DotaItemIcon } from './DotaAssetIcons';
import { heroRenderPath } from './dotaAssets';
import { posterVars } from './heroHue';
import { clockOf, verdictLines } from './posterText';
import { splitClockSegments } from './reviewShareCard';
import './poster.css';

type Lang = 'en' | 'zh' | 'ru' | 'es';

const T = {
  victory: { en: 'Victory', zh: '胜利', ru: 'Победа', es: 'Victoria' },
  defeat: { en: 'Defeat', zh: '败北', ru: 'Поражение', es: 'Derrota' },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света', es: 'Radiant' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы', es: 'Dire' },
  scoreLabel: { en: '{mine} {a}, {theirs} {b}', zh: '{mine} {a}，{theirs} {b}', ru: '{mine} {a}, {theirs} {b}', es: '{mine} {a}, {theirs} {b}' },
  kills: { en: 'kills', zh: '杀', ru: 'убийств', es: 'asesinatos' },
  deaths: { en: 'deaths', zh: '死', ru: 'смертей', es: 'muertes' },
  assists: { en: 'assists', zh: '助攻', ru: 'помощи', es: 'asistencias' },
  patch: { en: 'Patch {p}', zh: '版本 {p}', ru: 'Патч {p}', es: 'Parche {p}' },
  ranked: { en: 'ranked', zh: '天梯', ru: 'рейтинг', es: 'clasificatoria' },
  unranked: { en: 'unranked', zh: '普通匹配', ru: 'обычный', es: 'normal' },
  turbo: { en: 'Turbo', zh: '加速模式', ru: 'Турбо', es: 'Turbo' },
  turboHint: {
    en: 'Turbo: gold, experience, couriers and towers are sped up, so ranked timings are not used.',
    zh: '加速模式：经济、经验、信使和防御塔都加快了，所以不拿天梯的时间点来比。',
    ru: 'Турбо: золото, опыт, курьеры и башни ускорены, поэтому рейтинговые ориентиры не применяются.',
    es: 'Turbo: el oro, la experiencia, los mensajeros y las torres van acelerados, por lo que no se usan tiempos de clasificatoria.',
  },
  pve: { en: 'Bot / PVE', zh: '人机 / PVE', ru: 'Боты / PVE', es: 'Bots / PVE' },
  pveHint: {
    en: 'Bot / PVE / Event match: AI deep review is disabled.',
    zh: '人机 / PVE / 活动局：不开启 AI 深度复盘。',
    ru: 'Матч с ботами / PVE / событие: ИИ-разбор отключён.',
    es: 'Partida contra bots / PVE / evento: análisis con IA desactivado.',
  },
  custom: { en: 'Custom', zh: '娱乐模式', ru: 'Кастомный', es: 'Personalizada' },
  customHint: {
    en: 'Non-standard / custom mode: ranked timing baselines are not used.',
    zh: '非标准 / 娱乐模式：不套用天梯时间标尺。',
    ru: 'Нестандартный режим: рейтинговые ориентиры не применяются.',
    es: 'Modo no estándar: no se usan tiempos de clasificatoria.',
  },
  match: { en: 'Match {id}', zh: '比赛 {id}', ru: 'Матч {id}', es: 'Partida {id}' },
  copy: { en: 'Copy this verdict', zh: '复制这句结论', ru: 'Скопировать вывод', es: 'Copiar veredicto' },
  copied: { en: 'Copied', zh: '已复制', ru: 'Скопировано', es: 'Copiado' },
  change: { en: 'Change hero', zh: '换英雄', ru: 'Сменить героя', es: 'Cambiar héroe' },
  yours: { en: 'Your hero', zh: '你的英雄', ru: 'Ваш герой', es: 'Tu héroe' },
  jumpClock: { en: 'Show {clock} on the map', zh: '在地图上看 {clock}', ru: 'Показать {clock} на карте', es: 'Ver {clock} en el mapa' },
  hudLabel: { en: 'Player endgame stats and items', zh: '本局战绩与终局装备', ru: 'Итоговые показатели и предметы', es: 'Estadísticas finales y objetos del jugador' },
  hudKda: { en: 'K / D / A', zh: 'K / D / A', ru: 'У / С / П', es: 'K / D / A' },
  hudLhDn: { en: 'LH / DN', zh: '正/反补', ru: 'Д / О', es: 'ÚG / DEN' },
  hudNw: { en: 'Net worth', zh: '经济', ru: 'Нетворс', es: 'Valor neto' },
  hudGpmXpm: { en: 'GPM / XPM', zh: 'GPM / XPM', ru: 'GPM / XPM', es: 'GPM / XPM' },
  hudDmg: { en: 'Hero dmg', zh: '英雄伤害', ru: 'Урон', es: 'Daño a héroes' },
  hudItems: { en: 'Final items', zh: '终局装备', ru: 'Итоговые предметы', es: 'Objetos finales' },
  done: { en: 'finished', zh: '成型', ru: 'собран', es: 'completado' },
} as const;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const fmtK = (n: number) => (Math.abs(n) >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

export interface PosterHeaderProps {
  matchId: string;
  lang: Lang;
  hero: AgentHero;
  board: CoachReport | null;
  /** The review's verdict once it is written; until then the poster names the hero. */
  verdict?: string | null;
  ink?: boolean;
  /** Choose another hero of this match. Without it the poster has no such button (a card on another page). */
  onPickHero?: (key: string | null) => void;
  /** The seat was found from the visitor's own account. */
  autoSelectedMine?: boolean;
  /** Controls of the page that belong in the header (solo review / team review). */
  extra?: React.ReactNode;
  /**
   * Show a second of the game on the page's map. Given when the page has a map of this replay: a clock in the
   * verdict is then a button to it, as it is in the rest of the review; without it a clock is plain text.
   */
  onJumpTime?: (sec: number) => void;
  /**
   * The poster as a card on a page about no hero (the home page's samples): it carries its own hero's colours,
   * its verdict is a heading of the level the page gives it, and the page's own action stands where the
   * poster's buttons are.
   */
  card?: { heading: 'h2' | 'h3'; action: React.ReactNode };
}

/** Where a hero's render is served: the site's own static files (the public site when hosted elsewhere). */
export function renderUrl(hero: string, surface: string): string {
  const base = surface === 'dsh' ? shareOrigin() : '';
  return base + heroRenderPath(hero);
}

export const PosterHeader: React.FC<PosterHeaderProps> = ({ matchId, lang, hero, board, ink = false, verdict = null, onPickHero, autoSelectedMine = false, extra = null, onJumpTime, card }) => {
  const t = (b: Record<Lang, string>) => b[lang] ?? b.en;
  const surface = useDota2AiRuntime().surface;
  const theme = useTheme();
  const m = board?.match;
  const players = Array.isArray(board?.players) ? board!.players : [];
  const seat: Player | null = players.find((p) => (hero.hero_id != null && p.hero?.id === hero.hero_id) || p.hero?.slug === hero.hero) ?? null;

  const radiantWin = typeof m?.radiant_win === 'boolean' ? m.radiant_win : null;
  const won = radiantWin == null ? null : hero.team === 'radiant' ? radiantWin : !radiantWin;
  const score = Array.isArray(m?.score) && m.score.length >= 2 && m.score.every(num) ? m.score : null;
  const mine = score ? (hero.team === 'radiant' ? score[0] : score[1]) : null;
  const theirs = score ? (hero.team === 'radiant' ? score[1] : score[0]) : null;
  const duration = num(m?.duration) ? clockOf(m.duration) : null;
  const kda = Array.isArray(seat?.kda) && seat.kda.length >= 3 && seat.kda.every(num) ? seat.kda : null;
  const lh = num(seat?.last_hits) ? seat.last_hits : null;
  const dn = num(seat?.denies) ? seat.denies : null;
  const nw = num(seat?.net_worth) ? seat.net_worth : null;
  const gpm = num(seat?.gpm) ? seat.gpm : null;
  const xpm = num(seat?.xpm) ? seat.xpm : null;
  const heroDmg = num(seat?.hero_damage) ? seat.hero_damage : null;
  const hudItems = Array.isArray(seat?.items) ? seat.items.filter((it) => Boolean(it && (it.key || it.img))).slice(0, 6) : [];
  const spikeTimes = new Map<string, number>();
  if (seat != null && Array.isArray(board?.spikes)) {
    const slotSpikes = board.spikes.find((s) => s && s.slot === seat.slot);
    for (const sp of slotSpikes?.items ?? []) {
      if (sp?.item?.key && num(sp.time) && !spikeTimes.has(sp.item.key)) {
        spikeTimes.set(sp.item.key, sp.time);
      }
    }
  }
  const hasHud = !card && Boolean(seat && (lh != null || nw != null || gpm != null || heroDmg != null || hudItems.length > 0));
  const isPve = m?.match_type === 'pve' || m?.is_pve === true || m?.review_supported === false;
  const isTurbo = !isPve && (m?.match_type === 'turbo' || m?.turbo === true || m?.game_mode === 23);
  const isCustom = !isPve && !isTurbo && m?.match_type === 'custom';
  const mode = m?.mode?.[lang] ?? m?.mode?.en ?? null;
  const typeLabel = m?.match_type_label?.[lang] ?? m?.match_type_label?.en ?? null;
  const patch = typeof m?.patch === 'string' && m.patch ? m.patch : null;
  const heroName = hero[lang] ?? hero.en;
  const side = t(hero.team === 'radiant' ? T.radiant : T.dire);
  const otherSide = t(hero.team === 'radiant' ? T.dire : T.radiant);
  const lines = verdictLines(verdict);
  const verdictWidth = [...(verdict ?? '')].reduce((n, ch) => n + (/[\u2e80-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1), 0);
  const isLongVerdict = !card && verdictWidth >= 100;

  // A render that does not load (a new hero, a host that blocks the site's files) leaves the poster without one.
  const [renderGone, setRenderGone] = useState(false);
  useEffect(() => { setRenderGone(false); }, [hero.hero]);

  const [copied, setCopied] = useState(false);
  useEffect(() => { setCopied(false); }, [verdict]);
  const copyVerdict = async () => {
    if (!verdict) return;
    try {
      await navigator.clipboard.writeText(verdict);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const who = [heroName, side, duration].filter(Boolean).join(lang === 'zh' ? '，' : ', ');

  /** A line of the verdict, its clocks as buttons to the map where the page has one. */
  const line = (text: string): React.ReactNode => {
    if (!onJumpTime) return text;
    const parts = splitClockSegments(text);
    if (!parts.some((seg) => seg.kind === 'clock')) return text;
    return parts.map((seg, i) => (seg.kind === 'clock' ? (
      <button
        key={i}
        type="button"
        className="pz-clock"
        title={t(T.jumpClock).replace('{clock}', seg.text)}
        aria-label={t(T.jumpClock).replace('{clock}', seg.text)}
        onClick={() => onJumpTime(seg.sec)}
      >
        {seg.text}
      </button>
    ) : <React.Fragment key={i}>{seg.text}</React.Fragment>));
  };

  const Root = card ? 'article' : 'header';
  const Verdict = card ? card.heading : 'h1';
  return (
    <Root
      id={card ? undefined : 'review-lead'}
      className={`pz-poster pz-match${card ? ' is-card pz-own-hero' : ''}${lines.length ? ' has-verdict' : ''}${isLongVerdict ? ' has-long-verdict' : ''}`}
      style={card ? (posterVars(hero.hero, theme) as React.CSSProperties) : undefined}
      data-hero={hero.hero}
      data-lang={lang}
    >
      <InkScene subject="rift" className="pz-landscape" />
      {!renderGone && (ink ?
        <InkPortrait hero={hero.hero} className="pz-render" loading="eager" onError={() => setRenderGone(true)}/> :
        <img className="pz-render" src={renderUrl(hero.hero, surface)} alt="" decoding="async" onError={() => setRenderGone(true)} />
      )}
      <div className="pz-text">
        <p className="pz-kick">
          {won != null && <b className={`pz-result ${won ? 'is-win' : 'is-loss'}`}>{t(won ? T.victory : T.defeat)}</b>}
          {mine != null && theirs != null && (
            <span className="pz-score" aria-label={t(T.scoreLabel).replace('{mine}', side).replace('{a}', String(mine)).replace('{theirs}', otherSide).replace('{b}', String(theirs))}>
              {mine} : {theirs}
            </span>
          )}
          <span className="pz-who">{who}</span>
          {autoSelectedMine && <span className="pz-mine">{t(T.yours)}</span>}
        </p>
        {lines.length > 0
          ? <Verdict className={`pz-verdict${isLongVerdict ? ' is-long' : ''}`}>{lines.map((text, i) => <span key={i}>{line(text)}</span>)}</Verdict>
          : <Verdict className="pz-verdict is-name"><span>{heroName}</span></Verdict>}
        <p className="pz-sub">
          {!hasHud && kda && (
            <>
              <span><b>{kda[0]}</b> {t(T.kills)}</span>
              <span><b>{kda[1]}</b> {t(T.deaths)}</span>
              <span><b>{kda[2]}</b> {t(T.assists)}</span>
            </>
          )}
          {patch && <span>{t(T.patch).replace('{p}', patch)}</span>}
          {isPve ? (
            <span title={t(T.pveHint)}>{typeLabel ?? mode ?? t(T.pve)}</span>
          ) : isTurbo ? (
            <span title={t(T.turboHint)}>{t(T.turbo)}</span>
          ) : isCustom ? (
            <span title={t(T.customHint)}>{mode ?? typeLabel ?? t(T.custom)}</span>
          ) : mode && (
            <span>{mode}{m?.ranked === true ? ` ${t(T.ranked)}` : m?.match_type === 'unranked' ? ` · ${t(T.unranked)}` : ''}</span>
          )}
          <span>{t(T.match).replace('{id}', matchId)}</span>
        </p>
        {hasHud && (
          <div className="pz-hud" role="region" aria-label={t(T.hudLabel)}>
            <div className="pz-hud-stats">
              {kda && (
                <div className="pz-hud-stat">
                  <span>{t(T.hudKda)}</span>
                  <b>{kda[0]} / {kda[1]} / {kda[2]}</b>
                </div>
              )}
              {lh != null && (
                <div className="pz-hud-stat">
                  <span>{t(T.hudLhDn)}</span>
                  <b>{lh}{dn != null ? ` / ${dn}` : ''}</b>
                </div>
              )}
              {nw != null && (
                <div className="pz-hud-stat is-gold">
                  <span>{t(T.hudNw)}</span>
                  <b>{fmtK(nw)}</b>
                </div>
              )}
              {gpm != null && (
                <div className="pz-hud-stat">
                  <span>{t(T.hudGpmXpm)}</span>
                  <b>{gpm}{xpm != null ? ` / ${xpm}` : ''}</b>
                </div>
              )}
              {heroDmg != null && (
                <div className="pz-hud-stat">
                  <span>{t(T.hudDmg)}</span>
                  <b>{fmtK(heroDmg)}</b>
                </div>
              )}
            </div>
            {hudItems.length > 0 && (
              <div className="pz-hud-items" aria-label={t(T.hudItems)}>
                {hudItems.map((it, idx) => {
                  const at = spikeTimes.get(it.key);
                  const name = it[lang] ?? it.en ?? it.key;
                  const label = at != null ? `${name} · ${t(T.done)} ${clockOf(at)}` : name;
                  return (
                    <span key={`${it.key}-${idx}`} className="pz-hud-item" title={label}>
                      <DotaItemIcon itemKey={it.key} src={it.img} alt={label} title={label} size="hud" />
                      {at != null && <time className="pz-hud-item-t">{clockOf(at)}</time>}
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}
        <div className="pz-actions">
          {card ? card.action : (
            <>
              {verdict && (
                <button type="button" className="pz-utility" onClick={copyVerdict}>
                  {copied ? <Check size={16} /> : <Copy size={16} />}
                  <span aria-live="polite">{t(copied ? T.copied : T.copy)}</span>
                </button>
              )}
              {onPickHero && <button type="button" className="pz-utility" onClick={() => onPickHero(null)}><Swap size={17} />{t(T.change)}</button>}
              {extra}
            </>
          )}
        </div>
      </div>
    </Root>
  );
};
