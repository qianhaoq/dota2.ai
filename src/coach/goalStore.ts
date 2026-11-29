/**
 * Clear-only localStorage reader/clearer for legacy saved training goals.
 * Returning browsers that previously saved a goal see the top-bar badge and can dismiss it;
 * mechanical goal evaluation has been retired (replaced by non-mechanical Focus Cards in Phase 2).
 */
import { useSyncExternalStore } from 'react';
import type { Bi, GoalSpec } from './types';

export const GOAL_STORAGE_KEY = 'dota2ai.coach.goal'; // gitleaks:allow (storage key name, not a secret)
export const GOAL_CHECKS_STORAGE_KEY = 'dota2ai.coach.goalChecks'; // gitleaks:allow (storage key name, not a secret)
export const FOCUS_STORAGE_KEY = 'dota2ai.coach.focus'; // gitleaks:allow (storage key name, not a secret)
export const FOCUS_CHECKS_STORAGE_KEY = 'dota2ai.coach.focusChecks'; // gitleaks:allow (storage key name, not a secret)
const CHANGED = 'dota2ai:goal';
export const FOCUS_CHANGED_EVENT = 'dota2ai:focus';
export const FOCUS_CHECKS_CHANGED_EVENT = 'dota2ai:focus-checks';

export type FocusDomain =
  | 'laning_trading'
  | 'early_rotation'
  | 'midgame_farm_tempo'
  | 'fight_positioning_and_spells'
  | 'item_timing_and_answer'
  | 'warding_and_smokes'
  | 'post_fight_objectives'
  | 'buyback_discipline';

export type FocusVerdict = 'practiced' | 'needs_work' | 'not_triggered';

export interface FocusCard {
  id: string;
  title: string;
  cue: string;
  action: string;
  why: string;
  check_domain: FocusDomain;
  fromMatch: number;
  hero: string;
  accountId?: string | null;
  setAt: number;
}

export interface FocusCheckEntry {
  focusId: string;
  matchId: number;
  hero: string;
  lang: 'en' | 'zh' | 'ru';
  verdict: FocusVerdict;
  commentary: string;
  refs: string[];
  checkedAt: number;
}

export interface ActiveGoal {
  id: string;
  goal: GoalSpec;
  action: Bi;
  findingId: string;
  fromMatch: number;
  fromStart: number;
  accountId: number | null;
  heroId: number;
  setAt: number;
}

export type GoalResult = 'met' | 'missed' | 'no_opportunity' | 'unknown';
export interface GoalCheck { goalId: string; matchId: number; result: GoalResult; evidence: Bi; count?: number }

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown, event: string): void {
  try {
    if (value == null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage blocked: the change lasts for this page only.
  }
  window.dispatchEvent(new Event(event));
}

export function activeGoal(): ActiveGoal | null {
  const g = read<ActiveGoal | null>(GOAL_STORAGE_KEY, null);
  return g && typeof g.id === 'string' && g.goal && typeof g.fromStart === 'number' ? g : null;
}

export function setGoal(g: ActiveGoal | null): void {
  write(GOAL_STORAGE_KEY, g, CHANGED);
}

export function goalChecks(goalId: string): GoalCheck[] {
  const all = read<GoalCheck[]>(GOAL_CHECKS_STORAGE_KEY, []);
  return Array.isArray(all) ? all.filter((c) => c?.goalId === goalId) : [];
}

let cachedRaw: string | null | undefined;
let cachedGoal: ActiveGoal | null = null;
function goalSnapshot(): ActiveGoal | null {
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(GOAL_STORAGE_KEY); } catch { raw = null; }
  if (raw !== cachedRaw) { cachedRaw = raw; cachedGoal = activeGoal(); }
  return cachedGoal;
}
function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGED, onChange);
  window.addEventListener('storage', onChange);
  return () => { window.removeEventListener(CHANGED, onChange); window.removeEventListener('storage', onChange); };
}

export function useActiveGoal(): ActiveGoal | null {
  return useSyncExternalStore(subscribe, goalSnapshot, () => null);
}

export function activeFocus(): FocusCard | null {
  const f = read<FocusCard | null>(FOCUS_STORAGE_KEY, null);
  return f && typeof f.id === 'string' && typeof f.title === 'string' && typeof f.cue === 'string' && typeof f.action === 'string' && typeof f.check_domain === 'string'
    ? f
    : null;
}

export function setFocus(f: FocusCard | null): void {
  write(FOCUS_STORAGE_KEY, f, FOCUS_CHANGED_EVENT);
}

export function focusChecks(focusId: string): FocusCheckEntry[] {
  const all = read<FocusCheckEntry[]>(FOCUS_CHECKS_STORAGE_KEY, []);
  return Array.isArray(all) ? all.filter((c) => c?.focusId === focusId) : [];
}

export function saveFocusCheck(entry: FocusCheckEntry): void {
  const all = read<FocusCheckEntry[]>(FOCUS_CHECKS_STORAGE_KEY, []);
  const kept = (Array.isArray(all) ? all : []).filter(
    (c) => !(c?.focusId === entry.focusId && c?.matchId === entry.matchId && c?.hero === entry.hero && c?.lang === entry.lang),
  );
  kept.push(entry);
  write(FOCUS_CHECKS_STORAGE_KEY, kept.slice(-60), FOCUS_CHECKS_CHANGED_EVENT);
}

let cachedFocusRaw: string | null | undefined;
let cachedFocus: FocusCard | null = null;
function focusSnapshot(): FocusCard | null {
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(FOCUS_STORAGE_KEY); } catch { raw = null; }
  if (raw !== cachedFocusRaw) { cachedFocusRaw = raw; cachedFocus = activeFocus(); }
  return cachedFocus;
}
function subscribeFocus(onChange: () => void): () => void {
  window.addEventListener(FOCUS_CHANGED_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => { window.removeEventListener(FOCUS_CHANGED_EVENT, onChange); window.removeEventListener('storage', onChange); };
}

export function useActiveFocus(): FocusCard | null {
  return useSyncExternalStore(subscribeFocus, focusSnapshot, () => null);
}

let cachedFocusChecksRaw: string | null | undefined;
let cachedFocusChecks: FocusCheckEntry[] = [];
function allFocusChecksSnapshot(): FocusCheckEntry[] {
  let raw: string | null = null;
  try { raw = window.localStorage.getItem(FOCUS_CHECKS_STORAGE_KEY); } catch { raw = null; }
  if (raw !== cachedFocusChecksRaw) {
    cachedFocusChecksRaw = raw;
    const parsed = read<FocusCheckEntry[]>(FOCUS_CHECKS_STORAGE_KEY, []);
    cachedFocusChecks = Array.isArray(parsed) ? parsed : [];
  }
  return cachedFocusChecks;
}
function subscribeFocusChecks(onChange: () => void): () => void {
  window.addEventListener(FOCUS_CHECKS_CHANGED_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => { window.removeEventListener(FOCUS_CHECKS_CHANGED_EVENT, onChange); window.removeEventListener('storage', onChange); };
}

export function useFocusChecks(focusId: string | null): FocusCheckEntry[] {
  const all = useSyncExternalStore(subscribeFocusChecks, allFocusChecksSnapshot, () => []);
  return focusId ? all.filter((c) => c?.focusId === focusId) : [];
}
