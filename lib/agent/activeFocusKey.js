/**
 * Deterministic 8-hex key for isolating reviews generated with a personal `active_focus` card
 * from the shared canonical review cache for the match/hero.
 */
import { createHash } from 'node:crypto';

export const ACTIVE_FOCUS_KEY_RE = /^[a-f0-9]{8}$/;

/**
 * Derive a deterministic 8-hex cache-isolation key from a sanitized `activeFocus` payload
 * or validate an already-computed `focus_key` query string. Returns `null` when absent.
 */
export function activeFocusKey(raw) {
  if (raw == null || raw === '') return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    return ACTIVE_FOCUS_KEY_RE.test(trimmed) ? trimmed : null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const payload = {
    check_domain: typeof raw.check_domain === 'string' ? raw.check_domain.trim() : '',
    title: typeof raw.title === 'string' ? raw.title.trim() : '',
    cue: typeof raw.cue === 'string' ? raw.cue.trim() : '',
    action: typeof raw.action === 'string' ? raw.action.trim() : '',
    source_hero: typeof raw.source_hero === 'string' ? raw.source_hero.trim() : null,
    source_role: typeof raw.source_role === 'string' ? raw.source_role.trim() : null,
  };
  if (!payload.check_domain || !payload.title || !payload.cue || !payload.action) return null;
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 8);
}
