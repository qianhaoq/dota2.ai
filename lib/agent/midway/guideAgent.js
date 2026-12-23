/**
 * Agent-Core Visual PvE Guide Generator (`POST /api/pve/guide` & `GET /api/pve/guide/:hero`).
 * Calls grounded Midway tools, submits a compact visual battle sheet via `submit_pve_guide`,
 * enriches icons/sockets/skills deterministically from catalog + n5Meta, and verifies via `verifyMidwayReply`.
 */
import { deepseekLanguageLock, normalizeUiLang } from '../../aiLanguage.js';
import { runAgent } from '../loop.js';
import { INTERACTIVE_LLM_PROFILE, visibleResultsOf } from '../verifiedRunner.js';
import { signTurnManifest } from '../chatManifest.js';
import { book, catalog, counters, n5Meta, names as midwayNames } from './data.js';
import { nameOf } from './guide.js';
import { MIDWAY_TOOLS, resolveMidwayHero, runMidwayTool, stripToolEvidence } from './tools.js';
import { verifyMidwayReply } from './verify.js';
import { MIDWAY_ADVISOR_VERSION, buildMidwayRepairMessage } from './advisor.js';

export const MIDWAY_GUIDE_BUDGET = { maxSteps: 8, maxToolCalls: 10, maxToolChars: 24_000 };
export const DEFAULT_GUIDE_POINTS = 40;
export const DEFAULT_GUIDE_GOAL = 'balanced';
export const DEFAULT_GUIDE_QUEUE = 'solo';
export const DEFAULT_GUIDE_STUCK = 'finale_encore';

const VALID_GOALS = ['balanced', 'lives', 'attack', 'spells', 'shop', 'fortune'];
const VALID_QUEUES = ['solo', 'party'];
const VALID_STUCKS = ['rooms', 'second', 'finale', 'encore', 'finale_encore'];

export const GUIDE_SECTION_TITLES = Object.freeze({
  overview: { en: 'Core Gameplan & Opening Souvenirs', zh: '核心定调与开局决策', ru: 'Основа сборки и стартовые сувениры', es: 'Plan principal y recuerdos iniciales' },
  items_sockets: { en: 'Endgame Build & Per-Item Socket / Augment Plan', zh: '终局出装与逐件词条强化思路', ru: 'Итоговые предметы и план усилений по гнёздам', es: 'Build final y mejoras por objeto y ranuras' },
  progression: { en: 'Early Buys, Skill Order & Core Augments', zh: '前期过渡、加点与核心强化抓位', ru: 'Ранние покупки, прокачка и ключевые усиления', es: 'Compras tempranas, habilidades y mejoras clave' },
  finale: { en: 'Strange Exchange & Cogliacci Finale / Encore Plan', zh: '局外点数与木偶王/安可通关剧本', ru: 'Обмен диковин и план на Кольяччи / Бис', es: 'Intercambio y plan contra Cogliacci / Bis' },
});

export const SUBMIT_PVE_GUIDE_TOOL = Object.freeze({
  name: 'submit_pve_guide',
  description: 'Submit the compact, visual-first N5 battle sheet after calling Midway lookup tools. Keep every string short and scannable.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    required: ['verdict', 'openings', 'build', 'socket_tools', 'skills', 'exchange', 'boss_rules'],
    properties: {
      verdict: { type: 'string', description: 'One punchy sentence (<=45 zh / <=110 en chars) for the hero N5 win condition.' },
      openings: {
        type: 'array', minItems: 1, maxItems: 3,
        items: {
          type: 'object', additionalProperties: false, required: ['key', 'badge', 'note'],
          properties: {
            key: { type: 'string', description: 'Exact souvenir key from tools.' },
            badge: { type: 'string', enum: ['best', 'alt', 'pick', 'avoid'] },
            note: { type: 'string', description: 'Short 1-phrase reason (<=24 zh / <=60 en chars).' },
          },
        },
      },
      avoid: {
        type: 'array', maxItems: 3,
        items: {
          type: 'object', additionalProperties: false, required: ['title', 'reason'],
          properties: {
            key: { type: 'string' },
            title: { type: 'string' },
            reason: { type: 'string' },
          },
        },
      },
      build: {
        type: 'array', minItems: 4, maxItems: 6,
        items: {
          type: 'object', additionalProperties: false, required: ['item_key', 'role', 'augments', 'tip'],
          properties: {
            item_key: { type: 'string', description: 'Exact item key from pve_hero_guide.' },
            role: { type: 'string', description: '2-5 char slot role.' },
            augments: {
              type: 'array', minItems: 1, maxItems: 3,
              items: {
                type: 'object', additionalProperties: false, required: ['label', 'tier'],
                properties: {
                  label: { type: 'string' },
                  tier: { type: 'string', enum: ['legendary', 'rare', 'core', 'warn'] },
                },
              },
            },
            tip: { type: 'string', description: 'Short actionable socket tip (<=26 zh chars).' },
          },
        },
      },
      socket_tools: {
        type: 'array', minItems: 2, maxItems: 4,
        items: {
          type: 'object', additionalProperties: false, required: ['tool', 'action'],
          properties: { tool: { type: 'string' }, action: { type: 'string' } },
        },
      },
      skills: {
        type: 'object', additionalProperties: false, required: ['shard_scepter', 'top_augments'],
        properties: {
          early_buys: { type: 'array', maxItems: 4, items: { type: 'string' } },
          shard_scepter: { type: 'string' },
          top_augments: {
            type: 'array', minItems: 2, maxItems: 4,
            items: {
              type: 'object', additionalProperties: false, required: ['name', 'value'],
              properties: { name: { type: 'string' }, value: { type: 'string' } },
            },
          },
        },
      },
      exchange: {
        type: 'object', additionalProperties: false, required: ['budget_title', 'tracks', 'survival_alt'],
        properties: {
          budget_title: { type: 'string' },
          tracks: { type: 'array', minItems: 2, maxItems: 8, items: { type: 'string' } },
          survival_alt: { type: 'string' },
        },
      },
      boss_rules: {
        type: 'array', minItems: 3, maxItems: 4,
        items: {
          type: 'object', additionalProperties: false, required: ['cue', 'action', 'danger'],
          properties: { cue: { type: 'string' }, action: { type: 'string' }, danger: { type: 'string', enum: ['high', 'med'] } },
        },
      },
    },
  },
});

