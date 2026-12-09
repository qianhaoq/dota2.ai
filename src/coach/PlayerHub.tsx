import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  CoachApiError,
  fetchPlayerProfile,
  fetchPlayerTrends,
  fetchRecentMatches,
  type PlayerTrends,
  type PlayerTrendsMetrics,
  type TrendTrajectoryKey,
} from './api';
import { reviewedMatches } from './accountInput';
import { computeRankedStreak, effectiveMatchType, formatRankedStreak, matchTypeBadge } from './matchModeUi';
import { PlayerCoachPanel } from './PlayerCoachPanel';
import { Shell } from './Shell';
import {
  TREND_CARD_LABELS,
  formatTrajectoryBadge,
  hasDisplayableTrendMetrics,
  heldNote,
  perGame,
  sampleNote,
  type FormattedTrajectoryBadge,
} from './trendDisplay';
import type { Bi, RecentMatch, RecentMatches } from './types';
import { SafeImg, clock, useLang } from './ui';
import { formatRankTier } from '../user/rankTier';
import { MAX_LINKED_ACCOUNTS, type PlayerProfile } from '../user/types';
import {
  bindAccount,
  getUserState,
  isMyAccount,
  markAccountSeen,
  removeAccount,
  seenUntilForAccount,
  switchPrimaryAccount,
  updateAccountProfile,
  useUserState,
} from '../user/userStore';

