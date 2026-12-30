import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { namesIn, resolveRef } from '../../../lib/agent/evidence.js';
import { linkHeroNames } from '../../../packages/review-engine/src/trace/index.js';
import { EvidenceGlance } from './EvidenceGlance';
import { readerRecord } from './shared';
import { EvidenceRecordView } from '../EvidenceCard';

const trace = linkHeroNames(JSON.parse(gunzipSync(readFileSync(new URL(
  '../../../packages/review-engine/test/fixtures/trace-9100904020.json.gz', import.meta.url,
))).toString()));

function card(ref: string, lang: 'zh' | 'en' | 'ru' | 'es' = 'zh', src = trace, change: object = {}) {
  const data: any = resolveRef(src, ref, { hero: 'beastmaster', lang });
  expect(data).toBeTruthy();
  // As with a real response, supply localized names for any additional
  // hero keys introduced only by a synthetic case.
  const body = { ...data, names: { ...data.names, ...namesIn(change, lang) }, record: { ...data.record, ...change } };
  return renderToStaticMarkup(<EvidenceRecordView data={body} lang={lang} />);
}

describe('the player’s perspective on an economic snapshot', () => {
  const match = JSON.parse(readFileSync(new URL('../../fixtures/agent/match9100904020.scoreboard.json', import.meta.url), 'utf8'));
  const from = (ref: string) => resolveRef(trace, ref, {hero:'beastmaster', lang:'zh', match}) as any;
  const asText = (data: any, lang: 'en'|'zh'|'ru'|'es' = 'zh') =>
    renderToStaticMarkup(<EvidenceRecordView data={data} viewer="beastmaster" lang={lang} />).replace(/<[^>]*>/g, '');

  it('separates engagement and first death from gold, with the same sign across all three subjects', () => {
    for (const actor of ['beastmaster','sven','axe']) {
      for (const ref of ['fights:'+actor+':11','state:'+actor+':1811','decision:'+actor+':33']) {
        const data = from(ref);
        const source = structuredClone(data.record);
        const view = readerRecord(data);
        expect(source.gold_sample.ahead).toBe(actor === 'axe' ? 'my_team' : 'enemy');
        expect(view.gold_sample.ahead).toBe('enemy');
        expect(view.my_team_gold_lead).toBe(-745);
        expect(asText(data)).toContain('30 分钟 · 我方经济落后 745');
        expect(asText(data)).not.toContain('领先 -');
        if (data.kind === 'fights') {
          expect(asText(data)).toContain('参团站位 30:11 · 首个阵亡 30:26');
          const glance = renderToStaticMarkup(<EvidenceGlance data={data} lang="zh" />);
          expect(glance).toContain('30 分钟 · 我方经济落后 745');
        } else if (data.kind === 'state') {
          expect(view.my_team.heroes.map((x:any) => x.hero)).toContain('beastmaster');
        } else {
          expect(view.deaths).toEqual({ my_team:5, enemy:3 });
          expect(view.items).toEqual(from('decision:beastmaster:33').record.items);
        }
        if (actor !== 'beastmaster') {
          expect(asText({...data, subject_side:undefined})).not.toContain('经济落后');
          expect(asText({...data, subject_side:null})).not.toContain('经济领先');
        }
        expect(data.record).toEqual(source);
      }
    }
  });

  it('describes the measured quantity and the leading team without implying an exact second', () => {
    const overview = asText(from('fight:3'));
    expect(overview).toContain('6 分钟 · 我方经济落后 2,585');
    expect(overview).toContain('两分钟后 · 8 分钟');
    expect(asText(from('fights:beastmaster:3'))).toContain('5 分钟 · 我方经济落后 1,654');
    const d = from('state:beastmaster:1811');
    for (const [lang,expected] of [
      ['en','Min 30 · Your team trails by 745 in gold'],
      ['ru','30 мин · Ваша команда отстаёт по золоту на 745'],
      ['es','Min 30 · Tu equipo va 745 por detrás en oro'],
    ] as const) expect(asText(d,lang)).toContain(expected);
    d.record.gold_sample.source='replay_net_worth';
    expect(asText(d)).toContain('30 分钟 · 我方净资产落后 745');
    expect(asText(d)).not.toContain('30:00');
    d.record.my_team_gold_lead=0;
    expect(asText(d)).toContain('净资产持平');
    d.record.my_team_gold_lead=2475;
    d.record.gold_sample.source='replay_gold_log';
    expect(asText(d)).toContain('我方累计收入领先 2,475');
    d.record.my_team_gold_lead=null;
    expect(asText(d)).not.toContain('我方累计收入');
  });
});

