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
  midwayTeamAudit,
  selectLatestMidwayBossFight,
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
  inrun,
  kit,
  labels,
  n5Meta,
  names,
  plays,
  priorities,
  rooms,
  rosterMeta,
  saves,
  souvenirs as souvenirCatalog,
  tactics,
} from './data.js';
import { goals, paths, planUpgrades, price } from './exchange.js';
import { finalStage, nameOf, roles, stages, tiers, timeOf } from './guide.js';
import { myRunsAnswer } from './history.js';
import { N5_MIN_RUNS, rankN5Heroes, rateSide } from './n5.js';
import {
  COGLIACCI_HP_SAMPLE_N,
  COGLIACCI_VERIFIED_HP,
  FARM_BRIDGE_SELL_KEYS,
  TEAM_AURA_KEYS,
  VERIFIED_CLEARS_SAMPLE_N,
} from './n5Meta.js';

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
 * The game's own name for an event unit, ability or item (`names.json`, built by scripts/midway-names.mjs from the
 * game's files): in the reader's language where the files carry it, in English otherwise. Null when the files do not
 * name the key — the caller then shows the key itself, which is all there is.
 * @param {'units' | 'abilities' | 'items'} kind
 */
function officialName(kind, key, lang) {
  const table = names?.[kind];
  return table && Object.hasOwn(table, key) ? nameOf(table[key], lang) : null;
}

/** The name of an ability key: the hero ability the repository knows, else what the game's files call it. */
function abilityNameOf(key, lang) {
  const known = abilityMetaMap().bySlug.get(key);
  return known ? nameOf(known, lang) : officialName('abilities', key, lang);
}

/**
 * Normalize a combat-log damage source (`sniper_assassinate`, `item_force_staff`,
 * `item_dark_carnival_relic_...`, or `null`) into a `BattleView`-compatible `{ source, label }`
 * so cataloged items/souvenirs/abilities resolve via `target(source, lang)` and uncataloged
 * sources carry a clean human-readable `label` fallback (never `undefined`).
 */
function normalizeLiveDamageSource(rawSource, lang) {
  // `dota_unknown` is the combat log naming no source: the row is shown as one without a named source.
  if (rawSource == null || rawSource === '' || rawSource === 'dota_unknown') return { source: null, label: null, known: false };
  const s = String(rawSource);
  const L = (v) => nameOf(v, lang);
  /** A name the data holds, else the key as text (`known: false`): all there is for a source nothing names. */
  const named = (name, keyText) => (name ? { source: null, label: name, known: true } : { source: null, label: keyText.replace(/_/g, ' '), known: false });
  if (s.startsWith('item_dark_carnival_relic_')) {
    const k = s.slice('item_dark_carnival_relic_'.length);
    if (Object.hasOwn(catalog.souvenirs, k)) return { source: `s-${k}`, label: L(catalog.souvenirs[k]), known: true };
    return named(officialName('items', s.slice('item_'.length), lang), k);
  }
  if (s.startsWith('item_')) {
    const k = s.slice(5);
    if (Object.hasOwn(catalog.items, k)) return { source: `i-${k}`, label: L(catalog.items[k]), known: true };
    if (Object.hasOwn(catalog.parts, k)) return { source: `i-${k}`, label: L(catalog.parts[k]), known: true };
    const ref = referenceItemNames();
    return named(Object.hasOwn(ref, k) ? L(ref[k]) : officialName('items', k, lang), k);
  }
  if (Object.hasOwn(catalog.souvenirs, s)) return { source: `s-${s}`, label: L(catalog.souvenirs[s]), known: true };
  const { bySlug, skillIdByEn } = abilityMetaMap();
  const ab = bySlug.get(s);
  if (ab) {
    const skillId = ab.en ? skillIdByEn.get(ab.en.toLowerCase()) : null;
    if (skillId && Object.hasOwn(catalog.skills, skillId)) {
      return { source: `a-${skillId}`, label: L(catalog.skills[skillId]), known: true };
    }
    return { source: null, label: L(ab), known: true };
  }
  return named(officialName('abilities', s, lang), s);
}

/**
 * A fight's damage rows as the trace keeps them (`{ source: <key>, amount, … }`), each with the `name` its source
 * goes by where one is known. A row whose source is not named anywhere keeps its key alone.
 */
