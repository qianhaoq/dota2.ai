/**
 * Structured logging and optional durable storage for user chat questions across:
 * - match coach chat (`POST /api/agent/:matchId/chat`, surface: `match_chat`)
 * - MCP coach ask (`ask`, surface: `mcp_ask`, or `mcp_grok_ask` for dedicated Grok Bot channel)
 * - patch advisor chat (`POST /api/patch/chat`, surface: `patch_chat`)
 *
 * Emits a structured JSON log line (`{ type: 'chat_log', ... }`) for Cloud Logging
 * and persists flat JSON records (`YYYY-MM-DD.<id>.json`) to the configured store
 * (`chat-logs/` in AGENT_BUCKET or AGENT_REVIEW_DIR/chat-logs) without ever blocking
 * or failing a chat response. Client IP and credentials are never stored.
 */
import { randomBytes } from 'node:crypto';
import { normalizeUiLang } from './aiLanguage.js';
import { redactCredentials } from './llmErrors.js';

export const CHAT_LOG_SCHEMA = 'dota2.ai/chat-log@1';
export const CHAT_LOG_SURFACES = Object.freeze(['match_chat', 'mcp_ask', 'mcp_grok_ask', 'patch_chat']);
export const CHAT_LOG_STATUSES = Object.freeze(['ok', 'no_answer', 'unknown_hero', 'failed']);
export const CHAT_LOG_MAX_QUESTION = 500;
export const CHAT_LOG_MAX_ANSWER_PREVIEW = 600;
const MAX_REFS = 12;
const MAX_TOOLS = 24;

// Match ChatRail's attached moment suffix: "\n(about ref1, ref2)"
const ABOUT_SUFFIX_RE = /\r?\n\(about ([^()\r\n]{1,240})\)$/;
// Strip ASCII control characters other than tab/newline.
// eslint-disable-next-line no-control-regex
const CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

function cleanText(raw, maxLen) {
  if (typeof raw !== 'string') return '';
  const stripped = raw.replace(CTRL_RE, '').trim();
  if (!stripped) return '';
  const redacted = redactCredentials(stripped);
  return redacted.length > maxLen ? `${redacted.slice(0, maxLen - 1)}…` : redacted;
}

/**
 * Separate a user's question from ChatRail's trailing `\n(about ref1, ref2)` context tag
 * so logs and reports show clean readable questions alongside structured refs.
 */
export function splitQuestionAndRefs(rawQuestion) {
  const cleaned = cleanText(rawQuestion, CHAT_LOG_MAX_QUESTION);
  if (!cleaned) return { question: '', refs: [] };
  const match = ABOUT_SUFFIX_RE.exec(cleaned);
  if (!match) return { question: cleaned, refs: [] };
  const before = cleaned.slice(0, match.index).trim();
  if (!before) return { question: cleaned, refs: [] };
  const refs = match[1]
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s.length <= 80)
    .slice(0, MAX_REFS);
  return { question: before, refs };
}

function normalizeMatchId(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function normalizeTools(input) {
  const raw = Array.isArray(input.tools)
    ? input.tools
    : Array.isArray(input.tool_calls)
      ? input.tool_calls.map((t) => (typeof t === 'string' ? t : t?.name))
      : Array.isArray(input.tool_details)
        ? input.tool_details.map((t) => t?.name)
        : [];
  return raw
    .filter((name) => typeof name === 'string' && name.trim())
    .map((name) => name.trim().slice(0, 64))
    .slice(0, MAX_TOOLS);
}

function normalizeUnverifiedKinds(input) {
  const raw = Array.isArray(input?.unverified)
    ? input.unverified.map((p) => (typeof p === 'string' ? p : p?.kind))
    : Array.isArray(input?.unverified_kinds)
      ? input.unverified_kinds
      : [];
  return [...new Set(
    raw
      .filter((k) => typeof k === 'string' && k.trim())
      .map((k) => k.trim().slice(0, 32)),
  )].sort().slice(0, MAX_TOOLS);
}

function normalizeToolDetails(raw) {
  if (!Array.isArray(raw)) return null;
  if (raw.length === 0) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 64) : null;
    if (!name || typeof item.ok !== 'boolean') continue;
    const kind = typeof item.kind === 'string' && item.kind.trim() ? item.kind.trim().slice(0, 32) : null;
    const mode = typeof item.mode === 'string' && item.mode.trim() ? item.mode.trim().slice(0, 32) : null;
    out.push({
      name,
      ...(kind ? { kind } : {}),
      ...(mode ? { mode } : {}),
      ok: item.ok,
      ...(typeof item.had_gaps === 'boolean' ? { had_gaps: item.had_gaps } : {}),
    });
    if (out.length >= MAX_TOOLS) break;
  }
  return out.length > 0 ? out : null;
}

