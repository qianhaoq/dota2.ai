import React, { useEffect, useId, useRef, useState } from 'react';
import { MAP_BOUNDS, ROSHAN_PITS } from '../../lib/agent/mapBounds.js';
import { fetchMoment, type Moment } from './api';
import { DotaAbilityIcon, DotaHeroMini } from './DotaAssetIcons';
import { WatchSpectraMatchLink } from '../coach/WatchSpectra';

/**
 * A moment of the game, replayed on the map: where the ten heroes stood in the seconds around a game time the
 * review cites, one position a second, as the replay recorded them.
 *
 * It plays when asked for (never on its own) and can be scrubbed. A hero with no sample at a second is not
 * drawn at that second; one outside the square shown is named under it. A mark is where a hero stood: nothing
 * here says who could see whom.
 */

type Lang = 'en' | 'zh' | 'ru' | 'es';
type Speed = 0.5 | 1 | 2;
const SPEEDS: readonly Speed[] = [0.5, 1, 2];

const FLAG_BKB = 1;
const FLAG_STUNNED = 2;
const FLAG_SILENCED = 4;
const FLAG_ROOTED = 8;
const FLAG_SMOKED = 16;

const T = {
  loading: { en: 'Loading the moment…', zh: '正在取这一刻…', ru: 'Загрузка момента…', es: 'Cargando este momento…' },
  failed: { en: 'This moment could not be loaded.', zh: '这一刻没有取到。', ru: 'Не удалось загрузить момент.', es: 'No se pudo cargar este momento.' },
  play: { en: 'Play', zh: '播放', ru: 'Воспроизвести', es: 'Reproducir' },
  pause: { en: 'Pause', zh: '暂停', ru: 'Пауза', es: 'Pausar' },
  scrub: { en: 'Game time', zh: '比赛时间', ru: 'Время матча', es: 'Tiempo de partida' },
  speed: { en: 'Playback speed', zh: '播放倍速', ru: 'Скорость воспроизведения', es: 'Velocidad de reproducción' },
  jumpBtn: { en: 'Locate in Dota 2', zh: '客户端定位', ru: 'В клиенте Dota 2', es: 'Ubicar en Dota 2' },
  jumpCopied: { en: 'Copied time', zh: '已复制时间', ru: 'Скопировано', es: 'Tiempo copiado' },
  jumpText: {
    en: 'Match #{id} · {t} (in Dota 2 client: Watch → Replays → search match ID {id}, load replay and scrub to {t})',
    zh: '比赛 #{id} · {t}（在 Dota 2 客户端：观战 → 录像 → 搜索比赛 ID {id}，载入录像后拖到 {t}）',
    ru: 'Матч #{id} · {t} (в клиенте Dota 2: Просмотр → Записи → найдите ID {id}, загрузите реплей и перейдите на {t})',
    es: 'Partida #{id} · {t} (en el cliente de Dota 2: Ver → Repeticiones → busca el ID de partida {id}, carga la repetición y ve a {t})',
  },
  label: { en: 'The map from {a} to {b}', zh: '{a} 到 {b} 的站位', ru: 'Карта с {a} по {b}', es: 'El mapa de {a} a {b}' },
  you: { en: 'You', zh: '你', ru: 'Вы', es: 'Tú' },
  ally: { en: 'Allies', zh: '队友', ru: 'Союзники', es: 'Aliados' },
  enemy: { en: 'Enemies', zh: '对手', ru: 'Враги', es: 'Enemigos' },
  bkb: { en: 'BKB / Spell immune', zh: '黑皇杖 / 技能免疫', ru: 'БКБ / Невосприимчивость', es: 'BKB / Inmune a hechizos' },
  disabled: { en: 'Disabled (stun / silence / root)', zh: '受控（眩晕 / 沉默 / 缠绕）', ru: 'Контроль (стан / безмолвие / корни)', es: 'Incapacitado (aturdido / silenciado / inmovilizado)' },
  smoked: { en: 'Smoked', zh: '开雾中', ru: 'В смоке', es: 'En Smoke' },
  died: { en: '{h} died', zh: '{h} 阵亡', ru: '{h} погиб', es: '{h} murió' },
  reincarnation: { en: '{h} reincarnated', zh: '{h} 绝冥再生', ru: '{h}: перерождение', es: '{h} reencarnó' },
  aegis: { en: '{h} Aegis', zh: '{h} 不朽盾重生', ru: '{h}: Aegis', es: '{h}: Aegis' },
  cast: { en: '{h}: {a}', zh: '{h}：{a}', ru: '{h}: {a}', es: '{h}: {a}' },
  castOn: { en: '{h}: {a} on {t}', zh: '{h}：{a} → {t}', ru: '{h}: {a} по {t}', es: '{h}: {a} sobre {t}' },
  ult: { en: 'ultimate', zh: '大招', ru: 'ульт', es: 'definitiva' },
  events: { en: 'What happened in these seconds', zh: '这几秒里发生的事', ru: 'События в эти секунды', es: 'Qué pasó en estos segundos' },
  wardMine: { en: 'Your side\'s ward', zh: '你方的眼', ru: 'Вард вашей команды', es: 'Ward de tu equipo' },
  wardEnemy: { en: 'Their ward', zh: '对方的眼', ru: 'Вард врага', es: 'Ward enemigo' },
  observer: { en: 'observer', zh: '假眼', ru: 'Observer', es: 'Observer' },
  sentry: { en: 'sentry', zh: '真眼', ru: 'Sentry', es: 'Sentry' },
  wards: { en: 'Wards', zh: '眼', ru: 'Варды', es: 'Wards' },
  outside: { en: 'Not in this part of the map: {n}', zh: '不在这块地图里：{n}', ru: 'Вне этой области карты: {n}', es: 'Fuera de esta zona del mapa: {n}' },
  unsampled: { en: 'No position in the replay at this second: {n}', zh: '这一秒录像里没有位置：{n}', ru: 'Нет данных о позиции в эту секунду: {n}', es: 'Sin posición en la repetición en este segundo: {n}' },
  river: { en: 'river', zh: '河道', ru: 'река', es: 'río' },
  wardNote: { en: 'A ward is drawn where it stood. What it let anyone see is not in the replay data.', zh: '眼画在它插的位置。它让谁看到了什么，录像数据里没有。', ru: 'Показана точка установки варда. Что именно он подсвечивал, в реплее нет.', es: 'Cada ward se dibuja donde se colocó. Qué visión otorgó a cada uno no figura en los datos de la repetición.' },
  stateGapNote: { en: 'Status not recorded for every hero/second in this replay: {g}.', zh: '这份录像未完整记录部分状态：{g}（未标出不代表未触发）。', ru: 'В этом реплее записаны не все статусы: {g}.', es: 'Estado no registrado para cada héroe/segundo en esta repetición: {g}.' },
  gapImmunity: { en: 'spell immunity', zh: '技能免疫', ru: 'невосприимчивость к магии', es: 'inmunidad a hechizos' },
  gapControls: { en: 'disables', zh: '受控状态', ru: 'эффекты контроля', es: 'incapacitaciones' },
  gapSmokes: { en: 'smokes', zh: '开雾状态', ru: 'смоки', es: 'Smokes' },
  note: { en: 'One position a second, from the replay. A mark is where a hero stood, not what anyone could see.', zh: '每秒一个位置，来自录像。标记是英雄站的地方，不代表谁能看到谁。', ru: 'Одна позиция в секунду из реплея. Метка показывает положение героя, а не обзор.', es: 'Una posición por segundo, tomada de la repetición. Cada marca muestra dónde estaba un héroe, no quién podía ver a quién.' },
} as const;

