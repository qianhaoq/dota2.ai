import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { AccountSettingsModal } from '../user/AccountSettingsModal';
import { formatRankTier } from '../user/rankTier';
import type { PlayerProfile } from '../user/types';
import {
  seenUntilForAccount,
  switchPrimaryAccount,
  updateAccountProfile,
  useUserState,
} from '../user/userStore';
import { detectSmartInput } from './QuickJump';
import { extractVanityName, parseAccountInput, reviewedMatches } from './accountInput';
import {
  CoachApiError,
  fetchPlayerProfile,
  fetchPlayerTrends,
  fetchRecentMatches,
  resolveVanityAccount,
  type PlayerTrends,
  type PlayerTrendsMetrics,
  type TrendTrajectoryKey,
} from './api';
import {
  formatTrajectoryBadge,
  hasDisplayableTrendMetrics,
  heldNote,
  perGame,
  sampleNote,
  type FormattedTrajectoryBadge,
} from './trendDisplay';
import {
  clearFocusCard,
  focusCardBelongsToAccount,
  summarizePracticeLog,
  useActiveFocus,
  useAllFocusChecks,
  useFocusArchive,
  useFocusChecks,
  type FocusDomain,
  type FocusVerdict,
} from './goalStore';
import type { Bi, RecentMatch, RecentMatches } from './types';
import { SafeImg, clock, useLang } from './ui';

const SAMPLE_REPLAY_MATCH = '9100904020';
const COCKPIT_RECENT_LIMIT = 6;

