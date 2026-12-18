import React, { useState } from 'react';
import { useLang } from '../coach/ui';
import { shareOrigin } from '../runtime/dota2aiRuntime';
import type { Hero } from './api';
import { clearsFor, labels, references, timeOf } from './guide';
import { BattleView } from './BattleView';
import { SouvenirNote } from './Souvenir';
import { GuideIcon, Icon, SourceLink, words } from './ui';

const C = {
  pick: words('Pick the souvenir from the run', '按开局纪念品选实录', 'Выбери стартовый сувенир забега', 'Elige el recuerdo inicial de la partida'),
  item: words('First souvenir', '开局纪念品', 'Первый сувенир', 'Primer recuerdo'),
  log: words('First six skills, buys & boss loadouts', '前六次加点、购买时间与三场首领战镶嵌', 'Прокачка, покупки и усиления на боссах', 'Habilidades, compras y mejoras contra jefes'),
  view: words('Review this win', '复盘这场胜局', 'Разобрать победу', 'Analizar esta victoria'),
  facts: words(
    'Replay data gives difficulty, three early purchases, major items and up to four known hero casts after first contact with Cogliacci. Recipes omitted. Skill order and final slots from OpenDota, souvenirs from Midway Stats. Timings are examples.',
    '难度、前三笔购买、大件和终场施法来自本局录像。略去卷轴。施法只摘录队伍和木偶王首次发生伤害后该英雄可识别的前四次技能，时间供参考。加点和结算装备来自 OpenDota，纪念品来自 Midway Stats。',
    'Сложность, три первые покупки, крупные предметы и до четырёх известных заклинаний после начала боя с боссом взяты из повтора. Рецепты пропущены. Прокачка и итоговые предметы из OpenDota, сувениры из Midway Stats. Время для примера.',
    'La repetición da la dificultad, tres compras iniciales, objetos principales y hasta cuatro habilidades identificadas tras empezar el combate final. Se omiten recetas. Progresión y objetos finales de OpenDota, recuerdos de Midway Stats. Tiempos orientativos.',
  ),
  use: words('How to use it', '这件怎么用', 'Как использовать', 'Cómo usarlo'),
  different: words(
    'This run starts with a different souvenir. Check the options you selected before copying the build.',
    '这场实录的开局纪念品与你勾选的不同。照着加点前，先核对你选的纪念品能否解锁对应技能。',
    'В этом забеге другой стартовый сувенир. Проверь доступность умений перед выбором прокачки.',
    'Esta partida empezó con otro recuerdo. Comprueba qué habilidades tienes disponibles antes de seguir el orden.',
  ),
};

export function ClearPath({ hero, roll }: { hero: Hero; roll: string[] }) {
  const { lang, L } = useLang();
  const runs = clearsFor(hero.key, lang);
  const [chosen, setChosen] = useState('');
  const run = runs.find(r => r.id === chosen) ?? runs.find(r => roll.includes(r.souvenir)) ?? runs[0];
  if (!run) return null;
  const timed = (items: typeof run.opening) => items.map(p => timeOf(p.time) + ' ' + p.name).join(' → ');
  const url = shareOrigin() + '/pve?' + new URLSearchParams({ lang, hero: hero.key, tab: 'review', match: run.id });
  return <details className="mw-examples" open={roll.length > 0}>
    <summary>
      <span><strong>{L(labels.clear)} · {runs.length}{lang === 'zh' && ' 局'}</strong><span>{L(C.log)}</span></span><Icon name="down" size={18} />
    </summary>
    <section className="mw-clear-path">
      <div className="mw-row">
        <h3>{L(runs.length > 1 ? C.pick : C.item)}</h3>
        <SourceLink href={'https://www.opendota.com/matches/' + run.id}>#{run.id} · {timeOf(run.duration)}</SourceLink>
      </div>
      {runs.length > 1
        ? <div className="mw-case-pick" role="group" aria-label={L(C.pick)}>
          {runs.map(r => <button key={r.id} type="button" onClick={() => setChosen(r.id)} aria-pressed={r.id === run.id}>
            <GuideIcon id={'s-' + r.souvenir} />{r.name}
            {runs.filter(x => x.name === r.name).length > 1 && ' · ' + timeOf(r.duration)}
          </button>)}
        </div>
        : <div className="mw-case-single"><GuideIcon id={'s-' + run.souvenir} />{run.name}</div>}
      <div className="mw-case-route" aria-live="polite">
        {!!roll.length && !roll.includes(run.souvenir) && <p className="mw-note">{L(C.different)}</p>}
        <h4>{L(labels.levels)}</h4>
        <ol>{run.skills.slice(0, 6).map((s, i) => <li key={i}>
          <span className="mw-skill"><GuideIcon id={'a-' + run.skillIds[i]} /><b>{i + 1}</b></span>{s}
        </li>)}</ol>
        {run.early && <p className="mw-note mw-unlock">{L(labels.unlock)} · {run.early}</p>}
        <SouvenirNote id={run.souvenir} brief><p><strong>{L(C.use)}</strong> {run.use}</p></SouvenirNote>
        <div className="mw-first-buys">
          <h4>{L(labels.earlyBuys)}</h4>
          <ol>{run.opening.map((p, i) => <li key={i}>
            {i > 0 && <span className="mw-separator"> → </span>}<b>{timeOf(p.time)}</b> {p.name}
          </li>)}</ol>
        </div>
        <BattleView id={run.id} hero={hero.key} />
        <details>
          <summary><span>{L(labels.shopLog)} · {run.purchases.length}</span><Icon name="down" size={16} /></summary>
          <ol className="mw-case-buys">{run.purchases.map((p, i) =>
            <li key={i}><b>{timeOf(p.time)}</b>{p.name}</li>)}</ol>
          <dl>
            <div className="mw-log-row"><dt>{L(labels.inventory)}</dt><dd>{run.inventory.filter(Boolean).join(' · ')}</dd></div>
            {run.later && <div className="mw-log-row"><dt>{L(labels.later)}</dt><dd>{timed(run.later)}</dd></div>}
            <div className="mw-log-row"><dt>{L(labels.skills)}</dt><dd>{run.skills.join(' → ')}</dd></div>
            {run.casts && <div className="mw-log-row"><dt>{L(labels.bossCasts)}</dt><dd>{timed(run.casts)}</dd></div>}
            <div className="mw-log-row"><dt>{L(labels.team)}</dt><dd>{run.team.join(' · ')}</dd></div>
          </dl>
          <p className="mw-note">{L(C.facts)}</p>
          <div className="mw-row">
            <SourceLink href={url}>{L(C.view)} · #{run.id}</SourceLink>
            <SourceLink href={references(hero.key, lang).stats + '/matches/' + run.id}>Midway Stats</SourceLink>
          </div>
        </details>
      </div>
    </section>
  </details>;
}
