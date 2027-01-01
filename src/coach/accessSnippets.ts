/**
 * How to use dota2.ai outside the web page — one source for the home page's
 * "ways to use it" block and the review page's snippet drawer, so commands and
 * tool names never drift apart. Every command here works as written:
 * the remote MCP is live at /mcp with these 7 tools (tested in
 * packages/mcp/test/remoteCoach.test.js and src/utils/agentReplayTool.test.ts); the CLI is not on npm, so it runs
 * from a checkout.
 */
import { DSH_PACKAGE_NAME, DSH_PLUGIN_VERSION as publishedVersion } from '../../lib/dshRelease.js';
import type { Bi } from './types';
import type { Lang } from './ui';
import { GROK_BOT_URL } from '../../lib/agent/publicUrls.js';

export const MCP_URL = 'https://dota2.ai/mcp';

/** The tools `tools/list` returns on the hosted /mcp, in that order. */
export const MCP_TOOLS = [
  'replay_review', 'recent_matches', 'match_scoreboard',
  'replay_ask', 'hero_matchup', 'wiki_lookup', 'mechanics_lookup',
] as const;

export type AccessMode = 'web' | 'dsh' | 'mcp' | 'cli' | 'http';

/** Official DeepSeek Harness desktop app download page. */
export const DSH_DOWNLOAD_URL = 'https://www.deepseek.com/harness/';
/** Official dota2.ai Grok Bot entry point (connects through the hosted /mcp endpoint). */
export { GROK_BOT_URL };
export { DSH_PACKAGE_NAME };
/** When packing the plugin, use the archive's own version in its embedded UI. */
export const DSH_PLUGIN_VERSION: string = import.meta.env.DSH_PACK_VERSION || publishedVersion;
export const DSH_RELEASE_URL = 'https://github.com/qianhaoq/dota2.ai/releases';
// Re-adding the exact spec upgrades existing profiles too. A range can resolve to an older pnpm-eligible version.
export const dshPackage = (version = DSH_PLUGIN_VERSION) => `${DSH_PACKAGE_NAME}@${version}`;
export const dshInstall = (version = DSH_PLUGIN_VERSION) => `dsh plugin --profile web add ${dshPackage(version)}`;
export const DSH_INSTALL = dshInstall();
/** Concrete DSH release verified by dsh-release.yml (must satisfy packages/dsh/package.json engines.dsh). */
export const DSH_HOST_VERSION = '0.4.0-rc.2';
export const DSH_TGZ_URL = `https://github.com/qianhaoq/dota2.ai/releases/download/dsh-v${DSH_PLUGIN_VERSION}/qianhaoq-dsh-dota2ai-${DSH_PLUGIN_VERSION}.tgz`;
/** From nothing to the dota2.ai page in DSH via CLI: the host and pnpm (DSH installs plugins with it), the plugin, the web UI. */
export const dshSetup = (version = DSH_PLUGIN_VERSION) => [
  `npm install -g pnpm @deepseek-ai/dsh@${DSH_HOST_VERSION}`,
  dshInstall(version),
  'dsh web',
];
export const DSH_SETUP = dshSetup();

/** One-sentence install command to paste directly into the DeepSeek Harness desktop client chat. */
export function dshDesktopPrompt(lang: Lang, version = DSH_PLUGIN_VERSION): string {
  const spec = dshPackage(version);
  if (lang === 'zh') {
    return `请在当前桌面端配置中安装或更新 Dota 2 复盘插件，指定版本为 ${spec}，完成后告诉我怎么从左侧栏打开 dota2.ai。`;
  }
  if (lang === 'ru') {
    return `Установи или обнови плагин разбора матчей Dota 2 до версии ${spec} в текущем профиле приложения и подскажи, как открыть dota2.ai на левой панели.`;
  }
  if (lang === 'es') {
    return `Instala o actualiza el plugin de análisis de Dota 2 a la versión ${spec} en mi perfil de escritorio activo y dime cómo abrir dota2.ai en la barra lateral izquierda (usa lang: 'es' en los análisis).`;
  }
  return `Install or update the Dota 2 replay coach in my active desktop profile using exactly ${spec}, then tell me how to open dota2.ai in the left sidebar.`;
}

/**
 * One line that connects each agent tool to the hosted MCP server. A command
 * is run in a terminal; `where` says where a line that is not a command goes.
 * Claude Code comes first: it is the line the other surfaces show by default.
 */
export interface AgentClient {
  id: string;
  label: Bi;
  line: string;
  where?: Bi;
  /** Optional second copyable snippet (e.g. local stdio JSON config for Claude Desktop). */
  extraSnippet?: { label: Bi; code: string };
  /** A link that does the same in one click (Cursor's install page). */
  install?: { href: string; label: Bi };
}

