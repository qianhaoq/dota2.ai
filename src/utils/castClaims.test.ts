import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames, runTraceTool } from '../../packages/review-engine/src/trace/index.js';
import { reviewToolkit, verifyReview } from '../../lib/agent/deepReview.js';
import { recordsAtClock } from '../../lib/agent/review/verify.js';
import { resolveRef } from '../../lib/agent/evidence.js';
import { buildMatchBrief, earlyDeathWindows } from '../../lib/agent/matchBrief.js';

function fixture(id: string) {
  const path = new URL('../../packages/review-engine/test/fixtures/trace-' + id + '.json.gz', import.meta.url);
  return linkHeroNames(JSON.parse(gunzipSync(readFileSync(path)).toString()));
}
const tide = fixture('9091400302'), beast = fixture('9100904020');
const hero = 'tidehunter', ability = 'kraken_shell';
const shell = (trace: any) => runTraceTool(trace, 'ability_audit', {hero, ability}, {perspective:hero}) as any;
const roar = (trace: any) => runTraceTool(trace, 'ability_audit', {hero:'beastmaster', ability:'primal_roar'}, {perspective:'beastmaster'}) as any;

describe('replay evidence for overlapping counts and actions', () => {
  it('counts the killer on each individual death and recomputes the same summary on open', () => {
    const a = shell(tide);
    expect(a.casts_total).toBe(5);
    expect(a.note).toMatch(/off cooldown 0\.5s.+prior 12s.+Castability is unconfirmed/);
    expect(a.note).not.toContain('off-cooldown and affordable');
    expect(a.deaths_with_it_ready_and_not_cast_total).toBe(8);
    expect(a.ready_unused_deaths_by_killer).toEqual({ursa:7, hoodwink:1});
    expect((resolveRef(tide,a.ref,{hero,lang:'zh'}) as any).record.ready_unused_deaths_by_killer)
      .toEqual(a.ready_unused_deaths_by_killer);
    for (const [k,n] of Object.entries(a.ready_unused_deaths_by_killer)) {
      expect(a.deaths_with_it_ready_and_not_cast.filter((r:any) => r.killer === k)).toHaveLength(n as number);
    }
    expect(shell({...tide, states:tide.states.map((s:any) => ({...s,mana_peak:undefined}))}).ready_unused_deaths_by_killer).toBeNull();
    const noCD = structuredClone(tide);
    delete noCD.abilities[0][a.ability].cd;
    expect(shell(noCD).ready_unused_deaths_by_killer).toBeNull();
    expect(shell({...tide,casts:undefined}).ready_unused_deaths_by_killer).toBeUndefined();
  });

  it('separates casts on an immune target from prior casts elsewhere, without inferring reach or intent', () => {
    const [group] = roar(beast).immunity_window_examples;
    expect((resolveRef(beast,group.ref,{hero:'beastmaster',lang:'zh'}) as any).record.watching).toEqual(group.watching);
    const rows = group.examples;
    expect(rows.map((r:any) => [r.clock,r.watched.last_cast?.target,r.watched.cast_on_this_hero_during?.[0].clock])).toEqual([
      ['22:04','phantom_assassin',undefined],['27:27',undefined,'27:27'],
      ['30:34','necrolyte',undefined],['33:37','axe',undefined],['37:51',undefined,'37:56'],
    ]);
    for (const row of rows) {
      const proof = resolveRef(beast,row.ref,{hero:'beastmaster',lang:'zh'}) as any;
      expect(proof.record).toMatchObject(row);
    }
    expect(roar({...beast, modifiers:undefined,controls:undefined}).immunity_window_examples).toBeNull();
    const gone = structuredClone(beast);
    delete gone.abilities[gone.heroes.findIndex((h:any)=>h.key==='beastmaster')].beastmaster_primal_roar.cd;
    expect(roar(gone).immunity_window_examples).toBeNull();
    expect(roar({...beast,casts:undefined}).immunity_window_examples).toBeUndefined();
  });

  it('suggests one copy of a tied cast but preserves an unseen, unrelated or differently timed window',()=>{
    const a = roar(beast);
    const rows = a.immunity_window_examples[0].examples;
    const [window,cast] = [rows[1],a.casts[5]];
    const refs = (input:any) => verifyReview({verdict:'Check the play.'},[input]).refs;
    const hint = (other='other') => ({kind:'moment',text:'27:27 (not in '+other+')'});
    const all = refs(a);
    expect(all.has(window.ref)).toBe(true);
    expect(all.has(cast.ref)).toBe(true);
    expect(recordsAtClock(hint(),all)).toEqual([cast.ref]);
    expect(recordsAtClock(hint(cast.ref),all)).toEqual([window.ref]);
    expect(recordsAtClock(hint(),refs({...a,casts:[]}))).toEqual([window.ref]);
    const distinct = refs({...a,casts:[{...cast,row:cast.row+1}]});
    expect(recordsAtClock(hint(),distinct)).toEqual(expect.arrayContaining([window.ref,cast.ref]));
    expect(recordsAtClock({kind:'moment',text:'30:34 (not in other)'},all)).toContain(rows[2].ref);
  });

  it('links the last credit in this life and window, never an action from a different seat or the future', () => {
    const ctx = {perspective:hero,lang:'zh'};
    const first = (trace:any) => (runTraceTool(trace,'death_context',{hero},ctx) as any).deaths[0];
    const d = first(tide);
    expect(d.last_creep_credit_in_window).toEqual({t:257.9,clock:'4:17',kind:'lane',seconds_before:3.5});
    expect((resolveRef(tide,d.ref,{hero,lang:'zh'}) as any).record.last_creep_credit_in_window).toEqual(d.last_creep_credit_in_window);
    expect((earlyDeathWindows(tide,buildMatchBrief(tide,hero,ctx),ctx) as any)[0].last_credit).toEqual(d.last_creep_credit_in_window);
    const who = tide.names.indexOf(tide.heroes[0].npc);
    const extra = [[d.t,who,'l'],[d.t+1,who,'n'],[d.t-1,who+1,'d'],[d.t-18,who,'l']];
    expect(first({...tide,creep_kills:extra}).last_creep_credit_in_window).toBeNull();
    expect(first({...tide,creep_kills:undefined}).last_creep_credit_in_window).toBeNull();
    expect(first({...tide,creep_kills:[...extra,...tide.creep_kills].reverse()}).last_creep_credit_in_window).toEqual(d.last_creep_credit_in_window);
  });
});

