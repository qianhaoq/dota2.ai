/**
 * The home page's own parts in the Obsidian Forge look: the command portal headline
 * and lightweight sample review cards (decoupled from `src/agent/PosterHeader` &
 * `src/agent/poster.css` so the landing bundle stays lean).
 */
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { fetchReview, type AgentHero } from '../agent/api';
import { posterVars } from '../agent/heroHue';
import { clockOf, verdictLines } from '../agent/posterText';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { fetchScoreboard } from './api';
import { useTheme } from './themeStore';
import type { Bi, CoachReport } from './types';
import { useLang, type Lang } from './ui';
import './poster.css';

const T = {
  big: {
    en: ['How did that game', 'get away from you?'],
    zh: ['这局怎么输的？', '一句话告诉你。'],
    ru: ['Почему вы проиграли?', 'Ответ в одной фразе.'],
    es: ['¿Cómo se te escapó', 'esa partida?'],
  },
  sub: {
    en: 'Paste a match. The coach watches the replay and gives you one verdict, the concrete problems that cost the game, and mechanics-grounded fixes.',
    zh: '粘贴一场比赛。教练看完录像，给你一句核心结论，以及这局具体犯了哪些问题、按 Dota 2 机制怎么改能赢。',
    ru: 'Вставьте матч. Тренер смотрит реплей и даёт один вывод, конкретные ошибки и решения с опорой на механики Dota 2.',
    es: 'Pega una partida. El entrenador mira la repetición y te da un veredicto, los problemas concretos que costaron la partida y ajustes respaldados por las mecánicas de Dota 2.',
  },
  samples: { en: 'What a review looks like', zh: '一份复盘长这样', ru: 'Как выглядит разбор', es: 'Cómo se ve un análisis' },
  open: { en: 'Open this review', zh: '打开这份复盘', ru: 'Открыть разбор', es: 'Abrir este análisis' },
  victory: { en: 'Victory', zh: '胜利', ru: 'Победа', es: 'Victoria' },
  defeat: { en: 'Defeat', zh: '败北', ru: 'Поражение', es: 'Derrota' },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света', es: 'Radiant' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы', es: 'Dire' },
  patch: { en: 'Patch {p}', zh: '版本 {p}', ru: 'Патч {p}', es: 'Parche {p}' },
} as const;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Subtle pure-vector Dota 2 river & Ancient tactical contour backdrop behind the command portal. */
const WarRoomBackdrop: React.FC = () => (
  <svg
    className="hp-backdrop"
    viewBox="0 0 960 440"
    preserveAspectRatio="xMaxYMid slice"
    fill="none"
    aria-hidden="true"
  >
    <defs>
      <radialGradient id="hp-ember-glow" cx="84%" cy="22%" r="58%">
        <stop offset="0%" stopColor="#d0373c" stopOpacity="0.28" />
        <stop offset="48%" stopColor="#e4b55c" stopOpacity="0.09" />
        <stop offset="100%" stopColor="#0b0e14" stopOpacity="0" />
      </radialGradient>
      <linearGradient id="hp-river-line" x1="22%" y1="6%" x2="96%" y2="94%">
        <stop offset="0%" stopColor="#e4b55c" stopOpacity="0.04" />
        <stop offset="45%" stopColor="#e4b55c" stopOpacity="0.34" />
        <stop offset="100%" stopColor="#d0373c" stopOpacity="0.08" />
      </linearGradient>
    </defs>
    <rect width="960" height="440" fill="url(#hp-ember-glow)" />
    <g stroke="#d8e4f8" strokeOpacity="0.055" strokeWidth="1">
      <path d="M560 0V440 M660 0V440 M760 0V440 M860 0V440" />
      <path d="M480 90H960 M480 190H960 M480 290H960 M480 390H960" />
    </g>
    <path d="M520 -20 C620 80 700 185 785 265 C840 318 895 370 965 445" stroke="url(#hp-river-line)" strokeWidth="2.2" />
    <path d="M560 -20 C655 75 735 170 818 248 C870 298 920 345 975 405" stroke="#e4b55c" strokeOpacity="0.14" strokeWidth="1" strokeDasharray="5 7" />
    <g transform="translate(848 92)" stroke="#f06055" strokeOpacity="0.36" strokeWidth="1.25">
      <polygon points="0,-34 34,0 0,34 -34,0" fill="#f06055" fillOpacity="0.06" />
      <polygon points="0,-18 18,0 0,18 -18,0" strokeOpacity="0.58" />
      <circle r="3.5" fill="#f06055" fillOpacity="0.72" stroke="none" />
    </g>
    <g transform="translate(650 344)" stroke="#47d176" strokeOpacity="0.28" strokeWidth="1.15">
      <polygon points="0,-24 24,0 0,24 -24,0" fill="#47d176" fillOpacity="0.05" />
      <polygon points="0,-11 11,0 0,11 -11,0" strokeOpacity="0.48" />
    </g>
    <circle cx="760" cy="218" r="46" stroke="#e4b55c" strokeOpacity="0.16" strokeWidth="1" strokeDasharray="3 6" />
    <circle cx="760" cy="218" r="22" stroke="#e4b55c" strokeOpacity="0.24" strokeWidth="1" />
  </svg>
);

