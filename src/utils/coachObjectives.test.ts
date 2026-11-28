import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { openDotaLaneFor } from '../../lib/agent/scoreboard.js';
import { objectiveTeam, objectivesKnown, REPLAY_BUILDING_KILL } from '../../lib/data/reference/objectives.js';

const parsedReal = () => JSON.parse(readFileSync(new URL('../fixtures/coach/match9091400302.parsed.json', import.meta.url), 'utf8'));

/** Same match, buildings only — once as OpenDota events, once as replay events. */
function pair() {
  const od = parsedReal();
  od.objectives = od.objectives.filter((o: any) => o.type === 'building_kill');
  const replay = parsedReal();
  replay.objectives = od.objectives.map((o: any) => ({
    time: o.time, key: o.key, type: REPLAY_BUILDING_KILL,
    team: /goodguys/.test(o.key) ? 3 : 2, source_path: 'trace/events.jsonl[0]',
  }));
  return { od, replay };
}

describe('objectives from OpenDota & replay overlays (#140)', () => {
  it('reads building owner, Roshan team and Aegis slot', () => {
    expect(objectiveTeam({ type: 'building_kill', key: 'npc_dota_goodguys_tower1_bot' })).toBe('dire');
    expect(objectiveTeam({ type: 'building_kill', key: 'npc_dota_badguys_tower2_mid' })).toBe('radiant');
    expect(objectiveTeam({ type: 'CHAT_MESSAGE_ROSHAN_KILL', team: 3 })).toBe('dire');
    expect(objectiveTeam({ type: 'CHAT_MESSAGE_AEGIS', player_slot: 2 })).toBe('radiant');
    expect(objectiveTeam({ type: 'CHAT_MESSAGE_FIRSTBLOOD' })).toBeNull();
  });

  it('replay events give the same lane tower timings as OpenDota in openDotaLaneFor', () => {
    const { od, replay } = pair();
    expect(objectivesKnown(od)).toBe(true);
    expect(objectivesKnown(replay)).toBe(true);
    for (const p of od.players) {
      const a = openDotaLaneFor(od, p.hero_id);
      const b = openDotaLaneFor(replay, p.hero_id);
      expect(b?.towers ?? null).toEqual(a?.towers ?? null);
    }
    expect(openDotaLaneFor(od, 29)?.towers).toEqual({ ours: 974, theirs: 1208 });
  });

  it('a same-side demolition (deny) is nobody\'s objective', () => {
    expect(objectiveTeam({ type: REPLAY_BUILDING_KILL, key: 'npc_dota_goodguys_tower1_top', team: 2 })).toBeNull();
    expect(objectiveTeam({ type: REPLAY_BUILDING_KILL, key: 'npc_dota_goodguys_tower1_top', team: 3 })).toBe('dire');
    expect(objectiveTeam({ type: REPLAY_BUILDING_KILL, key: 'npc_dota_badguys_fort', team: 0 })).toBeNull();
  });

  it('objective events of an unknown shape are "unknown", never "no objectives"', () => {
    const m = parsedReal();
    m.objectives = m.objectives.map((o: any) => ({ ...o, type: 'SOMETHING_NEW' }));
    expect(objectivesKnown(m)).toBe(false);
  });
});
