import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { parseMatchInput } from '../v2/parseMatchInput';
import { extractVanityName, parseAccountInput } from './accountInput';
import { resolveVanityAccount } from './api';
import { leaveIntent, splitReviewInput } from './reviewIntent';
import { captureModelChoice } from '../agent/byokStore';
import { useLang } from './ui';

export type LookupMode = 'match' | 'account';

export type SmartInput =
  | { kind: 'empty' }
  | { kind: 'match'; id: string }
  | { kind: 'account'; id: string }
  | { kind: 'vanity' }
  | { kind: 'invalid' };

/**
 * Honor the explicit friend-code mode for ambiguous numbers.
 * Pure digits within match-id range resolve as a match; 17-digit SteamID64,
 * [U:1:n] and Steam/OpenDota/Dotabuff/STRATZ player links resolve as an account.
 */
export function detectSmartInput(raw: string, mode: LookupMode = 'match'): SmartInput {
  const trimmed = raw.trim();
  if (!trimmed) return { kind: 'empty' };
  const matchId = mode === 'match' && parseMatchInput(trimmed);
  if (matchId) return { kind: 'match', id: matchId };
  // A malformed match number must not silently start a player lookup.
  if (mode === 'match' && /^0\d+$/.test(trimmed)) return { kind: 'invalid' };
  const acct = parseAccountInput(trimmed);
  if (acct.ok) return { kind: 'account', id: acct.accountId };
  if (acct.reason === 'vanity') return { kind: 'vanity' };
  return { kind: 'invalid' };
}

/** Shared by the landing page, returning player's cockpit and command palette. */
export function useGameLookup(onOpen?: () => void) {
  const { lang } = useLang();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [value, changeValue] = useState('');
  const [mode, changeMode] = useState<LookupMode>('match');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'invalidMatch' | 'invalidAccount' | 'vanity' | null>(null);
  // Keep the optional second line scoped to its match. Replacing an ID or
  // switching to account lookup must never send a hidden question.
  const [extra, setExtra] = useState<{id:string; text:string} | null>(null);
  const main = splitReviewInput(value, mode);
  const detected = detectSmartInput(main.value, main.mode);
  const match = detected.kind === 'match' ? detected.id : null;
  const detail = extra && extra.id === match ? extra.text : null;
  const input = detail?.trim() ? splitReviewInput(value.trimEnd() + ' ' + detail, mode) : main;
  const setDetail = (text:string | null) => setExtra(match && text != null ? {id:match,text} : null);
  const account = mode === 'account' || detected.kind === 'account' || detected.kind === 'vanity';

  // An old Steam result must never take the player away from a newer query.
  const cancel = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setError(null);
  }, []);
  useEffect(() => {
    cancel();
    return () => pending.current?.abort();
  }, [lang, cancel]);

  const open = (kind: 'match' | 'account', id: string, choice=captureModelChoice()) => {
    onOpen?.();
    changeValue('');
    setExtra(null);
    const hero = kind === 'match' && 'hero' in input ? input.hero : undefined;
    const params = new URLSearchParams({ lang });
    if (hero) params.set('hero', hero);
    const time = kind === 'match' && 'time' in input ? input.time ?? null : null;
    if (time != null) params.set('t', String(time));
    if (kind === 'match' && 'event' in input && input.event) params.set('event', input.event);
    if (kind === 'match' && 'clockOnly' in input && input.clockOnly) params.set('frame','clock');
    if (kind === 'match' && 'film' in input && input.film && !input.question) params.set('film',input.film);
    if (kind === 'match' && 'readAs' in input && input.readAs && !input.question) params.set('read_as',input.readAs);
    const eventRef = params.get('event') ?? params.get('frame') ?? undefined;
    navigate(`/${kind === 'match' ? 'r' : 'p'}/${id}?${params}`, {
      state: leaveIntent({ kind, id, question: input.question, hero, time, eventRef, choice }),
    });
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.current) return;
    if (detected.kind === 'match' || detected.kind === 'account') {
      open(detected.kind, detected.id);
      return;
    }
    if (detected.kind !== 'vanity') {
      setError(account ? 'invalidAccount' : 'invalidMatch');
      inputRef.current?.focus();
      return;
    }
    const vanity = extractVanityName(input.value);
    if (!vanity) { setError('vanity'); return; }
    const request = new AbortController();
    const choice=captureModelChoice();
    pending.current = request;
    setBusy(true);
    setError(null);
    try {
      const id = await resolveVanityAccount(vanity, request.signal);
      if (request.signal.aborted) return;
      if (id) open('account', id, choice);
      else setError('vanity');
    } catch {
      if (!request.signal.aborted) setError('vanity');
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  };

  return {
    mode, value, inputRef, detected, account, busy, error, cancel, submit, detail, setDetail,
    question: input.question, perspective: 'hero' in input ? input.hero : undefined,
    setMode: (next: LookupMode) => { cancel(); if (next !== mode) setExtra(null); changeMode(next); },
    setValue: (next: string) => {
      cancel();
      if (extra) {
        const updated=splitReviewInput(next,mode);
        if (updated.mode!=='match' || parseMatchInput(updated.value)!==extra.id) setExtra(null);
      }
      changeValue(next);
    },
  };
}
