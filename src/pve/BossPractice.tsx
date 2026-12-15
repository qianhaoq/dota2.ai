import React, { useState } from 'react';
import { useLang } from '../coach/ui';
import type { Hero } from './api';
import { drillFor, drills, labels, moveKeys, timeOf, type Move } from './guide';
import { Icon, SourceLink, words } from './ui';
import { MoveResponse } from './Encounters';
import { PositionMap } from './PositionMap';

const C = {
  player: words('You', '你', 'Ты', 'Tú'),
  click: words('Move here', '下一次点地', 'Куда идти', 'Destino'),
  inspect: words('Check slot', '查看装备格', 'Проверь слот', 'Revisar espacio'),
  aim: words('Attack target', '集火目标', 'Цель атаки', 'Objetivo'),
  danger: words('Danger', '危险', 'Опасность', 'Peligro'),
  ally: words('Ally', '队友', 'Союзник', 'Aliado'),
  diagram: words('Select a step to see the route. Diagram not to scale.', '点步骤看走位。示意图未按比例绘制。', 'Выбери шаг, чтобы увидеть путь. Схема без масштаба.', 'Elige un paso para ver la ruta. Esquema sin escala.'),
  demo: words('Match clock', '局内时间', 'Время в матче', 'Tiempo de partida'),
  source: words('Game data', '技能数据', 'Данные игры', 'Datos del juego'),
  ask: words('Ask about this move', '带着这一招去提问', 'Спросить об этой атаке', 'Preguntar por este ataque'),
  recall: words('Which attack do you remember?', '你记得当时是哪一招？', 'Какую атаку ты помнишь?', '¿Qué ataque recuerdas?'),
  steps: words('What to do', '操作步骤', 'Порядок действий', 'Pasos'),
  step: words('Step @', '第 @ 步', 'Шаг @', 'Paso @'),
  example: words('Match example', '实战片段', 'Пример из матча', 'Ejemplo de partida'),
};

interface PickerProps {
  move: Move | null;
  select: (key: Move) => void;
}
export function MovePicker({ move, select }: PickerProps) {
  const { lang, L } = useLang();
  return <div className="mw-moves" role="group" aria-label={L(labels.move)}>
    {moveKeys.map(k => <button key={k} type="button" onClick={() => select(k)}
      aria-pressed={move === k}>{drills[k][lang].title}</button>)}
  </div>;
}

function Walkthrough({ hero, move, encore }: { hero: Hero; move: Move; encore: boolean }) {
  const { lang, L } = useLang();
  const drill = drillFor(move, hero.key, lang)!;
  const [step, setStep] = useState(0);
  const target = move === 'thief' && step !== 1 ? C.inspect
    : (move === 'thief' || move === 'rescue') && step === 1 ? C.aim : C.click;
  return <>
    <h4 className="mw-signal">{drill.signal}</h4>
    <div className="mw-walk">
      <figure>
        <PositionMap move={move} step={step} />
        <figcaption>
          <span><i className="mw-you" />{L(C.player)}</span>
          <span><i className="mw-dest" />{L(target)}</span>
          <span><i className="mw-danger" />{L(C.danger)}</span>
          {['rescue', 'thief', 'whip', 'unicycle'].includes(move) && <span><i className="mw-ally" />{L(C.ally)}</span>}
        </figcaption>
        <p className="mw-note">{L(C.diagram)}</p>
      </figure>
      <div>
        <ol className="mw-steps" aria-label={L(C.steps)}>
          {drills[move][lang].steps.map((s, i) => (
            <li key={i}>
              <button type="button" onClick={() => setStep(i)} aria-pressed={step === i}>
                <b>{i + 1}</b><span className="mw-step-copy">{s}</span>
                <span className="mw-step-tab">{L(C.step).replace('@', String(i + 1))}</span>
              </button>
            </li>
          ))}
        </ol>
        <p className="mw-step-detail" aria-live="polite">{drills[move][lang].steps[step]}</p>
      </div>
    </div>
    <div className="mw-fix"><strong>{L(hero)}</strong> {drill.skill}</div>
    <p className="mw-if"><strong>{L(labels.recovery)}</strong> {drill.fallback}</p>
    <MoveResponse move={move} encore={encore} />
    <details className="mw-film">
      <summary><span>{L(C.example)} · {timeOf(drill.time)}</span><Icon name="down" size={16} /></summary>
      <div className="mw-row">
        <SourceLink href={'https://www.opendota.com/matches/' + drill.match}>
          {L(C.demo)} · #{drill.match} · {timeOf(drill.time)}
        </SourceLink>
        <SourceLink href={drill.source}>{L(C.source)}</SourceLink>
      </div>
      <p>{drill.example}</p>
    </details>
  </>;
}

export function BossPractice({ hero, move, select, ask, encore }: {
  encore: boolean;
  hero: Hero; move: Move | null; select: (key: Move | null) => void; ask: (key: Move) => void;
}) {
  const { L, lang } = useLang();
  const current = move ?? 'spotlight';
  return <details className="mw-practice" open={!!move} onToggle={e => {
    if (!e.currentTarget.open && move) select(null);
    if (e.currentTarget.open && !move) select('spotlight');
  }}>
    <summary>
      <span><Icon name="crown" />{L(labels.move)} · {moveKeys.length}{lang === 'zh' && ' 招'}</span><Icon name="down" size={18} />
    </summary>
    <MovePicker move={current} select={select} />
    <Walkthrough key={current} hero={hero} move={current} encore={encore} />
    <button type="button" className="mw-text" onClick={() => ask(current)}><Icon name="ask" size={16} />{L(C.ask)}</button>
  </details>;
}

// A remembered mechanic is optional and explicit. The replay summary alone
// cannot tell us which attack landed or where the player stood.
export function Recall({ hero, move, onChange, encore }: { encore: boolean; hero: Hero; move: Move | null; onChange: (v: Move | null) => void }) {
  const { L, lang } = useLang();
  const selected = move && drillFor(move, hero.key, lang);
  return <div className="mw-recall">
    <h4>{L(C.recall)} · {L(labels.reported)}</h4>
    <MovePicker move={move} select={k => onChange(k === move ? null : k)} />
    {selected && <div aria-live="polite" className="mw-ref">
      <strong>{L(labels.reviewCheck)}</strong>
      <p>{selected.check}</p>
      <p><strong>{L(hero)}</strong> {selected.skill}</p>
      <p><strong>{L(labels.recovery)}</strong> {selected.fallback}</p>
      <MoveResponse move={move!} encore={encore} />
      <details><summary>{L(C.steps)}<Icon name="down" size={16} /></summary>
        <ol>{drills[move!][lang].steps.map(s => <li key={s}>{s}</li>)}</ol>
      </details>
    </div>}
  </div>;
}
