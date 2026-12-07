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
  TREND_CARD_LABELS,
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
import { AccessModes } from './HomeBlocks';
import { AUTHOR_EMAIL, AUTHOR_X_URL, GITHUB_ISSUES_URL, GITHUB_REPO_URL, HomeFeedback } from './HomeFeedback';
import { WatchSpectraHomeCard } from './WatchSpectra';
import { accessSnippets } from './accessSnippets';
import { QuickJump, detectSmartInput } from './QuickJump';
import { CURRENT_PATCH, SHIPPED_NEWS, itemIcon, readPatchNews, type PatchNews as PatchNewsData } from './patch';
import { PatchAdvisor } from '../patch/PatchAdvisor';
import { useCanGoBack } from './panelHistory';
import { shareOrigin, useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { MyCockpit } from './MyCockpit';
import { PlayerCoachPanel } from './PlayerCoachPanel';
import { PosterHomeLead, SamplePosters } from './PosterHome';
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
import { computeRankedStreak, effectiveMatchType, formatRankedStreak, matchTypeBadge } from './matchModeUi';
import '../styles/tokens.css';
import './coach.css';
import './cards.css';

const EXAMPLE_MATCH = '9091400302';
const SAMPLE_REPLAY_MATCH = '9100904020';

export { SafeImg };

const UI = {
  placeholder: { en: 'Match ID or OpenDota / Dotabuff / STRATZ link', zh: '比赛 ID，或 OpenDota / Dotabuff / STRATZ 链接', ru: 'ID матча или ссылка OpenDota / Dotabuff / STRATZ', es: 'ID de partida o enlace de OpenDota / Dotabuff / STRATZ' },
  review: { en: 'Review', zh: '开始复盘', ru: 'Разобрать', es: 'Analizar' },
  clearInput: { en: 'Clear input', zh: '清空输入', ru: 'Очистить поле', es: 'Borrar texto' },
  invalid: { en: 'That does not look like a match ID.', zh: '这看起来不是一个比赛 ID。', ru: 'Это не похоже на ID матча.', es: 'Eso no parece un ID de partida.' },
  tryExample: { en: 'Try an example', zh: '试试示例', ru: 'Попробовать пример', es: 'Prueba un ejemplo' },
  liveSample: { en: 'Sample review', zh: '查看真实复盘样本', ru: 'Пример разбора', es: 'Análisis de ejemplo' },
  detectedMatch: { en: 'Detected match #{id}', zh: '已识别为比赛 #{id}', ru: 'Распознан матч #{id}', es: 'Partida #{id} detectada' },
  detectedAccount: { en: 'Detected Steam account {id} — opens recent games', zh: '已识别为 Steam 账号 {id}，将打开最近比赛', ru: 'Распознан аккаунт Steam {id} — откроются недавние игры', es: 'Cuenta de Steam {id} detectada — abre partidas recientes' },
  useAccount: { en: 'No match ID? Use your Steam friend code', zh: '找不到比赛 ID？用 Steam 好友码', ru: 'Нет ID матча? Используйте код друга Steam', es: '¿No tienes ID de partida? Usa tu código de amigo de Steam' },
  orAccount: { en: 'Your Steam friend code — we list your recent games:', zh: '输入你的 Steam 好友码，列出你最近的比赛：', ru: 'Ваш код друга Steam — покажем список недавних игр:', es: 'Tu código de amigo de Steam — mostramos tus partidas recientes:' },
  accountPlaceholder: { en: 'Friend code, SteamID64 or profile link', zh: '好友码、SteamID64 或个人资料链接', ru: 'Код друга, SteamID64 или ссылка на профиль', es: 'Código de amigo, SteamID64 o enlace de perfil' },
  showRecent: { en: 'Show my games', zh: '列出我的比赛', ru: 'Показать матчи', es: 'Ver mis partidas' },
  accountInvalid: { en: 'That is not a friend code. In Dota 2 or Steam, open your profile: the friend code is the number under your name.', zh: '这不是好友码。在 Dota 2 或 Steam 里打开你的个人资料，名字下面那串数字就是好友码。', ru: 'Это не код друга. Откройте профиль в Dota 2 или Steam — число под ником и есть код друга.', es: 'Eso no es un código de amigo. Abre tu perfil en Dota 2 o Steam: el código de amigo es el número debajo de tu nombre.' },
  accountVanity: { en: 'Custom Steam URLs can’t be looked up. Paste your friend code or a steamcommunity.com/profiles/… link instead.', zh: '自定义的 Steam 链接没法查询。请改贴好友码，或 steamcommunity.com/profiles/… 形式的链接。', ru: 'Персональные ссылки Steam не поддерживаются. Вставьте код друга или ссылку вида steamcommunity.com/profiles/…', es: 'Los enlaces personalizados de Steam no se pueden buscar. Pega tu código de amigo o un enlace de steamcommunity.com/profiles/….' },
  myGames: { en: 'My recent games', zh: '我的最近比赛', ru: 'Мои недавние игры', es: 'Mis partidas recientes' },
  myGamesShort: { en: 'My games', zh: '我的比赛', ru: 'Мои игры', es: 'Mis partidas' },
  recentTitle: { en: 'Your recent games', zh: '你最近的比赛', ru: 'Ваши недавние игры', es: 'Tus partidas recientes' },
  recentSub: { en: 'Pick a game — the review opens on your hero.', zh: '选一场，复盘会直接打开你的英雄。', ru: 'Выберите игру — разбор откроется сразу для вашего героя.', es: 'Elige una partida — el análisis se abrirá en tu héroe.' },
  statGames: { en: 'Matches', zh: '最近场次', ru: 'Матчи', es: 'Partidas' },
  statRecord: { en: 'Win rate', zh: '近期胜率', ru: 'Винрейт', es: 'Tasa de victoria' },
  statWl: { en: '{w}W – {l}L', zh: '{w}胜 – {l}负', ru: '{w}В – {l}П', es: '{w}V – {l}D' },
  statKda: { en: 'Avg KDA', zh: '场均 KDA', ru: 'Средний KDA', es: 'KDA medio' },
  brandHome: { en: 'dota2.ai home', zh: 'dota2.ai 首页', ru: 'dota2.ai главная', es: 'Inicio de dota2.ai' },
  githubAria: { en: 'GitHub repository (open source)', zh: 'GitHub 开源仓库', ru: 'Репозиторий GitHub (открытый код)', es: 'Repositorio en GitHub (código abierto)' },
  langGroup: { en: 'Language', zh: '语言', ru: 'Язык', es: 'Idioma' },
  footerLinks: { en: 'Links', zh: '链接', ru: 'Ссылки', es: 'Enlaces' },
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
  resolvingVanity: { en: 'Looking up Steam URL…', zh: '正在解析 Steam 自定义链接…', ru: 'Поиск ссылки Steam…', es: 'Buscando enlace de Steam…' },
  reviewedTag: { en: 'Reviewed', zh: '已复盘', ru: 'Разобрано', es: 'Analizada' },
  newTag: { en: 'New', zh: '新', ru: 'Новое', es: 'Nueva' },
  back: { en: 'Back', zh: '返回', ru: 'Назад', es: 'Volver' },
  win: { en: 'Win', zh: '胜', ru: 'Победа', es: 'Victoria' },
  loss: { en: 'Loss', zh: '负', ru: 'Поражение', es: 'Derrota' },
  patchEyebrow: { en: 'New patch', zh: '新版本', ru: 'Новый патч', es: 'Nuevo parche' },
  patchTitle: { en: 'Patch {v} is live', zh: '{v} 版本已上线', ru: 'Вышел патч {v}', es: 'El parche {v} ya está activo' },
  patchNewItems: { en: 'New items', zh: '新装备', ru: 'Новые предметы', es: 'Nuevos objetos' },
  patchNotes: { en: 'Full patch notes', zh: '完整更新日志', ru: 'Полный патчноут', es: 'Notas completas del parche' },
  patchUpdate: { en: 'Update {v}', zh: '{v} 更新', ru: 'Обновление {v}', es: 'Actualización {v}' },
  patchUpdateChanges: { en: '{h} heroes, {i} items changed', zh: '{h} 位英雄、{i} 件物品调整', ru: 'изменено героев: {h}, предметов: {i}', es: '{h} héroes y {i} objetos modificados' },
  patchForCoach: { en: 'For your review', zh: '对复盘的影响', ru: 'Для ваших разборов', es: 'Para tu análisis' },
  patchCta: { en: 'Review your first {v} game', zh: '复盘你的第一场 {v}', ru: 'Разобрать первый матч в {v}', es: 'Analiza tu primera partida de {v}' },
  patchMore: { en: 'Key changes & impact on reviews', zh: '查看核心改动与对复盘的影响', ru: 'Ключевые изменения и влияние на разборы', es: 'Cambios clave e impacto en los análisis' },
  loading: { en: 'Reading the match…', zh: '正在读取比赛…', ru: 'Загрузка матча…', es: 'Leyendo la partida…' },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света', es: 'Radiant' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы', es: 'Dire' },
  victory: { en: 'victory', zh: '胜利', ru: 'победа', es: 'victoria' },
  pick: { en: 'Which hero were you?', zh: '你玩的是哪个英雄？', ru: 'На каком герое вы играли?', es: '¿Qué héroe jugaste?' },
  pickSub: { en: 'Pick one to get a review written for that seat.', zh: '选一个英雄，复盘会针对这个位置来写。', ru: 'Выберите героя для персонального разбора.', es: 'Elige uno para obtener un análisis enfocado en esa posición.' },
  rosterExpand: { en: 'Full 10-player items', zh: '展开 10 人详情', ru: 'Предметы всех 10 игроков', es: 'Objetos de los 10 jugadores' },
  rosterCompact: { en: 'Hide the items', zh: '收起 10 人详情', ru: 'Скрыть предметы', es: 'Ocultar objetos' },
  askQuick: { en: 'Ask coach', zh: '追问教练', ru: 'Спросить тренера', es: 'Preguntar al entrenador' },
  verdictEyebrow: { en: 'Biggest lever', zh: '本局核心结论', ru: 'Главный вывод', es: 'Factor decisivo' },
  coachRead: { en: 'Coach’s read', zh: '教练结论', ru: 'Вывод тренера', es: 'Lectura del entrenador' },
  forYou: { en: 'For you', zh: '你的问题', ru: 'Для вас', es: 'Para ti' },
  forTeam: { en: 'For your team', zh: '全队的问题', ru: 'Для команды', es: 'Para tu equipo' },
  wentWell: { en: 'What went right', zh: '做得好的地方', ru: 'Что получилось хорошо', es: 'Lo que salió bien' },
  doNext: { en: 'What to do', zh: '怎么做', ru: 'Что делать', es: 'Qué hacer' },
  role: { en: 'Seat', zh: '位置', ru: 'Позиция', es: 'Posición' },
  roleInferred: { en: 'Inferred from farm — lanes unknown until parsed.', zh: '按经济推断——解析前不知道分路。', ru: 'Определено по фарму — линии неизвестны до разбора.', es: 'Deducido por farmeo — líneas desconocidas hasta analizar la repetición.' },
  roleLanes: { en: 'Inferred from lanes and farm.', zh: '按分路和经济推断。', ru: 'Определено по линиям и фарму.', es: 'Deducido por líneas y farmeo.' },
  roleUser: { en: 'Set by you.', zh: '由你指定。', ru: 'Указано вами.', es: 'Elegido por ti.' },
  fixRole: { en: 'Wrong seat? Set it:', zh: '位置不对？手动指定：', ru: 'Неверная позиция? Укажите:', es: '¿Posición incorrecta? Ajústala:' },
  vsHero: { en: 'vs. other games on this hero', zh: '对比同英雄的其他对局', ru: 'по сравнению с другими играми на герое', es: 'frente a otras partidas con este héroe' },
  items: { en: 'Final items', zh: '终局装备', ru: 'Итоговые предметы', es: 'Objetos finales' },
  matchups: { en: 'Matchups', zh: '对位', ru: 'Матчапы', es: 'Enfrentamientos' },
  threats: { en: 'What the enemy brought', zh: '对方阵容的威胁', ru: 'Угрозы пика врага', es: 'Lo que trajo el enemigo' },
  timeline: { en: 'Key item timings', zh: '关键装备时间', ru: 'Тайминги ключевых предметов', es: 'Tiempos de objetos clave' },
  deaths: { en: 'Deaths', zh: '阵亡记录', ru: 'Смерти', es: 'Muertes' },
  caught: { en: 'caught', zh: '被抓', ru: 'пойман', es: 'atrapado' },
  fight: { en: 'in a fight', zh: '团战中', ru: 'в драке', es: 'en pelea' },
  notHeroTitle: { en: 'No hero got the kill: tower, creeps or neutrals', zh: '击杀者不是英雄：防御塔、小兵或野怪', ru: 'Убил не герой: башня, крипы или нейтралы', es: 'No mató un héroe: torre, creeps o neutrales' },
  converted: { en: '→ objective lost', zh: '→ 丢了目标', ru: '→ потерян объект', es: '→ objetivo perdido' },
  cantSee: { en: 'Not parsed yet — here is what we can’t see', zh: '比赛尚未解析——以下内容暂时看不到', ru: 'Матч ещё не разобран — вот чего мы не видим', es: 'Sin analizar aún — esto es lo que no podemos ver' },
  cantSeeSub: {
    en: 'OpenDota has not parsed the replay. The read above uses end-of-game data only. Parsing usually takes a few minutes while the replay is still available.',
    zh: 'OpenDota 还没有解析这场录像，上面的结论只用了终局数据。录像仍可下载时，解析通常需要几分钟。',
    ru: 'OpenDota ещё не разобрала реплей. Выводы выше основаны только на итоговой статистике.',
    es: 'OpenDota aún no ha analizado la repetición. La lectura de arriba usa solo datos del final de partida. El análisis suele tardar unos minutos mientras la repetición sigue disponible.',
  },
  partialGaps: { en: 'This parse does not include', zh: '这次解析未包含', ru: 'В этом разборе отсутствуют', es: 'Este análisis no incluye' },
  parseBtn: { en: 'Parse this match', zh: '解析这场比赛', ru: 'Разобрать матч', es: 'Analizar esta partida' },
  parsePending: { en: 'Parse requested — checking every 20 seconds…', zh: '已提交解析——每 20 秒检查一次…', ru: 'Разбор запрошен — проверяем каждые 20 с…', es: 'Análisis solicitado — comprobando cada 20 segundos…' },
  parseThrottled: { en: 'Too many parse requests right now. Try again in a minute.', zh: '解析请求太多，请一分钟后再试。', ru: 'Слишком много запросов разбора. Попробуйте через минуту.', es: 'Demasiadas solicitudes de análisis ahora mismo. Inténtalo en un minuto.' },
  parseFailed: { en: 'OpenDota could not take the request. The replay may have expired.', zh: 'OpenDota 没有接受请求，录像可能已过期。', ru: 'OpenDota не приняла запрос. Возможно, реплей уже устарел.', es: 'OpenDota no pudo aceptar la solicitud. La repetición puede haber caducado.' },
  parsedReady: { en: 'Full parse is ready — the review now includes laning, deaths and the gold graph.', zh: '解析完成——复盘已加入对线、阵亡与经济曲线。', ru: 'Полный разбор готов — добавлены линии, смерти и график золота.', es: 'Análisis completo listo — ya incluye fase de líneas, muertes y gráfica de oro.' },
  parseFailedSelf: { en: 'The parse did not go through. Try again in a minute.', zh: '解析没有成功，请一分钟后再试。', ru: 'Разбор не удался. Попробуйте через минуту.', es: 'El análisis no se completó. Inténtalo en un minuto.' },
  parseGone: { en: 'Valve no longer has this replay (replays are kept about two weeks), so this match cannot be parsed.', zh: 'Valve 已不再保存这场比赛的录像（录像大约保留两周），无法解析这场比赛。', ru: 'У Valve больше нет этого реплея (они хранятся около двух недель), разобрать матч невозможно.', es: 'Valve ya no conserva esta repetición (se guardan unas dos semanas), así que no se puede analizar.' },
  parseGaveUp: { en: 'Still not parsed after 10 minutes. Come back later; the link keeps working.', zh: '10 分钟后仍未解析完成。稍后再来，链接一直有效。', ru: 'Спустя 10 минут разбор всё ещё не готов. Зайдите позже — ссылка останется рабочей.', es: 'Aún sin analizar tras 10 minutos. Vuelve más tarde; el enlace seguirá funcionando.' },
  notFound: { en: 'OpenDota does not know this match. Check the ID — private or very new matches may not be visible yet.', zh: 'OpenDota 找不到这场比赛。请检查 ID——私密比赛或刚结束的比赛可能暂时不可见。', ru: 'OpenDota не нашла этот матч. Проверьте ID — приватные или только что завершившиеся матчи могут быть скрыты.', es: 'OpenDota no conoce esta partida. Revisa el ID — las partidas privadas o recién terminadas pueden no ser visibles aún.' },
  upstream: { en: 'OpenDota did not answer in time. Try again in a moment.', zh: 'OpenDota 暂时没有响应，请稍后重试。', ru: 'OpenDota не ответила вовремя. Попробуйте чуть позже.', es: 'OpenDota no respondió a tiempo. Inténtalo de nuevo en un momento.' },
  rateLimited: { en: 'Slow down a little — too many requests from your network.', zh: '请求太频繁了，请稍等。', ru: 'Слишком много запросов с вашей сети — подождите немного.', es: 'Ve un poco más despacio — demasiadas solicitudes desde tu red.' },
  insufficient: { en: 'This match’s player data is not available yet. That is usual for a game that ended a few minutes ago: try again shortly.', zh: '这场比赛的玩家数据还没准备好。比赛刚结束的几分钟内常会这样，请稍后重试。', ru: 'Данные игроков ещё не готовы. Для только что завершённых матчей это нормально — попробуйте через пару минут.', es: 'Los datos de jugadores de esta partida aún no están disponibles. Es normal en partidas recién terminadas: inténtalo de nuevo en unos minutos.' },
  internalError: { en: 'We could not build this review. The fault is on our side, not in your match ID. Try again in a moment.', zh: '复盘生成失败。这是我们这边的问题，不是你的比赛 ID 有误。请稍后重试。', ru: 'Не удалось собрать разбор. Ошибка на нашей стороне — попробуйте чуть позже.', es: 'No pudimos generar este análisis. El fallo es nuestro, no de tu ID de partida. Inténtalo de nuevo en un momento.' },
  network: { en: 'Could not reach dota2.ai. Check your connection and try again.', zh: '连不上 dota2.ai，请检查网络后重试。', ru: 'Нет связи с dota2.ai. Проверьте подключение и повторите.', es: 'No se pudo conectar con dota2.ai. Revisa tu conexión e inténtalo de nuevo.' },
  retry: { en: 'Try again', zh: '重试', ru: 'Повторить', es: 'Reintentar' },
  refreshFailed: { en: 'Could not update the report — what you see may not reflect your latest change.', zh: '报告没能更新——当前显示的可能不是你最新的选择。', ru: 'Не удалось обновить отчёт.', es: 'No se pudo actualizar el informe — lo que ves puede no reflejar tu último cambio.' },
  newMatch: { en: 'Another match', zh: '换一场', ru: 'Другой матч', es: 'Otra partida' },
  api: { en: 'For agents and scripts', zh: '给 agent 和脚本', ru: 'Для агентов и скриптов', es: 'Para agentes y scripts' },
  confidence: {
    high: { en: 'high confidence', zh: '高置信', ru: 'высокая уверенность', es: 'alta confianza' },
    medium: { en: 'medium confidence', zh: '中等置信', ru: 'средняя уверенность', es: 'confianza media' },
    low: { en: 'low confidence', zh: '低置信', ru: 'низкая уверенность', es: 'baja confianza' },
  } as Record<string, Bi>,
  needsParse: { en: 'needs parse', zh: '需解析', ru: 'нужен разбор', es: 'requiere análisis' },
  noFindings: { en: 'Nothing in the data stands out for this seat.', zh: '数据里没有针对这个位置的突出问题。', ru: 'В данных нет критичных проблем для этой позиции.', es: 'Nada en los datos destaca negativamente para esta posición.' },
  share: { en: 'Copy my link', zh: '复制我的链接', ru: 'Копировать ссылку', es: 'Copiar mi enlace' },
  shareTeam: { en: 'Send to my team', zh: '发给队友', ru: 'Отправить команде', es: 'Enviar a mi equipo' },
  shareTeamText: {
    en: 'Our game #{id} reviewed by dota2.ai — pick your hero and see the one thing worth fixing:',
    zh: '我们那局 #{id} 的复盘（dota2.ai）——点开选你玩的英雄，看看你最该改的一件事：',
    ru: 'Разбор нашей игры #{id} на dota2.ai — выберите своего героя и посмотрите, что стоит исправить:',
    es: 'Nuestra partida #{id} analizada en dota2.ai — elige tu héroe y mira lo principal a mejorar:',
  },
  teamCopied: { en: 'Link copied — paste it to your team', zh: '链接已复制，发到队伍群里吧', ru: 'Ссылка скопирована — отправьте её команде', es: 'Enlace copiado — compártelo con tu equipo' },
  ranked: { en: 'Ranked', zh: '天梯', ru: 'Рейтинг', es: 'Clasificatoria' },
  footer: { en: 'Not affiliated with Valve. Reviews are read from the game\'s replay; scoreboards from OpenDota.', zh: '粉丝项目，与 Valve 无关。复盘读的是对局录像；记分板来自 OpenDota。', ru: 'Не связано с Valve. Разборы строятся по реплею матча; таблицы — из OpenDota.', es: 'Sin afiliación con Valve. Los análisis se leen de la repetición de la partida; los marcadores vienen de OpenDota.' },
  parsed: { en: 'Parsed', zh: '已解析', ru: 'Разобран', es: 'Analizada' },
  fromSteamGc: { en: 'Scoreboard from Valve’s game coordinator (OpenDota unavailable): no timeline yet', zh: '数据来自 Valve 游戏协调器（OpenDota 暂不可用）：只有终局记分板，暂无时间线', ru: 'Таблица из Valve Game Coordinator (OpenDota недоступна): таймлайна пока нет', es: 'Marcador del coordinador de Valve (OpenDota no disponible): aún sin cronología' },
  fromSteamGcParsed: { en: 'Parsed by dota2.ai from Valve’s replay (OpenDota unavailable): no percentile comparison', zh: '由 dota2.ai 解析 Valve 录像（OpenDota 暂不可用）：暂无百分位对比', ru: 'Разобрано dota2.ai из реплея Valve (OpenDota недоступна): без процентилей', es: 'Analizada por dota2.ai desde la repetición de Valve (OpenDota no disponible): sin comparación de percentiles' },
  fromStratz: { en: 'Data from STRATZ (OpenDota unavailable)', zh: '数据来自 STRATZ（OpenDota 暂不可用）', ru: 'Данные из STRATZ (OpenDota недоступна)', es: 'Datos de STRATZ (OpenDota no disponible)' },
  copied: { en: 'Copied', zh: '已复制', ru: 'Скопировано', es: 'Copiado' },
} satisfies Record<string, Bi | Record<string, Bi>>;

