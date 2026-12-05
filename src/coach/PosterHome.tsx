/**
 * The home page's own parts in the poster look (#633): the sentence over the search box and the posters of real
 * reviews under it.
 */
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PosterHeader } from '../agent/PosterHeader';
import { fetchReview, type AgentHero } from '../agent/api';
import { fetchScoreboard } from './api';
import type { Bi, CoachReport } from './types';
import { useLang } from './ui';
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
} as const;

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
    {/* Subtle tactical grid lines */}
    <g stroke="#d8e4f8" strokeOpacity="0.055" strokeWidth="1">
      <path d="M560 0V440 M660 0V440 M760 0V440 M860 0V440" />
      <path d="M480 90H960 M480 190H960 M480 290H960 M480 390H960" />
    </g>
    {/* Dota 2 river diagonal contour & lane vectors */}
    <path d="M520 -20 C620 80 700 185 785 265 C840 318 895 370 965 445" stroke="url(#hp-river-line)" strokeWidth="2.2" />
    <path d="M560 -20 C655 75 735 170 818 248 C870 298 920 345 975 405" stroke="#e4b55c" strokeOpacity="0.14" strokeWidth="1" strokeDasharray="5 7" />
    {/* Dire & Radiant geometric Ancient crests */}
    <g transform="translate(848 92)" stroke="#f06055" strokeOpacity="0.36" strokeWidth="1.25">
      <polygon points="0,-34 34,0 0,34 -34,0" fill="#f06055" fillOpacity="0.06" />
      <polygon points="0,-18 18,0 0,18 -18,0" strokeOpacity="0.58" />
      <circle r="3.5" fill="#f06055" fillOpacity="0.72" stroke="none" />
    </g>
    <g transform="translate(650 344)" stroke="#47d176" strokeOpacity="0.28" strokeWidth="1.15">
      <polygon points="0,-24 24,0 0,24 -24,0" fill="#47d176" fillOpacity="0.05" />
      <polygon points="0,-11 11,0 0,11 -11,0" strokeOpacity="0.48" />
    </g>
    {/* Roshan pit contour ring */}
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

/**
 * One sample: the match's scoreboard, and the stored review's verdict in the reader's language when there is
 * one. No scoreboard, or no seat for the hero in it: no poster. No verdict: the poster names the hero.
 */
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
          : samples.map((s) => (
            <PosterHeader
              key={s.matchId}
              matchId={s.matchId}
              lang={lang}
              hero={s.hero}
              board={s.board}
              verdict={s.verdict}
              card={{
                heading: 'h3',
                action: <Link className="pz-btn" to={`/r/${s.matchId}?hero=${encodeURIComponent(s.hero.hero)}&lang=${lang}`}>{L(T.open as Bi)}</Link>,
              }}
            />
          ))}
      </div>
    </section>
  );
};
