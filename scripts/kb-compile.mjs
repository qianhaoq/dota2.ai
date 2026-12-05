/**
 * Offline deterministic compiler for the 2-Layer Structured Dota 2 Knowledge Base (`lib/data/kb/data/`).
 *
 * Zero network calls: compiles solely from committed repository snapshots:
 *   - `lib/data/wiki/data/{meta,mechanisms,tables,hero-notes,item-notes,formulas}.json`
 *   - `lib/data/constants/patches/index.json` + latest & historical patch snapshots (`7.40`–`7.42a`)
 *   - `lib/data/constants/{heroes,abilities,items}.json`
 *   - `lib/data/reference/data/{patch-notes,abilities,observed-effects,bracket-items,matchups-rank,names}.json`
 *   - `data/calibration.v1.json`
 *
 * Outputs 6 clean JSON files in `lib/data/kb/data/`:
 *   1. `meta.json`
 *   2. `rules-and-formulas.json`        (Layer 1 — patch-verified rules & formulas + conflict detector)
 *   3. `heroes-mechanics.json`          (Layer 1 — 127 heroes unified Valve + Wiki + talents + cross-index)
 *   4. `items-and-counters.json`        (Layer 1 — active + historical items + threat->counter archetypes)
 *   5. `units-neutral-summons.json`     (Layer 1 — key neutral creeps & hero summons abilities)
 *   6. `macro-economy-benchmarks.json`  (Layer 2 — calibration + STRATZ bracket timings + empirical economy)
 *
 * Usage:
 *   node scripts/kb-compile.mjs           # compile and write lib/data/kb/data/*.json
 *   node scripts/kb-compile.mjs --check   # exit non-zero if committed KB is stale or has untranscribed images
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ABILITY_EN_FALLBACK,
  ABILITY_KEY_ALIASES,
  classifyAbilityFlags,
} from '../lib/data/wiki/query.js';
import {
  findUntranscribedFormulaImages,
  loadHistoricalPatchItems,
} from '../lib/data/wiki/sync.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const DEFAULT_OUT_DIR = join(REPO_ROOT, 'lib/data/kb/data');

const KB_SCHEMA = 'dota2.ai/kb@1';
const ATTR_NAME = { str: 'strength', agi: 'agility', int: 'intelligence', all: 'universal' };
const DMG_WORD = { P: 'physical', M: 'magical', U: 'pure' };

/** Engine-invariant wiki articles audited unchanged for the current major release. */
export const TIMELESS_VERIFIED_MECHANISMS = new Set([
  '护甲',
  '伤害结算流程',
  '伤害类型',
  '伤害标记',
  '伤害格挡',
  '伤害护盾',
  '伤害无效化',
  '状态抗性',
  '减速抗性',
  '驱散',
  '强驱散',
  '弱驱散',
  '减益免疫',
  '破坏',
  '技能抵挡',
  '技能反弹',
  '技能共享',
  '技能窃取',
  '幻象',
  '克隆体',
  '缠绕',
  '束缚',
  '眩晕',
  '沉默',
  '锁闭',
  '缴械',
  '妖术',
  '恐惧',
  '嘲讽',
  '虚无',
  '无敌',
  '隐藏',
  '隐身',
  '真实视域',
  '躲避',
  '持续施法',
  '仇恨',
  '反补',
  '攻击速度',
  '移动速度',
  '施法动作',
  '攻击动作',
  '攻击特效',
  '攻击分裂',
  '即时攻击',
  '闪避',
  '命中',
  '光环',
  '时点',
  '金钱',
  '经验',
  '肉山',
  '神符',
  '视野',
  '日夜',
  '物品威力',
  '力量',
  '敏捷',
  '智力',
]);

function readJson(absPath, fallback = null) {
  if (!existsSync(absPath)) return fallback;
  return JSON.parse(readFileSync(absPath, 'utf8'));
}

