import React, { useEffect, useRef, useState } from 'react';
import { useLang } from '../coach/ui';
import { ByokKeyBar } from '../coach/OwnModel';
import { AgentApiError, type AdvisorEvidence, type ToolStep } from '../agent/api';
import { askOnSurface } from '../agent/advisorClient';
import { CoachReply, CoachSource } from './CoachReply';
import { combat, counters, defense, encounters, gem, rooms, type AttackTopic } from './combat';
import { choicesFor, clearsFor, drillFor, drills, exchange, guideFor, heroes, labels, loadoutFor, moveKeys, plans, tactics, tierNames, timeOf, type Move } from './guide';
import type { PointChoice } from './Playbook';
import { Icon, T, words } from './ui';
import type { Hero, Run } from './api';

const C = {
  room: words('How do I play this room and what should I watch for?', '这关怎么打，有哪些容易踩的坑？', 'Как пройти этот этап и чего опасаться?', '¿Cómo paso esta sala y qué peligros hay?'),
  vs: words('How do I survive this attack? Which item should I delay for a save?', '这招怎么扛，保命装应该替掉或推迟哪件？', 'Как пережить эту атаку и покупку чего отложить ради защиты?', '¿Cómo sobrevivo a este golpe y qué compra aplazo para defenderme?'),
  points: words('How should I allocate these points before the run, and why?', '局外这些点数优先投哪几格？为什么？', 'Куда вложить эти очки перед забегом и почему?', '¿Cómo distribuyo estos puntos antes de jugar y por qué?'),
  tier: words('How do I play this hero? How hard is it?', '这个英雄怎么打？上手难吗？', 'Как играть за этого героя? Насколько это сложно?', '¿Cómo juego con este héroe? ¿Qué tan difícil es?'),
  order: words('How did a winning team level and shop?', '有通关局的加点和出装顺序吗？', 'Какими были прокачка и покупки в победном забеге?', '¿Qué se mejoró y compró en una victoria?'),
  apply: words('What should I click first, which skill do I save and when can I attack again?', '第一下点哪儿、留哪个技能、什么时候能打回去？', 'Куда нажать сначала, какое умение сохранить и когда снова бить?', '¿Dónde hago clic, qué habilidad guardo y cuándo vuelvo a atacar?'),
  compare: words('Which of these souvenirs would you take for N5? How should I adapt my build?', '这几件纪念品打 N5 怎么选？拿到后技能和出装怎么调整？', 'Какой из этих сувениров взять на N5? Как изменить прокачку и сборку?', '¿Cuál de estos recuerdos elegirías para N5? ¿Cómo adapto las habilidades y los objetos?'),
  faq: words('Quick answers', '速查问答', 'Быстрые ответы', 'Respuestas rápidas'),
  first: words('Which souvenir should I start with?', '开局选哪个纪念品？', 'Какой сувенир взять первым?', '¿Con qué recuerdo empiezo?'),
  pivot: words('What if I miss my first choice?', '没刷到首选怎么办？', 'Что взять вместо него?', '¿Y si no aparece mi primera opción?'),
  final: words('How do I survive the second health bar?', '第二条血怎么活下来？', 'Как пережить вторую фазу?', '¿Cómo sobrevivo a la segunda barra?'),
  buy: words('What should I build?', '装备先做什么？', 'Что собрать?', '¿Qué objetos compro?'),
  ask: words('Ask the event coach', '问活动教练', 'Спросить тренера', 'Pregunta al entrenador'),
  question: words('Describe your choices, squad or boss problem…', '说说你刷到的纪念品、阵容，或卡在哪一招…', 'Опиши сувениры, команду или атаку босса…', 'Describe tus recuerdos, equipo o el ataque que te cuesta…'),
  follow: words('Ask a follow-up…', '继续追问…', 'Задать ещё вопрос…', 'Sigue preguntando…'),
  review: words('Review this run', '复盘这局', 'Разобрать забег', 'Analizar partida'),
  prompt: words('What should I change on my next N5 attempt with this hero?', '结合这局，我用这个英雄再打 N5，最值得调整什么？', 'Что изменить в следующем забеге на N5 этим героем?', '¿Qué cambio me conviene hacer en el próximo intento de N5 con este héroe?'),
  reset: words('Clear chat', '清空对话', 'Очистить чат', 'Borrar chat'),
  thinking: words('Checking the guide and available records…', '正在对照攻略和已有记录…', 'Сопоставляю гайд с записями…', 'Consultando la guía y los registros…'),
  guide: words('Guide', '攻略建议', 'Гайд', 'Guía'),
  match: words('Match', '对局记录', 'Матч', 'Registro'),
  community: words('Community log', '社区记录', 'Данные сообщества', 'Comunidad'),
  reported: words('Self-reported', '玩家自述', 'С твоих слов', 'Tu relato'),
  sample: words('Sample', '社区样本', 'Выборка', 'Muestra'),
  refs: words('What this is based on', '查看依据', 'Основания', 'Ver referencias'),
  noModel: words('The AI coach is unavailable. You can still use the guide and quick answers.', 'AI 教练暂时不可用，仍可查看攻略和速查问答。', 'ИИ-тренер недоступен. Гайд и быстрые ответы доступны.', 'El entrenador de IA no está disponible. Puedes ver la guía y las respuestas rápidas.'),
  mismatch: words('Select a hero who played in this match.', '请从这局的四名英雄中选择。', 'Выбери участника этого матча.', 'Elige un héroe de esta partida.'),
  key: words('Check your DeepSeek key and balance or remove the key to use the site model.', '请检查 DeepSeek 密钥、余额及服务状态，或移除密钥使用站点模型。', 'Проверь ключ и баланс DeepSeek или убери ключ для использования модели сайта.', 'Revisa tu clave y saldo de DeepSeek o quita la clave para usar el modelo del sitio.'),
  unsupported: words('The answer could not be verified. Try a more specific question.', '这次回答未能通过核验。可以换一个更具体的问题重试。', 'Ответ не удалось проверить. Попробуй задать более точный вопрос.', 'No se pudo verificar la respuesta. Prueba con una pregunta más concreta.'),
  failed: words('Could not complete this turn. Check the match or try again.', '本次回答未完成，请检查对局信息或重试。', 'Не удалось получить ответ. Проверь матч или повтори попытку.', 'No se pudo responder. Revisa la partida o vuelve a intentarlo.'),
  privacy: words('Omit names, Steam IDs and account details.', '请勿填写姓名、Steam ID 或账号信息。', 'Не указывай имя, Steam ID и личные данные.', 'Omite nombres, Steam ID y datos de cuenta.'),
  squad: words('Teammates (optional, up to 3)', '队友阵容（可选，最多 3 位）', 'Союзники (до 3, необязательно)', 'Compañeros (opcional, hasta 3)'),
  squadPrompt: words('How should our squad split roles, wave clear, saves and souvenirs for N5?', '我们这套阵容打 N5 怎么分工清场、保命、救箱子和选纪念品？', 'Как нашей команде распределить роли, зачистку, спасения и сувениры на N5?', '¿Cómo debería repartir roles, limpieza, salvadas y recuerdos este equipo para N5?'),
  clearSquad: words('Clear teammates', '清空队友', 'Сбросить союзников', 'Quitar compañeros'),
  checking: words('Checking', '查阅', 'Проверка', 'Consultando'),
};

