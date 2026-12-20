import React, { useEffect, useRef, useState } from 'react';
import { useLang } from '../coach/ui';
import { shareOrigin } from '../runtime/dota2aiRuntime';
import { planUpgrades } from '../../lib/agent/midway/exchange.js';
import { CHECKED_ON, catalog, choicesFor, exchange, finalStage, guideFor, labels, loadoutFor, plans, recipesFor, references, stages, tactics, type Move } from './guide';
import type { Hero, Stage, View } from './api';
import { GuideIcon, Icon, SkillPlan, SourceLink, T, words } from './ui';
import { ClearPath } from './ClearPath';
import { bossKeys, encounters, roomKeys, type AttackTopic, type Boss, type Room } from './combat';
import { AugmentPlan } from './AugmentPlan';
import { BossGuide, CounterItems } from './Encounters';
import { RoomGuide } from './Rooms';
import { BossPractice } from './BossPractice';
import { HeroMetaPlan } from './HeroMetaPlan';
import { SouvenirNote, playIt } from './Souvenir';
import { OpeningSample } from './N5Sample';

const C = {
  points: words('Compare fortune, shop and spells', '按我的点数比较运气、商店和技能', 'Сравнить везение, лавку и заклинания', 'Comparar fortuna, tienda y hechizos'),
  route: words('First N5 clear · cumulative points', '首次冲 N5 · 局外累计点数', 'Первый N5 · сумма очков до забега', 'Primer N5 · puntos acumulados antes de jugar'),
  first: words('First pick', '首选', 'Приоритет', 'Primera opción'),
  opening: words('Opening souvenir', '开局纪念品', 'Стартовый сувенир', 'Recuerdo inicial'),
  reroute: words('Alternative', '备选', 'Замена', 'Alternativa'),
  compare: words('Compare your souvenirs', '这局刷到别的纪念品？', 'Сравни выпавшие сувениры', 'Compara tus recuerdos'),
  pick: words('Select what you rolled to compare tactics.', '勾选这局刷到的纪念品，对照打法。', 'Отметь варианты, чтобы сравнить тактику.', 'Marca lo que te salió para comparar tácticas.'),
  clear: words('Clear selection', '清空选择', 'Сбросить выбор', 'Borrar selección'),
  ask: words('Ask about these options', '带着选择去提问', 'Спросить о выборе', 'Consultar estas opciones'),
  describe: words('Describe all @ in this pool', '展开这一池 @ 件的说明', 'Описание всех @ в этом наборе', 'Describir los @ de este grupo'),
  antique: words('Antique recipe', '古董合成', 'Рецепт антиквариата', 'Receta de antigüedad'),
  allRecipes: words('All antiques for this hero', '本英雄全部古董配方', 'Весь антиквариат героя', 'Antigüedades de este héroe'),
  findRecipe: words('Search by component or antique', '输入已有配件或古董名', 'Название компонента или предмета', 'Buscar por componente o antigüedad'),
  none: words('No recipe for that item in this hero’s pool.', '在这位英雄的古董池中没有找到对应配方。', 'В списке героя такой рецепт не найден.', 'No hay una receta así para este héroe.'),
  tips: words('Boss counters by stage', '分关打法与克制装备', 'Тактика и предметы по этапам', 'Tácticas y objetos por etapa'),
  find: words('Boss counters', '首领克制', 'Тактика на боссах', 'Contra los jefes'),
  recommended: words('Suggested route', '推荐路线', 'Рекомендации', 'Ruta sugerida'),
  itemPool: words('Item pools', '活动物品池', 'Предметы события', 'Objetos del evento'),
  more: words('Community picks & sources', '社区常见选择与资料来源', 'Выбор игроков и источники', 'Elecciones y fuentes'),
  livePts: words('Your @-pt Exchange plan', '当前 @ 点奇异交易所速览', 'План на @ очк. Обменника', 'Tu plan de @ pts'),
  ptsMilestones: words('Early milestones', '前期里程碑', 'Ранние вехи', 'Hitos iniciales'),
};

