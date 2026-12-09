import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { MAP_BOUNDS, ROSHAN_PITS } from '../../lib/agent/mapBounds.js';
import type { Lang } from '../coach/ui';
import './studio.css';

export { MAP_BOUNDS, ROSHAN_PITS };

export interface MapBoundsRect {
  min_x: number;
  max_x: number;
  min_y: number;
  max_y: number;
}

/** Reference Dota 2 tower world coordinates for subtle map-landmark bearings. */
export const MAP_LANDMARK_TOWERS: readonly { x: number; y: number; side: 'radiant' | 'dire' }[] = [
  { x: -6200, y: 1800, side: 'radiant' }, { x: -6200, y: -900, side: 'radiant' }, { x: -6500, y: -3400, side: 'radiant' },
  { x: -1600, y: -1400, side: 'radiant' }, { x: -3500, y: -2800, side: 'radiant' }, { x: -4600, y: -4100, side: 'radiant' },
  { x: 4900, y: -6100, side: 'radiant' }, { x: -500, y: -6100, side: 'radiant' }, { x: -3900, y: -6100, side: 'radiant' },
  { x: -4700, y: 6000, side: 'dire' }, { x: 0, y: 6000, side: 'dire' }, { x: 3500, y: 5800, side: 'dire' },
  { x: 500, y: 650, side: 'dire' }, { x: 2500, y: 2100, side: 'dire' }, { x: 4200, y: 3700, side: 'dire' },
  { x: 6200, y: -1700, side: 'dire' }, { x: 6200, y: 400, side: 'dire' }, { x: 6200, y: 3100, side: 'dire' },
];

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

interface DemoBeatHero {
  id: string;
  label: Record<Lang, string>;
  side: 'me' | 'ally' | 'enemy';
  x: number;
  y: number;
  bkb?: boolean;
  disabled?: boolean;
  dead?: boolean;
}

interface DemoBeat {
  clock: string;
  tag: Record<Lang, string>;
  note: Record<Lang, string>;
  heroes: DemoBeatHero[];
}

