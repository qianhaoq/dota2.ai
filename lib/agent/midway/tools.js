/**
 * Deep, pure lookup and deterministic math tools for the AI-Native Midway of Madness (PvE) Coach.
 *
 * Follows #405 ("the model judges; the tools give facts and references") and
 * "unknown is not false" (`null` + explicit `gaps`, never `0` / `false` / `[]`).
 *
 * Every tool returns factual, localized game records plus an internal `_evidence` array of
 * server-owned `AdvisorEvidence` items (`kind`, `label`, `detail`) that are stripped before the
 * payload is shown to the model and surfaced to the reader as verifiable citations.
 */
import { heroByInput } from '../../../packages/review-engine/src/staticHeroes.js';
import {
  isMidwayTrace,
  midwayBossAudit,
  midwayDeathAudit,
} from '../../../packages/review-engine/src/trace/midway.js';
import { loadDataJson } from '../../data/jsonLoader.js';
import {
  augments,
  battles,
  book,
  catalog,
  combat,
  counters,
  defense,
  drills,
  encounters,
  exchange,
  kit,
  labels,
  plans,
  plays,
  priorities,
  rooms,
  saves,
  souvenirs as souvenirCatalog,
  tactics,
} from './data.js';
import { goals, paths, planUpgrades, price } from './exchange.js';
import { finalStage, nameOf, roles, stages, tiers, timeOf } from './guide.js';
import { N5_MIN_RUNS, rateSide } from './n5.js';

const NORM = (s) => String(s ?? '').toLowerCase().replace(/[\s_'’.-]+/g, '');
const toolKeys = Object.keys(counters);

/** Map Dark Carnival affix entity key (without `item_dark_carnival_affix_`) -> numeric augment ID. */
const affixIdByKey = new Map(
  Object.entries(augments.options)
    .filter(([, opt]) => typeof opt?.key === 'string' && opt.key)
    .map(([id, opt]) => [opt.key, Number(id)]),
);

let _abilityMeta = null;
function abilityMetaMap() {
  if (_abilityMeta) return _abilityMeta;
  const bySlug = new Map();
  try {
    const ab = loadDataJson('reference/data/abilities.json');
    for (const row of Object.values(ab.heroes ?? {}).flat()) {
      if (row?.id) bySlug.set(row.id, { en: row.en, zh: row.zh, ru: row.en, es: row.en });
    }
    for (const [k, row] of Object.entries(ab.granted ?? {})) {
      if (row) bySlug.set(k, { en: row.en, zh: row.zh, ru: row.en, es: row.en });
    }
  } catch { /* ignore if unavailable */ }
  const skillIdByEn = new Map(
    Object.entries(catalog.skills ?? {})
      .filter(([, v]) => typeof v?.en === 'string' && v.en)
      .map(([id, v]) => [v.en.toLowerCase(), id]),
  );
  _abilityMeta = { bySlug, skillIdByEn };
  return _abilityMeta;
}

/**
 * Normalize a combat-log damage source (`sniper_assassinate`, `item_force_staff`,
 * `item_dark_carnival_relic_...`, or `null`) into a `BattleView`-compatible `{ source, label }`
 * so cataloged items/souvenirs/abilities resolve via `target(source, lang)` and uncataloged
 * sources carry a clean human-readable `label` fallback (never `undefined`).
 */
function normalizeLiveDamageSource(rawSource, lang) {
  if (rawSource == null || rawSource === '') return { source: null, label: null };
  const s = String(rawSource);
  const L = (v) => nameOf(v, lang);
  if (s.startsWith('item_dark_carnival_relic_')) {
    const k = s.slice('item_dark_carnival_relic_'.length);
    if (Object.hasOwn(catalog.souvenirs, k)) return { source: `s-${k}`, label: L(catalog.souvenirs[k]) };
    return { source: null, label: k.replace(/_/g, ' ') };
  }
  if (s.startsWith('item_')) {
    const k = s.slice(5);
    if (Object.hasOwn(catalog.items, k)) return { source: `i-${k}`, label: L(catalog.items[k]) };
    if (Object.hasOwn(catalog.parts, k)) return { source: `i-${k}`, label: L(catalog.parts[k]) };
    return { source: null, label: k.replace(/_/g, ' ') };
  }
  if (Object.hasOwn(catalog.souvenirs, s)) return { source: `s-${s}`, label: L(catalog.souvenirs[s]) };
  const { bySlug, skillIdByEn } = abilityMetaMap();
  const ab = bySlug.get(s);
  if (ab) {
    const skillId = ab.en ? skillIdByEn.get(ab.en.toLowerCase()) : null;
    if (skillId && Object.hasOwn(catalog.skills, skillId)) {
      return { source: `a-${skillId}`, label: L(catalog.skills[skillId]) };
    }
    return { source: null, label: L(ab) };
  }
  return { source: null, label: s.replace(/_/g, ' ') };
}

function resolveSocketAugment(sock, lang) {
  if (!sock) return null;
  const id = Number.isSafeInteger(sock.id)
    ? sock.id
    : (typeof sock.key === 'string' && affixIdByKey.has(sock.key) ? affixIdByKey.get(sock.key) : null);
  const rank = Number.isSafeInteger(sock.rank) && sock.rank > 0 ? sock.rank : null;
  const penalty = Number.isSafeInteger(sock.penalty) && sock.penalty > 0 ? sock.penalty : null;
  const gemLabel = (n) => {
    try {
      const g = kit.gem(n, lang);
      return g && !g.unknown ? g.label : null;
    } catch { return null; }
  };
  return {
    ...(id != null ? { id } : {}),
    ...(sock.key ? { key: sock.key } : {}),
    rank,
    ...(penalty != null ? { penalty } : {}),
    label: id != null ? (gemLabel(id) ?? sock.key ?? null) : (sock.key ?? null),
    penalty_label: penalty != null ? gemLabel(penalty) : null,
  };
}

function summarizeLiveItems(items, lang) {
  const L = (v) => nameOf(v, lang);
  if (!Array.isArray(items) || !items.length) return '';
  return items.map((item) => {
    const itemLabel = catalog.items[item.key] ? L(catalog.items[item.key]) : item.key.replace(/_/g, ' ');
    if (item.sockets === null) return `${itemLabel} (${L(combat.missed)})`;
    const list = item.sockets.filter(Boolean).map((s) => {
      const r = resolveSocketAugment(s, lang);
      const rankLabel = r?.rank != null && combat.rarity[r.rank - 1] ? L(combat.rarity[r.rank - 1]) : null;
      const pen = r?.penalty_label ? ` − ${r.penalty_label}` : '';
      return `${r?.label ?? '?'}${rankLabel ? ` (${rankLabel})` : ''}${pen}`;
    });
    return list.length ? `${itemLabel} [${list.join('; ')}]` : itemLabel;
  }).join(' · ');
}

/**
 * Project a parsed `dota2.ai/midway-trace@1` into a zero-PII, localized payload
 * suitable for both the `/api/pve/matches/:id/trace` UI endpoint (BattleView-ready
 * socket objects + death/save diagnostics) and the AI PvE Coach tools.
 */
export function projectMidwayTrace(trace, heroKey, lang) {
  if (!isMidwayTrace(trace)) return null;
  const L = (v) => nameOf(v, lang);
  const resolvedHero = resolveMidwayHero(heroKey, null);
  const bossAudit = resolvedHero ? midwayBossAudit(trace, { hero: resolvedHero }) : null;
  const deathAudit = resolvedHero ? midwayDeathAudit(trace, { hero: resolvedHero }) : null;

  const battlesOut = bossAudit
    ? bossAudit.boss_fights.map((bf) => {
        const items = Array.isArray(bf.items)
          ? bf.items.map((it) => ({
              key: it.key,
              sockets: it.sockets === null
                ? null
                : it.sockets.map((s) => {
                    if (!s) return null;
                    const resolved = resolveSocketAugment(s, lang);
                    if (!resolved) return null;
                    return {
                      ...(resolved.id != null ? { id: resolved.id } : {}),
                      ...(resolved.key ? { key: resolved.key } : {}),
                      rank: resolved.rank,
                      ...(resolved.penalty != null ? { penalty: resolved.penalty } : {}),
                    };
                  }),
            }))
          : null;
        const damage = Array.isArray(bf.damage_dealt_by_source)
          ? bf.damage_dealt_by_source.map((d) => {
              const norm = normalizeLiveDamageSource(d.source, lang);
              return {
                source: norm.source,
                ...(norm.label ? { label: norm.label } : {}),
                amount: d.amount,
              };
            })
          : null;
        return {
          boss: bf.boss,
          boss_name: bf.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[bf.boss]?.name ?? { en: bf.boss }),
          time: bf.contact_t != null ? Math.round(bf.contact_t) : 0,
          contact_t: bf.contact_t,
          end_t: bf.end_t,
          death_t: bf.death_t,
          killed: bf.killed,
          duration_sec: bf.duration_sec,
          hp_at_contact: bf.hp_at_contact,
          max_hp_at_contact: bf.max_hp_at_contact,
          items,
          damage,
          damage_dealt_total: bf.damage_dealt_total,
          damage_taken_total: bf.damage_taken_total,
          damage_taken_by_source: bf.damage_taken_by_source,
          used: bf.defensive_uses,
          deaths_in_fight: bf.deaths_in_fight,
          ...(bf.boss === 'cogliacci' ? {
            box_damage: bf.box_damage ?? null,
            clown_damage: bf.clown_damage ?? null,
            opening_casts: bf.opening_casts ?? null,
          } : {}),
        };
      })
    : [];

  const allRelics = Array.isArray(trace.relics) ? trace.relics : [];
  const heroRelics = resolvedHero
    ? allRelics
        .filter((r) => r.attributable === true && r.owner_hero === resolvedHero)
        .map((r) => ({
          key: r.key,
          name: catalog.souvenirs[r.key] ? L(catalog.souvenirs[r.key]) : r.key.replace(/_/g, ' '),
          time: r.t != null ? Math.round(r.t) : null,
        }))
    : [];
  const unattributableRelics = allRelics.filter((r) => r.attributable !== true).length;

  const gaps = [...new Set([
    ...(bossAudit?.gaps ?? []),
    ...(deathAudit?.gaps ?? []),
    ...(unattributableRelics > 0 ? ['some_replay_relics_not_attributable_to_hero'] : []),
  ])];

  return {
    schema: trace.schema,
    difficulty: trace.difficulty ?? null,
    difficulty_label: trace.difficulty_label ?? null,
    win: trace.win ?? null,
    duration_sec: trace.duration_sec ?? null,
    cogliacci_ability_level: trace.cogliacci_ability_level ?? null,
    cogliacci_ability_count: trace.cogliacci_ability_count ?? 0,
    affix_manager_seen: trace.affix_manager_seen === true,
    warnings: Array.isArray(trace.warnings) ? trace.warnings : [],
    heroes: Array.isArray(trace.heroes) ? trace.heroes.map((h) => ({ slot: h.slot, hero: h.hero })) : [],
    hero: resolvedHero,
    relics: heroRelics,
    unattributable_relics_count: unattributableRelics,
    battles: battlesOut,
    deaths: deathAudit && Array.isArray(deathAudit.deaths) ? {
      total_deaths: deathAudit.total_deaths,
      deaths_with_pre_death_state: deathAudit.deaths_with_pre_death_state,
      deaths_with_ready_unused_save: deathAudit.deaths_with_ready_unused_save,
      items: deathAudit.deaths.map((d) => ({
        t: d.t,
        clock: timeOf(Math.round(d.t)),
        boss: d.boss,
        boss_name: d.boss ? (d.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[d.boss]?.name ?? { en: d.boss })) : null,
        killer: d.killer,
        fatal_ability: d.fatal_ability,
        lethal_damage: d.lethal_damage,
        damage_type: d.damage_type,
        pre_death_hp: d.pre_death_hp,
        pre_death_max_hp: d.pre_death_max_hp,
        pre_death_controls: d.pre_death_controls,
        ready_defensive_items: d.ready_defensive_items
          ? d.ready_defensive_items.map((k) => ({ key: k, name: catalog.items[k] ? L(catalog.items[k]) : k.replace(/_/g, ' ') }))
          : null,
        state_sample_gap_sec: d.state_sample_gap_sec,
        recent_damage: d.recent_damage,
      })),
    } : null,
    gaps,
  };
}

