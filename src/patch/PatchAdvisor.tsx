import { InkScene } from '../coach/InkScene';
import React, { useEffect, useRef, useState } from 'react';
import { AgentApiError, type ChatTurn, type ToolStep } from '../agent/api';
import { heroMiniIconUrl } from '../agent/dotaAssets';
import { SafeImg } from '../coach/ui';
import { CoachProse } from '../coach/CoachProse';
import { OwnModelCallout } from '../coach/OwnModel';
import { chatFailure } from '../coach/chatFailure';
import { modelLimit } from '../coach/ModelLimit';
import type { AgentChatTurn } from '../studio/AgentChatEngine';
import { askAdvisor, fetchPatchOverview, type MoverRow, type PatchOverview } from './api';
import './patch.css';

/**
 * The patch advisor: who moved since the patch (public win
 * rate and pick rate, before and since), and a box to ask about any change.
 * Each question goes to an agent that looks it up in Valve's notes and the
 * numbers before answering; the lookups show as they happen.
 */

type Lang = 'en' | 'zh' | 'ru' | 'es';
type Bi = Record<Lang, string>;

const T = {
  title: { en: 'Patch {v} advisor', zh: '{v} 版本顾问', ru: 'Советник по патчу {v}', es: 'Asesor del parche {v}' },
  releases: { en: 'Notes from', zh: '更新日志：', ru: 'Патчноуты:', es: 'Notas de' },
  sub: {
    en: 'Select a hero to ask what changed.',
    zh: '点英雄，问这次改动。',
    ru: 'Выберите героя, чтобы спросить об изменениях.',
    es: 'Elige un héroe para preguntar qué cambió.',
  },
  filter: { en: 'Compare heroes by', zh: '对比指标', ru: 'Сравнить героев по', es: 'Comparar héroes por' },
  all: { en: 'All', zh: '全部', ru: 'Все', es: 'Todo' },
  win: { en: 'Win rate', zh: '胜率', ru: 'Винрейт', es: 'Victorias' },
  pick: { en: 'Pick rate', zh: '出场率', ru: 'Пикрейт', es: 'Elecciones' },
  jump: { en: 'Go to questions', zh: '直接提问', ru: 'К вопросам', es: 'Ir a preguntas' },
  retry: { en: 'Reload data', zh: '重新加载数据', ru: 'Загрузить снова', es: 'Recargar datos' },
  resend: { en: 'Retry question', zh: '重新提问', ru: 'Повторить вопрос', es: 'Reintentar pregunta' },
  loading: { en: 'Loading match data…', zh: '正在加载比赛数据…', ru: 'Загрузка данных матчей…', es: 'Cargando datos de partidas…' },
  sample: { en: '{b} matches before · {a} since', zh: '补丁前 {b} 场 · 补丁后 {a} 场', ru: '{b} матчей до · {a} после', es: '{b} partidas antes · {a} después' },
  winUp: { en: 'Win rate up', zh: '胜率上升', ru: 'Рост винрейта', es: 'Sube tasa de victoria' }, winDown: { en: 'Win rate down', zh: '胜率下降', ru: 'Падение винрейта', es: 'Baja tasa de victoria' },
  pickUp: { en: 'Picked more', zh: '出场率上升', ru: 'Пикают чаще', es: 'Más elegido' }, pickDown: { en: 'Picked less', zh: '出场率下降', ru: 'Пикают реже', es: 'Menos elegido' },
  hero: { en: 'Hero', zh: '英雄', ru: 'Герой', es: 'Héroe' }, before: { en: 'Before', zh: '补丁前', ru: 'До', es: 'Antes' }, after: { en: 'Since', zh: '补丁后', ru: 'После', es: 'Después' }, change: { en: 'Change', zh: '变化', ru: 'Изм.', es: 'Cambio' },
  windows: { en: 'Before: {b0} – {b1} ({bd} days). Since: {a0} – {a1} ({ad} days). All brackets, public matches. A few days of a new patch: these will move.', zh: '补丁前：{b0} 至 {b1}（{bd} 天）；补丁后：{a0} 至 {a1}（{ad} 天）。全部分段的路人局。新版本才几天，数字还会变。', ru: 'До: {b0} – {b1} ({bd} дн.). После: {a0} – {a1} ({ad} дн.). Все ранги, паблики. В начале патча цифры ещё будут меняться.', es: 'Antes: {b0} – {b1} ({bd} días). Después: {a0} – {a1} ({ad} días). Todos los rangos, partidas públicas. En los primeros días de un parche estos números aún cambian.' },
  credit: { en: 'Data: STRATZ', zh: '数据：STRATZ', ru: 'Данные: STRATZ', es: 'Datos: STRATZ' },
  notes: { en: 'Valve\'s {v} notes', zh: '{v} 官方更新日志', ru: 'Патчноут {v} от Valve', es: 'Notas de Valve ({v})' },
  wiki: { en: 'Dota 2 Wiki', zh: '刀塔百科', ru: 'Dota 2 Wiki', es: 'Dota 2 Wiki' },
  askHero: { en: 'What did {v} change for {h}, and how did its win rate and pick rate move?', zh: '{h}在 {v} 改了什么？胜率和出场率怎么变了？', ru: 'Что изменили у {h} в {v} и как изменились его винрейт и пикрейт?', es: '¿Qué cambió {v} para {h}, y cómo se movieron su tasa de victoria y de elección?' },
  askAbout: { en: 'Ask about {h}', zh: '问问{h}', ru: 'Спросить про {h}', es: 'Preguntar por {h}' },
  chat: { en: 'Ask the advisor', zh: '问顾问', ru: 'Спросить советника', es: 'Preguntar al asesor' },
  log: { en: 'Conversation with the advisor', zh: '与顾问的对话', ru: 'Диалог с советником', es: 'Conversación con el asesor' },
  placeholder: { en: 'e.g. Which carries got stronger at my rank (Legend)?', zh: '例如：传奇分段哪些大哥变强了？', ru: 'Напр.: Какие керри стали сильнее на ранге Легенда?', es: 'p. ej. ¿Qué carries se volvieron más fuertes en mi rango (Leyenda)?' },
  send: { en: 'Ask', zh: '提问', ru: 'Спросить', es: 'Preguntar' }, stop: { en: 'Stop', zh: '停止', ru: 'Стоп', es: 'Detener' },
  you: { en: 'You', zh: '你', ru: 'Вы', es: 'Tú' }, advisor: { en: 'Advisor', zh: '顾问', ru: 'Советник', es: 'Asesor' },
  thinking: { en: 'Thinking…', zh: '思考中…', ru: 'Думаю…', es: 'Pensando…' },
  suggest: { en: 'Try asking', zh: '可以这样问', ru: 'Попробуйте спросить', es: 'Prueba a preguntar' },
  own: { en: 'Ask your own question…', zh: '自己提问…', ru: 'Задать свой вопрос…', es: 'Haz tu propia pregunta…' },
  tooLong: { en: 'Keep the question under 500 characters.', zh: '问题请控制在 500 字以内。', ru: 'Сократите вопрос до 500 символов.', es: 'Mantén la pregunta por debajo de 500 caracteres.' },
  rate: { en: 'Too many questions — wait a minute and try again.', zh: '提问太频繁了，请稍等一分钟再试。', ru: 'Слишком много вопросов — подождите минуту и попробуйте снова.', es: 'Demasiadas preguntas — espera un minuto e inténtalo de nuevo.' },
  busy: { en: 'The advisor is at capacity right now. Try again in a few minutes.', zh: '顾问现在忙不过来，过几分钟再试。', ru: 'Советник сейчас перегружен. Попробуйте через пару минут.', es: 'El asesor está al límite ahora mismo. Inténtalo en unos minutos.' },
  off: { en: 'The advisor cannot answer right now. The numbers on the left are still current.', zh: '顾问暂时无法回答。左侧的数字仍然是最新的。', ru: 'Советник сейчас недоступен. Статистика слева по-прежнему актуальна.', es: 'El asesor no puede responder ahora mismo. Los datos de la izquierda siguen actualizados.' },
  failed: { en: 'No answer came back. Try again.', zh: '没有拿到回答，请重试。', ru: 'Ответ не пришёл. Попробуйте снова.', es: 'No llegó respuesta. Inténtalo de nuevo.' },
  unverified: { en: 'Not found in the notes or the numbers, treat with care:', zh: '以下内容在更新日志和数据里没有查到，请谨慎看待：', ru: 'Не найдено в патчноутах или статистике, проверяйте осторожно:', es: 'No encontrado en las notas ni en los datos, tómalo con cautela:' },
  noData: { en: 'The numbers could not be loaded.', zh: '数据没有加载出来。', ru: 'Не удалось загрузить данные.', es: 'No se pudieron cargar los datos.' },
  oldNumbers: { en: 'These numbers are from before and after {n}, not yet {m}.', zh: '这些数字是 {n} 前后的，还不是 {m} 的。', ru: 'Эти цифры собраны вокруг патча {n}, ещё не {m}.', es: 'Estos números son de antes y después de {n}, todavía no de {m}.' },
} as const;

