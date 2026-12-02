import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CoachApiError, fetchScoreboard } from '../coach/api';
import { normalizeFocusRole, normalizePublicAccountId, useActiveFocus } from '../coach/goalStore';
import { isMyAccount, markMatchReviewed, myAccountIdSet, useUserState } from '../user/userStore';
import type { CoachReport } from '../coach/types';
import { trackEvent, trackOnce, trackReviewViewed, trafficSource } from '../services/analytics';
import { parseMatchInput } from '../v2/parseMatchInput';
import {
  AgentApiError,
  fetchAvailability,
  fetchReview,
  prepareMatch,
  startReview,
  type ActiveFocusPayload,
  type AgentHero,
  type Availability,
  type ParseState,
  type ReviewState,
} from './api';
import { activeFocusKey } from '../../lib/agent/activeFocusKey.js';
import { focusFightKey, planKey } from '../../lib/agent/plans.js';
import { DEFAULT_AGENT_MODEL, modelId, modelLabel, modelWait, writesSlowly } from '../../lib/agent/models.js';

export type Lang = 'en' | 'zh' | 'ru';
export type Bi = { en: string; zh: string; ru?: string };

export const MATCH_PAGE_COPY = {
  loading: { en: 'Opening the match…', zh: '正在打开对局…', ru: 'Открываем матч…' },
  invalid: { en: 'That is not a match ID.', zh: '这不是一个比赛 ID。', ru: 'Это не ID матча.' },
  home: { en: 'Back to the start', zh: '回到首页', ru: 'На главную' },
  match: { en: 'Match', zh: '比赛', ru: 'Матч' },
  notFound: { en: 'This match could not be opened', zh: '这场比赛打不开', ru: 'Не удалось открыть этот матч' },
  notFoundBody: { en: 'Neither the match record nor a parsed replay could be found. Check the ID, or try again in a minute.', zh: '既没有找到比赛记录，也没有解析过的录像。请检查比赛 ID，或一分钟后再试。', ru: 'Не найдена ни запись матча, ни разобранный реплей. Проверьте ID или попробуйте через минуту.' },
  scoreboardUpstreamTitle: { en: 'Could not reach the match service', zh: '暂时连不上比赛数据服务', ru: 'Не удалось связаться с сервисом матчей' },
  scoreboardUpstreamBody: { en: 'Loading the match scoreboard failed due to a temporary network or upstream error. Check your connection and try again.', zh: '拉取比赛记分板时遇到网络或上游超时错误，并非比赛不存在。请检查网络后点击重试。', ru: 'Не удалось загрузить таблицу матча из-за временной ошибки сети или сервера. Проверьте подключение и повторите попытку.' },
  scoreboardUpstreamBodyDsh: { en: 'Could not reach dota2.ai (or OpenDota) to load this match. Check your network, HTTP_PROXY / HTTPS_PROXY environment variables, or the dota2ai plugin proxy / apiBase setting, then try again.', zh: '无法连接到 dota2.ai（及 OpenDota）获取这场比赛。请检查本机网络、系统代理环境变量（HTTP_PROXY / HTTPS_PROXY）或插件的 proxy / apiBase 配置，然后点击重试。', ru: 'Не удалось подключиться к dota2.ai (и OpenDota) для загрузки матча. Проверьте сеть, переменные HTTP_PROXY / HTTPS_PROXY или настройки плагина proxy / apiBase и повторите попытку.' },
  scoreboardRateTitle: { en: 'Too many requests right now', zh: '当前请求过于频繁', ru: 'Слишком много запросов' },
  scoreboardRateBody: { en: 'The match data service asked us to slow down. Wait a moment and try again.', zh: '比赛数据服务触发了限流，请稍等片刻后点击重试。', ru: 'Сервис данных ограничил частоту запросов. Подождите немного и повторите попытку.' },
  scoreboardInsufficientTitle: { en: 'Match data is not ready yet', zh: '这场比赛的数据还没准备好', ru: 'Данные матча ещё не готовы' },
  scoreboardInsufficientBody: { en: 'Player data for this match is still incomplete — this is common for a game that just ended. Try again in a minute.', zh: '比赛玩家数据尚未完整返回，刚打完的对局常见此情况。请一分钟后点击重试。', ru: 'Данные игроков ещё не поступили — для только что завершившегося матча это нормально. Повторите через минуту.' },
  pick: { en: 'Which hero did you play?', zh: '你玩的是哪个英雄？', ru: 'На каком герое вы играли?' },
  pickSub: { en: 'The review is written for one player: what you could have done differently.', zh: '复盘是写给一个人的：你本可以怎么打。', ru: 'Разбор пишется для одного игрока: что именно вы могли сделать иначе.' },
  fromTeam: { en: 'A teammate sent you this game.', zh: '队友把这局发给了你。', ru: 'Тиммейт поделился с вами этим матчем.' },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы' },
  change: { en: 'Change hero', zh: '换英雄', ru: 'Сменить героя' },
  goTitle: { en: 'Review this game', zh: '复盘这一局', ru: 'Разобрать этот матч' },
  goBody: { en: 'The coach watches the replay — every death, every ultimate, the fights that turned the game, your build — and writes what to change.', zh: '教练会把录像看一遍——每次阵亡、每个大招、转折的团战、你的出装——然后写出该改什么。', ru: 'Тренер изучит реплей — каждую смерть, каждый ульт, переломные драки и сборку — и напишет, что улучшить.' },
  goTime: { en: 'About two to three minutes.', zh: '大约两到三分钟。', ru: 'Около двух–трёх минут.' },
  goTimeSlow: { en: 'With {m}, expect {t} (as timed on a real game)', zh: '用 {m} 写，预计{t}（按实测）', ru: 'С моделью {m} ожидайте {t} (по реальному замеру)' },
  goTimeQuick: { en: '; {d} takes {t}.', zh: '；{d} {t}。', ru: '; {d} занимает {t}.' },
  workTime: { en: '{m} is writing it: expect {t}.', zh: '由 {m} 撰写，预计{t}。', ru: 'Пишет {m}: ожидайте {t}.' },
  go: { en: 'Review my game', zh: '开始复盘', ru: 'Разобрать игру' },
  recallPlanTitle: { en: 'What were you going for this game? (optional)', zh: '这局你原本想怎么打？（可选）', ru: 'Какой план был на эту игру? (необязательно)' },
  recallPlanWhy: { en: 'Tell the coach upfront so it grades this game against your intent right away — or skip and start.', zh: '提前告诉教练，复盘会直接对照你的思路拆解；也可以不选直接开始。', ru: 'Укажите план заранее, чтобы тренер сразу сверил игру с вашей идеей — или пропустите.' },
  recallFightTitle: { en: 'Which fight felt like the turning point? (optional)', zh: '你感觉哪波团最关键？（可选）', ru: 'Какая драка показалась переломной? (необязательно)' },
  recallFightWhy: { en: 'Click any fight bar below to tag your hunch — the coach will verify whether that fight turned the game or what set it up.', zh: '点下方任意一波团战柱标记你的直觉，教练会正面验证这波是不是转折点。', ru: 'Нажмите на столбец драки ниже — тренер проверит, стала ли она переломной.' },
  recallFightSelected: { en: 'Tagged turning point:', zh: '已标记转折团：', ru: 'Отмечена драка:' },
  recallFightClear: { en: 'Clear', zh: '清除', ru: 'Сбросить' },
  recallFightAction: { en: 'Tag as turning point', zh: '标记为转折团', ru: 'Отметить переломной' },
  modelAsk: { en: 'Which model writes it?', zh: '由哪个模型来写？', ru: 'Какая модель пишет разбор?' },
  modelWhy: { en: 'Each model reads the same replay with the same tools, and its review is checked against the replay the same way. A review by another model is kept beside the first, so you can compare them.', zh: '每个模型读的是同一份录像、用同一套工具，写出的复盘也按同样的方式和录像核对。换一个模型写的复盘会另存一份，可以对比着看。', ru: 'Каждая модель читает один и тот же реплей теми же инструментами и проходит ту же проверку фактов. Разборы разных моделей сохраняются рядом для сравнения.' },
  modelBy: { en: 'Written by', zh: '撰写模型', ru: 'Автор разбора' },
  working: { en: 'Working on your review', zh: '正在准备你的复盘', ru: 'Готовим ваш разбор' },
  leave: { en: 'You can keep this page open; the review appears here when it is done.', zh: '页面开着就行，写完会出现在这里。', ru: 'Оставьте страницу открытой — разбор появится здесь сразу после завершения.' },
  s1: { en: 'Fetch the replay', zh: '取录像', ru: 'Загрузка реплея' },
  s2: { en: 'Read the replay', zh: '解析录像', ru: 'Разбор реплея' },
  s3: { en: 'The coach goes through it', zh: '教练看录像', ru: 'Тренер изучает игру' },
  s4: { en: 'Write the review', zh: '写复盘', ru: 'Подготовка отчёта' },
  waitElapsed: { en: 'Elapsed', zh: '已等待', ru: 'Прошло' },
  waitSlow: {
    en: 'Taking a bit longer than usual — still working in the background. You can keep this tab open or come back to this link later.',
    zh: '这次比平时稍慢一点，仍在后台处理中。保持页面打开，或稍后通过同一链接回来即可看到结果。',
    ru: 'Занимает чуть больше времени, чем обычно — работа всё ещё идёт. Оставьте вкладку открытой или вернитесь по этой ссылке позже.',
  },
  parseStage: {
    locating: { en: 'Locating the Valve replay file…', zh: '正在向 Valve 查找本局录像地址…', ru: 'Ищем файл реплея на серверах Valve…' },
    downloading: { en: 'Downloading the replay from Valve…', zh: '正在下载本局录像文件…', ru: 'Скачиваем реплей с сервера Valve…' },
    extracting: { en: 'Extracting hero positions, casts and combat log…', zh: '正在提取英雄站位、技能施放与战斗日志…', ru: 'Извлекаем позиции героев, касты и лог боя…' },
    building: { en: 'Building the second-by-second match timeline…', zh: '正在构建逐秒对局时间线…', ru: 'Собираем посекундную хронологию матча…' },
    storing: { en: 'Saving the parsed replay for coaching tools…', zh: '正在保存解析好的录像供教练查询…', ru: 'Сохраняем разобранный реплей для тренера…' },
  } as Record<string, Bi>,
  s1Fallback: { en: 'Connecting to the replay server…', zh: '正在连接录像服务器…', ru: 'Подключаемся к серверу реплеев…' },
  s3Sub: { en: 'Opening the replay and inspecting key moments…', zh: '正在打开录像，检查关键团战与阵亡…', ru: 'Открываем реплей и изучаем ключевые моменты…' },
  s4Sub: { en: 'Drafting the review and verifying every clock & number against the replay…', zh: '正在撰写复盘，并逐条与录像核对每个时间点和数字…', ru: 'Пишем разбор и сверяем каждый тайминг и число с реплеем…' },
  failedTitle: { en: 'The review did not come out', zh: '这次复盘没有写出来', ru: 'Не удалось составить разбор' },
  failedBody: { en: 'The coach could not finish a review it could back with the replay. Try again.', zh: '教练没能写出一份有录像依据的复盘。可以再试一次。', ru: 'Тренер не смог завершить разбор с полными доказательствами из реплея. Попробуйте снова.' },
  retry: { en: 'Try again', zh: '再试一次', ru: 'Попробовать снова' },
  goneTitle: { en: 'The replay of this game is no longer available', zh: '这局的录像已经没有了', ru: 'Реплей этого матча больше недоступен' },
  goneBody: { en: 'Valve keeps replays for about two weeks. Without the replay there is nothing to review honestly, so nothing is shown in its place.', zh: 'Valve 只保留大约两周的录像。没有录像就没有可以诚实复盘的东西，所以这里不放替代内容。', ru: 'Valve хранит реплеи около двух недель. Без реплея честный разбор невозможен.' },
  degradedBadge: {
    en: 'OpenDota Parsed Data Only · Replay Expired',
    zh: '仅基于 OpenDota 解析数据 · 录像已过期',
    ru: 'Только данные OpenDota · Реплей истёк',
  },
  degradedBannerTitle: {
    en: 'Valve .dem replay expired — OpenDota parsed match analysis only',
    zh: 'Valve 官方 .dem 录像已过期——当前仅基于 OpenDota 解析数据复盘',
    ru: 'Реплей Valve (.dem) истёк — разбор только по разобранным данным OpenDota',
  },
  degradedBannerBody: {
    en: 'Because Valve removes replays after ~14 days, this analysis reads OpenDota\'s parsed match JSON only (lanes, gold/XP curves, item timings, teamfight summaries, wards, Roshan, buybacks). It has no 1 Hz hero positioning, movement paths, spell cooldowns, control chains, or 2D moment replay. Import a local .dem file via DSH or the CLI to upgrade to a full replay review.',
    zh: 'Valve 录像通常在约 14 天后失效，因此本次复盘仅基于 OpenDota 解析的对局数据（对线补刀、经济曲线、出装时间、团战汇总、插眼与肉山/买活），缺少 1 Hz 站位走位、技能冷却、控制链与 2D 团战回放。若本机保留有该局 .dem 文件，可通过 DSH 或 CLI 本地导入升级为完整录像复盘。',
    ru: 'Valve хранит реплеи около 14 дней, поэтому этот разбор использует только разобранные данные OpenDota (лайнинг, графики золота/опыта, тайминги предметов, сводки драк, варды, Рошан, байбэки) — без посекундных позиций, маршрутов, перезарядок, цепочек контроля и 2D-повтора. Импорт локального .dem через DSH или CLI откроет полный разбор.',
  },
  degradedGoTitle: {
    en: 'Review from OpenDota parsed data',
    zh: '基于 OpenDota 解析数据复盘',
    ru: 'Разобрать по данным OpenDota',
  },
  degradedGoBody: {
    en: 'The Valve replay expired (>14 days), but OpenDota parsed this match. The coach can review your draft, laning numbers, gold tempo, item timings, wards, Roshan, and teamfight summaries — without 1 Hz positioning or 2D replays.',
    zh: '本局 Valve 录像已过期（超过 14 天），但 OpenDota 保留了解析数据。教练可围绕阵容、对线数据、经济节奏、出装时间、眼位、肉山与团战汇总生成诚实复盘（不含 1 Hz 走位与 2D 回放）。',
    ru: 'Реплей Valve истёк (>14 дней), но у OpenDota есть разобранные данные. Тренер разберёт драфт, лайнинг, темп золота, тайминги предметов, варды, Рошана и сводки драк — без посекундных позиций и 2D-повторов.',
  },
  degradedGo: {
    en: 'Review with OpenDota data',
    zh: '用 OpenDota 数据开始复盘',
    ru: 'Разобрать по данным OpenDota',
  },
  degradedChecked: {
    en: 'Times and numbers in this review were checked against OpenDota\'s parsed match records (Valve .dem replay expired).',
    zh: '这份复盘里的时间点和数字已与 OpenDota 解析数据核对过（Valve .dem 录像已过期）。',
    ru: 'Все тайминги и числа в этом разборе сверены с разобранными данными OpenDota (реплей Valve .dem истёк).',
  },
  noUrlTitle: { en: 'The replay is not ready yet', zh: '录像还没准备好', ru: 'Реплей ещё не готов' },
  noUrlBody: { en: 'A game that just ended takes a few minutes before its replay can be fetched. Try again shortly.', zh: '刚打完的比赛要等几分钟才能取到录像。稍后再试。', ru: 'После завершения матча реплей появляется через несколько минут. Попробуйте чуть позже.' },
  noUrlWaiting: { en: 'A game that just ended takes a few minutes before its replay can be fetched. Leave this page open: it will try again by itself in a few minutes. Or come back later.', zh: '刚打完的比赛要等几分钟才能取到录像。这个页面开着就行，过几分钟会自动再试一次；也可以稍后再回来。', ru: 'После завершения матча реплей появляется через пару минут. Оставьте страницу открытой — мы автоматически попробуем ещё раз.' },
  parseFailedTitle: { en: 'The replay could not be read', zh: '录像没有解析出来', ru: 'Не удалось прочитать реплей' },
  slowTitle: { en: 'The replay is slow to download', zh: '录像下载较慢', ru: 'Реплей скачивается медленно' },
  slowBody: { en: 'Fetching it from the replay server did not work this time. Trying another route by itself — leave this page open; you will be told when the review is ready.', zh: '这次从录像服务器取录像没有成功，正在自动换一条线路重试。页面开着就行，复盘好了会提醒你。', ru: 'С сервера реплеев скачать не удалось. Пробуем другой путь автоматически — оставьте страницу открытой, мы сообщим, когда разбор будет готов.' },
  parseFailedBody: { en: 'Fetching or reading the replay failed. It usually works on a second try.', zh: '取录像或解析时出了问题，通常再试一次就好。', ru: 'Ошибка загрузки или разбора реплея. Обычно повторная попытка помогает.' },
  offTitle: { en: 'Replay reviews are not switched on here', zh: '这里还没有开启录像复盘', ru: 'Разбор реплеев здесь не включён' },
  offBody: { en: 'This site cannot fetch replays right now, so it cannot review this game.', zh: '这个站点现在取不了录像，所以无法复盘这一局。', ru: 'Этот сервер сейчас не может скачивать реплеи.' },
  availErrTitle: { en: 'Could not reach the review service', zh: '暂时连不上复盘服务', ru: 'Не удалось связаться с сервисом разбора' },
  availErrBody: { en: 'Checking replay availability failed after several tries due to a temporary network or server error. Try again shortly.', zh: '多次拉取本局复盘状态均遇到网络或服务异常，并非本站未开启复盘。请稍后点击重试。', ru: 'Не удалось проверить статус реплея после нескольких попыток из-за временной ошибки сети или сервера. Попробуйте ещё раз.' },
  unavailableTitle: { en: 'Cannot generate a review right now', zh: '暂时无法生成', ru: 'Сейчас не удаётся создать разбор' },
  unavailable: { en: 'The coach is not available right now.', zh: '教练暂时不可用。', ru: 'Тренер сейчас недоступен.' },
  dshNoModelTitle: { en: 'No model in DSH yet', zh: 'DSH 里还没有可用的模型', ru: 'В DSH пока нет модели' },
  dshNoModel: {
    en: 'In DSH the review runs on your own model. Add your DeepSeek key (DSH\'s API-key dialog, or start dsh web with DEEPSEEK_API_KEY set), pick a model, then reload this page.',
    zh: '在 DSH 里，复盘用的是你自己的模型。先填好 DeepSeek Key（DSH 的 API Key 窗口，或者启动 dsh web 时设置 DEEPSEEK_API_KEY），选一个模型，再刷新这个页面。',
    ru: 'В DSH разбор пишет ваша модель. Добавьте ключ DeepSeek (окно API-ключа в DSH или переменная DEEPSEEK_API_KEY при запуске dsh web), выберите модель и обновите страницу.',
  },
  rate: { en: 'Too many reviews started from here. Try again in a few minutes.', zh: '从这里发起的复盘太多了，过几分钟再试。', ru: 'Слишком много разборов с вашего адреса. Попробуйте через несколько минут.' },
  busy: { en: 'The coach is at capacity. Try again later.', zh: '教练现在忙不过来，稍后再试。', ru: 'Тренер сейчас перегружен. Попробуйте позже.' },
  daily: { en: "Today's reviews on dota2.ai's own model are used up; they come back tomorrow.", zh: '今天 dota2.ai 自带模型的复盘名额用完了，明天恢复。', ru: 'Разборы на модели dota2.ai на сегодня закончились; завтра снова будут.' },
  rateWait: { en: 'Too many reviews started from here. It starts on its own in {t}.', zh: '从这里发起的复盘太多了，{t} 后自动开始。', ru: 'Слишком много запросов. Автозапуск через {t}.' },
  busyWait: { en: 'The coach is at capacity. It tries again on its own in {t}.', zh: '教练现在忙不过来，{t} 后自动再试。', ru: 'Тренер перегружен. Автоповтор через {t}.' },
  unknownHero: { en: 'That hero is not in this game.', zh: '这局里没有这个英雄。', ru: 'Этого героя не было в матче.' },
  scoreboard: { en: 'Scoreboard', zh: '记分板', ru: 'Таблица матча' },
  checked: { en: 'Times and numbers in this review were checked against the replay records.', zh: '这份复盘里的时间点和数字已经和录像记录核对过。', ru: 'Все тайминги и числа в этом разборе сверены с записями реплея.' },
  dropped: { en: 'removed for lack of evidence', zh: '条因缺少依据被删去', ru: 'удалено из-за нехватки доказательств' },
  cacheStaleBadge: { en: 'Cached · v{v}', zh: '已命中旧版缓存 · v{v}', ru: 'Кэш · v{v}' },
  cacheStaleText: {
    en: 'Showing the saved review from coach v{v} (latest is v{latest}). Reopening this hero reuses cache without re-running the model.',
    zh: '当前展示已缓存的教练 v{v} 复盘（最新为 v{latest}）。再次打开同一英雄会直接命中缓存，不会重复跑模型。',
    ru: 'Показан сохранённый разбор тренера v{v} (актуальная версия — v{latest}). Повторное открытие использует кэш без повторного запуска модели.',
  },
  cacheStaleTextPlain: {
    en: 'Showing a saved review from an earlier coach version (v{v}). Reopening this hero reuses cache without re-running the model.',
    zh: '当前展示已缓存的较早版本复盘（v{v}）。再次打开同一英雄会直接命中缓存，不会重复跑模型。',
    ru: 'Показан сохранённый разбор более ранней версии тренера (v{v}). Повторное открытие использует кэш.',
  },
  cacheRegen: { en: 'Regenerate (v{latest})', zh: '用最新版重跑（v{latest}）', ru: 'Обновить до v{latest}' },
  cacheRegenPlain: { en: 'Regenerate review', zh: '重新生成复盘', ru: 'Пересоздать разбор' },
  cacheRegenFailed: {
    en: 'Updating to the latest coach version did not finish; still showing the saved review. You can try again.',
    zh: '按最新版重新生成未完成，已继续保留这份缓存复盘，可以稍后再试。',
    ru: 'Не удалось обновить разбор до новой версии; показываем сохранённый вариант. Можно попробовать снова.',
  },
  cacheWeb: {
    en: 'Web cloud cache: saved on dota2.ai per hero, language, plan, and model — reopening the same selection loads directly from cache without re-running. Changing language, plan, or model creates its own review. DSH desktop reviews stay local and private on your machine and are separate from this web cache (only parsed replay traces can be reused).',
    zh: '网页云端缓存：按英雄、语言、思路与模型保存在 dota2.ai；再次打开同一选择会直接命中缓存，不重复解析或重跑模型。切换语言、思路或模型会分别保存；DSH 桌面端的复盘仅保存在你本机，与网页缓存互相独立（仅解析后的录像数据可复用）。',
    ru: 'Облачный кэш сайта: хранится на dota2.ai по герою, языку, плану и модели — повторное открытие сразу берётся из кэша без перезапуска. Смена языка, плана или модели создаёт отдельный разбор. Разборы в приложении DSH хранятся локально и отдельно от веб-кэша (переиспользуются только разобранные реплеи).',
  },
  cacheDsh: {
    en: 'Local private DSH cache ($DSH_HOME/dota2ai): saved on this machine per hero, language, plan, and model — reopening loads instantly without re-running. Local reviews stay private and are never auto-published to dota2.ai (separate from web cache; only parsed replay traces may be reused from dota2.ai).',
    zh: 'DSH 本地私有缓存（$DSH_HOME/dota2ai）：按英雄、语言、思路与模型保存在本机；再次打开直接命中缓存，不重复跑模型。本地复盘保持私有，不会自动发布到公共网页 dota2.ai（与网页缓存互相独立，仅解析后的录像数据可从 dota2.ai 复用）。',
    ru: 'Локальный приватный кэш DSH ($DSH_HOME/dota2ai): хранится на этом устройстве по герою, языку, плану и модели — повторное открытие мгновенно берёт кэш. Локальные разборы приватны и не публикуются на dota2.ai автоматически (отдельно от веб-кэша; переиспользуются только разобранные реплеи).',
  },
  cacheStartWeb: {
    en: 'Reviews are cached on dota2.ai per hero, language, plan, and model so reopening loads instantly. Separate from local private DSH reviews.',
    zh: '网页端按英雄、语言、思路与模型云端缓存，再次打开直接命中；与 DSH 本机私有缓存互相独立（仅解析后的录像数据可复用）。',
    ru: 'Разборы кэшируются на dota2.ai по герою, языку, плану и модели — повторное открытие мгновенно. Отдельно от локального кэша DSH.',
  },
  cacheStartDsh: {
    en: 'Reviews are cached locally in $DSH_HOME/dota2ai per hero, language, plan, and model — private and separate from dota2.ai web cache (parsed replay traces can still be reused).',
    zh: 'DSH 复盘按英雄、语言、思路与模型保存在本机 $DSH_HOME/dota2ai，保持私有并与网页端云端缓存互相独立（解析后的录像数据可复用）。',
    ru: 'Разборы сохраняются локально в $DSH_HOME/dota2ai по герою, языку, плану и модели — приватно и отдельно от облачного кэша dota2.ai (разобранные реплеи могут переиспользоваться).',
  },
  q1: { en: 'Which of my deaths was the most avoidable?', zh: '我哪一次阵亡最不应该？', ru: 'Какой из моих смертей было проще всего избежать?' },
  qFinding: { en: 'what exactly should I have done instead?', zh: '具体应该怎么打？', ru: 'что именно мне следовало сделать иначе?' },
  navLabel: { en: 'Analysis sections', zh: '复盘分区导航', ru: 'Разделы разбора' },
  navVerdict: { en: 'Verdict', zh: '核心结论', ru: 'Итог' },
  // The poster look's bar (#633): the sections of its page, in a player's words.
  navTop: { en: 'Verdict', zh: '结论', ru: 'Итог' },
  navGood: { en: 'Done well', zh: '做得好的', ru: 'Что получилось' },
  navFixes: { en: 'To change', zh: '要改的', ru: 'Что изменить' },
  navFocus: { en: 'Next game', zh: '下一局', ru: 'Следующая игра' },
  navTeam: { en: 'Ten players', zh: '十个人', ru: 'Игроки' },
  navGame: { en: 'Whole game', zh: '整局过程', ru: 'Весь матч' },
  navPosterMap: { en: 'Map', zh: '地图', ru: 'Карта' },
  navSummary: { en: 'Pros & Cons', zh: '优缺点', ru: 'Плюсы и минусы' },
  navBlueprint: { en: '5v5 Blueprint', zh: '阵容赢法', ru: 'План 5v5' },
  navChapters: { en: 'Walkthrough', zh: '逐层复盘', ru: 'По этапам' },
  navMap: { en: 'Tactical Map', zh: '战术地图', ru: 'Карта' },
  navWhole: { en: 'Whole Game', zh: '整局数据', ru: 'Весь матч' },
  coachHide: { en: 'Wide mode', zh: '收起教练栏', ru: 'Свернуть чат' },
  coachShow: { en: 'Ask coach', zh: '展开问教练', ru: 'Спросить тренера' },
  coachJump: { en: 'Ask coach', zh: '问教练', ru: 'Тренер' },
  coachFab: { en: 'Ask the coach', zh: '问教练 · 追问本局', ru: 'Спросить ИИ-тренера' },
} as const;

