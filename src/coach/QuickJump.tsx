import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { parseMatchInput } from '../v2/parseMatchInput';
import { extractVanityName, parseAccountInput } from './accountInput';
import { resolveVanityAccount } from './api';
import { useUserState } from '../user/userStore';
import { useTheme } from './themeStore';
import type { Bi } from './types';
import { useLang } from './ui';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  'a[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

export type SmartInput =
  | { kind: 'empty' }
  | { kind: 'match'; id: string }
  | { kind: 'account'; id: string }
  | { kind: 'vanity' }
  | { kind: 'invalid' };

/**
 * Unambiguously classifies a single pasted string into a match or Steam account.
 * Pure digits within match-id range resolve as a match; 17-digit SteamID64,
 * [U:1:n] and Steam/OpenDota/Dotabuff/STRATZ player links resolve as an account.
 */
export function detectSmartInput(raw: string): SmartInput {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: 'empty' };
  const matchId = parseMatchInput(trimmed);
  if (matchId) return { kind: 'match', id: matchId };
  const acct = parseAccountInput(trimmed);
  if (acct.ok) return { kind: 'account', id: acct.accountId };
  if (acct.reason === 'vanity') return { kind: 'vanity' };
  return { kind: 'invalid' };
}

const T = {
  trigger: { en: 'Jump to match or player', zh: '查比赛 / 好友码', ru: 'Матч / ID игрока', es: 'Ir a partida o jugador' },
  title: { en: 'Open another match or player', zh: '打开另一场比赛或玩家', ru: 'Открыть другой матч или игрока', es: 'Abrir otra partida o jugador' },
  close: { en: 'Close', zh: '关闭', ru: 'Закрыть', es: 'Cerrar' },
  clear: { en: 'Clear input', zh: '清空输入', ru: 'Очистить поле', es: 'Borrar texto' },
  matchTab: { en: 'Match ID / URL', zh: '比赛 ID / 链接', ru: 'ID матча / ссылка', es: 'ID de partida / enlace' },
  accountTab: { en: 'Steam friend code', zh: 'Steam 好友码', ru: 'Код друга Steam', es: 'Código de amigo de Steam' },
  matchPlaceholder: { en: 'Match ID or OpenDota / Dotabuff / STRATZ link', zh: '比赛 ID，或 OpenDota / Dotabuff / STRATZ 链接', ru: 'ID матча или ссылка OpenDota / Dotabuff / STRATZ', es: 'ID de partida o enlace de OpenDota / Dotabuff / STRATZ' },
  accountPlaceholder: { en: 'Friend code, SteamID64 or profile link', zh: '好友码、SteamID64 或个人资料链接', ru: 'Код друга, SteamID64 или ссылка на профиль', es: 'Código de amigo, SteamID64 o enlace de perfil' },
  goMatch: { en: 'Open review', zh: '打开复盘', ru: 'Открыть разбор', es: 'Abrir análisis' },
  goAccount: { en: 'Show recent games', zh: '查看最近比赛', ru: 'Недавние матчи', es: 'Ver partidas recientes' },
  detectedMatch: { en: 'Match #{id}', zh: '识别为比赛 #{id}', ru: 'Матч #{id}', es: 'Partida #{id}' },
  detectedAccount: { en: 'Steam account {id}', zh: '识别为 Steam 账号 {id}', ru: 'Аккаунт Steam {id}', es: 'Cuenta de Steam {id}' },
  invalidMatch: { en: 'That does not look like a match ID or profile link.', zh: '这看起来不是比赛 ID 或个人资料链接。', ru: 'Это не похоже на ID матча или ссылку на профиль.', es: 'Eso no parece un ID de partida ni un enlace de perfil.' },
  invalidAccount: { en: 'That is not a friend code. Open your Steam or Dota 2 profile to find the number under your name.', zh: '这不是好友码。请在 Dota 2 或 Steam 个人资料里查看名字下面的那串数字。', ru: 'Это не код друга. Откройте профиль в Dota 2 или Steam — число под вашим ником и есть код друга.', es: 'Eso no es un código de amigo. Abre tu perfil en Dota 2 o Steam para ver el número debajo de tu nombre.' },
  vanity: { en: 'Custom Steam URLs can’t be looked up. Paste your friend code or a steamcommunity.com/profiles/… link instead.', zh: '自定义的 Steam 链接没法查询。请改贴好友码，或 steamcommunity.com/profiles/… 形式的链接。', ru: 'Персональные ссылки Steam не поддерживаются. Вставьте код друга или ссылку вида steamcommunity.com/profiles/…', es: 'Los enlaces personalizados de Steam no se pueden buscar. Pega tu código de amigo o un enlace de steamcommunity.com/profiles/….' },
  myGames: { en: 'My recent games', zh: '我的最近比赛', ru: 'Мои недавние матчи', es: 'Mis partidas recientes' },
  sampleReplay: { en: 'Sample replay #9100904020', zh: '录像复盘示例 #9100904020', ru: 'Пример реплея #9100904020', es: 'Repetición de ejemplo #9100904020' },
  example: { en: 'Example match #9091400302', zh: '示例比赛 #9091400302', ru: 'Пример матча #9091400302', es: 'Partida de ejemplo #9091400302' },
} satisfies Record<string, Bi>;

