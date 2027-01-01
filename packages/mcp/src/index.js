import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import {
  KNOWN_COACH_ERRORS,
  coachErrorText,
  createCoachHandlers,
  formatToolErrorForLog,
  replayReviewErrorText,
  withUntrustedDataBoundary,
} from 'dota2ai/handlers';
import { TOOL_DOCS } from 'dota2ai/tools';

/** Moved to dota2ai/handlers (shared with the DSH plugin); re-exported for existing callers. */
export { createCoachHandlers };

export function createMcpServer(options = {}) {
  const server = new McpServer({ name: 'dota2ai', version: '0.1.0' });
  const log = typeof options.log === 'function' ? options.log : () => {};
  const logUnexpected = (toolName, error) => {
    const local = formatToolErrorForLog(error);
    if (local) {
      log(`mcp tool error tool=${toolName}: ${local}`);
    } else {
      const status = Number.isInteger(error?.status) ? ` status=${error.status}` : '';
      const cls = error?.constructor?.name ?? error?.name ?? 'Error';
      log(`mcp tool error tool=${toolName}:${status} (${cls})`);
    }
  };
  // The deep replay review (dota2.ai's own), only where the server has it in process: attachMcp's
  // replayForRequest gives one per caller, under that caller's limits. It never blocks for minutes: it starts
  // what is missing and the agent polls (lib/agent/replayTool.js).
  const matchIdSchema = z.union([z.string().min(1).max(256), z.number().int().positive()]);
  const heroSchema = z.union([z.string().min(1).max(80), z.number().int().positive()]);
  if (options.replay) {
    server.registerTool('replay_review', {
      description: TOOL_DOCS.replay_review.description,
      inputSchema: {
        match_id: matchIdSchema,
        hero: heroSchema.optional().describe(TOOL_DOCS.replay_review.params.hero),
        lang: z.enum(['en', 'zh', 'ru', 'es']).optional(),
        retry: z.boolean().optional().describe(TOOL_DOCS.replay_review.params.retry),
        refresh: z.boolean().optional().describe(TOOL_DOCS.replay_review.params.refresh),
      },
    }, async (args) => {
      try {
        const result = withUntrustedDataBoundary(await options.replay.review(args));
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        if (!['INVALID_INPUT', 'RATE_LIMITED', 'FORBIDDEN'].includes(error?.code)) {
          logUnexpected('replay_review', error);
        }
        return { isError: true, content: [{ type: 'text', text: replayReviewErrorText(error, { surface: options.surface ?? 'remote_mcp' }) }] };
      }
    });
  }
  // Coach tools: on for local (stdio) servers, which call dota2.ai over HTTP as
  // the user. A remote HTTP endpoint turns them on only with an in-process coach
  // per request (attachMcp's coachForRequest), rate-limited as that caller —
  // never by calling the site over HTTP, which would put every agent behind
  // one IP and one bucket.
  if (options.coachTools !== false) {
    const surface = options.surface ?? (options.coach ? 'remote_mcp' : 'stdio_mcp');
    const coach = createCoachHandlers({
      ...options,
      surface,
    });
    const call = (name) => async (args) => {
      try {
        const result = withUntrustedDataBoundary(await coach[name](args));
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        if (!KNOWN_COACH_ERRORS.includes(error?.code)) {
          logUnexpected(name, error);
        }
        // Known codes carry our own fixed wording (never raw upstream data); see coachErrorText.
        const text = coachErrorText(error);
        return { isError: true, content: [{ type: 'text', text }] };
      }
    };
    const hero = heroSchema;
    const base = { match_id: matchIdSchema, lang: z.enum(['en', 'zh', 'ru', 'es']).optional() };
    server.registerTool('recent_matches', {
      description: TOOL_DOCS.recent_matches.description,
      inputSchema: { account: z.string().min(1).max(256) },
    }, call('recent_matches'));
    server.registerTool('match_scoreboard', {
      description: TOOL_DOCS.match_scoreboard.description,
      inputSchema: { match_id: matchIdSchema, hero: hero.optional().describe(TOOL_DOCS.match_scoreboard.params.hero) },
    }, call('match_scoreboard'));
    const chatHistoryTurnSchema = z.object({
      q: z.string().min(1),
      a: z.string().min(1),
      turn_manifest: z.string().max(4096).optional(),
    });
    server.registerTool('replay_ask', {
      description: TOOL_DOCS.replay_ask.description,
      inputSchema: {
        ...base,
        hero,
        coach: z.enum(['axe', 'invoker', 'crystal_maiden', 'legion_commander', 'oracle', 'gyrocopter', 'played_hero']).optional().describe(TOOL_DOCS.replay_ask.params.coach),
        question: z.string().min(1).max(500),
        history: z.array(chatHistoryTurnSchema).max(6).optional().describe(TOOL_DOCS.replay_ask.params.history),
      },
    }, call('replay_ask'));
    server.registerTool('hero_matchup', {
      description: TOOL_DOCS.hero_matchup.description,
      inputSchema: { hero, vs: hero, rank: z.string().max(20).optional().describe(TOOL_DOCS.hero_matchup.params.rank) },
    }, call('hero_matchup'));
    server.registerTool('wiki_lookup', {
      description: TOOL_DOCS.wiki_lookup.description,
      inputSchema: {
        mode: z.enum(['search', 'mechanic', 'hero', 'item', 'table', 'list', 'interact']).optional().describe(TOOL_DOCS.wiki_lookup.params.mode),
        query: z.string().max(120).optional().describe(TOOL_DOCS.wiki_lookup.params.query),
        section: z.string().max(120).optional().describe(TOOL_DOCS.wiki_lookup.params.section),
        hero: hero.optional().describe(TOOL_DOCS.wiki_lookup.params.hero),
        heroes: z.array(z.string().max(60)).max(12).optional().describe(TOOL_DOCS.wiki_lookup.params.heroes),
        ability: z.string().max(80).optional().describe(TOOL_DOCS.wiki_lookup.params.ability),
        item: z.string().max(80).optional().describe(TOOL_DOCS.wiki_lookup.params.item),
        items: z.array(z.string().max(60)).max(20).optional().describe(TOOL_DOCS.wiki_lookup.params.items),
        include_items: z.boolean().optional().describe(TOOL_DOCS.wiki_lookup.params.include_items),
        topics: z.array(z.string().max(60)).max(15).optional().describe(TOOL_DOCS.wiki_lookup.params.topics),
        table: z.string().max(20).optional().describe(TOOL_DOCS.wiki_lookup.params.table),
        type: z.enum(['all', 'mechanic', 'hero', 'item', 'table', 'formula']).optional().describe(TOOL_DOCS.wiki_lookup.params.type),
        scope: z.enum(['categories', 'mechanisms', 'heroes', 'items']).optional().describe(TOOL_DOCS.wiki_lookup.params.scope),
        detail: z.enum(['summary', 'full']).optional().describe(TOOL_DOCS.wiki_lookup.params.detail),
        tables: z.boolean().optional().describe(TOOL_DOCS.wiki_lookup.params.tables),
        limit: z.number().int().min(1).max(200).optional().describe(TOOL_DOCS.wiki_lookup.params.limit),
        offset: z.number().int().min(0).optional().describe(TOOL_DOCS.wiki_lookup.params.offset),
        lang: z.enum(['en', 'zh', 'ru', 'es']).optional().describe(TOOL_DOCS.wiki_lookup.params.lang),
      },
    }, call('wiki_lookup'));
    server.registerTool('mechanics_lookup', {
      description: TOOL_DOCS.mechanics_lookup.description,
      inputSchema: {
        source: z.enum(['kb', 'wiki']).optional().describe(TOOL_DOCS.mechanics_lookup.params.source),
        mode: z.enum(['rule', 'hero', 'item', 'interact', 'counters', 'macro', 'units', 'search', 'mechanic', 'table', 'list']).optional().describe(TOOL_DOCS.mechanics_lookup.params.mode),
        query: z.string().max(120).optional().describe(TOOL_DOCS.mechanics_lookup.params.query),
        hero: hero.optional().describe(TOOL_DOCS.mechanics_lookup.params.hero),
        heroes: z.array(z.string().max(60)).max(12).optional().describe(TOOL_DOCS.mechanics_lookup.params.heroes),
        ability: z.string().max(80).optional().describe(TOOL_DOCS.mechanics_lookup.params.ability),
        item: z.string().max(80).optional().describe(TOOL_DOCS.mechanics_lookup.params.item),
        items: z.array(z.string().max(60)).max(20).optional().describe(TOOL_DOCS.mechanics_lookup.params.items),
        topics: z.array(z.string().max(60)).max(15).optional().describe(TOOL_DOCS.mechanics_lookup.params.topics),
        role: z.string().max(30).optional().describe(TOOL_DOCS.mechanics_lookup.params.role),
        bracket: z.string().max(30).optional().describe(TOOL_DOCS.mechanics_lookup.params.bracket),
        section: z.string().max(120).optional().describe(TOOL_DOCS.mechanics_lookup.params.section),
        table: z.string().max(20).optional().describe(TOOL_DOCS.mechanics_lookup.params.table),
        type: z.enum(['all', 'mechanic', 'hero', 'item', 'table', 'formula']).optional().describe(TOOL_DOCS.mechanics_lookup.params.type),
        scope: z.enum(['categories', 'mechanisms', 'heroes', 'items']).optional().describe(TOOL_DOCS.mechanics_lookup.params.scope),
        detail: z.enum(['brief', 'full']).optional().describe(TOOL_DOCS.mechanics_lookup.params.detail),
        tables: z.boolean().optional().describe(TOOL_DOCS.mechanics_lookup.params.tables),
        include_items: z.boolean().optional().describe(TOOL_DOCS.mechanics_lookup.params.include_items),
        limit: z.number().int().min(1).max(200).optional().describe(TOOL_DOCS.mechanics_lookup.params.limit),
        offset: z.number().int().min(0).optional().describe(TOOL_DOCS.mechanics_lookup.params.offset),
        lang: z.enum(['en', 'zh', 'ru', 'es']).optional().describe(TOOL_DOCS.mechanics_lookup.params.lang),
      },
    }, call('mechanics_lookup'));
  }
  return server;
}
const MCP_CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id, Last-Event-ID, X-Dota2ai-Internal',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, Retry-After',
};

