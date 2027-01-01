import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLang } from '../coach/ui';
import { useCoachPreferences } from '../coach/coachStore';
import { CoachProse } from '../coach/CoachProse';
import { AgentApiError, type AdvisorEvidence, type ToolStep } from '../agent/api';
import { askOnSurface } from '../agent/advisorClient';
import { ByokKeyBar } from '../coach/OwnModel';
import { captureModelChoice } from '../agent/byokStore';
import { LimitNotice, modelLimit, type Limit } from '../coach/ModelLimit';
import { getCachedGuide, type GuideSpec, type Hero, type View } from './api';
import { choicesFor, inrun, n5Meta, references } from './guide';
import { N5HeroDesk } from './N5HeroDesk';
import { GuideIcon, Icon, SourceLink, T, words } from './ui';

type QueueMode = 'solo' | 'party';
type StuckFocus = 'rooms' | 'second' | 'finale_encore';

interface AntiWarning {
  key: string;
  severity: string;
  title: string;
  reason: string;
  remedy: string;
}

interface GuideSection {
  key: string;
  title: string;
  body: string;
}

interface FollowUpTurn {
  q: string;
  a: string;
  evidence: AdvisorEvidence[];
  turn_manifest?: string;
}

const DEFAULT_POINTS = 40;
const DEFAULT_GOAL = 'balanced';
const DEFAULT_QUEUE: QueueMode = 'solo';
const DEFAULT_STUCK: StuckFocus = 'finale_encore';
const SLOT_KEYS = ['Q', 'W', 'E', 'R'];

