import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { heroByInput, heroByKey } from '../../packages/review-engine/src/staticHeroes.js';
import { parseMatchInput } from '../v2/parseMatchInput';
import { parseAccountInput } from './accountInput';
import { captureModelChoice, type ModelChoice } from '../agent/byokStore';

export interface ReviewIntent {
  kind: 'match' | 'account';
  id: string;
  question: string;
  hero?: string;
  /** The submitted question keeps its own clock even if the user switches heroes. */
  time?: number | null;
  eventRef?: string;
  choice?: ModelChoice;
}

// A typed name resolves to the static slug (queenofpain). The roster,
// playback references and cameras use the replay's key (queen_of_pain).
export function sameReplaySeat(requested:string, seat:string|null) {
  return !!seat && (requested===seat || heroByKey(seat)?.internalSlug===requested);
}

// One-use ticket. The question never enters history.state, the URL, storage or analytics.
let pending: (ReviewIntent & { ticket: number }) | null = null;
let sequence = 0;
export function leaveIntent(value: ReviewIntent) {
  pending = { ...value, choice:value.choice ?? captureModelChoice(), ticket: ++sequence };
  return { reviewTicket: sequence };
}
export function useReviewIntent(kind: ReviewIntent['kind'], id: string) {
  const { state } = useLocation();
  const ticket = state?.reviewTicket;
  const fresh = pending?.id === id && pending.kind === kind && pending.ticket === ticket ? pending : null;
  const [saved, save] = useState(fresh);
  useEffect(() => {
    if (fresh) {
      save(fresh);
      if (pending === fresh) pending = null;
    } else if (saved && (saved.id !== id || (ticket && saved.ticket !== ticket))) save(null);
  }, [fresh, id, ticket, saved]);
  return fresh ?? (saved?.id === id && saved.kind === kind ? saved : null);
}

const trim = (s: string) => s.replace(/^[\s,，。、:：#|—]+|[\s,，。:：|]+$/gu, '');
/** Longest exact hero name after an explicit first-person marker. A mention,
 * target or role number on its own never selects the player's seat. */
export function takePerspective(text: string): { hero?: string; question: string } {
  const start = /^(?:我(?:这把|这局)?(?:玩(?:的(?:是)?)?|用|是)|我的|I (?:was|played|am)(?: as)?\s+|I['’]m\s+|я (?:играл[а]? за|играю за|на)\s+|(?:jugué|juego)\s+(?:(?:con|de)\s+)?)/iu.exec(text);
  if (!start) return { question: text };
  const body = text.slice(start[0].length).trimStart();
  const lead = body.split(/[,，。?？!！:：]/u, 1)[0].slice(0, 48);
  for (let end = lead.length; end > 0; end--) {
    const token = lead.slice(0, end);
    if (/\s$/u.test(token) || /^\d+$/u.test(token)) continue;
    if (end < body.length && !/[\s,，。?？!！:：]/u.test(body[end]) &&
        !(/\p{Script=Han}/u.test(body[end]) && token.length >= 2)) continue;
    const name = heroByInput(token);
    if (name) return { hero: name.internalSlug, question: trim(body.slice(end)) };
  }
  return { question: text };
}

export function replayTime(raw: string | null) {
  return raw && /^\d{1,5}(\.\d{1,3})?$/.test(raw) ? Number(raw) : null;
}

// Public log rows only. The playback must still confirm the exact frame.
export function replayEvent(raw: string | null) {
  return raw && /^log:(?:cast|item_use|death|building|roshan_kill|effect):\d{1,9}$/.test(raw) ? raw : undefined;
}

// Only after parseMatchInput has validated this URL. Do not carry a provider's
// query, a model, an arbitrary instruction or an unrelated player's identity.
function pastedFrame(value: string) {
  if (!value.includes('?')) return {};
  const url = new URL(value.includes('://') ? value : value.startsWith('//') ? 'https:' + value : 'https://' + value);
  if (!/(?:^|\.)dota2\.ai\.?$/i.test(url.hostname)) return {};
  const hero = heroByInput(url.searchParams.get('hero') ?? '')?.internalSlug;
  const time = replayTime(url.searchParams.get('t'));
  const event = time != null && replayEvent(url.searchParams.get('event'));
  const camera = url.searchParams.get('film');
  const film = hero && time != null && camera && /^[a-z][a-z0-9_]{0,63}$/.test(camera) && heroByKey(camera)
    ? camera : undefined;
  const seat = url.searchParams.get('read_as');
  const readAs = hero && event && seat && /^[a-z][a-z0-9_]{0,63}$/.test(seat) && heroByKey(seat)
    ? seat : undefined;
  const clockOnly = time != null && !event && url.searchParams.get('frame') === 'clock';
  return { ...(hero && { hero }), ...(time != null && { time }), ...(event && { event }), ...(clockOnly && { clockOnly }), ...(film && { film }), ...(readAs && { readAs }) };
}

/** Validate the leading identifier. Never pull digits out of untrusted links. */
export function splitReviewInput(raw: string, mode: 'account' | 'match') {
  const cleaned = raw.trim().replace(/^(?:比赛(?:号|\s*ID)?|match(?: id)?|матч|partida)(?=[\s:：#\d])\s*[:：#]?\s*/iu, '');
  const friend = /^(?:好友码|friend code|код друга|código de amigo)(?=[\s:：#\d])\s*[:：#]?\s*/iu;
  const useMode = friend.test(cleaned) ? 'account' : mode;
  const source = cleaned.replace(friend, '').replace(/^#(?=\d)/, '');
  const parts = /^((?:[1-9]\d{0,19})(?=[:：，,。\s]|$)|[^\s，,。]+)([\s\S]*)$/.exec(source);
  const first = parts?.[1] ?? source;
  const question = trim(parts?.[2] ?? '');
  const matched = useMode === 'match' && parseMatchInput(first);
  if (matched) {
    return { value: first, mode: useMode, ...pastedFrame(first), ...takePerspective(question) };
  }
  const profile = parseAccountInput(first);
  if (profile.ok || profile.reason === 'vanity') return { value: first, mode: useMode, question };
  return { value: raw, mode: useMode, question: '' };
}
