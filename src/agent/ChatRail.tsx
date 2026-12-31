import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { AgentApiError, askAgent, type ChatTurn, type DeepReview, type ToolStep } from './api';
import { trackEvent } from '../services/analytics';
import { CoachProse } from '../coach/CoachProse';
import { OwnModelCallout } from '../coach/OwnModel';
import { modelLimit, type Limit } from '../coach/ModelLimit';
import { SafeImg } from '../coach/ui';
import { useCoachPreferences } from '../coach/coachStore';
import { heroRenderSrc } from '../coach/HeroCoachStage';
import { narrateToolStep, resolveCoachPersona } from '../../lib/agent/coachPersona.js';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { PanelToggleIcon } from './DotaIcons';

/**
 * The coach, beside the review. Each question goes to the agent, which looks
 * things up in the replay before answering; the lookups show as they happen.
 */

type Lang = 'en' | 'zh' | 'ru' | 'es';
export interface ChatContext { label: string; refs: string[] }
export interface ChatHandle {
  ask: (label: string, refs: string[]) => void;
  /** Ask this question now, as if typed and sent. False when the coach is still answering the last one. */
  send: (question: string, ctx?: ChatContext | null) => boolean;
  /** User must confirm a change from replay evidence to public match records. */
  prefill: (question: string) => void;
  /** Focus the chat composer (queues focus until panel opens when currently closed). */
  focus: () => void;
}

const MAX_WIRE_CHARS = 500;
const HIGHER_MODAL_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"], dialog[open]';
const DRAWER_FOCUSABLE = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const T = {
  title: { en: 'Ask the coach', zh: '问教练', ru: 'Спросить тренера', es: 'Pregunta al entrenador' },
  sub: { en: 'Ask about any fight, death, or build in this match — the coach checks the replay before answering.', zh: '本局任意团战、阵亡、出装都能直接问；教练会先查录像再回答，录像看不到的会直说。', ru: 'Спросите о любой драке, смерти или сборке — тренер сначала проверит реплей и ответит по фактам.', es: 'Pregunta por cualquier pelea, muerte o compra de esta partida: el entrenador consulta la repetición antes de responder.' },
  subWaiting: { en: 'The replay is parsed — you can ask about any death, fight, or build right now without waiting for the full review.', zh: '录像已就绪——无需等待完整复盘写完，现在就能直接追问任意阵亡、团战或出装。', ru: 'Реплей уже разобран — можно сразу спрашивать про любую смерть, драку или сборку, не дожидаясь полного отчёта.', es: 'La repetición ya está lista: puedes preguntar ahora mismo por cualquier muerte, pelea o compra sin esperar el análisis completo.' },
  placeholder: { en: 'Ask about this match, e.g. How should I have played the fight at 30:26?', zh: '直接问本局任意细节，例如：30:26 那波团我该怎么打？', ru: 'Спросите о матче, напр.: Как мне стоило сыграть драку на 30:26?', es: 'Pregunta sobre esta partida, p. ej.: ¿Cómo debí jugar la pelea del 30:26?' },
  send: { en: 'Ask', zh: '提问', ru: 'Спросить', es: 'Preguntar' },
  stop: { en: 'Stop', zh: '停止', ru: 'Стоп', es: 'Detener' },
  retry: { en: 'Retry', zh: '重试', ru: 'Повторить', es: 'Reintentar' },
  you: { en: 'You', zh: '你', ru: 'Вы', es: 'Tú' },
  coach: { en: 'Coach', zh: '教练', ru: 'Тренер', es: 'Entrenador' },
  thinking: { en: 'Thinking…', zh: '思考中…', ru: 'Думаю…', es: 'Pensando…' },
  about: { en: 'About', zh: '围绕', ru: 'О моменте', es: 'Sobre' },
  clear: { en: 'Clear', zh: '清除', ru: 'Очистить', es: 'Quitar' },
  tooLong: { en: 'Keep the question under 500 characters.', zh: '问题请控制在 500 字以内。', ru: 'Сократите вопрос до 500 символов.', es: 'Mantén la pregunta por debajo de 500 caracteres.' },
  tooLongWithRef: { en: 'With this moment attached, keep the question under {n} characters.', zh: '附带该时刻引用时，问题请控制在 {n} 字以内。', ru: 'С прикреплённым моментом сократите вопрос до {n} символов.', es: 'Con este momento adjunto, mantén la pregunta por debajo de {n} caracteres.' },
  charsLeft: { en: '{n} chars left', zh: '还可输入 {n} 字', ru: 'Осталось {n}', es: 'Quedan {n}' },
  charsOver: { en: '{n} chars over limit', zh: '超出 {n} 字', ru: 'Превышено на {n}', es: 'Te pasas por {n}' },
  rate: { en: 'Too many questions — wait a minute and try again.', zh: '提问太频繁了，请稍等一分钟再试。', ru: 'Слишком много вопросов — подождите минуту и попробуйте снова.', es: 'Demasiadas preguntas; espera un minuto e inténtalo de nuevo.' },
  byokInvalidKey: { en: 'DeepSeek rejected your API key (401/403). Check or replace it below.', zh: 'DeepSeek 拒绝了你的 API Key（401/403），请在下方检查或更换。', ru: 'DeepSeek отклонил ваш ключ API (401/403). Проверьте или замените его ниже.', es: 'DeepSeek rechazó tu clave API (401/403). Revísala o cámbiala abajo.' },
  byokRateLimited: { en: 'DeepSeek rate-limited your API key (429). Wait a moment and retry.', zh: '你的 DeepSeek Key 触发了上游限流（429），请稍等片刻后重试。', ru: 'DeepSeek ограничил частоту запросов для вашего ключа (429). Повторите чуть позже.', es: 'DeepSeek limitó la frecuencia de tu clave API (429). Espera un momento e inténtalo de nuevo.' },
  byokUnavailable: { en: 'DeepSeek API is temporarily unavailable. Try again shortly.', zh: 'DeepSeek 官方接口暂时不可用，请稍后重试。', ru: 'API DeepSeek временно недоступен. Попробуйте чуть позже.', es: 'La API de DeepSeek no está disponible temporalmente. Inténtalo en breve.' },
  busy: { en: 'The coach is at capacity right now. Try again in a few minutes.', zh: '教练现在忙不过来，过几分钟再试。', ru: 'Тренер сейчас перегружен. Попробуйте через пару минут.', es: 'El entrenador está saturado ahora mismo. Inténtalo en unos minutos.' },
  failed: { en: 'No answer came back. Try again.', zh: '没有拿到回答，请重试。', ru: 'Ответ не пришёл. Попробуйте снова.', es: 'No llegó ninguna respuesta. Inténtalo de nuevo.' },
  unverified: { en: 'Not found in the replay data, treat with care:', zh: '以下内容在录像数据里没有查到，请谨慎看待：', ru: 'Не найдено в данных реплея, отнеситесь с осторожностью:', es: 'No encontrado en los datos de la repetición; tómalo con cautela:' },
  suggest: { en: 'Try asking', zh: '可以这样问', ru: 'Попробуйте спросить', es: 'Prueba a preguntar' },
  collapse: { en: 'Collapse coach panel', zh: '收起教练栏', ru: 'Свернуть панель тренера', es: 'Contraer panel del entrenador' },
  closeDrawer: { en: 'Close coach drawer', zh: '关闭教练抽屉', ru: 'Закрыть панель тренера', es: 'Cerrar panel del entrenador' },
} as const;

