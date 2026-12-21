/**
 * Agent-Core PvE Guide Generator (`POST /api/pve/guide` & `GET /api/pve/guide/:hero`).
 *
 * Instead of static hand-written build copy or generic boilerplate bolted onto a chat sidebar,
 * this agent calls the grounded Midway tools (`pve_hero_guide`, `pve_inrun_decisions`,
 * `pve_verified_clears`, `pve_breakthrough_plan`, `pve_souvenir_compare`, `pve_squad_analysis`),
 * verifies every claim through `verifyMidwayReply`, and produces a structured 4-section N5 guide
 * featuring hero-specific per-item socket & augment strategy.
 *
 * Default hero guides (standard 40-point solo Cogliacci baseline, zero PII) are cached per
 * `(version, lang, hero)` in memory + durable JSON store (GCS in prod, local disk in DSH) with
 * single-flight deduplication so cache hits return instantaneously with zero LLM spend.
 * Custom run contexts (ticked 3-drops, custom points, squad, stuck boss) stream a freshly
 * synthesized personalized guide on demand.
 */
import { deepseekLanguageLock, normalizeUiLang } from '../../aiLanguage.js';
import { runVerifiedTextAgent, visibleResultsOf } from '../verifiedRunner.js';
import { signTurnManifest } from '../chatManifest.js';
import { book, n5Meta } from './data.js';
import { nameOf } from './guide.js';
import {
  MIDWAY_TOOLS,
  resolveMidwayHero,
  runMidwayTool,
  stripToolEvidence,
} from './tools.js';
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
  overview: {
    en: 'Core Gameplan & Opening Souvenirs',
    zh: '核心定调与开局决策',
    ru: 'Основа сборки и стартовые сувениры',
    es: 'Plan principal y recuerdos iniciales',
  },
  items_sockets: {
    en: 'Endgame Build & Per-Item Socket / Augment Plan',
    zh: '终局出装与逐件词条强化思路',
    ru: 'Итоговые предметы и план усилений по гнёздам',
    es: 'Build final y mejoras por objeto y ranuras',
  },
  progression: {
    en: 'Early Buys, Skill Order & Core Augments',
    zh: '前期过渡、加点与核心强化抓位',
    ru: 'Ранние покупки, прокачка и ключевые усиления',
    es: 'Compras tempranas, habilidades y mejoras clave',
  },
  finale: {
    en: 'Strange Exchange & Cogliacci Finale / Encore Plan',
    zh: '局外点数与木偶王/安可通关剧本',
    ru: 'Обмен диковин и план на Кольяччи / Бис',
    es: 'Intercambio y plan contra Cogliacci / Bis',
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
  solo: { en: 'Solo queue', zh: '单排', ru: 'соло', es: 'en solitario' },
  party: { en: 'Party queue', zh: '组排', ru: 'в группе', es: 'en grupo' },
};

