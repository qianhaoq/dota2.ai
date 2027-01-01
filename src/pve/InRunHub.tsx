import React, { useState } from 'react';
import { useLang } from '../coach/ui';
import type { Hero } from './api';
import { goals, paths, planUpgrades, price } from '../../lib/agent/midway/exchange.js';
import { catalog, drills, exchange, heroDrillsFor, labels, n5Meta, references, stages, tactics, type Move } from './guide';
import { type AttackTopic, type Boss, type Room, bossKeys, encounters, roomKeys } from './combat';
import { BossGuide, CounterItems } from './Encounters';
import { RoomGuide } from './Rooms';
import { BossPractice } from './BossPractice';
import { InRunAgentCard } from './InRunAgentCard';
import { Icon, SourceLink, words } from './ui';

export type Goal = keyof typeof exchange.goals;
export type Core = 'attack' | 'spells';
export type PointChoice = { points: number; goal: Goal };
export type InRunDesk = 'bosses' | 'inrun' | 'exchange';
export const DEFAULT_EXCHANGE_POINTS = 40;
export const POINT_PRESETS = [20, 40, 60, 80, 100, 146] as const;

export function pointChoice(params: URLSearchParams): PointChoice {
  const raw = params.get('points');
  const points = raw != null && /^\d{1,3}$/.test(raw) && Number(raw) <= 146 ? Number(raw) : DEFAULT_EXCHANGE_POINTS;
  const goal = params.get('goal') as Goal;
  return { points, goal: goals.includes(goal) ? goal : 'balanced' };
}

function calcShopReroll(gold: number, buy: number, reroll: number, life: number) {
  const reserve = buy + life;
  const afterOne = gold - reserve - reroll;
  if (afterOne < 0) return { rolls: 0, left: 0, short: -afterOne };
  return { rolls: 1, left: afterOne, short: 0 };
}

type StageView = 'rooms' | 'first' | 'second' | 'finale' | 'encore';

const C = {
  deskBosses: words('Bosses & Cogliacci', '首领与木偶王安可', 'Боссы и Кольяччи', 'Jefes y Cogliacci'),
  deskInRun: words('NPCs, Socket Tools & Traps', '局内 NPC 与强化工具', 'NPC, инструменты и ловушки', 'NPC, herramientas y trampas'),
  deskExchange: words('Strange Exchange & Shop', '奇异交易所与商店', 'Обмен диковин и лавка', 'Intercambio y tienda'),
  stagePick: words('Encounter stage', '选择关卡阶段', 'Этап забега', 'Etapa del encuentro'),
  finaleTools: words('Hero Cogliacci tools', '该英雄木偶王关键操作', 'Инструменты героя на Кольяччи', 'Herramientas del héroe vs Cogliacci'),
  pointsTitle: words('Strange Exchange planner (0–146)', '奇异交易所升级规划（0–146 点）', 'План Обменника диковин (0–146)', 'Planificador del Intercambio (0–146)'),
  pointsSub: words(
    'Total points after resetting. Spare points are held for the next prerequisite node.',
    '填写洗点后的总点数。余下点数会自动留给下一个前置节点。',
    'Общая сумма очков после сброса. Остаток хранится на следующий узел.',
    'Puntos totales tras reiniciar. Los sobrantes se reservan para el siguiente nodo.',
  ),
  goal: words('Priority', '优先方向', 'Приоритет', 'Prioridad'),
  spent: words('Spent', '已分配', 'Потрачено', 'Usados'),
  held: words('Held', '预留', 'Остаток', 'Reservados'),
  cogsTotal: words('Cogs for budget', '累计所需齿轮', 'Шестерни', 'Engranajes'),
  askPoints: words('Ask AI about this point plan', '问 AI 这套局外加点', 'Спросить ИИ о плане очков', 'Preguntar a la IA por estos puntos'),
  allTracks: words('Inspect all 8 upgrade tracks', '展开查看全部 8 条升级线', 'Показать все 8 веток', 'Ver las 8 ramas completas'),
  shopTitle: words('Shop reroll budget calculator', '商店刷新预算计算器', 'Калькулятор обновлений лавки', 'Calculadora de refrescos'),
  gold: words('Current gold', '当前金币', 'Золото', 'Oro actual'),
  buy: words('Target item cost', '想买装备价格', 'Цена предмета', 'Precio del objeto'),
  reroll: words('Current reroll cost', '本次刷新费用', 'Цена обновления', 'Coste de refresco'),
  life: words('Extra life reserve', '留给加命的钱', 'Запас на жизнь', 'Reserva de vida'),
  rolls: words('Safe rerolls', '可安全刷新次数', 'Безопасных обновлений', 'Refrescos seguros'),
  left: words('Gold left', '剩余金币', 'Останется золота', 'Oro restante'),
  short: words('Short by', '还差金币', 'Не хватает', 'Faltan'),
  rulesTitle: words('Key event rules', '三条核心活动机制', 'Главные правила события', 'Reglas clave del evento'),
  backToHero: words('← Back to N5 Hero Data', '← 返回英雄 N5 实测攻略', '← К данным героя N5', '← Volver a datos N5'),
};

