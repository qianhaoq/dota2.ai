import React, { useEffect, useState } from 'react';
import { ArrowRight, CirclePlay, Clock } from './Icons';
import { Link } from 'react-router-dom';
import { fetchReview, type AgentHero } from '../agent/api';
import { posterVars } from '../agent/heroHue';
import { clockOf, verdictLines } from '../agent/posterText';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { fetchScoreboard } from './api';
import { useTheme } from './themeStore';
import type { CoachReport } from './types';
import { useLang, type Lang } from './ui';
import './poster.css';

const T = {
  big: {
    en: ['How do we', 'win this game?'],
    zh: ['这盘，', '怎么赢？'],
    ru: ['Как выиграть', 'этот матч?'],
    es: ['¿Cómo ganar', 'esta partida?'],
  },
  sub: {
    en: 'Paste a match ID to see what worked and where you had a better play.',
    zh: '贴比赛号，看赢法、亮点和失误。',
    ru: 'Вставьте ID матча и узнайте, что удалось и где можно было сыграть иначе.',
    es: 'Pega el ID de la partida para ver qué hiciste bien y qué podías mejorar.',
  },
  demo: { en: 'Try the replay demo', zh: '体验战术回放', ru: 'Демо повтора', es: 'Probar la repetición' },
  samples: { en: 'Match reviews', zh: '复盘示例', ru: 'Примеры разборов', es: 'Análisis de partidas' },
  open: { en: 'Open this review', zh: '打开这份复盘', ru: 'Открыть разбор', es: 'Abrir este análisis' },
  victory: { en: 'Victory', zh: '胜利', ru: 'Победа', es: 'Victoria' },
  defeat: { en: 'Defeat', zh: '败北', ru: 'Поражение', es: 'Derrota' },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света', es: 'Radiant' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы', es: 'Dire' },
  patch: { en: 'Patch {p}', zh: '版本 {p}', ru: 'Патч {p}', es: 'Parche {p}' },
} as const;

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export const PosterHomeLead: React.FC = () => {
  const { lang, L } = useLang();
  const theme = useTheme();
  const base = useDota2AiRuntime().surface === 'dsh' ? shareOrigin() : '';
  const [missing, setMissing] = useState('');
  const src = `${base}/brand/duel${theme === 'dark' ? '-night' : ''}.webp`;
  return (
    <>
      {missing !== src && (
        <img className="hp-art" src={src} width={1536} height={1024} alt=""
          onError={() => setMissing(src)} />
      )}
      <div className="hp-intro">
        <h1 className="hp-big" data-lang={lang}>
          <span>{T.big[lang][0]}</span>{lang === 'zh' ? '' : ' '}<span>{T.big[lang][1]}</span>
        </h1>
        <p className="hp-sub">{L(T.sub)}</p>
      </div>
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

// An offline server can advertise the reviews it actually has, without
// shipping study fixtures to real visitors or making an extra request.
function initialShowcase() {
  const advertised = typeof document === 'undefined' ? undefined
    : document.querySelector<HTMLMetaElement>('meta[name="dota2ai:showcase"]')?.content;
  if (!advertised) return HOME_SAMPLES;
  const entries = advertised.trim().split(/\s+/);
  if (entries.length > HOME_SAMPLES.length || entries.some((s) => !/^\d{1,12}:[a-z][a-z0-9_]{0,63}$/.test(s))) return HOME_SAMPLES;
  return entries.map((s) => {
    const [matchId, hero] = s.split(':');
    return { matchId, hero };
  });
}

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
          {won != null && <span className={`pz-result ${won ? 'is-win' : 'is-loss'}`}>{won ? T.victory[lang] : T.defeat[lang]}</span>}
          {mine != null && theirs != null && <span className="pz-score">{`${mine} : ${theirs}`}</span>}
          {duration && <span className="hp-card-dur"><Clock size={13} />{duration}</span>}
        </div>
        <h3 className={hasVerdict ? 'hp-card-title' : 'hp-card-title is-name'}>
          {hasVerdict ? lines.map((line, idx) => <React.Fragment key={idx}><span>{line}</span>{' '}</React.Fragment>) : heroName}
        </h3>
        <div className="hp-card-detail">
          <span>{hasVerdict ? heroName : T[hero.team][lang]}</span>
          {kda && <span className="hp-card-kda">KDA {kda.join(' / ')}</span>}
          {m?.patch && <span className="hp-card-patch">{T.patch[lang].replace('{p}', m.patch)}</span>}
        </div>
        <Link className="hp-card-link" to={`/r/${matchId}?hero=${encodeURIComponent(hero.hero)}&lang=${lang}`}>
          {T.open[lang]} <ArrowRight size={16} />
        </Link>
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
  const [showcase] = useState(initialShowcase);
  const [samples, setSamples] = useState<Sample[] | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    setSamples(null);
    void Promise.all(showcase.map((s) => loadSample(s.matchId, s.hero, lang, ac.signal).catch(() => null)))
      .then((all) => { if (!ac.signal.aborted) setSamples(all.filter((s): s is Sample => s != null)); });
    return () => ac.abort();
  }, [lang, showcase]);

  if (samples && samples.length === 0) return fallback ? <p className="hp-samples-none">{fallback}</p> : null;
  return (
    <section className="hp-samples" aria-labelledby="hp-samples-title" aria-busy={samples == null}>
      <div className="hp-sample-head">
        <h2 id="hp-samples-title" className="hp-h2">{L(T.samples)}</h2>
        <a className="hp-demo-link" href="#replay-demo"><CirclePlay size={17} />{L(T.demo)}</a>
      </div>
      <div className="hp-samples-grid" data-count={samples ? samples.length : showcase.length}>
        {samples == null
          ? showcase.map((s) => <div key={s.matchId} className="hp-sample-wait" aria-hidden="true" />)
          : samples.map((s) => <SampleCard key={s.matchId} sample={s} lang={lang} />)}
      </div>
    </section>
  );
};