function namedSources(rows, lang) {
  if (!Array.isArray(rows)) return rows;
  return rows.map((row) => {
    const { label, known } = normalizeLiveDamageSource(row?.source, lang);
    return known && label ? { ...row, name: label } : row;
  });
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

let _refItems = null;
function referenceItemNames() {
  if (_refItems) return _refItems;
  try {
    _refItems = loadDataJson('reference/data/names.json').items ?? {};
  } catch {
    _refItems = {};
  }
  return _refItems;
}

function resolveItemLabel(key, lang) {
  if (!key) return '';
  const L = (v) => nameOf(v, lang);
  if (Object.hasOwn(catalog.items, key)) return L(catalog.items[key]);
  if (Object.hasOwn(catalog.parts, key)) return L(catalog.parts[key]);
  const ref = referenceItemNames();
  if (Object.hasOwn(ref, key)) return L(ref[key]);
  // A souvenir as the replay names it, then the event's own items the catalog does not list.
  const relic = String(key).startsWith('dark_carnival_relic_') ? String(key).slice('dark_carnival_relic_'.length) : null;
  if (relic && Object.hasOwn(catalog.souvenirs, relic)) return L(catalog.souvenirs[relic]);
  return officialName('items', String(key), lang) ?? String(key).replace(/_/g, ' ');
}

const MIDWAY_UNIT_LABELS = {
  npc_dota_boss_cogliacci: { en: 'Cogliacci', zh: '科里奥克奇（木偶王）', ru: 'Кольяччи', es: 'Cogliacci' },
  npc_dota_cogliacci_summon_box: { en: 'Cogliacci Rescue Box', zh: '木偶王囚笼箱', ru: 'Коробка Кольяччи', es: 'Caja de Cogliacci' },
  npc_dota_cogliacci_box_clown: { en: 'Cogliacci Box Clown', zh: '盒中小丑', ru: 'Клоун из коробки', es: 'Payaso de caja' },
  npc_dota_cosmic_roshan: { en: 'Cosmic Roshan', zh: '寰宇肉山', ru: 'Космический Рошан', es: 'Roshan cósmico' },
  npc_dota_dark_carnival_cosmic_horror: { en: 'Cosmic Horror', zh: '寰宇畸兽', ru: 'Космический ужас', es: 'Horror cósmico' },
  npc_dota_pugna_automaton: { en: 'Pugna', zh: '帕格纳', ru: 'Пугна', es: 'Pugna' },
  npc_dota_tidehunter_automaton: { en: 'Tidehunter', zh: '潮汐猎人', ru: 'Тайдхантер', es: 'Tidehunter' },
  npc_dota_life_stealer_automaton: { en: 'Lifestealer', zh: '噬魂鬼', ru: 'Лайфстилер', es: 'Lifestealer' },
  npc_dota_sven_automaton: { en: 'Sven', zh: '斯温', ru: 'Свен', es: 'Sven' },
  npc_dota_lich_automaton: { en: 'Lich', zh: '巫妖', ru: 'Лич', es: 'Lich' },
  npc_dota_morphling_automaton: { en: 'Morphling', zh: '变体精灵', ru: 'Морфлинг', es: 'Morphling' },
};

const MIDWAY_ABILITY_LABELS = {
  dark_carnival_roshan_grab_and_throw: { en: 'Roshan Grab & Throw', zh: '肉山抓投', ru: 'Бросок Рошана', es: 'Agarre y lanzamiento de Roshan' },
  sven_automaton_cleave_wave: { en: 'Sven Cleave Wave', zh: '斯温剑气波', ru: 'Волна разрубания Свена', es: 'Onda de hendidura de Sven' },
  sven_great_cleave: { en: 'Great Cleave', zh: '巨力挥击', ru: 'Great Cleave', es: 'Gran hendidura' },
  sven_storm_bolt: { en: 'Storm Hammer', zh: '风暴之拳', ru: 'Storm Hammer', es: 'Martillo de tormenta' },
  cogliacci_wheel: { en: 'Cogliacci Wheel', zh: '木偶王滚轮', ru: 'Колесо Кольяччи', es: 'Rueda de Cogliacci' },
};

/** Humanize a Dark Carnival unit name into 4-language display text (never exposing raw `npc_dota_*`). */
export function humanizeMidwayUnit(unit, lang) {
  if (!unit || typeof unit !== 'string') return null;
  const L = (v) => nameOf(v, lang);
  if (Object.hasOwn(MIDWAY_UNIT_LABELS, unit)) return L(MIDWAY_UNIT_LABELS[unit]);
  if (unit.startsWith('npc_dota_hero_')) {
    const key = unit.slice('npc_dota_hero_'.length);
    const h = book.heroFor(key);
    if (h) return L(h);
  }
  // What the game shows on the unit's health bar, where its files name it.
  const official = officialName('units', unit, lang);
  if (official) return official;
  return unit
    .replace(/^npc_dota_(?:dark_carnival_|creature_)?/, '')
    .replace(/_automaton$/, '')
    .replace(/_/g, ' ')
    .trim() || null;
}

/** Humanize a combat-log ability/inflictor name into readable localized display text. */
export function humanizeMidwayAbility(ability, lang) {
  if (!ability || typeof ability !== 'string' || ability === 'dota_unknown') return null;
  const L = (v) => nameOf(v, lang);
  if (Object.hasOwn(MIDWAY_ABILITY_LABELS, ability)) return L(MIDWAY_ABILITY_LABELS[ability]);
  if (ability.startsWith('item_')) return resolveItemLabel(ability.slice(5), lang);
  const named = abilityNameOf(ability, lang);
  if (named) return named;
  return ability
    .replace(/^(?:dark_carnival_|npc_dota_)/, '')
    .replace(/_/g, ' ')
    .trim() || null;
}

function summarizeLiveItems(items, lang) {
  const L = (v) => nameOf(v, lang);
  if (!Array.isArray(items) || !items.length) return '';
  return items.map((item) => {
    const itemLabel = resolveItemLabel(item.key, lang);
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
  const rawTeamAudit = midwayTeamAudit(trace);
  const teamAuditOut = rawTeamAudit ? {
    team_boss_damage_dealt: rawTeamAudit.team_boss_damage_dealt,
    observed_team_boss_damage_dealt: rawTeamAudit.observed_team_boss_damage_dealt,
    boss_progression: rawTeamAudit.boss_progression.map((bp) => ({
      boss: bp.boss,
      boss_name: bp.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[bp.boss]?.name ?? { en: bp.boss }),
      contact_clock: bp.contact_t != null ? timeOf(Math.round(bp.contact_t)) : null,
      killed: bp.killed,
      duration_sec: bp.duration_sec,
      team_deaths: bp.team_deaths,
    })),
    heroes: rawTeamAudit.heroes.map((h) => {
      const meta = book.heroFor(h.hero);
      const ls = h.latest_boss_sockets;
      const formatPenalties = (ids) => (Array.isArray(ids)
        ? ids.map((pid) => {
            const g = kit.gem(pid, lang);
            return g && !g.unknown ? g.perk : `#${pid}`;
          })
        : null);
      const penaltyLabels = ls ? formatPenalties(ls.penalty_ids) : null;
      const observedPenaltyLabels = ls ? formatPenalties(ls.observed_penalty_ids) : null;
      return {
        slot: h.slot,
        hero: h.hero,
        hero_name: meta ? L(meta) : h.hero,
        role: meta ? L(roles[meta.role]) : null,
        total_boss_damage_dealt: h.total_boss_damage_dealt,
        observed_boss_damage_dealt: h.observed_boss_damage_dealt,
        boss_damage_fights_observed: h.boss_damage_fights_observed,
        boss_fights_total: h.boss_fights_total,
        boss_damage_share_pct: h.boss_damage_share_pct,
        total_boss_damage_taken: h.total_boss_damage_taken,
        observed_boss_damage_taken: h.observed_boss_damage_taken,
        total_deaths: h.total_deaths,
        ready_saves_telemetry_complete: h.ready_saves_telemetry_complete,
        deaths_with_ready_unused_save: h.deaths_with_ready_unused_save,
        observed_deaths_with_ready_unused_save: h.observed_deaths_with_ready_unused_save,
        defensive_activations: h.defensive_activations,
        box_damage: h.box_damage,
        clown_damage: h.clown_damage,
        has_defensive_save_at_latest_boss: h.has_defensive_save_at_latest_boss,
        held_defensive_saves: h.held_defensive_saves_at_latest_boss
          ? h.held_defensive_saves_at_latest_boss.map((k) => resolveItemLabel(k, lang))
          : null,
        latest_boss_sockets: ls ? {
          boss: ls.boss,
          boss_name: ls.boss === 'cogliacci'
            ? L(combat.cogliacci)
            : L(encounters[ls.boss]?.name ?? { en: ls.boss }),
          total_items: ls.total_items,
          sockets_complete: ls.sockets_complete === true,
          total_sockets: ls.total_sockets,
          empty_sockets: ls.empty_sockets,
          observed_empty_sockets: ls.observed_empty_sockets,
          penalty_count: penaltyLabels ? penaltyLabels.length : null,
          penalties: penaltyLabels,
          observed_penalties: observedPenaltyLabels,
          items_missing_sockets: ls.items_missing_sockets,
        } : null,
      };
    }),
    gaps: rawTeamAudit.gaps,
  } : null;

  const battlesOut = bossAudit
    ? bossAudit.boss_fights.map((bf) => {
        const items = Array.isArray(bf.items)
          ? bf.items.map((it) => ({
              key: it.key,
              label: resolveItemLabel(it.key, lang),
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
      // Hero deaths in the combat log that the scoreboard does not count; null when the trace cannot tell them apart.
      not_counted_as_deaths: deathAudit.not_counted_as_deaths ?? null,
      items: deathAudit.deaths.map((d) => ({
        t: d.t,
        clock: timeOf(Math.round(d.t)),
        boss: d.boss,
        boss_name: d.boss ? (d.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[d.boss]?.name ?? { en: d.boss })) : null,
        killer: d.killer,
        killer_label: humanizeMidwayUnit(d.killer, lang),
        fatal_ability: d.fatal_ability,
        fatal_ability_label: humanizeMidwayAbility(d.fatal_ability, lang),
        lethal_damage: d.lethal_damage,
        damage_type: d.damage_type,
        pre_death_hp: d.pre_death_hp,
        pre_death_max_hp: d.pre_death_max_hp,
        pre_death_controls: d.pre_death_controls,
        ready_defensive_items: d.ready_defensive_items
          ? d.ready_defensive_items.map((k) => ({ key: k, name: resolveItemLabel(k, lang) }))
          : null,
        state_sample_gap_sec: d.state_sample_gap_sec,
        recent_damage: d.recent_damage,
      })),
    } : null,
    team_audit: teamAuditOut,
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
    description: 'Get the real measured Midway of Madness N5 telemetry & Valve-verified profile for a hero (25,790+ real N5 runs): N5 rank, runs & win rate, opening & later souvenirs (with official Valve tooltips, pick%, win% & vs-hero-rate), top 10 endgame items with replay-measured socket counts (2–7 sockets) & observed item-augment placements + Shard/Scepter rates + early shop buys + crafted antiques, per-hero N5 stats for all 4 item-level augments (Augment Amplification, Item Stats, Item Active, Legendary Extra Charge) with Valve rarity traps & hero-matched host items, Lv 1–15 real skill leveling & max order, top 8 socketed augments with Valve rarity scaling, lifesteal/Satanic/Daedalus pool checks, personal defensive active save, Cogliacci escape/rescue/thief tools, and verified Cogliacci boss damage sample.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Midway hero key or name (defaults to the currently selected hero).' },
      },
    },
  },
  {
    name: 'pve_souvenir_compare',
    description: 'Inspect and compare souvenirs from a hero’s pool (or specific dropped souvenirs): official in-game Valve tooltip, stat rows, active/cooldown/mana, level-1 unlock, souvenir augment rarity scaling, tactical play notes, real N5 opening/later runs, pick% & win% telemetry, and automatic deterministic anti-synergy warnings.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Midway hero key or name (defaults to current hero).' },
        souvenirs: {
          type: 'array',
          items: { type: 'string' },
          maxItems: 8,
          description: 'Specific souvenir keys or names to inspect/compare. Omit to use currently selected roll or top N5 opening souvenirs.',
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
    description: 'Look up antique recipes (by antique or component name, with replay-measured socket counts), defensive active counter items (BKB, Eul’s, Blink, Force Staff — press timing, risk, shop pool vs limited offer & upgrade paths), per-hero N5 item-level augment & socket placement strategy (Augment Amplification, Item Stats, Item Active, Legendary Extra Charge + 5–7 socket containers), or real N5 top socketed augments & Valve rarity scaling for this hero.',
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
    description: 'Analyze a 2-to-4 hero Midway squad: role coverage (frontline, wave clear, boss damage, support), missing roles, attack vs spell core split, Captain-kill dependencies, each hero’s rescue/thief/escape tools, and each hero’s own N5 runs, wins and place among the heroes (N5-only sample) when available.',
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
  {
    name: 'pve_replay_team_audit',
    description: 'Inspect all 4 players in a live parsed .dem Midway replay at once: boss progression (reached/killed/wipe), each hero’s direct boss damage share, total deaths, deaths with ready-unused defensive saves, defensive activations, Cogliacci box/clown damage, held defensive saves, empty sockets & eldritch penalties, and squad role gaps.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'pve_breakthrough_plan',
    description: 'Build a concrete 0-to-1 Midway breakthrough plan for players stuck trying to clear N5: top real N5 win-rate heroes across 25,445+ runs (overall and by role), balanced 4-hero high-win-rate starter squads, Strange Exchange balanced + extra-lives point allocations (for the user’s selected budget, e.g. 40 or 80 points), stage/boss/Cogliacci Finale & Encore survival checklists with key drills, current hero real N5 data + verified clear reference, and (when a run or live .dem trace is attached) a factual diff against verified clears.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Optional hero key or name (defaults to currently selected hero).' },
        queue: { type: 'string', enum: ['solo', 'party'], description: 'Optional queue mode (solo queue vs party) to tailor solo carry vs team enabler focus.' },
        stuck_stage: { type: 'string', enum: ['rooms', 'shop', 'first', 'second', 'finale', 'encore', 'finale_encore'] },
        stuck_boss: { type: 'string', enum: ['pugna', 'tidehunter', 'life_stealer', 'sven', 'lich', 'morphling', 'cogliacci'] },
        stuck_move: { type: 'string', enum: ['spotlight', 'hooks', 'unicycle', 'knives', 'wheels', 'rescue', 'thief', 'encore'] },
        points: { type: 'integer', minimum: 0, maximum: 146, description: 'Optional current Strange Exchange point budget (0–146) for pre-run progression.' },
      },
    },
  },
  {
    name: 'pve_my_runs',
    description: 'This player’s own Midway runs from their public match record, when they have bound a Steam account on the page: runs, wins and losses per hero, the heroes they have tried and never won with, and the latest runs of one hero (date, result, length, deaths) — and for a run whose replay is already parsed, its difficulty, each boss met and whether it fell, and their deaths in and outside the boss fights. The public record has no difficulty. With or without an account it also gives their N5 checklist when the page sent one (n5_checklist): the heroes they ticked as N5-cleared and those not ticked, each of the latter with its N5-only sample row and their own tally — their own marks, in roster order. Use it when they ask about their own history, which heroes they cannot beat or have left, which to take on next, or whether a loss keeps happening the same way.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Optional hero key or name whose latest runs to list, with what their parsed replays say (defaults to currently selected hero).' },
      },
    },
  },
  {
    name: 'pve_n5_playbook',
    description: 'Look up real measured N5 meta telemetry (25,445+ pure Difficulty 5 runs across all 31 heroes) plus Valve-verified mechanics: Cogliacci’s verified 248,997 HP win condition, all 31 heroes ranked by real N5 win rate with top opening souvenirs & top final items, high-socket antique container & item-level augment mechanics (Item Stats +100%, Augment Amplification +35%, Legendary Extra Item Charge +1), shop/antique lifesteal pool availability (e.g. Hoodwink/Dazzle none, Muerta no Satanic), and measured Cogliacci boss damage from 13 verified N5 clears.',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        hero: { type: 'string', description: 'Optional Midway hero key or name to inspect full measured N5 telemetry & pool checks (defaults to currently selected hero).' },
        role: { type: 'string', enum: ['front', 'clear', 'damage', 'support', 'all'], description: 'Optional role filter for the 31-hero N5 win-rate leaderboard.' },
        focus: { type: 'string', enum: ['overview', 'leaderboard', 'sockets', 'lifesteal', 'hero'], description: 'Optional section focus.' },
      },
    },
  },
  {
    name: 'pve_inrun_decisions',
    description: 'Look up Valve-verified in-run Midway decision facts: the 4 Augment Socket Tools & exact gold costs (Upgrader 1,500g, Extractor 500g, Duplicator 3,125g, Cleanser 625g), the 4 Item-Level Augments & exact rarity scaling traps (Common Augment Amplification = 0%; Extra Item Charge = 0/0/0/+1 Legendary only; Item Stats 25/50/75/100%; Item Active 30/55/80/105%), all 7 Quest NPCs (Pogo, Tubby, Fortuna, Keeno, Bashy, Splashy, Zappy) and 8 Backstage Visitors (Crumpy, Eggmund, Asmodeal, Shifty, Smitty, Recycleseus, Ditto, Doozy), and deterministic Souvenir Anti-Synergy checks (e.g. Gorgon’s Gem + Nothl Spear fatal 0-mana/0-barrier trap, Gorgon’s Gem + Phoenix Ash, Nothl Spear + Fragile Egg, Gatling Core on Encore).',
    input_schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        topic: {
          type: 'string',
          enum: ['all', 'socket_tools', 'item_augments', 'quest_npcs', 'backstage_npcs', 'anti_synergies'],
          description: 'Which in-run decision category to inspect (defaults to "all", or filtered automatically when query/souvenirs are supplied).',
        },
        query: {
          type: 'string',
          description: 'Optional NPC name, socket tool, item augment, or souvenir name/key to filter (e.g. "Recycleseus", "破烂王", "Ditto", "Pogo", "Extra Item Charge", "Gorgon").',
        },
        souvenirs: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of souvenir keys or names held/offered to run deterministic anti-synergy checks against.',
        },
      },
    },
  },
];