export const AREA: Record<Finding['area'], Bi> = {
  items: { en: 'Items', zh: '出装', ru: 'Предметы', es: 'Objetos' },
  farm: { en: 'Farm', zh: '发育', ru: 'Фарм', es: 'Farmeo' },
  deaths: { en: 'Deaths', zh: '阵亡', ru: 'Смерти', es: 'Muertes' },
  fights: { en: 'Fights', zh: '团战', ru: 'Драки', es: 'Peleas' },
  objectives: { en: 'Objectives', zh: '目标', ru: 'Объекты', es: 'Objetivos' },
  team: { en: 'Team', zh: '全队', ru: 'Команда', es: 'Equipo' },
  laning: { en: 'Laning', zh: '对线', ru: 'Линия', es: 'Línea' },
  vision: { en: 'Vision', zh: '视野', ru: 'Вижн', es: 'Visión' },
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
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  return (
    <div className="cx">
      <header className={scrolled ? 'cx-top is-scrolled' : 'cx-top'}>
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
          <Link to={`/?lang=${lang}`} className="cx-brand" aria-label={L(UI.brandHome)}>
            {!markGone ? (
              <img className="cx-brand-mark" src={`${inDsh ? shareOrigin() : ''}/brand/mark.webp`} width={36} height={32} alt="" decoding="async" onError={() => setMarkGone(true)} />
            ) : (
              <svg className="cx-mark-svg" width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path d="M12 2.5L21.5 12L12 21.5L2.5 12Z" stroke="currentColor" strokeWidth="1.75" fill="currentColor" fillOpacity="0.14" />
                <path d="M12 7L17 12L12 17L7 12Z" fill="currentColor" />
              </svg>
            )}
            <span className="cx-brand-word">dota2<span className="cx-dot">.ai</span></span>
          </Link>
        </div>
        <div className="cx-top-right">
          {!isHome && <QuickJump />}
          {known && !hideMyGames && (
            <Link to={`/p/${known}?lang=${lang}`} className="cx-top-link">{L(UI.myGamesShort)}</Link>
          )}
          {!inDsh && (
            <a
              href={GITHUB_REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="cx-top-gh"
              aria-label={L(UI.githubAria)}
              title={L(UI.githubAria)}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.54 2.87 8.39 6.84 9.75.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.89 1.57 2.34 1.12 2.91.85.09-.66.35-1.12.63-1.38-2.22-.26-4.56-1.14-4.56-5.08 0-1.12.39-2.04 1.03-2.76-.1-.26-.45-1.31.1-2.73 0 0 .84-.28 2.75 1.05A9.36 9.36 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.33 2.75-1.05 2.75-1.05.55 1.42.2 2.47.1 2.73.64.72 1.03 1.64 1.03 2.76 0 3.95-2.34 4.82-4.57 5.07.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.26 10.26 0 0 0 22 12.26C22 6.58 17.52 2 12 2Z" />
              </svg>
              <span className="cx-top-gh-label">GitHub</span>
            </a>
          )}
          <AccountMenu />
          <div className="cx-lang" role="group" aria-label={L(UI.langGroup)}>
            <button type="button" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>EN</button>
            <button type="button" aria-pressed={lang === 'zh'} onClick={() => setLang('zh')}>中文</button>
            <button type="button" aria-pressed={lang === 'ru'} onClick={() => setLang('ru')}>RU</button>
            <button type="button" aria-pressed={lang === 'es'} onClick={() => setLang('es')}>ES</button>
          </div>
        </div>
      </header>
      <main className={wide ? 'cx-main cx-main--wide' : 'cx-main'}>{children}</main>
      <footer className="cx-foot">
        <span className="cx-foot-note">{L(UI.footer)}</span>
        <nav className="cx-foot-links" aria-label={L(UI.footerLinks)}>
          <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer" aria-label={L(UI.githubAria)}>GitHub</a>
          <a href={GITHUB_ISSUES_URL} target="_blank" rel="noopener noreferrer">GitHub Issues</a>
          <a href={AUTHOR_X_URL} target="_blank" rel="noopener noreferrer">X (@kilocean)</a>
          <a href={`mailto:${AUTHOR_EMAIL}`}>{AUTHOR_EMAIL}</a>
        </nav>
      </footer>
    </div>
  );
};

/* --------------------------------------------------------- recent games */

type RecentFilter = 'all' | 'unreviewed' | 'ranked' | 'unranked' | 'turbo' | 'pve' | 'custom';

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

  // Aggregate telemetry strictly over known fields (never treating null as 0 or false).
  // Follows the active mode filter so clicking Ranked / Turbo / Unranked shows pure mode metrics.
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
                      <Link to={`/r/${m.match_id}?${m.slot != null ? `p=${m.slot}&` : ''}lang=${lang}`} className="cx-recent-row">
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
                          {/* Only what the source gave: no stray separators around a missing part. */}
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
  const { L } = useLang();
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
            const name = L(it);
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
  const { lang, L } = useLang();
  const snippets = accessSnippets(matchId, undefined, lang).filter((m) => m.lines.length);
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
      <pre tabIndex={0}><code>{cur.lines.join('\n')}</code></pre>
      <p className="cx-muted">{L(cur.note)}</p>
    </details>
  );
};

