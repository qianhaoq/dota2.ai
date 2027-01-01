import React, { useEffect, useMemo, useState } from 'react';
import { Shell } from '../coach/Shell';
import type { Bi } from '../coach/types';
import { useLang } from '../coach/ui';
import {
  fetchUsageStats,
  type DailyStatsPoint,
  type StatsWindowDays,
  type UsageChannel,
  type UsageStatsResponse,
  type FunnelStep,
} from './api';
import './stats.css';

const WINDOWS: readonly StatsWindowDays[] = [7, 14, 30, 90];
const CHANNEL_ORDER: readonly UsageChannel[] = ['web', 'byok', 'dsh', 'grok', 'remote_mcp', 'local_mcp', 'cli', 'http_api'];

const CHANNEL_COLOR: Record<UsageChannel, string> = {
  web: '#e4b55c',
  byok: '#fa8882',
  dsh: '#47d176',
  grok: '#ec4899',
  remote_mcp: '#6db6ff',
  local_mcp: '#a78bfa',
  cli: '#38bdf8',
  http_api: '#f59e0b',
};

const T = {
  title: {
    en: 'Usage & Traffic Monitor',
    zh: '使用统计',
    ru: 'Активность',
    es: 'Uso de dota2.ai',
  },
  retry: { en: 'Try again', zh: '重试', ru: 'Повторить', es: 'Reintentar' },
  day: { en: 'Select day', zh: '选择日期', ru: 'Выбрать день', es: 'Seleccionar día' },
  prev: { en: 'Previous day', zh: '前一天', ru: 'Предыдущий день', es: 'Día anterior' },
  next: { en: 'Next day', zh: '后一天', ru: 'Следующий день', es: 'Día siguiente' },
  window: { en: 'Date range', zh: '统计周期', ru: 'Период', es: 'Período' },
  updated: { en: 'Updated', zh: '更新于', ru: 'Обновлено', es: 'Actualizado' },
  noPages: { en: 'No page counts recorded for this period.', zh: '此周期内没有可用的页面访问记录。', ru: 'За этот период нет данных о посещениях страниц.', es: 'No se registraron visitas a páginas para este período.' },
  noDays: { en: 'No daily records available.', zh: '暂无每日记录。', ru: 'Нет данных по дням.', es: 'No hay datos diarios.' },
  refresh: { en: 'Refresh', zh: '刷新', ru: 'Обновить', es: 'Actualizar' },
  loading: { en: 'Loading metrics…', zh: '正在加载监控数据…', ru: 'Загружаем статистику…', es: 'Cargando métricas…' },
  loadFailed: { en: 'Could not load dashboard metrics right now.', zh: '暂时无法获取监控数据，请稍后重试。', ru: 'Не удалось загрузить данные.', es: 'No se pudieron cargar las métricas.' },
  kpiTodayDau: { en: 'Today DAU', zh: '今日日活 (DAU)', ru: 'DAU сегодня', es: 'DAU hoy' },
  kpiWauSub: { en: '7d WAU: {n}', zh: '近7日活跃: {n}', ru: 'WAU 7д: {n}', es: 'WAU 7d: {n}' },
  kpiUnique: { en: '{d}d Unique Users', zh: '{d}日独立用户', ru: 'Уникальных ({d}д)', es: 'Usuarios ({d}d)' },
  kpiDeduplicated: { en: 'deduplicated (HLL)', zh: '跨日跨渠道去重', ru: 'дедуплиц. (HLL)', es: 'sin duplicar (HLL)' },
  kpiVisits: { en: 'Visits (PV)', zh: '总访问量 (PV)', ru: 'Просмотры (PV)', es: 'Visitas (PV)' },
  kpiUses: { en: 'Total Uses', zh: '各方式总次数', ru: 'Всего вызовов', es: 'Usos totales' },
  kpiTodaySub: { en: 'today: {n}', zh: '今日: {n}', ru: 'сегодня: {n}', es: 'hoy: {n}' },
  kpiReviews: { en: 'Deep Reviews', zh: '深度复盘次数', ru: 'Разборы матчей', es: 'Análisis profundos' },
  kpiParsesSub: { en: 'parses: {n}', zh: '录像解析: {n}', ru: 'разбор реплеев: {n}', es: 'procesados: {n}' },
  kpiChats: { en: 'Coach Chats', zh: '教练追问与顾问', ru: 'Вопросы тренеру', es: 'Consultas al coach' },
  kpiChatsSub: { en: 'replay + patch + player', zh: '复盘 / 版本 / 玩家问答', ru: 'реплей + патч + игрок', es: 'partida + parche + jugador' },
  trendTitle: { en: 'Daily Trend (UTC)', zh: '每日趋势（UTC）', ru: 'Дневная динамика (UTC)', es: 'Tendencia diaria (UTC)' },
  metricDau: { en: 'DAU', zh: '日活 (DAU)', ru: 'DAU', es: 'DAU' },
  metricUses: { en: 'Uses by channel', zh: '各方式使用次数', ru: 'Вызовы по каналам', es: 'Usos por canal' },
  metricVisits: { en: 'Visits (PV)', zh: '访问量 (PV)', ru: 'Просмотры (PV)', es: 'Visitas (PV)' },
  channelsTitle: { en: 'Breakdown by Usage Method', zh: '各使用方式明细', ru: 'Разбивка по способам использования', es: 'Desglose por método de uso' },
  colChannel: { en: 'Channel', zh: '使用方式', ru: 'Канал', es: 'Canal' },
  colTodayDau: { en: 'Today DAU', zh: '今日日活', ru: 'DAU сегодня', es: 'DAU hoy' },
  colUsers: { en: 'Users', zh: '独立用户', ru: 'Пользователи', es: 'Usuarios' },
  colVisits: { en: 'Visits', zh: '访问量', ru: 'Визиты', es: 'Visitas' },
  colTodayUses: { en: 'Today Uses', zh: '今日次数', ru: 'Сегодня', es: 'Usos hoy' },
  colTotalUses: { en: 'Total Uses', zh: '周期次数', ru: 'Всего', es: 'Total usos' },
  colShare: { en: 'Share', zh: '占比', ru: 'Доля', es: 'Cuota' },
  colActions: { en: 'Reviews / Chats / Parses / Lookups', zh: '复盘 / 问答 / 解析 / 查询', ru: 'Разб / Чат / Парс / Запр', es: 'Rev / Chat / Parse / Cons' },
  pagesTitle: { en: 'Page Views & Web Funnel', zh: '页面访问量与复盘漏斗', ru: 'Просмотры страниц и воронка', es: 'Vistas por página y embudo' },
  funnelTimes: { en: '{n} times', zh: '{n} 次', ru: '{n} раз', es: '{n} veces' },
  funnelBrowsers: {
    en: 'Large: distinct browsers since {day} (estimated). Small: how often it happened. One browser can ask several times, or be turned away by the daily allowance and ask again.',
    zh: '大字是自 {day} 起的独立浏览器数（估算），小字是发生的次数。同一个浏览器可以发起多次，也可能被每日额度拒绝后再试。',
    ru: 'Крупно: уникальные браузеры с {day} (оценка). Мелко: сколько раз это произошло. Один браузер может запросить разбор несколько раз.',
    es: 'Grande: navegadores distintos desde {day} (estimado). Pequeño: cuántas veces ocurrió. Un mismo navegador puede pedirlo varias veces.',
  },
  funnelTimesOnly: {
    en: 'These are counts of how often each step happened, not of people: one browser can ask several times. Distinct browsers are shown once a full day has been recorded.',
    zh: '这里是每一步发生的次数，不是人数：同一个浏览器可以发起多次。独立浏览器数要等记满一个完整的统计日才有。',
    ru: 'Это число событий, а не людей: один браузер может запросить разбор несколько раз. Уникальные браузеры появятся после первого полного дня учёта.',
    es: 'Son veces que ocurrió cada paso, no personas: un mismo navegador puede pedirlo varias veces. Los navegadores distintos aparecerán tras un día completo de registro.',
  },
  sourcesTitle: { en: 'Community Sources & Methodology', zh: '引流来源与统计口径', ru: 'Источники трафика и методика', es: 'Fuentes y metodología' },
  noSources: { en: 'No ?src= community referrals recorded in this window yet.', zh: '当前周期暂无带 ?src= 社区来源的访问记录。', ru: 'Пока нет переходов с ?src= за этот период.', es: 'Sin visitas con ?src= en este período.' },
  trackingSince: { en: 'Tracking since {day}', zh: '统计起始日 {day}', ru: 'Данные с {day}', es: 'Datos desde {day}' },
  storageGcs: { en: 'GCS Persistent', zh: 'GCS 持久化', ru: 'GCS хранилище', es: 'GCS persistente' },
  storageFile: { en: 'Local File Store', zh: '本地文件持久化', ru: 'Файловое хранилище', es: 'Archivo local' },
  storageMemory: { en: 'In-Memory Mode', zh: '内存模式（重启清零）', ru: 'В памяти', es: 'Modo en memoria' },
  note1: {
    en: 'Zero PII stored (ADR-003): distinct users & DAU are estimated via irreversible HyperLogLog sketches — no IP addresses, Steam IDs, or BYOK keys are ever persisted.',
    zh: '零个人隐私落盘（ADR-003）：独立用户数与 DAU 采用不可逆 HyperLogLog 算法估算，绝不保存原始 IP、Steam ID 或 BYOK 密钥。',
    ru: 'Без хранения PII (ADR-003): DAU оценивается через необратимый HyperLogLog без сохранения IP или ключей.',
    es: 'Cero PII (ADR-003): los usuarios únicos y el DAU usan HyperLogLog irreversible; nunca se guardan IPs ni claves.',
  },
  note2: {
    en: 'Internal owner checks (?internal=1 or X-Dota2ai-Internal: 1) are automatically excluded from all public metrics.',
    zh: '内部自测流量（?internal=1 或 X-Dota2ai-Internal: 1）已自动从公开指标中剔除。',
    ru: 'Внутренние проверки (?internal=1) автоматически исключены из статистики.',
    es: 'Las pruebas internas (?internal=1) se excluyen automáticamente de todas las métricas.',
  },
  note3: {
    en: 'DSH desktop plugin activity pings contain only an action bucket and random local ID, and can be disabled anytime via DOTA2AI_TELEMETRY=0.',
    zh: 'DSH 桌面插件匿名活动上报仅包含动作类别与本地随机 ID，可随时通过 DOTA2AI_TELEMETRY=0 或插件配置关闭。',
    ru: 'Анонимная телеметрия плагина DSH отключается через DOTA2AI_TELEMETRY=0.',
    es: 'La telemetría anónima del plugin DSH puede desactivarse con DOTA2AI_TELEMETRY=0.',
  },
  channels: {
    web: {
      name: { en: 'Web (Free)', zh: '网页版（站点额度）', ru: 'Веб (бесплатно)', es: 'Web (gratis)' },
      desc: { en: 'dota2.ai browser reviews, chat & tools', zh: '官网浏览器访问、免费复盘与追问', ru: 'Браузерные разборы и чат', es: 'Navegador web y cuota diaria' },
    },
    byok: {
      name: { en: 'Web BYOK', zh: '网页版（自有 Key）', ru: 'Веб BYOK', es: 'Web BYOK' },
      desc: { en: 'Browser with caller\'s own DeepSeek API key', zh: '浏览器填入个人 DeepSeek Key 运行', ru: 'Свой ключ DeepSeek в браузере', es: 'Clave DeepSeek propia en la web' },
    },
    dsh: {
      name: { en: 'DSH Desktop', zh: 'DSH 桌面插件', ru: 'DSH плагин', es: 'DSH escritorio' },
      desc: { en: '@qianhaoq/dsh-dota2ai local workbench & tools', zh: 'DeepSeek Harness 桌面端与本地工具', ru: 'Локальный плагин DeepSeek Harness', es: 'Plugin local de DeepSeek Harness' },
    },
    grok: {
      name: { en: 'Grok Bot', zh: 'Grok Bot 专渠', ru: 'Grok Bot', es: 'Grok Bot' },
      desc: { en: 'Dedicated x.ai Grok Bot channel over /mcp', zh: '通过 /mcp 专渠接入的 Grok Bot', ru: 'Выделенный канал Grok Bot через /mcp', es: 'Canal dedicado de Grok Bot vía /mcp' },
    },
    remote_mcp: {
      name: { en: 'Remote MCP', zh: '远程 MCP', ru: 'Remote MCP', es: 'MCP remoto' },
      desc: { en: 'Hosted Streamable HTTP /mcp endpoint', zh: 'Claude / Codex / Cursor 直连 /mcp', ru: 'Удалённый HTTP эндпоинт /mcp', es: 'Endpoint HTTP /mcp alojado' },
    },
    local_mcp: {
      name: { en: 'Local MCP', zh: '本地 MCP (stdio)', ru: 'Local MCP (stdio)', es: 'MCP local (stdio)' },
      desc: { en: '@dota2ai/mcp stdio server', zh: '本地运行 dota2ai-mcp 进程', ru: 'Локальный stdio-сервер MCP', es: 'Servidor stdio @dota2ai/mcp' },
    },
    cli: {
      name: { en: 'CLI', zh: '命令行 CLI', ru: 'CLI', es: 'CLI' },
      desc: { en: 'Terminal dota2ai commands', zh: '终端 dota2ai 命令调用', ru: 'Команды терминала dota2ai', es: 'Comandos de terminal dota2ai' },
    },
    http_api: {
      name: { en: 'HTTP API', zh: '直接 HTTP API', ru: 'HTTP API', es: 'API HTTP' },
      desc: { en: 'Direct scripts, curl & third-party bots', zh: '脚本 / curl / 外部机器人直接调用', ru: 'Скрипты, curl и сторонние боты', es: 'Scripts directos, curl y bots' },
    },
  } as Record<UsageChannel, { name: Bi; desc: Bi }>,
  pages: {
    home: { en: 'Home (/)', zh: '首页 (/)', ru: 'Главная', es: 'Inicio' },
    match: { en: 'Match Review (/r/:id)', zh: '对局复盘 (/r/:id)', ru: 'Разбор (/r/:id)', es: 'Análisis (/r/:id)' },
    player: { en: 'Player Hub (/p/:id)', zh: '玩家主页 (/p/:id)', ru: 'Игрок (/p/:id)', es: 'Jugador (/p/:id)' },
    patch: { en: 'Patch Advisor (/patch)', zh: '版本顾问 (/patch)', ru: 'Патч (/patch)', es: 'Parche (/patch)' },
    pve: { en: 'Midway (/pve)', zh: '迷乱奇境 (/pve)', ru: 'PvE-событие (/pve)', es: 'Evento PvE (/pve)' },
    developers: { en: 'Developers (/developers)', zh: '接入指南 (/developers)', ru: 'Разработчикам', es: 'Desarrolladores' },
    community: { en: 'Community (/community)', zh: '讨论区 (/community)', ru: 'Сообщество', es: 'Comunidad' },
    stats: { en: 'Monitor (/stats)', zh: '监控看板 (/stats)', ru: 'Статистика', es: 'Monitor' },
    other: { en: 'Other', zh: '其他页面', ru: 'Прочее', es: 'Otros' },
  } as Record<string, Bi>,
  funnel: {
    match_opened: { en: 'Opened', zh: '打开对局', ru: 'Открыто', es: 'Abiertos' },
    review_requested: { en: 'Requested', zh: '发起复盘', ru: 'Запрошено', es: 'Pedidos' },
    review_refused: { en: 'Turned away', zh: '被拒绝', ru: 'Отказано', es: 'Rechazados' },
    review_ready: { en: 'Ready', zh: '复盘完成', ru: 'Готово', es: 'Listos' },
    chat_asked: { en: 'Asked Chat', zh: '追问教练', ru: 'Вопросы', es: 'Preguntas' },
    report_shared: { en: 'Shared', zh: '分享战报', ru: 'Поделились', es: 'Compartidos' },
    return_visit: { en: 'Came back', zh: '改天回来', ru: 'Вернулись', es: 'Volvieron' },
  },
} as const;