function ShareGuide({ hero, roll, move, build, boss, attack, room, encore }: Pick<GuideProps, 'hero' | 'roll' | 'move' | 'build' | 'boss' | 'attack' | 'room' | 'encore'>) {
  const { lang, L } = useLang();
  const [result, setResult] = useState<'copied' | 'manual' | null>(null);
  const url = shareOrigin() + '/pve?' + new URLSearchParams({
    hero: hero.key, lang, ...(roll.length ? { roll: roll.join(',') } : {}), ...(build ? { build } : {}),
    ...(move ? { move } : {}), ...(boss ? { boss } : {}), ...(attack ? { attack } : {}), ...(room ? { room } : {}), ...(encore ? { phase: 'encore' } : {}),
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
  points?: number;
  /** The drops to compare, or how the list as it will be changes: two ticks in a row must both count. */
  setRoll: (keys: string[] | ((now: string[]) => string[])) => void;
  onView: (view: View) => void;
  move: Move | null;
  build: string | null;
  setBuild: (value: string | null) => void;
  room: Room | null;
  setRoom: (room: Room) => void;
  boss: Boss | null;
  attack: string | null;
  encore: boolean;
  combat: (boss: Boss | null, move: Move | null, encore: boolean, attack?: string) => void;
  askBoss: (topic: AttackTopic) => void;
  askMove: (value: Move) => void;
  plan: (points: number) => void;
}

function CompareRoll({ hero, roll, setRoll, onView }: GuideProps) {
  const { lang, L } = useLang();
  const pool = choicesFor(hero.key, lang);
  const [open, setOpen] = useState(roll.length > 0);
  const [opening, setOpening] = useState(!pool.find(o => o.key === roll[0] && !o.opening));
  const [all, setAll] = useState(false);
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
            onChange={(e) => {
              const { checked } = e.target;
              setRoll(now => checked ? [...now.filter(k => k !== key), key] : now.filter(k => k !== key));
            }} />
          <GuideIcon id={'s-' + key} />{name}
        </label>
      ))}
    </div>
    <button type="button" className="mw-text" aria-expanded={all} onClick={() => setAll(!all)}>
      {L(C.describe).replace('@', String(visible.length))} <Icon name={all ? 'up' : 'down'} size={14} />
    </button>
    <div aria-live="polite">
      {pool.filter(o => roll.includes(o.key) || (all && o.opening === opening)).map(({ key, name, detail, opening, early }) => (
        <div className="mw-ref" key={key}>
          <strong><GuideIcon id={'s-' + key} />{name} · {L(opening ? labels.opening : labels.flex)}</strong>
          {early && <p className="mw-note">{L(labels.unlock)} · {early}</p>}
          <SouvenirNote id={key}><p><span className="mw-tag">{L(playIt)}</span>{detail}</p></SouvenirNote>
        </div>
      ))}
    </div>
    {!!roll.length && <div className="mw-actions">
      <button className="mw-text" type="button" onClick={() => setRoll([])}>{L(C.clear)}</button>
      <button className="mw-secondary" type="button" onClick={() => onView('ask')}><Icon name="ask" size={17} /> {L(C.ask)}</button>
    </div>}
  </details>;
}

