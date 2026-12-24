import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { resolveVanityAccount } from './api';
import { extractVanityName, parseAccountInput } from './accountInput';
import { AGENT_CLIENTS, CURSOR_INSTALL, DSH_DOWNLOAD_URL, DSH_INSTALL, DSH_PACKAGE_NAME, MCP_TOOLS, MCP_URL, dshDesktopPrompt } from './accessSnippets';
import { HomeFeedback } from './HomeFeedback';
import { HeroCoachStage } from './HeroCoachStage';
import { PosterHomeLead, SamplePosters } from './PosterHome';
import { detectSmartInput } from './QuickJump';
import { Shell, useRememberedAccount } from './Shell';
import { CURRENT_PATCH } from './patch';
import type { Bi } from './types';
import { useLang } from './ui';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { MiniTacticalDemo } from '../studio/TacticalMapEngine';
import { MIDWAY } from '../../lib/agent/midway/event.js';
import { MidwayArt } from './MidwayArt';

const MyCockpit = lazy(() => import('./MyCockpit').then((m) => ({ default: m.MyCockpit })));

const EXAMPLE_MATCH = '9091400302';
const SAMPLE_REPLAY_MATCH = '9100904020';

const UI = {
  placeholder: { en: 'Match ID or OpenDota / Dotabuff / STRATZ link', zh: '比赛 ID，或 OpenDota / Dotabuff / STRATZ 链接', ru: 'ID матча или ссылка OpenDota / Dotabuff / STRATZ', es: 'ID de partida o enlace de OpenDota / Dotabuff / STRATZ' },
  review: { en: 'Review', zh: '开始复盘', ru: 'Разобрать', es: 'Analizar' },
  clearInput: { en: 'Clear input', zh: '清空输入', ru: 'Очистить поле', es: 'Borrar texto' },
  invalid: { en: 'That does not look like a match ID.', zh: '这看起来不是一个比赛 ID。', ru: 'Это не похоже на ID матча.', es: 'Eso no parece un ID de partida.' },
  tryExample: { en: 'Try an example', zh: '试试示例', ru: 'Попробовать пример', es: 'Prueba un ejemplo' },
  liveSample: { en: 'Sample review', zh: '查看真实复盘样本', ru: 'Пример разбора', es: 'Análisis de ejemplo' },
  detectedMatch: { en: 'Detected match #{id}', zh: '已识别为比赛 #{id}', ru: 'Распознан матч #{id}', es: 'Partida #{id} detectada' },
  detectedAccount: { en: 'Detected Steam account {id} — opens recent games', zh: '已识别为 Steam 账号 {id}，将打开最近比赛', ru: 'Распознан аккаунт Steam {id} — откроются недавние игры', es: 'Cuenta de Steam {id} detectada — abre partidas recientes' },
  accountPlaceholder: { en: 'Friend code, SteamID64 or profile link', zh: '好友码、SteamID64 或个人资料链接', ru: 'Код друга, SteamID64 или ссылка на профиль', es: 'Código de amigo, SteamID64 o enlace de perfil' },
  showRecent: { en: 'Show my games', zh: '列出我的比赛', ru: 'Показать матчи', es: 'Ver mis partidas' },
  accountInvalid: { en: 'That is not a friend code. In Dota 2 or Steam, open your profile: the friend code is the number under your name.', zh: '这不是好友码。在 Dota 2 或 Steam 里打开你的个人资料，名字下面那串数字就是好友码。', ru: 'Это не код друга. Откройте профиль в Dota 2 или Steam — число под ником и есть код друга.', es: 'Eso no es un código de amigo. Abre tu perfil en Dota 2 o Steam: el código de amigo es el número debajo de tu nombre.' },
  accountVanity: { en: 'Custom Steam URLs can’t be looked up. Paste your friend code or a steamcommunity.com/profiles/… link instead.', zh: '自定义的 Steam 链接没法查询。请改贴好友码，或 steamcommunity.com/profiles/… 形式的链接。', ru: 'Персональные ссылки Steam не поддерживаются. Вставьте код друга или ссылку вида steamcommunity.com/profiles/…', es: 'Los enlaces personalizados de Steam no se pueden buscar. Pega tu código de amigo o un enlace de steamcommunity.com/profiles/….' },
  resolvingVanity: { en: 'Looking up Steam URL…', zh: '正在解析 Steam 自定义链接…', ru: 'Поиск ссылки Steam…', es: 'Buscando enlace de Steam…' },
  loadingCockpit: { en: 'Loading your cockpit…', zh: '正在载入个人复盘工作台…', ru: 'Загружаем ваш кабинет…', es: 'Cargando tu panel…' },
  heroDevLabel: { en: 'Also in your AI & terminal:', zh: '也支持 AI 助手与命令行：', ru: 'Также в ИИ и терминале:', es: 'También en tu IA y terminal:' },
  heroDevMcp: { en: 'MCP Server', zh: 'MCP 服务', ru: 'MCP-сервер', es: 'Servidor MCP' },
  heroDevCli: { en: 'CLI', zh: 'CLI 命令行', ru: 'CLI', es: 'CLI' },
  heroDevDsh: { en: 'DeepSeek Harness', zh: 'DSH 桌面端', ru: 'DeepSeek Harness', es: 'DeepSeek Harness' },
  accessEyebrow: { en: 'AGENT · TERMINAL · DESKTOP', zh: 'AGENT · 命令行 · 桌面端', ru: 'АГЕНТ · ТЕРМИНАЛ · ДЕСКТОП', es: 'AGENTE · TERMINAL · ESCRITORIO' },
  accessTitle: { en: 'Use dota2.ai in MCP, CLI, or DeepSeek Harness', zh: '在 MCP、CLI 或 DeepSeek Harness 中直接调用', ru: 'Используйте dota2.ai через MCP, CLI или DeepSeek Harness', es: 'Usa dota2.ai desde MCP, CLI o DeepSeek Harness' },
  accessAllGuide: { en: 'All setup guides & BYOK →', zh: '查看完整接入指南与自有 Key →', ru: 'Все инструкции и BYOK →', es: 'Guías completas y BYOK →' },
  copy: { en: 'Copy', zh: '复制', ru: 'Копировать', es: 'Copiar' },
  copied: { en: 'Copied', zh: '已复制', ru: 'Скопировано', es: 'Copiado' },
  mcpBadge: { en: 'MCP · {n} tools', zh: 'MCP · {n} 个工具', ru: 'MCP · {n} инстр.', es: 'MCP · {n} herram.' },
  mcpTitle: { en: 'Hosted MCP Server', zh: '托管 MCP 服务', ru: 'Удалённый MCP-сервер', es: 'Servidor MCP alojado' },
  mcpDesc: {
    en: 'Connect Claude Code, Codex, Gemini CLI, Cursor, or VS Code straight to {url} — no local install.',
    zh: '一行命令接入 Claude Code、Codex、Gemini CLI、Cursor、VS Code（{url}），免本地部署。',
    ru: 'Подключите Claude Code, Codex, Gemini CLI, Cursor или VS Code к {url} одной строкой.',
    es: 'Conecta Claude Code, Codex, Gemini CLI, Cursor o VS Code a {url} en una línea.',
  },
  mcpCta: { en: 'All clients & stdio →', zh: '全部客户端与配置 →', ru: 'Все клиенты и stdio →', es: 'Todos los clientes y stdio →' },
  mcpCursor: { en: 'Add to Cursor ↗', zh: '一键装到 Cursor ↗', ru: 'Добавить в Cursor ↗', es: 'Instalar en Cursor ↗' },
  cliBadge: { en: 'CLI · <5 ms offline Wiki', zh: 'CLI · <5 ms 离线刀塔百科', ru: 'CLI · <5 мс офлайн-вики', es: 'CLI · Wiki offline <5 ms' },
  cliTitle: { en: 'Terminal CLI & HTTP API', zh: '命令行 CLI 与 HTTP API', ru: 'CLI и HTTP API', es: 'CLI de terminal y API HTTP' },
  cliDesc: {
    en: 'Scoreboards, follow-up Q&A, rank matchups, local .dem prep, and instant mechanics wiki with --json.',
    zh: '支持记分板、赛后追问、分段位对位、本地 .dem 解析与毫秒级离线刀塔百科，全命令支持 --json。',
    ru: 'Таблицы, вопросы по реплею, матчапы, локальный .dem и офлайн-вики с поддержкой --json.',
    es: 'Marcadores, preguntas del replay, matchups, .dem local y wiki offline instantánea con --json.',
  },
  cliCta: { en: 'All CLI commands & HTTP →', zh: '查看全部 CLI 命令与 API →', ru: 'Все команды CLI и API →', es: 'Comandos CLI y API →' },
  dshBadge: { en: 'Recommended · Desktop · Unlimited', zh: '官方推荐 · 桌面端 · 不限次', ru: 'Рекомендуем · Десктоп · Без лимита', es: 'Recomendado · Escritorio · Sin límite' },
  dshTitle: { en: 'DeepSeek Harness (DSH)', zh: 'DeepSeek Harness 桌面端（主推）', ru: 'DeepSeek Harness (Десктоп)', es: 'DeepSeek Harness (Escritorio)' },
  dshDesc: {
    en: 'Best way to use dota2.ai: run the full UI + 12 local tools directly on your own DSH models — zero queue, local .dem parsing, and persistent cross-match coach memory.',
    zh: '最推荐的使用方式：在 DeepSeek Harness 桌面端直连你的自有模型，完整界面 + 12 个本地工具、不排队不限次、本地 .dem 解析与跨场教练记忆。',
    ru: 'Лучший способ использовать dota2.ai: полный интерфейс и 12 локальных инструментов прямо на ваших моделях DSH без очередей и с локальной памятью.',
    es: 'La mejor forma de usar dota2.ai: interfaz completa + 12 herramientas locales con tus propios modelos en DSH, sin colas y con memoria local.',
  },
  dshCta: { en: '3-step DSH install guide →', zh: '3 步 DSH 安装指南 →', ru: 'Установка DSH в 3 шага →', es: 'Guía DSH en 3 pasos →' },
  dshHeroBadge: { en: 'Recommended Runtime', zh: '推荐运行方式', ru: 'Рекомендуемый запуск', es: 'Entorno recomendado' },
  dshHeroTitle: {
    en: 'Run dota2.ai inside DeepSeek Harness on your own model',
    zh: '推荐在 DeepSeek Harness 中使用 — 直连自有模型，不排队、不限次',
    ru: 'Запускайте dota2.ai в DeepSeek Harness на своей модели — без очередей',
    es: 'Usa dota2.ai en DeepSeek Harness con tu propio modelo — sin colas ni límites',
  },
  dshHeroDesc: {
    en: 'Paste one sentence in the DeepSeek Harness desktop app to install @qianhaoq/dsh-dota2ai, or connect your own model API key right in the top bar (DeepSeek / OpenRouter / SiliconFlow / GLM / Kimi / Qwen).',
    zh: '在 DeepSeek Harness 桌面端粘贴一句话即可装好完整教练插件（本机直连任意宿主模型 + 跨场记忆）；网页端也支持在右上角接入自己的模型 Key 或直接用免费 DeepSeek。',
    ru: 'Вставьте одну фразу в DeepSeek Harness для установки @qianhaoq/dsh-dota2ai, или подключите свой API-ключ в верхней панели (DeepSeek / OpenRouter / GLM / Kimi / Qwen).',
    es: 'Pega una frase en DeepSeek Harness para instalar @qianhaoq/dsh-dota2ai, o conecta tu propia clave API en la barra superior (DeepSeek / OpenRouter / GLM / Kimi / Qwen).',
  },
  dshHeroCopy: { en: 'Copy 1-sentence DSH prompt', zh: '复制一句话装到 DSH', ru: 'Скопировать команду DSH', es: 'Copiar comando DSH' },
  dshHeroDownload: { en: 'Download DSH ↗', zh: '下载 DeepSeek Harness ↗', ru: 'Скачать DSH ↗', es: 'Descargar DSH ↗' },
  hubTitle: { en: 'Explore Patch {v} meta & mechanics', zh: '查看 {v} 版本动态与技能机制', ru: 'Мета и механики патча {v}', es: 'Meta y mecánicas del parche {v}' },
  hubSub: {
    en: 'Ask the live Patch {v} advisor about win-rate movers, exact numeric diffs, and Dota 2 interactions.',
    zh: '前往 {v} 版本顾问查询英雄胜率变动、版本数值精确对比与 Dota 2 机制交互。',
    ru: 'Спросите советника по патчу {v} о росте винрейта, точных правках и механиках Dota 2.',
    es: 'Consulta al asesor del parche {v} sobre cambios de win rate, diffs exactos e interacciones.',
  },
  hubPatchCta: { en: 'Patch {v} Advisor →', zh: '{v} 版本顾问 →', ru: 'Советник патча {v} →', es: 'Asesor Parche {v} →' },
  codexBadge: { en: 'Community Codex', zh: '图鉴搭档推荐', ru: 'База сообщества', es: 'Enciclopedia aliada' },
  codexName: { en: 'Miluan Tujian (miluantujian.com)', zh: '迷乱奇境图鉴（miluantujian.com）', ru: 'Miluan Tujian (miluantujian.com)', es: 'Miluan Tujian (miluantujian.com)' },
  codexDesc: {
    en: 'Full hero, item, souvenir, augment & stage encyclopedia, build composer & player plaza — pair with our AI N5 Coach & .dem replay audits.',
    zh: '全量英雄/道具/纪念品/强化/关卡数据、构筑器与玩家构筑广场；配合本站 AI 教练与 .dem 录像复盘一起冲 N5。',
    ru: 'Полная база героев, предметов, сувениров, усилений и этапов, конструктор и площадь сборок — в паре с нашим ИИ-тренером N5 и разбором .dem.',
    es: 'Enciclopedia de héroes, objetos, recuerdos, mejoras y salas, compositor y plaza de builds — combínala con nuestro entrenador IA N5 y auditorías .dem.',
  },
  codexCta: { en: 'Visit Codex ↗', zh: '前往图鉴 ↗', ru: 'Открыть базу ↗', es: 'Abrir enciclopedia ↗' },
} satisfies Record<string, Bi>;

