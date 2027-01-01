import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { moveSelection } from './selectionKeys';
import { useLang } from './ui';
import { accessSnippets, agentAsk, agentPrompt, dshDesktopPrompt, dshInstall, DSH_DOWNLOAD_URL, DSH_RELEASE_URL, GROK_BOT_URL, type AccessMode } from './accessSnippets';
import { useDshVersion } from './useDshVersion';

const T = {
  waysTitle: { en: 'Use it anywhere', zh: '选择接入方式', ru: 'Используйте где угодно', es: 'Úsalo donde quieras' },
  waysSub: {
    en: 'Free web reviews have a daily limit. Choose a client to see its setup steps.',
    zh: '网页免费复盘有每日限额。选一个常用工具，查看安装步骤。',
    ru: 'На сайте есть дневной лимит бесплатных разборов. Выберите инструмент для настройки.',
    es: 'Los análisis gratuitos en la web tienen un límite diario. Elige una herramienta para configurarla.',
  },
  grokInline: { en: 'Open Grok Bot', zh: '打开 Grok Bot', ru: 'Открыть Grok Bot', es: 'Abrir Grok Bot' },
  openWeb: { en: 'Review a game on the web', zh: '前往首页复盘', ru: 'Разобрать матч на сайте', es: 'Analizar una partida en la web' },
  copyFailed: { en: 'Select the text and copy it manually.', zh: '请选中文字手动复制。', ru: 'Выделите текст и скопируйте его вручную.', es: 'Selecciona el texto y cópialo manualmente.' },
  copy: { en: 'Copy', zh: '复制', ru: 'Копировать', es: 'Copiar' },
  copied: { en: 'Copied', zh: '已复制', ru: 'Скопировано', es: 'Copiado' },
  promptTitle: { en: 'Or send this to any AI agent', zh: '或者，把这段话发给任意 AI Agent', ru: 'Или отправьте это любому ИИ-агенту', es: 'O envía esto a cualquier agente de IA' },
  clients: { en: 'Your agent', zh: '你用的 Agent', ru: 'Ваш агент', es: 'Tu agente' },
  oneLine: { en: 'One line connects it:', zh: '一行接入：', ru: 'Подключение одной строкой:', es: 'Una línea lo conecta:' },
  thenSay: { en: 'Then just say:', zh: '然后说一句：', ru: 'Затем просто напишите:', es: 'Luego solo di:' },
  dshPitch: {
    en: 'Recommended desktop app — run the full dota2.ai coach on your own DeepSeek key with no terminal, no queue, and no daily limit. Reviews stay private on your computer.',
    zh: '推荐桌面端方案——用你自己的 DeepSeek Key 跑完整 dota2.ai 教练，免敲命令行、不排队、不限次，复盘与追问只保存在你本地电脑上。',
    ru: 'Рекомендуемое десктопное приложение — полный тренер dota2.ai на вашем ключе DeepSeek без терминала, очереди и дневного лимита. Разборы хранятся локально.',
    es: 'App de escritorio recomendada: ejecuta el entrenador completo de dota2.ai con tu propia clave de DeepSeek sin terminal, sin colas y sin límite diario. Los análisis quedan en privado en tu equipo.',
  },
  dshStep1Title: { en: 'Download & open DeepSeek Harness', zh: '下载并打开 DeepSeek Harness 桌面客户端', ru: 'Скачайте и откройте DeepSeek Harness', es: 'Descarga y abre DeepSeek Harness' },
  dshStep1Body: {
    en: 'Install the official desktop app (macOS / Windows — no Node.js or terminal setup). Open it and sign in or enter your DeepSeek API Key.',
    zh: '前往官网下载安装包（支持 macOS / Windows，像普通软件一样安装，无需配置 Node.js）。打开后登录或填入你的 DeepSeek API Key。',
    ru: 'Установите официальное десктопное приложение (macOS / Windows — Node.js не требуется). Откройте его и введите свой DeepSeek API Key.',
    es: 'Instala la app de escritorio oficial (macOS / Windows — sin Node.js ni configuración en terminal). Ábrela e inicia sesión o introduce tu clave API de DeepSeek.',
  },
  dshStep1Btn: { en: 'Download DeepSeek Harness', zh: '前往官网下载 DeepSeek Harness', ru: 'Скачать DeepSeek Harness', es: 'Descargar DeepSeek Harness' },
  dshStep2Title: { en: 'Send this one install message in DeepSeek Harness', zh: '复制下面这句话，直接发给客户端聊天框', ru: 'Отправьте эту фразу в чат DeepSeek Harness', es: 'Envía este mensaje de instalación en DeepSeek Harness' },
  dshStep2Body: {
    en: 'Send this message to install the plugin or update an existing copy.',
    zh: '首次安装和更新插件都可以用这条指令。',
    ru: 'Отправьте это сообщение, чтобы установить или обновить плагин.',
    es: 'Envía este mensaje para instalar o actualizar el plugin.',
  },
  dshCopyPrompt: { en: 'install message', zh: '安装指令', ru: 'команду установки', es: 'mensaje de instalación' },
  dshStep3Title: { en: 'Open dota2.ai in the sidebar & start reviewing', zh: '在左侧栏打开 dota2.ai，开始复盘', ru: 'Откройте dota2.ai в боковой панели', es: 'Abre dota2.ai en la barra lateral y empieza a analizar' },
  dshStep3Body: {
    en: 'Reload if prompted, then click dota2.ai in the left sidebar for the full match review page (scoreboard, minimap replay, evidence cards, coach chat) — or just ask in chat:',
    zh: '按提示刷新或重启后，点左侧栏的 dota2.ai 就能进入完整复盘页（记分板、小地图走位回放、录像证据卡、追问教练），也可以直接在聊天框说：',
    ru: 'При необходимости перезагрузите окно и нажмите dota2.ai в левой панели для полной страницы разбора — или просто напишите в чат:',
    es: 'Recarga si te lo pide y haz clic en dota2.ai en la barra lateral izquierda para abrir la página completa de análisis (marcador, repetición en minimapa, tarjetas de pruebas, chat con el entrenador) — o pregunta directo en el chat:',
  },
  dshCliToggle: { en: 'Install or update from the terminal (Linux / dsh web)', zh: '命令行安装与更新（Linux / dsh web）', ru: 'Установка и обновление в терминале (Linux / dsh web)', es: 'Instalar o actualizar desde la terminal (Linux / dsh web)' },
  dshCliNote: {
    en: 'Setup needs Node 24.x ≥ 24.22.3 or Node ≥ 26.13.1. After dsh web starts, enter your DeepSeek key in DSH and open dota2.ai in the sidebar.',
    zh: '首次安装需要 Node 24.x ≥ 24.22.3 或 Node ≥ 26.13.1。启动 dsh web 后在 DSH 中填入 DeepSeek Key，再从左侧栏打开 dota2.ai。',
    ru: 'Нужен Node 24.x от 24.22.3 или Node от 26.13.1. После запуска dsh web введите ключ DeepSeek в DSH и откройте dota2.ai в боковой панели.',
    es: 'Se requiere Node 24.x desde 24.22.3 o Node ≥ 26.13.1. Tras iniciar dsh web, introduce tu clave de DeepSeek en DSH y abre dota2.ai en la barra lateral.',
  },
  dshUpdate: { en: 'Update only the plugin', zh: '只更新插件', ru: 'Обновить только плагин', es: 'Actualizar solo el plugin' },
  dshUpdateCopy: { en: 'plugin update command', zh: '插件更新命令', ru: 'команду обновления плагина', es: 'comando de actualización del plugin' },
  dshCliCopy: { en: 'DSH CLI commands', zh: 'DSH 命令行安装', ru: 'команды DSH CLI', es: 'comandos DSH CLI' },
  dshReleases: { en: 'GitHub Releases', zh: 'GitHub Releases', ru: 'GitHub Releases', es: 'GitHub Releases' },
  localConfigCopy: { en: 'local stdio config', zh: '本地 stdio 配置', ru: 'локальную stdio-конфигурацию', es: 'configuración local stdio' },
};