/** The sentence over the search box, a line to each part, and what pasting a match gets you. */
export const PosterHomeLead: React.FC = () => {
  const { lang, L } = useLang();
  const lines = T.big[lang] ?? T.big.en;
  return (
    <>
      <WarRoomBackdrop />
      <h1 className="hp-big" data-lang={lang}>{lines.map((text, i) => <span key={i}>{text}</span>)}</h1>
      <p className="hp-sub">{L(T.sub as Bi)}</p>
    </>
  );
};

/**
 * The reviews shown on the home page: the ones the server keeps written for a first visitor
 * (lib/agent/showcase.js — src/coach/PosterHome.test.tsx holds the two lists together).
 */
export const HOME_SAMPLES: ReadonlyArray<{ matchId: string; hero: string }> = [
  { matchId: '9100904020', hero: 'beastmaster' },
  { matchId: '9091400302', hero: 'tidehunter' },
];

interface Sample { matchId: string; hero: AgentHero; board: CoachReport; verdict: string | null }

async function loadSample(matchId: string, heroKey: string, lang: string, signal: AbortSignal): Promise<Sample | null> {
  const board = await fetchScoreboard(matchId, { signal });
  const seat = Array.isArray(board?.players) ? board.players.find((p) => p.hero?.slug === heroKey) : null;
  if (!seat) return null;
  const hero: AgentHero = { hero: seat.hero.slug, hero_id: seat.hero.id ?? null, team: seat.radiant ? 'radiant' : 'dire', en: seat.hero.en, zh: seat.hero.zh, ru: seat.hero.ru, es: seat.hero.es };
  let verdict: string | null = null;
  try {
    const state = await fetchReview(matchId, heroKey, lang, signal);
    if (state.status === 'ready' && typeof state.review?.verdict === 'string' && state.review.verdict.trim()) verdict = state.review.verdict;
  } catch {
    verdict = null;
  }
  return { matchId, hero, board, verdict };
}

