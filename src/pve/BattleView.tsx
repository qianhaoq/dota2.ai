import React, { useState } from 'react';
import { useLang } from '../coach/ui';
import { labels, timeOf } from './guide';
import { battlesFor, combat, encounters, gem, target, type Battle } from './combat';
import { GuideIcon, Icon, words } from './ui';
import type { Stage } from './api';

const C = {
  choose: words('Check sockets by item', '点装备看镶嵌', 'Выбери предмет для осмотра', 'Elige un objeto para ver sus mejoras'),
  pick: words('Select a boss', '点首领查看', 'Выбери босса', 'Elige un jefe'),
  empty: words('Empty socket', '空孔', 'Пустое гнездо', 'Hueco vacío'),
  none: words('No sockets', '无插孔', 'Без гнёзд', 'Sin huecos'),
  plus: words('Damage & item use', '直伤与保命装时刻', 'Урон и предметы', 'Daño y activaciones'),
};

type Slot = { id?: number; key?: string; rank: number | null; penalty?: number; value?: string; cost?: string } | null;
type Equipment = { key: string; label?: string | null; sockets: Slot[] | null }[];
export type LiveBattle = {
  boss: Battle['boss'];
  time: number;
  items: Equipment | null;
  damage: { source: string | null; label?: string | null; amount: number }[] | null;
  used: { time: number; item: string }[] | null;
};
// Published values may include amplification. For local snapshots we have
// only IDs and ranks, so never apply the base tier as an observed amount.
export function Inventory({ items, published = false }: { items: Equipment; published?: boolean }) {
  const { lang, L } = useLang();
  const [slot, choose] = useState(() => {
    if (!items.length) return 0;
    const counts = items.map(row => row.sockets?.filter(Boolean).length ?? -1);
    return counts.indexOf(Math.max(...counts));
  });
  const item = items[slot];
  if (!item) return null;
  const itemLabel = (row: { key: string; label?: string | null }) =>
    target('i-' + row.key, lang) || row.label || row.key.replace(/_/g, ' ');
  return <>
    <div className="mw-snapshot-items" role="group" aria-label={L(C.choose)}>
      {items.map((row, i) =>
        <button type="button" key={i} onClick={() => choose(i)} aria-pressed={slot === i} aria-label={itemLabel(row)}>
          <GuideIcon id={'i-' + row.key} />
          {published && <span className="mw-item-name">{itemLabel(row)}</span>}
          <span className="mw-sockets" aria-hidden="true">{row.sockets?.map((s, j) =>
            <i key={j} data-rank={s?.rank ?? undefined} />) ?? '?'}</span>
        </button>)}
    </div>
    <div className="mw-socket-list" aria-live="polite">
      <strong>{itemLabel(item)}</strong>
      {!item.sockets?.length && <span className="mw-note">{L(item.sockets ? C.none : combat.missed)}</span>}
      {item.sockets?.map((socket, i) => {
        if (!socket) return <div key={i} className="mw-note">{L(C.empty)}</div>;
        const { id, key: rawKey, rank, penalty } = socket;
        const rawPerk = id != null ? gem(id, lang) : null;
        const perk = rawPerk && !rawPerk.unknown ? rawPerk : null;
        const rawPenalty = penalty != null ? gem(penalty, lang) : null;
        const penaltyLabel = rawPenalty && !rawPenalty.unknown ? rawPenalty.perk : `${L(labels.unknown)} (#${penalty})`;
        const value = published && perk && rank != null && (socket.value ?? perk.values?.[rank - 1]);
        const rarity = rank != null ? combat.rarity[rank - 1] : null;
        return <div key={i}>
          {rank != null
            ? <span data-rank={rank}>{rarity ? L(rarity) : `T${rank}`}</span>
            : <span className="mw-note">{L(labels.unknown)}</span>}
          <span>{perk ? (published && perk.targets.length === 2 ? perk.perk : perk.label) : (rawKey?.replace(/_/g, ' ') ?? (id != null ? `#${id}` : '?'))}
            {value && <b> {value}</b>}
            {penalty != null && <span className="mw-penalty"> · {penaltyLabel}{socket.cost ? ` ${socket.cost}` : ''}</span>}
          </span>
        </div>;
      })}
    </div>
  </>;
}