const TOOL_LABELS: Record<string, ReturnType<typeof words>> = {
  pve_hero_guide: words('Hero guide', '英雄打法', 'Гайд героя', 'Guía del héroe'),
  pve_souvenir_compare: words('Souvenirs', '纪念品对比', 'Сувениры', 'Recuerdos'),
  pve_items_and_augments: words('Items & augments', '装备与强化', 'Предметы и усиления', 'Objetos y mejoras'),
  pve_encounter_math: words('Boss & survival math', '首领与承伤算力', 'Босс и расчёт урона', 'Jefe y cálculo de daño'),
  pve_squad_analysis: words('Squad synergy', '4 人阵容协同', 'Синергия отряда', 'Sinergia del equipo'),
  pve_exchange_planner: words('Strange Exchange', '局外点数规划', 'Обмен диковин', 'Intercambio'),
  pve_verified_clears: words('N5 clear examples', 'N5 通关实录', 'Победы на N5', 'Victorias N5'),
  pve_run_inspection: words('Run record', '本局战报与记录', 'Запись забега', 'Registro de partida'),
  pve_replay_boss_audit: words('Replay boss audit', '录像首领审计', 'Разбор боссов из реплея', 'Auditoría de jefes del replay'),
  pve_replay_death_audit: words('Replay death audit', '录像阵亡审计', 'Разбор смертей из реплея', 'Auditoría de muertes del replay'),
};