const HOME = {
  hint: { en: 'Match ID, link, or friend code', zh: '比赛 ID、链接或好友码', ru: 'ID матча, ссылка или код друга', es: 'ID de partida, enlace o código de amigo' },
  modeLabel: { en: 'What are you pasting?', zh: '你要输入什么？', ru: 'Что вы вставляете?', es: '¿Qué vas a pegar?' },
  modeMatch: { en: 'Match', zh: '比赛', ru: 'Матч', es: 'Partida' },
  modeAccount: { en: 'Friend code', zh: '好友码', ru: 'Код друга', es: 'Código de amigo' },
};

export const CoachHome: React.FC = () => {
  const { lang, L } = useLang();
  const runtime = useDota2AiRuntime();
  const inDsh = runtime.surface === 'dsh';
  const navigate = useNavigate();
  const location = useLocation();
  const [value, setValue] = useState('');
  const [error, setError] = useState<'invalid' | 'vanity' | 'account' | null>(null);
  const [resolvingVanity, setResolvingVanity] = useState(false);
  const [mode, setMode] = useState<'match' | 'account'>('match');
  const inputRef = useRef<HTMLInputElement>(null);
  const vanityAcRef = useRef<AbortController | null>(null);

  // Preserve backward-compatible links to `/#ways*` by forwarding to `/developers`.
  useEffect(() => {
    const WAYS_HASHES = new Set(['#ways', '#ways-dsh', '#ways-mcp', '#ways-cli', '#ways-http', '#ways-web']);
    if (!inDsh && WAYS_HASHES.has(location.hash)) {
      navigate(`/developers?lang=${lang}${location.hash}`, { replace: true });
    }
  }, [inDsh, location.hash, lang, navigate]);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyQuick = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1600);
    } catch {
      /* ignore clipboard refusal */
    }
  }, []);

  useEffect(() => () => {
    vanityAcRef.current?.abort();
    vanityAcRef.current = null;
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const detected = useMemo(() => {
    if (mode === 'match') return detectSmartInput(value);
    const r = parseAccountInput(value);
    return r.ok ? { kind: 'account' as const, id: r.accountId } : { kind: 'none' as const };
  }, [value, mode]);
  const known = useRememberedAccount();

  const tryVanity = async (raw: string) => {
    const vanity = extractVanityName(raw);
    if (!vanity) { setError('vanity'); return; }
    vanityAcRef.current?.abort();
    const ac = new AbortController();
    vanityAcRef.current = ac;
    setResolvingVanity(true);
    try {
      const id = await resolveVanityAccount(vanity, ac.signal);
      if (ac.signal.aborted) return;
      if (id) { navigate(`/p/${id}?lang=${lang}`); return; }
      setError('vanity');
    } finally {
      if (vanityAcRef.current === ac) vanityAcRef.current = null;
      if (!ac.signal.aborted) setResolvingVanity(false);
    }
  };

  const go = (raw: string) => {
    if (resolvingVanity) return;
    if (mode === 'account') {
      const a = parseAccountInput(raw);
      if (a.ok) { navigate(`/p/${a.accountId}?lang=${lang}`); return; }
      if (a.reason === 'vanity') { void tryVanity(raw); return; }
      setError('account');
      return;
    }
    const r = detectSmartInput(raw);
    if (r.kind === 'match') { navigate(`/r/${r.id}?lang=${lang}`); return; }
    if (r.kind === 'account') { navigate(`/p/${r.id}?lang=${lang}`); return; }
    if (r.kind === 'vanity') { void tryVanity(raw); return; }
    setError('invalid');
  };

  const focusInput = useCallback(() => {
    const target = inputRef.current ?? (document.querySelector('.ck-search input') as HTMLInputElement | null);
    target?.focus();
    target?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      e.preventDefault();
      focusInput();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusInput]);

  const state = detected.kind === 'match' || detected.kind === 'account' ? detected.kind : 'idle';
  const sampleLink = (
    <Link to={`/r/${SAMPLE_REPLAY_MATCH}?hero=beastmaster&lang=${lang}`} className="hm-sample-link">
      {L(UI.liveSample)} →
    </Link>
  );
  const sampleInRow = inDsh;

  const entry = (
    <>
      <div className="hm-mode" role="radiogroup" aria-label={L(HOME.modeLabel)}>
        {(['match', 'account'] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            className={mode === m ? 'is-on' : ''}
            onClick={() => { setMode(m); setError(null); inputRef.current?.focus(); }}
          >
            {L(m === 'match' ? HOME.modeMatch : HOME.modeAccount)}
          </button>
        ))}
      </div>
      <form className="cx-search hm-ford" onSubmit={(e) => { e.preventDefault(); go(value); }}>
        <span className="hm-ford-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </span>
        <input
          ref={inputRef}
          aria-label={L(mode === 'match' ? UI.placeholder : UI.accountPlaceholder)}
          placeholder={L(mode === 'match' ? UI.placeholder : UI.accountPlaceholder)}
          value={value}
          inputMode="text"
          onChange={(e) => { setValue(e.target.value); setError(null); }}
        />
        {value.length > 0 && (
          <button
            type="button"
            className="cx-input-clear"
            aria-label={L(UI.clearInput)}
            onClick={() => { setValue(''); setError(null); inputRef.current?.focus(); }}
          >
            ✕
          </button>
        )}
        <button type="submit" className="hm-submit" disabled={resolvingVanity}>
          {resolvingVanity ? L(UI.resolvingVanity) : detected.kind === 'account' ? L(UI.showRecent) : L(UI.review)}
        </button>
      </form>
      <div className="hm-status-row">
        <p className="hm-status" aria-live="polite">
          {mode === 'match' && detected.kind === 'match' && value.trim() !== detected.id
            ? <span className="cx-detect-pill is-match">{L(UI.detectedMatch).replace('{id}', detected.id)}</span>
            : detected.kind === 'account'
              ? <span className="cx-detect-pill is-account">{L(UI.detectedAccount).replace('{id}', detected.id)}</span>
              : mode === 'account' ? <span className="hm-hint">{L(UI.accountPlaceholder)}</span>
              : (
                <span className="hm-hint">
                  {L(HOME.hint)} · {L(UI.tryExample)}:{' '}
                  <button type="button" className="hm-example" onClick={() => go(EXAMPLE_MATCH)}>{EXAMPLE_MATCH}</button>
                </span>
              )}
        </p>
        {sampleInRow && sampleLink}
      </div>
      {error && <p className="cx-err" role="alert">{L(error === 'vanity' ? UI.accountVanity : error === 'account' ? UI.accountInvalid : UI.invalid)}</p>}
    </>
  );

  const heroDevBar = !inDsh ? (
    <nav className="st-hero-dev-bar" aria-label={L(UI.heroDevLabel)}>
      <span className="st-hero-dev-label">{L(UI.heroDevLabel)}</span>
      <Link to={`/developers?lang=${lang}#ways-mcp`} className="st-hero-dev-pill is-mcp">
        <span className="st-hero-dev-sig" aria-hidden="true">&gt;_</span>
        <span>{L(UI.heroDevMcp)}</span>
        <code>/mcp</code>
      </Link>
      <Link to={`/developers?lang=${lang}#ways-cli`} className="st-hero-dev-pill is-cli">
        <span>{L(UI.heroDevCli)}</span>
        <code>packages/cli</code>
      </Link>
      <Link to={`/developers?lang=${lang}#ways-dsh`} className="st-hero-dev-pill is-dsh">
        <span>{L(UI.heroDevDsh)}</span>
      </Link>
      <Link to={`/patch?lang=${lang}`} className="st-hero-dev-pill is-patch">
        <span>{L(UI.hubPatchCta).replace('{v}', CURRENT_PATCH.version)}</span>
      </Link>
    </nav>
  ) : null;

  const mcpCmd = AGENT_CLIENTS[0].line;
  const cliCmd = `node packages/cli/bin/dota2ai.js scoreboard ${EXAMPLE_MATCH} --hero tidehunter${lang === 'en' ? '' : ` --lang ${lang}`}`;
  const dshCmd = DSH_INSTALL;
  const dshPrompt = dshDesktopPrompt(lang);

  const dshRecommendStrip = !inDsh ? (
    <section className="hp-dsh-rec" aria-label={L(UI.dshHeroTitle)}>
      <div className="hp-dsh-rec-copy">
        <span className="hp-dsh-rec-badge">{L(UI.dshHeroBadge)} · DeepSeek Harness</span>
        <strong>{L(UI.dshHeroTitle)}</strong>
        <p>{L(UI.dshHeroDesc)}</p>
      </div>
      <div className="hp-dsh-rec-actions">
        <button
          type="button"
          className="hp-dsh-rec-primary"
          onClick={() => void copyQuick('dsh-hero', dshPrompt)}
        >
          {copiedId === 'dsh-hero' ? L(UI.copied) : L(UI.dshHeroCopy)}
        </button>
        <a href={DSH_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className="hp-dsh-rec-btn">
          {L(UI.dshHeroDownload)}
        </a>
        <Link to={`/developers?lang=${lang}#ways-dsh`} className="hp-dsh-rec-link">
          {L(UI.dshCta)}
        </Link>
      </div>
    </section>
  ) : null;

  const agentAccessSection = !inDsh ? (
    <section className="st-agent-access" id="agent-access" aria-labelledby="st-agent-access-title">
      <div className="st-agent-access-head">
        <div>
          <span className="st-agent-eyebrow">{L(UI.accessEyebrow)}</span>
          <h2 id="st-agent-access-title" className="st-agent-title">{L(UI.accessTitle)}</h2>
        </div>
        <Link to={`/developers?lang=${lang}`} className="st-agent-all-link">
          {L(UI.accessAllGuide)}
        </Link>
      </div>
      <div className="st-agent-grid">
        <div className="st-agent-card is-dsh">
          <div className="st-agent-card-top">
            <span className="st-agent-badge is-dsh">{L(UI.dshBadge)}</span>
            <code className="st-agent-endpoint">{DSH_PACKAGE_NAME}</code>
          </div>
          <h3>{L(UI.dshTitle)}</h3>
          <p>{L(UI.dshDesc)}</p>
          <div className="st-agent-cmd">
            <pre tabIndex={0}><code>{dshCmd}</code></pre>
            <button
              type="button"
              className="st-agent-copy"
              aria-label={`${L(UI.copy)} DSH`}
              onClick={() => void copyQuick('dsh', dshCmd)}
            >
              {copiedId === 'dsh' ? L(UI.copied) : L(UI.copy)}
            </button>
          </div>
          <div className="st-agent-card-foot">
            <Link to={`/developers?lang=${lang}#ways-dsh`} className="st-agent-link">{L(UI.dshCta)}</Link>
            <a href={DSH_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer" className="st-agent-link is-muted">
              {L(UI.dshHeroDownload)}
            </a>
          </div>
        </div>

        <div className="st-agent-card is-mcp">
          <div className="st-agent-card-top">
            <span className="st-agent-badge is-mcp">{L(UI.mcpBadge).replace('{n}', String(MCP_TOOLS.length))}</span>
            <code className="st-agent-endpoint">{MCP_URL}</code>
          </div>
          <h3>{L(UI.mcpTitle)}</h3>
          <p>{L(UI.mcpDesc).replace('{url}', MCP_URL)}</p>
          <div className="st-agent-cmd">
            <pre tabIndex={0}><code>{mcpCmd}</code></pre>
            <button
              type="button"
              className="st-agent-copy"
              aria-label={`${L(UI.copy)} MCP`}
              onClick={() => void copyQuick('mcp', mcpCmd)}
            >
              {copiedId === 'mcp' ? L(UI.copied) : L(UI.copy)}
            </button>
          </div>
          <div className="st-agent-card-foot">
            <Link to={`/developers?lang=${lang}#ways-mcp`} className="st-agent-link">{L(UI.mcpCta)}</Link>
            <a href={CURSOR_INSTALL} target="_blank" rel="noopener noreferrer" className="st-agent-link is-muted">{L(UI.mcpCursor)}</a>
          </div>
        </div>

        <div className="st-agent-card is-cli">
          <div className="st-agent-card-top">
            <span className="st-agent-badge is-cli">{L(UI.cliBadge)}</span>
            <code className="st-agent-endpoint">packages/cli</code>
          </div>
          <h3>{L(UI.cliTitle)}</h3>
          <p>{L(UI.cliDesc)}</p>
          <div className="st-agent-cmd">
            <pre tabIndex={0}><code>{cliCmd}</code></pre>
            <button
              type="button"
              className="st-agent-copy"
              aria-label={`${L(UI.copy)} CLI`}
              onClick={() => void copyQuick('cli', cliCmd)}
            >
              {copiedId === 'cli' ? L(UI.copied) : L(UI.copy)}
            </button>
          </div>
          <div className="st-agent-card-foot">
            <Link to={`/developers?lang=${lang}#ways-cli`} className="st-agent-link">{L(UI.cliCta)}</Link>
            <a href="/llms.txt" className="st-agent-link is-muted">llms.txt</a>
          </div>
        </div>
      </div>
    </section>
  ) : (
    <section className="st-home-hub" aria-label={L(UI.hubTitle).replace('{v}', CURRENT_PATCH.version)}>
      <div className="st-home-hub-copy">
        <strong>{L(UI.hubTitle).replace('{v}', CURRENT_PATCH.version)}</strong>
        <span>{L(UI.hubSub).replace('{v}', CURRENT_PATCH.version)}</span>
      </div>
      <div className="st-home-hub-links">
        <Link to={`/patch?lang=${lang}`} className="st-home-hub-link">
          {L(UI.hubPatchCta).replace('{v}', CURRENT_PATCH.version)}
        </Link>
      </div>
    </section>
  );

  return (
    <Shell isHome wide>
      <Link to={`/pve?lang=${lang}`} className="hp-midway">
        <MidwayArt />
        <div>
          <span className="hp-midway-rank">PVE · N5</span>
          <strong>{L(MIDWAY.title)} · {L(MIDWAY.difficulty)}</strong>
          <span className="hp-midway-detail">{L(MIDWAY.teaser)}</span>
        </div>
        <span className="hp-midway-go"><span>{L(MIDWAY.enter)}</span><span aria-hidden="true">→</span></span>
      </Link>
      <div className="hp-midway-codex" role="region" aria-label={L(UI.codexName)}>
        <div className="hp-midway-codex-copy">
          <span className="hp-midway-codex-badge">{L(UI.codexBadge)}</span>
          <strong>{L(UI.codexName)}</strong>
          <span className="hp-midway-codex-desc">{L(UI.codexDesc)}</span>
        </div>
        <a
          href={lang === 'zh' ? 'https://miluantujian.com/#home' : 'https://miluantujian.com/en/'}
          target="_blank"
          rel="noopener noreferrer"
          className="hp-midway-codex-cta"
        >
          {L(UI.codexCta)}
        </a>
      </div>
      {known ? (
        <>
          <Suspense fallback={<p className="cx-muted" role="status">{L(UI.loadingCockpit)}</p>}>
            <MyCockpit key={known} accountId={known} />
          </Suspense>
          {dshRecommendStrip}
          {agentAccessSection}
        </>
      ) : (
        <div className="hp-first">
          <section className="hp-top" data-state={state}>
            <PosterHomeLead />
            {entry}
          </section>
          <HeroCoachStage lang={lang} surface="pvp" mood="fired_up" compact collapsibleSwitcher={false} />
          {dshRecommendStrip}
          {heroDevBar}
          {!inDsh && <MiniTacticalDemo lang={lang} />}
          {agentAccessSection}
          {!inDsh && <SamplePosters fallback={sampleLink} />}
        </div>
      )}

      {!inDsh && <HomeFeedback />}
    </Shell>
  );
};
