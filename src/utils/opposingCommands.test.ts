import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { opposingCommands } from '../../packages/review-engine/src/trace/tools/opposingCommands.js';
import { fitAudit, reviewToolkit } from '../../lib/agent/review/toolkit.js';
import { isUltimate, resolveRef } from '../../lib/agent/evidence.js';
import { capAbilityAuditCasts } from '../../lib/agent/consolidatedTools.js';

const load = (id:number) => linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-'+id+'.json.gz', import.meta.url),
)).toString()));
const tide = load(9091400302);
const beast = load(9100904020);
const audit = (trace:any, hero:string, ability:string) =>
  (reviewToolkit({trace,hero,lang:'zh',webSearch:null})!.runTool('ability_audit',{hero,ability}) as any);
const rows = (a:any,at:number) => a.casts.find((c:any)=>c.t===at)?.opposing_ult_or_bkb?.rows;

describe('opposing commands in an audited ultimate',()=>{
  it('separates casts before and after Enrage and preserves two different Enrages in one window',()=>{
    const a = audit(tide,'tidehunter','ravage');
    const enemy = (t:number) => rows(a,t).filter((r:any)=>r.hero==='ursa');
    expect(enemy(1337)).toEqual([{hero:'ursa',action:'ursa_enrage',clock:'22:15.9',earlier_by_s:1.1}]);
    expect(enemy(1741.2)).toEqual([{hero:'ursa',action:'ursa_enrage',clock:'29:03.0',later_by_s:1.8,audited_spell_cooling:true}]);
    expect(enemy(2519.8)).toMatchObject([{earlier_by_s:7.5},{later_by_s:11.5}]);
    expect(a.timing).toContain('cannot show proximity');
    expect(audit(tide,'tidehunter','anchor_smash').casts.every((x:any)=>!x.opposing_ult_or_bkb)).toBe(true);
  });

  it('shows a command by PA separately from the hero Roar actually targeted and reopens the exact evidence',()=>{
    const a = audit(beast,'beastmaster','primal_roar');
    for (const [t,target,gap] of [[1825.6,'necrolyte',9.1],[2007.4,'axe',10.1]] as const) {
      const row = a.casts.find((x:any)=>x.t===t);
      expect(row.target).toBe(target);
      expect(rows(a,t)).toContainEqual(expect.objectContaining({
        hero:'phantom_assassin',action:'item_black_king_bar',later_by_s:gap,audited_spell_cooling:true,
      }));
      const open = resolveRef(beast,row.ref,{hero:'beastmaster',lang:'zh'}) as any;
      expect(open.record.opposing_ult_or_bkb).toEqual(row.opposing_ult_or_bkb);
      expect(open.names).toMatchObject({item_black_king_bar:'黑皇杖',phantom_assassin:'幻影刺客'});
    }
    expect(rows(a,1647.4)).toContainEqual(expect.objectContaining({hero:'phantom_assassin',earlier_by_s:0.1}));
    expect(rows(a,1825.6)).toContainEqual(expect.objectContaining({hero:'venomancer',target:'sven'}));
  });

  it('accepts only positive records, preserving ties, boundaries, ambiguous bodies and unknown cooldowns',()=>{
    const h=beast.heroes.findIndex((x:any)=>x.key==='beastmaster'),key='beastmaster_primal_roar';
    const edge = beast.item_uses.find((r:any)=>r[0]===1834.7);
    const one = (at:number) => [at,...edge.slice(1)];
    const input={...beast,item_uses:[-12.1,-12,0,12,12.1].map(t=>one(100+t)),deaths:[],casts:[]};
    const check=(patch:any,ctx:any={isUltimate})=>opposingCommands({...input,...patch},h,key,ctx)(100);
    const strip=(patch:any)=>check(patch)?.rows.map((r:any)=>r.clock);
    expect(strip({})).toEqual(['1:28.0','1:40.0','1:52.0']);
    expect(check({})?.rows[1]).toEqual({hero:'phantom_assassin',action:'item_black_king_bar',clock:'1:40.0',same_tenth:true});
    expect(strip({deaths:[[101,edge[1],0]]})).toEqual(['1:28.0','1:40.0']);
    expect(strip({deaths:[[100,edge[1],0]]})).toBeUndefined();
    expect(check({item_uses:undefined})).toBeNull();
    expect(check({casts:null})).toBeNull();
    expect(check({deaths:undefined})).toBeNull();
    expect(check({deaths:[[null,edge[1],0]]})).toBeNull();
    expect(check({},{})).toBeNull();
    expect(check({heroes:[...beast.heroes,beast.heroes[h]]})).toBeNull();
    expect(check({heroes:[...beast.heroes,beast.heroes.find((x:any)=>x.key==='phantom_assassin')]})).toBeNull();
    expect(check({item_uses:Array.from({length:10},(_,i)=>one(100+i))})).toMatchObject({additional_pairs:4});
    const abilities=beast.abilities.map((x:any,i:number)=>i===h?{...x,[key]:{...x[key],cd:null}}:x);
    const a=audit({...beast,abilities},'beastmaster','primal_roar');
    const bkb=rows(a,1825.6).find((x:any)=>x.action==='item_black_king_bar');
    expect(bkb.later_by_s).toBe(9.1);
    expect(bkb).not.toHaveProperty('audited_spell_cooling');
  });

  it('retains the true total across both the row limit and the serialized tool budget',()=>{
    const result = audit(beast,'beastmaster','primal_roar');
    const first = capAbilityAuditCasts(result,8);
    const second = fitAudit(first,JSON.stringify(first).length-1);
    expect(first.casts).toHaveLength(8);
    expect(second.casts.length).toBeGreaterThan(0);
    expect(second.casts.length).toBeLessThan(8);
    expect(second.casts_truncated).toEqual({listed:second.casts.length,total:10,omitted:10-second.casts.length});
    expect(second.casts_total).toBe(10);
    expect(second.open_one_in_full).toContain('replay_query');
    expect(JSON.stringify(second).length).toBeLessThan(JSON.stringify(first).length-1);
    expect(fitAudit(second)).toBe(second);
  });
});