const S = 320;
/** How long each second of the game stays on screen at 1x speed. */
export const STEP_MS = 350;
const TRAIL = 4;
const CLUSTER_RADIUS_PX = 18;

/** Reference Dota 2 tower world coordinates for subtle map-landmark bearings. */
const LANDMARK_TOWERS: readonly { x: number; y: number; side: 'radiant' | 'dire' }[] = [
  { x: -6200, y: 1800, side: 'radiant' }, { x: -6200, y: -900, side: 'radiant' }, { x: -6500, y: -3400, side: 'radiant' },
  { x: -1600, y: -1400, side: 'radiant' }, { x: -3500, y: -2800, side: 'radiant' }, { x: -4600, y: -4100, side: 'radiant' },
  { x: 4900, y: -6100, side: 'radiant' }, { x: -500, y: -6100, side: 'radiant' }, { x: -3900, y: -6100, side: 'radiant' },
  { x: -4700, y: 6000, side: 'dire' }, { x: 0, y: 6000, side: 'dire' }, { x: 3500, y: 5800, side: 'dire' },
  { x: 500, y: 650, side: 'dire' }, { x: 2500, y: 2100, side: 'dire' }, { x: 4200, y: 3700, side: 'dire' },
  { x: 6200, y: -1700, side: 'dire' }, { x: 6200, y: 400, side: 'dire' }, { x: 6200, y: 3100, side: 'dire' },
];