function buildGuideTaskPrompt({ hero, lang, roll, squad, choice, profile }) {
  const L = (v) => nameOf(v, lang);
  const heroName = L(book.heroFor(hero));
  const choices = book.choicesFor(hero, lang);
  const rollNames = roll.map((k) => choices.find((c) => c.key === k)?.name ?? k);
  const squadNames = squad.map((k) => L(book.heroFor(k)));
  const queueText = L(QUEUE_LABELS[profile.queue]);
  const stuckText = L(STUCK_LABELS[profile.stuck]);

  if (lang === 'zh') {
    const parts = [
      `为 ${heroName} 撰写一份可直接照着打的「迷乱奇境 · 木偶王 N5」实战攻略。`,
      `当前对局条件：${choice.points} 点局外奇异交易所（目标：${choice.goal}）、${queueText}、重点突破阶段：${stuckText}。`,
    ];
    if (rollNames.length) parts.push(`本局已刷到/待选纪念品：${rollNames.join(' / ')} — 必须在第一节给出明确三选一结论、检查致命负协同，并围绕选中开局调整后续出装与词条强化。`);
    if (squadNames.length) parts.push(`当前队友阵容：${squadNames.join('、')} — 结合团队职能缺口与光环协同调整出装和木偶王分工。`);
    parts.push('严格按系统要求的 4 个二级标题输出，第 2 节必须逐件写清该英雄真实终局核心装的精确孔数与对应词条强化方案（强化增幅 / 装备属性 / 传说额外充能 / 装备主动 / 核心技能词条 / 镶嵌工具与诡异负面净化）。');
    return parts.join('\n');
  }
  if (lang === 'ru') {
    const parts = [
      `Напиши практический гайд по N5 («Балаган безумия · Король кукол») для ${heroName}.`,
      `Параметры забега: ${choice.points} очков Обмена диковин (цель: ${choice.goal}), ${queueText}, фокус: ${stuckText}.`,
    ];
    if (rollNames.length) parts.push(`Выпавшие сувениры: ${rollNames.join(' / ')} — выбери лучший, проверь фатальные анти-синергии и адаптируй сборку под него.`);
    if (squadNames.length) parts.push(`Союзники: ${squadNames.join(', ')} — учти роли и ауры команды.`);
    parts.push('Строго используй 4 заголовка уровня ## из системной инструкции; в разделе 2 распиши каждый ключевой итоговый предмет героя с точным числом гнёзд и планом вставки усилений.');
    return parts.join('\n');
  }
  if (lang === 'es') {
    const parts = [
      `Escribe una guía práctica de N5 (Circo de la Locura · Rey Marioneta) para ${heroName}.`,
      `Contexto de partida: ${choice.points} puntos de Intercambio (objetivo: ${choice.goal}), ${queueText}, foco: ${stuckText}.`,
    ];
    if (rollNames.length) parts.push(`Recuerdos disponibles: ${rollNames.join(' / ')} — elige el mejor, comprueba antisinergias letales y adapta la build.`);
    if (squadNames.length) parts.push(`Aliados: ${squadNames.join(', ')} — ajusta auras y roles del equipo.`);
    parts.push('Usa exactamente los 4 títulos ## de las instrucciones del sistema; en la sección 2 detalla cada objeto final clave de este héroe con sus ranuras exactas y plan de mejoras.');
    return parts.join('\n');
  }
  const parts = [
    `Write a concrete, playable Midway of Madness (Puppet King · N5) run guide for ${heroName}.`,
    `Run context: ${choice.points} Strange Exchange points (goal: ${choice.goal}), ${queueText}, focus stage: ${stuckText}.`,
  ];
  if (rollNames.length) parts.push(`Rolled souvenirs to pick from: ${rollNames.join(' / ')} — give a clear pick verdict, check fatal anti-synergies, and adapt items/sockets to the chosen start.`);
  if (squadNames.length) parts.push(`Teammates: ${squadNames.join(', ')} — adapt team roles, auras, and Cogliacci rescue/thief duties.`);
  parts.push('Use the exact 4 ## headings from the system prompt; in Section 2 detail each core endgame item for this hero with its exact measured socket count and concrete socket/augment placement plan.');
  return parts.join('\n');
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
  const is_default = (
    roll.length === 0
    && squad.length === 0
    && points === DEFAULT_GUIDE_POINTS
    && rawGoal === DEFAULT_GUIDE_GOAL
    && rawQueue === DEFAULT_GUIDE_QUEUE
    && rawStuck === DEFAULT_GUIDE_STUCK
  );
  const core = book.heroFor(hero).core;
  const question = buildGuideTaskPrompt({ hero, lang, roll, squad, choice, profile });

  return {
    hero,
    lang,
    mode: 'ask',
    run: null,
    history: [],
    roll,
    squad,
    choice,
    profile,
    core,
    account: null,
    cleared: null,
    is_default,
    question,
  };
}