const T = {
  eyebrow: { en: 'My Dota cockpit', zh: '我的复盘工作台', ru: 'Мой кабинет Dota 2' },
  localTag: { en: 'Saved in browser', zh: '仅本机保存', ru: 'Локально в браузере' },
  dshTag: { en: 'DSH local sync', zh: 'DSH 本地同步', ru: 'Синхр. DSH' },
  manageAccounts: { en: 'Manage accounts', zh: '管理账号', ru: 'Аккаунты' },
  myGames: { en: 'My recent games', zh: '我的最近比赛', ru: 'Мои недавние игры' },
  allRecent: { en: 'All recent games', zh: '全部最近比赛', ru: 'Все недавние игры' },
  switchLabel: { en: 'Switch active account', zh: '切换当前账号', ru: 'Переключить аккаунт' },
  latestEyebrow: { en: 'Your latest game', zh: '你刚打完的那局', ru: 'Ваша последняя игра' },
  latestCta: { en: 'Review it', zh: '复盘这局', ru: 'Разобрать' },
  viewReview: { en: 'Open review', zh: '查看复盘', ru: 'Открыть разбор' },
  nextUnreviewed: { en: 'Next unreviewed', zh: '下一场未复盘', ru: 'След. без разбора' },
  loadingRecent: { en: 'Loading your recent games…', zh: '正在读取你最近的比赛…', ru: 'Загружаем ваши недавние игры…' },
  recentError: { en: 'Could not load your recent games right now.', zh: '暂时无法读取你的最近比赛。', ru: 'Не удалось загрузить недавние игры.' },
  retry: { en: 'Try again', zh: '重试', ru: 'Повторить' },
  recentEmpty: {
    en: 'No public games found yet. Turn on “Expose Public Match Data” in Dota 2 settings, play one game, then refresh.',
    zh: '暂未找到公开对局。请在 Dota 2 设置里开启「公开比赛数据」，打完一局再回来刷新。',
    ru: 'Открытых матчей не найдено. Включите «Общедоступная история матчей» в настройках Dota 2 и сыграйте игру.',
  },
  openHelp: { en: 'How to enable public match data', zh: '查看开启步骤 / 切换账号', ru: 'Как открыть историю матчей' },
  focusEyebrow: { en: 'Next-game focus card', zh: '当前下局练习课题', ru: 'Фокус на следующую игру' },
  focusFrom: { en: 'from #{id}', zh: '来自 #{id}', ru: 'из #{id}' },
  focusTally: { en: 'Checked {n} match(es): {ok} practiced', zh: '已检验 {n} 场：到位 {ok} 场', ru: 'Проверено: {n} · выполнено: {ok}' },
  focusPending: { en: 'Open any newer parsed match to check how well you practiced it.', zh: '打开任意新对局即可检验本课题执行是否到位。', ru: 'Откройте новый разобранный матч, чтобы проверить фокус.' },
  focusCheckLatest: { en: 'Check on latest game', zh: '用最新一局检验课题', ru: 'Проверить по последней игре' },
  focusEmptyTitle: { en: 'No active focus card yet', zh: '还没有置顶练习课题', ru: 'Фокус ещё не закреплён' },
  focusEmptyBody: {
    en: 'Open any match review and pin 1 next-game focus card — your progress across follow-up games will show up right here.',
    zh: '在任意一场复盘页里置顶 1 张下局练习课题卡，后续每一局的执行检验与成长记录都会沉淀在这里。',
    ru: 'Откройте любой разбор и закрепите 1 фокус-карту — прогресс по следующим матчам появится здесь.',
  },
  clear: { en: 'Clear', zh: '取消', ru: 'Сбросить' },
  lookupLabel: { en: 'Open any match or another player', zh: '速查任意比赛或他人好友码', ru: 'Открыть любой матч или игрока' },
  modeMatch: { en: 'Match', zh: '比赛', ru: 'Матч' },
  modeAccount: { en: 'Friend code', zh: '好友码', ru: 'Код друга' },
  matchPlaceholder: { en: 'Paste another Match ID or OpenDota / Dotabuff / STRATZ link', zh: '贴一场比赛 ID，或 OpenDota / Dotabuff / STRATZ 链接', ru: 'Вставьте ID матча или ссылку OpenDota / Dotabuff / STRATZ' },
  accountPlaceholder: { en: 'Friend code, SteamID64 or Steam profile link', zh: '好友码、SteamID64 或 Steam 个人资料链接', ru: 'Код друга, SteamID64 или ссылка на профиль' },
  review: { en: 'Review', zh: '开始复盘', ru: 'Разобрать' },
  showRecent: { en: 'Show games', zh: '查看比赛', ru: 'Показать' },
  resolving: { en: 'Looking up…', zh: '解析中…', ru: 'Поиск…' },
  clearInput: { en: 'Clear input', zh: '清空输入', ru: 'Очистить' },
  liveSample: { en: 'Sample review', zh: '真实复盘样本', ru: 'Пример разбора' },
  invalidMatch: { en: 'That does not look like a match ID.', zh: '这看起来不是一个比赛 ID。', ru: 'Это не похоже на ID матча.' },
  invalidAccount: { en: 'That does not look like a Steam friend code or profile link.', zh: '这看起来不是 Steam 好友码或个人资料链接。', ru: 'Это не похоже на код друга или ссылку профиля.' },
  vanityErr: { en: 'Could not look up that custom Steam URL. Paste a friend code or steamcommunity.com/profiles/… link instead.', zh: '暂时无法解析该自定义 Steam 链接。请改贴好友码或 steamcommunity.com/profiles/… 链接。', ru: 'Не удалось найти эту ссылку Steam. Вставьте код друга или steamcommunity.com/profiles/…' },
  trendsTitle: { en: 'Recent habits snapshot', zh: '近期习惯快照', ru: 'Срез игровых привычек' },
  trendsBasedOn: { en: 'Based on {n} parsed replays', zh: '基于已解析的 {n} 场录像', ru: 'На основе {n} реплеев' },
  trendsRoleSplit: { en: 'Core {core} · Support {support}', zh: '核心 {core} · 辅助 {support}', ru: 'Кор {core} · Саппорт {support}' },
  trendsRoleFilter: { en: 'Role group', zh: '分路分组', ru: 'Роль' },
  trendsRoleAll: { en: 'All', zh: '全部', ru: 'Все' },
  trendsRoleCore: { en: 'Core', zh: '核心 (1-3)', ru: 'Коры' },
  trendsRoleSupport: { en: 'Support', zh: '辅助 (4-5)', ru: 'Саппорты' },
  trendsRoleEmpty: {
    en: 'No complete metrics yet for this role group in cached replays.',
    zh: '已缓存录像中该分路分组暂无可展示的完整指标。',
    ru: 'В кэшированных реплеях пока нет полных метрик для этой роли.',
  },
  trendsLaneCs: { en: '10:00 avg CS', zh: '10:00 场均补刀', ru: 'Ср. крипы 10:00' },
  trendsEarlyDeaths: { en: '0–10m avg deaths', zh: '前 10 分场均阵亡', ru: 'Смерти до 10:00' },
  trendsIdle: { en: '10–20m avg idle', zh: '10–20 分场均空转', ru: 'Простой 10–20 м' },
  trendsLaneShare: { en: 'Post-10m lane gold', zh: '10 分后线兵收入占比', ru: 'Золото с линий (10+)' },
  trendsFightPart: { en: 'Fight participation', zh: '团战参战率', ru: 'Участие в драках' },
  trendsPostFightObj: { en: 'Won fight → objective', zh: '赢团 120s 转目标', ru: 'Драка → объект' },
  trendsObsMed: { en: 'Obs median lifespan', zh: '假眼中位存活', ru: 'Медиана обсов' },
  trendsBkb: { en: 'BKB hold & median', zh: 'BKB 出装率与中位', ru: 'БКБ: частота и тайминг' },
  trendsLateNoBb: { en: '30m+ deaths w/o BB', zh: '30 分后无买活阵亡', ru: 'Смерти 30+ без байбэка' },
  practiceTitle: { en: 'Practice log', zh: '跨场练习成长日志', ru: 'Дневник практики' },
  practiceMeta: { en: '{cards} card(s) · {checks} check(s) · {ok} practiced', zh: '累计 {cards} 个课题 · 检验 {checks} 场 · 到位 {ok} 场', ru: 'Фокусов: {cards} · проверок: {checks} · выполнено: {ok}' },
  practiceNoChecks: { en: '{cards} focus card(s) saved', zh: '已沉淀 {cards} 个练习课题', ru: 'Сохранено фокусов: {cards}' },
  recentSection: { en: 'Your recent matches', zh: '最近对局', ru: 'Ваши недавние матчи' },
  filterAll: { en: 'All', zh: '全部', ru: 'Все' },
  filterUnreviewed: { en: 'Unreviewed', zh: '未复盘', ru: 'Без разбора' },
  filterRanked: { en: 'Ranked', zh: '天梯', ru: 'Рейтинг' },
  filterEmpty: { en: 'No recent matches under this filter.', zh: '当前筛选条件下没有比赛。', ru: 'Нет матчей по фильтру.' },
  win: { en: 'Win', zh: '胜', ru: 'Победа' },
  loss: { en: 'Loss', zh: '负', ru: 'Поражение' },
  reviewedTag: { en: 'Reviewed', zh: '已复盘', ru: 'Разобрано' },
  newTag: { en: 'New', zh: '新', ru: 'Новое' },
  ranked: { en: 'Ranked', zh: '天梯', ru: 'Рейтинг' },
  steamFallback: { en: 'Showing Steam fallback list (results & KDA unavailable while OpenDota is down).', zh: 'OpenDota 暂不可用，当前显示 Steam 兜底列表（暂缺胜负与 KDA）。', ru: 'Резервный список Steam (исход и KDA недоступны, пока OpenDota не отвечает).' },
  focusVerdict: {
    practiced: { en: 'Practiced', zh: '已执行到位', ru: 'Выполнено' },
    needs_work: { en: 'Needs work', zh: '仍需强化', ru: 'Нужна работа' },
    not_triggered: { en: 'Not triggered', zh: '未触发', ru: 'Не проявилось' },
  } as Record<FocusVerdict, Bi>,
  focusDomains: {
    laning_trading: { en: 'Laning & trading', zh: '对线与换血', ru: 'Лайнинг и размен' },
    early_rotation: { en: 'Early rotation', zh: '前期支援游走', ru: 'Ранние ротации' },
    midgame_farm_tempo: { en: 'Midgame farm tempo', zh: '中期发育节奏', ru: 'Темп фарма' },
    fight_positioning_and_spells: { en: 'Fight positioning & spells', zh: '团战站位与技能', ru: 'Позиция и кнопки' },
    item_timing_and_answer: { en: 'Item timing & answers', zh: '出装节奏与针对', ru: 'Тайминги и предметы' },
    warding_and_smokes: { en: 'Warding & smokes', zh: '视野与开雾', ru: 'Варды и смоки' },
    post_fight_objectives: { en: 'Post-fight objectives', zh: '赢团转目标', ru: 'Объекты после драки' },
    buyback_discipline: { en: 'Buyback discipline', zh: '买活纪律', ru: 'Дисциплина байбэка' },
  } as Record<FocusDomain, Bi>,
};

