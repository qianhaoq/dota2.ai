import React, { useEffect, useRef, useState } from 'react';
import { useLang } from '../coach/ui';
import type { Hero, View } from './api';
import { choicesFor, heroDrillsFor, inrun, labels, n5Meta, plays, recipesFor, references } from './guide';
import { ClearPath } from './ClearPath';
import { SouvenirNote, playIt } from './Souvenir';
import { counters, defense } from './combat';
import { GuideIcon, Icon, SourceLink, T, words } from './ui';

type SortMode = 'win' | 'pick';

interface AntiWarning {
  key: string;
  severity: string;
  title: string;
  reason: string;
  remedy: string;
}

const C = {
  souvenirsHead: words('Real N5 Opening Souvenirs', '真实 N5 开局纪念品实测', 'Стартовые сувениры N5', 'Recuerdos iniciales reales en N5'),
  sortWin: words('By N5 win %', '按 N5 胜率', 'По % побед N5', 'Por % victoria N5'),
  sortPick: words('By pick %', '按选取率', 'По выбору', 'Por elección'),
  laterHead: words('High-win later souvenirs (Act II–III)', '二/三幕高胜率后续纪念品', 'Сувениры II–III акта', 'Recuerdos posteriores (Acto II–III)'),
  pickDrops: words('Rolled 3 drops in-game? Tick to compare & check traps', '局内刷到 3 选 1？勾选对比并实时检查负协同', 'Выпали 3 сувенира? Отметь для сравнения и проверки ловушек', '¿Te salieron 3 recuerdos? Márcalos para comparar y revisar trampas'),
  clearDrops: words('Clear selection', '清空勾选', 'Сбросить', 'Limpiar'),
  askDrops: words('Ask AI to pick from my drops', '让 AI 帮我三选一', 'Спросить ИИ о выборе', 'Pedir a la IA elegir'),
  askOpening: words('Ask AI how to play this opening', '问 AI 这个开局怎么打', 'Спросить ИИ про этот старт', 'Preguntar a la IA por este inicio'),
  itemsHead: words('Real N5 Endgame Items', '真实 N5 终局出装实测', 'Итоговые предметы N5', 'Objetos finales reales en N5'),
  shard: words('Aghanim’s Shard', '阿哈利姆魔晶', 'Aghanim’s Shard', 'Fragmento de Aghanim'),
  scepter: words('Aghanim’s Scepter', '阿哈利姆神杖', 'Aghanim’s Scepter', 'Cetro de Aghanim'),
  earlyBuys: words('Common early buys', '常见前期过渡装', 'Ранние покупки', 'Compras tempranas'),
  socketsUnit: words('sockets', '孔', 'гн.', 'ran.'),
  replayObserved: words('13 clears', '13 场实测', '13 побед', '13 victorias'),
  itemAugHead: words('Item-Level Augment & Socket Strategy (Real N5)', '装备词条强化思路 · 纯 N5 实测', 'Усиления предметов и гнёзда (N5)', 'Estrategia de mejoras y ranuras de objeto (N5)'),
  itemAugRule: words(
    '5–7 socket containers take Rare/Legendary Augment Amplification; stat anchors take Item Stats; key actives take Legendary Extra Charge (+1) or Item Active.',
    '5–7 孔大件插稀有/传说「强化增幅」放大全孔；高面板件插「装备属性」；关键保命/主动件插传说「额外充能（+1）」或「装备主动」。',
    'Предметы на 5–7 гнёзд берут редк./лег. Усиление улучшений; статовые — Характеристики; ключевые активки — лег. Доп. заряд (+1) или Активный эффект.',
    'Objetos de 5–7 ranuras llevan Potencia de mejoras Rara/Legendaria; anclas de stats llevan Atributos; activos clave llevan Carga extra Legendaria (+1) o Efecto activo.',
  ),
  itemAugHosts: words('Best N5 hosts', '适配终局件', 'Лучшие слоты N5', 'Mejores objetos N5'),
  askItemAug: words('Ask AI socket plan', '问 AI 配孔与词条', 'План гнёзд у ИИ', 'Plan de ranuras IA'),
  socketToolsLink: words('Socket tools & NPC prices →', '镶嵌工具与 NPC 价目 →', 'Инструменты гнёзд и NPC →', 'Herramientas y NPC →'),
  recipes: words('Antique recipe finder', '古董合成配方速查', 'Рецепты антиквариата', 'Buscador de recetas'),
  filterRecipes: words('Search antique or component…', '输古董名或散件名筛选…', 'Поиск антиквариата или компонента…', 'Buscar reliquia o componente…'),
  askItem: words('Ask AI', '问 AI', 'ИИ', 'IA'),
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
  noLifesteal: words(
    'Pool alert: Zero attack or spell lifesteal items exist in this hero’s shop/antique pool — plan sustain via saves, mobility, or teammates.',
    '物品池预警：该英雄商店与古董池中没有任何物理或法术吸血装，续航必须靠保命装、走位或队友支援。',
    'Предупреждение пула: в лавке и антиквариате этого героя нет предметов на вампиризм — планируй выживаемость через сейвы и команду.',
    'Aviso de tienda: Este héroe no tiene ningún objeto de robo de vida en su tienda ni reliquias; planifica supervivencia con defensas o aliados.',
  ),
  noSatanic: words(
    'Pool alert: Satanic is not in this hero’s pool. Available lifesteal:',
    '物品池预警：该英雄商店池没有撒旦之邪力，可用吸血装：',
    'Предупреждение пула: в пуле героя нет Satanic. Доступный вампиризм:',
    'Aviso de tienda: Satanic no está en la tienda de este héroe. Robo de vida disponible:',
  ),
  defenseLine: words('Personal save & Cogliacci tools', '个人保命装与木偶王保命技能', 'Личный сейв и умения против Кольяччи', 'Defensa personal y herramientas vs Cogliacci'),
  openHub: words('Bosses, NPCs & Exchange →', '局内首领 / NPC / 交易所 →', 'Боссы, NPC и обменник →', 'Jefes, NPC e Intercambio →'),
  openUpdates: words('Live feeds & patch notes', '攻略动态与更新', 'Новости и обновления', 'Novedades'),
  codexFoot: words('Full static encyclopedia:', '全量静态图鉴参考：', 'Полная энциклопедия:', 'Enciclopedia estática:'),
  codexName: words('Miluan Tujian', '迷乱奇境图鉴', 'Miluan Tujian', 'Miluan Tujian'),
  trapFatal: words('FATAL ANTI-SYNERGY', '致命负协同警报', 'ФАТАЛЬНАЯ АНТИ-СИНЕРГИЯ', 'ANTISINERGIA LETAL'),
  trapWarn: words('ANTI-SYNERGY ALERT', '负协同提醒', 'АНТИ-СИНЕРГИЯ', 'AVISO DE ANTISINERGIA'),
};

