import React, { useState } from 'react';
import { useLang } from '../coach/ui';
import { availability, offerUpgrade, timing, bossKeys, combat, counters, defense, encounters, npc, saves, target, toolKeys, type AttackTopic, type Boss, type Tool } from './combat';
import { labels, type Move } from './guide';
import { GuideIcon, Icon, SourceLink, words } from './ui';

const C = {
  counter: words('Which save to buy', '保命装怎么选', 'Какой предмет спасёт', 'Qué objeto defensivo comprar'),
  risk: words('Watch for', '别踩坑', 'Осторожно', 'Atención'),
  shop: words('Shop & upgrade options', '商店与升级去向', 'Лавка и улучшения', 'Tienda y mejoras'),
  boss: words('Choose your boss', '选择本关首领', 'Выбери босса', 'Elige el jefe'),
  attack: words('Choose an attack', '选择招式', 'Выбери атаку', 'Elige el ataque'),
  ask: words('Ask about this attack', '带着这招问配装', 'Спросить о предмете', 'Preguntar por esta habilidad'),
  source: words('Game data', '技能数据', 'Данные игры', 'Datos del juego'),
  gear: words('Use', '交装时机', 'Когда нажать', 'Cuándo usarlo'),
};

export function CounterItems({ hero, second }: { hero: string; second: string }) {
  const { lang, L } = useLang();
  const [tool, select] = useState<Tool | null>(null);
  const card = tool && counters[tool];
  const pick = defense[hero as keyof typeof defense];
  return <section className="mw-counter">
    <h3>{L(C.counter)}</h3>
    <div className="mw-tool-kit" role="group" aria-label={L(C.counter)}>
      {toolKeys.map(k => <button key={k} type="button" onClick={() => select(k === tool ? null : k)}
        aria-expanded={tool === k}>
        <GuideIcon id={'i-' + k} />
        <span><strong>{L(counters[k].name)}</strong><span>{L(counters[k].use)}</span></span>
      </button>)}
    </div>
    {!tool && <p className="mw-fit"><strong>{L(counters[pick.tool as Tool].name)}</strong>{L(pick.tip)}</p>}
    {card && tool && <div className="mw-tool-info">
      <p><strong>{target('i-' + tool, lang)}</strong> {L(card.press)}</p>
      <p><strong>{L(C.risk)}</strong> {L(card.risk)}</p>
      <p className="mw-note">
        {timing(tool, second, lang)}
      </p>
      <details><summary>{L(C.shop)}<Icon name="down" size={15} /></summary>
        <p>{[availability(hero, tool, lang), offerUpgrade(hero, tool, lang), L(combat.offer)].filter(Boolean).map(line => <span key={line}>{line}<br /></span>)}</p>
      </details>
    </div>}
  </section>;
}

const H = {
  test: words('Can I take one hit?', '这一击扛得住吗？', 'Переживу один удар?', '¿Aguanto un golpe?'),
  hp: words('Current HP', '当前生命', 'Текущее здоровье', 'Vida actual'),
  physical: words('Physical reduction %', '面板物理减伤 %', 'Физ. защита %', 'Reducción física %'),
  magic: words('Magic resistance %', '面板魔抗 %', 'Сопротивление магии %', 'Resistencia mágica %'),
  damage: words('Estimated hit', '预计掉血', 'Примерный урон', 'Daño estimado'),
  remaining: words('HP remaining', '剩余生命', 'Остаток здоровья', 'Vida restante'),
  danger: words('Lethal at this value. Dodge it.', '按此数值会倒地，必须躲。', 'Смертельно. Увернись.', 'Sería letal. Esquívalo.'),
  scope: words('Single base hit only. Use the current panel percentage. Ignores escalation, amplifiers, barriers, follow-up hits and damage over time.',
    '只估单次基础伤害。输入当前面板百分比。未计递增、增伤、护盾、后续连击和持续伤害。',
    'Один базовый удар по текущему проценту защиты. Без усилений, барьеров, нарастающего, повторного и периодического урона.',
    'Solo un impacto base con el porcentaje actual. Excluye escalado, amplificación, barreras, impactos posteriores y daño en el tiempo.'),
  input: words('Enter HP and the percentage shown on your hero panel.', '填写英雄面板中的生命和对应减伤百分比。', 'Введи здоровье и процент защиты из панели героя.', 'Introduce la vida y el porcentaje del panel.'),
};

type Damage = 'physical' | 'magic' | 'pure';
export function hitEstimate(base: number, hp: string, resist: string, type: Damage) {
  const health = Number(hp);
  const reduction = type === 'pure' ? 0 : Number(resist.replace(',', '.'));
  if (!hp.trim() || !Number.isSafeInteger(health) || health <= 0 || (type !== 'pure' && !resist.trim())
    || !Number.isFinite(reduction) || reduction < -100 || reduction > 100) return null;
  const damage = Math.ceil(base * (100 - reduction) / 100);
  return { damage, left: health - damage };
}