/** Resolve any hero input (engine key, EN/ZH/RU/ES name, alias) to a Midway roster hero key or null. */
export function resolveMidwayHero(input, fallbackKey = null) {
  if (input == null || String(input).trim() === '') return fallbackKey;
  const raw = String(input).trim();
  const direct = book.heroFor(raw);
  if (direct) return direct.key;
  const q = raw.toLowerCase();
  const norm = NORM(raw);
  const byStatic = heroByInput(raw)?.internalSlug;
  if (byStatic && book.heroFor(byStatic)) return byStatic;
  const hit = book.heroes.find((h) => (
    h.key === q
    || NORM(h.key) === norm
    || NORM(h.en) === norm
    || h.zh === raw
    || h.aliases.toLowerCase().split(/\s+/).some((a) => a && (a === q || NORM(a) === norm))
  ));
  return hit?.key ?? null;
}

/** Resolve a souvenir key or localized/English name to a canonical Midway souvenir key or null. */
export function resolveMidwaySouvenir(input) {
  if (typeof input !== 'string' || !input.trim()) return null;
  const raw = input.trim().replace(/^item_dark_carnival_relic_/, '');
  if (Object.hasOwn(catalog.souvenirs, raw)) return raw;
  const norm = NORM(raw);
  for (const [key, names] of Object.entries(catalog.souvenirs)) {
    if (NORM(key) === norm) return key;
    for (const val of Object.values(names)) {
      if (typeof val === 'string' && (val === raw || NORM(val) === norm)) return key;
    }
  }
  return null;
}

/**
 * Deterministic single-hit N5 damage estimate matching `src/pve/Encounters.tsx#hitEstimate`.
 * Unknown / ambiguous mechanics (e.g. Sven's wave) stay `null` with an explicit gap.
 *
 * @param {{ baseHit: number | null, damageType: string, hp?: number | null, reductionPct?: number | null }} o
 */
export function computeEncounterSurvival({ baseHit, damageType, hp = null, reductionPct = null }) {
  if (!Number.isFinite(baseHit) || baseHit <= 0) {
    return {
      estimated_single_hit: null,
      remaining_hp: null,
      survives_single_base_hit: null,
      hp_shortfall: null,
      required_reduction_pct_to_survive: null,
      reason: damageType === 'observed'
        ? 'damage_type_discrepancy_unpriced'
        : 'no_numeric_base_hit',
    };
  }
  const isPure = damageType === 'pure';
  const hasHp = Number.isFinite(hp) && hp > 0;
  const hasRed = Number.isFinite(reductionPct) && reductionPct >= -100 && reductionPct <= 100;
  const appliedReduction = isPure ? 0 : hasRed ? reductionPct : null;
  const estimatedHit = appliedReduction == null
    ? null
    : Math.ceil((baseHit * (100 - appliedReduction)) / 100);
  const remainingHp = hasHp && estimatedHit != null ? Math.round(hp) - estimatedHit : null;
  const survives = remainingHp == null ? null : remainingHp > 0;
  const shortfall = remainingHp != null && remainingHp <= 0 ? 1 - remainingHp : null;
  // Minimum panel reduction % needed so ceil(baseHit * (100 - r) / 100) < hp.
  let requiredReductionPct = null;
  if (!isPure && hasHp && hp <= baseHit) {
    const needed = Math.ceil((1 - (hp - 1) / baseHit) * 100);
    requiredReductionPct = needed <= 100 ? Math.max(0, needed) : null;
  }
  return {
    base_hit_n5: baseHit,
    damage_type: damageType,
    input_hp: hasHp ? Math.round(hp) : null,
    reduction_applied_pct: appliedReduction,
    estimated_single_hit: estimatedHit,
    remaining_hp: remainingHp,
    survives_single_base_hit: survives,
    hp_shortfall: shortfall,
    required_reduction_pct_to_survive: requiredReductionPct,
  };
}

function attachEv(result, evidence) {
  return { ...result, _evidence: evidence };
}

/** Strip internal `_evidence` field before handing tool JSON to the LLM. */
export function stripToolEvidence(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const { _evidence: _omit, ...visible } = result;
  return visible;
}

