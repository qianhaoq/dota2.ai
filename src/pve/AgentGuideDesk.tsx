import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLang } from '../coach/ui';
import { CoachProse } from '../coach/CoachProse';
import { AgentApiError, type AdvisorEvidence, type ToolStep } from '../agent/api';
import { askOnSurface } from '../agent/advisorClient';
import { ByokKeyBar } from '../coach/OwnModel';
import { getCachedGuide, type Hero, type View } from './api';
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

const C = {
  badge: words('Agent N5 Guide', 'Agent 实测攻略', 'Гайд ИИ-агента N5', 'Guía N5 por Agente'),
  cachedTag: words('Instant cache', '秒开缓存', 'Из кэша', 'Caché instantánea'),
  customTag: words('Tailored to your run', '本局定制攻略', 'Под ваш забег', 'Adaptada a tu partida'),
  liveTag: words('Synthesizing…', 'Agent 推演中…', 'Агент готовит…', 'Generando…'),
  provenance: words(
    'Synthesized by our PvE Agent from 25,790+ pure N5 runs, 13 verified clear replays & Valve game files.',
    '由 PvE Agent 调用 25,790+ 场纯 N5 实测、13 场通关录像与 Valve 拆包数据推理核验生成。',
    'Собрано PvE-агентом по 25 790+ забегам N5, 13 реплеям побед и файлам Valve.',
    'Generada por el agente PvE con 25.790+ partidas N5, 13 victorias verificadas y archivos de Valve.',
  ),
  dropsToggle: words('Rolled 3 drops? Tick to tailor this guide', '刷到 3 选 1 纪念品？勾选按本局定制', 'Выпали 3 сувенира? Отметь под забег', '¿3 recuerdos? Márcalos para adaptar'),
  poolOpening: words('Opening souvenirs', '开局纪念品', 'Стартовые сувениры', 'Recuerdos iniciales'),
  poolFlex: words('Later / flex souvenirs', '后续 / 进阶纪念品', 'Поздние сувениры', 'Recuerdos posteriores'),
  dropsCount: words('selected', '已选', 'выбрано', 'sel.'),
  clearDrops: words('Clear', '清空', 'Сбросить', 'Limpiar'),
  rewriteBtn: words('Rewrite guide for my run', '按本局条件让 Agent 重写攻略', 'Переписать гайд под забег', 'Reescribir guía para mi partida'),
  resetDefault: words('Back to default guide', '恢复默认攻略', 'К базовому гайду', 'Volver a la guía base'),
  retryBtn: words('Generate guide again', '重新生成攻略', 'Повторить генерацию', 'Reintentar generación'),
  evidenceHead: words('Verified tool evidence behind this guide', 'Agent 本次核验的实测依据', 'Проверенные факты этого гайда', 'Evidencia verificada de esta guía'),
  dataDrawer: words(
    'Raw N5 Telemetry & Reference Drawer (25,790+ runs · Souvenirs · Item Sockets · Lv 1–15 · Antique Recipes · 13 Clears)',
    '展开原始实测数据依据与速查（25,790+ 场 N5 统计 · 纪念品 / 装备孔位 / 逐级加点 / 古董配方 / 13 场通关录像）',
    'Исходная телеметрия N5 и справочник (25 790+ забегов · сувениры · гнёзда · прокачка · рецепты · 13 побед)',
    'Datos brutos de N5 y referencia (25.790+ partidas · recuerdos · ranuras · habilidades · recetas · 13 victorias)',
  ),
  followHead: words('Follow up on this guide', '基于这份攻略继续追问', 'Уточнить по этому гайду', 'Preguntar sobre esta guía'),
  followPlaceholder: words(
    'Ask about a specific boss, item swap, or augment choice in this guide…',
    '针对这份攻略继续细问（例如：二幕遇到斯温怎么调装？刷到破烂王和复印哥怎么花钱？）',
    'Уточни по боссу, замене предмета или выбору усиления из этого гайда…',
    'Pregunta sobre un jefe, cambio de objeto o mejora de esta guía…',
  ),
  followSend: words('Ask', '追问', 'Спросить', 'Enviar'),
  followBusy: words('Checking tools…', '核验中…', 'Проверяю…', 'Comprobando…'),
  unavailable: words(
    'The live Agent guide service is temporarily unavailable. Open the measured N5 Telemetry Drawer below for full real data, or retry.',
    'Agent 攻略服务暂时不可用，已为你展开下方的纯 N5 实测数据依据，也可点击重试或使用自己的密钥生成。',
    'Сервис ИИ-гайда временно недоступен. Ниже открыта исходная телеметрия N5; можно также повторить запрос.',
    'El servicio de guía por agente no está disponible ahora. Abrimos abajo los datos reales de N5; también puedes reintentar.',
  ),
  rateLimited: words(
    'Too many live guide requests right now — wait a moment, use your own DeepSeek key, or inspect the measured N5 Telemetry Drawer below.',
    '当前实测攻略请求较频繁，请稍后再试；也可填写自有 DeepSeek Key 或直接展开下方的纯 N5 实测数据依据。',
    'Слишком много запросов к ИИ-гайду — подождите немного, укажите свой DeepSeek Key или откройте телеметрию N5 ниже.',
    'Demasiadas solicitudes de guía ahora mismo: espera un momento, usa tu propia clave DeepSeek o revisa los datos N5 de abajo.',
  ),
  trapFatal: words('FATAL ANTI-SYNERGY', '致命负协同警报', 'ФАТАЛЬНАЯ АНТИ-СИНЕРГИЯ', 'ANTISINERGIA LETAL'),
  trapWarn: words('ANTI-SYNERGY ALERT', '负协同提醒', 'АНТИ-СИНЕРГИЯ', 'AVISO DE ANTISINERGIA'),
  noLifesteal: words(
    'Pool alert: Zero attack or spell lifesteal items in this hero’s shop/antique pool.',
    '物品池预警：该英雄商店与古董池中没有任何物理或法术吸血装，续航须靠保命装或队友。',
    'Пул героя: нет ни одного предмета на вампиризм — играй через сейвы и команду.',
    'Tienda del héroe: no hay ningún objeto de robo de vida; depende de defensas o aliados.',
  ),
  noSatanic: words(
    'Pool alert: No Satanic in pool. Available lifesteal:',
    '物品池预警：商店池没有撒旦之邪力，可用吸血装：',
    'Пул героя: нет Satanic. Доступный вампиризм:',
    'Tienda del héroe: sin Satanic. Robo de vida disponible:',
  ),
  openHub: words('Bosses, NPCs & Exchange →', '局内首领 / NPC / 交易所 →', 'Боссы, NPC и обменник →', 'Jefes, NPC e Intercambio →'),
  openUpdates: words('Live feeds & patch notes', '攻略动态与更新', 'Новости и обновления', 'Novedades'),
  codexFoot: words('Static encyclopedia:', '静态图鉴参考：', 'Энциклопедия:', 'Enciclopedia:'),
  codexName: words('Miluan Tujian', '迷乱奇境图鉴', 'Miluan Tujian', 'Miluan Tujian'),
  toolStep: words('Checking', '正在核验', 'Проверяю', 'Consultando'),
  contextChanged: words('Run context changed — click to rewrite the guide for this setup.', '本局条件已变动，点击让 Agent 按当前条件重写整份攻略。', 'Параметры забега изменены — перепишите гайд под них.', 'Cambió el contexto: reescribe la guía para esta partida.'),
};