const DEMO_BEATS: readonly DemoBeat[] = [
  {
    clock: '27:24',
    tag: { en: '1. Setup', zh: '1. 河道接团前', ru: '1. Позиция', es: '1. Posición' },
    note: {
      en: '1 Hz replay positions show all 10 heroes before initiation — click any clock in a review to inspect.',
      zh: '每秒 1 Hz 真实录像坐标还原 10 人站位——点击复盘里的任意时间戳即可联动回放。',
      ru: 'Ежесекундные координаты всех 10 героев из реплея — нажмите на любой тайминг в разборе.',
      es: 'Posiciones reales a 1 Hz de los 10 héroes antes de la pelea: haz clic en cualquier minuto.',
    },
    heroes: [
      { id: 'bm', label: { en: 'You · Beastmaster', zh: '你 · 兽王', ru: 'Вы · Beastmaster', es: 'Tú · Beastmaster' }, side: 'me', x: 1800, y: 1200 },
      { id: 'a1', label: { en: 'Ally Carry', zh: '队友一号位', ru: 'Союзный керри', es: 'Carry aliado' }, side: 'ally', x: 2900, y: 2100 },
      { id: 'a2', label: { en: 'Ally Support', zh: '队友辅助', ru: 'Союзный саппорт', es: 'Soporte aliado' }, side: 'ally', x: 3400, y: 1100 },
      { id: 'e1', label: { en: 'Enemy PA', zh: '敌方幻影刺客', ru: 'Враг PA', es: 'PA enemiga' }, side: 'enemy', x: -1600, y: -700 },
      { id: 'e2', label: { en: 'Enemy Axe', zh: '敌方斧王', ru: 'Враг Axe', es: 'Axe enemigo' }, side: 'enemy', x: -600, y: 100 },
      { id: 'e3', label: { en: 'Enemy Support', zh: '敌方辅助', ru: 'Враг саппорт', es: 'Soporte enemigo' }, side: 'enemy', x: -2400, y: -1500 },
    ],
  },
  {
    clock: '27:27',
    tag: { en: '2. BKB & Roar', zh: '2. BKB 切入与吼住', ru: '2. BKB и Roar', es: '2. BKB y Roar' },
    note: {
      en: 'Tracks BKB spell immunity, stuns, cooldowns, and damage sources — zero fog-of-war guessing.',
      zh: '同步标注 BKB 技能免疫环、控制状态与承伤来源，严守无战争迷雾猜测底线。',
      ru: 'Отмечает BKB, контроль, перезарядки и источники урона — без домыслов о тумане войны.',
      es: 'Muestra BKB, incapacitaciones, recargas y daño real, sin adivinar la niebla de guerra.',
    },
    heroes: [
      { id: 'bm', label: { en: 'You · Beastmaster', zh: '你 · 兽王', ru: 'Вы · Beastmaster', es: 'Tú · Beastmaster' }, side: 'me', x: 500, y: 350 },
      { id: 'a1', label: { en: 'Ally Carry', zh: '队友一号位', ru: 'Союзный керри', es: 'Carry aliado' }, side: 'ally', x: 1650, y: 1150, bkb: true },
      { id: 'a2', label: { en: 'Ally Support', zh: '队友辅助', ru: 'Союзный саппорт', es: 'Soporte aliado' }, side: 'ally', x: 2100, y: 400 },
      { id: 'e1', label: { en: 'Enemy PA (Roared)', zh: '敌方幻影刺客（被吼）', ru: 'Враг PA (стан)', es: 'PA enemiga (aturdida)' }, side: 'enemy', x: 150, y: 80, bkb: true, disabled: true },
      { id: 'e2', label: { en: 'Enemy Axe', zh: '敌方斧王', ru: 'Враг Axe', es: 'Axe enemigo' }, side: 'enemy', x: -350, y: -250 },
      { id: 'e3', label: { en: 'Enemy Support', zh: '敌方辅助', ru: 'Враг саппорт', es: 'Soporte enemigo' }, side: 'enemy', x: -1650, y: -1000 },
    ],
  },
  {
    clock: '27:32',
    tag: { en: '3. Outcome', zh: '3. 集火结果与转化', ru: '3. Итог драки', es: '3. Resultado' },
    note: {
      en: 'Every finding opens verifiable replay evidence and unlocks instant Agent Q&A over the parsed trace.',
      zh: '每条结论均可点开录像原始证据卡，并支持直接追问 Agent 复盘任意细节。',
      ru: 'Каждый вывод открывает проверяемую карточку реплея и чат с ИИ-тренером по этому матчу.',
      es: 'Cada hallazgo abre evidencia verificable de la repetición y chat instantáneo con el agente.',
    },
    heroes: [
      { id: 'bm', label: { en: 'You · Beastmaster', zh: '你 · 兽王', ru: 'Вы · Beastmaster', es: 'Tú · Beastmaster' }, side: 'me', x: -200, y: -150 },
      { id: 'a1', label: { en: 'Ally Carry', zh: '队友一号位', ru: 'Союзный керри', es: 'Carry aliado' }, side: 'ally', x: 600, y: 200 },
      { id: 'a2', label: { en: 'Ally Support', zh: '队友辅助', ru: 'Союзный саппорт', es: 'Soporte aliado' }, side: 'ally', x: 1100, y: -100 },
      { id: 'e1', label: { en: 'Enemy PA (Down)', zh: '敌方幻影刺客（阵亡）', ru: 'Враг PA (погиб)', es: 'PA enemiga (caída)' }, side: 'enemy', x: 150, y: 80, dead: true },
      { id: 'e2', label: { en: 'Enemy Axe', zh: '敌方斧王', ru: 'Враг Axe', es: 'Axe enemigo' }, side: 'enemy', x: -1950, y: -1150 },
      { id: 'e3', label: { en: 'Enemy Support', zh: '敌方辅助', ru: 'Враг саппорт', es: 'Soporte enemigo' }, side: 'enemy', x: -2900, y: -1850 },
    ],
  },
];