const CURSOR_CONFIG = 'eyJ1cmwiOiJodHRwczovL2RvdGEyLmFpL21jcCJ9'; // base64 of {"url":"https://dota2.ai/mcp"}
export const CURSOR_INSTALL = `https://cursor.com/en/install-mcp?name=dota2ai&config=${CURSOR_CONFIG}`;

const CLAUDE_DESKTOP_STDIO_JSON = JSON.stringify(
  {
    mcpServers: {
      dota2ai: {
        command: 'node',
        args: ['/abs/path/to/dota2.ai/packages/mcp/bin/dota2ai-mcp.js'],
      },
    },
  },
  null,
  2,
);

export const AGENT_CLIENTS: AgentClient[] = [
  { id: 'claude', label: { en: 'Claude Code', zh: 'Claude Code', ru: 'Claude Code', es: 'Claude Code' }, line: `claude mcp add --transport http dota2ai ${MCP_URL}` },
  {
    id: 'claude-desktop',
    label: { en: 'Claude Desktop', zh: 'Claude Desktop', ru: 'Claude Desktop', es: 'Claude Desktop' },
    line: MCP_URL,
    where: {
      en: 'In Claude Desktop, open Settings → Connectors → Add custom connector and paste this URL.',
      zh: '在 Claude Desktop 打开「设置 → Connectors → 添加自定义连接器」，填入上方地址。',
      ru: 'В Claude Desktop откройте Settings → Connectors → Add custom connector и вставьте этот адрес.',
      es: 'En Claude Desktop, abre Settings → Connectors → Add custom connector y pega esta URL.',
    },
    extraSnippet: {
      label: {
        en: 'Or run locally via stdio in claude_desktop_config.json (after cloning the repo):',
        zh: '或在 claude_desktop_config.json 里以本地 stdio 方式运行（需先 clone 仓库）：',
        ru: 'Или запустите локально через stdio в claude_desktop_config.json (после клонирования репозитория):',
        es: 'O ejecútalo localmente vía stdio en claude_desktop_config.json (tras clonar el repositorio):',
      },
      code: CLAUDE_DESKTOP_STDIO_JSON,
    },
  },
  { id: 'codex', label: { en: 'Codex', zh: 'Codex', ru: 'Codex', es: 'Codex' }, line: `codex mcp add dota2ai --url ${MCP_URL}` },
  { id: 'gemini', label: { en: 'Gemini CLI', zh: 'Gemini CLI', ru: 'Gemini CLI', es: 'Gemini CLI' }, line: `gemini mcp add --transport http dota2ai ${MCP_URL}` },
  { id: 'vscode', label: { en: 'VS Code', zh: 'VS Code', ru: 'VS Code', es: 'VS Code' }, line: `code --add-mcp '{"name":"dota2ai","type":"http","url":"${MCP_URL}"}'` },
  {
    id: 'cursor', label: { en: 'Cursor', zh: 'Cursor', ru: 'Cursor', es: 'Cursor' }, line: `{ "mcpServers": { "dota2ai": { "url": "${MCP_URL}" } } }`,
    where: { en: 'Goes in ~/.cursor/mcp.json.', zh: '写进 ~/.cursor/mcp.json。', ru: 'Добавьте в ~/.cursor/mcp.json.', es: 'Va en ~/.cursor/mcp.json.' },
    install: { href: CURSOR_INSTALL, label: { en: 'Or add it to Cursor in one click', zh: '或者一键添加到 Cursor', ru: 'Или добавить в Cursor в один клик', es: 'O añádelo a Cursor en un clic' } },
  },
  {
    id: 'other', label: { en: 'Any other', zh: '其他', ru: 'Другой', es: 'Cualquier otro' }, line: MCP_URL,
    where: { en: 'Any client that takes a remote MCP server (Streamable HTTP): give it this address.', zh: '任何支持远程 MCP（Streamable HTTP）的客户端：把这个地址填进去。', ru: 'Любой клиент с поддержкой удалённого MCP (Streamable HTTP): укажите этот адрес.', es: 'Cualquier cliente compatible con MCP remoto (Streamable HTTP): dale esta dirección.' },
  },
];

/** What to say once the agent is connected. */
export function agentAsk(lang: Lang): string {
  if (lang === 'zh') return '复盘我的 Dota 2 比赛 9100904020，我玩的是兽王。';
  if (lang === 'ru') return 'Разбери мой матч Dota 2 9100904020 — я играл на Beastmaster.';
  if (lang === 'es') return 'Analiza mi partida de Dota 2 9100904020 — jugué Beastmaster.';
  return 'Review my Dota 2 match 9100904020 — I played Beastmaster.';
}