type Filter = 'all' | 'unreviewed' | 'ranked';

const matchUrl = (m: RecentMatch, lang: string) =>
  `/r/${m.match_id}?${m.slot != null ? `p=${m.slot}&` : ''}lang=${lang}`;

export const MyCockpit: React.FC<{ accountId: string }> = ({ accountId }) => {
  const { lang, L } = useLang();
  const runtime = useDota2AiRuntime();
  const navigate = useNavigate();
  const user = useUserState();
  const activeAccount = user.accounts.find((a) => a.accountId === accountId) ?? null;

  const [recent, setRecent] = useState<RecentMatches | null>(null);
  const [recentErr, setRecentErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [trends, setTrends] = useState<PlayerTrends | null>(null);
  const [trendRole, setTrendRole] = useState<'all' | 'core' | 'support'>('all');
  const [filter, setFilter] = useState<Filter>('all');
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [lookupMode, setLookupMode] = useState<'match' | 'account'>('match');
  const [lookupValue, setLookupValue] = useState('');
  const [lookupErr, setLookupErr] = useState<'invalid' | 'account' | 'vanity' | null>(null);
  const [resolvingVanity, setResolvingVanity] = useState(false);
  const wrapRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const focusCard = useActiveFocus(accountId);
  const focusHistory = useFocusChecks(focusCard?.id ?? null);
  const focusArchiveList = useFocusArchive();
  const allFocusChecks = useAllFocusChecks();
  const reviewed = useMemo(() => reviewedMatches(), [user.reviewedMeta, accountId]);
  const seen = seenUntilForAccount(accountId, user);

  useEffect(() => {
    setTrendRole('all');
  }, [accountId]);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setRecentErr(null);
    setRecent(null);
    setProfile(null);
    setTrends(null);

    void Promise.resolve(fetchPlayerProfile(accountId, signal)).then((pr) => {
      if (signal?.aborted || !pr) return;
      setProfile(pr);
      updateAccountProfile(accountId, pr);
    }).catch(() => {});

    void Promise.resolve(fetchPlayerTrends(accountId, signal)).then((tr) => {
      if (!signal?.aborted) setTrends(tr ?? null);
    }).catch(() => {});

    try {
      const r = await fetchRecentMatches(accountId, signal);
      if (!signal?.aborted) setRecent(r);
    } catch (e) {
      if ((e as Error).name === 'AbortError' || signal?.aborted) return;
      setRecentErr(e instanceof CoachApiError ? e.message : String(e));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    const ac = new AbortController();
    void load(ac.signal);
    return () => ac.abort();
  }, [load]);

  const matches = recent?.matches ?? [];
  const latest = matches[0] ?? null;
  const latestReviewed = latest ? reviewed.has(String(latest.match_id)) : false;
  const nextUnreviewed = useMemo(
    () => (latestReviewed ? matches.slice(1).find((m) => !reviewed.has(String(m.match_id))) ?? null : null),
    [latestReviewed, matches, reviewed],
  );

  // Accountless cards (genuinely unknown ownership, e.g. pinned on another player's match)
  // stay unassigned and never drift across linked accounts when switching primary.
  const isFocusOwned = Boolean(focusCard && focusCardBelongsToAccount(focusCard, accountId));
  const ownedFocus = isFocusOwned ? focusCard : null;

  const focusTally = useMemo(() => {
    if (!ownedFocus || focusHistory.length === 0) return null;
    const latestByMatch = new Map<string, typeof focusHistory[number]>();
    for (const c of focusHistory) {
      const k = `${c.matchId}:${c.hero}`;
      const prev = latestByMatch.get(k);
      if (!prev || c.checkedAt >= prev.checkedAt) latestByMatch.set(k, c);
    }
    const list = [...latestByMatch.values()];
    return {
      total: list.length,
      practiced: list.filter((c) => c.verdict === 'practiced').length,
      checkedMatchIds: new Set(list.map((c) => c.matchId)),
    };
  }, [ownedFocus, focusHistory]);

  const canCheckLatestAgainstFocus = Boolean(
    ownedFocus
    && latest
    && Number.isFinite(ownedFocus.fromMatch)
    && ownedFocus.fromMatch > 0
    && latest.match_id > ownedFocus.fromMatch
    && !(focusTally?.checkedMatchIds.has(latest.match_id)),
  );

  const practiceLog = useMemo(
    () => summarizePracticeLog(focusArchiveList, allFocusChecks, {
      accountId,
      lang,
      activeCard: ownedFocus,
    }),
    [focusArchiveList, allFocusChecks, accountId, lang, ownedFocus],
  );

  const filteredMatches = useMemo(() => matches.filter((m) => {
    if (filter === 'unreviewed' && reviewed.has(String(m.match_id))) return false;
    if (filter === 'ranked' && !m.ranked) return false;
    return true;
  }).slice(0, COCKPIT_RECENT_LIMIT), [matches, filter, reviewed]);

  const displayName = profile?.name ?? activeAccount?.personaName ?? null;
  const avatarUrl = profile?.avatar ?? activeAccount?.avatarUrl ?? null;
  const rankLabel = formatRankTier(profile?.rank_tier ?? activeAccount?.rankTier, lang);

  const detected = useMemo(() => {
    if (lookupMode === 'match') return detectSmartInput(lookupValue);
    const r = parseAccountInput(lookupValue);
    return r.ok ? { kind: 'account' as const, id: r.accountId } : { kind: 'none' as const };
  }, [lookupMode, lookupValue]);

  const tryVanity = async (raw: string) => {
    const vanity = extractVanityName(raw);
    if (!vanity) { setLookupErr('vanity'); return; }
    setResolvingVanity(true);
    try {
      const id = await resolveVanityAccount(vanity);
      if (id) { navigate(`/p/${id}?lang=${lang}`); return; }
      setLookupErr('vanity');
    } finally {
      setResolvingVanity(false);
    }
  };

  const handleLookup = (e: React.FormEvent) => {
    e.preventDefault();
    if (resolvingVanity) return;
    if (lookupMode === 'account') {
      const a = parseAccountInput(lookupValue);
      if (a.ok) { navigate(`/p/${a.accountId}?lang=${lang}`); return; }
      if (a.reason === 'vanity') { void tryVanity(lookupValue); return; }
      setLookupErr('account');
      return;
    }
    const r = detectSmartInput(lookupValue);
    if (r.kind === 'match') { navigate(`/r/${r.id}?lang=${lang}`); return; }
    if (r.kind === 'account') { navigate(`/p/${r.id}?lang=${lang}`); return; }
    if (r.kind === 'vanity') { void tryVanity(lookupValue); return; }
    setLookupErr('invalid');
  };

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

  const trendCards = useMemo(() => {
    if (!activeTrendScope || activeTrendScope.games_parsed <= 0) return [];
    const cards: { k: string; v: string; sub: string; traj?: FormattedTrajectoryBadge | null }[] = [];
    const secU = lang === 'zh' ? '秒' : lang === 'ru' ? 'с' : 's';
    const minU = lang === 'zh' ? '分' : lang === 'ru' ? 'м' : 'm';
    const trajOf = (key: TrendTrajectoryKey): FormattedTrajectoryBadge | null =>
      formatTrajectoryBadge(key, activeTrendScope.trajectory?.[key], lang);
    if (activeTrendScope.laning.avg_last_hits_at_10) {
      cards.push({ k: L(T.trendsLaneCs), v: String(activeTrendScope.laning.avg_last_hits_at_10.value), sub: sampleNote(lang, activeTrendScope.laning.avg_last_hits_at_10.sample_games), traj: trajOf('lh_10m') });
    }
    if (activeTrendScope.laning.avg_deaths_before_10) {
      cards.push({ k: L(T.trendsEarlyDeaths), v: String(activeTrendScope.laning.avg_deaths_before_10.value), sub: sampleNote(lang, activeTrendScope.laning.avg_deaths_before_10.sample_games), traj: trajOf('deaths_before_10') });
    }
    if (activeTrendScope.farm_tempo.avg_idle_10_to_20_s) {
      cards.push({ k: L(T.trendsIdle), v: `${activeTrendScope.farm_tempo.avg_idle_10_to_20_s.value}${secU}`, sub: sampleNote(lang, activeTrendScope.farm_tempo.avg_idle_10_to_20_s.sample_games), traj: trajOf('idle_10_to_20_s') });
    }
    if (activeTrendScope.farm_tempo.avg_lane_gold_share_after_10) {
      cards.push({ k: L(T.trendsLaneShare), v: `${Math.round(activeTrendScope.farm_tempo.avg_lane_gold_share_after_10.value * 100)}%`, sub: sampleNote(lang, activeTrendScope.farm_tempo.avg_lane_gold_share_after_10.sample_games) });
    }
    if (activeTrendScope.fights_and_objectives.fight_participation_rate) {
      const fp = activeTrendScope.fights_and_objectives.fight_participation_rate;
      cards.push({ k: L(T.trendsFightPart), v: `${Math.round(fp.value * 100)}%`, sub: sampleNote(lang, fp.sample_games, { what: 'fights', count: fp.sample_fights }), traj: trajOf('fight_participation_rate') });
    }
    if (activeTrendScope.fights_and_objectives.post_won_fight_objective_rate) {
      const pf = activeTrendScope.fights_and_objectives.post_won_fight_objective_rate;
      cards.push({ k: L(T.trendsPostFightObj), v: `${Math.round(pf.value * 100)}%`, sub: sampleNote(lang, pf.sample_games, { what: 'won_fights', count: pf.sample_fights }) });
    }
    if (activeTrendScope.wards) {
      cards.push({
        k: L(T.trendsObsMed),
        v: `${activeTrendScope.wards.median_observer_lifespan_s}${secU}`,
        sub: sampleNote(lang, activeTrendScope.wards.sample_games, { what: 'observers', count: activeTrendScope.wards.sample_observers }),
        traj: trajOf('obs_median_lifespan_s'),
      });
    }
    const bkb = activeTrendScope.key_items?.black_king_bar;
    if (bkb && bkb.sample_games > 0) {
      cards.push({
        k: L(T.trendsBkb),
        v: `${Math.round(bkb.hold_rate * 100)}%${bkb.median_first_held_min != null ? ` · ${bkb.median_first_held_min}${minU}` : ''}`,
        sub: heldNote(lang, bkb.held_games, bkb.sample_games),
      });
    }
    if (activeTrendScope.buyback_discipline.late_deaths_without_buyback_per_late_game) {
      const lb = activeTrendScope.buyback_discipline.late_deaths_without_buyback_per_late_game;
      cards.push({ k: L(T.trendsLateNoBb), v: perGame(lang, lb.value), sub: sampleNote(lang, lb.sample_games), traj: trajOf('late_deaths_no_buyback_rate') });
    }
    return cards;
  }, [activeTrendScope, lang, L]);

  return (
    <section ref={wrapRef} className="ck" aria-label={L(T.eyebrow)}>
      <div className="ck-head">
        <div className="ck-ident">
          {avatarUrl
            ? <SafeImg src={avatarUrl} alt="" className="pl-avatar ck-avatar" />
            : <span className="ck-avatar ck-avatar--blank" aria-hidden="true">{(displayName ?? '#').slice(0, 1).toUpperCase()}</span>}
          <div>
            <p className="cx-eyebrow pl-eyebrow-row">
              <span>{L(T.eyebrow)}</span>
              <span className="pl-owner-pill is-mine">
                {L(runtime.surface === 'dsh' ? T.dshTag : T.localTag)}
              </span>
              {rankLabel && <span className="pl-rank-pill">{rankLabel}</span>}
            </p>
            <h1 className="ck-title">
              {displayName ?? `#${accountId}`}
              {displayName && <span className="ck-id cx-mono">#{accountId}</span>}
              {activeAccount?.label && <span className="ac-pill is-label">{activeAccount.label}</span>}
            </h1>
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
          <p className="cx-eyebrow">{L(T.latestEyebrow)}</p>
          {loading ? (
            <p className="ck-muted" role="status">{L(T.loadingRecent)}</p>
          ) : recentErr ? (
            <div className="ck-empty">
              <p className="ck-muted">{L(T.recentError)}</p>
              <button type="button" className="cx-ghost" onClick={() => void load()}>{L(T.retry)}</button>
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
                    {seen != null && (latest.start_time ?? 0) > seen && (
                      <span className="cx-tag cx-tag--new">{L(T.newTag)}</span>
                    )}
                    {latestReviewed && <span className="cx-tag">{L(T.reviewedTag)}</span>}
                  </div>
                  <p className="ck-latest-meta">
                    {[
                      latest.mode ? L(latest.mode) : null,
                      latest.ranked ? L(T.ranked) : null,
                      latest.duration != null ? clock(latest.duration) : null,
                      latest.start_time ? new Date(latest.start_time * 1000).toLocaleDateString(lang === 'zh' ? 'zh-CN' : lang === 'ru' ? 'ru-RU' : 'en-US') : null,
                    ].filter(Boolean).join(' · ')}
                  </p>
                </div>
              </div>
              <div className="ck-card-actions">
                <Link to={matchUrl(latest, lang)} className="cx-patch-cta ck-primary-cta">
                  {latestReviewed ? L(T.viewReview) : L(T.latestCta)}
                </Link>
                {nextUnreviewed && (
                  <Link to={matchUrl(nextUnreviewed, lang)} className="ck-secondary-link">
                    {L(T.nextUnreviewed)}: {nextUnreviewed.hero[lang] ?? nextUnreviewed.hero.en} →
                  </Link>
                )}
              </div>
            </>
          )}
        </article>

        {/* Card 2: Active next-game focus card */}
        <article className={`ck-card ck-card--focus ${ownedFocus ? 'has-focus' : ''}`}>
          <div className="ck-card-head">
            <p className="cx-eyebrow">
              {L(T.focusEyebrow)}
              {ownedFocus && ownedFocus.fromMatch > 0 && (
                <>
                  {' · '}
                  <Link to={`/r/${ownedFocus.fromMatch}?lang=${lang}`}>
                    {L(T.focusFrom).replace('{id}', String(ownedFocus.fromMatch))}
                  </Link>
                </>
              )}
            </p>
            {ownedFocus && (
              <button type="button" className="cx-linkbtn" onClick={() => clearFocusCard(accountId)}>
                {L(T.clear)}
              </button>
            )}
          </div>
          {ownedFocus ? (
            <>
              <p className="ck-focus-title"><strong>{ownedFocus.title}</strong></p>
              <p className="ck-focus-line">{ownedFocus.cue} → {ownedFocus.action}</p>
              <p className="ck-muted">
                {focusTally
                  ? L(T.focusTally).replace('{n}', String(focusTally.total)).replace('{ok}', String(focusTally.practiced))
                  : L(T.focusPending)}
              </p>
              {canCheckLatestAgainstFocus && latest && (
                <div className="ck-card-actions">
                  <Link to={matchUrl(latest, lang)} className="ck-focus-cta">
                    {L(T.focusCheckLatest)} →
                  </Link>
                </div>
              )}
            </>
          ) : (
            <div className="ck-empty">
              <p className="ck-focus-title"><strong>{L(T.focusEmptyTitle)}</strong></p>
              <p className="ck-muted">{L(T.focusEmptyBody)}</p>
            </div>
          )}
        </article>
      </div>

      {/* Compact match / other-player lookup bar (the page's single textbox) */}
      <div className="ck-lookup">
        <div className="ck-lookup-top">
          <div className="hm-mode ck-mode" role="radiogroup" aria-label={L(T.lookupLabel)}>
            {(['match', 'account'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={lookupMode === m}
                className={lookupMode === m ? 'is-on' : ''}
                onClick={() => { setLookupMode(m); setLookupErr(null); inputRef.current?.focus(); }}
              >
                {L(m === 'match' ? T.modeMatch : T.modeAccount)}
              </button>
            ))}
          </div>
          <Link to={`/r/${SAMPLE_REPLAY_MATCH}?hero=beastmaster&lang=${lang}`} className="hm-sample-link">
            {L(T.liveSample)} →
          </Link>
        </div>

        <form className="cx-search ck-search" onSubmit={handleLookup}>
          <input
            ref={inputRef}
            value={lookupValue}
            inputMode="text"
            aria-label={L(lookupMode === 'match' ? T.matchPlaceholder : T.accountPlaceholder)}
            placeholder={L(lookupMode === 'match' ? T.matchPlaceholder : T.accountPlaceholder)}
            onChange={(e) => { setLookupValue(e.target.value); setLookupErr(null); }}
          />
          {lookupValue.length > 0 && (
            <button
              type="button"
              className="cx-input-clear"
              aria-label={L(T.clearInput)}
              onClick={() => { setLookupValue(''); setLookupErr(null); inputRef.current?.focus(); }}
            >
              ✕
            </button>
          )}
          <button type="submit" className="hm-submit" disabled={resolvingVanity}>
            {resolvingVanity ? L(T.resolving) : detected.kind === 'account' || lookupMode === 'account' ? L(T.showRecent) : L(T.review)}
          </button>
        </form>
        {lookupErr && (
          <p className="cx-err" role="alert">
            {L(lookupErr === 'vanity' ? T.vanityErr : lookupErr === 'account' ? T.invalidAccount : T.invalidMatch)}
          </p>
        )}
      </div>

      {/* Habits Snapshot & Practice Log */}
      {hasAnyDisplayableTrends && activeTrendScope && (
        <section className="pl-trends ck-trends" aria-label={L(T.trendsTitle)}>
          <div className="pl-trends-head">
            <h2 className="cx-eyebrow">{L(T.trendsTitle)}</h2>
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

      {(practiceLog.totalCards > 0 || practiceLog.totalChecks > 0) && (
        <section className="ck-practice" aria-label={L(T.practiceTitle)}>
          <div className="pl-trends-head">
            <h2 className="cx-eyebrow">{L(T.practiceTitle)}</h2>
            <span className="pl-practice-meta">
              {practiceLog.totalChecks > 0
                ? L(T.practiceMeta)
                  .replace('{cards}', String(practiceLog.totalCards))
                  .replace('{checks}', String(practiceLog.totalChecks))
                  .replace('{ok}', String(practiceLog.verdicts.practiced))
                : L(T.practiceNoChecks).replace('{cards}', String(practiceLog.totalCards))}
            </span>
          </div>
          {practiceLog.recentChecks.length > 0 && (
            <ul className="pl-practice-checks">
              {practiceLog.recentChecks.slice(0, 3).map((c) => (
                <li key={`${c.focusId}:${c.matchId}:${c.hero}`} className="pl-practice-check">
                  <span className={`pl-practice-verdict is-${c.verdict}`}>{L(T.focusVerdict[c.verdict])}</span>
                  <div className="pl-practice-check-copy">
                    <Link to={`/r/${c.matchId}?hero=${encodeURIComponent(c.hero)}&lang=${lang}`} className="pl-practice-link">
                      #{c.matchId} · {c.focusTitle || L(T.focusDomains[c.domain] ?? T.focusDomains.fight_positioning_and_spells)}
                    </Link>
                    {c.commentary && <p className="pl-practice-note">{c.commentary}</p>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Recent matches preview (shown when there are additional matches beyond the featured latest card) */}
      {matches.length > 1 && (
        <section className="ck-recent" aria-label={L(T.recentSection)}>
          <div className="ck-recent-top">
            <h2 className="cx-eyebrow">{L(T.recentSection)}</h2>
            <div className="cx-filter-bar" role="group" aria-label={L(T.recentSection)}>
              {([
                ['all', T.filterAll],
                ['unreviewed', T.filterUnreviewed],
                ['ranked', T.filterRanked],
              ] as const).map(([id, label]) => (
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
              {filteredMatches.map((m) => (
                <li key={m.match_id}>
                  <Link to={matchUrl(m, lang)} className="cx-recent-row">
                    {m.hero.icon ? <SafeImg src={m.hero.icon} alt="" className="cx-recent-icon" /> : <span className="cx-recent-icon" />}
                    <span className="cx-recent-hero">
                      {m.hero[lang] ?? m.hero.en}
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
                        m.start_time ? new Date(m.start_time * 1000).toLocaleDateString(lang === 'zh' ? 'zh-CN' : lang === 'ru' ? 'ru-RU' : 'en-US') : null,
                      ].filter(Boolean).join(' · ')}
                    </span>
                  </Link>
                </li>
              ))}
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
