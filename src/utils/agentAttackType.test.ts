import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { linkHeroNames } from '../../packages/review-engine/src/trace/index.js';
import { reviewToolkit, verifyReview } from '../../lib/agent/deepReview.js';
import { storyOf, verifyText } from '../../lib/agent/review/verify.js';

const trace=linkHeroNames(JSON.parse(gunzipSync(readFileSync(
  new URL('../../packages/review-engine/test/fixtures/trace-9100904020.json.gz',import.meta.url)
)).toString()));
const hero='beastmaster';
const kit=reviewToolkit({trace,hero,lang:'zh'})!;
const ctx=kit.context;
const brief=kit.matchBrief()!;
const bad='对面是 PA+剧毒，队友不在，别去和两个远程硬换血。';
const story=(detail:string)=>[{title:'对线',detail,evidence:[{fact:'对线幻影刺客和剧毒术士。',refs:['lane:beastmaster']}]}];
const attacks=(text:string,sources:any[]=[ctx,brief])=>verifyReview({verdict:text,findings:[]},sources)
  .problems.filter(p=>!p.soft && p.kind==='play' && p.text.startsWith('Base attacks'));

describe('base attacks available to this review',()=>{
  it('provides the same base class as draft_report from every seat, with unknowns left open',()=>{
    for(const {key} of trace.heroes) {
      const reader=reviewToolkit({trace,hero:key,lang:'en'})!;
      const draft:any=reader.runTool('draft_report',{hero:key});
      const rows=[...draft.lineups.my_team,...draft.lineups.enemy];
      expect(rows).toHaveLength(10);
      expect(reader.context.base_attack_type).toEqual(Object.fromEntries(rows.map(r=>[r.hero,r.attack_type])));
    }
    expect(ctx.base_attack_type).toMatchObject({phantom_assassin:'melee',venomancer:'ranged'});
    const missing=structuredClone(trace);
    missing.heroes[0].key='unrecognized_hero';
    expect(reviewToolkit({trace:missing,hero,lang:'zh'})!.context.base_attack_type.unrecognized_hero).toBeNull();
  });
  it('drops the unsupported story even if the underlying lane evidence was correct',()=>{
    const check=(detail:string)=>{
      const beats=story(detail);
      const result=verifyReview({verdict:'对线',findings:[],story:beats},[ctx,brief,kit.runTool('lane_report',{hero})]);
      return storyOf(beats,result.problems,result.refs);
    };
    expect(attacks(bad)).toHaveLength(1);
    expect(check(bad)).toEqual([]);
    expect(check('剧毒能远程点你，幻刺也能用飞镖耗血。')).toHaveLength(1);
  });
  it('does not infer a pair from a missing or different lane, attack type or side',()=>{
    expect(attacks(bad,[ctx])).toEqual([]);
    for(const enemy of [null,[],['venomancer'],['mirana','venomancer'],['venomancer','phantom_assassin','mirana']]) {
      expect(attacks(bad,[ctx,{...brief,lanes_at_10:[{my_team:[hero],enemy}]}])).toEqual([]);
    }
    for(const player of [
      {...ctx,base_attack_type:undefined},
      {...ctx,base_attack_type:{...ctx.base_attack_type,phantom_assassin:null}},
      {...ctx,hero_sides:undefined},
      {...ctx,hero_sides:{...ctx.hero_sides,phantom_assassin:null}},
      {...ctx,hero_names:{...ctx.hero_names,venomancer:null}},
    ]) expect(attacks(bad,[player,brief])).toEqual([]);
  });
  it.each([
    ['zh','PA 和剧毒都是远程。','幻影刺客和斧王都是近战。'],
    ['en','PA and Venomancer are both ranged heroes.','Mirana and Venomancer are both ranged heroes.'],
    ['ru','PA и Venomancer — два героя дальнего боя.','Axe и PA — оба героя ближнего боя.'],
    ['es','PA y Venomancer son dos héroes a distancia.','Mirana y Venomancer son dos héroes a distancia.'],
  ] as const)('checks clear statements in %s in review and follow-up', (lang,wrong,ok)=>{
    const reader=reviewToolkit({trace,hero,lang})!;
    expect(attacks(wrong,[reader.context])).toHaveLength(1);
    expect(attacks(ok,[reader.context])).toEqual([]);
    expect(JSON.stringify(verifyText(wrong,[reader.context]))).toContain('Base attacks');
    expect(JSON.stringify(verifyText(ok,[reader.context]))).not.toContain('Base attacks');
  });
  it('distinguishes spells, trading at range, hypotheticals and ambiguous actors',()=>{
    for(const text of [
      'PA+剧毒能远程耗血。','PA 与剧毒的两个远程技能。','PA 和剧毒不是双远。','PA 和剧毒都是远程吗？',
      '对面是 PA+剧毒，换线后别跟两个远程换血。','PA 加剧毒，两个人都能远程消耗。',
      'PA 和剧毒打两个远程兵。','PA 和剧毒都是远程英雄的目标。','PA 和斯温是两个远程。',
      'PA 和剧毒是近战、远程各一名。','PA + 剧毒是近战、远程搭配。',
      'PA 和剧毒都是远程，这个判断是错的。','对面是 PA+剧毒，若其他路出现双远，别跟两个远程换血。',
      '对面是 PA+剧毒，等对方中单也到场后，别去和两个远程硬换血。',
      '别以为 PA 和剧毒都是远程，关键是躲飞镖和毒刺。',
      '对面是 PA+剧毒，别把这当成和两个远程硬换血，注意飞镖。',
      '对面是 PA+剧毒，这条线和两个远程对拼不同。','对面是 PA+剧毒，别按和两个远程硬换血的节奏打。',
      'Never assume PA and Venomancer are both ranged heroes.',
      'Ошибочно считать, что PA и Venomancer — два героя дальнего боя.',
      'Es un error pensar que PA y Venomancer son dos héroes a distancia.',
      'Terrorblade and Venomancer are both ranged in demon form.',
      'PA and Venomancer are both ranged threats.','If PA and Veno are both ranged, wait.',
      'PA y Veno no son dos héroes a distancia.','PA и Veno не герои дальнего боя.',
    ]) expect(attacks(text),text).toEqual([]);
    const player={...ctx,hero_names:{troll_warlord:'巨魔战将',venomancer:'剧毒术士'},
      hero_sides:{troll_warlord:'enemy',venomancer:'enemy'},base_attack_type:{troll_warlord:'ranged',venomancer:'ranged'}};
    expect(attacks('巨魔战将和剧毒术士都是近战。',[player])).toEqual([]);
    expect(attacks('PA 和剧毒都是近战。')).toHaveLength(1);
    expect(attacks('PA 和剧毒是双远。')).toHaveLength(1);
    expect(attacks('PA+剧毒是双远组合。')).toHaveLength(1);
    expect(attacks('不朽尸王和兽王都是远程。')).toHaveLength(1);
  });
  it('checks a definite premise separately from the advice that follows',()=>{
    for(const text of [
      '对面是 PA+剧毒，尸王不在，别跟两个远程硬换血。',
      '对面是 PA+剧毒，下次别跟两个远程硬换血。',
      'PA and Venomancer are both ranged heroes, do not trade with them.',
      'PA и Venomancer — два героя дальнего боя, не разменивайся с ними.',
      'PA y Venomancer son dos héroes a distancia, no intercambies golpes.',
    ]) expect(attacks(text),text).toHaveLength(1);
    expect(attacks('对面是 PA+剧毒，米拉娜来了，别跟两个远程硬换血。')).toEqual([]);
  });
});