const FUNNEL_STEPS: FunnelStep[] = ['match_opened', 'review_requested', 'review_refused', 'review_ready', 'chat_asked', 'report_shared', 'return_visit'];

const fmtNum = (n: number) => (Number.isFinite(n) ? n.toLocaleString('en-US') : '—');

type TrendMetric = 'dau' | 'uses' | 'visits';

const TrendChart: React.FC<{
  daily: DailyStatsPoint[];
  metric: TrendMetric;
  L: (b: Bi) => string;
}> = ({ daily, metric, L }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const activeIdx = Math.min(hoverIdx ?? picked ?? daily.length - 1, daily.length - 1);
  const selectDay = (index: number) => {
    setHoverIdx(null);
    setPicked(index);
  };
  const activeDay = daily[activeIdx] ?? null;

  const frame = React.useRef<HTMLDivElement>(null);
  const [W, setWidth] = useState(760);
  useEffect(() => {
    if (!frame.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(Math.round(entry.contentRect.width));
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);
  const H = W < 440 ? 176 : 222;
  const padL = 48;
  const padR = 20;
  const padT = 16;
  const padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const maxVal = useMemo(() => {
    let m = 0;
    for (const d of daily) {
      const v = metric === 'dau' ? d.dau : metric === 'visits' ? d.visits : d.uses;
      if (Number.isFinite(v) && v > m) m = v;
    }
    return Math.max(4, Math.ceil(m * 1.15));
  }, [daily, metric]);

  const stepX = daily.length > 0 ? plotW / daily.length : plotW;
  const barW = Math.min(40, stepX * 0.7);
  const yOf = (v: number) => padT + plotH - (v / maxVal) * plotH;

  // A missing day breaks the line and its fill. A measured zero still has a point.
  const segments: { x: number; y: number }[][] = [];
  if (metric === 'dau') {
    daily.forEach((day, i) => {
      if (!Number.isFinite(day.dau)) return;
      if (!Number.isFinite(daily[i - 1]?.dau)) segments.push([]);
      const x = padL + (i + 0.5) * stepX;
      segments[segments.length - 1].push({ x, y: yOf(day.dau) });
    });
  }
  const paths = segments.map(points => {
    const line = 'M' + points.map(({ x, y }) => `${x},${y}`).join(' L');
    const area = `${line} V${padT + plotH} H${points[0].x} Z`;
    return { line, area };
  });

  const labels = Math.min(daily.length, Math.max(2, Math.floor(plotW / 58)));
  const ticks = new Set(Array.from({ length: labels }, (_, i) => Math.round(i * (daily.length - 1) / Math.max(1, labels - 1))));
  if (!daily.length) return <p className="st-empty">{L(T.noDays)}</p>;

  return (
    <>
      {activeDay && (
        <div className="st-chart-readout" aria-live="polite">
          <div className="st-chart-date">
            <button type="button" onClick={() => selectDay(activeIdx - 1)} disabled={activeIdx === 0} aria-label={L(T.prev)}>‹</button>
            <strong>{activeDay.day}</strong>
            <button type="button" onClick={() => selectDay(activeIdx + 1)} disabled={activeIdx === daily.length - 1} aria-label={L(T.next)}>›</button>
          </div>
          <span>{L(T.metricDau)}: <strong>{fmtNum(activeDay.dau)}</strong></span>
          <span>{L(T.metricVisits)}: <strong>{fmtNum(activeDay.visits)}</strong></span>
          <span>{L(T.kpiUses)}: <strong>{fmtNum(activeDay.uses)}</strong></span>
          <span>{L(T.kpiReviews)}: <strong>{fmtNum(activeDay.reviews)}</strong></span>
          <span>{L(T.kpiChats)}: <strong>{fmtNum(activeDay.chats)}</strong></span>
        </div>
      )}

      <div ref={frame} className="st-chart-svg-wrap">
        <svg
          className="st-chart-svg"
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label={L(T.trendTitle)}
          onMouseLeave={() => setHoverIdx(null)}
        >
          <g className="st-chart-grid">
            {[0, 0.25, 0.5, 0.75, 1].map((t) => {
              const y = padT + plotH * (1 - t);
              const val = Math.round(maxVal * t);
              return (
                <g key={t}>
                  <line x1={padL} x2={W - padR} y1={y} y2={y} />
                  <text className="st-chart-axis" x={padL - 6} y={y + 3} textAnchor="end">{val > 99999 ? new Intl.NumberFormat('en', { notation: 'compact' }).format(val) : val}</text>
                </g>
              );
            })}
          </g>

          {metric === 'dau' && (
            <>
              <path d={paths.map(p => p.area).join(' ')} fill="rgba(228, 181, 92, 0.16)" />
              <path d={paths.map(p => p.line).join(' ')} fill="none" stroke="var(--gold)" strokeWidth="2.2" strokeLinejoin="round" />
              {daily.map((d, i) => {
                if (!Number.isFinite(d.dau)) return null;
                const cx = padL + i * stepX + stepX / 2;
                const cy = yOf(d.dau);
                return (
                  <circle
                    key={d.day}
                    cx={cx}
                    cy={cy}
                    r={i === activeIdx ? 4.5 : 2.6}
                    fill={i === activeIdx ? 'var(--text)' : 'var(--gold)'}
                    stroke="var(--panel)"
                    strokeWidth="1.2"
                  />
                );
              })}
            </>
          )}

          {metric === 'visits' && daily.map((d, i) => {
            if (!Number.isFinite(d.visits)) return null;
            const x = padL + i * stepX + (stepX - barW) / 2;
            const y = yOf(d.visits);
            const h = Math.max(0, padT + plotH - y);
            return (
              <rect
                key={d.day}
                x={x}
                y={y}
                width={barW}
                height={h}
                rx="3"
                fill={i === activeIdx ? 'var(--brand-text)' : 'var(--gold)'}
                opacity={i === activeIdx ? 1 : 0.85}
              />
            );
          })}

          {metric === 'uses' && daily.map((d, i) => {
            const x = padL + i * stepX + (stepX - barW) / 2;
            let acc = 0;
            return (
              <g key={d.day}>
                {CHANNEL_ORDER.map((ch) => {
                  const v = d.by_channel?.[ch]?.uses;
                  if (!Number.isFinite(v) || v <= 0) return null;
                  const yTop = yOf(acc + v);
                  const yBot = yOf(acc);
                  acc += v;
                  return (
                    <rect
                      key={ch}
                      x={x}
                      y={yTop}
                      width={barW}
                      height={Math.max(1, yBot - yTop)}
                      fill={CHANNEL_COLOR[ch]}
                      opacity={i === activeIdx ? 1 : 0.88}
                    />
                  );
                })}
              </g>
            );
          })}

          {daily.map((d, i) => {
            const showLabel = ticks.has(i);
            const x = padL + i * stepX;
            return (
              <g key={`hit-${d.day}`}>
                {showLabel && (
                  <text className="st-chart-axis" x={x + stepX / 2} y={H - 8} textAnchor="middle">
                    {d.day.slice(5)}
                  </text>
                )}
                {i === activeIdx && (
                  <rect x={x + (stepX - Math.min(56, stepX)) / 2} y={padT} width={Math.min(56, stepX)}
                    height={plotH} fill="var(--brand-text)" opacity="0.07" />
                )}
                <rect
                  className="st-chart-hit"
                  x={x}
                  y={padT}
                  width={stepX}
                  height={plotH}
                  onMouseEnter={() => setHoverIdx(i)}
                  onClick={() => selectDay(i)}
                />
              </g>
            );
          })}
        </svg>
        {daily.length > 1 && (
          <input type="range" className="st-chart-range" min={0} max={daily.length - 1} step={1}
            value={activeIdx} aria-valuetext={activeDay?.day} aria-label={L(T.day)}
            onChange={event => selectDay(event.target.valueAsNumber)} />
        )}
      </div>

      {metric === 'uses' && (
        <div className="st-legend">
          {CHANNEL_ORDER.map((ch) => (
            <span key={ch} className="st-legend-item">
              <span className="st-swatch" style={{ background: CHANNEL_COLOR[ch] }} />
              <span>{L(T.channels[ch].name)}</span>
            </span>
          ))}
        </div>
      )}
    </>
  );
};

export const StatsPage: React.FC = () => {
  const { L } = useLang();
  const [days, setDays] = useState<StatsWindowDays>(30);
  const [metric, setMetric] = useState<TrendMetric>('uses');
  const [data, setData] = useState<UsageStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    const signal = ac.signal;
    setLoading(true);
    setError(false);
    setData(null);
    fetchUsageStats(days, signal)
      .then((res) => { if (!signal.aborted) setData(res); })
      .catch(() => {
        if (!signal.aborted) setError(true);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => ac.abort();
  }, [days, refresh]);

  const sortedPages = useMemo(() => {
    if (!data) return [];
    // A page no day of the window counted (null) is left out: not known is not "no views".
    const measured = Object.entries(data.pages)
      .filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]))
      .sort((a, b) => b[1] - a[1]);
    const visited = measured.filter(([, count]) => count > 0);
    return visited.length ? visited : measured;
  }, [data]);

  const sortedSources = useMemo(() => {
    if (!data) return [];
    return Object.entries(data.sources).filter(([, n]) => Number.isFinite(n)).sort((a, b) => b[1] - a[1]);
  }, [data]);

  const maxPage = Math.max(1, ...sortedPages.map(([, v]) => v));
  const maxSource = Math.max(1, ...sortedSources.map(([, v]) => v));

  return (
    <Shell wide>
      <div className="st-dash">
        <header className="st-dash-head">
          <div className="st-dash-head-copy">
            <h1>{L(T.title)}</h1>
            {data?.generated_at && Number.isFinite(Date.parse(data.generated_at)) && (
              <time dateTime={data.generated_at}>{L(T.updated)} {new Date(data.generated_at).toISOString().slice(0, 16).replace('T', ' ')} UTC</time>
            )}
          </div>
          <div className="st-dash-controls">
            <div className="st-win-group" role="group" aria-label={L(T.window)}>
              {WINDOWS.map((w) => (
                <button
                  key={w}
                  type="button"
                  className={days === w ? 'is-on' : ''}
                  aria-pressed={days === w}
                  onClick={() => setDays(w)}
                >
                  {w}D
                </button>
              ))}
            </div>
            <button
              type="button"
              className="st-refresh-btn"
              disabled={loading}
              onClick={() => setRefresh((n) => n + 1)}
            >
              {L(T.refresh)}
            </button>
          </div>
        </header>

        {loading && !data && <div className="st-panel"><div className="st-empty" role="status">{L(T.loading)}</div></div>}
        {error && !data && (
          <div className="st-panel">
            <div className="st-empty" role="alert">
              <p>{L(T.loadFailed)}</p>
              <button type="button" className="st-refresh-btn" onClick={() => setRefresh(n => n + 1)}>{L(T.retry)}</button>
            </div>
          </div>
        )}

        {data && (
          <>
            <section className="st-kpi-grid" aria-label={L(T.title)}>
              <article className="st-kpi-card">
                <span className="st-kpi-label">{L(T.kpiTodayDau)}</span>
                <strong className="st-kpi-value is-gold">{fmtNum(data.summary.today_dau)}</strong>
                <span className="st-kpi-sub">{L(T.kpiWauSub).replace('{n}', fmtNum(data.summary.wau_7d))}</span>
              </article>
              <article className="st-kpi-card">
                <span className="st-kpi-label">{L(T.kpiUnique).replace('{d}', String(data.window_days))}</span>
                <strong className="st-kpi-value">{fmtNum(data.summary.window_unique_users)}</strong>
                <span className="st-kpi-sub">{L(T.kpiDeduplicated)}</span>
              </article>
              <article className="st-kpi-card">
                <span className="st-kpi-label">{L(T.kpiVisits)}</span>
                <strong className="st-kpi-value">{fmtNum(data.summary.window_visits)}</strong>
                <span className="st-kpi-sub">{L(T.kpiTodaySub).replace('{n}', fmtNum(data.summary.today_visits))}</span>
              </article>
              <article className="st-kpi-card">
                <span className="st-kpi-label">{L(T.kpiUses)}</span>
                <strong className="st-kpi-value is-radiant">{fmtNum(data.summary.window_uses)}</strong>
                <span className="st-kpi-sub">{L(T.kpiTodaySub).replace('{n}', fmtNum(data.summary.today_uses))}</span>
              </article>
              <article className="st-kpi-card">
                <span className="st-kpi-label">{L(T.kpiReviews)}</span>
                <strong className="st-kpi-value">{fmtNum(data.summary.window_reviews)}</strong>
                <span className="st-kpi-sub">{L(T.kpiParsesSub).replace('{n}', fmtNum(data.summary.window_parses))}</span>
              </article>
              <article className="st-kpi-card">
                <span className="st-kpi-label">{L(T.kpiChats)}</span>
                <strong className="st-kpi-value">{fmtNum(data.summary.window_chats)}</strong>
                <span className="st-kpi-sub">{L(T.kpiChatsSub)}</span>
              </article>
            </section>

            <section className="st-panel" aria-labelledby="st-trend-h">
              <div className="st-panel-head">
                <h2 id="st-trend-h">{L(T.trendTitle)}</h2>
                <div className="st-win-group" role="group" aria-label={L(T.trendTitle)}>
                  {([
                    ['uses', T.metricUses],
                    ['dau', T.metricDau],
                    ['visits', T.metricVisits],
                  ] as const).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={metric === key ? 'is-on' : ''}
                      aria-pressed={metric === key}
                      onClick={() => setMetric(key)}
                    >
                      {L(label)}
                    </button>
                  ))}
                </div>
              </div>
              <TrendChart daily={data.daily} metric={metric} L={L} />
            </section>

            <section className="st-panel" aria-labelledby="st-channels-h">
              <div className="st-panel-head">
                <h2 id="st-channels-h">{L(T.channelsTitle)}</h2>
                <span className="st-panel-meta">
                  {data.tracking_since ? L(T.trackingSince).replace('{day}', data.tracking_since) : `${data.window_days}d`}
                </span>
              </div>
              <div className="st-table-wrap" role="region" aria-label={L(T.channelsTitle)} tabIndex={0}>
                <table className="st-table">
                  <thead>
                    <tr>
                      <th>{L(T.colChannel)}</th>
                      <th className="is-num">{L(T.colTodayDau)}</th>
                      <th className="is-num">{L(T.colUsers)}</th>
                      <th className="is-num">{L(T.colVisits)}</th>
                      <th className="is-num">{L(T.colTodayUses)}</th>
                      <th className="is-num">{L(T.colTotalUses)}</th>
                      <th className="is-num">{L(T.colShare)}</th>
                      <th>{L(T.colActions)}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.channels.map((row) => {
                      const meta = T.channels[row.channel];
                      const color = CHANNEL_COLOR[row.channel];
                      return (
                        <tr key={row.channel}>
                          <td>
                            <div className="st-ch-cell">
                              <span className="st-swatch" style={{ background: color }} />
                              <div>
                                <span className="st-ch-name">{L(meta.name)}</span>
                                <span className="st-ch-desc">{L(meta.desc)}</span>
                              </div>
                            </div>
                          </td>
                          <td className="is-num">{fmtNum(row.today_dau)}</td>
                          <td className="is-num">{fmtNum(row.window_users)}</td>
                          <td className="is-num">{fmtNum(row.window_visits)}</td>
                          <td className="is-num">{fmtNum(row.today_uses)}</td>
                          <td className="is-num"><strong>{fmtNum(row.window_uses)}</strong></td>
                          <td className="is-num">
                            <div className="st-share-cell">
                              {Number.isFinite(row.share_pct) ? (
                                <>
                                  <div className="st-bar-track" aria-hidden="true">
                                    <div className="st-bar-fill" style={{ width: `${Math.min(100, row.share_pct)}%`, background: color }} />
                                  </div>
                                  <span>{row.share_pct.toFixed(1)}%</span>
                                </>
                              ) : '—'}
                            </div>
                          </td>
                          <td>
                            <div className="st-actions-mini">
                              {(['reviews', 'chats', 'parses', 'lookups'] as const).map((key, index) => (
                                <span key={key} title={L(T.colActions).split(' / ')[index]}>{fmtNum(row.actions?.[key])}</span>
                              ))}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            <div className="st-two-col">
              <section className="st-panel" aria-labelledby="st-pages-h">
                <div className="st-panel-head">
                  <h2 id="st-pages-h">{L(T.pagesTitle)}</h2>
                </div>
                <div className="st-rank-list">
                  {!sortedPages.length && <span className="st-panel-meta">{L(T.noPages)}</span>}
                  {sortedPages.map(([pageKey, count]) => (
                    <div key={pageKey} className="st-rank-row">
                      <span className="st-rank-label">{L(T.pages[pageKey] ?? T.pages.other)}</span>
                      <div className="st-rank-track" aria-hidden="true">
                        <div className="st-rank-fill" style={{ width: `${count > 0 ? Math.max(3, (count / maxPage) * 100) : 0}%` }} />
                      </div>
                      <span className="st-rank-val">{fmtNum(count)}</span>
                    </div>
                  ))}
                </div>
                <div className="st-funnel-grid">
                  {FUNNEL_STEPS.map((key) => {
                    const times = data.funnel[key];
                    // A step this server does not count, or no day of the window counted, is left out: not shown as zero.
                    if (typeof times !== 'number') return null;
                    const browsers = data.funnel_users?.counts?.[key];
                    const known = typeof browsers === 'number';
                    return (
                      <div key={key} className="st-funnel-step" data-step={key}>
                        <span>{L(T.funnel[key])}</span>
                        <strong>{fmtNum(known ? browsers : times)}</strong>
                        {known && <small>{L(T.funnelTimes).replace('{n}', fmtNum(times))}</small>}
                      </div>
                    );
                  })}
                </div>
                <p className="st-funnel-note">
                  {data.funnel_users?.since
                    ? L(T.funnelBrowsers).replace('{day}', data.funnel_users.since)
                    : L(T.funnelTimesOnly)}
                </p>
              </section>

              <section className="st-panel" aria-labelledby="st-sources-h">
                <div className="st-panel-head">
                  <h2 id="st-sources-h">{L(T.sourcesTitle)}</h2>
                  <span className={`st-storage-pill${data.storage !== 'memory' ? ' is-durable' : ''}`}>
                    {data.storage === 'gcs' ? L(T.storageGcs) : data.storage === 'file' ? L(T.storageFile) : L(T.storageMemory)}
                  </span>
                </div>
                {sortedSources.length === 0 ? (
                  <p className="st-panel-meta" style={{ margin: 0 }}>{L(T.noSources)}</p>
                ) : (
                  <div className="st-rank-list">
                    {sortedSources.map(([src, count]) => (
                      <div key={src} className="st-rank-row">
                        <span className="st-rank-label">{src}</span>
                        <div className="st-rank-track" aria-hidden="true">
                          <div className="st-rank-fill" style={{ width: `${count > 0 ? Math.max(4, (count / maxSource) * 100) : 0}%` }} />
                        </div>
                        <span className="st-rank-val">{fmtNum(count)}</span>
                      </div>
                    ))}
                  </div>
                )}
                <ul className="st-notes">
                  <li>{L(T.note1)}</li>
                  <li>{L(T.note2)}</li>
                  <li>{L(T.note3)}</li>
                </ul>
              </section>
            </div>
          </>
        )}
      </div>
    </Shell>
  );
};
