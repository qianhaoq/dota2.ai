import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { GameLookup } from './GameLookup';
import { ArrowUpRight, CirclePlay, Copy, Check } from './Icons';
import { AGENT_CLIENTS, CURSOR_INSTALL, dshInstall, MCP_TOOLS } from './accessSnippets';
import { useDshVersion } from './useDshVersion';
import { ReturnToReview } from './ReturnToReview';
import { PosterHomeLead, SamplePosters } from './PosterHome';
import { Shell, useRememberedAccount } from './Shell';
import type { Bi } from './types';
import { useLang } from './ui';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { InkGallery } from '../studio/InkPortrait';
import { FeaturedMatch, HomeAccess } from './InkHome';
import './inkEntry.css';
import { MiniTacticalDemo } from '../studio/TacticalMapEngine';
import { MIDWAY } from '../../lib/agent/midway/event.js';
import { MidwayArt } from './MidwayArt';

const MyCockpit = lazy(() => import('./MyCockpit').then((m) => ({ default: m.MyCockpit })));

const EXAMPLE_MATCH = '9091400302';
const SAMPLE_REPLAY_MATCH = '9100904020';

const UI = {
  study: { en: 'Why did PA jump Sky first?', zh: '幻刺为什么先跳天怒？', ru: 'Почему Фантомка прыгнула в Ская?', es: '¿Por qué saltó PA sobre Sky?' },
  studyFilm: { en: 'Both cameras', zh: '双方实机', ru: 'Обе камеры', es: 'Ambas cámaras' },
  liveSample: { en: 'Sample review', zh: '查看真实复盘样本', ru: 'Пример разбора', es: 'Análisis de ejemplo' },
  loadingCockpit: { en: 'Loading games…', zh: '正在读取比赛…', ru: 'Загружаем ваш кабинет…', es: 'Cargando tu panel…' },
  tools: { en: 'Connect', zh: '工具接入', ru: 'Подключение', es: 'Conectar' },
  codexName: { en: 'Midway codex', zh: '迷乱奇境图鉴', ru: 'База Балагана', es: 'Códice del Circo' },
  copyFailed: { en: 'Select and copy the command', zh: '请选中命令复制', ru: 'Выделите и скопируйте команду', es: 'Selecciona y copia el comando' },
  copy: { en: 'Copy', zh: '复制', ru: 'Копировать', es: 'Copiar' },
  copied: { en: 'Copied', zh: '已复制', ru: 'Скопировано', es: 'Copiado' },
  mcpBadge: { en: 'MCP · {n} tools', zh: 'MCP · {n} 个工具', ru: 'MCP · {n} инстр.', es: 'MCP · {n} herram.' },
  mcpCursor: { en: 'Add to Cursor ↗', zh: '一键装到 Cursor ↗', ru: 'Добавить в Cursor ↗', es: 'Instalar en Cursor ↗' },
} satisfies Record<string, Bi>;

