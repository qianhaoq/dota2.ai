/**
 * Clear-only localStorage reader/clearer for legacy saved training goals.
 * Returning browsers that previously saved a goal see the top-bar badge and can dismiss it;
 * mechanical goal evaluation has been retired (replaced by non-mechanical Focus Cards in Phase 2).
 */
import { useSyncExternalStore } from 'react';
import type { Bi, GoalSpec } from './types';

export const GOAL_STORAGE_KEY = 'dota2ai.coach.goal'; // gitleaks:allow (storage key name, not a secret)
export const GOAL_CHECKS_STORAGE_KEY = 'dota2ai.coach.goalChecks'; // gitleaks:allow (storage key name, not a secret)
const CHANGED = 'dota2ai:goal';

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
