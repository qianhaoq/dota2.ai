import { MAP_LANDMARK_TOWERS } from './landmarks';
export { MAP_LANDMARK_TOWERS };
import React, { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { MAP_BOUNDS, ROSHAN_PITS } from '../../lib/agent/mapBounds.js';
import type { Lang } from '../coach/ui';
import { clockOf } from '../agent/posterText';
import { ArrowRight } from '../coach/Icons';
import { moveSelection } from '../coach/selectionKeys';
import fight from './homeFight.json';
import './studio.css';

export { MAP_BOUNDS, ROSHAN_PITS };

export interface MapBoundsRect {
  min_x: number;
  max_x: number;
  min_y: number;
  max_y: number;
}

const CLUSTER_RADIUS_PX = 18;

/** Project Dota 2 world coordinates onto SVG pixel space (Radiant bottom-left, Dire top-right). */
export function worldToMap(
  x: number,
  y: number,
  size: number,
  bounds: MapBoundsRect = MAP_BOUNDS,
): { px: number; py: number } {
  const dx = bounds.max_x - bounds.min_x || 1;
  const dy = bounds.max_y - bounds.min_y || 1;
  return {
    px: ((x - bounds.min_x) / dx) * size,
    py: (1 - (y - bounds.min_y) / dy) * size,
  };
}

/**
 * Deterministic pairwise collision-repulsion offsets in SVG pixels when >= 2 visible heroes
 * stand within `CLUSTER_RADIUS_PX` of each other. Preserves spatial layout of chains/lines
 * rather than collapsing connected components onto a fixed-size circle; separated markers keep (0, 0).
 */
export function clusterHeroOffsets(
  points: readonly { key: string; x: number; y: number }[],
  size = 320,
): Map<string, { dx: number; dy: number }> {
  const out = new Map<string, { dx: number; dy: number }>();
  const n = points.length;
  if (n === 0) return out;
  const order = points.map((p) => ({ ...p })).sort((a, b) => a.key.localeCompare(b.key));
  const cur = order.map((p) => ({ x: p.x, y: p.y }));
  const pad = 14;
  const maxDrift = 22;
  const clampPos = (k: number) => {
    const ox = order[k].x;
    const oy = order[k].y;
    let dx = cur[k].x - ox;
    let dy = cur[k].y - oy;
    const drift = Math.hypot(dx, dy);
    if (drift > maxDrift) {
      dx = (dx / drift) * maxDrift;
      dy = (dy / drift) * maxDrift;
    }
    cur[k].x = Math.max(pad, Math.min(size - pad, ox + dx));
    cur[k].y = Math.max(pad, Math.min(size - pad, oy + dy));
  };

  for (let iter = 0; iter < 12; iter += 1) {
    let moved = false;
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const dx = cur[j].x - cur[i].x;
        const dy = cur[j].y - cur[i].y;
        const dist = Math.hypot(dx, dy);
        if (dist >= CLUSTER_RADIUS_PX) continue;
        moved = true;
        const push = (CLUSTER_RADIUS_PX - dist) / 2 + 0.05;
        let ux: number;
        let uy: number;
        if (dist > 1e-4) {
          ux = dx / dist;
          uy = dy / dist;
        } else {
          const angle = ((i + j) * 2.399963229728653) - Math.PI / 2;
          ux = Math.cos(angle);
          uy = Math.sin(angle);
        }
        cur[i].x -= ux * push;
        cur[i].y -= uy * push;
        cur[j].x += ux * push;
        cur[j].y += uy * push;
        clampPos(i);
        clampPos(j);
      }
    }
    if (!moved) break;
  }

  for (let k = 0; k < n; k += 1) {
    out.set(order[k].key, {
      dx: cur[k].x - order[k].x,
      dy: cur[k].y - order[k].y,
    });
  }
  return out;
}

const LABELS = {
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Свет', es: 'Radiant' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Тьма', es: 'Dire' },
  river: { en: 'River', zh: '河道', ru: 'Река', es: 'Río' },
} as const;

export interface TacticalMapBackdropProps {
  size: number;
  bounds?: MapBoundsRect;
  lang?: Lang;
  showTowers?: boolean;
  showRoshan?: boolean;
  showCornerLabels?: boolean;
  showRiverLabel?: boolean;
  classPrefix?: 'ag-moment' | 'ag-track' | 'st-map';
}

/**
 * Unified Obsidian Forge pure-vector Dota 2 minimap backdrop shared across
 * MomentReplay, HeroTrackMap, MiniMap, and the Homepage interactive tactical demo.
 */