const T = MATCH_PAGE_COPY;

/** Longer than this (a day's parse ceiling, say), a refusal is said once and not waited out on the page. */
const MAX_AUTO_WAIT_SEC = 15 * 60;
/**
 * A replay that is not ready yet (the game just ended): how often the page asks whether it may be tried again,
 * and how many times it goes again by itself before leaving it to the reader. The server allows a new try five
 * minutes after a failed one. An object so a test can shorten the wait.
 */
export const REPLAY_NOT_READY = { askEveryMs: 30_000, triesByItself: 3 };
/** A download that failed (a CDN edge, a worker that did not answer): tried again by itself a few times, the server's wait apart. */
export const DOWNLOAD_RETRY = { minWaitMs: 5_000, triesByItself: 3, reasons: new Set(['download_failed', 'worker_failed', 'timeout']) };
/** If a parse wait is ever stranded on `parse: none` after prepare finished, poll briefly before handing control back to the reader. */
export const PARSE_STALL_RECOVERY = { pollMs: 2_500, maxPolls: 3 };

const clockOf = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

/** The four steps of the wait, and which one is live. */
export function journeyStep(avail: Availability | null, state: ReviewState | null): number {
  if (state?.status === 'running') return state.steps.length >= 6 ? 3 : 2;
  if (avail && !avail.trace && avail.parse?.status === 'running') return ['extracting', 'building', 'storing'].includes(avail.parse.stage ?? '') ? 1 : 0;
  return avail?.trace ? 2 : 0;
}