function openingPrompt(lang: 'en' | 'zh' | 'ru' | 'es', heroName: string, svName: string, winPct: number, runs: number) {
  if (lang === 'zh') return `我玩 ${heroName} 打 N5，开局拿到了「${svName}」（真实 N5 胜率 ${winPct}%，${runs} 局）。请结合实测数据给出前两幕过渡装、终局核心装、主加技能、插孔强化和木偶王安可活命要点。`;
  if (lang === 'ru') return `Играю на ${heroName} в N5 со стартовым сувениром «${svName}» (реальный винрейт N5 ${winPct}%, ${runs} игр). Дай план по предметам, прокачке, усилениям и выживанию на Кольяччи.`;
  if (lang === 'es') return `Juego ${heroName} en N5 con el recuerdo inicial "${svName}" (${winPct}% victorias reales en N5, ${runs} partidas). Dame plan de objetos, habilidades, mejoras y supervivencia ante Cogliacci.`;
  return `Playing ${heroName} on N5 with opening souvenir "${svName}" (${winPct}% real N5 win rate across ${runs} runs). Give me the early buys, endgame items, skill leveling, socket augments, and Cogliacci survival plan.`;
}

function itemPrompt(lang: 'en' | 'zh' | 'ru' | 'es', heroName: string, itemName: string, pickPct: number, winPct: number, sockets: number | null) {
  const sk = sockets != null ? (lang === 'zh' ? `、${sockets} 孔` : `, ${sockets} sockets`) : '';
  if (lang === 'zh') return `${heroName} 打 N5 出「${itemName}」（真实 N5 选取率 ${pickPct}%、胜率 ${winPct}%${sk}），什么时候出最合适？这件装备的孔位该优先插什么词条（强化增幅 / 装备属性 / 装备主动 / 传说额外充能）？`;
  if (lang === 'ru') return `Для ${heroName} на N5 предмет «${itemName}» (выбор ${pickPct}%, победы ${winPct}%${sockets != null ? `, ${sockets} гнёзд` : ''}): когда его собирать и какие усиления (Усиление улучшений / Характеристики / Активный эффект / Доп. заряд) в него вставлять?`;
  if (lang === 'es') return `Para ${heroName} en N5, "${itemName}" (${pickPct}% uso, ${winPct}% victorias${sockets != null ? `, ${sockets} ranuras` : ''}): ¿cuándo conviene comprarlo y qué mejoras de objeto engarzarle?`;
  return `For ${heroName} on N5, when should I buy "${itemName}" (${pickPct}% real pick rate, ${winPct}% win rate${sk}) and which item-level augments (Augment Amplification / Item Stats / Item Active / Legendary Extra Charge) should I socket into it?`;
}