const TOOL_LABELS: Record<string, { en: string; zh: string; ru: string; es: string }> = {
  pve_hero_guide: words('N5 hero telemetry & item sockets', 'N5 英雄实测与装备孔位', 'телеметрия N5 и гнёзда', 'datos N5 y ranuras'),
  pve_inrun_decisions: words('socket tools, NPCs & anti-synergy traps', '强化工具、NPC 与负协同陷阱', 'инструменты гнёзд, NPC и ловушки', 'herramientas, NPC y trampas'),
  pve_verified_clears: words('13 verified N5 clear replays', '13 场 N5 通关录像实录', '13 реплеев побед N5', '13 victorias N5 verificadas'),
  pve_breakthrough_plan: words('Strange Exchange & Cogliacci drills', '局外点数与木偶王演练', 'Обмен диковин и Кольяччи', 'Intercambio y Cogliacci'),
  pve_souvenir_compare: words('souvenir tooltips & anti-synergies', '纪念品原版说明与负协同', 'описания сувениров и ловушки', 'recuerdos y antisinergias'),
  pve_items_and_augments: words('antique recipes & augment scaling', '古董配方与强化分档', 'рецепты и усиления', 'recetas y mejoras'),
  pve_squad_analysis: words('squad roles & aura coverage', '阵容职能与光环协同', 'роли и ауры команды', 'roles y auras de equipo'),
};

