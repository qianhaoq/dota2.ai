import React, { useState } from 'react';
import { useLang } from '../coach/ui';
import { goals, paths, planUpgrades, price } from '../../lib/agent/midway/exchange.js';
import { catalog, exchange, guideFor, labels, references } from './guide';
import type { Hero } from './api';
import { Icon, SkillPlan, SourceLink, T, words } from './ui';
import { ClearPath } from './ClearPath';
import { InRunAgentCard } from './InRunAgentCard';
import { N5PlaybookCard } from './N5PlaybookCard';

const C = {
  basics: words('How the event works', '玩法与关卡机制', 'Правила события', 'Reglas del evento'),
  costs: words('Point costs and resets', '齿轮花费与重置', 'Стоимость и сброс очков', 'Costes y reinicio de puntos'),
  title: words('Before the run · Strange Exchange', '局外加点 · 奇异交易所', 'До забега · Обменник', 'Antes de jugar · Intercambio'),
  pick: words('Total points available', '你有多少升级点数', 'Сколько всего очков', 'Puntos disponibles'),
  pickGoal: words('What do you need most?', '这次最想解决什么', 'Что важнее сейчас', 'Qué necesitas ahora'),
  cost: words('Total cost from zero', '从零攒到这里', 'Стоимость с нуля', 'Coste desde cero'),
  left: words('Unspent', '留点', 'Остаток', 'Sin gastar'),
  total: words('Total points spent', '累计花费点数', 'Потрачено очков', 'Puntos gastados'),
  range: words('Use a whole number from 0 to 146.', '请填 0 到 146 之间的整数。', 'Введи целое число от 0 до 146.', 'Escribe un número entero de 0 a 146.'),
  node: words('Node @', '第 @ 格', 'Ступень @', 'Nodo @'),
  path: words('Nodes @', '第 @ 格', 'Ступени @', 'Nodos @'),
  need: words('Still needed', '还差', 'Не хватает', 'Faltan'),
  per: words('Pts', '点', 'очк.', 'pts.'),
  saved: words('Already maxed', '已点满全部路线', 'Все ветки заполнены', 'Todas las ramas completas'),
  full: words('View all 8 paths and their costs', '查看 8 条路线每一格的效果与花费', 'Все 8 веток и стоимость улучшений', 'Ver las 8 ramas y sus costes'),
  tree: words('Upgrade tree', '升级树数据', 'Дерево улучшений', 'Árbol de mejoras'),
  economy: words('Game rules', '数值配置', 'Параметры игры', 'Reglas del juego'),
  tutorial: words('Tutorial', '游戏内教学', 'Обучение', 'Tutorial'),
  use: words('Ask about this plan', '带着这套点法去提问', 'Спросить об этом плане', 'Preguntar por este plan'),
  allocation: words(
    'Read from top to bottom. Each line shows the total spent so far. Open it for each click. Respec before the run if you switch plans.',
    '在游戏里按顺序点，左侧为累计花费。展开看每一格。换方案时先在局外重置。',
    'Иди сверху вниз. Слева общая сумма очков. Открой строку, чтобы увидеть шаги. Перед сменой плана сбрось очки.',
    'Sigue las filas de arriba abajo. A la izquierda ves el gasto acumulado. Abre cada fila para ver los pasos. Reinicia antes de cambiar de plan.',
  ),
  formula: words(
    'Next point costs 20 + twice your current points in Cogs. This is a planning tool. Changes apply in the game only.',
    '再买 1 点要花 20 + 已有升级点数 × 2 个齿轮。这里可试算，实际加点要在游戏里完成。',
    'Следующее очко стоит 20 шестерёнок плюс удвоенное число имеющихся очков. Примени план в самой игре.',
    'El siguiente punto cuesta 20 engranajes más el doble de los puntos actuales. Aplica el plan en el juego.',
  ),
  inRun: words('Inside the run', '局内决策', 'В забеге', 'Dentro de la partida'),
  guide: words('Compare souvenirs and builds', '对比纪念品和出装', 'Сравнить сувениры и сборки', 'Comparar recuerdos y objetos'),
  calculator: words('Can I afford one more reroll?', '还能不能再刷一次？', 'Хватит ли золота на обновление?', '¿Puedo renovar otra vez?'),
  example: words(
    'Example only. Enter current shop prices. Set reserves to zero if you have enough lives. Check again after each roll.',
    '下面是示例。填这局的实际标价。复活够用就把预留改成 0。每刷一次都要看新价格。',
    'Это пример. Введи цены из лавки. Если жизней хватает, поставь запас 0. После обновления проверь новую цену.',
    'Ejemplo. Introduce los precios actuales. Si tienes vidas suficientes, reserva 0. Comprueba el precio tras cada renovación.',
  ),
  gold: words('Gold', '当前金币', 'Золото', 'Oro'),
  item: words('Item cost', '目标配件价格', 'Цена детали', 'Precio de la pieza'),
  life: words('Life reserve', '买命预留', 'На жизнь', 'Reserva para vida'),
  roll: words('Next reroll', '本次刷新费', 'Обновление', 'Renovación'),
  enter: words('Fill in all four prices with whole numbers of zero or more.', '四项都要填，请用 0 或正整数。', 'Заполни все четыре поля целыми числами от нуля.', 'Rellena los cuatro campos con cero o enteros positivos.'),
  stop: words('Hold. You would be short by @ gold.', '先停手。再刷就差 @ 金。', 'Не обновляй. Не хватит @ золота.', 'Espera. Faltarán @ de oro.'),
  enough: words('One roll fits. @ gold left after the reserve and item.', '可以刷一次。扣掉预留和目标件，刷完还剩 @ 金。', 'Хватит на обновление. После детали и запаса останется @ золота.', 'Puedes renovar una vez. Sobrarán @ de oro tras la reserva y la pieza.'),
};