const SUGGEST: Bi[] = [
  { en: 'Who got stronger and who got weaker since the patch?', zh: '这个版本谁变强了，谁变弱了？', ru: 'Кто стал сильнее, а кто слабее после патча?', es: '¿Quién se fortaleció y quién se debilitó desde el parche?' },
  { en: 'What are the biggest general changes, and what do they mean for how I play?', zh: '最大的全局改动有哪些？对我的打法意味着什么？', ru: 'Какие главные общие изменения и как они влияют на игру?', es: '¿Cuáles son los mayores cambios generales y qué significan para mi forma de jugar?' },
  { en: 'Which heroes rose in win rate without being changed in the notes?', zh: '哪些英雄没被改动，胜率却涨了？', ru: 'У каких героев вырос винрейт, хотя их не меняли в патчноуте?', es: '¿Qué héroes subieron en tasa de victoria sin haber sido cambiados en las notas?' },
  { en: 'How do the new 7.42 items (Skypiercer, Caduceus, Consecrated Wraps) and Item Potency work?', zh: '7.42 新物品（破天之矛、双蛇杖、圣化护服）和物品威力/护盾机制怎么运作？', ru: 'Как работают новые предметы 7.42 (Skypiercer, Caduceus, Consecrated Wraps) и Item Potency?', es: '¿Cómo funcionan los nuevos objetos de 7.42 (Skypiercer, Caduceus, Consecrated Wraps) y Item Potency?' },
];