/** Keep setup instructions on /developers. One click still copies each exact command. */
function ConnectTools() {
  const dshVersion = useDshVersion();
  const { lang, L } = useLang();
  const [result, setResult] = useState<{ key: string; failed?: boolean } | null>(null);
  const latest = useRef(0);
  const tools = [
    { key: 'dsh', name: 'DeepSeek Harness', command: dshInstall(dshVersion) },
    { key: 'mcp', name: L(UI.mcpBadge).replace('{n}', String(MCP_TOOLS.length)), command: AGENT_CLIENTS[0].line },
    { key: 'cli', name: 'CLI', command: `node packages/cli/bin/dota2ai.js scoreboard ${EXAMPLE_MATCH} --hero tidehunter${lang === 'en' ? '' : ` --lang ${lang}`}` },
  ];
  const copy = async (key: string, command: string) => {
    const request = ++latest.current;
    try {
      await navigator.clipboard.writeText(command);
      if (latest.current === request) setResult({ key });
    } catch {
      if (latest.current === request) setResult({ key, failed: true });
    }
  };
  useEffect(() => {
    if (!result || result.failed) return;
    const timer = setTimeout(() => setResult(null), 1800);
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <section className="st-agent-access" id="agent-access" aria-label={L(UI.tools)}>
      <Link className="st-agent-title" to={`/developers?lang=${lang}`}>{L(UI.tools)} <ArrowUpRight size={15} /></Link>
      <nav className="st-hero-dev-bar" aria-label={L(UI.tools)}>
        {tools.map(({ key, name, command }) => {
          const copied = result?.key === key && !result.failed;
          const label = `${L(UI.copy)} ${key.toUpperCase()}`;
          return (
            <div className="st-agent-card" key={key}>
              <Link to={`/developers?lang=${lang}#ways-${key}`}>{name}</Link>
              <button type="button" aria-label={label} title={command} className="st-agent-copy"
                onClick={() => void copy(key, command)}>
                {copied ? <Check size={16} /> : <Copy size={15} />}
                {copied && <span role="status">{L(UI.copied)}</span>}
              </button>
            </div>
          );
        })}
        <a href={CURSOR_INSTALL} target="_blank" rel="noopener noreferrer">{L(UI.mcpCursor)}</a>
      </nav>
      {result?.failed && (
        <div role="alert" className="st-copy-error">
          {L(UI.copyFailed)}
          <pre tabIndex={0}>{tools.find(tool => tool.key === result.key)?.command}</pre>
        </div>
      )}
    </section>
  );
}

export const CoachHome: React.FC = () => {
  const { lang, L } = useLang();
  const runtime = useDota2AiRuntime();
  const inDsh = runtime.surface === 'dsh';
  const navigate = useNavigate();
  const location = useLocation();
  const known = useRememberedAccount();

  // Preserve backward-compatible links to `/#ways*` by forwarding to `/developers`.
  useEffect(() => {
    const WAYS_HASHES = new Set(['#ways', '#ways-dsh', '#ways-mcp', '#ways-cli', '#ways-http', '#ways-web']);
    if (!inDsh && WAYS_HASHES.has(location.hash)) {
      navigate(`/developers?lang=${lang}${location.hash}`, { replace: true });
    }
  }, [inDsh, location.hash, lang, navigate]);

  const sampleLink = (
    <Link to={`/r/${SAMPLE_REPLAY_MATCH}?hero=beastmaster&lang=${lang}`} className="hm-sample-link">
      {L(UI.liveSample)} →
    </Link>
  );
  return (
    <Shell isHome wide>
      <div className="hp-home" lang={lang} data-ink={inDsh ? undefined : "web"}>
        <div className="hp-entry">
          <div className="hp-utilities">
            <Link to={`/pve?lang=${lang}`} className="hp-midway">
              <MidwayArt small />
              <div>
                <span className="hp-midway-rank">N5</span>
                <strong>{L(MIDWAY.title)} · {L(MIDWAY.difficulty)}</strong>
              </div>
              <ArrowUpRight size={14} />
            </Link>
            {!inDsh && <InkGallery lang={lang} className="hp-atlas"/>}
          </div>
          {known ? (
            <>
              <Suspense fallback={<p className="cx-muted" role="status">{L(UI.loadingCockpit)}</p>}>
                <MyCockpit key={known} accountId={known} />
              </Suspense>
              {!inDsh && <div className="hp-return-extras"><FeaturedMatch/><HomeAccess/></div>}
            </>
          ) : (
            <div className="hp-first">
              <section className="hp-top">
                <div className="hp-search">
                  <PosterHomeLead />
                  <GameLookup />
                  {!inDsh && <Link className="hp-study" to={`/r/${SAMPLE_REPLAY_MATCH}?hero=beastmaster&t=1832.9&film=phantom_assassin&lang=${lang}`}>
                    <CirclePlay size={19}/><time>30:32</time><strong>{L(UI.study)}</strong><span>{L(UI.studyFilm)}</span>
                  </Link>}
                </div>
                {!inDsh && <FeaturedMatch/>}
              </section>
              {!inDsh && <HomeAccess/>}
              <ReturnToReview>
                {!inDsh && (
                  <>
                    <SamplePosters fallback={sampleLink} />
                    <div id="replay-demo" tabIndex={-1}><MiniTacticalDemo lang={lang} /></div>
                  </>
                )}
              </ReturnToReview>
            </div>
          )}
        </div>
        <div className="hp-home-resources">
          {!inDsh && <ConnectTools key={lang} />}
          <div className="hp-midway-codex">
            <a href={lang === 'zh' ? 'https://miluantujian.com/#home' : 'https://miluantujian.com/en/'}
              target="_blank" rel="noopener noreferrer">
              {L(UI.codexName)} <ArrowUpRight size={14} />
            </a>
          </div>
        </div>
      </div>
    </Shell>
  );
};