const STUCK_LABELS = {
  rooms: { en: 'Act I–II rooms', zh: '前两幕房间', ru: 'комнаты I–II акта', es: 'salas de Actos I–II' },
  second: { en: 'Act II bosses', zh: '二幕首领', ru: 'боссы II акта', es: 'jefes del Acto II' },
  finale: { en: 'Cogliacci Finale', zh: '木偶王终场', ru: 'финал Кольяччи', es: 'Final de Cogliacci' },
  encore: { en: 'Cogliacci Encore', zh: '木偶王安可', ru: 'Бис Кольяччи', es: 'Bis de Cogliacci' },
  finale_encore: { en: 'Cogliacci Finale & Encore', zh: '木偶王终场与安可', ru: 'Кольяччи и Бис', es: 'Cogliacci y Bis' },
};
const QUEUE_LABELS = {
  solo: { en: 'Solo', zh: '单排', ru: 'соло', es: 'en solitario' },
  party: { en: 'Party', zh: '组排', ru: 'в группе', es: 'en grupo' },
};

function buildGuideTaskPrompt({ hero, lang, roll, squad, choice, profile }) {
  const L = (v) => nameOf(v, lang);
  const heroName = L(book.heroFor(hero));
  const choices = book.choicesFor(hero, lang);
  const rollNames = roll.map((k) => choices.find((c) => c.key === k)?.name ?? k);
  const squadNames = squad.map((k) => L(book.heroFor(k)));
  const q = L(QUEUE_LABELS[profile.queue]);
  const s = L(STUCK_LABELS[profile.stuck]);
  if (lang === 'zh') {
    return [
      `为 ${heroName} 生成「10 秒看懂的 N5 作战一图流」并调用 submit_pve_guide。`,
      `条件：${choice.points} 点交易所（${choice.goal}）、${q}、重点：${s}。`,
      rollNames.length ? `已刷纪念品：${rollNames.join(' / ')} — 在 openings 标明优选（badge="pick"）并检查负协同。` : '',
      squadNames.length ? `队友：${squadNames.join('、')} — 结合光环与职能微调。` : '',
      '每条控制在 15–26 字内，严禁长文堆砌；6 格装使用工具返回的 item_key。',
    ].filter(Boolean).join('\n');
  }
  return [
    `Build a compact visual N5 battle sheet for ${heroName} and submit via submit_pve_guide.`,
    `Context: ${choice.points} Strange Exchange pts (${choice.goal}), ${q}, focus: ${s}.`,
    rollNames.length ? `Rolled souvenirs: ${rollNames.join(' / ')} — mark pick verdict (badge="pick") and check anti-synergies.` : '',
    squadNames.length ? `Teammates: ${squadNames.join(', ')} — adapt team roles and auras.` : '',
    'Keep every line short and scannable; use exact item_key and souvenir key strings from tool results.',
  ].filter(Boolean).join('\n');
}

export function parseMidwayGuideBody(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'invalid_body' };
  const hero = resolveMidwayHero(value.hero, null);
  if (!hero || !book.heroFor(hero)) return { error: 'unknown_hero' };
  const lang = normalizeUiLang(value.lang);
  const roll = book.rollFor(hero, value.roll);
  const squad = Array.isArray(value.squad)
    ? [...new Set(value.squad.map((h) => resolveMidwayHero(h, null)).filter((k) => k && k !== hero))].slice(0, 3)
    : [];
  const rawPoints = value.points ?? value.choice?.points ?? DEFAULT_GUIDE_POINTS;
  const points = typeof rawPoints === 'number' ? rawPoints : Number(rawPoints);
  if (!Number.isInteger(points) || points < 0 || points > 146) return { error: 'invalid_run' };
  const rawGoal = value.goal ?? value.choice?.goal ?? DEFAULT_GUIDE_GOAL;
  if (typeof rawGoal !== 'string' || !VALID_GOALS.includes(rawGoal)) return { error: 'invalid_run' };
  const rawQueue = value.queue ?? value.profile?.queue ?? DEFAULT_GUIDE_QUEUE;
  if (typeof rawQueue !== 'string' || !VALID_QUEUES.includes(rawQueue)) return { error: 'invalid_profile' };
  const rawStuck = value.stuck ?? value.profile?.stuck ?? DEFAULT_GUIDE_STUCK;
  if (typeof rawStuck !== 'string' || !VALID_STUCKS.includes(rawStuck)) return { error: 'invalid_profile' };
  const choice = { points, goal: rawGoal };
  const profile = { queue: rawQueue, stuck: rawStuck };
  const is_default = !roll.length && !squad.length
    && points === DEFAULT_GUIDE_POINTS && rawGoal === DEFAULT_GUIDE_GOAL
    && rawQueue === DEFAULT_GUIDE_QUEUE && rawStuck === DEFAULT_GUIDE_STUCK;
  return {
    hero, lang, mode: 'ask', run: null, history: [], roll, squad, choice, profile,
    core: book.heroFor(hero).core, account: null, cleared: null, is_default,
    question: buildGuideTaskPrompt({ hero, lang, roll, squad, choice, profile }),
  };
}

