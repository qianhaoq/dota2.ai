import {describe, expect, it} from 'vitest';
import {material} from '../../scripts/eval-coach-material.mjs';
import {projection,type Question} from '../../evals/coach/reading';
import deck from '../../evals/coach/cases.json';
import {activeControl,positionAt,sampleAt} from '../studio/playback';

const data=material();
const study=(id:string,cue?:number,unlock=false)=>{
  const c=deck.find(v=>v.id===id)! as Question;
  return projection(data.boards[String(c.match)],{...c,cue},unlock);
};

describe('what the reader can check before the outcome',()=>{
  it('gives each question just its own source, and ships the public projection without raw identity data',()=>{
    for(const c of deck)expect(data.boards[String(c.match)]||data.tables[c.id],c.id).toBeTruthy();
    expect(JSON.stringify(data)).not.toMatch(/"(?:account_id|steamid|personaname|chat|player_name|api_key|verdict|answers|criteria|offset)":/i);
    expect(data.tables.D08[0].rows).toEqual([['斯温',1496,2015,1180],['幻刺',1980,1238,4231]]);
    expect(data.tables.D09).toBeUndefined();
    expect(data.tables.D10[0].rows.map(([clock])=>clock)).toEqual(['32:18.2','32:18.7']);
    expect(data.tables.D14.map(t=>t.rows.find(([k])=>k==='暗杀')?.[2])).toEqual(['20.3%','23.2%','83%']);
    expect(data.tables.D15[0].rows).toHaveLength(3);
    expect(data.tables.D19[1].rows[10]).toEqual(['10:00',44,3165,2612,-921]);
    expect(data.tables.D20).toHaveLength(1);
  });
  it('removes the next interpolation sample and all later events, preserving the exact current cast',()=>{
    const b=study('D04');
    expect(b.to).toBe(1647.4);
    expect(b.events.some(e=>e.t===1647.4&&e.key==='beastmaster_primal_roar')).toBe(true);
    expect(b.events.every(e=>e.t<=b.to)).toBe(true);
    expect(b.heroes.every(u=>u.samples.length===1648)).toBe(true);
    expect(study('D04',undefined,true).events.some(e=>e.t===1658.2&&e.kind==='death')).toBe(true);
    expect(study('D24').to).toBe(490);
    expect(study('D24',940).to).toBe(940);
    expect(study('D24',940).events.some(e=>e.t>940)).toBe(false);
  });
  it('keeps the missing sample isolated, including after unsealing, without damaging other problems',()=>{
    const masked=study('D13',undefined,true);
    const i=masked.heroes.findIndex(h=>h.hero==='phantom_assassin');
    expect(positionAt(masked,i,2515)).toBeNull();
    expect(positionAt(masked,i,2515.9)).toBeNull();
    expect(positionAt(masked,i,2516)).not.toBeNull();
    expect(positionAt(study('D07'),i,2515)).not.toBeNull();
  });
  it('switches the tower and hero sides together and keeps the unit status at the new stop',()=>{
    const night=study('D24',940);
    const slark=study('D25',942);
    expect(slark.home).not.toBe(night.home);
    expect([night,slark].map(b=>b.heroes.filter(u=>u.side==='me').map(u=>u.hero))).toEqual([['night_stalker'],['slark']]);
    const i=slark.heroes.findIndex(h=>h.side==='me');
    expect(night.heroes[i].side).toBe('enemy');
    expect(sampleAt(slark,i,942)?.[6]).toBe(11);
    expect(activeControl(slark.heroes[i],942)).toContain('silenced');
    const tower=night.events.find(e=>e.kind==='building')!;
    expect(tower.side).toBeDefined();
    expect(slark.events.find(e=>e.ref===tower.ref)?.side).toBe(tower.side==='ally'?'enemy':'ally');
    expect(()=>projection(night,deck[0],false)).toThrow(/seat/);
  });
});
