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
import { KB_TIMELESS_MECHANISMS } from '../lib/data/kb/query.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');
const DEFAULT_OUT_DIR = join(REPO_ROOT, 'lib/data/kb/data');
const DEFAULT_RULES_SOURCE_PATH = join(REPO_ROOT, 'lib/data/kb/rules-source.json');

const KB_SCHEMA = 'dota2.ai/kb@1';
const ATTR_NAME = { str: 'strength', agi: 'agility', int: 'intelligence', all: 'universal' };
const DMG_WORD = { P: 'physical', M: 'magical', U: 'pure' };

/** Engine-invariant wiki articles audited unchanged for the current major release (shared single source with lib/data/kb/query.js). */
export const TIMELESS_VERIFIED_MECHANISMS = KB_TIMELESS_MECHANISMS;

function readJson(absPath, fallback = null) {
  if (!existsSync(absPath)) return fallback;
  return JSON.parse(readFileSync(absPath, 'utf8'));
}

/** Load the declarative KB rules & conflict-override source file (`lib/data/kb/rules-source.json`). */
export function loadRulesSource(repoRoot = REPO_ROOT) {
  const sourcePath = repoRoot === REPO_ROOT
    ? DEFAULT_RULES_SOURCE_PATH
    : join(repoRoot, 'lib/data/kb/rules-source.json');
  const src = readJson(sourcePath, null);
  if (!src || !Array.isArray(src.rules)) {
    throw new Error(`Invalid or missing KB rules source at ${sourcePath}`);
  }
  return src;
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
 * Scan raw wiki `mechanisms.json` for known pre-7.42 contradictions declared in
 * `lib/data/kb/rules-source.json` so stale wiki text never leaks into Layer 1 rules
 * and every override is explicitly logged in `meta.json`.
 */
export function detectWikiConflicts(mechanisms = {}, targetPatch = '7.42a', rulesSource = null) {
  const src = rulesSource ?? loadRulesSource();
  const detectors = Array.isArray(src?.wiki_conflict_detectors) ? src.wiki_conflict_detectors : [];
  const allScope = detectors.filter((d) => d?.scope === 'all' && d?.pattern).map((d) => ({ ...d, re: new RegExp(d.pattern) }));
  const mechScope = detectors.filter((d) => d?.scope === 'mechanism' && d?.mechanism && d?.pattern).map((d) => ({ ...d, re: new RegExp(d.pattern) }));

  const conflicts = [];
  for (const [name, m] of Object.entries(mechanisms)) {
    const body = String(m?.body ?? '');
    for (const d of allScope) {
      if (d.re.test(body)) {
        conflicts.push({
          mechanism: name,
          updated: m?.updated ?? null,
          stale_claim: d.stale_claim,
          override_value: d.override_value,
          rule_id: d.rule_id,
          target_patch: targetPatch,
        });
      }
    }
  }

  for (const d of mechScope) {
    const m = mechanisms[d.mechanism];
    if (!m || typeof m.body !== 'string') continue;
    if (d.re.test(m.body)) {
      conflicts.push({
        mechanism: d.mechanism,
        updated: m.updated ?? null,
        stale_claim: d.stale_claim,
        override_value: d.override_value,
        rule_id: d.rule_id,
        target_patch: targetPatch,
      });
    }
  }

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

function extractHeroXpThresholds(mechanisms = {}) {
  const body = String(mechanisms?.['经验']?.body ?? '');
  const section = body.match(/英雄升级所需经验[\s\S]*?(?=\n###|\n####|$)/)?.[0] ?? '';
  const parsed = {};
  for (const [, lvStr, _deltaStr, totalStr] of section.matchAll(/^\|\s*(\d+)级\s*\|\s*(\d+)\s*\|\s*(\d+)\s*\|/gm)) {
    const lv = Number(lvStr);
    const total = Number(totalStr);
    if (Number.isInteger(lv) && Number.isFinite(total)) parsed[lv] = total;
  }
  return [6, 12, 18].every((lv) => Number.isFinite(parsed[lv]))
    ? { 6: parsed[6], 12: parsed[12], 18: parsed[18] }
    : null;
}

function compileRulesAndFormulas({ targetPatch, formulas, mechanisms, rulesSource }) {
  const potencyItems = extractPotencyItems(formulas);
  const potencyCount = String(potencyItems.length || 20);
  const assistFormula = extractAssistGoldFormula(formulas);
  const xpThresholds = extractHeroXpThresholds(mechanisms);
  const sub = (text) => (typeof text === 'string'
    ? text
      .replaceAll('{{ASSIST_FORMULA}}', assistFormula)
      .replaceAll('{{POTENCY_COUNT}}', potencyCount)
      .replaceAll('{{XP_LV6}}', String(xpThresholds?.[6] ?? ''))
      .replaceAll('{{XP_LV12}}', String(xpThresholds?.[12] ?? ''))
      .replaceAll('{{XP_LV18}}', String(xpThresholds?.[18] ?? ''))
    : text);

  const rules = (rulesSource.rules ?? []).flatMap((raw) => {
    if (raw.include_xp_thresholds && !xpThresholds) return [];
    const out = {
      id: raw.id,
      domain: raw.domain,
      verified_patch: targetPatch,
      freshness: raw.freshness,
      formula: sub(raw.formula),
      constants: raw.include_xp_thresholds
        ? [6, 12, 18, xpThresholds[6], xpThresholds[12], xpThresholds[18]]
        : (raw.constants ?? []),
      percentages: raw.percentages ?? [],
      durations: raw.durations ?? [],
      map_clocks: raw.map_clocks ?? [],
    };
    if (raw.include_xp_thresholds) {
      out.thresholds = xpThresholds;
    }
    if (raw.include_potency_items) {
      out.affected_item_abilities_count = potencyItems.length || 20;
      out.affected_item_abilities = potencyItems;
    }
    out.en = sub(raw.en);
    out.zh = sub(raw.zh);
    out.ru = sub(raw.ru);
    out.es = sub(raw.es);
    out.source = sub(raw.source);
    return [out];
  });

  return {
    schema: KB_SCHEMA,
    target_patch: targetPatch,
    domains: rulesSource.domains ?? ['attributes_and_ehp', 'economy_and_bounty', 'map_timings_and_vision', 'item_potency_and_illusions'],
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

function compileItemsAndCounters({ targetPatch, wikiPatch = null, constPatch = null, itemNotes, latestPatch, constItems, refNames, observed, patchesDir, heroesMechanics, rulesSource }) {
  const itemActiveMechanics = rulesSource?.item_active_mechanics ?? {};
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
    const activeMechanics = itemActiveMechanics[key] ?? null;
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

function compileUnitsNeutralSummons({ targetPatch, patchNotes, constAbilities, rulesSource }) {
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
  const keyNeutralAbilities = (rulesSource?.key_neutral_abilities ?? []).map(([abilityKey, unitEn, unitZh, fallbackSummary]) => {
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

  const heroSummons = rulesSource?.hero_summons ?? [];

  return {
    schema: KB_SCHEMA,
    target_patch: targetPatch,
    neutral_creeps_changed_742: neutralCreeps,
    key_neutral_abilities: keyNeutralAbilities,
    hero_summons: heroSummons,
  };
}

function compileMacroEconomyBenchmarks({ targetPatch, calibration, bracketItems, rulesSource }) {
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

  const empiricalGoldSources = rulesSource?.empirical_gold_sources ?? {};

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

  const rulesSource = loadRulesSource(repoRoot);
  const conflictsOverridden = detectWikiConflicts(mechanisms, targetPatch, rulesSource);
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

  const rulesAndFormulas = compileRulesAndFormulas({ targetPatch, formulas, mechanisms, rulesSource });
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
    rulesSource,
  });
  const unitsNeutralSummons = compileUnitsNeutralSummons({ targetPatch, patchNotes, constAbilities, rulesSource });
  const macroEconomyBenchmarks = compileMacroEconomyBenchmarks({ targetPatch, calibration, bracketItems, rulesSource });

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