/** Whether an HTTP Accept header permits `application/json` (RFC 9110 specificity & q-values). */
function acceptsJson(accept) {
  if (typeof accept !== 'string' || !accept.trim()) return true;
  let exact = null;
  let appWild = null;
  let anyWild = null;
  for (const raw of accept.split(',')) {
    const [typePart, ...params] = raw.split(';');
    const type = typePart.trim().toLowerCase();
    if (!type) continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(p);
      if (m) {
        const v = Number(m[1]);
        if (Number.isFinite(v)) q = v;
      }
    }
    if (type === 'application/json') exact = exact == null ? q : Math.max(exact, q);
    else if (type === 'application/*') appWild = appWild == null ? q : Math.max(appWild, q);
    else if (type === '*/*') anyWild = anyWild == null ? q : Math.max(anyWild, q);
  }
  const effective = exact ?? appWild ?? anyWild;
  return effective != null && effective > 0;
}

// Stateless `enableJsonResponse: true` always responds with `application/json` (never SSE),
// yet `@modelcontextprotocol/sdk` rejects POSTs whose `Accept` header omits `text/event-stream`
// with 406. Normalize JSON-compatible headers (e.g. `application/json`, `*/*`, or omitted)
// while still letting truly non-JSON `Accept` headers (like `text/plain`) fail with 406.
function normalizeStatelessAccept(req) {
  const raw = typeof req.headers?.accept === 'string' ? req.headers.accept : '';
  const lower = raw.toLowerCase();
  if (lower.includes('application/json') && lower.includes('text/event-stream')) return;
  if (!acceptsJson(raw)) return;
  const normalized = 'application/json, text/event-stream';
  req.headers.accept = normalized;
  if (Array.isArray(req.rawHeaders)) {
    const next = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (String(req.rawHeaders[i]).toLowerCase() !== 'accept') next.push(req.rawHeaders[i], req.rawHeaders[i + 1]);
    }
    next.push('accept', normalized);
    req.rawHeaders = next;
  }
}

