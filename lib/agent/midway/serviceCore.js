import { normalizeMatchId } from '../../../packages/review-engine/src/parseMatchId.js';
import { isMidwayTrace } from '../../../packages/review-engine/src/trace/midway.js';
import { normalizeUiLang } from '../../aiLanguage.js';
import { createSlots } from '../slots.js';
import { createMidwayAdvisorModule } from './advisorCore.js';
import { createMidwayGuideModule } from './guideAgentCore.js';
import { createMidwayTools } from './toolsCore.js';
import { createMidwayVerifier } from './verifyCore.js';
import { createMatchReader } from './match.js';
import { createUpdates } from './updates.js';
import { createRunsReader } from './runs.js';
import { book } from './data.js';

/**
 * One instance per web process or local DSH service. A GET can read
 * existing search results but only an explicit discovery request pays for
 * a new search. Apply a process ceiling even across heroes and languages.
 * @param {{
 *   getMatchDetail: Function,
 *   fetchImpl?: typeof globalThis.fetch,
 *   search?: Function | null,
 *   now?: () => number,
 *   live?: boolean,
 *   readTrace?: ((matchId: string | number) => Promise<any>) | null,
 *   readStoredTrace?: ((matchId: string | number) => Promise<any>) | null,
 *   traceState?: ((matchId: string | number) => Promise<any>) | null,
 *   prepareTrace?: ((matchId: string | number) => Promise<any>) | null,
 *   createUploadUrl?: ((matchId: string | number, bytes: number) => Promise<any>) | null,
 *   prepareUploaded?: ((matchId: string | number, uploadKey: string) => Promise<any>) | null,
 *   fetchPlayerMatches?: ((accountId: string, opts: { days: number }) => Promise<unknown>) | null,
 *   guideStore?: { get: (key: string) => Promise<any>, put: (key: string, value: any) => Promise<void> } | null,
 *   log?: (msg: string) => void,
 * }} deps
 */