export const TOOLS: Record<string, Record<Lang, string>> = {
  match_overview: { en: 'Reading the whole game', zh: '看整局概况', ru: 'Изучаю общую картину матча', es: 'Leyendo el resumen de la partida' },
  key_moments: { en: 'Finding key turning moments', zh: '找关键转折团战', ru: 'Ищу ключевые переломные моменты', es: 'Buscando momentos clave de inflexión' },
  death_context: { en: 'Looking at a death', zh: '查阵亡前的情况', ru: 'Разбираю обстоятельства смерти', es: 'Revisando una muerte' },
  ability_audit: { en: 'Checking every cast', zh: '查技能施放记录', ru: 'Проверяю применения способностей', es: 'Revisando cada lanzamiento' },
  skill_build: { en: 'Checking skill build and timings', zh: '查加点顺序与关键级数', ru: 'Проверяю порядок прокачки умений', es: 'Revisando el orden de habilidades y tiempos' },
  immunity_windows: { en: 'Checking spell-immunity windows', zh: '查技能免疫窗口', ru: 'Проверяю окна невосприимчивости к магии', es: 'Revisando ventanas de inmunidad a hechizos' },
  fight_report: { en: 'Checking teamfight setup & presence', zh: '看每波团战人数与状态', ru: 'Анализирую подготовку и участие в драках', es: 'Revisando presencia y estado en las peleas' },
  fight_timeline: { en: 'Replaying a fight', zh: '回放团战', ru: 'Восстанавливаю ход драки', es: 'Reconstruyendo una pelea' },
  game_state: { en: 'Checking 10-hero map state', zh: '查该秒全场十人状态', ru: 'Проверяю состояние всех героев на карте', es: 'Revisando el estado de los 10 héroes en el mapa' },
  item_timeline: { en: 'Checking item timings', zh: '查出装时间', ru: 'Проверяю тайминги предметов', es: 'Revisando tiempos de objetos' },
  hero_abilities: { en: 'Looking up ability data', zh: '查技能数据', ru: 'Проверяю параметры способностей', es: 'Consultando datos de habilidades' },
  pro_item_choices: { en: 'Comparing with pro builds', zh: '对照职业出装', ru: 'Сравниваю со сборками про-игроков', es: 'Comparando con compras profesionales' },
  lane_report: { en: 'Reading the lane', zh: '看对线期', ru: 'Анализирую линию', es: 'Analizando la fase de líneas' },
  tempo_report: { en: 'Reading who took the map, and when', zh: '看各阶段的推进和节奏', ru: 'Изучаю темп и контроль карты', es: 'Revisando el ritmo y control del mapa' },
  lineup_timing: { en: 'Checking which heroes win short or long games', zh: '查双方英雄在长局、短局的胜率', ru: 'Проверяю пики силы героев по длительности', es: 'Revisando el escalado por duración de partida' },
  build_check: { en: 'Checking the build against what killed you', zh: '核对出装和致死伤害', ru: 'Сверяю сборку с полученным уроном', es: 'Contrastando tus objetos con el daño recibido' },
  power_spikes: { en: 'Reading when each side became strong', zh: '看双方的强势期', ru: 'Ищу пики силы сторон', es: 'Revisando los picos de poder de cada bando' },
  window_report: { en: 'Reading when each side was ahead, and what it took', zh: '看双方的窗口期', ru: 'Смотрю окна преимущества команд', es: 'Revisando las ventanas de ventaja y objetivos' },
  farm_report: { en: 'Checking what the other side was doing', zh: '看对面同期在做什么', ru: 'Проверяю фарм и действия соперников', es: 'Revisando el farmeo y qué hacía el rival' },
  roshan_report: { en: 'Checking Roshan & Tormentor timings', zh: '查肉山与痛苦魔方记录', ru: 'Проверяю Рошана и Терзателей', es: 'Revisando tiempos de Roshan y Tormentor' },
  siege_report: { en: 'Checking tower & highground pushes', zh: '查推塔与高地攻防', ru: 'Анализирую осады вышек и хайграунда', es: 'Revisando empujes a torres y terreno elevado' },
  decision_points: { en: 'Checking post-fight & tower decisions', zh: '看赢团与拔塔后的决策转化', ru: 'Проверяю решения после драк и сноса вышек', es: 'Revisando decisiones tras peleas y torres' },
  ward_report: { en: 'Checking ward placements & dewards', zh: '查插眼与反眼记录', ru: 'Проверяю установку и снятие вардов', es: 'Revisando colocación y destrucción de wards' },
  macro_report: { en: 'Checking smokes, runes & buybacks', zh: '查开雾、神符与买活记录', ru: 'Проверяю смоки, руны и байбэки', es: 'Revisando Smokes, runas y buybacks' },
  save_report: { en: 'Checking ally saves & defensive casts', zh: '查救人技能与防御道具使用', ru: 'Проверяю спасения союзников', es: 'Revisando salvamentos y usos defensivos' },
  draft_and_timing: { en: 'Reading draft, lanes & scaling', zh: '看阵容分路与时长曲线', ru: 'Анализирую драфт и пики силы', es: 'Analizando el draft, las líneas y el escalado' },
  economy_and_tempo: { en: 'Reading economy, windows & map tempo', zh: '看经济窗口与全场节奏', ru: 'Изучаю экономику, окна и темп карты', es: 'Analizando economía, ventanas y ritmo del mapa' },
  item_analysis: { en: 'Checking build, timings & item benchmarks', zh: '核对出装时机与分段参照', ru: 'Сверяю сборку, тайминги и ориентиры', es: 'Revisando objetos, tiempos y referencias' },
  replay_query: { en: 'Inspecting raw replay events', zh: '查录像原始日志与轨迹', ru: 'Проверяю детальные события реплея', es: 'Inspeccionando eventos detallados de la repetición' },
  match_patch_data: { en: 'Checking patch-exact hero, ability & item data', zh: '查当前版本英雄、技能与物品数据', ru: 'Проверяю точные данные патча', es: 'Consultando datos exactos del parche' },
  mechanics_lookup: { en: 'Checking Dota 2 mechanics & interactions', zh: '查阅 Dota 2 机制与技能交互', ru: 'Проверяю механики и взаимодействия Dota 2', es: 'Consultando mecánicas e interacciones de Dota 2' },
  match_baselines: { en: 'Checking public rank & pro baselines', zh: '查公开对局与职业对位参照', ru: 'Сверяю статистику матчапов и про-сборок', es: 'Consultando referencias de enfrentamientos y profesionales' },
  reference_lookup: { en: 'Looking up patch & hero/item reference', zh: '查版本技能、物品与对位数据', ru: 'Сверяю справочник патча и героев', es: 'Consultando datos del parche, héroes y objetos' },
  web_search: { en: 'Searching the web', zh: '搜索网页资料', ru: 'Ищу в интернете', es: 'Buscando en la web' },
};
const WIKI_STEP_LABEL: Record<Lang, string> = {
  en: 'Checking Dota 2 Wiki mechanics',
  zh: '查阅刀塔百科机制',
  ru: 'Проверяю механики Dota 2 Wiki',
  es: 'Consultando mecánicas en Dota 2 Wiki',
};
const clockOf = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? `${Math.floor(n / 60)}:${String(Math.floor(n % 60)).padStart(2, '0')}` : String(v); };
export function stepLabel(step: ToolStep, lang: Lang): string {
  const base = TOOLS[step.tool]?.[lang] ?? step.tool;
  const a = step.args ?? {};
  if (step.tool === 'fight_timeline' && a.from != null && a.to != null) return `${base} ${clockOf(a.from)}–${clockOf(a.to)}`;
  if (step.tool === 'death_context' && a.index != null) return `${base} #${a.index}`;
  if (step.tool === 'web_search' && typeof a.query === 'string' && a.query.trim()) return `${base}: ${a.query.trim().slice(0, 60)}`;
  if ((step.tool === 'reference_lookup' && a.kind === 'wiki') || step.tool === 'mechanics_lookup') {
    const isWikiStep = (step.tool === 'reference_lookup' && a.kind === 'wiki') || a.source === 'wiki' || ['search', 'mechanic', 'table', 'list'].includes(String(a.mode ?? '').toLowerCase()) || a.table != null || a.section != null;
    const wikiBase = isWikiStep ? WIKI_STEP_LABEL[lang] : base;
    const sep = lang === 'zh' ? '：' : ': ';
    const mode = typeof a.mode === 'string' ? a.mode.trim().toLowerCase() : '';
    const cleanText = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 60) : '');
    const prettyKey = (v: unknown) => {
      const s = cleanText(v);
      if (!s) return '';
      return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(s) ? s.replace(/_/g, ' ') : s;
    };
    const q = cleanText(a.query);
    const tbl = a.table != null && String(a.table).trim() ? String(a.table).trim().slice(0, 24) : '';
    const hero = prettyKey(a.hero);
    const item = prettyKey(a.item);
    if (mode === 'interact') {
      const suffix = q || (lang === 'zh' ? '对局交互' : lang === 'ru' ? 'взаимодействия' : lang === 'es' ? 'interacciones' : 'interactions');
      return `${wikiBase}${sep}${suffix}`;
    }
    if (tbl) return `${wikiBase}${sep}#${tbl}`;
    if (q) return `${wikiBase}${sep}${q}`;
    if (item) return `${wikiBase}${sep}${item}`;
    if (hero && hero.toLowerCase() !== 'all') return `${wikiBase}${sep}${hero}`;
    return wikiBase;
  }
  return base;
}