/**
 * Normalize one chat turn into a `dota2.ai/chat-log@1` record.
 * Pure (except default `now` / random `id`).
 * @param {Record<string, any>} [input]
 * @param {{ now?: () => number, id?: string | null }} [opts]
 */
export function buildChatLogRecord(input = {}, { now = () => Date.now(), id = null } = {}) {
  const ts = Number.isFinite(now()) ? now() : Date.now();
  const at = new Date(ts).toISOString();
  const recId = typeof id === 'string' && /^[A-Za-z0-9._-]{4,64}$/.test(id)
    ? id
    : `${ts.toString(36)}-${randomBytes(4).toString('hex')}`;
  const surface = CHAT_LOG_SURFACES.includes(input.surface) ? input.surface : 'match_chat';
  const { question, refs } = splitQuestionAndRefs(input.question);
  const status = CHAT_LOG_STATUSES.includes(input.status) ? input.status : 'failed';
  const hero = typeof input.hero === 'string' && input.hero.trim()
    ? input.hero.trim().toLowerCase().slice(0, 40)
    : null;
  const plan = typeof input.plan === 'string' && input.plan.trim()
    ? input.plan.trim().slice(0, 32)
    : null;
  const model = typeof input.model === 'string' && input.model.trim()
    ? input.model.trim().slice(0, 64)
    : null;
  const turn = Number.isInteger(input.turn) && input.turn >= 1 ? Math.min(input.turn, 999) : 1;
  const unverifiedCount = Array.isArray(input.unverified)
    ? input.unverified.length
    : (Number.isInteger(input.unverified_count) && input.unverified_count >= 0 ? input.unverified_count : 0);
  const unverifiedKinds = normalizeUnverifiedKinds(input);
  const toolDetails = normalizeToolDetails(input.tool_details);
  const repairRounds = Number.isInteger(input.repair_rounds) && input.repair_rounds >= 0
    ? Math.min(input.repair_rounds, 99)
    : null;
  const answerPreview = cleanText(input.answer, CHAT_LOG_MAX_ANSWER_PREVIEW) || null;
  return {
    schema: CHAT_LOG_SCHEMA,
    id: recId,
    at,
    surface,
    match_id: surface === 'patch_chat' ? null : normalizeMatchId(input.matchId ?? input.match_id),
    hero: surface === 'patch_chat' ? null : hero,
    lang: normalizeUiLang(input.lang),
    plan: surface === 'patch_chat' ? null : plan,
    model,
    turn,
    question,
    refs,
    status,
    tools: normalizeTools(input),
    tool_details: toolDetails,
    unverified_count: unverifiedCount,
    unverified_kinds: unverifiedKinds,
    repair_rounds: repairRounds,
    answer_preview: answerPreview,
    internal: Boolean(input.internal),
  };
}

/** Flat key compatible with lib/agent/stores.js KEY regex (`YYYY-MM-DD.<id>.json`). */
export const chatLogKey = (record) => `${String(record.at).slice(0, 10)}.${record.id}.json`;

/**
 * Create a best-effort chat question logger that writes a structured JSON line
 * (`{ type: 'chat_log', ... }`) and optionally persists the record to a JSON store.
 * Never throws or rejects, so logging cannot break chat streaming.
 * @param {{ store?: { put: (key: string, value: any) => Promise<void> } | null, emit?: ((line: string) => void) | null, log?: (msg: string) => void, now?: () => number }} [opts]
 */
