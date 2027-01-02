// Install the release archive into a clean DSH profile through DSH's own CLI and
// check what a real DSH session gets:
//   1. DSH composes the web profile (both host & client bundles), reads Config under
//      DSH's runtime module resolution (--dump-config / --dump-config-schema), and
//      validates the shipped `./typert` artifact with DSH's real `validateTypertManifest()`;
//   2. the installed plugin, loaded in a Cordis context where @deepseek-ai/* come from
//      the DSH installation and the Typert manifest is registered by the host harness
//      (never manually by the plugin), registers its 12 tools, skill, and `Dota2AiRemote`
//      service, executes end-to-end `dota2ai_replay_review` + `dota2ai_replay_ask` over a
//      seeded fixture trace outside the repository cwd, streams against a mock host `ctx.llm`,
//      refuses bad arguments, and survives `fiber.restart()`;
//   3. boots a real `dsh web --no-open --host 127.0.0.1 --port 0` profile by default,
//      asserts zero Typert loader / duplicate-registration / plugin activation errors,
//      authenticates via the startup URL (redacting tokens & cookies from logs), verifies
//      the client bootstrap includes `@qianhaoq/dsh-dota2ai`, calls real authenticated
//      HTTP RPCs (`dota2ai/getProfile`, `dota2ai/saveProfile`, `dota2ai/request` -> `/api/patch`),
//      optionally switches DSH sessions on the replay and report, checking PA's stun at 27:27.4
//      and the verified verdict and findings (`--browser`), then verifies plugin
//      remove + re-add (`unmount/remount`) restores RPC capability cleanly.
//
// Usage:
//   node packages/dsh/scripts/installed-smoke.mjs <archive.tgz> --dsh <@deepseek-ai/dsh>/lib/bin.js [--live] [--browser]
// Needs the target DSH's Node version and pnpm on PATH (DSH installs plugins with pnpm).
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { seedRecording, START } from '../test/recordingFixture.js';
import { checkHostCompatibility } from './hostCompatibility.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  AGENT_MATCH,
  MOCK_ANSWER,
  MOCK_ASK_TOOL_CALL,
  MOCK_REVIEW,
  MOCK_REVIEW_TOOL_CALLS,
} from '../../../scripts/mock-agent.mjs';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const traceFixture = join(repoRoot, 'packages/review-engine/test/fixtures/trace-9100904020.json.gz');
const scoreboardFixture = join(repoRoot, 'src/fixtures/agent/match9100904020.scoreboard.json');

const args = process.argv.slice(2);
const archive = resolve(args.find((a) => a.endsWith('.tgz')) ?? '');
const cli = args.indexOf('--dsh') >= 0 ? resolve(args[args.indexOf('--dsh') + 1]) : null;
const live = args.includes('--live');
const browserCheck = args.includes('--browser');
if (!archive.endsWith('.tgz') || !cli) {
  console.error('usage: installed-smoke.mjs <archive.tgz> --dsh <dsh bin.js> [--live] [--browser]');
  process.exit(2);
}

// Run outside the repository checkout so packaged data resolution cannot silently fall back to repo `lib/data/`.
const smokeCwd = mkdtempSync(join(tmpdir(), 'dsh-dota2ai-cwd-'));
process.chdir(smokeCwd);
assert.equal(existsSync(join(process.cwd(), 'lib/data')), false, 'smoke cwd must not contain lib/data');
assert.equal(existsSync(join(process.cwd(), 'data')), false, 'smoke cwd must not contain data');

