import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  CoachApiError,
  fetchPatchNews,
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
import { extractVanityName, parseAccountInput, reviewedMatches } from './accountInput';
import type { Bi, Finding, RecentMatch, RecentMatches } from './types';
import { SafeImg, clock, useLang, type Lang } from './ui';
import { AccessModes, HowItWorks } from './HomeBlocks';
import { AUTHOR_EMAIL, AUTHOR_X_URL, GITHUB_ISSUES_URL, HomeFeedback } from './HomeFeedback';
import { accessSnippets } from './accessSnippets';
import { QuickJump, detectSmartInput } from './QuickJump';
import { CURRENT_PATCH, SHIPPED_NEWS, itemIcon, readPatchNews, type PatchNews as PatchNewsData } from './patch';
import { PatchAdvisor } from '../patch/PatchAdvisor';
import {
  backfillFocusAccount,
  clearFocusCard,
  summarizePracticeLog,
  useActiveFocus,
  useAllFocusChecks,
  useFocusArchive,
  useFocusChecks,
  verifiedMatchHeroes,
  type FocusDomain,
  type FocusVerdict,
} from './goalStore';
import { useCanGoBack } from './panelHistory';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { OwnModelBanner, OwnModelCallout } from './OwnModel';
import { MyCockpit } from './MyCockpit';
import { useFlags } from '../v2/FlagsProvider';
import { PosterHomeLead, SamplePosters, WaysFold } from './PosterHome';
import { AccountMenu } from '../user/AccountMenu';
import { formatRankTier } from '../user/rankTier';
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
import { MAX_LINKED_ACCOUNTS, type PlayerProfile } from '../user/types';
import '../styles/tokens.css';
import './coach.css';
import './cards.css';

const EXAMPLE_MATCH = '9091400302';
const SAMPLE_REPLAY_MATCH = '9100904020';

export { SafeImg };