function HitCheck({ base, type }: { base: number; type: Damage }) {
  const { L } = useLang();
  const [hp, setHP] = useState('');
  const [reduction, setReduction] = useState('');
  const result = hitEstimate(base, hp, reduction, type);
  return <details className="mw-hit-check">
    <summary>
      <span data-damage={type}>{L(combat[type])} · {L(combat.base)} {base}</span>
      <span>{L(H.test)} <Icon name="down" size={14} /></span>
    </summary>
    <div>
      <label>{L(H.hp)}<input inputMode="numeric" type="number" min="1" value={hp} onChange={e => setHP(e.target.value)} /></label>
      {type !== 'pure' && <label>{L(H[type])}<input type="number" inputMode="decimal" min="-100" max="100" step="any"
        value={reduction} onChange={e => setReduction(e.target.value)} /></label>}
    </div>
    <output data-lethal={result && result.left <= 0}>{result
      ? L(H.damage) + ' ' + result.damage + ' · ' + (result.left <= 0 ? L(H.danger) : L(H.remaining) + ' ' + result.left)
      : type === 'pure' ? L(H.hp) : L(H.input)}</output>
    <p className="mw-note">{L(H.scope)}</p>
  </details>;
}

function Response({ tool, text, hit, type }: { tool: Tool; text: string; hit?: number | null; type: string }) {
  const { L } = useLang();
  return <>
    <div className="mw-escape">
      <div><GuideIcon id={'i-' + tool} /><strong>{L(counters[tool].name)}</strong></div>
      <p>{text}</p>
    </div>
    {hit && (type === 'physical' || type === 'magic' || type === 'pure') &&
      <HitCheck key={type} type={type} base={hit} />}
  </>;
}

export function MoveResponse({ move, encore }: { move: Move; encore: boolean }) {
  const { L } = useLang();
  const row = saves[move];
  return <div className="mw-move-response">
    <h4>{L(row.cue)} · {L(C.gear)}</h4>
    <Response tool={row.tool as Tool} type={row.type} text={L(row.save)} hit={row.hit?.[encore ? 1 : 0]} />
  </div>;
}

export function BossGuide({ boss, attack, select, ask }: {
  boss: Boss; attack: string | null; select: (boss: Boss, attack?: string) => void; ask: (topic: AttackTopic) => void;
}) {
  const { L } = useLang();
  const row = encounters[boss];
  const move = row.attacks.find(a => a.key === attack) ?? row.attacks[0];
  return <div className="mw-encounter">
    <div className="mw-boss-list" role="group" aria-label={L(C.boss)}>
      {bossKeys.filter(k => encounters[k].stage === row.stage).map(k => <button key={k} type="button"
        aria-pressed={k === boss} onClick={() => select(k)}>{L(encounters[k].name)}</button>)}
    </div>
    <p>{L(row.lead)}</p>
    <div className="mw-attack-list" role="group" aria-label={L(C.attack)}>
      {row.attacks.map(a => <button type="button" key={a.key} aria-pressed={a === move} onClick={() => select(boss, a.key)}>
        <span>{L(a.cue)}</span>
        <span data-damage={a.type}>{L(combat[a.type as Damage | 'mechanic' | 'observed'])}</span>
      </button>)}
    </div>
    <div className="mw-attack-panel">
      <p>{L(move.play)}</p>
      <Response tool={move.tool as Tool} type={move.type} text={L(move.save)} hit={move.hit} />
    </div>
    <div className="mw-row">
      <button type="button" className="mw-text" onClick={() => ask({ boss, attack: move.key })}>
        <Icon name="ask" size={16} />{L(C.ask)}
      </button>
      <SourceLink href={npc + 'npc_abilities_' + row.source + '.txt#L' + row.line}>{L(C.source)}</SourceLink>
    </div>
  </div>;
}

// A player can remember the boss without knowing which attack hit. Never
// infer either selection from incoming damage, deaths or a missing log.
export function EarlyRecall({ stage, boss, attack, onChange }: {
  stage: 'first' | 'second'; boss: Boss | null; attack: string | null;
  onChange: (boss: Boss | null, attack: string | null) => void;
}) {
  const { L } = useLang();
  const row = boss && encounters[boss];
  const selected = row && row.attacks.find(m => m.key === attack);
  return <div className="mw-early-recall">
    <h4>{L(words('What do you remember?', '你记得当时哪一招？', 'Что ты запомнил?', '¿Qué recuerdas?'))} · {L(labels.reported)}</h4>
    <div className="mw-boss-list" role="group" aria-label={L(C.boss)}>
      {bossKeys.filter(k => encounters[k].stage === stage).map(k =>
        <button type="button" key={k} aria-pressed={k === boss} onClick={() => onChange(k === boss ? null : k, null)}>
          {L(encounters[k].name)}
        </button>)}
    </div>
    {row && <div className="mw-attack-list" role="group" aria-label={L(C.attack)}>
      {row.attacks.map(m => <button key={m.key} type="button" aria-pressed={m.key === attack}
        onClick={() => onChange(boss, attack === m.key ? null : m.key)}>{L(m.cue)}</button>)}
    </div>}
    {selected && <div className="mw-attack-panel">
      <p>{L(selected.play)}</p>
      <Response tool={selected.tool as Tool} text={L(selected.save)} hit={selected.hit} type={selected.type} />
    </div>}
  </div>;
}