function itemAugmentPrompt(lang: 'en' | 'zh' | 'ru' | 'es', heroName: string, highSockets: string[]) {
  const containers = highSockets.length ? highSockets.join(' / ') : '';
  if (lang === 'zh') return `我玩 ${heroName} 打 N5，请结合真实 N5 终局出装和孔位（${containers ? `高孔位大件：${containers}` : '终局 6 神装'}），给出完整的装备词条强化思路：强化增幅、装备属性、传说额外充能、装备主动分别插在哪件装备，以及升级器/复制器/提取器/净化器怎么省钱用。`;
  if (lang === 'ru') return `Играю на ${heroName} в N5. Дай полный план по усилениям предметов и гнёздам (${containers ? `контейнеры 5–7 гнёзд: ${containers}` : 'итоговые 6 слотов'}): куда ставить Усиление улучшений, Характеристики, лег. Доп. заряд и Активный эффект, и как тратить инструменты гнёзд.`;
  if (lang === 'es') return `Juego ${heroName} en N5. Dame un plan completo de mejoras de objeto y ranuras (${containers ? `contenedores de 5–7 ranuras: ${containers}` : '6 objetos finales'}): dónde engarzar Potencia de mejoras, Atributos, Carga extra Legendaria y Efecto activo, y cómo usar las herramientas de ranuras.`;
  return `Playing ${heroName} on N5. Give me a concrete item-augment & socket placement plan (${containers ? `5–7 socket containers: ${containers}` : 'endgame 6-slot build'}): which items should hold Augment Amplification, Item Stats, Legendary Extra Charge (+1), and Item Active, plus how to budget Socket Tools.`;
}

function dropComparePrompt(lang: 'en' | 'zh' | 'ru' | 'es', heroName: string, names: string[]) {
  const joined = names.join(' / ');
  if (lang === 'zh') return `我玩 ${heroName} 打 N5，这把刷到了：${joined}。请结合真实 N5 胜率和负协同规则帮我三选一，并说明选完后怎么配装和加点。`;
  if (lang === 'ru') return `Играю ${heroName} на N5, выпали: ${joined}. Сравни по реальной статистике N5 и анти-синергиям — что выбрать и как адаптировать сборку?`;
  if (lang === 'es') return `Juego ${heroName} en N5 y me salieron: ${joined}. Compáralos según los datos reales de N5 y antisinergias: ¿cuál elijo y cómo adapto la build?`;
  return `Playing ${heroName} on N5, my drops are: ${joined}. Compare them using real N5 stats and anti-synergy checks — which should I pick and how do I adapt my items and skills?`;
}