export function createChatLogger({ store = null, emit = null, log = () => {}, now = () => Date.now() } = {}) {
  async function record(input) {
    let rec;
    try {
      rec = buildChatLogRecord(input, { now });
    } catch {
      return null;
    }
    // Historical records remain readable. Current replay reviews never persist
    // free text, tool arguments or signed references, including failure paths.
    if (rec.surface !== 'patch_chat') {
      rec.question = null;
      rec.refs = [];
      rec.answer_preview = null;
      rec.tool_details = rec.tool_details?.map(({ name, ok, had_gaps }) => ({ name, ok, had_gaps })) ?? null;
    } else if (!rec.question) return null;
    if (emit) {
      try {
        emit(JSON.stringify({ type: 'chat_log', ...rec }));
      } catch {
        // Never disrupt callers if log emission fails.
      }
    }
    if (store) {
      try {
        await store.put(chatLogKey(rec), rec);
      } catch {
        try { log(`chat-log store failed id=${rec.id}`); } catch { /* ignore */ }
      }
    }
    return rec;
  }

  return { record };
}

/**
 * Parse Cloud Logging JSON array (`gcloud logging read --format=json`) or NDJSON text
 * into raw chat log record objects.
 */
export function parseChatLogText(text) {
  const s = String(text ?? '').trim();
  if (!s) return [];
  const unwrap = (obj) => {
    if (!obj || typeof obj !== 'object') return null;
    if (obj.schema === CHAT_LOG_SCHEMA) return obj;
    if (obj.jsonPayload && typeof obj.jsonPayload === 'object') {
      if (obj.jsonPayload.schema === CHAT_LOG_SCHEMA || obj.jsonPayload.type === 'chat_log') return obj.jsonPayload;
    }
    if (typeof obj.textPayload === 'string') {
      const idx = obj.textPayload.indexOf('{');
      if (idx >= 0) {
        try {
          const parsed = JSON.parse(obj.textPayload.slice(idx));
          if (parsed?.schema === CHAT_LOG_SCHEMA || parsed?.type === 'chat_log') return parsed;
        } catch { /* ignore */ }
      }
    }
    return null;
  };
  if (s.startsWith('[')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map(unwrap).filter(Boolean);
    } catch { /* fall through to line-by-line */ }
  }
  const out = [];
  for (const line of s.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const rec = unwrap(JSON.parse(trimmed));
      if (rec) out.push(rec);
    } catch { /* ignore non-JSON lines */ }
  }
  return out;
}

/**
 * Aggregate `dota2.ai/chat-log@1` records into counts, top tools/heroes/matches, and
 * newest-first question history. Excludes `internal: true` records by default.
 */