export function midwayGuideSystem(lang) {
  const L = normalizeUiLang(lang);
  const h1 = GUIDE_SECTION_TITLES.overview[L];
  const h2 = GUIDE_SECTION_TITLES.items_sockets[L];
  const h3 = GUIDE_SECTION_TITLES.progression[L];
  const h4 = GUIDE_SECTION_TITLES.finale[L];

  return `${deepseekLanguageLock(L)}

You are the Dota 2 Midway of Madness (Puppet King · N5) Build & Run Guide Author. You write the primary, hero-specific, player-ready N5 guide displayed directly on the hero page — NOT a chat reply and NOT generic boilerplate.

INVESTIGATION FIRST (call tools in parallel before writing a single word):
- Always call \`pve_hero_guide\` (for the hero's 25,790-run N5 telemetry, opening/later souvenirs, top endgame items with replay-measured socket counts & placements, all 4 per-hero N5 item-level augments & hero-matched hosts, Lv 1–15 leveling, top 8 augments, lifesteal pool checks, and verified Cogliacci damage), \`pve_inrun_decisions\` (for Valve socket tools, item-augment rarity traps, Backstage NPCs, and anti-synergy checks), \`pve_verified_clears\` (for real N5 clear socketed builds), and \`pve_breakthrough_plan\` (for exact Strange Exchange allocation and boss/Cogliacci drills).
- If dropped souvenirs are provided in the brief, ALSO call \`pve_souvenir_compare\` on those souvenirs to check Valve tooltips, real N5 win rates, and deterministic fatal anti-synergies.
- If teammates are provided in the brief, ALSO call \`pve_squad_analysis\` to align team roles, auras, and rescue/thief duties.

REQUIRED 4-SECTION STRUCTURE (start immediately with the first heading — no greeting, no preamble):

## ${h1}
- State the hero’s real N5 standing (rank, win %, run sample) and core N5 win condition in 1–2 crisp sentences.
- Recommend the highest-impact opening souvenirs from real N5 telemetry (with win % and runs, noting why they outperform or fit this hero’s kit). If the player provided rolled drops, open with a direct pick verdict and flag any fatal/severe anti-synergy immediately.
- Note any critical pool constraint (e.g. zero lifesteal or no Satanic in pool) or deadly souvenir trap if relevant to this hero.

## ${h2}
- This is the heart of the guide. Build a concrete, **hero-specific** 6-slot endgame plan grounded strictly in this hero’s real N5 final items, crafted antiques, and replay-measured socket counts — NEVER mention generic items outside this hero’s pool or telemetry.
- Walk through the hero’s key endgame items **item-by-item with exact socket counts** (where known from tools; never invent a socket count if null) and explain the concrete **socket & augment placement strategy**:
  - **5–7 socket high-container items** (from this hero’s \`high_socket_items\`): concentrate the hero’s strongest skill/souvenir augments here and pair with **Rare (+25%) or Legendary (+35%) Augment Amplification** (explicitly warning that Common Augment Amplification is 0%).
  - **High-stat anchors** (e.g. items with replay-verified Item Stats placements from tools): explain why **Item Stats** (+25% to +100%, doubling stats at Legendary) scales this hero’s damage, crit, armor, or spell output.
  - **Active save / utility items** (ONLY true active items returned in the hero’s active hosts / personal save): explain where **Legendary Extra Charge (+1)** (explicitly warning Common/Uncommon/Rare give +0!) or **Item Active** (+30% to +105%) delivers the biggest survival or burst payoff.
  - **Socket tools & Backstage NPCs**: give 2–3 crisp, hero-relevant gold priorities for Upgrader (1,500g / Pogo), Extractor (500g / Recycleseus), Duplicator (3,125g / Smitty + Ditto), and Cleanser (625g to purge lethal Eldritch downsides before Act II bosses & Cogliacci).
- Mention once concisely that endgame items and augments carry survivor bias.

## ${h3}
- Early shop buys & Aghanim’s Shard / Scepter real N5 adoption and timing.
- Real N5 Lv 1–15 skill maxing order and early leveling checkpoints.
- Top skill & souvenir augments to prioritize (quoting exact Valve rarity scaling where helpful) and which ones merit Upgrader/Duplicator investment.

## ${h4}
- Exact Strange Exchange point allocation for the requested budget (and the extra-lives option if struggling to clear).
- Concrete boss/stage survival adjustments for the requested focus stage and queue (solo vs party): personal defensive active timing, Cogliacci Finale & Encore key-move discipline (Spotlight, Wheels, Unicycle, Box Rescue, Clown Thief) tailored to this hero’s kit.

STRICT FACT & EPISTEMIC RULES
- Every number, N5 win rate, pick rate, socket count, gold cost, HP value, Cog cost, cooldown, and damage stat MUST come from a tool result in this run. Never invent or extrapolate numbers.
- If a tool reports \`null\` or a \`gaps\` entry (e.g. an item with unknown socket count), do not guess a number.
- Distinguish minute-0 opening souvenirs (no survivor bias) from endgame items, later souvenirs, and augments (survivor-biased).
- Never claim Luck converts to a drop-rate %, never claim Fog-of-War vision, never cite unverified difficulty or positioning, and never include external http(s) URLs, raw tool names, or internal engine keys.
- Write concisely, densely, and practically in clean Markdown bullets — zero filler, zero chatty sign-off.`;
}