export function Breakdown({ fight }: { fight: LiveBattle }) {
  const { lang, L } = useLang();
  const [expanded, show] = useState(false);
  const total = fight.damage?.reduce((sum, { amount }) => sum + amount, 0);
  return <div className="mw-breakdown">
    <button type="button" aria-expanded={expanded} onClick={() => show(!expanded)}>
      <strong>{L(fight.used ? C.plus : combat.damage)}</strong>
      <span>{total?.toLocaleString(lang) ?? L(labels.unknown)} <Icon name={expanded ? 'up' : 'down'} size={15} /></span>
    </button>
    {!!total && fight.damage?.slice(0, expanded ? undefined : 2).map(({ source, label, amount: value }, i) => {
      const pct = value / total * 100;
      const resolvedLabel = (source && target(source, lang)) || label
        || (source ? source.replace(/^[ais]-/, '').replace(/_/g, ' ') : L(combat.other));
      return <div className="mw-dmg-line" key={i}>
        <span>{resolvedLabel}</span><span>{value.toLocaleString(lang)}</span>
        <strong>{pct < 0.1 ? '<0.1' : +pct.toFixed(1)}%</strong>
        <i aria-hidden="true"><i style={{ width: pct + '%' }} /></i>
      </div>;
    })}
    {expanded && <>
      {fight.used && <div className="mw-uses">
        <strong>{L(combat.recorded)}</strong>
        <div>{fight.used.map(({ time, item }, i) =>
          <span key={i}>{timeOf(time)} {target('i-' + item, lang)}</span>)}</div>
      </div>}
      <p className="mw-note">{L(combat.note)}</p>
    </>}
  </div>;
}

function Snapshots({ list, reviewStage }: { list: LiveBattle[]; reviewStage?: Stage | null }) {
  const { L } = useLang();
  // A guide opens on the final boss. A review starts compact until the
  // player picks a boss or a matching stage. Encore has no separate sample.
  const reviewing = reviewStage !== undefined;
  const [stage, select] = useState<number | null>(() => {
    if (!list.length) return null;
    if (!reviewing || reviewStage === 'finale') return Math.min(2, list.length - 1);
    if (reviewStage === 'first') return 0;
    if (reviewStage === 'second') return list.length > 1 ? 1 : 0;
    return null;
  });
  const fight = stage === null ? null : list[stage];
  return <div className="mw-snapshot">
    <div className="mw-row">
      <h4>{L(combat.snapshot)}</h4><span className="mw-note">{L(fight ? C.choose : C.pick)}</span>
    </div>
    <div className="mw-contact" role="group" aria-label={L(combat.snapshot)}>
      {list.map(({ boss, time }, i) => (
        <button type="button" aria-pressed={stage === i} key={boss} onClick={() => select(reviewing && stage === i ? null : i)}>
          <span>{L(boss === 'cogliacci' ? combat.cogliacci : encounters[boss].name)}</span><time>{timeOf(time)}</time>
        </button>
      ))}
    </div>
    {fight && <React.Fragment key={fight.boss}>
      {fight.items && <Inventory items={fight.items} />}
      <Breakdown fight={fight} />
    </React.Fragment>}
  </div>;
}

// Only the approved replay AND hero pair (or a live parsed Midway `.dem` trace) can open these observations.
export function BattleView({ id, hero, reviewStage, liveBattles }: { id: string; hero: string; reviewStage?: Stage | null; liveBattles?: LiveBattle[] | null }) {
  const rows = liveBattles?.length ? liveBattles : battlesFor(id, hero);
  return rows && <Snapshots key={id + hero + ':' + reviewStage + ':' + (liveBattles?.length ?? 0)} list={rows} reviewStage={reviewStage} />;
}
