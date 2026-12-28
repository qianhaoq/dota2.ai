import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { AccountSettingsModal } from '../user/AccountSettingsModal';
import { formatRankTier } from '../user/rankTier';
import {
  seenUntilForAccount,
  switchPrimaryAccount,
  useUserState,
} from '../user/userStore';
import { GameLookup } from './GameLookup';
import { reviewedMatches } from './accountInput';
import { usePlayerHistory } from './usePlayerHistory';
import type { PlayerTrendsMetrics } from './api';
import { hasDisplayableTrendMetrics, trendCardsFor } from './trendDisplay';
import type { Bi, RecentMatch } from './types';
import { computeRankedStreak, effectiveMatchType, formatRankedStreak, matchTypeBadge } from './matchModeUi';
import { SafeImg, clock, useLang } from './ui';
import { ReturnToReview } from './ReturnToReview';

const COCKPIT_RECENT_LIMIT = 6;

const T = {
  eyebrow: { en: 'My Dota cockpit', zh: '我的复盘工作台', ru: 'Мой кабинет Dota 2', es: 'Mi panel de Dota' },
  localTag: { en: 'Saved in browser', zh: '仅本机保存', ru: 'Локально в браузере', es: 'Guardado en navegador' },
  dshTag: { en: 'DSH local sync', zh: 'DSH 本地同步', ru: 'Синхр. DSH', es: 'Sincr. local DSH' },
  manageAccounts: { en: 'Manage accounts', zh: '管理账号', ru: 'Аккаунты', es: 'Gestionar cuentas' },
  myGames: { en: 'My recent games', zh: '我的最近比赛', ru: 'Мои недавние игры', es: 'Mis partidas recientes' },
  allRecent: { en: 'All recent games', zh: '全部最近比赛', ru: 'Все недавние игры', es: 'Todas las recientes' },
  switchLabel: { en: 'Switch active account', zh: '切换当前账号', ru: 'Переключить аккаунт', es: 'Cambiar cuenta activa' },
  latestEyebrow: { en: 'Your latest game', zh: '你刚打完的那局', ru: 'Ваша последняя игра', es: 'Tu última partida' },
  latestCta: { en: 'Review it', zh: '复盘这局', ru: 'Разобрать', es: 'Analizarla' },
  latestScoreboardCta: { en: 'View scoreboard', zh: '查看战绩', ru: 'Открыть таблицу', es: 'Ver marcador' },
  viewReview: { en: 'Open review', zh: '查看复盘', ru: 'Открыть разбор', es: 'Abrir análisis' },
  nextUnreviewed: { en: 'Next unreviewed', zh: '下一场未复盘', ru: 'След. без разбора', es: 'Siguiente sin analizar' },
  playerCoachLink: { en: 'Player-level coach', zh: '玩家维度跨场诊断', ru: 'Разбор формы игрока', es: 'Análisis del jugador' },
  playerCoachStreak: { en: 'Diagnose {n}-loss streak', zh: '诊断这波 {n} 连败', ru: 'Разобрать {n} поражений', es: 'Diagnosticar racha de {n} derrotas' },
  loadingRecent: { en: 'Loading your recent games…', zh: '正在读取你最近的比赛…', ru: 'Загружаем ваши недавние игры…', es: 'Cargando tus partidas recientes…' },
  recentError: { en: 'Could not load your recent games right now.', zh: '暂时无法读取你的最近比赛。', ru: 'Не удалось загрузить недавние игры.', es: 'No se pudieron cargar tus partidas recientes ahora mismo.' },
  retry: { en: 'Try again', zh: '重试', ru: 'Повторить', es: 'Reintentar' },
  recentEmpty: {
    en: 'No public games found yet. Turn on “Expose Public Match Data” in Dota 2 settings, play one game, then refresh.',
    zh: '暂未找到公开对局。请在 Dota 2 设置里开启「公开比赛数据」，打完一局再回来刷新。',
    ru: 'Открытых матчей не найдено. Включите «Общедоступная история матчей» в настройках Dota 2 и сыграйте игру.',
    es: 'Aún no se encontraron partidas públicas. Activa «Exponer datos públicos de partidas» en los ajustes de Dota 2, juega una partida y vuelve a actualizar.',
  },
  openHelp: { en: 'How to enable public match data', zh: '查看开启步骤 / 切换账号', ru: 'Как открыть историю матчей', es: 'Cómo activar datos públicos de partidas' },
  trendsTitle: { en: 'Recent habits snapshot', zh: '近期习惯快照', ru: 'Срез игровых привычек', es: 'Resumen de hábitos recientes' },
  trendsBasedOn: { en: 'Based on {n} parsed replays', zh: '基于已解析的 {n} 场录像', ru: 'На основе {n} реплеев', es: 'Basado en {n} repeticiones analizadas' },
  trendsRoleSplit: { en: 'Core {core} · Support {support}', zh: '核心 {core} · 辅助 {support}', ru: 'Кор {core} · Саппорт {support}', es: 'Core {core} · Soporte {support}' },
  trendsRoleFilter: { en: 'Role group', zh: '分路分组', ru: 'Роль', es: 'Grupo de rol' },
  trendsRoleAll: { en: 'All', zh: '全部', ru: 'Все', es: 'Todos' },
  trendsRoleCore: { en: 'Core', zh: '核心 (1-3)', ru: 'Коры', es: 'Core' },
  trendsRoleSupport: { en: 'Support', zh: '辅助 (4-5)', ru: 'Саппорты', es: 'Soporte' },
  trendsRoleEmpty: {
    en: 'No complete metrics yet for this role group in cached replays.',
    zh: '已缓存录像中该分路分组暂无可展示的完整指标。',
    ru: 'В кэшированных реплеях пока нет полных метрик для этой роли.',
    es: 'Aún no hay métricas completas para este rol en las repeticiones en caché.',
  },
  recentSection: { en: 'Your recent matches', zh: '最近对局', ru: 'Ваши недавние матчи', es: 'Tus partidas recientes' },
  filterAll: { en: 'All', zh: '全部', ru: 'Все', es: 'Todas' },
  filterUnreviewed: { en: 'Unreviewed', zh: '未复盘', ru: 'Без разбора', es: 'Sin analizar' },
  filterRanked: { en: 'Ranked', zh: '天梯', ru: 'Рейтинг', es: 'Clasificatorias' },
  filterUnranked: { en: 'Unranked', zh: '普通', ru: 'Обычный', es: 'Normal' },
  filterTurbo: { en: 'Turbo', zh: '加速', ru: 'Турбо', es: 'Turbo' },
  filterPve: { en: 'Bot / PVE', zh: '人机·PVE', ru: 'Боты / PVE', es: 'Bots / PVE' },
  filterCustom: { en: 'Custom', zh: '娱乐', ru: 'Кастомный', es: 'Personalizada' },
  filterEmpty: { en: 'No recent matches under this filter.', zh: '当前筛选条件下没有比赛。', ru: 'Нет матчей по фильтру.', es: 'No hay partidas recientes con este filtro.' },
  win: { en: 'Win', zh: '胜', ru: 'Победа', es: 'Victoria' },
  loss: { en: 'Loss', zh: '负', ru: 'Поражение', es: 'Derrota' },
  reviewedTag: { en: 'Reviewed', zh: '已复盘', ru: 'Разобрано', es: 'Analizada' },
  newTag: { en: 'New', zh: '新', ru: 'Новое', es: 'Nueva' },
  ranked: { en: 'Ranked', zh: '天梯', ru: 'Рейтинг', es: 'Clasificatoria' },
  steamFallback: { en: 'Showing Steam fallback list (results & KDA unavailable while OpenDota is down).', zh: 'OpenDota 暂不可用，当前显示 Steam 兜底列表（暂缺胜负与 KDA）。', ru: 'Резервный список Steam (исход и KDA недоступны, пока OpenDota не отвечает).', es: 'Mostrando lista alternativa de Steam (resultados y KDA no disponibles mientras OpenDota está caído).' },
};

