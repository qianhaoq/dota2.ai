import { EarlyRecall } from './Encounters';
import { battlesFor, encounters, type Boss, type Room } from './combat';
import { RoomRecall } from './Rooms';
import { BattleView, type LiveBattle } from './BattleView';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeMatchId } from '../../packages/review-engine/src/parseMatchId.js';
import { choicesFor, finalStage, heroDrillsFor, heroFor, labels, rollFor, stages, tactics, timeOf, type Move } from './guide';
import { AgentApiError } from '../agent/api';
import { HeroCoachStage } from '../coach/HeroCoachStage';
import { useLang } from '../coach/ui';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { Conversation } from './Conversation';
import { Recall } from './BossPractice';
import { GuideIcon, Icon, Portrait, SourceLink, T, words } from './ui';
import {
  createMidwayUploadUrl,
  getMidwayTrace,
  getRun,
  prepareMidwayTrace,
  prepareMidwayUploaded,
  requestParse,
  type Hero,
  type MidwayMatch,
  type MidwayTraceData,
  type MidwayTraceResponse,
  type Player,
  type Stage,
} from './api';
import { SouvenirNote, playIt } from './Souvenir';

const PARSE_STAGES = ['queued', 'locating', 'downloading', 'extracting', 'building', 'storing'] as const;

