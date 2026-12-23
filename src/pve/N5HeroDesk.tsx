import React, { useState } from 'react';
import { useLang } from '../coach/ui';
import type { Hero, View } from './api';
import { heroDrillsFor, labels, n5Meta, plays, recipesFor } from './guide';
import { ClearPath } from './ClearPath';
import { SouvenirNote, playIt } from './Souvenir';
import { counters, defense } from './combat';
import { GuideIcon, Icon, words } from './ui';

type SortMode = 'win' | 'pick';

const C = {
  souvenirsHead: words('Real N5 Opening Souvenirs', '真实 N5 开局纪念品实测', 'Стартовые сувениры N5', 'Recuerdos iniciales reales en N5'),
  sortWin: words('By N5 win %', '按 N5 胜率', 'По % побед N5', 'Por % victoria N5'),
  sortPick: words('By pick %', '按选取率', 'По выбору', 'Por elección'),
  laterHead: words('High-win later souvenirs (Act II–III)', '二/三幕高胜率后续纪念品', 'Сувениры II–III акта', 'Recuerdos posteriores (Acto II–III)'),
  itemsHead: words('Real N5 Endgame Items & Sockets', '真实 N5 终局出装与实测孔位', 'Итоговые предметы N5 и гнёзда', 'Objetos finales reales en N5 y ranuras'),
  shard: words('Aghanim’s Shard', '阿哈利姆魔晶', 'Aghanim’s Shard', 'Fragmento de Aghanim'),
  scepter: words('Aghanim’s Scepter', '阿哈利姆神杖', 'Aghanim’s Scepter', 'Cetro de Aghanim'),
  earlyBuys: words('Common early buys', '常见前期过渡装', 'Ранние покупки', 'Compras tempranas'),
  socketsUnit: words('sockets', '孔', 'гн.', 'ran.'),
  replayObserved: words('13 clears', '13 场实测', '13 побед', '13 victorias'),
  itemAugHead: words('Item-Level Augments (Hero N5 Telemetry)', '装备级词条纯 N5 实测', 'Усиления предметов (статистика N5)', 'Mejoras de objeto (datos N5)'),
  itemAugHosts: words('Matched N5 items', '本英雄实测适配件', 'Подходящие слоты N5', 'Objetos compatibles N5'),
  socketToolsLink: words('Socket tools & NPC prices →', '镶嵌工具与 NPC 价目 →', 'Инструменты гнёзд и NPC →', 'Herramientas y NPC →'),
  recipes: words('Antique recipe finder', '古董合成配方速查', 'Рецепты антиквариата', 'Buscador de recetas'),
  filterRecipes: words('Search antique or component…', '输古董名或散件名筛选…', 'Поиск антиквариата или компонента…', 'Buscar reliquia o componente…'),
  skillsHead: words('Real N5 Skill Order (Lv 1–15) & Top 8 Augments', '真实 N5 加点（Lv 1–15）与 Top 8 强化', 'Прокачка N5 (ур. 1–15) и топ-8 усилений', 'Habilidades N5 (Nv 1–15) y Top 8 mejoras'),
  maxOrder: words('Real max order', '实测主加顺序', 'Порядок прокачки', 'Orden real'),
  topAugs: words('Top 8 socketed augments', '实测 Top 8 核心强化', 'Топ-8 усилений в гнёздах', 'Top 8 mejoras engarzadas'),
  avgLv: words('Avg Lv', '均级', 'Ср. ур.', 'Nv med'),
  pickRate: words('Pick', '选取', 'Выбор', 'Uso'),
  winRate: words('Win', '胜率', 'Победы', 'Vic.'),
  runs: words('runs', '局', 'игр', 'part.'),
  survivorBias: words(
    'Note: Opening souvenirs are chosen at 0:00 (no survivor bias). Endgame items, later souvenirs, and augments carry survivor bias — players who reach Act III / Finale naturally complete more late items.',
    '说明：开局纪念品在 0 分钟选择（不含幸存者偏差）；终局装备、后续纪念品与核心强化含幸存者偏差——活进三幕与终场的对局自然更容易合出毕业装。',
    'Примечание: стартовый сувенир выбирается на 0:00 (без ошибки выжившего). Итоговые предметы и усиления несут ошибку выжившего: дошедшие до финала чаще успевают их собрать.',
    'Nota: Los recuerdos iniciales se eligen al 0:00 (sin sesgo de supervivencia). Los objetos finales y mejoras tienen sesgo de supervivencia: quienes llegan al final completan más objetos.',
  ),
  defenseLine: words('Personal save & Cogliacci tools', '个人保命装与木偶王保命技能', 'Личный сейв и умения против Кольяччи', 'Defensa personal y herramientas vs Cogliacci'),
};