export function guideCacheKey(version, lang, hero) {
  // Flat key compatible with createFileStore & createBucketStore (/^[A-Za-z0-9][A-Za-z0-9._-]{0,180}$/).
  return `v${version}.${lang}.${hero}.json`;
}

function isUsableGuideText(text) {
  const src = String(text ?? '').trim();
  if (!src) return false;
  const headings = src.match(/^##\s+\S.+$/gm);
  if (!headings || headings.length < 2) return false;
  const bodyOnly = src.replace(/^##\s+.+$/gm, '').trim();
  return bodyOnly.length >= 40;
}

function isValidCachedGuide(doc, { version, lang, hero }) {
  return Boolean(
    doc
    && typeof doc === 'object'
    && doc.version === version
    && doc.lang === lang
    && doc.hero === hero
    && typeof doc.text === 'string'
    && isUsableGuideText(doc.text)
    && Array.isArray(doc.evidence),
  );
}

/**
 * Create the cached, single-flight PvE Guide Agent.
 * @param {{
 *   updates?: { sample?: Function, n5?: Function, n5Heroes?: Function } | null,
 *   store?: { get: (key: string) => Promise<any>, put: (key: string, value: any) => Promise<void> } | null,
 *   now?: () => number,
 *   version?: number,
 *   log?: (msg: string) => void,
 * }} [deps]
 */
export function createMidwayGuideAgent({
  updates = null,
  store = null,
  now = Date.now,
  version = MIDWAY_ADVISOR_VERSION,
  log = () => {},
} = {}) {
  const toolSpecs = MIDWAY_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  const allowedTools = new Set(toolSpecs.map((t) => t.name));
  /** @type {Map<string, any>} */
  const memCache = new Map();
  /** @type {Map<string, Promise<any>>} */
  const inFlight = new Map();

  function formatHit(doc, manifestSecret) {
    const manifest = Array.isArray(doc.tool_calls) && doc.tool_calls.length
      ? signTurnManifest({
          matchId: 'midway:ask',
          hero: doc.hero,
          sourceMode: 'midway_ask',
          calls: doc.tool_calls,
          allowedTools,
          secret: manifestSecret,
        })
      : null;
    return {
      cached: true,
      version: doc.version,
      hero: doc.hero,
      lang: doc.lang,
      text: doc.text,
      evidence: doc.evidence,
      generated_at: doc.generated_at ?? null,
      ...(manifest ? { turn_manifest: manifest } : {}),
    };
  }

  /**
   * Read a cached default hero guide without spending any LLM quota.
   * @param {any} body
   * @param {{ manifestSecret?: string | Buffer }} [opts]
   */
  async function readCached(body, { manifestSecret = undefined } = {}) {
    if (!body?.is_default) return null;
    const key = guideCacheKey(version, body.lang, body.hero);
    const mem = memCache.get(key);
    if (isValidCachedGuide(mem, { version, lang: body.lang, hero: body.hero })) {
      return formatHit(mem, manifestSecret);
    }
    if (store && typeof store.get === 'function') {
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

  /** Execute one verified Agent run for a hero guide. */
  async function executeAgent({ body, complete, signal, onEvent, manifestSecret }) {
    const { hero, lang, question, roll, squad, choice, profile } = body;
    const selected = book.heroFor(hero);
    const [sample, n5, n5Heroes] = await Promise.all([
      updates?.sample?.(selected),
      updates?.n5?.(selected),
      updates?.n5Heroes?.(),
    ]);
    signal?.throwIfAborted();

    const toolCtx = { body, match: null, sample, n5, n5Heroes, trace: null };
    const collectedEvidence = [];
    const seenEv = new Set();
    const recordEvidence = (raw) => {
      const list = raw?._evidence;
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item || typeof item.kind !== 'string' || typeof item.label !== 'string' || typeof item.detail !== 'string') continue;
        const k = `${item.kind}|${item.label}|${item.detail}`;
        if (seenEv.has(k)) continue;
        seenEv.add(k);
        collectedEvidence.push({ kind: item.kind, label: item.label, detail: item.detail });
      }
    };

    const brief = {
      mode: 'guide',
      lang,
      hero: nameOf(selected, lang),
      hero_key: hero,
      is_default_guide: body.is_default,
      exchange_budget: choice,
      player_profile: profile,
      ...(roll.length ? { dropped_souvenirs_to_compare: roll } : {}),
      ...(squad.length ? { squad_teammates: squad.map((k) => ({ key: k, name: nameOf(book.heroFor(k), lang) })) } : {}),
    };
    const messages = [
      { role: 'user', content: JSON.stringify(brief) },
      { role: 'assistant', content: 'Understood.' },
      { role: 'user', content: question },
    ];

    const runTool = async (toolName, toolArgs) => {
      const raw = runMidwayTool(toolName, toolArgs, toolCtx);
      recordEvidence(raw);
      return stripToolEvidence(raw);
    };

    const res = await runVerifiedTextAgent({
      complete,
      system: midwayGuideSystem(lang),
      messages,
      tools: toolSpecs,
      runTool,
      budget: MIDWAY_GUIDE_BUDGET,
      signal,
      onEvent,
      lang,
      sightFallback: '',
      extraResult: { prompt_version: version },
      verify: (answerText, transcript, maxToolChars) => verifyMidwayReply(answerText, {
        sources: [brief, ...visibleResultsOf(transcript)],
        body,
        match: null,
        trace: null,
        transcript,
        lang,
        maxToolChars,
      }),
      buildRepairMessage: (problems) => buildMidwayRepairMessage(problems, lang),
    });

    if (res.status !== 'ok') {
      return {
        status: 'unsupported_answer',
        tool_calls: res.tool_calls,
        tool_details: res.tool_details,
        repair_rounds: res.repair_rounds,
        usage: res.usage,
      };
    }

    const fatalPostRepair = (res.unverified ?? []).some((p) => (
      p.kind === 'pve_epistemic'
      || p.kind === 'raw_key'
      || p.kind === 'language'
    ));
    // Reject fallback-only omission notices or malformed replies before returning ok or caching.
    if (fatalPostRepair || !isUsableGuideText(res.text)) {
      return {
        status: 'unsupported_answer',
        tool_calls: res.tool_calls,
        tool_details: res.tool_details,
        repair_rounds: res.repair_rounds,
        usage: res.usage,
      };
    }

    const fallback = (() => {
      const s = n5Meta.heroSummary(hero, lang);
      if (!s) return [];
      const topOpen = s.opening_souvenirs.slice(0, 3).map((o) => `${o.name} ${o.win_pct}%`).join(' · ');
      return [{ kind: 'sample', label: `${s.hero} · N5 #${s.rank} (${s.win_rate_pct}%)`, detail: `${s.window} · ${topOpen}` }];
    })();
    const evidence = (collectedEvidence.length ? collectedEvidence : fallback).slice(0, 8);
    const generated_at = new Date(now()).toISOString();
    const manifest = signTurnManifest({
      matchId: 'midway:ask',
      hero,
      sourceMode: 'midway_ask',
      calls: res.tool_calls,
      allowedTools,
      secret: manifestSecret,
    });

    return {
      ...res,
      cached: false,
      version,
      generated_at,
      evidence,
      ...(manifest ? { turn_manifest: manifest } : {}),
    };
  }

  async function persistDefault(key, body, out) {
    const record = {
      version,
      hero: body.hero,
      lang: body.lang,
      text: out.text,
      evidence: out.evidence,
      tool_calls: Array.isArray(out.tool_calls) ? out.tool_calls : [],
      generated_at: out.generated_at,
    };
    memCache.set(key, record);
    if (store && typeof store.put === 'function') {
      try {
        await store.put(key, record);
      } catch (err) {
        log(`midway guide cache write failed (${key}): ${err?.message ?? 'error'}`);
      }
    }
  }

  /**
   * Generate (or return cached) Agent-authored N5 guide.
   * Default server-key runs are single-flight deduplicated and persisted to cache on verified success.
   * @param {{
   *   body: any,
   *   complete: Function,
   *   signal?: AbortSignal,
   *   onEvent?: (event: any) => void,
   *   manifestSecret?: string | Buffer,
   *   isByok?: boolean,
   * }} opts
   */
  async function generate({ body, complete, signal = undefined, onEvent = undefined, manifestSecret = undefined, isByok = false }) {
    const canCache = Boolean(body?.is_default && !isByok);
    if (canCache) {
      const hit = await readCached(body, { manifestSecret });
      if (hit) {
        return {
          status: 'ok',
          stream_matches: false,
          unverified: [],
          tool_calls: [],
          tool_details: [],
          repair_rounds: 0,
          usage: { input: 0, output: 0 },
          ...hit,
        };
      }

      const key = guideCacheKey(version, body.lang, body.hero);
      const existing = inFlight.get(key);
      if (existing) {
        // Wait for the shared generation while still respecting this caller's abort signal.
        const out = await new Promise((resolve, reject) => {
          if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
          const onAbort = () => reject(signal.reason ?? new Error('aborted'));
          signal?.addEventListener('abort', onAbort, { once: true });
          existing.then(
            (val) => { signal?.removeEventListener('abort', onAbort); resolve(val); },
            (err) => { signal?.removeEventListener('abort', onAbort); reject(err); },
          );
        });
        if (out?.status === 'ok') {
          const fresh = await readCached(body, { manifestSecret });
          if (fresh) {
            return {
              status: 'ok',
              stream_matches: false,
              unverified: [],
              tool_calls: [],
              tool_details: [],
              repair_rounds: 0,
              usage: { input: 0, output: 0 },
              ...fresh,
            };
          }
          return { ...out, stream_matches: false };
        }
        return out;
      }

      // Detached bounded timeout for shared default guide so one client disconnecting doesn't kill the cache fill.
      const sharedSignal = AbortSignal.timeout(90_000);
      const p = (async () => {
        const out = await executeAgent({
          body,
          complete,
          signal: sharedSignal,
          onEvent: (e) => { if (!signal?.aborted) onEvent?.(e); },
          manifestSecret,
        });
        if (out.status === 'ok') await persistDefault(key, body, out);
        return out;
      })();
      inFlight.set(key, p);
      p.finally(() => { if (inFlight.get(key) === p) inFlight.delete(key); }).catch(() => {});

      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
        const onAbort = () => reject(signal.reason ?? new Error('aborted'));
        signal?.addEventListener('abort', onAbort, { once: true });
        p.then(
          (val) => { signal?.removeEventListener('abort', onAbort); resolve(val); },
          (err) => { signal?.removeEventListener('abort', onAbort); reject(err); },
        );
      });
    }

    return executeAgent({ body, complete, signal, onEvent, manifestSecret });
  }

  return {
    version,
    parse: parseMidwayGuideBody,
    readCached,
    generate,
  };
}
