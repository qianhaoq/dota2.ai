import { EarlyRecall } from './Encounters';
import { battlesFor, encounters, type Boss, type Room } from './combat';
import { RoomRecall } from './Rooms';
import { BattleView, type LiveBattle } from './BattleView';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeMatchId } from '../../packages/review-engine/src/parseMatchId.js';
import { choicesFor, finalStage, guideFor, heroFor, heroes, labels, rollFor, stages, tactics, timeOf, type Move } from './guide';
import { AgentApiError } from '../agent/api';
import { fetchRecentMatches } from '../coach/api';
import type { RecentMatch } from '../coach/types';
import { useLang } from '../coach/ui';
import { useUserState } from '../user/userStore';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { Conversation } from './Conversation';
import { Recall } from './BossPractice';
import { Icon, Portrait, SourceLink, T, words } from './ui';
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

const C = {
  verifiedNote: words('The replay confirms the difficulty. The scoreboard and event log cannot establish positioning.', '难度来自已核对的录像。记分板和事件日志无法还原当时的站位。', 'Сложность подтверждена по повтору. Таблица и журнал событий не показывают позицию.', 'La dificultad se verificó en la repetición. El marcador y el registro no establecen tu posición.'),
  otherBoss: words('The replay shows @. The tactics below follow your selection.', '本局录像中是 @。下方按你选的首领讲打法。', 'В повторе указан другой босс — @. Ниже тактика для выбранного тобой босса.', 'En la repetición aparece @. Los consejos corresponden al jefe elegido.'),
  targets: words('Public logs can miss damage. Totals cannot establish successful rescues or item returns.', '公开日志可能漏记伤害。伤害合计不能证明救回了几人或找回了几件装备。', 'Урон может быть записан не полностью. Его сумма не показывает число спасений и возвращённых предметов.', 'Puede faltar daño en el registro público. El total no indica cuántos aliados u objetos se recuperaron.'),
  mismatch: words('This record does not confirm the listed hero and win. Try another example.', '对局记录未能证实这位英雄通关，请换一个案例。', 'Запись не подтверждает героя и победу. Выбери другой пример.', 'El registro no confirma el héroe y la victoria. Prueba otro ejemplo.'),
  import: words('Import a run', '导入活动对局', 'Загрузить матч', 'Importar partida'),
  paste: words('Match ID or match link', '比赛 ID 或对局链接', 'ID или ссылка на матч', 'ID o enlace de partida'),
  load: words('Load', '读取对局', 'Загрузить', 'Cargar'),
  example: words('Try a public match', '查看公开示例', 'Открыть пример', 'Ver un ejemplo'),
  invalid: words('Enter a valid Dota match ID or link.', '请填有效的 Dota 比赛 ID 或链接。', 'Введи верный ID матча или ссылку.', 'Escribe un ID o enlace de Dota válido.'),
  other: words('Could not confirm a Midway of Madness run. Check the ID or describe the run below.', '未能确认是迷乱奇境对局。请核对 ID，或直接填写下面的局内情况。', 'Не удалось подтвердить режим «Балаган безумия». Проверь ID или опиши забег ниже.', 'No se pudo confirmar una partida del Circo de la Locura. Comprueba el ID o descríbela abajo.'),
  unavailable: words('Match unavailable. Retry or describe what happened below.', '暂时读不到这局，可以重试或填写下方自述。', 'Матч недоступен. Повтори попытку или опиши забег ниже.', 'Partida no disponible. Vuelve a intentarlo o descríbela abajo.'),
  remove: words('Remove match', '移除对局', 'Убрать матч', 'Quitar partida'),
  pick: words('Which hero did you play?', '你玩的是哪一位？', 'За кого ты играл?', '¿Con qué héroe jugaste?'),
  parse: words('Request replay parsing', '申请解析录像', 'Запросить разбор реплея', 'Solicitar procesamiento'),
  pending: words('Parsing requested. Check back in a few minutes.', '已申请解析，请稍后刷新对局。', 'Запрос отправлен. Проверь через несколько минут.', 'Solicitud enviada. Vuelve a consultar en unos minutos.'),
  refresh: words('Reload match', '刷新对局', 'Обновить матч', 'Actualizar partida'),
  loading: words('Reading the public match record…', '正在读取公开对局记录…', 'Загружаю матч…', 'Consultando el registro público…'),
  base: words('Only the scoreboard is available. Boss damage and event times require parsed data.', '目前只有记分板。首领伤害和事件时间需要录像解析数据。', 'Есть только таблица матча. Для урона по боссам и времени событий нужен разбор реплея.', 'Solo hay marcador. El daño y los tiempos de jefes requieren datos procesados.'),
  parsed: words('Match parsed · logs vary by hero', '本场已解析 · 各英雄的记录可能不完整', 'Матч разобран · записи героев могут быть неполными', 'Partida procesada · los registros de héroe pueden estar incompletos'),
  caveat: words('Difficulty and positioning are unknown. Boss kills are individual log events. The scoreboard counts deaths separately.', '公开记录无法确认难度和走位。首领击杀时间来自单独的事件日志，死亡总数取记分板。', 'Сложность и позиции неизвестны. Время смертей от босса берём из журнала, общий счёт смертей из таблицы.', 'Se desconocen la dificultad y la posición. Las muertes ante jefes provienen del registro de eventos y el total del marcador.'),
  select: words('Select your hero to see their items and boss log.', '选择英雄后可查看该角色的出装和首领记录。', 'Выбери героя, чтобы посмотреть предметы и журнал боссов.', 'Elige a tu héroe para ver sus objetos y registros.'),
  bosses: words('Boss combat log', '首领战记录', 'Журнал боёв с боссами', 'Registro de jefes'),
  noLog: words('Boss events are unavailable for this hero. Their damage and deaths to bosses are unknown.', '这位英雄缺少首领战日志，无法确认对首领的伤害或被首领击杀的时间。', 'Нет записей боёв с боссами для этого героя. Урон и время смертей от боссов неизвестны.', 'Falta el registro de jefes de este héroe. No se conocen el daño ni las muertes ante jefes.'),
  play: words('How to use these souvenirs', '本局纪念品的打法', 'Как играть с этими сувенирами', 'Cómo usar estos recuerdos'),
  compare: words('Compare in the guide', '带入攻略对比', 'Сравнить в гайде', 'Comparar en la guía'),
  stageGuide: words('Tactics', '关卡打法', 'Тактика', 'Táctica'),
  check: words('Look up souvenirs', '补查纪念品', 'Найти сувениры', 'Consultar recuerdos'),
  optIn: words('Optional. Shares only this public match ID with Midway Stats.', '可选。仅向 Midway Stats 发送本场公开比赛 ID。', 'По желанию. В Midway Stats уйдёт только ID публичного матча.', 'Opcional. Solo se envía el ID público de esta partida a Midway Stats.'),
  noSouvenirs: words('No matching souvenir record. Add them to your notes.', '没有匹配的纪念品记录，可在自述中补充。', 'Нет записи сувениров. Укажи их в заметках.', 'No se encontraron recuerdos. Añádelos en las notas.'),
  manual: words('Or describe your run', '或直接描述这局', 'Или опиши свой забег', 'O describe tu partida'),
  add: words('Add context', '补充局内情况', 'Дополни запись', 'Añade contexto'),
  note: words('Your notes', '局内自述', 'Твои заметки', 'Tus notas'),
  notes: words('Which souvenirs and upgrades did you get? What happened when the fight got difficult?', '拿了什么纪念品和强化？哪一波开始吃力？当时发生了什么？', 'Какие сувениры и улучшения выпали? Где возникли трудности?', '¿Qué recuerdos y mejoras obtuviste? ¿En qué momento te costó avanzar?'),
  help: words('Choose a stage or add notes to review without a match ID.', '没有比赛 ID 也能复盘，选一个卡关阶段或填写自述。', 'Без ID выбери этап или добавь заметки для разбора.', 'Sin ID, elige una etapa o añade notas para el análisis.'),
  demTitle: words('Live .dem replay audit', '实时 .dem 录像深度解析', 'Живой разбор .dem реплея', 'Análisis en vivo del replay .dem'),
  demParse: words('Parse .dem replay', '解析本场 .dem 录像', 'Разобрать .dem реплей', 'Analizar replay .dem'),
  demUpload: words('Upload .dem file', '上传本地 .dem', 'Загрузить .dem', 'Subir archivo .dem'),
  demRunning: words('Parsing .dem replay…', '正在解析 .dem 录像…', 'Разбираю .dem реплей…', 'Analizando replay .dem…'),
  demReady: words('Live .dem replay parsed · contact sockets & death audit unlocked', '已完成本场 .dem 录像解析 · 已解锁开战镶嵌与死亡保命装审计', 'Реплей .dem разобран · доступны гнёзда и аудит смертей', 'Replay .dem analizado · engarces y auditoría de muertes listos'),
  demDeathAudit: words('Replay death & ready-save audit', '录像死亡与保命装冷却审计', 'Аудит смертей и готовых сейвов', 'Auditoría de muertes y defensas listas'),
  demReadySaves: words('Off CD before death', '阵亡前未交保命装', 'Готовы до смерти', 'Listos antes de morir'),
  demNoDeaths: words('No hero deaths recorded in this replay.', '本场录像中未记录该英雄死亡。', 'В повторе нет смертей этого героя.', 'No se registraron muertes de este héroe.'),
  demRelics: words('Replay-attributed souvenirs', '录像归属纪念品', 'Сувениры из повтора', 'Recuerdos atribuidos del replay'),
  demFailed: words('Could not parse this .dem replay right now. You can upload a local .dem file or continue with scoreboard/notes.', '暂时无法自动解析该 .dem 录像，可上传本地 .dem 文件或继续基于记分板/自述复盘。', 'Не удалось разобрать .dem автоматически. Загрузи локальный .dem или продолжай по таблице и заметкам.', 'No se pudo analizar este .dem automáticamente. Puedes subir tu .dem local o seguir con el marcador y notas.'),
  demDeepReview: words('AI deep review this replay', 'AI 深度复盘本场录像', 'Глубокий ИИ-разбор реплея', 'Revisión IA de este replay'),
  demDeepReviewQ: words('Give a complete live .dem replay review: check verified difficulty, every death and ready-unused defensive save, boss-contact sockets and eldritch penalties, and the 4-hero squad audit. Then tell me the top 3 concrete adjustments for my next N5 run.', '请基于本场已解析的 .dem 录像做完整深度复盘：核对已证实难度、逐条分析阵亡与未按保命装、检查开战镶嵌与诡异惩罚词条、并做 4 人全队审计，最后给出下局冲关最优先改的三件事。', 'Сделай полный разбор по разобранному .dem реплею: подтверждённая сложность, все смерти и готовые неиспользованные сейвы, гнёзда и штрафы на боссах, аудит всех 4 игроков и 3 главных вывода на следующий забег.', 'Haz un análisis profundo del replay .dem: dificultad verificada, todas las muertes y defensas sin usar, engarces y penalizaciones en jefes, auditoría de los 4 jugadores y 3 ajustes prioritarios para el próximo intento.'),
  teamAudit: words('4-hero replay squad audit', '4 人全队录像审计', 'Аудит всех 4 героев из реплея', 'Auditoría de los 4 héroes'),
  teamBossDmg: words('Boss DMG', '首领直伤', 'Урон по боссам', 'Daño a jefes'),
  teamSaves: words('Saves / Penalties', '保命装 / 惩罚词条', 'Сейвы / штрафы', 'Defensas / penaliz.'),
  teamEmptySock: words('empty sockets', '个空孔', 'пуст. гнёзд', 'huecos vacíos'),
  teamPenalties: words('penalties', '项惩罚', 'штраф.', 'penaliz.'),
  recentPve: words('Your recent Midway runs', '你最近的迷乱奇境对局', 'Твои недавние забеги', 'Tus partidas recientes del Circo'),
  stageQueued: words('queued', '排队等待解析', 'в очереди', 'en cola'),
  stageLocating: words('locating Valve replay', '定位官方录像地址', 'поиск реплея Valve', 'buscando replay'),
  stageDownloading: words('downloading .dem', '下载 .dem 录像', 'загрузка .dem', 'descargando .dem'),
  stageExtracting: words('extracting boss & death timeline', '提取首领镶嵌与阵亡时间轴', 'разбор боёв и смертей', 'extrayendo jefes y muertes'),
  stageStoring: words('saving replay trace', '保存录像追踪', 'сохранение данных', 'guardando traza'),
};

