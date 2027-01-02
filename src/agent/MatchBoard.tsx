import React, { useId, useRef, useState } from 'react';
import { SafeImg } from '../coach/ui';
import type { CoachReport, Player } from '../coach/types';
import { itemIconUrl } from './dotaAssets';
import { CrossedSwordsIcon, FactionCrest } from './DotaIcons';
import { TenBoard,hasTen } from '../studio/TenBoard';

type Lang = 'en' | 'zh' | 'ru' | 'es';
type Bi = Record<Lang, string>;

const T = {
  scoreboard: { en: 'Scoreboard', zh: '记分板', ru: 'Таблица матча', es: 'Marcador' },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света', es: 'Radiant' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы', es: 'Dire' },
  won: { en: 'victory', zh: '胜利', ru: 'победа', es: 'Victoria' },
  you: { en: 'you', zh: '你', ru: 'вы', es: 'tú' },
  yourSide: { en: 'your side', zh: '你方', ru: 'ваша команда', es: 'tu equipo' },
  teamWorth: { en: 'net worth', zh: '总经济', ru: 'ценность', es: 'valor neto' },
  gold: { en: 'Gold lead by minute', zh: '每分钟经济差', ru: 'Перевес по золоту по минутам', es: 'Ventaja de oro por minuto' },
  goldUp: { en: 'Radiant ahead', zh: '天辉领先', ru: 'Впереди Силы Света', es: 'Radiant por delante' },
  goldMine: { en: 'Your side ahead', zh: '你方领先', ru: 'Ваша команда впереди', es: 'Tu equipo por delante' },
  goldTheirs: { en: 'Their side ahead', zh: '对方领先', ru: 'Соперники впереди', es: 'Equipo rival por delante' },
  theirSide: { en: 'their side', zh: '对方', ru: 'соперники', es: 'equipo rival' },
  goldDown: { en: 'Dire ahead', zh: '夜魇领先', ru: 'Впереди Силы Тьмы', es: 'Dire por delante' },
  goldEven: { en: 'Even', zh: '持平', ru: 'Ровно', es: 'Empatados' },
  goldEnd: { en: 'at the end', zh: '结束时', ru: 'в конце', es: 'al final' },
  goldReplay: { en: 'Net worth lead by minute (from the replay)', zh: '每分钟净值差（来自录像）', ru: 'Перевес по нетворсу (из реплея)', es: 'Ventaja de valor neto por minuto (de la repetición)' },
  goldReplayEarned: { en: 'Gold lead by minute (from the replay)', zh: '每分钟经济差（来自录像）', ru: 'Перевес по золоту (из реплея)', es: 'Ventaja de oro por minuto (de la repetición)' },
  goldNone: { en: 'No minute-by-minute gold for this game yet: it comes with the replay review or with OpenDota\'s parse of the match.', zh: '这局还没有每分钟经济：录像复盘或 OpenDota 解析之后才有。', ru: 'Поминутного графика золота пока нет — он появится после разбора реплея или парсинга OpenDota.', es: 'Aún no hay oro minuto a minuto para esta partida: aparece tras el análisis de la repetición o el procesamiento de OpenDota.' },
  hero: { en: 'Hero', zh: '英雄', ru: 'Герой', es: 'Héroe' },
  level: { en: 'Lvl', zh: '等级', ru: 'Ур.', es: 'Nv.' },
  kda: { en: 'K / D / A', zh: '杀 / 死 / 助', ru: 'У / С / П', es: 'K / D / A' },
  lhdn: { en: 'LH / DN', zh: '正补 / 反补', ru: 'Д / О', es: 'UG / DN' },
  lhdnShort: { en: 'LH/DN', zh: '补刀', ru: 'Д/О', es: 'UG/DN' },
  worth: { en: 'Net worth', zh: '经济', ru: 'Нетворс', es: 'Valor neto' },
  gpm: { en: 'GPM', zh: 'GPM', ru: 'GPM', es: 'GPM' },
  gpmXpm: { en: 'GPM/XPM', zh: 'GPM/XPM', ru: 'GPM/XPM', es: 'GPM/XPM' },
  dmg: { en: 'Hero dmg', zh: '英雄伤害', ru: 'Урон', es: 'Daño a héroes' },
  dmgShort: { en: 'DMG', zh: '伤害', ru: 'Урон', es: 'Daño' },
  items: { en: 'Items', zh: '出装', ru: 'Предметы', es: 'Objetos' },
  done: { en: 'finished', zh: '成型', ru: 'собран', es: 'completado' },
  full: { en: 'Items and every number', zh: '出装和详细数据', ru: 'Предметы и все цифры', es: 'Objetos y todas las cifras' },
  askHero: { en: 'Ask coach', zh: '问教练', ru: 'Спросить', es: 'Preguntar' },
  askHeroAria: { en: 'Ask coach about {h}', zh: '向教练追问 {h} 的表现与出装', ru: 'Спросить тренера про {h}', es: 'Preguntar al entrenador sobre {h}' },
} satisfies Record<string, Bi>;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
// Filtering a missing sample would shift every later point back one minute.
function completeCurve(series: unknown): number[] {
  return Array.isArray(series) && Array.from(series).every(num) ? series : [];
}
const clock = (s: number) => `${Math.floor(Math.abs(s) / 60)}:${String(Math.floor(Math.abs(s)) % 60).padStart(2, '0')}`;
const thousands = (n: number) => n.toLocaleString('en-US');
/** 18,681 → "18.7k"; under 1,000 as it is. */
const k = (n: number) => (Math.abs(n) >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(Math.round(n)));