const TOOLS: Record<string, Bi> = {
  patch_overview: { en: 'Reading the patch at a glance', zh: '看版本总览', ru: 'Изучаю обзор патча', es: 'Leyendo el resumen del parche' },
  hero_patch: { en: 'Reading a hero\'s notes and numbers', zh: '查英雄的改动和数据', ru: 'Читаю изменения и статистику героя', es: 'Leyendo notas y datos del héroe' },
  meta_movers: { en: 'Ranking who moved most', zh: '排胜率和出场率的变化', ru: 'Сравниваю изменения винрейта и пикрейта', es: 'Ordenando quién se movió más' },
  item_patch: { en: 'Reading an item\'s notes', zh: '查物品改动', ru: 'Читаю изменения предмета', es: 'Leyendo notas del objeto' },
  general_changes: { en: 'Reading the general changes', zh: '查全局改动', ru: 'Читаю общие изменения', es: 'Leyendo cambios generales' },
  search_notes: { en: 'Searching the patch notes', zh: '搜索更新日志', ru: 'Ищу в патчноутах', es: 'Buscando en las notas del parche' },
  wiki_lookup: { en: 'Checking Dota 2 Wiki mechanics', zh: '查阅刀塔百科机制', ru: 'Проверяю механики в Dota 2 Wiki', es: 'Consultando mecánicas en Dota 2 Wiki' },
};
export function advisorStepLabel(step: ToolStep, lang: Lang): string {
  const base = TOOLS[step.tool]?.[lang] ?? step.tool;
  // The server names what the step is about; without a name the step is shown on its own, never with an engine key.
  return step.about ? `${base}${lang === 'zh' ? '：' : ': '}${step.about}` : base;
}