export const heroLabel = (hero: AgentHero, lang: Lang) => hero[lang] ?? hero.en;

const intentKey = (matchId: string, hero: string, plan: string | null = null, model: string | null = null, focusFight: string | null = null) => `dota2ai.review-intent.${matchId}.${hero}${plan ? `.${plan}` : ''}${focusFight ? `.ff-${focusFight.slice(6)}` : ''}${model ? `.m-${model}` : ''}`;
const legacyIntentKey = (matchId: string, hero: string, lang: Lang, plan: string | null = null, model: string | null = null, focusFight: string | null = null) => `dota2ai.review-intent.${matchId}.${hero}.${lang}${plan ? `.${plan}` : ''}${focusFight ? `.ff-${focusFight.slice(6)}` : ''}${model ? `.m-${model}` : ''}`;
const focusKeyStorageKey = (matchId: string, hero: string, plan: string | null = null, model: string | null = null, focusFight: string | null = null) => `dota2ai.review-focus-key.${matchId}.${hero}${plan ? `.${plan}` : ''}${focusFight ? `.ff-${focusFight.slice(6)}` : ''}${model ? `.m-${model}` : ''}`;
const session = () => { try { return window.sessionStorage; } catch { return null; } };
const readPersistedFocusKey = (matchId: string, hero: string | null, plan: string | null = null, model: string | null = null, focusFight: string | null = null): string | null => {
  if (!hero) return null;
  try { return activeFocusKey(session()?.getItem(focusKeyStorageKey(matchId, hero, plan, model, focusFight))); } catch { return null; }
};
const writePersistedFocusKey = (matchId: string, hero: string | null, plan: string | null, model: string | null, focusFight: string | null, key: string | null): void => {
  if (!hero) return;
  try {
    const k = focusKeyStorageKey(matchId, hero, plan, model, focusFight);
    if (key) session()?.setItem(k, key);
    else session()?.removeItem(k);
  } catch { /* storage blocked */ }
};