/** Never allow launch tokens or session cookies into error messages or CI logs. */
function redactSecrets(text) {
  return String(text ?? '')
    .replace(/([?&]token=)[^&\s"'<>]+/gi, '$1[REDACTED]')
    .replace(/((?:set-)?cookie\s*:\s*)[^\r\n]+/gi, '$1[REDACTED]');
}

function assertCleanWebLogs(rawLogs, stage) {
  const safe = redactSecrets(rawLogs);
  const fatalPatterns = [
    /typert-loader:/i,
    /already registered/i,
    /required plugins? did not activate/i,
    /did not activate/i,
    /EADDRINUSE/i,
  ];
  for (const pat of fatalPatterns) {
    assert.doesNotMatch(safe, pat, `unexpected DSH startup/runtime error (${stage}):\n${safe}`);
  }
}

async function authenticateWebSession(startupUrl) {
  const parsed = new URL(startupUrl);
  const origin = parsed.origin;
  const authRes = await fetch(startupUrl, { redirect: 'manual' });
  assert.ok(
    authRes.status === 303 || authRes.status === 302,
    `expected auth redirect from startup URL, got HTTP ${authRes.status}`,
  );
  const rawCookies = typeof authRes.headers.getSetCookie === 'function'
    ? authRes.headers.getSetCookie()
    : [authRes.headers.get('set-cookie')].filter(Boolean);
  assert.ok(rawCookies.length > 0, 'startup URL auth response must mint a session cookie');
  const cookieHeader = rawCookies.map((c) => c.split(';', 1)[0].trim()).filter(Boolean).join('; ');
  assert.ok(cookieHeader.includes('='), 'parsed non-empty session cookie pair');

  const indexRes = await fetch(`${origin}/`, {
    headers: { cookie: cookieHeader },
    redirect: 'manual',
  });
  assert.equal(indexRes.status, 200, `authenticated GET / returned HTTP ${indexRes.status}`);
  const indexHtml = await indexRes.text();
  return { origin, cookieHeader, indexHtml };
}

async function callWebRpc({ origin, cookieHeader, rpcId, method, rpcArgs }) {
  const endpointPath = `/api/${method}`;
  const res = await fetch(`${origin}${endpointPath}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin,
      cookie: cookieHeader,
    },
    body: JSON.stringify({
      type: 'client-request',
      rpcId,
      method,
      payload: { args: rpcArgs },
    }),
  });
  const text = await res.text();
  assert.equal(res.status, 200, `RPC ${method} HTTP ${res.status}: ${redactSecrets(text)}`);
  const json = JSON.parse(text);
  assert.equal(json.type, 'server-response', `RPC ${method} envelope type`);
  assert.equal(json.rpcId, rpcId, `RPC ${method} correlation id`);
  assert.equal(json.result?.ok, true, `RPC ${method} failed: ${redactSecrets(text)}`);
  return json.result.value;
}

async function withDshWeb({ env, label }, fn) {
  const child = spawn(process.execPath, [cli, 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  try {
    const startupUrl = await new Promise((resolveUrl, rejectUrl) => {
      const timer = setTimeout(() => {
        rejectUrl(new Error(`Timed out waiting for dsh web (${label}) to listen.\n${redactSecrets(logs)}`));
      }, 45_000);
      const onChunk = (buf) => {
        logs += buf.toString('utf8');
        const m = logs.match(/https?:\/\/127\.0\.0\.1:\d+\/\?token=[^\s"'<>]+/) ?? logs.match(/https?:\/\/127\.0\.0\.1:\d+\S*/);
        if (m) {
          clearTimeout(timer);
          resolveUrl(m[0]);
        }
      };
      child.stdout.on('data', onChunk);
      child.stderr.on('data', onChunk);
      child.once('exit', (code) => {
        clearTimeout(timer);
        rejectUrl(new Error(`dsh web (${label}) exited early (${code}):\n${redactSecrets(logs)}`));
      });
    });

    // Allow asynchronous Cordis & typert-loader microtasks/imports to settle after URL print.
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(child.exitCode, null, `dsh web (${label}) stayed alive after startup:\n${redactSecrets(logs)}`);
    assertCleanWebLogs(logs, `${label}:post-start`);

    const result = await fn({ startupUrl, getLogs: () => logs });
    assertCleanWebLogs(logs, `${label}:post-rpc`);
    return result;
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((r) => {
        const t = setTimeout(() => {
          child.kill('SIGKILL');
          r();
        }, 5_000);
        child.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
    }
  }
}

const home = mkdtempSync(join(tmpdir(), 'dsh-dota2ai-smoke-'));
const recordingsDir = join(home, 'gamerecordings');
const env = { ...process.env, DSH_HOME: home, DOTA_RECORDINGS_DIR: recordingsDir, DOTA_STEAM_RECORDINGS: '1' };
seedRecording(recordingsDir);
// A replay submission in the temporary panel must never charge the developer's model.
if (browserCheck) delete env.DEEPSEEK_API_KEY;
// Step 2 loads the plugin into this process, and the plugin reads `process.env`. Without this line it
// would use the real `~/.dsh` of whoever runs the smoke: empty on a CI runner, so the seeded trace was
// never found and the replay came from the site; holding an earlier run's review on a developer's machine.
process.env.DSH_HOME = home;
const dsh = (...a) => execFileSync(process.execPath, [cli, ...a], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
let fiber;
let disposeTypert;
try {
  dsh('plugin', '--profile', 'web', 'add', archive);

  // 1. The real host: both host and client entries are composed into the web profile, and Config loads cleanly.
  const composed = dsh('--profile', 'web', '--dump-config');
  assert.match(composed, /@qianhaoq\/dsh-dota2ai/, 'the bundle patch is in the composed profile');
  // The shipped web profile reports diagnostics of its own here (and exits 1): only ours matter.
  const dump = spawnSync(process.execPath, [cli, '--profile', 'web', '--dump-config-schema'], { env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const schemaStr = JSON.stringify(JSON.parse(dump.stdout));
  assert.match(schemaStr, /"apiBase":\{[^}]*"description":"dota2\.ai origin/, 'DSH loaded the plugin module and read its Config');
  assert.match(schemaStr, /"extractorBin":\{/, 'Config exposes extractorBin');
  assert.doesNotMatch(dump.stderr, /dota2ai/, `no DSH diagnostic about the plugin:\n${redactSecrets(dump.stderr)}`);

  // Verify shipped subpath artifacts exist in the installed profile.
  const profile = createRequire(join(home, 'profiles/web/package.json'));
  const installedMain = profile.resolve('@qianhaoq/dsh-dota2ai');
  const installedClient = profile.resolve('@qianhaoq/dsh-dota2ai/client');
  const installedTypert = profile.resolve('@qianhaoq/dsh-dota2ai/typert');
  const installedRemote = profile.resolve('@qianhaoq/dsh-dota2ai/remote');
  for (const f of [installedMain, installedClient, installedTypert, installedRemote]) {
    assert.ok(existsSync(f), `installed artifact exists: ${f}`);
  }
  assert.match(readFileSync(installedClient, 'utf8'), /window\.__ModuleLoader__\.load\(\{ id: "@qianhaoq\/dsh-dota2ai"/);

  // Validate the packed `./typert` manifest with the target DSH host's real `validateTypertManifest()`.
  const host = createRequire(cli);
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('@deepseek-ai/') && context.parentURL?.includes('/profiles/web/node_modules/@qianhaoq/dsh-dota2ai/')) {
        return next(pathToFileURL(host.resolve(specifier)).href, context);
      }
      return next(specifier, context);
    },
  });
  const fromHost = async (id) => import(pathToFileURL(host.resolve(id)).href);
  // DSH checks engines.dsh first and ignores peers when it is present. Test
  // both policies independently on the installed archive (not the workspace).
  const { evaluatePluginCompatibility } = await fromHost('@deepseek-ai/dsh-app-boot');
  const manifest = profile('@qianhaoq/dsh-dota2ai/package.json');
  const { engines, ...peersOnly } = manifest;
  assert.ok(engines.dsh);
  const { accepted, rejected } = checkHostCompatibility(manifest);
  for (const pkg of [manifest, peersOnly]) {
    for (const v of accepted) {
      assert.equal(evaluatePluginCompatibility(pkg, {}, v), undefined, `compatible with DSH ${v}`);
    }
    for (const v of rejected) {
      assert.ok(evaluatePluginCompatibility(pkg, {}, v), `unsupported DSH ${v} rejected`);
    }
  }
  const { validateTypertManifest } = await fromHost('@deepseek-ai/dsh-typert-loader');
  const installedTypertMod = await import(pathToFileURL(installedTypert).href);
  const validatedManifest = validateTypertManifest('@qianhaoq/dsh-dota2ai', installedTypertMod.TYPERT);
  assert.equal(validatedManifest.package, '@qianhaoq/dsh-dota2ai');
  assert.deepEqual(validatedManifest.model.services[0].types, [], 'service.types is a validated array');
  assert.deepEqual(
    validatedManifest.invocations.map((d) => d.id),
    [
      '@qianhaoq/dsh-dota2ai#dota2ai/request',
      '@qianhaoq/dsh-dota2ai#dota2ai/stream',
      '@qianhaoq/dsh-dota2ai#dota2ai/getProfile',
      '@qianhaoq/dsh-dota2ai#dota2ai/saveProfile',
      '@qianhaoq/dsh-dota2ai#dota2ai/importLocalDem',
    ],
    'all 5 RPC invocation descriptors pass DSH typert-loader validation',
  );

  // 2. Isolated Cordis context for deterministic MockLlm streaming & tool execution.
  // Manifest registration is owned by the host harness (matching `typert-loader` in GUI profiles).
  const { Context, Service } = await fromHost('@deepseek-ai/cordis');
  const Tools = (await fromHost('@deepseek-ai/dsh-tools')).default;
  const SystemPrompt = (await fromHost('@deepseek-ai/dsh-system-prompt')).default;
  const Skills = (await fromHost('@deepseek-ai/dsh-skill')).default;
  const TypertMod = await fromHost('@deepseek-ai/dsh-typert-registry');
  const Typert = TypertMod.default ?? TypertMod.TypertRegistryService;
  const plugin = await import(pathToFileURL(installedMain).href);

  // The web process looks up reviews by provider and model. Give the mock the
  // same cache key as this fresh DSH profile, without evaluating any !!js.
  function webSelection() {
    const yaml = host('js-yaml');
    const schema = yaml.CORE_SCHEMA.extend([
      new yaml.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: () => null }),
    ]);
    let entries;
    try {
      entries = yaml.load(composed, { schema });
    } catch {
      throw new Error('Could not read the temporary DSH web profile');
    }
    const selected = entries.find(entry => entry?.id === 'agent-default-model')?.config;
    assert.ok(typeof selected?.provider === 'string' && selected.provider &&
      typeof selected.model === 'string' && selected.model, 'web profile default model');
    return { provider: selected.provider, model: selected.model };
  }
  const { provider, model } = browserCheck ? webSelection() : { provider: 'deepseek', model: 'deepseek-chat' };

  class MockLlm extends Service {
    constructor(c) {
      super(c, 'llm', true);
    }
    listProviders() {
      return [{ id: provider, name: provider }];
    }
    async listModels() {
      return [{ id: model, name: model }];
    }
    async resolveModelInfo() {
      return { defaultMaxTokens: 8192 };
    }
    async prepareCall(config) {
      return {
        config,
        async *stream(opts) {
          const toolNames = (opts?.tools ?? []).map((t) => t.name);
          const last = opts?.messages?.at(-1);
          const emitCalls = (calls) => calls.map((tc, index) => ({
            type: 'block-end',
            index,
            block: {
              type: 'tool-call',
              id: tc.id ?? `call_${index}`,
              name: tc.name,
              arguments: typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args ?? {}),
            },
          }));
          if (toolNames.includes('submit_review')) {
            const calls = last?.role === 'user'
              ? MOCK_REVIEW_TOOL_CALLS
              : [{ id: 's', name: 'submit_review', args: MOCK_REVIEW.en }];
            for (const chunk of emitCalls(calls)) yield chunk;
            yield { type: 'usage', usage: { inputTokens: 1200, outputTokens: 320 } };
            yield { type: 'finish', reason: { kind: 'tool-use' } };
            return;
          }
          if (toolNames.includes('death_context')) {
            if (last?.role === 'tool') {
              yield { type: 'text-delta', index: 0, text: MOCK_ANSWER.en };
              yield { type: 'usage', usage: { inputTokens: 400, outputTokens: 80 } };
              yield { type: 'finish', reason: { kind: 'stop' } };
              return;
            }
            for (const chunk of emitCalls([MOCK_ASK_TOOL_CALL])) yield chunk;
            yield { type: 'usage', usage: { inputTokens: 300, outputTokens: 40 } };
            yield { type: 'finish', reason: { kind: 'tool-use' } };
            return;
          }
          if (toolNames.includes('pve_breakthrough_plan')) {
            if (last?.role === 'tool') {
              yield { type: 'text-delta', index: 0, text: 'Start with Sniper using Training Scope and build Black King Bar for safety.' };
              yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 16 } };
              yield { type: 'finish', reason: { kind: 'stop' } };
              return;
            }
            for (const chunk of emitCalls([{ id: 'pve', name: 'pve_breakthrough_plan', args: { hero: 'sniper', points: 12 } }])) yield chunk;
            yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 14 } };
            yield { type: 'finish', reason: { kind: 'tool-use' } };
            return;
          }
          // The patch advisor looks the hero up, then answers. Only a turn with a tool call carries a
          // turn_manifest: a text-only turn has nothing to replay, so the advisor signs none.
          if (toolNames.includes('hero_patch') && last?.role !== 'tool') {
            for (const chunk of emitCalls([{ id: 'p', name: 'hero_patch', args: { hero: 'beastmaster' } }])) yield chunk;
            yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 12 } };
            yield { type: 'finish', reason: { kind: 'tool-use' } };
            return;
          }
          yield { type: 'text-delta', index: 0, text: 'Beastmaster works cleanly on patch 7.42.' };
          yield { type: 'usage', usage: { inputTokens: 40, outputTokens: 10 } };
          yield { type: 'finish', reason: { kind: 'stop' } };
        },
      };
    }
  }
  class MockDefaultModel extends Service {
    constructor(c) {
      super(c, 'agentDefaultModel', true);
    }
    currentSelection() {
      return { provider, model };
    }
  }

  const ctx = new Context();
  // DSH 0.4 reads volatile defaults (including toolOrder) from its resolved Config.
  new SystemPrompt(ctx, SystemPrompt.Config({}));
  new Tools(ctx, {});
  // Since 0.3 the host profile selects a root registry. Compose the same native
  // registry here so get() checks the tools visible to a conversation.
  if (typeof ctx.tools.setRoot === 'function') {
    const registry = ctx.plugin(await fromHost('@deepseek-ai/dsh-tool-registry-native'), {});
    await registry.inertia;
  }
  ctx.plugin(Skills, {});
  if (Typert) {
    const typertFiber = ctx.plugin(Typert, {});
    await typertFiber.inertia;
    disposeTypert = ctx.typert.register(validatedManifest);
  }
  new MockLlm(ctx);
  new MockDefaultModel(ctx);

  if (live) process.env.DOTA2AI_INTERNAL = '1';
  else process.env.MIDWAY_LIVE_DISABLED = '1';
  // Seed fixture trace + raw scoreboard into `$DSH_HOME/dota2ai` so deep review & ask run 100% locally offline.
  mkdirSync(join(home, 'dota2ai/traces'), { recursive: true });
  mkdirSync(join(home, 'dota2ai/matches'), { recursive: true });
  copyFileSync(traceFixture, join(home, `dota2ai/traces/${AGENT_MATCH}.trace.json.gz`));
  copyFileSync(scoreboardFixture, join(home, `dota2ai/matches/${AGENT_MATCH}.raw.json`));

  // Every request the plugin makes from this process, to check below that the seeded review stays on this machine.
  const hostFetch = globalThis.fetch;
  const fetched = [];
  globalThis.fetch = (input, init) => {
    fetched.push(String(typeof input === 'string' || input instanceof URL ? input : input?.url));
    return hostFetch(input, init);
  };

  fiber = ctx.plugin(plugin, { enabled: true, lang: 'en', apiBase: 'https://dota2.ai', skillEnabled: true, telemetry: false });
  await fiber.inertia;
  await new Promise((r) => setTimeout(r, 50));

  const names = [
    'replay_review',
    'recent_matches',
    'match_scoreboard',
    'replay_ask',
    'hero_matchup',
    'wiki_lookup',
    'mechanics_lookup',
    'player_history',
    'player_trends',
    'player_coach',
    'patch_advisor',
    'pve_coach',
  ].map((n) => `dota2ai_${n}`);
  for (const n of names) assert.ok(ctx.tools.get(n), `${n} registered`);
  const call = async (name, a) => {
    const def = ctx.tools.get(name);
    assert.ok(def, `${name} resolved from ToolsService`);
    try {
      const value = await def.execute(a, { callId: `smoke-${name}`, signal: new AbortController().signal });
      return { isError: false, value };
    } catch (error) {
      return { isError: true, error };
    }
  };

  const skill = await ctx.skills.get('dota2ai');
  assert.match(skill?.content ?? '', /dota2ai_replay_review/, 'the dota2ai skill is registered');
  assert.doesNotMatch(skill.content, /^---/, 'skill body without frontmatter');

  const localMatchup = await call('dota2ai_hero_matchup', { hero: 'tidehunter', vs: 'ursa' });
  assert.equal(localMatchup.isError, false, JSON.stringify(localMatchup));
  assert.ok(localMatchup.value.lines?.en?.length, 'offline matchup lines from bundled snapshots');

  const localWiki = await call('dota2ai_wiki_lookup', { mode: 'mechanic', query: 'strong dispel', lang: 'en' });
  assert.equal(localWiki.isError, false, JSON.stringify(localWiki));
  assert.equal(localWiki.value.name, '驱散', 'offline wiki_lookup resolved strong dispel redirect');
  assert.equal(localWiki.value.redirected_from, '强驱散');
  assert.ok(localWiki.value.en_glossary?.['强驱散'], 'offline wiki_lookup attached en_glossary');

  const localWikiInteract = await call('dota2ai_wiki_lookup', { mode: 'interact', heroes: ['axe', 'bristleback'], topics: ['bkb', 'break'] });
  assert.equal(localWikiInteract.isError, false, JSON.stringify(localWikiInteract));
  assert.equal(localWikiInteract.value.kind, 'interact');
  assert.ok(localWikiInteract.value.interactions?.breakable?.some((e) => e.hero === 'bristleback'), 'offline wiki_lookup interact matrix works from packed data/wiki');

  const localMechanics = await call('dota2ai_mechanics_lookup', { mode: 'rule', query: 'tormentor', lang: 'en' });
  assert.equal(localMechanics.isError, false, JSON.stringify(localMechanics));
  assert.equal(localMechanics.value.kind, 'kb_rule');
  assert.ok(Array.isArray(localMechanics.value.wiki_conflicts_overridden) && localMechanics.value.wiki_conflicts_overridden.length > 0, 'offline mechanics_lookup surfaces wiki_conflicts_overridden from packed data/kb');

  const remoteSvc = ctx.get('dota2ai');
  assert.ok(remoteSvc, 'Dota2AiRemote mounted on Cordis context');
  assert.ok(ctx.typert.local.get('dota2ai/request'), 'dota2ai/request registered in Typert');
  assert.ok(ctx.typert.local.get('dota2ai/stream'), 'dota2ai/stream registered in Typert');
  assert.ok(ctx.typert.local.get('dota2ai/getProfile'), 'dota2ai/getProfile registered in Typert');
  assert.ok(ctx.typert.local.get('dota2ai/saveProfile'), 'dota2ai/saveProfile registered in Typert');
  const patchOverview = await remoteSvc.request({ method: 'GET', url: '/api/patch?lang=en' });
  assert.equal(patchOverview.status, 200);
  assert.equal(patchOverview.body.advisor, true, 'patch overview sees mock DSH host model');

  const streamFrames = [];
  for await (const frame of remoteSvc.stream({ method: 'POST', url: '/api/patch/chat', body: JSON.stringify({ lang: 'en', question: 'How is Beastmaster?' }) })) {
    streamFrames.push(frame);
  }
  assert.equal(streamFrames.at(-1)?.done, true, 'patch advisor stream completes cleanly');
  let patchStreamed = '';
  for (const f of streamFrames) {
    if (typeof f.delta === 'string') patchStreamed += f.delta;
    if (typeof f.replace_text === 'string') patchStreamed = f.replace_text;
    if (typeof f.text === 'string') patchStreamed += f.text;
  }
  assert.ok(patchStreamed.includes('Beastmaster'), `patch advisor streamed answer from host llm: ${JSON.stringify(streamFrames)}`);
  assert.ok(streamFrames.some((f) => typeof f.turn_manifest === 'string' && f.turn_manifest.length > 0), 'patch advisor stream emits turn_manifest');

  const localPatchAdvisor = await call('dota2ai_patch_advisor', { question: 'How is Beastmaster in 7.42?', lang: 'en' });
  assert.equal(localPatchAdvisor.isError, false, JSON.stringify(localPatchAdvisor));
  assert.ok(typeof localPatchAdvisor.value?.answer === 'string' && localPatchAdvisor.value.answer.includes('Beastmaster'), 'offline patch_advisor works via mock host llm');

  // First-use check of the lazy-loaded Midway PvE sibling (`lib/midway.js`) completely offline.
  const pveGuideMiss = await remoteSvc.request({ method: 'GET', url: '/api/pve/guide/sniper?lang=en' });
  assert.equal(pveGuideMiss.status, 200);
  assert.deepEqual(pveGuideMiss.body, { status: 'miss' }, 'lazy Midway sibling serves /api/pve/guide offline');
  const localPveCoach = await call('dota2ai_pve_coach', { hero: 'sniper', points: 12, question: 'How do I start N5?', lang: 'en' });
  assert.equal(localPveCoach.isError, false, JSON.stringify(localPveCoach));
  assert.equal(localPveCoach.value?.status, 'ok');
  assert.equal(localPveCoach.value?.hero, 'sniper');
  assert.ok(typeof localPveCoach.value?.answer === 'string' && localPveCoach.value.answer.includes('Training Scope'), 'offline pve_coach works via lazy Midway sibling');
  assert.ok(localPveCoach.value?.tool_calls?.some((t) => t.name === 'pve_breakthrough_plan'), 'offline pve_coach invokes Midway tools');

  // End-to-end local replay review + follow-up Q&A over seeded trace 9100904020 (runs real tools + verifyReview + packaged KB).
  const reviewDeadline = Date.now() + 20_000;
  let reviewRes = await call('dota2ai_replay_review', { match_id: AGENT_MATCH, hero: 'beastmaster', lang: 'en' });
  while (!reviewRes.isError && reviewRes.value?.status === 'reviewing' && Date.now() < reviewDeadline) {
    await new Promise((r) => setTimeout(r, 150));
    reviewRes = await call('dota2ai_replay_review', { match_id: AGENT_MATCH, hero: 'beastmaster', lang: 'en' });
  }
  assert.equal(reviewRes.isError, false, `dota2ai_replay_review error: ${JSON.stringify(reviewRes)}`);
  assert.equal(reviewRes.value?.status, 'ready', `dota2ai_replay_review did not reach ready: ${JSON.stringify(reviewRes.value)}`);
  assert.equal(reviewRes.value?.cache_scope, 'dsh_local', 'replay review ran locally on DSH host model');
  assert.ok(typeof reviewRes.value?.verdict === 'string' && reviewRes.value.verdict.length > 0, 'replay review returned verified verdict');
  assert.ok(Array.isArray(reviewRes.value?.findings) && reviewRes.value.findings.length > 0, 'replay review findings survived verifyReview');

  const askRes = await call('dota2ai_replay_ask', {
    match_id: AGENT_MATCH,
    hero: 'beastmaster',
    question: 'Which death hurt the most?',
    lang: 'en',
  });
  assert.equal(askRes.isError, false, `dota2ai_replay_ask error: ${JSON.stringify(askRes)}`);
  assert.ok(typeof askRes.value?.answer === 'string' && askRes.value.answer.includes('36:05'), `dota2ai_replay_ask returned scripted answer: ${JSON.stringify(askRes.value)}`);
  assert.deepEqual(
    fetched.filter((url) => url.includes(`/api/agent/${AGENT_MATCH}`)),
    [],
    'the review and the question use the seeded trace: nothing about the match is asked of the site',
  );

  const bad = await call('dota2ai_match_scoreboard', {});
  assert.equal(bad.isError, true, 'missing match_id is refused');

  if (live) {
    const roster = await call('dota2ai_match_scoreboard', { match_id: 9100904020 });
    assert.equal(roster.isError, false, JSON.stringify(roster));
    assert.equal(roster.value.roster.length, 10);
  }

  await fiber.restart();
  await fiber.inertia;
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(ctx.tools.get('dota2ai_replay_review'), 'tools come back after a reload');
  assert.ok(ctx.get('dota2ai'), 'Dota2AiRemote comes back after a reload');
  await fiber.dispose();
  fiber = null;
  disposeTypert?.();
  disposeTypert = null;

  // 3. Default real `dsh web --port 0` profile boot + authenticated HTTP RPC verification
  // (plus headless Playwright UI verification when `--browser` is passed).
  await withDshWeb({ env, label: 'initial-boot' }, async ({ startupUrl }) => {
    const { origin, cookieHeader, indexHtml } = await authenticateWebSession(startupUrl);
    assert.match(indexHtml, /@qianhaoq\/dsh-dota2ai/, 'authenticated index HTML bootstrap includes @qianhaoq/dsh-dota2ai client plugin');

    const initialProfile = await callWebRpc({
      origin,
      cookieHeader,
      rpcId: 'verify-profile',
      method: 'dota2ai/getProfile',
      rpcArgs: {},
    });
    for (const key of ['accountId', 'reviewed', 'seenUntil']) {
      assert.ok(Object.hasOwn(initialProfile, key), `dota2ai/getProfile includes "${key}"`);
    }

    const updatedProfile = await callWebRpc({
      origin,
      cookieHeader,
      rpcId: 'verify-save-profile',
      method: 'dota2ai/saveProfile',
      rpcArgs: { patch: { accountId: '86745912', reviewed: ['9100904020'] } },
    });
    assert.equal(updatedProfile.accountId, '86745912');
    assert.deepEqual(updatedProfile.reviewed, ['9100904020']);

    const patchRpc = await callWebRpc({
      origin,
      cookieHeader,
      rpcId: 'verify-patch',
      method: 'dota2ai/request',
      rpcArgs: { req: { url: '/api/patch' } },
    });
    assert.equal(patchRpc.status, 200, 'dota2ai/request /api/patch inner status 200');
    assert.ok(patchRpc.body && typeof patchRpc.body === 'object' && Object.keys(patchRpc.body).length > 0, 'dota2ai/request /api/patch body non-empty');

    const pveGuideRpc = await callWebRpc({
      origin,
      cookieHeader,
      rpcId: 'verify-pve-guide',
      method: 'dota2ai/request',
      rpcArgs: { req: { url: '/api/pve/guide/sniper?lang=en' } },
    });
    assert.equal(pveGuideRpc.status, 200, 'dota2ai/request /api/pve/guide/sniper inner status 200');
    assert.deepEqual(pveGuideRpc.body, { status: 'miss' }, 'lazy Midway sibling loads cleanly in dsh web RPC');

    const importRpc = await callWebRpc({
      origin,
      cookieHeader,
      rpcId: 'verify-import-local-dem',
      method: 'dota2ai/importLocalDem',
      rpcArgs: { req: { matchId: '9100904020' } },
    });
    assert.equal(importRpc.ok, false, 'dota2ai/importLocalDem refuses cleanly without extractorBin');
    assert.equal(importRpc.reason, 'no_extractor', 'dota2ai/importLocalDem reports no_extractor when unconfigured');

    // The actual packaged lazy host module, owner context, and per-match
    // transport must survive installation. No Steam account or client needed.
    const recordingCall = (body) => callWebRpc({
      origin, cookieHeader, rpcId:'recording-'+body.op, method:'dota2ai/request',
      rpcArgs:{req:{method:'POST',url:'/api/agent/9100904020/recording',body:JSON.stringify(body)}},
    });
    const scan = await recordingCall({op:'find',hero:'axe',startTime:START});
    assert.equal(scan.body.state, 'matched');
    assert.equal(scan.body.hero, 'beastmaster');
    assert.deepEqual(scan.body.windows, [[1503,1521]]);
    assert.ok(!JSON.stringify(scan).includes('private marker'));
    assert.ok(!JSON.stringify(scan).includes('gamerecordings'));
    const cut = await recordingCall({op:'cut',ticket:scan.body.ticket,from:1511,to:1520});
    assert.equal(cut.body.lead, 2);
    const block = await recordingCall({op:'part',key:cut.body.key,index:0});
    assert.equal(Buffer.from(block.body.data,'base64').toString('ascii',4,8),'ftyp');

    if (browserCheck) {
      const { chromium } = await import('playwright');
      const browser = await chromium.launch({ headless: true });
      try {
        const page = await browser.newPage({ locale: 'en-US' });
        const pageErrors = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        await page.goto(startupUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        const navBtn = page.getByRole('button', { name: 'dota2.ai' }).or(page.locator('[title="dota2.ai"], [aria-label="dota2.ai"]')).first();
        await navBtn.waitFor({ state: 'visible', timeout: 20_000 });

        // On a fresh DSH_HOME, DSH shows its first-run Preview Notice ("Continue") followed by
        // SignInDialog ("Close" / Escape) or API-key dialog ("Configure later"). Dismiss them cleanly.
        for (let step = 0; step < 3; step += 1) {
          const dialog = page.locator('[role="dialog"]').first();
          const shown = await dialog.waitFor({ state: 'visible', timeout: step === 0 ? 4_000 : 2_000 }).then(() => true, () => false);
          if (!shown) break;
          const actionBtn = dialog.locator(
            'button[aria-label="Close"], button[aria-label="关闭"], button:has-text("Continue"), button:has-text("继续"), button:has-text("Configure later"), button:has-text("稍后")',
          ).first();
          if (await actionBtn.waitFor({ state: 'visible', timeout: 2_000 }).then(() => true, () => false)) {
            await actionBtn.click({ timeout: 5_000 });
          } else {
            await page.keyboard.press('Escape');
          }
          await page.waitForTimeout(300);
        }
        await page.locator('[role="dialog"]').first().waitFor({ state: 'hidden', timeout: 5_000 });
        await navBtn.click();

        const panel = page.getByTestId('dota2ai-dsh-panel');
        await panel.waitFor({ state: 'visible', timeout: 15_000 });
        // The host loads the panel's stylesheet as text. A working route alone
        // would not catch an omitted comparison, study or map stylesheet.
        const styles = await page.locator('style[data-plugin="dota2ai"]').allTextContents();
        for (const selector of ['.lc-trigger', '.lc-step', '.sp-points', '.mi-sheet']) {
          assert.ok(styles.some(css => css.includes(selector)), 'installed panel styles include ' + selector);
        }
        const searchInput = panel.locator('input, [role="textbox"]').first();
        await searchInput.waitFor({ state: 'visible', timeout: 10_000 });
        assert.equal(await panel.locator('.hm-ways').count(), 0, 'web install instructions hidden in DSH panel');
        assert.equal(await panel.locator('.hm-feedback').count(), 0, 'web feedback form hidden in DSH panel');
        // Submit match ID 9100904020 in the embedded SPA to verify in-panel /r/:matchId routing without page errors.
        await searchInput.fill('9100904020');
        await searchInput.press('Enter');
        // A bare ID now opens the matched seat without a hero-picker click.
        // Then exercise manual switching before checking the exact replay row.
        const desk = panel.locator('.rd-desk');
        const perspective = desk.locator('.rd-perspective select');
        assert.equal(await perspective.inputValue({timeout:15000}), 'beastmaster');
        const reopenPanel = async () => {
          await page.getByRole('button', { name: /^New Session$/i }).first().click({ timeout: 5_000 });
          await panel.waitFor({ state: 'detached', timeout: 5_000 });
          await navBtn.click();
          await panel.waitFor({ state: 'visible', timeout: 10_000 });
        };
        const switchSessions = async () => {
          await reopenPanel();
          assert.equal(await perspective.inputValue({timeout:15000}), 'beastmaster', 'return to the same match and seat');
        };
        await switchSessions(); // Bare match number, without a hero in the URL.
        await perspective.selectOption('axe');
        await desk.locator('.rd-perspective option[value="axe"]:checked').waitFor({state:'attached'});
        await desk.locator('.rd-perspective select').selectOption('beastmaster');
        await desk.locator('.rd-perspective option[value="beastmaster"]:checked').waitFor({state:'attached'});
        await desk.locator('.rd-clock').click({ timeout: 15_000 });
        const editor = desk.locator('.rd-clock-edit input');
        await editor.fill('27:27.4');
        await editor.press('Enter');
        await desk.getByRole('button', { name: /^Phantom Assassin ·/ }).click({ timeout: 5_000 });
        const unit = desk.locator('.rd-unit-view');
        await unit.waitFor({ state: 'visible', timeout: 5_000 });
        assert.match(await unit.innerText(), /27:27\.4 · Stun/i, 'PA is already stunned at the selected frame');
        assert.equal(await desk.getByRole('slider').inputValue(), '1647.4', 'inspecting a unit preserves the replay clock');
        assert.equal(await desk.locator('.rd-perspective select').inputValue(), 'beastmaster', 'viewpoint stays with Beastmaster');
        await switchSessions(); // Manual perspective, playhead and inspected unit.
        await unit.waitFor({ state: 'visible', timeout: 5_000 });
        assert.match(await unit.innerText(), /27:27\.4 · Stun/i);
        assert.equal(await desk.getByRole('slider').inputValue(), '1647.4');
        // A working replay can still have no written review. Compare the actual
        // installed tool's verified output before and after leaving the report.
        const checkReport = async () => {
          const verdict = panel.locator('.pz-verdict:not(.is-name)');
          await verdict.waitFor({ state: 'visible', timeout: 10_000 });
          assert.equal(await verdict.textContent(), reviewRes.value.verdict, 'restored the local verdict');
          const claims = panel.locator('.pz-claim');
          await claims.first().waitFor({ state: 'visible', timeout: 5_000 });
          assert.deepEqual(await claims.allTextContents(), reviewRes.value.findings.map(f => f.claim), 'restored the verified findings');
        };
        await panel.locator('.rd-details button').click({ timeout: 5_000 });
        await checkReport();
        await reopenPanel();
        await checkReport();
        assert.deepEqual(pageErrors, [], `no browser pageerror:\n${pageErrors.join('\n')}`);
      } finally {
        await browser.close();
      }
    }
  });

  // 4. Unmount (`plugin remove`) & remount (`plugin add`) verification: confirm clean removal
  // and full RPC recovery on a fresh `dsh web` boot with zero duplicate-registration errors.
  dsh('plugin', '--profile', 'web', 'remove', '@qianhaoq/dsh-dota2ai');
  assert.doesNotMatch(dsh('--profile', 'web', '--dump-config'), /@qianhaoq\/dsh-dota2ai/, 'plugin removed from composed web profile');
  dsh('plugin', '--profile', 'web', 'add', archive);
  assert.match(dsh('--profile', 'web', '--dump-config'), /@qianhaoq\/dsh-dota2ai/, 'plugin re-added to composed web profile');

  await withDshWeb({ env, label: 'remount-boot' }, async ({ startupUrl }) => {
    const { origin, cookieHeader } = await authenticateWebSession(startupUrl);
    const remountProfile = await callWebRpc({
      origin,
      cookieHeader,
      rpcId: 'verify-profile-remount',
      method: 'dota2ai/getProfile',
      rpcArgs: {},
    });
    assert.equal(remountProfile.accountId, '86745912', 'persisted profile survives plugin remove + add');
    const remountPatch = await callWebRpc({
      origin,
      cookieHeader,
      rpcId: 'verify-patch-remount',
      method: 'dota2ai/request',
      rpcArgs: { req: { url: '/api/patch' } },
    });
    assert.equal(remountPatch.status, 200, 'RPC capability restored after remount');
  });

  console.log(
    `DSH install, typert-loader manifest validation, ${names.length} tools, skill, real dsh web RPCs (getProfile/saveProfile/request), unmount+remount${live ? ', live calls' : ''}${browserCheck ? ', Playwright UI (three session switches, Beastmaster, PA stun at 27:27.4, verdict and findings)' : ''} passed`,
  );
} finally {
  await fiber?.dispose();
  disposeTypert?.();
  try { process.chdir(tmpdir()); } catch { /* ignore */ }
  rmSync(home, { recursive: true, force: true });
  rmSync(smokeCwd, { recursive: true, force: true });
}