const refSuffix = (ctx: ChatContext | null, about: boolean): string => (
  about && ctx && ctx.refs.length > 0 ? `\n(about ${ctx.refs.join(', ')})` : ''
);

interface Turn {
  id: number;
  q: string;
  a: string;
  steps: ToolStep[];
  pending: boolean;
  verified?: boolean;
  turn_manifest?: string;
  error?: string;
  unverified?: string[];
  refused?: 'refused' | 'daily' | 'caller_daily';
  limit?: Limit;
  context?: ChatContext | null;
  playhead?: Playhead;
  replayTime?: number;
  about?: boolean;
}

/** Lives only inside the mounted match and the current hero/language/model.
 * Switching between the board and the evidence view is still the same visit. */
export type MatchConversation = { turns?:Turn[]; draft?:string; point?:Playhead };

export interface Playhead {
  time: number;
  focus: string;
  /** Local row the viewer selected, including multiple actions in one tenth. */
  eventRef?: string;
}
type PromptChoice = {label:string; text:string};
type ReplayPrompt = PromptChoice & {point?:Playhead; choices?:PromptChoice[]};
export interface ReplayChat {
  cursor: () => Playhead | undefined;
  onStart: () => void;
  onAnswer: (time: number | undefined, at: Playhead | undefined) => void;
  onDismiss: () => void;
  onResume?: () => void;
  describe: (at:Playhead,limitedQuestion?:string) => string;
  revisit: (at:Playhead) => void;
  prompts?: (previous?:{playhead?:Playhead; time?:number}) => ReplayPrompt[];
  onPrepare?: () => void;
  answerLink?: (time:number, at:Playhead) => React.ReactNode;
  limitedReplay?: (at:Playhead,question:string) => React.ReactNode;
  placeholder: string;
}

