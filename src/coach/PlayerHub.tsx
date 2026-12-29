import { InkScene } from './InkScene';
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { getStaticHero } from '../../packages/review-engine/src/staticHeroes.js';
import { heroPortraitUrl } from '../agent/dotaAssets';
import { useReviewIntent } from './reviewIntent';
import { usePlayerHistory } from './usePlayerHistory';
import type { PlayerTrendsMetrics } from './api';
import { reviewedMatches } from './accountInput';
import { computeRankedStreak, effectiveMatchType, formatRankedStreak, matchTypeBadge } from './matchModeUi';
import { PlayerCoachPanel } from './PlayerCoachPanel';
import { Shell } from './Shell';
import { hasDisplayableTrendMetrics, trendCardsFor } from './trendDisplay';
import type { Bi, RecentMatch } from './types';
import { SafeImg, clock, useLang } from './ui';
import { formatRankTier } from '../user/rankTier';
import { MAX_LINKED_ACCOUNTS } from '../user/types';
import {
  bindAccount,
  isMyAccount,
  markAccountSeen,
  removeAccount,
  seenUntilForAccount,
  switchPrimaryAccount,
  useUserState,
} from '../user/userStore';

const UI = {
  accountInvalid: { en: 'That is not a friend code. In Dota 2 or Steam, open your profile: the friend code is the number under your name.', zh: '这不是好友码。在 Dota 2 或 Steam 里打开你的个人资料，名字下面那串数字就是好友码。', ru: 'Это не код друга. Откройте профиль в Dota 2 или Steam — число под ником и есть код друга.', es: 'Eso no es un código de amigo. Abre tu perfil en Dota 2 o Steam: el código de amigo es el número debajo de tu nombre.' },
  recentTitle: { en: 'Your recent games', zh: '你最近的比赛', ru: 'Ваши недавние игры', es: 'Tus partidas recientes' },
  recentSub: { en: 'Pick a game — the review opens on your hero.', zh: '选一场，复盘会直接打开你的英雄。', ru: 'Выберите игру — разбор откроется сразу для вашего героя.', es: 'Elige una partida — el análisis se abrirá en tu héroe.' },
  history: { en: 'Recent matches', zh: '最近对局', ru: 'Последние матчи', es: 'Partidas recientes' },
  profile: { en: 'Player profile', zh: '玩家档案', ru: 'Профиль игрока', es: 'Perfil de jugador' },
  choose: {
    en: 'Open a game to review it. If the player’s slot is missing, choose the hero.',
    zh: '点开比赛进入复盘。没有玩家位置记录时，先选择英雄。',
    ru: 'Откройте матч для разбора. Если слот игрока неизвестен, выберите героя.',
    es: 'Abre una partida para analizarla. Si se desconoce la posición del jugador, elige un héroe.',
  },
  expand: { en: 'Show all {n} games', zh: '查看全部 {n} 场', ru: 'Показать все матчи ({n})', es: 'Ver las {n} partidas' },
  reset: { en: 'Clear filters', zh: '清除筛选', ru: 'Сбросить фильтры', es: 'Borrar filtros' },
  coach: { en: 'Review several games ↓', zh: '跨场复盘 ↓', ru: 'Разбор нескольких матчей ↓', es: 'Análisis de varias partidas ↓' },
  statGames: { en: 'Matches', zh: '最近场次', ru: 'Матчи', es: 'Partidas' },
  statRecord: { en: 'Win rate', zh: '近期胜率', ru: 'Винрейт', es: 'Tasa de victoria' },
  statWl: { en: '{w}W – {l}L', zh: '{w}胜 – {l}负', ru: '{w}В – {l}П', es: '{w}V – {l}D' },
  statKda: { en: 'Avg KDA', zh: '场均 KDA', ru: 'Средний KDA', es: 'KDA medio' },
  trendsTitle: { en: 'Recent habits snapshot', zh: '近期习惯快照', ru: 'Срез игровых привычек', es: 'Resumen de hábitos recientes' },
  trendsBasedOn: { en: 'Based on {n} parsed replays', zh: '基于已解析的 {n} 场录像', ru: 'На основе {n} разобранных реплеев', es: 'Basado en {n} repeticiones analizadas' },
  trendsSmallSample: { en: 'Parse 3+ recent matches for stable multi-game patterns.', zh: '再复盘至 3 场以上，跨场趋势会更稳定。', ru: 'Разберите 3+ недавних матча для стабильных трендов.', es: 'Analiza 3 o más partidas recientes para obtener tendencias estables.' },
  trendsDirHigher: { en: '↑ Higher is better', zh: '↑ 越高越好', ru: '↑ Выше — лучше', es: '↑ Cuanto más alto, mejor' },
  trendsDirLower: { en: '↓ Lower is better', zh: '↓ 越低越好', ru: '↓ Ниже — лучше', es: '↓ Cuanto más bajo, mejor' },
  trendsRoleLabel: { en: 'Filter habits by role', zh: '按位置筛选习惯', ru: 'Фильтр привычек по роли', es: 'Filtrar hábitos por rol' },
  trendsRoleAll: { en: 'All', zh: '全部', ru: 'Все', es: 'Todos' },
  trendsRoleCore: { en: 'Core ({n})', zh: '核心 ({n})', ru: 'Кор ({n})', es: 'Core ({n})' },
  trendsRoleSupport: { en: 'Support ({n})', zh: '辅助 ({n})', ru: 'Саппорт ({n})', es: 'Soporte ({n})' },
  trendsRoleEmpty: {
    en: 'No displayable habit metrics in cached replays for this role yet.',
    zh: '该位置已缓存的录像里暂时没有可展示的习惯指标。',
    ru: 'В сохранённых реплеях для этой роли пока нет метрик привычек.',
    es: 'Aún no hay métricas de hábitos disponibles en las repeticiones en caché para este rol.',
  },
  recentEmpty: {
    en: 'No public games for this account. If it is yours, turn on “Expose Public Match Data” in Dota 2’s settings, play a game, then come back.',
    zh: '这个账号没有公开的比赛。如果是你的账号，请在 Dota 2 设置里打开「公开比赛数据」（Expose Public Match Data），打完一局再回来。',
    ru: 'У этого аккаунта нет открытых матчей. Если это ваш аккаунт, включите «Общедоступная история матчей» в настройках Dota 2, сыграйте игру и вернитесь.',
    es: 'No hay partidas públicas para esta cuenta. Si es tuya, activa «Exponer datos públicos de partidas» en los ajustes de Dota 2, juega una partida y vuelve.',
  },
  recentFilterAll: { en: 'All', zh: '全部', ru: 'Все', es: 'Todas' },
  recentFilterUnreviewed: { en: 'Unreviewed', zh: '未复盘', ru: 'Без разбора', es: 'Sin analizar' },
  recentFilterRanked: { en: 'Ranked', zh: '天梯', ru: 'Рейтинг', es: 'Clasificatorias' },
  recentFilterUnranked: { en: 'Unranked', zh: '普通', ru: 'Обычный', es: 'Normal' },
  recentFilterTurbo: { en: 'Turbo', zh: '加速', ru: 'Турбо', es: 'Turbo' },
  recentFilterPve: { en: 'Bot / PVE', zh: '人机·PVE', ru: 'Боты / PVE', es: 'Bots / PVE' },
  recentFilterCustom: { en: 'Custom', zh: '娱乐', ru: 'Кастомный', es: 'Personalizada' },
  statRankedStreak: { en: 'Ranked streak', zh: '天梯连胜/连败', ru: 'Серия в рейтинге', es: 'Racha clasificatoria' },
  statRankedStreakSub: { en: 'Ranked PvP only (excludes Turbo & PVE)', zh: '仅统计天梯对局（不含加速与人机）', ru: 'Только рейтинг (без Турбо и PVE)', es: 'Solo clasificatoria (excluye Turbo y PVE)' },
  recentLimited: { en: 'OpenDota is unavailable right now, so this list comes from Steam: results, K/D/A and game length are not shown. Open a game to review it.', zh: 'OpenDota 暂时不可用，这份列表来自 Steam：暂不显示胜负、KDA 和比赛时长。点开任意一场即可复盘。', ru: 'OpenDota сейчас недоступна, список получен из Steam: исход, KDA и длительность не показаны. Откройте любой матч для разбора.', es: 'OpenDota no está disponible ahora mismo, así que esta lista viene de Steam: no se muestran resultados, K/D/A ni duración. Abre cualquier partida para analizarla.' },
  recentFilterEmpty: { en: 'No recent games match this filter.', zh: '当前筛选条件下没有比赛。', ru: 'Нет матчей, подходящих под фильтр.', es: 'Ninguna partida reciente coincide con este filtro.' },
  notMe: { en: 'Not you? Forget this account', zh: '不是你？忘掉这个账号', ru: 'Не вы? Забыть аккаунт', es: '¿No eres tú? Olvidar esta cuenta' },
  myPrimaryTag: { en: 'My account', zh: '我的主账号', ru: 'Мой аккаунт', es: 'Mi cuenta' },
  myAltTag: { en: 'My linked account', zh: '我的小号', ru: 'Мой доп. аккаунт', es: 'Mi cuenta vinculada' },
  publicViewTag: { en: 'Public profile', zh: '公开查看', ru: 'Публичный профиль', es: 'Perfil público' },
  setAsMine: { en: 'This is me — set as my account', zh: '这是我，设为我的账号', ru: 'Это я — сделать моим', es: 'Soy yo — establecer como mi cuenta' },
  addAsAlt: { en: 'Add to my accounts', zh: '添加为我的账号', ru: 'Добавить в мои аккаунты', es: 'Añadir a mis cuentas' },
  makePrimary: { en: 'Set as primary', zh: '设为主账号', ru: 'Сделать основным', es: 'Marcar como principal' },
  removeAccount: { en: 'Remove account', zh: '移除此账号', ru: 'Удалить аккаунт', es: 'Quitar cuenta' },
  accountLimitHint: { en: 'Up to {max} linked accounts reached', zh: '已达最多 {max} 个关联账号上限', ru: 'Достигнут лимит: {max} аккаунтов', es: 'Límite de {max} cuentas vinculadas alcanzado' },
  reviewedTag: { en: 'Reviewed', zh: '已复盘', ru: 'Разобрано', es: 'Analizada' },
  newTag: { en: 'New', zh: '新', ru: 'Новое', es: 'Nueva' },
  win: { en: 'Win', zh: '胜', ru: 'Победа', es: 'Victoria' },
  loss: { en: 'Loss', zh: '负', ru: 'Поражение', es: 'Derrota' },
  ranked: { en: 'Ranked', zh: '天梯', ru: 'Рейтинг', es: 'Clasificatoria' },
  loading: { en: 'Reading the match…', zh: '正在读取比赛…', ru: 'Загрузка матча…', es: 'Leyendo la partida…' },
  invalidHistory: {
    en: 'The match list could not be read. Try again or open a match by ID.',
    zh: '没能读取这份比赛记录。可以重试，或回首页用比赛 ID 复盘。',
    ru: 'Не удалось прочитать список матчей. Повторите попытку или откройте матч по ID.',
    es: 'No pudimos leer la lista de partidas. Vuelve a intentarlo o abre una partida con su ID.',
  },
  upstream: { en: 'OpenDota did not answer in time. Try again in a moment.', zh: 'OpenDota 暂时没有响应，请稍后重试。', ru: 'OpenDota не ответила вовремя. Попробуйте чуть позже.', es: 'OpenDota no respondió a tiempo. Inténtalo de nuevo en un momento.' },
  rateLimited: { en: 'Slow down a little — too many requests from your network.', zh: '请求太频繁了，请稍等。', ru: 'Слишком много запросов с вашей сети — подождите немного.', es: 'Ve un poco más despacio — demasiadas solicitudes desde tu red.' },
  network: { en: 'Could not reach dota2.ai. Check your connection and try again.', zh: '连不上 dota2.ai，请检查网络后重试。', ru: 'Нет связи с dota2.ai. Проверьте подключение и повторите.', es: 'No se pudo conectar con dota2.ai. Revisa tu conexión e inténtalo de nuevo.' },
  retry: { en: 'Try again', zh: '重试', ru: 'Повторить', es: 'Reintentar' },
  newMatch: { en: 'Another match', zh: '换一场', ru: 'Другой матч', es: 'Otra partida' },
} satisfies Record<string, Bi>;

