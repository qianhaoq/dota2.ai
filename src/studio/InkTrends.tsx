import React, { useId, useMemo, useState } from 'react';
import type { CoachReport } from '../coach/types';
import { CirclePlay, ChevronDown } from '../coach/Icons';
import { eventText } from './replayCopy';
import { fmt, limit, type Lang, type Playback, type Stop } from './playback';
import { inkPaths, inkTrendData } from './inkTrendData';
import './inkTrends.css';

const words = {
  title: ['How the game turned', '局势怎么变的', 'Как менялась игра', 'Cómo cambió la partida'],
  us: ['Your side ahead', '己方领先', 'Ваша команда впереди', 'Ventaja de tu equipo'],
  them: ['Enemy ahead', '对方领先', 'Соперник впереди', 'Ventaja rival'],
  income: ['Gold earned', '累计收入差', 'Доход', 'Oro ganado'],
  net_worth: ['Net worth', '净资产差', 'Ценность', 'Patrimonio'],
  xp: ['XP lead', '经验差', 'Опыт', 'Dif. de EXP'],
  kills: ['Kills', '人头', 'Убийства', 'Bajas'],
  deaths: ['Deaths', '阵亡', 'Смерти', 'Muertes'],
  deathsHint: ['Deaths shown as yours vs theirs. Up means fewer deaths on your side.', '阵亡按己方和对方排列，曲线向上表示己方阵亡更少。', 'Смерти вашей команды и соперника. Выше нуля — у вас меньше смертей.', 'Muertes de tu equipo y del rival. Por encima de cero, tu equipo murió menos.'],
  replay: ['Watch', '回看这波', 'Смотреть', 'Ver jugada'],
  minute: ['Match minute', '查看局势的时间', 'Минута матча', 'Minuto de partida'],
  zoom: ['Zoom in', '放大这段', 'Увеличить', 'Ampliar'],
  all: ['Full game', '看全局', 'Вся игра', 'Partida completa'],
  hint: ['Drag to read a minute', '拖动曲线看每分钟', 'Потяните, чтобы выбрать минуту', 'Arrastra para ver cada minuto'],
  points: ['Coach’s pauses', '教练标出的回合', 'Моменты тренера', 'Jugadas del entrenador'],
  log: ['In this minute', '这一分钟', 'За эту минуту', 'En este minuto'],
  tap: ['Open replay', '去看回放', 'К повтору', 'Ver repetición'],
} as const;
type Props = {
  board: Playback; lang: Lang; stops: Stop[]; active?: number | null;
  scoreboard?: CoachReport | null; fallback?: React.ReactElement | null;
  /** The evidence sheet has no playback slider. Provide a keyboard scrubber here. */
  scrub?: boolean;
  onStop: (index: number) => void; onTime: (seconds: number, ref?: string) => void;
};
type Series = NonNullable<ReturnType<typeof inkTrendData>>;

export function InkTrends(props: Props) {
  const { board, scoreboard, active, stops } = props;
  const data = useMemo(() => inkTrendData(board,scoreboard), [board,scoreboard]);
  if (!data) return props.fallback ?? null;
  // Do not keep a scrubbed clock when a different hero, game or chapter opens.
  const key = [board.match_id,board.me,active,stops.map(s => s.t).join('/')].join(':');
  return <Chart key={key} {...props} data={data}/>;
}