/** Attach stateless Streamable HTTP; each request owns its server and cleanup. */
export function attachMcp(app, { path = '/mcp', coachForRequest, replayForRequest, ...options } = {}) {
  app.use(path, (req, res, next) => {
    res.set(MCP_CORS_HEADERS);
    if (req.method === 'OPTIONS') return res.status(204).end();
    // Subpaths under /mcp (such as /mcp/.well-known/oauth-protected-resource or /mcp/.well-known/openid-configuration)
    // must 404 as JSON instead of falling through to the SPA index.html fallback.
    if (req.path !== '/' && req.path !== '') {
      return res.status(404).set('Cache-Control', 'no-store').json({ error: 'Not found' });
    }
    return next();
  });
  app.post(path, async (req, res, next) => {
    normalizeStatelessAccept(req);
    const server = createMcpServer({
      coachTools: false,
      surface: 'remote_mcp',
      ...options,
      ...(coachForRequest ? { coachTools: true, coach: coachForRequest(req, res) } : {}),
      ...(replayForRequest ? { replay: replayForRequest(req, res) } : {}),
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once('close', () => { void server.close().catch(() => {}); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      await server.close().catch(() => {});
      if (!res.headersSent) next(error);
      else if (!res.writableEnded) res.end();
    }
  });
  // This stateless server does not open unsolicited SSE streams or sessions.
  app.get(path, (_req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Use POST for stateless MCP' }));
  app.delete(path, (_req, res) => res.status(405).set('Allow', 'POST').end());
  app.all(path, (_req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Use POST for stateless MCP' }));
  return app;
}