export function midwayGuideSystem(lang) {
  const L = normalizeUiLang(lang);
  return `${deepseekLanguageLock(L)}

You author the Dota 2 Midway of Madness (Puppet King · N5) Visual Battle Sheet. Players scan this mid-game in 10 seconds — never write essays or stat walls.

STEP 1 — INVESTIGATE (call lookup tools in parallel first):
- Always call \`pve_hero_guide\`, \`pve_inrun_decisions\`, \`pve_verified_clears\`, and \`pve_breakthrough_plan\`.
- Also call \`pve_souvenir_compare\` when rolled drops are given, and \`pve_squad_analysis\` when teammates are given.

STEP 2 — CALL \`submit_pve_guide\` WITH ULTRA-CONCISE CARDS:
- The UI attaches icons, win %, replay-measured socket dots, and Lv 1–6 skill icons automatically from keys — do not repeat stat tables or long prose.
- \`verdict\`: 1 punchy sentence (<=45 zh / <=110 en chars).
- \`openings\`: 2–3 souvenirs using exact \`key\` from tools (\`best\`, \`alt\`, \`pick\`, or \`avoid\`) + 1 short phrase (<=24 zh chars).
- \`avoid\`: only critical traps (bad opening, Gorgon’s Gem + Nothl Spear, zero lifesteal / no Satanic pool alert).
- \`build\`: 5–6 hero-specific endgame items using exact \`item_key\` from this hero’s N5 telemetry/pool (never generic off-pool items): pair 5–7 socket containers with Rare (+25%) / Legendary (+35%) Augment Amplification (Common = 0%), stat anchors with Item Stats (+25%–100%), active saves with Legendary Extra Charge (+1, Legendary only) or Item Active (+30%–105%). Never invent socket counts.
- \`socket_tools\`: 3 short gold rules (Upgrader 1,500g, Duplicator 3,125g, Cleanser 625g / Extractor 500g).
- \`skills\`: 2–3 early buys, 1-line Shard/Scepter verdict, 3–4 core augments with max-tier values.
- \`exchange\`: exact budget label, 4–6 compact track chips, 1-line extra-lives fallback.
- \`boss_rules\`: 3–4 crisp trigger → action survival rules for this hero & stuck stage.

FACT & EPISTEMIC RULES:
- Every quoted number, %, cost, cooldown, or damage value must come from a tool result in this run.
- Never claim Luck converts to drop-rate %, Fog-of-War vision, or unverified difficulty/positioning; never put http(s) URLs, raw tool names, or internal engine keys in display strings (keys belong only in \`openings[].key\`, \`avoid[].key\`, and \`build[].item_key\`).`;
}

export function guideCacheKey(version, lang, hero) {
  return `v${version}.${lang}.${hero}.json`;
}

const cleanStr = (v, max = 140) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const isObj = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const hasStr = (v, min = 1) => typeof v === 'string' && v.trim().length >= min;
const UNIVERSAL_SAVES = ['black_king_bar', 'cyclone', 'blink', 'force_staff', 'aether_lens'];

function matchKey(lower, rows, maps) {
  for (const r of rows) if (r.key.toLowerCase() === lower || String(r.name ?? '').toLowerCase() === lower) return r.key;
  for (const m of maps) for (const [k, v] of Object.entries(m)) {
    const o = isObj(v?.name) ? v.name : v;
    if (k.toLowerCase() === lower || (isObj(o) && Object.values(o).some((n) => typeof n === 'string' && n.toLowerCase() === lower))) return k;
  }
  return null;
}

function resolveSouvenirKey(rawKey, summary) {
  const s = String(rawKey ?? '').trim();
  if (!s) return null;
  const k = s.replace(/^(s-|item_dark_carnival_relic_)/, '');
  if (Object.hasOwn(catalog.souvenirs, k)) return k;
  return matchKey(s.toLowerCase(), [...(summary?.opening_souvenirs ?? []), ...(summary?.later_souvenirs ?? [])], [catalog.souvenirs]);
}

