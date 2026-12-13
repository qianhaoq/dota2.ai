/**
 * Unified client-side user identity & coaching state contract (dota2ai.user.v1).
 * Shared between Web browser storage and DSH local disk (`$DSH_HOME/dota2ai/profile.json`).
 */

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
  /** Event heroes manually marked as cleared on this device. Never inferred from a match. */
  midwayN5?: number[];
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
  midwayN5?: number[];
}
