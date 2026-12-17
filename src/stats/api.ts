import { runtimeFetch } from '../runtime/dota2aiRuntime';

export type UsageChannel = 'web' | 'byok' | 'dsh' | 'grok' | 'remote_mcp' | 'local_mcp' | 'cli' | 'http_api';
export type StatsWindowDays = 7 | 14 | 30 | 90;
export type FunnelStep = 'match_opened' | 'review_requested' | 'review_refused' | 'review_ready' | 'chat_asked' | 'report_shared' | 'return_visit';

export interface ChannelStatsRow {
  channel: UsageChannel;
  today_dau: number;
  today_uses: number;
  today_visits: number;
  window_users: number;
  window_uses: number;
  window_visits: number;
  share_pct: number;
  actions: {
    reviews: number;
    chats: number;
    parses: number;
    lookups: number;
  };
}

export interface DailyStatsPoint {
  day: string;
  dau: number;
  visits: number;
  uses: number;
  reviews: number;
  chats: number;
  by_channel: Record<UsageChannel, { dau: number; uses: number; visits: number }>;
}

export interface UsageStatsResponse {
  schema: string;
  generated_at: string;
  storage: 'gcs' | 'file' | 'memory';
  window_days: StatsWindowDays;
  tracking_since: string | null;
  summary: {
    today_dau: number;
    today_visits: number;
    today_uses: number;
    wau_7d: number;
    window_unique_users: number;
    window_visits: number;
    window_uses: number;
    window_reviews: number;
    window_chats: number;
    window_parses: number;
  };
  channels: ChannelStatsRow[];
  daily: DailyStatsPoint[];
  /** Views per page. Null: a page no day of the window counted (it began to be counted later), not zero views. */
  pages: Record<string, number | null>;
  sources: Record<string, number>;
  /**
   * How often each step's event came. A step an older server does not count is absent; a step no day of the
   * window counted is null. Neither is zero. The two steps added with `funnel_users` cover the same days it does.
   */
  funnel: Partial<Record<FunnelStep, number | null>>;
  /**
   * Distinct browsers per step, over the days of the window whose records hold them (`days_known`, from `since`);
   * `days_unknown` days with activity are left out. Null (or absent, from an older server): not known.
   */
  funnel_users?: {
    since: string | null;
    days_known: number;
    days_unknown: number;
    counts: Partial<Record<FunnelStep, number>>;
  } | null;
}

export async function fetchUsageStats(days: StatsWindowDays = 30, signal?: AbortSignal): Promise<UsageStatsResponse> {
  const res = await runtimeFetch(`/api/stats?days=${days}`, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as UsageStatsResponse;
}
