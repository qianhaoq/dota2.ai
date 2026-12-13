import React, { useEffect, useRef, useState } from 'react';
import { useLang } from '../coach/ui';
import { ByokKeyBar } from '../coach/OwnModel';
import { AgentApiError, type AdvisorEvidence } from '../agent/api';
import { askOnSurface } from '../agent/advisorClient';
import { choicesFor, guideFor, tactics } from './guide';
import { Icon, T, words } from './ui';
import type { Hero, Run } from './api';

const C = {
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
};

function QuickAnswers({ hero }: { hero: Hero }) {
  const { lang, L } = useLang();
  const g = guideFor(hero.key, lang)!;
  const replies = [
    [L(C.first), g.primary + ' · ' + g.opening],
    [L(C.pivot), g.pivot + ' · ' + g.alternate],
    [L(C.buy), g.items.join(' → ') + '. ' + g.items[2] + ' = ' + g.parts.join(' + ')],
    [L(C.final), g.boss + ' ' + L(tactics.encore)],
  ];
  return <section className="mw-faq">
    <h3>{L(C.faq)} · {L(hero)}</h3>
    {replies.map(([q, a]) => (
      <details key={q}>
        <summary>{q}<Icon name="down" size={16} /></summary>
        <p>{a}</p>
      </details>
    ))}
  </section>;
}

type Turn = { q: string; a: string; evidence: AdvisorEvidence[] };
function errorCopy(code: string) {
  if (code.startsWith('byok_')) return C.key;
  if (['rate_limited', 'caller_daily_cap', 'daily_cap', 'busy'].includes(code)) return T.limited;
  if (code === 'unsupported_answer') return C.unsupported;
  if (code === 'unavailable') return C.noModel;
  if (code === 'hero_mismatch') return C.mismatch;
  return C.failed;
}

export function Conversation({ hero, run, roll }: { hero: Hero; run?: Run; roll?: string[] }) {
  const { lang, L } = useLang();
  const options = roll?.length ? choicesFor(hero.key, lang).filter(o => roll.includes(o.key)).map(o => o.name) : [];
  const [question, setQuestion] = useState(options.length ? L(C.compare) : '');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const startReview = run && !turns.length;
  const prompt = startReview ? L(C.prompt) : turns.length ? L(C.follow) : L(C.question);
  const send = async () => {
    if (busy || controller.current) return;
    const q = question.trim() || (startReview ? L(C.prompt) : '');
    if (!q) return;
    const ac = new AbortController();
    controller.current = ac;
    setBusy(true);
    setError('');
    let answer = '';
    let evidence: AdvisorEvidence[] = [];
    let failure = '';
    try {
      await askOnSurface('/api/pve/chat', {
        lang, hero: hero.key, question: q, mode: run ? 'review' : 'ask', run, roll,
        history: turns.slice(-4).map(({ q, a }) => ({ q, a })),
      }, {
        onStep: () => {},
        onText: text => { answer = text; },
        onEvidence: rows => { evidence = rows; },
        onError: code => { failure = code; },
      }, ac.signal);
      if (ac.signal.aborted) return;
      if (failure || !answer || !evidence.length) setError(failure || 'unsupported_answer');
      else {
        setTurns(prev => [...prev, { q, a: answer, evidence }]);
        setQuestion('');
      }
    } catch (e) {
      if (!ac.signal.aborted) setError(e instanceof AgentApiError ? e.code : 'failed');
    } finally {
      if (controller.current === ac) {
        controller.current = null;
        if (!ac.signal.aborted) setBusy(false);
      }
    }
  };
  return (
    <div className={run ? 'mw-talk' : 'mw-body mw-talk'}>
      {!run && !options.length && !turns.length && <QuickAnswers hero={hero} />}
      <div className="mw-row">
        <h3><Icon name="ask" />{L(run ? C.review : C.ask)} · {L(hero)}</h3>
        {turns.length > 0 && <button type="button" className="mw-text" disabled={busy} onClick={() => { setTurns([]); setError(''); setQuestion(''); }}>{L(C.reset)}</button>}
      </div>
      {!!options.length && <p className="mw-tag">{options.join(' · ')}</p>}
      <div className="mw-history" aria-live="polite">
        {turns.map(({ q, a, evidence }, i) => (
          <article key={i}>
            <p className="mw-question">{q}</p>
            <p className="mw-tag">{L(T.coach)}</p>
            <p className="mw-answer">{a}</p>
            <details open={!!run}>
              <summary>{L(C.refs)} · {evidence.length}<Icon name="down" size={15} /></summary>
              {evidence.map((row, idx) => <div className="mw-ref" key={idx}>
                <strong>{L(C[row.kind])} · {row.label}</strong>
                <p>{row.detail}</p>
              </div>)}
            </details>
          </article>
        ))}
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
          {busy ? <button type="button" className="mw-secondary" onClick={() => { controller.current?.abort(); controller.current = null; setBusy(false); }}>
            <Icon name="close" size={16} /> {L(T.stop)}
          </button> : <button className="mw-primary" type="submit" disabled={!startReview && !question.trim()}>
            <Icon name={startReview ? 'review' : 'send'} size={16} />{L(startReview ? C.review : T.submit)}
          </button>}
        </div>
      </form>
      {busy && <p role="status" className="mw-note">{L(C.thinking)}</p>}
      {error && <p role="alert" className="mw-error">{L(errorCopy(error))}</p>}
      <ByokKeyBar onSaved={() => setError('')} />
    </div>
  );
}
