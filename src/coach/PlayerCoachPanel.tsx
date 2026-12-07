import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildPlayerDossier } from '../../lib/agent/playerReview/dossier.js';
import {
  CoachApiError,
  fetchPlayerDossier,
  runPlayerCoachStream,
  type PlayerCoachReadyPayload,
  type PlayerCoachScope,
  type PlayerDossier,
} from './api';
import type { Bi, RecentMatch } from './types';
import { useLang, type Lang } from './ui';

const T = {
  title: { en: 'Player-Level Coach', zh: '玩家维度跨场复盘', ru: 'Разбор формы игрока', es: 'Análisis a nivel de jugador' },
  subtitle: {
    en: 'Analyzes up to 30 recent Standard PvP matches (excludes Turbo, Bot/PVE & Custom).',
    zh: '基于最近最多 30 场标准 PvP 对局（自动排除加速、人机/PVE 与娱乐模式）。',
    ru: 'Анализ до 30 последних стандартных PvP-матчей (без Турбо, ботов/PVE и кастомных режимов).',
    es: 'Analiza hasta 30 partidas recientes de PvP estándar (excluye Turbo, bots/PVE y personalizadas).',
  },
  scopeStandard: { en: 'Ranked + Unranked', zh: '天梯 + 普通匹配', ru: 'Рейтинг + Обычный', es: 'Clasificatoria + Normal' },
  scopeRanked: { en: 'Ranked only', zh: '仅看天梯', ru: 'Только рейтинг', es: 'Solo clasificatoria' },
  scopeGroup: { en: 'Player coach match scope', zh: '玩家复盘对局范围', ru: 'Выборка матчей', es: 'Alcance de partidas' },
  excludedNote: {
    en: 'Excluded {total} non-standard / out-of-scope games ({parts})',
    zh: '已自动排除 {total} 场非常规/范围外对局（{parts}）',
    ru: 'Исключено {total} нестандартных матчей ({parts})',
    es: 'Se excluyeron {total} partidas no estándar ({parts})',
  },
  exTurbo: { en: '{n} Turbo', zh: '{n} 场加速', ru: '{n} Турбо', es: '{n} Turbo' },
  exPve: { en: '{n} Bot/PVE', zh: '{n} 场人机/PVE', ru: '{n} боты/PVE', es: '{n} bots/PVE' },
  exCustom: { en: '{n} Custom', zh: '{n} 场娱乐', ru: '{n} кастом', es: '{n} custom' },
  exUnranked: { en: '{n} Unranked', zh: '{n} 场普通', ru: '{n} обычн.', es: '{n} normales' },
  exUnknown: { en: '{n} unknown mode', zh: '{n} 场模式未知', ru: '{n} неизв. режим', es: '{n} modo desc.' },
  chipSample: { en: '{n} standard games ({w}W–{l}L)', zh: '纳入 {n} 场标准局（{w}胜–{l}负）', ru: '{n} стандартных игр ({w}В–{l}П)', es: '{n} partidas estándar ({w}V–{l}D)' },
  chipLossStreak: { en: '{n}-game losing streak', zh: '当前 {n} 连败', ru: 'Серия поражений: {n}', es: 'Racha de {n} derrotas' },
  chipWinStreak: { en: '{n}-game win streak', zh: '当前 {n} 连胜', ru: 'Серия побед: {n}', es: 'Racha de {n} victorias' },
  chipRequeue: { en: 'Quick requeue ≤10m after loss: {w}W–{l}L', zh: '输后 10 分钟内秒排：{w}胜–{l}负', ru: 'Быстрый рекью ≤10м после поражения: {w}В–{l}П', es: 'Cola rápida ≤10m tras derrota: {w}V–{l}D' },
  chipHeroes: { en: '{u} heroes in {n} games', zh: '{n} 场用了 {u} 个英雄', ru: '{u} героев за {n} игр', es: '{u} héroes en {n} partidas' },
  chipDeathDelta: { en: 'Deaths in losses vs wins: {d}', zh: '败局 vs 胜局场均阵亡：{d}', ru: 'Смерти в поражениях vs победах: {d}', es: 'Muertes en derrotas vs victorias: {d}' },
  chipCached: { en: '{n} parsed replays included', zh: '含 {n} 场已解析录像细节', ru: 'Включено {n} разобранных реплеев', es: 'Incluye {n} repeticiones analizadas' },
  ctaDefault: { en: 'Diagnose my recent games', zh: 'AI 诊断我最近怎么了', ru: 'Диагностировать недавние игры', es: 'Diagnosticar mis partidas recientes' },
  ctaStreak: { en: 'Diagnose this {n}-game losing streak', zh: 'AI 诊断这波 {n} 连败问题在哪', ru: 'Разобрать серию из {n} поражений', es: 'Diagnosticar esta racha de {n} derrotas' },
  ctaRerun: { en: 'Re-run diagnosis', zh: '重新诊断', ru: 'Повторить разбор', es: 'Volver a diagnosticar' },
  working: { en: 'Analyzing your recent standard matches…', zh: '正在汇总分析你的近期标准对局…', ru: 'Анализируем ваши недавние стандартные матчи…', es: 'Analizando tus partidas estándar recientes…' },
  noStandard: {
    en: 'No Standard PvP (Ranked / Unranked) matches found in the latest 30 games. Switch scope or play Standard PvP games first.',
    zh: '最近 30 场里没有符合当前范围的标准 PvP（天梯 / 普通匹配）对局。可切换范围或完成标准匹配后再试。',
    ru: 'Среди последних 30 игр нет стандартных PvP-матчей для выбранного фильтра.',
    es: 'No se encontraron partidas PvP estándar en las últimas 30 partidas para este filtro.',
  },
  patternsTitle: { en: 'Key cross-match patterns', zh: '核心跨场问题诊断', ru: 'Ключевые паттерны по серии матчей', es: 'Patrones clave entre partidas' },
  positivesTitle: { en: 'What is working', zh: '当前做得好的点', ru: 'Что работает хорошо', es: 'Lo que está funcionando' },
  nextPlanTitle: { en: 'Next session rules', zh: '下一轮排位执行建议', ru: 'План на следующую сессию', es: 'Reglas para la próxima sesión' },
  priorityTitle: { en: 'Highest-leverage replays to inspect', zh: '最值得点开单局深挖的对局', ru: 'Приоритетные реплеи для разбора', es: 'Repeticiones prioritarias para revisar' },
  openReplay: { en: 'Open full replay review →', zh: '打开单局深度复盘 →', ru: 'Открыть полный разбор →', es: 'Abrir análisis completo →' },
  blindSpotsTitle: { en: 'Data boundaries', zh: '数据边界说明', ru: 'Ограничения данных', es: 'Límites de los datos' },
  whenLabel: { en: 'When', zh: '何时', ru: 'Когда', es: 'Cuándo' },
  doLabel: { en: 'Do', zh: '怎么做', ru: 'Что делать', es: 'Qué hacer' },
  whyLabel: { en: 'Why', zh: '原因', ru: 'Почему', es: 'Por qué' },
  askTitle: { en: 'Ask follow-up about your recent stretch', zh: '继续追问你的近期对局', ru: 'Уточнить по серии матчей', es: 'Hacer una pregunta de seguimiento' },
  askPlaceholder: {
    en: 'e.g. Why am I losing so much on carry? Should I narrow my hero pool?',
    zh: '例如：为什么我这波连败总是阵亡高？我该缩减英雄池还是少连续排？',
    ru: 'Например: почему у меня серия поражений и стоит ли сузить пул героев?',
    es: 'Ej.: ¿Por qué pierdo tanto en racha? ¿Debería reducir mi pool de héroes?',
  },
  askBtn: { en: 'Ask', zh: '追问', ru: 'Спросить', es: 'Preguntar' },
  asking: { en: 'Thinking…', zh: '思考中…', ru: 'Думаю…', es: 'Pensando…' },
  statelessNote: {
    en: 'Stateless on-demand analysis — never saved to dota2.ai server storage.',
    zh: '无状态实时诊断——不在 dota2.ai 服务器持久化保存个人跨场复盘数据。',
    ru: 'Анализ без сохранения на сервере dota2.ai.',
    es: 'Análisis sin estado: nunca se guarda en los servidores de dota2.ai.',
  },
  errRate: { en: 'Too many requests right now. Please wait a minute and try again.', zh: '请求过于频繁，请稍候一分钟再试。', ru: 'Слишком много запросов. Повторите через минуту.', es: 'Demasiadas solicitudes ahora mismo. Inténtalo en un minuto.' },
  errDaily: { en: 'Today’s free AI diagnosis quota is used up. You can configure your own DeepSeek API key or try again tomorrow.', zh: '今日免费 AI 诊断额度已用完，可在复盘页配置自有 DeepSeek Key 或明天再来。', ru: 'Дневной бесплатный лимит исчерпан. Попробуйте завтра или используйте свой ключ DeepSeek.', es: 'Se agotó la cuota gratuita de hoy. Usa tu propia clave de DeepSeek o inténtalo mañana.' },
  errBusy: { en: 'Coach service is busy right now. Try again shortly.', zh: '教练服务当前较忙，请稍后重试。', ru: 'Сервис сейчас занят. Попробуйте чуть позже.', es: 'El servicio está ocupado ahora mismo. Inténtalo en breve.' },
  errUnavail: { en: 'AI coach model is temporarily unavailable right now.', zh: 'AI 教练模型暂时不可用，请稍后再试。', ru: 'Модель ИИ-тренера временно недоступна.', es: 'El modelo de IA no está disponible temporalmente.' },
  errFailed: { en: 'Could not complete the diagnosis right now. Please try again.', zh: '本次跨场诊断未能完成，请重试。', ru: 'Не удалось завершить диагностику. Попробуйте ещё раз.', es: 'No se pudo completar el diagnóstico ahora mismo. Inténtalo de nuevo.' },
  matchTag: { en: 'Match #{id}', zh: '比赛 #{id}', ru: 'Матч #{id}', es: 'Partida #{id}' },
} as const;