const C = {
  cachedTag: words('Instant cache', '秒开缓存', 'Из кэша', 'Caché instantánea'),
  customTag: words('Tailored to your run', '本局定制', 'Под забег', 'Adaptada'),
  liveTag: words('Agent analyzing…', 'Agent 推演中…', 'Агент готовит…', 'Generando…'),
  dropsToggle: words('Rolled 3 souvenirs? Tailor this sheet', '刷到 3 选 1？勾选按本局定制', 'Выпали 3 сувенира? Под забег', '¿3 recuerdos? Adapta la ficha'),
  poolOpening: words('Opening souvenirs', '开局纪念品', 'Стартовые сувениры', 'Recuerdos iniciales'),
  poolFlex: words('Later / flex souvenirs', '后续 / 进阶纪念品', 'Поздние сувениры', 'Recuerdos posteriores'),
  dropsCount: words('selected', '已选', 'выбрано', 'sel.'),
  clearDrops: words('Clear', '清空', 'Сбросить', 'Limpiar'),
  rewriteBtn: words('Rewrite guide for my run', '按本局条件让 Agent 重写攻略', 'Переписать гайд под забег', 'Reescribir guía para mi partida'),
  resetDefault: words('Back to default guide', '恢复默认攻略', 'К базовому гайду', 'Volver a la guía base'),
  retryBtn: words('Generate guide again', '重新生成攻略', 'Повторить генерацию', 'Reintentar generación'),
  newGuide: words('Generate guide', '生成攻略', 'Создать гайд', 'Generar guía'),
  providerCost: words('Using your own model may incur charges.', '用自己的模型生成攻略可能产生费用。', 'Ваш провайдер может взимать плату за генерацию.', 'Tu proveedor puede cobrar por generar la guía.'),
  evidenceHead: words('Verified tool evidence', 'Agent 核验依据', 'Проверенные факты', 'Evidencia verificada'),
  dataDrawer: words(
    'Raw N5 Telemetry & Reference Drawer (25,790+ runs · Souvenirs · Sockets · Lv 1–15 · Antiques · 13 Clears)',
    '展开原始 N5 实测数据与速查（25,790+ 场统计 · 纪念品 / 孔位 / 逐级加点 / 古董配方 / 13 场录像）',
    'Исходная телеметрия N5 и справочник (25 790+ забегов · сувениры · гнёзда · прокачка · рецепты · 13 побед)',
    'Datos brutos de N5 y referencia (25.790+ partidas · recuerdos · ranuras · habilidades · recetas · 13 victorias)',
  ),
  index: words('Jump to a guide section', '攻略目录', 'Разделы гайда', 'Secciones de la guía'),
  openings: words('Start', '开局', 'Старт', 'Inicio'),
  build: words('Items', '出装', 'Сборка', 'Objetos'),
  skills: words('Skills', '加点', 'Навыки', 'Habilidades'),
  boss: words('Boss', '首领', 'Босс', 'Jefe'),
  secOpenings: words('Opening souvenirs', '开局纪念品', 'Стартовые сувениры', 'Recuerdos iniciales'),
  secBuild: words('6-Slot Endgame Build & Socket Plan', '终局 6 格出装与词条孔位', '6 слотов и план гнёзд', 'Build de 6 objetos y ranuras'),
  secTools: words('Socket tools gold priority', '强化工具花钱优先级', 'Приоритет инструментов гнёзд', 'Prioridad de herramientas'),
  secSkills: words('Skill Order & Core Augments', '加点与核心强化', 'Прокачка и усиления', 'Habilidades y mejoras'),
  secBoss: words('Exchange & Boss Rules', '局外点数与木偶王铁律', 'Обменник и правила боя', 'Intercambio y reglas de jefe'),
  badgeBest: words('Best', '首选', 'Лучший', 'Mejor'),
  badgePick: words('Pick', '本局必拿', 'Брать', 'Elegir'),
  badgeAlt: words('Alt', '备选', 'Запас', 'Altern.'),
  badgeAvoid: words('Skip', '避坑', 'Мимо', 'Evitar'),
  socketsUnit: words('sockets', '孔', 'гн.', 'ran.'),
  socketsUnknown: words('Sockets unknown', '孔数未记录', 'Гнёзда неизв.', 'Ranuras desc.'),
  earlyBuys: words('Early buys', '前期散件', 'Ранняя покупка', 'Inicio'),
  lv1to6: words('Lv 1–6', '前 6 级', 'Ур. 1–6', 'Nv 1–6'),
  survivalAlt: words('Extra lives option', '多命保底线', 'Вариант на жизни', 'Opción vidas'),
  survivorNote: words('Endgame items/augments reflect surviving runs', '终局装与词条含幸存者偏差', 'Итоговые предметы с ошибкой выжившего', 'Objetos finales con sesgo de supervivencia'),
  followHead: words('Follow up on this guide', '针对这份攻略追问', 'Уточнить по гайду', 'Preguntar sobre esta guía'),
  followPlaceholder: words(
    'Ask a quick follow-up (e.g. Act II Sven swap, Pogo vs Ditto gold?)…',
    '有细节疑问直接问（如：二幕斯温怎么换装？破烂王和复印哥怎么花钱？）',
    'Задай уточняющий вопрос (босс, замена предмета, NPC)…',
    'Pregunta un detalle (jefe, cambio de objeto, NPC)…',
  ),
  followSend: words('Ask', '追问', 'Спросить', 'Enviar'),
  followBusy: words('Checking…', '核验中…', 'Проверяю…', 'Consultando…'),
  unavailable: words(
    'The live Agent guide service is temporarily unavailable. Open the N5 Telemetry Drawer below for full real data, or retry.',
    'Agent 攻略服务暂时不可用，已为你展开下方的纯 N5 实测数据依据，也可点击重试或使用自有密钥。',
    'Сервис ИИ-гайда временно недоступен. Ниже открыта исходная телеметрия N5; можно также повторить запрос.',
    'El servicio de guía por agente no está disponible ahora. Abrimos abajo los datos reales de N5; también puedes reintentar.',
  ),
  rateLimited: words(
    'Too many live guide requests right now — wait a moment, use your own DeepSeek key, or inspect the N5 Telemetry Drawer below.',
    '当前实测攻略请求较频繁，请稍后再试；也可填写自有 DeepSeek Key 或展开下方纯 N5 实测数据。',
    'Слишком много запросов к ИИ-гайду — подождите немного, укажите свой DeepSeek Key или откройте телеметрию N5 ниже.',
    'Demasiadas solicitudes ahora mismo: espera un momento, usa tu clave DeepSeek o revisa los datos N5 abajo.',
  ),
  trapFatal: words('FATAL ANTI-SYNERGY', '致命负协同', 'ФАТАЛЬНАЯ АНТИ-СИНЕРГИЯ', 'ANTISINERGIA LETAL'),
  trapWarn: words('ANTI-SYNERGY', '负协同提醒', 'АНТИ-СИНЕРГИЯ', 'ANTISINERGIA'),
  noLifesteal: words(
    'Pool alert: Zero attack or spell lifesteal items in this hero’s shop/antique pool.',
    '物品池预警：该英雄商店与古董池中没有任何物理或法术吸血装，续航须靠保命装或队友。',
    'Пул героя: нет ни одного предмета на вампиризм — играй через сейвы и команду.',
    'Tienda del héroe: sin objetos de robo de vida; depende de defensas o aliados.',
  ),
  noSatanic: words(
    'Pool alert: No Satanic in pool. Available lifesteal:',
    '物品池预警：商店池没有撒旦之邪力，可用吸血装：',
    'Пул героя: нет Satanic. Доступный вампиризм:',
    'Tienda del héroe: sin Satanic. Robo de vida:',
  ),
  openHub: words('Bosses, NPCs & Exchange →', '首领 / NPC / 交易所 →', 'Боссы, NPC и обменник →', 'Jefes, NPC e Intercambio →'),
  openUpdates: words('Live feeds & patch notes', '攻略动态', 'Новости', 'Novedades'),
  codexFoot: words('Static encyclopedia:', '静态图鉴：', 'Энциклопедия:', 'Enciclopedia:'),
  codexName: words('Miluan Tujian', '迷乱奇境图鉴', 'Miluan Tujian', 'Miluan Tujian'),
  toolStep: words('Checking', '正在核验', 'Проверяю', 'Consultando'),
  contextChanged: words('Run setup changed — click to rewrite the sheet for this run.', '本局条件已变动，点击让 Agent 按当前条件重写攻略。', 'Параметры изменены — перепишите гайд под забег.', 'Cambió el contexto: reescribe la ficha.'),
};

const TOOL_LABELS: Record<string, { en: string; zh: string; ru: string; es: string }> = {
  pve_hero_guide: words('N5 telemetry & item sockets', 'N5 英雄实测与装备孔位', 'телеметрия N5 и гнёзда', 'datos N5 y ranuras'),
  pve_inrun_decisions: words('socket tools, NPCs & traps', '强化工具、NPC 与陷阱', 'инструменты, NPC и ловушки', 'herramientas, NPC y trampas'),
  pve_verified_clears: words('13 N5 clear replays', '13 场 N5 通关录像', '13 реплеев побед N5', '13 victorias N5'),
  pve_breakthrough_plan: words('Exchange & Cogliacci drills', '局外点数与木偶王演练', 'Обменник и Кольяччи', 'Intercambio y Cogliacci'),
  pve_souvenir_compare: words('souvenir tooltips & traps', '纪念品原版说明与负协同', 'описания сувениров', 'recuerdos y trampas'),
  pve_items_and_augments: words('antiques & augment scaling', '古董配方与强化分档', 'рецепты и усиления', 'recetas y mejoras'),
  pve_squad_analysis: words('squad roles & auras', '阵容职能与光环', 'роли и ауры команды', 'roles y auras'),
  submit_pve_guide: words('formatting battle sheet', '生成作战一图流', 'сборка шпаргалки', 'generando ficha'),
};