type RecentFilter = 'all' | 'unreviewed' | 'ranked' | 'unranked' | 'turbo' | 'pve' | 'custom';

const ErrorBlock: React.FC<{ text: string; onRetry?: () => void }> = ({ text, onRetry }) => {
  const { lang, L } = useLang();
  return (
    <div className="cx-error" role="alert">
      <h1>{L(UI.profile)}</h1>
      <p>{text}</p>
      <div className="cx-error-actions">
        {onRetry && <button type="button" onClick={onRetry}>{L(UI.retry)}</button>}
        <Link to={`/?lang=${lang}`}>{L(UI.newMatch)}</Link>
      </div>
    </div>
  );
};

const Skeleton: React.FC<{ label: string }> = ({ label }) => (
  <div className="cx-skeleton" role="status" aria-live="polite">
    <span className="cx-pulse" />
    <p>{label}</p>
  </div>
);

/** Keyed by account: opening another player starts with fresh filters and a fresh "seen" mark. */
export const CoachPlayerPage: React.FC = () => {
  const { accountId = '' } = useParams();
  return <PlayerPage key={accountId} accountId={accountId} />;
};

export const PlayerHub = CoachPlayerPage;

const PlayerPage: React.FC<{ accountId: string }> = ({ accountId }) => {
  const { lang, L } = useLang();
  const navigate = useNavigate();
  const { hash } = useLocation();
  const user = useUserState();
  const isOwner = isMyAccount(accountId, user);
  const isPrimary = user.primaryAccountId === accountId;
  const hasAnyBound = user.accounts.length > 0;
  const linkedMeta = user.accounts.find((a) => a.accountId === accountId) ?? null;
  const canAddMore = user.accounts.length < MAX_LINKED_ACCOUNTS;

  const [trendRole, setTrendRole] = useState<'all' | 'core' | 'support'>('all');
  const [bindNotice, setBindNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<RecentFilter>('all');
  const [heroFilter, setHeroFilter] = useState<number | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [seen] = useState(() => (isMyAccount(accountId) ? seenUntilForAccount(accountId) : null));
  const [reviewed] = useState(() => reviewedMatches());
  const valid = /^[1-9]\d{0,9}$/.test(accountId) && Number(accountId) <= 2 ** 32 - 1;

  const request = useReviewIntent('account',accountId);
  const { recent: data, profile, trends, error, retry } = usePlayerHistory(accountId, valid);
  useEffect(() => {
    if (!data || !isOwner) return;
    const starts = data.matches.flatMap((m) => typeof m.start_time === 'number' && Number.isFinite(m.start_time) ? [m.start_time] : []);
    if (starts.length) markAccountSeen(accountId, Math.max(...starts));
  }, [accountId, data, isOwner]);

  // A direct link back from a match can arrive before the player data does.
  useEffect(() => {
    if (data && hash === '#player-coach') document.getElementById('player-coach')?.scrollIntoView?.({ block: 'start' });
  }, [data, hash]);

  const topHeroes = useMemo(() => {
    if (!data) return [];
    const map = new Map<number, { hero: RecentMatch['hero']; count: number }>();
    for (const m of data.matches) {
      const prev = map.get(m.hero.id);
      map.set(m.hero.id, { hero: m.hero, count: (prev?.count ?? 0) + 1 });
    }
    return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 6);
  }, [data]);

  const modeCounts = useMemo(() => {
    const counts = { ranked: 0, unranked: 0, turbo: 0, pve: 0, custom: 0 };
    if (!data) return counts;
    for (const m of data.matches) {
      const mt = effectiveMatchType(m);
      if (mt in counts) counts[mt as keyof typeof counts] += 1;
    }
    return counts;
  }, [data]);

  const rankedStreak = useMemo(
    () => (data ? computeRankedStreak(data.matches) : null),
    [data],
  );

  const filtered = useMemo(() => (data?.matches ?? []).filter((m) => {
    if (filter === 'unreviewed' && reviewed.has(String(m.match_id))) return false;
    if (filter !== 'all' && filter !== 'unreviewed' && effectiveMatchType(m) !== filter) return false;
    return heroFilter == null || m.hero.id === heroFilter;
  }), [data, filter, heroFilter, reviewed]);

  const stats = useMemo(() => {
    if (!data || filtered.length === 0) return null;
    const decided = filtered.filter((m) => typeof m.won === 'boolean');
    const wins = decided.filter((m) => m.won === true).length;
    const losses = decided.length - wins;
    const winPct = decided.length > 0 ? Math.round((wins / decided.length) * 100) : null;
    const withKda = filtered.filter((m): m is RecentMatch & { kda: [number, number, number] } => Array.isArray(m.kda) && m.kda.length === 3 && m.kda.every(Number.isFinite));
    let kdaRatio: string | null = null;
    if (withKda.length > 0) {
      const sumK = withKda.reduce((s, m) => s + m.kda[0], 0);
      const sumD = withKda.reduce((s, m) => s + m.kda[1], 0);
      const sumA = withKda.reduce((s, m) => s + m.kda[2], 0);
      kdaRatio = ((sumK + sumA) / Math.max(1, sumD)).toFixed(2);
    }
    return { total: filtered.length, decided: decided.length, wins, losses, winPct, kdaRatio };
  }, [data, filtered]);

  if (!valid) return <Shell hideMyGames><ErrorBlock text={L(UI.accountInvalid)} /></Shell>;
  if (error) {
    const text = error.status === 429 ? L(UI.rateLimited) : error.code === 'network' ? L(UI.network)
      : error.code === 'invalid_history' ? L(UI.invalidHistory) : L(UI.upstream);
    return <Shell hideMyGames><ErrorBlock text={text} onRetry={retry} /></Shell>;
  }
  if (!data) return <Shell hideMyGames><Skeleton label={L(UI.loading)} /></Shell>;

  const visible = showAll ? filtered : filtered.slice(0, 8);
  const filtersOn = filter !== 'all' || heroFilter != null;
  const clearFilters = () => {
    setHeroFilter(null);
    setFilter('all');
    setShowAll(false);
  };

  const displayName = profile?.name ?? linkedMeta?.personaName ?? null;
  const avatarUrl = profile?.avatar ?? linkedMeta?.avatarUrl ?? null;
  const rankLabel = formatRankTier(profile?.rank_tier ?? linkedMeta?.rankTier, lang);

  const handleBindAccount = () => {
    setBindNotice(null);
    const res = bindAccount(accountId, { setPrimary: !hasAnyBound, profile });
    if (!res.ok) {
      if (res.reason === 'limit_reached') {
        setBindNotice(L(UI.accountLimitHint).replace('{max}', String(MAX_LINKED_ACCOUNTS)));
      }
      return;
    }
  };

  const handleRemoveAccount = () => {
    setBindNotice(null);
    const next = removeAccount(accountId);
    if (!next.primaryAccountId) navigate(`/?lang=${lang}`);
  };

  return (
    <Shell wide hideMyGames={isOwner}>
      <section className="cx-recent">
        <div className="cx-recent-head ink-mast">
          <div className="ink-mast-copy">
            <div className="pl-ident">
              {avatarUrl && <SafeImg src={avatarUrl} alt="" className="pl-avatar" />}
              <div>
                <h1 className="cx-h2">{displayName ?? L(UI.profile)}</h1>
                <p className="pl-meta-line">
                  <span className="pl-meta-id">#{accountId}</span>
                  <span className="pl-meta-sep" aria-hidden="true">·</span>
                  <span className={`pl-meta-owner ${isOwner ? 'is-mine' : 'is-public'}`}>
                    {L(isOwner ? (isPrimary ? UI.myPrimaryTag : UI.myAltTag) : UI.publicViewTag)}
                  </span>
                  {rankLabel && (
                    <>
                      <span className="pl-meta-sep" aria-hidden="true">·</span>
                      <span className="pl-meta-rank">{rankLabel}</span>
                    </>
                  )}
                </p>
                {data.matches.length > 0 && (
                  <p className="pl-sub-note">{L(data.matches.some((m) => m.slot == null) ? UI.choose : UI.recentSub)}</p>
                )}
              </div>
            </div>
            <div className="pl-head-actions ink-mast-actions">
              {data.matches.length > 0 && <a className="pl-coach-link" href="#player-coach">{L(UI.coach)}</a>}
              {isOwner ? (
                <>
                  {!isPrimary && (
                    <button type="button" className="cx-ghost" onClick={() => switchPrimaryAccount(accountId)}>
                      {L(UI.makePrimary)}
                    </button>
                  )}
                  <button type="button" className="cx-ghost" onClick={handleRemoveAccount}>
                    {L(user.accounts.length <= 1 ? UI.notMe : UI.removeAccount)}
                  </button>
                </>
              ) : canAddMore ? (
                <button type="button" className="pl-bind-btn" onClick={handleBindAccount}>
                  {L(hasAnyBound ? UI.addAsAlt : UI.setAsMine)}
                </button>
              ) : (
                <span className="pl-limit-note">{L(UI.accountLimitHint).replace('{max}', String(MAX_LINKED_ACCOUNTS))}</span>
              )}
            </div>
          </div>
          <InkScene subject="rift" />
        </div>
        {data.matches.length > 0 && (
          <PlayerCoachPanel key={request?.ticket ?? accountId} accountId={accountId} recentMatches={data.matches}
            recentSource={data.source} initialQuestion={request?.question} questionChoice={request?.choice}/>
        )}
        {bindNotice && <p className="cx-err" role="alert">{bindNotice}</p>}

        {stats && (stats.winPct != null || stats.kdaRatio != null) && (
          <div className="pl-stats" aria-label={L(UI.recentTitle)}>
            <div className="pl-stat">
              <span className="pl-stat-k">{L(UI.statGames)}</span>
              <b className="pl-stat-v">{stats.total}</b>
            </div>
            {stats.winPct != null && (
              <div className="pl-stat">
                <span className="pl-stat-k">{L(UI.statRecord)}</span>
                <div className="pl-stat-row">
                  <b className="pl-stat-v">{stats.winPct}%</b>
                  <small className="pl-stat-sub">
                    {L(UI.statWl).replace('{w}', String(stats.wins)).replace('{l}', String(stats.losses))}
                  </small>
                </div>
                <div className="pl-wr-bar" aria-hidden="true"><span style={{ width: `${stats.winPct}%` }} /></div>
              </div>
            )}
            {stats.kdaRatio != null && (
              <div className="pl-stat">
                <span className="pl-stat-k">{L(UI.statKda)}</span>
                <b className="pl-stat-v">{stats.kdaRatio}</b>
              </div>
            )}
            {rankedStreak && !filtersOn && (
              <div className={`pl-stat pl-stat--streak is-${rankedStreak.kind}`}>
                <span className="pl-stat-k">{L(UI.statRankedStreak)}</span>
                <b className="pl-stat-v pl-stat-v--streak">{formatRankedStreak(rankedStreak, lang)}</b>
                <small className="pl-stat-sub">{L(UI.statRankedStreakSub)}</small>
              </div>
            )}
          </div>
        )}

        <div className="pl-columns">
          <div className="pl-games">
            {data.matches.length === 0 ? (
              <div className="cx-recent-empty">
                <p>{L(UI.recentEmpty)}</p>
                <button type="button" className="cx-ghost" onClick={retry}>{L(UI.retry)}</button>
              </div>
            ) : (
              <>
                {data.source === 'steam_web_api' && <p className="cx-notice" role="status">{L(UI.recentLimited)}</p>}
                <div className="pl-list-head">
                  <h2 className="pl-sec-title" id="player-history">{L(UI.history)} <span aria-live="polite">{filtered.length}</span></h2>
                  {filtersOn && <button type="button" className="cx-linkbtn" onClick={clearFilters}>{L(UI.reset)}</button>}
                </div>
                <div className="cx-recent-controls">
                  <div className="cx-filter-bar" role="group" aria-label={L(UI.recentTitle)}>
                    {([
                      ['all', UI.recentFilterAll, true],
                      ['unreviewed', UI.recentFilterUnreviewed, true],
                      ['ranked', UI.recentFilterRanked, true],
                      ['unranked', UI.recentFilterUnranked, modeCounts.unranked > 0],
                      ['turbo', UI.recentFilterTurbo, modeCounts.turbo > 0],
                      ['pve', UI.recentFilterPve, modeCounts.pve > 0],
                      ['custom', UI.recentFilterCustom, modeCounts.custom > 0],
                    ] as const).filter(([, , show]) => show).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={`cx-filter-pill ${filter === id ? 'is-on' : ''}`}
                        aria-pressed={filter === id}
                        onClick={() => { setFilter(id); setShowAll(false); }}
                      >
                        {L(label)}
                      </button>
                    ))}
                  </div>
                  {topHeroes.length > 1 && (
                    <div className="cx-hero-filters" role="group" aria-label={lang === 'zh' ? '按英雄筛选' : lang === 'ru' ? 'Фильтр по герою' : lang === 'es' ? 'Filtrar por héroe' : 'Hero filter'}>
                      {topHeroes.map(({ hero, count }) => (
                        <button
                          key={hero.id}
                          type="button"
                          className={`cx-hero-chip ${heroFilter === hero.id ? 'is-on' : ''}`}
                          aria-pressed={heroFilter === hero.id}
                          data-count={count > 1 ? `×${count}` : undefined}
                          onClick={() => { setHeroFilter((cur) => (cur === hero.id ? null : hero.id)); setShowAll(false); }}
                        >
                          {hero.icon && <SafeImg src={hero.icon} alt="" />}
                          <span>{hero[lang] ?? hero.en}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {filtered.length === 0 ? (
                  <p className="cx-recent-empty">{L(UI.recentFilterEmpty)}</p>
                ) : (
                  <ul className="cx-recent-list">
                    {visible.map((m) => {
                      const badge = matchTypeBadge(m, lang);
                      const portrait = m.hero.icon || heroPortraitUrl(m.hero.slug ?? getStaticHero(m.hero.id)?.internalSlug);
                      return (
                        <li key={m.match_id}>
                          <Link
                            to={`/r/${m.match_id}?${m.slot != null ? `p=${m.slot}&` : ''}lang=${lang}`}
                            state={{ fromPlayer: accountId }}
                            className="cx-recent-row"
                          >
                            {portrait ? <SafeImg src={portrait} alt="" className="cx-recent-icon" /> : <span className="cx-recent-icon" />}
                            <span className="cx-recent-hero">
                              {m.hero[lang] ?? m.hero.en}
                              {badge && badge.kind !== 'ranked' && (
                                <span className={`cx-tag cx-tag--mode is-${badge.kind}`}>{badge.label}</span>
                              )}
                              {seen != null && isOwner && (m.start_time ?? 0) > seen && <span className="cx-tag cx-tag--new">{L(UI.newTag)}</span>}
                              {(isOwner || !hasAnyBound) && reviewed.has(String(m.match_id)) && <span className="cx-tag">{L(UI.reviewedTag)}</span>}
                            </span>
                            <span className={`cx-recent-result ${m.won ? 'is-win' : m.won === false ? 'is-loss' : ''}`}>
                              {m.won == null ? '—' : L(m.won ? UI.win : UI.loss)}
                            </span>
                            <span className="cx-recent-kda">{m.kda ? m.kda.join('/') : '—'}</span>
                            <span className="cx-recent-meta">
                              {[
                                m.mode ? L(m.mode) : null,
                                m.ranked ? L(UI.ranked) : null,
                                m.duration != null ? clock(m.duration) : null,
                                m.start_time ? new Date(m.start_time * 1000).toLocaleDateString(lang === 'zh' ? 'zh-CN' : lang === 'ru' ? 'ru-RU' : lang === 'es' ? 'es-ES' : 'en-US') : null,
                              ].filter(Boolean).join(' · ')}
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {visible.length < filtered.length && (
                  <button type="button" className="cx-ghost pl-show-all" onClick={() => setShowAll(true)}>
                    {L(UI.expand).replace('{n}', String(filtered.length))}
                  </button>
                )}
              </>
            )}
          </div>
          {trends && trends.games_parsed > 0 && (() => {
            const coreBucket = trends.by_role?.core ?? trends.by_role_group?.core ?? null;
            const supportBucket = trends.by_role?.support ?? trends.by_role_group?.support ?? null;
            const hasAnyDisplayable = hasDisplayableTrendMetrics(trends)
              || hasDisplayableTrendMetrics(coreBucket)
              || hasDisplayableTrendMetrics(supportBucket);
            if (!hasAnyDisplayable) return null;
            const coreGames = trends.role_counts?.core ?? coreBucket?.games_parsed ?? 0;
            const supportGames = trends.role_counts?.support ?? supportBucket?.games_parsed ?? 0;
            const hasBothRoles = coreGames > 0 && supportGames > 0;
            const hasRoleBuckets = Boolean((coreBucket?.games_parsed ?? 0) > 0 || (supportBucket?.games_parsed ?? 0) > 0);
            const effectiveRole: 'all' | 'core' | 'support' = trendRole === 'core' && !coreBucket
              ? 'all'
              : trendRole === 'support' && !supportBucket
                ? 'all'
                : trendRole;
            const scope: PlayerTrendsMetrics = effectiveRole === 'core' && coreBucket
              ? coreBucket
              : effectiveRole === 'support' && supportBucket
                ? supportBucket
                : trends;
            const hideRoleArrows = effectiveRole === 'all' && hasBothRoles;
            const cards = trendCardsFor(scope, lang, hideRoleArrows);
            return (
              <section className="pl-trends" aria-label={L(UI.trendsTitle)}>
                <div className="pl-trends-head">
                  <h2 className="pl-sec-title">{L(UI.trendsTitle)}</h2>
                  <div className="pl-trends-controls">
                    {hasRoleBuckets && (
                      <div className="cx-filter-bar pl-role-pills pl-trends-roles" role="group" aria-label={L(UI.trendsRoleLabel)}>
                        <button
                          type="button"
                          className={`pl-role-pill ${effectiveRole === 'all' ? 'is-on' : ''}`}
                          aria-pressed={effectiveRole === 'all'}
                          onClick={() => setTrendRole('all')}
                        >
                          {L(UI.trendsRoleAll)}
                        </button>
                        {coreBucket && coreBucket.games_parsed > 0 && (
                          <button
                            type="button"
                            className={`pl-role-pill ${effectiveRole === 'core' ? 'is-on' : ''}`}
                            aria-pressed={effectiveRole === 'core'}
                            onClick={() => setTrendRole('core')}
                          >
                            {L(UI.trendsRoleCore).replace('{n}', String(coreGames))}
                          </button>
                        )}
                        {supportBucket && supportBucket.games_parsed > 0 && (
                          <button
                            type="button"
                            className={`pl-role-pill ${effectiveRole === 'support' ? 'is-on' : ''}`}
                            aria-pressed={effectiveRole === 'support'}
                            onClick={() => setTrendRole('support')}
                          >
                            {L(UI.trendsRoleSupport).replace('{n}', String(supportGames))}
                          </button>
                        )}
                      </div>
                    )}
                    <span className="pl-trends-meta">{L(UI.trendsBasedOn).replace('{n}', String(scope.games_parsed))}</span>
                  </div>
                </div>
                {cards.length > 0 ? (
                  <div className="pl-trends-grid">
                    {cards.map((c) => (
                      <div key={c.k} className="pl-trend-item">
                        <span className="pl-stat-k">{c.k}</span>
                        <b className="pl-trend-v">{c.v}</b>
                        <div className="pl-trend-foot">
                          <small className="pl-stat-sub">{c.sub}</small>
                          {c.traj ? (
                            <small className={`pl-traj-badge is-${c.traj.direction}`} title={c.traj.title}>
                              {c.traj.label}
                            </small>
                          ) : c.dir ? (
                            <small className={`pl-trend-dir is-${c.dir}`}>
                              {L(c.dir === 'higher' ? UI.trendsDirHigher : UI.trendsDirLower)}
                            </small>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="cx-muted pl-trends-empty">{L(UI.trendsRoleEmpty)}</p>
                )}
                {cards.length > 0 && !scope.enough_sample && <p className="cx-muted">{L(UI.trendsSmallSample)}</p>}
              </section>
            );
          })()}
        </div>


      </section>
    </Shell>
  );
};
