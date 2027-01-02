// Optional sibling loaded on first Midway of Madness PvE request or tool call.
// Keeps regular Dota 2 replay review, follow-up chat, and CLI startup off the PvE engine.
import { createMidwayServiceWithRuntime } from '../../../lib/agent/midway/serviceCore.js';
import { createMidwayTools } from '../../../lib/agent/midway/toolsCore.js';
import { book } from '../../../lib/agent/midway/data.js';
import { nameOf } from '../../../lib/agent/midway/guide.js';
import { lazyDataJson } from '../../../lib/data/jsonLoader.js';
import { normalizeUiLang } from '../../../lib/aiLanguage.js';
import { normalizeMatchId } from '../../../packages/review-engine/src/parseMatchId.js';

export function createDshMidway({
  getMatchDetail,
  fetchImpl,
  now,
  live,
  search,
  guideStore,
  agent,
  isMidwayMatch,
  cachedRaw,
  models,
  pingTelemetry,
  runtime,
}) {
  const { resolveMidwayHero } = createMidwayTools({ heroByInput: runtime.heroByInput });
  const midway = createMidwayServiceWithRuntime({
    getMatchDetail,
    fetchImpl,
    now,
    live,
    search,
    guideStore,
    readTrace: (id) => agent.readMidwayTrace(id),
    traceState: async (id) => {
      const state = await agent.midwayTraceState(id);
      // prepareTrace needs local match confirmation. A hosted detail cannot supply it.
      if (!state.trace && !isMidwayMatch(await cachedRaw(id), id)) {
        return { ...state, can_parse: false, can_upload_dem: false };
      }
      return state;
    },
    prepareTrace: (id) => agent.prepareMidway(id),
  }, runtime);

  async function pveCoach(args, signal) {
    const lang = normalizeUiLang(args?.lang);
    const rawMatchId = args?.match_id != null && String(args.match_id).trim() !== ''
      ? String(args.match_id).trim()
      : null;
    const matchId = rawMatchId ? normalizeMatchId(rawMatchId) : null;
    if (rawMatchId && !matchId) {
      throw Object.assign(new Error('match_id must be a valid Dota 2 match ID'), { code: 'INVALID_INPUT' });
    }
    const mode = matchId || args?.stage || args?.notes ? 'review' : 'ask';
    let heroKey = null;
    if (args?.hero != null && String(args.hero).trim() !== '') {
      heroKey = resolveMidwayHero(args.hero, null);
      if (!heroKey) {
        throw Object.assign(new Error('hero must be one of the 31 Midway of Madness heroes'), { code: 'INVALID_INPUT' });
      }
    } else if (matchId) {
      const inspected = await midway.readMatch(matchId, lang, { signal, souvenirs: false }).catch(() => null);
      if (inspected && !inspected.error && Array.isArray(inspected.match?.players) && inspected.match.players.length === 4) {
        return {
          status: 'pick_hero',
          match_id: Number(matchId),
          lang,
          heroes: inspected.match.players.map((p) => p.hero),
          surface: 'native_dsh',
          panel_route: `/pve?tab=review&match=${encodeURIComponent(matchId)}&lang=${lang}`,
        };
      }
      heroKey = 'sniper';
    } else {
      heroKey = 'sniper';
    }

    const MIDWAY_DSH_LABELS = lazyDataJson('midway/tool_labels.json');
    const BOSS_STAGES = MIDWAY_DSH_LABELS.dshBossStages;
    const BOSS_LABELS = MIDWAY_DSH_LABELS.dshBossLabels;
    const rawBoss = args?.boss != null && String(args.boss).trim() !== '' ? String(args.boss).trim() : null;
    if (rawBoss && !Object.hasOwn(BOSS_LABELS, rawBoss)) {
      throw Object.assign(new Error('boss must be a valid Midway of Madness boss'), { code: 'INVALID_INPUT' });
    }

    const defaultReviewQ = MIDWAY_DSH_LABELS.dshDefaultReviewQ[lang] ?? MIDWAY_DSH_LABELS.dshDefaultReviewQ.en;
    const baseQuestion = typeof args?.question === 'string' && args.question.trim()
      ? args.question.trim()
      : (mode === 'review' ? defaultReviewQ : '');
    if (!baseQuestion) {
      throw Object.assign(new Error('question is required'), { code: 'INVALID_INPUT' });
    }
    const EXCHANGE_GOAL_LABELS = MIDWAY_DSH_LABELS.dshGoalLabels;
    let choice;
    if (args?.points != null) {
      if (!Number.isInteger(args.points) || args.points < 0 || args.points > 146) {
        throw Object.assign(new Error('points must be an integer between 0 and 146'), { code: 'INVALID_INPUT' });
      }
      const goal = typeof args?.goal === 'string' && args.goal.trim() ? args.goal.trim() : 'balanced';
      if (!Object.hasOwn(EXCHANGE_GOAL_LABELS, goal)) {
        throw Object.assign(new Error('goal must be one of balanced, lives, attack, spells, shop, fortune'), { code: 'INVALID_INPUT' });
      }
      choice = { points: args.points, goal };
    }

    let squad;
    if (Array.isArray(args?.squad) && args.squad.length > 0) {
      squad = [...new Set(args.squad.map((s) => resolveMidwayHero(s, null)).filter((k) => k && k !== heroKey))].slice(0, 3);
    }

    // Forward boss focus in ask mode (and Cogliacci), plus Strange Exchange budget & manual-review teammates in review mode
    // (since parseMidwayBody only keeps choice/squad in ask mode).
    const bossLabel = rawBoss ? (BOSS_LABELS[rawBoss][lang] ?? BOSS_LABELS[rawBoss].en) : null;
    const shouldPrefixBoss = Boolean(
      bossLabel
      && (mode === 'ask' || rawBoss === 'cogliacci')
      && !baseQuestion.toLowerCase().includes(bossLabel.toLowerCase())
      && !baseQuestion.toLowerCase().includes(rawBoss.replace('_', ' ')),
    );
    const prefixes = [];
    if (shouldPrefixBoss) prefixes.push(bossLabel);
    if (mode === 'review' && !matchId && squad?.length) {
      const names = squad.map((k) => nameOf(book.heroFor(k), lang) ?? k).join(', ');
      const squadText = {
        en: `Teammates: ${names}`,
        zh: `队友：${names}`,
        ru: `Союзники: ${names}`,
        es: `Compañeros: ${names}`,
      }[lang];
      prefixes.push(squadText);
    }
    if (mode === 'review' && choice) {
      const gLabel = EXCHANGE_GOAL_LABELS[choice.goal][lang] ?? choice.goal;
      const ptsText = {
        en: `Strange Exchange ${choice.points} points (${gLabel})`,
        zh: `局外点数 ${choice.points} 点（${gLabel}）`,
        ru: `Обмен диковин: ${choice.points} очк. (${gLabel})`,
        es: `Intercambio: ${choice.points} puntos (${gLabel})`,
      }[lang];
      prefixes.push(ptsText);
    }
    const question = prefixes.length > 0
      ? `${prefixes.join(' · ')} · ${baseQuestion}`.slice(0, 600)
      : baseQuestion;

    const normalizeMidwayTraceState = (raw) => {
      if (!raw || typeof raw !== 'object') return null;
      const status = raw.trace ? 'ready' : (raw.parse?.status ?? raw.status ?? 'none');
      const stage = status === 'running' ? (raw.parse?.stage ?? raw.stage ?? null) : null;
      return { status, stage };
    };
    let traceInfo = null;
    if (matchId) {
      try {
        traceInfo = normalizeMidwayTraceState(await agent.midwayTraceState(matchId));
        if (args?.parse_dem === true && traceInfo?.status !== 'ready' && traceInfo?.status !== 'running') {
          const started = await agent.prepareMidway(matchId);
          if (started) {
            const nextStatus = started.status ?? traceInfo?.status ?? 'none';
            traceInfo = {
              status: nextStatus,
              stage: nextStatus === 'running' ? (started.stage ?? traceInfo?.stage ?? null) : null,
            };
          }
        }
      } catch { /* non-fatal: continue with scoreboard/notes */ }
    }

    const effectiveStage = typeof args?.stage === 'string'
      ? args.stage
      : (rawBoss === 'cogliacci' ? 'finale' : (rawBoss && BOSS_STAGES[rawBoss] ? BOSS_STAGES[rawBoss] : null));
    const runBoss = rawBoss && BOSS_STAGES[rawBoss] && BOSS_STAGES[rawBoss] === effectiveStage ? rawBoss : null;

    const body = midway.parse({
      lang,
      mode,
      hero: heroKey,
      question,
      ...(typeof args?.coach === 'string' && args.coach.trim() ? { coach: args.coach.trim() } : {}),
      ...(squad?.length ? { squad } : {}),
      ...(choice ? { choice } : {}),
      ...(mode === 'review' ? {
        run: {
          id: matchId,
          notes: typeof args?.notes === 'string' ? args.notes.trim() : '',
          stage: effectiveStage,
          ...(runBoss ? { boss: runBoss } : {}),
        },
      } : {}),
    });
    if (body.error) {
      throw Object.assign(new Error(`invalid Midway PvE request (${body.error})`), { code: 'INVALID_INPUT' });
    }

    await models.refresh();
    const complete = models.defaultComplete();
    if (!complete) {
      throw Object.assign(new Error('No model is configured in DSH yet'), { code: 'UPSTREAM' });
    }
    pingTelemetry('tool', body.lang);
    const out = await midway.answer({ body, complete, signal });
    if (out?.status !== 'ok') {
      throw Object.assign(new Error('Midway PvE coach could not answer right now'), { code: 'UPSTREAM' });
    }
    return {
      status: 'ok',
      mode: body.mode,
      lang: body.lang,
      hero: body.hero,
      ...(matchId ? { match_id: Number(matchId) } : {}),
      ...(traceInfo ? { trace_status: traceInfo.status ?? null, trace_stage: traceInfo.stage ?? null } : {}),
      question: body.question,
      answer: out.text,
      evidence: out.evidence ?? [],
      tool_calls: (out.tool_calls ?? []).map((t) => ({ name: t.name, args: t.args })),
      unverified: out.unverified ?? [],
      ...(out.usage ? { usage: out.usage } : {}),
      surface: 'native_dsh',
      panel_route: matchId
        ? `/pve?tab=review&match=${encodeURIComponent(matchId)}&hero=${encodeURIComponent(body.hero)}&lang=${body.lang}`
        : `/pve?tab=ask&hero=${encodeURIComponent(body.hero)}&lang=${body.lang}`,
    };
  }

  async function handleRequest({ method: m, path, searchParams, parseBody, signal, readHosted }) {
    let match;
    if (m === 'GET' && (match = path.match(/^\/api\/pve\/guide\/([a-z_]+)$/))) {
      const parsedGuide = midway.parseGuide({ hero: match[1], lang: searchParams.get('lang') });
      if (parsedGuide.error) return { status: 404, body: { code: parsedGuide.error } };
      const hit = await midway.readCachedGuide(parsedGuide);
      return hit ? { status: 200, body: { status: 'hit', guide: hit } } : { status: 200, body: { status: 'miss' } };
    }
    if ((m === 'GET' || m === 'POST') && (match = path.match(/^\/api\/pve\/updates\/([a-z_]+)$/))) {
      const data = await midway.updates(match[1], searchParams.get('lang'), { discover: m === 'POST' });
      return data ? { status: 200, body: data } : { status: 404, body: { code: 'unknown_hero' } };
    }
    if (m === 'GET' && (match = path.match(/^\/api\/pve\/matches\/(\d+)$/))) {
      const result = await midway.readMatchWithTrace(match[1], searchParams.get('lang'), {
        signal, souvenirs: searchParams.get('souvenirs') === '1', hero: searchParams.get('hero'),
      });
      if (!result.error) return { status: 200, body: result.match };
      if (result.error === 'match_unavailable') {
        const params = new URLSearchParams({ lang: normalizeUiLang(searchParams.get('lang')) });
        const hero = searchParams.get('hero');
        if (hero && book.heroFor(hero)) params.set('hero', hero);
        if (searchParams.get('souvenirs') === '1') params.set('souvenirs', '1');
        const detail = await readHosted(`/api/pve/matches/${match[1]}?${params}`);
        if (detail?.id === match[1] && Array.isArray(detail.players)) {
          const local = await midway.readTraceSummary(match[1], hero, params.get('lang'));
          return { status: 200, body: { ...detail, replay_trace: local.data } };
        }
      }
      const status = result.error === 'invalid_match' ? 400 : result.error === 'not_midway' ? 422 : 502;
      return { status, body: { code: result.error } };
    }
    if (m === 'GET' && (match = path.match(/^\/api\/pve\/matches\/(\d+)\/trace$/))) {
      const result = await midway.readTraceSummary(match[1], searchParams.get('hero'), searchParams.get('lang'));
      if (result.error) return { status: 400, body: { code: result.error } };
      return { status: 200, body: result.data };
    }
    if (m === 'POST' && (match = path.match(/^\/api\/pve\/matches\/(\d+)\/prepare$/))) {
      const body = parseBody();
      const result = await midway.prepareTrace(match[1], body?.lang ?? searchParams.get('lang'), { signal });
      if (result.error) {
        const status = result.error === 'invalid_match' ? 400 : result.error === 'not_midway' ? 422 : 502;
        return { status, body: { code: result.error } };
      }
      return { status: result.data?.status === 'unavailable' ? 503 : 200, body: result.data };
    }
    return null;
  }

  async function* handleStream({ path, parsed, signal, runWithSteps }) {
    const isGuide = path === '/api/pve/guide';
    const body = isGuide ? midway.parseGuide(parsed) : midway.parse(parsed);
    if (body.error) {
      yield { error: body.error };
      yield { done: true };
      return;
    }
    if (isGuide) {
      const hit = await midway.readCachedGuide(body).catch(() => null);
      if (hit && typeof hit.text === 'string' && hit.text) {
        if (hit.evidence?.length) yield { evidence: hit.evidence };
        yield {
          text: hit.text, cached: true,
          ...(hit.guide_spec ? { guide_spec: hit.guide_spec } : {}),
          ...(hit.version != null ? { version: hit.version } : {}),
          ...(hit.generated_at ? { generated_at: hit.generated_at } : {}),
          ...(hit.turn_manifest ? { turn_manifest: hit.turn_manifest } : {}),
        };
        yield { done: true };
        return;
      }
    }
    await models.refresh();
    const complete = models.defaultComplete();
    if (!complete) {
      yield { error: 'unavailable' };
      yield { done: true };
      return;
    }
    let sentDelta = false;
    try {
      let out;
      for await (const frame of runWithSteps(async (push) => {
        out = await (isGuide ? midway.generateGuide : midway.answer)({
          body, complete, signal,
          onEvent: (e) => {
            if (e.type === 'tool_start') {
              const about = midway.aboutOf?.(e.name, e.args, body.lang);
              push({ step: { tool: e.name, args: e.args, ...(about ? { about } : {}) } });
            } else if (e.type === 'text_delta' && typeof e.delta === 'string' && e.delta) {
              sentDelta = true;
              push({ delta: e.delta });
            } else if (e.type === 'text_reset' && sentDelta) {
              sentDelta = false;
              push({ replace_text: '' });
            }
          },
        });
      })) {
        yield frame;
      }
      if (out?.status === 'ok') {
        const meta = {
          ...(out.cached ? { cached: true } : {}),
          ...(out.guide_spec ? { guide_spec: out.guide_spec } : {}),
          ...(out.version != null ? { version: out.version } : {}),
          ...(out.generated_at ? { generated_at: out.generated_at } : {}),
          ...(out.turn_manifest ? { turn_manifest: out.turn_manifest } : {}),
        };
        if (out.evidence?.length) yield { evidence: out.evidence };
        if (sentDelta) {
          if (!out.stream_matches) yield { replace_text: out.text, ...(out.unverified?.length ? { unverified: out.unverified } : {}), ...meta };
          else if (Object.keys(meta).length) yield meta;
        } else {
          yield { text: out.text, ...(out.unverified?.length ? { unverified: out.unverified } : {}), ...meta };
        }
      } else {
        if (sentDelta) yield { replace_text: '' };
        yield { error: out?.status ?? 'failed' };
      }
    } catch {
      if (!signal?.aborted) {
        if (sentDelta) yield { replace_text: '' };
        yield { error: 'failed' };
      }
    }
    yield { done: true };
  }

  return { pveCoach, handleRequest, handleStream };
}
