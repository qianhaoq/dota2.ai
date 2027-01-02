import type { Lang } from '../coach/ui';
import type { Lane } from '../studio/LaneCompare';
import type { ExampleScene } from '../studio/CaseMap';

type Hero = [key: string, en: string, zh: string, count: number];
type Study = {
  clock: string|null;
  zh: {headline: string; lane: string; mid: string; test: string};
  play: {at: number; action: string; target: string | null; scene: ExampleScene | null;
    follow: [number,string,string|null][] | null};
  stages: [number,number,number|null,number|null,number|null,number|null][];
};

export type DefenseLesson = {item:'ghost'|'heavens_halberd'|'cyclone';enemy:string;clocks:string[]};
export type Match = {
  defenses?:DefenseLesson[];
  hero: string; match: number; tier: 'leaderboard'|'immortal'|'pro'; role: number;
  duration: number; won: boolean|null; kda: number[]|null;
  stats: { net:number|null; damage:number|null; taken:number|null; lastHits:number|null };
  roster: [string, 'ally'|'enemy'][]|null; laning: Lane|null;
  gear: [number,string][]|null;
  skills: [number,string,number|null,number|null,'talent'|'ability'|'ultimate'][]|null;
  study: Study|null;
};

export type Book = {
  snapshot: string; release: string; hero: string; heroes: Hero[];
  rows: Match[]; names: Record<string,string>; reads: number[];
  games: number; records: number; question: string|null;
};

export function fits(data:Book,hero:string) {
  return data?.hero===hero && Array.isArray(data.heroes) && data.heroes.some(r=>r[0]===hero) &&
    Array.isArray(data.rows) && data.rows.length>=10 && data.rows.length<=20 &&
    data.rows.every(r=>r.hero===hero && Number.isSafeInteger(r.match)) &&
    new Set(data.rows.map(r=>r.match)).size===data.rows.length &&
    Array.isArray(data.reads) && data.reads.every(id=>data.rows.some(r=>r.match===id&&r.study));
}

