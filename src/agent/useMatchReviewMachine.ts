import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { SHOWCASE_REVIEWS } from '../../lib/agent/showcase.js';
import { CoachApiError, fetchScoreboard } from '../coach/api';
import { sameReplaySeat } from '../coach/reviewIntent';
import { PanelVisitContext, type PanelVisit } from '../coach/panelHistory';
import { useSteamRecording } from '../studio/localRecording';
import { limitText, modelLimit, type Limit } from '../coach/ModelLimit';
import { normalizePublicAccountId } from '../user/userStore';
import { markMatchReviewed, myAccountIdSet, useUserState } from '../user/userStore';
import type { CoachReport } from '../coach/types';
import { trackEvent, trackOnce, trackReviewViewed, trafficSource } from '../services/analytics';
import { parseMatchInput } from '../v2/parseMatchInput';
import {
  AgentApiError,
  fetchAvailability,
  fetchReview,
  prepareMatch,
  startReview,
  startReviewByok,
  type AgentHero,
  type Availability,
  type ParseState,
  type ReviewState,
} from './api';
import {
  captureModelChoice,
  type ModelChoice,
  deleteLocalByokReview,
  getByokConfig,
  getByokKey,
  loadLocalByokReview,
  saveLocalByokReview,
  useByokKey,
} from './byokStore';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { DEFAULT_AGENT_MODEL, modelId, modelLabel, modelWait, writesSlowly } from '../../lib/agent/models.js';

export type Lang = 'en' | 'zh' | 'ru' | 'es';
export type Bi = { en: string; zh: string; ru?: string; es?: string };

