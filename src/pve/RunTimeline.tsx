import React, { useState } from 'react';
import { directDamageShares } from '../../packages/review-engine/src/trace/directDamage.js';
import { useLang } from '../coach/ui';
import type { MidwayTraceData, Player, Stage } from './api';
import { Breakdown, Inventory, type LiveBattle } from './BattleView';
import { combat, encounters, target } from './combat';
import { timeOf } from './guide';
import { Icon, words } from './ui';

const C = {
  ask: words('Ask about this fight', '问这一波', 'Спросить о бое', 'Preguntar por la pelea'),
  change: words('Where did my damage come from in these fights? What changed?', '这两波我靠什么打伤害？差在哪？', 'Откуда мой урон в этих боях? Что изменилось?', '¿De dónde vino mi daño en estas peleas? ¿Qué cambió?'),
  solo: words('What decided this fight for me?', '这波我是怎么打的？什么最关键？', 'Что для меня решило этот бой?', '¿Qué fue decisivo para mí en esta pelea?'),
  death: words('Could I have survived this?', '我这次有机会活吗？', 'Мог ли я выжить?', '¿Podía sobrevivir?'),
  deaths: words('Deaths', '阵亡', 'Смерти', 'Muertes'),
  logged: words('Times recorded', '能定位的阵亡', 'С меткой времени', 'Con hora registrada'),
  comparison: words('Share of my direct boss damage', '占我对首领直伤的比例', 'Доля моего прямого урона боссу', 'Parte de mi daño directo al jefe'),
  ready: words('Ready on last sample', '阵亡前采样时可用', 'Готово на последнем замере', 'Disponible en la última muestra'),
  kit: words('Gear at first contact', '开打时的装备', 'Снаряжение в начале боя', 'Equipo al iniciar la pelea'),
};

// Compare the same attributed source in two recorded encounters. Unknown
// damage, null source and missing rows never imply zero casts or zero damage.
export function compareSource(current: LiveBattle, previous?: LiveBattle) {
  const now = directDamageShares(current.damage), before = directDamageShares(previous?.damage);
  if (!now || !before) return null;
  return now.flatMap(row => {
    const source = row.source;
    if (!source) return [];
    const prior = before.find(r => r.source === source);
    return prior ? [{ source, before: prior.share_of_direct_pct, now: row.share_of_direct_pct, label: row.label }] : [];
  }).sort((x, y) => Math.abs(y.now - y.before) - Math.abs(x.now - x.before))[0] ?? null;
}

type Props = { selectedStage: Stage | null; fights: LiveBattle[]; trace: MidwayTraceData | null; player: Player; onAsk: (q: string) => void };
export function RunTimeline({ selectedStage, fights, trace, player, onAsk }: Props) {
  const { lang, L } = useLang();
  const [picked, pick] = useState<number | null>(null);
  const match = selectedStage && fights.findIndex(f => f.boss === 'cogliacci'
    ? selectedStage === 'finale'
    : encounters[f.boss].stage === selectedStage);
  const stage = picked ?? (match != null && match >= 0 ? match : fights.length - 1);
  const current = fights[stage], previous = fights[stage - 1];
  const boss = (f: LiveBattle) => L(f.boss === 'cogliacci' ? combat.cogliacci : encounters[f.boss].name);
  const title = (f: LiveBattle) => timeOf(f.time) + ' ' + boss(f);
  const compare = current && compareSource(current, previous);
  const question = compare && previous
    ? title(previous) + ' / ' + title(current) + ' · ' + L(C.change)
    : current && title(current) + ' · ' + L(C.solo);
  const losses = trace?.deaths?.items.map(d => ({
    t: d.t, boss: d.boss_name, hit: d.fatal_ability_label || d.killer_label, ready: d.ready_defensive_items,
  })) ?? player.fights?.flatMap(f => f.deaths?.map(t => ({
    t, boss: lang==='zh' && f.boss==='科里奥克奇' ? L(combat.cogliacci) : f.boss, hit: null, ready: null,
  })) ?? []);
  if (!current && !losses?.length) return null;
  const partial=!trace && losses?.length && player.deaths!=null && player.deaths>losses.length;
  return <section className="mw-run-timeline">
    {current && <>
      <div className="mw-contact" role="group" aria-label={L(combat.snapshot)}>
        {fights.map((f, i) => <button type="button" key={f.boss + f.time} onClick={() => pick(i)} aria-pressed={stage === i}>
          <span>{boss(f)}</span><time>{timeOf(f.time)}</time>
        </button>)}
      </div>
      {compare && <div className="mw-bracket" aria-live="polite">
        <div className="mw-row">
          <strong>{target(compare.source, lang) || compare.label || compare.source}</strong>
          <span className="mw-note">{L(C.comparison)}</span>
        </div>
        {[previous, current].map((f, i) => {
          const pct = i ? compare.now : compare.before;
          return <div key={f.time} className="mw-share-row">
            <span>{title(f)}</span><i><i style={{ width: pct + '%' }} /></i><b>{pct}%</b>
          </div>;
        })}
      </div>}
      <div className="mw-fight-ledger" key={current.time}>
        {(current.damage != null || current.used?.length) && <Breakdown fight={current} />}
        {!!current.items?.length && <details><summary>{L(C.kit)} <Icon name="down" size={14} /></summary>
          <Inventory items={current.items} />
        </details>}
        <button type="button" className="mw-text mw-ask-boss" onClick={() => onAsk(question)}>
          <Icon name="ask" size={16} />{L(C.ask)} · {timeOf(current.time)}
        </button>
      </div>
    </>}
    {!!losses?.length && <div className="mw-death-calls">
      <strong>{partial ? L(C.logged)+'  '+losses.length+' / '+player.deaths : L(C.deaths)}</strong>
      {losses.slice().sort((a,b) => a.t - b.t).map((d,i) =>
        <button type="button" key={i} onClick={() => onAsk([timeOf(d.t), d.boss, L(C.death)].filter(Boolean).join(' · '))}>
          <time>{timeOf(d.t)}</time><span>{[d.boss,d.hit].filter(Boolean).join(' · ')}
            {!!d.ready?.length && <small>{L(C.ready)} · {d.ready.map(item => target('i-' + item.key, lang) || item.name).join(' / ')}</small>}
          </span><Icon name="ask" size={15} />
        </button>)}
    </div>}
  </section>;
}
