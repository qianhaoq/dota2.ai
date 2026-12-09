import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { resolveVanityAccount } from './api';
import { extractVanityName, parseAccountInput } from './accountInput';
import { HomeFeedback } from './HomeFeedback';
import { PosterHomeLead, SamplePosters } from './PosterHome';
import { detectSmartInput } from './QuickJump';
import { Shell, useRememberedAccount } from './Shell';
import { CURRENT_PATCH } from './patch';
import type { Bi } from './types';
import { useLang } from './ui';
import { useDota2AiRuntime } from '../runtime/dota2aiRuntime';
import { MiniTacticalDemo } from '../studio/TacticalMapEngine';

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
  hubTitle: { en: 'Explore patch meta & local/agent access', zh: '版本动态与本地 / Agent 接入', ru: 'Мета патча и доступ для агентов', es: 'Meta del parche y acceso local / agentes' },
  hubSub: {
    en: 'Ask the Patch {v} advisor about win-rate movers and mechanics, or connect DeepSeek Harness, BYOK, MCP, and CLI.',
    zh: '前往 {v} 版本顾问查询英雄胜率变化与机制，或查看 DeepSeek Harness 桌面端、BYOK、MCP 与 CLI 接入方式。',
    ru: 'Спросите советника по патчу {v} о героях и механиках или подключите DeepSeek Harness, BYOK, MCP и CLI.',
    es: 'Consulta al asesor del parche {v} sobre cambios y mecánicas, o conecta DeepSeek Harness, BYOK, MCP y CLI.',
  },
  hubPatchCta: { en: 'Patch {v} Advisor →', zh: '{v} 版本顾问 →', ru: 'Советник патча {v} →', es: 'Asesor Parche {v} →' },
  hubDevCta: { en: 'DSH · BYOK · MCP · CLI →', zh: 'DSH · 自有 Key · MCP · CLI →', ru: 'DSH · BYOK · MCP · CLI →', es: 'DSH · BYOK · MCP · CLI →' },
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

  // Preserve backward-compatible links to `/#ways` and `/#ways-dsh` by forwarding to `/developers`.
  useEffect(() => {
    if (!inDsh && (location.hash === '#ways' || location.hash === '#ways-dsh')) {
      navigate(`/developers?lang=${lang}${location.hash}`, { replace: true });
    }
  }, [inDsh, location.hash, lang, navigate]);

  useEffect(() => () => {
    vanityAcRef.current?.abort();
    vanityAcRef.current = null;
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

  return (
    <Shell isHome wide>
      {known ? (
        <Suspense fallback={<p className="cx-muted" role="status">{L(UI.loadingCockpit)}</p>}>
          <MyCockpit key={known} accountId={known} />
        </Suspense>
      ) : (
        <div className="hp-first">
          <section className="hp-top" data-state={state}>
            <PosterHomeLead />
            {entry}
          </section>
          {!inDsh && <MiniTacticalDemo lang={lang} />}
          {!inDsh && <SamplePosters fallback={sampleLink} />}
        </div>
      )}

      <section className="st-home-hub" aria-label={L(UI.hubTitle)}>
        <div className="st-home-hub-copy">
          <strong>{L(UI.hubTitle)}</strong>
          <span>{L(UI.hubSub).replace('{v}', CURRENT_PATCH.version)}</span>
        </div>
        <div className="st-home-hub-links">
          <Link to={`/patch?lang=${lang}`} className="st-home-hub-link">
            {L(UI.hubPatchCta).replace('{v}', CURRENT_PATCH.version)}
          </Link>
          {!inDsh && (
            <Link to={`/developers?lang=${lang}`} className="st-home-hub-link">
              {L(UI.hubDevCta)}
            </Link>
          )}
        </div>
      </section>

      {!inDsh && <HomeFeedback />}
    </Shell>
  );
};
