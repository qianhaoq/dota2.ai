import React, { useEffect, useRef, useState } from 'react';
import { useLang, type Lang } from '../coach/ui';
import { AgentApiError } from '../agent/api';
import { catalog, plans, references } from './guide';
import { getUpdates, type Hero, type N5Sample, type Source } from './api';
import { ErrorNotice, GuideIcon, Icon, SourceLink, T, words } from './ui';
import { rateSide } from '../../lib/agent/midway/n5.js';
import './n5.css';

/**
 * The N5-only sample of one hero (#797): of the N5 runs that started with each opening souvenir, how many
 * were won. Every row prints its own two counts. It is a reference for the reader, as it is for the coach:
 * nothing here ranks or hides a choice.
 */
const C = {
  title: words('N5 sample · win rate by opening souvenir', 'N5 样本 · 每件开局纪念品的胜率', 'Выборка N5 · победы по стартовому сувениру', 'Muestra N5 · victorias por recuerdo inicial'),
  open: words('N5 sample: how each opening fares', 'N5 样本：每件开局赢了多少', 'Выборка N5: как играет каждый старт', 'Muestra N5: cómo rinde cada inicio'),
  what: words(
    'N5 runs only. A row is the runs won among those that started with that souvenir. A rate is coloured only when it differs from this hero’s overall rate by more than a sample of that size would by chance. Players choose their start and teams differ, so read it as a reference, not as a cause. Souvenirs with fewer than 30 runs are not listed.',
    '只算 N5 对局。每一行是「以这件开局的对局里赢了多少」。胜率只在和这个英雄的整体胜率差得够多、不像是样本太小造成的时候才标颜色。开局是玩家自己选的，队伍也各不相同，所以它是参考，不是因果。不到 30 把的纪念品不列。',
    'Только забеги N5. Строка — сколько побед среди забегов с этим стартом. Процент выделен цветом, только если отличие от общего процента героя больше, чем даёт случайность при такой выборке. Игроки сами выбирают старт, а команды разные: это ориентир, а не причина. Сувениры с менее чем 30 забегами не показаны.',
    'Solo partidas N5. Cada fila son las victorias entre las partidas que empezaron con ese recuerdo. Un porcentaje solo lleva color si se aparta del total del héroe más de lo que el azar explica con una muestra así. Cada jugador elige su inicio y los equipos difieren: es una referencia, no una causa. No se listan recuerdos con menos de 30 partidas.'),
  above: words('above this hero’s overall rate', '高于这个英雄的整体胜率', 'выше общего процента героя', 'por encima del total del héroe'),
  below: words('below this hero’s overall rate', '低于这个英雄的整体胜率', 'ниже общего процента героя', 'por debajo del total del héroe'),
  first: words('Guide: first pick', '攻略首选', 'Гайд: приоритет', 'Guía: primera opción'),
  second: words('Guide: alternative', '攻略备选', 'Гайд: замена', 'Guía: alternativa'),
  none: words('No N5 sample for this hero right now.', '现在读不到这个英雄的 N5 样本。', 'Сейчас нет выборки N5 для этого героя.', 'Ahora no hay muestra N5 de este héroe.'),
  // No rows is not a finding about the souvenirs: the table may be missing, or its rows may not add up.
  noRows: words('The rows per opening souvenir cannot be read right now.', '现在读不到每件开局纪念品的分项。', 'Строки по стартовым сувенирам сейчас недоступны.', 'Ahora no se pueden leer las filas por recuerdo inicial.'),
  stale: words('Older data · check the date', '资料可能已过期，请核对日期', 'Данные могли устареть', 'Los datos podrían estar desactualizados'),
};
const F = {
  hero: {
    en: (name: string, runs: string, wins: string, pct: number) => `${name} at N5: ${runs} runs, ${wins} won (${pct}%)`,
    zh: (name: string, runs: string, wins: string, pct: number) => `${name}在 N5：${runs} 把，胜 ${wins} 把（${pct}%）`,
    ru: (name: string, runs: string, wins: string, pct: number) => `${name} на N5: забегов ${runs}, побед ${wins} (${pct}%)`,
    es: (name: string, runs: string, wins: string, pct: number) => `${name} en N5: ${runs} partidas, ${wins} ganadas (${pct} %)`,
  },
  row: {
    en: (wins: string, runs: string) => `${wins} won of ${runs}`,
    zh: (wins: string, runs: string) => `${runs} 把胜 ${wins}`,
    ru: (wins: string, runs: string) => `${wins} побед из ${runs}`,
    es: (wins: string, runs: string) => `${wins} de ${runs}`,
  },
} satisfies Record<string, Record<Lang, (...args: never[]) => string>>;