function resolveItemKey(rawKey, summary) {
  const s = String(rawKey ?? '').trim();
  if (!s) return null;
  const k = s.replace(/^(i-|item_)/, '');
  const extra = midwayNames?.items ?? {};
  if (Object.hasOwn(catalog.items, k) || Object.hasOwn(counters, k) || Object.hasOwn(extra, k) || UNIVERSAL_SAVES.includes(k)) return k;
  return matchKey(s.toLowerCase(), summary?.final_items ?? [], [catalog.items, counters, extra]);
}

function itemNameFor(key, summary, lang) {
  const row = summary?.final_items?.find((it) => it.key === key);
  if (row?.name) return row.name;
  if (Object.hasOwn(catalog.items, key)) return nameOf(catalog.items[key], lang);
  if (Object.hasOwn(counters, key)) return nameOf(counters[key].name, lang);
  const extra = midwayNames?.items?.[key];
  return extra ? (typeof extra === 'string' ? extra : nameOf(extra, lang)) : key.replace(/_/g, ' ');
}

function itemSocketsFor(key, summary) {
  const row = summary?.final_items?.find((it) => it.key === key) ?? summary?.high_socket_items?.find((it) => it.key === key);
  return typeof row?.sockets === 'number' ? row.sockets : null;
}

function allowedHeroItemsFor(hero, summary) {
  const pool = catalog.roster?.[hero];
  const allowed = new Set([...(pool?.store ?? []), ...(pool?.antiques ?? []), ...(summary?.final_items ?? []).map((x) => x.key), ...UNIVERSAL_SAVES]);
  for (const map of Object.values(catalog.offerUpgrades ?? {})) if (typeof map?.[hero] === 'string') allowed.add(map[hero]);
  return allowed;
}

function allowedHeroSouvenirsFor(hero, summary) {
  const pool = catalog.roster?.[hero];
  return new Set([...(pool?.opening ?? []), ...(pool?.flex ?? []), ...(summary?.opening_souvenirs ?? []).map((r) => r.key), ...(summary?.later_souvenirs ?? []).map((r) => r.key)]);
}

export function validateGuideSpec(raw, { hero, lang }) {
  const fail = (reason) => ({ spec: null, reason });
  if (!isObj(raw)) return fail('root_not_object');
  const summary = n5Meta.heroSummary(hero, lang);
  const allowedItems = allowedHeroItemsFor(hero, summary);
  const allowedSouvenirs = allowedHeroSouvenirsFor(hero, summary);
  const verdict = cleanStr(raw.verdict, 180);
  if (verdict.length < 6) return fail('verdict_too_short');
  if (!Array.isArray(raw.openings) || !raw.openings.length) return fail('openings_empty');
  const openings = [];
  for (let i = 0; i < Math.min(raw.openings.length, 3); i++) {
    const o = raw.openings[i];
    const key = resolveSouvenirKey(o?.key, summary); const note = cleanStr(o?.note, 90);
    if (!key || !allowedSouvenirs.has(key)) return fail(`openings[${i}].key:${String(o?.key ?? '')}`);
    if (!note) return fail(`openings[${i}].note`);
    const m = summary?.opening_souvenirs?.find((r) => r.key === key) ?? summary?.later_souvenirs?.find((r) => r.key === key) ?? null;
    openings.push({ key, icon: `s-${key}`, name: m?.name ?? nameOf(catalog.souvenirs[key], lang), badge: ['best', 'alt', 'pick', 'avoid'].includes(o?.badge) ? o.badge : 'alt', win_pct: typeof m?.win_pct === 'number' ? m.win_pct : null, runs: typeof m?.runs === 'number' ? m.runs : null, note });
  }
  const avoid = (Array.isArray(raw.avoid) ? raw.avoid : []).slice(0, 3).map((a) => {
    const title = cleanStr(a?.title, 60); const reason = cleanStr(a?.reason, 100);
    if (!title || !reason) return null;
    const key = a?.key ? resolveSouvenirKey(a.key, summary) : null;
    return { ...(key ? { key, icon: `s-${key}` } : {}), title, reason };
  }).filter(Boolean);
  if (!Array.isArray(raw.build) || raw.build.length < 4) return fail('build_lt_4');
  const seen = new Set(); const build = [];
  for (let i = 0; i < Math.min(raw.build.length, 6); i++) {
    const b = raw.build[i];
    const item_key = resolveItemKey(b?.item_key, summary); const role = cleanStr(b?.role, 24); const tip = cleanStr(b?.tip, 100);
    if (!item_key || !allowedItems.has(item_key)) return fail(`build[${i}].item_key:${String(b?.item_key ?? '')}`);
    if (!role || !tip) return fail(`build[${i}].role_or_tip`);
    if (seen.has(item_key)) continue;
    seen.add(item_key);
    const m = summary?.final_items?.find((it) => it.key === item_key) ?? null;
    const augments = (Array.isArray(b?.augments) ? b.augments : []).slice(0, 3).map((ag) => {
      const label = cleanStr(ag?.label, 48);
      return label ? { label, tier: ['legendary', 'rare', 'core', 'warn'].includes(ag?.tier) ? ag.tier : 'core' } : null;
    }).filter(Boolean);
    if (!augments.length) return fail(`build[${i}].augments_empty`);
    build.push({ item_key, icon: `i-${item_key}`, name: itemNameFor(item_key, summary, lang), sockets: itemSocketsFor(item_key, summary), is_antique: Boolean(m?.is_antique), parts: Array.isArray(m?.parts) ? m.parts : null, pick_pct: typeof m?.pick_pct === 'number' ? m.pick_pct : null, win_pct: typeof m?.win_pct === 'number' ? m.win_pct : null, role, augments, tip });
  }
  if (build.length < 4) return fail('build_unique_lt_4');
  if (!Array.isArray(raw.socket_tools)) return fail('socket_tools_missing');
  const socket_tools = raw.socket_tools.slice(0, 4).map((t) => { const tool = cleanStr(t?.tool, 36); const action = cleanStr(t?.action, 90); return tool && action ? { tool, action } : null; }).filter(Boolean);
  if (socket_tools.length < 2) return fail('socket_tools_lt_2');
  if (!isObj(raw.skills)) return fail('skills_missing');
  const shard_scepter = cleanStr(raw.skills.shard_scepter, 100);
  const top_augments = (Array.isArray(raw.skills.top_augments) ? raw.skills.top_augments : []).slice(0, 4).map((a) => { const name = cleanStr(a?.name, 48); const value = cleanStr(a?.value, 32); return name && value ? { name, value } : null; }).filter(Boolean);
  if (!shard_scepter || top_augments.length < 2) return fail('skills_incomplete');
  if (!isObj(raw.exchange)) return fail('exchange_missing');
  const exchange = { budget_title: cleanStr(raw.exchange.budget_title, 48), tracks: (Array.isArray(raw.exchange.tracks) ? raw.exchange.tracks : []).slice(0, 8).map((x) => cleanStr(x, 40)).filter(Boolean), survival_alt: cleanStr(raw.exchange.survival_alt, 100) };
  if (!exchange.budget_title || exchange.tracks.length < 2 || !exchange.survival_alt) return fail('exchange_incomplete');
  if (!Array.isArray(raw.boss_rules)) return fail('boss_rules_missing');
  const boss_rules = raw.boss_rules.slice(0, 4).map((r) => { const cue = cleanStr(r?.cue, 40); const action = cleanStr(r?.action, 100); return cue && action ? { cue, action, danger: r?.danger === 'high' ? 'high' : 'med' } : null; }).filter(Boolean);
  if (boss_rules.length < 3) return fail('boss_rules_lt_3');
  const skills = {
    max_order: (summary?.skills?.max_order ?? []).map((ab) => ({ id: ab.id, slot: ab.slot, name: ab.name, icon: `a-${ab.id}` })),
    early_6: (summary?.skills?.levels ?? []).slice(0, 6).map((lv) => ({ level: lv.level, id: lv.id, slot: lv.slot, name: lv.name, icon: `a-${lv.id}` })),
    early_buys: (Array.isArray(raw.skills.early_buys) ? raw.skills.early_buys : []).slice(0, 4).map((x) => cleanStr(x, 32)).filter(Boolean),
    shard_scepter, top_augments,
  };
  return { spec: { verdict, openings, avoid, build, socket_tools, skills, exchange, boss_rules }, reason: null };
}