export function N5HeroDesk({
  hero,
  roll,
  setRoll,
  onAskPrompt,
  onView,
}: {
  hero: Hero;
  roll: string[];
  setRoll: (keys: string[] | ((current: string[]) => string[])) => void;
  onAskPrompt: (prompt: string) => void;
  onView: (view: View, desk?: 'bosses' | 'inrun' | 'exchange') => void;
}) {
  const { lang, L } = useLang();
  const [sortMode, setSortMode] = useState<SortMode>('win');
  const [expandedSv, setExpandedSv] = useState<string | null>(null);
  const [recipeQuery, setRecipeQuery] = useState('');
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const summary = n5Meta.heroSummary(hero.key, lang)!;
  const heroDrills = heroDrillsFor(hero.key, lang)!;
  const savePick = defense[hero.key as keyof typeof defense];
  const saveCard = counters[savePick.tool as keyof typeof counters];
  const choices = choicesFor(hero.key, lang);
  const recipes = recipesFor(hero.key, lang);
  const sources = references(hero.key, lang);

  const openings = [...summary.opening_souvenirs].sort((a, b) => (
    sortMode === 'pick'
      ? (b.pick_pct - a.pick_pct) || (b.win_pct - a.win_pct)
      : (b.win_pct - a.win_pct) || (b.runs - a.runs)
  ));

  const toggleDrop = (key: string) => {
    setRoll((current) => (current.includes(key) ? current.filter((k) => k !== key) : [...current, key]));
  };

  const dropAnti = roll.length
    ? (inrun.checkAntiSynergies(roll, lang, { includePairWatchouts: true }) as {
        activeWarnings: AntiWarning[];
        pairWatchouts: AntiWarning[];
      })
    : { activeWarnings: [], pairWatchouts: [] };
  const dropAlerts = [...dropAnti.activeWarnings, ...dropAnti.pairWatchouts];

  const q = recipeQuery.trim().toLowerCase();
  const filteredRecipes = q
    ? recipes.filter((r) => [r.name, ...r.parts].some((s) => s.toLowerCase().includes(q)))
    : recipes;

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard may be blocked in headless or restricted contexts */
    }
  };

  const pc = summary.pool_checks;
  const noLifesteal = pc && !pc.has_any_lifesteal_in_pool;
  const noSatanicOnly = pc && pc.has_any_lifesteal_in_pool && !pc.has_satanic_in_pool && pc.pool_lifesteal.length > 0;
  const checkedNames = choices.filter((c) => roll.includes(c.key)).map((c) => c.name);

  return (
    <div className="mw-body mw-n5-desk">
      {/* 1. Real N5 Opening & Later Souvenirs + Live 3-Drop Picker */}
      <section className="mw-desk-card mw-n5-souvenirs" aria-label={L(C.souvenirsHead)}>
        <div className="mw-desk-head">
          <div>
            <h3>{L(C.souvenirsHead)}</h3>
            <p className="mw-note">
              N5 #{summary.rank} · <strong>{summary.win_rate_pct}%</strong> ({summary.runs.toLocaleString(lang)} {L(C.runs)}) · {summary.window}
            </p>
          </div>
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
                    <span>
                      <strong>{sv.name}</strong>
                      {sv.early_unlock && <small className="mw-sv-unlock">{L(labels.unlock)} · {sv.early_unlock}</small>}
                    </span>
                  </span>
                  <span className="mw-sv-rank-metrics">
                    <b className="mw-win-badge" data-side={sv.vs_hero_rate ?? 'level'}>{sv.win_pct}%</b>
                    <small>{L(C.pickRate)} {sv.pick_pct}% · {sv.runs.toLocaleString(lang)}</small>
                    <Icon name={isOpen ? 'up' : 'down'} size={14} />
                  </span>
                </button>
                {isOpen && (
                  <div className="mw-sv-rank-detail">
                    <SouvenirNote id={sv.key}>
                      {tip && <p><span className="mw-tag">{L(playIt)}</span>{L(tip)}</p>}
                    </SouvenirNote>
                    <button
                      type="button"
                      className="mw-text mw-ask-inline"
                      onClick={() => onAskPrompt(openingPrompt(lang, L(hero), sv.name, sv.win_pct, sv.runs))}
                    >
                      <Icon name="ask" size={14} />{L(C.askOpening)}
                    </button>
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
              {summary.later_souvenirs.slice(0, 5).map((sv) => (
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

        <details className="mw-drop-arbiter" open={roll.length > 0}>
          <summary>
            <span>{L(C.pickDrops)}{roll.length > 0 ? ` (${roll.length})` : ''}</span>
            <Icon name="down" size={15} />
          </summary>
          <div className="mw-drop-body">
            {dropAlerts.length > 0 && (
              <div className="mw-anti-alert" role="alert" data-severity={dropAlerts[0].severity}>
                {dropAlerts.map((w) => (
                  <div key={w.key} className="mw-anti-alert-row">
                    <strong>{w.severity === 'fatal' ? L(C.trapFatal) : L(C.trapWarn)} · {w.title}</strong>
                    <p>{w.reason}</p>
                    <p className="mw-note">{w.remedy}</p>
                  </div>
                ))}
              </div>
            )}
            <div className="mw-drop-groups">
              {(['opening', 'flex'] as const).map((group) => {
                const list = choices.filter((c) => (group === 'opening' ? c.opening : !c.opening));
                return (
                  <div key={group} className="mw-drop-group">
                    <span className="mw-strip-label">{L(group === 'opening' ? labels.opening : labels.flex)}</span>
                    <div className="mw-drop-grid">
                      {list.map((c) => {
                        const checked = roll.includes(c.key);
                        return (
                          <button
                            key={c.key}
                            type="button"
                            className="mw-drop-chip"
                            aria-pressed={checked}
                            onClick={() => toggleDrop(c.key)}
                          >
                            <GuideIcon id={'s-' + c.key} />
                            <span>{c.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
            {roll.length > 0 && (
              <div className="mw-row mw-drop-actions">
                <button
                  type="button"
                  className="mw-primary"
                  onClick={() => onAskPrompt(dropComparePrompt(lang, L(hero), checkedNames))}
                >
                  <Icon name="ask" size={15} />{L(C.askDrops)}
                </button>
                <button type="button" className="mw-text" onClick={() => setRoll([])}>{L(C.clearDrops)}</button>
              </div>
            )}
          </div>
        </details>
      </section>

      {/* 2. Real N5 Endgame Items, Shard/Scepter, Early Buys & Antique Recipes */}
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

        {noLifesteal && <p className="mw-pool-alert" role="note">{L(C.noLifesteal)}</p>}
        {noSatanicOnly && (
          <p className="mw-pool-alert" role="note">
            {L(C.noSatanic)} {pc.pool_lifesteal.map((x) => x.name).join(' · ')}
          </p>
        )}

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
                <button
                  type="button"
                  className="mw-mini-ask"
                  aria-label={`${L(C.askItem)}: ${it.name}`}
                  onClick={() => onAskPrompt(itemPrompt(lang, L(hero), it.name, it.pick_pct, it.win_pct, it.sockets))}
                >
                  {L(C.askItem)}
                </button>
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
              <div>
                <h4>{L(C.itemAugHead)}</h4>
                <p className="mw-note">{L(C.itemAugRule)}</p>
              </div>
              <div className="mw-item-aug-actions">
                <button
                  type="button"
                  className="mw-mini-ask"
                  onClick={() => onAskPrompt(itemAugmentPrompt(
                    lang,
                    L(hero),
                    summary.high_socket_items.slice(0, 4).map((x) => `${x.name}(${x.sockets}${L(C.socketsUnit)})`),
                  ))}
                >
                  {L(C.askItemAug)}
                </button>
                <button type="button" className="mw-text mw-inline-link" onClick={() => onView('points', 'inrun')}>
                  {L(C.socketToolsLink)}
                </button>
              </div>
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
                  {aug.placement && <p className="mw-item-aug-tip">{aug.placement}</p>}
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

      {/* 4. Verified N5 Clear Replays + Compact Footer */}
      <ClearPath hero={hero} roll={roll} />

      <footer className="mw-desk-footer">
        <div className="mw-desk-foot-actions">
          <button type="button" className="mw-secondary" onClick={() => onView('points', 'bosses')}>
            <Icon name="points" size={15} />{L(C.openHub)}
          </button>
          <button type="button" className="mw-text" onClick={() => onView('updates')}>
            <Icon name="updates" size={15} />{L(C.openUpdates)}
          </button>
          <button type="button" className="mw-text" onClick={copyLink}>
            <Icon name="share" size={15} />{L(copied ? T.copied : T.share)}
          </button>
        </div>
        <div className="mw-desk-foot-links">
          <span>{L(C.codexFoot)}</span>
          <SourceLink href={sources.codex}>{L(C.codexName)}</SourceLink>
          <SourceLink href={sources.stats}>Midway Stats</SourceLink>
          <SourceLink href={sources.pool}>{L(T.sources)}</SourceLink>
        </div>
      </footer>
    </div>
  );
}