/** Split an Agent-generated Markdown guide by `## ` headings into structured visual cards. */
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

  const [status, setStatus] = useState<'loading' | 'streaming' | 'ready' | 'error'>('loading');
  const [guideText, setGuideText] = useState('');
  const [evidence, setEvidence] = useState<AdvisorEvidence[]>([]);
  const [steps, setSteps] = useState<ToolStep[]>([]);
  const [isCached, setIsCached] = useState(false);
  const [isCustomGuide, setIsCustomGuide] = useState(false);
  const [manifest, setManifest] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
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
  const [followError, setFollowError] = useState<string | null>(null);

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
    sig: string;
    custom: boolean;
    payload: { hero: string; lang: string; roll: string[]; points: number; goal: string; queue: QueueMode; stuck: StuckFocus };
    signal: AbortSignal;
  }) => {
    resetFollowUp();
    setStatus('streaming');
    setGuideText('');
    setEvidence([]);
    setSteps([]);
    setIsCached(false);
    setIsCustomGuide(opts.custom);
    setManifest(null);
    setErrorCode(null);

    let receivedText = '';
    let gotError = false;
    try {
      await askOnSurface('/api/pve/guide', opts.payload, {
        onStep: (step) => {
          setSteps((prev) => [...prev, step]);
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
        onError: (code) => {
          gotError = true;
          setErrorCode(code);
          setStatus('error');
          setDrawerOpen(true);
        },
        onDone: () => {
          if (!gotError && receivedText.trim()) {
            setStatus('ready');
            setLoadedSignature(opts.sig);
          } else if (!gotError) {
            setErrorCode('unavailable');
            setStatus('error');
            setDrawerOpen(true);
          }
        },
      }, opts.signal);
    } catch (err) {
      if (opts.signal.aborted) return;
      const code = err instanceof AgentApiError ? err.code : 'unavailable';
      setErrorCode(code);
      setStatus('error');
      setDrawerOpen(true);
    }
  };

  // Load default cached guide immediately on hero/lang change (0ms cache hit via GET; settle 150ms before POST on miss).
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

    let settleTimer: number | undefined;

    (async () => {
      setStatus('loading');
      setErrorCode(null);
      if (isDefaultContext) {
        const hit = await getCachedGuide(hero.key, lang, ac.signal);
        if (ac.signal.aborted) return;
        if (hit && hit.text) {
          setGuideText(hit.text);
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
          void runGuideStream({ sig, custom: !isDefaultContext, payload, signal: ac.signal });
        }
      }, 150);
    })();

    return () => {
      window.clearTimeout(settleTimer);
      ac.abort();
    };
    // Trigger automatic load only when hero or language changes (context edits use explicit Rewrite button to prevent token spam)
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
    onResetRunContext();
    setRoll([]);
    activeAbort.current?.abort();
    resetFollowUp();
    const ac = new AbortController();
    activeAbort.current = ac;
    const defSig = `${hero.key}|${lang}||${DEFAULT_POINTS}|${DEFAULT_GOAL}|${DEFAULT_QUEUE}|${DEFAULT_STUCK}`;
    const hit = await getCachedGuide(hero.key, lang, ac.signal);
    if (ac.signal.aborted) return;
    if (hit && hit.text) {
      setGuideText(hit.text);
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
    void runGuideStream({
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
        onError: (code) => { if (ac.signal.aborted) return; failed = true; setFollowError(code); },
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
      if (!ac.signal.aborted) setFollowError(err instanceof AgentApiError ? err.code : 'failed');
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

  const sections = useMemo(() => parseGuideSections(guideText), [guideText]);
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

      {/* Compact In-Run Drop Picker & Rewrite Trigger */}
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

      {/* Primary Stage: The Agent-Authored Structured N5 Guide */}
      <article className="mw-ag-stage" aria-live="polite">
        <header className="mw-ag-head">
          <div className="mw-ag-head-copy">
            <div className="mw-ag-badges">
              <span className="mw-ag-badge">{L(C.badge)}</span>
              {status === 'streaming' || status === 'loading' ? (
                <span className="mw-ag-tag is-live">{L(C.liveTag)}</span>
              ) : isCustomGuide ? (
                <span className="mw-ag-tag is-custom">{L(C.customTag)}</span>
              ) : isCached ? (
                <span className="mw-ag-tag is-cached">{L(C.cachedTag)}</span>
              ) : null}
            </div>
            <p className="mw-ag-provenance">{L(C.provenance)}</p>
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

        {(status === 'loading' || (status === 'streaming' && !guideText)) && (
          <div className="mw-ag-skeleton" aria-busy="true">
            <div className="mw-skel-line is-wide" />
            <div className="mw-skel-line" />
            <div className="mw-skel-line is-short" />
          </div>
        )}

        {status === 'error' && !guideText && (
          <div className="mw-ag-error" role="alert">
            <p>{L(errorCode === 'rate_limited' || errorCode === 'daily_quota' ? C.rateLimited : C.unavailable)}</p>
            <div className="mw-ag-error-actions">
              <button type="button" className="mw-secondary" onClick={handleRewriteForRun}>{L(C.retryBtn)}</button>
              {(errorCode === 'unavailable' || errorCode === 'rate_limited' || errorCode === 'daily_quota') && (
                <ByokKeyBar onSaved={() => handleRewriteForRun()} />
              )}
            </div>
          </div>
        )}

        {sections.length > 0 && (
          <div className="mw-ag-sections">
            {sections.map((sec, idx) => {
              const badge = sectionBadge(idx, sec.title);
              return (
                <section key={sec.key} className="mw-ag-card" data-highlight={badge.highlight ? '1' : '0'}>
                  {sec.title && (
                    <div className="mw-ag-card-head">
                      <span className="mw-ag-num">{badge.num}</span>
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
              <div className="mw-ag-turn is-draft">
                <div className="mw-ag-prose"><CoachProse text={followDraft} /></div>
              </div>
            )}
            {followError && <p className="mw-error" role="alert">{followError}</p>}
            <form className="mw-ag-follow-form" onSubmit={handleFollowUp}>
              <input
                type="text"
                value={followInput}
                maxLength={600}
                disabled={followBusy}
                aria-label={L(C.followHead)}
                placeholder={L(C.followPlaceholder)}
                onChange={(e) => setFollowInput(e.target.value)}
              />
              <button type="submit" className="mw-secondary" disabled={followBusy || !followInput.trim()}>
                {followBusy ? L(C.followBusy) : L(C.followSend)}
              </button>
            </form>
          </section>
        )}
      </article>

      {/* Collapsible Raw N5 Telemetry & Reference Evidence Drawer */}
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

      <footer className="mw-desk-footer">
        <div className="mw-desk-foot-actions">
          <button type="button" className="mw-secondary" onClick={() => onView('points', 'bosses')}>
            <Icon name="points" size={15} />{L(C.openHub)}
          </button>
          <button type="button" className="mw-text" onClick={() => onView('updates')}>
            <Icon name="updates" size={15} />{L(C.openUpdates)}
          </button>
        </div>
        <div className="mw-desk-foot-links">
          <span>{L(C.codexFoot)}</span>
          <SourceLink href={sources.codex}>{L(C.codexName)}</SourceLink>
          <SourceLink href={sources.stats}>Midway Stats</SourceLink>
          <SourceLink href={sources.pool}>{L(T.sources)}</SourceLink>
        </div>
      </footer>
    </div>
  );
}
