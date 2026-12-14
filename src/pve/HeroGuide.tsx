import React, { useEffect, useRef, useState } from 'react';
import { useLang } from '../coach/ui';
import { DotaItemIcon } from '../agent/DotaAssetIcons';
import { shareOrigin } from '../runtime/dota2aiRuntime';
import { planUpgrades } from '../../lib/agent/midway/exchange.js';
import { CHECKED_ON, catalog, choicesFor, exchange, finalStage, guideFor, labels, plans, recipesFor, references, stages, tactics, type Move } from './guide';
import type { Hero, Stage, View } from './api';
import { Icon, SourceLink, T, words } from './ui';
import { ClearPath } from './ClearPath';
import { BossPractice } from './BossPractice';

const C = {
  points: words('Fortune, shop or spells first?', '运气、商店、技能先点哪条？', 'Сначала везение, лавка или заклинания?', '¿Fortuna, tienda o hechizos primero?'),
  route: words('First N5 clear · cumulative points', '首次冲 N5 · 局外累计点数', 'Первый N5 · сумма очков до забега', 'Primer N5 · puntos acumulados antes de jugar'),
  practice: words('Practice first', '先练这一点', 'Начни с этого', 'Practica primero'),
  opening: words('Opening souvenir', '开局纪念品', 'Стартовый сувенир', 'Recuerdo inicial'),
  reroute: words('If it doesn’t drop', '没刷到就转', 'Если нет в выборе', 'Si no aparece'),
  compare: words('Compare your souvenirs', '这局刷到别的纪念品？', 'Сравни выпавшие сувениры', 'Compara tus recuerdos'),
  pick: words('Select what you rolled to compare tactics.', '勾选这局刷到的纪念品，对照打法。', 'Отметь варианты, чтобы сравнить тактику.', 'Marca lo que te salió para comparar tácticas.'),
  clear: words('Clear selection', '清空选择', 'Сбросить выбор', 'Borrar selección'),
  ask: words('Ask about these options', '带着选择去提问', 'Спросить о выборе', 'Consultar estas opciones'),
  antique: words('Antique recipe', '古董合成', 'Рецепт антиквариата', 'Receta de antigüedad'),
  allRecipes: words('All antiques for this hero', '本英雄全部古董配方', 'Весь антиквариат героя', 'Antigüedades de este héroe'),
  findRecipe: words('Search by component or antique', '输入已有配件或古董名', 'Название компонента или предмета', 'Buscar por componente o antigüedad'),
  none: words('No recipe for that item in this hero’s pool.', '在这位英雄的古董池中没有找到对应配方。', 'В списке героя такой рецепт не найден.', 'No hay una receta así para este héroe.'),
  tips: words('Stage tactics', '分关打法', 'Тактика по этапам', 'Tácticas por etapa'),
  recommended: words('Suggested route', '推荐路线', 'Рекомендации', 'Ruta sugerida'),
  itemPool: words('Item pools', '活动物品池', 'Предметы события', 'Objetos del evento'),
  more: words('Community picks & sources', '社区常见选择与资料来源', 'Выбор игроков и источники', 'Elecciones y fuentes'),
};

function ShareGuide({ hero, roll, move }: { hero: Hero; roll: string[]; move: Move | null }) {
  const { lang, L } = useLang();
  const [result, setResult] = useState<'copied' | 'manual' | null>(null);
  const url = shareOrigin() + '/pve?' + new URLSearchParams({
    hero: hero.key, lang, ...(roll.length ? { roll: roll.join(',') } : {}), ...(move ? { move } : {}),
  });
  return (
    <>
      <button type="button" className="mw-text" onClick={async () => {
        try { await navigator.clipboard.writeText(url); setResult('copied'); }
        catch { setResult('manual'); }
      }}>
        <Icon name="share" size={16} /><span aria-live="polite">{L(result === 'copied' ? T.copied : T.share)}</span>
      </button>
      {result === 'manual' && <input type="text" readOnly value={url} onFocus={e => e.target.select()} aria-label={L(T.share)} />}
    </>
  );
}