describe('spoken claims respect the scope of a visible audit', () => {
  async function check(lang:string, title:string, verdict = '', edit:(r:any)=>any = r=>r) {
    const kit = reviewToolkit({trace:tide,hero,lang})!;
    const a = await kit.runTool('ability_audit', {hero,ability}) as any;
    const review = {verdict,findings:[{title,claim:title,evidence:[{refs:[a.ref],fact:title}]}]};
    return verifyReview(review,[kit.context, edit(a)].filter(Boolean));
  }
  const plays = (v:any) => v.problems.filter((p:any)=>p.kind==='play');
  it('checks the opening sentence even when the item timing appears in another clause', async () => {
    const first = await check('zh', '看这次贴身。', '熊战士先跳过来，幽魂权杖到 41:46 才到手，海妖外壳 8 次可放没放，附近又没人能接。');
    expect(plays(first)).toContainEqual(expect.objectContaining({where: 'verdict', text: expect.stringContaining('counts 8 deaths')}));
    const corrected = await check('zh', '看这次贴身。', '熊战士先跳过来，幽魂权杖到 41:46 才到手。先看他跳过来时你能不能按海妖外壳。');
    expect(plays(corrected)).toEqual([]);
  });
  it.each([
    ['zh','幽魂权杖到 41:46 才到手，海妖外壳 8 次可放没放，站位也常在队友够不到的地方。'],
    ['zh','海妖外壳八次阵亡前都能按却没按。'],
    ['en','Kraken Shell was castable but unused before 8 deaths.'],
    ['ru','Ты точно мог применить Kraken Shell перед 8 смертями.'],
    ['es','Podías lanzar Kraken Shell antes de las 8 muertes.'],
  ])('keeps the cooldown count distinct from confirmed opportunities in %s',async(lang,line)=>{
    const result=await check(lang,line);
    expect(result.unsupported.findings.has(0)).toBe(true);
    expect(plays(result)).toContainEqual(expect.objectContaining({where:'finding',text:expect.stringMatching(/audit:tidehunter:kraken_shell counts 8 .*does not establish castability/)}));
    for (const edit of [()=>null,(r:any)=>({...r,hero:'rubick'}),(r:any)=>({...r,ability_names:{}}),
      (r:any)=>({...r,deaths_with_it_ready_and_not_cast_total:null}),(r:any)=>({...r,manual_casts_total:1})]) {
      expect(plays(await check(lang,line,'',edit))).toEqual([]);
    }
  });
  it.each([
    ['zh','海妖外壳 8 次阵亡前冷却已好，没有施放记录。'],
    ['zh','不能说海妖外壳 8 次可放没放。'],
    ['zh','海妖外壳八次可放没放？'],
    ['zh','海妖外壳 8 次可放没放，这个说法并不成立。'],
    ['zh','海妖外壳 8 次可放没放，这句话不对。'],
    ['zh','海妖外壳 2 次能按却没按。'],
    ['en','Kraken Shell was off cooldown before 8 deaths.'],
    ['en','You could have cast Kraken Shell at 8:12.'],
    ['ru','Kraken Shell не был на перезарядке перед 8 смертями.'],
    ['es','¿Podías lanzar Kraken Shell antes de las 8 muertes?'],
  ])('retains factual, limited and uncertain readings in %s: %s',async(lang,line)=>{
    expect(plays(await check(lang,line))).toEqual([]);
  });
  it('prevents a total of eight from silently becoming eight deaths to the same hero', async()=>{
    const result = await check('zh','海妖外壳的主动一次没用','跳刀晚了，和八次死在熊战士手上时海妖外壳都亮着没开。');
    expect(result.hardOk).toBe(false);
    expect(result.unsupported.findings.has(0)).toBe(true);
    expect(plays(result)).toContainEqual(expect.objectContaining({where:'finding',text:expect.stringMatching(/records 5 casts/)}));
    expect(plays(result)).toContainEqual(expect.objectContaining({where:'verdict',text:expect.stringMatching(/7 of 8.+ursa/)}));
    expect(plays(await check('zh','海妖外壳要早开','7 次死在熊战士手上时海妖外壳都亮着没开。'))).toEqual([]);
    expect(plays(await check('en','Hold the spell','You died to Ursa 8 times with Kraken Shell ready but unused.'))[0].text).toMatch(/7 of 8/);
  });
  it.each([['zh','这局你一次都没开海妖外壳'],['en','You never used Kraken Shell.'],
    ['ru','Ты ни разу не использовал Kraken Shell.'],['es','Nunca usaste Kraken Shell.']])('contradicts a blanket claim in %s only with visible evidence', async(lang,line)=>{
    expect(plays(await check(lang,line))[0].text).toContain('5 casts');
    for (const edit of [()=>null,(r:any)=>({...r,hero:'rubick'}),(r:any)=>({...r,casts_total:null}),
      (r:any)=>({...r,manual_casts_total:0}),(r:any)=>({...r,ability_names:{}})]) {
      expect(plays(await check(lang,line,'',edit))).toEqual([]);
    }
  });
  it.each([['zh','这波海妖外壳一次没开'],['zh','三次阵亡时海妖外壳没用上'],['zh','海妖外壳一次没用好'],
    ['zh','队友一次都没开海妖外壳'],['zh','海妖外壳一次没用？'],['zh','海妖外壳在对线时一次也没按。'],
    ['en','You never used Kraken Shell against Ursa.'],['en','After 23:55 you never used Kraken Shell.'],
    ['ru','Ты ни разу не использовал Kraken Shell на линии.'],['es','Nunca usaste Kraken Shell en esa pelea.']])('preserves limited or uncertain statements — %s %s',async(lang,line)=>{
    expect(plays(await check(lang,line))).toEqual([]);
  });
});