/**
 * Deterministic pairwise collision-repulsion offsets in SVG pixels when >= 2 visible heroes
 * stand within `CLUSTER_RADIUS_PX` of each other. Preserves spatial layout of chains/lines
 * rather than collapsing connected components onto a fixed-size circle; separated markers keep (0, 0).
 */
export function clusterHeroOffsets(
  points: readonly { key: string; x: number; y: number }[],
  size: number = S,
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
          // Deterministic golden-angle separation for exact coincident markers.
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
const clockOf = (t: number) => `${t < 0 ? '-' : ''}${Math.floor(Math.abs(t) / 60)}:${String(Math.abs(t) % 60).padStart(2, '0')}`;
/** The minimap icon of a hero, by the game's own name for it. */
export const heroIcon = (slug: string) => `https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/heroes/icons/${slug}.png`;
const calm = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export function clientJumpText(matchId: string, sec: number, lang: Lang): string {
  return T.jumpText[lang].replace(/\{id\}/g, matchId).replace(/\{t\}/g, clockOf(Math.floor(sec)));
}

export const MomentReplay: React.FC<{ matchId: string; hero: string; lang: Lang; t: number; to?: number }> = ({ matchId, hero, lang, t, to }) => {
  const [data, setData] = useState<Moment | null>(null);
  const [failed, setFailed] = useState(false);
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<Speed>(1);
  const [copiedJump, setCopiedJump] = useState(false);
  const [manualJump, setManualJump] = useState<string | null>(null);
  const jumpTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clip = useId();
  const mapClip = useId();
  const say = (b: Record<Lang, string>) => b[lang];

  useEffect(() => () => { if (jumpTimer.current) clearTimeout(jumpTimer.current); }, []);

  useEffect(() => {
    let alive = true;
    setData(null); setFailed(false); setPlaying(false); setCopiedJump(false); setManualJump(null);
    fetchMoment(matchId, hero, lang, t, to).then((m) => {
      if (!alive) return;
      setData(m);
      // Asked for, so it plays from the start — unless the reader has asked for less motion: then it opens on the moment itself.
      const at = Math.max(0, m.frames.findIndex((f) => f.t === m.t));
      if (calm()) setI(at); else { setI(0); setPlaying(m.frames.length > 1); }
    }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [matchId, hero, lang, t, to]);

  useEffect(() => {
    if (!playing || !data) return undefined;
    if (i >= data.frames.length - 1) { setPlaying(false); return undefined; }
    const id = setTimeout(() => setI((v) => v + 1), Math.round(STEP_MS / speed));
    return () => clearTimeout(id);
  }, [playing, i, data, speed]);

  // The list of what happened follows the second shown: the row of that second is brought into its box (the
  // box scrolls, never the page).
  const list = useRef<HTMLOListElement>(null);
  const frameCount = data?.frames?.length ?? 0;
  const cur = frameCount > 0 ? Math.max(0, Math.min(i, frameCount - 1)) : 0;
  const shown = frameCount > 0 ? data!.frames[cur].t : null;
  useEffect(() => {
    const box = list.current; const now = box?.querySelector<HTMLElement>('li.is-now');
    if (box && now) box.scrollTop = Math.max(0, now.offsetTop - box.clientHeight / 2);
  }, [shown]);

  if (failed) return <p className="ag-none">{say(T.failed)}</p>;
  if (!data) return <p className="ag-none">{say(T.loading)}</p>;
  if (frameCount === 0) return <p className="ag-none">{say(T.failed)}</p>;

  const frame = data.frames[cur];
  const { box } = data;
  const px = (x: number) => ((x - box.x) / box.size) * S;
  const py = (y: number) => S - ((y - box.y) / box.size) * S;
  const inside = (p: readonly number[] | null): p is [number, number, 0 | 1] => p != null && p[0] >= box.x && p[0] <= box.x + box.size && p[1] >= box.y && p[1] <= box.y + box.size;
  const N = (k: string) => data.names[k] ?? k;
  const heroIdx = new Map(data.heroes.map((h, k) => [h.hero, k]));
  const outside = data.heroes.filter((_, k) => frame.at[k] != null && !inside(frame.at[k])).map((h) => N(h.hero));
  // A hero the replay has no position of at this second is not on the map: say so, or the gap reads as "was not there".
  const unsampled = data.heroes.filter((_, k) => frame.at[k] == null).map((h) => N(h.hero));
  // The river runs along x + y = 0: the part of it that crosses the square shown, for bearings.
  const ra = Math.max(box.x, -(box.y + box.size)); const rb = Math.min(box.x + box.size, -box.y);
  // The player is drawn last, so no other mark covers them.
  const order = data.heroes.map((h, k) => ({ h, k })).sort((a, b) => Number(a.h.side === 'me') - Number(b.h.side === 'me'));
  // Where a hero came from: back from this second, only while the replay has them, in the square, at every second.
  // A second without a sample, or one outside the square, ends the trail: joining across it would draw a path nobody recorded.
  const trail = (k: number) => {
    const points: string[] = [];
    for (let j = cur; j >= Math.max(0, cur - TRAIL); j -= 1) {
      const p = data.frames[j]?.at?.[k] ?? null;
      if (!inside(p)) break;
      points.unshift(`${px(p[0]).toFixed(1)},${py(p[1]).toFixed(1)}`);
    }
    return points.length > 1 ? points.join(' ') : '';
  };
  // Wards standing at the second shown (placed by then — or placed at a time the replay did not record — and not gone yet).
  const wards = (data.wards ?? []).filter((w) => (w.from == null || w.from <= frame.t) && (w.to == null || w.to > frame.t));
  // Casts and deaths in one list, in order: what happened, beside where everyone stood.
  const casts = data.casts ?? [];
  const events = [
    ...casts.map((c) => ({
      t: c.t,
      kind: 'cast' as const,
      hero: c.hero,
      ability: c.ability as string | null,
      text: say(c.target ? T.castOn : T.cast).replace('{h}', N(c.hero)).replace('{a}', N(c.ability)).replace('{t}', c.target ? N(c.target) : ''),
      ultimate: c.ultimate === true,
    })),
    ...data.deaths.map((d) => ({
      t: d.t,
      kind: 'death' as const,
      hero: d.hero,
      ability: null as string | null,
      text: say(d.resurrected_by ? T[d.resurrected_by] : T.died).replace('{h}', N(d.hero)),
      ultimate: false,
    })),
  ].sort((a, b) => a.t - b.t);
  // Who is casting in the second shown: their mark pulses once, and targeted spells draw a faint caster -> target line.
  const nowCasts = casts.filter((c) => Math.floor(c.t) === frame.t);
  const casting = new Set(nowCasts.map((c) => c.hero));
  const castLines = nowCasts
    .map((c, idx) => {
      if (!c.target || c.target === c.hero) return null;
      const fromI = heroIdx.get(c.hero);
      const toI = heroIdx.get(c.target);
      if (fromI == null || toI == null) return null;
      const fromP = frame.at[fromI];
      const toP = frame.at[toI];
      if (!inside(fromP) || !inside(toP)) return null;
      return {
        key: `${c.t}-${c.hero}-${c.ability}-${c.target}-${idx}`,
        x1: px(fromP[0]),
        y1: py(fromP[1]),
        x2: px(toP[0]),
        y2: py(toP[1]),
        side: data.heroes[fromI].side,
        ultimate: c.ultimate === true,
        label: say(T.castOn).replace('{h}', N(c.hero)).replace('{a}', N(c.ability)).replace('{t}', N(c.target)),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  let anyBkb = false;
  let anyDisabled = false;
  let anySmoked = false;
  let missingImm = false;
  let missingCtrl = false;
  let missingSmoke = false;
  for (const fr of data.frames) {
    if (!Array.isArray(fr.states)) continue;
    for (const st of fr.states) {
      if (!st) continue;
      const fl = st[2] ?? 0;
      const km = typeof st[3] === 'number' ? st[3] : null;
      if (fl & FLAG_BKB) anyBkb = true;
      if (fl & (FLAG_STUNNED | FLAG_SILENCED | FLAG_ROOTED)) anyDisabled = true;
      if (fl & FLAG_SMOKED) anySmoked = true;
      if (km != null) {
        if ((km & FLAG_BKB) === 0) missingImm = true;
        if ((km & (FLAG_STUNNED | FLAG_SILENCED | FLAG_ROOTED)) !== (FLAG_STUNNED | FLAG_SILENCED | FLAG_ROOTED)) missingCtrl = true;
        if ((km & FLAG_SMOKED) === 0) missingSmoke = true;
      }
    }
  }
  if (data.state_sources) {
    if (data.state_sources.immunity === false) missingImm = true;
    if (data.state_sources.controls === false) missingCtrl = true;
    if (data.state_sources.smokes === false) missingSmoke = true;
  }
  const stateGaps = [
    missingImm ? say(T.gapImmunity) : null,
    missingCtrl ? say(T.gapControls) : null,
    missingSmoke ? say(T.gapSmokes) : null,
  ].filter((x): x is string => x !== null);

  const last = data.frames.length - 1;
  const toggle = () => { if (!playing && i >= last) setI(0); setPlaying((v) => !v); };
  const onReplayKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.key === ' ') {
      if (tag === 'button') return;
      e.preventDefault();
      toggle();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setPlaying(false);
      setI((v) => Math.max(0, v - 1));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setPlaying(false);
      setI((v) => Math.min(last, v + 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setPlaying(false);
      setI(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setPlaying(false);
      setI(last);
    }
  };
  const visiblePoints = order
    .map(({ h, k }) => {
      const p = frame.at[k];
      return inside(p) ? { key: h.hero, x: px(p[0]), y: py(p[1]) } : null;
    })
    .filter((pt): pt is { key: string; x: number; y: number } => pt !== null);
  const heroOffsets = clusterHeroOffsets(visiblePoints, S);
  const pitR = Math.max(8, Math.min(20, (550 / box.size) * S));
  const lanePoints = (pts: readonly [number, number][]) => pts.map(([wx, wy]) => `${px(wx).toFixed(1)},${py(wy).toFixed(1)}`).join(' ');
  const radX1 = px(MAP_BOUNDS.min_x);
  const radX2 = px(-4200);
  const radY1 = py(-4200);
  const radY2 = py(MAP_BOUNDS.min_y);
  const direX1 = px(4200);
  const direX2 = px(MAP_BOUNDS.max_x);
  const direY1 = py(MAP_BOUNDS.max_y);
  const direY2 = py(4200);
  const copyJump = async () => {
    const text = clientJumpText(matchId, frame.t, lang);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setManualJump(null);
        setCopiedJump(true);
        if (jumpTimer.current) clearTimeout(jumpTimer.current);
        jumpTimer.current = setTimeout(() => setCopiedJump(false), 1800);
        return;
      }
    } catch { /* fall through to manual input */ }
    setManualJump(text);
  };

  return (
    <figure className="ag-replay" tabIndex={0} onKeyDown={onReplayKeyDown}>
      <div className="ag-replay-layout">
        <div className="ag-replay-canvas">
          <svg viewBox={`0 0 ${S} ${S}`} role="img" aria-label={say(T.label).replace('{a}', clockOf(data.from)).replace('{b}', clockOf(data.to))}>
            <defs>
              <clipPath id={clip}><circle r="8" /></clipPath>
              <clipPath id={mapClip}><rect x="0" y="0" width={S} height={S} rx="8" /></clipPath>
            </defs>
            <rect x="0" y="0" width={S} height={S} rx="8" className="ag-replay-bg" />
            <g className="ag-replay-landmarks" clipPath={`url(#${mapClip})`} aria-hidden="true">
              <rect x={radX1} y={radY1} width={Math.max(0, radX2 - radX1)} height={Math.max(0, radY2 - radY1)} rx="4" className="ag-replay-base is-radiant" />
              <rect x={direX1} y={direY1} width={Math.max(0, direX2 - direX1)} height={Math.max(0, direY2 - direY1)} rx="4" className="ag-replay-base is-dire" />
              <polyline className="ag-replay-lane" points={lanePoints([[-6600, -6400], [-6600, 6200], [6200, 6200]])} />
              <polyline className="ag-replay-lane" points={lanePoints([[-6400, -6600], [6400, -6600], [6400, 6200]])} />
              <polyline className="ag-replay-lane" points={lanePoints([[-6400, -6400], [6400, 6400]])} />
              {LANDMARK_TOWERS.map((tw, idx) => (
                <circle key={idx} cx={px(tw.x).toFixed(1)} cy={py(tw.y).toFixed(1)} r="2.2" className={`ag-replay-tower is-${tw.side}`} />
              ))}
              {ROSHAN_PITS.map(([rx, ry], idx) => (
                <g key={idx} className="ag-replay-pit" transform={`translate(${px(rx).toFixed(1)} ${py(ry).toFixed(1)})`}>
                  <circle r={pitR.toFixed(1)} />
                </g>
              ))}
            </g>
            <path className="ag-replay-grid" d={[1, 2, 3].map((n) => `M0 ${(S / 4) * n}H${S}M${(S / 4) * n} 0V${S}`).join('')} />
            {rb > ra && <line className="ag-replay-river" x1={px(ra)} y1={py(-ra)} x2={px(rb)} y2={py(-rb)}><title>{say(T.river)}</title></line>}
            {wards.map((w) => (
              <g key={`w${w.x},${w.y},${w.kind}`} className={`ag-replay-ward is-${w.side} is-${w.kind}`} transform={`translate(${px(w.x).toFixed(1)} ${py(w.y).toFixed(1)})`}>
                <title>{`${say(w.side === 'mine' ? T.wardMine : T.wardEnemy)} · ${say(T[w.kind])}`}</title>
                {w.kind === 'observer' ? <path d="M0 -5L5 0L0 5L-5 0Z" /> : <rect x="-3.5" y="-3.5" width="7" height="7" />}
              </g>
            ))}
            {data.heroes.map((h, k) => { const points = trail(k); return points ? <polyline key={`t${h.hero}`} className={`ag-replay-trail is-${h.side}`} points={points} /> : null; })}
            {castLines.length > 0 && (
              <g className="ag-replay-cast-lines">
                {castLines.map((ln) => (
                  <line key={ln.key} className={`ag-replay-cast-line is-${ln.side}${ln.ultimate ? ' is-ultimate' : ''}`} x1={ln.x1.toFixed(1)} y1={ln.y1.toFixed(1)} x2={ln.x2.toFixed(1)} y2={ln.y2.toFixed(1)}>
                    <title>{ln.label}</title>
                  </line>
                ))}
              </g>
            )}
            {order.map(({ h, k }) => {
              const p = frame.at[k];
              if (!inside(p)) return null;
              const slug = data.icons[h.hero];
              const st = frame.states?.[k] ?? null;
              const hpPct = p[2] === 1 && st && typeof st[0] === 'number' ? st[0] : null;
              const flags = p[2] === 1 && st ? (st[2] ?? 0) : 0;
              const isBkb = Boolean(flags & FLAG_BKB);
              const isSmoked = Boolean(flags & FLAG_SMOKED);
              const isStunned = Boolean(flags & FLAG_STUNNED);
              const isSilenced = Boolean(flags & FLAG_SILENCED);
              const isRooted = Boolean(flags & FLAG_ROOTED);
              const isCc = isStunned || isSilenced || isRooted;
              const hpTier = hpPct != null ? (hpPct <= 30 ? 'is-low' : hpPct <= 60 ? 'is-mid' : 'is-high') : '';
              const ringR = h.side === 'me' ? 12 : 10;
              const off = heroOffsets.get(h.hero) ?? { dx: 0, dy: 0 };
              return (
                <g
                  key={h.hero}
                  className={`ag-replay-hero is-${h.side} ${p[2] === 0 ? 'is-dead' : ''}${casting.has(h.hero) ? ' is-casting' : ''}${isBkb ? ' is-bkb' : ''}${isSmoked ? ' is-smoked' : ''}${isCc ? ' is-cc' : ''}`}
                  transform={`translate(${(px(p[0]) + off.dx).toFixed(1)} ${(py(p[1]) + off.dy).toFixed(1)})`}
                >
                  <title>{N(h.hero)}</title>
                  {isSmoked && <circle r={ringR + 4.5} className="ag-replay-smoked" />}
                  {isBkb && <circle r={ringR + 2.5} className="ag-replay-bkb" />}
                  <circle r={ringR} className="ag-replay-ring" />
                  {slug && <image href={heroIcon(slug)} x="-8" y="-8" width="16" height="16" clipPath={`url(#${clip})`} preserveAspectRatio="xMidYMid slice" />}
                  {isCc && (
                    <circle
                      cx={ringR - 2}
                      cy={-(ringR - 2)}
                      r="3.2"
                      className={`ag-replay-cc ${isStunned ? 'is-stunned' : isSilenced ? 'is-silenced' : 'is-rooted'}`}
                    />
                  )}
                  {hpPct != null && (
                    <g className="ag-replay-hp" transform={`translate(-9 ${ringR + 2})`}>
                      <rect x="0" y="0" width="18" height="2.8" rx="1" className="ag-replay-hp-bg" />
                      <rect x="0" y="0" width={(18 * hpPct / 100).toFixed(1)} height="2.8" rx="1" className={`ag-replay-hp-fill ${hpTier}`} />
                    </g>
                  )}
                  {h.side === 'me' && <text y={hpPct != null ? 28 : 25} textAnchor="middle">{say(T.you)}</text>}
                </g>
              );
            })}
          </svg>
          <ul className="ag-replay-legend">
            <li className="is-me">{say(T.you)}</li><li className="is-ally">{say(T.ally)}</li><li className="is-enemy">{say(T.enemy)}</li>
            {anyBkb && <li className="is-bkb">{say(T.bkb)}</li>}
            {anyDisabled && <li className="is-cc">{say(T.disabled)}</li>}
            {anySmoked && <li className="is-smoked">{say(T.smoked)}</li>}
            {(data.wards ?? []).length > 0 && <li className="is-ward">{say(T.wards)}: ◆ {say(T.observer)} · ■ {say(T.sentry)}</li>}
          </ul>
        </div>
        <div className="ag-replay-side">
          {data.place_name && <p className="ag-replay-place">{clockOf(data.t)} · {data.place_name}</p>}
          <div className="ag-replay-controls">
            <div className="ag-replay-scrub-row">
              <button type="button" className="ag-replay-play" aria-label={say(playing ? T.pause : T.play)} onClick={toggle}>
                <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor">{playing ? <path d="M6 4h4v16H6zM14 4h4v16h-4z" /> : <path d="M7 4l13 8-13 8z" />}</svg>
              </button>
              <input type="range" min={0} max={last} step={1} value={i} aria-label={say(T.scrub)} aria-valuetext={clockOf(frame.t)} onChange={(e) => { setPlaying(false); setI(Number(e.target.value)); }} />
              <output className={frame.t === data.t ? 'is-moment' : ''}>{clockOf(frame.t)}</output>
            </div>
            <div className="ag-replay-tool-row">
              <div className="ag-replay-speed" role="group" aria-label={say(T.speed)}>
                {SPEEDS.map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    className={`ag-replay-speed-btn${speed === sp ? ' is-on' : ''}`}
                    aria-pressed={speed === sp}
                    onClick={() => setSpeed(sp)}
                  >
                    {sp}×
                  </button>
                ))}
              </div>
              <div className="ag-replay-actions">
                <button type="button" className="ag-replay-jump" onClick={() => { void copyJump(); }}>
                  {say(copiedJump ? T.jumpCopied : T.jumpBtn)}
                </button>
                <WatchSpectraMatchLink matchId={matchId} lang={lang} variant="replay" />
              </div>
            </div>
          </div>
          {manualJump && (
            <p className="ag-replay-jump-manual">
              <input readOnly value={manualJump} onFocus={(e) => e.currentTarget.select()} aria-label={say(T.jumpBtn)} />
            </p>
          )}
          {/* The list scrolls inside its box, so a keyboard has to be able to reach it (tabIndex) and scroll it. */}
          {events.length > 0 && (
            <ol className="ag-replay-deaths" aria-label={say(T.events)} ref={list} tabIndex={0}>
              {events.map((e, n) => {
                const targetSec = Math.floor(e.t);
                const seekToEvent = () => {
                  setPlaying(false);
                  const idx = data.frames.findIndex((f) => f.t >= targetSec);
                  setI(idx >= 0 ? idx : last);
                };
                return (
                  <li key={`${e.t}${e.hero}${e.kind}${n}`} className={`is-${e.kind}${e.t <= frame.t + 1 ? ' is-past' : ''}${targetSec === frame.t ? ' is-now' : ''}${e.ultimate ? ' is-ultimate' : ''}`}>
                    <button type="button" className="ag-replay-event-btn" onClick={seekToEvent}>
                      <time>{clockOf(targetSec)}</time>{' '}
                      <span className="ag-replay-event-icons" aria-hidden="true">
                        <DotaHeroMini heroKey={e.hero} src={data.icons[e.hero] ? heroIcon(data.icons[e.hero]) : null} size="xs" />
                        {e.ability && <DotaAbilityIcon abilityKey={e.ability} size="xs" />}
                      </span>
                      <span className="ag-replay-event-text">{e.text}{e.ultimate && <span className="ag-replay-ult"> · {say(T.ult)}</span>}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          {outside.length > 0 && <p className="ag-replay-outside">{say(T.outside).replace('{n}', outside.join(lang === 'zh' ? '、' : ', '))}</p>}
          {unsampled.length > 0 && <p className="ag-replay-outside">{say(T.unsampled).replace('{n}', unsampled.join(lang === 'zh' ? '、' : ', '))}</p>}
        </div>
      </div>
      <figcaption>
        {say(T.note)}
        {(data.wards ?? []).length > 0 ? ` ${say(T.wardNote)}` : ''}
        {stateGaps.length > 0 ? ` ${say(T.stateGapNote).replace('{g}', stateGaps.join(lang === 'zh' ? '、' : ', '))}` : ''}
      </figcaption>
    </figure>
  );
};
