import { useEffect, useSyncExternalStore } from 'react';
import { getN5Heroes, type N5Heroes, type Source } from './api';

/**
 * The N5-only table of all heroes (#800), read once for the page and kept half an hour. It is asked for only
 * where there is something to set it against (a player's own runs), never by the guide on its own.
 */
let TTL = 30 * 60_000;
let RETRY = 60_000;
let kept: { until: number; source: Source<N5Heroes> | null } | null = null;
let loading = false;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
const emit = () => listeners.forEach(fn => fn());

async function load() {
  if (loading) return;
  loading = true;
  try {
    const { n5 } = await getN5Heroes(AbortSignal.timeout(8000));
    kept = { until: Date.now() + TTL, source: n5 ?? null };
  } catch {
    // Not readable now: nothing is shown, and it is asked again after a minute rather than on every render.
    kept = { until: Date.now() + RETRY, source: null };
  } finally {
    loading = false;
    emit();
  }
}

/** The table, or null while it is unread, unreadable or older than a day (a stale rate is not shown as current). */
export function useN5Heroes(active: boolean): Source<N5Heroes> | null {
  const source = useSyncExternalStore(subscribe, () => kept?.source ?? null, () => null);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Read now when nothing fresh is kept, and again when what is kept runs out: a failed read is tried again
    // after a minute and a good one refreshed after half an hour, for as long as the list stays on screen.
    const arm = () => {
      clearTimeout(timer);
      if (!kept || Date.now() >= kept.until) { void load(); return; } // a read ends in emit(), which arms again
      timer = setTimeout(arm, kept.until - Date.now());
    };
    arm();
    const off = subscribe(arm);
    return () => { clearTimeout(timer); off(); };
  }, [active]);
  return active && source && !source.stale ? source : null;
}

/** For tests: forget what was read, and optionally shorten how long a read is kept. */
export function resetN5HeroesForTests(timing: { ttl?: number; retry?: number } = {}) {
  kept = null;
  loading = false;
  TTL = timing.ttl ?? 30 * 60_000;
  RETRY = timing.retry ?? 60_000;
}