/** Split a Markdown guide fallback by `## ` headings into structured cards. */
export function parseGuideSections(markdown: string): GuideSection[] {
  const src = String(markdown ?? '').trim();
  if (!src) return [];
  const lines = src.split(/\r?\n/);
  const sections: GuideSection[] = [];
  let current: GuideSection | null = null;
  let preamble: string[] = [];

  for (const line of lines) {
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m) {
      if (current) {
        current.body = current.body.trim();
        sections.push(current);
      } else if (preamble.length) {
        const pre = preamble.join('\n').trim();
        if (pre) sections.push({ key: 'intro', title: '', body: pre });
        preamble = [];
      }
      current = { key: `sec-${sections.length}`, title: m[1].trim(), body: '' };
    } else if (current) {
      current.body += (current.body ? '\n' : '') + line;
    } else {
      preamble.push(line);
    }
  }
  if (current) {
    current.body = current.body.trim();
    sections.push(current);
  } else if (preamble.length) {
    const pre = preamble.join('\n').trim();
    if (pre) sections.push({ key: 'intro', title: '', body: pre });
  }
  return sections;
}

function sectionBadge(index: number, title: string): { num: string; highlight: boolean } {
  const isItems = /出装|词条|Socket|Augment|гнёзд|Build final|ranuras/i.test(title);
  return { num: String(index + 1).padStart(2, '0'), highlight: isItems };
}

function SocketPips({ count, unit, unknownLabel }: { count: number | null; unit: string; unknownLabel: string }) {
  if (count == null || count <= 0) {
    return <span className="mw-slot-sock-unknown">{unknownLabel}</span>;
  }
  const dots = Math.min(8, count);
  return (
    <span className="mw-pip-row" title={`${count} ${unit}`}>
      <span className="mw-pips" aria-hidden="true">
        {Array.from({ length: dots }, (_, i) => <i key={i} />)}
      </span>
      <b>{count}{unit}</b>
    </span>
  );
}