const pct = (wins: number, runs: number) => Math.round((wins / runs) * 100);

/** The table itself: the hero's own line, then one row per opening souvenir, most played first. */
export function N5Table({ hero, source }: { hero: Hero; source: Source<N5Sample> }) {
  const { lang, L } = useLang();
  const d = source.data;
  const n = (value: number) => value.toLocaleString(lang);
  const guide = plans[hero.key as keyof typeof plans].souvenirs as string[];
  const rate = pct(d.wins, d.runs);
  return (
    <div className="mw-n5-table">
      <p className="mw-n5-hero">{F.hero[lang](L(hero), n(d.runs), n(d.wins), rate)}</p>
      {d.opening ? <ul>
        {d.opening.rows.map(row => {
          const item = catalog.souvenirs[row.key as keyof typeof catalog.souvenirs];
          if (!item) return null;
          const slot = guide.indexOf(row.key);
          const side = rateSide(row.wins, row.runs, d.wins, d.runs) ?? 'level';
          return <li key={row.key} data-side={side}>
            <span className="mw-n5-name"><GuideIcon id={'s-' + row.key} />
              <span>{L(item)}{slot >= 0 && <small className="mw-tag">{L(slot ? C.second : C.first)}</small>}</span>
            </span>
            <small>{F.row[lang](n(row.wins), n(row.runs))}</small>
            <b>{pct(row.wins, row.runs)}%{side !== 'level' && <span className="cx-sr"> · {L(C[side])}</span>}</b>
            <progress max={row.runs} value={row.wins} aria-label={L(item)} />
          </li>;
        })}
      </ul> : <p className="mw-note">{L(C.noRows)}</p>}
      <p className="mw-note">{L(C.what)}</p>
      <div className="mw-notes">
        <SourceLink href={references(hero.key, lang).stats}>Midway Stats</SourceLink>
        <span>{d.since} – {d.updated.slice(0, 10)} UTC</span>
        {source.stale && <span className="mw-note mw-stale">{L(C.stale)}</span>}
      </div>
    </div>
  );
}

type Read = { at: number; source: Source<N5Sample> | null };
const TTL = 30 * 60_000;
const reads = new Map<string, Read>();
/** For tests: forget what was read. */
export function resetN5ForTests() { reads.clear(); }

/**
 * In the guide, under the two recommended openings. Folded, and nothing is requested until the reader opens
 * it: the guide itself stays a page that works without a request.
 */
export function OpeningSample({ hero }: { hero: Hero }) {
  const { lang, L } = useLang();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ status: 'idle' | 'loading' | 'ready' | 'error'; source: Source<N5Sample> | null; code: string }>(
    { status: 'idle', source: null, code: '' });
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!open) return;
    const kept = reads.get(hero.key);
    if (kept && Date.now() - kept.at < TTL) { setState({ status: 'ready', source: kept.source, code: '' }); return; }
    controller.current?.abort();
    const ac = new AbortController();
    controller.current = ac;
    setState({ status: 'loading', source: null, code: '' });
    getUpdates(hero.key, lang, ac.signal).then(feed => {
      if (ac.signal.aborted || feed.hero !== hero.key) return;
      const source = feed.n5 ?? null;
      reads.set(hero.key, { at: Date.now(), source });
      setState({ status: 'ready', source, code: '' });
    }).catch(error => {
      if (!ac.signal.aborted) setState({ status: 'error', source: null, code: error instanceof AgentApiError ? error.code : 'failed' });
    });
  }, [open, hero.key, lang]);
  return (
    <details className="mw-n5" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary><span>{L(C.open)}</span><Icon name="down" size={16} /></summary>
      <div className="mw-n5-body" aria-live="polite">
        {state.status === 'loading' && <p role="status" className="mw-note">{L(T.loading)}</p>}
        {state.status === 'error' && <ErrorNotice code={state.code} />}
        {state.status === 'ready' && (state.source ? <N5Table hero={hero} source={state.source} /> : <p className="mw-note">{L(C.none)}</p>)}
      </div>
    </details>
  );
}
