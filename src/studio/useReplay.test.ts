// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { InstancedMesh, Scene, Texture } from 'three';
import { playbackOf } from '../../lib/agent/playback.js';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import type { DeepReview } from '../agent/api';
import { battleBoard } from './battleBoard';
import { coachStops, eventAt, shareReplay, type Playback } from './playback';
import { useReplay, type ReplayBookmark } from './useReplay';

const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  'packages/review-engine/test/fixtures/trace-9100904020.json.gz')).toString()));
const b=playbackOf(trace,'dark_willow','zh') as Playback;
const cited='cast:dark_willow:bramble_maze:4';
const stops=coachStops({
  match_id:Number(b.match_id),hero:b.me,story:[{
    title:'荆棘迷宫',detail:'施放',evidence:[{clock:'03:08',refs:[cited],fact:'施放'}],
  }],
} as DeepReview,b);
function open(initialEvent?:string, bookmark:ReplayBookmark={}) {
  return renderHook(()=>useReplay(b,stops,188.9,'',bookmark,0,initialEvent));
}

afterEach(()=>{cleanup();vi.restoreAllMocks();});

describe('the camera and the chosen log row',()=>{
  it('returns to the actual cast on reload and after scrubbing a guided clip',()=>{
    expect(eventAt(b,188.9)?.ref).toBe('log:cast:83');
    expect(stops[0]?.t).toBe(188.9);
    const {result}=open();
    expect(result.current.shot).toMatchObject({eventRef:'log:cast:85',stop:0,time:188.9});
    act(()=>result.current.choose(0));
    act(()=>result.current.watch(false));
    act(()=>result.current.seek(190));
    act(()=>result.current.seek(188.9));
    const s=result.current.shot;
    expect(s).toMatchObject({frameAt:188.9,time:188.9,playing:false,stop:0});
    expect(eventAt(b,s.time,s.eventRef)?.ref).toBe('log:cast:85');
    act(()=>result.current.seek(188.9,true,'log:cast:83'));
    expect(result.current.shot.eventRef).toBe('log:cast:83');
  });
  it('round trips a deliberate choice and never borrows another second or a private ref',()=>{
    const url=(time:number|null, ref:string)=>new URL(shareReplay('https://dota2.ai',b,'zh',time,ref)).searchParams;
    expect(url(188.9,cited).get('event')).toBe('log:cast:85');
    expect(url(null,cited).has('event')).toBe(false);
    expect(url(189,cited).has('event')).toBe(false);
    expect(url(188.9,'private').has('event')).toBe(false);
    expect(open('log:cast:834').result.current.shot.eventRef).toBe('log:cast:85');
    const bookmark:ReplayBookmark={};
    const a=open('log:cast:83',bookmark);
    expect(a.result.current.shot.eventRef).toBe('log:cast:83');
    a.unmount();
    const back=open('log:cast:85',bookmark);
    expect(back.result.current.shot.eventRef).toBe('log:cast:83');
  });
  it('keeps the entire original tower layout visible to the frustum after a late start and rewind',()=>{
    vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
    const scene=new Scene(),board=battleBoard(scene,b,false,new Texture());
    const layers=scene.children.filter((o):o is InstancedMesh=>o instanceof InstancedMesh);
    expect(layers.length).toBeGreaterThan(2);
    const initial=layers.map(m=>m.instanceMatrix.array.slice());
    board.update(b.to);
    // First render after a late seek, when Three would lazily compute its bounds.
    layers.forEach(m=>{ if(!m.boundingSphere) m.computeBoundingSphere(); });
    expect(layers.at(-1)!.instanceMatrix.array).not.toEqual(initial.at(-1));
    board.update(20);
    layers.forEach((m,i)=>{
      expect(m.instanceMatrix.array).toEqual(initial[i]);
      const cached=m.boundingSphere!.clone();
      m.computeBoundingSphere();
      expect(m.boundingSphere!.equals(cached)).toBe(true);
    });
    board.dispose();
  });
});