interface GuideProps {
  hero: Hero;
  roll: string[];
  setRoll: (keys: string[]) => void;
  onView: (view: View) => void;
  move: Move | null;
  setMove: (value: Move | null) => void;
  askMove: (value: Move) => void;
}

function CompareRoll({ hero, roll, setRoll, onView }: GuideProps) {
  const { lang, L } = useLang();
  const pool = choicesFor(hero.key, lang);
  const [open, setOpen] = useState(roll.length > 0);
  const [opening, setOpening] = useState(!pool.find(o => o.key === roll[0] && !o.opening));
  const visible = pool.filter(o => o.opening === opening);
  return <details className="mw-roll" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><span>{L(C.compare)} · {roll.length || pool.length}</span><Icon name="down" size={16} /></summary>
    <p className="mw-note">{L(C.pick)}</p>
    <div className="mw-roll-switch" role="group" aria-label={L(labels.souvenirs)}>
      {[true, false].map(first => <button key={String(first)} type="button" aria-pressed={first === opening} onClick={() => setOpening(first)}>
        {L(first ? labels.opening : labels.flex)} · {pool.filter(o => o.opening === first).length}
      </button>)}
    </div>
    <div className="mw-roll-options">
      {visible.map(({ key, name }) => (
        <label key={key}>
          <input type="checkbox" checked={roll.includes(key)}
            onChange={e => setRoll(e.target.checked ? [...roll, key] : roll.filter(k => k !== key))} />
          {name}
        </label>
      ))}
    </div>
    <div aria-live="polite">
      {pool.filter(o => roll.includes(o.key)).map(({ key, name, detail, opening, early }) => (
        <div className="mw-ref" key={key}>
          <strong>{name} · {L(opening ? labels.opening : labels.flex)}</strong>
          {early && <p className="mw-note">{L(labels.unlock)} · {early}</p>}
          <p>{detail}</p>
        </div>
      ))}
    </div>
    {!!roll.length && <div className="mw-row">
      <button className="mw-text" type="button" onClick={() => setRoll([])}>{L(C.clear)}</button>
      <button className="mw-secondary" type="button" onClick={() => onView('ask')}><Icon name="ask" size={17} /> {L(C.ask)}</button>
    </div>}
  </details>;
}

function Recipes({ hero }: { hero: Hero }) {
  const { lang, L } = useLang();
  const [query, setQuery] = useState('');
  const recipes = recipesFor(hero.key, lang);
  const english = recipesFor(hero.key, 'en');
  const term = query.trim().toLowerCase();
  const found = recipes.filter(({ name, parts }, i) =>
    [name, ...parts, english[i].name, ...english[i].parts].some(v => v.toLowerCase().includes(term)));
  return <details className="mw-recipes">
    <summary>{L(C.allRecipes)} · {recipes.length}<Icon name="down" size={16} /></summary>
    <div className="mw-search">
      <Icon name="search" />
      <input type="search" aria-label={L(C.findRecipe)} placeholder={L(C.findRecipe)} value={query}
        onChange={e => setQuery(e.target.value)} />
    </div>
    <dl>{found.map(r => <div className="mw-log-row" key={r.key}>
      <dt>{r.name}</dt><dd>{r.parts.join(' + ')}</dd>
    </div>)}</dl>
    {!found.length && <p role="status" className="mw-note">{L(C.none)}</p>}
  </details>;
}