const SampleCard: React.FC<{ sample: Sample; lang: Lang }> = ({ sample, lang }) => {
  const { matchId, hero, board, verdict } = sample;
  const surface = useDota2AiRuntime().surface;
  const theme = useTheme();
  const [renderFailed, setRenderFailed] = useState(false);
  const m = board?.match;
  const seat = (Array.isArray(board?.players) ? board.players : []).find(
    (p) => (hero.hero_id != null && p.hero?.id === hero.hero_id) || p.hero?.slug === hero.hero,
  ) ?? null;

  const radiantWin = typeof m?.radiant_win === 'boolean' ? m.radiant_win : null;
  const won = radiantWin == null ? null : hero.team === 'radiant' ? radiantWin : !radiantWin;
  const score = Array.isArray(m?.score) && m.score.length >= 2 && m.score.every(num) ? m.score : null;
  const mine = score ? (hero.team === 'radiant' ? score[0] : score[1]) : null;
  const theirs = score ? (hero.team === 'radiant' ? score[1] : score[0]) : null;
  const duration = num(m?.duration) ? clockOf(m.duration) : null;
  const kda = Array.isArray(seat?.kda) && seat.kda.length >= 3 && seat.kda.every(num) ? seat.kda : null;
  const heroName = (hero[lang] ?? hero.en ?? hero.hero).trim();
  const lines = verdict ? verdictLines(verdict) : [];
  const hasVerdict = lines.length > 0;
  const base = surface === 'dsh' ? shareOrigin() : '';
  const imgSrc = `${base}/renders/${encodeURIComponent(hero.hero)}.webp`;
  const vars = posterVars(hero.hero, theme);

  return (
    <article
      className={`pz-poster is-card pz-own-hero${hasVerdict ? ' has-verdict' : ''}`}
      data-hero={hero.hero}
      style={vars as React.CSSProperties}
    >
      {!renderFailed && (
        <img
          src={imgSrc}
          alt=""
          className="hp-card-art"
          loading="lazy"
          decoding="async"
          onError={() => setRenderFailed(true)}
        />
      )}
      <div className="hp-card-body">
        <div className="hp-card-meta">
          {won != null && (
            <span className={`pz-result ${won ? 'is-win' : 'is-loss'}`}>
              {won ? T.victory[lang] : T.defeat[lang]}
            </span>
          )}
          {mine != null && theirs != null && (
            <span className="pz-score">{`${mine} : ${theirs}`}</span>
          )}
          {kda && <span className="hp-card-kda">{kda.join(' / ')}</span>}
          {duration && <span className="hp-card-dur">{duration}</span>}
          {m?.patch && <span className="hp-card-patch">{T.patch[lang].replace('{p}', m.patch)}</span>}
        </div>
        <h3 className={hasVerdict ? 'pz-verdict' : 'pz-verdict is-name'}>
          {hasVerdict ? lines.map((line, idx) => <span key={idx}>{line}</span>) : heroName}
        </h3>
        <div className="hp-card-foot">
          <span className="hp-card-hero">
            {heroName} · {hero.team === 'radiant' ? T.radiant[lang] : T.dire[lang]}
          </span>
          <Link className="pz-btn" to={`/r/${matchId}?hero=${encodeURIComponent(hero.hero)}&lang=${lang}`}>
            {T.open[lang]}
          </Link>
        </div>
      </div>
    </article>
  );
};

/**
 * Posters of real reviews. While they load their room is kept; when none can be shown, `fallback` stands there
 * instead (the plain link to a sample).
 */
export const SamplePosters: React.FC<{ fallback?: React.ReactNode }> = ({ fallback = null }) => {
  const { lang, L } = useLang();
  const [samples, setSamples] = useState<Sample[] | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    setSamples(null);
    void Promise.all(HOME_SAMPLES.map((s) => loadSample(s.matchId, s.hero, lang, ac.signal).catch(() => null)))
      .then((all) => { if (!ac.signal.aborted) setSamples(all.filter((s): s is Sample => s != null)); });
    return () => ac.abort();
  }, [lang]);

  if (samples && samples.length === 0) return fallback ? <p className="hp-samples-none">{fallback}</p> : null;
  return (
    <section className="hp-samples" aria-labelledby="hp-samples-title" aria-busy={samples == null}>
      <h2 id="hp-samples-title" className="hp-h2">{L(T.samples as Bi)}</h2>
      <div className="hp-samples-grid" data-count={samples ? samples.length : HOME_SAMPLES.length}>
        {samples == null
          ? HOME_SAMPLES.map((s) => <div key={s.matchId} className="hp-sample-wait" aria-hidden="true" />)
          : samples.map((s) => <SampleCard key={s.matchId} sample={s} lang={lang} />)}
      </div>
    </section>
  );
};