export function hydrateGuideSpec(raw, opts) {
  return validateGuideSpec(raw, opts).spec;
}

function collectAgentAuthoredText(spec) {
  return [
    spec.verdict,
    ...spec.openings.map((o) => `${o.name}: ${o.note}`),
    ...spec.avoid.map((a) => `${a.title}: ${a.reason}`),
    ...spec.build.map((b) => `${b.name} (${b.role}): ${b.augments.map((x) => x.label).join(', ')} — ${b.tip}`),
    ...spec.socket_tools.map((t) => `${t.tool}: ${t.action}`),
    ...spec.skills.early_buys,
    spec.skills.shard_scepter,
    ...spec.skills.top_augments.map((a) => `${a.name} ${a.value}`),
    spec.exchange.budget_title,
    ...spec.exchange.tracks,
    spec.exchange.survival_alt,
    ...spec.boss_rules.map((r) => `${r.cue}: ${r.action}`),
  ].filter(Boolean).join('\n');
}

export function renderGuideSpecMarkdown(spec, lang) {
  const L = normalizeUiLang(lang);
  return [
    `## ${GUIDE_SECTION_TITLES.overview[L]}\n${[
      `- ${spec.verdict}`,
      ...spec.openings.map((o) => `- **${o.name}**${o.win_pct != null ? ` (${o.win_pct}%)` : ''}：${o.note}`),
      ...spec.avoid.map((a) => `- **${a.title}**：${a.reason}`),
    ].join('\n')}`,
    `## ${GUIDE_SECTION_TITLES.items_sockets[L]}\n${[
      ...spec.build.map((b) => `- **${b.name}**${b.sockets != null ? ` (${b.sockets})` : ''} [${b.role}]：${b.augments.map((x) => x.label).join(' · ')} — ${b.tip}`),
      ...spec.socket_tools.map((t) => `- ${t.tool}：${t.action}`),
    ].join('\n')}`,
    `## ${GUIDE_SECTION_TITLES.progression[L]}\n${[
      ...(spec.skills.max_order.length ? [`- ${spec.skills.max_order.map((a) => a.name).join(' → ')}`] : []),
      ...(spec.skills.shard_scepter ? [`- ${spec.skills.shard_scepter}`] : []),
      ...spec.skills.top_augments.map((a) => `- **${a.name}** ${a.value}`),
    ].join('\n')}`,
    `## ${GUIDE_SECTION_TITLES.finale[L]}\n${[
      ...(spec.exchange.budget_title ? [`- **${spec.exchange.budget_title}**：${spec.exchange.tracks.join(' · ')}`] : []),
      ...(spec.exchange.survival_alt ? [`- ${spec.exchange.survival_alt}`] : []),
      ...spec.boss_rules.map((r) => `- **${r.cue}**：${r.action}`),
    ].join('\n')}`,
  ].join('\n\n');
}

