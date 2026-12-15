import React from 'react';
import { useLang } from '../coach/ui';
import { type AttackTopic, type Room, isRoom, roomKeys, rooms } from './combat';
import { catalog, labels, stages, tactics } from './guide';
import { Icon, SourceLink, words } from './ui';

const C = {
  chapters: [
    words('Act I', '第一幕', 'Акт I', 'Acto I'),
    words('Act II', '第二幕', 'Акт II', 'Acto II'),
    words('Act III', '第三幕', 'Акт III', 'Acto III'),
  ],
  choose: words('Which room?', '当时在哪一关？', 'Какая комната?', '¿En qué sala estabas?'),
  round: words('Room @', '第 @ 关', 'Этап @', 'Sala @'),
  bonus: words('Bonus', '奖励', 'Бонус', 'Bonus'),
  ask: words('Ask about this room', '问这一关怎么打', 'Спросить об этапе', 'Preguntar por esta sala'),
  list: words('Room rotation', '关卡表', 'Список этапов', 'Lista de salas'),
  group: words('Fighting as a team', '组队清怪', 'Командная тактика', 'Combate en equipo'),
};
const rotations = [[1, 2, 3, 5], [6, 7, 8, 10], [11, 12, 13]];
const byNumber = (n: number) => roomKeys.filter(k => rooms[k].number === n);
const source = 'https://github.com/SteamTracking/GameTracking-Dota2/blob/' + catalog.revision +
  '/game/dota/pak01_dir/scripts/dark_carnival_game_mode.vdata#L532-L935';

export function RoomGuide({ room, select, ask }: {
  room: Room; select: (key: Room) => void; ask: (topic: AttackTopic) => void;
}) {
  const { L } = useLang();
  const current = rooms[room];
  const active = rotations.find(numbers => numbers.includes(current.number))!;
  return <div className="mw-rooms">
    <div className="mw-boss-list" role="group" aria-label={L(stages.rooms)}>
      {rotations.map((numbers, i) => <button key={numbers[0]} type="button" aria-pressed={numbers === active}
        onClick={() => { if (numbers !== active) select(byNumber(numbers[0])[0]); }}>
        {L(C.chapters[i])}
      </button>)}
    </div>
    <div className="mw-room-table">
      {active.map(n => <div key={n} role="group" aria-label={L(C.round).replace('@', String(n))}>
        <span>{n}</span>
        <div>
          {byNumber(n).map(key => <button key={key} type="button" aria-pressed={room === key}
            onClick={() => select(key)}>{L(rooms[key].name)}</button>)}
        </div>
        {(n === 5 || n === 10) && <small>{L(C.bonus)}</small>}
      </div>)}
    </div>
    <div className="mw-room-advice" aria-live="polite">
      <strong>{L(C.round).replace('@', String(current.number))} · {L(current.name)}</strong>
      <p>{L(current.play)}</p>
    </div>
    <div className="mw-row">
      <button type="button" className="mw-text" onClick={() => ask({ room })}>
        <Icon name="ask" size={16} />{L(C.ask)}
      </button>
      <SourceLink href={source}>{L(C.list)}</SourceLink>
    </div>
    <details><summary>{L(C.group)}<Icon name="down" size={15} /></summary><p>{L(tactics.rooms)}</p></details>
  </div>;
}

export function RoomRecall({ room, select }: { room: Room | null; select: (value: Room | null) => void }) {
  const { L } = useLang();
  return <div className="mw-room-recall">
    <label>{L(C.choose)} · {L(labels.reported)}
      <select value={room ?? ''} onChange={e => select(isRoom(e.target.value) ? e.target.value : null)}>
        <option value="">{L(labels.unknown)}</option>
        {roomKeys.map(k => <option key={k} value={k}>{rooms[k].number} · {L(rooms[k].name)}</option>)}
      </select>
    </label>
    {room && <p className="mw-ref">{L(rooms[room].play)}</p>}
  </div>;
}