function QuickAnswers({ hero, active }: { hero: Hero; active: number }) {
  const { lang, L } = useLang();
  const g = guideFor(hero.key, lang, !!active)!;
  const plan = plans[hero.key as keyof typeof plans];
  const save = defense[hero.key as keyof typeof defense];
  const runs = clearsFor(hero.key, lang);
  const replies = [
    [L(C.first), g.primary + ' · ' + g.opening],
    [L(C.pivot), g.pivot + ' · ' + g.alternate],
    [L(C.buy), g.items.join(' → ') + '. ' + g.items[2] + ' = ' + g.parts.join(' + ')],
    [L(combat.augment) + ' · ' + (active ? g.pivot : g.primary), plan.augments[active].map(n => gem(n, lang).label).join(' → ')],
    [L(words('Which save?', '保命装买什么？', 'Что купить для спасения?', '¿Qué defensa compro?')),
      L(counters[save.tool as keyof typeof counters].name) + ' · ' + L(save.tip)],
    [L(C.final), g.boss + ' ' + L(tactics.encore)],
    [L(C.tier), L(tierNames[hero.tier - 1]) + ' · ' + g.challenge],
    [L(labels.skillPlan), g.skillPlan],
    ...(['luck', 'offers'] as const).map(key => {
      const item = exchange.lessons[key];
      return [L(item.title), L(item.body)];
    }),
  ];
  return <section className="mw-faq">
    <h3>{L(C.faq)} · {L(hero)}</h3>
    {replies.map(([q, a]) => (
      <details key={q}>
        <summary>{q}<Icon name="down" size={16} /></summary>
        <p>{a}</p>
      </details>
    ))}
    {!!runs.length && <details>
      <summary>{L(C.order)}<Icon name="down" size={16} /></summary>
      {runs.map(run => <p key={run.id}>
        <strong>#{run.id} · {run.name}</strong><br />
        {run.early && <>{L(labels.unlock)} · {run.early}<br /></>}
        {L(labels.levels)} · {run.skills.slice(0, 6).join(' → ')}<br />
        {L(labels.earlyBuys)} · {run.opening.map(p => timeOf(p.time) + ' ' + p.name).join(' → ')}<br />
        {L(labels.shopLog)} · {run.purchases.map(p => timeOf(p.time) + ' ' + p.name).join(' → ')}<br />
        {L(labels.inventory)} · {run.inventory.filter(Boolean).join(' · ')}
      </p>)}
    </details>}
    <details>
      <summary>{L(labels.move)}<Icon name="down" size={16} /></summary>
      {moveKeys.map(k => {
        const d = drillFor(k, hero.key, lang)!;
        return <details key={k}>
          <summary>{d.title}<Icon name="down" size={14} /></summary>
          <p>{d.signal}</p>
          <ol>{drills[k][lang].steps.map(s => <li key={s}>{s}</li>)}</ol>
          <p>{d.skill}</p><p>{d.fallback}</p>
        </details>;
      })}
    </details>
  </section>;
}

type Turn = { q: string; a: string; evidence: AdvisorEvidence[]; turn_manifest?: string };
function errorCopy(code: string) {
  if (code.startsWith('byok_')) return C.key;
  if (['rate_limited', 'caller_daily_cap', 'daily_cap', 'busy'].includes(code)) return T.limited;
  if (code === 'unsupported_answer') return C.unsupported;
  if (code === 'unavailable') return C.noModel;
  if (code === 'hero_mismatch') return C.mismatch;
  return C.failed;
}