const UI = {
  tagline: { en: 'A Dota 2 coach that watches the replay.', zh: '看录像复盘的 Dota 2 教练。', ru: 'Тренер по Dota 2, который смотрит ваш реплей.' },
  heroTitle: { en: 'Paste a match.\nGet a coach’s read.', zh: '贴一场比赛，\n得到一份教练复盘。', ru: 'Вставьте матч.\nПолучите разбор тренера.' },
  placeholder: { en: 'Match ID or OpenDota / Dotabuff / STRATZ link', zh: '比赛 ID，或 OpenDota / Dotabuff / STRATZ 链接', ru: 'ID матча или ссылка OpenDota / Dotabuff / STRATZ' },
  review: { en: 'Review', zh: '开始复盘', ru: 'Разобрать' },
  clearInput: { en: 'Clear input', zh: '清空输入', ru: 'Очистить поле' },
  invalid: { en: 'That does not look like a match ID.', zh: '这看起来不是一个比赛 ID。', ru: 'Это не похоже на ID матча.' },
  tryExample: { en: 'Try an example', zh: '试试示例', ru: 'Попробовать пример' },
  liveSample: { en: 'Sample review', zh: '查看真实复盘样本', ru: 'Пример разбора' },
  detectedMatch: { en: 'Detected match #{id}', zh: '已识别为比赛 #{id}', ru: 'Распознан матч #{id}' },
  detectedAccount: { en: 'Detected Steam account {id} — opens recent games', zh: '已识别为 Steam 账号 {id}，将打开最近比赛', ru: 'Распознан аккаунт Steam {id} — откроются недавние игры' },
  useAccount: { en: 'No match ID? Use your Steam friend code', zh: '找不到比赛 ID？用 Steam 好友码', ru: 'Нет ID матча? Используйте код друга Steam' },
  orAccount: { en: 'Your Steam friend code — we list your recent games:', zh: '输入你的 Steam 好友码，列出你最近的比赛：', ru: 'Ваш код друга Steam — покажем список недавних игр:' },
  accountPlaceholder: { en: 'Friend code, SteamID64 or profile link', zh: '好友码、SteamID64 或个人资料链接', ru: 'Код друга, SteamID64 или ссылка на профиль' },
  showRecent: { en: 'Show my games', zh: '列出我的比赛', ru: 'Показать матчи' },
  accountInvalid: { en: 'That is not a friend code. In Dota 2 or Steam, open your profile: the friend code is the number under your name.', zh: '这不是好友码。在 Dota 2 或 Steam 里打开你的个人资料，名字下面那串数字就是好友码。', ru: 'Это не код друга. Откройте профиль в Dota 2 или Steam — число под ником и есть код друга.' },
  accountVanity: { en: 'Custom Steam URLs can’t be looked up. Paste your friend code or a steamcommunity.com/profiles/… link instead.', zh: '自定义的 Steam 链接没法查询。请改贴好友码，或 steamcommunity.com/profiles/… 形式的链接。', ru: 'Персональные ссылки Steam не поддерживаются. Вставьте код друга или ссылку вида steamcommunity.com/profiles/…' },
  myGames: { en: 'My recent games', zh: '我的最近比赛', ru: 'Мои недавние игры' },
  myGamesShort: { en: 'My games', zh: '我的比赛', ru: 'Мои игры' },
  recentTitle: { en: 'Your recent games', zh: '你最近的比赛', ru: 'Ваши недавние игры' },
  recentSub: { en: 'Pick a game — the review opens on your hero.', zh: '选一场，复盘会直接打开你的英雄。', ru: 'Выберите игру — разбор откроется сразу для вашего героя.' },
  statGames: { en: 'Matches', zh: '最近场次', ru: 'Матчи' },
  statRecord: { en: 'Win rate', zh: '近期胜率', ru: 'Винрейт' },
  statKda: { en: 'Avg KDA', zh: '场均 KDA', ru: 'Средний KDA' },
  trendsTitle: { en: 'Recent habits snapshot', zh: '近期习惯快照', ru: 'Срез игровых привычек' },
  trendsBasedOn: { en: 'Based on {n} parsed replays', zh: '基于已解析的 {n} 场录像', ru: 'На основе {n} разобранных реплеев' },
  trendsSmallSample: { en: 'Parse 3+ recent matches for stable multi-game patterns.', zh: '再复盘至 3 场以上，跨场趋势会更稳定。', ru: 'Разберите 3+ недавних матча для стабильных трендов.' },
  trendsLaneCs: { en: '10:00 avg CS', zh: '10:00 场均补刀', ru: 'Ср. крипы к 10:00' },
  trendsEarlyDeaths: { en: '0–10m avg deaths', zh: '前 10 分场均阵亡', ru: 'Смерти до 10:00' },
  trendsIdle: { en: '10–20m avg idle', zh: '10–20 分场均空转', ru: 'Простой 10–20 м' },
  trendsLaneShare: { en: 'Post-10m lane gold', zh: '10 分后线兵收入占比', ru: 'Золото с линий (10+)' },
  trendsFightPart: { en: 'Fight participation', zh: '团战参战率', ru: 'Участие в драках' },
  trendsPostFightObj: { en: 'Won fight → objective', zh: '赢团 120s 转目标率', ru: 'Драка → объект (120с)' },
  trendsObsMed: { en: 'Obs median lifespan', zh: '假眼中位存活', ru: 'Медиана обсов' },
  trendsBkb: { en: 'BKB hold & median', zh: 'BKB 出装率与中位时间', ru: 'БКБ: частота и тайминг' },
  trendsLateNoBb: { en: '30m+ deaths w/o BB', zh: '30 分后无买活阵亡', ru: 'Смерти 30+ без байбэка' },
  trendsDirHigher: { en: '↑ Higher is better', zh: '↑ 越高越好', ru: '↑ Выше — лучше' },
  trendsDirLower: { en: '↓ Lower is better', zh: '↓ 越低越好', ru: '↓ Ниже — лучше' },
  trendsRoleLabel: { en: 'Filter habits by role', zh: '按位置筛选习惯', ru: 'Фильтр привычек по роли' },
  trendsRoleAll: { en: 'All', zh: '全部', ru: 'Все' },
  trendsRoleCore: { en: 'Core ({n})', zh: '核心 ({n})', ru: 'Кор ({n})' },
  trendsRoleSupport: { en: 'Support ({n})', zh: '辅助 ({n})', ru: 'Саппорт ({n})' },
  trendsRoleEmpty: {
    en: 'No displayable habit metrics in cached replays for this role yet.',
    zh: '该位置已缓存的录像里暂时没有可展示的习惯指标。',
    ru: 'В сохранённых реплеях для этой роли пока нет метрик привычек.',
  },
  recentEmpty: {
    en: 'No public games for this account. If it is yours, turn on “Expose Public Match Data” in Dota 2’s settings, play a game, then come back.',
    zh: '这个账号没有公开的比赛。如果是你的账号，请在 Dota 2 设置里打开「公开比赛数据」（Expose Public Match Data），打完一局再回来。',
    ru: 'У этого аккаунта нет открытых матчей. Если это ваш аккаунт, включите «Общедоступная история матчей» в настройках Dota 2, сыграйте игру и вернитесь.',
  },
  recentFilterAll: { en: 'All', zh: '全部', ru: 'Все' },
  recentFilterUnreviewed: { en: 'Unreviewed', zh: '未复盘', ru: 'Без разбора' },
  recentFilterRanked: { en: 'Ranked', zh: '天梯', ru: 'Рейтинг' },
  recentLimited: { en: 'OpenDota is unavailable right now, so this list comes from Steam: results, K/D/A and game length are not shown. Open a game to review it.', zh: 'OpenDota 暂时不可用，这份列表来自 Steam：暂不显示胜负、KDA 和比赛时长。点开任意一场即可复盘。', ru: 'OpenDota сейчас недоступна, список получен из Steam: исход, KDA и длительность не показаны. Откройте любой матч для разбора.' },
  recentFilterEmpty: { en: 'No recent games match this filter.', zh: '当前筛选条件下没有比赛。', ru: 'Нет матчей, подходящих под фильтр.' },
  notMe: { en: 'Not you? Forget this account', zh: '不是你？忘掉这个账号', ru: 'Не вы? Забыть аккаунт' },
  myPrimaryTag: { en: 'My account', zh: '我的主账号', ru: 'Мой аккаунт' },
  myAltTag: { en: 'My linked account', zh: '我的小号', ru: 'Мой доп. аккаунт' },
  publicViewTag: { en: 'Public profile', zh: '公开查看', ru: 'Публичный профиль' },
  setAsMine: { en: 'This is me — set as my account', zh: '这是我，设为我的账号', ru: 'Это я — сделать моим' },
  addAsAlt: { en: 'Add to my accounts', zh: '添加为我的账号', ru: 'Добавить в мои аккаунты' },
  makePrimary: { en: 'Set as primary', zh: '设为主账号', ru: 'Сделать основным' },
  removeAccount: { en: 'Remove account', zh: '移除此账号', ru: 'Удалить аккаунт' },
  accountLimitHint: { en: 'Up to {max} linked accounts reached', zh: '已达最多 {max} 个关联账号上限', ru: 'Достигнут лимит: {max} аккаунтов' },
  resolvingVanity: { en: 'Looking up Steam URL…', zh: '正在解析 Steam 自定义链接…', ru: 'Поиск ссылки Steam…' },
  latestTitle: { en: 'Your latest game', zh: '你刚打完的那局', ru: 'Ваша последняя игра' },
  latestCta: { en: 'Review it', zh: '复盘这局', ru: 'Разобрать' },
  allRecent: { en: 'All recent games', zh: '全部最近比赛', ru: 'Все недавние игры' },
  reviewedTag: { en: 'Reviewed', zh: '已复盘', ru: 'Разобрано' },
  newTag: { en: 'New', zh: '新', ru: 'Новое' },
  back: { en: 'Back', zh: '返回', ru: 'Назад' },
  goalClear: { en: 'Clear', zh: '取消', ru: 'Сбросить' },
  focusCardTitle: { en: 'Next-game focus card', zh: '当前下局练习课题', ru: 'Фокус на следующую игру' },
  focusCardFrom: { en: 'pinned from match #{id}', zh: '来自 #{id} 复盘', ru: 'из разбора #{id}' },
  focusCardTally: { en: 'Checked {n} follow-up match(es): {ok} practiced', zh: '已检验 {n} 场后续对局：到位 {ok} 场', ru: 'Проверено матчей: {n} (выполнено: {ok})' },
  focusCardPending: { en: 'Open any newer parsed match to run a quick scenario check.', zh: '打开任意新对局的复盘页，即可一键检验本局是否执行到位。', ru: 'Откройте новый разобранный матч, чтобы проверить фокус.' },
  practiceLogTitle: { en: 'Practice log', zh: '跨场练习成长日志', ru: 'Дневник практики' },
  practiceLogSummary: { en: '{cards} focus card(s) · {checks} check(s) · {ok} practiced', zh: '累计 {cards} 个课题 · 检验 {checks} 场 · 到位 {ok} 场', ru: 'Фокусов: {cards} · проверок: {checks} · выполнено: {ok}' },
  practiceLogSummaryNoChecks: { en: '{cards} focus card(s) saved · check any newer match to track progress', zh: '已沉淀 {cards} 个练习课题 · 打开新对局即可检验执行进度', ru: 'Сохранено фокусов: {cards} · откройте новый матч для проверки' },
  practiceLogDomains: { en: 'By skill area', zh: '分维度练习统计', ru: 'По направлениям' },
  practiceLogRecent: { en: 'Recent match checks', zh: '最近对局检验记录', ru: 'Недавние проверки' },
  practiceLogDomainCounts: { en: '{ok}/{n} practiced', zh: '{ok}/{n} 到位', ru: '{ok}/{n} выполнено' },
  practiceLogCardOnly: { en: '{cards} card(s) · pending check', zh: '{cards} 个课题 · 待检验', ru: 'Фокусов: {cards} · не проверено' },
  focusVerdict: {
    practiced: { en: 'Practiced', zh: '已执行到位', ru: 'Выполнено' },
    needs_work: { en: 'Needs work', zh: '仍需强化', ru: 'Нужна работа' },
    not_triggered: { en: 'Not triggered', zh: '未触发', ru: 'Не проявилось' },
  } as Record<FocusVerdict, Bi>,
  focusDomains: {
    laning_trading: { en: 'Laning & trading', zh: '对线与换血', ru: 'Лайнинг и размен' },
    early_rotation: { en: 'Early rotation', zh: '前期支援游走', ru: 'Ранние ротации' },
    midgame_farm_tempo: { en: 'Midgame farm tempo', zh: '中期发育节奏', ru: 'Темп фарма в мидгейме' },
    fight_positioning_and_spells: { en: 'Fight positioning & spells', zh: '团战站位与技能', ru: 'Позиция и кнопки в драке' },
    item_timing_and_answer: { en: 'Item timing & answers', zh: '出装节奏与针对', ru: 'Тайминги и контр-предметы' },
    warding_and_smokes: { en: 'Warding & smokes', zh: '视野与开雾', ru: 'Варды и смоки' },
    post_fight_objectives: { en: 'Post-fight objectives', zh: '赢团转目标', ru: 'Объекты после драки' },
    buyback_discipline: { en: 'Buyback discipline', zh: '买活纪律', ru: 'Дисциплина байбэка' },
  } as Record<FocusDomain, Bi>,
  win: { en: 'Win', zh: '胜', ru: 'Победа' },
  loss: { en: 'Loss', zh: '负', ru: 'Поражение' },
  patchEyebrow: { en: 'New patch', zh: '新版本', ru: 'Новый патч' },
  patchTitle: { en: 'Patch {v} is live', zh: '{v} 版本已上线', ru: 'Вышел патч {v}' },
  patchNewItems: { en: 'New items', zh: '新装备', ru: 'Новые предметы' },
  patchNotes: { en: 'Full patch notes', zh: '完整更新日志', ru: 'Полный патчноут' },
  patchUpdate: { en: 'Update {v}', zh: '{v} 更新', ru: 'Обновление {v}' },
  patchUpdateChanges: { en: '{h} heroes, {i} items changed', zh: '{h} 位英雄、{i} 件物品调整', ru: 'изменено героев: {h}, предметов: {i}' },
  patchForCoach: { en: 'For your review', zh: '对复盘的影响', ru: 'Для ваших разборов' },
  patchCta: { en: 'Review your first {v} game', zh: '复盘你的第一场 {v}', ru: 'Разобрать первый матч в {v}' },
  patchMore: { en: 'Key changes & impact on reviews', zh: '查看核心改动与对复盘的影响', ru: 'Ключевые изменения и влияние на разборы' },
  loading: { en: 'Reading the match…', zh: '正在读取比赛…', ru: 'Загрузка матча…' },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы' },
  victory: { en: 'victory', zh: '胜利', ru: 'победа' },
  pick: { en: 'Which hero were you?', zh: '你玩的是哪个英雄？', ru: 'На каком герое вы играли?' },
  pickSub: { en: 'Pick one to get a review written for that seat.', zh: '选一个英雄，复盘会针对这个位置来写。', ru: 'Выберите героя для персонального разбора.' },
  rosterExpand: { en: 'Full 10-player items', zh: '展开 10 人详情', ru: 'Предметы всех 10 игроков' },
  rosterCompact: { en: 'Hide the items', zh: '收起 10 人详情', ru: 'Скрыть предметы' },
  askQuick: { en: 'Ask coach', zh: '追问教练', ru: 'Спросить тренера' },
  verdictEyebrow: { en: 'Biggest lever', zh: '本局核心结论', ru: 'Главный вывод' },
  coachRead: { en: 'Coach’s read', zh: '教练结论', ru: 'Вывод тренера' },
  forYou: { en: 'For you', zh: '你的问题', ru: 'Для вас' },
  forTeam: { en: 'For your team', zh: '全队的问题', ru: 'Для команды' },
  wentWell: { en: 'What went right', zh: '做得好的地方', ru: 'Что получилось хорошо' },
  doNext: { en: 'What to do', zh: '怎么做', ru: 'Что делать' },
  role: { en: 'Seat', zh: '位置', ru: 'Позиция' },
  roleInferred: { en: 'Inferred from farm — lanes unknown until parsed.', zh: '按经济推断——解析前不知道分路。', ru: 'Определено по фарму — линии неизвестны до разбора.' },
  roleLanes: { en: 'Inferred from lanes and farm.', zh: '按分路和经济推断。', ru: 'Определено по линиям и фарму.' },
  roleUser: { en: 'Set by you.', zh: '由你指定。', ru: 'Указано вами.' },
  fixRole: { en: 'Wrong seat? Set it:', zh: '位置不对？手动指定：', ru: 'Неверная позиция? Укажите:' },
  vsHero: { en: 'vs. other games on this hero', zh: '对比同英雄的其他对局', ru: 'по сравнению с другими играми на герое' },
  items: { en: 'Final items', zh: '终局装备', ru: 'Итоговые предметы' },
  matchups: { en: 'Matchups', zh: '对位', ru: 'Матчапы' },
  threats: { en: 'What the enemy brought', zh: '对方阵容的威胁', ru: 'Угрозы пика врага' },
  timeline: { en: 'Key item timings', zh: '关键装备时间', ru: 'Тайминги ключевых предметов' },
  deaths: { en: 'Deaths', zh: '阵亡记录', ru: 'Смерти' },
  caught: { en: 'caught', zh: '被抓', ru: 'пойман' },
  fight: { en: 'in a fight', zh: '团战中', ru: 'в драке' },
  notHeroTitle: { en: 'No hero got the kill: tower, creeps or neutrals', zh: '击杀者不是英雄：防御塔、小兵或野怪', ru: 'Убил не герой: башня, крипы или нейтралы' },
  converted: { en: '→ objective lost', zh: '→ 丢了目标', ru: '→ потерян объект' },
  cantSee: { en: 'Not parsed yet — here is what we can’t see', zh: '比赛尚未解析——以下内容暂时看不到', ru: 'Матч ещё не разобран — вот чего мы не видим' },
  cantSeeSub: {
    en: 'OpenDota has not parsed the replay. The read above uses end-of-game data only. Parsing usually takes a few minutes while the replay is still available.',
    zh: 'OpenDota 还没有解析这场录像，上面的结论只用了终局数据。录像仍可下载时，解析通常需要几分钟。',
    ru: 'OpenDota ещё не разобрала реплей. Выводы выше основаны только на итоговой статистике.',
  },
  partialGaps: { en: 'This parse does not include', zh: '这次解析未包含', ru: 'В этом разборе отсутствуют' },
  parseBtn: { en: 'Parse this match', zh: '解析这场比赛', ru: 'Разобрать матч' },
  parsePending: { en: 'Parse requested — checking every 20 seconds…', zh: '已提交解析——每 20 秒检查一次…', ru: 'Разбор запрошен — проверяем каждые 20 с…' },
  parseThrottled: { en: 'Too many parse requests right now. Try again in a minute.', zh: '解析请求太多，请一分钟后再试。', ru: 'Слишком много запросов разбора. Попробуйте через минуту.' },
  parseFailed: { en: 'OpenDota could not take the request. The replay may have expired.', zh: 'OpenDota 没有接受请求，录像可能已过期。', ru: 'OpenDota не приняла запрос. Возможно, реплей уже устарел.' },
  parsedReady: { en: 'Full parse is ready — the review now includes laning, deaths and the gold graph.', zh: '解析完成——复盘已加入对线、阵亡与经济曲线。', ru: 'Полный разбор готов — добавлены линии, смерти и график золота.' },
  parseFailedSelf: { en: 'The parse did not go through. Try again in a minute.', zh: '解析没有成功，请一分钟后再试。', ru: 'Разбор не удался. Попробуйте через минуту.' },
  parseGone: { en: 'Valve no longer has this replay (replays are kept about two weeks), so this match cannot be parsed.', zh: 'Valve 已不再保存这场比赛的录像（录像大约保留两周），无法解析这场比赛。', ru: 'У Valve больше нет этого реплея (они хранятся около двух недель), разобрать матч невозможно.' },
  parseGaveUp: { en: 'Still not parsed after 10 minutes. Come back later; the link keeps working.', zh: '10 分钟后仍未解析完成。稍后再来，链接一直有效。', ru: 'Спустя 10 минут разбор всё ещё не готов. Зайдите позже — ссылка останется рабочей.' },
  notFound: { en: 'OpenDota does not know this match. Check the ID — private or very new matches may not be visible yet.', zh: 'OpenDota 找不到这场比赛。请检查 ID——私密比赛或刚结束的比赛可能暂时不可见。', ru: 'OpenDota не нашла этот матч. Проверьте ID — приватные или только что завершившиеся матчи могут быть скрыты.' },
  upstream: { en: 'OpenDota did not answer in time. Try again in a moment.', zh: 'OpenDota 暂时没有响应，请稍后重试。', ru: 'OpenDota не ответила вовремя. Попробуйте чуть позже.' },
  rateLimited: { en: 'Slow down a little — too many requests from your network.', zh: '请求太频繁了，请稍等。', ru: 'Слишком много запросов с вашей сети — подождите немного.' },
  insufficient: { en: 'This match’s player data is not available yet. That is usual for a game that ended a few minutes ago: try again shortly.', zh: '这场比赛的玩家数据还没准备好。比赛刚结束的几分钟内常会这样，请稍后重试。', ru: 'Данные игроков ещё не готовы. Для только что завершённых матчей это нормально — попробуйте через пару минут.' },
  internalError: { en: 'We could not build this review. The fault is on our side, not in your match ID. Try again in a moment.', zh: '复盘生成失败。这是我们这边的问题，不是你的比赛 ID 有误。请稍后重试。', ru: 'Не удалось собрать разбор. Ошибка на нашей стороне — попробуйте чуть позже.' },
  network: { en: 'Could not reach dota2.ai. Check your connection and try again.', zh: '连不上 dota2.ai，请检查网络后重试。', ru: 'Нет связи с dota2.ai. Проверьте подключение и повторите.' },
  retry: { en: 'Try again', zh: '重试', ru: 'Повторить' },
  refreshFailed: { en: 'Could not update the report — what you see may not reflect your latest change.', zh: '报告没能更新——当前显示的可能不是你最新的选择。', ru: 'Не удалось обновить отчёт.' },
  newMatch: { en: 'Another match', zh: '换一场', ru: 'Другой матч' },
  api: { en: 'For agents and scripts', zh: '给 agent 和脚本', ru: 'Для агентов и скриптов' },
  confidence: {
    high: { en: 'high confidence', zh: '高置信', ru: 'высокая уверенность' },
    medium: { en: 'medium confidence', zh: '中等置信', ru: 'средняя уверенность' },
    low: { en: 'low confidence', zh: '低置信', ru: 'низкая уверенность' },
  } as Record<string, Bi>,
  needsParse: { en: 'needs parse', zh: '需解析', ru: 'нужен разбор' },
  noFindings: { en: 'Nothing in the data stands out for this seat.', zh: '数据里没有针对这个位置的突出问题。', ru: 'В данных нет критичных проблем для этой позиции.' },
  share: { en: 'Copy my link', zh: '复制我的链接', ru: 'Копировать ссылку' },
  shareTeam: { en: 'Send to my team', zh: '发给队友', ru: 'Отправить команде' },
  shareTeamText: {
    en: 'Our game #{id} reviewed by dota2.ai — pick your hero and see the one thing worth fixing:',
    zh: '我们那局 #{id} 的复盘（dota2.ai）——点开选你玩的英雄，看看你最该改的一件事：',
    ru: 'Разбор нашей игры #{id} на dota2.ai — выберите своего героя и посмотрите, что стоит исправить:',
  },
  teamCopied: { en: 'Link copied — paste it to your team', zh: '链接已复制，发到队伍群里吧', ru: 'Ссылка скопирована — отправьте её команде' },
  ranked: { en: 'Ranked', zh: '天梯', ru: 'Рейтинг' },
  footer: { en: 'Not affiliated with Valve. Reviews are read from the game\'s replay; scoreboards from OpenDota.', zh: '粉丝项目，与 Valve 无关。复盘读的是对局录像；记分板来自 OpenDota。', ru: 'Не связано с Valve. Разборы строятся по реплею матча; таблицы — из OpenDota.' },
  parsed: { en: 'Parsed', zh: '已解析', ru: 'Разобран' },
  fromSteamGc: { en: 'Scoreboard from Valve’s game coordinator (OpenDota unavailable): no timeline yet', zh: '数据来自 Valve 游戏协调器（OpenDota 暂不可用）：只有终局记分板，暂无时间线', ru: 'Таблица из Valve Game Coordinator (OpenDota недоступна): таймлайна пока нет' },
  fromSteamGcParsed: { en: 'Parsed by dota2.ai from Valve’s replay (OpenDota unavailable): no percentile comparison', zh: '由 dota2.ai 解析 Valve 录像（OpenDota 暂不可用）：暂无百分位对比', ru: 'Разобрано dota2.ai из реплея Valve (OpenDota недоступна): без процентилей' },
  fromStratz: { en: 'Data from STRATZ (OpenDota unavailable)', zh: '数据来自 STRATZ（OpenDota 暂不可用）', ru: 'Данные из STRATZ (OpenDota недоступна)' },
  copied: { en: 'Copied', zh: '已复制', ru: 'Скопировано' },
} satisfies Record<string, Bi | Record<string, Bi>>;