export function HeroGuide(props: GuideProps) {
  const { hero, roll, onView, move, setMove, askMove } = props;
  const { lang, L } = useLang();
  const [stage, setStage] = useState<Stage>('finale');
  const practice = useRef<HTMLDivElement>(null);
  const openMove = useRef(!!move);
  useEffect(() => {
    if (!openMove.current) return;
    const frame = requestAnimationFrame(() => {
      practice.current?.scrollIntoView?.({ block: 'start' });
      openMove.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const showPractice = () => {
    if (!finalStage(stage)) setStage('finale');
    setMove(move ?? 'spotlight');
    requestAnimationFrame(() => {
      practice.current?.focus({ preventScroll: true });
      practice.current?.scrollIntoView?.({ block: 'start' });
    });
  };
  const g = guideFor(hero.key, lang)!;
  const route = planUpgrades(catalog.exchange, hero.core, 32)!.groups;
  const icons = plans[hero.key as keyof typeof plans].items as string[];
  const sources = references(hero.key, lang);
  return (
    <div className="mw-body mw-guide">
      <section className="mw-learn">
        <div className="mw-row">
          <h3>{L(C.practice)}</h3>
          <button type="button" className="mw-text" onClick={showPractice}>
            <Icon name="crown" size={16} />{L(labels.move)} <Icon name="down" size={15} />
          </button>
        </div>
        <p>{g.challenge}</p>
        <p className="mw-ability"><strong>{L(labels.skillPlan)}</strong> {g.skillPlan}</p>
        <div className="mw-early-plan">
          <strong>{L(C.route)}</strong>
          <ol>{route.map(({ path, spent }) =>
            <li key={path}><b>{spent}</b> {L(exchange.tracks[path as keyof typeof exchange.tracks])}</li>)}</ol>
        </div>
        <button type="button" className="mw-text" onClick={() => onView('points')}>
          <Icon name="points" size={16} />{L(C.points)} <Icon name="next" size={15} />
        </button>
      </section>
      <ClearPath key={hero.key + ':' + roll.join(',')} hero={hero} roll={roll} />
      <h3 className="mw-route-title">{L(C.recommended)}</h3>
      <div className="mw-choices">
        <section>
          <p className="mw-tag">{L(C.opening)}</p>
          <h3><Icon name="gem" />{g.primary}</h3>
          <p>{g.opening}</p>
        </section>
        <section>
          <p className="mw-tag">{L(C.reroute)}</p>
          <h3><Icon name="gem" />{g.pivot}</h3>
          <p>{g.alternate}</p>
        </section>
      </div>
      <CompareRoll key={hero.key} {...props} />
      <section className="mw-build">
        <h3>{L(labels.build)}</h3>
        <ol>
          {g.items.map((name: string, i: number) => (
            <li key={name}>
              {i > 0 && <Icon name="next" size={15} />}
              {icons[i] === 'dc_arcanists_armor' ? <Icon name="gem" /> :
                <DotaItemIcon itemKey={icons[i].replace(/^dc_/, '')} label={name} size="hud" />}
              <strong>{name}</strong>
            </li>
          ))}
        </ol>
        <p className="mw-note"><span>{L(C.antique)}</span> {g.items[2]} = {g.parts.join(' + ')}</p>
        <Recipes hero={hero} key={hero.key} />
      </section>
      <section className="mw-boss">
        <h3><Icon name="crown" />{L(labels.boss)}</h3>
        <p>{g.boss}</p>
      </section>
      <section className="mw-stages">
        <h3>{L(C.tips)}</h3>
        <div className="mw-stage-switch" role="group" aria-label={L(C.tips)}>
          {(Object.keys(stages) as Stage[]).map(key => (
            <button type="button" key={key} aria-pressed={stage === key} onClick={() => {
              setStage(key);
              if (move && !finalStage(key)) setMove(null);
            }}>{L(stages[key])}</button>
          ))}
        </div>
        <p aria-live="polite">{L(tactics[stage])}</p>
        {finalStage(stage) && <div className="mw-practice-anchor" tabIndex={-1} ref={practice}>
          <BossPractice hero={hero} move={move} select={setMove} ask={askMove} />
        </div>}
      </section>
      <div className="mw-row mw-guide-foot">
        <button type="button" className="mw-text" onClick={() => onView('updates')}>{L(C.more)} <Icon name="next" size={15} /></button>
        <ShareGuide key={hero.key + lang + roll.join(',') + move} hero={hero} roll={roll} move={move} />
      </div>
      <div className="mw-notes">
        <span>{L(C.recommended)} · {L(T.checked)} {CHECKED_ON}</span>
        <SourceLink href={sources.rules}>{L(T.version)}</SourceLink>
        <SourceLink href={sources.pool}>{L(C.itemPool)}</SourceLink>
      </div>
    </div>
  );
}
