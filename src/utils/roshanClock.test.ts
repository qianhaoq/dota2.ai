import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { roshanClock } from '../../lib/agent/roshanClock.js';
import { reviewToolkit } from '../../lib/agent/review/toolkit.js';
import { resolveRef } from '../../lib/agent/evidence.js';

const load = (id:number) => linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-'+id+'.json.gz', import.meta.url),
)).toString()));
const trace = load(9091400302);
const hero = 'tidehunter', lang = 'zh', match = { game_mode:22 };
const window = { killed_at:'30:57.2', cannot_respawn_before:'38:57.2' };

describe('Roshan at a decision point', () => {
  it('retains tenths and gives no state before the kill or from the lower bound on', () => {
    const at = roshanClock(trace, match);
    expect(at(1857.1)).toBeNull();
    expect(at(1857.2)).toEqual(window);
    expect(at(2337.1)).toEqual(window);
    expect(at(2337.2)).toBeNull();
    expect(at(2500)).toBeNull();
    expect(at(null)).toBeNull();
  });

  it('uses only the patch-wide floor when the trace may miss earlier deaths', () => {
    const later = load(9106486185);
    const at = roshanClock(later, match);
    expect(at(1106.8)).toEqual({killed_at:'13:26.9',cannot_respawn_before:'18:26.9'});
    expect(at(1106.9)).toBeNull();
    expect(at(1400)).toEqual({killed_at:'22:19.2',cannot_respawn_before:'27:19.2'});
    expect(at(1900.2)).toEqual({killed_at:'31:40.2',cannot_respawn_before:'36:40.2'});
  });

  it('leaves a missing, ambiguous, turbo, unrelated or custom match unknown', () => {
    for (const input of [null, {}, {lobby_type:7}, {game_mode:0}, {game_mode:23},
      {game_mode:22,turbo:true}, {game_mode:22,mode:'Turbo'}, {game_mode:22,lobby_type:4},
      {game_mode:22,match_id:9106486185}, {game_mode:18}, {game_mode:22,lobby_type:1},
      {game_mode:298,lobby_type:7}]) {
      expect(roshanClock(trace,input)(2100)).toBeNull();
    }
    expect(roshanClock({...trace,match_id:1},match)(2100)).toBeNull();
  });

  it('uses a direct death only, never infers it from holding or spending an Aegis', () => {
    for (const roshan_kills of [undefined,null,[],[[]],[[1857.2]],[[null,1,2]],[[1857.21,1,2]],
      [[-1,1,2],[1857.2,1,2]],[[1857.2,1,2],[1857.3,1,2]]]) {
      expect(roshanClock({...trace,roshan_kills},match)(2100)).toBeNull();
    }
    const old = {...trace,roshan_kills:undefined};
    const tools = reviewToolkit({trace:old,hero,lang,match,webSearch:null})!;
    const takes = (tools.runTool('roshan_report',{hero}) as any).takes;
    expect(takes[0]).toMatchObject({seen_by:'aegis_pickup',roshan_down:null});
    expect((tools.runTool('decision_points',{hero,index:11}) as any).point.roshan_down).toBeNull();
  });

  it('keeps the same proof on overview, drill down and cache read without leaking across mode or side', () => {
    for(const key of [hero,'ursa']){
      const opt={hero:key,lang,match};
      const tools=reviewToolkit({...opt,trace,webSearch:null})!;
      const overview = tools.runTool('decision_points',{hero:key}) as any;
      const kills = tools.runTool('roshan_report',{hero:key}) as any;
      expect(kills.takes[0].roshan_down).toEqual(window);
      for(const [index,clock] of [[11,'35:10'],[25,'32:52'],[26,'33:31']] as const) {
        const point = (tools.runTool('decision_points',{hero:key,index}) as any).point;
        expect(point).toMatchObject({clock,roshan_down:window});
        expect(overview.points[index-1].roshan_down).toEqual(window);
        expect((resolveRef(trace,point.ref,opt) as any).record.roshan_down).toEqual(window);
      }
      for(const ref of [kills.takes[0].ref,overview.points[10].ref]) {
        for(const mode of [match,{game_mode:23},null,match]) {
          const proof = resolveRef(trace,ref,{...opt,match:mode}) as any;
          expect(proof.record.roshan_down).toEqual(mode===match?window:null);
        }
      }
    }
  });
});