export function AgentGuideDesk({
  hero,
  roll,
  setRoll,
  points,
  goal,
  queueMode,
  stuckFocus,
  onResetRunContext,
  onView,
}: {
  hero: Hero;
  roll: string[];
  setRoll: (keys: string[] | ((current: string[]) => string[])) => void;
  points: number;
  goal: string;
  queueMode: QueueMode;
  stuckFocus: StuckFocus;
  onResetRunContext: () => void;
  onView: (view: View, desk?: 'bosses' | 'inrun' | 'exchange') => void;
}) {
  const { lang, L } = useLang();
  const { coachId } = useCoachPreferences('pve');
  const sheetId = React.useId();
  const summary = n5Meta.heroSummary(hero.key, lang)!;
  const choices = choicesFor(hero.key, lang);
  const sources = references(hero.key, lang);

  const isDefaultContext = (
    roll.length === 0
    && points === DEFAULT_POINTS
    && goal === DEFAULT_GOAL
    && queueMode === DEFAULT_QUEUE
    && stuckFocus === DEFAULT_STUCK
  );
  const currentSignature = `${hero.key}|${lang}|${roll.join(',')}|${points}|${goal}|${queueMode}|${stuckFocus}`;

  const [status, setStatus] = useState<'loading' | 'streaming' | 'ready' | 'error' | 'idle'>('loading');
  const [guideSpec, setGuideSpec] = useState<GuideSpec | null>(null);
  const [guideText, setGuideText] = useState('');
  const [evidence, setEvidence] = useState<AdvisorEvidence[]>([]);
  const [steps, setSteps] = useState<ToolStep[]>([]);
  const [isCached, setIsCached] = useState(false);
  const [isCustomGuide, setIsCustomGuide] = useState(false);
  const [manifest, setManifest] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | Limit | null>(null);
  const [loadedSignature, setLoadedSignature] = useState<string>('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  // Lightweight inline follow-up state tied to the current Agent guide
  const [followInput, setFollowInput] = useState('');
  const [followTurns, setFollowTurns] = useState<FollowUpTurn[]>([]);
  const [followBusy, setFollowBusy] = useState(false);
  const [followDraft, setFollowDraft] = useState('');
  const [followError, setFollowError] = useState<string | Limit | null>(null);

  const activeAbort = useRef<AbortController | null>(null);
  const followAbort = useRef<AbortController | null>(null);

  const resetFollowUp = () => {
    followAbort.current?.abort();
    followAbort.current = null;
    setFollowBusy(false);
    setFollowDraft('');
    setFollowTurns([]);
    setFollowError(null);
  };

  const runGuideStream = async (opts: {
    siteOnly?: boolean;
    sig: string;
    custom: boolean;
    payload: { hero: string; lang: string; roll: string[]; points: number; goal: string; queue: QueueMode; stuck: StuckFocus };
    signal: AbortSignal;
  }) => {
    resetFollowUp();
    setStatus('streaming');
    setGuideSpec(null);
    setGuideText('');
    setEvidence([]);
    setSteps([]);
    setIsCached(false);
    setIsCustomGuide(opts.custom);
    setManifest(null);
    setErrorCode(null);

    let receivedText = '';
    let receivedSpec: GuideSpec | null = null;
    let gotError = false;
    try {
      await askOnSurface('/api/pve/guide', opts.payload, {
        onStep: (step) => {
          setSteps((prev) => [...prev, step]);
        },
        onGuideSpec: (spec) => {
          receivedSpec = spec as GuideSpec;
          setGuideSpec(receivedSpec);
        },
        onDelta: (delta) => {
          receivedText += delta;
          setGuideText(receivedText);
        },
        onReplace: (text) => {
          receivedText = text;
          setGuideText(text);
        },
        onText: (text) => {
          receivedText = text;
          setGuideText(text);
        },
        onEvidence: (rows) => {
          setEvidence(rows);
        },
        onManifest: (m) => {
          setManifest(m);
        },
        onMeta: (meta) => {
          if (meta.cached) setIsCached(true);
        },
        onError: (code,seconds) => {
          if (opts.signal.aborted) return;
          gotError = true;
          setErrorCode(modelLimit(code,seconds) ?? code);
          setStatus('error');
          setDrawerOpen(true);
        },
        onDone: () => {
          if (!gotError && (receivedSpec || receivedText.trim())) {
            setStatus('ready');
            setLoadedSignature(opts.sig);
          } else if (!gotError) {
            setErrorCode('unavailable');
            setStatus('error');
            setDrawerOpen(true);
          }
        },
      }, opts.signal, {allowByok:!opts.siteOnly});
    } catch (err) {
      if (opts.signal.aborted) return;
      const code = err instanceof AgentApiError ? err.code : 'unavailable';
      setErrorCode(modelLimit(code,err instanceof AgentApiError ? err.retryAfterSec : undefined) ?? code);
      setStatus('error');
      setDrawerOpen(true);
    }
  };

  useEffect(() => {
    activeAbort.current?.abort();
    resetFollowUp();
    const ac = new AbortController();
    activeAbort.current = ac;

    const payload = {
      hero: hero.key,
      lang,
      roll: [...roll],
      points,
      goal,
      queue: queueMode,
      stuck: stuckFocus,
    };
    const sig = currentSignature;
    const source=captureModelChoice();
    let settleTimer: number | undefined;

    (async () => {
      setStatus('loading');
      setErrorCode(null);
      if (isDefaultContext) {
        const hit = await getCachedGuide(hero.key, lang, ac.signal);
        if (ac.signal.aborted) return;
        if (hit && (hit.guide_spec || hit.text)) {
          setGuideSpec(hit.guide_spec ?? null);
          setGuideText(hit.text ?? '');
          setEvidence(hit.evidence ?? []);
          setManifest(hit.turn_manifest ?? null);
          setSteps([]);
          setIsCached(true);
          setIsCustomGuide(false);
          setStatus('ready');
          setLoadedSignature(sig);
          return;
        }
      }
      settleTimer = window.setTimeout(() => {
        if (!ac.signal.aborted) {
          // A cache miss on page load is not permission to bill a saved key.
          if(source.own || !source.current()){
            setGuideText('');
            setGuideSpec(null);
            setEvidence([]);
            setIsCached(false);
            setIsCustomGuide(false);
            setStatus('idle');
            setDrawerOpen(true);
            return;
          }
          void runGuideStream({ sig, custom: !isDefaultContext, payload, signal: ac.signal,siteOnly:true });
        }
      }, 150);
    })();

    return () => {
      window.clearTimeout(settleTimer);
      ac.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hero.key, lang]);

  const handleRewriteForRun = () => {
    activeAbort.current?.abort();
    const ac = new AbortController();
    activeAbort.current = ac;
    void runGuideStream({
      sig: currentSignature,
      custom: !isDefaultContext,
      payload: { hero: hero.key, lang, roll: [...roll], points, goal, queue: queueMode, stuck: stuckFocus },
      signal: ac.signal,
    });
  };

  const handleResetToDefault = async () => {
    const source=captureModelChoice();
    onResetRunContext();
    setRoll([]);
    activeAbort.current?.abort();
    resetFollowUp();
    const ac = new AbortController();
    activeAbort.current = ac;
    const defSig = `${hero.key}|${lang}||${DEFAULT_POINTS}|${DEFAULT_GOAL}|${DEFAULT_QUEUE}|${DEFAULT_STUCK}`;
    const hit = await getCachedGuide(hero.key, lang, ac.signal);
    if (ac.signal.aborted) return;
    if (hit && (hit.guide_spec || hit.text)) {
      setGuideSpec(hit.guide_spec ?? null);
      setGuideText(hit.text ?? '');
      setEvidence(hit.evidence ?? []);
      setManifest(hit.turn_manifest ?? null);
      setSteps([]);
      setIsCached(true);
      setIsCustomGuide(false);
      setErrorCode(null);
      setStatus('ready');
      setLoadedSignature(defSig);
      return;
    }
    if(!source.current()){
      setStatus('idle');
      setGuideSpec(null);
      setGuideText('');
      setEvidence([]);
      setIsCustomGuide(false);
      setIsCached(false);
      setDrawerOpen(true);
      return;
    }
    void runGuideStream({
      siteOnly:!source.own,
      sig: defSig,
      custom: false,
      payload: { hero: hero.key, lang, roll: [], points: DEFAULT_POINTS, goal: DEFAULT_GOAL, queue: DEFAULT_QUEUE, stuck: DEFAULT_STUCK },
      signal: ac.signal,
    });
  };

  const handleFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = followInput.trim();
    if (!q || followBusy) return;
    followAbort.current?.abort();
    const ac = new AbortController();
    followAbort.current = ac;
    setFollowBusy(true);
    setFollowDraft('');
    setFollowError(null);

    const historyPayload = [
      ...(guideText
        ? [{
            q: lang === 'zh' ? `为 ${L(hero)} 生成 N5 攻略` : `Generate N5 guide for ${L(hero)}`,
            a: guideText.slice(0, 1200),
            ...(manifest ? { turn_manifest: manifest } : {}),
          }]
        : []),
      ...followTurns.slice(-3).map((t) => ({ q: t.q, a: t.a, ...(t.turn_manifest ? { turn_manifest: t.turn_manifest } : {}) })),
    ];

    let answer = '';
    let turnEv: AdvisorEvidence[] = [];
    let turnManifest: string | undefined;
    let failed = false;
    try {
      await askOnSurface('/api/pve/chat', {
        mode: 'ask',
        hero: hero.key,
        lang,
        coach: coachId,
        question: q,
        history: historyPayload,
        ...(roll.length ? { roll } : {}),
        choice: { points, goal },
        profile: { queue: queueMode, stuck: stuckFocus },
      }, {
        onStep: () => {},
        onDelta: (d) => { if (ac.signal.aborted) return; answer += d; setFollowDraft(answer); },
        onReplace: (txt) => { if (ac.signal.aborted) return; answer = txt; setFollowDraft(txt); },
        onText: (txt) => { if (ac.signal.aborted) return; answer = txt; setFollowDraft(txt); },
        onEvidence: (rows) => { if (ac.signal.aborted) return; turnEv = rows; },
        onManifest: (m) => { if (ac.signal.aborted) return; turnManifest = m; },
        onError: (code,seconds) => {
          if (ac.signal.aborted) return;
          failed = true;
          setFollowError(modelLimit(code,seconds) ?? code);
        },
        onDone: () => {
          if (ac.signal.aborted) return;
          if (!failed && answer.trim()) {
            setFollowTurns((prev) => [...prev, { q, a: answer.trim(), evidence: turnEv, turn_manifest: turnManifest }]);
            setFollowInput('');
            setFollowDraft('');
          }
        },
      }, ac.signal);
    } catch (err) {
      if (!ac.signal.aborted) setFollowError(err instanceof AgentApiError ? modelLimit(err.code,err.retryAfterSec) ?? err.code : 'failed');
    } finally {
      if (!ac.signal.aborted) setFollowBusy(false);
    }
  };

  const toggleDrop = (key: string) => {
    setRoll((current) => (current.includes(key) ? current.filter((k) => k !== key) : [...current, key]));
  };

  const dropAnti = roll.length
    ? (inrun.checkAntiSynergies(roll, lang, { includePairWatchouts: true }) as {
        activeWarnings: AntiWarning[];
        pairWatchouts: AntiWarning[];
      })
    : { activeWarnings: [], pairWatchouts: [] };
  const dropAlerts = [...dropAnti.activeWarnings, ...dropAnti.pairWatchouts];

  const pc = summary.pool_checks;
  const noLifesteal = pc && !pc.has_any_lifesteal_in_pool;
  const noSatanicOnly = pc && pc.has_any_lifesteal_in_pool && !pc.has_satanic_in_pool && pc.pool_lifesteal.length > 0;

  const fallbackSections = useMemo(() => (guideSpec ? [] : parseGuideSections(guideText)), [guideSpec, guideText]);
  const contextDirty = loadedSignature !== '' && loadedSignature !== currentSignature;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard may be blocked in headless contexts */
    }
  };

  const badgeLabel = (b: 'best' | 'alt' | 'pick' | 'avoid') => {
    if (b === 'best') return L(C.badgeBest);
    if (b === 'pick') return L(C.badgePick);
    if (b === 'avoid') return L(C.badgeAvoid);
    return L(C.badgeAlt);
  };

  return (
    <div className="mw-ag-desk">
      {/* Pool warnings surfaced upfront whenever this hero has zero lifesteal or no Satanic */}
      {noLifesteal && <p className="mw-pool-alert" role="note">{L(C.noLifesteal)}</p>}
      {noSatanicOnly && (
        <p className="mw-pool-alert" role="note">
          {L(C.noSatanic)} {pc.pool_lifesteal.map((x) => x.name).join(' · ')}
        </p>
      )}

      {/* Live deterministic anti-synergy red alert whenever ticked drops trigger a trap */}
      {dropAlerts.length > 0 && (
        <div className="mw-anti-alert" role="alert" data-severity={dropAlerts[0].severity}>
          <div className="mw-anti-alert-head">
            <span className="mw-sev-badge" data-severity={dropAlerts[0].severity}>
              {dropAlerts[0].severity === 'fatal' ? L(C.trapFatal) : L(C.trapWarn)}
            </span>
            <strong>{dropAlerts[0].title}</strong>
          </div>
          <p>{dropAlerts[0].reason}</p>
          <p className="mw-anti-remedy">{dropAlerts[0].remedy}</p>
        </div>
      )}

      {/* Compact In-Run 3-Drop Picker */}
      <section className="mw-ag-customizer" aria-label={L(C.dropsToggle)}>
        <details className="mw-drop-arbiter" open={roll.length > 0}>
          <summary>
            <span>{L(C.dropsToggle)}</span>
            {roll.length > 0 && <b className="mw-drop-count">{roll.length} {L(C.dropsCount)}</b>}
            <Icon name="down" size={15} />
          </summary>
          <div className="mw-drop-body">
            <div className="mw-drop-groups">
              {(['opening', 'flex'] as const).map((poolKey) => {
                const list = choices.filter((c) => (poolKey === 'opening' ? c.opening : !c.opening));
                if (!list.length) return null;
                return (
                  <div key={poolKey} className="mw-drop-group">
                    <span className="mw-strip-label">{L(poolKey === 'opening' ? C.poolOpening : C.poolFlex)}</span>
                    <div className="mw-drop-grid">
                      {list.map((c) => {
                        const checked = roll.includes(c.key);
                        return (
                          <button
                            key={c.key}
                            type="button"
                            className="mw-drop-chip"
                            aria-pressed={checked}
                            onClick={() => toggleDrop(c.key)}
                          >
                            <GuideIcon id={'s-' + c.key} />
                            <span>{c.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="mw-row mw-drop-actions">
              <button type="button" className="mw-primary" disabled={status === 'streaming'} onClick={handleRewriteForRun}>
                <Icon name="ask" size={15} />{L(C.rewriteBtn)}
              </button>
              {roll.length > 0 && (
                <button type="button" className="mw-text" onClick={() => setRoll([])}>{L(C.clearDrops)}</button>
              )}
              {!isDefaultContext && (
                <button type="button" className="mw-text" onClick={handleResetToDefault}>{L(C.resetDefault)}</button>
              )}
            </div>
          </div>
        </details>

        {contextDirty && (
          <div className="mw-ag-dirty-bar" role="status">
            <span>{L(C.contextChanged)}</span>
            <div className="mw-ag-dirty-actions">
              <button type="button" className="mw-primary" disabled={status === 'streaming'} onClick={handleRewriteForRun}>
                {L(C.rewriteBtn)}
              </button>
              {!isDefaultContext && (
                <button type="button" className="mw-text" onClick={handleResetToDefault}>{L(C.resetDefault)}</button>
              )}
            </div>
          </div>
        )}
      </section>

      {/* PRIMARY STAGE: Agent-Authored 10-Second Visual N5 Battle Sheet */}
      <article className="mw-ag-stage" aria-live="polite">
        <header className="mw-ag-topbar">
          <div className="mw-ag-status-row">
            {status === 'loading' || status === 'streaming' ? (
              <span className="mw-ag-tag is-live">{L(C.liveTag)}</span>
            ) : isCustomGuide ? (
              <span className="mw-ag-tag is-custom">{L(C.customTag)}</span>
            ) : isCached ? (
              <span className="mw-ag-tag is-cached">{L(C.cachedTag)}</span>
            ) : null}
            {guideSpec && <p className="mw-sheet-verdict">{guideSpec.verdict}</p>}
          </div>
          <div className="mw-ag-head-actions">
            {isCustomGuide && (
              <button type="button" className="mw-text" onClick={handleResetToDefault}>{L(C.resetDefault)}</button>
            )}
            <button type="button" className="mw-text" onClick={copyLink}>
              <Icon name="share" size={14} />{L(copied ? T.copied : T.share)}
            </button>
          </div>
        </header>

        {(status === 'loading' || status === 'streaming') && steps.length > 0 && (
          <ul className="mw-ag-steps" aria-label={L(C.liveTag)}>
            {steps.map((st, idx) => (
              <li key={idx}>
                <span className="mw-ag-dot" aria-hidden="true" />
                <span>
                  {L(C.toolStep)} {TOOL_LABELS[st.tool] ? L(TOOL_LABELS[st.tool]) : st.tool}
                  {st.about ? ` · ${st.about}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}

        {(status === 'loading' || (status === 'streaming' && !guideSpec && !guideText)) && (
          <div className="mw-ag-skeleton" aria-busy="true">
            <div className="mw-skel-line is-wide" />
            <div className="mw-skel-line" />
            <div className="mw-skel-line is-short" />
          </div>
        )}

        {status === 'idle' && <div className="mw-ag-error-actions">
          <button type="button" className="mw-secondary" onClick={handleRewriteForRun}>{L(C.newGuide)}</button>
          <span>{L(C.providerCost)}</span>
        </div>}
        {status === 'error' && (
          <div className="mw-ag-error" role={errorCode && typeof errorCode==='object'?undefined:'alert'}>
            {errorCode && typeof errorCode==='object' ? <LimitNotice limit={errorCode} scope="question" lang={lang}/>
              : <p>{L(errorCode === 'rate_limited' || errorCode === 'daily_quota' ? C.rateLimited : C.unavailable)}</p>}
            <div className="mw-ag-error-actions">
              <button type="button" className="mw-secondary" onClick={handleRewriteForRun}>{L(C.retryBtn)}</button>
              {((errorCode && typeof errorCode==='object') || errorCode === 'unavailable' || errorCode === 'rate_limited' || errorCode === 'daily_quota') && (
                <ByokKeyBar onSaved={() => handleRewriteForRun()} />
              )}
            </div>
          </div>
        )}

        {/* VISUAL BATTLE SHEET (when structured guide_spec is ready) */}
        {guideSpec && (
          <div className="mw-sheet">
            <nav className="mw-sheet-nav" aria-label={L(C.index)}>
              {(['openings', 'build', 'skills', 'boss'] as const).map((key, i) => {
                const id = sheetId + key;
                return (
                  <button type="button" key={key} aria-controls={id} onClick={() => {
                    const target = document.getElementById(id);
                    target?.focus({ preventScroll: true });
                    target?.scrollIntoView?.({ block: 'start' });
                  }}>
                    <span aria-hidden="true">0{i + 1}</span> {L(C[key])}
                  </button>
                );
              })}
            </nav>
            {/* 1. Opening Souvenirs + Traps */}
            <section className="mw-ag-card mw-sheet-sec" data-section="openings" id={sheetId + 'openings'} tabIndex={-1}>
              <div className="mw-sheet-sec-head">
                <h3>{L(C.secOpenings)}</h3>
              </div>
              <div className="mw-open-grid">
                {guideSpec.openings.map((o) => (
                  <div key={o.key} className="mw-open-card" data-badge={o.badge}>
                    <GuideIcon id={o.icon} />
                    <div className="mw-open-body">
                      <div className="mw-open-top">
                        <strong>{o.name}</strong>
                        <span className="mw-open-badge" data-badge={o.badge}>{badgeLabel(o.badge)}</span>
                        {o.win_pct != null && <b className="mw-open-wr">{o.win_pct}%</b>}
                      </div>
                      <p>{o.note}</p>
                    </div>
                  </div>
                ))}
              </div>
              {guideSpec.avoid.length > 0 && (
                <div className="mw-avoid-strip">
                  {guideSpec.avoid.map((a, idx) => (
                    <div key={idx} className="mw-avoid-item">
                      {a.icon && <GuideIcon id={a.icon} />}
                      <strong>{a.title}</strong>
                      <span>{a.reason}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 2. 6-Slot Endgame Build & Per-Item Socket / Augment Blueprint (Hero Centerpiece) */}
            <section className="mw-ag-card mw-sheet-sec" data-section="build" id={sheetId + 'build'} tabIndex={-1} data-highlight="1">
              <div className="mw-sheet-sec-head">
                <h3>{L(C.secBuild)}</h3>
                <span className="mw-sheet-note">{L(C.survivorNote)}</span>
              </div>
              <div className="mw-slot-grid">
                {guideSpec.build.map((item) => (
                  <div key={item.item_key} className="mw-slot-card" data-high-sock={item.sockets != null && item.sockets >= 5 ? '1' : '0'}>
                    <div className="mw-slot-head">
                      <GuideIcon id={item.icon} />
                      <div className="mw-slot-title">
                        <div className="mw-slot-name-row">
                          <strong>{item.name}</strong>
                          <span className="mw-slot-role">{item.role}</span>
                        </div>
                        <SocketPips count={item.sockets} unit={L(C.socketsUnit)} unknownLabel={L(C.socketsUnknown)} />
                      </div>
                    </div>
                    {item.augments.length > 0 && (
                      <div className="mw-slot-augs">
                        {item.augments.map((ag, idx) => (
                          <span key={idx} className="mw-aug-pill" data-tier={ag.tier}>{ag.label}</span>
                        ))}
                      </div>
                    )}
                    <p className="mw-slot-tip">{item.tip}</p>
                  </div>
                ))}
              </div>
              {guideSpec.socket_tools.length > 0 && (
                <div className="mw-tools-strip" aria-label={L(C.secTools)}>
                  {guideSpec.socket_tools.map((t, idx) => (
                    <div key={idx} className="mw-tool-chip">
                      <strong>{t.tool}</strong>
                      <span>{t.action}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 3. Lower 2-Column Split: Skills & Core Augments | Strange Exchange & Boss Rules */}
            <div className="mw-sheet-split">
              <section className="mw-ag-card mw-sheet-sec" data-section="skills" id={sheetId + 'skills'} tabIndex={-1}>
                <div className="mw-sheet-sec-head">
                  <h3>{L(C.secSkills)}</h3>
                </div>
                {guideSpec.skills.max_order.length > 0 && (
                  <div className="mw-skill-order">
                    {guideSpec.skills.max_order.map((ab, idx) => (
                      <React.Fragment key={ab.id}>
                        {idx > 0 && <span className="mw-skill-sep" aria-hidden="true">›</span>}
                        <span className="mw-skill-pill">
                          <GuideIcon id={ab.icon} />
                          <strong>{ab.name}</strong>
                        </span>
                      </React.Fragment>
                    ))}
                  </div>
                )}
                {guideSpec.skills.early_6.length > 0 && (
                  <div className="mw-lv6-strip" aria-label={L(C.lv1to6)}>
                    <span className="mw-lv6-label">{L(C.lv1to6)}</span>
                    {guideSpec.skills.early_6.map((lv) => (
                      <span key={lv.level} className="mw-lv6-cell" title={`Lv ${lv.level} · ${lv.name}`}>
                        <small>{lv.level}</small>
                        <GuideIcon id={lv.icon} />
                        <b>{SLOT_KEYS[lv.slot] ?? ''}</b>
                      </span>
                    ))}
                  </div>
                )}
                {(guideSpec.skills.early_buys.length > 0 || guideSpec.skills.shard_scepter) && (
                  <div className="mw-skill-meta">
                    {guideSpec.skills.early_buys.length > 0 && (
                      <p><span>{L(C.earlyBuys)}</span> {guideSpec.skills.early_buys.join(' · ')}</p>
                    )}
                    {guideSpec.skills.shard_scepter && <p>{guideSpec.skills.shard_scepter}</p>}
                  </div>
                )}
                {guideSpec.skills.top_augments.length > 0 && (
                  <ul className="mw-top-augs">
                    {guideSpec.skills.top_augments.map((a, idx) => (
                      <li key={idx}>
                        <span>{a.name}</span>
                        {a.value && <b>{a.value}</b>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="mw-ag-card mw-sheet-sec" data-section="boss" id={sheetId + 'boss'} tabIndex={-1}>
                <div className="mw-sheet-sec-head">
                  <h3>{L(C.secBoss)}</h3>
                  {guideSpec.exchange.budget_title && <span className="mw-sheet-note">{guideSpec.exchange.budget_title}</span>}
                </div>
                {guideSpec.exchange.tracks.length > 0 && (
                  <div className="mw-ex-chips">
                    {guideSpec.exchange.tracks.map((tr, idx) => (
                      <span key={idx} className="mw-ex-chip">{tr}</span>
                    ))}
                  </div>
                )}
                {guideSpec.exchange.survival_alt && (
                  <p className="mw-ex-alt"><b>{L(C.survivalAlt)}</b> · {guideSpec.exchange.survival_alt}</p>
                )}
                <ul className="mw-boss-rules">
                  {guideSpec.boss_rules.map((r, idx) => (
                    <li key={idx} data-danger={r.danger}>
                      <strong>{r.cue}</strong>
                      <span>{r.action}</span>
                    </li>
                  ))}
                </ul>
              </section>
            </div>
          </div>
        )}

        {/* Graceful Markdown fallback if a legacy cache or custom text response arrives without guide_spec */}
        {!guideSpec && fallbackSections.length > 0 && (
          <div className="mw-ag-sections">
            {fallbackSections.map((sec, idx) => {
              const badge = sectionBadge(idx, sec.title);
              return (
                <section key={sec.key} className="mw-ag-card" data-highlight={badge.highlight ? '1' : '0'}>
                  {sec.title && (
                    <div className="mw-ag-card-head">
                      <h3>{sec.title}</h3>
                    </div>
                  )}
                  <div className="mw-ag-prose">
                    <CoachProse text={sec.body} />
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {evidence.length > 0 && (
          <details className="mw-ag-evidence">
            <summary>
              <span>{L(C.evidenceHead)} · {evidence.length}</span>
              <Icon name="down" size={14} />
            </summary>
            <ul className="mw-ag-ev-list">
              {evidence.map((ev, idx) => (
                <li key={idx} className="mw-ref">
                  <strong>{ev.label}</strong>
                  <span>{ev.detail}</span>
                </li>
              ))}
            </ul>
          </details>
        )}

        {/* Lightweight inline follow-up anchored directly to this Agent guide */}
        {(status === 'ready' || followTurns.length > 0) && (
          <section className="mw-ag-followup" aria-label={L(C.followHead)}>
            {followTurns.length > 0 && (
              <div className="mw-ag-turns">
                {followTurns.map((t, idx) => (
                  <div key={idx} className="mw-ag-turn">
                    <p className="mw-ag-turn-q">{t.q}</p>
                    <div className="mw-ag-prose"><CoachProse text={t.a} /></div>
                  </div>
                ))}
              </div>
            )}
            {followBusy && followDraft && (
              <div className="mw-ag-turn is-live">
                <div className="mw-ag-prose"><CoachProse text={followDraft} /></div>
              </div>
            )}
            {followError && (typeof followError==='string'
              ? <p className="mw-error" role="alert">{L(followError === 'rate_limited' ? T.limited : T.failed)}</p>
              : <LimitNotice limit={followError} scope="question" lang={lang}/>)}
            <form className="mw-ag-follow-form" onSubmit={handleFollowUp}>
              <input
                type="text"
                value={followInput}
                onChange={(e) => setFollowInput(e.target.value)}
                placeholder={L(C.followPlaceholder)}
                aria-label={L(C.followHead)}
                maxLength={400}
                disabled={followBusy}
              />
              <button type="submit" className="mw-secondary" disabled={followBusy || !followInput.trim()}>
                {followBusy ? L(C.followBusy) : L(C.followSend)}
              </button>
            </form>
          </section>
        )}
      </article>

      {/* Collapsible Raw N5 Telemetry & Reference Drawer */}
      <details
        className="mw-data-drawer"
        open={drawerOpen}
        onToggle={(e) => setDrawerOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary>
          <span>{L(C.dataDrawer)}</span>
          <Icon name="down" size={16} />
        </summary>
        <div className="mw-data-drawer-body">
          <N5HeroDesk hero={hero} roll={roll} onView={onView} />
        </div>
      </details>

      {/* Clean Footer Actions */}
      <footer className="mw-ag-footer">
        <div className="mw-ag-footer-links">
          <button type="button" className="mw-secondary" onClick={() => onView('points', 'inrun')}>
            <Icon name="points" size={15} />{L(C.openHub)}
          </button>
          <button type="button" className="mw-text" onClick={() => onView('updates')}>
            <Icon name="updates" size={15} />{L(C.openUpdates)}
          </button>
        </div>
        <div className="mw-ag-footer-sources">
          <span>{L(C.codexFoot)}</span>
          <SourceLink href={sources.codex}>{L(C.codexName)}</SourceLink>
          <SourceLink href={sources.stats}>Midway Stats</SourceLink>
          <SourceLink href={sources.rules}>{L(T.sources)}</SourceLink>
        </div>
      </footer>
    </div>
  );
}