/** Human-readable step label for SSE `{ step: { tool, args, about } }`. */
export function aboutOfMidwayTool(tool, args, lang) {
  const L = (v) => nameOf(v, lang);
  const heroKey = resolveMidwayHero(args?.hero, null);
  const heroName = heroKey ? L(book.heroFor(heroKey)) : null;
  if (tool === 'pve_hero_guide' || tool === 'pve_my_runs') return heroName;
  if (tool === 'pve_n5_playbook') {
    const parts = [heroName, args?.role && args.role !== 'all' ? L(roles[args.role]) : null].filter(Boolean);
    return parts.join(' · ') || 'N5 Meta';
  }
  if (tool === 'pve_inrun_decisions') {
    if (args?.query) return String(args.query).slice(0, 40);
    if (Array.isArray(args?.souvenirs) && args.souvenirs.length) {
      const sNames = args.souvenirs.map(resolveMidwaySouvenir).filter(Boolean).slice(0, 3).map((k) => L(catalog.souvenirs[k]));
      if (sNames.length) return sNames.join(' + ');
    }
    const topicLabels = {
      socket_tools: { en: 'Socket tools', zh: '强化工具', ru: 'Инструменты гнёзд', es: 'Herramientas' },
      item_augments: { en: 'Item augments', zh: '装备强化陷阱', ru: 'Усиления предметов', es: 'Mejoras de objeto' },
      quest_npcs: { en: 'Quest NPCs', zh: '任务 NPC', ru: 'Квестовые NPC', es: 'NPC de misión' },
      backstage_npcs: { en: 'Backstage NPCs', zh: '后台 NPC', ru: 'NPC за сценой', es: 'NPC tras bastidores' },
      anti_synergies: { en: 'Anti-synergies', zh: '负协同避坑', ru: 'Анти-синергии', es: 'Antisinergias' },
    };
    return args?.topic && Object.hasOwn(topicLabels, args.topic)
      ? L(topicLabels[args.topic])
      : L({ en: 'In-run NPCs & tools', zh: '局内 NPC 与工具', ru: 'NPC и инструменты', es: 'NPC y herramientas' });
  }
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
  if (tool === 'pve_replay_team_audit') return L(labels.team);
  if (tool === 'pve_breakthrough_plan') {
    const parts = [
      heroName,
      args?.stuck_boss ? (args.stuck_boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[args.stuck_boss]?.name)) : null,
      Number.isInteger(args?.points) ? `${args.points} ${L(labels.points)}` : null,
    ].filter(Boolean);
    return parts.join(' · ') || '0→1 N5';
  }
  return null;
}

/**
 * Execute one Midway lookup tool deterministically (pure, no network or clock).
 * @param {string} name
 * @param {Record<string, any>} args
 * @param {{ body: any, match?: any, sample?: any, n5?: any, n5Heroes?: any, trace?: any, history?: any }} ctx
 *   `history`: the reader's own runs as `readHistory` returns them (null: no account bound).
 */