const DEMO_T = {
  eyebrow: { en: 'Interactive 2D Tactical Stage', zh: '交互式 2D 战术回放台', ru: 'Интерактивная 2D-карта боя', es: 'Escenario táctico 2D interactivo' },
  title: { en: 'Replay truth at 1 Hz — verified before a word is written', zh: '每秒 1 Hz 录像级证据——先核验，再给结论', ru: 'Точность реплея 1 Гц — проверка фактов до каждого слова', es: 'Precisión de repetición a 1 Hz — verificado antes de escribir' },
  play: { en: 'Play preview', zh: '播放演示', ru: 'Запустить', es: 'Reproducir' },
  pause: { en: 'Pause', zh: '暂停', ru: 'Пауза', es: 'Pausar' },
  openReal: { en: 'Open full replay #9100904020 →', zh: '打开真实样本复盘 #9100904020 →', ru: 'Открыть разбор #9100904020 →', es: 'Abrir análisis completo #9100904020 →' },
  mapAria: { en: 'Interactive 2D Dota 2 tactical replay preview', zh: '交互式 2D Dota 2 战术回放演示', ru: 'Интерактивное 2D-превью тактического реплея Dota 2', es: 'Vista previa táctica 2D interactiva de Dota 2' },
  you: { en: 'You', zh: '你', ru: 'Вы', es: 'Tú' },
  ally: { en: 'Ally', zh: '队友', ru: 'Союзник', es: 'Aliado' },
  enemy: { en: 'Enemy', zh: '对手', ru: 'Враг', es: 'Enemigo' },
  bkb: { en: 'BKB', zh: 'BKB 魔免', ru: 'BKB', es: 'BKB' },
} as const;

export const MiniTacticalDemo: React.FC<{ lang: Lang }> = ({ lang }) => {
  const [beatIdx, setBeatIdx] = useState(0);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setBeatIdx((prev) => (prev + 1) % DEMO_BEATS.length);
    }, 1800);
    return () => window.clearInterval(id);
  }, [playing]);

  const beat = DEMO_BEATS[beatIdx];
  const S = 260;

  return (
    <section className="st-demo" aria-labelledby="st-demo-title">
      <div className="st-demo-map-wrap">
        <svg viewBox={`0 0 ${S} ${S}`} className="st-demo-svg" role="img" aria-label={DEMO_T.mapAria[lang]}>
          <TacticalMapBackdrop size={S} lang={lang} showTowers showRoshan showCornerLabels />
          {beat.heroes.map((h) => {
            const p = worldToMap(h.x, h.y, S);
            return (
              <g
                key={h.id}
                className={`st-demo-hero is-${h.side}${h.dead ? ' is-dead' : ''}`}
                transform={`translate(${p.px.toFixed(1)}, ${p.py.toFixed(1)})`}
              >
                <title>{h.label[lang]}</title>
                {h.bkb && <circle r="11.5" className="st-demo-bkb" />}
                {h.disabled && <circle r="14.5" className="st-demo-cc" />}
                <circle r={h.side === 'me' ? 7.5 : 5.8} className="st-demo-dot" />
                {h.dead && (
                  <path d="M-4,-4 L4,4 M4,-4 L-4,4" className="st-demo-x" />
                )}
              </g>
            );
          })}
        </svg>
        <div className="st-demo-legend" aria-hidden="true">
          <span className="is-me">{DEMO_T.you[lang]}</span>
          <span className="is-ally">{DEMO_T.ally[lang]}</span>
          <span className="is-enemy">{DEMO_T.enemy[lang]}</span>
          <span className="is-bkb">{DEMO_T.bkb[lang]}</span>
        </div>
      </div>

      <div className="st-demo-body">
        <span className="st-demo-eyebrow">{DEMO_T.eyebrow[lang]}</span>
        <h2 id="st-demo-title" className="st-demo-title">{DEMO_T.title[lang]}</h2>
        <div className="st-demo-beats" role="tablist" aria-label={DEMO_T.eyebrow[lang]}>
          {DEMO_BEATS.map((b, idx) => (
            <button
              key={b.clock}
              type="button"
              role="tab"
              aria-selected={idx === beatIdx}
              className={`st-demo-beat${idx === beatIdx ? ' is-on' : ''}`}
              onClick={() => { setPlaying(false); setBeatIdx(idx); }}
            >
              <span className="st-demo-clock">{b.clock}</span>
              <span>{b.tag[lang]}</span>
            </button>
          ))}
        </div>
        <p className="st-demo-note" aria-live="polite">{beat.note[lang]}</p>
        <div className="st-demo-actions">
          <button
            type="button"
            className="st-demo-play"
            aria-pressed={playing}
            onClick={() => setPlaying((p) => !p)}
          >
            {playing ? `⏸ ${DEMO_T.pause[lang]}` : `▶ ${DEMO_T.play[lang]}`}
          </button>
          <Link to={`/r/9100904020?hero=beastmaster&lang=${lang}`} className="st-demo-cta">
            {DEMO_T.openReal[lang]}
          </Link>
        </div>
      </div>
    </section>
  );
};