const C = {
  verifiedNote: words('The replay confirms the difficulty. The scoreboard and event log cannot establish positioning.', '难度来自已核对的录像。记分板和事件日志无法还原当时的站位。', 'Сложность подтверждена по повтору. Таблица и журнал событий не показывают позицию.', 'La dificultad se verificó en la repetición. El marcador y el registro no establecen tu posición.'),
  otherBoss: words('The replay shows @. The tactics below follow your selection.', '本局录像中是 @。下方按你选的首领讲打法。', 'В повторе указан другой босс — @. Ниже тактика для выбранного тобой босса.', 'En la repetición aparece @. Los consejos corresponden al jefe elegido.'),
  targets: words('Public logs can miss damage. Totals cannot establish successful rescues or item returns.', '公开日志可能漏记伤害。伤害合计不能证明救回了几人或找回了几件装备。', 'Урон может быть записан не полностью. Его сумма не показывает число спасений и возвращённых предметов.', 'Puede faltar daño en el registro público. El total no indica cuántos aliados u objetos se recuperaron.'),
  mismatch: words('This record does not confirm the listed hero and win. Try another example.', '对局记录未能证实这位英雄通关，请换一个案例。', 'Запись не подтверждает героя и победу. Выбери другой пример.', 'El registro no confirma el héroe y la victoria. Prueba otro ejemplo.'),
  import: words('Import a Midway match', '导入迷乱奇境对局录像', 'Загрузить матч', 'Importar partida'),
  importLead: words('Paste a match ID or link to inspect deaths, unused defensive saves, boss-contact sockets & 4-hero squad audit.', '粘贴比赛 ID 或链接，自动核验阵亡前未按保命装、首领开战镶嵌与 4 人全队审计。', 'Вставь ID или ссылку: разберём смерти, неиспользованные сейвы, гнёзда на боссах и вклад всей команды.', 'Pega un ID o enlace para auditar muertes, defensas sin usar, engarces ante jefes y el aporte del equipo.'),
  paste: words('Match ID or match link', '比赛 ID 或对局链接', 'ID или ссылка на матч', 'ID o enlace de partida'),
  load: words('Load match', '开始复盘', 'Загрузить', 'Cargar'),
  demosTitle: words('Or open a real replay example in 1 click', '或一键体验真实录像复盘示例', 'Или открой готовый пример в 1 клик', 'O abre un ejemplo real en 1 clic'),
  demoClearTitle: words('Verified N5 .dem clear', 'N5 通关完整 .dem 示例', 'Победа N5 (.dem)', 'Victoria N5 (.dem)'),
  demoClearSub: words('Sniper · 45:15 · Boss sockets & 4-hero audit', '狙击手 · 45:15 · 含开战镶嵌、阵亡保命装与 4 人审计', 'Sniper · 45:15 · Гнёзда, смерти и аудит 4 игроков', 'Sniper · 45:15 · Engarces, muertes y equipo'),
  demoLossTitle: words('Public defeat review', '公开战败复盘示例', 'Разбор поражения', 'Análisis de derrota'),
  demoLossSub: words('Sniper · 35:17 · Scoreboard & boss log', '狙击手 · 35:17 · 记分板与木偶王日志', 'Sniper · 35:17 · Таблица и журнал босса', 'Sniper · 35:17 · Marcador y registro'),
  invalid: words('Enter a valid Dota match ID or link.', '请填有效的 Dota 比赛 ID 或链接。', 'Введи верный ID матча или ссылку.', 'Escribe un ID o enlace de Dota válido.'),
  other: words('Could not confirm a Midway of Madness run. Check the ID or describe the run below.', '未能确认是迷乱奇境对局。请核对 ID，或展开下方手动复盘。', 'Не удалось подтвердить режим «Балаган безумия». Проверь ID или опиши забег ниже.', 'No se pudo confirmar una partida del Circo de la Locura. Comprueba el ID o descríbela abajo.'),
  unavailable: words('Match unavailable. Retry or describe what happened below.', '暂时读不到这局，可以重试或展开下方手动自述。', 'Матч недоступен. Повтори попытку или опиши забег ниже.', 'Partida no disponible. Vuelve a intentarlo o descríbela abajo.'),
  remove: words('Change match', '换一场对局', 'Другой матч', 'Cambiar partida'),
  pick: words('Which hero did you play?', '选择你在本局的英雄', 'За кого ты играл?', '¿Con qué héroe jugaste?'),
  parse: words('Request OpenDota parse', '申请 OpenDota 解析', 'Запросить разбор OpenDota', 'Solicitar análisis OpenDota'),
  pending: words('Parsing requested. Check back in a few minutes.', '已申请解析，请稍后刷新对局。', 'Запрос отправлен. Проверь через несколько минут.', 'Solicitud enviada. Vuelve a consultar en unos minutos.'),
  refresh: words('Reload match', '刷新对局', 'Обновить матч', 'Actualizar partida'),
  loading: words('Reading the public match record…', '正在读取公开对局记录…', 'Загружаю матч…', 'Consultando el registro público…'),
  base: words('Only the scoreboard is available. Boss damage and event times require parsed data.', '目前只有记分板。首领伤害和事件时间需要录像解析数据。', 'Есть только таблица матча. Для урона по боссам и времени событий нужен разбор реплея.', 'Solo hay marcador. El daño y los tiempos de jefes requieren datos procesados.'),
  parsed: words('Match parsed · logs vary by hero', '本场已解析 · 各英雄记录可能不完整', 'Матч разобран · записи героев могут быть неполными', 'Partida procesada · los registros varían por héroe'),
  caveat: words('Difficulty and positioning are unknown. Boss kills are individual log events. The scoreboard counts deaths separately.', '公开记录无法确认难度和走位。首领击杀时间来自单独的事件日志，死亡总数取记分板。', 'Сложность и позиции неизвестны. Время смертей от босса берём из журнала, общий счёт смертей из таблицы.', 'Se desconocen la dificultad y la posición. Las muertes ante jefes provienen del registro de eventos y el total del marcador.'),
  select: words('Select your hero above to inspect items, deaths, and start AI review.', '先点选上方你玩的英雄，立即查看出装、阵亡审计并开启 AI 复盘。', 'Выбери своего героя выше, чтобы увидеть предметы, смерти и ИИ-разбор.', 'Elige tu héroe arriba para ver objetos, muertes y análisis IA.'),
  bosses: words('Boss combat log', '首领战记录', 'Журнал боёв с боссами', 'Registro de jefes'),
  noLog: words('OpenDota boss log unavailable for this hero.', '公开接口未记录该英雄首领战日志。', 'В открытом логе нет записей боёв с боссами.', 'Sin registro público de jefes para este héroe.'),
  play: words('How to use these souvenirs', '本局纪念品打法', 'Как играть с этими сувенирами', 'Cómo usar estos recuerdos'),
  compare: words('Compare in the guide', '带入攻略对比', 'Сравнить в гайде', 'Comparar en la guía'),
  stageGuide: words('Tactics', '关卡打法', 'Тактика', 'Táctica'),
  check: words('Look up souvenirs', '补查纪念品', 'Найти сувениры', 'Consultar recuerdos'),
  optIn: words('Optional · Midway Stats', '可选 · Midway Stats', 'По желанию · Midway Stats', 'Opcional · Midway Stats'),
  noSouvenirs: words('No matching souvenir record. Add them to your notes.', '没有匹配的纪念品记录，可在自述中补充。', 'Нет записи сувениров. Укажи их в заметках.', 'No se encontraron recuerdos. Añádelos en las notas.'),
  manual: words('No match ID? Describe your run manually', '没有比赛 ID？展开手动描述复盘', 'Нет ID матча? Опиши забег вручную', '¿Sin ID? Describe tu partida manualmente'),
  add: words('Boss snapshots & stage recall', '开战装备快照与关卡核对', 'Снимки на боссах и этап', 'Equipo en jefes y etapa'),
  note: words('Optional notes', '补充自述（可选）', 'Заметки (необязательно)', 'Notas (opcional)'),
  notes: words('Souvenirs, upgrades, or what killed you…', '补充拿了什么纪念品/强化，或哪一波突然暴毙…', 'Сувениры, усиления или момент поражения…', 'Recuerdos, mejoras o qué te mató…'),
  help: words('Choose a stage or add notes to review without a match ID.', '选一个卡关阶段或填写自述即可开始复盘。', 'Выбери этап или добавь заметки для разбора.', 'Elige una etapa o añade notas para analizar.'),
  demTitle: words('Unlock full .dem replay audit', '解锁完整 .dem 录像深度审计', 'Полный разбор .dem реплея', 'Desbloquea auditoría .dem'),
  demDesc: words('Extracts verified N5 difficulty, every death with off-CD unused saves, boss-contact sockets, and 4-hero damage share.', '自动提取已核实难度、每次阵亡未交保命装、首领开战全装备孔位与 4 人全队伤害占比。', 'Извлекает сложность, смерти с неиспользованными сейвами, гнёзда на боссах и вклад всей команды.', 'Extrae dificultad verificada, muertes con defensas sin usar, engarces en jefes y aporte del equipo.'),
  demParse: words('Parse .dem replay', '一键解析 .dem 录像', 'Разобрать .dem реплей', 'Analizar replay .dem'),
  demUpload: words('Upload local .dem', '上传本地 .dem', 'Загрузить .dem', 'Subir .dem local'),
  demRunning: words('Parsing .dem replay…', '正在解析 .dem 录像…', 'Разбираю .dem реплей…', 'Analizando replay .dem…'),
  demReady: words('Live .dem replay parsed · contact sockets & death audit unlocked', '已完成本场 .dem 录像解析 · 已解锁开战镶嵌与死亡保命装审计', 'Реплей .dem разобран · доступны гнёзда и аудит смертей', 'Replay .dem analizado · engarces y auditoría de muertes listos'),
  demDeathAudit: words('Death & ready-save audit', '录像死亡与保命装冷却审计', 'Аудит смертей и готовых сейвов', 'Auditoría de muertes y defensas'),
  demReadySaves: words('Off CD before death', '阵亡前未交保命装', 'Готовы до смерти', 'Listos antes de morir'),
  demUnusedShort: words('unused saves', '次未交保命', 'неисп. сейвов', 'sin usar'),
  demShowAll: words('Show all deaths', '展开全部阵亡', 'Показать все смерти', 'Ver todas las muertes'),
  demCollapse: words('Show fewer', '收起部分阵亡', 'Свернуть', 'Mostrar menos'),
  demNoDeaths: words('Zero hero deaths recorded in this replay.', '本场录像中零阵亡！', 'Ноль смертей в этом повторе.', 'Cero muertes registradas en este replay.'),
  demRelics: words('Replay souvenirs', '录像归属纪念品', 'Сувениры из повтора', 'Recuerdos del replay'),
  demFailed: words('Could not parse this .dem replay right now. You can upload a local .dem file or continue with scoreboard/notes.', '暂时无法自动解析该 .dem 录像，可上传本地 .dem 文件或继续基于记分板/自述复盘。', 'Не удалось разобрать .dem автоматически. Загрузи локальный .dem или продолжай по таблице и заметкам.', 'No se pudo analizar este .dem automáticamente. Puedes subir tu .dem local o seguir con el marcador y notas.'),
  demExpired: words('Valve no longer hosts this replay (typically expired after 14 days). Upload your local .dem file or continue with scoreboard/notes.', 'Valve 已不再保留该录像（通常超过 14 天过期），可上传本地 .dem 文件或继续基于记分板/自述复盘。', 'Valve больше не хранит этот повтор (обычно истекает через 14 дней). Загрузи локальный .dem или продолжай по таблице и заметкам.', 'Valve ya no aloja este replay (suele caducar tras 14 días). Sube tu .dem local o sigue con el marcador y notas.'),
  demRetryWait: words('Replay address not ready yet (a newly finished match may still be uploading). Try again in @s, or upload your local .dem file.', '暂未获取到录像地址（刚结束的对局可能仍在上传），请约 @ 秒后重试，或直接上传本地 .dem 文件。', 'Адрес повтора ещё не готов (свежий матч может загружаться). Повтори через @ сек. или загрузи локальный .dem.', 'La dirección del replay aún no está lista (puede seguir subiéndose). Reintenta en @s o sube tu .dem local.'),
  demDeepReview: words('AI deep review this replay', 'AI 深度复盘本场录像', 'Глубокий ИИ-разбор реплея', 'Revisión IA de este replay'),
  demDeepReviewQ: words('Give a complete live .dem replay review: check verified difficulty, every death and ready-unused defensive save, boss-contact sockets and eldritch penalties, and the 4-hero squad audit. Then tell me the top 3 concrete adjustments for my next N5 run.', '请基于本场已解析的 .dem 录像做完整深度复盘：先一句话点明核心死因/瓶颈，再核对阵亡与未按保命装、开战镶嵌与惩罚词条、以及 4 人全队差距，最后用 3 条极简清单给出下局最优先改法。', 'Сделай полный разбор по разобранному .dem реплею: главная причина проблем, все смерти с готовыми сейвами, гнёзда и штрафы на боссах, аудит 4 игроков и 3 главных вывода на следующий забег.', 'Haz un análisis profundo del replay .dem: causa principal, muertes con defensas sin usar, engarces y penalizaciones en jefes, auditoría de los 4 jugadores y 3 ajustes prioritarios.'),
  teamAudit: words('4-hero squad audit', '4 人全队录像审计', 'Аудит всех 4 героев', 'Auditoría de los 4 héroes'),
  teamBossDmg: words('Boss DMG', '首领直伤', 'Урон по боссам', 'Daño a jefes'),
  teamSaves: words('Saves & Penalties', '保命装 / 惩罚词条', 'Сейвы / штрафы', 'Defensas / penaliz.'),
  teamEmptySock: words('empty sockets', '个空孔', 'пуст. гнёзд', 'huecos vacíos'),
  teamPenalties: words('penalties', '项惩罚', 'штраф.', 'penaliz.'),
  stageQueued: words('Queued', '排队', 'В очереди', 'Cola'),
  stageLocating: words('Locating', '定位录像', 'Поиск', 'Buscando'),
  stageDownloading: words('Downloading', '下载 .dem', 'Загрузка', 'Descargando'),
  stageExtracting: words('Extracting', '提取时间轴', 'Разбор', 'Extrayendo'),
  stageBuilding: words('Building', '构建审计', 'Сборка', 'Compilando'),
  stageStoring: words('Saving', '保存完成', 'Сохранение', 'Guardando'),
  coachParsing: words('Extracting every death, ready defensive save, and boss-contact socket from the Valve .dem replay…', '正在从 Valve .dem 录像提取每次阵亡、未交保命装与开战孔位…', 'Извлекаю из .dem реплея все смерти, готовые сейвы и гнёзда на боссах…', 'Extrayendo del replay .dem cada muerte, defensa sin usar y engarces ante jefes…'),
  coachUnusedSaves: words('@ had # deaths with a defensive save off cooldown. Click Deep Review below to walk through each lethal window.', '@ 本场有 # 次阵亡前保命装已转好却未按，点下方一键深度复盘，我逐波带你改。', 'У @ было # смертей с готовым сейвом. Нажми глубокий разбор ниже — разберём каждый момент.', '@ murió # veces con una defensa lista sin usar. Pulsa el análisis profundo abajo para corregir cada momento.'),
  coachCleanTrace: words('Live .dem replay verified for @. Pick a diagnostic action below or ask any boss/item question directly.', '已完成 @ 的 .dem 录像深度核验。直接点下方快捷诊断，或告诉我你想细查哪一波。', 'Реплей .dem для @ проверен. Выбери быстрый разбор ниже или задай вопрос напрямую.', 'Replay .dem verificado para @. Elige un diagnóstico rápido abajo o pregúntame directamente.'),
  coachScoreboard: words('@ finished in #@. Parse the .dem replay on the left for death & socket audit, or pick a quick review below.', '@ 本场用时 #@。点左侧一键解析 .dem 解锁保命装与 4 人审计，或直接点下方快捷筹码复盘。', '@ завершил забег за #@. Разбери .dem слева для аудита сейвов или выбери быстрый разбор ниже.', '@ terminó en #@. Analiza el .dem a la izquierda para auditar defensas o elige un diagnóstico abajo.'),
  coachScoreboardReady: words('@ finished in #@. Pick a diagnostic chip below or ask about any boss fight, item swap, or timing.', '@ 本场用时 #@。直接点下方快捷诊断，或问我任意一波首领战、出装和细节改法。', '@ завершил забег за #@. Выбери быстрый разбор ниже или спроси о любом бое, предмете и тайминге.', '@ terminó en #@. Elige un diagnóstico rápido abajo o pregúntame por cualquier jefe u objeto.'),
  coachDeathsPart: words(' (# deaths)', '（阵亡 # 次）', ' (смертей: #)', ' (# muertes)'),
  coachManual: words('Tell me what stage or boss stopped @ — I will map out the exact save item, socket plan, and positioning fix.', '告诉我 @ 卡在哪一关或哪一招，我直接给出保命装、词条孔位和站位改法。', 'Скажи, на каком этапе остановился @ — дам точную сборку, сейв и позиционирование.', 'Dime en qué etapa se frenó @ y te daré el objeto defensivo, engarces y posición exactos.'),
  coachFallback: words('Auto .dem parse is unavailable right now — upload your local .dem on the left or start a scoreboard review for @ immediately.', '自动 .dem 解析暂未就绪——可以在左侧上传本地 .dem，或者直接点下方筹码先为 @ 做记分板复盘。', 'Авторазбор .dem пока недоступен — загрузи локальный .dem слева или сразу начни разбор @ по таблице.', 'El análisis automático .dem no está listo ahora — sube tu .dem local a la izquierda o empieza ya el análisis de @ con el marcador.'),
  contextStrip: words('Optional match context (difficulty, stage, notes)', '补充本局上下文（难度 / 关卡 / 自述，可选）', 'Контекст матча (сложность, этап, заметки)', 'Contexto opcional (dificultad, etapa, notas)'),
};