const isUsableGuideText = (text) => {
  const src = String(text ?? '').trim();
  const headings = src.match(/^##\s+\S.+$/gm);
  return Boolean(headings && headings.length >= 2 && src.replace(/^##\s+.+$/gm, '').trim().length >= 40);
};
const isValidGuideSpec = (s) => Boolean(
  isObj(s) && hasStr(s.verdict, 6) && Array.isArray(s.openings) && s.openings.length >= 1
  && Array.isArray(s.build) && s.build.length >= 4 && s.build.every((b) => Array.isArray(b?.augments) && b.augments.length >= 1)
  && Array.isArray(s.socket_tools) && s.socket_tools.length >= 2
  && isObj(s.skills) && hasStr(s.skills.shard_scepter) && Array.isArray(s.skills.top_augments) && s.skills.top_augments.length >= 2
  && isObj(s.exchange) && hasStr(s.exchange.budget_title) && Array.isArray(s.exchange.tracks) && s.exchange.tracks.length >= 2 && hasStr(s.exchange.survival_alt)
  && Array.isArray(s.boss_rules) && s.boss_rules.length >= 3,
);
const isValidCachedGuide = (doc, { version, lang, hero }) => Boolean(
  doc && typeof doc === 'object' && doc.version === version && doc.lang === lang && doc.hero === hero
  && typeof doc.text === 'string' && (isValidGuideSpec(doc.guide_spec) || isUsableGuideText(doc.text)) && Array.isArray(doc.evidence),
);

/**
 * @param {{ updates?: any, store?: { get: (k: string) => Promise<any>, put: (k: string, v: any) => Promise<void> } | null, now?: () => number, version?: number, log?: (m: string) => void }} [deps]
 */
export function createMidwayGuideAgent({ updates = null, store = null, now = Date.now, version = MIDWAY_ADVISOR_VERSION, log = () => {} } = {}) {
  const lookupSpecs = MIDWAY_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  const allToolSpecs = [...lookupSpecs, SUBMIT_PVE_GUIDE_TOOL];
  const allowedReplayTools = new Set(lookupSpecs.map((t) => t.name));
  const memCache = new Map();
  const inFlight = new Map();

  function formatHit(doc, manifestSecret) {
    const manifest = Array.isArray(doc.tool_calls) && doc.tool_calls.length
      ? signTurnManifest({ matchId: 'midway:ask', hero: doc.hero, sourceMode: 'midway_ask', calls: doc.tool_calls, allowedTools: allowedReplayTools, secret: manifestSecret })
      : null;
    return {
      cached: true, version: doc.version, hero: doc.hero, lang: doc.lang, text: doc.text,
      ...(isValidGuideSpec(doc.guide_spec) ? { guide_spec: doc.guide_spec } : {}),
      evidence: doc.evidence, generated_at: doc.generated_at ?? null,
      ...(manifest ? { turn_manifest: manifest } : {}),
    };
  }

  /** @param {any} body @param {{ manifestSecret?: string | Buffer }} [opts] */
  async function readCached(body, { manifestSecret = undefined } = {}) {
    if (!body?.is_default) return null;
    const key = guideCacheKey(version, body.lang, body.hero);
    const mem = memCache.get(key);
    if (isValidCachedGuide(mem, { version, lang: body.lang, hero: body.hero })) return formatHit(mem, manifestSecret);
    if (store?.get) {
      try {
        const stored = await store.get(key);
        if (isValidCachedGuide(stored, { version, lang: body.lang, hero: body.hero })) {
          memCache.set(key, stored);
          return formatHit(stored, manifestSecret);
        }
      } catch (err) {
        log(`midway guide cache read failed (${key}): ${err?.message ?? 'error'}`);
      }
    }
    return null;
  }

  async function executeAgent({ body, complete, signal, onEvent, manifestSecret }) {
    const { hero, lang, question, roll, squad, choice, profile } = body;
    const selected = book.heroFor(hero);
    const [sample, n5, n5Heroes] = await Promise.all([updates?.sample?.(selected), updates?.n5?.(selected), updates?.n5Heroes?.()]);
    signal?.throwIfAborted();

    const toolCtx = { body, match: null, sample, n5, n5Heroes, trace: null };
    const collectedEvidence = [];
    const seenEv = new Set();
    const recordEvidence = (raw) => {
      for (const item of Array.isArray(raw?._evidence) ? raw._evidence : []) {
        if (!item || typeof item.kind !== 'string' || typeof item.label !== 'string' || typeof item.detail !== 'string') continue;
        const k = `${item.kind}|${item.label}|${item.detail}`;
        if (!seenEv.has(k)) { seenEv.add(k); collectedEvidence.push({ kind: item.kind, label: item.label, detail: item.detail }); }
      }
    };

    const brief = {
      mode: 'guide', lang, hero: nameOf(selected, lang), hero_key: hero, is_default_guide: body.is_default,
      exchange_budget: choice, player_profile: profile,
      ...(roll.length ? { dropped_souvenirs_to_compare: roll } : {}),
      ...(squad.length ? { squad_teammates: squad.map((k) => ({ key: k, name: nameOf(book.heroFor(k), lang) })) } : {}),
    };
    const messages = [{ role: 'user', content: JSON.stringify(brief) }, { role: 'assistant', content: 'Understood.' }, { role: 'user', content: question }];
    const runTool = async (toolName, toolArgs) => { const raw = runMidwayTool(toolName, toolArgs, toolCtx); recordEvidence(raw); return stripToolEvidence(raw); };
    const system = midwayGuideSystem(lang);

    const run = await runAgent({
      complete, system, messages, tools: allToolSpecs, runTool, streamText: true, ...INTERACTIVE_LLM_PROFILE,
      isFinal: (c) => c.name === SUBMIT_PVE_GUIDE_TOOL.name, finalTools: [SUBMIT_PVE_GUIDE_TOOL.name],
      maxSteps: MIDWAY_GUIDE_BUDGET.maxSteps, maxToolCalls: MIDWAY_GUIDE_BUDGET.maxToolCalls, maxToolChars: MIDWAY_GUIDE_BUDGET.maxToolChars,
      signal, onEvent,
    });

    let transcript = [...(run.transcript ?? [])];
    let totalUsage = { input: run.usage?.input ?? 0, output: run.usage?.output ?? 0 };
    let repairRounds = 0;

    const evaluateRun = (cand, curTranscript) => {
      const sources = [brief, ...visibleResultsOf(curTranscript)];
      if (cand.status === 'final' && cand.final) {
        const { spec, reason } = validateGuideSpec(cand.final, { hero, lang });
        if (!spec) return { ok: false, kind: 'schema', reason, spec: null, text: '', problems: [{ kind: 'schema', text: reason || 'invalid_submit_pve_guide_schema' }] };
        const check = verifyMidwayReply(collectAgentAuthoredText(spec), { sources, body, match: null, trace: null, transcript: curTranscript, lang, maxToolChars: MIDWAY_GUIDE_BUDGET.maxToolChars });
        return { ok: check.problems.length === 0, kind: 'spec', reason: null, spec, text: renderGuideSpecMarkdown(spec, lang), problems: check.problems };
      }
      if (cand.status === 'answered' && isUsableGuideText(cand.text)) {
        const check = verifyMidwayReply(cand.text, { sources, body, match: null, trace: null, transcript: curTranscript, lang, maxToolChars: MIDWAY_GUIDE_BUDGET.maxToolChars });
        return { ok: check.problems.length === 0, kind: 'text', reason: null, spec: null, text: cand.text.trim(), problems: check.problems };
      }
      return { ok: false, kind: 'missing', reason: 'submit_pve_guide_required', spec: null, text: '', problems: [{ kind: 'schema', text: 'submit_pve_guide_required' }] };
    };

    let evaluated = evaluateRun(run, transcript);
    if (!evaluated.ok && !signal?.aborted) {
      repairRounds = 1;
      const repairPrompt = evaluated.kind === 'schema' || evaluated.kind === 'missing'
        ? `Invalid submit_pve_guide (${evaluated.reason || 'schema'}). Fix that field and call submit_pve_guide with valid in-pool openings, >=4 in-pool build items each with >=1 augment, >=2 socket_tools, skills (shard_scepter + >=2 top_augments), exchange (budget_title + >=2 tracks + survival_alt), and >=3 boss_rules.`
        : `${buildMidwayRepairMessage(evaluated.problems, lang)} Call submit_pve_guide with the corrected compact battle sheet.`;
      const baseMsgs = run.messages ?? messages;
      const lastMsg = baseMsgs.at(-1);
      const pendingCalls = lastMsg?.role === 'assistant' && Array.isArray(lastMsg.tool_calls) ? lastMsg.tool_calls : [];
      const repairMessages = pendingCalls.length
        ? [...baseMsgs, ...pendingCalls.map((c) => ({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(c.function?.name === SUBMIT_PVE_GUIDE_TOOL.name ? { error: 'invalid_submission', detail: repairPrompt } : { error: 'not_run' }) }))]
        : [...baseMsgs, { role: 'user', content: repairPrompt }];
      const repairRun = await runAgent({
        complete, system, messages: repairMessages, ...INTERACTIVE_LLM_PROFILE,
        tools: allToolSpecs, runTool, isFinal: (c) => c.name === SUBMIT_PVE_GUIDE_TOOL.name, finalTools: [SUBMIT_PVE_GUIDE_TOOL.name],
        maxSteps: 3, maxToolCalls: 3, maxToolChars: MIDWAY_GUIDE_BUDGET.maxToolChars, signal, onEvent,
      });
      transcript = [...transcript, ...(repairRun.transcript ?? [])];
      totalUsage = { input: totalUsage.input + (repairRun.usage?.input ?? 0), output: totalUsage.output + (repairRun.usage?.output ?? 0) };
      evaluated = evaluateRun(repairRun, transcript);
    }

    const tool_calls = transcript.map((t) => ({ name: t.name, args: t.args }));
    if (!evaluated.ok || (!evaluated.spec && !isUsableGuideText(evaluated.text))) {
      log(`midway guide unsupported (${hero}/${lang}): ${evaluated.kind} ${evaluated.problems.map((p) => `${p.kind}:${p.text}`).join('; ').slice(0, 180)}`);
      return { status: 'unsupported_answer', tool_calls, tool_details: tool_calls, repair_rounds: repairRounds, usage: totalUsage };
    }

    const s = n5Meta.heroSummary(hero, lang);
    const fallback = s ? [{ kind: 'sample', label: `${s.hero} · N5 #${s.rank} (${s.win_rate_pct}%)`, detail: `${s.window} · ${s.opening_souvenirs.slice(0, 3).map((o) => `${o.name} ${o.win_pct}%`).join(' · ')}` }] : [];
    const evidence = (collectedEvidence.length ? collectedEvidence : fallback).slice(0, 8);
    const generated_at = new Date(now()).toISOString();
    const manifest = signTurnManifest({ matchId: 'midway:ask', hero, sourceMode: 'midway_ask', calls: tool_calls, allowedTools: allowedReplayTools, secret: manifestSecret });

    return {
      status: 'ok', prompt_version: version, cached: false, version, generated_at,
      text: evaluated.text, ...(evaluated.spec ? { guide_spec: evaluated.spec } : {}),
      unverified: evaluated.problems,
      stream_matches: Boolean(run.status === 'answered' && !evaluated.spec && repairRounds === 0 && evaluated.problems.length === 0),
      evidence, tool_calls, tool_details: tool_calls, repair_rounds: repairRounds, usage: totalUsage,
      ...(manifest ? { turn_manifest: manifest } : {}),
    };
  }

  async function persistDefault(key, body, out) {
    const record = {
      version, hero: body.hero, lang: body.lang, text: out.text,
      ...(out.guide_spec ? { guide_spec: out.guide_spec } : {}),
      evidence: out.evidence, tool_calls: Array.isArray(out.tool_calls) ? out.tool_calls : [], generated_at: out.generated_at,
    };
    memCache.set(key, record);
    if (store?.put) {
      try { await store.put(key, record); } catch (err) { log(`midway guide cache write failed (${key}): ${err?.message ?? 'error'}`); }
    }
  }

  /** @param {{ body: any, complete: Function, signal?: AbortSignal, onEvent?: (e: any) => void, manifestSecret?: string | Buffer, isByok?: boolean }} opts */
  async function generate({ body, complete, signal = undefined, onEvent = undefined, manifestSecret = undefined, isByok = false }) {
    const canCache = Boolean(body?.is_default && !isByok);
    if (canCache) {
      const hit = await readCached(body, { manifestSecret });
      if (hit) return { status: 'ok', stream_matches: false, unverified: [], tool_calls: [], tool_details: [], repair_rounds: 0, usage: { input: 0, output: 0 }, ...hit };
      const key = guideCacheKey(version, body.lang, body.hero);
      const existing = inFlight.get(key);
      if (existing) {
        const out = await new Promise((resolve, reject) => {
          if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
          const onAbort = () => reject(signal.reason ?? new Error('aborted'));
          signal?.addEventListener('abort', onAbort, { once: true });
          existing.then((v) => { signal?.removeEventListener('abort', onAbort); resolve(v); }, (e) => { signal?.removeEventListener('abort', onAbort); reject(e); });
        });
        if (out?.status === 'ok') {
          const fresh = await readCached(body, { manifestSecret });
          return fresh ? { status: 'ok', stream_matches: false, unverified: [], tool_calls: [], tool_details: [], repair_rounds: 0, usage: { input: 0, output: 0 }, ...fresh } : { ...out, stream_matches: false };
        }
        return out;
      }
      const sharedSignal = AbortSignal.timeout(90_000);
      const p = (async () => {
        const out = await executeAgent({ body, complete, signal: sharedSignal, onEvent: (e) => { if (!signal?.aborted) onEvent?.(e); }, manifestSecret });
        if (out.status === 'ok') await persistDefault(key, body, out);
        return out;
      })();
      inFlight.set(key, p);
      p.finally(() => { if (inFlight.get(key) === p) inFlight.delete(key); }).catch(() => {});
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
        const onAbort = () => reject(signal.reason ?? new Error('aborted'));
        signal?.addEventListener('abort', onAbort, { once: true });
        p.then((v) => { signal?.removeEventListener('abort', onAbort); resolve(v); }, (e) => { signal?.removeEventListener('abort', onAbort); reject(e); });
      });
    }
    return executeAgent({ body, complete, signal, onEvent, manifestSecret });
  }

  return { version, parse: parseMidwayGuideBody, readCached, generate };
}