type LessonKey = keyof typeof exchange.lessons;
type TreeKey = keyof typeof exchange.tracks;
const tree = catalog.exchange;
export const DEFAULT_EXCHANGE_POINTS = 40;
export const POINT_PRESETS = [20, 40, 60, 80, 100, 146] as const;
export type PointChoice = { points: number; goal: keyof typeof exchange.goals };

export function pointChoice(params: URLSearchParams): PointChoice {
  const n = params.get('points') ?? '';
  const goal = params.get('goal');
  return {
    points: /^\d{1,3}$/.test(n) && Number(n) <= 146 ? Number(n) : DEFAULT_EXCHANGE_POINTS,
    goal: goal && goals.includes(goal) ? goal as PointChoice['goal'] : 'balanced',
  };
}

function Lesson({ topic }: { topic: LessonKey }) {
  const { L } = useLang();
  const entry = exchange.lessons[topic];
  return <details>
    <summary>{L(entry.title)}<Icon name="down" size={16} /></summary>
    <p>{L(entry.body)}</p>
  </details>;
}

function ShopBudget() {
  const { L } = useLang();
  const [input, set] = useState({ gold: '1800', item: '1000', life: '800', roll: '125' });
  const valid = Object.values(input).every(s => /^\d{1,6}$/.test(s));
  const left = Number(input.gold) - Number(input.item) - Number(input.life) - Number(input.roll);
  return <details className="mw-shop-budget">
    <summary>{L(C.calculator)}<Icon name="down" size={16} /></summary>
    <p className="mw-note">{L(C.example)}</p>
    <div>{Object.entries(input).map(([key, val]) => <label key={key}>
      {L(C[key as keyof typeof input])}
      <input type="text" inputMode="numeric" maxLength={6} value={val} aria-invalid={!/^\d{1,6}$/.test(val)}
        onChange={e => set({ ...input, [key]: e.target.value })} />
    </label>)}</div>
    <output className={valid && left < 0 ? 'mw-stale' : ''}>{valid
      ? L(left < 0 ? C.stop : C.enough).replace('@', String(Math.abs(left))) : L(C.enter)}</output>
  </details>;
}

type Node = { cost: number; type: string; value: number };
function Gain({ node }: { node: Node }) {
  const { L } = useLang();
  return <>{L(exchange.nodes[node.type as keyof typeof exchange.nodes]).replace('@', String(node.value))}</>;
}

function NodeList({ path, first = 1, last = 8, count }: { path: TreeKey; first?: number; last?: number; count?: number }) {
  const { L } = useLang();
  const rows = tree.paths[path];
  return <ol className="mw-nodes" start={first}>
    {rows.slice(first - 1, last).map((node, i) => <li key={i}>
      <span>{L(C.node).replace('@', String(first + i))}</span>
      <span>{count != null && count >= i + first && <Icon name="check" size={16} />}<Gain node={node} /></span>
      <b>+{node.cost} {L(C.per)}</b>
    </li>)}
  </ol>;
}

function Encyclopedia({ counts }: { counts: Record<string, number> }) {
  const { L } = useLang();
  const [active, set] = useState<TreeKey>('fortune');
  return <details className="mw-encyclopedia">
    <summary>{L(C.full)}<Icon name="down" size={16} /></summary>
    <div className="mw-moves" role="group" aria-label={L(C.tree)}>
      {paths.map(key => <button key={key} type="button" aria-pressed={active === key} onClick={() => set(key as TreeKey)}>
        {L(exchange.tracks[key as TreeKey])} · {counts[key]}/8
      </button>)}
    </div>
    <NodeList path={active} count={counts[active]} />
  </details>;
}

interface Props {
  hero: Hero;
  roll: string[];
  choice: PointChoice;
  /** Only what the reader changed: the page fills in the other half from the address as it will be. */
  update: (settings: Partial<PointChoice>) => void;
  ask: () => void;
  askPrompt?: (prompt: string) => void;
  guide: () => void;
  onSelectHero?: (h: Hero) => void;
}

