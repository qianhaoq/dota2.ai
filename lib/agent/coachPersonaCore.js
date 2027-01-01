import { lazyDataJson } from '../data/jsonLoader.js';

export const PLAYED_HERO_COACH_ID = 'played_hero';
export const DEFAULT_PVP_COACH_ID = 'axe';
export const DEFAULT_PVE_COACH_ID = 'gyrocopter';
export const SIGNATURE_COACH_IDS = Object.freeze(['axe', 'invoker', 'crystal_maiden', 'legion_commander', 'oracle', 'gyrocopter']);
export const ALL_COACH_IDS = Object.freeze([...SIGNATURE_COACH_IDS, PLAYED_HERO_COACH_ID]);

const VALID_IDS = new Set(ALL_COACH_IDS);
const PROFILES = lazyDataJson('reference/data/coach-personas.json');

export function parseCoachId(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  return s && VALID_IDS.has(s) ? s : null;
}

export function coachPersonaPromptAddendum(coachId, lang, ctx = {}) {
  const parsed = parseCoachId(coachId);
  if (!parsed) return '';
  const L = lang === 'zh' || lang === 'ru' || lang === 'es' ? lang : 'en';
  let displayName;
  let tone;
  if (parsed === PLAYED_HERO_COACH_ID && ctx.matchHeroKey) {
    const slug = String(ctx.matchHeroKey).trim().toLowerCase();
    displayName = typeof ctx.matchHeroName === 'string' && ctx.matchHeroName.trim()
      ? ctx.matchHeroName.trim()
      : slug.replace(/_/g, ' ');
    tone = `Speak in-character as the Dota 2 hero ${displayName} coaching the player who piloted you in this match: vivid, direct, first-person partnership ("you piloted me", "next time you pick me"), concise and practical.`;
  } else {
    const key = parsed === PLAYED_HERO_COACH_ID
      ? (ctx.surface === 'pve' ? DEFAULT_PVE_COACH_ID : DEFAULT_PVP_COACH_ID)
      : parsed;
    const p = PROFILES[key] ?? PROFILES.axe;
    displayName = p.names[L] ?? p.names.en;
    tone = p.tone;
  }
  return `\n\nHERO DIGITAL-HUMAN COACH PERSONA (${displayName})
- ${tone}
- Keep answers crisp, spoken-friendly, and scannable so the player can absorb them at a glance.
- FACTUALITY OVERRIDES PERSONA: never invent Dota lore, flavor numbers, clocks, stats, or vision claims for roleplay. Every number, clock (m:ss), and mechanic MUST strictly follow the verified tool rules above.`;
}