type Filter = 'all' | 'unreviewed' | 'ranked' | 'unranked' | 'turbo' | 'pve' | 'custom';

const matchUrl = (m: RecentMatch, lang: string) =>
  `/r/${m.match_id}?${m.slot != null ? `p=${m.slot}&` : ''}lang=${lang}`;

export const MyCockpit: React.FC<{ accountId: string }> = ({ accountId }) => {
  const { lang, L } = useLang();
  const runtime = useDota2AiRuntime();
  const user = useUserState();
  const activeAccount = user.accounts.find((a) => a.accountId === accountId) ?? null;

  const { recent, profile, trends, loading, error: recentErr, retry } = usePlayerHistory(accountId);
  const [trendRole, setTrendRole] = useState<'all' | 'core' | 'support'>('all');
  const [filter, setFilter] = useState<Filter>('all');
  const [settingsOpen, setSettingsOpen] = useState(false);

  const wrapRef = useRef<HTMLElement>(null);

  const reviewed = useMemo(() => reviewedMatches(), [user.reviewedMeta, accountId]);
  const seen = seenUntilForAccount(accountId, user);

  useEffect(() => {
    setTrendRole('all');
  }, [accountId]);

  const matches = recent?.matches ?? [];
  const latest = matches[0] ?? null;
  const latestIsPve = latest ? effectiveMatchType(latest) === 'pve' : false;
  const latestBadge = latest ? matchTypeBadge(latest, lang) : null;
  const latestReviewed = latest ? reviewed.has(String(latest.match_id)) : false;
  const rankedStreak = useMemo(() => computeRankedStreak(matches), [matches]);
  const modeCounts = useMemo(() => {
    const counts = { ranked: 0, unranked: 0, turbo: 0, pve: 0, custom: 0 };
    for (const m of matches) {
      const mt = effectiveMatchType(m);
      if (mt in counts) counts[mt as keyof typeof counts] += 1;
    }
    return counts;
  }, [matches]);
  const nextUnreviewed = useMemo(
    () => (latestReviewed ? matches.slice(1).find((m) => !reviewed.has(String(m.match_id)) && effectiveMatchType(m) !== 'pve') ?? null : null),
    [latestReviewed, matches, reviewed],
  );

  const filteredMatches = useMemo(() => matches.filter((m) => {
    if (filter === 'unreviewed' && reviewed.has(String(m.match_id))) return false;
    if (filter !== 'all' && filter !== 'unreviewed' && effectiveMatchType(m) !== filter) return false;
    return true;
  }).slice(0, COCKPIT_RECENT_LIMIT), [matches, filter, reviewed]);

  const displayName = profile?.name ?? activeAccount?.personaName ?? null;
  const avatarUrl = profile?.avatar ?? activeAccount?.avatarUrl ?? null;
  const rankLabel = formatRankTier(profile?.rank_tier ?? activeAccount?.rankTier, lang);

  const coreBucket = trends?.by_role?.core ?? trends?.by_role_group?.core ?? null;
  const supportBucket = trends?.by_role?.support ?? trends?.by_role_group?.support ?? null;
  const coreGames = trends?.role_counts?.core ?? coreBucket?.games_parsed ?? 0;
  const supportGames = trends?.role_counts?.support ?? supportBucket?.games_parsed ?? 0;
  const hasBothRoles = coreGames > 0 && supportGames > 0;
  const hasRoleBuckets = Boolean((coreBucket?.games_parsed ?? 0) > 0 || (supportBucket?.games_parsed ?? 0) > 0);
  const effectiveTrendRole = trendRole === 'core' && !coreBucket
    ? 'all'
    : trendRole === 'support' && !supportBucket
      ? 'all'
      : trendRole;
  const activeTrendScope: PlayerTrendsMetrics | null = useMemo(() => {
    if (!trends || trends.games_parsed <= 0) return null;
    if (effectiveTrendRole === 'core' && coreBucket) return coreBucket;
    if (effectiveTrendRole === 'support' && supportBucket) return supportBucket;
    return trends;
  }, [trends, effectiveTrendRole, coreBucket, supportBucket]);

  const hasAnyDisplayableTrends = useMemo(
    () => Boolean(
      hasDisplayableTrendMetrics(trends)
      || hasDisplayableTrendMetrics(coreBucket)
      || hasDisplayableTrendMetrics(supportBucket),
    ),
    [trends, coreBucket, supportBucket],
  );

  const trendCards = useMemo(() => (
    activeTrendScope ? trendCardsFor(activeTrendScope, lang, true) : []
  ), [activeTrendScope, lang]);

  return (
    <section ref={wrapRef} className="ck" aria-label={L(T.eyebrow)}>
      <div className="ck-head">
        <div className="ck-ident">
          {avatarUrl
            ? <SafeImg src={avatarUrl} alt="" className="pl-avatar ck-avatar" />
            : <span className="ck-avatar ck-avatar--blank" aria-hidden="true">{(displayName ?? '#').slice(0, 1).toUpperCase()}</span>}
          <div>
            <h1 className="ck-title">
              {displayName ?? `#${accountId}`}
              {displayName && <span className="ck-id cx-mono">#{accountId}</span>}
            </h1>
            <p className="ck-meta-line">
              <span>{L(T.eyebrow)}</span>
              <span className="pl-meta-sep" aria-hidden="true">·</span>
              <span className="pl-meta-owner is-mine">
                {L(runtime.surface === 'dsh' ? T.dshTag : T.localTag)}
              </span>
              {rankLabel && (
                <>
                  <span className="pl-meta-sep" aria-hidden="true">·</span>
                  <span className="pl-meta-rank">{rankLabel}</span>
                </>
              )}
              {activeAccount?.label && (
                <>
                  <span className="pl-meta-sep" aria-hidden="true">·</span>
                  <span>{activeAccount.label}</span>
                </>
              )}
            </p>
          </div>
        </div>

        <div className="ck-head-actions">
          {user.accounts.length > 1 && (
            <div className="ck-switcher" role="group" aria-label={L(T.switchLabel)}>
              {user.accounts.map((acc) => (
                <button
                  key={acc.accountId}
                  type="button"
                  className={`ck-switch-pill ${acc.accountId === accountId ? 'is-on' : ''}`}
                  aria-pressed={acc.accountId === accountId}
                  onClick={() => switchPrimaryAccount(acc.accountId)}
                >
                  {acc.label || acc.personaName || `#${acc.accountId}`}
                </button>
              ))}
            </div>
          )}
          <button type="button" className="cx-ghost" onClick={() => setSettingsOpen(true)}>
            {L(T.manageAccounts)}
          </button>
          <Link to={`/p/${accountId}?lang=${lang}`} className="cx-account-known ck-all-link">
            {latest ? L(T.allRecent) : L(T.myGames)} →
          </Link>
        </div>
      </div>

      <div className="ck-cards">
        {/* Card 1: Latest game */}
        <article className="ck-card ck-card--latest">
          <h2 className="ck-card-title">{L(T.latestEyebrow)}</h2>
          {loading ? (
            <p className="ck-muted" role="status">{L(T.loadingRecent)}</p>
          ) : recentErr ? (
            <div className="ck-empty">
              <p className="ck-muted">{L(T.recentError)}</p>
              <button type="button" className="cx-ghost" onClick={retry}>{L(T.retry)}</button>
            </div>
          ) : !latest ? (
            <div className="ck-empty">
              <p className="ck-muted">{L(T.recentEmpty)}</p>
              <button type="button" className="cx-linkbtn" onClick={() => setSettingsOpen(true)}>
                {L(T.openHelp)} →
              </button>
            </div>
          ) : (
            <>
              <div className="ck-latest-main">
                {latest.hero.icon
                  ? <SafeImg src={latest.hero.icon} alt="" className="cx-recent-icon ck-hero-icon" />
                  : <span className="cx-recent-icon ck-hero-icon" />}
                <div className="ck-latest-info">
                  <div className="ck-latest-name">
                    <strong>{latest.hero[lang] ?? latest.hero.en}</strong>
                    {latest.won != null && (
                      <span className={latest.won ? 'is-win' : 'is-loss'}>{L(latest.won ? T.win : T.loss)}</span>
                    )}
                    <span className="cx-recent-kda">{latest.kda ? latest.kda.join('/') : '—'}</span>
                    {latestBadge && latestBadge.kind !== 'ranked' && (
                      <span className={`cx-tag cx-tag--mode is-${latestBadge.kind}`}>{latestBadge.label}</span>
                    )}
                    {seen != null && (latest.start_time ?? 0) > seen && (
                      <span className="cx-tag cx-tag--new">{L(T.newTag)}</span>
                    )}
                    {latestReviewed && <span className="cx-tag">{L(T.reviewedTag)}</span>}
                    {rankedStreak && (
                      <span className={`cx-tag cx-tag--streak is-${rankedStreak.kind}`}>
                        {formatRankedStreak(rankedStreak, lang)}
                      </span>
                    )}
                  </div>
                  <p className="ck-latest-meta">
                    {[
                      latest.mode ? L(latest.mode) : null,
                      latest.ranked ? L(T.ranked) : null,
                      latest.duration != null ? clock(latest.duration) : null,
                      latest.start_time ? new Date(latest.start_time * 1000).toLocaleDateString(lang === 'zh' ? 'zh-CN' : lang === 'ru' ? 'ru-RU' : lang === 'es' ? 'es-ES' : 'en-US') : null,
                    ].filter(Boolean).join(' · ')}
                  </p>
                </div>
              </div>
              <div className="ck-card-actions">
                <Link to={matchUrl(latest, lang)} className="ck-primary-cta">
                  {latestIsPve ? L(T.latestScoreboardCta) : latestReviewed ? L(T.viewReview) : L(T.latestCta)}
                </Link>
                {nextUnreviewed && (
                  <Link to={matchUrl(nextUnreviewed, lang)} className="ck-secondary-link">
                    {L(T.nextUnreviewed)}: {nextUnreviewed.hero[lang] ?? nextUnreviewed.hero.en} →
                  </Link>
                )}
                {matches.length >= 2 && (
                  <Link to={`/p/${accountId}?lang=${lang}#player-coach`} className="ck-secondary-link">
                    {rankedStreak?.kind === 'loss'
                      ? L(T.playerCoachStreak).replace('{n}', String(rankedStreak.count))
                      : L(T.playerCoachLink)} →
                  </Link>
                )}
              </div>
            </>
          )}
        </article>
      </div>

      <GameLookup compact />
      <ReturnToReview compact />

      {/* Habits Snapshot & Practice Log */}
      {hasAnyDisplayableTrends && activeTrendScope && (
        <section className="pl-trends ck-trends" aria-label={L(T.trendsTitle)}>
          <div className="pl-trends-head">
            <h2 className="ck-sec-title">{L(T.trendsTitle)}</h2>
            <div className="pl-trends-controls">
              {hasRoleBuckets && (
                <div className="pl-role-pills" role="group" aria-label={L(T.trendsRoleFilter)}>
                  <button
                    type="button"
                    className={`pl-role-pill ${effectiveTrendRole === 'all' ? 'is-on' : ''}`}
                    aria-pressed={effectiveTrendRole === 'all'}
                    onClick={() => setTrendRole('all')}
                  >
                    {L(T.trendsRoleAll)} ({trends?.games_parsed ?? 0})
                  </button>
                  {coreBucket && coreBucket.games_parsed > 0 && (
                    <button
                      type="button"
                      className={`pl-role-pill ${effectiveTrendRole === 'core' ? 'is-on' : ''}`}
                      aria-pressed={effectiveTrendRole === 'core'}
                      onClick={() => setTrendRole('core')}
                    >
                      {L(T.trendsRoleCore)} ({coreBucket.games_parsed})
                    </button>
                  )}
                  {supportBucket && supportBucket.games_parsed > 0 && (
                    <button
                      type="button"
                      className={`pl-role-pill ${effectiveTrendRole === 'support' ? 'is-on' : ''}`}
                      aria-pressed={effectiveTrendRole === 'support'}
                      onClick={() => setTrendRole('support')}
                    >
                      {L(T.trendsRoleSupport)} ({supportBucket.games_parsed})
                    </button>
                  )}
                </div>
              )}
              <span className="pl-trends-meta">
                {L(T.trendsBasedOn).replace('{n}', String(activeTrendScope.games_parsed))}
                {hasBothRoles && (
                  <span className="cx-tag pl-trends-role-tag">
                    {L(T.trendsRoleSplit).replace('{core}', String(coreGames)).replace('{support}', String(supportGames))}
                  </span>
                )}
              </span>
            </div>
          </div>
          {trendCards.length > 0 ? (
            <div className="pl-trends-grid">
              {trendCards.map((c) => (
                <div key={c.k} className="pl-trend-item">
                  <span className="pl-stat-k">{c.k}</span>
                  <b className="pl-trend-v">{c.v}</b>
                  <div className="pl-trend-foot">
                    <small className="pl-stat-sub">{c.sub}</small>
                    {c.traj && (
                      <small className={`pl-traj-badge is-${c.traj.direction}`} title={c.traj.title}>
                        {c.traj.label}
                      </small>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="ck-muted pl-trends-empty">{L(T.trendsRoleEmpty)}</p>
          )}
        </section>
      )}

      {/* Recent matches preview (shown when there are additional matches beyond the featured latest card) */}
      {matches.length > 1 && (
        <section className="ck-recent" aria-label={L(T.recentSection)}>
          <div className="ck-recent-top">
            <h2 className="ck-sec-title">{L(T.recentSection)}</h2>
            <div className="cx-filter-bar" role="group" aria-label={L(T.recentSection)}>
              {([
                ['all', T.filterAll, true],
                ['unreviewed', T.filterUnreviewed, true],
                ['ranked', T.filterRanked, true],
                ['unranked', T.filterUnranked, modeCounts.unranked > 0],
                ['turbo', T.filterTurbo, modeCounts.turbo > 0],
                ['pve', T.filterPve, modeCounts.pve > 0],
                ['custom', T.filterCustom, modeCounts.custom > 0],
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
          </div>

          {recent?.source === 'steam_web_api' && <p className="cx-notice" role="status">{L(T.steamFallback)}</p>}

          {filteredMatches.length === 0 ? (
            <p className="ck-muted">{L(T.filterEmpty)}</p>
          ) : (
            <ul className="cx-recent-list">
              {filteredMatches.map((m) => {
                const badge = matchTypeBadge(m, lang);
                return (
                  <li key={m.match_id}>
                    <Link to={matchUrl(m, lang)} className="cx-recent-row">
                      {m.hero.icon ? <SafeImg src={m.hero.icon} alt="" className="cx-recent-icon" /> : <span className="cx-recent-icon" />}
                      <span className="cx-recent-hero">
                        {m.hero[lang] ?? m.hero.en}
                        {badge && badge.kind !== 'ranked' && (
                          <span className={`cx-tag cx-tag--mode is-${badge.kind}`}>{badge.label}</span>
                        )}
                        {seen != null && (m.start_time ?? 0) > seen && <span className="cx-tag cx-tag--new">{L(T.newTag)}</span>}
                        {reviewed.has(String(m.match_id)) && <span className="cx-tag">{L(T.reviewedTag)}</span>}
                      </span>
                      <span className={`cx-recent-result ${m.won ? 'is-win' : m.won === false ? 'is-loss' : ''}`}>
                        {m.won == null ? '—' : L(m.won ? T.win : T.loss)}
                      </span>
                      <span className="cx-recent-kda">{m.kda ? m.kda.join('/') : '—'}</span>
                      <span className="cx-recent-meta">
                        {[
                          m.mode ? L(m.mode) : null,
                          m.ranked ? L(T.ranked) : null,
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
        </section>
      )}

      <AccountSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        portalTarget={wrapRef.current?.closest('.cx')}
      />
    </section>
  );
};