/**
 * The gold lead per minute, drawn as one line around zero.
 *
 * `adv` is Radiant's lead (OpenDota's radiant_gold_adv, or the replay's own). When the review is for a player
 * (`mine`: their side), the curve is told from that side, like every sentence of the review: above the line is
 * "your side ahead", below is "their side ahead", whichever team they were on. The colours stay the teams' own
 * (the same as the scoreboard under it), not "good / bad". With no player it reads Radiant above, Dire below.
 */
export const GoldCurve: React.FC<{ adv: number[]; lang: Lang; title?: Bi; mine?: 'radiant' | 'dire' | null; onJumpTime?: (sec: number) => void }> = ({ adv: radiantAdv, lang, title = T.gold, mine = null, onJumpTime }) => {
  const uid = useId();
  const svgRef = useRef<SVGSVGElement>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  // The side drawn above the line, and its lead.
  const up: 'radiant' | 'dire' = mine ?? 'radiant';
  const down: 'radiant' | 'dire' = up === 'radiant' ? 'dire' : 'radiant';
  const adv = up === 'radiant' ? radiantAdv : radiantAdv.map((v) => -v);
  const who = (side: 'radiant' | 'dire') => (mine ? `${(side === mine ? T.yourSide : T.theirSide)[lang]}${lang === 'zh' ? '（' : ' ('}${T[side][lang]}${lang === 'zh' ? '）' : ')'}` : T[side][lang]);
  const ahead = (side: 'radiant' | 'dire') => (mine ? (side === mine ? T.goldMine : T.goldTheirs)[lang] : (side === 'radiant' ? T.goldUp : T.goldDown)[lang]);
  const W = 640; const H = 136; const pad = 6;
  const max = Math.max(2000, ...adv.map((v) => Math.abs(v)));
  const x = (i: number) => pad + (i / Math.max(1, adv.length - 1)) * (W - 2 * pad);
  const y = (v: number) => H / 2 - (v / max) * (H / 2 - pad);
  const line = adv.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const area = `${x(0)},${H / 2} ${line} ${x(adv.length - 1)},${H / 2}`;
  const end = adv[adv.length - 1];
  const leader = end >= 0 ? up : down;
  const ticks = adv.map((_, i) => i).filter((i) => i > 0 && i % 10 === 0);
  const upColor = up === 'radiant' ? '#4cd478' : '#e85a4f';
  const downColor = down === 'radiant' ? '#4cd478' : '#e85a4f';
  const activeIdx = hoverIdx != null && hoverIdx >= 0 && hoverIdx < adv.length ? hoverIdx : null;
  const activeVal = activeIdx != null ? adv[activeIdx] : null;
  const activeLeader = activeVal != null ? (activeVal >= 0 ? up : down) : null;
  const pickFromClientX = (clientX: number) => {
    if (!Number.isFinite(clientX)) return;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    setHoverIdx(Math.round(ratio * (adv.length - 1)));
  };
  const onCurveKeyDown = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setHoverIdx((cur) => (cur == null ? adv.length - 1 : Math.max(0, cur - 1)));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setHoverIdx((cur) => (cur == null ? 0 : Math.min(adv.length - 1, cur + 1)));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHoverIdx(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setHoverIdx(adv.length - 1);
    } else if (e.key === 'Escape') {
      setHoverIdx(null);
    } else if (e.key === 'Enter' && onJumpTime && activeIdx != null) {
      e.preventDefault();
      onJumpTime(activeIdx * 60);
    }
  };
  return (
    <figure className="ag-gold">
      <figcaption>
        <span>{title[lang]}</span>
        <span className="ag-gold-end">{T.goldEnd[lang]} <b className={`is-${leader}`}>{who(leader)} +{thousands(Math.abs(Math.round(end)))}</b></span>
      </figcaption>
      <div className="ag-gold-wrap">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          tabIndex={0}
          aria-label={`${title[lang]}: ${T.goldEnd[lang]} ${who(leader)} +${thousands(Math.abs(Math.round(end)))}`}
          onPointerMove={(e) => pickFromClientX(e.clientX)}
          onPointerDown={(e) => pickFromClientX(e.clientX)}
          onClick={(e) => {
            if (!onJumpTime) return;
            const rect = svgRef.current?.getBoundingClientRect();
            if (!rect || rect.width <= 0) return;
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            const min = Math.round(ratio * (adv.length - 1));
            setHoverIdx(min);
            onJumpTime(min * 60);
          }}
          onMouseMove={(e) => pickFromClientX(e.clientX)}
          onPointerLeave={() => setHoverIdx(null)}
          onMouseLeave={() => setHoverIdx(null)}
          onBlur={() => setHoverIdx(null)}
          onKeyDown={onCurveKeyDown}
        >
          <defs>
            <clipPath id={`${uid}-ag-gold-up`}><rect x="0" y="0" width={W} height={H / 2} /></clipPath>
            <clipPath id={`${uid}-ag-gold-down`}><rect x="0" y={H / 2} width={W} height={H / 2} /></clipPath>
            <linearGradient id={`${uid}-grad-up`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={upColor} stopOpacity="0.4" />
              <stop offset="100%" stopColor={upColor} stopOpacity="0.04" />
            </linearGradient>
            <linearGradient id={`${uid}-grad-down`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={downColor} stopOpacity="0.04" />
              <stop offset="100%" stopColor={downColor} stopOpacity="0.4" />
            </linearGradient>
          </defs>
          {ticks.map((i) => <line key={i} className="ag-gold-tick" x1={x(i)} x2={x(i)} y1={0} y2={H} />)}
          <polygon className={`ag-gold-area is-${up}`} fill={`url(#${uid}-grad-up)`} points={area} clipPath={`url(#${uid}-ag-gold-up)`} />
          <polygon className={`ag-gold-area is-${down}`} fill={`url(#${uid}-grad-down)`} points={area} clipPath={`url(#${uid}-ag-gold-down)`} />
          <line className="ag-gold-zero" x1={0} x2={W} y1={H / 2} y2={H / 2} />
          <polyline className="ag-gold-line" points={line} />
          {activeIdx != null && activeVal != null && activeLeader && (
            <>
              <line className="ag-gold-cursor" x1={x(activeIdx)} x2={x(activeIdx)} y1={0} y2={H} />
              <circle className={`ag-gold-dot is-${activeLeader}`} cx={x(activeIdx)} cy={y(activeVal)} r="4" />
            </>
          )}
        </svg>
        {activeIdx != null && activeVal != null && activeLeader && (
          <div
            className="ag-gold-tip"
            role="status"
            style={{ left: `${Math.min(82, Math.max(18, (x(activeIdx) / W) * 100))}%` }}
          >
            <span className="ag-gold-tip-min">{activeIdx}:00</span>
            <b className={Math.round(activeVal) === 0 ? '' : `is-${activeLeader}`}>
              {Math.round(activeVal) === 0 ? T.goldEven[lang] : `${who(activeLeader)} +${thousands(Math.abs(Math.round(activeVal)))}`}
            </b>
          </div>
        )}
      </div>
      <div className="ag-gold-axis" aria-hidden="true">
        <span className={`is-${up}`}>▲ {ahead(up)}</span>
        {/* A minute label under a side label (the first and last eighth of the width) would be cut: only its line is drawn. */}
        <span>{ticks.filter((i) => x(i) / W > 0.14 && x(i) / W < 0.86).map((i) => <i key={i} style={{ left: `${(x(i) / W) * 100}%` }}>{i}:00</i>)}</span>
        <span className={`is-${down}`}>▼ {ahead(down)}</span>
      </div>
    </figure>
  );
};

/** Each player's items, with the time a key item was finished when the replay has it. */
const Items: React.FC<{ p: Player; spikes: Map<string, number>; lang: Lang }> = ({ p, spikes, lang }) => {
  const items = Array.isArray(p.items) ? p.items : [];
  if (!items.length) return <span className="ag-items is-empty">—</span>;
  return (
    <span className="ag-items">
      {items.map((it, i) => {
        const at = spikes.get(it.key);
        const name = it[lang] ?? it.en ?? it.key;
        const label = at != null ? `${name} · ${T.done[lang]} ${clock(at)}` : name;
        const img = it.img ?? itemIconUrl(it.key);
        return img ? <SafeImg key={`${it.key}-${i}`} src={img} alt={label} title={label} className="ag-item" /> : <span key={`${it.key}-${i}`} className="ag-item is-text" title={label}>{name}</span>;
      })}
    </span>
  );
};

const Row: React.FC<{ p: Player; me: boolean; spikes: Map<string, number>; lang: Lang }> = ({ p, me, spikes, lang }) => {
  const [kk, d, a] = Array.isArray(p.kda) ? p.kda : [null, null, null];
  const heroName = p.hero ? (p.hero[lang] ?? p.hero.en) : '';
  const hasSubstats = num(p.last_hits) || num(p.gpm) || num(p.hero_damage);
  return (
    <li className={`${p.radiant ? 'is-radiant' : 'is-dire'}${me ? ' is-me' : ''}`}>
      <span className="ag-row-hero">
        {p.hero?.img ? <SafeImg src={p.hero.img} alt={heroName} className="ag-portrait" /> : <span className="ag-portrait ag-portrait--blank" />}
        <span className="ag-row-name">{heroName}</span>{me && <em>{T.you[lang]}</em>}
        {num(p.level) && <span className="ag-row-lvl" title={T.level[lang]}>{p.level}</span>}
      </span>
      <span className="ag-kda" title={T.kda[lang]}>{kk ?? '–'} / {d ?? '–'} / {a ?? '–'}</span>
      <span className="ag-row-lh" title={T.lhdn[lang]}>{num(p.last_hits) ? `${p.last_hits} / ${num(p.denies) ? p.denies : '–'}` : ''}</span>
      <span className="ag-row-nw" title={T.worth[lang]}>{num(p.net_worth) ? k(p.net_worth) : ''}</span>
      <span className="ag-row-gpm" title={num(p.xpm) && num(p.gpm) ? `GPM ${p.gpm} · XPM ${p.xpm}` : T.gpm[lang]}>{num(p.gpm) ? p.gpm : ''}</span>
      <span className="ag-row-dmg" title={T.dmg[lang]}>{num(p.hero_damage) ? k(p.hero_damage) : ''}</span>
      {hasSubstats && (
        <span className="ag-row-substats">
          {num(p.last_hits) && <span><b>{T.lhdnShort[lang]}</b> {p.last_hits}/{num(p.denies) ? p.denies : '–'}</span>}
          {num(p.gpm) && <span><b>{T.gpmXpm[lang]}</b> {p.gpm}{num(p.xpm) ? `/${p.xpm}` : ''}</span>}
          {num(p.hero_damage) && <span><b>{T.dmgShort[lang]}</b> {k(p.hero_damage)}</span>}
        </span>
      )}
      <Items p={p} spikes={spikes} lang={lang} />
    </li>
  );
};

/**
 * One player as a tile (the ten players): the hero's picture over the name, K / D / A, net worth,
 * compact 6-item build icons right on the tile, and "you" on the reader's own.
 * What the match record does not hold is a dash or is left out — never a 0.
 */
const Tile: React.FC<{ p: Player; me: boolean; spikes: Map<string, number>; lang: Lang; onAskHero?: (heroSlug: string, heroName: string) => void }> = ({ p, me, spikes, lang, onAskHero }) => {
  const [kk, d, a] = Array.isArray(p.kda) ? p.kda : [null, null, null];
  const heroName = p.hero ? (p.hero[lang] ?? p.hero.en) : '';
  const heroSlug = p.hero?.slug ?? '';
  const items = Array.isArray(p.items) ? p.items.filter((it) => Boolean(it && (it.key || it.img))).slice(0, 6) : [];
  return (
    <li className={`pz-pl ${p.radiant ? 'is-radiant' : 'is-dire'}${me ? ' is-me' : ''}`}>
      {p.hero?.img ? <SafeImg src={p.hero.img} alt="" className="pz-pl-img" /> : <span className="pz-pl-img is-blank" aria-hidden="true" />}
      <b>{heroName}</b>
      <span className="pz-pl-kda" title={T.kda[lang]}>{num(kk) ? kk : '–'} / {num(d) ? d : '–'} / {num(a) ? a : '–'}</span>
      {num(p.net_worth) && <span className="pz-pl-nw">{T.worth[lang]} {k(p.net_worth)}</span>}
      {items.length > 0 && (
        <span className="pz-pl-items" aria-label={T.items[lang]}>
          {items.map((it, i) => {
            const at = spikes.get(it.key);
            const name = it[lang] ?? it.en ?? it.key;
            const label = at != null ? `${name} · ${T.done[lang]} ${clock(at)}` : name;
            const img = it.img ?? itemIconUrl(it.key);
            return img
              ? <SafeImg key={`${it.key}-${i}`} src={img} alt={label} title={label} className="pz-pl-item" />
              : <span key={`${it.key}-${i}`} className="pz-pl-item is-text" title={label}>{name}</span>;
          })}
        </span>
      )}
      {me && <em>{T.you[lang]}</em>}
      {onAskHero && heroSlug && (
        <button
          type="button"
          className="pz-pl-ask"
          aria-label={T.askHeroAria[lang].replace('{h}', heroName)}
          onClick={() => onAskHero(heroSlug, heroName)}
        >
          {T.askHero[lang]}
        </button>
      )}
    </li>
  );
};

/** Resolve and render a match's minute-by-minute gold lead curve (from OpenDota or replay trace), or null if unavailable. */
export const MatchGoldCurve: React.FC<{
  report: CoachReport | null;
  hero?: string | null;
  lang: Lang;
  replayLead?: number[] | null;
  replayLeadIs?: 'gold' | 'net_worth';
  onJumpTime?: (sec: number) => void;
}> = ({ report, hero = null, lang, replayLead = null, replayLeadIs = 'net_worth', onJumpTime }) => {
  const players = Array.isArray(report?.players) ? report!.players : [];
  const me = hero ? players.find((p) => p.hero?.slug === hero) ?? null : null;
  const recorded = completeCurve(report?.timeline?.radiant_gold_adv);
  const adv = recorded.length > 2 ? recorded : completeCurve(replayLead);
  if (adv.length <= 2) return null;
  const fromReplay = recorded.length <= 2;
  return (
    <GoldCurve
      adv={adv}
      lang={lang}
      mine={me ? (me.radiant ? 'radiant' : 'dire') : null}
      title={fromReplay ? (replayLeadIs === 'gold' ? T.goldReplayEarned : T.goldReplay) : T.gold}
      onJumpTime={onJumpTime}
    />
  );
};

/**
 * Both line-ups with what each player ended on — five tiles per side, with the full table
 * (level, K/D/A, last hits, net worth, GPM/XPM, hero damage and items) folded underneath —
 * plus the gold lead minute by minute.
 * All of it is the match record (the coach report), not the review's words.
 * `hero` is the player the review is for: their side comes first and their tile/row is marked.
 */
export const MatchBoard: React.FC<{ report: CoachReport; hero?: string | null; lang: Lang; /** The replay's own lead per minute: used when the match record has no gold curve. */ replayLead?: number[] | null; /** What that lead is: gold earned (summed from the replay's combat log) or net worth (the replay's graph). */ replayLeadIs?: 'gold' | 'net_worth'; /** Render the gold lead curve above the line-ups (set false when already displayed in #review-turn). */ showGoldCurve?: boolean; onAskHero?: (heroSlug: string, heroName: string) => void; onJumpTime?: (sec: number) => void }> = ({ report, hero = null, lang, replayLead = null, replayLeadIs = 'net_worth', showGoldCurve = true, onAskHero, onJumpTime }) => {
  const players = Array.isArray(report.players) ? report.players : [];
  const detailed = hasTen(report) && players.some(p=>p.detail);
  const me = hero ? players.find((p) => p.hero?.slug === hero) ?? null : null;
  const sides: boolean[] = me && !me.radiant ? [false, true] : [true, false];
  const m = report.match ?? ({} as CoachReport['match']);
  const winner = typeof m.radiant_win === 'boolean' ? m.radiant_win : null;
  const score = Array.isArray(m.score) && m.score.length===2 && m.score.every(num) ? m.score : null;
  const recorded = completeCurve(report.timeline?.radiant_gold_adv);
  // OpenDota's curve when the match record has it (what the review's tools were told); else the replay's own.
  const adv = recorded.length > 2 ? recorded : completeCurve(replayLead);
  const fromReplay = recorded.length <= 2 && adv.length > 2;
  const spikesBySlot = new Map<number, Map<string, number>>();
  for (const s of Array.isArray(report.spikes) ? report.spikes : []) {
    if (!s) continue;
    const at = new Map<string, number>();
    for (const it of s.items ?? []) if (it?.item?.key && !at.has(it.item.key)) at.set(it.item.key, it.time);
    spikesBySlot.set(s.slot, at);
  }
  const showHead = players.some((p) => num(p.net_worth));
  const teamOf = (radiant: boolean) => players.filter((p) => p.radiant === radiant);
  /** A side's table: the column names, then a row a player. */
  const table = (radiant: boolean) => (
    <>
      {showHead && (
        <p className="ag-cols" aria-hidden="true">
          <span>{T.hero[lang]}</span><span>{T.kda[lang]}</span><span>{T.lhdn[lang]}</span><span>{T.worth[lang]}</span><span>{T.gpm[lang]}</span><span>{T.dmg[lang]}</span><span>{T.items[lang]}</span>
        </p>
      )}
      <ul>{teamOf(radiant).map((p) => <Row key={p.slot} p={p} me={p === me} spikes={spikesBySlot.get(p.slot) ?? new Map()} lang={lang} />)}</ul>
    </>
  );
  return (
    <section className={detailed ? "ag-board tb-report" : "ag-board"} aria-label={T.scoreboard[lang]}>
      {detailed ? <TenBoard report={report} hero={hero} lang={lang} ask={onAskHero}
        jump={onJumpTime?(_,sec)=>onJumpTime(sec):undefined}/> : <h2>{T.scoreboard[lang]}</h2>}
      {!detailed && (winner != null || score || num(m.duration)) && (
        <p className="ag-board-head">
          {winner != null && <b className={winner ? 'is-radiant' : 'is-dire'}><FactionCrest side={winner ? 'radiant' : 'dire'} size={15} /> {lang === 'es' ? `${T.won[lang]} de ${winner ? T.radiant[lang] : T.dire[lang]}` : `${winner ? T.radiant[lang] : T.dire[lang]} ${T.won[lang]}`}</b>}
          {score && <span className="ag-board-score"><span className="is-radiant">{score[0]}</span> <CrossedSwordsIcon size={12} /> <span className="is-dire">{score[1]}</span></span>}
          {num(m.duration) && <span className="ag-board-pill">{clock(m.duration)}</span>}
          {(m.mode?.[lang] ?? m.mode?.en) && <span className="ag-board-pill">{m.mode?.[lang] ?? m.mode?.en}</span>}
        </p>
      )}
      {showGoldCurve && (adv.length > 2 ? <GoldCurve adv={adv} lang={lang} mine={me ? (me.radiant ? 'radiant' : 'dire') : null} title={fromReplay ? (replayLeadIs === 'gold' ? T.goldReplayEarned : T.goldReplay) : T.gold} onJumpTime={onJumpTime} /> : showHead && <p className="ag-gold-none">{T.goldNone[lang]}</p>)}
      {!detailed && sides.map((radiant) => {
        const team = teamOf(radiant);
        if (!team.length) return null;
        const totals = team.map(p=>p.net_worth);
        const worth = totals.every(num) ? totals.reduce((s,n)=>s+n,0) : null;
        return (
          <div key={String(radiant)} className={`ag-side ${radiant ? 'is-radiant' : 'is-dire'}`}>
            <h3>
              <span className="ag-side-title"><FactionCrest side={radiant ? 'radiant' : 'dire'} size={13} />{radiant ? T.radiant[lang] : T.dire[lang]}{me && me.radiant === radiant ? ` · ${T.yourSide[lang]}` : ''}</span>
              {worth != null && worth > 0 && <span className="ag-side-worth">{T.teamWorth[lang]} {thousands(worth)}</span>}
            </h3>
            <ul className="pz-five">{team.map((p) => <Tile key={p.slot} p={p} me={p === me} spikes={spikesBySlot.get(p.slot) ?? new Map()} lang={lang} onAskHero={onAskHero} />)}</ul>
          </div>
        );
      })}
      {players.length > 0 && (
        <details className="pz-board-full">
          <summary>{T.full[lang]}</summary>
          {sides.map((radiant) => (teamOf(radiant).length ? (
            <div key={String(radiant)} className={`ag-side ${radiant ? 'is-radiant' : 'is-dire'}`}>
              <h4><span className="ag-side-title"><FactionCrest side={radiant ? 'radiant' : 'dire'} size={13} />{radiant ? T.radiant[lang] : T.dire[lang]}</span></h4>
              {table(radiant)}
            </div>
          ) : null))}
        </details>
      )}
    </section>
  );
};