/** Copy text to the clipboard; resolves false when the browser refuses. */
async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export const CopyButton: React.FC<{ text: string; label: string }> = ({ text, label }) => {
  const { L } = useLang();
  const [status, setStatus] = useState<'done' | 'failed' | null>(null);
  const request = useRef(0);
  useEffect(() => {
    setStatus(null);
    return () => { request.current++; };
  }, [text]);
  useEffect(() => {
    if (status !== 'done') return;
    const timer = setTimeout(() => setStatus(null), 1600);
    return () => clearTimeout(timer);
  }, [status]);
  async function copy() {
    const id = ++request.current;
    setStatus(null);
    const success = await copyText(text);
    if (request.current === id) setStatus(success ? 'done' : 'failed');
  }
  return (
    <>
      <button type="button" className="hm-copy" aria-label={`${L(T.copy)} ${label}`} onClick={copy}>
        <span role="status">{status === 'done' ? L(T.copied) : L(T.copy)}</span>
      </button>
      {status === 'failed' && <p className="hm-copy-failed" role="alert">{L(T.copyFailed)}</p>}
    </>
  );
};

/** Web / DSH plugin / Agent (MCP) / CLI / HTTP, each with commands that work as written, plus a prompt for any agent. */
export const AccessModes: React.FC<{ matchId: string; onWeb: () => void }> = ({ matchId, onWeb }) => {
  const { lang, L } = useLang();
  const { hash, search } = useLocation();
  const navigate = useNavigate();
  const internalHash = useRef('');
  const version = useDshVersion();
  const modes = accessSnippets(matchId, undefined, lang, version);
  const sectionRef = useRef<HTMLElement>(null);
  // DSH first by default; `#ways`, `#ways-dsh`, `#ways-mcp`, `#ways-cli`, `#ways-http`, `#ways-web` select the matching tab.
  const [mode, setMode] = useState<AccessMode>('dsh');
  useEffect(() => {
    const HASH_MODE: Record<string, AccessMode> = {
      '#ways-dsh': 'dsh',
      '#ways-mcp': 'mcp',
      '#ways-cli': 'cli',
      '#ways-http': 'http',
      '#ways-web': 'web',
    };
    const applyHash = (h: string) => {
      if (h === '#ways') setMode('dsh');
      if (h in HASH_MODE) setMode(HASH_MODE[h]);
      const selectedHere = h === internalHash.current;
      internalHash.current = '';
      if (selectedHere) return;
      if (h === '#ways' || h in HASH_MODE) {
        const target = h === '#ways-dsh' ? sectionRef.current?.querySelector('#ways-dsh') ?? sectionRef.current : sectionRef.current;
        target?.scrollIntoView?.({ block: 'start' });
      }
    };
    applyHash(hash || window.location.hash);
    const onHashChange = () => applyHash(window.location.hash);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [hash]);
  const choose = (next: AccessMode) => {
    setMode(next);
    const anchor = '#ways-' + next;
    if (hash === anchor) return;
    internalHash.current = anchor;
    navigate({ search, hash: anchor }, { replace: true });
  };
  const cur = modes.find((m) => m.mode === mode)!;
  const [clientId, setClientId] = useState(cur.clients?.[0]?.id ?? '');
  const client = cur.clients?.find((c) => c.id === clientId) ?? cur.clients?.[0] ?? null;
  const lines = client ? [client.line] : cur.lines;
  const prompt = agentPrompt(lang);
  return (
    <section ref={sectionRef} className="hm-ways" id="ways" aria-labelledby="hm-ways-title">
      <span id="ways-dsh" className="hm-anchor" aria-hidden="true" />
      <div className="hm-ways-head">
        <h2 id="hm-ways-title">{L(T.waysTitle)}</h2>
        <p className="hm-ways-sub">
          {L(T.waysSub)}{' '}
          <a href={GROK_BOT_URL} target="_blank" rel="noopener noreferrer">{L(T.grokInline)} ↗</a>
        </p>
      </div>
      <div className="hm-ways-tabs" role="tablist" aria-label={L(T.waysTitle)} onKeyDown={e => moveSelection(e, modes, m => choose(m.mode))}>
        {modes.map((m) => (
          <button key={m.mode} type="button" id={'ways-tab-' + m.mode} role="tab" aria-controls="ways-panel"
            aria-selected={mode === m.mode} tabIndex={mode === m.mode ? 0 : -1}
            className={mode === m.mode ? 'is-on' : ''} onClick={() => choose(m.mode)}>
            {L(m.label)}
          </button>
        ))}
      </div>
      <div className="hm-ways-panel" role="tabpanel" id="ways-panel" aria-labelledby={'ways-tab-' + mode} tabIndex={0}>
        {mode === 'dsh' ? (
          <div className="hm-dsh-guide">
            <p className="hm-dsh-pitch">{L(T.dshPitch)}</p>
            <ol className="hm-dsh-steps">
              <li>
                <span className="hm-dsh-num" aria-hidden="true">1</span>
                <div className="hm-dsh-step-body">
                  <strong>{L(T.dshStep1Title)}</strong>
                  <p>{L(T.dshStep1Body)}</p>
                  <a href={DSH_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className="hm-dsh-btn">
                    {L(T.dshStep1Btn)} · deepseek.com/harness ↗
                  </a>
                </div>
              </li>
              <li>
                <span className="hm-dsh-num" aria-hidden="true">2</span>
                <div className="hm-dsh-step-body">
                  <strong>{L(T.dshStep2Title)}</strong>
                  <p>{L(T.dshStep2Body)}</p>
                  <div className="hm-code">
                    <pre tabIndex={0}><code>{dshDesktopPrompt(lang, version)}</code></pre>
                    <CopyButton text={dshDesktopPrompt(lang, version)} label={L(T.dshCopyPrompt)} />
                  </div>
                </div>
              </li>
              <li>
                <span className="hm-dsh-num" aria-hidden="true">3</span>
                <div className="hm-dsh-step-body">
                  <strong>{L(T.dshStep3Title)}</strong>
                  <p>{L(T.dshStep3Body)}</p>
                  <p className="hm-say"><q>{agentAsk(lang)}</q></p>
                </div>
              </li>
            </ol>
            <details className="hm-dsh-cli">
              <summary>{L(T.dshCliToggle)}</summary>
              <div className="hm-code">
                <pre tabIndex={0}><code>{lines.join('\n')}</code></pre>
                <CopyButton text={lines.join('\n')} label={L(T.dshCliCopy)} />
              </div>
              <p className="hm-ways-note">
                {L(T.dshCliNote)}{' '}
                <a href={DSH_RELEASE_URL} target="_blank" rel="noopener noreferrer">{L(T.dshReleases)} ↗</a>
              </p>
              <strong className="hm-dsh-update">{L(T.dshUpdate)}</strong>
              <div className="hm-code">
                <pre tabIndex={0}><code>{dshInstall(version)}</code></pre>
                <CopyButton text={dshInstall(version)} label={L(T.dshUpdateCopy)} />
              </div>
            </details>
          </div>
        ) : (
          <>
            {cur.clients && (
              <div className="hm-clients-wrap">
                <span className="hm-clients-lead">{L(T.oneLine)}</span>
                <div className="hm-clients" role="group" aria-label={L(T.clients)}>
                  {cur.clients.map((c) => (
                    <button key={c.id} type="button" aria-pressed={client?.id === c.id} className={client?.id === c.id ? 'is-on' : ''} onClick={() => setClientId(c.id)}>
                      {L(c.label)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {lines.length > 0 && (
              <div className="hm-code">
                <pre tabIndex={0}><code>{lines.join('\n')}</code></pre>
                <CopyButton text={lines.join('\n')} label={client ? L(client.label) : L(cur.label)} />
              </div>
            )}
            {client && (client.where || client.install) && (
              <p className="hm-ways-note hm-client-where">
                {client.where && L(client.where)}
                {client.install && <a href={client.install.href} target="_blank" rel="noopener noreferrer">{L(client.install.label)}</a>}
              </p>
            )}
            {client?.extraSnippet && (
              <div className="hm-code-alt">
                <p className="hm-code-alt-label">{L(client.extraSnippet.label)}</p>
                <div className="hm-code">
                  <pre tabIndex={0}><code>{client.extraSnippet.code}</code></pre>
                  <CopyButton text={client.extraSnippet.code} label={L(T.localConfigCopy)} />
                </div>
              </div>
            )}
            {client && <p className="hm-say"><span>{L(T.thenSay)}</span> <q>{agentAsk(lang)}</q></p>}
            <p className="hm-ways-note">{L(cur.note)}{cur.links && <> {cur.links.map((l) => <a key={l.href} href={l.href}>{l.label}</a>)}</>}</p>
            {mode === 'web' && <button type="button" className="hm-dsh-btn" onClick={onWeb}>{L(T.openWeb)} →</button>}
          </>
        )}
      </div>
      <div className="hm-prompt">
        <h3>{L(T.promptTitle)}</h3>
        <div className="hm-code">
          <pre tabIndex={0}><code>{prompt}</code></pre>
          <CopyButton text={prompt} label={L(T.promptTitle)} />
        </div>
      </div>
    </section>
  );
};