function ExchangeDesk({
  hero,
  choice,
  update,
  ask,
}: {
  hero: Hero;
  choice: PointChoice;
  update: (v: Partial<PointChoice>) => void;
  ask: () => void;
}) {
  const { lang, L } = useLang();
  const [draft, setDraft] = useState<string | null>(null);
  const [gold, setGold] = useState('3500');
  const [buy, setBuy] = useState('2200');
  const [reroll, setReroll] = useState('100');
  const [life, setLife] = useState('0');
  const tree = catalog.exchange;
  const plan = planUpgrades(tree, hero.core as Core, choice.points, choice.goal)!;
  const gain = (n: { type: string; value: number }) =>
    L(exchange.nodes[n.type as keyof typeof exchange.nodes]).replace('@', String(n.value));
  const totalCogs = price(tree, choice.points);
  const heldPoints = choice.points - plan.spent;
  const budget = calcShopReroll(
    Number(gold) || 0,
    Number(buy) || 0,
    Number(reroll) || 0,
    Number(life) || 0,
  );

  const setPoints = (pts: number) => {
    setDraft(null);
    update({ points: pts });
  };

  return (
    <div className="mw-desk-stack">
      <section className="mw-desk-card mw-exchange-card" aria-label={L(C.pointsTitle)}>
        <div className="mw-desk-head">
          <div>
            <h3>{L(C.pointsTitle)}</h3>
            <p className="mw-note">{L(C.pointsSub)}</p>
          </div>
          <button type="button" className="mw-text" onClick={ask}>
            <Icon name="ask" size={15} />{L(C.askPoints)}
          </button>
        </div>

        <div className="mw-exchange-controls">
          <div className="mw-seg" role="group" aria-label={L(labels.points)}>
            {POINT_PRESETS.map((pts) => (
              <button key={pts} type="button" aria-pressed={draft === null && choice.points === pts} onClick={() => setPoints(pts)}>
                {pts}
              </button>
            ))}
          </div>
          <input
            className="mw-runbar-input"
            type="number"
            inputMode="numeric"
            min={0}
            max={146}
            step={1}
            aria-label={L(labels.points)}
            value={draft ?? choice.points}
            onChange={(e) => {
              const s = e.target.value;
              if (/^\d{1,3}$/.test(s) && Number(s) <= 146) setPoints(Number(s));
              else setDraft(s);
            }}
          />
        </div>

        <div className="mw-seg mw-goal-pick" role="group" aria-label={L(C.goal)}>
          {goals.map((g) => (
            <button key={g} type="button" aria-pressed={choice.goal === g} onClick={() => update({ goal: g as Goal })}>
              {L(exchange.goals[g as keyof typeof exchange.goals])}
            </button>
          ))}
        </div>

        <p className="mw-note">{L(exchange.reasons[choice.goal as keyof typeof exchange.reasons])}</p>

        <div className="mw-exchange-summary">
          <span>{L(C.spent)}: <b>{plan.spent}</b> / {choice.points}</span>
          <span>{L(C.held)}: <b>{heldPoints}</b></span>
          <span>{L(C.cogsTotal)}: <b>{totalCogs.toLocaleString(lang)}</b></span>
        </div>

        {plan.groups.length > 0 && (
          <ol className="mw-allocation">
            {plan.groups.map((grp, i) => {
              const track = tree.paths[grp.path as keyof typeof tree.paths];
              const lastNode = track[grp.last - 1];
              const range = grp.first === grp.last ? String(grp.last) : `${grp.first}–${grp.last}`;
              return (
                <li key={i}>
                  <span className="mw-alloc-cum">{grp.spent}</span>
                  <strong>{L(exchange.tracks[grp.path as keyof typeof exchange.tracks])}</strong>
                  <span className="mw-alloc-range">{L(labels.node)} {range}</span>
                  <span className="mw-alloc-gain">{gain(lastNode)}</span>
                </li>
              );
            })}
          </ol>
        )}

        {plan.next && (
          <p className="mw-note">
            <strong>{L(labels.nextNode)}:</strong> {L(exchange.tracks[plan.next.path as keyof typeof exchange.tracks])} · {gain(plan.next.node)} · +{plan.next.target - choice.points} {L(labels.points)} · {plan.next.cogs.toLocaleString(lang)} {L(labels.cogs)}
          </p>
        )}

        <details className="mw-track-table">
          <summary><span>{L(C.allTracks)}</span><Icon name="down" size={15} /></summary>
          <div className="mw-nodes">
            {paths.map((p) => {
              let sum = 0;
              const nodes = tree.paths[p as keyof typeof tree.paths];
              return (
                <div key={p} className="mw-track-col">
                  <strong>{L(exchange.tracks[p as keyof typeof exchange.tracks])}</strong>
                  <ul>
                    {nodes.map((n, idx) => {
                      sum += n.cost;
                      return <li key={idx}><b>{sum}</b> {gain(n)}</li>;
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </details>
      </section>

      <section className="mw-desk-card mw-shop-calc" aria-label={L(C.shopTitle)}>
        <h3>{L(C.shopTitle)}</h3>
        <div className="mw-calc-grid">
          <label>{L(C.gold)}<input type="number" inputMode="numeric" min="0" value={gold} onChange={(e) => setGold(e.target.value)} /></label>
          <label>{L(C.buy)}<input type="number" inputMode="numeric" min="0" value={buy} onChange={(e) => setBuy(e.target.value)} /></label>
          <label>{L(C.reroll)}<input type="number" inputMode="numeric" min="0" value={reroll} onChange={(e) => setReroll(e.target.value)} /></label>
          <label>{L(C.life)}<input type="number" inputMode="numeric" min="0" value={life} onChange={(e) => setLife(e.target.value)} /></label>
        </div>
        <output className="mw-calc-out">
          {budget.short > 0
            ? `${L(C.short)}: ${budget.short.toLocaleString(lang)}`
            : `${L(C.rolls)}: ${budget.rolls} · ${L(C.left)}: ${budget.left.toLocaleString(lang)}`}
        </output>
      </section>

      <section className="mw-desk-card mw-rules-card" aria-label={L(C.rulesTitle)}>
        <div className="mw-desk-head">
          <h3>{L(C.rulesTitle)}</h3>
          <SourceLink href={references(hero.key, lang).exchange}>Valve vdata</SourceLink>
        </div>
        <div className="mw-rules-list">
          {(['luck', 'offers', 'cogs'] as const).map((k) => (
            <details key={k}>
              <summary>{L(exchange.lessons[k].title)}<Icon name="down" size={14} /></summary>
              <p>{L(exchange.lessons[k].body)}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}

export function InRunHub({
  hero,
  desk,
  setDesk,
  boss,
  attack,
  room,
  move,
  encore,
  choice,
  onCombat,
  onRoom,
  onUpdatePoints,
  onAskBoss,
  onAskMove,
  onAskPoints,
  onAskPrompt,
  onBackToHero,
}: {
  hero: Hero;
  desk: InRunDesk;
  setDesk: (d: InRunDesk) => void;
  boss: Boss | null;
  attack: string | null;
  room: Room | null;
  move: Move | null;
  encore: boolean;
  choice: PointChoice;
  onCombat: (boss: Boss | null, move: Move | null, encore?: boolean, attack?: string | null) => void;
  onRoom: (room: Room | null) => void;
  onUpdatePoints: (v: Partial<PointChoice>) => void;
  onAskBoss: (topic: AttackTopic) => void;
  onAskMove: (move: Move) => void;
  onAskPoints: () => void;
  onAskPrompt: (prompt: string) => void;
  onBackToHero: () => void;
}) {
  const { lang, L } = useLang();
  const [stagePick, setStagePick] = useState<StageView>(() => {
    if (room) return 'rooms';
    if (boss) return encounters[boss].stage as StageView;
    if (encore) return 'encore';
    return 'finale';
  });

  const activeStage: StageView = room
    ? 'rooms'
    : boss
      ? (encounters[boss].stage as StageView)
      : encore
        ? 'encore'
        : move
          ? 'finale'
          : stagePick;

  const summary = n5Meta.heroSummary(hero.key, lang);
  const secondItemKey = summary?.final_items?.[1]?.key ?? summary?.final_items?.[0]?.key ?? 'greater_crit';
  const drillsInfo = heroDrillsFor(hero.key, lang)!;

  const switchStage = (next: StageView) => {
    setStagePick(next);
    if (next === 'rooms') {
      onRoom(room ?? roomKeys[0]);
    } else if (next === 'first' || next === 'second') {
      const defaultBoss = boss && encounters[boss].stage === next
        ? boss
        : bossKeys.find((k) => encounters[k].stage === next)!;
      onCombat(defaultBoss, null, false, null);
    } else if (next === 'encore') {
      onCombat(null, move ?? 'spotlight', true, null);
    } else {
      onCombat(null, move ?? 'spotlight', false, null);
    }
  };

  return (
    <div className="mw-body mw-inrun-hub">
      <div className="mw-hub-nav" role="tablist" aria-label={L(C.deskBosses)}>
        {([
          ['bosses', C.deskBosses],
          ['inrun', C.deskInRun],
          ['exchange', C.deskExchange],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={desk === key}
            onClick={() => setDesk(key)}
          >
            {L(label)}
          </button>
        ))}
      </div>

      {desk === 'bosses' && (
        <div className="mw-desk-stack">
          <section className="mw-desk-card mw-boss-hub" aria-label={L(C.deskBosses)}>
            <div className="mw-seg mw-stage-bar" role="group" aria-label={L(C.stagePick)}>
              {(['finale', 'encore', 'second', 'first', 'rooms'] as const).map((st) => (
                <button key={st} type="button" aria-pressed={activeStage === st} onClick={() => switchStage(st)}>
                  {L(stages[st])}
                </button>
              ))}
            </div>

            {activeStage === 'rooms' && (
              <RoomGuide room={room ?? roomKeys[0]} select={(r) => onRoom(r)} ask={onAskBoss} />
            )}

            {(activeStage === 'first' || activeStage === 'second') && (
              <BossGuide
                boss={boss && encounters[boss].stage === activeStage ? boss : bossKeys.find((k) => encounters[k].stage === activeStage)!}
                attack={attack}
                select={(b, atk) => onCombat(b, null, false, atk ?? null)}
                ask={onAskBoss}
              />
            )}

            {(activeStage === 'finale' || activeStage === 'encore') && (
              <div className="mw-cogliacci-desk">
                <p className="mw-tactic-lead">{L(tactics[activeStage])}</p>
                <div className="mw-hero-drills-strip">
                  <strong>{L(hero)} · {L(C.finaleTools)}</strong>
                  <ul>
                    <li><b>{L(labels.escape)}:</b> {drillsInfo.escape}</li>
                    <li><b>{L(labels.aid)}:</b> {drillsInfo.aid}</li>
                    <li><b>{drills.thief[lang].title}:</b> {drillsInfo.thief}</li>
                  </ul>
                </div>
                <BossPractice
                  hero={hero}
                  move={move ?? 'spotlight'}
                  encore={activeStage === 'encore'}
                  select={(m) => onCombat(null, m, activeStage === 'encore', null)}
                  ask={onAskMove}
                />
              </div>
            )}
          </section>

          <section className="mw-desk-card">
            <CounterItems hero={hero.key} second={secondItemKey} />
          </section>
        </div>
      )}

      {desk === 'inrun' && <InRunAgentCard hero={hero} onAskPrompt={onAskPrompt} />}

      {desk === 'exchange' && (
        <ExchangeDesk hero={hero} choice={choice} update={onUpdatePoints} ask={onAskPoints} />
      )}

      <div className="mw-hub-foot">
        <button type="button" className="mw-text" onClick={onBackToHero}>{L(C.backToHero)}</button>
      </div>
    </div>
  );
}
