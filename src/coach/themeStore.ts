/**
 * Local-only appearance theme store (`light` Daylight Paper default, optional `dark` Obsidian Forge).
 * Persists strictly in browser `localStorage` (`dota2ai.theme`); never touches server state or PII.
 */
import { useSyncExternalStore } from 'react';

export type ThemeMode = 'light' | 'dark';

const STORAGE_KEY = 'dota2ai.theme';
const listeners = new Set<() => void>();

function readStored(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

let currentTheme: ThemeMode = readStored();

function emit() {
  for (const fn of listeners) fn();
}

export function getTheme(): ThemeMode {
  return currentTheme;
}

export function setTheme(next: ThemeMode): void {
  const mode: ThemeMode = next === 'dark' ? 'dark' : 'light';
  if (currentTheme === mode) return;
  currentTheme = mode;
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    /* ignore storage quota / privacy errors */
  }
  emit();
}

export function toggleTheme(): ThemeMode {
  const next: ThemeMode = currentTheme === 'dark' ? 'light' : 'dark';
  setTheme(next);
  return next;
}

export function resetThemeForTests(): void {
  currentTheme = readStored();
  emit();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      const next = readStored();
      if (next !== currentTheme) {
        currentTheme = next;
        emit();
      }
    }
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(cb);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

export function useTheme(): ThemeMode {
  return useSyncExternalStore(subscribe, getTheme, () => 'light');
}