function localizeStage(stage: string | null, L: (w: ReturnType<typeof words>) => string): string | null {
  if (!stage) return null;
  if (stage === 'queued') return L(C.stageQueued);
  if (stage === 'locating') return L(C.stageLocating);
  if (stage === 'downloading') return L(C.stageDownloading);
  if (stage === 'extracting') return L(C.stageExtracting);
  if (stage === 'building') return L(C.stageBuilding);
  if (stage === 'storing') return L(C.stageStoring);
  return stage;
}

function describeParseFailure(
  reason: string | null | undefined,
  retryInSec: number | null | undefined,
  L: (w: ReturnType<typeof words>) => string,
): string {
  if (reason === 'replay_gone') return L(C.demExpired);
  if (reason === 'no_replay_url' && typeof retryInSec === 'number' && Number.isFinite(retryInSec) && retryInSec > 0) {
    return L(C.demRetryWait).replace('@', String(Math.ceil(retryInSec)));
  }
  return L(C.demFailed);
}

function PlayerSnapshot({
  player,
  parsed,
  liveTrace,
  onCompare,
}: {
  player: Player;
  parsed: boolean | null;
  liveTrace: MidwayTraceData | null;
  onCompare: (keys: string[]) => void;
}) {
  const { L, lang } = useLang();
  const roll = rollFor(player.hero, player.souvenirs?.map(item => item.key));
  const suggestions = choicesFor(player.hero, lang).filter(o => roll.includes(o.key));
  const num = (n: number | null) => n == null ? L(labels.unknown) : n.toLocaleString(lang);

  const traceHeroRow = liveTrace?.team_audit?.heroes?.find((h) => h.hero === player.hero) ?? null;
  const hasCompleteTraceDmg = traceHeroRow?.total_boss_damage_dealt != null;
  const hasObservedTraceDmg = !hasCompleteTraceDmg && traceHeroRow?.observed_boss_damage_dealt != null;
  const odFights = player.fights ?? [];
  const odKnownFights = odFights.filter((f) => typeof f.dealt === 'number');
  const odMissingFights = odFights.length - odKnownFights.length;
  const odKnownDmg = odKnownFights.length > 0 ? odKnownFights.reduce((acc, f) => acc + (f.dealt as number), 0) : null;
  const bossDmgDisplay = hasCompleteTraceDmg
    ? traceHeroRow!.total_boss_damage_dealt!.toLocaleString(lang)
    : hasObservedTraceDmg
      ? `${traceHeroRow!.observed_boss_damage_dealt!.toLocaleString(lang)}+`
      : odKnownDmg != null
        ? (odMissingFights > 0 ? `${odKnownDmg.toLocaleString(lang)}+` : odKnownDmg.toLocaleString(lang))
        : L(labels.unknown);
  const bossDmgSub = hasCompleteTraceDmg && traceHeroRow?.boss_damage_share_pct != null
    ? `${traceHeroRow.boss_damage_share_pct}%`
    : hasObservedTraceDmg && traceHeroRow?.boss_damage_fights_observed != null && traceHeroRow?.boss_fights_total
      ? `${traceHeroRow.boss_damage_fights_observed}/${traceHeroRow.boss_fights_total}`
      : !hasCompleteTraceDmg && !hasObservedTraceDmg && odKnownDmg != null && odMissingFights > 0
        ? `${odKnownFights.length}/${odFights.length}`
        : null;
  const unusedSaves = liveTrace?.deaths?.deaths_with_ready_unused_save ?? null;
  const displayDeaths = liveTrace?.deaths?.total_deaths ?? player.deaths;

  const row = (name: string, values?: string[] | null) => values?.length ? (
    <div className="mw-log-row"><dt>{name}</dt><dd>{values.join(' → ')}</dd></div>
  ) : null;

  return (
    <div className="mw-player-log">
      {/* 4 Crisp KPI Tiles */}
      <div className="mw-rev-kpis">
        <div className="mw-kpi-tile">
          <span>{L(labels.level)}</span>
          <b>{num(player.level)}</b>
        </div>
        <div className="mw-kpi-tile" data-alert={unusedSaves != null && unusedSaves > 0 ? '1' : '0'}>
          <span>{L(labels.deaths)}</span>
          <b>{num(displayDeaths)}</b>
          {unusedSaves != null && unusedSaves > 0 && (
            <small className="mw-kpi-alert">{unusedSaves} {L(C.demUnusedShort)}</small>
          )}
        </div>
        <div className="mw-kpi-tile">
          <span>{L(labels.spent)}</span>
          <b>{num(player.spent)}</b>
        </div>
        <div className="mw-kpi-tile">
          <span>{L(C.teamBossDmg)}</span>
          <b>{bossDmgDisplay}</b>
          {bossDmgSub && <small>{bossDmgSub}</small>}
        </div>
      </div>

      {/* Visual 6-Slot Final Items Icon Strip */}
      {player.items && player.items.length > 0 && (
        <div className="mw-rev-items" aria-label={L(labels.inventory)}>
          <span className="mw-strip-label">{L(labels.inventory)}</span>
          <div className="mw-rev-item-row">
            {player.items.map((name, idx) => {
              const key = player.itemKeys?.[idx];
              return (
                <span key={`${name}-${idx}`} className="mw-rev-item-chip" title={name}>
                  {key && <GuideIcon id={'i-' + key} />}
                  <span>{name}</span>
                </span>
              );
            })}
          </div>
        </div>
      )}

      {(player.souvenirs || player.purchases) && (
        <dl className="mw-rev-meta-dl">
          {row('Midway Stats · ' + L(labels.souvenirs), player.souvenirs?.map(s => timeOf(s.time) + ' ' + s.name))}
          {row(L(labels.purchases), player.purchases?.map(s => timeOf(s.time) + ' ' + s.name))}
        </dl>
      )}

      {!!suggestions.length && (
        <details className="mw-loadout">
          <summary>{L(C.play)} · {suggestions.length}<Icon name="down" size={15} /></summary>
          {suggestions.map(({ key, name, detail }) => (
            <div className="mw-ref" key={key}>
              <strong>{name}</strong>
              <SouvenirNote id={key}><p><span className="mw-tag">{L(playIt)}</span>{detail}</p></SouvenirNote>
            </div>
          ))}
          <button type="button" className="mw-text" onClick={() => onCompare(roll)}>{L(C.compare)} <Icon name="next" size={15} /></button>
        </details>
      )}

      {player.skills && (
        <details className="mw-rev-fold">
          <summary>{L(labels.skills)}<Icon name="down" size={15} /></summary>
          <p>{player.skills.map(v => v ?? '?').join(' → ')}</p>
        </details>
      )}

      {player.fights ? (
        <table className="mw-rev-fights">
          <caption>{L(C.bosses)}</caption>
          <thead>
            <tr>
              <th scope="col">{L(T.stage)}</th>
              <th scope="col">{L(labels.dealt)}</th>
              <th scope="col">{L(labels.taken)}</th>
              <th scope="col">{L(labels.lastHits)}</th>
            </tr>
          </thead>
          <tbody>
            {player.fights.map(fight => (
              <tr key={fight.boss}>
                <th scope="row">{fight.boss}</th>
                <td>{num(fight.dealt)}</td>
                <td>{num(fight.taken)}</td>
                <td>{fight.deaths?.map(timeOf).join(' · ') ?? L(labels.unknown)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : parsed && !liveTrace && <p className="mw-note">{L(C.noLog)}</p>}

      {(player.boxDamage != null || player.clownDamage != null) && (
        <div className="mw-targets">
          <dl>
            {row(L(labels.boxDamage), [num(player.boxDamage ?? null)])}
            {row(L(labels.clownDamage), [num(player.clownDamage ?? null)])}
          </dl>
          <p className="mw-note">{L(C.targets)}</p>
        </div>
      )}
    </div>
  );
}

function ParseAction({ id, reload }: { id: string; reload: () => void }) {
  const { L, lang } = useLang();
  const [status, setStatus] = useState('');
  const controller = useRef<AbortController | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const dsh = useDota2AiRuntime().surface === 'dsh';
  useEffect(() => () => { controller.current?.abort(); window.clearTimeout(timer.current); }, []);
  const parse = async () => {
    const ac = new AbortController();
    controller.current = ac;
    setStatus('loading');
    try {
      const result = await requestParse(id, lang, ac.signal);
      if (ac.signal.aborted) return;
      if (result.status === 'parsed') { setStatus(''); reload(); return; }
      const pending = ['pending', 'requested'].includes(result.status);
      setStatus(pending ? 'pending' : result.status === 'throttled' ? 'limited' : 'failed');
      if (pending) {
        timer.current = window.setTimeout(() => {
          setStatus('');
          reload();
        }, Math.max(60, result.retryAfterSec ?? 120) * 1000);
      }
    } catch (e) {
      if (!ac.signal.aborted) setStatus(e instanceof AgentApiError && e.status === 429 ? 'limited' : 'failed');
    }
  };
  return (
    <div className="mw-parse">
      <p className="mw-note">{L(C.base)}</p>
      {!dsh && (
        <div className="mw-actions">
          <button type="button" className="mw-text" onClick={parse} disabled={['loading', 'pending'].includes(status)}>{L(C.parse)}</button>
          <button type="button" className="mw-text" onClick={reload} disabled={status === 'loading'}>{L(C.refresh)}</button>
        </div>
      )}
      {status && <p role="status" className="mw-note">{L(status === 'pending' ? C.pending : status === 'limited' ? T.limited : status === 'loading' ? T.loading : T.failed)}</p>}
    </div>
  );
}

function LiveReplayBar({
  id,
  heroKey,
  traceState,
  onRefresh,
  onDeepReview,
}: {
  id: string;
  heroKey: string;
  traceState: MidwayTraceResponse | null;
  onRefresh: () => Promise<boolean>;
  onDeepReview?: () => void;
}) {
  const { L, lang } = useLang();
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [pollTick, setPollTick] = useState(0);
  const pollFails = useRef(0);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const pollRef = useRef<number | undefined>(undefined);

  useEffect(() => () => { window.clearTimeout(pollRef.current); }, []);
  useEffect(() => { setStatusMsg(''); }, [id]);

  useEffect(() => {
    if (traceState?.status !== 'running') {
      pollFails.current = 0;
      return;
    }
    if (pollFails.current >= 10) return;
    let active = true;
    pollRef.current = window.setTimeout(() => {
      void onRefresh().then((ok) => {
        if (!active) return;
        if (ok) {
          pollFails.current = 0;
          setStatusMsg('');
        } else {
          pollFails.current += 1;
          if (pollFails.current >= 2) setStatusMsg(L(C.demFailed));
        }
        setPollTick((n) => n + 1);
      });
    }, 3000);
    return () => {
      active = false;
      window.clearTimeout(pollRef.current);
    };
  }, [traceState?.status, traceState?.stage, pollTick, onRefresh, L]);

  if (!traceState) return null;
  if (traceState.status === 'ready' && traceState.trace) {
    return (
      <div className="mw-dem-ready-bar">
        <p className="mw-tag mw-dem-ready">{L(C.demReady)}</p>
        {onDeepReview && (
          <button type="button" className="mw-primary mw-dem-cta" onClick={onDeepReview}>
            <Icon name="review" size={15} />{L(C.demDeepReview)}
          </button>
        )}
      </div>
    );
  }
  if (!traceState.can_parse && !traceState.can_upload_dem) return null;

  const startParse = async () => {
    setBusy(true);
    setStatusMsg('');
    try {
      const ac = new AbortController();
      const res = await prepareMidwayTrace(id, lang, ac.signal);
      if (res.status === 'ready' || res.status === 'running') {
        await onRefresh();
      } else {
        setStatusMsg(describeParseFailure(res.reason, res.retry_in_sec, L));
        void onRefresh();
      }
    } catch {
      setStatusMsg(L(C.demFailed));
    } finally {
      setBusy(false);
    }
  };

  const uploadFile = async (file: File) => {
    setBusy(true);
    setStatusMsg('');
    try {
      const ac = new AbortController();
      const signed = await createMidwayUploadUrl(id, file.size, lang, ac.signal);
      if (signed.status === 'already_parsed') { onRefresh(); return; }
      if (signed.status !== 'ok' || !signed.upload_url || !signed.upload_key) {
        setStatusMsg(L(C.demFailed));
        return;
      }
      const putRes = await fetch(signed.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
      });
      if (!putRes.ok) {
        setStatusMsg(L(C.demFailed));
        return;
      }
      const parsed = await prepareMidwayUploaded(id, signed.upload_key, lang, ac.signal);
      if (parsed.status === 'ready' || parsed.status === 'running') {
        onRefresh();
      } else {
        setStatusMsg(L(C.demFailed));
      }
    } catch {
      setStatusMsg(L(C.demFailed));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const running = busy || traceState.status === 'running';
  const activeStageIdx = traceState.stage ? PARSE_STAGES.indexOf(traceState.stage as typeof PARSE_STAGES[number]) : -1;
  const displayedMsg = statusMsg || (!running && traceState.status === 'failed'
    ? describeParseFailure(traceState.reason, traceState.retry_in_sec, L)
    : '');

  return (
    <div className="mw-dem-bar" data-hero={heroKey}>
      <div className="mw-dem-bar-head">
        <div>
          <strong>{L(C.demTitle)}</strong>
          <p className="mw-note">{L(C.demDesc)}</p>
        </div>
        <div className="mw-actions">
          {traceState.can_parse && (
            <button type="button" className="mw-primary" onClick={startParse} disabled={running}>
              <Icon name="review" size={15} />{running ? L(C.demRunning) : L(C.demParse)}
            </button>
          )}
          {traceState.can_upload_dem && (
            <>
              <input
                ref={fileRef}
                type="file"
                accept=".dem,.bz2,.zst"
                className="cx-sr"
                aria-label={L(C.demUpload)}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void uploadFile(f);
                }}
              />
              <button type="button" className="mw-secondary" onClick={() => fileRef.current?.click()} disabled={running}>
                {L(C.demUpload)}
              </button>
            </>
          )}
        </div>
      </div>

      {running && (
        <ol className="mw-parse-stepper" role="status" aria-label={L(C.demRunning)}>
          {PARSE_STAGES.map((st, idx) => (
            <li
              key={st}
              data-state={activeStageIdx > idx ? 'done' : activeStageIdx === idx ? 'active' : 'pending'}
            >
              <span>{localizeStage(st, L)}</span>
            </li>
          ))}
        </ol>
      )}
      {displayedMsg && <p role="status" className="mw-error">{displayedMsg}</p>}
    </div>
  );
}

function ReplayDeathAudit({ trace }: { trace: MidwayTraceData }) {
  const { L, lang } = useLang();
  const [showAllDeaths, setShowAllDeaths] = useState(false);
  const deaths = trace.deaths;
  if (!deaths && !trace.relics.length && !trace.team_audit?.heroes.length) return null;

  const deathItems = deaths?.items ?? [];
  // Prioritize deaths where a defensive save was off CD so the biggest mistakes surface immediately
  const visibleDeaths = showAllDeaths
    ? deathItems
    : deathItems.length <= 4
      ? deathItems
      : [
          ...deathItems.filter((d) => d.ready_defensive_items && d.ready_defensive_items.length > 0),
          ...deathItems.filter((d) => !(d.ready_defensive_items && d.ready_defensive_items.length > 0)),
        ].slice(0, 4);

  return (
    <div className="mw-dem-audit">
      {/* Replay-attributed souvenirs with icons */}
      {trace.relics.length > 0 && (
        <div className="mw-dem-relics">
          <span className="mw-strip-label">{L(C.demRelics)}</span>
          <div className="mw-dem-relic-row">
            {trace.relics.map((r, i) => (
              <span key={`${r.key}-${i}`} className="mw-relic-chip">
                <GuideIcon id={'s-' + r.key} />
                {r.time != null && <time>{timeOf(r.time)}</time>}
                <b>{r.name}</b>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* OPEN Visual Death & Ready-Save Timeline */}
      {deaths && (
        <section className="mw-audit-card" aria-label={L(C.demDeathAudit)}>
          <header className="mw-audit-head">
            <h4>{L(C.demDeathAudit)}</h4>
            <div className="mw-audit-pills">
              <span className="mw-audit-count">{deaths.total_deaths}</span>
              {deaths.deaths_with_ready_unused_save != null && deaths.deaths_with_ready_unused_save > 0 && (
                <span className="mw-audit-danger">
                  {L(C.demReadySaves)}: {deaths.deaths_with_ready_unused_save}
                </span>
              )}
            </div>
          </header>

          {deathItems.length === 0 ? (
            <p className="mw-note">{L(C.demNoDeaths)}</p>
          ) : (
            <>
              <ul className="mw-death-timeline">
                {visibleDeaths.map((d, idx) => {
                  const hasUnused = Boolean(d.ready_defensive_items && d.ready_defensive_items.length > 0);
                  const hpPct = d.pre_death_hp != null && d.pre_death_max_hp != null && d.pre_death_max_hp > 0
                    ? Math.max(0, Math.min(100, Math.round((d.pre_death_hp / d.pre_death_max_hp) * 100)))
                    : null;
                  return (
                    <li key={`${d.clock}-${idx}`} className="mw-death-card" data-unused={hasUnused ? '1' : '0'}>
                      <time className="mw-death-clock">{d.clock}</time>
                      <div className="mw-death-main">
                        <div className="mw-death-top">
                          <strong>{d.killer_label ?? d.boss_name ?? d.killer ?? L(labels.unknown)}</strong>
                          {(d.fatal_ability_label ?? d.fatal_ability) && (
                            <span className="mw-death-skill">
                              {d.fatal_ability_label ?? d.fatal_ability}
                              {d.lethal_damage != null ? ` (${d.lethal_damage.toLocaleString(lang)}${d.damage_type ? ` · ${d.damage_type}` : ''})` : ''}
                            </span>
                          )}
                        </div>
                        {hpPct != null && d.pre_death_hp != null && d.pre_death_max_hp != null && (
                          <div className="mw-death-hp">
                            <span className="mw-hp-bar" aria-hidden="true"><i style={{ width: `${hpPct}%` }} /></span>
                            <small>HP {Math.round(d.pre_death_hp).toLocaleString(lang)}/{Math.round(d.pre_death_max_hp).toLocaleString(lang)}</small>
                          </div>
                        )}
                        {hasUnused && (
                          <div className="mw-death-unused">
                            <span>{L(C.demReadySaves)}:</span>
                            {d.ready_defensive_items!.map((s) => (
                              <span key={s.key} className="mw-unused-pill">
                                <GuideIcon id={'i-' + s.key} />
                                <b>{s.name}</b>
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {deathItems.length > 4 && (
                <button type="button" className="mw-text" onClick={() => setShowAllDeaths((v) => !v)}>
                  {showAllDeaths ? L(C.demCollapse) : `${L(C.demShowAll)} (${deathItems.length})`}
                </button>
              )}
            </>
          )}
        </section>
      )}

      {/* OPEN Visual 4-Hero Squad Audit */}
      {trace.team_audit && trace.team_audit.heroes.length > 0 && (
        <section className="mw-audit-card mw-team-audit" aria-label={L(C.teamAudit)}>
          <header className="mw-audit-head">
            <h4>{L(C.teamAudit)}</h4>
            <span className="mw-audit-count">{trace.team_audit.heroes.length}</span>
          </header>
          {trace.team_audit.boss_progression.length > 0 && (
            <div className="mw-boss-prog">
              {trace.team_audit.boss_progression.map((bp) => (
                <span key={bp.boss} className="mw-boss-pill" data-killed={bp.killed ? '1' : '0'}>
                  {bp.boss_name}{bp.contact_clock ? ` ${bp.contact_clock}` : ''} {bp.killed ? '✓' : '✕'}
                </span>
              ))}
            </div>
          )}
          <div className="mw-team-cards">
            {trace.team_audit.heroes.map((h) => {
              const heroObj = heroFor(h.hero);
              const sock = h.latest_boss_sockets;
              const knownPenCount = sock?.penalty_count ?? (sock?.observed_penalties?.length ?? null);
              const knownEmpty = sock?.empty_sockets ?? sock?.observed_empty_sockets ?? null;
              const shownUnused = h.deaths_with_ready_unused_save ?? h.observed_deaths_with_ready_unused_save;
              const sharePct = h.boss_damage_share_pct ?? null;
              const dmgText = h.total_boss_damage_dealt != null
                ? `${h.total_boss_damage_dealt.toLocaleString(lang)}${sharePct != null ? ` (${sharePct}%)` : ''}`
                : h.observed_boss_damage_dealt != null
                  ? `${h.observed_boss_damage_dealt.toLocaleString(lang)}${h.boss_damage_fights_observed != null && h.boss_fights_total ? ` (${h.boss_damage_fights_observed}/${h.boss_fights_total})` : '+'}`
                  : L(labels.unknown);
              return (
                <div key={h.hero} className="mw-team-row" data-me={h.hero === trace.hero ? '1' : '0'}>
                  <div className="mw-team-hero-cell">
                    {heroObj && <Portrait hero={heroObj} />}
                    <div>
                      <strong>{h.hero_name}</strong>
                      {h.role && <small>{h.role}</small>}
                    </div>
                  </div>
                  <div className="mw-team-dmg-cell">
                    <div className="mw-team-dmg-top">
                      <span>{L(C.teamBossDmg)}</span>
                      <b>{dmgText}</b>
                    </div>
                    {sharePct != null && (
                      <span className="mw-dmg-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(2, sharePct))}%` }} /></span>
                    )}
                  </div>
                  <div className="mw-team-meta-cell">
                    <span className="mw-team-stat">
                      {L(labels.deaths)}: <b>{h.total_deaths != null ? h.total_deaths : L(labels.unknown)}</b>
                      {shownUnused != null && shownUnused > 0 && (
                        <em className="mw-team-unused"> ({shownUnused}{h.deaths_with_ready_unused_save == null ? '+' : ''} {L(C.demUnusedShort)})</em>
                      )}
                    </span>
                    <div className="mw-team-tags">
                      {h.held_defensive_saves?.map((sv) => <span key={sv} className="mw-mini-tag is-save">{sv}</span>)}
                      {knownPenCount != null && knownPenCount > 0 && (
                        <span className="mw-mini-tag is-pen">{knownPenCount}{sock?.penalty_count == null ? '+' : ''} {L(C.teamPenalties)}</span>
                      )}
                      {knownEmpty != null && knownEmpty > 0 && (
                        <span className="mw-mini-tag is-empty">{knownEmpty}{sock?.empty_sockets == null ? '+' : ''} {L(C.teamEmptySock)}</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

type Props = {
  example: string | null;
  hero: Hero; selected: boolean; active: boolean; matchId: string | null;
  onMatch: (id: string | null) => void; onSelect: (hero: Hero) => void;
  onCompare: (keys: string[]) => void;
};

export function RunReview({ hero, selected, active, matchId, example, onMatch, onSelect, onCompare }: Props) {
  const { L, lang } = useLang();
  const id = normalizeMatchId(matchId);
  const [input, setInput] = useState(matchId ?? '');
  const [record, setRecord] = useState<MidwayMatch | null>(null);
  const [busy, setBusy] = useState(false);
  const [supplement, setSupplement] = useState(false);
  const [error, setError] = useState(matchId && !id ? 'invalid_match' : '');
  const [note, setNote] = useState({ hero: hero.key, text: '' });
  const notes = note.hero === hero.key ? note.text : '';
  const [stage, setStage] = useState<Stage | null>(null);
  const [recall, setRecall] = useState<{ hero: string; move: Move | null } | null>(null);
  const move = finalStage(stage) && recall?.hero === hero.key ? recall.move : null;
  const [wave, setWave] = useState<{ hero: string; room: Room | null } | null>(null);
  const room = wave?.hero === hero.key && stage === 'rooms' ? wave.room : null;
  const [early, setEarly] = useState<{ hero: string; boss: Boss | null; attack: string | null } | null>(null);
  const selectedBoss = early?.hero === hero.key && (stage === 'first' || stage === 'second') ? early : null;
  const [difficulty, setDifficulty] = useState<string | null>(null);
  const [traceState, setTraceState] = useState<MidwayTraceResponse | null>(null);
  const [externalPrompt, setExternalPrompt] = useState<{ id: number; hero: string; text: string } | null>(null);
  const externalPromptSeq = useRef(0);
  const talkRef = useRef<HTMLDivElement | null>(null);
  const controller = useRef<AbortController | null>(null);
  const traceController = useRef<AbortController | null>(null);

  useEffect(() => {
    setExternalPrompt((prev) => (prev && prev.hero === hero.key ? prev : null));
  }, [hero.key, record?.id]);

  const load = useCallback(async (souvenirs = false) => {
    if (!id) return;
    controller.current?.abort();
    const ac = new AbortController();
    controller.current = ac;
    setError('');
    setBusy(true);
    try {
      const match = await getRun(id, lang, ac.signal, souvenirs);
      if (!ac.signal.aborted) {
        if (example && (match.win !== true || !match.players.some(p => p.hero === example))) {
          setRecord(null);
          setError('example_mismatch');
          return;
        }
        setRecord(match);
        setTraceState(match.replay_trace ?? null);
        setSupplement(souvenirs);
      }
    } catch (e) {
      if (!ac.signal.aborted) setError(e instanceof AgentApiError ? e.code : 'match_unavailable');
    } finally {
      if (!ac.signal.aborted) setBusy(false);
    }
  }, [id, lang, example]);

  useEffect(() => () => {
    controller.current?.abort();
    controller.current = null;
    traceController.current?.abort();
    traceController.current = null;
  }, []);

  useEffect(() => {
    if (active && id && !controller.current) void load();
  }, [active, id, load]);

  const loadTrace = useCallback(async (matchIdToLoad: string, heroKey: string): Promise<boolean> => {
    traceController.current?.abort();
    const ac = new AbortController();
    traceController.current = ac;
    const res = await getMidwayTrace(matchIdToLoad, heroKey, lang, ac.signal);
    if (ac.signal.aborted) return false;
    if (res) {
      setTraceState(res);
      return true;
    }
    return false;
  }, [lang]);

  const refreshTrace = useCallback(
    () => (record ? loadTrace(record.id, hero.key) : Promise.resolve(false)),
    [record, hero.key, loadTrace],
  );

  const submit = () => {
    const candidate = normalizeMatchId(input);
    if (!candidate) { setError('invalid_match'); return; }
    if (candidate === id && !example) void load();
    else onMatch(candidate);
  };

  const player = selected ? record?.players.find(p => p.hero === hero.key) : null;
  const liveTrace = traceState?.status === 'ready'
    ? (traceState.by_hero?.[hero.key] ?? (traceState.trace?.hero === hero.key ? traceState.trace : null))
    : null;
  const liveBattles: LiveBattle[] | null = liveTrace?.battles?.length
    ? liveTrace.battles.map(b => ({ boss: b.boss, time: b.time, items: b.items ?? [], damage: b.damage, used: b.used }))
    : null;
  const verifiedDifficulty = record?.difficulty ?? liveTrace?.difficulty_label ?? null;
  const verifiedId = player && record?.difficulty === 'N5' && !liveBattles ? record.id : null;
  const recorded = verifiedId && selectedBoss?.boss
    ? battlesFor(verifiedId, hero.key)?.find(f => f.boss !== 'cogliacci' && encounters[f.boss].stage === stage)
    : (liveBattles && selectedBoss?.boss
      ? liveBattles.find(f => f.boss !== 'cogliacci' && encounters[f.boss].stage === stage)
      : null);
  const manual = !record && (!id || !!error) && !busy;
  const canReview = !!player || (manual && (!!stage || !!notes.trim()));
  const withSouvenirs = supplement && !!player?.souvenirs?.length;
  const run = {
    id: record?.id ?? null,
    notes: notes.trim(),
    stage,
    move,
    ...(room ? { room } : {}),
    ...(selectedBoss?.boss ? { boss: selectedBoss.boss, attack: selectedBoss.attack } : {}),
    difficulty: verifiedDifficulty ? null : difficulty,
    souvenirs: withSouvenirs,
  };
  const sniperHero = heroFor('sniper')!;
  const hasDemAction = Boolean(traceState && (traceState.status === 'ready' || traceState.can_parse || traceState.can_upload_dem));

  const reviewCoachState = (() => {
    const heroName = L(hero);
    if (traceState?.status === 'running') {
      return {
        mood: 'investigating' as const,
        speaking: true,
        badge: localizeStage(traceState.stage, L) ?? L(C.demRunning),
        line: L(C.coachParsing),
      };
    }
    if (liveTrace) {
      const unused = liveTrace.deaths?.deaths_with_ready_unused_save ?? 0;
      if (unused > 0) {
        return {
          mood: 'stern' as const,
          speaking: false,
          badge: verifiedDifficulty ?? '.dem',
          line: L(C.coachUnusedSaves).replace('@', heroName).replace('#', String(unused)),
        };
      }
      return {
        mood: record?.win === true ? ('proud' as const) : ('analytical' as const),
        speaking: false,
        badge: verifiedDifficulty ?? '.dem',
        line: L(C.coachCleanTrace).replace('@', heroName),
      };
    }
    if (traceState?.status === 'failed') {
      return {
        mood: 'empathetic' as const,
        speaking: false,
        badge: null,
        line: L(C.coachFallback).replace('@', heroName),
      };
    }
    if (record && player) {
      const dur = record.duration != null ? timeOf(record.duration) : L(labels.unknown);
      const deathsPart = player.deaths != null ? L(C.coachDeathsPart).replace('#', String(player.deaths)) : '';
      const canTriggerDem = Boolean(traceState?.can_parse && traceState.status !== 'ready');
      const tpl = canTriggerDem ? L(C.coachScoreboard) : L(C.coachScoreboardReady);
      return {
        mood: record.win === true ? ('proud' as const) : ('analytical' as const),
        speaking: false,
        badge: verifiedDifficulty ?? `#${record.id}`,
        line: tpl.replace('@', heroName).replace('#@', `${dur}${deathsPart}`),
      };
    }
    return {
      mood: 'analytical' as const,
      speaking: false,
      badge: null,
      line: L(C.coachManual).replace('@', heroName),
    };
  })();

  const manualPadContent = (
    <>
      <div className="mw-columns">
        {verifiedDifficulty ? <div className="mw-verified"><strong>{L(labels.verified)}</strong> · {verifiedDifficulty}</div> : (
          <label>{L(T.difficulty)}
            <select value={difficulty ?? ''} onChange={e => setDifficulty(e.target.value || null)}>
              <option value="">{L(labels.unknown)}</option>
              {['N1', 'N2', 'N3', 'N4', 'N5'].map(v => <option key={v}>{v}</option>)}
              <option value="infinite">{L(labels.infinite)}</option>
            </select>
          </label>
        )}
        <label>{L(T.stage)}
          <select value={stage ?? ''} onChange={e => {
            setStage(e.target.value as Stage || null);
            setRecall(null);
            setEarly(null);
            setWave(null);
          }}>
            <option value="">{L(labels.unknown)}</option>
            {Object.entries(stages).map(([key, label]) => <option key={key} value={key}>{L(label)}</option>)}
          </select>
        </label>
      </div>
      {(verifiedId || liveBattles) && record && (
        <BattleView id={verifiedId ?? record.id} hero={hero.key} reviewStage={stage} liveBattles={liveBattles} />
      )}
      {stage && (
        <div className="mw-ref mw-stage-advice" aria-live="polite">
          <strong>{L(C.stageGuide)} · {selectedBoss?.boss ? L(encounters[selectedBoss.boss].name) : L(stages[stage])}</strong>
          {selectedBoss?.boss ? (
            <>
              <p>{L(encounters[selectedBoss.boss].lead)}</p>
              <details>
                <summary>{L(stages[stage])}<Icon name="down" size={14} /></summary>
                <p>{L(tactics[stage])}</p>
              </details>
            </>
          ) : <p>{L(tactics[stage])}</p>}
          {finalStage(stage) && <p>{L(hero)} · {heroDrillsFor(hero.key, lang)!.escape} · {heroDrillsFor(hero.key, lang)!.aid}</p>}
        </div>
      )}
      {stage === 'rooms' && <RoomRecall room={room} select={r => setWave({ hero: hero.key, room: r })} />}
      {recorded && recorded.boss !== 'cogliacci' && recorded.boss !== selectedBoss?.boss && (
        <p className="mw-recalled-boss" role="status">
          {L(C.otherBoss).replace('@', timeOf(recorded.time) + ' · ' + L(encounters[recorded.boss].name))}
        </p>
      )}
      {(stage === 'first' || stage === 'second') && (
        <EarlyRecall
          stage={stage}
          boss={selectedBoss?.boss ?? null}
          attack={selectedBoss?.attack ?? null}
          onChange={(boss, attack) => setEarly({ hero: hero.key, boss, attack })}
        />
      )}
      {finalStage(stage) && <Recall encore={stage === 'encore'} hero={hero} move={move} onChange={next => setRecall({ hero: hero.key, move: next })} />}
      <label className="mw-rev-note-label">{L(C.note)}
        <textarea
          value={notes}
          placeholder={L(C.notes)}
          onChange={e => setNote({ hero: hero.key, text: e.target.value })}
          maxLength={1200}
          rows={record ? 1 : 3}
        />
      </label>
      {!canReview && <p className="mw-note">{L(C.help)}</p>}
    </>
  );

  return (
    <div className={'mw-body mw-review' + (canReview ? ' is-split' : '')}>
      <h2 className="cx-sr">{L(T.review)}</h2>
      <div className="mw-review-main">
        {!record && (
          <section className="mw-rev-import-card">
            <div className="mw-rev-import-head">
              <h3>{L(C.import)}</h3>
              <p className="mw-note">{L(C.importLead)}</p>
            </div>
            <form className="mw-import" onSubmit={e => { e.preventDefault(); submit(); }}>
              <input
                type="text"
                aria-label={L(C.paste)}
                placeholder={L(C.paste)}
                value={input}
                maxLength={600}
                onChange={e => setInput(e.target.value)}
                disabled={busy}
              />
              <button type="submit" className="mw-primary" disabled={busy || !input.trim()}>{L(C.load)}</button>
            </form>
            {matchId && (
              <div className="mw-row">
                <button type="button" className="mw-text" onClick={() => onMatch(null)}>{L(C.remove)}</button>
              </div>
            )}
            <div className="mw-demo-strip">
              <span className="mw-strip-label">{L(C.demosTitle)}</span>
              <div className="mw-demo-grid">
                <button
                  type="button"
                  className="mw-demo-card"
                  disabled={busy}
                  onClick={() => {
                    onSelect(sniperHero);
                    if (id === '9142103400') void load();
                    else onMatch('9142103400');
                  }}
                >
                  <Portrait hero={sniperHero} />
                  <div>
                    <strong>{L(C.demoClearTitle)} · #9142103400</strong>
                    <small>{L(C.demoClearSub)}</small>
                  </div>
                </button>
                <button
                  type="button"
                  className="mw-demo-card"
                  disabled={busy}
                  onClick={() => {
                    onSelect(sniperHero);
                    if (id === '9139904700') void load();
                    else onMatch('9139904700');
                  }}
                >
                  <Portrait hero={sniperHero} />
                  <div>
                    <strong>{L(C.demoLossTitle)} · #9139904700</strong>
                    <small>{L(C.demoLossSub)}</small>
                  </div>
                </button>
              </div>
            </div>
          </section>
        )}

        {busy && <p role="status" className="mw-note">{L(C.loading)}</p>}
        {error && (
          <p role="alert" className="mw-error">
            {L(error === 'example_mismatch' ? C.mismatch : error === 'invalid_match' ? C.invalid
              : error === 'not_midway' ? C.other : error === 'rate_limited' ? T.limited : C.unavailable)}
          </p>
        )}

        {record && (
          <section className="mw-record">
            <div className="mw-rev-header">
              <div className="mw-rev-title">
                <h3>
                  <SourceLink href={'https://www.opendota.com/matches/' + record.id}>#{record.id}</SourceLink>
                  <span className="mw-outcome-pill" data-win={record.win == null ? 'unknown' : String(record.win)}>
                    {L(record.win == null ? labels.unknown : record.win ? labels.win : labels.loss)}
                  </span>
                  {verifiedDifficulty && <span className="mw-diff-pill">{verifiedDifficulty}</span>}
                  {record.duration != null && <span className="mw-dur-text">{timeOf(record.duration)}</span>}
                </h3>
                {record.parsed && <span className="mw-rev-subnote">{L(C.parsed)}</span>}
              </div>
              <button type="button" className="mw-text" onClick={() => onMatch(null)}>{L(C.remove)}</button>
            </div>

            <div className="mw-team-picker">
              <h4>{L(C.pick)}</h4>
              <div className="mw-team">
                {record.players.map(p => {
                  const h = heroFor(p.hero)!;
                  return (
                    <button type="button" key={p.hero} aria-pressed={p.hero === player?.hero} className="mw-tile" onClick={() => onSelect(h)}>
                      <Portrait hero={h} />
                      <span className="mw-tile-info">
                        <span className="mw-tile-name">{L(h)}</span>
                        {p.deaths != null && <small className="mw-tile-sub">{L(labels.deaths)} {p.deaths}</small>}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {player ? (
              <PlayerSnapshot player={player} key={player.hero} parsed={record.parsed} liveTrace={liveTrace} onCompare={onCompare} />
            ) : (
              <p className="mw-note">{L(C.select)}</p>
            )}

            {player && (
              <LiveReplayBar
                id={record.id}
                heroKey={hero.key}
                traceState={traceState}
                onRefresh={refreshTrace}
                onDeepReview={liveTrace ? () => {
                  externalPromptSeq.current += 1;
                  setExternalPrompt({ id: externalPromptSeq.current, hero: hero.key, text: L(C.demDeepReviewQ) });
                  talkRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
                } : undefined}
              />
            )}

            {!record.parsed && !hasDemAction && <ParseAction id={record.id} reload={() => load(supplement)} />}
            {liveTrace && <ReplayDeathAudit trace={liveTrace} />}

            <div className="mw-rev-footnotes">
              <p className="mw-note">{L(verifiedDifficulty ? C.verifiedNote : C.caveat)}</p>
              {record.canSupplement && !supplement && (
                <div className="mw-supplement">
                  <button type="button" className="mw-text" disabled={busy} onClick={() => load(true)}>{L(C.check)}</button>
                  <span className="mw-note">{L(C.optIn)}</span>
                </div>
              )}
              {supplement && player && !withSouvenirs && <p className="mw-note">{L(C.noSouvenirs)}</p>}
            </div>
          </section>
        )}

        {player && (
          <section className="mw-notepad is-inline-pad" aria-label={L(C.add)}>
            <span className="mw-strip-label">{L(C.contextStrip)}</span>
            {manualPadContent}
          </section>
        )}

        {manual && (
          <details className="mw-notepad mw-manual-fold" open={Boolean(error || stage || notes.trim())}>
            <summary>
              <span>{L(C.manual)} · {L(hero)}</span>
              <Icon name="down" size={16} />
            </summary>
            <div className="mw-manual-body">
              {manualPadContent}
            </div>
          </details>
        )}
      </div>

      {canReview && (
        <div className="mw-review-coach" ref={talkRef}>
          <HeroCoachStage
            lang={lang}
            surface="pve"
            matchHeroKey={hero.key}
            matchHeroName={L(hero)}
            mood={reviewCoachState.mood}
            speaking={reviewCoachState.speaking}
            badge={reviewCoachState.badge}
            line={reviewCoachState.line}
            compact
            active={active}
            className="mw-review-stage"
          />
          <Conversation
            key={`${hero.key}:${record?.id ?? 'manual'}`}
            hero={hero}
            run={run}
            verifiedId={verifiedId}
            hasLiveTrace={!!liveTrace}
            externalPrompt={externalPrompt}
            onExternalPromptConsumed={() => setExternalPrompt(null)}
          />
        </div>
      )}
    </div>
  );
}
