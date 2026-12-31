/**
 * Browser-local preference store for the active Dota 2 Hero Digital-Human Coach (ADR-003 zero server PII).
 *
 * Stores ONLY the chosen mentor ID (one of the 6 signature heroes or `played_hero`), voice toggle,
 * and optional saved moments and legacy drills strictly in browser `localStorage`.
 */
import { useCallback, useEffect, useState } from 'react';
import { replayEvent } from './reviewIntent';
import {
  DEFAULT_PVE_COACH_ID,
  DEFAULT_PVP_COACH_ID,
  PLAYED_HERO_COACH_ID,
  SIGNATURE_COACHES,
  parseCoachId,
} from '../../lib/agent/coachPersona.js';

export type CoachPersonaId = (typeof SIGNATURE_COACHES)[number]['id'] | typeof PLAYED_HERO_COACH_ID;

export interface CoachDrillPin {
  id: string;
  matchId?: string;
  second?: number;
  eventRef?: string;
  hero?: string;
  coachId: CoachPersonaId;
  title: string;
  when: string;
  do: string;
  items?: string[];
  pinnedAt: number;
}

export interface CoachPreferences {
  pvpCoach: CoachPersonaId;
  pveCoach: CoachPersonaId;
  voiceEnabled: boolean;
  drills: CoachDrillPin[];
}

const STORAGE_KEY = 'dota2ai.heroCoach.v1';
const MAX_DRILLS = 8;

const DEFAULT_PREFS: CoachPreferences = {
  pvpCoach: DEFAULT_PVP_COACH_ID,
  pveCoach: DEFAULT_PVE_COACH_ID,
  voiceEnabled: false,
  drills: [],
};

type Listener = () => void;
const listeners = new Set<Listener>();

function emit(): void {
  for (const fn of listeners) {
    try { fn(); } catch { /* ignore subscriber errors */ }
  }
}

// Accept only the public replay link format. Legacy pins have no event
// and must never select a different action merely because its clock matches.
function readFrame({ second, eventRef }: { second?: unknown; eventRef?: unknown }) {
  if (typeof second !== 'number' || second < 0 || second > 86400 || !Number.isSafeInteger(second * 10)) return {};
  const ref = typeof eventRef === 'string' && replayEvent(eventRef);
  return ref ? { second, eventRef: ref } : { second: Math.floor(second) };
}

function readRaw(): CoachPreferences {
  if (typeof window === 'undefined') return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_PREFS;
    const pvpCoach = (parseCoachId(parsed.pvpCoach) ?? DEFAULT_PVP_COACH_ID) as CoachPersonaId;
    const pveCoach = (parseCoachId(parsed.pveCoach) ?? DEFAULT_PVE_COACH_ID) as CoachPersonaId;
    const voiceEnabled = parsed.voiceEnabled === true;
    const drills: CoachDrillPin[] = Array.isArray(parsed.drills)
      ? parsed.drills
          .filter((d: any) => d && typeof d.id === 'string' && typeof d.do === 'string' && d.do.trim())
          .slice(0, MAX_DRILLS)
          .map((d: any) => ({
            id: String(d.id).slice(0, 64),
            ...readFrame(d),
            ...(typeof d.matchId === 'string' ? { matchId: d.matchId.slice(0, 20) } : {}),
            ...(typeof d.hero === 'string' ? { hero: d.hero.slice(0, 40) } : {}),
            coachId: (parseCoachId(d.coachId) ?? DEFAULT_PVP_COACH_ID) as CoachPersonaId,
            title: typeof d.title === 'string' ? d.title.slice(0, 120) : '',
            when: typeof d.when === 'string' ? d.when.slice(0, 200) : '',
            do: String(d.do).slice(0, 280),
            ...(Array.isArray(d.items) ? { items: d.items.filter((x: unknown) => typeof x === 'string').slice(0, 4) } : {}),
            pinnedAt: typeof d.pinnedAt === 'number' && Number.isFinite(d.pinnedAt) ? d.pinnedAt : Date.now(),
          }))
      : [];
    return { pvpCoach, pveCoach, voiceEnabled, drills };
  } catch {
    return DEFAULT_PREFS;
  }
}

function writeRaw(next: CoachPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch { /* ignore storage quota errors */ }
  emit();
}

export function getCoachPreferences(): CoachPreferences {
  return readRaw();
}

export function getActiveCoachId(surface: 'pvp' | 'pve' = 'pvp'): CoachPersonaId {
  const prefs = readRaw();
  return surface === 'pve' ? prefs.pveCoach : prefs.pvpCoach;
}

export function setActiveCoachId(coachId: CoachPersonaId, surface: 'pvp' | 'pve' = 'pvp'): void {
  const valid = parseCoachId(coachId);
  if (!valid) return;
  const cur = readRaw();
  writeRaw({
    ...cur,
    ...(surface === 'pve' ? { pveCoach: valid as CoachPersonaId } : { pvpCoach: valid as CoachPersonaId }),
  });
}

export function setCoachVoiceEnabled(enabled: boolean): void {
  const cur = readRaw();
  writeRaw({ ...cur, voiceEnabled: Boolean(enabled) });
}

export function pinCoachDrill(drill: Omit<CoachDrillPin, 'id' | 'pinnedAt'> & { id?: string }): CoachDrillPin {
  const cur = readRaw();
  const id = drill.id ?? `${drill.matchId ?? 'drill'}:${drill.hero ?? 'any'}:${drill.title.slice(0, 24)}`;
  const entry: CoachDrillPin = {
    ...drill,
    id,
    pinnedAt: Date.now(),
  };
  const rest = cur.drills.filter((d) => d.id !== id);
  writeRaw({ ...cur, drills: [entry, ...rest].slice(0, MAX_DRILLS) });
  return entry;
}

export function removeCoachDrill(id: string): void {
  const cur = readRaw();
  writeRaw({ ...cur, drills: cur.drills.filter((d) => d.id !== id) });
}

export function useCoachPreferences(surface: 'pvp' | 'pve' = 'pvp') {
  const [prefs, setPrefs] = useState<CoachPreferences>(() => readRaw());

  useEffect(() => {
    const sync = () => setPrefs(readRaw());
    listeners.add(sync);
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === STORAGE_KEY) sync();
    };
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(sync);
      if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
    };
  }, []);

  const coachId = surface === 'pve' ? prefs.pveCoach : prefs.pvpCoach;
  const setCoach = useCallback((id: CoachPersonaId) => setActiveCoachId(id, surface), [surface]);
  const setVoice = useCallback((on: boolean) => setCoachVoiceEnabled(on), []);
  const pinDrill = useCallback((d: Omit<CoachDrillPin, 'id' | 'pinnedAt'> & { id?: string }) => pinCoachDrill(d), []);
  const unpinDrill = useCallback((id: string) => removeCoachDrill(id), []);

  return {
    prefs,
    coachId,
    voiceEnabled: prefs.voiceEnabled,
    drills: prefs.drills,
    setCoach,
    setVoice,
    pinDrill,
    unpinDrill,
  };
}
