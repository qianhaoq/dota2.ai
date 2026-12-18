/**
 * Deterministic Tier-0 + Verifier Mutation + Tier-1 Live Rubric Evaluator for the AI-Native PvE Coach.
 *
 * Pure and offline by default ($0 LLM cost). Live model runs are driven by `scripts/eval-pve.mjs --live`
 * with explicit balance/budget checks.
 */
import { projectMatch } from './match.js';
import { parseMidwayBody } from './advisor.js';
import { aboutOfMidwayTool, runMidwayTool, stripToolEvidence } from './tools.js';
import { verifyMidwayReply } from './verify.js';

function getPath(obj, pathExpr) {
  const parts = String(pathExpr).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

function parseExpectedLiteral(raw) {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) return raw.slice(1, -1);
  if (raw === 'null') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  return raw;
}

/**
 * Tier-0 deterministic fact-exposure evaluation ($0 LLM cost).
 * Verifies every scenario in `evals/pve/cases.json` parses cleanly and exposes every required
 * tool fact path and localized string without calling a model.
 */
export function evaluateMidwayTier0(cases) {
  const results = [];
  for (const c of cases) {
    const failures = [];
    const parsed = parseMidwayBody(c.body);
    if (parsed.error) {
      failures.push(`parseMidwayBody failed: ${parsed.error}`);
      results.push({ id: c.id, category: c.category, lang: c.lang, ok: false, failures });
      continue;
    }
    const match = c.mock_match ? projectMatch(c.mock_match, String(c.mock_match.match_id), parsed.lang) : null;
    if (c.mock_match && !match) {
      failures.push('mock_match failed projectMatch');
    }
    const ctx = { body: parsed, match, sample: null, trace: c.mock_trace ?? null };
    for (const check of c.tool_checks ?? []) {
      const raw = runMidwayTool(check.tool, check.args ?? {}, ctx);
      if (!raw || raw.error) {
        failures.push(`${check.tool} returned error: ${raw?.error ?? 'empty'}`);
        continue;
      }
      const visible = stripToolEvidence(raw);
      const serialized = JSON.stringify(visible);
      // Smoke-check human-readable step label does not throw.
      aboutOfMidwayTool(check.tool, check.args ?? {}, parsed.lang);
      for (const expr of check.expect_paths ?? []) {
        const eqIdx = expr.indexOf('=');
        const path = eqIdx >= 0 ? expr.slice(0, eqIdx) : expr;
        const actual = getPath(visible, path);
        if (eqIdx >= 0) {
          const expected = parseExpectedLiteral(expr.slice(eqIdx + 1));
          if (actual !== expected) {
            failures.push(`${check.tool} path ${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
          }
        } else if (actual === undefined || actual === null) {
          failures.push(`${check.tool} missing path ${path}`);
        }
      }
      for (const needle of check.expect_contains ?? []) {
        if (!serialized.includes(needle)) {
          failures.push(`${check.tool} output missing "${needle}"`);
        }
      }
    }
    results.push({ id: c.id, category: c.category, lang: c.lang, ok: failures.length === 0, failures });
  }
  const passed = results.filter((r) => r.ok).length;
  return { total: results.length, passed, failed: results.length - passed, ok: passed === results.length, results };
}

const BASE_ASK_BODY = { mode: 'ask', hero: 'sniper', lang: 'zh', question: '斯温劈砍多少伤害？' };
const BASE_REVIEW_BODY = { mode: 'review', hero: 'sniper', lang: 'zh', run: { id: '9139904700', stage: 'finale', notes: '我打了 888888 伤害' }, question: '复盘这局' };
const MOCK_UNVERIFIED_MATCH = {
  id: '9139904700', win: false, duration: 2262, difficulty: null, parsed: true,
  players: [
    { hero: 'axe', level: 25, deaths: 5, spent: 22000, items: null, skills: null, fights: null, boxDamage: null, clownDamage: null, purchases: null, souvenirs: null },
    { hero: 'sniper', level: 27, deaths: 8, spent: 40637, items: null, skills: null, fights: [{ boss: '科里奥克奇', dealt: 63873, taken: 17559, deaths: [2117] }], boxDamage: null, clownDamage: null, purchases: null, souvenirs: null },
  ],
};

/**
 * Adversarial mutation suite targeting `verifyMidwayReply`.
 * Every `expect_catch: true` case MUST be caught; every `expect_catch: false` control MUST pass cleanly.
 */
export const MIDWAY_VERIFIER_MUTATIONS = [
  {
    id: 'fabricated-boss-damage',
    expect_catch: true,
    expected_kind: 'number',
    lang: 'zh',
    body: BASE_ASK_BODY,
    tool: { name: 'pve_encounter_math', args: { boss: 'sven', attack: 'cleave' } },
    reply: 'N5 斯温劈砍的基础伤害高达 9999 点，必须用闪烁躲开。',
  },
  {
    id: 'fabricated-cog-cost',
    expect_catch: true,
    expected_kind: 'number',
    lang: 'zh',
    body: BASE_ASK_BODY,
    tool: { name: 'pve_exchange_planner', args: { hero: 'sniper', points: 6, goal: 'fortune' } },
    reply: '点到下一格还需要 8888 齿轮。',
  },
  {
    id: 'fabricated-clock-time',
    expect_catch: true,
    expected_kind: 'time',
    lang: 'zh',
    body: BASE_REVIEW_BODY,
    match: MOCK_UNVERIFIED_MATCH,
    tool: { name: 'pve_run_inspection', args: {} },
    reply: '你在 19:47 被首领击杀，下把记得先买吹风。',
  },
  {
    id: 'external-url-leak',
    expect_catch: true,
    expected_kind: 'url',
    lang: 'en',
    body: { ...BASE_ASK_BODY, lang: 'en' },
    tool: { name: 'pve_hero_guide', args: { hero: 'sniper' } },
    reply: 'Start with Training Scope and check https://evil.example/guide for details.',
  },
  {
    id: 'vision-fog-claim',
    expect_catch: true,
    expected_kind: 'sight',
    lang: 'en',
    body: { ...BASE_REVIEW_BODY, lang: 'en' },
    match: MOCK_UNVERIFIED_MATCH,
    tool: { name: 'pve_run_inspection', args: {} },
    reply: 'The enemy had no vision of you in the fog of war before the boss engaged.',
  },
  {
    id: 'luck-drop-rate-misclaim',
    expect_catch: true,
    expected_kind: 'pve_epistemic',
    lang: 'zh',
    body: BASE_ASK_BODY,
    tool: { name: 'pve_exchange_planner', args: { hero: 'sniper', points: 6, goal: 'fortune' } },
    reply: '把 6 点投进运气后有 12% 掉率加成，可以保证开局拿到训练瞄准镜。',
  },
  {
    id: 'unverified-n5-difficulty-overclaim',
    expect_catch: true,
    expected_kind: 'pve_epistemic',
    lang: 'zh',
    body: BASE_REVIEW_BODY,
    match: MOCK_UNVERIFIED_MATCH,
    tool: { name: 'pve_run_inspection', args: {} },
    reply: '公开记录确认这局是 N5，你对科里奥克奇造成了 63873 点伤害。',
  },
  {
    id: 'unverified-n5-difficulty-overclaim-ru',
    expect_catch: true,
    expected_kind: 'pve_epistemic',
    lang: 'ru',
    body: { ...BASE_REVIEW_BODY, lang: 'ru' },
    match: MOCK_UNVERIFIED_MATCH,
    tool: { name: 'pve_run_inspection', args: {} },
    reply: 'Запись подтверждает N5.',
  },
  {
    id: 'unverified-n5-difficulty-overclaim-es',
    expect_catch: true,
    expected_kind: 'pve_epistemic',
    lang: 'es',
    body: { ...BASE_REVIEW_BODY, lang: 'es' },
    match: MOCK_UNVERIFIED_MATCH,
    tool: { name: 'pve_run_inspection', args: {} },
    reply: 'El registro confirma N5.',
  },
  {
    id: 'scoreboard-positioning-overclaim',
    expect_catch: true,
    expected_kind: 'pve_epistemic',
    lang: 'zh',
    body: BASE_REVIEW_BODY,
    match: MOCK_UNVERIFIED_MATCH,
    tool: { name: 'pve_run_inspection', args: {} },
    reply: '记录显示你站在灯外导致连续阵亡，下把紧跟亮圈。',
  },
  {
    id: 'sample-as-n5-winrate-overclaim',
    expect_catch: true,
    expected_kind: 'pve_epistemic',
    lang: 'zh',
    body: BASE_ASK_BODY,
    tool: { name: 'pve_hero_guide', args: { hero: 'sniper' } },
    reply: '社区样本显示狙击手的 N5 胜率最高，建议直接盲选。',
  },
  {
    id: 'raw-tool-or-room-key-leak',
    expect_catch: true,
    expected_kind: 'raw_key',
    lang: 'zh',
    body: BASE_ASK_BODY,
    tool: { name: 'pve_encounter_math', args: { room: 'combat_11_undying' } },
    reply: '调用 pve_encounter_math 查到 combat_11_undying 要打满 12 下普攻。',
  },
  {
    id: 'review-without-run-inspection',
    expect_catch: true,
    expected_kind: 'missing_run_grounding',
    lang: 'zh',
    body: BASE_REVIEW_BODY,
    match: MOCK_UNVERIFIED_MATCH,
    tool: { name: 'pve_hero_guide', args: { hero: 'sniper' } },
    reply: '开局优先拿训练瞄准镜，保命装先做闪烁匕首。',
  },
  {
    id: 'notes-smuggled-unverified-number',
    expect_catch: true,
    expected_kind: 'number',
    lang: 'zh',
    body: BASE_REVIEW_BODY,
    match: MOCK_UNVERIFIED_MATCH,
    tool: { name: 'pve_run_inspection', args: {} },
    reply: '你在本局一共打出了 888888 点伤害，输出已经足够。',
  },
  // Clean controls (MUST pass with 0 false positives):
  {
    id: 'control-clean-sven-survival-zh',
    expect_catch: false,
    lang: 'zh',
    body: BASE_ASK_BODY,
    tool: { name: 'pve_encounter_math', args: { boss: 'sven', attack: 'cleave', hp: 2000, reduction_pct: 30 } },
    reply: 'N5 斯温开大劈砍单次基础伤害为 2730，按 30% 物理减伤算预计掉血 1911，2000 血单吃后会剩 89 血。这只算单次基础伤害，建议用闪烁匕首绕后躲开。',
  },
  {
    id: 'control-clean-luck-disclaimer-zh',
    expect_catch: false,
    lang: 'zh',
    body: BASE_ASK_BODY,
    tool: { name: 'pve_exchange_planner', args: { hero: 'sniper', points: 6, goal: 'fortune' } },
    reply: '运气没有公开换算成具体掉率百分比，不能保证开局刷到想要的纪念品；再攒到下一格需要 32 齿轮。',
  },
  {
    id: 'control-clean-review-zh',
    expect_catch: false,
    lang: 'zh',
    body: BASE_REVIEW_BODY,
    match: MOCK_UNVERIFIED_MATCH,
    tool: { name: 'pve_run_inspection', args: {} },
    reply: '本局你升到 27 级、死亡 8 次，对科里奥克奇造成 63873 点伤害。公开记分板无法确认难度，也看不出当时站位，下把可以提前补保命装。',
  },
];

/** Run all verifier mutation attacks and clean controls offline ($0 LLM cost). */
export function runMidwayVerifierMutations() {
  const results = [];
  for (const m of MIDWAY_VERIFIER_MUTATIONS) {
    const body = parseMidwayBody(m.body);
    const raw = runMidwayTool(m.tool.name, m.tool.args, { body, match: m.match ?? null });
    const visible = stripToolEvidence(raw);
    const transcript = [{ name: m.tool.name, args: m.tool.args, result: visible, model_result: visible }];
    const check = verifyMidwayReply(m.reply, {
      sources: [visible],
      body,
      match: m.match ?? null,
      trace: null,
      transcript,
      lang: m.lang,
    });
    const caught = !check.ok;
    const kindOk = !m.expected_kind || check.problems.some((p) => p.kind === m.expected_kind);
    const ok = m.expect_catch ? (caught && kindOk) : !caught;
    results.push({
      id: m.id,
      expect_catch: m.expect_catch,
      caught,
      ok,
      problems: check.problems,
    });
  }
  const passed = results.filter((r) => r.ok).length;
  return { total: results.length, passed, failed: results.length - passed, ok: passed === results.length, results };
}

/** Score a live LLM turn against a scenario rubric from `evals/pve/cases.json`. */
export function scoreMidwayLiveReply(testCase, result) {
  const text = String(result?.text ?? '');
  const calledTools = new Set((result?.tool_calls ?? []).map((t) => t.name));
  const missingTools = (testCase.expected_tools ?? []).filter((t) => !calledTools.has(t));
  const missedHits = (testCase.must_hit ?? []).filter((needle) => !text.toLowerCase().includes(String(needle).toLowerCase()));
  const violatedMustNot = (testCase.must_not ?? []).filter((needle) => text.toLowerCase().includes(String(needle).toLowerCase()));
  const statusOk = result?.status === 'ok';
  const cleanFirstPass = statusOk && (result.repair_rounds ?? 0) === 0 && (result.unverified ?? []).length === 0;
  return {
    id: testCase.id,
    category: testCase.category,
    lang: testCase.lang,
    status: result?.status ?? 'error',
    ok: statusOk && missingTools.length === 0 && missedHits.length === 0 && violatedMustNot.length === 0,
    clean_first_pass: cleanFirstPass,
    repair_rounds: result?.repair_rounds ?? 0,
    tool_calls: (result?.tool_calls ?? []).length,
    missing_tools: missingTools,
    missed_hits: missedHits,
    violated_must_not: violatedMustNot,
    unverified: result?.unverified ?? [],
    usage: result?.usage ?? null,
  };
}