export function useMatchReviewMachine(matchId: string, lang: Lang) {
  const [search, setSearch] = useSearchParams();
  const user = useUserState();
  // How this visit arrived: a teammate's "send to my team" link, or someone's own review shared.
  const refParam = search.get('ref');
  const arrivedBy: 'team' | 'share' | null = refParam === 'team' || refParam === 'share' ? refParam : null;
  const [autoHeroDismissedFor, setAutoHeroDismissedFor] = useState<string | null>(null);
  const t = (b: Bi) => b[lang] ?? b.en;
  const valid = parseMatchInput(matchId) === matchId;
  const [avail, setAvail] = useState<Availability | null>(null);
  const [availError, setAvailError] = useState(false);
  const [report, setReport] = useState<CoachReport | null | 'failed'>(null);
  const [scoreboardError, setScoreboardError] = useState<{ status?: number; code?: string; retryAfterSec?: number } | null>(null);
  const [state, setState] = useState<ReviewState | null>(null);
  // The selection (match|hero|lang|plan) the reader said "go" for. Kept as that key, not a flag, so the render in
  // which the selection changes cannot carry one selection's go over to the next.
  const [intentOf, setIntentOf] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // This site's model said no for now (a full day, at capacity, the caller's limit): the page also says where the
  // same review runs on the reader's own model. 'daily': the day's reviews are used up.
  // Kept per selection: another hero or language is another request.
  const [ownModelFor, setOwnModel] = useState<null | { sel: string; kind: 'refused' | 'daily' }>(null);
  // Each selection (match|hero|lang|plan) waits out its own refusal: a later one for another selection does not
  // replace it. A parse is the match's, so a refused one is waited out by every selection that joined it.
  const [waits, setWaits] = useState<Record<string, { until: number; kind: 'rate' | 'busy' }>>({});
  const [, setClock] = useState(0);
  // Counts finished availability requests, successful or not, so the poll below always gets its next turn.
  const [availTick, setAvailTick] = useState(0);
  const resumed = useRef(false);
  // The match whose trace is known to exist but has not been loaded here yet; it means nothing for another match.
  const [expectFor, setExpectFor] = useState<string | null>(null);
  const expectTrace = expectFor === matchId;

  // The match on screen now. An availability answer for a match the reader has left is dropped, and a stale
  // GET that began before POST /prepare answered cannot overwrite the fresher running/failed parse state.
  const onMatch = useRef(matchId);
  onMatch.current = matchId;
  const wantRef = useRef<(on: boolean) => void>(() => {});
  const clearMatchIntent = useCallback(() => {
    setIntentOf(null);
    try {
      const s = session();
      if (!s) return;
      const prefix = `dota2ai.review-intent.${matchId}.`;
      if (typeof s.length === 'number' && typeof s.key === 'function') {
        const toRemove: string[] = [];
        for (let i = 0; i < s.length; i += 1) {
          const k = s.key(i);
          if (k && k.startsWith(prefix)) toRemove.push(k);
        }
        for (const k of toRemove) s.removeItem(k);
      }
    } catch { /* storage blocked */ }
  }, [matchId]);
  const availSeq = useRef(0);
  const loadAvail = useCallback(async (signal?: AbortSignal): Promise<boolean> => {
    const seq = ++availSeq.current;
    try {
      const next = await fetchAvailability(matchId, signal);
      if (onMatch.current !== matchId || availSeq.current !== seq) return false;
      // Only a server-confirmed running parse re-arms the one-time resume if it later dies with its instance;
      // an optimistic `running` from POST /prepare must not re-arm resume if the very next GET says `none`.
      if (!next.trace && next.parse?.status === 'running') resumed.current = false;
      // If availability polling discovers the replay expired (`replay_gone`) with OpenDota degraded mode
      // available, clear pending full-replay intent (matching `applyParse`) so an OpenDota degraded model
      // run is never auto-POSTed without an explicit click after seeing the degraded banner.
      if (!next.trace && next.degraded_available === true && next.parse?.status === 'failed' && next.parse.reason === 'replay_gone') {
        wantRef.current(false);
        clearMatchIntent();
      }
      setAvailError(false);
      setAvail(next);
      setAvailTick((n) => n + 1);
      return true;
    } catch (e) {
      if ((e as Error).name === 'AbortError' || onMatch.current !== matchId) return false;
      // A request that failed tells us nothing: keep what we know. With nothing known yet the page stays on
      // "opening" and asks again (below), rather than conclude that reviews are switched off.
      setAvailTick((n) => n + 1);
      return false;
    }
  }, [matchId, clearMatchIntent]);

  const boardSeq = useRef(0);
  const retryAc = useRef<AbortController | null>(null);
  const loadScoreboard = useCallback(async (signal?: AbortSignal) => {
    const seq = ++boardSeq.current;
    try {
      const next = await fetchScoreboard(matchId, { signal });
      if (onMatch.current !== matchId || boardSeq.current !== seq) return;
      setScoreboardError(null);
      setReport(next);
    } catch (e) {
      if ((e as Error)?.name === 'AbortError' || onMatch.current !== matchId || boardSeq.current !== seq) return;
      setReport('failed');
      if (e instanceof CoachApiError) {
        setScoreboardError({ status: e.status, code: e.code, retryAfterSec: e.retryAfterSec });
      } else {
        setScoreboardError({ code: 'network' });
      }
    }
  }, [matchId]);

  useEffect(() => {
    if (!valid) return undefined;
    retryAc.current?.abort();
    retryAc.current = null;
    const ac = new AbortController();
    setAvail(null); setAvailTick(0); setAvailError(false); setReport(null); setScoreboardError(null);
    void loadAvail(ac.signal);
    void loadScoreboard(ac.signal);
    return () => { ac.abort(); retryAc.current?.abort(); retryAc.current = null; };
  }, [matchId, valid, loadAvail, loadScoreboard]);

  const retryOpen = useCallback(() => {
    if (!valid) return;
    retryAc.current?.abort();
    const ac = new AbortController();
    retryAc.current = ac;
    setAvail(null);
    setAvailTick(0);
    setAvailError(false);
    setReport(null);
    setScoreboardError(null);
    void loadAvail(ac.signal);
    void loadScoreboard(ac.signal);
  }, [valid, loadAvail, loadScoreboard]);

  const board = report && report !== 'failed' ? report : null;
  // The roster: from the replay (or OpenDota degraded roster) when available, else from the scoreboard (same hero keys).
  const roster: AgentHero[] = useMemo(() => {
    if (avail?.trace || (avail?.degraded_available && avail.heroes?.length > 0)) return avail.heroes;
    return (board?.players ?? []).map((p) => ({
      hero: p.hero.slug,
      team: p.radiant ? 'radiant' as const : 'dire' as const,
      hero_id: p.hero.id,
      en: p.hero.en,
      zh: p.hero.zh,
      ...(p.hero.ru ? { ru: p.hero.ru } : {}),
    }));
  }, [avail, board]);

  // The first answer has not come (the request failed): ask again every few seconds.
  useEffect(() => {
    if (!valid || avail || availError || availTick === 0) return undefined;
    // After a handful of tries stop waiting and offer a clear retryable network error instead of
    // pretending replay reviews are switched off.
    if (availTick >= 5) { setAvailError(true); return undefined; }
    const ac = new AbortController();
    const timer = setTimeout(() => { void loadAvail(ac.signal); }, 3000);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [valid, avail, availError, availTick, loadAvail]);

  // ?hero=<key>, or an older ?p=<slot> link resolved through the scoreboard.
  const explicitHero = useMemo(() => {
    const key = search.get('hero');
    if (key) return roster.find((h) => h.hero === key) ?? null;
    const slot = search.has('p') ? Number(search.get('p')) : null;
    const id = slot != null && board ? board.players?.[slot]?.hero.id : null;
    return id != null ? roster.find((h) => h.hero_id === id) ?? null : null;
  }, [roster, search, board]);

  // Match bound Steam account(s) against the scoreboard so returning players skip manual hero picking
  // (never skips the picker on teammate share links `?ref=team`, unknown `?hero=`, or after clicking "Change hero").
  const matchedMySeat = useMemo(() => {
    if (!board?.players?.length || user.accounts.length === 0) return null;
    const myIds = myAccountIdSet(user);
    const hits = board.players.filter((p) => p.account_id != null && myIds.has(String(p.account_id)));
    if (hits.length === 0) return null;
    const primaryHit = user.primaryAccountId
      ? hits.find((p) => String(p.account_id) === user.primaryAccountId)
      : null;
    return primaryHit ?? (hits.length === 1 ? hits[0] : null);
  }, [board, user]);

  const autoHero = useMemo(() => {
    if (explicitHero || search.has('hero') || search.has('p') || arrivedBy === 'team' || search.get('mode') === 'team') return null;
    if (autoHeroDismissedFor === matchId || !matchedMySeat) return null;
    return roster.find((h) => h.hero_id === matchedMySeat.hero.id || h.hero === matchedMySeat.hero.slug) ?? null;
  }, [explicitHero, search, arrivedBy, autoHeroDismissedFor, matchId, matchedMySeat, roster]);

  const hero = explicitHero ?? autoHero;
  const autoSelectedMine = Boolean(!explicitHero && autoHero);
  const heroKey = hero?.hero ?? null;
  const selectedPlayer = useMemo(() => {
    if (!hero || !board?.players?.length) return null;
    return board.players.find((p) => (hero.hero_id != null && p.hero.id === hero.hero_id) || p.hero.slug === hero.hero) ?? null;
  }, [hero, board]);
  const selectedPlayerAccountId = useMemo(
    () => normalizePublicAccountId(selectedPlayer?.account_id),
    [selectedPlayer],
  );
  const selectedPlayerRole = useMemo(() => {
    const role = selectedPlayer?.role;
    if (!role) return null;
    if (typeof role.pos === 'number' && Number.isInteger(role.pos) && role.pos >= 1 && role.pos <= 5) {
      return `position_${role.pos}`;
    }
    return role.kind === 'core' || role.kind === 'support' ? role.kind : null;
  }, [selectedPlayer]);
  const isViewingOthersHero = Boolean(selectedPlayerAccountId && user.accounts.length > 0 && !isMyAccount(selectedPlayerAccountId, user));
  const isConfirmedMySeat = Boolean(selectedPlayerAccountId && user.accounts.length > 0 && isMyAccount(selectedPlayerAccountId, user));
  const focusAccountId = isViewingOthersHero
    ? null
    : selectedPlayerAccountId && (user.accounts.length === 0 || isMyAccount(selectedPlayerAccountId, user))
      ? selectedPlayerAccountId
      : user.primaryAccountId ?? null;
  const accountFocus = useActiveFocus(focusAccountId ?? undefined);
  const legacyFocus = useActiveFocus();
  const pinnedFocus = accountFocus ?? (!isViewingOthersHero && user.accounts.length === 0 && legacyFocus && !legacyFocus.accountId ? legacyFocus : null);
  const activeFocusForReview: ActiveFocusPayload | null = useMemo(() => {
    const currentMatchNum = Number(matchId);
    const fromMatchNum = Number(pinnedFocus?.fromMatch);
    const isStrictlyNewer = Number.isFinite(currentMatchNum)
      && currentMatchNum > 0
      && Number.isFinite(fromMatchNum)
      && fromMatchNum > 0
      && currentMatchNum > fromMatchNum;
    const confirmedOwner = pinnedFocus?.accountId
      ? Boolean(selectedPlayerAccountId && selectedPlayerAccountId === pinnedFocus.accountId && isConfirmedMySeat)
      : (user.accounts.length === 0 && !isViewingOthersHero);
    if (!pinnedFocus || isViewingOthersHero || !isStrictlyNewer || !confirmedOwner) return null;
    const sourceRole = (typeof pinnedFocus.source_role === 'string' && pinnedFocus.source_role.trim()
      ? pinnedFocus.source_role.trim()
      : normalizeFocusRole(pinnedFocus.role)) ?? undefined;
    return {
      title: pinnedFocus.title,
      cue: pinnedFocus.cue,
      action: pinnedFocus.action,
      check_domain: pinnedFocus.check_domain,
      ...(pinnedFocus.hero ? { source_hero: pinnedFocus.hero } : {}),
      ...(sourceRole ? { source_role: sourceRole } : {}),
    };
  }, [pinnedFocus, isViewingOthersHero, isConfirmedMySeat, selectedPlayerAccountId, user.accounts.length, matchId]);
  const [rejectedFocusKeys, setRejectedFocusKeys] = useState<Record<string, true>>({});
  const rawDerivedFocusKey = useMemo(() => activeFocusKey(activeFocusForReview), [activeFocusForReview]);
  const focusRejected = Boolean(rawDerivedFocusKey && rejectedFocusKeys[rawDerivedFocusKey]);
  const effectiveActiveFocus = focusRejected ? null : activeFocusForReview;
  const activeFocusRef = useRef<ActiveFocusPayload | null>(effectiveActiveFocus);
  activeFocusRef.current = effectiveActiveFocus;

  // The plan the reader named for this game (?plan=), if any: a review made for it is its own review.
  const plan = planKey(search.get('plan'));
  const pickPlan = (key: string | null) => {
    const next = new URLSearchParams(search);
    if (key) next.set('plan', key); else next.delete('plan');
    setSearch(next, { replace: true });
  };
  // Optional turning-point fight tagged by the player before starting (?focus_fight=fight:<n>).
  const focusFight = focusFightKey(search.get('focus_fight'));
  const pickFocusFight = (ref: string | null) => {
    const validRef = focusFightKey(ref);
    const next = new URLSearchParams(search);
    if (validRef) next.set('focus_fight', validRef); else next.delete('focus_fight');
    setSearch(next, { replace: true });
  };

  // The model the reader chose (?model=), when this server offers it and it is not the default: a review written
  // by it is its own review. Anything else (none named, the default by name, one not offered here) is the default.
  const offered = avail?.models ?? [];
  const modelMeta = avail?.model_meta;
  const defaultModel = avail?.default_model ?? offered[0] ?? null;
  const rawModel = search.get('model');
  const named = rawModel && offered.includes(rawModel) ? rawModel : modelId(rawModel);
  const model = named && named !== defaultModel && offered.includes(named) ? named : null;
  const labelForModel = (id: string) => modelMeta?.[id]?.label ?? modelLabel(id);
  const waitForModel = (id: string) => {
    if (modelMeta && Object.prototype.hasOwnProperty.call(modelMeta, id)) {
      const m = modelMeta[id]?.minutes;
      if (!m) return null;
      const n = m[0] === m[1] ? String(m[0]) : `${m[0]}–${m[1]}`;
      return lang === 'zh' ? `约 ${n} 分钟` : lang === 'ru' ? `около ${n} мин.` : `about ${n} minutes`;
    }
    return modelWait(id, lang);
  };
  const slowForModel = (id: string) => {
    if (modelMeta && Object.prototype.hasOwnProperty.call(modelMeta, id)) {
      const m = modelMeta[id]?.minutes;
      return m == null || m[1] > 5;
    }
    return writesSlowly(id);
  };
  const pickModel = (id: string) => {
    const next = new URLSearchParams(search);
    if (id !== defaultModel) next.set('model', id); else next.delete('model');
    setSearch(next, { replace: true });
  };

  const writer = model ?? defaultModel;
  const writtenBy = writer;
  const slow = writer != null && slowForModel(writer);
  const timed = writer != null ? waitForModel(writer) : null;
  const quickWait = waitForModel(DEFAULT_AGENT_MODEL);
  const goTime = !slow ? t(T.goTime)
    : timed != null ? t(T.goTimeSlow).replace('{m}', labelForModel(writer)).replace('{t}', timed) + (offered.includes(DEFAULT_AGENT_MODEL) && quickWait ? t(T.goTimeQuick).replace('{d}', labelForModel(DEFAULT_AGENT_MODEL)).replace('{t}', quickWait) : lang === 'zh' ? '。' : '.')
      : null;
  const workTime = writer != null && timed != null ? t(T.workTime).replace('{m}', labelForModel(writer)).replace('{t}', timed) : null;
  const hasTrace = avail?.trace === true;
  const degradedAvailable = Boolean(!hasTrace && avail?.degraded_available === true);
  const canReview = hasTrace || degradedAvailable;
  const parse = avail && !avail.trace ? avail.parse ?? { status: 'none' as const } : null;

  const pickHero = (key: string | null) => {
    if (!key) setAutoHeroDismissedFor(matchId);
    const next = new URLSearchParams(search);
    next.delete('p'); next.delete('pos');
    if (key) next.set('hero', key); else next.delete('hero');
    setSearch(next, { replace: false });
  };

  // The reader's "go" survives a reload of this tab and language toggles, because one review job generates all 3 languages.
  const baseSelection = `${matchId}|${heroKey}|${plan ?? ''}|${focusFight ?? ''}|${model ?? ''}`;
  useEffect(() => {
    const s = session();
    const has = Boolean(heroKey && (s?.getItem(intentKey(matchId, heroKey, plan, model, focusFight)) === '1' || s?.getItem(legacyIntentKey(matchId, heroKey, lang, plan, model, focusFight)) === '1'));
    setIntentOf(has ? baseSelection : null);
    setNotice(null);
  }, [matchId, heroKey, lang, plan, focusFight, model, baseSelection]);
  const want = (on: boolean) => {
    if (!heroKey) return;
    setIntentOf(on ? baseSelection : null);
    try {
      if (on) session()?.setItem(intentKey(matchId, heroKey, plan, model, focusFight), '1');
      else {
        session()?.removeItem(intentKey(matchId, heroKey, plan, model, focusFight));
        for (const l of ['en', 'zh', 'ru'] as const) session()?.removeItem(legacyIntentKey(matchId, heroKey, l, plan, model, focusFight));
      }
    } catch { /* storage blocked */ }
  };
  wantRef.current = want;

  // What the reader is looking at now. An answer that was asked for under another hero or language
  // belongs to that selection and is dropped when it arrives.
  const derivedFocusKey = focusRejected ? null : rawDerivedFocusKey;
  const [persistedFocusEntry, setPersistedFocusEntry] = useState<{ base: string; key: string | null }>(() => ({
    base: baseSelection,
    key: readPersistedFocusKey(matchId, heroKey, plan, model, focusFight),
  }));
  useEffect(() => {
    setPersistedFocusEntry({ base: baseSelection, key: readPersistedFocusKey(matchId, heroKey, plan, model, focusFight) });
  }, [baseSelection, matchId, heroKey, plan, model, focusFight]);
  const persistedFocusKey = persistedFocusEntry.base === baseSelection
    ? persistedFocusEntry.key
    : readPersistedFocusKey(matchId, heroKey, plan, model, focusFight);
  const desiredFocusKey = derivedFocusKey ?? persistedFocusKey;

  const reviewSource = hasTrace ? 'trace' : degradedAvailable ? 'degraded' : 'none';
  const reviewBaseSelection = `${baseSelection}|${reviewSource}|${desiredFocusKey ?? ''}`;
  const selection = `${matchId}|${heroKey}|${lang}|${plan ?? ''}|${focusFight ?? ''}|${model ?? ''}`;
  const reviewSelection = `${selection}|${reviewSource}|${desiredFocusKey ?? ''}`;
  const selected = useRef(selection);
  selected.current = selection;
  const reviewSelected = useRef(reviewSelection);
  reviewSelected.current = reviewSelection;
  const intent = intentOf === baseSelection;
  /** The refusal's wait, when it was for what is on screen now. */
  const wait = waits[selection] ?? null;
  const [reviewTick, setReviewTick] = useState(0);
  // Keep track of which (match|hero|plan|focusFight|model|source|focusKey) the current state belongs to, so toggling language
  // switches instantaneously from the pre-generated trilingual bundle while upgrading degraded -> full trace refetches.
  const stateBaseRef = useRef<string | null>(null);
  const stateRef = useRef<ReviewState | null>(null);
  stateRef.current = state;
  const loadReview = useCallback(async (signal?: AbortSignal) => {
    if (!heroKey) return;
    const fk = desiredFocusKey;
    const asked = `${matchId}|${heroKey}|${lang}|${plan ?? ''}|${focusFight ?? ''}|${model ?? ''}|${reviewSource}|${fk ?? ''}`;
    const baseSel = `${matchId}|${heroKey}|${plan ?? ''}|${focusFight ?? ''}|${model ?? ''}|${reviewSource}|${fk ?? ''}`;
    try {
      const next = await fetchReview(matchId, heroKey, lang, signal, plan, model, focusFight, fk);
      if (reviewSelected.current === asked) {
        const nextFk = ('focus_key' in next && typeof next.focus_key === 'string' && next.focus_key) ? activeFocusKey(next.focus_key) : null;
        if (nextFk && (next.status === 'ready' || next.status === 'running')) {
          writePersistedFocusKey(matchId, heroKey, plan, model, focusFight, nextFk);
          setPersistedFocusEntry({ base: baseSelection, key: nextFk });
        }
        stateBaseRef.current = baseSel;
        setState(next);
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError' || reviewSelected.current !== asked) return;
      if (e instanceof AgentApiError && e.code === 'invalid_focus_fight' && focusFight) {
        pickFocusFight(null);
        return;
      }
      // A request that failed is not a review that failed: while one is running, keep waiting and ask again.
      setState((prev) => (prev?.status === 'running' ? prev : { status: 'failed' }));
    }
    if (reviewSelected.current === asked) setReviewTick((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId, heroKey, lang, plan, focusFight, model, reviewSource, desiredFocusKey]);

  useEffect(() => {
    if (!heroKey || !canReview) { setState(null); stateBaseRef.current = null; return undefined; }
    // Instant zero-network switch when switching language within the same current-version trilingual review bundle,
    // or preserve an already-matching running/ready review for the same selection & focus key.
    const cur = stateRef.current;
    if (stateBaseRef.current === reviewBaseSelection && cur) {
      if (cur.status === 'running') return undefined;
      if (cur.status === 'ready' && !cur.stale_version && cur.reviews?.[lang]) {
        setState({ ...cur, review: cur.reviews[lang]! });
        return undefined;
      }
      if (cur.status === 'ready' && cur.review?.lang === lang) return undefined;
    }
    setState(null);
    const ac = new AbortController();
    void loadReview(ac.signal);
    return () => ac.abort();
  }, [heroKey, canReview, reviewBaseSelection, lang, loadReview]);

  // While something is being worked on, ask how far it is every couple of seconds.
  const parsing = parse?.status === 'running';
  useEffect(() => {
    // Also while a trace is known to exist that this page has not loaded yet (prepare answered "ready").
    if (!parsing && !(expectTrace && !hasTrace)) return undefined;
    const ac = new AbortController();
    const timer = setTimeout(() => { void loadAvail(ac.signal); }, 2500);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [parsing, expectTrace, hasTrace, availTick, loadAvail]);
  useEffect(() => {
    if (state?.status !== 'running') return undefined;
    const ac = new AbortController();
    const timer = setTimeout(() => { void loadReview(ac.signal); }, 2500);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [state, reviewTick, loadReview]);

  /** What prepare answered is the parse state now: a refresh that fails right after must not lose it. */
  const applyParse = (p: ParseState) => {
    availSeq.current += 1;
    if (p.status === 'running' || p.status === 'failed') setAvail((prev) => (prev && !prev.trace ? { ...prev, parse: p } : prev));
    // If a parse ends with `replay_gone`, clear full-replay auto-intent so an OpenDota-parsed degraded
    // review requires an explicit reader click after seeing the degraded banner.
    if (p.status === 'failed' && p.reason === 'replay_gone') {
      want(false);
      clearMatchIntent();
    }
    // Parsing is unavailable on the server: leave the wait screen instead of staying on "Fetch the replay".
    if (p.status === 'unavailable') {
      setAvail((prev) => (prev && !prev.trace ? { ...prev, can_parse: false } : prev));
      want(false);
    }
    // Someone else's parse finished in between: the trace is there but this page has not seen it yet.
    if (p.status === 'ready') setExpectFor(matchId);
    setAvailTick((n) => n + 1);
  };

  /** `askedFor`: the selection(s) the refused request was sent for, which the reader may since have left. */
  const refuse = (e: unknown, askedFor: string | string[] = selected.current) => {
    const asked = Array.isArray(askedFor) ? askedFor : [askedFor];
    const status = e instanceof AgentApiError ? e.status : 0;
    const after = e instanceof AgentApiError ? e.retryAfterSec ?? 0 : 0;
    const daily = e instanceof AgentApiError && e.code === 'daily_cap';
    const here = asked.includes(selected.current);
    const autoWaits = !daily && (status === 429 || status === 503) && after > 0 && after <= MAX_AUTO_WAIT_SEC;
    trackEvent('review_refused', { matchId, reason: daily ? 'daily_cap' : status === 429 ? 'rate' : status === 503 ? 'busy' : 'unavailable', waits: autoWaits });
    if (here && (status === 429 || status === 503)) setOwnModel({ sel: selected.current, kind: daily ? 'daily' : 'refused' });
    if (autoWaits) {
      if (here) setNotice(null);
      const next = { until: Date.now() + after * 1000, kind: status === 429 ? 'rate' as const : 'busy' as const };
      setWaits((prev) => ({ ...prev, ...Object.fromEntries(asked.map((k) => [k, next])) }));
      return;
    }
    if (!here) return;
    setNotice(t(daily ? T.daily : status === 429 ? T.rate : status === 503 ? T.busy : T.unavailable));
    want(false);
  };

  // One start per click: the request is marked in flight before it leaves, so the effect that carries on
  // after a parse cannot send a second one while the first has not answered.
  const beginning = useRef<string | null>(null);
  const [refreshingFor, setRefreshingFor] = useState<string | null>(null);
  const refreshing = refreshingFor === selection;
  const begin = useCallback(async (refresh = false) => {
    const asked = `${matchId}|${heroKey}|${lang}|${plan ?? ''}|${focusFight ?? ''}|${model ?? ''}`;
    const askedBase = baseSelection;
    const askedFocus = activeFocusRef.current;
    const expectedFk = activeFocusKey(askedFocus) ?? persistedFocusKey;
    const askedReview = `${asked}|${reviewSource}|${expectedFk ?? ''}`;
    if (!heroKey || beginning.current === asked) return;
    beginning.current = asked;
    if (refresh) setRefreshingFor(asked);
    try {
      let next: ReviewState;
      try {
        next = await startReview(matchId, heroKey, lang, plan, model, refresh, focusFight, askedFocus);
      } catch (e) {
        if (askedFocus != null && e instanceof AgentApiError && e.code === 'invalid_active_focus') {
          // A legacy or malformed focus card from storage must never brick reviews: suppress the rejected focus
          // for this session, clear persisted focus key, and retry once without active_focus.
          const rejectedFk = activeFocusKey(askedFocus);
          if (rejectedFk) {
            setRejectedFocusKeys((prev) => (prev[rejectedFk] ? prev : { ...prev, [rejectedFk]: true }));
          }
          writePersistedFocusKey(matchId, heroKey, plan, model, focusFight, null);
          setPersistedFocusEntry({ base: askedBase, key: null });
          next = await startReview(matchId, heroKey, lang, plan, model, refresh, focusFight, null);
        } else {
          throw e;
        }
      }
      const nextFk = ('focus_key' in next && typeof next.focus_key === 'string' && next.focus_key) ? activeFocusKey(next.focus_key) : null;
      if (nextFk) {
        writePersistedFocusKey(matchId, heroKey, plan, model, focusFight, nextFk);
        setPersistedFocusEntry({ base: askedBase, key: nextFk });
      } else if (next.status === 'ready' || next.status === 'running') {
        writePersistedFocusKey(matchId, heroKey, plan, model, focusFight, null);
        setPersistedFocusEntry({ base: askedBase, key: null });
      }
      if (reviewSelected.current === askedReview || selected.current === asked) {
        const nextBaseSel = `${askedBase}|${reviewSource}|${nextFk ?? ''}`;
        if (refresh && stateRef.current?.status === 'ready' && (next.status === 'unavailable' || next.status === 'failed')) {
          setNotice(t(next.status === 'unavailable' ? T.unavailable : T.cacheRegenFailed));
          if (next.status === 'unavailable') setOwnModel({ sel: asked, kind: 'refused' });
          const reason = next.status === 'unavailable' ? (typeof next.reason === 'string' ? next.reason : null) : (next.reason || 'unknown');
          if (reason) trackOnce(`${asked}.failed.review.${reason}`, 'review_failed', { matchId, hero: heroKey, lang, stage: 'review', reason, final: false });
          want(false);
        } else {
          stateBaseRef.current = nextBaseSel;
          setState(next);
        }
      }
    } catch (e) {
      refuse(e, asked);
    } finally {
      if (beginning.current === asked) beginning.current = null;
      if (refresh) setRefreshingFor((cur) => (cur === asked ? null : cur));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId, heroKey, lang, plan, focusFight, model, baseSelection, reviewSource, persistedFocusKey]);

  /** The one click: fetch and parse the replay if needed, then the review follows on its own. */
  const preparing = useRef<string | null>(null);
  const [preparingFor, setPreparingFor] = useState<string | null>(null);
  /** The selections waiting on the parse request that is out now. */
  const joined = useRef<Set<string>>(new Set());
  async function go() {
    if (wait) return;
    const isStaleRefresh = stateRef.current?.status === 'ready' && stateRef.current.stale_version === true;
    trackEvent('review_requested', { matchId, lang, ...(heroKey ? { hero: heroKey } : {}), step: canReview ? 'review' : 'parse', plan: Boolean(plan), ...(writtenBy ? { model: writtenBy } : {}) });
    setNotice(null); setOwnModel(null); want(true); resumed.current = true;
    if (canReview) { await begin(isStaleRefresh); return; }
    await sendPrepare();
  }

  /**
   * Ask for this match's parse. One request out at a time per match: a go for another hero or plan of the
   * same match joins the one already out, and its answer (a refusal and its wait too) is that selection's too.
   */
  async function sendPrepare(): Promise<boolean> {
    if (preparing.current === matchId) { joined.current.add(selection); return true; }
    preparing.current = matchId;
    setPreparingFor(matchId);
    joined.current = new Set([selection]);
    try {
      const p = await prepareMatch(matchId);
      if (onMatch.current !== matchId) return false;
      applyParse(p);
      void loadAvail();
      return p.status === 'running' || p.status === 'ready';
    } catch (e) {
      if (onMatch.current === matchId) refuse(e, [...joined.current]);
      return false;
    } finally {
      if (preparing.current === matchId) preparing.current = null;
      setPreparingFor((cur) => (cur === matchId ? null : cur));
    }
  }
  const goRef = useRef(go);
  goRef.current = go;

  // Count the wait on screen down each second. It ends only while its selection is on screen.
  useEffect(() => {
    if (!wait) return undefined;
    const sel = selection;
    const end = () => setWaits((prev) => { const { [sel]: _done, ...rest } = prev; return rest; });
    if (Date.now() >= wait.until) { end(); return undefined; }
    const timer = setInterval(() => {
      if (Date.now() < wait.until) { setClock((n) => n + 1); return; }
      clearInterval(timer);
      end();
    }, 1000);
    return () => clearInterval(timer);
  }, [wait, selection]);

  // When the wait on screen ends, go again if the reader still wants that review.
  const waited = useRef<{ sel: string; wait: typeof wait }>({ sel: selection, wait });
  useEffect(() => {
    const was = waited.current;
    waited.current = { sel: selection, wait };
    if (was.sel === selection && was.wait && !wait && intent) void goRef.current();
  }, [wait, intent, selection]);
  const waitNotice = wait ? t(wait.kind === 'rate' ? T.rateWait : T.busyWait).replace('{t}', clockOf(Math.max(0, Math.ceil((wait.until - Date.now()) / 1000)))) : null;

  const autoTries = useRef<Record<string, number>>({});
  const awaitingReplay = intent && !wait && !hasTrace && parse?.status === 'failed' && parse.reason === 'no_replay_url' && !parse.final && (autoTries.current[selection] ?? 0) < REPLAY_NOT_READY.triesByItself;
  const retryingDownload = intent && !wait && !hasTrace && parse?.status === 'failed' && DOWNLOAD_RETRY.reasons.has(parse.reason) && !parse.final && (autoTries.current[selection] ?? 0) < DOWNLOAD_RETRY.triesByItself;
  useEffect(() => {
    if (!retryingDownload) return undefined;
    const ms = Math.max(DOWNLOAD_RETRY.minWaitMs, ((parse as any)?.retry_in_sec ?? 0) * 1000);
    const timer = setTimeout(() => { autoTries.current[selection] = (autoTries.current[selection] ?? 0) + 1; void sendPrepare(); }, ms);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryingDownload, parse, selection]);
  useEffect(() => { if (awaitingReplay) resumed.current = false; }, [awaitingReplay]);
  useEffect(() => {
    if (!awaitingReplay) return undefined;
    const ac = new AbortController();
    const timer = setTimeout(() => { void loadAvail(ac.signal); }, REPLAY_NOT_READY.askEveryMs);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [awaitingReplay, availTick, loadAvail]);
  useEffect(() => { resumed.current = false; }, [selection]);

  // The reader said go, then came back to a parse that is no longer running: start it again once.
  useEffect(() => {
    if (!intent || wait || resumed.current || !avail || avail.trace || !avail.can_parse || avail.parse?.status !== 'none') return;
    resumed.current = true;
    autoTries.current[selection] = (autoTries.current[selection] ?? 0) + 1;
    void sendPrepare();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent, avail, matchId, loadAvail, wait]);

  // Safety net against staying indefinitely on "Fetch the replay".
  const [nonePolls, setNonePolls] = useState(0);
  const preparingHere = preparingFor === matchId;
  const strandedNone = Boolean(intent && !wait && !notice && avail && !hasTrace && avail.can_parse && !parsing && !expectTrace && !preparingHere && parse?.status === 'none' && resumed.current);
  useEffect(() => {
    if (!strandedNone) { setNonePolls(0); return undefined; }
    if (nonePolls >= PARSE_STALL_RECOVERY.maxPolls) {
      setNotice(t(T.parseFailedBody));
      want(false);
      return undefined;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => {
      void loadAvail(ac.signal).finally(() => {
        if (!ac.signal.aborted) setNonePolls((n) => n + 1);
      });
    }, PARSE_STALL_RECOVERY.pollMs);
    return () => { clearTimeout(timer); ac.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strandedNone, nonePolls, loadAvail]);

  // The replay just became available and the reader asked for a review: carry on without a second click.
  useEffect(() => {
    if (intent && canReview && state?.status === 'none' && !wait) void begin();
  }, [intent, canReview, state, begin, wait]);

  const ready = state?.status === 'ready';
  useEffect(() => {
    if (!ready || !heroKey) return;
    markMatchReviewed(matchId, { hero: heroKey, accountId: selectedPlayerAccountId });
  }, [ready, matchId, heroKey, selectedPlayerAccountId]);
  useEffect(() => {
    if (!ready || !heroKey) return;
    want(false);
    trackReviewViewed(matchId, { ui: 'agent', hero: heroKey, lang, ...(arrivedBy ? { ref: arrivedBy } : {}) });
    if (intent) { const src = trafficSource(); trackOnce(`${matchId}.${heroKey}.${lang}.${plan ?? ''}${model ? `.${model}` : ''}`, 'review_ready', { matchId, hero: heroKey, lang, ...(src ? { src } : {}), ...(writtenBy ? { model: writtenBy } : {}) }); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, matchId, heroKey]);

  const reviewDown = canReview && state?.status === 'unavailable' && typeof (state as any).reason === 'string';
  const parseBlocked = !degradedAvailable && parse?.status === 'failed';
  const failedStage = !intent ? null : parseBlocked ? 'parse' : (canReview && state?.status === 'failed') || reviewDown ? 'review' : null;
  const failedReason = failedStage === 'parse' ? (parse as any).reason : failedStage === 'review' ? ((state as any).reason || 'unknown') : null;
  const failedFinal = failedStage === 'parse' ? Boolean((parse as any).final) : false;
  useEffect(() => {
    if (!failedStage || typeof failedReason !== 'string' || !heroKey) return;
    trackOnce(`${selection}.failed.${failedStage}.${failedReason}`, 'review_failed', { matchId, hero: heroKey, lang, stage: failedStage, reason: failedReason, final: failedFinal });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [failedStage, failedReason, selection]);

  useEffect(() => {
    const src = trafficSource();
    if (valid) trackOnce(matchId, 'match_opened', { matchId, lang, ...(arrivedBy ? { ref: arrivedBy } : {}), ...(src ? { src } : {}) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId]);

  const statusOnly = !intent && canReview && state?.status === 'failed' && !('reason' in state && state.reason);
  const again = () => { if (statusOnly) void loadReview(); else void go(); };
  const ownModel = ownModelFor?.sel === selection ? ownModelFor.kind : null;
  const working = parsing || state?.status === 'running' || (intent && !notice && !wait && (!canReview || state === null || state.status === 'none'));
  const waitShown = valid && Boolean(avail) && !parseBlocked && state?.status !== 'failed' && state?.status !== 'unavailable' && working;

  const reviewFocusKey = (state && 'focus_key' in state && typeof state.focus_key === 'string' && state.focus_key)
    ? activeFocusKey(state.focus_key)
    : desiredFocusKey;

  return {
    valid, search, setSearch, arrivedBy, avail, availError, report, scoreboardError, board, roster, hero, heroKey, autoSelectedMine,
    selectedPlayerAccountId, selectedPlayerRole, isViewingOthersHero, isConfirmedMySeat, focusAccountId, pinnedFocus, reviewFocusKey,
    plan, pickPlan, focusFight, pickFocusFight, offered, defaultModel, model, pickModel, labelForModel, waitForModel,
    writer, writtenBy, slow, goTime, workTime, hasTrace, degradedAvailable, canReview, parse, parsing,
    state, intent, notice, wait, waitNotice, ownModel, refreshing,
    awaitingReplay, retryingDownload, working, waitShown, selection,
    pickHero, go, again, retryOpen, prepareReplay: sendPrepare, refreshAvailability: loadAvail,
  };
}
