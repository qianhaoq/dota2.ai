import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames, runTraceTool } from '../../packages/review-engine/src/trace/index.js';
import { playbackOf, playerClipSource } from '../../lib/agent/playback.js';
import { playerDossier } from '../../lib/agent/review/players.js';
import { earlyDeathWindows } from '../../lib/agent/matchBrief.js';

function fixture(id: string) {
  return linkHeroNames(JSON.parse(gunzipSync(readFileSync(
    new URL('../../packages/review-engine/test/fixtures/trace-' + id + '.json.gz', import.meta.url)
  )).toString()));
}

describe('the player notes and opening share the public replay clocks', () => {
  it.each(['9091400302', '9100904020'])('keeps every seat and original combat-log tie in %s', id => {
    const trace = fixture(id);
    const board: any = playbackOf(trace, trace.heroes[0].key);
    const source: any = playerClipSource(trace);
    expect(board.status).toBe('ok');
    expect(source.status).toBe('ok');
    expect([source.from, source.to, source.facts]).toEqual([board.from, board.to, board.facts]);
    const events = (b: any) => b.events.map((e: any) =>
      [e.t, e.row, e.kind, e.ref, e.actor, e.target, e.key, e.kind === 'cast' ? e.cite : null]);
    expect(events(source)).toEqual(events(board));
    const seats = (b: any) => b.heroes.map((h: any) =>
      [h.hero, h.side, h.abilities?.map((a: any) => [a.key, a.ultimate])]);
    expect(seats(source)).toEqual(seats(board));
    // The main board still carries its frames and fight links on the same trace.
    expect(source.heroes.every((h: any) => h.samples == null)).toBe(true);
    expect(source.events.some((e: any) => e.fightFrom != null)).toBe(false);
    expect(board.heroes.every((h: any) => h.samples.length > 0)).toBe(true);
    expect(board.events.some((e: any) => e.fightFrom != null)).toBe(true);
  });

  it('requires a live, positioned sample inside the replay horizon', () => {
    const trace = fixture('9091400302');
    const absent = { ...trace, states: trace.states.map((s: any) => ({ ...s, x: [] })) };
    expect(playerClipSource(absent).status).toBe('no_positions');
    expect(playerDossier(absent)).toBeNull();
    const dead = { ...trace, states: trace.states.map((s: any) => ({ ...s, alive: s.alive.map(() => 0) })) };
    expect(playerDossier(dead)).toBeNull();
  });

  it('keeps the original ordinals across missing samples and declines foreign schemas', () => {
    const trace = fixture('9091400302');
    const hero = 'tidehunter';
    const brief = { player_hero: hero, my_deaths_before_10: 3 };
    const ctx = { perspective:hero, lang:'zh' };
    expect(earlyDeathWindows({ ...trace, schema: 'unknown' }, brief, ctx)).toBeNull();
    const states = trace.states.map((s: any, i: number) => i ? s : {
      ...s, alive:s.alive.map((v: any, k: number) => k + trace.t0 === 249 ? null : v),
    });
    const changed = { ...trace, states };
    const rows = earlyDeathWindows(changed, brief, ctx)!;
    expect(rows.map(row => row.index)).toEqual([2,3]);
    for (const row of rows) {
      const answer: any = runTraceTool(changed, 'death_context', { hero, index:row.index }, ctx);
      const death = answer.deaths[0];
      expect(row).toMatchObject({
        index:death.n, clock:death.clock, killer:death.killer, near_start:death.opening_sample.clock,
        hp_share:death.health_share_at_window_start, moved_toward_own_fountain:death.moved_toward_own_fountain,
      });
      expect(row.last_credit ?? null).toEqual(death.last_creep_credit_in_window);
    }
  });
});