export function Playbook({ hero, roll, choice, update, ask, askPrompt, guide, onSelectHero }: Props) {
  const { lang, L } = useLang();
  const { points, goal } = choice;
  const [draft, setDraft] = useState<string | null>(null);
  const plan = planUpgrades(tree, hero.core, points, goal)!;
  const { next, counts, spent } = plan;
  const sources = references(hero.key, lang);
  const g = guideFor(hero.key, lang)!;
  const change = (v: Partial<PointChoice>) => { setDraft(null); update(v); };
  const track = (key: string) => L(exchange.tracks[key as TreeKey]);
  return <div className="mw-body mw-playbook">
    <N5PlaybookCard hero={hero} onSelectHero={onSelectHero} />
    <InRunAgentCard hero={hero} onAskPrompt={askPrompt} />
    <section className="mw-plan">
      <h3><Icon name="points" />{L(C.title)}</h3>
      <div className="mw-plan-budget">
        <label>{L(C.pick)}
          <input type="number" inputMode="numeric" min={0} max={146} step="1" value={draft ?? points}
            aria-invalid={draft !== null} onChange={e => {
              const s = e.target.value;
              if (/^\d{1,3}$/.test(s) && Number(s) <= 146) change({ points: Number(s) });
              else setDraft(s);
            }} />
        </label>
        <div className="mw-point-sizes">{POINT_PRESETS.map(size =>
          <button key={size} type="button" aria-pressed={draft === null && size === points}
            onClick={() => change({ points: size })}>{size}</button>)}</div>
      </div>
      {draft === null ? <p className="mw-note">{L(C.cost)} · {price(tree, points)} {L(labels.cogs)}</p>
        : <p className="mw-error" role="alert">{L(C.range)}</p>}
      <h4>{L(C.pickGoal)}</h4>
      <div className="mw-goals" role="group" aria-label={L(C.pickGoal)}>{goals.map(key =>
        <button key={key} type="button" aria-pressed={goal === key} onClick={() => change({ goal: key as PointChoice['goal'] })}>
          {L(exchange.goals[key as PointChoice['goal']])}
        </button>)}</div>
      {draft === null && <>
        <div className="mw-plan-result" aria-live="polite">
          <div className="mw-row">
            <h4>{L(hero)} · {L(labels.preset)}</h4>
            <strong>{spent} / {points} {L(C.per)}</strong>
          </div>
          <p>{L(exchange.reasons[goal])}</p>
          {!!spent && <p className="mw-note">{L(C.total)}</p>}
          <ol aria-label={L(labels.preset)} className="mw-allocation">
            {plan.groups.map(({ path, first, last, spent: total }) => {
              const end = tree.paths[path as TreeKey][last - 1];
              return <li key={path + first}>
                <details>
                  <summary>
                    <b><span className="cx-sr">{L(C.total)} </span>{total}</b>
                    <span><strong>{track(path)} · {first === last ? L(C.node).replace('@', String(last))
                      : L(C.path).replace('@', first + '–' + last)}</strong><span><Gain node={end} /></span></span>
                    <Icon name="down" size={16} />
                  </summary>
                  <NodeList path={path as TreeKey} first={first} last={last} />
                </details>
              </li>;
            })}
          </ol>
          {next ? <div className="mw-next">
            <b>{L(labels.nextNode)} · {track(next.path)} · {L(C.node).replace('@', String(next.index))}</b>
            <span><Gain node={next.node} /></span>
            <span>{points > spent && L(C.left) + ' ' + (points - spent) + ' · '}
              {L(C.need)} {next.target - points} {L(C.per)} · {next.cogs} {L(labels.cogs)}</span>
          </div> : <div className="mw-next">{L(C.saved)}</div>}
          <button className="mw-text" type="button" onClick={ask}><Icon name="ask" size={16} />{L(C.use)}</button>
        </div>
        <details>
          <summary>{L(C.costs)}<Icon name="down" size={16} /></summary>
          <p>{L(C.formula)}</p>
          <p>{L(C.allocation)}</p>
        </details>
        <Encyclopedia counts={counts} />
      </>}
      <Lesson topic="cogs" />
      <Lesson topic="luck" />
      <Lesson topic="offers" />
    </section>
    <section className="mw-basics">
      <h3>{L(C.basics)}</h3>
      <Lesson topic="loop" />
      <Lesson topic="stage" />
      <Lesson topic="last" />
    </section>
    <section className="mw-basics">
      <h3>{L(C.inRun)} · {L(hero)}</h3>
      <h4>{L(labels.skillPlan)}</h4>
      <SkillPlan>{g.skillPlan}</SkillPlan>
      <div className="mw-fix"><strong>{g.primary}</strong> {g.opening}</div>
      <button className="mw-text" onClick={guide} type="button">{L(C.guide)}<Icon name="next" size={16} /></button>
      <ClearPath key={hero.key} hero={hero} roll={roll} />
      <Lesson topic="skill" />
      <Lesson topic="shop" />
      <ShopBudget />
      <Lesson topic="life" />
    </section>
    <div className="mw-notes">
      <SourceLink href={sources.exchange}>{L(C.tree)}</SourceLink>
      <SourceLink href={sources.economy}>{L(C.economy)}</SourceLink>
      <SourceLink href={sources.tutorial}>{L(C.tutorial)}</SourceLink>
      <SourceLink href={sources.rules}>{L(T.version)}</SourceLink>
    </div>
  </div>;
}