export interface AccessSnippet {
  mode: AccessMode;
  label: Bi;
  /** Shell lines, copied together. Empty for the web mode. */
  lines: string[];
  note: Bi;
  links?: { href: string; label: string }[];
  /** The same connection for each agent tool; the first one's line is `lines`. */
  clients?: AgentClient[];
}

const CLI = 'node packages/cli/bin/dota2ai.js';

export function accessSnippets(matchId: string, hero = 'tidehunter', lang: Lang = 'en', dshVersion = DSH_PLUGIN_VERSION): AccessSnippet[] {
  const cliLang = lang === 'es' ? ' --lang es' : '';
  const askQuestion = lang === 'es' ? '¿Por qué perdimos la pelea del 25:00?' : 'Why did we lose the 25:00 fight?';
  const wikiLang = lang === 'es' ? '&lang=es' : '';
  return [
    {
      mode: 'dsh',
      label: { en: 'DeepSeek Harness', zh: 'DeepSeek Harness（推荐）', ru: 'DeepSeek Harness', es: 'DeepSeek Harness' },
      lines: dshSetup(dshVersion),
      note: {
        en: 'Recommended. Download the DeepSeek Harness desktop app at deepseek.com/harness/ and paste the one-sentence install message, or use the CLI commands above (Node 24.x ≥ 24.22.3 or Node ≥ 26.13.1). Runs the full dota2.ai page and coach tools on your own DeepSeek key — no queue, no daily limit, reviews kept on your machine.',
        zh: '推荐。前往 deepseek.com/harness/ 下载 DeepSeek Harness 桌面客户端，发一句话即可自动装好插件；也可用上方命令行安装（需 Node 24.x ≥ 24.22.3 或 Node ≥ 26.13.1）。用你自己的 DeepSeek Key 跑完整复盘页与教练工具：不排队、不限次，复盘保存在本地电脑。',
        ru: 'Рекомендуем. Скачайте десктопное приложение DeepSeek Harness на deepseek.com/harness/ и отправьте одну фразу для установки, либо используйте команды CLI выше (Node 24.x от 24.22.3 или Node от 26.13.1). Полная страница dota2.ai и инструменты тренера работают на вашем ключе DeepSeek — без очереди и лимита, разборы хранятся локально.',
        es: 'Recomendado. Descarga la app de escritorio DeepSeek Harness en deepseek.com/harness/ y pega el mensaje de instalación en una frase, o usa los comandos CLI de arriba (Node 24.x desde 24.22.3 o Node ≥ 26.13.1). Ejecuta la página completa de dota2.ai y las herramientas del entrenador (con lang: \'es\') con tu propia clave de DeepSeek: sin colas, sin límite diario y con los análisis guardados en tu equipo.',
      },
      links: [
        { href: DSH_DOWNLOAD_URL, label: 'deepseek.com/harness' },
        { href: DSH_RELEASE_URL, label: 'GitHub Releases' },
      ],
    },
    {
      mode: 'web',
      label: { en: 'Web', zh: '网页', ru: 'Веб', es: 'Web' },
      lines: [],
      note: {
        en: 'On the home page, paste a match ID or link. Use the friend code option to choose from recent games.',
        zh: '在首页输入比赛 ID 或比赛链接。选择好友码，可以从最近对局里挑选一场。',
        ru: 'На главной вставьте ID матча или ссылку. По коду друга можно выбрать матч из недавних игр.',
        es: 'Introduce el ID o el enlace de una partida en el inicio. Usa el código de amigo para elegir una de tus últimas partidas.',
      },
    },
    {
      mode: 'mcp',
      label: { en: 'Agent (MCP)', zh: 'Agent（MCP）', ru: 'Агент (MCP)', es: 'Agente (MCP)' },
      lines: [AGENT_CLIENTS[0].line],
      clients: AGENT_CLIENTS,
      note: {
        en: `Hosted, no install, no key. replay_review and replay_ask run on the match's parsed Valve replay within a daily limit; match_scoreboard, recent_matches, hero_matchup, wiki_lookup and mechanics_lookup answer at once.`,
        zh: `线上直连，不用安装，不要 Key。replay_review 与 replay_ask 基于录像跑完整复盘与追问（每天有名额上限）；match_scoreboard、recent_matches、hero_matchup、wiki_lookup 和 mechanics_lookup 即时返回。`,
        ru: `Работает онлайн, без установки и ключа. replay_review и replay_ask работают по реплею с дневным лимитом; match_scoreboard, recent_matches, hero_matchup, wiki_lookup и mechanics_lookup отвечают сразу.`,
        es: `Alojado en línea, sin instalación ni clave. replay_review y replay_ask analizan la repetición de Valve dentro de un límite diario (usa lang: 'es' para respuestas en español); match_scoreboard, recent_matches, hero_matchup, wiki_lookup y mechanics_lookup responden al instante.`,
      },
    },
    {
      mode: 'cli',
      label: { en: 'CLI', zh: 'CLI', ru: 'CLI', es: 'CLI' },
      lines: [
        'git clone https://github.com/qianhaoq/dota2.ai.git && cd dota2.ai && npm ci',
        `${CLI} scoreboard ${matchId} --hero ${hero}${cliLang}`,
        `${CLI} ask ${matchId} --hero ${hero}${cliLang} "${askQuestion}"`,
        `${CLI} matchup tidehunter ursa --rank legend${cliLang}`,
        `${CLI} wiki interact axe,bristleback --topics bkb,break${cliLang}`,
        `${CLI} trace${cliLang}`,
      ],
      note: {
        en: 'Not published on npm yet: run it from a checkout. Covers recent, scoreboard, ask, matchup, wiki, prepare, and trace — every command takes --json and --lang en|zh|ru|es.',
        zh: '还没有发布到 npm：clone 仓库后运行。包含 recent、scoreboard、ask、matchup、wiki、prepare 和 trace，所有命令都支持 --json 和 --lang en|zh|ru|es。',
        ru: 'Пока не опубликован в npm: запускайте из клона репозитория. Доступны recent, scoreboard, ask, matchup, wiki, prepare и trace — все команды поддерживают --json и --lang en|zh|ru|es.',
        es: 'Aún no está publicado en npm: ejecútalo desde un clon del repositorio. Incluye recent, scoreboard, ask, matchup, wiki, prepare y trace — todos los comandos aceptan --json y --lang en|zh|ru|es.',
      },
    },
    {
      mode: 'http',
      label: { en: 'HTTP', zh: 'HTTP', ru: 'HTTP', es: 'HTTP' },
      lines: [
        `curl https://dota2.ai/api/agent/${matchId}/scoreboard`,
        `curl 'https://dota2.ai/api/agent/${matchId}'`,
        `curl 'https://dota2.ai/api/agent/wiki?mode=interact&heroes=axe,bristleback&topics=bkb,break${wikiLang}'`,
      ],
      note: { en: 'JSON, no key. Rate-limited per caller.', zh: '返回 JSON，无需密钥；按调用方限流。', ru: 'JSON без API-ключа. Действуют лимиты запросов.', es: 'JSON, sin clave API. Límite de peticiones por cliente.' },
      links: [{ href: '/llms.txt', label: 'llms.txt' }],
    },
  ];
}