/** A share as a percentage with one decimal; a dash when the data has none. */
export const pct = (v: number | null | undefined) => (v == null ? '–' : `${(v * 100).toFixed(1)}%`);
/** A change in points of win rate, signed. */
export const points = (v: number | null | undefined) => (v == null ? '–' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}`);
/** How many times its earlier pick rate. */
export const times = (v: number | null | undefined) => (v == null ? '–' : `×${v.toFixed(2)}`);

function HeroIcon({ hero }: { hero: string }) {
  const icon = heroMiniIconUrl(hero);
  return icon ? <SafeImg src={icon} alt="" className="pa-hero-icon" /> : null;
}

const Movers: React.FC<{ title: string; rows: MoverRow[]; by: 'win' | 'pick'; lang: Lang; version: string; onAsk: (q: string) => void; tone: 'up' | 'down' }> = ({ title, rows, by, lang, version, onAsk, tone }) => (
  <div className={`pa-movers is-${tone}`} tabIndex={0} role="region" aria-label={title}>
    <table>
      <caption>{title}</caption>
      <thead><tr><th scope="col">{T.hero[lang]}</th><th scope="col">{T.before[lang]}</th><th scope="col">{T.after[lang]}</th><th scope="col">{T.change[lang]}</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.hero}>
            <th scope="row">
              <button type="button" className="pa-hero" title={T.askAbout[lang].replace('{h}', r.name)}
                onClick={() => onAsk(T.askHero[lang].replace('{v}', version).replace('{h}', r.name))}>
                <HeroIcon hero={r.hero} />
                {r.name}
              </button>
            </th>
            <td>{pct(by === 'win' ? r.win_rate_before : r.pick_rate_before)}</td>
            <td>{pct(by === 'win' ? r.win_rate_after : r.pick_rate_after)}</td>
            <td className={`pa-delta is-${tone}`}>{by === 'win' ? points(r.win_rate_change_in_points) : times(r.pick_rate_times)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

type Turn = AgentChatTurn;
type SendSource = 'manual' | 'hero' | 'suggestion' | 'retry';

export const PatchAdvisor: React.FC<{ lang: Lang; version: string; notesUrl: string; pageHeading?: boolean }> = ({
  lang, version: shipped, notesUrl: shippedNotes, pageHeading = false,
}) => {
  const Title = pageHeading ? 'h1' : 'h2';
  const [filter, setFilter] = useState<'all' | 'win' | 'pick'>('all');
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<PatchOverview | null | 'failed'>(null);
  // The server's notes follow Valve's newest release (7.42a); the version this build shipped with until it answers.
  const overview = data && data !== 'failed' ? data : null;
  const byokSupported = overview ? overview.byok_supported === true : true;
  const version = overview?.patch ?? shipped;
  const notesUrl = overview?.notes ?? shippedNotes;
  const releases = overview?.releases ?? [];
  const t = (b: Bi) => b[lang].replace(/\{v\}/g, version);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [note, setNote] = useState<string | null>(null);
  // Keep the example questions usable before people open the composer.
  const [open, setOpen] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const abortReason = useRef<'stop' | 'reset' | null>(null);
  const reqIdRef = useRef(0);
  const draftVersionRef = useRef(0);
  const inFlightRef = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const busy = turns.some((x) => x.pending);
  const updateDraft = (next: string) => {
    draftVersionRef.current += 1;
    setDraft(next);
  };

  useEffect(() => {
    const ac = new AbortController();
    setData(null);
    fetchPatchOverview(lang, ac.signal)
      .then(value => { if (!ac.signal.aborted) setData(value); })
      .catch(() => { if (!ac.signal.aborted) setData('failed'); });
    return () => ac.abort();
  }, [lang, attempt]);
  // Leaving the page (or switching language, which starts another conversation) cancels the answer being worked on.
  useEffect(() => () => {
    reqIdRef.current += 1;
    inFlightRef.current = false;
    abortReason.current = 'reset';
    abort.current?.abort();
  }, []);
  useEffect(() => {
    reqIdRef.current += 1;
    inFlightRef.current = false;
    abortReason.current = 'reset';
    abort.current?.abort();
    abort.current = null;
    setTurns([]);
    setNote(null);
  }, [lang]);
  useEffect(() => { if (open && turns.length === 0) input.current?.focus(); }, [open, turns.length]);
  useEffect(() => {
    const el = logRef.current;
    if (el && turns.length > 0) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const patch = (fn: (last: Turn) => Turn) => setTurns((prev) => prev.map((x, i) => (i === prev.length - 1 ? fn(x) : x)));

  const errorCopy = (code?: string, status?: number) => {
    const message = chatFailure(code);
    if (message) return message;
    if (code === 'unavailable') return T.off;
    if (status === 429) return T.rate;
    if (status === 503) return T.busy;
    return T.failed;
  };

  async function send(text: string, options: { source: SendSource; retryIndex?: number }) {
    const { source, retryIndex } = options;
    const question = text.trim();
    if (!question || busy || inFlightRef.current) return;
    if (question.length > 500) { setNote(t(T.tooLong)); return; }
    setNote(null);
    const rawManualDraft = source === 'manual' ? text : null;
    let clearedDraftVersion: number | null = null;
    const history: ChatTurn[] = turns.slice(0, retryIndex)
      .filter((x) => x.a && !x.error)
      .slice(-6)
      .map((x) => ({
        q: x.q,
        a: x.a,
        clean: (x.unverified ?? []).length === 0,
        ...(x.turn_manifest ? { turn_manifest: x.turn_manifest } : {}),
      }));
    inFlightRef.current = true;
    // The stream writer owns the last row. Replace a blocked last question
    // in place. An earlier question must not discard newer answers or drafts.
    setTurns((prev) => [
      ...(retryIndex === prev.length - 1 ? prev.slice(0, -1) : prev),
      { q: question, a: '', steps: [], pending: true },
    ]);
    if (source === 'manual') {
      draftVersionRef.current += 1;
      clearedDraftVersion = draftVersionRef.current;
      setDraft('');
    }
    const myReqId = ++reqIdRef.current;
    abortReason.current = null;
    const ac = new AbortController(); abort.current = ac;
    const isLive = () => reqIdRef.current === myReqId && !ac.signal.aborted;
    let sawDone = false;
    let sawError = false;
    try {
      await askAdvisor({ lang, question, history }, {
        onStep: (step) => { if (isLive()) patch((x) => ({ ...x, steps: [...x.steps, step] })); },
        onDelta: (delta) => { if (isLive()) patch((x) => ({ ...x, a: x.a + delta })); },
        onReplace: (a, unverified) => { if (isLive()) patch((x) => ({ ...x, a, unverified: unverified.map((u) => u.text) })); },
        onText: (a, unverified) => { if (isLive()) patch((x) => ({ ...x, a, unverified: unverified.map((u) => u.text) })); },
        onManifest: (turn_manifest) => { if (isLive()) patch((x) => ({ ...x, turn_manifest })); },
        onDone: () => { if (isLive()) sawDone = true; },
        onError: (errCode, retryAfterSec) => {
          if (!isLive()) return;
          sawError = true;
          const isByokErr = typeof errCode === 'string' && errCode.startsWith('byok_');
          patch((x) => ({
            ...x,
            error: t(errorCopy(errCode)),
            limit: modelLimit(errCode, retryAfterSec),
            ...(isByokErr ? { refused: 'refused' as const } : {}),
          }));
        },
      }, ac.signal, { allowByok: byokSupported });
      if (reqIdRef.current !== myReqId) return;
      if (ac.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (!sawDone && !sawError) {
        // Stream terminated before `{done}`: never persist an unverified half-streamed draft as a final answer.
        patch((x) => ({ ...x, a: '', unverified: undefined, pending: false, error: t(T.failed) }));
      } else {
        patch((x) => ({ ...x, pending: false, error: x.a || x.error ? x.error : t(T.failed) }));
      }
    } catch (e) {
      if (reqIdRef.current !== myReqId) return;
      const aborted = (e as Error).name === 'AbortError' || ac.signal.aborted;
      if (aborted) {
        const reason = abortReason.current;
        abortReason.current = null;
        const previous = source === 'retry' && retryIndex != null && retryIndex === turns.length - 1 ? turns[retryIndex] : null;
        if (previous) patch(() => previous);
        else setTurns((prev) => prev.filter((x, i) => i !== prev.length - 1 || !x.pending));
        if (reason === 'stop') {
          if (source === 'manual') {
            setOpen(true);
            if (rawManualDraft != null && draftVersionRef.current === clearedDraftVersion) {
              updateDraft(rawManualDraft);
            }
            setNote(null);
            requestAnimationFrame(() => input.current?.focus());
            input.current?.focus();
          } else {
            setNote(null);
          }
        }
        return;
      }
      const errCode = e instanceof AgentApiError ? e.code : undefined;
      const errStatus = e instanceof AgentApiError ? e.status : undefined;
      const copy = errorCopy(errCode, errStatus);
      const isByokErr = typeof errCode === 'string' && errCode.startsWith('byok_');
      const refused = e instanceof AgentApiError && (e.status === 429 || e.status === 503 || isByokErr || e.code === 'unavailable')
        ? (e.code === 'caller_daily_cap' ? 'caller_daily' as const : e.code === 'daily_cap' ? 'daily' as const : 'refused' as const)
        : undefined;
      const limit = modelLimit(errCode, e instanceof AgentApiError ? e.retryAfterSec : undefined);
      patch((x) => ({ ...x, pending: false, error: t(copy), refused, limit }));
    } finally {
      if (abort.current === ac) {
        abort.current = null;
        inFlightRef.current = false;
      }
    }
  }
  const stop = () => {
    abortReason.current = 'stop';
    abort.current?.abort();
  };
  const scrollToChat = () => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    chatRef.current?.scrollIntoView?.({ behavior: reduce ? 'instant' : 'smooth', block: 'nearest' });
  };
  const openQuestion = () => {
    setOpen(true);
    input.current?.focus({ preventScroll: true });
    scrollToChat();
  };
  const ask = (q: string, source: 'hero' | 'suggestion') => {
    if (source === 'hero' && typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 960px)').matches) {
      scrollToChat();
    }
    if (busy || inFlightRef.current) { input.current?.focus(); return; }
    void send(q, { source });
  };
  const askMover = (q: string) => ask(q, 'hero');
  const showForm = open || turns.length > 0;

  const ready = overview;
  const w = ready?.numbers;
  return (
    <section className="pa" aria-labelledby="pa-title">
      <header className="pa-head ink-mast">
        <div className="ink-mast-copy pa-intro">
          <Title id="pa-title">{T.title[lang].split(/(\{v\})/).map((part, i) => (part === '{v}' ? <span key={i} className="pa-ver">{version}</span> : part))}</Title>
          <button className="pa-jump" type="button" onClick={openQuestion}>
            {t(T.jump)} <span aria-hidden="true">↓</span>
          </button>
          <p>{t(T.sub)}</p>
          {releases.length > 1 && (
            <p className="pa-muted pa-releases">
              {t(T.releases)}{' '}
              {releases.map((r, i) => (
                <React.Fragment key={r.version}>
                  {i > 0 && ' + '}
                  <a href={r.url} target="_blank" rel="noreferrer">{r.version} ↗</a>
                </React.Fragment>
              ))}
            </p>
          )}
        </div>
        <InkScene subject="magus" />
      </header>
      <div className="pa-body">
        <div className="pa-data">
          {data === null && <p className="pa-muted" role="status">{t(T.loading)}</p>}
          {data === 'failed' && (
            <div className="pa-failed">
              <p role="status">{t(T.noData)}</p>
              <button className="pa-btn" type="button" onClick={() => setAttempt(n => n + 1)}>{t(T.retry)}</button>
            </div>
          )}
          {ready && (
            <>
              {w?.numbers_patch && ready.major_patch && w.numbers_patch !== ready.major_patch && (
                <p className="pa-old-numbers">{t(T.oldNumbers).replace('{n}', w.numbers_patch).replace('{m}', ready.major_patch)}</p>
              )}
              <div className="pa-toolbar">
                <div className="pa-filters" role="group" aria-label={t(T.filter)}>
                  {(['all', 'win', 'pick'] as const).map(key => (
                    <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{t(T[key])}</button>
                  ))}
                </div>
                {w?.matches?.before_the_patch != null && w.matches.since_the_patch != null && (
                  <span>{t(T.sample).replace('{b}', w.matches.before_the_patch.toLocaleString(lang)).replace('{a}', w.matches.since_the_patch.toLocaleString(lang))}</span>
                )}
              </div>
              <div className="pa-grid">
                {filter !== 'pick' && <Movers title={t(T.winUp)} rows={ready.win_rate_rose_most} by="win" tone="up" lang={lang} version={version} onAsk={askMover} />}
                {filter !== 'pick' && <Movers title={t(T.winDown)} rows={ready.win_rate_fell_most} by="win" tone="down" lang={lang} version={version} onAsk={askMover} />}
                {filter !== 'win' && <Movers title={t(T.pickUp)} rows={ready.pick_rate_rose_most} by="pick" tone="up" lang={lang} version={version} onAsk={askMover} />}
                {filter !== 'win' && <Movers title={t(T.pickDown)} rows={ready.pick_rate_fell_most} by="pick" tone="down" lang={lang} version={version} onAsk={askMover} />}
              </div>
              {w && (
                <p className="pa-muted">
                  {t(T.windows).replace('{b0}', w.before_the_patch.from).replace('{b1}', w.before_the_patch.to).replace('{bd}', String(w.before_the_patch.days)).replace('{a0}', w.since_the_patch.from).replace('{a1}', w.since_the_patch.to).replace('{ad}', String(w.since_the_patch.days))}
                  {' '}<a href="https://stratz.com" target="_blank" rel="noreferrer">{t(T.credit)}</a> · <a href={notesUrl} target="_blank" rel="noreferrer">{t(T.notes)} ↗</a> · <a href="https://wiki.dota2.com.cn" target="_blank" rel="noreferrer">{t(T.wiki)} ↗</a>
                </p>
              )}
            </>
          )}
        </div>
        <div ref={chatRef} className="pa-chat" role="group" aria-label={t(T.chat)}>
          <div className="pa-chat-head">
            <span className="pa-chat-title">{t(T.chat)}</span>
          </div>
          {/* It scrolls once the conversation is long: reachable by keyboard, and announced as it grows. */}
          <div ref={logRef} className="pa-log" role="log" aria-label={t(T.log)} tabIndex={0}>
            {turns.length === 0 && (
              <div className="pa-suggest">
                <p>{t(T.suggest)}</p>
                {SUGGEST.map((s) => <button key={s.en} type="button" onClick={() => ask(s[lang], 'suggestion')}>{s[lang]}</button>)}
              </div>
            )}
            {turns.map((turn, i) => (
              <div key={i} className="pa-turn">
                <p className="pa-q"><span>{t(T.you)}</span>{turn.q}</p>
                <div className="pa-a">
                  <span>{t(T.advisor)}</span>
                  {turn.steps.length > 0 && <ol className="pa-steps">{turn.steps.map((s, j) => <li key={j} className={turn.pending && j === turn.steps.length - 1 ? 'is-live' : ''}>{advisorStepLabel(s, lang)}</li>)}</ol>}
                  {turn.pending && !turn.a && turn.steps.length === 0 && <p className="pa-muted">{t(T.thinking)}</p>}
                  {turn.a && (
                    <div className="pa-answer">
                      <CoachProse text={turn.a} lang={lang} />
                    </div>
                  )}
                  {turn.unverified && turn.unverified.length > 0 && <p className="pa-warn">{t(T.unverified)} {turn.unverified.join(', ')}</p>}
                  {turn.error && !turn.limit && <p className="pa-warn" role="alert">{turn.error}</p>}
                  {(turn.refused || turn.limit) && (
                    <OwnModelCallout
                      where="chat"
                      limit={turn.limit}
                      daily={turn.refused === 'daily'}
                      callerDaily={turn.refused === 'caller_daily'}
                      byokSupported={byokSupported}
                      onByokReady={() => void send(turn.q, { source: 'retry', retryIndex: i })}
                    />
                  )}
                  {turn.error && !turn.pending && i === turns.length - 1 && (
                    <button type="button" className="pa-btn" disabled={busy} onClick={() => void send(turn.q, { source: 'retry', retryIndex: i })}>{t(T.resend)}</button>
                  )}
                </div>
              </div>
            ))}
          </div>
          {!showForm && (
            <div className="pa-composer-prompt">
              <button type="button" className="pa-own" onClick={() => setOpen(true)}>
                <span className="pa-own-text">{t(T.own)}</span>
                <span className="pa-own-cta" aria-hidden="true">{t(T.send)}</span>
              </button>
            </div>
          )}
          {showForm && <form className="pa-form" onSubmit={(e) => { e.preventDefault(); void send(draft, { source: 'manual' }); }}>
            <textarea ref={input} value={draft} rows={2} maxLength={600} placeholder={t(T.placeholder)} aria-label={t(T.chat)}
              onChange={(e) => { updateDraft(e.target.value); if (note) setNote(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); void send(draft, { source: 'manual' }); } }} />
            {note && <p className="pa-warn" role="alert">{note}</p>}
            {busy
              ? <button key="stop" type="button" className="pa-btn" onClick={stop}>{t(T.stop)}</button>
              : <button key="send" type="submit" className="pa-btn is-primary" disabled={!draft.trim()}>{t(T.send)}</button>}
          </form>}
        </div>
      </div>
    </section>
  );
};