export const headings = {
  result: ['See what happened','看结果','Смотреть итог','Ver el resultado'],
  again: ['Back to the start','从头看','К началу','Al inicio'],
  at: ['Watch the play','看这一秒','Смотреть момент','Ver la jugada'],
  shot: ['Open the scene','看这波','Смотреть момент','Ver la jugada'],
  cuts: ['Times in the notes','手记中的时间点','Моменты из заметок','Momentos de las notas'],
  readout: ['Observed positions every second. Timing comes from the event log. Vision is unknown.',
    '站位每秒采样，操作按日志标时。无法还原当时视野。',
    'Позиции показаны раз в секунду. Действия взяты из журнала. Обзор неизвестен.',
    'Posiciones cada segundo y tiempos de acción del registro. Se desconoce la visión.'],
  noClip: ['The scene is unavailable. You can still read the study.',
    '这段站位记录暂时打不开，仍可查看对线与出装。',
    'Этот момент недоступен. Можно посмотреть линию и предметы.',
    'Esta jugada no está disponible. Aún puedes consultar la línea y los objetos.'],
  intent: ['Watch who comes into range. What changes in the next few seconds?',
    '先看谁在靠近。用完装备，接下来几秒谁能跟上？',
    'Кто подходит ближе? Что изменится за следующие несколько секунд?',
    'Mira quién se acerca. ¿Qué cambia en los segundos siguientes?'],
  beforeItem: ['Damage taken','承伤','Получено урона','Daño recibido'],
  targetLog: ['A target was recorded. The effect is unconfirmed.','记录的是使用目标，效果需另行核对。','Указана цель применения. Эффект не подтверждён.','Se registró el objetivo. El efecto no está confirmado.'],
  extra: ['Another play in this match','本场另一条操作记录','Другой момент из матча','Otra acción de la partida'],
  explain: ['Coach’s take','教练怎么看','Комментарий тренера','Opinión del entrenador'],
  carried: ['Items seen','当时持有','Предметы','Objetos en ese momento'],
  search: ['Find a hero','搜索英雄','Найти героя','Busca un héroe'],
  close: ['Close','关闭','Закрыть','Cerrar'],
  choose: ['Switch hero','换英雄','Сменить героя','Cambiar héroe'],
  empty: ['No hero found','没有找到这位英雄','Герой не найден','No se encontró el héroe'],
  matches: ['Matches','对局','Матчи','Partidas'],
  heroes: ['Heroes','英雄','Герои','Héroes'],
  records: ['Hero records','英雄记录','Записи героев','Registros de héroes'],
  deep: ['Featured matches','三场深读','Подробные разборы','Partidas destacadas'],
  browse: ['All matches','全部对局','Все матчи','Todas las partidas'],
  all: ['All opponents','所有对线对手','Все противники на линии','Todos los rivales en línea'],
  lane: ['Laning','对线','Линия','Línea'],
  mid: ['Mid game','中期运营','После линии','Juego medio'],
  order: ['Items & skills','出装与加点','Предметы и умения','Objetos y habilidades'],
  play: ['Key play','关键操作','Ключевой момент','Jugada clave'],
  example: ['Compare lanes','对比两局','Сравнить линии','Comparar líneas'],
  sumTen: ['Total to 10:00','累计至 10:00','Всего до 10:00','Total hasta 10:00'],
  minute: ['Minute by minute','每分钟收入差','По минутам','Minuto a minuto'],
  difference: ['Each bar shows that minute’s income gap between the two lane groups across the map. Passive gold is excluded.',
    '柱形表示这一分钟两组英雄在全图的收入差，正数表示己方多赚。不含自然增长。',
    'Столбцы показывают разницу доходов групп за минуту по всей карте, без пассивного золота.',
    'Cada barra compara los ingresos de ambos grupos en todo el mapa durante ese minuto, sin el oro pasivo.'],
  question: ['What would you do?','换你怎么打','Как бы вы сыграли?','¿Qué harías tú?'],
  uncertain: ['The lane group could not be confirmed.','无法确认稳定的对线组合。','Состав линии не подтверждён.','No se pudo confirmar el grupo de línea.'],
  missing: ['This match is not in this edition.','这一版没有收录该场比赛。','Матча нет в этой подборке.','Esta edición no incluye la partida.'],
  team: ['Lineups','双方阵容','Составы','Alineaciones'],
  map: ['Positions were not recorded for this action.','这次操作没有可核对的站位记录。','Для этого действия нет данных о позициях.','No hay posiciones registradas para esta jugada.'],
  original: ['Original notes in Chinese','中文手记','Исходные заметки на китайском','Notas originales en chino'],
  through: ['Progress by stage','各阶段发育','Развитие по этапам','Progreso por fase'],
  lh: ['Last hits','正补','Добито','Últimos golpes'],
  pick: ['Choose a match','选择对局','Выбрать матч','Selecciona una partida'],
  own: ['Selected','当前对局','Выбрано','Seleccionada'],
  other: ['Comparison','参考对局','Для сравнения','Comparación'],
  loading: ['Loading matches…','正在读取对局…','Загружаем матчи…','Cargando partidas…'],
  failed: ['Hero study unavailable.','暂时无法读取这位英雄的资料。','Разбор героя недоступен.','El estudio del héroe no está disponible.'],
  retry: ['Try again','重试','Повторить','Reintentar'],
  first: ['First seen in inventory. Order and slots may differ.','按首次持有时间排序，购买时间和实际格子可能不同。','Первое появление в инвентаре. Время покупки и ячейка могут отличаться.','Primera aparición en el inventario. La compra y la ranura pueden ser distintas.'],
  source: ['High-ranked public and pro replays. Positions are inferred. Examples reflect these matches only.',
    '样本来自高分天梯和职业比赛。位置根据录像推断，胜负只代表这场比赛。',
    'Рейтинговые и профессиональные реплеи. Роли определены по записям. Выводы относятся к этим матчам.',
    'Repeticiones de alto rango y profesionales. Posiciones estimadas. Los resultados se refieren a estas partidas.'],
  ladder: ['Why these matches?','样本怎么选','Как отобраны матчи','Cómo se eligieron'],
  details: ['We prioritize leaderboard players, then Immortal players. A match can appear under several heroes. A short sample is not a build recommendation.',
    '天梯优先选取当时上榜的玩家，其次是冠绝一世。职业比赛单独标注。同一场可以研究多位英雄。对照时先看同位置、同路对手，再看出装。',
    'В приоритете игроки из таблицы лидеров, затем ранг «Титан». Один матч может встречаться у нескольких героев. Сравнивайте роли и соперников.',
    'Primero se eligen jugadores de la clasificación y después del rango Inmortal. Una partida puede aparecer en varios héroes. Compara primero el rol y los rivales.'],
} as const;
export const words = (lang:Lang) => (key:keyof typeof headings) => headings[key][{en:0,zh:1,ru:2,es:3}[lang]];