export const TacticalMapBackdrop: React.FC<TacticalMapBackdropProps> = ({
  size,
  bounds = MAP_BOUNDS,
  lang = 'en',
  showTowers = true,
  showRoshan = true,
  showCornerLabels = false,
  showRiverLabel = false,
  classPrefix = 'st-map',
}) => {
  const proj = (x: number, y: number) => worldToMap(x, y, size, bounds);
  const full = bounds.min_x === MAP_BOUNDS.min_x && bounds.max_x === MAP_BOUNDS.max_x && bounds.min_y === MAP_BOUNDS.min_y && bounds.max_y === MAP_BOUNDS.max_y;
  const r0 = proj(-8600, 8600);
  const r1 = proj(8600, -8600);
  const radTop = proj(-8600, -4500);
  const radBot = proj(-4500, -8600);
  const direTop = proj(4500, 8600);
  const direBot = proj(8600, 4500);
  const baseSize = full ? Math.round(size * 0.145) : null;

  return (
    <g aria-hidden="true">
      <rect x="0" y="0" width={size} height={size} rx="8" className={`${classPrefix}-ground`} />
      {/* Subtle tactical coordinate grid */}
      <g className="st-map-grid">
        <line x1={size * 0.25} y1="0" x2={size * 0.25} y2={size} />
        <line x1={size * 0.5} y1="0" x2={size * 0.5} y2={size} />
        <line x1={size * 0.75} y1="0" x2={size * 0.75} y2={size} />
        <line x1="0" y1={size * 0.25} x2={size} y2={size * 0.25} />
        <line x1="0" y1={size * 0.5} x2={size} y2={size * 0.5} />
        <line x1="0" y1={size * 0.75} x2={size} y2={size * 0.75} />
      </g>
      {/* River band */}
      <line x1={r0.px} y1={r0.py} x2={r1.px} y2={r1.py} className={`${classPrefix}-river`} />
      {/* Radiant & Dire ancient corners */}
      {baseSize != null ? (
        <>
          <rect x="6" y={size - baseSize - 6} width={baseSize} height={baseSize} rx="5" className={`${classPrefix}-base is-radiant`} />
          <rect x={size - baseSize - 6} y="6" width={baseSize} height={baseSize} rx="5" className={`${classPrefix}-base is-dire`} />
        </>
      ) : (
        <>
          <rect
            x={radTop.px}
            y={radTop.py}
            width={Math.max(0, radBot.px - radTop.px)}
            height={Math.max(0, radBot.py - radTop.py)}
            rx="4"
            className={`${classPrefix}-base is-radiant`}
          />
          <rect
            x={direTop.px}
            y={direTop.py}
            width={Math.max(0, direBot.px - direTop.px)}
            height={Math.max(0, direBot.py - direTop.py)}
            rx="4"
            className={`${classPrefix}-base is-dire`}
          />
        </>
      )}
      {/* Reference towers */}
      {showTowers && MAP_LANDMARK_TOWERS.map((tw, idx) => {
        const p = proj(tw.x, tw.y);
        if (p.px < -6 || p.px > size + 6 || p.py < -6 || p.py > size + 6) return null;
        return (
          <rect
            key={idx}
            x={p.px - 2.3}
            y={p.py - 2.3}
            width="4.6"
            height="4.6"
            rx="1"
            className={`st-map-tower is-${tw.side}`}
          />
        );
      })}
      {/* Roshan pits */}
      {showRoshan && ROSHAN_PITS.map(([rx, ry], idx) => {
        const p = proj(rx, ry);
        if (p.px < -10 || p.px > size + 10 || p.py < -10 || p.py > size + 10) return null;
        return (
          <g key={idx} className="st-map-roshan">
            <circle cx={p.px} cy={p.py} r="7" />
            <circle cx={p.px} cy={p.py} r="2.2" className="st-map-roshan-core" />
          </g>
        );
      })}
      {showCornerLabels && (
        <>
          <text x="14" y={size - 14} className="st-map-corner is-radiant">{LABELS.radiant[lang]}</text>
          <text x={size - 14} y="22" textAnchor="end" className="st-map-corner is-dire">{LABELS.dire[lang]}</text>
        </>
      )}
      {showRiverLabel && (
        <text x={size * 0.52} y={size * 0.49} className="st-map-river-label">{LABELS.river[lang]}</text>
      )}
    </g>
  );
};

/* --------------------------------------------------------------------------
 * Guest Homepage Interactive 2D Tactical Stage Preview (0 network calls)
 * -------------------------------------------------------------------------- */