function Opening({ hero, active, select }: { hero: Hero; active: number; select: (i: number) => void }) {
  const { lang, L } = useLang();
  const g = guideFor(hero.key, lang)!;
  const ids = plans[hero.key as keyof typeof plans].souvenirs;
  return <div className="mw-choices">
    <div className="mw-pair" role="group" aria-label={L(C.opening)}>
      {[g.primary, g.pivot].map((name, i) => <h3 key={ids[i]}>
        <button type="button" aria-pressed={active === i} onClick={() => select(i)}>
          <GuideIcon id={'s-' + ids[i]} />
          <span><span className="mw-tag">{L(i ? C.reroute : C.first)}{active === i && <Icon name="check" size={14} />}</span>
            <strong>{name}</strong></span>
        </button>
      </h3>)}
    </div>
    <div aria-live="polite">
      <SouvenirNote id={ids[active]} key={ids[active]}>
        <span className="mw-tag">{L(playIt)}</span>
        <p hidden={active !== 0}>{g.opening}</p>
        <p hidden={active !== 1}>{g.alternate}</p>
      </SouvenirNote>
    </div>
  </div>;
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
  const { hero, roll, points = 40, onView, move, askMove, boss, attack, room, encore, combat } = props;
  const { lang, L } = useLang();
  const [page, setPage] = useState<Stage>('finale');
  const [inlineGoal, setInlineGoal] = useState<'balanced' | 'lives'>('balanced');
  const stage = room ? 'rooms' : boss ? encounters[boss].stage as Stage : encore ? 'encore' : move ? 'finale' : page;
  const setStage = (key: Stage) => {
    if (stage === key) return;
    if (key === 'rooms') return props.setRoom(roomKeys[0]);
    const next = bossKeys.find(k => encounters[k].stage === key) ?? null;
    setPage(key === 'shop' ? key : 'finale');
    combat(next, finalStage(key) ? move : null, key === 'encore');
  };
  const setMove = (key: Move | null) => {
    setPage('finale');
    combat(null, key, encore);
  };
  const stageAnchor = useRef<HTMLElement>(null);
  const practice = useRef<HTMLDivElement>(null);
  const openMove = useRef(!!move || !!boss || !!room || encore);
  useEffect(() => {
    if (!openMove.current) return;
    const frame = requestAnimationFrame(() => {
      (move ? practice : stageAnchor).current?.scrollIntoView?.({ block: 'start' });
      openMove.current = false;
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const showBosses = () => {
    if (!boss) setStage('first');
    requestAnimationFrame(() => {
      stageAnchor.current?.focus({ preventScroll: true });
      stageAnchor.current?.scrollIntoView?.({ block: 'start' });
    });
  };
  const showPractice = () => {
    setMove(move ?? 'spotlight');
    requestAnimationFrame(() => {
      practice.current?.focus({ preventScroll: true });
      practice.current?.scrollIntoView?.({ block: 'start' });
    });
  };
  const build = plans[hero.key as keyof typeof plans];
  const { active, preferred, shared, core } = loadoutFor(hero.key, roll, props.build);
  const g = guideFor(hero.key, lang, !!active)!;
  const route = planUpgrades(catalog.exchange, core, 32)!.groups;
  const livePlan = planUpgrades(catalog.exchange, core, points, inlineGoal)!;
  const icons = active ? build.alternative : build.items;
  const sources = references(hero.key, lang);
  return (
    <div className="mw-body mw-guide">
      <section className="mw-learn">
        <div className="mw-guide-head">
          <h3>{L(C.opening)}</h3>
          <button type="button" className="mw-text" onClick={showBosses}>{L(C.find)} <Icon name="down" size={14} /></button>
          <div className="mw-row">
            <button type="button" className="mw-text" onClick={showPractice}>
              <Icon name="crown" size={16} />{L(labels.move)} <Icon name="down" size={14} />
            </button>
          </div>
        </div>
        <Opening hero={hero} active={active} select={i => props.setBuild(i === preferred ? null : build.souvenirs[i])} />
        <OpeningSample key={'n5:' + hero.key} hero={hero} />
        <CompareRoll key={hero.key} {...props} />
      </section>
      <div className="mw-skill-pair">
        <section className="mw-ability">
          <h3>{L(labels.skillPlan)}</h3>
          <SkillPlan>{g.skillPlan}</SkillPlan>
        </section>
        <AugmentPlan key={active} hero={hero.key} active={active} />
      </div>
      <section className="mw-build">
        <h3>{L(labels.build)}</h3>
        <ol>
          {g.items.map((name: string, i: number) => (
            <li key={name}>
              {i > 0 && <Icon name="next" size={15} />}
              <GuideIcon id={'i-' + icons[i]} />
              <strong>{name}</strong>
            </li>
          ))}
        </ol>
        <p className="mw-note"><span>{L(C.antique)}</span> {g.items[2]} = {g.parts.join(' + ')}</p>
        <Recipes hero={hero} key={hero.key} />
      </section>
      <HeroMetaPlan key={'meta:' + hero.key} hero={hero} onViewPlaybook={() => onView('points')} />
      <CounterItems hero={hero.key} second={icons[1]} />
      <section className="mw-early-plan">
        <div className="mw-row">
          <h3>{L(C.livePts).replace('@', String(points))}</h3>
          <div className="mw-seg" role="group" aria-label={L(C.route)}>
            {(['balanced', 'lives'] as const).map((gk) => (
              <button key={gk} type="button" aria-pressed={inlineGoal === gk} onClick={() => setInlineGoal(gk)}>
                {L(exchange.goals[gk])}
              </button>
            ))}
          </div>
        </div>
        <p className="mw-live-pts-line">
          {livePlan.groups.map(({ path, first, last, spent }, idx) => (
            <span key={path + first}>
              {idx > 0 && ' → '}
              <strong>{L(exchange.tracks[path as keyof typeof exchange.tracks])}</strong> #{first === last ? first : `${first}–${last}`} ({spent})
            </span>
          ))}
        </p>
        <p className="mw-note">{L(C.ptsMilestones)}</p>
        <ol>{route.map(({ path, spent }) =>
          <li key={path}><button type="button" onClick={() => props.plan(spent)}>
            <b>{spent}</b> {L(exchange.tracks[path as keyof typeof exchange.tracks])}
          </button></li>)}</ol>
        <button type="button" className="mw-text" onClick={() => onView('points')}>
          <Icon name="points" size={16} />{L(C.points)} <Icon name="next" size={15} />
        </button>
      </section>
      <ClearPath key={hero.key + ':' + roll.join(',')} hero={hero} roll={roll} />
      <section className="mw-boss">
        <h3><Icon name="crown" />{L(labels.boss)}</h3>
        <p>{g.boss}</p>
      </section>
      <section className="mw-stages" ref={stageAnchor} tabIndex={-1}>
        <h3>{L(C.tips)}</h3>
        <div className="mw-stage-switch" role="group" aria-label={L(C.tips)}>
          {(Object.keys(stages) as Stage[]).map(key => (
            <button type="button" key={key} aria-pressed={stage === key} onClick={() => setStage(key)}>{L(stages[key])}</button>
          ))}
        </div>
        {room ? <RoomGuide room={room} select={props.setRoom} ask={props.askBoss} />
          : boss ? <BossGuide key={boss} boss={boss} attack={attack} select={(key, cue) => combat(key, null, false, cue)} ask={props.askBoss} />
          : <p aria-live="polite">{L(tactics[stage])}</p>}
        {finalStage(stage) && <div className="mw-practice-anchor" tabIndex={-1} ref={practice}>
          <BossPractice encore={encore} hero={hero} move={move} select={setMove} ask={askMove} />
        </div>}
      </section>
      <div className="mw-row mw-guide-foot">
        <button type="button" className="mw-text" onClick={() => onView('updates')}>{L(C.more)} <Icon name="next" size={15} /></button>
        <ShareGuide key={[hero.key, lang, roll, move, shared, boss, attack, room, encore].join(':')} {...props} build={shared} />
      </div>
      <div className="mw-notes">
        <span>{L(C.recommended)} · {L(T.checked)} {CHECKED_ON}</span>
        <SourceLink href={sources.rules}>{L(T.version)}</SourceLink>
        <SourceLink href={sources.pool}>{L(C.itemPool)}</SourceLink>
      </div>
    </div>
  );
}