const HOME = {
  hint: { en: 'Match ID, link, or friend code', zh: '比赛 ID、链接或好友码', ru: 'ID матча, ссылка или код друга', es: 'ID de partida, enlace o código de amigo' },
  modeLabel: { en: 'What are you pasting?', zh: '你要输入什么？', ru: 'Что вы вставляете?', es: '¿Qué vas a pegar?' },
  modeMatch: { en: 'Match', zh: '比赛', ru: 'Матч', es: 'Partida' },
  modeAccount: { en: 'Friend code', zh: '好友码', ru: 'Код друга', es: 'Código de amigo' },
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

  const focusInput = useCallback(() => {
    const target = inputRef.current ?? (document.querySelector('.ck-search input') as HTMLInputElement | null);
    target?.focus();
    target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      e.preventDefault();
      focusInput();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusInput]);
  // The river lights up once the box holds something we can open (the page's one memorable moment).
  const state = detected.kind === 'match' || detected.kind === 'account' ? detected.kind : 'idle';

  const sampleLink = (
    <Link to={`/r/${SAMPLE_REPLAY_MATCH}?hero=beastmaster&lang=${lang}`} className="hm-sample-link">
      {L(UI.liveSample)} →
    </Link>
  );
  // On web, samples appear as posters under the box; inside DSH, the plain link stands in the row.
  const sampleInRow = inDsh;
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
      ) : (
        <div className="hp-first">
          <section className="hp-top" data-state={state}>
            <PosterHomeLead />
            {entry}
          </section>
          {!inDsh && <SamplePosters fallback={sampleLink} />}
        </div>
      )}

      {!inDsh && <WatchSpectraHomeCard />}

      {!inDsh && <AccessModes matchId={EXAMPLE_MATCH} onWeb={focusInput} />}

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
  if (lang === 'zh' || lang === 'ru' || lang === 'es') { team.set('lang', lang); self.set('lang', lang); }
  return { team: `${origin}/r/${matchId}?${team}`, self: `${origin}/r/${matchId}?${self}` };
}
