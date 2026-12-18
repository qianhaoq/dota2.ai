import React from 'react';
import { useLang } from '../coach/ui';
import { CHECKED_ON, labels, souvenirFor } from './guide';
import { combat, npc } from './combat';
import { Icon, SourceLink, T, words } from './ui';

/** The label over the advice that sits next to a tooltip. */
export const playIt = words('How to play it', '打法', 'Как играть', 'Cómo jugarlo');

const C = {
  what: words('What it does', '说明', 'Что делает', 'Qué hace'),
  more: words('Details', '详细介绍', 'Подробнее', 'Detalles'),
  use: words('Use', '使用方式', 'Применение', 'Uso'),
  active: words('Activated by the player', '主动使用', 'Активируется игроком', 'Lo activa el jugador'),
  cooldown: words('Cooldown', '冷却时间', 'Перезарядка', 'Recarga'),
  mana: words('Mana cost', '魔法消耗', 'Расход маны', 'Coste de maná'),
  seconds: words('@ s', '@ 秒', '@ сек.', '@ s'),
  numbers: words('Numbers', '数值', 'Значения', 'Valores'),
  adds: words('Each box is one augment. It adds to the numbers above.', '每个方框是一条强化，在上面数值的基础上叠加。',
    'Каждый блок — одно усиление. Прибавляется к значениям выше.', 'Cada recuadro es una mejora. Se suma a los valores de arriba.'),
  unlock: words('Unlocks', '解锁', 'Открывает', 'Desbloquea'),
  skillCooldown: words('Cooldown of the skill', '技能冷却时间', 'Перезарядка способности', 'Recarga de la habilidad'),
  unnamed: words('and @ more the game does not name', '另有 @ 项游戏没有给出名称的数值', 'и ещё без названия в игре: @', 'y @ más sin nombre en el juego'),
  who: words('Who can be offered it', '哪些英雄能拿到', 'Кому выпадает', 'A quién le puede salir'),
  source: words('Game values', '游戏数值', 'Данные игры', 'Valores del juego'),
};

function Facts({ souvenir }: { souvenir: NonNullable<ReturnType<typeof souvenirFor>> }) {
  const { L } = useLang();
  const { rows, augments, opening, flex } = souvenir;
  const tiers = (values: Array<string | null>) => values
    .map((v, i) => v && L(combat.rarity[i]) + ' ' + v).filter(Boolean).join(' · ');
  const use: Array<[string, string]> = [];
  if (souvenir.active) use.push([L(C.use), L(C.active)]);
  if (souvenir.cooldown) use.push([L(C.cooldown), L(C.seconds).replace('@', souvenir.cooldown)]);
  if (souvenir.mana) use.push([L(C.mana), souvenir.mana]);
  if (souvenir.early) use.push([L(C.unlock), L(labels.unlock) + ' · ' + souvenir.early]);
  return <div className="mw-sv-facts">
    {!!use.length && <dl>{use.map(([name, value]) => <div className="mw-log-row" key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
    {!!rows.length && <>
      <h4>{L(C.numbers)}</h4>
      <dl>{rows.map(row => <div className="mw-log-row" key={row.key}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
    </>}
    {!!augments.length && <>
      <h4>{L(combat.special)}</h4>
      <ul>{augments.map(augment => <li key={augment.key}>
        {augment.stats.map(stat => <span key={stat.key + stat.skill}>
          <b>{stat.label ?? L(stat.skill ? C.skillCooldown : C.cooldown)}</b> {tiers(stat.tiers)}
        </span>)}
        {!!augment.unnamed && <span className="mw-note">{L(C.unnamed).replace('@', String(augment.unnamed))}</span>}
      </li>)}</ul>
      <p className="mw-note">{L(C.adds)}</p>
    </>}
    {!!(opening.length + flex.length) && <>
      <h4>{L(C.who)}</h4>
      <dl>
        {!!opening.length && <div className="mw-log-row"><dt>{L(labels.opening)} · {opening.length}</dt><dd>{opening.join(' · ')}</dd></div>}
        {!!flex.length && <div className="mw-log-row"><dt>{L(labels.flex)} · {flex.length}</dt><dd>{flex.join(' · ')}</dd></div>}
      </dl>
    </>}
    <div className="mw-notes">
      <span>{L(T.checked)} {CHECKED_ON}</span>
      <SourceLink href={npc + 'npc_items_relics.txt'}>{L(C.source)}</SourceLink>
    </div>
  </div>;
}

/**
 * What the game says one souvenir does, quoted as the game words it, then the advice passed in, then everything else
 * the game files hold about it (left out with `brief`, where the full note is already on the page). A souvenir the
 * game tables do not hold shows the advice alone.
 */
export function SouvenirNote({ id, brief, children }: { id: string; brief?: boolean; children?: React.ReactNode }) {
  const { lang, L } = useLang();
  const souvenir = souvenirFor(id, lang);
  if (!souvenir) return <>{children}</>;
  return <div className="mw-sv" data-souvenir={id}>
    <span className="mw-tag">{L(C.what)}</span>
    <blockquote className="mw-sv-text">{souvenir.text}</blockquote>
    {children}
    {!brief && <details className="mw-sv-more">
      <summary>{L(C.more)} · {souvenir.name}<Icon name="down" size={15} /></summary>
      <Facts souvenir={souvenir} />
    </details>}
  </div>;
}