// A cast at 27:27.4 and a death at 27:38.2 first appear in the next whole-second
// sample. The labels belong to the sampled frames, the notes to the actual events.
const beats = [
  {
    t: 1644,
    tag: { en: 'Before', zh: '开打前', ru: 'До драки', es: 'Antes' },
    note: {
      en: 'Follow Beastmaster in gold and Phantom Assassin in red on the Dire bottom lane.',
      zh: '夜魇下路。跟着金色的兽王，看看他和幻影刺客的距离。',
      ru: 'Нижняя линия Тьмы. Следите за Beastmaster в золотом и Phantom Assassin в красном.',
      es: 'Línea inferior de Dire. Sigue a Beastmaster en dorado y a Phantom Assassin en rojo.',
    },
  },
  {
    t: 1648,
    tag: { en: 'Roar', zh: '咆哮', ru: 'Рёв', es: 'Rugido' },
    note: {
      en: 'Beastmaster cast Primal Roar on Phantom Assassin at 27:27.4. At 27:28 she was both spell immune and stunned.',
      zh: '27:27.4，兽王对幻影刺客施放原始咆哮。27:28，她同时处于技能免疫和眩晕状态。',
      ru: 'В 27:27.4 Beastmaster применил Primal Roar к Phantom Assassin. В 27:28 у неё одновременно были невосприимчивость к магии и оглушение.',
      es: 'A los 27:27.4 Beastmaster lanzó Rugido Primordial sobre Phantom Assassin. A los 27:28 estaba aturdida e inmune a hechizos.',
    },
  },
  {
    t: 1659,
    tag: { en: 'After', zh: '结果', ru: 'Итог', es: 'Después' },
    note: {
      en: 'Skywrath Mage died at 27:33. Phantom Assassin died at 27:38.',
      zh: '27:33，天怒法师阵亡。27:38，幻影刺客阵亡。',
      ru: 'В 27:33 погиб Skywrath Mage, а в 27:38 — Phantom Assassin.',
      es: 'Skywrath Mage murió a los 27:33 y Phantom Assassin a los 27:38.',
    },
  },
] as const;

const DEMO_T = {
  eyebrow: { en: 'Beastmaster · Dire bottom', zh: '兽王 · 夜魇下路', ru: 'Beastmaster · Низ Тьмы', es: 'Beastmaster · Abajo, Dire' },
  title: { en: 'Who did Beastmaster roar?', zh: '兽王这一吼，给了谁？', ru: 'Кого оглушил Beastmaster?', es: '¿A quién rugió Beastmaster?' },
  play: { en: 'Play preview', zh: '播放演示', ru: 'Запустить', es: 'Reproducir' },
  pause: { en: 'Pause', zh: '暂停', ru: 'Пауза', es: 'Pausar' },
  openReal: { en: 'Review #9100904020', zh: '复盘 #9100904020', ru: 'Разбор #9100904020', es: 'Análisis #9100904020' },
  mapAria: { en: 'Positions in the fight', zh: '团战站位', ru: 'Позиции в драке', es: 'Posiciones en la pelea' },
  scrub: { en: 'Replay time', zh: '回放时间', ru: 'Время повтора', es: 'Tiempo de repetición' },
  ally: { en: 'Ally', zh: '队友', ru: 'Союзник', es: 'Aliado' },
  enemy: { en: 'Enemy', zh: '对手', ru: 'Враг', es: 'Enemigo' },
  immunity: { en: 'Spell immune', zh: '技能免疫', ru: 'Иммунитет', es: 'Inmunidad' },
  stun: { en: 'Stunned', zh: '眩晕', ru: 'Оглушение', es: 'Aturdido' },
} as const;

const bounds = {
  min_x: fight.box.x, max_x: fight.box.x + fight.box.size,
  min_y: fight.box.y, max_y: fight.box.y + fight.box.size,
};
const firstTime = fight.frames[0].t;
const lastTime = fight.frames[fight.frames.length - 1].t;
const S = 290;
const frameAt = (second: number) => fight.frames[second - firstTime]?.samples ?? [];
const pointsAt = (second: number) => frameAt(second).flatMap((sample, i) => {
  if (!sample) return [];
  const [x, y, alive, flags] = sample;
  const { hero, side } = fight.heroes[i];
  const { px, py } = worldToMap(x, y, S, bounds);
  if (px < 0 || py < 0 || px > S || py > S) return [];
  return [{ key: hero, side, x: px, y: py, dead: alive === 0,
    immune: flags != null && Boolean(flags & 1), stunned: flags != null && Boolean(flags & 2) }];
});