/** A prompt the user can paste into any agent. */
export function agentPrompt(lang: Lang): string {
  if (lang === 'zh') {
    return `帮我复盘一场 Dota 2 比赛：比赛 ID <比赛ID>，我玩的是 <英雄>。能用 MCP 就连 ${MCP_URL}（replay_review 看录像出完整复盘，返回 parsing/reviewing 时隔一会再调；记分板用 match_scoreboard）；否则按 https://dota2.ai/llms.txt 调用接口。只引用接口返回的数据，样本不足就直说。`;
  }
  if (lang === 'ru') {
    return `Разбери мой матч в Dota 2: ID матча <ID>, я играл на <герое>. Если доступен MCP, подключись к ${MCP_URL} (replay_review для полного разбора по реплею — вызывай повторно при parsing/reviewing; таблица матча — match_scoreboard); иначе используй API из https://dota2.ai/llms.txt. Опирайся только на данные API и прямо указывай, если выборка мала.`;
  }
  if (lang === 'es') {
    return `Analiza mi partida de Dota 2: ID de partida <ID>, jugué <héroe>. Si puedes usar MCP, conéctate a ${MCP_URL} (replay_review con lang: 'es' para el análisis completo desde la repetición — vuelve a llamarlo mientras devuelva parsing o reviewing; match_scoreboard para el marcador); de lo contrario, llama a la API descrita en https://dota2.ai/llms.txt. Cita solo lo que devuelva la API e indica cuándo la muestra es demasiado pequeña.`;
  }
  return `Review my Dota 2 match: match ID <match id>, I played <hero>. If you can use MCP, connect to ${MCP_URL} (replay_review for the full review from the replay — call it again while it says parsing or reviewing; match_scoreboard for the scoreboard); otherwise call the API described at https://dota2.ai/llms.txt. Quote only what it returns, and say when a sample is too small.`;
}