export function summarizeChatLogs(records, { includeInternal = false } = {}) {
  const bySurface = {};
  const byLang = {};
  const byStatus = {};
  const unverifiedByKindRaw = {};
  const toolErrorsRaw = {};
  const toolCounts = new Map();
  const heroCounts = new Map();
  const matchCounts = new Map();
  const recent = [];
  let total = 0;
  let skipped = 0;
  let internalExcluded = 0;
  let unverifiedTurns = 0;
  let nonOkTurns = 0;
  let repairKnownTurns = 0;
  let repairedTurns = 0;
  let toolErrorTelemetryKnown = false;

  for (const r of Array.isArray(records) ? records : []) {
    if (!r || typeof r !== 'object' || r.schema !== CHAT_LOG_SCHEMA || typeof r.question !== 'string' || !r.question.trim()) {
      skipped += 1;
      continue;
    }
    if (r.internal === true && !includeInternal) {
      internalExcluded += 1;
      continue;
    }
    total += 1;
    const surface = CHAT_LOG_SURFACES.includes(r.surface) ? r.surface : 'match_chat';
    const lang = normalizeUiLang(r.lang);
    const status = typeof r.status === 'string' ? r.status : 'unknown';
    bySurface[surface] = (bySurface[surface] ?? 0) + 1;
    byLang[lang] = (byLang[lang] ?? 0) + 1;
    byStatus[status] = (byStatus[status] ?? 0) + 1;
    if (status !== 'ok') nonOkTurns += 1;
    const tools = Array.isArray(r.tools) ? r.tools.filter((t) => typeof t === 'string' && t) : [];
    for (const tool of tools) toolCounts.set(tool, (toolCounts.get(tool) ?? 0) + 1);
    const toolDetails = normalizeToolDetails(r.tool_details);
    if (toolDetails && toolDetails.length > 0) {
      toolErrorTelemetryKnown = true;
      for (const d of toolDetails) {
        if (d.ok === false) toolErrorsRaw[d.name] = (toolErrorsRaw[d.name] ?? 0) + 1;
      }
    }
    const unverifiedCount = Number.isInteger(r.unverified_count) && r.unverified_count >= 0
      ? r.unverified_count
      : (Array.isArray(r.unverified) ? r.unverified.length : 0);
    const unverifiedKinds = normalizeUnverifiedKinds(r);
    if (unverifiedCount > 0) unverifiedTurns += 1;
    for (const k of unverifiedKinds) {
      unverifiedByKindRaw[k] = (unverifiedByKindRaw[k] ?? 0) + 1;
    }
    const repairRounds = Number.isInteger(r.repair_rounds) && r.repair_rounds >= 0 ? r.repair_rounds : null;
    if (repairRounds != null) {
      repairKnownTurns += 1;
      if (repairRounds > 0) repairedTurns += 1;
    }
    if (typeof r.hero === 'string' && r.hero) {
      heroCounts.set(r.hero, (heroCounts.get(r.hero) ?? 0) + 1);
    }
    if (Number.isSafeInteger(r.match_id) && r.match_id > 0) {
      const key = `${r.match_id}:${r.hero ?? ''}`;
      const cur = matchCounts.get(key) ?? { match_id: r.match_id, hero: r.hero ?? null, count: 0 };
      cur.count += 1;
      matchCounts.set(key, cur);
    }
    recent.push({
      at: r.at ?? null,
      surface,
      match_id: Number.isSafeInteger(r.match_id) ? r.match_id : null,
      hero: typeof r.hero === 'string' ? r.hero : null,
      lang,
      turn: Number.isInteger(r.turn) ? r.turn : 1,
      status,
      tools,
      tool_details: toolDetails,
      unverified_count: unverifiedCount,
      unverified_kinds: unverifiedKinds,
      repair_rounds: repairRounds,
      refs: Array.isArray(r.refs) ? r.refs.filter((x) => typeof x === 'string') : [],
      question: r.question,
      answer_preview: typeof r.answer_preview === 'string' ? r.answer_preview : null,
      internal: r.internal === true,
    });
  }

  recent.sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')));
  const issues = recent.filter((item) => item.status !== 'ok' || item.unverified_count > 0);
  const unverifiedByKind = Object.fromEntries(Object.entries(unverifiedByKindRaw).sort(([a], [b]) => a.localeCompare(b)));
  const toolErrors = toolErrorTelemetryKnown
    ? Object.fromEntries(Object.entries(toolErrorsRaw).sort(([a], [b]) => a.localeCompare(b)))
    : null;
  const repairRate = repairKnownTurns > 0 ? Math.round((repairedTurns / repairKnownTurns) * 100) / 100 : null;
  const topTools = [...toolCounts.entries()]
    .map(([tool, count]) => ({ tool, count }))
    .sort((a, b) => b.count - a.count || a.tool.localeCompare(b.tool));
  const topHeroes = [...heroCounts.entries()]
    .map(([hero, count]) => ({ hero, count }))
    .sort((a, b) => b.count - a.count || a.hero.localeCompare(b.hero));
  const topMatches = [...matchCounts.values()]
    .sort((a, b) => b.count - a.count || b.match_id - a.match_id);

  return {
    total,
    skipped,
    internal_excluded: internalExcluded,
    by_surface: bySurface,
    by_lang: byLang,
    by_status: byStatus,
    unverified_turns: unverifiedTurns,
    unverified_by_kind: unverifiedByKind,
    non_ok_turns: nonOkTurns,
    repair_known_turns: repairKnownTurns,
    repaired_turns: repairedTurns,
    repair_rate: repairRate,
    tool_errors: toolErrors,
    top_tools: topTools,
    top_heroes: topHeroes,
    top_matches: topMatches,
    issues,
    recent,
  };
}
