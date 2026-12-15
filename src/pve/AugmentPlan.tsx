import React, { useState } from 'react';
import { useLang } from '../coach/ui';
import { Inventory } from './BattleView';
import { plans } from './guide';
import { combat, gem, npc, target } from './combat';
import { GuideIcon, Icon, SourceLink, words } from './ui';

const C = {
  order: words('In order of priority', '按优先级拿', 'В порядке приоритета', 'Por prioridad'),
  tiers: words('Values by rarity', '各品质数值', 'Значения по редкости', 'Valores por rareza'),
  info: words('Base bonus per socket, before amplifiers. A shared effect needs one socket. Put an Amplifier on the same item as your strongest augments.',
    '每条按未增幅的基础值计算。共用强化只占一孔。强化增幅和最强的几条镶在同一件装备上。',
    'Бонус за одно гнездо до усиления. Общий эффект занимает одно гнездо. Ставь усилитель в один предмет с лучшими бонусами.',
    'Bonus base por hueco antes de amplificar. Un efecto compartido ocupa un hueco. Pon el amplificador en el mismo objeto que tus mejores mejoras.'),
  slots: words('How to socket', '怎么镶', 'Как вставить', 'Cómo engarzar'),
  source: words('Game values', '游戏数值', 'Данные игры', 'Valores del juego'),
  axes: words('Both Whirling Axes', '旋风飞斧 · 共享', 'Обе формы топоров', 'Ambas hachas'),
  division: words('Shared axe augments', '双形态飞斧强化', 'Общие усиления топоров', 'Mejoras de ambas hachas'),
  damage: words('Damage', '伤害', 'Урон', 'Daño'),
  cd: words('Cooldown & mana', '冷却与蓝耗', 'Перезарядка и мана', 'Recarga y maná'),
  range: words('Range & radius', '射程与半径', 'Дальность и радиус', 'Alcance y radio'),
  same: words('Two rare damage sockets on the same item', '同件装备的两条稀有伤害', 'Два редких бонуса в одном предмете', 'Dos mejoras raras en el mismo objeto'),
  inspect: words('Select an item for its sockets', '点装备看这局的镶嵌', 'Выбери предмет и проверь гнёзда', 'Elige un objeto para ver las mejoras'),
  switch: words('If Axes are still recharging when the boss stops, take cooldown. If both are ready every time, take damage. Add radius when the melee spin keeps missing.',
    '首领停下时飞斧还没转好就拿冷却，每次都能放就补伤害。近战飞斧常够不到再补半径。',
    'Если босс остановился, а топоры ещё на перезарядке, сокращай её. Успеваешь каждый раз — бери урон. Не достаёшь вблизи — добавь радиус.',
    'Si al parar el jefe tus hachas siguen en recarga, redúcela. Si siempre están listas, sube daño. Si fallas en melé, aumenta el radio.'),
};

function Report() {
  const { lang, L } = useLang();
  const report = combat.trollExample;
  const gear = report.items.map(key => ({ key, sockets: report.sockets[key as keyof typeof report.sockets] }));
  const all = gear.flatMap(e => e.sockets.map(s => s.id));
  const distribution = ([[12715, C.damage], [12718, C.cd], [12716, C.range]] as const)
    .map(([id, label]) => ({ label: L(label), count: all.filter(n => n === id).length }));
  return <details className="mw-axes-example">
    <summary>{L(report.title)}<Icon name="down" size={16} /></summary>
    <div className="mw-stat-row">
      <span>{target('a-5510', lang)}</span>
      <strong>{report.damage.toLocaleString(lang)} / {report.total.toLocaleString(lang)}</strong>
    </div>
    <div className="mw-report-dist" role="group" aria-label={L(C.division)}>
      {distribution.map(({ label, count }) => <span key={label}><b>{count}</b>{label}</span>)}
    </div>
    <p className="mw-report-math">
      {target('i-watchers_gaze', lang)} · {L(C.same)}
      <strong>+200 × 1.25 = +250</strong>
    </p>
    <div className="mw-note">{L(report.limit)}</div>
    <div className="mw-report-items">
      <strong>{L(C.inspect)}</strong>
      <Inventory items={gear} published />
    </div>
    <SourceLink href={report.url}>midwaymadness.org · N5</SourceLink>
  </details>;
}

export function AugmentPlan({ hero, active }: { hero: string; active: number }) {
  const { lang, L } = useLang();
  const plan = plans[hero as keyof typeof plans];
  const [picked, setPicked] = useState<number | null>(null);
  const ids = [...plan.augments[active], plan.specials[active]];
  const shown = picked == null ? null : gem(picked, lang);
  const special = picked === ids[3];
  const toggle = (id: number) => setPicked(picked === id ? null : id);
  const isAxes = hero === 'troll_warlord' && !active;
  return <section className="mw-augment">
    <div className="mw-row">
      <h3><Icon name="gem" size={17} />{L(combat.augment)}</h3>
      <button type="button" className="mw-text" aria-expanded={!!shown} onClick={() => setPicked(shown ? null : ids[0])}>
        {L(C.tiers)} <Icon name={shown ? 'up' : 'down'} size={14} />
      </button>
    </div>
    <div className="mw-aug-grid" role="group" aria-label={L(C.order)}>
      {ids.map((id, i) => {
        const { targets, skill, perk } = gem(id, lang);
        const relic = i === 3;
        return <button type="button" key={id} aria-pressed={picked === id} onClick={() => toggle(id)}>
          {relic ? <Icon name="gem" size={16} /> : <span className="mw-gem-order">
            <GuideIcon id={targets[0]} /><b>{i + 1}</b>
          </span>}
          <span>
            <span>{relic ? L(combat.special) : isAxes ? L(C.axes) : skill}</span>
            <strong>{perk}</strong>
          </span>
        </button>;
      })}
    </div>
    {shown && <div className="mw-ranks" aria-live="polite">
      <strong>{shown.label}</strong>
      {shown.values && <div className="mw-rank-grid">
        {shown.values.map((v: string | null, i: number) => v && <span key={i}>
          <span data-rank={i + 1}>{L(combat.rarity[i])}</span><b>{v}</b>
        </span>)}
      </div>}
      <div className="mw-note"><strong>{L(C.slots)}</strong> · {L(C.info)}{' '}
        <SourceLink href={npc + (special ? 'npc_items_souvenir_affixes.txt' : 'npc_items_affixes.txt')}>{L(C.source)}</SourceLink>
      </div>
    </div>}
    {isAxes && <><p className="mw-note">{L(C.switch)}</p><Report /></>}
  </section>;
}
