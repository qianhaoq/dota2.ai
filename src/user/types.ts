/**
 * Unified client-side user identity & coaching state contract (PR 1).
 * Designed to scale seamlessly from Tier 0/1 local storage to PR 3 cloud sync.
 */
import type { FocusCard, FocusCheckEntry } from '../coach/goalStore';

export const MAX_LINKED_ACCOUNTS = 5;

export type AuthTier = 'guest' | 'local' | 'authenticated';

export interface LinkedAccount {
  /** 32-bit Steam account ID ("friend code"). */
  accountId: string;
  /** True only when proved cryptographically via Steam OpenID (PR 3). */
  verified: boolean;
  /** Optional user note (e.g. "Main", "Party"). */
  label: string | null;
  /** Cached public Steam persona name; null when unknown. */
  personaName: string | null;
  /** Cached sanitized Steam CDN avatar URL; null when unknown. */
  avatarUrl: string | null;
  /** Cached OpenDota rank_tier (11..80); null when unknown. */
  rankTier: number | null;
  addedAt: number;
}

export interface ReviewedMatchMeta {
  hero?: string | null;
  accountId?: string | null;
  at: number;
}

export interface UserState {
  schema: 1;
  tier: AuthTier;
  authEnabled: boolean;
  uid: string | null;
  primaryAccountId: string | null;
  accounts: LinkedAccount[];
  seenUntilByAccount: Record<string, number>;
  reviewedMeta: Record<string, ReviewedMatchMeta>;
}

export interface PlayerProfile {
  account_id: number;
  name: string | null;
  avatar: string | null;
  rank_tier: number | null;
  source: 'opendota' | 'steam_web_api' | null;
}

export type BindAccountResult =
  | { ok: true; state: UserState; added: boolean }
  | { ok: false; reason: 'invalid_account' | 'limit_reached' };

export interface ExportedUserData {
  schema: 'dota2.ai/user-export@1';
  exportedAt: number;
  primaryAccountId: string | null;
  accounts: LinkedAccount[];
  seenUntilByAccount: Record<string, number>;
  reviewed: string[];
  reviewedMeta: Record<string, ReviewedMatchMeta>;
  focusCard: FocusCard | null;
  focusByAccount?: Record<string, FocusCard>;
  focusArchive: FocusCard[];
  focusChecks: FocusCheckEntry[];
}