function Chart({ board, data, lang, stops, active, onStop, onTime, scrub }: Props & { data: Series }) {
  const { rows, times, events } = data;
  const uid = useId();
  const t = (k: keyof typeof words) => words[k][{ en:0,zh:1,ru:2,es:3 }[lang]];
  const number = new Intl.NumberFormat(lang, { signDisplay:'exceptZero', maximumFractionDigits:0 });
  const end = times.length - 1;
  const sorted = stops.map((s, i) => ({ ...s, i })).filter(s => s.t >= 0 && s.t <= board.to)
    .sort((a,z) => a.t - z.t);
  const initial = sorted.find(s => s.i === active) ?? sorted[0];
  const [focus, setFocus] = useState<number | null>(initial?.i ?? null);
  const [at, setAt] = useState(() => {
    if (initial) return Math.ceil(initial.t / 60);
    for (let i = end; i >= 0; i--) if (rows.some(r => !r.scores && r.values[i] != null)) return i;
    return end;
  });
  const [keyboard, setKeyboard] = useState<number | null>(null);
  const [zoom, setZoom] = useState<number | null>(null);
  const left = zoom == null ? 0 : Math.max(0, zoom - 4);
  const right = zoom == null ? end : Math.min(end, zoom + 4);
  const start = times[left], finish = times[right];
  const stop = focus != null ? stops[focus] : undefined;
  const second = times[at], prev = times[Math.max(0,at - 1)];
  const chapter = (i: number) => {
    const index = Math.ceil(stops[i].t / 60);
    setAt(index); setFocus(i);
    if (zoom != null) setZoom(index);
  };
  const minute = (index: number) => {
    setAt(index); setFocus(null);
    if (index < left || index > right) setZoom(index);
  };
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const sec = start + limit((e.clientX - rect.left) / rect.width,0,1) * (finish - start);
    const i = limit(Math.floor(sec / 60), left, right - 1);
    minute(sec - times[i] <= times[i + 1] - sec ? i : i + 1);
  };
  const percent = (time:number) => 100 * (time - start) / (finish - start);
  const pins = sorted.filter(s => s.t >= start && s.t <= finish);
  const excerpt = events.filter(e => e.t > prev && e.t <= second);
  const paths = useMemo(() => rows.map(r => inkPaths(r,start,finish)),[rows,start,finish]);
  const value = (i: number, idx: number) => {
    const row = rows[i], v = row.values[idx];
    return v == null ? '—' : row.scores?.[idx].join(' : ') ?? number.format(v);
  };
  return <section className="ink-trends" data-local-play="" aria-label={t('title')}>
    <div className="it-heading">
      <h2>{t('title')}</h2>
      <div className="it-legend"><span>{t('us')}</span><span>{t('them')}</span></div>
      {end > 8 && <button type="button" aria-pressed={zoom != null}
        onClick={() => setZoom(zoom == null ? at : null)}>{t(zoom == null ? 'zoom':'all')}</button>}
    </div>
    <div className="it-layout">
      <div className="it-graph">
        <div className="it-readout">
          <label><select aria-label={t('minute')} value={at} onChange={e => minute(Number(e.target.value))}>
            {times.map((time,i) => <option key={time} value={i}>{fmt(time)}</option>)}
          </select><ChevronDown size={14}/></label>
          {rows.map((row,i) => <div key={row.key}>
            <span>{t(row.key)}</span>
            <strong data-side={Math.sign(row.values[at] ?? 0)}>{value(i,at)}</strong>
          </div>)}
        </div>
        <div className="it-tracks">
          <div className="it-hint">{t('hint')}</div>
          <div className="it-curves" aria-hidden={scrub ? undefined : true}
            onPointerDown={e => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); drag(e); } }}
            onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) drag(e); }}>
            {pins.map(s => <i key={s.i} className="it-pin" data-on={s.i === focus}
              style={{ left:percent(s.t) + '%' }}/>)}
            {paths.map(({ area,line,y },i) => {
              const v = rows[i].values[at];
              const id = uid + '-it-' + i;
              const gold = rows[i].key === 'income' || rows[i].key === 'net_worth';
              const val = fmt(second) + ' · ' + value(i, at);
              return <div className={gold && scrub ? 'it-line ag-gold' : 'it-line'} key={id}>
                <svg viewBox="0 0 1000 100" preserveAspectRatio="none"
                  {...(scrub && {
                    role: 'slider', tabIndex: 0, 'aria-label': t(rows[i].key),
                    'aria-valuemin': 0, 'aria-valuemax': end, 'aria-valuenow': at, 'aria-valuetext': val,
                    onFocus: () => setKeyboard(i), onBlur: () => setKeyboard(null),
                    onKeyDown: (e: React.KeyboardEvent<SVGSVGElement>) => {
                      const next = { ArrowRight: at + 1, ArrowUp: at + 1, ArrowLeft: at - 1, ArrowDown: at - 1,
                        Home: 0, End: end, PageUp: at + 5, PageDown: at - 5 }[e.key];
                      if (typeof next !== 'number') return;
                      e.preventDefault();
                      minute(limit(next, 0, end));
                    },
                  })}>
                  <defs><linearGradient id={id} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1="0" y2="100">
                    <stop offset=".5" stopColor="var(--rd-ally)"/><stop offset=".5" stopColor="var(--rd-red)"/>
                  </linearGradient></defs>
                  <path d={area} fill={'url(#' + id + ')'} opacity=".12"/>
                  <path d={line} stroke={'url(#' + id + ')'} strokeWidth="2" strokeLinejoin="round"
                    fill="none" vectorEffect="non-scaling-stroke"/>
                </svg>
                {scrub && keyboard === i && <span className="ag-gold-tip" aria-hidden="true"
                  style={{left:'clamp(58px, '+percent(second)+'%, 100% - 58px)'}}>{val}</span>}
                {v != null && <b data-side={Math.sign(v)} style={{ left:percent(second)+'%',top:y(v)+'%' }}/>}
              </div>;
            })}
            <i className="it-cursor" style={{ left:percent(second)+'%' }}/>
          </div>
          <div className="it-axis">
            <span>{fmt(start)}</span>
            {right - left > 2 && <span>{fmt((start + finish)/2)}</span>}
            <span>{fmt(finish)}</span>
          </div>
        </div>
        {rows.some(r => r.key === 'deaths') && <small className="it-source">{t('deathsHint')}</small>}
      </div>
      <div className="it-reading">
        <div className="it-period"><time>{fmt(prev)} – {fmt(second)}</time>
          <button type="button" onClick={() => stop && focus != null ? onStop(focus) : onTime(second)}>
            <CirclePlay size={16}/>{t(stop ? 'replay' : 'tap')}
          </button>
        </div>
        {stop && <h3>{stop.title}</h3>}
        {at > 0 && <div className="it-compare" aria-live="polite">
          {rows.map((r,i) => <div key={r.key}><span>{t(r.key)}</span>
            <strong>{value(i,at - 1)} <i>→</i> {value(i,at)}</strong></div>)}
        </div>}
        {excerpt.length > 0 && <div className="it-log" role="group" aria-label={t('log')} key={second}>
          {excerpt.map(e => <button type="button" key={e.ref} onClick={() => onTime(e.t, e.ref)}>
            <time>{fmt(e.t,true)}</time><span>{eventText(board,e,lang)}</span>
          </button>)}
        </div>}
      </div>
    </div>
    {!!sorted.length && <div className="it-chapters" role="group" aria-label={t('points')}>
      {sorted.map(s => <button type="button" key={s.i} aria-pressed={focus === s.i}
        title={s.title} onClick={() => chapter(s.i)}>
        <time>{fmt(s.t)}</time><span>{s.title}</span>
      </button>)}
    </div>}
  </section>;
}
