import { useEffect, useState } from 'react';
import type { PlayerProfile } from '../user/types';
import { isMyAccount, updateAccountProfile } from '../user/userStore';
import { CoachApiError, fetchPlayerProfile, fetchPlayerTrends, fetchRecentMatches, type PlayerTrends } from './api';
import type { RecentMatches } from './types';

/** The list drives the page. Profile and habits can arrive independently.
 * Every refresh owns all three requests, including a retry after a failure. */
export function usePlayerHistory(accountId: string, enabled = true) {
  const [attempt, setAttempt] = useState(0);
  const [recent, setRecent] = useState<RecentMatches | null>(null);
  const [profile, setProfile] = useState<PlayerProfile | null>(null);
  const [trends, setTrends] = useState<PlayerTrends | null>(null);
  const [error, setError] = useState<CoachApiError | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    const { signal } = request;
    setRecent(null);
    setError(null);
    setProfile(null);
    setTrends(null);

    void Promise.resolve(fetchPlayerProfile(accountId, signal)).then((p) => {
      if (signal.aborted || !p) return;
      setProfile(p);
      if (isMyAccount(accountId)) updateAccountProfile(accountId, p);
    }).catch(() => {});
    void Promise.resolve(fetchPlayerTrends(accountId, signal)).then((t) => {
      if (!signal.aborted) setTrends(t ?? null);
    }).catch(() => {});
    void fetchRecentMatches(accountId, signal).then((data) => {
      if (!signal.aborted) setRecent(data);
    }).catch((e) => {
      if (!signal.aborted) setError(e instanceof CoachApiError ? e : new CoachApiError('network', String(e), 0));
    });
    return () => request.abort();
  }, [accountId, enabled, attempt]);

  return { recent, profile, trends, error, loading: enabled && !recent && !error, retry: () => setAttempt((n) => n + 1) };
}