/** Collect deduplicated server-owned evidence cards from a finished runAgent transcript. */
export function collectMidwayEvidence(transcript, maxItems = 6) {
  const out = [];
  const seen = new Set();
  for (const step of Array.isArray(transcript) ? transcript : []) {
    const list = step?.result?._evidence;
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item.kind !== 'string' || typeof item.label !== 'string' || typeof item.detail !== 'string') continue;
      const key = `${item.kind}|${item.label}|${item.detail}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ kind: item.kind, label: item.label, detail: item.detail });
      if (out.length >= maxItems) return out;
    }
  }
  return out;
}

function formatTimed(list) {
  return Array.isArray(list) && list.length
    ? list.map((e) => `${timeOf(e.time)} ${e.name}`).join(' → ')
    : null;
}

function formatAugment(id, lang) {
  const g = kit.gem(id, lang);
  const raw = augments.options[id];
  const tiersList = Array.isArray(raw?.values)
    ? raw.values.map((v, i) => (v ? { rarity: nameOf(combat.rarity[i], lang), value: v } : null)).filter(Boolean)
    : null;
  return {
    id: Number(id),
    label: g.label,
    skill: g.skill,
    perk: g.perk,
    ...(raw?.retired ? { retired: true } : {}),
    ...(raw?.unread ? { unread: true } : {}),
    rarity_values: tiersList,
  };
}

export const MIDWAY_TOOLS = [
  {
    name: 'pve_hero_guide',
    description: 'Get the Midway of Madness (N5) guide for a hero: execution tier, primary & alternate opening souvenirs (with official tooltip), skill plan, 3-item route & antique recipe, ranked skill/souvenir augments with rarity scaling, personal defensive active item, Cogliacci boss role, hero escape/rescue/thief tools, and for the selected hero the N5-only sample (runs and wins per opening souvenir) when available.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Midway hero key or name (defaults to the currently selected hero).' },
        build: { type: 'string', description: 'Optional opening souvenir key to inspect the alternate build route.' },
      },
    },
  },
  {
    name: 'pve_souvenir_compare',
    description: 'Inspect and compare souvenirs from a hero’s pool (or specific dropped souvenirs): official in-game tooltip, stat rows, active/cooldown/mana, level-1 unlock, souvenir augment rarity scaling, and tactical play notes.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Midway hero key or name (defaults to current hero).' },
        souvenirs: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 8,
          description: 'Specific souvenir keys or names to inspect/compare. Omit to use currently selected roll or pool.',
        },
        pool: {
          type: 'string',
          enum: ['opening', 'flex', 'all'],
          description: 'Optional pool filter when `souvenirs` is omitted.',
        },
      },
    },
  },
  {
    name: 'pve_items_and_augments',
    description: 'Look up antique recipes (by antique or component name), defensive active counter items (BKB, Eul’s, Blink, Force Staff — press timing, risk, shop pool vs limited offer & upgrade paths), or augment rarity scaling for this hero.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Midway hero key or name (defaults to current hero).' },
        item_or_component: { type: 'string', description: 'Optional antique or component name/key to find matching recipes.' },
        counter_tool: {
          type: 'string',
          enum: ['black_king_bar', 'cyclone', 'blink', 'force_staff', 'all'],
          description: 'Defensive active item to inspect, or "all" for all four saves.',
        },
        augment_query: { type: 'string', description: 'Optional skill name, souvenir name, or augment ID to inspect rarity scaling.' },
      },
    },
  },
  {
    name: 'pve_encounter_math',
    description: 'Look up active-rotation rooms, Act I/II boss attacks, or Cogliacci Finale/Encore drills with hero-specific escape/rescue/thief steps, and calculate exact N5 single-hit survival given HP and panel reduction %.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        stage: { type: 'string', enum: ['rooms', 'shop', 'first', 'second', 'finale', 'encore'] },
        room: { type: 'string', description: 'Specific room key (e.g. combat_11_undying) or room number/name query.' },
        boss: { type: 'string', enum: ['pugna', 'tidehunter', 'life_stealer', 'sven', 'lich', 'morphling', 'cogliacci'] },
        attack: { type: 'string', description: 'Optional boss attack key (e.g. hammer, cleave, wave, drain).' },
        move: { type: 'string', enum: ['spotlight', 'hooks', 'unicycle', 'knives', 'wheels', 'rescue', 'thief', 'encore'] },
        phase: { type: 'string', enum: ['finale', 'encore'] },
        hp: { type: 'number', description: 'Optional hero current HP to calculate N5 single-hit survival.' },
        reduction_pct: { type: 'number', description: 'Optional panel physical reduction % or magic resistance % (-100 to 100).' },
      },
    },
  },
  {
    name: 'pve_squad_analysis',
    description: 'Analyze a 2-to-4 hero Midway squad: role coverage (frontline, wave clear, boss damage, support), missing roles, attack vs spell core split, Captain-kill dependencies, and each hero’s rescue/thief/escape tools.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        heroes: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 4,
          description: 'One to four Midway hero keys or names in the squad.',
        },
      },
    },
  },
  {
    name: 'pve_exchange_planner',
    description: 'Calculate exact pre-run Strange Exchange upgrade paths (0–146 points), cumulative costs, spare points held for prerequisites, Cog prices, track bonuses, and game rules (Luck, shop offers, resets).',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Midway hero key or name (defaults to current hero).' },
        points: { type: 'integer', minimum: 0, maximum: 146, description: 'Total Strange Exchange points after reset (0–146).' },
        goal: { type: 'string', enum: ['balanced', 'lives', 'attack', 'spells', 'shop', 'fortune'] },
        build: { type: 'string', description: 'Optional opening souvenir key when alternate build switches core (attack/spells).' },
        track: { type: 'string', enum: ['power', 'resources', 'attack', 'spells', 'survival', 'shop', 'discounts', 'fortune'] },
        compare_goals: { type: 'boolean', description: 'Set true to compare all six goal routes at the given point budget.' },
      },
    },
  },
  {
    name: 'pve_verified_clears',
    description: 'Look up verified N5 winning replay examples for a hero: opening souvenir, first 6 skill levels, purchase timeline, end inventory, Cogliacci casts, and boss-contact equipment with sockets & eldritch penalties. Always other players’ examples unless matched to the reviewed run.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Midway hero key or name (defaults to current hero).' },
        souvenir: { type: 'string', description: 'Optional opening souvenir key to filter examples.' },
        boss: { type: 'string', enum: ['pugna', 'tidehunter', 'life_stealer', 'sven', 'lich', 'morphling', 'cogliacci'] },
        include_sockets: { type: 'boolean', description: 'Include per-boss equipped items, socket augments, eldritch penalties, direct boss damage and item activations.' },
      },
    },
  },
  {
    name: 'pve_run_inspection',
    description: 'Inspect the currently attached player run for review: public scoreboard/parsed boss log, replay-verified difficulty & boss-contact equipment/sockets (if verified or live-parsed), live .dem replay summary (if parsed), optional Midway Stats souvenir log, player self-reported stage/notes, the mixed-difficulty community popularity sample, and the N5-only sample (runs and wins per opening souvenir) when available.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        boss: { type: 'string', enum: ['pugna', 'tidehunter', 'life_stealer', 'sven', 'lich', 'morphling', 'cogliacci'] },
        include_teammates: { type: 'boolean', description: 'Include the other 3 teammates’ items, levels, deaths and boss damage from the match record.' },
      },
    },
  },
  {
    name: 'pve_replay_boss_audit',
    description: 'Inspect live parsed .dem replay telemetry for boss fights in the attached run: verified numeric difficulty from GameRules, exact boss-contact items/sockets/eldritch penalties, direct boss damage dealt & taken by inflictor (with damage types), defensive item activations in each boss window, and Cogliacci box/clown damage & opening casts.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Hero key or name (defaults to the reviewed hero).' },
        boss: { type: 'string', enum: ['pugna', 'tidehunter', 'life_stealer', 'sven', 'lich', 'morphling', 'cogliacci'] },
      },
    },
  },
  {
    name: 'pve_replay_death_audit',
    description: 'Inspect live parsed .dem replay deaths for a hero in the attached run: exact clock, killer, fatal ability & damage type, 5-second incoming damage burst, pre-death HP & control states, and defensive saves (BKB, Eul’s/Wind Waker, Blink, Force Staff/Pike, etc.) that were off cooldown immediately before death.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Hero key or name (defaults to the reviewed hero).' },
        boss: { type: 'string', enum: ['pugna', 'tidehunter', 'life_stealer', 'sven', 'lich', 'morphling', 'cogliacci'] },
      },
    },
  },
];

/** Human-readable step label for SSE `{ step: { tool, args, about } }`. */
export function aboutOfMidwayTool(tool, args, lang) {
  const L = (v) => nameOf(v, lang);
  const heroKey = resolveMidwayHero(args?.hero, null);
  const heroName = heroKey ? L(book.heroFor(heroKey)) : null;
  if (tool === 'pve_hero_guide') return heroName;
  if (tool === 'pve_souvenir_compare') {
    const names = Array.isArray(args?.souvenirs)
      ? args.souvenirs.map(resolveMidwaySouvenir).filter(Boolean).slice(0, 3).map((k) => L(catalog.souvenirs[k]))
      : [];
    return names.length ? names.join(' / ') : heroName;
  }
  if (tool === 'pve_items_and_augments') {
    if (args?.counter_tool && args.counter_tool !== 'all' && Object.hasOwn(counters, args.counter_tool)) {
      return L(counters[args.counter_tool].name);
    }
    return args?.item_or_component || args?.augment_query || heroName;
  }
  if (tool === 'pve_encounter_math') {
    if (args?.move && Object.hasOwn(drills, args.move)) return drills[args.move][lang]?.title ?? drills[args.move].en.title;
    if (args?.boss === 'cogliacci') return L(combat.cogliacci);
    if (args?.boss && Object.hasOwn(encounters, args.boss)) {
      const b = encounters[args.boss];
      const atk = b.attacks.find((a) => a.key === args.attack);
      return atk ? `${L(b.name)} · ${L(atk.cue)}` : L(b.name);
    }
    if (args?.room && Object.hasOwn(rooms, args.room)) return L(rooms[args.room].name);
    if (args?.stage && Object.hasOwn(stages, args.stage)) return L(stages[args.stage]);
    return null;
  }
  if (tool === 'pve_squad_analysis') {
    const list = Array.isArray(args?.heroes)
      ? args.heroes.map((h) => resolveMidwayHero(h, null)).filter(Boolean).map((k) => L(book.heroFor(k)))
      : [];
    return list.length ? list.slice(0, 4).join(' · ') : null;
  }
  if (tool === 'pve_exchange_planner') {
    const pts = Number.isInteger(args?.points) ? `${args.points} ${L(labels.points)}` : null;
    const goal = args?.goal && Object.hasOwn(exchange.goals, args.goal) ? L(exchange.goals[args.goal]) : null;
    return [pts, goal].filter(Boolean).join(' · ') || L(labels.points);
  }
  if (tool === 'pve_verified_clears') return heroName ? `${heroName} · N5` : 'N5';
  if (tool === 'pve_run_inspection') return args?.boss ? (args.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[args.boss]?.name)) : null;
  if (tool === 'pve_replay_boss_audit') return args?.boss ? (args.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[args.boss]?.name)) : (heroName ? `${heroName} · .dem` : '.dem');
  if (tool === 'pve_replay_death_audit') return heroName ? `${heroName} · ${L(labels.deaths)}` : L(labels.deaths);
  return null;
}

/**
 * Execute one Midway lookup tool deterministically (pure, no network or clock).
 * @param {string} name
 * @param {Record<string, any>} args
 * @param {{ body: any, match?: any, sample?: any, n5?: any, trace?: any }} ctx
 */
export function runMidwayTool(name, args = {}, ctx) {
  const { body, match = null, sample = null, n5 = null, trace = null } = ctx;
  const lang = body.lang;
  const L = (v) => nameOf(v, lang);
  const itemName = (k) => kit.target('i-' + k, lang);
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};

  /**
   * The N5-only sample as a reference: each opening souvenir's runs and wins at N5, next to the hero's own.
   * Loaded for the selected hero only; for another hero, a stale or an unread sample there is none (null),
   * which is "not known here", not "no data exists".
   */
  const n5Reference = (heroKey) => {
    if (heroKey !== body.hero || !n5?.data || n5.stale) return null;
    const d = n5.data;
    const pct = (wins, runs) => Math.round((wins / runs) * 100);
    const route = plans[heroKey].souvenirs;
    const rows = d.opening?.rows ?? [];
    const reference = {
      source: 'Midway Stats',
      difficulty: 'N5 only',
      window: `${d.since} – ${d.updated.slice(0, 10)}`,
      hero_runs: d.runs,
      hero_wins: d.wins,
      hero_win_rate_pct: pct(d.wins, d.runs),
      opening_souvenirs: rows.length ? rows.map((r) => ({
        name: L(catalog.souvenirs[r.key]),
        runs: r.runs,
        wins: r.wins,
        win_rate_pct: pct(r.wins, r.runs),
        vs_hero_rate: { above: 'above', below: 'below', level: 'within sampling noise' }[rateSide(r.wins, r.runs, d.wins, d.runs)] ?? null,
        // Whose recommendation: this site's own hand-written guide, not the game's and not the sample's.
        dota2ai_guide_pick: route[0] === r.key ? 'first pick' : route[1] === r.key ? 'alternative' : 'neither',
      })) : null,
      note: `A row is the runs won among the N5 runs whose ${L(book.heroFor(heroKey))} started with that souvenir. vs_hero_rate sets the row's 95% interval against the hero's own rate. dota2ai_guide_pick is this site's own guide (active_opening / other_opening), written by hand before this sample existed; the game recommends nothing. Players choose their start and teams differ: an association with its own sample size, not proof of cause. Souvenirs with fewer than ${N5_MIN_RUNS} runs are not listed. Only the opening is sampled: what a run ends with depends on how long it lasted.`,
    };
    const evidence = rows.length ? {
      kind: 'sample',
      label: `Midway Stats · ${L(labels.n5Sample)}`,
      detail: [`${L(book.heroFor(heroKey))} ${d.wins}/${d.runs}`, reference.window, ...rows.slice(0, 6).map((r) => `${L(catalog.souvenirs[r.key])} ${r.wins}/${r.runs}`)].join(' · '),
    } : null;
    return { reference, evidence };
  };

  if (name === 'pve_hero_guide') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey) return { error: 'unknown_hero', gaps: ['hero_not_in_midway_31_roster'] };
    const heroMeta = book.heroFor(heroKey);
    const plan = plans[heroKey];
    const roll = heroKey === body.hero ? (body.roll ?? []) : [];
    const buildArg = typeof safeArgs.build === 'string' ? resolveMidwaySouvenir(safeArgs.build) : (heroKey === body.hero ? body.loadout?.shared : null);
    const loadout = book.loadoutFor(heroKey, roll, buildArg);
    const g = book.guideFor(heroKey, lang, Boolean(loadout.active));
    const gAlt = book.guideFor(heroKey, lang, !loadout.active);
    const activeSouvenirKey = plan.souvenirs[loadout.active];
    const altSouvenirKey = plan.souvenirs[loadout.active ? 0 : 1];
    const activeItems = loadout.active ? plan.alternative : plan.items;
    const fit = defense[heroKey];
    const tierKey = tiers[heroMeta.tier - 1];
    const pool = catalog.roster[heroKey];
    const evidence = [
      { kind: 'guide', label: `${g.hero} · ${loadout.active ? g.pivot : g.primary}`, detail: loadout.active ? g.alternate : g.opening },
      { kind: 'guide', label: `${g.hero} · ${L(labels.build)}`, detail: `${g.items.join(' → ')} (${g.parts.join(' + ')})` },
    ];
    const n5Ref = n5Reference(heroKey);
    if (n5Ref?.evidence) evidence.push(n5Ref.evidence);
    return attachEv({
      ref: `midway:hero:${heroKey}`,
      hero: g.hero,
      hero_key: heroKey,
      role: g.role,
      execution_tier: L(labels[tierKey]),
      execution_tier_note: g.challenge,
      core_stat_track: loadout.core,
      active_opening: {
        key: activeSouvenirKey,
        name: L(catalog.souvenirs[activeSouvenirKey]),
        is_alternate: Boolean(loadout.active),
        early_unlock: nameOf(catalog.early[activeSouvenirKey], lang) ?? null,
        in_game_tooltip: souvenirCatalog.textFor(activeSouvenirKey, lang),
        play_tip: loadout.active ? g.alternate : g.opening,
      },
      other_opening: {
        key: altSouvenirKey,
        name: L(catalog.souvenirs[altSouvenirKey]),
        early_unlock: nameOf(catalog.early[altSouvenirKey], lang) ?? null,
        in_game_tooltip: souvenirCatalog.textFor(altSouvenirKey, lang),
        play_tip: loadout.active ? g.opening : g.alternate,
      },
      skill_plan: g.skillPlan,
      recommended_items: g.items,
      antique_recipe: { antique: g.items[2], parts: g.parts },
      alternate_items: gAlt.items,
      recommended_augments: plan.augments[loadout.active].map((id) => formatAugment(id, lang)),
      souvenir_augment: formatAugment(plan.specials[loadout.active], lang),
      personal_defense: {
        tool: fit.tool,
        name: L(counters[fit.tool].name),
        tip: L(fit.tip),
        timing: kit.timing(fit.tool, activeItems[1], lang),
        availability: kit.availability(heroKey, fit.tool, lang),
        offer_upgrade: kit.offerUpgrade(heroKey, fit.tool, lang) || null,
      },
      finale_role: g.boss,
      escape_tool: g.escape,
      rescue_aid: g.aid,
      thief_response: g.thief,
      event_shop_pool: pool.store.map(itemName),
      antiques_pool: pool.antiques.map(itemName),
      n5_sample: n5Ref?.reference ?? null,
      ...(heroKey === 'troll_warlord' ? {
        troll_public_report: {
          source: 'midwaymadness.org',
          title: L(combat.trollExample.title),
          detail: L(combat.trollExample.detail),
          limit: L(combat.trollExample.limit),
          items: combat.trollExample.items.map(itemName),
        },
      } : {}),
      gaps: [
        'execution_tier_is_playstyle_demand_not_win_rate', 'limited_shop_offers_are_random_and_cannot_be_locked',
        ...(n5Ref ? [] : ['n5_sample_not_available_for_this_hero_now']),
      ],
    }, evidence);
  }

  if (name === 'pve_souvenir_compare') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey) return { error: 'unknown_hero', gaps: ['hero_not_in_midway_31_roster'] };
    const heroName = L(book.heroFor(heroKey));
    const pool = catalog.roster[heroKey];
    const gaps = [];
    let keys = [];
    if (Array.isArray(safeArgs.souvenirs) && safeArgs.souvenirs.length) {
      for (const raw of safeArgs.souvenirs.slice(0, 8)) {
        const resolved = resolveMidwaySouvenir(raw);
        if (!resolved) gaps.push(`unknown_souvenir:${String(raw).slice(0, 40)}`);
        else if (!keys.includes(resolved)) keys.push(resolved);
      }
    } else if (safeArgs.pool === 'opening') {
      keys = [...pool.opening];
    } else if (safeArgs.pool === 'flex') {
      keys = [...pool.flex];
    } else if (safeArgs.pool === 'all') {
      keys = [...pool.opening, ...pool.flex];
    } else if (heroKey === body.hero && body.roll?.length) {
      keys = [...body.roll];
    } else {
      keys = [...plans[heroKey].souvenirs];
    }
    const items = [];
    const evidence = [];
    for (const key of keys) {
      const info = souvenirCatalog.souvenirFor(key, lang);
      const inOpening = pool.opening.includes(key);
      const inFlex = pool.flex.includes(key);
      const playTip = nameOf(plays[key], lang);
      const tooltipText = info?.text?.replace(/\s*\n+\s*/g, ' ') ?? null;
      items.push({
        key,
        name: L(catalog.souvenirs[key]),
        pool_slot: inOpening ? 'opening' : inFlex ? 'flex' : 'outside_hero_pool',
        in_hero_pool: inOpening || inFlex,
        is_recommended_primary: plans[heroKey].souvenirs[0] === key,
        is_recommended_pivot: plans[heroKey].souvenirs[1] === key,
        early_unlock: info?.early ?? null,
        active: info?.active ?? false,
        cooldown: info?.cooldown ?? null,
        mana: info?.mana ?? null,
        in_game_tooltip: tooltipText,
        stat_rows: info?.rows ?? [],
        souvenir_augments: info?.augments ?? [],
        tactical_play: playTip ?? null,
      });
      if (!inOpening && !inFlex) gaps.push(`souvenir_not_in_${heroKey}_pool:${key}`);
      if (evidence.length < 4) {
        evidence.push({
          kind: 'guide',
          label: `${L(inOpening ? labels.opening : labels.flex)} · ${L(catalog.souvenirs[key])}`,
          detail: [info?.early ? `${L(labels.unlock)} · ${info.early}` : null, tooltipText, playTip].filter(Boolean).join('\n'),
        });
      }
    }
    if (!items.length) gaps.push('no_matching_souvenirs_found');
    return attachEv({
      ref: `midway:souvenirs:${heroKey}:${keys.slice(0, 4).join(',') || 'none'}`,
      hero: heroName,
      opening_pool_size: pool.opening.length,
      flex_pool_size: pool.flex.length,
      souvenirs: items,
      gaps,
    }, evidence);
  }

  if (name === 'pve_items_and_augments') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey) return { error: 'unknown_hero', gaps: ['hero_not_in_midway_31_roster'] };
    const heroName = L(book.heroFor(heroKey));
    const plan = plans[heroKey];
    const active = heroKey === body.hero ? (body.loadout?.active ?? 0) : 0;
    const secondItem = (active ? plan.alternative : plan.items)[1];
    const evidence = [];
    const gaps = [];
    const out = { ref: `midway:items:${heroKey}`, hero: heroName };

    // 1. Antique recipes (filtered if item_or_component given)
    const allRecipes = book.recipesFor(heroKey, lang);
    const allRecipesEn = book.recipesFor(heroKey, 'en');
    if (typeof safeArgs.item_or_component === 'string' && safeArgs.item_or_component.trim()) {
      const q = safeArgs.item_or_component.trim().toLowerCase();
      const matched = allRecipes.filter((r, i) => (
        [r.key, r.name, ...r.parts, allRecipesEn[i].name, ...allRecipesEn[i].parts]
          .some((s) => s.toLowerCase().includes(q))
      ));
      out.matched_recipes = matched.map((r) => ({ key: r.key, antique: r.name, parts: r.parts }));
      if (!matched.length) gaps.push(`no_antique_recipe_in_${heroKey}_pool_for:${safeArgs.item_or_component.trim().slice(0, 40)}`);
      for (const r of matched.slice(0, 3)) {
        evidence.push({ kind: 'guide', label: r.name, detail: r.parts.join(' + ') });
      }
    } else {
      out.antiques = allRecipes.map((r) => ({ key: r.key, antique: r.name, parts: r.parts }));
    }

    // 2. Counter items
    const requestedCounter = safeArgs.counter_tool;
    const countersToShow = requestedCounter === 'all'
      ? toolKeys
      : requestedCounter && Object.hasOwn(counters, requestedCounter)
        ? [requestedCounter]
        : [defense[heroKey].tool];
    out.defensive_counters = countersToShow.map((k) => {
      const card = counters[k];
      const entry = {
        key: k,
        name: L(card.name),
        use: L(card.use),
        press: L(card.press),
        risk: L(card.risk),
        slot_timing: kit.timing(k, secondItem, lang),
        availability: kit.availability(heroKey, k, lang),
        offer_upgrade: kit.offerUpgrade(heroKey, k, lang) || null,
        is_hero_default_save: defense[heroKey].tool === k,
        ...(defense[heroKey].tool === k ? { hero_save_tip: L(defense[heroKey].tip) } : {}),
      };
      evidence.push({
        kind: 'guide',
        label: `${L(card.name)} · ${L(card.use)}`,
        detail: [entry.press, entry.risk, entry.slot_timing, entry.availability, entry.offer_upgrade, L(combat.offer)].filter(Boolean).join('\n'),
      });
      return entry;
    });

    // 3. Augments (either queried or hero's recommended primary & alternate augments)
    if (typeof safeArgs.augment_query === 'string' && safeArgs.augment_query.trim()) {
      const rawQ = safeArgs.augment_query.trim();
      const q = rawQ.toLowerCase();
      const found = [];
      for (const [id, opt] of Object.entries(augments.options)) {
        if (id === rawQ || opt.key.toLowerCase().includes(q)) {
          found.push(formatAugment(id, lang));
          continue;
        }
        const g = kit.gem(id, lang);
        const gEn = kit.gem(id, 'en');
        if ([g.label, g.skill, g.perk, gEn.label].some((s) => s.toLowerCase().includes(q))) {
          found.push(formatAugment(id, lang));
        }
      }
      out.matched_augments = found.slice(0, 12);
      if (!found.length) gaps.push(`no_augment_matched:${rawQ.slice(0, 40)}`);
    } else {
      out.recommended_augments_primary = {
        souvenir: L(catalog.souvenirs[plan.souvenirs[0]]),
        skill_augments: plan.augments[0].map((id) => formatAugment(id, lang)),
        souvenir_augment: formatAugment(plan.specials[0], lang),
      };
      out.recommended_augments_alternate = {
        souvenir: L(catalog.souvenirs[plan.souvenirs[1]]),
        skill_augments: plan.augments[1].map((id) => formatAugment(id, lang)),
        souvenir_augment: formatAugment(plan.specials[1], lang),
      };
    }

    gaps.push('limited_offers_cannot_be_pinned');
    return attachEv({ ...out, gaps }, evidence.slice(0, 4));
  }

  if (name === 'pve_encounter_math') {
    const heroKey = body.hero;
    const heroName = L(book.heroFor(heroKey));
    const hp = typeof safeArgs.hp === 'number' ? safeArgs.hp : null;
    const red = typeof safeArgs.reduction_pct === 'number' ? safeArgs.reduction_pct : null;
    const evidence = [];
    const gaps = ['single_base_hit_only_excludes_barriers_amplifiers_escalation_repeated_hits_and_dot'];

    // Case A: Specific Cogliacci move drill
    if (safeArgs.move && Object.hasOwn(drills, safeArgs.move)) {
      const moveKey = safeArgs.move;
      const d = book.drillFor(moveKey, heroKey, lang);
      const sv = saves[moveKey];
      const phase = safeArgs.phase === 'encore' ? 'encore' : 'finale';
      const baseHit = Array.isArray(sv.hit) ? sv.hit[phase === 'encore' ? 1 : 0] : (typeof sv.hit === 'number' ? sv.hit : null);
      const survival = (hp != null || red != null)
        ? computeEncounterSurvival({ baseHit, damageType: sv.type, hp, reductionPct: red })
        : null;
      evidence.push({
        kind: 'guide',
        label: `${heroName} · ${L(combat.cogliacci)} · ${d.title}`,
        detail: [d.signal, ...d.steps, d.skill, d.fallback, sv.save ? `${L(counters[sv.tool].name)} · ${L(sv.save)}` : ''].filter(Boolean).join(' '),
      });
      return attachEv({
        ref: `midway:move:${moveKey}:${phase}`,
        boss: L(combat.cogliacci),
        phase: L(stages[phase]),
        move: moveKey,
        title: d.title,
        signal: d.signal,
        steps: d.steps,
        ...(moveKey === 'spotlight' ? { regroup_tip: L(priorities.focus_regroup) } : {}),
        hero_action: `${heroName}: ${d.skill}`,
        fallback: d.fallback,
        replay_check_question: d.check,
        damage_type: sv.type,
        damage_type_label: L(combat[sv.type]),
        base_hit_finale: Array.isArray(sv.hit) ? sv.hit[0] : (typeof sv.hit === 'number' ? sv.hit : null),
        base_hit_encore: Array.isArray(sv.hit) ? sv.hit[1] : (typeof sv.hit === 'number' ? sv.hit : null),
        recommended_counter: L(counters[sv.tool].name),
        save_guidance: L(sv.save),
        ...(survival ? { survival_estimate: survival } : {}),
        ...(phase === 'encore' ? { encore_spotlight_rule: L(priorities.focus_healing) } : {}),
        gaps,
      }, evidence);
    }

    // Case B: Specific Act I/II boss (or Cogliacci overview)
    if (safeArgs.boss === 'cogliacci' || safeArgs.stage === 'finale' || safeArgs.stage === 'encore') {
      const stageKey = safeArgs.stage === 'encore' || safeArgs.phase === 'encore' ? 'encore' : 'finale';
      const g = book.guideFor(heroKey, lang);
      const moves = Object.keys(drills).map((k) => {
        const sv = saves[k];
        return {
          move: k,
          title: drills[k][lang]?.title ?? drills[k].en.title,
          damage_type: sv.type,
          base_hit: sv.hit ?? null,
          counter: L(counters[sv.tool].name),
        };
      });
      evidence.push({ kind: 'guide', label: L(stages[stageKey]), detail: L(tactics[stageKey]) });
      evidence.push({ kind: 'guide', label: `${heroName} · ${L(labels.boss)}`, detail: g.boss });
      return attachEv({
        ref: `midway:stage:${stageKey}`,
        boss: L(combat.cogliacci),
        stage: L(stages[stageKey]),
        stage_tactics: L(tactics[stageKey]),
        hero_role: g.boss,
        hero_escape: g.escape,
        hero_rescue: g.aid,
        hero_thief: g.thief,
        moves,
        gaps,
      }, evidence);
    }

    if (safeArgs.boss && Object.hasOwn(encounters, safeArgs.boss)) {
      const bossKey = safeArgs.boss;
      const row = encounters[bossKey];
      const attacks = row.attacks
        .filter((a) => !safeArgs.attack || a.key === safeArgs.attack)
        .map((a) => {
          const baseHit = typeof a.hit === 'number' ? a.hit : null;
          const survival = (hp != null || red != null)
            ? computeEncounterSurvival({ baseHit, damageType: a.type, hp, reductionPct: red })
            : null;
          if (a.type === 'observed') {
            gaps.push(`${bossKey}_${a.key}:game_file_tags_magical_but_44_replay_hits_were_physical_so_damage_is_unpriced`);
          }
          evidence.push({
            kind: 'guide',
            label: [L(row.name), L(a.cue), `${L(combat[a.type])}${baseHit ? ` · N5 ${L(combat.base)} ${baseHit}` : ''}`].join(' · '),
            detail: [L(a.play), `${L(counters[a.tool].name)} · ${L(a.save)}`].filter(Boolean).join('\n'),
          });
          return {
            key: a.key,
            cue: L(a.cue),
            damage_type: a.type,
            damage_type_label: L(combat[a.type]),
            base_hit_n5: baseHit,
            play: L(a.play),
            counter_tool: a.tool,
            counter_name: L(counters[a.tool].name),
            counter_use: L(counters[a.tool].use),
            counter_press: L(counters[a.tool].press),
            counter_risk: L(counters[a.tool].risk),
            save_timing: L(a.save),
            ...(survival ? { survival_estimate: survival } : {}),
          };
        });
      if (safeArgs.attack && !attacks.length) {
        return { error: 'unknown_attack', boss: L(row.name), available_attacks: row.attacks.map((a) => a.key), gaps: ['attack_key_not_found'] };
      }
      return attachEv({
        ref: `midway:boss:${bossKey}${safeArgs.attack ? ':' + safeArgs.attack : ''}`,
        boss: L(row.name),
        stage: L(stages[row.stage]),
        lead: L(row.lead),
        attacks,
        gaps,
      }, evidence.slice(0, 4));
    }

    // Case C: Active-rotation room lookup
    if (safeArgs.room) {
      const rawR = String(safeArgs.room).trim();
      let roomKey = Object.hasOwn(rooms, rawR) ? rawR : null;
      if (!roomKey) {
        const q = rawR.toLowerCase();
        roomKey = Object.keys(rooms).find((k) => {
          const r = rooms[k];
          return String(r.number) === rawR
            || k.toLowerCase().includes(q)
            || Object.values(r.name).some((v) => v.toLowerCase().includes(q));
        }) ?? null;
      }
      if (!roomKey) {
        return { error: 'unknown_room', gaps: [`room_not_in_active_rotation:${rawR.slice(0, 40)}`] };
      }
      const r = rooms[roomKey];
      evidence.push({ kind: 'guide', label: `${r.number} · ${L(r.name)}`, detail: L(r.play) });
      return attachEv({
        ref: `midway:room:${roomKey}`,
        room_key: roomKey,
        room_number: r.number,
        name: L(r.name),
        play: L(r.play),
        gaps: ['active_rotation_excludes_higher_difficulty_aghanim_route'],
      }, evidence);
    }

    // Case D: Stage overview (rooms / shop / first / second)
    const stageKey = safeArgs.stage && Object.hasOwn(stages, safeArgs.stage) ? safeArgs.stage : 'rooms';
    const stageBosses = Object.entries(encounters)
      .filter(([, row]) => row.stage === stageKey)
      .map(([k, row]) => ({ key: k, name: L(row.name), lead: L(row.lead), attacks: row.attacks.map((a) => a.key) }));
    evidence.push({ kind: 'guide', label: L(stages[stageKey]), detail: L(tactics[stageKey]) });
    return attachEv({
      ref: `midway:stage:${stageKey}`,
      stage: L(stages[stageKey]),
      tactics: L(tactics[stageKey]),
      ...(stageBosses.length ? { bosses: stageBosses } : {}),
      ...(stageKey === 'rooms' ? { active_room_count: Object.keys(rooms).length } : {}),
      gaps: [],
    }, evidence);
  }

  if (name === 'pve_squad_analysis') {
    const rawList = Array.isArray(safeArgs.heroes) && safeArgs.heroes.length
      ? safeArgs.heroes
      : [body.hero, ...(body.squad ?? [])];
    const resolved = [];
    const gaps = [];
    for (const h of rawList.slice(0, 4)) {
      const key = resolveMidwayHero(h, null);
      if (!key) gaps.push(`hero_not_in_midway_roster:${String(h).slice(0, 40)}`);
      else if (!resolved.includes(key)) resolved.push(key);
    }
    if (!resolved.includes(body.hero) && resolved.length < 4) resolved.unshift(body.hero);
    const roleCounts = { front: 0, clear: 0, damage: 0, support: 0 };
    const coreCounts = { attack: 0, spells: 0 };
    const members = resolved.map((key) => {
      const meta = book.heroFor(key);
      const g = book.guideFor(key, lang);
      const fit = defense[key];
      roleCounts[meta.role] += 1;
      coreCounts[meta.core] += 1;
      return {
        key,
        name: g.hero,
        role: L(roles[meta.role]),
        role_key: meta.role,
        core: meta.core,
        execution_tier: L(labels[tiers[meta.tier - 1]]),
        primary_souvenir: g.primary,
        recommended_save: L(counters[fit.tool].name),
        escape: g.escape,
        rescue_aid: g.aid,
        thief_response: g.thief,
      };
    });
    const missingRoles = Object.entries(roleCounts)
      .filter(([, n]) => n === 0)
      .map(([k]) => L(roles[k]));
    const evidence = [
      {
        kind: 'guide',
        label: `${L(labels.team)} · ${members.map((m) => m.name).join(' · ')}`,
        detail: members.map((m) => `${m.name} (${m.role} · ${m.primary_souvenir} · ${m.recommended_save})`).join('\n'),
      },
    ];
    return attachEv({
      ref: `midway:squad:${resolved.join('+')}`,
      squad_size: members.length,
      members,
      role_coverage: Object.fromEntries(Object.entries(roleCounts).map(([k, v]) => [L(roles[k]), v])),
      missing_roles: missingRoles,
      core_split: coreCounts,
      squad_coordination_notes: {
        wave_clear_split: L(priorities.focus_clear),
        boss_vs_adds_split: L(priorities.focus_split),
        rescue_box_coordination: L(priorities.focus_rescue),
        encore_healing_outside_light: L(priorities.focus_healing),
        captain_kill_reservation: L(priorities.focus_captain),
      },
      gaps: [
        ...gaps,
        ...(members.length < 4 ? ['partial_squad_provided_remaining_teammates_unknown'] : []),
        'no_squad_win_rate_data_exists_for_hero_combinations',
      ],
    }, evidence);
  }

  if (name === 'pve_exchange_planner') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey) return { error: 'unknown_hero', gaps: ['hero_not_in_midway_31_roster'] };
    const heroName = L(book.heroFor(heroKey));
    const tree = catalog.exchange;
    const gain = (n) => L(exchange.nodes[n.type]).replace('@', String(n.value));
    const buildArg = typeof safeArgs.build === 'string' ? resolveMidwaySouvenir(safeArgs.build) : (heroKey === body.hero ? body.loadout?.shared : null);
    const loadout = book.loadoutFor(heroKey, heroKey === body.hero ? (body.roll ?? []) : [], buildArg);
    const points = Number.isInteger(safeArgs.points) && safeArgs.points >= 0 && safeArgs.points <= 146
      ? safeArgs.points
      : (body.choice?.points ?? 18);
    const goal = goals.includes(safeArgs.goal) ? safeArgs.goal : (body.choice?.goal ?? 'balanced');

    const formatPlan = (g) => {
      const p = planUpgrades(tree, loadout.core, points, g);
      if (!p) return null;
      return {
        goal: g,
        goal_label: L(exchange.goals[g]),
        reason: L(exchange.reasons[g]),
        core_used: p.core,
        budget_points: points,
        spent_points: p.spent,
        spare_points_held: points - p.spent,
        total_cogs_for_budget: price(tree, points),
        groups: p.groups.map((grp) => ({
          track: grp.path,
          track_label: L(exchange.tracks[grp.path]),
          nodes: grp.first === grp.last ? String(grp.last) : `${grp.first}–${grp.last}`,
          cumulative_points: grp.spent,
          gain_at_stop: gain(tree.paths[grp.path][grp.last - 1]),
        })),
        next_node: p.next ? {
          track: p.next.path,
          track_label: L(exchange.tracks[p.next.path]),
          node_index: p.next.index,
          gain: gain(p.next.node),
          target_total_points: p.next.target,
          additional_points_needed: p.next.target - points,
          additional_cogs_needed: p.next.cogs,
        } : null,
      };
    };

    const primaryPlan = formatPlan(goal);
    const evidence = [];
    if (primaryPlan) {
      const lines = [
        primaryPlan.reason,
        ...primaryPlan.groups.map((grp) => `${grp.cumulative_points} · ${grp.track_label} · ${L(labels.node)} ${grp.nodes} · ${grp.gain_at_stop}`),
        ...(primaryPlan.next_node ? [
          `${L(labels.nextNode)} · ${primaryPlan.next_node.track_label} · ${primaryPlan.next_node.gain} · +${primaryPlan.next_node.additional_points_needed} ${L(labels.points)} · ${primaryPlan.next_node.additional_cogs_needed} ${L(labels.cogs)}`,
        ] : []),
      ];
      evidence.push({
        kind: 'guide',
        label: `${heroName} · ${points} ${L(labels.points)} · ${primaryPlan.goal_label}`,
        detail: lines.join('\n'),
      });
    }

    const trackDetail = safeArgs.track && paths.includes(safeArgs.track)
      ? (() => {
          let sum = 0;
          const nodes = tree.paths[safeArgs.track].map((n, idx) => ({
            node: idx + 1,
            cost: n.cost,
            cumulative_points: (sum += n.cost),
            gain: gain(n),
          }));
          evidence.push({
            kind: 'guide',
            label: `${L(exchange.tracks[safeArgs.track])} · ${L(labels.cumulative)}`,
            detail: nodes.map((n) => `${n.cumulative_points} · ${n.gain}`).join('\n'),
          });
          return { track: safeArgs.track, track_label: L(exchange.tracks[safeArgs.track]), nodes };
        })()
      : null;

    return attachEv({
      ref: `midway:exchange:${heroKey}:${points}:${goal}`,
      hero: heroName,
      plan: primaryPlan,
      ...(safeArgs.compare_goals ? { all_goals_comparison: goals.map(formatPlan).filter(Boolean) } : {}),
      ...(trackDetail ? { track_detail: trackDetail } : {}),
      rules: {
        luck: L(exchange.lessons.luck.body),
        shop: L(exchange.lessons.shop.body),
        offers: L(exchange.lessons.offers.body),
        cogs: L(exchange.lessons.cogs.body),
        total_nodes: 64,
        total_points_max: 146,
        spare_points_policy: 'Unspent spare points are intentionally held toward the next prerequisite node on the chosen route rather than spent on off-plan nodes; resets refund all points.',
      },
      gaps: ['luck_has_no_published_conversion_to_drop_rate_percentage', 'selected_plan_is_hypothetical_not_player_account_state'],
    }, evidence);
  }

  if (name === 'pve_verified_clears') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey) return { error: 'unknown_hero', gaps: ['hero_not_in_midway_31_roster'] };
    const heroName = L(book.heroFor(heroKey));
    const allClears = book.clearsFor(heroKey, lang);
    const wantedSouvenir = safeArgs.souvenir ? resolveMidwaySouvenir(safeArgs.souvenir) : null;
    const filtered = wantedSouvenir ? allClears.filter((r) => r.souvenir === wantedSouvenir) : allClears;
    const rows = filtered.length ? filtered : allClears;
    const gaps = ['these_are_other_players_n5_winning_examples_not_the_current_users_match'];
    if (wantedSouvenir && !filtered.length) {
      gaps.push(`no_verified_clear_in_corpus_matches_souvenir:${wantedSouvenir};showing_available_clears_for_${heroKey}`);
    }
    const evidence = [];
    const examples = rows.map((row) => {
      const fightsRaw = battles[row.id]?.[heroKey] ?? [];
      const fights = (safeArgs.include_sockets || safeArgs.boss)
        ? fightsRaw
            .filter((f) => !safeArgs.boss || f.boss === safeArgs.boss)
            .map((f) => {
              const title = L(encounters[f.boss]?.name ?? combat.cogliacci);
              const eq = kit.equipmentRecord(row, heroName, title, f, lang);
              if (evidence.length < 4) evidence.push({ kind: 'guide', label: eq.label, detail: eq.detail });
              return {
                boss: title,
                boss_key: f.boss,
                first_contact_clock: timeOf(f.time),
                equipment_and_sockets: eq.detail,
                direct_damage: f.damage?.map((d) => ({
                  source: d.source ? kit.target(d.source, lang) : L(combat.other),
                  amount: d.amount,
                })) ?? null,
                item_activations: f.used?.map((u) => ({ clock: timeOf(u.time), item: itemName(u.item) })) ?? null,
              };
            })
        : undefined;
      if (evidence.length < 4) {
        evidence.push({
          kind: 'guide',
          label: [heroName, L(labels.clear), '#' + row.id, row.name].join(' · '),
          detail: [
            ...(row.early ? [`${L(labels.unlock)} · ${row.early}`] : []),
            `${L(labels.levels)} · ${row.skills.slice(0, 6).join(' → ')}`,
            `${L(labels.earlyBuys)} · ${formatTimed(row.opening)}`,
            `${L(labels.inventory)} · ${row.inventory.filter(Boolean).join(' · ')}`,
          ].join('\n'),
        });
      }
      return {
        source_kind: 'guide_example',
        match_id: row.id,
        duration: timeOf(row.duration),
        team: row.team,
        opening_souvenir: row.name,
        opening_souvenir_key: row.souvenir,
        early_unlock: row.early,
        first_six_skills: row.skills.slice(0, 6),
        opening_three_purchases: row.opening.map((p) => ({ clock: timeOf(p.time), item: p.name })),
        shop_log: row.purchases.map((p) => ({ clock: timeOf(p.time), item: p.name })),
        end_inventory: row.inventory.filter(Boolean),
        later_souvenirs: row.later?.map((s) => ({ clock: timeOf(s.time), name: s.name })) ?? null,
        boss_casts: row.casts?.map((c) => ({ clock: timeOf(c.time), skill: c.name })) ?? null,
        ...(fights ? { boss_snapshots: fights } : {}),
      };
    });
    return attachEv({
      ref: `midway:clears:${heroKey}`,
      hero: heroName,
      example_count: examples.length,
      examples,
      gaps,
    }, evidence.slice(0, 4));
  }

  if (name === 'pve_run_inspection') {
    const heroKey = body.hero;
    const heroName = L(book.heroFor(heroKey));
    const run = body.run;
    const evidence = [];
    const gaps = [];

    let reported = null;
    if (run) {
      const difficultyReported = match?.difficulty || trace?.difficulty
        ? null
        : run.difficulty === 'infinite'
          ? L(labels.infinite)
          : run.difficulty;
      const bossRow = run.boss ? encounters[run.boss] : null;
      const moveLabel = run.move
        ? drills[run.move][lang]?.title ?? drills[run.move].en.title
        : L(bossRow?.attacks.find((m) => m.key === run.attack)?.cue);
      const detail = [
        difficultyReported,
        run.stage ? L(stages[run.stage]) : null,
        run.room ? L(rooms[run.room]?.name) : null,
        bossRow ? L(bossRow.name) : null,
        moveLabel,
        run.notes,
      ].filter(Boolean).join(' · ');
      reported = {
        source_kind: 'unverified_player_recollection',
        difficulty_reported: difficultyReported,
        stage: run.stage ? L(stages[run.stage]) : null,
        stage_key: run.stage ?? null,
        room: run.room ? L(rooms[run.room]?.name) : null,
        boss: bossRow ? L(bossRow.name) : null,
        attack_or_move: moveLabel ?? null,
        notes: run.notes || null,
      };
      if (detail) {
        evidence.push({ kind: 'reported', label: L(labels.reported), detail });
      }
    }

    let matchSection = null;
    if (match) {
      const player = match.players.find((p) => p.hero === heroKey);
      const pair = (k, n) => (n == null ? null : `${L(labels[k])} ${n}`);
      const join = (vals) => vals.filter(Boolean).join(' · ');
      const outcomeDetail = join([
        match.win == null ? null : L(match.win ? labels.win : labels.loss),
        match.duration == null ? null : timeOf(match.duration),
      ]);
      const scoreDetail = player
        ? join([pair('level', player.level), pair('deaths', player.deaths), pair('spent', player.spent)])
        : null;
      if (player?.fights?.length) {
        for (const f of player.fights) {
          if (safeArgs.boss) {
            const expectedName = safeArgs.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[safeArgs.boss]?.name);
            if (f.boss !== expectedName && !f.boss.toLowerCase().includes(safeArgs.boss)) continue;
          }
          const d = join([
            pair('dealt', f.dealt),
            pair('taken', f.taken),
            f.deaths && `${L(labels.lastHits)} ${f.deaths.map(timeOf).join(' · ')}`,
          ]);
          if (d) evidence.push({ kind: 'match', label: f.boss, detail: d });
        }
      }
      if (scoreDetail) evidence.push({ kind: 'match', label: heroName, detail: scoreDetail });
      if (outcomeDetail) evidence.push({ kind: 'match', label: L(labels.record), detail: outcomeDetail });
      if (player?.souvenirs?.length) {
        evidence.push({
          kind: 'community',
          label: `Midway Stats · ${L(labels.souvenirs)}`,
          detail: formatTimed(player.souvenirs),
        });
      }

      // Attach verified offline N5 replay battles ONLY when match fingerprint matches an approved clear.
      let verifiedBattles = null;
      const verifiedClear = match.difficulty === 'N5'
        ? book.clearsFor(heroKey, lang).find((r) => r.id === match.id)
        : null;
      if (verifiedClear && battles[match.id]?.[heroKey]) {
        verifiedBattles = battles[match.id][heroKey]
          .filter((f) => !safeArgs.boss || f.boss === safeArgs.boss)
          .map((f) => {
            const title = L(encounters[f.boss]?.name ?? combat.cogliacci);
            const eq = kit.equipmentRecord(verifiedClear, heroName, title, f, lang);
            // Exact label + detail match enables CoachSource's interactive socket Inventory viewer.
            evidence.push({ kind: 'match', label: eq.label, detail: eq.detail });
            const hits = f.damage?.map((d) => ({
              source: d.source ? kit.target(d.source, lang) : L(combat.other),
              amount: d.amount,
            })) ?? null;
            const uses = f.used?.map((u) => ({ clock: timeOf(u.time), item: itemName(u.item) })) ?? null;
            return {
              boss: title,
              boss_key: f.boss,
              first_contact_clock: timeOf(f.time),
              equipment_and_sockets: eq.detail,
              direct_damage: hits,
              item_activations: uses,
            };
          });
      }

      matchSection = {
        outcome: match.win == null ? null : match.win ? 'win' : 'loss',
        duration: match.duration == null ? null : timeOf(match.duration),
        parsed: match.parsed,
        difficulty_verified: match.difficulty ?? trace?.difficulty_label ?? null,
        team: match.players.map((p) => L(book.heroFor(p.hero))),
        my_record: player ? {
          hero: heroName,
          level: player.level,
          deaths: player.deaths,
          gold_spent: player.spent,
          items: player.items,
          skills: player.skills,
          purchases: player.purchases?.map((p) => ({ clock: timeOf(p.time), item: p.name })) ?? null,
          boss_combat_log: player.fights?.map((f) => ({
            boss: f.boss,
            damage_dealt: f.dealt,
            damage_taken: f.taken,
            boss_kill_clocks: f.deaths?.map(timeOf) ?? null,
          })) ?? null,
          box_damage: player.boxDamage,
          clown_damage: player.clownDamage,
          community_souvenirs: player.souvenirs?.map((s) => ({ clock: timeOf(s.time), name: s.name })) ?? null,
        } : null,
        ...(safeArgs.include_teammates ? {
          teammates: match.players
            .filter((p) => p.hero !== heroKey)
            .map((p) => ({
              hero: L(book.heroFor(p.hero)),
              level: p.level,
              deaths: p.deaths,
              gold_spent: p.spent,
              items: p.items,
              boss_combat_log: p.fights?.map((f) => ({ boss: f.boss, damage_dealt: f.dealt, damage_taken: f.taken })) ?? null,
            })),
        } : {}),
        ...(verifiedBattles ? { verified_replay_battles: verifiedBattles } : {}),
      };
    }

    // Live parsed .dem Midway trace (`dota2.ai/midway-trace@1`), clean null when absent.
    let liveTraceSection = null;
    if (isMidwayTrace(trace)) {
      const projected = projectMidwayTrace(trace, heroKey, lang);
      if (projected) {
        const filteredBattles = safeArgs.boss
          ? projected.battles.filter((bf) => bf.boss === safeArgs.boss)
          : projected.battles;
        for (const bf of filteredBattles) {
          const summary = summarizeLiveItems(bf.items, lang);
          if (summary) {
            evidence.push({
              kind: 'match',
              label: `${heroName} · ${bf.boss_name} · ${timeOf(bf.time)} · ${L(combat.snapshot)}`,
              detail: summary,
            });
          }
        }
        liveTraceSection = {
          schema: projected.schema,
          difficulty_verified: projected.difficulty_label,
          difficulty_number: projected.difficulty,
          win: projected.win,
          duration: projected.duration_sec != null ? timeOf(projected.duration_sec) : null,
          attributable_relics: projected.relics.length ? projected.relics.map((r) => ({ name: r.name, clock: r.time != null ? timeOf(r.time) : null })) : null,
          unattributable_relics_count: projected.unattributable_relics_count,
          boss_fights: filteredBattles.map((bf) => ({
            boss: bf.boss_name,
            boss_key: bf.boss,
            contact_clock: bf.contact_t != null ? timeOf(Math.round(bf.contact_t)) : null,
            end_clock: bf.end_t != null ? timeOf(Math.round(bf.end_t)) : null,
            killed: bf.killed,
            hp_at_contact: bf.hp_at_contact,
            max_hp_at_contact: bf.max_hp_at_contact,
            damage_dealt_total: bf.damage_dealt_total,
            damage_taken_total: bf.damage_taken_total,
            deaths_in_fight: bf.deaths_in_fight,
            defensive_uses: bf.used?.map((u) => ({ clock: timeOf(u.time), item: catalog.items[u.item] ? L(catalog.items[u.item]) : u.item })) ?? null,
            equipment_summary: summarizeLiveItems(bf.items, lang) || null,
          })),
          death_summary: projected.deaths ? {
            total_deaths: projected.deaths.total_deaths,
            deaths_with_pre_death_state: projected.deaths.deaths_with_pre_death_state,
            deaths_with_ready_unused_save: projected.deaths.deaths_with_ready_unused_save,
          } : null,
          trace_gaps: projected.gaps,
        };
      }
    }

    let communitySample = null;
    if (sample?.data && !sample.stale) {
      const fmt = (groupKey) => {
        const g = sample.data[groupKey];
        if (!g) return null;
        const from = groupKey === 'opening' ? catalog.souvenirs : catalog.items;
        return {
          total_runs_mixed_difficulty: g.total,
          picks: g.picks.map((p) => ({ name: L(from[p.key]), runs: p.runs })),
        };
      };
      communitySample = {
        source: 'Midway Stats',
        window: `${sample.data.since} – ${sample.data.updated.slice(0, 10)}`,
        note: 'Mixed difficulties; popularity only, cannot measure N5 win rate or causation.',
        opening: fmt('opening'),
        final_items: fmt('final'),
      };
      const opening = sample.data.opening;
      if (opening) {
        evidence.push({
          kind: 'sample',
          label: `Midway Stats · ${L(labels.popularity)}`,
          detail: [heroName, L(labels.souvenirs), communitySample.window, ...opening.picks.map((p) => `${L(catalog.souvenirs[p.key])} ${p.runs}/${opening.total}`)].join(' · '),
        });
      }
    }

    const n5Ref = n5Reference(heroKey);
    if (n5Ref?.evidence) evidence.push(n5Ref.evidence);
    else if (!n5Ref) gaps.push('n5_sample_not_available_for_this_hero_now');

    if (!matchSection?.difficulty_verified && !liveTraceSection?.difficulty_verified) {
      gaps.push('difficulty_unknown_from_public_scoreboard');
    }
    if (!liveTraceSection) {
      gaps.push('no_replay_trace_positioning_camera_vision_or_fatal_ability_unknown');
    } else {
      gaps.push('no_fog_of_war_vision_or_camera_in_replay_trace');
    }
    if (matchSection && !matchSection.parsed) {
      gaps.push('match_not_parsed_boss_damage_and_purchases_unknown');
    }
    gaps.push('box_and_clown_damage_totals_do_not_prove_successful_rescues_or_item_returns');
    gaps.push('direct_boss_damage_may_omit_summons');

    return attachEv({
      ref: `midway:run:${heroKey}`,
      hero: heroName,
      has_match_record: Boolean(matchSection),
      has_live_replay_trace: Boolean(liveTraceSection),
      match: matchSection,
      live_replay_trace: liveTraceSection,
      reported_by_player: reported,
      community_popularity_sample: communitySample,
      n5_sample: n5Ref?.reference ?? null,
      gaps,
    }, evidence.slice(0, 6));
  }

  // ── 9. pve_replay_boss_audit ────────────────────────────────────────────────
  if (name === 'pve_replay_boss_audit') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey) return attachEv({ error: 'unknown_hero', gaps: ['unknown_hero_key'] }, []);
    const hero = book.heroFor(heroKey);
    const heroName = L(hero);
    if (!isMidwayTrace(trace)) {
      return attachEv({
        ref: `midway:replay_boss:${heroKey}`,
        hero: heroName,
        trace_available: false,
        verified_difficulty: null,
        boss_fights: null,
        gaps: ['live_dem_trace_not_parsed'],
      }, []);
    }
    const audit = midwayBossAudit(trace, { hero: heroKey, boss: safeArgs.boss ?? null });
    const evidence = [];
    const bossFights = (audit?.boss_fights ?? []).map((bf) => {
      const title = bf.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[bf.boss]?.name ?? { en: bf.boss });
      const equipSummary = summarizeLiveItems(bf.items, lang);
      if (equipSummary) {
        evidence.push({
          kind: 'match',
          label: `${heroName} · ${title} · ${bf.contact_t != null ? timeOf(Math.round(bf.contact_t)) : '?'} · ${L(combat.snapshot)}`,
          detail: equipSummary,
        });
      }
      if (bf.damage_dealt_total != null || bf.damage_taken_total != null) {
        const parts = [];
        if (bf.damage_dealt_total != null) parts.push(`${L(labels.dealt)} ${bf.damage_dealt_total}`);
        if (bf.damage_taken_total != null) parts.push(`${L(labels.taken)} ${bf.damage_taken_total}`);
        evidence.push({
          kind: 'match',
          label: `${heroName} · ${title} · ${L(combat.damage)}`,
          detail: parts.join(' · '),
        });
      }
      return {
        boss: title,
        boss_key: bf.boss,
        contact_clock: bf.contact_t != null ? timeOf(Math.round(bf.contact_t)) : null,
        end_clock: bf.end_t != null ? timeOf(Math.round(bf.end_t)) : null,
        killed: bf.killed,
        duration_sec: bf.duration_sec,
        hp_at_contact: bf.hp_at_contact,
        max_hp_at_contact: bf.max_hp_at_contact,
        level_at_contact: bf.level_at_contact,
        items: Array.isArray(bf.items)
          ? bf.items.map((it) => ({
              item: catalog.items[it.key] ? L(catalog.items[it.key]) : it.key.replace(/_/g, ' '),
              sockets: it.sockets === null
                ? null
                : it.sockets.map((s) => {
                    if (!s) return null;
                    const r = resolveSocketAugment(s, lang);
                    return {
                      augment: r?.label ?? null,
                      rank: r?.rank ?? null,
                      rarity: r?.rank != null && combat.rarity[r.rank - 1] ? L(combat.rarity[r.rank - 1]) : null,
                      penalty: r?.penalty_label ?? null,
                    };
                  }),
            }))
          : null,
        damage_dealt_total: bf.damage_dealt_total,
        damage_dealt_by_source: bf.damage_dealt_by_source,
        damage_taken_total: bf.damage_taken_total,
        damage_taken_by_source: bf.damage_taken_by_source,
        defensive_uses: bf.defensive_uses?.map((u) => ({
          clock: timeOf(u.time),
          item: catalog.items[u.item] ? L(catalog.items[u.item]) : u.item,
        })) ?? null,
        deaths_in_fight: bf.deaths_in_fight,
        ...(bf.boss === 'cogliacci' ? {
          box_damage: bf.box_damage ?? null,
          clown_damage: bf.clown_damage ?? null,
          opening_casts: bf.opening_casts?.map((c) => ({ clock: timeOf(c.time), ability: c.ability })) ?? null,
        } : {}),
      };
    });
    return attachEv({
      ref: `midway:replay_boss:${heroKey}${safeArgs.boss ? `:${safeArgs.boss}` : ''}`,
      hero: heroName,
      trace_available: true,
      verified_difficulty: audit?.verified_difficulty ?? null,
      difficulty_number: audit?.difficulty_number ?? null,
      win: audit?.win ?? null,
      boss_fights: bossFights,
      gaps: audit?.gaps ?? [],
    }, evidence.slice(0, 6));
  }

  // ── 10. pve_replay_death_audit ──────────────────────────────────────────────
  if (name === 'pve_replay_death_audit') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey) return attachEv({ error: 'unknown_hero', gaps: ['unknown_hero_key'] }, []);
    const hero = book.heroFor(heroKey);
    const heroName = L(hero);
    if (!isMidwayTrace(trace)) {
      return attachEv({
        ref: `midway:replay_deaths:${heroKey}`,
        hero: heroName,
        trace_available: false,
        verified_difficulty: null,
        total_deaths: null,
        deaths: null,
        gaps: ['live_dem_trace_not_parsed'],
      }, []);
    }
    const audit = midwayDeathAudit(trace, { hero: heroKey, boss: safeArgs.boss ?? null });
    const evidence = [];
    const deathsOut = Array.isArray(audit?.deaths) ? audit.deaths.map((d) => {
      const bossName = d.boss ? (d.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[d.boss]?.name ?? { en: d.boss })) : null;
      const readySaves = d.ready_defensive_items
        ? d.ready_defensive_items.map((k) => (catalog.items[k] ? L(catalog.items[k]) : k.replace(/_/g, ' ')))
        : null;
      const detailParts = [
        bossName ?? d.killer ?? null,
        d.fatal_ability ? `${d.fatal_ability}${d.lethal_damage != null ? ` (${d.lethal_damage})` : ''}` : null,
        d.pre_death_hp != null && d.pre_death_max_hp != null ? `HP ${Math.round(d.pre_death_hp)}/${Math.round(d.pre_death_max_hp)}` : null,
        readySaves?.length ? `ready: ${readySaves.join(', ')}` : null,
      ].filter(Boolean);
      if (detailParts.length) {
        evidence.push({
          kind: 'match',
          label: `${heroName} · ${L(labels.deaths)} · ${timeOf(Math.round(d.t))}`,
          detail: detailParts.join(' · '),
        });
      }
      return {
        clock: timeOf(Math.round(d.t)),
        boss: bossName,
        boss_key: d.boss,
        fatal_ability: d.fatal_ability,
        lethal_damage: d.lethal_damage,
        damage_type: d.damage_type,
        pre_death_hp: d.pre_death_hp != null ? Math.round(d.pre_death_hp) : null,
        pre_death_max_hp: d.pre_death_max_hp != null ? Math.round(d.pre_death_max_hp) : null,
        pre_death_controls: d.pre_death_controls,
        ready_defensive_items: readySaves,
        state_sample_gap_sec: d.state_sample_gap_sec,
        recent_damage: d.recent_damage.map((e) => ({
          clock: timeOf(Math.round(e.t)),
          ability: e.inflictor,
          amount: e.amount,
          damage_type: e.damage_type,
        })),
      };
    }) : null;
    return attachEv({
      ref: `midway:replay_deaths:${heroKey}${safeArgs.boss ? `:${safeArgs.boss}` : ''}`,
      hero: heroName,
      trace_available: true,
      verified_difficulty: audit?.verified_difficulty ?? null,
      total_deaths: audit?.total_deaths ?? null,
      deaths_with_pre_death_state: audit?.deaths_with_pre_death_state ?? null,
      deaths_with_ready_unused_save: audit?.deaths_with_ready_unused_save ?? null,
      deaths: deathsOut,
      gaps: audit?.gaps ?? [],
    }, evidence.slice(0, 6));
  }

  return { error: `unknown_tool:${name}` };
}