function localizeStage(stage: string | null, L: (w: ReturnType<typeof words>) => string): string | null {
  if (!stage) return null;
  if (stage === 'queued') return L(C.stageQueued);
  if (stage === 'locating') return L(C.stageLocating);
  if (stage === 'downloading') return L(C.stageDownloading);
  if (stage === 'extracting') return L(C.stageExtracting);
  if (stage === 'storing') return L(C.stageStoring);
  return stage;
}

function Details({ player, parsed, onCompare }: { player: Player; parsed: boolean | null; onCompare: (keys: string[]) => void }) {
  const { L, lang } = useLang();
  const roll = rollFor(player.hero, player.souvenirs?.map(item => item.key));
  const suggestions = choicesFor(player.hero, lang).filter(o => roll.includes(o.key));
  const num = (n: number | null) => n == null ? L(labels.unknown) : n.toLocaleString(lang);
  const row = (name: string, values?: string[] | null) => values?.length ? (
    <div className="mw-log-row"><dt>{name}</dt><dd>{values.join(' → ')}</dd></div>
  ) : null;
  return (
    <div className="mw-player-log">
      <div className="mw-totals">
        <span>{L(labels.level)} <b>{num(player.level)}</b></span>
        <span>{L(labels.deaths)} <b>{num(player.deaths)}</b></span>
        <span>{L(labels.spent)} <b>{num(player.spent)}</b></span>
      </div>
      {(player.items || player.souvenirs || player.purchases) && <dl>
        {row(L(labels.inventory), player.items)}
        {row('Midway Stats · ' + L(labels.souvenirs), player.souvenirs?.map(s => timeOf(s.time) + ' ' + s.name))}
        {row(L(labels.purchases), player.purchases?.map(s => timeOf(s.time) + ' ' + s.name))}
      </dl>}
      {!!suggestions.length && <details className="mw-loadout" open>
        <summary>{L(C.play)} · {suggestions.length}<Icon name="down" size={15} /></summary>
        {suggestions.map(({ key, name, detail }) => (
          <div className="mw-ref" key={key}><strong>{name}</strong><SouvenirNote id={key}><p><span className="mw-tag">{L(playIt)}</span>{detail}</p></SouvenirNote></div>
        ))}
        <button type="button" className="mw-text" onClick={() => onCompare(roll)}>{L(C.compare)} <Icon name="next" size={15} /></button>
      </details>}
      {player.skills && <details><summary>{L(labels.skills)}<Icon name="down" size={15} /></summary>
        <p>{player.skills.map(v => v ?? '?').join(' → ')}</p>
      </details>}
      {player.fights ? (
        <table>
          <caption>{L(C.bosses)}</caption>
          <thead><tr><th scope="col">{L(T.stage)}</th><th scope="col">{L(labels.dealt)}</th>
            <th scope="col">{L(labels.taken)}</th><th scope="col">{L(labels.lastHits)}</th></tr></thead>
          <tbody>{player.fights.map(fight => (
            <tr key={fight.boss}><th scope="row">{fight.boss}</th><td>{num(fight.dealt)}</td>
              <td>{num(fight.taken)}</td><td>{fight.deaths?.map(timeOf).join(' · ') ?? L(labels.unknown)}</td></tr>
          ))}</tbody>
        </table>
      ) : parsed && <p className="mw-note">{L(C.noLog)}</p>}
      {(player.boxDamage != null || player.clownDamage != null) && <div className="mw-targets">
        <dl>
          {row(L(labels.boxDamage), [num(player.boxDamage ?? null)])}
          {row(L(labels.clownDamage), [num(player.clownDamage ?? null)])}
        </dl>
        <p className="mw-note">{L(C.targets)}</p>
      </div>}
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
  return <div className="mw-parse">
    <p className="mw-note">{L(C.base)}</p>
    {!dsh && <div className="mw-actions">
      <button type="button" className="mw-text" onClick={parse} disabled={['loading', 'pending'].includes(status)}>{L(C.parse)}</button>
      <button type="button" className="mw-text" onClick={reload} disabled={status === 'loading'}>{L(C.refresh)}</button>
    </div>}
    {status && <p role="status" className="mw-note">{L(status === 'pending' ? C.pending : status === 'limited' ? T.limited : status === 'loading' ? T.loading : T.failed)}</p>}
  </div>;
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
        onRefresh();
      } else {
        setStatusMsg(L(C.demFailed));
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
  return (
    <div className="mw-dem-bar" data-hero={heroKey}>
      <strong>{L(C.demTitle)}</strong>
      <div className="mw-actions">
        {traceState.can_parse && (
          <button type="button" className="mw-text" onClick={startParse} disabled={running}>
            {running ? L(C.demRunning) : L(C.demParse)}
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
            <button type="button" className="mw-text" onClick={() => fileRef.current?.click()} disabled={running}>
              {L(C.demUpload)}
            </button>
          </>
        )}
      </div>
      {traceState.status === 'running' && traceState.stage && (
        <p role="status" className="mw-note">{L(C.demRunning)} ({localizeStage(traceState.stage, L)})</p>
      )}
      {statusMsg && <p role="status" className="mw-note">{statusMsg}</p>}
    </div>
  );
}

function ReplayDeathAudit({ trace }: { trace: MidwayTraceData }) {
  const { L } = useLang();
  const deaths = trace.deaths;
  if (!deaths && !trace.relics.length) return null;
  return (
    <div className="mw-dem-audit">
      {trace.relics.length > 0 && (
        <div className="mw-log-row">
          <dt>{L(C.demRelics)}</dt>
          <dd>{trace.relics.map(r => (r.time != null ? `${timeOf(r.time)} ` : '') + r.name).join(' → ')}</dd>
        </div>
      )}
      {deaths && (
        <details open={deaths.total_deaths > 0 && deaths.total_deaths <= 4}>
          <summary>
            {L(C.demDeathAudit)} · {deaths.total_deaths}
            {deaths.deaths_with_ready_unused_save != null && deaths.deaths_with_ready_unused_save > 0
              ? ` (${L(C.demReadySaves)}: ${deaths.deaths_with_ready_unused_save})`
              : ''}
            <Icon name="down" size={14} />
          </summary>
          {deaths.items.length === 0 ? (
            <p className="mw-note">{L(C.demNoDeaths)}</p>
          ) : (
            <ul className="mw-dem-deaths">
              {deaths.items.map((d, idx) => (
                <li key={idx}>
                  <time>{d.clock}</time>
                  <strong>{d.killer_label ?? d.boss_name ?? d.killer ?? L(labels.unknown)}</strong>
                  {(d.fatal_ability_label ?? d.fatal_ability) && <span>{d.fatal_ability_label ?? d.fatal_ability}{d.lethal_damage != null ? ` (${d.lethal_damage}${d.damage_type ? ` · ${d.damage_type}` : ''})` : ''}</span>}
                  {d.pre_death_hp != null && d.pre_death_max_hp != null && (
                    <span className="mw-note">HP {Math.round(d.pre_death_hp)}/{Math.round(d.pre_death_max_hp)}</span>
                  )}
                  {d.ready_defensive_items && d.ready_defensive_items.length > 0 && (
                    <span className="mw-tag">{L(C.demReadySaves)}: {d.ready_defensive_items.map(s => s.name).join(', ')}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
      {trace.team_audit && trace.team_audit.heroes.length > 0 && (
        <details className="mw-team-audit">
          <summary>{L(C.teamAudit)} · {trace.team_audit.heroes.length}<Icon name="down" size={14} /></summary>
          {trace.team_audit.boss_progression.length > 0 && (
            <div className="mw-boss-prog">
              {trace.team_audit.boss_progression.map((bp) => (
                <span key={bp.boss} className="mw-boss-pill" data-killed={bp.killed ? '1' : '0'}>
                  {bp.boss_name}{bp.contact_clock ? ` ${bp.contact_clock}` : ''} {bp.killed ? '✓' : '✕'}
                </span>
              ))}
            </div>
          )}
          <div className="mw-team-table-wrap">
            <table className="mw-team-table">
              <thead>
                <tr>
                  <th scope="col">{L(labels.team)}</th>
                  <th scope="col">{L(C.teamBossDmg)}</th>
                  <th scope="col">{L(labels.deaths)}</th>
                  <th scope="col">{L(C.teamSaves)}</th>
                </tr>
              </thead>
              <tbody>
                {trace.team_audit.heroes.map((h) => {
                  const sock = h.latest_boss_sockets;
                  const knownPenCount = sock?.penalty_count ?? (sock?.observed_penalties?.length ?? null);
                  const knownEmpty = sock?.empty_sockets ?? sock?.observed_empty_sockets ?? null;
                  const metaParts = [
                    h.held_defensive_saves?.length ? h.held_defensive_saves.join(', ') : null,
                    knownPenCount != null && knownPenCount > 0 ? `${knownPenCount}${sock?.penalty_count == null ? '+' : ''} ${L(C.teamPenalties)}` : null,
                    knownEmpty != null && knownEmpty > 0 ? `${knownEmpty}${sock?.empty_sockets == null ? '+' : ''} ${L(C.teamEmptySock)}` : null,
                  ].filter(Boolean);
                  return (
                    <tr key={h.hero}>
                      <th scope="row">
                        <span>{h.hero_name}</span>
                        {h.role && <small className="mw-note"> · {h.role}</small>}
                      </th>
                      <td>
                        {h.total_boss_damage_dealt != null
                          ? `${h.total_boss_damage_dealt.toLocaleString()}${h.boss_damage_share_pct != null ? ` (${h.boss_damage_share_pct}%)` : ''}`
                          : h.observed_boss_damage_dealt != null
                            ? `${h.observed_boss_damage_dealt.toLocaleString()}${h.boss_damage_fights_observed != null && h.boss_fights_total ? ` (${h.boss_damage_fights_observed}/${h.boss_fights_total})` : '+'}`
                            : L(labels.unknown)}
                      </td>
                      <td>
                        {h.total_deaths != null ? h.total_deaths : L(labels.unknown)}
                        {(() => {
                          const shownUnused = h.deaths_with_ready_unused_save ?? h.observed_deaths_with_ready_unused_save;
                          return shownUnused != null && shownUnused > 0
                            ? ` (${shownUnused}${h.deaths_with_ready_unused_save == null ? '+' : ''})`
                            : '';
                        })()}
                      </td>
                      <td>{metaParts.length ? metaParts.join(' · ') : L(labels.unknown)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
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
  const [recentPve, setRecentPve] = useState<RecentMatch[]>([]);
  const [externalPrompt, setExternalPrompt] = useState<{ id: number; hero: string; text: string } | null>(null);
  const externalPromptSeq = useRef(0);
  const userState = useUserState();
  const activeAccountId = userState.primaryAccountId ?? userState.accounts[0]?.accountId ?? null;
  const talkRef = useRef<HTMLDivElement | null>(null);
  const controller = useRef<AbortController | null>(null);
  const traceController = useRef<AbortController | null>(null);

  useEffect(() => {
    setExternalPrompt((prev) => (prev && prev.hero === hero.key ? prev : null));
  }, [hero.key, record?.id]);

  useEffect(() => {
    if (!active || record || matchId || !activeAccountId) return;
    const ac = new AbortController();
    fetchRecentMatches(activeAccountId, ac.signal)
      .then((res) => {
        if (ac.signal.aborted) return;
        const pve = (res.matches ?? [])
          .filter((m) => m.game_mode === 19 && m.lobby_type === 12 && heroes.some((h) => h.id === m.hero?.id))
          .slice(0, 5);
        setRecentPve(pve);
      })
      .catch(() => { /* silent fallback when profile is private or unreachable */ });
    return () => ac.abort();
  }, [active, record, matchId, activeAccountId]);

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
  // The parent keys this component by language and match. Start once on
  // first visit. A retry or optional lookup must not race a second auto-load.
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
  const run = { id: record?.id ?? null, notes: notes.trim(), stage, move,
    ...(room ? { room } : {}),
    ...(selectedBoss?.boss ? { boss: selectedBoss.boss, attack: selectedBoss.attack } : {}), difficulty: verifiedDifficulty ? null : difficulty, souvenirs: withSouvenirs };
  return (
    <div className="mw-body mw-review">
      <h2 className="cx-sr">{L(T.review)}</h2>
      {!record && <section>
        <h3>{L(C.import)}</h3>
        <form className="mw-import" onSubmit={e => { e.preventDefault(); submit(); }}>
          <input type="text" aria-label={L(C.paste)} placeholder={L(C.paste)} value={input} maxLength={600}
            onChange={e => setInput(e.target.value)} disabled={busy} />
          <button type="submit" className="mw-primary" disabled={busy || !input.trim()}>{L(C.load)}</button>
        </form>
        <div className="mw-row">
          <button type="button" className="mw-text" disabled={busy} onClick={() => {
            if (id === '9139904700') void load();
            else onMatch('9139904700');
          }}>{L(C.example)} · #9139904700</button>
          {matchId && <button type="button" className="mw-text" onClick={() => onMatch(null)}>{L(C.remove)}</button>}
        </div>
        {recentPve.length > 0 && (
          <div className="mw-recent-pve">
            <h4>{L(C.recentPve)}</h4>
            <div className="mw-recent-list">
              {recentPve.map((m) => {
                const h = heroes.find((x) => x.id === m.hero?.id);
                if (!h) return null;
                return (
                  <button
                    key={m.match_id}
                    type="button"
                    className="mw-recent-item"
                    onClick={() => {
                      onSelect(h);
                      onMatch(String(m.match_id));
                    }}
                  >
                    <Portrait hero={h} />
                    <span>
                      <strong>{L(h)}</strong>
                      <small>
                        #{m.match_id} · {L(m.won == null ? labels.unknown : m.won ? labels.win : labels.loss)}
                        {m.duration != null ? ` · ${timeOf(m.duration)}` : ''}
                      </small>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>}
      {busy && <p role="status" className="mw-note">{L(C.loading)}</p>}
      {error && <p role="alert" className="mw-error">{L(error === 'example_mismatch' ? C.mismatch : error === 'invalid_match' ? C.invalid
        : error === 'not_midway' ? C.other : error === 'rate_limited' ? T.limited : C.unavailable)}</p>}
      {record && <section className="mw-record">
        <div className="mw-row">
          <h3><SourceLink href={'https://www.opendota.com/matches/' + record.id}>#{record.id}</SourceLink>
            {L(record.win == null ? labels.unknown : record.win ? labels.win : labels.loss)}
            {record.duration != null && ' · ' + timeOf(record.duration)}</h3>
          <button type="button" className="mw-text" onClick={() => onMatch(null)}>{L(C.remove)}</button>
        </div>
        {record.parsed && <span className="mw-tag">{L(C.parsed)}</span>}
        <h4>{L(C.pick)}</h4>
        <div className="mw-team">
          {record.players.map(p => {
            const h = heroFor(p.hero)!;
            return <button type="button" key={p.hero} aria-pressed={p.hero === player?.hero} className="mw-tile" onClick={() => onSelect(h)}>
              <Portrait hero={h} /><span className="mw-tile-name">{L(h)}</span>
            </button>;
          })}
        </div>
        {player ? <Details player={player} key={player.hero} parsed={record.parsed} onCompare={onCompare} /> : <p className="mw-note">{L(C.select)}</p>}
        {!record.parsed && <ParseAction id={record.id} reload={() => load(supplement)} />}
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
        {liveTrace && <ReplayDeathAudit trace={liveTrace} />}
        <p className="mw-note">{L(verifiedDifficulty ? C.verifiedNote : C.caveat)}</p>
        {record.canSupplement && !supplement && <div className="mw-supplement">
          <button type="button" className="mw-text" disabled={busy} onClick={() => load(true)}>{L(C.check)}</button>
          <span className="mw-note">{L(C.optIn)}</span>
        </div>}
        {supplement && player && !withSouvenirs && <p className="mw-note">{L(C.noSouvenirs)}</p>}
      </section>}
      {(manual || player) && <section className="mw-notepad">
        <h3>{L(player ? C.add : C.manual)} · {L(hero)}</h3>
        <div className="mw-columns">
          {verifiedDifficulty ? <div className="mw-verified"><strong>{L(labels.verified)}</strong> · {verifiedDifficulty}</div> :
          <label>{L(T.difficulty)}
            <select value={difficulty ?? ''} onChange={e => setDifficulty(e.target.value || null)}>
              <option value="">{L(labels.unknown)}</option>
              {['N1', 'N2', 'N3', 'N4', 'N5'].map(v => <option key={v}>{v}</option>)}
              <option value="infinite">{L(labels.infinite)}</option>
            </select>
          </label>}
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
        {(verifiedId || liveBattles) && record && <BattleView id={verifiedId ?? record.id} hero={hero.key} reviewStage={stage} liveBattles={liveBattles} />}
        {stage && <div className="mw-ref mw-stage-advice" aria-live="polite">
          <strong>{L(C.stageGuide)} · {selectedBoss?.boss ? L(encounters[selectedBoss.boss].name) : L(stages[stage])}</strong>
          {selectedBoss?.boss ? <>
            <p>{L(encounters[selectedBoss.boss].lead)}</p>
            <details>
              <summary>{L(stages[stage])}<Icon name="down" size={14} /></summary>
              <p>{L(tactics[stage])}</p>
            </details>
          </> : <p>{L(tactics[stage])}</p>}
          {finalStage(stage) && <p>{L(hero)} · {guideFor(hero.key, lang)!.boss}</p>}
        </div>}
        {stage === 'rooms' && <RoomRecall room={room} select={room => setWave({ hero: hero.key, room })} />}
        {recorded && recorded.boss !== 'cogliacci' && recorded.boss !== selectedBoss?.boss &&
          <p className="mw-recalled-boss" role="status">{L(C.otherBoss).replace('@', timeOf(recorded.time) + ' · ' + L(encounters[recorded.boss].name))}</p>}
        {(stage === 'first' || stage === 'second') &&
          <EarlyRecall stage={stage} boss={selectedBoss?.boss ?? null} attack={selectedBoss?.attack ?? null}
            onChange={(boss, attack) => setEarly({ hero: hero.key, boss, attack })} />}
        {finalStage(stage) && <Recall encore={stage === 'encore'} hero={hero} move={move} onChange={next => setRecall({ hero: hero.key, move: next })} />}
        <label>{L(C.note)}
          <textarea value={notes} placeholder={L(C.notes)} onChange={e => setNote({ hero: hero.key, text: e.target.value })} maxLength={1200} rows={3} />
        </label>
        {!canReview && <p className="mw-note">{L(C.help)}</p>}
      </section>}
      {canReview && (
        <div ref={talkRef}>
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
