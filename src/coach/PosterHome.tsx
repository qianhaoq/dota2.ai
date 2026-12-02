/**
 * The home page's own parts in the poster look (#633): the sentence over the search box, the posters of real
 * reviews under it, and the other places the coach runs, folded into one line.
 */
import React, { useEffect, useRef, useState } from 'react';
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
  },
  sub: {
    en: 'Paste a match. The coach watches the replay and gives you one verdict, up to three things to change, and one thing to practise next game.',
    zh: '粘贴一场比赛。教练看完录像，给你一句结论、最多三个改法，和下一局只练的一件事。',
    ru: 'Вставьте матч. Тренер смотрит реплей и даёт один вывод, до трёх вещей, которые стоит изменить, и одну — для следующей игры.',
  },
  samples: { en: 'What a review looks like', zh: '一份复盘长这样', ru: 'Как выглядит разбор' },
  open: { en: 'Open this review', zh: '打开这份复盘', ru: 'Открыть разбор' },
  ways: {
    en: 'Also runs in the DeepSeek Harness desktop app, in your own agent (MCP), on the command line and over HTTP.',
    zh: '也可以在 DeepSeek Harness 桌面端、你自己的 Agent（MCP）、命令行和 HTTP 接口里用。',
    ru: 'Также работает в приложении DeepSeek Harness, в вашем агенте (MCP), в командной строке и по HTTP.',
  },
  waysShow: { en: 'How to set it up', zh: '看怎么装', ru: 'Как установить' },
  waysHide: { en: 'Hide', zh: '收起', ru: 'Свернуть' },
} as const;

/** The sentence over the search box, a line to each part, and what pasting a match gets you. */
export const PosterHomeLead: React.FC = () => {
  const { lang, L } = useLang();
  const lines = T.big[lang] ?? T.big.en;
  return (
    <>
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
  const hero: AgentHero = { hero: seat.hero.slug, hero_id: seat.hero.id ?? null, team: seat.radiant ? 'radiant' : 'dire', en: seat.hero.en, zh: seat.hero.zh, ru: seat.hero.ru };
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

const wantsWays = () => typeof window !== 'undefined' && /^#ways(-dsh)?$/.test(window.location.hash);

/**
 * The other places the coach runs, as one line that opens into the set-up steps. A pointer to them from
 * elsewhere (`#ways`, `#ways-dsh`) opens the line and brings its target into view.
 */
export const WaysFold: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { L } = useLang();
  const [open, setOpen] = useState(wantsWays);
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const onHash = () => { if (wantsWays()) setOpen(true); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  useEffect(() => {
    if (!open || !wantsWays()) return;
    const target = ref.current?.querySelector(window.location.hash) ?? ref.current;
    target?.scrollIntoView?.({ block: 'start' });
  }, [open]);
  return (
    <details ref={ref} className="hp-ways" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <span className="hp-ways-line">{L(T.ways as Bi)}</span>
        <span className="hp-ways-toggle">{L((open ? T.waysHide : T.waysShow) as Bi)}</span>
      </summary>
      {children}
    </details>
  );
};