export function runMidwayTool(name, args = {}, ctx) {
  const { body, match = null, sample = null, n5 = null, n5Heroes = null, trace = null, history = null } = ctx;
  const lang = body.lang;
  const L = (v) => nameOf(v, lang);
  const itemName = (k) => kit.target('i-' + k, lang);
  const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {};

  /**
   * The N5-only sample as a reference: each opening souvenir's runs and wins at N5, next to the hero's own.
   * Loaded for the selected hero only; for another hero, a stale or an unread sample there is none (null),
   * which is "not known here", not "no data exists".
   */
  /**
   * The N5-only table of all heroes as a reference (#800): each hero's runs, wins, rate and place, for the
   * heroes asked about or for all of them. Beside each row stands this site's hand-written execution tier,
   * so the two are not taken for one another. Null when the table is stale or was not read: "not known
   * here". A hero the table has no row for is simply not among the rows.
   * @param {string[] | null} [keys]
   */
  const n5HeroTable = (keys = null) => {
    if (!n5Heroes?.data || n5Heroes.stale) return null;
    const d = n5Heroes.data;
    const ranked = rankN5Heroes(d.heroes).filter((r) => book.heroFor(r.key));
    if (!ranked.length) return null;
    const rows = ranked.filter((r) => !keys || keys.includes(r.key)).map((r) => ({
      hero: L(book.heroFor(r.key)),
      runs: r.runs,
      wins: r.wins,
      win_rate_pct: Math.round((r.wins / r.runs) * 100),
      place: r.rank,
      execution_tier: L(labels[tiers[book.heroFor(r.key).tier - 1]]),
    }));
    const window = `${d.since} – ${d.updated.slice(0, 10)}`;
    const reference = {
      source: 'Midway Stats',
      difficulty: 'N5 only',
      window,
      total_runs: d.runs,
      heroes_with_a_row: ranked.length,
      rows: rows.length ? rows : null,
      note: `A row is the runs won among the N5 runs that hero was in; a run has four heroes, so it is the rate of the teams that had it. place orders the ${ranked.length} heroes with a row by that rate (1 = highest; equal rates share a place). execution_tier is this site's hand-written playstyle demand, not a win rate. Who plays a hero, and with whom, differs: an association with its sample size, not proof of cause. Heroes with fewer than ${N5_MIN_RUNS} runs have no row.`,
    };
    const evidence = rows.length ? {
      kind: 'sample',
      label: `Midway Stats · ${L(labels.n5Heroes)}`,
      detail: [window, ...rows.slice(0, 8).map((r) => `${r.hero} ${r.wins}/${r.runs}`)].join(' · '),
    } : null;
    return { reference, evidence };
  };

  const n5Reference = (heroKey) => {
    if (heroKey !== body.hero || !n5?.data || n5.stale) return null;
    const d = n5.data;
    const pct = (wins, runs) => Math.round((wins / runs) * 100);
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
      })) : null,
      note: `A row is the runs won among the N5 runs whose ${L(book.heroFor(heroKey))} started with that souvenir. vs_hero_rate sets the row's 95% interval against the hero's own rate. Players choose their start and teams differ: an association with its own sample size, not proof of cause. Souvenirs with fewer than ${N5_MIN_RUNS} runs are not listed. Only the opening is sampled here without survivor bias.`,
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
    const heroName = L(heroMeta);
    const summary = n5Meta.heroSummary(heroKey, lang);
    const heroDrills = book.heroDrillsFor(heroKey, lang);
    const fit = defense[heroKey];
    const tierKey = tiers[heroMeta.tier - 1];
    const pool = catalog.roster[heroKey];
    const secondItemKey = summary?.final_items?.[1]?.key ?? summary?.final_items?.[0]?.key ?? null;

    const topOpenings = (summary?.opening_souvenirs ?? []).map((s) => ({
      ...s,
      in_game_tooltip: souvenirCatalog.textFor(s.key, lang),
      play_tip: nameOf(plays[s.key], lang) ?? null,
    }));

    const evidence = [
      { kind: 'guide', label: `${heroName} · ${L(counters[fit.tool].name)}`, detail: `${L(fit.tip)} · ${heroDrills.escape}` },
    ];
    if (summary) {
      evidence.push({
        kind: 'sample',
        label: `${heroName} · N5 #${summary.rank} (${summary.win_rate_pct}%, n=${summary.runs})`,
        detail: [
          summary.window,
          ...topOpenings.slice(0, 4).map((s) => `${s.name} ${s.win_pct}% (${s.runs})`),
        ].join(' · '),
      });
      if (summary.final_items.length) {
        const skUnit = L({ en: 'sockets', zh: '孔', ru: 'гн.', es: 'ran.' });
        evidence.push({
          kind: 'sample',
          label: `${heroName} · ${L(labels.inventory)} (N5)`,
          detail: summary.final_items.slice(0, 6).map((it) => `${it.name}${it.sockets ? ` (${it.sockets}${lang === 'zh' ? '' : ' '}${skUnit})` : ''} ${it.pick_pct}%/${it.win_pct}%`).join(' · '),
        });
      }
      if (summary.item_augments?.length) {
        evidence.push({
          kind: 'sample',
          label: `${heroName} · ${L(combat.itemAugments ?? { en: 'Item-level augments', zh: '装备词条强化', ru: 'Усиления предметов', es: 'Mejoras de objetos' })} (N5)`,
          detail: summary.item_augments.map((a) => `${a.name} ${a.pick_pct != null ? `${a.pick_pct}%/${a.win_pct}%` : a.tiers_display ?? ''}`).join(' · '),
        });
      }
    }
    const n5Ref = n5Reference(heroKey);
    if (n5Ref?.evidence) evidence.push(n5Ref.evidence);
    const n5Place = n5HeroTable([heroKey]);
    const hasPartialCogliacciShare = Boolean(
      summary?.verified_cogliacci_sample
      && summary.verified_cogliacci_sample.share_sample_n < summary.verified_cogliacci_sample.n,
    );
    return attachEv({
      ref: `midway:hero:${heroKey}`,
      hero: heroName,
      hero_key: heroKey,
      role: L(roles[heroMeta.role]),
      execution_tier: L(labels[tierKey]),
      core_stat_track: heroMeta.core,
      n5_meta: summary ? {
        source: 'Midway Stats',
        difficulty: 'N5 only',
        window: summary.window,
        total_n5_runs: summary.total_n5_runs,
        rank: summary.rank,
        runs: summary.runs,
        wins: summary.wins,
        win_rate_pct: summary.win_rate_pct,
        opening_souvenirs: topOpenings,
        later_souvenirs: summary.later_souvenirs,
        final_items: summary.final_items,
        shard: summary.shard,
        scepter: summary.scepter,
        early_buys: summary.early_buys,
        artifacts: summary.artifacts,
        high_socket_items: summary.high_socket_items,
        item_augments: summary.item_augments,
        skills: summary.skills,
        top_augments: summary.top_augments,
        pool_checks: summary.pool_checks,
        verified_cogliacci_sample: summary.verified_cogliacci_sample,
        survivor_bias_note: 'Opening souvenirs are picked at minute 0 (no survivor bias). Final items, later souvenirs, artifacts, and top augments carry survivor bias: players who survive into Act III/Finale naturally finish more endgame items and win more often.',
      } : null,
      personal_defense: {
        tool: fit.tool,
        name: L(counters[fit.tool].name),
        tip: L(fit.tip),
        timing: secondItemKey ? kit.timing(fit.tool, secondItemKey, lang) : null,
        availability: kit.availability(heroKey, fit.tool, lang),
        offer_upgrade: kit.offerUpgrade(heroKey, fit.tool, lang) || null,
      },
      escape_tool: heroDrills.escape,
      rescue_aid: heroDrills.aid,
      thief_response: heroDrills.thief,
      event_shop_pool: pool.store.map(itemName),
      antiques_pool: pool.antiques.map(itemName),
      n5_sample: n5Ref?.reference ?? null,
      n5_heroes: n5Place?.reference ?? null,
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
        'final_items_later_souvenirs_and_augments_carry_survivor_bias',
        'limited_shop_offers_are_random_and_cannot_be_locked',
        ...(hasPartialCogliacciShare ? ['team_damage_share_omitted_when_teammate_boss_damage_is_missing_in_clear'] : []),
        ...(n5Ref ? [] : ['live_n5_sample_not_fetched_using_pinned_n5_meta_snapshot']),
      ],
    }, evidence);
  }

  if (name === 'pve_souvenir_compare') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey) return { error: 'unknown_hero', gaps: ['hero_not_in_midway_31_roster'] };
    const heroName = L(book.heroFor(heroKey));
    const pool = catalog.roster[heroKey];
    const summary = n5Meta.heroSummary(heroKey, lang);
    const openingByKey = new Map((summary?.opening_souvenirs ?? []).map((s) => [s.key, s]));
    const laterByKey = new Map((summary?.later_souvenirs ?? []).map((s) => [s.key, s]));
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
      keys = (summary?.opening_souvenirs ?? []).slice(0, 4).map((s) => s.key);
      if (!keys.length) keys = pool.opening.slice(0, 4);
    }
    const items = [];
    const evidence = [];
    for (const key of keys) {
      const info = souvenirCatalog.souvenirFor(key, lang);
      const inOpening = pool.opening.includes(key);
      const inFlex = pool.flex.includes(key);
      const playTip = nameOf(plays[key], lang);
      const tooltipText = info?.text?.replace(/\s*\n+\s*/g, ' ') ?? null;
      const openStat = openingByKey.get(key) ?? null;
      const laterStat = laterByKey.get(key) ?? null;
      items.push({
        key,
        name: L(catalog.souvenirs[key]),
        pool_slot: inOpening ? 'opening' : inFlex ? 'flex' : 'outside_hero_pool',
        in_hero_pool: inOpening || inFlex,
        n5_opening: openStat ? { runs: openStat.runs, wins: openStat.wins, pick_pct: openStat.pick_pct, win_pct: openStat.win_pct, vs_hero_rate: openStat.vs_hero_rate } : null,
        n5_later: laterStat ? { runs: laterStat.runs, pick_pct: laterStat.pick_pct, win_pct: laterStat.win_pct } : null,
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
        const statNote = openStat ? `N5 ${openStat.win_pct}% (${openStat.runs})` : laterStat ? `N5 ${laterStat.win_pct}% (${laterStat.runs})` : null;
        evidence.push({
          kind: 'guide',
          label: `${L(inOpening ? labels.opening : labels.flex)} · ${L(catalog.souvenirs[key])}${statNote ? ` · ${statNote}` : ''}`,
          detail: [info?.early ? `${L(labels.unlock)} · ${info.early}` : null, tooltipText, playTip].filter(Boolean).join('\n'),
        });
      }
    }
    if (!items.length) gaps.push('no_matching_souvenirs_found');
    const { activeWarnings, pairWatchouts } = inrun.checkAntiSynergies(keys, lang, { includePairWatchouts: true });
    for (const w of activeWarnings.slice(0, 2)) {
      evidence.unshift({
        kind: 'guide',
        label: w.title,
        detail: `${w.reason} ${w.remedy}`,
      });
    }
    return attachEv({
      ref: `midway:souvenirs:${heroKey}:${keys.slice(0, 4).join(',') || 'none'}`,
      hero: heroName,
      hero_n5_win_rate_pct: summary?.win_rate_pct ?? null,
      n5_window: summary?.window ?? null,
      opening_pool_size: pool.opening.length,
      flex_pool_size: pool.flex.length,
      souvenirs: items,
      ...(activeWarnings.length ? { anti_synergy_warnings: activeWarnings } : {}),
      ...(pairWatchouts.length ? { anti_synergy_watchouts: pairWatchouts } : {}),
      gaps,
    }, evidence.slice(0, 6));
  }

  if (name === 'pve_items_and_augments') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey) return { error: 'unknown_hero', gaps: ['hero_not_in_midway_31_roster'] };
    const heroName = L(book.heroFor(heroKey));
    const summary = n5Meta.heroSummary(heroKey, lang);
    const secondItem = summary?.final_items?.[1]?.key ?? summary?.final_items?.[0]?.key ?? null;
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
      out.matched_recipes = matched.map((r) => ({
        key: r.key,
        antique: r.name,
        parts: r.parts,
        sockets: n5Meta.itemSocketsOf(r.key, lang).sockets,
      }));
      if (!matched.length) gaps.push(`no_antique_recipe_in_${heroKey}_pool_for:${safeArgs.item_or_component.trim().slice(0, 40)}`);
      for (const r of matched.slice(0, 3)) {
        evidence.push({ kind: 'guide', label: r.name, detail: r.parts.join(' + ') });
      }
    } else {
      out.antiques = allRecipes.map((r) => ({
        key: r.key,
        antique: r.name,
        parts: r.parts,
        sockets: n5Meta.itemSocketsOf(r.key, lang).sockets,
      }));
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
        slot_timing: secondItem ? kit.timing(k, secondItem, lang) : null,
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

    // 3. Augments (either queried or hero's real N5 top socketed augments)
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
    } else if (summary) {
      out.n5_top_augments = summary.top_augments;
      out.n5_window = summary.window;
      gaps.push('top_augments_carry_survivor_bias');
    }
    if (summary) {
      out.n5_window ??= summary.window;
      out.high_socket_items = summary.high_socket_items;
      out.n5_item_augments = summary.item_augments;
      if (!gaps.includes('top_augments_carry_survivor_bias')) gaps.push('item_augments_carry_survivor_bias');
      if (summary.item_augments.length) {
        evidence.push({
          kind: 'sample',
          label: `${heroName} · ${L({ en: 'Item-level augments', zh: '装备词条强化', ru: 'Усиления предметов', es: 'Mejoras de objetos' })} (N5)`,
          detail: summary.item_augments.map((a) => `${a.name} ${a.pick_pct != null ? `${a.pick_pct}%/${a.win_pct}%` : a.tiers_display ?? ''}`).join(' · '),
        });
      }
    }

    gaps.push('limited_offers_cannot_be_pinned');
    return attachEv({ ...out, gaps }, evidence.slice(0, 5));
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
      const heroDrills = book.heroDrillsFor(heroKey, lang);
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
      evidence.push({ kind: 'guide', label: `${heroName} · ${L(labels.escape)}`, detail: `${heroDrills.escape} / ${heroDrills.aid}` });
      return attachEv({
        ref: `midway:stage:${stageKey}`,
        boss: L(combat.cogliacci),
        stage: L(stages[stageKey]),
        stage_tactics: L(tactics[stageKey]),
        hero_escape: heroDrills.escape,
        hero_rescue: heroDrills.aid,
        hero_thief: heroDrills.thief,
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
      const summary = n5Meta.heroSummary(key, lang);
      const heroDrills = book.heroDrillsFor(key, lang);
      const fit = defense[key];
      const topOpening = summary?.opening_souvenirs?.[0] ?? null;
      roleCounts[meta.role] += 1;
      coreCounts[meta.core] += 1;
      return {
        key,
        name: L(meta),
        role: L(roles[meta.role]),
        role_key: meta.role,
        core: meta.core,
        n5_rank: summary?.rank ?? null,
        n5_win_rate_pct: summary?.win_rate_pct ?? null,
        top_n5_opening: topOpening ? { name: topOpening.name, win_pct: topOpening.win_pct, runs: topOpening.runs } : null,
        recommended_save: L(counters[fit.tool].name),
        escape: heroDrills.escape,
        rescue_aid: heroDrills.aid,
        thief_response: heroDrills.thief,
      };
    });
    const missingRoles = Object.entries(roleCounts)
      .filter(([, n]) => n === 0)
      .map(([k]) => L(roles[k]));
    const evidence = [
      {
        kind: 'guide',
        label: `${L(labels.team)} · ${members.map((m) => m.name).join(' · ')}`,
        detail: members.map((m) => `${m.name} (${m.role}${m.n5_win_rate_pct != null ? ` · N5 ${m.n5_win_rate_pct}%` : ''} · ${m.recommended_save})`).join('\n'),
      },
    ];
    const n5Squad = n5HeroTable(resolved);
    if (n5Squad?.evidence) evidence.push(n5Squad.evidence);
    return attachEv({
      ref: `midway:squad:${resolved.join('+')}`,
      squad_size: members.length,
      members,
      n5_heroes: n5Squad?.reference ?? null,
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
        ...(n5Squad ? [] : ['n5_hero_table_not_available_now']),
      ],
    }, evidence);
  }

  if (name === 'pve_exchange_planner') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey) return { error: 'unknown_hero', gaps: ['hero_not_in_midway_31_roster'] };
    const heroName = L(book.heroFor(heroKey));
    const tree = catalog.exchange;
    const gain = (n) => L(exchange.nodes[n.type]).replace('@', String(n.value));
    const coreTrack = book.heroFor(heroKey).core;
    const points = Number.isInteger(safeArgs.points) && safeArgs.points >= 0 && safeArgs.points <= 146
      ? safeArgs.points
      : (body.choice?.points ?? 40);
    const goal = goals.includes(safeArgs.goal) ? safeArgs.goal : (body.choice?.goal ?? 'balanced');

    const formatPlan = (g) => {
      const p = planUpgrades(tree, coreTrack, points, g);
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
              item: resolveItemLabel(it.key, lang),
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
        damage_dealt_by_source: namedSources(bf.damage_dealt_by_source, lang),
        damage_taken_total: bf.damage_taken_total,
        damage_taken_by_source: namedSources(bf.damage_taken_by_source, lang),
        defensive_uses: bf.defensive_uses?.map((u) => ({
          clock: timeOf(u.time),
          item: resolveItemLabel(u.item, lang),
        })) ?? null,
        deaths_in_fight: bf.deaths_in_fight,
        ...(bf.boss === 'cogliacci' ? {
          box_damage: bf.box_damage ?? null,
          clown_damage: bf.clown_damage ?? null,
          opening_casts: bf.opening_casts?.map((c) => {
            const name = abilityNameOf(c.ability, lang);
            return { clock: timeOf(c.time), ability: c.ability, ...(name ? { name } : {}) };
          }) ?? null,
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
      const killerLabel = humanizeMidwayUnit(d.killer, lang) ?? bossName;
      const abilityLabel = humanizeMidwayAbility(d.fatal_ability, lang);
      const readySaves = d.ready_defensive_items
        ? d.ready_defensive_items.map((k) => resolveItemLabel(k, lang))
        : null;
      const detailParts = [
        killerLabel,
        abilityLabel ? `${abilityLabel}${d.lethal_damage != null ? ` (${d.lethal_damage})` : ''}` : null,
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
        killer_label: killerLabel,
        fatal_ability: d.fatal_ability,
        fatal_ability_label: abilityLabel,
        lethal_damage: d.lethal_damage,
        damage_type: d.damage_type,
        pre_death_hp: d.pre_death_hp != null ? Math.round(d.pre_death_hp) : null,
        pre_death_max_hp: d.pre_death_max_hp != null ? Math.round(d.pre_death_max_hp) : null,
        pre_death_controls: d.pre_death_controls,
        ready_defensive_items: readySaves,
        state_sample_gap_sec: d.state_sample_gap_sec,
        recent_damage: d.recent_damage.map((e) => ({
          clock: timeOf(Math.round(e.t)),
          attacker_label: humanizeMidwayUnit(e.attacker, lang),
          ability: humanizeMidwayAbility(e.inflictor, lang) ?? e.inflictor,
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
      // Whole run, whatever boss was asked for. in_squad_contest: the hero died while the squad's heroes were
      // each on a team of their own, fighting one another. removed_with_no_killer: nothing killed it. The
      // scoreboard counts neither, and neither is in total_deaths or in deaths.
      not_counted_as_deaths: audit?.not_counted_as_deaths ?? null,
      deaths: deathsOut,
      gaps: audit?.gaps ?? [],
    }, evidence.slice(0, 6));
  }

  // ── 11. pve_replay_team_audit ───────────────────────────────────────────────
  if (name === 'pve_replay_team_audit') {
    if (!isMidwayTrace(trace)) {
      return attachEv({
        ref: 'midway:replay_team:none',
        trace_available: false,
        verified_difficulty: null,
        heroes: null,
        boss_progression: null,
        gaps: ['live_dem_trace_not_parsed'],
      }, []);
    }
    const audit = midwayTeamAudit(trace);
    const evidence = [];
    const roleKeysPresent = new Set();
    const heroesOut = (audit?.heroes ?? []).map((h) => {
      const meta = book.heroFor(h.hero);
      if (meta?.role) roleKeysPresent.add(meta.role);
      const hName = meta ? L(meta) : h.hero;
      const ls = h.latest_boss_sockets;
      const formatPenalties = (ids) => (Array.isArray(ids)
        ? ids.map((pid) => {
            const g = kit.gem(pid, lang);
            return g && !g.unknown ? g.perk : `#${pid}`;
          })
        : null);
      const penaltyLabels = ls ? formatPenalties(ls.penalty_ids) : null;
      const observedPenaltyLabels = ls ? formatPenalties(ls.observed_penalty_ids) : null;
      const shownPenalties = penaltyLabels ?? observedPenaltyLabels;
      const unusedSaveLabel = nameOf({ en: 'unused save', zh: '未按保命死亡', ru: 'смерть с готовым сейвом', es: 'muerte sin usar salvavidas' }, lang);
      const penaltyLabel = nameOf({ en: 'penalties', zh: '惩罚词条', ru: 'штрафы', es: 'penalizaciones' }, lang);
      const shownUnusedSaves = h.deaths_with_ready_unused_save ?? h.observed_deaths_with_ready_unused_save;
      const shownDealt = h.total_boss_damage_dealt ?? h.observed_boss_damage_dealt;
      const parts = [
        shownDealt != null
          ? `${L(labels.dealt)} ${shownDealt}${h.boss_damage_share_pct != null ? ` (${h.boss_damage_share_pct}%)` : (h.total_boss_damage_dealt == null ? ` (${h.boss_damage_fights_observed}/${h.boss_fights_total})` : '')}`
          : null,
        h.total_deaths != null ? `${L(labels.deaths)} ${h.total_deaths}` : null,
        shownUnusedSaves != null && shownUnusedSaves > 0
          ? `${unusedSaveLabel} ${shownUnusedSaves}${h.deaths_with_ready_unused_save == null ? '+' : ''}`
          : null,
        shownPenalties?.length ? `${penaltyLabel}: ${shownPenalties.slice(0, 3).join(', ')}` : null,
      ].filter(Boolean);
      if (parts.length) {
        evidence.push({ kind: 'match', label: `${L(labels.team)} · ${hName}`, detail: parts.join(' · ') });
      }
      return {
        hero: hName,
        hero_key: h.hero,
        role: meta ? L(roles[meta.role]) : null,
        total_boss_damage_dealt: h.total_boss_damage_dealt,
        observed_boss_damage_dealt: h.observed_boss_damage_dealt,
        boss_damage_fights_observed: h.boss_damage_fights_observed,
        boss_fights_total: h.boss_fights_total,
        boss_damage_share_pct: h.boss_damage_share_pct,
        total_boss_damage_taken: h.total_boss_damage_taken,
        observed_boss_damage_taken: h.observed_boss_damage_taken,
        total_deaths: h.total_deaths,
        deaths_with_pre_death_state: h.deaths_with_pre_death_state,
        ready_saves_telemetry_complete: h.ready_saves_telemetry_complete,
        deaths_with_ready_unused_save: h.deaths_with_ready_unused_save,
        observed_deaths_with_ready_unused_save: h.observed_deaths_with_ready_unused_save,
        defensive_activations: h.defensive_activations,
        observed_defensive_activations: h.observed_defensive_activations,
        box_damage: h.box_damage,
        clown_damage: h.clown_damage,
        has_defensive_save_at_latest_boss: h.has_defensive_save_at_latest_boss,
        held_defensive_saves_at_latest_boss: h.held_defensive_saves_at_latest_boss
          ? h.held_defensive_saves_at_latest_boss.map((k) => resolveItemLabel(k, lang))
          : null,
        latest_boss_sockets: ls ? {
          boss: ls.boss === 'cogliacci'
            ? L(combat.cogliacci)
            : L(encounters[ls.boss]?.name ?? { en: ls.boss }),
          total_items: ls.total_items,
          sockets_complete: ls.sockets_complete === true,
          total_sockets: ls.total_sockets,
          empty_sockets: ls.empty_sockets,
          observed_empty_sockets: ls.observed_empty_sockets,
          penalty_count: penaltyLabels ? penaltyLabels.length : null,
          penalties: penaltyLabels,
          observed_penalties: observedPenaltyLabels,
          items_missing_sockets: ls.items_missing_sockets,
        } : null,
      };
    });
    const missingRoles = Object.keys(roles)
      .filter((rk) => !roleKeysPresent.has(rk))
      .map((rk) => L(roles[rk]));
    const bossProgression = (audit?.boss_progression ?? []).map((bp) => ({
      boss: bp.boss === 'cogliacci' ? L(combat.cogliacci) : L(encounters[bp.boss]?.name ?? { en: bp.boss }),
      boss_key: bp.boss,
      contact_clock: bp.contact_t != null ? timeOf(Math.round(bp.contact_t)) : null,
      end_clock: bp.end_t != null ? timeOf(Math.round(bp.end_t)) : null,
      killed: bp.killed,
      duration_sec: bp.duration_sec,
      team_deaths: bp.team_deaths,
    }));
    return attachEv({
      ref: `midway:replay_team:${heroesOut.map((h) => h.hero_key).join('+') || 'empty'}`,
      trace_available: true,
      verified_difficulty: audit?.verified_difficulty ?? null,
      difficulty_number: audit?.difficulty_number ?? null,
      win: audit?.win ?? null,
      duration: audit?.duration_sec != null ? timeOf(audit.duration_sec) : null,
      team_boss_damage_dealt: audit?.team_boss_damage_dealt ?? null,
      observed_team_boss_damage_dealt: audit?.observed_team_boss_damage_dealt ?? null,
      missing_squad_roles: missingRoles,
      boss_progression: bossProgression,
      heroes: heroesOut,
      gaps: audit?.gaps ?? [],
    }, evidence.slice(0, 6));
  }

  // ── 12. pve_breakthrough_plan ───────────────────────────────────────────────
  if (name === 'pve_breakthrough_plan') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    const heroMeta = heroKey ? book.heroFor(heroKey) : null;
    const heroName = heroMeta ? L(heroMeta) : null;
    const evidence = [];
    const gaps = [];
    const board = n5Meta.leaderboard(lang);
    const snap = n5Meta.snapshotInfo();

    // 1. Top real N5 win-rate heroes from 25,445+ measured N5 runs (overall + by role).
    const topN5Heroes = board.slice(0, 8).map((row) => {
      const fit = defense[row.key];
      return {
        rank: row.rank,
        hero: row.hero,
        hero_key: row.key,
        role: row.role,
        role_key: row.role_key,
        n5_runs: row.runs,
        n5_wins: row.wins,
        n5_win_rate_pct: row.win_rate_pct,
        top_opening: row.top_opening,
        top_items: row.top_items,
        shard_pick_pct: row.shard_pick_pct,
        personal_save: L(counters[fit.tool].name),
      };
    });
    evidence.push({
      kind: 'sample',
      label: `N5 Top Heroes (${snap.window} · n=${snap.total_runs})`,
      detail: topN5Heroes.slice(0, 6).map((h) => `#${h.rank} ${h.hero} ${h.n5_win_rate_pct}% (${h.top_opening?.name ?? ''})`).join(' · '),
    });

    // 2. Build balanced 4-role starter squad blueprints picking highest real N5 win-rate heroes per role.
    const roleOrder = Object.keys(roles);
    const pickTopByRole = (r, skip = new Set()) => board.find((h) => h.role_key === r && !skip.has(h.key)) ?? null;
    const squadUsed = new Set();
    const starterSquad1 = roleOrder.map((r) => {
      const h = pickTopByRole(r, squadUsed);
      if (h) squadUsed.add(h.key);
      return h ? { hero: h.hero, role: h.role, n5_rank: h.rank, n5_win_rate_pct: h.win_rate_pct, top_opening: h.top_opening?.name ?? null } : null;
    }).filter(Boolean);
    const starterSquad2 = roleOrder.map((r) => {
      const h = pickTopByRole(r, squadUsed);
      if (h) squadUsed.add(h.key);
      return h ? { hero: h.hero, role: h.role, n5_rank: h.rank, n5_win_rate_pct: h.win_rate_pct, top_opening: h.top_opening?.name ?? null } : null;
    }).filter(Boolean);

    // 3. Optional Strange Exchange pre-run plan when points are given (or selected in the coach setup bar).
    const resolvedQueue = ['solo', 'party'].includes(safeArgs.queue) ? safeArgs.queue : (body.profile?.queue ?? null);
    const resolvedPoints = Number.isInteger(safeArgs.points) && safeArgs.points >= 0 && safeArgs.points <= 146
      ? safeArgs.points
      : (Number.isInteger(body.choice?.points) ? body.choice.points : null);
    const primaryGoal = body.choice?.goal && goals.includes(body.choice.goal) ? body.choice.goal : 'balanced';
    const buildExchangePlan = (pts, goalKey) => {
      const core = heroMeta ? heroMeta.core : 'attack';
      const planned = planUpgrades(catalog.exchange, core, pts, goalKey);
      let prevSpent = 0;
      const groupsOut = planned.groups.map((grp) => {
        const groupCost = grp.spent - prevSpent;
        prevSpent = grp.spent;
        return {
          track: L(exchange.tracks[grp.path]),
          nodes: grp.first === grp.last ? `${grp.first}` : `${grp.first}-${grp.last}`,
          points_cost: groupCost,
          cumulative_points: grp.spent,
        };
      });
      return {
        points: pts,
        goal: L(exchange.goals[goalKey]),
        spent: planned.spent,
        held_for_prereq: planned.held,
        groups: groupsOut,
        next_milestone: planned.next ? {
          track: L(exchange.tracks[planned.next.path]),
          points_needed: planned.next.target - pts,
          cogs_cost: planned.next.cogs,
        } : null,
      };
    };
    let exchangePlan = null;
    let exchangeLivesAlt = null;
    if (resolvedPoints != null) {
      exchangePlan = buildExchangePlan(resolvedPoints, primaryGoal);
      if (primaryGoal !== 'lives') {
        exchangeLivesAlt = buildExchangePlan(resolvedPoints, 'lives');
      }
      evidence.push({
        kind: 'guide',
        label: `${resolvedPoints} ${L(labels.points)} · ${exchangePlan.goal}`,
        detail: exchangePlan.groups.map((g) => `${g.track} #${g.nodes} (+${g.points_cost} → ${g.cumulative_points})`).join(' · '),
      });
    }

    // 4. Stuck-point survival checklist (boss / move / stage, including combined Cogliacci Finale + Encore).
    let stuckChecklist = null;
    const stuckBoss = safeArgs.stuck_boss ?? body.run?.boss ?? null;
    const stuckMove = safeArgs.stuck_move ?? body.run?.move ?? null;
    const stuckStage = safeArgs.stuck_stage ?? body.run?.stage ?? body.profile?.stuck ?? null;
    const cogliacciDrillKeys = ['spotlight', 'wheels', 'unicycle', 'rescue', 'thief'];
    const buildCogliacciDrills = () => cogliacciDrillKeys.map((mk) => {
      const sv = saves[mk];
      if (heroKey) {
        const d = book.drillFor(mk, heroKey, lang);
        return {
          move: mk,
          title: d.title,
          signal: d.signal,
          steps: d.steps,
          recommended_save: L(counters[sv.tool].name),
          save_timing: L(sv.save),
          hero_action: `${heroName}: ${d.skill}`,
        };
      }
      const d = drills[mk][lang] ?? drills[mk].en;
      return {
        move: mk,
        title: d.title,
        signal: d.signal,
        steps: d.steps,
        recommended_save: L(counters[sv.tool].name),
        save_timing: L(sv.save),
      };
    });
    if (stuckMove && Object.hasOwn(drills, stuckMove) && heroKey) {
      const d = book.drillFor(stuckMove, heroKey, lang);
      const sv = saves[stuckMove];
      stuckChecklist = {
        focus: d.title,
        signal: d.signal,
        steps: d.steps,
        hero_action: `${heroName}: ${d.skill}`,
        recommended_save: L(counters[sv.tool].name),
        save_timing: L(sv.save),
      };
      evidence.push({ kind: 'guide', label: `${heroName} · ${d.title}`, detail: `${d.signal} ${d.steps.join(' ')}` });
    } else if (stuckBoss && stuckBoss !== 'cogliacci' && Object.hasOwn(encounters, stuckBoss)) {
      const b = encounters[stuckBoss];
      stuckChecklist = {
        focus: L(b.name),
        lead: L(b.lead),
        attacks: b.attacks.map((a) => ({
          cue: L(a.cue),
          base_hit_n5: typeof a.hit === 'number' ? a.hit : null,
          damage_type: a.type,
          play: L(a.play),
          counter: L(counters[a.tool].name),
          save_timing: L(a.save),
        })),
      };
      evidence.push({ kind: 'guide', label: L(b.name), detail: L(b.lead) });
    } else if (stuckStage === 'finale_encore' || stuckBoss === 'cogliacci' || stuckStage === 'finale' || stuckStage === 'encore') {
      const focusLabel = stuckStage === 'finale'
        ? L(stages.finale)
        : stuckStage === 'encore'
          ? L(stages.encore)
          : `${L(stages.finale)} & ${L(stages.encore)}`;
      const heroDrills = heroKey ? book.heroDrillsFor(heroKey, lang) : null;
      stuckChecklist = {
        focus: focusLabel,
        finale_tactics: L(tactics.finale),
        encore_tactics: L(tactics.encore),
        ...(heroDrills ? { hero_escape: heroDrills.escape, hero_rescue: heroDrills.aid, hero_thief: heroDrills.thief } : {}),
        key_drills: buildCogliacciDrills(),
      };
      evidence.push({ kind: 'guide', label: focusLabel, detail: `${L(tactics.finale)} ${L(tactics.encore)}` });
    } else if (stuckStage && Object.hasOwn(tactics, stuckStage)) {
      const stageBosses = stuckStage === 'first' || stuckStage === 'second'
        ? Object.entries(encounters)
          .filter(([, b]) => b.stage === stuckStage)
          .map(([, b]) => ({
            boss: L(b.name),
            lead: L(b.lead),
            attacks: b.attacks.map((a) => ({
              cue: L(a.cue),
              base_hit_n5: typeof a.hit === 'number' ? a.hit : null,
              damage_type: a.type,
              counter: L(counters[a.tool].name),
            })),
          }))
        : null;
      stuckChecklist = {
        focus: L(stages[stuckStage]),
        tactics: L(tactics[stuckStage]),
        ...(stageBosses ? { bosses: stageBosses } : {}),
      };
      evidence.push({ kind: 'guide', label: L(stages[stuckStage]), detail: L(tactics[stuckStage]) });
    }

    // 5. Current-hero real N5 telemetry + factual run/replay clear diff (when match or live trace is attached).
    let currentHeroPlan = null;
    let clearDiff = null;
    if (heroKey && heroMeta) {
      const summary = n5Meta.heroSummary(heroKey, lang);
      const fit = defense[heroKey];
      const exampleClear = book.clearsFor(heroKey, lang)[0] ?? null;
      currentHeroPlan = {
        hero: heroName,
        role: L(roles[heroMeta.role]),
        n5_rank: summary?.rank ?? null,
        n5_runs: summary?.runs ?? null,
        n5_win_rate_pct: summary?.win_rate_pct ?? null,
        top_opening_souvenirs: (summary?.opening_souvenirs ?? []).slice(0, 4),
        top_final_items: (summary?.final_items ?? []).slice(0, 6),
        shard: summary?.shard ?? null,
        scepter: summary?.scepter ?? null,
        max_order: summary?.skills?.max_order ?? [],
        top_augments: (summary?.top_augments ?? []).slice(0, 5),
        pool_checks: summary?.pool_checks ?? null,
        personal_save: L(counters[fit.tool].name),
        personal_save_tip: L(fit.tip),
        verified_n5_clear_reference: exampleClear ? {
          note: 'Another player’s verified N5 winning clear for reference, not your run.',
          opening_souvenir: exampleClear.name,
          first_6_skills: exampleClear.skills.slice(0, 6),
          early_buys: exampleClear.opening.slice(0, 5).map((p) => `${timeOf(p.time)} ${p.name}`),
          final_items: exampleClear.inventory.filter(Boolean),
        } : null,
      };
      if (isMidwayTrace(trace)) {
        const teamAud = midwayTeamAudit(trace);
        for (const g of teamAud?.gaps ?? []) {
          if (!gaps.includes(g)) gaps.push(g);
        }
        const myRow = teamAud?.heroes.find((h) => h.hero === heroKey) ?? null;
        if (myRow) {
          const ls = myRow.latest_boss_sockets;
          const formatPenalties = (ids) => (Array.isArray(ids)
            ? ids.map((pid) => {
                const gm = kit.gem(pid, lang);
                return gm && !gm.unknown ? gm.perk : `#${pid}`;
              })
            : null);
          const penLabels = ls ? formatPenalties(ls.penalty_ids) : null;
          const observedPenLabels = ls ? formatPenalties(ls.observed_penalty_ids) : null;
          const shownPens = penLabels ?? observedPenLabels;
          const fightsArr = Array.isArray(trace.boss_fights) ? trace.boss_fights : [];
          const { latestFight, orderUnknown } = selectLatestMidwayBossFight(fightsArr);
          if (orderUnknown && !gaps.includes('boss_fight_order_unknown_missing_timestamps')) {
            gaps.push('boss_fight_order_unknown_missing_timestamps');
          }
          const cogFight = latestFight?.boss === 'cogliacci'
            ? latestFight
            : fightsArr.find((f) => f.boss === 'cogliacci') ?? null;
          const cogHero = cogFight && Array.isArray(cogFight.heroes)
            ? cogFight.heroes.find((h) => h.hero === heroKey) ?? null
            : null;
          const heldFarmBridgeAtCogliacci = cogHero && Array.isArray(cogHero.items)
            ? cogHero.items
              .filter((it) => FARM_BRIDGE_SELL_KEYS.includes(it.key))
              .map((it) => resolveItemLabel(it.key, lang))
            : null;
          const expectedTeamHeroes = (teamAud?.heroes ?? []).map((h) => h.hero).filter(Boolean);
          const latestFightHeroes = latestFight && Array.isArray(latestFight.heroes) && latestFight.heroes.length
            ? latestFight.heroes
            : null;
          const latestFightCompleteTeam = Boolean(
            latestFightHeroes
            && expectedTeamHeroes.length > 0
            && expectedTeamHeroes.every((hk) => latestFightHeroes.some((h) => h.hero === hk && Array.isArray(h.items))),
          );
          const teamAurasAtLatestBoss = latestFightCompleteTeam
            ? latestFightHeroes.flatMap((h) => {
                const hMeta = book.heroFor(h.hero);
                const hLabel = hMeta ? L(hMeta) : h.hero;
                return h.items
                  .filter((it) => TEAM_AURA_KEYS.includes(it.key))
                  .map((it) => ({ hero: hLabel, item: resolveItemLabel(it.key, lang) }));
              })
            : null;
          if (latestFight && teamAurasAtLatestBoss === null && !gaps.includes('incomplete_team_inventories_at_latest_boss_auras_unknown')) {
            gaps.push('incomplete_team_inventories_at_latest_boss_auras_unknown');
          }
          clearDiff = {
            source: 'live_dem_replay',
            verified_difficulty: trace.difficulty_label ?? null,
            win: trace.win ?? null,
            has_defensive_save_at_latest_boss: myRow.has_defensive_save_at_latest_boss,
            held_defensive_saves: myRow.held_defensive_saves_at_latest_boss
              ? myRow.held_defensive_saves_at_latest_boss.map((k) => resolveItemLabel(k, lang))
              : null,
            recommended_personal_save: L(counters[fit.tool].name),
            total_deaths: myRow.total_deaths,
            deaths_with_pre_death_state: myRow.deaths_with_pre_death_state,
            ready_saves_telemetry_complete: myRow.ready_saves_telemetry_complete,
            deaths_with_ready_unused_save: myRow.deaths_with_ready_unused_save,
            observed_deaths_with_ready_unused_save: myRow.observed_deaths_with_ready_unused_save,
            sockets_complete_at_latest_boss: ls ? ls.sockets_complete === true : null,
            empty_sockets_at_latest_boss: ls?.empty_sockets ?? null,
            observed_empty_sockets_at_latest_boss: ls?.observed_empty_sockets ?? null,
            items_missing_sockets_at_latest_boss: ls?.items_missing_sockets ?? null,
            eldritch_penalties_at_latest_boss: penLabels,
            observed_eldritch_penalties_at_latest_boss: observedPenLabels,
            held_farm_bridge_at_cogliacci: heldFarmBridgeAtCogliacci,
            team_auras_at_latest_boss: teamAurasAtLatestBoss,
            boss_damage_share_pct: myRow.boss_damage_share_pct,
          };
          const saveTag = nameOf({ en: 'saves', zh: '保命装', ru: 'сейвы', es: 'salvavidas' }, lang);
          const noneTag = nameOf({ en: 'none', zh: '无', ru: 'нет', es: 'ninguno' }, lang);
          const unusedTag = nameOf({ en: 'unused-save deaths', zh: '未按保命死亡', ru: 'смерти с готовым сейвом', es: 'muertes sin salvavidas' }, lang);
          const penTag = nameOf({ en: 'penalties', zh: '惩罚词条', ru: 'штрафы', es: 'penalizaciones' }, lang);
          const shownUnused = myRow.deaths_with_ready_unused_save ?? myRow.observed_deaths_with_ready_unused_save;
          evidence.push({
            kind: 'match',
            label: `${heroName} · .dem`,
            detail: [
              trace.difficulty_label,
              myRow.held_defensive_saves_at_latest_boss ? `${saveTag}: ${myRow.held_defensive_saves_at_latest_boss.map((k) => resolveItemLabel(k, lang)).join(', ') || noneTag}` : null,
              shownUnused != null && (myRow.deaths_with_ready_unused_save != null || shownUnused > 0)
                ? `${unusedTag}: ${shownUnused}${myRow.deaths_with_ready_unused_save == null ? '+' : ''}`
                : null,
              shownPens?.length ? `${penTag}: ${shownPens.slice(0, 3).join(', ')}` : null,
            ].filter(Boolean).join(' · '),
          });
        }
      } else if (match) {
        const mp = match.players?.find((p) => p.hero === heroKey);
        if (mp) {
          clearDiff = {
            source: 'public_scoreboard',
            verified_difficulty: match.difficulty ?? null,
            win: match.win ?? null,
            final_items: mp.items ?? null,
            total_deaths: mp.deaths ?? null,
            recommended_personal_save: L(counters[fit.tool].name),
          };
          gaps.push('no_live_dem_trace_sockets_penalties_and_ready_saves_unknown');
        }
      }
    }
    gaps.push('n5_win_rates_are_team_run_associations_not_proof_of_cause');
    gaps.push('final_items_and_augments_carry_survivor_bias');
    const n5All = n5HeroTable();
    if (n5All?.evidence) evidence.unshift(n5All.evidence);
    else gaps.push('n5_hero_table_not_available_now');
    return attachEv({
      ref: `midway:breakthrough:${heroKey ?? 'general'}${stuckBoss ? `:${stuckBoss}` : stuckStage ? `:${stuckStage}` : ''}`,
      queue: resolvedQueue,
      n5_win_condition: {
        cogliacci_verified_hp: COGLIACCI_VERIFIED_HP,
        cogliacci_hp_sample_n: COGLIACCI_HP_SAMPLE_N,
        verified_clears_sample_n: VERIFIED_CLEARS_SAMPLE_N,
        n5_snapshot_window: snap.window,
        n5_total_runs: snap.total_runs,
      },
      current_hero_plan: currentHeroPlan,
      n5_heroes: n5All?.reference ?? null,
      top_n5_heroes: topN5Heroes,
      recommended_starter_squads: [starterSquad1, starterSquad2].filter((s) => s.length === 4),
      ...(exchangePlan ? { exchange_plan: exchangePlan } : {}),
      ...(exchangeLivesAlt ? { exchange_lives_alternative: exchangeLivesAlt } : {}),
      ...(stuckChecklist ? { stuck_checklist: stuckChecklist } : {}),
      ...(clearDiff ? { replay_clear_diff: clearDiff } : {}),
      gaps,
    }, evidence.slice(0, 6));
  }

  // ── 13. pve_my_runs ─────────────────────────────────────────────────────────
  if (name === 'pve_my_runs') {
    const heroKey = resolveMidwayHero(safeArgs.hero, body.hero);
    if (!heroKey || !book.heroFor(heroKey)) return { error: `unknown_hero:${String(safeArgs.hero).slice(0, 40)}` };
    const { result, evidence } = myRunsAnswer(history, heroKey, lang, { cleared: body.cleared ?? null, n5Heroes });
    return attachEv(result, evidence);
  }

  // ── 14. pve_n5_playbook ─────────────────────────────────────────────────────
  if (name === 'pve_n5_playbook') {
    const requestedHero = safeArgs.hero != null ? resolveMidwayHero(safeArgs.hero, null) : body.hero;
    if (safeArgs.hero != null && !requestedHero) {
      return attachEv({ error: 'unknown_hero', gaps: ['hero_not_in_midway_31_roster'] }, []);
    }
    const roleFilter = ['front', 'clear', 'damage', 'support'].includes(safeArgs.role) ? safeArgs.role : null;
    const focus = ['overview', 'leaderboard', 'sockets', 'lifesteal', 'hero'].includes(safeArgs.focus)
      ? safeArgs.focus
      : 'overview';
    const snap = n5Meta.snapshotInfo();
    const fullBoard = n5Meta.leaderboard(lang);
    const filteredBoard = roleFilter ? fullBoard.filter((r) => r.role_key === roleFilter) : fullBoard;
    const heroSummary = requestedHero ? n5Meta.heroSummary(requestedHero, lang) : null;
    const heroName = requestedHero ? L(book.heroFor(requestedHero)) : null;
    const itemAugs = inrun.itemAugments(lang);
    const n5All = n5HeroTable();
    const evidence = [
      {
        kind: 'sample',
        label: `N5 Leaderboard (${snap.window} · n=${snap.total_runs})`,
        detail: filteredBoard.slice(0, 6).map((r) => `#${r.rank} ${r.hero} ${r.win_rate_pct}% (${r.runs})`).join(' · '),
      },
    ];
    if (heroSummary && heroName) {
      evidence.push({
        kind: 'sample',
        label: `${heroName} · N5 #${heroSummary.rank} (${heroSummary.win_rate_pct}%)`,
        detail: [
          ...heroSummary.opening_souvenirs.slice(0, 3).map((s) => `${s.name} ${s.win_pct}%`),
          ...heroSummary.final_items.slice(0, 3).map((it) => `${it.name} ${it.pick_pct}%`),
        ].join(' · '),
      });
    }
    if (n5All?.evidence) evidence.push(n5All.evidence);
    const noLifestealHeroes = fullBoard.filter((r) => r.has_any_lifesteal_in_pool === false).map((r) => r.hero);
    const noSatanicHeroes = fullBoard.filter((r) => r.has_satanic_in_pool === false && r.has_any_lifesteal_in_pool === true).map((r) => r.hero);
    const gaps = [
      'n5_win_rates_are_team_run_associations_not_proof_of_cause',
      'final_items_later_souvenirs_and_augments_carry_survivor_bias',
      'verified_cogliacci_damage_comes_from_13_checked_clears_and_may_omit_summons',
      'team_damage_share_omitted_when_teammate_boss_damage_is_missing_in_clear',
      ...(n5All ? [] : ['n5_hero_table_not_available_now']),
    ];
    return attachEv({
      ref: `midway:playbook:${requestedHero ?? 'all'}:${roleFilter ?? focus}`,
      focus,
      snapshot: snap,
      cogliacci_verified_hp: COGLIACCI_VERIFIED_HP,
      cogliacci_hp_sample_n: COGLIACCI_HP_SAMPLE_N,
      verified_clears_sample_n: VERIFIED_CLEARS_SAMPLE_N,
      ...(focus === 'overview' || focus === 'sockets' ? {
        socket_mechanics: {
          note: 'High-socket antiques (5–7 slots, e.g. Treads of Ermacor, Sabatons of Mordiggian, Slippers of the Abyss, Ristul’s Devotion, Trident) act as Augment Amplification containers; raw stat sticks (Daedalus, Prince’s Knife) scale Item Stats; Wind Waker / Satanic / Eul’s take Legendary Extra Item Charge (+1).',
          item_augments: itemAugs,
        },
      } : {}),
      ...(focus === 'overview' || focus === 'lifesteal' ? {
        lifesteal_pool_summary: {
          heroes_with_zero_lifesteal_in_pool: noLifestealHeroes,
          heroes_without_satanic_but_other_lifesteal: noSatanicHeroes,
        },
      } : {}),
      ...(heroSummary ? { hero_n5_meta: heroSummary } : {}),
      n5_leaderboard: filteredBoard,
      n5_heroes: n5All?.reference ?? null,
      gaps,
    }, evidence.slice(0, 6));
  }

  // ── 15. pve_inrun_decisions ─────────────────────────────────────────────────
  if (name === 'pve_inrun_decisions') {
    const validTopics = ['all', 'socket_tools', 'item_augments', 'quest_npcs', 'backstage_npcs', 'anti_synergies'];
    const topic = validTopics.includes(safeArgs.topic) ? safeArgs.topic : 'all';
    const query = typeof safeArgs.query === 'string' && safeArgs.query.trim() ? safeArgs.query.trim() : null;
    const rawSouvenirs = Array.isArray(safeArgs.souvenirs) ? safeArgs.souvenirs.slice(0, 8) : [];
    const gaps = [
      'npc_spawns_and_shop_offers_are_random_per_run',
      'anti_synergy_checks_cover_known_mechanical_conflicts_only',
    ];
    const resolvedSouvenirs = [];
    for (const raw of rawSouvenirs) {
      const k = resolveMidwaySouvenir(raw);
      if (!k) gaps.push(`unknown_souvenir:${String(raw).slice(0, 40)}`);
      else if (!resolvedSouvenirs.includes(k)) resolvedSouvenirs.push(k);
    }
    // Also inspect dropped roll souvenirs from the page if no explicit list was passed and topic targets anti_synergies.
    const checkedSouvenirs = resolvedSouvenirs.length
      ? resolvedSouvenirs
      : (topic === 'anti_synergies' && Array.isArray(body.roll) ? body.roll : []);
    const checkedAnti = checkedSouvenirs.length
      ? inrun.checkAntiSynergies(checkedSouvenirs, lang, { includePairWatchouts: true })
      : null;

    const evidence = [];
    const out = {
      ref: `midway:inrun:${topic}${query ? ':query' : ''}`,
      topic,
      event_npc_fallback_gold: inrun.fallbackGold,
    };

    if (query) {
      const matched = inrun.matchQuery(query, lang);
      const anyHit = matched.tools.length || matched.itemAugs.length || matched.questNpcs.length
        || matched.backstageNpcs.length || matched.anti.length;
      out.query = query;
      if (matched.tools.length) out.socket_tools = matched.tools;
      if (matched.itemAugs.length) out.item_augments = matched.itemAugs;
      if (matched.questNpcs.length) out.quest_npcs = matched.questNpcs;
      if (matched.backstageNpcs.length) out.backstage_npcs = matched.backstageNpcs;
      if (matched.anti.length) out.anti_synergies = matched.anti;
      if (!anyHit) gaps.push(`no_inrun_entry_matched:${query.slice(0, 40)}`);
      for (const t of matched.tools.slice(0, 2)) {
        evidence.push({ kind: 'guide', label: `${t.name} (${t.gold_cost}g)`, detail: `${t.effect} ${t.decision_note}` });
      }
      for (const a of matched.itemAugs.slice(0, 2)) {
        evidence.push({ kind: 'guide', label: `${a.name} (${a.tiers_display})`, detail: [a.trap, a.placement].filter(Boolean).join(' ') });
      }
      for (const n of [...matched.questNpcs, ...matched.backstageNpcs].slice(0, 3)) {
        evidence.push({ kind: 'guide', label: n.name, detail: `${n.offers} — ${n.tip}` });
      }
      for (const w of matched.anti.slice(0, 2)) {
        evidence.push({ kind: 'guide', label: w.title, detail: `${w.reason} ${w.remedy}` });
      }
    } else if (checkedSouvenirs.length && topic === 'all' && !safeArgs.topic) {
      out.checked_souvenirs = checkedSouvenirs.map((k) => ({ key: k, name: L(catalog.souvenirs[k]) }));
      out.anti_synergy_warnings = checkedAnti.activeWarnings;
      out.anti_synergy_watchouts = checkedAnti.pairWatchouts;
      for (const w of [...checkedAnti.activeWarnings, ...checkedAnti.pairWatchouts].slice(0, 4)) {
        evidence.push({ kind: 'guide', label: w.title, detail: `${w.reason} ${w.remedy}` });
      }
      if (!evidence.length) {
        evidence.push({
          kind: 'guide',
          label: L({ en: 'Souvenir conflict check', zh: '纪念品负协同检查', ru: 'Проверка анти-синергий', es: 'Comprobación de antisinergias' }),
          detail: L({
            en: 'No known fatal/severe mechanical conflict found among the checked souvenirs.',
            zh: '所检查的纪念品之间未命中已知致命或重度负协同冲突。',
            ru: 'Среди проверенных сувениров известных критических конфликтов не найдено.',
            es: 'No se detectaron conflictos mecánicos graves conocidos entre estos recuerdos.',
          }),
        });
      }
    } else {
      if (topic === 'all' || topic === 'socket_tools') {
        const tools = inrun.socketTools(lang);
        out.socket_tools = tools;
        evidence.push({
          kind: 'guide',
          label: L({ en: 'Augment Socket Tools', zh: '4 种强化工具与定价', ru: '4 инструмента гнёзд', es: '4 herramientas de engarce' }),
          detail: tools.map((t) => `${t.name} ${t.gold_cost}g`).join(' · '),
        });
      }
      if (topic === 'all' || topic === 'item_augments') {
        const augs = inrun.itemAugments(lang);
        out.item_augments = augs;
        evidence.push({
          kind: 'guide',
          label: L({ en: 'Item-Level Augment Scaling', zh: '装备级强化分档与陷阱', ru: 'Усиления предметов и ловушки', es: 'Escala y trampas de mejoras de objeto' }),
          detail: augs.map((a) => `${a.name}: ${a.tiers_display}`).join(' · '),
        });
      }
      if (topic === 'all' || topic === 'quest_npcs') {
        const qn = inrun.questNpcs(lang);
        out.quest_npcs = qn;
        evidence.push({
          kind: 'guide',
          label: L({ en: '7 Quest NPCs', zh: '7 位任务 NPC', ru: '7 квестовых NPC', es: '7 NPC de misión' }),
          detail: qn.map((n) => n.name).join(' · '),
        });
      }
      if (topic === 'all' || topic === 'backstage_npcs') {
        const bn = inrun.backstageNpcs(lang);
        out.backstage_npcs = bn;
        evidence.push({
          kind: 'guide',
          label: L({ en: '8 Backstage Visitors', zh: '8 位后台访客 NPC', ru: '8 NPC за сценой', es: '8 visitantes tras bastidores' }),
          detail: bn.map((n) => n.name).join(' · '),
        });
      }
      if (topic === 'all' || topic === 'anti_synergies') {
        const allAnti = inrun.allAntiSynergies(lang);
        out.anti_synergies = allAnti;
        if (checkedAnti) {
          out.checked_souvenirs = checkedSouvenirs.map((k) => ({ key: k, name: L(catalog.souvenirs[k]) }));
          out.anti_synergy_warnings = checkedAnti.activeWarnings;
          out.anti_synergy_watchouts = checkedAnti.pairWatchouts;
        }
        for (const w of (checkedAnti?.activeWarnings.length ? checkedAnti.activeWarnings : allAnti).slice(0, 2)) {
          evidence.push({ kind: 'guide', label: w.title, detail: `${w.reason} ${w.remedy}` });
        }
      }
    }
    if (checkedAnti && !out.anti_synergy_warnings) {
      out.checked_souvenirs = checkedSouvenirs.map((k) => ({ key: k, name: L(catalog.souvenirs[k]) }));
      out.anti_synergy_warnings = checkedAnti.activeWarnings;
      out.anti_synergy_watchouts = checkedAnti.pairWatchouts;
    }
    out.gaps = gaps;
    return attachEv(out, evidence.slice(0, 6));
  }

  return { error: `unknown_tool:${name}` };
}