/**
 * Pure measured N5 telemetry & Valve reference drawer backing the Agent-authored guide.
 * Zero static editorial guesses and zero chat-button spam.
 */
export function N5HeroDesk({
  hero,
  roll,
  onView,
}: {
  hero: Hero;
  roll: string[];
  onView: (view: View, desk?: 'bosses' | 'inrun' | 'exchange') => void;
}) {
  const { lang, L } = useLang();
  const [sortMode, setSortMode] = useState<SortMode>('win');
  const [expandedSv, setExpandedSv] = useState<string | null>(null);
  const [recipeQuery, setRecipeQuery] = useState('');

  const summary = n5Meta.heroSummary(hero.key, lang)!;
  const heroDrills = heroDrillsFor(hero.key, lang)!;
  const savePick = defense[hero.key as keyof typeof defense];
  const saveCard = counters[savePick.tool as keyof typeof counters];
  const recipes = recipesFor(hero.key, lang);

  const openings = [...summary.opening_souvenirs].sort((a, b) => (
    sortMode === 'pick'
      ? (b.pick_pct - a.pick_pct) || (b.win_pct - a.win_pct)
      : (b.win_pct - a.win_pct) || (b.runs - a.runs)
  ));

  const q = recipeQuery.trim().toLowerCase();
  const filteredRecipes = q
    ? recipes.filter((r) => [r.name, ...r.parts].some((s) => s.toLowerCase().includes(q)))
    : recipes;

  return (
    <div className="mw-n5-desk">
      {/* 1. Real N5 Opening & Later Souvenirs */}
      <section className="mw-desk-card mw-n5-souvenirs" aria-label={L(C.souvenirsHead)}>
        <div className="mw-desk-head">
          <h3>{L(C.souvenirsHead)}</h3>
          <div className="mw-seg" role="group" aria-label={L(C.souvenirsHead)}>
            <button type="button" aria-pressed={sortMode === 'win'} onClick={() => setSortMode('win')}>{L(C.sortWin)}</button>
            <button type="button" aria-pressed={sortMode === 'pick'} onClick={() => setSortMode('pick')}>{L(C.sortPick)}</button>
          </div>
        </div>

        <ul className="mw-sv-rank-list">
          {openings.map((sv) => {
            const isOpen = expandedSv === sv.key;
            const tip = plays[sv.key as keyof typeof plays];
            return (
              <li key={sv.key} className="mw-sv-rank-row" data-side={sv.vs_hero_rate ?? 'level'}>
                <button
                  type="button"
                  className="mw-sv-rank-btn"
                  aria-expanded={isOpen}
                  onClick={() => setExpandedSv(isOpen ? null : sv.key)}
                >
                  <span className="mw-sv-rank-name">
                    <GuideIcon id={'s-' + sv.key} />
                    <strong>{sv.name}</strong>
                    {sv.early_unlock && <span className="mw-tag">Lv 1 · {sv.early_unlock}</span>}
                  </span>
                  <span className="mw-sv-rank-metrics">
                    <span className="mw-metric-win" data-side={sv.vs_hero_rate ?? 'level'}>
                      <b>{sv.win_pct}%</b> {L(C.winRate)}
                    </span>
                    <span className="mw-metric-sub">{L(C.pickRate)} {sv.pick_pct}% · {sv.runs.toLocaleString(lang)} {L(C.runs)}</span>
                    <Icon name={isOpen ? 'up' : 'down'} size={14} />
                  </span>
                </button>
                {isOpen && (
                  <div className="mw-sv-rank-detail">
                    <SouvenirNote id={sv.key}>
                      {tip && <p className="mw-note"><span className="mw-tag">{L(playIt)}</span> {L(tip)}</p>}
                    </SouvenirNote>
                  </div>
                )}
              </li>
            );
          })}
        </ul>

        {summary.later_souvenirs.length > 0 && (
          <div className="mw-later-strip">
            <span className="mw-strip-label">{L(C.laterHead)}</span>
            <div className="mw-pill-row">
              {summary.later_souvenirs.slice(0, 6).map((sv) => (
                <span key={sv.key} className="mw-stat-pill">
                  <GuideIcon id={'s-' + sv.key} />
                  <span>{sv.name}</span>
                  <b>{sv.win_pct}%</b>
                  <small>{sv.pick_pct}%</small>
                </span>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 2. Real N5 Endgame Items, Replay Sockets, Item-Level Augment Telemetry & Antique Recipes */}
      <section className="mw-desk-card mw-n5-items" aria-label={L(C.itemsHead)}>
        <div className="mw-desk-head">
          <h3>{L(C.itemsHead)}</h3>
          <div className="mw-shard-badges">
            {summary.shard && (
              <span className="mw-upgrade-badge">
                <GuideIcon id="i-aghanims_shard" />
                <span>{L(C.shard)}</span>
                <b>{summary.shard.pick_pct}%</b>
                <small>{L(C.winRate)} {summary.shard.win_pct}%</small>
              </span>
            )}
            {summary.scepter && (
              <span className="mw-upgrade-badge">
                <GuideIcon id="i-ultimate_scepter" />
                <span>{L(C.scepter)}</span>
                <b>{summary.scepter.pick_pct}%</b>
                <small>{L(C.winRate)} {summary.scepter.win_pct}%</small>
              </span>
            )}
          </div>
        </div>

        <div className="mw-item-grid">
          {summary.final_items.slice(0, 8).map((it) => (
            <article key={it.key} className="mw-item-card">
              <div className="mw-item-card-top">
                <GuideIcon id={'i-' + it.key} />
                <div className="mw-item-card-name">
                  <div className="mw-item-title-row">
                    <strong>{it.name}</strong>
                    {it.sockets != null && (
                      <span className="mw-socket-pill" data-high={it.sockets >= 5 ? '1' : '0'}>
                        {it.sockets}{lang === 'zh' ? '' : ' '}{L(C.socketsUnit)}
                      </span>
                    )}
                  </div>
                  <span className="mw-item-stats">
                    <span>{L(C.pickRate)} <b>{it.pick_pct}%</b></span>
                    <span>{L(C.winRate)} <b>{it.win_pct}%</b></span>
                  </span>
                </div>
              </div>
              {it.replay_item_augments && it.replay_item_augments.length > 0 && (
                <p className="mw-item-sockets-note">
                  <span>{L(C.replayObserved)}:</span>
                  {it.replay_item_augments.slice(0, 2).map((hit) => (
                    <span key={hit.key} className="mw-item-aug-tag">{hit.name} ×{hit.count}</span>
                  ))}
                </p>
              )}
              {it.parts && <p className="mw-item-recipe">{it.parts.join(' + ')}</p>}
            </article>
          ))}
        </div>

        {summary.item_augments.length > 0 && (
          <div className="mw-item-aug-panel" aria-label={L(C.itemAugHead)}>
            <div className="mw-item-aug-head">
              <h4>{L(C.itemAugHead)}</h4>
              <button type="button" className="mw-text mw-inline-link" onClick={() => onView('points', 'inrun')}>
                {L(C.socketToolsLink)}
              </button>
            </div>
            <div className="mw-item-aug-grid">
              {summary.item_augments.map((aug) => (
                <article key={aug.key} className="mw-item-aug-card">
                  <div className="mw-item-aug-top">
                    <strong>{aug.name}</strong>
                    {aug.tiers_display && <span className="mw-inrun-tiers">{aug.tiers_display}</span>}
                  </div>
                  {aug.pick_pct != null && aug.win_pct != null && (
                    <div className="mw-item-aug-stats">
                      <span>{L(C.pickRate)} <b>{aug.pick_pct}%</b></span>
                      <span>{L(C.winRate)} <b>{aug.win_pct}%</b></span>
                      {aug.avg_level != null && <small>{L(C.avgLv)} {aug.avg_level}</small>}
                    </div>
                  )}
                  {aug.trap && <p className="mw-trap-pill">{aug.trap}</p>}
                  {aug.suggested_hosts.length > 0 && (
                    <div className="mw-item-aug-hosts">
                      <span className="mw-host-label">{L(C.itemAugHosts)}:</span>
                      {aug.suggested_hosts.map((h) => (
                        <span key={h.key} className="mw-host-chip">
                          <GuideIcon id={'i-' + h.key} />
                          <span>{h.name}</span>
                          {h.sockets != null && <b>{h.sockets}{lang === 'zh' ? '' : ' '}{L(C.socketsUnit)}</b>}
                        </span>
                      ))}
                    </div>
                  )}
                </article>
              ))}
            </div>
          </div>
        )}

        {summary.early_buys.length > 0 && (
          <div className="mw-later-strip">
            <span className="mw-strip-label">{L(C.earlyBuys)}</span>
            <div className="mw-pill-row">
              {summary.early_buys.slice(0, 6).map((it) => (
                <span key={it.key} className="mw-stat-pill">
                  <GuideIcon id={'i-' + it.key} />
                  <span>{it.name}</span>
                  <b>{it.pick_pct}%</b>
                </span>
              ))}
            </div>
          </div>
        )}

        <details className="mw-recipe-finder">
          <summary>
            <span>{L(C.recipes)} · {recipes.length}</span>
            <Icon name="down" size={15} />
          </summary>
          <div className="mw-recipe-body">
            <input
              type="search"
              value={recipeQuery}
              aria-label={L(C.filterRecipes)}
              placeholder={L(C.filterRecipes)}
              onChange={(e) => setRecipeQuery(e.target.value)}
            />
            <ul className="mw-recipe-list">
              {filteredRecipes.map((r) => (
                <li key={r.key}>
                  <GuideIcon id={'i-' + r.key} />
                  <strong>{r.name}</strong>
                  <span>{r.parts.join(' + ')}</span>
                </li>
              ))}
            </ul>
          </div>
        </details>

        <p className="mw-note mw-bias-note">{L(C.survivorBias)}</p>
      </section>

      {/* 3. Real N5 Lv 1-15 Skill Leveling & Top 8 Augments */}
      <section className="mw-desk-card mw-n5-skills-augs" aria-label={L(C.skillsHead)}>
        <div className="mw-desk-head">
          <h3>{L(C.skillsHead)}</h3>
          {summary.skills.max_order.length > 0 && (
            <div className="mw-max-order">
              <span className="mw-strip-label">{L(C.maxOrder)}</span>
              <span className="mw-max-seq">
                {summary.skills.max_order.map((ab, idx) => (
                  <React.Fragment key={ab.id}>
                    {idx > 0 && <span className="mw-sep">→</span>}
                    <span className="mw-max-item">
                      <GuideIcon id={'a-' + ab.id} />
                      <span>{ab.name}</span>
                    </span>
                  </React.Fragment>
                ))}
              </span>
            </div>
          )}
        </div>

        {summary.skills.levels.length > 0 && (
          <ol className="mw-level-bar" aria-label={L(labels.levels)}>
            {summary.skills.levels.map((lv) => (
              <li key={lv.level} title={`Lv ${lv.level}: ${lv.name} (${lv.pick_pct}%)`}>
                <span className="mw-lv-num">{lv.level}</span>
                <GuideIcon id={'a-' + lv.id} />
                <span className="mw-lv-name">{lv.name}</span>
                <small>{lv.pick_pct}%</small>
              </li>
            ))}
          </ol>
        )}

        {summary.top_augments.length > 0 && (
          <div className="mw-top-augs">
            <span className="mw-strip-label">{L(C.topAugs)}</span>
            <ul className="mw-aug-list">
              {summary.top_augments.slice(0, 8).map((aug) => (
                <li key={aug.key} className="mw-aug-row">
                  <div className="mw-aug-main">
                    <strong>{aug.label}</strong>
                    <span className="mw-aug-stats">
                      <span>{L(C.pickRate)} <b>{aug.pick_pct}%</b></span>
                      <span>{L(C.winRate)} <b>{aug.win_pct}%</b></span>
                      <small>{L(C.avgLv)} {aug.avg_level}</small>
                    </span>
                  </div>
                  {aug.rarity_values && aug.rarity_values.length > 0 && (
                    <span className="mw-aug-tiers">
                      {aug.rarity_values.map((entry, idx) => (
                        <span key={entry.rarity ?? idx} className="mw-tier-chip">
                          {entry.rarity ? entry.rarity + ' ' : ''}{entry.value}
                        </span>
                      ))}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mw-save-strip">
          <span className="mw-strip-label">{L(C.defenseLine)}</span>
          <div className="mw-save-box">
            <GuideIcon id={'i-' + savePick.tool} />
            <div>
              <strong>{L(saveCard.name)}</strong> · {L(savePick.tip)}
              <p className="mw-note">{heroDrills.escape} · {heroDrills.aid}</p>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Verified N5 Clear Replays */}
      <ClearPath hero={hero} roll={roll} />
    </div>
  );
}