export const ChatRail = forwardRef<ChatHandle, {
  matchId: string;
  hero: string;
  lang: Lang;
  suggestions: string[];
  replay?: ReplayChat;
  visit?: MatchConversation;
  sourceNote?: string;
  /** The model that wrote the review on screen, when not the default: it answers the questions too. */
  model?: string | null;
  /** Whether the server supports Web BYOK (`X-DeepSeek-Api-Key`). */
  byokSupported?: boolean;
  /** Signed browser-local BYOK review payload so stateless chat knows the user's BYOK review. */
  byokReview?: { review: DeepReview; sig: string } | null;
  /** True when the parsed trace is ready and Chat is unlocked before deep review completes. */
  waitingReview?: boolean;
  heroName?: string | null;
  heroImg?: string | null;
  open?: boolean;
  drawer?: boolean;
  onCollapse?: () => void;
  onJumpTime?: (sec: number) => void;
}>(({
  matchId,
  hero,
  lang,
  suggestions,
  replay,
  visit,
  sourceNote,
  model = null,
  byokSupported = true,
  byokReview = null,
  waitingReview = false,
  heroName = null,
  heroImg = null,
  open = true,
  drawer = false,
  onCollapse,
  onJumpTime,
}, ref) => {
  const sessionKey = `${matchId}|${hero}|${lang}|${model ?? ''}`;
  const [sessionTurns, setSessionTurns] = useState<{ key: string; items: Turn[] }>(() => ({
    key: sessionKey,
    items: visit?.turns ?? [],
  }));
  const turns = sessionTurns.key === sessionKey ? sessionTurns.items : [];
  const setTurns = (updater: Turn[] | ((prev: Turn[]) => Turn[])) => {
    setSessionTurns((prev) => {
      const base = prev.key === sessionKey ? prev.items : [];
      const next = typeof updater === 'function' ? updater(base) : updater;
      return { key: sessionKey, items: next };
    });
  };
  const [draft, setDraft] = useState(visit?.draft ?? '');
  const [point, setPoint] = useState<Playhead|undefined>(visit?.point);
  const [intents,setIntents]=useState<ReplayPrompt>();
  const writing = useRef(draft);
  writing.current=draft;
  useEffect(()=>{
    if (!visit || sessionTurns.key!==sessionKey) return;
    visit.turns=turns.filter(turn=>!turn.pending);
    visit.draft=draft;
    visit.point=point;
  },[visit,sessionTurns,sessionKey,turns,draft,point]);
  const [context, setContext] = useState<ChatContext | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const abortReason = useRef<'stop' | 'reset' | null>(null);
  const reqIdRef = useRef(0);
  const turnIdRef = useRef(turns.reduce((max, x) => Math.max(max, x.id), 0));
  const pendingFocusRef = useRef(false);
  const asideRef = useRef<HTMLElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasDrawerOpenRef = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const t = (b: Record<Lang, string>) => b[lang];
  const busy = turns.some((x) => x.pending);
  const runtime = useDota2AiRuntime();
  const { coachId } = useCoachPreferences('pvp');
  const activePersona = resolveCoachPersona(coachId, { matchHeroKey: hero, matchHeroName: heroName, lang, surface: 'pvp' });

  const prevSessionRef = useRef(sessionKey);

  // Isolate chat session across match, hero, language, and model changes:
  // abort any in-flight SSE, bump monotonic reqId so late frames/errors are ignored, and discard the old conversation.
  useEffect(() => {
    if (prevSessionRef.current === sessionKey) return;
    prevSessionRef.current = sessionKey;
    reqIdRef.current += 1;
    abortReason.current = 'reset';
    abort.current?.abort();
    abort.current = null;
    setSessionTurns({ key: sessionKey, items: [] });
    setDraft('');
    setIntents(undefined);
    setPoint(undefined);
    setContext(null);
    setNote(null);
  }, [sessionKey]);

  // Leaving the page cancels any answer being worked on so the server stops lookups & model calls.
  useEffect(() => () => {
    reqIdRef.current += 1;
    abortReason.current = 'reset';
    abort.current?.abort();
  }, []);

  // Trap Tab/Shift+Tab, close on Escape, and restore opener focus when the narrow coach drawer opens/closes.
  useEffect(() => {
    const isDrawerOpen = Boolean(drawer && open);
    if (!isDrawerOpen) {
      if (wasDrawerOpenRef.current) {
        wasDrawerOpenRef.current = false;
        const prev = previousFocusRef.current;
        previousFocusRef.current = null;
        if (prev && prev.isConnected) prev.focus();
      }
      return undefined;
    }
    if (!wasDrawerOpenRef.current) {
      const active = document.activeElement;
      previousFocusRef.current = active instanceof HTMLElement && !asideRef.current?.contains(active) ? active : null;
      wasDrawerOpenRef.current = true;
      const box = asideRef.current;
      if (box && (!active || !box.contains(active))) {
        (input.current ?? box.querySelector<HTMLElement>(DRAWER_FOCUSABLE))?.focus();
      }
    }
    const onKey = (e: KeyboardEvent) => {
      const box = asideRef.current;
      if (!box) return;
      // Suspend drawer trap & Escape close while a higher-level modal dialog (e.g. QuickJump, AccountSettingsModal) is open.
      const hasHigherModal = Array.from(document.querySelectorAll<HTMLElement>(HIGHER_MODAL_SELECTOR))
        .some((el) => !box.contains(el) && !el.hidden && el.getAttribute('aria-hidden') !== 'true');
      if (hasHigherModal) return;
      if (e.key === 'Escape' && onCollapse) {
        e.preventDefault();
        onCollapse();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusables = Array.from(box.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE))
        .filter((el) => el.tabIndex >= 0 && el.getAttribute('aria-hidden') !== 'true');
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (!active || active === first || !box.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (!active || active === last || !box.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer, open, onCollapse]);

  // Restore opener focus if the drawer unmounts while open.
  useEffect(() => () => {
    if (wasDrawerOpenRef.current) {
      wasDrawerOpenRef.current = false;
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) prev.focus();
    }
  }, []);

  // Focus composer once drawer opens after an external `ask()` call (e.g. clicking "Ask about this" or FightStrip Enter).
  useEffect(() => {
    if (open && pendingFocusRef.current) {
      pendingFocusRef.current = false;
      input.current?.focus();
    }
  }, [open]);

  // Keep the latest message / lookup step in view inside the chat log container without scrolling the page.
  useEffect(() => {
    const el = logRef.current;
    if (el && turns.length > 0 && open) el.scrollTop = el.scrollHeight;
  }, [turns,open]);

  // The latest `send` for the handle below: it closes over the turns so far.
  const sendRef = useRef<(text: string, ctx?: ChatContext | null) => void>(() => {});
  const busyRef = useRef(false);
  // A suggestion is a local draft. Selecting an intent must neither open
  // the phone keyboard nor attribute an intention to the player on its own.
  const prepare=(prompt:ReplayPrompt)=>{
    if (!replay || busy || context || draft.trim() || prompt.text.length>MAX_WIRE_CHARS) return;
    replay.onPrepare?.();
    setIntents(prompt.choices?.length ? prompt : undefined);
    setDraft(prompt.text);
    setPoint(prompt.point);
    setNote(null);
  };
  useImperativeHandle(ref, () => ({
    ask: (label, refs) => {
      setIntents(undefined);
      setPoint(undefined);
      setContext({ label, refs });
      setNote(null);
      pendingFocusRef.current = true;
      input.current?.focus();
      input.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    },
    prefill: question => { setIntents(undefined); setPoint(undefined); setDraft(question); setNote(null); },
    send: (question, ctx = null) => {
      if (busyRef.current) { input.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); return false; }
      sendRef.current(question, ctx);
      input.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
      return true;
    },
    focus: () => {
      pendingFocusRef.current = true;
      input.current?.focus();
    },
  }), []);

  const patchTurn = (turnId: number, fn: (turn: Turn) => Turn) => {
    setTurns((prev) => prev.map((x) => (x.id === turnId ? fn(x) : x)));
  };

  const errorCopy = (code?: string, status?: number) => {
    if (code === 'byok_invalid_key') return T.byokInvalidKey;
    if (code === 'byok_rate_limited') return T.byokRateLimited;
    if (code === 'byok_unavailable') return T.byokUnavailable;
    if (status === 429) return T.rate;
    if (status === 503) return T.busy;
    return T.failed;
  };

  /** Execute one chat turn (new or in-place retry of a failed turn). */
  async function runTurn(opts: {
    text: string;
    about: boolean;
    ctx: ChatContext | null;
    replaceTurnId?: number;
  }) {
    const question = opts.text.trim();
    if (!question || busy) return;
    const usedContext = opts.about ? opts.ctx : null;
    const suffix = refSuffix(usedContext, opts.about);
    const maxChars = Math.max(0, MAX_WIRE_CHARS - suffix.length);
    if (question.length > maxChars) {
      setDraft(question);
      setNote(usedContext ? t(T.tooLongWithRef).replace('{n}', String(maxChars)) : t(T.tooLong));
      return;
    }
    setNote(null);
    const previous=opts.replaceTurnId==null ? undefined : turns.find(x=>x.id===opts.replaceTurnId);
    // Ordinary questions follow the clock at send. A deliberate reply to
    // a prior play keeps its visible, removable attachment through a scrub.
    const pinned=opts.about && replay ? point : undefined;
    const playhead = opts.replaceTurnId == null ? pinned ?? replay?.cursor() : previous?.playhead;
    replay?.onStart();
    // That a question was asked, never what: no text leaves in the event.
    trackEvent('chat_asked', { matchId, lang, hero });
    // The agent resolves the moment from the ref; the reader sees only their own words.
    const sent = `${question}${suffix}`;

    const historyPool = opts.replaceTurnId != null
      ? (() => {
        const idx = turns.findIndex((x) => x.id === opts.replaceTurnId);
        return idx >= 0 ? turns.slice(0, idx) : turns;
      })()
      : turns;
    const history: ChatTurn[] = historyPool
      .filter((x) => x.a && !x.error && x.verified === true)
      .slice(-6)
      .map((x) => ({
        q: x.q,
        a: x.a,
        clean: x.verified === true && (x.unverified ?? []).length === 0,
        ...(x.turn_manifest ? { turn_manifest: x.turn_manifest } : {}),
      }));

    let turnId: number;
    if (opts.replaceTurnId != null) {
      turnId = opts.replaceTurnId;
      patchTurn(turnId, (x) => ({
        ...x,
        q: question,
        playhead,
        a: '',
        steps: [],
        pending: true,
        verified: false,
        error: undefined,
        unverified: undefined,
        replayTime: undefined,
        refused: undefined,
        limit: undefined,
        context: usedContext,
        about: opts.about,
      }));
    } else {
      turnId = ++turnIdRef.current;
      setTurns((prev) => [
        ...prev,
        { id: turnId, q: question, playhead, a: '', steps: [], pending: true, verified: false, context: usedContext, about: opts.about },
      ]);
      if (opts.about) { setDraft(''); setPoint(undefined); setContext(null); setIntents(undefined); }
    }

    const myReqId = ++reqIdRef.current;
    abortReason.current = null;
    const ac = new AbortController();
    abort.current = ac;
    const discardPending=(stopped:boolean)=>{
      // A stopped retry must preserve the earlier question and its original
      // playhead, not refill the composer with a new, unpinned question.
      if(previous) patchTurn(turnId,()=>previous);
      else setTurns(prev=>prev.filter(x=>x.id!==turnId || x.verified===true));
      if(!stopped) return;
      if(!previous) {
        if (!writing.current.trim()) {
          setDraft(question);
          setPoint(pinned);
        }
        if(usedContext) setContext(cur=>cur ?? usedContext);
      }
      setNote(null);
      input.current?.focus();
    };
    let sawDone = false;
    let sawError = false;
    try {
      await askAgent(matchId, {
        hero,
        lang,
        question: sent,
        ...(playhead ? { playhead: { time: playhead.time, focus: playhead.focus } } : {}),
        ...(replay ? { resolve_replay_time: true } : {}),
        history,
        coach: coachId,
        ...(model ? { model } : {}),
        ...(byokReview ? { byok_review: byokReview.review, byok_review_sig: byokReview.sig } : {}),
      }, {
        onStep: (step) => {
          if (reqIdRef.current !== myReqId) return;
          patchTurn(turnId, (x) => ({ ...x, steps: [...x.steps, step] }));
        },
        onDelta: (delta) => {
          if (reqIdRef.current !== myReqId) return;
          patchTurn(turnId, (x) => ({ ...x, a: x.a + delta }));
        },
        onReplace: (a, unverified) => {
          if (reqIdRef.current !== myReqId) return;
          patchTurn(turnId, (x) => ({ ...x, a, unverified: unverified.map((u) => u.text) }));
        },
        onText: (a, unverified) => {
          if (reqIdRef.current !== myReqId) return;
          patchTurn(turnId, (x) => ({ ...x, a, unverified: unverified.map((u) => u.text) }));
        },
        onReplayTime: (replayTime) => {
          if (reqIdRef.current === myReqId) patchTurn(turnId, (x) => ({...x,replayTime}));
        },
        onManifest: (manifest) => {
          if (reqIdRef.current !== myReqId) return;
          patchTurn(turnId, (x) => ({ ...x, turn_manifest: manifest }));
        },
        onDone: () => {
          if (reqIdRef.current !== myReqId) return;
          sawDone = true;
        },
        onError: (errCode,retryAfterSec) => {
          if (reqIdRef.current !== myReqId) return;
          sawError = true;
          const isByokErr = typeof errCode === 'string' && errCode.startsWith('byok_');
          patchTurn(turnId, (x) => ({
            ...x,
            error: t(errorCopy(errCode)),
            limit: modelLimit(errCode,retryAfterSec),
            ...(isByokErr ? { refused: 'refused' as const } : {}),
          }));
        },
      }, ac.signal, { allowByok: byokSupported });
      if (reqIdRef.current !== myReqId) return;
      if (ac.signal.aborted && abortReason.current === 'stop') {
        abortReason.current = null;
        discardPending(true);
        return;
      }
      const finalized = sawDone && !sawError;
      patchTurn(turnId, (x) => ({
        ...x,
        pending: false,
        verified: finalized && Boolean(x.a),
        error: finalized && x.a ? x.error : (x.error ?? t(T.failed)),
      }));
    } catch (e) {
      if (reqIdRef.current !== myReqId) return;
      const aborted = (e as Error).name === 'AbortError' || ac.signal.aborted;
      if (aborted) {
        const reason = abortReason.current;
        abortReason.current = null;
        // Never retain an unverified mid-stream draft after Stop/abort: it has not passed server verifyText yet.
        discardPending(reason==='stop');
        return;
      }
      const errCode = e instanceof AgentApiError ? e.code : undefined;
      const errStatus = e instanceof AgentApiError ? e.status : undefined;
      const copy = errorCopy(errCode, errStatus);
      const isByokErr = typeof errCode === 'string' && errCode.startsWith('byok_');
      // Refused by this site's limits (or user's BYOK key failed): offer inline DeepSeek BYOK / DSH.
      const refused = e instanceof AgentApiError && (e.status === 429 || e.status === 503 || isByokErr || e.code === 'unavailable')
        ? (e.code === 'caller_daily_cap' ? 'caller_daily' as const : e.code === 'daily_cap' ? 'daily' as const : 'refused' as const)
        : undefined;
      const limit=modelLimit(errCode,e instanceof AgentApiError ? e.retryAfterSec : undefined);
      patchTurn(turnId, (x) => ({ ...x, pending: false, verified: false, error: t(copy), refused, limit }));
    }
  }

  /** `about`: false sends the words alone — a question that is not about the moment picked in the document. */
  const send = (text: string, about = true) => runTurn({ text, about, ctx: context });

  const stop = () => {
    abortReason.current = 'stop';
    abort.current?.abort();
  };

  // After every render: the handle above always reaches the turns and the pinned moment as they are now.
  useEffect(() => {
    sendRef.current = (text, ctx = null) => {
      const hasExplicitCtx = Boolean(ctx && ctx.refs.length > 0);
      void runTurn({ text, about: hasExplicitCtx, ctx: hasExplicitCtx ? ctx : null });
    };
    busyRef.current = busy;
  });

  const answered = useRef<Turn | null>(null);
  const last = turns.at(-1);
  useEffect(() => {
    if (!last || !last.verified || last.pending || last.error || answered.current === last) return;
    answered.current = last;
    if (!last.unverified?.length) replay?.onAnswer(last.replayTime, last.playhead);
  }, [last, replay]);
  const activeSuffix = refSuffix(context, true);
  const maxUserChars = Math.max(0, MAX_WIRE_CHARS - activeSuffix.length);
  const remaining = maxUserChars - draft.length;
  // Closing an answer restores the current frame as the subject. Keep
  // its choices independent of the old question in the resume button.
  const previous = open ? last : undefined;
  const starters = replay && !busy && !context && !intents && !draft.trim() &&
    (!previous || (previous.verified && !previous.unverified?.length && !previous.error))
    ? replay.prompts?.(previous ? {playhead:previous.playhead,time:previous.replayTime} : undefined) : null;

  return (
    <>
      {drawer && open && onCollapse && (
        <div className="ag-chat-backdrop" aria-hidden="true" onClick={onCollapse} />
      )}
      <aside ref={asideRef} id="coach-rail" className={`ag-chat${drawer ? ' is-drawer' : ''}${replay ? ' rd-rail' : ''}`} aria-label={t(T.title)}>
        {replay && open && <button type="button" className="rd-dismiss ag-chat-collapse" onClick={replay.onDismiss}>
          ← {{en:'Back to the replay',zh:'回到录像',ru:'К повтору',es:'Volver a la repetición'}[lang]}
        </button>}
        <header>
          <div className="ag-chat-head-row">
            <div className="ag-chat-title-wrap">
              <h2>{t(T.title)}</h2>
              <span className="hc-chat-pill" title={activePersona.archetype}>
                <img
                  className="hc-mentor-thumb"
                  src={heroRenderSrc(activePersona.heroKey, runtime.surface)}
                  alt=""
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                />
                <span>{activePersona.name}</span>
              </span>
            </div>
            <div className="ag-chat-head-tools">
              {heroName && (
                <span className="ag-chat-hero-pill">
                  {heroImg && <SafeImg src={heroImg} alt="" className="ag-chat-hero-img" />}
                  <span>{heroName}</span>
                </span>
              )}
              {onCollapse && (
                <button
                  type="button"
                  className="ag-chat-collapse"
                  aria-label={t(drawer ? T.closeDrawer : T.collapse)}
                  title={t(drawer ? T.closeDrawer : T.collapse)}
                  onClick={onCollapse}
                >
                  {drawer ? (
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M18 6 6 18M6 6l12 12" />
                    </svg>
                  ) : (
                    <PanelToggleIcon open={true} size={14} />
                  )}
                </button>
              )}
            </div>
          </div>
          <p>{sourceNote ?? t(waitingReview ? T.subWaiting : T.sub)}</p>
        </header>
        <div ref={logRef} hidden={Boolean(replay && !open)} className="ag-chat-log" role="log" tabIndex={0} aria-label={t(T.title)} aria-live="polite">
          {turns.length === 0 && suggestions.length > 0 && (
            <div className="ag-suggest">
              <p>{t(T.suggest)}</p>
              {suggestions.map((s) => <button key={s} type="button" onClick={() => void send(s)}>{s}</button>)}
            </div>
          )}
          {turns.map((turn) => (
            <div key={turn.id} className="ag-turn">
              <p className="ag-q"><span>{t(T.you)}</span>
                {turn.playhead && (replay || onJumpTime) && <span className="rd-pointers">
                <button type="button" className="rd-stamp"
                  onClick={()=>replay ? replay.revisit(turn.playhead!) : onJumpTime?.(turn.playhead!.time)}>
                  {replay ? replay.describe(turn.playhead,turn.q) : Math.floor(turn.playhead.time/60)+':'+String(Math.floor(turn.playhead.time%60)).padStart(2,'0')}
                </button>
                {turn.a && turn.verified && !turn.pending && !turn.error && !turn.unverified?.length && turn.replayTime!=null &&
                  replay?.answerLink?.(turn.replayTime,turn.playhead)}
                </span>}
                {turn.q}</p>
              <div className="ag-a">
                <span>{t(T.coach)}</span>
                {replay && turn.pending && <p className="rd-query" role="status">{turn.steps.length ? stepLabel(turn.steps[turn.steps.length-1],lang) : t(T.thinking)}</p>}
                {!replay && turn.pending && turn.steps.length > 0 && (() => {
                  const liveQuote = narrateToolStep(coachId, turn.steps[turn.steps.length - 1].tool, lang);
                  return liveQuote ? <p className="hc-live-note">{activePersona.name}: {liveQuote}</p> : null;
                })()}
                {turn.steps.length > 0 && <ol className="ag-steps">{turn.steps.map((s, j) => <li key={j} className={turn.pending && j === turn.steps.length - 1 ? 'is-live' : ''}>{stepLabel(s, lang)}</li>)}</ol>}
                {!replay && turn.pending && !turn.a && turn.steps.length === 0 && <p className="ag-none">{t(T.thinking)}</p>}
                {turn.a && (!replay || turn.verified) && (
                  <div className="ag-answer">
                    <CoachProse text={turn.a} onJumpTime={onJumpTime} lang={lang} />
                  </div>
                )}
                {turn.unverified && turn.unverified.length > 0 && <p className="ag-warn">{t(T.unverified)} {turn.unverified.join(', ')}</p>}
                {turn.limit && turn.playhead && replay?.limitedReplay?.(turn.playhead,turn.q)}
                {(turn.refused || turn.limit) && (
                  <OwnModelCallout
                    where="chat"
                    limit={turn.limit}
                    daily={turn.refused === 'daily'}
                    callerDaily={turn.refused === 'caller_daily'}
                    byokSupported={byokSupported}
                    matchId={matchId}
                    onByokReady={() => void runTurn({ text: turn.q, about: turn.about ?? true, ctx: turn.context ?? null, replaceTurnId: turn.id })}
                  />
                )}
                {turn.error && (
                  <div className="ag-chat-err-row">
                    {!turn.limit && <p className="ag-warn" role="alert">{turn.error}</p>}
                    <button
                      type="button"
                      className="ag-link ag-chat-retry"
                      disabled={busy}
                      onClick={() => void runTurn({ text: turn.q, about: turn.about ?? true, ctx: turn.context ?? null, replaceTurnId: turn.id })}
                    >
                      {t(T.retry)}
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
        {!open && replay?.onResume && last && <button type="button" className="rd-resume" onClick={replay.onResume}>
          <strong>{busy ? t(T.thinking) :
            {en:'Return to chat',zh:'回到对话',ru:'Вернуться в чат',es:'Volver al chat'}[lang]}</strong>
          <span dir="auto">{last.q}</span>
        </button>}
        {!!starters?.length && <div className="rd-starters">
          {starters.map(s=><button type="button" data-local-play="" key={s.label} aria-label={s.label}
            onClick={()=>prepare(s)}>{s.label}</button>)}
        </div>}
        <form className="ag-chat-form" onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
          {intents && replay && <div className="rd-intents" role="group" aria-label={intents.label}>
            <strong>{intents.label}</strong>
            {intents.choices?.map(c=><button key={c.label} type="button" data-local-play=""
              aria-pressed={draft===c.text} onClick={()=>setDraft(c.text===draft?'':c.text)}>{c.label}</button>)}
            <button type="button" data-local-play="" onClick={()=>{setIntents(undefined);setDraft('');setPoint(undefined);}}>
              {{en:'Cancel',zh:'取消',ru:'Отмена',es:'Cancelar'}[lang]}
            </button>
          </div>}
          {point && replay && <div className="ag-context rd-attachment">
            <button type="button" className="rd-stamp" onClick={()=>replay.revisit(point)}>{replay.describe(point)}</button>
            <button type="button" onClick={()=>{setPoint(undefined);setIntents(undefined);}}>{{
              en:'Use current frame',zh:'改用当前画面',ru:'Взять текущий кадр',es:'Usar el instante actual',
            }[lang]}</button>
          </div>}
          {context && (
            <p className="ag-context">
              {t(T.about)} <b>{context.label}</b>
              <button type="button" className="ag-link" onClick={() => { setContext(null); setNote(null); }}>{t(T.clear)}</button>
            </p>
          )}
          <textarea
            ref={input}
            value={draft}
            rows={replay ? 1 : 3}
            maxLength={600}
            placeholder={intents ? {
              en:'Or describe your idea…',zh:'也可以写下你当时的想法…',ru:'Или опиши свою идею…',es:'O explica tu idea…',
            }[lang] : replay?.placeholder ?? t(T.placeholder)}
            aria-label={t(T.title)}
            onChange={(e) => { setIntents(undefined); setDraft(e.target.value); if (!e.target.value.trim()) setPoint(undefined); if (note) setNote(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(draft); } }}
          />
          {note && <p className="ag-warn" role="alert">{note}</p>}
          <div className="ag-chat-form-foot">
            <span
              hidden={Boolean(replay && remaining > 60)} className={`ag-chat-count${remaining < 0 ? ' is-over' : remaining <= 60 ? ' is-low' : ''}`}
              aria-live="off"
            >
              {remaining >= 0
                ? t(T.charsLeft).replace('{n}', String(remaining))
                : t(T.charsOver).replace('{n}', String(-remaining))}
            </span>
            {busy
              ? <button type="button" className="ag-btn" onClick={stop}>{t(T.stop)}</button>
              : <button type="submit" className="ag-btn is-primary" disabled={!draft.trim()}>{t(T.send)}</button>}
          </div>
        </form>
      </aside>
    </>
  );
});
ChatRail.displayName = 'ChatRail';