function writeAtomic(filePath, content) {
  const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    writeFileSync(tmpPath, content, 'utf8');
    renameSync(tmpPath, filePath);
  } catch (err) {
    try { unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * Scan raw wiki `mechanisms.json` for known pre-7.42 contradictions so stale wiki text
 * never leaks into Layer 1 rules and every override is explicitly logged in `meta.json`.
 */
export function detectWikiConflicts(mechanisms = {}, targetPatch = '7.42a') {
  const conflicts = [];
  const check = (mechName, regex, staleClaim, overrideValue, ruleId) => {
    const m = mechanisms[mechName];
    if (!m || typeof m.body !== 'string') return;
    if (regex.test(m.body)) {
      conflicts.push({
        mechanism: mechName,
        updated: m.updated ?? null,
        stale_claim: staleClaim,
        override_value: overrideValue,
        rule_id: ruleId,
        target_patch: targetPatch,
      });
    }
  };

  for (const [name, m] of Object.entries(mechanisms)) {
    const body = String(m?.body ?? '');
    if (/每[一]?点力量增加\s*22\s*点?(?:最大)?生命/.test(body)) {
      conflicts.push({
        mechanism: name,
        updated: m.updated ?? null,
        stale_claim: '22 HP per Strength (pre-7.42)',
        override_value: '20 HP per Strength (7.42a Valve-verified)',
        rule_id: 'attributes_and_ehp',
        target_patch: targetPatch,
      });
    }
    if (/(?:全才|任意属性)[^。\n]{0,30}0\.7\s*点?攻击力|以及\s*0\.7\s*点?攻击力/.test(body)) {
      conflicts.push({
        mechanism: name,
        updated: m.updated ?? null,
        stale_claim: '0.7 attack damage per attribute for Universal heroes (pre-7.42)',
        override_value: '0.45 attack damage per attribute for Universal heroes (7.42a Valve-verified)',
        rule_id: 'attributes_and_ehp',
        target_patch: targetPatch,
      });
    }
    if (/每(?:拥有)?[1一]?点智力[^。\n]{0,20}0\.1%\s*(?:基础)?魔法抗性/.test(body)) {
      conflicts.push({
        mechanism: name,
        updated: m.updated ?? null,
        stale_claim: '0.1% base magic resistance per Intelligence (pre-7.42)',
        override_value: '0.125% base magic resistance per Intelligence (7.42a Valve-verified)',
        rule_id: 'attributes_and_ehp',
        target_patch: targetPatch,
      });
    }
  }

  check(
    '痛苦魔方',
    /会在游戏\s*20\s*分钟时刷新/,
    'Tormentor spawns at 20:00 with 3000 barrier and 175g (pre-7.42)',
    'Tormentor spawns at 15:00 in 7.42+ with 4000 base barrier, 15%–30% reflect, 125+50/death gold, and drops Greater Horn of Battle',
    'map_timings_and_vision',
  );

  return conflicts;
}

/** Extract the 20 item abilities affected by Item Potency in 7.42a from `formulas.json`. */
function extractPotencyItems(formulas) {
  const imgs = Object.values(formulas?.images ?? {});
  const hit = imgs.find((e) => e?.mechanism === '物品威力' && /受物品威力影响的物品技能/.test(e?.title ?? ''));
  if (!hit?.text) return [];
  const items = [];
  for (const line of String(hit.text).split('\n')) {
    const m = line.match(/^\s*(\d+)\.\s*(.+)$/);
    // Require sequential 1..N list numbering so patch header lines like "7.42a（...全库扫描...）" are never parsed as items.
    if (m && Number(m[1]) === items.length + 1) items.push(m[2].trim());
  }
  return items;
}

/** Extract assist gold formula verbatim from `formulas.json`. */
function extractAssistGoldFormula(formulas) {
  const imgs = Object.values(formulas?.images ?? {});
  const hit = imgs.find((e) => e?.mechanism === '金钱' && /助攻金钱/.test(e?.title ?? ''));
  return hit?.text?.trim()
    || 'AssistGold = floor(round(15 + (50 + victimNW * 0.037) / assistCount) * (victimTeamNW / killerTeamNW))';
}

function compileRulesAndFormulas({ targetPatch, formulas }) {
  const potencyItems = extractPotencyItems(formulas);
  const assistFormula = extractAssistGoldFormula(formulas);

  const rules = [
    // --- Domain 1: attributes_and_ehp ---
    {
      id: 'attributes_scaling',
      domain: 'attributes_and_ehp',
      verified_patch: targetPatch,
      freshness: 'fresh',
      formula: 'BaseHP = 200; +20 HP & +0.1 HP regen / STR; +1 AS & +1/6 armor / AGI; +12 Mana, +0.05 Mana regen & +0.125% Base MR / INT; +1 dmg / primary attr (STR/AGI/INT); +0.45 dmg / any attr (Universal)',
      constants: [200, 20, 0.1, 1, 6, 0.167, 12, 0.05, 0.45],
      percentages: [0.125, 25],
      durations: [],
      map_clocks: [],
      en: 'In 7.42a, every hero starts with 200 base HP and 25% base magic resistance. Strength grants 20 HP and 0.1 HP regen per point; Agility grants 1 attack speed and 1/6 armor (0.167) per point; Intelligence grants 12 mana, 0.05 mana regen, and 0.125% base magic resistance per point. Universal heroes gain 0.45 attack damage per point of any attribute.',
      zh: '7.42a 版本中，英雄基础生命值为 200，固有魔抗为 25%。每点力量提供 20 点生命值与 0.1 生命恢复；每点敏捷提供 1 攻速与 1/6 点护甲；每点智力提供 12 点魔法、0.05 魔法恢复与 0.125% 基础魔抗；全才英雄每点任意属性提供 0.45 点攻击力。',
      ru: 'В патче 7.42a базовое здоровье героев — 200, базовое сопротивление магии — 25%. Сила даёт 20 HP и 0.1 регена; Ловкость — 1 скорости атаки и 1/6 брони; Интеллект — 12 маны, 0.05 регена и 0.125% сопротивления магии; универсальные герои получают 0.45 урона за единицу любого атрибута.',
      es: 'En 7.42a, cada héroe empieza con 200 de vida base y 25% de resistencia mágica base. Fuerza otorga 20 de vida y 0.1 de regeneración por punto; Agilidad otorga 1 de velocidad de ataque y 1/6 de armadura (0.167); Inteligencia otorga 12 de maná, 0.05 de regeneración y 0.125% de resistencia mágica base. Los héroes universales obtienen 0.45 de daño de ataque por cada punto de cualquier atributo.',
      source: 'Valve 7.42/7.42a patch notes & wiki 力量/敏捷/智力 (overriding stale 2024 全才/魔法抗性 articles)',
    },
    {
      id: 'armor_and_physical_ehp',
      domain: 'attributes_and_ehp',
      verified_patch: targetPatch,
      freshness: 'timeless_verified',
      formula: 'PhysicalResist = (0.06 * Armor) / (1 + 0.06 * |Armor|); Positive Armor grants +6% physical EHP per point',
      constants: [0.06, 6],
      percentages: [6],
      durations: [],
      map_clocks: [],
      en: 'Physical resistance equals 0.06 * Armor / (1 + 0.06 * |Armor|). Each positive point of armor adds 6% of base HP as physical effective HP (EHP) linearly, while armor reduction hurts most near 0 armor.',
      zh: '物理抗性公式为 0.06 × 护甲 / (1 + 0.06 × |护甲|)。每增加 1 点正护甲线性提升 6% 基础血量的物理等效生命值（EHP），而减甲在目标护甲接近 0 时收益最高。',
      ru: 'Физическое сопротивление = 0.06 × Броня / (1 + 0.06 × |Броня|). Каждая единица положительной брони линейно добавляет 6% физического EHP.',
      es: 'La resistencia física es 0.06 × Armadura / (1 + 0.06 × |Armadura|). Cada punto de armadura positiva suma linealmente un 6% de vida efectiva física (EHP), mientras que la reducción de armadura impacta más cerca de 0.',
      source: 'wiki 护甲 & formulas.json',
    },
    {
      id: 'magic_resistance_stacking',
      domain: 'attributes_and_ehp',
      verified_patch: targetPatch,
      freshness: 'fresh',
      formula: 'TotalMR = 1 - (1 - BaseMR) * (1 - Ethereal_min) * Π(1 - BonusMR_i); BaseMR = 25% + 0.125% * INT',
      constants: [1, 25, 0.125],
      percentages: [25, 0.125],
      durations: [],
      map_clocks: [],
      en: 'Magic resistance stacks multiplicatively: TotalMR = 1 - Π(1 - r_i). Heroes have 25% inherent magic resistance plus 0.125% per Intelligence in 7.42a.',
      zh: '魔法抗性按乘法叠加：总魔抗 = 1 - Π(1 - r_i)。7.42a 英雄固有魔抗 25%，每点智力额外提供 0.125% 基础魔抗。',
      ru: 'Сопротивление магии складывается мультипликативно: 1 - Π(1 - r_i). Базовое значение — 25% плюс 0.125% за единицу интеллекта в 7.42a.',
      es: 'La resistencia mágica se acumula de forma multiplicativa: 1 - Π(1 - r_i). Los héroes tienen 25% de resistencia mágica base más 0.125% por punto de Inteligencia en 7.42a.',
      source: 'Valve 7.42 patch notes & wiki 魔法抗性/智力',
    },
    {
      id: 'status_and_slow_resistance',
      domain: 'attributes_and_ehp',
      verified_patch: targetPatch,
      freshness: 'timeless_verified',
      formula: 'TotalSR = 1 - Π(1 - SR_i); DebuffDuration = BaseDuration * (1 + DebuffAmp) * (1 - TotalSR); EffectiveSlow = BaseSlow * (1 - TotalSlowResist)',
      constants: [1],
      percentages: [],
      durations: [],
      map_clocks: [],
      en: 'Both Status Resistance and Slow Resistance stack multiplicatively: 1 - Π(1 - r_i). Status Resistance scales debuff durations (excluding auras and some fixed-duration controls) by (1 - TotalSR); Slow Resistance reduces movement slow strength by (1 - TotalSlowResist).',
      zh: '状态抗性与减速抗性均按乘法叠加 1 - Π(1 - r_i)。状态抗性缩短负面状态持续时间（光环与部分特例除外），减速抗性按比例削减移速减缓幅度。',
      ru: 'Сопротивление эффектам и замедлению складываются мультипликативно: 1 - Π(1 - r_i).',
      es: 'Tanto la resistencia de estado como la resistencia a ralentización se acumulan de forma multiplicativa: 1 - Π(1 - r_i).',
      source: 'wiki 状态抗性 & 减速抗性 & formulas.json',
    },
    {
      id: 'damage_resolution_order',
      domain: 'attributes_and_ehp',
      verified_patch: targetPatch,
      freshness: 'timeless_verified',
      formula: '8-step order: 1.Source/SpellAmp -> 2.PreArmorBlock(ManaShield) -> 3.FlatDamageBlock(Vanguard/Crimson) -> 4.Negation -> 5.Armor/MagicResist -> 6.DamageBarriers(Pipe/Aphotic) -> 7.IncomingReduction/PostReductionAvoid -> 8.FinalHP/LethalCheck',
      constants: [8],
      percentages: [],
      durations: [],
      map_clocks: [],
      en: 'Dota 2 resolves damage in 8 ordered steps: (1) outgoing/spell amp, (2) pre-armor unavoidable block (Medusa Mana Shield absorbs damage BEFORE armor and magic resistance), (3) flat physical damage block (Crimson/Vanguard before armor), (4) damage negation, (5) armor or magic resistance, (6) damage barriers (Pipe/Aphotic Shield absorb post-resistance damage), (7) incoming damage manipulation & post-reduction avoidance (Dispersion/Bristleback/Borrowed Time), (8) final HP change & lethal prevention (False Promise/Shallow Grave).',
      zh: '伤害按 8 步顺序结算：1.来源增伤/技能增强 → 2.首端伤害格挡（美杜莎魔法盾在护甲与魔抗减伤之前先吸收伤害）→ 3.定值伤害格挡（先锋盾/赤红甲在护甲前生效）→ 4.伤害无效化 → 5.护甲/魔抗减伤 → 6.伤害护盾（烟斗/无光之盾吸收减伤后伤害）→ 7.承受方减伤与尾端伤害无效化（折射/刚毛后背/回光返照）→ 8.最终扣血与致死判定（薄葬/虚妄之诺）。',
      ru: 'Урон рассчитывается в 8 шагов: 1.усиление источника → 2.блок до брони (Mana Shield Медузы срабатывает ДО брони и магрезиста) → 3.плоский блок (Vanguard/Crimson до брони) → 4.обнуление → 5.броня/магрезист → 6.барьеры (Pipe/Aphotic) → 7.снижение входящего урона и пост-редукция (Dispersion/Borrowed Time) → 8.итоговое изменение HP.',
      es: 'El daño se resuelve en 8 pasos: 1. amplificación del emisor → 2. bloqueo previo a armadura (Mana Shield de Medusa absorbe ANTES de armadura y resistencia mágica) → 3. bloqueo físico plano (Vanguard/Crimson antes de armadura) → 4. negación → 5. armadura/resistencia mágica → 6. barreras de daño (Pipe/Aphotic Shield) → 7. reducción entrante y evasión posterior (Dispersion/Borrowed Time) → 8. cambio final de HP y prevención letal.',
      source: 'wiki 伤害结算流程 & tables.json #244',
    },

    // --- Domain 2: economy_and_bounty ---
    {
      id: 'buyback_and_death_gold',
      domain: 'economy_and_bounty',
      verified_patch: targetPatch,
      freshness: 'timeless_verified',
      formula: 'BuybackCost = 200 + floor(NetWorth / 13); BuybackCD = 480s; NextRespawnPenalty = +25s; DeathUnreliableLoss = NetWorth / 40',
      constants: [200, 13, 40, 25],
      percentages: [],
      durations: [480, 25],
      map_clocks: [],
      en: 'Buyback costs 200 + floor(NetWorth / 13), has a 480s (8-minute) cooldown, adds 25s to the next death timer, and spends reliable gold first. Dying loses NetWorth / 40 of unreliable gold only (reliable gold is never lost on death).',
      zh: '买活费用 = 200 + floor(财产总和 / 13)，冷却时间 480 秒（8 分钟），并使下次复活时间增加 25 秒，优先消耗可靠金钱。阵亡仅损失 财产总和 / 40 的不可靠金钱（可靠金钱不因阵亡损失）。',
      ru: 'Стоимость выкупа = 200 + floor(NetWorth / 13), перезарядка 480с (8 мин), штраф +25с к следующему возрождению. При смерти теряется только ненадёжное золото: NetWorth / 40.',
      es: 'El costo de buyback es 200 + floor(NetWorth / 13), con 480s (8 min) de enfriamiento y +25s a la siguiente reaparición. Al morir solo se pierde oro no fiable: NetWorth / 40.',
      source: 'wiki 金钱',
    },
    {
      id: 'assist_gold_and_bounties',
      domain: 'economy_and_bounty',
      verified_patch: targetPatch,
      freshness: 'fresh',
      formula: assistFormula,
      constants: [15, 50, 0.037, 90, 50, 100, 75, 125, 150, 175],
      percentages: [30, 15],
      durations: [450],
      map_clocks: [],
      en: 'Assist gold scales with victim net worth (0.037 factor) and team net worth ratio, split across assisting heroes. Passive income is 90 reliable gold/min and 50 XP/min (7.42). Neutral stackers receive a 30% bonus of base camp bounty when allies clear the stack (stacked camp base gold is reduced by 15%); neutral bounties gain +1 gold every 450s. Tower team bounties in 7.42: T1 75g (+100 LH), T2 100g (+125 LH), T3 150 LH, T4 150g (+175 LH).',
      zh: '助攻金钱与被击杀者财产总和（0.037 系数）及双方团队经济比成正比并按助攻人数均摊。被动收入为每分钟 90 可靠金钱与 50 经验（7.42）。拉野叠堆的队友清野时，堆叠者获得原始赏金 30% 奖励（叠堆野怪自身金额降 15%）；中立生物每 450 秒赏金 +1。7.42 防御塔团队赏金：一塔 75（补刀 100）、二塔 100（补刀 125）、三塔补刀 150、四塔 150（补刀 175）。',
      ru: 'Золото за ассист масштабируется от ценности жертвы (коэффициент 0.037) и соотношения ценности команд. Пассивный доход — 90 золота/мин и 50 опыта/мин (7.42). За стак союзнику начисляется 30% бонуса.',
      es: 'El oro de asistencia escala con el valor neto de la víctima (factor 0.037) y la relación de valor neto entre equipos. El ingreso pasivo es 90 oro/min y 50 XP/min (7.42). Quien acumula un campamento recibe 30% de bonificación cuando un aliado lo limpia.',
      source: 'wiki 金钱, formulas.json & Valve 7.42 patch notes',
    },
    {
      id: 'creep_waves_and_siege',
      domain: 'economy_and_bounty',
      verified_patch: targetPatch,
      freshness: 'fresh',
      formula: 'Wave every 30s; Siege every 5:00 (0:00-29:59, 1 siege), every 2:30 (30:00-59:59, 1 siege; 60:00+, 2 siege); Flagbearer every wave at 30:00+; +1 Ranged creep at 35:00',
      constants: [30, 5, 2.5, 1, 2],
      percentages: [],
      durations: [30, 150, 300],
      map_clocks: ['0:00', '5:00', '10:00', '15:00', '20:00', '25:00', '30:00', '35:00', '60:00'],
      en: 'Lane creep waves spawn every 30s. Siege creeps spawn every 5:00 from 0:00–29:59 (1 per wave), then every 2:30 from 30:00–59:59 (1 per wave) and 2 per wave from 60:00+ in 7.42. Flagbearer creeps spawn every wave starting at 30:00, and an extra Ranged creep joins at 35:00.',
      zh: '兵线每 30 秒刷新一波。7.42 攻城车规律：0:00–29:59 每 5 分钟 1 辆，30:00–59:59 每 2.5 分钟 1 辆，60:00 起每 2.5 分钟 2 辆；30:00 起每波自带旗手兵，35:00 增加 1 名远程兵。',
      ru: 'Волны крипов выходят каждые 30с. Осадные крипы в 7.42: раз в 5 мин до 30:00, затем раз в 2.5 мин; знаменосец в каждой волне с 30:00; дополнительный маг с 35:00.',
      es: 'Las oleadas de creeps aparecen cada 30s. Creeps de asedio en 7.42: cada 5 min hasta 30:00 y luego cada 2.5 min (2 por oleada desde 60:00); abanderado en cada oleada desde 30:00; creep a distancia extra desde 35:00.',
      source: 'Valve 7.42 patch notes',
    },

    // --- Domain 3: map_timings_and_vision ---
    {
      id: 'runes_lotus_and_wisdom',
      domain: 'map_timings_and_vision',
      verified_patch: targetPatch,
      freshness: 'timeless_verified',
      formula: 'Bounty: 0:00 & every 3:00; Water: 2:00 & 4:00; Lotus: every 3:00; Power Rune: 6:00 & every 2:00; Wisdom Shrine: 7:00 & every 7:00',
      constants: [40, 36, 9, 150],
      percentages: [],
      durations: [120, 180, 420, 90],
      map_clocks: ['0:00', '2:00', '3:00', '4:00', '6:00', '7:00', '8:00', '9:00', '10:00', '12:00', '14:00', '21:00'],
      en: 'Bounty runes spawn at 0:00 and every 3:00 (40g in 0–5m, then 36 + 9 per 5m). Water runes spawn at 2:00 and 4:00. Healing Lotuses spawn every 3:00 (3:00, 6:00, ...). Power runes spawn at 6:00 and every 2:00 (bottled runes expire after 90s). Wisdom Shrines activate at 7:00 and every 7:00 (7:00, 14:00, 21:00, ...).',
      zh: '赏金神符 0:00 及之后每 3 分钟刷新（0–5 分钟固定 40 金，之后每 5 分钟增加 9 金）；圣水神符 2:00 与 4:00 刷新；疗伤莲花每 3 分钟刷新；强化神符 6:00 起每 2 分钟刷新（魔瓶最长存 90 秒）；智慧神龛 7:00 起每 7 分钟激活（7:00、14:00、21:00）。',
      ru: 'Руны богатства: 0:00 и каждые 3 мин; воды: 2:00 и 4:00; лотос: каждые 3 мин; руны усиления: с 6:00 каждые 2 мин; святыня мудрости: с 7:00 каждые 7 мин.',
      es: 'Runas de recompensa: 0:00 y cada 3 min; agua: 2:00 y 4:00; loto: cada 3 min; runas de poder: desde 6:00 cada 2 min; santuario de sabiduría: desde 7:00 cada 7 min.',
      source: 'wiki 神符 & 金钱',
    },
    {
      id: 'shard_tormentor_and_roshan',
      domain: 'map_timings_and_vision',
      verified_patch: targetPatch,
      freshness: 'fresh',
      formula: 'Shard: 15:00 (1400g); Tormentor: 15:00 in 7.42+ (was 20:00 pre-7.42), 10m (600s) respawn, 4000 base barrier, 15%+5%/death reflect (max 30%), 125+50/death gold, Greater Horn always, Shard from 2nd death; Roshan: base respawn max(5, 8 - (deaths - 1)) min (+0-3m window: 8-11m after 1st kill down to 5-8m at 4th+), 300s Aegis, 200-290 LH + 125 team gold',
      constants: [1400, 4000, 125, 50, 200, 290, 8, 11, 5, 1, 10, 2],
      percentages: [15, 5, 30],
      durations: [600, 480, 660, 300],
      map_clocks: ['15:00', '25:00'],
      en: 'Aghanim\'s Shard unlocks at 15:00 (1400g). In 7.42+, Tormentor first spawns at 15:00 (reduced from 20:00 pre-7.42), respawns every 10 min (600s), starts with a 4000 barrier and 15% + 5%/death damage reflect (up to 30%), awards 125 + 50/death gold per player, always drops Greater Horn of Battle, and starts dropping Aghanim\'s Shard from the 2nd Tormentor death onward (1st kill does not drop a Shard). In 7.42+, Roshan\'s base respawn timer starts at 8 min (8–11 min / 480–660s window) and decreases by 1 min each time Roshan is defeated, down to a minimum base respawn of 5 min (5–8 min / 300–480s window). Aegis lasts 300s (5 min), and killing Roshan gives 200–290 killer gold + 125 team gold.',
      zh: '阿哈利姆魔晶 15:00 解锁购买（1400 金）。7.42 起痛苦魔方首次刷新提前至 15:00（7.42 前为 20:00），击杀后 10 分钟（600 秒）重生，初始护盾 4000、反弹 15%+5%×阵亡次数（最高 30%）、全队每人 125+50×阵亡次数金钱；每次必定掉落大战斗号角，阿哈利姆魔晶仅从第 2 次击杀起掉落（首杀不掉魔晶）。7.42 起肉山基础复活时间从 8 分钟起步（首杀 8–11 分钟 / 480–660 秒），每次被击杀后基础复活时间减少 1 分钟、最低 5 分钟（最低 5–8 分钟 / 300–480 秒）；不朽之守护持续 300 秒（5 分钟），7.42 团队赏金每人 125 金（击杀者 200–290 金）。',
      ru: 'Aghanim\'s Shard доступен с 15:00 (1400 золота). Терзатель в 7.42+ появляется в 15:00 (ранее 20:00), респавн 10 мин (600с), барьер 4000, отражение 15%–30%; всегда роняет Greater Horn of Battle, а Shard — только начиная со 2-й смерти. В 7.42+ базовый таймер возрождения Рошана (с 8 мин, окно 8–11 мин) сокращается на 1 мин после каждой смерти вплоть до минимума 5 мин (окно 5–8 мин); Аегис длится 300с.',
      es: 'Aghanim\'s Shard se desbloquea a las 15:00 (1400 oro). En 7.42+, Tormentor aparece a las 15:00 (antes 20:00), reaparece cada 10 min (600s), tiene barrera de 4000 y reflejo de 15%–30%; siempre suelta Greater Horn of Battle y suelta Aghanim\'s Shard solo a partir de la 2.ª muerte. En 7.42+, el tiempo base de reaparición de Roshan empieza en 8 min (ventana 8–11 min) y baja 1 min por muerte hasta un mínimo de 5 min (ventana 5–8 min); Aegis dura 300s.',
      source: 'Valve 7.42 patch notes & wiki 肉山/痛苦魔方',
    },
    {
      id: 'vision_smoke_blink_glyph',
      domain: 'map_timings_and_vision',
      verified_patch: targetPatch,
      freshness: 'fresh',
      formula: 'Observer: 1600 vision / 360s (deward 100 + floor(sec/15)g); Sentry: 1050 true sight / 420s; Smoke: 1025 break / 45s; Blink: 1200 range / 3s damage mute; Glyph: 2 charges / 360s replenish / 7s CD (7.42; 300s pre-7.42)',
      constants: [1600, 1050, 1025, 1200, 100, 15, 2],
      percentages: [],
      durations: [360, 420, 45, 3, 7, 300],
      map_clocks: [],
      en: 'Observer Wards grant 1600 vision for 360s (6 min) and yield 100 + floor(gameSec/15) gold when dewarded. Sentry Wards provide 1050 True Sight for 420s (7 min). Smoke of Deceit breaks at 1025 hero/tower range and lasts 45s. Blink Dagger jumps up to 1200 units and has a 3s damage mute. In 7.42, Glyph of Fortification holds 2 charges with a 360s (6 min) replenish time and 7s cooldown between uses (pre-7.42: 300s cooldown with tower resets).',
      zh: '侦察守卫（假眼）提供 1600 视野、持续 360 秒（反眼赏金 100 + floor(秒/15)）；岗哨守卫（真眼）提供 1050 真实视域、持续 420 秒；诡计之雾破雾半径 1025、持续 45 秒；闪烁匕首最远 1200 码、受英雄伤害禁用 3 秒；7.42 防御符文改为 2 层充能、360 秒充能时间、使用间隔 7 秒（7.42 前为 300 秒冷却）。',
      ru: 'Observer Ward: обзор 1600, 360с; Sentry Ward: 1050 истинного зрения, 420с; Smoke of Deceit: радиус раскрытия 1025, 45с; Blink Dagger: дальность 1200, 3с блокировки от урона; Glyph (7.42): 2 заряда, восстановление 360с, кд 7с.',
      es: 'Observer Ward: 1600 de visión, 360s; Sentry Ward: 1050 de visión verdadera, 420s; Smoke of Deceit: radio de ruptura 1025, 45s; Blink Dagger: alcance 1200, 3s de bloqueo al recibir daño; Glyph (7.42): 2 cargas, recarga 360s, enfriamiento 7s.',
      source: 'Valve 7.42 patch notes & wiki 视野/金钱 & 7.42a.json',
    },

    // --- Domain 4: item_potency_and_illusions ---
    {
      id: 'item_potency_and_illusions',
      domain: 'item_potency_and_illusions',
      verified_patch: targetPatch,
      freshness: 'fresh',
      formula: 'EffectiveItemValue = BaseValue * TotalItemPotency; Hero default = 100%; Manta illusion = 35%; Illusion Rune = 40%; Generic illusion = 20%; Shadow Prism = 100%; Evolved = +20%; Swashbuckle = 60%',
      constants: [20, 100, 35, 40, 60],
      percentages: [100, 35, 40, 20, 60],
      durations: [],
      map_clocks: [],
      affected_item_abilities_count: potencyItems.length || 20,
      affected_item_abilities: potencyItems,
      en: `Introduced in 7.42/7.42a: Item Potency scales ${potencyItems.length || 20} on-hit item abilities (e.g. Skadi, Desolator, Diffusal/Disperser, Mage Slayer, Maelstrom/Mjollnir, Basher/Abyssal, MKB, Silver Edge, Parasma). Default hero attacks have 100% potency; generic illusions inherit 20%, Manta Style illusions 35%, Illusion Rune 40%, Shadow Prism 100%, Evolved neutral enchantment +20%, and Pangolier Swashbuckle 60%.`,
      zh: `7.42/7.42a 新增「物品威力」机制，影响 ${potencyItems.length || 20} 个攻击特效类物品技能（如冰眼、黯灭、散失/散魂剑、法师克星、电锤/大雷锤、碎颅锤/大晕锤、金箍棒、白银之锋、圣斧等）。英雄普攻默认 100% 威力；普通幻象继承 20%、分身斧幻象 35%、幻象神符 40%、影墟棱晶 100%、进化附魔 +20%、甲壳刺击 60%。`,
      ru: `В 7.42/7.42a добавлена сила предметов (Item Potency), влияющая на ${potencyItems.length || 20} способностей предметов: герой 100%, обычные иллюзии 20%, Manta Style 35%, руна иллюзий 40%, Evolved +20%.`,
      es: `Introducido en 7.42/7.42a: Item Potency escala ${potencyItems.length || 20} habilidades de objetos al golpear: héroe 100%, ilusiones normales 20%, Manta Style 35%, runa de ilusiones 40%, Evolved +20%.`,
      source: 'Valve 7.42 patch notes & wiki 物品威力 & formulas.json',
    },
  ];

  return {
    schema: KB_SCHEMA,
    target_patch: targetPatch,
    domains: ['attributes_and_ehp', 'economy_and_bounty', 'map_timings_and_vision', 'item_potency_and_illusions'],
    rules,
  };
}

function extractHeroTalents(abilities = []) {
  const talents = [];
  const seen = new Set();
  const push = (level, side, abilityKey, summary) => {
    const clean = String(summary ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
    if (!clean) return;
    const dedupe = `${level}:${side}:${abilityKey}:${clean.slice(0, 40)}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    talents.push({ level, side, ability: abilityKey, summary: clean });
  };
  const TAG_RE = /(10|15|20|25)级([左右])天赋(?:升级)?/;
  for (const a of abilities) {
    for (const e of a?.effects ?? []) {
      for (const t of e?.tags ?? []) {
        const m = TAG_RE.exec(t);
        if (m) {
          push(Number(m[1]), m[2] === '左' ? 'left' : 'right', a.key, `${e.name || a.zh || a.key}: ${(e.tags ?? []).join(', ')}`);
        }
      }
    }
    for (const mech of a?.mechanisms ?? []) {
      const text = String(mech?.text ?? '');
      const m = TAG_RE.exec(text);
      if (m) {
        push(Number(m[1]), m[2] === '左' ? 'left' : 'right', a.key, text);
      }
    }
    for (const note of a?.notes ?? []) {
      const m = TAG_RE.exec(String(note));
      if (m) {
        push(Number(m[1]), m[2] === '左' ? 'left' : 'right', a.key, note);
      }
    }
  }
  talents.sort((a, b) => a.level - b.level || a.side.localeCompare(b.side) || a.ability.localeCompare(b.ability));
  return talents;
}

function compileHeroesMechanics({ targetPatch, heroNotes, constHeroes, constAbilities, refAbilities, latestPatch }) {
  const heroConstBySlug = new Map();
  for (const h of Object.values(constHeroes ?? {})) {
    const slug = String(h?.name ?? '').replace(/^npc_dota_hero_/, '');
    if (slug) heroConstBySlug.set(slug, h);
  }
  const refAbByKey = new Map();
  for (const list of Object.values(refAbilities?.heroes ?? {})) {
    for (const a of Array.isArray(list) ? list : []) {
      if (a?.id) refAbByKey.set(a.id, a);
    }
  }
  const patchAbByKey = latestPatch?.abilities ?? {};

  const heroes = {};
  const abilityToHero = {};
  let totalAbilities = 0;

  for (const [slug, h] of Object.entries(heroNotes ?? {})) {
    const hc = heroConstBySlug.get(slug) ?? null;
    const abilitiesOut = [];

    for (const a of h?.abilities ?? []) {
      if (!a?.key) continue;
      totalAbilities += 1;
      const flags = classifyAbilityFlags(a);
      const aliasKey = ABILITY_KEY_ALIASES[a.key] ?? null;
      const cAb = constAbilities?.[a.key] ?? (aliasKey ? constAbilities?.[aliasKey] : null) ?? null;
      const rAb = refAbByKey.get(a.key) ?? (aliasKey ? refAbByKey.get(aliasKey) : null) ?? null;
      const pAb = patchAbByKey[a.key] ?? (aliasKey ? patchAbByKey[aliasKey] : null) ?? null;

      const en = a.en || ABILITY_EN_FALLBACK[a.key] || rAb?.en || cAb?.dname || a.key;
      const behavior = cAb?.behavior
        ? (Array.isArray(cAb.behavior) ? cAb.behavior : [cAb.behavior])
        : (Array.isArray(pAb?.behavior) ? pAb.behavior : []);
      const isOrbOrPassive = behavior.some((b) => /Passive|Attack Modifier/i.test(String(b)))
        || (a.detail_tags ?? []).some((t) => t === '被动' || t === '主动攻击特效' || t === '攻击特效');
      const isChanneled = behavior.some((b) => /\bChanneled\b/i.test(String(b)));
      const controlTypes = flags.controlTypes ?? [];
      const saveDefenseTypes = flags.saveDefenseTypes ?? [];
      const isControl = controlTypes.length > 0;

      const qualVal = (base, flag) => (typeof flag === 'string' ? `${base}:${flag}` : base);
      let breakInteraction = null;
      if (flags.breakImmune) breakInteraction = qualVal('immune', flags.breakImmune);
      else if (flags.partiallyBreakable) breakInteraction = qualVal('partial', flags.partiallyBreakable);
      else if (flags.breakable) breakInteraction = qualVal('disabled', flags.breakable);

      let dispelApplied = null;
      if (flags.appliesStrongDispel === true) dispelApplied = 'strong';
      else if (flags.appliesBkbDispel === true) dispelApplied = 'bkb';
      else if (flags.appliesBasicDispel === true) dispelApplied = 'basic';
      else if (flags.appliesStrongDispel) dispelApplied = qualVal('strong', flags.appliesStrongDispel);
      else if (flags.appliesBkbDispel) dispelApplied = qualVal('bkb', flags.appliesBkbDispel);
      else if (flags.appliesBasicDispel) dispelApplied = qualVal('basic', flags.appliesBasicDispel);

      let dispelledBy = null;
      if (flags.dispelTiers.length === 1) dispelledBy = flags.dispelTiers[0];
      else if (flags.dispelTiers.length > 1) dispelledBy = `mixed(${flags.dispelTiers.join(',')})`;

      let linkens = null;
      if (flags.linkensPrimaryOnly) linkens = 'primary_only';
      else if (flags.linkensBlocked) linkens = 'blocked';
      else if (flags.linkensNotBlocked) linkens = 'not_blocked';

      let lotus = null;
      if (flags.lotusPrimaryOnly) lotus = 'primary_only';
      else if (flags.lotusReflected) lotus = 'reflected';
      else if (flags.lotusNotReflected) lotus = 'not_reflected';

      let illusionInherits = null;
      if (flags.illusionPartial) illusionInherits = 'partial';
      else if (flags.illusionInherits) illusionInherits = 'inherits';
      else if (flags.illusionNoInherit) illusionInherits = 'no_inherit';

      const dmgType = DMG_WORD[pAb?.dmg ?? rAb?.dmg]
        ?? (typeof cAb?.dmg_type === 'string' ? cAb.dmg_type.toLowerCase() : null);

      const edgeCases = [];
      for (const m of (a.mechanisms ?? []).slice(0, 2)) {
        if (m?.text) edgeCases.push(m.text.slice(0, 140));
      }
      for (const n of (a.notes ?? []).slice(0, 2)) {
        if (edgeCases.length >= 3) break;
        if (typeof n === 'string' && n.trim()) edgeCases.push(n.trim().slice(0, 140));
      }

      const entry = {
        key: a.key,
        ...(aliasKey ? { aliases: [aliasKey] } : {}),
        en,
        zh: a.zh || a.key,
        ...(a.innate ? { innate: true } : {}),
        ...(a.granted_by ? { granted_by: a.granted_by } : {}),
        ...(dmgType ? { dmg_type: dmgType } : {}),
        ...(flags.piercesBkb ? { pierces_bkb: flags.piercesBkb } : {}),
        ...(flags.castableOnBkb ? { castable_on_bkb: flags.castableOnBkb } : {}),
        ...(dispelApplied ? { dispel_applied: dispelApplied } : {}),
        ...(dispelledBy ? { dispelled_by: dispelledBy } : {}),
        ...(breakInteraction ? { break_interaction: breakInteraction } : {}),
        ...(flags.appliesBreak ? { applies_break: flags.appliesBreak } : {}),
        ...(flags.rootBlocksCast ? { blocked_by_root: true } : {}),
        ...(flags.castableWhileStunned ? { castable_while_stunned: flags.castableWhileStunned } : {}),
        ...(linkens ? { linkens } : {}),
        ...(lotus ? { lotus } : {}),
        ...(illusionInherits ? { illusion_inherits: illusionInherits } : {}),
        ...(isOrbOrPassive ? { is_orb_or_passive: true } : {}),
        ...(isChanneled ? { is_channeled: true } : {}),
        ...(isControl ? { is_control: true, control_types: controlTypes } : {}),
        ...(saveDefenseTypes.length ? { save_defense_types: saveDefenseTypes } : {}),
        ...(flags.ignoresStatusResistance ? { ignores_status_resistance: flags.ignoresStatusResistance } : {}),
        ...(edgeCases.length ? { edge_cases: edgeCases } : {}),
      };
      abilitiesOut.push(entry);

      abilityToHero[a.key] = { hero: slug, ability_key: a.key };
      if (aliasKey && !abilityToHero[aliasKey]) {
        abilityToHero[aliasKey] = { hero: slug, ability_key: a.key };
      }
    }

    const talents = extractHeroTalents(h?.abilities ?? []);
    heroes[slug] = {
      id: h.id,
      slug,
      en: h.en || hc?.localized_name || slug,
      zh: h.zh || slug,
      attr: h.attr || (hc?.primary_attr ? ATTR_NAME[hc.primary_attr] : null),
      attack_type: typeof hc?.attack_type === 'string' ? hc.attack_type.toLowerCase() : null,
      attack_range: Number.isFinite(hc?.attack_range) ? hc.attack_range : null,
      roles: Array.isArray(hc?.roles) ? hc.roles : [],
      abilities: abilitiesOut,
      ...(talents.length ? { talents } : {}),
    };
  }

  return {
    schema: KB_SCHEMA,
    target_patch: targetPatch,
    heroes_count: Object.keys(heroes).length,
    abilities_count: totalAbilities,
    heroes,
    ability_to_hero: abilityToHero,
  };
}

/** Concise, CJK-free tactical interaction facts verified against 7.42a Valve & Wiki data. */
const ITEM_ACTIVE_MECHANICS = Object.freeze({
  blink: '1200 range instant blink; taking player/Roshan damage mutes Blink for 3s (not refreshable); blocked while rooted or leashed.',
  overwhelming_blink: '1200 range blink with 800 AoE magic damage + slow on landing; 3s player/Roshan damage mute; blocked by root/leash.',
  swift_blink: '1200 range blink granting phased move speed + Agility on landing; 3s player/Roshan damage mute; blocked by root/leash.',
  arcane_blink: '1400 range blink restoring HP/mana on landing; 3s player/Roshan damage mute; blocked by root/leash.',
  nullifier: 'Continuous basic dispel on enemy over 4s (strips Ghost/Glimmer/Eul buffs) and reduces ally-applied forced movement (Force Staff) by 60%.',
  aeon_disk: 'Auto-triggers below 70% HP from player damage: applies strong dispel + 75% status resistance + 2.5s of 0 incoming and 0 outgoing damage.',
  sphere: 'Passively blocks one enemy single-target spell every 14s (can transfer to an ally); does not block AoE or ground-targeted spells.',
  lotus_orb: 'Basic dispel on cast (self/ally) + reflects single-target spells for 5s, but shielded unit still suffers original spell effect; undispellable stacks remain.',
  cyclone: 'Dual-mode 2.5s invulnerable cyclone + basic dispel (enemy or self, not allies): on enemy, strips dispellable buffs (e.g. Overpower/Ghost Shroud) & stalls burst/ult (blocked by Debuff Immunity/Linken\'s); on self, dispels silences/roots/slows, dodges burst & helps wait out Blink\'s 3s damage mute.',
  wind_waker: 'Dual-mode 2.5s invulnerable cyclone + basic dispel (self, ally, or enemy): on enemy, strips buffs & stalls burst/ult (blocked by Debuff Immunity/Linken\'s); on self/ally, dispels silences/roots & saves (self moves at 300 speed).',
  black_king_bar: 'Applies basic dispel on cast, grants Debuff Immunity + 60% magic resistance + pure/reflected damage immunity; still affected by BKB-piercing disables.',
  silver_edge: 'Invisibility + bonus damage attack that applies Break for 5s, disabling breakable passives.',
  blade_mail: '5.5s active returns 85% of incoming spell damage (10 + 100% of attacks with passive) to attacker; Debuff Immunity (BKB) grants immunity to reflected damage.',
  glimmer_cape: 'Target ally or self: 0.5s fade invisibility + 375 magic damage barrier for 5s; castable while channeling; dispelled by Nullifier/Eul\'s.',
  pipe: '1200 AoE team 425 magic damage barrier for 8s + 8% magic resistance aura.',
  crimson_guard: '1200 AoE team/building flat physical attack damage block for 7s (blocks attacks only, not physical spells).',
  manta: '0.1s invulnerable split + basic dispel on self; spawns 2 illusions (35% item potency) and resets enemy targeting.',
  guardian_greaves: 'AoE heal/mana restore + self-only basic dispel (does not dispel allies).',
  satanic: 'Applies self basic dispel on cast and boosts lifesteal to 175% during Unholy Rage.',
  disperser: 'Basic dispel on self + target (ally gains move speed + 40% slow resist; enemy slowed); passive mana burn.',
  diffusal_blade: 'Passive 40 mana burn per hit + 4s targeted slow.',
  force_staff: 'Pushes any unit 600 units forward without interrupting actions; usable after hero damage; no dispel; fails inside Chronosphere/Black Hole/Duel.',
  hurricane_pike: 'Pushes self/ally 600 units, or pushes self & enemy 425 units apart with 5 unlimited-range attacks.',
  harpoon: 'Pulls caster and enemy target together (melee pulled to melee range; gap closer, not a defensive disengage).',
  heavens_halberd: 'Single-target Disarm preventing attacks (strong-dispellable only; blocked by Debuff Immunity/Linken\'s, reflected by Lotus).',
  skypiercer: '3s single-target Disarm + evasion + 125% disarm cooldown acceleration within 500 range of enemy heroes.',
  ghost: '4s ethereal (physical immunity) on self: cannot attack, takes 30% extra magic damage (risky vs magic burst); canceled by Debuff Immunity; basic-dispellable.',
  ethereal_blade: '4s ethereal form (physical immunity, extra magic damage) castable on ally/self to save vs physical or on enemy to disarm + nuke; basic-dispellable.',
  orchid: 'Targeted 5s Silence + 30% end-of-duration magic damage amplification; basic-dispellable.',
  bloodthorn: 'Targeted 5s Silence + 60% end-of-duration magic damage amp + bonus magic damage on hits (50 hero / 20 creep) + True Strike ONLY for the caster and units they control against the silenced target; basic-dispellable.',
  sheepstick: 'Instant 2.8s Hex (silences, mutes, disarms, 140 MS) and destroys illusions; requires strong dispel to remove.',
  abyssal_blade: 'Active 1.6s stun that pierces Debuff Immunity (BKB-piercing catch/interrupt).',
  rod_of_atos: 'Targeted Root (blocks Blink and mobility spells); basic-dispellable.',
  gungir: 'AoE Root (blocks Blink and mobility spells); basic-dispellable.',
  spirit_vessel: 'Enemy target: 8s current-HP drain + 70% health restoration reduction; basic-dispellable.',
  skadi: 'Attacks apply 3s move slow (-20% melee / -40% ranged), -25% attack speed reduction, and 50% health restoration reduction (pierces Debuff Immunity; undispellable).',
  shivas_guard: '1200 AoE -40 attack speed aura + 840 radius Arctic Blast (225 magic damage + 30% slow; no heal reduction in 7.42a).',
  monkey_king_bar: 'Passive 80% Pierce (True Strike + 70 bonus magic damage on heroes, 30 on illusions) to cut through evasion.',
  mage_slayer: 'Attacks apply 3s debuff reducing enemy outgoing spell damage by 40%.',
});

function deriveItemDispelTier(key, pItem, wikiItem) {
  if (key === 'nullifier') return 'continuous';
  if (key === 'aeon_disk') return 'strong';
  const patchText = (pItem?.abilities ?? [])
    .map((a) => `${a?.title ?? ''} ${a?.description ?? ''}`)
    .join(' ');
  if (/strong\s+dispel/i.test(patchText)) return 'strong';
  for (const ab of wikiItem?.abilities ?? []) {
    const f = classifyAbilityFlags(ab);
    if (f.appliesStrongDispel === true) return 'strong';
  }
  const KNOWN_BASIC_DISPEL = new Set([
    'manta', 'lotus_orb', 'guardian_greaves', 'black_king_bar', 'satanic',
    'cyclone', 'wind_waker', 'disperser', 'flicker', 'minotaur_horn', 'book_of_shadows',
  ]);
  if (KNOWN_BASIC_DISPEL.has(key) || /basic\s+dispel|dispels?\s+(?:the\s+)?target/i.test(patchText)) return 'basic';
  for (const ab of wikiItem?.abilities ?? []) {
    const f = classifyAbilityFlags(ab);
    if (f.appliesBasicDispel === true || f.appliesBkbDispel === true) return 'basic';
  }
  return null;
}

function deriveItemCapabilityTags(key, pItem, cItem, wikiItem, observed) {
  const tags = new Set();
  const patchAbilityText = (pItem?.abilities ?? [])
    .map((a) => `${a?.title ?? ''} ${a?.description ?? ''}`)
    .join(' ');
  const textParts = [
    patchAbilityText,
    wikiItem?.desc ?? '',
    ...(wikiItem?.notes ?? []),
    ...(wikiItem?.abilities ?? []).map((a) => `${a?.zh ?? ''} ${a?.desc ?? ''}`),
  ];
  const text = textParts.join(' ');
  const attrib = Array.isArray(pItem?.attrib) ? pItem.attrib : [];
  const hasStat = (k) => attrib.some((a) => a?.key === k && Number(a?.value) > 0);
  const teamsRaw = cItem?.target_team;
  const teams = (Array.isArray(teamsRaw) ? teamsRaw : [teamsRaw]).filter(Boolean);
  const behRaw = cItem?.behavior;
  const beh = (Array.isArray(behRaw) ? behRaw : [behRaw]).filter(Boolean);

  // Dispel capabilities (match active dispel application, never passive "可被驱散"/"不可驱散" notes)
  const hasDispelText = /applies?\s+(?:a\s+)?(?:basic|strong)\s+dispel|dispels?\s+(?:the\s+)?(?:target|allies|yourself|enemies|debuffs|buffs)|(?:施加|提供)(?:基础|弱|强)?驱散/i.test(text);
  const wikiAbilities = wikiItem?.abilities ?? [];
  let wikiDispelApplied = false;
  let wikiAppliesBreak = false;
  let wikiPiercesBkb = false;
  for (const ab of wikiAbilities) {
    const f = classifyAbilityFlags(ab);
    if (f.appliesBasicDispel || f.appliesStrongDispel || f.appliesBkbDispel) wikiDispelApplied = true;
    if (f.appliesBreak) wikiAppliesBreak = true;
    if (f.piercesBkb) wikiPiercesBkb = true;
  }
  const KNOWN_SELF_DISPEL = new Set(['manta', 'lotus_orb', 'guardian_greaves', 'black_king_bar', 'satanic', 'aeon_disk', 'cyclone', 'wind_waker', 'disperser', 'flicker', 'minotaur_horn']);
  const KNOWN_ALLY_DISPEL = new Set(['lotus_orb', 'wind_waker', 'disperser']);
  const KNOWN_ENEMY_DISPEL = new Set(['nullifier', 'cyclone', 'wind_waker', 'disperser']);
  if (hasDispelText || wikiDispelApplied || KNOWN_SELF_DISPEL.has(key) || KNOWN_ENEMY_DISPEL.has(key)) {
    if (KNOWN_ENEMY_DISPEL.has(key) || ((teams.includes('Enemy') || teams.includes('Both')) && /dispels?\s+(?:the\s+)?target|enemy\s+units/i.test(text))) {
      tags.add('dispel_enemy');
    }
    if (KNOWN_SELF_DISPEL.has(key) || (hasDispelText && (beh.includes('No Target') || teams.includes('Friendly')))) {
      tags.add('dispel_self');
    }
    if (KNOWN_ALLY_DISPEL.has(key) || (hasDispelText && teams.includes('Friendly'))) {
      tags.add('dispel_ally');
    }
  }

  if (wikiAppliesBreak || /applies?\s+break|disables?\s+(?:their\s+)?passive/i.test(text) || key === 'silver_edge') tags.add('applies_break');
  if (key === 'heavens_halberd' || key === 'skypiercer' || key === 'book_of_shadows' || (key !== 'ghost' && /prevents?\s+(?:a\s+|the\s+)?target\s+from\s+attacking|disarms?\s+(?:the\s+)?(?:enemy|target)/i.test(text))) tags.add('disarm');
  if (/ethereal|immune\s+to\s+physical\s+damage/i.test(text) || key === 'ghost' || key === 'ethereal_blade' || key === 'crellas_crozier') tags.add('ethereal');
  if (hasStat('cyclone_duration') || key === 'cyclone' || key === 'wind_waker') {
    tags.add('cyclone');
    tags.add('save_invulnerable');
  }
  if ((hasStat('push_length') && !/pulls?\s+.*closer/i.test(text)) || key === 'force_staff' || key === 'hurricane_pike') tags.add('force_reposition');
  if (['blink', 'overwhelming_blink', 'swift_blink', 'arcane_blink'].includes(key)) {
    tags.add('blink_initiation');
    tags.add('gap_closer');
  }
  if (['force_staff', 'hurricane_pike', 'harpoon', 'invis_sword', 'silver_edge', 'disperser'].includes(key)) {
    tags.add('gap_closer');
  }
  if (key === 'blade_mail' || attrib.some((a) => /reflection/.test(a?.key ?? '') && Number(a?.value) > 0)) {
    tags.add('damage_return');
  }
  if (key === 'black_king_bar' || /debuff\s+immunity\s+to\s+(?:yourself|you)/i.test(text)) tags.add('debuff_immune');
  if (key === 'sphere' || /blocks?\s+most\s+targeted\s+spells/i.test(text)) tags.add('spell_block');
  if (key === 'lotus_orb' || /re-casts?\s+most\s+targeted\s+spells/i.test(text)) tags.add('spell_reflect');
  if (key === 'outworld_staff' || /\bmak(?:es?|ing)\s+(?:the\s+)?(?:caster|target|them)\s+(?:completely\s+)?invulnerable\b/i.test(patchAbilityText)) {
    tags.add('save_invulnerable');
  }
  if (key === 'aeon_disk' || /combo\s+breaker/i.test(patchAbilityText)) tags.add('save_combo_breaker');
  if (key === 'glimmer_cape') tags.add('invis_save');
  if (hasStat('restoration_reduction') || hasStat('restoration_reduction_enemy') || hasStat('heal_reduction') || /reduces?\s+(?:hp\s+|health\s+)?(?:restoration|regeneration|healing|lifesteal)|生命回复降低/i.test(patchAbilityText) || ['spirit_vessel', 'skadi', 'orb_of_corrosion'].includes(key)) {
    tags.add('anti_heal');
  }
  if (hasStat('bonus_evasion') || hasStat('evasion')) tags.add('evasion');
  if (hasStat('status_resistance')) tags.add('status_resistance');
  if (attrib.some((a) => /(?:negative_armor|corruption_armor)/.test(a?.key ?? '') && Number(a?.value) < 0)) {
    tags.add('armor_reduction');
  }
  if (attrib.some((a) => (/attack_slow/.test(a?.key ?? '') && Number(a?.value) !== 0) || (/aura_attack_speed|attack_speed/.test(a?.key ?? '') && Number(a?.value) < 0))) {
    tags.add('attack_speed_slow');
  }
  if (['diffusal_blade', 'disperser'].includes(key) || hasStat('damage_per_burn')) tags.add('mana_burn');
  if (key !== 'revenants_brooch' && (/true\s+strike|cannot\s+miss|克敌机先/i.test(patchAbilityText) || ['monkey_king_bar', 'bloodthorn'].includes(key))) {
    tags.add('true_strike');
  }
  if (['ward_sentry', 'dust', 'gem', 'necronomicon_3'].includes(key) || /(?:grants?|provides?)\s+true\s+sight/i.test(text)) tags.add('detection');
  if (/magic(?:al)?\s+damage\s+barrier/i.test(text) || ['pipe', 'glimmer_cape'].includes(key)) tags.add('barrier_magic');
  if (['pipe', 'glimmer_cape', 'mage_slayer', 'eternal_shroud', 'consecrated_wraps'].includes(key) || hasStat('magic_resistance_aura') || /magic(?:al)?\s+damage\s+barrier/i.test(patchAbilityText)) {
    tags.add('magic_resist_aura_or_shield');
  }
  if (/physical\s+damage\s+barrier/i.test(text) || ['crimson_guard', 'pavise', 'solar_crest'].includes(key)) tags.add('barrier_phys');
  if ((wikiPiercesBkb || /pierces?\s+debuff\s+immunity/i.test(text)) && (['abyssal_blade', 'basher', 'nullifier'].includes(key) || /stun|root|bash/i.test(text))) {
    tags.add('catch_pierces_bkb');
  }
  if (['rod_of_atos', 'gungir'].includes(key) || /roots?\s+(?:the\s+)?target/i.test(text)) tags.add('root');
  if (['orchid', 'bloodthorn'].includes(key) || /silences?\s+(?:the\s+|a\s+)?target/i.test(text)) tags.add('silence');
  if (['sheepstick'].includes(key) || hasStat('sheep_duration')) tags.add('hex');
  if (['mjollnir', 'bfury', 'radiance', 'shivas_guard', 'maelstrom'].includes(key)) tags.add('aoe_clear');

  // Cross-check observed target states from archived replays
  const obsMods = observed?.sources?.[`item:${key}`]?.modifiers;
  if (obsMods) {
    for (const m of Object.values(obsMods)) {
      const ts = m?.target_state;
      if (!ts || (ts.samples ?? 0) < 8) continue;
      if ((ts.disarmed ?? 0) / ts.samples >= 0.9 && key !== 'ghost' && key !== 'crellas_crozier') tags.add('disarm');
      if ((ts.invulnerable ?? 0) / ts.samples >= 0.9) tags.add('save_invulnerable');
    }
  }

  return [...tags].sort();
}

function compileItemsAndCounters({ targetPatch, wikiPatch = null, constPatch = null, itemNotes, latestPatch, constItems, refNames, observed, patchesDir, heroesMechanics }) {
  const historicalMap = loadHistoricalPatchItems({ patchesDir });
  const latestItems = latestPatch?.items ?? {};
  const wikiMatchesTarget = Boolean(wikiPatch && targetPatch && wikiPatch === targetPatch);
  const constMatchesTarget = Boolean(constPatch && targetPatch && constPatch === targetPatch);
  const items = {};
  let activeCount = 0;
  let historicalCount = 0;

  // 1. Active 7.42a items (union of wiki item-notes + latestPatch items)
  const activeKeys = new Set([
    ...Object.keys(itemNotes ?? {}),
    ...Object.keys(latestItems).filter((k) => !k.startsWith('recipe_') && k !== 'miniboss_minion_summoner'),
  ]);
  for (const key of [...activeKeys].sort()) {
    const w = itemNotes?.[key] ?? null;
    const p = latestItems[key] ?? null;
    const c = constItems?.[key] ?? null;
    const rn = refNames?.items?.[key] ?? null;
    if (!w && !p) continue;
    const cost = Number.isFinite(p?.cost) ? p.cost : (Number.isFinite(w?.cost) ? w.cost : null);
    const caps = deriveItemCapabilityTags(key, p, c, w, observed);
    const dispelTier = deriveItemDispelTier(key, p, w);
    const activeMechanics = ITEM_ACTIVE_MECHANICS[key] ?? null;
    const parsedWikiCd = wikiMatchesTarget && w?.cooldown != null && /^\d+(?:\.\d+)?$/.test(String(w.cooldown).trim()) ? Number(w.cooldown) : null;
    const parsedWikiMc = wikiMatchesTarget && w?.mana_cost != null && /^\d+(?:\.\d+)?$/.test(String(w.mana_cost).trim()) ? Number(w.mana_cost) : null;
    const itemCd = Number.isFinite(p?.cd) && p.cd > 0
      ? p.cd
      : Number.isFinite(parsedWikiCd) && parsedWikiCd > 0
        ? parsedWikiCd
        : (constMatchesTarget && typeof c?.cd === 'number' && Number.isFinite(c.cd) && c.cd > 0 ? c.cd : null);
    const itemMc = Number.isFinite(p?.mc) && p.mc > 0
      ? p.mc
      : Number.isFinite(parsedWikiMc) && parsedWikiMc > 0
        ? parsedWikiMc
        : (constMatchesTarget && typeof c?.mc === 'number' && Number.isFinite(c.mc) && c.mc > 0 ? c.mc : null);
    // Treat an explicit `components` property (including `null` for reworked/neutral items like Revenant's Brooch)
    // in the current patch snapshot as authoritative rather than reviving stale wiki shop recipes.
    const rawComponents = p && Object.prototype.hasOwnProperty.call(p, 'components')
      ? (Array.isArray(p.components) ? p.components : [])
      : (w?.components ?? []);
    const components = rawComponents.filter((x) => typeof x === 'string' && x.trim().length > 0);
    const patchRecipe = latestItems[`recipe_${key}`] ?? null;
    const recipeCost = p
      ? ((cost ?? 0) > 0 && components.length > 0 && Number.isFinite(patchRecipe?.cost) && patchRecipe.cost > 0 ? patchRecipe.cost : null)
      : (Number.isFinite(w?.recipe_cost) && w.recipe_cost > 0 ? w.recipe_cost : null);
    items[key] = {
      key,
      en: w?.en || rn?.en || c?.dname || key,
      zh: w?.zh || rn?.zh || key,
      ...(cost != null ? { cost } : {}),
      ...(recipeCost != null ? { recipe_cost: recipeCost } : {}),
      ...(itemCd != null ? { cd: itemCd } : {}),
      ...(itemMc != null ? { mc: itemMc } : {}),
      ...(w?.cate?.length ? { cate: w.cate } : {}),
      ...(components.length ? { components } : {}),
      ...(typeof w?.tempest_clonable === 'boolean' ? { tempest_clonable: w.tempest_clonable } : {}),
      ...(w?.disassemble ? { disassemble: w.disassemble === '可随时拆分' ? 'always' : 'never' } : {}),
      ...(dispelTier ? { dispel_tier: dispelTier } : {}),
      ...(caps.length ? { capabilities: caps } : {}),
      ...(activeMechanics ? { active_mechanics: activeMechanics } : {}),
      ...(w?.removed_in_patch ? { removed_in_patch: w.removed_in_patch } : {}),
    };
    if (w?.removed_in_patch) historicalCount += 1;
    else activeCount += 1;
  }

  // 2. Historical 7.40–7.41 items removed before targetPatch
  const patchesIndex = readJson(join(patchesDir, 'index.json'), { releases: [] });
  const snapCache = new Map();
  const loadSnap = (name) => {
    if (snapCache.has(name)) return snapCache.get(name);
    const rel = (patchesIndex.releases ?? []).find((r) => r.name === name);
    const data = rel?.data ? readJson(join(patchesDir, rel.data), null) : null;
    snapCache.set(name, data);
    return data;
  };
  for (const [key, info] of historicalMap.entries()) {
    if (items[key]) continue;
    const lastSnap = loadSnap(info.last_seen);
    const p = lastSnap?.items?.[key] ?? null;
    const c = constItems?.[key] ?? null;
    const rn = refNames?.items?.[key] ?? null;
    const caps = deriveItemCapabilityTags(key, p, c, null, observed);
    const histComponents = (Array.isArray(p?.components) ? p.components : [])
      .filter((x) => typeof x === 'string' && x.trim().length > 0);
    items[key] = {
      key,
      en: rn?.en || c?.dname || key.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase()),
      zh: rn?.zh || key,
      ...(Number.isFinite(p?.cost) ? { cost: p.cost } : {}),
      ...(histComponents.length ? { components: histComponents } : {}),
      ...(caps.length ? { capabilities: caps } : {}),
      first_seen_patch: info.first_seen,
      last_seen_patch: info.last_seen,
      removed_in_patch: info.removed_in_patch,
    };
    historicalCount += 1;
  }

  // Dynamically derive root-blocked & channeled-BKB-piercing hero lists from heroesMechanics,
  // and tighten `break_vulnerable_passive` to real core survival/DPS breakable passives
  // (excluding break-immune cores like Medusa Mana Shield and minor support/caster innates).
  const CORE_BREAK_VULNERABLE_CANDIDATES = [
    'abaddon', 'antimage', 'axe', 'bloodseeker', 'bristleback', 'broodmother',
    'chaos_knight', 'dragon_knight', 'earthshaker', 'enchantress', 'faceless_void',
    'huskar', 'juggernaut', 'legion_commander', 'life_stealer', 'mars', 'meepo',
    'muerta', 'necrolyte', 'phantom_assassin', 'phantom_lancer', 'razor',
    'shredder', 'skeleton_king', 'slardar', 'slark', 'sniper', 'spectre',
    'spirit_breaker', 'tidehunter', 'troll_warlord', 'ursa', 'viper', 'visage', 'weaver',
  ];
  const breakVulnerableHeroes = CORE_BREAK_VULNERABLE_CANDIDATES.filter((slug) => {
    const abs = heroesMechanics?.heroes?.[slug]?.abilities ?? [];
    return abs.some((a) =>
      (a.break_interaction === 'disabled' && !a.innate)
      || (slug === 'shredder' && a.key === 'shredder_reactive_armor' && a.break_interaction === 'partial'),
    );
  }).sort();
  const rootDependentHeroes = [];
  const bkbPiercingChannelHeroes = [];
  for (const [slug, h] of Object.entries(heroesMechanics?.heroes ?? {})) {
    const abs = h?.abilities ?? [];
    if (abs.some((a) => a.blocked_by_root === true && !a.granted_by)) {
      rootDependentHeroes.push(slug);
    }
    if (abs.some((a) =>
      a.pierces_bkb === true
      && a.is_channeled === true
      && a.is_control === true
      && !(a.save_defense_types ?? []).includes('hidden'),
    )) {
      bkbPiercingChannelHeroes.push(slug);
    }
  }

  const pickItemsWithTags = (wantedTags, limit = 8) =>
    Object.values(items)
      .filter((it) => !it.removed_in_patch && it.cost >= 75 && (it.capabilities ?? []).some((t) => wantedTags.includes(t)))
      .sort((a, b) => (a.cost ?? 99999) - (b.cost ?? 99999))
      .slice(0, limit)
      .map((it) => it.key);

  // Validate static BKB-piercing lockdown/channel entries against compiled ability mechanics
  // so heroes without any verified pierces_bkb=true ability cannot enter bkb_alone_insufficient.
  const hasBkbPiercingAbility = (slug) =>
    (heroesMechanics?.heroes?.[slug]?.abilities ?? []).some((a) => a.pierces_bkb === true);
  const staticBkbPiercingLockdownHeroes = [
    'enigma',
    'bane',
    'pudge',
    'beastmaster',
    'batrider',
    'magnataur',
    'legion_commander',
    'faceless_void',
    'winter_wyvern',
    'witch_doctor',
    'warlock',
  ].filter(hasBkbPiercingAbility);

  const threatCounterArchetypes = [
    {
      id: 'undispellable_attack_stacker',
      heroes: ['ursa', 'slark', 'monkey_king', 'troll_warlord', 'huskar'],
      counter_tags: ['disarm', 'ethereal', 'cyclone', 'force_reposition'],
      recommended_items: pickItemsWithTags(['disarm', 'ethereal', 'cyclone', 'force_reposition'], 8),
      anti_patterns: ['armor_alone_insufficient'],
      en: 'Consecutive attack stackers (e.g. Ursa Fury Swipes, Slark Essence Shift, MK Jingu) ramp damage exponentially on uninterrupted hits; deny attack uptime with Disarm, Ethereal, Cyclone, or Force Staff rather than relying on raw armor alone.',
      zh: '无法驱散的普攻叠层核心（如熊战士怒意狂击、斯拉克能量转移、大圣如意棒法）靠持续近身普攻叠伤；单堆护甲收益有限，优先用缴械、虚无、吹风或推推打断输出窗口。',
    },
    {
      id: 'break_vulnerable_passive',
      heroes: breakVulnerableHeroes,
      counter_tags: ['applies_break'],
      recommended_items: pickItemsWithTags(['applies_break'], 6),
      anti_patterns: [],
      en: 'Heroes whose core survivability or DPS depends on breakable passives (e.g. Bristleback, Dispersion, Kraken Shell, Coup de Grace/Immaterial, Berserker\'s Blood, Borrowed Time auto-trigger); apply Break (Silver Edge or hero Break) to shut down mitigation or procs.',
      zh: '核心坦度或输出依赖可被破坏的关键被动（如刚毛后背、折射、海妖外壳、恩赐解脱/魅影无形、狂战士之血、回光返照自动触发）；白银之锋等破坏手段可直接关闭其减伤或爆发触发。',
    },
    {
      id: 'root_dependent_catch',
      heroes: [...new Set(['antimage', 'storm_spirit', 'ember_spirit', 'void_spirit', 'queenofpain', 'puck', 'weaver', 'faceless_void', 'slark', 'shredder', 'spirit_breaker', 'morphling', ...rootDependentHeroes])].sort(),
      counter_tags: ['root', 'silence', 'hex', 'catch_pierces_bkb'],
      recommended_items: pickItemsWithTags(['root', 'silence', 'hex', 'catch_pierces_bkb'], 8),
      anti_patterns: ['slow_alone_insufficient'],
      en: 'High-mobility heroes whose escape spells are blocked by Root/Leash/Silence; pair Root (Atos/Gleipnir), Silence (Orchid/Bloodthorn), or instant Hex/Abyssal rather than slows alone.',
      zh: '高机动位移核心（位移技能受缠绕/沉默限制）；仅靠减速难以留人，优先阿托斯/缚灵索、紫苑/血棘、羊刀或大晕锤先手留人。',
    },
    {
      id: 'illusion_army',
      heroes: ['phantom_lancer', 'naga_siren', 'terrorblade', 'chaos_knight', 'meepo', 'shadow_demon'],
      counter_tags: ['aoe_clear', 'barrier_phys'],
      recommended_items: pickItemsWithTags(['aoe_clear', 'barrier_phys'], 8),
      anti_patterns: ['single_target_only_insufficient'],
      en: 'Illusion/clone swarm cores overwhelm single-target damage; answer with AoE wave/illusion clear (Mjollnir, Battle Fury, Radiance, Shiva\'s) and Crimson Guard physical damage block.',
      zh: '幻象/多单位核心克制纯单体输出；优先电锤/大雷锤、狂战斧、辉耀、冰甲清幻象，配合赤红甲物理格挡压低群体普攻伤害。',
    },
    {
      id: 'high_regen_tank',
      heroes: ['huskar', 'necrolyte', 'alchemist', 'morphling', 'bristleback', 'shredder', 'abaddon', 'leshrac', 'bloodseeker', 'pudge', 'life_stealer', 'death_prophet', 'pugna', 'wisp', 'oracle', 'dazzle', 'chen', 'troll_warlord'],
      counter_tags: ['anti_heal', 'applies_break'],
      recommended_items: pickItemsWithTags(['anti_heal', 'applies_break'], 8),
      anti_patterns: ['unreduced_sustained_brawl'],
      en: 'High sustain/healing/lifesteal heroes outlast prolonged brawls; reduce restoration with Spirit Vessel, Eye of Skadi, or Orb of Corrosion.',
      zh: '高回复/治疗/吸血核心擅长拉锯战；优先大骨灰、冰眼或腐蚀之珠压低生命回复效率。',
    },
    {
      id: 'channel_ult_piercing_bkb',
      heroes: [...new Set([...staticBkbPiercingLockdownHeroes, ...bkbPiercingChannelHeroes])].sort(),
      counter_tags: ['catch_pierces_bkb', 'spell_block', 'spell_reflect', 'save_combo_breaker', 'save_invulnerable', 'force_reposition'],
      recommended_items: pickItemsWithTags(['spell_block', 'spell_reflect', 'save_combo_breaker', 'save_invulnerable', 'force_reposition', 'catch_pierces_bkb'], 8),
      anti_patterns: ['bkb_alone_insufficient'],
      en: 'BKB-piercing lockdowns or channeled ultimates ignore Debuff Immunity; counter with Linken\'s Sphere, Lotus Orb, Aeon Disk, Wind Waker, Force Staff, or BKB-piercing interrupts (Abyssal).',
      zh: '无视减益免疫的强控或持续施法大招可穿透黑皇杖；单靠 BKB 无法防住，需配合林肯、莲花、永恒之盘、大吹风、推推或无视魔免打断。',
    },
    {
      id: 'invis_initiator',
      heroes: ['riki', 'bounty_hunter', 'nyx_assassin', 'clinkz', 'weaver', 'templar_assassin', 'sand_king', 'mirana', 'treant', 'invoker'],
      counter_tags: ['detection', 'force_reposition', 'invis_save', 'save_combo_breaker', 'save_invulnerable'],
      recommended_items: pickItemsWithTags(['detection', 'force_reposition', 'invis_save', 'save_combo_breaker', 'save_invulnerable'], 8),
      anti_patterns: ['skipping_true_sight'],
      en: 'Invisibility-based initiators punish uncontested flanks; carry Dust/Sentries/Gem and defensive saves (Force Staff, Glimmer Cape, Aeon Disk, Eul\'s).',
      zh: '隐身先手/切入英雄专抓落单与后排；必须常备显影之尘/真眼/宝石，并配合推推、微光披风、永恒之盘或吹风反制。',
    },
    {
      id: 'magic_burst',
      heroes: ['zuus', 'skywrath_mage', 'lina', 'lion', 'leshrac', 'tinker', 'invoker', 'nyx_assassin', 'pugna', 'queenofpain', 'puck', 'venomancer', 'sand_king', 'necrolyte', 'ancient_apparition', 'dark_willow', 'earthshaker', 'lich', 'jakiro', 'phoenix', 'muerta', 'primal_beast', 'storm_spirit', 'ember_spirit', 'void_spirit'],
      counter_tags: ['barrier_magic', 'invis_save', 'debuff_immune', 'save_combo_breaker'],
      recommended_items: pickItemsWithTags(['barrier_magic', 'invis_save', 'debuff_immune', 'save_combo_breaker'], 6),
      anti_patterns: ['skipping_magic_mitigation'],
      en: 'Heavy magical burst or combo nukers punish low magic-resistance targets; counter with Glimmer Cape (invisibility + magic barrier), Pipe of Insight, Black King Bar, or Aeon Disk (Combo Breaker).',
      zh: '高爆发法术或一套秒人核心克制低魔抗目标；优先微光披风（隐身+魔法护盾）、洞察烟斗、黑皇杖或永恒之盘（强断连招）化解爆发。',
    },
    {
      id: 'dispellable_save_or_buff',
      heroes: ['necrolyte', 'ursa', 'windrunner', 'pugna', 'omniknight', 'monkey_king', 'ember_spirit', 'dark_seer', 'oracle', 'abaddon'],
      counter_tags: ['dispel_enemy'],
      recommended_items: pickItemsWithTags(['dispel_enemy'], 6),
      anti_patterns: [],
      en: 'Heroes relying on basic-dispellable defensive or steroid buffs (Ghost Shroud, Overpower, Windrun, Flame Guard, Aphotic Shield); Nullifier, Eul\'s, or Disperser strips their timing window.',
      zh: '高度依赖可被弱驱散护盾/虚无/加速 Buff 的英雄（如幽魂护罩、超强力量、风行、烈火罩、无光之盾）；否决坠饰、吹风或散魂剑可直接驱散其关键强势期。',
    },
    {
      id: 'evasion_core',
      heroes: ['phantom_assassin', 'windrunner', 'brewmaster', 'arc_warden', 'hoodwink', 'riki'],
      counter_tags: ['true_strike', 'applies_break'],
      recommended_items: pickItemsWithTags(['true_strike', 'applies_break'], 6),
      anti_patterns: ['skipping_true_strike_vs_evasion'],
      en: 'Core evasion or miss-chance threats neutralize physical right-click damage without accuracy; answer with Monkey King Bar, Bloodthorn (True Strike), or Silver Edge (Break where evasion is a breakable passive).',
      zh: '自带高闪避或致盲的英雄会大幅削弱物理普攻输出；物理核心优先金箍棒、血棘（克敌机先）或针对可破坏被动的白银之锋。',
    },
    {
      id: 'ally_save_support',
      heroes: ['oracle', 'dazzle', 'abaddon', 'shadow_demon', 'winter_wyvern', 'omniknight', 'ringmaster', 'pugna', 'wisp', 'tusk', 'phoenix'],
      counter_tags: ['silence', 'hex', 'dispel_enemy', 'blink_initiation', 'anti_heal'],
      recommended_items: pickItemsWithTags(['blink_initiation', 'silence', 'hex', 'dispel_enemy', 'anti_heal'], 8),
      anti_patterns: ['tunneling_frontline_while_save_support_lives'],
      en: 'Ally-save supports (False Promise, Shallow Grave, Disruption, Cold Embrace, Borrowed Time, Escape Act) reset bursts if left free; jump, silence, or hex the save support first, carry Nullifier against dispellable saves, or bait the save before committing core ultimates.',
      zh: '保人辅助（虚妄之诺、薄葬、崩裂禁锢、极寒之拥、回光返照、逃生技等）存活时会直接化解前排爆发；团战优先跳切、沉默或羊刀控死保人辅助，对可驱散保人配否决，或先逼出保人技能再交核心大招。',
    },
    {
      id: 'ranged_backline_artillery',
      heroes: ['sniper', 'drow_ranger', 'arc_warden', 'muerta', 'lina', 'clinkz', 'medusa'],
      counter_tags: ['blink_initiation', 'gap_closer', 'disarm', 'ethereal', 'damage_return'],
      recommended_items: pickItemsWithTags(['blink_initiation', 'gap_closer', 'damage_return', 'disarm', 'ethereal'], 8),
      anti_patterns: ['walking_into_backline_fire_without_gap_close'],
      en: 'Long-range backline carries shred teams that walk through chokes without closing distance; prioritize Blink/gap-closers to jump directly on top of them, or Blade Mail, Disarm, and Ethereal to punish or deny free-hitting.',
      zh: '长手后排炮台核心极度克制缺乏切入的正面推进；优先跳刀或切入装直接贴脸开团，或配合刃甲、缴械、虚无打断其站桩输出。',
    },
    {
      id: 'mana_shield_or_drain_sensitive',
      heroes: ['medusa', 'skeleton_king', 'storm_spirit', 'leshrac', 'shredder', 'morphling'],
      counter_tags: ['mana_burn', 'silence'],
      recommended_items: pickItemsWithTags(['mana_burn', 'silence'], 6),
      anti_patterns: [],
      en: 'Mana-shield or heavy mana-reliant cores (Medusa Mana Shield is Break-immune; Storm/Leshrac/Timbersaw/Morphling collapse at 0 mana); pressure their mana pool with Diffusal Blade, Disperser, or Silence.',
      zh: '高度依赖魔法护盾或蓝量循环的核心（美杜莎魔法盾免疫破坏，风暴之灵/拉席克/伐木机/变体精灵空蓝即失能）；优先净魂之刃/散魂剑消蓝或沉默限制。',
    },
  ];

  return {
    schema: KB_SCHEMA,
    target_patch: targetPatch,
    active_count: activeCount,
    historical_count: historicalCount,
    items,
    threat_counter_archetypes: threatCounterArchetypes,
  };
}

function compileUnitsNeutralSummons({ targetPatch, patchNotes, constAbilities }) {
  const neutralCreeps = [];
  const seenNeutrals = new Set();

  // Pull 7.42 changed neutral creeps directly from Valve patch notes
  for (const c of patchNotes?.creeps ?? []) {
    const en = c?.name?.en?.trim();
    if (!en || seenNeutrals.has(en.toLowerCase())) continue;
    seenNeutrals.add(en.toLowerCase());
    neutralCreeps.push({
      en,
      zh: c?.name?.zh?.trim() || en,
      kind: 'neutral_creep',
      patch_notes_742: (c.lines ?? []).map((l) => l.en).slice(0, 5),
      patch_notes_742_zh: (c.lines ?? []).map((l) => l.zh).slice(0, 5),
    });
  }

  // Canonical high-impact neutral creep abilities verified from constants/abilities.json
  const keyNeutralAbilities = [
    ['kobold_tunneler_prospecting', 'Kobold Foreman / Soldier', '狗头人', 'Gold aura / 7.42 Steal Weapon line Break (3/3.5/4/4.5s, 9s CD)'],
    ['forest_troll_high_priest_heal', 'Hill Troll Priest', '丘陵巨魔牧师', 'Low-CD single-target heal & Mana Aura'],
    ['satyr_trickster_purge', 'Satyr Banisher', '萨特放逐者', 'Basic dispel + heavy slow on target'],
    ['dark_troll_warlord_ensnare', 'Dark Troll Summoner', '黑暗巨魔召唤法师', 'Root (blocks Blink/mobility spells) & Raise Dead skeletons'],
    ['centaur_khan_war_stomp', 'Centaur Conqueror', '半人马征服者', 'AoE stun around caster (War Stomp)'],
    ['polar_furbolg_ursa_warrior_thunder_clap', 'Hellbear Smasher', '地狱熊怪粉碎者', 'AoE magical damage + slow + attack speed aura'],
    ['mud_golem_hurl_boulder', 'Mud Golem', '泥土傀儡', 'Ranged target stun; splits into two Shard Golems on death'],
    ['enraged_wildkin_hurricane', 'Wildwing Ripper', '枭兽撕裂者', 'Forced movement push (Hurricane) + armor aura'],
    ['black_dragon_fireball', 'Ancient Black Dragon', '远古黑龙', 'Splash attack, AoE Fireball DoT, and Dragonhide Armor aura'],
    ['granite_golem_hp_aura', 'Ancient Granite Golem', '远古花岗岩傀儡', 'Percentage max-HP aura (+15%)'],
    ['big_thunder_lizard_frenzy', 'Ancient Thunderhide', '远古雷肤兽', 'Attack speed + accuracy buff (Frenzy) and Slam'],
  ].map(([abilityKey, unitEn, unitZh, fallbackSummary]) => {
    const ab = constAbilities?.[abilityKey] ?? null;
    return {
      ability: abilityKey,
      unit_en: unitEn,
      unit_zh: unitZh,
      en_name: ab?.dname || abilityKey,
      desc: ab?.desc ? String(ab.desc).replace(/\s+/g, ' ').slice(0, 220) : fallbackSummary,
      ...(ab?.bkbpierce ? { pierces_bkb: String(ab.bkbpierce).toLowerCase() === 'yes' } : {}),
    };
  });

  const heroSummons = [
    { hero: 'lone_druid', unit_en: 'Spirit Bear', unit_zh: '熊灵', unit_type: 'creep_hero', key_rules: 'Creep-hero companion that equips items; Lone Druid takes 20% max-HP backlash on bear death; Entangling Claws root blocks mobility spells.' },
    { hero: 'visage', unit_en: 'Familiars', unit_zh: '佣兽', unit_type: 'creep_hero', key_rules: 'Stone Form grants AoE landing stun + invulnerability and rapid HP regen; high kill bounty; alt-cast recalls Familiars after 4s.' },
    { hero: 'beastmaster', unit_en: 'Boar & Hawk', unit_zh: '豪猪与战鹰', unit_type: 'summon', key_rules: 'Boar Poison slows attack/move speed (basic dispellable); Hawk provides scouting & Dive Bomb root.' },
    { hero: 'lycan', unit_en: 'Lycan Wolves', unit_zh: '召狼', unit_type: 'summon', key_rules: 'Gain Permanent Invisibility at level 3 and Cripple at level 4 (20% chance for DoT + -60 attack speed for 4s); fast split-push & scouting.' },
    { hero: 'enigma', unit_en: 'Eidolons', unit_zh: '虚灵', unit_type: 'summon', key_rules: 'Demonic Summoning spawns 3 Eidolons at a target point at the cost of Enigma\'s health (cannot convert/deny lane creeps); Eidolons split and restore health on the 7th attack.' },
    { hero: 'brewmaster', unit_en: 'Primal Split Brewlings', unit_zh: '元素战士', unit_type: 'creep_hero', key_rules: 'Splits into elemental warriors inheriting Drunken Brawler stances (Earth boulder stun, Storm Cyclone + Dispel Magic AoE basic dispel + Wind Walk, Fire immolation, Void Astral Pull); Brewmaster is reborn if any survives.' },
    { hero: 'warlock', unit_en: 'Chaotic Offering Golem', unit_zh: '地狱火', unit_type: 'creep_hero', key_rules: 'AoE BKB-piercing 0.8s stun on summon; lasts 60s with reduced spell damage, Slow Resistance, Permanent Immolation & Flaming Fists.' },
    { hero: 'undying', unit_en: 'Tombstone', unit_zh: '墓碑', unit_type: 'hit_count_ward', key_rules: 'Hit-count pip health unit (hero attacks deal 1 pip; illusions/creeps 1/4 pip in 7.42); spawns Zombies with Deathlust slow.' },
    { hero: 'phoenix', unit_en: 'Supernova Sun', unit_zh: '超新星', unit_type: 'hit_count_ward', key_rules: 'Hit-count pip health unit (creeps/illusions deal 25% damage); strong dispel on cast; after 6s explodes with BKB-piercing stun while burn damage is blocked by BKB.' },
  ];

  return {
    schema: KB_SCHEMA,
    target_patch: targetPatch,
    neutral_creeps_changed_742: neutralCreeps,
    key_neutral_abilities: keyNeutralAbilities,
    hero_summons: heroSummons,
  };
}

function compileMacroEconomyBenchmarks({ targetPatch, calibration, bracketItems }) {
  const cal = calibration ?? {};
  const fightMeasures = (cal.measures ?? []).map((m) => ({
    measure: m.measure,
    sample_n: m.fights,
    side_ahead_won: m.side_ahead_won,
    win_rate_pct: m.rate,
  }));

  const pushBenchmarks = {
    total_pushes: cal.pushes?.total?.pushes ?? null,
    overall_take_rate_pct: cal.pushes?.total?.rate ?? null,
    two_or_more_hitters_advantage: cal.pushes?.two_or_more_hitting_than_near ?? null,
    at_most_one_hitter_advantage: cal.pushes?.at_most_one_more_hitting_than_near ?? null,
  };

  const deathTradeBenchmarks = (cal.deaths?.traded_by_allies_within_2200_at_death ?? []).map((r) => ({
    allies_within_2200: r.allies,
    sample_n: r.deaths,
    traded: r.traded,
    trade_rate_pct: r.rate,
  }));

  const wardRiskBenchmarks = {
    games_with_wards: cal.wards?.games_with_wards ?? null,
    deaths_traded: cal.wards?.deaths_traded ?? [],
    died_within_20s: cal.wards?.died_within_20s ?? [],
  };

  const roshanBenchmarks = cal.roshans ? {
    sample_takes: cal.roshans.takes,
    aegis: cal.roshans.aegis,
    buildings_in_next_300s: cal.roshans.buildings_in_the_next_300s,
    takes_with_no_building_after: cal.roshans.takes_with_no_building_after,
    fights_in_next_300s: cal.roshans.fights_in_the_next_300s,
  } : null;

  const postFightConversion = (cal.after_won_fights ?? []).map((r) => ({
    losers_still_dead_10s_after: r.losers_still_dead_10s_after,
    sample_n: r.fights,
    took_a_building: r.took_a_building,
    took_roshan: r.took_roshan,
    neither: r.neither,
  }));

  // Aggregate STRATZ bracket-items timing distributions by bracket (hg, ca, la, di) and role position (1..5)
  const bracketRoleTimings = {};
  const bHeroes = bracketItems?.heroes ?? {};
  const bPositions = ['1', '2', '3', '4', '5'];
  for (const [bracket, heroMap] of Object.entries(bHeroes)) {
    const posStats = {};
    for (const pos of bPositions) {
      let totalGames = 0;
      const itemAgg = new Map();
      const minutesWeighted = [];
      for (const perPos of Object.values(heroMap ?? {})) {
        const entry = perPos?.[pos];
        if (!entry || !Number.isFinite(entry.games)) continue;
        totalGames += entry.games;
        for (const row of entry.items ?? []) {
          const [itemKey, count, wins, medianMin] = row;
          if (!itemKey || !Number.isFinite(count) || !Number.isFinite(medianMin)) continue;
          const agg = itemAgg.get(itemKey) ?? { count: 0, wins: 0, minSum: 0 };
          agg.count += count;
          agg.wins += wins ?? 0;
          agg.minSum += medianMin * count;
          itemAgg.set(itemKey, agg);
          minutesWeighted.push({ min: medianMin, w: count });
        }
      }
      const topItems = [...itemAgg.entries()]
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 6)
        .map(([item, a]) => ({
          item,
          purchases: a.count,
          avg_median_minute: Math.round((a.minSum / a.count) * 10) / 10,
          win_rate_pct: Math.round((a.wins / a.count) * 1000) / 10,
        }));
      const totalW = minutesWeighted.reduce((s, x) => s + x.w, 0);
      const avgBigItemMin = totalW > 0
        ? Math.round((minutesWeighted.reduce((s, x) => s + x.min * x.w, 0) / totalW) * 10) / 10
        : null;
      posStats[`pos_${pos}`] = {
        sample_n: totalGames,
        avg_big_item_minute: avgBigItemMin,
        top_midgame_items: topItems,
      };
    }
    bracketRoleTimings[bracket] = posStats;
  }

  const empiricalGoldSources = {
    passive_gold_per_min: 90,
    passive_xp_per_min: 50,
    tower_team_gold_742: { t1: 75, t2: 100, t4: 150 },
    tower_lasthit_gold_742: { t1: 100, t2: 125, t3: 150, t4: 175 },
    roshan_team_gold_742: 125,
    tormentor_base_team_gold_742: 125,
    stacker_bonus_pct: 30,
    deward_observer_base_gold: 100,
    source: 'Valve 7.42 patch notes & wiki 金钱',
  };

  return {
    schema: KB_SCHEMA,
    target_patch: targetPatch,
    caveat: 'Corpus reference measurements with explicit sample_n — context for coaching judgment, never a rigid quota or fixed rule (#405).',
    calibration: {
      source: 'data/calibration.v1.json (scripts/calibrate.mjs)',
      games_sample_n: cal.games ?? null,
      fights_sample_n: cal.fights_with_a_winner ?? null,
      fight_measures: fightMeasures,
      pushes: pushBenchmarks,
      death_trade_by_allies: deathTradeBenchmarks,
      wards: wardRiskBenchmarks,
      roshan: roshanBenchmarks,
      after_won_fights: postFightConversion,
    },
    stratz_bracket_timings: {
      source: bracketItems?.attribution?.en || 'Data: STRATZ',
      patch: bracketItems?.patch ?? null,
      window: bracketItems?.window ?? '10:00-24:59',
      weeks: bracketItems?.weeks ?? null,
      by_bracket_and_role: bracketRoleTimings,
    },
    empirical_gold_sources: empiricalGoldSources,
  };
}

/**
 * Compile all 6 KB JSON artifacts in memory from repo snapshots.
 * Pure & deterministic — suitable for CLI build, `--check`, and unit tests.
 */
export function compileKb({ repoRoot = REPO_ROOT } = {}) {
  const wikiDir = join(repoRoot, 'lib/data/wiki/data');
  const constDir = join(repoRoot, 'lib/data/constants');
  const patchesDir = join(constDir, 'patches');
  const refDir = join(repoRoot, 'lib/data/reference/data');

  const wikiMeta = readJson(join(wikiDir, 'meta.json'), {});
  const mechanisms = readJson(join(wikiDir, 'mechanisms.json'), {});
  const heroNotes = readJson(join(wikiDir, 'hero-notes.json'), {});
  const itemNotes = readJson(join(wikiDir, 'item-notes.json'), {});
  const formulas = readJson(join(wikiDir, 'formulas.json'), { images: {} });

  const patchesIndex = readJson(join(patchesDir, 'index.json'), { releases: [] });
  const releases = Array.isArray(patchesIndex?.releases) ? patchesIndex.releases : [];
  const latestRel = releases[releases.length - 1] ?? { name: wikiMeta.wiki_patch ?? '7.42a', major: '7.42', rollout_by: '2026-11-24T00:00:00.000Z', data: '7.42a.json' };
  const targetPatch = latestRel.name;
  const latestHotfix = (Array.isArray(latestRel.hotfixes) ? latestRel.hotfixes : []).filter((h) => h?.data).at(-1) ?? null;
  const targetHotfix = latestHotfix?.rollout_by ?? null;
  const patchReleasedAt = String(latestRel.rollout_by ?? latestRel.rollout_from ?? '').slice(0, 10) || null;
  const majorRel = releases.find((r) => r.major === latestRel.major) ?? latestRel;
  const majorReleasedAt = String(majorRel.rollout_by ?? majorRel.rollout_from ?? '').slice(0, 10) || patchReleasedAt;
  const latestPatchFile = latestHotfix?.data ?? latestRel.data;
  const latestPatch = latestPatchFile ? readJson(join(patchesDir, latestPatchFile), {}) : {};

  const constHeroes = readJson(join(constDir, 'heroes.json'), {});
  const constAbilities = readJson(join(constDir, 'abilities.json'), {});
  const constMeta = readJson(join(constDir, 'meta.json'), {});
  const constItems = readJson(join(constDir, 'items.json'), {});
  const patchNotes = readJson(join(refDir, 'patch-notes.json'), {});
  const refAbilities = readJson(join(refDir, 'abilities.json'), {});
  const observed = readJson(join(refDir, 'observed-effects.json'), null);
  const bracketItems = readJson(join(refDir, 'bracket-items.json'), {});
  const refNames = readJson(join(refDir, 'names.json'), {});
  const calibration = readJson(join(repoRoot, 'data/calibration.v1.json'), {});

  const conflictsOverridden = detectWikiConflicts(mechanisms, targetPatch);
  const conflictMechNames = new Set(conflictsOverridden.map((c) => c.mechanism));
  const untranscribedHits = findUntranscribedFormulaImages(mechanisms);
  const untranscribedCount = untranscribedHits.reduce((s, h) => s + (h.count ?? 1), 0);

  let freshCount = 0;
  let timelessCount = 0;
  let staleCount = 0;
  for (const [name, m] of Object.entries(mechanisms)) {
    const upd = typeof m?.updated === 'string' ? m.updated : null;
    if (conflictMechNames.has(name)) {
      staleCount += 1;
    } else if (upd && majorReleasedAt && upd >= majorReleasedAt) {
      freshCount += 1;
    } else if (TIMELESS_VERIFIED_MECHANISMS.has(name)) {
      timelessCount += 1;
    } else {
      staleCount += 1;
    }
  }

  const rulesAndFormulas = compileRulesAndFormulas({ targetPatch, formulas });
  const heroesMechanics = compileHeroesMechanics({
    targetPatch,
    heroNotes,
    constHeroes,
    constAbilities,
    refAbilities,
    latestPatch,
  });
  const itemsAndCounters = compileItemsAndCounters({
    targetPatch,
    wikiPatch: wikiMeta?.wiki_patch ?? null,
    constPatch: constMeta?.patch ?? null,
    itemNotes,
    latestPatch,
    constItems,
    refNames,
    observed,
    patchesDir,
    heroesMechanics,
  });
  const unitsNeutralSummons = compileUnitsNeutralSummons({ targetPatch, patchNotes, constAbilities });
  const macroEconomyBenchmarks = compileMacroEconomyBenchmarks({ targetPatch, calibration, bracketItems });

  const files = {
    'rules-and-formulas.json': `${JSON.stringify(rulesAndFormulas, null, 2)}\n`,
    'heroes-mechanics.json': `${JSON.stringify(heroesMechanics)}\n`,
    'items-and-counters.json': `${JSON.stringify(itemsAndCounters)}\n`,
    'units-neutral-summons.json': `${JSON.stringify(unitsNeutralSummons, null, 2)}\n`,
    'macro-economy-benchmarks.json': `${JSON.stringify(macroEconomyBenchmarks, null, 2)}\n`,
  };

  const hash = createHash('sha256');
  for (const name of Object.keys(files).sort()) {
    hash.update(name);
    hash.update('\0');
    hash.update(files[name]);
  }
  const contentHash = hash.digest('hex');

  const compiledAt = [
    wikiMeta?.fetched,
    patchReleasedAt,
    bracketItems?.fetched,
    patchNotes?.fetched,
  ].filter((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d)).sort().at(-1)
    ?? new Date().toISOString().slice(0, 10);

  const meta = {
    schema: KB_SCHEMA,
    target_patch: targetPatch,
    target_hotfix: targetHotfix,
    patch_released_at: patchReleasedAt,
    major_patch_released_at: majorReleasedAt,
    compiled_at: compiledAt,
    wiki_patch: wikiMeta?.wiki_patch ?? null,
    content_hash: contentHash,
    freshness_summary: {
      fresh: freshCount,
      timeless_verified: timelessCount,
      stale_unverified: staleCount,
    },
    conflicts_overridden: conflictsOverridden,
    untranscribed_formula_images: untranscribedCount,
    counts: {
      rules: rulesAndFormulas.rules.length,
      heroes: heroesMechanics.heroes_count,
      hero_abilities: heroesMechanics.abilities_count,
      items_active: itemsAndCounters.active_count,
      items_historical: itemsAndCounters.historical_count,
      threat_archetypes: itemsAndCounters.threat_counter_archetypes.length,
      units_neutral_changed: unitsNeutralSummons.neutral_creeps_changed_742.length,
      units_summons: unitsNeutralSummons.hero_summons.length,
      macro_fight_measures: macroEconomyBenchmarks.calibration.fight_measures.length,
    },
  };

  files['meta.json'] = `${JSON.stringify(meta, null, 2)}\n`;
  return { meta, files };
}

export function writeKb({ outDir = DEFAULT_OUT_DIR, repoRoot = REPO_ROOT } = {}) {
  const { meta, files } = compileKb({ repoRoot });
  mkdirSync(outDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    if (name === 'meta.json') continue;
    writeAtomic(join(outDir, name), content);
  }
  writeAtomic(join(outDir, 'meta.json'), files['meta.json']);
  return { meta, outDir };
}

export function checkKb({ outDir = DEFAULT_OUT_DIR, repoRoot = REPO_ROOT } = {}) {
  const { meta, files } = compileKb({ repoRoot });
  const errors = [];
  for (const [name, expected] of Object.entries(files)) {
    if (name !== 'meta.json' && expected.includes('[未转录图示]')) {
      errors.push(`${name} contains untranscribed [未转录图示] placeholder`);
    }
    const filePath = join(outDir, name);
    if (!existsSync(filePath)) {
      errors.push(`missing ${name}`);
      continue;
    }
    const actual = readFileSync(filePath, 'utf8');
    if (name === 'meta.json') {
      try {
        const a = JSON.parse(actual);
        const b = JSON.parse(expected);
        delete a.compiled_at;
        delete b.compiled_at;
        if (JSON.stringify(a) !== JSON.stringify(b)) errors.push(`stale meta.json (hash mismatch)`);
      } catch {
        errors.push('invalid meta.json');
      }
    } else if (actual !== expected) {
      errors.push(`stale ${name}`);
    }
  }
  return { ok: errors.length === 0, errors, meta };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const isCheck = process.argv.includes('--check');
  if (isCheck) {
    const res = checkKb();
    if (!res.ok) {
      console.error(`[kb-compile] FAILED: ${res.errors.join('; ')}. Run \`node scripts/kb-compile.mjs\` to update.`);
      process.exit(1);
    }
    console.log(`[kb-compile] OK (patch=${res.meta.target_patch}, hash=${res.meta.content_hash.slice(0, 12)}, conflicts_overridden=${res.meta.conflicts_overridden.length}, untranscribed=${res.meta.untranscribed_formula_images})`);
  } else {
    const { meta, outDir } = writeKb();
    console.log(`[kb-compile] wrote 6 KB files to ${outDir}: ${JSON.stringify(meta.counts)} (conflicts_overridden=${meta.conflicts_overridden.length})`);
  }
}