export const MiniTacticalDemo: React.FC<{ lang: Lang }> = ({ lang }) => {
  const [t, setTime] = useState(firstTime);
  const [playing, setPlaying] = useState(false);
  const id = useId();
  const active = t >= beats[2].t ? beats[2] : t >= beats[1].t ? beats[1] : beats[0];
  const jump = (second: number) => { setPlaying(false); setTime(second); };
  const names: Record<string, string> = fight.names[lang];
  const points = pointsAt(t);
  const offsets = clusterHeroOffsets(points, S);
  useEffect(() => {
    if (!playing) return;
    if (t >= lastTime) { setPlaying(false); return; }
    const timer = window.setTimeout(() => setTime(t + 1), 1000);
    return () => window.clearTimeout(timer);
  }, [playing, t]);

  return (
    <section className="st-demo" aria-labelledby={id}>
      <div className="st-demo-map-wrap">
        <svg viewBox={`0 0 ${S} ${S}`} className="st-demo-svg" role="img" aria-label={`${clockOf(t)} · ${DEMO_T.mapAria[lang]}`}>
          <TacticalMapBackdrop size={S} bounds={bounds} lang={lang} showTowers={false} showRoshan={false} />
          {points.map(h => {
            const offset = offsets.get(h.key);
            const x = h.x + (offset?.dx ?? 0);
            const y = h.y + (offset?.dy ?? 0);
            const label = h.key === 'beastmaster' || h.key === 'phantom_assassin';
            return (
              <g key={h.key} className={`st-demo-hero is-${h.side}${h.dead ? ' is-dead' : ''}`}
                transform={`translate(${x.toFixed(1)}, ${y.toFixed(1)})`}>
                <title>{names[h.key]}</title>
                {h.immune && <circle r="11.5" className="st-demo-bkb" />}
                {h.stunned && <circle r="14" className="st-demo-cc" />}
                <circle r={label ? 8 : 5.8} className="st-demo-dot" />
                {h.dead && <path d="M-4,-4 L4,4 M4,-4 L-4,4" className="st-demo-x" />}
                {label && (
                  <text className="st-demo-name" textAnchor="end" x="-16" y={h.side === 'me' ? -7 : 12}>
                    {names[h.key]}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        <div className="st-demo-legend" aria-hidden="true">
          <span className="is-me">{names.beastmaster}</span>
          <span className="is-ally">{DEMO_T.ally[lang]}</span>
          <span className="is-enemy">{DEMO_T.enemy[lang]}</span>
          <span className="is-bkb">{DEMO_T.immunity[lang]}</span>
          <span className="is-stun">{DEMO_T.stun[lang]}</span>
        </div>
      </div>
      <div className="st-demo-body">
        <span className="st-demo-eyebrow">{DEMO_T.eyebrow[lang]}</span>
        <h2 id={id} className="st-demo-title">{DEMO_T.title[lang]}</h2>
        <div className="st-demo-beats" role="tablist" aria-label={DEMO_T.eyebrow[lang]}
          onKeyDown={e => moveSelection(e, beats, beat => jump(beat.t))}>
          {beats.map(b => (
            <button key={b.t} type="button" role="tab" id={`${id}-${b.t}`} aria-controls={`${id}-note`}
              tabIndex={b === active ? 0 : -1} aria-selected={b === active}
              className={`st-demo-beat${b === active ? ' is-on' : ''}`} onClick={() => jump(b.t)}>
              <time className="st-demo-clock">{clockOf(b.t)}</time>
              {b.tag[lang]}
            </button>
          ))}
        </div>
        <p className="st-demo-note" role="tabpanel" id={`${id}-note`}
          aria-labelledby={`${id}-${active.t}`} aria-live="polite">{active.note[lang]}</p>
        <div className="st-demo-controls">
          <button type="button" className="st-demo-play" aria-pressed={playing}
            aria-label={playing ? DEMO_T.pause[lang] : DEMO_T.play[lang]}
            onClick={() => {
              if (!playing && t === lastTime) setTime(firstTime);
              setPlaying(!playing);
            }}>
            <svg aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="currentColor">
              <path d={playing ? 'M5 3h3.5v14H5zm6.5 0H15v14h-3.5z' : 'M5 3v14l12-7z'} />
            </svg>
          </button>
          <input type="range" aria-label={DEMO_T.scrub[lang]} aria-valuetext={clockOf(t)}
            min={firstTime} max={lastTime} step={1} value={t} onChange={e => jump(Number(e.currentTarget.value))} />
          <time>{clockOf(t)}</time>
        </div>
        <Link to={`/r/9100904020?hero=beastmaster&lang=${lang}`} className="st-demo-cta">
          {DEMO_T.openReal[lang]}<ArrowRight size={16} />
        </Link>
      </div>
    </section>
  );
};