export function createMidwayServiceWithRuntime({
  getMatchDetail,
  fetchImpl = globalThis.fetch,
  search = null,
  now = Date.now,
  live = true,
  readTrace = null,
  readStoredTrace = null,
  traceState = null,
  prepareTrace = null,
  createUploadUrl = null,
  prepareUploaded = null,
  fetchPlayerMatches = null,
  guideStore = null,
  log = () => {},
}, runtime) {
  const tools = createMidwayTools({ heroByInput: runtime.heroByInput });
  const verifier = createMidwayVerifier(runtime);
  const fullRuntime = { ...runtime, ...tools, ...verifier };
  const { projectMidwayTrace, aboutOfMidwayTool } = tools;
  const { parseMidwayBody, createMidwayAdvisor } = createMidwayAdvisorModule(fullRuntime);
  const { createMidwayGuideAgent } = createMidwayGuideModule(fullRuntime);
  const searchLimit = createSlots({ limit: 40, windowMs: 3_600_000, now });
  const updates = live ? createUpdates({
    fetchImpl, now,
    search: search ? (args, opts) => searchLimit.tryConsume('all').ok ? search(args, opts) : null : null,
  }) : null;
  const readMatch = createMatchReader({ getMatchDetail, fetchImpl: live ? fetchImpl : null });
  // A player's own event runs are a match lookup like any other: they stay available with the optional feeds off.
  const readRuns = createRunsReader({ fetchPlayerMatches, now });
  const guideAgent = createMidwayGuideAgent({ updates, store: guideStore, now, log });

  const loadRawTrace = async (id) => {
    if (typeof readTrace !== 'function') return null;
    try {
      const t = await readTrace(id);
      return isMidwayTrace(t) ? t : null;
    } catch {
      return null;
    }
  };

  async function confirmMidway(id, lang, signal) {
    const existing = await loadRawTrace(id);
    if (existing) return { ok: true, trace: existing };
    const result = await readMatch(id, lang, { signal, souvenirs: false });
    if (result?.error) return { ok: false, error: result.error };
    return { ok: true, match: result.match };
  }

  const projectTracePayload = (id, state, hero, lang) => {
    const L = normalizeUiLang(lang);
    const trace = isMidwayTrace(state?.trace) ? state.trace : null;
    const byHero = trace && Array.isArray(trace.heroes)
      ? Object.fromEntries(trace.heroes.map((h) => [h.hero, projectMidwayTrace(trace, h.hero, L)]).filter(([, v]) => v))
      : null;
    return {
      id,
      status: trace ? 'ready' : (state?.parse?.status ?? 'none'),
      stage: !trace && state?.parse?.status === 'running' ? (state.parse.stage ?? null) : null,
      reason: !trace && state?.parse?.status === 'failed' ? (state.parse.reason ?? null) : null,
      retry_in_sec: !trace && state?.parse?.status === 'failed' ? (state.parse.retry_in_sec ?? null) : null,
      can_parse: Boolean(state?.can_parse),
      can_upload_dem: Boolean(state?.can_upload_dem),
      trace: trace ? projectMidwayTrace(trace, hero, L) : null,
      ...(byHero ? { by_hero: byHero } : {}),
    };
  };

  async function readTraceStateFor(id) {
    if (typeof traceState === 'function') {
      return await traceState(id).catch(() => null);
    }
    const raw = await loadRawTrace(id);
    return {
      trace: raw,
      parse: raw ? { status: 'ready' } : { status: 'none' },
      can_parse: typeof prepareTrace === 'function',
      can_upload_dem: typeof createUploadUrl === 'function' && typeof prepareUploaded === 'function',
    };
  }

  return {
    readMatch,
    readRuns,
    aboutOf: aboutOfMidwayTool,
    async readMatchWithTrace(rawId, lang, opts = {}) {
      const result = await readMatch(rawId, lang, opts);
      if (result?.error || !result?.match) return result;
      if (typeof traceState !== 'function' && typeof readTrace !== 'function') return result;
      const state = await readTraceStateFor(result.match.id);
      const replayTrace = projectTracePayload(result.match.id, state, opts.hero ?? null, lang);
      return {
        ...result,
        match: {
          ...result.match,
          ...(replayTrace.trace?.difficulty_label && !result.match.difficulty
            ? { difficulty: replayTrace.trace.difficulty_label }
            : {}),
          replay_trace: replayTrace,
        },
      };
    },
    async readTraceSummary(rawId, hero, lang) {
      const id = normalizeMatchId(rawId);
      if (!id) return { error: 'invalid_match' };
      const state = await readTraceStateFor(id);
      return { data: projectTracePayload(id, state, hero, lang) };
    },
    async prepareTrace(rawId, lang, { signal, admit } = {}) {
      const id = normalizeMatchId(rawId);
      if (!id) return { error: 'invalid_match' };
      if (typeof prepareTrace !== 'function') return { data: { status: 'unavailable' } };
      const check = await confirmMidway(id, lang, signal);
      if (!check.ok) return { error: check.error };
      if (check.trace) return { data: { status: 'ready' } };
      const out = await prepareTrace(id, admit ? { admit } : undefined);
      return { data: out ?? { status: 'unavailable' } };
    },
    async createUploadUrl(rawId, bytes, lang, { signal, admit } = {}) {
      const id = normalizeMatchId(rawId);
      if (!id) return { error: 'invalid_match' };
      if (typeof createUploadUrl !== 'function') return { data: { status: 'upload_not_configured' } };
      const check = await confirmMidway(id, lang, signal);
      if (!check.ok) return { error: check.error };
      if (check.trace) return { data: { status: 'already_parsed' } };
      const out = await createUploadUrl(id, bytes, admit ? { admit } : undefined);
      return { data: out ?? { status: 'upload_not_configured' } };
    },
    async prepareUploaded(rawId, uploadKey, lang, { signal, admit } = {}) {
      const id = normalizeMatchId(rawId);
      if (!id) return { error: 'invalid_match' };
      if (typeof prepareUploaded !== 'function') return { data: { status: 'upload_not_configured' } };
      const check = await confirmMidway(id, lang, signal);
      if (!check.ok) return { error: check.error };
      if (check.trace) return { data: { status: 'ready' } };
      const out = await prepareUploaded(id, uploadKey, admit ? { admit } : undefined);
      return { data: out ?? { status: 'upload_not_configured' } };
    },
    async updates(hero, lang, options) {
      const selected = book.heroFor(hero);
      if (!selected) return null;
      if (!updates) return {
        hero, stats: null, n5: null, valve: null, videos: null, puppetVideos: null, guides: null, basics: null, clears: null, canSearch: false,
      };
      const [feed, clears] = await Promise.all([updates.get(hero, lang, options), updates.clears(selected)]);
      return { ...feed, clears };
    },
    /** The N5-only table of all heroes, or null: no live sources here, or the table could not be read. */
    async n5Heroes() {
      return updates ? updates.n5Heroes() : null;
    },
    parse: parseMidwayBody,
    parseGuide: guideAgent.parse,
    readCachedGuide: guideAgent.readCached,
    generateGuide: guideAgent.generate,
    guideVersion: guideAgent.version,
    // The reader's own history (#809) reads stored replays through `readStoredTrace` only: it throws when the store
    // could not be read, so "no replay is stored for this run" and "not read" stay apart. `readTrace` answers null
    // for both, so a host that has only that one reads no replay for the history: each stays unknown.
    answer: createMidwayAdvisor({ readMatch, updates, readTrace: loadRawTrace, readRuns, readRunTrace: readStoredTrace }),
  };
}