export function Conversation({ hero, run, roll, topic, choice, build, verifiedId }: {
  hero: Hero; run?: Run; roll?: string[]; build?: string | null; topic?: Move | AttackTopic | null; choice?: PointChoice;
  verifiedId?: string | null;
}) {
  const { lang, L } = useLang();
  const [squad, setSquad] = useState<string[]>([]);
  const options = roll?.length ? choicesFor(hero.key, lang).filter(o => roll.includes(o.key)).map(o => o.name) : [];
  const threatQuestion = (t: AttackTopic) => {
    if ('room' in t) return [L(rooms[t.room].name), L(C.room)].join(' · ');
    const boss = encounters[t.boss];
    return [L(boss.name), L(boss.attacks.find(m => m.key === t.attack)!.cue), L(C.vs)].join(' · ');
  };
  const suggested = choice ? [choice.points + ' ' + L(labels.points), L(exchange.goals[choice.goal]), L(C.points)].join(' · ')
    : topic && typeof topic === 'object' ? threatQuestion(topic)
    : topic ? drills[topic][lang].title + ' · ' + L(C.apply)
    : options.length ? L(C.compare)
    : squad.length ? L(C.squadPrompt) : '';
  const [question, setQuestion] = useState(suggested);
  const lastSuggestion = useRef(suggested);
  useEffect(() => {
    const last = lastSuggestion.current;
    setQuestion(text => !text || text === last ? suggested : text);
    lastSuggestion.current = suggested;
  }, [suggested]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [steps, setSteps] = useState<ToolStep[]>([]);
  const [draftStream, setDraftStream] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const startReview = run && !turns.length;
  const prompt = startReview ? L(C.prompt) : turns.length ? L(C.follow) : L(C.question);
  const toggleTeammate = (key: string) => {
    setSquad(prev => prev.includes(key) ? prev.filter(k => k !== key) : prev.length < 3 ? [...prev, key] : prev);
  };
  const send = async () => {
    if (busy || controller.current) return;
    const q = question.trim() || (startReview ? L(C.prompt) : '');
    if (!q) return;
    const ac = new AbortController();
    controller.current = ac;
    setBusy(true);
    setError('');
    setSteps([]);
    setDraftStream('');
    let answer = '';
    let evidence: AdvisorEvidence[] = [];
    let manifest: string | undefined;
    let failure = '';
    try {
      await askOnSurface('/api/pve/chat', {
        lang, hero: hero.key, question: q, mode: run ? 'review' : 'ask', run, roll,
        ...(!run && squad.length ? { squad } : {}),
        choice, ...(build ? { build } : {}),
        history: turns.slice(-4).map(({ q, a, turn_manifest }) => ({ q, a, ...(turn_manifest ? { turn_manifest } : {}) })),
      }, {
        onStep: step => { if (!ac.signal.aborted) setSteps(prev => [...prev, step]); },
        onDelta: delta => {
          answer += delta;
          if (!ac.signal.aborted) setDraftStream(answer);
        },
        onReplace: text => {
          answer = text;
          if (!ac.signal.aborted) setDraftStream(answer);
        },
        onText: text => { answer = text; },
        onEvidence: rows => { evidence = rows; },
        onManifest: m => { manifest = m; },
        onError: code => { failure = code; },
      }, ac.signal);
      if (ac.signal.aborted) return;
      if (failure || !answer || !evidence.length) setError(failure || 'unsupported_answer');
      else {
        setTurns(prev => [...prev, { q, a: answer, evidence, ...(manifest ? { turn_manifest: manifest } : {}) }]);
        setQuestion('');
      }
    } catch (e) {
      if (!ac.signal.aborted) setError(e instanceof AgentApiError ? e.code : 'failed');
    } finally {
      if (controller.current === ac) {
        controller.current = null;
        if (!ac.signal.aborted) {
          setBusy(false);
          setSteps([]);
          setDraftStream('');
        }
      }
    }
  };
  return (
    <div className={run ? 'mw-talk' : 'mw-body mw-talk'}>
      <div className="mw-row">
        <h3><Icon name="ask" />{L(run ? C.review : C.ask)} · {L(hero)}</h3>
        {turns.length > 0 && <button type="button" className="mw-text" disabled={busy} onClick={() => { setTurns([]); setError(''); setQuestion(''); }}>{L(C.reset)}</button>}
      </div>
      {!!options.length && <p className="mw-tag">{options.join(' · ')}</p>}
      {!run && <details className="mw-squad-picker">
        <summary>{L(C.squad)}{squad.length ? ` · ${squad.map(k => L(heroes.find(h => h.key === k)!)).join(' · ')}` : ''}<Icon name="down" size={14} /></summary>
        <div className="mw-squad-grid">
          {heroes.filter(h => h.key !== hero.key).map(h => (
            <button key={h.key} type="button" aria-pressed={squad.includes(h.key)}
              disabled={!squad.includes(h.key) && squad.length >= 3}
              onClick={() => toggleTeammate(h.key)}>{L(h)}</button>
          ))}
        </div>
        {!!squad.length && <button type="button" className="mw-text" onClick={() => setSquad([])}>{L(C.clearSquad)}</button>}
      </details>}
      {(topic || choice) && suggested !== question && <button type="button" className="mw-text" disabled={busy}
        onClick={() => setQuestion(suggested)}>{suggested}</button>}
      <div className="mw-history" aria-live="polite">
        {turns.map(({ q, a, evidence }, i) => (
          <article key={i}>
            <p className="mw-question">{q}</p>
            <p className="mw-tag">{L(T.coach)}</p>
            <CoachReply answer={a} />
            <details open={!!run}>
              <summary>{L(C.refs)} · {evidence.length}<Icon name="down" size={15} /></summary>
              {evidence.map((row, idx) => <CoachSource key={idx} row={row} label={L(C[row.kind])} hero={hero}
                verifiedId={verifiedId && verifiedId === run?.id ? verifiedId : null} />)}
            </details>
          </article>
        ))}
        {busy && (steps.length > 0 || draftStream) && (
          <article className="mw-stream-draft">
            {steps.length > 0 && <div className="mw-steps" role="status">
              {steps.map((s, idx) => (
                <span key={idx} className="mw-step-chip">
                  {L(C.checking)} {TOOL_LABELS[s.tool] ? L(TOOL_LABELS[s.tool]) : s.tool}{s.about ? ` · ${s.about}` : ''}
                </span>
              ))}
            </div>}
            {draftStream && <CoachReply answer={draftStream} />}
          </article>
        )}
      </div>
      <form onSubmit={e => { e.preventDefault(); void send(); }}>
        <textarea aria-label={prompt} rows={startReview ? 2 : 3} maxLength={600} placeholder={prompt}
          value={question} onChange={e => setQuestion(e.target.value)} disabled={busy}
          onKeyDown={e => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }} />
        <div className="mw-row">
          <span className="mw-note">{L(C.privacy)}</span>
          {busy ? <button type="button" className="mw-secondary" onClick={() => { controller.current?.abort(); controller.current = null; setBusy(false); setSteps([]); setDraftStream(''); }}>
            <Icon name="close" size={16} /> {L(T.stop)}
          </button> : <button className="mw-primary" type="submit" disabled={!startReview && !question.trim()}>
            <Icon name={startReview ? 'review' : 'send'} size={16} />{L(startReview ? C.review : T.submit)}
          </button>}
        </div>
      </form>
      {busy && !draftStream && <p role="status" className="mw-note">{L(C.thinking)}</p>}
      {error && <p role="alert" className="mw-error">{L(errorCopy(error))}</p>}
      <ByokKeyBar onSaved={() => setError('')} />
      {!run && !options.length && !squad.length && !turns.length && !topic && !choice && <QuickAnswers hero={hero} active={loadoutFor(hero.key, roll ?? [], build).active} />}
    </div>
  );
}