export const MATCH_PAGE_COPY = {
  loading: { en: 'Opening the match…', zh: '正在打开对局…', ru: 'Открываем матч…', es: 'Abriendo la partida…' },
  invalid: { en: 'That is not a match ID.', zh: '这不是一个比赛 ID。', ru: 'Это не ID матча.', es: 'Eso no es un ID de partida.' },
  home: { en: 'Back to the start', zh: '回到首页', ru: 'На главную', es: 'Volver al inicio' },
  match: { en: 'Match', zh: '比赛', ru: 'Матч', es: 'Partida' },
  notFound: { en: 'This match could not be opened', zh: '这场比赛打不开', ru: 'Не удалось открыть этот матч', es: 'No se pudo abrir esta partida' },
  notFoundBody: { en: 'Neither the match record nor a parsed replay could be found. Check the ID, or try again in a minute.', zh: '既没有找到比赛记录，也没有解析过的录像。请检查比赛 ID，或一分钟后再试。', ru: 'Не найдена ни запись матча, ни разобранный реплей. Проверьте ID или попробуйте через минуту.', es: 'No se encontró ni el registro de la partida ni una repetición analizada. Revisa el ID o inténtalo de nuevo en un minuto.' },
  scoreboardUpstreamTitle: { en: 'Could not reach the match service', zh: '暂时连不上比赛数据服务', ru: 'Не удалось связаться с сервисом матчей', es: 'No se pudo conectar con el servicio de partidas' },
  scoreboardUpstreamBody: { en: 'Loading the match scoreboard failed due to a temporary network or upstream error. Check your connection and try again.', zh: '拉取比赛记分板时遇到网络或上游超时错误，并非比赛不存在。请检查网络后点击重试。', ru: 'Не удалось загрузить таблицу матча из-за временной ошибки сети или сервера. Проверьте подключение и повторите попытку.', es: 'No se pudo cargar el marcador por un error temporal de red o del servidor. Revisa tu conexión e inténtalo de nuevo.' },
  scoreboardUpstreamBodyDsh: { en: 'Could not reach dota2.ai (or OpenDota) to load this match. Check your network, HTTP_PROXY / HTTPS_PROXY environment variables, or the dota2ai plugin proxy / apiBase setting, then try again.', zh: '无法连接到 dota2.ai（及 OpenDota）获取这场比赛。请检查本机网络、系统代理环境变量（HTTP_PROXY / HTTPS_PROXY）或插件的 proxy / apiBase 配置，然后点击重试。', ru: 'Не удалось подключиться к dota2.ai (и OpenDota) для загрузки матча. Проверьте сеть, переменные HTTP_PROXY / HTTPS_PROXY или настройки плагина proxy / apiBase и повторите попытку.', es: 'No se pudo conectar con dota2.ai (ni con OpenDota) para cargar esta partida. Revisa tu red, las variables HTTP_PROXY / HTTPS_PROXY o los ajustes proxy / apiBase del complemento dota2ai e inténtalo de nuevo.' },
  scoreboardRateTitle: { en: 'Too many requests right now', zh: '当前请求过于频繁', ru: 'Слишком много запросов', es: 'Demasiadas solicitudes ahora mismo' },
  scoreboardRateBody: { en: 'The match data service asked us to slow down. Wait a moment and try again.', zh: '比赛数据服务触发了限流，请稍等片刻后点击重试。', ru: 'Сервис данных ограничил частоту запросов. Подождите немного и повторите попытку.', es: 'El servicio de datos de partidas pidió bajar el ritmo. Espera un momento e inténtalo de nuevo.' },
  scoreboardInsufficientTitle: { en: 'Match data is not ready yet', zh: '这场比赛的数据还没准备好', ru: 'Данные матча ещё не готовы', es: 'Los datos de la partida aún no están listos' },
  scoreboardInsufficientBody: { en: 'Player data for this match is still incomplete — this is common for a game that just ended. Try again in a minute.', zh: '比赛玩家数据尚未完整返回，刚打完的对局常见此情况。请一分钟后点击重试。', ru: 'Данные игроков ещё не поступили — для только что завершившегося матча это нормально. Повторите через минуту.', es: 'Los datos de los jugadores de esta partida siguen incompletos — algo habitual si acaba de terminar. Inténtalo de nuevo en un minuto.' },
  pick: { en: 'Which hero did you play?', zh: '你玩的是哪个英雄？', ru: 'На каком герое вы играли?', es: '¿Qué héroe jugaste?' },
  fromTeam: { en: 'A teammate sent you this game.', zh: '队友把这局发给了你。', ru: 'Тиммейт поделился с вами этим матчем.', es: 'Un compañero de equipo te envió esta partida.' },
  radiant: { en: 'Radiant', zh: '天辉', ru: 'Силы Света', es: 'Radiant' },
  dire: { en: 'Dire', zh: '夜魇', ru: 'Силы Тьмы', es: 'Dire' },
  change: { en: 'Change hero', zh: '换英雄', ru: 'Сменить героя', es: 'Cambiar héroe' },
  goTitle: { en: 'Review this game', zh: '复盘这一局', ru: 'Разобрать этот матч', es: 'Analizar esta partida' },
  goBody: {
    en: 'The coach finds where the game turned and takes you to that play.',
    zh: '教练会挑出影响胜负的那一波，带你看当时还有哪些选择。',
    ru: 'Тренер найдёт поворотный момент и покажет, какие ходы у тебя были.',
    es: 'El entrenador te lleva al momento clave para ver qué opciones tenías.',
  },
  goTime: { en: 'About two to three minutes.', zh: '大约两到三分钟。', ru: 'Около двух–трёх минут.', es: 'Unos dos o tres minutos.' },
  goTimeSlow: { en: 'With {m}, expect {t} (as timed on a real game)', zh: '用 {m} 写，预计{t}（按实测）', ru: 'С моделью {m} ожидайте {t} (по реальному замеру)', es: 'Con {m}, espera {t} (medido en una partida real)' },
  goTimeQuick: { en: '; {d} takes {t}.', zh: '；{d} {t}。', ru: '; {d} занимает {t}.', es: '; {d} tarda {t}.' },
  workTime: { en: '{m} is writing it: expect {t}.', zh: '由 {m} 撰写，预计{t}。', ru: 'Пишет {m}: ожидайте {t}.', es: '{m} lo está escribiendo: espera {t}.' },
  go: { en: 'Review my game', zh: '开始复盘', ru: 'Разобрать игру', es: 'Analizar mi partida' },
  modelAsk: { en: 'Which model writes it?', zh: '由哪个模型来写？', ru: 'Какая модель пишет разбор?', es: '¿Qué modelo escribe el análisis?' },
  modelWhy: { en: 'Each model reads the same replay with the same tools, and its review is checked against the replay the same way. A review by another model is kept beside the first, so you can compare them.', zh: '每个模型读的是同一份录像、用同一套工具，写出的复盘也按同样的方式和录像核对。换一个模型写的复盘会另存一份，可以对比着看。', ru: 'Каждая модель читает один и тот же реплей теми же инструментами и проходит ту же проверку фактов. Разборы разных моделей сохраняются рядом для сравнения.', es: 'Cada modelo lee la misma repetición con las mismas herramientas y su análisis se verifica igual contra la repetición. El análisis de otro modelo se guarda junto al primero para que puedas compararlos.' },
  modelBy: { en: 'Written by', zh: '撰写模型', ru: 'Автор разбора', es: 'Escrito por' },
  working: { en: 'Working on your review', zh: '正在准备你的复盘', ru: 'Готовим ваш разбор', es: 'Preparando tu análisis' },
  leave: { en: 'You can keep this page open; the review appears here when it is done.', zh: '页面开着就行，写完会出现在这里。', ru: 'Оставьте страницу открытой — разбор появится здесь сразу после завершения.', es: 'Puedes dejar esta página abierta; el análisis aparecerá aquí cuando termine.' },
  s1: { en: 'Fetch the replay', zh: '取录像', ru: 'Загрузка реплея', es: 'Obtener la repetición' },
  s2: { en: 'Read the replay', zh: '解析录像', ru: 'Разбор реплея', es: 'Leer la repetición' },
  s3: { en: 'The coach goes through it', zh: '教练看录像', ru: 'Тренер изучает игру', es: 'El entrenador revisa la partida' },
  s4: { en: 'Write the review', zh: '写复盘', ru: 'Подготовка отчёта', es: 'Escribir el análisis' },
  waitElapsed: { en: 'Elapsed', zh: '已等待', ru: 'Прошло', es: 'Transcurrido' },
  waitSlow: {
    en: 'Taking a bit longer than usual — still working in the background. You can keep this tab open or come back to this link later.',
    zh: '这次比平时稍慢一点，仍在后台处理中。保持页面打开，或稍后通过同一链接回来即可看到结果。',
    ru: 'Занимает чуть больше времени, чем обычно — работа всё ещё идёт. Оставьте вкладку открытой или вернитесь по этой ссылке позже.',
    es: 'Está tardando un poco más de lo habitual — sigue trabajando en segundo plano. Puedes dejar esta pestaña abierta o volver a este enlace más tarde.',
  },
  parseStage: {
    locating: { en: 'Locating the Valve replay file…', zh: '正在向 Valve 查找本局录像地址…', ru: 'Ищем файл реплея на серверах Valve…', es: 'Localizando el archivo de repetición en Valve…' },
    downloading: { en: 'Downloading the replay from Valve…', zh: '正在下载本局录像文件…', ru: 'Скачиваем реплей с сервера Valve…', es: 'Descargando la repetición desde Valve…' },
    extracting: { en: 'Extracting hero positions, casts and combat log…', zh: '正在提取英雄站位、技能施放与战斗日志…', ru: 'Извлекаем позиции героев, касты и лог боя…', es: 'Extrayendo posiciones de héroes, hechizos y registro de combate…' },
    building: { en: 'Building the second-by-second match timeline…', zh: '正在构建逐秒对局时间线…', ru: 'Собираем посекундную хронологию матча…', es: 'Construyendo la cronología segundo a segundo de la partida…' },
    storing: { en: 'Saving the parsed replay for coaching tools…', zh: '正在保存解析好的录像供教练查询…', ru: 'Сохраняем разобранный реплей для тренера…', es: 'Guardando la repetición analizada para las herramientas del entrenador…' },
  } as Record<string, Bi>,
  s1Fallback: { en: 'Connecting to the replay server…', zh: '正在连接录像服务器…', ru: 'Подключаемся к серверу реплеев…', es: 'Conectando con el servidor de repeticiones…' },
  s3Sub: { en: 'Opening the replay and inspecting key moments…', zh: '正在打开录像，检查关键团战与阵亡…', ru: 'Открываем реплей и изучаем ключевые моменты…', es: 'Abriendo la repetición e inspeccionando los momentos clave…' },
  s4Sub: { en: 'Drafting the review and verifying every clock & number against the replay…', zh: '正在撰写复盘，并逐条与录像核对每个时间点和数字…', ru: 'Пишем разбор и сверяем каждый тайминг и число с реплеем…', es: 'Redactando el análisis y verificando cada minuto y cifra contra la repetición…' },
  failedTitle: { en: 'The review did not come out', zh: '这次复盘没有写出来', ru: 'Не удалось составить разбор', es: 'No se pudo generar el análisis' },
  failedBody: { en: 'The coach could not finish a review it could back with the replay. Try again.', zh: '教练没能写出一份有录像依据的复盘。可以再试一次。', ru: 'Тренер не смог завершить разбор с полными доказательствами из реплея. Попробуйте снова.', es: 'El entrenador no pudo terminar un análisis respaldado por la repetición. Inténtalo de nuevo.' },
  internalErrorTitle: { en: 'Review failed due to an internal error', zh: '复盘因内部错误中断', ru: 'Внутренняя ошибка разбора', es: 'El análisis falló por un error interno' },
  internalErrorBody: {
    en: 'An internal error stopped the review before it could finish. Retrying will not fix this — please check the logs or report the issue.',
    zh: '程序内部错误导致复盘中断，重试通常无效——请查看日志或反馈该问题。',
    ru: 'Внутренняя ошибка прервала разбор. Повторная попытка не поможет — проверьте логи или сообщите о проблеме.',
    es: 'Un error interno detuvo el análisis antes de terminar. Reintentar no lo resolverá: revisa los registros o informa del problema.',
  },
  internalErrorBodyDsh: {
    en: 'An internal plugin error stopped the review before it could finish. Retrying will not fix this — check the DSH logs or update the dota2ai plugin.',
    zh: '插件内部错误导致复盘中断，重试无效——请查看 DSH 日志或更新 dota2ai 插件后反馈。',
    ru: 'Внутренняя ошибка плагина прервала разбор. Повторная попытка не поможет — проверьте логи DSH или обновите плагин dota2ai.',
    es: 'Un error interno del complemento detuvo el análisis. Reintentar no lo resolverá: revisa los registros de DSH o actualiza el complemento dota2ai.',
  },
  retry: { en: 'Try again', zh: '再试一次', ru: 'Попробовать снова', es: 'Intentar de nuevo' },
  goneTitle: { en: 'The replay of this game is no longer available', zh: '这局的录像已经没有了', ru: 'Реплей этого матча больше недоступен', es: 'La repetición de esta partida ya no está disponible' },
  goneBody: { en: 'Valve keeps replays for about two weeks. Without the replay there is nothing to review honestly, so nothing is shown in its place.', zh: 'Valve 只保留大约两周的录像。没有录像就没有可以诚实复盘的东西，所以这里不放替代内容。', ru: 'Valve хранит реплеи около двух недель. Без реплея честный разбор невозможен.', es: 'Valve conserva las repeticiones unas dos semanas. Sin la repetición no hay nada que analizar con honestidad, así que no se muestra nada en su lugar.' },
  degradedBadge: {
    en: 'OpenDota Parsed Data Only · Replay Expired',
    zh: '仅基于 OpenDota 解析数据 · 录像已过期',
    ru: 'Только данные OpenDota · Реплей истёк',
    es: 'Solo datos analizados de OpenDota · Repetición caducada',
  },
  degradedBannerTitle: {
    en: 'Valve .dem replay expired — OpenDota parsed match analysis only',
    zh: 'Valve 官方 .dem 录像已过期——当前仅基于 OpenDota 解析数据复盘',
    ru: 'Реплей Valve (.dem) истёк — разбор только по разобранным данным OpenDota',
    es: 'Repetición .dem de Valve caducada — análisis solo con datos de OpenDota',
  },
  degradedBannerBody: {
    en: 'OpenDota has the draft, farm and purchase times. It can’t tell us where you stood or whether you could cast in time.',
    zh: 'OpenDota 战报能查阵容、补刀和购买时间。看不到当时的站位，也判断不了来不来得及放技能。',
    ru: 'В OpenDota есть пики, фарм и время покупок. По этим данным не видно, где ты стоял и успевал ли нажать способность.',
    es: 'OpenDota registra héroes, farmeo y compras. No muestra tu posición ni si te daba tiempo a lanzar la habilidad.',
  },
  degradedGoTitle: {
    en: 'Review from OpenDota parsed data',
    zh: '基于 OpenDota 解析数据复盘',
    ru: 'Разобрать по данным OpenDota',
    es: 'Analizar con datos de OpenDota',
  },
  degradedGoBody: {
    en: 'See when the gold lead changed and which objectives fell.',
    zh: '看看经济差在哪段时间拉开，期间掉了哪些塔。',
    ru: 'Посмотри, когда изменился перевес по золоту и какие башни упали.',
    es: 'Mira cuándo cambió la ventaja de oro y qué torres cayeron.',
  },
  degradedGo: {
    en: 'Review with OpenDota data',
    zh: '用 OpenDota 数据开始复盘',
    ru: 'Разобрать по данным OpenDota',
    es: 'Analizar con datos de OpenDota',
  },
  degradedChecked: {
    en: 'Times and numbers in this review were checked against OpenDota\'s parsed match records (Valve .dem replay expired).',
    zh: '这份复盘里的时间点和数字已与 OpenDota 解析数据核对过（Valve .dem 录像已过期）。',
    ru: 'Все тайминги и числа в этом разборе сверены с разобранными данными OpenDota (реплей Valve .dem истёк).',
    es: 'Los minutos y cifras de este análisis se comprobaron contra los registros procesados de OpenDota (repetición .dem de Valve caducada).',
  },
  noUrlTitle: { en: 'The replay is not ready yet', zh: '录像还没准备好', ru: 'Реплей ещё не готов', es: 'La repetición aún no está lista' },
  noUrlBody: { en: 'A game that just ended takes a few minutes before its replay can be fetched. Try again shortly.', zh: '刚打完的比赛要等几分钟才能取到录像。稍后再试。', ru: 'После завершения матча реплей появляется через несколько минут. Попробуйте чуть позже.', es: 'Una partida que acaba de terminar tarda unos minutos en tener su repetición disponible. Inténtalo de nuevo en breve.' },
  noUrlWaiting: { en: 'A game that just ended takes a few minutes before its replay can be fetched. Leave this page open: it will try again by itself in a few minutes. Or come back later.', zh: '刚打完的比赛要等几分钟才能取到录像。这个页面开着就行，过几分钟会自动再试一次；也可以稍后再回来。', ru: 'После завершения матча реплей появляется через пару минут. Оставьте страницу открытой — мы автоматически попробуем ещё раз.', es: 'Una partida que acaba de terminar tarda unos minutos en tener su repetición disponible. Deja esta página abierta: volverá a intentarlo sola en unos minutos. O vuelve más tarde.' },
  parseFailedTitle: { en: 'The replay could not be read', zh: '录像没有解析出来', ru: 'Не удалось прочитать реплей', es: 'No se pudo leer la repetición' },
  slowTitle: { en: 'The replay is slow to download', zh: '录像下载较慢', ru: 'Реплей скачивается медленно', es: 'La repetición tarda en descargarse' },
  slowBody: { en: 'Fetching it from the replay server did not work this time. Trying another route by itself — leave this page open; you will be told when the review is ready.', zh: '这次从录像服务器取录像没有成功，正在自动换一条线路重试。页面开着就行，复盘好了会提醒你。', ru: 'С сервера реплеев скачать не удалось. Пробуем другой путь автоматически — оставьте страницу открытой, мы сообщим, когда разбор будет готов.', es: 'No se pudo descargar desde el servidor de repeticiones esta vez. Probando otra ruta automáticamente — deja esta página abierta y te avisaremos cuando esté listo el análisis.' },
  parseFailedBody: { en: 'Fetching or reading the replay failed. It usually works on a second try.', zh: '取录像或解析时出了问题，通常再试一次就好。', ru: 'Ошибка загрузки или разбора реплея. Обычно повторная попытка помогает.', es: 'Falló la descarga o la lectura de la repetición. Suele funcionar en un segundo intento.' },
  offTitle: { en: 'Replay reviews are not switched on here', zh: '这里还没有开启录像复盘', ru: 'Разбор реплеев здесь не включён', es: 'Los análisis de repeticiones no están activados aquí' },
  offBody: { en: 'This site cannot fetch replays right now, so it cannot review this game.', zh: '这个站点现在取不了录像，所以无法复盘这一局。', ru: 'Этот сервер сейчас не может скачивать реплеи.', es: 'Este sitio no puede descargar repeticiones ahora mismo, así que no puede analizar esta partida.' },
  availErrTitle: { en: 'Could not reach the review service', zh: '暂时连不上复盘服务', ru: 'Не удалось связаться с сервисом разбора', es: 'No se pudo conectar con el servicio de análisis' },
  availErrBody: { en: 'Checking replay availability failed after several tries due to a temporary network or server error. Try again shortly.', zh: '多次拉取本局复盘状态均遇到网络或服务异常，并非本站未开启复盘。请稍后点击重试。', ru: 'Не удалось проверить статус реплея после нескольких попыток из-за временной ошибки сети или сервера. Попробуйте ещё раз.', es: 'Falló la comprobación de disponibilidad tras varios intentos por un error temporal de red o servidor. Inténtalo de nuevo en breve.' },
  unavailableTitle: { en: 'Cannot generate a review right now', zh: '暂时无法生成', ru: 'Сейчас не удаётся создать разбор', es: 'No se puede generar un análisis ahora mismo' },
  unavailable: { en: 'The coach is not available right now.', zh: '教练暂时不可用。', ru: 'Тренер сейчас недоступен.', es: 'El entrenador no está disponible ahora mismo.' },
  dshNoModelTitle: { en: 'No model in DSH yet', zh: 'DSH 里还没有可用的模型', ru: 'В DSH пока нет модели', es: 'Aún no hay modelo en DSH' },
  dshNoModel: {
    en: 'In DSH the review runs on your own model. Add your DeepSeek key (DSH\'s API-key dialog, or start dsh web with DEEPSEEK_API_KEY set), pick a model, then reload this page.',
    zh: '在 DSH 里，复盘用的是你自己的模型。先填好 DeepSeek Key（DSH 的 API Key 窗口，或者启动 dsh web 时设置 DEEPSEEK_API_KEY），选一个模型，再刷新这个页面。',
    ru: 'В DSH разбор пишет ваша модель. Добавьте ключ DeepSeek (окно API-ключа в DSH или переменная DEEPSEEK_API_KEY при запуске dsh web), выберите модель и обновите страницу.',
    es: 'En DSH el análisis se ejecuta con tu propio modelo. Añade tu clave de DeepSeek (en el diálogo de API Key de DSH o arrancando dsh web con DEEPSEEK_API_KEY), elige un modelo y recarga esta página.',
  },
  rate: { en: 'Too many reviews started from here. Try again in a few minutes.', zh: '从这里发起的复盘太多了，过几分钟再试。', ru: 'Слишком много разборов с вашего адреса. Попробуйте через несколько минут.', es: 'Se iniciaron demasiados análisis desde aquí. Inténtalo de nuevo en unos minutos.' },
  busy: { en: 'The coach is at capacity. Try again later.', zh: '教练现在忙不过来，稍后再试。', ru: 'Тренер сейчас перегружен. Попробуйте позже.', es: 'El entrenador está al límite de capacidad. Inténtalo de nuevo más tarde.' },
  byokInvalidKey: { en: 'DeepSeek rejected your API key (401/403). Check or replace the key below and try again.', zh: 'DeepSeek 拒绝了你的 API Key（401/403）。请核对或更换下方的 Key 后重试。', ru: 'DeepSeek отклонил ваш ключ API (401/403). Проверьте или замените ключ ниже и попробуйте снова.', es: 'DeepSeek rechazó tu clave API (401/403). Revísala o cámbiala abajo e inténtalo de nuevo.' },
  byokRateLimited: { en: 'DeepSeek rate-limited your API key (429). Wait a moment and try again.', zh: '你的 DeepSeek API Key 触发了上游限流（429），请稍等片刻后重试。', ru: 'DeepSeek ограничил частоту запросов для вашего ключа (429). Подождите немного и попробуйте снова.', es: 'DeepSeek limitó la frecuencia de tu clave API (429). Espera un momento e inténtalo de nuevo.' },
  byokUnavailable: { en: 'DeepSeek API is temporarily unavailable. Try again in a moment.', zh: 'DeepSeek 官方接口暂时不可用，请稍后重试。', ru: 'API DeepSeek временно недоступен. Попробуйте чуть позже.', es: 'La API de DeepSeek no está disponible temporalmente. Inténtalo en un momento.' },
  byokLocalBadge: { en: 'Local BYOK · Your DeepSeek Key', zh: '本地私有复盘 · 自有 DeepSeek Key', ru: 'Локальный разбор · Ваш ключ DeepSeek', es: 'BYOK local · Tu clave de DeepSeek' },
  byokLocalText: {
    en: 'Generated with your own DeepSeek API key and saved only in this browser — never uploaded to dota2.ai server cache.',
    zh: '由你自己的 DeepSeek API Key 生成，仅保存在当前浏览器本地，绝不写入 dota2.ai 服务器公共缓存。',
    ru: 'Создано с помощью вашего ключа DeepSeek API и сохранено только в этом браузере — никогда не загружается в кэш сервера dota2.ai.',
    es: 'Generado con tu propia clave de DeepSeek API y guardado solo en este navegador; nunca se sube a la caché del servidor de dota2.ai.',
  },
  byokLocalClear: { en: 'Delete local review', zh: '删除本地复盘', ru: 'Удалить локальный разбор', es: 'Eliminar análisis local' },
  cacheLocalByok: {
    en: 'Browser-local BYOK cache: saved only in this browser (not on dota2.ai servers). Your DeepSeek API key stays strictly in your browser and is never exposed to the model.',
    zh: '浏览器本地私有缓存：仅保存在本机浏览器（不写入 dota2.ai 服务器）。你的 DeepSeek API Key 仅留在浏览器本地，绝不暴露给大模型。',
    ru: 'Локальный кэш браузера (BYOK): хранится только в этом браузере (не на сервере dota2.ai). Ваш ключ DeepSeek остаётся в браузере и не передаётся модели.',
    es: 'Caché local BYOK del navegador: guardada solo en este navegador (no en los servidores de dota2.ai). Tu clave de DeepSeek permanece estrictamente en tu navegador y nunca se expone al modelo.',
  },
  rateWait: { en: 'Too many reviews started from here. It starts on its own in {t}.', zh: '从这里发起的复盘太多了，{t} 后自动开始。', ru: 'Слишком много запросов. Автозапуск через {t}.', es: 'Se iniciaron demasiados análisis desde aquí. Comenzará solo en {t}.' },
  busyWait: { en: 'The coach is at capacity. It tries again on its own in {t}.', zh: '教练现在忙不过来，{t} 后自动再试。', ru: 'Тренер перегружен. Автоповтор через {t}.', es: 'El entrenador está al límite de capacidad. Volverá a intentarlo solo en {t}.' },
  unknownHero: { en: 'That hero is not in this game.', zh: '这局里没有这个英雄。', ru: 'Этого героя не было в матче.', es: 'Ese héroe no estuvo en esta partida.' },
  scoreboard: { en: 'Scoreboard', zh: '记分板', ru: 'Таблица матча', es: 'Marcador' },
  dropped: { en: 'removed for lack of evidence', zh: '条因缺少依据被删去', ru: 'удалено из-за нехватки доказательств', es: 'eliminadas por falta de pruebas' },
  cacheStaleBadge: { en: 'Cached · v{v}', zh: '已命中旧版缓存 · v{v}', ru: 'Кэш · v{v}', es: 'En caché · v{v}' },
  cacheStaleText: {
    en: 'Showing the saved review from coach v{v} (latest is v{latest}). Reopening this hero reuses cache without re-running the model.',
    zh: '当前展示已缓存的教练 v{v} 复盘（最新为 v{latest}）。再次打开同一英雄会直接命中缓存，不会重复跑模型。',
    ru: 'Показан сохранённый разбор тренера v{v} (актуальная версия — v{latest}). Повторное открытие использует кэш без повторного запуска модели.',
    es: 'Mostrando el análisis guardado del entrenador v{v} (la última versión es v{latest}). Al volver a abrir este héroe se reutiliza la caché sin volver a ejecutar el modelo.',
  },
  cacheStaleTextPlain: {
    en: 'Showing a saved review from an earlier coach version (v{v}). Reopening this hero reuses cache without re-running the model.',
    zh: '当前展示已缓存的较早版本复盘（v{v}）。再次打开同一英雄会直接命中缓存，不会重复跑模型。',
    ru: 'Показан сохранённый разбор более ранней версии тренера (v{v}). Повторное открытие использует кэш.',
    es: 'Mostrando un análisis guardado de una versión anterior del entrenador (v{v}). Al volver a abrir este héroe se reutiliza la caché sin volver a ejecutar el modelo.',
  },
  cacheRegen: { en: 'Regenerate (v{latest})', zh: '用最新版重跑（v{latest}）', ru: 'Обновить до v{latest}', es: 'Regenerar (v{latest})' },
  cacheRegenPlain: { en: 'Regenerate review', zh: '重新生成复盘', ru: 'Пересоздать разбор', es: 'Regenerar análisis' },
  cacheRegenFailed: {
    en: 'Updating to the latest coach version did not finish; still showing the saved review. You can try again.',
    zh: '按最新版重新生成未完成，已继续保留这份缓存复盘，可以稍后再试。',
    ru: 'Не удалось обновить разбор до новой версии; показываем сохранённый вариант. Можно попробовать снова.',
    es: 'No se completó la actualización a la última versión del entrenador; se sigue mostrando el análisis guardado. Puedes intentarlo de nuevo.',
  },
  baselineSnapshotNotRecorded: {
    en: 'Baseline snapshot not recorded for this archived review — current public/pro baselines may differ from when it was written.',
    zh: '该历史缓存复盘未记录当时的基准快照——当前的段位/职业数据基准可能与生成时不同。',
    ru: 'Снимок базовых ориентиров для этого сохранённого разбора не записан — текущие публичные/про-метрики могут отличаться от момента генерации.',
    es: 'No se registró una instantánea de referencias para este análisis archivado; los datos públicos/pro actuales pueden diferir del momento en que se generó.',
  },
  cacheWeb: {
    en: 'Web cloud cache: saved on dota2.ai per hero, language, and model — reopening the same selection loads directly from cache without re-running. Changing language or model creates its own review. DSH desktop reviews stay local and private on your machine and are separate from this web cache (only parsed replay traces can be reused).',
    zh: '网页云端缓存：按英雄、语言与模型保存在 dota2.ai；再次打开同一选择会直接命中缓存，不重复解析或重跑模型。切换语言或模型会分别保存；DSH 桌面端的复盘仅保存在你本机，与网页缓存互相独立（仅解析后的录像数据可复用）。',
    ru: 'Облачный кэш сайта: хранится на dota2.ai по герою, языку и модели — повторное открытие сразу берётся из кэша без перезапуска. Смена языка или модели создаёт отдельный разбор. Разборы в приложении DSH хранятся локально и отдельно от веб-кэша (переиспользуются только разобранные реплеи).',
    es: 'Caché web en la nube: se guarda en dota2.ai por héroe, idioma y modelo — volver a abrir la misma selección carga desde caché sin volver a ejecutarse. Cambiar de idioma o modelo crea su propio análisis. Los análisis locales en DSH se mantienen privados en tu equipo y separados de esta caché web (solo pueden reutilizarse las repeticiones ya procesadas).',
  },
  cacheDsh: {
    en: 'Local private DSH cache ($DSH_HOME/dota2ai): saved on this machine per hero, language, and model — reopening loads instantly without re-running. Local reviews stay private and are never auto-published to dota2.ai (separate from web cache; only parsed replay traces may be reused from dota2.ai).',
    zh: 'DSH 本地私有缓存（$DSH_HOME/dota2ai）：按英雄、语言与模型保存在本机；再次打开直接命中缓存，不重复跑模型。本地复盘保持私有，不会自动发布到公共网页 dota2.ai（与网页缓存互相独立，仅解析后的录像数据可从 dota2.ai 复用）。',
    ru: 'Локальный приватный кэш DSH ($DSH_HOME/dota2ai): хранится на этом устройстве по герою, языку и модели — повторное открытие мгновенно берёт кэш. Локальные разборы приватны и не публикуются на dota2.ai автоматически (отдельно от веб-кэша; переиспользуются только разобранные реплеи).',
    es: 'Caché local privada de DSH ($DSH_HOME/dota2ai): se guarda en este equipo por héroe, idioma y modelo — volver a abrir carga al instante sin volver a ejecutarse. Los análisis locales son privados y nunca se publican automáticamente en dota2.ai (separados de la caché web; solo pueden reutilizarse las repeticiones procesadas desde dota2.ai).',
  },
  cacheStartWeb: {
    en: 'This review is saved on the web. DSH reviews stay on your device.',
    zh: '网站会保存这份复盘。DSH 私有复盘只留在本机。',
    ru: 'Разбор сохранится на сайте. Разборы DSH остаются на устройстве.',
    es: 'Este análisis se guarda en la web. Los de DSH se quedan en tu dispositivo.',
  },
  cacheStartDsh: {
    en: 'Reviews are cached locally in $DSH_HOME/dota2ai per hero, language, and model — private and separate from dota2.ai web cache (parsed replay traces can still be reused).',
    zh: 'DSH 复盘按英雄、语言与模型保存在本机 $DSH_HOME/dota2ai，保持私有并与网页端云端缓存互相独立（解析后的录像数据可复用）。',
    ru: 'Разборы сохраняются локально в $DSH_HOME/dota2ai по герою, языку и модели — приватно и отдельно от облачного кэша dota2.ai (разобранные реплеи могут переиспользоваться).',
    es: 'Los análisis se guardan localmente en $DSH_HOME/dota2ai por héroe, idioma y modelo — privados y separados de la caché web de dota2.ai (las repeticiones ya procesadas sí pueden reutilizarse).',
  },
  q1: { en: 'Which of my deaths was the most avoidable?', zh: '我哪一次阵亡最不应该？', ru: 'Какой из моих смертей было проще всего избежать?', es: '¿Cuál de mis muertes era la más evitable?' },
  qFinding: { en: 'what exactly should I have done instead?', zh: '具体应该怎么打？', ru: 'что именно мне следовало сделать иначе?', es: '¿qué debería haber hecho exactamente en su lugar?' },
  navLabel: { en: 'Analysis sections', zh: '复盘分区导航', ru: 'Разделы разбора', es: 'Secciones del análisis' },
  navTop: { en: 'Top', zh: '判词', ru: 'Вывод', es: 'Veredicto' },
  navFixes: { en: 'What to fix', zh: '问题与改法', ru: 'Что исправить', es: 'Qué corregir' },
  navTurn: { en: 'Turning point', zh: '转折点', ru: 'Перелом', es: 'Punto de inflexión' },
  navDeep: { en: 'Deep dive', zh: '深度面板', ru: 'Разбор', es: 'Análisis avanzado' },
  coachHide: { en: 'Wide mode', zh: '收起教练栏', ru: 'Свернуть чат', es: 'Modo ancho' },
  coachShow: { en: 'Ask coach', zh: '展开问教练', ru: 'Спросить тренера', es: 'Preguntar al entrenador' },
  coachJump: { en: 'Ask coach', zh: '问教练', ru: 'Тренер', es: 'Preguntar' },
  coachFab: { en: 'Ask the coach', zh: '问教练 · 追问本局', ru: 'Спросить ИИ-тренера', es: 'Preguntar al entrenador' },
  pveTitle: { en:'Match record', zh:'对局记录', ru:'Запись матча', es:'Registro de partida' },
  pveBody: {
    en:'Only match records are available in this mode. They cannot show positioning or spell timing.',
    zh:'这个模式只有战报，看不到当时的站位和技能时机。',
    ru:'Доступна только статистика. По ней нельзя судить о позициях и времени применения способностей.',
    es:'Solo hay datos de la partida. No muestran la posición ni cuándo se usaron las habilidades.',
  },
  pveFallbackMode: { en: 'Bot / PVE / Event', zh: '人机 / PVE / 活动', ru: 'Боты / PVE / событие', es: 'Bots / PVE / evento' },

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

const intentKey = (matchId: string, hero: string, model: string | null = null) => `dota2ai.review-intent.${matchId}.${hero}${model ? `.m-${model}` : ''}`;
const legacyIntentKey = (matchId: string, hero: string, lang: Lang, model: string | null = null) => `dota2ai.review-intent.${matchId}.${hero}.${lang}${model ? `.m-${model}` : ''}`;
const session = () => { try { return window.sessionStorage; } catch { return null; } };
function dropStoredIntent(match:string,hero:string,model:string|null) {
  try {
    session()?.removeItem(intentKey(match,hero,model));
    for(const lang of ['en','zh','ru','es'] as const) session()?.removeItem(legacyIntentKey(match,hero,lang,model));
  } catch { /* storage blocked */ }
}
function limitFor(state:ReviewState|null) {
  if(state?.status==='unavailable') return modelLimit(state.reason,state.retry_in_sec);
  if(state?.status==='failed') return modelLimit(state.reason);
}

export function useMatchReviewMachine(matchId: string, lang: Lang, submittedGame = false, restored?: PanelVisit['match']) {
  const panel = useContext(PanelVisitContext);
  const [search, setSearch] = useSearchParams();
  const user = useUserState();
  const runtime = useDota2AiRuntime();
  const inDsh = runtime.surface === 'dsh';
  const { key: byokKey } = useByokKey();
  // How this visit arrived: a teammate's "send to my team" link, or someone's own review shared.
  const refParam = search.get('ref');
  const arrivedBy: 'team' | 'share' | null = refParam === 'team' || refParam === 'share' ? refParam : null;
  const [autoHeroDismissedFor, setAutoHeroDismissedFor] = useState<string | null>(null);
  const t = (b: Bi) => b[lang] ?? b.en;
  const valid = parseMatchInput(matchId) === matchId;
  const [availability, setAvail] = useState<Availability | null>(null);
  // Never carry the previous game's roster across a route change, even
  // for the single render before the new lookup effect runs.
  const loadedFor = useRef('');
  const avail = loadedFor.current === matchId ? availability : null;
  const [availError, setAvailError] = useState(false);
  const [report, setReport] = useState<CoachReport | null | 'failed'>(null);
  const [scoreboardError, setScoreboardError] = useState<{ status?: number; code?: string; retryAfterSec?: number } | null>(null);
  // A failed status read must retry the GET even when this tab has a prior review intent.
  const [state, setState] = useState<(ReviewState & { readError?: true }) | null>(null);
  // The selection (match|hero|lang|plan) the reader said "go" for. Kept as that key, not a flag, so the render in
  // which the selection changes cannot carry one selection's go over to the next.
  const [intentOf, setIntentOf] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // This site's model said no for now (a full day, caller daily cap, at capacity, the caller's limit): the page
  // also offers inline DeepSeek BYOK and DSH. Kept per selection: another hero or language is another request.
  const [ownModelFor, setOwnModel] = useState<null | { sel: string; kind: 'refused' | 'daily' | 'caller_daily'; limit?:Limit }>(null);
  // Each selection (match|hero|lang|plan) waits out its own refusal: a later one for another selection does not
  // replace it. A parse is the match's, so a refused one is waited out by every selection that joined it.
  const [waits, setWaits] = useState<Record<string, { until: number; kind: 'rate' | 'busy'; source: 'site' | 'byok' }>>({});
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
      loadedFor.current = matchId;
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
      ...(p.hero.es ? { es: p.hero.es } : {}),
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
    if (key) return roster.find((h) => h.hero === key) ?? roster.find((h) => sameReplaySeat(key,h.hero)) ?? null;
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

  // A fresh, bare game number asks to watch the match. A bound account
  // still wins. Otherwise start from an existing showcase seat or the
  // first replay seat. This is a viewing angle, never a claim of identity.
  const guidedEntry = submittedGame && !arrivedBy && autoHeroDismissedFor !== matchId &&
    !['hero','p','ref','mode','t','event','frame','view','film','read_as'].some(key => search.has(key)) &&
    !!avail && !avail.midway_match_id && avail.review_supported !== false &&
    !board?.match?.is_pve && board?.match?.match_type !== 'pve' && board?.match?.review_supported !== false &&
    (avail.trace || !avail.degraded_available);
  const steam = useSteamRecording(matchId, inDsh && avail?.trace && avail.review_supported!==false &&
    !avail.midway_match_id && !board?.match?.is_pve && (guidedEntry || explicitHero || autoHero)
    ? roster[0]?.hero : undefined, board?.match?.start_time ?? null);
  const openingHero = guidedEntry && avail?.trace && !steam?.initial && (!user.accounts.length || report)
    ? roster.find(h=>h.hero===restored?.seat) ?? roster.find(h=>h.hero===steam?.hero) ??
      roster.find(h => SHOWCASE_REVIEWS.some(s => s.matchId === matchId && s.hero === h.hero)) ?? roster[0]
    : null;
  const hero = explicitHero ?? autoHero ?? openingHero ?? null;
  const spectator = !!hero && !explicitHero && !autoHero;
  const autoSelectedMine = Boolean(!explicitHero && autoHero);
  const heroKey = hero?.hero ?? null;
  const selectedPlayer = useMemo(() => {
    if (!hero || !board?.players?.length) return null;
    return board.players.find((p) => (hero.hero_id != null && p.hero.id === hero.hero_id) || p.hero.slug === hero.hero) ?? null;
  }, [hero, board]);
  const selectedPlayerAccountId = useMemo(
    () => spectator ? null : normalizePublicAccountId(selectedPlayer?.account_id),
    [selectedPlayer, spectator],
  );
  const selectedPlayerRole = useMemo(() => {
    const role = selectedPlayer?.role;
    if (!role) return null;
    if (typeof role.pos === 'number' && Number.isInteger(role.pos) && role.pos >= 1 && role.pos <= 5) {
      return `position_${role.pos}`;
    }
    return role.kind === 'core' || role.kind === 'support' ? role.kind : null;
  }, [selectedPlayer]);

  // The model the reader chose (?model=), when this server offers it and it is not the default: a review written
  // by it is its own review. Anything else (none named, the default by name, one not offered here) is the default.
  const offered = avail?.models ?? [];
  const modelMeta = avail?.model_meta;
  const defaultModel = avail?.default_model ?? offered[0] ?? null;
  const rawModel = search.get('model') ?? restored?.model ?? null;
  const named = rawModel && offered.includes(rawModel) ? rawModel : modelId(rawModel);
  const model = named && named !== defaultModel && offered.includes(named) ? named : null;
  const labelForModel = (id: string) => modelMeta?.[id]?.label ?? modelLabel(id);
  const waitForModel = (id: string) => {
    if (modelMeta && Object.prototype.hasOwnProperty.call(modelMeta, id)) {
      const m = modelMeta[id]?.minutes;
      if (!m) return null;
      const n = m[0] === m[1] ? String(m[0]) : `${m[0]}–${m[1]}`;
      return lang === 'zh' ? `约 ${n} 分钟` : lang === 'ru' ? `около ${n} мин.` : lang === 'es' ? `unos ${n} min` : `about ${n} minutes`;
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
  const isPveUnsupported = Boolean(
    avail?.review_supported === false
    || board?.match?.review_supported === false
    || board?.match?.is_pve === true
    || board?.match?.match_type === 'pve',
  );
  const hasTrace = !isPveUnsupported && avail?.trace === true;
  const degradedAvailable = Boolean(!isPveUnsupported && !hasTrace && avail?.degraded_available === true);
  const canReview = !isPveUnsupported && (hasTrace || degradedAvailable);
  const parse = !isPveUnsupported && avail && !avail.trace ? avail.parse ?? { status: 'none' as const } : null;

  const pickHero = (key: string | null, at?:number) => {
    if (!key) setAutoHeroDismissedFor(matchId);
    const next = new URLSearchParams(search);
    next.delete('p'); next.delete('pos'); next.delete('film'); next.delete('read_as');
    if (key) next.set('hero', key); else next.delete('hero');
    if (typeof at==='number' && Number.isFinite(at) && at>=0) {
      const time=String(Math.floor(at*10+1e-6)/10);
      if (time!==next.get('t')) { next.delete('event'); next.delete('frame'); }
      next.set('t',time);
    }
    setSearch(next, { replace: false });
  };

  // The reader's "go" survives a reload of this tab and language toggles, because one review job generates all 3 languages.
  const baseSelection = `${matchId}|${heroKey}|${model ?? ''}`;
  // A key authorised by a click before the replay was parsed is valid only
  // for that preparation, in this tab. Stored intent is for the site only.
  const paidPreparation = useRef<{sel:string;choice:ModelChoice}|null>(null);
  useEffect(() => {
    paidPreparation.current=null;
    const s = session();
    const has = Boolean(heroKey && (s?.getItem(intentKey(matchId, heroKey, model)) === '1' || s?.getItem(legacyIntentKey(matchId, heroKey, lang, model)) === '1'));
    if(has && heroKey && !inDsh && getByokKey()) {
      dropStoredIntent(matchId,heroKey,model);
      setIntentOf(null);
    } else setIntentOf(has ? baseSelection : null);
    setNotice(null);
  }, [matchId, heroKey, lang, model, baseSelection, inDsh]);
  const want = (on: boolean) => {
    if (!heroKey) return;
    if(!on) paidPreparation.current=null;
    setIntentOf(on ? baseSelection : null);
    try {
      if (on) session()?.setItem(intentKey(matchId, heroKey, model), '1');
      else dropStoredIntent(matchId,heroKey,model);
    } catch { /* storage blocked */ }
  };
  wantRef.current = want;
  // Late refusals still own the intent of the seat that sent them. Do not
  // erase the intent of an unrelated player now open in the same tab.
  const cancelRequest=(sel:string)=>{
    const [id,hero,,modelId]=sel.split('|');
    if(!hero) return;
    dropStoredIntent(id,hero,modelId||null);
    setIntentOf(prev=>prev===`${id}|${hero}|${modelId}`?null:prev);
    if(paidPreparation.current?.sel===sel) paidPreparation.current=null;
  };

  // What the reader is looking at now. An answer that was asked for under another hero or language
  // belongs to that selection and is dropped when it arrives.
  const reviewSource = hasTrace ? 'trace' : degradedAvailable ? 'degraded' : 'none';
  const reviewBaseSelection = `${baseSelection}|${reviewSource}`;
  const selection = `${matchId}|${heroKey}|${lang}|${model ?? ''}`;
  const reviewSelection = `${selection}|${reviewSource}`;
  const selected = useRef(selection);
  selected.current = selection;
  const reviewSelected = useRef(reviewSelection);
  reviewSelected.current = reviewSelection;
  const intent = intentOf === baseSelection;
  /** The refusal's wait, when it was for what is on screen now. */
  const wait = waits[selection] ?? null;
  const [reviewTick, setReviewTick] = useState(0);
  // Keep track of which (match|hero|model|source) the current state belongs to, so toggling language
  // switches instantaneously from the pre-generated trilingual bundle while upgrading degraded -> full trace refetches.
  const stateBaseRef = useRef<string | null>(null);
  const stateRef = useRef<ReviewState | null>(null);
  stateRef.current = state;
  const byokRunningRef = useRef<string | null>(null);
  const byokRunningBaseRef = useRef<string | null>(null);
  const byokAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    byokAbortRef.current?.abort();
    byokAbortRef.current = null;
    byokRunningRef.current = null;
    byokRunningBaseRef.current = null;
  }, []);
  const freePreview = !inDsh && !byokKey;
  const loadReview = useCallback(async (signal?: AbortSignal) => {
    if (!heroKey) return;
    const asked = `${matchId}|${heroKey}|${lang}|${model ?? ''}|${reviewSource}`;
    const baseSel = `${matchId}|${heroKey}|${model ?? ''}|${reviewSource}`;
    try {
      // Switching away does not cancel DSH's POST. A fast return must not
      // mistake the interval before its acknowledgement for an idle job.
      if (panel?.starting?.selection === asked) {
        await panel.starting.settled;
        if (signal?.aborted) return;
      }
      const next = await fetchReview(matchId, heroKey, lang, signal, model, freePreview);
      if(reviewSelected.current!==asked && limitFor(next)) cancelRequest(asked);
      if (reviewSelected.current === asked) {
        const local = !inDsh && (!model || model === DEFAULT_AGENT_MODEL)
          ? loadLocalByokReview({ matchId, hero: heroKey, lang, sourceMode: reviewSource })
          : null;
        const useLocal = Boolean(local) && (
          next.status === 'none'
          || next.status === 'failed'
          || next.status === 'unavailable'
          || (next.status === 'ready' && next.stale_version === true && (local!.prompt_version ?? 0) > (next.prompt_version ?? 0))
        );
        const resolved = useLocal ? local! : next;
        stateBaseRef.current = baseSel;
        setState(resolved);
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError' || reviewSelected.current !== asked) return;
      // A request that failed is not a review that failed: while one is running, keep waiting and ask again.
      if(e instanceof AgentApiError && modelLimit(e.code)) {
        stateBaseRef.current=baseSel;
        setState({status:'unavailable',reason:e.code,retry_in_sec:e.retryAfterSec});
      } else setState((prev) => (prev?.status === 'running' ? prev : { status: 'failed', readError: true }));
    }
    if (reviewSelected.current === asked) setReviewTick((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchId, heroKey, lang, model, reviewSource, inDsh, freePreview, panel]);

  useEffect(() => {
    // Only abort an in-flight BYOK review if the user switched match/hero/source;
    // toggling UI language alone lets the paid BYOK run finish in the background and save locally under its requested lang.
    if (byokRunningBaseRef.current && byokRunningBaseRef.current !== reviewBaseSelection) {
      byokAbortRef.current?.abort();
      byokAbortRef.current = null;
      byokRunningRef.current = null;
      byokRunningBaseRef.current = null;
    }
    if (!heroKey || !canReview) { setState(null); stateBaseRef.current = null; return undefined; }
    // Instant zero-network switch when switching language within the same current-version trilingual review bundle,
    // or preserve an already-matching running/ready review for the same selection & focus key.
    const cur = stateRef.current;
    if (stateBaseRef.current === reviewBaseSelection && cur) {
      if (cur.status === 'running' && (byokRunningRef.current === null || byokRunningRef.current === reviewSelection)) return undefined;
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
  }, [heroKey, canReview, reviewBaseSelection, reviewSelection, lang, loadReview]);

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
    // Inline BYOK reviews stream steps over SSE; do not poll server GET /review which would overwrite running state.
    if (byokRunningRef.current === reviewSelection) return undefined;
    const ac = new AbortController();
    const timer = setTimeout(() => { void loadReview(ac.signal); }, 2500);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [state, reviewTick, loadReview, reviewSelection]);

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
  const refuse = (e: unknown, askedFor: string | string[] = selected.current, source: 'site' | 'byok' = 'site') => {
    const asked = Array.isArray(askedFor) ? askedFor : [askedFor];
    const status = e instanceof AgentApiError ? e.status : 0;
    const errCode = e instanceof AgentApiError ? e.code : '';
    const after = e instanceof AgentApiError ? e.retryAfterSec ?? 0 : 0;
    const daily = errCode === 'daily_cap';
    const callerDaily = errCode === 'caller_daily_cap';
    const here = asked.includes(selected.current);
    const limit = modelLimit(errCode, after);
    if(limit) for(const sel of asked) if(sel!==selected.current) cancelRequest(sel);
    const autoWaits = !limit && (status === 429 || status === 503) && after > 0 && after <= MAX_AUTO_WAIT_SEC;
    trackEvent('review_refused', {
      matchId,
      reason: callerDaily ? 'caller_daily_cap' : daily ? 'daily_cap' : status === 429 ? 'rate' : status === 503 ? 'busy' : 'unavailable',
      waits: autoWaits,
    });
    if (here && (limit || status === 429 || status === 503)) {
      setOwnModel({ sel: selected.current, kind: callerDaily ? 'caller_daily' : daily ? 'daily' : 'refused', limit });
    }
    if (autoWaits) {
      if (here) setNotice(null);
      const next = { until: Date.now() + after * 1000, kind: status === 429 ? 'rate' as const : 'busy' as const, source };
      setWaits((prev) => ({ ...prev, ...Object.fromEntries(asked.map((k) => [k, next])) }));
      return;
    }
    if (!here) return;
    setNotice(limit ? limitText(limit,'review',lang) : t(status === 429 ? T.rate : status === 503 ? T.busy : T.unavailable));
    want(false);
  };

  const byokErrorNotice = (code: string | null | undefined): Bi => {
    if (code === 'byok_invalid_key') return T.byokInvalidKey;
    if (code === 'byok_rate_limited') return T.byokRateLimited;
    if (code === 'byok_unavailable') return T.byokUnavailable;
    if (code === 'rate_limited') return T.rate;
    if (code === 'busy') return T.busy;
    return T.failedBody;
  };

  // One start per click: the request is marked in flight before it leaves, so the effect that carries on
  // after a parse cannot send a second one while the first has not answered.
  const beginning = useRef<string | null>(null);
  const [refreshingFor, setRefreshingFor] = useState<string | null>(null);
  const refreshing = refreshingFor === selection;
  const begin = useCallback(async (refresh = false, explicit = false) => {
    const asked = `${matchId}|${heroKey}|${lang}|${model ?? ''}`;
    const askedBase = baseSelection;
    const askedReview = `${asked}|${reviewSource}`;
    if (isPveUnsupported || !heroKey || beginning.current === asked) return;
    const local = !inDsh && avail?.byok_supported === true ? getByokConfig() : null;
    if(!explicit && (local || paidPreparation.current)) {
      const permitted=paidPreparation.current;
      if(!local || permitted?.sel!==asked || !permitted.choice.own || !permitted.choice.current()) {
        want(false);
        return;
      }
    }
    beginning.current = asked;
    if (refresh) setRefreshingFor(asked);
    const localKey = local?.key;
    if (localKey) {
      // Never persist sessionStorage review-intent for paid BYOK runs: reloads or language switches
      // must never auto-restart and burn the user's DeepSeek balance without an explicit click.
      want(false);
      const prevReady = refresh && stateRef.current?.status === 'ready' ? stateRef.current : null;
      const nextBaseSel = `${askedBase}|${reviewSource}`;
      byokAbortRef.current?.abort();
      const ac = new AbortController();
      byokAbortRef.current = ac;
      byokRunningRef.current = askedReview;
      byokRunningBaseRef.current = nextBaseSel;
      stateBaseRef.current = nextBaseSel;
      setState({ status: 'running', steps: [] });
      const startedByokCfg = getByokConfig();
      const startedProvider = startedByokCfg?.provider ?? null;
      const startedModel = startedByokCfg?.model ?? null;
      let gotReady = false;
      let streamErrCode: string | null = null;
      let fallbackToSite = false;
      try {
        await startReviewByok(
          matchId,
          { hero: heroKey, lang },
          localKey,
          {
            onStep: (step) => {
              if (reviewSelected.current !== askedReview) return;
              setState((prev) => (prev?.status === 'running' ? { ...prev, steps: [...prev.steps, step] } : prev));
            },
            onReady: (payload) => {
              gotReady = true;
              const localPayload = { ...payload, byok: true };
              saveLocalByokReview(
                {
                  matchId,
                  hero: heroKey,
                  lang,
                  sourceMode: reviewSource,
                  promptVersion: localPayload.prompt_version ?? null,
                  provider: startedProvider,
                  model: startedModel,
                },
                localPayload,
              );
              if (reviewSelected.current === askedReview) {
                stateBaseRef.current = nextBaseSel;
                setState(localPayload);
              }
            },
            onError: (code) => {
              streamErrCode = code;
            },
          },
          ac.signal,
        );
        if (ac.signal.aborted) return;
        if (!gotReady && reviewSelected.current === askedReview) {
          setState(prevReady ?? { status: 'none' });
          setNotice(t(byokErrorNotice(streamErrCode)));
          setOwnModel({ sel: asked, kind: 'refused', limit:modelLimit(streamErrCode) });
          want(false);
        }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError' || ac.signal.aborted) return;
        if (e instanceof AgentApiError && e.code === 'byok_not_enabled') {
          setAvail((prev) => (prev ? { ...prev, byok_supported: false } : prev));
          fallbackToSite = true;
        } else if (reviewSelected.current === askedReview) {
          setState(prevReady ?? { status: 'none' });
          if (e instanceof AgentApiError && (e.code === 'rate_limited' || e.code === 'busy')) {
            refuse(e, asked, 'byok');
          } else {
            const code = e instanceof AgentApiError ? e.code : null;
            setNotice(t(byokErrorNotice(code)));
            setOwnModel({ sel: asked, kind: 'refused', limit:modelLimit(code,e instanceof AgentApiError ? e.retryAfterSec : undefined) });
            want(false);
          }
        }
      } finally {
        if (byokAbortRef.current === ac) byokAbortRef.current = null;
        if (byokRunningRef.current === askedReview) byokRunningRef.current = null;
        if (byokRunningBaseRef.current === nextBaseSel) byokRunningBaseRef.current = null;
        if (!fallbackToSite) {
          if (beginning.current === asked) beginning.current = null;
          if (refresh) setRefreshingFor((cur) => (cur === asked ? null : cur));
        }
      }
      if (!fallbackToSite) return;
    }
    try {
      const started = startReview(matchId, heroKey, lang, model, refresh);
      if (panel) {
        // A saved intent may carry a parse through to the first start. Once
        // dispatched, only read status on return, even if that GET says none.
        dropStoredIntent(matchId, heroKey, model);
        const settled = started.then(() => {}, () => {});
        panel.starting = { selection: askedReview, settled };
        void settled.then(() => { if (panel.starting?.settled === settled) panel.starting = undefined; });
      }
      const next = await started;
      if(selected.current!==asked && limitFor(next)) cancelRequest(asked);
      if (reviewSelected.current === askedReview || selected.current === asked) {
        const nextBaseSel = `${askedBase}|${reviewSource}`;
        if (refresh && stateRef.current?.status === 'ready' && (next.status === 'unavailable' || next.status === 'failed')) {
          setNotice(t(next.status === 'unavailable' ? T.unavailable : T.cacheRegenFailed));
          const limit=limitFor(next);
          if (next.status === 'unavailable' || limit) setOwnModel({ sel: asked, kind: 'refused', limit });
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
  }, [matchId, heroKey, lang, model, baseSelection, reviewSource, inDsh, avail?.byok_supported, panel]);

  const clearLocalByok = useCallback(() => {
    if (!heroKey) return;
    deleteLocalByokReview({ matchId, hero: heroKey, lang, sourceMode: reviewSource });
    setState({ status: 'none' });
  }, [matchId, heroKey, lang, reviewSource]);

  /** The one click: fetch and parse the replay if needed, then the review follows on its own. */
  const preparing = useRef<string | null>(null);
  const [preparingFor, setPreparingFor] = useState<string | null>(null);
  /** The selections waiting on the parse request that is out now. */
  const joined = useRef<Set<string>>(new Set());
  async function go() {
    if (isPveUnsupported) return;
    const local = !inDsh && avail?.byok_supported === true ? getByokConfig() : null;
    const willUseByokNow = canReview && Boolean(local);
    if (wait && !(willUseByokNow && wait.source === 'site')) return;
    if (wait && willUseByokNow && wait.source === 'site') {
      setWaits((prev) => { const { [selection]: _cleared, ...rest } = prev; return rest; });
    }
    const isStaleRefresh = stateRef.current?.status === 'ready' && stateRef.current.stale_version === true;
    trackEvent('review_requested', { matchId, lang, ...(heroKey ? { hero: heroKey } : {}), step: canReview ? 'review' : 'parse', ...(writtenBy ? { model: writtenBy } : {}) });
    setNotice(null); setOwnModel(null);
    // A new attempt must not inherit the previous read's block. In
    // particular, a short rate-limit wait needs its own visible countdown.
    if(limitFor(stateRef.current)) setState({status:'none'});
    if (!local) want(true);
    else if(!canReview) {
      want(false);
      paidPreparation.current={sel:selection,choice:captureModelChoice()};
      setIntentOf(baseSelection);
    }
    resumed.current = true;
    if (canReview) { await begin(isStaleRefresh,true); return; }
    await sendPrepare();
  }

  /**
   * Ask for this match's parse. One request out at a time per match: a go for another hero or plan of the
   * same match joins the one already out, and its answer (a refusal and its wait too) is that selection's too.
   */
  async function sendPrepare(): Promise<boolean> {
    if (isPveUnsupported) return false;
    if (preparing.current === matchId) { joined.current.add(selection); return true; }
    if (guidedEntry && !heroKey) setNotice(null);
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
    if (was.sel === selection && was.wait && !wait && intent) {
      if(!inDsh && avail?.byok_supported && getByokKey()) wantRef.current(false);
      else void goRef.current();
    }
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
    if (isPveUnsupported || !intent || wait || resumed.current || !avail || avail.trace || !avail.can_parse || avail.parse?.status !== 'none') return;
    resumed.current = true;
    autoTries.current[selection] = (autoTries.current[selection] ?? 0) + 1;
    void sendPrepare();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent, avail, matchId, loadAvail, wait]);

  // Safety net against staying indefinitely on "Fetch the replay".
  const [nonePolls, setNonePolls] = useState(0);
  const preparingHere = preparingFor === matchId;
  // A submitted number can start parsing before there is a roster to pick
  // from. Give this path the same bounded wait, without a stored paid intent.
  const watchingParse = (intent && resumed.current && !expectTrace) || (guidedEntry && !heroKey);
  const strandedNone = Boolean(watchingParse && !wait && !notice && avail && !hasTrace && avail.can_parse &&
    !parsing && !preparingHere && (parse?.status === 'none' || (!parse && guidedEntry)));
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
    if (!isPveUnsupported && intent && canReview && state?.status === 'none' && !wait) void begin();
  }, [isPveUnsupported, intent, canReview, state, begin, wait]);

  const ready = state?.status === 'ready';
  useEffect(() => {
    if (!ready || !heroKey) return;
    markMatchReviewed(matchId, { hero: heroKey, accountId: selectedPlayerAccountId });
  }, [ready, matchId, heroKey, selectedPlayerAccountId]);
  useEffect(() => {
    if (!ready || !heroKey) return;
    want(false);
    trackReviewViewed(matchId, { ui: 'agent', hero: heroKey, lang, ...(arrivedBy ? { ref: arrivedBy } : {}) });
    if (intent) { const src = trafficSource(); trackOnce(`${matchId}.${heroKey}.${lang}${model ? `.${model}` : ''}`, 'review_ready', { matchId, hero: heroKey, lang, ...(src ? { src } : {}), ...(writtenBy ? { model: writtenBy } : {}) }); }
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

  const statusOnly = canReview && state?.status === 'failed' && (state.readError || (!intent && !state.reason));
  const again = () => { if (statusOnly) void loadReview(); else void go(); };
  const ownModel = ownModelFor?.sel === selection ? ownModelFor.kind : null;
  const offlineLimit = useMemo(()=>limitFor(state),[state]);
  const reviewLimit = ownModel ? ownModelFor?.limit : wait ? undefined : offlineLimit;
  // A blocked POST or a polling response ends this request. Keep the
  // failure event above, then retire both in-memory and stored intent.
  useEffect(()=>{
    if(intent && offlineLimit && stateBaseRef.current===reviewBaseSelection) wantRef.current(false);
  },[intent,offlineLimit,reviewBaseSelection]);
  const working = parsing || state?.status === 'running' || (intent && !notice && !wait && (!canReview || state === null || state.status === 'none'));
  const waitShown = valid && Boolean(avail) && !parseBlocked && state?.status !== 'failed' && state?.status !== 'unavailable' && working;

  return {
    valid, search, setSearch, arrivedBy, avail, availError, report, scoreboardError, board, roster, hero, heroKey, autoSelectedMine,
    guidedEntry, spectator, steam, selectionLoaded: stateBaseRef.current === reviewBaseSelection,
    selectedPlayerAccountId, selectedPlayerRole, isPveUnsupported,
    offered, defaultModel, model, pickModel, labelForModel, waitForModel,
    writer, writtenBy, slow, goTime, workTime, hasTrace, degradedAvailable, canReview, parse, parsing,
    state, intent, notice, wait, waitNotice, ownModel, reviewLimit, refreshing, byokKey,
    awaitingReplay, retryingDownload, working, waitShown, selection,
    pickHero, go, again, statusOnly, retryOpen, clearLocalByok, prepareReplay: sendPrepare, refreshAvailability: loadAvail,
  };
}
