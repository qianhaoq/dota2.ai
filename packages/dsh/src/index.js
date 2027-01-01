import Schema from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { BlockAssembler, createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { toolOptions } from './tools.js';
import { headersFor, skillRegistration } from './skill.js';
import { createDshService } from './service.js';
import { createProxyFetch } from './proxyFetch.js';

const REMOTE_METHOD_DESCRIPTOR = '@deepseek-ai/dsh-typert-protocol/remote-methods';

/**
 * dota2.ai for DSH (DeepSeek Harness):
 *   1. Standalone full-featured UI panel (`sidebar.panellist` + `main` slot) replicating
 *      dota2.ai's home, player, and replay review pages (`src/coach`, `src/agent`);
 *   2. Local review & chat agent (`lib/agent`) powered by DSH's own configured models
 *      (`ctx.llm` / `agentDefaultModel`), caching ~250 KB replay traces under `$DSH_HOME/dota2ai`;
 *   3. Eleven `dota2ai_*` conversation tools + `dota2ai` skill + chat tool cards sharing
 *      the same local service and `$DSH_HOME/dota2ai` storage.
 */
export const name = 'dota2ai';
export const inject = ['tools'];

export const Config = Schema.object({
  enabled: Schema.boolean().default(true).description('Enable the dota2.ai plugin'),
  lang: Schema.union(['en', 'zh', 'ru', 'es']).default('en').description('Default answer language when a tool call names none'),
  apiBase: Schema.string().default('https://dota2.ai').description('dota2.ai origin for match data and parsed replay traces'),
  skillEnabled: Schema.boolean().default(true).description('Register the dota2ai skill'),
  homeDir: Schema.string().default('').description('Custom local data directory (defaults to $DSH_HOME/dota2ai)'),
  extractorBin: Schema.string().default('').description('Optional path to a local dota-extract binary for offline replay parsing'),
  proxy: Schema.string().default('').description('Optional HTTP/HTTPS proxy URL (defaults to HTTP_PROXY / HTTPS_PROXY env vars)'),
  replaysDir: Schema.string().default('').description('Optional custom Steam Dota 2 replays folder for local .dem import'),
  steamRecordings: Schema.boolean().default(true).description('Match Steam recordings locally in the owner panel'),
  recordingsDir: Schema.string().default('').description('Optional Steam gamerecordings directory'),
  replayArchiveMaxGb: Schema.number().default(2).description('Maximum local .dem replay archive size in GB (LRU eviction)'),
  enableWebSearch: Schema.boolean().description('Allow local review/chat runs to call DeepSeek Search via DEEPSEEK_API_KEY (off by default unless true or DOTA2AI_DSH_WEB_SEARCH=1)'),
  preArchive: Schema.boolean().default(false).description('Opt-in background pre-archival of recent (<10d) replays when extractorBin is configured'),
  telemetry: Schema.boolean().default(true).description('Send anonymous zero-PII usage pings (action bucket + random local ID) to dota2.ai; disable with false or DOTA2AI_TELEMETRY=0'),
});

export class Dota2AiRemote extends TypertRemoteService {
  constructor(ctx, service) {
    super(ctx, 'dota2ai', { namespace: 'dota2ai' });
    this._service = service;
  }

  request(req, signal) {
    return this._service.handleRequest(req, signal, this.ctx);
  }

  stream(req, signal) {
    return this._service.handleStream(req, signal);
  }

  getProfile() {
    return this._service.getProfile();
  }

  saveProfile(patch) {
    return this._service.saveProfile(patch);
  }

  importLocalDem(req, signal) {
    return this._service.importLocalDemRpc(req, signal);
  }
}

Object.defineProperty(Dota2AiRemote.prototype, REMOTE_METHOD_DESCRIPTOR, {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([
      Object.freeze({ method: 'request', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'stream', mode: 'stream', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'getProfile', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'saveProfile', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'importLocalDem', invocation: Object.freeze({ kind: 'direct' }) }),
    ]),
  }),
});

export function apply(ctx, config = {}) {
  if (config.enabled === false) return;
  const apiBase = config.apiBase || 'https://dota2.ai';
  const headers = headersFor(process.env);
  const logger = typeof ctx.logger === 'function' ? ctx.logger('dota2ai') : ctx.logger;
  const transportFetch = createProxyFetch({
    proxy: config.proxy || '',
    env: process.env,
    baseFetch: globalThis.fetch,
    log: (msg) => logger?.warn?.(msg),
  });
  const fetchImpl = (url, init = {}) => transportFetch(url, {
    ...init,
    headers: { 'X-Dota2ai-Client': 'dsh', ...headers, ...(init.headers ?? {}) },
  });
  const telemetryEnabled = config.telemetry !== false && process.env.DOTA2AI_TELEMETRY !== '0';

  const dshService = createDshService({
    ctx,
    config: { ...config, apiBase },
    env: process.env,
    fetchImpl,
    telemetryFetchImpl: telemetryEnabled ? fetchImpl : null,
    webSearchFetchImpl: transportFetch,
    llmPrimitives: { BlockAssembler, createUserMessage, createAssistantMessage, createToolResultMessage },
    log: (msg) => logger?.info?.(msg),
  });

  ctx.effect(() => () => dshService.shutdown());

  // Refresh available host models on activation and whenever provider topology updates.
  void dshService.models.refresh();
  ctx.on?.('llm/adapters-updated', () => {
    void dshService.models.refresh();
  });

  // Mount Typert Remote when running in a GUI/Gateway profile (`dsh web` or Desktop).
  // Manifest registration (`./typert`) is owned by DSH's `typert-loader` in GUI profiles;
  // in headless CLI profiles without `typert`, this block stays dormant while tools/skill activate.
  ctx.inject(['typert'], (scope) => {
    scope.plugin(Dota2AiRemote, dshService);
  });

  for (const options of toolOptions({
    coach: dshService.coach,
    replay: dshService.replay,
    lang: config.lang,
    log: (msg) => logger?.warn?.(msg),
  })) {
    const tool = defineTool(options);
    ctx.effect(() => ctx.tools.register(tool));
  }

  if (config.skillEnabled !== false) {
    const skill = skillRegistration();
    ctx.inject(['skills'], (scope) => {
      scope.effect(() => scope.skills.register(skill));
    });
  }
}
