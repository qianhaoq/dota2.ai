import { runtimeFetch } from '../runtime/dota2aiRuntime';

export type UsageChannel = 'web' | 'byok' | 'dsh' | 'grok' | 'remote_mcp' | 'local_mcp' | 'cli' | 'http_api';
export type StatsWindowDays = 7 | 14 | 30 | 90;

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
  pages: Record<string, number>;
  sources: Record<string, number>;
  funnel: {
    match_opened: number;
    review_requested: number;
    review_ready: number;
    chat_asked: number;
    report_shared: number;
  };
}

export async function fetchUsageStats(days: StatsWindowDays = 30, signal?: AbortSignal): Promise<UsageStatsResponse> {
  const res = await runtimeFetch(`/api/stats?days=${days}`, { signal });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as UsageStatsResponse;
}