export const AREA: Record<Finding['area'], Bi> = {
  items: { en: 'Items', zh: '出装', ru: 'Предметы' },
  farm: { en: 'Farm', zh: '发育', ru: 'Фарм' },
  deaths: { en: 'Deaths', zh: '阵亡', ru: 'Смерти' },
  fights: { en: 'Fights', zh: '团战', ru: 'Драки' },
  objectives: { en: 'Objectives', zh: '目标', ru: 'Объекты' },
  team: { en: 'Team', zh: '全队', ru: 'Команда' },
  laning: { en: 'Laning', zh: '对线', ru: 'Линия' },
  vision: { en: 'Vision', zh: '视野', ru: 'Вижн' },
};

/* ---------------------------------------------------------------- shell */

function useRememberedAccount(): string | null {
  return useUserState().primaryAccountId;
}

export const Shell: React.FC<{ children: React.ReactNode; wide?: boolean; isHome?: boolean; hideMyGames?: boolean }> = ({
  children,
  wide,
  isHome = false,
  hideMyGames = false,
}) => {
  const { lang, setLang, L } = useLang();
  const known = useRememberedAccount();
  const inDsh = useDota2AiRuntime().surface === 'dsh';
  const canGoBack = useCanGoBack();
  const navigate = useNavigate();
  // The site's mark, cut from the logo (scripts/brand-assets.mjs). Hosted in DSH the file is asked from the
  // public site; where it does not load, the drawn mark stands in.
  const [markGone, setMarkGone] = useState(false);
  return (
    <div className="cx">
      <OwnModelBanner isHome={isHome} />
      <header className="cx-top">
        <div className="cx-top-left">
          {inDsh && canGoBack && (
            <button
              type="button"
              className="cx-dsh-back"
              aria-label={L(UI.back)}
              title={L(UI.back)}
              onClick={() => navigate(-1)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 18l-6-6 6-6" />
              </svg>
            </button>
          )}
          <Link to={`/?lang=${lang}`} className="cx-brand" aria-label="dota2.ai home">
            {!markGone ? (
              <img className="cx-brand-mark" src={`${inDsh ? shareOrigin() : ''}/brand/mark.webp`} width={36} height={32} alt="" decoding="async" onError={() => setMarkGone(true)} />
            ) : (
              <svg className="cx-mark-svg" width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M12 2.5L21.5 12L12 21.5L2.5 12Z" stroke="currentColor" strokeWidth="1.75" fill="currentColor" fillOpacity="0.14" />
                <path d="M12 7L17 12L12 17L7 12Z" fill="currentColor" />
              </svg>
            )}
            <span className="cx-brand-word">dota2<span className="cx-dot">.ai</span></span>
            <span className="cx-brand-sub">coach</span>
          </Link>
        </div>
        <div className="cx-top-right">
          {!isHome && <QuickJump />}
          {known && !hideMyGames && (
            <Link to={`/p/${known}?lang=${lang}`} className="cx-top-link">{L(UI.myGamesShort)}</Link>
          )}
          <AccountMenu />
          <div className="cx-lang" role="group" aria-label="Language">
            <button type="button" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>EN</button>
            <button type="button" aria-pressed={lang === 'zh'} onClick={() => setLang('zh')}>中文</button>
            <button type="button" aria-pressed={lang === 'ru'} onClick={() => setLang('ru')}>RU</button>
          </div>
        </div>
      </header>
      <main className={wide ? 'cx-main cx-main--wide' : 'cx-main'}>{children}</main>
      <footer className="cx-foot">
        <span className="cx-foot-note">{L(UI.footer)}</span>
        <nav className="cx-foot-links" aria-label="Links">
          <a href={GITHUB_ISSUES_URL} target="_blank" rel="noopener noreferrer">GitHub Issues</a>
          <a href={AUTHOR_X_URL} target="_blank" rel="noopener noreferrer">X (@kilocean)</a>
          <a href={`mailto:${AUTHOR_EMAIL}`}>{AUTHOR_EMAIL}</a>
        </nav>
      </footer>
    </div>
  );
};

/* ----------------------------------------------------------------- home */

/** Coming back after a game: the newest one, one tap from its review. */
const LatestGame: React.FC<{ accountId: string }> = ({ accountId }) => {
  const { lang, L } = useLang();
  const [latest, setLatest] = useState<RecentMatch | null>(null);
  useEffect(() => {
    setLatest(null);
    const ac = new AbortController();
    fetchRecentMatches(accountId, ac.signal)
      .then((r) => { if (!ac.signal.aborted) setLatest(r.matches[0] ?? null); })
      .catch(() => {});
    return () => ac.abort();
  }, [accountId]);
  const all = <Link to={`/p/${accountId}?lang=${lang}`} className="cx-account-known">{latest ? L(UI.allRecent) : L(UI.myGames)} →</Link>;
  if (!latest) return <p className="cx-example">{all}</p>;
  const reviewed = reviewedMatches().has(String(latest.match_id));
  return (
    <div className="cx-latest">
      <div className="cx-latest-card">
        <p className="cx-eyebrow">{L(UI.latestTitle)}</p>
        <div className="cx-latest-row">
          {latest.hero.icon ? <SafeImg src={latest.hero.icon} alt="" className="cx-recent-icon" /> : <span className="cx-recent-icon" />}
          <span className="cx-latest-text">
            <b>{latest.hero[lang] ?? latest.hero.en}</b>{' '}
            <span className={latest.won ? 'is-win' : latest.won === false ? 'is-loss' : ''}>{latest.won == null ? '' : L(latest.won ? UI.win : UI.loss)}</span>{' '}
            <span className="cx-recent-kda">{latest.kda ? latest.kda.join('/') : '—'}</span>
            {reviewed && <span className="cx-tag">{L(UI.reviewedTag)}</span>}
          </span>
          <Link to={`/r/${latest.match_id}?${latest.slot != null ? `p=${latest.slot}&` : ''}lang=${lang}`} className="cx-patch-cta cx-latest-cta">{L(UI.latestCta)}</Link>
        </div>
        <p className="cx-example">{all}</p>
      </div>
    </div>
  );
};

/* --------------------------------------------------------- recent games */

type RecentFilter = 'all' | 'unreviewed' | 'ranked';

/** Keyed by account: opening another player starts with fresh filters and a fresh "seen" mark. */
export const CoachPlayerPage: React.FC = () => {
  const { accountId = '' } = useParams();
  return <PlayerPage key={accountId} accountId={accountId} />;
};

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
  const accountFocus = useActiveFocus(accountId);
  const legacyFocus = useActiveFocus();
  const focusCard = accountFocus ?? (isPrimary && legacyFocus && legacyFocus.accountId == null ? legacyFocus : null);
  const focusHistory = useFocusChecks(focusCard?.id ?? null);
  const focusArchiveList = useFocusArchive();
  const allFocusChecks = useAllFocusChecks();
  // Read once per visit, before this visit marks the list as seen (strictly for owned accounts).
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
        if (mine || curUser.accounts.length === 0) {
          backfillFocusAccount(accountId, verifiedMatchHeroes(r.matches));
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

  // Private coaching state (Focus Card, Practice Log) never leaks onto another player's profile.
  // When the user has bound accounts, ownership is strictly gated by `isOwner`.
  // When no account is bound yet (legacy browser), an explicitly-tagged record still shows only on its exact accountId.
  const canViewPrivate = isOwner || !hasAnyBound;
  const isFocusOwner = Boolean(focusCard) && canViewPrivate && (focusCard!.accountId != null
    ? String(focusCard!.accountId) === accountId
    : isPrimary);

  const practiceLog = useMemo(
    () => (canViewPrivate
      ? summarizePracticeLog(focusArchiveList, allFocusChecks, {
        accountId,
        lang,
        activeCard: focusCard,
      })
      : { totalCards: 0, totalChecks: 0, verdicts: { practiced: 0, needs_work: 0, not_triggered: 0 }, byDomain: [], recentChecks: [] }),
    [canViewPrivate, focusArchiveList, allFocusChecks, accountId, lang, focusCard],
  );

  const topHeroes = useMemo(() => {
    if (!data) return [];
    const map = new Map<number, { hero: RecentMatch['hero']; count: number }>();
    for (const m of data.matches) {
      const prev = map.get(m.hero.id);
      map.set(m.hero.id, { hero: m.hero, count: (prev?.count ?? 0) + 1 });
    }
    return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 6);
  }, [data]);

  // Aggregate telemetry strictly over known fields (never treating null as 0 or false).
  const stats = useMemo(() => {
    if (!data || data.matches.length === 0) return null;
    const decided = data.matches.filter((m) => typeof m.won === 'boolean');
    const wins = decided.filter((m) => m.won === true).length;
    const losses = decided.length - wins;
    const winPct = decided.length > 0 ? Math.round((wins / decided.length) * 100) : null;
    const withKda = data.matches.filter((m): m is RecentMatch & { kda: [number, number, number] } => Array.isArray(m.kda) && m.kda.length === 3);
    let kdaRatio: string | null = null;
    if (withKda.length > 0) {
      const sumK = withKda.reduce((s, m) => s + m.kda[0], 0);
      const sumD = withKda.reduce((s, m) => s + m.kda[1], 0);
      const sumA = withKda.reduce((s, m) => s + m.kda[2], 0);
      kdaRatio = ((sumK + sumA) / Math.max(1, sumD)).toFixed(2);
    }
    return { total: data.matches.length, decided: decided.length, wins, losses, winPct, kdaRatio };
  }, [data]);

  if (!valid) return <Shell hideMyGames><ErrorBlock text={L(UI.accountInvalid)} /></Shell>;
  if (error) {
    const text = error.status === 429 ? L(UI.rateLimited) : error.code === 'network' ? L(UI.network) : L(UI.upstream);
    return <Shell hideMyGames><ErrorBlock text={text} onRetry={() => void load()} /></Shell>;
  }
  if (!data) return <Shell hideMyGames><Skeleton label={L(UI.loading)} /></Shell>;

  const filtered = data.matches.filter((m) => {
    if (filter === 'unreviewed' && reviewed.has(String(m.match_id))) return false;
    if (filter === 'ranked' && !m.ranked) return false;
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
      backfillFocusAccount(accountId, verifiedMatchHeroes(data.matches));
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
              <p className="cx-eyebrow pl-eyebrow-row">
                <span>{L(UI.recentTitle)} · <span className="cx-mono">#{accountId}</span></span>
                <span className={`pl-owner-pill ${isOwner ? 'is-mine' : 'is-public'}`}>
                  {L(isOwner ? (isPrimary ? UI.myPrimaryTag : UI.myAltTag) : UI.publicViewTag)}
                </span>
                {rankLabel && <span className="pl-rank-pill">{rankLabel}</span>}
              </p>
              <h1 className="cx-h2">{displayName ?? L(UI.recentSub)}</h1>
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
                  <small className="pl-stat-sub">{stats.wins}W – {stats.losses}L</small>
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
          // In a mixed core+support "All" snapshot, hide direction arrows on role-dependent metrics
          // (CS@10, idle time, fight participation) so core & support targets are never conflated.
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
                <h2 className="cx-eyebrow">{L(UI.trendsTitle)}</h2>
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

        {focusCard && isFocusOwner && (
          <section className="cx-goal pl-focus" aria-label={L(UI.focusCardTitle)}>
            <div className="cx-recent-goal-top">
              <div>
                <p className="cx-eyebrow">
                  {L(UI.focusCardTitle)} ·{' '}
                  <Link to={`/r/${focusCard.fromMatch}?lang=${lang}`}>
                    {L(UI.focusCardFrom).replace('{id}', String(focusCard.fromMatch))}
                  </Link>
                </p>
                <p className="cx-goal-label"><b>{focusCard.title}</b></p>
                <p className="pl-focus-line">{focusCard.cue} → {focusCard.action}</p>
                {focusHistory.length > 0 ? (() => {
                  const latestPerMatch = new Map<string, typeof focusHistory[number]>();
                  for (const entry of focusHistory) {
                    const k = `${entry.matchId}:${entry.hero}`;
                    const prev = latestPerMatch.get(k);
                    if (!prev || entry.checkedAt >= prev.checkedAt) latestPerMatch.set(k, entry);
                  }
                  const unique = [...latestPerMatch.values()];
                  return (
                    <p className="cx-goal-tally">
                      {L(UI.focusCardTally)
                        .replace('{n}', String(unique.length))
                        .replace('{ok}', String(unique.filter((c) => c.verdict === 'practiced').length))}
                    </p>
                  );
                })() : (
                  <p className="cx-goal-tally">{L(UI.focusCardPending)}</p>
                )}
              </div>
              <button type="button" className="cx-linkbtn" onClick={() => clearFocusCard(focusCard.accountId != null ? accountId : undefined)}>{L(UI.goalClear)}</button>
            </div>
          </section>
        )}

        {(practiceLog.totalCards > 0 || practiceLog.totalChecks > 0) && (
          <details className="pl-practice-log">
            <summary className="pl-practice-head">
              <span className="cx-eyebrow">{L(UI.practiceLogTitle)}</span>
              <span className="pl-practice-meta">
                {practiceLog.totalChecks > 0
                  ? L(UI.practiceLogSummary)
                    .replace('{cards}', String(practiceLog.totalCards))
                    .replace('{checks}', String(practiceLog.totalChecks))
                    .replace('{ok}', String(practiceLog.verdicts.practiced))
                  : L(UI.practiceLogSummaryNoChecks).replace('{cards}', String(practiceLog.totalCards))}
              </span>
            </summary>
            <div className="pl-practice-body">
              {practiceLog.byDomain.length > 0 && (
                <div className="pl-practice-block">
                  <p className="pl-practice-label">{L(UI.practiceLogDomains)}</p>
                  <ul className="pl-practice-domains">
                    {practiceLog.byDomain.map((d) => (
                      <li key={d.domain} className="pl-practice-domain">
                        <span className="pl-practice-domain-name">{L(UI.focusDomains[d.domain] ?? UI.focusDomains.fight_positioning_and_spells)}</span>
                        <small className="pl-stat-sub">
                          {d.checks > 0
                            ? L(UI.practiceLogDomainCounts).replace('{ok}', String(d.practiced)).replace('{n}', String(d.checks))
                            : L(UI.practiceLogCardOnly).replace('{cards}', String(d.cards))}
                        </small>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {practiceLog.recentChecks.length > 0 && (
                <div className="pl-practice-block">
                  <p className="pl-practice-label">{L(UI.practiceLogRecent)}</p>
                  <ul className="pl-practice-checks">
                    {practiceLog.recentChecks.map((c) => (
                      <li key={`${c.focusId}:${c.matchId}:${c.hero}`} className="pl-practice-check">
                        <span className={`pl-practice-verdict is-${c.verdict}`}>{L(UI.focusVerdict[c.verdict])}</span>
                        <div className="pl-practice-check-copy">
                          <Link to={`/r/${c.matchId}?hero=${encodeURIComponent(c.hero)}&lang=${lang}`} className="pl-practice-link">
                            #{c.matchId} · {c.focusTitle || L(UI.focusDomains[c.domain] ?? UI.focusDomains.fight_positioning_and_spells)}
                          </Link>
                          {c.commentary && <p className="pl-practice-note">{c.commentary}</p>}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </details>
        )}

        {data.matches.length === 0 ? (
          <p className="cx-recent-empty">{L(UI.recentEmpty)}</p>
        ) : (
          <>
            {data.source === 'steam_web_api' && <p className="cx-notice" role="status">{L(UI.recentLimited)}</p>}
            <div className="cx-recent-controls">
              <div className="cx-filter-bar" role="group" aria-label={L(UI.recentTitle)}>
                {([
                  ['all', UI.recentFilterAll],
                  ['unreviewed', UI.recentFilterUnreviewed],
                  ['ranked', UI.recentFilterRanked],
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
              {topHeroes.length > 1 && (
                <div className="cx-hero-filters" role="group" aria-label={lang === 'zh' ? '按英雄筛选' : lang === 'ru' ? 'Фильтр по герою' : 'Hero filter'}>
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
                {filtered.map((m) => (
                  <li key={m.match_id}>
                    <Link to={`/r/${m.match_id}?${m.slot != null ? `p=${m.slot}&` : ''}lang=${lang}`} className="cx-recent-row">
                      {m.hero.icon ? <SafeImg src={m.hero.icon} alt="" className="cx-recent-icon" /> : <span className="cx-recent-icon" />}
                      <span className="cx-recent-hero">
                        {m.hero[lang] ?? m.hero.en}
                        {seen != null && isOwner && (m.start_time ?? 0) > seen && <span className="cx-tag cx-tag--new">{L(UI.newTag)}</span>}
                        {(isOwner || !hasAnyBound) && reviewed.has(String(m.match_id)) && <span className="cx-tag">{L(UI.reviewedTag)}</span>}
                      </span>
                      <span className={`cx-recent-result ${m.won ? 'is-win' : m.won === false ? 'is-loss' : ''}`}>
                        {m.won == null ? '—' : L(m.won ? UI.win : UI.loss)}
                      </span>
                      <span className="cx-recent-kda">{m.kda ? m.kda.join('/') : '—'}</span>
                      <span className="cx-recent-meta">
                        {/* Only what the source gave: no stray separators around a missing part. */}
                        {[
                          m.mode ? L(m.mode) : null,
                          m.ranked ? L(UI.ranked) : null,
                          m.duration != null ? clock(m.duration) : null,
                          m.start_time ? new Date(m.start_time * 1000).toLocaleDateString(lang === 'zh' ? 'zh-CN' : lang === 'ru' ? 'ru-RU' : 'en-US') : null,
                        ].filter(Boolean).join(' · ')}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
    </Shell>
  );
};

/**
 * The patch news from the server (live from Valve), starting from the one this build shipped with.
 * While the server is still choosing the highlights it is asked again every 20 s, past the browser
 * cache, up to PATCH_NEWS_RETRIES times.
 */
export const PATCH_NEWS_RETRIES = 6;
function useLivePatchNews(): PatchNewsData {
  const [news, setNews] = useState<PatchNewsData>(SHIPPED_NEWS);
  useEffect(() => {
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async (attempt: number) => {
      const got = await fetchPatchNews(ctl.signal, attempt > 0);
      const read = got && readPatchNews(got.body);
      if (ctl.signal.aborted) return;
      if (read) setNews(read);
      if (got?.picking && attempt < PATCH_NEWS_RETRIES) timer = setTimeout(() => void load(attempt + 1), 20_000);
    };
    void load(0);
    return () => { ctl.abort(); if (timer) clearTimeout(timer); };
  }, []);
  return news;
}

/** The patch as one line; new items and what changed for reviews are one click away. */
const PatchNews: React.FC<{ onCta: () => void }> = ({ onCta }) => {
  const { lang, L } = useLang();
  const p = useLivePatchNews();
  const v = (b: Bi) => L(b).replace('{v}', p.version);
  return (
    <section className="cx-patch hm-patchbar" aria-labelledby="cx-patch-title">
      <details className="cx-patch-details">
        <summary>
          <span className="hm-patch-line">
            <time dateTime={p.date}>{p.date}</time>
            <h2 id="cx-patch-title">{v(UI.patchTitle)}</h2>
            <span className="hm-patch-count">{L(UI.patchNewItems)} {p.newItems.length}</span>
          </span>
        </summary>
        <div className="cx-patch-items">
          {p.newItems.map((it) => {
            const name = lang === 'zh' ? it.zh : it.en;
            return (
              <span key={it.key} className="cx-patch-item" title={name}>
                <SafeImg src={itemIcon(it.key)} alt="" className="cx-patch-icon" />
                <span>{name}</span>
              </span>
            );
          })}
        </div>
        <ul className="cx-patch-list">
          {p.highlights.map((h, i) => <li key={i}>{L(h)}</li>)}
        </ul>
        {p.forCoach && <p className="cx-patch-coach"><strong>{L(UI.patchForCoach)}</strong> {L(p.forCoach)}</p>}
      </details>
      <div className="cx-patch-actions">
        <button type="button" className="cx-patch-cta" onClick={onCta}>{v(UI.patchCta)}</button>
        <a href={p.url} target="_blank" rel="noreferrer">{L(UI.patchNotes)} ↗</a>
      </div>
      {p.update && (
        <p className="hm-patch-update">
          <time dateTime={p.update.date}>{p.update.date}</time>
          <a href={p.update.url} target="_blank" rel="noreferrer">{L(UI.patchUpdate).replace('{v}', p.update.version)} ↗</a>
          <span>{L(UI.patchUpdateChanges).replace('{h}', String(p.update.changes.heroes)).replace('{i}', String(p.update.changes.items))}</span>
        </p>
      )}
    </section>
  );
};

/** The review page's snippets: same commands and tool names as the home page (accessSnippets.ts). */
export const AgentSnippets: React.FC<{ matchId: string }> = ({ matchId }) => {
  const { L } = useLang();
  const snippets = accessSnippets(matchId).filter((m) => m.lines.length);
  const [tab, setTab] = useState(snippets[0].mode);
  const cur = snippets.find((m) => m.mode === tab)!;
  return (
    <details className="cx-api cx-api-drawer">
      <summary>{L(UI.api)}</summary>
      <div className="cx-api-tabs" role="tablist" aria-label={L(UI.api)}>
        {snippets.map((m) => (
          <button key={m.mode} type="button" role="tab" aria-selected={tab === m.mode} className={tab === m.mode ? 'is-on' : ''} onClick={() => setTab(m.mode)}>
            {L(m.label)}
          </button>
        ))}
      </div>
      <pre><code>{cur.lines.join('\n')}</code></pre>
      <p className="cx-muted">{L(cur.note)}</p>
    </details>
  );
};

const HOME = {
  title: { en: 'Paste a match.', zh: '贴一场比赛。', ru: 'Вставьте матч.' },
  sub: {
    en: 'A coach that watches your replay: what decided the game, and what to change next time.',
    zh: '一位看你录像的教练：这局输赢的关键，和下一把该改什么。',
    ru: 'Тренер, который смотрит ваш реплей: что решило игру и что изменить в следующий раз.',
  },
  hint: { en: 'Match ID, link, or friend code', zh: '比赛 ID、链接或好友码', ru: 'ID матча, ссылка или код друга' },
  modeLabel: { en: 'What are you pasting?', zh: '你要输入什么？', ru: 'Что вы вставляете?' },
  modeMatch: { en: 'Match', zh: '比赛', ru: 'Матч' },
  modeAccount: { en: 'Friend code', zh: '好友码', ru: 'Код друга' },
};

export const CoachHome: React.FC = () => {
  const { lang, L } = useLang();
  const runtime = useDota2AiRuntime();
  const inDsh = runtime.surface === 'dsh';
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [error, setError] = useState<'invalid' | 'vanity' | 'account' | null>(null);
  const [resolvingVanity, setResolvingVanity] = useState(false);
  // A bare number is both a valid match ID and a valid friend code: the mode says which one it is.
  const [mode, setMode] = useState<'match' | 'account'>('match');
  const inputRef = useRef<HTMLInputElement>(null);
  const vanityAcRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    vanityAcRef.current?.abort();
    vanityAcRef.current = null;
  }, []);
  const detected = useMemo(() => {
    if (mode === 'match') return detectSmartInput(value);
    const r = parseAccountInput(value);
    return r.ok ? { kind: 'account' as const, id: r.accountId } : { kind: 'none' as const };
  }, [value, mode]);
  const known = useRememberedAccount();
  const latestFor = known;
  const poster = useFlags().ui_poster;

  const tryVanity = async (raw: string) => {
    const vanity = extractVanityName(raw);
    if (!vanity) { setError('vanity'); return; }
    vanityAcRef.current?.abort();
    const ac = new AbortController();
    vanityAcRef.current = ac;
    setResolvingVanity(true);
    try {
      const id = await resolveVanityAccount(vanity, ac.signal);
      if (ac.signal.aborted) return;
      if (id) { navigate(`/p/${id}?lang=${lang}`); return; }
      setError('vanity');
    } finally {
      if (vanityAcRef.current === ac) vanityAcRef.current = null;
      if (!ac.signal.aborted) setResolvingVanity(false);
    }
  };

  const go = (raw: string) => {
    if (resolvingVanity) return;
    if (mode === 'account') {
      const a = parseAccountInput(raw);
      if (a.ok) { navigate(`/p/${a.accountId}?lang=${lang}`); return; }
      if (a.reason === 'vanity') { void tryVanity(raw); return; }
      setError('account');
      return;
    }
    const r = detectSmartInput(raw);
    if (r.kind === 'match') { navigate(`/r/${r.id}?lang=${lang}`); return; }
    if (r.kind === 'account') { navigate(`/p/${r.id}?lang=${lang}`); return; }
    if (r.kind === 'vanity') { void tryVanity(raw); return; }
    setError('invalid');
  };

  const focusInput = () => {
    const target = inputRef.current ?? (document.querySelector('.ck-search input') as HTMLInputElement | null);
    target?.focus();
    target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  };
  // The river lights up once the box holds something we can open (the page's one memorable moment).
  const state = detected.kind === 'match' || detected.kind === 'account' ? detected.kind : 'idle';

  const sampleLink = (
    <Link to={`/r/${SAMPLE_REPLAY_MATCH}?hero=beastmaster&lang=${lang}`} className="hm-sample-link">
      {L(UI.liveSample)} →
    </Link>
  );
  // In the poster look the samples are posters under the box; the link stands in the row where there are none
  // to show (inside DSH, whose reviews are the reader's own).
  const sampleInRow = !poster || inDsh;
  // What you type into, the same in both looks: which kind of thing, the box, and what the box makes of it.
  const entry = (
    <>
      <div className="hm-mode" role="radiogroup" aria-label={L(HOME.modeLabel)}>
        {(['match', 'account'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            className={mode === m ? 'is-on' : ''}
            onClick={() => { setMode(m); setError(null); inputRef.current?.focus(); }}
          >
            {L(m === 'match' ? HOME.modeMatch : HOME.modeAccount)}
          </button>
        ))}
      </div>
      <form className="cx-search hm-ford" onSubmit={(e) => { e.preventDefault(); go(value); }}>
        <span className="hm-ford-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </span>
        <input
          ref={inputRef}
          aria-label={L(mode === 'match' ? UI.placeholder : UI.accountPlaceholder)}
          placeholder={L(mode === 'match' ? UI.placeholder : UI.accountPlaceholder)}
          value={value}
          inputMode="text"
          autoFocus
          onChange={(e) => { setValue(e.target.value); setError(null); }}
        />
        {value.length > 0 && (
          <button
            type="button"
            className="cx-input-clear"
            aria-label={L(UI.clearInput)}
            onClick={() => { setValue(''); setError(null); inputRef.current?.focus(); }}
          >
            ✕
          </button>
        )}
        <button type="submit" className="hm-submit" disabled={resolvingVanity}>
          {resolvingVanity ? L(UI.resolvingVanity) : detected.kind === 'account' ? L(UI.showRecent) : L(UI.review)}
        </button>
      </form>
      <div className="hm-status-row">
        <p className="hm-status" aria-live="polite">
          {mode === 'match' && detected.kind === 'match' && value.trim() !== detected.id
            ? <span className="cx-detect-pill is-match">{L(UI.detectedMatch).replace('{id}', detected.id)}</span>
            : detected.kind === 'account'
              ? <span className="cx-detect-pill is-account">{L(UI.detectedAccount).replace('{id}', detected.id)}</span>
              : mode === 'account' ? <span className="hm-hint">{L(UI.accountPlaceholder)}</span>
              : (
                <span className="hm-hint">
                  {L(HOME.hint)} · {L(UI.tryExample)}:{' '}
                  <button type="button" className="hm-example" onClick={() => go(EXAMPLE_MATCH)}>{EXAMPLE_MATCH}</button>
                </span>
              )}
        </p>
        {sampleInRow && sampleLink}
      </div>
      {error && <p className="cx-err" role="alert">{L(error === 'vanity' ? UI.accountVanity : error === 'account' ? UI.accountInvalid : UI.invalid)}</p>}
    </>
  );

  return (
    <Shell isHome wide>
      {known ? (
        <MyCockpit key={known} accountId={known} />
      ) : poster ? (
        <div className="hp-first">
          <section className="hp-top" data-state={state}>
            <PosterHomeLead />
            {entry}
          </section>
          {!inDsh && <SamplePosters fallback={sampleLink} />}
        </div>
      ) : (
        <div className="hm-first">
          <div className="hm-left">
            <section className="cx-hero hm-map" data-state={state}>
              <svg className="hm-minimap" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                <polygon className="hm-radiant" points="0,100 0,46 54,100" />
                <polygon className="hm-dire" points="100,0 46,0 100,54" />
                <path className="hm-grid" d="M25,0 V100 M50,0 V100 M75,0 V100 M0,25 H100 M0,50 H100 M0,75 H100" />
                <path className="hm-lane" d="M7,93 L7,9 L91,9" />
                <path className="hm-lane" d="M9,93 L93,93 L93,9" />
                <path className="hm-lane" d="M10,90 L90,10" />
                <path className="hm-river" d="M0,26 C 28,38 44,60 76,100" />
                <circle className="hm-node is-radiant" cx="13" cy="87" r="1.4" />
                <circle className="hm-node is-dire" cx="87" cy="13" r="1.4" />
                <circle className="hm-pit" cx="38" cy="44" r="2.2" />
              </svg>
              <div className="hm-core">
                <p className="cx-eyebrow hm-badge"><span className="hm-badge-dot" aria-hidden="true" />{L(UI.tagline)}</p>
                <h1 className="cx-h1 hm-title">{L(HOME.title)}</h1>
                <p className="hm-sub">{L(HOME.sub)}</p>
                {entry}
                <OwnModelCallout where="home" />
              </div>
            </section>

            {latestFor && <div className="hm-latest"><LatestGame accountId={latestFor} /></div>}
          </div>
          <HowItWorks />
        </div>
      )}

      {!inDsh && (poster
        ? <WaysFold><AccessModes matchId={EXAMPLE_MATCH} onWeb={focusInput} /></WaysFold>
        : <AccessModes matchId={EXAMPLE_MATCH} onWeb={focusInput} />)}

      {/* The patch, one block: Valve's news as its top strip, the advisor under it. */}
      <div className="hm-patch">
        <PatchNews onCta={focusInput} />
        <PatchAdvisor lang={lang} version={CURRENT_PATCH.version} notesUrl={CURRENT_PATCH.notesUrl} />
      </div>

      {!inDsh && <HomeFeedback />}
    </Shell>
  );
};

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

/** Share links: `ref` tells the next visit how it arrived; the team link has no seat, so each teammate picks their own. */
export function shareLinks(origin: string, matchId: number, slot: number | null, lang: Lang, pos: number | null = null) {
  const team = new URLSearchParams({ ref: 'team' });
  const self = new URLSearchParams();
  if (slot != null) self.set('p', String(slot));
  // A corrected role changes the review itself: the personal link must show the same review.
  if (slot != null && pos != null && Number.isInteger(pos) && pos >= 1 && pos <= 5) self.set('pos', String(pos));
  self.set('ref', 'share');
  if (lang === 'zh' || lang === 'ru') { team.set('lang', lang); self.set('lang', lang); }
  return { team: `${origin}/r/${matchId}?${team}`, self: `${origin}/r/${matchId}?${self}` };
}
