import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { playbackOf } from '../../lib/agent/playback.js';
import { createAgentRouter } from '../../lib/agent/router.js';
import { buildScoreboard } from '../../lib/agent/scoreboard.js';
import type { CoachReport } from '../coach/types';
import { inkPaths, inkTrendData } from './inkTrendData';
import type { Playback } from './playback';

const source = () => linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url))).toString()));
const raw = JSON.parse(readFileSync(new URL('../fixtures/agent/match9100904020.scoreboard.json',import.meta.url),'utf8'));
const report = buildScoreboard(raw) as CoachReport;
const project = (trace:ReturnType<typeof source>, hero='beastmaster') => playbackOf(trace,hero,'zh') as Playback;

describe('Replay trends', () => {
  it('uses the real scoreboard from either perspective, with no gold invented for the final partial minute', () => {
    const board = project(source());
    expect(board.trends).toBeNull();
    const { rows, times } = inkTrendData(board,report)!;
    expect(rows.map(r => r.key)).toEqual(['income','kills']);
    expect(times).toHaveLength(44);
    expect(times.at(-1)).toBe(2551.2); // exact fort clock, scoreboard duration omits the fraction
    expect(rows[0].values[25]).toBe(3565);
    expect(rows[0].values.at(-1)).toBeNull();
    expect(rows[1].scores?.[31]).toEqual([34,34]);
    expect(rows[1].scores?.at(-1)).toEqual([43,51]);
    expect(rows[1].points.some(([second])=>second === 2203.2)).toBe(false); // Aegis
    expect(rows[1].points.some(([second])=>second === 376.5)).toBe(true); // creep
    const other = inkTrendData(project(source(),'axe'),report)!;
    expect(other.rows[0].values[25]).toBe(-3565);
    expect(other.rows[1].scores?.at(-1)).toEqual([51,43]);
  });

  it('keeps deaths separate from kills when team totals disagree or the board is stale', () => {
    const b = project(source());
    const stale = { ...report, match:{ ...report.match, id:9 } };
    expect(inkTrendData(b,stale)?.rows.map(r => r.key)).toEqual(['deaths']);
    const loss = inkTrendData(b)?.rows[0];
    expect(loss?.scores?.at(-1)).toEqual([51,43]);
    expect(loss?.values.at(-1)).toBe(-8);
    const win = inkTrendData(project(source(),'axe'))?.rows[0];
    expect(win?.scores?.at(-1)).toEqual([43,51]);
    expect(win?.values.at(-1)).toBe(8);
    const mismatch = { ...report, match:{ ...report.match, score:[52,43] as [number,number] } };
    expect(inkTrendData(b,mismatch)?.rows[1].scores?.at(-1)).toEqual([51,43]);
    expect(inkTrendData(b,mismatch)?.rows[1].key).toBe('deaths');
    expect(inkTrendData({ ...b, from:3 },report)).toBeNull();
    expect(inkTrendData(project({...source(),deaths:null}))).toBeNull();
  });

  it('uses exact XP samples and breaks a line at missing minutes instead of borrowing a neighbouring sample', () => {
    const g = source();
    for (const [i,s] of g.states.entries()) s.xp = Array.from({length:g.n},(_,n)=>g.heroes[i].team===3 ? n : 0);
    const unit = g.names.indexOf(g.heroes.find((h:{team:number})=>h.team===3).npc);
    g.gold = [[0,unit,1,222],[2,null,1,50]];
    g.states[0].xp[120 - g.t0] = null;
    const b = project(g);
    expect(b.trends?.gold?.lead.slice(0,5)).toEqual([0,222,222,null,null]);
    expect(b.trends?.xp?.slice(1,4)).toEqual([5*(60-g.t0),null,5*(180-g.t0)]);
    const xp = inkTrendData(b)!.rows[1];
    expect(xp.key).toBe('xp');
    expect(inkPaths(xp,0,b.to).line.match(/M/g)).toHaveLength(2);
    expect(project(g,'axe').trends?.xp?.[1]).toBe(-5*(60-g.t0));
    delete g.states[0].xp;
    expect(project(g).trends?.xp).toBeNull();
    g.gold = null;
    expect(project(g).trends).toBeNull();
    g.net_worth = g.heroes.map((h:{team:number})=>Array.from({length:43},(_,i)=>h.team===3?i*100:i*50));
    expect(project(g).trends?.gold?.kind).toBe('net_worth');
    expect(project(g).trends?.gold?.lead[1]).toBe(250);
  });

  it('exports XP only on the HTTP reader, leaving the model-facing scoreboard unchanged', async () => {
    const match = { ...raw, radiant_xp_adv:[0,null,80] };
    expect(buildScoreboard(match).timeline).not.toHaveProperty('radiant_xp_adv');
    const app = createRequire(import.meta.url)('express')();
    app.use(createAgentRouter({ service:{}, resolveClientIp:()=> '127.0.0.1', getMatchDetail:async()=>match }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening',resolve));
    try {
      const res = await fetch('http://127.0.0.1:'+(server.address() as AddressInfo).port+'/api/agent/9100904020/scoreboard');
      expect(res.status).toBe(200);
      const payload = await res.json() as CoachReport;
      expect(payload.timeline?.radiant_xp_adv).toEqual([0,null,80]);
    } finally {
      await new Promise(resolve=>server.close(resolve));
    }
  });
});