interface AskTurn {
  q: string;
  a: string;
}

export interface PlayerCoachPanelProps {
  accountId: string;
  recentMatches: RecentMatch[];
  recentSource?: 'opendota' | 'steam_web_api';
}

function formatExcludedSummary(
  ex: PlayerDossier['overview']['excluded_non_standard'],
  L: (b: Bi) => string,
): string | null {
  if (!ex || ex.total <= 0) return null;
  const parts = [
    ex.turbo > 0 ? L(T.exTurbo).replace('{n}', String(ex.turbo)) : null,
    ex.pve > 0 ? L(T.exPve).replace('{n}', String(ex.pve)) : null,
    ex.custom > 0 ? L(T.exCustom).replace('{n}', String(ex.custom)) : null,
    ex.unranked > 0 ? L(T.exUnranked).replace('{n}', String(ex.unranked)) : null,
    ex.unknown_mode > 0 ? L(T.exUnknown).replace('{n}', String(ex.unknown_mode)) : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return L(T.excludedNote).replace('{total}', String(ex.total)).replace('{parts}', parts.join(' · '));
}

function errorCopy(code: string, status: number, L: (b: Bi) => string): string {
  if (code === 'no_standard_matches') return L(T.noStandard);
  if (code === 'daily_cap' || code === 'caller_daily_cap') return L(T.errDaily);
  if (code === 'rate_limited' || status === 429) return L(T.errRate);
  if (code === 'busy' || status === 503) return L(T.errBusy);
  if (code === 'unavailable' || code === 'model_not_configured' || code === 'model_out_of_credit') return L(T.errUnavail);
  return L(T.errFailed);
}

export const PlayerCoachPanel: React.FC<PlayerCoachPanelProps> = ({
  accountId,
  recentMatches,
  recentSource = 'opendota',
}) => {
  const { lang, L } = useLang();
  const [scope, setScope] = useState<PlayerCoachScope>('standard');
  const [remoteDossier, setRemoteDossier] = useState<PlayerDossier | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<PlayerCoachReadyPayload | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [askInput, setAskInput] = useState('');
  const [asking, setAsking] = useState(false);
  const [askTurns, setAskTurns] = useState<AskTurn[]>([]);
  const [askErr, setAskErr] = useState<string | null>(null);

  const diagAbortRef = useRef<AbortController | null>(null);
  const askAbortRef = useRef<AbortController | null>(null);

  // Instant 0-ms deterministic Layer A dossier computed directly from loaded recentMatches,
  // seamlessly upgraded with cached replay trends when GET /dossier resolves.
  const localDossier = useMemo(
    () => buildPlayerDossier(recentMatches, { accountId, scope, source: recentSource }) as unknown as PlayerDossier,
    [recentMatches, accountId, scope, recentSource],
  );
  const dossier = remoteDossier && remoteDossier.scope === scope ? remoteDossier : localDossier;

  // Invalidate generated AI output and abort in-flight streams whenever account, scope, OR UI language changes.
  useEffect(() => {
    diagAbortRef.current?.abort();
    diagAbortRef.current = null;
    askAbortRef.current?.abort();
    askAbortRef.current = null;
    setRunning(false);
    setAsking(false);
    setResult(null);
    setErrMsg(null);
    setAskTurns([]);
    setAskErr(null);
  }, [accountId, scope, lang]);

  useEffect(() => {
    setRemoteDossier(null);
    const ac = new AbortController();
    void fetchPlayerDossier(accountId, { scope, signal: ac.signal }).then((d) => {
      if (!ac.signal.aborted && d) setRemoteDossier(d);
    });
    return () => ac.abort();
  }, [accountId, scope]);

  useEffect(() => () => {
    diagAbortRef.current?.abort();
    askAbortRef.current?.abort();
  }, []);

  const matchSlotMap = useMemo(() => {
    const map = new Map<number, number | null>();
    for (const m of recentMatches) map.set(m.match_id, m.slot ?? null);
    for (const m of dossier.matches ?? []) {
      if (!map.has(m.match_id)) map.set(m.match_id, m.slot ?? null);
    }
    return map;
  }, [recentMatches, dossier]);

  const matchHref = (matchId: number, fallbackSlot?: number | null) => {
    const slot = fallbackSlot ?? matchSlotMap.get(matchId) ?? null;
    return `/r/${matchId}?${slot != null ? `p=${slot}&` : ''}lang=${lang}`;
  };

  const runDiagnosis = async () => {
    if (running || dossier.overview.analyzed_games === 0) return;
    diagAbortRef.current?.abort();
    const ac = new AbortController();
    diagAbortRef.current = ac;
    setRunning(true);
    setErrMsg(null);
    let gotReady = false;
    try {
      await runPlayerCoachStream(
        accountId,
        { scope, lang, mode: 'diagnosis' },
        {
          onReady: (payload) => {
            gotReady = true;
            setResult(payload);
          },
          onError: (code) => {
            setErrMsg(errorCopy(code, 0, L));
          },
        },
        ac.signal,
      );
      if (!ac.signal.aborted && !gotReady) {
        setErrMsg((prev) => prev ?? L(T.errFailed));
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError' || ac.signal.aborted) return;
      if (e instanceof CoachApiError) setErrMsg(errorCopy(e.code, e.status, L));
      else setErrMsg(L(T.errFailed));
    } finally {
      if (diagAbortRef.current === ac) setRunning(false);
    }
  };

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = askInput.trim();
    if (!q || asking || dossier.overview.analyzed_games === 0) return;
    askAbortRef.current?.abort();
    const ac = new AbortController();
    askAbortRef.current = ac;
    setAsking(true);
    setAskErr(null);
    let answered = false;
    try {
      await runPlayerCoachStream(
        accountId,
        {
          scope,
          lang,
          mode: 'ask',
          question: q,
          history: askTurns.slice(-4),
          ...(result?.review ? { diagnosis: result.review } : {}),
        },
        {
          onAskText: (text) => {
            answered = true;
            setAskTurns((prev) => [...prev, { q, a: text }]);
            setAskInput('');
          },
          onError: (code) => {
            setAskErr(errorCopy(code, 0, L));
          },
        },
        ac.signal,
      );
      if (!ac.signal.aborted && !answered) {
        setAskErr((prev) => prev ?? L(T.errFailed));
      }
    } catch (e2) {
      if ((e2 as Error)?.name === 'AbortError' || ac.signal.aborted) return;
      if (e2 instanceof CoachApiError) setAskErr(errorCopy(e2.code, e2.status, L));
      else setAskErr(L(T.errFailed));
    } finally {
      if (askAbortRef.current === ac) setAsking(false);
    }
  };

  const ov = dossier.overview;
  const st = dossier.streak.current_streak;
  const rq = dossier.sessions.quick_requeue_after_loss;
  const deathDelta = dossier.contrasts.deltas_loss_minus_win?.deaths ?? null;
  const excludedText = formatExcludedSummary(ov.excluded_non_standard, L);
  const ctaLabel = result
    ? L(T.ctaRerun)
    : st?.kind === 'loss' && st.count >= 2
      ? L(T.ctaStreak).replace('{n}', String(st.count))
      : L(T.ctaDefault);

  const formatDelta = (n: number, l: Lang) => {
    const sign = n > 0 ? '+' : '';
    return l === 'zh' ? `${sign}${n} 次` : `${sign}${n}`;
  };

  return (
    <section id="player-coach" className="plc" aria-label={L(T.title)}>
      <div className="plc-head">
        <div>
          <h2 className="pl-sec-title">{L(T.title)}</h2>
          <p className="plc-sub">{L(T.subtitle)}</p>
        </div>
        <div className="plc-controls">
          <div className="cx-filter-bar" role="group" aria-label={L(T.scopeGroup)}>
            {([
              ['standard', T.scopeStandard],
              ['ranked', T.scopeRanked],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`cx-filter-pill ${scope === id ? 'is-on' : ''}`}
                aria-pressed={scope === id}
                onClick={() => setScope(id)}
              >
                {L(label)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="plc-cta"
            disabled={running || ov.analyzed_games === 0}
            onClick={() => void runDiagnosis()}
          >
            {running ? L(T.working) : ctaLabel}
          </button>
        </div>
      </div>

      {/* Layer A: Instant deterministic telemetry strip (0 LLM calls) */}
      {ov.analyzed_games > 0 ? (
        <div className="plc-strip">
          <span className="plc-chip">
            {L(T.chipSample)
              .replace('{n}', String(ov.analyzed_games))
              .replace('{w}', String(ov.wins))
              .replace('{l}', String(ov.losses))}
          </span>
          {st && (
            <span className={`plc-chip is-streak-${st.kind}`}>
              {L(st.kind === 'loss' ? T.chipLossStreak : T.chipWinStreak).replace('{n}', String(st.count))}
            </span>
          )}
          {rq && rq.decided > 0 && (
            <span className="plc-chip">
              {L(T.chipRequeue).replace('{w}', String(rq.wins)).replace('{l}', String(rq.losses))}
            </span>
          )}
          {dossier.heroes.unique_heroes > 0 && (
            <span className="plc-chip">
              {L(T.chipHeroes)
                .replace('{u}', String(dossier.heroes.unique_heroes))
                .replace('{n}', String(ov.analyzed_games))}
            </span>
          )}
          {deathDelta != null && (
            <span className="plc-chip">
              {L(T.chipDeathDelta).replace('{d}', formatDelta(deathDelta, lang))}
            </span>
          )}
          {dossier.trends && dossier.trends.games_parsed > 0 && (
            <span className="plc-chip is-replays">
              {L(T.chipCached).replace('{n}', String(dossier.trends.games_parsed))}
            </span>
          )}
        </div>
      ) : (
        <p className="cx-muted plc-empty">{L(T.noStandard)}</p>
      )}

      {excludedText && <p className="plc-excluded">{excludedText}</p>}
      {errMsg && <p className="cx-err" role="alert">{errMsg}</p>}
      {running && !result && <p className="plc-working" role="status">{L(T.working)}</p>}

      {/* Layer B: Verified AI Cross-Match Diagnosis */}
      {result?.review && (
        <div className="plc-report">
          <p className="plc-verdict">{result.review.verdict}</p>

          {result.review.patterns.length > 0 && (
            <div className="plc-block">
              <h3 className="plc-block-title">{L(T.patternsTitle)}</h3>
              <div className="plc-cards">
                {result.review.patterns.map((p, idx) => (
                  <article key={idx} className="plc-card">
                    <h4 className="plc-card-title">{p.title}</h4>
                    <p className="plc-card-claim">{p.claim}</p>
                    {p.evidence.length > 0 && (
                      <ul className="plc-ev-list">
                        {p.evidence.map((ev, eIdx) => (
                          <li key={eIdx} className="plc-ev-item">
                            <span>{ev.fact}</span>
                            {Array.isArray(ev.match_ids) && ev.match_ids.length > 0 && (
                              <span className="plc-match-links">
                                {ev.match_ids.map((mid) => (
                                  <Link key={mid} to={matchHref(mid)} className="plc-match-pill">
                                    {L(T.matchTag).replace('{id}', String(mid))}
                                  </Link>
                                ))}
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {p.actions.length > 0 && (
                      <ul className="plc-action-list">
                        {p.actions.map((a, aIdx) => (
                          <li key={aIdx}>
                            <strong>{L(T.whenLabel)}:</strong> {a.when} · <strong>{L(T.doLabel)}:</strong> {a.do} — {a.why}
                          </li>
                        ))}
                      </ul>
                    )}
                  </article>
                ))}
              </div>
            </div>
          )}

          {result.review.positives.length > 0 && (
            <div className="plc-block">
              <h3 className="plc-block-title">{L(T.positivesTitle)}</h3>
              <div className="plc-cards is-compact">
                {result.review.positives.map((pos, idx) => (
                  <article key={idx} className="plc-card is-positive">
                    <h4 className="plc-card-title">{pos.title}</h4>
                    <p className="plc-card-claim">{pos.detail}</p>
                  </article>
                ))}
              </div>
            </div>
          )}

          {result.review.next_session_plan.length > 0 && (
            <div className="plc-block">
              <h3 className="plc-block-title">{L(T.nextPlanTitle)}</h3>
              <ol className="plc-plan-list">
                {result.review.next_session_plan.map((step, idx) => (
                  <li key={idx}>
                    <strong>{step.when}</strong> → {step.do}
                    <span className="plc-plan-why"> ({L(T.whyLabel)}: {step.why})</span>
                  </li>
                ))}
              </ol>
            </div>
          )}

          {result.review.priority_matches.length > 0 && (
            <div className="plc-block">
              <h3 className="plc-block-title">{L(T.priorityTitle)}</h3>
              <div className="plc-priority-list">
                {result.review.priority_matches.map((pm) => (
                  <div key={pm.match_id} className="plc-priority-row">
                    <div className="plc-priority-info">
                      <strong>{pm.hero}</strong>
                      {pm.kda && <span className="cx-recent-kda">{pm.kda.join('/')}</span>}
                      <span className="plc-priority-why">{pm.why}</span>
                    </div>
                    <Link to={matchHref(pm.match_id, pm.slot)} className="plc-open-link">
                      {L(T.openReplay)}
                    </Link>
                  </div>
                ))}
              </div>
            </div>
          )}

          {result.review.blind_spots.length > 0 && (
            <div className="plc-blind">
              <strong>{L(T.blindSpotsTitle)}:</strong> {result.review.blind_spots.join(' ')}
            </div>
          )}

          {/* Follow-up Q&A */}
          <div className="plc-ask">
            <h3 className="plc-block-title">{L(T.askTitle)}</h3>
            {askTurns.length > 0 && (
              <div className="plc-ask-history">
                {askTurns.map((turn, idx) => (
                  <div key={idx} className="plc-ask-turn">
                    <p className="plc-ask-q">{turn.q}</p>
                    <p className="plc-ask-a">{turn.a}</p>
                  </div>
                ))}
              </div>
            )}
            <form className="plc-ask-form" onSubmit={handleAsk}>
              <input
                type="text"
                value={askInput}
                maxLength={500}
                placeholder={L(T.askPlaceholder)}
                aria-label={L(T.askTitle)}
                onChange={(e) => setAskInput(e.target.value)}
                disabled={asking}
              />
              <button type="submit" className="plc-ask-btn" disabled={asking || !askInput.trim()}>
                {asking ? L(T.asking) : L(T.askBtn)}
              </button>
            </form>
            {askErr && <p className="cx-err" role="alert">{askErr}</p>}
          </div>

          <p className="plc-meta-foot">
            {L(T.statelessNote)}
            {result.model ? ` · ${result.model}` : ''}
          </p>
        </div>
      )}
    </section>
  );
};