const UI = {
  accountInvalid: { en: 'That is not a friend code. In Dota 2 or Steam, open your profile: the friend code is the number under your name.', zh: '这不是好友码。在 Dota 2 或 Steam 里打开你的个人资料，名字下面那串数字就是好友码。', ru: 'Это не код друга. Откройте профиль в Dota 2 или Steam — число под ником и есть код друга.', es: 'Eso no es un código de amigo. Abre tu perfil en Dota 2 o Steam: el código de amigo es el número debajo de tu nombre.' },
  recentTitle: { en: 'Your recent games', zh: '你最近的比赛', ru: 'Ваши недавние игры', es: 'Tus partidas recientes' },
  recentSub: { en: 'Pick a game — the review opens on your hero.', zh: '选一场，复盘会直接打开你的英雄。', ru: 'Выберите игру — разбор откроется сразу для вашего героя.', es: 'Elige una partida — el análisis se abrirá en tu héroe.' },
  statGames: { en: 'Matches', zh: '最近场次', ru: 'Матчи', es: 'Partidas' },
  statRecord: { en: 'Win rate', zh: '近期胜率', ru: 'Винрейт', es: 'Tasa de victoria' },
  statWl: { en: '{w}W – {l}L', zh: '{w}胜 – {l}负', ru: '{w}В – {l}П', es: '{w}V – {l}D' },
  statKda: { en: 'Avg KDA', zh: '场均 KDA', ru: 'Средний KDA', es: 'KDA medio' },
  trendsTitle: { en: 'Recent habits snapshot', zh: '近期习惯快照', ru: 'Срез игровых привычек', es: 'Resumen de hábitos recientes' },
  trendsBasedOn: { en: 'Based on {n} parsed replays', zh: '基于已解析的 {n} 场录像', ru: 'На основе {n} разобранных реплеев', es: 'Basado en {n} repeticiones analizadas' },
  trendsSmallSample: { en: 'Parse 3+ recent matches for stable multi-game patterns.', zh: '再复盘至 3 场以上，跨场趋势会更稳定。', ru: 'Разберите 3+ недавних матча для стабильных трендов.', es: 'Analiza 3 o más partidas recientes para obtener tendencias estables.' },
  trendsLaneCs: TREND_CARD_LABELS.laneCs,
  trendsEarlyDeaths: TREND_CARD_LABELS.earlyDeaths,
  trendsIdle: TREND_CARD_LABELS.idle,
  trendsLaneShare: TREND_CARD_LABELS.laneShare,
  trendsFightPart: TREND_CARD_LABELS.fightPart,
  trendsPostFightObj: TREND_CARD_LABELS.postFightObj,
  trendsObsMed: TREND_CARD_LABELS.obsMed,
  trendsBkb: TREND_CARD_LABELS.bkb,
  trendsLateNoBb: TREND_CARD_LABELS.lateNoBb,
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
    <div className="cx-error">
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
  const user = useUserState();
  const isOwner = isMyAccount(accountId, user);
  const isPrimary = user.primaryAccountId === accountId;
  const hasAnyBound = user.accounts.length > 0;
  const linkedMeta = user.accounts.find((a) => a.accountId === accountId) ?? null;
  const canAddMore = user.accounts.length < MAX_LINKED_ACCOUNTS;

  const [data, setData] = useState<RecentMatches | null>(null);
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [trends, setTrends] = useState<PlayerTrends | null>(null);
  const [trendRole, setTrendRole] = useState<'all' | 'core' | 'support'>('all');
  const [error, setError] = useState<CoachApiError | null>(null);
  const [bindNotice, setBindNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<RecentFilter>('all');
  const [heroFilter, setHeroFilter] = useState<number | null>(null);
  const [seen] = useState(() => (isMyAccount(accountId) ? seenUntilForAccount(accountId) : null));
  const [reviewed] = useState(() => reviewedMatches());
  const valid = /^[1-9]\d{0,9}$/.test(accountId) && Number(accountId) <= 2 ** 32 - 1;

  const load = useCallback(async (signal?: AbortSignal) => {
    if (!valid) return;
    setError(null); setData(null); setProfile(null); setTrends(null); setTrendRole('all');
    void Promise.resolve(fetchPlayerTrends(accountId, signal)).then((tr) => { if (!signal?.aborted) setTrends(tr ?? null); }).catch(() => {});
    void Promise.resolve(fetchPlayerProfile(accountId, signal)).then((pr) => {
      if (signal?.aborted || !pr) return;
      setProfile(pr);
      if (isMyAccount(accountId)) updateAccountProfile(accountId, pr);
    }).catch(() => {});
    try {
      const r = await fetchRecentMatches(accountId, signal);
      if (signal?.aborted) return;
      setData(r);
      if (r.matches.length) {
        const curUser = getUserState();
        const mine = isMyAccount(accountId, curUser);
        if (mine) {
          markAccountSeen(accountId, Math.max(...r.matches.map((x) => x.start_time ?? 0)));
        }
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return;
      setError(e instanceof CoachApiError ? e : new CoachApiError('network', String(e), 0));
    }
  }, [accountId, valid]);

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load]);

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

  const modeScopedMatches = useMemo(() => {
    if (!data) return [];
    if (filter === 'all' || filter === 'unreviewed') return data.matches;
    return data.matches.filter((m) => effectiveMatchType(m) === filter);
  }, [data, filter]);

  const stats = useMemo(() => {
    if (!data || modeScopedMatches.length === 0) return null;
    const decided = modeScopedMatches.filter((m) => typeof m.won === 'boolean');
    const wins = decided.filter((m) => m.won === true).length;
    const losses = decided.length - wins;
    const winPct = decided.length > 0 ? Math.round((wins / decided.length) * 100) : null;
    const withKda = modeScopedMatches.filter((m): m is RecentMatch & { kda: [number, number, number] } => Array.isArray(m.kda) && m.kda.length === 3);
    let kdaRatio: string | null = null;
    if (withKda.length > 0) {
      const sumK = withKda.reduce((s, m) => s + m.kda[0], 0);
      const sumD = withKda.reduce((s, m) => s + m.kda[1], 0);
      const sumA = withKda.reduce((s, m) => s + m.kda[2], 0);
      kdaRatio = ((sumK + sumA) / Math.max(1, sumD)).toFixed(2);
    }
    return { total: modeScopedMatches.length, decided: decided.length, wins, losses, winPct, kdaRatio };
  }, [data, modeScopedMatches]);

  if (!valid) return <Shell hideMyGames><ErrorBlock text={L(UI.accountInvalid)} /></Shell>;
  if (error) {
    const text = error.status === 429 ? L(UI.rateLimited) : error.code === 'network' ? L(UI.network) : L(UI.upstream);
    return <Shell hideMyGames><ErrorBlock text={text} onRetry={() => void load()} /></Shell>;
  }
  if (!data) return <Shell hideMyGames><Skeleton label={L(UI.loading)} /></Shell>;

  const filtered = data.matches.filter((m) => {
    if (filter === 'unreviewed' && reviewed.has(String(m.match_id))) return false;
    if (filter !== 'all' && filter !== 'unreviewed' && effectiveMatchType(m) !== filter) return false;
    if (heroFilter != null && m.hero.id !== heroFilter) return false;
    return true;
  });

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
    if (data.matches.length) {
      markAccountSeen(accountId, Math.max(...data.matches.map((x) => x.start_time ?? 0)));
    }
  };

  const handleRemoveAccount = () => {
    setBindNotice(null);
    const next = removeAccount(accountId);
    if (!next.primaryAccountId) navigate(`/?lang=${lang}`);
  };

  return (
    <Shell hideMyGames={isOwner}>
      <section className="cx-recent">
        <div className="cx-recent-head">
          <div className="pl-ident">
            {avatarUrl && <SafeImg src={avatarUrl} alt="" className="pl-avatar" />}
            <div>
              <h1 className="cx-h2">{displayName ?? L(UI.recentSub)}</h1>
              <p className="pl-meta-line">
                <span>{L(UI.recentTitle)}</span>
                <span className="pl-meta-sep" aria-hidden="true">·</span>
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
              {displayName && <p className="pl-sub-note">{L(UI.recentSub)}</p>}
            </div>
          </div>
          <div className="pl-head-actions">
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
            {rankedStreak && (
              <div className={`pl-stat pl-stat--streak is-${rankedStreak.kind}`}>
                <span className="pl-stat-k">{L(UI.statRankedStreak)}</span>
                <b className="pl-stat-v pl-stat-v--streak">{formatRankedStreak(rankedStreak, lang)}</b>
                <small className="pl-stat-sub">{L(UI.statRankedStreakSub)}</small>
              </div>
            )}
          </div>
        )}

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
          const trajOf = (key: TrendTrajectoryKey): FormattedTrajectoryBadge | null =>
            formatTrajectoryBadge(key, scope.trajectory?.[key], lang);
          const cards: { k: string; v: string; sub: string; dir?: 'higher' | 'lower'; traj?: FormattedTrajectoryBadge | null }[] = [];
          const secU = lang === 'zh' ? '秒' : lang === 'ru' ? 'с' : 's';
          const minU = lang === 'zh' ? '分' : lang === 'ru' ? 'м' : 'm';
          if (scope.laning.avg_last_hits_at_10) {
            cards.push({ k: L(UI.trendsLaneCs), v: String(scope.laning.avg_last_hits_at_10.value), sub: sampleNote(lang, scope.laning.avg_last_hits_at_10.sample_games), ...(!hideRoleArrows ? { dir: 'higher' as const } : {}), traj: trajOf('lh_10m') });
          }
          if (scope.laning.avg_deaths_before_10) {
            cards.push({ k: L(UI.trendsEarlyDeaths), v: String(scope.laning.avg_deaths_before_10.value), sub: sampleNote(lang, scope.laning.avg_deaths_before_10.sample_games), dir: 'lower', traj: trajOf('deaths_before_10') });
          }
          if (scope.farm_tempo.avg_idle_10_to_20_s) {
            cards.push({ k: L(UI.trendsIdle), v: `${scope.farm_tempo.avg_idle_10_to_20_s.value}${secU}`, sub: sampleNote(lang, scope.farm_tempo.avg_idle_10_to_20_s.sample_games), ...(!hideRoleArrows ? { dir: 'lower' as const } : {}), traj: trajOf('idle_10_to_20_s') });
          }
          if (scope.farm_tempo.avg_lane_gold_share_after_10) {
            cards.push({ k: L(UI.trendsLaneShare), v: `${Math.round(scope.farm_tempo.avg_lane_gold_share_after_10.value * 100)}%`, sub: sampleNote(lang, scope.farm_tempo.avg_lane_gold_share_after_10.sample_games) });
          }
          if (scope.fights_and_objectives.fight_participation_rate) {
            const fp = scope.fights_and_objectives.fight_participation_rate;
            cards.push({ k: L(UI.trendsFightPart), v: `${Math.round(fp.value * 100)}%`, sub: sampleNote(lang, fp.sample_games, { what: 'fights', count: fp.sample_fights }), ...(!hideRoleArrows ? { dir: 'higher' as const } : {}), traj: trajOf('fight_participation_rate') });
          }
          if (scope.fights_and_objectives.post_won_fight_objective_rate) {
            const pf = scope.fights_and_objectives.post_won_fight_objective_rate;
            cards.push({ k: L(UI.trendsPostFightObj), v: `${Math.round(pf.value * 100)}%`, sub: sampleNote(lang, pf.sample_games, { what: 'won_fights', count: pf.sample_fights }), dir: 'higher' });
          }
          if (scope.wards) {
            cards.push({ k: L(UI.trendsObsMed), v: `${scope.wards.median_observer_lifespan_s}${secU}`, sub: sampleNote(lang, scope.wards.sample_games, { what: 'observers', count: scope.wards.sample_observers }), dir: 'higher', traj: trajOf('obs_median_lifespan_s') });
          }
          const bkb = scope.key_items?.black_king_bar;
          if (bkb && bkb.sample_games > 0) {
            cards.push({
              k: L(UI.trendsBkb),
              v: `${Math.round(bkb.hold_rate * 100)}%${bkb.median_first_held_min != null ? ` · ${bkb.median_first_held_min}${minU}` : ''}`,
              sub: heldNote(lang, bkb.held_games, bkb.sample_games),
            });
          }
          if (scope.buyback_discipline.late_deaths_without_buyback_per_late_game) {
            const lb = scope.buyback_discipline.late_deaths_without_buyback_per_late_game;
            cards.push({ k: L(UI.trendsLateNoBb), v: perGame(lang, lb.value), sub: sampleNote(lang, lb.sample_games), dir: 'lower', traj: trajOf('late_deaths_no_buyback_rate') });
          }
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

        {data.matches.length > 0 && (
          <PlayerCoachPanel accountId={accountId} recentMatches={data.matches} recentSource={data.source} />
        )}

        {data.matches.length === 0 ? (
          <p className="cx-recent-empty">{L(UI.recentEmpty)}</p>
        ) : (
          <>
            {data.source === 'steam_web_api' && <p className="cx-notice" role="status">{L(UI.recentLimited)}</p>}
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
                    onClick={() => setFilter(id)}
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
                      onClick={() => setHeroFilter((cur) => (cur === hero.id ? null : hero.id))}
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
                {filtered.map((m) => {
                  const badge = matchTypeBadge(m, lang);
                  return (
                    <li key={m.match_id}>
                      <Link
                        to={`/r/${m.match_id}?${m.slot != null ? `p=${m.slot}&` : ''}lang=${lang}`}
                        state={{ fromPlayer: accountId }}
                        className="cx-recent-row"
                      >
                        {m.hero.icon ? <SafeImg src={m.hero.icon} alt="" className="cx-recent-icon" /> : <span className="cx-recent-icon" />}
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
          </>
        )}
      </section>
    </Shell>
  );
};
