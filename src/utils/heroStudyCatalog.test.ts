import {readFileSync} from 'node:fs';
import {beforeAll,describe,expect,it} from 'vitest';
import {openAtlas} from '../../scripts/hero-study-atlas.mjs';
import {publicationRoot} from '../../scripts/hero-study-audit.mjs';
import {catalogPage,catalogProjection,reciprocal} from '../../scripts/hero-study-catalog.mjs';

const notes=JSON.parse(readFileSync(new URL('../../docs/research/hero-notes-7.42a.json',import.meta.url),'utf8'));

describe('same replay from the other side of a lane',()=>{
  let source:ReturnType<typeof openAtlas>;
  beforeAll(()=>{source=openAtlas(publicationRoot,notes);},5000);
  it('requires both laners and each period including pre-horn, even when overall totals would agree',()=>{
    const zero=[0,0,0,0,0,0,0];
    const line=(v:number)=>[[v,0,0,0,0,0,0],...Array(10).fill(zero)];
    const a={match:123,enemies:['lion'],byMinute:line(1)};
    const b={match:123,enemies:['axe'],byMinute:line(-1)};
    const ok=(other:unknown)=>reciprocal(a,'axe',other,'lion');
    expect(ok(b)).toBe(true);
    expect(ok(null)).toBe(false);
    expect(ok({...b,match:456})).toBe(false);
    expect(ok({...b,enemies:['slark']})).toBe(false);
    expect(ok({...b,byMinute:null})).toBe(false);
    expect(ok({...b,byMinute:b.byMinute.slice(0,10)})).toBe(false);
    expect(ok({...b,byMinute:[[-1,null,0,0,0,0,0],...Array(10).fill(zero)]})).toBe(false);
    expect(ok({...b,byMinute:[[0,-1,0,0,0,0,0],...Array(10).fill(zero)]})).toBe(false);
    expect(ok({...b,byMinute:[zero,...line(-1).slice(0,10)]})).toBe(false);
  });

  it('links both audited seats, keeps missing matchups open and preserves the separate item clocks',()=>{
    const data=source.build(false);
    const projected=catalogProjection(data);
    const rows=projected.heroes as any[];
    const samples=rows.flatMap(h=>h.examples);
    expect(rows).toHaveLength(128);
    expect(samples).toHaveLength(384);
    expect(samples.filter(r=>r.marks)).toHaveLength(368);
    expect(samples.filter(r=>!r.byMinute).every(r=>!r.split&&!r.marks&&!r.peers)).toBe(true);
    const find=(k:string,n:number)=>rows.find(h=>h.hero===k).examples.find((s:any)=>s.match===n);
    const matches=new Set<number>();
    let links=0;
    for(const row of rows)for(const r of row.examples){
      for(const foe of r.peers??[]){
        const other=find(foe,r.match);
        if(!other?.peers.includes(row.hero)||!other.enemies.includes(row.hero))throw Error('unpaired '+r.match);
        matches.add(r.match);
        links++;
      }
    }
    expect(matches.size).toBe(37);
    expect(links).toBe(122);
    const sk=find('sand_king',9184626878);
    expect(sk.peers).toEqual(['queen_of_pain']);
    expect(sk.values.slice(5,7)).toEqual([-39,91]);
    expect(sk.byMinute[7]).toEqual([236,0,-60,0,0,-46,0]);
    expect(sk.actions).toContainEqual([1053,'item_cyclone',1303.9,'crystal_maiden']);
    expect(sk.periods[1][0]).toBe(2254);
    expect(sk.place[1]).toEqual(['enemy_top_lane',79]);
    expect(()=>catalogProjection({...data,snapshot:'other'})).toThrow(/audit differ/);
  });

  it('keeps handwritten text inert and leaves private preview links out of the portable guide',()=>{
    const payload={heroes:[{question:'</script><img src=x>'}],dict:{}};
    const output=catalogPage(payload,[],false);
    expect(output).not.toContain(payload.heroes[0].question);
    expect(output).toContain('\\u003c/script>');
    expect(output).not.toMatch(/<!-- [A-Z]+ -->|index\.html|cases-blind\.html|acceptance\.md|\.csv"/);
    expect(output).toContain('"whole":false');
    expect(catalogPage(payload,[],true,true)).toContain('index.html#duel');
  });
});
