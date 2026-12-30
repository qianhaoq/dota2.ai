import { modifierImpact } from '../../packages/review-engine/src/trace/modifierImpact.js';
import { HERO_INPUT_ALIASES, heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { type Lang, type Playback, type ReplayEvent } from './playback';

const strings = {
  field: ['Tactical map','战术地图','Карта','Mapa táctico'],
  depth: ['3D reconstruction','3D 重建','3D-реконструкция','Reconstrucción 3D'],
  video: ['Client clip','实机回放','Видео из игры','Vídeo del juego'],
  cutting: ['Cutting the clip…','正在截取实机片段…','Вырезаю фрагмент…','Preparando el vídeo…'],
  noClip: ['Clip unavailable. Showing the map.','实机片段不可用，已回到地图','Нет видео. Открыта карта.','Sin vídeo. Volvemos al mapa.'],
  footage: ['Client recording · spectator camera','客户端录像 · 观战视角','Запись клиента · наблюдатель','Grabación · cámara de espectador'],
  unavailable: ['3D unavailable on this device','这台设备无法显示 3D','3D недоступно','3D no disponible'],
  note: ['Full map · sampled every second','全图记录 · 每秒采样','Вся карта · шаг 1 с','Mapa completo · cada segundo'],
  tilt: ['Drag to orbit','拖动旋转视角','Потяните для поворота','Arrastra para girar'],
  diagram: ['Diagram · 1 s samples','站位示意 · 每秒采样','Схема · шаг 1 с','Esquema · cada segundo'],
  loadModel: ['Local GLB','本地模型','Местная модель','Modelo local'],
  resetModel: ['Restore piece','恢复棋子','Вернуть фигуру','Restaurar ficha'],
  modelNote: ['Use a permitted static GLB up to 6 MB. Stays in this tab.','可使用已获授权的静态 GLB，限 6 MB。只在当前页面读取。','Статичный GLB до 6 МБ с правом использования. Только в этой вкладке.','GLB estático autorizado de hasta 6 MB. Solo en esta pestaña.'],
  badModel: ['Unable to open. Use a static GLB with embedded PNGs.','无法读取。请选择静态 GLB，贴图需内嵌 PNG。','Не удалось открыть. Нужен статичный GLB со встроенными PNG.','No se pudo abrir. Usa un GLB estático con PNG integrados.'],
  whole: ['Full game','整局','Весь матч','Partida'],
  moments: ['Jump to a decision','选择复盘片段','Перейти к эпизоду','Elegir jugada'],
  enterTime: ['Go to time','跳到指定时间','Перейти ко времени','Ir al minuto'],
  more: ['Keep watching','接着看','Дальше','Seguir viendo'],
  about: ['Ask about {hero}','问{hero}这一波','Спросить про {hero}','Preguntar por {hero}'],
  here: ['Ask about this moment','问这一波','Спросить об эпизоде','Preguntar por esta jugada'],
  close: ['Close','收起','Закрыть','Cerrar'],
  guide: ['Follow the coach','跟教练看','К разбору','Ver con el coach'],
  start: ['From the start','从头看','С начала','Desde el inicio'],
  watch: ['Watch the play','看这一波','Смотреть момент','Ver la jugada'],
  first: ['Back to the review','回到复盘','К разбору','Volver al análisis'],
  back: ['Go back','回到刚才','Назад','Volver'],
  share: ['Copy link to this moment','复制这一刻的链接','Ссылка на момент','Copiar enlace al momento'],
  copied: ['Link copied','链接已复制','Ссылка скопирована','Enlace copiado'],
  play: ['Play replay','播放录像','Воспроизвести','Reproducir'],
  pause: ['Pause replay','暂停录像','Пауза','Pausar'],
  speed: ['Playback speed','播放倍速','Скорость','Velocidad'],
  rewind: ['Back 5 seconds','退 5 秒','На 5 с назад','Retroceder 5 s'],
  forward: ['Forward 5 seconds','进 5 秒','На 5 с вперёд','Avanzar 5 s'],
  seek: ['Match clock','比赛时间','Время матча','Reloj de partida'],
  atSend: ['Playhead at send','提问时的播放位置','Кадр при отправке','Posición al preguntar'],
  before: ['Previous event','上个事件','Предыдущее событие','Evento anterior'],
  after: ['Next event','下个事件','Следующее событие','Evento siguiente'],
  record: ['Match stats and progress','查看战报与进度','Статистика и ход разбора','Estadísticas y progreso'],
  review: ['Match notes and evidence','查看整局分析与证据','Разбор и факты','Análisis y pruebas'],
  angle: ['Change player','换英雄复盘','Сменить героя','Cambiar de héroe'],
  read: ['How this game was winnable','这局怎么赢','Как выиграть эту игру','Cómo ganar esta partida'],
  takeaway: ['Match review','本局复盘','Разбор матча','Análisis de partida'],
  keep: ['What worked','打得好','Что удалось','Acierto'],
  change: ['What to change','可以改','Что изменить','Ajuste'],
  turns: ['Key decisions','关键取舍','Ключевые решения','Decisiones clave'],
  overview: ['Match overview','整局判断','Весь матч','Análisis general'],
  shareMatch: ['Copy review link','复制复盘链接','Скопировать ссылку на разбор','Copiar enlace al análisis'],
  replayLog: ['Replay log','录像记录','Запись матча','Registro de partida'],
  retry: ['Retry','重试','Повторить','Reintentar'],
  basis: ['Check the replay','核对录像','Проверить по реплею','Ver las pruebas'],
  loading: ['Opening the replay…','正在打开录像…','Загрузка повтора…','Abriendo la repetición…'],
  replayBusy: ['Replay requests are backed up','录像请求较多','Слишком много запросов повтора','Hay muchas solicitudes de repetición'],
  replayFree: ['Retrying only loads the replay. It uses no AI credits.','重试只读录像，不消耗复盘次数。','Загрузится только повтор. Лимит ИИ останется прежним.','Solo se cargará la repetición. No se gastarán créditos de IA.'],
  replayRetry: ['Retry replay','重试回放','Загрузить повтор','Cargar repetición'],
  castOrder: ['Actions before your ultimate','开大前对方做了什么','Действия цели до вашего ульта','Acciones del objetivo antes de tu definitiva'],
  measured: ['Replay check','录像实测','По повтору','Según la repetición'],
  distanceAtCast: ['{hero} was {n} units from you.','{hero}离你 {n}。','От вас до {hero} — {n} ед.','{hero} estaba a {n} unidades de ti.'],
  measuredDistance: [
    'At {cast}, {hero} was {actual} units from you. {field} was the distance to the fight center at {start}.',
    '{cast} {hero}离你 {actual}。{field} 是 {start} 到交战中心的距离。',
    'В {cast} от вас до {hero} было {actual} ед. Число {field} — расстояние до центра драки в {start}.',
    'En {cast}, {hero} estaba a {actual} unidades de ti. La cifra de {field} corresponde a la distancia al centro de la pelea en {start}.',
  ],
  retryIn: ['Retry in {n}s','{n} 秒后重试','Повторить через {n} с','Reintentar en {n} s'],
  level: ['Lv. {n}','{n} 级','Ур. {n}','Nv. {n}'],
  sample: ['HP / MP sample','血量、魔量采样','Замер здоровья и маны','Muestra de vida y maná'],
  distance: ['Distance from {hero}','距{hero}','Расстояние до {hero}','Distancia a {hero}'],
  unknown: ['No sample','此刻缺记录','Нет данных','Sin datos'],
  fallen: ['Dead','已阵亡','Погиб','Muerto'],
  alive: ['Alive','存活','Жив','Con vida'],
  all: ['All events','查看事件','Все события','Todos los eventos'],
  fight: ['Nearby events','这一段的事件','События момента','Eventos cercanos'],
  lineup: ['Draft','双方阵容','Пики','Alineaciones'],
  ally: ['Allies','我方','Союзники','Aliados'],
  enemy: ['Enemies','对方','Противники','Rivales'],
  me: ['You','你','Вы','Tú'],
  offCd: ['Off cooldown','冷却完毕','Без перезарядки','Sin recarga'],
  cd: ['Cooldown','冷却','Перезарядка','Recarga'],
  focus: ['Follow hero','跟随英雄','За героем','Seguir héroe'],
  equipment: ['Items at this time','当时的装备','Предметы героя','Objetos en ese momento'],
  loss: ['Defeat','负','Поражение','Derrota'],
  win: ['Victory','胜','Победа','Victoria'],
  plan: ['How this game was won','这盘怎么赢','Как победить','Cómo ganar'],
  ask: ['Ask the coach','问教练','Спросить тренера','Preguntar al coach'],
  drag: ['Waiting for the review','教练在看录像','Тренер смотрит повтор','El coach revisa la partida'],
  unread: ['Couldn’t load the review. The replay is available.', '没能读到复盘，录像可以继续看。', 'Разбор не загрузился. Повтор доступен.', 'No se pudo cargar el análisis. Puedes seguir viendo la partida.'],
  interrupted: ['The coach couldn’t finish the review. You can keep watching.', '教练没能完成复盘，录像可以继续看。', 'Тренер не закончил разбор. Можно продолжать просмотр.', 'El entrenador no pudo terminar el análisis. Puedes seguir viendo la partida.'],
  dshInterrupted: ['The review stopped. Check the model in DSH or keep watching here.', '复盘中断了。可以先看录像，或检查 DSH 里的模型设置。', 'Разбор прерван. Проверьте модель в DSH или продолжайте просмотр.', 'El análisis se interrumpió. Comprueba el modelo en DSH o sigue viendo la partida.'],
  dshModel: ['To ask the coach, set up a model in DSH and reload.', '要问教练，先在 DSH 里配置模型，再刷新页面。', 'Чтобы задать вопрос, настройте модель в DSH и обновите страницу.', 'Configura un modelo en DSH y recarga para preguntar al entrenador.'],
  manual: ['Free replay','自由回看','Свободный просмотр','Repetición libre'],
  watchInstead: ['Watch the replay','直接看录像','Смотреть повтор','Ver la repetición'],
  matchLoading: ['Loading match details…','正在读取战报…','Загружаем сводку матча…','Cargando datos de la partida…'],
  matchDelayed: ['Match details unavailable.','战报暂时没拿到。','Сводка матча пока недоступна.','El resumen aún no está disponible.'],
  reviewRetry: ['Retry review','再试一次复盘','Повторить разбор','Reintentar el análisis'],
  momentList: ['Replay events','录像事件','События повтора','Eventos de la partida'],
  ultimates: ['Ultimates','大招','Ульты','Definitivas'],
  deaths: ['Deaths','阵亡','Смерти','Muertes'],
  kills: ['Kills','击杀','Убийства','Bajas'],
  rosh: ['Roshan','肉山','Рошан','Roshan'],
  killed: ['killed','击杀','убивает','elimina a'],
  buildings: ['Structures','建筑','Строения','Estructuras'],
  reset: ['Reset camera','重置视角','Вернуть камеру','Restablecer cámara'],
  in: ['Zoom in','拉近','Приблизить','Acercar'],
  out: ['Zoom out','拉远','Отдалить','Alejar'],
  cast: ['cast','施放','применил','lanzó'],
  death: ['died','阵亡','погиб','murió'],
  revive: ['Revival','触发复活','Возрождение','Revivir'],
  roshan: ['Roshan fell','肉山被击杀','Рошан убит','Cayó Roshan'],
  building: ['fell','被拆','разрушена','cayó'],
  tower: ['Tower','塔','Башня','Torre'],
  top: ['Top','上路','Верх','Superior'],
  mid: ['Mid','中路','Центр','Central'],
  bot: ['Bottom','下路','Низ','Inferior'],
  fort: ['Ancient','遗迹','Древний','Ancestro'],
  barracks: ['Barracks','兵营','Казармы','Barracones'],
  stunned: ['Stun','眩晕','Оглушение','Aturdimiento'],
  sameTime: ['Same time','同时','Тогда же','A la vez'],
  rooted: ['Root','缠绕','Оцепенение','Inmovilización'],
  feared: ['Fear','恐惧','Страх','Miedo'],
  taunted: ['Taunt','嘲讽','Провокация','Provocación'],
  hexed: ['Hex','变羊','Сглаз','Hechizo'],
  slept: ['Sleep','睡眠','Сон','Sueño'],
  nightmared: ['Nightmare','噩梦','Кошмар','Pesadilla'],
  silenced: ['Silence','沉默','Безмолвие','Silencio'],
  debuff_immune: ['Debuff immunity','减益免疫','Невосприимчивость','Inmunidad a efectos'],
  bash: ['Bash','重击','Оглушение','Golpe'],
} as const;

export type Label = keyof typeof strings;
export const label = (lang: Lang) => (k: Label) => strings[k][{ en: 0, zh: 1, ru: 2, es: 3 }[lang]];
// Short, unambiguous player names on crowded screens. The accessible name,
// selectors, full unit panel and battle log retain the localized hero name.
export function mapName(b: Playback, key: string, lang: Lang) {
  const full = b.names[key] || key;
  if (lang !== 'zh' || full.length <= 2) return full;
  const id = heroByKey(key)?.id;
  const aliases: string[] = id && (HERO_INPUT_ALIASES as Record<number,string[]>)[id] || [];
  return aliases.find(a => a.length < full.length && /^\p{Script=Han}+$/u.test(a)) ?? full;
}
export function eventText(b: Playback, e: ReplayEvent, lang: Lang, {omitCaster=false}={}) {
  const t = label(lang);
  const who = (i?: number | null) => i == null ? '' : b.names[b.heroes[i]?.hero] ?? '';
  const a = who(e.actor), z = who(e.target);
  if (e.kind === 'death' || e.kind === 'revive') return [z, t(e.kind), a && '· ' + a].filter(Boolean).join(' ');
  if (e.kind === 'roshan') return [t('roshan'),a].filter(Boolean).join(' · ');
  const key = e.key ?? '';
  if (e.kind === 'building') {
    const title = key.startsWith('tower') ? (lang === 'zh' ? '一二三四'[Number(key.slice(-1))-1] + '塔' : t('tower') + ' ' + key.slice(-1))
      : key === 'fort' ? t('fort') : t('barracks');
    return [e.side === 'ally' ? t('ally') : t('enemy'),e.lane && t(e.lane as Label),title,t('building')].filter(Boolean).join(' ');
  }
  const impact = modifierImpact(key);
  const name = impact ? t(impact) : b.names[key] ?? t('cast');
  return [omitCaster ? '' : a, name, z && z !== a ? '→ ' + z : ''].filter(Boolean).join(' ');
}