/**
 * Global quick-jump trigger + modal dialog (also bound to Cmd/Ctrl+K).
 * Renders no <input> until opened so page-level textbox counts stay clean.
 */
export const QuickJump: React.FC = () => {
  const { lang, L } = useLang();
  const navigate = useNavigate();
  const theme = useTheme();
  const uid = useId();
  const titleId = `${uid}-title`;
  const matchTabId = `${uid}-tab-match`;
  const accountTabId = `${uid}-tab-account`;
  const panelId = `${uid}-panel`;
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<'match' | 'account'>('match');
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [resolvingVanity, setResolvingVanity] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const matchTabRef = useRef<HTMLButtonElement>(null);
  const accountTabRef = useRef<HTMLButtonElement>(null);
  const wasOpenRef = useRef(false);
  const vanityAcRef = useRef<AbortController | null>(null);
  const known = useUserState().primaryAccountId;
  const shortcutLabel = isApplePlatform() ? '⌘K' : 'Ctrl K';

  const closeModal = () => {
    vanityAcRef.current?.abort();
    vanityAcRef.current = null;
    setResolvingVanity(false);
    setOpen(false);
  };

  useEffect(() => () => {
    vanityAcRef.current?.abort();
    vanityAcRef.current = null;
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      } else if (e.key === 'Escape' && open) {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      setError(null);
      const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
      return () => window.clearTimeout(timer);
    }
    vanityAcRef.current?.abort();
    vanityAcRef.current = null;
    setResolvingVanity(false);
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      triggerRef.current?.focus();
    }
    return undefined;
  }, [open]);

  const onModalKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const box = modalRef.current;
    if (!box) return;
    const focusables = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      .filter((el) => el.tabIndex >= 0 && el.getAttribute('aria-hidden') !== 'true');
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (e.shiftKey) {
      if (!active || active === first || !box.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || !box.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  const switchMode = (next: 'match' | 'account', focusTab = false) => {
    setMode(next);
    setError(null);
    if (focusTab) {
      (next === 'match' ? matchTabRef : accountTabRef).current?.focus();
    } else {
      inputRef.current?.focus();
    }
  };

  const onTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      switchMode(mode === 'match' ? 'account' : 'match', true);
    } else if (e.key === 'Home') {
      e.preventDefault();
      switchMode('match', true);
    } else if (e.key === 'End') {
      e.preventDefault();
      switchMode('account', true);
    }
  };

  const detected = mode === 'match' ? detectSmartInput(value) : null;

  const tryVanity = async (raw: string) => {
    const vanity = extractVanityName(raw);
    if (!vanity) { setError(L(T.vanity)); return; }
    vanityAcRef.current?.abort();
    const ac = new AbortController();
    vanityAcRef.current = ac;
    setResolvingVanity(true);
    try {
      const id = await resolveVanityAccount(vanity, ac.signal);
      if (ac.signal.aborted) return;
      if (id) {
        setOpen(false);
        setValue('');
        navigate(`/p/${id}?lang=${lang}`);
        return;
      }
      setError(L(T.vanity));
    } finally {
      if (vanityAcRef.current === ac) vanityAcRef.current = null;
      if (!ac.signal.aborted) setResolvingVanity(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (resolvingVanity) return;
    if (mode === 'account') {
      const r = parseAccountInput(value);
      if (!r.ok) {
        if (r.reason === 'vanity') { void tryVanity(value); return; }
        setError(L(T.invalidAccount));
        return;
      }
      setOpen(false);
      setValue('');
      navigate(`/p/${r.accountId}?lang=${lang}`);
      return;
    }
    const r = detectSmartInput(value);
    if (r.kind === 'match') {
      setOpen(false);
      setValue('');
      navigate(`/r/${r.id}?lang=${lang}`);
    } else if (r.kind === 'account') {
      setOpen(false);
      setValue('');
      navigate(`/p/${r.id}?lang=${lang}`);
    } else if (r.kind === 'vanity') {
      void tryVanity(value);
    } else {
      setError(L(T.invalidMatch));
    }
  };

  return (
    <>
      <button ref={triggerRef} type="button" className="cx-qj-trigger" aria-label={L(T.trigger)} onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open}>
        <svg className="cx-qj-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <span className="cx-qj-label">{L(T.trigger)}</span>
        <kbd className="cx-kbd" aria-hidden="true">{shortcutLabel}</kbd>
      </button>
      {open && createPortal(
        <div className="cx-modal-backdrop" data-theme={theme} role="presentation" onClick={(e) => { if (e.target === e.currentTarget) closeModal(); }}>
          <div ref={modalRef} className="cx-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onModalKeyDown}>
            <div className="cx-modal-head">
              <h2 id={titleId}>{L(T.title)}</h2>
              <div className="cx-modal-head-right">
                <kbd className="cx-kbd" aria-hidden="true">ESC</kbd>
                <button type="button" className="cx-modal-close" onClick={closeModal} aria-label={L(T.close)}>✕</button>
              </div>
            </div>
            <div className="cx-qj-modes" role="tablist" aria-label={L(T.title)} onKeyDown={onTabKeyDown}>
              <button
                ref={matchTabRef}
                id={matchTabId}
                type="button"
                role="tab"
                aria-selected={mode === 'match'}
                aria-controls={panelId}
                tabIndex={mode === 'match' ? 0 : -1}
                onClick={() => switchMode('match')}
              >
                {L(T.matchTab)}
              </button>
              <button
                ref={accountTabRef}
                id={accountTabId}
                type="button"
                role="tab"
                aria-selected={mode === 'account'}
                aria-controls={panelId}
                tabIndex={mode === 'account' ? 0 : -1}
                onClick={() => switchMode('account')}
              >
                {L(T.accountTab)}
              </button>
            </div>
            <div id={panelId} role="tabpanel" aria-labelledby={mode === 'match' ? matchTabId : accountTabId}>
              <form className="cx-qj-form" onSubmit={submit}>
                <div className="cx-qj-field">
                  <svg className="cx-qj-field-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="11" cy="11" r="7" />
                    <path d="m20 20-3.5-3.5" />
                  </svg>
                  <input
                    ref={inputRef}
                    value={value}
                    inputMode="text"
                    placeholder={L(mode === 'match' ? T.matchPlaceholder : T.accountPlaceholder)}
                    aria-label={L(mode === 'match' ? T.matchPlaceholder : T.accountPlaceholder)}
                    onChange={(e) => { setValue(e.target.value); setError(null); }}
                  />
                  {value.length > 0 && (
                    <button
                      type="button"
                      className="cx-input-clear"
                      aria-label={L(T.clear)}
                      onClick={() => { setValue(''); setError(null); inputRef.current?.focus(); }}
                    >
                      ✕
                    </button>
                  )}
                </div>
                <button type="submit" className="cx-primary">
                  {mode === 'account' || detected?.kind === 'account' ? L(T.goAccount) : L(T.goMatch)}
                </button>
              </form>
              {mode === 'match' && detected?.kind === 'match' && (
                <p className="cx-detect-pill is-match">{L(T.detectedMatch).replace('{id}', detected.id)}</p>
              )}
              {mode === 'match' && detected?.kind === 'account' && (
                <p className="cx-detect-pill is-account">{L(T.detectedAccount).replace('{id}', detected.id)}</p>
              )}
              {error && <p className="cx-err" role="alert">{error}</p>}
            </div>
            <div className="cx-qj-links">
              {known && (
                <button type="button" className="cx-linkbtn" onClick={() => { setOpen(false); navigate(`/p/${known}?lang=${lang}`); }}>
                  {L(T.myGames)} →
                </button>
              )}
              <button type="button" className="cx-linkbtn" onClick={() => { setOpen(false); navigate(`/r/9100904020?hero=beastmaster&lang=${lang}`); }}>
                {L(T.sampleReplay)} →
              </button>
              <button type="button" className="cx-linkbtn" onClick={() => { setOpen(false); navigate(`/r/9091400302?lang=${lang}&p=0`); }}>
                {L(T.example)} →
              </button>
            </div>
          </div>
        </div>,
        // Outside .cx-top: its backdrop-filter makes it the containing block for fixed
        // descendants, so the backdrop would only cover the header. Stay inside .cx for its tokens.
        triggerRef.current?.closest('.cx') ?? document.body,
      )}
    </>
  );
};