describe('what the replay inspector shows the player', () => {
  it('keeps charges, a recorded use, and post-cast mana samples distinct in each language',()=>{
    const ref='death:beastmaster:4';
    const timers={item:'magic_wand',charges:5,cooldown_left_at_death:9,last_use_in_window:'8:21'};
    const cast={clock:'8:16',ability:'beastmaster_summon_razorback',mana_cost:60,first_sample:'8:18',last_sample:'8:26',
      peak_sampled_mana:64,costs_above_sampled_mana:[{ability:'beastmaster_wild_axes',min_mana_cost:65}]};
    const line=(lang:'en'|'zh'|'ru'|'es',timer:object,after:object|null)=>{
      const body=card(ref,lang,trace,{charge_item_cooldowns:[timer],after_last_cast:after});
      return body.split('class="ag-death-resources">')[1]?.split('</div>')[0]?.replace(/<[^>]*>/g,'');
    };
    for(const lang of ['en','zh','ru','es'] as const){
      const text=line(lang,timers,cast);
      expect(text).toContain('8:21');
      expect(text).toContain('8:18–8:26');
      expect(text).toContain('64');
      expect(text).toContain('65');
      expect(text).toContain(({en:'cooldown',zh:'冷却',ru:'готовности',es:'recarga'})[lang]);
    }
    expect(line('zh',{...timers,last_use_in_window:null},null)).not.toContain('按过');
    expect(line('zh',{...timers,charges:null},{...cast,peak_sampled_mana:null})).toBeUndefined();
    expect(card(ref)).not.toContain('ag-death-resources');
  });

  it('does not blame a defender for missing position samples', () => {
    const t = linkHeroNames(structuredClone(trace));
    delete t.states[0].y;
    const data = resolveRef(t,'sieges:axe:7',{hero:'axe',lang:'zh'}) as any;
    const html = renderToStaticMarkup(<EvidenceRecordView data={data} viewer="axe" lang="zh" />);
    expect(html).not.toContain('你不在附近');
    expect(html).not.toContain('守方在附近 2');
    expect(html).toMatch(/录像确认在附近.*剧毒/);
    expect(html).toMatch(/位置未知.*斧王/);
    for (const [lang, seen, unknown] of [
      ['en', 'Seen nearby in the replay', 'position not known'],
      ['ru', 'На повторе видны рядом', 'позиция неизвестна'],
      ['es', 'Cerca según la repetición', 'posición desconocida'],
    ] as const) {
      const markup = card('sieges:axe:7', lang, t);
      expect(markup).toContain(seen);
      expect(markup).toContain(unknown);
    }
  });

  it('labels the defending side of farm objectives from the viewer and keeps missing counts unknown',()=>{
    const mine=card('farm:beastmaster:b4');
    expect(mine).toMatch(/站位采样 · 25:05.*对方存活.*4.*靠近我方的敌人.*is-enemy.*斧王/);
    expect(mine).toMatch(/距兽王.*站位采样.*25:05.*天怒法师<\/th><td>507<\/td>.*斯温<\/th><td>14579<\/td>/);
    expect(card('farm:sven:b4')).toMatch(/距斯温.*兽王<\/th><td>14579<\/td>/);
    expect(card('farm:beastmaster:b4','zh',trace,{positions_from_me_at_fall:null})).not.toContain('距兽王');
    expect(card('farm:sven:b4')).toContain('对方存活');
    const other=resolveRef(trace,'farm:axe:b4',{hero:'beastmaster',lang:'zh'}) as any;
    expect(other.subject_side).toBe('enemy');
    const enemy=card('farm:axe:b4');
    expect(enemy).toMatch(/距斧王.*不朽尸王<\/th><td>13409<\/td>/);
    expect(enemy).toMatch(/我方存活.*1.*靠近敌人的队友.*没有人/);
    expect(enemy).not.toContain('对方存活');
    const sparse=card('farm:axe:b4','zh',trace,{enemy_heroes_alive:null,enemy_heroes_near_your_team:null});
    expect(sparse.match(/不清楚/g)).toHaveLength(2);
    const historic=renderToStaticMarkup(<EvidenceRecordView data={{...other,subject_side:undefined}} viewer="beastmaster" lang="zh"/>);
    expect(historic).toContain('31:35');
    expect(historic).not.toMatch(/我方存活|对方存活|没有人/);
  });
  it('distinguishes whole-second distances to the player from the center of each action', () => {
    const push = card('sieges:beastmaster:7');
    expect(push).toMatch(/距兽王.*25:05.*斯温<\/th><td>14579<\/td>/);
    expect(push).toMatch(/25:00 · 距推进人群中心.*15009/);
    const fight = card('fights:beastmaster:9');
    expect(fight).toMatch(/距兽王.*接战.*25:10.*首次阵亡.*25:25.*斯温<\/th><td>13935<\/td><td>10711/);
    expect(fight).toMatch(/25:10 距团战中心.*14151/);
    expect(card('fights:axe:9')).toContain('距斧王');
    expect(card('sieges:beastmaster:7','zh',trace,{positions_from_me_at_fall:null})).not.toContain('距兽王');
    expect(card('fights:beastmaster:9','zh',trace,{player_samples:null})).not.toContain('距兽王');
  });

  it('shows credited kills and BKB presses in order, with only known tower losses', () => {
    const ref='fights:beastmaster:11';
    expect(card(ref)).toMatch(/30:33\.7 天怒法师 ← 幻影刺客.*30:34\.7 幻影刺客 · BKB.*30:37 斯温 ← 幻影刺客/);
    expect(card(ref,'zh',trace,{player_samples:null})).not.toContain('30:34.7');
    expect(card('fights:beastmaster:12')).toMatch(/33:37\.5 幻影刺客 · BKB.*33:37\.5 瘟疫法师 ← 兽王/);
    expect(card('fights:beastmaster:12')).toContain('33:39.8 剧毒术士 ← 僵尸');
    const old=structuredClone(trace);
    old.item_uses.find((r:number[])=>r[0]===2017.5)[3]=null;
    expect(card('fights:beastmaster:12','zh',old)).toContain('同一时刻的记录无法确定先后');
    const other=resolveRef(trace, 'fights:axe:9', { hero:'beastmaster',lang:'zh' }) as any;
    expect(readerRecord(other).logged_lane_towers_lost_before_engagement.my_team).toEqual(['tower1_mid','tower1_bot']);
    expect(card(ref,'zh',trace,{logged_lane_towers_lost_before_engagement:null})).not.toContain('开打前已掉的塔');
  });
  it('keeps the team label and the named hero distinct on allied, enemy and older push records', () => {
    const enemy = resolveRef(trace,'sieges:axe:7',{hero:'beastmaster',lang:'zh'}) as any;
    expect(enemy.subject_side).toBe('enemy');
    expect(readerRecord(enemy).pushed_by).toBe('my_team');
    expect(enemy.record.pushed_by).toBe('enemy');
    const theirs=card('sieges:axe:7'), allied=card('sieges:sven:7');
    expect(theirs).toMatch(/我方推.*距推进人群中心.*斧王 · 25:05.*2202 码外.*距斧王/);
    expect(theirs).not.toMatch(/你在附近|被拆时你|对方推/);
    expect(allied).toMatch(/我方推.*距斯温/);
    expect(allied).not.toContain('你没打塔');
    expect(card('sieges:beastmaster:7')).toMatch(/我方推.*你在打/);
    const old=renderToStaticMarkup(<EvidenceRecordView data={{...enemy,subject_side:undefined}} viewer="beastmaster" lang="zh" />);
    expect(old).toContain('距斧王');
    expect(old).not.toMatch(/我方推|对方推|你在附近|被拆时你|is-enemy|is-ally/);
  });

  it('keeps a TP command distinct from a verified landing, interruption and an item target', () => {
    const ref='timeline:1500-1530';
    const previous=card(ref);
    expect(previous).toContain('回城卷轴');
    expect(previous).not.toMatch(/TP 落地|TP 中断|原力法杖 → 兽王/);
    const copy=structuredClone(trace);
    copy.item_uses.find((x: number[]) => x[0] === 1528.4)[4]=copy.names.indexOf('npc_dota_hero_beastmaster');
    const channel={t:1512.4,hero:'phantom_assassin',item:'item_tpscroll'};
    copy.tp_events=[{...channel,outcome:'completed',completed_at:1517}];
    const landed=card(ref,'zh',copy);
    expect(landed).toContain('25:17 TP 落地 · 距你 2012');
    expect(landed).toContain('原力法杖 → 兽王');
    const illusion=structuredClone(trace);
    illusion.item_uses.find((x: number[])=>x[0]===1528.4)[4]=illusion.names.push('illusion:npc_dota_hero_beastmaster')-1;
    expect(card(ref,'zh',illusion)).toContain('原力法杖 → 兽王 · 幻象');
    expect(card('timeline:1500-1516','zh',copy)).not.toContain('TP 落地');
    const interrupted={...trace,tp_events:[{...channel,outcome:'interrupted',interrupted_at:1515.2}]};
    expect(card(ref,'zh',interrupted)).toContain('25:15.2 TP 中断');
  });
  it('shows the enemy caster and ability but keeps nearby heroes and deaths on the viewer’s side', () => {
    const ref = 'cast:necrolyte:reapers_scythe:1';
    const view = card(ref);
    expect(view).toContain('瘟疫法师 · 死神镰刀');
    expect(view).toContain('is-ally">兽王');
    expect(view).toContain('is-me">兽王');
    expect(view).toContain('is-enemy">斧王');
    expect(view).not.toContain('is-enemy">兽王');
    const rich = card(ref, 'zh', trace, { richer_enemies_within_1300:['sven'],target_net_worth_rank_at_minute:2 });
    expect(rich).toContain('我方经济第 2');
    expect(rich).toContain('is-ally">斯温');
    expect(card('cast:beastmaster:primal_roar:6')).toContain('兽王 · 原始咆哮');
  });

  it('separates damage on the stunned hero from later hits in every language', () => {
    const ref = 'cast:beastmaster:primal_roar:6';
    const titles = { zh: '眩晕结束', en: 'Stun ended', ru: 'Конец оглушения', es: 'Fin del aturdimiento' };
    for (const lang of Object.keys(titles) as (keyof typeof titles)[]) {
      const view = card(ref, lang);
      expect(view).toContain(titles[lang] + ' · 27:30.9');
      expect(view).toContain('≥ 418');
      expect(view).toContain('27:34');
      expect(view).toContain('8704');
      expect(view).not.toContain('≥ 1288');
    }
    expect(card(ref)).toMatch(/斯温<\/th><td>—<\/td><td>27:34/);
    expect(card(ref)).toContain('兽王 · 召唤物');
    const old = card(ref, 'zh', trace, { target_follow_up: null, deaths_within_12s: null });
    expect(old).not.toContain('ag-follow');
    expect(old).not.toContain('之后 12 秒内阵亡');
  });

  it('does not drop an untargeted spell, death precision or the individual sources of the kill', () => {
    const view = card('timeline:764-801');
    expect(view).toContain('野性之斧');
    expect(view).toContain('12:58.3');
    expect(view).toContain('ag-hit-sources');
    expect(view).toMatch(/<summary>[^<]*受到伤害[^<]*<\/summary>/);
    expect(view).toContain('斯温 <em>1027</em>');
    expect(view).toContain('邪影芳灵 <em>36</em>');
    expect(view).not.toContain('→ —');
  });

  it('distinguishes a ready cooldown from an unrecorded one and labels the sample time', () => {
    const ref = 'timeline:764-801';
    expect(card(ref)).toContain('施法前 1 秒的剩余冷却 · 0 秒');
    expect(card(ref, 'zh', { ...trace, abilities: undefined })).not.toContain('ag-cast-sample');
    const cast = { kind: 'cast', hero: 'beastmaster', ability: 'beastmaster_wild_axes', clock: '12:45' };
    const view = card(ref, 'zh', trace, { events: [{ ...cast, cooldown_left_one_second_before: 0.7 }] });
    expect(view).toContain('施法前 1 秒的剩余冷却 · 0.7 秒');
  });

  it('keeps kills visible on an older trace even if no damage stream is available', () => {
    const view = card('timeline:764-801', 'zh', { ...trace, damage: undefined });
    expect(view).toContain('12:58.3');
    expect(view).not.toContain('ag-hit-sources');
    expect(view).not.toContain('ag-bars');
  });

  it('puts the last recorded location next to the early death, allowing missing locations', () => {
    expect(card('lane:beastmaster')).toContain('0:47 · 夜魇下路');
    expect(card('lane:beastmaster', 'zh', trace, { my_deaths_before_10_00: null })).not.toContain('0:47 · 夜魇下路');
  });

  it('shows the difference between losing a building during a fight and losing it afterwards', () => {
    const view = card('fights:beastmaster:15');
    expect(view).toContain('团战后两分钟内');
    expect(view).toContain('中路 3 塔');
    expect(view).toMatch(/39:16\.5 斯温.*39:21\.8 兽王.*39:23\.1 斧王/);
    expect(card('fights:beastmaster:6')).toContain('首次伤害或控制');
    const sparse = card('fights:beastmaster:15', 'zh', { ...trace, buildings: undefined });
    expect(sparse).not.toContain('团战后两分钟内');
    expect(sparse).toContain('阵亡顺序');
  });

  it('keeps the actor and the viewer separate when a fight citation follows an enemy or ally', () => {
    const ref='fights:axe:15';
    const data: any = resolveRef(trace, ref, { hero: 'beastmaster', lang:'zh' });
    expect(data.subject_side).toBe('enemy');
    const original = data.record;
    const view=card(ref);
    expect(view).toContain('斧王 · 39:02 → 斯温');
    expect(view).toContain('斧王 · 参战数据');
    expect(view).not.toContain('你的参战数据');
    expect(view).toContain('团战后两分钟内 · 我方 中路 3 塔');
    expect(original.first_structure_losses[0].lost_by).toBe('enemy');
    expect(readerRecord(data).my_team).toEqual(original.enemy);
    expect(readerRecord(data).opener.side).toBe('enemy');
    const glance = (hero: string) => renderToStaticMarkup(<EvidenceGlance lang="zh"
      data={resolveRef(trace, 'fights:' + hero + ':15', { hero:'beastmaster',lang:'zh' }) as any} />);
    expect(glance('axe')).toEqual(glance('beastmaster'));
    expect(glance('sven')).toEqual(glance('beastmaster'));
    expect(card('fights:sven:15')).toContain('斯温 · 参战数据');
    expect(card('fights:sven:15')).not.toContain('斯温 · 39:03');
    expect(readerRecord({...data,record:{...original,my_team_gold_lead:450}}).my_team_gold_lead).toBe(-450);
  });

  it.each([
    ['en', 'Death order', 'Damage taken'],
    ['ru', 'Порядок смертей', 'Полученный урон'],
    ['es', 'Orden de muertes', 'Daño recibido'],
  ] as const)('localizes evidence in %s', (lang, order, hits) => {
    expect(card('fights:beastmaster:15', lang)).toContain(order);
    expect(card('timeline:764-801', lang)).toContain(hits);
  });
});
